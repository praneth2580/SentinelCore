import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, parseDescription } from "./memory/describe.js";
import { auditableChanges, checkService, nativeBase, openKey, parseDescriberSettings, pullState, sealKey,
         startPull } from "./memory/describer.js";
import { parseFilters } from "./memory/sightings.js";

const CAMERA = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";

test("an AI description reads like a person would say it", () => {
  assert.equal(describe({ top: "black", top_type: "t-shirt", top_pattern: "graphic print", bottom: "dark blue",
                          bottom_type: "jeans", headwear: "cap", shoes: "sports shoes", items: ["backpack"],
                          height_min_cm: 160, height_max_cm: 170 }),
               "black T-shirt with a print, dark blue jeans, cap, sports shoes, backpack, about 160–170 cm");
  assert.equal(describe({ top: "blue", top_type: "shirt", top_pattern: "checks", face_covered: true, items: [] }),
               "blue checked shirt, face covered");
  assert.equal(describe({ top_type: "hoodie", bottom_type: "shorts", items: [] }), "hoodie, shorts");
  assert.equal(describe({ top: "red", bottom: "black", items: [] }), "red top, black bottoms"); // no AI model
});

test("descriptions from the engine keep only listed values", () => {
  const d = parseDescription({ camera_id: CAMERA, track_id: "ab12", first_seen: 1_766_000_000.5, by: "local",
                               top_colour: "black", top_type: "t-shirt", gender: "male", age: 30,
                               headwear: "young man", items: ["phone", "tattoo"], face_covered: "yes" });
  assert.ok(typeof d !== "string");
  assert.equal(d.top, "black");
  assert.equal(d.top_type, "t-shirt");
  assert.equal(d.headwear, null);
  assert.deepEqual(d.items, ["phone"]);
  assert.equal(d.face_covered, false);
  assert.equal(d.first_seen.getTime(), 1_766_000_000_500);
  assert.equal(d.legs_visible, true);
  const noLegs = parseDescription({ camera_id: CAMERA, track_id: "ab12", first_seen: 1, by: "local", legs_visible: false });
  assert.ok(typeof noLegs !== "string" && noLegs.legs_visible === false);
  assert.ok(!("gender" in d) && !("age" in d));
  assert.equal(typeof parseDescription({ camera_id: CAMERA, track_id: "ab12", first_seen: 1, by: "cloud" }), "string");
  assert.equal(typeof parseDescription({ camera_id: "x", track_id: "ab12", first_seen: 1, by: "local" }), "string");
});

test("settings are checked, and the key is never written to the audit log", () => {
  const ok = parseDescriberSettings({ local_url: "http://ollama:11434/v1/", local_model: "qwen3-vl:2b",
                                      external_enabled: true, external_key: "sk-abc123", external_daily_limit: 20 });
  assert.ok(typeof ok !== "string");
  assert.equal(ok.local_url, "http://ollama:11434/v1");
  assert.deepEqual(auditableChanges(ok), { local_url: "http://ollama:11434/v1", local_model: "qwen3-vl:2b",
                                           external_enabled: true, external_daily_limit: 20, external_key: "set" });
  assert.deepEqual(auditableChanges({ external_key: null }), { external_key: "removed" });
  for (const bad of [{ local_url: "ftp://x" }, { local_url: "http://a b" }, { external_model: "rm -rf /" },
                     { external_daily_limit: 0 }, { external_key: "has space" }, { local_enabled: "yes" }]) {
    assert.equal(typeof parseDescriberSettings(bad), "string", JSON.stringify(bad));
  }
  assert.deepEqual(parseDescriberSettings({ external_key: "" }), { external_key: null });
});

test("the API key is stored sealed and opens again", () => {
  const sealed = sealKey("sk-secret-1234");
  assert.ok(!sealed.includes("secret"));
  assert.equal(openKey(sealed), "sk-secret-1234");
  assert.notEqual(sealKey("sk-secret-1234"), sealed); // a fresh nonce each time
  assert.equal(openKey(sealed.slice(0, -4) + "AAAA"), null); // tampered
  assert.equal(openKey(null), null);
});

test("search filters for garments and headwear", () => {
  const f = parseFilters({ top_type: "Hoodie", headwear: "face covered" });
  assert.ok(typeof f !== "string");
  assert.equal(f.top_type, "hoodie");
  assert.equal(f.headwear, "face covered");
  assert.equal(f.bottom_type, null);
});

test("checking a service lists its models and says plainly what went wrong", async () => {
  let asked: { url: string; auth?: string } | null = null;
  const fetcher = (async (url: string, init: RequestInit) => {
    asked = { url, auth: (init.headers as Record<string, string>).authorization };
    return new Response(JSON.stringify({ data: [{ id: "qwen3-vl:2b" }] }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await checkService("http://ollama:11434/v1/", null, fetcher), { ok: true, models: ["qwen3-vl:2b"] });
  assert.deepEqual(asked, { url: "http://ollama:11434/v1/models", auth: undefined });
  await checkService("https://api.example.com/v1", "sk-1", fetcher);
  assert.equal(asked!.auth, "Bearer sk-1");
  const refused = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
  assert.deepEqual(await checkService("https://api.example.com/v1", "bad", refused), { ok: false, error: "The API key was refused." });
  const down = (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
  assert.equal((await checkService("http://ollama:11434/v1", null, down)).ok, false);
});

test("downloading the local model follows Ollama's progress", async () => {
  assert.equal(nativeBase("http://ollama:11434/v1"), "http://ollama:11434");
  const lines = [{ status: "pulling manifest" }, { status: "downloading", total: 100, completed: 40 },
                 { status: "downloading", total: 100, completed: 100 }, { status: "success" }];
  let url = "";
  const fetcher = (async (u: string) => {
    url = u;
    return new Response(lines.map((l) => JSON.stringify(l)).join("\n") + "\n", { status: 200 });
  }) as unknown as typeof fetch;
  assert.ok(startPull("http://ollama:11434/v1", "qwen3-vl:2b", fetcher));
  for (let i = 0; i < 50 && !pullState()!.done; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(url, "http://ollama:11434/api/pull");
  assert.deepEqual({ ...pullState()! }, { model: "qwen3-vl:2b", status: "success", completed: 100, total: 100,
                                          error: null, done: true });
  const failing = (async () => new Response(JSON.stringify({ error: "model not found" }) + "\n")) as unknown as typeof fetch;
  assert.ok(startPull("http://ollama:11434/v1", "nope:1b", failing));
  for (let i = 0; i < 50 && !pullState()!.done; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(pullState()!.error, "model not found");
});
