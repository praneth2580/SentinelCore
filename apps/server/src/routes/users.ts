import { Router } from "express";
import { hashPassword, MIN_PASSWORD_LENGTH } from "../auth/passwords.js";
import { deleteOtherSessions } from "../auth/sessions.js";
import { pool } from "../db.js";
import { isRole, isUuid, USERNAME } from "../validation.js";

// Admin only (enforced where this router is mounted).
export const usersRouter = Router();

const COLUMNS = "id, username, role, created_at";

async function otherAdminCount(excludeUserId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    "SELECT count(*) FROM users WHERE role = 'admin' AND id <> $1",
    [excludeUserId],
  );
  return Number(rows[0].count);
}

usersRouter.get("/", async (_req, res) => {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM users ORDER BY username`);
  res.json(rows);
});

usersRouter.post("/", async (req, res) => {
  const { username, password, role } = req.body ?? {};
  if (typeof username !== "string" || !USERNAME.test(username)) {
    res.status(400).json({ error: "username must be 3-32 letters, digits, dots, dashes or underscores" });
    return;
  }
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    res.status(400).json({ error: `password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    return;
  }
  if (!isRole(role)) {
    res.status(400).json({ error: "role must be viewer, operator or admin" });
    return;
  }
  const { rows: clash } = await pool.query("SELECT 1 FROM users WHERE lower(username) = lower($1)", [username]);
  if (clash.length) {
    res.status(409).json({ error: "username already taken" });
    return;
  }
  const { rows } = await pool.query(
    `INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
    [username, await hashPassword(password), role],
  );
  res.status(201).json(rows[0]);
});

usersRouter.patch("/:id", async (req, res) => {
  const { id } = req.params;
  const { role, password } = req.body ?? {};
  if (!isUuid(id)) {
    res.status(404).json({ error: "user not found" });
    return;
  }
  if (role !== undefined && !isRole(role)) {
    res.status(400).json({ error: "role must be viewer, operator or admin" });
    return;
  }
  if (password !== undefined && (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH)) {
    res.status(400).json({ error: `password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    return;
  }
  const { rows: found } = await pool.query<{ role: string }>("SELECT role FROM users WHERE id = $1", [id]);
  if (!found[0]) {
    res.status(404).json({ error: "user not found" });
    return;
  }
  if (found[0].role === "admin" && role !== undefined && role !== "admin" && (await otherAdminCount(id)) === 0) {
    res.status(400).json({ error: "cannot demote the last admin" });
    return;
  }
  if (role !== undefined) await pool.query("UPDATE users SET role = $1 WHERE id = $2", [role, id]);
  if (password !== undefined) {
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(password), id]);
    // A password reset signs the user out everywhere.
    await deleteOtherSessions(id);
  }
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
  res.json(rows[0]);
});

usersRouter.delete("/:id", async (req, res) => {
  const { id } = req.params;
  if (!isUuid(id)) {
    res.status(404).json({ error: "user not found" });
    return;
  }
  if (id === req.user!.id) {
    res.status(400).json({ error: "you cannot delete your own account" });
    return;
  }
  const { rows: found } = await pool.query<{ role: string }>("SELECT role FROM users WHERE id = $1", [id]);
  if (!found[0]) {
    res.status(404).json({ error: "user not found" });
    return;
  }
  if (found[0].role === "admin" && (await otherAdminCount(id)) === 0) {
    res.status(400).json({ error: "cannot delete the last admin" });
    return;
  }
  await pool.query("DELETE FROM users WHERE id = $1", [id]);
  res.status(204).end();
});
