"""Документы, поиск и распознавание сканов из настроек приложения (G25; спецификация приложения для Windows, шаги
мастера «Папка документов» и «Возможности»: «можно пропустить и задать потом в «Настройках»», «выключить можно
потом в «Настройках»»).

Три настройки amemo.toml (settings.write_config), те же, что пишут мастер и команды:
- docs — папка документов, откуда amemo цитирует файлы (источники с path);
- backend — смысловой поиск: none выключает его (embed.get_provider), не задано — включён;
- ocr и ocr_languages — распознавание сканов: auto (не задано — по найденным данным), tesseract или none, и языки.
Недостающий язык скачивается тем же способом, что `amemo ocr install` (только по действию человека).

Без действия ничего не пишется: view только читает. Переменная окружения сильнее файла (settings.load) —
настройку, заданную окружением, отсюда не поменять (locked, отказ env_override)."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import psycopg

from . import recipes, settings, sources

OCR_LANGS = ("rus", "eng")            # языки на выбор, как в мастере (web/src/setup/bridge.ts)
OCR_CHOICES = ("auto", "tesseract", "none")


class DocSettingsError(ValueError):
    """Настройку нельзя поменять: code — bad_request, env_override, not_a_folder, download_failed, settings."""

    def __init__(self, message: str, *, code: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


def _locked(config: settings.Settings, *names: str) -> bool:
    return any(n in config.fixed for n in names)


def _installed(folder: Path) -> list[str]:
    try:
        return sorted(p.name[:-len(".traineddata")] for p in Path(folder).iterdir()
                      if p.name.endswith(".traineddata") and p.is_file())
    except OSError:
        return []


def view(conn: psycopg.Connection, config: settings.Settings, provider=None) -> dict:
    """DocumentSettings: что сейчас действует и откуда, без записи."""
    docs = config.docs
    found = recipes.availability(conn, provider)
    setup = sources.ocr_setup(config)
    return {
        "docs": {"path": str(docs) if docs else None, "exists": bool(docs and Path(docs).is_dir()),
                 "locked": _locked(config, "docs")},
        "search": {"semantic": found["semantic"], "reason": found["reason"],
                   "on": (config.backend or "").strip().lower() != "none", "locked": _locked(config, "backend")},
        "ocr": {"mode": config.ocr, "languages": list(config.ocr_languages), "choices": list(OCR_LANGS),
                "installed": _installed(config.ocr_data), "working": list(setup.languages.split("+")) if setup else [],
                "locked": _locked(config, "ocr", "ocr_languages")},
        "config": str(config.config_file or settings.config_path()),
    }


def change(config: settings.Settings, body, *, download=None) -> settings.Settings:
    """Записать в amemo.toml то, что пришло в body ({docs?, semantic?, ocr?, ocr_languages?}); вернуть новые
    Settings (для app.state.settings: папка документов действует сразу). download(lang, folder) — скачать язык
    (по умолчанию — как `amemo ocr install`)."""
    if not isinstance(body, dict) or not body or set(body) - {"docs", "semantic", "ocr", "ocr_languages"}:
        raise DocSettingsError("send one or more of docs, semantic, ocr, ocr_languages", code="bad_request")
    values: dict = {}
    if "docs" in body:
        if _locked(config, "docs"):
            raise DocSettingsError("AMEMO_DOCS is set in the environment: it overrides the settings file",
                                   code="env_override", status=409)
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
        if _locked(config, "backend"):
            raise DocSettingsError("AMEMO_BACKEND is set in the environment: it overrides the settings file",
                                   code="env_override", status=409)
        values["backend"] = None if body["semantic"] else "none"
    if "ocr" in body or "ocr_languages" in body:
        if _locked(config, "ocr", "ocr_languages"):
            raise DocSettingsError("AMEMO_OCR or AMEMO_OCR_LANGUAGES is set in the environment: it overrides the "
                                   "settings file", code="env_override", status=409)
    if "ocr" in body:
        if body["ocr"] not in OCR_CHOICES:
            raise DocSettingsError(f"ocr: one of {', '.join(OCR_CHOICES)}", code="bad_request")
        values["ocr"] = None if body["ocr"] == "auto" else body["ocr"]
    if "ocr_languages" in body:
        langs = body["ocr_languages"]
        if (not isinstance(langs, list) or not langs or len(set(langs)) != len(langs)
                or any(lang not in OCR_LANGS for lang in langs)):
            raise DocSettingsError(f"ocr_languages: a non-empty list of {', '.join(OCR_LANGS)}", code="bad_request")
        have = set(_installed(config.ocr_data))
        for lang in langs:
            if lang not in have:
                try:
                    (download or _download)(lang, Path(config.ocr_data))
                except Exception as e:                       # сеть, ответ не тот, место на диске
                    raise DocSettingsError(f"language {lang} could not be downloaded: {e}", code="download_failed",
                                           status=502) from None
        values["ocr_languages"] = langs
    try:
        settings.write_config(config.config_file or settings.config_path(), values)
    except settings.SettingsError as e:
        raise DocSettingsError(str(e), code="settings", status=409) from None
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
