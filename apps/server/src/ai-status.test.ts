import assert from "node:assert/strict";
import { test } from "node:test";
import { currentAiStatus, parseAiStatus, publicAiStatus, setAiStatus, STALE_AFTER_MS } from "./ai-status.js";

const report = {
  hardware: { cpus: 4, memory_gb: 7.6, accelerator: null, decoder: "Intel graphics" },
  decode_cores: 0.12,
  model: "yolox_tiny.onnx",
  seconds_per_check: 0.0812,
  cameras: 3,
  interval: 0.5,
  features: [
    { key: "motion", status: "on", reason: "Movement is checked on every camera." },
    { key: "tracking", status: "off", reason: "Needs more speed." },
    { key: "live_map", status: "setup", reason: "Place a camera on the map." },
  ],
};

test("accepts a report and drops unknown fields", () => {
  const parsed = parseAiStatus({ ...report, extra: "x", hardware: { ...report.hardware, secret: 1 } });
  assert.deepEqual(parsed, report);
});

test("accepts a report without a model or timing", () => {
  assert.ok(parseAiStatus({ ...report, model: null, seconds_per_check: null }));
});

test("rejects malformed reports", () => {
  assert.equal(parseAiStatus(null), null);
  assert.equal(parseAiStatus({ ...report, hardware: { cpus: 0, memory_gb: null, accelerator: null } }), null);
  assert.equal(parseAiStatus({ ...report, cameras: -1 }), null);
  assert.equal(parseAiStatus({ ...report, features: [{ key: "x", status: "maybe", reason: "" }] }), null);
  assert.equal(parseAiStatus({ ...report, features: [{ key: "x", status: "on", reason: "r".repeat(501) }] }), null);
  assert.equal(parseAiStatus({ ...report, features: "on" }), null);
});

test("a report goes stale when the engine stops reporting", () => {
  const now = 1_000_000;
  setAiStatus(parseAiStatus(report)!, now);
  assert.equal(currentAiStatus(now + 1000)?.status.cameras, 3);
  assert.equal(currentAiStatus(now + STALE_AFTER_MS + 1), null);
  assert.deepEqual(publicAiStatus(now + STALE_AFTER_MS + 1), { running: false, features: [] });
});

test("people who aren't Administrators see features without hardware", () => {
  const now = 2_000_000;
  setAiStatus(parseAiStatus(report)!, now);
  const visible = publicAiStatus(now);
  assert.equal(visible.running, true);
  assert.equal(visible.features.length, 3);
  assert.equal("hardware" in visible, false);
});
