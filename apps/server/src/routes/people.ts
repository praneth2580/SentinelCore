import { Router } from "express";
import { audit } from "../audit.js";
import { cameraScope } from "../auth/access.js";
import { requireAdministrator } from "../auth/middleware.js";
import { isUuid } from "../validation.js";
import { readStored } from "../memory/files.js";
import { getMemorySettings, parseMemorySettings, updateMemorySettings } from "../memory/settings.js";
import { findSighting, parseFilters, searchSightings, similarSightings } from "../memory/sightings.js";
import { COLOURS, ITEMS } from "../memory/describe.js";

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
    bottom: filters.bottom, item: filters.item, height_cm: filters.height_cm, results: sightings.length,
  });
  res.json({ sightings, settings, colours: COLOURS, items: ITEMS });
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
