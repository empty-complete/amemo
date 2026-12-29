"""Строки страницы «Документы» (литература, lit-15; спецификация, разделы 4.7, 6.11, 12, 14).

Строка — карточка (запись вида document с bib), старая запись вида document без bib или файл без держателя — по
имени файла (раздел 4.7: служба сама карточек старым файлам не делает). Держатель файла — текущая запись вида
document или edition, которая цитирует файл как свой источник без цитаты.

rows — одна страница одним запросом: фильтр, поиск и курсор (id последней строки; строки идут от новых к старым,
id — uuid7). Состояние файла выводится в том же запросе из записанного: копия, живое место, придержанные байты,
место, которого больше нет, файл облачного кристалла; места вида path страница проверяет на диске без запросов к
базе. card — карточка по id; types — семнадцать типов.

remove — «Убрать из списка», restore — «Вернуть»: карточка снова в прежнем статусе, места и текст — как были; фильтр
removed — «Убранные». counts — числа фильтров по тем же строкам; no_card — сколько своих файлов без карточки. found —
те же строки для окна поиска."""
from __future__ import annotations

import re
import time
import uuid
from datetime import datetime
from pathlib import Path, PurePosixPath

from psycopg.types.json import Jsonb

from . import authorship, cards, lang as lang_, page_text, places, review, search, visibility
from .catalyst.dispatch import Refused

PAGE, MAX_PAGE = 50, 200
SCAN, SCAN_SECONDS = 200, 2.0       # «Не найдены»: строк за запрос и секунд на взгляды на диск за один ответ
FILTERS = ("all", "drafts", "not_found", "copy", "proposals", "no_place", "removed", "no_card", "scans", "zotero_trash")
RETIRED = list(cards.RETIRED)
REMOVED = "removed from Documents"  # причина в status_log: карточку убрал человек, «Вернуть» возвращает её
REMOVED_AT = "documents_removed_at"   # meta: {id файла: когда его убрали}, если этого не помнит ни одно его место


class Cited(Exception):
    """«Убрать»: записи цитируют выбранное — ничего не убрано. records — сколько текущих записей."""

    def __init__(self, records: int):
        super().__init__(f"records: {records}")
        self.records = records


def types() -> dict:
    return {"items": [{"code": t["code"], "csl": t["csl"], "genre": t.get("genre"),
                       "name": {"ru": t["ru"], "en": t["en"]}, "fields": list(t.get("fields") or [])}
                      for t in cards.types()]}


# Файлы, которые записи держат только вложениями (картинка в заметке): не документы, строкой не идут (6.9).
ATTACHED = ("SELECT substr(x->>'object', 5)::uuid FROM atom_current ar, "
            "jsonb_array_elements(CASE WHEN jsonb_typeof(ar.payload->'attachments') = 'array' "
            "THEN ar.payload->'attachments' ELSE '[]'::jsonb END) x WHERE x->>'object' LIKE 'obj:%%'")

# То же об одном файле o — по индексу вложений (0081): список и забота смотрят каждый файл.
ATTACHMENT = ("SELECT 1 FROM atom_revision ar WHERE ar.payload->'attachments' @> jsonb_build_array("
              "jsonb_build_object('object', 'obj:' || o.id::text)) AND ar.id = " + cards.current_sql("ar.atom_id"))

ARCHIVED = "SELECT 1 FROM document_preference dp WHERE dp.object_id = o.id AND dp.archived"
CLOUD = "SELECT 1 FROM sync_object so WHERE so.object_id = o.id"

# Строка файла без держателя: вложением не держится, цитируется источником или сам — документ этой базы (PDF из
# заметок Obsidian остаётся в их папке, 6.9): правило идёт от типа файла, а не от его роли.
LISTED = ("((lower(coalesce(o.original_name, '')) ~ '[.]("
          + "|".join(sorted(t[1:] for t in places.DOCUMENT_TYPES)) + ")$' AND NOT EXISTS (" + CLOUD + ")) "
          "OR EXISTS (SELECT 1 FROM source s WHERE s.object_id = o.id) OR NOT EXISTS (" + ATTACHMENT + "))")

# Свой файл без карточки: его берёт «Создать». Файлу облачного кристалла карточку делает тот, кто его добавил.
WITHOUT_CARD = ("o.kind = 'file' AND NOT EXISTS (" + CLOUD + ") AND NOT EXISTS (" + ARCHIVED + ") "
                "AND NOT EXISTS (" + cards.HOLDER + ") AND " + LISTED)

# Состояние файла версии из записанного, по порядку раздела 3 (придержанные байты — раньше места: место во временной
# папке или корзине держит байты, и строка — «Без места», held.settle) (без «Меняется», «Не скачан», «Нет доступа»:
# их видит только чтение файла). Версии старше этого выпуска без мест — копия: amemo копировал каждый файл. Карточка
# без файла, у которой есть непрочитанное вложение Zotero, — «В Zotero» (№ 7, то же условие — zotero.files.unread).
STATE = """CASE
  WHEN o.id IS NULL AND EXISTS (SELECT 1 FROM zotero_item zi WHERE """ + cards.or_joined("zi.atom_id", "d.card") + """
      AND zi.attachment_key <> ''
      AND zi.object_id IS NULL AND zi.gone_at IS NULL AND zi.link_mode = ANY(%(link_files)s)) THEN 'in_zotero'
  WHEN o.id IS NULL THEN 'no_file'
  WHEN o.kind <> 'file' THEN NULL
  WHEN EXISTS (SELECT 1 FROM object_copy c WHERE c.digest = v.digest) THEN 'copy'
  WHEN EXISTS (SELECT 1 FROM object_held h WHERE h.digest = v.digest) THEN 'no_place'
  WHEN EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = o.id AND p.n = v.n AND p.kind = 'path'
      AND p.gone_at IS NULL) THEN 'in_place'
  WHEN EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = o.id AND p.kind = 'zotero' AND p.gone_at IS NULL)
    THEN 'in_zotero'
  WHEN EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = o.id AND p.kind IN ('path', 'zotero'))
    THEN 'not_found'
  WHEN EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = o.id) THEN 'not_here'
  WHEN EXISTS (SELECT 1 FROM object_path op WHERE op.object_id = o.id) THEN 'in_place'
  ELSE 'copy' END"""

# Записи, которые цитируют строку: текущие, в обороте, не сама карточка и не другие карточки; цитируют файл строки
# или держат карточку (source.edition_id). {cited} — видимость записи (visibility.sql): скрытая не входит и в счёт.
RECORDS = """(SELECT count(DISTINCT cr.atom_id) FROM source cs JOIN atom_revision cr ON cr.id = cs.atom_revision_id
  JOIN atom ca ON ca.id = cr.atom_id WHERE cr.id = """ + visibility.current_sql("cr.atom_id") + """
  AND ca.status <> ALL(%(retired)s) AND ca.id IS DISTINCT FROM d.card AND {cited}
  AND NOT (ca.kind = 'document' AND cr.payload ? 'bib')
  AND ((d.object IS NOT NULL AND cs.object_id = d.object) OR (d.card IS NOT NULL AND (cs.edition_id = d.card
    OR cs.edition_id IN (SELECT ml.src_atom FROM link ml WHERE ml.rel = 'merged_into' AND ml.dst_atom = d.card
      AND ml.retired_at IS NULL)))))"""

# Строки двух родов. Карточка, старая запись document и редакция без текущей edition_of (5.9): объект — первый
# собственный источник-файл. Облачная копия своей карточки (cards.publish_copy) и вторая облачная версия одной
# карточки строкой не идут ({shown} — shown): одна работа — одна строка (глава 3). version — версия файла сейчас
# (cards.present_sql): файл, изменённый на своём месте, — тот же файл карточки. cloud — карточка облачного кристалла:
# её статус ставит сервер, «Верно» у неё нет (5.7).
_CARD_ROWS = """FROM atom a JOIN LATERAL (SELECT c.id, c.payload FROM atom_revision c WHERE c.atom_id = a.id
    AND c.review_state <> 'declined' ORDER BY (c.review_state = 'pending'), c.n DESC LIMIT 1) r ON true
  LEFT JOIN LATERAL (SELECT s.object_id, """ + cards.present_sql("s.object_id", "s.object_version") + """
      AS object_version FROM source s WHERE s.atom_revision_id = r.id
    AND s.quote IS NULL AND s.object_id IS NOT NULL ORDER BY s.position LIMIT 1) own ON true
  WHERE a.kind IN ('document', 'edition') AND {atoms} """

SHOWN_CARDS = _CARD_ROWS + """AND (a.kind = 'document' OR NOT EXISTS (SELECT 1 FROM edition e
      JOIN atom ea ON ea.id = e.edition_of WHERE e.atom_id = a.id AND ea.status <> ALL(%(retired)s)))
    AND a.status <> ALL(%(retired)s) AND ({shown} OR {only_here})"""

SHOWN_FILES = ("FROM object o WHERE NOT EXISTS (" + cards.HOLDER + ") AND " + LISTED
               + " AND NOT EXISTS (" + ARCHIVED + ") AND ({objects} OR NOT EXISTS (" + CLOUD + "))")

# «Убранные»: карточка, чей последний статус поставило «Убрать», и убранный файл, который не держит ни она, ни
# текущая карточка.
TAKEN = ("{0}.status = 'deprecated' AND (SELECT sl.reason FROM status_log sl WHERE sl.record_id = {0}.id "
          "ORDER BY sl.changed_at DESC, sl.id DESC LIMIT 1) = '" + REMOVED + "'")

MERGED = ("FROM record_merge m JOIN atom ma ON ma.id = m.survivor "
          "WHERE m.retired = {card} AND m.undone_at IS NULL AND {survivor}")
REMOVED_CARDS = (_CARD_ROWS + "AND (" + TAKEN.format("a") + " OR EXISTS (SELECT 1 "
                 + MERGED.format(card="a.id", survivor="{survivor}") + "))")

REMOVED_FILES = ("FROM object o WHERE EXISTS (" + ARCHIVED + ") AND NOT EXISTS (" + cards.HOLDER + ") "
                 "AND ({objects} OR NOT EXISTS (" + CLOUD + ")) AND NOT EXISTS (SELECT 1 FROM source ts "
                 "JOIN atom_revision tr ON tr.id = ts.atom_revision_id JOIN atom ta ON ta.id = tr.atom_id "
                 "WHERE ts.object_id = o.id AND ts.quote IS NULL AND ta.kind IN ('document', 'edition') "
                 "AND tr.id = " + cards.current_sql("ta.id") + " AND " + TAKEN.format("ta") + ")")

LISTED_ROWS = """d AS (
  SELECT a.id AS id, a.id AS card, own.object_id AS object, own.object_version AS version,
    coalesce(r.payload->'label'->>'ru', r.payload->'label'->>'en', a.key, '') AS label,
    r.payload->'bib' AS bib, a.status AS status, r.payload ? 'bib' AS is_card,
    EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) AS cloud
  {card_rows}
  UNION ALL
  SELECT o.id, NULL, o.id, """ + cards.present_sql(
      "o.id", "(SELECT max(mv.n) FROM object_version mv WHERE mv.object_id = o.id)") + """,
    coalesce(o.original_name, o.url, ''), NULL, NULL, false, false
  {file_rows}
)"""

ROWS = "WITH " + LISTED_ROWS + """,
x AS (
  SELECT d.*, o.kind AS kind, coalesce(o.original_name, o.url) AS name, v.size AS size, f.pages AS pages,
    v.digest AS digest,
    """ + STATE + """ AS state,
    (SELECT count(*) FROM card_proposal cp WHERE cp.atom_id = d.card AND cp.state = 'open') AS proposals
  FROM d LEFT JOIN object o ON o.id = d.object
  LEFT JOIN object_version v ON v.object_id = d.object AND v.n = d.version
  LEFT JOIN object_facts f ON f.digest = v.digest
)
SELECT x.id, x.card, x.object, x.version, x.label, x.name, x.bib, x.status, x.is_card, x.cloud, x.kind, x.size, x.pages,
  x.digest, x.state, x.proposals, {merge} AS merged,
  EXISTS (SELECT 1 {scan} AND o.id = x.object) AS scan,
  EXISTS (SELECT 1 FROM review_item ri WHERE ri.reason = 'source_changed' AND ri.state = ANY(%(open)s)
    AND x.object IN (""" + review.CHANGED_FILES + """)
    AND {visible}) AS changed,
  """ + RECORDS.replace("d.", "x.") + """ AS records,
  (SELECT coalesce(jsonb_agg(jsonb_build_array(p.host, p.value)), '[]'::jsonb) FROM object_place p
     WHERE p.object_id = x.object AND p.n = x.version AND p.kind = 'path' AND p.gone_at IS NULL) AS live
FROM x WHERE {where}
ORDER BY x.id DESC LIMIT %(limit)s"""

# Находки окна поиска: те же строки, только то, что окно показывает.
FOUND = "WITH " + LISTED_ROWS + """
SELECT x.id, x.card, x.label, x.name, x.kind, x.bib FROM (
  SELECT d.*, o.kind AS kind, coalesce(o.original_name, o.url) AS name FROM d LEFT JOIN object o ON o.id = d.object) x
WHERE {where}
ORDER BY CASE WHEN {title} = {text} THEN 0 WHEN {title} LIKE {begins} THEN 1 WHEN {title} LIKE {like} THEN 2 ELSE 3 END,
  x.id DESC LIMIT %(limit)s OFFSET %(offset)s"""

# Числа фильтров: те же строки, без подписей и без счёта записей.
COUNTS = """
WITH d AS (
  SELECT a.id AS card, own.object_id AS object, own.object_version AS version, r.payload ? 'bib' AND
    a.status <> 'verified' AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) AS draft
  {card_rows}
  UNION ALL
  SELECT NULL, o.id, """ + cards.present_sql(
      "o.id", "(SELECT max(mv.n) FROM object_version mv WHERE mv.object_id = o.id)") + """, false
  {file_rows}
)
SELECT count(*) FILTER (WHERE d.draft),
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM card_proposal cp WHERE cp.atom_id = d.card AND cp.state = 'open')),
  count(*) FILTER (WHERE """ + STATE + """ = 'copy'), count(*)
FROM d LEFT JOIN object o ON o.id = d.object
LEFT JOIN object_version v ON v.object_id = d.object AND v.n = d.version"""


def shown() -> str:
    """SQL: карточка a — своя строка списка: не облачная версия, за которую стоит своя карточка (также объединённая с
    другой) или первая из её облачных версий. То же правило у «Экспорта» и «Списка» всей библиотеки."""
    from .versions import view

    return f"{view.folded_sql('a')} AND {cards.not_copy('a', None)}"


def _only_here() -> str:
    """SQL: the cloud card a (revision r) holds a file that neither the own card standing for it nor an earlier cloud
    card of the same own card has (by the bytes: the same file may be two objects on two computers). A colleague's PDF
    of a work the person has a card of without a file is a row of its own: hidden, no list would show the file."""
    return ("EXISTS (SELECT 1 FROM source fs JOIN object_version fv ON fv.object_id = fs.object_id "
            "AND fv.n = fs.object_version WHERE fs.atom_revision_id = r.id AND fs.quote IS NULL AND fv.digest IS NOT NULL "
            "AND NOT EXISTS (SELECT 1 FROM version_pair vp LEFT JOIN version_pair vq ON vq.mine = vp.mine "
            f"AND vq.different IS NULL AND vq.cloud < a.id JOIN atom h ON h.id = {cards.MINE} OR h.id = vq.cloud "
            "JOIN atom_current hc ON hc.atom_id = h.id JOIN source hs ON hs.atom_revision_id = hc.id "
            "AND hs.quote IS NULL JOIN object_version hv ON hv.object_id = hs.object_id AND hv.n = hs.object_version "
            "WHERE vp.cloud = a.id AND vp.different IS NULL AND hv.digest = fv.digest "
            f"AND h.status <> ALL(%(retired)s) AND {visibility.sql('h')}))")


def _sources(removed: bool = False, asked: bool = False) -> dict:
    """The two kinds of rows for ROWS and COUNTS, as this call may read them; removed — «Убранные». asked — the rows go
    under a query (_matches): a file without a card has only its name to match, so the files are chosen by it first.
    OFFSET 0 keeps the costly questions, who holds a file and who may see it, to the files chosen."""
    atoms, objects = visibility.sql("a"), visibility.object_sql("o.id")
    if removed:
        cards_, files = REMOVED_CARDS.format(atoms=atoms, survivor=visibility.sql("ma")), REMOVED_FILES
    else:
        cards_, files = SHOWN_CARDS.format(atoms=atoms, shown=shown(), only_here=_only_here()), SHOWN_FILES
    files = files.format(objects=objects)
    if asked:
        name, like = lang_.unicode_lower("coalesce(n.original_name, n.url)"), lang_.unicode_lower("%(like)s")
        named = f"SELECT n.* FROM object n WHERE {name} LIKE {like} OFFSET 0"
        files = files.replace("FROM object o ", f"FROM ({named}) o ", 1)
    return {"card_rows": cards_, "file_rows": files}


def counts(conn) -> dict:
    """{"drafts", "proposals", "copy", "removed"} — the numbers of the filters: the rows each of them would show."""
    from .zotero.files import LINK_FILES

    args = {"retired": RETIRED, "link_files": list(LINK_FILES)}
    drafts, proposals, copy, total = conn.execute(COUNTS.format(**_sources()), args).fetchone()
    gone = _sources(removed=True)
    removed = conn.execute(f"SELECT (SELECT count(*) {gone['card_rows']}) + (SELECT count(*) {gone['file_rows']})",
                           args).fetchone()[0]
    return {"drafts": drafts, "proposals": proposals, "copy": copy, "removed": removed, "all": total}


def _first_family(bib: dict) -> str | None:
    for who in bib.get("author") or bib.get("editor") or []:
        if isinstance(who, dict):
            name = cards._text(who.get("family") or who.get("literal"))
            if name:
                return name
    return None


def _query_keys(q: str) -> list[str]:
    """Значения card_key, которым может быть равен запрос: DOI, ISBN, arXiv, обозначение или номер патента."""
    keys = [cards.doi(q), cards.isbn13(q), cards.arxiv(q)]
    if any(ch.isdigit() for ch in q):
        folded = cards._fold(q)
        keys += [folded, re.sub(r"\s+", "", folded)]
    return [k for k in dict.fromkeys(keys) if k]


def _reachable(live: list) -> bool:
    """Хоть одно живое место вида path есть на диске (только stat, без чтения и без базы)."""
    for host, value in live:
        path = places.path_of(host, value)
        try:
            if path is not None and Path(path).is_file():
                return True
        except (OSError, ValueError):
            continue
    return False


def _state(rec: dict) -> str | None:
    """Состояние строки: записанное, а у файла «На месте» — ещё живой взгляд на его место."""
    if rec["state"] == "in_place" and rec["live"] and not _reachable(rec["live"]):
        return "not_found"
    return rec["state"]


def _row(rec: dict) -> dict:
    bib = rec["bib"] if isinstance(rec["bib"], dict) else None
    status = None
    if rec["is_card"]:
        status = "checked" if rec["status"] == "verified" else "draft"
    year = cards._year(bib) if bib else ""
    return {"id": str(rec["id"]), "card": str(rec["card"]) if rec["card"] else None,
            "object": str(rec["object"]) if rec["object"] else None, "version": rec["version"],
            "label": rec["label"] or rec["name"] or "", "name": rec["name"],
            "type": (bib.get("type") or "document") if bib is not None else None,
            "author": _first_family(bib) if bib else None, "year": year or None, "status": status,
            "state": _state(rec), "kind": rec["kind"], "size": rec["size"], "pages": rec["pages"],
            "records": rec["records"], "proposals": rec["proposals"], "digest": rec.get("digest"),
            "cloud": bool(rec["cloud"]), "scan": bool(rec.get("scan")), "changed": bool(rec.get("changed")),
            "retracted": bool(bib and bib.get("status") == "retracted"), "merged": rec.get("merged")}


def _zotero(conn, found: list[dict], items: list[dict]) -> None:
    """«В Zotero» на строке: элемент карточки или вложение файла, с корзиной (раздел 9.4); одним запросом."""
    from .zotero import files as zotero_files

    by_card, by_object = zotero_files.items(conn, [r["card"] for r in found if r["card"]],
                                            [r["object"] for r in found if r["object"]])
    for rec, item in zip(found, items):
        item["zotero"] = by_card.get(rec["card"]) or by_object.get(rec["object"])


def _limit(value) -> int:
    if value is None:
        return PAGE
    try:
        n = int(value)
    except (TypeError, ValueError):
        raise Refused("invalid_limit", 422) from None
    if not 1 <= n <= MAX_PAGE:
        raise Refused("invalid_limit", 422)
    return n


def _records(conn, sql: str, args: dict) -> list[dict]:
    cur = conn.execute(sql, args)
    names = [c.name for c in cur.description]
    return [dict(zip(names, row)) for row in cur.fetchall()]


def _lost(conn, sql: str, args: dict, n: int) -> tuple[list[dict], str | None]:
    """Страница фильтра «Не найдены»: те же строки, что список метит «Не найден» (_state). Файл, который перенесли,
    в базе ещё «На месте», поэтому берутся и такие строки, а остаются те, чьего места на диске нет. Взгляд на диск
    бывает долгим (сетевая папка): через SCAN_SECONDS ответ отдаёт найденное, хотя бы и ничего, и cursor — откуда
    идти дальше."""
    found: list[dict] = []
    until = None
    while True:
        batch = _records(conn, sql, args)
        until = until or time.monotonic() + SCAN_SECONDS
        for rec in batch:
            rec["state"] = _state(rec)
            if rec["state"] == "not_found":
                if len(found) == n:
                    return found, str(found[-1]["id"])
                found.append(rec)
            args["cursor"] = rec["id"]
            if time.monotonic() > until:
                return found, str(rec["id"])
        if len(batch) < args["limit"]:
            return found, None


def _matches(q: str, args: dict) -> str:
    """SQL: строка x подходит под q — часть названия, имени файла, номера или фамилии первого автора без учёта
    регистра, либо ключ карточки целиком. Регистр — lang.unicode_lower: в базе приложения, созданной без локали,
    простой lower() кириллицу не меняет, и заглавная буква прятала название."""
    args |= {"like": "%" + search._like_prefix(q), "keys": _query_keys(q)}
    like = lang_.unicode_lower("%(like)s")
    fields = ("x.label", "x.name", "x.bib->>'number'", "x.bib->'author'->0->>'family'")
    return ("(" + " OR ".join(f"{lang_.unicode_lower(field)} LIKE {like}" for field in fields)
            + " OR x.card IN (SELECT k.atom_id FROM card_key k WHERE k.value = ANY(%(keys)s)))")


def rows(conn, store, *, filter_: str = "all", q: str = "", cursor: str | None = None, limit=None) -> dict:
    """Одна страница строк «Документов» одним запросом («Не найдены» — _lost); no_card — только на первой странице."""
    from . import care, scans
    from .zotero.files import LINK_FILES

    if visibility.current() is None:
        raise Refused("scope_unavailable", 403)
    if filter_ not in FILTERS:
        raise Refused("invalid_filter", 422)
    q = " ".join((q or "").split())
    if len(q) > 200:
        raise Refused("too_long", 422)
    n = _limit(limit)
    args: dict = {"retired": RETIRED, "limit": n + 1, "link_files": list(LINK_FILES)}
    args.update(open=list(review.OPEN), modes=list(care.STORED))
    where = ["true"]
    lost = filter_ == "not_found"
    if cursor or lost:
        try:
            args["cursor"] = uuid.UUID(cursor) if cursor else uuid.UUID(int=2 ** 128 - 1)
        except ValueError:
            raise Refused("invalid_cursor", 422) from None
        where.append("x.id < %(cursor)s")
    # «Черновики» — то, что ждёт «Верно» человека: статус облачной карточки ставит сервер (5.7)
    where.append({"all": "true", "drafts": "x.is_card AND x.status <> 'verified' AND NOT x.cloud",
                  "not_found": "x.state IN ('not_found', 'in_place')", "copy": "x.state = 'copy'",
                  "proposals": "x.proposals > 0", "no_place": "x.state = 'no_place'", "removed": "true",
                  "no_card": "x.card IS NULL AND x.object IN (SELECT o.id FROM object o WHERE " + WITHOUT_CARD + ")",
                  "scans": "x.object IN (SELECT o.id " + scans.SCAN + ")",
                  "zotero_trash": "EXISTS (SELECT 1 FROM (" + care.TRASHED + ") zt JOIN zotero_item zi USING "
                                  "(library, item_key, attachment_key) WHERE zi.atom_id = x.card "
                                  "OR zi.object_id = x.object)"}[filter_])
    if q:
        where.append(_matches(q, args))
    merge = "NULL::jsonb"
    if filter_ == "removed":
        merge = ("(SELECT jsonb_build_object('id', m.id, 'label', coalesce((SELECT coalesce("
                 "mr.payload->'label'->>'ru', mr.payload->'label'->>'en') FROM atom_current mr WHERE "
                 "mr.atom_id = ma.id), ma.key, '')) " + MERGED.format(card="x.card", survivor=visibility.sql("ma"))
                 + " LIMIT 1)")
    sql = ROWS.format(**_sources(removed=filter_ == "removed", asked=bool(q)), cited=visibility.sql("ca"),
                      where=" AND ".join(where), merge=merge, scan=scans.SCAN, visible=review.visible_item())
    if lost:
        found, after = _lost(conn, sql, {**args, "limit": SCAN}, n)
    else:
        found = _records(conn, sql, args)
        after = str(found[n - 1]["id"]) if len(found) > n else None
    items = [_row(r) for r in found[:n]]
    if filter_ == "removed":                # its places are put away with it: «Не найден» would not be true
        items = [{**item, "state": None, "status": None} for item in items]
    _zotero(conn, found[:n], items)
    return {"items": items, "cursor": after, "no_card": None if cursor else no_card(conn)}


def found(conn, q: str, *, limit: int, offset: int = 0, crystal=None, tags=None, since=None, author=None,
          owner=None) -> list[dict]:
    """Строки страницы под q для окна поиска (amemo/find.py): название равно q, начинается с него, содержит его, затем
    найденные по имени файла, номеру, автору и ключу; внутри — от новых к старым. Окно спрашивает на каждой букве,
    поэтому здесь нет состояния файла, числа записей и взгляда на диск. Отбор по кристаллу, тегам, времени и автору —
    по карточке: файла без неё он не находит. Проходит строка, чья карточка или другая версия карточки проходит:
    облачная копия своей карточки (cards.publish_copy) сама строкой не идёт."""
    from .versions import view

    if visibility.current() is None:
        raise Refused("scope_unavailable", 403)
    args: dict = {"retired": RETIRED, "limit": limit, "offset": offset}
    where, chosen = [_matches(q, args)], []
    args |= {"text": q, "begins": search._like_prefix(q)}
    if crystal is not None or tags or since is not None or authorship.check_scope(author) != "all":
        authorship.scope_condition(conn, "atom", "d.record_id", author, owner, chosen, args)
        search._crystal_condition(crystal, chosen, args)
        search._revision_conditions(tags, since, chosen, args)
        # версия, которую список сложил, ведёт к своей строке: view.shown_as_sql, а к объединённой карточке — как not_copy
        where.append("x.card IN (WITH chosen AS (SELECT rec.id FROM search_document d JOIN atom rec "
                     "ON rec.id = d.record_id WHERE d.target = 'atom' AND rec.kind IN ('document', 'edition') "
                     f"AND {' AND '.join(chosen)}) SELECT id FROM chosen "
                     f"UNION ALL SELECT {view.shown_as_sql('chosen')} FROM chosen "
                     "UNION ALL SELECT m.id FROM version_pair vp JOIN chosen ON chosen.id = vp.cloud "
                     f"JOIN atom m ON m.id = {cards.MINE} WHERE vp.different IS NULL AND {view._home('m')})")
    low = {name: lang_.unicode_lower(f"%({name})s") for name in ("text", "begins", "like")}
    title = lang_.unicode_lower("coalesce(nullif(x.label, ''), x.name)")
    sql = FOUND.format(**_sources(asked=True), **low, title=title, where=" AND ".join(where))
    out = []
    for rec in _records(conn, sql, args):
        ext = PurePosixPath(rec["name"] or "").suffix if rec["kind"] == "file" else ""
        year = cards._year(rec["bib"]) if isinstance(rec["bib"], dict) else ""
        out.append({"id": str(rec["id"]), "label": rec["label"] or rec["name"] or "",
                    "type": ext[1:].lower() or None, "year": year or None,
                    "card": str(rec["card"]) if rec["card"] else None})
    return out


def no_card(conn) -> int:
    """Свои файлы без карточки — строка «Без карточки: 4 800» с «Создать»: столько карточек она и сделает."""
    return conn.execute("SELECT count(*) FROM object o WHERE " + WITHOUT_CARD, {"retired": RETIRED}).fetchone()[0]


def _uuid(value) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        return None


def _lies(conn, store, object_id: uuid.UUID, digest: str | None) -> dict:
    """Файл на странице карточки: path — «Лежит: D:\\Книги\\paper.pdf», место последнего взгляда, иначе последнее
    известное; scan — «Это скан, текста нет». Путь — только на экран человека: агенту его не отдаёт document_tool."""
    from . import scans

    out: dict = {}
    place = next(iter(places.live(conn, digest)), None) if digest else None
    if place is not None:
        out["path"] = places.shown(place.host, place.value)
    elif store is not None and store.docs is not None:
        row = conn.execute("SELECT path FROM object_path WHERE object_id = %s ORDER BY added_at DESC, path LIMIT 1",
                           (object_id,)).fetchone()
        if row is not None:
            file = Path(store.docs) / row[0]
            try:
                at = places.form(file)
                out["path"] = places.shown(at.host, at.value)
            except (OSError, ValueError):
                out["path"] = str(file)
    if scans.count(conn, object_id):
        out["scan"] = True
    return out


def card(conn, store, oid) -> dict | None:
    """Карточка по id или None — тогда адрес ищет файл (раздел 3.4 плана). Состояние файлов — чтением мест. unread —
    у карточки есть вложение Zotero, файл которого amemo ещё не читал («В Zotero», «Открыть» на карточке)."""
    from . import objects
    from .zotero import files as zotero_files

    atom_id = _uuid(oid)
    if atom_id is None:
        return None
    row = conn.execute(
        "SELECT a.id, a.status, r.id, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "WHERE a.id = %s AND a.kind = 'document' AND r.payload ? 'bib' AND a.status <> ALL(%s) AND "
        + visibility.sql("a"), (atom_id, RETIRED)).fetchone()
    if row is None:
        return None
    _, status, revision, payload = row
    files = []
    for ref in payload.get("sources") or []:
        obj = ref.get("object")
        if not (isinstance(obj, str) and obj.startswith("obj:")) or ref.get("quote"):
            continue
        got = conn.execute(
            "SELECT o.id, o.kind, coalesce(o.original_name, o.url, ''), v.n, v.size, v.digest, f.pages "
            "FROM object o JOIN object_version v ON v.object_id = o.id LEFT JOIN object_facts f ON f.digest = v.digest "
            "WHERE o.id = %(o)s AND v.n = coalesce(" + cards.present_sql("o.id", "%(n)s::integer")
            + ", (SELECT max(n) FROM object_version WHERE object_id = o.id))",
            {"o": obj[4:], "n": ref.get("object_version")}).fetchone()
        if got is None:
            continue
        object_id, kind, name, n, size, digest, pages = got
        state = (objects.file_state(conn, store, object_id, n) if kind == "file" else None) if store else None
        files.append({"object": str(object_id), "version": n, "name": name, "kind": kind, "size": size,
                      "pages": pages, "digest": digest, "state": state,
                      **(_lies(conn, store, object_id, digest) if kind == "file" else {})})
    lang = cards.language(payload["bib"])
    label = payload.get("label") or {}
    records = conn.execute(
        "SELECT " + RECORDS.format(cited=visibility.sql("ca")).replace("%(retired)s", "%(r)s") + " FROM (SELECT %(card)s::uuid AS card, "
        "%(obj)s::uuid AS object) d",
        {"r": RETIRED, "card": atom_id, "obj": files[0]["object"] if files else None}).fetchone()[0]
    proposals = conn.execute("SELECT count(*) FROM card_proposal WHERE atom_id = %s AND state = 'open'",
                             (atom_id,)).fetchone()[0]
    return {"id": str(atom_id), "card": str(atom_id), "revision": str(revision),
            "label": label.get(lang) or label.get("ru") or label.get("en") or "",
            "type": payload["bib"].get("type") or "document",
            "status": "checked" if status == "verified" else "draft", "bib": payload["bib"],
            "bib_en": payload.get("bib_en") if isinstance(payload.get("bib_en"), dict) else None,
            "bib_by": payload.get("bib_by") or {}, "records": records, "proposals": proposals, "files": files,
            "zotero": _card_zotero(conn, atom_id, files), "unread": bool(zotero_files.unread(conn, atom_id))}


def _card_zotero(conn, atom_id, files: list[dict]) -> dict | None:
    from .zotero import files as zotero_files

    by_card, by_object = zotero_files.items(conn, [atom_id], [uuid.UUID(f["object"]) for f in files])
    return by_card.get(atom_id) or next((by_object[o] for o in by_object), None)


def remove(conn, ids: list[str], *, agent: str) -> dict:
    """«Убрать» (6.11): карточка выходит из оборота (deprecated), файл без карточки — из списка
    (document_preference.archived); места помечены ушедшими, текст страниц забыт, если его байты больше ничьи.
    Вложение заметки место сохраняет: из заметки файл открывается и дальше.
    Файл на диске, копия и придержанные байты остаются: сколько их, говорит kept. Цитирует хоть одна текущая запись —
    Cited, ничего не тронуто. Обратно — restore."""
    from . import records as records_mod

    wanted = [u for u in (_uuid(i) for i in ids) if u is not None]
    if len(wanted) != len(ids):
        raise Refused("invalid_request", 422)
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        cards_ = [r[0] for r in conn.execute(
            "SELECT a.id FROM atom a WHERE a.id = ANY(%s) AND a.kind IN ('document', 'edition') "
            "AND a.status <> ALL(%s) AND "
            + visibility.sql("a"), (wanted, RETIRED))]
        own = conn.execute(
            "SELECT DISTINCT s.object_id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
            "WHERE r.atom_id = ANY(%s) AND s.quote IS NULL AND s.object_id IS NOT NULL", (cards_,)).fetchall()
        files = [r[0] for r in conn.execute(
            "SELECT o.id FROM object o WHERE o.id = ANY(%s) AND (" + visibility.object_sql("o.id")
            + " OR NOT EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = o.id))",
            ([u for u in wanted if u not in cards_],))]
        if len(cards_) + len(files) != len(set(wanted)):
            raise Refused("not_found", 404)
        objects_ = list({*files, *(r[0] for r in own)})
        cited = conn.execute(
            "SELECT count(DISTINCT cr.atom_id) FROM source cs JOIN atom_current cr ON cr.id = cs.atom_revision_id "
            "JOIN atom ca ON ca.id = cr.atom_id WHERE ca.status <> ALL(%s) AND NOT (ca.id = ANY(%s)) "
            "AND NOT (ca.kind = 'document' AND cr.payload ? 'bib') "
            "AND (cs.object_id = ANY(%s) OR cs.edition_id = ANY(%s) OR cs.edition_id IN (SELECT ml.src_atom FROM "
            "link ml WHERE ml.rel = 'merged_into' AND ml.dst_atom = ANY(%s) AND ml.retired_at IS NULL))",
            (RETIRED, cards_, objects_, cards_, cards_)).fetchone()[0]
        if cited:
            raise Cited(cited)
        # not before the last change of any of them: «Вернуть» knows a removed card by its last status
        at = max([conn.execute("SELECT now()").fetchone()[0],
                  *(records_mod._lock(conn, "atom", atom_id) for atom_id in sorted(cards_))])
        for atom_id in cards_:
            records_mod.set_status_locked(conn, "atom", atom_id, "deprecated", agent=agent, reason=REMOVED, at=at)
        # a file that another current card or edition still holds keeps its place and its page text
        held = {r[0] for r in conn.execute(
            "SELECT hs.object_id FROM source hs JOIN atom_current hr ON hr.id = hs.atom_revision_id "
            "JOIN atom ha ON ha.id = hr.atom_id WHERE hs.quote IS NULL AND hs.object_id = ANY(%s) "
            "AND ha.kind IN ('document', 'edition') AND ha.status <> ALL(%s) AND NOT (ha.id = ANY(%s))",
            (objects_, RETIRED, cards_))}
        objects_ = [o for o in objects_ if o not in held]
        files_, copies, waiting = conn.execute(
            "SELECT (SELECT count(*) FROM object_place p WHERE p.object_id = ANY(%(o)s) AND p.kind = 'path' "
            "AND p.gone_at IS NULL), (SELECT count(*) FROM object_copy c WHERE c.digest IN (SELECT v.digest "
            "FROM object_version v WHERE v.object_id = ANY(%(o)s))), (SELECT count(*) FROM object_held h "
            "WHERE h.digest IN (SELECT v.digest FROM object_version v WHERE v.object_id = ANY(%(o)s)))",
            {"o": objects_}).fetchone()
        # the mark goes on the files of removed cards too: without it the file comes back at once as a row without a
        # card (cards.HOLDER leaves the retired card out) and «Создать» makes the card again (read-4 moved-select-0)
        for object_id in objects_:
            conn.execute(
                "INSERT INTO document_preference (object_id, version, remote_url, archived) VALUES (%s, "
                "(SELECT max(n) FROM object_version WHERE object_id = %s), NULL, true) "
                "ON CONFLICT (object_id) DO UPDATE SET archived = true", (object_id, object_id))
        if objects_:
            # an attachment of a note keeps its place: the document leaves the list, the note still opens its file
            attached = {r[0] for r in conn.execute("SELECT o.id FROM object o WHERE o.id = ANY(%s) AND o.id IN ("
                                                   + ATTACHED + ")", (objects_,))}
            away = {r[0] for r in conn.execute(
                "UPDATE object_place SET gone_at = %s WHERE object_id = ANY(%s) AND gone_at IS NULL "
                "RETURNING object_id", (at, [o for o in objects_ if o not in attached]))}
            # «Вернуть» takes this moment from the status of the card or from a place that went now; a file with
            # neither (its places were gone before, an attachment) has it written down
            _forget_moments(conn, files)
            untold = {str(o): at.isoformat() for o in files if o in objects_ and o not in away}
            if untold:
                conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE "
                             "SET value = meta.value || excluded.value", (REMOVED_AT, Jsonb(untold)))
            # текст страниц забывается у байтов, которые больше ни у какого объекта в списке не лежат
            digests = [r[0] for r in conn.execute(
                "SELECT DISTINCT v.digest FROM object_version v WHERE v.object_id = ANY(%s) AND v.digest IS NOT NULL "
                "AND NOT EXISTS (SELECT 1 FROM object_version w WHERE w.digest = v.digest "
                "AND NOT (w.object_id = ANY(%s)))", (objects_, objects_))]
            # with the mark «forgotten» and the text around quotes, as «Забыть текст»: a later read must not store
            # the text of a removed document again (6.8). The mark has the time of this press: «Вернуть» takes away
            # only it, not the mark of «Забыть текст» the person pressed before
            page_text._forget_digests(conn, [d for d in digests if not page_text.forgotten(conn, d)], at=at)
    return {"removed": len(cards_) + len(files), "kept": {"files": files_, "copies": copies, "waiting": waiting}}


def _forget_moments(conn, files: list) -> None:
    conn.execute("UPDATE meta SET value = value - %s::text[] WHERE key = %s", ([str(o) for o in files], REMOVED_AT))


def removed_card(conn, object_id: uuid.UUID) -> uuid.UUID | None:
    """The card or edition of this whole file that «Убрать» took last: the file added again brings it back
    (cards_fill.from_file). One of a cloud crystal is not the person's own."""
    rows = conn.execute(
        "SELECT a.id, r.payload FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id "
        "JOIN atom a ON a.id = r.atom_id WHERE s.object_id = %s AND s.quote IS NULL "
        "AND a.kind IN ('document', 'edition') AND r.id = " + cards.current_sql("a.id") + " AND " + TAKEN.format("a")
        + " AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) AND " + visibility.sql("a")
        + " ORDER BY a.status_changed_at DESC, a.id DESC", (object_id,)).fetchall()
    return next((atom_id for atom_id, payload in rows if cards.part_of(payload, object_id) is None), None)


def restore(conn, ids: list[str], *, agent: str) -> dict:
    """«Вернуть»: what «Убрать» took from the list is there again. A card gets the status it had; its files, and a file
    without a card, get back the places that were put away with it (not one that is another file's now) and their text
    may be read again. The disk is not looked at: the next look says whether the file still lies there. The file of a
    card got another card meanwhile: both stay, and the two are a pair in «повторы»."""
    from . import records as records_mod

    wanted = [u for u in (_uuid(i) for i in ids) if u is not None]
    if len(wanted) != len(ids):
        raise Refused("invalid_request", 422)
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        cards_ = [r[0] for r in conn.execute(
            "SELECT a.id FROM atom a WHERE a.id = ANY(%s) AND a.kind IN ('document', 'edition') AND "
            + TAKEN.format("a") + " AND " + visibility.sql("a") + " ORDER BY a.id", (wanted,))]
        files = [r[0] for r in conn.execute(
            "SELECT o.id FROM object o WHERE o.id = ANY(%s) AND EXISTS (" + ARCHIVED + ") AND ("
            + visibility.object_sql("o.id") + " OR NOT EXISTS (" + CLOUD + "))",
            ([u for u in wanted if u not in cards_],))]
        if len(cards_) + len(files) != len(set(wanted)):
            raise Refused("not_found", 404)
        last = {atom_id: records_mod._lock(conn, "atom", atom_id) for atom_id in cards_}
        # file → the moment it was put away; None — not known. The file of several cards went with the last of them
        removed_at: dict = dict(conn.execute(
            "SELECT s.object_id, max(ta.status_changed_at) FROM source s JOIN atom_revision tr "
            "ON tr.id = s.atom_revision_id JOIN atom ta ON ta.id = tr.atom_id WHERE s.quote IS NULL "
            "AND s.object_id IN (SELECT os.object_id FROM source os JOIN atom_current oc "
            "ON oc.id = os.atom_revision_id WHERE oc.atom_id = ANY(%s) AND os.quote IS NULL) "
            "AND ta.kind IN ('document', 'edition') "
            "AND tr.id = " + cards.current_sql("ta.id") + " AND " + TAKEN.format("ta") + " GROUP BY 1",
            (cards_,)).fetchall())
        told = conn.execute("SELECT value FROM meta WHERE key = %s", (REMOVED_AT,)).fetchone()
        for object_id in files:
            moment = told[0].get(str(object_id)) if told is not None else None
            removed_at[object_id] = datetime.fromisoformat(moment) if moment else conn.execute(
                "SELECT max(gone_at) FROM object_place WHERE object_id = %s", (object_id,)).fetchone()[0]
        _forget_moments(conn, files)
        since: dict = {}                                    # card → the moment of its «Убрать»
        for atom_id in cards_:
            log = conn.execute("SELECT status, changed_at FROM status_log WHERE target = 'atom' AND record_id = %s "
                               "ORDER BY changed_at DESC, id DESC LIMIT 2", (atom_id,)).fetchall()
            since[atom_id] = log[0][1]
            # the status it had, not a new check of it: nothing in the card changed (pending_body)
            records_mod.set_status_locked(conn, "atom", atom_id, log[1][0] if len(log) > 1 else "auto_verified",
                                          agent=agent, reason="returned to Documents", pending_body=True,
                                          at=max(last[atom_id], conn.execute("SELECT now()").fetchone()[0]))
        for object_id, at in removed_at.items():
            conn.execute("UPDATE document_preference SET archived = false WHERE object_id = %s", (object_id,))
            if at is None:
                continue
            conn.execute("UPDATE object_place p SET gone_at = NULL WHERE p.object_id = %s AND p.gone_at = %s "
                         "AND NOT EXISTS (SELECT 1 FROM object_place q WHERE q.kind = p.kind AND q.key = p.key "
                         "AND q.gone_at IS NULL)", (object_id, at))
            conn.execute("UPDATE object_facts f SET forgotten_at = NULL WHERE f.forgotten_at >= %s "
                         "AND f.forgotten_at < %s + interval '1 minute' AND f.digest IN (SELECT v.digest "
                         "FROM object_version v WHERE v.object_id = %s)", (at, at, object_id))
        for atom_id, at in since.items():
            _pair_newer(conn, atom_id, at, agent=agent)
    return {"restored": len(cards_) + len(files)}


def _pair_newer(conn, atom_id: uuid.UUID, since: datetime, *, agent: str) -> None:
    """A card made since for a whole file of this one is offered with it as a pair, as «Ещё файл» does. Cards that
    shared the file before «Убрать» are two works of one file (6.10): nothing is asked about them."""
    from . import card_pairs

    me = card_pairs._card(conn, atom_id)
    if me is None:                                          # an edition
        return

    def whole(payload: dict) -> set[str]:
        return {s["object"] for s in payload.get("sources") or [] if not s.get("quote")
                and str(s.get("object", "")).startswith("obj:") and cards.part_of(payload, s["object"]) is None}

    mine = whole(me["payload"])
    for (other_id,) in conn.execute(
            "SELECT DISTINCT a.id FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id "
            "JOIN atom a ON a.id = r.atom_id WHERE s.object_id = ANY(%s) AND s.quote IS NULL AND a.kind = 'document' "
            "AND a.id <> %s AND a.crystal = %s AND a.created_at > %s AND a.status <> ALL(%s) "
            "AND r.id = " + cards.current_sql("a.id") + " ORDER BY a.id",
            ([uuid.UUID(o[4:]) for o in mine], atom_id, me["crystal"], since, RETIRED)).fetchall():
        other = card_pairs._card(conn, other_id)
        if other is not None and mine & whole(other["payload"]):
            card_pairs.propose(conn, me, other, agent=agent)
