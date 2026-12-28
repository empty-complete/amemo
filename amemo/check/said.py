"""What a document says instead of a record it contradicts («refuted» of amemo/needs.py): the value that may take the
place of the record's own one, and the sentence the document speaks against.

The person chooses the value with one press, and a wrong one would damage a true record. So correction() answers only
where nothing is left to guess: the record holds one value and names no conditions; the quote holds one value with the
same unit, and it is no limit, range, tolerance or part of a code; the old number stands at most once in the words of
the record, and there as this very value; no number and no unit is written out there («двенадцать часов»). Everything
else is None, and the person reads the document.

Pure functions over the body of a record and a quote: no base and no model."""
from __future__ import annotations

import copy
import functools
import math
import re
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal

from .. import canon, lang, private, textform
from . import numbers, units, writing

# how a unit is written in a text → its UCUM code; powers, products and quotients are read from these
_UNITS = {written: code for code, forms in {
    "um": "мкм µm μm um", "mm": "мм mm", "cm": "см cm", "dm": "дм dm", "m": "м m", "km": "км km",
    "mg": "мг mg", "g": "г g", "kg": "кг kg", "t": "т t", "mL": "мл ml mL", "L": "л l L",
    "N": "Н N", "kN": "кН kN", "MN": "МН MN",
    "Pa": "Па Pa", "hPa": "гПа hPa", "kPa": "кПа kPa", "MPa": "МПа MPa", "GPa": "ГПа GPa", "bar": "бар bar",
    "J": "Дж J", "kJ": "кДж kJ", "MJ": "МДж MJ", "W": "Вт W", "kW": "кВт kW", "MW": "МВт MW",
    "mV": "мВ mV", "V": "В V", "kV": "кВ kV", "mA": "мА mA", "A": "А A", "Ohm": "Ом Ohm Ω",
    "Hz": "Гц Hz", "kHz": "кГц kHz", "MHz": "МГц MHz", "dB": "дБ dB", "lx": "лк lx", "lm": "лм lm",
    "ms": "мс ms", "s": "с сек s sec", "min": "мин min", "h": "ч h", "d": "сут d",
    "Cel": "°C °С ℃", "K": "К K", "%": "%"}.items() for written in forms.split()}
_WORDS = frozenset("с г К В А A d".split())            # also words of a sentence: only at the end of a phrase
_ATOM = "|".join(sorted(map(re.escape, _UNITS), key=len, reverse=True))
_ONE = rf"(?:{_ATOM})(?:\^?[2-4]|[²³⁴])?"
_TIMES = "[·⋅*×]"
_UNIT = rf"{_ONE}(?:(?:{_TIMES}|/){_ONE}|/\({_ONE}(?:{_TIMES}{_ONE})*\))*"
_END = r"(?![\w²³⁴^·⋅*×/])"
_AMOUNT = r"(?P<n>\d{1,3}(?: \d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)"
_MANY = r" ?(?P<many>(?:тыс|млн|млрд|thousand|million|billion)(?!\w)\.?)?"
_QUANTITY = re.compile(rf"(?<!\d){_AMOUNT}{_MANY} ?(?P<unit>{_UNIT}){_END}")
_SIGNS = {"·": ".", "⋅": ".", "*": ".", "×": ".", "²": "2", "³": "3", "⁴": "4", "^": ""}

# a word or a sign that makes the number a limit, an estimate, a choice or a difference
_OPEN = re.compile(
    r"[<>≤≥≈~±…]|\.\.|\+/-|\b(?:не|нет|без|кроме|или|либо|более|менее|больше|меньше|наибольш\w*|наименьш\w*|свыше|"
    r"выше|ниже|около|примерно|приблизительно|порядка|почти|макс\w*|мин|миним\w*|пределах|предельн\w*|допуск\w*|"
    r"отклонени\w*|погрешност\w*|"
    r"превы\w*|достига\w*|увелич\w*|уменьш\w*|повы[шс]\w*|пони[жз]\w*|сни[жз]\w*|not?|without|except|or|more|less|"
    r"fewer|over|under|above|below|about|around|approx\w*|nearly|almost|max\w*|min\w*|limit\w*|toleranc\w*|"
    r"deviat\w*|exceed\w*|within|least|most|up|increas\w*|decreas\w*|reduc\w*)\b", re.I)
_BEFORE = re.compile(r"\b(?:от|до|на|с|со|по|в|во|к|ко|и|через|from|to|by|at|in|and|between|per|each)\s+$", re.I)
_AFTER = re.compile(r"\s*(?:(?:на|per|каждый|each)\b|(?:в|за|an?)\s+(?:час|мин|сек|сут|день|дн|нед|мес|год|смен|hour|"
                    r"min|sec|day|week|month|year|shift))", re.I)
# Numbers and units written out, which _QUANTITY does not read: «двенадцать часов», «1200 сантиметров», «двухметровая».
# «один» and “one” are said of anything, so they count only before a unit; «час» and “day” only for a value of time.
_FORMS = r"(?:а|у|ом|е|ы|ов\w*|ами?|ах)?"                # метр, метров, метровый; not метрика
_NUMBER = (
    r"дв(?:а|е|ух|ум|умя|ое|оих)|тр(?:и|[её]х|[её]м|емя|ое|оих)|четыр(?:е|[её]х|[её]м|ьмя)|"
    r"(?:пят|шест|сем|восем|восьм|девят|десят)(?:ь|и|ью)|\w{3,5}надцат\w*|(?:два|три)дцат\w*|сорока?|девяност\w*|"
    r"\w{3,5}[ьи](?:десят|сот)\w*|(?-i:[Сс]т[оа])|двести|триста|четыреста|(?:дву|тр[её]|четыр[её])хсот\w*|"
    r"(?:тысяч|миллион|миллиард|полтор|полутор|половин|дюжин|сотн)\w*|сотен|десят(?:ок|к\w+)|"
    r"(?:четверт|трет)(?:ь|и|ью)|н[оу]л(?:ь|я|ю|[её]м)|"
    r"zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)(?:teen|ty)|"
    r"twenty|forty|(?:hundred|thousand|million|billion|dozen|quarter)s?|half|halves")
_SINGLE = r"од(?:ин|н(?:а|о|у|и|ой|ого|ому|им|ом|их))|one"
_JOINED = r"(?:одно|двух|тр[её]х|четыр[её]х|пяти|шести|семи|восьми|девяти|десяти|сорока|сто|полу?)?"
_NAMES = (
    rf"(?:кило|гекто|деци|санти|милли|микро|мега|гига|кубо)?(?:(?:метр|микрон|грамм|фут){_FORMS}|"
    r"(?:ом|бар)(?:а|ы|ов|ам|ах)|тонн(?:а|у|е|[ыо]\w*|ами?|ах)?|(?:паскал|ньютон|джоул|ватт|вольт|ампер|герц|децибел|"
    r"люкс|люмен|литр|градус|процент|кельвин|дюйм|гектар|атмосфер|калори)\w*)|кгс|тс|атм|ккал|га|"
    r"(?:kilo|hecto|deci|centi|milli|micro|mega|giga)?(?:met(?:re|er)|gram(?:me)?|lit(?:re|er)|tonne|ton|newton|"
    r"pascal|joule|watt|volt|amp|ampere|hertz|decibel|lumen|kelvin|degree|atmosphere)s?|ohms|bars|lux|percent|per cent|"
    r"inch(?:es)?|foot|feet|ft|psi|kgf|kcal")
_PERIODS = (
    rf"(?:час|год){_FORMS}|годи\w+|лет|летн\w+|сут(?:ки|ок|кам|ками|ках|очн\w*)|день|"
    r"дн(?:я|ю|[её]м|е|и|ей|ям|ями|ях|евн\w*)?|(?:минут|секунд|недел|меся[цч])\w*|мес|нед|"
    r"(?:hour|minute|second|day|week|month|year|fortnight)(?:s|ly)?|daily|annual\w*|hrs?|mins|secs")
_ALONE = r"(?<![^\W\d_])"                                # 12-метровая, 12метровая; not диаметр
_SPELLED = re.compile(rf"{_ALONE}(?:(?i:{_NUMBER}|{_JOINED}(?:{_NAMES}))|(?i:{_SINGLE}) (?:{_ATOM}))(?!\w)")
_PERIOD = re.compile(rf"{_ALONE}{_JOINED}(?:{_PERIODS})(?!\w)", re.I)
_TIME = ("ms", "s", "min", "h", "d")
_LOOSE = re.compile(r"(?<!\w)\d[\d.,]*")               # a number of its own, not the 0 of w0
_REF = re.compile(r"\b(?:atm|ent|obj):[0-9a-f-]{36}")
_SPACE = str.maketrans(dict.fromkeys("\u00a0\u2007\u2009\u200a\u202f\n\t", " "))     # letter for letter
_TEXTS = ("label", "summary_plain", "body", "description")
_ASIDE = ("key", "ref", "sources", "attachments", "provenance", "schema_version", "bib", "bib_en", "bib_by")
_PLAIN = frozenset(("property", "amount", "unit", "quantity_kind"))                # a value without a condition


@dataclass(frozen=True)
class Correction:
    value: dict                 # the record's value with the amount of the document
    payload: dict               # the body of the record with it


def correction(payload: dict, quote) -> Correction | None:
    """The record as the quote corrects it; None — not certain."""
    content = payload.get("content")
    values = content.get("values") if isinstance(content, dict) else None
    if not isinstance(quote, str) or not isinstance(values, list) or len(values) != 1 \
            or not isinstance(values[0], dict) or set(values[0]) - _PLAIN or payload.get("qualifiers"):
        return None
    value, old = values[0], numbers._num(values[0].get("amount"))
    unit = {"l": "L", "ml": "mL"}.get(value.get("unit"), value.get("unit"))
    if old is None or not isinstance(unit, str):
        return None
    places = _places(payload, old)
    if places is None or len(places) > 1:
        return None
    counted = unit == "1" or unit.startswith("{")   # things that are counted: the record itself says which
    pattern = _counted(places) if counted else _QUANTITY
    if pattern is None or _spelled(payload, unit) or not counted and _in_other_words(payload, old, unit, places):
        return None

    def same(m: re.Match) -> bool:
        return counted or _code(m["unit"]) == unit
    said = " ".join(_flat(quote).split())
    found = [m for m in pattern.finditer(said) if same(m)]
    new = _amount(said, found[0]) if len(found) == 1 else None
    if new is None or new == old:
        return None
    out = copy.deepcopy(payload)
    out["content"]["values"][0]["amount"] = int(new) if new == new.to_integral_value() else float(new)
    if places:
        [(path, text, at)] = places
        here = next((m for m in pattern.finditer(text) if m.start("n") == at and same(m)), None)
        if path[0] not in _TEXTS or here is None or _amount(text, here) != old or min(old, new) < 0:
            return None
        if counted and here["unit"].casefold() != found[0]["unit"].casefold():
            return None                             # «42 человека»: the word would not fit the number
        written = here["n"]
        point = next((c for c in written if c in ",."), "." if path[-1] == "en" else ",")
        node = out
        for step in path[:-1]:
            node = node[step]
        exact = node[path[-1]]
        node[path[-1]] = exact[:at] + re.sub("[.,]", point, found[0]["n"]) + exact[here.end("n"):]
    return Correction(out["content"]["values"][0], out)


def claim(payload: dict, quote) -> str | None:
    """The sentence of the record that the quote contradicts, as it is written there: the one that holds the value of
    the record, else the one with most words of the quote, else the summary when it is a single sentence. None — it
    could be any of several."""
    summary = _sentences(payload.get("summary_plain"))
    said = list(dict.fromkeys([*(_sentences(payload.get("body")) or _sentences(payload.get("description"))),
                               *summary]))
    values = [v for _, v in canon.values_at(payload, "content.values[]") if isinstance(v, dict)]
    old = numbers._num(values[0].get("amount")) if len(values) == 1 else None
    if old is not None:
        with_it = [s for s in said if abs(old) in {n.copy_abs() for n in numbers.text_numbers(s)}]
        if len(with_it) == 1:
            return with_it[0]
    words = writing._stems(quote) if isinstance(quote, str) else set()
    ranked = sorted(((len(words & writing._stems(s)), n) for n, s in enumerate(said)), reverse=True)
    if ranked and ranked[0][0] >= 2 and (len(ranked) == 1 or ranked[0][0] > ranked[1][0]):
        return said[ranked[0][1]]
    return summary[0] if len(summary) == 1 else said[0] if len(said) == 1 else None


def _sentences(value) -> list[str]:
    text = textform.link_words(private.strip(lang.pick(value, lang.current()) or ""))
    out = []
    for paragraph in writing.paragraphs(text):
        at = 0
        for m in writing._SENTENCE.finditer(paragraph):
            out.append(paragraph[at:m.end()])
            at = m.end()
        out.append(paragraph[at:])
    return [s for s in (re.sub(r"\*\*|__|`", "", s).strip() for s in out) if s]


def _flat(text: str) -> str:
    """The text with plain spaces and without the ids of its links, letter for letter in the same places."""
    return _REF.sub(lambda m: "x" * len(m[0]), text.translate(_SPACE))


def _strings(node, path: tuple = ()) -> Iterator[tuple[tuple, str]]:
    """Every text of the record but its sources and its value."""
    if isinstance(node, str):
        yield path, _flat(node)
    elif isinstance(node, dict):
        for name, one in node.items():
            if (path or name not in _ASIDE) and (*path, name) != ("content", "values"):
                yield from _strings(one, (*path, name))
    elif isinstance(node, list):
        for n, one in enumerate(node):
            yield from _strings(one, (*path, n))


def _places(payload: dict, old: Decimal) -> list[tuple[tuple, str, int]] | None:
    """Where the old number stands in the words of the record, in whatever part of them; None — also in a table."""
    if any(n == old and not path.startswith("content.values[0]") for path, n, _ in numbers.atom_numbers(payload)):
        return None
    return [(path, text, at) for path, text in _strings(payload) for at in sorted(
        {m.start() for form in (numbers._GROUPED, numbers._PLAIN) for m in form.finditer(text)
         if abs(old) in numbers._values(m)})]


@functools.lru_cache(maxsize=1024)
def _related(code: str, unit: str) -> bool:
    return code == unit or units.convert(1, code, unit) is not None


def _in_other_words(payload: dict, old: Decimal, unit: str, places: list) -> bool:
    """The words of the record name its value in another unit too («0,3 кПа, 300 Па»), or do not hold the number but
    name a quantity of this sort: they would go on saying it."""
    for _, text in _strings(payload):
        for m in _QUANTITY.finditer(text):
            code = _code(m["unit"])
            if not _related(code, unit):
                continue
            if not places or m["many"]:                 # «1200 м, или 1,2 тыс. м»
                return True
            other = units.convert(float(m["n"].replace(" ", "").replace(",", ".")), code, unit) \
                if code != unit else None
            if other is not None and math.isclose(other, abs(float(old)), rel_tol=0.01):
                return True
    return False


def _spelled(payload: dict, unit: str) -> bool:
    """The words of the record write a number or a unit out in full: it may be the value, and it would stay."""
    return any(_SPELLED.search(text) or unit in _TIME and _PERIOD.search(text) for _, text in _strings(payload))


def _counted(places: list[tuple[tuple, str, int]]) -> re.Pattern | None:
    """The pattern of «40 человек», where the words of the record count so, in any form of the word."""
    if len(places) != 1:
        return None
    _, text, at = places[0]
    m = re.compile(r"[\d ,.]*\d ?([^\W\d_]{4,})").match(text, at)
    if m is None or m[1] in _UNITS:
        return None
    word = m[1].casefold()
    return re.compile(rf"(?<!\d){_AMOUNT}{_MANY} ?(?P<unit>{re.escape(word[:max(4, len(word) - 2)])}\w*)", re.I)


def _code(written: str) -> str:
    """The UCUM code of a unit as a text writes it: «Вт/(м²·К)» → W/(m2.K)."""
    code = re.sub(_ATOM, lambda m: _UNITS[m[0]], written)
    return "".join(_SIGNS.get(c, c) for c in code)


def _amount(text: str, m: re.Match) -> Decimal | None:
    """The number of a quantity, when nothing around it says that it is another one or not one at all."""
    whole, _, part = m["n"].replace(",", ".").partition(".")
    if m["many"] or " " in whole or (len(part) == 3 and whole != "0" and len(whole) < 4):
        return None                                 # «1 200» and «1,200» can be read in two ways
    before, after = text[:m.start()], text[m.end():]
    negative = re.search(r"(?:^|[\s(=:])[-−–‒]$", before) is not None
    if negative:
        before = before[:-1]
    if before and not re.search(r"[\s(=:«\"]$", before) or re.search(r"[-−–‒]\s+$", before):
        return None                                 # a part of a code or of a range; a dash that may be a minus
    if _BEFORE.search(before) or _AFTER.match(after) or (whole[:2] in ("19", "20") and len(whole) == 4
                                                         and m["unit"] == "г"):
        return None
    if m["unit"] in _WORDS and not re.match(r"\s*(?:$|[.,;:)»])", after):
        return None
    if _OPEN.search(_QUANTITY.sub(" ; ", before + " ; " + after)):
        return None
    sides = [before[m.end():] for m in list(_LOOSE.finditer(before))[-1:]]
    sides += [after[:m.start()] for m in list(_LOOSE.finditer(after))[:1]]
    # another number with no word between is the other end of a range, a list or a size
    if any(all(len(w) < 3 or w in _UNITS for w in re.findall(r"[^\W\d_]+", side)) for side in sides):
        return None
    amount = Decimal(f"{whole}.{part}" if part else whole)
    return -amount if negative else amount
