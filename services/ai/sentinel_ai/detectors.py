"""Frame detectors.

MotionDetector works out of the box with OpenCV frame differencing.
PersonDetector runs a YOLOX ONNX model (Apache-2.0); see scripts/download-models.sh.
"""

import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import cv2
import numpy as np

log = logging.getLogger(__name__)


@dataclass
class Detection:
    type: str                      # motion | person | vehicle | face
    label: str
    confidence: float
    # Normalized box (x1, y1, x2, y2), each 0..1, for object detections.
    bbox: tuple[float, float, float, float] | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


class Detector(Protocol):
    def detect(self, frame: np.ndarray) -> list[Detection]: ...


class MotionDetector:
    """Flags motion when enough pixels change between sampled frames. Keep one per camera."""

    def __init__(self, changed_fraction_threshold: float = 0.02) -> None:
        self._threshold = changed_fraction_threshold
        self._previous: np.ndarray | None = None

    def detect(self, frame: np.ndarray) -> list[Detection]:
        small = cv2.resize(frame, (320, 180))
        gray = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (21, 21), 0)
        previous, self._previous = self._previous, gray
        if previous is None:
            return []
        diff = cv2.absdiff(previous, gray)
        _, mask = cv2.threshold(diff, 25, 255, cv2.THRESH_BINARY)
        changed = float(np.count_nonzero(mask)) / mask.size
        if changed < self._threshold:
            return []
        return [Detection(type="motion", label="Motion", confidence=min(changed * 10, 1.0),
                          metadata={"changed_fraction": round(changed, 4)})]


def _yolox_grids(height: int, width: int) -> tuple[np.ndarray, np.ndarray]:
    """Grid offsets and strides for decoding raw YOLOX outputs (strides 8, 16, 32)."""
    grids, strides = [], []
    for stride in (8, 16, 32):
        xv, yv = np.meshgrid(np.arange(width // stride), np.arange(height // stride))
        grid = np.stack((xv, yv), 2).reshape(-1, 2)
        grids.append(grid)
        strides.append(np.full((grid.shape[0], 1), stride))
    return np.concatenate(grids).astype(np.float32), np.concatenate(strides).astype(np.float32)


def _letterbox(frame: np.ndarray, height: int, width: int) -> tuple[np.ndarray, float]:
    """YOLOX preprocessing: resize keeping aspect ratio, pad with 114, BGR, CHW float32, no normalization."""
    ratio = min(height / frame.shape[0], width / frame.shape[1])
    resized = cv2.resize(frame, (int(frame.shape[1] * ratio), int(frame.shape[0] * ratio)),
                         interpolation=cv2.INTER_LINEAR)
    padded = np.full((height, width, 3), 114, dtype=np.uint8)
    padded[: resized.shape[0], : resized.shape[1]] = resized
    return np.ascontiguousarray(padded.transpose(2, 0, 1), dtype=np.float32), ratio


def decode_yolox(raw: np.ndarray, grids: np.ndarray, strides: np.ndarray, ratio: float,
                 frame_shape: tuple[int, int], class_id: int, confidence: float,
                 nms_threshold: float) -> list[tuple[tuple[float, float, float, float], float]]:
    """Turns one image's raw YOLOX output (N, 5 + classes) into normalized boxes and scores."""
    return decode_yolox_classes(raw, grids, strides, ratio, frame_shape, {class_id: confidence},
                                nms_threshold)[class_id]


def decode_yolox_classes(raw: np.ndarray, grids: np.ndarray, strides: np.ndarray, ratio: float,
                         frame_shape: tuple[int, int], thresholds: dict[int, float],
                         nms_threshold: float) -> dict[int, list[tuple[tuple[float, float, float, float], float]]]:
    """Boxes and scores for several classes from one raw output, each with its own threshold."""
    out = raw.astype(np.float32, copy=True)
    out[:, :2] = (out[:, :2] + grids) * strides
    out[:, 2:4] = np.exp(out[:, 2:4]) * strides
    return {class_id: _class_boxes(out, ratio, frame_shape, class_id, confidence, nms_threshold)
            for class_id, confidence in thresholds.items()}


def _class_boxes(out: np.ndarray, ratio: float, frame_shape: tuple[int, int], class_id: int,
                 confidence: float, nms_threshold: float) -> list[tuple[tuple[float, float, float, float], float]]:
    scores = out[:, 4] * out[:, 5 + class_id]
    keep = scores >= confidence
    if not np.any(keep):
        return []
    centers, sizes, scores = out[keep, :2] / ratio, out[keep, 2:4] / ratio, scores[keep]
    top_left = centers - sizes / 2
    boxes = np.concatenate([top_left, sizes], axis=1)  # x, y, w, h in frame pixels
    indices = cv2.dnn.NMSBoxes(boxes.tolist(), scores.tolist(), confidence, nms_threshold)
    frame_h, frame_w = frame_shape
    results = []
    for i in np.array(indices).flatten():
        x, y, w, h = boxes[i]
        bbox = (max(x / frame_w, 0.0), max(y / frame_h, 0.0),
                min((x + w) / frame_w, 1.0), min((y + h) / frame_h, 1.0))
        results.append((bbox, float(scores[i])))
    return results


# Carried things the same COCO model finds, by class number (see appearance.py).
ITEM_CLASSES = {24: "backpack", 25: "umbrella", 26: "handbag", 28: "suitcase"}
ITEM_CONFIDENCE = 0.35


class PersonDetector:
    """People detection with an official YOLOX ONNX export (raw, undecoded outputs).

    One instance can be shared by all camera threads: onnxruntime sessions are thread-safe.
    """

    PERSON_CLASS = 0  # COCO

    def __init__(self, model_path: Path, confidence: float = 0.45, nms_threshold: float = 0.45,
                 threads: int = 2, providers: tuple = ("CPUExecutionProvider",)) -> None:
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        try:
            self._session = ort.InferenceSession(str(model_path), options, providers=list(providers))
        except Exception as exc:  # an accelerator listed but not usable (driver missing, etc.)
            if providers == ("CPUExecutionProvider",):
                raise
            log.warning("could not use %s (%s); using the processor",
                        providers[0] if isinstance(providers[0], str) else providers[0][0], exc)
            self._session = ort.InferenceSession(str(model_path), options, providers=["CPUExecutionProvider"])
        self.provider = self._session.get_providers()[0]
        # OpenVINO quietly falls back to the processor if the graphics can't take the model.
        if providers[0] != "CPUExecutionProvider" and self.provider == "CPUExecutionProvider":
            log.warning("the accelerator didn't take the model; detection runs on the processor")
        model_input = self._session.get_inputs()[0]
        self._input_name = model_input.name
        height, width = model_input.shape[2], model_input.shape[3]
        self._height = height if isinstance(height, int) else 416
        self._width = width if isinstance(width, int) else 416
        self._grids, self._strides = _yolox_grids(self._height, self._width)
        self._confidence = confidence
        self._nms_threshold = nms_threshold
        log.info("person detector loaded %s (%dx%d) on %s", model_path.name, self._width, self._height, self.provider)

    def detect(self, frame: np.ndarray) -> list[Detection]:
        return self.detect_with_items(frame, items=False)[0]

    def detect_with_items(self, frame: np.ndarray, items: bool = True) -> tuple[list[Detection], list[Detection]]:
        """People, and (from the same run of the model) bags, suitcases and umbrellas."""
        image, ratio = _letterbox(frame, self._height, self._width)
        raw = self._session.run(None, {self._input_name: image[None]})[0][0]
        if raw.shape[0] != self._grids.shape[0]:
            raise RuntimeError("model output doesn't match a raw YOLOX export; use the official YOLOX .onnx files")
        thresholds = {self.PERSON_CLASS: self._confidence}
        if items:
            thresholds |= {class_id: ITEM_CONFIDENCE for class_id in ITEM_CLASSES}
        found = decode_yolox_classes(raw, self._grids, self._strides, ratio, frame.shape[:2], thresholds,
                                     self._nms_threshold)
        people = [Detection(type="person", label="Person", confidence=score, bbox=bbox)
                  for bbox, score in found[self.PERSON_CLASS]]
        carried = [Detection(type="item", label=ITEM_CLASSES[class_id], confidence=score, bbox=bbox)
                   for class_id in ITEM_CLASSES if class_id in found for bbox, score in found[class_id]]
        return people, carried


def load_person_detector(model_path: Path, confidence: float, threads: int,
                         providers: tuple = ("CPUExecutionProvider",)) -> PersonDetector | None:
    if not model_path.is_file():
        log.warning("no person model at %s; person detection and the live map are off "
                    "(run scripts/download-models.sh)", model_path)
        return None
    return PersonDetector(model_path, confidence=confidence, threads=threads, providers=providers)
