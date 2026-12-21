import { Router, type Request } from "express";
import { parseUserInput, type UserInput } from "../accounts.js";
import { audit } from "../audit.js";
import { otherActiveAdministrators } from "../auth/access.js";
import { hashPassword } from "../auth/passwords.js";
import { deleteOtherSessions } from "../auth/sessions.js";
import { pool } from "../db.js";
import { refreshConnectedUsers } from "../realtime.js";
import { isUuid } from "../validation.js";

// Administrators only (enforced where this router is mounted).
export const usersRouter = Router();

const SELECT_USERS = `
  SELECT u.id, u.username, u.full_name, u.email, u.phone, u.disabled, u.expires_at,
         u.last_login_at, u.created_at, u.user_type_id, t.name AS user_type_name, t.is_administrator,
         (u.expires_at IS NOT NULL AND u.expires_at <= now()) AS expired
    FROM users u JOIN user_types t ON t.id = u.user_type_id`;

type UserRow = { id: string; username: string; is_administrator: boolean; disabled: boolean; expired: boolean };

async function findUser(id: unknown): Promise<UserRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query<UserRow>(`${SELECT_USERS} WHERE u.id = $1`, [id]);
  return rows[0] ?? null;
}

async function userTypeIsAdministrator(typeId: string): Promise<boolean | null> {
  const { rows } = await pool.query<{ is_administrator: boolean }>(
    "SELECT is_administrator FROM user_types WHERE id = $1", [typeId],
  );
  return rows[0]?.is_administrator ?? null;
}

async function usernameTaken(username: string, exceptId?: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "SELECT 1 FROM users WHERE lower(username) = lower($1) AND id <> COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000')",
    [username, exceptId ?? null],
  );
  return !!rowCount;
}

/** Field names that changed, for the audit log (never the password itself). */
function changedFields(input: UserInput): string[] {
  return Object.keys(input).map((k) => (k === "password" ? "password (reset)" : k));
}

usersRouter.get("/", async (_req, res) => {
  const { rows } = await pool.query(`${SELECT_USERS} ORDER BY lower(u.username)`);
  res.json(rows);
});

usersRouter.post("/", async (req, res) => {
  const parsed = parseUserInput(req.body, true);
  if (parsed.error !== undefined) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  if ((await userTypeIsAdministrator(v.user_type_id!)) === null) {
    res.status(400).json({ error: "that user type doesn't exist" });
    return;
  }
  if (await usernameTaken(v.username!)) {
    res.status(409).json({ error: "username already taken" });
    return;
  }
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (username, password_hash, user_type_id, full_name, email, phone, disabled, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [v.username, await hashPassword(v.password!), v.user_type_id, v.full_name ?? null, v.email ?? null,
     v.phone ?? null, v.disabled ?? false, v.expires_at ?? null],
  );
  await audit(req.user, "user.created", { type: "user", id: rows[0].id, label: v.username },
              { fields: changedFields(v).filter((f) => !f.startsWith("password")) });
  const created = await pool.query(`${SELECT_USERS} WHERE u.id = $1`, [rows[0].id]);
  res.status(201).json(created.rows[0]);
});

/** Reasons an Administrator can't make this change, e.g. removing the last Administrator. */
async function lockoutProblem(req: Request, target: UserRow, v: UserInput): Promise<string | null> {
  const self = target.id === req.user!.id;
  const losesAdmin = target.is_administrator && v.user_type_id !== undefined
    && !(await userTypeIsAdministrator(v.user_type_id));
  const deactivates = v.disabled === true || (v.expires_at !== undefined && v.expires_at !== null);

  if (self && v.disabled === true) return "you can't disable your own account";
  if (self && losesAdmin) return "you can't change your own user type";
  if (target.is_administrator && (losesAdmin || deactivates) && (await otherActiveAdministrators(target.id)) === 0) {
    return "this is the last active Administrator: make someone else an Administrator first";
  }
  return null;
}

usersRouter.patch("/:id", async (req, res) => {
  const target = await findUser(req.params.id);
  if (!target) {
    res.status(404).json({ error: "user not found" });
    return;
  }
  const parsed = parseUserInput(req.body, false);
  if (parsed.error !== undefined) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  if (v.user_type_id !== undefined && (await userTypeIsAdministrator(v.user_type_id)) === null) {
    res.status(400).json({ error: "that user type doesn't exist" });
    return;
  }
  if (v.username !== undefined && (await usernameTaken(v.username, target.id))) {
    res.status(409).json({ error: "username already taken" });
    return;
  }
  const problem = await lockoutProblem(req, target, v);
  if (problem) {
    res.status(400).json({ error: problem });
    return;
  }

  await pool.query(
    `UPDATE users SET
       username     = COALESCE($2, username),
       user_type_id = COALESCE($3, user_type_id),
       full_name    = CASE WHEN $4 THEN $5 ELSE full_name END,
       email        = CASE WHEN $6 THEN $7 ELSE email END,
       phone        = CASE WHEN $8 THEN $9 ELSE phone END,
       disabled     = COALESCE($10, disabled),
       expires_at   = CASE WHEN $11 THEN $12 ELSE expires_at END,
       password_hash = COALESCE($13, password_hash),
       updated_at   = now()
     WHERE id = $1`,
    [target.id, v.username ?? null, v.user_type_id ?? null,
     "full_name" in v, v.full_name ?? null, "email" in v, v.email ?? null, "phone" in v, v.phone ?? null,
     v.disabled ?? null, "expires_at" in v, v.expires_at ?? null,
     v.password ? await hashPassword(v.password) : null],
  );

  // A password reset or disabling signs the user out everywhere.
  if (v.password !== undefined || v.disabled === true) await deleteOtherSessions(target.id);
  await refreshConnectedUsers();

  await audit(req.user, v.password !== undefined ? "user.password_reset" : "user.updated",
              { type: "user", id: target.id, label: v.username ?? target.username }, { fields: changedFields(v) });
  const updated = await pool.query(`${SELECT_USERS} WHERE u.id = $1`, [target.id]);
  res.json(updated.rows[0]);
});

usersRouter.delete("/:id", async (req, res) => {
  const target = await findUser(req.params.id);
  if (!target) {
    res.status(404).json({ error: "user not found" });
    return;
  }
  if (target.id === req.user!.id) {
    res.status(400).json({ error: "you can't delete your own account" });
    return;
  }
  if (target.is_administrator && (await otherActiveAdministrators(target.id)) === 0) {
    res.status(400).json({ error: "this is the last active Administrator" });
    return;
  }
  await pool.query("DELETE FROM users WHERE id = $1", [target.id]);
  await refreshConnectedUsers();
  await audit(req.user, "user.deleted", { type: "user", id: target.id, label: target.username });
  res.status(204).end();
});
