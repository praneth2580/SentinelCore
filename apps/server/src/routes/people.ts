import { Router } from "express";
import { audit } from "../audit.js";
import { cameraScope } from "../auth/access.js";
import { requireAdministrator } from "../auth/middleware.js";
import { isUuid } from "../validation.js";
import { readStored } from "../memory/files.js";
import { getMemorySettings, parseMemorySettings, updateMemorySettings } from "../memory/settings.js";
import { findSighting, parseFilters, searchSightings, similarSightings } from "../memory/sightings.js";
import { BOTTOM_TYPES, COLOURS, HEADWEAR, ITEMS, TOP_TYPES } from "../memory/describe.js";
import { auditableChanges, checkService, engineDescriberSettings, getDescriberSettings, parseDescriberSettings,
         pullState, startPull, updateDescriberSettings } from "../memory/describer.js";
import { currentAiStatus } from "../ai-status.js";

// Searching what people wore and carried ("people.search"). Every search and every look at
// one person's other sightings is written to the audit log.
export const sightingsRouter = Router();

sightingsRouter.get("/", async (req, res) => {
  const filters = parseFilters(req.query as Record<string, unknown>);
  if (typeof filters === "string") {
    res.status(400).json({ error: filters });
    return;
  }
  const settings = await getMemorySettings();
  const sightings = await searchSightings(filters, cameraScope(req.user!));
  await audit(req.user, "sightings.searched", undefined, {
    from: filters.from.toISOString(), to: filters.to.toISOString(), camera_id: filters.camera_id, top: filters.top,
    bottom: filters.bottom, item: filters.item, height_cm: filters.height_cm, top_type: filters.top_type,
    bottom_type: filters.bottom_type, headwear: filters.headwear, results: sightings.length,
  });
  res.json({ sightings, settings, colours: COLOURS, items: ITEMS, top_types: TOP_TYPES, bottom_types: BOTTOM_TYPES,
             headwear: [...HEADWEAR, "face covered"] });
});

sightingsRouter.get("/:id/similar", async (req, res) => {
  if (!isUuid(req.params.id)) {
    res.status(404).json({ error: "sighting not found" });
    return;
  }
  const result = await similarSightings(req.params.id, cameraScope(req.user!));
  if (!result) {
    res.status(404).json({ error: "sighting not found" });
    return;
  }
  await audit(req.user, "sightings.similar_viewed", { type: "sighting", id: req.params.id, label: result.sighting.camera_name as string },
              { results: result.similar.length });
  res.json(result);
});

sightingsRouter.get("/:id/photo", async (req, res) => {
  const sighting = isUuid(req.params.id) ? await findSighting(req.params.id, cameraScope(req.user!)) : null;
  const photo = sighting?.photo_path ? await readStored(sighting.photo_path) : null;
  if (!photo) {
    res.status(404).json({ error: "no picture" });
    return;
  }
  res.setHeader("content-type", "image/jpeg");
  res.setHeader("cache-control", "private, max-age=3600");
  res.end(photo);
});

// The Administrator's switches: appearance memory on or off, and how long it is kept.
export const memorySettingsRouter = Router();

memorySettingsRouter.get("/", async (_req, res) => {
  res.json(await getMemorySettings());
});

memorySettingsRouter.put("/", requireAdministrator, async (req, res) => {
  const changes = parseMemorySettings(req.body);
  if (typeof changes === "string") {
    res.status(400).json({ error: changes });
    return;
  }
  const settings = await updateMemorySettings(changes);
  await audit(req.user, "memory_settings.updated", undefined, changes);
  res.json(settings);
});

// The AI model that describes clothes (Administrator only). The API key is write-only: the page
// is told whether one is set and its last 4 characters, never the key.
export const describerRouter = Router();
describerRouter.use(requireAdministrator);

async function describerView() {
  return { ...(await getDescriberSettings()), engine: currentAiStatus()?.status.describer ?? null, pull: pullState() };
}

describerRouter.get("/", async (_req, res) => {
  res.json(await describerView());
});

describerRouter.put("/", async (req, res) => {
  const changes = parseDescriberSettings(req.body);
  if (typeof changes === "string") {
    res.status(400).json({ error: changes });
    return;
  }
  await updateDescriberSettings(changes);
  await audit(req.user, "describer_settings.updated", undefined, auditableChanges(changes));
  res.json(await describerView());
});

/** Whether the local service, or the external one with its key, answers. Costs no tokens. */
describerRouter.post("/check", async (req, res) => {
  const which = (req.body as { which?: string } | undefined)?.which;
  if (which !== "local" && which !== "external") {
    res.status(400).json({ error: "which must be local or external" });
    return;
  }
  const s = await engineDescriberSettings();
  const result = which === "local" ? await checkService(s.local_url, null)
    : s.external_key ? await checkService(s.external_url, s.external_key) : { ok: false as const, error: "No API key is set." };
  if (result.ok) {
    const model = which === "local" ? s.local_model : s.external_model;
    const found = result.models.some((m) => m === model || m === `${model}:latest`);
    res.json({ ok: true, model_found: found, models: result.models.slice(0, 50) });
  } else res.json(result);
});

/** Downloads the local model into the local AI service (Ollama). */
describerRouter.post("/pull", async (req, res) => {
  const s = await engineDescriberSettings();
  if (!s.local_model) {
    res.status(400).json({ error: "Choose a local model first." });
    return;
  }
  if (!startPull(s.local_url, s.local_model)) {
    res.status(409).json({ error: "A download is already running." });
    return;
  }
  await audit(req.user, "describer_model.downloaded", undefined, { model: s.local_model });
  res.status(202).json(await describerView());
});
