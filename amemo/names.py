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


def unlike(a: str, b: str) -> bool:
    """Два приведённых имени с общим словом, которые не могут быть именами одного человека («Иванов Пётр» и «Иванов
    Сергей»). Одно имя целиком внутри другого («Пётр Сергеевич») ему не мешает; длинная подпись — не имя."""
    wa, wb = a.split(), b.split()
    if len(wa) > NAME_WORDS or len(wb) > NAME_WORDS or not any(len(w) >= 2 for w in set(wa) & set(wb)):
        return False
    return not (set(wa) <= set(wb) or set(wb) <= set(wa) or same_person(a, b))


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
MARKS_MAX = 3           # знаков-диакритик подряд после буквы (Mn и Me; Mc — часть слога, не считается)
# пустые знаки с шириной: в fold они — пробел («Анна\u3164Петрова» = «Анна Петрова»), прочие невидимые выбрасываются
WIDE_BLANKS = frozenset([0x3164, 0xFFA0, 0x2800, 0x115F, 0x1160])
VS16, ZWJ = "\ufe0f", "\u200d"         # вид эмодзи и соединитель эмодзи: только в честных местах (plain)
SKIN = range(0x1F3FB, 0x1F400)          # тона кожи: между эмодзи и соединителем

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


def _so(ch: str) -> bool:
    return unicodedata.category(ch) == "So"


def _honest(text: str, i: int) -> bool:
    """Невидимый знак на честном месте эмодзи: один U+FE0F сразу после символа So или Sk («❤️»); U+200D — между
    двумя символами So, перед ним допустим один U+FE0F или тон кожи («👩‍💻», «👩🏽‍💻»)."""
    ch = text[i]
    if ch == VS16:
        return i > 0 and unicodedata.category(text[i - 1]) in ("So", "Sk") and text[i - 1] != VS16
    if ch == ZWJ:
        if i + 1 >= len(text) or not _so(text[i + 1]) or i == 0:
            return False
        before = text[i - 1]
        if before == VS16 or ord(before) in SKIN:
            return i >= 2 and _so(text[i - 2])
        return _so(before)
    return False


def plain(text: str, lines: bool = False) -> str:
    """Текст без невидимого: буквы, цифры, знаки препинания, символы и обычный пробел; знак-диакритика — только
    после буквы, и Mn и Me — не больше MARKS_MAX подряд (Mc — часть слога, не считается); U+FE0F и U+200D — только
    на честных местах эмодзи (_honest); перевод строки «\\n» — только при lines («О себе»). Иначе NotPlain.
    Отдаёт текст как есть: имя, которое уже записано, этой проверки не проходит (её проходит только новое)."""
    if not isinstance(text, str):
        raise NotPlain("a text is required", 0)
    marks, after_letter = 0, False
    for i, ch in enumerate(text):
        if lines and ch == "\n":
            marks, after_letter = 0, False
            continue
        if ch in (VS16, ZWJ) and _honest(text, i):
            marks, after_letter = 0, False
            continue
        if _hidden(ch):
            raise NotPlain(f"the character U+{ord(ch):04X} at {i} is not allowed here", i)
        category = unicodedata.category(ch)
        if category[0] == "M":
            if category != "Mc":
                marks += 1
            if not after_letter or marks > MARKS_MAX:
                raise NotPlain(f"the mark U+{ord(ch):04X} at {i} must follow a letter, at most {MARKS_MAX} "
                               f"in a row", i)
            continue
        marks, after_letter = 0, category[0] == "L"
    return text


def fold(text: str) -> str:
    """Вид имени для сравнения: пустые знаки с шириной — пробел, прочие невидимые выброшены, регистр (NFKD, casefold,
    снова NFKD: заглавная, что выходит из NFKD, — тоже строчная), без диакритики, похожие буквы латиницы, кириллицы
    и греческого — одна, всё, что не буква и не цифра, — пробел, пробелы схлопнуты."""
    text = "".join(" " if ord(ch) in WIDE_BLANKS else ch for ch in text if ord(ch) in WIDE_BLANKS
                   or not _hidden(ch) or ch.isspace())
    text = unicodedata.normalize("NFKD", unicodedata.normalize("NFKD", text).casefold())
    text = "".join(ch for ch in text if unicodedata.category(ch)[0] != "M").translate(_LOOKALIKE)
    return " ".join("".join(ch if unicodedata.category(ch)[0] in "LN" else " " for ch in text).split())
