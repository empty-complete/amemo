"""Смысловой поиск — расширение на выбор: amemo embed enable|status.

amemo embed enable (только человек) включает смысловой канал поиска. По порядку: AMEMO_BACKEND не выключает канал
(none) и пакет fastembed установлен (extra amemo[embed]); база готова — до скачивания, а не после; модель по
умолчанию (embed.DEFAULT_MODEL, около 250 МБ) есть в папке embed.models_dir() — иначе скачивается, но только с
разрешения: --yes или «да» на вопрос в интерактивном терминале (stdin — tty, не --json, не CI). Затем модель
регистрируется в базе (embed.register_model), вектора всех текущих поисковых документов считаются
(embed.sync_embeddings), и модель становится активной (embed.activate_model). Запись между счётом и активацией
оставила бы документ без вектора — тогда счёт повторяется (до ATTEMPTS раз).

Повторный запуск ничего не качает и досчитывает вектора записей, появившихся или изменившихся с прошлого раза: сама
запись вектор не считает, и покрытие (amemo embed status) со временем падает.

amemo embed status — всем: AMEMO_BACKEND, пакет fastembed, папка модели, активная модель, покрытие текущих
документов и пойдёт ли смысловой канал. Модель активна и провайдер её — пробный вектор из локальных файлов (без
сети): не считается — reason embedding_failed. Код 0. То же состояние — строка «смысловой поиск» у amemo doctor.
"""
from __future__ import annotations

import importlib.util
import os
import sys

from ..errors import ENV, USAGE, CliError
from . import add, group

MB = 250                            # примерный размер файлов модели по умолчанию (embed.DEFAULT_MODEL)
PROBE = "amemo"                     # текст пробного вектора
ATTEMPTS = 3                        # счёт и активация: запись между ними — посчитать недостающее снова
YES = ("y", "yes", "д", "да")
UV_INSTALL = "uv tool install 'amemo[web,embed]'"
PIP_INSTALL = "pip install 'amemo[embed]'"
INSTALL_HINT = f"install the embed extra with {UV_INSTALL} or {PIP_INSTALL}, then run amemo embed enable"


def register(sub, options) -> None:
    _, inner = group(sub, options, "embed", "Manage the optional local model for semantic search.")
    p = add(inner, options, "enable", "Download the model, generate vectors and enable semantic search (person only).",
            run_enable)
    p.add_argument("--yes", "-y", action="store_true",
                   help=f"allow the model download (~{MB} MB) without prompting")
    add(inner, options, "status", "Show semantic search availability, the active model and vector coverage.", run_status)


# --- окружение ---

def backend() -> str:
    """AMEMO_BACKEND, как его читает embed.get_provider: окружение процесса, затем backend в amemo.toml."""
    from ... import embed

    return os.environ.get("AMEMO_BACKEND", "").strip().lower() or embed._configured_backend()


def backend_source() -> str | None:
    """Откуда выключатель: env — AMEMO_BACKEND, file — backend в amemo.toml («Смысловой поиск» в настройках
    приложения), None — не задан."""
    if os.environ.get("AMEMO_BACKEND", "").strip():
        return "env"
    from ... import settings

    return "file" if settings.file_value("backend") is not None else None


def installed() -> bool:
    """Пакет fastembed есть (без импорта: он тяжёлый)."""
    try:
        return importlib.util.find_spec("fastembed") is not None
    except ValueError:              # модуль уже в sys.modules, но без __spec__
        return sys.modules.get("fastembed") is not None
    except ImportError:
        return False


# --- enable ---

QUESTION = "Download the semantic search model {name} (~{mb} MB) to {folder}? [y/N] "


def _interactive(ctx) -> bool:
    try:
        tty = sys.stdin.isatty()
    except (AttributeError, ValueError, OSError):
        return False
    return tty and not ctx.json and not ctx.env.get("CI", "").strip()


def _allow(ctx, args, name: str, folder) -> None:
    """Разрешение скачать модель: --yes или «да» в интерактивном терминале; иначе код 2."""
    if args.yes:
        return
    hint = "to allow the download, run amemo embed enable --yes"
    if not _interactive(ctx):
        raise CliError(f"the model {name} (~{MB} MB) is downloaded only with permission", exit=USAGE,
                       code="download_not_allowed", hint=hint)
    print(QUESTION.format(name=name, mb=MB, folder=folder), end="", file=ctx.err, flush=True)
    if sys.stdin.readline().strip().lower() not in YES:
        raise CliError("the model is not downloaded: semantic search is not turned on", exit=USAGE, code="download_not_allowed",
                       hint=hint)


def _provider(ctx, args, folder):
    """Провайдер модели по умолчанию и скачана ли она сейчас: файлы в folder — без сети и без вопроса."""
    from ... import embed

    local = embed.FastembedProvider(cache_dir=str(folder))
    try:
        local.embed([PROBE])
        return local, False
    except embed.EmbeddingError:
        pass                        # файлов модели нет или они не читаются — скачать заново
    _allow(ctx, args, local.name, folder)
    ctx.note(f"amemo: downloading model {local.name} (~{MB} MB) to {folder}…")
    remote = embed.FastembedProvider(cache_dir=str(folder), allow_download=True)
    try:
        remote.embed([PROBE])
    except embed.EmbeddingError as e:
        raise CliError(f"the model was not downloaded: {e}", exit=ENV, code="embed_download",
                       hint="check the network and the disk space and try again: amemo embed enable --yes") from None
    return remote, True


def _person(ctx) -> None:
    if not ctx.is_person:
        from ... import api

        raise api.Forbidden(f"only a person (person:) turns on semantic search, not {ctx.agent}: this downloads "
                            f"a model and changes the installation")


def run_enable(ctx, args) -> int:
    result = enable(ctx, args)

    def text(r):
        m = r["model"]
        source = "downloaded to" if r["downloaded"] else "loaded from"
        return "\n".join([
            f"model: {m['name']} v{m['version']} ({m['backend']}, {m['dims']} dimensions) — {source} {r['models_dir']}",
            f"vectors generated: {r['embedded']}",
            _coverage_text(r["coverage"]),
            "semantic search enabled — the service generates vectors for new records",
        ])
    ctx.emit(result, text)
    return 0


def enable(ctx, args) -> dict:
    """Включить смысловой поиск (общая часть amemo embed enable и amemo setup --embed): модель, вектора, канал."""
    from ... import embed

    _person(ctx)
    chosen = backend()
    if chosen == "none" and backend_source() == "file":
        # человек просит включить (amemo embed enable, установка с --embed): выключатель настроек снимается, иначе
        # переустановка приложения после «выключить» в настройках падала бы на этом шаге (C14)
        from ... import settings

        path = settings.config_path()                 # тот же файл, что читает embed.get_provider
        settings.write_config(path, {"backend": None})
        ctx.note(f"amemo: semantic search was switched off in Settings ({path}); it is switched on again.")
        chosen = backend()
    if chosen == "none":
        raise CliError("AMEMO_BACKEND=none switches semantic search off", exit=USAGE, code="backend_disabled",
                       hint="remove AMEMO_BACKEND from the environment (or set fastembed) and try again")
    if chosen != "fastembed":
        raise CliError(f"unknown AMEMO_BACKEND {chosen!r}: fastembed or none is required", exit=USAGE,
                       code="backend_unknown", hint="remove AMEMO_BACKEND or set fastembed")
    if not installed():
        raise CliError("the fastembed package is not installed: semantic search needs the extra amemo[embed]", exit=ENV,
                       code="fastembed_missing", hint=INSTALL_HINT)
    conn = ctx.connect()
    folder = embed.models_dir()
    provider, downloaded = _provider(ctx, args, folder)
    model = embed.register_model(conn, provider)
    missing = embed.embedding_coverage(conn, model["id"])
    if missing["missing"]:
        ctx.note(f"amemo: generating vectors for {missing['missing']} of {missing['total']} documents…")
    embedded = 0
    for attempt in range(ATTEMPTS):
        embedded += embed.sync_embeddings(conn, model["id"], provider)["embedded"]
        try:
            model = embed.activate_model(conn, model["id"])
            break
        except embed.EmbeddingError:
            if attempt == ATTEMPTS - 1:
                raise
    return {"model": model, "downloaded": downloaded, "models_dir": str(folder), "embedded": embedded,
            "coverage": embed.embedding_coverage(conn, model["id"])}


# --- status ---

def state(ctx, conn) -> dict:
    """Состояние смыслового поиска: для amemo embed status и строки amemo doctor."""
    from ... import embed, recipes, search, visibility

    provider = ctx.provider()
    found = recipes.availability(conn, provider)
    semantic, reason, error = found["semantic"], found["reason"], None
    if semantic == "used":
        try:
            provider.embed([PROBE])
        except (embed.EmbeddingError, ImportError) as e:
            semantic, reason, error = "unavailable", "embedding_failed", str(e)
    active = search._active_model(conn)
    return {
        "semantic": semantic, "reason": reason, "error": error,
        "backend": backend(), "backend_source": backend_source(), "fastembed": installed(),
        "models_dir": str(embed.models_dir()),
        "model": embed._model_json(active) if active is not None else None,
        "coverage": embed.embedding_coverage(conn, active[0]) if active is not None else None,
        "documents": conn.execute("SELECT count(*) FROM search_document d "
                                  f"WHERE {visibility.record_sql('d.record_id')}").fetchone()[0],
    }


def next_step(r: dict) -> str | None:
    """Что сделать, чтобы смысловой поиск заработал (или досчитал вектора); None — делать нечего."""
    reason = r["reason"]
    if r["semantic"] == "used":
        if not r["coverage"]["missing"]:
            return None
        return "generate vectors for new records: amemo embed enable"
    if reason == "backend_disabled" or (reason == "no_active_model" and r["backend"] == "none"):
        if r.get("backend_source") == "file":
            return ("semantic search is switched off in Settings (backend = \"none\" in amemo.toml). Switch it on in "
                    "Settings → General («Настройки → Общие»), or run amemo embed enable")
        return "AMEMO_BACKEND=none disables semantic search. To enable it, unset AMEMO_BACKEND and run amemo embed enable"
    if reason == "backend_unknown" or r["backend"] != "fastembed":
        return f"AMEMO_BACKEND {r['backend']!r}: use fastembed or none"
    if not r["fastembed"]:
        return INSTALL_HINT
    if reason == "no_active_model":
        return f"run amemo embed enable to download the model (~{MB} MB)"
    if reason == "provider_mismatch":
        return "the active model uses another provider. Run amemo embed enable to activate the default model"
    if reason == "embedding_failed":
        return f"cannot read the model files in {r['models_dir']}. Run amemo embed enable to download them again"
    return "amemo embed status"


def _coverage_text(coverage: dict) -> str:
    return f"{coverage['covered']} of {coverage['total']} documents have vectors"


def doctor_line(r: dict) -> tuple[str, str]:
    """Строка doctor «смысловой поиск»: статус и подробность с подсказкой."""
    m, c, step = r["model"], r["coverage"], next_step(r)
    if r["semantic"] == "used":
        detail = f"{m['name']} v{m['version']}: {_coverage_text(c)}"
        return ("warn", f"{detail} — {step}") if step else ("ok", detail)
    return "warn", f"unavailable ({r['reason']}): code and full-text search are available — {step}"


def run_status(ctx, args) -> int:
    conn = ctx.connect()

    def text(r):
        m, c = r["model"], r["coverage"]
        availability = "available" if r["semantic"] == "used" else f"unavailable ({r['reason']})"
        lines = [
            f"semantic search: {availability}",
            f"AMEMO_BACKEND: {r['backend']}",
            f"fastembed package: {'installed' if r['fastembed'] else 'not installed'}",
            f"model directory: {r['models_dir']}",
            f"model: {m['name']} v{m['version']} ({m['backend']}, {m['dims']} dimensions)" if m else "no active model",
        ]
        if c is not None:
            lines.append(_coverage_text(c) + (f", {c['missing']} missing" if c["missing"] else ""))
        else:
            lines.append(f"documents to embed: {r['documents']}")
        if r["error"]:
            lines.append(f"model error: {r['error']}")
        if step := next_step(r):
            lines.append(f"next step: {step}")
        return "\n".join(lines)
    ctx.emit(state(ctx, conn), text)
    return 0
