import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuthUser } from "./auth/access.js";
import { liveViewFor, parseLiveReport } from "./live-people.js";

const CAM_A = "11111111-1111-1111-1111-111111111111";
const CAM_B = "22222222-2222-2222-2222-222222222222";
const view = (camera_id: string) => ({ camera_id, people: 1, tracked: true, aspect: 1.7778,
  boxes: [{ id: "a1b2c3d4", box: [0.1, 0.2, 0.3, 0.9], vx: 0.05, vy: 0, extra: "dropped" }] });

const guard: AuthUser = { id: "u", username: "g", full_name: null, type_id: "t", type_name: "Guard",
  is_administrator: false, permissions: ["live.view"], camera_ids: [CAM_A] };

test("a live report is checked and trimmed to known fields", () => {
  const parsed = parseLiveReport({ cameras: [view(CAM_A)] });
  assert.deepEqual(parsed?.[0].boxes[0], { id: "a1b2c3d4", box: [0.1, 0.2, 0.3, 0.9], vx: 0.05, vy: 0 });
  assert.ok(parseLiveReport({ cameras: [{ ...view(CAM_A), people: 0, boxes: [] }] }));
  assert.equal(parseLiveReport({ cameras: [{ ...view(CAM_A), interval: 0.2 }] })?.[0].interval, 0.2);
  assert.equal(parseLiveReport({ cameras: [view(CAM_A)] })?.[0].interval, 0.5);
  assert.equal(parseLiveReport({ cameras: [{ ...view(CAM_A), interval: -1 }] }), null);
  assert.equal(parseLiveReport({ cameras: [{ ...view(CAM_A), camera_id: "x" }] }), null);
  assert.equal(parseLiveReport({ cameras: [{ ...view(CAM_A), boxes: [{ id: "a", box: [0, 0, 1], vx: 0, vy: 0 }] }] }), null);
  assert.equal(parseLiveReport({ cameras: [{ ...view(CAM_A), aspect: 0 }] }), null);
  assert.equal(parseLiveReport({}), null);
});

test("viewers get only cameras they may watch live", () => {
  const cameras = parseLiveReport({ cameras: [view(CAM_A), view(CAM_B)] })!;
  assert.deepEqual(liveViewFor(guard, cameras)?.cameras.map((c) => c.camera_id), [CAM_A]);
  assert.equal(liveViewFor({ ...guard, camera_ids: [CAM_B], permissions: [] }, cameras), null);
  assert.equal(liveViewFor({ ...guard, camera_ids: [] }, cameras), null);
});
