-- SentinelCore initial schema.
-- Applied by the backend's migration runner (src/migrate.ts) on startup.
-- Never edit a migration that has been applied; add a new numbered file instead.

CREATE EXTENSION IF NOT EXISTS vector;

-- Roles, lowest to highest: viewer (watch) < operator (+ manage cameras) < admin (+ manage users).
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'viewer'
                CHECK (role IN ('admin', 'operator', 'viewer')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Login sessions. Only a SHA-256 hash of the cookie value is stored.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE cameras (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  -- Camera RTSP URL, or "publisher" for a stream pushed into MediaMTX (e.g. by FFmpeg).
  -- May contain credentials, so it is never sent to clients unmasked.
  source_url  text NOT NULL,
  -- Path the stream is served under in MediaMTX, e.g. "front-door". Immutable.
  stream_path text NOT NULL UNIQUE,
  enabled     boolean NOT NULL DEFAULT true,
  -- Continuous recording, done by MediaMTX.
  record      boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'unknown'
              CHECK (status IN ('unknown', 'online', 'offline')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Enrolled people for face recognition.
CREATE TABLE persons (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 512 dimensions fits common ArcFace-style models; change it to match the model you pick.
CREATE TABLE face_embeddings (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id  uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  embedding  vector(512) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX face_embeddings_hnsw ON face_embeddings USING hnsw (embedding vector_cosine_ops);

CREATE TABLE events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  camera_id     uuid REFERENCES cameras(id) ON DELETE CASCADE,
  -- motion | person | vehicle | face | camera_offline | camera_online
  type          text NOT NULL,
  label         text,
  confidence    real,
  person_id     uuid REFERENCES persons(id) ON DELETE SET NULL,
  snapshot_path text,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_camera_time ON events (camera_id, occurred_at DESC);
CREATE INDEX events_time ON events (occurred_at DESC);

-- Recordings are not tracked here: MediaMTX writes them and its playback
-- server lists and serves them (see src/mediamtx/client.ts).
