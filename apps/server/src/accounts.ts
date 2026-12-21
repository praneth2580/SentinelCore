// Validation for user and user-type input. Pure functions, no database: see accounts.test.ts.
import { isPermission, type Permission } from "./auth/access.js";
import { MIN_PASSWORD_LENGTH } from "./auth/passwords.js";
import { isUuid, USERNAME } from "./validation.js";

type Result<T> = { value: T; error?: undefined } | { value?: undefined; error: string };

export type UserInput = {
  username?: string;
  password?: string;
  user_type_id?: string;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  disabled?: boolean;
  expires_at?: Date | null;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9 ()-]{5,20}$/;

/** Empty strings clear optional text fields. */
function optionalText(value: unknown, max: number, pattern?: RegExp): Result<string | null> | null {
  if (value === undefined) return null;
  if (value === null || value === "") return { value: null };
  if (typeof value !== "string" || value.trim().length > max || (pattern && !pattern.test(value.trim()))) {
    return { error: "invalid" };
  }
  return { value: value.trim() };
}

/** Validates a create (all required fields) or a partial update. */
export function parseUserInput(body: unknown, creating: boolean, now = new Date()): Result<UserInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: UserInput = {};

  if (creating || b.username !== undefined) {
    if (typeof b.username !== "string" || !USERNAME.test(b.username)) {
      return { error: "username must be 3-32 letters, digits, dots, dashes or underscores" };
    }
    out.username = b.username;
  }
  if (creating || b.password !== undefined) {
    if (typeof b.password !== "string" || b.password.length < MIN_PASSWORD_LENGTH) {
      return { error: `password must be at least ${MIN_PASSWORD_LENGTH} characters` };
    }
    out.password = b.password;
  }
  if (creating || b.user_type_id !== undefined) {
    if (!isUuid(b.user_type_id)) return { error: "choose a user type" };
    out.user_type_id = b.user_type_id;
  }

  const fields: [keyof UserInput, unknown, number, RegExp | undefined, string][] = [
    ["full_name", b.full_name, 100, undefined, "full name must be at most 100 characters"],
    ["email", b.email, 254, EMAIL, "email address doesn't look right"],
    ["phone", b.phone, 20, PHONE, "phone number may contain digits, spaces, + ( ) and -"],
  ];
  for (const [key, value, max, pattern, message] of fields) {
    const parsed = optionalText(value, max, pattern);
    if (parsed?.error) return { error: message };
    if (parsed) (out as Record<string, unknown>)[key] = parsed.value;
  }

  if (b.disabled !== undefined) {
    if (typeof b.disabled !== "boolean") return { error: "disabled must be true or false" };
    out.disabled = b.disabled;
  }
  if (b.expires_at !== undefined) {
    if (b.expires_at === null || b.expires_at === "") {
      out.expires_at = null;
    } else {
      const date = typeof b.expires_at === "string" ? new Date(b.expires_at) : null;
      if (!date || Number.isNaN(date.getTime())) return { error: "expiry must be a date" };
      if (date <= now) return { error: "expiry must be in the future" };
      out.expires_at = date;
    }
  }
  return { value: out };
}

export type UserTypeInput = {
  name?: string;
  description?: string;
  permissions?: Permission[];
  all_cameras?: boolean;
  camera_ids?: string[];
};

export function parseUserTypeInput(body: unknown, creating: boolean): Result<UserTypeInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: UserTypeInput = {};

  if (creating || b.name !== undefined) {
    if (typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > 50) {
      return { error: "name is required (at most 50 characters)" };
    }
    out.name = b.name.trim();
  }
  if (b.description !== undefined) {
    if (typeof b.description !== "string" || b.description.length > 200) {
      return { error: "description must be at most 200 characters" };
    }
    out.description = b.description.trim();
  }
  if (creating || b.permissions !== undefined) {
    if (!Array.isArray(b.permissions) || !b.permissions.every(isPermission)) {
      return { error: "permissions must be a list of known rights" };
    }
    out.permissions = [...new Set(b.permissions)];
  }
  if (creating || b.all_cameras !== undefined) {
    if (typeof b.all_cameras !== "boolean") return { error: "all_cameras must be true or false" };
    out.all_cameras = b.all_cameras;
  }
  if (b.camera_ids !== undefined) {
    if (!Array.isArray(b.camera_ids) || !b.camera_ids.every(isUuid) || b.camera_ids.length > 500) {
      return { error: "camera_ids must be a list of camera ids" };
    }
    out.camera_ids = [...new Set(b.camera_ids)];
  }
  if (out.all_cameras === false && creating && !out.camera_ids?.length) {
    return { error: "choose at least one camera, or allow all cameras" };
  }
  return { value: out };
}
