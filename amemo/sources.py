"""Источники атомов: файл в папке документов, его текст и место цитаты в нём.

Модуль не знает о базе: на вход — путь, текст страниц, цитата, локатор; на выход — Verdict.
Кэш текста и запись результатов — на стороне хранилища (objects.py).

verdict источника
-----------------
ok          цитата найдена на указанной странице (или страница не была указана);
            одностраничный документ (.md, .txt) без цитаты
moved       цитата найдена на другой странице — номер исправлен
fuzzy       цитата найдена нечётким поиском (опечатка, другие кавычки)
by_locator  цитаты нет, страница найдена по локатору («табл. 11.1»)
unresolved  цитаты нет, локатор не помог
not_found   цитата не найдена — новый атом не записывается
no_file     файла здесь нет (ни копии, ни файла на месте) и текста не сохранено — не ошибка: цитата остаётся,
            источник тихий, без значка
no_text     у файла нет текста: скан без OCR, .doc, .ppt, повреждённый или слишком большой файл …
external    источник — название, а не файл (письмо, сайт)
error       сбой при чтении или сверке файла (ошибка PyMuPDF и т. п.) — фоновая сверка его больше не повторяет,
            заново — check-sources --all
''          не проверялось (папка документов не подключена)
"""
from __future__ import annotations

import logging
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from rapidfuzz import fuzz

from . import extract

log = logging.getLogger(__name__)

MIN_QUOTE = 15            # цитата короче не находится однозначно
FUZZY_MIN_LEN = 20        # нечёткий поиск — только для цитат не короче
FUZZY_SCORE = 85          # минимальная схожесть нечёткого совпадения, %
FUZZY_SCORE_OCR = 75      # то же для страниц, распознанных OCR: знаки путаются (0/О, 1/l), цитата та же
MIN_CHARS_PER_PAGE = 50   # меньше в среднем — у PDF нет текстового слоя; меньше на странице с картинкой — скан
OCR_LANGUAGES = "rus+eng"  # языки tesseract по умолчанию (settings.DEFAULT_OCR_LANGUAGES); свои — ocr_languages

# значок сверки для kb_get и веб-интерфейса; verdict-ов без значка в словаре нет
# no_file, no_text и external тихие: значка нет
MARKS = {"ok": "✓", "moved": "✓", "by_locator": "✓", "fuzzy": "≈",
         "not_found": "⚠", "unresolved": "⚠", "error": "⚠"}

# расширения документов; остальное после точки («.ru», «.by», «.2016») — часть названия
DOC_SUFFIXES = {
    "pdf", "md", "txt", "rtf", "doc", "docx", "odt", "xls", "xlsx", "xlsm", "ods", "csv", "ppt", "pptx", "odp",
    "dwg", "dxf", "step", "stp", "igs", "iges", "sldprt", "sldasm", "slddrw", "ifc", "rvt", "skp",
    "png", "jpg", "jpeg", "tif", "tiff", "bmp", "svg", "json", "yaml", "yml", "xml", "html", "htm",
    "zip", "rar", "7z", "msg", "eml",
}
# адрес в интернете: схема, www., почта или первый сегмент — домен латиницей («example.org/docs/TS.pdf»)
_WEB = re.compile(r"://|^www\.|@|^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/", re.I)
# латинские двойники кириллических букв: в PDF встречается «CЗ» с латинской C
_LOOKALIKE = str.maketrans("abcehkmoptxy", "авсенкмортху")          # после lower(): латинские двойники → кириллица
_LOOKALIKE_UPPER = str.maketrans("ABCEHKMOPTXY", "АВСЕНКМОРТХУ")   # для буквы приложения
_TO_LATIN = str.maketrans("АВСЕНКМОРТХУ", "ABCEHKMOPTXY")

_QUOTE_CHARS = set("«»„“”‟\"'’‘`")
_DASH_CHARS = set("‐‑‒–—―−")


@dataclass
class Verdict:
    verdict: str
    page: int | None = None
    anchor: str = ""          # текст для подсветки — как он записан в документе
    score: float = 0.0        # схожесть нечёткого совпадения, %


@dataclass
class Extracted:
    """Текст файла по страницам и откуда он: текстовый слой или OCR."""
    pages: list[str] | None                  # None — извлекаемого текста нет
    ocr: frozenset[int] = frozenset()        # страницы (с 1), текст которых распознан OCR, а не взят из слоя
    image: frozenset[int] = frozenset()      # страницы-картинки без текстового слоя, не распознанные: OCR недоступен
    ocr_unavailable: bool = False            # в файле есть такие страницы (и при pages None тоже)
    numbers: tuple[int, ...] | None = None   # номера страниц у pages, когда прочитана часть (lit-7); None — все
    total: int | None = None                 # число страниц файла, когда прочитана часть


@dataclass(frozen=True)
class OcrSetup:
    """Чем распознавать сканы: папка языковых данных tesseract и языки из неё (как «rus+eng»)."""
    tessdata: Path
    languages: str
    system: bool = False                     # данные системного tesseract (TESSDATA_PREFIX, пакет ОС), не ocr_data


class OcrError(Exception):
    """Сбой распознавания (tesseract): ошибка окружения, а не «нет текста» — у уровня 2 это source_error."""


def looks_like_file(path: str) -> bool:
    """«…/СП 131.2025.pdf», «узел.SLDPRT» — файлы; «СП 20.13330.2016», «example.org», адреса — названия.
    Существующий файл в папке документов — всегда файл: это проверяет вызывающий код до этой функции."""
    path = path.strip()
    suffix = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    return suffix in DOC_SUFFIXES and not _WEB.search(path)


def as_page(value) -> int | None:
    """Номер страницы из того, что прислала модель: 27, "27" → 27; мусор и 0 → None."""
    try:
        page = int(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return page if page > 0 else None


def safe_join(root: Path, rel: str) -> Path | None:
    """Путь внутри root или None, если rel выводит наружу (../, абсолютный путь, сам root, ссылка наружу).
    Может вернуть и папку — вызывающий проверяет is_file()."""
    # путь с диском или корнем (C:\x, \\host\share\x, //host/share/x) уводит наружу ещё до resolve(): resolve()
    # на Windows уже обратился бы к чужому хосту — такой путь не трогается вовсе
    try:
        native = Path(rel)
    except (TypeError, ValueError):
        return None
    if native.drive or native.root:
        return None
    root = root.resolve()
    try:
        p = (root / rel).resolve()
    except (OSError, ValueError, RuntimeError):
        return None
    return p if root in p.parents else None


def extract_pages(file: Path) -> list[str] | None:
    """Текст по страницам; у .md и .txt — одна «страница». None — извлекаемого текста нет."""
    return extract_text(file).pages


def extract_text(file: Path, suffix: str | None = None, *, only: tuple[int, ...] | None = None) -> Extracted:
    """Текст файла по страницам с отметками OCR. Страница PDF без текстового слоя (короче MIN_CHARS_PER_PAGE
    знаков), но с картинкой — скан: она распознаётся tesseract через PyMuPDF, если есть языковые данные
    (ocr_setup); иначе остаётся как есть и попадает в image. Сбой самого распознавания — OcrError.
    suffix — расширение, по которому выбирается чтение (по умолчанию — расширение file): те же байты могут лежать
    под другим именем («договор.pdf.bak»), а читаются по имени версии.
    only — номера страниц PDF, которые читаются (с 1; -1 — последняя): добавление многих файлов читает только
    страницы карточки (раздел 6.1). Тогда у ответа numbers и total; у других типов only не действует."""
    suffix = (suffix or file.suffix).lower()
    if suffix in (".md", ".txt"):
        return Extracted([file.read_text(encoding="utf-8", errors="replace")])
    if suffix in (".xlsx", ".xlsm"):
        return Extracted(extract.xlsx_pages(file))
    if suffix == ".docx":
        return Extracted(extract.docx_pages(file))
    if suffix == ".pptx":
        return Extracted(extract.pptx_pages(file))
    if suffix != ".pdf":
        return Extracted(None)
    import pymupdf

    try:
        with pymupdf.open(file) as doc:
            if only is not None and len(doc) > len(set(only)):     # короткий файл читается целиком
                return _some_pages(doc, only)
            pages = [p.get_text() for p in doc]
            scans = [i for i, p in enumerate(doc) if len(pages[i].strip()) < MIN_CHARS_PER_PAGE and p.get_images()]
            ocr, image = _ocr(doc, pages, scans) if scans else (set(), set())
    except pymupdf.FileNotFoundError as e:      # подкласс RuntimeError, но файл исчез — это не «нет текста»
        raise FileNotFoundError(str(file)) from e
    except (RuntimeError, ValueError, pymupdf.mupdf.FzErrorBase):  # битый, пустой или зашифрованный PDF
        return Extracted(None)          # (FzErrorBase в PyMuPDF 1.28 — подкласс Exception, не RuntimeError)
    if not pages or sum(len(t.strip()) for t in pages) / len(pages) < MIN_CHARS_PER_PAGE:
        return Extracted(None, ocr_unavailable=bool(image))
    return Extracted(pages, frozenset(ocr), frozenset(image), bool(image))


def _some_pages(doc, only: tuple[int, ...]) -> Extracted:
    """Страницы only открытого PDF (-1 — последняя), без распознавания: скан среди них не считается прочитанным (его
    нет в numbers), его дочитает полное чтение, когда страница понадобится. Все — сканы: pages пуст, numbers ()."""
    total = len(doc)
    numbers = sorted({total if n == -1 else n for n in only if 1 <= (total if n == -1 else n) <= total})
    if not numbers:
        return Extracted(None)
    texts = {n: doc[n - 1].get_text() for n in numbers}
    numbers = [n for n in numbers if not (len(texts[n].strip()) < MIN_CHARS_PER_PAGE and doc[n - 1].get_images())]
    return Extracted([texts[n] for n in numbers], numbers=tuple(numbers), total=total)


def _ocr(doc, pages: list[str], scans: list[int]) -> tuple[set[int], set[int]]:
    """Распознать страницы-сканы (индексы с 0) на месте в pages: (распознанные, нераспознанные), номера с 1.
    Распознаются только картинки страницы (full=False) — в их собственном разрешении; текст слоя остаётся."""
    import pymupdf

    setup = ocr_setup()
    if setup is None:
        return set(), {i + 1 for i in scans}
    ocr: set[int] = set()
    for i in scans:
        page = doc[i]                    # одна и та же Page: её TextPage живёт, пока жива страница (weakref)
        try:
            text = page.get_text(textpage=page.get_textpage_ocr(language=setup.languages, full=False,
                                                                 tessdata=str(setup.tessdata)))
        except pymupdf.mupdf.FzErrorBase as e:
            raise OcrError(f"page {i + 1}: {e}") from e
        if len(text.strip()) > len(pages[i].strip()):
            pages[i] = text
            ocr.add(i + 1)
    return ocr, set()


def read_page(file: Path, number: int) -> tuple[str, str, int]:
    """(текст, откуда — layer или ocr, страниц в файле) одной страницы PDF (с 1): длинный скан распознаётся по
    странице, и работу можно остановить (amemo/scans.py). Нечем распознать или распознавание сломалось — OcrError;
    файл не читается — ValueError."""
    import pymupdf

    try:
        with pymupdf.open(file) as doc:
            total = len(doc)
            page = doc[number - 1]
            text = page.get_text()
            if len(text.strip()) >= MIN_CHARS_PER_PAGE or not page.get_images():
                return text, "layer", total
            pages = [""] * (number - 1) + [text]
            _, image = _ocr(doc, pages, [number - 1])
    except pymupdf.FileNotFoundError as e:      # подкласс RuntimeError, как в extract_text
        raise FileNotFoundError(str(file)) from e
    except (RuntimeError, IndexError, pymupdf.mupdf.FzErrorBase) as e:
        raise ValueError(f"{file.name}: page {number} is not readable: {e}") from e
    if image:
        raise OcrError("no language data for reading scans")
    return pages[-1], "ocr", total


_WARNED: set[str] = set()                # предупреждения о неверной настройке OCR — по разу на текст


def ocr_languages(config=None) -> str | None:
    """Языки OCR, данные которых найдены (как «rus+eng»); None — OCR выключен или нечем распознать (ocr_setup)."""
    setup = ocr_setup(config)
    return setup.languages if setup is not None else None


def ocr_setup(config=None) -> OcrSetup | None:
    """Чем распознавать сканы по настройкам config (settings.Settings; None — settings.load()): None — OCR
    выключен (ocr = none) или языковых данных нет. Данные ищутся сначала в ocr_data (amemo ocr install), затем
    у системного tesseract (pymupdf.get_tessdata: TESSDATA_PREFIX или установленный tesseract); берётся первая
    папка, где есть хоть один из ocr_languages, и из неё — те языки, чей .traineddata есть. Неверная настройка
    (SettingsError) — одно предупреждение в журнал и None: скан помечается «нечем распознать», как при none."""
    from . import settings

    if config is None:
        try:
            config = settings.load()
        except settings.SettingsError as e:      # служба и CLI откажут при старте; извлечение текста — нет
            if str(e) not in _WARNED:
                _WARNED.add(str(e))
                log.warning("OCR is unavailable: a wrong setting — %s", e)
            return None
    if config.ocr == "none":
        return None
    wanted = config.ocr_languages
    found = _languages_in(config.ocr_data, wanted)
    if found:
        return OcrSetup(Path(config.ocr_data), found)
    system = system_tessdata()
    found = _languages_in(system, wanted) if system is not None else None
    return OcrSetup(system, found, system=True) if found else None


def system_tessdata() -> Path | None:
    """Папка данных системного tesseract (TESSDATA_PREFIX или установленный пакет) или None."""
    import pymupdf

    try:
        return Path(pymupdf.get_tessdata())
    except Exception as e:              # RuntimeError «tesseract не найден» и что угодно из whereis
        log.debug("no system tesseract: %s", e)
        return None


def _languages_in(folder: Path | None, wanted) -> str | None:
    if folder is None:
        return None
    return "+".join(x for x in wanted if (Path(folder) / f"{x}.traineddata").is_file()) or None


def _invisible(ch: str) -> bool:
    """Управляющий или невидимый символ (\\x08, мягкий перенос, нулевая ширина, BOM), но не пробельный."""
    return not ch.isspace() and unicodedata.category(ch) in ("Cc", "Cf")


def _after_hyphen(text: str, i: int) -> int:
    """Индекс первого значимого символа после дефиса в позиции i: пропускаются пробелы, переносы строк и невидимые."""
    j = i + 1
    while j < len(text) and (text[j].isspace() or _invisible(text[j])):
        j += 1
    return j


def _composed(text: str) -> tuple[str, list[int] | None]:
    """Буквы одним знаком и место каждой в исходном тексте (None — менять нечего): в PDF и в файлах с macOS «й» часто
    записана двумя знаками, а цитата записи хранится с одним (canon)."""
    if unicodedata.is_normalized("NFC", text):
        return text, None
    out: list[str] = []
    pos: list[int] = []
    i, n = 0, len(text)
    while i < n:
        j = i + 1
        while j < n and unicodedata.combining(text[j]):
            j += 1
        for ch in unicodedata.normalize("NFC", text[i:j]):
            out.append(ch)
            pos.append(i)
        i = j
    return "".join(out), pos


def letter_end(raw: str, at: int) -> int:
    """Индекс сразу за буквой в позиции at: «й» из двух знаков — одна буква."""
    end = at + 1
    while (end < len(raw) and unicodedata.combining(raw[end])
           and len(unicodedata.normalize("NFC", raw[at:end + 1])) == 1):
        end += 1
    return end


def normalize(text: str) -> tuple[str, list[int]]:
    """Текст для сравнения цитат и карта «позиция в результате → позиция в исходном тексте».
    Нижний регистр, ё → е, латинские двойники кириллицы → кириллица, один пробел, единые кавычки и тире.
    Дефис (любое тире) сразу после буквы перед буквой убирается, через пробел или перенос строки тоже:
    «культурно-\\nдосуговой» = «культурно- досуговой» = «культурно‑досуговой» = «культурнодосуговой».
    После другого знака пробелы за ним убираются: «5-\\n10» = «5- 10» = «5–10». Тире после пробела не трогается:
    «до 100 м -\\nминус 5» = «до 100 м - минус 5». Управляющие и невидимые символы выкидываются. Буква из двух знаков
    («и» и кратка) равна такой же из одного."""
    text, places = _composed(text)
    out: list[str] = []
    pos: list[int] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in _DASH_CHARS:
            c = "-"
        if c in "-\u00ad" and out and out[-1] != " ":
            j = _after_hyphen(text, i)
            # буква ли перед дефисом — по исходному символу, как в clean_anchor: у «İ».lower() последний знак не буква
            if j < n and text[pos[-1]].isalpha() and text[j].isalpha():
                i = j                       # дефис или перенос в слове: «культурно-досуговой» → «культурнодосуговой»
                continue
            if c == "-" and j > i + 1:
                out.append("-")
                pos.append(i)
                i = j                       # «5-\n10», «5- 10» → «5-10»
                continue
        if c.isspace():
            if out and out[-1] != " ":
                out.append(" ")
                pos.append(i)
            i += 1
            continue
        if _invisible(c):
            i += 1
            continue
        if c in _QUOTE_CHARS:
            c = '"'
        for ch in c.lower().replace("ё", "е").translate(_LOOKALIKE):
            out.append(ch)
            pos.append(i)
        i += 1
    if out and out[-1] == " ":
        out.pop()
        pos.pop()
    return "".join(out), pos if places is None else [places[p] for p in pos]


def clean_anchor(raw: str) -> str:
    """Фрагмент исходного текста для подсветки: те же правила переносов и дефисов, что в normalize,
    но с исходными буквами, регистром и знаками. normalize(clean_anchor(x))[0] == normalize(x)[0]."""
    raw = unicodedata.normalize("NFC", raw)
    out: list[str] = []
    i, n = 0, len(raw)
    while i < n:
        c = raw[i]
        if (c in _DASH_CHARS or c in "-\u00ad") and out and out[-1] != " ":
            j = _after_hyphen(raw, i)
            if j > i + 1 and j < n and out[-1].isalpha() and raw[j].isalpha():
                i = j                       # перенос слова: «ветро-\nвое» → «ветровое»
                continue
            if c != "\u00ad" and j > i + 1:
                out.append(c)
                i = j                       # «5-\n10» → «5-10»
                continue
        if c.isspace():
            if out and out[-1] != " ":
                out.append(" ")
            i += 1
            continue
        if not _invisible(c):
            out.append(c)
        i += 1
    return "".join(out).strip()


@dataclass
class DocText:
    """Текст документа по страницам и его нормализованная форма (считается один раз на документ);
    ocr и image — как у Extracted: страницы, распознанные OCR, и сканы, которые нечем было распознать."""
    pages: list[str]
    norm: list[tuple[str, list[int]]]
    ocr: frozenset[int] = frozenset()
    image: frozenset[int] = frozenset()

    @classmethod
    def of(cls, pages: list[str], ocr: frozenset[int] = frozenset(), image: frozenset[int] = frozenset()) -> DocText:
        return cls(pages, [normalize(t) for t in pages], ocr, image)


def find_quote(doc: DocText, quote: str, page: int | None = None) -> Verdict:
    """Цитата: на указанной странице → ok; на другой (ближайшей к указанной) → moved;
    нечётко (для цитат от FUZZY_MIN_LEN символов) → fuzzy; иначе not_found. На страницах, распознанных OCR,
    порог нечёткого совпадения ниже (FUZZY_SCORE_OCR). Цитата ищется в пределах одной страницы: цитата через
    разрыв страницы не находится."""
    q, _ = normalize(quote)
    if not q:
        return Verdict("not_found")
    want = page - 1 if page else None
    hits = [i for i, (t, _) in enumerate(doc.norm) if q in t]
    if hits:
        if want is None or want in hits:
            i, verdict = (hits[0] if want is None else want), "ok"
        else:
            i, verdict = min(hits, key=lambda h: abs(h - want)), "moved"
        start = doc.norm[i][0].index(q)
        return Verdict(verdict, i + 1, _anchor(doc, i, start, start + len(q)))
    if len(q) >= FUZZY_MIN_LEN:
        best_i, best = -1, None
        for i, (t, _) in enumerate(doc.norm):
            if len(t) < len(q):
                continue
            cutoff = FUZZY_SCORE_OCR if i + 1 in doc.ocr else FUZZY_SCORE
            al = fuzz.partial_ratio_alignment(q, t, score_cutoff=cutoff)
            if al is not None and (best is None or (al.score, i == want) > (best.score, best_i == want)):
                best_i, best = i, al
        if best is not None:
            return Verdict("fuzzy", best_i + 1, _anchor(doc, best_i, best.dest_start, best.dest_end, whole_words=True),
                           best.score)
    return Verdict("not_found")


def _anchor(doc: DocText, i: int, start: int, end: int, whole_words: bool = False) -> str:
    """Исходный текст страницы i, соответствующий [start, end) нормализованного текста.
    whole_words — расширить до границ слов: окно нечёткого совпадения может начаться с середины слова.
    Фрагмент с дефиса, за которым пробел («+/- 0,2» → «+/-0,2»), берётся со знаком перед дефисом:
    без него normalize оставит пробел, и подсветка не найдётся как цитата."""
    raw, (text, pos) = doc.pages[i], doc.norm[i]
    while (start > 0 and text[start] == "-" and text[start - 1] != " "
           and _after_hyphen(raw, pos[start]) > pos[start] + 1):
        start -= 1
    a, b = pos[start], letter_end(raw, pos[end - 1])
    if whole_words:
        while a > 0 and (raw[a - 1].isalnum() or unicodedata.combining(raw[a - 1])):
            a -= 1
        while b < len(raw) and (raw[b].isalnum() or unicodedata.combining(raw[b])):
            b += 1
    return clean_anchor(raw[a:b])


_REF = r"[А-ЯA-Z]?\.?\d+(?:\.\d+)*"
_NOT_LETTER = r"(?![А-Яа-яЁёA-Za-z])"


def _spaced(word: str) -> str:
    """«Т а б л и ц а»: в нормативах заголовки набирают вразрядку."""
    return "[ \t]*".join(map(re.escape, word))


def _number(ref: str) -> str:
    """«6.1» совпадает и с «6 .1» — разрядка доходит до номера."""
    return r"[ \t]*\.[ \t]*".join(map(re.escape, ref.split(".")))


def _words(text: str) -> str:
    return r"\s+".join(map(re.escape, text.split()))


_TABLE = _spaced("Таблица")
_APPENDIX = f"(?:{_spaced('Приложение')}|{_spaced('ПРИЛОЖЕНИЕ')})"


def _letter(ref: str) -> str:
    """Буква приложения: «е», «Е» и латинская «E» — одно и то же."""
    cyr = ref.upper().translate(_LOOKALIKE_UPPER)
    lat = cyr.translate(_TO_LATIN)
    return f"[{re.escape(cyr)}{re.escape(lat)}]" if lat != cyr else re.escape(cyr)


def _section(ref: str) -> list[str]:
    """Раздел заметки «A / B»: сначала заголовок «# B», потом слова «B» целиком в тексте (не «Снег» внутри «Снеговая»)."""
    parts = [p for p in re.split(r"\s*/\s*", ref) if p.strip()]
    words = _words(parts[-1] if parts else ref.strip())
    return [rf"^#{{1,6}}[ \t]*(?P<a>{words})[ \t]*$", rf"(?<!\w)(?P<a>{words})(?!\w)"]


# (ссылка в локаторе, как это место выглядит в тексте документа: список шаблонов, пробуются по порядку);
# группа «a» — текст для подсветки.
# Проверено на двух сводах правил: верные страницы почти для всех локаторов.
_LOCATOR_RULES = [
    # заголовок таблицы: после номера тире или конец строки («Таблица 5.1, графа …» в ячейках — ссылка)
    (re.compile(rf"табл(?:ица|ицы|ице|ицу|ицей|\.)?\s*({_REF})", re.I),
     lambda r: [rf"^[ \t]*(?P<a>{_TABLE}\s+{_number(r)})(?![ \t]*\.?[ \t]*\d)(?=[ \t]*(?:[-–—]|$))"]),
    # номер формулы в конце строки
    (re.compile(r"(?:формул[аыеу]|ф\.)\s*\(([^)]+)\)", re.I),
     lambda r: [rf"(?P<a>\({_number(r)}\))[ \t]*$"]),
    # пункт в начале строки, дальше заглавная буква («11.4 соответственно» — не пункт)
    (re.compile(r"(?:п\.|пункт[а-я]*)\s*(\d+(?:\.\d+)+)", re.I),
     lambda r: [rf"^[ \t]*(?P<a>{_number(r)})\.?[ \t]+(?=[А-ЯЁA-Z])"]),
    # буква приложения: заглавная — всегда («Приложение Б таблица Б.1»); строчная — если за ней не слово
    # со строчной буквы, иначе это предлог или союз: «приложение к приказу», «приложения и табл. 11.1».
    # Окончание падежа — не буква: «приложением Д» — приложение Д, а не М
    (re.compile(rf"прил(?:ожени(?:ями|ях|ям|ем|[еяию])|\.)?\s*(?<![А-Яа-яЁёA-Za-z])"
                rf"((?-i:[А-ЯA-Z])|[а-яёa-z](?!\s+(?-i:[а-яёa-z]))){_NOT_LETTER}", re.I),
     lambda r: [rf"^[ \t]*(?P<a>{_APPENDIX}\s+{_letter(r)}){_NOT_LETTER}"]),
    # раздел заметки: «раздел «Нагрузки / Снег»» → заголовок «Снег»
    (re.compile(r"раздел[а-я]*\s*«([^»]*[^\s»][^»]*)»", re.I), _section),
]
_ROW = re.compile(r"строк[аи]\s*«([^»]+)»", re.I)
# заголовок любой таблицы — как в правиле таблицы: после номера (бывает с буквой: «В.3а») тире или конец строки
# («Таблица 6.1, графа 3» в начале строки — ссылка в тексте)
_ANY_TABLE = re.compile(rf"^[ \t]*{_TABLE}\s+[А-ЯA-Z]?[ \t]*\.?[ \t]*\d+(?:[ \t]*\.[ \t]*\d+)*[а-я]?"
                        r"[ \t]*(?:[-–—]|$)", re.M)
# строка оглавления: отточие — четыре и больше точек или «…»; найденное в такой строке — не само место в тексте
_TOC_LINE = re.compile(r"(?:\.\s*){4,}|…")
# строка с отточием при подсчёте строк страницы оглавления — четыре и больше точек или многоточий подряд:
# одиночное «…» бывает в формулах и таблицах («D1; D2; …; Dn»)
_TOC_PAGE = re.compile(r"(?:[.…]\s*){4,}")
TOC_MIN_LINES = 3         # строк с отточиями на странице оглавления


def find_locator(doc: DocText, locator: str) -> Verdict:
    """Страница по локатору: ссылки из него ищутся в тексте в порядке появления в локаторе;
    оглавление пропускается — и строки с отточиями, и страницы, где таких строк не меньше TOC_MIN_LINES
    (строка оглавления переносится, и отточия оказываются на следующей строке);
    «строка «Самара»» уточняет страницу внутри многостраничной таблицы
    (поиск строки — от заголовка до заголовка следующей таблицы, а не до конца документа)."""
    refs = sorted(((m.start(), make(m.group(1))) for rx, make in _LOCATOR_RULES for m in rx.finditer(locator)),
                  key=lambda x: x[0])
    row = _ROW.search(locator)
    toc: dict[int, bool] = {}
    for _, patterns in refs:
        for pattern in patterns:
            rx = re.compile(pattern, re.M)
            for i, text in enumerate(doc.pages):
                for m in rx.finditer(text):
                    if _TOC_LINE.search(_line(text, m.start())):
                        continue
                    if i not in toc:
                        toc[i] = _is_toc(text)
                    if toc[i]:
                        break
                    if row:
                        j = _row_page(doc, i, m.end(), row.group(1))
                        if j is not None:
                            return Verdict("by_locator", j + 1, row.group(1))
                    return Verdict("by_locator", i + 1, clean_anchor(m.group("a")))
    return Verdict("unresolved")


def _is_toc(text: str) -> bool:
    """Страница оглавления: не меньше TOC_MIN_LINES строк с отточиями."""
    return sum(1 for line in text.splitlines() if _TOC_PAGE.search(line)) >= TOC_MIN_LINES


def _row_page(doc: DocText, i: int, at: int, row: str) -> int | None:
    """Индекс страницы со строкой таблицы, заголовок которой на странице i кончается в позиции at.
    Поиск идёт от заголовка до следующего заголовка таблицы: текст выше нашего заголовка — хвост предыдущей
    таблицы; на странице следующего заголовка смотрим только текст выше него (там может быть хвост нашей)."""
    for j in range(i, len(doc.pages)):
        text = doc.pages[j]
        start = at if j == i else 0
        nxt = _ANY_TABLE.search(text, start)
        if row in text[start: nxt.start() if nxt else len(text)]:
            return j
        if nxt:
            break
    return None


def _line(text: str, at: int) -> str:
    start = text.rfind("\n", 0, at) + 1
    end = text.find("\n", at)
    return text[start: end if end >= 0 else len(text)]


def judge(doc: DocText | None, quote: str = "", page: int | None = None, locator: str = "") -> Verdict:
    """Сверка источника с текстом файла (doc=None — у файла нет текста): по цитате, иначе по локатору.
    Одностраничный документ без цитаты — ok: ссылка и так ведёт в нужный документ."""
    if doc is None:
        return Verdict("no_text")
    if quote.strip():
        return find_quote(doc, quote, page)
    v = find_locator(doc, locator) if locator.strip() else Verdict("unresolved")
    if v.verdict == "unresolved" and len(doc.pages) == 1:
        return Verdict("ok", 1)
    return v
