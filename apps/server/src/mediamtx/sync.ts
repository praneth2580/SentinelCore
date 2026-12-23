import { canSeeCamera } from "../auth/access.js";
import { pool } from "../db.js";
import { recordEvent } from "../events.js";
import { broadcast } from "../realtime.js";
import {
  ANALYSIS_SUFFIX, addPath, analysisPathConfig, deletePath, desiredPathConfig, listActivePaths, listPathConfigs, MediaMtxError, pathNeedsUpdate, replacePath,
} from "./client.js";

// Keeps MediaMTX's path list matching the cameras table, and cameras.status matching
// MediaMTX's live state. MediaMTX keeps API-made config only in memory, so the
// periodic run also restores every camera after MediaMTX restarts.

const SYNC_INTERVAL_MS = 15_000;

type CameraRow = {
  id: string;
  name: string;
  stream_path: string;
  source_url: string;
  analysis_source_url: string | null;
  enabled: boolean;
  record: boolean;
  status: "unknown" | "online" | "offline";
};

// Paths that aren't cameras: MediaMTX's catch-all entries and regex paths.
const isReservedPath = (name: string) => name === "all" || name === "all_others" || name.startsWith("~");

let running = false;
let rerunRequested = false;
let lastErrorMessage = "";
const lastCameraError = new Map<string, string>();
// The full config (password included) last sent to MediaMTX for each path; see pathNeedsUpdate.
const lastApplied = new Map<string, string>();

/** Runs a sync now, or right after the current one finishes. Never throws. */
export async function syncCameras(): Promise<void> {
  if (running) {
    rerunRequested = true;
    return;
  }
  running = true;
  try {
    do {
      rerunRequested = false;
      await runSync();
    } while (rerunRequested);
    lastErrorMessage = "";
  } catch (err) {
    // Log each distinct failure once, not every 15 seconds.
    const message = (err as Error).message;
    if (message !== lastErrorMessage) console.error(`camera sync failed: ${message}`);
    lastErrorMessage = message;
  } finally {
    running = false;
  }
}

async function runSync(): Promise<void> {
  const { rows: cameras } = await pool.query<CameraRow>(
    "SELECT id, name, stream_path, source_url, analysis_source_url, enabled, record, status FROM cameras",
  );
  const existing = new Map((await listPathConfigs()).map((p) => [p.name, p]));
  const enabled = cameras.filter((c) => c.enabled);
  const justAdded = new Set<string>();

  // Each enabled camera's path, and its smaller stream's path if it has one.
  const paths = enabled.flatMap((camera) => [
    { name: camera.stream_path, desired: desiredPathConfig(camera) },
    ...(camera.analysis_source_url
      ? [{ name: camera.stream_path + ANALYSIS_SUFFIX, desired: analysisPathConfig({ ...camera, analysis_source_url: camera.analysis_source_url }) }]
      : []),
  ]);

  for (const { name, desired } of paths) {
    const current = existing.get(name);
    try {
      if (!current) {
        await addPath(name, desired);
        lastApplied.set(name, JSON.stringify(desired));
        justAdded.add(name);
        console.log(`MediaMTX: added path ${name}`);
      } else if (pathNeedsUpdate(current, desired, lastApplied.get(name))) {
        await replacePath(name, desired);
        lastApplied.set(name, JSON.stringify(desired));
        justAdded.add(name);
        console.log(`MediaMTX: updated path ${name}`);
      } else if (!lastApplied.has(name)) {
        // Already right after a restart of this server: remember it as sent.
        lastApplied.set(name, JSON.stringify(desired));
      }
      lastCameraError.delete(name);
    } catch (err) {
      // One bad camera must not block the rest.
      if (!(err instanceof MediaMtxError) || err.status === undefined) throw err;
      if (lastCameraError.get(name) !== err.message) {
        console.error(`MediaMTX: could not configure ${name}: ${err.message}`);
        lastCameraError.set(name, err.message);
      }
    }
  }

  const wanted = new Set(paths.map((p) => p.name));
  for (const name of existing.keys()) {
    if (!wanted.has(name) && !isReservedPath(name)) {
      await deletePath(name);
      lastApplied.delete(name);
      console.log(`MediaMTX: removed path ${name}`);
    }
  }

  await updateStatuses(cameras, justAdded);
}

async function updateStatuses(cameras: CameraRow[], justAdded: Set<string>): Promise<void> {
  const ready = new Map((await listActivePaths()).map((p) => [p.name, p.ready]));

  for (const camera of cameras) {
    // Give a freshly (re)configured camera one cycle to connect before calling it offline.
    if (justAdded.has(camera.stream_path)) continue;
    const status = !camera.enabled ? "unknown" : ready.get(camera.stream_path) ? "online" : "offline";
    if (status === camera.status) continue;

    await pool.query("UPDATE cameras SET status = $1, updated_at = now() WHERE id = $2", [status, camera.id]);
    broadcast("camera:status", { id: camera.id, status }, (user) => canSeeCamera(user, camera.id));

    // Only real transitions become events, not first contact after startup or enabling.
    if (camera.status !== "unknown" && status !== "unknown") {
      await recordEvent({
        camera_id: camera.id,
        type: status === "online" ? "camera_online" : "camera_offline",
        label: status === "online" ? "Camera online" : "Camera offline",
      });
    }
  }
}

export function startCameraSync(): void {
  void syncCameras();
  setInterval(() => void syncCameras(), SYNC_INTERVAL_MS).unref();
}
