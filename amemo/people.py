"""«Люди» своего amemo (net-4; спецификация 2026-12-24-amemo-people-directory-design, «Что видит человек», «Имена»,
«Кто кому кто»).

Строка «Людей» — один человек здесь: пока id людей неизвестен (до net-6) — его `uid`. «Люди» только читают записи,
имена и подписи и никогда их не меняют: «Имя у меня», номер у тёзок, «Убрать», «Один человек», «Разделить» и «Разные
люди» лежат в `people_note` и с компьютера не уходят. Агенту, модели и серверу команды ничего из этого не отдаётся:
адреса — только человек своего приложения (service/http_people.py, session.person_only), MCP-инструмента нет.

- **Номер.** Равные после `names.fold` имена различает номер по порядку появления здесь (`people_note.first_at` — время
  первого пакета человека): первый без номера, дальше «Анна (2)». Номер хранится и не сдвигается, когда кого-то
  убрали; новое имя после переименования получает номер заново.
- **«Знакомы: X»** — человек писал в облачном кристалле X, который у меня есть (`remote.crystal`). Считается запросом
  и не хранится. Записи личных кристаллов и подборок «знакомства» не доказывают.
- **«Похожее имя»** — равны после `fold`, или в обоих два слова и больше и все слова одного есть в другом. Строка стоит
  у того, кто появился позже, и называет раннего; её убирают «Один человек» и «Разные люди».
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime

import psycopg

from . import names
from .ids import uuid7

ID = re.compile(r"^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$")
UID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
LABEL_MAX = 80
PAGE = 200


class PeopleError(ValueError):
    """Отказ «Людей»: code — код ответа службы (bad_request, not_found)."""

    def __init__(self, message: str, *, code: str = "bad_request", status: int = 400):
        super().__init__(message)
        self.code, self.status = code, status


def _who(who) -> str:
    text = str(who or "").strip()
    if ID.match(text):
        return text
    try:
        return str(uuid.UUID(text))
    except ValueError:
        raise PeopleError("who: a person id of 43 characters or a uid", code="bad_request") from None


def similar(a: str | None, b: str | None) -> bool:
    """Два имени похожи: равны после fold, или в каждом два слова и больше и все слова одного есть в другом."""
    fa, fb = names.fold(a or ""), names.fold(b or "")
    if not fa or not fb:
        return False
    if fa == fb:
        return True
    wa, wb = set(fa.split()), set(fb.split())
    return len(wa) >= 2 and len(wb) >= 2 and (wa <= wb or wb <= wa)


def refresh(conn: psycopg.Connection) -> None:
    """Заметка каждому человеку с именем, у которого её ещё нет (время появления — его первый пакет), и номер тем,
    у кого его нет или чьё имя теперь другое. Номер раз выданный не сдвигается."""
    with conn.transaction():
        conn.execute("LOCK TABLE people_note IN SHARE ROW EXCLUSIVE MODE")
        conn.execute(
            "INSERT INTO people_note (who, first_at) "
            "SELECT p.uid::text, coalesce((SELECT min(cs.created_at) FROM changeset cs WHERE cs.person = p.uid), now()) "
            "FROM person p WHERE nullif(btrim(p.name), '') IS NOT NULL "
            "AND NOT EXISTS (SELECT 1 FROM people_note n WHERE n.who = p.uid::text)")
        rows = conn.execute(
            "SELECT n.who, p.name, n.num, n.num_key FROM people_note n JOIN person p ON p.uid::text = n.who "
            "ORDER BY n.first_at, n.who").fetchall()
        top: dict[str, int] = {}
        for _, name, num, key in rows:
            if num is not None and key:
                top[key] = max(top.get(key, 0), num)
        for who, name, num, key in rows:
            want = names.fold(name or "")
            if not want or (num is not None and key == want):
                continue
            top[want] = top.get(want, 0) + 1
            conn.execute("UPDATE people_note SET num = %s, num_key = %s WHERE who = %s", (top[want], want, who))


def _people(conn) -> list[dict]:
    """Все люди с именем и их заметки, по порядку появления."""
    rows = conn.execute(
        "SELECT p.uid::text, p.name, p.agent, n.label, n.one, coalesce(n.apart, '{}'), n.removed_at, n.num, n.first_at "
        "FROM person p JOIN people_note n ON n.who = p.uid::text WHERE nullif(btrim(p.name), '') IS NOT NULL "
        "ORDER BY n.first_at, p.uid").fetchall()
    return [{"who": who, "name": name, "agent": agent, "label": label, "one": one, "apart": list(apart),
             "removed": removed is not None, "num": num, "first_at": first}
            for who, name, agent, label, one, apart, removed, num, first in rows]


def _met(conn, uids: list[str]) -> dict[str, list[dict]]:
    """Облачные кристаллы, где писал каждый uid: [{crystal, host}]; host — только у кристаллов с равным именем."""
    if not uids:
        return {}
    rows = conn.execute(
        "SELECT DISTINCT cs.person::text, c.id, c.name, r.url FROM changeset cs "
        "JOIN atom_revision ar ON ar.changeset_id = cs.id JOIN atom a ON a.id = ar.atom_id "
        "JOIN crystal c ON c.id = a.crystal JOIN remote r ON r.crystal = c.id "
        "WHERE cs.person = ANY(%s::uuid[]) ORDER BY c.name", (uids,)).fetchall()
    counts: dict[str, set] = {}
    for _, cid, cname, _ in rows:
        counts.setdefault(names.fold(cname or ""), set()).add(cid)
    out: dict[str, list[dict]] = {}
    for uid, _, cname, url in rows:
        twin = len(counts.get(names.fold(cname or ""), ())) > 1
        host = re.sub(r"^[a-z]+://", "", url or "").split("/")[0] if twin else None
        out.setdefault(uid, []).append({"crystal": cname, "host": host})
    return out


def _shown(p: dict) -> dict:
    """Имя, номер (только больше 1) и «Имя у меня» строки."""
    return {"who": p["who"], "name": p["name"], "num": p["num"] if (p["num"] or 0) > 1 else None,
            "label": p["label"]}


def _like(p: dict, everyone: list[dict], met: dict) -> dict | None:
    """Ранний человек с похожим именем: строка стоит у позднего. Убирают её «Один человек» и «Разные люди»."""
    for q in everyone:
        if q["who"] == p["who"]:
            return None                      # дальше — те, кто появился позже
        if (p["one"] is not None and q["one"] == p["one"]) or q["who"] in p["apart"] or p["who"] in q["apart"]:
            continue
        if similar(p["name"], q["name"]):
            place = (met.get(q["who"]) or [{}])[0].get("crystal")
            return {"who": q["who"], "name": q["name"], "num": _shown(q)["num"], "crystal": place, "why": "name",
                    "since": q["first_at"].date().isoformat() if isinstance(q["first_at"], datetime) else None}
    return None


def _ids(conn, uid: str) -> list[dict]:
    """id человека, которые назвал кристалл (bound — нынешний, replaced — «раньше»), и мои решения: пусто до net-6."""
    rows = conn.execute(
        "SELECT k.id, k.state, k.since, c.name FROM person_key k LEFT JOIN crystal c ON c.id = k.crystal "
        "WHERE k.person = %s AND k.state IN ('own', 'bound', 'accepted', 'replaced') ORDER BY k.since",
        (uid,)).fetchall() if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] else []
    out = []
    for kid, state, since, crystal in rows:
        item = {"id": kid, "now": state != "replaced", "by": crystal}
        if state == "replaced":
            item["until"] = since.date().isoformat()
        out.append(item)
    return out


def _group(everyone: list[dict]) -> list[list[dict]]:
    """Строки «Людей»: люди с одним значением `one` — одна строка; внутри по порядку появления."""
    rows: dict[object, list[dict]] = {}
    for p in everyone:
        rows.setdefault(p["one"] or p["who"], []).append(p)
    return list(rows.values())


def _row(group: list[dict], met: dict) -> dict:
    """Одна строка: имя позднего (новейшее), «Знакомы» — всех вместе; прежние — в `also`."""
    main = group[-1]
    places, seen = [], set()
    for p in group:
        for m in met.get(p["who"], []):
            if (m["crystal"], m["host"]) not in seen:
                seen.add((m["crystal"], m["host"]))
                places.append(m)
    return {**_shown(main), "met": places, "removed": main["removed"],
            "also": [_shown(p) for p in group[:-1]]}


def listing(conn: psycopg.Connection, me: str | None, *, q: str | None = None, group: str | None = None) -> dict:
    """«Люди»: своя строка, «Знакомы», число убранных (и они сами при group=removed). q ищет по имени и «Имени у
    меня»."""
    refresh(conn)
    everyone = _people(conn)
    met = _met(conn, [p["who"] for p in everyone])
    needle = names.fold(q or "")
    mine = next((p for p in everyone if p["who"] == me), None)
    rows = [g for g in _group(everyone) if not any(p["who"] == me for p in g)]
    if needle:
        rows = [g for g in rows if any(needle in names.fold(f"{p['name']} {p['label'] or ''}") for p in g)]
    removed = [g for g in rows if g[-1]["removed"]]
    known = [g for g in rows if not g[-1]["removed"] and any(met.get(p["who"]) for p in g)]
    out = {"me": _row([mine], met) if mine else None, "met": [_row(g, met) for g in known[:PAGE]],
           "met_count": len(known), "removed": len(removed)}
    if group == "removed":
        out["removed_rows"] = [_row(g, met) for g in removed[:PAGE]]
    return out


def _find(everyone: list[dict], who: str) -> dict:
    for p in everyone:
        if p["who"] == who:
            return p
    raise PeopleError("this person is not known here", code="not_found", status=404)


def _uid_of(conn, who: str) -> str:
    """uid по id (person_key) или сам uid."""
    if ID.match(who):
        row = conn.execute("SELECT person::text FROM person_key WHERE id = %s ORDER BY since DESC LIMIT 1",
                           (who,)).fetchone() if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] else None
        if row is None:
            raise PeopleError("this person is not known here", code="not_found", status=404)
        return row[0]
    return who


def person(conn: psycopg.Connection, who, me: str | None) -> dict:
    """Страница человека: имя, номер, «Имя у меня», «Знакомы», id, похожее имя, убран ли."""
    refresh(conn)
    uid = _uid_of(conn, _who(who))
    everyone = _people(conn)
    p = _find(everyone, uid)
    met = _met(conn, [x["who"] for x in everyone])
    group = [x for x in everyone if p["one"] is not None and x["one"] == p["one"]] or [p]
    row = _row(group, met)
    return {**row, "who": p["who"], "name": p["name"], "num": _shown(p)["num"], "label": p["label"],
            "me": p["who"] == me, "ids": _ids(conn, uid), "like": None if p["who"] == me else _like(p, everyone, met),
            "same_id": None, "card": None}


def _note(conn, who: str) -> None:
    refresh(conn)
    if conn.execute("SELECT 1 FROM people_note WHERE who = %s", (who,)).fetchone() is None:
        raise PeopleError("this person is not known here", code="not_found", status=404)


def set_label(conn: psycopg.Connection, who, label) -> None:
    """«Имя у меня»: пусто — снять. Правило имён (names.plain), до 80 знаков."""
    uid = _uid_of(conn, _who(who))
    if label is not None and not isinstance(label, str):
        raise PeopleError("label: a text or null")
    text = (label or "").strip() or None
    if text is not None:
        try:
            names.plain(text)
        except names.NotPlain:
            raise PeopleError("the name has a hidden character", code="hidden_character") from None
        if len(text) > LABEL_MAX:
            raise PeopleError(f"label: up to {LABEL_MAX} characters")
    with conn.transaction():
        _note(conn, uid)
        conn.execute("UPDATE people_note SET label = %s WHERE who = %s", (text, uid))


def remove(conn: psycopg.Connection, who, *, back: bool = False) -> None:
    """«Убрать» и «Вернуть»: только пометка здесь; записи, имена у них и подписи не меняются."""
    uid = _uid_of(conn, _who(who))
    with conn.transaction():
        _note(conn, uid)
        conn.execute("UPDATE people_note SET removed_at = CASE WHEN %s THEN NULL ELSE coalesce(removed_at, now()) END "
                     "WHERE who = %s", (back, uid))


def one(conn: psycopg.Connection, who, other) -> None:
    """«Один человек с…»: оба получают одно значение `one` (если у одного оно уже есть — его)."""
    a, b = _uid_of(conn, _who(who)), _uid_of(conn, _who(other))
    if a == b:
        raise PeopleError("with: another person")
    with conn.transaction():
        _note(conn, a)
        _note(conn, b)
        held = conn.execute("SELECT one FROM people_note WHERE who = ANY(%s) AND one IS NOT NULL ORDER BY first_at "
                            "LIMIT 1", ([a, b],)).fetchone()
        value = held[0] if held else uuid7()
        olds = [r[0] for r in conn.execute("SELECT DISTINCT one FROM people_note WHERE who = ANY(%s) AND one IS NOT NULL",
                                           ([a, b],)).fetchall()]
        conn.execute("UPDATE people_note SET one = %s WHERE who = ANY(%s) OR one = ANY(%s)", (value, [a, b], olds))
        conn.execute("UPDATE people_note SET apart = array_remove(array_remove(apart, %s), %s) WHERE who = ANY(%s)",
                     (a, b, [a, b]))


def separate(conn: psycopg.Connection, who) -> None:
    """«Разделить»: человек уходит из общей строки; оставшийся один — тоже сам по себе. Прежние вместе — «разные»."""
    uid = _uid_of(conn, _who(who))
    with conn.transaction():
        _note(conn, uid)
        row = conn.execute("SELECT one FROM people_note WHERE who = %s", (uid,)).fetchone()
        if row[0] is None:
            return
        others = [r[0] for r in conn.execute("SELECT who FROM people_note WHERE one = %s AND who <> %s",
                                             (row[0], uid)).fetchall()]
        conn.execute("UPDATE people_note SET one = NULL WHERE who = %s", (uid,))
        conn.execute("UPDATE people_note SET one = NULL WHERE one = %s AND (SELECT count(*) FROM people_note "
                     "WHERE one = %s) = 1", (row[0], row[0]))
        for other in others:
            _apart(conn, uid, other)


def _apart(conn, a: str, b: str) -> None:
    for x, y in ((a, b), (b, a)):
        conn.execute("UPDATE people_note SET apart = array_append(coalesce(apart, '{}'), %s) "
                     "WHERE who = %s AND NOT (%s = ANY(coalesce(apart, '{}')))", (y, x, y))


def apart(conn: psycopg.Connection, who, other) -> None:
    """«Разные люди»: строка «Похожее имя» между этими двумя больше не стоит."""
    a, b = _uid_of(conn, _who(who)), _uid_of(conn, _who(other))
    if a == b:
        raise PeopleError("from: another person")
    with conn.transaction():
        _note(conn, a)
        _note(conn, b)
        _apart(conn, a, b)


def moved(conn: psycopg.Connection, old, new) -> None:
    """identity.adopt: заметка прежнего uid переходит к новому; у нового своя — остаётся она, пустые поля берутся из
    прежней. Зовётся в транзакции adopt."""
    if conn.execute("SELECT to_regclass('people_note')").fetchone()[0] is None:
        return
    old, new = str(old), str(new)
    if old == new:
        return
    if conn.execute("SELECT 1 FROM people_note WHERE who = %s", (new,)).fetchone() is None:
        conn.execute("UPDATE people_note SET who = %s WHERE who = %s", (new, old))
    else:
        conn.execute("UPDATE people_note n SET label = coalesce(n.label, o.label), one = coalesce(n.one, o.one), "
                     "draft = coalesce(n.draft, o.draft), first_at = least(n.first_at, o.first_at) "
                     "FROM people_note o WHERE n.who = %s AND o.who = %s", (new, old))
        conn.execute("DELETE FROM people_note WHERE who = %s", (old,))
    conn.execute("UPDATE people_note SET apart = array_replace(apart, %s, %s) WHERE %s = ANY(apart)", (old, new, old))


def decorate(conn: psycopg.Connection, persons) -> None:
    """Своя служба, ответ человеку: к каждому {uid, name} — `num` (у тёзок, больше 1) и `label` («Имя у меня»).
    Агентам и на сервере не зовётся: там имя как сегодня."""
    persons = [p for p in persons if isinstance(p, dict) and p.get("uid")]
    if not persons or conn.execute("SELECT to_regclass('people_note')").fetchone()[0] is None:
        return
    rows = dict((who, (num, label)) for who, num, label in conn.execute(
        "SELECT who, num, label FROM people_note WHERE who = ANY(%s)",
        (list({str(p["uid"]) for p in persons}),)).fetchall())
    for p in persons:
        num, label = rows.get(str(p["uid"]), (None, None))
        p["num"] = num if (num or 0) > 1 else None
        p["label"] = label


def shown(conn: psycopg.Connection, uid) -> dict:
    """Другим частям (заявки, участники, «Анна правит»): имя с номером, «Имя у меня» и кристаллы «Знакомы»."""
    refresh(conn)
    everyone = _people(conn)
    p = _find(everyone, str(uid))
    return {**_shown(p), "met": _met(conn, [p["who"]]).get(p["who"], [])}
