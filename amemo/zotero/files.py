"""Файлы Zotero (литература, lit-35; спецификация 9.4).

Место Zotero — пара «библиотека и ключ вложения» (object_place вида zotero, value «user/K2L3M4N5»). Путь к файлу
называет Zotero при каждом использовании (/items/<ключ>/file/view/url): Zotero с версии 8 переименовывает файлы
вслед за данными элемента, поэтому путь не личность. Последний виденный путь (zotero_item.path_seen) — только
подсказка, когда Zotero закрыт; по ней же amemo ищет отпечаток в собственной папке хранения этого вложения
(storage/<ключ>/). По всему хранилищу Zotero amemo не ходит.

  resolve(url, forbidden=…) — адрес файла от Zotero → путь этого процесса; адресу не верят на слово (FileRefused).
  hint(conn, library, key) — последний виденный путь вложения или None.
  reach(conn, digest, among=…, ask=…) — файл с байтами этого отпечатка по живому месту Zotero или None; ask=False —
    только по подсказке, без запроса (для обходов всех версий: had_copies, file_state).
  held(conn, object_id, n) — место Zotero версии (library, key) или None.
  «Прочитать файлы» — работа zotero_files (doc_jobs): по вложению за шаг; файл читается для отпечатков (SHA-256 и md5),
    его текст amemo не хранит (6.8); карточка элемента получает источник — этот файл.
  unread(conn, card) — вложения карточки, файл которых amemo ещё не читал: состояние «В Zotero» (раздел 3, № 7).
  read_card(conn, store, card, …) — те же шаги сразу, для одной карточки: её файл впервые открывают или цитируют (9.3).

Zotero зовут только с включённым переключателем раздела Zotero и только внутри действия человека или его программы."""
from __future__ import annotations

import hashlib
import os
import re
import urllib.parse
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from .. import cards, doc_jobs, places
from ..agents import hostpath
from . import client
from .client import ZOTERO_URL, ZoteroError

LINK_FILES = ("imported_file", "imported_url", "linked_file")     # вложения с файлом; linked_url — адрес, не файл
_WINDOWS_DRIVE = re.compile(r"/[A-Za-z]:[/\\]")


class FileRefused(ValueError):
    """Адрес файла от Zotero не принят. code: path_remote — сетевой путь или чужая машина (открывается только после
    «Указать»); path_invalid — не file:/// или не раскодировать; коды places.PathRefused — проверка добавленного.
    read_card называет им и вложение без файла (path_not_found), и отказ проверки (check_rejected)."""

    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


def _now() -> datetime:
    return datetime.now(timezone.utc)


def api_library(library: str) -> str:
    """Ключ библиотеки amemo → её часть адреса местного API: user — users/0, group:<id> — groups/<id>."""
    return "users/0" if library == "user" else f"groups/{library.split(':', 1)[1]}"


def resolve(url: str, *, forbidden: tuple = (), local=hostpath.local, online: bool = False) -> Path:
    """Адрес из /file/view/url → путь, который открывает этот процесс. Принимается только file:/// без имени машины
    или с localhost, без запроса и якоря. Адрес сначала раскодируется (пробелы и кириллица записаны через %), потом
    его переводит hostpath.local (C:/… → /mnt/c/… в WSL; сама она file:/// и %20 не понимает). Готовый путь проходит
    ту же проверку, что добавленный человеком (places.allowed): документный тип по первым байтам, не папки amemo, без
    частей на точку. Сетевой путь (//сервер/…) amemo сам не открывает. online — принять и файл, который облачный диск
    держит только в сети (нажатие человека; чтение его скачает)."""
    if not isinstance(url, str) or "\0" in url:
        raise FileRefused("no address", "path_invalid")
    parts = urllib.parse.urlsplit(url.strip())
    if parts.scheme.lower() != "file":
        raise FileRefused("not a file:/// address", "path_invalid")
    if parts.netloc.lower() not in ("", "localhost"):
        raise FileRefused("a file of another machine", "path_remote")
    if parts.query or parts.fragment:
        raise FileRefused("an address with a query or an anchor", "path_invalid")
    try:
        path = urllib.parse.unquote(parts.path, errors="strict")
    except UnicodeDecodeError:
        raise FileRefused("the address does not decode", "path_invalid") from None
    if "\0" in path or not path.startswith("/"):
        raise FileRefused("not a full path", "path_invalid")
    if path.startswith("//") or path.startswith("/\\"):
        raise FileRefused("a network path", "path_remote")
    if _WINDOWS_DRIVE.match(path):
        path = path[1:]                                     # file:///C:/Users/… → C:/Users/…
    here = local(path)
    if here is None:
        raise FileRefused("this computer does not reach the path", "path_invalid")
    if here.startswith("\\\\") and not here.lower().startswith("\\\\wsl.localhost\\"):
        raise FileRefused("a network path", "path_remote")
    try:
        return places.allowed(here, forbidden=forbidden, online=online)
    except places.PathRefused as e:
        raise FileRefused(str(e), e.code) from None


def hint(conn: psycopg.Connection, library: str, key: str) -> str | None:
    """Последний путь, который Zotero назвал для вложения key: подсказка, когда Zotero закрыт."""
    row = conn.execute("SELECT path_seen FROM zotero_item WHERE library = %s AND attachment_key = %s "
                       "AND path_seen IS NOT NULL ORDER BY seen_at DESC LIMIT 1", (library, key)).fetchone()
    return row[0] if row else None


def held(conn: psycopg.Connection, object_id: uuid.UUID, n: int) -> tuple[str, str] | None:
    """Живое место Zotero версии: (библиотека, ключ вложения) или None (база до 0070 — None)."""
    if conn.execute("SELECT to_regclass('object_place')").fetchone()[0] is None:
        return None
    row = conn.execute("SELECT p.value FROM object_place p JOIN object_version v ON v.object_id = p.object_id "
                       "AND v.n = p.n WHERE p.kind = 'zotero' AND p.gone_at IS NULL AND v.digest = (SELECT digest "
                       "FROM object_version WHERE object_id = %s AND n = %s) ORDER BY p.seen_at DESC NULLS LAST "
                       "LIMIT 1", (object_id, n)).fetchone()
    if row is None:
        return None
    library, _, key = row[0].rpartition("/")
    return library, key


def where(conn: psycopg.Connection, object_id: uuid.UUID, n: int) -> dict | None:
    """Для блока «Файл» (только местный API, не провод): {library, item, attachment, trash} — ссылки
    zotero://select/library/items/<item> и zotero://open-pdf/library/items/<attachment>; None — места Zotero нет."""
    place = held(conn, object_id, n)
    if place is None:
        return None
    library, key = place
    row = conn.execute("SELECT item_key, trashed_at IS NOT NULL FROM zotero_item WHERE library = %s AND "
                       "attachment_key = %s AND gone_at IS NULL ORDER BY seen_at DESC LIMIT 1",
                       (library, key)).fetchone()
    if row is None:
        return None
    return {"library": library, "item": row[0], "attachment": key, "trash": row[1]}


def items(conn: psycopg.Connection, card_ids: list, object_ids: list) -> tuple[dict, dict]:
    """Элементы Zotero строк «Документов» и карточки: ({карточка: место}, {файл: место}), место — {library, item,
    trash} для «В Zotero» (zotero://select) и строки «В корзине Zotero.». Карточка — прочитанная из Zotero или
    отправленная туда; файл — по своему вложению. Ушедший из Zotero элемент не назван; база до 0073 — пусто."""
    if not (card_ids or object_ids) or conn.execute("SELECT to_regclass('zotero_item')").fetchone()[0] is None:
        return {}, {}
    by_card: dict = {}
    by_object: dict = {}
    joined = dict(conn.execute("SELECT src_atom, dst_atom FROM link WHERE rel = 'merged_into' AND retired_at IS NULL "
                               "AND dst_atom = ANY(%s)", (list(card_ids),)).fetchall())
    of_cards = [*card_ids, *joined]
    by_joined: dict = {}
    for atom_id, object_id, library, item, trash in conn.execute(
            "SELECT atom_id, object_id, library, item_key, trashed_at IS NOT NULL FROM zotero_item "
            "WHERE gone_at IS NULL AND (atom_id = ANY(%s) OR object_id = ANY(%s)) ORDER BY seen_at",
            (of_cards, list(object_ids))):
        place = {"library": library, "item": item, "trash": trash}
        if atom_id is not None:
            # the card's own item stands before the item of a card joined into it
            if atom_id not in joined:
                by_card[atom_id] = place
            else:
                by_joined[joined[atom_id]] = place
        if object_id is not None:
            by_object[object_id] = place
    for atom_id, library, item in conn.execute(
            "SELECT atom_id, library, item_key FROM zotero_sent WHERE sent_at IS NOT NULL AND atom_id = ANY(%s)",
            (of_cards,)):
        sent = {"library": library, "item": item, "trash": False}
        if atom_id in joined:
            by_joined.setdefault(joined[atom_id], sent)
        else:
            by_card.setdefault(atom_id, sent)
    for card, place in by_joined.items():
        by_card.setdefault(card, place)
    return by_card, by_object


def held_digest(conn: psycopg.Connection, digest: str) -> bool:
    """У какой-нибудь версии этого отпечатка есть живое место Zotero: страницы его в object_text не пишутся (6.8)."""
    if conn.execute("SELECT to_regclass('object_place')").fetchone()[0] is None:
        return False
    return conn.execute("SELECT 1 FROM object_place p JOIN object_version v ON v.object_id = p.object_id "
                        "AND v.n = p.n WHERE v.digest = %s AND p.kind = 'zotero' AND p.gone_at IS NULL LIMIT 1",
                        (digest,)).fetchone() is not None


def _enabled(conn, library: str) -> bool:
    row = conn.execute("SELECT enabled FROM zotero_link WHERE library = 'user'").fetchone()
    if row is None or not row[0]:
        return False
    if library == "user":
        return True
    group = conn.execute("SELECT enabled FROM zotero_link WHERE library = %s", (library,)).fetchone()
    return bool(group and group[0])


def _digests(file: Path) -> tuple[str, str, os.stat_result]:
    """(sha256:…, md5, stat) одним чтением файла."""
    sha, md5 = hashlib.sha256(), hashlib.md5()      # noqa: S324 — md5 только для сравнения с md5 Zotero
    with open(file, "rb") as f:
        st = os.fstat(f.fileno())
        for chunk in iter(lambda: f.read(1 << 20), b""):
            sha.update(chunk)
            md5.update(chunk)
    return "sha256:" + sha.hexdigest(), md5.hexdigest(), st


def _same(file: Path, digest: str, size: int | None, mtime_ns: int | None) -> bool:
    """Те же байты: размер и время те же, что при прошлой встрече, — без чтения; иначе отпечаток заново."""
    try:
        st = file.stat()
    except OSError:
        return False
    if size is not None and st.st_size != size:
        return False                                        # другой размер — другие байты: читать незачем
    if size is not None and mtime_ns is not None and st.st_mtime_ns == mtime_ns:
        return True
    try:
        return _digests(file)[0] == digest
    except OSError:
        return False


def _in_storage(folder: Path, digest: str, *, forbidden: tuple, size: int | None = None,
                online: bool = False) -> Path | None:
    """Отпечаток в собственной папке хранения вложения (storage/<ключ>/): Zotero переименовал файл, пока был закрыт."""
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return None
    for name in names:
        if name.startswith("."):
            continue
        file = folder / name
        try:
            places.allowed(str(file), forbidden=forbidden, online=online)
        except places.PathRefused:
            continue
        if _same(file, digest, size, None):
            return file
    return None


def _seen(conn, place_id, library: str, key: str, file: Path) -> None:
    """Запомнить путь как подсказку и размер и время файла у места (следующая встреча — без чтения). In a read-only
    transaction (the dump of a full snapshot) nothing is written: the path is only a hint."""
    if conn.execute("SELECT current_setting('transaction_read_only')").fetchone()[0] == "on":
        return
    try:
        st = file.stat()
    except OSError:
        return
    at = _now()
    conn.execute("UPDATE object_place SET size = %s, mtime_ns = %s, seen_at = %s WHERE id = %s",
                 (st.st_size, st.st_mtime_ns if st.st_mtime_ns > 0 else None, at, place_id))
    conn.execute("UPDATE zotero_item SET path_seen = %s WHERE library = %s AND attachment_key = %s",
                 (str(file), library, key))


def _away(away: list | None, file: Path, size: int | None) -> bool:
    """Файл только в сети и по размеру может быть тем самым (другой размер — другой файл)."""
    try:
        same = size is None or file.stat().st_size == size
    except OSError:
        return False
    if same and away is not None:
        away.append(file)
    return same


def reach(conn: psycopg.Connection, digest: str, *, among: list | None = None, ask: bool = True,
          forbidden: tuple = (), base: str | None = None, online: bool = False,
          away: list | None = None) -> Path | None:
    """Файл с байтами digest по живым местам Zotero (among — только у этих объектов) или None.

    ask — спросить Zotero, где файл (только при включённом переключателе); Zotero закрыт или молчит — подсказка, потом
    папка хранения вложения. ask=False — только подсказка, без запроса. Чужая машина, не документ, папка amemo — файл
    не читается. Запрос Zotero — только здесь и в работе «Прочитать файлы». Файл, который облачный диск держит только в
    сети, читается только с online (нажатие человека); иначе он попадает в away — «Не скачан», а не «Не найден»."""
    if conn.execute("SELECT to_regclass('zotero_item')").fetchone()[0] is None:
        return None
    where, args = ("AND p.object_id = ANY(%s)", (digest, list(among))) if among is not None else ("", (digest,))
    rows = conn.execute("SELECT p.id, p.value, p.size, p.mtime_ns FROM object_place p JOIN object_version v ON "
                        "v.object_id = p.object_id AND v.n = p.n WHERE v.digest = %s AND p.kind = 'zotero' AND "
                        f"p.gone_at IS NULL {where} ORDER BY p.seen_at DESC NULLS LAST, p.id", args).fetchall()
    for place_id, value, size, mtime_ns in rows:
        library, _, key = value.rpartition("/")
        if ask and _enabled(conn, library):
            try:
                url = client.file_url(key, library=api_library(library), base=base or _base())
            except ZoteroError:
                url = None                                  # закрыт, молчит, отказал — подсказка
            except ValueError:
                continue
            if url is not None:
                try:
                    file = resolve(url, forbidden=forbidden, online=True)
                except FileRefused:
                    continue                                # адрес не принят: файл не читается, у строки «Не найден»
                if not online and places.online_only(file):
                    _away(away, file, size)
                    continue
                if _same(file, digest, size, mtime_ns):
                    _seen(conn, place_id, library, key, file)
                    return file
                continue
        seen = hint(conn, library, key)
        if seen is None:
            continue
        file = Path(seen)
        try:
            places.allowed(seen, forbidden=forbidden, online=True)
            if not online and places.online_only(file):
                if _away(away, file, size):
                    continue
            elif _same(file, digest, size, mtime_ns):
                return file
        except places.PathRefused:
            pass
        found = _in_storage(file.parent, digest, forbidden=forbidden, size=size, online=online) if ask else None
        if found is not None:
            _seen(conn, place_id, library, key, found)
            return found
    return None


BASE: str | None = None             # для тестов: адрес поддельного Zotero


def _base() -> str:
    return BASE or ZOTERO_URL


def unread(conn: psycopg.Connection, card: uuid.UUID) -> list[list[str]]:
    """Вложения карточки с файлом, которого amemo ещё не читал: [библиотека, ключ элемента, ключ вложения]. Вложение в
    корзине Zotero — тоже: файл ещё цел (9.4). Ушедшее из Zotero и linked_url (адрес, не файл) — нет."""
    if conn.execute("SELECT to_regclass('zotero_item')").fetchone()[0] is None:
        return []
    return [list(r) for r in conn.execute(
        "SELECT zi.library, zi.item_key, zi.attachment_key FROM zotero_item zi WHERE "
        + cards.or_joined("zi.atom_id", "%(card)s::uuid") + " AND zi.attachment_key <> '' "
        "AND zi.object_id IS NULL AND zi.gone_at IS NULL AND zi.link_mode = ANY(%(modes)s) "
        "ORDER BY zi.library, zi.item_key, zi.attachment_key", {"card": card, "modes": list(LINK_FILES)})]


# --- «Прочитать файлы» (работа zotero_files) ---

def pending(conn: psycopg.Connection) -> list[list[str]]:
    """Вложения с файлом, у которых версии ещё нет: [библиотека, ключ элемента, ключ вложения] по порядку."""
    return [list(r) for r in conn.execute(
        "SELECT z.library, z.item_key, z.attachment_key FROM zotero_item z JOIN zotero_link l ON l.library = z.library "
        "WHERE l.enabled AND z.attachment_key <> '' AND z.object_id IS NULL AND z.gone_at IS NULL AND "
        "z.trashed_at IS NULL AND z.link_mode = ANY(%s) ORDER BY z.library, z.item_key, z.attachment_key",
        (list(LINK_FILES),))]


def start(conn: psycopg.Connection, *, agent: str, base: str | None = None) -> dict:
    """«Прочитать файлы» нажато: работа zotero_files со списком вложений; Zotero выключен — ReadError zotero_off."""
    from .read import ReadError
    if not _enabled(conn, "user"):
        raise ReadError("zotero_off", "Zotero is off")
    items = pending(conn)
    return doc_jobs.start(conn, "zotero_files", params={"items": items, "agent": agent, "base": base or _base()},
                          total=len(items), by=agent)


def _step(conn, ctx, params: dict, cursor) -> tuple[object, bool | None]:
    """Одно вложение: адрес у Zotero, проверка адреса, отпечатки и версия без текста, место Zotero, источник карточки.
    Zotero закрыт — шаг не вышел (посчитан в failed), работа идёт дальше; человек нажмёт ещё раз."""
    from .. import objects
    items = params.get("items") or []
    i = cursor if isinstance(cursor, int) else 0
    if i >= len(items):
        return i, None
    library, item_key, key = items[i]
    try:
        file, version = _fetch(conn, ctx.store, library, key, agent=params["agent"],
                               base=params.get("base") or _base(), forbidden=getattr(ctx, "forbidden", ()))
    except (ZoteroError, FileRefused, objects.ObjectError, OSError, ValueError):
        return i + 1, False
    return i + 1, _hold(conn, ctx.store, library, item_key, key, file, version, agent=params["agent"])


def _fetch(conn, store, library: str, key: str, *, agent: str, base: str, forbidden: tuple,
           online: bool = False) -> tuple[Path, object]:
    """(файл, версия) вложения: адрес у Zotero, проверка адреса, отпечатки и версия без текста, место Zotero."""
    from .. import objects
    url = client.file_url(key, library=api_library(library), base=base)
    if url is None:
        raise FileRefused("Zotero has no file of this attachment", "path_not_found")
    file = resolve(url, forbidden=forbidden, online=online)
    return file, objects.add_zotero_file(conn, store, file, agent=agent, library=library, key=key)


def _hold(conn, store, library: str, item_key: str, key: str, file: Path, version, *, agent: str) -> bool:
    """Источник карточки — этот файл, и вложение прочитано."""
    # the attachment counts as read only when its card holds the file: a refused source is tried again (same-work-1)
    if not _cite(conn, store, library, item_key, version, agent=agent):
        return False
    conn.execute("UPDATE zotero_item SET object_id = %s, n = %s, path_seen = %s WHERE library = %s AND item_key = %s "
                 "AND attachment_key = %s", (version.object_id, version.n, str(file), library, item_key, key))
    return True


def read_card(conn: psycopg.Connection, store, card: uuid.UUID, *, agent: str, base: str | None = None,
              forbidden: tuple = (), only: str | None = None):
    """Файл карточки впервые открывают или цитируют (9.3): вложения unread(card) (only — одно из них, по ключу)
    читаются сразу, тем же шагом, что у «Прочитать файлы». Ответ — первая прочитанная версия или None, когда читать
    нечего. Не прочиталось ни одно — первый отказ: ReadError zotero_off, ZoteroError или FileRefused."""
    from .. import objects
    from .read import ReadError
    first, refused = None, None
    for library, item_key, key in unread(conn, card):
        if only is not None and key != only:
            continue
        try:
            if not _enabled(conn, library):
                raise ReadError("zotero_off", "Zotero is off")
            # a press of the person: a cloud drive may download the file
            file, version = _fetch(conn, store, library, key, agent=agent, base=base or _base(), forbidden=forbidden,
                                   online=True)
            if not _hold(conn, store, library, item_key, key, file, version, agent=agent):
                raise FileRefused("the check refused this file as a source of the card", "check_rejected")
        except (objects.ObjectError, OSError) as e:
            refused = refused or FileRefused(str(e), getattr(e, "code", None) or "not_readable")
        except (ReadError, ZoteroError, FileRefused) as e:
            refused = refused or e
        else:
            first = first or version
    if first is None and refused is not None:
        raise refused
    return first


def take(conn: psycopg.Connection, store, library: str, item_key: str, key: str, *, agent: str,
         forbidden: tuple = ()) -> tuple[uuid.UUID, int] | None:
    """Одно вложение, которого amemo ещё не читал, по нажатию человека («Хранить копию» у файла из корзины Zotero):
    (объект, версия) или None — проверка не приняла его источником карточки. Zotero закрыт — ZoteroError."""
    file, version = _fetch(conn, store, library, key, agent=agent, base=_base(), forbidden=forbidden, online=True)
    if not _hold(conn, store, library, item_key, key, file, version, agent=agent):
        return None
    return version.object_id, version.n


def _cite(conn, store, library: str, item_key: str, version, *, agent: str) -> bool:
    """Источник карточки элемента — прочитанный файл (новая ревизия), если его там ещё нет. Карточка, объединённая с
    другой, ведёт к остающейся. False — источник не записан (ревизию отклонили)."""
    from .. import check, records
    atom = conn.execute("SELECT atom_id FROM zotero_item WHERE library = %s AND item_key = %s AND atom_id IS NOT NULL "
                        "LIMIT 1", (library, item_key)).fetchone()
    if atom is None:
        return True
    card = records.follow(conn, atom[0])
    row = conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()
    if row is None:
        return True
    n, payload = row
    ref = f"obj:{version.object_id}"
    if any(s.get("object") == ref for s in payload.get("sources") or []):
        return True
    body = {k: v for k, v in payload.items() if k != "bib_by"}       # происхождение полей ставит сама запись
    body["sources"] = [*(payload.get("sources") or []),
                       {"object": ref, "object_version": version.n, "digest": version.digest}]
    return check.submit(conn, store, store.docs, [check.Proposal("atom", body, record_id=card, base_revision=n)],
                        agent=agent, card_origin="zotero", reason="Zotero").state == "approved"


doc_jobs.register("zotero_files", _step)
