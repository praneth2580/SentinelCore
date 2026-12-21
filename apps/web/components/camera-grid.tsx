"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { mediamtxWebrtcUrl } from "@/lib/config";
import { useSocketEvent } from "@/lib/socket";
import type { Camera, CameraStatus } from "@/lib/types";
import { StatusDot } from "./ui";

// Media tokens last 12 hours; refresh well before so a player that reconnects still works.
const TOKEN_REFRESH_MS = 6 * 60 * 60 * 1000;

function liveUrl(camera: Camera): string {
  const query = new URLSearchParams({ st: camera.media_token ?? "", muted: "true", autoplay: "true" });
  return `${mediamtxWebrtcUrl()}/${camera.stream_path}/?${query}`;
}

export function CameraGrid() {
  const [cameras, setCameras] = useState<Camera[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Camera[]>("/cameras").then(setCameras).catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, TOKEN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useSocketEvent<{ id: string; status: CameraStatus }>("camera:status", ({ id, status }) => {
    setCameras((prev) => prev?.map((c) => (c.id === id ? { ...c, status } : c)) ?? prev);
  });

  if (error) return <p className="text-red-400">Could not load cameras: {error}</p>;
  if (!cameras) return <p className="text-neutral-400">Loading cameras…</p>;
  if (cameras.length === 0) {
    return <p className="text-neutral-400">No cameras yet. An operator can add them on the Cameras page.</p>;
  }

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cameras.map((camera) => (
        <figure key={camera.id} className="overflow-hidden rounded-lg border border-neutral-800 bg-black">
          {camera.enabled ? (
            // MediaMTX's built-in WebRTC player; MediaMTX checks the media token with the backend.
            <iframe
              key={camera.media_token}
              src={liveUrl(camera)}
              title={camera.name}
              className="aspect-video w-full"
              allow="autoplay; fullscreen"
            />
          ) : (
            <div className="flex aspect-video items-center justify-center text-sm text-neutral-500">Disabled</div>
          )}
          <figcaption className="flex items-center justify-between px-3 py-2 text-sm">
            <span>{camera.name}</span>
            <span className="flex items-center gap-2 text-neutral-400">
              <StatusDot status={camera.status} /> {camera.status}
            </span>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
