# Plan: face constructor (the best face image of one person from a clip)

## What it does
- On a recording or an alert, a user draws a box around a person and clicks "Build face".
- The AI engine follows that person through the clip, finds their face in every frame, and builds a face sheet:
  - The 3–5 best real frames of the face, each with camera and time. These are the evidence.
  - One combined image made by lining up the best frames and merging them. This uses only real pixels, so it is sharper than any single frame without inventing detail.
  - An optional "enhanced" image from a face restoration model. It is off by default and always labelled "AI-enhanced: details may be invented, not evidence". The original frames are always kept next to it.
- If no usable face exists (mask, helmet, back to the camera, face smaller than about 40 px, too dark), it says so and why, instead of showing a guess.

## How it works (AI engine)
- Read the clip from MediaMTX's playback server for that camera and time range. The server gives the engine a short-lived link.
- Follow the person from frame to frame: person boxes from the existing YOLOX model, linked by overlap and clothing colour, reusing the appearance memory work.
- Face detection and five landmarks with YuNet. It is built into OpenCV (MIT licence), so no new heavy dependency.
- Score each face on size, sharpness, how frontal it is (from landmark symmetry), brightness and how much it moves between frames.
- Line up the top faces to a standard five-point layout. Fine-align them with OpenCV's ECC method, then merge them with a weighted median, which keeps real detail and drops noise.
- Enhancement model, a separate step: pick one with a licence that allows this project's use, and run it only when asked.
- Never create a face from body, clothes or height data. With no face pixels, there is no face image.

## Server and portal
- Job queue: the request goes to the server, the AI engine picks it up, and the progress bar shows "Scanning frames 120/900".
- New table `face_sheets`: camera, time range, source box, chosen frames (time and quality score), image files, status and reason when it fails.
- The face sheet is shown on the event and the recording page, with download as images or a PDF that has the frame times. This connects to the police report pack idea.
- Optional later: "Save to a person" stores the face print in the existing `persons` and `face_embeddings` tables for future matching. It is never automatic.

## Rights, privacy and retention
- A new right, "Build face images", off for every user type except Administrator.
- Every build, view and download is written to the audit log.
- Face sheets follow the same automatic deletion period as sightings (default 30 days), and an admin can pin one to an incident to keep it.

## Order and testing
- Build in this order: follow the person and find faces → quality scoring and best frames → combined image → portal page and rights → optional enhancement.
- Unit tests for scoring, alignment and the person-following, using fixed test images.
- An end-to-end run with a recorded test clip of a consenting person, never real footage of others.

## Open questions
- Should a user also be able to start it from the live view, on the last 2 minutes, or only from recordings and alerts?
- Include the AI enhancement step at all, given that it can invent features?
