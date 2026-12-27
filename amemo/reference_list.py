"""Карточки для списка литературы (литература 8.4, lit-23b): из выбранных записей, папки, тега, карточек или меток —
или все карточки «Документов» («Экспорт» и «Список» в «Ещё»).

Карточки идут в порядке цитирования: записи по порядку (папка и тег — по времени записи), источники записи — по
номеру. Что считается карточкой записи:
- запись сама карточка (вид document с блоком bib);
- держатель источника (sources[].edition): карточка, а у редакции — карточка её edition_of;
- источник без держателя (записи до lit-14b): единственная действующая карточка, у которой этот файл — собственный
  источник (без цитаты). Две такие — ничего: список не угадывает.
Одна карточка в списке один раз. Запись без карточек ничего не даёт; это не ошибка.
"""
from __future__ import annotations

import os
import uuid
from pathlib import Path

from psycopg.types.json import Jsonb

from . import cards, records, visibility
from .cite import citekeys

RETIRED = ("rejected", "deprecated", "superseded")
MAX_RECORDS = 5000


class ListError(Exception):
    def __init__(self, code: str, message: str, **details):
        super().__init__(message)
        self.code, self.details = code, details


def _ids(conn, refs: list[str]) -> list[uuid.UUID]:
    out = []
    for ref in refs:
        if not isinstance(ref, str) or not ref:
            raise ListError("bad_request", "refs: a list of record references is required")
        try:
            out.append(records.resolve(conn, ref, follow_merge=True)[1])
        except records.RecordNotFound:
            raise ListError("not_found", f"{ref}: no such record", ref=ref) from None
        except records.RecordError as e:
            raise ListError("bad_request", str(e), ref=ref) from None
    return out


def _in_folder(conn, path: str) -> list[uuid.UUID]:
    return [r[0] for r in conn.execute(
        "SELECT id FROM atom WHERE (folder = %(p)s OR starts_with(folder, %(p)s || '/')) AND status <> ALL(%(r)s) "
        "ORDER BY id LIMIT %(n)s", {"p": path, "r": list(RETIRED), "n": MAX_RECORDS})]


def _with_tag(conn, tag: str) -> list[uuid.UUID]:
    return [r[0] for r in conn.execute(
        "SELECT a.id FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE c.payload -> 'tags' @> %s "
        "AND a.status <> ALL(%s) ORDER BY a.id LIMIT %s", (Jsonb([tag]), list(RETIRED), MAX_RECORDS))]


def _every_card(conn) -> list[uuid.UUID]:
    """Все карточки «Документов», по времени записи; без предела, чтобы файл всей библиотеки не был её частью."""
    from . import document_list
    return [r[0] for r in conn.execute(
        "SELECT a.id FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE a.kind = 'document' "
        f"AND c.payload ? 'bib' AND a.status <> ALL(%s) AND {visibility.sql('a')} AND {document_list.shown()} "
        "ORDER BY a.id", (list(RETIRED),))]


def _card_row(conn, atom_id) -> tuple | None:
    """(id, bib, статус) действующей карточки или None."""
    # a card hidden from the call (a private card, another crystal) is not a card here: its text never reaches a list
    row = conn.execute("SELECT a.id, c.payload, a.status FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                       "WHERE a.id = %s AND a.kind = 'document' AND c.payload ? 'bib' AND a.status <> ALL(%s) "
                       f"AND {visibility.sql('a')}", (atom_id, list(RETIRED))).fetchone()
    return row if row and isinstance(row[1].get("bib"), dict) else None


def _holder_card(conn, holder) -> uuid.UUID | None:
    # a card joined into another (merged_into) leads to the card that stays: the quote still names the joined one
    holder = records.follow(conn, holder)
    if _card_row(conn, holder):
        return holder
    row = conn.execute("SELECT edition_of FROM edition WHERE atom_id = %s", (holder,)).fetchone()
    card = records.follow(conn, row[0]) if row else None
    return card if card is not None and _card_row(conn, card) else None


def _file_card(conn, object_id) -> uuid.UUID | None:
    rows = conn.execute(
        "SELECT DISTINCT a.id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
        "JOIN atom a ON a.id = r.atom_id WHERE a.kind = 'document' AND r.payload ? 'bib' AND a.status <> ALL(%s) "
        f"AND s.object_id = %s AND s.quote IS NULL AND {visibility.sql('a')} AND {cards.not_copy()} LIMIT 2",
        (list(RETIRED), object_id)).fetchall()
    return rows[0][0] if len(rows) == 1 else None


def cards_of_records(conn, ids: list[uuid.UUID], left: list[str] | None = None) -> list[uuid.UUID]:
    """Карточки источников записей по порядку. left получает имена процитированных файлов, работа которых в список не
    вошла: у файла нет карточки или их несколько, а цитата ни одной не называет (6.10)."""
    out: list[uuid.UUID] = []

    def add(card):
        if card is not None and card not in out:
            out.append(card)
    for record_id in ids:
        if _card_row(conn, record_id):
            add(record_id)
            continue
        for object_id, holder in conn.execute(
                "SELECT s.object_id, s.edition_id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
                "WHERE r.atom_id = %s ORDER BY s.position", (record_id,)).fetchall():
            card = _holder_card(conn, holder) if holder is not None else None
            if card is None and object_id is not None:
                card = _file_card(conn, object_id)
                if card is None and left is not None:
                    row = conn.execute("SELECT original_name FROM object WHERE id = %s AND kind = 'file'",
                                       (object_id,)).fetchone()
                    if row and row[0] and row[0] not in left:
                        left.append(row[0])
            add(card)
    return out


def collect(conn, *, refs: list[str] | None = None, folder: str | None = None, tag: str | None = None,
            keys: list[str] | None = None, text: str | None = None, all: bool = False,
            missing: list[str] | None = None, left: list[str] | None = None) -> list[dict]:
    """Карточки списка: [{id: atm:…, bib, bib_en, key, status}] по порядку. Ровно один из refs, folder, tag, keys,
    text, all. text — статья: метки из неё (citekeys.scan, «Из текста»); метка без карточки идёт в missing, не в
    отказ. all — все карточки «Документов». left — имена файлов, которые записи цитируют, а карточка в список не
    вошла (cards_of_records)."""
    given = [x for x in (refs, folder, tag, keys, text, all or None) if x not in (None, [], "")]
    if len(given) != 1:
        raise ListError("bad_request", "one of refs, folder, tag, keys, text or all is required")
    asked: dict = {}                    # card → the names the text or keys used for it, in order
    if refs:
        ids = cards_of_records(conn, _ids(conn, list(refs)[:MAX_RECORDS]), left)
    elif folder:
        ids = cards_of_records(conn, _in_folder(conn, str(folder)), left)
    elif tag:
        ids = cards_of_records(conn, _with_tag(conn, str(tag)), left)
    elif all:
        ids = _every_card(conn)
    else:
        ids = []
        for key in (citekeys.scan(str(text)) if text else list(keys))[:MAX_RECORDS]:
            card = citekeys.resolve(conn, str(key))
            if card is None:
                if text is None:
                    raise ListError("not_found", f"{key}: no card has this label, or two cards have it", key=key)
                if missing is not None:
                    missing.append(str(key))
                continue
            if str(key) not in asked.setdefault(card, []):
                asked[card].append(str(key))
            if card not in ids:
                ids.append(card)
    out = []
    for card in ids:
        row = _card_row(conn, card)
        if row:
            bib = row[1]["bib"]
            if not bib.get("title") and not bib.get("number"):
                # a card made from a file without a title: shown and printed under the file name, as on the screen
                from . import cards
                stem = cards._stem(cards.own_file(conn, row[1]))
                bib = {**bib, "title": stem} if stem else bib
            # the label \bibitem prints: the name the article used, else the card's own one; a received body carries
            # none, its label lives only in cite_key (with a tail when the name was taken)
            # a list of a folder, a tag or records also gives the names a merged card brought, when they still lead
            # here: the article may cite them, and «Обновить» of a remembered file must keep them (files-lists-6)
            names = asked.get(card) or [citekeys.main(conn, card) or bib.get("citation-key"), *(
                k for (k,) in conn.execute("SELECT key FROM cite_key WHERE atom_id = %s AND origin = 'merge' "
                                           "AND NOT main ORDER BY key", (card,)) if citekeys.resolve(conn, k) == card)]
            # keys are names the article used (one \bibitem each); also are the names a merge brought, written only
            # into a file (.bib, CSL-JSON), never as a second numbered entry (cards-programs-4)
            used = card in asked
            out.append({"id": f"atm:{row[0]}", "bib": bib, "bib_en": row[1].get("bib_en"),
                        "key": names[0], "keys": names[1:] if used else [], "also": [] if used else names[1:],
                        "status": row[2]})
    return out


ADDED_WAIT = 60.0               # секунд списка по стилю человека без работы (инструмент): дольше — «Стиль не подошёл.»
SYNC_MAX = 300                  # карточек: больше — работа со «Стоп» в отдельном процессе (amemo/cite/worker.py)
KIND = "list"


def _check(order: str, language: str) -> None:
    if order not in ("cited", "alpha"):
        raise ListError("bad_request", "order: cited or alpha")
    if language not in ("en", "ru"):
        raise ListError("bad_request", "language: en or ru")


def finish(out: dict, *, order: str, language: str, missing: list[str] | None = None,
           left: list[str] | None = None) -> dict:
    """Ответ списка: строки стиля и вид для буфера — text (строки через перевод строки), html (абзацы), latex."""
    return {**out, "order": order, "language": language, "missing": list(missing or []), "left": list(left or []),
            "text": "\n".join(line["text"] for line in out["lines"]),
            "html": "".join(f"<p>{line['html']}</p>" for line in out["lines"])}


def make(conn, *, style: str | None = None, order: str = "cited", language: str = "en", latin: bool = False,
         use: bool = True, state=None, by: str | None = None, **source) -> dict:
    """Список целиком: карточки (collect) и строки стиля (cite.styles.render). Стиль не задан — последний выбор.
    use — запомнить стиль как последний выбор (окно и инструмент — да). state — папка службы: карточек больше
    SYNC_MAX — ответ {job} работы со «Стоп», строки потом отдаёт job_view. Без state (инструмент) — всегда сразу."""
    from .cite import styles
    _check(order, language)
    missing: list[str] = []
    left: list[str] = []
    cards = collect(conn, missing=missing, left=left, **source)
    table = styles.choices(conn)
    chosen = styles.pick(style or styles.last(conn), {c["id"] for c in table})
    added = next((c for c in table if c["id"] == chosen and c["origin"] == "added"), None)
    # a person's style prints in its own process with «Стоп» (8.7): someone else's file does not hold the service
    if state is not None and (len(cards) > SYNC_MAX or added):
        return {"job": start_job(conn, chosen, order=order, language=language, latin=latin, by=by, source=source,
                                 total=len(cards), missing=missing, left=left), "missing": missing}
    if added:
        from .cite import worker
        out = worker.run_now({"cards": cards, "style": chosen, "order": order, "language": language,
                              "latin": latin, "added": styles.source_of(conn, chosen)}, timeout=ADDED_WAIT)
    else:
        out = styles.render(cards, chosen, order=order, lang=language, latin=latin, conn=conn)
    if use:
        styles.use(conn, out["style"])
    return finish(out, order=order, language=language, missing=missing, left=left)


# --- длинный список: работа doc_job вида list (литература 8.4; П8.28) ---

def _folder(state) -> Path:
    return Path(state) / "lists"


def start_job(conn, style: str, *, order: str, language: str, latin: bool, by: str | None, source: dict,
              total: int, missing: list[str] | None = None, left: list[str] | None = None) -> dict:
    """Работа со счётом: стиль проверен сразу (убранный — style_unknown до работы), печатает amemo/cite/worker.py."""
    from . import doc_jobs
    from .cite import styles
    names = [c["id"] for c in styles.choices(conn)]
    style = styles.pick(style, names)
    if style not in names:
        raise styles.StyleUnknown(style, names)
    # the labels of the article without a card, and the files left out, travel with the job: its list warns of them
    # like a quick one
    params = {"token": uuid.uuid4().hex, "style": style, "order": order, "language": language, "latin": latin,
              "source": source, "missing": list(missing or []), "left": list(left or [])}
    # one window asks for one list at a time: the former list job (another option, a closed window) ends here, so a
    # new one never meets «Эта работа уже идёт.» and no stopped list is left behind
    conn.execute("UPDATE doc_job SET state = 'failed', finished_at = now(), cursor = %s "
                 "WHERE kind = %s AND state IN ('running', 'stopped')", (Jsonb({"failed": "replaced"}), KIND))
    try:
        job = doc_jobs.start(conn, KIND, params=params, total=total, by=by)
    except doc_jobs.JobError as e:
        raise ListError(e.code, str(e)) from None
    styles.use(conn, style)
    return job


def _added(conn, style: str) -> dict | None:
    from .cite import styles
    if any(c["id"] == style and c["origin"] == "added" for c in styles.choices(conn)):
        return styles.source_of(conn, style)
    return None


def _step(conn, ctx, params: dict, cursor) -> tuple[object, object]:
    """Шаг работы list: первый — собрать карточки и запустить процесс; дальше — отметка «жива» и счёт; процесс
    кончил — работа done (или failed: стиль не подошёл). Процесс пропал без ответа — печать заново, не больше двух
    раз (после «Продолжить» процесса уже нет)."""
    from . import doc_jobs
    from .cite import worker
    folder, token = _folder(getattr(ctx, "state", None) or _temp()), params["token"]
    began = cursor.get("began", 0) if isinstance(cursor, dict) else 0
    state, value = worker.poll(folder, token) if began else ("gone", 0)
    if state == "running":
        worker.beat(folder, token)
        conn.execute("UPDATE doc_job SET done = %s WHERE params->>'token' = %s AND state = 'running'",
                     (int(value), token))
        return cursor, doc_jobs.WAIT
    if state == "done":
        conn.execute("UPDATE doc_job SET done = coalesce(total, done) WHERE params->>'token' = %s", (token,))
        return cursor, None
    if state == "failed" or began >= 3:
        return _failed(conn, token, began, value if state == "failed" else "style_broken")
    try:
        cards = collect(conn, **params["source"])
        added = _added(conn, params["style"])
    except ListError as e:                      # папку или тег убрали, пока работа стояла
        return _failed(conn, token, began, e.code)
    except Exception as e:                      # noqa: BLE001 — стиль убрали или у зависимого нет родителя
        return _failed(conn, token, began, getattr(e, "code", "style_broken"))
    payload = {"cards": cards, "style": params["style"], "order": params["order"], "language": params["language"],
               "latin": params.get("latin", False), "added": added}
    worker.start(folder, token, payload)
    conn.execute("UPDATE doc_job SET total = %s, done = 0 WHERE params->>'token' = %s", (len(cards), token))
    return {"began": began + 1}, doc_jobs.WAIT


def _failed(conn, token: str, began: int, code: str) -> tuple[dict, str]:
    from . import doc_jobs
    conn.execute("UPDATE doc_job SET state = 'failed', finished_at = now() WHERE params->>'token' = %s "
                 "AND state = 'running'", (token,))
    return {"began": began, "failed": str(code)}, doc_jobs.WAIT


def _temp() -> Path:
    import tempfile
    return Path(tempfile.gettempdir()) / f"amemo-{os.getuid()}"


def job_view(conn, job_id, *, state) -> dict:
    """GET /references/list/{id}: счёт работы, а когда готово — сам список, как у make."""
    from . import doc_jobs
    from .cite import worker
    job = doc_jobs._row(conn, doc_jobs._uuid(job_id))
    row = conn.execute("SELECT kind, params, cursor FROM doc_job WHERE id = %s", (job["id"],)).fetchone()
    if row[0] != KIND:
        raise ListError("not_found", f"no list job {job_id}")
    params, cursor = row[1] or {}, row[2]
    out: dict = {"job": job}
    if job["state"] == "done":
        made = worker.result(_folder(state or _temp()), params["token"])
        if made is None:
            raise ListError("not_found", "the list of this job is gone")
        out["list"] = finish(made, order=params["order"], language=params["language"],
                             missing=params.get("missing"), left=params.get("left"))
    elif job["state"] == "failed" and isinstance(cursor, dict):
        out["failed"] = cursor.get("failed", "style_broken")
    return out


def _register() -> None:
    from . import doc_jobs
    doc_jobs.register(KIND, _step)


_register()
