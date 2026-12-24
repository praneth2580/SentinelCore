import { readdir } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { pool } from "../db.js";
import { decodeSnapshot } from "../event-snapshots.js";
import { isUuid, parseDate } from "../validation.js";
import { BAGS, colourFamily, describe, nearColours, parseAppearance, type Appearance, type Description } from "./describe.js";
import { removeStored, saveFile } from "./files.js";

// Sightings: what one camera saw of one person. See migrations/007_appearance_and_faces.sql.

export type SightingInput = Appearance & {
  camera_id: string;
  track_id: string;
  first_seen: Date;
  last_seen: Date;
  colourless: boolean;
  photo: Buffer | null;
};

const PHOTO_MAX_BYTES = 512 * 1024;

/** A sighting report from the AI engine, or an error message. */
export function parseSighting(body: unknown, now = Date.now()): SightingInput | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!isUuid(b.camera_id)) return "camera_id must be a camera's id";
  if (typeof b.track_id !== "string" || !/^[0-9a-z]{1,32}$/i.test(b.track_id)) return "track_id is required";
  const first = typeof b.first_seen === "number" ? new Date(b.first_seen * 1000) : null;
  const last = typeof b.last_seen === "number" ? new Date(b.last_seen * 1000) : null;
  if (!first || !last || Number.isNaN(first.getTime()) || Number.isNaN(last.getTime()) || last < first) {
    return "first_seen and last_seen must be times in seconds, first before last";
  }
  if (last.getTime() > now + 60_000 || first.getTime() < now - 2 * 86_400_000) return "times must be recent";
  let photo: Buffer | null = null;
  if (b.crop_jpeg_base64 !== undefined && b.crop_jpeg_base64 !== null) {
    photo = decodeSnapshot(b.crop_jpeg_base64);
    if (!photo || photo.length > PHOTO_MAX_BYTES) return "crop_jpeg_base64 must be a JPEG of at most 512 KB";
  }
  const appearance = parseAppearance(b)!;
  return { ...appearance, camera_id: b.camera_id, track_id: b.track_id, first_seen: first, last_seen: last,
           colourless: b.colourless === true, photo };
}

/** Saves a new sighting or updates the earlier report of the same person. */
export async function saveSighting(s: SightingInput): Promise<string | null> {
  const { rows } = await pool.query(
    `INSERT INTO sightings (camera_id, track_id, first_seen, last_seen, top_colour, bottom_colour, items,
                            height_min_cm, height_max_cm, build, colourless)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11 WHERE EXISTS (SELECT 1 FROM cameras WHERE id = $1)
     ON CONFLICT (camera_id, track_id, first_seen) DO UPDATE
       -- Once an AI model has described them, its colours and items stand; the engine's own
       -- later reports only add bags it found.
       SET last_seen = EXCLUDED.last_seen,
           top_colour = CASE WHEN sightings.described_by IS NULL THEN EXCLUDED.top_colour
                             ELSE COALESCE(sightings.top_colour, EXCLUDED.top_colour) END,
           bottom_colour = CASE WHEN sightings.described_by IS NULL THEN EXCLUDED.bottom_colour
                                ELSE COALESCE(sightings.bottom_colour, EXCLUDED.bottom_colour) END,
           items = CASE WHEN sightings.described_by IS NULL THEN EXCLUDED.items
                        ELSE ARRAY(SELECT DISTINCT i FROM unnest(sightings.items || EXCLUDED.items) i ORDER BY i) END,
           height_min_cm = EXCLUDED.height_min_cm, height_max_cm = EXCLUDED.height_max_cm,
           build = EXCLUDED.build, colourless = EXCLUDED.colourless
     RETURNING id, photo_path`,
    [s.camera_id, s.track_id, s.first_seen, s.last_seen, s.top, s.bottom, s.items, s.height_min_cm,
     s.height_max_cm, s.build, s.colourless],
  );
  const row = rows[0];
  if (!row) return null;
  if (s.photo) {
    const relative = row.photo_path ?? `sightings/${s.first_seen.toISOString().slice(0, 10)}/${row.id}.jpg`;
    await saveFile(relative, s.photo);
    if (!row.photo_path) await pool.query("UPDATE sightings SET photo_path = $2 WHERE id = $1", [row.id, relative]);
  }
  return row.id;
}

/** Saves an AI model's description onto its sighting; false if the sighting isn't there. */
export async function saveDescription(d: Description): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE sightings
        SET top_colour = COALESCE($4, top_colour),
            bottom_colour = CASE WHEN $14 THEN COALESCE($5, bottom_colour) END,
            items = ARRAY(SELECT DISTINCT i FROM unnest(items || $6::text[]) i ORDER BY i),
            top_type = $7, top_pattern = $8, bottom_type = $9, headwear = $10, face_covered = $11, shoes = $12,
            described_by = $13
      WHERE camera_id = $1 AND track_id = $2 AND first_seen = $3`,
    [d.camera_id, d.track_id, d.first_seen, d.top, d.bottom, d.items, d.top_type, d.top_pattern, d.bottom_type,
     d.headwear, d.face_covered, d.shoes, d.by, d.legs_visible],
  );
  return (rowCount ?? 0) > 0;
}

export type SightingFilters = {
  from: Date;
  to: Date;
  camera_id: string | null;
  top: string | null;
  bottom: string | null;
  item: string | null;
  height_cm: number | null;
  top_type: string | null;
  bottom_type: string | null;
  headwear: string | null; // a headwear, or "face covered"
  limit: number;
};

/** Search filters from a query string, or an error message. */
export function parseFilters(q: Record<string, unknown>, now = new Date()): SightingFilters | string {
  const to = q.to === undefined ? now : parseDate(q.to);
  const from = q.from === undefined ? new Date((to ?? now).getTime() - 86_400_000) : parseDate(q.from);
  if (!from || !to || from >= to) return "from and to must be times, from before to";
  if (to.getTime() - from.getTime() > 31 * 86_400_000) return "search at most 31 days at a time";
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().toLowerCase().slice(0, 40) : null);
  if (q.camera !== undefined && !isUuid(q.camera)) return "camera must be a camera's id";
  const height = q.height === undefined ? null : Number(q.height);
  if (height !== null && (!Number.isInteger(height) || height < 100 || height > 230)) return "height must be in cm, 100 to 230";
  const limit = Math.min(Math.max(Number(q.limit) || 60, 1), 200);
  return { from, to, camera_id: (q.camera as string) ?? null, top: text(q.top), bottom: text(q.bottom),
           item: text(q.item), height_cm: height, top_type: text(q.top_type), bottom_type: text(q.bottom_type),
           headwear: text(q.headwear), limit };
}

const COLUMNS = `s.id, s.camera_id, c.name AS camera_name, s.first_seen, s.last_seen, s.top_colour AS top,
  s.bottom_colour AS bottom, s.items, s.height_min_cm, s.height_max_cm, s.build, s.colourless,
  s.top_type, s.top_pattern, s.bottom_type, s.headwear, s.face_covered, s.shoes, s.described_by,
  (s.photo_path IS NOT NULL) AS has_photo`;

function withDescription<T extends Record<string, unknown>>(rows: T[]): (T & { description: string })[] {
  return rows.map((r) => ({ ...r, description: describe(r as Partial<Appearance>) }));
}

export async function searchSightings(f: SightingFilters, cameraIds: string[] | null) {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS}
       FROM sightings s JOIN cameras c ON c.id = s.camera_id
      WHERE s.first_seen < $2 AND s.last_seen >= $1
        AND ($3::uuid IS NULL OR s.camera_id = $3)
        AND ($4::text[] IS NULL OR s.top_colour = ANY($4))
        AND ($5::text[] IS NULL OR s.bottom_colour = ANY($5))
        AND ($6::text IS NULL OR $6 = ANY(s.items))
        AND ($7::int IS NULL OR (s.height_min_cm <= $7 + 5 AND s.height_max_cm >= $7 - 5))
        AND ($8::uuid[] IS NULL OR s.camera_id = ANY($8))
        AND ($10::text IS NULL OR s.top_type = $10)
        AND ($11::text IS NULL OR s.bottom_type = $11)
        AND ($12::text IS NULL OR s.headwear = $12 OR ($12 = 'face covered' AND s.face_covered))
      ORDER BY s.first_seen DESC
      LIMIT $9`,
    [f.from, f.to, f.camera_id, f.top ? colourFamily(f.top) : null, f.bottom ? colourFamily(f.bottom) : null,
     f.item, f.height_cm, cameraIds, f.limit, f.top_type, f.bottom_type, f.headwear],
  );
  return withDescription(rows);
}

export async function findSighting(id: string, cameraIds: string[] | null) {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS}, s.photo_path FROM sightings s JOIN cameras c ON c.id = s.camera_id
      WHERE s.id = $1 AND ($2::uuid[] IS NULL OR s.camera_id = ANY($2))`,
    [id, cameraIds],
  );
  return rows[0] ?? null;
}

/**
 * Sightings within 12 hours with the same description: the same colours (or shades of them),
 * the same bags, and heights that overlap. Not proof it's the same person, only that they
 * looked alike; the portal says so.
 */
export async function similarSightings(id: string, cameraIds: string[] | null) {
  const s = await findSighting(id, cameraIds);
  if (!s) return null;
  if (!s.top && !s.bottom && !s.items.length) return { sighting: withDescription([s])[0], similar: [] };
  const { rows } = await pool.query(
    `SELECT ${COLUMNS}
       FROM sightings s JOIN cameras c ON c.id = s.camera_id
      WHERE s.id <> $1
        AND s.first_seen BETWEEN $2::timestamptz - interval '12 hours' AND $2::timestamptz + interval '12 hours'
        AND ($3::text[] IS NULL OR s.top_colour = ANY($3))
        AND ($4::text[] IS NULL OR s.bottom_colour = ANY($4))
        -- The same bags (an AI model may name more items for some sightings than others).
        AND ARRAY(SELECT i FROM unnest(s.items) i WHERE i = ANY($9) ORDER BY i) = $5::text[]
        AND ($6::int IS NULL OR s.height_min_cm IS NULL OR (s.height_min_cm < $7 AND s.height_max_cm > $6))
        AND ($8::uuid[] IS NULL OR s.camera_id = ANY($8))
      ORDER BY s.first_seen
      LIMIT 50`,
    [s.id, s.first_seen, s.top ? nearColours(s.top) : null,
     s.bottom ? nearColours(s.bottom) : null, (s.items as string[]).filter((i) => (BAGS as readonly string[]).includes(i)).sort(),
     s.height_min_cm, s.height_max_cm, cameraIds, [...BAGS]],
  );
  const { photo_path: _photo, ...sighting } = s;
  return { sighting: withDescription([sighting])[0], similar: withDescription(rows) };
}

/** Deletes sightings, and their pictures, older than the retention period. */
export async function deleteOldSightings(retentionDays: number): Promise<number> {
  const { rows } = await pool.query(
    `DELETE FROM sightings WHERE last_seen < now() - make_interval(days => $1) RETURNING photo_path`,
    [retentionDays],
  );
  for (const row of rows) if (row.photo_path) await removeStored(row.photo_path);
  // Day folders older than the period are empty now; remove them too.
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
  const days = await readdir(path.join(config.snapshotDir, "sightings")).catch(() => [] as string[]);
  for (const day of days) if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < cutoff) await removeStored(`sightings/${day}`);
  return rows.length;
}
