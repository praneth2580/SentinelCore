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

## AI descriptions of clothes (decided 2026-12-23)
- **Local AI runs in Ollama** with a small vision model (Qwen3-VL 2B Instruct by default, Apache 2.0), as an optional service with its cloud models off. Its address is a setting, so an Ollama elsewhere on the network works too.
- **Tested 2026-12-24:** asked to fill in a form, the 2B model copied its choices ("hat, sports shoes, phone" for everyone); asked for each kind of thing, it named one of each. Asked "Describe this person's clothes in one short sentence", it was right about tops and prints and invented little, so that is what the local model gets; external models still get the form. The "thinking" edition can't be switched off and answers nothing within the limit, so the Instruct edition is used. About 40–70 s per person on this 4-core computer, depending on cores.
- **What it describes:** garment type, print or logo, headwear and masks, shoes and carried items, besides colours. Answers outside fixed lists are dropped, so nothing about who someone is can be stored. (Cap, helmet, hood and "face covered" come from this; the separate model above isn't needed.)
- **External services** (OpenAI or any OpenAI-compatible one) get only the person's picture, small, with the face blurred.
- **External use is kept minimal:** only when the local model can't answer (off, unreachable, too slow, or no usable answer), once per person, people in alerts first, within a daily limit.
