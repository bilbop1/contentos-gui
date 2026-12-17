"""Fictional local indices only. No production paths or destination values."""
import hashlib
import json
import random
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import inventory as reader


def identifier(n):
    return f"UC{n:022d}"


def dump(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")


def fixture(root, count=2):
    items, current = {}, {}
    for i in range(count):
        shot = f"reel_{i}"
        for v in (1, 2):
            stem = f"{shot}_v{v}"
            media = stem + ".mp4"
            digest = hashlib.sha256(shot.encode()).hexdigest()  # identical bytes in two cuts
            items[stem] = dict(episode=str(i), task=str(i), preview_file_id=stem,
                               sha256=digest, media=media, title="Same title")
        current[shot.replace("_", "-")] = dict(stem=stem, v=v, media=media)
        folder = root / "upload-cards" / stem
        folder.mkdir(parents=True)
        dump(folder / "package.json", dict(shot=shot, file=media, sha256=digest,
             title="Private draft", channel="@similar", platform="youtube",
             channel_id=identifier(i), enabled=True))
    head = "a" * 40
    dump(root / "ledger.json", dict(items=items, head=head))
    dump(root / "STATUS.json", dict(at="2024-02-29 03:11 PM CT", head=dict(sha=head),
         registered=list(items), current=current, missing=[stem + ": private note"]))


class Inventory(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        fixture(self.root)
        self.route = dict(channel_id=identifier(0), enabled=True, platform="youtube",
                          historical_ids=[identifier(2)])
        self.card = self.root / "upload-cards" / "reel_0_v2" / "package.json"

    def test_run_twice_never_merges_identical_titles_or_hashes_or_writes_sources(self):
        def sources():
            return {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        before = sources()
        report = reader.project(self.root, self.route)
        self.assertEqual([c["draft"] for c in report["cuts"]], [1, 0, 2, 0])
        self.assertEqual([c["account"] for c in report["cuts"]],
                         ["local ID match", "", "wrong account", ""])
        self.assertEqual([c["gap"] for c in report["cuts"] if c["gap"]], ["other"])
        self.assertEqual(reader.project(self.root, self.route), report)
        self.assertEqual(before, sources())
        with tempfile.TemporaryDirectory() as place, patch.object(reader, "__file__", str(Path(place)/"reader")):
            path = Path(place) / "private" / reader.save(report)
            saved = path.read_bytes()
            self.assertEqual(reader.save(report), path.name)
            self.assertEqual(saved, path.read_bytes())
            self.assertEqual(json.loads(saved), report)
            for value in ("reel_", "Private", "private", "@similar", "UC", ".mp4", str(self.root)):
                self.assertNotIn(value, saved.decode())
            path.write_bytes(b"other work")
            with self.assertRaises(ValueError):
                reader.save(report)
            self.assertEqual(path.read_bytes(), b"other work")

    def test_duplicate_keys_and_partial_packages_are_counted_without_fallback(self):
        for content in ('{"title":"a","title":"b"}', '{"channel_id":'):
            self.card.write_text(content)
            result = reader.project(self.root)
            self.assertEqual(result["unmatched"], [dict(draft=1, reason="invalid package")])
            self.assertEqual(sum(bool(c["draft"]) for c in result["cuts"]), 1)
        self.card.unlink()
        self.assertEqual(len(reader.project(self.root)["unmatched"]), 1)
        ledger = self.root / "ledger.json"
        ledger.write_text('{"items":{},"items":{}}')
        with self.assertRaises(ValueError):
            reader.project(self.root)

    def test_cannot_promote_old_cut_or_attach_mismatched_or_missing_cut(self):
        card = reader.read(self.card)
        for change in (dict(shot="reel_1"), dict(file="reel_0_v1.mp4"), dict(sha256="f"*64)):
            dump(self.card, card | change)
            self.assertEqual(reader.project(self.root)["unmatched"][0]["reason"], "cut mismatch")
        dump(self.card, card | dict(file="reel_0_v1.mp4"))
        old = self.card.parent.with_name("reel_0_v1")
        self.card.parent.rename(old)
        rows = reader.project(self.root)["cuts"]
        self.assertEqual([(c["state"], c["draft"]) for c in rows[:2]], [("current", 0), ("earlier", 1)])
        old.rename(old.with_name("reel_0_v3"))
        self.assertEqual(reader.project(self.root)["unmatched"][0]["reason"], "missing cut")

    def test_inconsistent_indexes_do_not_produce_a_partial_success(self):
        ledger, status = self.root / "ledger.json", self.root / "STATUS.json"
        source, plan = reader.read(ledger), reader.read(status)
        for bad in (plan | dict(registered=plan["registered"]*2), plan | dict(head=dict(sha="b"*40)),
                    plan | dict(current={"reel-0": plan["current"]["reel-1"]})):
            dump(status, bad)
            with self.assertRaises(ValueError):
                reader.project(self.root)
        dump(status, plan)
        for field in ("preview_file_id", "episode", "task"):
            items = source["items"]
            bad = items["reel_0_v1"] | {field:items["reel_1_v1"][field]}
            dump(ledger, source | dict(items=items | {"reel_0_v1": bad}))
            with self.assertRaises(ValueError):
                reader.project(self.root)

    def test_changed_context_and_disable_veto_a_matching_name_or_id(self):
        card = reader.read(self.card)
        for change, why in [
            (dict(channel_id=None), "missing ID"),
            (dict(channel_id=None, channel="(channel id "+identifier(0)+")"), "ID in text only"),
            (dict(channel_id=identifier(2)), "historical ID"),
            (dict(channel_id=identifier(3)), "wrong account"),
            (dict(channel="@similar2 "+identifier(3)), "conflicting IDs"),
            (dict(platform="unknown"), "unknown platform"),
            (dict(disabled=True), "disabled"), (dict(enabled=1), "disabled"),
            (dict(platform_data={"enabled": False}), "unverified"),
            (dict(account_id=identifier(3)), "unverified"),
        ]:
            dump(self.card, card | change)
            self.assertEqual(reader.project(self.root, self.route)["cuts"][0]["account"], why)
        self.assertEqual(reader.destination(card, self.route | dict(enabled=False)), "disabled")
        self.assertEqual(reader.destination(card, None), "unverified")
        with self.assertRaises(ValueError):
            reader.project(self.root, self.route | dict(historical_ids=[identifier(0)]))

    def test_current_is_explicit_even_if_a_higher_number_exists(self):
        status = self.root / "STATUS.json"
        plan = reader.read(status)
        plan["current"]["reel-0"] = dict(v=1, stem="reel_0_v1", media="reel_0_v1.mp4")
        del plan["current"]["reel-1"]
        plan["missing"] = ["reel_0_v1: VO stem sample not pushed yet (LFS)",
                           "reel_0_v2: no dead-air receipt yet", "reel_1_v1: unknown",
                           "reel_1_v1: no dead-air receipt yet"]
        dump(status, plan)
        rows = reader.project(self.root)["cuts"]
        self.assertEqual([c["state"] for c in rows], ["other", "current", "other", "other"])
        self.assertEqual([c["gap"] for c in rows], ["receipt", "voice", "", "multiple"])
        self.assertEqual(rows[1]["draft"], 0)

    def test_fresh_id_pairs(self):
        rng = random.Random(81037)
        card = reader.read(self.card)
        id_only_errors = 0
        for i in range(10_000):
            n = rng.randrange(10**20)
            route = self.route | dict(channel_id=identifier(n), historical_ids=[identifier(n+1)])
            mode = i % 8
            draft = card | dict(channel_id=identifier(n+(mode % 4)), enabled=mode!=4)
            if mode == 5:
                draft.pop("channel_id")
            if mode == 6:
                draft.update(platform="other", channel_id=identifier(n))
            if mode == 7:
                draft.update(channel_id=identifier(n), channel="@similar2")
            id_only_errors += (draft.get("channel_id") == route["channel_id"]) != (mode in (0, 7))
            self.assertEqual(reader.destination(draft, route) == "local ID match", mode in (0, 7))
        self.assertEqual(id_only_errors, 2500)
