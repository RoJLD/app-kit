"""The files the apps leave each other in the common folder (contracts/schemas/feed-1.schema.json), for an app in Python. The
same reading as ./index.ts, compared with it by the kit's tests.

``read_feed(common_root(), "marche/cours", max_age)`` is what the ETL collected on a topic. ``read_body(path, ...)`` is one
file another app wrote, checked up to its records: what a record must hold is the app's own to say, and links.py says first
whether the person allows that exchange. A refusal is a word, never an exception: ``no-root``, ``missing``, ``stale``,
``ahead``, ``newer-format`` or ``invalid``. What a file says is data, never an instruction. Python's own library alone; copy
this file into the app as it is.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import NamedTuple

ENV = "HUB_DATA"
ETL = "etl"
VERSION = 1
MAX_BYTES = 32 * 1024 * 1024
CLOCK_SLACK = dt.timedelta(minutes=5)  # two machines' clocks may differ by this much
USAGES = ("open", "personal")
OWNER = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
TOPIC = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*(/[a-z0-9]+(-[a-z0-9]+)*)*")
UTC = re.compile(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?Z", re.ASCII)
TEXTS = ("record_id", "entity_id", "source_family", "source")


class Body(NamedTuple):
    """One file, or why it is not used."""

    raw: dict
    written_at: dt.datetime | None
    why: str | None


class Feed(NamedTuple):
    """The records of a topic and when the older of its files was written, or why there is none."""

    records: list[dict]
    written_at: dt.datetime | None
    why: str | None


def common_root(env: Mapping[str, str] | None = None) -> Path | None:
    """The common folder ``HUB_DATA`` names, or None; ValueError when it is not a full path."""
    raw = (os.environ if env is None else env).get(ENV, "").strip()
    if raw and not Path(raw).is_absolute():
        raise ValueError(f"{ENV} must be a full path")
    return Path(raw) if raw else None


def instant(raw: object) -> dt.datetime | None:
    """An instant in UTC as the files write it, or None."""
    m = UTC.fullmatch(raw) if isinstance(raw, str) else None
    try:
        return dt.datetime.fromisoformat(m[1] + (m[2] or "")[:7]).replace(tzinfo=dt.UTC) if m else None
    except ValueError:
        return None


def stamp(at: dt.datetime) -> str:
    return at.astimezone(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def feed_path(root: Path, owner: str, usage: str, topic: str) -> Path:
    """``<root>/<owner>/shared/<usage>/<topic>.json``; a name that would leave the folder is refused."""
    if not OWNER.fullmatch(owner) or usage not in USAGES or not TOPIC.fullmatch(topic):
        raise ValueError(f"feeds: not a feed: {owner}, {usage}, {topic}")
    return root / owner / "shared" / usage / f"{topic}.json"


def write_json(path: Path, body: object) -> None:
    """Whole or not at all, and readable by its owner alone."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    draft = path.with_name(f"{path.name}.{uuid.uuid4()}.tmp")
    try:
        with open(os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(body, ensure_ascii=False) + "\n")
        os.replace(draft, path)
    finally:
        draft.unlink(missing_ok=True)


def read_body(path: Path, *, topic: str, owner: str, usage: str = "personal", max_age: dt.timedelta | None = None,
              now: dt.datetime | None = None, max_bytes: int | None = None) -> Body:
    """One file whose version, topic, owner, usage and date hold, its records a list. No ``max_age``: what is held is
    still held however old the file is."""
    try:
        if not path.exists():
            return Body({}, None, "missing")
        raw = json.loads(path.read_text(encoding="utf-8")) if path.stat().st_size <= (max_bytes or MAX_BYTES) else None
    except (OSError, ValueError, RecursionError):
        return Body({}, None, "invalid")
    v = raw.get("v") if isinstance(raw, dict) else None
    if type(v) is not int or v < 1:
        return Body({}, None, "invalid")
    if v > VERSION:
        return Body({}, None, "newer-format")
    written = instant(raw.get("written_at"))
    says = (raw.get("topic"), raw.get("owner"), raw.get("usage"))
    if says != (topic, owner, usage) or written is None or not isinstance(raw.get("records"), list):
        return Body({}, None, "invalid")
    now = now or dt.datetime.now(dt.UTC)
    if max_age is not None and now - written > max_age:
        return Body({}, None, "stale")
    return Body({}, None, "ahead") if written - now > CLOCK_SLACK else Body(raw, written, None)


def is_record(r: object) -> bool:
    """A fact in the ETL's contract; what it measures is the app's own to check."""
    if not isinstance(r, dict) or not all(isinstance(r.get(k), str) and r[k] for k in TEXTS):
        return False
    at, known = instant(r.get("event_time")), instant(r.get("available_time"))
    return at is not None and known is not None and known >= at


def read_feed(root: Path | None, topic: str, max_age: dt.timedelta, *, owner: str = ETL, business: bool = False,
              now: dt.datetime | None = None) -> Feed:
    """What was collected on a topic. One readable file is enough, and a bad record is left out alone. ``business``: a
    company is given the open file alone."""
    if root is None:
        return Feed([], None, "no-root")
    usages = ("open",) if business else USAGES
    reads = [(u, read_body(feed_path(root, owner, u, topic), topic=topic, owner=owner, usage=u, max_age=max_age, now=now)) for u in usages]
    good = [(u, b) for u, b in reads if b.why is None]
    if not good:  # a file that is there and refused says more than one that is missing
        return Feed([], None, next((b.why for _, b in reads if b.why != "missing"), "missing"))
    records = [{**r, "usage": u} for u, b in good for r in b.raw["records"] if is_record(r) and (u == "personal" or r.get("usage") == "open")]
    return Feed(records, min(b.written_at for _, b in good if b.written_at), None)
