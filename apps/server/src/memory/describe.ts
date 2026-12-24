// Plain descriptions of what someone wore and carried. Pure: see memory.test.ts.

// The colour names the AI engine uses (services/ai/sentinel_ai/appearance.py).
export const COLOURS = ["black", "dark grey", "grey", "white", "beige", "brown", "red", "dark red", "orange",
  "yellow", "green", "dark green", "teal", "blue", "dark blue", "purple", "pink"] as const;
// Bags the engine finds itself; an AI model can name the rest (services/ai/sentinel_ai/describer.py).
export const BAGS = ["backpack", "handbag", "suitcase", "umbrella"] as const;
export const ITEMS = [...BAGS, "phone", "plastic bag", "parcel", "tool"] as const;
export const BUILDS = ["slim", "medium", "broad"] as const;
export const TOP_TYPES = ["t-shirt", "shirt", "polo shirt", "hoodie", "sweater", "jacket", "coat", "vest", "kurta",
  "saree", "dress", "uniform"] as const;
export const PATTERNS = ["plain", "graphic print", "logo", "stripes", "checks", "pattern"] as const;
export const BOTTOM_TYPES = ["jeans", "trousers", "shorts", "track pants", "skirt", "leggings", "dhoti"] as const;
export const HEADWEAR = ["cap", "helmet", "hat", "hood"] as const;
export const SHOES = ["slippers", "sandals", "sports shoes", "formal shoes", "boots", "barefoot"] as const;

export type Appearance = {
  top: string | null;
  bottom: string | null;
  items: string[];
  height_min_cm: number | null;
  height_max_cm: number | null;
  build: string | null;
  // From an AI model, when one described the sighting.
  top_type?: string | null;
  top_pattern?: string | null;
  bottom_type?: string | null;
  headwear?: string | null;
  face_covered?: boolean | null;
  shoes?: string | null;
};

const garment = (type: string) => (type === "t-shirt" ? "T-shirt" : type);

/** Such as "black T-shirt with a print, dark blue jeans, cap, backpack, about 160–170 cm"; empty when nothing is known. */
export function describe(a: Partial<Appearance>): string {
  const parts: string[] = [];
  if (a.top || a.top_type) {
    const before = a.top_pattern === "stripes" ? "striped " : a.top_pattern === "checks" ? "checked "
      : a.top_pattern === "pattern" ? "patterned " : "";
    const after = a.top_pattern === "graphic print" ? " with a print" : a.top_pattern === "logo" ? " with a logo" : "";
    parts.push([a.top, `${before}${a.top_type ? garment(a.top_type) : "top"}${after}`].filter(Boolean).join(" "));
  }
  if (a.bottom || a.bottom_type) parts.push([a.bottom, a.bottom_type ?? "bottoms"].filter(Boolean).join(" "));
  if (a.headwear) parts.push(a.headwear);
  if (a.face_covered) parts.push("face covered");
  if (a.shoes) parts.push(a.shoes);
  parts.push(...(a.items ?? []));
  if (a.height_min_cm && a.height_max_cm) parts.push(`about ${a.height_min_cm}–${a.height_max_cm} cm`);
  if (a.build) parts.push(`${a.build} build`);
  return parts.join(", ");
}

/** A colour and its darker shade: searching "blue" finds "dark blue" too. Black clothes in
 * bright light look dark grey to a camera, so "black" finds "dark grey" as well. */
export function colourFamily(colour: string): string[] {
  if (colour === "black") return ["black", "dark grey"];
  const shades = COLOURS.filter((c) => c === colour || c === `dark ${colour}`);
  return shades.length ? [...shades] : [colour];
}

/** Colours that could be the same clothes under different light, for "looked the same". */
export function nearColours(colour: string): string[] {
  const family = colourFamily(colour.replace(/^dark /, ""));
  return colour === "dark grey" ? ["black", ...family] : family;
}

/** The descriptions the AI engine attached to a person event, cleaned; at most 5. */
export function appearancesFrom(metadata: unknown): Appearance[] {
  const list = (metadata as { appearance?: unknown } | null)?.appearance;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 5).map((raw) => parseAppearance(raw)).filter((a): a is Appearance => a !== null && describe(a) !== "");
}

const isColour = (v: unknown): v is string => typeof v === "string" && (COLOURS as readonly string[]).includes(v);
const isHeight = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 100 && (v as number) <= 230;

const oneOf = (list: readonly string[], v: unknown): string | null =>
  typeof v === "string" && list.includes(v) ? v : null;

export type Description = {
  camera_id: string; track_id: string; first_seen: Date; by: "local" | "external";
  legs_visible: boolean; // false: the picture shows no legs, so any bottoms colour noted earlier is dropped
  top: string | null; bottom: string | null; items: string[];
  top_type: string | null; top_pattern: string | null; bottom_type: string | null;
  headwear: string | null; face_covered: boolean; shoes: string | null;
};

/** An AI model's description from the engine, kept to the lists; or an error message. */
export function parseDescription(body: unknown): Description | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.camera_id !== "string" || !/^[0-9a-f-]{36}$/i.test(b.camera_id)) return "camera_id must be a camera's id";
  if (typeof b.track_id !== "string" || !/^[0-9a-z]{1,32}$/i.test(b.track_id)) return "track_id is required";
  if (typeof b.first_seen !== "number" || !Number.isFinite(b.first_seen)) return "first_seen must be a time in seconds";
  if (b.by !== "local" && b.by !== "external") return "by must be local or external";
  return {
    camera_id: b.camera_id, track_id: b.track_id, first_seen: new Date(b.first_seen * 1000), by: b.by,
    legs_visible: b.legs_visible !== false,
    top: oneOf(COLOURS, b.top_colour), bottom: oneOf(COLOURS, b.bottom_colour),
    items: Array.isArray(b.items) ? [...new Set(b.items.filter((i): i is string => (ITEMS as readonly string[]).includes(i as string)))].sort() : [],
    top_type: oneOf(TOP_TYPES, b.top_type), top_pattern: oneOf(PATTERNS, b.top_pattern),
    bottom_type: oneOf(BOTTOM_TYPES, b.bottom_type), headwear: oneOf(HEADWEAR, b.headwear),
    face_covered: b.face_covered === true, shoes: oneOf(SHOES, b.shoes),
  };
}

/** Only known values: an unknown colour, item or build is dropped rather than stored. */
export function parseAppearance(raw: unknown): Appearance | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const items = Array.isArray(r.items) ? [...new Set(r.items.filter((i): i is string => (ITEMS as readonly string[]).includes(i as string)))].sort() : [];
  const heightOk = isHeight(r.height_min_cm) && isHeight(r.height_max_cm) && r.height_min_cm < r.height_max_cm;
  return {
    top: isColour(r.top) ? r.top : null,
    bottom: isColour(r.bottom) ? r.bottom : null,
    items,
    height_min_cm: heightOk ? (r.height_min_cm as number) : null,
    height_max_cm: heightOk ? (r.height_max_cm as number) : null,
    build: (BUILDS as readonly string[]).includes(r.build as string) ? (r.build as string) : null,
  };
}
