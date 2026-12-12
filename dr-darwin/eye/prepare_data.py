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

CCTV-style copies: our ambulance photos are sharp and taken at street level, while
lookalikes from UVH-26 are grainy junction-camera frames. So the model can't learn
"grainy = not an ambulance", each TRAIN ambulance photo also gets one degraded copy
(smaller, blurrier, JPEG-compressed, washed out). Val/test stay untouched.
"""

import random
import shutil
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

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


CCTV_CLASSES = {"ambulance"}  # classes that only have street-level photos
EXTRA_COPIES = 1              # extra varied train copies per ambulance photo (class balance)


def cctv_style(image: np.ndarray, rng: random.Random) -> np.ndarray:
    """Make a sharp photo look like a far-away junction-camera crop."""
    h, w = image.shape[:2]
    short = rng.randint(60, 140)
    scale = short / min(h, w)
    if scale < 1:
        small = cv2.resize(image, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        image = cv2.resize(small, (w, h), interpolation=cv2.INTER_LINEAR)
    if rng.random() < 0.6:
        image = cv2.GaussianBlur(image, (3, 3), 0)
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV).astype(np.float32)
    hsv[..., 1] *= rng.uniform(0.6, 0.95)                  # washed-out colours
    hsv[..., 2] = hsv[..., 2] * rng.uniform(0.8, 1.1) + rng.uniform(-10, 15)
    image = cv2.cvtColor(np.clip(hsv, 0, 255).astype(np.uint8), cv2.COLOR_HSV2BGR)
    ok, jpg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, rng.randint(25, 55)])
    return cv2.imdecode(jpg, cv2.IMREAD_COLOR)


def varied_copy(image: np.ndarray, rng: random.Random) -> np.ndarray:
    """A mildly different version of a photo (crop, brightness), to balance a small class."""
    h, w = image.shape[:2]
    dx, dy = int(w * rng.uniform(0, 0.08)), int(h * rng.uniform(0, 0.08))
    image = image[dy:h - int(h * rng.uniform(0, 0.08)), dx:w - int(w * rng.uniform(0, 0.08))]
    return cv2.convertScaleAbs(image, alpha=rng.uniform(0.85, 1.15), beta=rng.uniform(-15, 15))


def add_copies(folder: Path, rng: random.Random) -> int:
    """For each original photo: one CCTV-style copy + EXTRA_COPIES varied copies."""
    n = 0
    for f in images_in(folder):
        image = cv2.imread(str(f))
        if image is None:
            continue
        cv2.imwrite(str(folder / f"{f.stem}_cctv.jpg"), cctv_style(image, rng))
        for k in range(EXTRA_COPIES):
            cv2.imwrite(str(folder / f"{f.stem}_var{k}.jpg"), varied_copy(image, rng))
        n += 1 + EXTRA_COPIES
    return n


def main() -> None:
    random.seed(SEED)
    rng = random.Random(SEED)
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
        cctv = add_copies(OUT / "train" / cls, rng) if cls in CCTV_CLASSES else 0

        test_files = images_in(HOLDOUT / cls) if (HOLDOUT / cls).exists() else []
        if test_files:
            copy_all(test_files, OUT / "test" / cls)

        print(
            f"{cls:16s} train={len(train_files):4d} ({len(train)} groups)  "
            f"val={len(val_files):4d} ({len(val)} groups)  test={len(test_files):4d}"
            + (f"  (+{cctv} CCTV-style/varied train copies)" if cctv else "")
        )


if __name__ == "__main__":
    main()
