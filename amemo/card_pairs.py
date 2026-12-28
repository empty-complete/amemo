"""Когда две карточки — одна работа (литература, раздел 5.8; lit-21).

decide — что делать с парой карточек: merge (объединить без вопроса), pair (пара в списке дубликатов) или None.
Без вопроса — только когда верно всё: общий идентификатор работы, оба значения доверенного происхождения (DOI; номер
arXiv; ISBN-13 только у двух книг; обозначение с годом у стандарта или закона; номер патента со страной и кодом
вида); типы равны или один — «Документ»; названия согласны, когда оба известны; файл есть не больше чем у одной или у
файлов один текст. Никогда не объединяют: отпечаток, недоверенный идентификатор (file, pattern, agent), идентификатор
контейнера (ISBN главы или доклада), название с годом и фамилией, метка ссылки, обозначение без года — самое большее
пара.

meet — после ревизии карточки: каждая живая карточка того же кристалла с общим ключом получает решение. Объединение —
merges.merge: тела по полям, источники (файлы) обеих остаются, связи переносятся, отмена — merges.undo. Разошлись
поля — объединения нет, есть пара: ни одно значение человека не пропадает. edition — третий ответ пары, «Другая
редакция»: файл каждой карточки получает запись-редакцию под старшей карточкой, младшая объединяется со старшей, а
следующая ревизия старшей убирает её собственные источники-файлы (5.9). Старые цитаты по-прежнему указывают на
работу."""
from __future__ import annotations

import re
import uuid

from rapidfuzz import fuzz

from . import cards, check, duplicates, merges, records
from .check import Proposal

TITLE_AGREE = 90                   # порог согласия названий (rapidfuzz); начало по спецификации — 90
WORK_KEYS = ("doi", "arxiv", "isbn", "number", "patent")
_YEAR = re.compile(r"(?:^|[^0-9])(1[89]\d\d|20\d\d)(?:[^0-9]|$)|[-–.](\d{2})\*?$")
_PATENT_KIND = re.compile(r"[A-Z]\d?$")


def _card(conn, atom_id) -> dict | None:
    row = conn.execute(
        "SELECT a.id, a.crystal, a.status, a.created_at, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "WHERE a.id = %s AND a.kind = 'document' AND r.payload ? 'bib'", (atom_id,)).fetchone()
    if row is None or row[2] not in duplicates.LIVE:
        return None
    keys = conn.execute("SELECT kind, value, trusted FROM card_key WHERE atom_id = %s", (atom_id,)).fetchall()
    return {"id": row[0], "crystal": row[1], "status": row[2], "created": row[3], "payload": row[4],
            "bib": row[4].get("bib") or {}, "by": row[4].get("bib_by") or {}, "keys": keys}


def _files(conn, payload: dict) -> dict[str, str | None]:
    """Собственные файлы карточки, какими они лежат сейчас (cards.present): отпечаток → нормализованный текст
    (text_hash) или None."""
    out: dict[str, str | None] = {}
    for src in payload.get("sources") or []:
        if src.get("quote") or not isinstance(src.get("object"), str) or not src["object"].startswith("obj:"):
            continue
        digest = cards.present(conn, src["object"][4:], src.get("object_version"))[1] or src.get("digest")
        if digest:
            row = conn.execute("SELECT coalesce(e.same_as, %s), f.text_hash FROM (SELECT 1) one "
                               "LEFT JOIN object_text_equal e ON e.digest = %s LEFT JOIN object_facts f "
                               "ON f.digest = %s", (digest, digest, digest)).fetchone()
            out[row[0]] = row[1]
    return out


def _type(bib: dict) -> str:
    return bib.get("type") or "document"


def types_agree(a: dict, b: dict) -> bool:
    ta, tb = _type(a), _type(b)
    return ta == tb or "document" in (ta, tb)


def _title(card: dict) -> str | None:
    """Известное название: не имя файла и не угаданное (file, pattern)."""
    title = " ".join(str(card["bib"].get("title") or "").split()).lower()
    origin = card["by"].get("title")
    if not title or origin in ("file", "pattern"):
        return None
    return title


def titles_agree(a: dict, b: dict) -> bool:
    ta, tb = _title(a), _title(b)
    return ta is None or tb is None or fuzz.token_sort_ratio(ta, tb) >= TITLE_AGREE


def files_agree(fa: dict, fb: dict) -> bool:
    if not fa or not fb:
        return True
    if set(fa) & set(fb):
        return True
    texts_a, texts_b = {t for t in fa.values() if t}, {t for t in fb.values() if t}
    return bool(texts_a & texts_b) and len(texts_a) == len(texts_b) == 1


def _work_key(kind: str, value: str, a: dict, b: dict) -> bool:
    """Ключ узнаёт работу, а не контейнер: ISBN — только у двух книг; обозначение — с годом; патент — с кодом вида."""
    if kind == "isbn":
        return _type(a["bib"]) == _type(b["bib"]) == "book"
    if kind == "number":
        return bool(_YEAR.search(value))
    if kind == "patent":
        return bool(_PATENT_KIND.search(value))
    return kind in ("doi", "arxiv")


def decide(conn, a: dict, b: dict) -> str | None:
    """merge, pair или None для двух живых карточек одного кристалла."""
    ka = {(k, v): t for k, v, t in a["keys"]}
    kb = {(k, v): t for k, v, t in b["keys"]}
    shared = set(ka) & set(kb)
    work = [(k, v) for k, v in shared if k in WORK_KEYS]
    strong = [(k, v) for k, v in work if ka[(k, v)] and kb[(k, v)] and _work_key(k, v, a, b)]
    if strong and types_agree(a["bib"], b["bib"]) and titles_agree(a, b) \
            and files_agree(_files(conn, a["payload"]), _files(conn, b["payload"])):
        return "merge"
    if any(k != "isbn" or _work_key(k, v, a, b) for k, v in work):
        return "pair"                      # общий ключ: доверенный при несогласии или недоверенный — только пара
    titled = [(k, v) for k, v in shared if k == "title" and ka[(k, v)] and kb[(k, v)]]
    if titled and _title(a) and _title(b):
        na, nb = (cards._fold(str(c["bib"].get("number") or "")) for c in (a, b))
        if na and nb and na != nb:
            return None                    # разные обозначения (ISO и его ГОСТ): названия не сводят
        return "pair"
    return None


def _others(conn, card: dict) -> list[uuid.UUID]:
    rows = conn.execute(
        "SELECT DISTINCT k2.atom_id FROM card_key k1 JOIN card_key k2 ON k2.kind = k1.kind AND k2.value = k1.value "
        "AND k2.atom_id <> k1.atom_id JOIN atom a ON a.id = k2.atom_id WHERE k1.atom_id = %s AND a.crystal = %s "
        "AND a.status = ANY(%s) ORDER BY 1", (card["id"], card["crystal"], list(duplicates.LIVE))).fetchall()
    return [r[0] for r in rows]


def propose(conn, older: dict, newer: dict, *, agent: str) -> str | None:
    """Пара в существующем списке дубликатов; человек сказал «Это разные» — ничего."""
    if duplicates.distinct(conn, older["id"], newer["id"]) or duplicates.team_copy(conn, older["crystal"]):
        return None
    with conn.transaction():
        records._ensure_agent(conn, agent)
        records._lock_many(conn, [("atom", older["id"]), ("atom", newer["id"])])
        item = duplicates.queue_pair(conn, older["id"], newer["id"], "same_name", agent=agent)
    return str(item["id"]) if item else None


def reoffer(conn, a, b, *, agent: str) -> str | None:
    """Вернуть вопрос о двух живых карточках, не объединяя их автоматически."""
    first, second = _card(conn, a), _card(conn, b)
    if first is None or second is None or first["crystal"] != second["crystal"]:
        return None
    older, newer = sorted((first, second), key=lambda c: (c["created"], str(c["id"])))
    return propose(conn, older, newer, agent=agent)


def zotero_unread(conn, a, b) -> bool:
    """Обе карточки — элементы Zotero с вложениями, и хоть одно вложение ещё не прочитано: равенства файлов не видно,
    объединять без вопроса нельзя (5.9: тексты могут быть разные). Равный md5 вложений — тот же файл."""
    if conn.execute("SELECT to_regclass('zotero_item')").fetchone()[0] is None:
        return False
    rows = conn.execute("SELECT atom_id, md5, object_id FROM zotero_item WHERE atom_id = ANY(%s) "
                        "AND attachment_key <> '' AND gone_at IS NULL", ([a, b],)).fetchall()
    md5 = {a: set(), b: set()}
    for atom_id, value, _ in rows:
        md5[atom_id].add(value)
    if not (md5[a] and md5[b]) or not any(object_id is None for _, _, object_id in rows):
        return False
    return not (md5[a] & md5[b]) - {None}


def meet(conn, atom_id, *, agent: str) -> dict:
    """Карточка встречает другие по своим ключам. Ответ: {merged: [id], pairs: [id пункта]}."""
    me = _card(conn, uuid.UUID(str(atom_id)))
    out: dict = {"merged": [], "pairs": []}
    if me is None or duplicates.team_copy(conn, me["crystal"]):
        return out
    for other_id in _others(conn, me):
        other = _card(conn, other_id)
        if other is None or me is None:
            continue
        older, newer = sorted((me, other), key=lambda c: (c["created"], str(c["id"])))
        what = decide(conn, older, newer)
        if what == "merge" and zotero_unread(conn, older["id"], newer["id"]):
            what = "pair"                  # unread files of two Zotero items: the person decides (read-4 same-work-1)
        if what == "merge" and conn.execute(
                "SELECT 1 FROM record_merge WHERE undone_at IS NOT NULL AND ((survivor = %s AND retired = %s) OR "
                "(survivor = %s AND retired = %s)) LIMIT 1",
                (older["id"], newer["id"], newer["id"], older["id"])).fetchone():
            what = "pair"                  # the person undid this join: it is only proposed again (same-work-4)
        if what == "merge" and older["status"] == "verified" and merges.plan(
                older["payload"], newer["payload"], f"atm:{older['id']}", f"atm:{newer['id']}")["changes"]:
            what = "pair"                  # a checked card gets no new values from a machine (5.4, same-work-7)
        if what == "merge" and not duplicates.distinct(conn, older["id"], newer["id"]):
            try:
                merges.merge(conn, older["id"], newer["id"], agent=agent, rule="chosen")
            except merges.MergeError:
                what = "pair"              # поля разошлись: решает человек, ни одно значение не теряется
            else:
                out["merged"].append(str(newer["id"]))
                me = _card(conn, older["id"])
                continue
        if what == "pair":
            item = propose(conn, older, newer, agent=agent)
            if item:
                out["pairs"].append(item)
    return out


def _differ(conflict: dict) -> bool:
    """Значения правда разные, а не только их происхождение (bib_by)."""
    va, vb = conflict["survivor"], conflict["retired"]
    if isinstance(va, dict) and isinstance(vb, dict) and conflict["field"].startswith("bib."):
        va, vb = ({k: v for k, v in x.items() if k != "bib_by"} for x in (va, vb))
    return va != vb


_HELD = ("bib.title", "bib.number", "valid_from", "valid_to")


def _own_files(card: dict) -> list[dict]:
    return [s for s in card["payload"].get("sources") or [] if not s.get("quote")
            and isinstance(s.get("object"), str) and s["object"].startswith("obj:")]


def edition(conn, store, survivor, retired, *, agent: str, choices: dict | None = None) -> dict:
    """«Другая редакция»: по записи-редакции на файл под старшей карточкой; младшая объединяется со старшей;
    старшая теряет собственные источники-файлы в той же ревизии объединения, так что его можно отменить. Значения
    младшей, которые правда отличаются, без выбора (choices) не теряются: MergeError merge_choice_required до того,
    как записана хоть одна редакция (same-work-3)."""
    a, b = _card(conn, uuid.UUID(str(survivor))), _card(conn, uuid.UUID(str(retired)))
    if a is None or b is None:
        raise merges.MergeError("both cards must be live", code="merge_missing")
    plan = merges.plan(a["payload"], b["payload"], f"atm:{a['id']}", f"atm:{b['id']}", choices)
    # what an edition record holds (5.9: its label, valid_from, valid_to) stays on the younger card's own editions:
    # those values need no choice; without a file of its own the younger card gets no edition, and nothing is held
    held = set(_HELD) if _own_files(b) else set()
    differ = [c for c in plan["conflicts"] if _differ(c) and c["field"] not in held]
    if differ:
        fields = ", ".join(c["field"] for c in differ)
        raise merges.MergeError(f"the cards differ in {fields}: choose which value stays (choices)",
                                code="merge_choice_required", conflicts=differ)
    choices = {**(choices or {}), **{c["field"]: "survivor" for c in plan["conflicts"]}}
    made = []
    for card in (a, b):
        # the label of the card's own fields (number and title, cards.label), so the words of each edition stay
        label = cards.label(card["bib"], card["payload"].get("bib_en")) or card["payload"].get("label") or \
            {"ru": str(card["bib"].get("number") or card["bib"].get("title"))}
        dates = {k: card["payload"][k] for k in ("valid_from", "valid_to") if card["payload"].get(k)}
        for src in _own_files(card):
            made.append(Proposal("atom", {"ref": f"@e{len(made)}", "kind": "edition", "label": label, **dates,
                                          "edition_of": f"atm:{a['id']}", "sources": [src]}))
    editions: list[str] = []
    # the editions and the merge are one transaction, and the merge keeps their ids: its undo retires them
    # (cards-programs-3)
    with conn.transaction():
        if made:
            result = check.submit(conn, store, None, made, agent=agent)
            if result.state != "approved":
                raise merges.MergeError("the editions were not written", code="merge_text")
            editions = [str(r["record_id"]) for r in result.records]
        # the files go to the editions: the card loses them in the merge revision itself, which stays the last one
        done = merges.merge(conn, a["id"], b["id"], agent=agent, rule="chosen", choices=choices, files=False,
                            editions=editions)
    return {"merge": done["id"], "editions": editions}


def _norm(text: str) -> str:
    return " ".join(text.split()).lower()


def compare_pages(a: dict[int, str], b: dict[int, str]) -> int | None:
    """Первая страница, где тексты двух файлов расходятся; None — расхождения нет. Страница есть у одного — расхождение."""
    for page in sorted(set(a) | set(b)):
        if _norm(a.get(page, "")) != _norm(b.get(page, "")):
            return page
    return None


def pair_files(conn, a_payload: dict, b_payload: dict) -> dict | None:
    """Чем различаются файлы двух карточек пары: число страниц каждого, первая разная страница и «другой файл той же
    работы». Только из того, что уже прочитано (object_facts, object_text): файлы здесь не читаются. None — у одной из
    карточек нет файла."""
    fa, fb = _files(conn, a_payload), _files(conn, b_payload)
    if not fa or not fb:
        return None
    da, db = next(iter(fa)), next(iter(fb))
    if da == db:
        return None
    pages = []
    texts = []
    for digest in (da, db):
        row = conn.execute("SELECT pages FROM object_facts WHERE digest = %s", (digest,)).fetchone()
        text = dict(conn.execute("SELECT page, text FROM object_text WHERE digest = %s AND page > 0", (digest,))
                    .fetchall())
        pages.append(row[0] if row and row[0] is not None else (max(text) if text else None))
        texts.append(text)
    differ = compare_pages(*texts) if texts[0] and texts[1] else None
    same = fa[da] is not None and fa[da] == fb[db]
    return {"pages": pages, "differ": None if same else differ, "other_file": not same}
