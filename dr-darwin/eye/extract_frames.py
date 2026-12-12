"""Turn videos into training photos.

  python extract_frames.py --class ambulance  clip1.mp4 clip2.mp4
  python extract_frames.py --class eeco --every 0.5 --dest holdout  street.mp4

Saves one frame every --every seconds (default 1.0) into data/<dest>/<class>/
named  <video>__f0001.jpg  so prepare_data.py keeps each video's frames together.
Use a different video per vehicle where possible; rename the videos to something
unique (e.g. the number plate) before extracting.
"""

import argparse
from pathlib import Path

import cv2

HERE = Path(__file__).resolve().parent
CLASSES = ["ambulance", "force_traveller", "eeco", "other_vehicle"]


def extract(video: Path, out_dir: Path, every: float) -> int:
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        print(f"{video}: could not open")
        return 0
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    step = max(1, round(fps * every))
    out_dir.mkdir(parents=True, exist_ok=True)

    saved = frame_no = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if frame_no % step == 0:
            saved += 1
            cv2.imwrite(str(out_dir / f"{video.stem}__f{saved:04d}.jpg"), frame)
        frame_no += 1
    cap.release()
    return saved


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--class", dest="cls", required=True, choices=CLASSES)
    p.add_argument("--every", type=float, default=1.0, help="seconds between saved frames")
    p.add_argument("--dest", choices=["raw", "holdout"], default="raw")
    p.add_argument("videos", nargs="+", type=Path)
    args = p.parse_args()

    out_dir = HERE / "data" / args.dest / args.cls
    for v in args.videos:
        n = extract(v, out_dir, args.every)
        print(f"{v.name}: {n} frames -> {out_dir}")


if __name__ == "__main__":
    main()
