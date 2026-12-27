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
    становится ещё одним файлом карточки («Ещё файл»).
  new_version(conn, store, object_id, file, agent=…) — тот же путь, новые байты: новая версия того же объекта, без
    копии; тот же текст (same_text) — пунктов нет, иначе source_changed.
  check_all(conn, store, agent=…) — «Проверить файлы»: все места по нажатию; быстрая проверка (размер и время),
    отпечаток заново только у изменившихся. {"not_found": 3, "changed": 1}, и "cut": True, если искали не везде."""
from __future__ import annotations

import logging
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from . import cards, copies, held, objects, places, review, same_quotes, same_text
from .doc_jobs import FOLDER_MAX
from .legacy_entities import QUOTE_JOIN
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
    except Exception:                            # noqa: BLE001 — the file is bound; the check waits for the next one
        log.warning("the own check after binding a file failed", exc_info=True)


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
        "AND NOT EXISTS (SELECT 1 FROM object_place op WHERE op.object_id = o.id)))) "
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


def _works(conn, files: list) -> dict[str, list[tuple[str, set]]]:
    """DOI → the person's own cards of these files whose DOI is trusted (4.3): (id, the digests the card holds). A card
    of a cloud crystal is not here: its files are changed on the server («Ещё файл» refuses it)."""
    out: dict[str, list[tuple[str, set]]] = {}
    for doi, card, digests in conn.execute(
            "SELECT DISTINCT k.value, a.id, ARRAY(SELECT v.digest FROM source f JOIN object_version v "
            "ON v.object_id = f.object_id WHERE f.atom_revision_id = r.id AND f.quote IS NULL AND v.digest IS NOT NULL "
            "ORDER BY 1) FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
            "JOIN atom a ON a.id = r.atom_id JOIN card_key k ON k.atom_id = a.id AND k.kind = 'doi' AND k.trusted "
            "WHERE s.object_id = ANY(%s) AND s.quote IS NULL AND a.kind = 'document' AND r.payload ? 'bib' "
            "AND a.status <> ALL(%s) AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) "
            "ORDER BY k.value, a.id", (files, list(cards.RETIRED))).fetchall():
        out.setdefault(doi, []).append((str(card), set(digests)))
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
    """What same_quotes.fitting looks for: [((card, the digests it holds), its quotes)] of the person's own cards that
    hold one of these files whole; first the cards of the file on whose page «Найти» was pressed, then the rest. A card
    of some pages of a file, one with too little quoted (same_quotes.needed) and an offered one are not here."""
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
            out[0 if object_id == first else 1].append(((str(card), set(digests)), quotes))
    return out


def same_work(conn: psycopg.Connection, folder: Path, files: list, *, first: uuid.UUID | None = None,
              forbidden: tuple = (), cut: list | None = None) -> list[dict]:
    """[{card, file, digest}] — PDFs of the folder that a card of one of these files (object ids) does not hold yet and
    that name its trusted DOI or, for a card with no such PDF, have every quote of the records from the file. The DOI
    is looked for in the whole folder first: reading for the quotes takes only the time that is left, first for the
    file `first`. Nothing is written. A search stopped at its limit is marked in cut."""
    out, seen, until = [], set(), time.monotonic() + WORK_SECONDS
    stopped = False

    def look(fitting) -> None:
        nonlocal stopped
        for opened, file in enumerate(_pdfs(Path(folder), forbidden)):
            if opened >= WORK_FILES or time.monotonic() > until:
                stopped = True
                return
            fit = fitting(file)
            digest = held._sha(file) if fit else None
            for card, known in fit:
                if digest is not None and digest not in known and (card, digest) not in seen:
                    seen.add((card, digest))
                    out.append({"card": card, "file": file, "digest": digest})

    works = _works(conn, files) if files else {}
    if works:
        look(lambda file: works.get(_named_doi(file) or "", []))
    for waiting in _quoted(conn, files, first, {one["card"] for one in out}) if files else ():
        if waiting:
            look(lambda file, waiting=waiting: same_quotes.fitting(file, waiting, until=until))
    if cut is not None and (stopped or time.monotonic() > until):
        cut.append(True)
    return out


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


UNCONFIRMED = ("fuzzy", "not_found", "no_file")       # the own check of an import did not confirm the place


def recheck(conn: psycopg.Connection, store: ObjectStore, digest: str, *, agent: str) -> dict:
    """The own check right after a file is bound («Указать», «Найти»; spec 7.4, П7.7): every source of this digest
    whose verdict is not ok is judged again against the file (level2.judge_source, as an import does) and its verdict
    written; an open item imported of a revision none of whose sources stays unconfirmed is closed (done). Failures
    of one source do not stop the others. {"checked", "closed"}."""
    from . import profile
    from .check import level2
    from .check.report import Report

    checked, revisions = 0, set()
    for t in ("atom",):                 # entities became records in 0029: their tables and columns are gone
        rows = conn.execute(
            f"SELECT s.{t}_revision_id, s.position, r.payload -> 'sources' -> s.position, x.kind, x.crystal "
            f"FROM source s JOIN {t}_revision r ON r.id = s.{t}_revision_id JOIN {t} x ON x.id = r.{t}_id "
            "JOIN object_version v ON v.object_id = s.object_id AND v.n = s.object_version "
            "WHERE v.digest = %s AND s.verdict IS DISTINCT FROM 'ok' "
            # a copy of a cloud crystal: source.verdict is the server's; the own check there is witness.recheck
            + ("AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = x.crystal) " if t == "atom" else "")
            + "ORDER BY 1, 2", (digest,)).fetchall()
        for revision_id, position, src, kind, crystal in rows:
            if not isinstance(src, dict):
                continue
            try:
                rules = profile.rules_for_kind(conn, kind, crystal=crystal) if kind else None
                got = level2.judge_source(conn, store, t, src, position, Report(), rules=rules)
            except Exception:                    # noqa: BLE001 — one source does not stop the others
                continue
            if got.verdict is None:
                continue
            conn.execute(f"UPDATE source SET verdict = %s, page = %s, anchor = %s, checked_at = %s "
                         f"WHERE {t}_revision_id = %s AND position = %s",
                         (got.verdict, got.page, got.anchor, _now(), revision_id, position))
            checked += 1
            revisions.add((t, revision_id))
    closed = 0
    for t, revision_id in sorted(revisions, key=lambda r: (r[0], str(r[1]))):
        shaky = conn.execute(f"SELECT 1 FROM source s {QUOTE_JOIN}WHERE s.{t}_revision_id = %s "
                             "AND coalesce(s.verdict, was.verdict) = ANY(%s) LIMIT 1",
                             (revision_id, list(UNCONFIRMED))).fetchone()
        if shaky is None:
            closed += conn.execute(
                f"UPDATE review_item SET state = 'done', closed_at = %s WHERE {t}_revision_id = %s "
                "AND reason = 'imported' AND state IN ('queued', 'claimed')", (_now(), revision_id)).rowcount
    # the own check in the copies of cloud crystals: a source_witness row of the member, sent alone (lit-30b)
    from . import witness
    for object_id, n in conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s ORDER BY 1, 2",
                                     (digest,)).fetchall():
        try:
            with conn.transaction():
                checked += witness.recheck(conn, store, object_id, n)
        except Exception:                        # noqa: BLE001 — the own check never undoes the new place
            continue
    return {"checked": checked, "closed": closed}


def new_version(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID, file: Path, *,
                agent: str) -> int | None:
    """Новая версия объекта из file (тот же путь, другие байты). Номер новой версии или None — такие байты уже есть."""
    digest, st, got = objects._read_once(Path(file))
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = objects._lock(conn)
        row = conn.execute("SELECT n FROM object_version WHERE object_id = %s AND digest = %s",
                           (object_id, digest)).fetchone()
        if row is not None:
            places.note(conn, object_id, row[0], Path(file), added_by=agent, at=at, st=st)
            return None
        # these bytes are another known personal file moved or renamed onto this path, not an edit of this one: the
        # place goes to that file, this object's place is marked gone (note) and _not_found looks for it
        other = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s AND object_id <> %s AND NOT "
                             "EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = object_version.object_id) "
                             f"ORDER BY {objects.personal_first(conn)}, n DESC LIMIT 1",
                             (digest, object_id)).fetchone()
        if other is not None:
            places.note(conn, other[0], other[1], Path(file), added_by=agent, at=at, st=st)
            return None
        old =conn.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (object_id,)).fetchone()[0]
        n = old + 1
        conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                     "VALUES (%s, 'file', %s, %s, %s, %s)", (object_id, n, digest, st.st_size, at))
        places.note(conn, object_id, n, Path(file), added_by=agent, at=at, st=st)
        name = conn.execute("SELECT original_name FROM object WHERE id = %s", (object_id,)).fetchone()
        copies.follow(conn, store, object_id, n, Path(file), (name and name[0]) or Path(file).name, digest, by=agent)
        if got is not None and got is not objects._NOT_READ:
            objects._keep_text(conn, digest, got, at)
        questions(conn, object_id, old, n, got, agent=agent, at=at)
    return n


def questions(conn: psycopg.Connection, object_id: uuid.UUID, old: int, n: int, got, *, agent: str, at) -> None:
    """После новой версии n (в её транзакции): тот же текст, что у old (same_text.decide), — пунктов нет; иначе
    source_changed (review.on_new_version). got — текст новой версии (sources.Extracted); не прочитан или прочитана
    часть страниц — пункты, как раньше: равенства не видно."""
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


def look_again(conn: psycopg.Connection, store: ObjectStore, *, agent: str, only: uuid.UUID | None = None) -> int:
    """Live places whose file now holds other bytes: each becomes a new version (new_version). only — of one object:
    an attachment of a note is opened before anybody pressed «Проверить файлы» (read-18 files-1). How many."""
    changed = 0
    rows = conn.execute(
        "SELECT p.id, p.object_id, p.n, p.host, p.value, p.size, p.mtime_ns, v.digest FROM object_place p JOIN "
        "object_version v ON v.object_id = p.object_id AND v.n = p.n WHERE p.kind = 'path' AND p.gone_at IS NULL "
        # every live place, not only one of the last version: a file put back to earlier bytes holds the place of
        # that version, and its next edit is a new version too (documents-pages-6)
        # an object of a cloud crystal never gets a version here: the server refuses it (object_conflict); the
        # changed file becomes an object of its own when it is cited or added (read-4 moved-select-3)
        "AND NOT EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = p.object_id) "
        "AND (%s::uuid IS NULL OR p.object_id = %s)", (only, only)).fetchall()
    for row in rows:
        place = places.Place(*row)
        if places.reach(place) is not None:
            continue
        path = places.path_of(place.host, place.value)
        if path is None or not Path(path).is_file():
            continue
        try:
            if new_version(conn, store, place.object_id, Path(path), agent=agent) is not None:
                changed += 1
        except (OSError, objects.ObjectError):
            continue
    return changed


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
        else:
            not_found += 1
    return {"not_found": not_found, "changed": changed, **({"cut": True} if cut and not_found else {})}
