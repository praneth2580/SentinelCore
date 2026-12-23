import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuthUser } from "./auth/access.js";
import { createSnapshotToken, decodeSnapshot, verifySnapshotToken } from "./event-snapshots.js";
import { headerValue } from "./notifications/channels.js";
import { composeMessage, composeSummary } from "./notifications/message.js";
import { distanceMetres, isNearSite, isSiteAddress } from "./notifications/presence.js";
import {
  Cooldowns, deliveryFor, isAwake, nearby, shouldAlert, splitRecipients, type AlertPreferences,
} from "./notifications/rules.js";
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
    all_cameras: true, camera_ids: [], waking_hours: [], urgent_while_asleep: true, presence: "auto",
    share_location: false, home_seen_at: null, near_site_at: null, timezone: "UTC", cooldown_minutes: 2, push_enabled: true,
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

test("a waking window can cross midnight and belongs to the day it starts", () => {
  const night = { waking_hours: [{ days: [5], start: "22:00", end: "06:00" }], timezone: "UTC" }; // a night guard, Fridays
  assert.equal(isAwake(night, new Date("2026-12-25T23:30:00Z")), true, "Friday 23:30");
  assert.equal(isAwake(night, new Date("2026-12-26T05:59:00Z")), true, "Saturday 05:59, Friday's night");
  assert.equal(isAwake(night, new Date("2026-12-26T06:00:00Z")), false, "Saturday 06:00");
  assert.equal(isAwake(night, new Date("2026-12-26T23:30:00Z")), false, "Saturday night isn't picked");
  assert.equal(isAwake(night, new Date("2026-12-25T05:00:00Z")), false, "Friday early morning is Thursday's night");
});

test("waking hours: several windows, weekends apart, in the user's time zone", () => {
  const days = { waking_hours: [
    { days: [1, 2, 3, 4, 5], start: "06:00", end: "09:00" },
    { days: [1, 2, 3, 4, 5], start: "18:00", end: "23:00" },
    { days: [0, 6], start: "08:00", end: "23:30" },
  ], timezone: "Asia/Kolkata" };
  assert.equal(isAwake(days, new Date("2026-12-23T13:00:00Z")), true, "Wednesday 18:30 in India");
  assert.equal(isAwake(days, new Date("2026-12-23T06:00:00Z")), false, "Wednesday 11:30, at work: not in a window");
  assert.equal(isAwake(days, new Date("2026-12-23T01:00:00Z")), true, "Wednesday 06:30");
  assert.equal(isAwake(days, new Date("2026-12-26T01:00:00Z")), false, "Saturday 06:30, a lie-in");
  assert.equal(isAwake({ waking_hours: [], timezone: "UTC" }, noon), true, "no waking hours: always");
  assert.equal(isAwake({ waking_hours: [{ days: [3], start: "09:00", end: "09:00" }], timezone: "UTC" }, noon), true, "same start and end is all day");
});

test("asleep: alerts are held, urgent ones still come unless held too", () => {
  const sleeper = { waking_hours: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "07:00", end: "23:00" }], timezone: "UTC", urgent_while_asleep: true };
  const night = new Date("2026-12-23T02:00:00Z");
  assert.equal(deliveryFor(sleeper, "normal", noon), "now");
  assert.equal(deliveryFor(sleeper, "normal", night), "hold");
  assert.equal(deliveryFor(sleeper, "urgent", night), "now");
  assert.equal(deliveryFor({ ...sleeper, urgent_while_asleep: false }, "urgent", night), "hold");
});

test("nearby: on duty, away, or a fresh sign from the site's network or location", () => {
  const minutesAgo = (m: number) => new Date(noon.getTime() - m * 60_000);
  assert.deepEqual(nearby(prefs({ presence: "on_duty" }), noon), { nearby: true, reason: "on_duty" });
  assert.deepEqual(nearby(prefs({ presence: "away", home_seen_at: minutesAgo(1) }), noon), { nearby: false, reason: "away" });
  assert.deepEqual(nearby(prefs({ home_seen_at: minutesAgo(5) }), noon), { nearby: true, reason: "home_network" });
  assert.deepEqual(nearby(prefs({ near_site_at: minutesAgo(10) }), noon), { nearby: true, reason: "location" });
  assert.deepEqual(nearby(prefs({ home_seen_at: minutesAgo(40) }), noon), { nearby: false, reason: "unknown" }, "stale");
});

test("nearby people who are awake are told first; with none, everyone at once", () => {
  const here = { prefs: prefs({ user_id: "a", presence: "on_duty" }) };
  const atWork = { prefs: prefs({ user_id: "b" }) };
  const asleepHere = { prefs: prefs({ user_id: "c", presence: "on_duty", waking_hours: [{ days: [3], start: "20:00", end: "22:00" }] }) };
  const split = splitRecipients([here, atWork, asleepHere], "normal", noon, 2);
  assert.deepEqual(split.first, [here]);
  assert.deepEqual(split.later, [atWork, asleepHere]);
  assert.deepEqual(splitRecipients([here, atWork, asleepHere], "urgent", noon, 2).first, [here, asleepHere], "urgent wakes nearby sleepers");
  assert.deepEqual(splitRecipients([atWork], "normal", noon, 2), { first: [atWork], later: [] }, "nobody nearby");
  assert.deepEqual(splitRecipients([here, atWork], "normal", noon, 0), { first: [here, atWork], later: [] }, "no wait set");
});

test("the site's network: private addresses that aren't Docker's own", () => {
  const docker = new Set(["172.20.0"]);
  assert.equal(isSiteAddress("192.168.1.20", docker), true);
  assert.equal(isSiteAddress("172.20.0.1", docker), false, "the Docker network");
  assert.equal(isSiteAddress("100.90.1.2", docker), false, "remote access over Tailscale");
  assert.equal(isSiteAddress("8.8.8.8", docker), false);
  assert.equal(isSiteAddress(null, docker), false);
});

test("near the site: within the distance, with a precise enough fix", () => {
  const site = { lat: 19.16755, lng: 72.85325 };
  assert.ok(Math.abs(distanceMetres(site, { lat: 19.17655, lng: 72.85325 }) - 1000) < 5, "0.009 degrees of latitude is about 1 km");
  assert.equal(isNearSite({ lat: 19.1700, lng: 72.8540, accuracy: 30 }, site, 1000), true);
  assert.equal(isNearSite({ lat: 19.1900, lng: 72.8540, accuracy: 30 }, site, 1000), false, "about 2.5 km");
  assert.equal(isNearSite({ lat: 19.1700, lng: 72.8540, accuracy: 3000 }, site, 1000), null, "too rough to tell");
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
  assert.equal(composeMessage(event, "UTC", null, "nearby_first").body, "Seen at 18:05:09. You're nearby, so you're told first.");
  assert.equal(composeMessage(event, "UTC", null, "nobody_yet").body, "Seen at 18:05:09. Nobody has said they're on it yet.");
});

test("the morning summary lists what happened overnight, and who was on it", () => {
  const at = (iso: string, extra = {}) => ({ id: iso, type: "person", label: "Person", camera_id: CAM_A, camera_name: "Terrace", occurred_at: iso, ...extra });
  const summary = composeSummary([
    at("2026-12-23T20:42:00Z", { acknowledged_by_name: "Asha" }),
    at("2026-12-23T21:15:00Z", { type: "camera_offline", camera_name: "Gate" }),
  ], "Asia/Kolkata", null);
  assert.equal(summary.title, "While you were asleep: 2 alerts");
  assert.equal(summary.body, "02:12 Person at Terrace (Asha was on it)\n02:45 Gate went offline");
  assert.equal(composeSummary([at("2026-12-23T20:42:00Z")], "UTC", null).title, "While you were asleep: Person at Terrace");
  const many = composeSummary(Array.from({ length: 11 }, (_, i) => at(`2026-12-23T20:${10 + i}:00Z`)), "UTC", null);
  assert.equal(many.body.split("\n").at(-1), "and 3 more");
});

test("preference input is checked", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  assert.deepEqual(parsePreferences({ enabled: true, waking_hours: [{ days: [3, 1, 1], start: "06:30", end: "23:00", x: 1 }], presence: "on_duty" }, now).value,
    { enabled: true, waking_hours: [{ days: [1, 3], start: "06:30", end: "23:00" }], presence: "on_duty" });
  assert.ok(parsePreferences({ enabled: "yes" }, now).error);
  assert.ok(parsePreferences({ waking_hours: [{ days: [1], start: "25:00", end: "06:00" }] }, now).error);
  assert.ok(parsePreferences({ waking_hours: [{ days: [7], start: "06:00", end: "09:00" }] }, now).error);
  assert.ok(parsePreferences({ waking_hours: [{ days: [], start: "06:00", end: "09:00" }] }, now).error, "a window needs a day");
  assert.ok(parsePreferences({ presence: "hiding" }, now).error);
  assert.deepEqual(parsePreferences({ waking_hours: [] }, now).value, { waking_hours: [] });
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
  assert.equal(parseSettings({ escalate_after_minutes: 5 }).value?.escalate_after_minutes, 5);
  assert.ok(parseSettings({ escalate_after_minutes: 90 }).error);
  assert.ok(parseSettings({ nearby_metres: 50 }).error);
  assert.equal(parseSettings({ nearby_metres: 1500 }).value?.nearby_metres, 1500);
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
