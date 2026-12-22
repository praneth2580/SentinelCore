import { pool } from "./db.js";

// Browsers name some zones by their old names (Chrome reports Asia/Kolkata as "Asia/Calcutta"),
// and some Postgres builds don't know those. This maps any zone the browser sends to one Postgres knows.

const RENAMED: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Dacca": "Asia/Dhaka",
  "Asia/Thimbu": "Asia/Thimphu",
  "Asia/Ujung_Pandang": "Asia/Makassar",
  "Asia/Ulan_Bator": "Asia/Ulaanbaatar",
  "Europe/Kiev": "Europe/Kyiv",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
};

let known: Promise<Set<string>> | null = null;
const resolved = new Map<string, string>();

function offsetMinutes(zone: string, at: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(at);
    const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    const m = name.match(/GMT(?:([+-])(\d{2}):(\d{2}))?/);
    if (!m) return null;
    return m[1] ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  } catch {
    return null;
  }
}

/** A zone name Postgres accepts for the same clock as `zone`; "UTC" if none is found. */
export async function postgresTimeZone(zone: string): Promise<string> {
  const cached = resolved.get(zone);
  if (cached) return cached;
  known ??= pool.query<{ name: string }>("SELECT name FROM pg_timezone_names")
    .then(({ rows }) => new Set(rows.map((r) => r.name)))
    .catch((err) => {
      known = null;
      throw err;
    });
  const names = await known;
  let answer = names.has(zone) ? zone : RENAMED[zone] && names.has(RENAMED[zone]) ? RENAMED[zone] : null;
  if (!answer) {
    // Same offsets in winter and summer this year: the same clock, near enough for daily and hourly buckets.
    const year = new Date().getUTCFullYear();
    const probes = [new Date(Date.UTC(year, 0, 15)), new Date(Date.UTC(year, 6, 15))];
    const want = probes.map((d) => offsetMinutes(zone, d));
    if (want.every((v) => v !== null)) {
      answer = [...names].find((n) => n.includes("/") && !n.startsWith("posix/")
        && probes.every((d, i) => offsetMinutes(n, d) === want[i])) ?? null;
    }
  }
  const result = answer ?? "UTC";
  if (resolved.size < 1000) resolved.set(zone, result);
  return result;
}
