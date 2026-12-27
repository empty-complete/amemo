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
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Mapping

from . import keys
from .legacy_entities import QUOTE_JOIN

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


EARLIEST = datetime(2000, 1, 1, tzinfo=timezone.utc)


def _when(text: Any) -> datetime | None:
    """A time of a witness, in UTC, between 2000 and a day from now; otherwise None (read-7 witness-programs-1: a
    year past 9999 or before 1 is stored by PostgreSQL but cannot be read back, and would stop the exchange)."""
    if not isinstance(text, str):
        return None
    try:
        got = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if got.tzinfo is None:
            return None
        got = got.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return None
    return got if EARLIEST <= got <= datetime.now(timezone.utc) + timedelta(days=1) else None


# --- дом: что уходит ---

def _sources(conn, revision) -> list[tuple]:
    """(место, итог, страница, отпечаток, цитата, время) у источников ревизии со своим итогом, который нашёл цитату."""
    return conn.execute(
        "SELECT s.position, coalesce(s.verdict, was.verdict), coalesce(s.page, was.page), v.digest, s.quote, "
        "coalesce(s.checked_at, was.checked_at) FROM source s "
        f"JOIN object_version v ON v.object_id = s.object_id AND v.n = s.object_version {QUOTE_JOIN}"
        "WHERE s.atom_revision_id = %s AND coalesce(s.verdict, was.verdict) = ANY(%s) "
        "AND s.quote IS NOT NULL AND v.digest IS NOT NULL "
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
    """Свидетельства автора для одной ревизии, которая уходит (sync._unit_body). `text` — ключ версии тела на проводе.
    Только у ревизии своего пакета: итог у чужой записи в копии — слово сервера, а не своя сверка, и подписывать его
    своим ключом нельзя (read-7 witness-programs-7)."""
    out = []
    row = conn.execute("SELECT cs.person FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
                       "WHERE r.id = %s", (revision,)).fetchone()
    if row is None or (row[0] is not None and row[0] not in _mine(conn)[0]):
        return out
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
        "received_at = now() WHERE source_witness.checked_at < EXCLUDED.checked_at "
        "AND (source_witness.fits <> 'fits' OR EXCLUDED.fits = 'fits')",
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

def _mine(conn) -> tuple[set, set]:
    """This computer's uids (its own id and the member it is in each cloud crystal) and its own ids."""
    uids, ids = set(), set()
    for id_, person in conn.execute("SELECT id, person FROM person_key WHERE state = 'own'").fetchall():
        uids.add(person)
        ids.add(id_)
    uids |= {r[0] for r in conn.execute("SELECT member FROM remote WHERE member IS NOT NULL").fetchall()}
    return uids, ids


def _bound(conn, person, id_) -> bool:
    return conn.execute("SELECT 1 FROM person_key WHERE person = %s AND id = %s AND state IN ('own', 'bound', "
                        "'accepted', 'replaced')", (person, id_)).fetchone() is not None


def _keyed(conn, person) -> bool:
    return conn.execute("SELECT 1 FROM person_key WHERE person = %s AND state IN ('own', 'bound', 'replaced')",
                        (person,)).fetchone() is not None


def _accept(conn, item: Any, mine: set, own_ids: set, text) -> tuple[uuid.UUID, dict, str] | None:
    """(person, fields, fits) of a witness the copy may keep, or None. Signed: the text is this revision's (text() —
    its key), a bad signature is not kept, a key not yet known gives unchecked; a person whose key is known here needs
    an id bound to her (read-8 live-witness-4); the own row only with an own id. Unsigned: the person as the server or
    the bundle named it, never the reader's own and never a person with a known key."""
    from . import person_keys, text_signatures
    claim, signed = _claim_of(item)
    if claim is None:
        return None
    if not signed:
        claim = {"record": "00000000-0000-0000-0000-000000000000", "text": "", **claim}
    fields = _fields(claim)
    if fields is None:
        return None
    if signed:
        try:
            person = uuid.UUID(str(claim.get("uid")))
        except ValueError:
            return None
        if fields["text"] != text():
            return None
        try:
            public = person_keys.public(conn, claim.get("key")) if keys.valid_id(claim.get("key")) else None
        except Exception:
            public = None
        verdict = keys.check(dict(item), "witness", public) if public is not None else keys.UNCHECKED
        if verdict == keys.BAD:
            return None
        # a signature fits only with a key vouched by an id bound to this uid (read-7 witness-programs-6): any
        # key pair can sign «uid = X»
        fits = "fits" if verdict == keys.FITS and text_signatures._vouched_ever(conn, claim.get("id"),
                                                                              claim.get("key")) \
            and _bound(conn, person, claim.get("id")) else "unchecked"
        # a person whose key is known here: an id not bound to her is not her check (read-8 live-witness-4);
        # unchecked stays only for a person without a known key, or a bound id whose key has not come yet
        if fits != "fits" and _keyed(conn, person) and not _bound(conn, person, claim.get("id")):
            return None
        if person in mine and claim.get("id") not in own_ids:
            return None                                 # the own row is written only here (witness.recheck)
        return person, fields, fits
    try:
        person = uuid.UUID(str(item.get("person")))
    except ValueError:
        return None
    # the server's word about whose check it is: never the reader's own, never a person with a known key
    if person in mine or _keyed(conn, person):
        return None
    return person, fields, "unsigned"


def _text_of(conn, revision=None, payload=None, text: str | None = None):
    """The text key of a revision, computed once and only when a signed witness asks for it."""
    from . import text_signatures
    known = [text]

    def get() -> str:
        if known[0] is None:
            if payload is None:
                row = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (revision,)).fetchone()
                body = row[0] if row else None
            else:
                body = payload
            try:
                known[0] = text_signatures.text_key(conn, None, body, None) if body is not None else ""
            except Exception:
                known[0] = ""
        return known[0]
    return get


def take_doc(conn, revision, wire, items: Any, *, text: str | None = None) -> int:
    """Копия: свидетельства документа ревизии (_accept: подписанное проверяется здесь, `bad` не хранится, ключ ещё
    неизвестен — `unchecked`; без подписи — `unsigned`, человек — как назвал сервер). Место — по цитате и отпечатку."""
    n = 0
    mine, own_ids = _mine(conn)
    text_of = _text_of(conn, revision, text=text)
    for item in items if isinstance(items, list) else []:
        got = _accept(conn, item, mine, own_ids, text_of)
        if got is None:
            continue
        person, fields, fits = got
        position = _place(conn, revision, fields)
        if position is None:
            continue
        _write(conn, wire, position, person, fields, item, fits, _when(item.get("first_seen")))
        n += 1
    return n


def counted(alias: str = "w") -> str:
    """SQL condition on a source_witness row that counts for a reader: not an unchecked row of a person whose key is
    known here (literature 10.6: the server's word stands only while the person's keys are unknown)."""
    return (f"({alias}.fits IS DISTINCT FROM 'unchecked' OR NOT EXISTS (SELECT 1 FROM person_key wk WHERE "
            f"wk.person = {alias}.person AND wk.state IN ('own', 'bound', 'replaced')))")


def rekey(conn, person) -> int:
    """Keys or a computer statement of this person came: her unchecked signed rows are checked again. A row that
    fits becomes fits; a bad signature, or an id not bound to her now that her key is known, goes. Number changed."""
    from . import person_keys, text_signatures
    if conn.execute("SELECT to_regclass('source_witness')").fetchone()[0] is None:
        return 0
    changed = 0
    for wire, position, signed, sig in conn.execute(
            "SELECT revision_wire, position, signed, sig FROM source_witness WHERE person = %s AND fits = 'unchecked' "
            "AND signed IS NOT NULL", (person,)).fetchall():
        claim = keys.parse_signed(signed) or {}
        try:
            public = person_keys.public(conn, claim.get("key")) if keys.valid_id(claim.get("key")) else None
        except Exception:
            public = None
        verdict = keys.check({"signed": signed, "sig": keys.b64url(bytes(sig))}, "witness", public) \
            if public is not None else keys.UNCHECKED
        bound = _bound(conn, person, claim.get("id"))
        if verdict == keys.BAD or (_keyed(conn, person) and not bound):
            conn.execute("DELETE FROM source_witness WHERE revision_wire = %s AND position = %s AND person = %s",
                         (wire, position, person))
        elif verdict == keys.FITS and bound and text_signatures._vouched_ever(conn, claim.get("id"), claim.get("key")):
            conn.execute("UPDATE source_witness SET fits = 'fits' WHERE revision_wire = %s AND position = %s "
                         "AND person = %s", (wire, position, person))
        else:
            continue
        changed += 1
    return changed


def best(conn, revision_wire, position: int, me: uuid.UUID | None = None) -> dict | None:
    """Свидетельство, которое показывают у источника: свой итог первым; иначе новейшее подходящее."""
    row = conn.execute(
        "SELECT person, verdict, page, checked_at, fits FROM source_witness WHERE revision_wire = %s "
        "AND position = %s ORDER BY (person = %s) DESC, checked_at DESC LIMIT 1",
        (revision_wire, position, me)).fetchone()
    if row is None:
        return None
    return {"person": row[0], "verdict": row[1], "page": row[2], "checked_at": row[3], "fits": row[4]}


# --- подборка (lit-30b): свидетельства показанной ревизии ---

def bundled(conn, revisions: Iterable, *, own_check: bool = False) -> dict[uuid.UUID, list[dict]]:
    """Свидетельства показанных ревизий подборки: строки source_witness их общих id; с own_check — и своя сверка
    этой базы у источников, где она нашла цитату (без подписи, человек — автор пакета ревизии). Ключ — свой id
    ревизии. Подборка без свидетельств остаётся amem.bundle/3, поэтому своя сверка в неё по умолчанию не идёт."""
    wanted = list(revisions)
    out: dict[uuid.UUID, list[dict]] = {}
    if not wanted:
        return out
    rows = conn.execute("SELECT r.id, coalesce(r.origin, r.id), cs.person FROM atom_revision r "
                        "JOIN changeset cs ON cs.id = r.changeset_id WHERE r.id = ANY(%s)", (wanted,)).fetchall()
    stored = of_revisions(conn, [wire for _, wire, _ in rows])
    for revision, wire, person in rows:
        items = list(stored.get(wire) or [])
        if own_check and person is not None:
            have = {(int(i["claim"]["source"]), i.get("person")) for i in items if "claim" in i}
            for position, verdict, page, digest, quote, at in _sources(conn, revision):
                if (position, str(person)) in have:
                    continue
                items.append({"claim": {"source": str(position), "digest": digest, "quote": quote_hash(quote),
                                        "verdict": verdict, "page": page, "at": _iso(at)},
                              "person": str(person), "first_seen": _iso(at)})
        if items:
            out[revision] = items
    return out


def covers(conn, source: Mapping, position: int, items: Any, payload: Mapping | None = None) -> bool:
    """Свидетельство из items нашло цитату этого источника (то же место, или та же цитата и тот же файл). Считается
    только свидетельство, которое копия сохранила бы (_accept, как take_doc; read-8 live-witness-3); payload — тело
    ревизии, к которой оно приложено (подписанное называет ключ её текста)."""
    try:
        object_id = uuid.UUID(str(source.get("object", "")).removeprefix("obj:"))
    except ValueError:
        return False
    row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                       (object_id, source.get("object_version"))).fetchone()
    digest = source.get("digest") or (row[0] if row else None)
    quote = source.get("quote")
    if not digest or not isinstance(quote, str):
        return False
    wanted = quote_hash(quote)
    if not isinstance(items, list) or not items:
        return False
    mine, own_ids = _mine(conn)
    text_of = _text_of(conn, payload=payload if payload is not None else {})
    for item in items:
        got = _accept(conn, item, mine, own_ids, text_of)
        if got is not None and got[1]["digest"] == digest and got[1]["quote"] == wanted:
            return True
    return False


# --- своя сверка в копии облачного кристалла (lit-30b) ---

def recheck(conn, store, object_id, n: int) -> int:
    """Файл этой версии здесь снова (moved: место найдено или указано): своя сверка каждого источника, который его
    цитирует в копии облачного кристалла. source.verdict там — итог сервера, и своя правка запрещена; поэтому свой
    итог — строка source_witness с uid этого человека, и она уходит единицей с одними свидетельствами. Пишет такую
    строку только эта функция. Число найденных цитат."""
    from . import outgoing, person_keys, text_signatures
    from .check import level2
    from .check.report import Report
    from .sync import Remote, get, server_has
    from .sync_ids import Ids

    rows = conn.execute(
        "SELECT s.atom_revision_id, s.position, r.payload, coalesce(r.origin, r.id), r.atom_id, rm.name, rm.member, "
        "rm.crystal, rm.id FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a ON a.id = "
        "r.atom_id JOIN remote rm ON rm.crystal = a.crystal WHERE s.object_id = %s AND s.object_version = %s "
        "AND rm.member IS NOT NULL ORDER BY s.atom_revision_id, s.position", (object_id, n)).fetchall()
    found = 0
    waiting: dict[tuple, set] = {}
    for revision, position, payload, wire, atom_id, name, member, crystal, remote_id in rows:
        sources_ = (payload or {}).get("sources") or []
        if position >= len(sources_) or not isinstance(sources_[position], dict):
            continue
        source = sources_[position]
        try:
            got = level2.judge_source(conn, store, "atom", source, position, Report())
        except Exception:                               # noqa: BLE001 — the own check never stops the move
            _log.info("the own check of %s/%s is not done", revision, position, exc_info=True)
            continue
        if got.verdict not in FOUND or not isinstance(source.get("quote"), str):
            continue
        digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                              (object_id, n)).fetchone()[0]
        ids = Ids(conn, remote_id, crystal)
        body, _ = outgoing.wire(payload)
        fields = {"record": str(ids.record_wire(atom_id)),
                  "text": text_signatures.text_key(conn, crystal, ids.body_out(body), ids),
                  "source": str(position), "digest": digest, "quote": quote_hash(source["quote"]),
                  "verdict": got.verdict, "page": got.page, "at": _iso(None)}
        signs = {"features": ["signatures"], "key_sets": [keys.SET]} if server_has(conn, crystal, "signatures") \
            else None
        item = _sign(conn, person_keys.HOME[0], signs, fields)
        parsed = _fields(fields)
        _write(conn, wire, position, member, parsed, item, "fits" if "signed" in item else "unsigned")
        conn.execute("UPDATE source_witness SET verdict = %s, page = %s, checked_at = %s, signed = %s, sig = %s, "
                     "fits = %s WHERE revision_wire = %s AND position = %s AND person = %s",
                     (parsed["verdict"], parsed["page"], parsed["at"], item.get("signed"),
                      keys.unb64url(item["sig"]) if "signed" in item else None,
                      "fits" if "signed" in item else "unsigned", wire, position, member))
        waiting.setdefault((name, member), set()).add(revision)
        found += 1
    for (name, member), revisions in waiting.items():
        remote: Remote = get(conn, name)
        agent = conn.execute("SELECT agent FROM person WHERE uid = %s", (member,)).fetchone()
        queue(conn, remote, revisions, agent=agent[0] if agent and agent[0] else "person:local")
    return found
