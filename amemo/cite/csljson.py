"""Файл CSL-JSON (литература 8.1, lit-26): «Zotero · .json» и «Pandoc, Obsidian · .json». Только он оставляет
стандарт стандартом. Карточка уже лежит в CSL-JSON: в файл идёт её bib с id по метке; путей в нём нет — поля для них
в CSL-JSON нет."""
from __future__ import annotations

import json

from . import citekeys


def write(cards: list[dict], *, paths: dict[str, list[str]] | None = None) -> str:
    """Файл .json: cards — [{id, bib, key}]; paths не пишутся (в CSL-JSON для них нет поля)."""
    taken: set[str] = set()
    items = []
    for card in cards:
        bib = dict(card.get("bib") or {})
        key = card.get("key") if citekeys.valid(card.get("key")) else None
        key = key if key and key not in taken else citekeys.make(bib, taken)
        taken.add(key)
        bib.setdefault("type", "document")
        items.append({"id": key, **{k: v for k, v in bib.items() if k != "id"}, "citation-key": key})
    return json.dumps(items, ensure_ascii=False, indent=2) + "\n"
