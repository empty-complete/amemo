"""The content of a version and its proven common past (specification 2026-12-23-amemo-record-versions-design,
«Равенство» and «Общее прошлое»; plan decision 6).

version_key(body) says whether two versions of one record are the same, whatever the ids. The import to a server
changes the revision id, the number and the content_hash (bundle.py writes provenance.origin_*), so none of them can
be compared. The key is the sha256 of the canonical JSON (RFC 8785) of the body with:
- no ref, key, provenance, confidence and scope.visibility: they always stay with their own side (merge.RULES);
- references to records (atm:, and its alias ent:) through `ids`, a map of local id → shared id; in reference fields
  and inside texts alike;
- files by content: a source or attachment with a digest keeps only the digest, without object and object_version;
  without a digest the pair (object, version) is looked up in `files` (→ sha256);
- sets sorted and without repeats: tags, aliases, codes, about, derived_from, sources, attachments, qualifiers, and
  the values of content with their qualifiers;
- texts in NFC, without spaces at line ends and without blank lines at the edges;
- null, empty lists and empty objects removed as canon does (cells of a table keep their place).

common_revision(own, cloud) finds the base before the first answer. Only what this computer can prove counts: the
same revision id with the same key, origin_revision_hash of an import (either way), or equal keys. What a server says
about parents is never trusted, else a strange server could pass its text off as an update. The base it returns is
always an own revision, so even a server that lies about a hash can only make its own changes look like changes.

Pure functions: no database. The storage part builds the inputs (ids, files, revision lists) from its tables.
"""
from __future__ import annotations

import hashlib
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import rfc8785

from .. import canon

KEY_VERSION = "vk1"                     # the rules above; other rules would get another mark
LEFT_OUT = ("ref", "key", "provenance", "confidence")
SETS = ("tags", "aliases", "codes", "about", "derived_from", "sources", "attachments", "qualifiers")
TEXTS = ("label", "summary_plain", "body", "description", "retrieval_context")
FILES = ("sources", "attachments")

FileKey = tuple[str, int]               # (obj:<uuid>, object_version)


def _jcs(value: Any) -> bytes:
    return rfc8785.dumps(value)


def clean_text(text: str) -> str:
    """NFC, no spaces at line ends, no blank lines at the edges; line ends as \\n."""
    text = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n")
    return "\n".join(line.rstrip() for line in text.split("\n")).strip("\n")


def _texts(value: Any) -> Any:
    if isinstance(value, str):
        return clean_text(value)
    if isinstance(value, dict):
        return {lang: clean_text(v) if isinstance(v, str) else v for lang, v in value.items()}
    return value


def _ids(value: Any, ids: Mapping[str, str]) -> Any:
    """Every atm:/ent:/obj: reference, also inside texts, through ids; ent: is written atm:."""
    if isinstance(value, str):
        def one(m):
            prefix = "atm" if m.group(1) == "ent" else m.group(1)
            return f"{prefix}:{ids.get(m.group(2), m.group(2))}"
        return canon.CANON_REF.sub(one, value)
    if isinstance(value, dict):
        return {k: _ids(v, ids) for k, v in value.items()}
    if isinstance(value, list):
        return [_ids(v, ids) for v in value]
    return value


def _file(item: Any, files: Mapping[FileKey, str]) -> Any:
    if not isinstance(item, dict):
        return item
    digest = item.get("digest")
    if not isinstance(digest, str):
        digest = files.get((item.get("object"), item.get("object_version")))
    if not isinstance(digest, str):
        return item
    return {**{k: v for k, v in item.items() if k not in ("object", "object_version")}, "digest": digest}


def _sorted_set(items: list) -> list:
    out: dict[bytes, Any] = {}
    for item in items:
        out.setdefault(_jcs(item), item)
    return [out[k] for k in sorted(out)]


def key_body(body: Mapping[str, Any], *, ids: Mapping[str, str] | None = None,
             files: Mapping[FileKey, str] | None = None) -> dict:
    """The body as version_key sees it (for tests and for showing why two versions differ)."""
    problems: list[str] = []
    data = canon._normalize({k: v for k, v in body.items() if k not in LEFT_OUT}, problems)
    if problems:
        raise canon.CanonError("; ".join(problems))
    scope = data.get("scope")
    if isinstance(scope, dict):
        data["scope"] = {k: v for k, v in scope.items() if k != "visibility"}
    for field in FILES:
        if isinstance(data.get(field), list):
            data[field] = [_file(item, files or {}) for item in data[field]]
    data = _ids(data, ids or {})
    for field in TEXTS:
        if field in data:
            data[field] = _texts(data[field])
    for field in SETS:
        if isinstance(data.get(field), list):
            data[field] = _sorted_set(data[field])
    content = data.get("content")
    if isinstance(content, dict) and isinstance(content.get("values"), list):
        values = []
        for v in content["values"]:
            if isinstance(v, dict) and isinstance(v.get("qualifiers"), list):
                v = {**v, "qualifiers": _sorted_set(v["qualifiers"])}
            values.append(v)
        data["content"] = {**content, "values": _sorted_set(values)}
    return canon._clean(data)


def version_key(body: Mapping[str, Any], *, ids: Mapping[str, str] | None = None,
                files: Mapping[FileKey, str] | None = None) -> str:
    """The key of the content of a version: equal keys mean the same version (see the module text)."""
    return f"{KEY_VERSION}:" + hashlib.sha256(_jcs(key_body(body, ids=ids, files=files))).hexdigest()


# --- the proven common revision ---

@dataclass(frozen=True)
class Revision:
    """One revision as the base search needs it. id is the wire id (sync_ids), key its version_key."""
    id: str
    key: str
    content_hash: str | None = None
    origin_hash: str | None = None      # provenance.origin_revision_hash written by an import


@dataclass(frozen=True)
class Common:
    """The proven common revision: own is the base text (always an own revision), cloud the matching cloud one;
    how is the strongest proof of the pair: revision (same id and key), origin (origin_revision_hash), key."""
    own: Revision
    cloud: Revision
    how: str


def revision(id: str, body: Mapping[str, Any], *, content_hash: str | None = None,
             ids: Mapping[str, str] | None = None, files: Mapping[FileKey, str] | None = None) -> Revision:
    """A Revision from a stored body; content_hash is the stored one (computed when not given)."""
    if content_hash is None:
        try:
            content_hash = canon.content_hash(dict(body))
        except canon.CanonError:
            content_hash = None
    origin = (body.get("provenance") or {}).get("origin_revision_hash")
    return Revision(id=str(id), key=version_key(body, ids=ids, files=files), content_hash=content_hash,
                    origin_hash=origin if isinstance(origin, str) else None)


def common_revision(own: Sequence[Revision], cloud: Sequence[Revision]) -> Common | None:
    """The proven common revision of two histories, each oldest first; None when nothing is proven.

    The base is the last common text, never a later own edit: an edit keeps provenance.origin_revision_hash, and a
    deliberate return to an earlier text is an own change. Each proof finds its pair:
    1. revision: the same revision id with the same key; the newest such pair;
    2. origin: an own revision carries the hash of a cloud revision (the record came home from a bundle of the server):
       the oldest own revision that carries it, the import itself; or a cloud revision carries the hash of an own
       revision (it went to the server in a bundle): that own revision and the oldest cloud revision that carries it;
    3. key: the newest cloud revision whose key one of the own revisions has, and the oldest own revision with it.
    The pair with the newest cloud revision wins, and of equal ones the proof named first: when both sides later
    reached the same text again, that text is the base, not the older one with the same id (review round 3,
    actions-9: only changes after it count). A revision id alone proves nothing: it must come with the same key."""
    found: list[tuple[int, int, Common]] = []          # (cloud index, proof order, pair)
    at = {id(r): i for i, r in enumerate(cloud)}
    by_id = {r.id: r for r in own}
    for theirs in reversed(cloud):
        mine = by_id.get(theirs.id)
        if mine is not None and mine.key == theirs.key:
            found.append((at[id(theirs)], 0, Common(own=mine, cloud=theirs, how="revision")))
            break
    origin: Common | None = None
    for mine in own:                                    # oldest first: the import, not a later edit
        if mine.origin_hash:
            for theirs in reversed(cloud):
                if theirs.content_hash == mine.origin_hash:
                    origin = Common(own=mine, cloud=theirs, how="origin")
                    break
            if origin is not None:
                break
    if origin is None:
        for theirs in cloud:                            # oldest first: the cloud copy of the bundle, not a later edit
            if theirs.origin_hash:
                mine = next((m for m in own if m.content_hash == theirs.origin_hash), None)
                if mine is not None:
                    origin = Common(own=mine, cloud=theirs, how="origin")
                    break
    if origin is not None:
        found.append((at[id(origin.cloud)], 1, origin))
    first_with_key: dict[str, Revision] = {}
    for mine in own:
        first_with_key.setdefault(mine.key, mine)
    for theirs in reversed(cloud):
        mine = first_with_key.get(theirs.key)
        if mine is not None:
            found.append((at[id(theirs)], 2, Common(own=mine, cloud=theirs, how="key")))
            break
    if not found:
        return None
    return max(found, key=lambda x: (x[0], -x[1]))[2]
