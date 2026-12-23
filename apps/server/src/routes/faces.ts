import { Router } from "express";
import { currentAiStatus } from "../ai-status.js";
import { audit } from "../audit.js";
import { cameraScope, canSeeCamera } from "../auth/access.js";
import { pool } from "../db.js";
import { isUuid } from "../validation.js";
import { loadPreferences } from "../notifications/preferences.js";
import {
  createFaceSheet, deleteFaceSheet, faceSheetPdf, findFaceSheet, isImageName, listFaceSheets, parseFaceRequest,
  readFaceImage, setKept, tooManyWaiting, waitingFor,
} from "../memory/faces.js";

// Face images from recordings ("faces.build"). Every build, view, download, keep and delete is
// written to the audit log.
export const faceSheetsRouter = Router();

/** Why face images can't be built on this computer right now, or null if they can. */
function unavailable(): string | null {
  const current = currentAiStatus();
  if (!current) return "The AI engine isn't running.";
  const feature = current.status.features.find((f) => f.key === "face_builder");
  if (!feature) return "This version of the AI engine can't build face images; update SentinelCore.";
  return feature.status === "on" || feature.status === "limited" ? null : feature.reason;
}

faceSheetsRouter.post("/", async (req, res) => {
  const request = parseFaceRequest(req.body);
  if (typeof request === "string") {
    res.status(400).json({ error: request });
    return;
  }
  if (!canSeeCamera(req.user!, request.camera_id)) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const { rows } = await pool.query("SELECT name FROM cameras WHERE id = $1", [request.camera_id]);
  if (!rows[0]) {
    res.status(404).json({ error: "camera not found" });
    return;
  }
  const reason = unavailable();
  if (reason) {
    res.status(409).json({ error: reason });
    return;
  }
  if (tooManyWaiting(await waitingFor(req.user!.id))) {
    res.status(429).json({ error: "You already have 3 face images being built. Wait for one to finish." });
    return;
  }
  const id = await createFaceSheet(request, req.user!.id);
  await audit(req.user, "face_sheet.requested", { type: "face_sheet", id, label: rows[0].name },
              { at: request.at.toISOString(), event_id: request.event_id });
  res.status(201).json(await findFaceSheet(id, null));
});

faceSheetsRouter.get("/", async (req, res) => {
  const eventId = isUuid(req.query.event) ? (req.query.event as string) : null;
  res.json({ sheets: await listFaceSheets(cameraScope(req.user!), eventId), unavailable: unavailable() });
});

async function sheetFor(req: import("express").Request) {
  return isUuid(req.params.id) ? findFaceSheet(req.params.id, cameraScope(req.user!)) : null;
}

/** Progress only, for the page to poll while the engine works (not written to the audit log). */
faceSheetsRouter.get("/:id/progress", async (req, res) => {
  const sheet = await sheetFor(req);
  if (!sheet) {
    res.status(404).json({ error: "face image not found" });
    return;
  }
  const { id, status, stage, progress_done, progress_total, waiting_before } = sheet;
  res.json({ id, status, stage, progress_done, progress_total, waiting_before });
});

faceSheetsRouter.get("/:id", async (req, res) => {
  const sheet = await sheetFor(req);
  if (!sheet) {
    res.status(404).json({ error: "face image not found" });
    return;
  }
  if (sheet.status === "done" || sheet.status === "failed") {
    await audit(req.user, "face_sheet.viewed", { type: "face_sheet", id: sheet.id, label: sheet.camera_name });
  }
  res.json(sheet);
});

faceSheetsRouter.get("/:id/images/:name", async (req, res) => {
  const sheet = await sheetFor(req);
  const image = sheet && isImageName(req.params.name) ? await readFaceImage(sheet.id, req.params.name) : null;
  if (!sheet || !image) {
    res.status(404).json({ error: "picture not found" });
    return;
  }
  if (req.query.download !== undefined) {
    await audit(req.user, "face_sheet.downloaded", { type: "face_sheet", id: sheet.id, label: sheet.camera_name },
                { file: `${req.params.name}.jpg` });
    res.setHeader("content-disposition", `attachment; filename="face-${sheet.id.slice(0, 8)}-${req.params.name}.jpg"`);
  }
  res.setHeader("content-type", "image/jpeg");
  res.setHeader("cache-control", "private, no-store");
  res.end(image);
});

faceSheetsRouter.get("/:id/pdf", async (req, res) => {
  const sheet = await sheetFor(req);
  if (!sheet || (sheet.status !== "done" && sheet.status !== "failed")) {
    res.status(404).json({ error: "face image not found" });
    return;
  }
  const { timezone } = await loadPreferences(req.user!.id);
  const pdf = await faceSheetPdf(sheet, timezone);
  await audit(req.user, "face_sheet.downloaded", { type: "face_sheet", id: sheet.id, label: sheet.camera_name }, { file: "pdf" });
  res.setHeader("content-type", "application/pdf");
  res.setHeader("content-disposition", `attachment; filename="face-sheet-${sheet.id.slice(0, 8)}.pdf"`);
  res.setHeader("cache-control", "private, no-store");
  res.end(pdf);
});

/** Keep past the retention period (for an incident), or let it be deleted with the rest: Administrators only. */
faceSheetsRouter.patch("/:id", async (req, res) => {
  const sheet = await sheetFor(req);
  if (!sheet) {
    res.status(404).json({ error: "face image not found" });
    return;
  }
  if (!req.user!.is_administrator) {
    res.status(403).json({ error: "only Administrators can keep face images" });
    return;
  }
  if (typeof req.body?.kept !== "boolean") {
    res.status(400).json({ error: "kept must be true or false" });
    return;
  }
  await setKept(sheet.id, req.body.kept);
  await audit(req.user, req.body.kept ? "face_sheet.kept" : "face_sheet.unkept", { type: "face_sheet", id: sheet.id, label: sheet.camera_name });
  res.json(await findFaceSheet(sheet.id, null));
});

faceSheetsRouter.delete("/:id", async (req, res) => {
  const sheet = await sheetFor(req);
  if (!sheet) {
    res.status(404).json({ error: "face image not found" });
    return;
  }
  if (!req.user!.is_administrator && sheet.created_by !== req.user!.id) {
    res.status(403).json({ error: "only the person who built it or an Administrator can delete it" });
    return;
  }
  await deleteFaceSheet(sheet.id);
  await audit(req.user, "face_sheet.deleted", { type: "face_sheet", id: sheet.id, label: sheet.camera_name });
  res.status(204).end();
});
