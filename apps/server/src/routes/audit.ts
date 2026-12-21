import { Router } from "express";
import { pool } from "../db.js";
import { isUuid } from "../validation.js";

// Administrators and users whose type has audit.view (enforced where mounted).
export const auditRouter = Router();

/** Newest first. ?limit=100&before=<id>&category=auth|user|user_type|camera|map|recording&user_id=… */
auditRouter.get("/", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const before = /^\d+$/.test(String(req.query.before ?? "")) ? String(req.query.before) : null;
  const category = typeof req.query.category === "string" && /^[a-z_]{1,20}$/.test(req.query.category)
    ? `${req.query.category}.%` : null;
  const userId = isUuid(req.query.user_id) ? req.query.user_id : null;

  const { rows } = await pool.query(
    `SELECT id, at, user_id, username, action, target_type, target_id, target_label, details
       FROM audit_log
      WHERE ($2::bigint IS NULL OR id < $2)
        AND ($3::text IS NULL OR action LIKE $3)
        AND ($4::uuid IS NULL OR user_id = $4)
      ORDER BY id DESC
      LIMIT $1`,
    [limit, before, category, userId],
  );
  res.json({ entries: rows, next_before: rows.length === limit ? rows[rows.length - 1].id : null });
});
