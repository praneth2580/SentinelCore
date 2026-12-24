// What the AI engine's computer can do and which features are on. The engine reports it every
// few seconds; it is kept in memory only, and counts as stale when the reports stop.

export type FeatureStatus = "on" | "limited" | "off" | "setup";
export type AiFeature = { key: string; status: FeatureStatus; reason: string };
export type AiStatus = {
  // decoder: what decodes camera video, "processor" or "Intel graphics".
  hardware: { cpus: number; memory_gb: number | null; accelerator: string | null; decoder: string };
  model: string | null;
  seconds_per_check: number | null;
  decode_cores: number; // processor cores decoding camera video takes
  cameras: number;
  interval: number;
  features: AiFeature[];
  // Clothing descriptions: the local model's state and how many were done since the engine started.
  describer?: { local: string; seconds: number | null; waiting: number; local_done: number; external_done: number;
                failed: number; dropped: number };
};

// The engine reports every 15 seconds (CAMERA_REFRESH_SECONDS); allow a few misses.
export const STALE_AFTER_MS = 60_000;
const STATUSES = new Set(["on", "limited", "off", "setup"]);

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isNumber = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

/** The report with only known fields, or null if it isn't one. */
export function parseAiStatus(body: unknown): AiStatus | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return null;
  const h = b.hardware as Record<string, unknown> | null;
  if (!h || typeof h !== "object" || !isNumber(h.cpus, 1, 4096)) return null;
  if (h.memory_gb !== null && !isNumber(h.memory_gb, 0, 1e6)) return null;
  if (h.accelerator !== null && !isText(h.accelerator, 80)) return null;
  if (h.decoder !== undefined && !isText(h.decoder, 80)) return null;
  if (b.decode_cores !== undefined && !isNumber(b.decode_cores, 0, 4096)) return null;
  if (b.model !== null && !isText(b.model, 200)) return null;
  if (b.seconds_per_check !== null && !isNumber(b.seconds_per_check, 0, 3600)) return null;
  if (!isNumber(b.cameras, 0, 10_000) || !isNumber(b.interval, 0, 3600)) return null;
  if (!Array.isArray(b.features) || b.features.length > 50) return null;
  const features: AiFeature[] = [];
  for (const f of b.features as Record<string, unknown>[]) {
    if (!f || !isText(f.key, 40) || !STATUSES.has(f.status as string) || !isText(f.reason, 500)) return null;
    features.push({ key: f.key, status: f.status as FeatureStatus, reason: f.reason });
  }
  return {
    hardware: { cpus: h.cpus, memory_gb: (h.memory_gb as number | null) ?? null, accelerator: (h.accelerator as string | null) ?? null,
                decoder: (h.decoder as string | undefined) ?? "processor" },
    model: (b.model as string | null) ?? null,
    seconds_per_check: (b.seconds_per_check as number | null) ?? null,
    decode_cores: (b.decode_cores as number | undefined) ?? 0,
    cameras: b.cameras,
    interval: b.interval,
    features,
    ...(parseDescriberStatus(b.describer) ? { describer: parseDescriberStatus(b.describer) } : {}),
  };
}

function parseDescriberStatus(v: unknown): AiStatus["describer"] {
  const d = v as Record<string, unknown> | null;
  if (!d || typeof d !== "object" || !isText(d.local, 40)) return undefined;
  const count = (x: unknown) => (isNumber(x, 0, 1e9) ? Math.round(x) : 0);
  return { local: d.local, seconds: isNumber(d.seconds, 0, 1e5) ? d.seconds : null, waiting: count(d.waiting),
           local_done: count(d.local_done), external_done: count(d.external_done), failed: count(d.failed), dropped: count(d.dropped) };
}

let latest: { status: AiStatus; at: number } | null = null;

export function setAiStatus(status: AiStatus, now = Date.now()): void {
  latest = { status, at: now };
}

/** The last report, or null if none arrived recently: the engine isn't running. */
export function currentAiStatus(now = Date.now()): { status: AiStatus; reported_at: string } | null {
  if (!latest || now - latest.at > STALE_AFTER_MS) return null;
  return { status: latest.status, reported_at: new Date(latest.at).toISOString() };
}

/** For people who aren't Administrators: which features are on and why, without the hardware. */
export function publicAiStatus(now = Date.now()): { running: boolean; features: AiFeature[] } {
  const current = currentAiStatus(now);
  return { running: current !== null, features: current?.status.features ?? [] };
}
