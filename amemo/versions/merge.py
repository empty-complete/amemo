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
  belong to the unit above. Neighbouring units are no conflict. Inside a region both sides changed, the units both
  wrote stay once, and only what really differs is a place. Both sides added different units at one point: both
  stay, the cloud ones first, with no question (the point is listed in both_added for the preview); when the text
  is in paragraphs, a blank line keeps the two additions apart;
- set: tags, aliases, codes, about, derived_from, sources, attachments: (base less what either side removed) plus
  what either side added; never a question;
- properties: qualifiers: one place per property that has one value on every side; a property with several values is a
  set, as above;
- content: values by property with their qualifiers (merges' value key), formula and table: one place each;
- map: external_ids, one place per key;
- bib: the card of a document, one place per field: the value in bib, its Latin form in bib_en and its origin in
  bib_by are chosen together;
- own: key, provenance, confidence and scope.visibility always stay own; ref is dropped.

Two values are compared in one form, the form of content.version_key: NFC, texts without spaces at line ends and blank
edges, numbers by RFC 8785 (20.0 is 20), ent: written atm:, qualifiers as a sorted set. What is equal by the version
key is never a place. The result keeps the original values.

Without a base (no proven common past) sets are united and every other difference is a place with the own value
preset, so nothing is taken silently and a bulk action can skip the record.

The words of `description` are the same text in its older place: when the base has them and a version wrote them into
its body, all three are read with one text (_in_one_place).

Tag renames are replayed first on the base and on the other side (migrate.writer.renamed), else every line with the
tag would look changed. When both sides renamed one tag to different names, both new tags stay and the texts use the
own name: no question.

The cost is bounded, so a hostile text cannot hold a server: a text with more than MAX_UNITS units on a side, or whose
comparison would visit more than MAX_PAIRS pairs of equal lines, is one place when both sides changed it.

Choices: {place path: "own" | "cloud" | "both" | {"write": value}}; "both" (cloud then own) only for text places; a
written value must fit the place (a string for texts and titles, a list of values for content.values, never null).
The path of a place ends with a digest of its three values, so a choice made for one text is never applied to
another; Merge.digest covers the whole merge. What one side alone wrote in a text is taken without a question; asked
to lay the texts out (lay, or any choice), merge3 also names every such change (Merge.taken) and the order of the
pieces of each text (Merge.texts), and the choice of the other side at its path leaves it out. Callers that apply a
person's choices use merge_chosen, which refuses a moved version and every choice that matches no place. Until every
place is chosen, the body holds the own value there and Merge.done is false: it must not be written.
merges._merge_text is not used: it appends whole texts and has no base.
"""
from __future__ import annotations

import difflib
import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from .. import canon, merges, search
from .. import lang as lang_
from .. import tags as tags_
from ..migrate import writer
from . import content

_FROM_MERGES = {"skip": "drop", "survivor": "own", "same": "single", "label": "lang", "union": "set", "text": "text",
                "content": "content", "map": "map", "single": "single", "bib": "bib"}
_DIFFERENT_HERE = {"confidence": "own", "scope": "scope", "summary_plain": "lang", "retrieval_context": "lang",
                   "qualifiers": "properties"}
RULES: dict[str, str] = {f: _DIFFERENT_HERE.get(f, _FROM_MERGES[r]) for f, r in merges.FIELD_RULES.items()}
SCOPE_RULES = {"project": "single", "discipline": "single", "visibility": "own"}
CONTENT_RULES = {"values": "values", "formula": "single", "table": "single"}
MAX_UNITS = 2000            # units of a text on one side; above it a text both changed is one place
MAX_PAIRS = 50_000          # pairs of equal lines one comparison may visit (difflib's cost, about 0.25 s); above:
                            # one place. 1000 repeated lines cost 500 000 pairs, which difflib needs some 15 s for
CHOICES = ("own", "cloud", "both")
EMPTY = (None, [], {}, "")
_FENCE_OPEN = re.compile(r"^ {0,3}(?:(`{3,})(?=[^`]*$)|(~{3,}))")
_SETEXT = re.compile(r" {0,3}(?:-+|=+)[ \t]*")


class MergeError(ValueError):
    """A choice that cannot be applied. code: bad_choice (does not fit its place), unknown_choice (matches no place:
    made for another text), version_moved (the digest of the merge is another)."""

    def __init__(self, message: str, code: str = "bad_choice"):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Place:
    """A place to choose: path names it and ends with ~ and a digest of its three values (label.ru~…, kind~…,
    content.values[load@temperature=20Cel]~…, body.ru@3-5~… for units 3 to 5 of the base text); base, own and cloud
    are the values there (for text: the text of the units); preset is "own" when there is no base, else None (nothing
    is chosen in advance); text tells a text place."""
    path: str
    base: Any
    own: Any
    cloud: Any
    preset: str | None = None
    text: bool = False


@dataclass(frozen=True)
class Taken(Place):
    """A piece of a text that only one side changed: it is taken; side — whose it is, own or cloud."""
    side: str = "cloud"


@dataclass
class Merge:
    """The merged body; places still to choose; chosen — the choices applied, by path; both_added — text places where
    both sides added units at one point (both kept, cloud first); unused — choices for no place; digest — of the three
    texts and the renames: what the person saw; taken — the pieces of the texts one side alone changed; texts — for a
    text that differs its pieces in their order: {"text": …} what stands in it, {"id": …} a place or a taken piece."""
    body: dict
    places: list[Place] = field(default_factory=list)
    chosen: dict[str, Any] = field(default_factory=dict)
    both_added: list[str] = field(default_factory=list)
    unused: list[str] = field(default_factory=list)
    digest: str = ""
    taken: list[Taken] = field(default_factory=list)
    texts: dict[str, list[dict]] = field(default_factory=dict)
    first_both: dict[str, int] = field(default_factory=dict)  # first doubled passage, by character in the result

    @property
    def done(self) -> bool:
        return not self.places


# --- one form of comparison ---

def _tidy(value: Any) -> Any:
    if isinstance(value, str):
        return content.clean_text(value)
    if isinstance(value, dict):
        out = {k: _tidy(v) for k, v in value.items()}
        if isinstance(out.get("qualifiers"), list):
            out["qualifiers"] = content._sorted_set(out["qualifiers"])
        return out
    if isinstance(value, list):
        return [_tidy(v) for v in value]
    return value


def _form(value: Any) -> Any:
    """The value as the version key sees it (see the module text)."""
    problems: list[str] = []
    value = _tidy(content._ids(canon._normalize(value, problems), {}))
    return None if value in EMPTY else value


def _key(value: Any) -> str:
    try:
        return content._jcs(_form(value)).decode()
    except Exception:                               # a value RFC 8785 cannot write: compare it as it is
        return json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)


def _same(a: Any, b: Any) -> bool:
    return _key(a) == _key(b)


def _short(*values: Any) -> str:
    return hashlib.sha256(_key(list(values)).encode()).hexdigest()[:10]


def _digest(*values: Any) -> str:
    problems: list[str] = []
    try:
        raw = content._jcs(canon._normalize(list(values), problems))
    except Exception:
        raw = json.dumps(values, ensure_ascii=False, sort_keys=True, default=str).encode()
    return "sha256:" + hashlib.sha256(raw).hexdigest()


class _Run:
    def __init__(self, choices: Mapping[str, Any], based: bool, lay: bool = False):
        self.choices = dict(choices)
        self.based = based
        self.lay = lay or bool(choices)
        self.out = Merge(body={})
        self.used: set[str] = set()
        self.paths: set[str] = set()

    def path(self, where: str, base: Any, own: Any, cloud: Any) -> str:
        path = f"{where}~{_short(base, own, cloud)}"
        n = 2
        while path in self.paths:                     # the same three values at two places: still two paths
            path = f"{where}~{_short(base, own, cloud)}.{n}"
            n += 1
        self.paths.add(path)
        return path

    def choice(self, path: str, fits: str) -> Any:
        """The choice for path, checked against what the place takes: text, string, values or value."""
        if path not in self.choices:
            return None
        self.used.add(path)
        pick = self.choices[path]
        if isinstance(pick, dict) and set(pick) == {"write"}:
            value = pick["write"]
            ok = {"text": isinstance(value, str), "string": isinstance(value, str) and value.strip() != "",
                  "values": isinstance(value, list) and all(isinstance(v, dict) for v in value),
                  "value": value is not None}[fits]
            if not ok:
                raise MergeError(f"{path}: the written value {value!r} does not fit this place")
            return pick
        if pick not in CHOICES or (pick == "both" and fits != "text"):
            raise MergeError(f"{path}: the choice {pick!r} — own, cloud{', both' if fits == 'text' else ''} or "
                             "{'write': value} is required")
        return pick

    def place(self, where: str, base: Any, own: Any, cloud: Any, fits: str = "value") -> Any:
        """One place of a single value: the result, or own with the place listed."""
        if _same(own, cloud):
            return own
        if self.based and _same(own, base):
            return cloud
        if self.based and _same(cloud, base):
            return own
        path = self.path(where, base if self.based else None, own, cloud)
        pick = self.choice(path, fits)
        if pick is None:
            self.out.places.append(Place(path, base if self.based else None, own, cloud,
                                         preset=None if self.based else "own"))
            return own
        self.out.chosen[path] = pick
        return pick["write"] if isinstance(pick, dict) else (own if pick == "own" else cloud)


# --- sets ---

def _set_key(item: Any) -> str:
    return _key(content._file(item, {}) if isinstance(item, dict) else item)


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
    very start are a unit of their own. "\\n".join(units(t)) == t. A backtick fence has no backtick after it (else it
    is inline code); a closing fence is indented by at most three spaces."""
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
        m = _FENCE_OPEN.match(lines[i])
        j = i + 1
        if m:
            mark = m.group(1) or m.group(2)
            closing = re.compile(rf"^ {{0,3}}{re.escape(mark[0])}{{{len(mark)},}}[ \t]*$")
            while j < len(lines):
                j += 1
                if closing.match(lines[j - 1]):
                    break
        while j < len(lines) and not lines[j].strip():
            j += 1
        out.append("\n".join(lines[i:j]))
        i = j
    return out


def _ident(unit: str) -> str:
    return unicodedata.normalize("NFC", unit).rstrip()


def _words(region: list[str]) -> list[str]:
    """A region without its blank lines: two sides that differ only there made the same change."""
    return [_ident(line) for unit in region for line in unit.split("\n") if line.strip()]


def _opcodes(a: list[str], b: list[str]) -> list[tuple[str, int, int, int, int]] | None:
    """difflib's opcodes of two lists of idents, or None when the comparison would cost more than MAX_PAIRS: the
    common beginning and end are cut first, and the cost of the rest is the sum over equal lines of the products of
    their counts."""
    start = 0
    while start < len(a) and start < len(b) and a[start] == b[start]:
        start += 1
    end = 0
    while end < len(a) - start and end < len(b) - start and a[-1 - end] == b[-1 - end]:
        end += 1
    mid_a, mid_b = a[start:len(a) - end], b[start:len(b) - end]
    counts = Counter(mid_b)
    if sum(counts[x] for x in mid_a) > MAX_PAIRS:
        return None
    ops: list[tuple[str, int, int, int, int]] = []
    if start:
        ops.append(("equal", 0, start, 0, start))
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, mid_a, mid_b, autojunk=False).get_opcodes():
        ops.append((tag, i1 + start, i2 + start, j1 + start, j2 + start))
    if end:
        ops.append(("equal", len(a) - end, len(a), len(b) - end, len(b)))
    return ops


def _locate(ops, p: int, after_insert: bool, end: int) -> int:
    for tag, i1, i2, j1, j2 in ops:
        if tag == "insert" and i1 == p:
            return j2 if after_insert else j1
        if i1 == p:
            return j1
        if tag == "equal" and i1 < p < i2:
            return j1 + (p - i1)
    return end


def _joins(lo: int, hi: int, sides: set[str], i1: int, i2: int, side: str) -> bool:
    """Whether an edit joins the region [lo, hi): it overlaps it, or it is an insertion at an edge of the other
    side's change (or that change starts or ends at this side's insertion)."""
    if lo == hi and i1 == i2:
        return lo == i1
    if lo == hi:
        overlap = i1 < lo < i2
    elif i1 == i2:
        overlap = lo < i1 < hi
    else:
        overlap = max(lo, i1) < min(hi, i2)
    if overlap:
        return True
    edge = (i1 == i2 and i1 in (lo, hi)) or (lo == hi and lo in (i1, i2))
    return edge and (side not in sides or len(sides) == 2)


def _apart(acc: list[str], theirs: list[str], mine: list[str]) -> list[str]:
    """Both sides added at one point, cloud first: a blank line between the two additions when the text is in
    paragraphs there or the own addition would turn the line above into a heading."""
    if not theirs or not mine:
        return theirs + mine
    paragraphs = bool(acc) and acc[-1].endswith("\n")
    heading = _SETEXT.fullmatch(mine[0].split("\n", 1)[0]) is not None
    if (paragraphs or heading) and not theirs[-1].endswith("\n"):
        theirs = theirs[:-1] + [_Unit(theirs[-1] + "\n", getattr(theirs[-1], "side", None))]
    return theirs + mine


class _Unit(str):
    """A unit of text that knows which side wrote it (own or cloud)."""
    side: str | None

    def __new__(cls, text: str, side: str | None):
        unit = super().__new__(cls, text)
        unit.side = side
        return unit


def _twice(out: list[str], stretch: list[int], base: list[str], own: list[str], cloud: list[str]) -> set[int]:
    """The places in out to leave away. A unit that is not in the base and stands exactly once in own and exactly once
    in cloud stands once in the result, at the cloud's place: both wrote it (an accepted proposal), each side in
    another region. That holds only when the two copies stand in one stretch of changes (stretch[i] of out[i]): at one
    base point or in touching changed regions. With a base unit neither side changed between them, both copies stay:
    the same line under two different headings is two lines. Units that one side wrote several times stay as they
    are."""
    in_base = {_ident(u) for u in base}
    own_n, cloud_n = Counter(_ident(u) for u in own), Counter(_ident(u) for u in cloud)
    out_n = Counter(_ident(u) for u in out)
    twice = {k for k, n in out_n.items() if n > 1 and k and k not in in_base and own_n[k] == 1 and cloud_n[k] == 1}
    if not twice:
        return set()
    where: dict[str, list[int]] = {}
    for i, u in enumerate(out):
        if _ident(u) in twice:
            where.setdefault(_ident(u), []).append(i)
    drop: set[int] = set()
    for at in where.values():
        if len({stretch[i] for i in at}) != 1:
            continue
        keep = next((i for i in at if getattr(out[i], "side", None) == "cloud"), at[0])
        drop.update(i for i in at if i != keep)
    return drop


def _laid(out: list[str], owner: list[str | None], begins: list[tuple[int, str]], drop: set[int]) -> list[dict]:
    """The pieces of a merged text in their order (Merge.texts). begins — where in out each place and taken piece
    starts, also one that left nothing there; owner — whose each unit is, None: plain text."""
    parts: list[dict] = []
    plain: list[str] = []
    for i in range(len(out) + 1):
        here = [path for at, path in begins if at == i]
        if plain and (here or i == len(out)):
            parts.append({"text": "\n".join(plain)})
            plain = []
        parts.extend({"id": path} for path in here)
        if i < len(out) and owner[i] is None and i not in drop:
            plain.append(out[i])
    return parts


def _merge_lines(run: _Run, path: str, base: str, own: str, cloud: str) -> str:
    B = units(base)
    O = [_Unit(u, "own") for u in units(own)]
    C = [_Unit(u, "cloud") for u in units(cloud)]
    if max(len(B), len(O), len(C)) > MAX_UNITS:
        return _whole_text(run, path, base, own, cloud)
    ib = [_ident(u) for u in B]
    ops_o, ops_c = _opcodes(ib, [_ident(u) for u in O]), _opcodes(ib, [_ident(u) for u in C])
    if ops_o is None or ops_c is None:
        return _whole_text(run, path, base, own, cloud)
    ops = {"own": ops_o, "cloud": ops_c}
    sides = {"own": O, "cloud": C}
    edits = sorted((i1, i2, side) for side, side_ops in ops.items()
                   for tag, i1, i2, _j1, _j2 in side_ops if tag != "equal")
    clusters: list[list] = []                                   # [lo, hi, {sides}, insertion at hi]
    for i1, i2, side in edits:
        last = clusters[-1] if clusters else None
        if last is not None and _joins(last[0], last[1], last[2], i1, i2, side):
            old_hi = last[1]
            last[0], last[1] = min(last[0], i1), max(last[1], i2)
            last[2].add(side)
            last[3] = (i1 == i2 == last[1]) or (last[3] and old_hi == last[1])
        else:
            clusters.append([i1, i2, {side}, i1 == i2])

    def region(side: str, lo: int, hi: int, hi_insert: bool) -> list[str]:
        X, side_ops = sides[side], ops[side]
        return X[_locate(side_ops, lo, False, len(X)):_locate(side_ops, hi, hi_insert, len(X))]

    def kept(i: int) -> str:
        o = O[_locate(ops["own"], i, True, len(O))]
        c = C[_locate(ops["cloud"], i, True, len(C))]
        return c if o == B[i] else o

    def origins(side: str) -> list[tuple]:
        """For every unit of a side: ("k", i) a base unit i it kept, or ("n", i1, i2) a unit it wrote over base
        units i1..i2 (an insertion when i1 == i2)."""
        out: list[tuple] = []
        for tag, i1, i2, j1, j2 in ops[side]:
            for j in range(j1, j2):
                out.append(("k", i1 + j - j1) if tag == "equal" else ("n", i1, i2))
        return out

    where_from = {"own": origins("own"), "cloud": origins("cloud")}
    changed = {side: {i for tag, i1, i2, _j1, _j2 in side_ops if tag != "equal" for i in range(i1, i2)}
               for side, side_ops in ops.items()}
    removed = {side: {i for tag, i1, i2, _j1, _j2 in side_ops if tag == "delete" for i in range(i1, i2)}
               for side, side_ops in ops.items()}

    owner: list[str | None] = []                                # for every unit of out: the place it stands in
    begins: list[tuple[int, str]] = []

    def put(acc: list[str], found: list[str], place: str | None = None) -> None:
        if place is not None:
            begins.append((len(acc), place))
        acc.extend(found)
        owner.extend([place] * len(found))

    def alone(side: str, where: str, base_text: str, left: list[str], wrote: list[str]) -> tuple[list[str], str | None]:
        """What side alone wrote over left, the units of the other one: taken, unless the choice leaves it out."""
        if not run.lay or _words(left) == _words(wrote):
            return wrote, None
        mine, theirs = (wrote, left) if side == "own" else (left, wrote)
        texts = base_text, "\n".join(mine), "\n".join(theirs)
        place = run.path(where, *texts)
        run.out.taken.append(Taken(place, *texts, text=True, side=side))
        pick = run.choice(place, "text")
        if pick is None:
            return wrote, place
        run.out.chosen[place] = pick
        if isinstance(pick, dict):
            return [pick["write"]] if pick["write"] else [], place
        return {"own": mine, "cloud": theirs, "both": wrote}[pick], place

    given: set[int] = set()                                     # base units a taken piece can bring back

    def left_by(side: str, lo: int, hi: int) -> list[str]:
        """The units the other side kept of the base units lo..hi that side changed; each one in one piece alone."""
        other = "own" if side == "cloud" else "cloud"
        found = [i for i in range(lo, hi) if i not in changed[other] and i not in given]
        given.update(found)
        return [sides[other][_locate(ops[other], i, True, len(sides[other]))] for i in found]

    def gone(side: str, j1: int, j2: int) -> list[tuple]:
        """What side took out of the units j1..j2 of the other one, which kept it, as items of ordered: one for every
        run of units that stand together on both sides."""
        other = "own" if side == "cloud" else "cloud"
        runs: list[list[int]] = []                              # a run of base units, and the unit of other after it
        for j in range(j1, j2):
            origin = where_from[other][j]
            if origin[0] != "k" or origin[1] not in removed[side]:
                continue
            if runs and runs[-1][1:] == [origin[1], j]:
                runs[-1][1:] = [origin[1] + 1, j + 1]
            else:
                runs.append([origin[1], origin[1] + 1, j + 1])
        return [(0 if side == "cloud" else 1, lo, ("d", lo, hi), "") for lo, hi, _j in runs]

    doubled: list[int] = []

    def conflict(acc: list[str], where: str, base_text: str, mine: list[str], theirs: list[str]) -> None:
        if _words(mine) == _words([base_text]):              # own left it as the base was: the cloud's
            put(acc, *alone("cloud", where, base_text, mine, theirs))
            return
        if _words(theirs) == _words([base_text]):
            put(acc, *alone("own", where, base_text, theirs, mine))
            return
        place = run.path(where, base_text, "\n".join(mine), "\n".join(theirs))
        pick = run.choice(place, "text")
        if pick is None:
            run.out.places.append(Place(place, base_text, "\n".join(mine), "\n".join(theirs), text=True))
            put(acc, mine, place)
            return
        run.out.chosen[place] = pick
        if isinstance(pick, dict):
            put(acc, [pick["write"]] if pick["write"] else [], place)
        elif pick == "both":
            doubled.append(len(acc))
            put(acc, _apart(acc, theirs, mine), place)
        else:
            put(acc, mine if pick == "own" else theirs, place)

    def ordered(acc: list[str], where: str, items: list[tuple]) -> None:
        """Units of both sides in the order of the base: a kept base unit once; what both wrote at one point, the
        cloud's first; what one side took out leaves only its place (gone)."""
        def at(item):
            origin = item[2]
            if origin[0] == "k":
                return origin[1]
            return origin[1] - 0.5 if origin[1] == origin[2] else origin[1]
        done: set[int] = set()
        group: float | None = None
        span = (0, 0)                                           # the base units the parts were written over
        cloud_part: list[str] = []
        own_part: list[str] = []

        def flush() -> None:
            nonlocal cloud_part, own_part
            theirs, mine = cloud_part, own_part
            whose: dict[str, str | None] = {}
            if group is not None and group % 1:               # added at one point: each side's own piece
                theirs, whose["cloud"] = alone("cloud", where, "", [], theirs)
                mine, whose["own"] = alone("own", where, "", [], mine)
            elif bool(theirs) != bool(mine):                  # one side wrote over units the other one kept
                side = "cloud" if theirs else "own"
                left = left_by(side, *span)
                found, whose[side] = alone(side, where, "\n".join(left), left, theirs or mine)
                theirs, mine = (found, []) if side == "cloud" else ([], found)
            both = _apart(acc, theirs, mine)
            put(acc, both[:len(theirs)], whose.get("cloud"))
            put(acc, both[len(theirs):], whose.get("own"))
            cloud_part, own_part = [], []

        for item in sorted(items, key=lambda x: (at(x), x[2][0] == "k", x[0], x[1])):
            if at(item) != group:
                flush()
                group = at(item)
            origin = item[2]
            if origin[0] == "n":
                span = origin[1:]
                (cloud_part if item[0] == 0 else own_part).append(item[3])
            elif origin[0] == "d":
                flush()
                side = "cloud" if item[0] == 0 else "own"
                left = left_by(side, *origin[1:])
                put(acc, *alone(side, where, "\n".join(left), left, []))
            elif origin[1] not in done:
                flush()
                done.add(origin[1])
                put(acc, [item[3]])
        flush()

    def settle(acc: list[str], lo: int, hi: int, present: set[str], hi_insert: bool) -> None:
        where = f"{path}@{lo}-{hi}"
        base_text = "\n".join(B[lo:hi])
        if len(present) == 1:
            side, = present
            left = region("own" if side == "cloud" else "cloud", lo, hi, hi_insert)
            put(acc, *alone(side, where, base_text, left, region(side, lo, hi, hi_insert)))
            return
        o1, o2 = _locate(ops["own"], lo, False, len(O)), _locate(ops["own"], hi, hi_insert, len(O))
        c1, c2 = _locate(ops["cloud"], lo, False, len(C)), _locate(ops["cloud"], hi, hi_insert, len(C))
        mine, theirs = O[o1:o2], C[c1:c2]
        if _words(mine) == _words(theirs):                     # the same change, maybe with other blank lines
            put(acc, mine)
            return
        both = changed["own"] & changed["cloud"] & set(range(lo, hi))   # base units both sides changed
        pairs = _opcodes([_ident(u) for u in mine], [_ident(u) for u in theirs])
        if pairs is None:
            conflict(acc, where, base_text, mine, theirs)
            return
        added = False
        for tag, a1, a2, b1, b2 in pairs:
            if tag == "equal":                                 # written by both: once
                put(acc, mine[a1:a2])
                continue
            # a base unit one side kept and the other changed: the change wins
            m = [(1, j, where_from["own"][j], O[j]) for j in range(o1 + a1, o1 + a2)
                 if not (where_from["own"][j][0] == "k" and where_from["own"][j][1] in changed["cloud"])]
            t = [(0, j, where_from["cloud"][j], C[j]) for j in range(c1 + b1, c1 + b2)
                 if not (where_from["cloud"][j][0] == "k" and where_from["cloud"][j][1] in changed["own"])]
            m_new = [x for x in m if x[2][0] == "n"]
            t_new = [x for x in t if x[2][0] == "n"]
            out_of = gone("cloud", o1 + a1, o1 + a2) + gone("own", c1 + b1, c1 + b2)
            if not m and not t:
                ordered(acc, where, out_of)
                continue
            if _words([x[3] for x in m]) == _words([x[3] for x in t]):
                ordered(acc, where, out_of)
                put(acc, [x[3] for x in m])
            elif m_new and t_new:
                if both:
                    ordered(acc, where, out_of)
                    conflict(acc, where, base_text, [x[3] for x in m], [x[3] for x in t])
                else:                                          # two additions, no base unit changed by both
                    doubled.append(len(acc))
                    ordered(acc, where, m + t + out_of)
                    added = True
            else:
                wrote, empty = (m_new, b1 == b2) if m_new else (t_new, a1 == a2)
                touched = {i for x in wrote for i in range(x[2][1], x[2][2])}
                if both and empty and touched & both:          # changed on one side, removed on the other
                    ordered(acc, where, out_of)
                    conflict(acc, where, base_text, [x[3] for x in m], [x[3] for x in t])
                else:
                    ordered(acc, where, m + t + out_of)
        if added:
            run.out.both_added.append(f"{path}@{lo}")

    out: list[str] = []
    stretch: list[int] = []                                     # for every unit of out: its stretch of changes
    s = 0
    k = 0
    i = 0
    while i <= len(B):
        while k < len(clusters) and clusters[k][0] == i and clusters[k][1] == i:
            settle(out, i, i, clusters[k][2], clusters[k][3])
            k += 1
        if k < len(clusters) and clusters[k][0] == i:
            lo, hi, present, hi_insert = clusters[k]
            settle(out, lo, hi, present, hi_insert)
            k += 1
            i = hi
            stretch.extend([s] * (len(out) - len(stretch)))
            continue
        stretch.extend([s] * (len(out) - len(stretch)))
        if i < len(B):
            put(out, [kept(i)])                                 # a base unit neither side changed ends a stretch
            s += 1
            stretch.append(s)
            s += 1
        i += 1
    drop = _twice(out, stretch, B, O, C)
    if doubled:
        run.out.first_both[path] = sum(len(out[i]) + 1 for i in range(doubled[0]) if i not in drop)
    run.out.texts[path] = _laid(out, owner, begins, drop)
    return "\n".join(u for i, u in enumerate(out) if i not in drop)


def _whole_text(run: _Run, path: str, base: Any, own: Any, cloud: Any) -> Any:
    shown_base = base if run.based else None
    place = run.path(path, shown_base, own, cloud)
    pick = run.choice(place, "text")
    run.out.texts[path] = [{"id": place}]
    side = "cloud" if run.based and _same(own, base) else "own" if run.based and _same(cloud, base) else None
    if side:                                                    # too long for its lines, and only one side wrote
        run.out.taken.append(Taken(place, shown_base, own, cloud, text=True, side=side))
        if pick is None:
            return cloud if side == "cloud" else own
    if pick is None:
        run.out.places.append(Place(place, shown_base, own, cloud, preset=None if run.based else "own", text=True))
        return own
    run.out.chosen[place] = pick
    if isinstance(pick, dict):
        return pick["write"]
    if pick == "both":
        run.out.first_both[path] = 0
    return {"own": own, "cloud": cloud, "both": f"{cloud}\n\n{own}"}[pick]


def _text(run: _Run, path: str, base: Any, own: Any, cloud: Any) -> Any:
    if _same(own, cloud):
        return own
    texts = all(isinstance(v, str) or v in EMPTY for v in (base, own, cloud))
    if run.based and (_same(own, base) or _same(cloud, base)):
        whole = cloud if _same(own, base) else own
        if not run.lay or not texts:
            return whole
        chosen = len(run.out.chosen)
        merged = _merge_lines(run, path, base or "", own or "", cloud or "") or None
        return merged if len(run.out.chosen) > chosen else whole
    if not texts:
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
    """merges' value key in the comparison form: a value is its property with its qualifiers (a sorted set)."""
    if not isinstance(v, dict):
        return _key(v)
    return _key([v.get("property"), v.get("qualifiers") or []])


def qualifier_text(q: Mapping[str, Any]) -> str:
    """The value of a qualifier as text: its amount, text, bounds or state, with the unit."""
    if q.get("amount") is not None:
        value = f"{q['amount']}"
    elif q.get("value_text") is not None:
        value = f"{q['value_text']}"
    elif q.get("lower_bound") is not None or q.get("upper_bound") is not None:
        value = f"{q.get('lower_bound', '')}..{q.get('upper_bound', '')}"
    else:
        value = f"{q.get('value_state') or ''}"
    return f"{value}{q.get('unit') or ''}"


def _qualifier_name(q: Any) -> str:
    return f"{q.get('property')}={qualifier_text(q)}" if isinstance(q, dict) else _key(q)


def _properties(run: _Run, base: Any, own: Any, cloud: Any) -> list:
    """The qualifiers of a record. A form keeps one value per property: two sides that changed it are a place, else
    both values would stand and the next edit would drop one of them. Several values of a property are a set."""
    def groups(items):
        out: dict[str, list] = {}
        for q in items or []:
            out.setdefault(str(q.get("property")) if isinstance(q, dict) else _key(q), []).append(q)
        return out
    b, o, c = groups(base if run.based else None), groups(own), groups(cloud)
    out: list = []
    for k in list(o) + [k for k in c if k not in o]:
        sides = [g.get(k) or [] for g in (b, o, c)]
        if max(map(len, sides)) > 1 or not (run.based or all(sides[1:])):
            out.extend(_merge_set(*sides, run.based))
            continue
        value = run.place(f"qualifiers.{k}", *(s[0] if s else None for s in sides))
        if value is not None:
            out.append(value)
    return out


def _value_name(v: Any) -> str:
    """The name of a value in a place: property and every qualifier with its value, text, bounds or state."""
    if not isinstance(v, dict):
        return _key(v)
    qualifiers = sorted(v.get("qualifiers") or [], key=_key)
    return "@".join([str(v.get("property"))] + [_qualifier_name(q) for q in qualifiers])


def _values(run: _Run, base: Any, own: Any, cloud: Any) -> list:
    def groups(values):
        out: dict[str, list] = {}
        for v in values or []:
            out.setdefault(_vkey(v), []).append(v)
        return out
    b, o, c = groups(base), groups(own), groups(cloud)
    order = list(o) + [k for k in c if k not in o] + [k for k in b if k not in o and k not in c]
    names: dict[str, str] = {}
    out: list = []
    for k in order:
        sample = (o.get(k) or c.get(k) or b.get(k))[0]
        name = _value_name(sample)
        if names.setdefault(name, k) != k:                      # two groups print alike: tell them apart
            name = f"{name}#{hashlib.sha256(k.encode()).hexdigest()[:6]}"
        chosen = run.place(f"content.values[{name}]", b.get(k), o.get(k), c.get(k), fits="values")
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


# --- tag renames ---

def _final(pairs: Sequence[tuple[str, str]]) -> dict[str, str]:
    """Folded source → final name of a list of renames in order, following chains (a→b, then b→c gives a→c)."""
    out: dict[str, str] = {}
    for a, b in pairs:
        fa = tags_.fold(a)
        for k, v in list(out.items()):
            if tags_.fold(v) == fa:
                out[k] = b
        out.setdefault(fa, b)
    return out


def _replay(base: dict, own: dict, cloud: dict, renames_own: Sequence[tuple[str, str]],
            renames_cloud: Sequence[tuple[str, str]], based: bool) -> tuple[dict, dict, dict]:
    mine, theirs = _final(renames_own), _final(renames_cloud)
    clash = {s: (mine[s], theirs[s]) for s in mine.keys() & theirs.keys()
             if tags_.fold(mine[s]) != tags_.fold(theirs[s])}
    skipped = set(clash)
    cloud_pairs = []
    for a, b in renames_cloud:                                  # the cloud's renames of a clashing tag stay unplayed
        if tags_.fold(a) in skipped:
            skipped.add(tags_.fold(b))
            continue
        cloud_pairs.append((a, b))
    own_pairs = list(renames_own)
    if based:
        base = writer.renamed(writer.renamed(base, own_pairs), cloud_pairs)
    own = writer.renamed(own, cloud_pairs)
    cloud = writer.renamed(cloud, own_pairs)
    for own_name, cloud_name in sorted(clash.values()):
        # both names stay as tags: the own one counts as added; the texts use the own name
        if based and isinstance(base.get("tags"), list):
            base = {**base, "tags": [t for t in base["tags"] if tags_.fold(t) != tags_.fold(own_name)]}
        kept_tags = cloud.get("tags")
        cloud = tags_.rewrite(cloud, cloud_name, own_name)
        if kept_tags is None:
            cloud.pop("tags", None)
        else:
            cloud["tags"] = kept_tags
    return base, own, cloud


def _bib(run: _Run, base: Mapping, own: Mapping, cloud: Mapping) -> dict:
    """The card: one place per bib field, holding its value, Latin form and origin together."""
    fb, fo, fc = merges.bib_fields(dict(base)), merges.bib_fields(dict(own)), merges.bib_fields(dict(cloud))
    out = {}
    for name in sorted({*fb, *fo, *fc}):
        value = run.place(f"bib.{name}", fb.get(name), fo.get(name), fc.get(name))
        if value not in EMPTY:
            out[name] = value
    return {part: block for part, block in merges.bib_blocks(out).items() if block}


# --- the merge ---

def merge3(base: Mapping[str, Any] | None, own: Mapping[str, Any], cloud: Mapping[str, Any], *,
           choices: Mapping[str, Any] | None = None, renames_own: Sequence[tuple[str, str]] = (),
           renames_cloud: Sequence[tuple[str, str]] = (), lay: bool = False) -> Merge:
    """Merge the cloud version into the own one over their base (None: no proven common past); see the module text.

    lay: the pieces of the texts are named too (Merge.taken, Merge.texts), for a person who looks at the merge.

    renames_own: every tag rename (from, to), in order, that is in the own text and not in the base text: the
    renames recorded in the own history after the own revision whose text the base is, and since the last «Обновить»
    (which made the own text the cloud text). «Оставить мою», «Объединить» and sending do not end this list: after
    them the base is the cloud text, which does not have the own renames.
    renames_cloud: the renames recorded in the cloud history after the cloud revision that is the base."""
    based = base is not None
    digest = _digest(dict(base) if based else None, dict(own), dict(cloud), [list(p) for p in renames_own],
                     [list(p) for p in renames_cloud])
    base = dict(base or {})
    own, cloud = dict(own), dict(cloud)
    if renames_own or renames_cloud:
        base, own, cloud = _replay(base, own, cloud, renames_own, renames_cloud, based)
    base, own, cloud = _in_one_place(base, own, cloud)
    run = _Run(choices or {}, based, lay)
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
        elif rule == "properties":
            value = _properties(run, b, o, c)
        elif rule == "lang":
            value = _per_lang(run, name, b, o, c, lambda r, p, x, y, z: r.place(p, x, y, z, fits="string"))
        elif rule == "text":
            value = _per_lang(run, name, b, o, c, _text)
        elif rule == "content":
            value = _content(run, b, o, c)
        elif rule == "map":
            value = _map(run, name, b, o, c)
        elif rule == "bib":
            if name == "bib":
                body.update(_bib(run, base, own, cloud))
            continue
        elif rule == "scope":
            value = _map(run, name, b, o, c, SCOPE_RULES)
        else:
            value = run.place(name, b, o, c)
        if value not in EMPTY:
            body[name] = value
    run.out.body = body
    run.out.unused = sorted(set(run.choices) - run.used)
    run.out.digest = digest
    return run.out


def _in_one_place(*sides: dict) -> tuple[dict, ...]:
    """The base and the two versions with their text in one place. An edit by a person writes the words of `description`
    into the body (search.one_text). When one side did, and the other did not or did it too, all three are read that
    way, else the same paragraph would look removed on one side and written on the other."""
    base, *versions = (bool(lang_.texts(side.get("description"))) for side in sides)
    return tuple(search.one_text(side) for side in sides) if base and not all(versions) else sides


def result_digest(body: Mapping[str, Any], main: Any, other: Any) -> str:
    """The digest of a merge result as a preview shows it: the body that will be written and the two heads it was
    made from. The versions routes write only the text whose result digest comes back (decision 5 of the review of
    PR 259): choices that would give another text, or heads that moved, answer version_moved."""
    return _digest(dict(body), str(main), str(other))


def merge_chosen(base: Mapping[str, Any] | None, own: Mapping[str, Any], cloud: Mapping[str, Any], *,
                 choices: Mapping[str, Any], digest: str | None, renames_own: Sequence[tuple[str, str]] = (),
                 renames_cloud: Sequence[tuple[str, str]] = ()) -> Merge:
    """merge3 for a person's choices: MergeError version_moved when digest is not the digest of these texts (the
    person chose on other texts; show the new places), unknown_choice when a choice matches no place. The result may
    still have places the person has not chosen yet."""
    result = merge3(base, own, cloud, choices=choices, renames_own=renames_own, renames_cloud=renames_cloud, lay=True)
    if digest != result.digest:
        raise MergeError("the versions changed since the places were shown", code="version_moved")
    if result.unused:
        raise MergeError(f"choices for no place: {', '.join(result.unused)}", code="unknown_choice")
    return result


def take_whole(main: Mapping[str, Any], proposal: Mapping[str, Any]) -> dict:
    """«Взять целиком»: the proposal's body, with every field that always stays own taken from the main version (key,
    provenance, confidence, scope.visibility): its value, or no field when the main version has none."""
    body = {k: v for k, v in proposal.items() if RULES.get(k) not in ("drop", "own") and k != "scope"}
    for k, rule in RULES.items():
        if rule == "own" and main.get(k) not in EMPTY:
            body[k] = main[k]
    scope = {k: v for k, v in (proposal.get("scope") or {}).items() if SCOPE_RULES.get(k) != "own"} \
        if isinstance(proposal.get("scope"), dict) else {}
    main_scope = main.get("scope") if isinstance(main.get("scope"), dict) else {}
    for k, rule in SCOPE_RULES.items():
        if rule == "own" and main_scope.get(k) not in EMPTY:
            scope[k] = main_scope[k]
    if scope:
        body["scope"] = scope
    return body


def places_json(result: Merge) -> list[dict]:
    """The places of a merge as plain JSON values, for the HTTP contract."""
    return [json.loads(json.dumps(p.__dict__, ensure_ascii=False, default=str)) for p in result.places]
