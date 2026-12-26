"""Уровень 2 автопроверки — привязка к источнику (спецификация подпроекта 3, разд. 4).

Источники каждой записи пачки, разобранной уровнем 1:
1. разбор — путь → объект и версия (objects.resolve_sources по одному пути: одна ошибка не прячет другие; путь
   разбирается один раз на пакет, и ошибка по нему повторяется у каждого источника с этим путём);
   у источника с object проверяются версия и digest;
2. место — селекторы с цепочкой refined_by дают ожидаемую страницу, диапазон, локатор, лист и цитату (place);
   сверка — sources.judge по тексту версии (objects.extraction, кэш по digest); страницы скана, распознанные
   OCR, сверяются как остальные, с отметкой info quote_ocr и мягче по нечёткости; скан, который нечем распознать
   (нет языковых данных tesseract), — no_text или quote_not_found с объяснением;
3. числа атома ищутся во фрагментах — страницах, где сверка нашла место, и страницах диапазона селектора page;
4. редакция — если у источника атома её нет, а версия его объекта — источник ровно одной текущей редакции (атома
   вида edition или атома с edition_of), она подставляется в тело.

Строгость сверки задаёт вид записи своими правилами (спецификация objects-as-atoms, разд. 2.2): у вида, чьи шаблоны
требуют источник (has_source), — всё сказанное выше. У вида, где источник не обязателен (шаблон object: проект,
документ, редакция, …), ошибки разбора, версии и digest — violation, замечания о цитате и месте — warning; правила PDF,
сверка чисел и подстановка редакции не применяются, а источник без цитаты и места (сам файл документа) не сверяется.

Итоги возвращаются по меткам записей, в базу уровень 2 их не пишет — это делает запись пакета. У строгой записи итоги
fuzzy и not_found здесь тоже есть, но в строки source они не попадут: такой пакет отклоняется по violation.
У нестрогой fuzzy и not_found записываются вместе с предупреждением. Объекты при разборе путей пишутся сразу
(так устроен objects: копия файла — содержимое, а не утверждение). Prepared.payload заменяется телом
с разобранными источниками и подставленной редакцией.
"""
from __future__ import annotations

import logging
import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

import psycopg

from .. import attachments, cards, file_requests, objects, records, sources
from ..cite import citekeys
from ..ocfl_store import ObjectStore, StoreError
from . import numbers
from .level1 import Batch, Prepared
from .report import Report

LEVEL = 2
log = logging.getLogger(__name__)
# итоги, которые может вернуть уровень 2 (подмножество SourceVerdict). no_file — «файла здесь нет; эта база источник
# не сверяла»: ни копии, ни файла на месте, ни хранимого текста. Путь без файла — по-прежнему source_unresolved
VERDICTS = frozenset({"ok", "moved", "fuzzy", "by_locator", "unresolved", "not_found", "no_file", "no_text",
                      "external", "error"})
PREFIX = {"table": "табл. ", "clause": "п. ", "figure": "рис. "}
LOCATORS = ("table", "clause", "figure", "formula", "heading")
ONE_PAGE_OK = (".md", ".txt")              # одностраничное ok без цитаты принимается только у них
RANGE = re.compile(r"^\s*(\d+)\s*[-–—‒]\s*(\d+)\s*$")
MAX_RANGE = 50                             # страниц в диапазоне селектора page: больше — это не фрагмент
RETIRED = ("rejected", "deprecated", "superseded")
NO_OCR = "tesseract language data is missing or ocr = none (languages: amemo ocr install rus eng)"
FILE_KINDS = ("file",)


class _ExtractError(Exception):
    """Сбой извлечения текста файла: итог error и warning source_error."""


@dataclass
class SourceCheck:
    position: int
    verdict: str | None           # None — источник не сверялся (ошибка разбора, правило PDF, файл сущности)
    page: int | None
    anchor: str | None
    fragments: list[str] = field(default_factory=list)       # страницы для сверки чисел


@dataclass
class Place:
    page: int | None              # ожидаемая страница
    pages: list[int]              # страницы диапазона селектора page
    locator: str
    quote: str
    sheet: str | None

    @property
    def given(self) -> bool:
        """Место у источника сущности: цитата, локатор или лист. Одна страница без них — ссылка на сам документ."""
        return bool(self.quote or self.locator or self.sheet)


def _chain(selector):
    while isinstance(selector, dict):
        yield selector
        selector = selector.get("refined_by")


def place(selectors: list[dict] | None, quote: str | None) -> Place:
    """Ожидаемое место по селекторам и цепочкам refined_by (разд. 4.2)."""
    page, pages, locators, sheet, text_quote = None, [], [], None, ""
    for top in selectors or []:
        for s in _chain(top):
            kind, val = s.get("type"), str(s.get("value") or "")
            if kind in ("page", "slide"):                 # слайд презентации — её страница (extract.pptx_pages)
                if (p := sources.as_page(val)) is not None:
                    page = page or p
                elif (m := RANGE.match(val)) and 0 < int(m[1]) <= int(m[2]) < int(m[1]) + MAX_RANGE:
                    pages = pages or list(range(int(m[1]), int(m[2]) + 1))
            elif kind == "sheet":
                sheet = sheet or val
            elif kind in LOCATORS:
                if s.get("label"):
                    locators.append(s["label"])
                elif kind == "formula":
                    locators.append(f"формула ({val})")
                else:
                    locators.append(PREFIX.get(kind, "") + val)
            elif kind == "text_quote":
                text_quote = text_quote or val
    return Place(page, pages, "; ".join(x for x in locators if x.strip()), (quote or "").strip() or text_quote,
                 sheet)


def _fold(text: str) -> str:
    return unicodedata.normalize("NFC", text).strip().casefold()


def _sheet_page(pages: list[str], sheet: str) -> int | None:
    """Номер листа xlsx по имени: имя — первая строка страницы листа (разд. 9.1)."""
    want = _fold(sheet)
    for i, text in enumerate(pages):
        if _fold(text.split("\n", 1)[0]) == want:
            return i + 1
    return None


def check(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, batch: Batch, report: Report, *,
          agent: str, soft_quotes: bool = False, received: bool = False) -> dict[str, list[SourceCheck]]:
    """Уровень 2 над разобранной пачкой: замечания — в report, итоги — по меткам записей. StoreError — наружу.
    docs None — папка документов не настроена: источник с path — source_unresolved (спецификация 4, разд. 2)."""
    if store is not None and store.docs is None and docs is not None:
        # хранилище без папки документов (прежний вызов библиотеки): файл на месте читается из той папки, что дана
        store = ObjectStore(store.root, docs)
    run = _Level2(conn, store, docs, report, agent)
    run.soft_quotes = soft_quotes
    run.received = received                  # полученное тело: edition не дописывается (правило 6 литературы)
    results: dict[str, list[SourceCheck]] = {}
    for item in batch.items:
        if not item.ok:
            continue
        try:
            item.payload = attachments.pin(conn, item.payload)
        except attachments.AttachmentError as e:
            run.add("violation", e.code, f"{item.label}: attachments[{e.position}]", str(e))
        if item.payload.get("sources"):
            results[item.label] = run.item(item)
    return results


def strict(rules) -> bool:
    """Строгая сверка источника — у вида, чьи шаблоны требуют источник (правило sources required, интерфейс
    has_source); у вида, где источник не обязателен (шаблон object), — мягкая, как прежде у сущности."""
    return bool(rules is not None and (rules.fields.get("sources") or {}).get("required"))


def judge_source(conn: psycopg.Connection, store: ObjectStore, target: str, source: dict, position: int,
                 report: Report, *, rules=None) -> SourceCheck:
    """Сверка одного разобранного источника (object, object_version, digest) с копией версии в хранилище — те же
    resolve и judge, что у check, без разбора путей, подстановки редакции и сверки чисел. Для импорта подборки:
    тело уже записано, итог — в его строку source. Копии файла нет — StoreError (вызывающий проверяет заранее).
    rules — сведённые правила вида записи (строгость, strict); без них сверка строгая."""
    run = _Level2(conn, store, store.docs, report, None)
    where = f"sources[{position}]"
    src = run.resolve(source, where)
    if src is None:
        return SourceCheck(position, None, None, None)
    return run.judge(position, src, run.version(src), where, True if rules is None else strict(rules))


class _Level2:
    def __init__(self, conn, store, docs, report: Report, agent: str):
        self.conn, self.store, self.docs, self.report, self.agent = conn, store, docs, report, agent
        self.texts: dict[tuple, tuple[sources.DocText | None, bool]] = {}   # текст версии, OCR недоступен
        # путь → поля разобранного источника (object, object_version, digest) или текст ошибки разбора — на пакет:
        # иначе sha256 файла считался бы заново для каждого источника с этим путём
        self.paths: dict[str, dict | str] = {}
        self.soft_quotes = False       # цитата уже сверена в другом месте (личная копия): несовпадение — предупреждение
        self.received = False          # тело получено (обмен): держатель файла не дописывается
        self.labels: dict[tuple, list[str] | None] = {}     # подписи страниц PDF по (объект, версия)

    def add(self, severity: str, code: str, where: str, message: str, **details) -> None:
        self.report.add(LEVEL, severity, code, where, message, **details)

    def item(self, item: Prepared) -> list[SourceCheck]:
        is_atom = strict(item.rules)                       # строгая сверка: у вида источник обязателен
        out: list[SourceCheck] = []
        resolved: list[dict] = []
        for i, source in enumerate(item.payload["sources"]):
            where = f"{item.label}: sources[{i}]"
            src = self.resolve(source, where)
            if src is None:
                resolved.append(source)
                out.append(SourceCheck(i, None, None, None))
                continue
            info = self.version(src)
            # держатель файла — для любого вида, чей источник файл, и только там, где начинается ревизия (5.9)
            if info[0] in FILE_KINDS and not src.get("edition") and not self.received and src.get("quote"):
                self.fill_edition(src, where)
            # печатная страница — в selectors[].label страницы, там же, где начинается ревизия (7.2)
            if info[0] in FILE_KINDS and not self.received:
                self.fill_printed(src, info)
            resolved.append(src)
            out.append(self.judge(i, src, info, where, is_atom))
        item.payload = {**item.payload, "sources": resolved}
        if is_atom:
            self.numbers(item, out, resolved)
        return out

    # --- разбор ---

    def resolve(self, source: dict, where: str) -> dict | None:
        """Источник с object, object_version и digest или None (замечание уже записано)."""
        if not source.get("object") and source.get("identifier"):
            from ..catalyst.citations import reference
            raw = source["identifier"]
            url = reference(raw)
            if url:
                version = objects.web(self.conn, url)
            elif raw.startswith("bib:") and 4 < len(raw) <= 256:
                card = citekeys.resolve(self.conn, raw[4:])
                held = self.card_file(card) if card is not None else None
                if held is not None:                    # метка одной карточки — её файл, держатель — она (8.3)
                    return {**source, **held, "edition": f"atm:{card}"}
                version = objects.message(self.conn, raw)
                if card is not None:
                    return {**source, "object": version.ref, "object_version": version.n, "edition": f"atm:{card}"}
            else:
                self.add("violation", "source_unresolved", where, "Invalid source identifier")
                return None
            return {**source, "object": version.ref, "object_version": version.n}
        if not source.get("object"):
            path = source.get("path")
            if not path:
                return None
            if file_requests.absolute(path) and not self.agent.startswith("person:"):
                return self.agent_path(source, path, where)
            if self.docs is None:            # служба без AMEMO_DOCS: путь не разобрать — ни файл, ни сайт, ни письмо
                self.add("violation", "source_unresolved", where, "The source is not resolved: the documents folder "
                         "is not set (AMEMO_DOCS), so the source path cannot be resolved", path=path)
                return None
            if path not in self.paths:
                try:
                    body = objects.resolve_sources(self.conn, self.store, self.docs, {"sources": [{"path": path}]},
                                                   agent=self.agent)
                except objects.ObjectError as e:
                    self.paths[path] = str(e).removeprefix("sources[0]: ")
                except StoreError as e:
                    raise StoreError(f"{where}: {str(e).removeprefix('sources[0]: ')}") from e
                else:
                    got = body["sources"][0]
                    self.paths[path] = {k: got[k] for k in ("object", "object_version", "digest") if k in got}
            found = self.paths[path]
            if isinstance(found, str):
                self.add("violation", "source_unresolved", where, f"The source is not resolved: {found}", path=path)
                return None
            return {**{k: v for k, v in source.items() if k != "digest"}, **found}
        object_id, n = objects.object_uuid(source["object"]), source.get("object_version")
        row = self.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                (object_id, n)).fetchone()
        if row is None:
            self.add("violation", "version_missing", where, f"The object {source['object']} has no version {n}",
                     object=source["object"], object_version=n)
            return None
        if source.get("digest") != row[0]:
            self.add("violation", "digest_mismatch", where,
                     f"digest {source.get('digest') or 'not given'} does not match version {n} of the object "
                     f"{source['object']}", digest=source.get("digest"), expected=row[0])
            return None
        return dict(source)

    def may_read(self, src: dict) -> bool:
        """Текст документа в ответе сверки: человеку; программе — у файла под папкой документов или с галочкой
        «Для AI» (раздел 11.2)."""
        if (self.agent or "").startswith("person:"):
            return True
        try:
            object_id = objects.object_uuid(src.get("object") or "")
        except records.RecordError:
            return False
        if self.conn.execute("SELECT 1 FROM object_path WHERE object_id = %s", (object_id,)).fetchone():
            return True
        return objects.agents_allowed(self.conn, object_id)

    def agent_path(self, source: dict, path: str, where: str) -> dict | None:
        """Абсолютный путь от программы (раздел 6.12): место, которое добавил человек, у документа с галочкой «Для AI»;
        иначе отказ add_in_amemo и строка запроса человеку (только местная сессия, только документный тип). Файл до
        ответа человека не открывается."""
        found = file_requests.place_for_agent(self.conn, path)
        if found is not None:
            return {**{k: v for k, v in source.items() if k != "digest"}, "object": found.ref,
                    "object_version": found.n, **({"digest": found.digest} if found.digest else {})}
        local = not self.agent.startswith("model:cloud-")
        refused = local and file_requests.document_name(path) and file_requests.declined(self.conn, path)
        asked = file_requests.ask(self.conn, path, self.agent) \
            if local and file_requests.document_name(path) and not refused else None
        self.add("violation", "add_in_amemo", where,
                 "The file is not in amemo: the person answered No to this file — do not ask for it again"
                 if refused else
                 "The file is not in amemo: the person is asked to add it in Documents — repeat after their answer"
                 if asked else "The file is not in amemo: a path from the root of the documents folder or obj: is "
                 "required; the person adds other files in Documents", path=path)
        return None

    def card_file(self, card) -> dict | None:
        """Собственный файл карточки (источник без цитаты): object, object_version, digest; нет файла — None."""
        row = self.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()
        for src in (row[0].get("sources") or []) if row and isinstance(row[0], dict) else []:
            ref = src.get("object")
            if isinstance(ref, str) and ref.startswith("obj:") and not src.get("quote") and src.get("object_version"):
                got = self.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                        (objects.object_uuid(ref), src["object_version"])).fetchone()
                if got is not None:
                    return {"object": ref, "object_version": src["object_version"],
                            **({"digest": got[0]} if got[0] else {})}
        return None

    def version(self, src: dict) -> tuple[str, str | None, str | None]:
        """(вид объекта, имя файла, media_type)."""
        return self.conn.execute("SELECT kind, original_name, media_type FROM object WHERE id = %s",
                                 (objects.object_uuid(src["object"]),)).fetchone()

    def fill_edition(self, src: dict, where: str) -> None:
        page = next((int(s["value"]) for s in src.get("selectors") or []
                     if s.get("type") == "page" and str(s.get("value", "")).isdigit()), None)
        held = cards.holder(self.conn, objects.object_uuid(src["object"]), src["object_version"], page)
        if held is not None:
            src["edition"] = held
            self.add("info", "edition_filled", f"{where}.edition",
                     f"The edition is filled in from the file: {held}", edition=held)

    def fill_printed(self, src: dict, info) -> None:
        """Подпись страницы файла: из подписей PDF, иначе из поля page карточки-держателя (cards.printed). Сверка
        по-прежнему читает страницу файла; подпись уже данная не меняется."""
        _, name, media_type = info
        if not (media_type == "application/pdf" or (name or "").lower().endswith(".pdf")):
            return
        selectors = src.get("selectors") or []
        at = next((i for i, s in enumerate(selectors) if isinstance(s, dict) and s.get("type") == "page"
                   and str(s.get("value", "")).isdigit()), None)
        if at is None or selectors[at].get("label"):
            return
        page = int(selectors[at]["value"])
        object_id = objects.object_uuid(src["object"])
        key = (src["object"], src["object_version"])
        if key not in self.labels:
            try:
                file = objects.locate(self.conn, self.store, object_id, src["object_version"])
            except (objects.ObjectError, objects.NotHere, OSError):  # no file here: the label from the card only
                file = None
            self.labels[key] = cards.pdf_labels(file) if file is not None else None
        bib, span = None, None
        if isinstance(src.get("edition"), str) and src["edition"].startswith("atm:"):
            row = self.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                    (src["edition"][4:],)).fetchone()
            if row is not None and isinstance(row[0], dict) and isinstance(row[0].get("bib"), dict):
                bib, span = row[0]["bib"], cards.part_of(row[0], object_id)
        total = self.conn.execute("SELECT f.pages FROM object_version v JOIN object_facts f ON f.digest = v.digest "
                                  "WHERE v.object_id = %s AND v.n = %s",
                                  (object_id, src["object_version"])).fetchone()
        label = cards.printed(page, self.labels[key], bib, span, total[0] if total else None)
        if label:
            src["selectors"] = [*selectors[:at], {**selectors[at], "label": label}, *selectors[at + 1:]]

    # --- место ---

    def text(self, src: dict, where: str) -> tuple[sources.DocText | None, bool]:
        """(текст версии или None, в файле есть сканы, а OCR недоступен); сбой извлечения — _ExtractError
        (итог error). StoreError и ошибки базы — наружу."""
        key = (src["object"], src["object_version"])
        if key not in self.texts:
            try:
                got = objects.extraction(self.conn, self.store, src["object"], src["object_version"], from_file=True)
            except FileNotFoundError as e:             # файл ушёл между поиском и чтением — его здесь нет
                raise objects.NotHere(f"{where}: the file is gone ({e})") from e
            except (StoreError, psycopg.Error):
                raise
            except Exception as e:                     # сбой разбора файла (PyMuPDF, openpyxl …) — не ошибка данных
                log.exception("%s: text extraction failed for %s v%s", where, src["object"], src["object_version"])
                # у OSError в тексте полный путь файла человека: агенту — только причина; путь — в журнале службы
                why = (e.strerror or "the file is not readable") if isinstance(e, OSError) else str(e)
                raise _ExtractError(f"{type(e).__name__}: {why}") from e
            doc = sources.DocText.of(got.pages, got.ocr, got.image) if got.pages is not None else None
            self.texts[key] = (doc, got.ocr_unavailable)
        return self.texts[key]

    def _witnessed(self, src: dict, quote) -> bool:
        """A witness of a check that found this quote in this file stands somewhere here (source_witness)."""
        if not isinstance(quote, str) or not quote:
            return False
        from .. import witness
        try:
            object_id = objects.object_uuid(src["object"])
        except objects.ObjectError:
            return False
        row = self.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                (object_id, src["object_version"])).fetchone()
        return bool(row and row[0]) and self.conn.execute(
            "SELECT 1 FROM source_witness w WHERE w.digest = %s AND w.quote_hash = %s AND w.verdict = ANY(%s) "
            f"AND {witness.counted('w')} LIMIT 1",
            (row[0], witness.quote_hash(quote), list(witness.FOUND))).fetchone() is not None

    def judge(self, i: int, src: dict, info, where: str, is_atom: bool) -> SourceCheck:
        kind, name, media_type = info
        p = place(src.get("selectors"), src.get("quote"))
        quote_sev = "violation" if is_atom and not self.soft_quotes else "warning"
        if kind not in FILE_KINDS:
            self.add("warning", "external_source", where,
                     "The source is a web page or a message: the place is not checked")
            return SourceCheck(i, "external", None, None)
        name = name or ""
        if is_atom and (media_type == "application/pdf" or name.lower().endswith(".pdf")):
            bad = False
            if not (p.page or p.pages):
                self.add("violation", "pdf_page_required", where, "A PDF source needs a page selector")
                bad = True
            if len(p.quote) < sources.MIN_QUOTE:
                self.add("violation", "pdf_quote_required", where,
                         f"A PDF source needs a verbatim quote of at least {sources.MIN_QUOTE} characters",
                         min_quote=sources.MIN_QUOTE)
                bad = True
            if bad:
                return SourceCheck(i, None, None, None)
        if not is_atom and not p.given:
            return SourceCheck(i, None, None, None)              # источник сущности-документа — сам файл
        held = self.zotero_held(src)
        if held and p.quote and p.page and "prefix" not in src and "suffix" not in src:
            confirmed = self.zotero_confirms(i, src, p)
            if confirmed is not None:
                return confirmed
        try:
            doc, no_ocr = self.text(src, where)
        except objects.NotHere:
            # ни копии, ни файла на месте, ни хранимого текста: итог no_file, а не ошибка хранилища. Запись модели
            # получает замечание: свидетельства сверки (lit-29 и дальше) у неё нет
            if self._witnessed(src, p.quote):
                # a witness of a check found this quote in this file elsewhere (lit-30b): a note, not a question
                self.add("info", "source_not_here", where,
                         f"The file «{name}» is not here; its author's check found the quote")
            elif (self.agent or "").startswith("model:"):
                self.add("warning", "source_unchecked", where,
                         f"The file «{name}» is not here and its text was never read: the place is not checked")
            return SourceCheck(i, "no_file", None, None)
        except _ExtractError as e:
            self.add("warning", "source_error", where, f"Text extraction failed: {e}",
                     error=type(e.__cause__).__name__)
            return SourceCheck(i, "error", None, None)
        if doc is None:
            if no_ocr:
                self.add("warning", "no_text", where, f"The file «{name}» has no text layer (a scan) and OCR "
                         f"is unavailable — {NO_OCR}: the place is not checked", ocr="unavailable")
            else:
                self.add("warning", "no_text", where, f"The file «{name}» has no text: the place is not checked")
            return SourceCheck(i, "no_text", None, None)
        if "prefix" in src or "suffix" in src:
            from ..catalyst.citations import candidate
            hit = candidate(doc.pages, src.get("quote", ""), src.get("prefix", ""), src.get("suffix", ""), page=p.page)
            if not hit:
                self.add(quote_sev, "quote_not_found", where, "The exact quotation and context have no unique match")
                return SourceCheck(i, "not_found", None, None)
            return SourceCheck(i, "ok", hit["page"], src["quote"], [doc.pages[hit["page"] - 1]])
        v, expected = self.locate(doc, p, name)              # ошибка сверки — ошибка кода: она уходит наружу
        if v.page in doc.ocr:
            self.add("info", "quote_ocr", where, f"The place is checked against OCR text (page {v.page} is "
                     f"a scan without a text layer), not against a text layer", page=v.page)
        if v.verdict in ("ok", "moved", "by_locator"):
            if v.verdict == "moved":
                self.add("info", "page_moved", where, f"The quote is on page {v.page}, not {expected}",
                         page=v.page, expected=expected)
            found = sorted({v.page, *(n for n in p.pages if n <= len(doc.pages))})
            if held and p.quote and v.page:
                from ..zotero import text as zotero_text
                zotero_text.around(self.conn, self.digest_of(src), p.quote, v.page, doc.pages[v.page - 1],
                                   origin="file")
            return SourceCheck(i, v.verdict, v.page, v.anchor or None, [doc.pages[n - 1] for n in found])
        if v.verdict == "fuzzy":
            if self.may_read(src):
                self.add(quote_sev, "quote_fuzzy", f"{where}.quote",
                         f"The quote is found only approximately (similarity {v.score:.0f}%); "
                         f"the document has: «{v.anchor}»",
                         anchor=v.anchor, page=v.page, score=round(v.score, 1))
            else:
                # the check does not retell the document (literature 11.2, П11.10): a program reading a document
                # without «Для AI» gets the verdict and the page, no text of it
                self.add(quote_sev, "quote_fuzzy", f"{where}.quote",
                         f"The quote is found only approximately (similarity {v.score:.0f}%) on page {v.page}",
                         page=v.page, score=round(v.score, 1))
            # nor through the anchor kept in the source, which amemo_get gives back (programs-3)
            return SourceCheck(i, "fuzzy", v.page, v.anchor if self.may_read(src) else None)
        if v.verdict == "not_found":
            if p.page in doc.image:
                self.add(quote_sev, "quote_not_found", f"{where}.quote", f"Page {p.page} has no text "
                         f"layer (a scan) and OCR is unavailable — {NO_OCR}: nothing to check the quote against",
                         quote=p.quote, page=p.page, ocr="unavailable")
            else:
                self.add(quote_sev, "quote_not_found", f"{where}.quote", "The quote is not in the text of the document",
                         quote=p.quote)
            return SourceCheck(i, "not_found", None, None)
        self.add("warning", "place_unresolved", where, "No quote is given and the place is not found in the document")
        return SourceCheck(i, "unresolved", None, None)

    # --- документ из Zotero (lit-35, таблица «Документ из Zotero» раздела 7.4) ---

    def digest_of(self, src: dict) -> str:
        return self.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                 (objects.object_uuid(src["object"]), src["object_version"])).fetchone()[0]

    def zotero_held(self, src: dict) -> bool:
        if self.conn.execute("SELECT to_regclass('zotero_item')").fetchone()[0] is None:     # база до 0073
            return False
        from ..zotero import files as zotero_files
        return zotero_files.held(self.conn, objects.object_uuid(src["object"]), src["object_version"]) is not None

    def zotero_confirms(self, i: int, src: dict, p: Place) -> SourceCheck | None:
        """Текст Zotero может только подтвердить цитату: страница p.page из текста Zotero (md5 прежний, деление
        верно, страница прочитана), там цитата дословно после той же нормализации, что у сверки, — итог ok и окружение
        с origin zotero. Иначе None: страница читается из файла, и решает файл («не найдена» — только от файла)."""
        from ..zotero import text as zotero_text
        object_id = objects.object_uuid(src["object"])
        got = zotero_text.page(self.conn, object_id, src["object_version"], p.page)
        if got is None:
            return None
        doc = sources.DocText.of([""] * (p.page - 1) + [got])
        v = sources.judge(doc, p.quote, p.page, p.locator)
        if v.verdict != "ok" or v.page != p.page:
            return None
        zotero_text.around(self.conn, self.digest_of(src), p.quote, p.page, got, origin="zotero")
        return SourceCheck(i, "ok", p.page, v.anchor or None, [got])

    @staticmethod
    def locate(doc: sources.DocText, p: Place, name: str) -> tuple[sources.Verdict, int | None]:
        """Итог sources.judge с правилами уровня 2 (лист xlsx, одностраничное ok только у .md и .txt)
        и ожидаемая страница: селектора page или листа."""
        page = p.page
        if p.sheet:
            sheet = _sheet_page(doc.pages, p.sheet)
            if not p.quote:
                return (sources.Verdict("by_locator", sheet, p.sheet) if sheet else sources.Verdict("unresolved")), sheet
            page = sheet or page
        v = sources.judge(doc, p.quote, page, p.locator)
        if v.verdict == "ok" and not p.quote and not name.lower().endswith(ONE_PAGE_OK):
            return sources.Verdict("unresolved"), page       # docx без разрывов и книга из одного листа — не место
        return v, page

    # --- числа ---

    def numbers(self, item: Prepared, checks: list[SourceCheck], resolved: list[dict]) -> None:
        nums = numbers.atom_numbers(item.payload)
        if not nums:
            return
        fragments = [f for c in checks for f in c.fragments]
        if not any(c.fragments for c in checks):
            self.add("info", "numbers_unchecked", item.label,
                     "Nothing to check the numbers of the atom against: the sources have no fragment")
            return
        lost = numbers.missing(nums, fragments)
        derived = any(s.get("role") == "derived" for s in resolved)
        groups: dict[str, list] = {}
        for path, d, cond in lost:
            # soft_quotes (личная копия): места и числа источников уже сверил сервер — здесь только предупреждение (D2)
            groups.setdefault("warning" if cond or derived or self.soft_quotes else "violation", []).append(
                {"path": path, "value": str(d)})
        for severity in ("violation", "warning"):
            if severity in groups:
                listed = ", ".join(n["value"] for n in groups[severity])
                self.add(severity, "number_not_found", item.label,
                         f"Numbers of the atom are not in the source fragment: {listed}", numbers=groups[severity])
