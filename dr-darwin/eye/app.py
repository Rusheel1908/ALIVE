"""HTTP service for Dr Darwin Eye.

POST /check   form fields: junction (text), image (file)
  -> {"junction": ..., "ambulance": bool, "confidence": float, "label": ..., "vehicles": [...]}
GET  /health
"""

from __future__ import annotations

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from eye import Eye

app = FastAPI(title="Dr Darwin Eye")

try:
    eye: Eye | None = Eye()
    load_error = None
except FileNotFoundError as e:
    eye, load_error = None, str(e)


@app.get("/health")
def health() -> dict:
    return {"status": "ok" if eye else "no_model", "service": "dr-darwin-eye", "error": load_error}


@app.post("/check")
async def check(junction: str = Form(...), image: UploadFile = File(...)) -> dict:
    if eye is None:
        raise HTTPException(503, load_error)
    data = np.frombuffer(await image.read(), np.uint8)
    frame = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if frame is None:
        raise HTTPException(400, "Could not read the image")
    return {"junction": junction, **eye.analyze(frame).to_dict()}
