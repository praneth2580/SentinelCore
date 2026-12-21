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
import { initRealtime, refreshConnectedUsers } from "./realtime.js";
import { deleteOldAuditEntries } from "./audit.js";
import { auditRouter } from "./routes/audit.js";
import { authRouter } from "./routes/auth.js";
import { camerasRouter } from "./routes/cameras.js";
import { eventsRouter } from "./routes/events.js";
import { healthRouter } from "./routes/health.js";
import { internalRouter } from "./routes/internal.js";
import { mapRouter } from "./routes/map.js";
import { mediamtxAuthRouter } from "./routes/mediamtx-auth.js";
import { userTypesRouter } from "./routes/user-types.js";
import { usersRouter } from "./routes/users.js";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

// Not exposed to browsers: health checks, MediaMTX's auth hook, the AI engine.
app.use(healthRouter);
app.use(mediamtxAuthRouter);
app.use("/internal", internalRouter);

// Browser API, reached through the web app at the same origin.
const api = express.Router();
api.use(requireJsonForWrites);
api.use("/auth", authRouter);
api.use(requireAuth);
api.get("/permissions", (_req, res) => {
  res.json(PERMISSIONS);
});
api.use("/cameras", camerasRouter);
api.use("/events", requirePermission("events.view"), eventsRouter);
api.use("/map", mapRouter);
api.use("/users", requireAdministrator, usersRouter);
api.use("/user-types", requireAdministrator, userTypesRouter);
api.use("/audit", requirePermission("audit.view"), auditRouter);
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

httpServer.listen(config.port, () => {
  console.log(`SentinelCore server listening on :${config.port}`);
});
startCameraSync();
setInterval(() => void deleteExpiredSessions().catch(console.error), 60 * 60 * 1000).unref();
// Picks up accounts that expired while connected.
setInterval(() => void refreshConnectedUsers().catch(console.error), 60 * 1000).unref();
setInterval(() => void deleteOldAuditEntries(config.auditRetentionDays).catch(console.error), 24 * 60 * 60 * 1000).unref();

async function shutdown(): Promise<void> {
  httpServer.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
