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
};

export function describeLook(a: Look): string {
  const parts: string[] = [];
  if (a.top) parts.push(`${a.top} top`);
  if (a.bottom) parts.push(`${a.bottom} bottoms`);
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
