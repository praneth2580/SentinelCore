// A minimal RTSP client: enough to ask a camera whether a stream exists (OPTIONS / DESCRIBE),
// with Basic or Digest login. Used to find a camera's video address without the user typing it.
import { createHash } from "node:crypto";
import { Socket } from "node:net";

export type RtspResponse = { status: number; headers: Record<string, string> };
export type Credentials = { username: string; password: string };

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/** Parses `Digest realm="x", nonce="y", qop="auth"` into its parameters. */
export function parseChallenge(header: string): { scheme: string; params: Record<string, string> } {
  const space = header.indexOf(" ");
  const scheme = (space < 0 ? header : header.slice(0, space)).toLowerCase();
  const params: Record<string, string> = {};
  for (const m of header.slice(space + 1).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) params[m[1].toLowerCase()] = m[2] ?? m[3];
  return { scheme, params };
}

/** The Authorization header answering a camera's challenge. */
export function authorization(challenge: string, method: string, uri: string, creds: Credentials, cnonce = md5(String(Math.random())).slice(0, 16)): string {
  const { scheme, params } = parseChallenge(challenge);
  if (scheme === "basic") return `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString("base64")}`;
  const ha1 = md5(`${creds.username}:${params.realm ?? ""}:${creds.password}`);
  const ha2 = md5(`${method}:${uri}`);
  const qop = params.qop?.split(",").map((q) => q.trim()).includes("auth") ? "auth" : null;
  const nc = "00000001";
  const response = qop ? md5(`${ha1}:${params.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${params.nonce}:${ha2}`);
  const parts = [`username="${creds.username}"`, `realm="${params.realm ?? ""}"`, `nonce="${params.nonce ?? ""}"`, `uri="${uri}"`, `response="${response}"`];
  if (params.opaque) parts.push(`opaque="${params.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(", ")}`;
}

/** Parses the status line and headers of an RTSP response; null until all headers have arrived. */
export function parseResponse(text: string): RtspResponse | null {
  const end = text.indexOf("\r\n\r\n");
  if (end < 0) return null;
  const [statusLine, ...lines] = text.slice(0, end).split("\r\n");
  const match = /^RTSP\/1\.\d (\d{3})/.exec(statusLine);
  if (!match) throw new Error("not an RTSP server");
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      const key = line.slice(0, colon).trim().toLowerCase();
      // Cameras may offer several challenges; prefer Digest, which doesn't send the password.
      if (key === "www-authenticate" && headers[key] && !/^digest/i.test(line.slice(colon + 1).trim())) continue;
      headers[key] = line.slice(colon + 1).trim();
    }
  }
  return { status: Number(match[1]), headers };
}

function once(host: string, port: number, request: string, timeoutMs: number): Promise<RtspResponse> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    let buffer = "";
    const fail = (err: Error) => { socket.destroy(); reject(err); };
    socket.setTimeout(timeoutMs, () => fail(new Error("timed out")));
    socket.once("error", fail);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      if (buffer.length > 64 * 1024) return fail(new Error("response too large"));
      try {
        const response = parseResponse(buffer);
        if (response) { socket.destroy(); resolve(response); }
      } catch (err) {
        fail(err as Error);
      }
    });
    socket.connect(port, host, () => socket.write(request));
  });
}

/**
 * Sends one RTSP request, answering a login challenge once if credentials are given.
 * `path` starts with "/" and may include a query string.
 */
export async function rtspRequest(host: string, port: number, method: "OPTIONS" | "DESCRIBE", path: string,
                                  creds?: Credentials, timeoutMs = 3000): Promise<RtspResponse> {
  const uri = `rtsp://${host}:${port}${path}`;
  const build = (auth?: string) => [
    `${method} ${uri} RTSP/1.0`, "CSeq: 1", "User-Agent: SentinelCore",
    ...(method === "DESCRIBE" ? ["Accept: application/sdp"] : []),
    ...(auth ? [`Authorization: ${auth}`] : []), "", "",
  ].join("\r\n");
  const first = await once(host, port, build(), timeoutMs);
  const challenge = first.headers["www-authenticate"];
  if (first.status !== 401 || !creds || !challenge) return first;
  return once(host, port, build(authorization(challenge, method, uri, creds)), timeoutMs);
}
