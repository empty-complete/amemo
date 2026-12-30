"""Картинки по адресу в тексте записи: служба берёт картинку с сайта один раз и хранит, страница берёт её отсюда.

Сайт узнаёт адрес этой машины один раз, а не при каждом чтении, без cookie, Referer и имени человека. Опасен не сайт,
а тот, кто написал адрес: программа, прочитавшая чужую страницу, может дописать к нему слова записи («?q=…»), и сама
картинка их унесёт. Поэтому без нажатия берётся только адрес, который человек набрал своей рукой (by_hand); остальные,
и пришедшие со вставленным куском текста, ждут «Показать». Картинка уже здесь — рисуется всем и всегда: разрешением
служит сама копия.

  configure(state) — папка состояния службы. Картинки лежат в pictures/<sha256 адреса>, всего не больше
    limits.PICTURES_KEPT; первыми уходят те, что дольше всех не читали. Это не документы: ни бэкап, ни обмен их не
    берёт.
  kept(url) — отметка копии: когда её взяли; None — картинки здесь нет. file_of(name) — копия по имени из адреса
    службы, и её тип.
  load(urls, again=…) — взять картинки, которых здесь нет; ответ — адреса тех, что теперь есть. again — копия этих
    не открылась: взять заново, прежняя стоит, пока новая не пришла.
  by_hand(conn, atom, urls, agent=…) — какие адреса стоят в версиях записи и какие из них набрал человек этой базы.
  own(conn, ref) — адрес содержимого картинки из своих документов (obj:<id>), текущая версия.

Адреса сравниваются целиком, в том виде, в каком их даёт страница: addresses(text) повторяет правила markdown-it."""
from __future__ import annotations

import concurrent.futures
import hashlib
import html
import http.client
import logging
import os
import re
import tempfile
import threading
import time
from collections.abc import Iterable
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit

import psycopg

from . import __version__, limits, objects, remote, verbatim, view_cache
from .catalyst import credits

log = logging.getLogger(__name__)

HEADERS = {"Accept": "image/png,image/jpeg,image/gif,image/webp", "User-Agent": f"amemo/{__version__}"}
MOVED = (301, 302, 303, 307, 308)
NAME = re.compile(r"[0-9a-f]{64}")

_ROOT: list[Path] = []
_LOCKS = [threading.Lock() for _ in range(256)]     # два окна с одной картинкой спрашивают сайт один раз


class PictureError(ValueError):
    """Картинка не открылась: адрес не тот, сайт не отвечает, отвечает не картинкой или она больше предела. silent —
    сайт не ответил совсем: других его картинок в этом же запросе не ждут."""

    def __init__(self, message: str, *, silent: bool = False):
        super().__init__(message)
        self.silent = silent


def configure(state: Path | None) -> None:
    _ROOT[:] = [Path(state) / "pictures"] if state is not None else []


def name_of(url: str) -> str:
    """Имя картинки: sha256 её адреса. Часть после «#» на сайт не уходит и картинку не меняет."""
    return hashlib.sha256(url.partition("#")[0].encode("utf-8", "surrogatepass")).hexdigest()


def media_type(head: bytes) -> str | None:
    """Тип по первым байтам: имя файла и слова сайта о типе ничего не значат. svg картинкой не считается: в нём бывают
    скрипты."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


def file_of(name: str) -> tuple[Path, str] | None:
    if not _ROOT or not NAME.fullmatch(name):
        return None
    path = _ROOT[0] / name
    try:
        with path.open("rb") as f:
            media = media_type(f.read(16))
    except OSError:
        return None
    return (path, media) if media else None


def kept(url: str) -> str | None:
    """Отметка копии (взятая заново получает другую) или None; спрошенная уйдёт последней. Время изменения файла —
    когда картинку взяли, время доступа — когда её спросили."""
    found = file_of(name_of(url))
    if found is None:
        return None
    try:
        taken = found[0].stat().st_mtime_ns
        os.utime(found[0], ns=(time.time_ns(), taken))
    except OSError:                                 # ушла только что
        return None
    return f"{taken:x}"


def _target(url: str):
    try:
        parts = urlsplit(url)
        port = parts.port
        host = (parts.hostname or "").encode("idna").decode("ascii")
    except (ValueError, UnicodeError):
        raise PictureError(f"the address {url!r} is broken") from None
    if parts.scheme != "https" or port not in (None, 443) or not host \
            or parts.username is not None or parts.password is not None:
        raise PictureError(f"the address {url!r}: only https://host/path is asked")
    return parts, host


def reachable(url: str) -> bool:
    """Такой адрес служба вообще спрашивает: http, другой порт и имя с паролем не открыть и по нажатию."""
    try:
        return bool(_target(url))
    except PictureError:
        return False


def fetch(url: str, *, context=None) -> bytes:
    """Байты картинки с сайта: только https и порт 443, только общий адрес (remote.checked), и каждая переадресация
    проверяется так же; не больше limits.PICTURE_MAX байт и limits.PICTURE_DEADLINE секунд на всё."""
    end = time.monotonic() + limits.PICTURE_DEADLINE
    for _ in range(limits.PICTURE_REDIRECTS + 1):
        parts, host = _target(url)
        try:
            with remote.checked(url, host, 443, end, context=context) as (connection, expired):
                connection.request("GET", remote.request_path(parts), headers=HEADERS)
                response = connection.getresponse()
                if response.status in MOVED and response.headers.get("Location"):
                    # http.client читает заголовок как latin-1, а сайты пишут в нём и буквы UTF-8
                    place = response.headers["Location"].encode("latin-1", "replace").decode("utf-8", "replace")
                    url = urljoin(url, place)
                    continue
                if response.status != 200:
                    raise PictureError(f"{host} answered {response.status}")
                data = remote.read_bounded(response, limits.PICTURE_MAX, deadline=end)
                if expired:                         # срок закрыл соединение посреди тела: оно оборвано
                    raise PictureError(f"{host} answers too slowly", silent=True)
        except remote.RemoteError as e:
            raise PictureError(str(e), silent=e.code == "unreachable") from None
        except remote.Unbounded as e:
            raise PictureError(str(e), silent=e.what == "too_slow" or bool(expired)) from None
        except (OSError, http.client.HTTPException) as e:
            raise PictureError(f"no connection to {host}: {type(e).__name__}", silent=True) from None
        except PictureError:
            raise
        except ValueError:                              # адрес переадресации, которого не разобрать
            raise PictureError(f"the address {url!r} leads nowhere") from None
        if media_type(data[:16]) is None:
            raise PictureError(f"{host} answered with something that is not a picture")
        return data
    raise PictureError(f"more than {limits.PICTURE_REDIRECTS} redirects")


def _save(url: str, data: bytes) -> None:
    base = _ROOT[0]
    base.mkdir(parents=True, exist_ok=True)
    fd, part = tempfile.mkstemp(dir=base, prefix=".part-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(part, base / name_of(url))
    except BaseException:
        Path(part).unlink(missing_ok=True)
        raise
    trim(keep=(name_of(url),))


def trim(*, keep=()) -> None:
    """Отпустить картинки, которые дольше всех не читали, пока остальные не уместятся в limits.PICTURES_KEPT."""
    rows = []
    for path in _ROOT[0].iterdir():
        try:
            found = path.stat()
        except OSError:
            continue
        rows.append((found.st_atime, path.name, found.st_size))
    for name in view_cache.victims([(name, size) for _, name, size in sorted(rows)], limits.PICTURES_KEPT, keep):
        try:
            (_ROOT[0] / name).unlink(missing_ok=True)
        except OSError:
            pass


def load(urls, *, again=(), context=None) -> set[str]:
    """Взять с сайтов картинки, которых здесь нет, и again, несколько разом; ответ — адреса тех, что взяты или уже
    были здесь."""
    if not _ROOT:
        return set()
    silent: set[str] = set()                        # сайты, которые не ответили: по одному ожиданию на сайт

    def one(url: str) -> bool:
        with _LOCKS[int(name_of(url)[:2], 16)]:
            if url not in again and kept(url):
                return True
            try:
                site = _target(url)[1]
                if site in silent:
                    return False
                _save(url, fetch(url, context=context))
                return True
            except PictureError as e:
                if e.silent:
                    silent.add(site)
                log.info("a picture did not open: %s", e)
            except OSError as e:
                log.warning("a picture is not kept: %s", e)
            return False

    urls = list(dict.fromkeys(urls))
    with concurrent.futures.ThreadPoolExecutor(limits.PICTURES_THREADS) as pool:
        return {url for url, here in zip(urls, pool.map(one, urls)) if here}


# --- чей адрес ---

_ADDRESS = re.compile(r"(<?)https://", re.I)
_UNESCAPE = re.compile(r"\\([!\"#$%&'()*+,\-./:;<=>?@\[\\\]^_`{|}~])|&(?:[a-z][a-z0-9]{1,31}|#[a-z0-9]{1,31});", re.I)
_PLACE = re.compile(r"(https://)([^/?#:]*)(.*)", re.I | re.S)
_DOTS = re.compile("[.\u3002\uff0e\uff61]")


def _destination(text: str, start: int, angle: bool) -> tuple[str | None, int]:
    """Адрес с места start, как его читает Markdown (parseLinkDestination), и место, где он кончился: в <…> — до «>»,
    иначе — до пробела или лишней «)»."""
    at, depth = start, 0
    while at < len(text):
        sign = text[at]
        if sign == "\n" or not angle and (sign <= " " or sign == "\x7f"):
            break
        if angle and sign in "<>":
            return (text[start:at] if sign == ">" else None), at
        if sign == "\\" and at + 1 < len(text) and text[at + 1] not in " \n":
            at += 1
        elif not angle and sign == "(":
            depth += 1
        elif not angle and sign == ")":
            if depth == 0:
                break
            depth -= 1
        at += 1
    return (None if angle or depth else text[start:at]), at


def _normal(address: str) -> str:
    """normalizeLink страницы: имя сайта в punycode, остальное закодировано, «%XX» остаётся как написано."""
    head, host, rest = _PLACE.fullmatch(address).groups()
    host = ".".join(x if x.isascii() else "xn--" + x.encode("punycode").decode("ascii") for x in _DOTS.split(host))
    whole = re.sub(r"%(?![0-9a-fA-F]{2})", "%25", head + host + rest)
    return quote(whole, safe=";/?:@&=+$,-_.!~*'()#%", errors="replace")


def addresses(text: str) -> set[str]:
    """Адреса https текста в том виде, в каком их знает страница."""
    found, at = set(), 0
    while place := _ADDRESS.search(text, at):
        raw = None
        if place[1]:
            raw, at = _destination(text, place.end(1), True)
        if raw is None:                             # без закрывающей «>» скобка — просто знак
            raw, at = _destination(text, place.end(1), False)
        if raw is not None:
            found.add(_normal(_UNESCAPE.sub(lambda m: m[1] or html.unescape(m[0]), raw)))
    return found


def _strings(value) -> list[str]:
    """Тексты поля: строка или слова на каждом языке."""
    return [x for x in (value.values() if isinstance(value, dict) else [value]) if isinstance(x, str)]


def _found(texts: Iterable[str]) -> set[str]:
    return {url for text in texts for url in addresses(text)}


def _typed(text: str, pasted: Iterable) -> str:
    """Текст без вставленных кусков [[от, до], …]."""
    left, at = [], 0
    for start, end in sorted(pasted):
        left.append(text[at:start])
        at = max(at, end)
    return " ".join([*left, text[at:]])


def by_hand(conn: psycopg.Connection, atom, urls, *, agent: str) -> dict[str, bool]:
    """{адрес: набран рукой человека agent} для адресов, которые стоят хоть в одной версии записи. Решает первая
    версия, где адрес есть. Своя рука — пакет, который человек набрал в редакторе (written_here author), и его же
    текст с другого компьютера со своей подписью автора; «Принять» под текстом программы, объединение, импорт — нет.
    Нет и у адреса, который хотя бы частью стоит только во вставленном куске (written_here.pasted): его писал кто-то
    другой. Нет и тогда, когда версии, из которой эта сделана, здесь нет: обмен приносит не все, и адрес мог прийти
    оттуда — подпись автора стоит под всей правкой, а не под каждым её словом."""
    left, first = set(urls), {}
    if not left:
        return {}
    rows = conn.execute(
        "SELECT r.id, jsonb_build_object('body', r.payload->'body', 'description', r.payload->'description'), "
        "EXISTS (SELECT 1 FROM written_here w WHERE w.changeset = r.changeset_id AND w.how = 'author'), "
        "EXISTS (SELECT 1 FROM revision_signature s JOIN person p ON p.uid = s.person WHERE s.revision = r.id "
        "AND s.role = 'author' AND s.fits AND p.agent = %s), "
        "coalesce(r.origin_n, r.n), coalesce(r.origin, r.id), r.parents, "
        "(SELECT w.pasted FROM written_here w WHERE w.changeset = r.changeset_id) "
        "FROM atom_revision r WHERE r.atom_id = %s ORDER BY r.n", (agent, atom)).fetchall()
    exact = verbatim.load(conn, "atom", [row[0] for row in rows])
    numbers, wires = {row[4] for row in rows}, {row[5] for row in rows}     # как их знает сервер (0059)
    for revision, payload, typed, signed, n, _, parents, pasted in rows:
        if not left:
            break
        shown = verbatim.apply(payload, exact.get(revision))
        body, about = _strings(shown["body"]), _strings(shown["description"])
        here = left & _found([*body, *about])
        own = _found([*(_typed(text, pasted) for text in body), *about]) if pasted else here
        known = wires.issuperset(parents) if parents else n == 1 or n - 1 in numbers
        for url in here:
            mine = known and url in own
            first[url] = (revision, mine and typed, mine and signed)
        left -= here
    writers = credits.revisions(conn, {revision for revision, typed, _ in first.values() if typed})
    return {url: signed or typed and (writers.get(str(revision)) or {}).get("writer") == agent
            for url, (revision, typed, signed) in first.items()}


def own(conn: psycopg.Connection, ref: str) -> str | None:
    """obj:<id> → адрес содержимого текущей версии картинки; нет такого документа здесь или это не картинка — None."""
    from . import api, visibility

    try:
        oid = objects.object_uuid(ref)
    except ValueError:
        return None
    row = conn.execute(
        "SELECT o.media_type, max(v.n) FROM object o JOIN object_version v ON v.object_id = o.id "
        f"WHERE o.id = %s AND v.digest IS NOT NULL AND {visibility.object_sql('v.object_id', 'v.n')} "
        "GROUP BY o.media_type", (oid,)).fetchone()
    media = (row[0] or "").partition(";")[0].strip().lower() if row else ""
    if not media.startswith("image/") or media not in api.INLINE_TYPES:
        return None
    return f"/api/v1/objects/{oid}/versions/{row[1]}/content?now=1"
