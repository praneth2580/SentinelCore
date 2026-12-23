import { pool } from "../db.js";

// Rights a user type can grant. Managing users and user types is not one of them:
// only Administrators can do that, so nobody can grant themselves more access.
export const PERMISSIONS = [
  { key: "live.view", label: "Watch live video", group: "Watch" },
  { key: "events.view", label: "See events", group: "Watch" },
  { key: "map.view", label: "See the live map", group: "Watch" },
  { key: "recordings.view", label: "Watch recordings", group: "Watch" },
  { key: "people.search", label: "Search people by what they wore and carried", group: "Investigate" },
  { key: "faces.build", label: "Build face images from recordings", group: "Investigate" },
  { key: "cameras.manage", label: "Add, edit and delete cameras", group: "Manage" },
  { key: "cameras.calibrate", label: "Calibrate cameras on the map", group: "Manage" },
  { key: "map.manage", label: "Change map settings", group: "Manage" },
  { key: "audit.view", label: "See the audit log", group: "Administer" },
] as const;

export type Permission = (typeof PERMISSIONS)[number]["key"];
const PERMISSION_KEYS = new Set<string>(PERMISSIONS.map((p) => p.key));
export const isPermission = (value: unknown): value is Permission =>
  typeof value === "string" && PERMISSION_KEYS.has(value);

export type AuthUser = {
  id: string;
  username: string;
  full_name: string | null;
  type_id: string;
  type_name: string;
  is_administrator: boolean;
  permissions: Permission[];
  /** Cameras this user may see, or null for all cameras. */
  camera_ids: string[] | null;
};

export function can(user: AuthUser, permission: Permission): boolean {
  return user.is_administrator || user.permissions.includes(permission);
}

export function canSeeCamera(user: AuthUser, cameraId: string | null): boolean {
  if (user.is_administrator || user.camera_ids === null) return true;
  return cameraId !== null && user.camera_ids.includes(cameraId);
}

/** For SQL filters like `($n::uuid[] IS NULL OR c.id = ANY($n))`. */
export function cameraScope(user: AuthUser): string[] | null {
  return user.is_administrator ? null : user.camera_ids;
}

// Only active accounts: not disabled, not expired.
const ACTIVE_USER_SQL = `
  SELECT u.id, u.username, u.full_name, t.id AS type_id, t.name AS type_name,
         t.is_administrator, t.permissions,
         CASE WHEN t.is_administrator OR t.all_cameras THEN NULL
              ELSE COALESCE((SELECT array_agg(k.camera_id::text) FROM user_type_cameras k
                              WHERE k.user_type_id = t.id), '{}')
         END AS camera_ids
    FROM users u
    JOIN user_types t ON t.id = u.user_type_id`;
const ACTIVE_CONDITION = "NOT u.disabled AND (u.expires_at IS NULL OR u.expires_at > now())";

function toAuthUser(row: Record<string, unknown> | undefined): AuthUser | null {
  if (!row) return null;
  return {
    ...(row as Omit<AuthUser, "permissions">),
    permissions: ((row.permissions as string[]) ?? []).filter(isPermission),
  } as AuthUser;
}

export async function loadActiveUser(userId: string): Promise<AuthUser | null> {
  const { rows } = await pool.query(`${ACTIVE_USER_SQL} WHERE u.id = $1 AND ${ACTIVE_CONDITION}`, [userId]);
  return toAuthUser(rows[0]);
}

export async function loadActiveUserBySession(tokenHash: string): Promise<AuthUser | null> {
  const { rows } = await pool.query(
    `${ACTIVE_USER_SQL}
       JOIN sessions s ON s.user_id = u.id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND ${ACTIVE_CONDITION}`,
    [tokenHash],
  );
  return toAuthUser(rows[0]);
}

/** Active Administrators other than this user; stops the last one being removed or locked out. */
export async function otherActiveAdministrators(excludeUserId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT count(*) FROM users u JOIN user_types t ON t.id = u.user_type_id
      WHERE t.is_administrator AND u.id <> $1 AND ${ACTIVE_CONDITION}`,
    [excludeUserId],
  );
  return Number(rows[0].count);
}

/** The active accounts among these ids. */
export async function loadActiveUsers(userIds: string[]): Promise<AuthUser[]> {
  if (userIds.length === 0) return [];
  const { rows } = await pool.query(`${ACTIVE_USER_SQL} WHERE u.id = ANY($1::uuid[]) AND ${ACTIVE_CONDITION}`, [userIds]);
  return rows.map((row) => toAuthUser(row)!);
}
