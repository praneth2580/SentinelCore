export type Permission =
  | "live.view" | "events.view" | "map.view" | "recordings.view"
  | "cameras.manage" | "cameras.calibrate" | "map.manage" | "audit.view"
  | "people.search" | "faces.build";

export type PermissionInfo = { key: Permission; label: string; group: string };

/** The signed-in user (GET /api/auth/me). */
export type User = {
  id: string;
  username: string;
  full_name: string | null;
  email?: string | null;
  phone?: string | null;
  expires_at?: string | null;
  type_id: string;
  type_name: string;
  is_administrator: boolean;
  permissions: Permission[];
  camera_ids: string[] | null; // null = all cameras
};

/** A user as Administrators manage them (GET /api/users). */
export type ManagedUser = {
  id: string;
  username: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  disabled: boolean;
  expired: boolean;
  expires_at: string | null;
  last_login_at: string | null;
  created_at: string;
  user_type_id: string;
  user_type_name: string;
  is_administrator: boolean;
};

export type UserType = {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
  all_cameras: boolean;
  is_administrator: boolean;
  camera_ids: string[];
  user_count: number;
};

export type AuditEntry = {
  id: string;
  at: string;
  user_id: string | null;
  username: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  target_label: string | null;
  details: Record<string, unknown>;
};

export type CameraStatus = "unknown" | "online" | "offline";

export type Camera = {
  id: string;
  name: string;
  stream_path: string;
  enabled: boolean;
  record: boolean;
  status: CameraStatus;
  created_at: string;
  media_token?: string;     // only with the live.view right
  source_url_masked?: string; // operators and admins only
  analysis_source_url_masked?: string | null; // the smaller stream people are found in, if any
};

export type SentinelEvent = {
  id: string;
  camera_id: string | null;
  camera_name?: string | null;
  type: string;
  label: string | null;
  confidence: number | null;
  snapshot_path?: string | null;
  occurred_at: string;
  metadata?: Record<string, unknown>;
  importance?: "normal" | "urgent";
  // Someone was alerted about it, and who said "I'm on it".
  alerted?: boolean;
  acknowledged_by_name?: string | null;
  acknowledged_at?: string | null;
};

export type RecordingSpan = {
  start: string;
  duration: number; // seconds
};

export type MapSettings = {
  center_lat: number;
  center_lng: number;
  zoom: number;
  tile_url: string;
  tile_attribution: string;
};

export type Calibration = {
  camera_id?: string;
  image_points: [number, number][];
  map_points: [number, number][];
  camera_lat: number | null;
  camera_lng: number | null;
};

export type MapData = {
  settings: MapSettings | null;
  calibrations: (Calibration & { camera_id: string })[];
};

export type Track = {
  id: string;
  lat: number;
  lng: number;
  speed: number;          // metres per second
  heading: number | null; // degrees clockwise from north
  camera_ids: string[];
};

export type AlertChannel = "push" | "telegram" | "ntfy" | "email";

export type AlertPreferences = {
  enabled: boolean;
  paused_until: string | null;
  on_person: boolean;
  on_motion: boolean;
  on_camera_offline: boolean;
  all_cameras: boolean;
  camera_ids: string[];
  waking_hours: WakingWindow[]; // empty: awake all day
  urgent_while_asleep: boolean;
  presence: Presence;
  share_location: boolean;
  timezone: string;
  cooldown_minutes: number;
  push_enabled: boolean;
  telegram_enabled: boolean;
  telegram_connected: boolean;
  ntfy_enabled: boolean;
  ntfy_topic: string | null;
  email_enabled: boolean;
};

// Days name the day a window starts (0 = Sunday); a window may cross midnight.
export type WakingWindow = { days: number[]; start: string; end: string };
export type Presence = "auto" | "on_duty" | "away";

export type AlertsOverview = {
  preferences: AlertPreferences;
  // Right now, as alerts see it.
  status: {
    nearby: boolean;
    reason: "on_duty" | "away" | "home_network" | "location" | "unknown";
    awake: boolean;
    site_located: boolean;
    nearby_metres: number;
    escalate_after_minutes: number;
  };
  channels: {
    push: { available: boolean; public_key: string | null };
    telegram: { available: boolean; bot_username: string | null };
    ntfy: { available: boolean; server: string };
    email: { available: boolean; address: string | null };
  };
  portal_url_set: boolean;
  devices: { id: string; device_label: string; created_at: string; last_used_at: string | null }[];
  recent: { at: string; channel: AlertChannel; ok: boolean; error: string | null; event_type: string | null; camera_name: string | null }[];
};

export type NotificationSettings = {
  portal_url: string | null;
  telegram_configured: boolean;
  telegram_bot_username: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean;
  smtp_user: string | null;
  smtp_password_set: boolean;
  smtp_from: string | null;
  smtp_configured: boolean;
  ntfy_server: string;
  ntfy_token_set: boolean;
  escalate_after_minutes: number;
  nearby_metres: number;
};

export type DashboardRange = "24h" | "7d" | "30d";

export type DashboardCamera = {
  id: string;
  name: string;
  enabled: boolean;
  record: boolean;
  status: CameraStatus;
  people?: number;
  motion?: number;
  went_offline: number;
  last_activity_at?: string | null;
  last_offline_at: string | null;
  analysed_at: string | null;
  recorded_bytes?: number;
};

export type Dashboard = {
  range: DashboardRange;
  timezone: string;
  start: string;
  previous_start: string;
  cameras: DashboardCamera[];
  series?: { start: string; people: number; motion: number }[];
  totals?: { people: number; motion: number; went_offline: number; previous_people: number; previous_motion: number; previous_went_offline: number };
  recent_people?: SentinelEvent[];
  my_alerts?: { sent: number; failed: number };
  system?: {
    users: { active: number; disabled: number; expiring_soon: number; expired: number };
    sign_ins: { sign_ins: number; failed: number };
    alerts: { sent: number; failed: number };
    ai_seen_at: string | null;
    storage: { disk: { total: number; free: number } | null; recordings_bytes: number | null; snapshots_bytes: number; measured_at: string } | null;
  };
};

// ---- who each camera sees right now (boxes over live video) ----

export type LiveBox = { id: string; box: [number, number, number, number]; vx: number; vy: number };
// interval: seconds until the next update for this camera.
export type CameraView = { camera_id: string; people: number; tracked: boolean; aspect: number; boxes: LiveBox[]; interval?: number };

// ---- finding cameras on the network ----

export type FoundCamera = {
  host: string;
  name: string;
  kind: "onvif" | "ipwebcam" | "rtsp";
  onvif_port: number | null;
  rtsp_ports: number[];
  http_port: number | null;
  server: string | null;
  /** The name it was added under, if it's already one of the cameras. */
  added_as: string | null;
};
export type DiscoveryResult = { searched: string[]; cameras: FoundCamera[] };

// ---- what the AI engine's computer can do ----

export type AiFeatureStatus = "on" | "limited" | "off" | "setup";
export type AiFeature = { key: string; status: AiFeatureStatus; reason: string };
export type AiStatus = {
  running: boolean;
  features: AiFeature[];
  // Administrators only:
  hardware?: { cpus: number; memory_gb: number | null; accelerator: string | null; decoder?: string };
  decode_cores?: number;
  model?: string | null;
  seconds_per_check?: number | null;
  cameras?: number;
  interval?: number;
  reported_at?: string;
};

// ---- system and updates ----

export type UpdateStepState = "pending" | "running" | "done" | "failed" | "skipped";
export type UpdateJobState = "running" | "succeeded" | "failed" | "rolled_back" | "interrupted";

export type UpdateJob = {
  id: string;
  kind: "install" | "update";
  from?: string;
  to: string;
  source?: "online" | "file";
  state: UpdateJobState;
  steps: { id: string; label: string; state: UpdateStepState }[];
  message: string;
  error?: string;
  log: string[];
  started_at: string;
  finished_at?: string;
};

export type SystemStatus = {
  version: string;
  managed: boolean;
  updater_error?: string;
  updater?: string;
  platform?: string;
  busy?: string;
  auto_check?: boolean;
  release_source?: string;
  last_check?: { at: string; ok: boolean; error?: string; latest?: string } | null;
  available?: { version: string; notes: string; released_at: string; source: "online" | "file" } | null;
  upload?: { state: "receiving" | "verifying" | "loading" | "ready" | "failed"; message: string; at: string } | null;
  job?: UpdateJob | null;
  history?: { id: string; from: string; to: string; state: UpdateJobState; source: string; error?: string; started_at: string; finished_at?: string }[];
  backups?: { name: string; size: number; at: string }[];
};

/** What one camera saw of one person: clothing colours, bags and (on mapped cameras) height. */
export type Sighting = {
  id: string;
  camera_id: string;
  camera_name: string;
  first_seen: string;
  last_seen: string;
  top: string | null;
  bottom: string | null;
  items: string[];
  height_min_cm: number | null;
  height_max_cm: number | null;
  build: string | null;
  colourless: boolean;
  has_photo: boolean;
  description: string;
  // From an AI model, when one described the sighting.
  top_type: string | null;
  top_pattern: string | null;
  bottom_type: string | null;
  headwear: string | null;
  face_covered: boolean | null;
  shoes: string | null;
  described_by: "local" | "external" | null;
};

export type MemorySettings = { appearance: boolean; retention_days: number };

export type SightingSearch = {
  sightings: Sighting[]; settings: MemorySettings; colours: string[]; items: string[];
  top_types: string[]; bottom_types: string[]; headwear: string[];
};

export type DescriberSettings = {
  local_enabled: boolean;
  local_url: string;
  local_model: string;
  external_enabled: boolean;
  external_url: string;
  external_model: string;
  external_daily_limit: number;
  has_key: boolean;
  key_hint: string | null;
  used_today: number;
  // What the AI engine reports: the local model's state and counts since it started.
  engine: { local: string; seconds: number | null; waiting: number; local_done: number; external_done: number;
            failed: number; dropped: number } | null;
  pull: { model: string; status: string; completed: number; total: number; error: string | null; done: boolean } | null;
};

export type FaceFrame = {
  name: string;
  at: string;
  quality: number;
  width_px: number;
  usable: boolean;
  image_width: number | null;
  image_height: number | null;
};

export type FaceSheetStatus = "queued" | "running" | "done" | "failed";

export type FaceSheet = {
  id: string;
  created_at: string;
  created_by: string | null;
  created_by_name: string | null;
  created_by_full_name: string | null;
  camera_id: string;
  camera_name: string;
  event_id: string | null;
  at: string;
  box: [number, number, number, number];
  clip_start: string;
  clip_seconds: number;
  status: FaceSheetStatus;
  stage: "clip" | "people" | "faces" | "combining" | null;
  progress_done: number;
  progress_total: number;
  reason: string | null;
  frames: FaceFrame[];
  combined_count: number;
  stats: Record<string, number>;
  kept: boolean;
  finished_at: string | null;
  waiting_before: number;
};
