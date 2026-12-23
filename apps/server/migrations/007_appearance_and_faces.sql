-- Appearance memory (what people wore and carried) and face images built from recordings.

-- The Administrator's switches for both. Sightings and face images are deleted after
-- retention_days unless a face image is kept on purpose.
CREATE TABLE memory_settings (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  appearance     boolean NOT NULL DEFAULT true,
  retention_days integer NOT NULL DEFAULT 14 CHECK (retention_days BETWEEN 1 AND 90),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO memory_settings DEFAULT VALUES;

-- One person followed by one camera, described only by what can be seen of their clothes,
-- what they carried and (on cameras placed on the map) how tall they are. There are no
-- columns for skin colour, age, gender or anything else about who someone is, on purpose.
CREATE TABLE sightings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  camera_id     uuid NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  track_id      text NOT NULL,
  first_seen    timestamptz NOT NULL,
  last_seen     timestamptz NOT NULL,
  top_colour    text,
  bottom_colour text,
  items         text[] NOT NULL DEFAULT '{}',
  height_min_cm smallint,
  height_max_cm smallint,
  build         text CHECK (build IN ('slim', 'medium', 'broad')),
  colourless    boolean NOT NULL DEFAULT false, -- a black-and-white (night) picture: no colours
  photo_path    text,
  -- The engine gives each person a new id when it restarts; first_seen tells reuses apart.
  UNIQUE (camera_id, track_id, first_seen)
);
CREATE INDEX sightings_first_seen ON sightings (first_seen DESC);
CREATE INDEX sightings_camera_seen ON sightings (camera_id, first_seen DESC);

-- A face image job and its result: the best real frames of one person's face in a recorded
-- clip, and one image merged from them.
CREATE TABLE face_sheets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  camera_id      uuid NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  event_id       uuid REFERENCES events(id) ON DELETE SET NULL,
  at             timestamptz NOT NULL,         -- the moment the box was drawn on
  box            real[] NOT NULL,              -- normalized x1, y1, x2, y2
  clip_start     timestamptz NOT NULL,
  clip_seconds   real NOT NULL,
  not_before     timestamptz NOT NULL,         -- the recording must exist before work starts
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  stage          text,
  progress_done  integer NOT NULL DEFAULT 0,
  progress_total integer NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  reason         text,
  frames         jsonb NOT NULL DEFAULT '[]',  -- [{name, at, quality, width_px, usable}]
  combined_count integer NOT NULL DEFAULT 0,
  stats          jsonb NOT NULL DEFAULT '{}',
  kept           boolean NOT NULL DEFAULT false -- kept past the retention period on purpose
);
CREATE INDEX face_sheets_created ON face_sheets (created_at DESC);
CREATE INDEX face_sheets_waiting ON face_sheets (created_at) WHERE status = 'queued';
