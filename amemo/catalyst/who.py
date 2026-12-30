"""Who a name in a note means (amemo/catalyst/requests.py): the program compares the words and decides, the model only
points at them. What the person answered is kept word by word (name_word) and never leaves this computer.

«Люди» stays closed: only the records of a kind that names people (naming: person) are looked at."""
from __future__ import annotations

import re
import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from .. import lang, names, records, visibility, vocab
from ..maintenance import access

ENDINGS = frozenset("а я у ю е и ы о ь й ой ей ою ею ом ем ам ям ами ями ах ях ая яя ую юю ого его ому ему ым им ых их"
                    .split())
VOWELS = "аеиоуыэюя"
ENOUGH = 3                       # equal answers in a row after a «no»: the bare word binds again
LIVE = ("draft", "needs_review", "auto_verified", "verified")


def words(text: str) -> list[str]:
    return names.norm(re.sub(r"['’]s\b", "", text)).split()


def stem(word: str) -> str:
    """A normalized word without its ending, the same for every case of a name: «Анна» and «Анной», «Максим» and
    «Максима», «Павел» and «Павла». Other alphabets stay as they are."""
    while True:
        for size in (3, 2, 1):
            if len(word) - size >= 2 and word[-size:] in ENDINGS:
                word = word[:-size]
                break
        else:
            break
    if len(word) > 3 and word[-2] == "е" and word[-1] not in VOWELS:
        word = word[:-2] + word[-1]
    return word


def key(name: str) -> str:
    """One question and one answer for one name, in whatever case it stands."""
    return " ".join(stem(w) for w in words(name))


def alike(a: str, b: str) -> bool:
    return a == b or stem(a) == stem(b)


def begins(a: str, b: str) -> bool:
    """Two words of a title or a request begin alike: «опора» and «опорный», «tower» and «towers»."""
    if alike(a, b):
        return True
    same = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
    return same >= 4 and same * 3 >= max(len(a), len(b)) * 2


def _pair(a: str, b: str) -> bool:
    """One word of a name against one word of the text; a single letter is an initial."""
    return a[0] == b[0] if min(len(a), len(b)) == 1 else alike(a, b)


def fits(name: str, known: Iterable[str]) -> bool:
    """Every word of the name in the text is a word of one of the known names; at least one of them in full."""
    said = words(name)
    for one in known:
        rest = words(one)
        full = 0
        for w in said:
            hit = next((r for r in rest if _pair(w, r)), None)
            if hit is None:
                break
            rest.remove(hit)
            full += min(len(w), len(hit)) > 1
        else:
            if full:
                return True
    return False


@dataclass(frozen=True)
class Person:
    id: uuid.UUID
    crystal: uuid.UUID
    label: str
    also: tuple[str, ...] = ()

    @property
    def names(self) -> tuple[str, ...]:
        return (self.label, *self.also)


@dataclass(frozen=True)
class Decision:
    do: str                                # bind, ask or drop
    person: uuid.UUID | None = None
    sure: bool = True
    kind: str = ""                         # who, which
    options: tuple[uuid.UUID, ...] = ()


DROP = Decision("drop")


def decide(fit: list[uuid.UUID], rows: list[tuple[uuid.UUID | None, bool]], *, full: bool, sure: bool = True,
           alive=lambda person: True) -> Decision:
    """What becomes of a name. fit — the people it fits, those never meant in this record already left out; rows — what
    the person said about this word in this crystal, the newest first, as (person or None for «not a person», yes);
    full — the name has two words or more; sure — the note itself leaves no doubt."""
    if rows and rows[0] == (None, True):
        return DROP
    said = [person for person, yes in rows if yes and person is not None]
    last = next((p for p in said if alive(p)), None)
    corrected = any(not yes for _person, yes in rows)
    if last is not None and not (corrected and rows[0] == (last, False)):
        fit = [last, *(p for p in fit if p != last)]     # the answer comes first, also for a name that is no name
    if not fit:
        return Decision("ask", kind="who")
    if corrected and not full:
        run = next((i for i, row in enumerate(rows) if row != (rows[0][0], True)), len(rows))
        if run < ENOUGH or rows[0][0] != fit[0]:
            return Decision("ask", kind="which", options=tuple(fit[:3]))
        return Decision("bind", fit[0], sure and len(fit) == 1)
    if len(fit) == 1:
        return Decision("bind", fit[0], sure)
    if last is not None and fit[0] == last:
        return Decision("bind", last, False)             # an older answer chose among them: he looks again
    return Decision("ask", kind="which", options=tuple(fit[:3]))


# --- the base ---

def person_kinds(conn) -> list[str]:
    return [code for (code,) in conn.execute("SELECT code FROM concept WHERE scheme = 'kind' ORDER BY code")
            if vocab.naming(conn, code) == "person"]


def people(conn) -> list[Person]:
    """The people Catalyst may read about, by the names of their records."""
    rows = conn.execute(
        f"SELECT a.id, a.crystal, c.payload->'label', c.payload->'aliases' FROM atom a "
        f"JOIN {records.present_sql('a.id')} c ON true WHERE a.kind = ANY(%s) AND a.status = ANY(%s) "
        f"AND {visibility.sql('a')} AND {access.references_sql('c.payload')} "
        # the version of the same person in a cloud crystal is not a second person (amemo/versions)
        "AND NOT EXISTS (SELECT 1 FROM version_pair p WHERE p.cloud = a.id AND p.different IS NULL) ORDER BY a.id",
        (person_kinds(conn), list(LIVE))).fetchall()
    out = []
    for record, crystal, label, aliases in rows:
        texts = [v for v in (label or {}).values() if isinstance(v, str) and v.strip()]
        if texts:
            shown = lang.pick(label) or texts[0]
            others = [*(t for t in texts if t != shown), *(a for a in aliases or [] if isinstance(a, str))]
            out.append(Person(record, crystal, shown, tuple(dict.fromkeys(others))))
    return out


def fitting(name: str, crystal, known: list[Person]) -> list[uuid.UUID]:
    """The people a name fits: those of the crystal of the note, and only without them those of the others."""
    fit = [p for p in known if fits(name, p.names)]
    return [p.id for p in fit if p.crystal == crystal] or [p.id for p in fit]


def named(conn, name: str, crystal, record) -> Person | None:
    """The one person of this whole name whom «a new one» at this record means, when nobody was shown: of the crystal
    of the note, without them of the other own ones. Several, or one the person took away from here — None."""
    never, clouds = never_here(conn, record), {row[0] for row in conn.execute("SELECT crystal FROM remote")}
    fit = [p for p in people(conn) if p.id not in never and (p.crystal == crystal or p.crystal not in clouds)
           and names.norm(name) in map(names.norm, p.names)]
    fit = [p for p in fit if p.crystal == crystal] or fit
    return fit[0] if len(fit) == 1 else None


def said(conn, crystal, name_key: str) -> list[tuple[uuid.UUID | None, bool]]:
    """The answers about a word in this crystal, the newest first."""
    return conn.execute("SELECT person, yes FROM name_word WHERE crystal = %s AND key = %s AND record IS NULL "
                        "ORDER BY id DESC LIMIT 20", (crystal, name_key)).fetchall()


def never_here(conn, record) -> set[uuid.UUID]:
    """The people the person took away from this record: they are not put back."""
    return {row[0] for row in conn.execute(
        "SELECT person FROM name_word WHERE record = %s AND NOT yes AND person IS NOT NULL", (record,))}


def decider(conn, record, crystal, known: list[Person]) -> Callable[[str, bool, bool], Decision]:
    """Who a name of this record means: the program answers, not the model."""
    alive = {p.id for p in known}

    def decide_(name: str, sure: bool, asked: bool) -> Decision:
        fit = fitting(name, crystal, known)
        if not asked:                                             # a wish of now is newer than an old «no»
            never = never_here(conn, record)
            fit = [p for p in fit if p not in never]
        return decide(fit, said(conn, crystal, key(name)), full=len(words(name)) > 1, sure=sure,
                      alive=alive.__contains__)
    return decide_


def learn(conn, crystal, name_key: str, person, *, yes: bool, changeset=None, record=None) -> None:
    """person None with yes: the word is not a person in this crystal. record — it holds in this record alone."""
    if name_key:
        conn.execute("INSERT INTO name_word (crystal, key, person, record, yes, changeset) "
                     "VALUES (%s, %s, %s, %s, %s, %s)", (crystal, name_key, person, record, yes, changeset))
