// Plain descriptions of what someone wore and carried. Pure: see memory.test.ts.

// The colour names the AI engine uses (services/ai/sentinel_ai/appearance.py).
export const COLOURS = ["black", "dark grey", "grey", "white", "beige", "brown", "red", "dark red", "orange",
  "yellow", "green", "dark green", "teal", "blue", "dark blue", "purple", "pink"] as const;
export const ITEMS = ["backpack", "handbag", "suitcase", "umbrella"] as const;
export const BUILDS = ["slim", "medium", "broad"] as const;

export type Appearance = {
  top: string | null;
  bottom: string | null;
  items: string[];
  height_min_cm: number | null;
  height_max_cm: number | null;
  build: string | null;
};

/** Such as "dark blue top, black bottoms, backpack, about 160–170 cm"; empty when nothing is known. */
export function describe(a: Partial<Appearance>): string {
  const parts: string[] = [];
  if (a.top) parts.push(`${a.top} top`);
  if (a.bottom) parts.push(`${a.bottom} bottoms`);
  parts.push(...(a.items ?? []));
  if (a.height_min_cm && a.height_max_cm) parts.push(`about ${a.height_min_cm}–${a.height_max_cm} cm`);
  if (a.build) parts.push(`${a.build} build`);
  return parts.join(", ");
}

/** A colour and its darker shade: searching "blue" finds "dark blue" too. */
export function colourFamily(colour: string): string[] {
  const shades = COLOURS.filter((c) => c === colour || c === `dark ${colour}`);
  return shades.length ? [...shades] : [colour];
}

/** The descriptions the AI engine attached to a person event, cleaned; at most 5. */
export function appearancesFrom(metadata: unknown): Appearance[] {
  const list = (metadata as { appearance?: unknown } | null)?.appearance;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 5).map((raw) => parseAppearance(raw)).filter((a): a is Appearance => a !== null && describe(a) !== "");
}

const isColour = (v: unknown): v is string => typeof v === "string" && (COLOURS as readonly string[]).includes(v);
const isHeight = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 100 && (v as number) <= 230;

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
