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
    if _text(bib.get("DOI")):
        fields.append(("doi", _link(_text(bib.get("DOI")))))
    if _text(bib.get("URL")):
        fields.append(("url", _link(_text(bib.get("URL")))))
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
    taken: set[str] = set()
    out = []
    for card in cards:
        bib = card.get("bib") or {}
        key = card.get("key") if citekeys.valid(card.get("key")) else None
        key = key if key and key not in taken else citekeys.make(bib, taken)
        taken.add(key)
        entry, fields = entry_fields(bib, (paths or {}).get(card.get("id")))
        body = ",\n".join(f"  {name} = {value if name == 'month' else '{' + value + '}'}" for name, value in fields)
        out.append(f"@{entry}{{{key},\n{body}\n}}\n" if body else f"@{entry}{{{key}\n}}\n")
    return "\n".join(out)
