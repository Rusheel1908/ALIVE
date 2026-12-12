"""Quick check from the command line:  python predict.py path/to/photo.jpg [more.jpg ...]"""

import json
import sys

import cv2

from eye import Eye


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("usage: python predict.py photo.jpg [more.jpg ...]")
    eye = Eye()
    for path in sys.argv[1:]:
        image = cv2.imread(path)
        if image is None:
            print(f"{path}: could not read")
            continue
        print(path, json.dumps(eye.analyze(image).to_dict(), indent=2))


if __name__ == "__main__":
    main()
