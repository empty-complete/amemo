"""Своя установка amemo без Docker и без прав администратора: setup и pg (amemo/localpg.py).

`amemo setup --pg-bin DIR [--data DIR] [--docs DIR] [--lang ru|en] [--port N] [--restore DIR]
[--embed [--embed-models DIR]] [--ocr ЯЗЫКИ] [--agents ПРОГРАММЫ] [--no-auto-update] [--progress]` — всё, что делает
установщик (спецификация приложения для Windows, D1), одной командой без вопросов:
1. кластер PostgreSQL в <data>/pg (initdb: роль amemo со случайным паролем, UTF8, только localhost, первый свободный
   порт от 5436), если его ещё нет;
2. amemo.toml ($AMEMO_CONFIG или ~/.config/amemo/amemo.toml, права 0600): dsn, хранилище <data>/objects, состояние
   <data>/state, бэкапы <data>/backups, docs, lang, pg_bin, pg_data, auto_update;
3. запуск кластера, база amemo и расширения vector, btree_gist (и в template1 — для backup verify); с --restore на
   место пустой базы встаёт последняя целая копия автобэкапа из этой папки (amemo/cli/first_restore.py) — действие
   человека, как --embed;
4. миграции, словари и хранилище — как amemo init;
5. --embed — смысловой поиск, как amemo embed enable (файлы модели из --embed-models или загрузка); --ocr — языки
   распознавания, как amemo ocr install; оба — действия человека: из окружения агента — отказ (код 2) до любых
   изменений;
6. --agents — подключить программы (AGENTS), каждую как кнопка «Подключить» в настройках. Не подключилась одна —
   остальные подключаются, а установка кончается как обычно: причина — в ответе, подключить её можно потом. Плагин
   для аккаунта Claude setup не собирает: это `amemo install cowork [--out FILE]`.

--progress — ход по шагам для приложения amemo для Windows: строки JSON `{"stage": …, "state": …}` в stderr
(шаги database, restore — только с --restore, store, search, ocr, agents; состояния running, done, skipped), как у
экрана установки мастера. Копию не взяли — restore, failed и причина словом в message (first_restore.Refused); кластер
и amemo.toml, если их сделал этот же запуск, убираются: папку данных можно выбрать другую. У agents в конце — left:
программы, которые не подключились (поля нет, когда подключились все).

При повторной настройке явный --lang обновляет язык установки. Без этого аргумента сохраняется прежний выбор.
Повторный запуск продолжает с того места, где остановился: кластер и amemo.toml, созданные setup, переиспользуются
(пароль не меняется). Другой --pg-bin той же мажорной версии (новый комплект приложения для Windows) — pg_bin в
amemo.toml переписывается, база остаётся; другая мажорная версия — отказ: нужен pg_upgrade. Файл настроек, который создал не setup (в нём нет pg_data этой установки), не переписывается —
отказ с подсказкой.

`amemo pg start|stop|status` — кластер из pg_bin и pg_data настроек.
"""
from __future__ import annotations

import json
import os
import secrets
import shutil
import sys
import tomllib
from pathlib import Path

from ... import portable
from ...portable import O_BINARY, home
from ..errors import ENV, USAGE, CliError
from . import add, group

# программы этого компьютера, которые подключает amemo: connections.AUTO в порядке семей (families.FAMILIES); те же —
# у мастера (desktop/src-tauri/src/programs.rs, web/src/setup/bridge.ts)
AGENTS = ("claude-code", "claude-desktop", "codex", "cursor", "vscode", "opencode", "gemini", "kimi")
OVERRIDES = ("AMEMO_DSN", "AMEMO_DATA", "AMEMO_STATE", "AMEMO_BACKUPS", "AMEMO_PG_DATA")


def register(sub, shared) -> None:
    p = add(sub, shared, "setup", "Set up local PostgreSQL, amemo.toml, the crystal, search and agents.",
            run_setup)
    p.add_argument("--pg-bin", metavar="DIR", type=Path, required=True,
                   help="PostgreSQL 18+ binaries with pgvector (initdb, pg_ctl, postgres)")
    p.add_argument("--data", metavar="DIR", type=Path, help="data directory (default ~/amemo-data)")
    p.add_argument("--docs", metavar="DIR", type=Path, help="directory containing documents cited by amemo")
    p.add_argument("--port", type=int, help="PostgreSQL port (default: first available port starting at 5436)")
    p.add_argument("--restore", metavar="DIR", type=Path,
                   help="begin with the newest whole copy of the auto backup in this folder (person agents only)")
    p.add_argument("--embed", action="store_true", help="enable semantic search (person agents only)")
    p.add_argument("--embed-models", metavar="DIR", type=Path,
                   help="use local model files in fastembed cache layout to skip the download")
    p.add_argument("--ocr", metavar="LANGUAGES", help="enable comma-separated Tesseract languages (person agents only)")
    p.add_argument("--agents", metavar="LIST", help=f"comma-separated programs to connect: {','.join(AGENTS)}")
    p.add_argument("--no-auto-update", action="store_true",
                   help="let the installer handle updates (sets auto_update = false)")
    p.add_argument("--progress", action="store_true",
                   help="write each setup stage as a JSON line to stderr for the Windows app")

    _, inner = group(sub, shared, "pg", "Manage the local PostgreSQL cluster created by amemo setup.")
    for name, help_ in (("start", "Start the cluster."), ("stop", "Stop the cluster."),
                        ("status", "Show whether the cluster is running.")):
        add(inner, shared, name, help_, run_pg)


# --- настройки ---

def _config_path(ctx) -> Path:
    explicit = ctx.env.get("AMEMO_CONFIG", "").strip()
    return Path(explicit).expanduser() if explicit else home(ctx.env) / ".config" / "amemo" / "amemo.toml"


def _toml(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return json.dumps(str(value), ensure_ascii=False)        # строка JSON — допустимая базовая строка TOML


def _write_private(path: Path, text: str) -> None:
    """Файл атомарно, с правами 0600 (в amemo.toml — пароль в dsn)."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | O_BINARY, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as out:
            out.write(text)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def write_config(path: Path, values: dict) -> None:
    """amemo.toml целиком."""
    lines = ["# amemo settings (amemo setup). The DSN contains a password. Only the owner should read this file."]
    lines += [f"{key} = {_toml(value)}" for key, value in values.items() if value is not None]
    _write_private(path, "\n".join(lines) + "\n")


def set_config_value(path: Path, key: str, value) -> None:
    """Replace a top-level setting or insert it before the first table."""
    lines = path.read_text(encoding="utf-8").splitlines()
    start = end = 0
    while start < len(lines) and not lines[start].lstrip().startswith("["):
        end += 1
        try:
            entry = tomllib.loads("\n".join(lines[start:end]))
        except tomllib.TOMLDecodeError:
            if end == len(lines):
                raise
            continue  # Multiline strings and arrays can contain lines that look like keys.
        if key in entry:
            break
        start = end
    lines[start:end] = [f"{key} = {_toml(value)}"]
    _write_private(path, "\n".join(lines) + "\n")


def _existing(ctx, path: Path, pg_data: Path):
    """Прежние настройки этой же установки (повторный setup) или None; чужой amemo.toml — отказ."""
    from ... import settings as settings_

    if not path.exists():
        return None
    try:
        found = settings_.load({k: v for k, v in ctx.env.items() if not k.startswith("AMEMO_") or k == "AMEMO_CONFIG"})
    except settings_.SettingsError as e:
        raise CliError(f"{path}: {e}", exit=ENV, code="bad_config") from None
    if found.pg_data is None or Path(found.pg_data).resolve() != pg_data.resolve() or not found.dsn:
        raise CliError(f"{path}: the settings file already exists and was not made by this installation — setup does not rewrite it",
                       exit=USAGE, code="config_exists",
                       hint="set another file in AMEMO_CONFIG or move the previous one, then repeat amemo setup")
    return found


def _agents(raw: str | None) -> list[str]:
    if not raw:
        return []
    names = [x.strip() for x in raw.split(",") if x.strip()]
    wrong = [x for x in names if x not in AGENTS]
    if wrong:
        raise CliError(f"--agents: unknown {', '.join(wrong)} — allowed are {', '.join(AGENTS)}", exit=USAGE,
                       code="bad_agents",
                       hint="the plugin for a Claude account: amemo install cowork" if "cowork" in wrong else None)
    return list(dict.fromkeys(names))


def _connect(ctx, name: str):
    """Подключить программу name; ответ — connections.Result, отказ — в нём же.

    Claude Code — прямо или через установленный плагин (install.prefer_plugin). Плагин лишь для приложения Claude
    не снимает прямую установку в редакторе. Описание amemo, которое человек написал сам, остаётся у любой программы.
    При годной общей копии плагина (synced) команду в настройки приложения Claude добавляет только кнопка
    самого приложения (connections.own_button_only)."""
    from ...agents import connections, install

    env, state = ctx.env, ctx.settings.state
    if name == "claude-code":
        try:
            with connections.connect_lock(env, state):
                report, _ = install.prefer_plugin(env)
                connections.keep_off(env, state, False)     # Claude Code is chosen again: «Отключить» no longer holds
        except (install.InstallError, install.AgentCommandError, OSError) as e:
            return connections.Result(name, False, error=str(e))
        return connections.Result(name, True, bool(report.changes or report.commands),
                                  notes=[*report.notes, *report.warnings])
    now = connections.row(connections.BY_ID[name], env)
    if now.way == "manual":
        return connections.Result(name, True, notes=[install.OWN_ENTRY])
    if connections.own_button_only(now, env):
        return connections.Result(name, True, notes=[connections.ACCOUNT_COPY])
    return connections.connect(name, env, state_dir=state)


# --- setup ---

def run_setup(ctx, args) -> int:
    from ... import localpg, settings as settings_
    from .. import first_restore
    from . import embed as embed_cmd, ocr as ocr_cmd
    from .agents import _result_line
    from .setup import prepare

    agents = _agents(args.agents)
    config = _config_path(ctx)
    language = getattr(args, "lang", None)
    if not config.exists() and ctx.env.get("AMEMO_CONFIG", "").strip():
        # AMEMO_CONFIG указывает на файл, который setup только напишет: до того настройки (агент) — без него
        try:
            ctx._settings = settings_.load({k: v for k, v in ctx.env.items() if k != "AMEMO_CONFIG"})
        except settings_.SettingsError as e:
            raise CliError(str(e), exit=ENV, code="bad_config") from None
    if (args.embed or args.ocr or args.restore) and not ctx.is_person:         # отказ до любых изменений
        from ... import api

        what = ("restores a crystal from a copy" if args.restore else
                "turns on semantic search" if args.embed else "installs OCR languages")
        raise api.Forbidden(f"only a person (person:) {what}, not {ctx.agent}: setup with --embed, --ocr or --restore "
                            f"is run by a person")
    if args.embed_models and not args.embed:
        raise CliError("--embed-models goes only with --embed", exit=USAGE, code="bad_args")
    overridden = [var for var in OVERRIDES if ctx.env.get(var, "").strip()]
    if overridden:
        raise CliError(f"{', '.join(overridden)} in the environment would override the settings that setup writes", exit=USAGE,
                       code="env_overrides", hint="remove these variables from the environment and repeat amemo setup")
    data = (args.data or home(ctx.env) / "amemo-data").expanduser().absolute()
    cluster = localpg.Cluster(args.pg_bin.expanduser().absolute(), data / "pg")
    try:
        major = cluster.check()
    except localpg.LocalPgError as e:
        raise CliError(str(e), exit=ENV, code="pg_bin") from None

    def stage(name: str, state: str, **more) -> None:
        if args.progress:
            print(json.dumps({"stage": name, "state": state, **more}), file=sys.stderr, flush=True)

    previous = _existing(ctx, config, cluster.data)
    steps = []
    stage("database", "running")
    try:
        if previous is None:
            port = args.port or localpg.free_port()
            password = secrets.token_urlsafe(24)
            if not cluster.exists:
                cluster.init(password, port)
                steps.append(f"PostgreSQL {major} cluster: {cluster.data}, port {port}")
            else:
                raise CliError(f"{cluster.data}: the cluster already exists but has no settings — the password is unknown",
                               exit=ENV, code="cluster_orphan",
                               hint="choose another data folder (--data) or delete the previous cluster yourself")
            values = {"dsn": localpg.dsn(password, port), "data": data / "objects", "docs": args.docs,
                      "state": data / "state", "backups": data / "backups",
                      "lang": language,
                      "pg_bin": localpg.native(cluster.bin), "pg_data": cluster.data,      # pg_dump бэкапа — оттуда же
                      "auto_update": False if args.no_auto_update else None}
            write_config(config, values)
            steps.append(f"Settings: {config}")
        else:
            steps.append(f"Using existing settings: {config}")
            wanted = localpg.native(cluster.bin)
            if str(previous.pg_bin or "") != wanted:
                # новый комплект приложения: те же данные, программы PostgreSQL из другой папки
                on_disk = (cluster.data / "PG_VERSION").read_text(encoding="utf-8").strip()
                if on_disk != str(major):
                    raise CliError(f"the cluster {cluster.data} is PostgreSQL {on_disk}, but the programs in {cluster.bin} are "
                                   f"{major}: data of another major version cannot be opened without pg_upgrade", exit=ENV,
                                   code="pg_major")
                set_config_value(config, "pg_bin", wanted)
                steps.append(f"PostgreSQL binaries: {wanted}")
            if language is not None and language != previous.lang:
                set_config_value(config, "lang", language)
        if cluster.start():
            steps.append("Cluster started")
        ctx._settings = settings_.load(ctx.env)
        from psycopg.conninfo import make_conninfo

        admin = make_conninfo(ctx.dsn(), dbname="postgres")
        ctx._conns.append(first_restore.alone(admin))        # до конца команды: с базой setup работает и дальше
        steps += localpg.ensure_database(admin)
        if first_restore.settle(admin, ctx.settings, config):
            steps.append("Finished the restore that was cut")
        stage("database", "done")
        if args.restore:
            stage("restore", "running")
            try:
                copy = first_restore.run(args.restore.expanduser().absolute(), admin, ctx.settings, config)
            except first_restore.Refused as e:
                if previous is None:
                    first_restore.undo(cluster, ctx.settings, config)
                stage("restore", "failed", message=e.code)
                raise CliError(str(e), exit=ENV, code=f"restore_{e.code}") from None
            steps.append(f"Restored from: {copy}" if copy else "The copy is in place already")
            stage("restore", "done")
        # копия несёт имя своего человека (agent в amemo.toml): дальше setup работает от него
        ctx._settings, ctx._agent = settings_.load(ctx.env), None
    except localpg.LocalPgError as e:
        raise CliError(str(e), exit=ENV, code="local_pg") from None

    stage("store", "running")
    applied, base, root = prepare(ctx)
    stage("store", "done")
    result = {"base_id": base["base_id"], "config": str(config), "pg_data": str(cluster.data),
              "pg_bin": str(cluster.bin), "port": cluster.port(), "store": portable.shown(root),
              "migrations_applied": applied, "steps": steps, "embed": None, "ocr": None, "agents": []}

    stage("search", "running" if args.embed else "skipped")
    if args.embed:
        if args.embed_models:
            from ... import embed

            target = embed.models_dir()
            shutil.copytree(args.embed_models.expanduser(), target, dirs_exist_ok=True)
            steps.append(f"Model files: {target}")

        class _Yes:
            yes = True
        result["embed"] = embed_cmd.enable(ctx, _Yes())
        stage("search", "done")
    stage("ocr", "running" if args.ocr else "skipped")
    if args.ocr:
        result["ocr"] = ocr_cmd.install(ctx, ocr_cmd.languages_of([args.ocr]))
        stage("ocr", "done")
    stage("agents", "running" if agents else "skipped")
    for name in agents:
        done = _connect(ctx, name)
        if args.progress and not done.ok:      # the Windows app reads only stderr: the reason goes to its log
            ctx.note(f"amemo: {name}: {done.error}")
        result["agents"].append({"agent": name, **done.to_json()})
    if agents:
        # link: VS Code без команды code добавит amemo по ссылке, которую открывает человек
        left = [a["agent"] for a in result["agents"] if not a["ok"] or a["left"] == "link"]
        stage("agents", "done", **({"left": left} if left else {}))

    def text(r):
        lines = [f"amemo is ready: crystal {r['base_id']}, PostgreSQL at 127.0.0.1:{r['port']}",
                 *(f"  {s}" for s in r["steps"]), f"  File store: {r['store']}"]
        if r["embed"]:
            lines.append(f"  Semantic search: {r['embed']['model']['name']}")
        if r["ocr"]:
            got = [x["language"] for x in r["ocr"]["installed"]] + r["ocr"]["already"]
            lines.append(f"  OCR languages: {', '.join(got)}")
        for a in r["agents"]:
            lines += [f"  Agent {_result_line(a)}", *(f"    {note}" for note in a["notes"])]
        lines.append("Run amemo serve to open the web interface at http://127.0.0.1:8767/ui/. "
                     "After a reboot, run amemo pg start.")
        return "\n".join(lines)
    ctx.emit(result, text, clean=False)                       # the id of the base stays
    return 0


# --- pg ---

def run_pg(ctx, args) -> int:
    from ... import localpg

    action = args.pg_command
    s = ctx.settings
    if s.pg_bin is None or s.pg_data is None:
        raise CliError("no local PostgreSQL cluster configured: both pg_bin and pg_data are required",
                       exit=ENV, code="no_local_pg",
                       hint="run amemo setup to create a local cluster, or start your external database separately")
    cluster = localpg.Cluster(Path(s.pg_bin), Path(s.pg_data))
    try:
        if action == "start":
            changed = cluster.start()
        elif action == "stop":
            changed = cluster.stop()
        else:
            changed = False
        running = cluster.running()
        port = cluster.port()
    except localpg.LocalPgError as e:
        raise CliError(str(e), exit=ENV, code="local_pg") from None
    result = {"action": action, "changed": changed, "running": running, "pg_data": str(cluster.data), "port": port}
    state = "running" if running else "stopped"
    suffix = f" (already {state})" if not changed and action != "status" else ""
    ctx.emit(result, f"PostgreSQL {state}: {cluster.data}, port {port}{suffix}")
    return 0
