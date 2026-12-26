"""«Скачать» модель смыслового поиска из настроек приложения (G25b): то же, что amemo embed enable --yes, но в фоне
службы и только по нажатию человека. Модель по умолчанию (embed.DEFAULT_MODEL, около 250 МБ) качается в
embed.models_dir(); пока идёт загрузка, status() отдаёт, сколько байт уже в папке, — экран рисует полосу. Скачанная
модель регистрируется, вектора текущих документов считаются, и модель становится активной — и тогда, когда в базе была
другая модель (why other_model): человек нажал «Скачать», чтобы поиск снова работал.

Одна загрузка на процесс: повторное нажатие, пока она идёт, ничего не начинает. Ошибка не запоминается дольше
следующего нажатия."""
from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from pathlib import Path

log = logging.getLogger(__name__)

MB = 250                                # примерный размер файлов модели по умолчанию (как amemo embed enable)
TOTAL = MB * 1024 * 1024
PROBE = "amemo"
ATTEMPTS = 3                            # счёт и активация: запись между ними — посчитать недостающее снова

_lock = threading.Lock()
_state: dict = {"state": "idle", "bytes": 0, "total": TOTAL, "error": None}
_base = 0                               # байт в папке моделей до начала загрузки


def _size(folder: Path) -> int:
    total = 0
    try:
        for path in folder.rglob("*"):
            try:
                if path.is_file() and not path.is_symlink():
                    total += path.stat().st_size
            except OSError:
                continue
    except OSError:
        return 0
    return total


def status() -> dict:
    """{state: idle | downloading | preparing | done | failed, bytes, total, error}: bytes растут по мере загрузки."""
    from . import embed

    with _lock:
        now = dict(_state)
    if now["state"] == "downloading":
        now["bytes"] = min(max(0, _size(embed.models_dir()) - _base), TOTAL)
    return now


def start(connect: Callable, *, on_ready: Callable[[], None] | None = None, provider_factory=None) -> dict:
    """Начать загрузку в фоне, если она не идёт; connect() — контекст соединения с базой (пул службы)."""
    global _base
    from . import embed

    with _lock:
        if _state["state"] in ("downloading", "preparing"):
            return dict(_state)
        _base = _size(embed.models_dir())
        _state.update(state="downloading", bytes=0, error=None)
    factory = provider_factory or (lambda: embed.FastembedProvider(cache_dir=str(embed.models_dir()),
                                                                   allow_download=True))
    threading.Thread(target=_run, args=(connect, factory, on_ready), name="amemo-model-download",
                     daemon=True).start()
    return status()


def _run(connect: Callable, factory, on_ready) -> None:
    from . import embed

    try:
        provider = factory()
        provider.embed([PROBE])                     # скачивает файлы модели и проверяет, что она считает
        with _lock:
            _state.update(state="preparing", bytes=TOTAL)
        with connect() as conn:
            model = embed.register_model(conn, provider)
            for attempt in range(ATTEMPTS):
                embed.sync_embeddings(conn, model["id"], provider)
                try:
                    embed.activate_model(conn, model["id"])
                    break
                except embed.EmbeddingError:
                    if attempt == ATTEMPTS - 1:
                        raise
        with _lock:
            _state.update(state="done")
    except Exception as e:                           # noqa: BLE001 — ответ человеку на экране, служба живёт дальше
        log.warning("the semantic search model was not downloaded: %s: %s", type(e).__name__, e)
        with _lock:
            _state.update(state="failed", error=type(e).__name__)
    finally:
        if on_ready is not None:
            on_ready()


def _reset_for_tests() -> None:
    with _lock:
        _state.update(state="idle", bytes=0, total=TOTAL, error=None)
