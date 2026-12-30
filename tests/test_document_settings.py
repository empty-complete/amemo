"""G25: папка документов, смысловой поиск и распознавание сканов из настроек приложения (amemo/doc_settings.py,
GET/PUT /settings/documents). По умолчанию ничего не пишется; запись — те же ключи amemo.toml, что у мастера и
команд; окружение сильнее файла."""
import tomllib

import pytest

from amemo import embed, settings

pytest_plugins = ["test_service_write"]     # фикстура kb

V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}
PATH = f"{V1}/settings/documents"


@pytest.fixture
def home(tmp_path, monkeypatch):
    """HOME службы и процесса — одна папка: embed.get_provider читает amemo.toml по окружению процесса. Системного
    tesseract нет: языки — только в ocr_data."""
    from amemo import sources

    folder = tmp_path / "home"
    monkeypatch.setenv("HOME", str(folder))
    monkeypatch.setattr(sources, "system_tessdata", lambda: None)
    tessdata = folder / ".local" / "share" / "amemo" / "tessdata"
    tessdata.mkdir(parents=True)
    for lang in ("rus", "eng"):
        (tessdata / f"{lang}.traineddata").write_bytes(b"x")
    return folder


def person(serve, env=None):
    client = serve(env)
    assert client.get(f"{V1}/session", headers=SAME).json()["agent"] == "person:ann"
    return client


def saved(home) -> dict:
    path = home / ".config" / "amemo" / "amemo.toml"
    return tomllib.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def test_defaults_show_what_acts_and_write_nothing(serve, kb, home):
    seen = person(serve).get(PATH)
    assert seen.status_code == 200, seen.text
    body = seen.json()
    assert body["docs"] == {"path": None, "exists": False, "locked": False}
    assert body["search"]["on"] is True and body["search"]["locked"] is False
    assert body["ocr"]["mode"] == "auto" and body["ocr"]["languages"] == ["rus", "eng"]
    assert body["ocr"]["installed"] == ["eng", "rus"] and body["ocr"]["locked"] is False
    assert body["config"] == str(home / ".config" / "amemo" / "amemo.toml")
    assert saved(home) == {}


def test_the_person_sets_the_folder_switches_search_off_and_on_and_chooses_recognition(serve, kb, home, tmp_path):
    papers = tmp_path / "papers"
    papers.mkdir()
    client = person(serve)
    done = client.put(PATH, json={"docs": str(papers), "semantic": False, "ocr": "none"})
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["docs"] == {"path": str(papers), "exists": True, "locked": False}
    assert body["search"]["on"] is False and body["search"]["semantic"] == "unavailable"
    assert embed.get_provider() is None                     # выключатель действует на поиск сразу
    assert body["ocr"]["mode"] == "none" and body["ocr"]["working"] == []
    assert saved(home) == {"docs": str(papers), "backend": "none", "ocr": "none"}
    again = client.put(PATH, json={"semantic": True, "ocr": "auto", "ocr_languages": ["eng"]}).json()
    assert again["search"]["on"] is True and again["ocr"]["mode"] == "auto" and again["ocr"]["languages"] == ["eng"]
    assert saved(home) == {"docs": str(papers), "ocr_languages": ["eng"]}
    assert settings.load({"HOME": str(home)}).docs == papers            # служба после перезапуска — та же папка
    cleared = client.put(PATH, json={"docs": None}).json()
    assert cleared["docs"]["path"] is None and "docs" not in saved(home)


@pytest.mark.parametrize("body,code", [
    ({"docs": "relative/folder"}, "not_a_folder"),
    ({"ocr": "cloud"}, "bad_request"),
    ({"ocr_languages": ["deu"]}, "bad_request"),
    ({"semantic": "off"}, "bad_request"),
    ({}, "bad_request"),
    ({"other": 1}, "bad_request"),
])
def test_a_wrong_value_writes_nothing(serve, kb, home, body, code):
    refused = person(serve).put(PATH, json=body)
    assert refused.status_code in (400, 409, 422) and refused.json()["code"] == code, refused.text
    assert saved(home) == {}


def test_the_environment_wins_and_says_so(serve, kb, home, tmp_path):
    papers = tmp_path / "papers"
    papers.mkdir()
    client = person(serve, {"AMEMO_DOCS": str(papers), "AMEMO_OCR": "none"})
    body = client.get(PATH).json()
    assert body["docs"] == {"path": str(papers), "exists": True, "locked": True} and body["ocr"]["locked"] is True
    for change in ({"docs": None}, {"ocr": "auto"}, {"ocr_languages": ["rus"]}):
        refused = client.put(PATH, json=change)
        assert refused.status_code == 409 and refused.json()["code"] == "env_override"
        assert refused.json()["variables"] == ["AMEMO_DOCS" if "docs" in change else "AMEMO_OCR"]
    assert saved(home) == {}


def test_settings_refusal_names_the_file_and_line_without_the_directory(serve, kb, home):
    client = person(serve)
    path = home / ".config" / "amemo" / "amemo.toml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("# settings\nnot a key = 1\n", encoding="utf-8")
    denied = client.put(PATH, json={"semantic": False})
    assert denied.status_code == 409 and denied.json()["code"] == "settings"
    assert denied.json()["settings_file"] == "amemo.toml" and denied.json()["settings_line"] == 2


def test_only_the_person_of_the_app_changes_them(serve, kb, home):
    client = person(serve)
    refused = client.put(PATH, json={"semantic": False}, headers={"X-Amemo-Agent": "model:claude"})
    assert refused.status_code == 403 and refused.json()["code"] == "person_required"
    assert saved(home) == {}


def test_a_missing_language_is_downloaded_before_it_is_written(kb, home, tmp_path):
    from amemo import doc_settings

    config = settings.load({"HOME": str(home)})
    (home / ".local" / "share" / "amemo" / "tessdata" / "eng.traineddata").unlink()
    got = []

    def download(lang, folder):
        got.append(lang)
        (folder / f"{lang}.traineddata").write_bytes(b"x")

    changed = doc_settings.apply(config, {"ocr_languages": ["eng", "rus"]}, download=download)
    assert got == ["eng"] and changed.ocr_languages == ("eng", "rus")
    assert (config.ocr_data / "eng.traineddata").is_file()           # из временной папки — на место (D6)

    def broken(lang, folder):
        raise OSError("no network")

    (config.ocr_data / "eng.traineddata").unlink()                   # снова недостаёт — и сеть не отвечает
    with pytest.raises(doc_settings.DocSettingsError) as failed:
        doc_settings.apply(changed, {"ocr_languages": ["eng"]}, download=broken)
    assert failed.value.code == "download_failed" and saved(home) == {"ocr_languages": ["eng", "rus"]}
    assert failed.value.extra["ocr_language"] == "eng"


def test_mcp_and_migrations_use_the_new_folder_at_once(serve, kb, home, tmp_path):
    """C10: /mcp (amemo_submit, amemo_mark_object, заметки Каталиста) и фоновые переносы читают папку документов
    из настроек службы сейчас, а не ту, что была при запуске."""
    papers = tmp_path / "papers"
    papers.mkdir()
    client = person(serve)
    assert client.put(PATH, json={"docs": str(papers)}).status_code == 200
    state = client.app.state
    assert state.mcp.runtime.settings.docs == papers
    assert state.migrations.docs == papers
    # переносы по-прежнему запускаются: у объекта есть свои потоки и замок (их потеряли в 041cb56f)
    assert state.migrations.threads == {} and state.migrations.stops == {}
    assert not state.migrations.cancel.is_set() and state.migrations.lock is not None


def test_the_upload_cleanup_follows_a_changed_folder(monkeypatch, tmp_path):
    """M16: почасовая уборка брошенных загрузок идёт в папку документов, какая она сейчас, а не при запуске."""
    import types
    from dataclasses import replace

    import anyio

    from amemo.service import app as service

    first = settings.load({"HOME": str(tmp_path), "AMEMO_DOCS": str(tmp_path / "old")})
    state = types.SimpleNamespace(settings=first, team=True, catalyst_registry=types.SimpleNamespace(chat_files=None))
    seen = []

    def sweep(config):
        seen.append(config.docs)
        state.settings = replace(first, docs=tmp_path / "new")

    monkeypatch.setattr(service, "SWEEP_EVERY", 0)
    monkeypatch.setattr(service, "_sweep", sweep)

    async def run():
        with anyio.move_on_after(0.5):
            await service._sweeper(types.SimpleNamespace(state=state))

    anyio.run(run)
    assert seen[:2] == [tmp_path / "old", tmp_path / "new"]


def test_the_search_row_is_right_again_once_the_model_files_are_back(monkeypatch, tmp_path):
    """D4: последний проход не нашёл файлов модели, а потом `amemo embed enable` (другой процесс) их вернул: при новом
    открытии настроек строка уже «Работает», а не «Не работает» до следующего прохода через 10 минут."""
    from amemo import doc_settings, embed, recipes, sources

    monkeypatch.setattr(recipes, "availability", lambda conn, provider: {"semantic": "used", "reason": None})
    monkeypatch.setattr(sources, "ocr_setup", lambda config: None)
    config = settings.load({"HOME": str(tmp_path)})
    model = embed.FastembedProvider(cache_dir=str(tmp_path / "models"))
    kept = {"state": "unavailable", "embedded": 0, "missing": 0}
    assert doc_settings.view(None, config, provider=model, kept=kept)["search"]["state"] == "unavailable"
    folder = tmp_path / "models" / "models--qdrant--paraphrase-multilingual-MiniLM-L12-v2-onnx-Q"
    folder.mkdir(parents=True)
    (folder / "model.onnx").write_bytes(b"x")
    assert doc_settings.view(None, config, provider=model, kept=kept)["search"]["state"] == "works"
    # E0: проход с файлами на месте, а модель не посчитала (файл повреждён) — не «Работает», а «модель не отвечает»
    failed = {**kept, "why": "failed"}
    assert doc_settings.view(None, config, provider=model, kept=failed)["search"]["state"] == "unavailable"


def _tessdata(home):
    return home / ".local" / "share" / "amemo" / "tessdata"


def test_turning_recognition_on_downloads_the_languages_at_once(serve, kb, home, monkeypatch):
    """C11, C15: по умолчанию языков нет; «Включено» скачивает заданные языки сразу, и сканы распознаются."""
    from amemo import doc_settings

    for lang in ("rus", "eng"):
        (_tessdata(home) / f"{lang}.traineddata").unlink()
    got = []

    def download(lang, folder):
        got.append(lang)
        (folder / f"{lang}.traineddata").write_bytes(b"x")

    monkeypatch.setattr(doc_settings, "_download", download)
    client = person(serve)
    before = client.get(PATH).json()["ocr"]
    assert before["installed"] == [] and before["working"] == []
    body = client.put(PATH, json={"ocr": "tesseract"}).json()
    assert got == ["rus", "eng"] and body["ocr"]["working"] == ["rus", "eng"]
    assert saved(home) == {"ocr": "tesseract"}


def test_recognition_switched_off_during_its_download_stays_off(serve, kb, home, monkeypatch):
    """Языки качаются долго; выключатель, нажатый за это время ещё раз, — последнее слово человека."""
    from amemo import doc_settings

    (_tessdata(home) / "rus.traineddata").unlink()
    client = person(serve)

    def download(lang, folder):
        off = client.put(PATH, json={"ocr": "none"})
        assert off.status_code == 200, off.text
        (folder / f"{lang}.traineddata").write_bytes(b"x")

    monkeypatch.setattr(doc_settings, "_download", download)
    late = client.put(PATH, json={"ocr": "tesseract"})
    assert late.status_code == 200 and late.json()["ocr"]["mode"] == "none"
    assert late.json()["ocr"]["installed"] == ["eng", "rus"] and saved(home) == {"ocr": "none"}
    assert client.put(PATH, json={"ocr": "tesseract"}).json()["ocr"]["mode"] == "tesseract"


def test_a_language_installed_from_the_command_line_is_kept(serve, kb, home, monkeypatch):
    """C12, C18: язык, поставленный `amemo ocr install deu`, — среди выбора; его можно оставить и снять, а не
    теряется при любой галочке."""
    from amemo import doc_settings

    (_tessdata(home) / "deu.traineddata").write_bytes(b"x")
    config = home / ".config" / "amemo"
    config.mkdir(parents=True)
    (config / "amemo.toml").write_text('ocr = "tesseract"\nocr_languages = ["rus", "eng", "deu"]\n', encoding="utf-8")
    monkeypatch.setattr(doc_settings, "_download", lambda lang, folder: pytest.fail("nothing to download"))
    client = person(serve)
    seen = client.get(PATH).json()["ocr"]
    assert "deu" in seen["choices"] and seen["languages"] == ["rus", "eng", "deu"] and "deu" in seen["working"]
    done = client.put(PATH, json={"ocr_languages": ["rus", "deu"]})
    assert done.status_code == 200, done.text
    assert saved(home)["ocr_languages"] == ["rus", "deu"]


def test_english_from_the_system_tesseract_keeps_working_when_russian_is_added(serve, kb, home, tmp_path,
                                                                              monkeypatch):
    """C14, C15: у системного tesseract только eng, ocr_data пуст. Распознавание берёт данные из одной папки
    (sources.ocr_setup), поэтому добавленный rus скачивается в ocr_data вместе с eng — иначе английские сканы
    перестали бы читаться, а галочка «Английский» осталась бы."""
    from amemo import doc_settings, sources

    system = tmp_path / "system"
    system.mkdir()
    for name in ("eng", "osd"):
        (system / f"{name}.traineddata").write_bytes(b"x")
    monkeypatch.setattr(sources, "system_tessdata", lambda: system)
    for lang in ("rus", "eng"):
        (_tessdata(home) / f"{lang}.traineddata").unlink()
    config = home / ".config" / "amemo"
    config.mkdir(parents=True)
    (config / "amemo.toml").write_text('ocr_languages = ["eng"]\n', encoding="utf-8")
    got = []

    def download(lang, folder):
        got.append(lang)
        (folder / f"{lang}.traineddata").write_bytes(b"x")

    monkeypatch.setattr(doc_settings, "_download", download)
    client = person(serve)
    before = client.get(PATH).json()["ocr"]
    assert before["working"] == ["eng"] and "eng" in before["installed"]
    body = client.put(PATH, json={"ocr_languages": ["eng", "rus"]}).json()["ocr"]
    assert sorted(got) == ["eng", "rus"]
    assert body["working"] == ["eng", "rus"] and set(body["installed"]) >= {"eng", "rus"}


def test_a_failed_second_download_leaves_the_language_folder_as_it_was(home, tmp_path, monkeypatch):
    """D6: у системного tesseract только eng, ocr_data пуст. rus скачался, а eng — нет: в ocr_data ничего не
    появляется, и английские сканы по-прежнему распознаются из системной папки."""
    from amemo import doc_settings, sources

    system = tmp_path / "system"
    system.mkdir()
    (system / "eng.traineddata").write_bytes(b"x")
    monkeypatch.setattr(sources, "system_tessdata", lambda: system)
    for lang in ("rus", "eng"):
        (_tessdata(home) / f"{lang}.traineddata").unlink()
    config = settings.load({"HOME": str(home)})

    def download(lang, folder):
        if lang == "eng":
            raise OSError("the connection dropped")
        (folder / f"{lang}.traineddata").write_bytes(b"x")

    with pytest.raises(doc_settings.DocSettingsError) as failed:
        doc_settings.fetch(config, {"ocr": "tesseract"}, download=download)
    assert failed.value.code == "download_failed"
    assert list(_tessdata(home).iterdir()) == []
    assert sources.ocr_setup(config).languages == "eng"
    got = doc_settings.fetch(config, {"ocr": "tesseract"},
                             download=lambda lang, folder: (folder / f"{lang}.traineddata").write_bytes(b"x"))
    assert got == ["rus", "eng"] and sorted(p.name for p in _tessdata(home).iterdir()) == [
        "eng.traineddata", "rus.traineddata"]


def test_tesseract_service_files_are_not_offered_as_languages(kb, home, tmp_path, monkeypatch):
    """M13, M20: osd (ориентация страницы), equ и snum лежат рядом с языками, но языками не являются."""
    from amemo import doc_settings, sources

    system = tmp_path / "system"
    system.mkdir()
    for name in ("eng", "fra", "osd", "equ", "snum"):
        (system / f"{name}.traineddata").write_bytes(b"x")
    monkeypatch.setattr(sources, "system_tessdata", lambda: system)
    config = settings.load({"HOME": str(home)})
    assert doc_settings._choices(config) == ["rus", "eng", "fra"]
    with pytest.raises(doc_settings.DocSettingsError):
        doc_settings.missing(config, {"ocr_languages": ["eng", "osd"]})


def test_nothing_is_downloaded_when_the_system_tesseract_has_every_language(kb, home, tmp_path, monkeypatch):
    """C14: всё нужное есть у системного tesseract, а ocr_data пуст — распознавание идёт оттуда, качать нечего."""
    from amemo import doc_settings, sources

    system = tmp_path / "system"
    system.mkdir()
    for name in ("eng", "rus"):
        (system / f"{name}.traineddata").write_bytes(b"x")
    monkeypatch.setattr(sources, "system_tessdata", lambda: system)
    for lang in ("rus", "eng"):
        (_tessdata(home) / f"{lang}.traineddata").unlink()
    config = settings.load({"HOME": str(home)})
    assert doc_settings.missing(config, {"ocr": "tesseract"}) == []
    assert doc_settings.missing(config, {"ocr_languages": ["rus"]}) == []


@pytest.mark.parametrize("backend,found,kept,package,expected", [
    ("none", {"semantic": "unavailable", "reason": "backend_disabled"}, None, True, ("off", None)),
    (None, {"semantic": "used", "reason": None}, {"state": "on", "missing": 0}, True, ("works", None)),
    # M15: в базе активная модель, а файлов модели на устройстве нет
    (None, {"semantic": "used", "reason": None}, {"state": "unavailable", "missing": 0}, True,
     ("unavailable", "no_model")),
    (None, {"semantic": "unavailable", "reason": "no_active_model"}, {"state": "enabling", "missing": 12}, True,
     ("loading", None)),
    (None, {"semantic": "unavailable", "reason": "no_active_model"}, {"state": "unavailable", "missing": 0}, True,
     ("unavailable", "no_model")),
    # E0: файлы модели на месте, а модель не считает — «модель не отвечает»
    (None, {"semantic": "used", "reason": None}, {"state": "unavailable", "missing": 0, "why": "failed"}, True,
     ("unavailable", "failed")),
    (None, {"semantic": "unavailable", "reason": "no_active_model"}, {"state": "unavailable", "missing": 0}, False,
     ("unavailable", "no_package")),
    (None, {"semantic": "unavailable", "reason": "provider_mismatch"}, {"state": "foreign", "missing": 0}, True,
     ("unavailable", "other_model")),
])
def test_the_search_row_says_what_is_really_going_on(monkeypatch, tmp_path, backend, found, kept, package, expected):
    """C13, C16: «включается» — только пока модель считает вектора; без пакета или файлов модели — «не работает» и
    почему, а не «включается» навсегда."""
    import importlib.util
    from dataclasses import replace

    from amemo import doc_settings

    real = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, "find_spec",
                        lambda name, *a: (object() if package else None) if name == "fastembed" else real(name, *a))
    config = replace(settings.load({"HOME": str(tmp_path)}), backend=backend)
    got = doc_settings.search_state(config, found, kept)
    assert (got["state"], got["why"]) == expected
    if expected[0] == "loading":
        assert got["missing"] == 12


def test_switching_search_on_wakes_the_vector_loop(serve, kb, home):
    """M8: включённый поиск не ждёт KEEP_IDLE (10 минут) до досчёта векторов записей, сделанных без него."""
    import threading

    client = person(serve)
    client.put(PATH, json={"semantic": False})
    client.app.state.embed_wake = threading.Event()        # тот же set(), что у anyio.Event цикла службы
    client.put(PATH, json={"semantic": True})
    assert client.app.state.embed_wake.is_set()


@pytest.mark.parametrize("text", [
    '"docs" = "/a"\n',                                    # ключ в кавычках
    'ocr_languages = [\n  "rus", # [main]\n]\n',            # «[» в комментарии списка
])
def test_a_hand_written_file_that_cannot_be_edited_is_refused_with_the_lines_to_write(tmp_path, text):
    """M7: правка, после которой файл не читается, — SettingsError со строками для ручной записи, а не ошибка разбора."""
    path = tmp_path / "amemo.toml"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(settings.SettingsError, match="write them by hand"):
        settings.write_config(path, {"docs": "/b", "ocr_languages": ["eng"]})
    assert path.read_text(encoding="utf-8") == text


def test_an_unwritable_file_is_refused_with_its_name(tmp_path):
    """M7: папка только для чтения — SettingsError с именем файла, а не внутренняя ошибка службы."""
    import os

    folder = tmp_path / "ro"
    folder.mkdir()
    os.chmod(folder, 0o500)
    try:
        if os.access(folder, os.W_OK):
            pytest.skip("the test runs with rights that ignore the folder mode")
        with pytest.raises(settings.SettingsError, match="cannot be written"):
            settings.write_config(folder / "amemo.toml", {"docs": "/b"})
    finally:
        os.chmod(folder, 0o700)


def test_download_fetches_the_model_and_turns_search_on(serve, kb, home, monkeypatch):
    """G25b: «Скачать» качает модель в фоне только по нажатию человека, показывает, сколько скачано, затем модель
    регистрируется, считает вектора и становится активной — без терминала."""
    import time

    from amemo import model_download
    from conftest import FakeProvider

    asked = []

    class Fetched(FakeProvider):
        def __init__(self, *, cache_dir=None, allow_download=False):
            super().__init__()
            asked.append(allow_download)

    model_download._reset_for_tests()
    monkeypatch.setattr(embed, "FastembedProvider", Fetched)
    client = person(serve)
    before = client.get(PATH).json()["search"]["download"]
    assert before["state"] == "idle" and before["total"] == model_download.TOTAL and asked == []
    refused = client.post(f"{PATH}/model", headers={"X-Amemo-Agent": "model:claude"})
    assert refused.status_code == 403 and asked == []
    started = client.post(f"{PATH}/model")
    assert started.status_code == 202, started.text
    assert started.json()["search"]["download"]["state"] in ("downloading", "preparing", "done")
    for _ in range(100):
        state = client.get(PATH).json()["search"]["download"]["state"]
        if state in ("done", "failed"):
            break
        time.sleep(0.1)
    assert state == "done" and asked == [True]
    active = kb.execute("SELECT name FROM embedding_model WHERE active").fetchone()
    assert active == ("fake-text",)
    model_download._reset_for_tests()
