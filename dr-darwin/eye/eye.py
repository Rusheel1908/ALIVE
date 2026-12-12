"""Dr Darwin Eye: is there really an ambulance here?

Three clues:
  1. vision  - Detector (pretrained YOLO, COCO) finds vehicles; our classifier labels
               each crop ambulance / force_traveller / eeco / other_vehicle.
               Bangalore ambulances are built on Force Traveller and Maruti Eeco
               bodies, so the plain versions are trained as lookalike classes.
  2. lights  - red/blue roof lights blinking across several frames (lights.py)
  3. siren   - rising/falling siren tone in the audio (siren.py)

One photo  -> vision only.
Several frames (~1-2 s) -> vision + lights.   Plus audio -> all three.
The vision label must say "ambulance". Lights and siren are both signs the vehicle
is on an emergency call, so EITHER one counts as support:
    confidence = vision * (1 - SUPPORT_WEIGHT + SUPPORT_WEIGHT * max(lights, siren))
With no support, a clip tops out at 70%, below the 80% threshold: a lookalike
white van that isn't flashing and has no siren is rejected.
"""

from __future__ import annotations

import os
from collections import Counter
from dataclasses import dataclass, asdict, field
from pathlib import Path

import numpy as np
from ultralytics import YOLO

from lights import flashing_score
from siren import siren_score

HERE = Path(__file__).resolve().parent
# Both models live in models/ and are committed, so the Eye never needs internet.
DETECTOR_WEIGHTS = os.getenv("EYE_DETECTOR", str(HERE / "models" / "yolo26n.pt"))
CLASSIFIER_WEIGHTS = Path(os.getenv("EYE_CLASSIFIER", HERE / "models" / "eye-cls.pt"))
AMBULANCE_THRESHOLD = float(os.getenv("AMBULANCE_THRESHOLD", "0.80"))

# Share of the confidence that depends on lights/siren support (when they can be measured)
SUPPORT_WEIGHT = 0.30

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
    ambulance: bool         # True only if vision says ambulance and confidence >= threshold
    confidence: float       # combined score of the available clues
    label: str              # label of the most ambulance-like vehicle, or "no_vehicle"
    vehicles: list[Vehicle]
    clues: dict = field(default_factory=dict)  # vision / lights / siren scores (None = not available)

    def to_dict(self) -> dict:
        return asdict(self)


def combine(clues: dict) -> float:
    vision = clues.get("vision") or 0.0
    support = [v for k, v in clues.items() if k != "vision" and v is not None]
    if not support:  # single photo, no audio: vision only
        return round(vision, 4)
    return round(vision * (1 - SUPPORT_WEIGHT + SUPPORT_WEIGHT * max(support)), 4)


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

    def vehicles(self, image: np.ndarray) -> list[Vehicle]:
        """Find and classify every vehicle in one BGR frame."""
        det = self.detector.predict(
            image, classes=list(VEHICLE_CLASS_IDS), conf=MIN_DETECTION_CONF, verbose=False
        )[0]
        boxes = [list(map(int, b)) for b in det.boxes.xyxy.tolist()]
        h, w = image.shape[:2]
        if not boxes:
            # Close-up photo or detector miss: classify the whole frame.
            boxes = [[0, 0, w, h]]

        found = []
        for x1, y1, x2, y2 in boxes:
            crop = image[max(0, y1):min(h, y2), max(0, x1):min(w, x2)]
            if crop.size == 0:
                continue
            label, conf, amb = self._classify(crop)
            found.append(Vehicle([x1, y1, x2, y2], label, round(conf, 4), round(amb, 4)))
        return found

    def analyze(self, image: np.ndarray) -> EyeResult:
        """One BGR photo: vision only."""
        return self.analyze_clip([image])

    def analyze_clip(
        self, frames: list[np.ndarray], audio: tuple[np.ndarray, int] | None = None
    ) -> EyeResult:
        """Several BGR frames of the same scene (~1-2 s), optionally with audio (samples, rate)."""
        per_frame = [self.vehicles(f) for f in frames]
        best = [max(vs, key=lambda v: v.ambulance_score) for vs in per_frame if vs]
        if not best:
            return EyeResult(False, 0.0, "no_vehicle", [], {"vision": None, "lights": None, "siren": None})

        kept = [f for f, vs in zip(frames, per_frame) if vs]
        vision = round(float(np.median([v.ambulance_score for v in best])), 4)
        label = Counter(v.label for v in best).most_common(1)[0][0]
        clues = {
            "vision": vision,
            "lights": flashing_score(kept, [v.box for v in best]),
            "siren": siren_score(*audio) if audio is not None else None,
        }
        confidence = combine(clues)
        is_ambulance = label == "ambulance" and confidence >= AMBULANCE_THRESHOLD

        top_frame = int(np.argmax([v.ambulance_score for v in best]))
        vehicles = [vs for vs in per_frame if vs][top_frame]
        return EyeResult(is_ambulance, confidence, label, vehicles, clues)
