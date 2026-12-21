import { pool } from "./db.js";

type Actor = { id: string; username: string } | null | undefined;
type Target = { type: string; id?: string | null; label?: string | null };

/** Records an action in the audit log. Never throws: a logging failure must not break the action. */
export async function audit(actor: Actor, action: string, target?: Target, details: Record<string, unknown> = {}): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO audit_log (user_id, username, action, target_type, target_id, target_label, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [actor?.id ?? null, actor?.username ?? null, action, target?.type ?? null, target?.id ?? null,
       target?.label ?? null, details],
    );
  } catch (err) {
    console.error(`audit log write failed for ${action}:`, err);
  }
}

export async function deleteOldAuditEntries(retentionDays: number): Promise<void> {
  await pool.query("DELETE FROM audit_log WHERE at < now() - make_interval(days => $1)", [retentionDays]);
}
