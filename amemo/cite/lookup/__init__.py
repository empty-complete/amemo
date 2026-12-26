"""«В сети» (литература, раздел 5.6, lit-28): данные работы по DOI, номеру arXiv, ISBN или названию — только по
нажатию человека.

route — кому уйдёт карточка, первое подходящее: DOI — doi.org (и его реестр), номер arXiv — arXiv, ISBN —
OpenLibrary, иначе название — поиск Crossref. DOI без ответа не превращается в запрос по названию: для него нужно
новое нажатие. plan — по строке на получателя для набора, без сети. look — один запрос одной карточки: ответ
сравнивается с первой страницей (rapidfuzz); одно уверенное совпадение отмечено, иначе до трёх кандидатов, ни один
не выбран. changes — что ответ пишет в карточку: русской карточке ответ латиницей идёт в bib_en, bib не трогается;
ответ-контейнер (книга, журнал) для файла в несколько страниц — поля контейнера, а не карточка.

Запрос несёт имя amemo/<версия> и не несёт адреса почты. Сеть — через get(url, headers) -> (статус, тело): в тестах
записанные ответы (tests/fixtures/lookup). Ни одна функция модуля не зовёт сеть сама по себе: её зовут адреса
/documents/lookup и работа lookup, которые начинаются только с нажатия «Искать»."""
from __future__ import annotations

import http.client
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable

from rapidfuzz import fuzz

from ... import __version__, cards

USER_AGENT = f"amemo/{__version__}"
TIMEOUT = 15.0
MAX_BODY = 4 * 1024 * 1024
SURE = 90                      # порог уверенного совпадения названия с первой страницей
CANDIDATES = 3
SHORT_FILE = 60                # страниц: файл «в несколько страниц» для ответа-контейнера
RECIPIENTS = ("doi", "arxiv", "isbn", "title")

Get = Callable[[str, dict], tuple[int, bytes]]


class Offline(Exception):
    """Нет связи: адрес не найден, соединение оборвано, тайм-аут."""


DEADLINE = 30.0                # секунд на весь ответ: TIMEOUT — только на одно чтение сокета


class _Redirect(urllib.request.HTTPRedirectHandler):
    """Переходы только на https и не больше пяти; тело ответа-перехода не читается: оно может быть бесконечным."""

    max_redirections = 5

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).scheme != "https":
            raise Offline(f"a redirect away from https: {newurl}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)

    def http_error_302(self, req, fp, code, msg, headers):
        fp.read = lambda *args: b""      # the standard handler reads the whole body before it follows
        return super().http_error_302(req, fp, code, msg, headers)

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


OPENER = urllib.request.build_opener(_Redirect)


def open_read(request, *, limit: int, seconds: float, timeout: float) -> tuple[int, bytes, str | None]:
    """(статус, тело не длиннее limit, Content-Length): тело читается кусками против одного срока на весь ответ,
    так что сервер, который шлёт по байту, не держит запрос часами. Срок вышел — Offline."""
    deadline = time.monotonic() + seconds
    with OPENER.open(request, timeout=timeout) as response:
        chunks, size = [], 0
        while size < limit:
            if time.monotonic() > deadline:
                raise Offline("the answer took too long")
            part = response.read1(min(1 << 16, limit - size))
            if not part:
                break
            chunks.append(part)
            size += len(part)
        return response.status, b"".join(chunks), response.headers.get("Content-Length")


def http_get(url: str, headers: dict) -> tuple[int, bytes]:
    """GET без токенов и без адреса почты: (статус, тело). 4xx и 5xx — ответ, а не сбой; сбой сети — Offline."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **headers})
    try:
        status, body, _ = open_read(request, limit=MAX_BODY, seconds=DEADLINE, timeout=TIMEOUT)
        return status, body
    except urllib.error.HTTPError as e:
        return e.code, b""
    except (OSError, ValueError, http.client.HTTPException) as e:    # URLError, тайм-аут, обрыв
        raise Offline(str(getattr(e, "reason", None) or e)) from None


# --- темп: не больше 3 запросов в секунду; arXiv — один в 3 секунды; OpenLibrary и поиск Crossref — один в секунду

GAPS = {"doi": 1 / 3, "arxiv": 3.0, "isbn": 1.0, "title": 1.0, "all": 1 / 3}


class Pacer:
    """Паузы между запросами одной службы (5.6, пункт 8). sleep и clock подменяются в тестах."""

    def __init__(self, sleep=time.sleep, clock=time.monotonic):
        self.sleep, self.clock = sleep, clock
        self.last: dict[str, float] = {}
        self.lock = threading.Lock()

    def wait(self, to: str) -> None:
        with self.lock:
            now = self.clock()
            ready = max(self.last.get(to, -1e9) + GAPS[to], self.last.get("all", -1e9) + GAPS["all"])
            if ready > now:
                self.sleep(ready - now)
                now = ready
            self.last[to] = self.last["all"] = now


PACER = Pacer()


# --- кому уйдёт карточка ---

_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")      # jsonb PostgreSQL не примет NUL и одинокую половину пары


def _text(value) -> str:
    return " ".join(_UNSTORABLE.sub("", str(value)).split()) if isinstance(value, (str, int, float)) else ""


def route(bib: dict) -> tuple[str, str] | None:
    """(получатель, что уйдёт) или None — уйти нечему, кнопка выключена."""
    bib = bib or {}
    value = cards.doi(bib.get("DOI"))
    if value:
        return "doi", value
    value = cards.arxiv(bib.get("arxiv")) or cards.arxiv(bib.get("number"))
    if value:
        return "arxiv", value
    for raw in bib.get("ISBN") if isinstance(bib.get("ISBN"), list) else [bib.get("ISBN")]:
        value = cards.isbn13(raw)
        if value:
            return "isbn", value
    title = _text(bib.get("title"))
    if len(title) >= 3:
        return "title", title[:300]
    return None


def plan(bibs: list[dict]) -> list[dict]:
    """По строке на получателя: [{"to", "count"}]; получателя, к которому не уйдёт ничего, нет в списке."""
    counts = dict.fromkeys(RECIPIENTS, 0)
    for bib in bibs:
        got = route(bib)
        if got:
            counts[got[0]] += 1
    return [{"to": to, "count": n} for to, n in counts.items() if n]


# --- ответ: приведение к CSL ---

TYPES = {"journal-article": "article-journal", "book-chapter": "chapter", "proceedings-article": "paper-conference",
         "posted-content": "article", "edited-book": "book", "monograph": "book", "reference-book": "book",
         "book-set": "book", "dissertation": "thesis", "journal": "periodical", "proceedings": "book",
         "book-section": "chapter", "book-part": "chapter", "reference-entry": "entry", "peer-review": "review",
         "component": "document", "other": "document", "report-component": "report", "journal-issue": "periodical",
         "journal-volume": "periodical", "report-series": "report", "book-series": "book", "book-track": "chapter"}
CONTAINERS = {"book", "periodical", "collection"}
TEXT_FIELDS = ("title", "title-short", "container-title", "collection-title", "publisher", "publisher-place",
               "event-title", "event-place")
FIELDS = (*TEXT_FIELDS, "type", "author", "editor", "translator", "volume", "issue", "page", "number-of-pages",
          "edition", "issued", "number", "DOI", "ISBN", "ISSN", "URL", "language", "arxiv")


def _first(value):
    if isinstance(value, list):
        value = next((v for v in value if _text(v)), None)
    return _text(value) or None


def _names(value) -> list[dict]:
    out = []
    for who in value or []:
        if not isinstance(who, dict):
            continue
        one = {k: _text(who[k]) for k in ("family", "given", "literal") if _text(who.get(k))}
        if not one and _text(who.get("name")):
            one = {"literal": _text(who["name"])}
        if one:
            out.append(one)
    return out


def _date(value) -> dict | None:
    if isinstance(value, dict):
        parts = value.get("date-parts")
        if isinstance(parts, list) and parts and isinstance(parts[0], list) and parts[0] \
                and all(isinstance(p, int) for p in parts[0]):
            return {"date-parts": [parts[0][:3]]}
        if _text(value.get("raw")):
            return {"raw": _text(value["raw"])}
    return None


def clean(raw: dict) -> dict:
    """Ответ службы (CSL-JSON doi.org или работа Crossref) → поля bib: только переменные CSL, без аннотации (её права
    у издателя), без ссылок и счётчиков."""
    out: dict = {}
    kind = _text(raw.get("type")).lower()
    out["type"] = TYPES.get(kind, kind or "document")
    for name in TEXT_FIELDS:
        value = _first(raw.get(name))
        if value:
            out[name] = value
    subtitle = _first(raw.get("subtitle"))
    if subtitle and out.get("title") and subtitle.lower() not in out["title"].lower():
        out["title"] = f"{out['title']}: {subtitle}"
    for name in ("author", "editor", "translator"):
        names = _names(raw.get(name))
        if names:
            out[name] = names
    for name in ("volume", "issue", "page", "number-of-pages", "edition", "number", "URL", "language"):
        value = _first(raw.get(name))
        if value:
            out[name] = value
    issued = _date(raw.get("issued")) or _date(raw.get("published-print")) or _date(raw.get("published-online"))
    if issued:
        out["issued"] = issued
    doi = cards.doi(_text(raw.get("DOI")))
    if doi:
        out["DOI"] = doi
    isbn = [v for v in (raw.get("ISBN") if isinstance(raw.get("ISBN"), list) else [raw.get("ISBN")]) if _text(v)]
    if isbn:
        out["ISBN"] = isbn[0] if len(isbn) == 1 else [_text(v) for v in isbn]
    arxiv = cards.arxiv(raw.get("arxiv"))
    if arxiv:
        out["arxiv"] = arxiv
    issn = _first(raw.get("ISSN"))
    if issn:
        out["ISSN"] = issn
    return out


def flags(raw: dict) -> dict:
    """Что ещё сказал реестр: отозвана ли работа (updated-by с видом retraction) и связи препринта."""
    out: dict = {}
    for update in raw.get("updated-by") or []:
        if isinstance(update, dict) and _text(update.get("type")).lower() == "retraction":
            out["retracted"] = cards.doi(_text(update.get("DOI"))) or ""
            break
    related = []
    relation = raw.get("relation") if isinstance(raw.get("relation"), dict) else {}
    for rel in ("is-preprint-of", "has-preprint"):
        for item in relation.get(rel) or []:
            if isinstance(item, dict) and _text(item.get("id-type")).lower() == "doi" \
                    and cards.doi(_text(item.get("id"))):
                related.append({"rel": rel, "DOI": cards.doi(_text(item.get("id")))})
    if related:
        out["related"] = related
    return out


# --- сравнение с первой страницей ---

def _norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").lower()
    text = re.sub(r"-\s*\n\s*", "", text)
    return " ".join(re.sub(r"[^\w\s]", " ", text).split())


def score(title: str | None, against: str | None) -> int | None:
    """Насколько название ответа стоит на первой странице: 0–100; None — сравнивать не с чем."""
    if not against or not _norm(against) or not title or not _norm(title):
        return None
    return int(round(fuzz.partial_ratio(_norm(title), _norm(against)[:4000])))


def compare(found: list[dict], against: str | None) -> list[dict]:
    """Кандидаты по убыванию совпадения; sure — у единственного кандидата не ниже порога. Сравнивать не с чем —
    кандидаты показываются все, ни один не выбран (П5.25)."""
    scored = [{**c, "score": score(c["csl"].get("title"), against)} for c in found[:CANDIDATES]]
    scored.sort(key=lambda c: -(c["score"] or 0))
    high = [c for c in scored if c["score"] is not None and c["score"] >= SURE]
    for c in scored:
        c["sure"] = len(high) == 1 and c is high[0]
    return scored


# --- что ответ пишет в карточку ---

_CYR = re.compile(r"[А-Яа-яЁё]")


def russian(bib: dict) -> bool:
    lang = _text(bib.get("language")).lower()
    if lang:
        return lang.startswith("ru")
    return bool(_CYR.search(_text(bib.get("title"))))


def latin(csl: dict) -> bool:
    title = _text(csl.get("title"))
    return bool(title) and not _CYR.search(title)


def as_container(csl: dict, pages: int | None) -> bool:
    """doi.org ответил книгой, сборником или журналом для файла в несколько страниц (5.6, пункт 5)."""
    return csl.get("type") in CONTAINERS and pages is not None and 0 < pages <= SHORT_FILE


def _same_work(bib: dict, csl: dict) -> bool:
    """The answer is the card's own work, not its container: the card is already a book or journal, or its own title
    is the answer's title. The first page alone does not decide: a chapter often prints the title of its book."""
    if bib.get("type") in CONTAINERS:
        return True
    found = score(csl.get("title"), _text(bib.get("title")))
    return found is not None and found >= SURE and len(_norm(_text(bib.get("title")))) >= len(_norm(csl["title"])) // 2


def container_changes(csl: dict) -> dict:
    """Ответ-контейнер → поля контейнера главы или статьи. DOI, ISBN тома на части не ставятся: это ключ контейнера
    (5.8), а не работы."""
    out: dict = {}
    if csl.get("title"):
        out["container-title"] = csl["title"]
    for name in ("publisher", "publisher-place", "issued", "volume", "edition", "collection-title"):
        if csl.get(name):
            out[name] = csl[name]
    if csl.get("type") == "book" and csl.get("author") and not csl.get("editor"):
        out["editor"] = csl["author"]
    elif csl.get("editor"):
        out["editor"] = csl["editor"]
    if csl.get("type") == "periodical" and csl.get("ISSN"):
        out["ISSN"] = csl["ISSN"]
    return out


def changes(bib: dict, candidate: dict, pages: int | None) -> tuple[dict, dict]:
    """(заплатка bib, заплатка bib_en) для принятого кандидата. Пометка «Отозвана» — bib.status всегда в bib."""
    csl = candidate["csl"]
    patch = container_changes(csl) if candidate.get("as") == "container" else \
        {k: v for k, v in csl.items() if k in FIELDS}
    if candidate.get("as") == "container":
        if (bib.get("type") or "document") == "document":
            patch["type"] = "article-journal" if csl.get("type") == "periodical" else "chapter"
    elif (bib.get("type") or "document") != "document" and patch.get("type") == "document":
        patch.pop("type")
    status = {"status": "retracted"} if "retracted" in candidate else {}
    if russian(bib) and latin(csl):
        return status, {k: v for k, v in patch.items() if k != "type"}
    return {**patch, **status}, {}


def line(csl: dict) -> str:
    """Готовая строка ссылки для «Верно» и «Не то»: авторы, название, где вышло, год."""
    def name(who: dict) -> str:
        if who.get("literal"):
            return who["literal"]
        given = "".join(part[0] + "." for part in who.get("given", "").replace("-", " ").split() if part)
        return " ".join(x for x in (who.get("family", ""), given) if x)
    authors = [name(w) for w in csl.get("author") or csl.get("editor") or []]
    who = ", ".join(authors[:3]) + (" et al." if len(authors) > 3 else "")
    year = ""
    issued = csl.get("issued") or {}
    if issued.get("date-parts"):
        year = str(issued["date-parts"][0][0])
    elif issued.get("raw"):
        year = issued["raw"][:4]
    where = csl.get("container-title") or csl.get("publisher") or ""
    parts = [p for p in (who, csl.get("title") or "", where, year) if p]
    return ". ".join(p.rstrip(".") for p in parts) + ("." if parts else "")


# --- один запрос ---

def adapter(to: str):
    from . import arxiv, crossref, doi, openlibrary
    return {"doi": doi.fetch, "arxiv": arxiv.fetch, "isbn": openlibrary.fetch, "title": crossref.search}[to]


def look(bib: dict, *, first_page: str | None, pages: int | None, title_by: str | None = None,
         get: Get = http_get, pacer: Pacer | None = None) -> dict:
    """Один запрос одной карточки к одному получателю. Итог: state found | nothing | busy | offline, to, candidates
    (csl, line, score, sure, as, retracted, related). Сбой ничего не повторяет: человек нажимает ещё раз."""
    got = route(bib)
    if got is None:
        return {"state": "nothing", "to": None, "candidates": []}
    to, value = got
    (pacer or PACER).wait(to)
    try:
        state, raws = adapter(to)(value, get)
    except Offline:
        return {"state": "offline", "to": to, "candidates": []}
    if state != "found" or not raws:
        return {"state": "busy" if state == "busy" else "nothing", "to": to, "candidates": []}
    found = []
    for raw in raws[:CANDIDATES]:
        csl = clean(raw)
        if not csl.get("title"):
            continue
        one = {"csl": csl, "line": line(csl), **flags(raw)}
        if to == "doi" and as_container(csl, pages) and not _same_work(bib, csl):
            one["as"] = "container"
        found.append(one)
    if not found:
        return {"state": "nothing", "to": to, "candidates": []}
    against = first_page
    if not against and cards.rank(title_by) == 0:          # без первой страницы — название, которое набрал человек
        against = _text(bib.get("title"))
    candidates = compare(found, against)
    for c in candidates:
        if c.get("as") == "container":
            c["sure"] = False              # the line is the book or journal of the document: never one press
    return {"state": "found", "to": to, "candidates": candidates}
