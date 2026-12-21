import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUserInput, parseUserTypeInput } from "./accounts.js";

const TYPE = "33333333-3333-3333-3333-333333333333";
const NOW = new Date("2026-12-21T12:00:00Z");
const valid = { username: "night-guard", password: "long enough pw", user_type_id: TYPE };

test("creating a user needs a username, password and type", () => {
  assert.ok(parseUserInput(valid, true, NOW).value);
  assert.match(parseUserInput({ ...valid, username: "x" }, true, NOW).error!, /username/);
  assert.match(parseUserInput({ ...valid, password: "short" }, true, NOW).error!, /password/);
  assert.match(parseUserInput({ ...valid, user_type_id: "nope" }, true, NOW).error!, /user type/);
});

test("profile fields are validated, trimmed, and cleared by empty strings", () => {
  const parsed = parseUserInput({ ...valid, full_name: "  Night Guard ", email: "guard@example.com", phone: "+91 98765 43210" }, true, NOW);
  assert.equal(parsed.value!.full_name, "Night Guard");
  assert.match(parseUserInput({ ...valid, email: "not-an-email" }, true, NOW).error!, /email/);
  assert.match(parseUserInput({ ...valid, phone: "call me" }, true, NOW).error!, /phone/);
  assert.deepEqual(parseUserInput({ email: "" }, false, NOW).value, { email: null });
});

test("expiry must be a future date, or null to remove it", () => {
  assert.ok(parseUserInput({ expires_at: "2027-01-31T00:00:00Z" }, false, NOW).value!.expires_at instanceof Date);
  assert.match(parseUserInput({ expires_at: "2026-01-01T00:00:00Z" }, false, NOW).error!, /future/);
  assert.match(parseUserInput({ expires_at: "soon" }, false, NOW).error!, /date/);
  assert.deepEqual(parseUserInput({ expires_at: null }, false, NOW).value, { expires_at: null });
});

test("an update only contains the fields sent", () => {
  assert.deepEqual(parseUserInput({ disabled: true }, false, NOW).value, { disabled: true });
  assert.deepEqual(parseUserInput({}, false, NOW).value, {});
});

test("user types: known rights only, deduplicated; scoped types need cameras", () => {
  const ok = parseUserTypeInput({ name: "Guard", permissions: ["live.view", "live.view"], all_cameras: true }, true);
  assert.deepEqual(ok.value!.permissions, ["live.view"]);
  assert.match(parseUserTypeInput({ name: "Guard", permissions: ["users.manage"], all_cameras: true }, true).error!, /rights/);
  assert.match(parseUserTypeInput({ name: "Guard", permissions: [], all_cameras: false }, true).error!, /camera/);
  assert.ok(parseUserTypeInput({ name: "Front desk", permissions: [], all_cameras: false, camera_ids: [TYPE] }, true).value);
  assert.match(parseUserTypeInput({ name: " ", permissions: [], all_cameras: true }, true).error!, /name/);
});
