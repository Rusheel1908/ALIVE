"""Flag crops in the non-ambulance folders that the current model thinks are ambulances.

  python review_crops.py [--min 0.5]

Datasets like UVH-26 have no ambulance label, so real ambulances can hide inside
"Van" / "Tempo-traveller". This writes a contact sheet of suspicious crops to
data/review/ with numbered tiles, and lists their paths in data/review/suspects.txt.
Look at the sheet; move real ambulances into data/raw/ambulance/ (or holdout).
"""

import argparse
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

HERE = Path(__file__).resolve().parent
CHECK = ["force_traveller", "eeco", "other_vehicle"]
TILE = 160


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--min", type=float, default=0.5, help="flag if ambulance score >= this")
    args = p.parse_args()

    model = YOLO(str(HERE / "models" / "eye-cls.pt"))
    amb = next(i for i, n in model.names.items() if n == "ambulance")
    files = [f for where in ("raw", "holdout") for c in CHECK
             for f in sorted((HERE / "data" / where / c).glob("*.jpg"))]
    suspects = []
    for i in range(0, len(files), 64):
        batch = files[i:i + 64]
        for f, r in zip(batch, model.predict([str(f) for f in batch], verbose=False)):
            score = float(r.probs.data[amb])
            if score >= args.min:
                suspects.append((score, f))
    suspects.sort(reverse=True)

    out = HERE / "data" / "review"
    out.mkdir(parents=True, exist_ok=True)
    (out / "suspects.txt").write_text("".join(f"{n}\t{s:.2f}\t{f}\n" for n, (s, f) in enumerate(suspects)))
    tiles = []
    for n, (s, f) in enumerate(suspects):
        t = cv2.resize(cv2.imread(str(f)), (TILE, TILE))
        cv2.putText(t, f"{n} {s:.2f}", (4, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 255, 255), 2)
        tiles.append(t)
    for page in range(0, len(tiles), 48):
        chunk = tiles[page:page + 48]
        chunk += [np.zeros_like(chunk[0])] * (-len(chunk) % 8)
        sheet = np.vstack([np.hstack(chunk[r:r + 8]) for r in range(0, len(chunk), 8)])
        cv2.imwrite(str(out / f"suspects_{page // 48}.jpg"), sheet)
    print(f"checked {len(files)} crops, {len(suspects)} suspects -> {out}")


if __name__ == "__main__":
    main()
