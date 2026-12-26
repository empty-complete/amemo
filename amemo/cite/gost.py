"""Свой форматтер ГОСТ в трёх редакциях (литература, 8.4): строка списка из карточки (bib, CSL-JSON).

- «2018» — ГОСТ Р 7.0.100-2018, список: области через «. – », место полностью, в конце вид содержания «Текст :
  непосредственный» или «Текст : электронный», DOI и ISBN.
- «2003» — ГОСТ 7.1-2003, диссертация: области через «. – », Москва и Санкт-Петербург сокращены («М.», «СПб.»),
  у сайта «[Электронный ресурс]» и «Режим доступа», ISBN без DOI.
- «2008» — ГОСТ Р 7.0.5-2008, статья: области через «. » без тире, в заголовке фамилия без запятой, место сокращено,
  ISBN и DOI не печатаются, у одного автора сведений после «/» нет.

Авторы (все три): один–три — заголовок по первому; четыре — описание с названия, после «/» все четыре; пять и
больше — первые три и «[и др.]». В «2008» при четырёх и больше после «/» первый и «[и др.]».
Слова («С.» или «P.», «Т.» или «Vol.», «[и др.]» или «[et al.]») — по языку каждой карточки: русский, украинский и
белорусский — русские слова, любой другой — английские. «По алфавиту» — сначала кириллица, потом латиница.
"""
from __future__ import annotations

import re
import unicodedata

from .rich import Rich

EDITIONS = ("2018", "2003", "2008")
RULES_DATE = "2026-12-26"           # дата правил форматтера: её показывает таблица «Стили»

WORDS = {
    "ru": {"pages": "с.", "page": "С.", "vol": "Т.", "no": "№", "num": "№", "etal": "[и др.]", "ed": "изд.",
           "accessed": "дата обращения", "direct": "Текст : непосредственный", "electronic": "Текст : электронный",
           "eres": "[Электронный ресурс]", "mode": "Режим доступа", "site": "[сайт]", "patent": "Патент",
           "art": "Ст.", "publ": "опубл.", "red": "ред.", "dep": "Деп. в", "of": "от", "untitled": "[Без названия]"},
    "en": {"pages": "p.", "page": "P.", "vol": "Vol.", "no": "no.", "num": "No.", "etal": "[et al.]", "ed": "ed.",
           "accessed": "accessed", "direct": "Text : unmediated", "electronic": "Text : electronic",
           "eres": "[Electronic resource]", "mode": "Access mode", "site": "[website]", "patent": "Patent",
           "art": "Art.", "publ": "publ.", "red": "ed. by", "dep": "Dep. in", "of": "of", "untitled": "[Untitled]"},
}
SHORT_PLACES = {"Москва": "М.", "Санкт-Петербург": "СПб.", "Ленинград": "Л.", "Moscow": "Moscow"}
ANALYTIC = ("article", "article-journal", "article-magazine", "article-newspaper", "review", "review-book",
            "entry", "entry-dictionary", "entry-encyclopedia")
IN_BOOK = ("chapter", "paper-conference")


def _edition(edition: str) -> str:
    code = str(edition).removeprefix("gost-")
    if code not in EDITIONS:
        raise ValueError(f"edition {edition!r}: one of {', '.join(EDITIONS)}")
    return code


def _t(value) -> str:
    return " ".join(str(value).split()) if isinstance(value, (str, int, float)) and value is not None else ""


def lang_of(bib: dict) -> str:
    lang = _t(bib.get("language")).lower()[:2]
    return "ru" if lang in ("ru", "uk", "be", "") else "en"


# --- имена ---

def initials(given: str) -> str:
    out = []
    for token in re.split(r"[\s.]+", given or ""):
        if not token:
            continue
        out.append(".-".join(p[0].upper() for p in token.split("-") if p) + ".")
    return " ".join(out)


def _family(p: dict) -> str:
    particle = _t(p.get("non-dropping-particle"))
    return " ".join(x for x in (particle, _t(p.get("family"))) if x)


def heading(p: dict, code: str) -> str:
    if _t(p.get("literal")) and not _t(p.get("family")):
        return _t(p["literal"])
    ini = initials(_t(p.get("given")))
    if not ini:
        return _family(p)
    return f"{_family(p)}{' ' if code == '2008' else ', '}{ini}"


def responsible(p: dict) -> str:
    if _t(p.get("literal")) and not _t(p.get("family")):
        return _t(p["literal"])
    return " ".join(x for x in (initials(_t(p.get("given"))), _family(p)) if x)


def _people(bib: dict, name: str) -> list[dict]:
    return [p for p in bib.get(name) or [] if isinstance(p, dict) and (_t(p.get("family")) or _t(p.get("literal")))]


# --- значения ---

def _parts(value) -> list[int]:
    if isinstance(value, dict):
        parts = value.get("date-parts") or []
        if parts and parts[0]:
            try:
                return [int(x) for x in parts[0][:3]]
            except (TypeError, ValueError):
                return []
        raw = _t(value.get("raw"))
    else:
        raw = _t(value)
    return _typed(raw)


def _typed(raw: str) -> list[int]:
    """Date parts of a date typed by hand: 2020-05-12, 12.05.2020, 05.2020, else the first year (2020 г., 2020–2021)."""
    m = re.match(r"(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?(?!\d)", raw)
    if m:
        parts = [int(x) for x in m.groups() if x]
    elif m := re.fullmatch(r"(?:(\d{1,2})\.)?(\d{1,2})\.(\d{4})(?:\s*г\.?)?", raw):
        parts = [int(m[3]), int(m[2])] + ([int(m[1])] if m[1] else [])
    else:
        m = re.search(r"(?<!\d)(\d{4})(?!\d)", raw)
        return [int(m[1])] if m else []
    if len(parts) > 1 and not 1 <= parts[1] <= 12 or len(parts) > 2 and not 1 <= parts[2] <= 31:
        return parts[:1]
    return parts


def date_parts(value) -> dict | None:
    """A date of a card as CSL date-parts, for citeproc, which reads no raw; None when no year can be read."""
    parts = _parts(value)
    return {"date-parts": [parts]} if parts else None


def year(value) -> str:
    parts = _parts(value)
    return str(parts[0]) if parts else ""


def dmy(value) -> str:
    parts = _parts(value)
    if len(parts) == 3:
        return f"{parts[2]:02d}.{parts[1]:02d}.{parts[0]}"
    if len(parts) == 2:
        return f"{parts[1]:02d}.{parts[0]}"
    return str(parts[0]) if parts else ""


def _ordinal(n: int) -> str:
    if 10 <= n % 100 <= 20:
        return f"{n}th"
    return f"{n}{ {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th') }"


def _edition_text(value, lang: str) -> str:
    text = _t(value)
    if not text:
        return ""
    if text.isdigit():
        return f"{text}-е изд." if lang == "ru" else f"{_ordinal(int(text))} ed."
    return text


def _title(value) -> str:
    text = _t(value).rstrip(".")
    return re.sub(r"\s*:\s+", " : ", text)


def _range(value) -> str:
    return re.sub(r"\s*[-‐‑‒–—]+\s*", "–", _t(value))


def _place(value, code: str) -> str:
    text = _t(value)
    return SHORT_PLACES.get(text, text) if code != "2018" else text


def _publication(bib: dict, code: str, *, publisher: bool = True) -> str:
    place, who, when = _place(bib.get("publisher-place"), code), _t(bib.get("publisher")) if publisher else "", \
        year(bib.get("issued"))
    head = " : ".join(x for x in (place, who) if x)
    return ", ".join(x for x in (head, when) if x)


# --- строка ---

def _join(areas: list[str], sep: str) -> str:
    out = ""
    for area in (a for a in areas if a):
        if not out:
            out = area
        elif out.endswith(".") and sep.startswith("."):
            out += sep[1:] + area
        else:
            out += sep + area
    if out and not out.endswith((".", "!", "?")):
        out += "."
    return out


def _authors(bib: dict, code: str, w: dict, *, use_heading: bool = True) -> tuple[str, str]:
    """(заголовок, сведения после «/»)."""
    people = _people(bib, "author")
    n = len(people)
    if n == 0:
        return "", ""
    head = heading(people[0], code) if use_heading and n <= 3 else ""
    if code == "2008":
        if n >= 4:
            return head, f"{responsible(people[0])} {w['etal']}"
        return head, ("" if n == 1 and head else ", ".join(responsible(p) for p in people))
    if n >= 5:
        return head, ", ".join(responsible(p) for p in people[:3]) + f" {w['etal']}"
    return head, ", ".join(responsible(p) for p in people)


def _editors(bib: dict, w: dict) -> str:
    eds = _people(bib, "editor")
    return f"{w['red']} " + ", ".join(responsible(p) for p in eds) if eds else ""


def _first(head: str, title: str, *, other: list[str] = (), gmd: str = "", resp: list[str] = ()) -> str:
    text = title
    if gmd:
        text += f" {gmd}"
    for o in other:
        if o:
            text += f" : {o}"
    resp = [r for r in resp if r]
    if resp:
        text += " / " + " ; ".join(resp)
    return f"{head} {text}" if head else text


def _volume_issue(bib: dict, w: dict) -> str:
    vol, issue = _t(bib.get("volume")), _t(bib.get("issue"))
    out = []
    if vol:
        out.append(f"{w['vol']} {vol}")
    if issue:
        out.append(f"{w['no']} {issue}")
    return ", ".join(out)


def line(card: dict, edition: str) -> Rich:
    """Строка списка карточки по редакции «2018», «2003» или «2008» (или «gost-2018» и т. д.)."""
    code = _edition(edition)
    bib = card.get("bib") if isinstance(card.get("bib"), dict) else card
    lang = lang_of(bib)
    w = WORDS[lang]
    sep = ". " if code == "2008" else ". – "
    kind = bib.get("type") or "document"
    title = _title(bib.get("title")) or w["untitled"]
    url, doi = _t(bib.get("URL")), _t(bib.get("DOI"))
    head, resp = _authors(bib, code, w, use_heading=kind not in ("patent", "standard", "legislation"))
    electronic = kind == "webpage"
    gmd = w["eres"] if electronic and code != "2018" else ""
    tail: list[str] = []
    if code == "2018" and doi:
        tail.append(f"DOI: {doi}")
    if code == "2018":
        tail.append(w["electronic"] if electronic else w["direct"])
    pages_total = f"{_t(bib.get('number-of-pages'))} {w['pages']}" if _t(bib.get("number-of-pages")) else ""
    page = f"{w['page']} {_range(bib.get('page'))}" if _t(bib.get("page")) else ""
    isbn = f"ISBN {_t(bib.get('ISBN'))}" if _t(bib.get("ISBN")) and code != "2008" else ""

    if kind in ANALYTIC and _t(bib.get("container-title")):
        first = _first(head, title, gmd=gmd, resp=[resp]) + f" // {_title(bib.get('container-title'))}"
        areas = [first, year(bib.get("issued")), _volume_issue(bib, w), page]
    elif kind in IN_BOOK and _t(bib.get("container-title")):
        container = _title(bib.get("container-title"))
        eds = _editors(bib, w)
        first = _first(head, title, resp=[resp]) + f" // {container}" + (f" / {eds}" if eds else "")
        areas = [first, _publication(bib, code), _volume_issue(bib, w), page]
    elif kind == "standard":
        number = _t(bib.get("number"))
        name = f"{number}. {title}" if number else title
        areas = [_first("", name, other=[_t(bib.get("genre"))], gmd=gmd),
                 _publication(bib, code), pages_total]
    elif kind == "legislation":
        number, when = _t(bib.get("number")), dmy(bib.get("issued"))
        genre = " ".join(x for x in (_t(bib.get("genre")), f"{w['num']} {number}" if number else "",
                                     f"{w['of']} {when}" if when else "") if x)
        first = _first("", title, other=[genre], gmd=gmd)
        if _t(bib.get("container-title")):
            section = f"{w['art']} {_t(bib.get('section'))}" if _t(bib.get("section")) else ""
            areas = [first + f" // {_title(bib.get('container-title'))}", year(bib.get("issued")),
                     f"{w['no']} {_t(bib.get('issue'))}" if _t(bib.get("issue")) else "", section]
        else:
            areas = [first, _publication(bib, code), pages_total]
    elif kind == "patent":
        number, authority = _t(bib.get("number")), _t(bib.get("authority"))
        lead = " ".join(x for x in (w["patent"], f"{w['num']} {number}" if number else "", authority) if x)
        publ = f"{w['publ']} {dmy(bib.get('issued'))}" if year(bib.get("issued")) else ""
        areas = [f"{lead}. " + _first("", title, other=[publ], resp=[resp]), pages_total]
    elif kind == "thesis":
        first = _first(head, title, other=[_t(bib.get("genre"))], resp=[resp, _t(bib.get("publisher"))])
        areas = [first, _publication(bib, code, publisher=False), pages_total]
    elif kind == "webpage":
        site = _title(bib.get("container-title"))
        first = _first("", title, other=[w["site"] if code == "2018" else ""], gmd=gmd, resp=[resp])
        if site and site != title:
            first += f" // {site}"
        when = dmy(bib.get("accessed"))
        seen = f" ({w['accessed']}: {when})" if when else ""
        address = (f"{w['mode']}: {url}{seen}" if code == "2003" else f"URL: {url}{seen}") if url else ""
        areas = [first, year(bib.get("issued")), address]
    elif kind == "manuscript" and _t(bib.get("archive")):
        first = _first(head, title, resp=[resp, _t(bib.get("publisher"))])
        number, when = _t(bib.get("number")), dmy(bib.get("issued"))
        dep = " ".join(x for x in (f"{w['dep']} {_t(bib.get('archive'))}", when) if x) + \
            (f", {w['num']} {number}" if number else "")
        areas = [first, _publication(bib, code, publisher=False), pages_total, dep]
    else:
        vol = _t(bib.get("volume"))
        name = f"{title}. {w['vol']} {vol}" if vol and kind not in ANALYTIC else title
        first = _first(head, name, other=[_t(bib.get("genre")) if kind == "report" else ""], gmd=gmd,
                       resp=[resp, _editors(bib, w)])
        number = _t(bib.get("number")) if kind == "report" else ""
        areas = [first, _edition_text(bib.get("edition"), lang), _publication(bib, code), pages_total,
                 f"{w['no']} {number}" if number else "", isbn]
        if url:
            when = dmy(bib.get("accessed"))
            areas.append(f"URL: {url}" + (f" ({w['accessed']}: {when})" if when else ""))
    text = _join(areas + tail, sep)
    out = Rich()
    if url and url in text:
        before, after = text.split(url, 1)
        return out.add(before).add(url, "url").add(after)
    return out.add(text)


def _script(text: str) -> int:
    for ch in text:
        if ch.isalpha():
            name = unicodedata.name(ch, "")
            return 0 if "CYRILLIC" in name else 1 if "LATIN" in name else 2
    return 3


def sort_key(text: str) -> tuple:
    return _script(text), text.casefold()


def order(cards: list[dict], how: str = "cited", edition: str = "2018") -> list[dict]:
    """«cited» — порядок цитирования (как дан); «alpha» — по алфавиту строки: кириллица, потом латиница."""
    if how == "cited":
        return list(cards)
    if how != "alpha":
        raise ValueError(f"order {how!r}: cited or alpha")
    return sorted(cards, key=lambda c: sort_key(line(c, edition).text()))
