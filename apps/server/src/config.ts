function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function secret(name: string): string {
  const value = required(name);
  if (value.length < 32 || value === "change-me") {
    throw new Error(`${name} must be a random value of at least 32 characters (openssl rand -hex 32)`);
  }
  return value;
}

export const config = {
  port: Number(process.env.SERVER_PORT ?? 4000),
  databaseUrl: required("DATABASE_URL"),

  // Shared secret for the AI engine and MediaMTX. Also the key media tokens are derived from.
  internalApiToken: secret("INTERNAL_API_TOKEN"),

  // Set to true when the dashboard is served over HTTPS.
  cookieSecure: process.env.COOKIE_SECURE === "true",
  sessionDays: Number(process.env.SESSION_DAYS ?? 30),

  // Created on first start if there are no users yet.
  adminUsername: process.env.ADMIN_USERNAME || "admin",
  adminPassword: process.env.ADMIN_PASSWORD ?? "",

  mediamtxApiUrl: (process.env.MEDIAMTX_API_URL ?? "http://localhost:9997").replace(/\/$/, ""),
  mediamtxPlaybackUrl: (process.env.MEDIAMTX_PLAYBACK_URL ?? "http://localhost:9996").replace(/\/$/, ""),
  recordingRetentionDays: Number(process.env.RECORDING_RETENTION_DAYS ?? 7),
  auditRetentionDays: Number(process.env.AUDIT_RETENTION_DAYS ?? 365),
};

// Username MediaMTX sees for internal clients (AI engine, backend), with internalApiToken as password.
export const INTERNAL_USER = "sentinel-internal";
