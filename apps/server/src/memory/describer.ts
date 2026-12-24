import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { pool } from "../db.js";

// Settings for clothing descriptions by a vision AI model. See migrations/008_ai_descriptions.sql
// and services/ai/sentinel_ai/describer.py. The external service's API key is stored encrypted
// and only ever sent to the AI engine; browsers see whether one is set and its last 4 characters.

export type DescriberSettings = {
  local_enabled: boolean;
  local_url: string;
  local_model: string;
  external_enabled: boolean;
  external_url: string;
  external_model: string;
  external_daily_limit: number;
};

export type DescriberChanges = Partial<DescriberSettings> & { external_key?: string | null };

const FIELDS = "local_enabled, local_url, local_model, external_enabled, external_url, external_model, external_daily_limit";

// ---- the key, at rest ----

function cipherKey(): Buffer {
  return createHash("sha256").update(`sentinelcore-describer:${config.internalApiToken}`).digest();
}

export function sealKey(key: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cipherKey(), iv);
  const sealed = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), sealed.toString("base64")].join(":");
}

/** The key, or null if it can't be opened (the internal token changed: enter the key again). */
export function openKey(stored: string | null): string | null {
  if (!stored) return null;
  const [version, iv, tag, sealed] = stored.split(":");
  if (version !== "v1" || !iv || !tag || !sealed) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", cipherKey(), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(sealed, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ---- reading and changing ----

/** For the Administrator's page: everything but the key itself. */
export async function getDescriberSettings() {
  const { rows } = await pool.query(`SELECT ${FIELDS}, external_key FROM describer_settings`);
  const { external_key: stored, ...settings } = rows[0];
  const key = openKey(stored);
  return { ...settings as DescriberSettings, has_key: key !== null, key_hint: key ? key.slice(-4) : null,
           used_today: await usedToday() };
}

/** For the AI engine only: with the key, and the external service only when it's usable. */
export async function engineDescriberSettings() {
  const { rows } = await pool.query(`SELECT ${FIELDS}, external_key FROM describer_settings`);
  const { external_key: stored, external_daily_limit: _limit, ...settings } = rows[0];
  return { ...settings, external_key: openKey(stored) };
}

const URL_PATTERN = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/;
const MODEL_PATTERN = /^[\w.:/@+-]{1,100}$/;

/** The validated changes, or an error message. */
export function parseDescriberSettings(body: unknown): DescriberChanges | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: DescriberChanges = {};
  for (const flag of ["local_enabled", "external_enabled"] as const) {
    if (b[flag] === undefined) continue;
    if (typeof b[flag] !== "boolean") return `${flag} must be true or false`;
    out[flag] = b[flag] as boolean;
  }
  for (const field of ["local_url", "external_url"] as const) {
    if (b[field] === undefined) continue;
    const value = typeof b[field] === "string" ? (b[field] as string).trim().replace(/\/+$/, "") : "";
    if (!URL_PATTERN.test(value) || value.length > 300) return `${field} must be an http:// or https:// address`;
    out[field] = value;
  }
  for (const field of ["local_model", "external_model"] as const) {
    if (b[field] === undefined) continue;
    const value = typeof b[field] === "string" ? (b[field] as string).trim() : "";
    if (value !== "" && !MODEL_PATTERN.test(value)) return `${field} must be a model name, such as qwen3-vl:2b-instruct`;
    out[field] = value;
  }
  if (b.external_daily_limit !== undefined) {
    const n = b.external_daily_limit;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 5000) return "external_daily_limit must be 1 to 5000";
    out.external_daily_limit = n as number;
  }
  if (b.external_key !== undefined) {
    if (b.external_key === null || b.external_key === "") out.external_key = null;
    else if (typeof b.external_key !== "string" || b.external_key.length > 500 || /\s/.test(b.external_key)) {
      return "external_key must be the API key, without spaces";
    } else out.external_key = b.external_key;
  }
  return out;
}

export async function updateDescriberSettings(changes: DescriberChanges) {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [field, value] of Object.entries(changes)) {
    values.push(field === "external_key" && value ? sealKey(value as string) : value);
    sets.push(`${field} = $${values.length}`);
  }
  if (sets.length) await pool.query(`UPDATE describer_settings SET ${sets.join(", ")}, updated_at = now()`, values);
  return getDescriberSettings();
}

/** What an audit entry may say about a change: never the key. */
export function auditableChanges(changes: DescriberChanges): Record<string, unknown> {
  const { external_key, ...rest } = changes;
  return external_key === undefined ? rest : { ...rest, external_key: external_key ? "set" : "removed" };
}

// ---- the daily limit ----

export async function usedToday(): Promise<number> {
  const { rows } = await pool.query("SELECT external_calls FROM describer_usage WHERE day = current_date");
  return rows[0]?.external_calls ?? 0;
}

/** Counts one use of the external service; false once today's limit is reached or it's off. */
export async function useExternal(): Promise<boolean> {
  const { rows } = await pool.query(
    `WITH s AS (SELECT external_daily_limit AS lim FROM describer_settings
                 WHERE external_enabled AND external_key IS NOT NULL)
     INSERT INTO describer_usage (day, external_calls)
     SELECT current_date, 1 FROM s
     ON CONFLICT (day) DO UPDATE SET external_calls = describer_usage.external_calls + 1
       WHERE describer_usage.external_calls < (SELECT lim FROM s)
     RETURNING external_calls`,
  );
  return rows.length > 0;
}

export async function deleteOldUsage(): Promise<void> {
  await pool.query("DELETE FROM describer_usage WHERE day < current_date - 400");
}

// ---- the local model: downloading it, and checking a service ----

type PullState = { model: string; status: string; completed: number; total: number; error: string | null; done: boolean };
let pull: PullState | null = null;

export function pullState(): PullState | null {
  return pull;
}

/** Ollama's own API lives beside its OpenAI-style one: http://ollama:11434/v1 -> http://ollama:11434. */
export function nativeBase(localUrl: string): string {
  return localUrl.replace(/\/v1\/?$/, "");
}

/** Starts downloading the local model in the background; progress is in pullState(). */
export function startPull(localUrl: string, model: string, fetcher: typeof fetch = fetch): boolean {
  if (pull && !pull.done) return false;
  pull = { model, status: "starting", completed: 0, total: 0, error: null, done: false };
  const state = pull;
  void (async () => {
    try {
      const response = await fetcher(`${nativeBase(localUrl)}/api/pull`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, stream: true }), signal: AbortSignal.timeout(6 * 3600_000),
      });
      if (!response.ok || !response.body) throw new Error(`the local AI service answered ${response.status}`);
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          const message = JSON.parse(line) as { status?: string; completed?: number; total?: number; error?: string };
          if (message.error) throw new Error(message.error);
          state.status = message.status ?? state.status;
          if (message.total) { state.total = message.total; state.completed = message.completed ?? 0; }
        }
      }
      if (state.status !== "success") throw new Error("the download stopped before it finished");
    } catch (err) {
      state.error = (err as Error).message.slice(0, 300);
    } finally {
      state.done = true;
    }
  })();
  return true;
}

/** Asks a service which models it has, which costs nothing: whether the address and key work. */
export async function checkService(url: string, key: string | null, fetcher: typeof fetch = fetch):
    Promise<{ ok: true; models: string[] } | { ok: false; error: string }> {
  try {
    const response = await fetcher(`${url.replace(/\/+$/, "")}/models`, {
      headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401 || response.status === 403) return { ok: false, error: "The API key was refused." };
    if (!response.ok) return { ok: false, error: `The service answered ${response.status}.` };
    const body = await response.json() as { data?: { id?: string }[] };
    return { ok: true, models: (body.data ?? []).map((m) => m.id ?? "").filter(Boolean).slice(0, 500) };
  } catch {
    return { ok: false, error: "The service can't be reached at that address." };
  }
}
