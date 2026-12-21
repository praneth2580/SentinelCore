import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";

// Short tokens that let a browser open one camera's live stream directly from MediaMTX.
// MediaMTX asks the backend to check them (see routes/mediamtx-auth.ts).

const KEY = createHmac("sha256", config.internalApiToken).update("media-token-v1").digest();
export const MEDIA_TOKEN_TTL_SECONDS = 12 * 60 * 60;

type Payload = { p: string; u: string; e: number };

function sign(data: string): string {
  return createHmac("sha256", KEY).update(data).digest("base64url");
}

export function createMediaToken(streamPath: string, userId: string): string {
  const payload: Payload = { p: streamPath, u: userId, e: Math.floor(Date.now() / 1000) + MEDIA_TOKEN_TTL_SECONDS };
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${data}.${sign(data)}`;
}

/** Returns the user id if the token is valid for this path, otherwise null. */
export function verifyMediaToken(token: string, streamPath: string): string | null {
  const [data, signature] = token.split(".");
  if (!data || !signature) return null;
  const expected = Buffer.from(sign(data));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString()) as Payload;
    if (payload.p !== streamPath || payload.e < Date.now() / 1000) return null;
    return payload.u;
  } catch {
    return null;
  }
}
