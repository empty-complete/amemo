"""Подпись текста, который уходит в облако (net-11, «Личность» 6 и 8; общая страница, раздел 2).

Каждый новый текст, который своя служба отправляет серверу с отметкой `signatures`, несёт утверждение `text`,
подписанное ключом этого компьютера: {as, uid, id, key, record, base, text}. `text` — ключ версии тела на проводе
(`text_key`), `record` — id записи на сервере, `base` — ревизия сервера, от которой сделана правка, или null. Роль
(`as`) ставит служба по тому, как текст появился здесь (`role`); заявленной роли в запросе нет.

Сервер сверяет подпись и `text` над своей сохранённой ревизией и пишет её в `revision_signature` в той же транзакции
(`keep`). Ответ `kept` или `refused`; текст принят всегда. Копия получает подписи в документе ревизии и хранит их так
же. Проверка и пометки у имени — вторая половина net-11 (`check`).

Не подписывается: сервер без `signatures` или с другими `key_sets`, ключи не работают, своего id нет, ключ компьютера
не предъявлен; новая запись без id сервера; итог, составленный сервером.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable, Mapping

from . import authorship, keys

FEATURE = "signatures"
ROLES = ("author", "agent", "together", "sender")
KEPT, REFUSED = "kept", "refused"
MAX_SIGNED = 4096                                       # revision_signature.signed
MAX_SIG = 16384                                         # revision_signature.sig

_log = logging.getLogger("amemo.keys")


def _iso(at: datetime | None = None) -> str:
    return (at or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="seconds") \
        .replace("+00:00", "Z")


# --- ключ версии: одна функция для дома, сервера и копии ---

def _needed_files(body: Mapping[str, Any]) -> set[tuple[str, int]]:
    out: set[tuple[str, int]] = set()
    for part in ("sources", "attachments"):
        for item in body.get(part) or []:
            if isinstance(item, dict) and isinstance(item.get("object"), str) \
                    and type(item.get("object_version")) is int and not item.get("digest"):
                out.add((item["object"], item["object_version"]))
    return out


def _local_object(conn, ids, wire: str) -> str:
    """Свой id файла под id сервера: обратное к Ids.object_wire (тот же sync_object). Без ids — сервер или копия,
    там id файла и есть свой."""
    if ids is None:
        return wire
    try:
        wanted = uuid.UUID(wire)
    except ValueError:
        return wire
    row = conn.execute("SELECT object_id FROM sync_object WHERE remote = %s AND coalesce(wire, object_id) = %s "
                       "ORDER BY object_id LIMIT 1", (ids.remote_id, wanted)).fetchone()
    if row is None:
        return wire
    if ids.object_wire(row[0]) != wanted:              # тот же путь, что у тела на проводе
        return wire
    return str(row[0])


def text_key(conn, crystal, wire_body: Mapping[str, Any], ids=None) -> str:
    """Ключ версии `vk1` тела на проводе: content.version_key с ids={} (в теле уже id сервера) и files с ключами
    (obj:<id файла на сервере>, версия) → digest своей строки object_version. Сервер и копия зовут её же над своими
    строками (ids=None). Второго способа посчитать `text` нет."""
    from .versions import content

    files: dict[tuple[str, int], str] = {}
    for ref, n in sorted(_needed_files(wire_body)):
        wire = ref.split(":", 1)[-1]
        local = _local_object(conn, ids, wire)
        try:
            row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                               (uuid.UUID(local), n)).fetchone()
        except ValueError:
            row = None
        if row and row[0]:
            files[(ref, n)] = row[0]
    return content.version_key(wire_body, ids={}, files=files)


# --- роль: таблица «Чья подпись у текста» ---

def role(conn, revision) -> str | None:
    """Роль ревизии, когда она уходит (строки 1–6 и 11). None — без подписи (строка 12, 13 и общий текст).

    1. `written_here (changeset, 'author')` — пакет человека из редактора: author.
    2. credit.writer — model:…, пакет не перенос (IMPORT_REPORT), нет restored_from: agent.
    6. ревизия переименования тегов: роль ревизии под ней.
    11. потерянная сервером: роль моей прежней подписи.
    Иначе — sender."""
    row = conn.execute("SELECT r.atom_id, r.n, r.changeset_id, c.check_report, r.payload FROM atom_revision r "
                       "JOIN changeset c ON c.id = r.changeset_id WHERE r.id = %s", (revision,)).fetchone()
    if row is None:
        return None
    atom_id, n, changeset, report, payload = row
    if isinstance(report, dict) and report.get("format") == authorship.TAG_REPORT \
            or report == authorship.TAG_REPORT:
        under = _under_rename(conn, atom_id, n)
        return role(conn, under) if under is not None and under != revision else "sender"
    before = conn.execute("SELECT role FROM revision_signature WHERE revision = %s AND role <> 'none' "
                          "ORDER BY first_seen LIMIT 1", (revision,)).fetchone()
    if before is not None:
        return before[0] if before[0] in ROLES else "sender"
    if conn.execute("SELECT 1 FROM written_here WHERE changeset = %s AND how = 'author'", (changeset,)).fetchone():
        return "author"
    credit = _credit(conn, revision)
    writer = credit.get("writer") or ""
    imported = isinstance(report, dict) and report.get("format") == authorship.IMPORT_REPORT \
        or report == authorship.IMPORT_REPORT
    if writer.startswith("model:") and not imported and not credit.get("restored_from"):
        return "agent"
    return "sender"


def _under_rename(conn, atom_id, n) -> uuid.UUID | None:
    sql = authorship.text_revision_sql("%(a)s::uuid", "%(n)s::int")
    row = conn.execute(f"SELECT {sql}", {"a": atom_id, "n": n}).fetchone()
    return row[0] if row else None


def _credit(conn, revision) -> dict:
    from .catalyst import credits

    try:
        return credits.revisions(conn, [revision]).get(revision) or {}
    except Exception:                                   # чтение подписи автора не должно остановить отправку
        _log.debug("credit of %s is not read", revision, exc_info=True)
        return {}


# --- подпись дома ---

def signer(conn, state) -> tuple[keys.Pair, str, str, uuid.UUID] | None:
    """(пара ключа компьютера, мой id, ключ компьютера, мой uid) или None: ключи не работают, файла нет, своего id
    нет, файл от другой базы."""
    from . import keyfile

    if state is None or not keyfile.works():
        return None
    try:
        doc = keyfile.read(state)
    except keyfile.KeyfileError:
        return None
    own = keyfile._own(conn)
    if doc is None or own is None or not isinstance(doc.get("computer"), dict):
        return None
    try:
        pair = keys.derive(keyfile._bytes(doc["computer"]["secret"], keyfile.COMPUTER_SECRET), "computer")
    except (KeyError, ValueError, keyfile.KeyfileError):
        return None
    return pair, own[0], pair.id(), own[1]


def can_sign(server_state: Mapping[str, Any] | None) -> bool:
    """Сервер берёт подписи: отметка signatures и наш набор в key_sets. Прежний сервер отверг бы всю единицу."""
    if not isinstance(server_state, Mapping):
        return False
    return FEATURE in (server_state.get("features") or []) and keys.SET in (server_state.get("key_sets") or [])


def sign(conn, state, *, record: str, base: str | None, text: str, as_: str | None,
         with_: Iterable[str] | None = None, at: datetime | None = None) -> dict | None:
    """Оболочка {signed, sig} утверждения text или None (подписывать нечем, роль не задана)."""
    if as_ not in ROLES:
        return None
    me = signer(conn, state)
    if me is None:
        return None
    pair, id_, key, uid = me
    claim: dict[str, Any] = {"what": "text", "at": _iso(at), "as": as_, "uid": str(uid), "id": id_, "key": key,
                             "record": str(record), "base": None if base is None else str(base), "text": text}
    if as_ == "together":
        claim["with"] = sorted(str(u) for u in (with_ or []))
    return keys.sign_claim(pair, claim)


def sign_revision(conn, state, server_state, *, revision, record_wire, base_wire, wire_body, ids,
                  crystal) -> dict | None:
    """Подпись одной ревизии, которая уходит (sync._unit_body, sync.forward, sync.resend_lost). None — без подписи;
    тело не трогается ни в каком случае."""
    if not can_sign(server_state):
        return None
    try:
        as_ = role(conn, revision)
        if as_ is None:
            return None
        return sign(conn, state, record=str(record_wire), base=base_wire, as_=as_,
                    text=text_key(conn, crystal, wire_body, ids))
    except Exception:                                   # подпись не останавливает отправку текста
        _log.info("revision %s leaves without a signature", revision, exc_info=True)
        return None


def written(conn, changeset, how: str) -> None:
    """written_here: author — пакет человека из редактора (api._submit); sent — пакет сервера ушёл отсюда."""
    conn.execute("INSERT INTO written_here (changeset, how) VALUES (%s, %s) ON CONFLICT (changeset) DO NOTHING",
                 (changeset, how))


# --- сервер и копия: хранение ---

def _valid_envelope(envelope: Any) -> bool:
    return isinstance(envelope, Mapping) and isinstance(envelope.get("signed"), str) \
        and isinstance(envelope.get("sig"), str) and len(envelope["signed"].encode()) <= MAX_SIGNED \
        and len(envelope["sig"]) <= MAX_SIG * 4 // 3 + 4


def keep(conn, revision, envelope: Any, *, record, base, wire_body: Mapping[str, Any], person: uuid.UUID | None,
         crystal=None, agent_token: bool = False) -> str:
    """Сервер: сверить подпись ревизии, которую он только что записал, и сохранить её в той же транзакции. Текст
    записан в любом случае; ответ kept или refused. Подпись не подходит, `text` не тот, запись или основа другие,
    роль не годится (токен агента — только agent и sender), uid не того человека — refused."""
    from . import person_keys

    if not _valid_envelope(envelope):
        return REFUSED
    claim = keys.parse_signed(envelope["signed"])
    if not claim or claim.get("what") != "text":
        return REFUSED
    try:
        if person_keys.checked(conn, envelope, "text") is None:
            return REFUSED
    except Exception:
        _log.info("the signature of %s is not checked", revision, exc_info=True)
        return REFUSED
    if claim.get("record") != str(record) or claim.get("base") != (None if base is None else str(base)):
        return REFUSED
    if person is not None and claim.get("uid") != str(person):
        return REFUSED
    if agent_token and claim.get("as") not in ("agent", "sender"):
        return REFUSED
    if claim.get("as") == "together":
        return REFUSED                                  # список комнаты сверяет net-15; до него — не принимаем
    if claim.get("text") != text_key(conn, crystal, wire_body, None):
        return REFUSED
    try:
        sig = keys.unb64url(envelope["sig"])
    except (ValueError, TypeError):
        return REFUSED
    person_id = person or uuid.UUID(claim["uid"])
    conn.execute("INSERT INTO revision_signature (revision, person, role, id, key, signed, sig, fits) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, true) ON CONFLICT (revision, person, role) DO NOTHING",
                 (revision, person_id, claim["as"], claim["id"], claim["key"], envelope["signed"], sig))
    keys.used(conn, claim["id"], claim["key"])
    return KEPT


def take(conn, revision, items: Any) -> int:
    """Копия: подписи из документа ревизии ([{signed, sig, first_seen}]). Хранятся как пришли, fits — не проверено
    (проверка — вторая половина net-11). Чужой набор или битая оболочка — пропуск."""
    n = 0
    for item in items if isinstance(items, list) else []:
        if not _valid_envelope(item):
            continue
        claim = keys.parse_signed(item["signed"])
        if not claim or claim.get("what") != "text" or claim.get("as") not in ROLES:
            continue
        try:
            person = uuid.UUID(str(claim.get("uid")))
            sig = keys.unb64url(item["sig"])
        except (ValueError, TypeError):
            continue
        first = item.get("first_seen") if isinstance(item.get("first_seen"), str) else None
        conn.execute("INSERT INTO revision_signature (revision, person, role, id, key, signed, sig, first_seen) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, coalesce(%s::timestamptz, now())) "
                     "ON CONFLICT (revision, person, role) DO NOTHING",
                     (revision, person, claim["as"], claim.get("id"), claim.get("key"), item["signed"], sig, first))
        n += 1
    return n


def of_revisions(conn, revisions: Iterable) -> dict[uuid.UUID, list[dict]]:
    """Подписи ревизий для документа ревизии и подборки: revision → [{signed, sig, first_seen}]."""
    wanted = list(revisions)
    out: dict[uuid.UUID, list[dict]] = {}
    if not wanted:
        return out
    for rev, signed, sig, first in conn.execute(
            "SELECT revision, signed, sig, first_seen FROM revision_signature WHERE revision = ANY(%s) "
            "AND signed IS NOT NULL ORDER BY revision, first_seen, person, role", (wanted,)):
        out.setdefault(rev, []).append({"signed": signed, "sig": keys.b64url(bytes(sig)), "first_seen": _iso(first)})
    return out
