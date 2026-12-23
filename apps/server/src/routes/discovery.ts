// Finding cameras on the home network and adding one with a click (and its login, if it has one).
import { Router } from "express";
import { audit } from "../audit.js";
import { cameraScope } from "../auth/access.js";
import { config } from "../config.js";
import { pool } from "../db.js";
import {
  clientAddress, isPrivateIPv4, resolveStream, scanForCameras, subnetsToScan, type FoundCamera,
} from "../discovery/scan.js";
import { syncCameras } from "../mediamtx/sync.js";

export const discoveryRouter = Router();

// Cameras from recent searches. Adding is limited to these, so this can't be used to probe
// arbitrary addresses.
const FOUND_TTL_MS = 30 * 60_000;
const found = new Map<string, { camera: FoundCamera; at: number }>();
let running: Promise<FoundCamera[]> | null = null;

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

async function cameraHosts(): Promise<Map<string, string>> {
  const { rows } = await pool.query<{ name: string; source_url: string }>("SELECT name, source_url FROM cameras");
  const out = new Map<string, string>();
  for (const row of rows) {
    const host = hostOf(row.source_url);
    if (host) out.set(host, row.name);
  }
  return out;
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56) || "camera";
}

discoveryRouter.use((req, res, next) => {
  if (cameraScope(req.user!) !== null) {
    res.status(403).json({ error: "Adding cameras needs access to all cameras." });
    return;
  }
  next();
});

/** Searches the home network. `?ip=192.168.1.45` also checks that one address (and its range). */
discoveryRouter.get("/", async (req, res) => {
  const ip = typeof req.query.ip === "string" ? req.query.ip.trim() : "";
  if (ip && !isPrivateIPv4(ip)) {
    res.status(400).json({ error: "Enter the camera's address on your home network, like 192.168.1.45." });
    return;
  }
  const existing = await cameraHosts();
  const searched = subnetsToScan({
    hostAddresses: config.hostAddresses,
    clientIp: clientAddress(req.header("x-forwarded-for"), req.socket.remoteAddress),
    cameraHosts: [...existing.keys()],
    extra: ip ? [ip] : [],
  });
  if (!searched.length && !ip) {
    res.json({ searched: [], cameras: [] });
    return;
  }
  running ??= scanForCameras(searched, ip ? [ip] : []).finally(() => { running = null; });
  const cameras = await running;
  const now = Date.now();
  for (const c of cameras) found.set(c.host, { camera: c, at: now });
  for (const [host, entry] of found) if (now - entry.at > FOUND_TTL_MS) found.delete(host);
  res.json({
    searched: searched.map((p) => `${p}.0/24`),
    cameras: cameras.map((c) => ({ ...c, added_as: existing.get(c.host) ?? null })),
  });
});

/** Adds a found camera: works out its video address with the login given, then saves it. */
discoveryRouter.post("/add", async (req, res) => {
  const { host, username = "", password = "", name, record = true } = req.body ?? {};
  const entry = typeof host === "string" ? found.get(host) : undefined;
  if (!entry || Date.now() - entry.at > FOUND_TTL_MS) {
    res.status(404).json({ error: "Search for cameras again; this one isn't in the latest results." });
    return;
  }
  if (typeof username !== "string" || typeof password !== "string" || username.length > 128 || password.length > 256) {
    res.status(400).json({ error: "Username and password must be text." });
    return;
  }
  if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 100)) {
    res.status(400).json({ error: "Give the camera a name of up to 100 characters." });
    return;
  }
  if (typeof record !== "boolean") {
    res.status(400).json({ error: "record must be true or false" });
    return;
  }

  const result = await resolveStream(entry.camera, username ? { username, password } : undefined);
  if (!result.ok) {
    res.status(422).json({ error: result.message, reason: result.reason });
    return;
  }

  const cameraName = (name ?? entry.camera.name).trim();
  // A stream name from the camera's name, made unique.
  const base = slugify(cameraName);
  const { rows: taken } = await pool.query<{ stream_path: string }>(
    "SELECT stream_path FROM cameras WHERE stream_path = $1 OR stream_path LIKE $2", [base, `${base}-%`]);
  const used = new Set(taken.map((r) => r.stream_path));
  let streamPath = base;
  for (let n = 2; used.has(streamPath); n++) streamPath = `${base}-${n}`;

  const { rows } = await pool.query<{ id: string; name: string; stream_path: string }>(
    `INSERT INTO cameras (name, source_url, analysis_source_url, stream_path, record) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, stream_path`,
    [cameraName, result.source_url, result.analysis_url, streamPath, record],
  );
  void syncCameras();
  await audit(req.user, "camera.created", { type: "camera", id: rows[0].id, label: rows[0].name },
              { stream_path: streamPath, record, found_on_network: true, smaller_stream: result.analysis_url !== null });
  res.status(201).json({ ...rows[0], detail: result.detail });
});
