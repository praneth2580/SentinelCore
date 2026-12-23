-- Who gets told, and when: waking hours, being nearby, telling nearby people first, and
-- "I'm on it".

-- Waking hours: a list of {days: [0-6, 0 = Sunday], start: "HH:MM", end: "HH:MM"}; a window
-- may cross midnight and belongs to the day it starts. An empty list means awake all day.
-- Outside waking hours, alerts are held and sent together when waking hours start; urgent ones
-- still go through unless the user holds those too.
ALTER TABLE alert_preferences
  ADD COLUMN waking_hours        jsonb   NOT NULL DEFAULT '[]',
  ADD COLUMN urgent_while_asleep boolean NOT NULL DEFAULT true,
  -- auto: nearby when the portal is open on the site's own network, or this user's shared
  -- location is near the site; on_duty: always nearby; away: never.
  ADD COLUMN presence            text    NOT NULL DEFAULT 'auto' CHECK (presence IN ('auto', 'on_duty', 'away')),
  ADD COLUMN share_location      boolean NOT NULL DEFAULT false,
  -- When each signal last said "nearby". Locations themselves are never stored.
  ADD COLUMN home_seen_at        timestamptz,
  ADD COLUMN near_site_at        timestamptz;

-- The old single daily window said when to send alerts at all; it becomes the waking hours.
UPDATE alert_preferences
   SET waking_hours = jsonb_build_array(jsonb_build_object(
         'days', to_jsonb(schedule_days::int[]),
         'start', to_char(schedule_start, 'HH24:MI'),
         'end', to_char(schedule_end, 'HH24:MI')))
 WHERE schedule_enabled;
ALTER TABLE alert_preferences
  DROP COLUMN schedule_enabled, DROP COLUMN schedule_start, DROP COLUMN schedule_end, DROP COLUMN schedule_days;

-- Urgent events (from rules such as "someone on the terrace at night") reach people even
-- while they sleep.
ALTER TABLE events ADD COLUMN importance text NOT NULL DEFAULT 'normal' CHECK (importance IN ('normal', 'urgent'));

ALTER TABLE notification_settings
  -- Nearby people are told first; everyone else this many minutes later if nobody says
  -- "I'm on it". 0 tells everyone at once.
  ADD COLUMN escalate_after_minutes integer NOT NULL DEFAULT 2 CHECK (escalate_after_minutes BETWEEN 0 AND 60),
  -- What counts as near the site (its location on the map).
  ADD COLUMN nearby_metres          integer NOT NULL DEFAULT 1000 CHECK (nearby_metres BETWEEN 100 AND 20000);

-- One row per event that alerted someone: who was told first, when everyone else is due, and
-- who took it on.
CREATE TABLE alert_routes (
  event_id        uuid PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  told            uuid[]      NOT NULL DEFAULT '{}',
  escalate_at     timestamptz,
  escalated_at    timestamptz,
  acknowledged_by uuid REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at timestamptz
);
CREATE INDEX alert_routes_due ON alert_routes (escalate_at) WHERE escalate_at IS NOT NULL;

-- Alerts held while someone is asleep.
CREATE TABLE held_alerts (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  held_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id)
);
