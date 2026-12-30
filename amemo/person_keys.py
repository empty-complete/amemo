"""Ключи людей в базе: id человека на сервере, компьютеры, отзыв и замена (net-6; спецификация
2026-12-24-amemo-person-keys-design, «Ключ на сервере», «Компьютеры»; общая страница, раздел 3).

Подпись и проверка — только через amemo/keys.py (`keys.sign_claim`, `keys.check`); здесь — строки таблиц 0061 и решения
сервера. Сервер хранит для своего кристалла `person_key (person, crystal, id, state)` и `computer_key`; своя служба
хранит свой id (`crystal IS NULL`, `own`) и то, что о нём сказал каждый сервер (`crystal` — кристалл, `by = server`).

Кому верит сервер (`present`, таблица `how`):

| how | новый id | прежний принятый |
| invite — новый участник | bound | — |
| author — приглашение с author, первый администратор | bound | barred, журнал key_replace |
| device_admin — приглашение устройства от администратора или командной строки | bound | barred, журнал key_replace |
| device_own, put | waiting | остаётся |
| любой, id уже bound | добавляется компьютер, журнал key_add | — |
| любой, id barred | отказ barred | остаётся |

`keys_mark` — первые 16 знаков sha256 упорядоченного списка «утверждение|состояние» человека и ключей его компьютеров,
которые ещё не заверены: сервер отдаёт его в GET /sync/state, своя служба помнит, на каком расклад уже сошёлся, и
второй раз его не спрашивает.
"""
from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timezone
from typing import Any, Callable, Iterable, Mapping

from psycopg.types.json import Jsonb

from . import keys, limits

HOWS = ("invite", "author", "device_admin", "device_own", "put")
BY = {"invite": "invite", "author": "author", "device_admin": "device", "device_own": "device", "put": "put"}
KNEW = ("own", "accepted", "bound", "replaced")            # «знал» для замены; waiting не считается
STRENGTH = ("own", "barred", "bound", "accepted", "replaced", "waiting")   # сильнейшее при слиянии adopt
KINDS = ("person", "computer", "cancel", "replace")       # что принимает PUT /sync/keys
MAX_STATEMENTS = 200
MAX_PUBLIC = 64


class KeysRefused(ValueError):
    """Отказ для HTTP: code и status (problem+json)."""

    def __init__(self, message: str, *, code: str = "bad_request", status: int = 400) -> None:
        super().__init__(message)
        self.code, self.status = code, status


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(at: datetime | None) -> str | None:
    return at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if at is not None else None


def _at(text: Any) -> datetime | None:
    if not isinstance(text, str):
        return None
    try:
        at = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return at if at.tzinfo is not None else None


def _envelope(signed: str, sig: bytes, sig_to: bytes | None = None) -> dict:
    out = {"signed": signed, "sig": keys.b64url(bytes(sig))}
    if sig_to is not None:
        out["sig_to"] = keys.b64url(bytes(sig_to))
    return out


# --- открытые ключи ---

def public(conn, id_: str) -> bytes | None:
    row = conn.execute("SELECT public FROM key_public WHERE id = %s AND set = %s", (id_, keys.SET)).fetchone()
    return bytes(row[0]) if row else None


def keep_public(conn, given: Any) -> None:
    """`public: {id: base64url}` — каждый ключ лишь тогда, когда его id посчитан здесь из него же."""
    if given is None:
        return
    if not isinstance(given, dict) or len(given) > MAX_PUBLIC:
        raise KeysRefused(f"public: an object of up to {MAX_PUBLIC} keys")
    for id_, text in given.items():
        try:
            raw = keys.unb64url(text)
            if keys.key_id(raw) != id_:
                raise KeysRefused(f"public: the key does not give the id {str(id_)[:43]}")
        except keys.KeyProblem:
            raise KeysRefused("public: not a key of " + keys.SET) from None
        conn.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s) ON CONFLICT (id) DO NOTHING",
                     (id_, keys.SET, raw))


def publics(conn, ids: Iterable[str]) -> dict:
    rows = conn.execute("SELECT id, public FROM key_public WHERE id = ANY(%s) ORDER BY id",
                        (sorted(set(ids)),)).fetchall()
    return {r[0]: keys.b64url(bytes(r[1])) for r in rows}


def _claim(envelope: dict) -> dict:
    return keys.parse_signed(envelope.get("signed")) or {}


def checked(conn, envelope: Any, what: str) -> dict | None:
    """Утверждение вида what, чья подпись сошлась (`fits`) ключом, который оно само называет: person — ключом
    компьютера, computer и replace (sig) — ключом человека, cancel — ключом человека или самим ключом. Иначе None."""
    if not isinstance(envelope, dict):
        return None
    claim = keys.parse_signed(envelope.get("signed"))
    if claim is None or claim.get("what") != what:
        return None
    signer = {"person": claim.get("key"), "computer": claim.get("id"), "cancel": claim.get("id"),
              "replace": claim.get("from"), "text": claim.get("key"),
              "witness": claim.get("key")}.get(what)   # text и witness — ключом компьютера (net-11, lit-30a)
    if not keys.valid_id(signer):
        return None
    pk = public(conn, signer)
    if what == "replace":
        to = public(conn, claim.get("to")) if keys.valid_id(claim.get("to")) else None
        if pk is None or to is None:
            return None
        return claim if keys.check(envelope, what, pk, public_to=to) == keys.FITS else None
    if pk is not None and keys.check(envelope, what, pk) == keys.FITS:
        return claim
    if what == "cancel" and keys.valid_id(claim.get("key")):        # отзыв самим отзываемым ключом
        own = public(conn, claim["key"])
        if own is not None and keys.check(envelope, what, own) == keys.FITS:
            return claim
    return None


# --- сервер: что известно о человеке ---

def known(conn, uid: uuid.UUID, crystal: uuid.UUID | None = None) -> list[dict]:
    """id человека: id, состояние, by, since (сервер — своего кристалла)."""
    rows = conn.execute("SELECT id, state, by, since, stolen FROM person_key WHERE person = %s "
                        "AND crystal IS NOT DISTINCT FROM %s ORDER BY since, id", (uid, crystal)).fetchall()
    return [{"id": r[0], "state": r[1], "by": r[2], "since": _iso(r[3]), "stolen": r[4]} for r in rows]


def vouched(conn, id_: str, key: str) -> bool:
    """Ключ компьютера заверен этим id: есть утверждение computer, нет cancel."""
    return conn.execute("SELECT 1 FROM computer_key WHERE id = %s AND key = %s AND signed IS NOT NULL "
                        "AND cancelled IS NULL", (id_, key)).fetchone() is not None


def statements(conn, uid: uuid.UUID, crystal: uuid.UUID | None) -> list[dict]:
    """Утверждения человека с их состоянием: person каждого id (и прежних uid из former), computer, cancel и replace.
    waiting-id сервер держит, но участникам не отдаёт (это решает вызывающий через states)."""
    out: list[dict] = []
    for id_, state, signed, sig, former, nsigned, nsig, nsig_to in conn.execute(
            "SELECT id, state, signed, sig, former, next_signed, next_sig, next_sig_to FROM person_key "
            "WHERE person = %s AND crystal IS NOT DISTINCT FROM %s ORDER BY id", (uid, crystal)).fetchall():
        if signed is not None:
            out.append({"envelope": _envelope(signed, sig), "state": state, "id": id_})
        for f in former or []:
            if isinstance(f, dict) and isinstance(f.get("signed"), str):
                out.append({"envelope": {"signed": f["signed"], "sig": f.get("sig")}, "state": state, "id": id_})
        if nsigned is not None and nsig is not None and nsig_to is not None:
            out.append({"envelope": _envelope(nsigned, nsig, nsig_to), "state": "replace", "id": id_})
    ids = [s["id"] for s in out] or [None]
    for id_, key, signed, sig, csigned, csig in conn.execute(
            "SELECT id, key, signed, sig, cancel_signed, cancel_sig FROM computer_key WHERE person = %s "
            "OR (person IS NULL AND id = ANY(%s)) ORDER BY id, key", (uid, ids)).fetchall():
        if signed is not None:
            out.append({"envelope": _envelope(signed, sig), "state": "computer", "id": id_})
        if csigned is not None and csig is not None:
            out.append({"envelope": _envelope(csigned, csig), "state": "cancel", "id": id_})
    return out


def mark(items: Iterable[dict], asking: Iterable[str] = ()) -> str:
    """keys_mark: 16 знаков sha256 упорядоченного списка «signed|состояние» (и asking — только у сервера)."""
    lines = sorted([*(f"{s['envelope']['signed']}|{s['state']}" for s in items), *asking])
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()[:16]


def _asking(conn, uid: uuid.UUID) -> list[str]:
    """Компьютеры человека, которых его id ещё не заверил: утверждения о них нет, а первый компьютер должен узнать,
    что второй пришёл («Ноутбук ваш?»), поэтому они входят в keys_mark."""
    return [f"{id_}|{key}|asks" for id_, key in conn.execute(
        "SELECT id, key FROM computer_key WHERE person = %s AND signed IS NULL AND cancelled IS NULL",
        (uid,)).fetchall()]


def server_mark(conn, uid: uuid.UUID, crystal: uuid.UUID) -> str:
    return mark(statements(conn, uid, crystal), _asking(conn, uid))


def _ids_of(conn, uid: uuid.UUID, crystal: uuid.UUID | None) -> list[dict]:
    return [{"id": k["id"], "state": k["state"], "since": k["since"]} for k in known(conn, uid, crystal)]


def _live(conn, uid: uuid.UUID, token) -> int:
    """Сколько других компьютеров человека ещё могут заверить новый: открытые токены без ключа (не для AI) и ключи,
    заверенные и не отозванные, чей последний токен не закрыт, — правило входа по ключу (key_join.join). Токен, который
    отозвали восстановление сервера или «Отключить», не закрыт: компьютер вернётся по ключу, и его id жив (read-18
    keys-0). 0 — секрета больше нигде нет: новый компьютер делает новый ключ сам (_send)."""
    return conn.execute(
        "SELECT (SELECT count(*) FROM access_token t WHERE t.person = %(uid)s AND t.revoked_at IS NULL AND NOT t.agent "
        "AND t.key IS NULL AND t.id IS DISTINCT FROM %(token)s) + "
        "(SELECT count(DISTINCT c.key) FROM computer_key c WHERE c.person = %(uid)s AND c.signed IS NOT NULL "
        "AND c.cancelled IS NULL "
        "AND c.key IS DISTINCT FROM (SELECT o.key FROM access_token o WHERE o.id = %(token)s) "
        "AND NOT coalesce((SELECT l.closed FROM access_token l WHERE l.person = c.person AND l.key = c.key "
        "ORDER BY l.created_at DESC LIMIT 1), false))", {"uid": uid, "token": token}).fetchone()[0]


def mine(conn, uid: uuid.UUID, crystal: uuid.UUID, token=None) -> dict:
    """GET /api/v1/sync/keys: свои id, компьютеры, утверждения и открытые ключи. token — чьим токеном спросили: live
    считает другие."""
    items = statements(conn, uid, crystal)
    computers = []
    for key, id_, label, seen, signed, cancelled, join_signed in conn.execute(
            "SELECT key, id, label, first_seen, signed IS NOT NULL, cancelled, join_signed FROM computer_key "
            "WHERE person = %s ORDER BY first_seen, key", (uid,)).fetchall():
        row = {"key": key, "id": id_, "label": label, "seen": _iso(seen), "signed": signed,
               "cancelled": _iso(cancelled)}
        if join_signed is not None:
            row["join"] = join_signed
        computers.append(row)
    ids = {s["id"] for s in items} | {c["key"] for c in computers} | {c["id"] for c in computers}
    return {"ids": _ids_of(conn, uid, crystal), "computers": computers,
            "statements": [s["envelope"] for s in items], "public": publics(conn, ids),
            "live": _live(conn, uid, token), "keys_mark": mark(items, _asking(conn, uid))}


# --- сервер: кому верить ---

def _log(conn, action: str, *, actor, person, detail: dict) -> None:
    from . import team

    team._log(conn, action, actor=actor, person=person, detail=detail)


def _row(conn, uid, crystal, id_) -> tuple | None:
    return conn.execute("SELECT state, by, signed FROM person_key WHERE person = %s AND crystal = %s AND id = %s",
                        (uid, crystal, id_)).fetchone()


def _bound(conn, uid, crystal) -> str | None:
    row = conn.execute("SELECT id FROM person_key WHERE person = %s AND crystal = %s AND state = 'bound'",
                       (uid, crystal)).fetchone()
    return row[0] if row else None


def _set_state(conn, uid, crystal, id_, state: str, by: str) -> None:
    conn.execute("UPDATE person_key SET state = %s, by = %s, since = now() WHERE person = %s AND crystal = %s "
                 "AND id = %s AND state IS DISTINCT FROM %s", (state, by, uid, crystal, id_, state))


def _bind_people(conn, uid, id_, state: str) -> None:
    """bound зовёт people.own_id, barred — people.closed (часть «Люди»; функций ещё нет — ничего)."""
    try:
        from . import people
    except ImportError:
        return
    hook = getattr(people, "own_id" if state == "bound" else "closed", None)
    if hook is not None:
        hook(conn, uid, id_)


def _close_tokens(conn, uid, key: str | None = None, *, actor=None, keep=None) -> int:
    """Токены человека с этим ключом и все, что от них пошли (устройства по их приглашениям, токены для AI), —
    отозваны и closed; их неиспользованные коды удаляются (team._drop_issued). keep — токен самого запроса: компьютер,
    вошедший по ссылке с потерянного, себя не закрывает (токен с самим ключом закрывается всегда)."""
    from . import team

    if key is None:
        return 0
    ids = [r[0] for r in conn.execute("SELECT id FROM access_token WHERE person = %s AND key = %s "
                                      "AND revoked_at IS NULL", (uid, key)).fetchall()]
    grown = ids
    while grown:
        grown = [r[0] for r in conn.execute(
            "SELECT t.id FROM access_token t JOIN invitation i ON i.id = t.invitation WHERE i.by_token = ANY(%s) "
            "AND t.revoked_at IS NULL AND NOT t.id = ANY(%s)", (grown, ids)).fetchall() if r[0] != keep]
        ids += grown
    if not ids:
        return 0
    rows = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s, closed = true "
                        "WHERE id = ANY(%s) AND revoked_at IS NULL RETURNING id", (actor, ids)).fetchall()
    for (tid,) in rows:
        _log(conn, "token_revoke", actor=actor, person=uid, detail={"token": str(tid), "closed": True, "by": "key"})
    team._drop_issued(conn, ids, {uid})
    return len(rows)


def _computer(conn, uid, id_: str, key: str, *, label: str | None, computer_env: dict | None,
              join: dict | None = None) -> bool:
    """Компьютер человека: строка computer_key; новый — проверка пределов, журнал key_add. True — строка новая."""
    row = conn.execute("SELECT signed, cancelled, sig FROM computer_key WHERE id = %s AND key = %s",
                       (id_, key)).fetchone()
    if row is None:
        held = conn.execute("SELECT count(*), count(*) FILTER (WHERE first_seen > now() - interval '1 day') "
                            "FROM computer_key WHERE person = %s AND cancelled IS NULL", (uid,)).fetchone()
        if held[0] >= limits.COMPUTERS:
            raise KeysRefused(f"{held[0]} computers already: revoke one you do not use", code="too_many", status=429)
        if held[1] >= limits.COMPUTERS_A_DAY:
            raise KeysRefused(f"{held[1]} new computers today: try tomorrow", code="too_many", status=429)
        conn.execute("INSERT INTO computer_key (id, key, person, label, signed, sig, join_signed, join_sig) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                     (id_, key, uid, (label or None) and label[:200],
                      computer_env and computer_env["signed"],
                      computer_env and keys.unb64url(computer_env["sig"]),
                      join and join["signed"], join and keys.unb64url(join["sig"])))
        return True
    # проверенное утверждение заменяет и хранимое, чья подпись не сходится (записанное до проверки — лечится)
    if computer_env is not None and (row[0] is None
                                     or checked(conn, _envelope(row[0], row[2]), "computer") is None):
        conn.execute("UPDATE computer_key SET signed = %s, sig = %s, join_signed = NULL, join_sig = NULL "
                     "WHERE id = %s AND key = %s", (computer_env["signed"], keys.unb64url(computer_env["sig"]),
                                                    id_, key))
    return False


def present(conn, uid: uuid.UUID, proof: dict, how: str, *, crystal: uuid.UUID, actor=None,
            label: str | None = None, stolen: bool = False) -> str:
    """Предъявленный id: proof = {person, computer?, cancels?} — оболочки, уже проверенные `checked`. Отзывы — до
    решения. Возвращает состояние id после решения; barred — KeysRefused barred. Вызывать в транзакции."""
    if how not in HOWS:
        raise ValueError(f"how: {how!r}")
    for cancel in proof.get("cancels") or []:
        apply_cancel(conn, uid, cancel, actor=actor)
    person = _claim(proof["person"])
    id_, key = person["id"], person["key"]
    row = _row(conn, uid, crystal, id_)
    if row is not None and row[0] == "barred":
        raise KeysRefused("this id was declined here", code="barred", status=403)
    computer = proof.get("computer")
    sig = keys.unb64url(proof["person"]["sig"])
    if row is not None and row[0] in ("bound", "replaced"):
        if row[2] is None:
            conn.execute("UPDATE person_key SET signed = %s, sig = %s WHERE person = %s AND crystal = %s AND id = %s",
                         (proof["person"]["signed"], sig, uid, crystal, id_))
        if _computer(conn, uid, id_, key, label=label, computer_env=computer):
            _log(conn, "key_add", actor=actor, person=uid, detail={"id": id_, "key": key})
        return row[0]
    before = _bound(conn, uid, crystal)
    # «новый участник» с уже принятым здесь id — так не бывает: его новый id ждёт, как put
    state = "bound" if how in ("author", "device_admin") or (how == "invite" and before is None) else "waiting"
    if state == "bound" and how == "invite" and _held_by_another(conn, uid, crystal, id_):
        state = "waiting"                # repairs-net-2: another uid presented this id first; the administrator decides
    if state == "bound" and before is not None:   # раньше нового: принятый id у человека один (person_key_bound)
        _set_state(conn, uid, crystal, before, "barred", BY[how])
    if row is None:
        conn.execute("INSERT INTO person_key (person, crystal, id, state, by, stolen, signed, sig) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                     (uid, crystal, id_, state, BY[how], stolen, proof["person"]["signed"], sig))
    else:                                        # ждал — теперь по how
        conn.execute("UPDATE person_key SET signed = coalesce(signed, %s), sig = coalesce(sig, %s), "
                     "stolen = stolen OR %s WHERE person = %s AND crystal = %s AND id = %s",
                     (proof["person"]["signed"], sig, stolen, uid, crystal, id_))
        if state == "bound":
            _set_state(conn, uid, crystal, id_, "bound", BY[how])
    _computer(conn, uid, id_, key, label=label, computer_env=computer)
    if state == "bound":
        if before is not None:
            _bind_people(conn, uid, before, "barred")
            _log(conn, "key_replace", actor=actor, person=uid, detail={"from": before, "to": id_, "how": how})
        _bind_people(conn, uid, id_, "bound")
    return state


def apply_cancel(conn, uid: uuid.UUID, envelope: dict, *, actor=None, keep=None) -> bool:
    """Отзыв ключа компьютера: действует с меньшего из подписанного at и сейчас; токены этого ключа закрываются.
    Уже отозванный — как есть. True — отзыв новый."""
    claim = checked(conn, envelope, "cancel")
    if claim is None:
        raise KeysRefused("cancel: the signature does not fit", code="refused")
    id_, key = claim["id"], claim["key"]
    if conn.execute("SELECT 1 FROM person_key WHERE person = %s AND id = %s UNION ALL SELECT 1 FROM computer_key "
                    "WHERE person = %s AND key = %s LIMIT 1", (uid, id_, uid, key)).fetchone() is None:
        raise KeysRefused("cancel: neither the id nor the key is yours here", code="refused")
    at = _at(claim.get("at")) or _now()
    when = min(at, _now())
    row = conn.execute("SELECT cancelled FROM computer_key WHERE id = %s AND key = %s", (id_, key)).fetchone()
    if row is not None and row[0] is not None:
        return False
    if row is None:
        conn.execute("INSERT INTO computer_key (id, key, person, cancel_signed, cancel_sig, cancelled) "
                     "VALUES (%s, %s, %s, %s, %s, %s)", (id_, key, uid, envelope["signed"],
                                                        keys.unb64url(envelope["sig"]), when))
    else:
        conn.execute("UPDATE computer_key SET cancel_signed = %s, cancel_sig = %s, cancelled = %s "
                     "WHERE id = %s AND key = %s", (envelope["signed"], keys.unb64url(envelope["sig"]), when,
                                                    id_, key))
    _close_tokens(conn, uid, key, actor=actor, keep=keep)
    _log(conn, "key_cancel", actor=actor, person=uid, detail={"id": id_, "key": key})
    return True


def apply_replace(conn, uid: uuid.UUID, crystal: uuid.UUID, envelope: dict, *, actor=None) -> str:
    """Замена from → to. Сама — только если оба id здесь «знал» (own, accepted, bound, replaced) и from принят
    раньше to; никогда от barred, назад или второй другой заменой того же from. Иначе она ждёт администратора: to —
    waiting с этой заменой. Ответ: kept, same или refused."""
    claim = checked(conn, envelope, "replace")
    if claim is None or claim.get("uid") != str(uid):
        return "refused"
    old, new = claim["from"], claim["to"]
    rows = {r[0]: (r[1], r[2], r[3]) for r in conn.execute(
        "SELECT id, state, since, next_signed FROM person_key WHERE person = %s AND crystal = %s AND id = ANY(%s)",
        (uid, crystal, [old, new])).fetchall()}
    if old not in rows or rows[old][0] in ("barred", "waiting"):
        return "refused"
    if rows[old][2] is not None:
        return "same" if rows[old][2] == envelope["signed"] else "refused"
    conn.execute("UPDATE person_key SET next_id = %s, next_signed = %s, next_sig = %s, next_sig_to = %s "
                 "WHERE person = %s AND crystal = %s AND id = %s",
                 (new, envelope["signed"], keys.unb64url(envelope["sig"]), keys.unb64url(envelope["sig_to"]),
                  uid, crystal, old))
    if new in rows and rows[new][0] in KNEW and rows[old][0] in KNEW and rows[old][1] <= rows[new][1]:
        _set_state(conn, uid, crystal, old, "replaced", "replace")
        if rows[new][0] != "bound" and _bound(conn, uid, crystal) in (None, old):
            _set_state(conn, uid, crystal, new, "bound", "replace")
        _log(conn, "key_replace", actor=actor, person=uid, detail={"from": old, "to": new, "how": "replace"})
    elif new not in rows:
        conn.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'waiting', "
                     "'replace')", (uid, crystal, new))
    return "kept"


def token_how(conn, token_id: uuid.UUID, person: uuid.UUID) -> str:
    """Первое предъявление токена — это вход: how по приглашению, которым он вошёл. Ключ у токена уже был или
    приглашения нет (вошёл до обновления) — put."""
    row = conn.execute(
        "SELECT t.key, i.role, i.member, i.created_by, i.author FROM access_token t "
        "LEFT JOIN invitation i ON i.id = t.invitation WHERE t.id = %s", (token_id,)).fetchone()
    if row is None or row[0] is not None or (row[1] is None and row[2] is None):
        return "put"
    _, role, member, created_by, author = row
    if role is not None:
        return "author" if author is not None else "invite"
    return "device_own" if created_by == member == person else "device_admin"


def put(conn, principal, body: Any, *, crystal: uuid.UUID) -> dict:
    """PUT /api/v1/sync/keys токеном человека: {statements, public, stolen?} → {results, ids, keys_mark}. Отзывы — до
    всего прочего; person — только о uid своего токена; пишет access_token.key. Ничего не изменилось — ни одной
    строки sync_log (триггеры 0061 срабатывают на запись строки, код пишет только изменённое)."""
    from . import team

    if not isinstance(body, dict) or not isinstance(body.get("statements"), list) \
            or len(body["statements"]) > MAX_STATEMENTS:
        raise KeysRefused(f"statements: a list of up to {MAX_STATEMENTS}")
    uid = principal.person
    with conn.transaction():
        team._lock(conn)
        team._still(conn, None, principal.token_id)
        keep_public(conn, body.get("public"))
        envs = body["statements"]
        claims = [(e, keys.parse_signed(e.get("signed")) if isinstance(e, dict) else None) for e in envs]
        results: list[str] = ["refused"] * len(envs)
        before = server_mark(conn, uid, crystal)
        have = {s["envelope"]["signed"] for s in statements(conn, uid, crystal)}
        order = sorted(range(len(envs)), key=lambda i: KINDS.index((claims[i][1] or {}).get("what"))
                       if (claims[i][1] or {}).get("what") in KINDS else 9)
        computers = {(c.get("id"), c.get("key")): e for e, c in claims if c and c.get("what") == "computer"
                     and checked(conn, e, "computer") is not None}     # клиент шлёт computer каждого своего ключа
        how = token_how(conn, principal.token_id, uid)
        token_key = None
        for i in order:
            env, claim = envs[i], claims[i][1]
            what = (claim or {}).get("what")
            if what not in KINDS:
                continue
            if env.get("signed") in have:
                results[i] = "same"
                if what == "person" and claim.get("uid") == str(uid):
                    token_key = token_key or claim.get("key")
                continue
            try:
                if what == "cancel":
                    results[i] = "kept" if apply_cancel(conn, uid, env, actor=uid,
                                                         keep=principal.token_id) else "same"
                elif what == "person":
                    if claim.get("uid") != str(uid) or checked(conn, env, "person") is None:
                        continue
                    computer = computers.get((claim["id"], claim["key"]))
                    present(conn, uid, {"person": env, "computer": computer}, how, crystal=crystal, actor=uid,
                            label=_label(conn, principal.token_id), stolen=body.get("stolen") is True)
                    token_key = claim["key"]
                    how = "put"                          # только первое утверждение токена — вход
                    results[i] = "kept"
                elif what == "computer":
                    known_id = _row(conn, uid, crystal, claim["id"])
                    if known_id is None or checked(conn, env, "computer") is None:
                        continue
                    _computer(conn, uid, claim["id"], claim["key"], label=None, computer_env=env)
                    results[i] = "kept"
                elif what == "replace":
                    results[i] = apply_replace(conn, uid, crystal, env, actor=uid)
            except KeysRefused as e:
                if e.code == "too_many":
                    raise
                results[i] = "refused"
        if token_key is not None:
            conn.execute("UPDATE access_token SET key = %s WHERE id = %s AND key IS DISTINCT FROM %s",
                         (token_key, principal.token_id, token_key))
        after = server_mark(conn, uid, crystal)
    return {"results": results, "ids": _ids_of(conn, uid, crystal), "keys_mark": after, "changed": after != before}


def _label(conn, token_id) -> str | None:
    row = conn.execute("SELECT device FROM access_token WHERE id = %s", (token_id,)).fetchone()
    return row[0] if row else None


# --- сервер: администратор ---

def waiting(conn, crystal: uuid.UUID) -> dict:
    """GET /api/v1/team/ids: {waiting: [{uid, name, id, computer, since, first, stolen}], same: [{id, uids}]}.
    first — у человека нет принятого id: строка тихая и сама станет bound через ID_AUTO_DAYS дней."""
    rows = conn.execute(
        "SELECT k.person, p.name, k.id, k.seen, k.stolen, "
        "NOT EXISTS (SELECT 1 FROM person_key b WHERE b.person = k.person AND b.crystal = k.crystal "
        "AND b.state IN ('bound', 'replaced')), "
        "(SELECT c.label FROM computer_key c WHERE c.id = k.id AND c.person = k.person ORDER BY c.first_seen DESC "
        "LIMIT 1), k.by "
        "FROM person_key k LEFT JOIN person p ON p.uid = k.person WHERE k.crystal = %s AND k.state = 'waiting' "
        "ORDER BY k.seen, k.id", (crystal,)).fetchall()
    out = []
    for uid, name, id_, seen, stolen, first, label, by in rows:
        if by == "import":
            continue                                 # id из подборки строки администратору не даёт
        days = max(0, limits.ID_AUTO_DAYS - (_now() - seen).days) if first else None
        out.append({"uid": str(uid), "name": name, "id": id_, "shown": keys.shown(id_), "computer": label,
                    "since": _iso(seen), "first": first, "days": days, "stolen": stolen})
    same = [{"id": r[0], "uids": [str(u) for u in r[1]]} for r in conn.execute(
        "SELECT id, array_agg(DISTINCT person ORDER BY person) FROM person_key WHERE crystal = %s "
        "AND state IN ('bound', 'replaced') GROUP BY id HAVING count(DISTINCT person) > 1 ORDER BY id",
        (crystal,)).fetchall()]
    return {"waiting": out, "same": same}


def waiting_count(conn, crystal: uuid.UUID) -> dict:
    """team.ids в состоянии администратора: сколько строк ждут его (вторые id; первые — тихие) и последняя."""
    row = conn.execute(
        "SELECT count(*), max(k.seen) FROM person_key k WHERE k.crystal = %s AND k.state = 'waiting' "
        "AND k.by <> 'import' AND EXISTS (SELECT 1 FROM person_key b WHERE b.person = k.person "
        "AND b.crystal = k.crystal AND b.state IN ('bound', 'replaced'))", (crystal,)).fetchone()
    name = conn.execute(
        "SELECT p.name FROM person_key k LEFT JOIN person p ON p.uid = k.person WHERE k.crystal = %s "
        "AND k.state = 'waiting' AND k.by <> 'import' ORDER BY k.seen DESC LIMIT 1", (crystal,)).fetchone()
    return {"waiting": row[0], "last": _iso(row[1]), "name": name[0] if name else None}


def decide(conn, crystal: uuid.UUID, uid: uuid.UUID, id_: Any, accept: Any, *, actor: uuid.UUID) -> dict:
    """POST /api/v1/team/ids/{uid}: «Принять» — bound (прежний принятый — replaced, если о замене есть подпись, иначе
    barred), «Отклонить» — barred, токены этого id закрываются."""
    from . import team

    if not keys.valid_id(id_) or not isinstance(accept, bool):
        raise KeysRefused("id: an id and accept: true or false are required")
    with conn.transaction():
        team._lock(conn)
        row = _row(conn, uid, crystal, id_)
        if row is None or row[0] != "waiting":
            raise KeysRefused("this id is not waiting", code="not_found", status=404)
        if accept:
            before = _bound(conn, uid, crystal)
            if before is not None:
                signed = conn.execute("SELECT next_id FROM person_key WHERE person = %s AND crystal = %s AND id = %s",
                                      (uid, crystal, before)).fetchone()[0] == id_
                _set_state(conn, uid, crystal, before, "replaced" if signed else "barred", "admin")
                if not signed:
                    _bind_people(conn, uid, before, "barred")
            _set_state(conn, uid, crystal, id_, "bound", "admin")
            _bind_people(conn, uid, id_, "bound")
            _log(conn, "key_accept", actor=actor, person=uid, detail={"id": id_, "by": "admin"})
        else:
            _set_state(conn, uid, crystal, id_, "barred", "admin")
            _bind_people(conn, uid, id_, "barred")
            for (key,) in conn.execute("SELECT key FROM computer_key WHERE id = %s AND person = %s",
                                       (id_, uid)).fetchall():
                _close_tokens(conn, uid, key, actor=actor)
            _log(conn, "key_refuse", actor=actor, person=uid, detail={"id": id_})
    return waiting(conn, crystal)


def _held_by_another(conn, uid, crystal, id_) -> bool:
    """repairs-net-2: another uid already has this id in this crystal (not from a bundle, not declined)."""
    return conn.execute("SELECT 1 FROM person_key WHERE id = %s AND crystal = %s AND person <> %s AND by <> 'import' "
                        "AND state <> 'barred'", (id_, crystal, uid)).fetchone() is not None


def accept_by_time(conn, crystal: uuid.UUID) -> int:
    """Раз в час: waiting → bound, если прошло ID_AUTO_DAYS дней, принятого id у человека не было и другого не
    предъявили. Журнал key_accept с detail.by = time."""
    from . import team

    done = 0
    with conn.transaction():
        team._lock(conn)
        rows = conn.execute(
            "SELECT k.person, k.id FROM person_key k WHERE k.crystal = %s AND k.state = 'waiting' "
            "AND k.by <> 'import' AND k.seen < now() - make_interval(days => %s) "
            "AND NOT EXISTS (SELECT 1 FROM person_key o WHERE o.person = k.person AND o.crystal = k.crystal "
            "AND o.id <> k.id AND o.state IN ('waiting', 'bound', 'replaced', 'barred')) "
            "AND NOT EXISTS (SELECT 1 FROM person_key e WHERE e.id = k.id AND e.crystal = k.crystal "   # repairs-net-2
            "AND e.person <> k.person AND e.by <> 'import' AND e.state <> 'barred' AND e.seen < k.seen)",
            (crystal, limits.ID_AUTO_DAYS)).fetchall()
        for uid, id_ in rows:
            _set_state(conn, uid, crystal, id_, "bound", "time")
            _bind_people(conn, uid, id_, "bound")
            _log(conn, "key_accept", actor=None, person=uid, detail={"id": id_, "by": "time"})
            done += 1
    return done


def person_doc_keys(conn, uid: uuid.UUID, crystal: uuid.UUID) -> dict | None:
    """Поле keys документа person: принятые id (без waiting), их утверждения, заверенные ключи, отзывы и принятые
    замены; открытые ключи один раз. Ничего нет — None (документ как раньше)."""
    ids = [{"id": k["id"], "state": k["state"], "since": k["since"]} for k in known(conn, uid, crystal)
           if k["state"] in ("bound", "replaced", "barred")]
    if not ids:
        return None
    shown_ids = {k["id"] for k in ids}
    items = [s for s in statements(conn, uid, crystal) if s["id"] in shown_ids
             and (s["state"] != "computer" or _used_or_cancelled(conn, s))]
    signers = set(shown_ids)
    for s in items:
        claim = _claim(s["envelope"])
        signers |= {v for k, v in claim.items() if k in ("key", "to", "from") and isinstance(v, str)}
    return {"ids": ids, "statements": [s["envelope"] for s in items], "public": publics(conn, signers)}


def _used_or_cancelled(conn, item: dict) -> bool:
    """computer в документе — только ключа, подписавшего тексты или сверки кристалла (used), или отозванного."""
    claim = _claim(item["envelope"])
    row = conn.execute("SELECT used OR cancelled IS NOT NULL FROM computer_key WHERE id = %s AND key = %s",
                       (claim.get("id"), claim.get("key"))).fetchone()
    return bool(row and row[0])


def used(conn, id_: str, key: str) -> None:
    """Ключ подписал текст или сверку кристалла: его computer уйдёт участникам с документом person."""
    conn.execute("UPDATE computer_key SET used = true WHERE id = %s AND key = %s AND NOT used", (id_, key))


# --- копия: документ person от сервера ---

def take_person_keys(conn, uid: uuid.UUID, crystal: uuid.UUID, field: Any) -> None:
    """Поле keys документа person: каждое утверждение проверяется здесь; не сошлось — не хранится, прежнее
    остаётся. Состояния id — слово сервера для его кристалла (crystal, by = server)."""
    if not isinstance(field, dict):
        return
    try:
        keep_public(conn, field.get("public"))
    except KeysRefused:
        return
    states = {k.get("id"): k.get("state") for k in field.get("ids") or [] if isinstance(k, dict)}
    sinces = {k.get("id"): _at(k.get("since")) for k in field.get("ids") or [] if isinstance(k, dict)}
    for env in field.get("statements") or []:
        claim = keys.parse_signed(env.get("signed")) if isinstance(env, dict) else None
        what = (claim or {}).get("what")
        if what not in KINDS or checked(conn, env, what) is None:
            continue
        if what == "person" and states.get(claim["id"]) in ("bound", "replaced", "barred"):
            _take_id(conn, uid, crystal, claim, env, states[claim["id"]], since=sinces.get(claim["id"]))
        elif what == "computer":
            conn.execute("INSERT INTO computer_key (id, key, person, signed, sig) VALUES (%s, %s, %s, %s, %s) "
                         "ON CONFLICT (id, key) DO UPDATE SET signed = EXCLUDED.signed, sig = EXCLUDED.sig "
                         "WHERE computer_key.signed IS NULL",
                         (claim["id"], claim["key"], uid, env["signed"], keys.unb64url(env["sig"])))
        elif what == "cancel":
            when = min(_at(claim.get("at")) or _now(), _now())
            conn.execute("INSERT INTO computer_key (id, key, person, cancel_signed, cancel_sig, cancelled) "
                         "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (id, key) DO UPDATE SET "
                         "cancel_signed = EXCLUDED.cancel_signed, cancel_sig = EXCLUDED.cancel_sig, "
                         "cancelled = EXCLUDED.cancelled WHERE computer_key.cancelled IS NULL",
                         (claim["id"], claim["key"], uid, env["signed"], keys.unb64url(env["sig"]), when))
        elif what == "replace" and claim.get("uid") == str(uid):
            conn.execute("UPDATE person_key SET next_id = %s, next_signed = %s, next_sig = %s, next_sig_to = %s "
                         "WHERE person = %s AND crystal = %s AND id = %s AND next_signed IS NULL",
                         (claim["to"], env["signed"], keys.unb64url(env["sig"]), keys.unb64url(env["sig_to"]),
                          uid, crystal, claim["from"]))
    from . import text_signatures                  # net-11: пришёл computer — его строки с пустым fits проверяются
    text_signatures.recheck(conn, uid)


def _take_id(conn, uid, crystal, claim: dict, env: dict, state: str, *, since: datetime | None = None) -> None:
    signed_uid = claim.get("uid")
    sig = keys.unb64url(env["sig"])
    if signed_uid != str(uid):                     # утверждение о прежнем uid — в former
        conn.execute("UPDATE person_key SET former = former || %s WHERE person = %s AND crystal = %s AND id = %s "
                     "AND NOT former @> %s", (Jsonb([env]), uid, crystal, claim["id"], Jsonb([env])))
        return
    row = conn.execute("SELECT state, signed FROM person_key WHERE person = %s AND crystal = %s AND id = %s",
                       (uid, crystal, claim["id"])).fetchone()
    if row is None:
        if state == "bound":                       # уникальный bound на (person, crystal): прежний — replaced
            conn.execute("UPDATE person_key SET state = 'replaced', since = now() WHERE person = %s "
                         "AND crystal = %s AND state = 'bound'", (uid, crystal))
        # the server's since orders the rows inside its crystal (people.HOLDER_ORDER); seen stays the local time
        # this computer heard of the id, so a server cannot backdate it (repairs-net-0)
        when = min(since, _now()) if since is not None else _now()
        conn.execute("INSERT INTO person_key (person, crystal, id, state, by, signed, sig, since) "
                     "VALUES (%s, %s, %s, %s, 'server', %s, %s, %s)", (uid, crystal, claim["id"], state,
                                                                      env["signed"], sig, when))
    elif row[0] != state or row[1] is None:
        if state == "bound" and row[0] != "bound":
            conn.execute("UPDATE person_key SET state = 'replaced', since = now() WHERE person = %s "
                         "AND crystal = %s AND state = 'bound'", (uid, crystal))
        # people-1: the server's since (not later than now): a text first seen before the barring keeps no mark
        conn.execute("UPDATE person_key SET state = %s, since = CASE WHEN state = %s THEN since "
                     "ELSE least(coalesce(%s::timestamptz, now()), now()) END, "
                     "signed = coalesce(signed, %s), sig = coalesce(sig, %s) "
                     "WHERE person = %s AND crystal = %s AND id = %s",
                     (state, state, since, env["signed"], sig, uid, crystal, claim["id"]))


def proven(conn, uid: Any, crystal: uuid.UUID) -> tuple[str | None, bool]:
    """Принятый в этом кристалле id человека и доказан ли он здесь (a20): этот amemo услышал его первым (seen — здешнее
    время, сервер его не сдвинет) или дошёл до него от первого подписанными заменами. Иначе он — только слово сервера:
    _take_id верит и захваченному, поэтому для такого id ничего не подписывают (about.owner_to). Строка подборки ждёт
    решения и не считается; принятая потом сервером доказана, только пока других id у человека нет: собрать подборку
    может кто угодно."""
    rows = {id_: rest for id_, *rest in conn.execute(
        "SELECT id, state, CASE WHEN next_signed IS NOT NULL THEN next_id END, "
        "heard AND seen = min(seen) FILTER (WHERE heard) OVER () "
        "AND (by <> 'import' OR count(*) FILTER (WHERE heard) OVER () = 1) "
        "FROM (SELECT *, (by <> 'import' OR state <> 'waiting') AS heard FROM person_key "
        "WHERE person::text = %s AND crystal = %s) k", (str(uid), crystal)).fetchall()}
    ahead, reached = [id_ for id_, (_, _, first) in rows.items() if first], set()
    while ahead:
        id_ = ahead.pop()
        if id_ in rows and id_ not in reached and rows[id_][0] != "barred":
            reached.add(id_)
            ahead.append(rows[id_][1])
    bound = next((id_ for id_, (state, _, _) in rows.items() if state == "bound"), None)
    return bound, bound in reached


# --- подборка: keys.jsonl (net-11, часть 8) ---

def bundle_keys(conn, signers: Mapping[str, set[tuple[str, str]]]) -> list[dict]:
    """Строки keys.jsonl: по строке на человека {uid, keys: {ids, statements, public}} в форме поля keys документа
    person. Утверждения person подписавших id (и из former) о том uid, что стоит в подписи; computer и cancel
    подписавших ключей. Нечем подтвердить — строки нет."""
    out = []
    for uid in sorted(signers):
        pairs = signers[uid]
        ids = sorted({i for i, _ in pairs})
        found: dict[str, dict] = {}
        for signed, sig, former in conn.execute(
                "SELECT signed, sig, former FROM person_key WHERE id = ANY(%s) ORDER BY since, id", (ids,)).fetchall():
            envs = [_envelope(signed, sig)] if signed is not None else []
            envs += [{"signed": f["signed"], "sig": f["sig"]} for f in former or []
                     if isinstance(f, dict) and isinstance(f.get("signed"), str) and isinstance(f.get("sig"), str)]
            for env in envs:
                claim = _claim(env)
                if claim.get("what") == "person" and claim.get("uid") == uid and claim.get("id") in ids:
                    found.setdefault(env["signed"], env)
        for id_, key in sorted(pairs):
            row = conn.execute("SELECT signed, sig, cancel_signed, cancel_sig FROM computer_key WHERE id = %s "
                               "AND key = %s", (id_, key)).fetchone()
            if row is not None and row[0] is not None:
                found.setdefault(row[0], _envelope(row[0], row[1]))
            if row is not None and row[2] is not None and row[3] is not None:
                found.setdefault(row[2], _envelope(row[2], row[3]))
        if not found:
            continue
        signers_ = set(ids) | {k for _, k in pairs}
        out.append({"uid": uid, "keys": {"ids": [{"id": i} for i in ids], "statements": list(found.values()),
                                         "public": publics(conn, signers_)}})
    return out


def take_bundle_keys(conn, rows: Iterable[Any], crystal: uuid.UUID | None) -> set[tuple[str, str]]:
    """Импорт keys.jsonl: каждое утверждение проверяется здесь, как в документе person. computer и cancel хранятся;
    person даёт id `waiting`, `by: import` в кристалле импорта (сам не принимается). Возвращает пары (uid, id), которые
    подборка доказала верным утверждением person; битая строка пропускается."""
    proved: set[tuple[str, str]] = set()
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("keys"), dict):
            continue
        try:
            uid = uuid.UUID(str(row.get("uid")))
            keep_public(conn, row["keys"].get("public"))
        except (ValueError, KeysRefused):
            continue
        for env in row["keys"].get("statements") or []:
            claim = keys.parse_signed(env.get("signed")) if isinstance(env, dict) else None
            what = (claim or {}).get("what")
            if what not in ("person", "computer", "cancel") or checked(conn, env, what) is None:
                continue
            sig = keys.unb64url(env["sig"])
            if what == "person":
                if claim.get("uid") != str(uid):
                    continue
                proved.add((str(uid), claim["id"]))
                if crystal is not None:
                    conn.execute("INSERT INTO person_key (person, crystal, id, state, by, signed, sig) "
                                 "VALUES (%s, %s, %s, 'waiting', 'import', %s, %s) "
                                 "ON CONFLICT (person, crystal, id) DO NOTHING",
                                 (uid, crystal, claim["id"], env["signed"], sig))
            elif what == "computer":
                conn.execute("INSERT INTO computer_key (id, key, person, signed, sig) VALUES (%s, %s, %s, %s, %s) "
                             "ON CONFLICT (id, key) DO UPDATE SET signed = EXCLUDED.signed, sig = EXCLUDED.sig "
                             "WHERE computer_key.signed IS NULL", (claim["id"], claim["key"], uid, env["signed"], sig))
            else:
                when = min(_at(claim.get("at")) or _now(), _now())
                conn.execute("INSERT INTO computer_key (id, key, person, cancel_signed, cancel_sig, cancelled) "
                             "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (id, key) DO UPDATE SET "
                             "cancel_signed = EXCLUDED.cancel_signed, cancel_sig = EXCLUDED.cancel_sig, "
                             "cancelled = EXCLUDED.cancelled WHERE computer_key.cancelled IS NULL",
                             (claim["id"], claim["key"], uid, env["signed"], sig, when))
    return proved


def merge_adopt(conn, old: uuid.UUID, new: uuid.UUID) -> None:
    """identity.adopt: строки person_key прежнего uid переходят к новому; с тем же кристаллом и id сливаются,
    остаётся сильнейшее состояние. computer_key.person и revision_signature.person — значением."""
    for crystal, id_, state in conn.execute("SELECT crystal, id, state FROM person_key WHERE person = %s",
                                            (old,)).fetchall():
        other = conn.execute("SELECT state FROM person_key WHERE person = %s AND crystal IS NOT DISTINCT FROM %s "
                             "AND id = %s", (new, crystal, id_)).fetchone()
        if other is None:
            conn.execute("UPDATE person_key SET person = %s WHERE person = %s AND crystal IS NOT DISTINCT FROM %s "
                         "AND id = %s", (new, old, crystal, id_))
        else:
            best = min((state, other[0]), key=STRENGTH.index)
            conn.execute("DELETE FROM person_key WHERE person = %s AND crystal IS NOT DISTINCT FROM %s AND id = %s",
                         (old, crystal, id_))
            conn.execute("UPDATE person_key SET state = %s WHERE person = %s AND crystal IS NOT DISTINCT FROM %s "
                         "AND id = %s", (best, new, crystal, id_))
    conn.execute("UPDATE computer_key SET person = %s WHERE person = %s", (new, old))
    conn.execute("UPDATE revision_signature SET person = %s WHERE person = %s", (new, old))



# --- своя служба: предъявить ключ серверу с отметкой keys ---

HOME: list = [None]                 # папка состояния службы (Settings.state): без неё ключи не шлются


def set_home(state) -> None:
    HOME[0] = state


def _meta(conn, key: str):
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (key,)).fetchone()
    return row[0] if row else None


def _put_meta(conn, key: str, value) -> None:
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                 "EXCLUDED.value WHERE meta.value IS DISTINCT FROM EXCLUDED.value", (key, Jsonb(value)))


def asked_by(conn) -> dict[str, dict]:
    """The questions «Ваш id сделан …» that wait, by crystal. A crystal that is disconnected or whose exchange stopped
    has no say: nobody would ever take its question back, and it would refuse «Да» for ever (read-20 keys-5)."""
    from . import sync

    return {key.split(":", 1)[1]: value for key, value in conn.execute(
        "SELECT m.key, m.value FROM meta m WHERE m.key LIKE 'keys_ask:%%' AND NOT EXISTS (SELECT 1 FROM remote r "
        "WHERE 'keys_ask:' || r.crystal::text = m.key AND (r.token = '' OR r.sync_state = ANY(%s))) ORDER BY m.key",
        (list(sync.STOPPED),)).fetchall()}


def still_own(conn, uid: uuid.UUID, own: str | None, id_: str) -> list[str]:
    """Connected crystals where the present own id counts and id_ does not: never shown there, or declined. The first
    computer shows its new id to every server it knows, so such a crystal speaks against the one that asks (read-20
    keys-2, read-21 keys-3). It may also be one the first computer is not in: then the key itself decides, «Ввести»
    (keyfile.enter)."""
    from . import sync

    if own is None or own == id_:
        return []
    return [str(r[0]) for r in conn.execute(
        "SELECT p.crystal FROM person_key p JOIN remote r ON r.crystal = p.crystal WHERE p.person = %s AND p.id = %s "
        "AND p.state = 'bound' AND p.by = 'server' AND r.token <> '' AND coalesce(r.sync_state, '') <> ALL(%s) "
        "AND NOT EXISTS (SELECT 1 FROM person_key o WHERE o.person = p.person AND o.crystal = p.crystal "
        "AND o.id = %s AND o.state IN ('waiting', 'bound')) ORDER BY p.crystal",
        (uid, own, list(sync.STOPPED), id_)).fetchall()]


def _owner(conn, remote) -> uuid.UUID | None:
    """uid человека этого компьютера, под которым его знает сервер (тот же, что в своём Профиле)."""
    row = conn.execute("SELECT p.uid FROM remote r JOIN person p ON p.uid = r.member WHERE r.id = %s "
                       "AND p.agent IS NOT NULL", (remote.id,)).fetchone()
    return row[0] if row else None


def own_statements(conn, state, uid: uuid.UUID) -> tuple[list[dict], dict]:
    """Мои утверждения для сервера: person (uid — это id, ключом этого компьютера), computer (ключом человека, когда
    секрет открыт), все мои отзывы и замены. Подписанное раз хранится: тот же текст — тот же расклад."""
    from . import keyfile

    doc = keyfile.read(state)
    own = keyfile._own(conn)
    if doc is None or own is None or own[1] != uid:
        return [], {}
    id_ = own[0]
    computer = keys.derive(keyfile._bytes(doc["computer"]["secret"], keyfile.COMPUTER_SECRET), "computer")
    key = computer.id()
    conn.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s) ON CONFLICT (id) DO NOTHING",
                 (key, keys.SET, computer.public()))
    items: list[dict] = []
    row = conn.execute("SELECT signed, sig FROM person_key WHERE state = 'own'").fetchone()
    claim = keys.parse_signed(row[0]) if row and row[0] else None
    if not claim or claim.get("uid") != str(uid) or claim.get("id") != id_ or claim.get("key") != key:
        env = keys.sign_claim(computer, {"what": "person", "at": _iso(_now()), "uid": str(uid), "id": id_,
                                         "key": key})
        conn.execute("UPDATE person_key SET signed = %s, sig = %s WHERE state = 'own'",
                     (env["signed"], keys.unb64url(env["sig"])))
    else:
        env = _envelope(row[0], row[1])
    items.append(env)
    person = doc.get("person") if doc.get("base") == keyfile._base(conn) else None
    # каждый заверенный этим id компьютер, не только этот: «Да» на «Ноутбук ваш?» уходит на серверы отсюда
    vouched_here = conn.execute("SELECT key, signed, sig FROM computer_key WHERE id = %s AND signed IS NOT NULL "
                                "AND cancelled IS NULL ORDER BY key", (id_,)).fetchall()
    for _key, vsigned, vsig in vouched_here:
        items.append(_envelope(vsigned, vsig))
    if not any(k == key for k, _s, _g in vouched_here) and person is not None and person.get("state") == "open" \
            and person.get("id") == id_:
        items.append(vouch_this(conn, uid, keyfile._bytes(person["secret"], keyfile.PERSON_SECRET), computer))
    mine = [r[0] for r in conn.execute("SELECT id FROM person_key WHERE person = %s AND crystal IS NULL",
                                       (uid,)).fetchall()]
    for csigned, csig in conn.execute("SELECT cancel_signed, cancel_sig FROM computer_key WHERE id = ANY(%s) "
                                      "AND cancel_signed IS NOT NULL ORDER BY key", (mine,)).fetchall():
        items.append(_envelope(csigned, csig))
    for nsigned, nsig, nsig_to in conn.execute(
            "SELECT next_signed, next_sig, next_sig_to FROM person_key WHERE person = %s AND crystal IS NULL "
            "AND next_signed IS NOT NULL ORDER BY id", (uid,)).fetchall():
        items.append(_envelope(nsigned, nsig, nsig_to))
    ids = set(mine) | {key}
    for e in items:
        c = _claim(e)
        ids |= {c.get(k) for k in ("id", "key", "to", "from") if isinstance(c.get(k), str)}
    return items, publics(conn, ids)


def vouch_this(conn, uid: uuid.UUID, secret: bytes, computer) -> dict:
    """The person's secret is open for one action: sign `computer` for the key of this computer and keep it. Then the
    login by key works after the key is locked again (a key file entered on a new computer, «Сохранить»):
    own_statements sends every stored signed `computer` of this id."""
    pair = keys.derive(secret, "identity")
    env = keys.sign_claim(pair, {"what": "computer", "at": _iso(_now()), "id": pair.id(), "key": computer.id()})
    conn.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s) ON CONFLICT (id) DO NOTHING",
                 (computer.id(), keys.SET, computer.public()))
    conn.execute("INSERT INTO computer_key (id, key, person, signed, sig) VALUES (%s, %s, %s, %s, %s) "
                 "ON CONFLICT (id, key) DO UPDATE SET signed = EXCLUDED.signed, sig = EXCLUDED.sig",
                 (pair.id(), computer.id(), uid, env["signed"], keys.unb64url(env["sig"])))
    return env


def send(conn, remote, transport, server_state: dict) -> dict | None:
    """Обмен с сервером с отметкой keys: свой расклад сверен с keys_mark сервера; не совпал — GET /sync/keys, затем
    PUT того, чего там нет. Своего ключа нет: сервер уже знает id этого uid — не делаем (вопрос «Ваш id сделан …»),
    иначе — и когда заверить этот компьютер больше некому (_lost) — ключ человека делается сам. Ключ, о котором ещё
    никто не знает (keyfile.loose), ждёт того же вопроса: второго id сервер не получает. Все id там отклонены —
    спросить не о чем, и такой ключ уходит ждать администратора. Сбой обмен не останавливает: ключи уйдут следующим."""
    from . import keyfile

    state = HOME[0]
    if state is None or "keys" not in (server_state.get("features") or []) \
            or keys.SET not in (server_state.get("key_sets") or []) or not keyfile.works():
        return None
    uid = _owner(conn, remote)
    if uid is None:
        return None
    try:
        return _send(conn, remote, transport, server_state, state, uid)
    except (keyfile.KeyfileError, KeysRefused, OSError) as e:
        import logging
        logging.getLogger("amemo.keys").info("keys for %s are not sent: %s", remote.name, e)
        return None


def _call(transport, method: str, path: str, body=None, params=None, *, silent: bool = True) -> dict | None:
    """Ответ сервера; None — он отказал или его нет на связи (silent=False — тогда TransportError)."""
    from .sync import TransportError

    try:
        answer = transport.request(method, path, json_body=body) if body is not None \
            else transport.request(method, path, params=params) if params \
            else transport.request(method, path)
    except TransportError:
        if not silent:
            raise
        return None
    if answer.status != 200:
        return None
    return answer.json()


def _send(conn, remote, transport, server_state: dict, state, uid: uuid.UUID) -> dict | None:
    from . import keyfile

    crystal = remote.crystal
    sent_key = f"keys_sent:{crystal}"
    own, got = keyfile._own(conn), None
    if own is None or keyfile.loose(conn) is not None:
        got = _call(transport, "GET", "/api/v1/sync/keys")
        if got is None:
            return None
        named = [i.get("id") for i in got.get("ids") or []]
        id_, label = _asked(got)
        # only declined ids there: with a key here there is nothing to say «Да» to, it goes and waits for the
        # administrator
        if named and (own is None or (id_ is not None and own[0] not in named)) \
                and not _lost(conn, state, uid, crystal, got):
            with conn.transaction():
                _take_mine(conn, uid, crystal, got)
                _put_meta(conn, f"keys_ask:{crystal}", {"ids": named, "id": id_, "computers": [label]})
            return {"made": False, "ask": True}
        # the server names no id to ask about, but another one does, or the link of the first computer did
        # (pair._take_id): the question waits, no second key is made or shown by itself (read-21 keys-2). To a key
        # here a question without an id is none, and so is the one about an id this server has declined since
        if id_ is None and any(own is None or (q.get("id") and (c != str(crystal) or q["id"] not in named))
                               for c, q in asked_by(conn).items()):
            return {"made": False, "ask": True}
        if own is None:
            keyfile.make(conn, state, uid)
    with conn.transaction():
        items, pub = own_statements(conn, state, uid)
    if not items:
        return None
    local = mark({"envelope": e, "state": "mine"} for e in items)
    held = _meta(conn, sent_key) or {}
    # новый токен (подключились снова) получает ключ только с PUT утверждения person: тот же расклад его не шлёт
    token = conn.execute("SELECT token_id FROM remote WHERE id = %s", (remote.id,)).fetchone()
    token = str(token[0]) if token and token[0] else None
    if held.get("local") == local and held.get("server") == server_state.get("keys_mark") \
            and held.get("token") == token:
        return {"sent": 0}
    got = got or _call(transport, "GET", "/api/v1/sync/keys")
    if got is None:
        return None
    # an id without its secret here (absent) and a new key on the computer that held it: the question comes again
    # with the new id, otherwise this computer would sign with a declined id for ever (read-18 keys-4)
    if (keyfile._ours(conn, keyfile.read(state)) or {}).get("state") == "absent" \
            and (now := moved_on(got.get("ids"), keyfile._own(conn)[0])) is not None:
        with conn.transaction():
            _take_mine(conn, uid, crystal, got)
            _put_meta(conn, f"keys_ask:{crystal}", {"ids": [i.get("id") for i in got["ids"]], "id": now,
                                                     "computers": [_asked(got)[1]]})
            _put_meta(conn, sent_key, {"local": local, "server": got.get("keys_mark"), "token": token})
        return {"sent": 0, "ask": True}
    theirs = {e.get("signed") for e in got.get("statements") or [] if isinstance(e, dict)}
    missing = [e for e in items if e["signed"] not in theirs]
    if not missing and held.get("token") != token:
        missing = items[:1]                       # person: сервер ответит same и запишет ключ этому токену
    server_mark_now = got.get("keys_mark")
    if missing:
        stolen = conn.execute("SELECT 1 FROM person_key WHERE person = %s AND crystal IS NULL AND stolen",
                              (uid,)).fetchone() is not None
        body = {"statements": missing, "public": pub}
        if stolen:
            body["stolen"] = True
        done = _call(transport, "PUT", "/api/v1/sync/keys", body)
        if done is None:
            return None
        got = _call(transport, "GET", "/api/v1/sync/keys") or got
        server_mark_now = got.get("keys_mark", done.get("keys_mark"))
    with conn.transaction():
        _take_mine(conn, uid, crystal, got)
        _put_meta(conn, sent_key, {"local": local, "server": server_mark_now, "token": token})
        conn.execute("DELETE FROM meta WHERE key = %s", (f"keys_ask:{crystal}",))
    return {"sent": len(missing)}


def moved_on(ids, own: str) -> str | None:
    """The id a server has accepted in place of own: own is declined or replaced there and another one is bound
    («Новый ключ» on the first computer). None — nothing has changed for own."""
    states = {i["id"]: i.get("state") for i in ids or [] if isinstance(i, dict) and keys.valid_id(i.get("id"))}
    if states.get(own) not in ("barred", "replaced"):
        return None
    return next((id_ for id_, state in states.items() if state == "bound"), None)


def _asked(got: dict) -> tuple[str | None, str | None]:
    """О каком id спросить «Это вы?» и как назвать компьютер, где он сделан: принятый сервером id, иначе ждущий
    (отклонённый и заменённый не называются). Компьютер — первый заверенный этим id, иначе первый с именем."""
    ids = [i for i in got.get("ids") or [] if isinstance(i, dict) and keys.valid_id(i.get("id"))]
    id_ = next((i["id"] for state in ("bound", "waiting") for i in ids if i.get("state") == state), None)
    named = [c for c in got.get("computers") or [] if isinstance(c, dict) and isinstance(c.get("label"), str)]
    first = [c for c in named if c.get("id") == id_ and c.get("signed") and not c.get("cancelled")]
    return id_, next((c["label"] for c in [*first, *named]), None)


def _lost(conn, state, uid: uuid.UUID, crystal: uuid.UUID, got: dict) -> bool:
    """«Потеряно всё»: у принятого id не осталось ни одного компьютера с доступом (live 0 — администратор закрыл
    прежние), и другой сервер о ключе не спрашивает. Сервер старше live не отдаёт — тогда вопрос, как раньше."""
    from . import keyfile

    if got.get("live") != 0 or isinstance(got.get("live"), bool) \
            or not any(isinstance(i, dict) and i.get("state") == "bound" for i in got["ids"]):
        return False
    return not (asked_by(conn).keys() - {str(crystal)}) \
        and (keyfile.settle(conn, state, uid)["state"] == "none" or keyfile.loose(conn) is not None)


def _take_mine(conn, uid: uuid.UUID, crystal: uuid.UUID, got: dict) -> None:
    """Что сервер знает обо мне: состояния моих id в его кристалле (by = server, также waiting) и мои компьютеры с
    их именами. Утверждения computer и cancel проверяются здесь; не сошлось — не хранится."""
    try:
        keep_public(conn, got.get("public"))
    except KeysRefused:
        return
    seen = set()
    for item in got.get("ids") or []:
        id_, state = (item or {}).get("id"), (item or {}).get("state")
        if not keys.valid_id(id_) or state not in ("waiting", "bound", "replaced", "barred"):
            continue
        seen.add(id_)
        if state == "bound":
            conn.execute("UPDATE person_key SET state = 'replaced', since = now() WHERE person = %s AND crystal = %s "
                         "AND state = 'bound' AND id <> %s", (uid, crystal, id_))
        when = min(_at(item.get("since")) or _now(), _now())        # people-1: the server's since
        conn.execute("INSERT INTO person_key (person, crystal, id, state, by, since) VALUES (%s, %s, %s, %s, "
                     "'server', %s) ON CONFLICT (person, crystal, id) DO UPDATE SET state = EXCLUDED.state, "
                     "since = EXCLUDED.since WHERE person_key.state IS DISTINCT FROM EXCLUDED.state",
                     (uid, crystal, id_, state, when))
    for env in got.get("statements") or []:
        claim = keys.parse_signed(env.get("signed")) if isinstance(env, dict) else None
        what = (claim or {}).get("what")
        if what not in ("computer", "cancel") or checked(conn, env, what) is None:
            continue
        take_person_keys(conn, uid, crystal, {"statements": [env]})
    for c in got.get("computers") or []:
        if not isinstance(c, dict) or not keys.valid_id(c.get("key")) or not keys.valid_id(c.get("id")):
            continue
        label = c.get("label") if isinstance(c.get("label"), str) else None
        conn.execute("INSERT INTO computer_key (id, key, person, label) VALUES (%s, %s, %s, %s) "
                     "ON CONFLICT (id, key) DO UPDATE SET label = coalesce(computer_key.label, EXCLUDED.label), "
                     "person = coalesce(computer_key.person, EXCLUDED.person)",
                     (c["id"], c["key"], uid, label and label[:200]))


# --- своя служба: строка «Компьютеры», «Отозвать», «Ноутбук ваш?» ---

def _crystal_names(conn) -> dict:
    return {r[0]: r[1] for r in conn.execute("SELECT crystal, name FROM remote WHERE crystal IS NOT NULL").fetchall()}


def this_key(state) -> str | None:
    from . import keyfile

    doc = keyfile.read(state) if state is not None else None
    return doc["computer"]["id"] if doc else None


def _shown(key: str) -> str:
    return keys.shown(key) if keys.valid_id(key) else key[:24]


def computers(conn, state, uid: uuid.UUID, own_id: str | None) -> dict:
    """Поля waiting, computers и asks GET /identity. Строка на ключ компьютера: этот, другие, «ваш?» (не заверен),
    отозван (с подписью — дата; без — «Доступ закрыт»), с кристаллами, где доступ ещё закрывается."""
    from . import keyfile

    names = _crystal_names(conn)
    waiting = [{"crystal": str(r[0]), "name": names.get(r[0])} for r in conn.execute(
        "SELECT crystal FROM person_key WHERE person = %s AND id = %s AND state = 'waiting' AND crystal IS NOT NULL "
        "ORDER BY crystal", (uid, own_id)).fetchall()] if own_id else []
    doc = keyfile.read(state) if state is not None else None
    mine = doc["computer"]["id"] if doc else None
    kept = (keyfile._ours(conn, doc) or {}).get("state")        # чем здесь можно подписать: open или locked
    rows = []
    if mine is not None:
        label = conn.execute("SELECT label FROM computer_key WHERE key = %s AND label IS NOT NULL LIMIT 1",
                             (mine,)).fetchone()
        rows.append({"key": mine, "shown": _shown(mine), "label": label[0] if label else _hostname(), "this": True,
                     "since": doc["computer"].get("made"), "state": "this"})
    ids = [r[0] for r in conn.execute("SELECT id FROM person_key WHERE person = %s AND crystal IS NULL",
                                      (uid,)).fetchall()]
    # one computer may stand under several ids («Новый ключ»): the row under the present id decides — unsigned there
    # means «Ноутбук ваш?» again (read-20 keys-1), also for one closed under a former id: a revocation belongs to the
    # pair of id and key (read-21 keys-1)
    for key, id_, label, first, signed, cancelled, csigned, closing in conn.execute(
            "SELECT * FROM (SELECT DISTINCT ON (key) key, id, coalesce(label, max(label) OVER same) AS label, "
            "min(first_seen) OVER same AS first, signed IS NOT NULL AS signed, cancelled, "
            "cancel_signed IS NOT NULL AS csigned, closing "
            "FROM computer_key WHERE (person = %s OR id = ANY(%s)) AND key <> %s WINDOW same AS (PARTITION BY key) "
            "ORDER BY key, (id IS NOT DISTINCT FROM %s) DESC, (cancelled IS NOT NULL OR closing IS NOT NULL) DESC, "
            "first_seen) c ORDER BY first, key", (uid, ids, mine or "", own_id)).fetchall():
        if cancelled is not None:
            state_ = "revoked" if csigned else "closed"
        elif closing is not None:
            state_ = "closed"                     # отозван без подписи; кристаллы closing ещё ждут связи
        elif not signed and id_ == own_id and kept in ("open", "locked"):
            state_ = "ask"                        # у absent подписать нечем: ответит компьютер, где ключ
        else:
            state_ = "other"
        rows.append({"key": key, "shown": _shown(key), "label": label, "this": False, "since": _iso(first),
                     "state": state_,
                     "revoked": _iso(cancelled), "waiting": [names.get(c) or str(c) for c in closing or []]})
    if own_id is not None and mine is not None and kept != "open" and not vouched(conn, own_id, mine):
        signed_by = _signed_by(conn, own_id)
        first = next((r["label"] for r in rows if r["state"] == "other" and r["key"] in signed_by and r["label"]), None)
        if first is not None:                        # открытый секрет подпишет себя сам, а этот ждёт «Ноутбук ваш?»
            rows[0]["waits_for"] = first
    # есть свой id — вопрос «Это вы?» уже отвечен; id без секрета (absent) — сервер принял другой вместо него (_send);
    # о своём ключе ещё никто не знает (keyfile.loose) — «Да» его сменит
    asks = []
    called = {str(crystal): name for crystal, name in names.items()}
    against = {}                                     # they name the present id: with them «Да» is not offered
    asked = asked_by(conn)
    open_ = own_id is None or kept == "absent" or (asked and keyfile.loose(conn) == own_id)
    for crystal, value in asked.items() if open_ else []:
        id_ = value.get("id") if keys.valid_id(value.get("id")) else None
        # an id from a pasted link was named by no crystal: none stands beside it (read-21 keys-4)
        asks.append({"kind": "made_on", "crystal": crystal,
                     "crystal_name": None if value.get("link") else called.get(crystal),
                     "name": (value.get("computers") or [None])[0], "id": id_, "shown": id_ and keys.shown(id_)})
        if id_ is not None:
            against |= dict.fromkeys(still_own(conn, uid, own_id, id_))
    asks += [{"kind": "made_on", "crystal": crystal, "crystal_name": called.get(crystal), "name": None,
              "id": own_id, "shown": keys.shown(own_id)} for crystal in against]
    return {"waiting": waiting, "computers": rows, "asks": asks}


def _signed_by(conn, id_: str) -> set[str]:
    """Ключи компьютеров, заверенные этим id и не отозванные."""
    return {r[0] for r in conn.execute("SELECT key FROM computer_key WHERE id = %s AND signed IS NOT NULL "
                                       "AND cancelled IS NULL", (id_,)).fetchall()}


def answer(conn, state, uid: uuid.UUID, crystal: Any, id_: Any, transports: dict | None = None) -> None:
    """«Ваш id сделан на «Ноутбуке». Это вы?» — «Да»: тот id, что показан в вопросе этого кристалла, становится id
    этого компьютера без секрета (keyfile.take), и ключ компьютера уходит на серверы неподписанным. Ничего другого
    сервер о id сказать не может: вопрос изменился, пока окно было открыто, — changed. То же, когда другой кристалл
    называет другой id: какой из них свой, знает только ключ («Ввести»)."""
    from . import keyfile

    asked = asked_by(conn)
    held = asked.get(crystal) if isinstance(crystal, str) else None
    if held is None or not keys.valid_id(held.get("id")):
        raise KeysRefused("no server asks about an id here", code="not_found", status=404)
    if id_ != held["id"]:
        raise KeysRefused("the server names another id now: look again", code="changed", status=409)
    if any(value.get("id") not in (None, id_) for value in asked.values()) \
            or still_own(conn, uid, (keyfile._own(conn) or (None,))[0], id_):
        raise KeysRefused("another crystal names another id of yours: enter the key", code="changed", status=409)
    keyfile.take(conn, state, uid, id_)
    _push_all(conn, transports)


def _hostname() -> str:
    import socket

    return socket.gethostname()[:60] or "amemo"


def _remotes(conn) -> list:
    from . import sync

    rows = conn.execute("SELECT name FROM remote WHERE crystal IS NOT NULL ORDER BY name").fetchall()
    return [sync.get(conn, name) for (name,) in rows]


def _way(conn, remote):
    """Транспорт нажатия человека: сервер, который молчит, ждут KEYS_WAIT, а не срок обмена. Недошедшее уйдёт со
    следующим обменом или по «Повторить»."""
    from . import sync

    return sync.within(sync.transport_for(conn, remote.name), limits.KEYS_WAIT)


def _at_once(ask: Callable[[Any], Any], remotes: list) -> list[tuple[Any, Any]]:
    """(кристалл, ask(кристалл)) в порядке remotes. Серверы спрошены разом: человек у кнопки ждёт самый медленный из
    них, а не их сумму. Соединение с базой у потоков общее, запросы к нему psycopg ставит в очередь; транзакцию ask не
    открывает: в неё попали бы и запросы соседа."""
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=max(1, min(limits.KEYS_AT_ONCE, len(remotes)))) as pool:
        return list(zip(remotes, pool.map(ask, remotes)))


def _revocation_confirmed(answer: Any, picked: set[str]) -> bool:
    """POST возвращает по одному TeamToken на каждый запрошенный id, в порядке создания.
    Отзыв подтверждает revoked_at. Поле closed говорит, кто закрыл доступ, и может отсутствовать."""
    if not isinstance(answer, dict) or type(answer.get("invitations_deleted")) is not int:
        return False
    tokens = answer.get("tokens")
    if not isinstance(tokens, list):
        return False
    remaining = picked.copy()
    for token in tokens:
        if not isinstance(token, dict) or any(not isinstance(token.get(k), str) for k in ("id", "person", "device")):
            return False
        if token["id"] not in remaining or _at(token.get("revoked_at")) is None:
            return False
        try:
            uuid.UUID(token["id"])
            uuid.UUID(token["person"])
        except ValueError:
            return False
        if (_at(token.get("created_at")) is None or "last_used_at" not in token
                or (token["last_used_at"] is not None and _at(token["last_used_at"]) is None)):
            return False
        remaining.remove(token["id"])
    return not remaining


def _close_there(conn, remote, key: str, transport=None) -> bool | str:
    """Токены ключа key на сервере кристалла и все, что от них пошли (via), — POST /team/tokens/revoke. True —
    закрыто (или закрывать нечего), False — нет подтверждения, "unknown" — у меня там остались токены без ключа
    (сервер 0.1.0a18 ключей не отдаёт, токен после нового подключения ещё не получил ключ): чей он, не узнать —
    «закройте там». Нет связи — TransportError. transport не дан — нажатие человека (_way)."""
    transport = transport or _way(conn, remote)
    got = _call(transport, "GET", "/api/v1/team/tokens", silent=False)
    if not isinstance(got, dict) or not isinstance(got.get("tokens"), list):
        return False
    tokens = [t for t in got["tokens"] if not t.get("revoked_at") and not t.get("current")]
    picked = {t["id"] for t in tokens if t.get("key") == key}
    grew = True
    while grew:
        more = {t["id"] for t in tokens if t.get("via") in picked} - picked
        grew = bool(more)
        picked |= more
    me = _owner(conn, remote)
    unknown = any(t["id"] not in picked and t.get("key") is None and not t.get("agent")
                  and (me is None or t.get("person") == str(me)) for t in tokens)
    if picked:
        answer = _call(transport, "POST", "/api/v1/team/tokens/revoke", {"tokens": sorted(picked)}, silent=False)
        if not _revocation_confirmed(answer, picked):
            return False
    return "unknown" if unknown else True


def _begin_closing(conn, key: str, crystal) -> tuple[str, str]:
    """Метка последней попытки общая у всех экземпляров службы и не зависит от смены номера человека.
    Пишется до сети в короткой транзакции. После обрыва следующая попытка просто заменит метку."""
    name, attempt = f"keys_closing:{key}:{crystal}", str(uuid.uuid4())
    _put_meta(conn, name, attempt)
    return name, attempt


def _still_closing(conn, key: str, crystal) -> bool | None:
    """Есть ли ожидание этой пары. Нет подключения или строки отзыва — нет и подтверждения."""
    return conn.execute(
        "SELECT bool_or(%s::uuid = ANY(closing)) FROM computer_key WHERE key = %s AND closing IS NOT NULL "
        "AND EXISTS (SELECT 1 FROM remote WHERE crystal = %s AND sync_state IS DISTINCT FROM 'detached')",
        (crystal, key, crystal)).fetchone()[0]


def _finish_closing(conn, key: str, crystal, mark: tuple[str, str], done: bool | str) -> str:
    """Забрать свою метку и применить результат одним действием. Более новая попытка, даже неудачная,
    лишает старый ответ силы. Серверы и ключи независимы."""
    name, attempt = mark
    with conn.transaction():
        if conn.execute("DELETE FROM meta WHERE key = %s AND value = %s RETURNING 1",
                        (name, Jsonb(attempt))).fetchone() is None:
            pending = _still_closing(conn, key, crystal)
            if pending is None:
                return "unknown"
            if not pending:
                return "closed"
        elif done is True:
            # Уходит только этот кристалл. Под новым номером могла появиться строка без отзыва (closing IS NULL).
            conn.execute("UPDATE computer_key SET closing = array_remove(closing, %s::uuid) WHERE key = %s "
                         "AND closing IS NOT NULL", (crystal, key))
            return "closed"
    return "unknown" if done == "unknown" else "waiting"


def revoke(conn, state, uid: uuid.UUID, key: Any, *, secret: bytes | None = None,
           transports: dict | None = None) -> dict:
    """«Отозвать»: сразу и без секрета — токены этого ключа на каждом подключённом сервере (без связи кристалл
    остаётся в computer_key.closing, закрытие повторяет каждый обмен); с секретом — подписан cancel, он уходит на все
    серверы. Решение человека записано до первого запроса: amemo, закрытый посреди, доведёт его следующим обменом.
    «Повторить» — тот же вызов без секрета: у кристалла «кратко» обмена нет; подписанный раньше cancel уходит снова.
    Итог по кристаллам и что сказать после: ключ сохраняли файлом — «Пароль простой?», нет — «Ключ был открыт»."""
    from . import keyfile
    from .sync import TransportError

    if not keys.valid_id(key) or key == this_key(state):
        raise KeysRefused("key: the id of another computer is required")
    own = keyfile._own(conn)
    # без своего ключа (второй компьютер, подключённый до обновления) доступ закрывается всё равно: ключ нужен
    # только подписи cancel
    if own is None and secret is not None:
        raise KeysRefused("there is no key here", code="no_key", status=409)
    own_id = own[0] if own is not None else None
    row = conn.execute("SELECT id FROM computer_key WHERE key = %s AND (person = %s OR id = %s) LIMIT 1",
                       (key, uid, own_id)).fetchone()
    if row is None:
        raise KeysRefused("no such computer", code="not_found", status=404)
    pair = keys.derive(secret, "identity") if secret is not None else None
    if pair is not None and pair.id() != own_id:
        raise KeysRefused("this is not your key here", code="not_own")
    remotes = _remotes(conn)
    connected = [r.crystal for r in remotes if r.state != "detached"]
    with conn.transaction():
        # Как и при записи ответа, сначала метки, затем строки компьютера. Порядок не зависит от имён серверов.
        marks = {c: _begin_closing(conn, key, c) for c in sorted(connected)}
        if pair is not None:
            env = keys.sign_claim(pair, {"what": "cancel", "at": _iso(_now()), "id": own_id, "key": key})
            conn.execute("INSERT INTO computer_key (id, key, person, cancel_signed, cancel_sig, cancelled) "
                         "VALUES (%s, %s, %s, %s, %s, now()) ON CONFLICT (id, key) DO UPDATE SET "
                         "cancel_signed = EXCLUDED.cancel_signed, cancel_sig = EXCLUDED.cancel_sig, "
                         "cancelled = coalesce(computer_key.cancelled, now())",
                         (own_id, key, uid, env["signed"], keys.unb64url(env["sig"])))
        # После смены номера подпись могла только что создать строку, которую покажет GET /identity.
        # Ожидание нужно и ей. Отключённый здесь сервер не ждёт: своего токена там нет, повтор не поможет.
        conn.execute("UPDATE computer_key SET closing = %s WHERE key = %s", (connected, key))
        sent = conn.execute("SELECT 1 FROM computer_key WHERE key = %s AND cancel_signed IS NOT NULL",
                            (key,)).fetchone() is not None

    def close(remote) -> tuple[bool | str, bool]:
        """Что вышло в кристалле (_close_there) и молчал ли его сервер."""
        if remote.state == "detached":
            return "unknown", False
        try:
            return _close_there(conn, remote, key, (transports or {}).get(remote.name)), False
        except Exception as e:  # noqa: BLE001 — нет связи или сервер отказал: закрытие повторит обмен
            return False, isinstance(e, TransportError)

    result, lost = [], set()
    for remote, (done, silent) in _at_once(close, remotes):
        if silent or remote.state == "detached":
            lost.add(remote.name)
        outcome = "unknown" if remote.state == "detached" else _finish_closing(
            conn, key, remote.crystal, marks[remote.crystal], done)
        result.append({"crystal": str(remote.crystal), "name": remote.name, "state": outcome})
    if sent:                                   # cancel уходит сразу: расклад изменился или в прошлый раз не дошёл
        _push_all(conn, transports, lost)
    doc = keyfile.read(state)
    person = doc.get("person") if doc else None
    saved = bool(person and (person.get("saved") or person.get("state") == "locked"))
    return {"crystals": result, "signed": pair is not None, "after": "simple_password" if saved else "key_was_open"}


def _push_all(conn, transports: dict | None = None, lost: Iterable[str] = ()) -> None:
    """Свои утверждения — каждому серверу с отметкой keys сейчас, не дожидаясь обмена. lost — серверы, которые только
    что не ответили: второй раз их не ждут."""
    from . import sync

    def state(remote) -> tuple[Any, dict | None]:
        try:
            transport = (transports or {}).get(remote.name) or _way(conn, remote)
            return transport, _call(transport, "GET", "/api/v1/sync/state",
                                    params={"features": ",".join(sync.CLIENT_FEATURES)})
        except Exception:  # noqa: BLE001 — уйдёт со следующим обменом
            return None, None

    for remote, (transport, st) in _at_once(state, [r for r in _remotes(conn) if r.name not in lost]):
        if st is None:
            continue
        try:
            send(conn, remote, transport, st)
        except Exception:  # noqa: BLE001 — уйдёт со следующим обменом
            continue


def retry_closing(conn, remote, transport) -> None:
    """Перед обменом ещё раз запросить закрытие, пока сервер не подтвердил его однозначно."""
    if remote.state == "detached":
        return
    for (key,) in conn.execute("SELECT DISTINCT key FROM computer_key WHERE %s = ANY(closing)",
                               (remote.crystal,)).fetchall():
        with conn.transaction():
            mark = _begin_closing(conn, key, remote.crystal)
            # Пока закрывали другой ключ, этот мог уже получить подтверждение.
            if not _still_closing(conn, key, remote.crystal):
                conn.execute("DELETE FROM meta WHERE key = %s", (mark[0],))
                continue
        try:
            done = _close_there(conn, remote, key, transport)
        except Exception:  # noqa: BLE001
            done = False
        _finish_closing(conn, key, remote.crystal, mark, done)


def vouch(conn, state, uid: uuid.UUID, key: Any, secret: bytes, transports: dict | None = None) -> dict:
    """«Ноутбук ваш?» — «Да»: утверждение computer этим id; уходит на серверы сразу."""
    from . import keyfile

    own = keyfile._own(conn)
    if own is None or not keys.valid_id(key):
        raise KeysRefused("there is no key here", code="no_key", status=409)
    pair = keys.derive(secret, "identity")
    if pair.id() != own[0]:
        raise KeysRefused("this is not your key here", code="not_own")
    env = keys.sign_claim(pair, {"what": "computer", "at": _iso(_now()), "id": own[0], "key": key})
    with conn.transaction():
        conn.execute("INSERT INTO computer_key (id, key, person, signed, sig) VALUES (%s, %s, %s, %s, %s) "
                     "ON CONFLICT (id, key) DO UPDATE SET signed = EXCLUDED.signed, sig = EXCLUDED.sig "
                     "WHERE computer_key.signed IS NULL", (own[0], key, uid, env["signed"],
                                                           keys.unb64url(env["sig"])))
        from . import text_signatures              # net-11: тексты этого компьютера снова в «Моих»
        text_signatures.recheck(conn, uid)
    _push_all(conn, transports)
    return {"vouched": True}
