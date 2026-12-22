import L from "leaflet";

export const DEFAULT_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const DEFAULT_ATTRIBUTION = "© OpenStreetMap contributors";

/** A DOM node holding plain text, for tooltips: Leaflet treats strings as HTML. */
export function textNode(text: string): HTMLElement {
  const element = document.createElement("span");
  element.textContent = text;
  return element;
}

export function tileLayer(url?: string, attribution?: string): L.TileLayer {
  return L.tileLayer(url ?? DEFAULT_TILE_URL, {
    attribution: attribution ?? DEFAULT_ATTRIBUTION,
    maxNativeZoom: 19,
    maxZoom: 22,
  });
}

/** A small camera glyph for camera pins (trusted markup). */
export const CAMERA_GLYPH = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 15.5 5l1.5 5.5L4.5 14 3 8.5Z"/><path d="m17 8 3.5-1v5L17 11"/><path d="M8 13.5V19h-3"/></svg>`;

/** Round badge marker; `label` must be trusted markup (a number or CAMERA_GLYPH). */
export function pinIcon(label: string, variant: "camera" | "calibration"): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<div class="map-pin map-pin-${variant}">${label}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

// Distinct, night-friendly colours for people on the map; amber first.
const TRACK_COLOURS = ["#f5a524", "#5ec8f2", "#f27db0", "#9ae66e", "#c9a2ff", "#ff8a5b", "#f7d154", "#6ee7c8"];

/** A stable colour per track id. */
export function trackColour(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TRACK_COLOURS[hash % TRACK_COLOURS.length];
}
