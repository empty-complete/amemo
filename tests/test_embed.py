"""Локальные эмбеддинги: проверка provider, покрытие текущих ревизий, смена модели и досчитывание службой."""
import contextlib
import functools
import json
import math
import sys
import threading
import types

import psycopg
import pytest
from pgvector import HalfVector
from pgvector.psycopg import register_vector

from amemo import db, embed, ids, records
from amemo.records import Item
from conftest import FakeProvider

AGENT = "model:test"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def provider():
    return FakeProvider()


def put_atom(kb, label="Альфа", key="fact"):
    result = records.commit(kb, [Item("atom", {
        "ref": "@fact", "kind": "fact", "key": key,
        "label": {"ru": label}, "summary_plain": {"ru": f"Пояснение: {label}"},
    })], agent=AGENT)
    return result.revisions[0]


def revise_atom(kb, revision, label):
    result = records.commit(kb, [Item("atom", {
        "kind": "fact", "key": "fact", "label": {"ru": label},
        "summary_plain": {"ru": f"Пояснение: {label}"},
    }, record_id=revision.record_id)], agent=AGENT)
    return result.revisions[0]


def test_fake_provider_is_deterministic_and_empty_batch_does_not_call_model(provider):
    first = provider.embed(["alpha", "beta"])
    assert first == provider.embed(["alpha", "beta"])
    assert len(first) == 2 and all(len(vector) == 384 for vector in first)
    calls = len(provider.calls)
    assert provider.embed([]) == []
    assert len(provider.calls) == calls


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_provider_rejects_non_finite_coordinates(provider, value):
    provider.vector = lambda text: [value] * 384
    with pytest.raises(embed.EmbeddingError, match="finite"):
        provider.embed(["bad"])


def test_provider_rejects_wrong_vector_count(provider):
    provider._embed = lambda texts: []
    with pytest.raises(embed.EmbeddingError, match="vectors"):
        provider.embed(["one"])


def test_provider_rejects_wrong_dimensions(provider):
    provider.vector = lambda text: [0.0] * 383
    with pytest.raises(embed.EmbeddingError, match="384"):
        provider.embed(["bad"])


def test_register_model_is_idempotent_and_json_compatible(kb, provider):
    model = embed.register_model(kb, provider)
    assert model["name"] == "fake-text" and model["version"] == "1"
    assert model["dims"] == 384 and model["backend"] == "fake" and model["active"] is False
    assert embed.register_model(kb, provider) == model
    assert kb.execute("SELECT count(*) FROM embedding_model").fetchone()[0] == 1
    json.dumps(model)


def test_embed_revision_stores_versioned_document_hash_and_halfvec(kb, provider):
    revision = put_atom(kb)
    model = embed.register_model(kb, provider)
    result = embed.embed_revision(kb, "atom", revision.revision_id, model["id"], provider)
    document = kb.execute("SELECT document FROM search_document").fetchone()[0]
    row = kb.execute("SELECT dims, text_hash, vector_dims(vec) FROM embedding").fetchone()
    assert result["embedded"] is True
    assert result["text_hash"] == embed.text_hash(document)
    assert row == (384, embed.text_hash(document), 384)
    assert str(search_version := embed.SEARCH_TEXT_VERSION) in result["text_hash"]
    assert search_version == 1
    json.dumps(result)


def test_sync_skips_matching_hash_and_new_revision_keeps_old_vector(kb, provider):
    first = put_atom(kb)
    model = embed.register_model(kb, provider)
    assert embed.sync_embeddings(kb, model["id"], provider)["embedded"] == 1
    calls = len(provider.calls)
    assert embed.sync_embeddings(kb, model["id"], provider)["embedded"] == 0
    assert len(provider.calls) == calls

    second = revise_atom(kb, first, "Бета")
    assert embed.embedding_coverage(kb, model["id"])["missing"] == 1
    assert embed.sync_embeddings(kb, model["id"], provider)["embedded"] == 1
    rows = kb.execute("SELECT revision_id, text_hash FROM embedding ORDER BY created_at, revision_id").fetchall()
    assert {str(row[0]) for row in rows} == {str(first.revision_id), str(second.revision_id)}
    assert len({row[1] for row in rows}) == 2
    assert embed.embedding_coverage(kb, model["id"])["complete"] is True


@pytest.mark.parametrize("bad", ["count", "dims", "nan"])
def test_invalid_provider_output_is_rejected_before_insert(kb, provider, bad):
    put_atom(kb)
    model = embed.register_model(kb, provider)
    if bad == "count":
        provider._embed = lambda texts: []
    elif bad == "dims":
        provider.vector = lambda text: [0.0] * 383
    else:
        provider.vector = lambda text: [math.nan] * 384
    with pytest.raises(embed.EmbeddingError):
        embed.sync_embeddings(kb, model["id"], provider)
    assert kb.execute("SELECT count(*) FROM embedding").fetchone()[0] == 0


def test_halfvec_cosine_returns_expected_nearest_neighbour(kb, provider):
    first = put_atom(kb, "Альфа")
    second = put_atom(kb, "Бета", "other")
    model = embed.register_model(kb, provider)
    embed.sync_embeddings(kb, model["id"], provider)
    document = kb.execute("SELECT document FROM search_document WHERE revision_id = %s",
                          (first.revision_id,)).fetchone()[0]
    row = kb.execute(
        "SELECT revision_id, vec <=> %s AS distance FROM embedding "
        "WHERE model_id = %s ORDER BY distance, revision_id LIMIT 1",
        (HalfVector(provider.vector(document)), model["id"])).fetchone()
    assert str(row[0]) == str(first.revision_id)
    assert row[1] == pytest.approx(0.0)
    assert str(row[0]) != str(second.revision_id)


def test_hnsw_1024_exists_and_rejects_384_dimensional_value(kb, provider):
    revision = put_atom(kb)
    index = kb.execute("SELECT pg_get_indexdef('embedding_hnsw_1024'::regclass)").fetchone()[0]
    assert "halfvec(1024)" in index and "USING hnsw" in index
    model_id = ids.uuid7()
    kb.execute("INSERT INTO embedding_model (id, name, version, dims, backend, created_at) "
               "VALUES (%s, 'fake-large', '1', 1024, 'fake', now())", (model_id,))
    register_vector(kb)
    with pytest.raises(psycopg.errors.DataError, match="1024"):
        kb.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
                   "VALUES ('atom', %s, %s, 1024, 'bad', %s, now())",
                   (revision.revision_id, model_id, HalfVector([0.0] * 384)))
    assert kb.execute("SELECT count(*) FROM embedding").fetchone()[0] == 0


def test_activation_requires_full_coverage_and_switches_atomically(kb, provider):
    revision = put_atom(kb)
    first = embed.register_model(kb, provider)
    other_provider = FakeProvider()
    other_provider.version = "2"
    second = embed.register_model(kb, other_provider)

    with pytest.raises(embed.EmbeddingError, match="1"):
        embed.activate_model(kb, first["id"])
    assert embed.embedding_coverage(kb, first["id"]) == {
        "model_id": first["id"], "total": 1, "covered": 0, "missing": 1, "complete": False,
    }
    embed.sync_embeddings(kb, first["id"], provider)
    assert embed.activate_model(kb, first["id"])["active"] is True
    embed.sync_embeddings(kb, second["id"], other_provider)
    embed.activate_model(kb, second["id"])
    rows = kb.execute("SELECT id, active FROM embedding_model ORDER BY created_at, id").fetchall()
    assert [(str(row[0]), row[1]) for row in rows] == [(first["id"], False), (second["id"], True)]
    assert kb.execute("SELECT count(*) FROM embedding WHERE revision_id = %s",
                      (revision.revision_id,)).fetchone()[0] == 2


def test_empty_database_has_complete_coverage_and_can_activate(kb, provider):
    model = embed.register_model(kb, provider)
    assert embed.embedding_coverage(kb, model["id"]) == {
        "model_id": model["id"], "total": 0, "covered": 0, "missing": 0, "complete": True,
    }
    assert embed.activate_model(kb, model["id"])["active"] is True


def test_backend_none_disables_provider_without_importing_fastembed(kb, provider, monkeypatch):
    put_atom(kb)
    model = embed.register_model(kb, provider)
    calls = len(provider.calls)
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setitem(sys.modules, "fastembed", None)
    result = embed.sync_embeddings(kb, model["id"])
    assert result["embedded"] == 0 and result["missing"] == 1
    assert len(provider.calls) == calls
    assert embed.get_provider() is None


class ExplodingProvider(FakeProvider):
    def _embed(self, texts):
        raise AssertionError("provider вызван при AMEMO_BACKEND=none")


def test_backend_none_overrides_explicit_provider_in_sync(kb, provider, monkeypatch):
    put_atom(kb)
    model = embed.register_model(kb, provider)
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setitem(sys.modules, "fastembed", None)
    result = embed.sync_embeddings(kb, model["id"], ExplodingProvider())
    assert result["embedded"] == 0 and result["missing"] == 1
    assert kb.execute("SELECT count(*) FROM embedding").fetchone()[0] == 0


def test_backend_none_overrides_explicit_provider_in_embed_revision(kb, provider, monkeypatch):
    revision = put_atom(kb)
    model = embed.register_model(kb, provider)
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setitem(sys.modules, "fastembed", None)
    result = embed.embed_revision(kb, "atom", revision.revision_id, model["id"], ExplodingProvider())
    assert result["embedded"] is False
    assert kb.execute("SELECT count(*) FROM embedding").fetchone()[0] == 0


def test_fastembed_is_lazy_and_download_requires_explicit_permission(monkeypatch):
    created = []

    class TextEmbedding:
        def __init__(self, **kwargs):
            created.append(kwargs)

        def embed(self, texts):
            return [[0.0] * 384 for _ in texts]

    fake_module = types.SimpleNamespace(TextEmbedding=TextEmbedding)
    monkeypatch.setitem(sys.modules, "fastembed", fake_module)
    provider = embed.FastembedProvider(cache_dir="/unused/test-cache")
    assert created == []
    assert provider.embed([]) == []
    assert created == []
    assert len(provider.embed(["one"])) == 1
    assert created[0]["lazy_load"] is True
    assert created[0]["local_files_only"] is True
    assert created[0]["cache_dir"] == "/unused/test-cache"

    allowed = embed.FastembedProvider(allow_download=True)
    allowed.embed(["one"])
    assert created[1]["local_files_only"] is False


def test_fastembed_preserves_transitive_module_not_found(monkeypatch):
    def missing_dependency(name):
        raise ModuleNotFoundError("No module named 'transitive_dependency'", name="transitive_dependency")

    monkeypatch.setattr(embed.importlib, "import_module", missing_dependency)
    with pytest.raises(ModuleNotFoundError) as caught:
        embed.FastembedProvider().embed(["one"])
    assert caught.value.name == "transitive_dependency"


@pytest.mark.parametrize("stage", ["create", "embed"])
def test_fastembed_model_failure_is_embedding_error(monkeypatch, stage):
    """Нет файлов модели в локальном кэше — EmbeddingError, а не сырое исключение fastembed: неявный провайдер
    автопроверки тогда объявляет ослабление (provider_error), а не роняет запись."""
    class TextEmbedding:
        def __init__(self, **kwargs):
            if stage == "create":
                raise ValueError("Could not find model files in the local cache")

        def embed(self, texts):
            raise RuntimeError("onnx model file is missing")
            yield  # pragma: no cover — генератор, как у fastembed

    monkeypatch.setitem(sys.modules, "fastembed", types.SimpleNamespace(TextEmbedding=TextEmbedding))
    with pytest.raises(embed.EmbeddingError, match="fastembed"):
        embed.FastembedProvider().embed(["one"])


def test_fastembed_model_creation_keeps_transitive_module_not_found(monkeypatch):
    class TextEmbedding:
        def __init__(self, **kwargs):
            raise ModuleNotFoundError("No module named 'onnxruntime'", name="onnxruntime")

    monkeypatch.setitem(sys.modules, "fastembed", types.SimpleNamespace(TextEmbedding=TextEmbedding))
    with pytest.raises(ModuleNotFoundError) as caught:
        embed.FastembedProvider().embed(["one"])
    assert caught.value.name == "onnxruntime"


def test_fastembed_concurrent_first_calls_create_model_once(monkeypatch):
    """Служба зовёт провайдер из пула потоков: первые параллельные поиски создают модель один раз (замок)."""
    import threading
    import time

    created = []
    start = threading.Barrier(8)

    class TextEmbedding:
        def __init__(self, **kwargs):
            created.append(kwargs)
            time.sleep(0.05)                  # создание долгое: без замка другие потоки успели бы начать своё

        def embed(self, texts):
            return [[0.0] * 384 for _ in texts]

    monkeypatch.setitem(sys.modules, "fastembed", types.SimpleNamespace(TextEmbedding=TextEmbedding))
    provider = embed.FastembedProvider()
    results, errors = [], []

    def first_search():
        start.wait()
        try:
            results.append(provider.embed(["one"]))
        except Exception as e:  # pragma: no cover — сбой виден в assert ниже
            errors.append(e)

    threads = [threading.Thread(target=first_search) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == [] and len(results) == 8
    assert len(created) == 1


# --- смысловой поиск включён всегда: embed.keep и проход службы ---

def enable(kb, provider):
    model = embed.register_model(kb, provider)
    embed.sync_embeddings(kb, model["id"], provider)
    return embed.activate_model(kb, model["id"])


def test_keep_embeds_new_records_of_the_active_model(kb, provider):
    put_atom(kb)
    model = enable(kb, provider)
    put_atom(kb, "Бета", key="second")
    assert embed.embedding_coverage(kb, model["id"])["missing"] == 1

    assert embed.keep(kb, provider) == {"state": "on", "embedded": 1, "missing": 0}
    assert embed.embedding_coverage(kb, model["id"])["complete"]
    assert embed.keep(kb, provider) == {"state": "on", "embedded": 0, "missing": 0}


def test_keep_embeds_a_changed_record_again(kb, provider):
    revision = put_atom(kb)
    model = enable(kb, provider)
    revise_atom(kb, revision, "Альфа, новая редакция")

    assert embed.keep(kb, provider) == {"state": "on", "embedded": 1, "missing": 0}
    assert embed.embedding_coverage(kb, model["id"])["complete"]


def test_keep_enables_the_model_by_itself_in_batches(kb, provider):
    """Активной модели нет, а provider считает на месте: вектора идут пачками, модель включается на полном покрытии."""
    for i in range(3):
        put_atom(kb, f"Запись {i}", key=f"k{i}")

    assert embed.keep(kb, provider, batch=2) == {"state": "enabling", "embedded": 2, "missing": 1}
    assert kb.execute("SELECT count(*) FROM embedding_model WHERE active").fetchone()[0] == 0
    assert embed.keep(kb, provider, batch=2) == {"state": "on", "embedded": 1, "missing": 0}
    assert kb.execute("SELECT name FROM embedding_model WHERE active").fetchone()[0] == provider.name


def test_keep_says_unavailable_when_the_active_model_has_no_files_here(kb, provider):
    """M15: база перенесена на другое устройство или кэш модели удалён — модель в базе активна, новых записей нет,
    а считать нечем: проход говорит unavailable, и строка «Смысловой поиск» не пишет «Работает»."""
    put_atom(kb)
    enable(kb, provider)
    provider.files_present = lambda: False
    assert embed.keep(kb, provider) == {"state": "unavailable", "embedded": 0, "missing": 0, "why": "no_files"}


def test_an_idle_pass_does_not_run_the_model(kb, provider):
    """D5: всё посчитано и никто не ищет — проход смотрит файлы модели на диске, а не считает пробный вектор: служба
    без дела не загружает модель в память и не гоняет её каждые 30 секунд."""
    put_atom(kb)
    enable(kb, provider)

    def never(texts):
        raise AssertionError("an idle pass ran the model")

    provider._embed = never
    provider.files_present = lambda: True
    assert embed.keep(kb, provider) == {"state": "on", "embedded": 0, "missing": 0}


def test_a_failed_search_keeps_settings_from_saying_it_works_until_one_succeeds(kb, provider):
    """Файл модели повреждён, но не пуст, и все записи с векторами: поиск по смыслу падает, а тихий проход модель не
    запускает (D5). Провайдер помнит неудачу, и проход говорит unavailable/failed, пока расчёт снова не удастся."""
    put_atom(kb)
    enable(kb, provider)
    provider.files_present = lambda: True
    working = provider._embed

    def broken(texts):
        raise embed.EmbeddingError("the model file is cut short")

    provider._embed = broken
    with pytest.raises(embed.EmbeddingError):
        provider.embed(["камертон"])                               # поиск по смыслу
    assert embed.keep(kb, provider) == {"state": "unavailable", "embedded": 0, "missing": 0, "why": "failed"}
    assert embed.keep(kb, provider)["why"] == "failed"              # следующий тихий проход причину не теряет
    provider._embed = working
    provider.embed(["камертон"])                                    # файл заменили — расчёт удался
    assert embed.keep(kb, provider) == {"state": "on", "embedded": 0, "missing": 0}


def test_a_failed_model_object_is_dropped(tmp_path):
    """Не удавшийся объект fastembed не остаётся в провайдере: следующий расчёт читает файлы заново, а files_present
    смотрит на диск, а не на этот объект."""
    model = embed.FastembedProvider(cache_dir=str(tmp_path))

    class Broken:
        def embed(self, texts):
            raise RuntimeError("ONNX: truncated file")

    model._model = Broken()
    with pytest.raises(embed.EmbeddingError):
        model.embed(["камертон"])
    assert model._model is None and model.failed is True and model.files_present() is False


def test_the_model_files_are_seen_on_disk_without_loading_the_model(tmp_path):
    """D5: FastembedProvider узнаёт свои файлы по папке кэша (каталог с именем модели и .onnx внутри)."""
    model = embed.FastembedProvider(cache_dir=str(tmp_path))
    assert model.files_present() is False
    folder = tmp_path / "models--qdrant--paraphrase-multilingual-MiniLM-L12-v2-onnx-Q" / "snapshots" / "abc"
    folder.mkdir(parents=True)
    assert model.files_present() is False                  # каталог есть, а модели в нём нет
    (folder / "model_optimized.onnx").write_bytes(b"")
    assert model.files_present() is False                  # E0: пустой файл — не модель
    (folder / "model.onnx").symlink_to(tmp_path / "blobs" / "missing")
    assert model.files_present() is False                  # E0: ссылка в никуда (папка скопирована без blobs)
    (folder / "model_optimized.onnx").write_bytes(b"x")
    assert model.files_present() is True and model._model is None


def test_keep_leaves_search_off_when_the_model_cannot_count(kb, provider):
    """Нет файлов модели или пакета: канал остаётся выключен, в базе не появляется пустая модель."""
    put_atom(kb)

    def broken(texts):
        raise embed.EmbeddingError("нет файлов модели")

    provider._embed = broken
    assert embed.keep(kb, provider) == {"state": "unavailable", "embedded": 0, "missing": 0, "why": "failed"}
    provider.files_present = lambda: False                       # E0: причина — файлов модели нет
    assert embed.keep(kb, provider)["why"] == "no_files"
    assert kb.execute("SELECT count(*) FROM embedding_model").fetchone()[0] == 0


def test_keep_does_not_touch_a_foreign_active_model(kb, provider):
    put_atom(kb)
    model = enable(kb, provider)
    put_atom(kb, "Бета", key="second")
    other = FakeProvider()
    other.name = "other-text"

    assert embed.keep(kb, other) == {"state": "foreign", "embedded": 0, "missing": 0}
    assert embed.embedding_coverage(kb, model["id"])["missing"] == 1
    assert kb.execute("SELECT count(*) FROM embedding_model").fetchone()[0] == 1


def test_keep_is_off_when_the_backend_is_disabled(kb, provider, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    put_atom(kb)

    assert embed.keep(kb, provider) == {"state": "off", "embedded": 0, "missing": 0}
    assert kb.execute("SELECT count(*) FROM embedding_model").fetchone()[0] == 0


class OnePool:
    """Пул из одного соединения — как app.state.pool у фоновой задачи службы."""

    def __init__(self, conn):
        self.conn = conn

    @contextlib.contextmanager
    def connection(self):
        if self.conn is None:
            raise psycopg.OperationalError("база недоступна")
        yield self.conn


def service_app(conn, provider):
    state = types.SimpleNamespace(pool=OnePool(conn), provider=provider, provider_chosen=True,
                                  provider_lock=threading.Lock())
    return types.SimpleNamespace(state=state)


def test_service_pass_counts_vectors_and_says_when_to_come_back(kb, provider, monkeypatch):
    """Проход службы: пока остаются документы без вектора — следующий сразу; всё посчитано — через KEEP_EVERY."""
    from amemo.service import app as service

    put_atom(kb)
    put_atom(kb, "Бета", key="second")
    monkeypatch.setattr(embed, "keep", functools.partial(embed.keep, batch=1))
    application = service_app(kb, provider)

    assert service._keep_embeddings(application) == 0.0
    assert kb.execute("SELECT count(*) FROM embedding_model WHERE active").fetchone()[0] == 0
    assert service._keep_embeddings(application) == service.KEEP_EVERY
    assert kb.execute("SELECT count(*) FROM embedding_model WHERE active").fetchone()[0] == 1
    assert kb.execute("SELECT count(*) FROM embedding").fetchone()[0] == 2


def test_service_pass_waits_long_when_there_is_nothing_to_count_with(kb, provider):
    from amemo.service import app as service

    put_atom(kb)

    def broken(texts):
        raise embed.EmbeddingError("нет файлов модели")

    provider._embed = broken
    assert service._keep_embeddings(service_app(kb, provider)) == service.KEEP_IDLE


def test_service_pass_survives_a_database_failure(provider):
    from amemo.service import app as service

    assert service._keep_embeddings(service_app(None, provider)) == service.KEEP_EVERY
