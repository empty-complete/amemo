"""Portable pins for a single declarative ontology."""

import hashlib
import json
import re


FORMAT = "amemo.crystal-lock/1"
LOCK_LIMIT = 8192
ARTIFACT_LIMIT = 2 << 20
REPOSITORY = re.compile(r"https://github\.com/([a-zA-Z0-9_-]+)/([a-zA-Z0-9_.-]+)")
VERSION = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}")


def encode(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def decode(raw, limit):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("duplicate key")
        return result

    if not isinstance(raw, (str, bytes)) or len(raw) > limit:
        raise ValueError("invalid document size")
    if isinstance(raw, str):
        raw = raw.encode()
    if len(raw) > limit:
        raise ValueError("invalid document size")
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique, parse_constant=_invalid)
    except RecursionError as exc:
        raise ValueError("document is too deeply nested") from exc


def _invalid(_):
    raise ValueError("invalid JSON number")


def check_path(path):
    if not isinstance(path, str) or len(path) > 256:
        raise ValueError("invalid artifact path")
    parts = path.split("/")
    if (
        parts[0].lower() == "ontology.git"
        or len(parts) > 12
        or any(
            not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", p) or p.endswith(".") or p.lower().endswith(".lock")
            for p in parts
        )
        or not path.endswith(".json")
    ):
        raise ValueError("invalid artifact path")
    return parts


def parse_lock(raw):
    doc = decode(raw, LOCK_LIMIT)
    if not isinstance(doc, dict) or set(doc) != {"format", "ontology"} or doc["format"] != FORMAT:
        raise ValueError("invalid crystal.lock")
    item = doc["ontology"]
    if not isinstance(item, dict) or set(item) != {"id", "version", "core", "source", "sha256"}:
        raise ValueError("one pinned ontology is required")
    if not all(isinstance(item[k], str) and VERSION.fullmatch(item[k]) for k in ("id", "version", "core")):
        raise ValueError("invalid ontology identity")
    if not isinstance(item["sha256"], str) or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]):
        raise ValueError("invalid ontology digest")
    source = item["source"]
    fields = {"builtin": {"kind"}, "local": {"kind", "path"}, "git": {"kind", "path", "url", "commit"}}
    if (
        not isinstance(source, dict)
        or not isinstance(source.get("kind"), str)
        or set(source) != fields.get(source["kind"])
    ):
        raise ValueError("invalid ontology source")
    if "path" in source:
        check_path(source["path"])
    if source["kind"] == "git":
        if not isinstance(source["commit"], str) or not re.fullmatch("[0-9a-f]{40}", source["commit"]):
            raise ValueError("an exact commit is required")
        repo = isinstance(source["url"], str) and REPOSITORY.fullmatch(source["url"])
        if not repo or repo[2] in {".", ".."}:
            raise ValueError("unsupported Git repository")
    return item


def make_lock(doc, raw, source):
    pin = {k: doc[k] for k in ("id", "version", "core")}
    result = {"format": FORMAT, "ontology": {**pin, "source": source, "sha256": digest(raw)}}
    parse_lock(encode(result))
    return result
