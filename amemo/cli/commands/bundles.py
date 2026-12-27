"""Подборки локально, без службы: export, inspect, import — те же операции api, что у /bundles/*.

export кладёт подборку в AMEMO_STATE (api.bundle_export: отбор, антология, предел места), переносит zip (и отчёт
антологии рядом, .html) в указанный файл и убирает папку состояния. import копирует zip в загрузку AMEMO_STATE
(api.upload_finish — те же проверки архива), зовёт api.bundle_import и убирает загрузку: по умолчанию — пробный
импорт (план без записи), настоящий — --apply, и только человек. Владелец подборок CLI — агент команды.
"""
from __future__ import annotations

import shutil
from pathlib import Path

from ..errors import USAGE, CliError
from . import add


def register(sub, shared) -> None:
    p = add(sub, shared, "export", "Export a bundle to a zip file.", run_export)
    p.add_argument("out", metavar="FILE.zip", help="new file for the bundle (must not already exist)")
    p.add_argument("--crystal", action="append", metavar="ID", help="only this crystal (repeatable)")
    p.add_argument("--tag", action="append", help="filter by tag (repeatable: any of them)")
    p.add_argument("--all-tags", action="store_true", help="only records with every --tag")
    p.add_argument("--project", action="append", help="filter by project (atm:…, repeatable: any of them)")
    p.add_argument("--kind", action="append", help="filter by atom kind")
    p.add_argument("--class", dest="entity_class", action="append", help="deprecated: the same as --kind")
    p.add_argument("--ref", action="append", help="include a record by its atm: reference (ent: still resolves)")
    p.add_argument("--author", action="append", metavar="WHO",
                   help="only these authors: the values of amemo search --author (repeatable)")
    p.add_argument("--status", action="append", help="filter by status (default: all except rejected)")
    p.add_argument("--since", help="include records changed since this ISO 8601 timestamp (with time zone)")
    p.add_argument("--include-private", action="store_true", help="include records marked private")
    p.add_argument("--leave-out", action="store_true",
                   help="leave out records that refer to private or rejected ones instead of refusing")
    p.add_argument("--with-files", action="store_true", help="include copies of object files")
    p.add_argument("--with-packs", action="store_true", help="include ontology packs")
    p.add_argument("--anthology", action="store_true", help="create an anthology with an HTML report")
    p.add_argument("--title", help="title of the anthology")

    p = add(sub, shared, "inspect", "Check a bundle zip file without a database connection.", run_inspect)
    p.add_argument("file", metavar="FILE.zip")

    p = add(sub, shared, "import", "Import a bundle (preview by default).", run_import)
    p.add_argument("file", metavar="FILE.zip")
    p.add_argument("--trust", choices=("keep", "review"), help="keep existing statuses or send all records for review")
    p.add_argument("--apply", action="store_true", help="write the changes to the database (person only)")


def _selection(args) -> dict:
    selection = {}
    kinds = [*(args.kind or []), *(args.entity_class or [])] or None          # --class — устаревшее имя --kind
    for name, value in (("crystals", args.crystal), ("tags", args.tag), ("projects", args.project), ("kinds", kinds),
                        ("refs", args.ref), ("authors", args.author), ("statuses", args.status)):
        if value:
            selection[name] = value
    if args.all_tags:
        selection["tags_mode"] = "all"
    if args.since:
        selection["since"] = args.since
    if args.include_private:
        selection["include_private"] = True
    return selection


def run_export(ctx, args) -> int:
    from ... import api

    out = Path(args.out)
    report_out = out.with_suffix(".html")
    if report_out == out:                 # export x.html --anthology: отчёт не ложится поверх zip
        report_out = out.with_name(f"{out.stem}.report.html")
    for path in (out, report_out) if args.anthology else (out,):
        if path.exists() or path.is_symlink():
            raise CliError(f"{path}: the file already exists — a bundle does not overwrite files", exit=USAGE, code="file")
    state = ctx.settings.state
    made = api.bundle_export(ctx.connect(), ctx.store(), state, agent=ctx.agent, owner=ctx.agent,
                             selection=_selection(args), with_files=args.with_files, with_packs=args.with_packs,
                             anthology=args.anthology, title=args.title, quota=ctx.settings.state_quota,
                             person=ctx.settings.agent, leave_out=args.leave_out)
    folder = Path(state) / api.BUNDLES / made["id"]
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(folder / api.BUNDLE_FILE, out)
        if made["has_report"]:
            shutil.move(folder / api.REPORT_FILE, report_out)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    result = {**made, "file": str(out), "report_file": str(report_out) if made["has_report"] else None}

    def text(done):
        counts = ", ".join(f"{k} {v}" for k, v in done["summary"]["counts"].items())
        line = f"Bundle written to {done['file']} ({counts})"
        line += "".join(f"\nWarning: {w}" for w in done["summary"].get("warnings") or [])
        if left := done["summary"].get("left"):
            line += f"\nLeft out ({len(left)}), they refer to records that do not leave:"
            line += "".join(f"\n  {r['ref']}  {r['label']}  [{r['why']}]" for r in left)
        return line + (f"\nReport: {done['report_file']}" if done["report_file"] else "")
    ctx.emit(result, text)
    return 0


def run_inspect(ctx, args) -> int:
    from ... import api, bundle

    state = Path(ctx.settings.state)
    state.mkdir(parents=True, exist_ok=True)
    report = api._jsonable(bundle.inspect(Path(args.file), tmp_dir=state))

    def text(done):
        r = done["report"]
        counts = ", ".join(f"{k} {v}" for k, v in (r.get("counts") or {}).items())
        state_line = "intact" if r["ok"] else f"damaged parts: {', '.join(r['damaged'])}"
        return f"Bundle {r.get('format')} from database {r.get('base_id')}: {counts} ({state_line})"
    ctx.emit({"report": report}, text)
    return 0


def run_import(ctx, args) -> int:
    from ... import api

    source = Path(args.file)
    if not source.is_file():
        raise CliError(f"{source}: no such bundle file", exit=USAGE, code="file")
    state, owner = ctx.settings.state, ctx.agent
    conn = ctx.connect()
    upload_id, part = api.upload_begin(state)
    try:
        shutil.copyfile(source, part)
        api.upload_finish(state, upload_id, part, owner=owner, quota=ctx.settings.state_quota)
        result = api.bundle_import(conn, ctx.store(), state, upload_id, agent=ctx.agent, owner=owner,
                                   trust=args.trust, dry_run=not args.apply)
    finally:
        part.unlink(missing_ok=True)
        shutil.rmtree(Path(state) / api.UPLOADS / upload_id, ignore_errors=True)

    def text(done):
        head = "Import preview (no changes written)" if not args.apply else f"Imported in changeset {done['changeset_id']}"
        counts = ", ".join(f"{k} {v}" for k, v in (done.get("counts") or {}).items())
        lines = [f"{head}: {counts}"]
        lines += [f"  Warning: {w}" for w in done.get("warnings") or []]
        lines += [f"  Collision: {c}" for c in done.get("collisions") or []]
        if not args.apply:
            lines.append("To import, repeat this command with --apply.")
        return "\n".join(lines)
    ctx.emit(result, text)
    return 0
