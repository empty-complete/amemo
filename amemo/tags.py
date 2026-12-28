"""Tags across records: the name rule, rewriting one tag in a record, and renaming or merging a tag in every record
of the personal crystals (spec 2026-12-21-amemo-tag-management-design).

A tag is the exact NFC string in payload.tags of a record's current revision; there is no tag table. Two spellings
are two tags. A #tag in a text is the same tag when it differs only in case and Unicode form (fold()); a new name
that the pool already has in another case is a merge into the pool's spelling (drafts.known). A new name must be what
the editor reads as #tag (letters, digits, _ and -, at least one letter, at most NAME_MAX characters); an existing tag
may break that rule (tags imported from Obsidian hold / and spaces) and still be a merge target. The tags are the pool
Settings lists (api.tag_counts, all=true): tags of live records.

rewrite() changes one record body: the tag in tags, #tag in the texts (outside code, [[…]], Markdown links and
addresses) and a title built mechanically from the text. It never touches codes, aliases or anything else.

rename() rewrites the current revision of every record of a personal crystal that carries the tag, one rename per
base at a time (TAGS_LOCK), in batches of BATCH records: each batch is one transaction and one changeset of the
person marked authorship.tag_report. A record is written like a record merge (records._prepare_body and
records._write_revision), not through check.submit: its status, its open review items (moved to the new revision with
their time), its source verdicts, its vector and the text credit of its writer (catalyst.credits.keep_text) stay.
Each record is written in its own savepoint; a record that cannot be written is skipped and counted. Records with a
revision waiting for a decision (pending) and records of a connected team crystal (team) are not changed.

tidy() writes the same way (_relabel) one record whose layout a person asked to tidy (amemo/textform.py): the words
stay, so everything that rests on them stays too. Its changeset is marked authorship.form_report. lay_out() is the same
for a text that Catalyst cut into parts (maintenance.tidy), put_layout() for the former layout that comes back."""
from __future__ import annotations

import collections
import copy
import re
import unicodedata
import uuid

import psycopg
from psycopg.types.json import Jsonb

from . import (authorship, enrichment, legacy_entities, link_review, objects, records, review, textform, titles,
               verbatim)
from .catalyst import credits
from .migrate import obsidian

NAME_MAX = 80
BATCH = 200
TAGS_LOCK = 0x616D656D00000008     # pg_advisory_lock key of a tag rename: «amemo» + 8 (1–7 are taken)
TEXTS = ("body", "summary_plain", "description")
_NAME = re.compile(r"(?=[\d_-]*[^\W\d_])[\w-]+")        # as web/src/features/write/tokens.ts and drafts._TAG
_SEGMENT = re.compile(r"[\w/-]")


class TagError(ValueError):
    """code: not_found, exists (target — {tag, count, change, stay}: the tag that already has the name, its records,
    and how many records the merge rewrites and leaves), unwritable (the existing target cannot stand after #) or
    invalid; of tidy(): team, moved or pending."""

    def __init__(self, message: str, *, code: str, target: dict | None = None):
        super().__init__(message)
        self.code = code
        self.target = target


def clean(name) -> str:
    """A typed name: # at the start and spaces at the edges removed, NFC."""
    if not isinstance(name, str):
        raise TagError("a tag name must be a string", code="invalid")
    return unicodedata.normalize("NFC", name.strip().lstrip("#").strip())


def fold(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def valid(name: str) -> bool:
    return len(name) <= NAME_MAX and _NAME.fullmatch(name) is not None


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def _hashtags(text: str):
    """(start, end) of every #segment in text outside code, links and addresses: # at the start or after a space,
    then letters, digits, _, -, / and the combining marks after them (text typed in NFD stays whole)."""
    hidden = obsidian.blanked(text)
    i = 0
    while True:
        i = hidden.find("#", i)
        if i < 0:
            return
        if i == 0 or text[i - 1].isspace():
            j = i + 1
            while j < len(text) and hidden[j] == text[j] and (
                    _SEGMENT.match(text[j]) or (j > i + 1 and unicodedata.combining(text[j]))):
                j += 1
            if j > i + 1:
                yield i + 1, j
            i = j
        else:
            i += 1


def _rewrite_text(text: str, source: str, target: str, own: set[str]) -> str:
    wanted = fold(source)
    places = []
    for start, end in _hashtags(text):
        segment = text[start:end]
        if fold(segment) == wanted:
            places.append((start, end))
        elif "/" in segment:
            head = segment.split("/", 1)[0]
            if fold(head) == wanted and fold(segment) not in own:
                places.append((start, start + len(head)))
    for start, end in reversed(places):
        text = text[:start] + target + text[end:]
    return text


def _map_text(value, change):
    if isinstance(value, str):
        return change(value)
    if isinstance(value, dict):
        return {lang: change(v) if isinstance(v, str) else v for lang, v in value.items()}
    return value


def rewrite(payload: dict, source: str, target: str) -> dict:
    """The record body with the tag source renamed to target (see the module text); the input is not changed."""
    out = copy.deepcopy(payload)
    source = _nfc(source)
    before = payload.get("tags")
    if isinstance(before, list):
        tags = []
        for t in before:
            value = target if isinstance(t, str) and _nfc(t) == source else t
            if value == target and target in tags:
                continue
            tags.append(value)
        out["tags"] = tags
    own = {fold(t) for t in before or [] if isinstance(t, str)}

    def change(text):
        return _rewrite_text(text, source, target, own)

    old_label = payload.get("label") if isinstance(payload.get("label"), dict) else {}
    new_label = dict(old_label)
    old_body, new_body = payload.get("body"), None
    for field in TEXTS:
        if field in out:
            out[field] = _map_text(out[field], change)
    new_body = out.get("body")
    if isinstance(old_body, dict) and isinstance(new_body, dict):
        for lang, text in old_body.items():
            if isinstance(text, str) and isinstance(old_label.get(lang), str) \
                    and old_label[lang] == titles.title_of(text) and new_body.get(lang) != text:
                new_label[lang] = titles.title_of(new_body[lang])
    if new_label != old_label:
        out["label"] = new_label
        summary = payload.get("summary_plain")
        if isinstance(summary, dict):
            out["summary_plain"] = {
                lang: new_label[lang] if lang in new_label and v == old_label.get(lang) else out["summary_plain"][lang]
                for lang, v in summary.items()}
    return out


# --- rename across records ---

def _counts(conn) -> dict[str, int]:
    """The tag pool as Settings lists it (api.tag_counts, all=true): every tag of a live record and how many records
    carry it."""
    from . import api            # api imports this module
    return {t["tag"]: t["count"] for t in api.tag_counts(conn, all=True)}


def _decide(conn, source: str, to, merge: bool) -> tuple[str, bool]:
    """(target, merged) for renaming source to the typed name to; TagError not_found, invalid, unwritable or exists. The target
    is the spelling the pool has for to among the other tags (drafts.known, as the editor spells a typed tag): the
    same tag, else the most used one that differs only in case."""
    from . import drafts         # drafts imports api, which imports this module
    to = clean(to)
    if not to:
        raise TagError("the new tag name is empty", code="invalid")
    counts = _counts(conn)
    if source not in counts:
        raise TagError(f"no record carries the tag #{source}", code="not_found")
    if to == source:
        return source, False
    target = drafts.known(sorted((t for t in counts if t != source), key=lambda t: (-counts[t], t)), to)
    if target is None:
        if not valid(to):
            raise TagError(f"#{to}: letters, digits, _ and - only, with at least one letter, at most {NAME_MAX} "
                           "characters", code="invalid")
        return to, False
    if not writable(target):
        # the text would get «#two words», which every reader takes as #two: the target is renamed first
        raise TagError(f"#{target} cannot be written as a hashtag: rename it first, then merge into it",
                       code="unwritable", target={"tag": target, "count": counts[target]})
    if not merge or to != target:
        change, stay = _plan(conn, source)
        raise TagError(f"the tag #{target} already exists: confirm the merge into it", code="exists",
                       target={"tag": target, "count": counts[target], "change": change, "stay": stay})
    return target, True


def writable(name: str) -> bool:
    """The name stands whole after # in a text (_hashtags): letters, digits, _, - and /."""
    return bool(name) and all(_SEGMENT.match(c) or (i and unicodedata.combining(c)) for i, c in enumerate(name))


def _plan(conn, source: str) -> tuple[int, int]:
    """(records a rename of source will rewrite, records that keep it): the selection of _batch, less the records
    with a revision waiting for a decision (_one), and the records of the connected team crystals (_team_counts)."""
    change, pending = conn.execute(
        "SELECT count(*) FILTER (WHERE NOT p), count(*) FILTER (WHERE p) FROM ("
        "  SELECT EXISTS (SELECT 1 FROM atom_revision q WHERE q.atom_id = c.atom_id AND q.review_state = 'pending' "
        "                 AND q.n >= c.n) AS p "
        "  FROM atom_current c JOIN atom a ON a.id = c.atom_id WHERE c.payload->'tags' @> %s "
        "  AND NOT EXISTS (SELECT 1 FROM remote t WHERE t.crystal = a.crystal)) x", (Jsonb([source]),)).fetchone()
    return change, pending + sum(n for *_, n in _team_counts(conn, source))


def rename(conn: psycopg.Connection, source, to, *, agent: str, merge: bool = False) -> dict:
    """Rename the tag source to to in the current revision of every record of a personal crystal, or merge it into
    the tag that already has that name (see the module text). Answer: from, to, merged, changed, links_retired,
    skipped [{why, count, crystal?}]."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise PermissionError("only a person renames a tag")
    if not isinstance(source, str) or not source:
        raise TagError("the tag to rename is required", code="invalid")
    source = _nfc(source)
    records._require_autocommit(conn)
    records._ensure_agent(conn, agent)
    conn.execute("SELECT pg_advisory_lock(%s)", (TAGS_LOCK,))
    try:
        target, merged = _decide(conn, source, to, merge)
        out = {"from": source, "to": target, "merged": merged, "changed": 0, "links_retired": 0}
        skipped: collections.Counter = collections.Counter()
        if target != source:
            last = uuid.UUID(int=0)
            while True:
                seen = _batch(conn, source, target, merged, last, agent, out, skipped)
                if not seen:
                    break
                last = seen[-1]
        out["skipped"] = [{"why": why, "count": n} for why, n in sorted(skipped.items())] + \
                         [{"why": "team", "count": n, "crystal": name, "crystal_id": str(cid)}
                          for cid, name, n in _team_counts(conn, source)]
        return out
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (TAGS_LOCK,))


def _batch(conn, source, target, merged, after, agent, out, skipped) -> list[uuid.UUID]:
    """One transaction: up to BATCH records of personal crystals that carry source, after the record after; the ids
    seen, in order (empty — nothing left)."""
    with conn.transaction():
        ids = [r[0] for r in conn.execute(
            "SELECT r.atom_id FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
            "WHERE r.payload->'tags' @> %(tag)s "
            "  AND r.id = (SELECT c.id FROM atom_current c WHERE c.atom_id = r.atom_id) "
            "  AND NOT EXISTS (SELECT 1 FROM remote t WHERE t.crystal = a.crystal) "
            "  AND r.atom_id > %(after)s ORDER BY r.atom_id LIMIT %(limit)s",
            {"tag": Jsonb([source]), "after": after, "limit": BATCH})]
        if not ids:
            return []
        # a source_changed question cannot stay on the previous revision (as check._write)
        conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))
        last = records._lock_many(conn, [("atom", i) for i in ids])
        at = max(records._now(), last) if last else records._now()
        reason = f"tag {'merge' if merged else 'rename'}: #{source} → #{target}"
        made: list = []          # the changeset of this batch, made before the first record actually written

        def changeset():
            if not made:
                made.append(records._new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved",
                                                   check_report=authorship.tag_report(source, target), at=at))
            return made[0]

        for atom_id in ids:
            had = len(made)
            try:
                with conn.transaction():
                    why = _one(conn, atom_id, source, target, changeset, agent, reason, at, out)
            except _Unchanged:
                del made[had:]                  # rolled back with the savepoint
                why = ""
            except psycopg.ProgrammingError:
                raise                           # a broken statement is an error of the program, not of the record
            except (records.RecordError, psycopg.Error):
                del made[had:]
                why = "invalid"
            if why in ("pending", "invalid"):
                skipped[why] += 1
        return ids


class _Unchanged(Exception):
    """The rewritten body equals a revision the record already has: nothing is written."""


def _current(conn, atom_id) -> tuple | None:
    """(revision id, number, body, crystal, a version waits for a decision, the crystal is a connected cloud one)."""
    return conn.execute(
        "SELECT c.id, c.n, c.payload, a.crystal, "
        "  EXISTS (SELECT 1 FROM atom_revision p WHERE p.atom_id = c.atom_id AND p.review_state = 'pending' "
        "          AND p.n >= c.n), "
        "  EXISTS (SELECT 1 FROM remote t WHERE t.crystal = a.crystal) "
        "FROM atom_current c JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = %s", (atom_id,)).fetchone()


def _one(conn, atom_id, source, target, changeset, agent, reason, at, out) -> str | None:
    """Rewrite one locked record; None — written, otherwise why it was not (pending, or "" — nothing to do)."""
    row = _current(conn, atom_id)
    if row is None:
        return ""
    old_id, old_n, payload, crystal, pending, team = row
    if team or source not in [_nfc(t) for t in payload.get("tags") or [] if isinstance(t, str)]:
        return ""
    if pending:
        return "pending"
    body = rewrite(legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", old_id, payload)), source, target)
    _, hidden = _relabel(conn, atom_id, old_id, old_n, payload, body, crystal, changeset, agent, reason, at)
    out["links_retired"] += hidden
    out["changed"] += 1
    return None


def tidy(conn: psycopg.Connection, atom_id: uuid.UUID, n: int, *, agent: str) -> tuple[int, bool]:
    """Tidy the layout of the text of one record (textform.tidied), as the person who saw its revision n asked:
    (number of the current revision, written). Nothing is written when there is nothing to tidy; TagError team — the
    record belongs to a connected cloud crystal, moved — another revision came meanwhile, pending — one waits for a
    decision."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise PermissionError("only a person tidies a text")
    records._require_autocommit(conn)
    records._ensure_agent(conn, agent)
    ref = f"atm:{atom_id}"
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))        # as _batch
        last = records._lock_many(conn, [("atom", atom_id)])
        row = _current(conn, atom_id)
        if row is None:
            raise records.RecordNotFound(f"{ref}: no such record")
        old_id, old_n, payload, crystal, pending, team = row
        if team:
            raise TagError(f"{ref}: a record of a cloud crystal is changed on its server", code="team")
        body, paths = textform.tidied(legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", old_id, payload)))
        if not paths:
            return old_n, False
        if old_n != n:
            raise TagError(f"{ref}: revision {old_n} came after revision {n}", code="moved")
        if pending:
            raise TagError(f"{ref}: a version waits for a decision", code="pending")
        at = max(records._now(), last) if last else records._now()
        reason = "layout tidied"

        def changeset():
            return records._new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved",
                                          check_report=authorship.form_report(), at=at)

        new_n, _ = _relabel(conn, atom_id, old_id, old_n, payload, body, crystal, changeset, agent, reason, at)
        return new_n, True


def lay_out(conn: psycopg.Connection, atom_id: uuid.UUID, change, *, agent: str,
            reason: str) -> tuple[uuid.UUID, bool] | None:
    """The same words of one record in another layout, in the caller's transaction. change — a function of the id of the
    current revision and its exact body: (the new body, must the person be asked) or None, the record is not what it
    was. The answer — (id of the new revision, it waits for the person); None — nothing is written, also over a version
    that waits for a decision and in a connected cloud crystal."""
    records._ensure_agent(conn, agent)
    conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))            # as _batch
    last = records._lock_many(conn, [("atom", atom_id)])
    row = _current(conn, atom_id)
    if row is None or row[4] or row[5]:
        return None
    old_id, old_n, payload, *_ = row
    found = change(old_id, legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", old_id, payload)))
    if found is None:
        return None
    body, asks = found
    at = max(records._now(), last) if last else records._now()
    if asks:                            # what rests on the words follows when the person agrees (records.decide)
        made = records.commit(conn, [records.Item("atom", body, atom_id, review_state="pending")], agent=agent,
                              reason=reason, check_report=authorship.form_report())
        rev = made.revisions[0]
        if not rev.created:
            return None
        credits.keep_text(conn, rev, old_n)
        old = conn.execute("SELECT content_hash FROM atom_revision WHERE id = %s", (old_id,)).fetchone()[0]
        review.insert_item(conn, "atom", atom_id, rev.revision_id, "edit", changeset_id=made.changeset_id,
                           details={"tidied": old}, agent=agent, at=at)
        return rev.revision_id, True
    written = put_layout(conn, atom_id, body, agent=agent, reason=reason, at=at)
    return None if written is None else (written, False)


def put_layout(conn, atom_id, body: dict, *, agent: str, reason: str, at) -> uuid.UUID | None:
    """Write body, the words of the current revision of a locked record in another layout, as its new revision, also
    over a version that waits for a decision: needs.undo asks about that one anew. The id of the new revision; None —
    the record has this body already."""
    row = _current(conn, atom_id)
    if row is None:
        return None
    old_id, old_n, payload, crystal, *_ = row

    def changeset():
        return records._new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved",
                                      check_report=authorship.form_report(), at=at)

    try:
        with conn.transaction():                    # an unchanged record leaves no changeset
            _relabel(conn, atom_id, old_id, old_n, payload, body, crystal, changeset, agent, reason, at)
    except _Unchanged:
        return None
    return conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()[0]


def _relabel(conn, atom_id, old_id, old_n, payload, body, crystal, changeset, agent, reason, at) -> tuple[int, int]:
    """Write body as a new revision of a locked record whose words did not change: what rests on them stays (see the
    module text). changeset — a function that makes the changeset or gives the one made. Returns the number of the
    new revision and how many links of Catalyst left; _Unchanged — the record already has this body."""
    plan = records._Planned(records.Item("atom", body, atom_id), atom_id, f"atm:{atom_id}", new=False,
                            crystal=crystal)
    records._prepare_body(conn, plan, {})
    rev = records._write_revision(conn, plan, changeset(), agent, reason, at, links=False)
    if not rev.created:
        raise _Unchanged
    credits.keep_text(conn, rev, old_n)
    follow(conn, atom_id, (old_id, old_n, payload), rev.revision_id, at)
    return rev.n, link_review.reconcile(conn, atoms=[atom_id])["hidden"]


def follow(conn, atom_id, old: tuple, new_id, at) -> None:
    """What rests on the words of a locked record goes from its text before, old — (id, number, body), to the current
    revision new_id with the same words: source verdicts, the vector, open questions, pins, proposals and links."""
    old_id, old_n, payload = old
    new_n, written = conn.execute("SELECT n, payload FROM atom_revision WHERE id = %s", (new_id,)).fetchone()
    old_texts = [link_review.revision_text(p) for p in verbatim.payloads(conn, "atom", old_id, payload)]
    conn.execute("UPDATE source n SET verdict = o.verdict, page = o.page, anchor = o.anchor, checked_at = o.checked_at "
                 "FROM source o WHERE n.atom_revision_id = %(new)s AND o.atom_revision_id = %(old)s "
                 "AND o.position = n.position AND o.verdict IS NOT NULL", {"new": new_id, "old": old_id})
    conn.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
                 "SELECT target, %(new)s, model_id, dims, text_hash, vec, %(at)s FROM embedding "
                 "WHERE target = 'atom' AND revision_id = %(old)s ON CONFLICT DO NOTHING",
                 {"new": new_id, "old": old_id, "at": at})
    for item_id, reason_, details, changeset_id, created_by, created_at in conn.execute(
            "SELECT id, reason, details, changeset_id, created_by, created_at FROM review_item "
            "WHERE atom_revision_id = %s AND state IN ('queued', 'claimed') ORDER BY created_at, id",
            (old_id,)).fetchall():
        made = review.insert_item(conn, "atom", atom_id, new_id, reason_, changeset_id=changeset_id,
                                  details=details or {}, agent=created_by, at=created_at)
        if made:
            # Catalyst's published advice on the item stays with it (a review item cannot change its revision); a
            # verdict still staged in a running pass is voided, so a later pass takes the new item
            conn.execute("UPDATE catalyst_verdict SET review_item_id = %s, revision_id = %s "
                         "WHERE review_item_id = %s AND state = 'published'", (made["id"], new_id, item_id))
            conn.execute("UPDATE catalyst_verdict SET state = 'void' WHERE review_item_id = %s AND state = 'staged'",
                         (item_id,))
    review.close_stale(conn, "atom", atom_id, at=at)
    _carry_pins(conn, atom_id, old_id, old_n, new_id, new_n)
    enrichment.carry(conn, atom_id, old_n=old_n, new_n=new_n, old=payload, new=written)
    link_review.carry(conn, atom_id, old_n=old_n, old_texts=old_texts, new_n=new_n,
                      new_texts=[link_review.revision_text(p) for p in verbatim.payloads(conn, "atom", new_id,
                                                                                        written)])


def _carry_pins(conn, atom_id, old_id, old_n, new_id, new_n) -> None:
    """What Catalyst keeps about the text of the record follows it to the new revision, since its words did not
    change: memory notes built on it (catalyst_dependency) and chat exchanges that cited or recalled it
    (agent_chat_turn: memory_context holds revision ids, sources the revision numbers by ref). Without this they
    would be hidden for good as built on an older text (memory_policy.eligible, chat._permitted)."""
    conn.execute("UPDATE catalyst_dependency SET source_revision = %s WHERE source_revision = %s", (new_id, old_id))
    ref = f"atm:{atom_id}"
    # every parameter is cast: jsonb_build_object and to_jsonb take "any", so an untyped one cannot be planned
    pin = "jsonb_build_object('ref', %(ref)s::text, 'revision', %(old_n)s::int)"
    moved = ("(SELECT coalesce(jsonb_agg(CASE WHEN e.s @> " + pin + " "
             "  THEN jsonb_set(e.s, '{revision}', to_jsonb(%(new_n)s::int)) ELSE e.s END ORDER BY e.i), '[]'::jsonb) "
             "  FROM jsonb_array_elements({list}) WITH ORDINALITY e(s, i))")
    conn.execute(
        "UPDATE agent_chat_turn SET memory_context = array_replace(memory_context, %(old)s::uuid, %(new)s::uuid), "
        "  sources = " + moved.replace("{list}", "sources") + ", "
        # a group proposed in the answer pins its members the same way (agents/grouping.proposal)
        "  grouping = CASE WHEN jsonb_typeof(grouping->'members') = 'array' THEN jsonb_set(grouping, '{members}', "
        + moved.replace("{list}", "grouping->'members'") + ") ELSE grouping END "
        "WHERE memory_context @> ARRAY[%(old)s::uuid] OR sources @> jsonb_build_array(" + pin + ") "
        "   OR grouping->'members' @> jsonb_build_array(" + pin + ")",
        {"old": old_id, "new": new_id, "ref": ref, "old_n": old_n, "new_n": new_n})


def _team_counts(conn, source: str) -> list[tuple[uuid.UUID, str, int]]:
    """(crystal id, name, records) of the connected team crystals whose records carry source."""
    return [(cid, name, n) for cid, name, n in conn.execute(
        "SELECT a.crystal, coalesce(t.crystal_name, cr.name, ''), count(DISTINCT c.atom_id) FROM atom_current c "
        "JOIN atom a ON a.id = c.atom_id JOIN remote t ON t.crystal = a.crystal "
        "LEFT JOIN crystal cr ON cr.id = a.crystal "
        "WHERE c.payload->'tags' @> %s GROUP BY 1, 2 ORDER BY 2, 1", (Jsonb([source]),)).fetchall()]
