"""Writes what the checks let through (amemo/catalyst/requests_check.py): links, tags, people, place, and the text
without the words of the requests. One package for one note, so one press takes all of it back.

The package is Catalyst's and says so; the text stays the person's (credits.keep_text): the note does not leave
«Мои». An answer of the person at a record goes the same way, as the person's own package for every record that asked
the same (amemo/catalyst/marks.py)."""
from __future__ import annotations

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

from psycopg.types.json import Jsonb

from .. import (authorship, carried, crystals, enrichment, folders, legacy_entities, link_review, objects, records,
                tags, titles, verbatim)
from ..ids import uuid7
from ..maintenance import access
from . import requests_text, who
from .requests_check import Act, Checked

REL = "see_also"
REASON = "requests"
REFUSED = (records.RecordError, crystals.CrystalError, folders.FolderError)


@dataclass(frozen=True)
class Job:
    record: uuid.UUID
    head: int                                     # the revision the acts were read from: on another nothing is written
    slot: str                                     # the language of the text they stand in
    acts: tuple[Act, ...] = ()
    off: frozenset[uuid.UUID] = frozenset()       # people and links of his that give way to others


@dataclass(frozen=True)
class NewPerson:
    id: uuid.UUID
    crystal: uuid.UUID
    kind: str
    name: str
    slot: str


@dataclass(frozen=True)
class Package:
    changeset: uuid.UUID | None                   # None — nothing had to change
    records: dict[uuid.UUID, int]                 # record → its current revision now; one that is not here changed
    refused: dict[uuid.UUID, list[Act]]           # acts the base did not take: their words stay


@dataclass
class _Plan:
    job: Job
    revision: uuid.UUID
    n: int
    payload: dict
    crystal: uuid.UUID
    kind: str
    folder: str | None
    old: dict                                     # the exact body of that revision
    body: dict = field(default_factory=dict)
    acts: list[Act] = field(default_factory=list)
    refused: list[Act] = field(default_factory=list)
    links: list = field(default_factory=list)
    unlinked: list[uuid.UUID] = field(default_factory=list)
    gone: list[requests_text.Span] = field(default_factory=list)
    was: dict = field(default_factory=dict)       # what the package takes away from the record itself

    @property
    def ref(self) -> str:
        return f"atm:{self.job.record}"

    @property
    def changes(self) -> bool:
        return self.body != self.old or bool(self.links or self.unlinked or self.was)

    def new(self, do: str) -> list[Act]:
        return [a for a in self.acts if a.do == do and not a.already]


def write(conn, jobs: Iterable[Job], *, agent: str, owner: str, new: NewPerson | None = None,
          always: bool = False) -> Package:
    """Carry out the acts of all jobs as one package. A record whose current revision is not the one that was read, or
    that may not be written, is left alone. new — a person the package makes first; owner — whose wish it is. always —
    a package even when nothing changes: an answer of the person is taken back by it."""
    records._require_autocommit(conn)
    jobs = sorted(jobs, key=lambda j: j.record)
    acts = [a for j in jobs for a in j.acts]
    with conn.transaction():
        records._ensure_agent(conn, agent)
        if any(a.do in ("folder", "crystal") for a in acts):
            folders._lock_folders(conn, exclusive=False)          # the order of folders.move and crystals.move
        for crystal in sorted({a.to for a in acts if a.do == "crystal"} | ({new.crystal} if new else set())):
            crystals.require_active(conn, crystal, lock="FOR SHARE")
        conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))
        last = records._lock_many(conn, [("atom", j.record) for j in jobs])
        plans = [p for j in jobs if (p := _plan(conn, j)) is not None]
        written = {p.job.record: p.n for p in plans}
        refused = {p.job.record: p.refused for p in plans if p.refused}
        doing = [p for p in plans if p.changes]
        if not doing and new is None and not always:
            return Package(None, written, refused)
        at = max(records._now(), last) if last else records._now()
        report = {"format": authorship.REQUEST_REPORT, "records": [_told(p) for p in doing]}
        changeset = records._new_changeset(conn, agent=agent, activity=None, reason=REASON, state="approved",
                                           check_report=report, at=at)
        if new is not None:
            _make(conn, new, changeset, agent, at)
        for p in doing:
            written[p.job.record] = _carry_out(conn, p, changeset, agent, owner, at)
    return Package(changeset, written, refused)


def _make(conn, new: NewPerson, changeset, agent, at) -> None:
    item = records.Item("atom", {"kind": new.kind, "label": {new.slot: new.name}}, status="verified")
    plan = records._Planned(item, new.id, f"atm:{new.id}", crystal=new.crystal)
    records._insert_record(conn, item, new.id, agent, at, new.crystal)
    records._prepare_body(conn, plan, {})
    records._write_revision(conn, plan, changeset, agent, REASON, at)


def _plan(conn, job: Job) -> _Plan | None:
    row = tags._current(conn, job.record)
    if row is None:
        return None
    revision, n, payload, crystal, pending, cloud = row
    if n != job.head or pending or cloud or not access.writable(conn, [job.record]):
        return None
    kind, folder, used = conn.execute(f"SELECT a.kind, a.folder, {records.in_use_sql('a')} FROM atom a WHERE a.id = %s",
                                      (job.record,)).fetchone()
    if not used:
        return None
    p = _Plan(job, revision, n, payload, crystal, kind, folder,
              legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", revision, payload)))
    for act in job.acts:
        try:
            _prepare(conn, p, act)
        except REFUSED:
            p.refused.append(act)
        else:
            p.acts.append(act)
    text = _text(p.old, job.slot)
    left, p.gone = requests_text.cut(text, [a.span for a in p.acts if a.cut])
    p.acts = [a for a in p.acts if not a.already or a.cut and _within(a.span, p.gone)]
    p.body = _body(p, text, left)
    _was(conn, p)
    return p


def _prepare(conn, p: _Plan, act: Act) -> None:
    """Whatever could refuse the act later, before anything is written."""
    if act.already:
        return
    if act.do == "link":
        p.links.append(records._plan_link(conn, {"rel": REL, "src": p.ref, "dst": f"atm:{act.to}"}, {}, p.ref,
                                          p.crystal))
    elif act.do == "crystal":
        crystals._refuse_versions(conn, [p.job.record], act.to)
        crystals.refuse_kinds(conn, [p.job.record], act.to, kind=_kind_to_be(p))
    elif act.do == "folder" and not folders.exists(conn, act.to):
        raise folders.FolderError("no such folder", code="not_found")


def _kind_to_be(p: _Plan) -> str:
    """A record gets its new kind before it moves (_carry_out)."""
    return next((a.to for a in p.job.acts if a.do == "kind" and not a.already), p.kind)


def _text(body: dict, slot: str) -> str:
    texts = body.get("body")
    value = texts.get(slot) if isinstance(texts, dict) else None
    return value if isinstance(value, str) else ""


def _within(span, places) -> bool:
    return any(a < span[1] and b > span[0] for a, b in places)


def _body(p: _Plan, text: str, left: str) -> dict:
    slot, body = p.job.slot, dict(p.old)
    if left != text:
        body["body"] = {**body["body"], slot: left}
    label = p.old.get("label") if isinstance(p.old.get("label"), dict) else {}
    lang = slot if slot in label else next(iter(label), slot)
    title = next((a.name for a in p.new("title")), None)
    if title is None and left != text and label.get(lang) == titles.title_of(text):
        title = titles.title_of(left)                             # it was made from the first words of the text
    if title and title != label.get(lang):
        body["label"] = {**label, lang: title}
        summary = p.old.get("summary_plain")
        if isinstance(summary, dict) and lang in summary and summary[lang] == label.get(lang):
            body["summary_plain"] = {**summary, lang: title}
    if names := [a.name for a in p.new("tag")]:
        body["tags"] = [*(p.old.get("tags") or []), *names]
    about = [r for r in p.old.get("about") or [] if _id(r) not in p.job.off]
    about += [ref for a in p.new("person") if (ref := f"atm:{a.to}") not in about]
    if about != (p.old.get("about") or []):
        body["about"] = about
        if not about:
            del body["about"]
    for act in p.new("kind"):
        body["kind"] = act.to
    for act in p.new("date"):
        body["valid_from"] = act.name
    return body


def _id(ref) -> uuid.UUID | None:
    try:
        return uuid.UUID(ref.split(":", 1)[1])
    except (AttributeError, IndexError, ValueError):
        return None


def _was(conn, p: _Plan) -> None:
    if p.new("kind"):
        pin = enrichment._pin(conn, p.job.record)
        p.was["pin"] = pin["kind"] if pin else None
    if p.new("folder"):
        p.was["folder"] = p.folder
    if p.new("crystal"):
        p.was["crystal"] = str(p.crystal)
    if p.job.off:
        rows = conn.execute(
            "SELECT l.id, CASE WHEN l.src_atom = %(record)s THEN l.dst_atom ELSE l.src_atom END FROM link l "
            "JOIN changeset c ON c.id = l.changeset_id WHERE l.rel = %(rel)s AND l.retired_at IS NULL "
            "AND ((l.src_atom = %(record)s AND l.dst_atom = ANY(%(off)s::uuid[])) "
            "  OR (l.dst_atom = %(record)s AND l.src_atom = ANY(%(off)s::uuid[]))) "
            f"AND {authorship.requested_sql('c')}",
            {"record": p.job.record, "rel": REL, "off": list(p.job.off)}).fetchall()
        p.unlinked = [link for link, _other in rows]
        if rows:
            p.was["links"] = [f"atm:{other}" for _link, other in rows]


def _told(p: _Plan) -> dict:
    """What the package says about one record: the line on the screen and the undo read only this."""
    return {"ref": p.ref, "from": p.n, "acts": [_act(a) for a in p.acts], "cut": [list(s) for s in p.gone],
            "was": p.was}


def _act(act: Act) -> dict:
    out: dict = {"do": act.do}
    if act.do in ("link", "person"):
        out["to"] = f"atm:{act.to}"
    elif act.to is not None:
        out["to"] = str(act.to)
    if act.name:
        out["name"] = act.name
    if act.do == "person":
        out |= {"key": who.key(act.name), "sure": act.sure}
    return out


def _carry_out(conn, p: _Plan, changeset, agent: str, owner: str, at) -> int:
    n = p.n
    if p.body != p.old:
        same = p.body.get("body") == p.old.get("body") and p.body.get("label") == p.old.get("label")
        n = carried.write(conn, p.job.record, p.revision, p.n, p.payload, p.body, p.crystal, changeset, agent, REASON,
                          at, same_words=same)[0].n
    for act in p.new("kind"):
        enrichment._event(conn, p.job.record, "set", p.kind, act.to, n, agent, at, changeset=changeset)
        enrichment._set_pin(conn, p.job.record, act.to, n, agent, None, at)
    for plan in p.links:
        # the wish is newer than an old «no» to this very link
        link_review.restore(conn, owner=owner, rel=REL, src=f"atm:{plan.src}", dst=f"atm:{plan.dst}")
        records._write_link(conn, plan, changeset, agent, at)
    if p.unlinked:
        conn.execute("UPDATE link SET retired_at = greatest(%s, created_at), retired_by = %s WHERE id = ANY(%s)",
                     (at, changeset, p.unlinked))
    for act in p.new("folder"):
        folders.move(conn, p.ref, act.to, agent=agent)
    for act in p.new("crystal"):
        crystals.move(conn, act.to, [p.ref], agent=agent)
    return n


def linked(conn, record: uuid.UUID) -> frozenset[uuid.UUID]:
    return frozenset(row[0] for row in conn.execute(
        "SELECT CASE WHEN src_atom = %(id)s THEN dst_atom ELSE src_atom END FROM link "
        "WHERE retired_at IS NULL AND (src_atom = %(id)s OR dst_atom = %(id)s)", {"id": record}))


# --- a note of a turn ---

def settle(conn, job: Job, *, read: int, found: Checked, owner: str) -> Package | None:
    """The package of one note, its questions, his doubts and the sign that it was read: together or not at all. None —
    the note is not what was read any more: it is read again. read — the newest revision of the person."""
    with conn.transaction():
        package = Package(None, {}, {})
        if job.acts:
            package = write(conn, [job], agent=authorship.KEEPER_AGENT, owner=owner)
            if job.record not in package.records:
                return None
        refused = package.refused.get(job.record, [])
        for question in found.ask:
            mark(conn, job.record, question.kind, by="catalyst", word=question.word, name=question.name,
                 key=question.key, options=question.options, say=question.say if question.cut else "")
        for act in (a for a in job.acts if a not in refused):
            if act.do == "again":
                mark(conn, job.record, "again", by="person", changeset=package.changeset)
            elif act.do == "person" and not act.sure and not act.already:
                mark(conn, job.record, "again", by="catalyst", word=act.name, name=act.name, key=who.key(act.name),
                     present=act.to, changeset=package.changeset)
        was_read(conn, job.record, read, changeset=package.changeset,
                 left=[*found.left, *({"say": a.say, "why": "unknown"} for a in refused)])
    return package


def was_read(conn, record: uuid.UUID, n: int, *, changeset=None, left: Sequence[dict] = ()) -> None:
    conn.execute("INSERT INTO note_read (record, n, changeset, left_there) VALUES (%s, %s, %s, %s) "
                 "ON CONFLICT (record) DO UPDATE SET n = greatest(note_read.n, excluded.n), at = now(), "
                 "changeset = excluded.changeset, undone = false, left_there = excluded.left_there",
                 (record, n, changeset, Jsonb(list(left))))


def mark(conn, record: uuid.UUID, kind: str, *, by: str, word: str = "", name: str = "", key: str = "",
         options: Sequence[uuid.UUID] = (), present=None, say: str = "", changeset=None) -> uuid.UUID | None:
    """An open mark at a record; None — the same one is there already."""
    row = conn.execute("INSERT INTO note_mark (id, record, kind, word, name, key, options, present, say, changeset, "
                       "by) VALUES (%s, %s, %s, %s, %s, %s, %s::uuid[], %s, %s, %s, %s) "
                       "ON CONFLICT (record, kind, key) WHERE closed_at IS NULL DO NOTHING RETURNING id",
                       (uuid7(), record, kind, word, name, key, list(options), present, say, changeset, by)).fetchone()
    return row[0] if row else None


# --- taking it back ---

def revert(conn, changeset: uuid.UUID, *, agent: str, reason: str | None = None) -> dict:
    """records.revert of a package of requests and what it does not know: the pin of the kind, folder, crystal, the
    marks and the names learned with it. A record the person has changed since stays whole and is named in skipped. The
    words that came back are old words: nobody obeys them again."""
    records._require_autocommit(conn)
    with conn.transaction():
        row = conn.execute("SELECT check_report->'records' FROM changeset WHERE id = %s", (changeset,)).fetchone()
        told = [one for one in (row and row[0]) or [] if _id(one["ref"])]
        records._ensure_agent(conn, agent)
        if any("folder" in one["was"] or "crystal" in one["was"] for one in told):
            folders._lock_folders(conn, exclusive=False)
        # before the records, as crystals.move and merge do
        conn.execute("SELECT 1 FROM crystal WHERE id = ANY(%s::uuid[]) ORDER BY id FOR SHARE",
                     ([one["was"]["crystal"] for one in told if "crystal" in one["was"]],))
        records._lock_many(conn, [("atom", i) for i in sorted(_id(one["ref"]) for one in told)])
        out = records.revert(conn, changeset, agent=agent, reason=reason)
        kept = {one["ref"] for one in out["skipped"] if one["why"] == "changed_later"}
        for one in told:
            if one["ref"] not in kept and _put_back(conn, one, out, agent=agent) and one["ref"] not in out["restored"]:
                out["restored"].append(one["ref"])
        _forget(conn, changeset, [_id(ref) for ref in kept], back=[_id(ref) for ref in out["restored"]])
    return out


def _put_back(conn, one: dict, out: dict, *, agent: str) -> bool:
    """Pin, links, folder and crystal of one record, each only while it still is as the package left it."""
    ref, record, was = one["ref"], _id(one["ref"]), one["was"]
    to = {act["do"]: act.get("to") for act in one["acts"]}
    changeset, at, done = uuid.UUID(out["changeset_id"]), records._now(), False
    n, kind, folder, crystal = conn.execute(
        "SELECT (SELECT max(r.n) FROM atom_revision r WHERE r.atom_id = a.id), a.kind, a.folder, a.crystal "
        "FROM atom a WHERE a.id = %s", (record,)).fetchone()
    pin = enrichment._pin(conn, record)
    if "pin" in was and pin and pin["kind"] == to.get("kind"):
        if was["pin"]:
            enrichment._set_pin(conn, record, was["pin"], n, agent, None, at)
        else:
            conn.execute("DELETE FROM kind_pin WHERE atom_id = %s", (record,))
            enrichment._event(conn, record, "unpin", pin["kind"], kind, n, agent, at, changeset=changeset)
        done = True
    for other in was.get("links", ()):
        try:
            plan = records._plan_link(conn, {"rel": REL, "src": ref, "dst": other}, {}, ref, crystal)
        except records.RecordError:
            continue                                              # the other record is gone: nothing to link to
        records._write_link(conn, plan, changeset, agent, at)
        done = True
    if "folder" in was and folder == to.get("folder"):
        folders.move(conn, ref, was["folder"], agent=agent)
        done = True
    if "crystal" in was and str(crystal) == to.get("crystal"):
        try:
            crystals.move(conn, was["crystal"], [ref], agent=agent)
            done = True
        except crystals.CrystalError:                             # merged away meanwhile, or a version came there
            out["skipped"].append({"ref": ref, "why": "changed_later"})
    return done


def _forget(conn, changeset: uuid.UUID, kept: list, *, back: list) -> None:
    conn.execute("UPDATE note_read SET undone = true WHERE changeset = %s AND record <> ALL(%s::uuid[])",
                 (changeset, kept))
    # the revision that brought the words back is the person's, and it is read already
    conn.execute("UPDATE note_read t SET n = greatest(t.n, (SELECT max(r.n) FROM atom_revision r "
                 "WHERE r.atom_id = t.record)) WHERE t.record = ANY(%s::uuid[])", (back,))
    conn.execute("UPDATE note_mark SET closed_at = now(), answer = 'gone' WHERE changeset = %s AND closed_at IS NULL "
                 "AND record <> ALL(%s::uuid[])", (changeset, kept))
    conn.execute("UPDATE note_mark m SET closed_at = NULL, answer = NULL, answered = NULL, answer_cs = NULL "
                 "WHERE m.answer_cs = %s AND m.record <> ALL(%s::uuid[]) AND NOT EXISTS (SELECT 1 FROM note_mark o "
                 "WHERE o.record = m.record AND o.kind = m.kind AND o.key = m.key AND o.closed_at IS NULL)",
                 (changeset, kept))
    conn.execute("DELETE FROM name_word WHERE changeset = %s", (changeset,))
