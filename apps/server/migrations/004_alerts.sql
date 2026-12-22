-- Alerts: system-wide channel settings, each user's alert preferences, their devices for
-- phone notifications, and a delivery log.

-- One row. Secrets here are never sent to browsers (the API reports only whether they are set).
CREATE TABLE notification_settings (
  id                     boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- Address of the portal for links in alerts, e.g. https://tower.example.ts.net
  portal_url             text,
  telegram_bot_token     text,
  telegram_bot_username  text,
  telegram_update_offset bigint NOT NULL DEFAULT 0,
  smtp_host              text,
  smtp_port              integer,
  smtp_secure            boolean NOT NULL DEFAULT false,
  smtp_user              text,
  smtp_password          text,
  smtp_from              text,
  ntfy_server            text NOT NULL DEFAULT 'https://ntfy.sh',
  ntfy_token             text,
  -- Web Push keys, generated on first start.
  vapid_public_key       text,
  vapid_private_key      text,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
INSERT INTO notification_settings (id) VALUES (true);

CREATE TABLE alert_preferences (
  user_id               uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled               boolean NOT NULL DEFAULT false,
  paused_until          timestamptz,
  -- What to be told about.
  on_person             boolean NOT NULL DEFAULT true,
  on_motion             boolean NOT NULL DEFAULT false,
  on_camera_offline     boolean NOT NULL DEFAULT true,
  -- Which cameras (always limited to the cameras the user's type can see).
  all_cameras           boolean NOT NULL DEFAULT true,
  camera_ids            uuid[] NOT NULL DEFAULT '{}',
  -- When: a daily window in the user's time zone; the window may cross midnight.
  schedule_enabled      boolean NOT NULL DEFAULT false,
  schedule_start        time NOT NULL DEFAULT '22:00',
  schedule_end          time NOT NULL DEFAULT '06:00',
  -- 0 = Sunday ... 6 = Saturday; the day the window starts.
  schedule_days         smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
  timezone              text NOT NULL DEFAULT 'UTC',
  -- At most one alert per camera and kind in this many minutes.
  cooldown_minutes      integer NOT NULL DEFAULT 2 CHECK (cooldown_minutes BETWEEN 0 AND 1440),
  -- How.
  push_enabled          boolean NOT NULL DEFAULT true,
  telegram_enabled      boolean NOT NULL DEFAULT false,
  telegram_chat_id      text,
  telegram_link_code    text UNIQUE,
  telegram_link_expires timestamptz,
  ntfy_enabled          boolean NOT NULL DEFAULT false,
  ntfy_topic            text,
  email_enabled         boolean NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- A browser or phone that receives Web Push notifications.
CREATE TABLE push_subscriptions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint     text NOT NULL UNIQUE,
  p256dh       text NOT NULL,
  auth         text NOT NULL,
  device_label text NOT NULL DEFAULT 'Browser',
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

CREATE TABLE notification_log (
  id       bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  user_id  uuid REFERENCES users(id) ON DELETE CASCADE,
  event_id uuid REFERENCES events(id) ON DELETE SET NULL,
  channel  text NOT NULL,       -- push | telegram | ntfy | email
  ok       boolean NOT NULL,
  error    text
);
CREATE INDEX notification_log_user ON notification_log (user_id, at DESC);
