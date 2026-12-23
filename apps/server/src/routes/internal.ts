import { timingSafeEqual } from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { parseAiStatus, setAiStatus } from "../ai-status.js";
import { config } from "../config.js";
import { liveViewFor, parseLiveReport } from "../live-people.js";
import { ANALYSIS_SUFFIX } from "../mediamtx/client.js";
import { pool } from "../db.js";
import { decodeSnapshot } from "../event-snapshots.js";
import { recordEvent } from "../events.js";
import { can, canSeeCamera } from "../auth/access.js";
import { broadcastEach } from "../realtime.js";
import { saveSnapshot } from "../snapshots.js";
import { isUuid } from "../validation.js";

// Endpoints used by the AI engine, guarded by a shared token.
export const internalRouter = Router();

function requireInternalToken(req: Request, res: Response, next: NextFunction): void {
  const header = req.header("authorization") ?? "";
  const given = Buffer.from(header.replace(/^Bearer /, ""));
  const expected = Buffer.from(config.internalApiToken);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  next();
}

internalRouter.use(requireInternalToken);

/**
 * Enabled cameras, each with its map calibration (or null). analysis_path is the MediaMTX path to
 * look for people in: the camera's smaller stream if it has one, otherwise its main one.
 */
internalRouter.get("/cameras", async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.stream_path,
            CASE WHEN c.analysis_source_url IS NULL THEN c.stream_path ELSE c.stream_path || '${ANALYSIS_SUFFIX}' END AS analysis_path,
            k.image_points, k.map_points
       FROM cameras c LEFT JOIN camera_calibrations k ON k.camera_id = c.id
      WHERE c.enabled ORDER BY c.name`,
  );
  res.json(rows);
});

/** The site origin positions are measured from, or null if the map isn't set up. */
internalRouter.get("/map", async (_req, res) => {
  const { rows } = await pool.query("SELECT center_lat AS lat, center_lng AS lng FROM map_settings");
  res.json({ origin: rows[0] ?? null });
});

internalRouter.post(
  "/cameras/:id/snapshot",
  express.raw({ type: "image/jpeg", limit: "4mb" }),
  async (req, res) => {
    const { id } = req.params;
    if (!isUuid(id) || !Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "send a JPEG body for a valid camera id" });
      return;
    }
    const { rowCount } = await pool.query("SELECT 1 FROM cameras WHERE id = $1", [id]);
    if (!rowCount) {
      res.status(404).json({ error: "camera not found" });
      return;
    }
    saveSnapshot(id, req.body);
    res.status(204).end();
  },
);

type Track = { id: string; lat: number; lng: number; speed: number; heading: number | null; camera_ids: string[] };

function isTrack(t: unknown): t is Track {
  const v = t as Track;
  return !!v && typeof v.id === "string" && v.id.length <= 64
    && Number.isFinite(v.lat) && Number.isFinite(v.lng) && Number.isFinite(v.speed)
    && (v.heading === null || Number.isFinite(v.heading))
    && Array.isArray(v.camera_ids) && v.camera_ids.every((c) => typeof c === "string");
}

/** Current people positions on the map, relayed live to dashboards. Not stored. */
internalRouter.post("/tracks", (req, res) => {
  const tracks = req.body?.tracks;
  if (!Array.isArray(tracks) || tracks.length > 500 || !tracks.every(isTrack)) {
    res.status(400).json({ error: "tracks must be an array of {id, lat, lng, speed, heading, camera_ids}" });
    return;
  }
  const at = new Date().toISOString();
  const clean = tracks.map(({ id, lat, lng, speed, heading, camera_ids }) => ({ id, lat, lng, speed, heading, camera_ids }));
  // Each user sees only people seen by cameras they have access to.
  broadcastEach("tracks:update", (user) => (can(user, "map.view")
    ? { at, tracks: clean.filter((t) => t.camera_ids.some((c) => canSeeCamera(user, c))) }
    : null));
  res.status(204).end();
});

/** Who each camera sees right now, relayed to live viewers for boxes over the video. Not stored. */
internalRouter.post("/live", (req, res) => {
  const cameras = parseLiveReport(req.body);
  if (!cameras) {
    res.status(400).json({ error: "send {cameras: [{camera_id, people, tracked, aspect, boxes}]}" });
    return;
  }
  broadcastEach("live:people", (user) => liveViewFor(user, cameras));
  res.status(204).end();
});

/** What the engine's computer can do and which features are on; see ai-status.ts. */
internalRouter.post("/status", (req, res) => {
  const status = parseAiStatus(req.body);
  if (!status) {
    res.status(400).json({ error: "send {hardware, model, seconds_per_check, cameras, interval, features}" });
    return;
  }
  setAiStatus(status);
  res.status(204).end();
});

internalRouter.post("/events", async (req, res) => {
  const { camera_id, type, label, confidence, metadata, snapshot_jpeg_base64 } = req.body ?? {};
  if (!isUuid(camera_id) || typeof type !== "string") {
    res.status(400).json({ error: "camera_id (uuid) and type are required" });
    return;
  }
  const snapshot = snapshot_jpeg_base64 === undefined ? null : decodeSnapshot(snapshot_jpeg_base64);
  if (snapshot_jpeg_base64 !== undefined && !snapshot) {
    res.status(400).json({ error: "snapshot_jpeg_base64 must be a base64 JPEG of at most 4 MB" });
    return;
  }
  const { rowCount } = await pool.query("SELECT 1 FROM cameras WHERE id = $1", [camera_id]);
  if (!rowCount) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  res.status(201).json(await recordEvent({ camera_id, type, label, confidence, metadata, snapshot }));
});
