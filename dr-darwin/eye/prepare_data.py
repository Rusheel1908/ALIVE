"""Split raw photos into train/val (and optional test) folders for YOLO classification.

Put photos in:
  data/raw/ambulance/          ambulances on Force Traveller AND Eeco bodies
  data/raw/force_traveller/    plain Travellers (tour, staff, school)
  data/raw/eeco/               plain Eecos (taxi, cargo, private)
  data/raw/other_vehicle/      cars, autos, buses, trucks, bikes

Grouping: photos of the SAME vehicle must stay together, otherwise validation
accuracy looks better than it really is. Name files  <group>__<anything>.jpg
(two underscores), e.g.  kr01ab1234__front.jpg, kr01ab1234__side.jpg
extract_frames.py already names frames  <video>__f0001.jpg, so one video = one group.
Files without "__" are each their own group.

Optional final test set (different places, never used in training):
  data/holdout/<class>/

Then run:  python prepare_data.py
Result:    data/dataset/{train,val[,test]}/<class>/
"""

import random
import shutil
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW = HERE / "data" / "raw"
HOLDOUT = HERE / "data" / "holdout"
OUT = HERE / "data" / "dataset"
CLASSES = ["ambulance", "force_traveller", "eeco", "other_vehicle"]
VAL_SPLIT = 0.2
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
GROUP_SEP = "__"
SEED = 42


def images_in(folder: Path) -> list[Path]:
    return sorted(p for p in folder.glob("*") if p.suffix.lower() in IMAGE_EXTS)


def group_of(path: Path) -> str:
    stem = path.stem
    return stem.split(GROUP_SEP, 1)[0] if GROUP_SEP in stem else stem


def copy_all(files: list[Path], dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    for f in files:
        shutil.copy2(f, dest / f.name)


def main() -> None:
    random.seed(SEED)
    if OUT.exists():
        shutil.rmtree(OUT)

    present = [c for c in CLASSES if (RAW / c).exists() and images_in(RAW / c)]
    missing = [c for c in CLASSES if c not in present]
    if "ambulance" not in present or len(present) < 2:
        raise SystemExit(f"Need photos in {RAW / 'ambulance'} and at least one other class")
    if missing:
        print(f"WARNING: no photos yet for {', '.join(missing)}; training without them")

    for cls in present:
        files = images_in(RAW / cls)

        groups: dict[str, list[Path]] = defaultdict(list)
        for f in files:
            groups[group_of(f)].append(f)
        if len(groups) < 2:
            raise SystemExit(f"{cls}: need photos of at least 2 different vehicles/videos")

        # Fill val with whole groups until it holds ~VAL_SPLIT of the images.
        names = list(groups)
        random.shuffle(names)
        target = len(files) * VAL_SPLIT
        val, train = [], []
        for name in names:
            take_val = (sum(map(len, val)) < target and len(val) < len(names) - 1) or not val
            (val if take_val else train).append(groups[name])

        val_files = [f for g in val for f in g]
        train_files = [f for g in train for f in g]
        copy_all(train_files, OUT / "train" / cls)
        copy_all(val_files, OUT / "val" / cls)

        test_files = images_in(HOLDOUT / cls) if (HOLDOUT / cls).exists() else []
        if test_files:
            copy_all(test_files, OUT / "test" / cls)

        print(
            f"{cls:16s} train={len(train_files):4d} ({len(train)} groups)  "
            f"val={len(val_files):4d} ({len(val)} groups)  test={len(test_files):4d}"
        )


if __name__ == "__main__":
    main()
