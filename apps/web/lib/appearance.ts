// Showing what people wore: colour swatches and plain descriptions (matching the server's).

export const SWATCHES: Record<string, string> = {
  black: "#111418", "dark grey": "#4a4f57", grey: "#8b9097", white: "#f4f4f2", beige: "#d8c7a4", brown: "#7a5232",
  red: "#d23a32", "dark red": "#7d1f1c", orange: "#e8812c", yellow: "#e9cd3a", green: "#3f9a4a", "dark green": "#245a2c",
  teal: "#2a9a97", blue: "#3a72d6", "dark blue": "#1f3270", purple: "#7a4bb0", pink: "#e98bbb",
};

export type Look = {
  top?: string | null;
  bottom?: string | null;
  items?: string[];
  height_min_cm?: number | null;
  height_max_cm?: number | null;
  build?: string | null;
  top_type?: string | null;
  top_pattern?: string | null;
  bottom_type?: string | null;
  headwear?: string | null;
  face_covered?: boolean | null;
  shoes?: string | null;
};

export const garment = (type: string) => (type === "t-shirt" ? "T-shirt" : type);

/** "black T-shirt with a print", "blue checked shirt", "red top"; "" when nothing is known. */
export function topPhrase(a: Look): string {
  if (!a.top && !a.top_type) return "";
  const before = a.top_pattern === "stripes" ? "striped " : a.top_pattern === "checks" ? "checked "
    : a.top_pattern === "pattern" ? "patterned " : "";
  const after = a.top_pattern === "graphic print" ? " with a print" : a.top_pattern === "logo" ? " with a logo" : "";
  return [a.top, `${before}${a.top_type ? garment(a.top_type) : "top"}${after}`].filter(Boolean).join(" ");
}

export function bottomPhrase(a: Look): string {
  return a.bottom || a.bottom_type ? [a.bottom, a.bottom_type ?? "bottoms"].filter(Boolean).join(" ") : "";
}

/** The same wording as the server's (apps/server/src/memory/describe.ts). */
export function describeLook(a: Look): string {
  const parts: string[] = [];
  if (topPhrase(a)) parts.push(topPhrase(a));
  if (bottomPhrase(a)) parts.push(bottomPhrase(a));
  if (a.headwear) parts.push(a.headwear);
  if (a.face_covered) parts.push("face covered");
  if (a.shoes) parts.push(a.shoes);
  parts.push(...(a.items ?? []));
  if (a.height_min_cm && a.height_max_cm) parts.push(`about ${a.height_min_cm}–${a.height_max_cm} cm`);
  if (a.build) parts.push(`${a.build} build`);
  return parts.join(", ");
}

/** The descriptions attached to a person event by the AI engine. */
export function looksOf(metadata: Record<string, unknown> | undefined): string[] {
  const list = metadata?.appearance;
  if (!Array.isArray(list)) return [];
  return list.map((a) => describeLook(a as Look)).filter(Boolean);
}

export const capitalise = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);
