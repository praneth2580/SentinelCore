#!/usr/bin/env bash
# Downloads a YOLOX person-detection model (Apache-2.0) into data/models/.
#
#   scripts/download-models.sh            # yolox_tiny (default; good on a CPU)
#   scripts/download-models.sh yolox_nano # fastest, least accurate
#   scripts/download-models.sh yolox_s    # more accurate, slower (set PERSON_MODEL=yolox_s.onnx)
#
# Models come from the official YOLOX releases:
#   https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0
set -euo pipefail

MODEL="${1:-yolox_tiny}"
case "$MODEL" in
  yolox_nano|yolox_tiny|yolox_s|yolox_m) ;;
  *) echo "Unknown model: $MODEL (use yolox_nano, yolox_tiny, yolox_s or yolox_m)" >&2; exit 1 ;;
esac

cd "$(dirname "$0")/.."
mkdir -p data/models
TARGET="data/models/${MODEL}.onnx"
URL="https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/${MODEL}.onnx"

echo "Downloading ${MODEL} to ${TARGET}"
curl -fL --retry 3 -o "${TARGET}.part" "$URL"
mv "${TARGET}.part" "$TARGET"
echo "Done. Restart the AI engine to load it."
