"""Оформление текста записи без модели: абзацы, списки, пробелы, минус и тире, заголовки, таблицы.

Одна строка на входе, одна на выходе; слова, числа и обозначения не меняются — это проверяет сама tidy. То же самое
делает web/src/features/text/textForm.ts; примеры для обоих — web/src/features/text/textFormSamples.json.

Сама собой правится только запись программы (check/level1.py, tidied); текст человека — по его нажатию (tags.tidy).
"""
from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping
from typing import NamedTuple

from . import lang

FIELDS = ("body", "description")                    # поля текста записи
# В таблице перед чертой бывает обратная косая черта (web/src/ui/textMarks.ts). Код и формулы пропускаем целиком.
_WIKI = re.compile(
    r"(?m)^[ \t>]*(?:(?:[-*+]|\d+[.)]) +)?(?:(?P<fence>`{3,}(?![^\n]*`)|~{3,})[^\n]*"
    r"[\s\S]*?(?:^[ \t>]*(?P=fence)[`~]*[ \t]*\r?$|\Z)|\$\$[\s\S]*?(?:\$\$[ \t]*\r?$|\Z))"
    r"|(?<!`)(?P<ticks>`+)(?!`)(?:[^\n]|\n(?![ \t]*\r?\n))*?(?<!`)(?P=ticks)(?!`)"
    r"|\$\$[^\n]*?\$\$|\$(?![\s$])(?:\\\$|[^$\n]|\n(?![ \t]*\r?\n))+(?<![\\\s])\$(?!\d)"
    r"|\\[\\`$\[]|!?\[[^\[\]\n]*\]\([^)\n]*\)"
    r"|\[\[(?P<to>[^\[\]\n|]+?)(?:\\?\|(?P<words>[^\[\]\n]*))?\]\]")
LETTER = "A-Za-zА-Яа-яЁё"
UNITS = ("мкм мм см дм км м кг мг кН кПа МПа ГПа Па кВт МВт Вт кВ мВ мА Ом кГц Гц дБА дБ мин руб "
         "µm mm cm dm km m kg mg kN kPa MPa GPa Pa kW MW kV mV mA kHz Hz dBA dB min °C °С °F ° % ‰ ₽ €").split()
DEGREES = "°C °С °F К K".split()                    # вторые из °C и K — кириллицей и латиницей
SPACES = "\t\u00a0\u202f\u2009\u200a\u2007"         # становятся обычным пробелом
HIDDEN = "\ufeff\u00ad\u200b\u2060"                 # уходят; U+200D и U+200C нужны эмодзи и письму — остаются
HELD = "\ue000"                                     # на месте закрытого куска строки
MARKS = frozenset("-–−*#|•▪●◦‣·")
SIGNS = MARKS | frozenset(" \n" + SPACES + HIDDEN)   # только их правка ставит и убирает

# закрытые куски строки: код, формула, ссылки, адреса, теги HTML, %%заметка%%, слова в кавычках, пути, почта
ZONE = re.compile(
    r"`+[^`\n]*`+|\$[^$\n]+\$|!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|(?:https?://|www\.)[^ \t\n]+|<[^>\n]*>"
    r"|%%[^\n]*?%%|«[^»\n]*»|“[^”\n]*”|\"[^\"\n]*\"|(?<![0-9A-Za-zА-Яа-яЁё])[A-Za-z]:\\[^ \t\n]*|\\\\[^ \t\n]+"
    r"|[^ \t\n@]{1,64}@[^ \t\n@]{1,255}\.[^ \t\n@]+|~?/[^ \t\n/]+/[^ \t\n]*")
CODE = re.compile(rf"[0-9{LETTER}]+(?:[-‐-—−./][0-9{LETTER}]+)+")      # обозначения и числа со знаком внутри
RUN = re.compile(rf"[0-9{LETTER}]+")                                   # слово или число целиком
FENCE = re.compile(r"^ *(`{3,}(?![^\n]*`)|~{3,})")                      # и внутри списка, где отступ больше трёх
HELD_CODE = re.compile(r"(?m)^ *(?:[-*+]|[0-9]{1,9}[.)]) +(?:`{3}|~{3})")   # код с самой строки пункта: не разбираем
HEAD = re.compile(r"^ {0,3}#{1,6} ")
RULE = re.compile(r"^ {0,3}([-*_])(?: *\1){2,} *$")
ITEM = re.compile(r"^( *(?:[-*+]|[0-9]{1,9}[.)]) +(?:\[[ xX]\] +)?)(?=[^ ])")
LATE = re.compile(r"^ *(?!1[.)])[0-9]")                                # пункт не с единицы абзац не прерывает
COLUMNS = re.compile(r"^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$")
BULLET = re.compile(r"^( *)(?:[•▪●◦‣] *|· +)(?=[^ ])")
DASHED = re.compile(r"^( *)[–—] +(?=[a-zа-яё])")
BOLD = re.compile(rf"^\*\*([{LETTER}][^*\n]{{0,59}})\*\*(:?)$")
POINT = re.compile(r"(?:^|(?<= ))([0-9]{1,2})\) (?=[^ 0-9])")
LEAD = re.compile(rf"(?::|[0-9{LETTER}»)]{{3}}\.)$")                    # перед первым пунктом; «п.» и «см.» — ссылка
NUMBER = r"[0-9]+(?:[.,][0-9]+)?"


def link_words(text: str) -> str:
    """В поиске и при проверке запись читается по словам ссылки, без её адреса."""
    def shown(m):
        if m["to"] is None:
            return m[0]
        return (m["words"] or "").replace(r"\|", "|").strip() or m["to"].strip()
    return _WIKI.sub(shown, text) if "[[" in text else text


def link_spans(text: str):
    """Границы ссылки в тексте, начало её адреса, сам адрес и подпись для сравнения с прежней версией."""
    if "[[" not in text:
        return
    for m in _WIKI.finditer(text):
        if m["to"] is None:
            continue
        to = m["to"].split("#", 1)[0].strip()
        if to.startswith(("atm:", "ent:", "@")):
            start = m.start("to") + len(m["to"]) - len(m["to"].lstrip())
            words = (m["words"] or "").replace(r"\|", "|").strip()
            yield m.start(), m.end(), start, to, _nfc(words)


class TextLink(NamedTuple):
    field: str
    slot: str
    at: int
    ref: str
    words: str
    number: int


def links(payload: dict):
    """Номер ссылки в каждом тексте, до отбора новых и проверки адресов."""
    for field in FIELDS:
        for slot, text in lang.texts(payload.get(field)):
            for number, (_, _, at, to, words) in enumerate(link_spans(text), 1):
                yield TextLink(field, slot, at, to, words, number)


def _near(units: list[str]) -> str:
    """За числом стоит единица, своя или общая с соседом: «-5 до -10 °C»."""
    unit = "|".join(sorted(units, key=lambda u: (-len(u), u)))
    return rf"(?=(?: ?(?:до|и|to|and|…) ?[-−+]?{NUMBER})* ?(?:{unit})(?![{LETTER}0-9]))"


# дефис перед числом — минус только там, где это не догадка: «лист -8 мм» — толщина, а не минус
PLACE = rf"(^|[(=<>±] ?|\| *|(?<![{LETTER}])(?:[Оо]т|[Дд]о|[Мм]инус) )"
MINUS = re.compile(rf"{PLACE}-({NUMBER}){_near(UNITS)}")
LEVEL = re.compile(rf"{PLACE}-([0-9]+,[0-9]{{3}})(?![0-9]|[.,][0-9])")   # отметка: -3,526
COLD = re.compile(rf"(^|[ (…|=<>±])-({NUMBER}){_near(DEGREES)}")          # у температуры — и после слова
DOUBLE = re.compile(r"([^ ]) {2,}(?=[^ ])")
BEFORE = re.compile(r"([А-Яа-яЁё»)]) +([,;!?.])(?= |$)")
DASH = re.compile(r"([^ ]) --? (?=[А-Яа-яЁё])")
PASSES = 4                                                             # одна правка открывает место другой
LONGEST, WIDEST = 200_000, 20_000                                      # знаков в тексте и в строке; больше — не трогаем
PAIRED = ("**", "*", "~~", "==", "_", '"')                             # пара не должна разойтись по двум пунктам
APART = ("head", "table", "code", "math", "rule")                      # пустая строка с обеих сторон


def _strip(s: str) -> str:
    return s.strip(" ")


def _nfc(s: str) -> str:
    return unicodedata.normalize("NFC", s)


def _mask(s: str) -> tuple[str, list[str]]:
    held: list[str] = []

    def keep(m: re.Match) -> str:
        held.append(m.group())
        return HELD

    return ZONE.sub(keep, s), held


def _unmask(s: str, held: list[str]) -> str:
    parts = s.split(HELD)
    return parts[0] + "".join(h + p for h, p in zip(held, parts[1:]))


def _minus(s: str) -> str:
    def sign(m: re.Match) -> str:
        before = m.string[:m.start()].rstrip(" ")
        if m.group(1) == " " and before and before[-1] in "0123456789" + HELD:    # «10 -5 °C» — не знак числа
            return m.group()
        return f"{m.group(1)}−{m.group(2)}"

    return COLD.sub(sign, LEVEL.sub(sign, MINUS.sub(sign, s)))


def _line(s: str, table: bool = False) -> str:
    """Знаки внутри одной строки; начало пункта и заголовка не тронуто."""
    start = (ITEM.match(s) or re.match(r" *(?:#{1,6} +)?", s)).end()
    text, held = _mask(s[start:])
    if not table:
        text = BEFORE.sub(r"\1\2", DOUBLE.sub(r"\1 ", text))
        if "=" not in text:                                            # «Lmax - Lmin = 5» — вычитание
            text = DASH.sub(r"\1 – ", text)
    return s[:start] + _unmask(_minus(text), held)


def _points(s: str) -> tuple[str, list[str]] | None:
    """«Порядок: 1) …; 2) …; 3) …» → (вступление, пункты); меньше трёх, не подряд или в скобках — None."""
    text, held = _mask(s)
    found = list(POINT.finditer(text))
    if len(found) < 3 or [int(m.group(1)) for m in found] != list(range(1, len(found) + 1)):
        return None
    starts = [m.start(1) for m in found]
    marks = {m.start(1) + len(m.group(1)) for m in found}
    depth = 0
    for i, c in enumerate(text):
        if i in starts:
            before = text[:i].rstrip(" ")
            if depth or not (LEAD.search(before) if i == starts[0] else before[-1:] in (";", ",", ".")):
                return None
        if c == "(":
            depth += 1
        elif c == ")" and i not in marks:
            depth = max(0, depth - 1)
    cut = [text[:starts[0]].rstrip(" ")] + [text[a:b].rstrip(" ") for a, b in zip(starts, [*starts[1:], len(text)])]
    if any(p.count(m) % 2 for p in cut for m in PAIRED):
        return None
    lead, *points = _unmask("\n".join(cut), held).split("\n")
    return lead, points


def _blocks(text: str) -> list[tuple[str, list[str]]]:
    lines, out, i = text.split("\n"), [], 0
    while i < len(lines):
        s, j = lines[i], i + 1
        t, last = _strip(s), out[-1][0] if out else "empty"

        def until(test) -> int:
            """Номер строки за первой, где test верно; нет такой — конец текста."""
            return next((n + 1 for n in range(i + 1, len(lines)) if test(lines[n])), len(lines))

        if not t:
            kind = "empty"
        elif m := FENCE.match(s):
            close = re.compile(rf"^[ \t]*{m.group(1)[0]}{{{len(m.group(1))},}} *$")
            kind, j = "code", until(close.match)
        elif t.startswith("$$"):
            kind = "math"
            if len(t) < 5 or not t.endswith("$$"):
                j = until(lambda x: x.rstrip(" ").endswith("$$"))
        elif t.startswith("%%") and t.count("%%") == 1:
            kind, j = "closed", until(lambda x: "%%" in x)
        elif "<private>" in s and "</private>" not in s:
            kind, j = "closed", until(lambda x: "</private>" in x)
        elif re.match(r" {0,3}>", s) or (last == "empty" and re.match(r" {0,3}<[A-Za-z/!]", s)):
            kind = "quote" if t[0] == ">" else "closed"
            while j < len(lines) and _strip(lines[j]):
                j += 1
        elif s.startswith("    ") and last == "empty" and not any(k == "item" for k, _ in out[-2:]):
            kind = "closed"
            while j < len(lines) and lines[j].startswith("    "):
                j += 1
        elif "|" in s and ((len(t) > 2 and t[0] == t[-1] == "|")
                           or (j < len(lines) and "|" in lines[j] and COLUMNS.match(lines[j]))):
            while j < len(lines) and "|" in lines[j]:
                j += 1
            kind = "table" if j - i > 1 else "para"
        elif HEAD.match(s):
            kind = "head"
        elif RULE.match(s) and last != "para":
            kind = "rule"
        elif ITEM.match(s) and not (last == "para" and LATE.match(s)):
            kind = "item"
        elif last in ("para", "item"):
            out[-1][1].append(s)
            i = j
            continue
        else:
            kind = "para"
        out.append((kind, lines[i:j]))
        i = j
    return out


def _table(rows: list[str]) -> list[str]:
    """Таблица без строки «|---|» её получает: иначе она не таблица."""
    if any(COLUMNS.match(r) for r in rows) or not all(_strip(r)[0] == _strip(r)[-1] == "|" for r in rows):
        return rows
    bars = {_mask(r)[0].replace("\\|", "").count("|") for r in rows}
    if len(bars) != 1 or min(bars) < 3:
        return rows
    return [rows[0], "|" + "---|" * (min(bars) - 1), *rows[1:]]


def _once(text: str, keep: Mapping[str, list[str]]) -> str:
    blocks = _blocks(text)
    titled = any(kind == "head" for kind, _ in blocks)
    done: list[tuple[str, list[str]]] = []
    for at, (kind, lines) in enumerate(blocks):
        own = keep.get(_nfc("\n".join(lines))) if keep else None
        if own or kind in ("empty", "code", "closed", "math", "quote"):
            done.append((kind, own or lines))
            continue
        last = len(lines) - 1
        lines = [s.rstrip(" ") + ("  " if s.endswith("  ") and i < last and kind in ("para", "item") else "")
                 for i, s in enumerate(lines)]                                # два пробела — перенос строки
        if kind == "table":
            done.append((kind, [_line(s, table=True) for s in _table(lines)]))
        elif kind != "para":
            done.append((kind, [_line(s) for s in lines]))
        else:
            done += _paragraph(lines, titled, blocks[at + 1:at + 3])
    out: list[str] = []
    before, gap = None, False
    for kind, lines in done:
        if kind == "empty":
            gap = True
            continue
        if before and (gap or kind in APART or before in APART or (kind == "quote" and before != "quote")
                       or (kind == "item" and before == "para")):
            out.append("")
        out += lines
        before, gap = kind, False
    return "\n".join(out)


def _paragraph(lines: list[str], titled: bool, after: list) -> list[tuple[str, list[str]]]:
    dashes = sum(1 for s in lines if DASHED.match(s)) >= 2                    # одна строка с тире — не список
    if dashes or any(BULLET.match(s) for s in lines):
        out: list[tuple[str, list[str]]] = []
        for s in lines:
            item = BULLET.sub(r"\1- ", s)
            if dashes and item == s:
                item = DASHED.sub(r"\1- ", s)
            if item != s:
                out.append(("item", [_line(item)]))
            elif out:
                out[-1][1].append(_line(s))
            else:
                out.append(("para", [_line(s)]))
        return out
    bold = BOLD.match(lines[0])
    if bold and not titled and _strip(bold.group(1))[-1:] not in (*".!?;,", "") \
            and (len(lines) > 1 or any(kind not in ("empty", "head", "rule", "closed") for kind, _ in after)):
        head = ("head", [f"## {_strip(bold.group(1))}{bold.group(2)}"])
        return [head, ("para", [_line(s) for s in lines[1:]])] if len(lines) > 1 else [head]
    if len(lines) == 1 and not lines[0].startswith(" ") and (cut := _points(lines[0])):
        lead, points = cut
        return [("para", [_line(lead)]), *(("item", [_line(p)]) for p in points)]
    return [("para", [_line(s) for s in lines])]


def _ends(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _broken(text: str) -> str:
    """«\\n\\n» буквами — перевод строки, если других нет."""
    if "\n" not in text.strip(" \n") and "\\n\\n" in text:
        shown, held = _mask(text)                                      # не в коде и не в пути
        if "\\n\\n" in shown:
            shown = re.sub(r"\\n(?=(?:[-*+]|[0-9]{1,3}[.)]) )", "\n", shown.replace("\\n\\n", "\n\n"))
        text = _unmask(shown, held)
    return text


def _clear(text: str) -> str:
    """Те же строки без невидимых знаков."""
    out, closed = [], ""
    for line in text.split("\n"):
        if not closed:                                                 # отступ — уровень списка: табуляция — 4 знака
            lead = len(line) - len(line.lstrip("\t "))
            line = line[:lead].expandtabs(4) + line[lead:]
        fence = FENCE.match(line)
        if not closed and not fence:
            shown, held = _mask(line)
            line = _unmask("".join(" " if c in SPACES else c for c in shown if c not in HIDDEN), held)
        if fence and not closed:
            closed = fence.group(1)
        elif closed and re.match(rf"^[ \t]*{closed[0]}{{{len(closed)},}} *$", line):
            closed = ""
        out.append(line)
    return "\n".join(out)


def _plain(text: str) -> str:
    return _clear(_broken(_ends(text)))


def _words(text: str) -> tuple[str, list[str], list[str]]:
    """Буквы по порядку, обозначения и сами слова: без последнего «трос опора» → «тросопора» прошло бы."""
    return "".join(c for c in text if c not in SIGNS), CODE.findall(text), RUN.findall(text)


def parts(text: str) -> dict[str, list[str]]:
    """Абзацы текста, который уже стоял в записи, — для keep: каким абзац видит правка → его строки буква в букву."""
    text = _ends(text)
    own, at = text.split("\n"), 0
    out: dict[str, list[str]] = {}
    for kind, lines in _blocks(_clear(text)) if HELD not in text else ():
        if kind != "empty":
            out.setdefault(_nfc("\n".join(lines)), own[at:at + len(lines)])
        at += len(lines)
    return out


def tidy(text: str, keep: Mapping[str, list[str]] | None = None) -> str:
    """Текст с поправленным оформлением. keep — parts() прежнего текста: эти абзацы стоят, как стояли, и невидимые
    знаки в них те же.

    Доказательство на каждом тексте: слова, числа и обозначения те же, следующий прогон ничего не меняет. Не так —
    текст возвращается буква в букву."""
    if HELD in text or len(text) > LONGEST or any(len(s) > WIDEST for s in text.split("\n")) \
            or HELD_CODE.search(text):
        return text
    plain = out = _plain(text)
    for _ in range(PASSES):
        before, out = out, _once(_plain(out), keep or {})
        if out == before:
            return out if _words(_nfc(_plain(out))) == _words(_nfc(plain)) else text
    return text


def tidied(payload: dict, before: dict | None = None) -> tuple[dict, list[str]]:
    """Тело с поправленным оформлением и пути полей, которые поправлены. before — тело до правки: поле, которое она не
    меняла, и прежние абзацы остаются буква в букву."""
    old = [text for name in FIELDS for _, text in lang.texts((before or {}).get(name))]
    same, keep = {_nfc(text) for text in old}, {k: own for text in old for k, own in parts(text).items()}
    out, paths = dict(payload), []
    for name in FIELDS:
        for slot, text in lang.texts(payload.get(name)):
            new = text if _nfc(text) in same else tidy(text, keep) or text
            if new != text:
                out[name] = {**out[name], slot: new}
                paths.append(f"{name}.{slot}")
    return out, paths


def moved(old: str, new: str, start: int, end: int) -> tuple[int, int] | None:
    """Место [start, end) текста old в new = tidy(old): буквы те же, в том же порядке. Нет там этих букв — None."""
    letters = [c for c in old[start:end] if c not in SIGNS]
    places = [i for i, c in enumerate(new) if c not in SIGNS]
    first = sum(c not in SIGNS for c in old[:start])
    if not letters or [new[i] for i in places[first:first + len(letters)]] != letters:
        return None
    left, right = places[first], places[first + len(letters) - 1] + 1
    while old[start] in MARKS and left and new[left - 1] in MARKS:             # знак у края — часть места: «-5 °C»
        left -= 1
    while old[end - 1] in MARKS and right < len(new) and new[right] in MARKS:
        right += 1
    return left, right
