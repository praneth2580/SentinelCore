-- User types (named sets of rights and camera access), richer accounts, and an audit log.
-- Replaces the fixed users.role column.

CREATE TABLE user_types (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  description      text NOT NULL DEFAULT '',
  -- Right keys, e.g. 'live.view'. The list lives in apps/server/src/auth/access.ts.
  permissions      text[] NOT NULL DEFAULT '{}',
  -- false: only the cameras listed in user_type_cameras.
  all_cameras      boolean NOT NULL DEFAULT true,
  -- The built-in Administrator type: every right and every camera; can't be edited or deleted.
  is_administrator boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_types_name ON user_types (lower(name));
CREATE UNIQUE INDEX user_types_one_administrator ON user_types (is_administrator) WHERE is_administrator;

CREATE TABLE user_type_cameras (
  user_type_id uuid NOT NULL REFERENCES user_types(id) ON DELETE CASCADE,
  camera_id    uuid NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  PRIMARY KEY (user_type_id, camera_id)
);

INSERT INTO user_types (name, description, permissions, is_administrator) VALUES
  ('Administrator', 'Full access, including users, user types and the audit log.', '{}', true),
  ('Operator', 'Watches cameras and manages them.',
   ARRAY['live.view', 'events.view', 'map.view', 'recordings.view', 'cameras.manage', 'cameras.calibrate', 'map.manage'], false),
  ('Viewer', 'Watches live video, events, the map and recordings.',
   ARRAY['live.view', 'events.view', 'map.view', 'recordings.view'], false);

ALTER TABLE users
  ADD COLUMN user_type_id  uuid REFERENCES user_types(id) ON DELETE RESTRICT,
  ADD COLUMN full_name     text,
  ADD COLUMN email         text,
  ADD COLUMN phone         text,
  ADD COLUMN disabled      boolean NOT NULL DEFAULT false,
  ADD COLUMN expires_at    timestamptz,
  ADD COLUMN last_login_at timestamptz,
  ADD COLUMN updated_at    timestamptz NOT NULL DEFAULT now();

UPDATE users u SET user_type_id = t.id
  FROM user_types t
 WHERE (u.role = 'admin' AND t.is_administrator)
    OR (u.role = 'operator' AND t.name = 'Operator')
    OR (u.role = 'viewer' AND t.name = 'Viewer');

ALTER TABLE users ALTER COLUMN user_type_id SET NOT NULL;
ALTER TABLE users DROP COLUMN role;

CREATE TABLE audit_log (
  id           bigserial PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  -- Who did it. username is kept so entries stay readable after the user is deleted.
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  username     text,
  -- e.g. auth.login, user.updated, camera.deleted, recording.viewed
  action       text NOT NULL,
  target_type  text,
  target_id    text,
  target_label text,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_at ON audit_log (at DESC);
CREATE INDEX audit_log_user ON audit_log (user_id, at DESC);
CREATE INDEX audit_log_action ON audit_log (action, at DESC);
