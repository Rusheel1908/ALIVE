"""Train the ambulance / force_traveller / eeco / other_vehicle classifier.

Run after prepare_data.py:  python train.py
The best model is copied to models/eye-cls.pt
"""

import shutil
from pathlib import Path

import torch
from ultralytics import YOLO

HERE = Path(__file__).resolve().parent
DATASET = HERE / "data" / "dataset"
MODELS = HERE / "models"


def main() -> None:
    device = 0 if torch.cuda.is_available() else "cpu"
    model = YOLO("yolo26n-cls.pt")  # small pretrained classifier, fine-tuned on our photos
    model.train(
        data=str(DATASET),
        epochs=50,
        imgsz=224,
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
            data=str(DATASET), split="test", imgsz=224, device=device,
            project=str(HERE / "runs"), name="eye-cls-test", exist_ok=True,
        )
        print(f"TEST accuracy (holdout): {metrics.top1:.1%}")


if __name__ == "__main__":
    main()
