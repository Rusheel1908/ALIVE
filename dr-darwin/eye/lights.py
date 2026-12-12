"""Flashing emergency-light check.

An ambulance on a call has red/blue lights on the roof that switch on and off a few
times a second. A parked white Eeco or Traveller has nothing blinking. Given the
same vehicle in several frames (about 1-2 s of video), we measure how much bright,
saturated red/blue light is in the roof area of each frame and how much it changes.

Returns a score in [0, 1]: ~0 = no blinking light, ~1 = clear on/off flashing.
"""

from __future__ import annotations

import cv2
import numpy as np

ROOF_FRACTION = 0.40      # top part of the vehicle box where light bars sit
MIN_FRAMES = 4            # fewer frames than this can't show blinking
MIN_ON_FRACTION = 0.004   # lit share of roof pixels that counts as "a light is on"


def _light_fraction(image: np.ndarray, box: list[int]) -> float:
    """Share of roof-area pixels that are bright, saturated red or blue."""
    x1, y1, x2, y2 = box
    h, w = image.shape[:2]
    x1, x2 = max(0, x1), min(w, x2)
    y1 = max(0, y1)
    y2 = min(h, y1 + max(1, int((y2 - y1) * ROOF_FRACTION)))
    roof = image[y1:y2, x1:x2]
    if roof.size == 0:
        return 0.0
    hsv = cv2.cvtColor(roof, cv2.COLOR_BGR2HSV)
    hue, sat, val = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    bright = (sat >= 120) & (val >= 200)
    red = (hue <= 10) | (hue >= 170)
    blue = (hue >= 100) & (hue <= 130)
    return float(np.mean(bright & (red | blue)))


def flashing_score(frames: list[np.ndarray], boxes: list[list[int]]) -> float | None:
    """`frames[i]` with the vehicle at `boxes[i]`. None if too few frames to judge."""
    if len(frames) < MIN_FRAMES:
        return None
    series = np.array([_light_fraction(f, b) for f, b in zip(frames, boxes)])
    peak = float(series.max())
    if peak < MIN_ON_FRACTION:
        return 0.0                                   # nothing lit at all
    swing = (peak - float(series.min())) / peak      # 0 = steady, 1 = fully on/off
    on = series > (series.min() + peak) / 2
    switches = int(np.count_nonzero(on[1:] != on[:-1]))
    blink = min(1.0, switches / 2)                   # need at least on->off->on
    return round(swing * blink, 4)
