"""Owner-reviewed research scope, local offers, and the trusted research graph."""

from dataclasses import asdict
from importlib.resources import files
import json

from psycopg.types.json import Jsonb

from .. import objects, private, visibility
from ..agents import chat
from ..ids import uuid7
from ..ocfl_store import StoreError
from . import browser, dialogue, evidence, jobs, orchestrator, scope, tariffs
from .browser_policy import domain
from .dispatch import Outcome, Refused, Step, StepType


def research_allowed(request_digest, one_use, autonomous):
    return bool(request_digest) and (request_digest == one_use or request_digest in autonomous)


def policy(conn, owner):
    row = conn.execute(
        "SELECT enabled,denied,allowed,generation FROM catalyst_browser_policy WHERE owner=%s", (owner,)
    ).fetchone() or (True, [], [], 0)
    return dict(zip(("enabled", "denied", "allowed", "generation"), row))


def configure(conn, owner, body):
    # "dynamic" only reports what this device can do; a client may send it back unchanged
    body = {k: v for k, v in body.items() if k != "dynamic"}
    if set(body) != {"enabled", "allowed", "denied", "generation"} or type(body["enabled"]) is not bool:
        raise Refused("invalid_policy")
    lists = []
    for key in ("denied", "allowed"):
        if not isinstance(body[key], list) or len(body[key]) > 128:
            raise Refused("invalid_domains")
        lists.append(sorted(set(map(domain, body[key]))))
    with conn.transaction():
        conn.execute("INSERT INTO catalyst_browser_policy(owner) VALUES (%s) ON CONFLICT DO NOTHING", (owner,))
        if (
            type(body["generation"]) is not int
            or not conn.execute(
                "UPDATE catalyst_browser_policy SET enabled=%s,denied=%s,allowed=%s,generation=generation+1 "
                "WHERE owner=%s AND generation=%s RETURNING 1",
                (body["enabled"], *lists, owner, body["generation"]),
            ).fetchone()
        ):
            raise Refused("settings_changed", 409)
        # A research that stands still was agreed to under the old rules and no press can move it: it ends now. One
        # that runs or is queued ends at its next claim.
        for (job,) in conn.execute(
            "SELECT j.id FROM catalyst_job j JOIN catalyst_research_offer o ON o.id::text=j.context->>'offer' "
            "WHERE j.owner=%s AND j.intent='research' AND j.state IN ('waiting_user','waiting_budget','paused') "
            "AND o.spec->>'browser_generation' IS NOT NULL ORDER BY j.id FOR UPDATE OF j",
            (owner,),
        ).fetchall():
            jobs.end(conn, job, "browser_policy_changed")
        return policy(conn, owner)


def resolve_finding(conn, registry, owner, login, origin):
    if not isinstance(origin, dict):
        raise Refused("invalid_finding")
    if set(origin) == {"job", "index"}:
        return dialogue.selected_finding(
            conn, registry, owner, login, orchestrator.atom_ids([origin["job"]])[0], origin["index"]
        )
    if set(origin) == {"report", "topic"} and isinstance(origin["topic"], str) and 0 < len(origin["topic"]) <= 256:
        if registry.report_finding is None:
            raise Refused("report_unavailable", 409)
        return registry.report_finding(conn, owner, orchestrator.atom_ids([origin["report"]])[0], origin["topic"])
    raise Refused("invalid_finding")


def asked(conn, registry, owner, login, job):
    """What went along with the question of a finished research: (its finding, None) or (None, its context with the
    records as they are now)."""
    row = jobs._row(conn, owner, job)
    if row["intent"] != "research" or row["state"] not in jobs.TERMINAL:
        raise Refused("invalid_transition", 409)
    found = conn.execute(
        "SELECT spec FROM catalyst_research_offer WHERE id=%s AND owner=%s AND login=%s",
        (row["context"]["offer"], owner, login),
    ).fetchone()
    if not found:
        raise Refused("not_found", 404)
    origin, context = found[0]["origin"], found[0]["context"]
    if origin:
        return {k: v for k, v in origin.items() if k != "fingerprint"}, None
    if not context["sources"] and context.get("documents"):
        # the records that show the files are found again (prepare)
        return None, {**context, "scope": {"atoms": [], "crystals": []}}
    return None, jobs.renewed(conn, registry, owner, context) or context


def prepare(conn, registry, owner, login, body):
    if set(body) - {"thread", "context", "finding", "again", "topic", "words", "cost", "action", "url", "dynamic"}:
        raise Refused("invalid_research")
    topic, words, cost = (body.get(k) for k in ("topic", "words", "cost"))
    if (
        not isinstance(topic, str)
        or not 5 <= len(topic.strip()) <= 500
        or private.marked(topic)
        or not isinstance(words, str)
        or len(words) > 160
        or private.marked(words)
        or type(cost) is not int
        or not 0 <= cost <= 10000
        or body.get("action") not in ("develop", "literature_review")
    ):
        raise Refused("clarify_scope")
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,5301))", (owner,))
        thread = body.get("thread")
        if thread:
            chat._own_thread(conn, login, "linker", orchestrator.atom_ids([thread])[0])
        origin, given, again = body.get("finding"), body.get("context"), body.get("again")
        if sum(v is not None for v in (origin, given, again)) > 1:
            raise Refused("invalid_finding")
        if again is not None:
            again = orchestrator.atom_ids([again])[0]
            origin, given = asked(conn, registry, owner, login, again)
        if origin is not None:
            selected = resolve_finding(conn, registry, owner, login, origin)
            src = selected["finding"]["evidence"]
            if not src:
                raise Refused("insufficient_evidence")
            context = {
                "scope": {"atoms": sorted({s["atom"] for s in src}), "crystals": sorted({s["crystal"] for s in src})},
                "sources": src,
                "message": topic,
            }
            origin = {**origin, "fingerprint": selected["fingerprint"]}
        else:
            context = jobs.normalized(given)
            context["message"] = topic
        if (
            not isinstance(context.get("sources"), list)
            or not isinstance(context.get("documents", []), list)
            or len(context.get("documents", [])) > 16
        ):
            raise Refused("invalid_context")
        if not context["sources"] and context.get("documents"):
            if context["scope"] != {"atoms": [], "crystals": []}:
                raise Refused("invalid_scope")
            # Delegate exactly one already-visible witness per selected version. Only file text is passed to the model.
            witnesses = {}
            with scope.operation(conn, owner.partition("/")[2]):
                for doc in context["documents"]:
                    if (
                        not isinstance(doc, dict)
                        or set(doc) != {"object", "version"}
                        or type(doc["version"]) is not int
                    ):
                        raise Refused("invalid_document")
                    oid = orchestrator.atom_ids([doc["object"]])[0]
                    row = conn.execute(
                        "SELECT a.id,a.crystal FROM atom a JOIN atom_current r ON r.atom_id=a.id WHERE (EXISTS "
                        "(SELECT 1 FROM source s WHERE s.atom_revision_id=r.id AND s.object_id=%s AND s.object_version=%s) "
                        "OR r.payload->'attachments' @> %s) AND " + visibility.sql("a") + " ORDER BY a.id LIMIT 1",
                        (oid, doc["version"], Jsonb([{"object": "obj:" + oid, "object_version": doc["version"]}])),
                    ).fetchone()
                    if not row:
                        raise Refused("source_unavailable", 403)
                    witnesses[str(row[0])] = str(row[1])
            context["scope"] = {"atoms": sorted(witnesses), "crystals": sorted(set(witnesses.values()))}
        with registry.boundary(conn, owner, context) as epoch:
            snap = context_snapshot(conn, owner, context)
        url, dynamic = body.get("url", ""), body.get("dynamic", False)
        if not isinstance(url, str) or type(dynamic) is not bool or (dynamic and not url):
            raise Refused("invalid_url")
        if dynamic and browser.isolation_available() is not True:
            raise Refused("browser_isolation_unavailable", 409)
        settings = policy(conn, owner)
        if url:
            browser.origin(url, settings)
        if words:
            browser.origin(browser.SEARCH_ENDPOINT, settings)
        if not any((context["sources"], context.get("documents"), words, url)):
            raise Refused("clarify_scope")
        spec = dict(
            context=context,
            thread=thread,
            origin=origin,
            epoch=epoch,
            sources=jobs.digest(snap),
            words=words,
            cost=cost,
            action=body["action"],
            url=url,
            dynamic=dynamic,
            browser_generation=settings["generation"] if words or url else None,
            **({"again": again} if again else {}),
        )
        grounds = jobs.digest(origin or [topic, context["scope"], spec["sources"]])
        spec["grounds"] = grounds
        fp = jobs.digest(spec)
        offer, status = conn.execute(
            "INSERT INTO catalyst_research_offer(id,owner,login,fingerprint,spec) VALUES (%s,%s,%s,%s,%s) "
            "ON CONFLICT(owner,login,fingerprint) DO UPDATE SET expires_at=excluded.expires_at RETURNING id,status",
            (uuid7(), owner, login, fp, Jsonb(spec)),
        ).fetchone()
        if conn.execute(
            "SELECT 1 FROM catalyst_research_offer WHERE owner=%s AND login=%s AND status='skipped' "
            "AND spec->>'grounds'=%s",
            (owner, login, grounds),
        ).fetchone():
            status = "skipped"
        elif (
            status == "offered"
            and conn.execute(
                "SELECT 1 FROM catalyst_research_grant WHERE owner=%s AND fingerprint=%s AND expires_at>now()",
                (owner, fp),
            ).fetchone()
        ):
            status = "permitted"
        return {
            "id": str(offer),
            "sources": context["sources"],
            "documents": context.get("documents", []),
            "fingerprint": fp,
            "status": status,
            "topic": topic,
            "words": words,
            "cost": cost,
            "url": url,
            "dynamic": dynamic,
            "action": body["action"],
        }


def context_snapshot(conn, owner, ctx):
    if not ctx.get("sources") and ctx.get("documents"):
        if (
            set(ctx) - {"message", "scope", "sources", "documents", "drafts", "mentions", "edges"}
            or any(ctx.get(k) for k in ("drafts", "mentions", "edges"))
            or len(ctx["documents"]) > 16
        ):
            raise Refused("invalid_document")
        docs = []
        for doc in ctx["documents"]:
            if not isinstance(doc, dict) or set(doc) != {"object", "version"} or type(doc["version"]) is not int:
                raise Refused("invalid_document")
            oid = orchestrator.atom_ids([doc["object"]])[0]
            row = conn.execute(
                "SELECT v.digest FROM object_version v WHERE object_id=%s AND n=%s AND "
                + visibility.object_sql("v.object_id", "v.n"),
                (oid, doc["version"]),
            ).fetchone()
            if not row:
                raise Refused("source_unavailable", 403)
            docs.append({**doc, "digest": row[0]})
        witnesses = orchestrator.projection(conn, ctx["scope"]["atoms"], "en")
        return {
            "scope": ctx["scope"],
            "revision": {"witnesses": {key: r[1] for key, r in witnesses.items()}},
            "inputs": {"sources": [], "message": ctx["message"], "documents": docs},
            "tools": [],
        }
    if not ctx.get("sources") and ctx.get("scope") == {"atoms": [], "crystals": []} and not ctx.get("documents"):
        # Empty selection means zero vault context; only the owner's research question is released.
        if set(ctx) - {"message", "scope", "sources", "documents", "drafts", "mentions", "edges"} or any(
            ctx.get(k) for k in ("drafts", "mentions", "edges")
        ):
            raise Refused("invalid_context")
        return {
            "scope": ctx["scope"],
            "revision": {},
            "inputs": {"sources": [], "message": ctx["message"], "documents": []},
            "tools": [],
        }
    return orchestrator.resolve(conn, owner, ctx)


def card_for(conn, store, docs, url: str, *, agent: str, crystal) -> str | None:
    """A source of a research with a DOI or an address points to a document card (literature 11.5, П11.6): the card of
    the crystal with the same trusted key or the same address, else a new card «Без файла» made for it, origin of the
    person who saves the finding. Not a DOI, arXiv id, ISBN or address — None. The net is not asked."""
    from .. import api, cards, cards_fill
    got = cards_fill.parse_identifier(url)
    if got is None:
        return None
    field, value, kind = got
    if kind:
        key = {"doi": cards.doi, "arxiv": cards.arxiv, "isbn": cards.isbn13}[kind](value)
        row = conn.execute(
            "SELECT a.id FROM card_key k JOIN atom a ON a.id = k.atom_id WHERE k.kind = %s AND k.value = %s "
            "AND k.trusted AND a.crystal = %s AND a.status <> ALL(%s) ORDER BY a.id LIMIT 1",
            (kind, key, crystal, list(cards.RETIRED))).fetchone()
        there = row[0] if row is not None else None
    else:
        there = cards_fill.by_address(conn, value, crystal)
    if there is not None:
        return f"atm:{there}"
    body = {"kind": "document", "label": {"ru": value}, "bib": {"type": "document", field: value}}
    try:
        result = api.submit(conn, store, docs, agent=agent, proposals=[{"target": "atom", "payload": body}],
                            crystal=crystal, reason="A card for a source of a Catalyst research")
    except api.CheckRejected:
        return None                                # the source stays a plain address, as before
    return f"atm:{result['records'][0]['record_id']}"


def selected(conn, registry, owner, login, spec):
    if spec["origin"]:
        f = spec["origin"]
        origin = {k: v for k, v in f.items() if k != "fingerprint"}
        if resolve_finding(conn, registry, owner, login, origin)["fingerprint"] != f["fingerprint"]:
            raise Refused("selection_changed", 409)


def decide(conn, registry, owner, login, body):
    if set(body) != {"id", "fingerprint", "decision", "client_key"} or body["decision"] not in (
        "once",
        "skip",
        "permit_day",
        "revoke",
        "auto",
    ):
        raise Refused("invalid_decision")
    offer = orchestrator.atom_ids([body["id"]])[0]
    client = jobs.key(body["client_key"])
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,5301))", (owner,))
        row = conn.execute(
            "SELECT spec,status,expires_at>now(),client_key,receipt FROM catalyst_research_offer "
            "WHERE owner=%s AND login=%s AND id=%s AND fingerprint=%s FOR UPDATE",
            (owner, login, offer, body["fingerprint"]),
        ).fetchone()
        if not row:
            raise Refused("proposal_changed", 409)
        spec, status, live, key, receipt = row
        action, fp = body["decision"], body["fingerprint"]
        if action == "revoke":
            conn.execute("DELETE FROM catalyst_research_grant WHERE owner=%s AND fingerprint=%s", (owner, fp))
            return {"status": "revoked"}
        selected(conn, registry, owner, login, spec)
        if status == "started":
            if key == client:
                jobs.inspect(conn, registry, owner, receipt["id"])
                return receipt
            job = conn.execute("SELECT state FROM catalyst_job WHERE id=%s", (receipt["id"],)).fetchone()
            # a new press asks the same question again once its research is over
            if action != "once" or (job and job[0] not in jobs.TERMINAL):
                raise Refused("already_started", 409)
        # «once» is a press of the person: an earlier skip holds back only what starts by itself
        if (
            not live
            or action != "once"
            and conn.execute(
                "SELECT 1 FROM catalyst_research_offer WHERE owner=%s AND login=%s AND "
                "status='skipped' AND spec->>'grounds'=%s",
                (owner, login, spec["grounds"]),
            ).fetchone()
        ):
            raise Refused("proposal_expired", 409)
        if action == "skip":
            conn.execute("UPDATE catalyst_research_offer SET status='skipped' WHERE id=%s", (offer,))
            return {"status": "skipped"}
        if action == "permit_day":
            conn.execute(
                "INSERT INTO catalyst_research_grant VALUES (%s,%s,now()+interval '1 day') ON CONFLICT "
                "(owner,fingerprint) DO UPDATE SET expires_at=excluded.expires_at",
                (owner, fp),
            )
            return {"status": "permitted"}
        grants = {
            r[0]
            for r in conn.execute(
                "SELECT fingerprint FROM catalyst_research_grant WHERE owner=%s "
                "AND fingerprint=%s AND expires_at>now() FOR SHARE",
                (owner, fp),
            )
        }
        if not research_allowed(fp, fp if action == "once" else None, grants):
            raise Refused("consent_required", 403)
        conn.execute("UPDATE catalyst_research_offer SET status='starting' WHERE id=%s", (offer,))
        result = dialogue.start(
            conn,
            registry,
            owner,
            login,
            {
                "intent": "research",
                "client_key": dialogue.linked(spec["again"], client) if spec.get("again") else client,
                "thread": spec["thread"],
                "context": {**spec["context"], "offer": offer},
            },
            limits={"cost": spec["cost"]},
        )
        conn.execute(
            "UPDATE catalyst_research_offer SET status='started',client_key=%s,receipt=%s WHERE id=%s",
            (client, Jsonb(result), offer),
        )
        return result


def recheck_origin(conn, registry, row):
    source = conn.execute(
        "SELECT spec,login FROM catalyst_research_offer WHERE id=%s AND owner=%s",
        (row["context"]["offer"], row["owner"]),
    ).fetchone()
    if not source:
        raise Refused("consent_required", 403)
    selected(conn, registry, row["owner"], source[1], source[0])


def require_start(conn, owner, context):
    offer = orchestrator.atom_ids([context.get("offer")])[0]
    if not conn.execute(
        "SELECT 1 FROM catalyst_research_offer WHERE id=%s AND owner=%s AND status='starting'", (offer, owner)
    ).fetchone():
        raise Refused("consent_required", 403)


def register(registry, *, connections=tariffs.candidates, store=None):
    def resolve(conn, owner, ctx):
        offer = orchestrator.atom_ids([ctx.get("offer")])[0]
        row = conn.execute(
            "SELECT spec FROM catalyst_research_offer WHERE id=%s AND owner=%s AND status IN ('starting','started')",
            (offer, owner),
        ).fetchone()
        if not row or {**row[0]["context"], "offer": offer} != ctx:
            raise Refused("consent_required", 403)
        spec = row[0]
        snap = context_snapshot(conn, owner, spec["context"])
        if jobs.digest(snap) != spec["sources"]:
            raise Refused("selection_changed", 409)
        chosen = connections(conn)
        snap["revision"].update(
            connections=[asdict(c) for c in chosen], tariff=tariffs.VERSION, consent_epoch=spec["epoch"]
        )
        from .scope import current_step

        if current_step().epoch != spec["epoch"]:
            raise Refused("scope_changed", 403)
        if spec["browser_generation"] is not None and policy(conn, owner)["generation"] != spec["browser_generation"]:
            # the consent named these browser rules: the research ends, it is not planned again. Checked last, so
            # this code says that nothing else changed (a step under way may still store its answer)
            raise Refused("browser_policy_changed", 409)
        snap["inputs"].update(
            words=spec["words"],
            url=spec["url"],
            dynamic=spec["dynamic"],
            action=spec["action"],
            browser_generation=spec["browser_generation"],
        )
        snap["tools"] = ["read_research_sources"]
        # whole records cut to the budget as in a question (orchestrator.fitted), after the consent check above, so
        # the consent still names the selection as chosen
        from . import resources
        from .team import runtime

        own = runtime.room(conn, owner)
        instructions = [registry.steps[k].instruction + own for k in ("dialectician", "research_review")]
        inputs, cut = orchestrator.fit(snap["inputs"], orchestrator.budget(resources.settings(conn, owner), chosen,
                                                                           instructions))
        if cut:
            snap["inputs"] = {**inputs, "cut": cut}
        return snap

    def read(conn, owner, snap, args):
        if args:
            raise Refused("invalid_arguments")
        inputs = snap["inputs"]

        def rules():
            settings = policy(conn, owner)
            if settings["generation"] != inputs["browser_generation"]:
                raise Refused("browser_policy_changed", 409)
            return settings

        hits = browser.search(inputs["words"], rules) if inputs["words"] else []
        if inputs["url"]:
            doc = browser.fetch(inputs["url"], rules, dynamic=inputs["dynamic"])
            hits.append({**doc, "text": doc["text"][:1800]})
        for doc in inputs["documents"]:
            if store is None:
                raise Refused("document_unavailable", 409)
            try:
                pages = objects.text(conn, store, doc["object"], doc["version"])
            except (StoreError, OSError):
                raise Refused("source_unavailable", 409) from None      # файла здесь нет (рецензия readers-11)
            for page_no, page in enumerate((pages or [])[:3], 1):
                if private.marked(page):
                    raise Refused("source_unavailable", 403)
                hits.append({**doc, "text": page[:1800], "page": page_no})
        if sum(len(hit["text"]) for hit in hits) > 16000:
            raise Refused("input_limit")
        return {"bibliography": hits}

    def review(envelope):
        raw = envelope.generate()
        result = evidence.checked(raw, envelope.inputs["sources"])
        rows = result["findings"]
        if len(rows) != 1:
            raise Refused("one_review_required")
        sources = envelope.parents["verified"]["bibliography"]
        original = json.loads(raw)["findings"][0]
        refs = original.get("citations", [])
        if not isinstance(refs, list) or len(refs) > len(sources):
            raise Refused("invalid_citations")
        checked = []
        for ref in refs:
            if not isinstance(ref, dict) or type(ref.get("index")) is not int or not 0 <= ref["index"] < len(sources):
                raise Refused("invalid_citations")
            item, quote = sources[ref["index"]], ref.get("quote")
            from .citations import locate

            if not isinstance(quote, str) or locate(item["text"], quote, "", "") is None:
                raise Refused("unverified_citation")
            offset = item["text"].index(quote)
            checked.append(
                {
                    **{k: v for k, v in item.items() if k != "text"},
                    "quote": quote,
                    "prefix": item["text"][max(0, offset - 40) : offset],
                    "suffix": item["text"][offset + len(quote) : offset + len(quote) + 40],
                }
            )
        f = rows[0]
        if checked and not original["evidence"]:
            f.update(unverified=False, status=evidence.status(original["status"]))
        if f["status"] == "reviewed":  # reserved for earlier answers checked by the service
            f["status"] = "uncertain"
        references = [
            f"“{cite['quote']}” · atm:{cite['atom']} · v{cite['number']} [{cite['start']},{cite['end']})"
            for cite in f["evidence"]
        ]
        for cite in checked:
            location = cite.get("url") or f"obj:{cite['object']} · v{cite['version']} · p.{cite['page']}"
            references.append(f"“{cite['quote']}” · {cite.get('author', '')} {location}")
        f.update(
            citations=checked,
            research=True,
            claim="\n\n".join(filter(None, [f["claim"], f["alternative"], f["limitations"], "\n".join(references)])),
        )
        if envelope.inputs.get("cut"):        # a record sent only in part says so, as in a question
            result["cut"] = envelope.inputs["cut"]
        return Outcome(result, partial=f["unverified"])

    def verify_sources(envelope):
        items = envelope.parents["literature"]["bibliography"]
        verified = []
        for source in items:
            text = source["text"]
            if not text.strip() or private.marked(text):
                continue
            if registry.verify_research_source is not None and not registry.verify_research_source(dict(source)):
                continue
            verified.append(source)
        return Outcome({"bibliography": verified}, 0, 0, 0)

    registry.register_step(
        "research_verify", StepType("verifier", "Check the selected texts before review.", frozenset(), verify_sources)
    )
    registry.register_operation("read_research_sources", read)
    registry.register_step(
        "research_sources",
        StepType(
            "researcher",
            "Read only the approved literature.",
            frozenset({"read_research_sources"}),
            lambda e: Outcome(e.call("read_research_sources", {}), 0, 0, 0),
        ),
    )
    instruction = files("amemo.catalyst").joinpath("roles", "researcher.md").read_text(encoding="utf-8")
    registry.register_step(
        "research_review", StepType("reviewer", instruction + "\n" + evidence.STATUS, frozenset(), review)
    )
    registry.dynamic_connections["research_review"] = connections
    registry.register_dialogue_intent(
        "research",
        lambda snap: [
            Step("literature", "research_sources"),
            Step("critique", "dialectician"),
            Step("verified", "research_verify", ("literature",)),
            Step("review", "research_review", ("verified", "critique"), ("critique",)),
        ],
        resolve=resolve,
    )
