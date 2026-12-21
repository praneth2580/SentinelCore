"use client";

import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, ErrorText, Field, Input } from "@/components/ui";
import { api } from "@/lib/api";
import { hasRole, useAuth } from "@/lib/auth";
import { convexHull, type Point } from "@/lib/geo";
import {
  DEFAULT_ATTRIBUTION, DEFAULT_TILE_URL, pinIcon, textNode, tileLayer, trackColour,
} from "@/lib/leaflet-helpers";
import { useSocketEvent } from "@/lib/socket";
import type { Camera, MapData, Track } from "@/lib/types";

const TRAIL_POINTS = 40;        // ~8 seconds at 5 updates per second
const STALE_AFTER_MS = 5000;    // clear the map if the AI engine goes quiet

type TrackShape = { dot: L.CircleMarker; trail: L.Polyline };

function SiteSettings({ map, data, onSaved }: { map: L.Map | null; data: MapData; onSaved: () => void }) {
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
      setSaved("Saved.");
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card title="Map settings">
      <div className="flex flex-col gap-3">
        <p className="text-sm text-neutral-400">
          Pan and zoom the map to your site, then save. The current view becomes the site location and
          the view the map opens with.
        </p>
        <Field label="Tile server URL (leave empty for OpenStreetMap)">
          <Input value={tileUrl} onChange={(e) => setTileUrl(e.target.value)}
                 placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
        </Field>
        <Field label="Attribution">
          <Input value={attribution} onChange={(e) => setAttribution(e.target.value)}
                 placeholder="© OpenStreetMap contributors" />
        </Field>
        <Button variant="primary" onClick={() => void save()}>Use this view as the site location</Button>
        {saved && <p className="text-sm text-green-400">{saved}</p>}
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
    const instance = L.map(containerRef.current!, { maxZoom: 22, zoomControl: true }).setView([20, 0], 2);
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
        color: "#0ea5e9", weight: 1, fillOpacity: 0.08, interactive: true,
      }).bindTooltip(textNode(`${name}: calibrated area`)).addTo(layer);
      if (calibration.camera_lat !== null && calibration.camera_lng !== null) {
        L.marker([calibration.camera_lat, calibration.camera_lng], { icon: pinIcon("📷", "camera") })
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
          trail: L.polyline([], { color: colour, weight: 3, opacity: 0.6 }).addTo(layer),
          dot: L.circleMarker(position, { radius: 7, color: "#fff", weight: 2, fillColor: colour, fillOpacity: 1 })
            .addTo(layer),
        };
        shapesRef.current.set(track.id, shape);
      }
      shape.dot.setLatLng(position);
      shape.dot.bindTooltip(textNode(
        `Person · ${track.speed.toFixed(1)} m/s · ${track.camera_ids.map(cameraName).join(", ")}`,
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

  const isOperator = hasRole(user, "operator");

  return (
    <main className="flex flex-col gap-4 lg:flex-row">
      <section className="flex-1">
        {data && !data.settings && (
          <p className="mb-3 rounded-md border border-amber-700 bg-amber-950 px-3 py-2 text-sm text-amber-200">
            The map isn&apos;t set up yet.{" "}
            {isOperator ? "Zoom to your site and save it under Map settings." : "Ask an operator to set it up."}
          </p>
        )}
        <div ref={containerRef} className="h-[70vh] w-full overflow-hidden rounded-lg border border-neutral-800" />
        <ErrorText>{error}</ErrorText>
      </section>
      <aside className="flex w-full flex-col gap-4 lg:w-80">
        <Card title={`People on the map: ${tracks.length}`}>
          {tracks.length === 0 ? (
            <p className="text-sm text-neutral-500">
              Nobody is being tracked right now. People appear here when calibrated cameras see them.
            </p>
          ) : (
            <ul className="space-y-1 text-sm">
              {tracks.map((track) => (
                <li key={track.id}>
                  <button className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-neutral-900"
                          onClick={() => map?.panTo([track.lat, track.lng])}>
                    <span className="inline-block h-3 w-3 rounded-full" style={{ background: trackColour(track.id) }} />
                    <span className="flex-1 text-neutral-300">{track.camera_ids.map(cameraName).join(", ")}</span>
                    <span className="text-neutral-500">{track.speed.toFixed(1)} m/s</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-neutral-500">
            Tracks are anonymous and live only; positions are not stored.
          </p>
        </Card>
        {isOperator && data && <SiteSettings map={map} data={data} onSaved={load} />}
      </aside>
    </main>
  );
}
