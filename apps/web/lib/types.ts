export type Permission =
  | "live.view" | "events.view" | "map.view" | "recordings.view"
  | "cameras.manage" | "cameras.calibrate" | "map.manage" | "audit.view";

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
};

export type SentinelEvent = {
  id: string;
  camera_id: string | null;
  camera_name?: string | null;
  type: string;
  label: string | null;
  confidence: number | null;
  occurred_at: string;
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
