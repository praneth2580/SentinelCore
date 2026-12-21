const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export const USERNAME = /^[a-zA-Z0-9._-]{3,32}$/;
export const ROLES = ["viewer", "operator", "admin"] as const;
export const isRole = (value: unknown): value is (typeof ROLES)[number] =>
  typeof value === "string" && (ROLES as readonly string[]).includes(value);

export function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
