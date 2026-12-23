// Finds cameras on the home network and works out their video address, so adding one needs only
// a click and, if the camera has one, its username and password.
//
// The server runs in a container, where network-wide "who's there" broadcasts (ONVIF
// WS-Discovery) don't reach the home network. Instead it knocks on the usual camera ports of each
// address in the home network's range, which works through the container's network.
import { Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { OnvifError, onvifStreams, probeOnvif } from "./onvif.js";
import { rtspRequest, type Credentials } from "./rtsp.js";

const RTSP_PORTS = [554, 8554, 10554];
const HTTP_PORTS = [80, 8080, 8000, 2020, 8899];
const SCAN_PORTS = [...RTSP_PORTS, ...HTTP_PORTS];
const MAX_SUBNETS = 4;

export type FoundCamera = {
  host: string;
  /** What it is, as far as can be told: "Hikvision DS-2CD1023G0E-I", "Android phone (IP Webcam)", "Camera". */
  name: string;
  kind: "onvif" | "ipwebcam" | "rtsp";
  onvif_port: number | null;
  rtsp_ports: number[];
  http_port: number | null;
  /** RTSP server name the camera reports, a hint for which address to try first. */
  server: string | null;
};

// ---- which addresses to search ----

/** Private (home network) IPv4 address. Tailscale's 100.64/10 and link-local are left out. */
export function isPrivateIPv4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}

const prefixOf = (ip: string) => ip.split(".").slice(0, 3).join(".");

/** This container's own networks (Docker's), which never hold cameras. */
export function ownPrefixes(): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.add(prefixOf(a.address));
  }
  return out;
}

/**
 * The /24 ranges to search, most likely first: where this computer is (from the installer), where
 * the person using the portal is, and where existing cameras are. Capped at MAX_SUBNETS.
 */
export function subnetsToScan(sources: { hostAddresses: string[]; clientIp: string | null; cameraHosts: string[]; extra?: string[] },
                              exclude: Set<string> = ownPrefixes()): string[] {
  const ordered = [...(sources.extra ?? []), ...sources.hostAddresses, ...(sources.clientIp ? [sources.clientIp] : []), ...sources.cameraHosts];
  const out: string[] = [];
  for (const ip of ordered) {
    if (!isPrivateIPv4(ip)) continue;
    const prefix = prefixOf(ip);
    if (exclude.has(prefix) || out.includes(prefix)) continue;
    out.push(prefix);
  }
  return out.slice(0, MAX_SUBNETS);
}

/** The browser's address as forwarded by the web server, if it's an IPv4 one. */
export function clientAddress(forwardedFor: string | undefined, remote: string | undefined): string | null {
  const first = forwardedFor?.split(",")[0]?.trim() || remote || "";
  const ip = first.replace(/^::ffff:/, "");
  return /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : null;
}

// ---- knocking ----

export function isOpen(host: string, port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const done = (open: boolean) => { socket.destroy(); resolve(open); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, host, () => done(true));
  });
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

async function httpInfo(host: string, port: number): Promise<{ title: string; server: string } | null> {
  try {
    const res = await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(1500), redirect: "manual" });
    const body = (await res.text()).slice(0, 20_000);
    return { title: /<title>([^<]*)<\/title>/i.exec(body)?.[1]?.trim() ?? "", server: res.headers.get("server") ?? "" };
  } catch {
    return null;
  }
}

const BRANDS: [RegExp, string][] = [
  [/hikvision|hik/i, "Hikvision"], [/dahua|dh-|cp ?plus|imou|amcrest/i, "Dahua / CP Plus"], [/reolink/i, "Reolink"],
  [/tp-?link|tapo|vigi/i, "TP-Link"], [/uniview|unv/i, "Uniview"], [/axis/i, "Axis"], [/h264dvr|xm|xiongmai/i, "Generic DVR"],
];

function brandFrom(text: string): string | null {
  for (const [re, name] of BRANDS) if (re.test(text)) return name;
  return null;
}

// Phone apps that turn a phone into a camera. Over ONVIF they report their developer as the
// manufacturer (IP Webcam says "Pavel Khlebovich"), which means nothing to whoever adds it.
const PHONE_APPS: [RegExp, string][] = [[/ip ?webcam/i, "IP Webcam"], [/droidcam/i, "DroidCam"]];

/** The name suggested for a camera found on the network; people can change it before adding. */
export function suggestedName(found: { manufacturer?: string | null; model?: string | null; server?: string | null; title?: string | null }): string {
  const all = [found.manufacturer, found.model, found.server, found.title].filter(Boolean).join(" ");
  for (const [re, app] of PHONE_APPS) if (re.test(all)) return `Phone camera (${app})`;
  const device = [found.manufacturer, found.model].filter(Boolean).join(" ");
  if (device) return device;
  const brand = brandFrom(found.server ?? "");
  return brand ? `${brand} camera` : "Camera";
}

/** Works out whether a host with open ports is a camera, and which kind. */
async function identify(host: string, open: number[]): Promise<FoundCamera | null> {
  const rtspPorts: number[] = [];
  let server: string | null = null;
  for (const port of open.filter((p) => RTSP_PORTS.includes(p))) {
    try {
      const res = await rtspRequest(host, port, "OPTIONS", "/", undefined, 1500);
      const name = res.headers.server ?? "";
      // MediaMTX (SentinelCore's own video server, or another one) isn't a camera.
      if (/gortsplib|mediamtx/i.test(name)) continue;
      rtspPorts.push(port);
      server ??= name || null;
    } catch {
      // Not RTSP after all.
    }
  }

  let onvif: { port: number; manufacturer: string | null; model: string | null } | null = null;
  let httpPort: number | null = null;
  let ipWebcam = false;
  let title: string | null = null;
  for (const port of open.filter((p) => HTTP_PORTS.includes(p))) {
    const info = await httpInfo(host, port);
    if (info) {
      httpPort ??= port;
      title ??= info.title || null;
      if (/ip ?webcam/i.test(`${info.title} ${info.server}`)) {
        ipWebcam = true;
        httpPort = port;
      }
      server ??= brandFrom(`${info.title} ${info.server}`) ? `${info.title} ${info.server}`.trim() : null;
    }
    if (!onvif) {
      const device = await probeOnvif(host, port);
      if (device) onvif = { port, manufacturer: device.manufacturer, model: device.model };
    }
  }

  if (ipWebcam && httpPort) {
    return { host, name: suggestedName({ title: "IP Webcam" }), kind: "ipwebcam", onvif_port: null, rtsp_ports: [httpPort], http_port: httpPort, server };
  }
  if (onvif) {
    const name = suggestedName({ manufacturer: onvif.manufacturer, model: onvif.model, server, title });
    return { host, name: name === "Camera" ? "ONVIF camera" : name, kind: "onvif", onvif_port: onvif.port, rtsp_ports: rtspPorts, http_port: httpPort, server };
  }
  if (rtspPorts.length) {
    return { host, name: suggestedName({ server, title }), kind: "rtsp", onvif_port: null, rtsp_ports: rtspPorts, http_port: httpPort, server };
  }
  return null;
}

/** Searches the given /24 ranges (or single addresses) for cameras. Takes a few seconds per range. */
export async function scanForCameras(prefixes: string[], hosts: string[] = []): Promise<FoundCamera[]> {
  const targets = [...hosts, ...prefixes.flatMap((p) => Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`))];
  const openPorts = new Map<string, number[]>();
  const probes = targets.flatMap((host) => SCAN_PORTS.map((port) => ({ host, port })));
  await pool(probes, 256, async ({ host, port }) => {
    if (await isOpen(host, port)) openPorts.set(host, [...(openPorts.get(host) ?? []), port]);
  });
  const found: FoundCamera[] = [];
  await pool([...openPorts.entries()], 16, async ([host, open]) => {
    const camera = await identify(host, open.sort((a, b) => a - b));
    if (camera) found.push(camera);
  });
  const key = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
  return found.sort((a, b) => key(a.host) - key(b.host));
}

// ---- finding the video address ----

// Usual stream addresses by maker; the camera's own server name decides which come first.
const PATHS: { brand: RegExp | null; path: string }[] = [
  { brand: /hikvision|hik/i, path: "/Streaming/Channels/101" },
  { brand: /dahua|cp ?plus|imou|amcrest/i, path: "/cam/realmonitor?channel=1&subtype=0" },
  { brand: /tp-?link|tapo|vigi/i, path: "/stream1" },
  { brand: /reolink/i, path: "/h264Preview_01_main" },
  { brand: /uniview|unv/i, path: "/unicast/c1/s0/live" },
  { brand: null, path: "/live/ch00_0" },
  { brand: null, path: "/11" },
  { brand: null, path: "/onvif1" },
  { brand: null, path: "/live" },
  { brand: null, path: "/h264" },
  { brand: null, path: "/video1" },
  { brand: null, path: "/live.sdp" },
  { brand: null, path: "/" },
];
// The same makers' smaller second stream. SentinelCore looks for people in it, which needs far less
// work than decoding the full picture; recording and live view keep the main stream.
const SUB_PATHS: [string, string][] = [
  ["/Streaming/Channels/101", "/Streaming/Channels/102"],
  ["/cam/realmonitor?channel=1&subtype=0", "/cam/realmonitor?channel=1&subtype=1"],
  ["/stream1", "/stream2"],
  ["/h264Preview_01_main", "/h264Preview_01_sub"],
  ["/unicast/c1/s0/live", "/unicast/c1/s1/live"],
  ["/live/ch00_0", "/live/ch00_1"],
  ["/11", "/12"],
];

export function subStreamPath(mainPath: string): string | null {
  return SUB_PATHS.find(([main]) => main === mainPath)?.[1] ?? null;
}

// Smaller than this, people far from the camera are only a few pixels tall.
const MIN_ANALYSIS_WIDTH = 320;

/** The ONVIF stream to look for people in: the smallest usable one clearly smaller than the main one. */
export function pickAnalysisStream<T extends { width: number; height: number }>(streams: T[], main: T): T | null {
  const smaller = streams.filter((s) => s !== main && s.width >= MIN_ANALYSIS_WIDTH && s.width <= main.width * 0.75);
  return smaller.sort((a, b) => a.width - b.width)[0] ?? null;
}

const IPWEBCAM_PATHS = ["/h264_ulaw.sdp", "/h264_pcm.sdp", "/h264_opus.sdp"];

export function candidatePaths(camera: Pick<FoundCamera, "kind" | "server" | "name">): string[] {
  if (camera.kind === "ipwebcam") return IPWEBCAM_PATHS;
  const hint = `${camera.server ?? ""} ${camera.name}`;
  return [...PATHS.filter((p) => p.brand?.test(hint)), ...PATHS.filter((p) => !p.brand?.test(hint))].map((p) => p.path);
}

export function withCredentials(url: string, creds: Credentials | undefined): string {
  if (!creds?.username) return url;
  const u = new URL(url);
  u.username = encodeURIComponent(creds.username);
  u.password = encodeURIComponent(creds.password);
  return u.toString();
}

export type ResolveResult =
  | { ok: true; source_url: string; detail: string; analysis_url: string | null }
  | { ok: false; reason: "login_needed" | "login_wrong" | "not_found" | "unreachable"; message: string };

/** Finds a working video address for a found camera, checking it with the camera itself. */
export async function resolveStream(camera: FoundCamera, creds?: Credentials): Promise<ResolveResult> {
  let refused = false;

  if (camera.kind === "onvif" && camera.onvif_port) {
    try {
      const device = await probeOnvif(camera.host, camera.onvif_port);
      const streams = await onvifStreams(camera.host, camera.onvif_port, creds?.username ? creds : undefined, device?.clockOffsetMs ?? 0);
      // A stream address the camera answers, on the address we reached it at (not the one it reports).
      const check = async (s: (typeof streams)[number]): Promise<string | null> => {
        const u = new URL(s.uri);
        const res = await rtspRequest(camera.host, Number(u.port || 554), "DESCRIBE", `${u.pathname}${u.search}`, creds).catch(() => null);
        if (res?.status === 401) refused = true;
        if (res?.status !== 200) return null;
        u.hostname = camera.host;
        return withCredentials(u.toString(), creds);
      };
      for (const s of streams) {
        const source = await check(s);
        if (!source) continue;
        const small = pickAnalysisStream(streams, s);
        const analysis = small ? await check(small) : null;
        return { ok: true, source_url: source, analysis_url: analysis,
                 detail: s.width ? `${s.width}×${s.height}${analysis && small ? `, people found in ${small.width}×${small.height}` : ""}` : s.name };
      }
    } catch (err) {
      if (err instanceof OnvifError && err.unauthorized) refused = true;
    }
  }

  const ports = camera.rtsp_ports.length ? camera.rtsp_ports : [554];
  let reached = false;
  for (const port of ports) {
    for (const path of candidatePaths(camera)) {
      let res;
      try {
        res = await rtspRequest(camera.host, port, "DESCRIBE", path, creds);
      } catch {
        break; // this port doesn't answer; try the next one
      }
      reached = true;
      if (res.status === 200) {
        const sub = subStreamPath(path);
        const subOk = sub ? (await rtspRequest(camera.host, port, "DESCRIBE", sub, creds).catch(() => null))?.status === 200 : false;
        return { ok: true, source_url: withCredentials(`rtsp://${camera.host}:${port}${path}`, creds), detail: path,
                 analysis_url: sub && subOk ? withCredentials(`rtsp://${camera.host}:${port}${sub}`, creds) : null };
      }
      if (res.status === 401) {
        refused = true;
        if (!creds?.username) break; // every address will want the login
      }
    }
  }

  if (refused) {
    return creds?.username
      ? { ok: false, reason: "login_wrong", message: "The camera didn't accept that username and password." }
      : { ok: false, reason: "login_needed", message: "This camera needs its username and password." };
  }
  if (!reached && camera.kind !== "onvif") {
    return { ok: false, reason: "unreachable", message: "The camera stopped answering. Check it's switched on and on the same network." };
  }
  return { ok: false, reason: "not_found", message: "SentinelCore couldn't find this camera's video. Add it with its address instead." };
}
