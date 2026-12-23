import { pool } from "../db.js";
import { decodeSnapshot } from "../event-snapshots.js";
import { isUuid, parseDate } from "../validation.js";
import { A4, buildPdf, jpegInfo, type PdfImage, type PdfText } from "./pdf.js";
import { readStored, removeStored, saveFile } from "./files.js";

// Face images: jobs the AI engine takes one at a time, and their results.
// See migrations/007_appearance_and_faces.sql and services/ai/sentinel_ai/faces.py.

export const CLIP_BEFORE_SECONDS = 8;
export const CLIP_SECONDS = 16;
// The recording of the clip's last seconds has to be written before the engine reads it.
const RECORDING_DELAY_SECONDS = 12;
const MAX_WAITING_PER_USER = 3;
// A job with no progress for this long was interrupted (the engine restarted).
const STUCK_MINUTES = 5;

export const REASONS = ["no_recording", "no_person", "no_face", "face_too_small", "too_dark", "few_faces", "error",
  "interrupted"] as const;
const STAGES = new Set(["clip", "people", "faces", "combining"]);

export type FaceRequest = { camera_id: string; at: Date; box: [number, number, number, number]; event_id: string | null };

/** A request to build a face image, or an error message. */
export function parseFaceRequest(body: unknown, now = Date.now()): FaceRequest | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!isUuid(b.camera_id)) return "camera_id must be a camera's id";
  const at = parseDate(b.at);
  if (!at) return "at must be a time";
  if (at.getTime() > now + 5_000) return "at can't be in the future";
  const box = b.box;
  if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => typeof v === "number" && v >= 0 && v <= 1)) {
    return "box must be four numbers from 0 to 1: left, top, right, bottom";
  }
  const [x1, y1, x2, y2] = box as number[];
  if (x2 - x1 < 0.01 || y2 - y1 < 0.02) return "draw a box around the person";
  if (b.event_id !== undefined && b.event_id !== null && !isUuid(b.event_id)) return "event_id must be an event's id";
  return { camera_id: b.camera_id, at, box: [x1, y1, x2, y2], event_id: (b.event_id as string) ?? null };
}

export async function waitingFor(userId: string): Promise<number> {
  const { rows } = await pool.query(
    "SELECT count(*)::int AS n FROM face_sheets WHERE created_by = $1 AND status IN ('queued', 'running')", [userId]);
  return rows[0].n;
}
export const tooManyWaiting = (n: number) => n >= MAX_WAITING_PER_USER;

export async function createFaceSheet(r: FaceRequest, userId: string): Promise<string> {
  const clipStart = new Date(r.at.getTime() - CLIP_BEFORE_SECONDS * 1000);
  const notBefore = new Date(Math.max(Date.now(), clipStart.getTime() + (CLIP_SECONDS + RECORDING_DELAY_SECONDS) * 1000));
  const { rows } = await pool.query(
    `INSERT INTO face_sheets (created_by, camera_id, event_id, at, box, clip_start, clip_seconds, not_before)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [userId, r.camera_id, r.event_id, r.at, r.box, clipStart, CLIP_SECONDS, notBefore],
  );
  return rows[0].id;
}

/** The oldest job that is ready, marked as running; for the AI engine. */
export async function claimNextJob() {
  await pool.query(
    `UPDATE face_sheets SET status = 'failed', reason = 'interrupted', finished_at = now()
      WHERE status = 'running' AND updated_at < now() - make_interval(mins => $1)`,
    [STUCK_MINUTES],
  );
  const { rows } = await pool.query(
    `UPDATE face_sheets SET status = 'running', stage = 'clip', updated_at = now()
      WHERE id = (SELECT id FROM face_sheets WHERE status = 'queued' AND not_before <= now()
                   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, box, extract(epoch FROM at - clip_start) AS at_offset, clip_seconds AS duration`,
  );
  const job = rows[0];
  return job ? { id: job.id, box: job.box, at_offset: Number(job.at_offset), duration: Number(job.duration) } : null;
}

export async function jobClip(id: string) {
  const { rows } = await pool.query(
    `SELECT f.clip_start, f.clip_seconds, c.stream_path FROM face_sheets f JOIN cameras c ON c.id = f.camera_id
      WHERE f.id = $1 AND f.status = 'running'`, [id]);
  return rows[0] ?? null;
}

export async function recordProgress(id: string, body: unknown): Promise<boolean> {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.stage !== "string" || !STAGES.has(b.stage) || !Number.isInteger(b.done) || !Number.isInteger(b.total)) return false;
  await pool.query(
    `UPDATE face_sheets SET stage = $2, progress_done = $3, progress_total = $4, updated_at = now()
      WHERE id = $1 AND status = 'running'`,
    [id, b.stage, Math.max(0, b.done as number), Math.max(0, b.total as number)],
  );
  return true;
}

type ResultFrame = { at: number; quality: number; width_px: number; usable: boolean; jpeg: Buffer };

/** The engine's result, or an error message. */
export function parseResult(body: unknown):
  { status: "done" | "failed"; reason: string | null; frames: ResultFrame[]; combined: Buffer | null;
    combined_count: number; stats: Record<string, number> } | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.status !== "done" && b.status !== "failed") return "status must be done or failed";
  if (b.reason !== null && b.reason !== undefined && !(REASONS as readonly string[]).includes(b.reason as string)) return "unknown reason";
  if (!Array.isArray(b.frames) || b.frames.length > 8) return "frames must be a list of at most 8";
  const frames: ResultFrame[] = [];
  for (const f of b.frames as Record<string, unknown>[]) {
    const jpeg = decodeSnapshot(f?.jpeg_base64);
    if (!jpeg || typeof f.at !== "number" || typeof f.quality !== "number") return "each frame needs at, quality and a JPEG";
    frames.push({ at: f.at, quality: Math.min(1, Math.max(0, f.quality)), width_px: Number(f.width_px) || 0,
                  usable: f.usable === true, jpeg });
  }
  let combined: Buffer | null = null;
  if (b.combined_jpeg_base64) {
    combined = decodeSnapshot(b.combined_jpeg_base64);
    if (!combined) return "combined_jpeg_base64 must be a JPEG";
  }
  const stats: Record<string, number> = {};
  for (const [k, v] of Object.entries((b.stats ?? {}) as Record<string, unknown>)) {
    if (/^[a-z_]{1,32}$/.test(k) && Number.isInteger(v)) stats[k] = v as number;
  }
  return { status: b.status, reason: (b.reason as string) ?? null, frames, combined,
           combined_count: Number.isInteger(b.combined_count) ? (b.combined_count as number) : 0, stats };
}

export async function saveResult(id: string, r: Exclude<ReturnType<typeof parseResult>, string>): Promise<boolean> {
  const { rows } = await pool.query("SELECT clip_start FROM face_sheets WHERE id = $1 AND status = 'running'", [id]);
  if (!rows[0]) return false;
  const clipStart = new Date(rows[0].clip_start).getTime();
  const frames = [];
  for (const [i, f] of r.frames.entries()) {
    const name = `frame-${i + 1}`;
    await saveFile(`faces/${id}/${name}.jpg`, f.jpeg);
    const info = jpegInfo(f.jpeg);
    frames.push({ name, at: new Date(clipStart + f.at * 1000).toISOString(), quality: Math.round(f.quality * 100) / 100,
                  width_px: f.width_px, usable: f.usable, image_width: info?.width ?? null, image_height: info?.height ?? null });
  }
  if (r.combined) await saveFile(`faces/${id}/combined.jpg`, r.combined);
  await pool.query(
    `UPDATE face_sheets SET status = $2, reason = $3, frames = $4, combined_count = $5, stats = $6,
            stage = NULL, finished_at = now(), updated_at = now()
      WHERE id = $1`,
    [id, r.status, r.reason, JSON.stringify(frames), r.combined ? r.combined_count : 0, r.stats],
  );
  return true;
}

const SHEET_COLUMNS = `f.id, f.created_at, f.created_by, u.username AS created_by_name, u.full_name AS created_by_full_name,
  f.camera_id, c.name AS camera_name, f.event_id, f.at, f.box, f.clip_start, f.clip_seconds, f.status, f.stage,
  f.progress_done, f.progress_total, f.reason, f.frames, f.combined_count, f.stats, f.kept, f.finished_at,
  (SELECT count(*)::int FROM face_sheets q WHERE q.status = 'queued' AND q.created_at < f.created_at) AS waiting_before`;

export async function listFaceSheets(cameraIds: string[] | null, eventId: string | null) {
  const { rows } = await pool.query(
    `SELECT ${SHEET_COLUMNS}
       FROM face_sheets f JOIN cameras c ON c.id = f.camera_id LEFT JOIN users u ON u.id = f.created_by
      WHERE ($1::uuid[] IS NULL OR f.camera_id = ANY($1)) AND ($2::uuid IS NULL OR f.event_id = $2)
      ORDER BY f.created_at DESC LIMIT 100`,
    [cameraIds, eventId],
  );
  return rows;
}

export async function findFaceSheet(id: string, cameraIds: string[] | null) {
  const { rows } = await pool.query(
    `SELECT ${SHEET_COLUMNS}
       FROM face_sheets f JOIN cameras c ON c.id = f.camera_id LEFT JOIN users u ON u.id = f.created_by
      WHERE f.id = $1 AND ($2::uuid[] IS NULL OR f.camera_id = ANY($2))`,
    [id, cameraIds],
  );
  return rows[0] ?? null;
}

export const isImageName = (name: string) => name === "combined" || /^frame-[1-8]$/.test(name);
export const readFaceImage = (id: string, name: string) => readStored(`faces/${id}/${name}.jpg`);

export async function setKept(id: string, kept: boolean): Promise<void> {
  await pool.query("UPDATE face_sheets SET kept = $2 WHERE id = $1", [id, kept]);
}

export async function deleteFaceSheet(id: string): Promise<void> {
  await pool.query("DELETE FROM face_sheets WHERE id = $1", [id]);
  await removeStored(`faces/${id}`);
}

/** Deletes face images older than the retention period, unless kept on purpose. */
export async function deleteOldFaceSheets(retentionDays: number): Promise<number> {
  const { rows } = await pool.query(
    `DELETE FROM face_sheets WHERE NOT kept AND created_at < now() - make_interval(days => $1) RETURNING id`,
    [retentionDays],
  );
  for (const row of rows) await removeStored(`faces/${row.id}`);
  return rows.length;
}

// What each reason means, for the PDF. The portal has its own wording (apps/web/lib/faces.ts).
const REASON_TEXT: Record<string, string> = {
  no_recording: "There is no recording at that time.",
  no_person: "No person was found in the box that was drawn.",
  no_face: "No usable face: the person faces away, or their face is covered.",
  face_too_small: "The face is too small in this camera's picture (under 40 pixels wide).",
  too_dark: "The face is too dark to make out.",
  few_faces: "Fewer than 3 good frames, so no combined image.",
  error: "Something went wrong while building it.",
  interrupted: "The AI engine stopped while building it.",
};

type Sheet = NonNullable<Awaited<ReturnType<typeof findFaceSheet>>>;

/** One page: who, where and when, the combined image and the real frames with their times. */
export async function faceSheetPdf(sheet: Sheet, timeZone: string): Promise<Buffer> {
  const when = (d: Date | string) => new Date(d).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "medium" });
  const texts: PdfText[] = [];
  const images: PdfImage[] = [];
  const left = 50;
  let y = A4.height - 70;
  texts.push({ x: left, y, size: 20, text: "Face images", bold: true });
  y -= 26;
  for (const line of [`Camera: ${sheet.camera_name}`, `Moment chosen: ${when(sheet.at)}`,
                      `Clip looked at: ${when(sheet.clip_start)}, ${Math.round(sheet.clip_seconds)} seconds`,
                      `Built by ${sheet.created_by_full_name || sheet.created_by_name || "a deleted user"} on ${when(sheet.created_at)}`]) {
    texts.push({ x: left, y, size: 11, text: line });
    y -= 16;
  }
  if (sheet.reason) {
    y -= 4;
    texts.push({ x: left, y, size: 11, text: REASON_TEXT[sheet.reason] ?? sheet.reason, bold: true });
    y -= 16;
  }
  y -= 14;
  const combined = sheet.combined_count ? await readFaceImage(sheet.id, "combined") : null;
  if (combined) {
    texts.push({ x: left, y, size: 13, text: "Combined image", bold: true });
    y -= 8;
    const size = 200;
    images.push({ x: left, y: y - size, width: size, height: size, jpeg: combined });
    const note = [`Merged from ${sheet.combined_count} of the real frames below, lined up`, "on one another. No detail is added or invented;",
                  "use the real frames as the evidence."];
    note.forEach((line, i) => texts.push({ x: left + size + 16, y: y - 14 - i * 14, size: 10, text: line, grey: true }));
    y -= size + 30;
  }
  const frames = sheet.frames as { name: string; at: string; quality: number; usable: boolean; image_width: number | null; image_height: number | null }[];
  if (frames.length) {
    texts.push({ x: left, y, size: 13, text: frames.some((f) => f.usable) ? "Best real frames" : "Clearest views found (not usable)", bold: true });
    y -= 8;
    const cell = 95, gap = 4;
    for (const [i, f] of frames.entries()) {
      const jpeg = await readFaceImage(sheet.id, f.name);
      if (!jpeg) continue;
      const x = left + i * (cell + gap);
      const ratio = f.image_width && f.image_height ? f.image_width / f.image_height : 1;
      const w = ratio >= 1 ? cell : cell * ratio, h = ratio >= 1 ? cell / ratio : cell;
      images.push({ x: x + (cell - w) / 2, y: y - cell + (cell - h) / 2, width: w, height: h, jpeg });
      texts.push({ x, y: y - cell - 14, size: 9, text: new Date(f.at).toLocaleTimeString("en-GB", { timeZone }) });
      texts.push({ x, y: y - cell - 26, size: 8, text: `Quality ${Math.round(f.quality * 100)}%`, grey: true });
    }
  }
  texts.push({ x: left, y: 40, size: 8, grey: true,
               text: `SentinelCore face sheet ${sheet.id}. Times are this site's (${timeZone}). Printed ${when(new Date())}.` });
  return buildPdf(texts, images, `Face images, ${sheet.camera_name}`);
}
