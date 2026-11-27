"""SQLite storage for C.R.A.P. Everything lives in /data so it is included in HA backups."""
import os
import sqlite3
from contextlib import contextmanager

DATA_DIR = os.environ.get("CRAP_DATA", "/data")
DB_PATH = os.path.join(DATA_DIR, "crap.db")
PHOTOS_DIR = os.path.join(DATA_DIR, "photos")

# Hierarchy: room -> spot -> box -> item.
# Items and boxes store their full location (room_id, spot_id, box_id) so queries stay simple;
# main.resolve_location() keeps those columns consistent whenever something moves.
SCHEMA = """
CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    ha_area_id TEXT,
    notes TEXT DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS spots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    name TEXT NOT NULL,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS boxes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    spot_id INTEGER REFERENCES spots(id) ON DELETE SET NULL,
    label TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    notes TEXT DEFAULT '',
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    spot_id INTEGER REFERENCES spots(id) ON DELETE SET NULL,
    box_id INTEGER REFERENCES boxes(id) ON DELETE SET NULL,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    colour TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS item_tags (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (item_id, tag_id)
);
CREATE TABLE IF NOT EXISTS box_tags (
    box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (box_id, tag_id)
);
CREATE TABLE IF NOT EXISTS photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,            -- room | spot | box | item
    entity_id INTEGER NOT NULL,
    filename TEXT DEFAULT '',
    stored_name TEXT NOT NULL,
    thumb_name TEXT NOT NULL,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_photos_entity ON photos(kind, entity_id);
CREATE INDEX IF NOT EXISTS idx_items_box ON items(box_id);
CREATE INDEX IF NOT EXISTS idx_items_room ON items(room_id);
CREATE INDEX IF NOT EXISTS idx_boxes_room ON boxes(room_id);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
"""


def init():
    os.makedirs(PHOTOS_DIR, exist_ok=True)
    with connect() as con:
        con.executescript(SCHEMA)


@contextmanager
def connect():
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    try:
        yield con
        con.commit()
    finally:
        con.close()


def rows(con, sql, params=()):
    return [dict(r) for r in con.execute(sql, params).fetchall()]


def row(con, sql, params=()):
    r = con.execute(sql, params).fetchone()
    return dict(r) if r else None
