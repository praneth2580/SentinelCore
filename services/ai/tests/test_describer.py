import json
import unittest

import cv2
import numpy as np

from sentinel_ai.describer import (MAX_WAITING, PROMPT, SENTENCE_PROMPT, Describer, Request, Settings, blur_faces,
                                   guard, parse_description, read_sentence, shrink)


def jpeg(image) -> bytes:
    return cv2.imencode(".jpg", image)[1].tobytes()


def picture(h=320, w=160):
    image = np.zeros((h, w, 3), np.uint8)
    image[:] = (40, 40, 40)
    image[20:80, 50:110] = (120, 160, 210)   # face
    image[90:200, 30:130] = (12, 10, 10)     # black top
    return image


ANSWER = json.dumps({"top_colour": "black", "top_type": "t-shirt", "top_pattern": "graphic print",
                     "bottom_colour": "dark blue", "bottom_type": "jeans", "headwear": None,
                     "face_covered": False, "shoes": "sports shoes", "items": ["backpack"]})

SENTENCE = "The person is wearing a black t-shirt with a white graphic print, blue jeans and sneakers, carrying a backpack."

LOCAL = Settings(local_enabled=True, local_url="http://ollama:11434/v1", local_model="qwen3-vl:2b")
EXTERNAL = dict(external_enabled=True, external_url="https://api.example.com/v1", external_model="small-vision",
                external_key="sk-test")


class FakeClient:
    def __init__(self, models=("qwen3-vl:2b",), local=SENTENCE, external=ANSWER, local_fails=False, reachable=True):
        self.models_list, self.local, self.external = list(models), local, external
        self.local_fails, self.reachable = local_fails, reachable
        self.asked = []

    def models(self, base_url, api_key, timeout=5.0):
        if not self.reachable:
            raise ConnectionError("no route")
        return self.models_list

    def ask(self, base_url, model, api_key, jpeg_bytes, timeout, low_detail=False, prompt=PROMPT, max_tokens=200):
        external = base_url.startswith("https://")
        self.asked.append({"external": external, "key": api_key, "low_detail": low_detail, "jpeg": jpeg_bytes,
                           "prompt": prompt})
        if not external and self.local_fails:
            raise TimeoutError("took too long")
        return self.external if external else self.local


class FakeBackend:
    def __init__(self, allowed=True):
        self.allowed, self.saved, self.uses = allowed, [], 0

    def post_description(self, d):
        self.saved.append(d)

    def use_external_description(self):
        self.uses += 1
        return self.allowed


def request(alert=False, track="t1", legs=True):
    return Request("cam", track, 1000.0, jpeg(picture()), alert, legs)


class ParseTest(unittest.TestCase):
    def test_a_good_answer_is_kept(self):
        d = parse_description(ANSWER)
        self.assertEqual((d["top_colour"], d["top_type"], d["top_pattern"]), ("black", "t-shirt", "graphic print"))
        self.assertEqual((d["bottom_type"], d["shoes"], d["items"]), ("jeans", "sports shoes", ["backpack"]))
        self.assertFalse(d["face_covered"])

    def test_anything_outside_the_lists_is_dropped(self):
        answer = {"top_colour": "Black", "top_type": "t-shirt", "gender": "male", "age": "25", "skin": "brown",
                  "headwear": "young man with short hair", "items": ["backpack", "tattoo"], "face_covered": "yes"}
        d = parse_description(json.dumps(answer))
        self.assertEqual(d["top_colour"], "black")
        self.assertIsNone(d["headwear"])
        self.assertEqual(d["items"], ["backpack"])
        self.assertFalse(d["face_covered"])  # only a real true counts
        self.assertEqual(set(d), {"top_colour", "top_type", "top_pattern", "bottom_colour", "bottom_type",
                                  "headwear", "face_covered", "shoes", "items"})

    def test_answers_wrapped_in_text_or_thinking_are_read(self):
        self.assertEqual(parse_description(f"<think>hmm</think>Here you go:\n```json\n{ANSWER}\n```")["top_type"],
                         "t-shirt")

    def test_unusable_answers(self):
        for text in ("", "I can't see anyone.", "{not json}", "[1, 2]", json.dumps({"top_colour": "sparkly"})):
            self.assertIsNone(parse_description(text), text)

    def test_the_prompt_lists_every_choice_and_forbids_personal_traits(self):
        for word in ("t-shirt", "helmet", "sports shoes", "plastic bag", "graphic print", "dhoti"):
            self.assertIn(word, PROMPT)
        self.assertIn("Don't describe the person themselves", PROMPT)
        self.assertIn("never guess", PROMPT)


class SentenceTest(unittest.TestCase):
    """Plain sentences from the local model, read for listed words only (these are real answers)."""

    def test_a_close_up_at_a_desk(self):
        d = read_sentence("The person is wearing a black t-shirt with a white graphic print on the chest, dark "
                          "trousers, and is wearing glasses.", legs_visible=False)
        self.assertEqual((d["top_colour"], d["top_type"], d["top_pattern"]), ("black", "t-shirt", "graphic print"))
        self.assertIsNone(d["bottom_type"])  # legs aren't in the picture: "dark trousers" is a guess
        self.assertEqual(d["items"], [])

    def test_a_vague_bag_and_vague_colours_are_not_kept(self):
        d = read_sentence("The person is wearing a light-colored, short-sleeved shirt with a faint pattern, dark "
                          "pants, a dark-colored headband, and dark shoes. They are carrying a black bag.")
        self.assertEqual((d["top_colour"], d["top_type"]), (None, "shirt"))
        self.assertEqual((d["bottom_colour"], d["bottom_type"]), (None, "trousers"))
        self.assertEqual((d["headwear"], d["shoes"], d["items"]), (None, None, []))

    def test_a_sentence_about_two_people_is_not_used(self):
        self.assertIsNone(read_sentence("The person in the foreground is wearing a black t-shirt, and the person "
                                        "in the background is wearing a plaid shirt."))

    def test_everything_it_can_name(self):
        d = read_sentence("A man in a navy blue hoodie with the hood up, grey track pants and white sneakers, "
                          "carrying a backpack and wearing a face mask.")
        self.assertEqual((d["top_colour"], d["top_type"], d["headwear"]), ("dark blue", "hoodie", "hood"))
        self.assertEqual((d["bottom_colour"], d["bottom_type"], d["shoes"]), ("grey", "track pants", "sports shoes"))
        self.assertEqual(d["items"], ["backpack"])
        self.assertTrue(d["face_covered"])
        d = read_sentence("The person wears a red checked shirt, blue jeans, a yellow helmet and slippers.")
        self.assertEqual((d["top_colour"], d["top_type"], d["top_pattern"]), ("red", "shirt", "checks"))
        self.assertEqual((d["bottom_type"], d["headwear"], d["shoes"]), ("jeans", "helmet", "slippers"))

    def test_nothing_known_is_no_description(self):
        self.assertIsNone(read_sentence("I can see a person standing near a wall."))
        self.assertIsNone(read_sentence(""))

    def test_the_guard_drops_bottoms_and_shoes_out_of_view(self):
        d = guard(parse_description(ANSWER), legs_visible=False)
        self.assertEqual((d["bottom_type"], d["bottom_colour"], d["shoes"], d["top_type"]), (None, None, None, "t-shirt"))
        self.assertIsNone(guard({**parse_description(ANSWER), "top_colour": None, "top_type": None,
                                 "top_pattern": None, "items": []}, legs_visible=False))


class PictureTest(unittest.TestCase):
    def test_shrink_keeps_shape_and_limits_size(self):
        out = cv2.imdecode(np.frombuffer(shrink(jpeg(picture(800, 400)), 384), np.uint8), cv2.IMREAD_COLOR)
        self.assertEqual(out.shape[:2], (384, 192))

    def test_faces_are_blurred_beyond_recognition(self):
        image = picture()
        image[30:70, 60:100] = np.random.default_rng(1).integers(0, 255, (40, 40, 3))  # detail in the face
        found = lambda img: [((50.0, 20.0, 60.0, 60.0), None, 0.9)]
        out = cv2.imdecode(np.frombuffer(blur_faces(jpeg(image), found), np.uint8), cv2.IMREAD_COLOR)
        self.assertLess(out[30:70, 60:100].std(), image[30:70, 60:100].std() * 0.25)
        self.assertLess(np.abs(out[120:180, 40:120].astype(int) - image[120:180, 40:120]).mean(), 4)  # top untouched

    def test_without_a_face_found_the_head_area_is_blurred(self):
        image = picture()
        image[10:70, 40:120] = np.random.default_rng(2).integers(0, 255, (60, 80, 3))
        out = cv2.imdecode(np.frombuffer(blur_faces(jpeg(image), None), np.uint8), cv2.IMREAD_COLOR)
        self.assertLess(out[10:70, 40:120].std(), image[10:70, 40:120].std() * 0.25)


class DescriberTest(unittest.TestCase):
    def make(self, settings, **client):
        backend, c = FakeBackend(), FakeClient(**client)
        d = Describer(backend, client=c, find_faces=None)
        d.configure(settings)
        return d, backend, c

    def test_local_model_is_used_and_nothing_goes_outside(self):
        d, backend, client = self.make(Settings(**{**LOCAL.__dict__, **EXTERNAL}))
        self.assertEqual(d.describe(request()), "local")
        self.assertEqual([a["external"] for a in client.asked], [False])
        self.assertEqual(client.asked[0]["prompt"], SENTENCE_PROMPT)  # a sentence from small local models
        self.assertEqual(backend.uses, 0)
        saved = backend.saved[0]
        self.assertEqual((saved["track_id"], saved["by"], saved["top_type"]), ("t1", "local", "t-shirt"))
        self.assertEqual(d.feature()["status"], "on")

    def test_external_only_when_local_cant(self):
        for client in ({"reachable": False}, {"models": ("other:1b",)}, {"local_fails": True},
                       {"local": "I see a person."}):  # the last: no usable answer
            d, backend, c = self.make(Settings(**{**LOCAL.__dict__, **EXTERNAL}), **client)
            self.assertEqual(d.describe(request()), "external", client)
            ask = c.asked[-1]
            self.assertTrue(ask["external"] and ask["low_detail"])
            self.assertEqual(ask["prompt"], PROMPT)  # large external models fill in the form
            self.assertEqual(ask["key"], "sk-test")
            self.assertEqual(backend.uses, 1)

    def test_external_pictures_are_small_with_the_head_blurred(self):
        d, _, c = self.make(Settings(**EXTERNAL))
        d.describe(request())
        sent = cv2.imdecode(np.frombuffer(c.asked[0]["jpeg"], np.uint8), cv2.IMREAD_COLOR)
        self.assertLessEqual(max(sent.shape[:2]), 384)
        original = cv2.resize(picture(), (sent.shape[1], sent.shape[0]))
        self.assertGreater(np.abs(sent[:sent.shape[0] // 4].astype(int) - original[:sent.shape[0] // 4]).mean(), 3)

    def test_daily_limit_reached_means_no_external_call(self):
        d, backend, c = self.make(Settings(**EXTERNAL))
        backend.allowed = False
        self.assertIsNone(d.describe(request()))
        self.assertEqual(c.asked, [])
        self.assertEqual(backend.saved, [])

    def test_nothing_set_up_means_nothing_is_queued(self):
        d, _, _ = self.make(Settings())
        d.submit(request())
        self.assertEqual(d.waiting, 0)
        self.assertEqual(d.feature()["status"], "off")

    def test_missing_model_is_reported_for_setup(self):
        d, _, _ = self.make(LOCAL, models=())
        self.assertIsNone(d.describe(request()))
        self.assertEqual(d.feature()["status"], "setup")
        self.assertIn("isn't downloaded", d.feature()["reason"])

    def test_alerts_first_and_old_ordinary_ones_dropped_when_behind(self):
        d, _, _ = self.make(LOCAL)
        for i in range(MAX_WAITING):
            d.submit(request(track=f"o{i}"))
        d.submit(request(alert=True, track="alert"))
        self.assertEqual(d.waiting, MAX_WAITING)
        self.assertEqual(d.counts["dropped"], 1)
        first = min(d._waiting)[2]
        self.assertEqual(first.track_id, "alert")
        self.assertNotIn("o0", [w[2].track_id for w in d._waiting])  # the oldest ordinary one


class LegsTest(unittest.TestCase):
    def test_head_and_shoulders_pictures_get_no_bottoms_from_either_service(self):
        for settings in (LOCAL, Settings(**EXTERNAL)):
            backend = FakeBackend()
            d = Describer(backend, client=FakeClient(), find_faces=None)
            d.configure(settings)
            d.describe(request(legs=False))
            saved = backend.saved[0]
            self.assertEqual((saved["bottom_type"], saved["shoes"], saved["top_type"]), (None, None, "t-shirt"))


if __name__ == "__main__":
    unittest.main()
