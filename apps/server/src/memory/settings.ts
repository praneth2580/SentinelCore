import { pool } from "../db.js";

// The Administrator's switches for appearance memory and face images.
export type MemorySettings = { appearance: boolean; retention_days: number };

export async function getMemorySettings(): Promise<MemorySettings> {
  const { rows } = await pool.query("SELECT appearance, retention_days FROM memory_settings");
  return rows[0] ?? { appearance: true, retention_days: 14 };
}

/** The validated changes, or an error message. */
export function parseMemorySettings(body: unknown): Partial<MemorySettings> | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: Partial<MemorySettings> = {};
  if (b.appearance !== undefined) {
    if (typeof b.appearance !== "boolean") return "appearance must be true or false";
    out.appearance = b.appearance;
  }
  if (b.retention_days !== undefined) {
    if (!Number.isInteger(b.retention_days) || (b.retention_days as number) < 1 || (b.retention_days as number) > 90) {
      return "retention_days must be a whole number from 1 to 90";
    }
    out.retention_days = b.retention_days as number;
  }
  return out;
}

export async function updateMemorySettings(changes: Partial<MemorySettings>): Promise<MemorySettings> {
  const { rows } = await pool.query(
    `UPDATE memory_settings SET appearance = COALESCE($1, appearance), retention_days = COALESCE($2, retention_days),
            updated_at = now()
      RETURNING appearance, retention_days`,
    [changes.appearance ?? null, changes.retention_days ?? null],
  );
  return rows[0];
}
