"""Названия записей для поиска дубликатов (спецификация 2026-12-15-amemo-duplicates-design, разд. «Что считается
дубликатом»; план 2026-12-15-amemo-duplicates, решение 2): приведение, ключи таблицы record_name и признаки 1–3.

Приведение (norm): NFKC, casefold, «ё» → «е», любой знак, который не буква и не цифра, — пробел, пробелы схлопнуты.
Названия записи — label на всех языках; другие названия — aliases.

Признаки пары тел одного вида (rule), от сильного к слабому:
- same_name — приведённые названия совпали;
- other_name — название одной совпало с другим названием другой (другие названия между собой не сравниваются);
- initials — только у вида naming person: общее слово от 2 знаков (фамилия), остальные слова совместимы по порядку
  (одна первая буква и одно из слов — инициал, или слова равны); пустой остаток совместим. Имена — до NAME_WORDS слов.
Признак 4 (смысл) здесь не считается: его предлагает Каталист (duplicates.propose).
"""
from __future__ import annotations

import unicodedata

NAME_WORDS = 4          # у имени не больше слов: длинная подпись — не имя, признак 3 к ней не применяется
RULES = ("same_name", "other_name", "initials")


def norm(text: str) -> str:
    """Название для сравнения: регистр, «ё», знаки препинания и пробелы не различаются."""
    text = unicodedata.normalize("NFKC", text).casefold().replace("ё", "е")
    # знаки-диакритики (категория M) — часть слова: деванагари, арабское письмо не распадаются на части (L2 рецензии)
    text = "".join(ch if unicodedata.category(ch)[0] in "LNM" else " " for ch in text)
    return " ".join(text.split())


def labels(payload: dict) -> list[str]:
    """Приведённые названия тела на всех языках, без пустых и повторов."""
    label = payload.get("label")
    values = label.values() if isinstance(label, dict) else []
    return [n for n in dict.fromkeys(norm(v) for v in values if isinstance(v, str)) if n]


def aliases(payload: dict) -> list[str]:
    """Приведённые другие названия тела, без пустых и повторов."""
    return [n for n in dict.fromkeys(norm(a) for a in payload.get("aliases") or [] if isinstance(a, str)) if n]


def keys(payload: dict) -> set[str]:
    """Ключи record_name: n:<название целиком> — у названий и других названий; w:<слово> — слова от 2 знаков у имён
    до NAME_WORDS слов: по ним находятся кандидаты признака 3."""
    out: set[str] = set()
    for name in labels(payload) + aliases(payload):
        out.add(f"n:{name}")
        words = name.split()
        if len(words) <= NAME_WORDS:
            out.update(f"w:{w}" for w in words if len(w) >= 2)
    return out


def _compatible(rest_a: list[str], rest_b: list[str]) -> bool:
    for x, y in zip(rest_a, rest_b):
        if x[0] != y[0] or (len(x) > 1 and len(y) > 1 and x != y):
            return False
    return True


def same_person(a: str, b: str) -> bool:
    """Признак 3 для двух приведённых имён: общее слово от 2 знаков (фамилия) и совместимые остальные слова."""
    wa, wb = a.split(), b.split()
    if not wa or not wb or len(wa) > NAME_WORDS or len(wb) > NAME_WORDS:
        return False
    for surname in sorted({w for w in wa if len(w) >= 2} & {w for w in wb if len(w) >= 2}):
        rest_a, rest_b = list(wa), list(wb)
        rest_a.remove(surname)
        rest_b.remove(surname)
        if _compatible(rest_a, rest_b):
            return True
    return False


def rule(a: dict, b: dict, naming: str) -> str | None:
    """Самый сильный признак пары тел одного вида: same_name, other_name, initials или None (не дубликат)."""
    if naming not in ("thing", "person"):
        return None
    la, lb = labels(a), labels(b)
    if set(la) & set(lb):
        return "same_name"
    if set(la) & set(aliases(b)) or set(lb) & set(aliases(a)):
        return "other_name"
    if naming == "person" and any(same_person(x, y) for x in la for y in lb):
        return "initials"
    return None


# --- имена людей и кристаллов («Люди», раздел «Имена»; «Доступ», часть 1) ---

# невидимые по умолчанию знаки, которые категории C и Z не ловят (Default_Ignorable_Code_Point), и U+2800
HIDDEN = frozenset([0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x3164, 0xFFA0, 0x180B, 0x180C, 0x180D, 0x180F, 0x2800,
                    *range(0xFE00, 0xFE10), *range(0xE0100, 0xE01F0)])
MARKS_MAX = 3           # знаков-диакритик подряд после буквы

# похожие буквы кириллицы и греческого (после casefold) — латинская; у буквы, чья строчная похожа на одно, а
# заглавная на другое (ν и Ν), — по заглавной. Таблица своя и короткая: подсказка, не защита
_LOOKALIKE = str.maketrans({
    "а": "a", "в": "b", "е": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c", "т": "t", "у": "y",
    "х": "x", "і": "i", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d", "ԛ": "q", "ԝ": "w",
    "α": "a", "β": "b", "ε": "e", "η": "h", "ι": "i", "κ": "k", "μ": "m", "ν": "n", "ο": "o", "ρ": "p", "τ": "t",
    "υ": "y", "χ": "x", "ζ": "z",
})


class NotPlain(ValueError):
    """Имя или текст со знаком, которого здесь быть не может; index — место знака."""

    def __init__(self, message: str, index: int):
        super().__init__(message)
        self.index = index


def _hidden(ch: str) -> bool:
    if ord(ch) in HIDDEN:
        return True
    category = unicodedata.category(ch)
    return category[0] in "CZ" and ch != " "


def plain(text: str, lines: bool = False) -> str:
    """Текст без невидимого: буквы, цифры, знаки препинания, символы и обычный пробел; знак-диакритика — только
    после буквы и не больше MARKS_MAX подряд; перевод строки «\\n» — только при lines («О себе»). Иначе NotPlain.
    Отдаёт текст как есть: имя, которое уже записано, этой проверки не проходит (её проходит только новое)."""
    if not isinstance(text, str):
        raise NotPlain("a text is required", 0)
    marks, after_letter = 0, False
    for i, ch in enumerate(text):
        if lines and ch == "\n":
            marks, after_letter = 0, False
            continue
        if _hidden(ch):
            raise NotPlain(f"the character U+{ord(ch):04X} at {i} is not allowed here", i)
        category = unicodedata.category(ch)
        if category[0] == "M":
            marks += 1
            if not after_letter or marks > MARKS_MAX:
                raise NotPlain(f"the mark U+{ord(ch):04X} at {i} must follow a letter, at most {MARKS_MAX} "
                               f"in a row", i)
            continue
        marks, after_letter = 0, category[0] == "L"
    return text


def fold(text: str) -> str:
    """Вид имени для сравнения: невидимые знаки выброшены, регистр, NFKD без диакритики, похожие буквы латиницы,
    кириллицы и греческого — одна, всё, что не буква и не цифра, — пробел, пробелы схлопнуты."""
    text = "".join(ch for ch in text if not _hidden(ch) or ch.isspace())
    text = unicodedata.normalize("NFKD", text.casefold())
    text = "".join(ch for ch in text if unicodedata.category(ch)[0] != "M").translate(_LOOKALIKE)
    return " ".join("".join(ch if unicodedata.category(ch)[0] in "LN" else " " for ch in text).split())
