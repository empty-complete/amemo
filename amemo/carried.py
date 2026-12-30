"""What rests on the text of a record follows it to a new revision that the program made out of the same text: a renamed
tag and a tidied layout (amemo/tags.py, also one the person agreed to: records.decide), and a note whose request was
carried out (amemo/catalyst/requests_write.py), where only the words of the request are gone. The joined text of two
cards takes all of it over, and the text an undo leaves takes the questions and links (amemo/merges.py). So does the
same text under the number of the server, when the one that was lost there leaves (instead).

Without this the verdicts of the sources, the open items of the review, the links and proposals of Catalyst and what he
remembers about the note would be lost or stay on a text nobody sees any more."""
from __future__ import annotations

from . import enrichment, link_review, records, review, verbatim
from .catalyst import credits


def write(conn, atom_id, old_id, old_n, payload, body, crystal, changeset, agent, reason, at, *,
          same_words: bool) -> tuple[records.Revision, int]:
    """Write body as a new revision of a locked record and carry over what rests on its text: (the revision, how many
    links of Catalyst left because their quote is gone). created False — the record already has this body, nothing was
    written. payload — the stored body of the revision old_id. same_words False — words were taken out: the vector is
    computed anew."""
    plan = records._Planned(records.Item("atom", body, atom_id), atom_id, f"atm:{atom_id}", new=False,
                            crystal=crystal)
    records._prepare_body(conn, plan, {})
    rev = records._write_revision(conn, plan, changeset, agent, reason, at, links=False)
    if not rev.created:
        return rev, 0
    credits.keep_text(conn, rev, old_n)
    follow(conn, atom_id, (old_id, old_n, payload), rev.revision_id, at, same_words=same_words)
    return rev, link_review.reconcile(conn, atoms=[atom_id])["hidden"]


def follow(conn, atom_id, old: tuple, new_id, at, *, same_words: bool = True) -> None:
    """What rests on the text of a locked record goes from its text before, old — (id, number, body), to the current
    revision new_id: source verdicts, the vector (only of the same words), open questions, pins, proposals and links."""
    old_id, old_n, payload = old
    new_n, written = conn.execute("SELECT n, payload FROM atom_revision WHERE id = %s", (new_id,)).fetchone()
    conn.execute("UPDATE source n SET verdict = o.verdict, page = o.page, anchor = o.anchor, checked_at = o.checked_at "
                 "FROM source o WHERE n.atom_revision_id = %(new)s AND o.atom_revision_id = %(old)s "
                 "AND o.position = n.position AND o.verdict IS NOT NULL", {"new": new_id, "old": old_id})
    if same_words:
        conn.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
                     "SELECT target, %(new)s, model_id, dims, text_hash, vec, %(at)s FROM embedding "
                     "WHERE target = 'atom' AND revision_id = %(old)s ON CONFLICT DO NOTHING",
                     {"new": new_id, "old": old_id, "at": at})
    questions(conn, atom_id, old_id, new_id)
    review.close_stale(conn, "atom", atom_id, at=at)
    pins(conn, atom_id, old_id, old_n, new_id, new_n)
    enrichment.carry(conn, atom_id, old_n=old_n, new_n=new_n, old=payload, new=written)
    links(conn, atom_id, old, new_id)


def questions(conn, atom_id, old_id, new_id, *, since=None, skip: tuple[str, ...] = ()) -> None:
    """The open questions about the text old_id of a locked record are asked about its text new_id: the same reason,
    details, author and time. since — only what was asked after that moment; skip — the reasons that do not go. The old
    questions are closed by review.close_stale."""
    for item_id, reason, details, changeset_id, created_by, created_at in conn.execute(
            "SELECT id, reason, details, changeset_id, created_by, created_at FROM review_item "
            "WHERE atom_revision_id = %s AND state IN ('queued', 'claimed') AND reason <> ALL(%s::text[]) "
            "AND created_at > coalesce(%s::timestamptz, '-infinity') ORDER BY created_at, id",
            (old_id, list(skip), since)).fetchall():
        made = review.insert_item(conn, "atom", atom_id, new_id, reason, changeset_id=changeset_id,
                                  details=details or {}, agent=created_by, at=created_at)
        if made:
            # Catalyst's published advice on the item stays with it (a review item cannot change its revision); a
            # verdict still staged in a running pass is voided, so a later pass takes the new item
            conn.execute("UPDATE catalyst_verdict SET review_item_id = %s, revision_id = %s "
                         "WHERE review_item_id = %s AND state = 'published'", (made["id"], new_id, item_id))
            conn.execute("UPDATE catalyst_verdict SET state = 'void' WHERE review_item_id = %s AND state = 'staged'",
                         (item_id,))


def links(conn, atom_id, old: tuple, new_id) -> None:
    """The proposals and links of Catalyst whose quote stands in the new text go on with it."""
    old_id, old_n, payload = old
    new_n, written = conn.execute("SELECT n, payload FROM atom_revision WHERE id = %s", (new_id,)).fetchone()
    old_texts, new_texts = ([link_review.revision_text(p) for p in verbatim.payloads(conn, "atom", revision, body)]
                            for revision, body in ((old_id, payload), (new_id, written)))
    link_review.carry(conn, atom_id, old_n=old_n, old_texts=old_texts, new_n=new_n, new_texts=new_texts)


def instead(conn, atom_id, old: tuple, new: tuple) -> None:
    """The text old of a locked record — (id, number) — is about to go, and new is the very same text, the one the
    server keeps (sync._drop_if_held): every row that names old names new, a closed decision too. A note of Catalyst
    that stands on both keeps the closer tie."""
    old_id, old_n, new_id, new_n = *old, *new
    link_review.repin(conn, atom_id, old_n, new_n)
    conn.execute("UPDATE derived_op SET parent_revision = %s WHERE parent_atom = %s AND parent_revision = %s",
                 (new_n, atom_id, old_n))
    conn.execute("UPDATE kind_pin SET revision = %s WHERE atom_id = %s AND revision = %s", (new_n, atom_id, old_n))
    conn.execute("WITH twice AS (DELETE FROM catalyst_dependency o USING catalyst_dependency n "
                 "WHERE o.source_revision = %(old)s AND n.source_revision = %(new)s AND n.result_id = o.result_id "
                 "RETURNING o.result_id, o.beside) UPDATE catalyst_dependency d SET beside = d.beside AND t.beside "
                 "FROM twice t WHERE d.result_id = t.result_id AND d.source_revision = %(new)s",
                 {"old": old_id, "new": new_id})
    pins(conn, atom_id, old_id, old_n, new_id, new_n)
    body = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (old_id,)).fetchone()[0]
    enrichment.carry(conn, atom_id, old_n=old_n, new_n=new_n, old=body, new=body)


def pins(conn, atom_id, old_id, old_n, new_id, new_n) -> None:
    """What Catalyst keeps about the text of the record follows it to the new revision: memory notes built on it
    (catalyst_dependency) and chat exchanges that cited or recalled it (agent_chat_turn: memory_context holds revision
    ids, sources the revision numbers by ref). Without this they would be hidden for good as built on an older text
    (memory_policy.eligible, chat._permitted)."""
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
