"""Reads a camera's video for analysis, keeping only the newest frame.

Decoding is usually the biggest cost: a 1080p camera at 25-30 frames a second keeps a third of a
processor core busy, though the engine only looks at a few frames a second. So decoding runs in an
ffmpeg process that, where the computer allows,

- decodes on the Intel graphics (VA-API) and shrinks the picture there too, so the processor only
  receives small frames;
- passes on only as many frames a second as the engine can use, already reduced in size.

A thread reads those frames and keeps the newest, so a slow check never leaves the engine looking
at old video. Without ffmpeg (running from source without it), OpenCV reads the stream instead.
"""

import logging
import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from typing import Protocol

import numpy as np

log = logging.getLogger(__name__)

VAAPI_DEVICE = "/dev/dri/renderD128"
# Frames handed to the engine are at most this wide: enough for event pictures; detection
# itself works on 416×416 and movement on 320×180.
MAX_WIDTH = 1280
OPEN_TIMEOUT = 15.0


@dataclass(frozen=True)
class Frame:
    image: np.ndarray
    at: float  # time.monotonic() when it arrived


class FrameSource(Protocol):
    def open(self) -> bool: ...
    def latest(self, timeout: float) -> Frame | None: ...
    def cpu_seconds(self) -> float | None: ...
    def close(self) -> None: ...


def ffmpeg_path() -> str | None:
    return shutil.which("ffmpeg")


def vaapi_works(ffmpeg: str | None = None, device: str = VAAPI_DEVICE) -> bool:
    """Whether ffmpeg can decode on the graphics here: the device exists, is ours and initialises."""
    ffmpeg = ffmpeg or ffmpeg_path()
    if not ffmpeg or not os.access(device, os.R_OK | os.W_OK):
        return False
    try:
        result = subprocess.run(
            [ffmpeg, "-v", "error", "-init_hw_device", f"vaapi=va:{device}", "-f", "lavfi", "-i",
             "nullsrc=s=64x64", "-vf", "format=nv12,hwupload", "-frames:v", "1", "-f", "null", "-"],
            capture_output=True, timeout=15, check=False)
        return result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def output_size(width: int, height: int, max_width: int = MAX_WIDTH) -> tuple[int, int]:
    """The camera's picture reduced to at most max_width wide, same shape, even sides."""
    if width > max_width:
        height = round(height * max_width / width)
        width = max_width
    return width - width % 2, height - height % 2


def ffmpeg_command(ffmpeg: str, url: str, size: tuple[int, int], fps: float, vaapi: bool,
                   device: str = VAAPI_DEVICE) -> list[str]:
    width, height = size
    rtsp = ["-rtsp_transport", "tcp"] if url.startswith(("rtsp://", "rtsps://")) else []
    if vaapi:
        decode = ["-hwaccel", "vaapi", "-hwaccel_device", device, "-hwaccel_output_format", "vaapi"]
        # Frames stay on the graphics until they are small; only then are they copied out.
        filters = f"fps={fps:g},scale_vaapi=w={width}:h={height}:format=nv12,hwdownload,format=nv12"
    else:
        decode = []
        filters = f"fps={fps:g},scale={width}:{height}:flags=fast_bilinear"
    return [ffmpeg, "-nostdin", "-v", "error", *rtsp, "-fflags", "nobuffer", "-flags", "low_delay",
            *decode, "-i", url, "-an", "-sn", "-dn", "-vf", filters,
            "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1"]


def probe_size(url: str, timeout: float = OPEN_TIMEOUT) -> tuple[int, int] | None:
    """The stream's picture size, from ffprobe."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None
    rtsp = ["-rtsp_transport", "tcp"] if url.startswith(("rtsp://", "rtsps://")) else []
    try:
        result = subprocess.run([ffprobe, "-v", "error", *rtsp, "-select_streams", "v:0", "-show_entries",
                                 "stream=width,height", "-of", "csv=p=0:s=x", url],
                                capture_output=True, text=True, timeout=timeout, check=False)
        width, height = (int(v) for v in result.stdout.strip().splitlines()[0].split("x")[:2])
    except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
        return None
    # A stream that is starting badly (heavy packet loss) can report no size yet: try again later.
    return (width, height) if width > 0 and height > 0 else None


class _Latest:
    """The newest frame from a reader thread; older ones are dropped."""

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._frame: Frame | None = None
        self._taken: Frame | None = None
        self.ended = False

    def put(self, frame: Frame) -> None:
        with self._cond:
            self._frame = frame
            self._cond.notify_all()

    def end(self) -> None:
        with self._cond:
            self.ended = True
            self._cond.notify_all()

    def take(self, timeout: float) -> Frame | None:
        """The newest frame not yet taken; waits for one. None if the stream ended or timed out."""
        deadline = time.monotonic() + timeout
        with self._cond:
            while self._frame is None or self._frame is self._taken:
                remaining = deadline - time.monotonic()
                if self.ended or remaining <= 0:
                    return None
                self._cond.wait(remaining)
            self._taken = self._frame
            return self._frame


class FFmpegSource:
    """Decodes a stream in an ffmpeg process at a reduced size and frame rate."""

    def __init__(self, url: str, fps: float, vaapi: bool, ffmpeg: str, max_width: int = MAX_WIDTH,
                 size_probe=probe_size) -> None:
        self._url = url
        self._fps = fps
        self.vaapi = vaapi
        self._ffmpeg = ffmpeg
        self._max_width = max_width
        self._size_probe = size_probe
        self._process: subprocess.Popen | None = None
        self._latest = _Latest()
        self.failed_early = False  # ended before the first frame: the decoder may be the problem

    def open(self) -> bool:
        size = self._size_probe(self._url)
        if size is None:
            return False
        self.size = output_size(*size, self._max_width)
        if min(self.size) < 2:
            return False  # no picture size yet (0x0 makes every frame empty): try again later
        command = ffmpeg_command(self._ffmpeg, self._url, self.size, self._fps, self.vaapi)
        try:
            self._process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                             stdin=subprocess.DEVNULL, bufsize=0)
        except OSError as exc:
            log.warning("cannot start ffmpeg: %s", exc)
            return False
        self._threads = [threading.Thread(target=self._read, name="frames", daemon=True),
                         threading.Thread(target=self._drain_errors, name="frames-log", daemon=True)]
        for thread in self._threads:
            thread.start()
        return True

    def _read(self) -> None:
        width, height = self.size
        frame_bytes = width * height * 3
        stdout = self._process.stdout
        got_any = False
        while True:
            buffer = bytearray(frame_bytes)
            view, filled = memoryview(buffer), 0
            while filled < frame_bytes:
                n = stdout.readinto(view[filled:])
                if not n:
                    self.failed_early = not got_any
                    self._latest.end()
                    return
                filled += n
            got_any = True
            image = np.frombuffer(buffer, np.uint8).reshape(height, width, 3)
            self._latest.put(Frame(image, time.monotonic()))

    def _drain_errors(self) -> None:
        # ffmpeg's messages can include the stream address (and its password): count, don't log.
        self.errors = 0
        for _ in self._process.stderr:
            self.errors += 1

    def latest(self, timeout: float) -> Frame | None:
        return self._latest.take(timeout)

    def cpu_seconds(self) -> float | None:
        """Processor time the ffmpeg process has used so far (Linux)."""
        if self._process is None:
            return None
        try:
            with open(f"/proc/{self._process.pid}/stat") as stat:
                fields = stat.read().rsplit(")", 1)[1].split()
            return (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK")
        except (OSError, ValueError, IndexError):
            return None  # the process has ended

    def close(self) -> None:
        if self._process:
            if self._process.poll() is None:
                self._process.terminate()
            try:
                self._process.wait(5)
            except subprocess.TimeoutExpired:
                self._process.kill()
                self._process.wait()
            for thread in self._threads:
                thread.join(2)
            self._process.stdout.close()
            self._process.stderr.close()
        self._latest.end()


class OpenCVSource:
    """Fallback without ffmpeg: OpenCV decodes every frame; the newest is kept."""

    def __init__(self, url: str) -> None:
        self._url = url
        self._latest = _Latest()
        self._stop = threading.Event()
        self.vaapi = False
        self.failed_early = False

    def open(self) -> bool:
        import cv2

        os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
        self._capture = cv2.VideoCapture(self._url, cv2.CAP_FFMPEG)
        if not self._capture.isOpened():
            return False
        threading.Thread(target=self._read, name="frames", daemon=True).start()
        return True

    def _read(self) -> None:
        while not self._stop.is_set():
            ok, image = self._capture.read()
            if not ok:
                break
            self._latest.put(Frame(image, time.monotonic()))
        self._capture.release()
        self._latest.end()

    def latest(self, timeout: float) -> Frame | None:
        return self._latest.take(timeout)

    def cpu_seconds(self) -> float | None:
        return None  # decoding shares the engine's own process; not measured separately

    def close(self) -> None:
        self._stop.set()
        self._latest.end()


class DecoderChoice:
    """Which decoder new streams use. If the graphics fail on a stream, that camera uses the processor."""

    def __init__(self, ffmpeg: str | None, vaapi: bool) -> None:
        self.ffmpeg = ffmpeg
        self.vaapi = vaapi

    @property
    def name(self) -> str:
        if not self.ffmpeg:
            return "processor"
        return "Intel graphics" if self.vaapi else "processor"

    def source(self, url: str, fps: float, vaapi_ok: bool = True) -> FrameSource:
        if not self.ffmpeg:
            return OpenCVSource(url)
        return FFmpegSource(url, fps, self.vaapi and vaapi_ok, self.ffmpeg)
