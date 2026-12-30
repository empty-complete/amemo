"""Визитки между своим amemo и сервером (net-12; спецификация 2026-12-24-amemo-people-directory-design, «Как визитки
едут», «Адреса», «Убрать»).

Сервер: список визиток по `seq` (GET /api/v1/people/cards), своя визитка участника (PUT /api/v1/people/cards),
«убрать токеном» (DELETE /api/v1/people/cards/me), администратор закрывает и открывает id (/api/v1/team/people/{id}).
Своя визитка принимается, только если сервер знает её id за `uid` этого токена (`person_key`, net-6).
Чужие визитки (net-13) лежат на полках участников, которые их принесли (`brought_by`): 200 на полке, 50 новых в
сутки, 2 000 всего; читатель чужих не несёт — 403; администратор выключает их (GET и PUT /api/v1/team/people).

Свой amemo: один обмен читает страницы списка после `remote.people_after`, кладёт свою визитку туда, где стоит
`people_there.want` без ответа, и убирает её там, где её сняли (`result` = `remove` или `unshow`). Где она уже стояла
(`check`), сначала спрашивает, стоит ли ещё. Ничего о человеке не уходит без «Показать»: строки `want` и `check` ставит
только people.show, а подписанную без показа (people.sign) не отдают ни список базы, ставшей сервером, ни «Передавать»
(people.HIDDEN). Прежняя своя визитка, ставшая указателем (people.found), едет следом за своей и только туда, где та
уже лежит.

Подпись и проверка — только через amemo/keys.py (people.judge_card зовёт keys.check).
"""
from __future__ import annotations

import json
import logging
import time
import uuid
from collections import deque
from datetime import date, timedelta
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from . import keys, limits, people, person_keys

log = logging.getLogger("amemo.people")

PAGE = 100                     # визиток в странице списка
PAGES_A_EXCHANGE = 3           # страниц за один обмен: до 300 визиток
PUT_CARDS = 50                 # визиток в одном PUT


class CardsRefused(ValueError):
    """Отказ для HTTP: code и status (problem+json)."""

    def __init__(self, message: str, *, code: str = "bad_request", status: int = 400) -> None:
        super().__init__(message)
        self.code, self.status = code, status


def _has(conn, table: str) -> bool:
    return conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0] is not None


# --- оболочка визитки в запросе и ответе ---

def envelope_of(signed: str, sig: bytes, public: bytes | None, kid: str, proof: str | None = None) -> dict:
    """{"signed", "sig", "public": {id: …}}; у отзыва ключом компьютера ещё "computer" и его ключ в public."""
    env: dict = {"signed": signed, "sig": keys.b64url(bytes(sig)), "public": {}}
    if public is not None:
        env["public"][kid] = keys.b64url(bytes(public))
    if proof:
        extra = json.loads(proof)
        env["computer"] = extra.get("computer")
        env["public"].update(extra.get("public") or {})
    return env


def _public_of(env: dict, kid: str) -> bytes | None:
    """Открытый ключ id из оболочки; он должен давать этот id, иначе визитка чужая."""
    given = env.get("public") if isinstance(env, dict) else None
    text = given.get(kid) if isinstance(given, dict) else None
    if not isinstance(text, str):
        return None
    try:
        public = keys.unb64url(text)
        return public if keys.key_id(public) == kid else None
    except keys.KeyProblem:
        return None


def _claim(env: Any) -> dict | None:
    claim = keys.parse_signed(env.get("signed")) if isinstance(env, dict) else None
    if not isinstance(claim, dict) or claim.get("what") != "card" or not people.ID.match(str(claim.get("id"))):
        return None
    return claim


# --- сервер ---

def server_state(conn: psycopg.Connection) -> dict:
    """Поле `people` состояния: последнее значение people_seq. Сервер без 0064 — ничего."""
    if not _has(conn, "people_card"):
        return {}
    last, called = conn.execute("SELECT last_value, is_called FROM people_seq").fetchone()
    return {"people": int(last) if called else 0}


def listing(conn: psycopg.Connection, *, after: int, limit: int) -> dict:
    """GET /people/cards: до 100 визиток по `seq` — своих участников, отзывов и указателей вместе; `next` — с какого
    места читать дальше. Кто участник, список не говорит; пороги (убранные) он не называет, и свою непоказанную визитку
    владельца базы, ставшей сервером, — тоже (people.HIDDEN)."""
    limit = max(1, min(limit or PAGE, PAGE))
    rows = conn.execute("SELECT c.id, c.signed, c.sig, c.public, c.proof, c.seq FROM people_card c WHERE c.seq > %s "
                        f"AND c.signed IS NOT NULL AND NOT {people.HIDDEN} ORDER BY c.seq LIMIT %s",
                        (after, limit + 1)).fetchall()
    more = len(rows) > limit
    rows = rows[:limit]
    cards = [envelope_of(signed, sig, public, kid, proof) for kid, signed, sig, public, proof, _ in rows]
    return {"cards": cards, "next": rows[-1][5] if rows else after, "more": more}


def _closed(conn, kid: str) -> bool:
    row = conn.execute("SELECT removed_at FROM people_note WHERE who = %s", (kid,)).fetchone()
    return row is not None and row[0] is not None


def _ids_here(conn, uid: uuid.UUID, crystal: uuid.UUID) -> dict[str, str]:
    """id этого uid, которые сервер знает для своего кристалла: {id: state}; из подборки (by import) не считаются."""
    if not _has(conn, "person_key"):
        return {}
    return dict(conn.execute("SELECT id, state FROM person_key WHERE person = %s AND crystal = %s "
                             "AND by <> 'import'", (uid, crystal)).fetchall())


def own_word(ids: dict[str, str], kid: str, fields: dict) -> str | None:
    """Таблица «Сервер о ключе этого uid»: None — визитку можно класть, иначе слово ответа."""
    state = ids.get(kid)
    bound = [i for i, s in ids.items() if s == "bound"]
    if state == "barred":
        return "removed"
    if state == "bound":
        return None
    if state == "waiting":
        return "wait" if bound else None
    if state == "replaced":
        return None if fields["gone"] or fields["now_id"] else "other"
    return "other" if any(s in ("bound", "waiting", "replaced") for s in ids.values()) else "wait"


def _own_former(conn, ids: dict[str, str], kid: str, fields: dict) -> bool:
    """«Нашёлся прежний ключ»: указатель с id, которого сервер у этого uid не знает, на id, принятый у него, — прямо или
    через его же указатели, что уже лежат здесь. Закрытый id и id действующего участника так не берутся: чужим ключом
    была бы заменена чужая визитка. К одному id таких указателей не больше, чем прежних id в визитке; те, что принесли
    другие (их полки), не в счёт."""
    from . import team

    if kid in ids:
        return False
    end = fields["now_id"]
    for _ in range(people.WAS_MAX - 1):
        if ids.get(end) == "bound":
            break
        row = conn.execute("SELECT now_id FROM people_card WHERE id = %s AND now_id IS NOT NULL AND signed IS NOT NULL "
                           "AND brought_by IS NULL", (end,)).fetchone()
        if row is None:
            return False
        end = row[0]
    if ids.get(end) != "bound":
        return False
    if conn.execute("WITH RECURSIVE way (id) AS (SELECT %s::text UNION SELECT c.id FROM way w JOIN people_card c "
                    "ON c.now_id = w.id WHERE c.signed IS NOT NULL AND c.brought_by IS NULL) "
                    "SELECT count(*) FROM way WHERE id <> ALL(%s)", (end, [end, kid])).fetchone()[0] >= people.WAS_MAX:
        return False
    return not any(state == "barred" or team.uid_state(conn, uid) == "member" for uid, state in conn.execute(
        "SELECT person, state FROM person_key WHERE id = %s AND state IN ('bound', 'barred') AND by <> 'import'",
        (kid,)).fetchall())


def _day_count(conn, kid: str, today: date) -> int:
    held = (conn.execute("SELECT value FROM meta WHERE key = 'people_puts'").fetchone() or ({},))[0] or {}
    return int((held.get("ids") or {}).get(kid, 0)) if held.get("day") == today.isoformat() else 0


def _count_put(conn, kid: str, today: date) -> None:
    held = (conn.execute("SELECT value FROM meta WHERE key = 'people_puts' FOR UPDATE").fetchone() or ({},))[0] or {}
    ids = (held.get("ids") or {}) if held.get("day") == today.isoformat() else {}
    ids[kid] = int(ids.get(kid, 0)) + 1
    conn.execute("INSERT INTO meta (key, value) VALUES ('people_puts', %s) ON CONFLICT (key) DO UPDATE "
                 "SET value = EXCLUDED.value", (Jsonb({"day": today.isoformat(), "ids": ids}),))


def take(conn: psycopg.Connection, principal, body: Any, *, crystal: uuid.UUID,
         today: date | None = None) -> dict:
    """PUT /people/cards {cards, mine}: по слову на визитку. Проверка по порядку: роль, размер, закрытый id, порог и
    известная версия, подпись — последней."""
    today = today or date.today()
    if not isinstance(body, dict) or not isinstance(body.get("cards"), list):
        raise CardsRefused("body: cards — a list of cards")
    cards, mine = body["cards"], body.get("mine") or []
    if len(cards) > PUT_CARDS:
        raise CardsRefused(f"up to {PUT_CARDS} cards in one request", code="too_large", status=413)
    if not isinstance(mine, list) or not all(isinstance(m, str) for m in mine):
        raise CardsRefused("mine: own ids")
    ids = _ids_here(conn, principal.person, crystal)
    claims = [_claim(env) for env in cards]
    foreign = [c for c in claims if c is not None and c["id"] not in mine]
    if foreign and principal.role == "reader":
        raise CardsRefused("a reader brings no cards of others", code="forbidden", status=403)
    words, hidden = [], people.hidden(conn)
    for env, claim in zip(cards, claims):
        words.append(_take_one(conn, env, claim, ids, mine, today, principal.person, crystal=crystal,
                               token_id=getattr(principal, "token_id", None)))
        if words[-1] in ("kept", "same") and claim["id"] in hidden:
            people.reveal(conn, claim["id"])      # визитку владельца этой базы принесли сюда: она уже показана
    return {"results": words}


def _acts_for(conn, kid: str, uid, crystal, token_id=None) -> bool:
    """repairs-net-3: this uid may act for the id's card without a new signature (put the same version through a
    threshold, remove by the token): it holds the id here (people.holder), or the key of its token is vouched by the
    id. One rule for PUT and DELETE."""
    if people.holder(conn, kid, crystal) == str(uid):
        return True
    if token_id is None:
        return False
    row = conn.execute("SELECT key FROM access_token WHERE id = %s", (token_id,)).fetchone()
    return bool(row and row[0]) and person_keys.vouched(conn, kid, row[0])


def _take_one(conn, env, claim, ids: dict, mine: list, today: date, uid: uuid.UUID, *, crystal=None,
              token_id=None) -> str:
    if claim is None:
        return "bad"
    kid = claim["id"]
    if kid not in mine:
        return _take_brought(conn, env, claim, uid, today)
    if len(json.dumps(env).encode("utf-8")) > people.CARD_MAX:
        return "bad"
    if _closed(conn, kid):
        return "removed"
    try:
        fields = people.card_fields(claim)
    except people.CardError:
        return "bad"
    word = own_word(ids, kid, fields)
    former = word is not None              # свежих id сколько угодно: их дневной счёт — у человека, а не у id
    if former and not _own_former(conn, ids, kid, fields):
        return word
    row = conn.execute("SELECT n, signed FROM people_card WHERE id = %s", (kid,)).fetchone()
    if row is not None and row[1] == env.get("signed"):
        return "same"
    acts = _acts_for(conn, kid, uid, crystal, token_id)
    if row is not None and not people.newer(fields["n"], env["signed"], row[0], row[1]) and not (
            acts and row[1] is None and fields["n"] >= row[0]):
        return "older"                      # the same version through a threshold: only for the holder
    counts = [kid, *([f"former:{uid}"] if former else [])]
    if not fields["gone"] and any(_day_count(conn, c, today) >= limits.CARD_VERSIONS_A_DAY for c in counts):
        return "later"                      # a revocation is taken at once, whatever the count of the day
    public = _public_of(env, kid)
    if public is None:
        return "bad"
    verdict, checked = people.judge_card(env, public, today=today)
    if verdict != "fits" or people.aged(checked, today):
        return "bad"                      # отложенного сервер не хранит: день впереди — тоже bad
    with conn.transaction():
        got = people.keep_card(conn, env, public, checked, own=acts)
        for c in counts if got == "kept" else ():
            _count_put(conn, c, today)
    return got


def brought_on(conn) -> bool:
    """Переключатель чужих визиток сервера: с начала включён."""
    held = (conn.execute("SELECT value FROM meta WHERE key = 'people'").fetchone() or ({},))[0] or {}
    return held.get("brought", True) is not False


def _take_brought(conn, env, claim, uid: uuid.UUID, today: date) -> str:
    """Чужая визитка от участника: правила полок, подпись — последней. Остаётся на своей полке."""
    kid = claim["id"]
    if not brought_on(conn):
        return "off"
    if len(json.dumps(env).encode("utf-8")) > people.CARD_MAX:
        return "bad"
    if _closed(conn, kid) or (_has(conn, "person_key") and conn.execute(
            "SELECT 1 FROM person_key WHERE id = %s AND state = 'barred'", (kid,)).fetchone()):
        return "removed"
    if _has(conn, "person_key") and conn.execute(
            "SELECT 1 FROM person_key WHERE id = %s AND state = 'bound' AND by <> 'import'", (kid,)).fetchone():
        return "later"                    # id участника: кладёт только он сам
    try:
        fields = people.card_fields(claim)
    except people.CardError:
        return "bad"
    row = conn.execute("SELECT n, signed, brought_by, got_at > now() - interval '7 days' FROM people_card "
                       "WHERE id = %s", (kid,)).fetchone()
    if row is not None and row[1] == env.get("signed"):
        return "same"
    if row is not None and not people.newer(fields["n"], env["signed"], row[0], row[1]):
        return "older"
    if fields["gone"]:
        if row is None:
            return "later"                # отзыв — только визитке, которая здесь есть или была
    else:
        if people.aged(fields, today):
            return "bad"
        if row is not None and row[1] is not None and row[3]:
            return "later"                # новая версия чужой визитки — не чаще раза в 7 дней
        if _day_count(conn, f"shelf:{uid}", today) >= limits.SHELF_A_DAY:
            return "later"
    public = _public_of(env, kid)
    if public is None:
        return "bad"
    verdict, checked = people.judge_card(env, public, today=today)
    if verdict != "fits":
        return "bad"
    shelf = row[2] if row is not None and row[2] is not None else uid
    with conn.transaction():
        got = people.keep_card(conn, env, public, checked, brought_by=shelf)
        if got == "kept" and not fields["gone"]:
            _count_put(conn, f"shelf:{uid}", today)
            _trim_shelves(conn, shelf)
        elif got == "kept":
            _trim_revocations(conn, shelf)
    return got


def _trim_shelves(conn, shelf) -> None:
    """Полка полна — уходит самая старая на ней; сервер полон — самая старая самой полной полки. Остаётся порог."""
    over = conn.execute("SELECT id FROM people_card WHERE brought_by = %s AND signed IS NOT NULL AND NOT gone "
                        "ORDER BY got_at DESC OFFSET %s", (shelf, limits.SHELF)).fetchall()
    for (kid,) in over:
        people.threshold(conn, kid)
    total = conn.execute("SELECT count(*) FROM people_card WHERE brought_by IS NOT NULL AND signed IS NOT NULL "
                         "AND NOT gone").fetchone()[0]
    while total > limits.SHELVES:
        row = conn.execute("SELECT c.id FROM people_card c WHERE c.brought_by = (SELECT brought_by FROM people_card "
                           "WHERE brought_by IS NOT NULL AND signed IS NOT NULL AND NOT gone GROUP BY brought_by "
                           "ORDER BY count(*) DESC LIMIT 1) AND c.signed IS NOT NULL AND NOT c.gone "
                           "ORDER BY c.got_at LIMIT 1").fetchone()
        if row is None:
            break
        people.threshold(conn, row[0])
        total -= 1


def _trim_revocations(conn, shelf) -> None:
    """Отзывов чужих визиток до 1 000 на полке и 5 000 на сервере: сверх этого самый старый становится порогом —
    год его визитку не принести."""
    over = conn.execute("SELECT id FROM people_card WHERE brought_by = %s AND gone AND signed IS NOT NULL "
                        "ORDER BY got_at DESC, seq DESC OFFSET %s", (shelf, limits.REVOKED_SHELF)).fetchall()
    over += conn.execute("SELECT id FROM people_card WHERE brought_by IS NOT NULL AND gone AND signed IS NOT NULL "
                         "ORDER BY got_at DESC, seq DESC OFFSET %s", (limits.REVOKED_ALL,)).fetchall()
    for (kid,) in dict.fromkeys(over):
        people.threshold(conn, kid)


def team_people(conn: psycopg.Connection) -> dict:
    """GET /api/v1/team/people: переключатель чужих визиток и их число («Чужие Pass Card: 1 240»); closed — id, закрытые
    «Убрать с сервера»: по ним страница человека показывает «Вернуть на сервер». Списком, а не ответом об одном id:
    сервер не узнаёт, чью страницу открыл администратор."""
    count = conn.execute("SELECT count(*) FROM people_card WHERE brought_by IS NOT NULL AND signed IS NOT NULL "
                         "AND NOT gone").fetchone()[0]
    closed = conn.execute("SELECT who FROM people_note WHERE removed_at IS NOT NULL AND length(who) = 43 "
                          "ORDER BY removed_at, who").fetchall()
    return {"brought": brought_on(conn), "count": count, "closed": [who for (who,) in closed]}


def set_team_people(conn: psycopg.Connection, body: Any, *, actor: uuid.UUID) -> dict:
    """PUT /api/v1/team/people {brought}: выключено — принесённые удаляются (остаются пороги), свои остаются.
    Журнал доступа: people_brought."""
    from . import team

    if not isinstance(body, dict) or not isinstance(body.get("brought"), bool):
        raise CardsRefused("body: brought — true or false")
    on = body["brought"]
    with conn.transaction():
        held = (conn.execute("SELECT value FROM meta WHERE key = 'people' FOR UPDATE").fetchone() or ({},))[0] or {}
        conn.execute("INSERT INTO meta (key, value) VALUES ('people', %s) ON CONFLICT (key) DO UPDATE "
                     "SET value = EXCLUDED.value", (Jsonb({**held, "brought": on}),))
        if not on:
            for (kid,) in conn.execute("SELECT id FROM people_card WHERE brought_by IS NOT NULL "
                                       "AND signed IS NOT NULL").fetchall():
                people.threshold(conn, kid)
        team._log(conn, "people_brought", actor=actor, detail={"brought": on})
    return team_people(conn)


def delete_mine(conn: psycopg.Connection, uid: uuid.UUID, *, crystal: uuid.UUID, token_id=None) -> dict:
    """DELETE /people/cards/me: визитки id этого человека убираются токеном, остаётся порог."""
    gone, held = 0, []
    with conn.transaction():
        for kid in _ids_here(conn, uid, crystal):
            if not conn.execute("SELECT 1 FROM people_card WHERE id = %s AND signed IS NOT NULL", (kid,)).fetchone():
                continue
            if not _acts_for(conn, kid, uid, crystal, token_id):
                held.append(kid)                        # presented here first by another uid: a revocation is needed
                continue
            people.threshold(conn, kid)
            gone += 1
    return {"removed": gone, "held": held}


def close_id(conn: psycopg.Connection, kid: Any, *, actor: uuid.UUID, close: bool) -> dict:
    """«Убрать с сервера» (close) и открыть снова: визитка убирается, id закрыт — её не положить и не принести.
    Журнал доступа: people_close, people_open."""
    from . import team

    if not isinstance(kid, str) or not people.ID.match(kid):
        raise CardsRefused("id: 43 characters", code="bad_request")
    with conn.transaction():
        conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (kid,))
        conn.execute("UPDATE people_note SET removed_at = CASE WHEN %s THEN now() ELSE NULL END WHERE who = %s",
                     (close, kid))
        if close and conn.execute("SELECT 1 FROM people_card WHERE id = %s", (kid,)).fetchone():
            people.threshold(conn, kid)
        team._log(conn, "people_close" if close else "people_open", actor=actor, detail={"id": kid})
    return {"id": kid, "closed": close}


# --- свой amemo: один обмен ---

def _meta(conn) -> dict:
    return (conn.execute("SELECT value FROM meta WHERE key = 'people'").fetchone() or ({},))[0] or {}


def _remember(conn, remote_id, has: bool) -> None:
    held = _meta(conn)
    servers = held.get("servers") or {}
    if (servers.get(str(remote_id)) or {}).get("has") == has:
        return
    servers[str(remote_id)] = {**(servers.get(str(remote_id)) or {}), "has": has}
    conn.execute("INSERT INTO meta (key, value) VALUES ('people', %s) ON CONFLICT (key) DO UPDATE "
                 "SET value = EXCLUDED.value", (Jsonb({**held, "servers": servers}),))


READ_AGAIN_DAYS = 30                    # people-6: the list of each server is read from the start this often


def _read_again(conn, remote_id, after):
    """people-6: a reading from the start renews people_there.at of every card the server still lists, so «Не
    встречались» leave only when no server of mine shows them. The day a reading from the start began is kept per
    server in meta people; 30 days later only people_after goes back to NULL (rows are not deleted)."""
    began = ((_meta(conn).get("servers") or {}).get(str(remote_id)) or {}).get("read_from_start")
    today = date.today().isoformat()
    if after is None or not began:              # a reading from the start begins (or the count starts) today
        _note_server(conn, remote_id, read_from_start=today)
        return after
    if began > (date.today() - timedelta(days=READ_AGAIN_DAYS)).isoformat():
        return after
    _note_server(conn, remote_id, read_from_start=today)
    conn.execute("UPDATE remote SET people_after = NULL WHERE id = %s", (remote_id,))
    return None


def _note_server(conn, remote_id, **fields) -> None:
    held = (conn.execute("SELECT value FROM meta WHERE key = 'people' FOR UPDATE").fetchone() or ({},))[0] or {}
    servers = held.get("servers") or {}
    servers[str(remote_id)] = {**(servers.get(str(remote_id)) or {}), **fields}
    conn.execute("INSERT INTO meta (key, value) VALUES ('people', %s) ON CONFLICT (key) DO UPDATE "
                 "SET value = EXCLUDED.value", (Jsonb({**held, "servers": servers}),))


def servers_with_cards(conn) -> dict[str, bool]:
    """{remote: есть ли у сервера отметка people} — по последнему обмену; неизвестно — нет ключа."""
    return {rid: bool(v.get("has")) for rid, v in (_meta(conn).get("servers") or {}).items()}


def forget(conn: psycopg.Connection, remote_id) -> None:
    """Сервер не тот, что был (журнал с начала, повторное подключение, номер списка меньше прочитанного): список
    читается с начала, строки people_there этого сервера удаляются; строка с want остаётся с пустыми n, page и result,
    а своя визитка, которую ещё не убрали там, ждёт и дальше: сервер на новом адресе показывает её по-прежнему."""
    if not _has(conn, "people_there"):
        return
    conn.execute("UPDATE remote SET people_after = NULL WHERE id = %s", (remote_id,))
    conn.execute("DELETE FROM people_there WHERE remote = %s AND NOT want "
                 "AND coalesce(result, '') NOT IN ('remove', 'unshow', 'held')", (remote_id,))
    conn.execute("UPDATE people_there SET n = NULL, page = NULL, result = NULL WHERE remote = %s AND want",
                 (remote_id,))


def _with_cards(state: dict) -> bool:
    features = state.get("features") or []
    return "people" in features and "keys" in features and keys.SET in (state.get("key_sets") or [])


def in_brief(conn: psycopg.Connection, remote, transport, state: dict, *, card: bool) -> None:
    """Кристалл «кратко» обмена не ведёт: список не читается, чужие визитки туда не едут. Здесь запоминается, есть ли
    у сервера визитки («сервер старее»), а своя визитка, её новая версия и «Убрать» уходят, только когда нажали саму
    визитку (card; far.bring)."""
    from . import keyfile

    if not _has(conn, "people_card"):
        return
    has = _with_cards(state)
    _remember(conn, remote.id, has)
    if card and has and keyfile.works():
        _send_own(conn, remote, transport, pressed=True)
        _send_former(conn, remote, transport)


# my former ids whose pointers wait for a server where the own card lies already (mine): they lead to it at once or
# through the pointers of the ids between (chain: people._own_former). Parameters: own, chain
_FORMER = (
    "people_there mine JOIN people_card c ON c.signed IS NOT NULL AND c.now_id IS NOT NULL "
    "AND (c.now_id = mine.id OR c.id = ANY(%(chain)s::text[])) "
    "JOIN person_key k ON k.id = c.id AND k.crystal IS NULL AND k.state = 'replaced' "
    "LEFT JOIN people_there t ON t.remote = mine.remote AND t.id = c.id "
    "WHERE mine.id = %(own)s AND mine.want AND mine.result IN ('kept', 'same', 'seen') "
    "AND coalesce(t.n, 0) < c.n AND (t.result IS NULL OR t.at < current_date)")


def send_in_brief(conn: psycopg.Connection) -> bool:
    """«Показать», «Готово», «Убрать», «Это не я», «Ввести ключ»: сразу после нажатия — на серверы кристаллов «кратко»,
    где ждёт своя визитка, указатель прежнего id или уход любой из них. Нет связи — строка ждёт дальше, повтор — тем
    же нажатием. True — такие кристаллы были."""
    from . import far, sync

    kid = people._own_id(conn) or ""
    chain = people._own_former(conn, kid) if kid else []
    names = [r[0] for r in conn.execute(
        f"SELECT r.name FROM remote r WHERE {far.BRIEF} AND r.crystal IS NOT NULL AND (EXISTS (SELECT 1 "
        "FROM people_there t WHERE t.remote = r.id AND CASE WHEN t.want THEN t.id = %(own)s "
        f"AND coalesce(t.result, 'wait') = ANY(%(again)s) ELSE t.result IN ('remove', 'unshow', '{people.CHECK}') END) "
        f"OR r.id IN (SELECT mine.remote FROM {_FORMER})) ORDER BY r.name",
        {"own": kid, "again": [*AGAIN, people.CHECK], "chain": chain}).fetchall()]
    for name in names:
        far.bring(conn, sync.get(conn, name), card=True)
    return bool(names)


def exchange(conn: psycopg.Connection, remote, transport, state: dict) -> dict | None:
    """Шаги обмена «Людей»: прочитать страницы списка, положить или убрать свою визитку. Сервер без people и без keys
    не получает ни одного запроса. Сбой обмен не останавливает: визитки уйдут и придут следующим."""
    from . import keyfile

    has = _with_cards(state)
    if not _has(conn, "people_card"):
        return None
    _remember(conn, remote.id, has)
    if not has or not keyfile.works():
        return None                       # ключей на компьютере нет: список не читается, people_after на месте
    out = {"read": 0, "sent": 0, "brought": 0}
    try:
        out["read"] = _recheck_aside(conn, remote)
        out["read"] += _read(conn, remote, transport, state)
        out["sent"] = _send_own(conn, remote, transport)
        out["sent"] += _send_former(conn, remote, transport)
        out["brought"] = _bring(conn, remote, transport)
    except Exception as e:                # noqa: BLE001 — обмен записей важнее визиток
        log.info("cards with %s: %s", remote.name, e)
    return out


ASIDE_DAYS = 7                             # a card set aside for its date is checked again for a week


def _recheck_aside(conn, remote) -> int:
    """«Проверить отложенные», the first step of the exchange (signatures-6): each card this server gave that was set
    aside for its date goes through _take_home again. It stays aside only while its verdict is still `aside` and for
    at most ASIDE_DAYS; the list is not read again from its place, so nothing else would bring it."""
    n = 0
    rows = conn.execute("SELECT id, aside, page, at FROM people_there WHERE remote = %s AND aside IS NOT NULL",
                        (remote.id,)).fetchall()
    for kid, aside, page, at in rows:
        with conn.transaction():
            # repairs-net-6: at is the day the card was first set aside (kept while it stays aside), so a known
            # person's card gets its ASIDE_DAYS too; aside is cleared only after the check, unless still aside
            verdict: list[str] = []
            try:
                env = json.loads(aside)
            except ValueError:
                env = None
            if isinstance(env, dict) and at >= date.today() - timedelta(days=ASIDE_DAYS):
                n += _take_home(conn, remote, env, page=page or 0, verdict=verdict)
            if verdict != ["aside"]:
                conn.execute("UPDATE people_there SET aside = NULL WHERE remote = %s AND id = %s AND aside = %s",
                             (remote.id, kid, aside))
    return n


def _read(conn, remote, transport, state: dict) -> int:
    from .sync import TransportError

    top = state.get("people")
    if type(top) is not int:
        return 0
    after = conn.execute("SELECT people_after FROM remote WHERE id = %s", (remote.id,)).fetchone()[0]
    if after is not None and top < after:
        with conn.transaction():
            forget(conn, remote.id)
        after = None
    with conn.transaction():
        after = _read_again(conn, remote.id, after)
    read = 0
    for _ in range(PAGES_A_EXCHANGE):
        start = after or 0
        if start >= top:
            break
        try:
            answer = transport.request("GET", f"/api/v1/people/cards?after={start}&limit={PAGE}")
        except TransportError:
            return read
        if answer.status != 200:
            return read
        body = answer.json() or {}
        cards = body.get("cards") if isinstance(body.get("cards"), list) else []
        nxt = body.get("next")
        if type(nxt) is not int or nxt < start:
            return read
        with conn.transaction():
            read += _take_page(conn, remote, cards[:PAGE], start)
            conn.execute("UPDATE remote SET people_after = %s WHERE id = %s", (nxt, remote.id))
        after = nxt
        if not cards or nxt == start:
            break
    if after is None and top == 0:
        # an empty list is read to its end too: without the mark no card was ever passed on to a new server (_bring)
        conn.execute("UPDATE remote SET people_after = 0 WHERE id = %s", (remote.id,))
    if (after or 0) >= top:
        _own_seen(conn, remote)
        _own_stands(conn, remote, transport)
    if read:
        with conn.transaction():
            trim_home(conn)
    return read


def _take_page(conn, remote, cards: list, page: int) -> int:
    """Одна страница списка. «Получать» выключено: новая визитка знакомого стоит в списке раньше указателя, который
    делает её id знакомым, поэтому не взятое смотрится снова, пока берётся хоть одна."""
    left, read = cards, 0
    while left:
        rest = [env for env in left if not _take_home(conn, remote, env, page=page)]
        read += len(left) - len(rest)
        if len(rest) == len(left) or settings(conn)["get"]:
            break
        left = rest
    return read


def trim_home(conn: psycopg.Connection, *, today: date | None = None) -> int:
    """Пределы дома для «Не встречались» (визитка, чей id здесь никому не принадлежит и не назван мной): 60 дней ни
    на одном моём сервере — уходит; от одного сервера до 2 000, всего до 5 000 — уходит самая старая от самого полного
    источника. Остаётся порог. Знакомые, названные мной и соединённые не вытесняются и в счёт не идут."""
    today = today or date.today()
    # своя визитка, которую ещё не убрали с сервера (remove, unshow, held), ждёт, пока он подключён
    aged = {r[0] for r in conn.execute("DELETE FROM people_there t WHERE NOT want AND at < %s AND (coalesce(result, '')"
                                       " NOT IN ('remove', 'unshow', 'held') OR EXISTS (SELECT 1 FROM remote r "
                                       "WHERE r.id = t.remote AND r.token = '')) RETURNING id",
                                       (today - timedelta(days=limits.NOT_MET_DAYS),)).fetchall()}
    own = people._own_id(conn) or ""
    rows = conn.execute(
        "SELECT c.id, c.source, EXISTS (SELECT 1 FROM people_there t WHERE t.id = c.id) FROM people_card c "
        "WHERE c.signed IS NOT NULL AND c.id <> %s AND NOT EXISTS (SELECT 1 FROM person_key k WHERE k.id = c.id) "
        "AND NOT EXISTS (SELECT 1 FROM people_note n WHERE n.who = c.id AND (n.label IS NOT NULL OR n.one IS NOT NULL "
        "OR cardinality(coalesce(n.apart, '{}')) > 0)) AND NOT (c.id = ANY(%s)) ORDER BY c.got_at, c.seq",
        (own, people.of_known(conn))).fetchall()
    gone = [kid for kid, _, there in rows if not there]
    by_source: dict = {}
    for kid, source, there in rows:
        if there:
            by_source.setdefault(source, []).append(kid)          # от старой к новой
    for kids in by_source.values():
        while len(kids) > limits.NOT_MET_FROM_ONE:
            gone.append(kids.pop(0))
    total = sum(len(k) for k in by_source.values())
    while total > limits.NOT_MET_ALL:
        fullest = max(by_source.values(), key=len)
        gone.append(fullest.pop(0))
        total -= 1
    for kid in gone:
        if kid in aged:                 # people-6: no server shows it any more: gone without a threshold, so a
            conn.execute("DELETE FROM people_card WHERE id = %s", (kid,))   # later listing brings it back
        else:
            people.threshold(conn, kid, today=today)
    return len(gone)


def _take_home(conn, remote, env, *, page: int, verdict: list | None = None) -> int:
    """Одна визитка из списка сервера: проверка дома по порядку раздела «Pass Card». Не прошла — не хранится."""
    claim = _claim(env)
    if claim is None:
        return 0
    kid = claim["id"]
    if _closed(conn, kid):                # убран здесь («Убрать» у себя) — не читается
        return 0
    if not settings(conn)["get"] and not _known(conn, kid):
        return 0                          # «Получать» выключено: незнакомые и не названные не читаются
    public = _public_of(env, kid)
    if public is None:
        return 0
    judged, fields = people.judge_card(env, public)
    if verdict is not None:
        verdict.append(judged)
    if judged == "aside":
        text = json.dumps(env)
        if len(text) > people.CARD_MAX:
            return 0                      # a cut text could not be read again: not kept at all
        # repairs-net-6: the day of the row is the day the card was first set aside, not of an older reading
        conn.execute("INSERT INTO people_there (remote, id, aside, page) VALUES (%s, %s, %s, %s) "
                     "ON CONFLICT (remote, id) DO UPDATE SET aside = EXCLUDED.aside, page = EXCLUDED.page, "
                     "at = CASE WHEN people_there.aside IS NULL THEN current_date ELSE people_there.at END",
                     (remote.id, kid, text, page))
        return 0
    if judged != "fits":
        return 0
    if people.aged(fields, date.today()):
        return 0
    _keep_losing_text(conn, kid, env, fields)
    if people.keep_card(conn, env, public, fields, source=remote.id) != "older":
        people.reveal(conn, kid)          # своя, показанная с другого компьютера
    conn.execute("INSERT INTO people_there (remote, id, n, page) VALUES (%s, %s, %s, %s) ON CONFLICT (remote, id) "
                 "DO UPDATE SET n = EXCLUDED.n, page = EXCLUDED.page, aside = NULL, at = current_date",
                 (remote.id, kid, fields["n"], page))
    return 1


def _known(conn, kid: str) -> bool:
    """Знаком (id назван у uid здесь), назван мной («Имя у меня», «Один человек») или назван новым id такого
    человека: указатель (`now`) подписан его ключом, и до people.WAS_MAX указателей подряд. Прежний id, запрещённый моим
    кристаллом, никого не называет."""
    return bool(conn.execute(
        "WITH RECURSIVE way (id, step) AS (SELECT %(k)s::text, 0 UNION SELECT c.id, w.step + 1 FROM way w "
        "JOIN people_card c ON c.now_id = w.id WHERE c.signed IS NOT NULL AND w.step < %(steps)s "
        "AND NOT EXISTS (SELECT 1 FROM person_key b WHERE b.id = c.id AND b.state = 'barred')) "
        "SELECT 1 FROM way w WHERE EXISTS (SELECT 1 FROM person_key p WHERE p.id = w.id) OR EXISTS (SELECT 1 "
        "FROM people_note n WHERE n.who = w.id AND (n.label IS NOT NULL OR n.one IS NOT NULL)) LIMIT 1",
        {"k": kid, "steps": people.WAS_MAX}).fetchone())


def _keep_losing_text(conn, kid: str, env: dict, fields: dict) -> None:
    """Два своих компьютера изменили визитку без связи: побеждает одна и та же везде, проигравший текст — черновик
    там, где он написан. Так же «Сайт» и «Ссылка», которых нет в версии компьютера с amemo 0.1.0a19: она их не знает.
    Поле, которое в черновике уже есть, набрано здесь и ждёт: его ничто не заменяет."""
    if kid != people._own_id(conn):
        return
    row = conn.execute("SELECT n, signed, about FROM people_card WHERE id = %s AND signed IS NOT NULL AND NOT gone",
                       (kid,)).fetchone()
    if row is None or not people.newer(fields["n"], env["signed"], row[0], row[1]):
        return
    uid = conn.execute("SELECT person::text FROM person_key WHERE id = %s AND state = 'own'", (kid,)).fetchone()
    if uid is None:
        return
    draft = people._draft(conn, uid[0])
    lost = {field: text for field, text in {"about": row[2], **people.more(row[1])}.items()
            if text and text != fields[field] and not isinstance(draft.get(field), str)}
    if not lost:
        return
    conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", uid)
    conn.execute("UPDATE people_note SET draft = %s WHERE who = %s", (Jsonb({**draft, **lost}), uid[0]))


def _own_seen(conn, remote) -> None:
    """Список дочитан: своя визитка, которую сервер принял, там есть («seen») или её нет или она старше («old»)."""
    kid = people._own_id(conn)
    if kid is None:
        return
    own = conn.execute("SELECT n FROM people_card WHERE id = %s", (kid,)).fetchone()
    if own is None:
        return
    conn.execute("UPDATE people_there SET result = CASE WHEN n IS NOT NULL AND n >= %s THEN 'seen' ELSE 'old' END "
                 "WHERE remote = %s AND id = %s AND want AND result IN ('kept', 'same', 'seen', 'old')",
                 (own[0], remote.id, kid))


def _own_stands(conn, remote, transport) -> None:
    """Раз в день, когда список дочитан: стоит ли своя визитка там, где она показана (_still). Без этого «Видят: …»
    держалось бы и после того, как её сняли с другого своего компьютера."""
    from .sync import TransportError

    kid = people._own_id(conn)
    if kid is None or conn.execute(
            f"SELECT 1 FROM people_there t WHERE t.remote = %s AND t.id = %s AND {people.LIES} AND t.at < current_date "
            "AND t.result IS DISTINCT FROM %s", (remote.id, kid, people.CHECK)).fetchone() is None:
        return
    try:
        _still(conn, remote, transport, kid)
    except TransportError:
        pass                                 # завтра тоже день: пока верно прежнее слово сервера


def _still(conn, remote, transport, kid: str) -> bool | None:
    """Своя визитка ещё в списке сервера? Кто её снял — другой свой компьютер или администратор, — список не говорит,
    поэтому он читается снова с места, где она стояла: раньше него ей быть негде, новая версия встаёт в конец. False —
    её там нет: здесь она тоже больше не показана, и положит её снова только включённый человеком кристалл. None —
    сервер не ответил, или до конца далеко: следующий раз продолжит с прочитанного."""
    place, result = conn.execute("SELECT coalesce(page, 0), result FROM people_there WHERE remote = %s AND id = %s",
                                 (remote.id, kid)).fetchone()
    lies = None
    for _ in range(PAGES_A_EXCHANGE):
        answer = transport.request("GET", f"/api/v1/people/cards?after={place}&limit={PAGE}")
        body = answer.json() if answer.status == 200 else None
        cards = body.get("cards") if isinstance(body, dict) else None
        if not isinstance(cards, list):
            return None
        if any(c.get("id") == kid and not c.get("gone") and not c.get("now") for c in map(_claim, cards) if c):
            lies = True
            break
        if not body.get("more"):
            lies = False
            break
        if type(body.get("next")) is not int or body["next"] <= place:
            return None
        place = body["next"]
    if lies is False:                        # нажали за это время («Убрать», другой набор кристаллов) — решает нажатие
        conn.execute("UPDATE people_there SET want = false, result = NULL, n = NULL WHERE remote = %s AND id = %s "
                     "AND result IS NOT DISTINCT FROM %s", (remote.id, kid, result))
    else:
        conn.execute("UPDATE people_there SET page = %s, at = CASE WHEN %s THEN current_date ELSE at END "
                     "WHERE remote = %s AND id = %s", (place, lies is True, remote.id, kid))
    return lies


def _own_ids(conn, kid: str) -> list[str]:
    """Свои id для `mine`: нынешний и прежние своего uid."""
    rows = conn.execute("SELECT DISTINCT id FROM person_key WHERE person = (SELECT person FROM person_key "
                        "WHERE id = %s AND state = 'own' LIMIT 1) AND state IN ('own', 'replaced', 'bound')",
                        (kid,)).fetchall()
    return sorted({kid, *(r[0] for r in rows)})


AGAIN = ("wait", "later", "bad", "removed")      # words after which the own card is offered to the server again


def _take_off(conn, remote, kid: str, transport, *, lies: bool) -> int | None:
    """Визитки нынешнего и прежних id, которым пора уйти с этого сервера: «Убрать» — отзывом, без него и у снятой
    галочки — токеном. Токен убирает там визитки всех id участника, поэтому он раньше отзывов и новой визитки, а где
    новая уже лежит (lies), ждёт. None — сервер не ответил, иначе сколько ответов."""
    rows = conn.execute(
        "SELECT t.id, c.signed, c.sig, c.public, c.proof, t.result FROM people_there t LEFT JOIN people_card c "
        "ON c.id = t.id AND c.signed IS NOT NULL AND c.gone AND t.result = 'remove' WHERE t.remote = %s "
        "AND NOT t.want AND t.result IN ('remove', 'unshow') ORDER BY t.id", (remote.id,)).fetchall()
    signed = {r[0]: envelope_of(r[1], r[2], r[3], r[0], r[4]) for r in rows if r[1] is not None}
    leaving = people.leaving(conn)          # на месте отзыва уже новая подпись: здесь её не показывали
    signed |= {r[0]: leaving["card"] for r in rows if r[1] is None and r[5] == "remove" and r[0] == leaving.get("id")}
    done = 0
    if len(signed) < len(rows) and not lies:
        if not _delete_by_token(conn, remote, kid, transport, but=tuple(signed)):
            return None
        done += 1
    for old, envelope in signed.items():
        word = _put(transport, envelope, _own_ids(conn, kid))
        if word is None:
            return None
        if word in ("kept", "same"):
            conn.execute("DELETE FROM people_there WHERE remote = %s AND id = %s AND NOT want",      # repairs-net-5
                         (remote.id, old))
        elif lies:
            continue
        elif not _delete_by_token(conn, remote, kid, transport):
            return None                 # the revocation was not taken (later, wait, bad …): the card goes by the token
        done += 1
    return done


def _send_own(conn, remote, transport, *, pressed: bool = False) -> int:
    """pressed — нажатие самой визитки: после wait, later, bad и removed (администратор закрыл id) сервер спрашивают
    снова, не дожидаясь завтра. people.CHECK — нажали там, где она уже стояла: новая версия идёт, только если стоит и
    сейчас (_still)."""
    from .sync import TransportError

    kid = people._own_id(conn)
    if kid is None:
        return 0
    want, result, day = conn.execute("SELECT want, result, at FROM people_there WHERE remote = %s AND id = %s",
                                     (remote.id, kid)).fetchone() or (False, None, date.today())
    card = conn.execute("SELECT signed, sig, public, proof, gone, n FROM people_card WHERE id = %s",
                        (kid,)).fetchone()
    stands, check = card is not None and card[0] is not None and not card[4], result == people.CHECK
    try:
        taken = _take_off(conn, remote, kid, transport, lies=check or want and result is not None)
        if taken is None or check and stands and not _still(conn, remote, transport, kid):
            return taken or 0
        if stands and (check or want and (result is None or (
                result in AGAIN and (pressed or day < date.today())))):
            word = _put(transport, envelope_of(card[0], card[1], card[2], kid, card[3]), _own_ids(conn, kid))
            if word is None:
                return taken
            # repairs-net-5: the person may have clicked during the request. The answer is written only for the
            # card that was sent; «Убрать» or an unticked crystal meanwhile is sent by the next exchange; an edit
            # meanwhile keeps result NULL (check, where it stood already) and goes next time
            here = f"(t.want OR t.result IS NOT DISTINCT FROM '{people.CHECK}')"
            conn.execute(f"UPDATE people_there t SET want = {here}, result = CASE WHEN {here} THEN %s ELSE "
                         f"coalesce(t.result, 'unshow') END, n = CASE WHEN {here} THEN %s ELSE t.n END, "
                         f"at = CASE WHEN {here} THEN current_date ELSE t.at END WHERE t.remote = %s AND t.id = %s "
                         f"AND (NOT {here} OR EXISTS (SELECT 1 FROM people_card c WHERE c.id = t.id "
                         # the same card is there already and the list of the server does not move: its n is known
                         "AND c.signed = %s))", (word, card[5] if word == "same" else None, remote.id, kid, card[0]))
            return taken + 1
    except TransportError:
        return 0
    return taken


def _send_former(conn, remote, transport) -> int:
    """«Нашёлся прежний ключ»: the pointers of my former ids go where my own card lies already, so nobody gets one
    without the other; of a chain the nearest goes first. The server takes it as mine when it knows the former id for
    my uid (replaced) or the new one is accepted for it (_own_former), else as any card, by its signature. An answer
    other than taken is asked for again the next day."""
    from .sync import TransportError

    kid = people._own_id(conn)
    if kid is None:
        return 0
    rows = conn.execute(
        f"SELECT c.id, c.signed, c.sig, c.public, c.proof, c.n FROM {_FORMER} AND mine.remote = %(r)s "
        "ORDER BY c.now_id <> mine.id, array_position(%(chain)s::text[], c.id), c.id",
        {"r": remote.id, "own": kid, "chain": people._own_former(conn, kid)}).fetchall()
    sent = 0
    for old, signed, sig, public, proof, n in rows:
        env = envelope_of(signed, sig, public, old, proof)
        try:
            word = _put(transport, env, _own_ids(conn, kid))
            if word in ("other", "wait"):
                word = _put(transport, env, [])
        except TransportError:
            return sent
        if word is None:
            return sent
        there = n if word in ("kept", "same", "older") else None
        conn.execute("INSERT INTO people_there (remote, id, n, result) VALUES (%s, %s, %s, %s) "
                     "ON CONFLICT (remote, id) DO UPDATE SET n = coalesce(EXCLUDED.n, people_there.n), "
                     "result = EXCLUDED.result, at = current_date", (remote.id, old, there, word))
        sent += word == "kept"
    return sent


# --- передача (net-13; «Передача», «Дома») ---

def settings(conn) -> dict:
    """«Передавать» (с начала выключено) и «Получать» (с начала включено)."""
    held = _meta(conn)
    return {"pass": held.get("pass") is True, "get": held.get("get") is not False}


def set_settings(conn, body: Any) -> dict:
    """PUT /people/settings {pass, get}: только эти два переключателя."""
    if not isinstance(body, dict) or not body or set(body) - {"pass", "get"} or \
            not all(isinstance(v, bool) for v in body.values()):
        raise CardsRefused("body: pass and get — true or false")
    with conn.transaction():
        held = (conn.execute("SELECT value FROM meta WHERE key = 'people' FOR UPDATE").fetchone() or ({},))[0] or {}
        conn.execute("INSERT INTO meta (key, value) VALUES ('people', %s) ON CONFLICT (key) DO UPDATE "
                     "SET value = EXCLUDED.value", (Jsonb({**held, **body}),))
    return settings(conn)


def _server_note(conn, remote_id, **values) -> dict:
    held = _meta(conn)
    servers = held.get("servers") or {}
    mine = {**(servers.get(str(remote_id)) or {}), **values}
    servers[str(remote_id)] = mine
    conn.execute("INSERT INTO meta (key, value) VALUES ('people', %s) ON CONFLICT (key) DO UPDATE "
                 "SET value = EXCLUDED.value", (Jsonb({**held, "servers": servers}),))
    return mine


def candidates(conn, remote_id, own: list[str], *, today: date | None = None) -> list[dict]:
    """Что нести на этот сервер: отзывы — первыми; дальше до 50 визиток, которых там нет, не больше 13 от одного
    источника; только лежащие здесь 7 дней или есть на двух моих серверах, не старше 365 дней (указатель — любой,
    people.aged). Свою и своих прежних id amemo не несёт, убранных мной — тоже; непоказанную — и когда own пуст (id без
    своей строки: база из копии)."""
    import random

    today = today or date.today()
    rows = conn.execute(
        "SELECT c.id, c.signed, c.sig, c.public, c.proof, c.gone, c.source FROM people_card c "
        f"WHERE c.signed IS NOT NULL AND NOT (c.id = ANY(%(own)s::text[])) AND NOT {people.HIDDEN} "
        "AND NOT EXISTS (SELECT 1 FROM people_note n WHERE n.who = c.id AND n.removed_at IS NOT NULL) "
        "AND NOT EXISTS (SELECT 1 FROM people_there t WHERE t.remote = %(r)s AND t.id = c.id AND t.n >= c.n) "
        "AND (c.gone OR ((c.at >= %(year)s OR c.now_id IS NOT NULL) "
        "AND (c.got_at <= now() - make_interval(days => %(days)s) "
        "OR (SELECT count(*) FROM people_there t WHERE t.id = c.id AND t.n = c.n AND t.aside IS NULL) >= 2)))",
        {"own": own, "r": remote_id, "year": today - timedelta(days=people.YEAR),
         "days": limits.BRING_AFTER_DAYS}).fetchall()
    gone = [r for r in rows if r[5]]
    by_source: dict = {}
    for r in rows:
        if not r[5]:
            by_source.setdefault(r[6], []).append(r)
    picked: list = []
    taken: dict = {}
    sources = list(by_source)
    while sources and len(picked) < limits.BRING:
        src = random.choice(sources)
        pool = by_source[src]
        if not pool or taken.get(src, 0) >= limits.BRING_FROM_ONE:
            sources.remove(src)
            continue
        picked.append(pool.pop(random.randrange(len(pool))))
        taken[src] = taken.get(src, 0) + 1
    return [{"id": r[0], "env": envelope_of(r[1], r[2], r[3], r[0], r[4])} for r in gone + picked]


def _bring(conn, remote, transport) -> int:
    """Раз в сутки, после «Включить», когда списки всех серверов дочитаны: чужие визитки на этот сервер."""
    from .sync import TransportError

    if not settings(conn)["pass"]:
        return 0
    today = date.today().isoformat()
    note = (_meta(conn).get("servers") or {}).get(str(remote.id)) or {}
    if note.get("brought_day") == today or (note.get("off_until") or "") > today:
        return 0
    unread = conn.execute("SELECT count(*) FROM remote r WHERE r.people_after IS NULL "
                          "AND r.id::text = ANY(%s::text[])",
                          ([rid for rid, has in servers_with_cards(conn).items() if has],)).fetchone()[0]
    if unread:
        return 0
    kid = people._own_id(conn)
    own = _own_ids(conn, kid) if kid else []
    items = candidates(conn, remote.id, own)
    sent = 0
    for start in range(0, len(items), PUT_CARDS):
        chunk = items[start:start + PUT_CARDS]
        try:
            answer = transport.request("PUT", "/api/v1/people/cards",
                                       json_body={"cards": [i["env"] for i in chunk], "mine": own})
        except TransportError:
            return sent
        if answer.status != 200:
            return sent
        words = (answer.json() or {}).get("results") or []
        with conn.transaction():
            for item, word in zip(chunk, words):
                if word in ("kept", "same", "older"):
                    n = conn.execute("SELECT n FROM people_card WHERE id = %s", (item["id"],)).fetchone()[0]
                    conn.execute("INSERT INTO people_there (remote, id, n, brought) VALUES (%s, %s, %s, true) "
                                 "ON CONFLICT (remote, id) DO UPDATE SET n = EXCLUDED.n, brought = true, "
                                 "at = current_date", (remote.id, item["id"], n))
                    sent += word == "kept"
            if "off" in words:            # после off сервер ждёт 7 дней
                _server_note(conn, remote.id, off_until=(date.today() + timedelta(days=7)).isoformat())
                return sent
    with conn.transaction():
        _server_note(conn, remote.id, brought_day=today)
    return sent


def clear(conn) -> dict:
    """«Очистить»: все «Не встречались» без пометок уходят; остаётся порог."""
    gone = 0
    with conn.transaction():
        for (kid,) in conn.execute(
                "SELECT c.id FROM people_card c WHERE c.signed IS NOT NULL AND NOT EXISTS (SELECT 1 FROM person_key k "
                "WHERE k.id = c.id) AND NOT EXISTS (SELECT 1 FROM people_note n WHERE n.who = c.id AND "
                "(n.label IS NOT NULL OR n.one IS NOT NULL OR cardinality(coalesce(n.apart, '{}')) > 0)) "
                "AND NOT (c.id = ANY(%s))", (people.of_known(conn),)).fetchall():
            people.threshold(conn, kid)
            conn.execute("DELETE FROM people_note WHERE who = %s", (kid,))
            gone += 1
    return {"cleared": gone}


def _delete_by_token(conn, remote, kid: str, transport, *, but: tuple[str, ...] = ()) -> bool:
    """DELETE /people/cards/me: the cards of every own id leave this server, so do their rows here, but not those of
    but (their signed revocations go next). True — done. repairs-net-4: a server that kept the card (`held`: another
    uid of it presented the id first) marks the row `held`: the Profile asks for the password to sign a revocation. A
    held card of a former id has no key to sign with: it stays the old card it was."""
    answer = transport.request("DELETE", "/api/v1/people/cards/me")
    if answer.status not in (200, 204, 404):
        return False
    body = answer.json() if answer.status == 200 else None
    said = body.get("held") or [] if isinstance(body, dict) else []
    held = [h for h in said if isinstance(h, str) and h not in but]
    conn.execute("UPDATE people_there SET want = id <> %(own)s, result = 'held' WHERE remote = %(r)s "
                 "AND id = ANY(%(held)s) AND NOT want AND result IN ('remove', 'unshow')",
                 {"own": kid, "r": remote.id, "held": held})
    conn.execute("DELETE FROM people_there WHERE remote = %(r)s AND NOT (id = ANY(%(stay)s)) AND CASE WHEN want "
                 "THEN id <> %(own)s ELSE result IN ('remove', 'unshow') END",                  # repairs-net-5
                 {"own": kid, "r": remote.id, "stay": [*held, *but]})
    return kid not in held


def _put(transport, env: dict, mine: list[str]) -> str | None:
    answer = transport.request("PUT", "/api/v1/people/cards", json_body={"cards": [env], "mine": mine})
    if answer.status == 403:
        return "removed"
    if answer.status != 200:
        return None
    results = (answer.json() or {}).get("results") or []
    return results[0] if results and isinstance(results[0], str) else None


# --- Минутный предел PUT /people/cards (10 запросов в минуту на человека) ---

_PUTS: dict[str, deque] = {}


def allow_put(uid: uuid.UUID, *, now: float | None = None) -> bool:
    now = time.monotonic() if now is None else now
    held = _PUTS.setdefault(str(uid), deque())
    while held and now - held[0] > 60:
        held.popleft()
    if len(held) >= limits.CARD_PUTS_A_MINUTE:
        return False
    held.append(now)
    return True
