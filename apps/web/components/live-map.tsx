"use client";

import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { useCallback, useEffect, useRef, useState } from "react";
import { CloseIcon, MapIcon, PersonIcon } from "@/components/icons";
import { feature, useAiStatus } from "@/components/ai-capabilities";
import { Button, Card, ErrorText, Field, IconButton, Input, Notice, PageHeader, SuccessText } from "@/components/ui";
import { api } from "@/lib/api";
import { can, useAuth } from "@/lib/auth";
import { convexHull, type Point } from "@/lib/geo";
import {
  CAMERA_GLYPH, DEFAULT_ATTRIBUTION, DEFAULT_TILE_URL, pinIcon, textNode, tileLayer, trackColour,
} from "@/lib/leaflet-helpers";
import { useSocketEvent } from "@/lib/socket";
import type { Camera, MapData, Track } from "@/lib/types";

const TRAIL_POINTS = 40;        // ~8 seconds at 5 updates per second
const STALE_AFTER_MS = 5000;    // clear the map if the AI engine goes quiet

type TrackShape = { dot: L.CircleMarker; trail: L.Polyline };

function SiteSettings({ map, data, onSaved, onClose }:
  { map: L.Map | null; data: MapData; onSaved: () => void; onClose: () => void }) {
  const [tileUrl, setTileUrl] = useState(data.settings?.tile_url ?? "");
  const [attribution, setAttribution] = useState(data.settings?.tile_attribution ?? "");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  async function save() {
    if (!map) return;
    setError("");
    setSaved("");
    const center = map.getCenter();
    try {
      await api("/map", {
        method: "PUT",
        body: {
          center_lat: center.lat, center_lng: center.lng, zoom: map.getZoom(),
          tile_url: tileUrl.trim() || DEFAULT_TILE_URL,
          tile_attribution: attribution.trim() || DEFAULT_ATTRIBUTION,
        },
      });
      setSaved("Saved. The map now opens on this view.");
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card title="Map settings" actions={<IconButton label="Close map settings" onClick={onClose}><CloseIcon size={18} /></IconButton>}
          className="shadow-2xl shadow-black/40">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-haze">
          Pan and zoom the map to your site, then save. That view becomes the site location and where the map opens.
        </p>
        <Field label="Map tiles address" hint="Leave empty for OpenStreetMap">
          <Input value={tileUrl} onChange={(e) => setTileUrl(e.target.value)}
                 placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
        </Field>
        <Field label="Attribution">
          <Input value={attribution} onChange={(e) => setAttribution(e.target.value)}
                 placeholder="© OpenStreetMap contributors" />
        </Field>
        <Button variant="primary" onClick={() => void save()}>Save this view as the site</Button>
        <SuccessText>{saved}</SuccessText>
        <ErrorText>{error}</ErrorText>
      </div>
    </Card>
  );
}

export default function LiveMap() {
  const { user } = useAuth();
  const containerRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const tilesRef = useRef<L.TileLayer | null>(null);
  const camerasLayerRef = useRef<L.LayerGroup | null>(null);
  const tracksLayerRef = useRef<L.LayerGroup | null>(null);
  const shapesRef = useRef(new Map<string, TrackShape>());
  const viewSetRef = useRef(false);
  const lastUpdateRef = useRef(0);

  const [data, setData] = useState<MapData | null>(null);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [error, setError] = useState("");

  const cameraName = useCallback(
    (id: string) => cameras.find((c) => c.id === id)?.name ?? "unknown camera",
    [cameras],
  );

  // Create the map once.
  useEffect(() => {
    const instance = L.map(containerRef.current!, { maxZoom: 22, zoomControl: false }).setView([20, 0], 2);
    L.control.zoom({ position: "bottomright" }).addTo(instance);
    camerasLayerRef.current = L.layerGroup().addTo(instance);
    tracksLayerRef.current = L.layerGroup().addTo(instance);
    setMap(instance);
    return () => {
      instance.remove();
      shapesRef.current.clear();
    };
  }, []);

  const load = useCallback(() => {
    Promise.all([api<MapData>("/map"), api<Camera[]>("/cameras")])
      .then(([mapData, cameraList]) => {
        setData(mapData);
        setCameras(cameraList);
      })
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  // Tiles and the initial view.
  useEffect(() => {
    if (!map || !data) return;
    tilesRef.current?.remove();
    tilesRef.current = tileLayer(data.settings?.tile_url, data.settings?.tile_attribution).addTo(map);
    if (data.settings && !viewSetRef.current) {
      map.setView([data.settings.center_lat, data.settings.center_lng], data.settings.zoom);
      viewSetRef.current = true;
    }
  }, [map, data]);

  // Cameras and the areas they're calibrated for.
  useEffect(() => {
    const layer = camerasLayerRef.current;
    if (!layer || !data) return;
    layer.clearLayers();
    for (const calibration of data.calibrations) {
      const name = cameraName(calibration.camera_id);
      L.polygon(convexHull(calibration.map_points as Point[]), {
        color: "#8fb3d4", weight: 1, opacity: 0.7, fillOpacity: 0.07, dashArray: "4 4", interactive: true,
      }).bindTooltip(textNode(`${name}: calibrated area`)).addTo(layer);
      if (calibration.camera_lat !== null && calibration.camera_lng !== null) {
        L.marker([calibration.camera_lat, calibration.camera_lng], { icon: pinIcon(CAMERA_GLYPH, "camera") })
          .bindTooltip(textNode(name)).addTo(layer);
      }
    }
  }, [data, cameraName]);

  const clearTracks = useCallback(() => {
    tracksLayerRef.current?.clearLayers();
    shapesRef.current.clear();
    setTracks([]);
  }, []);

  useSocketEvent<{ at: string; tracks: Track[] }>("tracks:update", ({ tracks: incoming }) => {
    const layer = tracksLayerRef.current;
    if (!layer) return;
    lastUpdateRef.current = Date.now();
    const seen = new Set<string>();
    for (const track of incoming) {
      seen.add(track.id);
      const position = L.latLng(track.lat, track.lng);
      let shape = shapesRef.current.get(track.id);
      if (!shape) {
        const colour = trackColour(track.id);
        shape = {
          trail: L.polyline([], { color: colour, weight: 3, opacity: 0.55, lineCap: "round" }).addTo(layer),
          dot: L.circleMarker(position, { radius: 7, color: "#0f1923", weight: 2.5, fillColor: colour, fillOpacity: 1 })
            .addTo(layer),
        };
        shapesRef.current.set(track.id, shape);
      }
      shape.dot.setLatLng(position);
      shape.dot.bindTooltip(textNode(
        `Person seen by ${track.camera_ids.map(cameraName).join(", ")}, moving ${track.speed.toFixed(1)} m/s`,
      ));
      const trail = (shape.trail.getLatLngs() as L.LatLng[]).concat(position).slice(-TRAIL_POINTS);
      shape.trail.setLatLngs(trail);
    }
    for (const [id, shape] of shapesRef.current) {
      if (!seen.has(id)) {
        layer.removeLayer(shape.dot);
        layer.removeLayer(shape.trail);
        shapesRef.current.delete(id);
      }
    }
    setTracks(incoming);
  });

  useEffect(() => {
    const timer = setInterval(() => {
      if (lastUpdateRef.current && Date.now() - lastUpdateRef.current > STALE_AFTER_MS) {
        lastUpdateRef.current = 0;
        clearTracks();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [clearTracks]);

  const isOperator = can(user, "map.manage");
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    if (data && !data.settings && isOperator) setSettingsOpen(true);
  }, [data, isOperator]);
  // Leaflet needs to know when its container changes size.
  useEffect(() => { map?.invalidateSize(); }, [map, settingsOpen]);

  return (
    <>
      <PageHeader
        title="Map"
        context={<span className="tabular">{tracks.length === 0 ? "Nobody on the map right now" : `${tracks.length} ${tracks.length === 1 ? "person" : "people"} on the map right now`}</span>}
        actions={isOperator && data && !settingsOpen && <Button onClick={() => setSettingsOpen(true)}>Map settings</Button>}
      />
      {data?.settings && <AiNotice />}
      {data && !data.settings && !isOperator && (
        <div className="mb-4"><Notice tone="warn">The map isn&apos;t set up yet. Ask an Administrator to place your site on it.</Notice></div>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="relative">
        <div ref={containerRef} className="map-night h-[calc(100dvh-13rem)] min-h-[420px] w-full overflow-hidden rounded-xl ring-1 ring-bezel md:h-[calc(100dvh-9.5rem)]" />

        {/* People, floating over the map. */}
        <div className="pointer-events-none absolute top-3 left-3 z-[1000] w-[min(18rem,calc(100%-1.5rem))]">
          <div className="pointer-events-auto rounded-xl border border-bezel bg-console/92 p-3 backdrop-blur">
            <div className="flex items-center gap-2 px-1">
              <PersonIcon size={16} className="text-sodium" />
              <span className="font-display text-base font-semibold tracking-wide">People</span>
              <span className="tabular ml-auto rounded-full bg-night px-2 text-sm text-phosphor">{tracks.length}</span>
            </div>
            {tracks.length === 0 ? (
              <p className="mt-2 px-1 text-sm text-haze">
                People appear here as calibrated cameras see them. Positions are anonymous and never stored.
              </p>
            ) : (
              <ul className="mt-2 max-h-64 space-y-0.5 overflow-y-auto">
                {tracks.map((track) => (
                  <li key={track.id}>
                    <button className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left text-sm hover:bg-console-raised"
                            onClick={() => map?.panTo([track.lat, track.lng])}>
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-night" style={{ background: trackColour(track.id) }} />
                      <span className="flex-1 truncate">{track.camera_ids.map(cameraName).join(", ")}</span>
                      <span className="tabular text-haze">{track.speed.toFixed(1)} m/s</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {data && data.calibrations.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-6 z-[1000] flex justify-center px-4">
            <p className="pointer-events-auto flex items-center gap-2 rounded-full border border-bezel bg-console/92 px-4 py-2 text-sm text-haze backdrop-blur">
              <MapIcon size={16} />No cameras are placed on the map yet. Use Place on map on the Cameras page.
            </p>
          </div>
        )}

        {isOperator && data && settingsOpen && (
          <div className="absolute top-3 right-3 z-[1000] w-[min(22rem,calc(100%-1.5rem))] animate-sheet">
            <SiteSettings map={map} data={data} onSaved={load} onClose={() => setSettingsOpen(false)} />
          </div>
        )}
      </div>
    </>
  );
}

/** Why nobody can appear on the map, when this computer can't follow people right now. */
function AiNotice() {
  const status = useAiStatus();
  if (!status) return null;
  let text: string | null = null;
  if (!status.running) text = "The AI engine isn't running, so nobody appears on the map until it starts.";
  else if (feature(status, "tracking")?.status === "off") text = `The live map is off. ${feature(status, "tracking")!.reason}`;
  else if (feature(status, "person_detection")?.status === "off") text = `The live map is off. ${feature(status, "person_detection")!.reason}`;
  return text ? <div className="mb-4"><Notice tone="warn">{text}</Notice></div> : null;
}
