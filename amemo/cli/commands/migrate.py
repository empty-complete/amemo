"""amemo migrate — перенос заметок из другой программы в кристалл (amemo.migrate, спецификация
2026-12-13-amemo-migration-obsidian-design).

amemo migrate obsidian PATH --name ИМЯ — папка хранилища Obsidian на этой машине → новый кристалл, сразу, без фона
службы; --into КРИСТАЛЛ — снова в существующий (подтянуть изменения или продолжить прерванный перенос); --dry-run —
только просмотр, в базу ничего не пишется. Переносит только человек, как в службе (api.migration_run); ошибки — по
общей таблице кодов. Архив .zip CLI не распаковывает: его загружает интерфейс (POST /bundles/inspect)."""
from __future__ import annotations

from pathlib import Path

from ..errors import USAGE, CliError
from . import add, group


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "migrate", "Move notes from another program into a crystal")
    p = add(inner, shared, "obsidian", "Move an Obsidian vault folder into a new crystal (person only)", run_obsidian)
    p.add_argument("path", metavar="PATH", help="the vault folder on this machine")
    p.add_argument("--name", metavar="NAME", help="the name of the new crystal")
    p.add_argument("--into", metavar="CRYSTAL", help="an existing crystal: pull changes or continue a migration")
    p.add_argument("--dry-run", action="store_true", help="only show what would be moved; nothing is written")


def _preview(d: dict) -> str:
    c = d["counts"]
    lines = [f"Preview of {d['source']} «{d['name']}» (no changes written):",
             f"  notes {c['notes']}, records to make {c['atoms']}, folders {c['folders']}, tags {c['tags']}",
             f"  links {c['links']}, leading nowhere {c['dangling']}",
             f"  files {c['files']} ({c['files_size']} bytes), not used by any note {c['unused']}"]
    lines += [f"  Not moved: {u['kind']} — {u['count']}" for u in d["unsupported"]]
    lines += [f"  Will not pass the check: {r['path']} — {r['reason']}" for r in d["rejected"]]
    lines += [f"  Warning: {w}" for w in d["warnings"]]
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
    lines += [f"  Warning: {w}" for w in d["warnings"]]
    return "\n".join(lines)


def run_obsidian(ctx, args) -> int:
    from ... import api

    path = str(Path(args.path).expanduser().absolute())
    conn = ctx.connect()
    if args.dry_run:
        ctx.emit(api.migration_inspect(conn, ctx.settings.state, agent=ctx.agent, owner=ctx.agent, local_owner=True,
                                       path=path), _preview)
        return 0
    if (args.name is None) == (args.into is None):
        raise CliError("exactly one of --name (a new crystal) and --into (an existing one) is required",
                       exit=USAGE, code="usage")
    ctx.emit(api.migration_run(conn, ctx.store(), ctx.settings.docs, agent=ctx.agent, path=path, name=args.name,
                               crystal=args.into), _report)
    return 0
