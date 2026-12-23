# Decisions for the alerts and face constructor plans

Answers to the questions about `behaviour-alerts-and-appearance-memory.md` and `face-constructor.md`.

## Decided (2026-12-22)
- **Hardware:** setups will vary a lot. The software should adapt to the computer it runs on. A feature the setup can't support should be turned off.
- **Close by:** means within about 1 km of the site.
- **Turning off alerts:** users can switch alerts off, urgent ones included.

## Not answered yet (suggested defaults)
- **Who the users are:** one installation per society or chawl, with guards, committee and residents as user types. Residents see only cameras near their own wing or floor.
- **Escalation:** if no one taps "I'm on it", everyone gets the alert after 2 minutes. The admin can change this.
- **Overnight alerts:** held alerts come as one message at the start of waking hours.
- **How long sightings are kept:** 14 days by default. The admin can change this.
- **Face constructor, AI enhancement:** left out of the first version. Only real frames and the combined image.
- **Face constructor, where it can be started:** from recordings and alerts only at first.
- **Gate camera:** the setup guide recommends a camera at face height near the gate.

## Built with the suggested defaults (2026-12-23)
- **Sightings and face images** are kept 14 days by default; the Administrator can choose 1 to 90 days, keep a face image for an incident, or switch appearance memory off.
- **Face images** start from recordings and alerts' pictures only. There is no AI enhancement: only real frames and the merged image.
- **Cap, helmet and mask** are not noted yet: they need an extra model, and its licence has to be checked first.
