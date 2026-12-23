// A minimal ONVIF client: is this an ONVIF camera, what is it, and what are its video addresses.
// ONVIF is the common standard most IP cameras support (Hikvision, CP Plus, Dahua, TP-Link, ...).
import { createHash, randomBytes } from "node:crypto";
import { authorization, type Credentials } from "./rtsp.js";

export type OnvifStream = { uri: string; width: number; height: number; name: string };

const NS = {
  device: "http://www.onvif.org/ver10/device/wsdl",
  media: "http://www.onvif.org/ver10/media/wsdl",
  schema: "http://www.onvif.org/ver10/schema",
};

const escapeXml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
const unescapeXml = (s: string) => s.replace(/&(lt|gt|amp|apos|quot);/g, (_, e: string) => ({ lt: "<", gt: ">", amp: "&", apos: "'", quot: '"' })[e]!);

/** The text of the first element with this local name, whatever its namespace prefix. */
export function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`).exec(xml);
  return m ? unescapeXml(m[1].trim()) : null;
}

/** WS-Security UsernameToken with a password digest; `offsetMs` corrects for the camera's clock. */
export function securityHeader(creds: Credentials, offsetMs = 0, nonce = randomBytes(16), now = Date.now()): string {
  const created = new Date(now + offsetMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  const digest = createHash("sha1").update(Buffer.concat([nonce, Buffer.from(created), Buffer.from(creds.password)])).digest("base64");
  return `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">`
    + `<UsernameToken><Username>${escapeXml(creds.username)}</Username>`
    + `<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>`
    + `<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString("base64")}</Nonce>`
    + `<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>`
    + `</UsernameToken></Security></s:Header>`;
}

export class OnvifError extends Error {
  constructor(message: string, readonly unauthorized = false) {
    super(message);
  }
}

async function soap(url: string, body: string, creds?: Credentials, offsetMs = 0, timeoutMs = 3000): Promise<string> {
  const envelope = (header: string) => `<?xml version="1.0" encoding="UTF-8"?>`
    + `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${header}<s:Body>${body}</s:Body></s:Envelope>`;
  const post = (headers: Record<string, string> = {}) => fetch(url, {
    method: "POST",
    headers: { "content-type": "application/soap+xml; charset=utf-8", ...headers },
    body: envelope(creds ? securityHeader(creds, offsetMs) : ""),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "manual",
  });
  let res = await post();
  // Some cameras want HTTP Digest login on top of (or instead of) WS-Security.
  const challenge = res.headers.get("www-authenticate");
  if (res.status === 401 && creds && challenge) {
    res = await post({ authorization: authorization(challenge, "POST", new URL(url).pathname, creds) });
  }
  const text = (await res.text()).slice(0, 512 * 1024);
  if (res.status === 401 || /NotAuthorized|Sender not Authorized|not authorized/i.test(text)) throw new OnvifError("login refused", true);
  if (!res.ok) throw new OnvifError(`camera answered ${res.status}`);
  return text;
}

export type OnvifDevice = { manufacturer: string | null; model: string | null; clockOffsetMs: number };

/** Asks a possible camera for its time (allowed without login). Null if it isn't ONVIF. */
export async function probeOnvif(host: string, port: number): Promise<OnvifDevice | null> {
  const url = `http://${host}:${port}/onvif/device_service`;
  let clockOffsetMs = 0;
  try {
    const xml = await soap(url, `<GetSystemDateAndTime xmlns="${NS.device}"/>`, undefined, 0, 2000);
    if (!xml.includes("GetSystemDateAndTimeResponse")) return null;
    const utc = tag(xml, "UTCDateTime");
    if (utc) {
      const n = (name: string) => Number(tag(utc, name) ?? NaN);
      const at = Date.UTC(n("Year"), n("Month") - 1, n("Day"), n("Hour"), n("Minute"), n("Second"));
      if (Number.isFinite(at)) clockOffsetMs = at - Date.now();
    }
  } catch {
    return null;
  }
  // Many cameras also say what they are without a login.
  let manufacturer: string | null = null;
  let model: string | null = null;
  try {
    const info = await soap(url, `<GetDeviceInformation xmlns="${NS.device}"/>`, undefined, 0, 2000);
    manufacturer = tag(info, "Manufacturer");
    model = tag(info, "Model");
  } catch {
    // Needs a login; fine.
  }
  return { manufacturer, model, clockOffsetMs };
}

/** The camera's video streams, largest first. Throws OnvifError (unauthorized) for a wrong login. */
export async function onvifStreams(host: string, port: number, creds: Credentials | undefined, clockOffsetMs = 0): Promise<OnvifStream[]> {
  const deviceUrl = `http://${host}:${port}/onvif/device_service`;
  let mediaUrl = deviceUrl;
  try {
    const caps = await soap(deviceUrl, `<GetCapabilities xmlns="${NS.device}"><Category>Media</Category></GetCapabilities>`, creds, clockOffsetMs);
    const media = tag(caps, "Media");
    const xaddr = media ? tag(media, "XAddr") : null;
    // Cameras sometimes report an address the server can't reach (another interface); keep the host we know.
    if (xaddr) {
      const u = new URL(xaddr);
      mediaUrl = `http://${host}:${u.port || port}${u.pathname}`;
    }
  } catch (err) {
    if (err instanceof OnvifError && err.unauthorized) throw err;
  }
  const profilesXml = await soap(mediaUrl, `<GetProfiles xmlns="${NS.media}"/>`, creds, clockOffsetMs);
  const profiles: { token: string; name: string; width: number; height: number }[] = [];
  for (const m of profilesXml.matchAll(/<(?:[\w-]+:)?Profiles\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?Profiles>/g)) {
    const token = /token="([^"]+)"/.exec(m[1])?.[1];
    if (!token) continue;
    const encoder = tag(m[2], "VideoEncoderConfiguration") ?? "";
    const resolution = tag(encoder, "Resolution") ?? "";
    profiles.push({ token, name: tag(m[2], "Name") ?? token, width: Number(tag(resolution, "Width") ?? 0), height: Number(tag(resolution, "Height") ?? 0) });
  }
  profiles.sort((a, b) => b.width * b.height - a.width * a.height);
  const streams: OnvifStream[] = [];
  for (const p of profiles.slice(0, 3)) {
    const xml = await soap(mediaUrl, `<GetStreamUri xmlns="${NS.media}"><StreamSetup><Stream xmlns="${NS.schema}">RTP-Unicast</Stream>`
      + `<Transport xmlns="${NS.schema}"><Protocol>RTSP</Protocol></Transport></StreamSetup><ProfileToken>${escapeXml(p.token)}</ProfileToken></GetStreamUri>`,
    creds, clockOffsetMs);
    const uri = tag(xml, "Uri");
    if (uri?.startsWith("rtsp://")) streams.push({ uri, width: p.width, height: p.height, name: p.name });
  }
  return streams;
}
