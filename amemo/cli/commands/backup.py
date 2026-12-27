"""Бэкап подпроекта 2 (amemo/backup.py) из CLI: create, list, restore, verify.

Копии — в AMEMO_BACKUPS (по умолчанию AMEMO_STATE/backups); база — AMEMO_DSN; нужен клиент PostgreSQL 18 (AMEMO_PG_BIN
или PATH). create — дамп с манифестом и ротацией (--snapshot — полный снимок с копией хранилища AMEMO_DATA); у модели
create — без ротации: --keep и удаление старых копий — только человек. restore — только человек и только в пустую
базу (и пустую папку объектов у снимка). verify — пробное восстановление во временную базу того же сервера, рабочая
база не меняется. list — то же, что GET /backups. restore и verify берут и копию автобэкапа (amemo/autobackup.py): её
список или папку, тогда — последнюю целую копию.
"""
from __future__ import annotations

from pathlib import Path

from . import add, group

SOURCE = "dump manifest (.json), snapshot directory or folder of the auto backup"


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "backup", "Create, list, restore or verify database backups.")
    p = add(inner, shared, "create", "Create a database dump and manifest, or a full snapshot.", run_create)
    p.add_argument("--snapshot", action="store_true", help="include a copy of the object store in the snapshot")
    p.add_argument("--with-files", action="store_true",
                   help="with --snapshot: carry the files without a copy from their places; restored, they are copies")
    p.add_argument("--keep", type=int, help="number of recent dumps to keep (default 14 for a person)")
    add(inner, shared, "list", "List available database dumps.", run_list)
    p = add(inner, shared, "restore", "Restore into the empty database specified by AMEMO_DSN.", run_restore)
    p.add_argument("source", metavar="SOURCE", help=SOURCE)
    p.add_argument("--objects", metavar="DIR", help="restore the snapshot's object store here (default AMEMO_DATA)")
    p = add(inner, shared, "verify", "Test a restore and search in a temporary database.", run_verify)
    p.add_argument("source", metavar="SOURCE", help=SOURCE)


def _person_only(ctx, what: str) -> None:
    """Удалять копии (ротация) и восстанавливать базу вправе только человек: модель, стёршая прежние дампы, оставила
    бы базу без отката. Отказ — api.Forbidden (код 2, как у прочих действий только для человека)."""
    if not ctx.is_person:
        from ... import api

        raise api.Forbidden(f"only a person (person:) {what}, not {ctx.agent}: a model can run amemo backup create "
                            f"without rotation")


def run_create(ctx, args) -> int:
    from ... import backup

    target = Path(ctx.settings.backups)
    if args.keep is not None:
        _person_only(ctx, "sets the rotation of copies (--keep)")
    if getattr(args, "with_files", False) and not args.snapshot:
        raise SystemExit("--with-files goes with --snapshot")
    if args.snapshot:
        made = backup.snapshot(ctx.dsn(), ctx.settings.data, target, docs=ctx.settings.docs,
                               held=ctx.settings.state, with_files=getattr(args, "with_files", False))
    elif ctx.is_person:
        made = backup.create(ctx.dsn(), target, **({"keep": args.keep} if args.keep is not None else {}))
    else:
        made = backup.create(ctx.dsn(), target, keep=None)     # модель копию добавляет, но старые не удаляет
    ctx.emit(made, lambda m: f"Backup created: {m.get('path') or m.get('dump') or target}"
             + _files_line(m.get("objects"))
             + (f"\nRestore it with: amemo backup restore {back}" if (back := m.get("path") or m.get("manifest"))
                else ""))
    ctx.note(backup.KEYS_NOTE)             # <state>/keys is never copied
    return 0


def _files_line(objects: dict | None) -> str:
    """Сколько версий файлов не вошло в снимок и сколько из них не найдено нигде — с номером и именем."""
    if not objects:
        return ""
    outside = objects.get("outside")
    missing = list(objects.get("missing") or [])
    count = len(outside) if isinstance(outside, list) else (outside or 0)
    line = ""
    if count:
        line += f"\nFile versions in the documents folder, not in the snapshot: {count}"
    if objects.get("outside_files"):
        line += f"\nFiles outside the backup: {objects['outside_files']}"
    if objects.get("carried"):
        carried = objects["carried"]
        line += f"\nFiles carried from their places: {len(carried) if isinstance(carried, list) else carried}"
    if missing:
        names = ", ".join(f"{v.get('name') or 'obj:' + str(v['object'])} v{v['n']}" for v in missing)
        line += f"\nFile versions found nowhere: {len(missing)} ({names})"
    return line


def _copy_line(done: dict) -> str:
    """Из папки автобэкапа берётся последняя целая копия: какая — человеку видно."""
    return f"\nThe copy: {done['copy']}" if done.get("copy") else ""


def run_list(ctx, args) -> int:
    from ... import api

    from ... import backup

    items = api.backup_list(ctx.settings.backups)

    def text(found: list[dict]) -> str:
        lines = [f"{b['name']}  {b['created_at']}  {b['size']} bytes" for b in found if b.get("kind") != "snapshot"]
        lines += [f"snapshot {s['path']}  {s['created_at']}" for s in backup.snapshots(Path(ctx.settings.backups))]
        return "\n".join(lines) or f"No backups in {ctx.settings.backups}."
    ctx.emit(items, text)
    return 0


def run_restore(ctx, args) -> int:
    from ... import backup

    _person_only(ctx, "restores a crystal from a copy")
    source = Path(args.source)
    objects = Path(args.objects) if args.objects else (ctx.settings.data if backup.whole(source) else None)
    done = backup.restore(source, ctx.dsn(), objects_root=objects, held=ctx.settings.state)
    ctx.emit(done, lambda d: f"Restored database {d['base_id']} (migrations: {len(d['migrations'])})."
             + _copy_line(d) + _files_line(d.get("objects")))
    team = done.get("team")
    if team is not None:                      # сервер команды: состав и роли — на момент копии
        ctx.note(f"Team server: every device token is revoked. Members and roles are as of the copy "
                 f"({team['copied_at']}):")
        for m in team["members"]:
            ctx.note(f"  {m['uid']}  {m['role']:<6}  {m['name'] or ''}")
        ctx.note("Remove or demote again anyone removed or demoted since then (amemo team remove / role), then send "
                 "device invitations (amemo team invite --member UID).")
    return 0


def run_verify(ctx, args) -> int:
    from ... import backup

    done = backup.verify(Path(args.source), ctx.dsn(), provider=None)
    ctx.emit(done, lambda d: f"Backup verified: restored database {d['base_id']} "
                             f"({'search found the probe atom' if d['search']['found'] else 'no search probe'})."
             + _copy_line(d))
    return 0
