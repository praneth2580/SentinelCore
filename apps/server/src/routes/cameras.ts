import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router, type Request } from "express";
import { createMediaToken } from "../auth/media-tokens.js";
import { audit } from "../audit.js";
import { can, cameraScope, canSeeCamera } from "../auth/access.js";
import { requirePermission } from "../auth/middleware.js";
import { pool } from "../db.js";
import { isLat, isLng, validateCalibration } from "../geo-validation.js";
import { fetchPlayback, listRecordings, MediaMtxError } from "../mediamtx/client.js";
import { syncCameras } from "../mediamtx/sync.js";
import { removeEventSnapshotFiles } from "../event-snapshots.js";
import { removeStored } from "../memory/files.js";
import { deleteSnapshot, getSnapshot } from "../snapshots.js";
import { isUuid, parseDate } from "../validation.js";

export const camerasRouter = Router();

type CameraRow = {
  id: string;
  name: string;
  source_url: string;
  analysis_source_url: string | null;
  stream_path: string;
  enabled: boolean;
  record: boolean;
  status: string;
  created_at: string;
};

const STREAM_PATH = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SOURCE_PROTOCOLS = ["rtsp:", "rtsps:", "rtmp:", "rtmps:", "srt:"];
const MAX_PLAYBACK_SECONDS = 3600;
const MAX_LIST_RANGE_MS = 7 * 24 * 60 * 60 * 1000;

function validSource(value: unknown): value is string {
  if (value === "publisher") return true;
  if (typeof value !== "string") return false;
  try {
    return SOURCE_PROTOCOLS.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** The optional smaller stream: an address MediaMTX can pull, or empty/null for none. */
function validAnalysisSource(value: unknown): boolean {
  return value === null || value === "" || (validSource(value) && value !== "publisher");
}

/** Hides the password in a camera URL. */
function maskSource(source: string): string {
  try {
    const url = new URL(source);
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return source;
  }
}

/** What a client may see. Operators also get the masked source URL. */
/** What a client may see: live-view tokens need live.view, the masked URL needs cameras.manage. */
function present(camera: CameraRow, req: Request) {
  const { source_url, analysis_source_url, ...rest } = camera;
  return {
    ...rest,
    // Lets the browser open this camera's live stream from MediaMTX.
    ...(can(req.user!, "live.view") ? { media_token: createMediaToken(camera.stream_path, req.user!.id) } : {}),
    ...(can(req.user!, "cameras.manage") ? {
      source_url_masked: maskSource(source_url),
      analysis_source_url_masked: analysis_source_url ? maskSource(analysis_source_url) : null,
    } : {}),
  };
}

/** The camera, if it exists and this user may see it. Others get 404, so ids don't leak. */
async function findCamera(id: unknown, req: Request): Promise<CameraRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query<CameraRow>("SELECT * FROM cameras WHERE id = $1", [id]);
  const camera = rows[0];
  return camera && canSeeCamera(req.user!, camera.id) ? camera : null;
}

/** Cameras this user may see (by their user type's camera access). */
camerasRouter.get("/", async (req, res) => {
  const { rows } = await pool.query<CameraRow>(
    "SELECT * FROM cameras WHERE ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY name",
    [cameraScope(req.user!)],
  );
  res.json(rows.map((camera) => present(camera, req)));
});

camerasRouter.post("/", requirePermission("cameras.manage"), async (req, res) => {
  if (cameraScope(req.user!) !== null) {
    res.status(403).json({ error: "adding cameras needs access to all cameras" });
    return;
  }
  const { name, source_url, stream_path, record = false, analysis_source_url = null } = req.body ?? {};
  if (typeof name !== "string" || !name.trim()) {
    res.status(400).json({ error: "name is required" });
    return;
  }
  if (typeof stream_path !== "string" || !STREAM_PATH.test(stream_path)) {
    res.status(400).json({ error: "stream_path may contain only lowercase letters, digits and dashes" });
    return;
  }
  if (!validSource(source_url)) {
    res.status(400).json({ error: "source_url must be an rtsp://, rtsps://, rtmp://, rtmps:// or srt:// URL, or \"publisher\"" });
    return;
  }
  if (typeof record !== "boolean") {
    res.status(400).json({ error: "record must be true or false" });
    return;
  }
  if (!validAnalysisSource(analysis_source_url)) {
    res.status(400).json({ error: "the smaller stream must be an rtsp:// address like the main one, or left empty" });
    return;
  }
  const { rows: clash } = await pool.query("SELECT 1 FROM cameras WHERE stream_path = $1", [stream_path]);
  if (clash.length) {
    res.status(409).json({ error: "stream_path already in use" });
    return;
  }
  const { rows } = await pool.query<CameraRow>(
    "INSERT INTO cameras (name, source_url, analysis_source_url, stream_path, record) VALUES ($1, $2, $3, $4, $5) RETURNING *",
    [name.trim(), source_url, analysis_source_url || null, stream_path, record],
  );
  void syncCameras();
  await audit(req.user, "camera.created", { type: "camera", id: rows[0].id, label: rows[0].name },
              { stream_path, record });
  res.status(201).json(present(rows[0], req));
});

camerasRouter.patch("/:id", requirePermission("cameras.manage"), async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const { name, source_url, enabled, record, analysis_source_url } = req.body ?? {};
  if (name !== undefined && (typeof name !== "string" || !name.trim())) {
    res.status(400).json({ error: "name must be a non-empty string" });
    return;
  }
  if (source_url !== undefined && !validSource(source_url)) {
    res.status(400).json({ error: "invalid source_url" });
    return;
  }
  if (analysis_source_url !== undefined && !validAnalysisSource(analysis_source_url)) {
    res.status(400).json({ error: "the smaller stream must be an rtsp:// address like the main one, or empty" });
    return;
  }
  if ((enabled !== undefined && typeof enabled !== "boolean") || (record !== undefined && typeof record !== "boolean")) {
    res.status(400).json({ error: "enabled and record must be true or false" });
    return;
  }
  const { rows } = await pool.query<CameraRow>(
    `UPDATE cameras SET
       name       = COALESCE($2, name),
       source_url = COALESCE($3, source_url),
       enabled    = COALESCE($4, enabled),
       record     = COALESCE($5, record),
       analysis_source_url = CASE WHEN $6 THEN $7 ELSE analysis_source_url END,
       updated_at = now()
     WHERE id = $1 RETURNING *`,
    [camera.id, name?.trim() ?? null, source_url ?? null, enabled ?? null, record ?? null,
     analysis_source_url !== undefined, analysis_source_url || null],
  );
  void syncCameras();
  await audit(req.user, "camera.updated", { type: "camera", id: camera.id, label: rows[0].name }, {
    fields: Object.entries({ name, source_url, enabled, record, analysis_source_url }).filter(([, v]) => v !== undefined).map(([k]) => k),
    ...(enabled !== undefined ? { enabled } : {}), ...(record !== undefined ? { record } : {}),
  });
  res.json(present(rows[0], req));
});

camerasRouter.delete("/:id", requirePermission("cameras.manage"), async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  // Events cascade, and their pictures go with them. Recordings stay on disk until MediaMTX's retention deletes them.
  // Sightings and face images cascade too; their pictures are removed here.
  const pictures = await pool.query<{ snapshot_path: string }>(
    "SELECT snapshot_path FROM events WHERE camera_id = $1 AND snapshot_path IS NOT NULL", [camera.id]);
  const stored = await pool.query<{ path: string }>(
    `SELECT photo_path AS path FROM sightings WHERE camera_id = $1 AND photo_path IS NOT NULL
     UNION ALL SELECT 'faces/' || id FROM face_sheets WHERE camera_id = $1`, [camera.id]);
  await pool.query("DELETE FROM cameras WHERE id = $1", [camera.id]);
  deleteSnapshot(camera.id);
  void removeEventSnapshotFiles(pictures.rows.map((r) => r.snapshot_path));
  for (const { path } of stored.rows) void removeStored(path);
  void syncCameras();
  await audit(req.user, "camera.deleted", { type: "camera", id: camera.id, label: camera.name });
  res.status(204).end();
});

/** Recorded time spans: ?start=ISO&end=ISO (default: last 24 hours, at most 7 days). */
camerasRouter.get("/:id/recordings", requirePermission("recordings.view"), async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const end = parseDate(req.query.end) ?? new Date();
  const start = parseDate(req.query.start) ?? new Date(end.getTime() - 24 * 60 * 60 * 1000);
  if (start >= end || end.getTime() - start.getTime() > MAX_LIST_RANGE_MS) {
    res.status(400).json({ error: "start must be before end, and the range at most 7 days" });
    return;
  }
  try {
    res.json(await listRecordings(camera.stream_path, start, end));
  } catch (err) {
    if (!(err instanceof MediaMtxError)) throw err;
    console.error(err.message);
    res.status(502).json({ error: "recording server unavailable" });
  }
});

/** Streams recorded video as MP4: ?start=ISO&duration=seconds (default 600, max 3600). */
camerasRouter.get("/:id/playback", requirePermission("recordings.view"), async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const start = parseDate(req.query.start);
  if (!start) {
    res.status(400).json({ error: "start (ISO 8601 time) is required" });
    return;
  }
  const duration = Math.min(Math.max(Number(req.query.duration) || 600, 1), MAX_PLAYBACK_SECONDS);

  // Stop reading from MediaMTX when the viewer goes away.
  const controller = new AbortController();
  res.on("close", () => controller.abort());

  let upstream: Response;
  try {
    upstream = await fetchPlayback(camera.stream_path, start, duration, controller.signal);
  } catch (err) {
    if ((err as Error).name === "AbortError") return;
    if (!(err instanceof MediaMtxError)) throw err;
    console.error(err.message);
    res.status(502).json({ error: "recording server unavailable" });
    return;
  }
  if (upstream.status === 404) {
    res.status(404).json({ error: "no recording at that time" });
    return;
  }
  if (!upstream.ok || !upstream.body) {
    res.status(502).json({ error: `recording server returned ${upstream.status}` });
    return;
  }
  await audit(req.user, "recording.viewed", { type: "camera", id: camera.id, label: camera.name },
              { start: start.toISOString(), duration_seconds: duration });
  res.setHeader("content-type", upstream.headers.get("content-type") ?? "video/mp4");
  res.setHeader("cache-control", "no-store");
  await pipeline(Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream), res).catch(() => {
    // Viewer disconnected or MediaMTX stopped mid-stream; nothing to report.
  });
});

/** Latest still frame (JPEG) from the AI engine, for calibration. */
camerasRouter.get("/:id/snapshot", requirePermission("live.view", "cameras.calibrate"), async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const snapshot = getSnapshot(camera.id);
  if (!snapshot) {
    res.status(404).json({ error: "no snapshot yet; the AI engine uploads one about every 30 seconds while the camera is online" });
    return;
  }
  res.setHeader("content-type", "image/jpeg");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-snapshot-time", snapshot.at.toISOString());
  res.send(snapshot.jpeg);
});

camerasRouter.get("/:id/calibration", async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const { rows } = await pool.query(
    "SELECT image_points, map_points, camera_lat, camera_lng, updated_at FROM camera_calibrations WHERE camera_id = $1",
    [camera.id],
  );
  res.json(rows[0] ?? null);
});

camerasRouter.put("/:id/calibration", requirePermission("cameras.calibrate"), async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const { image_points, map_points, camera_lat = null, camera_lng = null } = req.body ?? {};
  const problem = validateCalibration(image_points, map_points);
  if (problem) {
    res.status(400).json({ error: problem });
    return;
  }
  if ((camera_lat === null) !== (camera_lng === null)
      || (camera_lat !== null && (!isLat(camera_lat) || !isLng(camera_lng)))) {
    res.status(400).json({ error: "camera_lat and camera_lng must both be valid coordinates, or both null" });
    return;
  }
  const { rows } = await pool.query(
    `INSERT INTO camera_calibrations (camera_id, image_points, map_points, camera_lat, camera_lng)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (camera_id) DO UPDATE SET
       image_points = EXCLUDED.image_points,
       map_points = EXCLUDED.map_points,
       camera_lat = EXCLUDED.camera_lat,
       camera_lng = EXCLUDED.camera_lng,
       updated_at = now()
     RETURNING image_points, map_points, camera_lat, camera_lng, updated_at`,
    [camera.id, JSON.stringify(image_points), JSON.stringify(map_points), camera_lat, camera_lng],
  );
  await audit(req.user, "camera.calibrated", { type: "camera", id: camera.id, label: camera.name },
              { points: image_points.length });
  res.json(rows[0]);
});

camerasRouter.delete("/:id/calibration", requirePermission("cameras.calibrate"), async (req, res) => {
  const camera = await findCamera(req.params.id, req);
  if (!camera) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  await pool.query("DELETE FROM camera_calibrations WHERE camera_id = $1", [camera.id]);
  await audit(req.user, "camera.calibration_removed", { type: "camera", id: camera.id, label: camera.name });
  res.status(204).end();
});
