"""HTTP service for Dr Darwin Eye.

POST /check   multipart form:
  junction  text                     required
  image     one photo                 - send one of these;
  images    several frames (~1-2 s)   - frames enable the flashing-light clue
  audio     16-bit PCM WAV, optional (enables the siren clue)
  -> {"junction", "ambulance", "confidence", "label", "vehicles", "clues"}
GET  /health
"""

from __future__ import annotations

import wave

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from eye import Eye
from siren import read_wav

MAX_FRAMES = 30

app = FastAPI(title="Dr Darwin Eye")

try:
    eye: Eye | None = Eye()
    load_error = None
except FileNotFoundError as e:
    eye, load_error = None, str(e)


@app.get("/health")
def health() -> dict:
    return {"status": "ok" if eye else "no_model", "service": "dr-darwin-eye", "error": load_error}


async def decode(upload: UploadFile) -> np.ndarray:
    frame = cv2.imdecode(np.frombuffer(await upload.read(), np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise HTTPException(400, f"Could not read the image {upload.filename!r}")
    return frame


@app.post("/check")
async def check(
    junction: str = Form(...),
    image: UploadFile | None = File(None),
    images: list[UploadFile] | None = File(None),
    audio: UploadFile | None = File(None),
) -> dict:
    if eye is None:
        raise HTTPException(503, load_error)
    uploads = ([image] if image else []) + (images or [])
    if not uploads:
        raise HTTPException(400, "Send an 'image' or one or more 'images'")
    if len(uploads) > MAX_FRAMES:
        raise HTTPException(400, f"At most {MAX_FRAMES} frames")
    frames = [await decode(u) for u in uploads]

    sound = None
    if audio is not None:
        try:
            sound = read_wav(await audio.read())
        except (wave.Error, ValueError, EOFError) as e:
            raise HTTPException(400, f"Could not read the audio; send 16-bit PCM WAV ({str(e) or type(e).__name__})")

    return {"junction": junction, **eye.analyze_clip(frames, sound).to_dict()}
