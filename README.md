# C.R.A.P. – Catalogue of Rooms And Possessions

A Home Assistant add-on for keeping track of where everything is stored. You can see what's in
every box in the loft, filter by room, add photos, and search for something to find where it is,
or where something new should go.

![C.R.A.P.](crap/logo.png)

## How it's organised

**Room → Spot → Box → Item**

- **Rooms**: the loft, garage, spare room… You can import them from your Home Assistant areas
  or add your own.
- **Spots**: places within a room, like *left eaves*, *top shelf* or *under the stairs*.
- **Boxes**: numbered automatically (Box 1, Box 2…). Write the number on the real box.
- **Items**: can go in a box, sit loose in a spot, or sit loose in a room.

Everything can have photos and a description. Items and boxes can have **tags** (for example
*Christmas* or *Camping*). A tag on a box also counts for everything inside it.

## Features (prototype)

- Rooms view with photo covers and counts
- Room view grouped by spot, with box cards and loose items
- Box view with contents, photos and tags
- Search across names, descriptions, tags and locations. Results show the full path
  (Loft › Left eaves › Box 1) and the boxes that best match, so you know where a new thing goes.
- Filter by room and tag
- **Save + another** for quickly cataloguing a whole box
- Moving a box moves everything in it. Deleting a box or spot keeps its contents.
- Photos are rotated and resized on upload, with thumbnails
- `sensor.crap_items` in HA (item, box and room counts)
- All data lives in the add-on's `/data`, so it's included in HA backups

## Install

1. In Home Assistant, go to **Settings → Add-ons → Add-on store**, open the **⋮** menu and choose
   **Repositories**.
2. Add `https://github.com/Hnners/possessioncatalogue-` and close the dialog.
3. Find **C.R.A.P.** in the store, install it, turn on **Show in sidebar**, and start it.

Anyone with a Home Assistant login can use it, including from the HA companion app.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `max_upload_mb` | 25 | Largest photo accepted |
| `photo_max_px` | 2048 | Photos are shrunk to fit this size (thumbnails are 360px) |
| `publish_sensor` | true | Publish `sensor.crap_items` to HA |

## Development

```bash
cd crap
pip install -r requirements.txt
CRAP_DATA=./data python -m uvicorn app.main:app --reload --port 8099
```

Then open <http://localhost:8099>. To test the HA area import, add
`HA_URL=http://homeassistant.local:8123 HA_TOKEN=<long-lived token>`.

### Layout

```
crap/
  config.yaml        add-on manifest
  Dockerfile
  app/db.py          SQLite schema (rooms, spots, boxes, items, tags, photos)
  app/main.py        FastAPI API
  app/ha.py          HA areas (via the template API) and the sensor
  app/static/        front end: plain HTML/CSS/JS, no build step
```
