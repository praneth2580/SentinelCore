import { readdir, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

// Disk usage for the dashboard. Walking folders is slow on big disks, so results are cached.

export type StorageReport = {
  /** The disk recordings are on; null if the recordings folder isn't mounted here. */
  disk: { total: number; free: number } | null;
  recordings_bytes: number | null;
  /** Recorded bytes per camera, keyed by stream path. */
  per_path: Record<string, number>;
  snapshots_bytes: number;
  measured_at: string;
};

const CACHE_MS = 5 * 60_000;
let cached: { at: number; report: StorageReport } | null = null;
let running: Promise<StorageReport> | null = null;

async function folderSize(dir: string, depth = 0): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && depth < 6) total += await folderSize(full, depth + 1);
    else if (entry.isFile()) total += await stat(full).then((s) => s.size, () => 0);
  }
  return total;
}

async function measure(): Promise<StorageReport> {
  const per_path: Record<string, number> = {};
  let disk: StorageReport["disk"] = null;
  let recordings_bytes: number | null = null;
  if (config.recordingsDir) {
    try {
      const fs = await statfs(config.recordingsDir);
      disk = { total: fs.blocks * fs.bsize, free: fs.bavail * fs.bsize };
      recordings_bytes = 0;
      for (const entry of await readdir(config.recordingsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const size = await folderSize(path.join(config.recordingsDir, entry.name));
        per_path[entry.name] = size;
        recordings_bytes += size;
      }
    } catch {
      disk = null;
      recordings_bytes = null;
    }
  }
  const snapshots_bytes = await folderSize(config.snapshotDir);
  return { disk, recordings_bytes, per_path, snapshots_bytes, measured_at: new Date().toISOString() };
}

export async function storageReport(): Promise<StorageReport> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.report;
  running ??= measure().then((report) => {
    cached = { at: Date.now(), report };
    return report;
  }).finally(() => {
    running = null;
  });
  return running;
}
