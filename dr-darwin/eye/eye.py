"""Dr Darwin Eye: is there really an ambulance in this photo?

Two stages:
  1. Detector  (pretrained YOLO, COCO) finds vehicles in the junction frame.
  2. Classifier (our trained YOLO-cls) labels each vehicle crop as
     ambulance / force_traveller / eeco / other_vehicle.
     Bangalore ambulances are built on Force Traveller and Maruti Eeco bodies,
     so the plain versions are trained as lookalike classes.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, asdict
from pathlib import Path

import numpy as np
from ultralytics import YOLO

HERE = Path(__file__).resolve().parent
DETECTOR_WEIGHTS = os.getenv("EYE_DETECTOR", "yolo26n.pt")
CLASSIFIER_WEIGHTS = Path(os.getenv("EYE_CLASSIFIER", HERE / "models" / "eye-cls.pt"))
AMBULANCE_THRESHOLD = float(os.getenv("AMBULANCE_THRESHOLD", "0.80"))

# COCO class ids the detector should treat as vehicles
VEHICLE_CLASS_IDS = {2: "car", 5: "bus", 7: "truck"}
MIN_DETECTION_CONF = 0.35


@dataclass
class Vehicle:
    box: list[int]          # x1, y1, x2, y2 in pixels
    label: str              # ambulance / force_traveller / eeco / other_vehicle
    confidence: float       # classifier confidence for `label`
    ambulance_score: float  # classifier probability of "ambulance"


@dataclass
class EyeResult:
    ambulance: bool         # True only if an ambulance is seen above the threshold
    confidence: float       # best ambulance score in the frame
    label: str              # label of the most ambulance-like vehicle, or "no_vehicle"
    vehicles: list[Vehicle]

    def to_dict(self) -> dict:
        return asdict(self)


class Eye:
    def __init__(self) -> None:
        if not CLASSIFIER_WEIGHTS.exists():
            raise FileNotFoundError(
                f"Classifier not found at {CLASSIFIER_WEIGHTS}. Train it first with train.py."
            )
        self.detector = YOLO(DETECTOR_WEIGHTS)
        self.classifier = YOLO(str(CLASSIFIER_WEIGHTS))
        self.class_names: dict[int, str] = self.classifier.names
        self.ambulance_idx = next(i for i, n in self.class_names.items() if n == "ambulance")

    def _classify(self, crop: np.ndarray) -> tuple[str, float, float]:
        probs = self.classifier.predict(crop, verbose=False)[0].probs
        top = int(probs.top1)
        return self.class_names[top], float(probs.top1conf), float(probs.data[self.ambulance_idx])

    def analyze(self, image: np.ndarray) -> EyeResult:
        """`image` is a BGR array (as from cv2.imread / cv2.imdecode)."""
        det = self.detector.predict(
            image, classes=list(VEHICLE_CLASS_IDS), conf=MIN_DETECTION_CONF, verbose=False
        )[0]

        boxes = [list(map(int, b)) for b in det.boxes.xyxy.tolist()]
        h, w = image.shape[:2]
        if not boxes:
            # Close-up photo or detector miss: classify the whole frame.
            boxes = [[0, 0, w, h]]

        vehicles: list[Vehicle] = []
        for x1, y1, x2, y2 in boxes:
            crop = image[max(0, y1):min(h, y2), max(0, x1):min(w, x2)]
            if crop.size == 0:
                continue
            label, conf, amb = self._classify(crop)
            vehicles.append(Vehicle([x1, y1, x2, y2], label, round(conf, 4), round(amb, 4)))

        if not vehicles:
            return EyeResult(False, 0.0, "no_vehicle", [])

        best = max(vehicles, key=lambda v: v.ambulance_score)
        is_ambulance = best.label == "ambulance" and best.ambulance_score >= AMBULANCE_THRESHOLD
        return EyeResult(is_ambulance, best.ambulance_score, best.label, vehicles)
