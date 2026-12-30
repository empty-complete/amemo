"""«Новое»: the questions only the person can answer (design of 27 December, parts 3 and 6.4).

A view, not a second store: every case reads its question from the tables it lives in, so nothing can go stale. Kept are
only the marks of the person («Позже», opened) and what «Вернуть» needs (0094). Rows carry data, never a sentence: the
words are in the web. CASES at the end is the closed list, in the order of the page; a new case is one line there.

On a team server a member gets only what is addressed to them: a question about a record goes to the author of the text
it changes, requests for access to the administrators, and the questions of an author who has left to them too. The own
amemo keeps the rows of its servers (remote.needs, sync.refresh_needs) and sends an answer to the server the question
came from.

A key names one question: kind:id, and .stamp where the content may move under the same id (the texts compared, the
members of a group): a press on a question that is not the one shown answers 409 changed. A group has its own key, and
so has each of its rows. The marks are kept without the stamp, row by row."""
from __future__ import annotations

import hashlib
import os
import re
import uuid
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from . import (asks, authorship, autobackup, binding, canon, cards, crystals, file_requests, identity, keyfile, keys,
               lang, legacy_entities, lookup, merges, news, oauth, person_keys, private, records, review, review_batch,
               rights, sync, tags, team_kinds, verbatim, visibility, vocab)
from .catalyst import credits
from .catalyst.dispatch import Refused
from .check import level3, said
from .ids import uuid7

GROUP = 4                                   # so many rows of one group and more are one row
MOST = 3                                    # contradictions on the page, and questions of one cloud crystal
WEEK, MONTH = timedelta(days=7), timedelta(days=30)
FOR_GOOD = 3                                # «Позже» pressed so many times at a case that says so: not asked again
KEPT = timedelta(days=90)                   # so long an answer can be taken back
RECENT = timedelta(days=30)                 # an answer to a question and a refused edit stand so long
APART = ("refuted", "two_values")           # contradictions are answered one by one, never as a group
ABOUT_RECORDS = ("refuted", "two_values", "edit", "deviation", "versions", "import", "rule")
# the verdict of the right answer to a question about one record; the left one gives the other
RIGHT = {"refuted": "refuted", "edit": "confirmed", "deviation": "confirmed", "import": "confirmed",
         "rule": "confirmed"}
OTHER = {"confirmed": "refuted", "refuted": "confirmed"}
TITLE, WORDS, QUOTE = 200, 160, 300         # characters of a name, of the first words of a text, of a quote
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
KEY = re.compile(r"[a-z_]{3,20}:[A-Za-z0-9_:-]{1,120}(\.[0-9a-f]{8})?")
CLOUD = re.compile(rf"cloud\.({_UUID})\.(.+)")


class NeedError(ValueError):
    """code and status for the service; already — the question is settled (who, where the caller may know it),
    changed — it is not the one that was shown."""

    def __init__(self, message: str, *, code: str, status: int = 409, extra: dict | None = None):
        super().__init__(message)
        self.code, self.status, self.extra = code, status, extra or {}


@dataclass
class Call:
    """Whose page it is. role — the role on a team server, None in the own amemo."""
    conn: psycopg.Connection
    person: uuid.UUID
    agent: str
    role: str | None = None
    address: str | None = None              # server: for its log
    state: Path | None = None               # own: the folder with the key file and the log of the programs
    settings: Any = None
    store: Any = None
    owner: str | None = None                # own: whose jobs of Catalyst
    backup: Callable[[], dict] | None = None      # own: the state of the autobackup
    memo: dict = field(default_factory=dict)

    @property
    def server(self) -> bool:
        return self.role is not None

    @property
    def admin(self) -> bool:
        return self.role == "admin"

    def once(self, name: str, make: Callable[[], Any]) -> Any:
        if name not in self.memo:
            self.memo[name] = make()
        return self.memo[name]


@dataclass
class Row:
    kind: str
    id: str
    at: datetime | None
    who: dict | None = None
    crystal: dict | None = None
    refs: list[dict] = field(default_factory=list)
    values: dict = field(default_factory=dict)
    place: dict | None = None
    n: int = 1
    stamp: str | None = None
    group: str | None = None                # rows of one kind and group become one row
    least: int = GROUP                      # when there are so many of them
    items: list[Row] = field(default_factory=list)
    remote: uuid.UUID | None = None         # the connection it came by
    held: dict = field(default_factory=dict)      # what the answer needs; never leaves the service

    @property
    def mark(self) -> str:
        return (f"cloud.{self.remote}." if self.remote else "") + f"{self.kind}:{self.id}"

    @property
    def key(self) -> str:
        return self.mark + (f".{self.stamp}" if self.stamp else "")

    def view(self, late: bool = False) -> dict:
        return {"key": self.key, "kind": self.kind, "at": _iso(self.at), "who": self.who, "crystal": self.crystal,
                "refs": self.refs, "values": self.values, "place": self.place, "n": self.n, "late": late,
                "items": [i.view() for i in self.items]}


@dataclass(frozen=True)
class Case:
    """One kind of question. answer — None: it is answered by the calls of its own place, values.id is what they
    take."""
    rows: Callable[[Call], list[Row]]
    where: str = "own"                      # own | server | both: whose tables hold it
    answer: Callable[[Call, list[Row], str], list[dict]] | None = None
    later: timedelta | None = WEEK          # «Позже»; None — it goes by itself
    for_good: bool = False                  # the third «Позже» is the last
    seen: bool = False                      # opening it is reading it


# --- small helpers ---

def _iso(at: datetime | None) -> str | None:
    return at.astimezone(timezone.utc).isoformat() if at is not None else None


def _at(text) -> datetime | None:
    try:
        at = datetime.fromisoformat(text) if isinstance(text, str) else None
    except ValueError:
        return None
    return at if at is None or at.tzinfo else at.replace(tzinfo=timezone.utc)


def _stamp(*parts) -> str:
    return hashlib.sha256("\n".join(str(p) for p in parts).encode()).hexdigest()[:8]


def _short(text: str) -> str:
    """An id for a text that does not go into a key itself: a path, the name of a program."""
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def _cut(value, most: int) -> str | None:
    """A text in the language of the call, without its <private> parts, cut on the edge of a word."""
    text = " ".join(private.strip(lang.pick(value, lang.current()) or "").split())
    if len(text) <= most:
        return text or None
    return text[:most].rsplit(" ", 1)[0].rstrip(" ,;:.") + "…"


def _last(path: str) -> str:
    return PureWindowsPath(path).name if "\\" in path else PurePosixPath(path).name


def _ref(record: uuid.UUID, payload: dict | None) -> dict:
    return {"ref": f"atm:{record}", "title": _cut((payload or {}).get("label"), TITLE)}


def mark_of(key: str) -> str:
    """The key of the marks: without the stamp."""
    cloud = CLOUD.fullmatch(key)
    return f"cloud.{cloud[1]}.{mark_of(cloud[2])}" if cloud else key.split(".", 1)[0]


def _kind(key: str) -> str:
    return mark_of(key).rsplit(".", 1)[-1].split(":", 1)[0]


def _here(call: Call) -> dict[uuid.UUID, str]:
    """The crystals whose questions are asked here: the crystal of the server, or the own ones without the copies of
    cloud crystals (their questions come from their servers)."""
    def read():
        if call.server:
            return dict(call.conn.execute("SELECT id, name FROM crystal WHERE id = %s",
                                          (crystals.main_id(call.conn),)).fetchall())
        return dict(call.conn.execute("SELECT c.id, c.name FROM crystal c WHERE c.retired_at IS NULL AND NOT EXISTS "
                                      "(SELECT 1 FROM remote r WHERE r.crystal = c.id)").fetchall())
    return call.once("here", read)


def _crystal(call: Call, crystal: uuid.UUID) -> dict:
    return {"id": str(crystal), "name": _here(call).get(crystal)}


def _served(call: Call) -> dict:
    """The one crystal of this server."""
    return _crystal(call, next(iter(_here(call))))


def _person(call: Call, uid) -> dict | None:
    if uid is None:
        return None
    names = call.once("names", dict)
    if uid not in names:
        row = call.conn.execute("SELECT name FROM person WHERE uid = %s", (uid,)).fetchone()
        names[uid] = row[0] if row else None
    return {"uid": str(uid), "name": names[uid], "agent": None, "client": None}


def _program(call: Call, agent: str | None, client: str | None = None) -> dict:
    """A program of this computer: its agent and the name its screen carries (client)."""
    clients = call.once("clients", dict)
    if client is None and agent is not None:
        if agent not in clients:
            clients[agent] = file_requests.client_of(call.state, agent)
        client = clients[agent]
    return {"uid": None, "name": None, "agent": agent, "client": client}


def _by(call: Call, agent: str | None, person) -> dict | None:
    """Who asks: another person, also by a program of theirs, or a program of this person; None — they themselves."""
    if (agent or "").startswith("person:") or (call.server and person != call.person):
        return _person(call, person) if person != call.person else None
    return _program(call, agent) if agent else None


# --- questions about records ---

@dataclass
class Text:
    """The current text of a record."""
    id: uuid.UUID
    n: int
    payload: dict
    at: datetime
    status: str
    crystal: uuid.UUID


@dataclass
class Asked:
    """An open item that waits for a person, the text it asks about and the text that stands now."""
    id: uuid.UUID
    reason: str
    record: uuid.UUID
    revision: uuid.UUID
    changeset: uuid.UUID | None
    details: dict
    at: datetime
    kind: str
    crystal: uuid.UUID
    n: int
    pending: bool
    payload: dict
    written: datetime
    agent: str | None
    person: uuid.UUID | None
    task: str | None                        # activity.label: the name of an imported file


def _texts(conn, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, Text]:
    return {r[0]: Text(*r[1:]) for r in conn.execute(
        "SELECT c.atom_id, c.id, c.n, c.payload, c.recorded_at, a.status, a.crystal FROM atom_current c "
        "JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = ANY(%s::uuid[])", (list(set(ids)),)).fetchall()}


# the reasons a person is asked for; which of their items are a person's, says review.lane_sql
PERSONS = ("edit", "divergence", "imported", "semantic_doubt", "high_risk", *review.MANUAL_REASONS)


def _case_of(i: Asked) -> str | None:
    waits = {"divergence": "versions", "edit": "edit", "imported": "import"}
    if i.reason in waits:
        return waits[i.reason] if i.pending else None
    if i.pending:
        return None                         # the edit itself is the question
    if i.reason in review.MANUAL_REASONS:
        return "rule"                       # the person put the record here themself
    if i.reason == "semantic_doubt":
        return "refuted"
    if "conflict" in (i.details.get("risk") or []):
        return "two_values"
    return "deviation" if i.kind == team_kinds.DEVIATION else "rule"


def _asked(call: Call, kind: str) -> list[tuple[Asked, Text]]:
    """The open items of one case with the text that stands now, newest first."""
    def read():
        found = [Asked(*r) for r in call.conn.execute(
            "SELECT ri.id, ri.reason, ri.record_id, ri.atom_revision_id, ri.changeset_id, ri.details, ri.created_at, "
            "a.kind, a.crystal, rv.n, rv.review_state = 'pending', rv.payload, rv.recorded_at, cs.agent, cs.person, "
            "act.label FROM review_item ri JOIN atom a ON a.id = ri.record_id JOIN atom_revision rv "
            "ON rv.id = ri.atom_revision_id LEFT JOIN changeset cs ON cs.id = coalesce(ri.changeset_id, "
            "rv.changeset_id) LEFT JOIN activity act ON act.id = cs.activity WHERE ri.state = ANY(%(open)s) "
            "AND ri.reason = ANY(%(reasons)s) "
            "AND a.crystal = ANY(%(here)s) AND a.status <> ALL(%(closed)s) "
            f"AND {review.visible_item()} AND {review.lane_sql()} = 'person' ORDER BY ri.created_at DESC, ri.id DESC",
            {"open": list(review.OPEN), "here": list(_here(call)), "reasons": list(PERSONS),
             "closed": list(review.CLOSING_STATUSES)}).fetchall()]
        texts = _texts(call.conn, (i.record for i in found))
        out: dict[str, list[tuple[Asked, Text]]] = {}
        for i in found:
            now = texts.get(i.record)
            # an item about a text that is not the one now is over (review.close_stale does it at the next change)
            if now is None or not (i.revision == now.id or (
                    i.pending and (i.reason == "divergence" or i.n > now.n))):
                continue
            case = _case_of(i)
            if case is not None:
                out.setdefault(case, []).append((i, now))
        return out
    return call.once("asked", read).get(kind, [])


def _writers(call: Call, revisions: Iterable[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID | None]:
    """revision → the person whose text it is: by the signature, else whose package was the first with these words (a
    program writes for its person; an answer taken back writes them anew for another one)."""
    ids = list(set(revisions))
    if not ids:
        return {}
    signed = credits.revisions(call.conn, ids)
    wrote = dict(call.conn.execute(
        "SELECT DISTINCT ON (r.id) r.id, cs.person FROM atom_revision r JOIN atom_revision t ON t.id = "
        f"{authorship.text_revision_sql('r.atom_id', 'r.n')} JOIN atom_revision f ON f.atom_id = t.atom_id "
        "AND f.content_hash = t.content_hash JOIN changeset cs ON cs.id = f.changeset_id "
        "WHERE r.id = ANY(%s::uuid[]) ORDER BY r.id, f.n", (ids,)).fetchall())
    out = {}
    for i in ids:
        person = (signed.get(str(i)) or {}).get("person")
        out[i] = uuid.UUID(str(person["uid"])) if person else wrote.get(i)
    return out


def _mine(call: Call, people: Iterable[uuid.UUID | None]) -> bool:
    """Is a question of these authors addressed to this person: to each of them who still writes here, else to the
    administrators. In the own amemo everything is."""
    if not call.server:
        return True
    writing = call.once("writing", lambda: {r[0] for r in call.conn.execute(
        "SELECT person FROM member WHERE removed_at IS NULL AND role <> 'reader'").fetchall()})
    there = writing.intersection(p for p in people if p is not None)
    return call.person in there if there else call.admin


def _own_texts(call: Call, items: list[tuple[Asked, Text]]) -> list[tuple[Asked, Text]]:
    """The items about a text of this person."""
    writers = _writers(call, (now.id for _, now in items)) if call.server else {}
    return [(i, now) for i, now in items if _mine(call, [writers.get(now.id)])]


def _place(call: Call, sources: list[dict], position: int | None = None, quote: str | None = None) -> dict | None:
    """Where it is written: the source at the position, else the first one with a quote, else the first one."""
    if position is not None:
        source = next((s for s in sources if s["position"] == position), None)
    else:
        source = next((s for s in sources if s.get("quote")), sources[0] if sources else None)
    if source is None:
        return None
    titles = call.once("files", dict)
    if source["object"] not in titles:
        oid = uuid.UUID(source["object"].split(":", 1)[1])
        card = next(iter(cards.file_cards(call.conn, oid)), None)
        name = call.conn.execute("SELECT original_name FROM object WHERE id = %s", (oid,)).fetchone()
        titles[source["object"]] = (_cut(card["payload"].get("label"), TITLE) if card else None) or (
            name[0] if name else None)
    return {"object": source["object"], "version": source["object_version"], "page": source.get("page"),
            "quote": _cut(quote or source.get("quote"), QUOTE), "title": titles[source["object"]]}


def _value(value: dict) -> dict:
    return {k: value.get(k) for k in ("amount", "lower_bound", "upper_bound", "unit", "value_text")}


def _values(payload: dict) -> list[dict]:
    return [v for _, v in canon.values_at(payload, "content.values[]") if isinstance(v, dict)]


def _named(call: Call, scheme: str, code: str, crystal: uuid.UUID) -> dict:
    """{code, label} of a kind or a property in the language of the call."""
    words = call.once(f"{scheme} {crystal}", lambda: {c: d for c, d, _ in vocab.rows(call.conn, scheme, crystal)})
    return {"code": code, "label": _cut((words.get(code) or {}).get("label"), TITLE)}


def _refuted(call: Call) -> list[Row]:
    """A record its document contradicts. says — the value of the document, only where it is certain (check.said) and
    the record may be written: the right answer writes it. Else null, and claim is the sentence of the record that is
    contradicted: the right answer puts the record away. An edit that waits would be lost under a new text."""
    items = [i for i, _ in _own_texts(call, _asked(call, "refuted"))]
    waits = {i.record for kind in ("edit", "import", "versions") for i, _ in _asked(call, kind)}
    writable = rights.writable()                # None — the person, who writes everywhere here
    proofs = dict(call.conn.execute("SELECT id::text, place FROM verification WHERE id::text = ANY(%s)",
                                    ([str(i.details.get("verification")) for i in items],)).fetchall())
    sources = lookup.revisions_sources(call.conn, "atom", [i.revision for i in items])
    out = []
    for i in items:
        proof, values = proofs.get(str(i.details.get("verification"))) or {}, _values(i.payload)
        quote, may = proof.get("quote"), i.record not in waits and (writable is None or i.crystal in writable)
        found = said.correction(i.payload, quote) if may else None
        out.append(Row("refuted", str(i.id), i.at, crystal=_crystal(call, i.crystal), refs=[_ref(i.record, i.payload)],
                       values={"value": _value(values[0]) if len(values) == 1 else None,
                               "says": _value(found.value) if found else None,
                               "claim": None if found else _cut(said.claim(i.payload, quote), QUOTE)},
                       place=_place(call, sources[i.revision], proof.get("source"), quote),
                       stamp=_stamp(found.value["amount"]) if found else None,
                       held={"items": [i.id], "records": [i.record], "revision": i.revision,
                             "text": found.payload if found else None}))
    return out


def _differ(a: dict, b: dict) -> bool:
    return level3._differ(a, b) or level3._differ(b, a)


def _sides(facts: dict[uuid.UUID, dict], asked: set[uuid.UUID]) -> tuple[str, set[uuid.UUID]] | None:
    """The first property an asked record and another one say different things about, and the records that do."""
    for prop in sorted({p for r in asked for p in facts[r]}):
        only = {r: {prop: f[prop]} for r, f in facts.items() if prop in f}
        pairs = [{a, b} for a in only if a in asked for b in only if a != b and _differ(only[a], only[b])]
        if pairs:
            return prop, set.union(*pairs)
    return None


def _two_values(call: Call) -> list[Row]:
    """One question for all the records that say different things about the same: an item and its rivals (candidates of
    the check); what another item names already is not asked twice."""
    items = [i for i, _ in _asked(call, "two_values")]
    named = {i.id: {i.record, *(uuid.UUID(c["ref"][4:]) for c in i.details.get("candidates") or []
                                if c.get("code") == "conflict"
                                and re.fullmatch(f"(atm|ent):{_UUID}", str(c.get("ref"))))} for i in items}
    texts = {r: t for r, t in _texts(call.conn, {r for s in named.values() for r in s}).items()
             if t.status in level3.LIVE}
    sets: list[tuple[set[uuid.UUID], list[Asked]]] = []
    for i in sorted(items, key=lambda i: -len(named[i.id])):
        there = {r for r in named[i.id] if r in texts}
        same = next((held for whole, held in sets if there <= whole), None)
        if same is not None:
            same.append(i)
        else:
            sets.append((there, [i]))
    writers = _writers(call, (t.id for t in texts.values())) if call.server else {}
    sources = lookup.revisions_sources(call.conn, "atom", [t.id for t in texts.values()])
    out = []
    for whole, asked in sets:
        found = _sides({r: level3._facts(texts[r].payload) for r in whole}, {i.record for i in asked})
        if found is None:
            continue                        # they agree by now
        prop = found[0]
        sides = sorted(found[1], key=lambda r: (texts[r].at, str(r)))        # the older value stands left
        asked = [i for i in asked if i.record in found[1]]
        if not _mine(call, [writers.get(texts[r].id) for r in sides]):
            continue
        shown = [{**_ref(r, texts[r].payload), "at": _iso(texts[r].at), "place": _place(call, sources[texts[r].id]),
                  "value": _value(next(v for v in _values(texts[r].payload) if v.get("property") == prop))}
                 for r in sides]
        out.append(Row("two_values", str(min(i.id for i in asked)), max(i.at for i in asked),
                       crystal=_crystal(call, asked[0].crystal),
                       refs=[{k: s[k] for k in ("ref", "title")} for s in shown],
                       values={"property": _named(call, "property", prop, asked[0].crystal), "sides": shown},
                       stamp=_stamp(*(f"{r} {texts[r].id}" for r in sides)),
                       held={"items": {i.id: i.record for i in asked}, "records": sides, "prop": prop}))
    return out


# of a body, what is not a change of the text: the program writes it itself
NOT_TEXT = ("key", "ref", "provenance", "confidence", "schema_version")


def _changes(before: dict, after: dict) -> dict:
    """What an edit changes: the one value that differs, before and after, and the names of the other fields."""
    fields = sorted(k for k in {*before, *after} if k not in NOT_TEXT and before.get(k) != after.get(k))
    was, will = _values(before), _values(after)
    moved = [(a, b) for a, b in zip(was, will) if a != b] if len(was) == len(will) else []
    if len(moved) != 1:
        return {"fields": fields, "value": None}

    def rest(body):
        content = body.get("content")
        return {k: v for k, v in content.items() if k != "values"} if isinstance(content, dict) else content
    if rest(before) == rest(after):
        fields.remove("content")
    return {"fields": fields, "value": {"before": _value(moved[0][0]), "after": _value(moved[0][1])}}


def _edit(call: Call) -> list[Row]:
    """An edit of a program. The texts Catalyst laid out in parts (maintenance.tidy) are one row, however few: the
    words are the same, there is nothing to compare. The union of two cards (merges.offer) names the other one too: the
    right answer joins them."""
    asked = _own_texts(call, _asked(call, "edit"))
    doubles = {i.id: other for i, _ in asked if (other := review._double(i.details))}
    others = _texts(call.conn, doubles.values())
    out = []
    for i, now in asked:
        pair = [x for x in (doubles.get(i.id),) if x in others]
        row = Row("edit", str(i.id), i.at, _by(call, i.agent, i.person), _crystal(call, i.crystal),
                  [_ref(i.record, now.payload), *(_ref(x, others[x].payload) for x in pair)],
                  _changes(now.payload, i.payload), stamp=_stamp(now.id),
                  group=str(i.person if call.server and i.person != call.person else i.agent),
                  held={"items": [i.id], "records": [i.record, *pair]})
        if "tidied" in i.details:
            row.values, row.group, row.least = {"fields": ["layout"], "value": None}, "tidied", 2
        out.append(row)
    return out


def _import(call: Call) -> list[Row]:
    """The texts of a file that differ from what stands here: a row for each record, and always one question for the
    file, however few they are."""
    return [Row("import", str(i.id), i.at, _by(call, i.agent, i.person), _crystal(call, i.crystal),
                [_ref(i.record, now.payload)], {"file": i.task, **_changes(now.payload, i.payload)},
                stamp=_stamp(now.id), group=str(i.changeset), least=1, held={"items": [i.id], "records": [i.record]})
            for i, now in _own_texts(call, _asked(call, "import"))]


def _deviation(call: Call) -> list[Row]:
    items = [i for i, _ in _asked(call, "deviation")]
    decided: dict[uuid.UUID, list[tuple]] = {}
    # as team_kinds.supersede: records of the same crystal, still in use, never a document
    for deviation, target, person in call.conn.execute(
            f"SELECT l.src_atom, d.id, {authorship.origin_person_sql('atom', 'd.id')} FROM link l "
            "JOIN atom a ON a.id = l.src_atom JOIN atom d ON d.id = l.dst_atom AND d.crystal = a.crystal "
            "WHERE l.src_atom = ANY(%s) "
            "AND l.rel = 'supersedes' AND l.retired_at IS NULL AND d.id <> a.id AND d.status <> ALL(%s) "
            f"AND NOT {team_kinds.thing_sql('d')} ORDER BY l.created_at, d.id",
            ([i.record for i in items], list(review.CLOSING_STATUSES))).fetchall():
        decided.setdefault(deviation, []).append((target, person))
    texts = _texts(call.conn, (t for targets in decided.values() for t, _ in targets))
    out = []
    for i in items:
        targets = [t for t, _ in decided.get(i.record, []) if t in texts]
        if not targets or not _mine(call, [p for _, p in decided[i.record]]):
            continue
        out.append(Row("deviation", str(i.id), i.at, _by(call, i.agent, i.person), _crystal(call, i.crystal),
                       [_ref(i.record, i.payload), *(_ref(t, texts[t].payload) for t in targets)],
                       {"text": _cut(i.payload.get("description"), WORDS) or _cut(i.payload.get("summary"), WORDS)},
                       stamp=_stamp(*(texts[t].id for t in targets)),
                       held={"items": [i.id], "records": [i.record, *targets], "targets": targets}))
    return out


def _versions(call: Call) -> list[Row]:
    """The text that stands and another one: mine is the one this person wrote, else the one that stands."""
    items = _asked(call, "versions")
    writers = _writers(call, [r for i, now in items for r in (now.id, i.revision)])
    out = []
    for i, now in items:
        main, other = writers.get(now.id), writers.get(i.revision)
        if not _mine(call, [main, other]):
            continue
        swapped = call.server and other == call.person and main != call.person
        shown = {"main": review._wire(call.conn, "atom", now.id),
                 "proposal": review._wire(call.conn, "atom", i.revision)}
        who = _person(call, main if swapped else other) if call.server else _by(call, i.agent, i.person)
        times = (i.written, now.at) if swapped else (now.at, i.written)
        out.append(Row("versions", str(i.id), i.at, who, _crystal(call, i.crystal), [_ref(i.record, now.payload)],
                       {"mine": _iso(times[0]), "theirs": _iso(times[1]),
                        "version": shown["main" if swapped else "proposal"]},
                       stamp=_stamp(now.id), group=str(i.crystal),
                       held={"items": [i.id], "records": [i.record], "shown": shown, "swapped": swapped}))
    return out


def _rule(call: Call) -> list[Row]:
    """A kind that always asks, or a record the person put into the queue themself: nobody else asks then (who and kind
    are null)."""
    out = []
    for i, _ in _asked(call, "rule"):
        own = i.reason in review.MANUAL_REASONS
        out.append(Row("rule", str(i.id), i.at, None if own else _by(call, i.agent, i.person),
                       _crystal(call, i.crystal), [_ref(i.record, i.payload)],
                       {"kind": None if own else _named(call, "kind", i.kind, i.crystal)},
                       held={"items": [i.id], "records": [i.record]}))
    return out


def _answered(call: Call) -> list[Row]:
    rows = call.conn.execute(
        "SELECT l.id, l.created_at, q.id, d.id, cs.person FROM link l JOIN atom q ON q.id = l.dst_atom "
        "JOIN atom d ON d.id = l.src_atom JOIN changeset cs ON cs.id = l.changeset_id WHERE l.rel = 'answers' "
        "AND l.retired_at IS NULL AND l.created_at > now() - %(recent)s AND q.crystal = ANY(%(here)s) "
        "AND d.crystal = q.crystal AND q.kind = 'question' AND q.status <> ALL(%(closed)s) "
        "AND d.status <> ALL(%(closed)s) AND cs.person <> %(me)s "
        f"AND {authorship.origin_person_sql('atom', 'q.id')} = %(me)s ORDER BY l.created_at DESC, l.id DESC LIMIT 50",
        {"recent": RECENT, "here": list(_here(call)), "closed": list(review.CLOSING_STATUSES),
         "me": call.person}).fetchall()
    texts = _texts(call.conn, (r for row in rows for r in row[2:4]))
    return [Row("answered", str(link), at, _person(call, person), _served(call),
                [_ref(q, texts[q].payload), _ref(d, texts[d].payload)],
                {"text": _cut(texts[d].payload.get("description"), WORDS)
                 or _cut(texts[d].payload.get("label"), WORDS)})
            for link, at, q, d, person in rows if q in texts and d in texts]


def _declined(call: Call) -> list[Row]:
    rows = call.conn.execute(
        "SELECT r.id, r.reviewed_at, r.atom_id, p.uid FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
        "JOIN changeset cs ON cs.id = (SELECT f.changeset_id FROM atom_revision f WHERE f.atom_id = r.atom_id "
        "AND f.content_hash = r.content_hash ORDER BY f.n LIMIT 1) JOIN person p ON p.agent = r.reviewed_by "
        "WHERE r.review_state = 'declined' AND r.reviewed_at > now() - %(recent)s AND cs.person = %(me)s "
        "AND p.uid <> %(me)s AND a.crystal = ANY(%(here)s) AND a.status <> ALL(%(closed)s) "
        # the answer was taken back: the same text waits again (review.reopen)
        "AND NOT EXISTS (SELECT 1 FROM review_item i WHERE i.record_id = r.atom_id "
        "AND i.details->>'reopened_from' = coalesce(r.origin, r.id)::text) "
        "ORDER BY r.reviewed_at DESC, r.id DESC LIMIT 200",
        {"recent": RECENT, "here": list(_here(call)), "closed": list(review.CLOSING_STATUSES),
         "me": call.person}).fetchall()
    texts = _texts(call.conn, (r[2] for r in rows))
    return [Row("declined", str(revision), at, _person(call, person), _served(call),
                [_ref(record, texts[record].payload)], group="mine")
            for revision, at, record, person in rows if record in texts]


# --- people, computers, programs ---

def _ask(call: Call) -> list[Row]:
    """A request for access. One that names an id known here is answered in the settings, where the whole id stands."""
    if not call.admin:
        return []
    return [Row("ask", a["id"], _at(a["created_at"]),
                {"uid": a.get("uid"), "name": a["name"], "agent": None, "client": None}, _served(call),
                values={"note": a["note"], **{k: a.get(k) for k in ("known", "known_name", "records", "proven",
                                                                    "person_id", "accepted_id")}},
                group=None if a.get("uid") else "asks", held={"known": a.get("uid") is not None})
            for a in asks.listing(call.conn)["asks"]]


def _new_id(call: Call) -> list[Row]:
    if not call.admin:
        return []
    main = crystals.main_id(call.conn)
    return [Row("new_id", f"{w['uid']}:{w['id']}", _at(w["since"]),
                {"uid": w["uid"], "name": w["name"], "agent": None, "client": None}, _served(call),
                values={"id": w["id"], "computer": w["computer"], "stolen": w["stolen"]},
                held={"uid": uuid.UUID(w["uid"]), "id": w["id"]})
            for w in person_keys.waiting(call.conn, main)["waiting"] if not w["first"]]


def _signin(call: Call) -> list[Row]:
    """A program at the address of the service asks to be let in; only a fresh request can be (oauth.TooOld)."""
    out = []
    for w in oauth.waiting(call.conn):
        since = datetime.fromisoformat(w["created_at"])
        fresh = since + oauth.APPROVE_WITHIN
        if w["approved"] or fresh > datetime.now(timezone.utc):
            out.append(Row("signin", w["id"], since, _program(call, None, w["client_name"]), values={
                "id": w["id"], "host": w["client_host"] or w["redirect_host"], "approved": w["approved"],
                "until": w["expires_at"] if w["approved"] else _iso(fresh), "unverified": w["name_unverified"]}))
    return out


def _login(call: Call) -> list[Row]:
    """Catalyst stands still: the program that runs him wants a sign-in."""
    row = call.conn.execute("SELECT enabled, last_reasons, last_run_at FROM maintenance_state WHERE id = 1").fetchone()
    if row is None or not row[0] or not any(str(r).split(":", 1)[0] == "auth_required" for r in row[1] or []):
        return []
    run = call.conn.execute("SELECT client FROM maintenance_run WHERE starts_with(coalesce(reason, ''), "
                            "'auth_required') ORDER BY started_at DESC LIMIT 1").fetchone()
    client = run[0] if run else None
    return [Row("login", _short(client or ""), row[2],
                _program(call, None, file_requests.CLIENTS.get(client, client) if client else None),
                values={"id": client})]


def _paid(call: Call) -> list[Row]:
    """A job that stands still until the person answers, whatever they answered before, one the service holds (what it
    needs must come back, and a check that can spend then asks before it goes on), and one that waits by itself while
    a paid key could go on (catalyst.jobs): answered at the job."""
    out = []
    for job, version, proposal, message, at, state, held, intent, client in call.conn.execute(
            "SELECT j.id, j.version, j.proposal, j.context->>'message', j.created_at, j.state, j.held, j.intent, "
            "(SELECT u.client FROM catalyst_step s JOIN catalyst_usage u ON u.attempt_id=s.attempt_id "
            "AND u.billing_event='reserved' WHERE s.job=j.id AND s.reason=j.proposal->>'switch' "
            "ORDER BY u.recorded_at DESC LIMIT 1) FROM catalyst_job j WHERE j.owner = %s "
            "AND (j.state='waiting_user' OR (j.state='paused' AND j.held IS NOT NULL) "
            "OR (j.state='waiting_budget' AND j.proposal->>'waiting'='subscription' "
            "AND j.switch IS DISTINCT FROM 'paid' AND j.switch IS DISTINCT FROM 'wait')) "
            # a sign-in was seen: the next try comes at once
            "AND j.proposal->>'signed_in' IS DISTINCT FROM 'true' ORDER BY j.created_at",
            (call.owner,)).fetchall():
        asked, held = proposal or {}, held if state == "paused" else None
        still = state != "waiting_budget"
        if still or asked.get("clients"):
            question = asked.get("id", str(job))
            who = _program(call, None, file_requests.CLIENTS.get(client, client)) if client else None
            out.append(Row("paid", question, at, who, values={
                "id": str(job), "version": version, "proposal": question, "reason": held or asked.get("switch", "lost"),
                "retry": None if still else asked.get("retry"),
                # a command is no title: the page names such a job by its kind
                "text": None if (message or "/").startswith("/") else _cut(message, WORDS), "intent": intent,
                "clients": asked.get("clients", []), "cost": asked.get("cost"),
                "total_cost": asked.get("total_cost")}, stamp=_stamp(version) if held else None))
    return out


def _backup(call: Call) -> list[Row]:
    """The autobackup fails: one row, however often it did, until a copy is made, it is switched off or another folder
    is chosen. It cannot be put off: that would hide that there is no copy."""
    try:
        failed = autobackup.need(call.backup()) if call.backup else None
    except OSError:
        return []                           # its state is held by another program: the settings say so
    return [Row("backup", "copy", _at(failed["at"]), values=failed["values"])] if failed else []


@dataclass(frozen=True)
class _WallCount:
    stamp: tuple
    writable: frozenset[uuid.UUID]
    n: int


# One number per vault and owner. No text or references to a request connection.
_wall_counts: dict[tuple, _WallCount] = {}


def _wall_stamp(call: Call, *, recount: bool) -> tuple | None:
    """Only the background count needs the latest revision and status. A read checks rights and switches."""
    if call.server or not call.agent.startswith("person:"):
        return None
    from .maintenance import runner
    managed = bool(os.environ.get(runner.ENV["linker"], "").strip())
    latest = (", (SELECT id FROM atom_revision ORDER BY id DESC LIMIT 1), "
              "(SELECT id FROM status_log ORDER BY id DESC LIMIT 1)") if recount else ""
    return call.conn.execute(
        f"SELECT (SELECT epoch + right_edits FROM catalyst_policy_epoch WHERE owner = %s){latest} "
        "FROM maintenance_state WHERE id = 1 AND enabled AND NOT paused AND run_when <> 'button' "
        "AND (linker IS NOT NULL OR %s) AND NOT tidies AND NOT EXISTS (SELECT 1 FROM need_mark "
        "WHERE person = %s AND key = 'tidy:old' AND seen_at IS NOT NULL)",
        (call.agent, managed, call.person)).fetchone()


def warm_tidy(call: Call) -> None:
    """Keep the last count until the background loop has its replacement, unless rights have changed."""
    from .maintenance import tidy
    stamp = _wall_stamp(call, recount=True)
    key = call.owner, call.person, call.agent
    previous = _wall_counts.get(key)
    if stamp is None or (previous and previous.stamp == stamp):
        return
    allowed = rights.of(call.conn, call.agent)
    with rights.using(call.conn, allowed):
        n = tidy.count(call.conn)
    if len(_wall_counts) >= 32 and key not in _wall_counts:
        _wall_counts.pop(next(iter(_wall_counts)), None)
    _wall_counts[key] = _WallCount(stamp, allowed.writable, n)


def _tidy(call: Call) -> list[Row]:
    """One offer, only on the owner's machine, while the switch is off."""
    saved = _wall_counts.get((call.owner, call.person, call.agent))
    if not saved or not saved.n or saved.stamp[:1] != _wall_stamp(call, recount=False):
        return []
    # The talk can be narrower than the background work. Never give it a count of the hidden records.
    visible = visibility.current()
    if visibility.current_atoms() is not None or (visible is not None and not saved.writable <= visible):
        return []
    return [Row("tidy", "old", None, n=saved.n)]


def _accepted(call: Call) -> list[Row]:
    return [Row("accepted", a["id"], _at(a["checked_at"] or a["created_at"]),
                crystal={"id": a["crystal"], "name": a["name"]}, values={"id": a["id"], "role": a["role"]})
            for a in asks.mine(call.conn, check=False) if a["state"] == "yes"]


def _identity(call: Call) -> dict:
    def read():
        if call.state is None:
            return {}
        try:
            return keyfile.view(call.conn, call.state, call.person)
        except (keyfile.KeyfileError, OSError):
            return {}                       # the profile says what is wrong with the key file
    return call.once("identity", read)


def _own_computer(call: Call) -> list[Row]:
    """A computer that signed in under the id of this person and is not signed by it yet."""
    return [Row("mine", c["key"], _at(c["since"]), values={"id": c["key"], "computer": c["label"]})
            for c in _identity(call).get("computers", []) if c["state"] == "ask"]


def _made_on(call: Call) -> list[Row]:
    out: dict[str, Row] = {}
    for a in _identity(call).get("asks", []):
        if a["kind"] == "made_on":
            id_ = a["id"] or _short(str(a["crystal"]))
            out.setdefault(id_, Row("made_on", id_, None, values={"id": a["id"], "computer": a["name"]}))
    return list(out.values())


def _key(call: Call) -> list[Row]:
    """The personal key was never saved. Asked from the day after it was made, and only of one who has a cloud
    crystal: there the name rests on it."""
    found = _identity(call)
    key = found.get("key") or {}
    made = _at(key.get("made"))
    if key.get("state") != "open" or key.get("saved") or not keys.valid_id(found.get("id")) or not _connected(call) \
            or (made is not None and made.astimezone().date() >= datetime.now().astimezone().date()):
        return []
    return [Row("key", found["id"], made)]


def _folder(call: Call) -> list[Row]:
    return [Row("folder", f"{crystal}:{_short(root)}", at, crystal={"id": str(crystal), "name": name},
                values={"folder": _last(root), "path": root}, held={"root": root, "crystal": crystal})
            for root, crystal, name, at in call.conn.execute(
                "SELECT p.root, p.crystal, coalesce(c.name, p.crystal_name), p.requested_at FROM project_trust p "
                "LEFT JOIN crystal c ON c.id = p.crystal WHERE p.state = 'pending' "
                "ORDER BY p.requested_at DESC, p.root").fetchall()]


def _file(call: Call) -> list[Row]:
    return [Row("file", str(rid), at, _program(call, agent), values={"file": _last(path), "path": path},
                group=agent or "") for rid, path, agent, at in call.conn.execute(
                    "SELECT id, path, agent, asked_at FROM file_request WHERE state = 'open' "
                    "ORDER BY asked_at DESC, id DESC").fetchall()]


# --- the servers of the own amemo ---

@dataclass
class Connected:
    id: uuid.UUID
    name: str
    crystal: uuid.UUID
    title: str
    read: bool                              # the first exchange went through
    state: str | None
    news: dict
    needs: dict


def _connected(call: Call) -> list[Connected]:
    if call.server:
        return []
    return call.once("connected", lambda: [Connected(*r) for r in call.conn.execute(
        "SELECT r.id, r.name, c.id, c.name, r.synced_at IS NOT NULL, r.sync_state, coalesce(r.news, '{}'), "
        "coalesce(r.needs, '{}') FROM remote r JOIN crystal c ON c.id = r.crystal WHERE r.sync "
        "AND coalesce(r.sync_state, '') NOT IN ('revoked', 'detached') ORDER BY lower(c.name), c.id").fetchall()])


def _refused(call: Call) -> list[Row]:
    out = []
    for r in _connected(call):
        at = call.conn.execute("SELECT max(coalesce(answered_at, created_at)) FROM sync_outbox WHERE remote = %s "
                               "AND state = 'rejected'", (r.id,)).fetchone()[0]
        bad = [s for s in sync.record_states(call.conn, r.crystal) if s["state"] == "rejected"] if at else []
        if bad:
            texts = _texts(call.conn, (uuid.UUID(s["ref"][4:]) for s in bad[:3]))
            out.append(Row("refused", str(r.crystal), at, crystal={"id": str(r.crystal), "name": r.title},
                           refs=[_ref(k, t.payload) for k, t in texts.items()], n=len(bad),
                           values={"reason": _cut(next((s["reason"] for s in bad if s["reason"]), None), QUOTE)}))
    return out


def _from_server(call: Call, r: Connected, item) -> Row | None:
    """A row as the server sent it, checked: a kind this version does not know, or a broken row, is left out."""
    if not isinstance(item, dict) or not isinstance(item.get("key"), str) or not KEY.fullmatch(item["key"]):
        return None
    kind, rest = item["key"].split(":", 1)
    if kind not in CASES or CASES[kind].where == "own" or item.get("kind") != kind:
        return None
    id_, _, stamp = rest.partition(".")

    def parts(name: str) -> list:
        return item[name] if isinstance(item.get(name), list) else []

    def part(name: str) -> dict | None:
        return item[name] if isinstance(item.get(name), dict) else None
    who = part("who")
    if who is not None and isinstance(who.get("agent"), str):
        # a program of this person: this computer knows its name, without the member the server puts at its end
        member = call.once(f"member {r.crystal}", lambda: sync.known_member(call.conn, r.crystal))
        who = _program(call, identity.at_home(who["agent"], member))
    return Row(kind, id_, _at(item.get("at")), who, {"id": str(r.crystal), "name": r.title},
               [{"ref": f["ref"], "title": f.get("title")} for f in parts("refs")
                if isinstance(f, dict) and isinstance(f.get("ref"), str)], part("values") or {}, part("place"),
               n=item["n"] if type(item.get("n")) is int and item["n"] > 0 else 1, stamp=stamp or None, remote=r.id,
               items=[i for i in (_from_server(call, r, one) for one in parts("items")) if i is not None])


def _from_servers(call: Call) -> list[Row]:
    rows = [row for r in _connected(call) if isinstance(r.needs.get("items"), list)
            for row in (_from_server(call, r, item) for item in r.needs["items"]) if row is not None]
    # the names of the records that are here: in the language of this screen
    refs = [f for row in rows for one in (row, *row.items) for f in one.refs]
    names = dict(call.conn.execute(
        "SELECT 'atm:' || atom_id, payload->'label' FROM atom_current WHERE atom_id = ANY(%s::uuid[])",
        ([f["ref"][4:] for f in refs if re.fullmatch(f"atm:{_UUID}", f["ref"])],)).fetchall())
    for f in refs:
        f["title"] = _cut(names.get(f["ref"]), TITLE) or f["title"]
    return rows


# --- the page ---

def _hidden(call: Call) -> set[str]:
    return {r[0] for r in call.conn.execute("SELECT key FROM need_mark WHERE person = %s AND (seen_at IS NOT NULL "
                                            "OR later_until > now())", (call.person,)).fetchall()}


def _asks_here(call: Call, case: Case) -> bool:
    # a reader changes nothing on the server: nothing is asked of them
    return case.where in ("both", "server" if call.server else "own") and call.role != "reader"


def _rows(call: Call, kind: str) -> list[Row]:
    return call.once(f"rows {kind}", lambda: CASES[kind].rows(call)) if _asks_here(call, CASES[kind]) else []


def _grouped(rows: list[Row]) -> list[Row]:
    out = [r for r in rows if r.group is None]
    groups: dict[tuple, list[Row]] = {}
    for row in rows:
        if row.group is not None:
            groups.setdefault((row.kind, row.group), []).append(row)
    for (kind, group), members in groups.items():
        first = members[0]
        if len(members) < first.least:
            out += members
            continue
        out.append(Row(kind, f"g:{_short(group)}", max((m.at for m in members if m.at), default=None),
                       first.who if all(m.who == first.who for m in members) else None,
                       first.crystal if all(m.crystal == first.crystal for m in members) else None,
                       [f for m in members[:3] for f in m.refs[:1]],
                       {"file": first.values["file"]} if kind == "import" else {}, n=len(members),
                       stamp=_stamp(*sorted(m.key for m in members)), items=members))
    return out


def _shown(call: Call) -> list[Row]:
    """The rows of the page without what is put off or read: this amemo's and its servers'."""
    hidden = _hidden(call)
    rows = _grouped([r for kind in CASES for r in _rows(call, kind) if r.mark not in hidden])
    for row in _from_servers(call):
        left = [i for i in row.items if i.mark not in hidden]
        # the key of a server's group stands for all its rows: with one of them put off the others are answered singly
        rows += [row] if len(left) == len(row.items) and row.mark not in hidden else left
    order = {kind: n for n, kind in enumerate(CASES)}
    rows.sort(key=lambda r: (order[r.kind], -(r.at.timestamp() if r.at else 0)))
    return rows


def _late(call: Call, rows: list[Row]) -> list[bool]:
    """Not all at once: three contradictions, and three questions about records of one cloud crystal; the rest waits
    behind «Ещё» and is not in the number of the menu."""
    apart, out = 0, []
    clouds: Counter = Counter()
    for row in rows:
        cloud = (row.crystal or {}).get("id") if (call.server or row.remote) and row.kind in ABOUT_RECORDS else None
        late = (row.kind in APART and apart >= MOST) or (cloud is not None and clouds[cloud] >= MOST)
        if not late:
            apart += row.kind in APART
            clouds[cloud] += 1
        out.append(late)
    return out


def page(call: Call) -> dict:
    """GET /needs: the number of the menu and the page in one answer, so they cannot disagree."""
    from .catalyst import done
    rows = _shown(call)
    late = _late(call, rows)
    if call.server:
        main = _served(call)
        listed = [{**main, "unread": news.count(call.conn, uuid.UUID(main["id"]), person=call.person),
                   "offline": False}]
    else:
        listed = [{"id": str(r.crystal), "name": r.title, "offline": r.state == "offline",
                   "unread": r.news["unread"] if type(r.news.get("unread")) is int else 0}
                  for r in _connected(call) if r.read]
    return {"count": late.count(False), "items": [r.view(v) for r, v in zip(rows, late)], "crystals": listed,
            # nothing of it is here yet, and its first exchange did not go through
            "failed": [{"id": str(r.crystal), "name": r.title} for r in _connected(call)
                       if not r.read and r.state not in (None, "partial", "in_sync")],
            "done": None if call.server else done.summary(call.conn, call.person)}


def waiting(call: Call) -> dict[str, int]:
    """{kind: how many} of the page, for the talk with Catalyst: numbers only, and none of a crystal closed to him."""
    seen, out = visibility.current(), Counter()
    for row in _shown(call):
        for one in row.items or [row]:
            if seen is None or one.crystal is None or uuid.UUID(str(one.crystal["id"])) in seen:
                out[one.kind] += one.n
    return dict(out)


# --- the question of a key ---

def _case(call: Call, key: str) -> Case:
    """The case of a key of this amemo; anything else is no question of this page."""
    kind = key.split(":", 1)[0]
    if not KEY.fullmatch(key) or kind not in CASES or not _asks_here(call, CASES[kind]):
        raise NeedError("no such question", code="not_found", status=404)
    return CASES[kind]


def _of_group(kind: str, mark: str, rows: list[Row]) -> list[Row]:
    return [r for r in rows if r.group is not None and f"{kind}:g:{_short(r.group)}" == mark]


def _find(call: Call, key: str) -> Row:
    """The question as it stands now: 409 already — it is settled, changed — it asks about something else by now."""
    _case(call, key)
    kind, mark = _kind(key), mark_of(key)
    rows = _rows(call, kind)
    if mark.startswith(f"{kind}:g:"):
        hidden = _hidden(call)
        members = _of_group(kind, mark, rows)
        found = next((r for r in _grouped([m for m in members if m.mark not in hidden]) if r.mark == mark), None)
        if found is None and members:
            raise NeedError("the list changed since it was shown", code="changed")
    else:
        found = next((r for r in rows if r.mark == mark), None)
    if found is None:
        raise _already(call, mark)
    if found.key != key:
        raise NeedError("the question changed since it was shown", code="changed")
    return found


def _already(call: Call, mark: str) -> NeedError:
    """Settled elsewhere: by whom and how, where the caller may know it. answer — left, right or the value that was
    chosen; null — it ended in another way than by an answer. An answer that was taken back asks anew: changed."""
    found = _settled(call, mark)
    if found is None:
        return NeedError("the question is asked anew", code="changed")
    return NeedError("the question is settled already", code="already",
                     extra={"who": _person(call, found[0]), "answer": found[1]})


def _settled(call: Call, mark: str) -> tuple[uuid.UUID | None, str | None] | None:
    conn, (kind, id_) = call.conn, mark.split(":", 1)
    if kind in ("ask", "new_id") and not call.admin:
        return None, None
    # an answer given on this page, alone or in a group
    row = conn.execute(
        "SELECT n.person, n.answer, n.undone_at IS NOT NULL OR coalesce(e.undone, false) FROM need_answer n "
        "LEFT JOIN LATERAL (SELECT bool_or(r ? 'undone') AS undone FROM jsonb_array_elements(n.undo->'rows') r "
        "WHERE split_part(r->>'key', '.', 1) = %(mark)s) e ON true "
        "WHERE split_part(n.key, '.', 1) = %(mark)s OR e.undone IS NOT NULL ORDER BY n.at DESC LIMIT 1",
        {"mark": mark}).fetchone()
    if row is not None and row[2] and kind in ABOUT_RECORDS:
        return None
    # what is left and right of two versions depends on who looks
    if row is not None and not row[2] and (kind != "versions" or row[0] == call.person):
        return row[0], "right" if row[1] == "editor" else row[1]
    if kind in ABOUT_RECORDS and re.fullmatch(_UUID, id_):
        return _settled_there(call, kind, uuid.UUID(id_))
    if kind == "folder":
        found = _root(conn, *id_.rsplit(":", 1)) if ":" in id_ else None
        return None, {"trusted": "right", "declined": "left"}.get(found[1]) if found else None
    where = {"ask": "answered_by, state FROM access_ask WHERE id::text = %s",
             "new_id": "NULL, state FROM person_key WHERE crystal = amemo_main_crystal() "
                       "AND person::text || ':' || id = %s",
             "file": "NULL, state FROM file_request WHERE id::text = %s"}.get(kind)
    row = conn.execute(f"SELECT {where}", (id_,)).fetchone() if where else None
    return (row[0], {"yes": "right", "bound": "right", "accepted": "right", "no": "left", "barred": "left",
                     "declined": "left"}.get(row[1])) if row else (None, None)


def _settled_there(call: Call, kind: str, id_: uuid.UUID) -> tuple[uuid.UUID | None, str | None]:
    """A question about a record that was settled on the page of the record or in the queue: by a verdict, or together
    with a change of the status."""
    row = call.conn.execute(
        "SELECT p.uid, v.outcome, s.status, ri.atom_revision_id, (SELECT b.id FROM atom_revision b "
        "WHERE b.atom_id = t.atom_id AND b.n < t.n AND b.review_state IN ('none', 'accepted') ORDER BY b.n DESC "
        "LIMIT 1) FROM review_item ri JOIN atom_revision t ON t.id = ri.atom_revision_id "
        "LEFT JOIN verification v ON v.review_item_id = ri.id "
        "LEFT JOIN status_log s ON s.record_id = ri.record_id AND s.changed_at = ri.closed_at "
        "LEFT JOIN person p ON p.agent = coalesce(v.agent, s.agent) WHERE ri.id = %s AND ri.state <> ALL(%s) LIMIT 1",
        (id_, list(review.OPEN))).fetchone()
    if row is None:
        return None, None
    who, verdict, status, other, main = row
    if verdict is None and kind in ("refuted", "rule") and status in review.CLOSING_STATUSES:
        verdict = "refuted"                 # the question was about the record itself, and it was put away
    if verdict not in OTHER or kind == "two_values":
        return who, None
    right = verdict == RIGHT.get(kind, "confirmed")
    if kind == "versions" and call.server:
        writers = _writers(call, [r for r in (main, other) if r is not None])
        right ^= writers.get(other) == call.person != writers.get(main)
    return who, "right" if right else "left"


def _root(conn, crystal: str, short: str) -> tuple[str, str] | None:
    """(the folder of a key, the state of its question)."""
    return next(((root, state) for root, state in conn.execute(
        "SELECT root, state FROM project_trust WHERE crystal::text = %s", (crystal,)).fetchall()
        if _short(root) == short), None)


def _connection(call: Call, remote: str) -> Connected:
    found = next((r for r in _connected(call) if str(r.id) == remote), None)
    if found is None:
        raise NeedError("no such question", code="not_found", status=404)
    return found


# --- answers ---

def answer(call: Call, key: str, choice) -> dict:
    """The answer of the person → {undo}: what «Вернуть» names, null where there is no way back."""
    if not isinstance(choice, str) or not re.fullmatch(f"left|right|editor|both|atm:{_UUID}", choice):
        raise _wrong("this")
    cloud = CLOUD.fullmatch(key)
    if cloud and not call.server:
        return _answer_there(call, _connection(call, cloud[1]), key, cloud[2], choice)
    case = _case(call, key)
    if case.answer is None:
        raise _elsewhere()
    row = _find(call, key)
    return {"undo": _keep(call, row, choice, case.answer(call, row.items or [row], choice))}


def _keep(call: Call, row: Row, choice: str, entries: list[dict]) -> str | None:
    return keep(call.conn, call.person, row.key, row.kind, choice, entries)


def keep(conn, person: uuid.UUID, key: str, kind: str, answer: str, entries: list[dict]) -> str | None:
    """What the way back of an answer needs → its id; None — there is none. Also of «Вернуть» at what Catalyst did
    (done.take_back) and of the reverting of a batch (way_back.py)."""
    if not entries:
        return None
    made = uuid7()
    conn.execute("DELETE FROM need_answer WHERE at < now() - %s", (KEPT,))
    conn.execute("INSERT INTO need_answer (id, person, key, kind, answer, undo) VALUES (%s, %s, %s, %s, %s, %s)",
                 (made, person, key, kind, answer, Jsonb({"rows": entries})))
    return str(made)


def _elsewhere() -> NeedError:
    return NeedError("this question is answered in its own place", code="bad_request", status=400)


def _wrong(choice: str) -> NeedError:
    return NeedError(f"answer: {choice} is not an answer to this question", code="bad_request", status=400)


def _two(choice: str) -> bool:
    """The pair of a row: True — right, the answer that changes things."""
    if choice not in ("left", "right"):
        raise _wrong(choice)
    return choice == "right"


def _standing(conn, ids: list[uuid.UUID]) -> dict[uuid.UUID, tuple]:
    """record → (status, since when, current revision, its open items): what an answer may change. An item about a text
    that is not the one now is over (_asked)."""
    return {r[0]: r[1:] for r in conn.execute(
        "SELECT a.id, a.status, a.status_changed_at, c.id, ARRAY(SELECT i.id FROM review_item i JOIN atom_revision t "
        "ON t.id = i.atom_revision_id WHERE i.record_id = a.id AND i.state = ANY(%s) AND (t.id = c.id "
        "OR (t.review_state = 'pending' AND (i.reason = 'divergence' OR t.n > c.n))) ORDER BY i.created_at, i.id) "
        f"FROM atom a JOIN {records.present_sql('a.id')} c ON true WHERE a.id = ANY(%s)",
        (list(review.OPEN), ids)).fetchall()}


def _steps(before: dict[uuid.UUID, tuple], after: dict[uuid.UUID, tuple]) -> list[dict]:
    """What has changed between two looks at the same records (_standing), as «Вернуть» puts it back."""
    steps = []
    for record, (status, since, text, open_) in after.items():
        was, _, old, asked = before[record]
        closed = [str(i) for i in asked if i not in open_]
        if (was, old) != (status, text) or closed:
            steps.append({"record": str(record), "status": [was, status], "since": _iso(since),
                          "text": [str(old), str(text)], "closed": closed})
    return steps


def _decide(call: Call, rows: list[Row], act: Callable[[Row, datetime], str | None]) -> list[dict]:
    """act on the records of each row under their locks, oldest first; what it changed is what «Вернуть» puts back, an
    entry for each row. The answer of act — the id of a merge it made: that one is undone whole. In a group a row that
    was settled meanwhile is left out."""
    conn = call.conn
    out = []
    with conn.transaction():
        records._ensure_agent(conn, call.agent)
        last = records._lock_many(conn, [("atom", r) for r in sorted({r for w in rows for r in w.held["records"]})])
        at = max(datetime.now(timezone.utc), last) if last else datetime.now(timezone.utc)
        for row in sorted(rows, key=lambda r: r.at or at):
            before = _standing(conn, row.held["records"])
            try:
                with conn.transaction():
                    merge = act(row, at)
            except (review.ReviewError, records.RecordError) as e:
                if len(rows) > 1:
                    continue
                if isinstance(e, review.ReviewError) and e.code in ("closed", "stale", "not_found"):
                    raise _already(call, row.mark) from None
                raise
            out.append({"key": row.key, "ref": f"atm:{row.held['records'][0]}", "merge": merge} if merge else
                       {"key": row.key, "records": _steps(before, _standing(conn, row.held["records"]))})
        if not out:
            raise _already(call, rows[0].mark)
    return out


def _resolve(call: Call, rows: list[Row], choice: str) -> list[dict]:
    """An answer that settles the items of a row with a verdict of the person."""
    right = RIGHT[rows[0].kind]
    verdict = right if _two(choice) else OTHER[right]

    def act(row: Row, _when) -> str | None:
        merge = None
        for item in row.held["items"]:
            merge = review.resolve(call.conn, item, verdict, agent=call.agent).get("merge")
        return merge
    return _decide(call, rows, act)


def _correct(call: Call, rows: list[Row], choice: str) -> list[dict]:
    """The document contradicts a record. With its value known the right answer writes a new version of the record with
    it, checked by the person; the value and the text are those of the row that was shown."""
    if not _two(choice) or rows[0].held["text"] is None:
        return _resolve(call, rows, choice)

    def act(row: Row, _when) -> None:
        conn, [item], [record], shown = call.conn, row.held["items"], row.held["records"], row.held["revision"]
        if conn.execute("SELECT 1 FROM review_item i JOIN atom_current c ON c.atom_id = i.record_id WHERE i.id = %s "
                        "AND i.state = ANY(%s) AND c.id = %s", (item, list(review.OPEN), shown)).fetchone() is None:
            raise review.ReviewError("the record changed since", code="stale")
        body = legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", shown, row.held["text"]))
        records.commit(conn, [records.Item("atom", body, record, checkpoint=True)], agent=call.agent,
                       reason="the value of its document")
        at = max(datetime.now(timezone.utc), records._lock(conn, "atom", record))
        records.set_status_locked(conn, "atom", record, "verified", agent=call.agent, reason="review:semantic_doubt",
                                  at=at)
        review.close_stale(conn, "atom", record, at=at)
    return _decide(call, rows, act)


def _depart(call: Call, rows: list[Row], choice: str) -> list[dict]:
    """A deviation: «Согласиться» replaces the decision. team_kinds.supersede leaves out a decision it has replaced
    once before (after «Вернуть»), and here the person says it again: such a one is replaced here."""
    agree = _two(choice)

    def act(row: Row, at: datetime) -> None:
        review.resolve(call.conn, row.held["items"][0], "confirmed" if agree else "refuted", agent=call.agent)
        for target in row.held["targets"] if agree else []:
            if call.conn.execute("SELECT status FROM atom WHERE id = %s", (target,)).fetchone()[0] \
                    not in review.CLOSING_STATUSES:
                records.set_status_locked(call.conn, "atom", target, "superseded", agent=call.agent,
                                          reason=f"{team_kinds.REASON}{row.held['records'][0]}", at=at)
    return _decide(call, rows, act)


def _compare(call: Call, rows: list[Row], choice: str) -> list[dict]:
    """Two versions: «Оставить мою» (left) or «Заменить мою этой» (right). The other text is taken whole and only
    with the texts that were shown: a newer one meanwhile answers 409."""
    replace = _two(choice)

    def act(row: Row, _when) -> None:
        if replace != row.held["swapped"]:
            review.resolve(call.conn, row.held["items"][0], "confirmed", agent=call.agent, whole=True,
                           shown=row.held["shown"])
        else:
            review.resolve(call.conn, row.held["items"][0], "refuted", agent=call.agent)
    return _decide(call, rows, act)


def _choose(call: Call, rows: list[Row], choice: str) -> list[dict]:
    """Which value is right. The chosen record is confirmed, a record with another value leaves the search
    (deprecated: it comes back whole); one with the same value stays. «Верны оба» closes the question only."""
    sides, prop = rows[0].held["records"], rows[0].held["prop"]
    chosen = None
    if choice.startswith("atm:") and uuid.UUID(choice[4:]) in sides:
        chosen = uuid.UUID(choice[4:])
    elif choice in ("left", "right") and len(sides) == 2:
        chosen = sides[_two(choice)]
    elif choice != "both":
        raise _wrong(choice)

    def act(row: Row, at: datetime) -> None:
        texts = _texts(call.conn, sides)
        facts = {r: {prop: level3._facts(texts[r].payload)[prop]} for r in sides}
        wrong = {r for r in sides if chosen is not None and r != chosen and _differ(facts[chosen], facts[r])}
        for item, record in row.held["items"].items():
            if record not in wrong:
                review.resolve(call.conn, item, "confirmed", agent=call.agent)
        for record in sides:
            # a copy of a cloud crystal is left as it is: its own server decides about it
            if (record in wrong or record == chosen) and texts[record].crystal in _here(call):
                records.set_status_locked(call.conn, "atom", record, "deprecated" if record in wrong else "verified",
                                          agent=call.agent, reason="review:high_risk", at=at)
                review.close_stale(call.conn, "atom", record, at=at)
    return _decide(call, rows, act)


def _let_in(call: Call, rows: list[Row], choice: str) -> list[dict]:
    accept = choice == "editor" or _two(choice)
    if any(r.held["known"] for r in rows):
        raise _wrong(choice)                # the whole id has to be compared first, in the settings
    body = {"accept": accept, "role": "member" if choice == "editor" else "reader"}
    out = []
    for row in rows:
        try:
            asks.answer(call.conn, row.id, body, actor=call.person, address=call.address)
        except asks.AskError as e:
            if e.code != "not_found":
                raise
            continue                        # another administrator was faster
        out.append({"key": row.key, "ask": row.id})
    if not out:
        raise _already(call, rows[0].mark)
    return out


def _take_id(call: Call, rows: list[Row], choice: str) -> list[dict]:
    """A new id of a member. Declined, its accesses are closed; accepted, the former id is gone: no way back."""
    held = rows[0].held
    person_keys.decide(call.conn, crystals.main_id(call.conn), held["uid"], held["id"], _two(choice),
                       actor=call.person)
    return []


def _not_me(call: Call, rows: list[Row], choice: str) -> list[dict]:
    """«Не я»: this id is never asked about again. The mark is of this amemo: the crystal is told nothing, and the id is
    not used. «Подтвердить» takes the id and is a call of the profile (person_keys.answer)."""
    if _two(choice):
        raise _elsewhere()
    call.conn.execute("INSERT INTO need_mark (person, key, later_until) VALUES (%s, %s, 'infinity') "
                      "ON CONFLICT (person, key) DO UPDATE SET later_until = 'infinity'", (call.person, rows[0].mark))
    return [{"key": rows[0].key, "mark": rows[0].mark}]


def _trust(call: Call, rows: list[Row], choice: str) -> list[dict]:
    held = rows[0].held
    binding.decide(call.conn, held["root"], held["crystal"], "trust" if _two(choice) else "decline", agent=call.agent)
    return [{"key": rows[0].key, "folder": _short(held["root"]), "crystal": str(held["crystal"])}]


def _give(call: Call, rows: list[Row], choice: str) -> list[dict]:
    allow, out = _two(choice), []
    refused = None
    for row in rows:
        allowed: list[str] = []
        try:
            if allow:
                allowed = file_requests.give(call.conn, call.settings, call.store, row.id, agent=call.agent)[1]
            else:
                file_requests.decline(call.conn, row.id)
        except Refused as e:
            refused = e                     # the file is gone or not a document: its question stays
            continue
        out.append({"key": row.key, "file": row.id, "allowed": allowed})
    if refused is not None and not out:
        raise _already(call, rows[0].mark) if refused.code == "not_found" else refused
    return out


def _answer_there(call: Call, r: Connected, key: str, there: str, choice: str) -> dict:
    """The question of a server is answered there: it alone says that it is settled or changed."""
    if not KEY.fullmatch(there) or _kind(key) not in CASES or CASES[_kind(key)].where == "own":
        raise NeedError("no such question", code="not_found", status=404)
    remote = sync.get(call.conn, r.name)
    try:
        made = sync.forward(call.conn, remote, "POST", f"/api/v1/needs/{there}", {"answer": choice}, agent=call.agent)
    except sync.SyncError as e:
        if e.code in ("already", "changed", "not_found"):
            _again(call, remote, key)
        raise
    # it leaves the list even when the server cannot be asked for the next questions now
    left = [{**i, "items": [m for m in i.get("items") or [] if m.get("key") != there]}
            for i in r.needs.get("items") or [] if i.get("key") != there]
    call.conn.execute("UPDATE remote SET needs = %s WHERE id = %s", (Jsonb({"items": left}), r.id))
    _again(call, remote, key)
    back = made.get("undo")
    row = Row(_kind(key), mark_of(there).split(":", 1)[1], None, remote=r.id)
    return {"undo": _keep(call, row, choice, [{"key": key, "cloud": str(r.id), "undo": back}]
                          if isinstance(back, str) else [])}


def _again(call: Call, remote: sync.Remote, key: str) -> None:
    """After an answer on a server: its new texts and its questions."""
    from . import api
    if _kind(key) in ABOUT_RECORDS:
        api._catch_up(call.conn, remote, call.store)
    sync.refresh_needs(call.conn, remote)


# --- «Вернуть» ---

def undo(call: Call, answer_id: uuid.UUID, key: str | None = None) -> dict:
    """Take an answer back, or the one row of it that key names → {undone, skipped: [{key, ref, code}]}: the question is
    asked again. What was changed since the answer stays as it is now and is named (ref, changed_since); nothing went
    back — 409 with the same names. Kept are the marks of the rows that went back, so each goes back once, by itself or
    with the others. The «Отменить» of what was taken back from Catalyst (done.take_back) is one of the answers: what he
    did in a cloud crystal may have to wait for its server (needs_connection, refused, as in done.undo)."""
    kept = _kept(call, answer_id)
    if "cloud" in kept["rows"][0]:
        return _undo_there(call, answer_id, kept["rows"][0], key)
    skipped: list[dict] = []
    done, silent, refusal = 0, set(), None
    with call.conn.transaction():
        kept = _kept(call, answer_id, " FOR UPDATE")        # a second press waits here and finds it done
        rows = [e for e in kept["rows"] if key in (None, e["key"])]
        if not rows:
            raise NeedError("no such row in this answer", code="not_found", status=404)
        rows = [e for e in rows if "undone" not in e]
        if not rows:
            raise _undone()
        for entries in _together(rows):
            code, home = "changed_since", entries[0].get("crystal")
            try:
                if home in silent:          # each request to a silent server waits: one of them is enough
                    back, moved, code = False, entries[0]["ref"], "needs_connection"
                else:
                    with call.conn.transaction():
                        back, moved = _back(call, entries)
            except sync.SyncError as e:
                refusal, back, moved = e, False, entries[0].get("ref")
                code = "needs_connection" if e.state == "offline" else "refused"
                if e.state == "offline":
                    silent.add(home)
            if back:
                done += len(entries)
                for entry in entries:
                    entry["undone"] = True
            else:
                skipped += [{"key": e["key"], "ref": moved, "code": code} for e in entries]
        if not done:
            if refusal is not None and all(s["code"] != "changed_since" for s in skipped):
                raise refusal
            raise _moved(skipped)
        call.conn.execute("UPDATE need_answer SET undo = %s, undone_at = CASE WHEN %s THEN now() END WHERE id = %s",
                          (Jsonb(kept), all("undone" in e for e in kept["rows"]), answer_id))
    return {"undone": done, "skipped": skipped}


def _kept(call: Call, answer_id: uuid.UUID, lock: str = "") -> dict:
    """What an answer of this person keeps for its way back."""
    row = call.conn.execute(f"SELECT undo, undone_at FROM need_answer WHERE id = %s AND person = %s{lock}",
                            (answer_id, call.person)).fetchone()
    if row is None:
        raise NeedError("no such answer", code="not_found", status=404)
    if row[1] is not None:
        raise _undone()
    return row[0]


def _undone() -> NeedError:
    return NeedError("the answer is taken back already", code="already_undone")


def _moved(skipped: list[dict]) -> NeedError:
    """Nothing went back: all of it was changed since."""
    return NeedError("it was changed since", code="changed_since", extra={"skipped": skipped})


def _together(rows: list[dict]) -> list[list[dict]]:
    """The entries that go back as one: a group may hold several edits of one record, and each was taken over the one
    before it."""
    out: dict[Any, list[dict]] = {}
    for n, entry in enumerate(rows):
        out.setdefault(tuple(s["record"] for s in entry.get("records") or []) or n, []).append(entry)
    return list(out.values())


def _undo_there(call: Call, answer_id: uuid.UUID, entry: dict, key: str | None) -> dict:
    """The server keeps the rows of its answer and knows which of them went back; here it is done when all of it is."""
    r = _connection(call, entry["cloud"])
    remote, home = sync.get(call.conn, r.name), f"cloud.{r.id}."

    def named(skipped) -> list[dict]:
        return [{**s, "key": home + s["key"]} for s in skipped or []]
    whole = key in (None, entry["key"])
    try:
        made = sync.forward(call.conn, remote, "POST", f"/api/v1/needs/answers/{entry['undo']}/undo",
                            None if whole else {"key": key.removeprefix(home)}, agent=call.agent)
    except sync.SyncError as e:
        if e.code == "changed_since":
            _again(call, remote, entry["key"])
            raise _moved(named(e.extra.get("skipped"))) from None
        raise
    if whole and not made["skipped"]:
        call.conn.execute("UPDATE need_answer SET undone_at = now() WHERE id = %s", (answer_id,))
    _again(call, remote, entry["key"])
    return {"undone": made["undone"], "skipped": named(made["skipped"])}


def _back(call: Call, entries: list[dict]) -> tuple[bool, str | None]:
    """(is it taken back, the record that has changed since)."""
    conn, entry = call.conn, entries[0]
    if "done" in entry:
        from .catalyst import done
        return done.again(call, entry), entry["ref"]
    if "merge" in entry:                    # with the text it took: the joining is not asked about again
        try:
            merges.undo(conn, entry["merge"], agent=call.agent)
        except merges.MergeError:
            return False, entry["ref"]
        return True, None
    if "ask" in entry:
        return asks.reopen(conn, entry["ask"], actor=call.person, address=call.address), None
    if "mark" in entry:
        if conn.execute("UPDATE need_mark SET later_until = NULL WHERE person = %s AND key = %s "
                        "AND later_until = 'infinity'", (call.person, entry["mark"])).rowcount == 0:
            raise _undone()                 # by DELETE …/later
        return True, None
    if "file" in entry:
        return file_requests.reopen(conn, entry["file"], entry["allowed"], agent=call.agent), None
    if "folder" in entry:
        found = _root(conn, entry["crystal"], entry["folder"])
        return conn.execute("UPDATE project_trust SET state = 'pending', decided_at = NULL, decided_by = NULL "
                            "WHERE root = %s AND crystal = %s AND state <> 'pending'",
                            (found and found[0], entry["crystal"])).rowcount == 1, None
    moved = _records_back(call, _whole(entries))
    return moved is None, moved


def _whole(entries: list[dict]) -> list[dict]:
    """One step for each record: from before the first answer about it to after the last one."""
    out: dict[str, dict] = {}
    for step in (s for e in entries for s in e["records"]):
        first = out.get(step["record"], step)
        out[step["record"]] = {**step, **{k: [first[k][0], step[k][1]] for k in ("status", "text")},
                               "closed": step["closed"] if first is step else first["closed"] + step["closed"]}
    return list(out.values())


def _records_back(call: Call, steps: list[dict]) -> str | None:
    """The records of one answer as they stood before it: all of them, or none and the one that has changed since."""
    conn = call.conn
    records._ensure_agent(conn, call.agent)
    last = records._lock_many(conn, [("atom", r) for r in sorted(uuid.UUID(s["record"]) for s in steps)])
    for s in steps:
        if _changed(conn, s):
            return f"atm:{s['record']}"
    at = max(datetime.now(timezone.utc), last) if last else datetime.now(timezone.utc)
    for step in reversed(steps):
        _record_back(call, uuid.UUID(step["record"]), step, at)
    return None


def _changed(conn, step: dict) -> bool:
    """Was the record changed after this step (_steps). To put a former text back over a tag renamed since would undo
    the renaming too, so then the text must be the very one the step left. A record that went into a cloud crystal
    since is not written from here (the guard of the exchange, 0036), unless its server has not got it yet and the
    caller writes there (way_back.undo, sync.local_writes)."""
    record, (old, new) = uuid.UUID(step["record"]), step["text"]
    if conn.execute("SELECT 1 FROM atom a JOIN remote m ON m.crystal = a.crystal WHERE a.id = %s "
                    "AND (current_setting('amemo.sync', true) IS DISTINCT FROM 'local' "
                    "OR EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = a.id))", (record,)).fetchone():
        return True
    if old != new and conn.execute("SELECT 1 FROM atom_current c JOIN atom_revision r USING (content_hash) "
                                   "WHERE c.atom_id = %s AND r.id = %s", (record, new)).fetchone() is None:
        return True
    return review_batch.changed_since(conn, record, step["status"][1], uuid.UUID(new), _at(step["since"]))


def _record_back(call: Call, record: uuid.UUID, step: dict, at: datetime, package: uuid.UUID | None = None) -> None:
    """The status and the text from before the answer, and its questions asked again. The former text comes back as a
    new revision, and an edit that waits under it is over (review.close_stale): each of them waits anew above it, no
    matter whether the answer closed its question or this does. An accepted layout (tags.lay_out) goes back with all
    that rests on the words, as it came: what was asked about the former text is on this one already. package — the
    changeset the records of a batch go back in together (way_back.py), and its links after them: a checked record may
    miss one until then."""
    conn, reason = call.conn, "an answer is taken back"
    old, new = (uuid.UUID(t) for t in step["text"])
    open_ = _standing(conn, [record])[record][3]
    laid = old != new and conn.execute(
        "SELECT EXISTS (SELECT 1 FROM review_item i JOIN atom_revision o ON o.id = %s "
        "AND o.content_hash = i.details->>'tidied' WHERE i.id = ANY(%s::uuid[]) AND i.atom_revision_id = %s)",
        (old, step["closed"], new)).fetchone()[0]
    if old != new:
        payload = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (old,)).fetchone()[0]
        body = legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", old, payload))
        if laid:
            back = tags.put_layout(conn, record, body, agent=call.agent, reason=reason, at=at)
        else:
            item = records.Item("atom", body, record, checkpoint=True)
            if package is None:
                [made] = records.commit(conn, [item], agent=call.agent, reason=reason).revisions
            else:
                plan = records._Planned(item, record, f"atm:{record}", new=False)
                records._prepare_body(conn, plan, {})
                made = records._write_revision(conn, plan, package, call.agent, reason, at)
            back = made.revision_id if made.created else None
        if back is not None:
            credits.copy(conn, back, old, restored=True)
    records.set_status_locked(conn, "atom", record, step["status"][0], agent=call.agent, reason="review:undo", at=at,
                              pending_body=package is not None)
    review.close_stale(conn, "atom", record, at=at)      # what was asked about the text that is not there any more
    now, n = conn.execute("SELECT id, n FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
    packages: dict[bool, uuid.UUID] = {False: package} if package else {}
    anew: dict[uuid.UUID, uuid.UUID | None] = {}
    for about, number, why, details, asked, state, verdict in conn.execute(
            "SELECT r.id, r.n, i.reason, i.details, i.changeset_id, r.review_state, (SELECT v.id FROM verification v "
            "WHERE v.review_item_id = i.id LIMIT 1) FROM review_item i JOIN atom_revision r "
            "ON r.id = i.atom_revision_id WHERE (i.id = ANY(%(closed)s::uuid[]) AND NOT (%(laid)s AND r.id = %(old)s)) "
            "OR (i.id = ANY(%(open)s::uuid[]) AND i.state = 'obsolete' AND r.review_state = 'pending') "
            # an edit first, then the other questions about it
            "ORDER BY r.n, i.reason NOT IN ('edit', 'imported', 'divergence'), i.created_at, i.id",
            {"closed": step["closed"], "open": open_, "laid": laid, "old": old}).fetchall():
        over = state == "pending" and why != "divergence" and number < n
        if why in ("edit", "imported", "divergence") and (over or state in ("accepted", "declined")):
            form = "tidied" in (details or {})           # its words and their author are of the text under it
            if form not in packages:
                packages[form] = records._new_changeset(
                    conn, agent=call.agent, activity=None, reason=reason, state="approved",
                    check_report=authorship.form_report() if form else None, at=at)
            anew[about] = review.reopen(conn, "atom", record, review._wire(conn, "atom", about), agent=call.agent,
                                        at=at, changeset_id=packages[form], question=why)
        else:
            text = anew.get(about) or (about if state == "pending" else now)
            review.insert_item(conn, "atom", record, text, why, changeset_id=asked,
                               details={**(details or {}), **({"undo_of": str(verdict)} if verdict else {})},
                               agent=call.agent, at=at)
    records._refresh(conn, "atom", record)


# --- «Позже» and «opened» ---

def _members(call: Call, key: str) -> list[str]:
    """The marks of the rows a key stands for, those that are put off already too."""
    cloud, mark = CLOUD.fullmatch(key), mark_of(key)
    if cloud and not call.server:
        _connection(call, cloud[1])
        for row in _from_servers(call):
            if row.mark == mark:
                return [i.mark for i in row.items] or [mark]
            if any(i.mark == mark for i in row.items):
                return [mark]
        raise NeedError("the question is settled already", code="already", extra={"who": None, "answer": None})
    _case(call, key)
    kind, rows = _kind(key), _rows(call, _kind(key))
    found = _of_group(kind, mark, rows) if mark.startswith(f"{kind}:g:") else [r for r in rows if r.mark == mark]
    if not found:
        raise _already(call, mark)
    return [r.mark for r in found]


def later(call: Call, key: str) -> dict:
    """«Позже»: the question comes back after its time → {until}; null — it is not asked again."""
    marks = _members(call, key)
    case, hidden = CASES[_kind(key)], _hidden(call)
    if case.later is None:
        raise NeedError("this question cannot be put off", code="bad_request", status=400)
    with call.conn.transaction():
        for mark in marks:
            if mark not in hidden:
                call.conn.execute(
                    "INSERT INTO need_mark (person, key, later_until, times) "
                    "VALUES (%(me)s, %(key)s, now() + %(time)s, 1) ON CONFLICT (person, key) DO UPDATE SET "
                    "times = need_mark.times + 1, later_until = CASE WHEN %(last)s AND need_mark.times + 1 >= %(most)s "
                    "THEN 'infinity' ELSE EXCLUDED.later_until END",
                    {"me": call.person, "key": mark, "time": case.later, "last": case.for_good, "most": FOR_GOOD})
        # a second press, from another window, answers the time of the first
        until = call.conn.execute(
            "SELECT CASE WHEN isfinite(max(later_until)) THEN max(later_until) END FROM need_mark WHERE person = %s "
            "AND key = ANY(%s)", (call.person, marks)).fetchone()[0]
    return {"until": _iso(until)}


def not_later(call: Call, key: str) -> None:
    """«Отменить» after «Позже»: what that press put off, not what was put off before it."""
    call.conn.execute(
        "UPDATE need_mark SET later_until = NULL, times = greatest(times - 1, 0) WHERE person = %(me)s "
        "AND key = ANY(%(keys)s) AND later_until = (SELECT max(later_until) FROM need_mark WHERE person = %(me)s "
        "AND key = ANY(%(keys)s))", {"me": call.person, "keys": _members(call, key)})


def seen(call: Call, key: str) -> None:
    """Opened: news about one's own question or edit is read by that."""
    # The person can refuse an offer that has disappeared since the last background count.
    own_offer = key == "tidy:old" and not call.server and call.agent.startswith("person:")
    marks = [key] if own_offer else _members(call, key)
    if not CASES[_kind(key)].seen:
        raise NeedError("this question is answered, not read", code="bad_request", status=400)
    with call.conn.transaction():
        for mark in marks:
            call.conn.execute("INSERT INTO need_mark (person, key, seen_at) VALUES (%s, %s, now()) "
                              "ON CONFLICT (person, key) DO UPDATE SET seen_at = now()", (call.person, mark))


# --- the closed list: what runs out in minutes, what stops Catalyst, people and access, records, answers to the person

CASES: dict[str, Case] = {
    "signin": Case(_signin, later=None),
    "login": Case(_login),
    "paid": Case(_paid),
    "backup": Case(_backup, later=None),
    "ask": Case(_ask, "server", _let_in),
    "accepted": Case(_accepted),
    "new_id": Case(_new_id, "server", _take_id),
    "mine": Case(_own_computer),
    "made_on": Case(_made_on, answer=_not_me),
    "folder": Case(_folder, answer=_trust),
    "file": Case(_file, answer=_give),
    "key": Case(_key, later=MONTH, for_good=True),
    "refuted": Case(_refuted, "both", _correct),
    "two_values": Case(_two_values, "both", _choose),
    "edit": Case(_edit, "both", _resolve),
    "deviation": Case(_deviation, "both", _depart),
    "versions": Case(_versions, "both", _compare),
    "import": Case(_import, "both", _resolve),
    "rule": Case(_rule, answer=_resolve),
    "refused": Case(_refused),
    "answered": Case(_answered, "server", seen=True),
    "declined": Case(_declined, "server", seen=True),
    "tidy": Case(_tidy, later=None, seen=True),
}
