"""Talking to Home Assistant through the Supervisor proxy (homeassistant_api: true)."""
import json
import logging
import os

import httpx

log = logging.getLogger("crap.ha")

TOKEN = os.environ.get("SUPERVISOR_TOKEN") or os.environ.get("HA_TOKEN")
BASE = os.environ.get("HA_URL", "http://supervisor/core").rstrip("/") + "/api"

# The REST API has no area registry endpoint, but templates can read it.
AREAS_TEMPLATE = (
    "{% set ns = namespace(a=[]) %}"
    "{% for a in areas() %}"
    "{% set ns.a = ns.a + [{'id': a, 'name': area_name(a), 'floor': floor_name(floor_id(a)) if floor_id(a) else ''}] %}"
    "{% endfor %}{{ ns.a | tojson }}"
)


def available():
    return bool(TOKEN)


def _client():
    return httpx.AsyncClient(base_url=BASE, headers={"Authorization": f"Bearer {TOKEN}"}, timeout=15)


async def areas():
    """[{id, name, floor}] for every HA area, or [] if HA can't be reached."""
    if not available():
        return []
    try:
        async with _client() as c:
            r = await c.post("/template", json={"template": AREAS_TEMPLATE})
            r.raise_for_status()
            data = json.loads(r.text)
            return sorted(data, key=lambda a: (a.get("floor") or "", a["name"].lower()))
    except (httpx.HTTPError, ValueError) as e:
        log.warning("reading HA areas failed: %s", e)
        return []


async def set_state(entity_id, state, attributes):
    if not available():
        return
    try:
        async with _client() as c:
            await c.post(f"/states/{entity_id}", json={"state": state, "attributes": attributes})
    except httpx.HTTPError as e:
        log.warning("set_state %s failed: %s", entity_id, e)
