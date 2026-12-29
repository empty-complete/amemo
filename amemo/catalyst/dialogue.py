"""Owner-only dialogue history and explicit, version-bound writes."""
from uuid import UUID

from psycopg.types.json import Jsonb

from .. import api, private, rights, verbatim, visibility
from ..agents import chat, chat_files
from ..check.level1 import catalyst_text
from ..ids import uuid7
from ..maintenance import access
from . import credits, destinations, jobs, scope, orchestrator
from .dispatch import Refused


def start(conn, registry, owner, login, body, *, limits=None):
    if isinstance(body, dict) and isinstance(body.get("intent"), str) and body["intent"] not in registry.dialogue_intents:
        from .team.registry import config_for, role_states
        from .builtins import ROLES
        from .team.runtime import COMPARING, INNER
        role = body["intent"]
        builtin = role in ROLES and role not in COMPARING and role not in INNER
        if (builtin or role in config_for(conn, owner).get("roles", {})
                or role_states(conn, owner).get(role, {}).get("temporary")):
            context = body.get("context")
            if not isinstance(context, dict) or {"kind": "role", "id": role} not in (context.get("mentions") or []):
                raise Refused("one_custom_role_required")
            body = {**body, "intent": "specialist"}
    if (set(body) != {"thread", "client_key", "intent", "context"} or not isinstance(body["intent"], str)
            or body["intent"] not in registry.dialogue_intents):
        raise Refused("invalid_dialogue")
    with conn.transaction():
        key = jobs.key(body["client_key"])
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,49))", (owner + key,))
        context = body["context"]
        if not isinstance(context, dict) or not isinstance(context.get("message"), str):
            raise Refused("invalid_context")
        if "file_bytes" in context:
            raise Refused("invalid_context")
        files = None
        if "files" in context:
            root = registry.chat_files
            try:
                if body["intent"] not in ("chat", "compare"):
                    raise Refused("invalid_context")
                attached = chat_files.load(conn, root, login, context["files"], scoped=True)
                files = attached.receipts
                if files:
                    first = [{**doc, "pages": doc["pages"][:1], "read": 1} for doc in attached.documents]
                    # Reproduce the fit at every scope check without storing names or pages in the queue.
                    context = {**context, "file_bytes": orchestrator.sent({"attached_files": first})}
            finally:
                chat_files.forget_pictures(root, login, context["files"])
        thread = body["thread"]
        if thread is None:
            prior = conn.execute("SELECT t.thread FROM catalyst_request r JOIN catalyst_turn_job t ON t.job=r.job "
                                 "WHERE r.owner=%s AND r.client_key=%s", (owner, key)).fetchone()
            if prior:
                thread = str(prior[0])
            else:
                thread = str(uuid7())
                conn.execute("INSERT INTO agent_chat_thread(id,login,slot,title) VALUES (%s,%s,'linker','Catalyst')",
                             (thread, login))
        chat._own_thread(conn, login, "linker", thread, lock=True)
        request = {**body, "context": context, "limits": limits or {}, "thread": thread}
        result = jobs.create(conn, registry, owner, request, dialogue_files=files is not None)
        added = conn.execute("INSERT INTO catalyst_turn_job(thread,job,ordinal,files) "
                             "SELECT %s,%s,coalesce(max(ordinal),0)+1,%s FROM catalyst_turn_job WHERE thread=%s "
                             "ON CONFLICT(job) DO NOTHING RETURNING 1",
                             (thread, result["id"], Jsonb(files) if files else None, thread)).fetchone()
        if added:
            conn.execute("UPDATE agent_chat_thread SET updated_at=now() WHERE id=%s", (thread,))
    chat_files.mark_sent(conn, registry.chat_files, files)
    return {**result, "thread": thread}


def linked(job, key):
    """The key of a request that asks the question of a finished job once more. It names that job, so history() can
    say which question stands in the talk again."""
    return f"{job}/{jobs.digest(jobs.key(key))}"


def _asked_again(conn, owner, listed):
    """job → the jobs of the same list whose question it asks once more (their requests, see linked)."""
    known, out = {str(job) for job in listed}, {}
    for job, source in conn.execute("SELECT job,split_part(client_key,'/',1) FROM catalyst_request WHERE owner=%s "
                                    "AND job=ANY(%s::uuid[]) AND position('/' in client_key)=37", (owner, listed)):
        if source in known:
            out.setdefault(job, []).append(source)
    return out


def again(conn, registry, owner, login, job, body):
    """The question of a finished job asked once more, its whole records read as they are now. check: the answer of one
    model goes to the two roles whose answer can be saved."""
    if set(body) != {"client_key", "check"} or type(body["check"]) is not bool:
        raise Refused("invalid_dialogue")
    with conn.transaction():
        row = jobs._row(conn, owner, job)
        intent, context = row["intent"], jobs.renewed(conn, registry, owner, row["context"]) or row["context"]
        # research and a check of the base are offered with their own words and price
        if row["state"] not in jobs.TERMINAL or intent in ("research", "deep_revision"):
            raise Refused("invalid_transition", 409)
        if body["check"]:
            if intent not in ("chat", "specialist"):
                raise Refused("invalid_transition", 409)
            intent = "compare"
            context = {**context, "mentions": [m for m in context.get("mentions", []) if m["kind"] != "role"]}
        context = {k: v for k, v in context.items() if k != "file_bytes"}
        return start(conn, registry, owner, login, {"thread": str(row["thread"]), "intent": intent,
                                                    "client_key": linked(job, body["client_key"]), "context": context})


def _stale(conn, registry, owner, job):
    """When a visible source of the job has a newer revision than the one it read: every visible source of the job,
    for the button to select again (the answer stays). A source no longer visible hides the whole item (inspect)."""
    row = jobs._row(conn, owner, job)
    sources = row["snapshot"].get("inputs", {}).get("sources", []) if row["intent"] != "deep_revision" else []
    pinned = {s["atom"]: s["revision"] for s in sources if isinstance(s, dict) and "atom" in s and "revision" in s}
    if not pinned:
        return []
    try:
        with registry.boundary(conn, row["owner"], row["context"], row["snapshot"]["epoch"]):
            current = conn.execute("SELECT a.id::text,c.id::text FROM atom a JOIN atom_current c ON c.atom_id=a.id "
                                   "WHERE a.id=ANY(%s::uuid[]) AND " + visibility.sql("a"),
                                   (list(pinned),)).fetchall()
    except Refused:
        return []
    # the button selects again from every visible source of the question, not only the changed one
    if not any(revision != pinned[atom] for atom, revision in current):
        return []
    return sorted(atom for atom, _ in current)


def said(item):
    """The words of an answered job, as the page shows them: the claims of the reviewer, of the opened records, or of
    the model that answered alone. "" — no words: records, a proposal, or no answer yet."""
    if item["state"] not in ("completed", "partial"):
        return ""
    done = [s for s in item["steps"] if s["state"] == "completed" and isinstance(s["result"], dict)]
    step = (next((s for s in done if s["role"] == "reviewer" or s["step"] == "open"), None)
            or next((s for s in done if s["role"] == "dialectician" or s["step"] in ("specialist", "answer")), None))
    return "\n\n".join(f["claim"] for f in step["result"].get("findings") or ()) if step else ""


def history(conn, registry, owner, login, thread, *, seen=False):
    with conn.transaction():
        chat._own_thread(conn, login, "linker", thread)
        _, asks = chat.preferences(conn, owner.partition("/")[2])
        items = []
        # the times stand on the clock of the exchanges (agent_chat_turn); the answer came with its last settled step
        rows = conn.execute("SELECT t.job,j.context,t.followups,j.created_at,CASE WHEN j.state IN ('completed',"
                            "'partial') THEN (SELECT max(u.recorded_at) FROM catalyst_step s JOIN catalyst_usage u "
                            "USING (attempt_id) WHERE s.job=j.id AND u.billing_event='settled') END,"
                            "CASE WHEN o.id IS NOT NULL THEN jsonb_build_object('action',o.spec->'action',"
                            "'words',o.spec->'words','url',o.spec->'url') END,t.files "
                            "FROM catalyst_turn_job t JOIN catalyst_job j ON j.id=t.job "
                            "LEFT JOIN catalyst_research_offer o ON o.id=CASE WHEN j.intent='research' "
                            "THEN (j.context->>'offer')::uuid END "
                            "WHERE t.thread=%s AND j.owner=%s ORDER BY t.ordinal DESC LIMIT 40",
                            (thread, owner)).fetchall()
        repeats = _asked_again(conn, owner, [row[0] for row in rows])
        for job, context, followups, created, answered, research, files in reversed(rows):
            if files:
                chat_files.available(registry.chat_files, login, files)
            common = {"message": context["message"], "created_at": created.isoformat(),
                      **({"files": files} if files else {}),
                      "answered_at": answered.isoformat() if answered else None,
                      "followups": followups or [] if asks else [], "followups_pending": False,
                      **({"again": repeats[job]} if job in repeats else {}),
                      **({"research": research} if research else {})}
            try:
                item = jobs.inspect(conn, registry, owner, job)
            except Refused as exc:
                row = jobs._row(conn, owner, job) if exc.code == "selection_changed" else None
                if row and row["state"] in jobs.ACTIVE and jobs._renewed(conn, registry, row) is not None:
                    # a whole record was edited: the job reads it again by itself once its running step ends
                    items.append({"job": {**jobs.receipt(row), **jobs.about(row), "steps": [], "proposal": None},
                                  **common})
                    continue
                if exc.status not in (403, 404, 409):
                    raise
                continue
            # only below an answer, or for a job that waits for the person to select again; an open job that
            # reads its edited note again by itself gets nothing
            stale = (_stale(conn, registry, owner, job)
                     if item["state"] in jobs.TERMINAL or item.get("held") == "selection_changed" else [])
            items.append({"job": item, **common, "followups_pending": asks and followups is None and bool(said(item)),
                          **({"stale_atoms": stale} if stale else {})})
            if seen and item["state"] in jobs.TERMINAL:
                conn.execute("UPDATE catalyst_turn_job SET seen=true WHERE job=%s", (job,))
        return {"items": items}


def badge(conn, registry, owner, login):
    rows = conn.execute("""
        SELECT j.id, ((NOT t.seen AND j.state IN ('completed','partial'))::int
                       + (j.state='waiting_user')::int) AS notices,
               (SELECT count(*) FROM catalyst_text_proposal p WHERE p.job=j.id
                  AND p.receipt IS NULL AND p.expires_at>now() AND p.plan->>'destination'=ANY(%s)) AS decisions
        FROM catalyst_turn_job t JOIN agent_chat_thread h ON h.id=t.thread JOIN catalyst_job j ON j.id=t.job
        WHERE h.login=%s AND j.owner=%s AND (NOT t.seen OR j.state='waiting_user' OR EXISTS (
          SELECT FROM catalyst_text_proposal p WHERE p.job=j.id AND p.receipt IS NULL AND p.expires_at>now()))
        """, ([str(crystal) for crystal, mode in scope.policy_for(conn, owner.partition("/")[2])[0].items()
               if mode != "deny"], login, owner))         # the person presses: reading is enough for an offer
    count = 0
    for job, notices, decisions in rows.fetchall():
        if not (notices or decisions):
            continue
        try:
            jobs.inspect(conn, registry, owner, job)
        except Refused as exc:
            if exc.status not in (403, 404, 409):
                raise
        else:
            count += notices + decisions
    return {"count": count}


def _edit_state(conn, principal, atom, batch, remote_undo):
    """The last reversal of this batch still counts after unrelated edits, including tag renames."""
    from .. import needs

    batches = [batch, *(str(v) for v, in conn.execute(
        "SELECT id FROM sync_outbox WHERE changeset=%s AND state='accepted'", (batch,)))]
    reversals = [f"revert of {key}" for key in batches]
    returns = [f"undo of the revert of {key}" for key in batches]
    # The local journal also identifies a revert with a custom reason.
    journal = conn.execute(
        "SELECT undo->'rows'->0->'records',undone_at FROM need_answer WHERE person=%s AND key=%s "
        "AND at>=now()-%s ORDER BY at DESC,id DESC LIMIT 1",
        (api._reader(conn, principal), f"revert:{batch}", needs.KEPT)).fetchone()
    steps = journal[0] if journal else []
    local = next((s["text"][1] for s in steps if s["record"] == str(atom)), None)
    last = conn.execute(
        "SELECT c.reason,r.id::text,c.id::text,c.created_at>=now()-%s "
        "FROM atom_revision r JOIN changeset c ON c.id=r.changeset_id "
        "WHERE r.atom_id=%s AND (c.reason=ANY(%s) OR r.id=%s OR c.id=%s) ORDER BY r.n DESC LIMIT 1",
        (needs.KEPT, atom, reversals + returns, local, remote_undo)).fetchone()
    if not last or last[0] in returns:
        return False, True
    here = journal is not None and last[1] == local and journal[1] is None
    return True, here or (last[2] == remote_undo and last[3])


def saved(conn, row):
    """The latest visible write of each finding. Read the record again, including after a revert or a return."""
    if row["state"] not in ("completed", "partial"):
        return {}
    if not conn.execute("SELECT 1 FROM catalyst_text_proposal WHERE job=%s AND receipt IS NOT NULL LIMIT 1",
                        (row["id"],)).fetchone():
        return {}
    principal = row["owner"].partition("/")[2]
    with scope.operation(conn, principal, epoch=row["snapshot"]["epoch"]):
        rows = conn.execute(
            "SELECT DISTINCT ON (p.plan->'finding') p.plan->'finding',p.id,p.fingerprint,p.plan->>'mode',"
            "a.id,c.name,coalesce(p.receipt->>'changeset',r.changeset_id::text),a.status,p.receipt->>'remote_undo' "
            "FROM catalyst_text_proposal p JOIN atom a ON a.id=(p.receipt->>'atom')::uuid "
            "JOIN crystal c ON c.id=a.crystal AND c.retired_at IS NULL "
            "LEFT JOIN atom_revision r ON r.id=(p.receipt->>'revision')::uuid AND r.atom_id=a.id "
            "WHERE p.job=%s AND p.receipt IS NOT NULL AND " + visibility.sql("a") +
            " ORDER BY p.plan->'finding',p.id DESC", (row["id"],)).fetchall()
        writes = []
        for index, key, fp, mode, atom, name, batch, status, remote_undo in rows:
            gone, available = status in ("deprecated", "rejected"), True
            if mode == "edit" and batch:
                gone, available = _edit_state(conn, principal, atom, batch, remote_undo)
            writes.append({"finding": index, "id": str(key), "fingerprint": fp, "mode": mode, "atom": str(atom),
                           "name": name, "gone": gone, **({"changeset": batch} if batch and available else {})})
    return {"writes": writes} if writes else {}


def _finding(state, index):
    reviewer = next((s for s in state["steps"] if s["role"] == "reviewer" and s["state"] == "completed"), None)
    if not reviewer or type(index) is not int or not 0 <= index < len(reviewer["result"]["findings"]):
        raise Refused("invalid_finding")
    finding = reviewer["result"]["findings"][index]
    if finding["unverified"] or not (finding["evidence"] or finding.get("citations")):
        raise Refused("insufficient_evidence")
    return {k: v for k, v in finding.items() if k != "confirmed"}, reviewer


def _current(conn, cited):
    """A finding is saved only from the revisions it read: an edit of any of its sources since then refuses."""
    pinned = {(c["atom"], c["revision"]) for c in cited if isinstance(c, dict) and c.get("atom") and c.get("revision")}
    if not pinned:
        return
    now = dict(conn.execute("SELECT atom_id::text,id::text FROM atom_current WHERE atom_id=ANY(%s::uuid[])",
                            ([a for a, _ in pinned],)).fetchall())
    if any(now.get(atom) != revision for atom, revision in pinned):
        raise Refused("selection_changed", 409)


def selected_finding(conn, registry, owner, login, job, index):
    """Handoff one verified finding and its original successful review attempt."""
    with conn.transaction():
        row = jobs._row(conn, owner, job, True)
        chat._own_thread(conn, login, "linker", row["thread"])
        finding, step = _finding(jobs.inspect(conn, registry, owner, job), index)
        return {"finding": finding, "job": str(job), "attempt": step["attempt_id"],
                "fingerprint": jobs.digest([str(job), row["version"], index, finding])}


RECORD_KINDS = ("note", "question")


def _record_kinds(conn, target):
    """The kinds a new record of the chat may take in the target crystal: note always, question when the crystal has
    it and its rules allow it."""
    from .. import team_kinds
    from ..ontology.registry import concept
    allowed = team_kinds.effective(conn, target)
    return ["note"] + [k for k in RECORD_KINDS[1:] if concept(conn, target, "kind", k)
                       and (not allowed or allowed.allowed is None or k in allowed.allowed)]


def _cloud(conn, target):
    """The connection of a cloud crystal an offer goes into, None for an own one. The person saves the offer as
    theirs, so it is enough that they may write there themself; Catalyst may have only read it."""
    from .. import binding, sync
    if (why := binding.refusal(conn, target)) is not None:
        raise why
    return sync.by_crystal(conn, target)


def propose(conn, registry, owner, login, job, body):
    if set(body) - {"mode", "finding", "source", "text", "links", "kind"} or body.get("mode") not in ("edit", "create"):
        raise Refused("invalid_proposal")
    # a new record of the chat is a note, or a question when the person chooses it (catalyst-design ch. 5)
    if "kind" in body and (body["mode"] != "create" or body["kind"] not in RECORD_KINDS):
        raise Refused("invalid_proposal")
    with conn.transaction():
        row = jobs._row(conn, owner, job, True)
        chat._own_thread(conn, login, "linker", row["thread"])
        state = jobs.inspect(conn, registry, owner, job)
        f, reviewer = _finding(state, body.get("finding"))
        # Undo restored the cited text as a new revision. Pin it again only for this cancelled edit
        # and only if the original content is back. All other citations still have to match exactly.
        cancelled = next((w["atom"] for w in state.get("writes", []) if w["finding"] == body["finding"]
                          and w["mode"] == "edit" and w["gone"]), None)
        if cancelled:
            for cited in f["evidence"]:
                if cited["atom"] == cancelled:
                    restored = conn.execute(
                        "SELECT h.id::text,h.n FROM atom_current h JOIN atom_revision r USING (atom_id,content_hash) "
                        "WHERE h.atom_id=%s AND r.id=%s", (cancelled, cited["revision"])).fetchone()
                    if restored:
                        cited.update(revision=restored[0], number=restored[1])
        _current(conn, f["evidence"])
        literature = row["intent"] == "research"
        if literature and body["mode"] != "create":
            raise Refused("separate_decision_required")
        # a finding that rests only on quotes of attached files is saved as a new note with those quotes as sources
        sources = f["evidence"] or ([{"language": "ru" if any("а" <= c.lower() <= "я" for c in f["claim"]) else "en"}]
                                    if literature or f.get("citations") else [])
        source_index = body.get("source", 0)
        if type(source_index) is not int or not 0 <= source_index < len(sources):
            raise Refused("invalid_source")
        src = sources[source_index]
        if body["mode"] == "edit" and src["field"] != "body":
            raise Refused("body_selection_required")
        text = body.get("text", f["claim"])
        if not isinstance(text, str) or not text.strip() or len(text) > (16000 if literature else 4000) or private.marked(text):
            raise Refused("invalid_text")
        # A verbatim relay keeps the original successful attempt as writer.
        author = next((s for s in state["steps"] if s["role"] == "dialectician" and s["state"] == "completed"
                       and any(v["claim"] == text for v in s["result"]["findings"])), reviewer)
        principal = owner.partition("/")[2]
        target = UUID(src["crystal"]) if body["mode"] == "edit" else destinations.ensure(conn, principal)["agent_inbox"]
        dest = str(target)
        with scope.operation(conn, principal, selection=scope.Selection(crystals=frozenset({target})),
                             epoch=row["snapshot"]["epoch"], service=True):
            if target not in visibility.current():
                raise Refused("destination_unavailable", 403)
            cloud = _cloud(conn, target)
            rules = orchestrator.pinned_rules(conn, target)
            kinds = _record_kinds(conn, target) if body["mode"] == "create" and not literature else []
            if body.get("kind", "note") not in kinds and "kind" in body:
                raise Refused("kind_not_allowed", 409)
            if literature:
                from .. import team_kinds
                from ..ontology.registry import concept
                allowed = team_kinds.effective(conn, target)
                kind = next((k for k in ("literature_review", "note") if concept(conn, target, "kind", k)
                             and (not allowed or allowed.allowed is None or k in allowed.allowed)), None)
                if kind is None:
                    raise Refused("configure_ontology", 409)
        plan = {"mode": body["mode"], "source": src, "destination_rules": rules,
                "cited": [{"atom": c["atom"], "revision": c["revision"]} for c in f["evidence"]
                          if isinstance(c, dict) and c.get("atom") and c.get("revision")],
                "before": src["quote"] if body["mode"] == "edit" else "",
                "after": text, "destination": dest, "attempt": author["attempt_id"], "human": text != f["claim"],
                "finding": body.get("finding")}
        if literature:
            plan.update(kind=kind, citations=f.get("citations", []), author={"role": author["role"],
                        "model": author["observed_model"]} if not plan["human"] else {"role": "person"})
        elif f.get("citations"):
            plan["citations"] = f["citations"]
        if body.get("kind", "note") != "note":
            plan["record_kind"] = body["kind"]
        linked = ["atm:" + atom for atom in row["context"]["scope"]["atoms"]
                  if plan["mode"] != "edit" or atom != src["atom"]]
        if cloud is not None:                 # a record of a cloud crystal names only records of the same one
            home = {f"atm:{r[0]}" for r in conn.execute("SELECT id FROM atom WHERE id=ANY(%s::uuid[]) AND crystal=%s",
                                                       ([ref[4:] for ref in linked], target)).fetchall()}
            linked = [ref for ref in linked if ref in home]
        # the person may leave out some of the linked records (check boxes of the offer); never add others
        keep = body.get("links")
        if keep is not None and (not isinstance(keep, list) or any(ref not in linked for ref in keep)):
            raise Refused("invalid_proposal")
        plan["dependencies"] = linked if keep is None else [ref for ref in linked if ref in keep]
        if plan["mode"] == "edit" and plan["before"] == plan["after"]:
            raise Refused("unchanged_text", 409)
        id_, fp = uuid7(), jobs.digest([str(job), row["version"], row["snapshot"], plan])
        id_, = conn.execute("INSERT INTO catalyst_text_proposal(id,job,fingerprint,plan) VALUES (%s,%s,%s,%s) "
                            "ON CONFLICT(job,fingerprint) DO UPDATE SET id=CASE WHEN catalyst_text_proposal.expires_at<=now() "
                            "AND catalyst_text_proposal.receipt IS NULL THEN excluded.id ELSE catalyst_text_proposal.id END, "
                            "expires_at=excluded.expires_at "
                            "RETURNING id", (id_, job, fp, Jsonb(plan))).fetchone()
        # the card holds only its latest offer: the earlier unconfirmed ones of the same finding stop waiting
        conn.execute("UPDATE catalyst_text_proposal SET expires_at=now() WHERE job=%s AND receipt IS NULL "
                     "AND expires_at>now() AND plan->'finding'=%s AND fingerprint<>%s",
                     (job, Jsonb(body.get("finding")), fp))
        # what the offer shows: the name of the target crystal and the linked records by their titles
        name = conn.execute("SELECT name FROM crystal WHERE id=%s", (target,)).fetchone()
        labels = api._labels(conn, linked) if linked else {}
        links = [{"ref": ref, "title": (labels.get(ref) or {}).get("label") or "", "kept": ref in plan["dependencies"]}
                 for ref in linked]
        return {"id": str(id_), "fingerprint": fp, **{k: plan[k] for k in ("kind","citations","author") if k in plan},
                **{k: plan[k] for k in ("before", "after", "destination", "dependencies")},
                "destination_name": name[0] if name else "", "links": links,
                **({"kinds": kinds, "record_kind": body.get("kind", "note")} if len(kinds) > 1 else {})}


def _return_record(conn, principal, receipt, store):
    """Return the record as it stands today. Only a cloud batch needs the server's way back."""
    from .. import identity, needs, sync, way_back

    result = api.records_back(conn, ["atm:" + receipt["atom"]], agent=principal, store=store)
    if result["done"]:
        return
    if receipt.get("changeset") and any(s["why"] == "cloud" for s in result["skipped"]):
        person = api._reader(conn, principal) or identity.ensure(conn, principal)
        try:
            way_back.undo(needs.Call(conn, person, principal, store=store), UUID(receipt["changeset"]))
        except (needs.NeedError, sync.SyncError) as exc:
            if exc.status != 404 and exc.code not in ("already_undone", "changed_since", "not_found"):
                raise
            raise Refused("record_changed", 409) from exc
    if not conn.execute("SELECT 1 FROM atom WHERE id=%s AND status NOT IN ('deprecated','rejected')",
                        (receipt["atom"],)).fetchone():
        raise Refused("record_changed", 409)


def confirm(conn, registry, owner, login, job, body, store, docs):
    if set(body) != {"id", "fingerprint", "confirm"} or body["confirm"] is not True:
        raise Refused("confirmation_required")
    proposal_id = orchestrator.atom_ids([body["id"]])[0]
    if not isinstance(body["fingerprint"], str):
        raise Refused("invalid_proposal")
    principal = owner.partition("/")[2]
    with conn.transaction():
        row = jobs._row(conn, owner, job, True)
        chat._own_thread(conn, login, "linker", row["thread"])
        proposal = conn.execute("SELECT plan,receipt,expires_at>now() FROM catalyst_text_proposal "
                                "WHERE job=%s AND id=%s AND fingerprint=%s FOR UPDATE",
                                (job, proposal_id, body["fingerprint"])).fetchone()
        if not proposal:
            raise Refused("proposal_changed", 409)
        plan, receipt, live = proposal
        if row["intent"] == "research":
            if not receipt and conn.execute("SELECT 1 FROM catalyst_text_proposal WHERE job=%s AND receipt IS NOT NULL",
                                            (job,)).fetchone():
                raise Refused("already_saved",409)
            from .research import selected
            spec, = conn.execute("SELECT spec FROM catalyst_research_offer WHERE id=%s AND owner=%s",
                                 (row["context"]["offer"], owner)).fetchone()
            selected(conn, registry, owner, login, spec)
        with registry.boundary(conn, owner, row["context"], row["snapshot"]["epoch"]):
            if receipt:
                # The edit changed its own source version. Check current access to every dependency.
                ids = row["context"]["scope"]["atoms"]
                n, = conn.execute("SELECT count(*) FROM atom a WHERE a.id=ANY(%s::uuid[]) AND "
                                  + visibility.sql("a"), (ids,)).fetchone()
                if n != len(ids):
                    raise Refused("source_unavailable", 403)
            elif not live:
                raise Refused("proposal_expired", 409)
        if not receipt and jobs.digest([str(job), row["version"], row["snapshot"], plan]) != body["fingerprint"]:
            raise Refused("proposal_changed", 409)
        target = UUID(plan["destination"])
        allowed = rights.writable()
        if allowed is not None and target not in allowed:
            raise Refused("destination_unavailable", 403)
        destination_scope = scope.Selection(crystals=frozenset({target}))
        with scope.operation(conn, principal, selection=destination_scope, epoch=row["snapshot"]["epoch"], service=True):
            if target not in visibility.current():
                raise Refused("destination_unavailable", 403)
            if not receipt and not orchestrator.rules_hold(conn, target, plan.get("destination_rules")):
                raise Refused("ontology_changed", 409)
        write_scope = scope.Selection(crystals=frozenset({target, *map(UUID, row["context"]["scope"]["crystals"])}))
        if receipt:
            with scope.operation(conn, principal, selection=write_scope, epoch=row["snapshot"]["epoch"]):
                current = conn.execute(
                    "SELECT a.status,a.crystal FROM atom a "
                    "WHERE a.id=%s AND " + visibility.sql("a"), (receipt["atom"],)).fetchone()
                if not current:
                    raise Refused("source_unavailable", 403)
                if plan["mode"] == "create" and current[0] in ("deprecated", "rejected"):
                    if current[1] != target:
                        raise Refused("record_changed", 409)
                    _cloud(conn, target)           # a reader or a revoked member cannot return a cloud record
                    with rights.pressed(conn, [target]):
                        _return_record(conn, principal, receipt, store)
                return {k: v for k, v in receipt.items() if k != "remote_undo"}
        # Serialize normal record writers with the source recheck. A cloud record is written by its server, which looks
        # at the revision itself: a lock here would only stand in the way of the exchange
        ids = row["context"]["scope"]["atoms"]
        conn.execute(f"SELECT id FROM atom WHERE id=ANY(%s::uuid[]) AND {access.own_sql('atom')} "
                     "ORDER BY id FOR UPDATE", (ids,)).fetchall()
        _current(conn, plan.get("cited", [plan["source"]]))
        with jobs.source_step(conn, registry, owner, job, plan["attempt"]) as author:
            src = plan["source"]
            if plan["mode"] == "edit":
                payload, = conn.execute("SELECT payload FROM atom_current WHERE id=%s", (src["revision"],)).fetchone()
                payload = verbatim.overlay(conn, "atom", src["revision"], payload)
                text = payload["body"][src["language"]]
                if text[src["start"]:src["end"]] != plan["before"]:
                    raise Refused("selection_changed", 409)
                changed = text[:src["start"]] + plan["after"] + text[src["end"]:]
                payload["body"][src["language"]] = changed if plan["human"] else \
                    catalyst_text(conn, changed, text, crystal=target)
                dependencies = plan["dependencies"]
                if dependencies:
                    payload["derived_from"] = list(dict.fromkeys([*payload.get("derived_from", []), *dependencies]))
                record = {"target": "atom", "record_id": src["atom"], "base_revision": src["number"], "payload": payload}
            else:
                text = plan["after"] if plan["human"] else catalyst_text(conn, plan["after"], crystal=target)
                record = {"target": "atom", "payload": {
                    "kind": plan.get("kind") or plan.get("record_kind", "note"), "label": {src["language"]: text[:120]},
                    "summary_plain": {src["language"]: text[:500] if plan.get("kind") else text}, "basis": "assumed",
                    "derived_from": plan["dependencies"], "body": {src["language"]: text}}}
                if citations := plan.get("citations"):
                    from .. import objects
                    pinned = []
                    for cite in citations:
                        base = {k: cite[k] for k in ("quote","prefix","suffix")}
                        if "url" in cite:
                            v = objects.web(conn, cite["url"])
                            base.update(object=v.ref, object_version=v.n, identifier=cite["url"])
                        else:
                            base.update(object="obj:" + cite["object"], object_version=cite["version"], digest=cite["digest"],
                                        selectors=[{"type": "page", "value": str(cite["page"])}])
                        pinned.append(base)
                    record["payload"]["sources"] = pinned
        with scope.operation(conn, principal, selection=write_scope, epoch=row["snapshot"]["epoch"]):
            active = conn.execute("SELECT id FROM crystal WHERE id=%s AND retired_at IS NULL FOR SHARE",
                                  (target,)).fetchone()
            if not active or target not in visibility.current():
                raise Refused("destination_unavailable", 403)
            cloud = _cloud(conn, target)
            from .research import card_for
            with rights.pressed(conn, [target]):          # the person pressed «save»: written as theirs
                for source in record["payload"].get("sources") or []:
                    if source.get("identifier") and not source.get("edition"):
                        # a DOI or an address of the research is a document card, and the source points to it (П11.6)
                        card = card_for(conn, store, docs, source["identifier"], agent=principal, crystal=target)
                        if card:
                            source["edition"] = card
                try:
                    result = api.submit(conn, store, docs, agent=principal, proposals=[record], crystal=target,
                                        reason="Confirmed Catalyst dialogue proposal", routed=cloud is None)
                except api.CheckRejected:
                    raise Refused("write_validation_failed", 422) from None
            written = result["records"][0]
            if not plan["human"] and cloud is None:         # a cloud crystal knows it as the person's
                credits.from_step(conn, written["revision_id"], role=author.role, evidence=author.evidence, effort=author.effort)
            receipt = {"atom": str(written["record_id"]), "revision": str(written["revision_id"]),
                       "changeset": result["changeset_id"]}
            conn.execute("UPDATE catalyst_text_proposal SET receipt=%s WHERE id=%s", (Jsonb(receipt), body["id"]))
            return receipt
