"""Текст страниц — не кэш (lit-3, 0070): триггер amemo_text_guard отклоняет UPDATE, DELETE и TRUNCATE в object_text без
настройки сессии amemo.text_forget; текст файла без копии заменяется только новым чтением тех же байт. Тесты идут
только в CI."""
import os
import shutil

import psycopg
import pytest

from amemo import objects, sources
from samples import make_pdf
from test_service_write import MD, QUOTE

pytest_plugins = ["test_service_write"]          # фикстура kb

PERSON = "person:ann"
FORGET = "SELECT set_config('amemo.text_forget', 'on', true)"


def _read(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    assert QUOTE in objects.text(kb, store, version.object_id, 1)[0]
    return version


def _pages(kb, digest) -> list[tuple]:
    return kb.execute("SELECT page, text, text_source FROM object_text WHERE digest = %s ORDER BY page",
                      (digest,)).fetchall()


# --- П4.2: UPDATE и DELETE без настройки отклонены базой ---

@pytest.mark.parametrize("statement", [
    "UPDATE object_text SET text = 'другой' WHERE digest = %s",
    "UPDATE object_text SET text_source = 'ocr' WHERE digest = %s",
    "DELETE FROM object_text WHERE digest = %s",
    "TRUNCATE object_text",                      # удаление, которого строчный триггер не видит
])
def test_update_and_delete_without_the_setting_are_refused(kb, store, docs, statement):
    version = _read(kb, store, docs)
    before = _pages(kb, version.digest)
    params = (version.digest,) if "%s" in statement else None
    with pytest.raises(psycopg.errors.RaiseException, match="amemo.text_forget"):
        kb.execute(statement, params)
    kb.execute("SELECT set_config('amemo.text_forget', 'off', false)")
    with pytest.raises(psycopg.errors.RaiseException, match="amemo.text_forget"):
        kb.execute(statement, params)
    assert _pages(kb, version.digest) == before


def test_the_setting_lets_one_transaction_through_and_ends_with_it(kb, store, docs):
    version = _read(kb, store, docs)
    with kb.transaction():
        kb.execute(FORGET)
        kb.execute("UPDATE object_text SET text = text || ' ' WHERE digest = %s", (version.digest,))
    assert _pages(kb, version.digest)[0][1].endswith(" ")
    with pytest.raises(psycopg.errors.RaiseException):           # настройка жила до конца транзакции
        kb.execute("DELETE FROM object_text WHERE digest = %s", (version.digest,))
    with kb.transaction():
        kb.execute(FORGET)
        kb.execute("DELETE FROM object_text WHERE digest = %s", (version.digest,))
    assert _pages(kb, version.digest) == []


def test_inserting_text_needs_no_setting(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    kb.execute("INSERT INTO object_text (digest, page, text) VALUES (%s, 7, 'страница')", (version.digest,))
    assert (7, "страница", "layer") in _pages(kb, version.digest)


# --- П6.18: текст файла без копии переживает прежнюю очистку кэша; заменяется только новым чтением тех же байт ---

OLD_CLEARINGS = [
    # как сбрасывали кэш миграции 0006 и 0011 и как sync.purge удалял текст до 0070
    "DELETE FROM object_text t USING object_version v, object o WHERE v.digest = t.digest AND o.id = v.object_id",
    "DELETE FROM object_text t WHERE NOT EXISTS (SELECT 1 FROM object_version v WHERE v.digest = t.digest) "
    "OR true",
    "UPDATE object_text SET text_source = 'none' WHERE page = 0 OR true",
]


@pytest.mark.parametrize("clearing", OLD_CLEARINGS)
def test_the_text_of_a_file_without_a_copy_survives_the_old_cache_clearing(kb, store, docs, clearing):
    version = _read(kb, store, docs)
    (docs / MD).unlink()                                         # файла больше нет, копии не было
    assert not store.root.exists()
    before = _pages(kb, version.digest)
    with pytest.raises(psycopg.errors.RaiseException):
        kb.execute(clearing)
    assert _pages(kb, version.digest) == before
    assert QUOTE in objects.text(kb, store, version.object_id, 1)[0]      # читается без файла


def test_the_text_is_replaced_only_by_a_new_reading_of_the_same_bytes(kb, store, docs, monkeypatch):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    # прочитано без распознавания: страница — скан, который нечем было распознать
    kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 1, '', 'image')",
               (version.digest,))
    read = []

    def extract(file, suffix=None):
        read.append(file.read_bytes())
        return sources.Extracted(["Распознанный текст страницы."], frozenset({1}))

    monkeypatch.setattr(sources, "ocr_languages", lambda: "rus")
    monkeypatch.setattr(sources, "extract_text", extract)
    assert objects.text(kb, store, version.object_id, 1) == ["Распознанный текст страницы."]
    assert read == [(docs / MD).read_bytes()]                    # новое чтение тех же байт
    assert _pages(kb, version.digest) == [(1, "Распознанный текст страницы.", "ocr")]
    with pytest.raises(psycopg.errors.RaiseException):           # настройка ушла вместе с той транзакцией
        kb.execute("DELETE FROM object_text WHERE digest = %s", (version.digest,))


def test_a_failed_new_reading_leaves_the_text(kb, store, docs, monkeypatch):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 1, '', 'image')",
               (version.digest,))
    (docs / MD).unlink()                                         # тех же байт больше нигде нет
    monkeypatch.setattr(sources, "ocr_languages", lambda: "rus")
    got = objects.extraction(kb, store, version.object_id, 1)       # хранимый текст, нового чтения нет
    assert got.image == frozenset({1})
    assert _pages(kb, version.digest) == [(1, "", "image")]


# --- review lit-3: чтение без страниц, другие байты, другое имя тех же байт ---

def _scan_pages(kb, digest):
    """Прочитано без распознавания: страница с текстовым слоем и скан, который нечем было распознать."""
    kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 1, %s, 'layer'), "
               "(%s, 2, '', 'image')", (digest, QUOTE, digest))


def test_a_reading_without_pages_leaves_the_stored_pages(kb, store, docs, monkeypatch):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    _scan_pages(kb, version.digest)
    before = _pages(kb, version.digest)
    monkeypatch.setattr(sources, "ocr_languages", lambda: "rus")
    monkeypatch.setattr(sources, "extract_text", lambda file, suffix=None: sources.Extracted(None))
    got = objects.extraction(kb, store, version.object_id, 1)
    assert got.pages == [QUOTE, ""] and got.image == frozenset({2})
    assert _pages(kb, version.digest) == before


def test_other_bytes_with_the_same_size_and_time_write_no_text(kb, store, docs, monkeypatch):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    file = docs / MD
    st = file.stat()
    data = file.read_bytes()
    file.write_bytes(data[:-1] + (b"X" if data[-1:] != b"X" else b"Y"))   # та же длина
    os.utime(file, ns=(st.st_atime_ns, st.st_mtime_ns))                   # и то же время
    monkeypatch.setattr(sources, "ocr_languages", lambda: "rus")
    monkeypatch.setattr(sources, "extract_text", lambda file, suffix=None: sources.Extracted(["Чужой текст."]))
    with pytest.raises(objects.NotHere):          # место совпало по размеру и времени, а байты другие
        objects.extraction(kb, store, version.object_id, 1)
    assert _pages(kb, version.digest) == []
    _scan_pages(kb, version.digest)
    before = _pages(kb, version.digest)
    got = objects.extraction(kb, store, version.object_id, 1)
    assert got.pages == [QUOTE, ""]
    assert _pages(kb, version.digest) == before


def test_the_same_bytes_under_another_suffix_are_read_by_the_version_name(kb, store, docs, monkeypatch):
    make_pdf(docs / "договор.pdf", ["Текст договора, страница первая."])
    version = objects.ingest(kb, store, docs, "договор.pdf", agent=PERSON)
    shutil.copyfile(docs / "договор.pdf", docs / "договор.pdf.bak")
    again = objects.ingest(kb, store, docs, "договор.pdf.bak", agent=PERSON)
    assert again.digest == version.digest
    (docs / "договор.pdf").unlink()               # те же байты остались только под другим именем
    seen = []

    def extract(file, suffix=None):
        seen.append((file.name, suffix))
        return sources.Extracted(["Текст договора."])

    monkeypatch.setattr(sources, "extract_text", extract)
    assert objects.extraction(kb, store, version.object_id, 1).pages == ["Текст договора."]
    assert seen == [("договор.pdf.bak", ".pdf")]
