"""Выделения документа (литература, lit-36; спецификация 9.5 и 7.1).

Дорог две, и они равны: выделения, сохранённые в самом PDF (PyMuPDF, для любого PDF, с Zotero и без), и выделения
Zotero (zotero_annotation, при галочке «Заметки и выделения»). Одно и то же выделение из PDF и из Zotero — одна
строка: та же страница и тот же текст с точностью до пробелов и дефисов; комментарий и цвет берутся у Zotero.

  of_pdf(file) — выделения и подчёркивания PDF: [{page, page_label, text, comment, color, kind}];
  join(pdf, zotero) — одна строка на выделение;
  for_document(conn, store, id) — строки для карточки или файла (GET /documents/{id}/highlights);
  to_record(conn, store, docs, hid, agent=…) — «В запись» (POST /highlights/{id}/record).

Выделения — выбор человека: инструменты программ их не отдают никогда (глава 11), здесь только адреса человека.
Показ выделений Zotero не спрашивает: они уже в базе, файл ищется без вопроса; «В запись» берёт файл как любое
нажатие (objects.locate), а файл, которого amemo ещё не читал, читает сейчас (zotero.files.read_card, 9.3). Запись,
сделанная из выделения, потом не меняется, что бы ни случилось с выделением (П9.19). Использованное выделение
показывает свою запись вместо кнопки (П9.9).
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
import uuid
from pathlib import Path

import psycopg

from . import cards, check, objects
from .ocfl_store import ObjectStore

KINDS = ("highlight", "underline")
_SPACE_DASH = re.compile(r"[\s\-\u00ad\u2010\u2011\u2012\u2013\u2014]+")
_CYRILLIC = re.compile(r"[А-Яа-яЁё]")
TITLE = 80


class HighlightError(ValueError):
    """Отказ: code — not_found (нет такого документа или выделения), highlight_no_file (файла выделения у amemo
    нет, и читать у Zotero нечего), highlight_refused (запись не прошла проверку)."""

    def __init__(self, code: str, message: str, status: int = 404):
        super().__init__(message)
        self.code, self.status = code, status


def norm(text: str | None) -> str:
    """Текст для сравнения: без различия в пробелах и дефисах (перенос строки в PDF), в NFC."""
    return _SPACE_DASH.sub("", unicodedata.normalize("NFC", text or "")).casefold()


def _hash(text: str) -> str:
    return hashlib.sha256(norm(text).encode()).hexdigest()[:16]


def _mark(h: dict) -> str:
    """Отпечаток выделения PDF для его id: текст и комментарий — два выделения тех же слов на одной странице с
    разными комментариями — два выделения (read-5 pages-3)."""
    return _hash(f"{h['text']}\n{h.get('comment') or ''}")


def _hex(color) -> str | None:
    if not color or len(color) != 3:
        return None
    return "#" + "".join(f"{max(0, min(255, round(c * 255))):02x}" for c in color)


# a PDF from outside must not hold a thread and a connection of the service for minutes (read-5 pages-6): at most so
# many annotations a file and quadrilaterals an annotation, texts cut as in annotations.py, a few seconds in all
MAX_ANNOTS = 2000
MAX_QUADS = 200
TEXT_MAX = 20000
DEADLINE = 4.0
_CACHE: dict[tuple, list[dict]] = {}
_CACHE_SIZE = 16


def of_pdf(file: Path) -> list[dict]:
    """Выделения и подчёркивания, сохранённые в PDF: текст под четырёхугольниками выделения (слова, центр которых в
    нём), страница файла (с единицы), печатная (подпись страницы), комментарий и цвет. Битый или зашифрованный PDF —
    пустой список: это не ошибка Zotero и не повод ронять карточку. Пределы MAX_ANNOTS, MAX_QUADS и DEADLINE: сверх
    них — то, что успели прочесть; ответ помнится по пути, размеру и времени файла."""
    try:
        st = Path(file).stat()
        key = (str(file), st.st_size, st.st_mtime_ns)
    except OSError:
        return []
    if key in _CACHE:
        return [dict(h) for h in _CACHE[key]]
    out = _read_pdf(file)
    if len(_CACHE) >= _CACHE_SIZE:
        _CACHE.pop(next(iter(_CACHE)))
    _CACHE[key] = out
    return [dict(h) for h in out]


def _read_pdf(file: Path) -> list[dict]:
    import time

    import pymupdf

    out: list[dict] = []
    until = time.monotonic() + DEADLINE
    seen = 0
    try:
        with pymupdf.open(file) as doc:
            if not doc.is_pdf or doc.needs_pass:
                return []
            for page in doc:
                if seen >= MAX_ANNOTS or time.monotonic() > until:
                    break
                annots = list(page.annots(types=(pymupdf.PDF_ANNOT_HIGHLIGHT, pymupdf.PDF_ANNOT_UNDERLINE)))
                if not annots:
                    continue
                words = page.get_text("words")
                for annot in annots:
                    seen += 1
                    if seen > MAX_ANNOTS or time.monotonic() > until:
                        break
                    verts = (annot.vertices or [])[:MAX_QUADS * 4]
                    rects = [pymupdf.Quad(verts[i:i + 4]).rect for i in range(0, len(verts) - 3, 4)] or [annot.rect]
                    picked = []
                    for w in words:
                        cx, cy = (w[0] + w[2]) / 2, (w[1] + w[3]) / 2
                        if any(r.x0 <= cx <= r.x1 and r.y0 <= cy <= r.y1 for r in rects):
                            picked.append(w[4])
                    text = " ".join(picked).strip()[:TEXT_MAX]
                    if not text:
                        continue
                    info = annot.info or {}
                    out.append({
                        "page": page.number + 1, "page_label": page.get_label() or None, "text": text,
                        "comment": (info.get("content") or "").strip()[:TEXT_MAX] or None,
                        "color": _hex((annot.colors or {}).get("stroke")),
                        "kind": "highlight" if annot.type[0] == pymupdf.PDF_ANNOT_HIGHLIGHT else "underline"})
    except (RuntimeError, ValueError, OSError, pymupdf.mupdf.FzErrorBase):
        return []
    return out


def join(pdf: list[dict], zotero: list[dict]) -> list[dict]:
    """Одна строка на выделение. Выделение Zotero и то же выделение PDF (страница файла и текст без различия в
    пробелах и дефисах) — строка Zotero: комментарий и цвет у Zotero, пустые берутся у PDF (П9.18)."""
    by_place = {(z["page"], norm(z["text"])): z for z in zotero if z.get("page")}
    rest = []
    for p in pdf:
        z = by_place.get((p["page"], norm(p["text"])))
        if z is None:
            rest.append(p)
            continue
        z["comment"] = z.get("comment") or p.get("comment")
        z["color"] = z.get("color") or p.get("color")
        z["page_label"] = z.get("page_label") or p.get("page_label")
    rows = [*zotero, *rest]
    rows.sort(key=lambda r: (r.get("page") or 10**9, r.get("sort") or "", r.get("order", 0)))
    return rows


# --- документ


def _latest(conn, object_id: uuid.UUID) -> tuple[int, str] | None:
    row = conn.execute("SELECT n, digest FROM object_version WHERE object_id = %s AND digest IS NOT NULL "
                       "ORDER BY n DESC LIMIT 1", (object_id,)).fetchone()
    return (row[0], row[1]) if row else None


def _files(conn, oid: uuid.UUID) -> tuple[list[uuid.UUID], list[tuple[str, str]], bool] | None:
    """(файлы, вложения Zotero (библиотека, ключ), это карточка) документа id или None: нет ни карточки, ни файла."""
    card = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (oid,)).fetchone()
    if card is not None:
        payload = card[0] if isinstance(card[0], dict) else {}
        files: list[uuid.UUID] = []
        for s in payload.get("sources") or []:
            ref = s.get("object") if isinstance(s, dict) else None
            if isinstance(ref, str) and ref.startswith("obj:"):
                try:
                    files.append(uuid.UUID(ref[4:]))
                except ValueError:
                    pass
        own = cards.or_joined("atom_id", "%(card)s::uuid")      # with the rows of a card joined into this one
        attachments = [(r[0], r[1]) for r in conn.execute(
            "SELECT library, attachment_key FROM zotero_item WHERE " + own + " AND attachment_key <> '' AND "
            "gone_at IS NULL ORDER BY library, attachment_key", {"card": oid})]
        for r in conn.execute("SELECT object_id FROM zotero_item WHERE " + own + " AND object_id IS NOT NULL",
                              {"card": oid}):
            files.append(r[0])
        return list(dict.fromkeys(files)), attachments, True
    if conn.execute("SELECT 1 FROM object_version WHERE object_id = %s LIMIT 1", (oid,)).fetchone() is None:
        return None
    attachments = [(r[0], r[1]) for r in conn.execute(
        "SELECT library, attachment_key FROM zotero_item WHERE object_id = %s AND attachment_key <> '' AND "
        "gone_at IS NULL ORDER BY library, attachment_key", (oid,))]
    return [oid], attachments, False


def _enabled(conn, library: str) -> bool:
    from .zotero import files
    return files._enabled(conn, library)


def _attached(conn, library: str, attachment: str) -> tuple | None:
    """(файл, версия) вложения Zotero, которое amemo уже прочитал, или None."""
    return conn.execute("SELECT object_id, n FROM zotero_item WHERE library = %s AND attachment_key = %s AND "
                        "object_id IS NOT NULL ORDER BY seen_at DESC LIMIT 1", (library, attachment)).fetchone()


def _zotero_rows(conn, attachments: list[tuple[str, str]]) -> list[dict]:
    from .zotero import files as zotero_files
    out = []
    for library, key in attachments:
        if not _enabled(conn, library):
            continue
        obj = _attached(conn, library, key)
        # a file amemo has not read yet is read by the press «В запись» (9.3)
        unread = obj is None and conn.execute(
            "SELECT 1 FROM zotero_item WHERE library = %s AND attachment_key = %s AND atom_id IS NOT NULL AND "
            "gone_at IS NULL AND link_mode = ANY(%s) LIMIT 1",
            (library, key, list(zotero_files.LINK_FILES))).fetchone() is not None
        for r in conn.execute(
                "SELECT a.annotation_key, a.page_index, a.page_label, a.sort_index, a.text, a.comment, a.color, "
                "a.author, a.atom_id, a.kind FROM zotero_annotation a "
                "WHERE a.library = %s AND a.attachment_key = %s AND a.gone_at IS NULL AND a.kind = ANY(%s) AND "
                "a.text IS NOT NULL ORDER BY a.sort_index NULLS LAST, a.annotation_key", (library, key, list(KINDS))):
            out.append({
                "id": f"z.{library.replace(':', '-')}.{r[0]}", "page": r[1] + 1 if r[1] is not None else None,
                "page_label": r[2], "sort": r[3] or "", "text": r[4], "comment": r[5], "color": r[6],
                # чужое выделение групповой библиотеки — с именем автора (9.5)
                "author": r[7] if library != "user" else None,
                "record_atom": r[8], "object": obj[0] if obj else None, "unread": unread, "kind": r[9]})
    return out


def _pdf_rows(conn, store: ObjectStore, files: list[uuid.UUID]) -> list[dict]:
    out = []
    for object_id in files:
        latest = _latest(conn, object_id)
        if latest is None:
            continue
        try:
            path, how = objects._find(conn, store, object_id, latest[0])   # без вопроса Zotero: только открыть экран
        except objects.ObjectError:
            continue
        if path is None or how == "not_downloaded" or not _is_pdf(path):
            continue
        for i, h in enumerate(of_pdf(path)):
            out.append({**h, "id": f"p.{object_id}.{latest[0]}.{h['page']}.{_mark(h)}", "order": i,
                        "object": object_id, "author": None, "record_atom": None})
    return out


def _is_pdf(path: Path) -> bool:
    try:
        with open(path, "rb") as f:
            return f.read(5) == b"%PDF-"
    except OSError:
        return False


RETIRED = ("rejected", "deprecated", "superseded")


def _live(conn, atom) -> bool:
    """Запись есть и не снята: снятая (отклонена, устарела, слита) не держит выделение (read-5 pages-5)."""
    return atom is not None and conn.execute(
        "SELECT 1 FROM atom_current c JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = %s AND a.status <> ALL(%s)",
        (atom, list(RETIRED))).fetchone() is not None


def _used(conn, files: list[uuid.UUID]) -> dict[tuple, list[tuple[uuid.UUID, str]]]:
    """Живые записи, которые уже цитируют эти файлы: (файл, страница, текст для сравнения) → [(запись, её текст для
    сравнения)] — по тексту записи различаются выделения тех же слов с разными комментариями."""
    if not files:
        return {}
    out: dict[tuple, list[tuple[uuid.UUID, str]]] = {}
    for object_id, selectors, quote, atom_id, body in conn.execute(
            "SELECT s.object_id, s.selectors, s.quote, c.atom_id, c.payload->'body' FROM source s JOIN atom_current c "
            "ON c.id = s.atom_revision_id JOIN atom a ON a.id = c.atom_id WHERE s.object_id = ANY(%s) "
            "AND s.quote IS NOT NULL AND a.status <> ALL(%s) ORDER BY c.atom_id", (files, list(RETIRED))):
        page = next((str(s.get("value")) for s in selectors or [] if isinstance(s, dict) and s.get("type") == "page"),
                    None)
        text = " ".join(str(v) for v in body.values()) if isinstance(body, dict) else ""
        out.setdefault((object_id, page, norm(quote)), []).append((atom_id, norm(text)))
    return out


def _pick(found: list[tuple[uuid.UUID, str]] | None, text: str, comment: str | None, alone: bool) -> uuid.UUID | None:
    """Запись этого выделения: та, чей текст — его комментарий (или цитата без комментария); одно выделение этих
    слов на странице — любая первая."""
    if not found:
        return None
    want = norm(comment or text)
    exact = next((a for a, body in found if body == want), None)
    return exact if exact is not None or not alone else found[0][0]


def _last_failed(conn) -> bool:
    """Последнее «Прочитать» / «Обновить» Zotero не получило выделений («Zotero не отдал выделения.»)."""
    row = conn.execute("SELECT params FROM doc_job WHERE kind = 'zotero' AND state IN ('done', 'failed') "
                       "ORDER BY started_at DESC LIMIT 1").fetchone()
    result = (row[0] or {}).get("result") if row else None
    return bool(isinstance(result, dict) and result.get("notes_failed"))


def _rows(conn, store: ObjectStore, oid: uuid.UUID) -> tuple[list[dict], bool, bool]:
    found = _files(conn, oid)
    if found is None:
        raise HighlightError("not_found", "no document card or file with this id")
    files, attachments, _ = found
    zotero = _zotero_rows(conn, attachments)
    files = list(dict.fromkeys([*files, *(z["object"] for z in zotero if z["object"] is not None)]))
    rows = join(_pdf_rows(conn, store, files), zotero)
    used = _used(conn, files)
    place = lambda r: (r.get("object"), str(r["page"]) if r.get("page") else None, norm(r["text"]))  # noqa: E731
    twins: dict[tuple, int] = {}
    for r in rows:
        twins[place(r)] = twins.get(place(r), 0) + 1
    for r in rows:
        atom = r.pop("record_atom", None)
        if not _live(conn, atom):
            atom = None
        if atom is None and r.get("object") is not None:
            atom = _pick(used.get(place(r)), r["text"], r.get("comment"), twins[place(r)] == 1)
        r["record"] = f"atm:{atom}" if atom else None
    return rows, bool(attachments), any(_enabled(conn, lib) for lib, _ in attachments)


def for_document(conn: psycopg.Connection, store: ObjectStore, oid: uuid.UUID) -> dict:
    """GET /documents/{id}/highlights: id — карточка или файл. Ответ: {highlights: [{id, text, page, page_label,
    comment, color, author, record, can}], failed}. can — «В запись» сработает (есть страница и файл: уже у amemo или
    ещё не прочитанный из Zotero); record — запись, уже сделанная из выделения: кнопки у него нет. failed — строка
    «Zotero не отдал выделения.»"""
    rows, zotero, on = _rows(conn, store, oid)
    out = [{"id": r["id"], "text": r["text"], "page": r.get("page"), "page_label": r.get("page_label"),
            "comment": r.get("comment"), "color": r.get("color"), "author": r.get("author"), "record": r["record"],
            "can": (r["record"] is None and (r.get("object") is not None or bool(r.get("unread")))
                    and r.get("page") is not None)}
           for r in rows]
    return {"highlights": out, "failed": bool(zotero and on and _last_failed(conn))}


# --- «В запись»


def _parse(hid: str) -> tuple:
    """id выделения: z.<библиотека>.<ключ> (user или group-<номер>) или p.<файл>.<версия>.<страница>.<отпечаток>."""
    parts = hid.split(".")
    try:
        if parts[0] == "z" and len(parts) == 3 and re.fullmatch(r"[A-Z0-9]{8}", parts[2]) and (
                parts[1] == "user" or re.fullmatch(r"group-\d+", parts[1])):
            return "z", parts[1].replace("-", ":", 1), parts[2]
        if parts[0] == "p" and len(parts) == 5 and re.fullmatch(r"[0-9a-f]{16}", parts[4]):
            n, page = int(parts[2]), int(parts[3])
            if n >= 1 and page >= 1:
                return "p", uuid.UUID(parts[1]), n, page, parts[4]
    except ValueError:
        pass
    raise HighlightError("not_found", "no highlight with this id")


def _page_marks(conn, store: ObjectStore, object_id, n: int, page: int) -> list[dict]:
    """Выделения PDF этой страницы (для того, есть ли у слов близнец); файла нет — пусто."""
    try:
        path = objects.locate(conn, store, object_id, n)
    except (objects.ObjectError, objects.NotHere):
        return []
    return [h for h in of_pdf(path) if h["page"] == page] if _is_pdf(path) else []


def _title(text: str) -> str:
    text = " ".join(text.split())
    if len(text) <= TITLE:
        return text
    cut = text[:TITLE].rsplit(" ", 1)[0] or text[:TITLE]
    return cut.rstrip(" ,;:—-") + "…"


def to_record(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, hid: str, *, agent: str,
              forbidden: tuple = ()) -> dict:
    """«В запись»: запись с файлом, страницей файла, печатной страницей и цитатой; комментарий становится текстом
    записи (7.1). Выделение уже дало запись — ответ та же запись, второй нет. Файл, которого amemo ещё не читал,
    читается сейчас (forbidden — папки amemo, как у «Прочитать файлы»). Ответ: {record, created}."""
    parsed = _parse(hid)
    if parsed[0] == "z":
        _, library, key = parsed
        row = conn.execute("SELECT a.attachment_key, a.page_index, a.page_label, a.text, a.comment, a.atom_id "
                           "FROM zotero_annotation a WHERE a.library = %s AND a.annotation_key = %s AND "
                           "a.gone_at IS NULL AND a.kind = ANY(%s)", (library, key, list(KINDS))).fetchone()
        if row is None or not row[3] or not _enabled(conn, library):
            raise HighlightError("not_found", "no highlight with this id")
        attachment, index, label, text, comment, made = row
        if _live(conn, made):
            return {"record": f"atm:{made}", "created": False}
        obj = _attached(conn, library, attachment)
        if obj is None and index is not None:
            from .zotero import files as zotero_files
            for (card,) in conn.execute("SELECT atom_id FROM zotero_item WHERE library = %s AND attachment_key = %s "
                                        "AND atom_id IS NOT NULL", (library, attachment)).fetchall():
                zotero_files.read_card(conn, store, card, agent=agent, forbidden=forbidden, only=attachment)
            obj = _attached(conn, library, attachment)
        if obj is None or index is None:
            raise HighlightError("highlight_no_file", "amemo has no file of this highlight yet", 409)
        object_id = obj[0]
        latest = _latest(conn, object_id)
        if latest is None:
            raise HighlightError("highlight_no_file", "amemo has no file of this highlight yet", 409)
        n, digest = latest
        page = index + 1
        if not comment or not label:
            # the comment shown beside the row may come from the same highlight in the PDF (join; read-5 pages-4)
            try:
                path = objects.locate(conn, store, object_id, n)
            except (objects.ObjectError, objects.NotHere):
                path = None
            twin = next((h for h in of_pdf(path) if h["page"] == page and norm(h["text"]) == norm(text)),
                        None) if path is not None and _is_pdf(path) else None
            if twin is not None:
                comment = comment or twin.get("comment")
                label = label or twin.get("page_label")
    else:
        _, object_id, n, page, digest16 = parsed
        version = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                               (object_id, n)).fetchone()
        if version is None or version[0] is None:
            raise HighlightError("not_found", "no highlight with this id")
        digest = version[0]
        try:
            path = objects.locate(conn, store, object_id, n)
        except (objects.ObjectError, objects.NotHere):
            raise HighlightError("not_found", "the file of this highlight is not here") from None
        found = next((h for h in of_pdf(path) if h["page"] == page and _mark(h) == digest16), None)
        if found is None:
            raise HighlightError("not_found", "no highlight with this id")
        text, comment, label = found["text"], found["comment"], found["page_label"]
        library = key = None
    twins = sum(1 for h in _page_marks(conn, store, object_id, n, page) if norm(h["text"]) == norm(text))
    if library is not None:
        twins = max(twins, sum(1 for (t,) in conn.execute(
            "SELECT text FROM zotero_annotation WHERE library = %s AND attachment_key = %s AND page_index = %s "
            "AND gone_at IS NULL AND kind = ANY(%s)", (library, attachment, index, list(KINDS)))
            if norm(t) == norm(text)))
    used = _pick(_used(conn, [object_id]).get((object_id, str(page), norm(text))), text, comment, twins <= 1)
    if used is not None:
        if library is not None:
            conn.execute("UPDATE zotero_annotation SET atom_id = %s WHERE library = %s AND annotation_key = %s",
                         (used, library, key))
        return {"record": f"atm:{used}", "created": False}
    slot = "ru" if _CYRILLIC.search(comment or text) else "en"
    title = _title(comment or text)
    selector: dict = {"type": "page", "value": str(page)}
    if label:
        selector["label"] = label
    body = {"ref": "@h0", "kind": "note", "label": {slot: title}, "summary_plain": {slot: title},
            "body": {slot: comment or text},
            "sources": [{"object": f"obj:{object_id}", "object_version": n, "digest": digest,
                         "selectors": [selector], "quote": text}]}
    result = check.submit(conn, store, docs, [check.Proposal("atom", body)], agent=agent, reason="highlight")
    if result.state != "approved" or not result.records:
        raise HighlightError("highlight_refused", "the record of this highlight did not pass the check", 422)
    atom = uuid.UUID(str(result.records[0]["record_id"]))
    if library is not None:
        conn.execute("UPDATE zotero_annotation SET atom_id = %s WHERE library = %s AND annotation_key = %s",
                     (atom, library, key))
    return {"record": f"atm:{atom}", "created": True}
