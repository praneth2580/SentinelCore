import assert from "node:assert/strict";
import { test } from "node:test";
import { can, cameraScope, canSeeCamera, isPermission, type AuthUser } from "./auth/access.js";

const CAM_A = "11111111-1111-1111-1111-111111111111";
const CAM_B = "22222222-2222-2222-2222-222222222222";

function user(overrides: Partial<AuthUser>): AuthUser {
  return {
    id: "u", username: "u", full_name: null, type_id: "t", type_name: "Guard",
    is_administrator: false, permissions: [], camera_ids: null, ...overrides,
  };
}

test("rights come from the user type", () => {
  const guard = user({ permissions: ["live.view", "events.view"] });
  assert.equal(can(guard, "live.view"), true);
  assert.equal(can(guard, "recordings.view"), false);
  assert.equal(can(guard, "cameras.manage"), false);
});

test("Administrators have every right and every camera", () => {
  const admin = user({ is_administrator: true, permissions: [], camera_ids: [CAM_A] });
  assert.equal(can(admin, "audit.view"), true);
  assert.equal(canSeeCamera(admin, CAM_B), true);
  assert.equal(cameraScope(admin), null);
});

test("camera access: all cameras, or only the listed ones", () => {
  assert.equal(canSeeCamera(user({ camera_ids: null }), CAM_B), true);
  const frontDesk = user({ camera_ids: [CAM_A] });
  assert.equal(canSeeCamera(frontDesk, CAM_A), true);
  assert.equal(canSeeCamera(frontDesk, CAM_B), false);
  assert.equal(canSeeCamera(frontDesk, null), false, "events without a camera stay hidden from scoped users");
  assert.deepEqual(cameraScope(frontDesk), [CAM_A]);
});

test("user and user-type management is not a grantable right", () => {
  assert.equal(isPermission("users.manage"), false);
  assert.equal(isPermission("live.view"), true);
});
