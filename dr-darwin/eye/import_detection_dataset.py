"""Import a YOLO *detection* ambulance dataset as classifier crops.

  python import_detection_dataset.py path/to/ambulance_dataset

Expects the layout of the Roboflow-derived "ambulance_dataset" (images/, labels/,
metadata.csv with a leakage_group column; label classes 0=force_traveller ambulance,
1=eeco_ambulance, 2=roof_siren; negatives have empty label files).

  - every ambulance box (class 0 or 1)          -> ambulance/
  - vehicles found by our detector in negatives -> other_vehicle/
  - the dataset's test split goes to data/holdout/, train+val to data/raw/
Crops are named <group>__<image>_<n>.jpg so prepare_data.py keeps a vehicle's
photos on one side of the train/val split.
"""

import csv
import sys
from pathlib import Path

import cv2
from ultralytics import YOLO

HERE = Path(__file__).resolve().parent
AMBULANCE_CLASS_IDS = {0, 1}         # force_traveller ambulance, eeco_ambulance
DETECTOR_VEHICLE_IDS = [2, 5, 7]     # COCO car, bus, truck (same as eye.py)
MIN_SIDE = 48                        # skip crops smaller than this (px)
PAD = 0.05                           # grow each box by 5% per side


def crop(image, x1, y1, x2, y2):
    h, w = image.shape[:2]
    px, py = (x2 - x1) * PAD, (y2 - y1) * PAD
    x1, y1 = max(0, int(x1 - px)), max(0, int(y1 - py))
    x2, y2 = min(w, int(x2 + px)), min(h, int(y2 + py))
    if min(x2 - x1, y2 - y1) < MIN_SIDE:
        return None
    return image[y1:y2, x1:x2]


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    src = Path(sys.argv[1])
    groups = {}
    with open(src / "metadata.csv", newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            groups[row["image_filename"]] = row["leakage_group"] or Path(row["image_filename"]).stem

    detector = YOLO(str(HERE / "models" / "yolo26n.pt"))
    counts = {}
    for split in ("train", "val", "test"):
        dest_root = HERE / "data" / ("holdout" if split == "test" else "raw")
        for img_path in sorted((src / "images" / split).glob("*.jpg")):
            image = cv2.imread(str(img_path))
            if image is None:
                continue
            h, w = image.shape[:2]
            group = groups.get(img_path.name, img_path.stem)
            label_file = src / "labels" / split / (img_path.stem + ".txt")
            lines = label_file.read_text().split() if label_file.exists() else []

            crops = []
            if lines:  # ambulance image: use the labelled boxes
                rows = [lines[i:i + 5] for i in range(0, len(lines), 5)]
                for cls, cx, cy, bw, bh in rows:
                    if int(cls) not in AMBULANCE_CLASS_IDS:
                        continue
                    cx, cy, bw, bh = float(cx) * w, float(cy) * h, float(bw) * w, float(bh) * h
                    crops.append(("ambulance", crop(image, cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2)))
            else:      # negative street scene: crop every vehicle our detector finds
                det = detector.predict(image, classes=DETECTOR_VEHICLE_IDS, conf=0.35, verbose=False)[0]
                for x1, y1, x2, y2 in det.boxes.xyxy.tolist():
                    crops.append(("other_vehicle", crop(image, x1, y1, x2, y2)))

            for n, (cls, c) in enumerate(crops):
                if c is None:
                    continue
                out = dest_root / cls
                out.mkdir(parents=True, exist_ok=True)
                cv2.imwrite(str(out / f"{group}__{img_path.stem}_{n}.jpg"), c)
                key = (dest_root.name, cls)
                counts[key] = counts.get(key, 0) + 1

    for (where, cls), n in sorted(counts.items()):
        print(f"data/{where}/{cls:14s} {n:4d} crops")


if __name__ == "__main__":
    main()
