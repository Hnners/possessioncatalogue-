"""C.R.A.P. — Catalogue of Rooms And Possessions. Home Assistant add-on backend."""
import asyncio
import hashlib
import io
import json
import logging
import os
import re
import uuid
from typing import List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel

from . import db, ha

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("crap")

VERSION = "0.1.3"
HERE = os.path.dirname(__file__)


def _assets_fingerprint():
    """A short hash of the page's script and styles, put on their URLs so a browser
    fetches them again whenever they change, whatever the version number says."""
    digest = hashlib.sha1()
    for name in ("style.css", "app.js"):
        with open(os.path.join(HERE, "static", name), "rb") as f:
            digest.update(f.read())
    return digest.hexdigest()[:10]


ASSETS = _assets_fingerprint()
OPTIONS_PATH = os.path.join(db.DATA_DIR, "options.json")
DEFAULTS = {"max_upload_mb": 25, "photo_max_px": 2048, "publish_sensor": True}
PHOTO_KINDS = {"room": "rooms", "spot": "spots", "box": "boxes", "item": "items"}


def options():
    o = dict(DEFAULTS)
    try:
        with open(OPTIONS_PATH) as f:
            o.update({k: v for k, v in json.load(f).items() if v is not None})
    except (OSError, ValueError):
        pass
    return o


app = FastAPI(title="C.R.A.P.", version=VERSION, docs_url=None, redoc_url=None)


def user_of(request: Request):
    return (request.headers.get("X-Remote-User-Display-Name")
            or request.headers.get("X-Remote-User-Name") or "")


def clean(s):
    return (s or "").strip()


def need(obj, what="Not found"):
    if not obj:
        raise HTTPException(404, what)
    return obj


# --------------------------------------------------------------------------- shared helpers

ITEM_SELECT = """
SELECT i.*, r.name AS room_name, s.name AS spot_name, b.label AS box_label, b.name AS box_name
FROM items i
JOIN rooms r ON r.id = i.room_id
LEFT JOIN spots s ON s.id = i.spot_id
LEFT JOIN boxes b ON b.id = i.box_id
"""

BOX_SELECT = """
SELECT b.*, r.name AS room_name, s.name AS spot_name,
       (SELECT COUNT(*) FROM items WHERE box_id = b.id) AS item_count
FROM boxes b
JOIN rooms r ON r.id = b.room_id
LEFT JOIN spots s ON s.id = b.spot_id
"""


def resolve_location(con, room_id=None, spot_id=None, box_id=None):
    """Turn the deepest place given into a consistent (room_id, spot_id, box_id)."""
    if box_id:
        b = need(db.row(con, "SELECT room_id, spot_id FROM boxes WHERE id=?", (box_id,)), "Box not found")
        return b["room_id"], b["spot_id"], box_id
    if spot_id:
        s = need(db.row(con, "SELECT room_id FROM spots WHERE id=?", (spot_id,)), "Spot not found")
        return s["room_id"], spot_id, None
    if room_id:
        need(db.row(con, "SELECT id FROM rooms WHERE id=?", (room_id,)), "Room not found")
        return room_id, None, None
    raise HTTPException(400, "Choose a room")


def _thumbs(con, kind, ids):
    """First photo id for each entity id."""
    if not ids:
        return {}
    q = ",".join("?" * len(ids))
    out = {}
    for r in con.execute(f"SELECT entity_id, MIN(id) AS pid FROM photos WHERE kind=? AND entity_id IN ({q}) GROUP BY entity_id",
                         (kind, *ids)):
        out[r["entity_id"]] = r["pid"]
    return out


def _tags_for(con, table, col, ids):
    if not ids:
        return {}
    q = ",".join("?" * len(ids))
    out = {}
    for r in con.execute(f"SELECT x.{col} AS eid, t.name, t.colour FROM {table} x JOIN tags t ON t.id = x.tag_id "
                         f"WHERE x.{col} IN ({q}) ORDER BY t.name COLLATE NOCASE", ids):
        out.setdefault(r["eid"], []).append({"name": r["name"], "colour": r["colour"]})
    return out


def decorate_items(con, items):
    ids = [i["id"] for i in items]
    thumbs = _thumbs(con, "item", ids)
    tags = _tags_for(con, "item_tags", "item_id", ids)
    for i in items:
        i["thumb"] = thumbs.get(i["id"])
        i["tags"] = tags.get(i["id"], [])
    return items


def decorate_boxes(con, boxes):
    ids = [b["id"] for b in boxes]
    thumbs = _thumbs(con, "box", ids)
    tags = _tags_for(con, "box_tags", "box_id", ids)
    for b in boxes:
        b["thumb"] = thumbs.get(b["id"])
        b["tags"] = tags.get(b["id"], [])
    return boxes


def set_tags(con, table, col, eid, names):
    con.execute(f"DELETE FROM {table} WHERE {col}=?", (eid,))
    seen = set()
    for n in names or []:
        n = re.sub(r"\s+", " ", clean(n))[:40]
        if not n or n.lower() in seen:
            continue
        seen.add(n.lower())
        con.execute("INSERT INTO tags(name) VALUES(?) ON CONFLICT(name) DO NOTHING", (n,))
        tid = db.row(con, "SELECT id FROM tags WHERE name=?", (n,))["id"]
        con.execute(f"INSERT OR IGNORE INTO {table}({col}, tag_id) VALUES(?,?)", (eid, tid))


def photos_of(con, kind, eid):
    return db.rows(con, "SELECT id, filename, created_by, created_at FROM photos WHERE kind=? AND entity_id=? ORDER BY id", (kind, eid))


def delete_photos(con, kind, eid):
    for p in db.rows(con, "SELECT * FROM photos WHERE kind=? AND entity_id=?", (kind, eid)):
        _remove_photo_files(p)
    con.execute("DELETE FROM photos WHERE kind=? AND entity_id=?", (kind, eid))


def _remove_photo_files(p):
    for n in (p["stored_name"], p["thumb_name"]):
        try:
            os.remove(os.path.join(db.PHOTOS_DIR, n))
        except OSError:
            pass


def next_box_label(con):
    n = 0
    for r in con.execute("SELECT label FROM boxes"):
        m = re.search(r"(\d+)\s*$", r["label"] or "")
        if m:
            n = max(n, int(m.group(1)))
    return f"Box {n + 1}"


# --------------------------------------------------------------------------- meta

@app.get("/api/meta")
async def meta(request: Request):
    with db.connect() as con:
        tags = db.rows(con, "SELECT name, colour FROM tags ORDER BY name COLLATE NOCASE")
    return {"version": VERSION, "user": user_of(request), "ha": ha.available(), "tags": tags}


@app.get("/api/tree")
async def tree():
    """Rooms, spots and boxes in one go, for the location pickers."""
    with db.connect() as con:
        rooms = db.rows(con, "SELECT id, name FROM rooms ORDER BY sort_order, name COLLATE NOCASE")
        spots = db.rows(con, "SELECT id, room_id, name FROM spots ORDER BY name COLLATE NOCASE")
        boxes = db.rows(con, "SELECT id, room_id, spot_id, label, name FROM boxes ORDER BY label COLLATE NOCASE")
    for r in rooms:
        r["spots"] = [s for s in spots if s["room_id"] == r["id"]]
        r["boxes"] = [b for b in boxes if b["room_id"] == r["id"]]
    return rooms


@app.get("/api/stats")
async def stats():
    with db.connect() as con:
        return db.row(con, """SELECT (SELECT COUNT(*) FROM rooms) AS rooms, (SELECT COUNT(*) FROM spots) AS spots,
                              (SELECT COUNT(*) FROM boxes) AS boxes, (SELECT COUNT(*) FROM items) AS items,
                              (SELECT COUNT(*) FROM photos) AS photos""")


# --------------------------------------------------------------------------- rooms

class RoomIn(BaseModel):
    name: str
    notes: str = ""
    ha_area_id: Optional[str] = None
    sort_order: int = 0


@app.get("/api/rooms")
async def list_rooms():
    with db.connect() as con:
        rooms = db.rows(con, """
            SELECT r.*,
              (SELECT COUNT(*) FROM spots WHERE room_id = r.id) AS spot_count,
              (SELECT COUNT(*) FROM boxes WHERE room_id = r.id) AS box_count,
              (SELECT COUNT(*) FROM items WHERE room_id = r.id) AS item_count,
              (SELECT MAX(updated_at) FROM items WHERE room_id = r.id) AS last_change
            FROM rooms r ORDER BY r.sort_order, r.name COLLATE NOCASE""")
        thumbs = _thumbs(con, "room", [r["id"] for r in rooms])
        for r in rooms:
            r["thumb"] = thumbs.get(r["id"])
    return rooms


@app.post("/api/rooms")
async def create_room(body: RoomIn):
    if not clean(body.name):
        raise HTTPException(400, "Give the room a name")
    with db.connect() as con:
        cur = con.execute("INSERT INTO rooms(name, notes, ha_area_id, sort_order) VALUES(?,?,?,?)",
                          (clean(body.name), body.notes, body.ha_area_id, body.sort_order))
        return {"id": cur.lastrowid}


@app.get("/api/rooms/{room_id}")
async def get_room(room_id: int):
    with db.connect() as con:
        room = need(db.row(con, "SELECT * FROM rooms WHERE id=?", (room_id,)), "Room not found")
        spots = db.rows(con, "SELECT * FROM spots WHERE room_id=? ORDER BY name COLLATE NOCASE", (room_id,))
        boxes = decorate_boxes(con, db.rows(con, BOX_SELECT + " WHERE b.room_id=? ORDER BY b.label COLLATE NOCASE", (room_id,)))
        loose = decorate_items(con, db.rows(con, ITEM_SELECT + " WHERE i.room_id=? AND i.box_id IS NULL ORDER BY i.name COLLATE NOCASE", (room_id,)))
        spot_thumbs = _thumbs(con, "spot", [s["id"] for s in spots])
        for s in spots:
            s["thumb"] = spot_thumbs.get(s["id"])
            s["boxes"] = [b for b in boxes if b["spot_id"] == s["id"]]
            s["items"] = [i for i in loose if i["spot_id"] == s["id"]]
        room["spots"] = spots
        room["boxes"] = [b for b in boxes if not b["spot_id"]]
        room["items"] = [i for i in loose if not i["spot_id"]]
        room["photos"] = photos_of(con, "room", room_id)
        room["item_count"] = db.row(con, "SELECT COUNT(*) AS n FROM items WHERE room_id=?", (room_id,))["n"]
    return room


@app.put("/api/rooms/{room_id}")
async def update_room(room_id: int, body: RoomIn):
    if not clean(body.name):
        raise HTTPException(400, "Give the room a name")
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM rooms WHERE id=?", (room_id,)), "Room not found")
        con.execute("UPDATE rooms SET name=?, notes=?, ha_area_id=?, sort_order=? WHERE id=?",
                    (clean(body.name), body.notes, body.ha_area_id, body.sort_order, room_id))
    return {"ok": True}


@app.delete("/api/rooms/{room_id}")
async def delete_room(room_id: int):
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM rooms WHERE id=?", (room_id,)), "Room not found")
        n = db.row(con, "SELECT (SELECT COUNT(*) FROM boxes WHERE room_id=?) + (SELECT COUNT(*) FROM items WHERE room_id=?) AS n",
                   (room_id, room_id))["n"]
        if n:
            raise HTTPException(409, "This room still has boxes or items in it. Move or delete them first.")
        for s in db.rows(con, "SELECT id FROM spots WHERE room_id=?", (room_id,)):
            delete_photos(con, "spot", s["id"])
        con.execute("DELETE FROM spots WHERE room_id=?", (room_id,))
        delete_photos(con, "room", room_id)
        con.execute("DELETE FROM rooms WHERE id=?", (room_id,))
    return {"ok": True}


@app.get("/api/ha/areas")
async def ha_areas():
    areas = await ha.areas()
    with db.connect() as con:
        linked = {r["ha_area_id"] for r in db.rows(con, "SELECT ha_area_id FROM rooms WHERE ha_area_id IS NOT NULL")}
        names = {r["name"].lower() for r in db.rows(con, "SELECT name FROM rooms")}
    for a in areas:
        a["linked"] = a["id"] in linked or a["name"].lower() in names
    return {"available": ha.available(), "areas": areas}


class ImportIn(BaseModel):
    area_ids: List[str]


@app.post("/api/ha/import")
async def ha_import(body: ImportIn):
    areas = {a["id"]: a for a in await ha.areas()}
    made = 0
    with db.connect() as con:
        for aid in body.area_ids:
            a = areas.get(aid)
            if not a:
                continue
            existing = db.row(con, "SELECT id FROM rooms WHERE ha_area_id=? OR name=? COLLATE NOCASE", (aid, a["name"]))
            if existing:
                con.execute("UPDATE rooms SET ha_area_id=? WHERE id=?", (aid, existing["id"]))
            else:
                con.execute("INSERT INTO rooms(name, ha_area_id) VALUES(?,?)", (a["name"], aid))
                made += 1
    return {"created": made}


# --------------------------------------------------------------------------- spots

class SpotIn(BaseModel):
    room_id: int
    name: str
    notes: str = ""


@app.post("/api/spots")
async def create_spot(body: SpotIn):
    if not clean(body.name):
        raise HTTPException(400, "Give the spot a name")
    with db.connect() as con:
        resolve_location(con, room_id=body.room_id)
        cur = con.execute("INSERT INTO spots(room_id, name, notes) VALUES(?,?,?)", (body.room_id, clean(body.name), body.notes))
        return {"id": cur.lastrowid}


@app.put("/api/spots/{spot_id}")
async def update_spot(spot_id: int, body: SpotIn):
    if not clean(body.name):
        raise HTTPException(400, "Give the spot a name")
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM spots WHERE id=?", (spot_id,)), "Spot not found")
        resolve_location(con, room_id=body.room_id)
        con.execute("UPDATE spots SET room_id=?, name=?, notes=? WHERE id=?", (body.room_id, clean(body.name), body.notes, spot_id))
        # everything in the spot moves with it
        con.execute("UPDATE boxes SET room_id=? WHERE spot_id=?", (body.room_id, spot_id))
        con.execute("UPDATE items SET room_id=? WHERE spot_id=?", (body.room_id, spot_id))
    return {"ok": True}


@app.delete("/api/spots/{spot_id}")
async def delete_spot(spot_id: int):
    """Boxes and items in the spot stay in the room, just without a spot."""
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM spots WHERE id=?", (spot_id,)), "Spot not found")
        con.execute("UPDATE boxes SET spot_id=NULL WHERE spot_id=?", (spot_id,))
        con.execute("UPDATE items SET spot_id=NULL, updated_at=datetime('now') WHERE spot_id=?", (spot_id,))
        delete_photos(con, "spot", spot_id)
        con.execute("DELETE FROM spots WHERE id=?", (spot_id,))
    return {"ok": True}


# --------------------------------------------------------------------------- boxes

class BoxIn(BaseModel):
    room_id: Optional[int] = None
    spot_id: Optional[int] = None
    label: str = ""
    name: str = ""
    notes: str = ""
    tags: List[str] = []


@app.get("/api/boxes/next-label")
async def box_next_label():
    with db.connect() as con:
        return {"label": next_box_label(con)}


@app.get("/api/boxes/{box_id}")
async def get_box(box_id: int):
    with db.connect() as con:
        box = need(db.row(con, BOX_SELECT + " WHERE b.id=?", (box_id,)), "Box not found")
        decorate_boxes(con, [box])
        box["items"] = decorate_items(con, db.rows(con, ITEM_SELECT + " WHERE i.box_id=? ORDER BY i.name COLLATE NOCASE", (box_id,)))
        box["photos"] = photos_of(con, "box", box_id)
    return box


@app.post("/api/boxes")
async def create_box(body: BoxIn):
    with db.connect() as con:
        room_id, spot_id, _ = resolve_location(con, body.room_id, body.spot_id)
        label = clean(body.label) or next_box_label(con)
        cur = con.execute("INSERT INTO boxes(room_id, spot_id, label, name, notes) VALUES(?,?,?,?,?)",
                          (room_id, spot_id, label, clean(body.name), body.notes))
        set_tags(con, "box_tags", "box_id", cur.lastrowid, body.tags)
        return {"id": cur.lastrowid}


@app.put("/api/boxes/{box_id}")
async def update_box(box_id: int, body: BoxIn):
    with db.connect() as con:
        old = need(db.row(con, "SELECT label FROM boxes WHERE id=?", (box_id,)), "Box not found")
        room_id, spot_id, _ = resolve_location(con, body.room_id, body.spot_id)
        con.execute("UPDATE boxes SET room_id=?, spot_id=?, label=?, name=?, notes=? WHERE id=?",
                    (room_id, spot_id, clean(body.label) or old["label"], clean(body.name), body.notes, box_id))
        con.execute("UPDATE items SET room_id=?, spot_id=? WHERE box_id=?", (room_id, spot_id, box_id))
        set_tags(con, "box_tags", "box_id", box_id, body.tags)
    return {"ok": True}


@app.delete("/api/boxes/{box_id}")
async def delete_box(box_id: int, with_items: bool = False):
    """By default the box's items are kept and left loose where the box was."""
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM boxes WHERE id=?", (box_id,)), "Box not found")
        if with_items:
            for i in db.rows(con, "SELECT id FROM items WHERE box_id=?", (box_id,)):
                delete_photos(con, "item", i["id"])
            con.execute("DELETE FROM items WHERE box_id=?", (box_id,))
        else:
            con.execute("UPDATE items SET box_id=NULL, updated_at=datetime('now') WHERE box_id=?", (box_id,))
        delete_photos(con, "box", box_id)
        con.execute("DELETE FROM boxes WHERE id=?", (box_id,))
    return {"ok": True}


# --------------------------------------------------------------------------- items

class ItemIn(BaseModel):
    name: str
    notes: str = ""
    room_id: Optional[int] = None
    spot_id: Optional[int] = None
    box_id: Optional[int] = None
    tags: List[str] = []


@app.get("/api/items/{item_id}")
async def get_item(item_id: int):
    with db.connect() as con:
        item = need(db.row(con, ITEM_SELECT + " WHERE i.id=?", (item_id,)), "Item not found")
        decorate_items(con, [item])
        item["photos"] = photos_of(con, "item", item_id)
    return item


@app.post("/api/items")
async def create_item(body: ItemIn, request: Request):
    if not clean(body.name):
        raise HTTPException(400, "Give the item a name")
    with db.connect() as con:
        loc = resolve_location(con, body.room_id, body.spot_id, body.box_id)
        cur = con.execute("INSERT INTO items(name, notes, room_id, spot_id, box_id, created_by) VALUES(?,?,?,?,?,?)",
                          (clean(body.name), body.notes, *loc, user_of(request)))
        set_tags(con, "item_tags", "item_id", cur.lastrowid, body.tags)
        return {"id": cur.lastrowid}


@app.put("/api/items/{item_id}")
async def update_item(item_id: int, body: ItemIn):
    if not clean(body.name):
        raise HTTPException(400, "Give the item a name")
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM items WHERE id=?", (item_id,)), "Item not found")
        loc = resolve_location(con, body.room_id, body.spot_id, body.box_id)
        con.execute("UPDATE items SET name=?, notes=?, room_id=?, spot_id=?, box_id=?, updated_at=datetime('now') WHERE id=?",
                    (clean(body.name), body.notes, *loc, item_id))
        set_tags(con, "item_tags", "item_id", item_id, body.tags)
    return {"ok": True}


@app.delete("/api/items/{item_id}")
async def delete_item(item_id: int):
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM items WHERE id=?", (item_id,)), "Item not found")
        delete_photos(con, "item", item_id)
        con.execute("DELETE FROM items WHERE id=?", (item_id,))
    return {"ok": True}


# --------------------------------------------------------------------------- search

@app.get("/api/search")
async def search(q: str = "", room: Optional[int] = None, tag: str = "", limit: int = 200):
    """Items and boxes matching every word of q (names, notes, tags, and where they are)."""
    words = [w for w in re.split(r"\s+", q.strip()) if w][:8]
    item_where, item_params = [], []
    box_where, box_params = [], []
    for w in words:
        like = f"%{w}%"
        item_where.append("""(i.name LIKE ? OR i.notes LIKE ? OR r.name LIKE ? OR s.name LIKE ? OR b.label LIKE ? OR b.name LIKE ?
            OR EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id=it.tag_id WHERE it.item_id=i.id AND t.name LIKE ?)
            OR EXISTS (SELECT 1 FROM box_tags bt JOIN tags t ON t.id=bt.tag_id WHERE bt.box_id=i.box_id AND t.name LIKE ?))""")
        item_params += [like] * 8
        box_where.append("""(b.label LIKE ? OR b.name LIKE ? OR b.notes LIKE ? OR r.name LIKE ? OR s.name LIKE ?
            OR EXISTS (SELECT 1 FROM box_tags bt JOIN tags t ON t.id=bt.tag_id WHERE bt.box_id=b.id AND t.name LIKE ?)
            OR EXISTS (SELECT 1 FROM items x WHERE x.box_id=b.id AND (x.name LIKE ? OR x.notes LIKE ?))
            OR EXISTS (SELECT 1 FROM items x JOIN item_tags it ON it.item_id=x.id JOIN tags t ON t.id=it.tag_id
                       WHERE x.box_id=b.id AND t.name LIKE ?))""")
        box_params += [like] * 9
    if room:
        item_where.append("i.room_id=?")
        item_params.append(room)
        box_where.append("b.room_id=?")
        box_params.append(room)
    if tag:
        item_where.append("""(EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id=it.tag_id WHERE it.item_id=i.id AND t.name=?)
            OR EXISTS (SELECT 1 FROM box_tags bt JOIN tags t ON t.id=bt.tag_id WHERE bt.box_id=i.box_id AND t.name=?))""")
        item_params += [tag, tag]
        box_where.append("""(EXISTS (SELECT 1 FROM box_tags bt JOIN tags t ON t.id=bt.tag_id WHERE bt.box_id=b.id AND t.name=?)
            OR EXISTS (SELECT 1 FROM items x JOIN item_tags it ON it.item_id=x.id JOIN tags t ON t.id=it.tag_id
                       WHERE x.box_id=b.id AND t.name=?))""")
        box_params += [tag, tag]

    iw = (" WHERE " + " AND ".join(item_where)) if item_where else ""
    bw = (" WHERE " + " AND ".join(box_where)) if box_where else ""
    order = " ORDER BY i.updated_at DESC" if not words else " ORDER BY i.name COLLATE NOCASE"
    with db.connect() as con:
        items = decorate_items(con, db.rows(con, ITEM_SELECT + iw + order + " LIMIT ?", (*item_params, limit)))
        boxes = decorate_boxes(con, db.rows(con, BOX_SELECT + bw + " ORDER BY r.name, b.label COLLATE NOCASE LIMIT 60", box_params))
        # how many items in each box matched, so "where does this go?" shows the best box first
        hits = {}
        for i in items:
            if i["box_id"]:
                hits[i["box_id"]] = hits.get(i["box_id"], 0) + 1
        for b in boxes:
            b["matches"] = hits.get(b["id"], 0)
        boxes.sort(key=lambda b: -b["matches"])
    return {"items": items, "boxes": boxes}


# --------------------------------------------------------------------------- tags

class TagIn(BaseModel):
    name: str
    colour: str = ""


@app.get("/api/tags")
async def list_tags():
    with db.connect() as con:
        return db.rows(con, """
            SELECT t.*, (SELECT COUNT(*) FROM item_tags WHERE tag_id=t.id) AS item_count,
                        (SELECT COUNT(*) FROM box_tags WHERE tag_id=t.id) AS box_count
            FROM tags t ORDER BY t.name COLLATE NOCASE""")


@app.post("/api/tags")
async def create_tag(body: TagIn):
    if not clean(body.name):
        raise HTTPException(400, "Give the tag a name")
    with db.connect() as con:
        if db.row(con, "SELECT id FROM tags WHERE name=?", (clean(body.name),)):
            raise HTTPException(409, "That tag already exists")
        cur = con.execute("INSERT INTO tags(name, colour) VALUES(?,?)", (clean(body.name), body.colour))
        return {"id": cur.lastrowid}


@app.put("/api/tags/{tag_id}")
async def update_tag(tag_id: int, body: TagIn):
    if not clean(body.name):
        raise HTTPException(400, "Give the tag a name")
    with db.connect() as con:
        need(db.row(con, "SELECT id FROM tags WHERE id=?", (tag_id,)), "Tag not found")
        other = db.row(con, "SELECT id FROM tags WHERE name=? AND id<>?", (clean(body.name), tag_id))
        if other:
            # renaming onto an existing tag merges the two
            con.execute("INSERT OR IGNORE INTO item_tags(item_id, tag_id) SELECT item_id, ? FROM item_tags WHERE tag_id=?", (other["id"], tag_id))
            con.execute("INSERT OR IGNORE INTO box_tags(box_id, tag_id) SELECT box_id, ? FROM box_tags WHERE tag_id=?", (other["id"], tag_id))
            con.execute("DELETE FROM tags WHERE id=?", (tag_id,))
            return {"ok": True, "merged_into": other["id"]}
        con.execute("UPDATE tags SET name=?, colour=? WHERE id=?", (clean(body.name), body.colour, tag_id))
    return {"ok": True}


@app.delete("/api/tags/{tag_id}")
async def delete_tag(tag_id: int):
    with db.connect() as con:
        con.execute("DELETE FROM tags WHERE id=?", (tag_id,))
    return {"ok": True}


# --------------------------------------------------------------------------- photos

def _save_image(raw: bytes):
    """Resize, fix rotation, save a JPEG and a thumbnail. Returns (stored_name, thumb_name)."""
    try:
        img = Image.open(io.BytesIO(raw))
        img = ImageOps.exif_transpose(img)
    except (UnidentifiedImageError, OSError):
        raise HTTPException(400, "That file isn't a photo C.R.A.P. can read (use JPEG, PNG or WebP)")
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    stem = uuid.uuid4().hex
    big = img.copy()
    max_px = int(options()["photo_max_px"])
    big.thumbnail((max_px, max_px))
    big.save(os.path.join(db.PHOTOS_DIR, stem + ".jpg"), "JPEG", quality=85, optimize=True)
    thumb = ImageOps.fit(img, (360, 360))
    thumb.save(os.path.join(db.PHOTOS_DIR, stem + "_t.jpg"), "JPEG", quality=80, optimize=True)
    return stem + ".jpg", stem + "_t.jpg"


@app.post("/api/photos")
async def upload_photos(request: Request, kind: str = Form(...), entity_id: int = Form(...),
                        files: List[UploadFile] = File(...)):
    table = PHOTO_KINDS.get(kind)
    if not table:
        raise HTTPException(400, "Unknown photo kind")
    limit = int(options()["max_upload_mb"]) * 1024 * 1024
    with db.connect() as con:
        need(db.row(con, f"SELECT id FROM {table} WHERE id=?", (entity_id,)))
    made = []
    for f in files:
        raw = await f.read()
        if len(raw) > limit:
            raise HTTPException(413, f"{f.filename} is bigger than {options()['max_upload_mb']} MB")
        stored, thumb = await asyncio.to_thread(_save_image, raw)
        with db.connect() as con:
            cur = con.execute("INSERT INTO photos(kind, entity_id, filename, stored_name, thumb_name, created_by) VALUES(?,?,?,?,?,?)",
                              (kind, entity_id, f.filename or "", stored, thumb, user_of(request)))
            made.append(cur.lastrowid)
            if kind == "item":
                con.execute("UPDATE items SET updated_at=datetime('now') WHERE id=?", (entity_id,))
    return {"ids": made}


@app.get("/api/photos/{photo_id}")
async def get_photo(photo_id: int, thumb: bool = False):
    with db.connect() as con:
        p = need(db.row(con, "SELECT * FROM photos WHERE id=?", (photo_id,)), "Photo not found")
    path = os.path.join(db.PHOTOS_DIR, p["thumb_name"] if thumb else p["stored_name"])
    if not os.path.exists(path):
        raise HTTPException(404, "Photo file missing")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=31536000, immutable"})


@app.delete("/api/photos/{photo_id}")
async def delete_photo(photo_id: int):
    with db.connect() as con:
        p = need(db.row(con, "SELECT * FROM photos WHERE id=?", (photo_id,)), "Photo not found")
        _remove_photo_files(p)
        con.execute("DELETE FROM photos WHERE id=?", (photo_id,))
    return {"ok": True}


# --------------------------------------------------------------------------- HA sensor

async def push_sensor():
    if not options()["publish_sensor"]:
        return
    s = await stats()
    await ha.set_state("sensor.crap_items", s["items"], {
        "friendly_name": "C.R.A.P. items", "icon": "mdi:package-variant-closed", "unit_of_measurement": "items",
        "rooms": s["rooms"], "spots": s["spots"], "boxes": s["boxes"], "photos": s["photos"]})


async def background_loop():
    await asyncio.sleep(5)
    while True:
        try:
            await push_sensor()
        except Exception:
            log.exception("sensor update failed")
        await asyncio.sleep(300)


@app.on_event("startup")
async def startup():
    db.init()
    asyncio.create_task(background_loop())
    log.info("C.R.A.P. %s started (HA API %s)", VERSION, "connected" if ha.available() else "not available")


# --------------------------------------------------------------------------- frontend

@app.get("/")
async def index():
    with open(os.path.join(HERE, "static", "index.html")) as f:
        html = f.read().replace("{{VERSION}}", ASSETS)
    return Response(html, media_type="text/html", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=os.path.join(HERE, "static")), name="static")


@app.get("/healthz", response_class=PlainTextResponse)
async def healthz():
    return "ok"
