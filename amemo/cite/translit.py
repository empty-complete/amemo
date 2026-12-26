"""Транслитерация кириллицы латиницей для меток ссылок и для «Латиницей» (литература, 8.3 и 8.5).

Таблица — BGN/PCGN 1947 для русского, упрощённая: без апострофов и диакритики, «е» и «ё» всегда «e», «ъ» и «ь»
опускаются. Украинские и белорусские буквы — по той же логике (і → i, ї → yi, є → ye, ґ → g, ў → w).
ascii — ещё и без остальной диакритики латиницы («Müller» → «Muller»): только для меток.
"""
from __future__ import annotations

import unicodedata

TABLE = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh", "з": "z", "и": "i",
    "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t",
    "у": "u", "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "y", "ь": "",
    "э": "e", "ю": "yu", "я": "ya",
    "і": "i", "ї": "yi", "є": "ye", "ґ": "g", "ў": "w",
}
NAME = "BGN/PCGN 1947, simplified"


def _letter(ch: str, after_upper: bool) -> str:
    low = ch.lower()
    out = TABLE.get(low)
    if out is None:
        return ch
    if ch != low and out:
        return out.upper() if after_upper else out[0].upper() + out[1:]
    return out


def latin(text: str) -> str:
    """Кириллица латиницей, остальное как было. «Щукин» → «Shchukin», «ЩУКИН» → «SHCHUKIN»."""
    out = []
    for i, ch in enumerate(text):
        nxt = text[i + 1] if i + 1 < len(text) else ""
        prev = text[i - 1] if i else ""
        # слово заглавными: следующая или прежняя буква тоже заглавная
        upper_word = ch.isupper() and ((nxt.isalpha() and nxt.isupper()) or (prev.isalpha() and prev.isupper()))
        out.append(_letter(ch, upper_word))
    return "".join(out)


def has_cyrillic(text: str) -> bool:
    return any("CYRILLIC" in unicodedata.name(ch, "") for ch in text)


def ascii(text: str) -> str:
    """Только ASCII: кириллица по таблице, диакритика снята, прочее выброшено."""
    flat = unicodedata.normalize("NFKD", latin(text))
    flat = flat.replace("ß", "ss").replace("ø", "o").replace("Ø", "O").replace("ł", "l").replace("Ł", "L")
    return "".join(ch for ch in flat if ord(ch) < 128)


# --- «Латиницей» (литература, 8.5) ---

NAME_PARTS = ("family", "given", "literal", "suffix", "dropping-particle", "non-dropping-particle")
PEOPLE = ("author", "editor", "translator", "container-author", "collection-editor", "director", "interviewer",
          "recipient", "reviewed-author", "composer", "illustrator")
TEXTS = ("title", "title-short", "container-title", "container-title-short", "collection-title", "publisher",
         "publisher-place", "event-title", "event-place", "genre", "medium", "number", "authority", "archive",
         "archive-place", "edition", "section", "jurisdiction", "note")
IN_LANGUAGE = {"ru": "In Russ.", "uk": "In Ukr.", "be": "In Belarus.", "bg": "In Bulg.", "sr": "In Serb.",
               "mk": "In Maced.", "kk": "In Kazakh.", "ky": "In Kyrg.", "tg": "In Tajik.", "mn": "In Mongol."}


def cyrillic_card(bib: dict) -> bool:
    """В карточке есть кириллица в именах или названиях: ей нужна галочка «Латиницей»."""
    for key in TEXTS:
        if isinstance(bib.get(key), str) and has_cyrillic(bib[key]):
            return True
    return any(isinstance(p, dict) and any(isinstance(p.get(n), str) and has_cyrillic(p[n]) for n in NAME_PARTS)
               for key in PEOPLE for p in (bib.get(key) or []))


def romanize(bib: dict, bib_en: dict | None = None) -> tuple[dict, bool, str | None]:
    """Карточка латиницей: поля bib_en, где они есть, остальная кириллица — по таблице NAME. Ответ: (карточка,
    была ли машинная транслитерация, пометка языка «In Russ.» или None). Карточка на латинице не меняется."""
    if not cyrillic_card(bib):
        return bib, False, None
    en = bib_en if isinstance(bib_en, dict) else {}
    out = dict(bib)
    language = str(bib.get("language") or "ru").split("-")[0].lower()
    out["language"] = language          # латинское название не должно получить заглавные буквы английского
    machine = False

    def text(value: str) -> str:
        nonlocal machine
        if has_cyrillic(value):
            machine = True
            return latin(value)
        return value

    for key in TEXTS:
        if isinstance(en.get(key), str) and en[key].strip():
            out[key] = en[key]
        elif isinstance(bib.get(key), str):
            out[key] = text(bib[key])
    for key in PEOPLE:
        if isinstance(en.get(key), list) and en[key]:
            out[key] = en[key]
        elif isinstance(bib.get(key), list):
            out[key] = [{n: (text(v) if n in NAME_PARTS and isinstance(v, str) else v) for n, v in p.items()}
                        if isinstance(p, dict) else p for p in bib[key]]
    return out, machine, IN_LANGUAGE.get(language, f"In {language}." if language not in ("en", "") else None)
