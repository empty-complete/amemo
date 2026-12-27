"""Локальные эмбеддинги текущих ревизий, покрытие модели и её безопасная смена.

Вектор принадлежит ревизии и модели. Синхронизация пересчитывает только текущие документы,
у которых изменился версионированный хэш поискового текста; вектора старых ревизий сохраняются.
fastembed — необязательная зависимость: её модуль и модель загружаются только при первом вызове.
Файлы модели лежат в models_dir() (AMEMO_MODELS, иначе FASTEMBED_CACHE_PATH, иначе ~/.local/share/amemo/models), а не
во временной папке fastembed по умолчанию: её чистит перезагрузка, и смысловой поиск молча ломался бы. Скачивает модель
только amemo embed enable (amemo/cli/commands/embed.py) — с разрешения человека.
"""
from __future__ import annotations

import hashlib
import importlib
import math
import os
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg
from pgvector import HalfVector
from pgvector.psycopg import register_vector

from . import cards
from .ids import uuid7
from .search import _FRESH_TEXT_HASH, SEARCH_TEXT_VERSION, _hash_params

Target = str


class EmbeddingError(ValueError):
    """Некорректный provider, отсутствующие данные или неполное покрытие модели."""


class EmbeddingProvider:
    """Базовый provider: единая проверка числа, размерности и конечности координат."""

    name: str
    version: str
    dims: int
    backend: str
    # последний расчёт не удался (поиск или досчёт), и с тех пор ни один не прошёл: смысловой поиск не работает,
    # даже если файлы модели на месте — пока следующий расчёт не удастся
    failed: bool = False

    def embed(self, texts) -> list[list[float]]:
        values = list(texts)
        if not values:
            return []
        try:
            checked = self._checked(values)
        except EmbeddingError:
            self.failed = True
            raise
        self.failed = False
        return checked

    def _checked(self, values: list[str]) -> list[list[float]]:
        vectors = list(self._embed(values))
        if len(vectors) != len(values):
            raise EmbeddingError(f"the provider returned {len(vectors)} vectors, {len(values)} were expected")
        checked = []
        for i, vector in enumerate(vectors):
            try:
                coordinates = list(vector)
            except TypeError as e:
                raise EmbeddingError(f"vector {i} is not a sequence of floats") from e
            if len(coordinates) != self.dims:
                raise EmbeddingError(f"vector {i}: {len(coordinates)} dimensions, {self.dims} were expected")
            try:
                converted = [float(value) for value in coordinates]
            except (TypeError, ValueError, OverflowError) as e:
                raise EmbeddingError(f"vector {i}: coordinates must be finite floats") from e
            if not all(math.isfinite(value) for value in converted):
                raise EmbeddingError(f"vector {i}: coordinates must be finite floats")
            checked.append(converted)
        return checked

    def _embed(self, texts: list[str]):
        raise NotImplementedError

    def files_present(self) -> bool | None:
        """Лежат ли файлы модели на этом устройстве — без загрузки модели (D5); None — provider этого не знает."""
        return None


DEFAULT_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"


def models_dir(env=None) -> Path:
    """Папка файлов модели: AMEMO_MODELS, иначе FASTEMBED_CACHE_PATH (переменная самого fastembed), иначе
    ~/.local/share/amemo/models — рядом с хранилищем копий, а не во временной папке."""
    env = os.environ if env is None else env
    for var in ("AMEMO_MODELS", "FASTEMBED_CACHE_PATH"):
        value = env.get(var, "").strip()
        if value:
            return Path(value).expanduser()
    home = Path(env.get("HOME") or Path.home())
    return home / ".local" / "share" / "amemo" / "models"


class FastembedProvider(EmbeddingProvider):
    """Ленивый fastembed; без allow_download разрешены только файлы локального кэша. Модель создаётся под замком:
    служба зовёт провайдер из пула потоков, и первые параллельные поиски иначе создали бы её каждый свою.
    cache_dir не задан — models_dir()."""

    backend = "fastembed"

    def __init__(self, model_name: str = DEFAULT_MODEL, *,
                 version: str = "1", dims: int = 384, cache_dir: str | None = None,
                 allow_download: bool = False):
        self.name = model_name
        self.version = version
        self.dims = dims
        self.cache_dir = cache_dir if cache_dir is not None else str(models_dir())
        self.allow_download = allow_download
        self._model = None
        self._lock = threading.Lock()

    def _embed(self, texts: list[str]):
        if self._model is None:
            with self._lock:
                if self._model is None:
                    self._model = self._load()
        try:
            return [vector.tolist() if hasattr(vector, "tolist") else vector
                    for vector in self._model.embed(texts)]
        except ModuleNotFoundError:
            raise
        except Exception as e:              # lazy_load: файлы модели читаются при первом embed
            # не удавшийся объект модели не держать: следующий расчёт прочтёт файлы заново, а files_present смотрит
            # на диск, а не на этот объект
            self._model = None
            raise EmbeddingError(f"fastembed: the model {self.name} does not compute vectors: {type(e).__name__}: {e}") from e

    def files_present(self) -> bool:
        """Модель уже загружена или её файлы (.onnx) лежат в папке кэша под каталогом с её именем
        (models--qdrant--paraphrase-multilingual-MiniLM-L12-v2-onnx-Q/…): без загрузки ONNX в память (D5).
        Считается только настоящий непустой файл: пустой и ссылка в никуда (папка моделей скопирована без blobs) —
        не файлы модели (E0)."""
        if self._model is not None:
            return True
        short = self.name.rsplit("/", 1)[-1].lower()

        def real(path: Path) -> bool:
            try:
                return path.is_file() and path.stat().st_size > 0
            except OSError:
                return False

        try:
            return any(folder.is_dir() and short in folder.name.lower() and any(real(f) for f in folder.rglob("*.onnx"))
                       for folder in Path(self.cache_dir).iterdir())
        except OSError:
            return False

    def _load(self):
        """Модуль fastembed и модель; ошибка не запоминается — следующий вызов попробует снова."""
        try:
            module = importlib.import_module("fastembed")
        except ModuleNotFoundError as e:
            if e.name != "fastembed":
                raise
            raise EmbeddingError("fastembed is not installed: install the optional extra amemo[embed]") from e
        try:
            return module.TextEmbedding(
                model_name=self.name,
                cache_dir=self.cache_dir,
                lazy_load=True,
                local_files_only=not self.allow_download,
            )
        except ModuleNotFoundError:
            raise                       # чужая зависимость не установлена — ошибка окружения, как при импорте
        except Exception as e:          # нет файлов модели в кэше, повреждённая модель: provider недоступен
            raise EmbeddingError(f"fastembed: the model {self.name} cannot be created: {type(e).__name__}: {e}") from e


def _configured_backend() -> str:
    """backend из amemo.toml: только none что-то меняет, иное и отсутствие — fastembed (по умолчанию)."""
    from . import settings

    value = settings.file_value("backend")
    return "none" if isinstance(value, str) and value.strip().lower() == "none" else "fastembed"


def get_provider(explicit: EmbeddingProvider | None = None) -> EmbeddingProvider | None:
    """Выбрать provider по AMEMO_BACKEND, затем по backend в amemo.toml (выключатель «Смысловой поиск» в настройках
    приложения, doc_settings); none имеет приоритет даже над явным аргументом."""
    backend = os.environ.get("AMEMO_BACKEND", "").strip().lower() or _configured_backend()
    if backend == "none":
        return None
    if explicit is not None:
        return explicit
    if backend == "fastembed":
        return FastembedProvider()
    raise EmbeddingError(f"unknown AMEMO_BACKEND {backend!r}: fastembed or none is required")


def text_hash(document: str) -> str:
    """Хэш именно поискового документа; версия текста входит и в метку, и в preimage."""
    preimage = f"amemo-search-text\0{SEARCH_TEXT_VERSION}\0{document}".encode("utf-8")
    return f"sha256-s{SEARCH_TEXT_VERSION}:{hashlib.sha256(preimage).hexdigest()}"


def _model_id(value: Any) -> uuid.UUID:
    if isinstance(value, dict):
        value = value.get("id")
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
    except (ValueError, AttributeError) as e:
        raise EmbeddingError(f"model_id {value!r}: not a UUID") from e


def _model_row(conn: psycopg.Connection, model_id, *, lock: bool = False):
    row = conn.execute(
        "SELECT id, name, version, dims, backend, active, created_at FROM embedding_model "
        f"WHERE id = %s{' FOR UPDATE' if lock else ''}", (_model_id(model_id),)).fetchone()
    if row is None:
        raise EmbeddingError(f"the embedding model {model_id} is not registered")
    return row


def _model_json(row) -> dict:
    return {
        "id": str(row[0]), "name": row[1], "version": row[2], "dims": row[3],
        "backend": row[4], "active": row[5], "created_at": row[6].isoformat(),
    }


def register_model(conn: psycopg.Connection, provider: EmbeddingProvider) -> dict:
    """Идемпотентно зарегистрировать метаданные provider и адаптеры pgvector для соединения."""
    if not all(isinstance(getattr(provider, field, None), str) and getattr(provider, field).strip()
               for field in ("name", "version", "backend")):
        raise EmbeddingError("provider: name, version and backend must be non-empty strings")
    if isinstance(provider.dims, bool) or not isinstance(provider.dims, int) or provider.dims <= 0:
        raise EmbeddingError("provider.dims must be a positive integer")
    register_vector(conn)
    with conn.transaction():
        row = conn.execute(
            "SELECT id, name, version, dims, backend, active, created_at FROM embedding_model "
            "WHERE name = %s AND version = %s AND backend = %s",
            (provider.name, provider.version, provider.backend)).fetchone()
        if row is not None:
            if row[3] != provider.dims:
                raise EmbeddingError(f"the model is already registered with {row[3]} dimensions, not {provider.dims}")
            return _model_json(row)
        model_id = uuid7()
        now = datetime.now(timezone.utc)
        conn.execute(
            "INSERT INTO embedding_model (id, name, version, dims, backend, active, created_at) "
            "VALUES (%s, %s, %s, %s, %s, false, %s)",
            (model_id, provider.name, provider.version, provider.dims, provider.backend, now))
    return _model_json(_model_row(conn, model_id))


# карточка, которую никто не цитирует, вектора не получает (литература 5.7): ни досчёт, ни покрытие её не считают
_NOT_QUIET = f"d.record_id NOT IN ({cards.QUIET_SQL})"


def _documents_with_embeddings(conn: psycopg.Connection, model_id) -> list[tuple]:
    from . import visibility

    return conn.execute(
        "SELECT d.target, d.record_id, d.revision_id, d.document, e.text_hash, e.dims "
        "FROM search_document d LEFT JOIN embedding e ON e.target = d.target "
        "AND e.revision_id = d.revision_id AND e.model_id = %s "
        f"WHERE {visibility.record_sql('d.record_id')} AND {_NOT_QUIET} ORDER BY d.target, d.record_id",
        (_model_id(model_id),)).fetchall()


def _current(rows: list[tuple], dims: int) -> tuple[list[tuple], list[tuple]]:
    fresh, stale = [], []
    for row in rows:
        expected = text_hash(row[3])
        (fresh if row[4] == expected and row[5] == dims else stale).append(row)
    return fresh, stale


def embedding_coverage(conn: psycopg.Connection, model_id) -> dict:
    """Покрытие именно текущих документов актуальным хэшем; пустая база покрыта полностью."""
    model = _model_row(conn, model_id)
    rows = _documents_with_embeddings(conn, model[0])
    fresh, stale = _current(rows, model[3])
    return {
        "model_id": str(model[0]), "total": len(rows), "covered": len(fresh),
        "missing": len(stale), "complete": not stale,
    }


def _write_embeddings(conn: psycopg.Connection, model, documents: list[tuple],
                      vectors: list[list[float]]) -> None:
    register_vector(conn)
    now = datetime.now(timezone.utc)
    with conn.transaction():
        for row, vector in zip(documents, vectors):
            conn.execute(
                "INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (target, revision_id, model_id) DO UPDATE SET "
                "dims = EXCLUDED.dims, text_hash = EXCLUDED.text_hash, vec = EXCLUDED.vec, "
                "created_at = EXCLUDED.created_at",
                (row[0], row[2], model[0], model[3], text_hash(row[3]), HalfVector(vector), now))


def _check_provider(model, provider: EmbeddingProvider) -> None:
    if provider.dims != model[3]:
        raise EmbeddingError(f"the provider has {provider.dims} dimensions, the model has {model[3]}")


def sync_embeddings(conn: psycopg.Connection, model_id, provider: EmbeddingProvider | None = None) -> dict:
    """Вычислить недостающие/устаревшие вектора текущих документов одним батчем."""
    model = _model_row(conn, model_id)
    rows = _documents_with_embeddings(conn, model[0])
    _, stale = _current(rows, model[3])
    if not stale:
        return {"embedded": 0, **embedding_coverage(conn, model[0])}
    selected = get_provider(provider)
    if selected is None:
        return {"embedded": 0, **embedding_coverage(conn, model[0])}
    _check_provider(model, selected)
    vectors = selected.embed([row[3] for row in stale])       # вся проверка — до первого INSERT
    _write_embeddings(conn, model, stale, vectors)
    return {"embedded": len(stale), **embedding_coverage(conn, model[0])}


def embed_revision(conn: psycopg.Connection, target: Target, revision_id, model_id,
                   provider: EmbeddingProvider | None = None) -> dict:
    """Вектор одной текущей ревизии; совпадающий хэш повторно provider не вызывает."""
    if target not in ("atom", "entity"):
        raise EmbeddingError(f"unknown record target {target!r}")
    target = "atom"                       # entity — устаревшее имя той же записи (до 0.3.0)
    model = _model_row(conn, model_id)
    row = conn.execute(
        "SELECT d.target, d.record_id, d.revision_id, d.document, e.text_hash, e.dims "
        "FROM search_document d LEFT JOIN embedding e ON e.target = d.target "
        "AND e.revision_id = d.revision_id AND e.model_id = %s "
        "WHERE d.target = %s AND d.revision_id = %s",
        (model[0], target, revision_id)).fetchone()
    if row is None:
        raise EmbeddingError(f"the current search revision {target}:{revision_id} is not found")
    digest = text_hash(row[3])
    result = {"target": target, "revision_id": str(row[2]), "model_id": str(model[0]),
              "text_hash": digest, "embedded": False}
    if row[4] == digest and row[5] == model[3]:
        return result
    if conn.execute(f"SELECT %s::uuid IN ({cards.QUIET_SQL})", (row[1],)).fetchone()[0]:
        return result                     # карточка, которую никто не цитирует (литература 5.7)
    selected = get_provider(provider)
    if selected is None:
        return result
    _check_provider(model, selected)
    vector = selected.embed([row[3]])
    _write_embeddings(conn, model, [row], vector)
    result["embedded"] = True
    return result


def activate_model(conn: psycopg.Connection, model_id) -> dict:
    """Атомарно сделать модель единственной активной; неполное покрытие запрещает смену."""
    with conn.transaction():
        model = _model_row(conn, model_id, lock=True)
        coverage = embedding_coverage(conn, model[0])
        if not coverage["complete"]:
            raise EmbeddingError(f"the model cannot be activated: {coverage['missing']} embeddings are missing")
        # UNIQUE на active проверяется после каждой строки: сначала снимаем старый флаг,
        # затем ставим новый. Оба UPDATE остаются неделимыми для других транзакций.
        conn.execute("UPDATE embedding_model SET active = false WHERE active AND id <> %s", (model[0],))
        conn.execute("UPDATE embedding_model SET active = true WHERE id = %s", (model[0],))
        model = _model_row(conn, model[0])
    return _model_json(model)


# --- смысловой поиск включён всегда: вектора досчитывает служба, а не человек командой ---

KEEP_BATCH = 32                         # документов за проход: модель не занимает процессор надолго
KEEP_LOCK = 0x616D656D0000000B          # ключ pg_advisory_lock: один досчитывающий на базу («amemo» + 11)
_NOT_FRESH = f"(e.revision_id IS NULL OR e.dims <> %(dims)s OR NOT ({_FRESH_TEXT_HASH}))"
_STALE_FROM = ("FROM search_document d LEFT JOIN embedding e ON e.target = d.target "
               "AND e.revision_id = d.revision_id AND e.model_id = %(model_id)s "
               f"WHERE {_NOT_FRESH} AND {_NOT_QUIET}")


def _stale_params(model) -> dict:
    return {"model_id": model[0], "dims": model[3], **_hash_params()}


def _stale_documents(conn: psycopg.Connection, model, limit: int) -> list[tuple]:
    """До limit текущих документов без свежего вектора модели. Отбор — в SQL: тексты остальных не читаются."""
    return conn.execute(
        f"SELECT d.target, d.record_id, d.revision_id, d.document, e.text_hash, e.dims {_STALE_FROM} "
        "ORDER BY d.target, d.record_id LIMIT %(limit)s", {**_stale_params(model), "limit": limit}).fetchall()


def _stale_count(conn: psycopg.Connection, model) -> int:
    return conn.execute(f"SELECT count(*) {_STALE_FROM}", _stale_params(model)).fetchone()[0]


def _kept(state: str, embedded: int = 0, missing: int = 0, why: str | None = None) -> dict:
    """why — только у unavailable: no_files (файлов модели нет) или failed (файлы есть, модель не считает), E0."""
    return {"state": state, "embedded": embedded, "missing": missing, **({"why": why} if why else {})}


def _unavailable(selected: EmbeddingProvider, missing: int = 0) -> dict:
    return _kept("unavailable", missing=missing, why="no_files" if selected.files_present() is False else "failed")


def keep(conn: psycopg.Connection, provider: EmbeddingProvider | None = None, *, batch: int = KEEP_BATCH) -> dict:
    """Держать смысловой поиск включённым без человека; служба зовёт это по расписанию (service/app.py).

    Активная модель есть — досчитать вектора новых и изменённых записей, до batch за вызов. Активной модели нет —
    взять модель provider, если она считает на месте (provider по умолчанию ничего не скачивает: нужны уже лежащие
    файлы модели), посчитать вектора пачками и, когда текущие документы покрыты целиком, сделать её активной — то же,
    что amemo embed enable, только без загрузки.

    Ответ — {"state", "embedded", "missing"}: embedded — посчитано за вызов, missing — сколько документов ещё без
    вектора. state: on — канал работает; enabling — вектора считаются, модель ещё не активна; off — AMEMO_BACKEND
    выключает канал или неизвестен; unavailable — модель не считает (нет пакета или файлов модели); foreign —
    в базе активна другая модель, её не трогаем; busy — считает другой процесс."""
    try:
        selected = get_provider(provider)
    except EmbeddingError:
        return _kept("off")
    if selected is None:
        return _kept("off")
    model = conn.execute("SELECT id, name, version, dims, backend, active, created_at FROM embedding_model "
                         "WHERE active").fetchone()
    described = (getattr(selected, "name", None), getattr(selected, "version", None),
                 getattr(selected, "dims", None), getattr(selected, "backend", None))
    if model is not None and tuple(model[1:5]) != described:
        return _kept("foreign")
    if not conn.execute("SELECT pg_try_advisory_lock(%s)", (KEEP_LOCK,)).fetchone()[0]:
        return _kept("busy")
    try:
        if model is None:
            try:
                selected.embed(["amemo"])                  # считает ли модель на месте; нет — канал остаётся выключен
            except EmbeddingError:
                return _unavailable(selected)
            model = _model_row(conn, register_model(conn, selected)["id"])
        stale = _stale_documents(conn, model, batch)
        # модель в базе активна, а на месте ли её файлы (M15): по папке, без загрузки модели — служба без дела не
        # держит модель в памяти и не считает её каждые 30 секунд (D5)
        if not stale and model[5] and selected.files_present() is False:
            return _kept("unavailable", why="no_files")
        if not stale and model[5] and selected.failed:
            # поиск по смыслу или прошлый досчёт не посчитали, и с тех пор ни один расчёт не удался (файл повреждён):
            # тихий проход модель не запускает (D5), но и «Работает» не говорит
            return _kept("unavailable", why="failed")
        if stale:
            try:
                vectors = selected.embed([row[3] for row in stale])
            except EmbeddingError:
                return _unavailable(selected, _stale_count(conn, model))
            _write_embeddings(conn, model, stale, vectors)
        missing = _stale_count(conn, model)
        active = model[5]
        if not active and not missing:
            try:
                active = activate_model(conn, model[0])["active"]
            except EmbeddingError:                         # запись появилась между подсчётом и включением
                missing = _stale_count(conn, model)
        return _kept("on" if active else "enabling", len(stale), missing)
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (KEEP_LOCK,))
