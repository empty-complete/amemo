"""Как написана запись: понятна ли она одна, без беседы и документа, из которых взялась.

Чистые функции над телом записи — ни базы, ни файлов, ни модели: одни и те же условия нужны проверке пакета
(level1) и поиску неприбранных записей. Судят только записи программ, которые пришли через внешний вход
(check.submit outside): человек, обмен, импорт, личная копия и карточка документа сюда не попадают.

judge(тело) — список Finding: violation — отказ, который программа чинит в ту же минуту, info — замечание в ответе.
Предупреждений здесь нет: предупреждение ставит запись в очередь человеку, а чинить её должна программа.
before — тело до правки: судится только то, что правка меняет, — старую запись можно исправить в одном месте.

Величина (measured) — число с единицей, размер «число × число», число со знаком = ≥ ≤ < > ≈ или отметка со знаком
и двумя-тремя знаками после запятой; разные числа считаются по одному разу. Даты, годы, номера норм и пунктов,
марки (M10), простой счёт, код и адреса величинами не считаются. Правила намеренно считают меньше, а не больше:
отказ чистой записи дороже пропуска.
"""
from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Collection, Iterator, Mapping
from dataclasses import dataclass, field
from decimal import Decimal

from .. import lang, textform
from . import numbers

LABEL_MAX = 80           # знаков в названии: оно называет предмет, а не пересказывает запись
PARAGRAPH_MAX = 700      # знаков в абзаце текста
DENSE_MAX = 400          # знаков в абзаце, где уже тесно: предложений или величин в нём DENSE_COUNT или больше
DENSE_COUNT = 6
THING_VALUES = 3         # с этого числа величин запись вещи — уже не «что это», а её факты
QUOTED_VALUES = 3        # с этого числа величин хотя бы одна должна стоять в цитатах
CLAIM_VALUES = 8         # с этого числа величин утверждение — таблица или несколько записей
PLACE_MAX = 80           # знаков в месте источника: место называют, а не описывают
MISSING_SHOWN = 6        # столько чисел без цитаты называет замечание
STEM = 5                 # букв в начале слова, по которым сравнивают цитату и запись; слова короче не в счёт
QUOTE_WORDS = 3          # в цитате или записи меньше разных слов — сравнивать нечего

SKILL = "skill://amemo-remember/SKILL.md"
DOCUMENTS = frozenset({"document", "edition"})
ABOUT_KINDS = frozenset({"fact", "parameter", "requirement"})
PLACES = frozenset({"clause", "table", "figure", "formula"})     # места, у которых есть номер или имя
CODES = frozenset({"text_place", "label_long", "text_wall", "facts_packed", "quote_beside", "numbers_unquoted",
                   "link_sort", "code_value", "label_facts", "facts_many", "numbers_partly", "place_is_text",
                   "about_missing"})


@dataclass(frozen=True)
class Finding:
    code: str
    severity: str                  # violation или info
    path: str                      # путь поля тела; у связи — пусто
    message: str
    details: dict = field(default_factory=dict)


# --- величины ---

_NUMBER = r"(?:\d{1,3}(?: \d{3}){1,4}|\d+)(?:[.,]\d+)?"
_END = r"(?![.,]?\d)"                                # число кончилось: не часть 20.13330.2016
_WORDS = ("мкм|нм|мм|см|дм|км|µm|um|nm|mm|cm|dm|km|ft|га|ha|мл|ml|мкг|мг|кг|mg|kg|lb|"
          "кН|МН|kN|MN|кПа|МПа|ГПа|Па|kPa|MPa|GPa|Pa|бар|bar|атм|atm|"
          "кДж|МДж|ГДж|Дж|kJ|MJ|GJ|кВт|МВт|ГВт|Вт|kWh|MWh|kW|MW|GW|кВ|мВ|kV|mV|мА|mA|Ом|Ohm|Ω|"
          "кГц|МГц|ГГц|Гц|kHz|MHz|GHz|Hz|дБА|дБ|dBA|dB|лк|лм|кд|lx|lm|cd|"
          "мин|сек|мс|min|sec|ms|°[CСFК]?|℃|Cel|"
          "КБ|МБ|ГБ|ТБ|KB|MB|GB|TB|KiB|MiB|GiB|TiB|руб(?:л[а-я]+)?|₽|€|EUR|USD|RUB|%|‰")
_LETTERS = "[млгтчmlgth]"                            # единица из одной строчной буквы
_CAPITALS = "[НВАКNVWAKJs]"                          # только через пробел: «2А» и «3K» — обозначения
_SCALE = r"(?: ?(?:тыс|млн|млрд|thousand|million|billion)\.?)?"
_UNIT = rf"(?:{_SCALE} ?(?:{_WORDS}|{_LETTERS})[23²³]?| {_CAPITALS})(?!\w)"

_NUM = re.compile(_NUMBER)
_SIZE = re.compile(rf"(?<![\w.,])(?!0x){_NUMBER}(?: ?(?:{_WORDS}|{_LETTERS}))?"
                   rf"(?: ?[×xх] ?{_NUMBER}(?: ?(?:{_WORDS}|{_LETTERS})(?!\w))?)+{_END}")
_MEASURED = re.compile(rf"(?<![\w.,])({_NUMBER}){_END}{_UNIT}")
_SIGNED = re.compile(rf"(?:(?<![=\-<>!:])(?:[<>]=?|=)|[≥≤≈]) ?[+\-−–±]?({_NUMBER}){_END}")
_LEVEL = re.compile(r"(?<![\w.,)])[+\-−–±](\d+[.,]\d{2,3})(?!\d|[.,]\d)")
# код записи, который на деле величина: число со знаком, число с десятичной запятой, число с единицей
_CODE_VALUE = re.compile(rf"[+\-−–±] ?\d{{1,6}}(?:[.,]\d+)?|\d+,\d+|"
                         rf"{_NUMBER}(?:{_SCALE} ?(?:{_WORDS})| {_LETTERS})[23²³]?(?:[/·*]\S+)?")

_SPACES = str.maketrans({"\u00a0": " ", "\u2009": " ", "\u202f": " ", "Ø": " "})
_POWER = re.compile(r"(?<=[мm])[23](?!\d)")            # степень единицы (м2) — не число текста
_CODE = re.compile(r"```.*?(?:```|\Z)|~~~.*?(?:~~~|\Z)|`[^`\n]*`", re.S)
_ADDRESS = re.compile(r"(?:https?://|www\.)\S+")
_QUOTE_MARK = re.compile(r"^[ \t]*(?:> ?)+", re.M)     # знак цитаты Markdown — не «больше»
_YEAR = re.compile(r"(?<!\d)(?:1[89]|20)\d\d(?: ?[-–—] ?\d{2,4})? ?гг?(?!\w)\.?")      # 2019 г. — не граммы
# номер места в документе: «п. 5 ч. 2 ст. 10», «№ 7», «Art. 5 sec. 2» — не 5 часов; «в т.ч. 5 кг» — не место
_PLACE = re.compile(r"(?<![\w.])(?<!т\. )(?:(?:пп?|ст)\.?|(?:подп|абз|гл|разд|стр|табл|рис|прил|[чтл])\.|[№§]+|"
                    r"(?:art|cl|ch|sec|figs?|tab|pp?|no|vol)\.) ?\d[\d.]*(?:[-−–—]\d[\d.]*)?", re.I)
_TEX = tuple((re.compile(pattern), plain) for pattern, plain in (
    (r"\\(?:text|mathrm|mathbf|operatorname)\{([^{}]*)\}", r"\1"),
    (r"\\(?:geqslant|geq|ge)(?![A-Za-z])", "≥"),
    (r"\\(?:leqslant|leq|le)(?![A-Za-z])", "≤"),
    (r"\\approx(?![A-Za-z])", "≈"),
    (r"\\times(?![A-Za-z])", "×"),
    (r"\\cdot(?![A-Za-z])", "·"),
    (r"\\pm(?![A-Za-z])", "±"),
    (r"\^\{?\\circ\}?", "°"),
    (r"(?<=[^\W\d_])\^\{?([23])\}?", r"\1"),
    (r"\{,\}", ","),
    (r"\\[,;:! ]", " "),
    (r"\\%", "%"),
    (r"\$|\*\*", ""),
))


def _plain(text: str) -> str:
    """Текст без кода, адресов, знаков цитат, годов и номеров мест; простая запись LaTeX — обычными знаками."""
    text = unicodedata.normalize("NFC", textform.link_words(text)).translate(_SPACES)
    text = _QUOTE_MARK.sub("", _ADDRESS.sub(" ", _CODE.sub(" ", text)))
    for pattern, plain in _TEX:
        text = pattern.sub(plain, text)
    return _PLACE.sub(" ", _YEAR.sub(" ", text))


def measured(text: str) -> dict[tuple[Decimal, ...], str]:
    """Величины текста: числа величины (у размера их два или три) → как она написана. Знак числа не важен."""
    found: dict[tuple[Decimal, ...], str] = {}

    def keep(written: str, parts: list[str]) -> None:
        key = tuple(Decimal(p.replace(" ", "").replace(",", ".")) for p in parts)
        found.setdefault(key, written.strip())

    def size(m: re.Match) -> str:
        keep(m.group(), _NUM.findall(m.group()))
        return " ; "

    text = _SIZE.sub(size, _plain(text))
    for pattern in (_MEASURED, _SIGNED, _LEVEL):
        for m in pattern.finditer(text):
            keep(m.group(), [m.group(1)])
    return found


def _numbers(text: str) -> set[Decimal]:
    """Числа текста во всех прочтениях, без знака. copy_abs: в хэше бывает «3e7654321», и abs() на нём падает."""
    return {n.copy_abs() for n in numbers.text_numbers(_POWER.sub("", text))}


# --- части тела ---

_BLOCK = re.compile(r"```.*?(?:```|\Z)|~~~.*?(?:~~~|\Z)|\$\$.*?\$\$", re.S)
_HEADING = re.compile(r"#{1,6}\s")
_APART = re.compile(r"(?:[-*+•—]|\d{1,3}[.)])\s|[>|]")
_INLINE = re.compile(r"\$[^$\n]+\$|(?:https?://|www\.)\S+")
_SENTENCE = re.compile(r"(?<=[0-9A-Za-zА-Яа-яЁё»)]{3})[.!?…]+(?= +[«\"(]?[A-ZА-ЯЁ])")
_TABLE = re.compile(r"^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*\|", re.M)
_RU_MONTHS = "янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек"
_EN_MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec"
_DATE = re.compile(rf"(?<![\d.])\d{{1,2}}[./]\d{{1,2}}[./]\d{{4}}(?!\d|\.\d)|(?<!\d)\d{{4}}-\d{{2}}-\d{{2}}(?!\d)|"
                   rf"(?<!\d)\d{{1,2}} (?:{_RU_MONTHS})[а-я]* \d{{4}}|"
                   rf"(?<!\d)\d{{1,2}} (?:{_EN_MONTHS})[a-z]*\.? \d{{4}}|"
                   rf"\b(?:{_EN_MONTHS})[a-z]*\.? \d{{1,2}}, \d{{4}}", re.I)
_WORD = re.compile(rf"[^\W\d_]{{{STEM},}}")


def sort_of(kind: str | None, family: str | None) -> str:
    """Сорт записи: document — документ и его издание, thing — вещь (вид семьи object), claim — утверждение."""
    if kind in DOCUMENTS:
        return "document"
    return "thing" if family == "object" else "claim"


def paragraphs(text: str) -> list[str]:
    """Абзацы текста Markdown без кода, формул, цитат, списков, таблиц и заголовков."""
    out: list[str] = []
    lines: list[str] = []
    apart = False                                    # внутри списка, таблицы или цитаты — до пустой строки

    def close() -> None:
        if lines:
            out.append(" ".join(lines))
            lines.clear()

    for line in _BLOCK.sub("\n\n", text).splitlines():
        line = line.strip()
        if not line or _HEADING.match(line):
            close()
            apart = False
        elif _APART.match(line):
            close()
            apart = True
        elif not apart:
            lines.append(line)
    close()
    return out


def _wall(paragraph: str) -> tuple[int, int, int] | None:
    """(знаков, предложений, величин) абзаца, который пора делить; иначе None."""
    said = textform.link_words(paragraph)
    length, sentences, values = len(_INLINE.sub("", said)), len(_SENTENCE.findall(said)) + 1, len(measured(said))
    dense = length > DENSE_MAX and max(sentences, values) >= DENSE_COUNT
    return (length, sentences, values) if dense or length > PARAGRAPH_MAX else None


def walls(text: str, kept: Collection[str] = ()) -> list[tuple[int, int, int]]:
    """Абзацы текста, которые пора делить (_wall); kept — абзацы прежнего текста, их не судят."""
    return [wall for p in paragraphs(unicodedata.normalize("NFC", text))              # как в прежнем теле
            if p not in kept and (wall := _wall(p))]


def _strings(value) -> Iterator[str]:
    """Все строки вложенного значения."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)


def _slots(payload: dict, *names: str) -> list[tuple[str, str]]:
    """Непустые тексты полей LangString: (путь, текст)."""
    return [(f"{name}.{slot}", text) for name in names for slot, text in lang.texts(payload.get(name))]


def _values(payload: dict, *names: str) -> dict[tuple[Decimal, ...], str]:
    found: dict[tuple[Decimal, ...], str] = {}
    for _, text in _slots(payload, *names):
        for key, written in measured(text).items():
            found.setdefault(key, written)
    return found


def _list(payload: dict, name: str) -> list:
    value = payload.get(name)
    return value if isinstance(value, list) else []


def _sources(payload: dict) -> list[tuple[int, dict]]:
    return [(i, s) for i, s in enumerate(_list(payload, "sources")) if isinstance(s, dict)]


def _quotes(payload: dict) -> list[str]:
    return [s["quote"] for _, s in _sources(payload) if isinstance(s.get("quote"), str) and s["quote"].strip()]


def _content(payload: dict) -> dict:
    content = payload.get("content")
    return content if isinstance(content, dict) else {}


def _stems(text: str) -> set[str]:
    text = unicodedata.normalize("NFC", text).casefold().replace("ё", "е")
    return {word[:STEM] for word in _WORD.findall(text)}


def _script(stem: str) -> str:
    letter = stem[0]
    return "latin" if letter < "\u0250" else "cyrillic" if "\u0400" <= letter < "\u0530" else "other"


def beside(quote: str, payload: dict) -> bool:
    """Цитата не о записи: ни одного общего числа и ни одного общего слова (по первым буквам). Разные алфавиты и
    слишком мало слов — сравнивать нечего, ответ False."""
    said = _stems(quote)
    if len(said) < QUOTE_WORDS:
        return False
    script = Counter(map(_script, said)).most_common(1)[0][0]
    texts = [textform.link_words(text) for _, text in _slots(payload, "label", "summary_plain", "body", "description")]
    texts += [text for name in ("aliases", "codes") for text in _strings(payload.get(name))]
    texts += _strings(_content(payload))
    words = {stem for text in texts for stem in _stems(text) if _script(stem) == script}
    if script == "other" or len(words) < QUOTE_WORDS or said & words:
        return False
    known = {n.copy_abs() for _, n, _ in numbers.atom_numbers(payload)}
    for text in texts:
        known |= _numbers(text)
    return not known & _numbers(quote)


# --- суд ---

def to_body(payload: dict, *, fields: Collection[str] = (), before: dict | None = None) -> dict | None:
    """Тело с текстом из description в body, когда body пуст, а шаблон вида поля description не называет (fields —
    пути полей шаблона); переносить нечего — None."""
    if not _misplaced(payload, fields, before) or lang.texts(payload.get("body")):
        return None
    return {**{k: v for k, v in payload.items() if k != "description"}, "body": payload["description"]}


def _misplaced(payload: dict, fields: Collection[str], before: dict | None) -> bool:
    return bool(lang.texts(payload.get("description"))) and "description" not in fields \
        and payload["description"] != (before or {}).get("description")


def judge(payload: dict, *, families: Mapping[str, str | None], fields: Collection[str] = (),
          before: dict | None = None) -> list[Finding]:
    """Замечания к тому, как написано тело. families — вид → его семья, fields — пути полей, которые называет шаблон
    вида, before — тело ревизии, от которой начата правка (None — запись новая). Прежний текст — и body, и старое
    description: перенести его в body, не переписывая, можно."""
    old = before or {}
    sort = sort_of(payload.get("kind"), families.get(payload.get("kind")))
    out: list[Finding] = []

    def add(code: str, severity: str, path: str, message: str, **details) -> None:
        if severity == "violation":
            details["skill"] = SKILL
        out.append(Finding(code, severity, path, message, details))

    if _misplaced(payload, fields, before) and lang.texts(payload.get("body")):
        add("text_place", "violation", "description", "All text goes to body. Join the two and drop description.")

    was = dict(_slots(old, "label"))
    for path, text in _slots(payload, "label"):
        if text == was.get(path) or sort == "document":
            continue
        if len(text) > LABEL_MAX:
            add("label_long", "violation", path,
                f"The label is {len(text)} characters, more than {LABEL_MAX}. It names the subject: put the claim into "
                "body and a long official name into aliases.", length=len(text), limit=LABEL_MAX)
        held = [m.group() for m in _DATE.finditer(text)] or list(measured(text).values())
        if held:
            add("label_facts", "info", path,
                f"The label holds a value or a date: {held[0]}. Keep the subject here and put the value into "
                "content.values or the body.", found=held)

    kept = {p for _, text in _slots(old, "body", "description") for shown in (text, textform.tidy(text))
            for p in paragraphs(shown)}                # прежний абзац с поправленным оформлением — не новый
    for path, text in _slots(payload, "body"):
        if found := walls(text, kept):
            length, sentences, values = max(found)
            add("text_wall", "violation", path,
                f"One paragraph holds {sentences} sentences and {values} values in {length} characters. Give every "
                "thought its own paragraph: the claim, the reason, what is open; numbers that changed go into a "
                "table. Do not drop any of them.",
                length=length, sentences=sentences, values=values, paragraphs=len(found),
                limit=PARAGRAPH_MAX if length > PARAGRAPH_MAX else DENSE_MAX)

    text_now, text_was = _values(payload, "summary_plain", "body"), _values(old, "summary_plain", "body", "description")
    more = len(text_now) > len(text_was)              # исправленное число старую запись плотнее не делает
    turned = sort_of(old.get("kind"), families.get(old.get("kind"))) != sort
    if sort == "thing" and len(text_now) >= THING_VALUES and (more or turned):
        add("facts_packed", "violation", "body",
            f"The record of a thing says only what it is, and this text holds {len(text_now)} values. Write them as "
            "records with about; values from one place of a document may stand in one record.",
            count=len(text_now), limit=THING_VALUES)
    if sort == "claim" and more and len(text_now) >= CLAIM_VALUES and not _content(payload).get("values") \
            and not _content(payload).get("table") and not any(_TABLE.search(t) for _, t in _slots(payload, "body")):
        add("facts_many", "info", "body",
            f"The text holds {len(text_now)} values and no table. Put them into content.values or a table, or write "
            "several records.", count=len(text_now), limit=CLAIM_VALUES)

    out += _quoted(payload, old)

    cited = _quotes(old)
    for i, source in _sources(payload):
        quote = source.get("quote")
        if sort != "document" and isinstance(quote, str) and source.get("role") != "derived" \
                and quote not in cited and beside(quote, payload):
            add("quote_beside", "info", f"sources[{i}].quote",
                "The quote shares no word and no number with this record. Quote the place that proves it, or drop the "
                "claim.")
    places = {str(v) for _, v in _places(old)}
    for path, value in _places(payload):
        if len(value) > PLACE_MAX and value not in places:
            add("place_is_text", "info", path,
                f"The place is {len(value)} characters long. Name it by its number, as 5.3 or table 4; the words "
                "belong to the quote.", length=len(value), limit=PLACE_MAX)

    for i, code in enumerate(_list(payload, "codes")):
        if isinstance(code, str) and code not in _list(old, "codes") and is_value(code):
            add("code_value", "violation", f"codes[{i}]",
                f"{code} is a value, not a code. Put it into content.values.", value=code)

    if payload.get("kind") in ABOUT_KINDS and not payload.get("about") and (before is None or old.get("about")):
        add("about_missing", "info", "about",
            "The record does not say what it speaks of. Name the thing in about.")
    said, had = (_slots(p, "summary_plain", "body", "description") for p in (payload, old))
    if sort == "thing" and not said and (before is None or had):
        add("about_missing", "info", "summary_plain", "Say in one sentence what it is.")
    return out


def _cited(quotes: list[str]) -> set[Decimal]:
    """Числа всех цитат."""
    return {n for quote in quotes for n in _numbers(quote)}


def _quoted(payload: dict, old: dict) -> list[Finding]:
    """Стоят ли числа текста в цитатах. Судится запись, у каждого источника которой есть цитата; вычисленное (role
    derived) и принятое без документа (basis) в цитатах стоять не обязано. У правки судятся числа, которые она принесла;
    убрала число из цитат — судятся все."""
    sources = [s for _, s in _sources(payload)]
    quotes = _quotes(payload)
    if not sources or len(quotes) < len(sources) or payload.get("basis") \
            or any(s.get("role") == "derived" for s in sources):
        return []
    values = _values(payload, "label", "summary_plain", "body")
    known = _values(old, "label", "summary_plain", "body", "description")
    cited, was = _cited(quotes), _cited(_quotes(old))
    lost = [key for key, written in values.items()
            if key in known and _numbers(written) & was and not _numbers(written) & cited]
    if not lost:
        values = {key: written for key, written in values.items() if key not in known}
    if len(values) < QUOTED_VALUES:
        return []
    absent = [written for written in values.values() if not _numbers(written) & cited]
    if len(absent) == len(values):
        return [Finding("numbers_unquoted", "violation", "sources",
                        "No number of the text is in the quotes. Quote the place, use role derived for what you "
                        "computed, or basis assumed for what was agreed.",
                        {"missing": absent[:MISSING_SHOWN], "count": len(absent), "skill": SKILL})]
    if absent:
        shown = ", ".join(absent[:MISSING_SHOWN])
        return [Finding("numbers_partly", "info", "sources",
                        f"These numbers of the text are not in the quotes: {shown}. Quote their place too, or say "
                        "from what they are computed.", {"missing": absent[:MISSING_SHOWN], "count": len(absent)})]
    return []


def _places(payload: dict) -> Iterator[tuple[str, str]]:
    """Места источников с номером или именем — пункт, таблица, рисунок, формула, с уточнениями refined_by."""
    for i, source in _sources(payload):
        for j, selector in enumerate(_list(source, "selectors")):
            path = f"sources[{i}].selectors[{j}]"
            while isinstance(selector, dict):
                if selector.get("type") in PLACES and isinstance(selector.get("value"), str):
                    yield f"{path}.value", selector["value"]
                selector, path = selector.get("refined_by"), f"{path}.refined_by"


def is_value(code: str) -> bool:
    """Код записи — на деле величина: число со знаком, с десятичной запятой или с единицей, либо равенство."""
    text = unicodedata.normalize("NFC", code).translate(_SPACES).strip()
    return "=" in text.rstrip("=") or _CODE_VALUE.fullmatch(text) is not None


def link_sort(rel: str, src: str, dst: str) -> Finding | None:
    """Связь «часть» между разными сортами записей (sort_of концов): документ о вещи — не её часть."""
    if rel != "part_of" or src == dst:
        return None
    return Finding("link_sort", "violation", "",
                   "A part is of the same sort as the whole; a document about a thing is not a part of it. Put the "
                   "thing into about.", {"rel": rel, "src": src, "dst": dst, "skill": SKILL})
