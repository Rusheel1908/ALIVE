"""Train the ambulance / force_traveller / eeco / other_vehicle classifier.

Run after prepare_data.py:  python train.py
The best model is copied to models/eye-cls.pt
"""

import argparse
import shutil
from pathlib import Path

import torch
from ultralytics import YOLO

HERE = Path(__file__).resolve().parent
DATASET = HERE / "data" / "dataset"
MODELS = HERE / "models"
IMGSZ = 224


def wilson_interval(p: float, n: int, z: float = 1.96) -> tuple[float, float]:
    """95% confidence range for an accuracy p measured on n images."""
    if n == 0:
        return 0.0, 1.0
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5) / (1 + z * z / n)
    return max(0.0, centre - half), min(1.0, centre + half)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--imgsz", type=int, default=IMGSZ)
    p.add_argument("--epochs", type=int, default=50)
    args = p.parse_args()

    device = 0 if torch.cuda.is_available() else "cpu"
    model = YOLO("yolo26n-cls.pt")  # small pretrained classifier, fine-tuned on our photos
    model.train(
        data=str(DATASET),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=32,        # fits a 4 GB GPU; lower it if you run out of memory
        patience=10,     # stop early if validation stops improving
        device=device,
        project=str(HERE / "runs"),
        name="eye-cls",
        exist_ok=True,
    )
    MODELS.mkdir(exist_ok=True)
    best = Path(model.trainer.best)
    shutil.copy2(best, MODELS / "eye-cls.pt")
    print(f"Saved {MODELS / 'eye-cls.pt'}")

    # Honest score on photos the model never saw (data/holdout -> dataset/test)
    if (DATASET / "test").exists():
        metrics = YOLO(str(MODELS / "eye-cls.pt")).val(
            data=str(DATASET), split="test", imgsz=args.imgsz, device=device,
            project=str(HERE / "runs"), name="eye-cls-test", exist_ok=True,
        )
        n = sum(1 for p in (DATASET / "test").rglob("*") if p.is_file())
        low, high = wilson_interval(metrics.top1, n)
        print(f"TEST accuracy (holdout): {metrics.top1:.1%} on {n} images "
              f"(95% range {low:.0%}-{high:.0%}; small test sets give wide ranges)")


if __name__ == "__main__":
    main()
