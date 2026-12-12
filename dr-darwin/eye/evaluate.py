"""Honest scorecard for the Eye classifier on data/holdout/ (never used in training).

  python evaluate.py [--model models/eye-cls.pt]

Reports, with 95% ranges:
  - per class: how often it is labelled correctly
  - false ambulances: lookalikes / other vehicles called "ambulance" at >= threshold
  - ambulance recall on sharp photos AND on CCTV-style copies of them
"""

import argparse
import random
from pathlib import Path

import cv2
from ultralytics import YOLO

from eye import AMBULANCE_THRESHOLD
from prepare_data import CLASSES, cctv_style, images_in
from train import wilson_interval

HERE = Path(__file__).resolve().parent


def rate(hits: int, n: int) -> str:
    if n == 0:
        return "   n/a"
    lo, hi = wilson_interval(hits / n, n)
    return f"{hits / n:6.1%}  ({hits}/{n}, 95% range {lo:.0%}-{hi:.0%})"


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--model", default=str(HERE / "models" / "eye-cls.pt"))
    args = p.parse_args()
    model = YOLO(args.model)
    names = model.names
    amb = next(i for i, n in names.items() if n == "ambulance")

    def predict(images):
        out = []
        for i in range(0, len(images), 64):
            out += model.predict(images[i:i + 64], verbose=False)
        return [(names[int(r.probs.top1)], float(r.probs.data[amb])) for r in out]

    print(f"model: {args.model}   threshold: {AMBULANCE_THRESHOLD}")
    print("\nPer class (top label correct):")
    false_amb = {}
    for cls in CLASSES:
        files = images_in(HERE / "data" / "holdout" / cls)
        if not files:
            print(f"  {cls:16s} no holdout photos")
            continue
        preds = predict([cv2.imread(str(f)) for f in files])
        correct = sum(1 for label, _ in preds if label == cls)
        print(f"  {cls:16s} {rate(correct, len(preds))}")
        if cls != "ambulance":
            false_amb[cls] = (sum(1 for label, s in preds if label == "ambulance" and s >= AMBULANCE_THRESHOLD), len(preds))

    print("\nFalse ambulances (called ambulance >= threshold; lower is better):")
    for cls, (hits, n) in false_amb.items():
        print(f"  {cls:16s} {rate(hits, n)}")

    amb_files = images_in(HERE / "data" / "holdout" / "ambulance")
    if amb_files:
        sharp = [cv2.imread(str(f)) for f in amb_files]
        rng = random.Random(7)
        cctv = [cctv_style(im, rng) for im in sharp]
        print("\nAmbulance recall (called ambulance >= threshold; higher is better):")
        for name, imgs in (("sharp photos", sharp), ("CCTV-style", cctv)):
            preds = predict(imgs)
            print(f"  {name:16s} {rate(sum(1 for l, s in preds if l == 'ambulance' and s >= AMBULANCE_THRESHOLD), len(preds))}")


if __name__ == "__main__":
    main()
