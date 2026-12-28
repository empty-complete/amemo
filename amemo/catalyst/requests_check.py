"""What the service lets through of the acts a model read in a note (amemo/catalyst/requests.py). One pure function: the
model points at words, the program compares them and decides. Whatever is not on the closed list, was not typed by the
person now or does not name its aim is not done, and the words stay."""
from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import date, timedelta

from .. import enrichment, tags, titles
from . import requests_text as words
from . import who
from .requests_text import Span

ACTS = ("link", "tag", "person", "kind", "folder", "crystal", "title", "date", "again")
OTHER = "other"                                   # a request that is none of these: it stays, with one short line
MOST = 8                                          # acts of one note; more is a pasted list, not a wish
EACH = {"link": 3, "tag": 5, "person": 3}         # and one of each other
LETTER = {"link": "R", "person": "P", "kind": "K", "folder": "F", "crystal": "C"}
LATEST = "R0"                                     # the note the person wrote before this one
SAID_LATEST = ("прошл", "предыдущ", "last", "previous")
SAY_MAX = 400
RELATIVE = {"вчера": -1, "сегодня": 0, "завтра": 1, "yesterday": -1, "today": 0, "tomorrow": 1}
MONTHS = (("январ", "jan"), ("феврал", "feb"), ("март", "mar"), ("апрел", "apr"), ("май", "мая", "мае", "may"),
          ("июн", "jun"), ("июл", "jul"), ("август", "aug"), ("сентябр", "sep"), ("октябр", "oct"), ("ноябр", "nov"),
          ("декабр", "dec"))


@dataclass(frozen=True)
class Note:
    """A note as it was read. new and olds — the words written since he last read it (requests_text.new_places)."""
    text: str
    day: date                                     # of writing
    new: frozenset[Span]
    olds: tuple[str, ...] = ()
    pasted: tuple[Span, ...] = ()
    title: str = ""
    kind: str = "note"
    folder: str = ""
    crystal: uuid.UUID | None = None
    tags: tuple[str, ...] = ()
    about: frozenset[uuid.UUID] = frozenset()
    linked: frozenset[uuid.UUID] = frozenset()
    valid_from: str | None = None
    valid_to: str | None = None
    writable: bool = True                         # an own crystal where Catalyst reads and writes
    whole: bool = True                            # no private words, no card of a document, in use, nothing pending
    fresh: bool = True                            # its head is still the revision that was read
    typed: bool = True                            # the person typed it here (written_here author)


@dataclass(frozen=True)
class Named:
    """A candidate of the turn: a record, a kind or a crystal with its names, a folder with its path."""
    id: object
    names: tuple[str, ...]


@dataclass(frozen=True)
class Lists:
    """What the model was given, by the id it was given under, and the questions only the base can answer."""
    records: dict[str, Named] = field(default_factory=dict)
    kinds: dict[str, Named] = field(default_factory=dict)
    folders: dict[str, Named] = field(default_factory=dict)
    crystals: dict[str, Named] = field(default_factory=dict)
    people: dict[str, Named] = field(default_factory=dict)
    spell: Callable[[str], str] = lambda tag: tag
    allowed: Callable[[str], bool] = lambda kind: True
    decide: Callable[[str, bool, bool], who.Decision] = lambda name, sure, asked: who.DROP
    # the second look (again.py) also hears whom the model chose: (name, the chosen, sure, asked)
    pick: Callable[[str, uuid.UUID | None, bool, bool], who.Decision] | None = None

    def of(self, do: str) -> dict[str, Named]:
        return {"link": self.records, "person": self.people, "kind": self.kinds, "folder": self.folders,
                "crystal": self.crystals}.get(do, {})


@dataclass(frozen=True)
class Act:
    do: str
    say: str
    span: Span
    cut: bool                                     # its words leave the text once it is done
    to: object = None                             # an id, a kind, the path of a folder
    name: str = ""                                # a tag, a title, a day, the word that names a person
    sure: bool = True
    already: bool = False                         # it is so already: only the words go


@dataclass(frozen=True)
class Question:
    kind: str                                     # who, which, link
    say: str
    word: str                                     # as it stands in the text
    name: str                                     # as it is shown
    key: str
    options: tuple[uuid.UUID, ...] = ()
    cut: bool = False


@dataclass
class Checked:
    skipped: int | None = None                    # the check the whole note fell at
    do: list[Act] = field(default_factory=list)
    ask: list[Question] = field(default_factory=list)
    left: list[dict] = field(default_factory=list)          # [{say, why}]: said on the screen in one short line
    refused: list[tuple[int, str]] = field(default_factory=list)


class _Refused(Exception):
    def __init__(self, no: int, why: str | None = None):
        super().__init__(no)
        self.no, self.why = no, why


def check(note: Note, acts, lists: Lists) -> Checked:
    """The acts to carry out, the questions to leave at the record and the requests that stay, by the fourteen checks
    in their order: 1 the record, 2 its head, 3 who typed it, 4 the shape, 5 how many, 6 the words stand there once,
    7 they are new, 8 they are no quotation, 9 they name their aim, 10 a tag, a title, a folder, a kind or a crystal is
    named, 11 a date is, 12 the kind takes the record, 13 folder and crystal are there, 14 it is not so already."""
    out = Checked()
    acts = acts if isinstance(acts, list) else []
    for no, holds in ((2, note.fresh), (3, note.typed), (1, note.whole), (5, len(acts) <= MOST)):
        if not holds:
            out.skipped = no
            return out
    counts: dict[str, int] = {}
    for raw in acts:
        said = raw.get("say") if isinstance(raw, dict) and isinstance(raw.get("say"), str) else ""
        try:
            act = _shape(raw, lists)
            span, inside = _place(note, act)
            if not note.writable:
                raise _Refused(1, "rights" if words.asks(act["say"]) else None)
            if act["do"] == OTHER:
                raise _Refused(4, "unknown" if words.asks(act["say"]) else None)
            counts[act["do"]] = counts.get(act["do"], 0) + 1
            if counts[act["do"]] > EACH.get(act["do"], 1):
                raise _Refused(5)
            made = _AIMS[act["do"]](note, act, lists, inside)
        except _Refused as e:
            out.refused.append((e.no, said))
            if e.why:
                out.left.append({"say": said, "why": e.why})
            continue
        if isinstance(made, Question):
            if all((made.kind, made.key) != (q.kind, q.key) for q in out.ask):
                out.ask.append(made)
        else:
            twice = any((made.do, made.to, made.name) == (a.do, a.to, a.name) for a in out.do)
            out.do.append(replace(made, say=act["say"], span=span, cut=act["cut"] and words.asks(act["say"]),
                                  already=made.already or twice))
    return out


def _shape(raw, lists: Lists) -> dict:
    if not isinstance(raw, dict) or raw.get("do") not in (*ACTS, OTHER):
        raise _Refused(4)
    do, say, to, like, name = (raw.get(k) for k in ("do", "say", "to", "like", "name"))
    if not isinstance(say, str) or not say.strip() or len(say) > SAY_MAX or not isinstance(raw.get("cut", False), bool):
        raise _Refused(4)
    if name is not None and not isinstance(name, str) or not isinstance(raw.get("sure", True), bool):
        raise _Refused(4)
    known = lists.of(do)
    ids = [to] if to is not None else []
    if like is not None and not isinstance(like, list):
        raise _Refused(4)
    ids += like or []
    if len(ids) > 4 or any(not isinstance(i, str) or i not in known for i in ids):
        raise _Refused(4)                         # an id of another list, or of none
    return {"do": do, "say": say.strip(), "cut": raw.get("cut", False), "to": to, "like": like or [],
            "name": (name or "").strip(), "sure": raw.get("sure", True)}


def _place(note: Note, act: dict) -> tuple[Span, bool]:
    """Where the words of the act stand, and whether that is a quotation or a pasted piece (only a person is let
    through from there)."""
    text, say = note.text, act["say"]
    found = [(m.start(), m.end()) for m in re.finditer(re.escape(say), text) if _edges(text, m.start(), m.end())]
    mention = act["do"] == "person" and not act["cut"]
    if not found or len(found) > 1 and not mention:
        raise _Refused(6)
    fresh = [s for s in found if words.is_new(s, text, note.new, note.olds)]
    if not fresh:
        raise _Refused(7)
    places = sorted([*words.quoted(text), *note.pasted])
    for span in fresh:
        rest = words.outside(span, places, text)
        if rest == say or rest and words.asks(rest):
            return span, False                    # «назови «Запас»»: the request itself is no quotation
    if act["do"] != "person":
        raise _Refused(8)
    act["cut"] = False
    return fresh[0], True


def _edges(text: str, start: int, end: int) -> bool:
    """The words begin and end where words do."""
    return not (start and text[start - 1].isalnum() and text[start].isalnum()) \
        and not (end < len(text) and text[end - 1].isalnum() and text[end].isalnum())


def _names(names, say: str) -> bool:
    """One of the names begins with a word of the request: letters of a preposition are not a name."""
    said = [w for w in who.words(say) if len(w) > 2 or w.isdigit()]
    aims = [w for w in said if not words.asks(w)] or said
    for name in names:
        mine = [w for w in who.words(name) if len(w) > 2 or w.isdigit()] or who.words(name)
        if any(who.begins(a, b) for a in mine for b in aims):
            return True
    return False


def _link(note: Note, act: dict, lists: Lists, _inside: bool):
    known, to = lists.records, act["to"]
    if to == LATEST:
        if not any(w.startswith(SAID_LATEST) for w in who.words(act["say"])):
            raise _Refused(9, "unknown")
    elif to is None or not _names(known[to].names, act["say"]):
        options = [i for i in dict.fromkeys([*([to] if to else []), *act["like"]]) if i != LATEST]
        shown = act["name"] if who.key(act["name"]) and act["name"] in act["say"] else act["say"]
        return Question("link", act["say"], act["say"], shown[:SAY_MAX], who.key(shown),
                        tuple(known[i].id for i in options[:3]), act["cut"] and words.asks(act["say"]))
    return Act("link", "", (0, 0), False, known[to].id, already=known[to].id in note.linked)


def _tag(note: Note, act: dict, lists: Lists, _inside: bool) -> Act:
    try:
        name = tags.clean(act["name"])
    except tags.TagError:
        name = ""
    said = who.words(act["say"])
    if not tags.valid(name) or not all(any(who.begins(a, b) for b in said) for a in who.words(name)):
        raise _Refused(10, "unknown")
    name = lists.spell(name)
    return Act("tag", "", (0, 0), False, name=name, already=tags.fold(name) in {tags.fold(t) for t in note.tags})


def _person(note: Note, act: dict, lists: Lists, inside: bool):
    said = who.words(act["say"])
    name = act["name"] if act["name"] and who.words(act["name"]) and all(
        any(who.alike(a, b) for b in said) for a in who.words(act["name"])) else ""
    if not name:
        name = act["say"] if not words.asks(act["say"]) and len(said) <= 4 else ""
    asked = act["cut"] and words.asks(act["say"])
    if not who.key(name):
        raise _Refused(9, "unknown" if asked else None)
    if lists.pick is None:
        found = lists.decide(name, act["sure"], asked)
        if here := next((p for p in found.options if p in note.about), None):
            found = who.Decision("bind", here)    # one of them stands at the record already: nothing to ask
    else:
        found = lists.pick(name, lists.people[act["to"]].id if act["to"] else None, act["sure"], asked)
    if found.do == "bind":
        return Act("person", "", (0, 0), False, found.person, name, found.sure, already=found.person in note.about)
    if found.do == "drop" or inside:
        raise _Refused(9 if found.do == "drop" else 8)
    # the word as it stands: a question goes when the word has gone from the text
    word = act["say"] if not asked else next(
        (w for w in re.findall(r"[^\W\d_][\w-]*", act["say"]) if who.alike(who.words(w)[0], who.words(name)[0])),
        act["say"])
    return Question(found.kind, act["say"], word, name, who.key(name), found.options, asked)


def _kind(note: Note, act: dict, lists: Lists, _inside: bool) -> Act:
    if act["to"] is None:
        raise _Refused(10, "missing")
    kind = lists.kinds[act["to"]]
    if not _names(kind.names, act["say"]):
        raise _Refused(10, "unknown")
    if kind.id != note.kind and not lists.allowed(kind.id):
        raise _Refused(12, "unknown")
    return Act("kind", "", (0, 0), False, kind.id, already=kind.id == note.kind)


def _folder(note: Note, act: dict, lists: Lists, _inside: bool) -> Act:
    if act["to"] is None:
        raise _Refused(13, "missing")
    path = lists.folders[act["to"]].id
    if not _names([path.rsplit("/", 1)[-1]], act["say"]):
        raise _Refused(10, "missing")
    return Act("folder", "", (0, 0), False, path, already=path == note.folder)


def _crystal(note: Note, act: dict, lists: Lists, _inside: bool) -> Act:
    if act["to"] is None:
        raise _Refused(13, "missing")             # a cloud crystal is not on the list: words never publish
    crystal = lists.crystals[act["to"]]
    if not _names(crystal.names, act["say"]):
        raise _Refused(10, "missing")
    return Act("crystal", "", (0, 0), False, crystal.id, crystal.names[0], already=crystal.id == note.crystal)


def _title(note: Note, act: dict, _lists: Lists, _inside: bool) -> Act:
    title = act["name"].strip("«»“”„\"' ").rstrip(".")
    if title not in act["say"] or not 3 <= len(title) <= titles.TITLE_MAX or enrichment.TITLE_FORBIDDEN.search(title):
        raise _Refused(10, "unknown")
    return Act("title", "", (0, 0), False, name=title, already=title == note.title)


def _date(note: Note, act: dict, _lists: Lists, _inside: bool) -> Act:
    day = said_day(act["say"], act["name"], note.day)
    if day is None or note.valid_to and day > note.valid_to:
        raise _Refused(11, "unknown")
    return Act("date", "", (0, 0), False, name=day, already=day == note.valid_from)


def _again(_note: Note, _act: dict, _lists: Lists, _inside: bool) -> Act:
    return Act("again", "", (0, 0), False)


_AIMS = {"link": _link, "tag": _tag, "person": _person, "kind": _kind, "folder": _folder, "crystal": _crystal,
         "title": _title, "date": _date, "again": _again}


def said_day(say: str, name: str, written: date) -> str | None:
    """The day the words name, YYYY-MM-DD. «Завтра» is counted from the day of writing; day and month of anything else
    must stand in the words; the year, when it is not there, is the one of writing or a neighbour of it."""
    said = who.words(say)
    near = next((RELATIVE[w] for w in said if w in RELATIVE), None)
    if near is not None:
        return (written + timedelta(days=near)).isoformat()
    try:
        day = date.fromisoformat(name)
    except ValueError:
        return None
    numbers = [int(n) for n in re.findall(r"\d+", say)[:6]]
    if day.day not in numbers or not (day.month in numbers or any(w.startswith(MONTHS[day.month - 1]) for w in said)):
        return None
    years = [n for n in numbers if n >= 1000]
    if years and day.year not in years or not years and abs(day.year - written.year) > 1:
        return None
    return day.isoformat()
