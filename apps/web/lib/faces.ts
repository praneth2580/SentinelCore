import { api } from "./api";
import type { FaceSheet } from "./types";

// What each outcome of a face image means, in the portal's words (the server's PDF has its own).
export const FACE_REASONS: Record<string, { title: string; help: string }> = {
  no_recording: { title: "There's no recording at that time", help: "Face images are built from recordings. Check that this camera was recording then." },
  no_person: { title: "No person in the box you drew", help: "Draw the box around the whole person, from head to feet, and try again." },
  no_face: { title: "No usable face", help: "The person faces away from the camera the whole time, or their face is covered (mask, helmet, hood)." },
  face_too_small: { title: "The face is too small in this camera's picture", help: "Faces narrower than 40 pixels don't hold enough detail. A camera at face height near the gate gives much better faces." },
  too_dark: { title: "Too dark to make out a face", help: "More light where people walk, or a camera with better night vision, would help." },
  few_faces: { title: "Fewer than 3 good frames", help: "There's no combined image, but the frames below are real and usable." },
  error: { title: "Something went wrong while building it", help: "Try again. If it keeps happening, the AI engine's log says why." },
  interrupted: { title: "The AI engine stopped while building it", help: "Try again once the engine is running." },
};

/** What the engine is doing now, such as "Looking for the person (45 of 160 frames)". */
export function progressText(sheet: Pick<FaceSheet, "status" | "stage" | "progress_done" | "progress_total" | "waiting_before">): string {
  if (sheet.status === "queued") {
    return sheet.waiting_before > 0
      ? `Waiting for ${sheet.waiting_before} other face ${sheet.waiting_before === 1 ? "image" : "images"} to finish`
      : "Waiting for the recording to be saved";
  }
  const of = sheet.progress_total ? ` (${sheet.progress_done} of ${sheet.progress_total} frames)` : "";
  switch (sheet.stage) {
    case "people": return `Looking for the person${of}`;
    case "faces": return `Finding their face${of}`;
    case "combining": return "Putting the images together";
    default: return "Getting the recording";
  }
}

export async function requestFaceSheet(cameraId: string, at: Date, box: [number, number, number, number],
                                       eventId?: string): Promise<FaceSheet> {
  return api<FaceSheet>("/face-sheets", { method: "POST", body: { camera_id: cameraId, at: at.toISOString(), box, event_id: eventId } });
}
