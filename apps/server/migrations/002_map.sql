-- Live movement map: site location, map tiles, and per-camera ground calibration.

-- A single row (id is always true).
CREATE TABLE map_settings (
  id               boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- Site location: where the map opens, and the reference point the AI engine
  -- measures positions from (a flat-ground approximation, fine for one site).
  center_lat       double precision NOT NULL,
  center_lng       double precision NOT NULL,
  zoom             real NOT NULL DEFAULT 19,
  -- Raster tile server. Point it at a self-hosted server to keep the map offline.
  tile_url         text NOT NULL DEFAULT 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tile_attribution text NOT NULL DEFAULT '© OpenStreetMap contributors',
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Matching points on a camera snapshot and on the map. From these the AI engine
-- computes a homography that maps where a person stands in the image to the map.
CREATE TABLE camera_calibrations (
  camera_id    uuid PRIMARY KEY REFERENCES cameras(id) ON DELETE CASCADE,
  -- [[u, v], ...]: u and v from 0 to 1, relative to the snapshot's width and height.
  image_points jsonb NOT NULL,
  -- [[lat, lng], ...]: same order and count as image_points (4 to 20 pairs).
  map_points   jsonb NOT NULL,
  -- Where the camera is mounted, only for drawing it on the map.
  camera_lat   double precision,
  camera_lng   double precision,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Track positions are deliberately not stored: the map is live only.
