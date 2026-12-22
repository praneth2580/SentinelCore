import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { pool } from "./db.js";

// Event snapshots are JPEGs on disk under SNAPSHOT_DIR/<YYYY-MM-DD>/<event id>.jpg.
// The database stores the path relative to SNAPSHOT_DIR.

const MAX_BYTES = 4 * 1024 * 1024;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

/** Decodes a base64 JPEG from the AI engine; null if it isn't one or is too large. */
export function decodeSnapshot(base64: unknown): Buffer | null {
  if (typeof base64 !== "string" || base64.length > Math.ceil((MAX_BYTES * 4) / 3) + 4) return null;
  const bytes = Buffer.from(base64, "base64");
  return bytes.length > 0 && bytes.length <= MAX_BYTES && bytes.subarray(0, 3).equals(JPEG_MAGIC) ? bytes : null;
}

function resolveInside(relative: string): string | null {
  const full = path.resolve(config.snapshotDir, relative);
  return full.startsWith(config.snapshotDir + path.sep) ? full : null;
}

export async function saveEventSnapshot(eventId: string, occurredAt: Date, jpeg: Buffer): Promise<string> {
  const day = occurredAt.toISOString().slice(0, 10);
  const relative = `${day}/${eventId}.jpg`;
  await mkdir(path.join(config.snapshotDir, day), { recursive: true });
  await writeFile(path.join(config.snapshotDir, relative), jpeg);
  await pool.query("UPDATE events SET snapshot_path = $2 WHERE id = $1", [eventId, relative]);
  return relative;
}

export async function readEventSnapshot(relative: string): Promise<Buffer | null> {
  const full = resolveInside(relative);
  if (!full) return null;
  try {
    return await readFile(full);
  } catch {
    return null;
  }
}

/** Removes the pictures of these events from disk (after their events are gone). */
export async function removeEventSnapshotFiles(relativePaths: string[]): Promise<void> {
  for (const relative of relativePaths) {
    const full = resolveInside(relative);
    if (full) await rm(full, { force: true }).catch(() => {});
  }
}

/** Removes snapshots older than the retention period (their events stay). */
export async function deleteOldEventSnapshots(retentionDays: number): Promise<void> {
  await pool.query(
    `UPDATE events SET snapshot_path = NULL
      WHERE snapshot_path IS NOT NULL AND occurred_at < now() - make_interval(days => $1)`,
    [retentionDays],
  );
  // Whole day folders older than the cutoff go; the cutoff day itself is removed the next day.
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
  let days: string[];
  try {
    days = await readdir(config.snapshotDir);
  } catch {
    return; // Nothing saved yet.
  }
  for (const day of days) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < cutoff) {
      await rm(path.join(config.snapshotDir, day), { recursive: true, force: true });
    }
  }
}

// ---- signed links, so a phone notification can show the picture without a session ----

const KEY = createHmac("sha256", config.internalApiToken).update("event-snapshot-v1").digest();
const LINK_DAYS = 7;

export function createSnapshotToken(eventId: string, now = Date.now()): string {
  const expires = Math.floor(now / 1000) + LINK_DAYS * 86_400;
  const mac = createHmac("sha256", KEY).update(`${eventId}.${expires}`).digest("base64url");
  return `${expires}.${mac}`;
}

export function verifySnapshotToken(token: string, eventId: string, now = Date.now()): boolean {
  const [expiresText, mac] = token.split(".");
  const expires = Number(expiresText);
  if (!mac || !Number.isInteger(expires) || expires * 1000 < now) return false;
  const expected = createHmac("sha256", KEY).update(`${eventId}.${expires}`).digest();
  const given = Buffer.from(mac, "base64url");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
