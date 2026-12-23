"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type RefObject } from "react";
import { requestFaceSheet } from "@/lib/faces";
import { BoxPicker, type NormalBox } from "./box-picker";
import { Button } from "./ui";

type Media = HTMLVideoElement | HTMLImageElement;

function naturalSize(el: Media): { width: number; height: number } | null {
  const width = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
  const height = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
  return width && height ? { width, height } : null;
}

/**
 * Drawing a box around someone on a paused recording or an alert's picture, then starting a
 * face image of them. Place it inside the positioned element that holds the picture.
 */
export function FacePick({ mediaRef, cameraId, at, eventId, onCancel }:
  { mediaRef: RefObject<Media | null>; cameraId: string; at: Date; eventId?: string; onCancel: () => void }) {
  const router = useRouter();
  const [box, setBox] = useState<NormalBox | null>(null);
  const [size, setSize] = useState<{ width: number; height: number; element: { width: number; height: number } } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    const measure = () => {
      const natural = naturalSize(el);
      if (natural) setSize({ ...natural, element: { width: el.clientWidth, height: el.clientHeight } });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // The picture's own size is known only once it has loaded.
    el.addEventListener("loadedmetadata", measure);
    el.addEventListener("load", measure);
    return () => {
      observer.disconnect();
      el.removeEventListener("loadedmetadata", measure);
      el.removeEventListener("load", measure);
    };
  }, [mediaRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  async function build() {
    if (!box) return;
    setBusy(true);
    setError("");
    try {
      const sheet = await requestFaceSheet(cameraId, at, box, eventId);
      router.push(`/people/faces/${sheet.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const small = box && (box[2] - box[0] < 0.01 || box[3] - box[1] < 0.02);
  return (
    <>
      {size && <BoxPicker media={size} box={box} onChange={setBox} />}
      <div className="absolute inset-x-0 bottom-0 z-20 flex flex-wrap items-center gap-2 bg-night/90 px-3 py-2.5 text-sm">
        <span className="mr-auto text-haze">
          {error ? <span className="text-[#ff8d90]">{error}</span>
            : box && !small ? "Face images use the 8 seconds before and after this moment."
            : "Drag a box around the person whose face you want."}
        </span>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button size="sm" variant="primary" onClick={build} disabled={!box || !!small || busy}>
          {busy ? "Starting…" : "Build face image"}
        </Button>
      </div>
    </>
  );
}
