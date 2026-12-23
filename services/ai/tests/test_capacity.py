import unittest

from sentinel_ai.capacity import (MAX_INTERVAL, Hardware, Planner, benchmark, choose_providers, make_plan,
                                  parallel_runs)


def plan(cameras=4, seconds=0.05, parallel=2, preferred=0.5, model=True, map_ready=True, previous=None):
    return make_plan(cameras=cameras, seconds_per_check=seconds, parallel=parallel, preferred_interval=preferred,
                     model_loaded=model, map_ready=map_ready, previous=previous)


def statuses(p):
    return {f.key: f.status for f in p.features}


class MakePlanTest(unittest.TestCase):
    def test_fast_computer_keeps_the_preferred_rate(self):
        # 2 parallel runs of 50 ms with 70% headroom: 28 checks a second, plenty for 4 cameras at 2 each.
        p = plan()
        self.assertEqual(p.interval, 0.5)
        self.assertEqual(statuses(p), {"motion": "on", "person_detection": "on", "tracking": "on", "live_map": "on",
                                       "appearance": "on", "face_builder": "setup"})

    def test_slow_computer_checks_less_often(self):
        # 1 run of 400 ms: 1.75 checks a second shared by 4 cameras -> every 2.3 s.
        p = plan(seconds=0.4, parallel=1)
        self.assertAlmostEqual(p.interval, 2.3)
        self.assertEqual(statuses(p)["person_detection"], "on")
        self.assertEqual(statuses(p)["tracking"], "off")
        self.assertEqual(statuses(p)["live_map"], "off")
        self.assertIn("4 cameras", p.feature("tracking").reason)

    def test_very_slow_computer_limits_detection_and_caps_the_interval(self):
        p = plan(cameras=16, seconds=1.0, parallel=1)
        self.assertEqual(p.interval, MAX_INTERVAL)
        self.assertEqual(statuses(p)["person_detection"], "limited")

    def test_tracking_limited_between_one_and_one_and_a_half_checks_a_second(self):
        # 2 runs of 100 ms -> 14 a second shared by 12 cameras -> every 0.9 s (1.1 a second).
        p = plan(cameras=12, seconds=0.1, parallel=2)
        self.assertAlmostEqual(p.interval, 0.9)
        self.assertEqual(statuses(p)["tracking"], "limited")

    def test_fewer_cameras_turns_tracking_back_on(self):
        slow = plan(cameras=8, seconds=0.2, parallel=1)
        self.assertEqual(statuses(slow)["tracking"], "off")
        fewer = plan(cameras=1, seconds=0.2, parallel=1, previous=slow)
        self.assertEqual(statuses(fewer)["tracking"], "on")

    def test_tracking_needs_a_margin_to_come_back(self):
        off = plan(cameras=8, seconds=0.2, parallel=1)
        # Exactly 1 check a second: enough to stay on, not enough to come back on.
        borderline = dict(cameras=1, seconds=0.7, parallel=1, preferred=1.0)
        self.assertEqual(plan(**borderline, previous=None).interval, 1.0)
        self.assertEqual(statuses(plan(**borderline, previous=None))["tracking"], "limited")
        self.assertEqual(statuses(plan(**borderline, previous=off))["tracking"], "off")

    def test_small_changes_keep_the_previous_interval(self):
        first = plan(seconds=0.4, parallel=1)           # 2.3 s
        nudged = plan(seconds=0.42, parallel=1, previous=first)  # would be 2.4 s
        self.assertEqual(nudged.interval, first.interval)
        bigger = plan(seconds=0.6, parallel=1, previous=first)   # 3.4 s
        self.assertAlmostEqual(bigger.interval, 3.4)

    def test_no_model_means_motion_only(self):
        p = plan(model=False, seconds=None)
        self.assertEqual(statuses(p), {"motion": "on", "person_detection": "off", "tracking": "off", "live_map": "off",
                                       "appearance": "off", "face_builder": "off"})
        self.assertEqual(p.interval, 0.5)

    def test_map_not_set_up(self):
        p = plan(map_ready=False)
        self.assertEqual(statuses(p)["live_map"], "setup")
        self.assertTrue(p.is_on("tracking"))
        self.assertFalse(p.is_on("live_map"))

    def test_no_cameras(self):
        self.assertEqual(plan(cameras=0).interval, 0.5)


class PlannerTest(unittest.TestCase):
    def test_measured_checks_slowly_replace_the_benchmark(self):
        planner = Planner(parallel=1, preferred_interval=0.5, model_loaded=True, benchmark_seconds=0.05)
        planner.update(4, True)
        self.assertEqual(planner.interval, 0.5)
        for _ in range(200):  # real checks turn out to take 0.5 s (decoding, a busy machine...)
            planner.record(0.5)
        p, changed = planner.update(4, True)
        self.assertTrue(changed)
        self.assertAlmostEqual(p.interval, 2.9)  # 4 cameras / (1 / 0.5 s * 0.7) checks a second
        self.assertFalse(planner.is_on("tracking"))

    def test_update_reports_no_change_when_nothing_moved(self):
        planner = Planner(parallel=2, preferred_interval=0.5, model_loaded=True, benchmark_seconds=0.05)
        planner.update(3, True)
        _, changed = planner.update(3, True)
        self.assertFalse(changed)


class HardwareTest(unittest.TestCase):
    def test_prefers_an_accelerator(self):
        providers, name = choose_providers(["CPUExecutionProvider", "CUDAExecutionProvider"])
        self.assertEqual(providers, ("CUDAExecutionProvider", "CPUExecutionProvider"))
        self.assertEqual(name, "NVIDIA graphics card")

    def test_processor_only(self):
        self.assertEqual(choose_providers(["AzureExecutionProvider", "CPUExecutionProvider"]),
                         (("CPUExecutionProvider",), None))

    def test_parallel_runs(self):
        cpu = Hardware(cpus=8, memory_gb=16, accelerator=None, providers=("CPUExecutionProvider",))
        self.assertEqual(parallel_runs(cpu, 2), 4)
        self.assertEqual(parallel_runs(Hardware(1, 1, None, ("CPUExecutionProvider",)), 2), 1)
        gpu = Hardware(cpus=8, memory_gb=16, accelerator="NVIDIA graphics card", providers=("CUDAExecutionProvider",))
        self.assertEqual(parallel_runs(gpu, 2), 1)

    def test_benchmark_times_the_detector(self):
        calls = []
        seconds = benchmark(lambda frame: calls.append(frame.shape), runs=3, warmup=1)
        self.assertEqual(len(calls), 4)
        self.assertEqual(calls[0], (720, 1280, 3))
        self.assertGreaterEqual(seconds, 0)


if __name__ == "__main__":
    unittest.main()


class IntelAndDecodingTest(unittest.TestCase):
    def test_intel_graphics_only_when_openvino_sees_them(self):
        from sentinel_ai.capacity import OPENVINO, choose_providers
        providers, name = choose_providers([OPENVINO, "CPUExecutionProvider"], ["CPU", "GPU"])
        self.assertEqual(name, "Intel graphics")
        self.assertEqual(providers[0][0], OPENVINO)
        self.assertEqual(providers[0][1]["device_type"], "GPU")
        # The OpenVINO build installed on a computer without Intel graphics: the processor.
        self.assertEqual(choose_providers([OPENVINO, "CPUExecutionProvider"], ["CPU"]), (("CPUExecutionProvider",), None))
        # A graphics card is still preferred.
        self.assertEqual(choose_providers(["CUDAExecutionProvider", OPENVINO], ["GPU"])[1], "NVIDIA graphics card")

    def test_decoding_video_leaves_less_room_for_checks(self):
        planner = Planner(parallel=2, preferred_interval=0.2, model_loaded=True, benchmark_seconds=0.04, cpus=4)
        free, _ = planner.update(8, map_ready=False)
        planner.record_decode("a", 1.0)
        planner.record_decode("b", 1.0)
        busy, _ = planner.update(8, map_ready=False)
        self.assertAlmostEqual(planner.effective_parallel(), 1.0)
        self.assertGreater(busy.interval, free.interval)
        planner.forget_decode("a")
        planner.forget_decode("b")
        self.assertEqual(planner.effective_parallel(), 2)

    def test_decoding_does_not_slow_checks_on_an_accelerator(self):
        planner = Planner(parallel=1, preferred_interval=0.2, model_loaded=True, benchmark_seconds=0.02, cpus=4, accelerated=True)
        planner.record_decode("a", 3.5)
        self.assertEqual(planner.effective_parallel(), 1)
