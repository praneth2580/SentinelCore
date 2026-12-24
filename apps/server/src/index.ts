import { createServer } from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { bootstrapAdmin } from "./auth/bootstrap.js";
import { PERMISSIONS } from "./auth/access.js";
import { requireAdministrator, requireAuth, requireJsonForWrites, requirePermission } from "./auth/middleware.js";
import { deleteExpiredSessions } from "./auth/sessions.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import { startCameraSync } from "./mediamtx/sync.js";
import { migrate } from "./migrate.js";
import { initRealtime, markConnectedOnSite, refreshConnectedUsers } from "./realtime.js";
import { deleteOldAuditEntries } from "./audit.js";
import { deleteOldEventSnapshots } from "./event-snapshots.js";
import { clientAddress } from "./discovery/scan.js";
import { deleteOldNotificationLog, escalateDue, sendSummaries } from "./notifications/dispatch.js";
import { isSiteAddress, markOnSiteNetwork } from "./notifications/presence.js";
import { ensureVapidKeys } from "./notifications/settings.js";
import { restartTelegramListener, stopTelegramListener } from "./notifications/telegram-link.js";
import { alertsRouter } from "./routes/alerts.js";
import { notificationSettingsRouter } from "./routes/notification-settings.js";
import { auditRouter } from "./routes/audit.js";
import { authRouter } from "./routes/auth.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { camerasRouter } from "./routes/cameras.js";
import { eventSnapshotByToken, eventsRouter } from "./routes/events.js";
import { healthRouter } from "./routes/health.js";
import { currentAiStatus, publicAiStatus } from "./ai-status.js";
import { discoveryRouter } from "./routes/discovery.js";
import { internalRouter } from "./routes/internal.js";
import { faceSheetsRouter } from "./routes/faces.js";
import { describerRouter, memorySettingsRouter, sightingsRouter } from "./routes/people.js";
import { deleteOldFaceSheets } from "./memory/faces.js";
import { getMemorySettings } from "./memory/settings.js";
import { deleteOldSightings } from "./memory/sightings.js";
import { deleteOldUsage } from "./memory/describer.js";
import { mapRouter } from "./routes/map.js";
import { mediamtxAuthRouter } from "./routes/mediamtx-auth.js";
import { systemRouter, uploadUpdateChunk } from "./routes/system.js";
import { userTypesRouter } from "./routes/user-types.js";
import { usersRouter } from "./routes/users.js";

const app = express();
app.disable("x-powered-by");
// The AI engine sends a picture with each event.
app.use("/internal", express.json({ limit: "8mb" }));
app.use(express.json({ limit: "1mb" }));

// Not exposed to browsers: health checks, MediaMTX's auth hook, the AI engine.
app.use(healthRouter);
app.use(mediamtxAuthRouter);
app.use("/internal", internalRouter);

// Browser API, reached through the web app at the same origin.
const api = express.Router();
// Pieces of offline update files aren't JSON; this route checks its own header instead (see system.ts).
api.put("/system/update/upload/:id", requireAuth, requireAdministrator, uploadUpdateChunk);
api.use(requireJsonForWrites);
api.use("/auth", authRouter);
// Pictures linked from phone notifications carry their own signed token.
api.get("/events/:id/snapshot", eventSnapshotByToken);
api.use(requireAuth);
// Someone using the portal from the site's own network is nearby, for alerts.
api.use((req, _res, next) => {
  if (isSiteAddress(clientAddress(req.headers["x-forwarded-for"] as string | undefined, req.socket.remoteAddress))) {
    void markOnSiteNetwork(req.user!.id).catch(console.error);
  }
  next();
});
api.get("/permissions", (_req, res) => {
  res.json(PERMISSIONS);
});
// Which AI features this computer can run. Administrators also see the hardware.
api.get("/ai/status", (req, res) => {
  if (!req.user!.is_administrator) {
    res.json(publicAiStatus());
    return;
  }
  const current = currentAiStatus();
  res.json({ running: current !== null, ...(current ? { ...current.status, reported_at: current.reported_at } : { features: [] }) });
});
api.use("/dashboard", dashboardRouter);
api.use("/cameras/discover", requirePermission("cameras.manage"), discoveryRouter);
api.use("/cameras", camerasRouter);
api.use("/events", requirePermission("events.view"), eventsRouter);
api.use("/map", mapRouter);
api.use("/users", requireAdministrator, usersRouter);
api.use("/user-types", requireAdministrator, userTypesRouter);
api.use("/audit", requirePermission("audit.view"), auditRouter);
api.use("/alerts", alertsRouter);
api.use("/sightings", requirePermission("people.search"), sightingsRouter);
api.use("/memory-settings", requirePermission("people.search", "faces.build"), memorySettingsRouter);
api.use("/describer", describerRouter);
api.use("/face-sheets", requirePermission("faces.build"), faceSheetsRouter);
api.use("/notification-settings", requireAdministrator, notificationSettingsRouter);
api.use("/system", requireAdministrator, systemRouter);
api.use((_req, res) => {
  res.status(404).json({ error: "not found" });
});
app.use("/api", api);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: "internal server error" });
});

const httpServer = createServer(app);
initRealtime(httpServer);

await migrate();
await bootstrapAdmin();
await ensureVapidKeys();
void restartTelegramListener().catch(console.error);

httpServer.listen(config.port, () => {
  console.log(`SentinelCore server listening on :${config.port}`);
});
startCameraSync();
setInterval(() => void deleteExpiredSessions().catch(console.error), 60 * 60 * 1000).unref();
// Picks up accounts that expired while connected.
setInterval(() => void refreshConnectedUsers().catch(console.error), 60 * 1000).unref();
// Alerts: tell everyone when nobody took one on in time; morning summaries as waking hours start.
setInterval(() => void escalateDue().catch(console.error), 10 * 1000).unref();
setInterval(() => void sendSummaries().catch(console.error), 60 * 1000).unref();
// The portal left open on the site's network keeps its user counted as nearby.
setInterval(() => void markConnectedOnSite().catch(console.error), 5 * 60 * 1000).unref();
function dailyCleanup(): void {
  void deleteOldAuditEntries(config.auditRetentionDays).catch(console.error);
  void deleteOldEventSnapshots(config.snapshotRetentionDays).catch(console.error);
  void deleteOldNotificationLog().catch(console.error);
  void deleteOldUsage().catch(console.error);
  // Sightings and face images go after the Administrator's retention period.
  void getMemorySettings().then(async ({ retention_days }) => {
    await deleteOldSightings(retention_days);
    await deleteOldFaceSheets(retention_days);
  }).catch(console.error);
}
dailyCleanup();
setInterval(dailyCleanup, 24 * 60 * 60 * 1000).unref();

async function shutdown(): Promise<void> {
  stopTelegramListener();
  httpServer.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
