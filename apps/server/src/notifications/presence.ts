// Signs that a user is near the site, for telling nearby people first. Only the time of the
// last sign is stored: never addresses or locations.
import { ownPrefixes, isPrivateIPv4 } from "../discovery/scan.js";
import { pool } from "../db.js";

/**
 * Whether a request comes from the site's own network: a private address that isn't one of
 * Docker's own networks. Remote access (Tailscale, the internet) arrives from other addresses.
 */
export function isSiteAddress(ip: string | null, exclude: Set<string> = ownPrefixes()): boolean {
  if (!ip || !isPrivateIPv4(ip)) return false;
  return !exclude.has(ip.split(".").slice(0, 3).join("."));
}

// Requests come often; write at most once a minute per user.
const lastMarked = new Map<string, number>();
const MARK_EVERY_MS = 60_000;

/** Records that the user has the portal open on the site's network now. */
export async function markOnSiteNetwork(userId: string, now = Date.now()): Promise<void> {
  if (now - (lastMarked.get(userId) ?? 0) < MARK_EVERY_MS) return;
  lastMarked.set(userId, now);
  if (lastMarked.size > 10_000) lastMarked.clear();
  await pool.query(
    `INSERT INTO alert_preferences (user_id, home_seen_at) VALUES ($1, now())
     ON CONFLICT (user_id) DO UPDATE SET home_seen_at = now()`, [userId]);
}

/** Metres between two points on Earth. */
export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * Whether a shared position is near the site. A fix rougher than the distance itself (a phone
 * locating by mobile mast, say) says nothing either way.
 */
export function isNearSite(position: { lat: number; lng: number; accuracy: number }, site: { lat: number; lng: number },
                           nearbyMetres: number): boolean | null {
  if (position.accuracy > nearbyMetres) return null;
  return distanceMetres(position, site) <= nearbyMetres;
}
