"""amemo migrate — перенос заметок из другой программы в кристалл (amemo.migrate, спецификации
2026-12-13-amemo-migration-obsidian-design и 2026-12-14-amemo-migration-notion-evernote-design).

amemo migrate obsidian PATH --name ИМЯ — папка хранилища Obsidian на этой машине → новый кристалл, сразу, без фона
службы; --into КРИСТАЛЛ — снова в существующий (подтянуть изменения или продолжить прерванный перенос); --dry-run —
только просмотр, в базу ничего не пишется. amemo migrate notion FILE — .zip выгрузки Notion (или её распакованная
папка); amemo migrate evernote FILE... — блокноты .enex (или папки с ними). Части выгрузки Notion и ресурсы Evernote
кладутся во временную папку, которая удаляется после команды. Переносит только человек, как в службе
(api.migration_run); ошибки — по общей таблице кодов."""
from __future__ import annotations

import tempfile
from pathlib import Path

from ..errors import USAGE, CliError
from . import add, group


def _target(p) -> None:
    p.add_argument("--name", metavar="NAME", help="the name of the new crystal")
    p.add_argument("--into", metavar="CRYSTAL", help="an existing crystal: pull changes or continue a migration")
    p.add_argument("--dry-run", action="store_true", help="only show what would be moved; nothing is written")
    p.add_argument("--overwrite-edits", action="store_true",
                   help="take the source text also for records edited in amemo since the import (by default they "
                        "stay as they are)")
    p.add_argument("--replace-other", action="store_true",
                   help="replace the records of another vault of the crystal with the same paths (by default the "
                        "notes come in as new records)")


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "migrate", "Move notes from another program into a crystal")
    p = add(inner, shared, "obsidian", "Move an Obsidian vault folder into a new crystal (person only)", run_obsidian)
    p.add_argument("path", metavar="PATH", help="the vault folder on this machine")
    _target(p)
    p = add(inner, shared, "notion", "Move a Notion export (Markdown & CSV) into a new crystal (person only)",
            run_notion)
    p.add_argument("path", metavar="FILE", help="the export .zip (or its unpacked folder) on this machine")
    _target(p)
    p = add(inner, shared, "evernote", "Move Evernote notebooks (.enex) into a new crystal (person only)",
            run_evernote)
    p.add_argument("paths", metavar="FILE", nargs="+", help="the .enex files (or folders of them) on this machine")
    _target(p)


def _preview(d: dict) -> str:
    c = d["counts"]
    lines = [f"Preview of {d['source']} «{d['name']}» (no changes written):",
             f"  notes {c['notes']}, records to make {c['atoms']}, folders {c['folders']}, tags {c['tags']}",
             f"  links {c['links']}, leading nowhere {c['dangling']}",
             f"  files {c['files']} ({c['files_size']} bytes), documents that stay in place {c['in_place']}, "
             f"not used by any note {c['unused']}"]
    lines += [f"  Not moved: {u['kind']} — {u['count']}" for u in d["unsupported"]]
    lines += [f"  Will not pass the check: {r['path']} — {r['reason']}" for r in d["rejected"]]
    lines += [f"  Warning: {w}" for w in d["warnings"]]
    lines += [f"  Changes a record in another crystal: {path}" for path in d.get("elsewhere_list", [])
              if not d.get("into")]
    lines += [f"  Made or edited in amemo, stays as it is (--overwrite-edits to replace): {path}"
              for path in d.get("edited_list", []) if not d.get("into")]
    into = d.get("into")
    if into:
        lines.append(f"  Into «{into['crystal']['name']}»: new {into['new']}, changed {into['changed']}, "
                     f"unchanged {into['same']}, links to add {into['links']}, "
                     f"gone from the source (kept) {into['missing']}")
        lines += [f"  Changed: {path}" for path in into["changed_list"]]
        lines += [f"  Edited in amemo, stays as it is (--overwrite-edits to replace): {path}"
                  for path in into["edited_list"]]
        lines += [f"  Also in another vault of the crystal, written as a new record (--replace-other to replace "
                  f"that one): {path}" for path in into["other_list"]]
        lines += [f"  Skipped: {c['path']} — {c['reason']}" for c in into["cloud_list"]]
        lines += [f"  Skipped: {a['path']} — the record lies in the crystal «{a['crystal']}»"
                  for a in into["away_list"]]
        lines += [f"  Changes a record in another crystal: {path}" for path in into["elsewhere_list"]]
        lines += [f"  Gone from the source: {m['path']} — {m['ref']}" for m in into["missing_list"]]
        if into["foreign"]:
            lines.append("  Warning: the crystal also holds notes of another source; they are not touched")
    lines.append("To move, repeat without --dry-run and with --name NAME (or --into CRYSTAL).")
    return "\n".join(lines)


def _report(d: dict) -> str:
    c = d["counts"]
    lines = [f"Moved into the crystal «{d['crystal']['name']}» ({d['crystal']['id']}):",
             f"  new records {c['atoms']}, changed {c['revised']}, unchanged {c['same']}",
             f"  links {c['links']}, files {c['files']}, tags {c['tags']}, leading nowhere {c['dangling']}"]
    lines += [f"  Not moved: {u['kind']} — {u['count']}" for u in d["unsupported"]]
    lines += [f"  Not accepted: {r['path']} — {r['reason']}" for r in d["rejected"]]
    lines += [f"  Unused file: {path}" for path in d["unused"]]
    lines += [f"  Gone from the source (kept): {m['path']} — {m['ref']}" for m in d["missing"]]
    lines += [f"  Edited in amemo, kept: {path}" for path in d.get("kept", [])]
    lines += [f"  Skipped: {x['path']} — {x['reason']}" for x in d.get("skipped", [])]
    lines += [f"  Changed a record in another crystal: {path}" for path in d.get("elsewhere", [])]
    lines += [f"  Warning: {w}" for w in d["warnings"]]
    return "\n".join(lines)


def _run(ctx, args, *, source: str, path: str | None = None, paths: list[str] | None = None,
         work: Path | None = None) -> int:
    from ... import api

    conn = ctx.connect()
    if args.dry_run:
        ctx.emit(api.migration_inspect(conn, ctx.settings.state, agent=ctx.agent, owner=ctx.agent, local_owner=True,
                                       source=source, path=path, paths=paths, work=work, crystal=args.into),
                 _preview)
        return 0
    if (args.name is None) == (args.into is None):
        raise CliError("exactly one of --name (a new crystal) and --into (an existing one) is required",
                       exit=USAGE, code="usage")
    ctx.emit(api.migration_run(conn, ctx.store(), ctx.settings.docs, agent=ctx.agent, source=source, path=path,
                               paths=paths, work=work, name=args.name, crystal=args.into,
                               overwrite=args.overwrite_edits, replace_other=args.replace_other), _report)
    return 0


def _absolute(path: str) -> str:
    return str(Path(path).expanduser().absolute())


def run_obsidian(ctx, args) -> int:
    return _run(ctx, args, source="obsidian", path=_absolute(args.path))


def run_notion(ctx, args) -> int:
    with tempfile.TemporaryDirectory(prefix="amemo-migrate-") as tmp:
        return _run(ctx, args, source="notion", paths=[_absolute(args.path)], work=Path(tmp))


def run_evernote(ctx, args) -> int:
    with tempfile.TemporaryDirectory(prefix="amemo-migrate-") as tmp:
        return _run(ctx, args, source="evernote", paths=[_absolute(p) for p in args.paths], work=Path(tmp))
