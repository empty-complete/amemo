"""`amemo setup --restore DIR`: a first launch that begins with the newest whole copy of the autobackup in DIR (a20).

amemo backup restore (amemo/backup.py) does the work, but into a place nobody uses yet: a base RESTORED_… of the same
cluster and the folder restore.tmp beside the store. plan.json there names that base before it is made — setup drops no
other one — and then says what is left to do. Then one step decides (_switch): the empty base amemo goes, and the
restored one takes its name. A cut before it — the power, a closed wizard — leaves nothing, a cut after it leaves a
whole base; the next amemo setup puts either in order (settle).

After the switch (_finish, it may run twice): the store and the held bytes take their places; this computer takes the
name of the person of the copy, or their records and crystals would belong to somebody else under another user name of
the system; the autobackup is on, with the folder the copy was found in; the step «Ваша Pass Card» comes, because no
copy carries the private key (amemo/card_step.py).

The copy is only read. A base that holds anything of a person is never replaced (taken), and only the base that setup
made is: amemo.toml that names another one is left to amemo backup restore."""
from __future__ import annotations

import contextlib
import json
import os
import secrets
import shutil
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from .. import autobackup, backup, card_step, folders, localpg, portable
from ..ocfl_store import INNER_DEPOSIT
from ..settings import PERSON, Settings
from .errors import ENV, CliError

RESTORED = "amemo_restore"
PLAN = "plan.json"
SETUP_LOCK = 0x616D656D0000000C              # pg_advisory_lock of a setup, in the base postgres: «amemo» + 12
# what a person can lose with a base: table → which of its rows. amemo setup alone leaves none of them; a bare note for
# everybody who has a name is made by itself (people.refresh)
MINE: dict[str, sql.Composable] = {
    **dict.fromkeys(("atom", "object", "object_held", "changeset", "task", "crystal_log", "agent_chat_turn", "remote",
                     "keeper_account", "own_model", "person_key", "people_card"), sql.SQL("true")),
    "person": sql.SQL("name <> substr(agent, 8)"),           # not the name of person:ann by default
    "people_note": sql.SQL("num_nonnulls(label, one, apart, removed_at, draft) > 0"),
    "folder": sql.SQL("path <> ALL ({})").format(sql.Literal(list(folders.DEFAULTS))),
    "bib_style": sql.SQL("origin = 'added'"),
}
DUMP_GROWS = 4                               # a base against its compressed dump, as in desktop/src-tauri/src/backup.rs
BARE = {"0=ocfl_1.1", "ocfl_layout.json", "extensions", INNER_DEPOSIT}          # a store root without one file


class Refused(Exception):
    """The copy is not taken and nothing has changed; what this very run of setup had made goes too (undo). code — a
    word of the wizard (REFUSALS in web/src/setup/bridge.ts): none, several, check, newer, away, full_here, taken."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def alone(admin: str) -> psycopg.Connection:
    """One amemo setup at a time in this cluster: a closed wizard may leave the old one at work, and the next one waits
    here. The old one works with the base to its last step, so the connection is closed after it (Context.close)."""
    conn = _connect(admin)
    conn.execute("SELECT pg_advisory_lock(%s)", (SETUP_LOCK,))
    return conn


def settle(admin: str, settings: Settings, config: Path) -> bool:
    """What a cut restore left: before the switch — away with it, after it — to the end. True — it was finished now."""
    folder, standing = _folder(settings), None
    try:                                                     # any other failure to read it is one of this setup: the
        plan = json.loads(portable.shared((folder / PLAN).read_text, encoding="utf-8"))      # store still lies there
    except FileNotFoundError:
        plan = {}
    if plan:
        if _dbname(settings) == plan["restored"]:            # put into amemo.toml by hand: somebody lives in it
            return False
        with _connect(admin) as conn:
            standing = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (plan["restored"],)).fetchone()
            if standing is not None:
                conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(plan["restored"])))
    decided = False
    if standing is None and "base_id" in plan:
        decided = _base_id(make_conninfo(settings.dsn, dbname=localpg.DATABASE)) == plan["base_id"]
    if decided:
        _finish(folder, plan, settings, config)
        portable.shared(os.unlink, folder / PLAN)            # or a later setup would do it again
    shutil.rmtree(portable.long_path(folder), ignore_errors=True)
    return decided


def run(source: Path, admin: str, settings: Settings, config: Path) -> Path | None:
    """The copy that has taken the place of the empty base; None — it stands there already: the wizard was closed after
    the switch, and the person chose the same folder again. Refused changes nothing."""
    name = _dbname(settings)
    if name != localpg.DATABASE:                             # what is checked below must be what _switch drops
        raise CliError(f"{config}: dsn names the database {name}, and a backup takes the place of {localpg.DATABASE} "
                       "only", exit=ENV, code="restore_base",
                       hint="restore by hand: amemo backup restore (docs/cli.md)")
    try:
        listed = _copy(source)
        data = backup._read_json(listed)
        if _in_place(settings.dsn, data):
            return None
        _free(settings)
        need = sum(item["size"] for item in backup._auto_files(data) or []) + DUMP_GROWS * data["size"]
        if shutil.disk_usage(settings.data.parent).free < need:
            raise Refused("full_here", f"{settings.data.parent}: no room for this backup")
        _restore(listed, data, admin, settings)
    except Exception as e:
        with contextlib.suppress(Exception):                 # else the next setup does it
            settle(admin, settings, config)
        if isinstance(e, psycopg.errors.ObjectInUse):        # nothing of the copy: the same step can be repeated
            raise CliError("another program is working with this crystal: stop it and repeat", exit=ENV,
                           code="restore_busy") from e
        code = None if isinstance(e, Refused) else _code(e, source)
        if code is None:
            raise
        raise Refused(code, str(e)) from e
    settle(admin, settings, config)
    return listed


def undo(cluster: localpg.Cluster, settings: Settings, config: Path) -> None:
    """The copy is refused in the run that made the cluster and amemo.toml: both go, or no other data folder could be
    chosen after it (_existing in commands/local.py). Something holds a file — they stay, and the next setup goes on."""
    gone = _folder(settings)
    with contextlib.suppress(localpg.LocalPgError, OSError, psycopg.Error):
        if _empty(settings.dsn):
            cluster.stop()
            portable.shared(os.replace, cluster.data, gone)
            config.unlink()
            shutil.rmtree(portable.long_path(gone), ignore_errors=True)


def _connect(dsn: str) -> psycopg.Connection:
    return psycopg.connect(dsn, autocommit=True, connect_timeout=10)


def _folder(settings: Settings) -> Path:
    return Path(settings.data).parent / "restore.tmp"


def _dbname(settings: Settings) -> str | None:
    return conninfo_to_dict(settings.dsn).get("dbname")


def _base_id(dsn: str) -> str | None:
    with _connect(dsn) as conn:
        if conn.execute("SELECT to_regclass('meta')").fetchone()[0] is None:
            return None
        row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
        return row[0] if row else None


def _copy(source: Path) -> Path:
    """The list of the newest whole copy, by the same rule as amemo backup restore."""
    if not source.is_dir():
        raise Refused("away", f"{source}: the folder is not available")
    listed = backup.auto(source)
    if listed is None:
        raise Refused("none", f"{source}: no backup in this folder")
    return listed


def _in_place(dsn: str, data: dict) -> bool:
    """The base is this very copy: its id, and not a row was added since."""
    if _base_id(dsn) != data.get("base_id"):
        return False
    with _connect(dsn) as conn:
        counts = backup._facts(conn)["counts"]
    listed = data.get("counts")
    return isinstance(listed, dict) and bool(listed) and all(counts.get(table) == n for table, n in listed.items())


def _free(settings: Settings) -> None:
    """Nothing of a person is lost with the base and the store that are here, or the copy is refused."""
    root = Path(settings.data)
    if (root.exists() and {p.name for p in root.iterdir()} - BARE) or not _empty(settings.dsn):
        raise Refused("taken", f"{root.parent}: there is a crystal here already, a backup is not restored over it")


def _empty(dsn: str) -> bool:
    with _connect(dsn) as conn:
        for table, mine in MINE.items():
            here = conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0] is not None
            if here and conn.execute(sql.SQL("SELECT EXISTS (SELECT 1 FROM {} WHERE {})").format(
                    sql.Identifier(table), mine)).fetchone()[0]:
                return False
    return True


def _restore(listed: Path, data: dict, admin: str, settings: Settings) -> None:
    """Up to the switch and with it. The name of the base is written down before the base is made, and the base stands
    until the switch: by it settle knows what to drop and that nothing was decided."""
    folder = _folder(settings)
    place = listed.parent.parent                             # the folder around the own folder (autobackup.choose)
    mount = autobackup.Disk().mount(place)
    plan = {"restored": f"{RESTORED}_{secrets.token_hex(4)}"}
    folder.mkdir(mode=0o700)
    backup._write_json(folder / PLAN, plan)
    with _connect(admin) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(sql.Identifier(plan["restored"]),
                                                                   sql.Identifier(localpg.ROLE)))
    done = backup.restore(listed, make_conninfo(settings.dsn, dbname=plan["restored"]),
                          objects_root=folder / "objects", held=folder)
    agent = data.get("agent")
    backup._write_json(folder / PLAN, {
        **plan, "base_id": done["base_id"], "folder": portable.shown(place), "mount": mount,
        "agent": agent if isinstance(agent, str) and PERSON.fullmatch(agent) else None})
    _free(settings)                                          # once more: a copy is read for minutes
    _switch(admin, plan["restored"], Path(settings.data))


def _switch(admin: str, restored: str, root: Path) -> None:
    """The decision. The bare root of the store (_free) goes only after its base: somebody working with it stops the
    DROP. A cut before the RENAME: the next setup makes an empty amemo and drops the restored base."""
    with _connect(admin) as conn:
        conn.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(localpg.DATABASE)))
        if root.exists():
            for name in BARE:
                path = root / name
                shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)
            root.rmdir()
        conn.execute(sql.SQL("ALTER DATABASE {} RENAME TO {}").format(sql.Identifier(restored),
                                                                      sql.Identifier(localpg.DATABASE)))


def _finish(folder: Path, plan: dict, settings: Settings, config: Path) -> None:
    if (folder / "objects").is_dir():
        portable.shared(os.replace, folder / "objects", settings.data)
        backup._fsync(Path(settings.data).parent)
    if (folder / "held").is_dir():
        held = Path(settings.state) / "held"
        held.mkdir(parents=True, exist_ok=True, mode=0o700)
        for file in (folder / "held").iterdir():
            shutil.move(file, held / file.name)
    if plan["agent"] and plan["agent"] != settings.agent:
        from .commands.local import set_config_value

        set_config_value(config, "agent", plan["agent"])

    def on(data: dict) -> None:
        data.update(on=True, every="day", keep=10, folder=plan["folder"], path=plan["folder"], mount=plan["mount"],
                    begun={**data["begun"], "runs": 0}, fail=None)

    autobackup.State(Path(settings.state), plan["base_id"], lambda: datetime.now(timezone.utc)).change(on, strict=True)
    card_step.mark_restored(settings.state)


def _code(e: Exception, source: Path) -> str | None:
    """The word for a failure of the restore; None — not one of the copy: the wizard shows it like any failed step."""
    if not source.is_dir():
        return "away"
    if isinstance(e, OSError) and autobackup.reason(e, near=True) == "full_here":
        return "full_here"
    return e.code if isinstance(e, backup.BackupError) and e.code != "tool" else None
