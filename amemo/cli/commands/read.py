"""Чтение: search (шаг 1), timeline (шаг 2), get (шаг 3), card — операции api, как у HTTP.

Явный `amemo search` пишет строку в журнал запросов (amemo/journal.py), как /search службы; --json на это не влияет.
REF у timeline, get и card — ссылка atm:/ent: или текст: текст ищется лексически (api.pick) и без явного лидера
даёт код 3 со списком кандидатов.
"""
from __future__ import annotations

import time

from . import add

SNIPPET = 160                       # знаков сниппета в текстовом выводе


def register(sub, options) -> None:
    p = add(sub, options, "search", "Step 1: find records by code, full text or semantic similarity.", run_search)
    p.add_argument("query", nargs="+", metavar="QUERY", help="text or code to search for")
    p.add_argument("--kind", action="append", help="filter by atom kind (repeatable)")
    p.add_argument("--class", dest="entity_class", action="append", help="deprecated: the same as --kind")
    p.add_argument("--status", action="append", help="filter by status (repeatable)")
    p.add_argument("--target", choices=("atom", "entity"),
                   help="deprecated: entity returns only records of object kinds (project, document, …)")
    p.add_argument("--limit", type=int, help="maximum results (1–100, default 10)")
    p.add_argument("--about", metavar="atm:…", help="find records about this record or its parts")
    p.add_argument("--author", action="append", metavar="WHO",
                   help="whose records (repeatable): mine (the person of the crystal), agents (models and agents "
                        "except Catalyst), keeper (Catalyst), others (other people and unknown authors) "
                        "or the id of a writer, such as person:anna; default: all")

    p = add(sub, options, "timeline", "Step 2: show recent events and links for a record.", run_timeline)
    p.add_argument("ref", metavar="REF", help="an atm: reference (ent: still resolves), or search text")
    p.add_argument("--limit", type=int, help="maximum recent events (default 10)")

    p = add(sub, options, "get", "Step 3: read full records, including sources and open review items.", run_get)
    p.add_argument("refs", nargs="+", metavar="REF", help="atm: references (ent: still resolves), or search text")

    p = add(sub, options, "card", "Show the properties of a record by the profile of its kind.", run_card)
    p.add_argument("ref", metavar="REF", help="an atm: reference or search text (searched among object kinds)")
    p.add_argument("--no-ancestors", action="store_true", help="omit ancestor information")


def run_search(ctx, args) -> int:
    from ... import api, journal, private

    query = " ".join(args.query)
    conn = ctx.connect()
    started = time.monotonic()
    result = api.search(conn, query, agent=ctx.agent, kind=args.kind, status=args.status,
                        entity_class=args.entity_class, target=args.target, limit=args.limit,
                        provider=ctx.provider(), about=args.about, author=args.author, owner=ctx.settings.agent)
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    journal.record(ctx.settings.query_log, recipe=result["recipe"], query=private.strip(query), agent=ctx.agent,
                   base_id=row[0] if row else None, count=len(result["items"]),
                   duration_ms=(time.monotonic() - started) * 1000, retrieval_id=result["retrieval_id"])
    ctx.emit(result, search_text)
    return 0


def _kind(item: dict) -> str:
    kind = item.get("kind") or item.get("kind_or_class")
    return f"  [{kind}]" if kind else ""


def _short(text, limit: int = SNIPPET) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[:limit - 1] + "…"


def search_text(result: dict) -> str:
    items = result["items"]
    if not items:
        lines = ["No matches."]
    else:
        lines = []
        for n, item in enumerate(items, 1):
            lines.append(f"{n}. {item['label']}{_kind(item)}  {item['status']}")
            snippet = _short(item.get("snippet"))
            lines.append(f"   {item['ref']}" + (f" — {snippet}" if snippet else ""))
    footer = f"Results: {len(items)}"
    if result.get("semantic") != "used":
        footer += "; semantic search not used"
    if result.get("retrieval_id"):
        footer += f"; retrieval_id: {result['retrieval_id']}"
    return "\n".join(lines + [footer])


def run_timeline(ctx, args) -> int:
    from ... import api

    conn = ctx.connect()
    ctx.emit(api.timeline(conn, api.pick(conn, args.ref), limit=args.limit), timeline_text)
    return 0


def timeline_text(view: dict) -> str:
    rec = view["record"]
    lines = [f"{rec['label']}{_kind(rec)}  {rec['status']}  ({rec['ref']})"]
    if rec.get("folder"):
        lines.append(f"Folder: {rec['folder']}")
    events = view["events"]
    lines.append(f"Events (latest {len(events)} of {view['total_events']}):")
    for event in events:
        detail = ""
        if event["type"] == "status":
            detail = event["status"]
            if event.get("reason"):
                detail += f" — {event['reason']}"
        elif event["type"] == "folder":
            detail = f"{event.get('from') or '—'} → {event.get('to') or '—'}"
        elif event["type"] == "revision":
            detail = str(event["revision"])
        elif event["type"] == "review":
            detail = f"revision {event['revision']} — {event['review_state']}"
        elif event["type"] in ("link_created", "link_retired"):
            detail = f"{event['rel']}  {event['src']} → {event['dst']}"
        lines.append(f"  {event['at']}  {event['type']}  {event.get('agent') or ''}  {detail}".rstrip())
    if view["links"]:
        lines.append("Links:")
        for link in view["links"]:
            arrow = "→" if link["direction"] == "out" else "←"
            other = link["other"]
            lines.append(f"  {arrow} {link['rel']}  {other['label']}  ({other['ref']})")
    return "\n".join(lines)


def run_get(ctx, args) -> int:
    from ... import api

    conn = ctx.connect()
    views = [api.record(conn, api.pick(conn, ref)) for ref in args.refs]
    ctx.emit(views, lambda found: "\n\n".join(record_text(view) for view in found))
    return 0


def _lang(value) -> str | None:
    """Текст LangString на языке вызова (--lang, AMEMO_LANG) с заменой на другой слот; строка — как есть."""
    from ... import lang

    return lang.pick(value, lang.current())


def record_text(view: dict) -> str:
    from ... import lang, search

    payload = view["payload"]
    label = _lang(payload.get("label")) or view["ref"]
    kind = payload.get("kind") or payload.get("entity_class")
    lines = [f"{label}" + (f"  [{kind}]" if kind else "") + f"  {view['status']}",
             f"{view['ref']}  revision {view['revision']}, {view['recorded_at']}, {view['agent']}"]
    if view.get("folder"):
        lines.append(f"Folder: {view['folder']}")
    if view["about"]:
        lines.append("About: " + "; ".join(f"{a['label']} ({a['ref']})" for a in view["about"]))
    summary = _lang(payload.get("summary_plain")) or _lang(payload.get("summary"))
    text = search.main_text(payload, lang.current())
    said = (label, text, *(_lang(payload.get(field)) or "" for field in ("body", "description")))
    if summary and not any(search.same_text(summary, words) for words in said):
        lines.append(summary)
    if text:
        lines.append(text)
    for source in view["sources"]:
        name = source.get("object_name") or source["object"]
        quote = _short(source.get("quote"), 120)
        verdict = source.get("verdict") or "unchecked"
        lines.append(f"  Source: {name} (version {source['object_version']}, {verdict})"
                     + (f" — «{quote}»" if quote else ""))
    for item in view["open_items"]:
        lines.append(f"  Pending review: {item['reason']} {item['state']}  {item['id']}")
    if view.get("usefulness") is not None:
        lines.append(f"Usefulness: {view['usefulness']}")
    return "\n".join(lines)


def run_card(ctx, args) -> int:
    from ... import api

    conn = ctx.connect()
    card = api.card(conn, api.pick(conn, args.ref, target="entity"), ancestors=not args.no_ancestors)
    ctx.emit(card, card_text)
    return 0


def card_text(card: dict) -> str:
    entity = card["entity"]
    lines = [f"{entity['label']}  [{entity.get('kind') or entity['entity_class']}]  ({entity['ref']})"]
    if card.get("ancestors"):
        lines.append("Part of: " + " / ".join(a["label"] for a in card["ancestors"]))
    for field in card["fields"]:
        name = field.get("label") or field["property"]
        value = field.get("value")
        if isinstance(value, dict):
            value = " ".join(str(value[k]) for k in ("value", "unit", "text") if value.get(k) is not None) or value
        shown = "—" if value is None else value
        mark = "*" if field.get("required") else " "
        lines.append(f" {mark}{name}: {shown}  ({field['state']})")
    return "\n".join(lines)
