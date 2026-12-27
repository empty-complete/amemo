"""Файл .bib для классического BibTeX и для biblatex сразу (литература 8.1, lit-26): одно имя записи и поля, которые
biblatex понимает как свои (journal, address, school — его псевдонимы). Латинская буква со знаком — командой
({\\"u}), кириллица — в UTF-8; кириллическое имя — одним целым ({Иванов И. И.}): классический BibTeX не берёт инициал
из кириллицы. Английское название бережёт внутренние заглавные скобками по словам ({DNA}), название на другом
языке — целиком. Тип CSL без своей записи уходит в entrysubtype: по нему amemo узнаёт тип при обратном чтении."""
from __future__ import annotations

import re
import unicodedata

from . import citekeys, translit

ENTRY = {"article-journal": "article", "article-magazine": "article", "article-newspaper": "article",
         "book": "book", "chapter": "incollection", "paper-conference": "inproceedings", "thesis": "phdthesis",
         "report": "techreport"}
MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
LANGID = {"ru": "russian", "en": "english", "de": "ngerman", "fr": "french", "uk": "ukrainian", "be": "belarusian",
          "bg": "bulgarian", "es": "spanish", "it": "italian", "pl": "polish", "cs": "czech", "zh": "chinese",
          "ja": "japanese", "pt": "portuguese", "sr": "serbian", "kk": "kazakh"}
_ACCENT = {"\u0301": "'", "\u0300": "`", "\u0302": "^", "\u0308": '"', "\u0303": "~", "\u0304": "=", "\u0307": ".",
           "\u0327": "c", "\u030c": "v", "\u0306": "u", "\u030a": "r", "\u030b": "H", "\u0328": "k"}
_LETTER = {"ß": r"{\ss}", "ø": r"{\o}", "Ø": r"{\O}", "æ": r"{\ae}", "Æ": r"{\AE}", "œ": r"{\oe}", "Œ": r"{\OE}",
           "ł": r"{\l}", "Ł": r"{\L}", "ı": r"{\i}", "đ": r"{\dj}", "Đ": r"{\DJ}"}
_SPECIAL = {"&": r"\&", "%": r"\%", "_": r"\_", "#": r"\#", "$": r"\$"}
# signs of TeX itself: a card from outside never runs a command in the article or breaks the braces of the file
# (\{ would still count for BibTeX); a path keeps its backslashes, or other programs cannot read it
_TEX = {"\\": r"{\textbackslash}", "{": r"{\textbraceleft}", "}": r"{\textbraceright}", "~": r"{\textasciitilde}",
        "^": r"{\textasciicircum}"}
_URL_CODES = {ch: f"%{ord(ch):02X}" for ch in "\\{}^ "}


def _letter(ch: str, path: bool = False) -> str:
    if path:
        # a path as it is on the disk, or JabRef and Zotero cannot open it (C:\\a_b\\é.pdf): only a brace would
        # break the entry
        return _TEX[ch] if ch in "{}" else ch
    if ch in _LETTER:
        return _LETTER[ch]
    if ch in _SPECIAL:
        return _SPECIAL[ch]
    if ch in _TEX:
        return _TEX[ch]
    if ord(ch) < 128 or translit.has_cyrillic(ch):
        return ch
    parts = unicodedata.normalize("NFD", ch)
    base, marks = parts[0], parts[1:]
    if base.isascii() and base.isalpha() and marks and all(m in _ACCENT for m in marks):
        out = "i" if base == "i" else base
        for mark in marks:
            command = _ACCENT[mark]
            out = f"\\{command}{{{out}}}" if command.isalpha() else f"\\{command}{out}"
        return "{" + out.replace("\\'i", "\\'\\i") + "}"
    return ch


def tex(text, path: bool = False) -> str:
    """Текст поля: знаки & % _ # $ экранированы, \\ { } ~ ^ — словами TeX, латинская буква со знаком — командой.
    path — путь файла: всё как есть, кроме фигурных скобок."""
    return "".join(_letter(ch, path) for ch in str(text or "").replace("\n", " ").strip())


def _link(text: str) -> str:
    """DOI и URL как есть, только \\ { } ^ и пробел — кодами %: поле не закрывается и не несёт команду."""
    return "".join(_URL_CODES.get(ch, ch) for ch in text)


def _protect(title: str, english: bool) -> str:
    """Название: английское — слово с заглавной не в начале названия в скобках; на другом языке — целиком."""
    text = tex(title)
    if not english:
        return "{" + text + "}"
    words = text.split(" ")
    out = []
    for i, word in enumerate(words):
        letters = re.sub(r"\\[A-Za-z]+|[^\w]", "", word)
        capital = any(ch.isupper() for ch in (letters[1:] if i == 0 else letters))
        braced = word.startswith("{") and word.endswith("}") and word.count("{") == 1
        out.append("{" + word + "}" if capital and not braced else word)
    return " ".join(out)


def _initials(given: str) -> str:
    parts = [p for p in re.split(r"[\s.]+", given or "") if p]
    return " ".join(f"{p[0]}." if not p.endswith(".") else p for p in parts)


def _person(p: dict) -> str:
    family, given = str(p.get("family") or "").strip(), str(p.get("given") or "").strip()
    if not family:
        return "{" + tex(p.get("literal")) + "}" if p.get("literal") else ""
    if translit.has_cyrillic(family + given):
        whole = " ".join(x for x in (family, _initials(given)) if x)
        return "{" + tex(whole) + "}"
    particle = str(p.get("non-dropping-particle") or "").strip()
    family = f"{particle} {family}" if particle else family
    suffix = str(p.get("suffix") or "").strip()
    family_tex = "{" + tex(family) + "}" if " " in family and not particle else tex(family)
    if suffix:
        return f"{family_tex}, {tex(suffix)}, {tex(given)}"
    return f"{family_tex}, {tex(given)}" if given else family_tex


def _people(bib: dict, name: str) -> str:
    return " and ".join(x for x in (_person(p) for p in bib.get(name) or [] if isinstance(p, dict)) if x)


def _parts(value) -> list[int]:
    from . import gost
    return gost._parts(value)


def _text(value) -> str:
    return str(value).strip() if isinstance(value, (str, int, float)) and str(value).strip() else ""


def entry_fields(bib: dict, paths: list[str] | None = None) -> tuple[str, list[tuple[str, str]]]:
    """(запись, [(поле, значение в фигурных скобках или макрос)]) карточки."""
    kind = bib.get("type") or "document"
    entry = ENTRY.get(kind, "misc")
    lang = str(bib.get("language") or "").lower()[:2]
    english = lang == "en" or (not lang and not translit.has_cyrillic(str(bib.get("title") or "")))
    fields: list[tuple[str, str]] = []

    def put(name: str, value, *, raw: bool = False) -> None:
        text = value if raw else tex(value)
        if text:
            fields.append((name, text))
    put("author", _people(bib, "author"), raw=True)
    # a collection or handbook has editors and no author: classic styles take either of the two for @book
    if entry in ("incollection", "inproceedings") or (entry == "book" and not bib.get("author")):
        put("editor", _people(bib, "editor"), raw=True)
    title = _text(bib.get("title"))
    number = _text(bib.get("number"))
    if kind in ("standard", "legislation", "patent") and number and number not in title:
        title = f"{number} {title}".strip()
    if title:
        put("title", _protect(title, english), raw=True)
    container = _text(bib.get("container-title"))
    if entry == "article":
        put("journal", container)
        put("volume", bib.get("volume"))
        put("number", bib.get("issue"))
    elif entry in ("incollection", "inproceedings"):
        put("booktitle", container)
        put("volume", bib.get("volume"))
    elif entry == "book":
        put("volume", bib.get("volume"))
    if entry in ("book", "incollection", "inproceedings"):
        put("publisher", bib.get("publisher"))
        put("address", bib.get("publisher-place"))
    if entry == "book":
        put("edition", bib.get("edition"))
        put("isbn", bib.get("ISBN"))
    if entry == "phdthesis":
        put("school", bib.get("publisher"))
        put("address", bib.get("publisher-place"))
        put("type", bib.get("genre"))
    if entry == "techreport":
        put("institution", bib.get("publisher"))
        put("address", bib.get("publisher-place"))
        put("number", number)
    if entry in ("article", "incollection", "inproceedings"):
        page = _text(bib.get("page"))
        put("pages", re.sub(r"\s*[-–—]\s*", "--", page))
    if entry == "misc":
        put("howpublished", bib.get("publisher") or bib.get("authority") or container)
        if kind in ("standard", "legislation", "patent") and number:
            put("number", number)
        if kind != "document":
            put("entrysubtype", kind)
    issued = _parts(bib.get("issued"))
    if issued:
        put("year", str(issued[0]))
        if len(issued) > 1 and 1 <= issued[1] <= 12:
            put("month", MONTHS[issued[1] - 1], raw=True)
    doi, url = _link(_text(bib.get("DOI"))), _link(_text(bib.get("URL")))
    if "%" in doi:                 # elsarticle prints a DOI inside an argument, where % opens a comment: \url takes it
        doi, url = "", url or f"https://doi.org/{doi}"
    if doi:
        fields.append(("doi", doi))
    if url:
        fields.append(("url", url))
        accessed = _parts(bib.get("accessed"))
        if len(accessed) == 3:
            put("urldate", f"{accessed[0]:04d}-{accessed[1]:02d}-{accessed[2]:02d}")
    if lang in LANGID:
        put("langid", LANGID[lang])
    if paths:
        put("file", tex(";".join(paths), path=True), raw=True)
    return entry, fields


def write(cards: list[dict], *, paths: dict[str, list[str]] | None = None) -> str:
    """Файл .bib: cards — [{id, bib, key}] (как reference_list.collect), paths — {id: [путь]} только с «С путями»."""
    out = []
    for card, names in citekeys.names_of(cards):
        entry, fields = entry_fields(card.get("bib") or {}, (paths or {}).get(card.get("id")))
        body = ",\n".join(f"  {name} = {value if name == 'month' else '{' + value + '}'}" for name, value in fields)
        for key in names:           # the same entry under each other name the article may cite (files-lists-6)
            out.append(f"@{entry}{{{key},\n{body}\n}}\n" if body else f"@{entry}{{{key}\n}}\n")
    return "\n".join(out)


# --- чтение (литература 8.2, lit-27) ---
# .bib читает bibtexparser 2 без своих слоёв: строки @string amemo подставляет сама, с пределом длины, а LaTeX
# переводит в текст pylatexenc — ни одна команда файла не исполняется, \input ничего не читает, \newcommand ничего не
# определяет. Заметки (annote) и ключевые слова остаются в исходной записи, в карточку не идут.

TYPES = {"article": "article-journal", "book": "book", "inbook": "chapter", "incollection": "chapter",
         "inproceedings": "paper-conference", "conference": "paper-conference", "proceedings": "book",
         "phdthesis": "thesis", "mastersthesis": "thesis", "thesis": "thesis", "techreport": "report",
         "report": "report", "online": "webpage", "electronic": "webpage", "www": "webpage", "standard": "standard",
         "patent": "patent", "unpublished": "manuscript", "manual": "book", "booklet": "book", "dataset": "dataset",
         "software": "software", "misc": "document"}
_LANG_BACK = {v: k for k, v in LANGID.items()} | {"german": "de", "american": "en", "british": "en"}
MAX_FIELD = 65536               # знаков поля после подстановки строк: больше — запись не читается
_WORDS_BACK = {v: k for k, v in _TEX.items()}


class Unread(ValueError):
    """Запись, которую нельзя прочитать: причина коротким кодом (broken, too_long, no_title)."""


def _parts_of(value: str) -> list[str]:
    """Части значения через # вне скобок и кавычек."""
    out, depth, quote, start = [], 0, False, 0
    for i, ch in enumerate(value):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        elif ch == '"' and depth == 0:
            quote = not quote
        elif ch == "#" and depth == 0 and not quote:
            out.append(value[start:i])
            start = i + 1
    out.append(value[start:])
    return [p.strip() for p in out]


def _value(raw: str, strings: dict[str, str | None]) -> str:
    """Значение поля: {…}, "…", число, месяц или имя строки @string; части через # складываются."""
    out = []
    for part in _parts_of(raw.strip()):
        if len(part) >= 2 and ((part[0] == "{" and part[-1] == "}") or (part[0] == '"' and part[-1] == '"')):
            out.append(part[1:-1])
        elif part.lower() in strings:
            known = strings[part.lower()]
            if known is None:                           # a string that was too long poisons what uses it
                raise Unread("too_long")
            out.append(known)
        elif part.lower()[:3] in MONTHS and len(part) <= 9:
            out.append(str(MONTHS.index(part.lower()[:3]) + 1))
        else:
            out.append(part)
        if sum(len(x) for x in out) > MAX_FIELD:
            raise Unread("too_long")
    return "".join(out)


_OPTIONAL = re.compile(r"\\[A-Za-z]+\*?\s*\[")
MAX_OPTIONAL = 4                # nested optional arguments of commands: pylatexenc reads them again and again


def _shallow(text: str) -> None:
    """Unread для поля, где необязательные аргументы команд вложены глубже MAX_OPTIONAL: время pylatexenc растёт с
    вложенностью показательно (read-8 import-second-1), и 200 знаков заняли бы службу на часы."""
    depth, i = 0, 0
    while i < len(text):
        m = _OPTIONAL.match(text, i) if text[i] == "\\" else None
        if m:
            depth += 1
            if depth > MAX_OPTIONAL:
                raise Unread("broken")
            i = m.end()
            continue
        if text[i] == "]" and depth:
            depth -= 1
        i += 1


def latex(text: str) -> str:
    """LaTeX поля → текст: {\\"u} → ü, \\& → &, {\\textbackslash} → \\. Скобки, которые берегли заглавные, уходят.
    Команды не исполняются: незнакомая команда пропадает, её аргумент остаётся текстом."""
    from pylatexenc.latex2text import LatexNodes2Text
    s = str(text)
    for word, ch in _WORDS_BACK.items():
        s = s.replace(word, "\x00" + str(ord(ch)) + "\x01")
    if "\\" in s or "{" in s or "$" in s or "~" in s:
        _shallow(s)
        # % is no comment inside a BibTeX field: publishers write it bare (read-8 import-second-2)
        s = re.sub(r"(?<!\\)%", r"\\%", s)
        s = LatexNodes2Text(math_mode="verbatim", strict_latex_spaces=True).latex_to_text(s)
    s = re.sub("\x00(\\d+)\x01", lambda m: chr(int(m.group(1))), s)
    return " ".join(s.split())


def _file_paths(value: str) -> list[str]:
    """Поле file: «путь», «описание:путь:тип» (Zotero, JabRef), «:C$\\backslash$:/путь:pdf» (Mendeley); несколько —
    через «;». Путь только записывается: файл не открывается и не читается до «Привязать файлы»."""
    text = value.replace("$\\backslash$", "\\").replace("\\:", ":")
    for word, ch in _WORDS_BACK.items():
        text = text.replace(word, ch)
    text = re.sub(r"\\([&%_#$])", r"\1", text)
    out = []
    for item in text.split(";"):
        item = item.strip()
        if not item:
            continue
        item = re.sub(r":(application/[\w.+-]+|[A-Za-z]{2,5})$", "", item)
        # a description before the path, but not the drive letter of a Windows path (C:\Docs)
        m = re.match(r"^(?:[^:/\\]{2,})?:(?=(?:[A-Za-z]:)?[/\\~])", item)
        if m:
            item = item[m.end():]
        if item and item not in out:
            out.append(item)
    return out


def _read_people(value: str) -> list[dict]:
    from . import names
    out = []
    for text, braced in names.split_and(value):
        if text.strip().lower() == "others":
            continue
        one = names.person(latex(text), braced=braced)
        if one:
            out.append(one)
    return out


def _read_date(year: str, month: str | None, day: str | None = None) -> dict | None:
    from ..zotero import map as zmap
    if not year:
        return None
    if re.fullmatch(r"\d{4}-\d{1,2}(-\d{1,2})?", year):
        return zmap.date(year)
    found = zmap.date(year)
    if found and month and found.get("date-parts") and len(found["date-parts"][0]) == 1 and "raw" not in found:
        m = re.fullmatch(r"\d{1,2}", month.strip())
        n = int(m.group(0)) if m else (MONTHS.index(month.strip().lower()[:3]) + 1
                                       if month.strip().lower()[:3] in MONTHS else 0)
        if 1 <= n <= 12:
            parts = [found["date-parts"][0][0], n]
            if day and day.strip().isdigit() and 1 <= int(day) <= 31:
                parts.append(int(day))
            return {"date-parts": [parts]}
    return found


def to_bib(entry_type: str, fields: dict[str, str]) -> tuple[dict, list[str], list[str]]:
    """(bib карточки, ключевые слова, пути файлов) из полей записи .bib, уже с подставленными строками."""
    f = {k.lower(): v for k, v in fields.items()}
    t = entry_type.lower()
    kind = TYPES.get(t, "document")
    sub = latex(f.get("entrysubtype", "")).strip().lower()
    if t == "misc" and re.fullmatch(r"[a-z][a-z_-]{1,30}", sub or ""):
        kind = sub
    bib: dict = {"type": kind}

    def put(name: str, value) -> None:
        if isinstance(value, str):
            value = latex(value)
        if value not in (None, "", []):
            bib[name] = value
    for role in ("author", "editor", "translator"):
        if f.get(role):
            people = _read_people(f[role])
            if people:
                bib[role] = people
    put("title", f.get("title"))
    put("title-short", f.get("shorttitle"))
    container = f.get("journal") or f.get("journaltitle") or f.get("booktitle")
    put("container-title", container)
    put("volume", f.get("volume"))
    if kind.startswith("article"):
        put("issue", f.get("number") or f.get("issue"))
    else:
        put("issue", f.get("issue"))
        put("number", f.get("number"))
    if f.get("pages"):
        put("page", re.sub(r"\s*-{1,3}\s*|\s*[–—]\s*", "-", latex(f["pages"])))
    publisher = f.get("publisher") or f.get("school") or f.get("institution") or f.get("organization")
    if t == "misc" and not publisher:
        publisher = f.get("howpublished")
    if kind in ("standard", "legislation") and t == "misc" and f.get("howpublished"):
        put("authority", f.get("howpublished"))
        publisher = f.get("publisher")
    put("publisher", publisher)
    put("publisher-place", f.get("address") or f.get("location"))
    put("edition", f.get("edition"))
    put("collection-title", f.get("series"))
    put("genre", f.get("type") if t in ("phdthesis", "mastersthesis", "thesis", "techreport", "report") else None)
    isbns = [x for x in re.split(r"[\s,;]+", latex(f.get("isbn", ""))) if x]
    if isbns:
        bib["ISBN"] = isbns if len(isbns) > 1 else isbns[0]
    put("ISSN", f.get("issn"))
    if f.get("doi"):
        doi = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:)", "", f["doi"].strip(), flags=re.I)
        bib["DOI"] = doi
    if f.get("url"):
        bib["URL"] = f["url"].strip()
    if (f.get("archiveprefix") or f.get("eprinttype") or "").lower() == "arxiv" and f.get("eprint"):
        bib["arxiv"] = f["eprint"].strip()
    issued = _read_date(latex(f.get("date") or f.get("year") or ""), f.get("month"), f.get("day"))
    if issued:
        bib["issued"] = issued
    accessed = _read_date(latex(f.get("urldate", "")), None)
    if accessed:
        bib["accessed"] = accessed
    put("abstract", f.get("abstract"))
    lang = latex(f.get("langid") or f.get("language") or "").strip().lower()
    if lang:
        code = _LANG_BACK.get(lang) or (lang[:2] if re.fullmatch(r"[a-z]{2}([-_][a-z]+)?", lang) else None)
        if code:
            bib["language"] = code
    if "language" not in bib:
        from ..zotero import map as zmap
        found = zmap._language({"title": bib.get("title") or ""})
        if found:
            bib["language"] = found
    # the designation the export put before a standard's title goes back to its field (8.1)
    number = bib.get("number")
    if kind in ("standard", "legislation", "patent") and number and str(bib.get("title", "")).startswith(number + " "):
        bib["title"] = bib["title"][len(number) + 1:]
    words = ",".join(f.get(k, "") for k in ("keywords", "mendeley-tags"))
    tags = [x.strip() for x in re.split(r"[;,]", latex(words)) if x.strip()]
    paths = _file_paths(f["file"]) if f.get("file") else []
    return bib, list(dict.fromkeys(tags)), paths


def read(text: str, *, deadline: float | None = None, max_entries: int = 20000) -> dict:
    """Записи файла .bib: {entries: [{line, key, bib, tags, files, raw}], unread: [{line, reason}]}. Сломанная
    запись названа строкой; остальные читаются. deadline — time.monotonic(), после которого чтение прерывается
    (TimeoutError)."""
    import logging
    import time

    import bibtexparser
    from bibtexparser import model

    logging.getLogger("bibtexparser").setLevel(logging.ERROR)
    library = bibtexparser.parse_string(text, parse_stack=[])
    strings: dict[str, str | None] = {}
    entries: list[dict] = []
    unread: list[dict] = []
    for block in library.blocks:
        if deadline is not None and time.monotonic() > deadline:
            raise TimeoutError("the file takes too long to read")
        line = (block.start_line or 0) + 1
        if isinstance(block, model.ParsingFailedBlock):
            if not str(block.raw or "").lstrip().lower().startswith(("@comment", "@preamble")):
                unread.append({"line": line, "reason": "broken"})
            continue
        if isinstance(block, model.String):
            try:
                strings[str(block.key).lower()] = _value(str(block.value), strings)
            except Unread:
                strings[str(block.key).lower()] = None
                unread.append({"line": line, "reason": "too_long"})
            continue
        if not isinstance(block, model.Entry):
            continue
        if len(entries) >= max_entries:
            unread.append({"line": line, "reason": "too_many"})
            continue
        try:
            fields = {fd.key: _value(str(fd.value), strings) for fd in block.fields}
            bib, tags, paths = to_bib(block.entry_type, fields)
        except Unread as e:
            unread.append({"line": line, "reason": str(e) or "broken"})
            continue
        except Exception:                               # noqa: BLE001 — одна запись не держит остальные
            unread.append({"line": line, "reason": "broken"})
            continue
        if not bib.get("title") and not bib.get("author") and not bib.get("DOI"):
            unread.append({"line": line, "reason": "empty"})
            continue
        if citekeys.valid(block.key):
            bib["citation-key"] = block.key
        entries.append({"line": line, "key": block.key, "bib": bib, "tags": tags, "files": paths,
                        "raw": str(block.raw)})
    return {"entries": entries, "unread": unread}
