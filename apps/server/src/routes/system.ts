import { Readable } from "node:stream";
import { Router, type Request, type Response } from "express";
import { audit } from "../audit.js";
import { config } from "../config.js";

// Version and updates, for Administrators. Updates are carried out by the updater container
// (installed copies only); this forwards to it over the stack's private network.

export const systemRouter = Router();

type UpdaterResult = { status: number; body: unknown };

async function updater(path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<UpdaterResult> {
  const res = await fetch(`${config.updaterUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${config.updaterToken}`, "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function notManaged(res: Response): boolean {
  if (config.updaterUrl && config.updaterToken) return false;
  res.json({ version: config.version, managed: false });
  return true;
}

function relay(res: Response, result: UpdaterResult): void {
  res.status(result.status).json(result.body);
}

function unreachable(res: Response, err: unknown): void {
  console.error("updater:", err);
  res.status(502).json({ error: "The updater isn't answering. It may be restarting; try again in a minute." });
}

systemRouter.get("/", async (_req, res) => {
  if (notManaged(res)) return;
  try {
    const result = await updater("/status");
    if (result.status !== 200) return relay(res, result);
    res.json({ ...(result.body as object), version: config.version, managed: true });
  } catch (err) {
    res.json({ version: config.version, managed: true, updater_error: "The updater isn't answering." });
    console.error("updater:", err);
  }
});

systemRouter.post("/update/check", async (_req, res) => {
  if (notManaged(res)) return;
  try {
    relay(res, await updater("/check", { method: "POST" }, 70_000));
  } catch (err) {
    unreachable(res, err);
  }
});

systemRouter.post("/update/apply", async (req, res) => {
  if (notManaged(res)) return;
  const version = typeof req.body?.version === "string" ? req.body.version : "";
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    res.status(400).json({ error: "version is required" });
    return;
  }
  try {
    const result = await updater("/apply", { method: "POST", body: JSON.stringify({ version }) });
    if (result.status === 202) {
      await audit(req.user!, "system.update_started", undefined, { from: config.version, to: version });
    }
    relay(res, result);
  } catch (err) {
    unreachable(res, err);
  }
});

systemRouter.put("/update/settings", async (req, res) => {
  if (notManaged(res)) return;
  if (typeof req.body?.auto_check !== "boolean") {
    res.status(400).json({ error: "auto_check must be true or false" });
    return;
  }
  try {
    const result = await updater("/settings", { method: "PUT", body: JSON.stringify({ auto_check: req.body.auto_check }) });
    if (result.status === 200) {
      await audit(req.user!, "system.update_settings", undefined, { auto_check: req.body.auto_check });
    }
    relay(res, result);
  } catch (err) {
    unreachable(res, err);
  }
});

// Offline update files arrive in pieces of a few MB: start (with the size), each piece at its
// offset, then done. The updater checks the whole file once it's complete.

systemRouter.post("/update/upload", async (req, res) => {
  if (notManaged(res)) return;
  const size = Number(req.body?.size);
  if (!Number.isSafeInteger(size) || size <= 0) {
    res.status(400).json({ error: "size is required" });
    return;
  }
  try {
    relay(res, await updater("/upload", { method: "POST", body: JSON.stringify({ size }) }));
  } catch (err) {
    unreachable(res, err);
  }
});

systemRouter.post("/update/upload/:id/done", async (req, res) => {
  if (notManaged(res)) return;
  if (!/^\d{1,25}$/.test(req.params.id)) {
    res.status(400).json({ error: "invalid upload" });
    return;
  }
  try {
    const result = await updater(`/upload/${req.params.id}/done`, { method: "POST" });
    if (result.status === 202) {
      await audit(req.user!, "system.update_uploaded", undefined, { bytes: (result.body as { received?: number }).received ?? null });
    }
    relay(res, result);
  } catch (err) {
    unreachable(res, err);
  }
});

/**
 * One piece of an offline update file, streamed through to the updater. Mounted before the
 * JSON-only rule (the body is binary); the custom header plays the same anti-CSRF role.
 */
export async function uploadUpdateChunk(req: Request, res: Response): Promise<void> {
  if (notManaged(res)) return;
  const id = String(req.params.id ?? "");
  const offset = String(req.query.offset ?? "");
  if (req.headers["x-sentinelcore-upload"] !== "1" || !/^\d{1,25}$/.test(id) || !/^\d{1,15}$/.test(offset)) {
    res.status(400).json({ error: "invalid upload request" });
    return;
  }
  const length = Number(req.headers["content-length"] ?? 0);
  try {
    const upstream = await fetch(`${config.updaterUrl}/upload/${id}?offset=${offset}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${config.updaterToken}`,
        "content-type": "application/octet-stream",
        ...(length ? { "content-length": String(length) } : {}),
      },
      body: Readable.toWeb(req) as ReadableStream,
      duplex: "half",
      signal: AbortSignal.timeout(5 * 60_000),
    } as RequestInit & { duplex: "half" });
    res.status(upstream.status).json(await upstream.json().catch(() => ({})));
  } catch (err) {
    unreachable(res, err);
  }
}
