"""Подготовка и запуск: init, serve, mcp, base, doctor.

mcp — сервер MCP на stdin/stdout (amemo/service/mcp.py): агент — всегда модель: --agent model:…, иначе агент
окружения (AMEMO_AS_MODEL, CLAUDECODE, Codex), иначе AMEMO_MODEL_AGENT (model:local); person: не принимается.
Пул соединений маленький и переподключается; база должна быть подготовлена (amemo init).

init — db.prepare (миграции, словари, base_id и четыре папки новой базы) и корень хранилища AMEMO_DATA. С --dsn
строка подключения ещё и запоминается в amemo.toml ($AMEMO_CONFIG или ~/.config/amemo/amemo.toml, права 0600 — в ней
бывает пароль), если файла настроек ещё нет. Корень хранилища создаётся, только если база не знает ни одного файла:
пустая папка на месте хранилища, файлы которого база знает, — неподключённый том, а не новое хранилище (код 1).
Распознавание сканов (amemo/cli/commands/ocr.py): --ocr rus,eng ставит языки tesseract; без флага в интерактивном
терминале (stdin — tty, не --json, не CI) init спрашивает языки, если OCR ещё не настроен; Enter — пропустить.

doctor — проверки по порядку: настройки, база (вход, миграции, id), хранилище, смысловой поиск (модель, провайдер,
пробный вектор и покрытие — amemo/cli/commands/embed.py; включает его amemo embed enable),
папка документов, OCR (режим, языки, папка данных; warn — ocr = tesseract, а данных нет), файл токенов, агенты (Claude Code и Codex глобально и в проекте: --project или корень git над
текущей папкой), служба (/health по AMEMO_URL или на порту AMEMO_PORT, если он слушает). У каждой — ok, warn или fail
с подсказкой; код 0 без fail, 1 — есть fail.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

from ... import portable
from ...portable import O_BINARY, home
from .. import common
from ..errors import ENV, USAGE, CliError
from . import add


def register(sub, shared) -> None:
    p = add(sub, shared, "init", "Prepare the database and file store.", run_init)
    p.add_argument("--dsn", help="PostgreSQL connection string (saved to amemo.toml if the file is new)")
    p.add_argument("--ocr", metavar="LANGUAGES",
                   help="download and enable Tesseract languages for scanned PDFs (comma-separated, e.g. rus,eng)")
    p.add_argument("--new-store", action="store_true",
                   help="start a new empty file store although copies of the base are not found (they are lost)")

    p = add(sub, shared, "serve", "Start the HTTP service and web interface.", run_serve)
    p.add_argument("--host", help="bind address (AMEMO_HOST, default 127.0.0.1)")
    p.add_argument("--port", type=int, help="port (AMEMO_PORT, default 8767)")
    p.add_argument("--no-auth", action="store_true",
                   help="allow a non-loopback address without AMEMO_TOKENS (private networks or Docker Compose)")

    p = add(sub, shared, "mcp", "Run the MCP server over stdio as a model agent (--agent model:<name>).", run_mcp)
    p.add_argument("--place", metavar="wsl:NAME", help="the WSL distribution the calling program works in")

    p = add(sub, shared, "base",
            "Show the database summary: the database holds the crystals (amemo crystal). "
            "Use base name [NAME] to view or set its name.", run_base)
    p.add_argument("what", nargs="?", choices=("name",), help="show or set the database name")
    p.add_argument("name", nargs="?", metavar="NAME", help="new database name (person agents only)")

    doctor_options = common(json_help="print JSON with a stable id and a legacy name for each check")
    p = add(sub, doctor_options, "doctor",
            "Check the database, file store, semantic search, documents, OCR, agents and service.", run_doctor)
    p.add_argument("--project", metavar="DIR", type=Path,
                   help="check agents in this project (defaults to the Git root containing the current directory)")


# --- init ---

def _config_path(ctx) -> Path:
    explicit = ctx.env.get("AMEMO_CONFIG", "").strip()
    return Path(explicit).expanduser() if explicit else home(ctx.env) / ".config" / "amemo" / "amemo.toml"


def _save_dsn(ctx, dsn: str) -> str | None:
    """Запомнить DSN в amemo.toml, если файла настроек нет; путь записанного файла или None."""
    import json

    path = _config_path(ctx)
    if path.exists():
        return None
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | O_BINARY, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        f.write(f"# amemo settings (amemo init)\ndsn = {json.dumps(dsn, ensure_ascii=False)}\n")
    return str(path)


def prepare(ctx, *, new_store: bool = False) -> tuple[list[str], dict, Path]:
    """Миграции и словари базы, корень хранилища, папка состояния (общая часть amemo init и amemo setup):
    применённые миграции, сводка базы и корень хранилища. Корня нет — он создаётся, если копий у базы не было
    (objects.had_copies: файлы на месте — не копии); иначе это неподключённый том — отказ, пока человек не выберет
    new_store (amemo init --new-store): копии и правда потеряны."""
    from ... import api, db, objects
    from ...ocfl_store import StoreError

    conn = ctx.connect(ready=False)
    applied = db.prepare(conn)
    store = ctx.store()
    root = Path(store.root)
    if not (root / api.STORE_MARK).is_file() and not new_store and objects.had_copies(conn, store):
        lost = objects.not_here(conn, store)
        raise CliError(f"the file store is not connected: {root} has no OCFL root, and {lost} file versions are "
                       "found neither as a copy nor in the documents folder — mount the data volume; if the copies "
                       "are really gone, run amemo init --new-store", exit=ENV, code="store_unavailable")
    try:
        store.init(create=True)
    except StoreError as e:
        raise CliError(f"the file store: {e}", exit=ENV, code="store_unavailable") from None
    if new_store:
        _forget_lost_copies(conn, store)
    objects._store_made(conn)
    Path(ctx.settings.state).mkdir(parents=True, exist_ok=True)
    ctx.limit(conn)
    return applied, api.base(conn), root


def _forget_lost_copies(conn, store) -> int:
    """amemo init --new-store: the rows of object_copy whose copy is not in the store any more go, so a full backup
    does not demand them for ever and names their files as missing instead (reading copies-send-6). Run again, it
    repairs a base where --new-store was pressed before."""
    from ... import objects
    if conn.execute("SELECT to_regclass('object_copy')").fetchone()[0] is None:
        return 0
    gone = 0
    with conn.transaction():
        objects._lock(conn)
        for digest, layout, object_id, n in conn.execute(
                "SELECT digest, layout, object_id, n FROM object_copy ORDER BY digest").fetchall():
            here = (store.digest_content(digest) if layout == "digest"
                    else objects._copy_file(store, object_id, n, digest))
            if here is None:
                conn.execute("DELETE FROM object_copy WHERE digest = %s", (digest,))
                gone += 1
    return gone


def run_init(ctx, args) -> int:
    from ... import settings as settings_

    if args.dsn:
        ctx._settings = settings_.load(ctx.env, dsn=args.dsn)
    applied, base, root = prepare(ctx, new_store=True) if getattr(args, "new_store", False) else prepare(ctx)
    saved = _save_dsn(ctx, args.dsn) if args.dsn and not ctx.env.get("AMEMO_DSN", "").strip() else None
    if args.dsn and saved is None:
        why = ("AMEMO_DSN is set" if ctx.env.get("AMEMO_DSN", "").strip()
               else f"the settings file {_config_path(ctx)} already exists")
        ctx.note(f"amemo: --dsn was not saved ({why}). Set dsn in amemo.toml or set AMEMO_DSN.")
    result = {"base_id": base["base_id"], "name": base["name"], "migrations_applied": applied,
              "store": portable.shown(root), "state": str(ctx.settings.state), "config_saved": saved,
              "ocr": _init_ocr(ctx, args)}

    def text(r):
        lines = [f"Crystal ready: {r['base_id']}" + (f" ({r['name']})" if r["name"] else ""),
                 f"Migrations applied: {len(r['migrations_applied'])}", f"File store: {r['store']}"]
        if r["config_saved"]:
            lines.append(f"Connection string saved to {r['config_saved']}")
        if r["ocr"]:
            got = [x["language"] for x in r["ocr"]["installed"]] + r["ocr"]["already"]
            lines.append(f"OCR languages: {', '.join(got)} ({r['ocr']['data']})")
        return "\n".join(lines)
    ctx.emit(result, text, clean=False)                       # the id of the base stays
    return 0


OCR_QUESTION = "Recognize text in scanned PDFs? Enter space-separated language codes, or press Enter to skip: "


def _asks(ctx) -> bool:
    """Спросить про OCR: интерактивный терминал человека, не --json и не CI, OCR ещё не настроен."""
    import sys

    from ... import sources

    try:
        tty = sys.stdin.isatty()
    except (AttributeError, ValueError, OSError):
        return False
    return (tty and not ctx.json and not ctx.env.get("CI", "").strip() and ctx.is_person
            and ctx.settings.ocr == "auto" and sources.ocr_setup(ctx.settings) is None)


def _init_ocr(ctx, args) -> dict | None:
    """Языки OCR при init: --ocr или ответ на вопрос; None — пропущено."""
    import sys

    from . import ocr

    answer = args.ocr
    if answer is None and _asks(ctx):
        print(OCR_QUESTION, end="", file=ctx.err, flush=True)
        answer = sys.stdin.readline().strip()
    if not answer or not answer.strip():
        return None
    return ocr.install(ctx, ocr.languages_of([answer]))


# --- serve ---

def run_serve(ctx, args) -> int:
    from ... import settings as settings_
    from ...service import server

    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    settings = settings_.load(ctx.env, host=args.host, port=args.port)
    if not settings.dsn:
        raise CliError("the database is not set", exit=ENV, code="no_dsn")
    kw = {"runner": ctx.runner} if ctx.runner is not None else {}
    server.serve(settings, no_auth=args.no_auth, **kw)
    return 0


# --- mcp ---

def mcp_agent(ctx) -> str:
    """Агент amemo mcp: --agent (только model:), иначе агент окружения, иначе AMEMO_MODEL_AGENT."""
    from ... import settings as settings_
    from ..context import detected_agent

    explicit = getattr(ctx.args, "agent", None)
    if explicit is not None:
        explicit = explicit.strip()
        if not settings_.MODEL.fullmatch(explicit):
            raise CliError(f"--agent {explicit!r}: amemo mcp writes as a model — model:<name> is required (lowercase Latin "
                           f"letters, digits, «_.-»)", exit=USAGE, code="bad_agent")
        return explicit
    detected = detected_agent(ctx.env)
    return detected[0] if detected is not None else ctx.settings.model_agent


def run_mcp(ctx, args) -> int:
    from psycopg_pool import PoolTimeout

    from ... import mcp_bridge
    from ...agents import seen
    from ...service import mcp
    from ..context import pending_migrations

    if not logging.getLogger().handlers:          # stdout — канал протокола: журнал только в stderr
        logging.basicConfig(level=logging.WARNING, format="amemo mcp: %(levelname)s %(name)s: %(message)s")
    if args.place is not None and not (args.place.startswith(seen.WSL) and seen.distro(args.place[len(seen.WSL):])):
        raise CliError(f"--place {args.place!r}: wsl:<name of the distribution> is required", exit=USAGE,
                       code="bad_place")
    ctx.dsn()                                     # нет AMEMO_DSN — код 1 с подсказкой
    credential = ctx.env.get("AMEMO_RUN_CREDENTIAL", "").strip() or None
    agent = _run_agent(ctx, credential) if credential else mcp_agent(ctx)

    def ready(conn) -> None:
        pending = pending_migrations(conn)
        if pending is None or pending:
            raise CliError("the database is not prepared" + (f": migrations are not applied: {', '.join(pending)}" if pending
                                                    else ": it has no amemo schema"), exit=ENV, code="not_ready")

    url = mcp_bridge.find(ctx.env, ctx.settings, lambda: _base_id(ctx))
    if url is not None:                           # служба этой базы работает — мост к её /mcp
        import sys

        place = seen.place_header(args.place) if args.place else None
        mcp_bridge.serve(mcp_bridge.Bridge(url, agent, sys.stdout.buffer, credential=credential, place=place,
                                           probe=ctx.env.get(seen.PROBE_ENV) == "1"), sys.stdin.buffer)
        return 0
    try:
        with mcp.open_stdio(ctx.settings, agent=agent, ready=ready, run_credential=credential,
                            place=seen.place(args.place)) as runtime:
            mcp.serve_stdio(runtime)
    except PoolTimeout:
        raise CliError("the database is unavailable: the connection did not open", exit=ENV, code="db_unavailable") from None
    return 0


def _run_agent(ctx, credential: str) -> str:
    """A maintenance run's agent comes from its verified credential, never from AMEMO_AS_MODEL or --agent."""
    from ...maintenance import runs

    conn = ctx.connect(limited=False)
    try:
        principal = runs.principal(conn, credential)
    finally:
        conn.close()
    if principal is None:
        raise CliError("run_credential_invalid: the run credential is not valid or has expired", exit=ENV,
                       code="run_credential_invalid")
    return principal.agent


def _base_id(ctx) -> str | None:
    """base_id базы процесса (база подготовлена — иначе CliError); соединение сразу закрывается."""
    conn = ctx.connect(limited=False)
    try:
        row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    finally:
        conn.close()
    return row[0] if row else None


# --- base ---

def run_base(ctx, args) -> int:
    from ... import api

    conn = ctx.connect()
    if args.what is None:
        if args.name is not None:
            raise CliError("amemo base: the name is set like this — amemo base name NAME", exit=2, code="usage")
        info = api.base(conn, owner=ctx.settings.agent)
        ctx.emit(info, lambda b: f"Database {b['base_id']}" + (f" «{b['name']}»" if b["name"] else "")
                 + f", amemo {b['amem_version']}\n"
                 + ", ".join(f"{k} {v}" for k, v in b["counts"].items())
                 + f"; needs you: {b['review_open']}, to compare: {b.get('to_compare', 0)}",
                 clean=False)                      # the id of the base is also the one of the main crystal
        return 0
    if args.name is None:
        info = api.base(conn)
        ctx.emit({"name": info["name"]}, info["name"] or "No database name set.")
        return 0
    info = api.base_rename(conn, args.name, agent=ctx.agent)
    ctx.emit(info, f"Database name: {info['name']}")
    return 0


# --- doctor ---

SERVICE_TIMEOUT = 3                  # с на /health службы
PORT_PROBE = 0.3                     # с на «порт слушает?»

# CI and installed clients use the original JSON names as identifiers.
_CHECK_NAMES = {
    "settings": ("настройки", "settings"),
    "database": ("база", "database"),
    "migrations": ("миграции", "migrations"),
    "base_id": ("id базы", "base ID"),
    "file_store": ("хранилище", "file store"),
    "semantic_search": ("смысловой поиск", "semantic search"),
    "documents": ("документы", "documents"),
    "ocr": ("OCR", "OCR"),
    "tokens": ("токены", "tokens"),
    "agents": ("агенты", "agents"),
    "service": ("служба", "service"),
}


def run_doctor(ctx, args) -> int:
    from ... import api, settings as settings_
    from ..context import pending_migrations

    checks = []
    lines = []
    marks = {"ok": "ok  ", "warn": "!   ", "fail": "FAIL"}

    def check(check_id: str, status: str, detail: str, *, names: tuple[str, str] | None = None) -> None:
        name, label = names or _CHECK_NAMES[check_id]
        checks.append({"id": check_id, "name": name, "status": status, "detail": detail})
        lines.append(f"{marks[status]}  {label}: {detail}")

    conn = None
    try:
        settings = ctx.settings
        check("settings", "ok", f"amemo.toml: {settings.config}" if settings.config else "from the environment")
    except settings_.SettingsError as e:
        check("settings", "fail", str(e))
        settings = None
    if settings is not None:
        if not settings.dsn:
            check("database", "fail", "set AMEMO_DSN or run amemo init --dsn …")
        else:
            try:
                conn = ctx.connect(ready=False)
                check("database", "ok", f"PostgreSQL {conn.info.server_version // 10000}")
            except Exception as e:                      # noqa: BLE001 — любой отказ входа — строка отчёта
                from .. import _auth_failed

                if _auth_failed(e):
                    check("database", "fail", "sign-in failed — check the user and password in AMEMO_DSN")
                else:
                    check("database", "fail", f"unavailable ({type(e).__name__}) — check that PostgreSQL is running "
                                              "and AMEMO_DSN is correct")
        ready = False
        if conn is not None:
            pending = pending_migrations(conn)
            if pending is None:
                check("migrations", "fail", "no amemo schema — run amemo init")
            elif pending:
                check("migrations", "fail", f"pending: {', '.join(pending)} — run amemo init")
            else:
                check("migrations", "ok", "all applied")
                ready = True
                ctx.limit(conn)
        if ready:
            info = api.base(conn)
            if info["base_id"]:
                check("base_id", "ok", info["base_id"] + (f" «{info['name']}»" if info["name"] else ""))
            else:
                check("base_id", "fail", "the crystal has no ID — run amemo init")
        root = Path(settings.data)
        lost = 0
        if ready and not (root / api.STORE_MARK).is_file():
            from ... import objects
            lost = objects.not_here(conn, ctx.store())
        if (root / api.STORE_MARK).is_file():
            check("file_store", "ok", portable.shown(root))
        elif lost:
            check("file_store", "fail", f"{portable.shown(root)}: missing OCFL root, and {lost} file versions are found "
                                       "nowhere — mount the data volume or restore the store; if the copies are "
                                       "gone, amemo init --new-store")
        else:
            check("file_store", "warn", f"{portable.shown(root)}: amemo init or the first file write will create the OCFL root")
        if ready:
            from . import embed

            check("semantic_search", *embed.doctor_line(embed.state(ctx, conn)))
        if settings.docs is None:
            check("documents", "warn", "AMEMO_DOCS is unset — sources with a path will receive a source_unresolved warning")
        elif Path(settings.docs).is_dir():
            check("documents", "ok", portable.shown(settings.docs))
        else:
            check("documents", "fail", f"{portable.shown(settings.docs)}: directory missing — check AMEMO_DOCS or mount the volume")
        _check_ocr(settings, check)
        if settings.tokens is not None:
            try:
                count = len(settings_.load_tokens(settings.tokens))
                check("tokens", "ok", f"{settings.tokens}: {count}")
            except settings_.SettingsError as e:
                check("tokens", "fail", str(e))
    _check_agents(ctx, args, check)
    _check_service(ctx, settings, check)
    ok = all(c["status"] != "fail" for c in checks)
    ctx.emit({"ok": ok, "checks": checks}, "\n".join(lines), clean=False)       # the id of the base stays
    return 0 if ok else ENV


def _check_ocr(settings, check) -> None:
    """OCR: режим, языки, папка; warn — ocr = tesseract, а языковых данных нет."""
    from . import ocr

    try:
        found = ocr.status(settings)
    except OSError as e:
        check("ocr", "fail", f"cannot read the language data directory: {e}")
        return
    if found["mode"] == "tesseract":
        check("ocr", "ok", f"tesseract, {'+'.join(found['languages'])}: {found['tessdata']}"
                           + (" (system)" if found["system"] else ""))
    elif settings.ocr == "tesseract":
        check("ocr", "warn", f"ocr = tesseract, but language data ({'+'.join(found['wanted'])}) is missing from "
                             f"{found['data']} and system tesseract. {ocr.install_hint(found)}")
    elif settings.ocr == "none":
        check("ocr", "ok", "disabled (ocr = none): text in scanned PDFs will not be recognized")
    else:
        check("ocr", "ok", f"not installed. {ocr.install_hint(found)} "
                           f"(data directory: {found['data']})")


def _check_agents(ctx, args, check) -> None:
    """Агенты глобально и в проекте; не установленные молчат, а если amemo нет нигде — одно предупреждение."""
    from ...agents import hooks, install, platforms

    project = getattr(args, "project", None)
    if project is not None:
        project = Path(project).expanduser().absolute()
        if not project.is_dir():
            check("agents", "fail", f"--project {project}: directory missing")
            return
    else:
        project = hooks.project_root(str(Path.cwd()))
    found = 0
    for agent in platforms.AGENTS:
        for where in (None, project) if project is not None else (None,):
            check_id = f"agent.{agent}.{'project' if where is not None else 'global'}"
            label = f"agent {agent}" + (f" (project {where})" if where is not None else "")
            try:
                result = install.inspect(agent, ctx.env, where)
            except OSError as e:
                check(check_id, "fail", f"cannot read agent files: {e}", names=(f"агент {agent}", label))
                continue
            if result is None:
                continue
            found += 1
            name = f"агент {agent}" + (f" (проект {where})" if where is not None else "")
            check(check_id, result.status, result.detail, names=(name, label))
    if not found:
        check("agents", "warn", "no amemo installation found for Claude Code, Codex or OpenCode — run amemo install claude-code, "
                                "amemo install codex or amemo install opencode. For a project, add --project DIR")


def _check_service(ctx, settings, check) -> None:
    """Служба: /health по AMEMO_URL; без него — на AMEMO_PORT этой машины, если порт слушает (иначе молчим)."""
    import socket
    import urllib.error
    import urllib.request

    from ... import mcp_bridge

    url = ctx.env.get("AMEMO_URL", "").strip().rstrip("/")
    if not url:
        if settings is None:
            return
        host = settings.host if settings.host not in ("0.0.0.0", "::", "") else "127.0.0.1"
        try:
            with socket.create_connection((host, settings.port), timeout=PORT_PROBE):
                pass
        except OSError:
            return                                       # служба не запущена — это не ошибка
        url = mcp_bridge.service_url(settings)
        explicit = False
    else:
        explicit = True
    try:
        with urllib.request.urlopen(f"{url}/health", timeout=SERVICE_TIMEOUT) as r:   # noqa: S310 — адрес из настроек
            body = r.read(64).decode("utf-8", "replace").strip()
            status = r.status
    except urllib.error.HTTPError as e:
        hint = "the service database is unavailable" if e.code == 503 else "check that the URL points to amemo"
        check("service", "fail" if explicit else "warn", f"{url}/health: {e.code} — {hint}")
        return
    except (OSError, ValueError) as e:
        reason = getattr(e, "reason", e)
        check("service", "fail" if explicit else "warn", f"{url}/health did not respond ({reason}) — check AMEMO_URL "
              "and verify the service is running (amemo serve or docker compose up -d amemo)")
        return
    if status == 200 and body == "ok":
        check("service", "ok", f"{url}: /health ok")
    else:
        check("service", "fail" if explicit else "warn", f"{url}/health: {status} {body!r} — expected ok from amemo")
