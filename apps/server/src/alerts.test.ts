import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuthUser } from "./auth/access.js";
import { createSnapshotToken, decodeSnapshot, verifySnapshotToken } from "./event-snapshots.js";
import { headerValue } from "./notifications/channels.js";
import { composeMessage } from "./notifications/message.js";
import { Cooldowns, inSchedule, shouldAlert, type AlertPreferences } from "./notifications/rules.js";
import { parsePreferences, parseSettings } from "./notifications/validation.js";

const CAM_A = "11111111-1111-1111-1111-111111111111";
const CAM_B = "22222222-2222-2222-2222-222222222222";

const viewer: AuthUser = {
  id: "u1", username: "guard", full_name: null, type_id: "t", type_name: "Guard",
  is_administrator: false, permissions: ["events.view"], camera_ids: [CAM_A],
};

function prefs(overrides: Partial<AlertPreferences> = {}): AlertPreferences {
  return {
    user_id: "u1", enabled: true, paused_until: null, on_person: true, on_motion: false, on_camera_offline: true,
    all_cameras: true, camera_ids: [], schedule_enabled: false, schedule_start: "22:00", schedule_end: "06:00",
    schedule_days: [0, 1, 2, 3, 4, 5, 6], timezone: "UTC", cooldown_minutes: 2, push_enabled: true,
    telegram_enabled: false, telegram_chat_id: null, ntfy_enabled: false, ntfy_topic: null, email_enabled: false,
    ...overrides,
  };
}

const person = { id: "e1", camera_id: CAM_A, type: "person" };
const noon = new Date("2026-12-23T12:00:00Z"); // a Wednesday

test("alerts follow the event kinds the user picked", () => {
  assert.equal(shouldAlert(viewer, prefs(), person, noon), true);
  assert.equal(shouldAlert(viewer, prefs(), { ...person, type: "motion" }, noon), false);
  assert.equal(shouldAlert(viewer, prefs({ on_motion: true }), { ...person, type: "motion" }, noon), true);
  assert.equal(shouldAlert(viewer, prefs(), { ...person, type: "camera_online" }, noon), true);
  assert.equal(shouldAlert(viewer, prefs({ on_camera_offline: false }), { ...person, type: "camera_offline" }, noon), false);
});

test("no alerts when off, paused, or without the right to see activity", () => {
  assert.equal(shouldAlert(viewer, prefs({ enabled: false }), person, noon), false);
  assert.equal(shouldAlert(viewer, prefs({ paused_until: new Date(noon.getTime() + 60_000) }), person, noon), false);
  assert.equal(shouldAlert(viewer, prefs({ paused_until: new Date(noon.getTime() - 60_000) }), person, noon), true);
  assert.equal(shouldAlert({ ...viewer, permissions: ["live.view"] }, prefs(), person, noon), false);
});

test("alerts never cover cameras outside the user's type, whatever the preferences say", () => {
  assert.equal(shouldAlert(viewer, prefs(), { ...person, camera_id: CAM_B }, noon), false);
  assert.equal(shouldAlert(viewer, prefs({ all_cameras: false, camera_ids: [CAM_B] }), { ...person, camera_id: CAM_B }, noon), false);
  assert.equal(shouldAlert(viewer, prefs({ all_cameras: false, camera_ids: [CAM_B] }), person, noon), false);
  assert.equal(shouldAlert(viewer, prefs({ all_cameras: false, camera_ids: [CAM_A] }), person, noon), true);
});

test("a night window crosses midnight and belongs to the day it starts", () => {
  const night = { schedule_enabled: true, schedule_start: "22:00", schedule_end: "06:00", schedule_days: [5], timezone: "UTC" }; // Fridays
  assert.equal(inSchedule(night, new Date("2026-12-25T23:30:00Z")), true, "Friday 23:30");
  assert.equal(inSchedule(night, new Date("2026-12-26T05:59:00Z")), true, "Saturday 05:59, Friday's night");
  assert.equal(inSchedule(night, new Date("2026-12-26T06:00:00Z")), false, "Saturday 06:00");
  assert.equal(inSchedule(night, new Date("2026-12-26T23:30:00Z")), false, "Saturday night isn't picked");
  assert.equal(inSchedule(night, new Date("2026-12-25T05:00:00Z")), false, "Friday early morning is Thursday's night");
});

test("schedules use the user's time zone", () => {
  const evening = { schedule_enabled: true, schedule_start: "18:00", schedule_end: "23:00", schedule_days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" };
  assert.equal(inSchedule(evening, new Date("2026-12-23T13:00:00Z")), true, "18:30 in India");
  assert.equal(inSchedule(evening, new Date("2026-12-23T12:00:00Z")), false, "17:30 in India");
  assert.equal(inSchedule({ ...evening, schedule_enabled: false }, new Date("2026-12-23T12:00:00Z")), true);
  assert.equal(inSchedule({ ...evening, schedule_start: "09:00", schedule_end: "09:00" }, new Date("2026-12-23T12:00:00Z")), true, "same start and end is all day");
});

test("cooldown holds back repeat alerts per camera and kind", () => {
  const cooldowns = new Cooldowns();
  const t = 1_000_000;
  assert.equal(cooldowns.take("u1", person, 2, t), true);
  assert.equal(cooldowns.take("u1", person, 2, t + 60_000), false);
  assert.equal(cooldowns.take("u1", { ...person, camera_id: CAM_B }, 2, t + 60_000), true, "other camera");
  assert.equal(cooldowns.take("u1", { ...person, type: "motion" }, 2, t + 60_000), true, "other kind");
  assert.equal(cooldowns.take("u2", person, 2, t + 60_000), true, "other user");
  assert.equal(cooldowns.take("u1", person, 2, t + 120_000), true, "after the cooldown");
  assert.equal(cooldowns.take("u1", { ...person, type: "camera_offline" }, 5, t), true);
  assert.equal(cooldowns.take("u1", { ...person, type: "camera_online" }, 5, t + 1000), false, "offline and online share a cooldown");
  assert.equal(cooldowns.take("u1", person, 0, t + 120_001), true, "no cooldown");
});

test("messages say what happened, where and when, in the user's time zone", () => {
  const event = { id: "e1", type: "person", label: "Person", camera_id: CAM_A, camera_name: "Front gate", occurred_at: "2026-12-23T18:05:09Z" };
  const message = composeMessage(event, "Asia/Kolkata", "https://tower.example.ts.net/");
  assert.equal(message.title, "Person at Front gate");
  assert.equal(message.body, "Seen at 23:35:09.");
  assert.equal(message.path, `/recordings?at=2026-12-23T18%3A05%3A09.000Z&camera=${CAM_A}`);
  assert.equal(message.link, `https://tower.example.ts.net${message.path}`);
  assert.equal(composeMessage({ ...event, type: "camera_offline" }, "UTC", null).title, "Front gate went offline");
  assert.equal(composeMessage(event, "UTC", null).link, null);
  assert.equal(composeMessage({ ...event, label: "3 people" }, "UTC", null).title, "3 people at Front gate");
  assert.equal(composeMessage({ ...event, label: "<b>x</b>" }, "UTC", null).title, "Person at Front gate");
});

test("preference input is checked", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  assert.deepEqual(parsePreferences({ enabled: true, schedule_days: [3, 1, 1], schedule_start: "21:30" }, now).value,
    { enabled: true, schedule_days: [1, 3], schedule_start: "21:30" });
  assert.ok(parsePreferences({ enabled: "yes" }, now).error);
  assert.ok(parsePreferences({ schedule_start: "25:00" }, now).error);
  assert.ok(parsePreferences({ schedule_days: [7] }, now).error);
  assert.ok(parsePreferences({ timezone: "Mars/Olympus" }, now).error);
  assert.ok(parsePreferences({ camera_ids: ["not-a-uuid"] }, now).error);
  assert.ok(parsePreferences({ cooldown_minutes: -1 }, now).error);
  assert.ok(parsePreferences({ paused_until: "2026-12-22T00:00:00Z" }, now).error, "in the past");
  assert.ok(parsePreferences({ paused_until: "2027-03-01T00:00:00Z" }, now).error, "too far ahead");
  assert.equal(parsePreferences({ paused_until: null }, now).value?.paused_until, null);
  assert.ok(parsePreferences({ user_id: "someone-else" }, now).value, "unknown fields are ignored");
  assert.deepEqual(Object.keys(parsePreferences({ user_id: "x", telegram_chat_id: "1" }, now).value!), []);
});

test("channel settings are checked", () => {
  assert.equal(parseSettings({ portal_url: "https://tower.example.ts.net/" }).value?.portal_url, "https://tower.example.ts.net");
  assert.ok(parseSettings({ portal_url: "javascript:alert(1)" }).error);
  assert.ok(parseSettings({ portal_url: "https://user:pw@host" }).error);
  assert.ok(parseSettings({ telegram_bot_token: "nope" }).error);
  assert.ok(parseSettings({ telegram_bot_token: "123456789:AAH_abcdefghijklmnopqrstuvwxyz12345" }).value);
  assert.equal(parseSettings({ telegram_bot_token: "" }).value?.telegram_bot_token, null, "empty clears");
  assert.ok(parseSettings({ smtp_port: 70000 }).error);
  assert.ok(parseSettings({ smtp_host: "smtp.gmail.com\r\nRCPT" }).error);
  assert.equal(parseSettings({ ntfy_server: "" }).value?.ntfy_server, "https://ntfy.sh");
  assert.deepEqual(Object.keys(parseSettings({ vapid_private_key: "x" }).value!), [], "keys can't be set");
});

test("event pictures must be JPEGs", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  assert.deepEqual(decodeSnapshot(jpeg.toString("base64")), jpeg);
  assert.equal(decodeSnapshot(Buffer.from("<svg/>").toString("base64")), null);
  assert.equal(decodeSnapshot(""), null);
  assert.equal(decodeSnapshot(42), null);
});

test("ntfy headers stay ASCII", () => {
  assert.equal(headerValue("Person at Front gate"), "Person at Front gate");
  assert.equal(headerValue("Person at Café"), `=?UTF-8?B?${Buffer.from("Person at Café").toString("base64")}?=`);
  assert.match(headerValue("evil\r\nX-Injected: 1"), /^=\?UTF-8\?B\?/);
});

test("picture links work for their own event only, and expire", () => {
  const now = Date.now();
  const token = createSnapshotToken("event-1", now);
  assert.equal(verifySnapshotToken(token, "event-1", now), true);
  assert.equal(verifySnapshotToken(token, "event-2", now), false);
  assert.equal(verifySnapshotToken(token, "event-1", now + 8 * 86_400_000), false);
  const [expires, mac] = token.split(".");
  assert.equal(verifySnapshotToken(`${Number(expires) + 99999}.${mac}`, "event-1", now), false, "can't extend");
  assert.equal(verifySnapshotToken("garbage", "event-1", now), false);
});
