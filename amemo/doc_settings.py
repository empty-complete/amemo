"""Документы, поиск и распознавание сканов из настроек приложения (G25; спецификация приложения для Windows, шаг
мастера «Папка документов»: «можно пропустить и задать потом в «Настройках»»; о поиске и сканах мастер не спрашивает).

Три настройки amemo.toml (settings.write_config), те же, что пишут мастер и команды:
- docs — папка документов, откуда amemo цитирует файлы (источники с path);
- backend — смысловой поиск: none выключает его (embed.get_provider), не задано — включён;
- ocr и ocr_languages — распознавание сканов: auto (не задано — по найденным данным), tesseract или none, и языки.
Недостающий язык скачивается тем же способом, что `amemo ocr install` (только по действию человека).

Без действия ничего не пишется: view только читает. Переменная окружения сильнее файла (settings.load) —
настройку, заданную окружением, отсюда не поменять (locked, отказ env_override)."""
from __future__ import annotations

import os
import shutil
import tempfile
import threading
from dataclasses import replace
from pathlib import Path

import psycopg

from . import recipes, settings, sources

OCR_LANGS = ("rus", "eng")            # языки на выбор (решение 11.11.2026: русский и английский); сверх них — уже
                                      # заданные и поставленные (`amemo ocr install deu`): их не теряют (C12)
OCR_CHOICES = ("auto", "tesseract", "none")
# файлы данных tesseract, которые не языки: ориентация страницы, формулы, цифры (M13, M20)
OCR_NOT_LANGUAGES = frozenset({"osd", "equ", "snum"})
# изменения настроек службы — по одному: длинная загрузка языка идёт до него, а применяется изменение к настройкам,
# какие они сейчас, — так одно сохранение не затирает другое (M6)
LOCK = threading.Lock()


class DocSettingsError(ValueError):
    """Настройку нельзя поменять: code — bad_request, env_override, not_a_folder, download_failed, settings."""

    def __init__(self, message: str, *, code: str, status: int = 400, **extra):
        super().__init__(message)
        self.code = code
        self.status = status
        self.extra = extra


def _locked(config: settings.Settings, *names: str) -> bool:
    return any(n in config.fixed for n in names)


def _in_folder(folder: Path | None) -> list[str]:
    if folder is None:
        return []
    try:
        return sorted(name for p in Path(folder).iterdir()
                      if p.name.endswith(".traineddata") and p.is_file()
                      and (name := p.name[:-len(".traineddata")]) not in OCR_NOT_LANGUAGES)
    except OSError:
        return []


def _installed(config: settings.Settings) -> list[str]:
    """Языки, которые есть на этом устройстве: в ocr_data (amemo ocr install) и у системного tesseract."""
    return sorted(set(_in_folder(config.ocr_data)) | set(_in_folder(sources.system_tessdata())))


def _usable(config: settings.Settings, wanted) -> list[str]:
    """Языки папки, из которой распознавание возьмёт данные для wanted (sources.ocr_setup): ocr_data, если в ней есть
    хоть один из них, иначе папка системного tesseract. Папки не складываются — язык из другой папки не работает (C14)."""
    own = _in_folder(config.ocr_data)
    if set(own) & set(wanted):
        return own
    return _in_folder(sources.system_tessdata()) or own


def _choices(config: settings.Settings) -> list[str]:
    return list(dict.fromkeys([*OCR_LANGS, *config.ocr_languages, *_installed(config)]))


def search_state(config: settings.Settings, found: dict, kept: dict | None) -> dict:
    """Что на самом деле со смысловым поиском (C13, C16): off — выключен; works — работает; loading — модель считает
    вектора (missing — сколько осталось); unavailable — не может работать, why: no_package (нет пакета fastembed),
    no_model (нет файлов модели), other_model (в базе активна другая модель), failed (модель не считает). kept —
    последний проход фонового досчёта векторов службы (embed.keep) или None, если его ещё не было."""
    import importlib.util

    if (config.backend or "").strip().lower() == "none" or found["reason"] == "backend_disabled":
        return {"state": "off", "why": None, "missing": None}
    # в базе активная модель, а последний проход не нашёл её файлов (база перенесена, кэш модели удалён) — не работает
    if found["semantic"] == "used" and (kept or {}).get("state") != "unavailable":
        return {"state": "works", "why": None, "missing": None}
    if importlib.util.find_spec("fastembed") is None or found["reason"] == "fastembed_missing":
        return {"state": "unavailable", "why": "no_package", "missing": None}
    if found["reason"] == "provider_mismatch" or (kept or {}).get("state") == "foreign":
        return {"state": "unavailable", "why": "other_model", "missing": None}
    state = (kept or {}).get("state")
    if state == "unavailable":
        # проход нашёл файлы модели, но она не посчитала (файл повреждён) — «модель не отвечает», а не «нет файлов»
        why = "failed" if (kept or {}).get("why") == "failed" else "no_model"
        return {"state": "unavailable", "why": why, "missing": None}
    if state in (None, "enabling", "on", "busy", "off"):     # off — проход ещё до включения: следующий скоро
        return {"state": "loading", "why": None, "missing": (kept or {}).get("missing")}
    return {"state": "unavailable", "why": "failed", "missing": None}


def _model_files(provider) -> bool:
    from . import embed

    try:
        selected = embed.get_provider(provider)
    except embed.EmbeddingError:
        return False
    return selected is not None and selected.files_present() is not False


def _download_state() -> dict:
    """Загрузка модели кнопкой «Скачать» (model_download): state, bytes, total, error."""
    from . import model_download

    return model_download.status()


def view(conn: psycopg.Connection, config: settings.Settings, provider=None, kept: dict | None = None,
         store=None) -> dict:
    """DocumentSettings: что сейчас действует и откуда, без записи. С хранилищем — earlier_copies: в хранилище этой
    базы есть хотя бы одна копия файла (objects.earlier_copies, без чтения файлов) — для уведомления «amemo больше не
    копирует файлы.»."""
    docs = config.docs
    found = recipes.availability(conn, provider)
    setup = sources.ocr_setup(config)
    if (kept or {}).get("state") == "unavailable" and (kept or {}).get("why") != "failed" \
            and found["semantic"] == "used" and _model_files(provider):
        # файлы модели вернулись (amemo embed enable в другом процессе) после прохода, который их не нашёл:
        # строка верна сразу при новом открытии, а не через 10 минут до следующего прохода (D4). Проход, в котором
        # модель с файлами на месте не посчитала, так не снимается: файлы есть, а модель не работает (E0)
        kept = None
    return {
        "docs": {"path": str(docs) if docs else None, "exists": bool(docs and Path(docs).is_dir()),
                 "locked": _locked(config, "docs")},
        "search": {"semantic": found["semantic"], "reason": found["reason"],
                   "on": (config.backend or "").strip().lower() != "none", "locked": _locked(config, "backend"),
                   **search_state(config, found, kept), "download": _download_state()},
        "ocr": {"mode": config.ocr, "languages": list(config.ocr_languages), "choices": _choices(config),
                "installed": _usable(config, config.ocr_languages), "working": list(setup.languages.split("+")) if setup else [],
                "locked": _locked(config, "ocr", "ocr_languages")},
        "config": str(config.config_file or settings.config_path()),
        **({"earlier_copies": _earlier_copies(conn, store)} if store is not None else {}),
    }


def _earlier_copies(conn, store) -> bool:
    from . import objects
    return objects.earlier_copies(conn, store)


def _body(body) -> dict:
    if not isinstance(body, dict) or not body or set(body) - {"docs", "semantic", "ocr", "ocr_languages"}:
        raise DocSettingsError("send one or more of docs, semantic, ocr, ocr_languages", code="bad_request")
    return body


def _languages(config: settings.Settings, langs) -> list[str]:
    choices = _choices(config)
    if (not isinstance(langs, list) or not langs or len(set(langs)) != len(langs)
            or any(not isinstance(x, str) or not settings.OCR_LANGUAGE.fullmatch(x) or x not in choices
                   for x in langs)):
        raise DocSettingsError(f"ocr_languages: a non-empty list of {', '.join(choices)}", code="bad_request")
    return langs


def missing(config: settings.Settings, body) -> list[str]:
    """Языки, которые это изменение включает, а их на устройстве нет: выбранные галочкой и — когда распознавание
    включают — уже заданные (C11, C15: «Включено» без языков ничего бы не распознавало)."""
    body = _body(body)
    if _locked(config, "ocr", "ocr_languages") or body.get("ocr") == "none":
        return []
    if "ocr_languages" in body:
        wanted = _languages(config, body["ocr_languages"])
    elif body.get("ocr") == "tesseract":
        wanted = list(config.ocr_languages)
    else:
        return []
    # есть ли язык — по папке, которой распознавание будет пользоваться после изменения (C14, C15): всё нужное есть
    # у системного tesseract, а в ocr_data ничего из него нет — качать нечего; иначе распознавание пойдёт из ocr_data,
    # и туда нужно всё недостающее, в том числе то, что есть только у системного
    own = set(_in_folder(config.ocr_data))
    if not own & set(wanted) and set(wanted) <= set(_in_folder(sources.system_tessdata())):
        return []
    return [x for x in wanted if x not in own]


def fetch(config: settings.Settings, body, *, download=None) -> list[str]:
    """Скачать недостающие языки изменения (missing) до записи настроек — как `amemo ocr install`; скачанные."""
    wanted = missing(config, body)
    if not wanted:
        return []
    # все языки — сначала во временную папку рядом, в ocr_data — только когда скачались все (D6): распознавание
    # берёт данные из ocr_data, как только там есть хоть один нужный язык, и частичная загрузка выключила бы
    # язык, который до отказа работал у системного tesseract
    folder = Path(config.ocr_data)
    try:
        folder.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix=".amemo-download-", dir=folder))
    except OSError as e:
        raise DocSettingsError(f"the language folder {folder} cannot be written: {e}", code="download_failed",
                               status=502) from None
    try:
        for lang in wanted:
            try:
                (download or _download)(lang, staging)
            except Exception as e:                   # сеть, ответ не тот, место на диске, нет прав на папку
                raise DocSettingsError(f"language {lang} could not be downloaded: {e}", code="download_failed",
                                       status=502, ocr_language=lang) from None
        for lang in wanted:
            os.replace(staging / f"{lang}.traineddata", folder / f"{lang}.traineddata")
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return wanted


def apply(config: settings.Settings, body, *, download=None) -> settings.Settings:
    """fetch, затем change: так зовут служба и тесты. Служба зовёт change под LOCK с настройками, какие они сейчас."""
    fetch(config, body, download=download)
    return change(config, body)


def _check_env(config: settings.Settings, *keys: str) -> None:
    variables = [settings.ENV[k] for k in keys if k in config.fixed]
    if variables:
        raise DocSettingsError(f"environment overrides the settings file: {', '.join(variables)}",
                               code="env_override", status=409, variables=variables)


def change(config: settings.Settings, body) -> settings.Settings:
    """Записать в amemo.toml то, что пришло в body ({docs?, semantic?, ocr?, ocr_languages?}); вернуть новые
    Settings (для app.state.settings: папка документов действует сразу). Языки уже скачаны (fetch)."""
    body = _body(body)
    values: dict = {}
    if "docs" in body:
        _check_env(config, "docs")
        docs = body["docs"]
        if docs is not None:
            if not isinstance(docs, str) or not docs.strip() or "\x00" in docs:
                raise DocSettingsError("docs: the path of a folder or null", code="bad_request")
            folder = Path(docs.strip()).expanduser()
            if not folder.is_absolute() or not folder.is_dir():
                raise DocSettingsError(f"docs: no folder {folder}", code="not_a_folder", status=409)
            docs = str(folder)
        values["docs"] = docs
    if "semantic" in body:
        if not isinstance(body["semantic"], bool):
            raise DocSettingsError("semantic: true or false", code="bad_request")
        _check_env(config, "backend")
        values["backend"] = None if body["semantic"] else "none"
    if "ocr" in body or "ocr_languages" in body:
        _check_env(config, "ocr", "ocr_languages")
    if "ocr" in body:
        if body["ocr"] not in OCR_CHOICES:
            raise DocSettingsError(f"ocr: one of {', '.join(OCR_CHOICES)}", code="bad_request")
        values["ocr"] = None if body["ocr"] == "auto" else body["ocr"]
    if "ocr_languages" in body:
        values["ocr_languages"] = _languages(config, body["ocr_languages"])
    path = config.config_file or settings.config_path()
    try:
        settings.write_config(path, values)
    except (settings.SettingsError, OSError, UnicodeDecodeError) as e:
        line = {"settings_line": e.line} if isinstance(e, settings.SettingsError) and e.line else {}
        raise DocSettingsError(str(e), code="settings", status=409, settings_file=path.name, **line) from None
    if "docs" in values:
        config = replace(config, docs=Path(values["docs"]) if values["docs"] else None)
    if "backend" in values:
        config = replace(config, backend=values["backend"])
    if "ocr" in values:
        config = replace(config, ocr=values["ocr"] or settings.OCR_AUTO)
    if "ocr_languages" in values:
        config = replace(config, ocr_languages=tuple(values["ocr_languages"]))
    return config


def _download(lang: str, folder: Path) -> None:
    from .cli.commands import ocr

    ocr.download(lang, "fast", folder)
