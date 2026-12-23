#!/usr/bin/env bash
# Downloads detection models into data/models/.
#
#   scripts/download-models.sh            # yolox_tiny person model (default; good on a CPU)
#   scripts/download-models.sh yolox_nano # fastest, least accurate
#   scripts/download-models.sh yolox_s    # more accurate, slower (set PERSON_MODEL=yolox_s.onnx)
#   scripts/download-models.sh face       # YuNet face model, for face images from recordings
#
# Person models come from the official YOLOX releases (Apache-2.0):
#   https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0
# The face model comes from OpenCV's model collection (MIT):
#   https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet
set -euo pipefail

MODEL="${1:-yolox_tiny}"
case "$MODEL" in
  yolox_nano|yolox_tiny|yolox_s|yolox_m)
    FILE="${MODEL}.onnx"
    URL="https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/${FILE}" ;;
  face)
    FILE="face_detection_yunet_2023mar.onnx"
    URL="https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/${FILE}" ;;
  *) echo "Unknown model: $MODEL (use yolox_nano, yolox_tiny, yolox_s, yolox_m or face)" >&2; exit 1 ;;
esac

cd "$(dirname "$0")/.."
mkdir -p data/models
TARGET="data/models/${FILE}"

echo "Downloading ${MODEL} to ${TARGET}"
curl -fL --retry 3 -o "${TARGET}.part" "$URL"
mv "${TARGET}.part" "$TARGET"
echo "Done. Restart the AI engine to load it."
