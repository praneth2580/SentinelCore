import { config, INTERNAL_USER } from "../config.js";

// Talks to MediaMTX's control API (:9997) and playback server (:9996).
// API reference: https://github.com/bluenviron/mediamtx/blob/main/api/openapi.yaml

const AUTH_HEADER = "Basic " + Buffer.from(`${INTERNAL_USER}:${config.internalApiToken}`).toString("base64");

export class MediaMtxError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export type PathConfig = {
  source: string;
  sourceOnDemand: boolean;
  record: boolean;
  recordDeleteAfter: string;
  rtspTransport: "automatic" | "tcp";
};

export type CameraSource = { stream_path: string; source_url: string; record: boolean };

// MediaMTX path of a camera's smaller stream: "<stream_path>_sub". Stream paths are only lowercase
// letters, digits and dashes, so this can't clash with another camera's path.
export const ANALYSIS_SUFFIX = "_sub";

/** The smaller stream's path config: pulled for the AI engine only, never recorded. */
export function analysisPathConfig(camera: CameraSource & { analysis_source_url: string }): PathConfig {
  return { ...desiredPathConfig({ ...camera, source_url: camera.analysis_source_url }), record: false };
}

export function desiredPathConfig(camera: CameraSource): PathConfig {
  return {
    source: camera.source_url,
    // Keep the camera connected so status reflects reality and recording is continuous.
    sourceOnDemand: false,
    record: camera.record,
    recordDeleteAfter: `${config.recordingRetentionDays * 24}h`,
    // TCP for RTSP cameras: over Wi-Fi, UDP loses packets and the picture breaks up.
    rtspTransport: camera.source_url.startsWith("rtsp://") ? "tcp" : "automatic",
  };
}

/** A source address without its user name and password. */
export function withoutCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");
}

/**
 * Whether MediaMTX's copy of a path must be replaced. MediaMTX hides passwords when it reports its
 * settings ("rtsp://<hidden>@..."), so addresses are compared without them, and a password change
 * is caught by comparing with `lastApplied`: what this server last sent for the path, if anything
 * since it started.
 */
export function pathNeedsUpdate(current: PathConfig, desired: PathConfig, lastApplied?: string): boolean {
  if (withoutCredentials(current.source) !== withoutCredentials(desired.source)
      || current.record !== desired.record || current.sourceOnDemand !== desired.sourceOnDemand
      || current.rtspTransport !== desired.rtspTransport) return true;
  return lastApplied !== undefined && lastApplied !== JSON.stringify(desired);
}

async function request(baseUrl: string, path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { authorization: AUTH_HEADER, ...init.headers },
      signal: init.signal ?? AbortSignal.timeout(5000),
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new MediaMtxError(`MediaMTX unreachable at ${baseUrl}: ${(err as Error).message}`);
  }
  return response;
}

async function api(method: string, path: string, body?: unknown): Promise<Response> {
  const response = await request(config.mediamtxApiUrl, path, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    throw new MediaMtxError(`MediaMTX ${method} ${path} failed: ${response.status} ${await response.text()}`, response.status);
  }
  return response;
}

export async function listPathConfigs(): Promise<(PathConfig & { name: string })[]> {
  const response = await api("GET", "/v3/config/paths/list?itemsPerPage=1000");
  return ((await response.json()) as { items: (PathConfig & { name: string })[] }).items ?? [];
}

/** Runtime state: which paths currently have a live stream. */
export async function listActivePaths(): Promise<{ name: string; ready: boolean }[]> {
  const response = await api("GET", "/v3/paths/list?itemsPerPage=1000");
  return ((await response.json()) as { items: { name: string; ready: boolean }[] }).items ?? [];
}

export async function addPath(name: string, pathConfig: PathConfig): Promise<void> {
  await api("POST", `/v3/config/paths/add/${encodeURIComponent(name)}`, pathConfig);
}

export async function replacePath(name: string, pathConfig: PathConfig): Promise<void> {
  await api("POST", `/v3/config/paths/replace/${encodeURIComponent(name)}`, pathConfig);
}

export async function deletePath(name: string): Promise<void> {
  await api("DELETE", `/v3/config/paths/delete/${encodeURIComponent(name)}`);
}

export type RecordingSpan = { start: string; duration: number };

export async function listRecordings(streamPath: string, start: Date, end: Date): Promise<RecordingSpan[]> {
  const query = new URLSearchParams({ path: streamPath, start: start.toISOString(), end: end.toISOString() });
  const response = await request(config.mediamtxPlaybackUrl, `/list?${query}`);
  if (response.status === 404) return []; // No recordings for this path.
  if (response.status === 400) {
    // Before a camera's first recording, MediaMTX answers 400 "lstat /recordings/<path>: no such file or directory";
    // for a camera that is turned off (its path removed), "path '<path>' is not configured".
    const body = await response.text();
    if (/no such file or directory|is not configured/i.test(body)) return [];
    throw new MediaMtxError(`playback list failed: 400 ${body.slice(0, 200)}`, 400);
  }
  if (!response.ok) throw new MediaMtxError(`playback list failed: ${response.status}`, response.status);
  const items = (await response.json()) as { start: string; duration: number | string }[];
  return items
    .map((item) => ({ start: item.start, duration: Number(item.duration) }))
    .filter((span) => {
      const spanStart = new Date(span.start).getTime();
      return spanStart < end.getTime() && spanStart + span.duration * 1000 > start.getTime();
    });
}

/** Streams an MP4 of the recording from `start` for `durationSeconds`. */
export async function fetchPlayback(streamPath: string, start: Date, durationSeconds: number,
                                    signal: AbortSignal): Promise<Response> {
  const query = new URLSearchParams({
    path: streamPath,
    start: start.toISOString(),
    duration: String(durationSeconds),
    format: "mp4",
  });
  return request(config.mediamtxPlaybackUrl, `/get?${query}`, { signal });
}
