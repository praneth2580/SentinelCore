"use client";

import { useRef, useState, type PointerEvent } from "react";

export type NormalBox = [number, number, number, number];

/**
 * Lets someone draw a box over a picture or video by dragging. It covers exactly the part of
 * the element the picture fills (pictures are letterboxed to keep their shape), and reports
 * the box as fractions of the picture: left, top, right, bottom.
 */
export function BoxPicker({ media, onChange, box }:
  { media: { width: number; height: number; element: { width: number; height: number } }; box: NormalBox | null; onChange: (box: NormalBox | null) => void }) {
  const start = useRef<[number, number] | null>(null);
  const [dragging, setDragging] = useState(false);
  // Where the picture sits inside its element.
  const scale = Math.min(media.element.width / media.width, media.element.height / media.height);
  const w = media.width * scale, h = media.height * scale;
  const left = (media.element.width - w) / 2, top = (media.element.height - h) / 2;

  function point(e: PointerEvent<HTMLDivElement>): [number, number] {
    const rect = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)), Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))];
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const [x, y] = point(e);
    const [sx, sy] = start.current;
    onChange([Math.min(sx, x), Math.min(sy, y), Math.max(sx, x), Math.max(sy, y)]);
  }

  return (
    <div className="absolute z-10 cursor-crosshair touch-none select-none" style={{ left, top, width: w, height: h }}
         onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = point(e); setDragging(true); onChange(null); }}
         onPointerMove={move}
         onPointerUp={(e) => { move(e); start.current = null; setDragging(false); }}>
      {box ? (
        <div className="absolute rounded-sm border-2 border-sodium shadow-[0_0_0_9999px_rgb(0_0_0/0.45)]"
             style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%` }} />
      ) : !dragging && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/35">
          <p className="rounded-lg bg-night/85 px-3 py-2 text-sm text-phosphor">Drag a box around the person, from head to feet</p>
        </div>
      )}
    </div>
  );
}
