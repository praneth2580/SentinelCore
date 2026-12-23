import assert from "node:assert/strict";
import { test } from "node:test";
import { analysisPathConfig, desiredPathConfig, pathNeedsUpdate, withoutCredentials, type PathConfig } from "./mediamtx/client.js";

const camera = { stream_path: "gate", source_url: "rtsp://admin:s3cret@192.168.1.20:554/stream1", record: true };
const desired = desiredPathConfig(camera);
// What MediaMTX reports back for that path: the password is hidden.
const reported: PathConfig = { ...desired, source: "rtsp://<hidden>@192.168.1.20:554/stream1" };

test("addresses compare without user name and password", () => {
  assert.equal(withoutCredentials("rtsp://admin:s3cret@10.0.0.2:554/s"), "rtsp://10.0.0.2:554/s");
  assert.equal(withoutCredentials("rtsp://<hidden>@10.0.0.2:554/s"), "rtsp://10.0.0.2:554/s");
  assert.equal(withoutCredentials("rtsp://10.0.0.2:554/s"), "rtsp://10.0.0.2:554/s");
  assert.equal(withoutCredentials("publisher"), "publisher");
});

test("a camera with a password is not reconfigured every cycle", () => {
  assert.equal(pathNeedsUpdate(reported, desired), false);
  assert.equal(pathNeedsUpdate(reported, desired, JSON.stringify(desired)), false);
});

test("real changes are reconfigured", () => {
  assert.equal(pathNeedsUpdate({ ...reported, source: "rtsp://<hidden>@192.168.1.21:554/stream1" }, desired), true);
  assert.equal(pathNeedsUpdate({ ...reported, record: false }, desired), true);
  assert.equal(pathNeedsUpdate({ ...reported, rtspTransport: "automatic" }, desired), true);
  // A new password looks the same in MediaMTX's report; what was last sent tells them apart.
  const newPassword = desiredPathConfig({ ...camera, source_url: "rtsp://admin:n3w@192.168.1.20:554/stream1" });
  assert.equal(pathNeedsUpdate(reported, newPassword, JSON.stringify(desired)), true);
});

test("RTSP cameras are pulled over TCP", () => {
  assert.equal(desired.rtspTransport, "tcp");
  assert.equal(desiredPathConfig({ ...camera, source_url: "publisher" }).rtspTransport, "automatic");
  assert.equal(desiredPathConfig({ ...camera, source_url: "rtmp://10.0.0.2/live" }).rtspTransport, "automatic");
});

test("a camera's smaller stream is pulled for the AI engine and never recorded", () => {
  const sub = analysisPathConfig({ ...camera, record: true, analysis_source_url: "rtsp://admin:pw@192.168.1.20:554/stream2" });
  assert.equal(sub.source, "rtsp://admin:pw@192.168.1.20:554/stream2");
  assert.equal(sub.record, false);
  assert.equal(sub.rtspTransport, "tcp");
});
