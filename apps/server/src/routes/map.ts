import { Router } from "express";
import { audit } from "../audit.js";
import { cameraScope } from "../auth/access.js";
import { requirePermission } from "../auth/middleware.js";
import { pool } from "../db.js";
import { isLat, isLng, validTileUrl } from "../geo-validation.js";

export const mapRouter = Router();

const SETTINGS_COLUMNS = "center_lat, center_lng, zoom, tile_url, tile_attribution";

/** Map settings plus every camera's calibration, for drawing cameras and their coverage. */
mapRouter.get("/", requirePermission("map.view", "cameras.calibrate"), async (req, res) => {
  const [{ rows: settings }, { rows: calibrations }] = await Promise.all([
    pool.query(`SELECT ${SETTINGS_COLUMNS} FROM map_settings`),
    pool.query(
      `SELECT k.camera_id, k.image_points, k.map_points, k.camera_lat, k.camera_lng
         FROM camera_calibrations k JOIN cameras c ON c.id = k.camera_id
        WHERE ($1::uuid[] IS NULL OR c.id = ANY($1))`,
      [cameraScope(req.user!)],
    ),
  ]);
  res.json({ settings: settings[0] ?? null, calibrations });
});

mapRouter.put("/", requirePermission("map.manage"), async (req, res) => {
  const { center_lat, center_lng, zoom, tile_url, tile_attribution } = req.body ?? {};
  if (!isLat(center_lat) || !isLng(center_lng)) {
    res.status(400).json({ error: "center_lat and center_lng must be valid coordinates" });
    return;
  }
  if (typeof zoom !== "number" || zoom < 1 || zoom > 22) {
    res.status(400).json({ error: "zoom must be between 1 and 22" });
    return;
  }
  if (tile_url !== undefined && !validTileUrl(tile_url)) {
    res.status(400).json({ error: "tile_url must be an http(s) URL containing {z}, {x} and {y}" });
    return;
  }
  if (tile_attribution !== undefined && typeof tile_attribution !== "string") {
    res.status(400).json({ error: "tile_attribution must be a string" });
    return;
  }
  const { rows } = await pool.query(
    `INSERT INTO map_settings (id, center_lat, center_lng, zoom, tile_url, tile_attribution)
     VALUES (true, $1, $2, $3,
             COALESCE($4, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
             COALESCE($5, '© OpenStreetMap contributors'))
     ON CONFLICT (id) DO UPDATE SET
       center_lat = EXCLUDED.center_lat,
       center_lng = EXCLUDED.center_lng,
       zoom = EXCLUDED.zoom,
       tile_url = COALESCE($4, map_settings.tile_url),
       tile_attribution = COALESCE($5, map_settings.tile_attribution),
       updated_at = now()
     RETURNING ${SETTINGS_COLUMNS}`,
    [center_lat, center_lng, zoom, tile_url ?? null, tile_attribution ?? null],
  );
  await audit(req.user, "map.settings_updated", { type: "map" }, { center_lat, center_lng, zoom });
  res.json(rows[0]);
});
