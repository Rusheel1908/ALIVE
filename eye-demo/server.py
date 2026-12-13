"""Dr Darwin Eye, live demo: drop in a photo, see whether it is a real ambulance.

Runs fully offline: it loads the Eye's committed models directly, with no other service.

    dr-darwin\\eye\\.venv\\Scripts\\python eye-demo\\server.py
    then open http://localhost:5050
"""

from __future__ import annotations

import os
import sys
import webbrowser
from pathlib import Path

os.environ.setdefault("YOLO_OFFLINE", "1")  # never let Ultralytics reach for the internet

HERE = Path(__file__).resolve().parent
EYE_DIR = HERE.parent / "dr-darwin" / "eye"
sys.path.insert(0, str(EYE_DIR))

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import uvicorn  # noqa: E402
from fastapi import FastAPI, File, HTTPException, UploadFile  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402

from eye import AMBULANCE_THRESHOLD, Eye  # noqa: E402

PORT = int(os.getenv("DEMO_PORT", "5050"))

print("Loading Dr Darwin Eye models...")
eye = Eye()
eye.analyze(np.zeros((64, 64, 3), np.uint8))  # warm up so the first real photo is quick
print("Ready.")

app = FastAPI(title="Dr Darwin Eye demo")


@app.get("/")
def page() -> FileResponse:
    return FileResponse(HERE / "index.html")


@app.post("/check")
async def check(image: UploadFile = File(...)) -> dict:
    frame = cv2.imdecode(np.frombuffer(await image.read(), np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise HTTPException(400, "Could not read that image")
    result = eye.analyze(frame).to_dict()
    result["threshold"] = AMBULANCE_THRESHOLD
    return result


if __name__ == "__main__":
    print(f"Open http://localhost:{PORT}")
    if os.getenv("DEMO_NO_BROWSER") != "1":
        webbrowser.open(f"http://localhost:{PORT}")
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
