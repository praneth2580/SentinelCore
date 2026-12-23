import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

// Pictures of sightings and face images live beside event snapshots:
//   SNAPSHOT_DIR/sightings/<YYYY-MM-DD>/<sighting id>.jpg
//   SNAPSHOT_DIR/faces/<face sheet id>/<name>.jpg
// Paths in the database are relative to SNAPSHOT_DIR.

function inside(relative: string): string | null {
  const full = path.resolve(config.snapshotDir, relative);
  return full.startsWith(config.snapshotDir + path.sep) ? full : null;
}

export async function saveFile(relative: string, bytes: Buffer): Promise<void> {
  const full = inside(relative);
  if (!full) throw new Error("bad path");
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, bytes);
}

export async function readStored(relative: string): Promise<Buffer | null> {
  const full = inside(relative);
  if (!full) return null;
  try {
    return await readFile(full);
  } catch {
    return null;
  }
}

export async function removeStored(relative: string): Promise<void> {
  const full = inside(relative);
  if (full) await rm(full, { recursive: true, force: true }).catch(() => {});
}
