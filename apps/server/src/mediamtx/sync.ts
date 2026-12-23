import { canSeeCamera } from "../auth/access.js";
import { pool } from "../db.js";
import { recordEvent } from "../events.js";
import { broadcast } from "../realtime.js";
import {
  addPath, deletePath, desiredPathConfig, listActivePaths, listPathConfigs, MediaMtxError, pathNeedsUpdate, replacePath,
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
    "SELECT id, name, stream_path, source_url, enabled, record, status FROM cameras",
  );
  const existing = new Map((await listPathConfigs()).map((p) => [p.name, p]));
  const enabled = cameras.filter((c) => c.enabled);
  const justAdded = new Set<string>();

  for (const camera of enabled) {
    const desired = desiredPathConfig(camera);
    const current = existing.get(camera.stream_path);
    try {
      if (!current) {
        await addPath(camera.stream_path, desired);
        lastApplied.set(camera.stream_path, JSON.stringify(desired));
        justAdded.add(camera.stream_path);
        console.log(`MediaMTX: added path ${camera.stream_path}`);
      } else if (pathNeedsUpdate(current, desired, lastApplied.get(camera.stream_path))) {
        await replacePath(camera.stream_path, desired);
        lastApplied.set(camera.stream_path, JSON.stringify(desired));
        justAdded.add(camera.stream_path);
        console.log(`MediaMTX: updated path ${camera.stream_path}`);
      } else if (!lastApplied.has(camera.stream_path)) {
        // Already right after a restart of this server: remember it as sent.
        lastApplied.set(camera.stream_path, JSON.stringify(desired));
      }
      lastCameraError.delete(camera.stream_path);
    } catch (err) {
      // One bad camera must not block the rest.
      if (!(err instanceof MediaMtxError) || err.status === undefined) throw err;
      if (lastCameraError.get(camera.stream_path) !== err.message) {
        console.error(`MediaMTX: could not configure ${camera.stream_path}: ${err.message}`);
        lastCameraError.set(camera.stream_path, err.message);
      }
    }
  }

  const wanted = new Set(enabled.map((c) => c.stream_path));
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
