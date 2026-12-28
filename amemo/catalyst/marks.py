"""The marks at a record (note_mark): a question Catalyst could not answer himself, and the wish to look again.

One press answers a question for every record of the crystal that asks the same (MOST). The answer is the person's own
package, so one press takes it back, and what it says about a name is kept (who.learn). A question whose words have
left the text, or whose answer the base knows by now, closes by itself (refresh). What the person changed in the people
of a record after him is learned when the change is read (corrected).

What the page shows of all this at a record is made here too: line and shown."""
from __future__ import annotations

import re
import uuid
from collections.abc import Iterable
from datetime import timedelta

from .. import api, authorship, duplicates, lang, records, tags, titles, verbatim, visibility
from ..ids import uuid7
from ..maintenance import access
from . import requests_check, requests_write, who
from .requests_check import Act
from .requests_write import Job, NewPerson

MOST = 50                                         # records that one answer reaches
NAMES = ("who", "which")
ASKS = (*NAMES, "link")
ANSWERS = {"who": ("bound", "new", "not_person"), "which": ("bound", "new", "not_person"), "link": ("bound", "nothing")}
SHOWN = timedelta(days=7)                         # a line at a record


# --- the person ---

def answer(conn, mark: uuid.UUID, said: str, *, agent: str, to: uuid.UUID | None = None, name: str = "") -> dict:
    """The answer of the person (ANSWERS) to one question and to all that ask the same. to — the chosen record of
    bound; name — of the new person, when it is not the one of the question. {changeset, records: how many, to: whom a
    new one turned out to be}: where nobody was shown and one person of this very name is there, no second card is made.
    Where somebody was shown, the new one is another person, and that is kept."""
    with conn.transaction():
        row = conn.execute("SELECT m.record, m.kind, m.key, m.word, m.name, a.crystal, m.closed_at, "
                           "array_remove(m.options || m.present, NULL) FROM note_mark m "
                           "JOIN atom a ON a.id = m.record WHERE m.id = %s", (mark,)).fetchone()
        if row is None or row[1] not in ASKS:
            raise api.Missing("no such question")
        record, kind, key, word, shown, crystal, closed, known = row
        if closed is not None:
            raise _closed()
        if said not in ANSWERS[kind] or (said == "bound") != (to is not None):
            raise api.BadRequest(f"answer: one of {', '.join(ANSWERS[kind])}; to goes with bound")
        if to is not None:
            _chosen(conn, to, person=kind != "link")
        new = None
        there = who.named(conn, name or shown, crystal, record) if said == "new" and not known else None
        if there is not None:
            said, to = "bound", there.id
        elif said == "new":
            new = _new_person(conn, crystal, name or shown, conn.execute(
                f"SELECT c.payload->'body' FROM atom a JOIN {records.present_sql('a.id')} c ON true WHERE a.id = %s",
                (record,)).fetchone()[0])
            to = new.id
        # a link without a name of its aim («свяжи с ней») means something else in every note
        alone = kind == "link" and shown == word
        same = conn.execute(
            "SELECT m.id, m.record, m.word, m.say, m.name, m.present FROM note_mark m JOIN atom a ON a.id = m.record "
            f"WHERE m.closed_at IS NULL AND m.kind = ANY(%s) AND m.key = %s AND a.crystal = %s "
            f"AND {records.in_use_sql('a')} AND (m.id = %s OR NOT %s) ORDER BY m.id <> %s, m.id LIMIT {MOST}",
            (list(NAMES if kind in NAMES else ("link",)), key, crystal, mark, alone, mark)).fetchall()
        jobs, asked = [], {}
        for id_, one, its_word, say, its_name, present in same:
            job = _job(conn, one, "link" if kind == "link" else "person", to, its_word, say, its_name, present)
            if job is not None and one not in asked:
                asked[one] = (id_, present)
                jobs.append(job)
        done = requests_write.write(conn, jobs, agent=agent, owner=agent, new=new, always=True)
        if done.refused.get(record):
            raise api.Conflict("this record cannot be chosen here", code="mark_unfit")
        taken = {one: asked[one] for one in done.records if one in asked and one not in done.refused}
        closed_now = {r[0] for r in conn.execute(
            "UPDATE note_mark SET closed_at = now(), answer = %s, answered = %s, answer_cs = %s "
            "WHERE id = ANY(%s) AND closed_at IS NULL RETURNING id",
            (said, to, done.changeset, [id_ for id_, _present in taken.values()])).fetchall()}
        if mark not in closed_now:
            raise _closed()                       # another window answered, or the text has changed meanwhile
        if kind in NAMES:
            _learn(conn, crystal, key, to, done.changeset,
                   [(one, present) for one, (_id, present) in taken.items() if present and present != to])
        _doubts_over(conn, list(taken), key)
        if new is not None:
            _others(conn, new, known, agent=agent)
    return {"changeset": str(done.changeset), "records": len(taken),
            **({"to": {"ref": f"atm:{there.id}", "label": there.label}} if there else {})}


def correct(conn, record: uuid.UUID, person: uuid.UUID, *, agent: str, to: uuid.UUID | None = None,
            name: str = "") -> dict:
    """The person says that Catalyst bound the wrong one here: to — another person, name — a new one, whose card is
    never taken for the wrong one again, neither — the word is not a person in this crystal."""
    with conn.transaction():
        row = conn.execute("SELECT crystal FROM atom WHERE id = %s", (record,)).fetchone()
        act = _bound(conn, record).get(person)
        if row is None or act is None:
            raise api.Missing("Catalyst did not name this person here")
        (key, word), crystal = act, row[0]
        now = _text(conn, record, (word,))
        if now is None:
            raise _closed()
        n, slot, _text_now, payload = now
        new = None
        if to is not None:
            _chosen(conn, to, person=True)
        elif name:
            new = _new_person(conn, crystal, name, payload.get("body"))
            to = new.id
        acts = (Act("person", word, (0, 0), False, to, word, already=to in _about(payload)),) if to else ()
        done = requests_write.write(conn, [Job(record, n, slot, acts, frozenset({person}) - {to})], agent=agent,
                                    owner=agent, new=new, always=True)
        if record not in done.records:
            raise _closed()
        _learn(conn, crystal, key, to, done.changeset, [(record, person)] if to != person else [])
        _doubts_over(conn, [record], key)
        if new is not None:
            _others(conn, new, [person], agent=agent)
    return {"changeset": str(done.changeset), "records": 1}


def again(conn, record: uuid.UUID) -> uuid.UUID:
    """«Перепроверить»: the next pass looks at this record once more. The same mark twice is one."""
    fits = conn.execute(f"SELECT a.kind <> 'document' AND {access.writable_sql('a')} FROM atom a WHERE a.id = %s "
                        f"AND {records.in_use_sql('a')}", (record,)).fetchone()
    if fits is None:
        raise api.Missing("no such record in use")
    if not fits[0]:
        raise api.Conflict("Catalyst does not write in this record", code="mark_refused")
    return requests_write.mark(conn, record, "again", by="person") or conn.execute(
        "SELECT id FROM note_mark WHERE record = %s AND kind = 'again' AND key = '' AND closed_at IS NULL",
        (record,)).fetchone()[0]


def drop(conn, record: uuid.UUID, mark: uuid.UUID) -> None:
    """The person does not need it any more. A mark that is closed already is no fault."""
    if conn.execute("UPDATE note_mark SET closed_at = coalesce(closed_at, now()), answer = coalesce(answer, 'gone') "
                    "WHERE id = %s AND record = %s AND kind = 'again' AND by = 'person' RETURNING id",
                    (mark, record)).fetchone() is None:
        raise api.Missing("no such mark at this record")


def _closed() -> api.Conflict:
    return api.Conflict("this question is closed or the record has changed", code="mark_closed")


def _chosen(conn, to: uuid.UUID, *, person: bool) -> None:
    row = conn.execute(f"SELECT kind FROM atom a WHERE id = %s AND {records.in_use_sql('a')}", (to,)).fetchone()
    if row is None:
        raise api.Missing("no such record in use")
    if person and row[0] not in who.person_kinds(conn):
        raise api.BadRequest("to: the record of a person is expected")


def _new_person(conn, crystal, name: str, body) -> NewPerson:
    name = " ".join(name.split())
    if not who.words(name) or len(name) > titles.TITLE_MAX:
        raise api.BadRequest("name: the name of a person is expected")
    kinds = who.person_kinds(conn)
    slot = next(iter(body), lang.LANGS[0]) if isinstance(body, dict) else lang.LANGS[0]
    return NewPerson(uuid7(), crystal, "person" if "person" in kinds else kinds[0], name, slot)


def _others(conn, new: NewPerson, known: Iterable[uuid.UUID], *, agent: str) -> None:
    """The person saw these and made another one: Catalyst joins no two of them (duplicates). Own records alone: the
    copy of a cloud crystal is never joined, and a mark would keep it here after that crystal is turned off. An option
    may be gone by now."""
    for one, in conn.execute(f"SELECT a.id FROM atom a WHERE a.id = ANY(%s::uuid[]) AND {access.own_sql('a')} "
                             "ORDER BY a.id", (list(known),)).fetchall():
        duplicates.mark_distinct(conn, one, new.id, agent=agent)


def _learn(conn, crystal, key: str, to, changeset, instead: list[tuple[uuid.UUID, uuid.UUID]]) -> None:
    """What the person said about a word: whom it means (None — nobody), and who was taken away for it, by record."""
    for record, person in instead:
        who.learn(conn, crystal, key, person, yes=False, changeset=changeset, record=record)
    for person in dict.fromkeys(person for _record, person in instead):
        who.learn(conn, crystal, key, person, yes=False, changeset=changeset)
    who.learn(conn, crystal, key, to, yes=True, changeset=changeset)


def _doubts_over(conn, found: list[uuid.UUID], key: str) -> None:
    conn.execute("UPDATE note_mark SET closed_at = now(), answer = 'changed' WHERE record = ANY(%s::uuid[]) "
                 "AND kind = 'again' AND by = 'catalyst' AND key = %s AND closed_at IS NULL", (found, key))


# --- the text as it stands ---

def _text(conn, record, said: Iterable[str]) -> tuple[int, str, str, dict] | None:
    """(revision, language, text in it, body) where these words stand; None — the record cannot be written now."""
    row = tags._current(conn, record)
    if row is None or row[4] or row[5]:
        return None
    payload = verbatim.overlay(conn, "atom", row[0], row[2])
    body = payload.get("body")
    texts = {s: t for s, t in body.items() if isinstance(t, str)} if isinstance(body, dict) else {}
    said = [w for w in said if w]
    slot = next((s for s, t in texts.items() if any(w in t for w in said)), next(iter(texts), lang.LANGS[0]))
    return row[1], slot, texts.get(slot, ""), payload


def _about(payload: dict) -> set[uuid.UUID]:
    return {i for ref in payload.get("about") or [] if (i := requests_write._id(ref))}


def _job(conn, record, do: str, to, word: str, say: str, name: str, present) -> Job | None:
    """The answer at one record. A request leaves the text once it is carried out, when it stands there once."""
    now = _text(conn, record, (say, word))
    if now is None:
        return None
    n, slot, text, payload = now
    if (say or word) not in text:
        return None
    if to is None:                                # nothing to carry out: the words stay
        return Job(record, n, slot, off=frozenset({present} if present else ()))
    places = [m.span() for m in re.finditer(re.escape(say), text)] if say else []
    cut = len(places) == 1
    there = requests_write.linked(conn, record) if do == "link" else _about(payload)
    act = Act(do, say or word, places[0] if cut else (0, 0), cut, to, name if do == "person" else "",
              already=to in there)
    return Job(record, n, slot, (act,), frozenset({present} if present and present != to else ()))


# --- what closes by itself, what is learned ---

def refresh(conn, owner: str) -> None:
    """Questions that ask nothing any more: their words are gone, or the person did by hand what they ask about. Inside
    the sight of Catalyst (requests.inside): where exactly one person of the name is there by now, he binds them."""
    rows = conn.execute(
        "SELECT m.id, m.record, m.kind, m.word, m.say, m.name, m.key, m.options, m.present, a.crystal, "
        f"{records.in_use_sql('a')} FROM note_mark m JOIN atom a ON a.id = m.record "
        f"WHERE m.closed_at IS NULL AND m.kind = ANY(%s) AND {visibility.sql('a')} ORDER BY m.id",
        (list(ASKS),)).fetchall()
    known = who.people(conn) if any(row[2] in NAMES for row in rows) else []
    for id_, record, kind, word, say, name, key, options, present, crystal, used in rows:
        now = _text(conn, record, (say, word)) if used else None
        if used and now is None:
            continue
        if not used or (say or word) not in now[2]:
            _close(conn, id_, "gone")
        elif present is not None:                 # a doubt after the second look waits for the person, who may have
            there = _about(now[3]) if kind in NAMES else requests_write.linked(conn, record)      # changed it by hand
            if present not in there:
                _close(conn, id_, "changed")
        elif kind in NAMES:
            found = who.decider(conn, record, crystal, known)(name, True, bool(say))
            if here := next((p for p in (*options, *found.options) if p in _about(now[3])), None):
                found = who.Decision("bind", here)          # the person has put one of them here by hand
            if found.do == "drop":
                _close(conn, id_, "not_person")
            elif found.do == "bind":
                _bind(conn, owner, id_, record, word, say, name, key, found)
            elif (found.kind, list(found.options)) != (kind, options):
                conn.execute("UPDATE note_mark m SET kind = %s, options = %s::uuid[] WHERE m.id = %s AND NOT EXISTS "
                             "(SELECT 1 FROM note_mark o WHERE o.record = m.record AND o.kind = %s AND o.key = m.key "
                             "AND o.id <> m.id AND o.closed_at IS NULL)",
                             (found.kind, list(found.options), id_, found.kind))
        elif requests_write.linked(conn, record).intersection(options):
            _close(conn, id_, "changed")


def _bind(conn, owner, mark, record, word, say, name, key, found: who.Decision) -> None:
    with conn.transaction():
        job = _job(conn, record, "person", found.person, word, say, name, None)
        done = job and requests_write.write(conn, [job], agent=authorship.KEEPER_AGENT, owner=owner)
        if not done or record not in done.records or done.refused:
            return
        conn.execute("UPDATE note_mark SET closed_at = now(), answer = 'bound', answered = %s, answer_cs = %s "
                     "WHERE id = %s", (found.person, done.changeset, mark))
        if done.changeset is None:
            return
        if not found.sure:
            requests_write.mark(conn, record, "again", by="catalyst", word=word, name=name, key=key,
                                present=found.person, changeset=done.changeset)
        conn.execute("UPDATE note_read SET changeset = %s, undone = false, at = now() WHERE record = %s",
                     (done.changeset, record))


def _close(conn, mark, answer_: str) -> None:
    conn.execute("UPDATE note_mark SET closed_at = now(), answer = %s WHERE id = %s", (answer_, mark))


def _bound(conn, record) -> dict[uuid.UUID, tuple[str, str]]:
    """The people that packages of requests put at this record: person → (key, word), the newest word."""
    rows = conn.execute(
        "SELECT act->>'to', act->>'key', act->>'name' FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "CROSS JOIN LATERAL jsonb_array_elements(c.check_report->'records') one "
        "CROSS JOIN LATERAL jsonb_array_elements(one->'acts') act "
        f"WHERE r.atom_id = %s AND {authorship.requested_sql('c')} AND one->>'ref' = %s AND act->>'do' = 'person' "
        "ORDER BY r.n", (record, f"atm:{record}")).fetchall()
    return {i: (key, name) for to, key, name in rows if key and (i := requests_write._id(to))}


def corrected(conn, record, before: int, n: int) -> None:
    """The person took somebody away whom Catalyst had put at this record, in a version after the one read last: never
    this one here again, one «no» for the word, and a «yes» for whoever came instead."""
    bound = _bound(conn, record)
    if not bound:
        return
    rows = conn.execute(
        "SELECT r.payload->'about', c.agent LIKE 'person:%%' AND NOT EXISTS (SELECT 1 FROM catalyst_credit b "
        f"WHERE b.revision = r.id AND b.restored_from IS NOT NULL) AND NOT {authorship.requested_sql('c')}, c.id, "
        "a.crystal FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id JOIN atom a ON a.id = r.atom_id "
        "WHERE r.atom_id = %s AND r.n BETWEEN %s AND %s AND r.review_state IN ('none', 'accepted') ORDER BY r.n",
        (record, before, n)).fetchall()
    for (old, *_), (new, by_hand, changeset, crystal) in zip(rows, rows[1:]):
        if not by_hand:
            continue
        was, now = _about({"about": old}), _about({"about": new})
        gone = [p for p in bound if p in was - now and p not in who.never_here(conn, record)]
        came = [row[0] for row in conn.execute("SELECT id FROM atom WHERE id = ANY(%s::uuid[]) AND kind = ANY(%s)",
                                               (list(now - was), who.person_kinds(conn)))] if gone else []
        for person in gone:
            key = bound[person][0]
            who.learn(conn, crystal, key, person, yes=False, changeset=changeset, record=record)
            who.learn(conn, crystal, key, person, yes=False, changeset=changeset)
            if len(gone) == len(came) == 1:
                who.learn(conn, crystal, key, came[0], yes=True, changeset=changeset)
            _doubts_over(conn, [record], key)


# --- the page ---

def shown(conn, record: uuid.UUID, payload: dict) -> list[dict]:
    """The open questions, in the order of their words in the text, then the wish to look again; for some days that a
    look found nothing to change. options are references."""
    body = payload.get("body")
    text = "\n".join(t for t in body.values() if isinstance(t, str)) if isinstance(body, dict) else ""
    asks, looks = [], []
    for id_, kind, word, say, name, options, open_ in conn.execute(
            "SELECT id, kind, word, say, name, options, closed_at IS NULL FROM note_mark WHERE record = %s "
            "AND (closed_at IS NULL AND (kind <> 'again' OR by = 'person') OR kind = 'again' AND by = 'person' "
            "AND answer = 'same' AND closed_at > now() - %s AND NOT EXISTS (SELECT 1 FROM atom_revision r "
            "WHERE r.atom_id = note_mark.record AND r.recorded_at > note_mark.closed_at)) ORDER BY id",
            (record, SHOWN)):
        if kind == "again":                       # one is enough: the wish that is open, else the newest look
            one = {"id": str(id_), "kind": kind, "state": "open" if open_ else "same"}
            looks = looks if looks and looks[0]["state"] == "open" else [one]
        elif (say or word) in text:
            asks.append((text.find(say or word), {"id": str(id_), "kind": kind, "state": "open", "word": word,
                                                  "name": name, "options": [f"atm:{o}" for o in options]}))
    return [one for _at, one in sorted(asks, key=lambda ask: ask[0])] + looks


def line(conn, record: uuid.UUID, payload: dict) -> dict | None:
    """What Catalyst did here and what he left, for SHOWN and while his version is the current one: {changeset, at,
    acts, left}. The names stand in for the page as references."""
    row = conn.execute(
        "SELECT t.at, t.left_there, CASE WHEN NOT t.undone AND c.agent = %s THEN c.id END, c.check_report->'records' "
        "FROM note_read t LEFT JOIN changeset c ON c.id = t.changeset WHERE t.record = %s AND t.at > now() - %s",
        (authorship.KEEPER_AGENT, record, SHOWN)).fetchone()
    if row is None:
        return None
    at, left, changeset, told = row
    body = payload.get("body")
    texts = [t for t in body.values() if isinstance(t, str)] if isinstance(body, dict) else []
    left = [one for one in left if any(one["say"] in t for t in texts)]
    acts = []
    if changeset is not None and _stands(conn, record, changeset, told):
        mine = next((one for one in told if one["ref"] == f"atm:{record}"), {"acts": []})
        doubts = {r[0] for r in conn.execute("SELECT key FROM note_mark WHERE record = %s AND kind = 'again' "
                                             "AND by = 'catalyst' AND closed_at IS NULL", (record,))}
        acts = [{**act, "sure": act.get("sure", True) or act.get("key") not in doubts} for act in mine["acts"]
                if act["do"] != "again"]
    if not acts and not left:
        return None
    return {"changeset": str(changeset) if acts else None, "at": at.isoformat(), "acts": acts, "left": left}


def did(conn, changesets: Iterable[uuid.UUID]) -> dict[tuple[uuid.UUID, str], list[str]]:
    """What his packages did, by package and record: each kind of act once, in the order of the line. The row of his
    version says it when the line at the record is gone."""
    out = {}
    for changeset, ref, acts in conn.execute(
            "SELECT c.id, one->>'ref', one->'acts' FROM changeset c "
            "CROSS JOIN LATERAL jsonb_array_elements(c.check_report->'records') one "
            f"WHERE c.report_format = '{authorship.REQUEST_REPORT}' AND c.agent = %s AND c.id = ANY(%s::uuid[])",
            (authorship.KEEPER_AGENT, list(changesets))):
        kinds = {act["do"] for act in acts}
        if found := [do for do in requests_check.ACTS if do in kinds and do != "again"]:
            out[changeset, ref] = found
    return out


def _stands(conn, record, changeset, told) -> bool:
    """Nothing was written over the package: its version is the current one, or it made none and the record still is
    what it was made for."""
    head = authorship.text_head(conn, record)
    if head is None:
        return False
    row = conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND changeset_id = %s",
                       (record, changeset)).fetchone()
    if row is not None:
        return row[0] == head[0]
    n = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (record,)).fetchone()[0]
    return any(one["ref"] == f"atm:{record}" and one["from"] == n for one in told or [])


def asking(conn, ids: list[uuid.UUID]) -> set[uuid.UUID]:
    """Those of the records with an open question whose words still stand in the text: a word in a row of a list."""
    if not ids:
        return set()
    # the body as JSON text: the words are looked for as they are written there
    words = "btrim(to_jsonb(coalesce(nullif(m.say, ''), m.word))::text, '\"')"
    return {row[0] for row in conn.execute(
        f"SELECT DISTINCT m.record FROM note_mark m JOIN {records.present_sql('m.record')} c ON true "
        f"WHERE m.record = ANY(%s::uuid[]) AND m.closed_at IS NULL AND m.kind <> 'again' "
        f"AND strpos(c.payload->>'body', {words}) > 0", (ids,))}
