"""«Перепроверить»: the second look at a record, for a mark of the person or for his own doubt (marks.py).

It differs from the first (requests.py) in what the model gets: not what was chosen, the candidates in another order,
and more to read. The program compares the answer with what stands at the record. The same — the mark goes. Another one
than he had chosen himself — he corrects it with a package of his own. Another one than the person had chosen — he
asks. Unsure again — he asks. He never puts back what the person took away, and there is no third look."""
from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from dataclasses import dataclass, replace

import psycopg

from .. import authorship, lang, lookup, records, tags, verbatim, visibility
from . import marks, requests, requests_write, who
from . import requests_text as words
from .requests_check import Act, Checked, Lists, Note, Question, check
from .requests_write import Job

TURN, PASS = 5, 10                                # records of one turn, of one pass
LOOKS = 2
FORMER = 2_000
OTHERS, ABOUT = 8, 5
ONE = ("kind", "folder", "crystal", "title", "date")
PROMPT = requests.PROMPT.removesuffix("DATA\n") + """Some notes come with more to read: former is the text before its \
last change, around are the notes written before and after it, linked are records it is linked to, and about of a \
person are records about them. They only help to decide who or what is meant: say is always copied from text.

DATA
"""


@dataclass(frozen=True)
class Look:
    """A record as he reads it again."""
    reading: requests.Reading
    marks: tuple[uuid.UUID, ...]
    doubts: tuple[tuple[str, str, str, uuid.UUID | None], ...]      # (key, word, name, whom he had bound)
    as_was: bool                                  # the text is the one his package was made from: its words are gone
    his: dict[str, list]                          # what his packages did here, by act
    now: str                                      # the text that stands


def due(conn, by: str, *, before, skip=()) -> list[Look]:
    """The marks made before this moment, the oldest first."""
    rows = conn.execute(
        "SELECT m.record, array_agg(m.id ORDER BY m.id), min(m.made_at) FROM note_mark m JOIN atom a "
        "ON a.id = m.record WHERE m.kind = 'again' AND m.closed_at IS NULL AND m.record <> ALL(%s::uuid[]) "
        f"AND {records.in_use_sql('a')} AND {visibility.sql('a')} GROUP BY m.record "
        f"HAVING bool_or(m.by = %s) AND max(m.made_at) < %s ORDER BY 3 LIMIT {TURN}",
        (list(skip), by, before)).fetchall()
    out = []
    for record, ids, _at in rows:
        look = _look(conn, record, ids)
        if look is None:
            continue
        if not look.reading.note.whole or not look.reading.note.writable:
            _over(conn, look, "gone")             # a private text, a card or a record he may not write any more
        else:
            out.append(look)
    return out


def _look(conn, record, ids) -> Look | None:
    row = tags._current(conn, record)
    if row is None or row[4]:
        return None
    now, source = _body(conn, row[0], row[2]), row[1]
    told = conn.execute("SELECT c.id, c.check_report->'records' FROM note_read t JOIN changeset c "
                        "ON c.id = t.changeset WHERE t.record = %s AND NOT t.undone AND c.agent = %s",
                        (record, authorship.KEEPER_AGENT)).fetchone()
    if told and marks._stands(conn, record, *told):
        source = next(one["from"] for one in told[1] if one["ref"] == f"atm:{record}")
    rev, at, payload = conn.execute("SELECT id, recorded_at, payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                                    (record, source)).fetchone()
    texts = _body(conn, rev, payload)
    slot = next((s for s, t in texts.items() if t != now.get(s)), next(iter(texts), lang.LANGS[0]))
    was = texts.get(slot, "")
    reading = requests.as_it_stands(conn, record, row, slot=slot, text=was, at=at, read=source,
                                    pasted=_typed(conn, record, source, slot, was))
    doubts = conn.execute("SELECT key, word, name, present FROM note_mark WHERE id = ANY(%s) AND by = 'catalyst'",
                          (ids,)).fetchall()
    return Look(reading, tuple(ids), tuple(doubts), was != now.get(slot, ""), _his(conn, record), now.get(slot, ""))


def _body(conn, revision, payload) -> dict[str, str]:
    body = verbatim.overlay(conn, "atom", revision, payload).get("body")
    return {s: t for s, t in body.items() if isinstance(t, str)} if isinstance(body, dict) else {}


def _typed(conn, record, n: int, slot: str, text: str) -> tuple[words.Span, ...] | None:
    """The pasted places of this text when the person typed it here since the update; None — it came another way, and
    its words command nothing."""
    rows = conn.execute(
        "SELECT r.id, r.payload, w.pasted FROM atom_revision r JOIN written_here w ON w.changeset = r.changeset_id "
        "AND w.how = 'author' WHERE r.atom_id = %s AND r.n <= %s AND r.recorded_at > (SELECT requests_since "
        "FROM maintenance_state WHERE id = 1) ORDER BY r.n DESC LIMIT 5", (record, n)).fetchall()
    for revision, payload, pasted in rows:
        if _body(conn, revision, payload).get(slot) == text:
            return tuple((a, b) for a, b in pasted or [])
    return None


def _his(conn, record) -> dict[str, list]:
    """What his own packages did at this record, act by act, the newest first."""
    out: dict[str, list] = {}
    for one in conn.execute(
            "SELECT act FROM changeset c CROSS JOIN LATERAL jsonb_array_elements(c.check_report->'records') one "
            "CROSS JOIN LATERAL jsonb_array_elements(one->'acts') act "
            # written so for the index changeset_requests (0097)
            f"WHERE c.report_format = '{authorship.REQUEST_REPORT}' AND c.agent = %s AND one->>'ref' = %s "
            "ORDER BY c.created_at DESC",
            (authorship.KEEPER_AGENT, f"atm:{record}")):
        out.setdefault(one[0]["do"], []).append(one[0])
    return out


# --- a turn ---

def gather(conn, owner: str, looks: list[Look], *, provider=None) -> tuple[dict, list[Lists]]:
    """DATA of the second look: what is chosen now is not in it."""
    data, lists = requests.gather(conn, owner, [look.reading for look in looks], provider=provider)
    for note, look in zip(data["notes"], looks):
        for told in ("tags", "folder", "kind", "crystal", "new"):
            note.pop(told, None)
        note["people"].reverse()
        note["records"].reverse()
        note |= {k: v for k, v in _more(conn, look).items() if v}
    data["records"].reverse()
    data["people"].reverse()
    people = who.people(conn)
    lists = [replace(some, pick=_picker(conn, look, people)) for some, look in zip(lists, looks)]
    known = {short: named.id for some in lists for short, named in some.people.items()}
    seen = {look.reading.record for look in looks}
    for person in data["people"]:
        found = lookup.list_records(conn, about=f"atm:{known[person['id']]}", statuses=list(who.LIVE),
                                    limit=ABOUT + len(seen))["items"]
        ids = [i for item in found if (i := requests_write._id(item["ref"])) not in seen][:ABOUT]
        if about := [names[0] for _id, names, _kind, _line in requests._records(conn, ids)]:
            person["about"] = about
    return data, lists


def _picker(conn, look: Look, people: list[who.Person]):
    """Now the choice of the model counts, but only among the people the name fits; unsure, or none where several fit —
    a question, the one that is bound first. Whom the person put here stays: another choice is only asked about."""
    record, note = look.reading.record, look.reading.note
    decide = who.decider(conn, record, note.crystal, people)
    mine = {requests_write._id(act.get("to")) for act in look.his.get("person", [])}

    def pick(name: str, to: uuid.UUID | None, sure: bool, asked: bool) -> who.Decision:
        rule = decide(name, True, asked)
        never = who.never_here(conn, record)
        fit = [p for p in who.fitting(name, note.crystal, people) if p not in never]
        theirs = next((p.id for p in people if p.id in note.about - mine and who.fits(name, p.names)), None)
        if theirs is not None:
            if sure and to in fit and to != theirs:
                return who.Decision("ask", kind="which", options=(theirs, to))
            return who.Decision("bind", theirs)
        if rule.do != "bind":
            return rule
        if sure and (to in {rule.person, *fit} or to is None and rule.sure):
            return who.Decision("bind", to or rule.person)
        return who.Decision("ask", kind="which", options=(rule.person, *(p for p in fit if p != rule.person))[:3])
    return pick


def _more(conn, look: Look) -> dict:
    record, text = look.reading.record, look.reading.note.text
    former = next((t for rev, payload in conn.execute(
        "SELECT id, payload FROM atom_revision WHERE atom_id = %s AND n < %s AND review_state IN ('none', 'accepted') "
        "ORDER BY n DESC LIMIT 5", (record, look.reading.read)).fetchall()
        if (t := _body(conn, rev, payload).get(look.reading.slot)) and t != text), "")
    linked = [row[0] for row in conn.execute(
        "SELECT CASE WHEN l.src_atom = %(id)s THEN l.dst_atom ELSE l.src_atom END FROM link l "
        "JOIN changeset c ON c.id = l.changeset_id WHERE l.retired_at IS NULL "
        "AND (l.src_atom = %(id)s OR l.dst_atom = %(id)s) "
        # his own links are what he is asked to find again
        f"AND NOT {authorship.requested_sql('c')} ORDER BY l.created_at DESC LIMIT {OTHERS}", {"id": record})]
    return {"former": former[:FORMER], "around": _told(conn, _around(conn, record)), "linked": _told(conn, linked)}


def _told(conn, ids) -> list[dict]:
    return [{"title": names[0], "line": line} for _id, names, _kind, line in requests._records(conn, ids)]


def _around(conn, record) -> list[uuid.UUID]:
    """The notes the person wrote just before and just after this one."""
    out = []
    for side, order in (("<", "DESC"), (">", "ASC")):
        out += [row[0] for row in conn.execute(
            "SELECT a.id FROM atom_revision r JOIN written_here w ON w.changeset = r.changeset_id AND w.how = 'author' "
            f"JOIN atom a ON a.id = r.atom_id WHERE r.n = 1 AND a.id <> %s AND r.recorded_at {side} "
            "(SELECT f.recorded_at FROM atom_revision f WHERE f.atom_id = %s AND f.n = 1) "
            f"AND {records.in_use_sql('a')} AND {visibility.sql('a')} ORDER BY r.recorded_at {order} LIMIT 1",
            (record, record))]
    return out


def turn(conn, owner: str, looks: list[Look], generate: Callable[[str, int], str], *, provider=None) -> int:
    """Look at these records again with one question to the model; for how many the look is over."""
    with requests.inside(conn, owner):
        data, lists = gather(conn, owner, looks, provider=provider)
    try:
        told = requests.answers(generate(PROMPT + json.dumps(data, ensure_ascii=False), len(looks)))
    except requests.BadAnswer:
        for look in looks:
            _missed(conn, look)
        raise
    done = 0
    for i, (look, known) in enumerate(zip(looks, lists), 1):
        with requests.inside(conn, owner):
            if i in told and _settle(conn, owner, look, told[i], known):
                done += 1
            else:
                _missed(conn, look)
    return done


def _missed(conn, look: Look) -> None:
    """The record was asked about and got no answer that can be taken. Twice is enough: then the person decides."""
    with conn.transaction():
        looks = conn.execute("UPDATE note_mark SET looks = least(looks + 1, %s) WHERE id = ANY(%s) "
                             "AND closed_at IS NULL RETURNING looks", (LOOKS, list(look.marks))).fetchall()
        if looks and max(n for n, in looks) >= LOOKS:
            for question, present in _open_doubts(look, set()):
                _ask(conn, look, question, present)
            _over(conn, look, "gone")


def _settle(conn, owner: str, look: Look, raw: list, lists: Lists) -> bool:
    try:
        now = tags._current(conn, look.reading.record)
        if now is None or now[1] != look.reading.head:
            return False
        found = check(look.reading.note, raw, lists)
        acts, off, asks = compare(look, found)
        with conn.transaction():
            changeset = None
            if acts or off:
                job = Job(look.reading.record, look.reading.head, look.reading.slot, tuple(acts), frozenset(off))
                package = requests_write.write(conn, [job], agent=authorship.KEEPER_AGENT, owner=owner)
                if job.record not in package.records:
                    return False
                changeset = package.changeset
            for question, present in asks:
                _ask(conn, look, question, present)
            if changeset is not None:
                requests_write.was_read(conn, look.reading.record, look.reading.read, changeset=changeset,
                                        left=found.left)
            _over(conn, look, "gone" if asks else "changed" if changeset else "same")
        return True
    except psycopg.OperationalError:
        raise
    except Exception as e:                        # noqa: BLE001 — one record does not stop the others
        requests.log.warning("a record was not looked at again: %s", type(e).__name__)
        return False


def compare(look: Look, found: Checked) \
        -> tuple[list[Act], set[uuid.UUID], list[tuple[Question, uuid.UUID | None]]]:
    """What the second look changes: acts to carry out, people and links of his that give way, questions with what is
    bound meanwhile."""
    note, his = look.reading.note, look.his
    made = [i for act in his.get("link", []) if (i := requests_write._id(act.get("to")))]
    people = {act["key"]: i for act in reversed(his.get("person", []))
              if (i := requests_write._id(act.get("to"))) in note.about}
    found_again = {act.to for act in found.do if act.do == "link"}
    stale = [i for i in dict.fromkeys(made) if i in note.linked and i not in found_again]
    acts, off, asks, keys = [], set(), [], set()
    for act in found.do:
        if act.do == "again":
            continue
        if act.do == "person":
            keys.add(who.key(act.name))
        if act.already:
            if act.cut and not look.as_was:
                acts.append(act)                  # it is so already: only the words of the request go
            continue
        if act.do == "person":
            mine = people.get(who.key(act.name))
            off |= {mine} if mine else set()
        elif act.do == "link":
            if act.to in made:
                continue                          # he had linked it and the person took it away
            off |= {stale.pop(0)} if stale else set()
        elif act.do == "tag":
            if any(old.get("name") == act.name for old in his.get("tag", [])):
                continue
        elif act.do in ONE and not _still(note, act.do, his.get(act.do, [])):
            continue                              # the person has set it since
        # whether it is sure was the question: now he has read all there is
        acts.append(replace(act, sure=True) if not look.as_was else replace(act, sure=True, cut=False, span=(0, 0)))
    for question in found.ask:
        if question.kind in marks.NAMES:
            keys.add(question.key)
            present = people.get(question.key) or next((o for o in question.options if o in note.about), None)
        else:
            present = stale.pop(0) if stale else None
        if present is not None:
            others = tuple(o for o in question.options if o != present)
            question = replace(question, options=(present, *others)[:3],
                               kind="link" if question.kind == "link" else "which")
        asks.append((question, present))
    return acts, off, asks + _open_doubts(look, keys)


def _open_doubts(look: Look, keys: set[str]) -> list[tuple[Question, uuid.UUID | None]]:
    """His doubts that the second look said nothing about: the person decides."""
    return [(Question("which", word, word, name, key, (present,)), present)
            for key, word, name, present in look.doubts
            if present is not None and present in look.reading.note.about and key not in keys]


def _still(note: Note, do: str, his: list[dict]) -> bool:
    """He never touched it, or it still stands as he left it."""
    if not his:
        return True
    stands = {"kind": note.kind, "folder": note.folder, "crystal": str(note.crystal), "title": note.title,
              "date": note.valid_from}[do]
    return stands == (his[0].get("name") if do in ("title", "date") else his[0].get("to"))


def _ask(conn, look: Look, question: Question, present) -> None:
    """A question about words that are gone already stands without them."""
    word = question.word if question.word in look.now else ""
    requests_write.mark(conn, look.reading.record, question.kind, by="catalyst", word=word, name=question.name,
                        key=question.key, options=question.options, present=present,
                        say=question.say if question.cut and not look.as_was else "")


def _over(conn, look: Look, answer: str) -> None:
    conn.execute("UPDATE note_mark SET closed_at = now(), answer = %s, looks = least(looks + 1, %s) "
                 "WHERE id = ANY(%s) AND closed_at IS NULL", (answer, LOOKS, list(look.marks)))
