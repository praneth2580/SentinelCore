import { Router } from "express";
import type { PoolClient } from "pg";
import { parseUserTypeInput } from "../accounts.js";
import { audit } from "../audit.js";
import { pool } from "../db.js";
import { refreshConnectedUsers } from "../realtime.js";
import { isUuid } from "../validation.js";

// Administrators only (enforced where this router is mounted).
export const userTypesRouter = Router();

const SELECT_TYPES = `
  SELECT t.id, t.name, t.description, t.permissions, t.all_cameras, t.is_administrator, t.updated_at,
         COALESCE((SELECT array_agg(k.camera_id::text) FROM user_type_cameras k WHERE k.user_type_id = t.id), '{}') AS camera_ids,
         (SELECT count(*)::int FROM users u WHERE u.user_type_id = t.id) AS user_count
    FROM user_types t`;

type TypeRow = { id: string; name: string; is_administrator: boolean; user_count: number };

async function findType(id: unknown): Promise<TypeRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query<TypeRow>(`${SELECT_TYPES} WHERE t.id = $1`, [id]);
  return rows[0] ?? null;
}

async function nameTaken(name: string, exceptId?: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "SELECT 1 FROM user_types WHERE lower(name) = lower($1) AND id <> COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000')",
    [name, exceptId ?? null],
  );
  return !!rowCount;
}

async function setCameras(client: PoolClient, typeId: string, cameraIds: string[]): Promise<void> {
  await client.query("DELETE FROM user_type_cameras WHERE user_type_id = $1", [typeId]);
  if (cameraIds.length) {
    // Ignores ids of cameras that don't exist (e.g. deleted meanwhile).
    await client.query(
      `INSERT INTO user_type_cameras (user_type_id, camera_id)
       SELECT $1, c.id FROM cameras c WHERE c.id = ANY($2::uuid[])`,
      [typeId, cameraIds],
    );
  }
}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

userTypesRouter.get("/", async (_req, res) => {
  const { rows } = await pool.query(`${SELECT_TYPES} ORDER BY t.is_administrator DESC, lower(t.name)`);
  res.json(rows);
});

userTypesRouter.post("/", async (req, res) => {
  const parsed = parseUserTypeInput(req.body, true);
  if (parsed.error !== undefined) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  if (await nameTaken(v.name!)) {
    res.status(409).json({ error: "a user type with that name already exists" });
    return;
  }
  const id = await inTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO user_types (name, description, permissions, all_cameras) VALUES ($1, $2, $3, $4) RETURNING id`,
      [v.name, v.description ?? "", v.permissions, v.all_cameras],
    );
    await setCameras(client, rows[0].id, v.all_cameras ? [] : v.camera_ids ?? []);
    return rows[0].id;
  });
  await audit(req.user, "user_type.created", { type: "user_type", id, label: v.name },
              { permissions: v.permissions, all_cameras: v.all_cameras, cameras: v.camera_ids?.length ?? 0 });
  res.status(201).json(await findType(id));
});

userTypesRouter.patch("/:id", async (req, res) => {
  const type = await findType(req.params.id);
  if (!type) {
    res.status(404).json({ error: "user type not found" });
    return;
  }
  if (type.is_administrator) {
    res.status(400).json({ error: "the Administrator type can't be changed" });
    return;
  }
  const parsed = parseUserTypeInput(req.body, false);
  if (parsed.error !== undefined) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  if (v.name !== undefined && (await nameTaken(v.name, type.id))) {
    res.status(409).json({ error: "a user type with that name already exists" });
    return;
  }
  await inTransaction(async (client) => {
    const { rows } = await client.query<{ all_cameras: boolean }>(
      `UPDATE user_types SET
         name        = COALESCE($2, name),
         description = COALESCE($3, description),
         permissions = COALESCE($4, permissions),
         all_cameras = COALESCE($5, all_cameras),
         updated_at  = now()
       WHERE id = $1 RETURNING all_cameras`,
      [type.id, v.name ?? null, v.description ?? null, v.permissions ?? null, v.all_cameras ?? null],
    );
    if (rows[0].all_cameras) await setCameras(client, type.id, []);
    else if (v.camera_ids !== undefined) await setCameras(client, type.id, v.camera_ids);
  });
  await refreshConnectedUsers();
  await audit(req.user, "user_type.updated", { type: "user_type", id: type.id, label: v.name ?? type.name },
              { fields: Object.keys(v), ...(v.permissions ? { permissions: v.permissions } : {}) });
  res.json(await findType(type.id));
});

userTypesRouter.delete("/:id", async (req, res) => {
  const type = await findType(req.params.id);
  if (!type) {
    res.status(404).json({ error: "user type not found" });
    return;
  }
  if (type.is_administrator) {
    res.status(400).json({ error: "the Administrator type can't be deleted" });
    return;
  }
  if (type.user_count > 0) {
    res.status(400).json({ error: `${type.user_count} user(s) have this type: move them to another type first` });
    return;
  }
  await pool.query("DELETE FROM user_types WHERE id = $1", [type.id]);
  await audit(req.user, "user_type.deleted", { type: "user_type", id: type.id, label: type.name });
  res.status(204).end();
});
