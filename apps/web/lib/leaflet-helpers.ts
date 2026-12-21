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

/** Round badge marker; `label` must be trusted (a number or an emoji). */
export function pinIcon(label: string, variant: "camera" | "calibration"): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<div class="map-pin map-pin-${variant}">${label}</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

/** A stable colour per track id. */
export function trackColour(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 85% 55%)`;
}
