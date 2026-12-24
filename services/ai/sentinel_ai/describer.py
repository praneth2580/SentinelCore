"""Clothing descriptions from a vision AI model: the local one first, an external one only if needed.

Once per sighting, the clearest picture of the person goes to a vision model that answers which
clothes and items it sees, from fixed lists (garment, pattern, headwear, shoes, carried items).
Answers outside the lists are dropped, so nothing about who someone is (skin, age, gender, body)
can be stored, whatever a model writes.

Both kinds of service speak the same "chat completions" format: a local Ollama (it stays in the
house) and, if the Administrator adds a key, an external one such as OpenAI. The external one is
used as little as possible:
- only when the local model is off, unreachable, too slow for this computer, or couldn't answer;
- once per sighting at most, people in alerts first, within a daily limit the server keeps;
- with the person's face blurred, and the picture small (a few hundred pixels, low detail).
"""

import base64
import heapq
import itertools
import json
import logging
import re
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

import cv2
import httpx
import numpy as np

log = logging.getLogger(__name__)

COLOURS = ("black", "dark grey", "grey", "white", "beige", "brown", "red", "dark red", "orange",
           "yellow", "green", "dark green", "teal", "blue", "dark blue", "purple", "pink")
TOP_TYPES = ("t-shirt", "shirt", "polo shirt", "hoodie", "sweater", "jacket", "coat", "vest", "kurta", "saree",
             "dress", "uniform")
PATTERNS = ("plain", "graphic print", "logo", "stripes", "checks", "pattern")
BOTTOM_TYPES = ("jeans", "trousers", "shorts", "track pants", "skirt", "leggings", "dhoti")
HEADWEAR = ("cap", "helmet", "hat", "hood")
SHOES = ("slippers", "sandals", "sports shoes", "formal shoes", "boots", "barefoot")
ITEMS = ("backpack", "handbag", "suitcase", "umbrella", "phone", "plastic bag", "parcel", "tool")


def _choices(values) -> str:
    return "|".join(values)


# Short on purpose: every word is processed for every person, on the processor.
PROMPT = f"""Security camera picture of one person. Reply with only this JSON about their clothes and what \
they carry. Use null for anything not clearly visible; never guess. Don't describe the person \
themselves (body, skin, hair, age, gender).
{{"top_colour":C,"top_type":"{_choices(TOP_TYPES)}","top_pattern":"{_choices(PATTERNS)}",\
"bottom_colour":C,"bottom_type":"{_choices(BOTTOM_TYPES)}","headwear":"{_choices(HEADWEAR)}",\
"face_covered":true|false,"shoes":"{_choices(SHOES)}","items":["{_choices(ITEMS)}"]}}
C is one of: {_choices(COLOURS)}"""

# Small local models describe a picture far better in a plain sentence than by filling in a form
# (asked for the form, they copy its choices: "hat, sports shoes, phone" for everyone). The
# sentence is read for known words only, by read_sentence(), and never stored.
# Asked for each kind of thing (headwear, shoes, bags), small models name one of each whether it's
# there or not; asked plainly, they mention what stands out and invent far less. Bags come from
# the engine's own detector, which is more reliable for them.
SENTENCE_PROMPT = "Describe this person's clothes in one short sentence."

ONE_OF = {"top_colour": COLOURS, "top_type": TOP_TYPES, "top_pattern": PATTERNS, "bottom_colour": COLOURS,
          "bottom_type": BOTTOM_TYPES, "headwear": HEADWEAR, "shoes": SHOES}


def parse_description(text: str) -> dict | None:
    """The model's answer kept to the lists; None if it isn't a usable answer."""
    text = re.sub(r"<think>.*?</think>", "", text or "", flags=re.S)
    match = re.search(r"\{.*\}", text, flags=re.S)
    if not match:
        return None
    try:
        raw = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    for key, allowed in ONE_OF.items():
        value = raw.get(key)
        value = value.strip().lower() if isinstance(value, str) else None
        out[key] = value if value in allowed else None
    out["face_covered"] = raw.get("face_covered") is True
    items = raw.get("items")
    out["items"] = sorted({i.strip().lower() for i in items if isinstance(i, str)} & set(ITEMS)) \
        if isinstance(items, list) else []
    # Nothing at all recognised is a failed answer, not a description.
    if not any(out[k] for k in ONE_OF) and not out["items"]:
        return None
    return out


# ---- reading a plain sentence ----

_COLOUR_WORDS = {
    "black": "black", "white": "white", "grey": "grey", "gray": "grey", "silver": "grey", "beige": "beige",
    "cream": "beige", "khaki": "beige", "tan": "beige", "off-white": "white", "brown": "brown", "red": "red",
    "maroon": "dark red", "burgundy": "dark red", "orange": "orange", "yellow": "yellow", "mustard": "yellow",
    "green": "green", "olive": "dark green", "teal": "teal", "turquoise": "teal", "blue": "blue",
    "navy": "dark blue", "purple": "purple", "violet": "purple", "pink": "pink",
}
# Longer phrases first, so "t-shirt" isn't read as "shirt" nor "track pants" as "pants".
_TOPS = [("polo shirt", "polo shirt"), ("t-shirt", "t-shirt"), ("tshirt", "t-shirt"), ("tee", "t-shirt"),
         ("sweatshirt", "sweater"), ("hoodie", "hoodie"), ("hooded", "hoodie"), ("sweater", "sweater"),
         ("jumper", "sweater"), ("cardigan", "sweater"), ("jacket", "jacket"), ("blazer", "jacket"),
         ("raincoat", "coat"), ("coat", "coat"), ("tank top", "vest"), ("vest", "vest"), ("kurta", "kurta"),
         ("kurti", "kurta"), ("saree", "saree"), ("sari", "saree"), ("dress", "dress"), ("uniform", "uniform"),
         ("polo", "polo shirt"), ("blouse", "shirt"), ("shirt", "shirt"), ("top", None)]
_BOTTOMS = [("track pants", "track pants"), ("sweatpants", "track pants"), ("joggers", "track pants"),
            ("jeans", "jeans"), ("denim", "jeans"), ("trousers", "trousers"), ("pants", "trousers"),
            ("slacks", "trousers"), ("chinos", "trousers"), ("shorts", "shorts"), ("skirt", "skirt"),
            ("leggings", "leggings"), ("dhoti", "dhoti"), ("lungi", "dhoti")]
_PATTERN_WORDS = [("plaid", "checks"), ("checkered", "checks"), ("chequered", "checks"), ("checked", "checks"),
                  ("tartan", "checks"), ("striped", "stripes"), ("stripes", "stripes"), ("logo", "logo"),
                  ("graphic", "graphic print"), ("print", "graphic print"), ("character", "graphic print"),
                  ("floral", "pattern"), ("patterned", "pattern"), ("pattern", "pattern"), ("plain", "plain"),
                  ("solid", "plain")]
_HEADWEAR = [("helmet", "helmet"), ("cap", "cap"), ("hat", "hat"), ("hood up", "hood"), ("hood", "hood")]
_SHOES = [("flip-flops", "slippers"), ("flip flops", "slippers"), ("slippers", "slippers"),
          ("chappals", "slippers"), ("sandals", "sandals"), ("sneakers", "sports shoes"),
          ("trainers", "sports shoes"), ("sports shoes", "sports shoes"), ("running shoes", "sports shoes"),
          ("formal shoes", "formal shoes"), ("leather shoes", "formal shoes"), ("dress shoes", "formal shoes"),
          ("boots", "boots"), ("barefoot", "barefoot")]
# A plain "bag" could be anything, so only named kinds count.
_ITEMS = [("backpack", "backpack"), ("rucksack", "backpack"), ("handbag", "handbag"), ("purse", "handbag"),
          ("suitcase", "suitcase"), ("luggage", "suitcase"), ("umbrella", "umbrella"), ("phone", "phone"),
          ("mobile", "phone"), ("plastic bag", "plastic bag"), ("carry bag", "plastic bag"), ("parcel", "parcel"),
          ("package", "parcel"), ("box", "parcel"), ("hammer", "tool"), ("screwdriver", "tool"),
          ("crowbar", "tool"), ("tool", "tool")]
_FACE_COVERED = re.compile(r"\b(mask|masked|balaclava|face (is )?covered|covering (his|her|their) face)\b")
_SEVERAL = re.compile(r"\b(foreground|background|another person|other person|two people|people)\b")


def _find(clause: str, table) -> tuple[int, str | None] | None:
    """The first phrase of the table in the clause: (where, meaning)."""
    for phrase, meaning in table:
        match = re.search(rf"(?<![\w-]){re.escape(phrase)}(?![\w-])", clause)
        if match:
            return match.start(), meaning
    return None


def _colour_before(clause: str, at: int) -> str | None:
    """The colour named just before a garment ("a dark blue short-sleeved shirt")."""
    words = re.findall(r"[a-z]+(?:-[a-z]+)*", clause[:at])[-4:]
    for i in range(len(words) - 1, -1, -1):
        word = words[i].removesuffix("-coloured").removesuffix("-colored").removesuffix("ish")
        colour = _COLOUR_WORDS.get(word)
        if colour:
            dark = i > 0 and words[i - 1] in ("dark", "deep", "navy") or word == "navy"
            if dark and f"dark {colour}" in COLOURS:
                return f"dark {colour}"
            return "dark grey" if dark and colour == "grey" else colour
    return None


def read_sentence(text: str, legs_visible: bool = True) -> dict | None:
    """What a plain description says about clothes, kept to the lists; None if it says nothing usable.

    The sentence itself is thrown away: only the listed words found in it are kept.
    """
    text = re.sub(r"<think>.*?</think>", "", text or "", flags=re.S).strip().lower()
    if not text or _SEVERAL.search(text):
        return None  # about more than one person: which is which isn't certain
    out: dict[str, Any] = {k: None for k in ONE_OF}
    out["face_covered"] = bool(_FACE_COVERED.search(text))
    items = set()
    for clause in re.split(r",|;|\.|\band\b|\bwith\b(?=[^,]*\b(?:shoes|sneakers|boots|sandals|bag|backpack)\b)", text):
        top, bottom = _find(clause, _TOPS), _find(clause, _BOTTOMS)
        if top and not out["top_type"] and not out["top_colour"] and (not bottom or top[0] <= bottom[0]):
            out["top_type"], out["top_colour"] = top[1], _colour_before(clause, top[0])
            pattern = _find(clause, _PATTERN_WORDS)
            out["top_pattern"] = pattern[1] if pattern else None
        elif bottom and not out["bottom_type"]:
            out["bottom_type"], out["bottom_colour"] = bottom[1], _colour_before(clause, bottom[0])
        elif out["top_type"] and not out["top_pattern"] and not bottom:
            # "a black T-shirt with a white graphic print": the print comes in the next clause.
            pattern = _find(clause, _PATTERN_WORDS)
            if pattern and not _find(clause, _HEADWEAR) and not _find(clause, _SHOES):
                out["top_pattern"] = pattern[1]
        headwear = _find(clause, _HEADWEAR)
        if headwear and not out["headwear"]:
            out["headwear"] = headwear[1]
        shoes = _find(clause, _SHOES)
        if shoes and not out["shoes"]:
            out["shoes"] = shoes[1]
        for phrase, meaning in _ITEMS:
            if re.search(rf"(?<![\w-]){re.escape(phrase)}(?![\w-])", clause):
                items.add(meaning)
    out["items"] = sorted(items)
    return guard(out, legs_visible)


def guard(description: dict | None, legs_visible: bool) -> dict | None:
    """Drops what can't be in the picture: bottoms and shoes when the legs are out of view."""
    if description is None:
        return None
    if not legs_visible:
        description = {**description, "bottom_colour": None, "bottom_type": None, "shoes": None}
    if not any(description[k] for k in ONE_OF) and not description["items"] and not description["face_covered"]:
        return None
    return description


def shrink(jpeg: bytes, max_side: int = 384, quality: int = 80) -> bytes:
    """The picture at most max_side pixels on its longer side: fewer tokens, quicker answers."""
    image = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return jpeg
    h, w = image.shape[:2]
    if max(h, w) > max_side:
        scale = max_side / max(h, w)
        image = cv2.resize(image, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
    ok, out = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, quality])
    return out.tobytes() if ok else jpeg


def blur_faces(jpeg: bytes, find_faces: Callable | None) -> bytes | None:
    """The picture with every face blurred beyond recognition, for sending outside the house.

    Without a face finder, or if no face is found (turned away, too small), the top quarter of
    the picture, where the head is, is blurred instead. None if the picture can't be read.
    """
    image = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return None
    h, w = image.shape[:2]
    areas = []
    if find_faces is not None:
        for (fx, fy, fw, fh), _landmarks, _score in find_faces(image):
            mx, my = fw * 0.35, fh * 0.35
            areas.append((int(fx - mx), int(fy - my), int(fx + fw + mx), int(fy + fh + my)))
    if not areas:
        areas.append((0, 0, w, max(1, h // 4)))
    for x1, y1, x2, y2 in areas:
        x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
        if x2 - x1 < 2 or y2 - y1 < 2:
            continue
        patch = image[y1:y2, x1:x2]
        # Pixelate, then blur: no detail survives either step.
        small = cv2.resize(patch, (max(1, (x2 - x1) // 12), max(1, (y2 - y1) // 12)), interpolation=cv2.INTER_AREA)
        patch = cv2.resize(small, (x2 - x1, y2 - y1), interpolation=cv2.INTER_NEAREST)
        image[y1:y2, x1:x2] = cv2.GaussianBlur(patch, (0, 0), max(3.0, (x2 - x1) / 8))
    ok, out = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return out.tobytes() if ok else None


class VisionClient:
    """One question with a picture to a service with an OpenAI-style chat completions API."""

    def __init__(self, http: httpx.Client | None = None) -> None:
        self._http = http or httpx.Client()

    def ask(self, base_url: str, model: str, api_key: str | None, jpeg: bytes, timeout: float,
            low_detail: bool = False, prompt: str = PROMPT, max_tokens: int = 200) -> str:
        image = {"url": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()}
        if low_detail:
            image["detail"] = "low"  # a fixed, small number of tokens per picture
        body = {
            "model": model,
            "temperature": 0,
            "max_tokens": max_tokens,
            "messages": [{"role": "user", "content": [{"type": "text", "text": prompt},
                                                      {"type": "image_url", "image_url": image}]}],
        }
        headers = {"authorization": f"Bearer {api_key}"} if api_key else {}
        response = self._http.post(base_url.rstrip("/") + "/chat/completions", json=body, headers=headers,
                                   timeout=timeout)
        response.raise_for_status()
        return response.json()["choices"][0]["message"]["content"] or ""

    def models(self, base_url: str, api_key: str | None, timeout: float = 5.0) -> list[str]:
        headers = {"authorization": f"Bearer {api_key}"} if api_key else {}
        response = self._http.get(base_url.rstrip("/") + "/models", headers=headers, timeout=timeout)
        response.raise_for_status()
        return [m.get("id", "") for m in response.json().get("data", [])]


@dataclass
class Request:
    camera_id: str
    track_id: str
    first_seen: float
    crop: bytes
    alert: bool = False  # the person is in an alert: described first
    legs_visible: bool = True  # False when the picture shows only their head and shoulders

    @property
    def key(self) -> dict:
        return {"camera_id": self.camera_id, "track_id": self.track_id, "first_seen": self.first_seen}


@dataclass
class Settings:
    local_enabled: bool = False
    local_url: str = ""
    local_model: str = ""
    external_enabled: bool = False
    external_url: str = ""
    external_model: str = ""
    external_key: str | None = None

    @classmethod
    def from_dict(cls, d: dict | None) -> "Settings":
        d = d or {}
        return cls(local_enabled=bool(d.get("local_enabled")), local_url=str(d.get("local_url") or ""),
                   local_model=str(d.get("local_model") or ""), external_enabled=bool(d.get("external_enabled")),
                   external_url=str(d.get("external_url") or ""), external_model=str(d.get("external_model") or ""),
                   external_key=d.get("external_key") or None)

    @property
    def local_set(self) -> bool:
        return self.local_enabled and bool(self.local_url and self.local_model)

    @property
    def external_set(self) -> bool:
        return self.external_enabled and bool(self.external_url and self.external_model and self.external_key)


LOCAL_TIMEOUT = 180.0     # the first answer includes loading the model into memory
EXTERNAL_TIMEOUT = 45.0
TOO_SLOW = 90.0           # seconds per answer above which this computer can't keep up locally
MAX_WAITING = 30          # sightings waiting; beyond this the oldest ordinary ones keep basic colours
CHECK_EVERY = 60.0        # how often the local service's state is looked at again


class Describer(threading.Thread):
    """Describes sightings one at a time, in the background."""

    def __init__(self, backend, client: VisionClient | None = None, find_faces: Callable | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        super().__init__(name="describer", daemon=True)
        self._backend = backend
        self._client = client or VisionClient()
        self._find_faces = find_faces
        self._clock = clock
        self._settings = Settings()
        self._lock = threading.Condition()
        self._waiting: list[tuple[int, int, Request]] = []  # (0 for alerts else 1, order, request)
        self._order = itertools.count()
        self._stop = threading.Event()
        self.local_state = "off"        # off | ready | unreachable | model_missing | too_slow
        self._local_checked_at = -1e9
        self.local_seconds: float | None = None  # average time per local answer
        self.counts = {"local": 0, "external": 0, "failed": 0, "dropped": 0}

    # ---- settings and state ----

    def configure(self, settings: Settings) -> None:
        with self._lock:
            if settings != self._settings:
                local_changed = (settings.local_url, settings.local_model, settings.local_enabled) != \
                    (self._settings.local_url, self._settings.local_model, self._settings.local_enabled)
                self._settings = settings
                if local_changed:
                    self._local_checked_at = -1e9
                    self.local_seconds = None
                self._lock.notify_all()

    @property
    def active(self) -> bool:
        s = self._settings
        return s.local_set or s.external_set

    def _check_local(self) -> None:
        s = self._settings
        if not s.local_set:
            self.local_state = "off"
            return
        if self._clock() - self._local_checked_at < CHECK_EVERY:
            return
        self._local_checked_at = self._clock()
        try:
            models = self._client.models(s.local_url, None)
        except Exception:
            self.local_state = "unreachable"
            return
        wanted = s.local_model if ":" in s.local_model else s.local_model + ":latest"
        if s.local_model not in models and wanted not in models:
            self.local_state = "model_missing"
        elif self.local_seconds is not None and self.local_seconds > TOO_SLOW:
            self.local_state = "too_slow"
        else:
            self.local_state = "ready"

    def refresh(self) -> None:
        """Looks at the local service's state (at most once a minute), for the AI page."""
        try:
            self._check_local()
        except Exception:
            log.exception("checking the local AI service failed")

    def feature(self) -> dict:
        """This feature's line on the AI page."""
        s = self._settings
        external = " An external service is set up for when the local model can't answer." if s.external_set else ""
        if not s.local_set and not s.external_set:
            return {"key": "ai_description", "status": "off",
                    "reason": "No AI model is set up for describing clothes: only colours and bags are noted."}
        if self.local_state == "ready":
            speed = f" About {self.local_seconds:.0f} s per person on this computer." if self.local_seconds else ""
            return {"key": "ai_description", "status": "on",
                    "reason": f"The local AI model describes what each person wore.{speed}{external}"}
        reasons = {
            "off": "The local AI model is off.",
            "unreachable": "The local AI service can't be reached.",
            "model_missing": f"The local AI model ({s.local_model}) isn't downloaded yet.",
            "too_slow": "The local AI model is too slow on this computer to keep up.",
        }
        reason = reasons.get(self.local_state, "")
        if s.external_set:
            return {"key": "ai_description", "status": "on",
                    "reason": f"{reason} The external service describes clothes instead (faces blurred, "
                              "within the daily limit)."}
        return {"key": "ai_description", "status": "setup", "reason": reason}

    # ---- queue ----

    def submit(self, request: Request) -> None:
        if not self.active:
            return
        with self._lock:
            heapq.heappush(self._waiting, (0 if request.alert else 1, next(self._order), request))
            while len(self._waiting) > MAX_WAITING:
                # The computer can't keep up: the oldest ordinary sighting keeps its basic colours.
                ordinary = [w for w in self._waiting if w[0] == 1]
                if not ordinary:
                    break
                self._waiting.remove(min(ordinary, key=lambda w: w[1]))
                heapq.heapify(self._waiting)
                self.counts["dropped"] += 1
            self._lock.notify_all()

    @property
    def waiting(self) -> int:
        return len(self._waiting)

    def stop(self) -> None:
        self._stop.set()
        with self._lock:
            self._lock.notify_all()

    def run(self) -> None:
        while not self._stop.is_set():
            with self._lock:
                while not self._waiting and not self._stop.is_set():
                    self._lock.wait(5)
                if self._stop.is_set():
                    return
                _, _, request = heapq.heappop(self._waiting)
            try:
                self.describe(request)
            except Exception:
                log.exception("describing a sighting failed")

    # ---- one sighting ----

    def describe(self, request: Request) -> str | None:
        """Describes one sighting and saves the answer; returns who answered (local/external)."""
        self._check_local()
        s = self._settings
        if self.local_state == "ready":
            description = self._ask_local(request)
            if description is not None:
                return self._save(request, description, "local")
        if s.external_set:
            description = self._ask_external(request)
            if description is not None:
                return self._save(request, description, "external")
        self.counts["failed"] += 1
        return None

    def _ask_local(self, request: Request) -> dict | None:
        s = self._settings
        started = self._clock()
        try:
            answer = self._client.ask(s.local_url, s.local_model, None, shrink(request.crop), LOCAL_TIMEOUT,
                                      prompt=SENTENCE_PROMPT, max_tokens=80)
        except Exception as exc:
            log.warning("the local AI model didn't answer: %s", exc)
            self._local_checked_at = -1e9  # look at its state again before the next one
            return None
        seconds = self._clock() - started
        self.local_seconds = seconds if self.local_seconds is None else 0.7 * self.local_seconds + 0.3 * seconds
        if self.local_seconds > TOO_SLOW:
            self.local_state = "too_slow"
        return read_sentence(answer, request.legs_visible)

    def _ask_external(self, request: Request) -> dict | None:
        s = self._settings
        picture = blur_faces(shrink(request.crop, 384), self._find_faces)
        if picture is None:
            return None
        try:
            if not self._backend.use_external_description():
                return None  # today's limit is reached
        except Exception as exc:
            log.warning("couldn't check the external AI limit: %s", exc)
            return None
        try:
            answer = self._client.ask(s.external_url, s.external_model, s.external_key, picture, EXTERNAL_TIMEOUT,
                                      low_detail=True)
        except Exception as exc:
            # The address can carry a key in rare setups: only the kind of error is logged.
            log.warning("the external AI service didn't answer (%s)", type(exc).__name__)
            return None
        return guard(parse_description(answer), request.legs_visible)

    def _save(self, request: Request, description: dict, by: str) -> str:
        self._backend.post_description({**request.key, **description, "by": by,
                                        "legs_visible": request.legs_visible})
        self.counts[by] += 1
        return by
