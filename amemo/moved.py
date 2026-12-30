"""Файл переехал или изменился (литература, lit-9; спецификация, разделы 6.5 и 6.6).

  relocate(conn, store, object_id, n, agent=…, cut=…) — при открытии место не отвечает: файл с тем же именем и
    размером, потом с тем же отпечатком — в той же папке, в папке документов, в папках других известных файлов.
    Нашёл — новое место, старое помечено ушедшим. Путь к файлу или None; искал не везде (held.SEARCH_MAX,
    held.FOLDERS_MAX) — отметка в cut.
  bind(conn, store, object_id, n, file, agent=…) — «Указать»: тот же отпечаток — место записано; другой — MovedError
    other_file («Это другой файл.»).
  find_folder(conn, store, folder, agent=…, also=…) — «Найти», первый шаг: по отпечатку; (найдено, искали):
    «Найдено 214 из 230». also — файл, у которого нажали «Найти»: он ищется, даже когда пришёл из облачного кристалла и
    места здесь не имел.
  same_work(conn, folder, objects) — «Найти», второй шаг, для файлов, которых не нашёл первый (издатели штампуют каждую
    скачанную копию, отпечатки не сходятся): PDF этой папки, который сам называет DOI их карточки, потом PDF, где
    дословно стоят все цитаты записей (same_quotes). Только предлагает; привязывает accept_work — «Принять»: файл
    становится ещё одним файлом карточки («Ещё файл»). same_works — то же по шагам, для работы со «Стоп».
  offer(conn, found) — предложенные файлы для экрана: id вместо пути; служба помнит путь OFFER_AGE секунд; offers —
    те из них, которые ещё можно принять.
  replaced(conn, store, card, files) — «Это он»: у этих потерянных файлов карточки теперь есть другой; их больше не
    ищут и не считают. Неизвестно, у каких, — у первого. Нашёлся сам потерянный файл — отметки нет (_note).
  new_version(conn, store, object_id, file, agent=…) — тот же путь, новые байты: новая версия того же объекта, без
    копии; тот же текст (same_text) — пунктов нет, иначе source_changed у записей, чья цитата в нём не стоит.
  arrived(conn, store, digest) — байты появились любым путём: записи, написанные раньше файла, сверяются с ним, а
    вопросы «файл изменился», чьи цитаты стоят в новом тексте, закрываются. Никому не уходит ничего.
  check_all(conn, store, agent=…) — «Проверить файлы»: все места по нажатию; быстрая проверка (размер и время),
    отпечаток заново только у изменившихся. {"not_found": 3, "changed": 1}, и "cut": True, если искали не везде.
  look(conn, store, place, …) — взгляд на одно место, общий для check_all и заботы о документах (amemo/care.py).
    Место, которое не ответило, остаётся живым, но без seen_at: диск вернётся — вернётся и отметка.
  lost(conn) — последние версии файлов, которые последний взгляд не нашёл: по записанному, без чтения диска."""
from __future__ import annotations

import contextlib
import logging
import os
import time
import uuid
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from . import cards, copies, held, lang, lookup, objects, places, review, same_quotes, same_text
from .doc_jobs import FOLDER_MAX
from .ids import uuid7
from .ocfl_store import ObjectStore

log = logging.getLogger(__name__)


class MovedError(ValueError):
    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _version(conn, object_id, n):
    row = conn.execute("SELECT v.digest, v.size, o.original_name FROM object_version v JOIN object o ON o.id = "
                       "v.object_id WHERE v.object_id = %s AND v.n = %s AND o.kind = 'file'",
                       (object_id, n)).fetchone()
    if row is None or row[0] is None:
        raise MovedError(f"obj:{object_id}: no file version {n}", "not_found")
    return row


def _gone_folders(conn, object_id, n) -> list[Path]:
    out = []
    for host, value in conn.execute("SELECT host, value FROM object_place WHERE object_id = %s AND n = %s AND "
                                    "kind = 'path' ORDER BY added_at DESC", (object_id, n)).fetchall():
        path = places.path_of(host, value)
        if path is not None and Path(path).parent.is_dir():
            out.append(Path(path).parent)
    return out


def _note(conn, object_id, n, file: Path, agent: str) -> None:
    """Новое место; живые места этой версии, которые больше не отвечают, — ушедшие."""
    with conn.transaction():
        at = objects._lock(conn)
        for place in places.live(conn, _version(conn, object_id, n)[0], among=[object_id]):
            if place.n == n and places.reach(place) is None:
                conn.execute("UPDATE object_place SET gone_at = %s WHERE id = %s", (at, place.id))
        places.note(conn, object_id, n, file, added_by=agent, at=at)
        # the file itself is here: lost once more, it is looked for and counted again (replaced)
        conn.execute("UPDATE meta SET value = value - %s::text WHERE key = %s "
                     "AND %s = (SELECT max(v.n) FROM object_version v WHERE v.object_id = %s)",
                     (str(object_id), REPLACED, n, object_id))


def _once(folders: list[Path]) -> list[Path]:
    unique: dict[str, Path] = {}
    for folder in folders:
        unique.setdefault(os.path.normcase(str(folder)), folder)
    return list(unique.values())


def relocate(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int, *,
             agent: str = "person:local", cut: list | None = None) -> Path | None:
    object_id = objects.object_uuid(object_id)
    digest, size, name = _version(conn, object_id, n)
    if size is None:
        return None
    stopped: list = []
    folders = _once(_gone_folders(conn, object_id, n) + held._folders(conn, store.docs, cut=stopped))
    found = held._search(folders, name or "", size, digest, cut=stopped)
    if found is None:
        if stopped and cut is not None:
            cut.append(True)
        return None
    _note(conn, object_id, n, found, agent)
    arrived(conn, store, digest)
    return found


def bind(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int, file: Path, *,
         agent: str) -> None:
    object_id = objects.object_uuid(object_id)
    digest, _, _ = _version(conn, object_id, n)
    if held._sha(Path(file)) != digest:
        raise MovedError("the file has other bytes", "other_file")
    _note(conn, object_id, n, Path(file), agent)
    _recheck_quietly(conn, store, digest, agent=agent)


def _recheck_quietly(conn, store, digest: str, *, agent: str) -> None:
    """The own check after a place is written (witness-programs-5): the place stays and the press answers, whatever
    the check meets; its failure is written to the log."""
    try:
        recheck(conn, store, digest, agent=agent)
        arrived(conn, store, digest)
    except Exception:                            # noqa: BLE001 — the file is bound; the check waits for the next one
        log.warning("the own check after binding a file failed", exc_info=True)


REPLACED = "files_replaced"      # meta: id потерянных файлов, вместо которых человек принял другой («Это он»)
NOT_REPLACED = f"NOT coalesce((SELECT rf.value ? o.id::text FROM meta rf WHERE rf.key = '{REPLACED}'), false)"

# Последняя версия файла без байт на этом компьютере, по записанному (состояния — как у document_list.STATE): нет копии,
# придержанных байт, места Zotero и места, которое ответило на последний взгляд (look); место когда-то было. Не
# потерян: убранный из списка; файл, на чьё место вернули прежнюю версию (put_back); заменённый («Это он»).
LOST = (
    "SELECT o.id, v.n, v.digest, v.size, o.original_name FROM object o JOIN LATERAL (SELECT lv.n, lv.digest, lv.size "
    "FROM object_version lv WHERE lv.object_id = o.id ORDER BY lv.n DESC LIMIT 1) v ON true "
    "WHERE o.kind = 'file' AND v.digest IS NOT NULL "
    "AND NOT EXISTS (SELECT 1 FROM object_copy c WHERE c.digest = v.digest) "
    "AND NOT EXISTS (SELECT 1 FROM object_held h WHERE h.digest = v.digest) "
    "AND EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = o.id AND p.kind IN ('path', 'zotero')) "
    "AND NOT EXISTS (SELECT 1 FROM object_version sv JOIN object_place p ON p.object_id = sv.object_id AND p.n = sv.n "
    "WHERE sv.digest = v.digest AND p.gone_at IS NULL "
    "AND (p.kind = 'zotero' OR (p.kind = 'path' AND p.seen_at IS NOT NULL))) "
    "AND NOT EXISTS (SELECT 1 FROM object_place pb JOIN object_place pg ON pg.object_id = pb.object_id "
    "AND pg.key = pb.key AND pg.kind = 'path' AND pg.gone_at IS NOT NULL AND pg.n = v.n WHERE pb.object_id = o.id "
    "AND pb.n <> v.n AND pb.kind = 'path' AND pb.gone_at IS NULL AND pb.seen_at IS NOT NULL) "
    "AND NOT (EXISTS (SELECT 1 FROM document_preference dp WHERE dp.object_id = o.id AND dp.archived) "
    "AND NOT EXISTS (" + cards.HOLDER + ")) AND " + NOT_REPLACED)


def lost(conn: psycopg.Connection) -> list[tuple]:
    """[(object_id, n, digest, size, name)] — LOST; диск не читается."""
    return conn.execute(LOST + " ORDER BY o.id", {"retired": list(cards.RETIRED)}).fetchall()


def _not_found(conn, store, also: uuid.UUID | None = None) -> list[tuple]:
    """Последние версии файлов, байтов которых здесь нет: (object_id, n, digest, size, name). also — файл, который
    назвал человек: без оговорок про убранные и про облачный кристалл."""
    # not a removed document (archived and held by no current card or edition: «Убрать» is not undone without a
    # word), and not a file of a cloud crystal that never had a place here: that one is «not here» (moved-select-4)
    rows = conn.execute(
        "SELECT v.object_id, v.n, v.digest, v.size, o.original_name FROM object_version v JOIN object o ON o.id = "
        "v.object_id WHERE o.kind = 'file' AND v.digest IS NOT NULL AND v.n = (SELECT max(n) FROM object_version w "
        "WHERE w.object_id = v.object_id) "
        "AND (o.id = %s OR ("
        "NOT (EXISTS (SELECT 1 FROM document_preference dp WHERE dp.object_id = o.id AND dp.archived) "
        "AND NOT EXISTS (SELECT 1 FROM source hs JOIN atom_current hr ON hr.id = hs.atom_revision_id JOIN atom ha "
        "ON ha.id = hr.atom_id WHERE hs.object_id = o.id AND hs.quote IS NULL AND ha.kind IN ('document', 'edition') "
        "AND ha.status <> ALL(%s))) "
        "AND NOT (EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = o.id) "
        "AND NOT EXISTS (SELECT 1 FROM object_place op WHERE op.object_id = o.id)) "
        "AND " + NOT_REPLACED + ")) "
        "ORDER BY v.object_id", (also, list(cards.RETIRED))).fetchall()
    return [r for r in rows if objects.file_state(conn, store, r[0], r[1]) == "not_found"
            and put_back(conn, r[0], r[1]) is None]


def put_back(conn, object_id, n: int) -> int | None:
    """The version that was put back in place of version n (documents-pages-6, read-10 documents-lookup-0): its live
    place answers and holds the path where version n was, as places.note leaves it when earlier bytes return. An old
    copy or the same bytes in another folder prove nothing: version n is still lost there. None — nothing put back."""
    rows = conn.execute(
        "SELECT p.id, p.object_id, p.n, p.host, p.value, p.size, p.mtime_ns, v.digest FROM object_place p "
        "JOIN object_version v ON v.object_id = p.object_id AND v.n = p.n WHERE p.object_id = %s AND p.n <> %s "
        "AND p.kind = 'path' AND p.gone_at IS NULL AND v.digest IS NOT NULL AND EXISTS (SELECT 1 FROM object_place g "
        "WHERE g.object_id = p.object_id AND g.n = %s AND g.kind = 'path' AND g.gone_at IS NOT NULL AND g.key = p.key) "
        "ORDER BY p.n DESC", (object_id, n, n)).fetchall()
    return next((row[2] for row in rows if places.reach(places.Place(*row)) is not None), None)


def find_folder(conn: psycopg.Connection, store: ObjectStore, folder: Path, *, agent: str,
                also: uuid.UUID | None = None, left: list | None = None, cut: list | None = None) -> tuple[int, int]:
    """left получает id файлов, которых в папке не нашлось: их ищет второй шаг (same_work). Папку назвал человек:
    предел — doc_jobs.FOLDER_MAX, поиск, остановленный на нём, отмечается в cut."""
    missing = _not_found(conn, store, also)
    there = held._search_all([Path(folder)], [(digest, name or "", size or 0) for _, _, digest, size, name in missing],
                             limit=FOLDER_MAX, cut=cut)
    found = 0
    for object_id, n, digest, _, _ in missing:
        file = there.get(digest)
        if file is not None:
            _note(conn, object_id, n, file, agent)
            _recheck_quietly(conn, store, digest, agent=agent)
            found += 1
        elif left is not None:
            left.append(object_id)
    return found, len(missing)


# --- «Найти», the second step (6.5): another file of the same work, by the DOI the file itself names, then by the
# quotes of the records ---

WORK_FILES = 2_000              # PDFs opened for one look at the folder; more — «Укажите папку точнее»
WORK_SECONDS = 60               # for the whole second step


def _works(conn, files: list, first) -> dict[str, list[tuple[str, set, list]]]:
    """DOI → the person's own cards of these files whose DOI is trusted (4.3): (id, the digests the card holds, the lost
    file a PDF with this DOI stands for): `first` or the only one of these files the card has; of several the DOI does
    not tell which: []. A card of a cloud crystal is not here: its files are changed on the server («Ещё файл» refuses
    it)."""
    out: dict[str, list[tuple[str, set, list]]] = {}
    for doi, card, digests, own in conn.execute(
            "SELECT DISTINCT k.value, a.id, ARRAY(SELECT v.digest FROM source f JOIN object_version v "
            "ON v.object_id = f.object_id WHERE f.atom_revision_id = r.id AND f.quote IS NULL AND v.digest IS NOT NULL "
            "ORDER BY 1), ARRAY(SELECT DISTINCT w.object_id FROM source w WHERE w.atom_revision_id = r.id "
            "AND w.quote IS NULL AND w.object_id = ANY(%s) ORDER BY 1) "
            "FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
            "JOIN atom a ON a.id = r.atom_id JOIN card_key k ON k.atom_id = a.id AND k.kind = 'doi' AND k.trusted "
            "WHERE s.object_id = ANY(%s) AND s.quote IS NULL AND a.kind = 'document' AND r.payload ? 'bib' "
            "AND a.status <> ALL(%s) AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) "
            "ORDER BY k.value, a.id", (files, files, list(cards.RETIRED))).fetchall():
        out.setdefault(doi, []).append((str(card), set(digests),
                                        [first] if first in own else own if len(own) == 1 else []))
    return out


def _pdfs(folder: Path, forbidden: tuple):
    """PDFs of the folder with its subfolders, by name; hidden folders, the folders of amemo and files that a cloud
    drive keeps only online are passed by."""
    skip = [Path(f).resolve() for f in forbidden if f is not None]
    for here, dirs, files in os.walk(folder, followlinks=False):
        at = Path(here)
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and not any(
            (at / d).resolve().is_relative_to(s) for s in skip))
        for name in sorted(files):
            file = at / name
            if name.lower().endswith(".pdf") and not name.startswith(".") and not file.is_symlink() \
                    and not places.online_only(file):
                yield file


def _named_doi(file: Path) -> str | None:
    """The DOI a PDF names as its own: XMP, then its first two pages (cite.patterns). Not readable — None."""
    from .cite import patterns
    try:
        import pymupdf
        with pymupdf.open(file) as doc:
            pages = [doc[k].get_text() for k in range(min(2, doc.page_count))]
            xmp = doc.get_xml_metadata() or ""
    except Exception:                               # noqa: BLE001 — a broken or closed file is not a match
        return None
    return patterns.find(*pages, xmp=xmp).get("DOI") if pages else None


def _quoted(conn, files: list, first, offered: set[str]) -> list[list]:
    """What same_quotes.fitting looks for: [((card, the digests it holds, [the file quoted]), its quotes)] of the
    person's own cards that hold one of these files whole; first the cards of the file on whose page «Найти» was
    pressed, then the rest. A card of some pages of a file, one with too little quoted (same_quotes.needed) and an
    offered one are not here."""
    out: list[list] = [[], []]
    for card, object_id, payload, digests in conn.execute(
            "SELECT DISTINCT a.id, s.object_id, r.payload, ARRAY(SELECT v.digest FROM source f JOIN object_version v "
            "ON v.object_id = f.object_id WHERE f.atom_revision_id = r.id AND f.quote IS NULL AND v.digest IS NOT NULL "
            "ORDER BY 1) FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
            "JOIN atom a ON a.id = r.atom_id WHERE s.object_id = ANY(%s) AND s.quote IS NULL "
            "AND a.kind = 'document' AND r.payload ? 'bib' "
            "AND a.status <> ALL(%s) AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) "
            "ORDER BY a.id, s.object_id", (files, list(cards.RETIRED))).fetchall():
        if str(card) in offered or cards.part_of(payload, object_id) is not None:
            continue
        quotes = same_quotes.needed([q for q in same_quotes.of_card(conn, card) if q.object_id == object_id])
        if quotes:
            out[0 if object_id == first else 1].append(((str(card), set(digests), [object_id]), quotes))
    return out


def same_works(conn: psycopg.Connection, folder: Path, files: list, *, first: uuid.UUID | None = None,
               forbidden: tuple = (), cut: list | None = None, seconds: float | None = None) -> Iterator[dict | None]:
    """same_work step by step: an offer, or None — a place for a pause. The base is asked here, at once; the walk that
    comes back reads the disk only, so its steps may go on with another connection."""
    until = time.monotonic() + (WORK_SECONDS if seconds is None else seconds)
    works = _works(conn, files, first) if files else {}
    quoted = _quoted(conn, files, first, set()) if files else []
    return _walk_works(Path(folder), works, quoted, forbidden, cut, until)


def _walk_works(folder: Path, works: dict, quoted: list, forbidden: tuple, cut: list | None,
                until: float) -> Iterator[dict | None]:
    seen: set[tuple[str, str]] = set()
    stopped = False

    def through(fitting) -> Iterator[dict | None]:
        nonlocal stopped
        for opened, file in enumerate(_pdfs(folder, forbidden)):
            if opened >= WORK_FILES or time.monotonic() > until:
                stopped = True
                return
            fit = fitting(file)
            digest = held._sha(file) if fit else None
            new: dict[str, dict] = {}
            for card, known, gone in fit:
                if digest is not None and digest not in known and (card, digest) not in seen:
                    one = new.setdefault(card, {"card": card, "file": file, "digest": digest, "lost": []})
                    one["lost"] += gone             # one file may have the quotes of two lost ones
            seen.update((card, one["digest"]) for card, one in new.items())
            yield from new.values()
            yield None

    def by_doi(file: Path) -> list[tuple[str, set, list]]:
        out = []
        for card, known, gone in works.get(_named_doi(file) or "", []):
            # a card may have several lost files: the quotes, when there are any, tell better which of them this one is
            mine = [one for waiting in quoted for one in waiting if one[0][0] == card]
            fit = [o for key in same_quotes.fitting(file, mine) for o in key[2]] if mine else []
            out.append((card, known, fit or gone))
        return out

    if works:
        yield from through(by_doi)
    named = {card for card, _ in seen}                # a card whose file named its DOI: its quotes are not looked for
    for waiting in quoted:
        left = [one for one in waiting if one[0][0] not in named]
        if left:
            yield from through(lambda file, left=left: same_quotes.fitting(file, left, until=until))
    if cut is not None and (stopped or time.monotonic() > until):
        cut.append(True)


def same_work(conn: psycopg.Connection, folder: Path, files: list, *, first: uuid.UUID | None = None,
              forbidden: tuple = (), cut: list | None = None) -> list[dict]:
    """[{card, file, digest, lost}] — PDFs of the folder that a card of one of these files (object ids) does not hold
    yet and that name its trusted DOI or, for a card with no such PDF, have every quote of the records from the file;
    lost — which of these files it stands for, [] — not known. The DOI is looked for in the whole folder first: reading
    for the quotes takes only the time that is left, first for the file `first`. Nothing is written. A search stopped
    at its limit is marked in cut."""
    found = same_works(conn, folder, files, first=first, forbidden=forbidden, cut=cut)
    return [one for one in found if one is not None]


OFFER_AGE = 3600                # секунд: столько ждут нажатия «Принять» файлы, которые предложило «Найти»
OFFERS = 200                    # предложений одного нажатия
_OFFERS: dict[str, dict] = {}   # id → {card, file, digest, lost, at}; память процесса: путь из службы не выходит


def offer(conn, found: list[dict]) -> list[dict]:
    """The files of the same work as the screen shows them (offers), remembered under new ids."""
    now = time.monotonic()
    for old in [k for k, v in list(_OFFERS.items()) if now - v["at"] > OFFER_AGE]:
        _OFFERS.pop(old, None)
    keys = []
    for one in found:
        keys.append(str(uuid7()))
        _OFFERS[keys[-1]] = {**one, "at": now}
    return offers(conn, keys)


def offers(conn, keys: list[str]) -> list[dict]:
    """Those of these offers that may still be taken: an id, the card and the name of the file, never a path."""
    live = {key: one for key in keys if (one := offered(key)) is not None}
    names = lookup.labels(conn, [f"atm:{one['card']}" for one in live.values()], lang=lang.current())
    return [{"id": key, "card": one["card"], "name": one["file"].name,
             "label": (names.get(f"atm:{one['card']}") or {}).get("label") or one["file"].name}
            for key, one in live.items()]


def offered(key: str) -> dict | None:
    """The offer of this id while it may still be taken: not older than OFFER_AGE, not declined, not taken."""
    got = _OFFERS.get(key)
    return got if got is not None and time.monotonic() - got["at"] <= OFFER_AGE else None


def drop_offers(keys: list[str]) -> int:
    """«Нет»: these files are not offered any more."""
    return sum(_OFFERS.pop(key, None) is not None for key in keys)


def replaced(conn: psycopg.Connection, store: ObjectStore, card: str, files: list) -> list[uuid.UUID]:
    """«Это он»: the card has another file of the same work now, so those of these files (`lost` of the offer) that are
    still not found are neither looked for nor counted any more; [] — it is not known which: the first lost one of the
    card. The card, its row, the quotes and their versions stay as they are."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (REPLACED,)).fetchone()
    before, marked = set(row[0]) if row is not None else set(), []
    for (object_id,) in conn.execute(
            "SELECT s.object_id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id JOIN object o "
            "ON o.id = s.object_id WHERE r.atom_id = %s AND s.quote IS NULL AND o.kind = 'file' ORDER BY s.position",
            (uuid.UUID(str(card)),)).fetchall():
        if (files and object_id not in files) or str(object_id) in before:
            continue
        n = conn.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (object_id,)).fetchone()[0]
        if n is None or objects.file_state(conn, store, object_id, n) != "not_found":
            continue
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, jsonb_build_array(%s::text)) ON CONFLICT (key) DO "
                     "UPDATE SET value = CASE WHEN meta.value @> excluded.value THEN meta.value "
                     "ELSE meta.value || excluded.value END", (REPLACED, str(object_id)))
        marked.append(object_id)
        if not files:
            break
    return marked


def accept_work(conn: psycopg.Connection, store: ObjectStore, file: Path, digest: str, card: str, *,
                agent: str) -> tuple[uuid.UUID, int] | None:
    """«Принять» of one offer of same_work: the file is added from its place and becomes one more file of the card: its
    (object_id, version). None — the card holds it already. The bytes are not the offered ones — MovedError
    other_file."""
    from . import cards_fill
    if held._sha(file) != digest:
        raise MovedError("the file changed after it was offered", "other_file")
    got = objects.add_file(conn, store, file, agent=agent)
    held.settle(conn, file, got.version.digest, file.name)
    if not cards_fill.second_file(conn, store, card, str(got.version.object_id), got.version.n, agent=agent):
        return None
    return got.version.object_id, got.version.n


def _judge(conn: psycopg.Connection, store: ObjectStore, digest: str) -> int:
    """Every source of this digest in the own crystals whose verdict is not ok is judged against the file again
    (level2.judge_source, as an import does) and its verdict written. Failures of one source do not stop the others.
    The number judged. An open item of the record goes to its new lane by itself (review.lane_sql)."""
    from . import profile
    from .check import level2
    from .check.report import Report

    checked = 0
    rows = conn.execute(
        "SELECT s.atom_revision_id, s.position, r.payload -> 'sources' -> s.position, x.kind, x.crystal "
        "FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom x ON x.id = r.atom_id "
        "JOIN object_version v ON v.object_id = s.object_id AND v.n = s.object_version "
        "WHERE v.digest = %s AND s.verdict IS DISTINCT FROM 'ok' "
        # a copy of a cloud crystal: source.verdict is the server's; the own check there is witness.recheck
        "AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = x.crystal) ORDER BY 1, 2", (digest,)).fetchall()
    for revision_id, position, src, kind, crystal in rows:
        if not isinstance(src, dict):
            continue
        try:
            rules = profile.rules_for_kind(conn, kind, crystal=crystal) if kind else None
            got = level2.judge_source(conn, store, "atom", src, position, Report(), rules=rules)
        except Exception:                    # noqa: BLE001 — one source does not stop the others
            continue
        if got.verdict is None:
            continue
        conn.execute("UPDATE source SET verdict = %s, page = %s, anchor = %s, checked_at = %s "
                     "WHERE atom_revision_id = %s AND position = %s",
                     (got.verdict, got.page, got.anchor, _now(), revision_id, position))
        checked += 1
    return checked


def recheck(conn: psycopg.Connection, store: ObjectStore, digest: str, *, agent: str) -> int:
    """The own check right after a file is bound («Указать», «Найти»; spec 7.4, П7.7): every source of this digest is
    judged again (_judge), in the copies of cloud crystals too. The number checked."""
    checked = _judge(conn, store, digest)
    # the own check in the copies of cloud crystals: a source_witness row of the member, sent alone (lit-30b)
    from . import witness
    for object_id, n in conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s ORDER BY 1, 2",
                                     (digest,)).fetchall():
        try:
            with conn.transaction():
                checked += witness.recheck(conn, store, object_id, n)
        except Exception:                        # noqa: BLE001 — the own check never undoes the new place
            continue
    return checked


# the sources of a digest in the own crystals that were written without its file or without its text
_WAITING = ("SELECT 1 FROM source s JOIN object_version v ON v.object_id = s.object_id AND v.n = s.object_version "
            "JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom x ON x.id = r.atom_id "
            "WHERE v.digest = %s AND s.verdict = ANY(%s) "
            "AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = x.crystal) LIMIT 1")


def arrived(conn: psycopg.Connection, store: ObjectStore, digest: str | None, *, read: bool = False) -> None:
    """The bytes of this digest came by any road (cited, added, dropped, taken in, a new version), or their pages were
    read now (read). What was written about them before is compared with them: a source without its file is judged
    again, and a question «the file changed» whose quotes stand in the new text is closed (review.settle_changed).
    Nothing is sent: the own check in the copies of cloud crystals waits for a press (recheck). Called after the file
    is written down; a failure is logged and undoes nothing, in the one transaction of a program's write
    (rights.held) either: there the comparison is a savepoint."""
    inside = conn.info.transaction_status == psycopg.pq.TransactionStatus.INTRANS
    try:
        if digest is None or objects._team_server(conn):
            return
        with conn.transaction() if inside else contextlib.nullcontext():
            waits = ["no_file", "no_text"] if read else ["no_file"]
            if conn.execute(_WAITING, (digest, waits)).fetchone() is not None:
                _judge(conn, store, digest)
            # The cited version can arrive after the newest one.
            for object_id, n, newest in conn.execute(
                    "SELECT v.object_id, v.n, latest.n FROM object_version v CROSS JOIN LATERAL "
                    "(SELECT max(n) AS n FROM object_version WHERE object_id = v.object_id) latest "
                    "WHERE v.digest = %s AND EXISTS (SELECT 1 FROM source s JOIN review_item ri "
                    "ON ri.atom_revision_id = s.atom_revision_id WHERE s.object_id = v.object_id "
                    "AND s.object_version < latest.n AND v.n IN (s.object_version, latest.n) "
                    "AND ri.reason = 'source_changed' AND ri.state = ANY(%s))", (digest, list(review.OPEN))).fetchall():
                objects.extraction(conn, store, object_id, n)
                review.settle_changed(conn, object_id, newest)
    except Exception:                            # noqa: BLE001 — the file is here; the comparison waits
        log.warning("the records of a file that came were not compared with it", exc_info=True)


def new_version(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID, file: Path, *,
                agent: str) -> int | None:
    """Новая версия объекта из file (тот же путь, другие байты). Номер новой версии или None — такие байты уже есть."""
    n, digest = _new_version(conn, store, object_id, file, agent=agent)
    arrived(conn, store, digest)                 # bytes known before too: until now they may have been only named here
    return n


def _new_version(conn, store: ObjectStore, object_id: uuid.UUID, file: Path, *, agent: str) -> tuple[int | None, str]:
    """new_version до сверки записей: (номер новой версии или None, отпечаток)."""
    digest, st, got = objects._read_once(Path(file))
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = objects._lock(conn)
        row = conn.execute("SELECT n FROM object_version WHERE object_id = %s AND digest = %s",
                           (object_id, digest)).fetchone()
        if row is not None:
            places.note(conn, object_id, row[0], Path(file), added_by=agent, at=at, st=st)
            return None, digest
        # these bytes are another known personal file moved or renamed onto this path, not an edit of this one: the
        # place goes to that file, this object's place is marked gone (note) and _not_found looks for it
        other = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s AND object_id <> %s AND NOT "
                             "EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = object_version.object_id) "
                             f"ORDER BY {objects.personal_first(conn)}, n DESC LIMIT 1",
                             (digest, object_id)).fetchone()
        if other is not None:
            places.note(conn, other[0], other[1], Path(file), added_by=agent, at=at, st=st)
            return None, digest
        old = conn.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (object_id,)).fetchone()[0]
        n = old + 1
        conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                     "VALUES (%s, 'file', %s, %s, %s, %s)", (object_id, n, digest, st.st_size, at))
        places.note(conn, object_id, n, Path(file), added_by=agent, at=at, st=st)
        name = conn.execute("SELECT original_name FROM object WHERE id = %s", (object_id,)).fetchone()
        copies.follow(conn, store, object_id, n, Path(file), (name and name[0]) or Path(file).name, digest, by=agent)
        if got is not None and got is not objects._NOT_READ:
            objects._keep_text(conn, digest, got, at)
        questions(conn, object_id, old, n, got, agent=agent, at=at)
    return n, digest


def questions(conn: psycopg.Connection, object_id: uuid.UUID, old: int, n: int, got, *, agent: str, at) -> None:
    """После новой версии n (в её транзакции): тот же текст, что у old (same_text.decide), — пунктов нет; иначе
    source_changed у каждой записи, чья цитата в новом тексте не стоит (review.on_new_version). got — текст новой
    версии (sources.Extracted); не прочитан или прочитана часть страниц — равенства не видно: пункты закроет arrived."""
    if got is objects._NOT_READ or (got is not None and got.numbers is not None):
        got = None
    old_digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                              (object_id, old)).fetchone()[0]
    if old_digest is not None and got is not None:
        facts = conn.execute("SELECT text_norm FROM object_facts WHERE digest = %s", (old_digest,)).fetchone()
        if facts is None or facts[0] is None:
            try:
                same_text.remember(conn, old_digest, objects._from_cache(conn.execute(
                    "SELECT page, text, text_source FROM object_text WHERE digest = %s ORDER BY page",
                    (old_digest,)).fetchall()).pages)
            except IndexError:
                pass
    if not (got is not None and same_text.decide(conn, object_id, old, n, got.pages)):
        review.on_new_version(conn, object_id, n, agent=agent, at=at)


def _times(path: str | None) -> tuple[int, int | None] | None:
    """(size, time) of the file as places.note writes them; None — no file."""
    try:
        st = os.stat(path) if path is not None else None
    except (OSError, ValueError):
        return None
    return (st.st_size, st.st_mtime_ns if st.st_mtime_ns > 0 else None) if st is not None else None


def look(conn: psycopg.Connection, store: ObjectStore, place: places.Place, *, agent: str, seen: bool = True) -> str:
    """What the live place answers now; seen — whether it answered the last look.

    there   — the file of its version (also one a cloud drive keeps only online), or a file put back;
    changed — other bytes: a new version of the document is written (new_version);
    unread  — other bytes amemo could not read: nothing is written, the look is not whole;
    lost    — nothing there, or a file that is not this document's. The place stays live and loses seen_at (lost)."""
    path = places.path_of(place.host, place.value)
    before = _times(path)
    found = places.reach(place, digest_of=objects._file_digest) if path is not None else None
    if found is not None or places.not_downloaded(place):
        # the bytes were read again only because the time or the size differ: the next look need not read them
        fresh = found is not None and before is not None and before != (place.size, place.mtime_ns) \
            and _times(path) == before
        if fresh or not seen:
            size, mtime = before if fresh and before is not None else (place.size, place.mtime_ns)
            conn.execute("UPDATE object_place SET seen_at = %s, size = %s, mtime_ns = %s WHERE id = %s "
                         "AND gone_at IS NULL", (_now(), size, mtime, place.id))
        if found is not None and not seen:
            arrived(conn, store, place.digest)       # the disk is back: records written meanwhile knew no file
        return "there"
    # an object of a cloud crystal never gets a version here: the server refuses it (object_conflict); the changed file
    # becomes an object of its own when it is cited or added (read-4 moved-select-3). A file that is only online is not
    # read: the look would make the cloud drive download it
    if before is not None and path is not None and Path(path).is_file() and not places.online_only(Path(path)) \
            and conn.execute("SELECT 1 FROM sync_object WHERE object_id = %s", (place.object_id,)).fetchone() is None:
        try:
            made = new_version(conn, store, place.object_id, Path(path), agent=agent)
        except (OSError, objects.ObjectError):
            return "unread"
        return "changed" if made is not None else "there"
    if seen:
        unseen(conn, place)
    return "lost"


def unseen(conn: psycopg.Connection, place: places.Place) -> None:
    """The last look did not find the file there. The place stays live: the disk comes back, and so does seen_at."""
    conn.execute("UPDATE object_place SET seen_at = NULL WHERE id = %s AND gone_at IS NULL", (place.id,))


def look_by_path(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID, n: int, digest: str,
                 size: int | None, *, agent: str) -> str:
    """A file taken from the documents folder before places were written (lit-3) has only its path there; the answers
    are those of look. Found, it gets a place; other bytes at the path are its next version; nothing there — a place
    that is gone is written, by which it is counted and looked for (LOST)."""
    file = objects._in_docs(conn, store.docs, digest, size, [object_id])
    if file is not None:
        with conn.transaction():
            places.note(conn, object_id, n, file, added_by=agent, at=objects._lock(conn))
        arrived(conn, store, digest)                 # its path was known before the file: records may name it already
        return "there"
    row = conn.execute("SELECT op.path FROM object_path op WHERE op.object_id = %s ORDER BY op.added_at DESC, op.path "
                       "LIMIT 1", (object_id,)).fetchone()
    if row is None or store.docs is None:
        return "lost"
    other = objects._locate(Path(store.docs), row[0])
    if other is not None and places.online_only(other):
        return "there"
    if other is not None and conn.execute("SELECT 1 FROM sync_object WHERE object_id = %s",
                                          (object_id,)).fetchone() is None:
        try:
            if new_version(conn, store, object_id, other, agent=agent) is not None:
                return "changed"
        except (OSError, objects.ObjectError):
            return "unread"
    try:
        where = places.form(Path(store.docs) / row[0])
    except (ValueError, OSError):                   # NoDistro is a ValueError: no place can be written here
        return "lost"
    now = _now()
    conn.execute("INSERT INTO object_place (id, object_id, n, kind, host, value, key, added_by, added_at, gone_at) "
                 "SELECT %s, %s::uuid, %s, 'path', %s, %s, %s, %s, %s, %s "
                 "WHERE NOT EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = %s)",
                 (uuid7(), object_id, n, where.host, where.value, where.key, agent, now, now, object_id))
    return "lost"


def look_again(conn: psycopg.Connection, store: ObjectStore, *, agent: str, only: uuid.UUID | None = None) -> int:
    """Live places whose file now holds other bytes: each becomes a new version (look). only — of one object:
    an attachment of a note is opened before anybody pressed «Проверить файлы» (read-18 files-1). How many."""
    rows = conn.execute(
        "SELECT p.id, p.object_id, p.n, p.host, p.value, p.size, p.mtime_ns, v.digest, p.seen_at IS NOT NULL "
        "FROM object_place p JOIN object_version v ON v.object_id = p.object_id AND v.n = p.n "
        # every live place, not only one of the last version: a file put back to earlier bytes holds the place of
        # that version, and its next edit is a new version too (documents-pages-6)
        "WHERE p.kind = 'path' AND p.gone_at IS NULL "
        "AND (%s::uuid IS NULL OR p.object_id = %s)", (only, only)).fetchall()
    return sum(look(conn, store, places.Place(*row[:8]), agent=agent, seen=row[8]) == "changed" for row in rows)


def check_all(conn: psycopg.Connection, store: ObjectStore, *, agent: str) -> dict:
    """Описание модуля. Потерянные файлы ищутся там же, где при открытии (relocate), но все за один обход папок,
    поэтому предел папки — как у «Найти»."""
    changed = look_again(conn, store, agent=agent)
    lost = _not_found(conn, store)
    cut: list = []
    found: dict[str, Path] = {}
    if lost:
        folders = [folder for object_id, n, _, _, _ in lost for folder in _gone_folders(conn, object_id, n)]
        found = held._search_all(
            _once(folders + held._folders(conn, store.docs, cut=cut)),
            [(digest, name or "", size) for _, _, digest, size, name in lost if size is not None],
            limit=FOLDER_MAX, cut=cut)
    not_found = 0
    for object_id, n, digest, _, _ in lost:
        if digest in found:
            _note(conn, object_id, n, found[digest], agent)
            arrived(conn, store, digest)
        else:
            not_found += 1
    return {"not_found": not_found, "changed": changed, **({"cut": True} if cut and not_found else {})}
