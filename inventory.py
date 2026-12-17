"""Read one offline review index. No source strings leave the adapter."""
import argparse
import hashlib
import json
import re
from datetime import datetime
from pathlib import Path


def require(value):
    if not value:
        raise ValueError("inconsistent index")


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def local(path):
    require(not path.is_symlink() and not path.is_junction())
    return path


def read(path):
    require(local(path).is_file() and path.stat().st_size <= 8_000_000)
    data = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique)
    require(isinstance(data, dict))
    return data


def account_id(value):
    return isinstance(value, str) and re.fullmatch(r"UC[\w-]{22}", value, re.ASCII)


def destination(card, expected):
    # The old channel field is free text. Even a recognizable ID is only a hint.
    if (card.get("enabled", True) is not True or card.get("disabled", False) is not False
            or expected is not None and not expected["enabled"]):
        return "disabled"
    if "platform" in card and card["platform"] != "youtube":
        return "unknown platform"
    hints = re.findall(r"(?<![\w-])UC[\w-]{22}(?![\w-])", str(card.get("channel", "")), re.ASCII)
    target = card.get("channel_id")
    if not account_id(target):
        return "ID in text only" if hints else "missing ID"
    if any(value != target for value in hints):
        return "conflicting IDs"
    if not expected or "platform" not in card:
        return "unverified"
    if target in expected["historical_ids"]:
        return "historical ID"
    if target != expected["channel_id"]:
        return "wrong account"
    # Only a known schema can yield a positive comparison. New fields may be vetoes.
    known = {"shot", "file", "sha256", "title", "channel", "channel_id", "platform",
             "enabled", "disabled", "card", "bytes", "duration", "video", "audio",
             "description_file", "tags", "pinned_comment", "category", "made_for_kids",
             "captions", "cover", "copy_source", "copy_gate", "cadence", "metadata_scan",
             "music_bed", "distinct", "nocredit", "standin_voice", "go_word",
             "altered_or_synthetic_content_box"}
    if card.get("enabled") is not True or not isinstance(card.get("channel", ""), str) or card.keys() - known:
        return "unverified"
    return "local ID match"


def check_destination(expected):
    require(set(expected) == {"platform", "channel_id", "enabled", "historical_ids"})
    previous = expected["historical_ids"]
    require(expected["platform"] == "youtube" and type(expected["enabled"]) is bool)
    require(account_id(expected["channel_id"]) and isinstance(previous, list))
    require(all(map(account_id, previous)) and expected["channel_id"] not in previous)


def basename(value):
    return value.replace("\\", "/").split("/")[-1] if isinstance(value, str) else ""


def index(ledger, status):
    items = ledger["items"]
    require(re.fullmatch("[0-9a-f]{40}", ledger["head"]) and ledger["head"] == status["head"]["sha"])
    require(isinstance(items, dict) and isinstance(status["registered"], list))
    require(sorted(items) == sorted(status["registered"]) and isinstance(status["missing"], list))
    current, issues, owners, stories, previews = {}, {}, {}, {}, set()
    for key, info in status["current"].items():
        shot, version = key.replace("-", "_"), info["v"]
        require(type(version) is int and shot not in current and info["stem"] == f"{shot}_v{version}")
        item = items[info["stem"]]
        require(all(info.get(k) == item.get(k) for k in ("media", "receipt")))
        current[shot] = version
    for line in status["missing"]:
        stem, sep, reason = line.partition(": ")
        require(stem in items and sep and reason)
        issue = "other"
        if reason.startswith("VO stem ") and reason.endswith(" not pushed yet (LFS)"):
            issue = "voice"
        elif reason.startswith("no dead-air receipt yet"):
            issue = "receipt"
        issues[stem] = issue if issues.get(stem, issue) == issue else "multiple"

    cuts = {}
    for stem, item in sorted(items.items()):
        require(re.fullmatch(r"[a-z0-9]+(?:_[a-z0-9]+)*_v[1-9][0-9]{0,6}", stem))
        shot, number = stem.rsplit("_v", 1)
        # One shot per episode and task, one preview per version. A repeated hash is legal.
        require(all(isinstance(item[k], str) and item[k].strip() for k in ("episode", "task", "preview_file_id")))
        require(item["preview_file_id"] not in previews)
        previews.add(item["preview_file_id"])
        for field in ("episode", "task"):
            require(owners.setdefault((field, item[field]), shot) == shot)
        story, episode, task = stories.setdefault(shot, (len(stories) + 1, item["episode"], item["task"]))
        require((episode, task) == (item["episode"], item["task"]))
        require(re.fullmatch("[0-9a-f]{64}", item["sha256"]))
        require(not item.get("media") or basename(item["media"]) == stem + ".mp4")
        require(not item.get("receipt") or basename(item["receipt"]) == stem + ".deadair.json")
        version = int(number)
        state = "other" if shot not in current or version > current[shot] else (
            "current" if version == current[shot] else "earlier")
        cuts[stem] = dict(story=story, version=version, state=state, media=bool(item.get("media")),
                          receipt=bool(item.get("receipt")), gap=issues.get(stem, ""), draft=0, account="")
    return cuts


def project(root, expected=None):
    if expected is not None:
        check_destination(expected)
    local(root)
    ledger = read(root / "ledger.json")
    status = read(root / "STATUS.json")
    date = datetime.strptime(status["at"], "%Y-%m-%d %I:%M %p CT").date().isoformat()
    cuts = index(ledger, status)
    folders = local(root / "upload-cards")
    unmatched = []
    for n, folder in enumerate(sorted((d for d in folders.iterdir() if local(d).is_dir()),
                                       key=lambda d: d.name), 1):
        stem = folder.name
        reason = "invalid package"
        try:
            card = read(folder / "package.json")
            if stem not in cuts:
                reason = "missing cut"
            elif not cuts[stem]["media"]:
                reason = "no media reference"
            elif (card["shot"] != stem.rsplit("_v", 1)[0] or basename(card["file"]) != stem + ".mp4"
                  or card["sha256"] != ledger["items"][stem]["sha256"]):
                reason = "cut mismatch"
            elif not isinstance(card["title"], str) or not card["title"].strip():
                reason = "missing draft title"
            else:
                cuts[stem].update(draft=n, account=destination(card, expected))
                continue
        except (OSError, ValueError, KeyError, TypeError, RecursionError):
            pass
        unmatched.append(dict(draft=n, reason=reason))
    rows = sorted(cuts.values(), key=lambda row: (row["story"], -row["version"]))
    return dict(format="desk-inventory-1", date=date, cuts=rows, unmatched=unmatched)


def save(report):
    payload = (json.dumps(report, indent=2) + "\n").encode()
    directory = local(Path(__file__).resolve().parent / "private")
    directory.mkdir(exist_ok=True)
    path = local(directory / ("inventory-" + hashlib.sha256(payload).hexdigest()[:16] + ".json"))
    try:
        with path.open("xb") as out:
            out.write(payload)
    except FileExistsError:
        require(path.is_file() and path.read_bytes() == payload)
    return path.name


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True, help="One local review directory")
    parser.add_argument("--destination", type=Path, help="Independent local expectation for this one channel")
    parser.add_argument("--save", action="store_true", help="Keep the sanitized snapshot under private/")
    args = parser.parse_args()
    try:
        report = project(args.root, read(args.destination) if args.destination else None)
        rows = report["cuts"]
        linked = [c for c in rows if c["draft"]]
        print(report["date"], "CT |", len(linked), "linked of", len(linked) + len(report["unmatched"]),
              "drafts |", sum(c["state"] == "current" for c in linked), "of",
              sum(c["state"] == "current" for c in rows), "current cuts covered |",
              sum(c["account"] == "local ID match" for c in linked), "local ID matches")
        if args.save:
            print("private/" + save(report))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        parser.exit(1, "No new snapshot. Check the local files, index consistency and destination format.\n")
