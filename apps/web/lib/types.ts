export type Role = "viewer" | "operator" | "admin";

export type User = {
  id: string;
  username: string;
  role: Role;
  created_at?: string;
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
  media_token: string;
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
