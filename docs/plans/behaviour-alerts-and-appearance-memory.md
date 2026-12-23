# Plan: behaviour alerts, smarter alert routing, and appearance memory

## 1. Behaviour alerts (what triggers an alert)
- Admins draw zones and lines on a camera snapshot, in the same editor style as map calibration.
- Rule types: crossed a line (with direction), entered a zone, stayed in a zone longer than N minutes.
- Each rule has active hours (e.g. terrace 11pm–5am) and an importance: normal or urgent.
- The AI engine already tracks people; it checks each tracked person against the rules and sends one event per person per rule, not one per frame.
- New tables: `zones` (camera, polygon or line, rule type, hours, importance) and new event types `line_crossed`, `zone_entered`, `loitering`.

## 2. Who gets told (alert routing)
- Each user sets their own waking hours (several windows per day, e.g. 6am–11pm, plus a weekend set), replacing today's single window.
- Outside waking hours, normal alerts are held for a morning summary; urgent ones still go through.
- "Nearby" status per user, worked out from:
  - At home: their phone has the portal open on the home Wi-Fi in the last X minutes (the server sees a local address).
  - Location: optional, shared only while the app is open (browsers won't share it in the background). The distance to the camera comes from the map.
  - A manual "I'm on duty / away" switch, for guards and committee members.
- Routing per alert: nearby and awake users first. If no one acknowledges within N minutes, everyone eligible gets it.
- An "I'm on it" button on the alert, which is shown to the others and recorded in the audit log.
- The existing rights, camera access, cooldowns and channels (push, Telegram, ntfy, email) stay as they are.

## 3. Appearance memory (profiling with facts only)
- For each tracked person the AI notes:
  - Top and bottom clothing colour, as named colours (e.g. "dark blue", "white").
  - Carried items the current model already sees: backpack, handbag, suitcase, umbrella.
  - Cap, helmet or mask, which needs a small extra model, added as a separate step after a licence check.
  - Height as a band (e.g. "about 160–170 cm") and build as slim, medium or broad, using the ground scale from map calibration. These are only shown when the camera is calibrated.
- Never stored or guessed: skin colour, race, religion, age, gender, or any "suspicious" score. No columns exist for them.
- Saved as "sightings": time, camera, attributes and one cropped picture. Attributes never trigger alerts on their own.
- When a behaviour alert fires, the person's description is added to the message, e.g. "Person in dark blue top, black trousers, backpack, about 165–175 cm, on Terrace".
- The Events page gets a search by colour, item, height band, camera and time, plus "show this person's other sightings today".
- Sightings are deleted after a set time (default 30 days, set by the admin), and viewing them is recorded in the audit log.

## Order and testing
- Build in this order: zones and behaviour rules → routing and waking hours → appearance memory.
- Unit tests for the rule checks, routing choices and colour naming, then an end-to-end run with a recorded clip.

## Open questions
- Is presence through the home Wi-Fi plus a manual switch enough, or do you want location sharing in the first version?
- Default for the morning summary: one message at the end of waking hours, or nothing?
