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
