"""Download Bengaluru's main roads from OpenStreetMap once, for offline use by the Brain.

    python fetch_roads.py            -> data/roads-blr.json.gz

Same bounding box as frontend/public/data/signals-blr.json. Keeps motorway .. tertiary roads,
their link roads and unclassified roads (residential streets are left out to keep the file small;
the route's first and last few hundred metres fall back to the residential speed prior).

Output: {"source", "osmTimestamp", "bbox",
         "nodes": {id: [lat, lng]},
         "ways":  [[highway, maxspeed_kmh or 0, oneway (1, -1 or 0), [node ids]]]}
"""

from __future__ import annotations

import gzip
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

BBOX = "12.80,77.40,13.20,77.85"
CLASSES = "motorway|trunk|primary|secondary|tertiary|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|unclassified"
SERVERS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]
TILES = 4  # the box is fetched as TILES x TILES smaller queries, which public servers accept
OUT = Path(__file__).parent / "data" / "roads-blr.json.gz"
CACHE = Path(__file__).parent / ".tiles"  # downloaded tiles, so a rerun only fetches what is missing


def maxspeed(tag: str | None) -> int:
    m = re.match(r"\s*(\d+)", tag or "")
    return int(m.group(1)) if m else 0


def oneway(tags: dict) -> int:
    v = tags.get("oneway", "")
    if v in ("yes", "true", "1"):
        return 1
    if v == "-1":
        return -1
    return 1 if tags.get("highway") == "motorway" or tags.get("junction") == "roundabout" else 0


def fetch(bbox: str) -> dict:
    query = f'[out:json][timeout:180];way["highway"~"^({CLASSES})$"]({bbox});out body;>;out skel qt;'
    for attempt in range(6):
        if attempt:
            time.sleep(20 * attempt)  # public servers rate-limit; back off
        for url in SERVERS:
            try:
                body = urllib.parse.urlencode({"data": query}).encode()
                req = urllib.request.Request(url, body, {"User-Agent": "alive-dr-darwin-brain/1.0"})
                with urllib.request.urlopen(req, timeout=240) as r:
                    return json.load(r)
            except Exception as e:  # try the next mirror
                print(f"  {url} failed: {e}", file=sys.stderr, flush=True)
    sys.exit("all Overpass servers failed")


def main() -> None:
    s, w, n, e = map(float, BBOX.split(","))
    elements: list[dict] = []
    for i in range(TILES):
        for j in range(TILES):
            box = (s + (n - s) * i / TILES, w + (e - w) * j / TILES, s + (n - s) * (i + 1) / TILES, w + (e - w) * (j + 1) / TILES)
            cache = CACHE / f"tile-{TILES}-{i}-{j}.json"
            if cache.exists():
                data = json.loads(cache.read_text(encoding="utf-8"))
            else:
                data = fetch(",".join(f"{x:.4f}" for x in box))
                CACHE.mkdir(parents=True, exist_ok=True)
                cache.write_text(json.dumps(data), encoding="utf-8")
            elements += data["elements"]
            print(f"  tile {i * TILES + j + 1}/{TILES * TILES}: {len(data['elements'])} elements", flush=True)
    data = {"elements": elements, "osm3s": data.get("osm3s", {})}

    nodes = {e["id"]: [round(e["lat"], 6), round(e["lon"], 6)] for e in data["elements"] if e["type"] == "node"}
    ways = []
    seen: set[int] = set()
    for e in data["elements"]:
        if e["type"] != "way" or e["id"] in seen:
            continue
        seen.add(e["id"])
        t = e.get("tags", {})
        ids = [n for n in e["nodes"] if n in nodes]
        if len(ids) >= 2:
            ways.append([t.get("highway", "unclassified"), maxspeed(t.get("maxspeed")), oneway(t), ids])
    used = {n for w in ways for n in w[3]}
    out = {
        "source": "OpenStreetMap contributors (ODbL), via Overpass API",
        "osmTimestamp": data.get("osm3s", {}).get("timestamp_osm_base", ""),
        "bbox": BBOX,
        "nodes": {str(k): v for k, v in nodes.items() if k in used},
        "ways": ways,
    }
    OUT.parent.mkdir(exist_ok=True)
    with gzip.open(OUT, "wt", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"{len(ways)} ways, {len(used)} nodes -> {OUT} ({OUT.stat().st_size // 1024} KiB)")


if __name__ == "__main__":
    main()
