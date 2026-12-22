"use client";

import "leaflet/dist/leaflet.css";
import L from "leaflet";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { ChevronLeftIcon, CloseIcon } from "@/components/icons";
import { Button, Card, EmptyState, ErrorText, Notice, PageHeader, SuccessText } from "@/components/ui";
import { api } from "@/lib/api";
import { LocalFrame, makeProjector, type Point } from "@/lib/geo";
import { pinIcon, textNode, tileLayer } from "@/lib/leaflet-helpers";
import type { Calibration, Camera, MapData } from "@/lib/types";

type Pair = { image: Point | null; map: Point | null };
const MAX_PAIRS = 20;
const GOOD_ERROR_METRES = 1;

const isComplete = (pair: Pair): pair is { image: Point; map: Point } => !!pair.image && !!pair.map;

export default function Calibrator({ cameraId }: { cameraId: string }) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const pointsLayerRef = useRef<L.LayerGroup | null>(null);
  const cursorRef = useRef<L.CircleMarker | null>(null);

  const [camera, setCamera] = useState<Camera | null>(null);
  const [mapData, setMapData] = useState<MapData | null>(null);
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [cameraPosition, setCameraPosition] = useState<Point | null>(null);
  const [placingCamera, setPlacingCamera] = useState(false);
  const [snapshotUrl, setSnapshotUrl] = useState("");
  const [snapshotError, setSnapshotError] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const frame = useMemo(
    () => (mapData?.settings ? new LocalFrame(mapData.settings.center_lat, mapData.settings.center_lng) : null),
    [mapData],
  );
  const complete = pairs.filter(isComplete);
  const projector = useMemo(
    () => (frame && complete.length >= 4
      ? makeProjector(complete.map((p) => p.image), complete.map((p) => p.map), frame)
      : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [frame, JSON.stringify(complete)],
  );
  const averageError = projector ? projector.errors.reduce((a, b) => a + b, 0) / projector.errors.length : null;

  const refreshSnapshot = useCallback(() => {
    setSnapshotError("");
    setSnapshotUrl(`/api/cameras/${cameraId}/snapshot?t=${Date.now()}`);
  }, [cameraId]);

  // Load the camera, map settings and any saved calibration.
  useEffect(() => {
    Promise.all([
      api<Camera[]>("/cameras"),
      api<MapData>("/map"),
      api<Calibration | null>(`/cameras/${cameraId}/calibration`),
    ])
      .then(([cameras, data, saved]) => {
        setCamera(cameras.find((c) => c.id === cameraId) ?? null);
        setMapData(data);
        if (saved) {
          setPairs(saved.image_points.map((image, i) => ({ image, map: saved.map_points[i] })));
          if (saved.camera_lat !== null && saved.camera_lng !== null) {
            setCameraPosition([saved.camera_lat, saved.camera_lng]);
          }
        }
      })
      .catch((err: Error) => setError(err.message));
    refreshSnapshot();
  }, [cameraId, refreshSnapshot]);

  // Create the map once the site is known.
  useEffect(() => {
    if (!mapData?.settings || !mapContainerRef.current) return;
    const { settings } = mapData;
    const instance = L.map(mapContainerRef.current, { maxZoom: 22 })
      .setView([settings.center_lat, settings.center_lng], Math.max(settings.zoom, 18));
    tileLayer(settings.tile_url, settings.tile_attribution).addTo(instance);
    pointsLayerRef.current = L.layerGroup().addTo(instance);
    cursorRef.current = L.circleMarker([0, 0], { radius: 6, color: "#0f1923", weight: 2.5, fillColor: "#f5a524", fillOpacity: 1 });
    setMap(instance);
    return () => {
      instance.remove();
      setMap(null);
    };
  }, [mapData]);

  /** Puts a point on one side, completing the open pair or starting a new one. */
  const addPoint = useCallback((side: "image" | "map", point: Point) => {
    setStatus("");
    setPairs((prev) => {
      const last = prev[prev.length - 1];
      if (last && !isComplete(last)) {
        // Fill the open pair's missing side, or move the side it already has.
        return [...prev.slice(0, -1), { ...last, [side]: point }];
      }
      if (prev.length >= MAX_PAIRS) return prev;
      return [...prev, { image: null, map: null, [side]: point }];
    });
  }, []);

  // Map clicks: place the camera, or add a calibration point.
  useEffect(() => {
    if (!map) return;
    const onClick = (event: L.LeafletMouseEvent) => {
      const point: Point = [event.latlng.lat, event.latlng.lng];
      if (placingCamera) {
        setCameraPosition(point);
        setPlacingCamera(false);
      } else {
        addPoint("map", point);
      }
    };
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [map, placingCamera, addPoint]);

  // Draw numbered, draggable map points and the camera.
  useEffect(() => {
    const layer = pointsLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    pairs.forEach((pair, index) => {
      if (!pair.map) return;
      L.marker(pair.map, { icon: pinIcon(String(index + 1), "calibration"), draggable: true })
        .on("dragend", (event) => {
          const { lat, lng } = (event.target as L.Marker).getLatLng();
          setPairs((prev) => prev.map((p, i) => (i === index ? { ...p, map: [lat, lng] } : p)));
        })
        .addTo(layer);
    });
    if (cameraPosition) {
      L.marker(cameraPosition, { icon: pinIcon("📷", "camera"), draggable: true })
        .bindTooltip(textNode("Camera position"))
        .on("dragend", (event) => {
          const { lat, lng } = (event.target as L.Marker).getLatLng();
          setCameraPosition([lat, lng]);
        })
        .addTo(layer);
    }
  }, [pairs, cameraPosition, map]);

  function imagePoint(event: MouseEvent<HTMLDivElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (v: number) => Math.min(Math.max(v, 0), 1);
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }

  // Hovering the snapshot shows where that spot lands on the map.
  function onImageMove(event: MouseEvent<HTMLDivElement>) {
    if (!map || !cursorRef.current) return;
    const target = projector?.project(imagePoint(event));
    if (target) cursorRef.current.setLatLng(target).addTo(map);
    else cursorRef.current.remove();
  }

  async function save() {
    setError("");
    setStatus("");
    try {
      await api(`/cameras/${cameraId}/calibration`, {
        method: "PUT",
        body: {
          image_points: complete.map((p) => p.image),
          map_points: complete.map((p) => p.map),
          camera_lat: cameraPosition?.[0] ?? null,
          camera_lng: cameraPosition?.[1] ?? null,
        },
      });
      setPairs(complete);
      setStatus("Saved. The AI engine picks it up within about 15 seconds.");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    setError("");
    try {
      await api(`/cameras/${cameraId}/calibration`, { method: "DELETE" });
      setPairs([]);
      setCameraPosition(null);
      setStatus("Calibration removed. This camera no longer feeds the map.");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (error && !mapData) return <ErrorText>{error}</ErrorText>;
  if (!mapData) return <p className="text-haze">Loading</p>;
  if (!mapData.settings) {
    return (
      <EmptyState title="Set the site location first"
                  action={<Link href="/map"><Button variant="primary">Open the map</Button></Link>}>
        Cameras are placed relative to your site. Open the map, zoom to your site and save it under Map settings.
      </EmptyState>
    );
  }

  const nextStep = (() => {
    const last = pairs[pairs.length - 1];
    if (placingCamera) return "Click the map where the camera is mounted.";
    if (last && !last.map) return `Now click the same spot on the map for point ${pairs.length}.`;
    if (last && !last.image) return `Now click the same spot on the snapshot for point ${pairs.length}.`;
    if (complete.length < 4) return `Click a spot on the ground in the snapshot, then the same spot on the map (${complete.length}/4 pairs).`;
    return "Hover over the snapshot: the dot on the map shows where that spot lands. Add more pairs to improve accuracy.";
  })();

  return (
    <main className="flex flex-col gap-4">
      <Link href="/cameras" className="-mb-2 inline-flex w-fit items-center gap-1 text-sm text-haze hover:text-phosphor">
        <ChevronLeftIcon size={16} />Cameras
      </Link>
      <PageHeader title={`Place ${camera?.name ?? "camera"} on the map`}
                  context="Match spots on the ground in the camera picture to the same spots on the map." />
      <div className="-mt-2"><Notice tone="warn"><span className="font-medium">Next:</span> {nextStep}</Notice></div>
      <p className="max-w-prose text-sm text-haze">
        Choose points on flat ground that are easy to find on both, such as path corners, kerb ends, drain covers or
        the bases of posts. Spread them across the area people walk in. Points on walls or above the ground make
        positions wrong.
      </p>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Camera snapshot">
          <div className="relative cursor-crosshair select-none" onClick={(e) => addPoint("image", imagePoint(e))}
               onMouseMove={onImageMove} onMouseLeave={() => cursorRef.current?.remove()}>
            {snapshotUrl && !snapshotError && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={snapshotUrl} alt={`Snapshot from ${camera?.name ?? "camera"}`} className="block w-full rounded-lg"
                   draggable={false}
                   onError={() => setSnapshotError("No snapshot yet. It appears once the AI engine is running and the camera is online.")} />
            )}
            {pairs.map((pair, index) => pair.image && (
              <span key={index}
                    className={`pointer-events-none absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 text-xs font-semibold ${
                      isComplete(pair) ? "border-night bg-sodium text-night" : "border-sodium bg-night/70 text-sodium"
                    }`}
                    style={{ left: `${pair.image[0] * 100}%`, top: `${pair.image[1] * 100}%` }}>
                {index + 1}
              </span>
            ))}
          </div>
          {snapshotError && (
            <div className="flex aspect-video items-center justify-center rounded-lg bg-black px-6 text-center text-sm text-haze">{snapshotError}</div>
          )}
          <Button className="mt-3" onClick={refreshSnapshot}>Refresh snapshot</Button>
        </Card>

        <Card title="Map">
          <div ref={mapContainerRef} className="map-night h-[480px] w-full overflow-hidden rounded-lg" />
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => setPlacingCamera((v) => !v)}>
              {placingCamera ? "Cancel" : cameraPosition ? "Move camera position" : "Place camera position"}
            </Button>
            <span className="self-center text-xs text-haze">Drag numbered points to fine-tune them.</span>
          </div>
        </Card>
      </div>

      <Card title="Point pairs">
        {pairs.length === 0 ? (
          <p className="text-sm text-haze">No points yet. Start by clicking a spot on the ground in the snapshot.</p>
        ) : (
          <ul className="flex flex-wrap gap-2 text-sm">
            {pairs.map((pair, index) => {
              const completeIndex = complete.indexOf(pair as { image: Point; map: Point });
              const pairError = projector && completeIndex >= 0 ? projector.errors[completeIndex] : null;
              return (
                <li key={index} className="flex items-center gap-2 rounded-lg border border-bezel bg-console-raised/50 py-1 pr-1 pl-2.5">
                  <span className="font-semibold">{index + 1}</span>
                  <span className={`tabular ${pairError === null ? "text-haze" : pairError > GOOD_ERROR_METRES ? "text-sodium" : "text-signal"}`}>
                    {!isComplete(pair) ? "incomplete" : pairError === null ? "ok" : `${pairError.toFixed(2)} m off`}
                  </span>
                  <button className="rounded p-1 text-haze hover:text-[#ff8d90]" aria-label={`Remove point ${index + 1}`}
                          onClick={() => setPairs((prev) => prev.filter((_, i) => i !== index))}><CloseIcon size={14} /></button>
                </li>
              );
            })}
          </ul>
        )}
        {complete.length >= 4 && !projector && (
          <p className="mt-3 text-sm text-sodium">These points can&apos;t be used: spread them out, not along one line.</p>
        )}
        {averageError !== null && (
          <p className={`tabular mt-3 text-sm ${averageError > GOOD_ERROR_METRES ? "text-sodium" : "text-signal"}`}>
            Average error {averageError.toFixed(2)} m.
            {averageError > GOOD_ERROR_METRES && " A point is probably misplaced or not on the ground; check the amber ones."}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={!projector} onClick={() => void save()}>Save calibration</Button>
          <Button variant="ghost" onClick={() => void remove()}>Remove from map</Button>
          <SuccessText>{status}</SuccessText>
          <ErrorText>{error}</ErrorText>
        </div>
      </Card>
    </main>
  );
}
