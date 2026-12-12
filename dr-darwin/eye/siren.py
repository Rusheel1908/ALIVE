"""Siren sound check (signal processing, no model needed).

Indian ambulance sirens (wail / yelp) are a strong single tone whose pitch keeps
sliding up and down between roughly 500 and 2000 Hz. Traffic noise has no clear
tone; horns have a tone but hold it steady (and only jump when another horn
starts). So we look for:
  1. tonal:   a clear peak in the 500-2000 Hz band in most short windows
  2. smooth:  the peak glides between neighbouring windows (noise peaks jump)
  3. moving:  the pitch keeps changing over ~0.1 s (horns hold still)
  4. sweep:   over the clip the pitch covers a wide range
Known trade-off: a hi-lo siren (two fixed alternating tones) scores low, because
it sounds like two horns taking turns.

Returns a score in [0, 1], or None if the audio is too short.
"""

from __future__ import annotations

import io
import wave

import numpy as np

BAND = (500.0, 2000.0)   # Hz
WINDOW_S = 0.03          # 30 ms analysis windows ...
HOP_S = 0.01             # ... every 10 ms, so even a fast yelp glides smoothly
MIN_SECONDS = 1.0
TONAL_RATIO = 12.0       # peak power vs. nearby bins to count as a clear tone
NEIGHBOUR_BINS = 10      # "nearby" = this many bins either side of the peak ...
PEAK_HALF_WIDTH = 2      # ... skipping the peak's own spread (Hann window ~ 2 bins)
EDGE_BINS = 2            # peaks this close to the band edge are rumble/hiss, not a tone
MAX_GLIDE_HZ = 150.0     # max pitch change per 10 ms for a siren (fast yelp ~ 110)
MOVE_LAG = 10            # compare pitch 10 hops (0.1 s) apart ...
MIN_MOVE_HZ = 40.0       # ... a siren has moved at least this much most of the time
FULL_SWEEP_HZ = 300.0    # pitch range that counts as a full siren sweep


def read_wav(data: bytes) -> tuple[np.ndarray, int]:
    """16-bit PCM WAV bytes -> mono float samples in [-1, 1], sample rate."""
    with wave.open(io.BytesIO(data)) as w:
        if w.getsampwidth() != 2:
            raise ValueError("Only 16-bit PCM WAV is supported")
        rate, channels = w.getframerate(), w.getnchannels()
        samples = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32)
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    return samples / 32768.0, rate


def local_background(spec: np.ndarray, peak_idx: np.ndarray) -> np.ndarray:
    """Median power of the bins near each window's peak (skipping the peak itself).

    A real tone towers over its neighbours; a sloped rumble or hiss does not,
    so comparing against the neighbourhood (not the whole band) avoids false tones.
    """
    out = np.empty(len(spec))
    for i, p in enumerate(peak_idx):
        lo, hi = max(0, p - NEIGHBOUR_BINS), min(spec.shape[1], p + NEIGHBOUR_BINS + 1)
        near = np.r_[spec[i, lo:max(lo, p - PEAK_HALF_WIDTH)], spec[i, min(hi, p + PEAK_HALF_WIDTH + 1):hi]]
        out[i] = np.median(near) if near.size else np.inf
    return out + 1e-12


def siren_score(samples: np.ndarray, rate: int) -> float | None:
    if len(samples) < rate * MIN_SECONDS:
        return None
    n, hop = int(rate * WINDOW_S), int(rate * HOP_S)
    starts = np.arange(0, len(samples) - n + 1, hop)
    windows = samples[starts[:, None] + np.arange(n)] * np.hanning(n)
    spectrum = np.abs(np.fft.rfft(windows, axis=1)) ** 2
    freqs = np.fft.rfftfreq(n, 1 / rate)
    band = (freqs >= BAND[0]) & (freqs <= BAND[1])
    spec, f = spectrum[:, band], freqs[band]

    peak_idx = spec.argmax(axis=1)
    peak_pow = spec.max(axis=1)
    local = local_background(spec, peak_idx)
    loud = peak_pow > 1e-6 * n                                   # ignore near-silent windows
    inside = (peak_idx >= EDGE_BINS) & (peak_idx < len(f) - EDGE_BINS)
    tonal = (peak_pow / local >= TONAL_RATIO) & loud & inside
    if tonal.sum() < MOVE_LAG * 2:
        return 0.0
    tonal_share = float(tonal.mean())
    pitch = f[peak_idx]

    pairs = tonal[1:] & tonal[:-1]
    smooth = float(np.mean(np.abs(np.diff(pitch))[pairs] <= MAX_GLIDE_HZ)) if pairs.any() else 0.0

    lagged = tonal[MOVE_LAG:] & tonal[:-MOVE_LAG]
    moves = np.abs(pitch[MOVE_LAG:] - pitch[:-MOVE_LAG])[lagged]
    moving = float(np.mean(moves >= MIN_MOVE_HZ)) if moves.size else 0.0

    tp = pitch[tonal]
    sweep = min(1.0, float(np.percentile(tp, 90) - np.percentile(tp, 10)) / FULL_SWEEP_HZ)

    score = min(1.0, tonal_share / 0.7) * smooth * min(1.0, moving / 0.6) * sweep
    return round(score, 4)
