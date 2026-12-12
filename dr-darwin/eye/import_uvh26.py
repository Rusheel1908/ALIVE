"""Import lookalike vans from UVH-26 (Bengaluru Safe City CCTV, IISc, CC BY 4.0).

  python import_uvh26.py [--per-class 250]

UVH-26: https://huggingface.co/datasets/iisc-aim/UVH-26  (cite: Sharma et al., arXiv:2511.02563)
These are real Bengaluru junction-camera frames, which our ambulance photos lack.

  class 11 Tempo-traveller -> force_traveller   (plain Force Traveller lookalike)
  class 13 Van             -> eeco              (plain Eeco / Omni-type vans)
  one car/SUV/bus/auto per frame -> other_vehicle

Downloads only the frames it needs (about 3 MB each), crops the vehicles,
then deletes the frames. About 1 frame in 7 goes to data/holdout/ for testing.
UVH-26 has no ambulance label: ambulances built on these vans may be inside
"Van"/"Tempo-traveller", so run  python review_crops.py  afterwards.
"""

from __future__ import annotations

import argparse
import json
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2

HERE = Path(__file__).resolve().parent
BASE = "https://huggingface.co/datasets/iisc-aim/UVH-26/resolve/main/UVH-26-Val"
CACHE = HERE / "data" / "uvh26_cache"
LOOKALIKE = {11: "force_traveller", 13: "eeco"}
OTHER_IDS = {1, 2, 3, 4, 5, 7}       # hatchback, sedan, SUV, MUV, bus, three-wheeler
MIN_SIDE = 80                         # px in the 1920x1080 frame
PAD = 0.05
HOLDOUT_EVERY = 7


def fetch(url: str, dest: Path) -> bool:
    if dest.exists():
        return True
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "alive-dr-darwin-eye"})
        with urllib.request.urlopen(req, timeout=120) as r, open(dest.with_suffix(".part"), "wb") as f:
            f.write(r.read())
        dest.with_suffix(".part").rename(dest)
        return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise


def fetch_frame(file_name: str) -> Path | None:
    dest = CACHE / "frames" / file_name
    for folder in ("000", "001"):
        if fetch(f"{BASE}/data/{folder}/{file_name}", dest):
            return dest
    return None


def crop(image, bbox):
    x, y, w, h = bbox
    H, W = image.shape[:2]
    x1, y1 = max(0, int(x - w * PAD)), max(0, int(y - h * PAD))
    x2, y2 = min(W, int(x + w * (1 + PAD))), min(H, int(y + h * (1 + PAD)))
    return image[y1:y2, x1:x2]


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--per-class", type=int, default=250, help="target crops per lookalike class")
    p.add_argument("--keep-frames", action="store_true", help="don't delete downloaded frames")
    args = p.parse_args()

    labels = CACHE / "UVH-26-MV-Val.json"
    print("labels:", "cached" if labels.exists() else "downloading 16 MB ...")
    fetch(f"{BASE}/UVH-26-MV-Val.json", labels)
    coco = json.loads(labels.read_text())
    images = {i["id"]: i for i in coco["images"]}

    by_image = defaultdict(list)
    for a in coco["annotations"]:
        if min(a["bbox"][2], a["bbox"][3]) >= MIN_SIDE:
            by_image[a["image_id"]].append(a)

    # Greedy: take frames with the biggest lookalike boxes until each class has enough.
    def lookalike_area(iid):
        return max((a["area"] for a in by_image[iid] if a["category_id"] in LOOKALIKE), default=0)

    counts = {c: 0 for c in LOOKALIKE.values()}
    chosen = []
    for iid in sorted(by_image, key=lookalike_area, reverse=True):
        need = [LOOKALIKE[a["category_id"]] for a in by_image[iid]
                if a["category_id"] in LOOKALIKE and counts[LOOKALIKE[a["category_id"]]] < args.per_class]
        if not need:
            continue
        chosen.append(iid)
        for c in need:
            counts[c] += 1
        if all(v >= args.per_class for v in counts.values()):
            break
    print(f"frames to download: {len(chosen)} (~{len(chosen) * 3 / 1000:.1f} GB, deleted after cropping)")

    done = 0
    saved = defaultdict(int)

    def process(n_iid):
        n, iid = n_iid
        info = images[iid]
        path = fetch_frame(info["file_name"])
        if path is None:
            return {}
        image = cv2.imread(str(path))
        out = {}
        if image is not None:
            where = "holdout" if n % HOLDOUT_EVERY == 0 else "raw"
            stem = Path(info["file_name"]).stem
            group = f"uvh{stem}"
            others = 0
            for k, a in enumerate(by_image[iid]):
                if a["category_id"] in LOOKALIKE:
                    cls = LOOKALIKE[a["category_id"]]
                elif a["category_id"] in OTHER_IDS and others == 0:
                    cls, others = "other_vehicle", 1
                else:
                    continue
                dest = HERE / "data" / where / cls
                dest.mkdir(parents=True, exist_ok=True)
                cv2.imwrite(str(dest / f"{group}__{k}.jpg"), crop(image, a["bbox"]))
                out[(where, cls)] = out.get((where, cls), 0) + 1
        if not args.keep_frames:
            path.unlink(missing_ok=True)
        return out

    with ThreadPoolExecutor(max_workers=4) as pool:
        for out in pool.map(process, enumerate(chosen)):
            done += 1
            for k, v in out.items():
                saved[k] += v
            if done % 25 == 0 or done == len(chosen):
                print(f"  {done}/{len(chosen)} frames")

    for (where, cls), n in sorted(saved.items()):
        print(f"data/{where}/{cls:16s} {n:4d} crops")


if __name__ == "__main__":
    main()
