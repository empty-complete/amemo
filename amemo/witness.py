"""Свидетельство сверки (литература 10.6; часть lit-30a): «я сверил эту цитату с этим файлом».

Ключ строки `source_witness` — общий id ревизии, место источника в ней и uid человека, чья база сверяла. Содержимое —
итог, страница, отпечаток файла, хэш цитаты (sha256 её вида NFC) и время. Свидетельство подписывается ключом
компьютера (`keys`, вид `witness`) сразу; без подписи оно идёт только туда, где ключей нет (сервер без `signatures`
или человек без ключа), и такое приписывается человеку токена.

На проводе: подписанное — `{"signed", "sig"}`; без подписи — `{"claim": {record, text, source, digest, quote,
verdict, page?, at}}`. В документе ревизии к ним добавляются `first_seen`, у неподписанного ещё `person`.

- `make` — свидетельства автора для ревизии, которая уходит: каждый источник со своим итогом, который нашёл цитату.
- `take` — сервер: сверить и записать одно свидетельство; ответ `kept` или `refused`. Запись принята в любом случае.
- `take_doc` — копия: свидетельства документа ревизии, и у ревизии, которая здесь уже есть.
- `best` — что показать у источника: свой итог первым, иначе новейшее подходящее.

Проверки подписи здесь нет: только `keys` и `person_keys`.
"""
from __future__ import annotations

import hashlib
import logging
import re
import unicodedata
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable, Mapping

from . import keys

KEPT, REFUSED = "kept", "refused"
FOUND = ("ok", "moved", "by_locator")                  # итоги, которые нашли цитату: только их свидетельствуют
MAX_SIGNED = 4096                                       # source_witness.signed
MAX_SIG = 16384                                         # source_witness.sig
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
CLAIM = ("record", "text", "source", "digest", "quote", "verdict", "page", "at")

_log = logging.getLogger("amemo.witness")


def quote_hash(quote: str) -> str:
    return "sha256:" + hashlib.sha256(unicodedata.normalize("NFC", quote).encode("utf-8")).hexdigest()


def _iso(at: datetime | None) -> str:
    return (at or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="seconds") \
        .replace("+00:00", "Z")


def _when(text: Any) -> datetime | None:
    if not isinstance(text, str):
        return None
    try:
        got = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return got if got.tzinfo is not None else None


# --- дом: что уходит ---

def _sources(conn, revision) -> list[tuple]:
    """(место, итог, страница, отпечаток, цитата, время) у источников ревизии со своим итогом, который нашёл цитату."""
    return conn.execute(
        "SELECT s.position, s.verdict, s.page, v.digest, s.quote, s.checked_at FROM source s "
        "JOIN object_version v ON v.object_id = s.object_id AND v.n = s.object_version "
        "WHERE s.atom_revision_id = %s AND s.verdict = ANY(%s) AND s.quote IS NOT NULL AND v.digest IS NOT NULL "
        "ORDER BY s.position", (revision, list(FOUND))).fetchall()


def _sign(conn, state, server_state, fields: dict) -> dict:
    """Оболочка {signed, sig}, когда подписывать есть чем и сервер берёт подписи; иначе {claim}."""
    from . import text_signatures
    if text_signatures.can_sign(server_state):
        try:
            me = text_signatures.signer(conn, state)
            if me is not None:
                pair, id_, key, uid = me
                return keys.sign_claim(pair, {"what": "witness", "uid": str(uid), "id": id_, "key": key,
                                              **{k: v for k, v in fields.items() if v is not None}})
        except Exception:                               # подпись не останавливает отправку
            _log.info("a witness leaves without a signature", exc_info=True)
    return {"claim": fields}


def make(conn, state, server_state, *, revision, record_wire, text: str) -> list[dict]:
    """Свидетельства автора для одной ревизии, которая уходит (sync._unit_body). `text` — ключ версии тела на проводе."""
    out = []
    for position, verdict, page, digest, quote, checked_at in _sources(conn, revision):
        fields = {"record": str(record_wire), "text": text, "source": str(position), "digest": digest,
                  "quote": quote_hash(quote), "verdict": verdict, "page": page, "at": _iso(checked_at)}
        out.append(_sign(conn, state, server_state, fields))
    return out


def own(conn, revision_wire, person, *, record_wire: str, text: str) -> list[dict]:
    """Свои строки source_witness ревизии (поздняя сверка, lit-30b) — как они уходят единицей с одними
    свидетельствами."""
    out = []
    for position, verdict, page, digest, quote, at, signed, sig in conn.execute(
            "SELECT position, verdict, page, digest, quote_hash, checked_at, signed, sig FROM source_witness "
            "WHERE revision_wire = %s AND person = %s ORDER BY position", (revision_wire, person)).fetchall():
        if signed is not None:
            out.append({"signed": signed, "sig": keys.b64url(bytes(sig))})
        else:
            out.append({"claim": {"record": record_wire, "text": text, "source": str(position), "digest": digest,
                                  "quote": quote, "verdict": verdict, "page": page, "at": _iso(at)}})
    return out


def queue(conn, remote, revisions: Iterable, *, agent: str) -> uuid.UUID | None:
    """Единица с одними свидетельствами: строка sync_outbox с одной колонкой witnesses (ревизии, чьи свои
    свидетельства ждут отправки без самой ревизии)."""
    from .ids import uuid7
    wanted = sorted({r for r in revisions}, key=str)
    if not wanted:
        return None
    unit = uuid7()
    conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, witnesses, state) "
                 "VALUES (%s, %s, %s, %s, '{}', '{}', '{}', %s, 'unsent')", (unit, remote.id, unit, agent, wanted))
    return unit


# --- разбор одного свидетельства ---

def _claim_of(item: Any) -> tuple[dict | None, bool]:
    """(утверждение, подписано ли) или (None, …), когда оболочка не годится."""
    if not isinstance(item, Mapping):
        return None, False
    if "signed" in item:
        if not isinstance(item.get("signed"), str) or not isinstance(item.get("sig"), str) \
                or len(item["signed"].encode()) > MAX_SIGNED or len(item["sig"]) > MAX_SIG * 4 // 3 + 4:
            return None, True
        claim = keys.parse_signed(item["signed"])
        return (claim if claim and claim.get("what") == "witness" else None), True
    claim = item.get("claim")
    if not isinstance(claim, Mapping) or set(claim) - set(CLAIM):
        return None, False
    return dict(claim), False


def _fields(claim: Mapping) -> dict | None:
    """Поля утверждения, проверенные по виду; None — не годится."""
    try:
        position = int(claim.get("source"))
    except (TypeError, ValueError):
        return None
    page = claim.get("page")
    if isinstance(page, str) and page.isdigit():
        page = int(page)
    if position < 0 or not isinstance(claim.get("record"), str) or not isinstance(claim.get("text"), str) \
            or not isinstance(claim.get("digest"), str) or not DIGEST.fullmatch(claim["digest"]) \
            or not isinstance(claim.get("quote"), str) or not DIGEST.fullmatch(claim["quote"]) \
            or claim.get("verdict") not in FOUND or _when(claim.get("at")) is None \
            or not (page is None or (isinstance(page, int) and not isinstance(page, bool) and page >= 1)):
        return None
    try:
        record = uuid.UUID(claim["record"])
    except ValueError:
        return None
    return {"record": record, "text": claim["text"], "position": position, "digest": claim["digest"],
            "quote": claim["quote"], "verdict": claim["verdict"], "page": page, "at": _when(claim["at"])}


def _place(conn, revision, fields: dict) -> int | None:
    """Своё место в списке источников: названное, если цитата и отпечаток там те же; иначе единственный источник
    ревизии с ними. Ни одного или больше одного — None."""
    rows = conn.execute(
        "SELECT s.position, s.quote, v.digest FROM source s LEFT JOIN object_version v ON v.object_id = s.object_id "
        "AND v.n = s.object_version WHERE s.atom_revision_id = %s", (revision,)).fetchall()
    same = [p for p, quote, digest in rows
            if quote is not None and digest == fields["digest"] and quote_hash(quote) == fields["quote"]]
    if fields["position"] in same:
        return fields["position"]
    return same[0] if len(same) == 1 else None


def _revision(conn, crystal, fields: dict, hint=None):
    """(id ревизии здесь, её общий id) по `record` и `text`; hint — ревизия, записанная той же единицей."""
    from . import text_signatures
    rows = conn.execute(
        "SELECT r.id, coalesce(r.origin, r.id), r.payload FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
        "WHERE coalesce(a.origin, a.id) = %s AND (%s::uuid IS NULL OR a.crystal = %s) "
        "ORDER BY (r.id = %s) DESC, r.n DESC", (fields["record"], crystal, crystal, hint)).fetchall()
    for revision, wire, payload in rows:
        try:
            if text_signatures.text_key(conn, None, payload, None) == fields["text"]:
                return revision, wire
        except Exception:
            _log.debug("no text key for %s", revision, exc_info=True)
    return None, None


def _write(conn, wire, position, person, fields: dict, item: Mapping, fits: str, first_seen=None) -> None:
    signed = item.get("signed") if fits != "unsigned" else None
    sig = keys.unb64url(item["sig"]) if signed is not None else None
    conn.execute(
        "INSERT INTO source_witness (revision_wire, position, person, verdict, page, digest, quote_hash, checked_at, "
        "signed, sig, fits, first_seen) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
        "least(coalesce(%s, now()), now())) ON CONFLICT (revision_wire, position, person) DO UPDATE SET "
        "verdict = EXCLUDED.verdict, page = EXCLUDED.page, digest = EXCLUDED.digest, quote_hash = EXCLUDED.quote_hash, "
        "checked_at = EXCLUDED.checked_at, signed = EXCLUDED.signed, sig = EXCLUDED.sig, fits = EXCLUDED.fits, "
        "received_at = now() WHERE source_witness.checked_at < EXCLUDED.checked_at",
        (wire, position, person, fields["verdict"], fields["page"], fields["digest"], fields["quote"], fields["at"],
         signed, sig, fits, first_seen))


# --- сервер ---

def _has_key(conn, person, crystal) -> bool:
    try:
        return any(k.get("state") in ("bound", "replaced") for k in keys.known(conn, person, crystal))
    except Exception:
        return False


def take(conn, item: Any, *, person: uuid.UUID, crystal, hint=None) -> str:
    """Сервер: одно свидетельство единицы отправки. Подписанное хранится, когда подпись сошлась ключом, который оно
    называет, и uid — человек токена; без подписи — только от человека, чей ключ сервер в этом кристалле не знает.
    Ревизия — по `record` и `text`, место — по цитате и отпечатку."""
    from . import person_keys
    claim, signed = _claim_of(item)
    if claim is None:
        return REFUSED
    fields = _fields(claim)
    if fields is None:
        return REFUSED
    if signed:
        try:
            if person_keys.checked(conn, dict(item), "witness") is None or claim.get("uid") != str(person):
                return REFUSED
        except Exception:
            _log.info("a witness is not checked", exc_info=True)
            return REFUSED
    elif _has_key(conn, person, crystal):
        return REFUSED
    revision, wire = _revision(conn, crystal, fields, hint)
    if revision is None:
        return REFUSED
    position = _place(conn, revision, fields)
    if position is None:
        return REFUSED
    _write(conn, wire, position, person, fields, item, "fits" if signed else "unsigned")
    if signed:
        keys.used(conn, claim["id"], claim["key"])
    return KEPT


def of_revisions(conn, revisions: Iterable) -> dict[uuid.UUID, list[dict]]:
    """Свидетельства для документа ревизии: общий id → [{signed, sig, first_seen} | {claim, person, first_seen}]."""
    wanted = list(revisions)
    out: dict[uuid.UUID, list[dict]] = {}
    if not wanted or conn.execute("SELECT to_regclass('source_witness')").fetchone()[0] is None:
        return out
    for wire, position, person, verdict, page, digest, quote, at, signed, sig, first in conn.execute(
            "SELECT revision_wire, position, person, verdict, page, digest, quote_hash, checked_at, signed, sig, "
            "first_seen FROM source_witness WHERE revision_wire = ANY(%s) ORDER BY revision_wire, position, person",
            (wanted,)).fetchall():
        if signed is not None:
            item = {"signed": signed, "sig": keys.b64url(bytes(sig))}
        else:
            item = {"claim": {"source": str(position), "digest": digest, "quote": quote, "verdict": verdict,
                              "page": page, "at": _iso(at)}, "person": str(person)}
        out.setdefault(wire, []).append({**item, "first_seen": _iso(first)})
    return out


def people(conn, revisions: Iterable) -> set[uuid.UUID]:
    """Люди, чьи свидетельства у этих ревизий: их документ person едет с порцией (ключи их сверок)."""
    wanted = list(revisions)
    if not wanted or conn.execute("SELECT to_regclass('source_witness')").fetchone()[0] is None:
        return set()
    return {r[0] for r in conn.execute("SELECT DISTINCT person FROM source_witness WHERE revision_wire = ANY(%s)",
                                       (wanted,)).fetchall()}


# --- копия ---

def take_doc(conn, revision, wire, items: Any, *, text: str | None = None) -> int:
    """Копия: свидетельства документа ревизии. Подписанное проверяется здесь: `bad` не хранится, ключ ещё неизвестен —
    `unchecked`; без подписи — `unsigned`, человек — как назвал сервер. Место — по цитате и отпечатку."""
    from . import person_keys, text_signatures
    n = 0
    for item in items if isinstance(items, list) else []:
        claim, signed = _claim_of(item)
        if claim is None:
            continue
        if not signed:
            claim = {"record": "00000000-0000-0000-0000-000000000000", "text": "", **claim}
        fields = _fields(claim)
        if fields is None:
            continue
        if signed:
            try:
                person = uuid.UUID(str(claim.get("uid")))
            except ValueError:
                continue
            if text is None:
                row = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (revision,)).fetchone()
                text = text_signatures.text_key(conn, None, row[0], None) if row else ""
            if fields["text"] != text:
                continue
            try:
                public = person_keys.public(conn, claim.get("key")) if keys.valid_id(claim.get("key")) else None
            except Exception:
                public = None
            verdict = keys.check(dict(item), "witness", public) if public is not None else keys.UNCHECKED
            if verdict == keys.BAD:
                continue
            fits = "fits" if verdict == keys.FITS else "unchecked"
        else:
            try:
                person = uuid.UUID(str(item.get("person")))
            except ValueError:
                continue
            fits = "unsigned"
        position = _place(conn, revision, fields)
        if position is None:
            continue
        _write(conn, wire, position, person, fields, item, fits, _when(item.get("first_seen")))
        n += 1
    return n


def best(conn, revision_wire, position: int, me: uuid.UUID | None = None) -> dict | None:
    """Свидетельство, которое показывают у источника: свой итог первым; иначе новейшее подходящее."""
    row = conn.execute(
        "SELECT person, verdict, page, checked_at, fits FROM source_witness WHERE revision_wire = %s "
        "AND position = %s ORDER BY (person = %s) DESC, checked_at DESC LIMIT 1",
        (revision_wire, position, me)).fetchone()
    if row is None:
        return None
    return {"person": row[0], "verdict": row[1], "page": row[2], "checked_at": row[3], "fits": row[4]}
