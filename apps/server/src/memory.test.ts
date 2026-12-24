import assert from "node:assert/strict";
import { test } from "node:test";
import { composeMessage } from "./notifications/message.js";
import { appearancesFrom, colourFamily, describe, nearColours, parseAppearance } from "./memory/describe.js";
import { parseFaceRequest, parseResult } from "./memory/faces.js";
import { buildPdf, jpegInfo } from "./memory/pdf.js";
import { parseMemorySettings } from "./memory/settings.js";
import { parseFilters, parseSighting } from "./memory/sightings.js";

// A real 2x1 baseline JPEG (grey), small enough to inline.
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAIBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+v//Z",
  "base64");

test("descriptions say only what was seen", () => {
  assert.equal(describe({ top: "dark blue", bottom: "black", items: ["backpack"], height_min_cm: 160, height_max_cm: 170 }),
               "dark blue top, black bottoms, backpack, about 160–170 cm");
  assert.equal(describe({ items: [] }), "");
  assert.equal(describe({ top: "red", build: "slim", items: [] }), "red top, slim build");
});

test("unknown values are dropped, and nothing but clothes, bags and height is kept", () => {
  const a = parseAppearance({ top: "navy-ish", bottom: "black", items: ["backpack", "gun", "backpack"],
                              height_min_cm: 160, height_max_cm: 150, build: "athletic", skin: "x", gender: "y" });
  assert.deepEqual(a, { top: null, bottom: "black", items: ["backpack"], height_min_cm: null, height_max_cm: null, build: null });
  assert.deepEqual(appearancesFrom({ appearance: [{ top: "red", items: [] }, { items: [] }, "junk"] }).map(describe), ["red top"]);
  assert.deepEqual(appearancesFrom({}), []);
});

test("searching a colour finds its darker shade", () => {
  assert.deepEqual(colourFamily("blue"), ["blue", "dark blue"]);
  assert.deepEqual(colourFamily("dark blue"), ["dark blue"]);
  assert.deepEqual(colourFamily("white"), ["white"]);
  assert.deepEqual(colourFamily("black"), ["black", "dark grey"]);
  assert.deepEqual(nearColours("dark blue"), ["blue", "dark blue"]);
  assert.deepEqual(nearColours("black"), ["black", "dark grey"]);
  assert.deepEqual(nearColours("dark grey"), ["black", "dark grey", "grey"]);
});

test("person alerts say what the person wore", () => {
  const event = { id: "e", type: "person", label: "Person", camera_id: "c", camera_name: "Gate",
                  occurred_at: "2026-12-23T10:00:00Z", metadata: { appearance: [{ top: "dark blue", bottom: "black", items: ["backpack"] }] } };
  assert.equal(composeMessage(event, "UTC", null).body, "Dark blue top, black bottoms, backpack. Seen at 10:00:00.");
  assert.equal(composeMessage({ ...event, metadata: {} }, "UTC", null).body, "Seen at 10:00:00.");
});

test("sighting reports from the engine", () => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  const good = { camera_id: "00000000-0000-4000-8000-000000000001", track_id: "a1b2c3d4", first_seen: now / 1000 - 30,
                 last_seen: now / 1000 - 5, top: "red", bottom: "blue", items: ["handbag"], height_min_cm: null,
                 height_max_cm: null, build: null, colourless: false, crop_jpeg_base64: JPEG.toString("base64") };
  const parsed = parseSighting(good, now);
  assert.ok(typeof parsed !== "string");
  assert.equal(parsed.top, "red");
  assert.equal(parsed.photo?.length, JPEG.length);
  assert.match(parseSighting({ ...good, last_seen: now / 1000 - 60 }, now) as string, /first before last/);
  assert.match(parseSighting({ ...good, first_seen: now / 1000 - 3 * 86400 }, now) as string, /recent/);
  assert.match(parseSighting({ ...good, crop_jpeg_base64: "bm90IGEganBlZw==" }, now) as string, /JPEG/);
  assert.match(parseSighting({ ...good, track_id: "../x" }, now) as string, /track_id/);
});

test("search filters", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const f = parseFilters({ top: " Blue ", item: "backpack", height: "170" }, now);
  assert.ok(typeof f !== "string");
  assert.equal(f.top, "blue");
  assert.equal(f.height_cm, 170);
  assert.equal(f.to.getTime() - f.from.getTime(), 86_400_000);
  assert.match(parseFilters({ from: "2026-11-01T00:00:00Z", to: "2026-12-23T00:00:00Z" }, now) as string, /31 days/);
  assert.match(parseFilters({ height: "40" }, now) as string, /height/);
  assert.match(parseFilters({ camera: "gate" }, now) as string, /camera/);
});

test("face image requests", () => {
  const now = Date.parse("2026-12-23T10:00:00Z");
  const good = { camera_id: "00000000-0000-4000-8000-000000000001", at: "2026-12-23T09:59:00Z", box: [0.4, 0.2, 0.5, 0.8] };
  assert.ok(typeof parseFaceRequest(good, now) !== "string");
  assert.match(parseFaceRequest({ ...good, at: "2026-12-23T11:00:00Z" }, now) as string, /future/);
  assert.match(parseFaceRequest({ ...good, box: [0.5, 0.2, 0.4, 0.8] }, now) as string, /draw a box/);
  assert.match(parseFaceRequest({ ...good, box: [0.4, 0.2, 1.5, 0.8] }, now) as string, /four numbers/);
});

test("face image results from the engine", () => {
  const frame = { at: 7.5, quality: 0.8, width_px: 64, usable: true, jpeg_base64: JPEG.toString("base64") };
  const ok = parseResult({ status: "done", reason: null, frames: [frame], combined_jpeg_base64: JPEG.toString("base64"),
                           combined_count: 4, stats: { frames: 160, "bad key": 3, person_frames: 1.5 } });
  assert.ok(typeof ok !== "string");
  assert.equal(ok.combined_count, 4);
  assert.deepEqual(ok.stats, { frames: 160 });
  assert.match(parseResult({ status: "done", reason: "made_up", frames: [] }) as string, /reason/);
  assert.match(parseResult({ status: "done", frames: [{ ...frame, jpeg_base64: "eA==" }] }) as string, /JPEG/);
  assert.match(parseResult({ status: "maybe", frames: [] }) as string, /status/);
});

test("memory settings", () => {
  assert.deepEqual(parseMemorySettings({ appearance: false, retention_days: 30 }), { appearance: false, retention_days: 30 });
  assert.match(parseMemorySettings({ retention_days: 365 }) as string, /1 to 90/);
  assert.match(parseMemorySettings({ appearance: "no" }) as string, /true or false/);
});

test("PDF: a valid file with the picture and text", () => {
  assert.deepEqual(jpegInfo(JPEG), { width: 2, height: 1, components: 1 });
  assert.equal(jpegInfo(Buffer.from("not a jpeg")), null);
  const pdf = buildPdf([{ x: 50, y: 800, size: 12, text: "Gate (front) – 10:00" }],
                       [{ x: 50, y: 500, width: 200, height: 100, jpeg: JPEG }], "Face images");
  const text = pdf.toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.endsWith("%%EOF\n"));
  assert.match(text, /\/Subtype \/Image \/Width 2 \/Height 1 \/ColorSpace \/DeviceGray/);
  assert.ok(text.includes("(Gate \\(front\\) \x96 10:00) Tj"));
  // Every object the cross-reference table points at starts where it says.
  const table = text.lastIndexOf("\nxref\n") + 1;
  const xref = text.slice(table);
  const offsets = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.equal(offsets.length, 8);
  offsets.forEach((o, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1}`));
  assert.equal(Number(text.match(/startxref\n(\d+)/)![1]), table);
});
