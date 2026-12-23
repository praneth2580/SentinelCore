import path from "node:path";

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
  // The installer passes the password base64-encoded, so any character survives the .env file.
  adminPassword: process.env.ADMIN_PASSWORD_B64
    ? Buffer.from(process.env.ADMIN_PASSWORD_B64, "base64").toString("utf8")
    : (process.env.ADMIN_PASSWORD ?? ""),

  mediamtxApiUrl: (process.env.MEDIAMTX_API_URL ?? "http://localhost:9997").replace(/\/$/, ""),
  mediamtxPlaybackUrl: (process.env.MEDIAMTX_PLAYBACK_URL ?? "http://localhost:9996").replace(/\/$/, ""),
  recordingRetentionDays: Number(process.env.RECORDING_RETENTION_DAYS ?? 7),
  auditRetentionDays: Number(process.env.AUDIT_RETENTION_DAYS ?? 365),

  // Event snapshots (the picture saved with each detection).
  snapshotDir: path.resolve(process.env.SNAPSHOT_DIR ?? "data/snapshots"),
  snapshotRetentionDays: Number(process.env.SNAPSHOT_RETENTION_DAYS ?? 30),

  // This release, set in the image by the release bundler ("dev" for builds from source).
  version: process.env.SENTINELCORE_VERSION || "dev",
  // The updater, present when SentinelCore was set up with the installer.
  updaterUrl: (process.env.UPDATER_URL ?? "").replace(/\/$/, ""),
  updaterToken: process.env.UPDATER_TOKEN ?? "",

  // MediaMTX's recordings folder, read-only, for disk usage on the dashboard. Optional.
  recordingsDir: process.env.RECORDINGS_DIR ? path.resolve(process.env.RECORDINGS_DIR) : null,

  // This computer's addresses on its networks (the installer records them), so camera search
  // knows which home network to look in. Comma-separated; optional.
  hostAddresses: (process.env.HOST_ADDRESSES ?? "").split(",").map((a) => a.trim()).filter(Boolean),
};

// Username MediaMTX sees for internal clients (AI engine, backend), with internalApiToken as password.
export const INTERNAL_USER = "sentinel-internal";
