import os
import stat
import sys
import tempfile
import textwrap
import threading
import time
import unittest

from sentinel_ai.frames import FFmpegSource, Frame, _Latest, ffmpeg_command, output_size


def fake_ffmpeg(frames: int, width: int, height: int, delay: float = 0.0) -> str:
    """An executable standing in for ffmpeg: writes numbered raw BGR frames, then exits."""
    path = os.path.join(tempfile.mkdtemp(), "ffmpeg")
    with open(path, "w") as f:
        f.write(textwrap.dedent(f"""\
            #!{sys.executable}
            import sys, time
            for i in range({frames}):
                sys.stdout.buffer.write(bytes([i % 256]) * ({width} * {height} * 3))
                sys.stdout.buffer.flush()
                time.sleep({delay})
            """))
    os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)
    return path


class FramesTest(unittest.TestCase):
    def test_pictures_are_reduced_keeping_their_shape(self):
        self.assertEqual(output_size(1920, 1080), (1280, 720))
        self.assertEqual(output_size(640, 360), (640, 360))
        self.assertEqual(output_size(2560, 1920), (1280, 960))
        self.assertEqual(output_size(1281, 721, 1281), (1280, 720))  # even sides

    def test_graphics_decoding_shrinks_before_copying_frames_out(self):
        command = ffmpeg_command("ffmpeg", "rtsp://h/cam", (640, 360), 5, vaapi=True)
        self.assertIn("-hwaccel", command)
        filters = command[command.index("-vf") + 1]
        self.assertLess(filters.index("scale_vaapi=w=640:h=360"), filters.index("hwdownload"))
        self.assertTrue(filters.startswith("fps=5,"))
        self.assertIn("tcp", command)
        software = ffmpeg_command("ffmpeg", "rtsp://h/cam", (640, 360), 2.5, vaapi=False)
        self.assertNotIn("-hwaccel", software)
        self.assertEqual(software[software.index("-vf") + 1], "fps=2.5,scale=640:360:flags=fast_bilinear")

    def test_only_the_newest_frame_is_handed_out(self):
        latest = _Latest()
        latest.put(Frame("a", 1.0))
        latest.put(Frame("b", 2.0))
        self.assertEqual(latest.take(0.1).image, "b")
        self.assertIsNone(latest.take(0.05))  # nothing newer yet
        threading.Timer(0.05, lambda: latest.put(Frame("c", 3.0))).start()
        self.assertEqual(latest.take(1.0).image, "c")
        latest.end()
        self.assertIsNone(latest.take(1.0))

    def test_reads_frames_from_ffmpeg(self):
        source = FFmpegSource("rtsp://h/cam", 5, vaapi=False, ffmpeg=fake_ffmpeg(3, 8, 4, delay=0.05),
                              size_probe=lambda url: (8, 4))
        self.assertTrue(source.open())
        frame = source.latest(5.0)
        self.assertEqual(frame.image.shape, (4, 8, 3))
        self.assertIsNotNone(source.cpu_seconds())
        while (next_frame := source.latest(5.0)) is not None:
            frame = next_frame
        self.assertEqual(frame.image[0, 0, 0], 2)  # the last one written
        self.assertFalse(source.failed_early)
        source.close()

    def test_notices_a_decoder_that_fails_before_any_frame(self):
        source = FFmpegSource("rtsp://h/cam", 5, vaapi=True, ffmpeg=fake_ffmpeg(0, 8, 4), size_probe=lambda url: (8, 4))
        self.assertTrue(source.open())
        self.assertIsNone(source.latest(5.0))
        self.assertTrue(source.failed_early)
        source.close()

    def test_stream_without_a_picture_size_does_not_open(self):
        # A stream starting with heavy packet loss can report 0x0: that must not give empty frames.
        for size in [(0, 0), (1, 1)]:
            source = FFmpegSource("rtsp://h/cam", 5, vaapi=False, ffmpeg="ffmpeg", size_probe=lambda url, s=size: s)
            self.assertFalse(source.open())

    def test_unreachable_stream_does_not_open(self):
        source = FFmpegSource("rtsp://h/cam", 5, vaapi=False, ffmpeg="ffmpeg", size_probe=lambda url: None)
        self.assertFalse(source.open())


if __name__ == "__main__":
    unittest.main()
