"""Бэкап и восстановление: дамп PostgreSQL с манифестом, полный снимок с копией OCFL, проверенное восстановление.

  create(dsn, backup_dir) — pg_dump -Fc в backup_dir/ГГГГ-ММ-ДДTЧЧ-ММ-ССZ.dump и манифест .json рядом;
    после проверки новой пары — ротация: остаются последние keep (14) полных пар.
  snapshot(dsn, objects_root, snapshot_dir) — полный снимок: дамп с манифестом, копия хранилища объектов
    и корневой манифест, связывающий их по base_id и SHA-256; каталог появляется одним переименованием.
  restore(source, dsn, objects_root=None) — восстановление дампа или снимка в пустую базу (и пустую папку объектов);
    всё проверяется до записи, после — base_id, миграции, числа записей и версии файлов.
  verify(source, dsn) — настоящее пробное восстановление во временную базу того же сервера и поиск; база удаляется.
Источник restore и verify — ещё и копия автобэкапа (amemo/autobackup.py): её список .json, своя папка с files/ или
папка, которую выбрал человек (тогда — последняя целая копия).

Дамп и числа записей в манифесте берутся из одного снимка транзакции (pg_export_snapshot → pg_dump --snapshot):
манифест описывает ровно то, что лежит в дампе; таймауты простоя в этой транзакции отключены — долгий pg_dump её
не обрывает. pg_dump и pg_restore запускаются без shell, параметры — списком;
пароль из DSN передаётся через окружение процесса (PGPASSWORD) и не попадает ни в argv, ни в манифест, ни в ошибку.
Нужен клиент PostgreSQL 18: каталог с pg_dump и pg_restore — в AMEMO_PG_BIN или в PATH.
pg_restore идёт с --no-comments: у схемы amemo комментариев нет, а COMMENT ON EXTENSION vector из дампа требует
владельца расширения — роль amemo без прав суперпользователя (своя установка PostgreSQL, Neon, Supabase), у которой
vector создал суперпользователь, иначе не восстановила бы свою же копию.

Готовая копия — это пара «дамп + манифест», у которой манифест читается и размер дампа сходится. Пишется она так:
временный файл занимается атомарно (O_EXCL — два процесса в одну секунду его не делят), pg_dump пишет в него →
fsync → переименование; затем манифест так же; новая пара проверяется по SHA-256, не прошла — удаляется. Сбой
по дороге оставляет .tmp или дамп без манифеста — ни то, ни другое копией не считается и последнюю хорошую копию
не вытесняет; такие остатки сами не удаляются. Существующая копия не перезаписывается, ротация не трогает новую.

Снимок берёт блокировку записи объектов, затем снимок транзакции; в нём читает список версий файлов и копирует
хранилище, отпускает блокировку и только потом запускает pg_dump с тем же снимком: в копии ровно версии, известные
дампу, — это проверяется по digest. В снимок входят только дамп, его манифест и корень OCFL: настройки, .env, кэш
моделей и журналы — нет.

Восстановление снимка сверяет копию хранилища и список версий файлов из манифеста до записи в базу. Если сверка
после pg_restore (base_id, миграции, числа записей, версии) не сошлась, восстановление останавливается, но
восстановленная база остаётся: её нужно пересоздать вручную.

Vault backup versus portable bundle. A backup is the whole vault: original authorship, the link review store
(proposals, verdicts with their run evidence, owner vetoes), splits with their stages and undo reports, molecules with
their history, capture receipts and the author's exact strings come back exactly. Automatic work does not: run_credential
rows never go into a new dump (NO_DATA), and restore (_quiesce) revokes credentials an older dump carried, fails runs
still marked running, and releases the maintenance lease and reviewers' and agents' claims. Owner switches stay,
except cloud access: its tokens and codes are never dumped, and a restore turns it off and revokes every grant.
A bundle (amemo/bundle.py) carries records, authorship, splits and molecules to another vault, never review evidence.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

import psycopg
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from . import lang, places
from .objects import OBJECTS_LOCK, had_copies
from .portable import fsync_path, long_path
from .ocfl_store import ObjectStore, StoreError
from .search import SEARCH_TEXT_VERSION, UNICODE_CASE_PROJECTION, projection_version

FORMAT = 1
KEEP = 14
AUTO = "amemo.auto"              # вид списка автобэкапа (amemo/autobackup.py): дамп рядом, файлы — в files/ по sha256
SHA = re.compile(r"[0-9a-f]{64}")
PG_MAJOR = 18                    # клиент не старше сервера: 18 читает и пишет и 16, и 18
NAME = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$")
COUNTED = ("atom", "atom_revision", "link", "source", "object", "object_version", "atom_use", "changeset",
           "review_item", "verification", "atom_property", "import_history", "folder", "folder_log", "task")
# Tables counted only until a migration removes them (objects-as-atoms, 0029): a dump taken before it restores into
# a base that still has them, and restore compares the manifest with that base before the next start migrates it.
COUNTED_UNTIL = {"0029_objects_as_atoms.sql": ("entity", "entity_revision")}
# Tables counted only once their migration is applied: a dump taken before it restores into a base without them,
# and restore compares the manifest counts with the restored base as a whole (link review lifecycle, 0014/0015).
COUNTED_SINCE = {"0014_link_review.sql": ("link_run", "link_proposal", "link_review", "link_veto"),
                 "0015_maintenance.sql": ("maintenance_run",),
                 "0016_submit_receipt.sql": ("submit_receipt",),
                 "0017_derived.sql": ("derived_op", "derived_part", "molecule", "molecule_member", "molecule_event"),
                 "0032_crystal.sql": ("crystal", "crystal_log"),
                 "0033_team.sql": ("member", "access_token", "invitation", "access_log"),
                 "0035_member_model.sql": ("member_model",),
                 # keys of people and computers and the signatures of revisions (net-5); the secret itself lives in
                 # <state>/keys, never in the base, and no copy carries it (KEYS_NOTE)
                 "0061_keys.sql": ("key_public", "person_key", "computer_key", "revision_signature", "person_was",
                                   "written_here"),
                 # people (net-4): cards and the person's own decisions go into a copy — the old cards are needed for
                 # «Проверить», and a removed card must not come back after a restore; people_there does not (NO_DATA)
                 "0064_people.sql": ("people_card", "people_note"),
                 # one record in several crystals (net-2): which cloud rows are one record (far_page is not copied)
                 "0063_same.sql": ("atom_family",),
                 # the signed changes of the owner (a20): without them a restored server could not lead the members on
                 "0087_owner_step.sql": ("crystal_owner_step",),
                 # «Новое»: what the person put off must not ask again after a restore, and an answer can still go back
                 "0094_needs.sql": ("need_mark", "need_answer"),
                 # what agents may do in a crystal: a restore must not open to them what the person has closed
                 "0096_crystal_rights.sql": ("crystal_right",),
                 # requests in notes: without them he would read the same notes again and ask what was answered
                 "0097_notes.sql": ("note_read", "note_mark", "name_word")}
# Added to the manifest after the first dumps containing these migrations had already been written.
EXTENDED_COUNTS = {"0018_verbatim.sql": ("revision_verbatim",),
                   "0019_enrichment.sql": ("kind_pin", "kind_event", "enrich_proposal", "enrich_review"),
                   "0022_kind_alias.sql": ("kind_alias",),
                   "0025_agent_chat.sql": ("agent_chat_turn",)}
# Tables whose rows never go into a dump: run_credential holds hashes of one-run Bearer secrets of automatic agent
# runs (0015). A copy is not a way to bring a credential back; restore also revokes any an older dump carried.
# keeper_account and own_model hold provider keys (0030, 0093): a dump never carries them.
# remote holds the plain tokens of the cloud crystals this person joined (0033, kept like Catalyst keys): a copy never
# carries them either; after a restore the person adds the crystal again (amemo remote add with a device invitation).
# sync_known and sync_outbox describe the exchange with that server (0036) and go with remote, and so does cloud_file
# (0072): a table with a key to a table left out here is left out too, or restore fails on its key
# (tests/test_backup.py::test_no_row_of_a_dump_points_at_a_table_left_out).
# The copy itself stays in the dump with crystal.mirror (0059), origin and parents of its rows, and the local
# version_pair and version_answer, and mirror_object (the objects of the copy with the server's ids, what
# sync_object knew): restore adopts it again as a detached connection (remote.adopt).
# model_run and limit_reading are numbers about this computer's programs (0091); catalyst_notice stays in the dump, or a
# restore would ask again what the person already refused.
NO_DATA = ("catalyst_research_offer", "catalyst_research_grant", "document_attachment",
           "catalyst_team", "catalyst_team_commit", "catalyst_team_preview", "catalyst_role_state",
           "catalyst_revision_topic", "catalyst_report", "catalyst_snapshot_item", "catalyst_report_dependency", "catalyst_revision_unit",
           "catalyst_finding", "ontology_preview", "catalyst_turn_job", "catalyst_text_proposal", "catalyst_app_lease", "catalyst_job", "catalyst_request", "catalyst_step", "catalyst_decision", "catalyst_usage",
           "model_run", "limit_reading",
           "run_credential", "keeper_account", "own_model", "remote", "asked", "sync_known", "sync_outbox",
           "sync_object", "sync_parked",
           "sync_fetch", "oauth_token", "oauth_request", "people_there", "far_page", "cloud_file")      # токены и коды облачных чатов в копию не идут
# One line for amemo backup create: the person's secret (<state>/keys) is not in a copy of the base.
KEYS_NOTE = "The private key is not in the copy: keep the key file or the 12 words."
RESTORED_REASON = "restored from a backup"
VERIFY_AGENT = "model:amemo-backup-verify"
CHUNK = 1 << 20
HEADER_LINES = 50               # SET в заголовке SQL от pg_restore — в первых строках, до данных


class BackupError(RuntimeError):
    """code — вид отказа для мастера (amemo/cli/first_restore.py): several — копий несколько, newer — копия более новой
    amemo, tool — не копия, а программы PostgreSQL этого компьютера; прочее — check: копия не сошлась."""

    def __init__(self, message: str, code: str = "check"):
        super().__init__(message)
        self.code = code


# Клиент PostgreSQL


def _arg(path: Path) -> str:
    """Путь файла для pg_dump, pg_restore: в Windows — с короткими именами папок вместо символов вне кодовой страницы
    ANSI (amemo/localpg.py native); сам файл может ещё не существовать."""
    from .localpg import LocalPgError, native

    path = Path(path)
    try:
        return native(path.parent) + os.sep + path.name
    except LocalPgError as e:
        raise BackupError(str(e)) from None


def _configured_bin() -> str | None:
    from . import settings

    try:
        found = settings.load().pg_bin
    except settings.SettingsError:
        return None
    return str(found) if found else None


def _tool(name: str) -> str:
    """pg_dump / pg_restore версии не ниже 18: из AMEMO_PG_BIN, pg_bin amemo.toml (его пишет amemo setup) или PATH;
    иначе — понятная ошибка, а не пропуск."""
    folder = os.environ.get("AMEMO_PG_BIN") or _configured_bin()
    # which и с папкой: на Windows имя дополняется .exe (PATHEXT)
    path = shutil.which(name, path=folder) if folder else shutil.which(name)
    if not path or not os.access(path, os.X_OK):
        raise BackupError(f"no {name}: the PostgreSQL {PG_MAJOR} client is required — its folder goes to AMEMO_PG_BIN, "
                          f"to pg_bin of amemo.toml or to PATH", code="tool")
    try:
        out = subprocess.run([path, "--version"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                             check=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError) as e:
        raise BackupError(f"{name} does not start: {e}", code="tool") from e
    match = re.search(r"\(PostgreSQL\) (\d+)", out)
    if not match or int(match.group(1)) < PG_MAJOR:
        raise BackupError(f"{name}: version {PG_MAJOR} or newer is required, not {out.strip() or 'unknown'}",
                          code="tool")
    return path


def _version(path: str) -> str:
    return subprocess.run([path, "--version"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                          check=True, timeout=30).stdout.strip()


def _client(dsn: str) -> tuple[str, dict, str | None]:
    """conninfo без пароля для --dbname, окружение с PGPASSWORD и сам пароль — чтобы вычистить его из ошибок."""
    params = conninfo_to_dict(dsn)
    password = params.pop("password", None)
    env = dict(os.environ)
    if password:
        env["PGPASSWORD"] = password
    return make_conninfo(**params), env, password


def _run(argv: list[str], env: dict, password: str | None, stage: str, *, stdin=None) -> None:
    try:
        result = subprocess.run(argv, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace",
                                check=False, stdin=stdin)
    except OSError as e:
        raise BackupError(f"{stage}: {argv[0]} does not start: {e}", code="tool") from None
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()[-2000:]
        if password:
            detail = detail.replace(password, "***")
        raise BackupError(f"{stage}: {Path(argv[0]).name} exited with code {result.returncode}: {detail}", code="tool")


def _close(stream) -> None:
    try:
        stream.close()
    except OSError:
        pass


def _restore_via_sql(pg_restore: str, psql: str, dump: list[str], conninfo: str, env: dict, password: str | None, *,
                     stdin=None) -> None:
    """pg_restore 18 начинает восстановление с SET transaction_timeout — такого параметра нет у серверов до 17.
    Поэтому для них: pg_restore -1 пишет SQL одной транзакцией, из его заголовка эта строка убирается, psql выполняет
    его и останавливается на первой ошибке. Все COMMIT вне данных COPY придерживаются, и один COMMIT пишется в конце,
    только когда pg_restore завершился успешно: оборванный на середине pg_restore оставляет psql без COMMIT, и сервер
    откатывает всё. dump — путь дампа последним аргументом или пусто: дамп идёт из stdin."""
    with tempfile.TemporaryFile() as restore_err, tempfile.TemporaryFile() as psql_err:
        producer = subprocess.Popen([pg_restore, "--single-transaction", "--file=-", "--no-owner",
                                     "--no-privileges", "--no-comments", *dump],
                                    stdin=stdin, stdout=subprocess.PIPE, stderr=restore_err, env=env)
        consumer = subprocess.Popen([psql, "--no-psqlrc", "--quiet", "--no-password", "--set=ON_ERROR_STOP=1",
                                     f"--dbname={conninfo}"],
                                    stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=psql_err, env=env)
        psql_stopped, in_copy = False, False
        try:
            try:
                consumer.stdin.write(b"BEGIN;\n")
                for number, line in enumerate(producer.stdout):
                    stripped = line.strip()
                    if in_copy:
                        in_copy = stripped != b"\\."              # данные COPY — до строки «\.»
                    elif stripped.startswith(b"COPY ") and stripped.endswith(b"FROM stdin;"):
                        in_copy = True
                    elif stripped == b"COMMIT;":
                        continue                                  # фиксирует только наш COMMIT в конце
                    elif number < HEADER_LINES and stripped == b"SET transaction_timeout = 0;":
                        continue
                    consumer.stdin.write(line)
                if producer.wait() == 0:
                    consumer.stdin.write(b"COMMIT;\n")
            except BrokenPipeError:
                psql_stopped = True                       # psql остановился на ошибке — она в его stderr
        except BaseException:                             # прерывание: оба процесса — сразу, без COMMIT
            producer.kill()
            consumer.kill()
            raise
        finally:
            _close(producer.stdout)
            _close(consumer.stdin)
            produced, consumed = producer.wait(), consumer.wait()
        # причина — первой: psql перестал читать — его ошибка; иначе упавший pg_restore
        failed = [(name, code, err) for name, code, err in
                  (("psql", consumed, psql_err), ("pg_restore", produced, restore_err)) if code != 0]
        if not psql_stopped and produced != 0:
            failed.sort(key=lambda item: item[0] != "pg_restore")
        parts = []
        for name, code, err in failed:
            err.seek(0)
            detail = err.read().decode("utf-8", "replace").strip()[-2000:]
            if password:
                detail = detail.replace(password, "***")
            parts.append(f"{name} exited with code {code}: {detail}")
        if parts:
            raise BackupError("pg_restore: " + "; ".join(parts))


def _with_db(dsn: str, dbname: str) -> str:
    params = conninfo_to_dict(dsn)
    params["dbname"] = dbname
    return make_conninfo(**params)


# Файлы


def _stamp(now: datetime | None) -> tuple[str, str]:
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None or now.utcoffset() is None:
        raise BackupError("now: a time with a time zone is required")
    now = now.astimezone(timezone.utc)
    return now.strftime("%Y-%m-%dT%H-%M-%SZ"), now.isoformat()


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(CHUNK), b""):
            h.update(chunk)
    return h.hexdigest()


_fsync = fsync_path                     # файл или папка; папка на Windows — ничего (portable.fsync_dir)


def _place(tmp: Path, final: Path) -> None:
    """Готовый файл — на место без перезаписи: жёсткая ссылка не заменяет существующий файл (копию, только что
    сделанную другим процессом в ту же секунду). На файловой системе без жёстких ссылок — переименование."""
    try:
        os.link(tmp, final)
    except FileExistsError:
        tmp.unlink(missing_ok=True)
        raise BackupError(f"{final.name} already exists — an existing copy is not overwritten") from None
    except OSError:
        if final.exists():
            tmp.unlink(missing_ok=True)
            raise BackupError(f"{final.name} already exists — an existing copy is not overwritten") from None
        os.replace(tmp, final)
    else:
        tmp.unlink()
    _fsync(final.parent)


def _write_json(path: Path, data: dict, *, exclusive: bool = False) -> None:
    """JSON атомарно: временный файл, fsync, переименование (exclusive — без перезаписи), fsync папки."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    _fsync(tmp)
    if exclusive:
        _place(tmp, path)
        return
    os.replace(tmp, path)
    _fsync(path.parent)


def _read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise BackupError(f"{path}: the manifest is not readable: {e}") from None
    if not isinstance(data, dict):
        raise BackupError(f"{path}: the manifest is not a JSON object")
    return data


def _inside(root: Path, rel: str, what: str) -> Path:
    """Путь из манифеста — относительный, без «..», внутри root и не через ссылку."""
    if not isinstance(rel, str) or not rel or "\\" in rel or "\x00" in rel:
        raise BackupError(f"{what}: a path that is not allowed {rel!r}")
    pure = PurePosixPath(rel)
    if pure.is_absolute() or ".." in pure.parts or pure.parts[0] in ("", "."):
        raise BackupError(f"{what}: the path {rel!r} leaves the root")
    path = root.joinpath(*pure.parts)
    current = root
    for part in pure.parts:
        current = current / part
        if current.is_symlink():
            raise BackupError(f"{what}: {rel!r} is a symbolic link")
    if root.resolve() not in path.resolve().parents:
        raise BackupError(f"{what}: the path {rel!r} leaves the root")
    return path


# Дамп и манифест


def counted_tables(applied: set[str], *, extended_counts: bool = True) -> tuple[str, ...]:
    """Таблицы, чьи строки считает манифест базы с миграциями applied."""
    since = COUNTED_SINCE | EXTENDED_COUNTS if extended_counts else COUNTED_SINCE
    until = tuple(t for name, tables in COUNTED_UNTIL.items() if name not in applied for t in tables)
    return COUNTED + until + tuple(t for name, tables in since.items() if name in applied for t in tables)


def _facts(conn: psycopg.Connection, *, extended_counts: bool = True) -> dict:
    """base_id, миграции, числа записей и пробный запрос — в той же транзакции, что снимок дампа."""
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    if row is None:
        raise BackupError("the base has no base_id — this is not an amemo base, or db.prepare has not run yet")
    migrations = [{"name": name, "sha256": digest} for name, digest in
                  conn.execute("SELECT name, sha256 FROM schema_migrations ORDER BY name")]
    applied = {m["name"] for m in migrations}
    counted = counted_tables(applied, extended_counts=extended_counts)
    counts = {table: conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in counted}
    # пробный атом — тот, чья подпись (любого языка: amemo.lang.sql) даёт непустой полнотекстовый запрос и находит
    # его поисковый документ
    label = lang.sql("r.payload->'label'")
    # Дамп читается без обновления базы, в том числе перед переносом со старого PostgreSQL.
    query = lang.tsquery("p.label", legacy_case=projection_version(conn) < UNICODE_CASE_PROJECTION)
    probe = conn.execute(
        f"SELECT p.atom_id, p.label FROM (SELECT r.atom_id, r.recorded_at, {label} AS label FROM atom_current r "
        "JOIN atom a ON a.id = r.atom_id "
        "WHERE a.status IN ('draft', 'needs_review', 'auto_verified', 'verified')) p "
        "JOIN search_document d ON d.target = 'atom' AND d.record_id = p.atom_id "
        f"WHERE p.label IS NOT NULL AND numnode({query}) > 0 AND d.search_vector @@ {query} "
        "ORDER BY p.recorded_at DESC, p.atom_id LIMIT 1").fetchone()
    return {
        "base_id": row[0], "migrations": migrations, "counts": counts,
        "server_version": conn.execute("SHOW server_version").fetchone()[0],
        "probe": {"ref": f"atm:{probe[0]}", "query": probe[1]} if probe else None,
    }


def _dump(dsn: str, backup_dir: Path, name: str, created_at: str, *, during=None, run=None) -> dict:
    """Пара дамп + манифест; during(conn) вызывается в транзакции снимка до pg_dump (так снимок копирует объекты).
    run — чем запускать pg_dump вместо _run (автобэкап: ниже приоритет, можно прервать)."""
    backup_dir.mkdir(parents=True, exist_ok=True)
    dump, manifest = backup_dir / f"{name}.dump", backup_dir / f"{name}.json"
    tmp = backup_dir / f"{name}.dump.tmp"
    if dump.exists() or manifest.exists() or manifest.with_name(manifest.name + ".tmp").exists():
        raise BackupError(f"the copy {name} already exists — an existing copy is not overwritten")
    pg_dump = _tool("pg_dump")
    conninfo, env, password = _client(dsn)
    try:
        os.close(os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))     # временный файл — только наш
    except FileExistsError:
        raise BackupError(f"the copy {name} is being written, or is left from a failure ({tmp.name})") from None
    try:
        with psycopg.connect(dsn) as conn:                   # не autocommit: снимок живёт, пока жива транзакция
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            conn.execute("SET LOCAL idle_in_transaction_session_timeout = 0")       # pg_dump может идти долго
            if conn.info.server_version >= 170000:
                conn.execute("SET LOCAL transaction_timeout = 0")
            snapshot = conn.execute("SELECT pg_export_snapshot()").fetchone()[0]
            if during is not None:
                during(conn)                                 # первым: снимок держит блокировку объектов как можно короче
            facts = _facts(conn)
            (run or _run)([pg_dump, "--format=custom", f"--snapshot={snapshot}", "--no-password",
                           f"--file={_arg(tmp)}", *(f"--exclude-table-data={table}" for table in NO_DATA),
                           f"--dbname={conninfo}"], env, password, "pg_dump")
            try:
                conn.rollback()
            except psycopg.Error:
                pass                                         # pg_dump уже прочитал снимок — дамп цел
    except psycopg.Error as e:
        tmp.unlink(missing_ok=True)
        raise BackupError(f"database: {type(e).__name__}: {str(e).replace(password, '***') if password else e}") from None
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    _fsync(tmp)
    size, digest = tmp.stat().st_size, _sha256(tmp)
    _place(tmp, dump)
    data = {"format": FORMAT, "kind": "amemo.pg_dump", "file": dump.name, "size": size, "sha256": digest,
            "created_at": created_at, "pg_dump_version": _version(pg_dump),
            "search_text_version": SEARCH_TEXT_VERSION, "counts_version": 2, **facts}
    try:
        _write_json(manifest, data, exclusive=True)
    except BaseException:
        dump.unlink(missing_ok=True)                     # дамп наш: манифест на место не встал
        raise
    try:
        check(manifest)                                  # новая пара проверена; не прошла — это не копия
    except BackupError:
        manifest.unlink(missing_ok=True)
        dump.unlink(missing_ok=True)
        raise
    return {**data, "dump": str(dump), "manifest": str(manifest)}


def create(dsn: str, backup_dir: Path, *, keep: int | None = KEEP, now: datetime | None = None) -> dict:
    """Дамп с манифестом; после проверки новой пары — ротация до keep полных пар (None — без ротации).
    Новая копия ротацией не удаляется, даже если часы ушли назад и её имя — не самое позднее."""
    if keep is not None and (isinstance(keep, bool) or not isinstance(keep, int) or keep < 1):
        raise BackupError("keep: an integer from 1 or None is required")
    name, created_at = _stamp(now)
    made = _dump(dsn, Path(backup_dir), name, created_at)
    if keep is not None:
        rotate(backup_dir, keep, protect=name)
    return made


def _beside(path: Path) -> Path:
    return path.with_suffix(".json") if path.suffix == ".dump" else path


def check(manifest: Path) -> dict:
    """Манифест дампа читается, его файл лежит рядом (не через ссылку), размер и SHA-256 сходятся. Назван сам .dump —
    берётся манифест рядом."""
    manifest = _beside(Path(manifest))
    data = _read_json(manifest)
    if data.get("format") != FORMAT or data.get("kind") not in ("amemo.pg_dump", AUTO):
        raise BackupError(f"{manifest}: unknown manifest format ({data.get('kind')!r}, {data.get('format')!r})")
    if data.get("counts_version", 1) not in (1, 2):
        raise BackupError(f"{manifest}: unknown table-count version")
    file = data.get("file")
    if not isinstance(file, str) or PurePosixPath(file).name != file:
        raise BackupError(f"{manifest}: the dump file {file!r} is not a file name in the same folder")
    dump = _inside(manifest.parent, file, str(manifest))
    if not dump.is_file():
        raise BackupError(f"{manifest}: no dump {file}")
    if dump.stat().st_size != data.get("size") or _sha256(dump) != data.get("sha256"):
        raise BackupError(f"{manifest}: the dump {file} does not match the manifest (size or SHA-256)")
    for key in ("base_id", "migrations", "counts"):
        if key not in data:
            raise BackupError(f"{manifest}: the manifest has no {key}")
    return data


def backups(backup_dir: Path) -> list[dict]:
    """Готовые копии по возрастанию времени: манифест читается, дамп рядом и его размер сходится.

    Копия — name, manifest и dump (пути), created_at (ISO 8601 из манифеста; у манифеста без него — время из имени)
    и size (байт дампа). SHA-256 здесь не пересчитывается — его проверяют create (у новой копии), check и restore."""
    out = []
    for manifest in sorted(Path(backup_dir).glob("*.json")):
        if not NAME.fullmatch(manifest.stem) or manifest.is_symlink():
            continue
        try:
            data = _read_json(manifest)
        except BackupError:
            continue
        dump = manifest.with_suffix(".dump")
        if (data.get("kind") == "amemo.pg_dump" and data.get("file") == dump.name and dump.is_file()
                and not dump.is_symlink() and dump.stat().st_size == data.get("size")):
            created_at = data.get("created_at")
            if not isinstance(created_at, str):
                try:
                    created_at = datetime.strptime(manifest.stem, "%Y-%m-%dT%H-%M-%SZ").replace(
                        tzinfo=timezone.utc).isoformat()
                except ValueError:                   # имя по шаблону, но не дата (2026-13-40…)
                    created_at = None
            out.append({"name": manifest.stem, "manifest": str(manifest), "dump": str(dump),
                        "created_at": created_at, "size": data["size"]})
    return out


def rotate(backup_dir: Path, keep: int = KEEP, *, protect: str | None = None) -> list[str]:
    """Удалить готовые копии сверх последних keep; .tmp, битые и неполные не трогаются и не считаются.
    Копия protect (только что сделанная) остаётся всегда и входит в keep."""
    if isinstance(keep, bool) or not isinstance(keep, int) or keep < 1:
        raise BackupError("keep: an integer from 1 is required")
    ready = backups(backup_dir)
    kept = [item for item in ready if item["name"] == protect]
    others = [item for item in ready if item["name"] != protect]
    room = keep - len(kept)
    removed = []
    for item in (others[:-room] if room > 0 else others):
        Path(item["manifest"]).unlink(missing_ok=True)   # сначала манифест: дамп без него — уже не копия
        Path(item["dump"]).unlink(missing_ok=True)
        removed.append(item["name"])
    if removed:
        _fsync(Path(backup_dir))
    return removed


# Полный снимок


def _check_entries(folder: Path, names: list[str]) -> None:
    """В хранилище — только папки и обычные файлы: ссылки, FIFO и устройства — ошибка (FIFO повесил бы чтение)."""
    for name in names:
        mode = os.lstat(folder / name).st_mode
        if stat.S_ISLNK(mode):
            raise BackupError(f"{folder / name}: a symbolic link in the object store")
        if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
            raise BackupError(f"{folder / name}: neither a file nor a folder")


def _copy_tree(src: Path, dst: Path) -> list[dict]:
    """Копия дерева без ссылок и особых файлов; у каждого файла — путь, размер и SHA-256 копии; файлы и папки
    сброшены на диск. Пути — в форме long_path: копия хранилища в папке снимка длиннее его самого, и на Windows без
    неё не скопировать файл, который хранилище приняло благодаря этой форме."""
    src, dst = long_path(Path(src)), long_path(Path(dst))
    files = []
    dst.mkdir(parents=True)
    copied_dirs = [dst]
    for folder, dirs, names in os.walk(src, followlinks=False):
        folder = Path(folder)
        _check_entries(folder, sorted(dirs + names))
        dirs.sort()
        rel_folder = folder.relative_to(src)
        for d in dirs:
            (dst / rel_folder / d).mkdir()
            copied_dirs.append(dst / rel_folder / d)
        for name in sorted(names):
            source, target = folder / name, dst / rel_folder / name
            h = hashlib.sha256()
            with open(source, "rb") as fin, open(target, "wb") as fout:
                for chunk in iter(lambda: fin.read(CHUNK), b""):
                    h.update(chunk)
                    fout.write(chunk)
                fout.flush()
                os.fsync(fout.fileno())
            files.append({"path": (rel_folder / name).as_posix(), "size": target.stat().st_size,
                          "sha256": h.hexdigest()})
    for folder in reversed(copied_dirs):
        _fsync(folder)
    return files


def _file_versions(conn: psycopg.Connection) -> list[dict]:
    return [{"object": str(object_id), "n": n, "digest": digest} for object_id, n, digest in conn.execute(
        "SELECT object_id, n, digest FROM object_version WHERE digest IS NOT NULL ORDER BY object_id, n")]


def _outside_candidates(conn: psycopg.Connection) -> set[tuple[str, int]]:
    """Версии файла, которые вправе лежать без копии: у объекта с версией того же digest есть путь в папке документов
    (object_path, lit-1) или записанное место файла этого отпечатка (object_place, lit-3: запись прямо в облачный
    кристалл). Только в личной базе: на сервере команды байты всегда копия."""
    from . import team

    # на сервере команды — только версии, записанные до режима команды (их файл мог остаться на месте, lost-3)
    # since is written to the second: a version of that last second counts as before
    server = team.initialised(conn)
    before = ("AND date_trunc('second', v.recorded_at) <= (SELECT (value ->> 'since')::timestamptz FROM meta "
              "WHERE key = 'team')" if server else "")
    # место файла (lit-3) пишет только личная база
    place = ("OR EXISTS (SELECT 1 FROM object_place q JOIN object_version u ON u.object_id = q.object_id AND u.n = q.n "
             "WHERE u.digest = v.digest)") if not server and conn.execute(
        "SELECT to_regclass('object_place')").fetchone()[0] else ""
    # bytes that never came, at any time (lit-29): on a server a file sent without them or taken back (sync_file); on
    # a person's computer a file of a cloud crystal that was not fetched (mirror_object outlives a restore). A fetched
    # copy has its object_copy row and stays strict through _required
    absent = ("SELECT 1 FROM sync_file f WHERE f.digest = v.digest AND (f.sent_by IS NULL OR f.removed_at IS NOT NULL)"
              if server else "SELECT 1 FROM mirror_object m WHERE m.object_id = v.object_id AND m.origin = 'pulled'")
    return {(str(object_id), n) for object_id, n in conn.execute(
        "SELECT v.object_id, v.n FROM object_version v WHERE v.digest IS NOT NULL AND (((EXISTS (SELECT 1 FROM "
        f"object_path p JOIN object_version w ON w.object_id = p.object_id WHERE w.digest = v.digest) {place}) "
        + before + f") OR EXISTS ({absent}))")}


def _split_versions(conn: psycopg.Connection, store: ObjectStore | None, versions: list[dict],
                    finder: ObjectStore | None = None, *,
                    look: bool = True) -> tuple[list[dict], list[dict], list[dict]]:
    """(версии с копией, версии вне снимка, из них не найденные нигде). Вне снимка — версия без своей копии в
    хранилище (копия другой редакции под тем же номером — не её, рецензия lost-2), у которой есть путь
    (_outside_candidates); у остальных копия обязана быть, как раньше: её отсутствие найдёт _check_store. Версия, чья
    копия в хранилище числится с тем же digest, а файла нет, остаётся в проверяемых: повреждённую копию найдёт
    _check_store (readers-2). finder — хранилище, знающее папку документов: им версии вне снимка ищутся на месте;
    не нашлась ни копией, ни на месте — в третий список (missing) с именем файла. look=False — файлы не ищутся (ни на
    диске, ни у Zotero), третий список пуст."""
    from . import copies
    from .objects import _copy_file, _find

    candidates = _outside_candidates(conn)
    kept, outside, missing = [], [], []
    for v in versions:
        own = store is not None and _copy_file(store, v["object"], v["n"], v["digest"]) is not None
        held = store.version_digest(v["object"], v["n"]) if store is not None else None
        listed = held == v["digest"]
        # the store keeps another version's file in this place (a gap filled in a row): this version was never kept;
        # nothing demands a copy of the digest (a bundle or a cloud crystal brought the version without bytes), or its
        # bytes lie in this store under another object (two objects of one file on a server): the snapshot holds them
        if not own and not listed and ((v["object"], v["n"]) in candidates or held is not None
                                       or not copies.owed(conn, v["digest"])
                                       or (store is not None and copies.where(conn, store, v["digest"]) is not None)):
            outside.append(v)
        else:
            kept.append(v)
    for v in outside if look else ():
        found = None
        if finder is not None:
            try:
                # «С файлами» — нажатие человека: файл из Zotero (lit-35) ищется и спросом у Zotero
                found, _ = _find(conn, finder, uuid.UUID(v["object"]), v["n"], ask_zotero=True)
            except (StoreError, OSError, ValueError):
                found = None
        if found is None:
            row = conn.execute("SELECT original_name FROM object WHERE id = %s", (v["object"],)).fetchone()
            missing.append({**v, "name": row[0] if row else None})
    return kept, outside, missing


def _required(conn: psycopg.Connection, store: ObjectStore | None, kept: list[dict],
              outside: list[dict]) -> tuple[list[dict], list[dict]]:
    """Strict since lit-10a: a copy written down in object_copy must be in the snapshot. Its version moves from
    outside to the checked list, so a lost copy fails _check_store instead of passing as a file in place. One version
    per row: the holder of an object-layout copy, any version with the digest of a digest-layout copy."""
    if conn.execute("SELECT to_regclass('object_copy')").fetchone()[0] is None:
        return kept, outside
    rows = conn.execute("SELECT digest, layout, object_id, n FROM object_copy").fetchall()
    need: set[tuple[str, int]] = set()
    by_digest: dict[str, list[dict]] = {}
    for v in outside:
        by_digest.setdefault(v["digest"], []).append(v)
    have = {v["digest"] for v in kept}
    for digest, layout, object_id, n in rows:
        if layout == "object":
            need.add((str(object_id), n))
        elif digest not in have and by_digest.get(digest):
            need.add((by_digest[digest][0]["object"], by_digest[digest][0]["n"]))
    moved = [v for v in outside if (v["object"], v["n"]) in need]
    if not moved:
        return kept, outside
    return kept + moved, [v for v in outside if (v["object"], v["n"]) not in need]


def _carry(conn: psycopg.Connection, finder: ObjectStore, outside: list[dict], target: Path) -> list[dict]:
    """«С файлами» (lit-10b): the files of the versions outside the store, taken from their places, one per digest,
    into target/<hex>; each copy is checked against its digest. [{digest, file, size, name}]; a file not found or
    changed while copied stays outside."""
    from .objects import _find

    target.mkdir()
    carried: list[dict] = []
    done: set[str] = set()
    for v in outside:
        digest = v["digest"]
        if digest in done:
            continue
        try:
            found, _ = _find(conn, finder, uuid.UUID(v["object"]), v["n"], ask_zotero=True)
        except (StoreError, OSError, ValueError):
            found = None
        if found is None:
            continue
        hexdigest = digest.removeprefix("sha256:")
        dst = target / hexdigest
        h = hashlib.sha256()
        try:
            with open(found, "rb") as fin, open(dst, "wb") as fout:
                for chunk in iter(lambda: fin.read(CHUNK), b""):
                    h.update(chunk)
                    fout.write(chunk)
                fout.flush()
                os.fsync(fout.fileno())
        except OSError:
            dst.unlink(missing_ok=True)
            continue
        if h.hexdigest() != hexdigest:
            dst.unlink(missing_ok=True)
            continue
        row = conn.execute("SELECT original_name FROM object WHERE id = %s", (v["object"],)).fetchone()
        carried.append({"digest": digest, "file": hexdigest, "size": dst.stat().st_size,
                        "name": (row[0] if row else None) or "file"})
        done.add(digest)
    _fsync(target)
    return carried


def outside_files(conn: psycopg.Connection, store: ObjectStore) -> int:
    """How many files a snapshot without «С файлами» leaves outside: versions without their copy, by digest; only
    the store and the tables are read, no file (the notice «Бэкап без файлов: 4 812.»)."""
    have = store if (store.root / "0=ocfl_1.1").is_file() else None
    _, outside, _ = _split_versions(conn, have, _file_versions(conn))
    return len({v["digest"] for v in outside})


def _outside_files(outside: list[dict], carried: list[dict]) -> int:
    """«Файлов вне бэкапа»: distinct files of the versions outside the store that the snapshot does not carry."""
    return len({v["digest"] for v in outside} - {c["digest"] for c in carried})


def _names(versions: list[dict], limit: int = 5) -> str:
    """Версии для сообщения: «имя v2, имя v1 …»."""
    shown = [f"{v.get('name') or 'obj:' + str(v['object'])} v{v['n']}" for v in versions[:limit]]
    return ", ".join(shown) + (f" and {len(versions) - limit} more" if len(versions) > limit else "")


def _check_store(root: Path, versions: list[dict], what: str) -> None:
    """Каждая версия файла из списка есть в хранилище, и её содержимое — тот же digest."""
    store = ObjectStore(long_path(Path(root)))
    for version in versions:
        object_id, n, digest = version["object"], version["n"], version["digest"]
        # one store object per digest (lit-10a, «Хранить копию»): the version's bytes are that object's
        path = store.digest_content(digest) if store.version_digest(object_id, n) != digest else None
        if path is None:
            try:
                path = store.content(object_id, n)
            except (StoreError, OSError, ValueError, KeyError, TypeError) as e:
                raise BackupError(f"{what}: no version {n} of the object obj:{object_id} ({e})") from None
        if not path.is_file() or "sha256:" + _sha256(path) != digest:
            raise BackupError(f"{what}: version {n} of the object obj:{object_id} does not match the digest")


def snapshots(snapshot_dir: Path) -> list[dict]:
    """Готовые снимки (папки с manifest.json вида amemo.snapshot) по возрастанию времени: name, path, created_at.
    Путь — тот, что принимает restore."""
    out = []
    for folder in sorted(Path(snapshot_dir).glob("*")):
        if not folder.is_dir() or folder.is_symlink() or not NAME.fullmatch(folder.name):
            continue
        try:
            data = _read_json(folder / "manifest.json")
        except (BackupError, OSError):
            continue
        if data.get("kind") == "amemo.snapshot":
            out.append({"name": folder.name, "path": str(folder), "created_at": data.get("created_at")})
    return out


def snapshot(dsn: str, objects_root: Path, snapshot_dir: Path, *, now: datetime | None = None,
             docs: Path | None = None, held: Path | None = None, with_files: bool = False) -> dict:
    """Полный снимок: pg/<имя>.dump и .json, objects/ (корень OCFL), manifest.json. Сбой не оставляет готового каталога.
    docs — папка документов: версии без копии ищутся в ней; не найденные нигде идут в список missing манифеста.
    Корня хранилища нет, а такие есть — отказ, как в 0.1.0a18: это неподключённый том (рецензия lost-4); база, у
    которой корня никогда не было, снимается без отказа.
    held — папка состояния службы: придержанные байты файлов без пути (held/, lit-8) едут в снимке, у них другого
    дома нет; манифест перечисляет их в held с sha256 каждого.
    with_files — «С файлами» (lit-10b): файлы версий без копии берутся с их мест в files/ снимка (carried);
    восстановление делает их копиями. Без неё отчёт называет их число: objects.outside_files."""
    name, created_at = _stamp(now)
    if held is not None:
        from . import held as held_
        held_.configure(held)                 # locate видит придержанные байты: такие версии не «missing»
    snapshot_dir, objects_root = Path(snapshot_dir), Path(objects_root)
    target, tmp = snapshot_dir / name, snapshot_dir / f"{name}.tmp"
    if target.exists() or tmp.exists():
        raise BackupError(f"the snapshot {name} already exists — an existing snapshot is not overwritten")
    if objects_root.is_symlink() or (objects_root.exists() and not objects_root.is_dir()):
        raise BackupError(f"{objects_root}: not a folder of the object store")
    if objects_root.exists() and any(objects_root.iterdir()) and not (objects_root / "0=ocfl_1.1").is_file():
        raise BackupError(f"{objects_root}: not an OCFL root (no 0=ocfl_1.1) — foreign files would get into the snapshot")
    snapshot_dir.mkdir(parents=True, exist_ok=True)
    tmp.mkdir()
    state = {}
    try:
        with psycopg.connect(dsn, autocommit=True) as lock:
            # блокировка записи объектов — до снимка транзакции: запись версии, начатая раньше, успеет
            # зафиксироваться и попадёт в снимок, а новая не начнётся, пока хранилище копируется
            lock.execute("SET idle_session_timeout = 0")     # блокировка не пропадёт посреди долгой копии
            lock.execute("SELECT pg_advisory_lock(%s)", (OBJECTS_LOCK,))
            state["locked"] = True
            try:
                def copy_objects(conn):
                    # в снимке дампа; версии без копии с путём в папке документов в снимок не входят (lit-1)
                    store = ObjectStore(objects_root) if objects_root.exists() else None
                    finder = ObjectStore(objects_root, docs)
                    versions, outside, missing = _split_versions(conn, store, _file_versions(conn), finder)
                    versions, outside = _required(conn, store, versions, outside)
                    carried = _carry(conn, finder, outside, tmp / "files") if with_files else []
                    rooted = (objects_root / "0=ocfl_1.1").is_file()
                    # a base that never made a store root has no volume to connect (objects.had_copies)
                    if not rooted and missing and had_copies(conn, finder):
                        raise BackupError(
                            f"{objects_root}: no store root, and {len(missing)} file versions are found neither as a "
                            f"copy nor in the documents folder ({_names(missing)}): connect the volume of the store; "
                            "if its copies are really gone, run amemo init --new-store")
                    if store is not None:
                        with store._locked():
                            files = _copy_tree(objects_root, tmp / "objects")
                    elif versions:
                        raise BackupError(f"{objects_root}: no store root, but the base has {len(versions)} "
                                          "file versions with a copy")
                    else:
                        (tmp / "objects").mkdir()
                        files = []
                    lock.execute("SELECT pg_advisory_unlock(%s)", (OBJECTS_LOCK,))   # pg_dump читает тот же снимок
                    state.update(locked=False, versions=versions, outside=outside, missing=missing, files=files,
                                 carried=carried)

                dump = _dump(dsn, tmp / "pg", name, created_at, during=copy_objects)
            finally:
                if state.get("locked"):
                    lock.execute("SELECT pg_advisory_unlock(%s)", (OBJECTS_LOCK,))
        if state["versions"]:
            _check_store(tmp / "objects", state["versions"], "snapshot")
        kept = _copy_held(held, tmp / "held") if held is not None else []
        data = {"format": FORMAT, "kind": "amemo.snapshot", "created_at": created_at, "base_id": dump["base_id"],
                "dump": {"manifest": f"pg/{Path(dump['manifest']).name}",
                         "sha256": _sha256(Path(dump["manifest"]))},
                "objects": {"root": "objects", "files": state["files"], "file_versions": state["versions"],
                            "outside": state["outside"], "missing": state["missing"],
                            "carried": state["carried"],
                            "outside_files": _outside_files(state["outside"], state["carried"])}}
        if kept:
            data["held"] = kept
        _write_json(tmp / "manifest.json", data)
        os.replace(tmp, target)
        _fsync(snapshot_dir)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return {**data, "path": str(target)}


def _copy_held(state: Path, target: Path) -> list[dict]:
    """Придержанные байты (state/held/*) → target; [{file, sha256}] по порядку имён."""
    source = Path(state) / "held"
    target.mkdir()
    out = []
    if not source.is_dir():
        return out
    for file in sorted(source.iterdir()):
        if not file.is_file() or file.is_symlink():
            continue
        shutil.copy2(file, target / file.name)
        out.append({"file": file.name, "sha256": _sha256(target / file.name)})
    return out


def _restore_held(source: Path, listed: list[dict], state: Path, *, auto: bool = False) -> int:
    """Придержанные байты снимка → state/held новой папки состояния; каждый файл сверен по sha256 до записи. auto —
    байты лежат в files/ автобэкапа (source — его своя папка)."""
    def bytes_of(item: dict) -> Path:
        return _kept(source, item["sha256"]) if auto else source / "held" / item["file"]

    target = Path(state) / "held"
    for item in listed:
        if Path(item["file"]).name != item["file"] or _sha256(bytes_of(item)) != item["sha256"]:
            raise BackupError(f"{source}: the held file {item['file']} does not match the manifest")
    target.mkdir(parents=True, exist_ok=True, mode=0o700)
    for item in listed:
        if not (target / item["file"]).exists():
            shutil.copy2(bytes_of(item), target / item["file"])
    return len(listed)


def _restore_carried(source: Path, carried: list[dict], objects_root: Path, dsn: str) -> int:
    """Files a snapshot carried from their places («С файлами») → copies in the restored store, one store object per
    digest, and rows object_copy with origin backup: after the restore they read «Копия» (П10.17)."""
    from . import copies

    store = ObjectStore(objects_root)
    store.init(create=True)
    with psycopg.connect(dsn, autocommit=True) as conn:
        for item in carried:
            store.keep_digest(source / "files" / item["file"], item.get("name") or "file", item["digest"],
                              user="amemo", message="amemo restore: a file carried by the snapshot")
            copies._note(conn, item["digest"], "digest", None, None, "backup", None, replace=True)
        conn.execute("INSERT INTO meta (key, value) VALUES ('store_made', 'true'::jsonb) ON CONFLICT (key) DO NOTHING")
    return len(carried)


def _check_versions(root: Path, objects: dict) -> None:
    """Списки версий снимка или автобэкапа читаются, и ни одна версия не стоит в обоих."""
    versions = objects.get("file_versions")
    if not isinstance(versions, list) or not all(
            isinstance(v, dict) and isinstance(v.get("object"), str) and isinstance(v.get("n"), int)
            and isinstance(v.get("digest"), str) for v in versions):
        raise BackupError(f"{root}: the manifest of the snapshot has no list of file versions")
    outside = objects.setdefault("outside", [])      # снимок до lit-1 списка версий вне снимка не знает: он пуст
    if not isinstance(outside, list) or not all(
            isinstance(v, dict) and isinstance(v.get("object"), str) and isinstance(v.get("n"), int)
            and isinstance(v.get("digest"), str) for v in outside):
        raise BackupError(f"{root}: the list of file versions outside the snapshot is not readable")
    if {(v["object"], v["n"]) for v in versions} & {(v["object"], v["n"]) for v in outside}:
        raise BackupError(f"{root}: a file version is both in the snapshot and outside it")


def _read_snapshot(root: Path) -> tuple[dict, Path]:
    """Корневой манифест снимка и манифест его дампа; всё проверено до какой-либо записи."""
    data = _read_json(root / "manifest.json")
    if data.get("format") != FORMAT or data.get("kind") != "amemo.snapshot":
        raise BackupError(f"{root}: unknown snapshot format ({data.get('kind')!r}, {data.get('format')!r})")
    dump_info, objects = data.get("dump") or {}, data.get("objects") or {}
    manifest = _inside(root, dump_info.get("manifest"), f"{root}: dump")
    if not manifest.is_file() or _sha256(manifest) != dump_info.get("sha256"):
        raise BackupError(f"{root}: the manifest of the dump does not match the snapshot")
    dump = check(manifest)
    if dump.get("base_id") != data.get("base_id"):
        raise BackupError(f"{root}: base_id of the dump and of the snapshot differ")
    objects_dir = long_path(_inside(root, objects.get("root"), f"{root}: objects"))     # see _copy_tree
    for folder, dirs, names in os.walk(objects_dir, followlinks=False):
        _check_entries(Path(folder), dirs + names)
    _check_versions(root, objects)
    carried = objects.setdefault("carried", [])        # снимок до lit-10b файлов с мест не несёт
    if not isinstance(carried, list):
        raise BackupError(f"{root}: the list of carried files is not readable")
    for item in carried:
        digest = item.get("digest") if isinstance(item, dict) else None
        if not isinstance(digest, str) or item.get("file") != digest.removeprefix("sha256:"):
            raise BackupError(f"{root}: a carried file of the snapshot is not readable")
        path = _inside(root, f"files/{item['file']}", f"{root}: files")
        if not path.is_file() or "sha256:" + _sha256(path) != digest:
            raise BackupError(f"{root}: the carried file {item['file']} does not match its digest")
    listed = set()
    files = objects.get("files")
    if not isinstance(files, list) or not all(isinstance(item, dict) for item in files):
        raise BackupError(f"{root}: the manifest of the snapshot has no list of store files")
    for item in files:
        path = _inside(objects_dir, item.get("path"), f"{root}: objects")
        if not path.is_file() or path.stat().st_size != item.get("size") or _sha256(path) != item.get("sha256"):
            raise BackupError(f"{root}: the store file {item.get('path')} does not match the manifest")
        listed.add(path.relative_to(objects_dir).as_posix())
    actual = {p.relative_to(objects_dir).as_posix() for p in objects_dir.rglob("*") if not p.is_dir()}
    if actual != listed:
        raise BackupError(f"{root}: the copy of the store has extra or missing files: "
                          f"{', '.join(sorted(actual ^ listed)[:5])}")
    return data, manifest


# Копия автобэкапа (amemo/autobackup.py): список .json, дамп рядом и files/ab/<sha256>, где каждый файл лежит один раз


def _kept(own: Path, sha: str) -> Path:
    return long_path(own) / "files" / sha[:2] / sha


def _auto_files(data: dict) -> list[dict] | None:
    """Файлы, которые называет список: хранилища и придержанные; None — список не читается."""
    objects = data.get("objects")
    files, held = objects.get("files") if isinstance(objects, dict) else None, data.get("held")
    if not isinstance(files, list) or not isinstance(held, list) or not all(
            isinstance(i, dict) and isinstance(i.get("sha256"), str) and SHA.fullmatch(i["sha256"])
            and isinstance(i.get("size"), int) for i in files + held):
        return None
    return files + held


def _auto_ready(manifest: Path, data: dict) -> bool:
    """Дамп и все файлы списка на месте, размеры сходятся; байты не читаются."""
    listed, own = _auto_files(data), manifest.parent
    try:
        return listed is not None and manifest.with_suffix(".dump").stat().st_size == data.get("size") and all(
            _kept(own, i["sha256"]).stat().st_size == i["size"] for i in listed)
    except OSError:
        return False


def _auto_lists(own: Path) -> list[tuple[int, Path, dict]]:
    """Списки автобэкапа в папке, последний — первым."""
    out = []
    for manifest in own.glob("*.json"):
        if NAME.fullmatch(manifest.stem) and not manifest.is_symlink():
            try:
                data = _read_json(manifest)
            except BackupError:
                continue
            if data.get("kind") == AUTO and isinstance(data.get("n"), int):
                out.append((data["n"], manifest, data))
    return sorted(out, key=lambda one: one[0], reverse=True)


def auto(source: Path) -> Path | None:
    """Список копии автобэкапа, на которую указывает source: сам список (или дамп рядом с ним); папка с такими
    списками; папка, в которой одна такая папка. Из папки — последняя целая копия. None — source не автобэкап."""
    source = Path(source)
    if not source.is_dir():
        manifest = _beside(source)
        try:
            return manifest if _read_json(manifest).get("kind") == AUTO else None
        except BackupError:
            return None                              # что не так, скажет check
    if (source / "manifest.json").exists():          # снимок
        return None
    lists = _auto_lists(source)
    if not lists:
        found = [(folder, own) for folder in sorted(source.iterdir())
                 if places.in_backup(folder.name) and folder.is_dir() and (own := _auto_lists(folder))]
        if len(found) > 1:
            raise BackupError(f"{source}: backups of several computers or bases, name one: "
                              + ", ".join(str(folder) for folder, _ in found), code="several")
        if not found:
            return None
        source, lists = found[0]
    for _, manifest, data in lists:
        if _auto_ready(manifest, data):
            return manifest
    raise BackupError(f"{source}: none of the backups is whole: a dump or a file is missing")


def whole(source: Path) -> bool:
    """source несёт и хранилище файлов (снимок или автобэкап): restore нужна папка объектов."""
    return Path(source).is_dir() or auto(source) is not None


def _read_auto(manifest: Path) -> dict:
    """Список автобэкапа — в виде корневого манифеста снимка (_read_snapshot); каждый файл, который он называет,
    прочитан и сверен до какой-либо записи."""
    data, own = _read_json(manifest), manifest.parent
    listed = _auto_files(data)
    if listed is None:
        raise BackupError(f"{manifest}: the list of files is not readable")
    _known_migrations(manifest, data.get("migrations") or [])      # до чтения всех файлов
    objects = data["objects"]
    _check_versions(manifest, objects)
    for item in objects["files"]:
        _inside(own / "objects", item.get("path"), f"{manifest}: objects")        # станет путём в хранилище
    if not all(isinstance(item.get("file"), str) for item in data["held"]):
        raise BackupError(f"{manifest}: the list of held files is not readable")
    for sha, size in {item["sha256"]: item["size"] for item in listed}.items():
        file = _kept(own, sha)
        if file.is_symlink() or not file.is_file() or file.stat().st_size != size or _sha256(file) != sha:
            raise BackupError(f"{manifest}: the file {sha} does not match the list")
    return data


def _build_tree(own: Path, files: list[dict], dst: Path) -> list[dict]:
    """Хранилище из files/ автобэкапа по его списку; как _copy_tree, вернуть путь, размер и SHA-256 каждой копии."""
    dst, out = long_path(Path(dst)), []
    dst.mkdir(parents=True)
    folders = {dst}
    for item in files:
        target = dst.joinpath(*PurePosixPath(item["path"]).parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        folders.update(p for p in target.parents if p.is_relative_to(dst))
        h = hashlib.sha256()
        with open(_kept(own, item["sha256"]), "rb") as fin, open(target, "wb") as fout:
            for chunk in iter(lambda: fin.read(CHUNK), b""):
                h.update(chunk)
                fout.write(chunk)
            fout.flush()
            os.fsync(fout.fileno())
        out.append({"path": item["path"], "size": target.stat().st_size, "sha256": h.hexdigest()})
    for folder in sorted(folders, reverse=True):
        _fsync(folder)
    return out


# Восстановление


def _known_migrations(manifest: Path, migrations: list) -> None:
    """Копия более новой amemo: её миграций этот код не знает и работать с такой базой не станет — отказ до записи."""
    from . import db

    known = {path.name for path in db.SQL_DIR.glob("*.sql")}
    if any(not isinstance(m, dict) or m.get("name") not in known for m in migrations):
        raise BackupError(f"{manifest}: made by a newer amemo, update first", code="newer")


def _quiesce(conn: psycopg.Connection, copied_at=None) -> dict:
    """Make the automatic work a copy caught in flight inert; the owner's decisions and all history stay.

    A restored vault is a new place: the runner, the agent processes and their secrets of the copied moment do not
    exist there. So every one-run credential is revoked, a run still marked running fails as interrupted by the
    restore, the runner's lease on the maintenance pass, reviewers' claims on proposals and agents' claims on tasks
    are released (the task is open again). Owner switches (enabled, paused, executors), verdicts, vetoes, splits and
    molecules are not touched. Only updates: the manifest counts stay valid. Tables an older base lacks are skipped.
    Returns the number of rows changed per kind."""
    def present(table: str) -> bool:
        return conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0] is not None

    done = {}
    with conn.transaction():
        if present("run_credential"):
            done["run_credential"] = conn.execute(
                "UPDATE run_credential SET revoked_at = now() WHERE revoked_at IS NULL").rowcount
        # доступ облачных чатов (amemo/oauth.py): копия возвращается с выключенным доступом и отозванными выдачами
        # — отозванное после снимка не оживает, а включить доступ человек должен сам и снова
        if present("oauth_grant"):
            done["oauth_grant"] = conn.execute(
                "UPDATE oauth_grant SET revoked_at = now(), revoked_why = 'restored' WHERE revoked_at IS NULL").rowcount
        if present("cloud_access"):
            done["cloud_access"] = conn.execute(
                "UPDATE cloud_access SET enabled = false, changed_at = now() WHERE enabled").rowcount
        if present("maintenance_run"):
            done["maintenance_run"] = conn.execute(
                "UPDATE maintenance_run SET state = 'failed', reason = %s, finished_at = now() "
                "WHERE state = 'running'", (RESTORED_REASON,)).rowcount
        if present("maintenance_state"):
            done["maintenance_lease"] = conn.execute(
                "UPDATE maintenance_state SET holder = NULL, held_until = NULL WHERE holder IS NOT NULL").rowcount
        if present("link_proposal"):
            done["link_proposal"] = conn.execute(
                "UPDATE link_proposal SET claimed_by = NULL, claimed_until = NULL WHERE claimed_by IS NOT NULL").rowcount
        # A staged verdict hides a proposal from the review queue. Runs whose evidence was not sealed in the
        # snapshot cannot finish there. Keep their verdict in history and let another reviewer claim the proposal.
        for reviews, proposals in (("link_review", "link_proposal"), ("enrich_review", "enrich_proposal")):
            if present(reviews):
                count = conn.execute(
                    f"UPDATE {reviews} r SET outcome = 'void', void_reason = 'restore_interrupted', finalized_at = now() "
                    f"FROM {proposals} p WHERE r.proposal_id = p.id AND r.outcome = 'staged' AND NOT EXISTS "
                    "(SELECT 1 FROM link_run a JOIN link_run b ON b.run_id = r.reviewer_run_id "
                    "WHERE a.run_id = p.proposer_run_id)").rowcount
                if count:
                    done[reviews] = count
        if present("task"):
            done["task"] = conn.execute(
                "UPDATE task SET state = 'open', claimed_by = NULL, claimed_until = NULL "
                "WHERE state = 'claimed'").rowcount
        # A team server's copy holds the hashes of the device tokens of its moment: a token revoked after the dump
        # (a lost laptop, a removed member) would come back. So every token of a restored copy is revoked and every
        # unused invitation expires; members and roles stay, and members come back with device invitations
        # (amemo team invite --member UID on the server). The access log keeps the history as it was.
        if present("access_token"):
            done["access_token"] = conn.execute(
                "UPDATE access_token SET revoked_at = now() WHERE revoked_at IS NULL").rowcount
        if present("invitation"):
            done["invitation"] = conn.execute(
                "UPDATE invitation SET expires_at = now() WHERE used_at IS NULL AND expires_at > now()").rowcount
        # net-10: members come back by key only after the administrator checked them and pressed «Впустить»
        # (amemo team admit); until then a login by key answers restored
        if present("member"):
            from . import key_join
            if key_join.hold(conn, copied_at):
                done["held"] = 1
    return done


def _team_review(conn: psycopg.Connection, copied_at) -> dict | None:
    """A restored team server holds the members and roles of the copied moment: a member removed or an
    administrator demoted after the copy is back. The report lists the active members with their roles and the time
    of the copy, so the operator checks them against their own records before sending device invitations; the
    access log of that later time is not in the copy either. None — not a team server."""
    if conn.execute("SELECT to_regclass('member')").fetchone()[0] is None or \
            conn.execute("SELECT 1 FROM meta WHERE key = 'team'").fetchone() is None:
        return None
    rows = conn.execute("SELECT m.person, p.name, m.role FROM member m JOIN person p ON p.uid = m.person "
                        "WHERE m.removed_at IS NULL ORDER BY m.joined_at").fetchall()
    return {"copied_at": copied_at, "members": [{"uid": str(u), "name": n, "role": r} for u, n, r in rows],
            "check": "members and roles are as they were when the copy was made: remove or demote again anyone "
                     "removed or demoted since, then send device invitations"}


def _require_empty_db(dsn: str) -> int:
    """Пустая база — без своих таблиц, представлений, функций и схем (объекты расширений не в счёт);
    вернуть server_version_num."""
    system = ("n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%%' "
              "AND n.nspname NOT LIKE 'pg\\_temp%%'")

    def own(catalog: str, alias: str) -> str:
        return (f"NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '{catalog}'::regclass "
                f"AND d.objid = {alias}.oid AND d.deptype = 'e')")

    with psycopg.connect(dsn, autocommit=True) as conn:
        version = int(conn.execute("SHOW server_version_num").fetchone()[0])
        row = conn.execute(
            f"SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            f"WHERE {system} AND {own('pg_class', 'c')}) "
            f"+ (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace "
            f"WHERE {system} AND {own('pg_proc', 'p')}) "
            f"+ (SELECT count(*) FROM pg_namespace n WHERE {system} AND n.nspname <> 'public' "
            f"AND {own('pg_namespace', 'n')}) "
            # свои домены, перечисления, диапазоны и составные типы (не строки таблиц и не массивы)
            f"+ (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace "
            f"WHERE {system} AND {own('pg_type', 't')} AND (t.typtype IN ('d', 'e', 'r') "
            f"OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid "
            f"AND c.relkind = 'c'))))").fetchone()
    if row[0]:
        raise BackupError("the target database is not empty — a restore goes only into an empty database")
    return version


def _require_empty_dir(path: Path) -> None:
    if path.is_symlink() or (path.exists() and (not path.is_dir() or any(path.iterdir()))):
        raise BackupError(f"{path}: the objects folder is not empty — a restore goes only into an empty or new one")


def restore(source: Path, dsn: str, *, objects_root: Path | None = None, held: Path | None = None) -> dict:
    """Дамп (манифест .json), полный снимок (каталог) или копия автобэкапа (auto) → пустая база и, для двух последних,
    пустая папка объектов. held — папка состояния: придержанные байты снимка (lit-8) ложатся в её held/."""
    source, listed = Path(source), auto(source)
    if listed is not None:
        if objects_root is None:
            raise BackupError(f"{source}: a backup with files needs objects_root — where to restore the object store")
        snap, manifest, objects_src = _read_auto(listed), listed, None
    elif source.is_dir():
        snap, manifest = _read_snapshot(source)
        objects_src = source / snap["objects"]["root"]
        if objects_root is None:
            raise BackupError(f"{source}: a snapshot needs objects_root — where to restore the object store")
    else:
        snap, manifest, objects_src = None, source, None
        if objects_root is not None:
            raise BackupError(f"{source}: a dump without a snapshot has no object store")
    dump = check(manifest)
    _known_migrations(manifest, dump["migrations"])
    if objects_root is not None:
        objects_root = Path(objects_root)
        _require_empty_dir(objects_root)
    pg_restore = _tool("pg_restore")
    server = _require_empty_db(dsn)
    psql = _tool("psql") if server < 170000 else None
    conninfo, env, password = _client(dsn)
    # объекты — во временную папку рядом с целью; копия сверяется с манифестом и списком версий до записи в базу,
    # на место встаёт одним переименованием, когда база восстановлена и сверена: сбой не оставляет полусобранной папки
    # корень уже есть (пустая папка): он может быть точкой монтирования — том Docker или bind mount с того же диска,
    # у которого st_dev тот же, — а её не удалить (EBUSY) и в неё не переименовать снаружи (EXDEV); поэтому временная
    # папка всегда внутри существующего корня, и на место встаёт её содержимое, по переименованию на каждую запись
    # верхнего уровня; корня нет — копия рядом и одно переименование
    inside = objects_root is not None and objects_root.is_dir()
    tag = f"restore-{uuid.uuid4().hex[:12]}.tmp"
    tmp = (None if objects_root is None else objects_root / f".{tag}" if inside
           else objects_root.parent / f".{objects_root.name}.{tag}")
    try:
        if tmp is not None:
            copied = (_copy_tree(objects_src, tmp) if listed is None
                      else _build_tree(manifest.parent, snap["objects"]["files"], tmp))
            if sorted(copied, key=lambda item: item["path"]) != sorted(snap["objects"]["files"],
                                                                         key=lambda item: item["path"]):
                raise BackupError(f"{source}: the copy of the store does not match the manifest of the snapshot")
            _check_store(tmp, snap["objects"]["file_versions"], "restore")
        # папку автобэкапа выбрал человек, в ней любые буквы, а pg_restore на Windows не всякий путь откроет (_arg):
        # такой дамп он читает из stdin
        path = manifest.parent / dump["file"]
        with open(path, "rb") if listed is not None else contextlib.nullcontext() as stdin:
            last = [] if listed is not None else [_arg(path)]
            if server >= 170000:
                _run([pg_restore, "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges",
                      "--no-comments", "--no-password", f"--dbname={conninfo}", *last], env, password, "pg_restore",
                     stdin=stdin)
            else:
                _restore_via_sql(pg_restore, psql, last, conninfo, env, password, stdin=stdin)
        with psycopg.connect(dsn, autocommit=True) as conn:
            quiesced = _quiesce(conn, dump.get("created_at"))   # first: even a restore that fails the check below hands over nothing live
            facts = _facts(conn, extended_counts=dump.get("counts_version", 1) >= 2)
            for key in ("base_id", "migrations", "counts"):
                if facts[key] != dump[key]:
                    raise BackupError(f"restore: {key} does not match the manifest")
            versions = _file_versions(conn)
            team_review = _team_review(conn, dump.get("created_at"))
            # copies of cloud crystals (crystal.mirror, 0059) come back guarded and can be connected again; their
            # tokens never were in the dump (NO_DATA). Nothing is sent by itself (remote.adopt)
            from . import remote
            mirrors = remote.adopt(conn)
        report = {"base_id": facts["base_id"], "migrations": [m["name"] for m in facts["migrations"]],
                  "counts": facts["counts"], "objects": None, "quiesced": quiesced}
        if listed is not None:
            report["copy"] = str(manifest)
        if mirrors:
            report["mirrors"] = mirrors
        if team_review is not None:
            report["team"] = team_review
        if tmp is not None:
            known = snap["objects"]["file_versions"] + snap["objects"]["outside"]
            key = lambda v: (v["object"], v["n"])                                    # noqa: E731
            if sorted(versions, key=key) != sorted(known, key=key):
                raise BackupError("restore: file versions in the base do not match the snapshot")
            if inside:
                for child in sorted(tmp.iterdir()):
                    os.replace(child, objects_root / child.name)
                tmp.rmdir()
            else:
                if objects_root.exists():
                    objects_root.rmdir()
                os.replace(tmp, objects_root)
            if snap.get("held") and held is not None:
                report["held"] = _restore_held(source if listed is None else manifest.parent, snap["held"], held,
                                               auto=listed is not None)
            if snap["objects"].get("carried"):
                report["carried"] = _restore_carried(source, snap["objects"]["carried"], objects_root, dsn)
            missing = snap["objects"].get("missing", [])       # None — никто не искал (автобэкап)
            report["objects"] = {"root": str(objects_root), "file_versions": len(snap["objects"]["file_versions"]),
                                 "outside": len(snap["objects"]["outside"]),
                                 "carried": len(snap["objects"].get("carried") or []),
                                 "missing": missing if missing is None else list(missing)}
    except BaseException:
        if tmp is not None:
            shutil.rmtree(tmp, ignore_errors=True)
        raise
    return report


def verify(source: Path, dsn: str, *, provider=None, scratch: Path | None = None) -> dict:
    """Пробное восстановление во временную базу того же сервера и поиск; база и временная папка удаляются
    при любом исходе. Копия хранилища снимка — во временной папке внутри scratch (по умолчанию — системная).

    Поиск — полнотекстовый по подписи пробного атома из манифеста: его поисковый документ должен находиться этим
    запросом, а сам запрос — давать выдачу; модель и сеть не нужны. С provider ещё и полный exact_fact с векторами.
    Рабочая база не меняется."""
    from . import recipes, search

    source = Path(source)
    name = f"amemo_verify_{uuid.uuid4().hex[:12]}"
    temp_dsn = _with_db(dsn, name)
    _, _, password = _client(dsn)
    stage = "creating the temporary database"
    workdir, created, done, left = None, False, False, ""
    try:
        try:
            try:
                workdir = Path(tempfile.mkdtemp(prefix="amemo-verify-", dir=scratch))
            except OSError as e:
                raise BackupError(f"the temporary folder cannot be created: {e}") from None
            with psycopg.connect(dsn, autocommit=True) as admin:
                admin.execute(f'CREATE DATABASE "{name}"')
            created = True
            stage = "restore"
            report = restore(source, temp_dsn, objects_root=workdir / "objects" if whole(source) else None)
            stage = "search"
            if "copy" in report:                     # не auto ещё раз: служба могла уже положить копию новее
                manifest = Path(report["copy"])
            elif source.is_dir():
                manifest = _inside(source, _read_json(source / "manifest.json")["dump"]["manifest"], str(source))
            else:
                manifest = _beside(source)
            probe = _read_json(manifest).get("probe")
            found = None
            if probe:
                with psycopg.connect(temp_dsn, autocommit=True) as conn:
                    search.ensure_projection(conn)   # старый дамп: обновляется только временная копия для проверки
                    row = conn.execute(
                        f"SELECT d.search_vector @@ {lang.tsquery('%(query)s')} FROM search_document d "
                        "WHERE d.target = 'atom' AND d.record_id = %(id)s",
                        {"query": probe["query"], "id": probe["ref"].split(":", 1)[1]}).fetchone()
                    found = bool(row and row[0])
                    if not found:
                        raise BackupError(f"the atom {probe['ref']} is not found by its own label")
                    if not search._fts(conn, probe["query"], target="atom"):
                        raise BackupError("the full-text search by the probe label returned nothing")
                    if provider is not None:
                        result = recipes.exact_fact(conn, probe["query"], agent=VERIFY_AGENT, provider=provider)
                        if not result["items"]:
                            raise BackupError("exact_fact by the probe label returned nothing")
            report["search"] = {"probe": probe, "found": found}
            done = True
            return report
        finally:
            cleanup = None
            if created:
                try:
                    # Plain DROP first: it cancels an autovacuum worker on the fresh copy itself, while
                    # WITH (FORCE) must terminate that worker and a role without pg_signal_backend is refused.
                    with psycopg.connect(dsn, autocommit=True) as admin:
                        try:
                            admin.execute(f'DROP DATABASE IF EXISTS "{name}"')
                        except psycopg.errors.ObjectInUse:
                            admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
                except psycopg.Error as e:
                    cleanup = e
                    left = f" (the temporary database {name} is left: {type(e).__name__})"
            if workdir is not None:
                shutil.rmtree(workdir, ignore_errors=True)
            if cleanup is not None and done:                 # при другой ошибке она важнее — не подменяем её
                stage = "dropping the temporary database"
                raise cleanup
    except BackupError as e:
        raise BackupError(f"verify: {stage}: {e}{left}") from None
    except psycopg.Error as e:
        detail = str(e).replace(password, "***") if password else str(e)
        raise BackupError(f"verify: {stage}: {type(e).__name__}: {detail}{left}") from None
