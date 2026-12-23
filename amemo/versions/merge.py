"""Merging three texts of one record: the base, the own version and the cloud one (specification
2026-12-23-amemo-record-versions-design, «Объединение»; the check, scenarios: «Merge by parts» and «Text by
paragraphs»).

merge3 is a pure function: the same three bodies, the same renames and the same choices give the same body on any
computer. A part is a place to choose only when both sides changed it after the base in different ways.

Every field of the record body has a rule (RULES, built from merges.FIELD_RULES so that a new schema field without a
rule fails tests/test_versions_merge.py as it fails tests/test_merges.py):
- single: kind, edition_of, dates, rank, basis, and the parts of scope, content.formula and content.table: one place;
- lang: the label, summary_plain and retrieval_context: one place per language;
- text: body and description per language, by units: one line is a unit, a fenced code block is one unit, blank lines
  belong to the unit above. Neighbouring units are no conflict. Both sides added different units at one point: both
  stay, the cloud ones first, with no question (the point is listed in both_added for the preview);
- set: tags, aliases, codes, about, derived_from, sources, attachments, qualifiers: (base less what either side
  removed) plus what either side added; never a question;
- content: values by property with their qualifiers (merges' value key), formula and table: one place each;
- map: external_ids, one place per key;
- own: key, provenance, confidence and scope.visibility always stay own; ref is dropped.

Without a base (no proven common past) sets are united and every other difference is a place with the own value
preset, so nothing is taken silently and a bulk action can skip the record.

Tag renames recorded on either side since the base are first replayed on the base and on the other side
(migrate.writer.renamed), else every line with the tag would look changed.

Choices: {place path: "own" | "cloud" | "both" | {"write": value}}; "both" (cloud then own) only for text places.
Until every place is chosen, the body holds the own value there and Merge.done is false: it must not be written.
merges._merge_text is not used: it appends whole texts and has no base.
"""
from __future__ import annotations

import difflib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from .. import merges
from ..migrate import writer
from . import content

_FROM_MERGES = {"skip": "drop", "survivor": "own", "same": "single", "label": "lang", "union": "set", "text": "text",
                "content": "content", "map": "map", "single": "single"}
_DIFFERENT_HERE = {"confidence": "own", "scope": "scope", "summary_plain": "lang", "retrieval_context": "lang"}
RULES: dict[str, str] = {f: _DIFFERENT_HERE.get(f, _FROM_MERGES[r]) for f, r in merges.FIELD_RULES.items()}
SCOPE_RULES = {"project": "single", "discipline": "single", "visibility": "own"}
CONTENT_RULES = {"values": "values", "formula": "single", "table": "single"}
MAX_UNITS = 5000                        # a longer text is one place when both sides changed it
CHOICES = ("own", "cloud", "both")
EMPTY = (None, [], {}, "")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")


class MergeError(ValueError):
    """A choice that cannot be applied: code bad_choice."""

    def __init__(self, message: str, code: str = "bad_choice"):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Place:
    """A place to choose: path names it (label.ru, kind, content.values[load@temperature=20Cel], body.ru@3-5 for
    units 3 to 5 of the base text); base, own and cloud are the values there (for text: the text of the units);
    preset is "own" when there is no base, else None (nothing is chosen in advance); text tells a text place."""
    path: str
    base: Any
    own: Any
    cloud: Any
    preset: str | None = None
    text: bool = False


@dataclass
class Merge:
    """The merged body; places still to choose; chosen — the choices applied, by path; both_added — text places where
    both sides added units at one point (both kept, cloud first); unused — choices for no place."""
    body: dict
    places: list[Place] = field(default_factory=list)
    chosen: dict[str, Any] = field(default_factory=dict)
    both_added: list[str] = field(default_factory=list)
    unused: list[str] = field(default_factory=list)

    @property
    def done(self) -> bool:
        return not self.places


def _key(value: Any) -> str:
    return merges._key(None if value in EMPTY else value)


def _same(a: Any, b: Any) -> bool:
    return _key(a) == _key(b)


class _Run:
    def __init__(self, choices: Mapping[str, Any], based: bool):
        self.choices = dict(choices)
        self.based = based
        self.out = Merge(body={})
        self.used: set[str] = set()

    def choice(self, path: str, text: bool) -> Any:
        if path not in self.choices:
            return None
        self.used.add(path)
        pick = self.choices[path]
        if isinstance(pick, dict) and set(pick) == {"write"}:
            return pick
        if pick not in CHOICES or (pick == "both" and not text):
            raise MergeError(f"{path}: the choice {pick!r} — own, cloud{', both' if text else ''} or "
                             "{'write': value} is required")
        return pick

    def place(self, path: str, base: Any, own: Any, cloud: Any) -> Any:
        """One place of a single value: the result, or own with the place listed."""
        if _same(own, cloud):
            return own
        if self.based and _same(own, base):
            return cloud
        if self.based and _same(cloud, base):
            return own
        pick = self.choice(path, text=False)
        if pick is None:
            self.out.places.append(Place(path, base if self.based else None, own, cloud,
                                         preset=None if self.based else "own"))
            return own
        self.out.chosen[path] = pick
        return pick["write"] if isinstance(pick, dict) else (own if pick == "own" else cloud)


# --- sets ---

def _set_key(item: Any) -> str:
    return content._jcs(content._file(item, {})).decode() if isinstance(item, dict) else merges._key(item)


def _merge_set(base: list | None, own: list | None, cloud: list | None, based: bool) -> list:
    """(base less what either side removed) plus what either side added; own order first. No base: the union."""
    b = {_set_key(x) for x in base or []} if based else set()
    c = {_set_key(x) for x in cloud or []}
    out, seen = [], set()
    for x in own or []:
        k = _set_key(x)
        if k in seen or (k in b and k not in c):            # removed by the cloud
            continue
        out.append(x)
        seen.add(k)
    for x in cloud or []:
        k = _set_key(x)
        if k in seen or k in b:                             # in the base and not in own: removed at home
            continue
        out.append(x)
        seen.add(k)
    return out


# --- text by units ---

def units(text: str) -> list[str]:
    """The units of a text: a line, or a fenced code block whole; blank lines after it belong to it. Blank lines at the
    very start are a unit of their own. "\\n".join(units(t)) == t."""
    lines = text.split("\n")
    out: list[str] = []
    i = 0
    if lines and not lines[0].strip():
        j = 0
        while j < len(lines) and not lines[j].strip():
            j += 1
        if j == len(lines):
            return [text]
        out.append("\n".join(lines[:j]))
        i = j
    while i < len(lines):
        m = _FENCE.match(lines[i])
        j = i + 1
        if m:
            mark = m.group(1)
            while j < len(lines):
                closing = lines[j].strip()
                j += 1
                if closing and set(closing) == {mark[0]} and len(closing) >= len(mark):
                    break
        while j < len(lines) and not lines[j].strip():
            j += 1
        out.append("\n".join(lines[i:j]))
        i = j
    return out


def _ident(unit: str) -> str:
    return unit.rstrip()


def _words(region: list[str]) -> list[str]:
    """A region without its blank lines: two sides that differ only there made the same change."""
    return [line.rstrip() for unit in region for line in unit.split("\n") if line.strip()]


def _ops(base: list[str], side: list[str]) -> list[tuple[str, int, int, int, int]]:
    return difflib.SequenceMatcher(None, [_ident(u) for u in base], [_ident(u) for u in side],
                                   autojunk=False).get_opcodes()


def _locate(ops, p: int, after_insert: bool, end: int) -> int:
    for tag, i1, i2, j1, j2 in ops:
        if tag == "insert" and i1 == p:
            return j2 if after_insert else j1
        if i1 == p:
            return j1
        if tag == "equal" and i1 < p < i2:
            return j1 + (p - i1)
    return end


def _touches(a1: int, a2: int, b1: int, b2: int) -> bool:
    if a1 == a2 and b1 == b2:
        return a1 == b1
    if a1 == a2:
        return b1 < a1 < b2
    if b1 == b2:
        return a1 < b1 < a2
    return max(a1, b1) < min(a2, b2)


def _merge_lines(run: _Run, path: str, base: str, own: str, cloud: str) -> str:
    B, O, C = units(base), units(own), units(cloud)
    if max(len(B), len(O), len(C)) > MAX_UNITS:
        return _whole_text(run, path, base, own, cloud)
    ops = {"own": _ops(B, O), "cloud": _ops(B, C)}
    sides = {"own": O, "cloud": C}
    edits = sorted((i1, i2, side) for side, side_ops in ops.items()
                   for tag, i1, i2, _j1, _j2 in side_ops if tag != "equal")
    clusters: list[list] = []                                   # [lo, hi, {sides}]
    for i1, i2, side in edits:
        last = clusters[-1] if clusters else None
        if last is not None and _touches(last[0], last[1], i1, i2):
            last[0], last[1] = min(last[0], i1), max(last[1], i2)
            last[2].add(side)
        else:
            clusters.append([i1, i2, {side}])

    def region(side: str, lo: int, hi: int) -> list[str]:
        X, side_ops = sides[side], ops[side]
        if lo == hi:
            return X[_locate(side_ops, lo, False, len(X)):_locate(side_ops, lo, True, len(X))]
        return X[_locate(side_ops, lo, True, len(X)):_locate(side_ops, hi, False, len(X))]

    def kept(i: int) -> str:
        o = O[_locate(ops["own"], i, True, len(O))]
        c = C[_locate(ops["cloud"], i, True, len(C))]
        return c if o == B[i] else o

    def settle(lo: int, hi: int, present: set[str]) -> list[str]:
        if present == {"own"}:
            return region("own", lo, hi)
        if present == {"cloud"}:
            return region("cloud", lo, hi)
        mine, theirs = region("own", lo, hi), region("cloud", lo, hi)
        if _words(mine) == _words(theirs):                     # the same change, maybe with other blank lines
            return mine
        if lo == hi:
            run.out.both_added.append(f"{path}@{lo}")
            return theirs + mine
        where = f"{path}@{lo}-{hi}"
        pick = run.choice(where, text=True)
        if pick is None:
            run.out.places.append(Place(where, "\n".join(B[lo:hi]), "\n".join(mine), "\n".join(theirs), text=True))
            return mine
        run.out.chosen[where] = pick
        if isinstance(pick, dict):
            return [pick["write"]] if isinstance(pick["write"], str) and pick["write"] else []
        return {"own": mine, "cloud": theirs, "both": theirs + mine}[pick]

    out: list[str] = []
    k = 0
    i = 0
    while i <= len(B):
        while k < len(clusters) and clusters[k][0] == i and clusters[k][1] == i:
            out.extend(settle(i, i, clusters[k][2]))
            k += 1
        if k < len(clusters) and clusters[k][0] == i:
            lo, hi, present = clusters[k]
            out.extend(settle(lo, hi, present))
            k += 1
            i = hi
            continue
        if i < len(B):
            out.append(kept(i))
        i += 1
    return "\n".join(out)


def _whole_text(run: _Run, path: str, base: Any, own: Any, cloud: Any) -> Any:
    pick = run.choice(path, text=True)
    if pick is None:
        run.out.places.append(Place(path, base if run.based else None, own, cloud,
                                    preset=None if run.based else "own", text=True))
        return own
    run.out.chosen[path] = pick
    if isinstance(pick, dict):
        return pick["write"]
    return {"own": own, "cloud": cloud, "both": f"{cloud}\n\n{own}"}[pick]


def _text(run: _Run, path: str, base: Any, own: Any, cloud: Any) -> Any:
    if _same(own, cloud):
        return own
    if run.based and _same(own, base):
        return cloud
    if run.based and _same(cloud, base):
        return own
    if not all(isinstance(v, str) or v in EMPTY for v in (base, own, cloud)):
        return run.place(path, base, own, cloud)
    if not run.based:
        return _whole_text(run, path, base, own, cloud)
    return _merge_lines(run, path, base or "", own or "", cloud or "") or None


# --- parts of the body ---

def _langs(*values: Any) -> list[str]:
    seen: list[str] = []
    for v in values:
        for lang in v or {}:
            if lang not in seen:
                seen.append(lang)
    return sorted(seen)


def _per_lang(run: _Run, name: str, base: Any, own: Any, cloud: Any, one) -> Any:
    if not all(isinstance(v, dict) or v in EMPTY for v in (base, own, cloud)):
        return run.place(name, base, own, cloud)
    out = {}
    for lang in _langs(base, own, cloud):
        b, o, c = ((v or {}).get(lang) for v in (base, own, cloud))
        value = one(run, f"{name}.{lang}", b, o, c)
        if value not in EMPTY:
            out[lang] = value
    return out


def _map(run: _Run, name: str, base: Any, own: Any, cloud: Any, rules: Mapping[str, str] | None = None) -> Any:
    if not all(isinstance(v, dict) or v in EMPTY for v in (base, own, cloud)):
        return run.place(name, base, own, cloud)
    out = {}
    for k in _langs(base, own, cloud):
        b, o, c = ((v or {}).get(k) for v in (base, own, cloud))
        rule = (rules or {}).get(k, "single")
        value = o if rule == "own" else run.place(f"{name}.{k}", b, o, c)
        if value not in EMPTY:
            out[k] = value
    return out


def _vkey(v: Any) -> str:
    """merges' value key: a value is its property with its qualifiers."""
    if not isinstance(v, dict):
        return merges._key(v)
    return merges._key([v.get("property"), v.get("qualifiers") or []])


def _values(run: _Run, base: Any, own: Any, cloud: Any) -> list:
    def groups(values):
        out: dict[str, list] = {}
        for v in values or []:
            out.setdefault(_vkey(v), []).append(v)
        return out
    b, o, c = groups(base), groups(own), groups(cloud)
    order = list(o) + [k for k in c if k not in o] + [k for k in b if k not in o and k not in c]
    out: list = []
    for k in order:
        sample = (o.get(k) or c.get(k) or b.get(k))[0]
        chosen = run.place(f"content.values[{merges._value_name(sample)}]", b.get(k), o.get(k), c.get(k))
        out.extend(chosen or [])
    return out


def _content(run: _Run, base: Any, own: Any, cloud: Any) -> Any:
    if not all(isinstance(v, dict) or v in EMPTY for v in (base, own, cloud)):
        return run.place("content", base, own, cloud)
    out = {}
    for part in _langs(base, own, cloud):
        b, o, c = ((v or {}).get(part) for v in (base, own, cloud))
        if CONTENT_RULES.get(part) == "values":
            value = _values(run, b, o, c) if run.based else _values(run, None, o, c)
        else:
            value = run.place(f"content.{part}", b, o, c)
        if value not in EMPTY:
            out[part] = value
    return out


def merge3(base: Mapping[str, Any] | None, own: Mapping[str, Any], cloud: Mapping[str, Any], *,
           choices: Mapping[str, Any] | None = None, renames_own: Sequence[tuple[str, str]] = (),
           renames_cloud: Sequence[tuple[str, str]] = ()) -> Merge:
    """Merge the cloud version into the own one over their base (None: no proven common past); see the module text.
    renames_own and renames_cloud: tag renames (from, to) recorded on each side since the base, in order."""
    based = base is not None
    base = dict(base or {})
    own, cloud = dict(own), dict(cloud)
    if renames_own or renames_cloud:
        if based:
            base = writer.renamed(writer.renamed(base, list(renames_own)), list(renames_cloud))
        own = writer.renamed(own, list(renames_cloud))
        cloud = writer.renamed(cloud, list(renames_own))
    run = _Run(choices or {}, based)
    body: dict[str, Any] = {}
    fields = list(RULES) + sorted(k for k in {*own, *cloud, *base} if k not in RULES)
    for name in fields:
        rule = RULES.get(name, "single")
        b, o, c = base.get(name), own.get(name), cloud.get(name)
        if rule == "drop":
            continue
        if rule == "own":
            value = o
        elif rule == "set":
            value = _merge_set(b, o, c, based)
        elif rule == "lang":
            value = _per_lang(run, name, b, o, c, lambda r, p, x, y, z: r.place(p, x, y, z))
        elif rule == "text":
            value = _per_lang(run, name, b, o, c, _text)
        elif rule == "content":
            value = _content(run, b, o, c)
        elif rule == "map":
            value = _map(run, name, b, o, c)
        elif rule == "scope":
            value = _map(run, name, b, o, c, SCOPE_RULES)
        else:
            value = run.place(name, b, o, c)
        if value not in EMPTY:
            body[name] = value
    run.out.body = body
    run.out.unused = sorted(set(run.choices) - run.used)
    return run.out


def places_json(result: Merge) -> list[dict]:
    """The places of a merge as plain JSON values, for the HTTP contract."""
    return [json.loads(json.dumps(p.__dict__, ensure_ascii=False, default=str)) for p in result.places]
