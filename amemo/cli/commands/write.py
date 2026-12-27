"""Запись: submit пакета, очередь проверки (review), папки (folders) — операции api, права — как у службы.

Файл submit — то же тело, что у POST /submit: {proposals, links?, reason?}; «-» — читать stdin. Отказ проверки —
код 5 и отчёт (замечания с местом). Модель не создаёт, не удаляет и не переименовывает папки и решает в очереди
только semantic — это проверяет api, у CLI своих правил нет.
"""
from __future__ import annotations

import json
import sys
from contextlib import nullcontext
from pathlib import Path

from ..errors import USAGE, CliError
from . import add, group

NO_FOLDER = "-"                     # «без папки» в move, как в контракте


def register(sub, shared) -> None:
    p = add(sub, shared, "submit", "Submit proposals with optional links and a reason (POST /submit format)", run_submit)
    p.add_argument("file", metavar="FILE.json", help="Read the batch from FILE.json or use '-' for stdin")
    p = add(sub, shared, "revert", "Revert an entire changeset (person only)", run_revert)
    p.add_argument("changeset", metavar="CHANGESET", help="Changeset ID from the submit result or change history")
    p.add_argument("--reason", help="Reason for reverting the changeset")

    _, review = group(sub, shared, "review", "Manage the review queue")
    p = add(review, shared, "list", "List review items", run_review_list)
    p.add_argument("--state", help="queued, claimed, done, obsolete")
    p.add_argument("--reason", help="Filter by reason (e.g. semantic, edit)")
    p.add_argument("--record", help="Filter by record reference (atm: or ent:) or UUID")
    p.add_argument("--limit", type=int, help="Maximum number of items (default 100, maximum 500)")
    p = add(review, shared, "claim", "Claim items this agent can resolve", run_review_claim)
    p.add_argument("--reason", action="append", help="Filter by reason. Repeat to include multiple reasons")
    p.add_argument("--limit", type=int, help="Maximum number of items (default 1)")
    p = add(review, shared, "release", "Return a claimed item to the queue", run_review_release)
    p.add_argument("item", metavar="ID", help="Review item ID")
    p = add(review, shared, "resolve", "Resolve a review item", run_review_resolve)
    p.add_argument("item", metavar="ID", help="Review item ID")
    p.add_argument("outcome", metavar="OUTCOME", help="confirmed or refuted (models can also use partial or uncertain)")
    p.add_argument("--confidence", type=float, help="Confidence from 0 to 1 (required for models)")
    p.add_argument("--note", help="Explanation of the decision")
    p = add(review, shared, "stats", "Show review queue statistics", run_review_stats)
    p.add_argument("--days", type=int, help="Reporting window in days (default 7)")

    folders, inner = group(sub, shared, "folders", "Manage folders and move records")
    folders.set_defaults(run=run_folders_tree)          # amemo folders — дерево
    add(inner, shared, "tree", "Show the folder tree with record counts", run_folders_tree)
    p = add(inner, shared, "create", "Create a folder (person only)", run_folders_create)
    p.add_argument("path", metavar="PATH")
    p = add(inner, shared, "delete", "Delete an empty folder (person only)", run_folders_delete)
    p.add_argument("path", metavar="PATH")
    p = add(inner, shared, "rename", "Rename a folder with its subfolders and records (person only)",
            run_folders_rename)
    p.add_argument("path", metavar="PATH")
    p.add_argument("new_path", metavar="NEW_PATH")
    p = add(inner, shared, "move", "Move a record to a folder or use '-' to unfile it", run_folders_move)
    p.add_argument("ref", metavar="REF", help="Record reference (atm: or ent:) or search text")
    p.add_argument("folder", metavar="FOLDER")


# --- submit ---

def _read_json(name: str) -> dict:
    if name == "-":
        raw, where = sys.stdin.read(), "stdin"
    else:
        raw, where = Path(name).read_text(encoding="utf-8"), name
    try:
        body = json.loads(raw)
    except ValueError as e:
        raise CliError(f"{where}: not JSON: {e}", exit=USAGE, code="bad_file") from None
    if not isinstance(body, dict):
        raise CliError(f"{where}: an object {{proposals, links?, reason?}} is required, like the body of POST /submit", exit=USAGE,
                       code="bad_file")
    unknown = sorted(set(body) - {"proposals", "links", "reason"})
    if unknown:
        raise CliError(f"{where}: unknown fields {', '.join(unknown)}; allowed are proposals, links, reason",
                       exit=USAGE, code="bad_file")
    return body


def run_submit(ctx, args) -> int:
    from ... import api, rights
    from ...check import level1

    body = _read_json(args.file)
    conn = ctx.connect()
    capture = nullcontext({}) if ctx.json else level1.console_rule_messages()
    with capture as messages, rights.held(conn, ctx.settings.agent):
        try:
            result = api.submit(conn, ctx.store(), ctx.settings.docs, agent=ctx.agent, proposals=body.get("proposals"),
                                links=body.get("links"), reason=body.get("reason"), provider=ctx.provider(),
                                outside=True, tidy=True)
        except api.CheckRejected as err:
            if not messages:
                raise
            issues = [{**issue, "message": messages.get(i, issue["message"])} for i, issue in enumerate(err.issues)]
            count = sum(issue["severity"] == "violation" for issue in issues)
            raise api.CheckRejected(f"the automatic check rejected the batch, errors: {count}",
                                    changeset_id=err.changeset_id, issues=issues, warnings=err.warnings) from None
    ctx.emit(result, submit_text)
    return 0


def submit_text(result: dict) -> str:
    lines = [f"Changeset {result['changeset_id']}  Records written: {len(result['records'])}"
             + ("" if result["complete"] else " (check incomplete)")]
    for rec in result["records"]:
        mark = "new" if rec["created"] else "revision"
        lines.append(f"  {rec['label']} → {rec['ref']}  {rec['status']}  ({mark})")
    for item in result["queued"]:
        lines.append(f"  Queued for review: {item['reason']}  {item['ref']}  item {item['id']}")
    for warning in result["warnings"]:
        where = ": ".join(filter(None, (warning["ref"], warning["path"])))
        lines.append(f"  Warning {warning['code']}  {where} — {warning['message']}")
    return "\n".join(lines)


# --- очередь ---

def _item_line(item: dict) -> str:
    label = item.get("label") or item["ref"]
    return f"{item['id']}  {item['reason']}  {item['state']}  {label}  ({item['ref']})"


def run_review_list(ctx, args) -> int:
    from ... import api

    items = api.review_items(ctx.connect(), state=args.state, reason=args.reason, record=args.record,
                             limit=args.limit)
    ctx.emit(items, lambda found: "\n".join(_item_line(i) for i in found) or "No review items.")
    return 0


def run_review_claim(ctx, args) -> int:
    from ... import api

    items = api.review_claim(ctx.connect(), agent=ctx.agent, reasons=args.reason, limit=args.limit)

    def text(found):
        if not found:
            return "No review items available for this agent."
        return "\n".join(f"{_item_line(i)}  until {i['claimed_until']}" for i in found)
    ctx.emit(items, text)
    return 0


def run_review_release(ctx, args) -> int:
    from ... import api

    done = api.review_release(ctx.connect(), args.item, agent=ctx.agent)
    ctx.emit(done, f"Returned item {done['id']} to the queue.")
    return 0


def run_review_resolve(ctx, args) -> int:
    from ... import api, rights

    conn = ctx.connect()
    with rights.held(conn, ctx.settings.agent):
        done = api.review_resolve(conn, args.item, agent=ctx.agent, outcome=args.outcome, note=args.note,
                                  confidence=args.confidence)
    text = f"Resolved. Record status: {done['status']}"
    if done["queued"]:
        text += f". New review items: {', '.join(done['queued'])}"
    ctx.emit(done, text)
    return 0


def run_review_stats(ctx, args) -> int:
    from ... import api

    ctx.emit(api.review_stats(ctx.connect(), days=args.days))
    return 0


# --- папки ---

def tree_text(tree: dict) -> str:
    lines = []

    def walk(nodes, depth):
        for node in nodes:
            lines.append(f"{'  ' * depth}{node['name']}  ({node['count']})")
            walk(node["children"], depth + 1)
    walk(tree["folders"], 0)
    lines.append(f"Unfiled: {tree['unfiled']}  Total records: {tree['total']}")
    return "\n".join(lines)


def run_folders_tree(ctx, args) -> int:
    from ... import api

    ctx.emit(api.folder_tree(ctx.connect()), tree_text)
    return 0


def run_revert(ctx, args) -> int:
    from ... import api

    done = api.revert_changeset(ctx.connect(), args.changeset, agent=ctx.agent, reason=args.reason)
    lines = [f"Reverted changeset {done['reverted']} in {done['changeset_id']}: retired {len(done['retired'])}, "
             f"restored {len(done['restored'])}, declined {len(done['declined'])}, links {done['links']}"]
    lines += [f"  Skipped {s['ref']}: {s['why']}" for s in done["skipped"]]
    ctx.emit(done, "\n".join(lines))
    return 0


def run_folders_create(ctx, args) -> int:
    from ... import api

    made = api.folder_create(ctx.connect(), args.path, agent=ctx.agent)
    ctx.emit(made, f"Created folder: {made['path']}")
    return 0


def run_folders_delete(ctx, args) -> int:
    from ... import api

    api.folder_delete(ctx.connect(), args.path, agent=ctx.agent)
    ctx.emit({"path": args.path, "deleted": True}, f"Deleted folder: {args.path}")
    return 0


def run_folders_rename(ctx, args) -> int:
    from ... import api

    done = api.folder_rename(ctx.connect(), args.path, args.new_path, agent=ctx.agent)
    ctx.emit(done, lambda d: f"Renamed folder: {d['from']} → {d['to']}" if "from" in d else None)
    return 0


def run_folders_move(ctx, args) -> int:
    from ... import api, rights

    conn = ctx.connect()
    folder = None if args.folder == NO_FOLDER else args.folder
    with rights.held(conn, ctx.settings.agent):
        moved = api.record_folder(conn, api.pick(conn, args.ref), folder, agent=ctx.agent)
    ctx.emit(moved, f"{moved['label']} ({moved['ref']}) → {moved.get('folder') or 'Unfiled'}")
    return 0
