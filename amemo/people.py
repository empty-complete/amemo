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
- **Обе визитки.** Прежняя называет новую (`now`), новая — прежнюю (`was`): один человек без нажатия, у всех, до кого
  дошли обе (`_join_proven`). Одной стороны мало. «Разделить», «Разные люди» и «Нет» сильнее.
"""
from __future__ import annotations

import hashlib
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from . import authorship, identity, names
from .ids import uuid7

ID = re.compile(r"^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$")
UID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
LABEL_MAX = 80
# «Сайт» и «Ссылка» визитки (a20): подписанные поля без своих столбцов в people_card, читаются из signed (more)
MORE, MORE_MAX = ("site", "link"), 80
PAGE = 200                                    # строк одной группы «Людей», пока не нажали «Показать ещё»
PAGE_MAX = 10_000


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


# whose id it is (signatures-2): the own row first, then the row presented first; a bundle's word last. Others can
# learn an id only after it was presented, so the earliest row is the holder. repairs-net-0: crystals are compared
# by when this computer first heard of the id there (min seen per id and crystal: seen is always a local time), and
# the server's since orders the rows only inside one crystal, so a server cannot win by a date it writes itself.
# person_key rows only, column names bare.
HOLDER_FIRST = "min(seen) OVER (PARTITION BY id, crystal), since"
HOLDER_ORDER = f"(state = 'own') DESC, (by = 'import'), {HOLDER_FIRST}"
HOLDER_ORDER_K = ("(k.state = 'own') DESC, (k.by = 'import'), min(k.seen) OVER (PARTITION BY k.id, k.crystal), "
                  "k.since")                                                       # the same, for the alias k


_NUMBER = re.compile(r"\s*\(\s*\d+\s*\)\s*$")


def similar(a: str | None, b: str | None) -> bool:
    """Два имени похожи: равны после fold, или в каждом два слова и больше и все слова одного есть в другом. Номер
    в конце («Анна (2)») не в счёт: так взятое имя не отличить от показанного имени второй Анны."""
    fa, fb = names.fold(_NUMBER.sub("", a or "")), names.fold(_NUMBER.sub("", b or ""))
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
            # после первого заполнения время появления — сейчас: пакет с давней датой (сервер, подключённый позже)
            # не встаёт раньше тех, кого здесь уже знают
            "SELECT p.uid::text, CASE WHEN EXISTS (SELECT 1 FROM people_note) THEN now() ELSE "
            "coalesce((SELECT min(cs.created_at) FROM changeset cs WHERE cs.person = p.uid), now()) END "
            "FROM person p WHERE nullif(btrim(p.name), '') IS NOT NULL "
            "AND NOT EXISTS (SELECT 1 FROM people_note n WHERE n.who = p.uid::text)")
        # визитка, чей id не назван ни одним человеком здесь, — своя строка по id (net-12)
        conn.execute(
            "INSERT INTO people_note (who, first_at) SELECT c.id, c.got_at FROM people_card c "
            f"WHERE {_CARD_ONLY} AND NOT EXISTS (SELECT 1 FROM people_note n WHERE n.who = c.id)")
        if conn.execute("SELECT to_regclass('person_key')").fetchone()[0]:
            _accept_once(conn)
        rows = conn.execute(
            "SELECT n.who, coalesce(p.name, c.name), n.num, n.num_key FROM people_note n "
            "LEFT JOIN person p ON p.uid::text = n.who LEFT JOIN people_card c ON c.id = n.who AND c.signed IS NOT NULL "
            "WHERE p.uid IS NOT NULL OR c.id IS NOT NULL ORDER BY n.first_at, n.who").fetchall()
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


# визитка без человека здесь: подписана, не отзыв и не указатель, её id не назван ни у одного uid
_CARD_ONLY = ("c.signed IS NOT NULL AND NOT c.gone AND c.name IS NOT NULL AND NOT EXISTS (SELECT 1 FROM person_key k "
              "WHERE k.id = c.id AND k.state IN ('own', 'bound', 'replaced'))")


def _people(conn) -> list[dict]:
    """Все люди с именем и их заметки, по порядку появления; с ними — визитки, чей id не назван ни у одного uid. У
    указателя имени нет: его строка стоит, только если я назвал или соединил этот id, вместо имени — начало id."""
    from . import keys

    rows = conn.execute(
        "SELECT p.uid::text, p.name, p.agent, n.label, n.one, coalesce(n.apart, '{}'), n.removed_at, n.num, n.first_at "
        "FROM person p JOIN people_note n ON n.who = p.uid::text WHERE nullif(btrim(p.name), '') IS NOT NULL "
        "UNION ALL SELECT c.id, c.name, NULL, n.label, n.one, coalesce(n.apart, '{}'), n.removed_at, n.num, n.first_at "
        f"FROM people_card c JOIN people_note n ON n.who = c.id WHERE {_CARD_ONLY} "
        "UNION ALL SELECT c.id, NULL, NULL, n.label, n.one, coalesce(n.apart, '{}'), n.removed_at, n.num, n.first_at "
        "FROM people_card c JOIN people_note n ON n.who = c.id WHERE c.signed IS NOT NULL AND c.now_id IS NOT NULL "
        "AND (n.label IS NOT NULL OR n.one IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM person_key k WHERE k.id = c.id "
        "AND k.state IN ('own', 'bound', 'replaced')) ORDER BY 9, 1").fetchall()
    out = [{"who": who, "name": name or keys.shown(who)[:4], "agent": agent, "label": label, "one": one,
            "apart": list(apart), "removed": removed is not None, "num": num if name else None, "first_at": first}
           for who, name, agent, label, one, apart, removed, num, first in rows]
    cards = _cards(conn)
    for p in out:
        p["card"] = cards.get(p["who"])
    return _join_proven(conn, out)


WAS_MAX = 3                             # прежних id в визитке, и столько же шагов от прежней к новой

# Both signed cards name each other: the former one is a pointer (now), the new one has it in `was`. The pointer may
# lead there through the pointers of the ids in between (via), at most WAS_MAX steps, so a circle ends too. Not counted
# when a crystal of mine barred the former id or one in between, or when it or I (crystal NULL: my own former id,
# perhaps stolen) named a successor for it outside this way; an id of the same person there is no other successor.
# Rows: (former id, new id, day of the pointer, via).
_PROVEN = (
    "WITH RECURSIVE way (was_id, next_id, at, via) AS ("
    "SELECT o.id, o.now_id, o.at, '{}'::text[] FROM people_card o WHERE o.signed IS NOT NULL AND o.now_id IS NOT NULL "
    "UNION ALL SELECT w.was_id, o.now_id, w.at, w.via || o.id FROM way w JOIN people_card o ON o.id = w.next_id "
    f"WHERE o.signed IS NOT NULL AND o.now_id IS NOT NULL AND cardinality(w.via) < {WAS_MAX - 1}) "
    "SELECT w.was_id, n.id, w.at, w.via FROM way w JOIN people_card n ON n.id = w.next_id "
    "WHERE n.signed IS NOT NULL AND NOT n.gone AND n.now_id IS NULL AND w.was_id = ANY(n.was) "
    "AND NOT EXISTS (SELECT 1 FROM person_key k WHERE k.id = ANY(w.was_id || w.via) AND k.state = 'barred') "
    "AND NOT EXISTS (SELECT 1 FROM person_key k WHERE k.id = ANY(w.was_id || w.via) AND k.state = 'replaced' "
    "AND coalesce(k.next_id, (SELECT b.id FROM person_key b WHERE b.person = k.person AND b.crystal = k.crystal "
    "AND b.state = 'bound')) <> ALL(w.via || n.id) AND NOT EXISTS (SELECT 1 FROM person_key m "
    "WHERE m.person = k.person AND m.crystal IS NOT DISTINCT FROM k.crystal AND m.id = ANY(w.via || n.id) "
    "AND m.id <> k.id AND m.state IN ('own', 'bound', 'replaced'))) ORDER BY w.at, w.was_id")


def _own_former(conn, kid: str) -> list[str]:
    """Прежние id своего id, доказанные обеими визитками, ближний первым: указатель следующего ведёт через него."""
    found = [(len(via), old) for old, new, _, via in conn.execute(_PROVEN).fetchall() if new == kid]
    return [old for _, old in sorted(found, key=lambda x: x[0])]


def of_known(conn) -> list[str]:
    """Новые id, чья визитка — по обеим визиткам — визитка знакомого, названного мной или соединённого: прежний id
    назван у uid здесь или отмечен; с ними id между прежним и новым, без их указателей связь пропала бы. Само
    соединение не хранится, поэтому «Очистить» и пределы дома спрашивают здесь."""
    rows = conn.execute(
        f"SELECT b.now_id, b.via FROM ({_PROVEN}) b (was_id, now_id, at, via) WHERE EXISTS (SELECT 1 FROM person_key k "
        "WHERE k.id = b.was_id) OR EXISTS (SELECT 1 FROM people_note n WHERE n.who = b.was_id AND (n.label IS NOT NULL "
        "OR n.one IS NOT NULL OR cardinality(coalesce(n.apart, '{}')) > 0))").fetchall()
    return sorted({kid for new, via in rows for kid in (new, *via)})


def _owners(conn, kids: list[str]) -> dict[str, tuple[str, bool]]:
    """Whose row an id is here: {id: (uid, sure)}; an id nobody holds is not in the answer (its row is the id itself).
    sure is False for the word of a server outside its crystal: texts of this uid lie in a crystal that does not name
    the id for it, or another server names an id for this uid and not this one. My own word (crystal NULL) is always
    sure."""
    first: dict[str, str] = {}
    named: dict[tuple, set] = {}
    for kid, uid, crystal in conn.execute(
            "SELECT id, person::text, crystal::text FROM person_key WHERE id = ANY(%s) "
            f"AND state IN ('own', 'bound', 'replaced') ORDER BY {HOLDER_ORDER}", (kids,)).fetchall():
        first.setdefault(kid, uid)
        named.setdefault((kid, uid), set()).add(crystal)
    ask = sorted({uid for kid, uid in first.items() if None not in named[kid, uid]})
    places: dict[str, set] = {}
    for uid, crystal in conn.execute(
            "SELECT cs.person::text, a.crystal::text FROM changeset cs JOIN atom_revision ar "
            "ON ar.changeset_id = cs.id JOIN atom a ON a.id = ar.atom_id WHERE cs.person = ANY(%(u)s::uuid[]) "
            "UNION SELECT person::text, crystal::text FROM person_key WHERE person = ANY(%(u)s::uuid[]) "
            "AND crystal IS NOT NULL AND by <> 'import' AND state IN ('bound', 'replaced')",
            {"u": ask}).fetchall() if ask else []:
        places.setdefault(uid, set()).add(crystal)
    return {kid: (uid, None in named[kid, uid] or places.get(uid, set()) <= named[kid, uid])
            for kid, uid in first.items()}


def _join_proven(conn, everyone: list[dict]) -> list[dict]:
    """«Обе Pass Card» (net-13): the row of a former id and the row of the new one get one `group`. Counted each time,
    kept nowhere, so a ban that comes later takes it off; what the person parted by hand stays apart. `was` of the new
    row — [(former id, day)], `next` of the former row, when it stands here — [(new id, day, former id)]."""
    for p in everyone:
        p["group"] = p["one"] or p["who"]
    pairs = conn.execute(_PROVEN).fetchall()
    if not pairs:
        return everyone
    ids = sorted({kid for old, new, _, via in pairs for kid in (old, new, *via)})
    owners = _owners(conn, ids)
    # an id can have a note of its own from the time before a crystal named it for a uid
    parted = {who: set(apart) for who, apart in conn.execute(
        "SELECT who, coalesce(apart, '{}') FROM people_note WHERE who = ANY(%s)", (ids,)).fetchall()}
    parted |= {p["who"]: set(p["apart"]) for p in everyone}
    rows = {p["who"]: p for p in everyone}
    lines: dict[object, list[dict]] = {}
    for p in everyone:
        lines.setdefault(p["group"], []).append(p)

    def by_hand(left, right) -> bool:
        return any(y in parted.get(x, ()) or x in parted.get(y, ()) for x in left for y in right)

    for old, new, day, via in pairs:
        (a, a_sure), (b, b_sure) = owners.get(old, (old, True)), owners.get(new, (new, True))
        if a == b or not (a_sure and b_sure) or b not in rows or by_hand({old, a}, {new, b}):
            continue
        # what holds for the two ends holds for every id between them
        between = [owners.get(kid, (kid, True)) for kid in via]
        if not all(sure for _, sure in between) or by_hand({*via, *(who for who, _ in between)}, {old, a, new, b}):
            continue
        past, now = rows.get(a), rows[b]
        if past is not None:
            if past["group"] != now["group"]:
                left, right = lines[past["group"]], lines[now["group"]]
                if by_hand([p["who"] for p in left], [p["who"] for p in right]):
                    continue
                del lines[past["group"]]
                for p in left:
                    p["group"] = now["group"]
                right += left
            past.setdefault("next", []).append((new, day, old))
        now.setdefault("was", []).append((old, day))
    return everyone


def _cards(conn) -> dict[str, dict]:
    """Визитки по тому, кому они принадлежат здесь: uid (через person_key) или сам id. card: {id, name, about, site,
    link, at, gone, crystal, by, others}: crystal — облачный кристалл, давший её первым; by — кристалл, назвавший этот
    id. Строка signed читается только у визиток с «Сайтом» или «Ссылкой».

    signatures-3: ids, named by different crystals, never compete by date. The card of a person is the card of the
    own id, then of the id a crystal named here first (bound, then replaced: a replaced id only when the current
    one has none); a crystal connected later cannot put its card in place of a known one. The cards of the other
    ids of the person are in `others`, each with the crystal that named its id («по словам: …»)."""
    rows = conn.execute(
        "SELECT coalesce(k.person::text, c.id), k.state, k.seen, kc.name, c.name, c.about, c.at, c.gone, "
        "coalesce(r.crystal_name, r.name), c.id, CASE WHEN position('\"site\":' in c.signed) > 0 OR "
        "position('\"link\":' in c.signed) > 0 THEN c.signed END "
        "FROM people_card c LEFT JOIN LATERAL (SELECT person, state, "
        "min(seen) OVER (PARTITION BY id, crystal) AS seen, "
        "crystal FROM person_key k WHERE k.id = c.id AND k.state IN ('own', 'bound', 'replaced') "
        f"ORDER BY {HOLDER_ORDER_K} LIMIT 1) k ON true LEFT JOIN crystal kc ON kc.id = k.crystal "
        "LEFT JOIN remote r ON r.id = c.source WHERE c.signed IS NOT NULL AND c.now_id IS NULL "
        "ORDER BY c.at, c.n").fetchall()
    rank = {"own": 0, "bound": 1, None: 1, "replaced": 2}
    found: dict[str, list] = {}
    for who, state, seen, by, name, about, at, gone, crystal, kid, signed in rows:
        card = {"id": kid, "name": name, "about": about, **more(signed), "at": at.isoformat() if at else None,
                "gone": gone, "crystal": crystal, "by": by}
        order = (rank.get(state, 1), seen is None, seen.timestamp() if seen is not None else 0.0)
        found.setdefault(who, []).append((order, card))
    out: dict[str, dict] = {}
    for who, cards in found.items():
        cards.sort(key=lambda x: x[0])
        first = dict(cards[0][1])
        others = [c for order, c in cards[1:] if order[0] < 2]      # a replaced id's card: only in place of none
        if others:
            first["others"] = others
        out[who] = first
    return out


def _met(conn, uids: list[str]) -> dict[str, list[dict]]:
    """Облачные кристаллы, где писал каждый uid: [{crystal, host}]; host — только у кристаллов с равным именем."""
    uids = [u for u in uids if not ID.match(u)]         # a card without a person here has its id, not a uid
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


def _writers(conn, uids: list[str]) -> dict[str, list[str]]:
    """Имена человека и отдельно его программ на сервере. У программы отбор один на всех участников."""
    rows = conn.execute(
        "SELECT DISTINCT cs.person::text, cs.agent FROM changeset cs WHERE cs.person = ANY(%s::uuid[]) "
        "AND (left(cs.agent, 7) = 'person:' OR cs.agent LIKE 'model:%%.%%')",
        ([u for u in uids if not ID.match(u)],)).fetchall()
    out: dict[str, list[str]] = {}
    for uid, name in rows:
        writer = identity.at_home(name)
        if (writer != name or name.startswith("person:")) and authorship.WRITER.fullmatch(writer):
            out.setdefault(uid, []).append(writer)
    return out


def _shown(p: dict) -> dict:
    """Имя, номер (только больше 1) и «Имя у меня» строки."""
    return {"who": p["who"], "name": p["name"], "num": p["num"] if (p["num"] or 0) > 1 else None,
            "label": p["label"]}


_EDGE = ".,;:!?()[]{}<>«»\"'"


def addresses(text: str | None) -> set[str]:
    """Адреса в «О себе» (net-12, «Тот же адрес»): слово с точкой внутри или слово после @; без регистра, схемы,
    `www.` и косой черты в конце. «anna@lab.ru» — одно слово с точкой: адрес целиком."""
    out: set[str] = set()
    words = (text or "").split()
    for i, raw in enumerate(words):
        word = raw.strip(_EDGE)
        if word == "@" and i + 1 < len(words):
            word = words[i + 1].strip(_EDGE)
        elif word.startswith("@") and "." not in word:
            word = word[1:]
        elif "." not in word.strip("."):
            continue
        word = re.sub(r"^[a-z][a-z0-9+.-]*://", "", word.lower())
        word = word.removeprefix("www.").rstrip("/").strip(_EDGE)
        if word:
            out.add(word)
    return out


def _like(p: dict, everyone: list[dict], met: dict, me: str | None = None) -> dict | None:
    """Другой человек с похожим именем, ранний первым: строка стоит у обоих (лишняя строка не вредит, пропущенная —
    да). Убирают её «Один человек» и «Разные люди». Нет похожего имени — тот же адрес в «О себе», «Сайте» или «Ссылке»,
    но только с теми, кто знаком, назван мной, или со мной (why: address)."""
    def free(q):
        return not (_line(q) == _line(p) or q["who"] in p["apart"] or p["who"] in q["apart"])

    def line(q, why):
        place = (met.get(q["who"]) or [{}])[0].get("crystal")
        return {"who": q["who"], "name": q["name"], "num": _shown(q)["num"], "crystal": place, "why": why,
                "since": q["first_at"].date().isoformat() if isinstance(q["first_at"], datetime) else None}

    for q in everyone:
        if free(q) and similar(p["name"], q["name"]):
            return line(q, "name")
    def named(x) -> set[str]:
        card = x.get("card") or {}
        return set() if card.get("gone") else set().union(*(addresses(card.get(f)) for f in ("about", *MORE)))

    mine = named(p)
    if mine:
        for q in everyone:
            if free(q) and (met.get(q["who"]) or q["label"] or q["who"] == me) and mine & named(q):
                return line(q, "address")
    return None


def _ids(conn, uid: str) -> list[dict]:
    """id человека, которые назвал кристалл (bound — нынешний, replaced — «раньше»), и мои решения: пусто до net-6."""
    rows = conn.execute(
        "SELECT k.id, k.state, k.since, c.name, k.crystal::text FROM person_key k "
        "LEFT JOIN crystal c ON c.id = k.crystal "
        "WHERE k.person = %s AND k.state IN ('own', 'bound', 'accepted', 'replaced') ORDER BY k.since",
        (uid,)).fetchall() if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] else []
    out = []
    for kid, state, since, crystal, crystal_id in rows:
        item = {"id": kid, "now": state != "replaced", "by": crystal, "crystal_id": crystal_id}
        if state == "replaced":
            item["until"] = since.date().isoformat()
        out.append(item)
    return out


def _same_id(conn, uid: str, everyone: list[dict]) -> dict | None:
    """«Тот же id: Анна (2)»: в кристалле, где я администратор, тот же id назван ещё у одного человека (вошёл дважды
    или взял чужой ключ). Остальным — None; кристалл в ответе — чтобы открыть его «Команду»."""
    if ID.match(uid) or not conn.execute("SELECT to_regclass('person_key')").fetchone()[0]:
        return None
    rows = conn.execute(
        "SELECT o.person::text, r.crystal::text, coalesce(c.name, r.crystal_name) FROM person_key k "
        "JOIN remote r ON r.crystal = k.crystal AND r.role = 'admin' AND r.token <> '' "
        "JOIN person_key o ON o.id = k.id AND o.crystal = k.crystal AND o.person <> k.person "
        "AND o.state = 'bound' AND o.by <> 'import' LEFT JOIN crystal c ON c.id = k.crystal "
        "WHERE k.person = %s AND k.state = 'bound' AND k.by <> 'import' ORDER BY o.since, 1", (uid,)).fetchall()
    for other, crystal, name in rows:
        found = next((p for p in everyone if p["who"] == other), None)
        if found is not None:
            return {"crystal": name, "crystal_id": crystal, "uid": other, "name": found["name"],
                    "num": _shown(found)["num"]}
    return None


def _line(p: dict) -> object:
    """Чем соединена строка: `group` (`one` и обе визитки, _join_proven), иначе `one`, иначе сам человек."""
    return p.get("group") or p["one"] or p["who"]


def _group(everyone: list[dict]) -> list[list[dict]]:
    """Строки «Людей»: люди с одним значением `one` или с обеими визитками — одна строка; внутри прежние id, дальше по
    порядку появления."""
    rows: dict[object, list[dict]] = {}
    for p in everyone:
        rows.setdefault(_line(p), []).append(p)
    return [sorted(g, key=lambda p: not p.get("next")) for g in rows.values()]


def _whos(conn, uid: str) -> list[str]:
    """Все `who` общей строки этого человека, он сам — тоже."""
    everyone = _people(conn)
    p = next((x for x in everyone if x["who"] == uid), None)
    return [x["who"] for x in everyone if _line(x) == _line(p)] if p is not None else [uid]


def _with_cards(everyone: list[dict], met: dict) -> dict:
    """«Знакомы» и там, где человек показал визитку: кристалл, давший её (net-12)."""
    for p in everyone:
        card = p.get("card")
        if ID.match(p["who"]):
            continue                          # визитка без человека здесь — «Не встречались», где бы ни лежала
        if card and card.get("crystal") and not card["gone"] and not any(
                m["crystal"] == card["crystal"] for m in met.get(p["who"], [])):
            met.setdefault(p["who"], []).append({"crystal": card["crystal"], "host": None})
    return met


def _portrait(card: dict | None) -> str | None:
    """id, из которого рисуется портрет: только у визитки, которая стоит. Здесь лежат лишь проверенные."""
    return card["id"] if card and not card["gone"] else None


def _row(group: list[dict], met: dict) -> dict:
    """Одна строка: имя позднего (новейшее), «Знакомы» — всех вместе; прежние — в `also`."""
    main = group[-1]
    places, seen = [], set()
    for p in group:
        for m in met.get(p["who"], []):
            if (m["crystal"], m["host"]) not in seen:
                seen.add((m["crystal"], m["host"]))
                places.append(m)
    card = main.get("card")
    return {**_shown(main), "met": places, "removed": all(p["removed"] for p in group),
            "also": [_shown(p) for p in group[:-1]], "portrait": _portrait(card),
            "about": card.get("about") if card and not card["gone"] else None}


def listing(conn: psycopg.Connection, me: str | None, *, q: str | None = None, group: str | None = None,
            limit: int = PAGE) -> dict:
    """«Люди»: своя строка, «Знакомы», число убранных (и они сами при group=removed). q ищет по имени, «Имени у
    меня», «О себе», «Сайту» и «Ссылке» среди всех; limit — сколько строк каждой группы отдать, числа считают все."""
    limit = min(max(limit, 1), PAGE_MAX)
    refresh(conn)
    everyone = _people(conn)
    met = _with_cards(everyone, _met(conn, [p["who"] for p in everyone]))
    needle = names.fold(q or "")
    mine = next((p for p in everyone if p["who"] == me), None)
    own = {me, *(str(uid) for (uid,) in conn.execute("SELECT uid FROM person_was").fetchall())}   # и мои прежние uid
    rows = [g for g in _group(everyone) if not any(p["who"] in own for p in g)]
    if needle:
        def told(p: dict) -> str:
            card = p.get("card") or {}
            return names.fold(" ".join([p["name"], p["label"] or "", *(card.get(f) or "" for f in ("about", *MORE))]))

        rows = [g for g in rows if any(needle in told(p) for p in g)]
    removed = [g for g in rows if all(p["removed"] for p in g)]
    seen = [g for g in rows if not all(p["removed"] for p in g)]
    known = [g for g in seen if any(met.get(p["who"]) for p in g)]
    strangers = [g for g in seen if not any(met.get(p["who"]) for p in g) and any(ID.match(p["who"]) for p in g)]
    wrote = _writers(conn, [p["who"] for g in known[:limit] for p in g])
    from . import people_net
    out = {"me": _row([mine], met) if mine else None,
           "met": [{**_row(g, met), "writers": sorted({name for p in g for name in wrote.get(p["who"], ())})}
                   for g in known[:limit]],
           "met_count": len(known), "removed": len(removed),
           "not_met": [_row(g, met) for g in strangers[:limit]], "not_met_count": len(strangers),
           **people_net.settings(conn),
           "servers": sum(people_net.servers_with_cards(conn).values())}
    if group == "removed":
        out["removed_rows"] = [_row(g, met) for g in removed[:limit]]
    return out


def _find(everyone: list[dict], who: str) -> dict:
    for p in everyone:
        if p["who"] == who:
            return p
    raise PeopleError("this person is not known here", code="not_found", status=404)


def _uid_of(conn, who: str) -> str:
    """uid по id (person_key) или сам uid."""
    if ID.match(who):
        row = conn.execute("SELECT person::text FROM person_key WHERE id = %s AND state <> 'accepted' "
                           f"ORDER BY {HOLDER_ORDER} LIMIT 1",
                           (who,)).fetchone() if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] else None
        if row is not None:
            return row[0]
        note = "SELECT 1 FROM people_note WHERE who = %s"
        if conn.execute(note, (who,)).fetchone() is None:
            refresh(conn)                     # визитка пришла после последнего чтения «Людей»: строки ещё нет
            if conn.execute(note, (who,)).fetchone() is None:
                raise PeopleError("this person is not known here", code="not_found", status=404)
        return who                            # визитка без человека здесь: строка по id
    return who


def person(conn: psycopg.Connection, who, me: str | None) -> dict:
    """Страница человека: имя, номер, «Имя у меня», «Знакомы», id, похожее имя, убран ли."""
    refresh(conn)
    uid = _uid_of(conn, _who(who))
    everyone = _people(conn)
    if all(x["who"] != uid for x in everyone):    # прежняя визитка — указатель без своей строки: страница новой
        uid = next((x["who"] for x in everyone if any(old == uid for old, _ in x.get("was", ()))), uid)
    p = _find(everyone, uid)
    met = _with_cards(everyone, _met(conn, [x["who"] for x in everyone]))
    group = next(g for g in _group(everyone) if any(x is p for x in g))
    row = _row(group, met)
    card = p.get("card")
    ids = _ids(conn, uid) if not ID.match(uid) else [{"id": uid, "now": True, "by": None}]
    for new, day, old in p.get("next", ()):   # обе визитки: этот id прежний, нынешний и текст — у новой (last wins)
        for item in ids:
            if item["id"] == old and item["now"]:
                item |= {"now": False, "until": day.isoformat()}
        if all(i["id"] != new for i in ids):
            ids.insert(0, {"id": new, "now": True, "by": None})
        if p.get("card") is None:
            card = next((x.get("card") for x in group if any(o == old for o, _ in x.get("was", ()))), None)
    for old, day in p.get("was", ()):         # обе визитки: прежний id — под «раньше»
        if all(i["id"] != old for i in ids):
            # у прежнего id нет своей строки (его некому назвать в «также»): «Разделить» стоит у этой
            alone = _owner_of(conn, old, everyone) is None
            ids.append({"id": old, "now": False, "by": None, "until": day.isoformat(), **({"both": True} if alone
                                                                                          else {})})
    row["also"] = [_shown(x) for x in group if x["who"] != p["who"]]   # другие из общей строки, не он сам
    return {**row, "who": p["who"], "name": p["name"], "num": _shown(p)["num"], "label": p["label"],
            "me": p["who"] == me, "ids": ids, "like": None if p["who"] == me else _like(p, everyone, met, me),
            "same_id": _same_id(conn, uid, everyone), "signed": _signed(conn, uid),
            "card": {**_card_view(card), **_sealed(conn, card["id"])} if card else None, "portrait": _portrait(card),
            "claim": None if p["who"] == me else _claim(conn, p, everyone, met, [i["id"] for i in ids]),
            "claims": _claims_on(conn, [i["id"] for i in ids], p)}


# --- потерянный аккаунт (net-13; «Потерянный аккаунт», «Заявление», «Окно «Проверить»») ---

def _owner_of(conn, kid: str, everyone: list[dict]) -> dict | None:
    """Строка «Людей», которой принадлежит id: uid через person_key или строка визитки по id."""
    row = conn.execute("SELECT person::text FROM person_key WHERE id = %s AND state IN ('own', 'bound', "
                       f"'accepted', 'replaced') ORDER BY {HOLDER_ORDER} LIMIT 1", (kid,)).fetchone()
    who = row[0] if row else kid
    return next((x for x in everyone if x["who"] == who), None)


def _claim(conn, p: dict, everyone: list[dict], met: dict, own_ids: list[str]) -> dict | None:
    """Заявление «раньше я был…» на странице заявившего: только из подписанного `was` его визитки. «Проверить» —
    только если прежний id знаком или назван мной и его прежняя визитка здесь есть: место берётся только из неё."""
    row = conn.execute("SELECT was, at, id FROM people_card "
                       "WHERE id = ANY(%s::text[]) AND signed IS NOT NULL AND NOT gone "
                       "AND was IS NOT NULL ORDER BY at DESC LIMIT 1", (own_ids,)).fetchone()
    if row is None:
        return None
    proven = {kid for kid, _ in p.get("was", ())}
    both = {old for old, new, _, _ in conn.execute(_PROVEN).fetchall() if new == row[2]}
    for was in row[0]:
        if was in proven or was in p["apart"]:
            continue                          # обе визитки уже соединили, или их разделили
        old = _owner_of(conn, was, everyone)
        if old is not None and (old["who"] in p["apart"] or p["who"] in old["apart"] or _line(old) == _line(p)):
            continue                          # «Нет» или уже «Один человек»: больше не показывается
        here = conn.execute("SELECT name, about, at, denies, now_id, signed FROM people_card WHERE id = %s "
                            "AND signed IS NOT NULL AND NOT gone", (was,)).fetchone()
        before = here if here and here[4] is None else None     # у указателя текста нет
        known = old is not None and not ID.match(old["who"]) or bool(old and (old["label"] or old["one"]))
        return {"was": was, "id": row[2], "who": old["who"] if old else None, "name": (old or {}).get("name"),
                "met": met.get(old["who"], []) if old else [], "check": bool(known and before),
                # обе визитки называют друг друга, но этот человек пишет и там, где его прежний id не назван
                # (_owners): само не соединяется, «Один человек» и «Нет» стоят у строки
                "both": bool(known and was in both), "old": here is not None,
                "before": {"name": before[0], "about": before[1], **more(before[5]), "at": before[2].isoformat(),
                           **_sealed(conn, was)} if before else None,
                "denied": before[2].isoformat() if before and before[3] else None,
                "writes": before[2].isoformat() if before and not before[3] and row[1] and before[2] > row[1]
                else None}
    return None


def _claims_on(conn, ids: list[str], p: dict) -> int:
    """«Назвались этим человеком: N» — визитки, чьё `was` называет один из его id; новая его же визитка (`next`) —
    не чужая."""
    if not ids:
        return 0
    same = [*ids, *(new for new, _, _ in p.get("next", ()))]
    return conn.execute("SELECT count(*) FROM people_card WHERE was && %s::text[] AND signed IS NOT NULL AND NOT gone "
                        "AND NOT (id = ANY(%s::text[]))", (ids, same)).fetchone()[0]


CARD_VIEW = ("id", "name", "about", *MORE, "at", "gone", "by")


def _card_view(card: dict) -> dict:
    """The card of the page: its text, the crystal that named its id (by), and the cards of other ids (others)."""
    out = {k: card[k] for k in CARD_VIEW}
    if card.get("others"):
        out["others"] = [{k: c[k] for k in CARD_VIEW} for c in card["others"]]
    return out


def _sealed(conn, kid: str) -> dict:
    """{sig, verified}: подпись визитки (из неё — узор на карточке) и сошлась ли она здесь сейчас. Проверка идёт при
    каждом чтении одного человека: «Подпись верна» — её ответ, а не память о том, как визитку приняли."""
    from . import keyfile, keys

    row = conn.execute("SELECT signed, sig, public FROM people_card WHERE id = %s AND signed IS NOT NULL",
                       (kid,)).fetchone()
    if row is None:
        return {}
    envelope = {"signed": row[0], "sig": keys.b64url(bytes(row[1]))}
    return {"sig": envelope["sig"], "verified": bool(
        keyfile.works() and judge_card(envelope, bytes(row[2]))[0] in ("fits", "aside"))}


def _signed(conn, uid: str) -> dict | None:
    """«С подписью: n из all» (net-11): тексты человека в моих облачных кристаллах, пришедшие с тех пор, как его id
    здесь известен; n — с верной подписью. id ещё не известен или таких текстов нет — None."""
    if ID.match(uid) or not conn.execute("SELECT to_regclass('person_key')").fetchone()[0]:
        return None
    # the id is known here from the first word of a server, or from the first text it signed (the copy takes the
    # text with the time of the server, which can be older than the person document that named the id)
    since = conn.execute(
        "SELECT least((SELECT min(seen) FROM person_key WHERE person = %(u)s AND crystal IS NOT NULL "
        "AND by <> 'import'), (SELECT min(r.recorded_at) FROM revision_signature s JOIN atom_revision r "
        "ON r.id = s.revision WHERE s.person = %(u)s AND s.fits))", {"u": uid}).fetchone()[0]
    if since is None:
        return None
    n, all_ = conn.execute(
        "SELECT count(*) FILTER (WHERE EXISTS (SELECT 1 FROM revision_signature s WHERE s.revision = r.id "
        "AND s.fits)), count(*) FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
        "JOIN atom a ON a.id = r.atom_id WHERE cs.person = %s AND r.recorded_at >= %s "
        "AND EXISTS (SELECT 1 FROM remote m WHERE m.crystal = a.crystal)", (uid, since)).fetchone()
    return {"n": n, "all": all_} if all_ else None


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
            raise PeopleError(f"label: up to {LABEL_MAX} characters", code="too_long")
    with conn.transaction():
        _note(conn, uid)
        conn.execute("UPDATE people_note SET label = %s WHERE who = %s", (text, uid))


def remove(conn: psycopg.Connection, who, *, back: bool = False) -> None:
    """«Убрать» и «Вернуть»: только пометка здесь; записи, имена у них и подписи не меняются. Один человек с
    другим («Один человек с…») — пометка у всей общей строки."""
    uid = _uid_of(conn, _who(who))
    with conn.transaction():
        _note(conn, uid)
        conn.execute("UPDATE people_note SET removed_at = CASE WHEN %s THEN NULL ELSE coalesce(removed_at, now()) END "
                     "WHERE who = ANY(%s) OR one = (SELECT one FROM people_note WHERE who = %s)",
                     (back, _whos(conn, uid), uid))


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
        # знакомый с убранным — одна строка знакомого: пометка снимается у всей строки
        conn.execute("UPDATE people_note SET removed_at = NULL WHERE one = %(v)s AND EXISTS "
                     "(SELECT 1 FROM people_note WHERE one = %(v)s AND removed_at IS NULL)", {"v": value})
        conn.execute("UPDATE people_note SET apart = array_remove(array_remove(apart, %s), %s) WHERE who = ANY(%s)",
                     (a, b, [a, b]))
        _accept(conn, [a, b], True)


def _accept(conn, group: list[str], yes: bool) -> None:
    """«Один человек» и «Разделить» о подписях (net-11, keys.accept_here): id строки визитки принят у uid человека
    моих кристаллов — его подписи под этим uid не помечаются; «Разделить» это снимает."""
    from . import keys
    if not conn.execute("SELECT to_regclass('person_key')").fetchone()[0]:
        return
    uids = [w for w in group if not ID.match(w)]
    for uid in uids:
        if yes and not conn.execute("SELECT 1 FROM person_key WHERE person::text = %s AND crystal IS NOT NULL "
                                    "AND by <> 'import'", (uid,)).fetchone():
            continue                                    # не человек моих кристаллов: решать о подписях нечего
        for kid in (w for w in group if ID.match(w)):
            keys.accept_here(conn, uuid.UUID(uid), kid, yes)


def _accept_once(conn) -> None:
    """Ответы «Один человек», данные до net-11, передаются в keys.accept_here один раз."""
    if conn.execute("SELECT 1 FROM meta WHERE key = 'people_accept_here'").fetchone():
        return
    groups: dict = {}
    for who, one_ in conn.execute("SELECT who, one FROM people_note WHERE one IS NOT NULL").fetchall():
        groups.setdefault(one_, []).append(who)
    for group in groups.values():
        _accept(conn, group, True)
    conn.execute("INSERT INTO meta (key, value) VALUES ('people_accept_here', 'true'::jsonb) "
                 "ON CONFLICT (key) DO NOTHING")


def separate(conn: psycopg.Connection, who) -> None:
    """«Разделить»: человек уходит из общей строки; оставшийся один — тоже сам по себе. Прежние вместе — «разные».
    Соединённых обеими визитками держит врозь только эта пометка: само соединение нигде не хранится."""
    uid = _uid_of(conn, _who(who))
    with conn.transaction():
        _note(conn, uid)
        everyone = _people(conn)
        p = next((x for x in everyone if x["who"] == uid), None)
        for mate in everyone if p is not None else ():
            if mate is not p and _line(mate) == _line(p):
                _apart(conn, uid, mate["who"])
        for old, _ in p.get("was", ()) if p is not None else ():
            if _owner_of(conn, old, everyone) is None:           # прежний id без своей строки: пометка — у новой
                _apart(conn, uid, old)
        row = conn.execute("SELECT one FROM people_note WHERE who = %s", (uid,)).fetchone()
        if row[0] is None:
            return
        others = [r[0] for r in conn.execute("SELECT who FROM people_note WHERE one = %s AND who <> %s",
                                             (row[0], uid)).fetchall()]
        for other in others:
            _accept(conn, [uid, other], False)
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


# --- визитка (net-12; спецификация «Люди», раздел «Pass Card») ---

CARD_SIGNED_MAX = 4096                   # байт строки signed
CARD_MAX = 16384                         # байт всей оболочки
NAME_MAX, ABOUT_MAX, ABOUT_LINES = 80, 500, 10
EPOCH = date(2026, 1, 1)
YEAR = 365
RENEW = 30                               # дней до конца года, когда и тот же текст подписывается заново


def card_day(n: int) -> date:
    """День, которому принадлежит номер визитки: дни от 1 января 2026 × 100 + счётчик 0–99."""
    return EPOCH + timedelta(days=n // 100)


def next_n(today: date, before: int | None) -> int:
    """Номер новой версии своей визитки: день — больший из сегодняшнего и дня прежней, счётчик — следующий.
    Сотая версия за день — CardError later («Попробуйте завтра»)."""
    day = (today - EPOCH).days
    if before is not None and before // 100 >= day:
        if before % 100 >= 99:
            raise CardError("a hundred versions in one day: try tomorrow", code="later")
        return before + 1
    return day * 100


class CardError(ValueError):
    """Визитка не подходит: code — слово ответа (bad, later, hidden_character, name_too_long, about_too_long,
    site_too_long, link_too_long)."""

    def __init__(self, message: str, *, code: str = "bad"):
        super().__init__(message)
        self.code = code


def _plain(text, field: str, limit: int, lines: bool = False) -> str:
    if not isinstance(text, str):
        raise CardError(f"{field}: a text is required")
    try:
        names.plain(text, lines=lines)
    except names.NotPlain:
        raise CardError(f"{field}: a hidden character", code="hidden_character") from None
    if len(text) > limit:
        raise CardError(f"{field}: up to {limit} characters", code=f"{field}_too_long")
    if lines and text.count("\n") >= ABOUT_LINES:
        raise CardError(f"{field}: up to {ABOUT_LINES} lines", code=f"{field}_too_long")
    return text


def more(signed: str | None) -> dict:
    """«Сайт» и «Ссылка» из подписанной строки: {site, link}, пусто — None. Строку могла принять и сборка, которая этих
    полей не знала и не проверила, поэтому правило стоит и у чтения: не подошло — поля нет."""
    from . import keys

    claim = keys.parse_signed(signed) or {}
    out: dict[str, str | None] = {}
    for field in MORE:
        try:
            out[field] = _plain(claim.get(field, ""), field, MORE_MAX).strip() or None
        except CardError:
            out[field] = None
    return out


def card_fields(claim: dict) -> dict:
    """Поля утверждения card по правилам «Pass Card»: какие поля вместе, пределы и знаки, `n` сходится с `at`.
    Отдаёт поля для строки people_card; не подходит — CardError bad (или код знака и длины)."""
    kid, n, at = claim.get("id"), claim.get("n"), claim.get("at")
    if not isinstance(kid, str) or not ID.match(kid) or type(n) is not int or n <= 0 or not isinstance(at, str):
        raise CardError("id, n and at are required")
    try:
        day = date.fromisoformat(at)
    except ValueError:
        raise CardError("at: a day, 2026-12-24") from None
    if len(at) != 10 or card_day(n) != day:
        raise CardError("n does not belong to the day at")
    out = {"id": kid, "n": n, "at": day, "gone": False, "name": None, "about": None, "was": None, "now_id": None,
           "denies": False, "site": None, "link": None}
    if claim.get("gone") is True:
        if set(claim) - {"v", "set", "what", "at", "id", "n", "gone", "key"}:
            raise CardError("a revocation carries only id, n and at")
        return {**out, "gone": True}
    if "key" in claim:
        raise CardError("key only in a revocation")
    if "now" in claim:
        if not ID.match(str(claim["now"])) or claim["now"] == kid or {"name", "about", "not", *MORE} & set(claim):
            raise CardError("a pointer carries only now")
        return {**out, "now_id": claim["now"]}
    name = _plain(claim.get("name"), "name", NAME_MAX).strip()
    if not name:
        raise CardError("name: 1 to 80 characters")
    about = _plain(claim.get("about", ""), "about", ABOUT_MAX, lines=True)
    site, link = (_plain(claim.get(field, ""), field, MORE_MAX).strip() for field in MORE)
    was = claim.get("was") or []
    if len(was) > WAS_MAX or any(not ID.match(w) or w == kid for w in was):
        raise CardError(f"was: up to {WAS_MAX} other ids")
    return {**out, "name": name, "about": about or None, "was": was or None, "denies": claim.get("not") is True,
            "site": site or None, "link": link or None}


def judge_card(envelope, public: bytes, *, today: date | None = None) -> tuple[str, dict | None]:
    """Проверка чужой или своей визитки, по порядку раздела «Pass Card»: пределы, `keys.check(…, "card")`, поля и знаки,
    `n` и `at`. Ответ: ("fits", поля), ("bad", None), ("unchecked", None) — набор или поле незнакомы, хранить нельзя;
    ("aside", поля) — подпись верна, а день больше чем на сутки впереди своих часов: отложить."""
    from . import keys

    if not isinstance(envelope, dict) or not isinstance(envelope.get("signed"), str):
        return "bad", None
    if len(envelope["signed"].encode("utf-8")) > CARD_SIGNED_MAX or len(str(envelope).encode("utf-8")) > CARD_MAX:
        return "bad", None
    claimed = keys.parse_signed(envelope["signed"]) or {}
    try:
        if keys.key_id(public) != claimed.get("id"):
            return "bad", None               # ключ не того id: подпись чужая, сколько бы ни сходилась
    except (keys.KeyProblem, TypeError, ValueError):
        return "bad", None
    verdict = keys.check(envelope, "card", public)
    if verdict == keys.BAD:
        return "bad", None
    claim = keys.parse_signed(envelope["signed"]) or {}
    try:
        fields = card_fields(claim)
    except CardError:
        return "bad", None
    if verdict != keys.FITS and claim.get("set") != keys.SET:
        return "unchecked", None             # набор незнаком: не хранится; незнакомое поле — известные берутся
    if fields["at"] > (today or date.today()) + timedelta(days=1):
        return "aside", fields
    return "fits", fields


def aged(fields: dict, today: date) -> bool:
    """Визитка старше года не берётся. Отзыв и указатель берутся и позже: в них нет текста, а подписать указатель
    заново нечем — прежний секрет не хранится."""
    return not fields["gone"] and fields["now_id"] is None and fields["at"] < today - timedelta(days=YEAR)


def newer(n: int, signed: str, than_n: int | None, than_signed: str | None) -> bool:
    """Побеждает больший `n`; при равном — больший SHA-256 строки signed."""
    if than_n is None:
        return True
    if n != than_n:
        return n > than_n
    digest = hashlib.sha256(signed.encode("utf-8")).hexdigest()
    return than_signed is not None and digest > hashlib.sha256(than_signed.encode("utf-8")).hexdigest()


def keep_card(conn: psycopg.Connection, envelope: dict, public: bytes, fields: dict, *, source=None,
              brought_by=None, proof: str | None = None, own: bool = False) -> str:
    """Положить проверенную визитку (judge_card → fits): `kept`, `same` или `older` (здесь новее или стоит порог).
    Новая версия получает новый seq под блокировкой транзакции: меньший номер не появится после большего."""
    signed = envelope["signed"]
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtext('amemo.people_seq'))")
        row = conn.execute("SELECT n, signed FROM people_card WHERE id = %s FOR UPDATE", (fields["id"],)).fetchone()
        if row is not None and row[1] == signed:
            return "same"
        # порог не останавливает человека, который сам кладёт свою визитку той же версией (own)
        if row is not None and not newer(fields["n"], signed, row[0], row[1]) and not (
                own and row[1] is None and fields["n"] >= row[0]):
            return "older"
        from . import keys

        values = (fields["n"], fields["at"], fields["gone"], signed, keys._unb64url(envelope["sig"]), public, proof,
                  fields["name"], fields["about"], names.fold(fields["name"] or "") or None, fields["was"],
                  fields["now_id"], fields["denies"], source, brought_by)
        conn.execute(
            "INSERT INTO people_card (id, n, at, gone, signed, sig, public, proof, name, about, name_key, was, now_id, "
            "denies, source, brought_by) VALUES (%s, " + ", ".join(["%s"] * 15) + ") ON CONFLICT (id) DO UPDATE SET "
            "n = EXCLUDED.n, at = EXCLUDED.at, gone = EXCLUDED.gone, signed = EXCLUDED.signed, sig = EXCLUDED.sig, "
            "public = EXCLUDED.public, proof = EXCLUDED.proof, name = EXCLUDED.name, about = EXCLUDED.about, "
            "name_key = EXCLUDED.name_key, was = EXCLUDED.was, now_id = EXCLUDED.now_id, denies = EXCLUDED.denies, "
            "got_at = now(), seq = nextval('people_seq'), until = NULL, "
            "source = coalesce(people_card.source, EXCLUDED.source), brought_by = EXCLUDED.brought_by",
            (fields["id"], *values))
    return "kept"


def threshold(conn: psycopg.Connection, kid: str, *, today: date | None = None) -> None:
    """Убрать визитку и оставить порог: id и `n` на 365 дней; версия не новее порога не принимается."""
    conn.execute("UPDATE people_card SET signed = NULL, sig = NULL, public = NULL, proof = NULL, name = NULL, "
                 "about = NULL, name_key = NULL, was = NULL, now_id = NULL, denies = false, brought_by = NULL, "
                 "until = %s WHERE id = %s", ((today or date.today()) + timedelta(days=YEAR), kid))


def sign_own(pair, kid: str, *, name: str | None = None, about: str = "", site: str = "", link: str = "", was=(),
             n: int, today: date, gone: bool = False, now: str | None = None, denies: bool = False) -> dict:
    """Своя визитка, подписанная ключом человека (keys.sign_claim): обычная, отзыв (gone) или указатель (now).
    Поля сначала проходят те же правила, что чужая визитка."""
    from . import keys

    # the day of the card is the day of its number (signatures-5): a number kept on the day of a later former card
    # signs that day, not today, so the fields agree
    claim: dict = {"what": "card", "at": card_day(n).isoformat(), "id": kid, "n": n}
    if gone:
        claim["gone"] = True
    elif now:
        claim["now"] = now
    else:
        claim |= {"name": (name or "").strip(), **({"about": about} if about else {}),
                  **{field: text.strip() for field, text in zip(MORE, (site, link)) if text.strip()},
                  **({"was": list(was)} if was else {}), **({"not": True} if denies else {})}
    card_fields({"v": keys.VERSION, "set": keys.SET, **claim})
    return keys.sign_claim(pair, claim)


# --- своя визитка в своём amemo: черновик, «Показать», «Убрать» (net-12; «Что видит человек», «Убрать») ---

def _own_id(conn) -> str | None:
    if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] is None:
        return None
    row = conn.execute("SELECT id FROM person_key WHERE state = 'own'").fetchone()
    return row[0] if row else None


# «старая Pass Card»: показана с прежним своим id и ещё лежит там. Ответы wait, other и removed — её там нет; указатель,
# который сервер уже принял, стоит на её месте
_OLD_CARD = ("f.id <> %(own)s AND f.want AND coalesce(f.result, '') NOT IN ('wait', 'other', 'removed') AND NOT EXISTS "
             "(SELECT 1 FROM people_card c WHERE c.id = f.id AND c.now_id IS NOT NULL AND f.n >= c.n)")
_OLD_LEAVES = "f.id <> %(own)s AND NOT f.want AND f.result IN ('remove', 'unshow')"


# people_there.result, которого сервер не говорит: нажали там, где визитка уже стояла. Снять её мог другой свой
# компьютер или администратор, а список сервера о снятых молчит: обмен спросит раньше, чем положит (people_net._still)
CHECK = "check"
# t — строка своей визитки в people_there. Показана отсюда (want) или с другого своего компьютера: там её назвал сервер
# (n), а нажатий здесь не было
_SHOWN = f"(t.want OR t.n IS NOT NULL AND coalesce(t.result, '{CHECK}') = '{CHECK}')"
# по последнему слову сервера она там стоит, и есть место, с которого о ней спросить
LIES = (f"(CASE WHEN t.want THEN t.page IS NOT NULL AND coalesce(t.result, '') IN ('kept', 'same', 'seen', 'old', "
        f"'{CHECK}') ELSE {_SHOWN} END)")


def _clouds(conn) -> list[dict]:
    """Облачные кристаллы этой базы и где стоит своя визитка: [{remote, crystal, want, result}]; former — новой там
    нет, а лежит визитка прежнего id (result unshow — её уход ждёт связи). У отключённого (токена нет) «Убрать» уже не
    ждёт: повторить его нечем. Показал другой свой компьютер, а здесь её назвал сервер (n) — тоже показана: иначе
    Профиль сказал бы «Видите только вы»."""
    from . import people_net

    kid = _own_id(conn)
    rows = conn.execute(
        "SELECT r.id, coalesce(r.crystal_name, r.name), coalesce(t.want, false), CASE WHEN t.want OR r.token <> '' "
        "THEN t.result END, r.crystal, (SELECT bool_or(NOT f.want) FROM people_there f WHERE f.remote = r.id "
        f"AND r.token <> '' AND NOT coalesce(t.want, false) AND ({_OLD_CARD} OR {_OLD_LEAVES})), "
        f"CASE WHEN {_SHOWN} THEN t.n END FROM remote r "
        "LEFT JOIN people_there t ON t.remote = r.id AND t.id = %(own)s ORDER BY 2", {"own": kid or ""}).fetchall()
    has = people_net.servers_with_cards(conn)
    stands = conn.execute("SELECT n FROM people_card WHERE id = %s", (kid,)).fetchone()[0] if (
        _stands(conn, kid) and kid not in hidden(conn)) else None
    out = []
    for rid, name, want, result, cid, leaves, there in rows:
        asked = result == CHECK                    # «ждёт связи», как у только что показанной
        if stands and there and not want:
            want, result = True, "seen" if there >= stands else "old"
        if asked:
            result = None
        older = has.get(str(rid)) is False
        row = {"remote": str(rid), "crystal": name, "want": want, "result": result, "older": older,
               "crystal_id": str(cid) if cid else None}
        if kid and leaves is not None and not older and not want:
            row |= {"former": True, "result": result or ("unshow" if leaves else None)}
        out.append(row)
    return out


def _former_leave(conn, kid: str | None, remote: str | None = None) -> None:
    """«Убрать» для визиток прежних id: обмен уберёт их токеном. remote — на одном сервере, и только там, где новая не
    показана: токен убирает визитки всех id участника; None — на всех."""
    if kid:
        conn.execute(
            f"UPDATE people_there f SET want = false, result = 'unshow' WHERE {_OLD_CARD} AND (%(r)s::uuid IS NULL OR "
            "f.remote = %(r)s::uuid AND NOT EXISTS (SELECT 1 FROM people_there t WHERE t.remote = f.remote "
            "AND t.id = %(own)s AND t.want))", {"own": kid, "r": remote})


def remove_former(conn: psycopg.Connection, uid: str, name: str | None, remote: Any) -> dict:
    """«Убрать» у «старая Pass Card» одного кристалла. Нынешняя визитка и другие кристаллы остаются как были."""
    if not isinstance(remote, str) or not UID.match(remote):
        raise PeopleError("remote: the id of a connected crystal")
    _former_leave(conn, _own_id(conn), remote)
    return mine(conn, uid, name)


def mine(conn: psycopg.Connection, uid: str, name: str | None) -> dict:
    """GET /people/me: черновик, своя визитка, кристаллы с состояниями; «Имя изменилось», если имя в Профиле и в
    визитке разное."""
    draft = _draft(conn, uid)
    kid = _own_id(conn)
    row = conn.execute("SELECT name, about, at, gone, signed FROM people_card WHERE id = %s AND signed IS NOT NULL "
                       "AND now_id IS NULL", (kid,)).fetchone() if kid else None
    card = {"name": row[0], "about": row[1], **more(row[4]), "at": row[2].isoformat() if row[2] else None,
            "gone": row[3], **_sealed(conn, kid)} if row else None
    note = conn.execute("SELECT coalesce(apart, '{}') FROM people_note WHERE who = %s", (uid,)).fetchone()
    apart = set(note[0]) if note else set()
    before = []
    proven = _own_former(conn, kid) if kid else []        # обе визитки уже говорят это: не спрашивается
    if conn.execute("SELECT to_regclass('person_key')").fetchone()[0]:
        for old, old_name in conn.execute(
                "SELECT DISTINCT k.id, c.name FROM person_key k LEFT JOIN people_card c ON c.id = k.id "
                "WHERE k.person = %s AND k.state IN ('replaced', 'barred') AND k.id <> %s",
                (uid, kid or "")).fetchall():
            if old not in apart and old not in proven and old not in draft.get("was", []):
                before.append({"id": old, "name": old_name or name})
    # my own pointer names the new card itself: that one is no claim of a stranger
    claims = conn.execute("SELECT count(*) FROM people_card WHERE %s = ANY(was) AND signed IS NOT NULL AND NOT gone "
                          "AND id IS DISTINCT FROM (SELECT now_id FROM people_card WHERE id = %s)",
                          (kid, kid)).fetchone()[0] if kid else 0
    return {"id": kid, "draft": draft, "card": card, "crystals": _clouds(conn),
            "name_changed": bool(card and not card["gone"] and name and card["name"] != name.strip()),
            "before": before, "proven": proven, "claims": claims, "revocable": _revocable(conn, kid)}


def _gone_ready(conn, pair, kid: str, n: int) -> None:
    """Отзыв, подписанный вместе с визиткой, пока секрет открыт: «Убрать» дойдёт до всех и без пароля. Лежит только
    здесь, пока не нужен; номер — следующий за визиткой, новая версия берёт его себе и оставляет новый отзыв. После
    сотой версии за день номера нет: отзыва не остаётся, пароль спросит окно."""
    if n % 100 >= 99:
        conn.execute("DELETE FROM meta WHERE key = 'people_gone'")
        return
    envelope = sign_own(pair, kid, n=n + 1, today=card_day(n), gone=True)
    conn.execute("INSERT INTO meta (key, value) VALUES ('people_gone', %s) ON CONFLICT (key) DO UPDATE "
                 "SET value = EXCLUDED.value", (Jsonb({"id": kid, "n": n + 1, **envelope}),))


def _kept_gone(conn, kid: str | None) -> dict:
    """{id, n, signed, sig} — подписанный вперёд отзыв этого id; нет — пусто."""
    held = (conn.execute("SELECT value FROM meta WHERE key = 'people_gone'").fetchone() or (None,))[0] or {}
    return held if kid is not None and held.get("id") == kid else {}


def _keep_leaving(conn, kid: str) -> None:
    """«Убрать» ещё ждёт связи, а новая подпись (sign, show в другом кристалле) встаёт на место отзыва: он лежит
    отдельно, пока обмен его не отнесёт (people_net._take_off). Иначе сервер убрал бы визитку токеном, а копии у других
    остались бы."""
    from . import people_net

    row = conn.execute("SELECT signed, sig, public, proof FROM people_card c WHERE id = %s AND gone "
                       "AND signed IS NOT NULL AND EXISTS (SELECT 1 FROM people_there t WHERE t.id = c.id "
                       "AND t.result = 'remove')", (kid,)).fetchone()
    if row is not None:
        conn.execute("INSERT INTO meta (key, value) VALUES ('people_leaving', %s) ON CONFLICT (key) DO UPDATE "
                     "SET value = EXCLUDED.value",
                     (Jsonb({"id": kid, "card": people_net.envelope_of(row[0], row[1], row[2], kid, row[3])}),))


def leaving(conn: psycopg.Connection) -> dict:
    """{id, card} — отзыв из _keep_leaving, пока его ждёт хоть один сервер; иначе пусто."""
    row = conn.execute("SELECT value FROM meta WHERE key = 'people_leaving' AND EXISTS (SELECT 1 FROM people_there t "
                       "WHERE t.id = meta.value ->> 'id' AND t.result = 'remove')").fetchone()
    return row[0] if row else {}


def _revocable(conn, kid: str | None) -> bool:
    """Отзыв уже стоит здесь или подписан вперёд для этой версии (_gone_ready): пароль для «Убрать» не нужен."""
    card = conn.execute("SELECT n, gone FROM people_card WHERE id = %s AND signed IS NOT NULL AND now_id IS NULL",
                        (kid,)).fetchone()
    return card is not None and (card[1] or _kept_gone(conn, kid).get("n", 0) > card[0])


def _signed_before(conn, kid: str, today: date) -> tuple[dict, bytes, dict] | None:
    """Подписанный вперёд отзыв, если он для этой визитки: (оболочка, открытый ключ, поля) для keep_card. Визитку
    позже изменил другой компьютер — номер отзыва уже занят, и он не годится."""
    held = _kept_gone(conn, kid)
    card = conn.execute("SELECT n, public FROM people_card WHERE id = %s AND signed IS NOT NULL AND NOT gone",
                        (kid,)).fetchone()
    if card is None or not held:
        return None
    envelope, public = {k: held[k] for k in ("signed", "sig")}, bytes(card[1])
    verdict, fields = judge_card(envelope, public, today=today)
    return (envelope, public, fields) if verdict == "fits" and fields["gone"] and fields["n"] > card[0] else None


def not_before(conn: psycopg.Connection, uid: str, old) -> None:
    """«Нет» у «Раньше вы были»: запоминается в people_note.apart своей строки и больше не спрашивается."""
    if not isinstance(old, str) or not ID.match(old):
        raise PeopleError("id: 43 characters")
    with conn.transaction():
        conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (uid,))
        conn.execute("UPDATE people_note SET apart = array_append(coalesce(apart, '{}'), %s) WHERE who = %s "
                     "AND NOT (%s = ANY(coalesce(apart, '{}')))", (old, uid, old))


def _draft(conn, uid: str) -> dict:
    return (conn.execute("SELECT draft FROM people_note WHERE who = %s", (uid,)).fetchone() or (None,))[0] or {}


def _draft_text(conn, kid: str | None, draft: dict) -> dict:
    """Текст новой версии: {about, site, link}. Поля в черновике нет (окно прежней сборки «Сайта» и «Ссылки» не знает)
    — берётся из своей визитки: само оно не стирается."""
    row = conn.execute("SELECT about, signed FROM people_card WHERE id = %s AND signed IS NOT NULL AND NOT gone",
                       (kid,)).fetchone() if kid else None
    card = {"about": row[0], **more(row[1])} if row else {}
    return {f: draft[f] if isinstance(draft.get(f), str) else card.get(f) or "" for f in ("about", *MORE)}


def _spent(conn, uid: str, text: dict) -> None:
    """Текст подписан и стоит на визитке: из черновика он уходит, набранное за это время остаётся. Останься он и здесь,
    версия с другого своего компьютера ждала бы под ним, и следующая подпись вернула бы старые слова."""
    draft = _draft(conn, uid)
    waits = {k: v for k, v in draft.items() if k not in text or v != text[k]}
    if waits != draft:
        conn.execute("UPDATE people_note SET draft = %s WHERE who = %s", (Jsonb(waits), uid))


def save_draft(conn: psycopg.Connection, uid: str, body: dict) -> dict:
    """PUT /people/me: черновик {about, site, link, where, was}; не подписывает и не шлёт. Тело без about, site,
    link или was оставляет то, что было."""
    where = body.get("where", [])
    kept = _draft(conn, uid)
    was = body["was"] if "was" in body else kept.get("was") if isinstance(kept.get("was"), list) else []
    texts = {f: body.get(f, kept.get(f)) for f in ("about", *MORE) if f in body or f in kept}
    for field, text in texts.items():
        if not isinstance(text, str):
            raise PeopleError(f"{field}: a text")
        if len(text) > 4 * (ABOUT_MAX if field == "about" else MORE_MAX):
            raise PeopleError(f"{field}: the text is too long", code=f"{field}_too_long")
    if not isinstance(where, list) or not all(isinstance(w, str) and UID.match(w) for w in where):
        raise PeopleError("where: the ids of connected crystals")
    if not isinstance(was, list) or len(was) > WAS_MAX or not all(isinstance(w, str) and ID.match(w) for w in was):
        raise PeopleError(f"was: up to {WAS_MAX} ids")
    with conn.transaction():
        conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (uid,))
        draft = {**texts, "where": where, "was": was}
        conn.execute("UPDATE people_note SET draft = %s WHERE who = %s", (Jsonb(draft), uid))
    return draft


def deny(conn: psycopg.Connection, state, uid: str, name: str | None, opener=None) -> dict:
    """«Это не я»: своя визитка подписывается заново с `not: true`. Нужна показанная визитка: подписанную без показа
    (sign) это нажатие не показывает. Текст — как на ней: черновика у этой кнопки не видно, и он ждёт дальше."""
    kid = _own_id(conn)
    if not kid or not _stands(conn, kid) or kid in hidden(conn):
        raise PeopleError("show the card first", code="no_card", status=409)
    return show(conn, state, uid, name, opener, denies=True)


def key_elsewhere(conn, uid: str) -> bool:
    """A computer without the person's key, while a server already names an id of this uid (or the exchange asked
    for the key, keys_ask): it makes no key of its own — a second id would bar the real one at the server. «Ввести
    ключ» brings the key here. Used by «Показать» and by «Сделать» of the Profile (repairs-net-1)."""
    from .person_keys import asked_by

    return bool(conn.execute("SELECT 1 FROM person_key WHERE person::text = %s AND crystal IS NOT NULL "
                             "AND by <> 'import'", (uid,)).fetchone() or asked_by(conn))


def _no_key_elsewhere(conn, uid: str, elsewhere: bool = False) -> None:
    if elsewhere or key_elsewhere(conn, uid):
        raise PeopleError("the key of this person is on another computer: enter it here", code="key_elsewhere",
                          status=409)


def _utc_today() -> date:
    return datetime.now(timezone.utc).date()


def _former_n(conn, kid: str, today: date) -> int | None:
    """n of the former own card, the base of the next number. A card dated more than one day after today (a clock
    that was ahead) is taken by no server, and numbering after it would fail until that day: the local row goes, and
    the numbers start from today (signatures-5)."""
    row = conn.execute("SELECT n FROM people_card WHERE id = %s", (kid,)).fetchone()
    if row is None:
        return None
    if card_day(row[0]) > today + timedelta(days=1):
        conn.execute("DELETE FROM people_card WHERE id = %s", (kid,))
        return None
    return row[0]


# --- подписана, но не показана (a20): «Готово» первого запуска и Профиля подписывает визитку без единого кристалла ---

# визитка c не показана никому: своя, подписанная через sign, или указатель на неё. Список сервера
# (people_net.listing) и «Передавать» (people_net.candidates) её не берут; своя на сервер едет только по
# people_there.want, а его ставит show
HIDDEN = ("EXISTS (SELECT 1 FROM meta h WHERE h.key = 'people_hidden' "
          "AND ((h.value -> 'ids') ? c.id OR (h.value -> 'ids') ? c.now_id))")


def hidden(conn) -> list[str]:
    """Свои id, чья визитка подписана здесь и ещё никому не показана."""
    row = conn.execute("SELECT value FROM meta WHERE key = 'people_hidden'").fetchone()
    return list((row[0] or {}).get("ids") or []) if row else []


def _hide(conn, kid: str, yes: bool) -> None:
    """В транзакции и под блокировкой people_seq: новая версия и пометка о ней появляются вместе."""
    ids = [*(i for i in hidden(conn) if i != kid), *([kid] if yes else [])]
    conn.execute("INSERT INTO meta (key, value) VALUES ('people_hidden', %s) ON CONFLICT (key) DO UPDATE "
                 "SET value = EXCLUDED.value", (Jsonb({"ids": ids}),))


def reveal(conn: psycopg.Connection, kid: str) -> None:
    """Визитку показали («Показать»), или её принёс этой базе тот, у кого она есть. seq — новый: тот, кто читает
    список, прежний номер мог уже пройти."""
    if kid not in hidden(conn):
        return
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtext('amemo.people_seq'))")
        _hide(conn, kid, False)
        conn.execute("UPDATE people_card SET seq = nextval('people_seq') WHERE id = %s OR now_id = %s", (kid, kid))


def unseen(conn: psycopg.Connection, uid: str, ids: list[str]) -> None:
    """Свои ids, о которых никто не знает, уступили id другого своего компьютера (keyfile._give_way; ids[0] —
    нынешний): их визитки не видел никто, и они уходят, а текст ждёт в черновике. Пустое поле из черновика снимается:
    иначе первая же подпись здесь стёрла бы текст визитки, показанной с первого компьютера."""
    draft = _draft(conn, uid)
    texts = _draft_text(conn, ids[0], draft)
    kept = {**{k: v for k, v in draft.items() if k not in texts}, **{f: text for f, text in texts.items() if text}}
    if isinstance(kept.get("was"), list):
        kept["was"] = [w for w in kept["was"] if w not in ids]
    if kept != draft:
        conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (uid,))
        conn.execute("UPDATE people_note SET draft = %s WHERE who = %s", (Jsonb(kept), uid))
    conn.execute("DELETE FROM people_card WHERE id = ANY(%s)", (ids,))
    conn.execute("DELETE FROM meta WHERE key = 'people_gone' AND value ->> 'id' = ANY(%s)", (ids,))
    for kid in ids:
        if kid in hidden(conn):
            _hide(conn, kid, False)


def _stands(conn, kid: str | None) -> bool:
    """Своя визитка здесь есть: подписана и не отозвана."""
    return kid is not None and conn.execute(
        "SELECT 1 FROM people_card WHERE id = %s AND signed IS NOT NULL AND NOT gone AND now_id IS NULL",
        (kid,)).fetchone() is not None


def _placed(conn, kid: str | None) -> bool:
    """Своя визитка стоит в кристалле этой базы: показана отсюда (want) или её назвал сервер (n), а показал другой свой
    компьютер. Кристалл отключили и убрали — строки нет."""
    return conn.execute("SELECT 1 FROM people_there WHERE id = %s AND (want OR n IS NOT NULL) LIMIT 1",
                        (kid,)).fetchone() is not None


def _was(conn, kid: str | None, draft: dict) -> list[str]:
    """Прежние id новой версии. A former id proven by both cards stays in it, also on a computer whose draft does not
    know it."""
    return [*dict.fromkeys([*draft.get("was", []), *(_own_former(conn, kid) if kid else [])])][-WAS_MAX:]


def _same_card(conn, kid: str | None, name: str | None, text: dict, was: list[str], *, today: date,
               denies: bool = False) -> bool:
    """Подписанная своя визитка уже говорит это: ключ не нужен. В последний месяц своего года (aged) она уже не та же:
    тот же текст подписывается заново, иначе другие перестали бы её получать."""
    held = conn.execute("SELECT signed FROM people_card WHERE id = %s AND signed IS NOT NULL AND NOT gone "
                        "AND name = %s AND coalesce(about, '') = %s AND coalesce(was, '{}') = %s "
                        "AND (denies OR NOT %s) AND at > %s",
                        (kid, (name or "").strip(), text["about"], was, denies,
                         today - timedelta(days=YEAR - RENEW))).fetchone() if kid else None
    return held is not None and more(held[0]) == {f: text[f].strip() or None for f in MORE}


def _new_version(conn, state, uid: str, name: str | None, opener, text: dict, was: list[str], *, today: date,
                 denies: bool = False) -> tuple:
    """Новая версия своей визитки: (пара ключа, оболочка, поля). Ключ человека делается, если его нет; секрет открыт на
    одно действие. Свой id без файла ключа и файл другой базы («Ключа здесь нет») — key_elsewhere: второго ключа визитка
    не делает и чужим не подписывается. Ещё не хранится: keep_card и _gone_ready — в транзакции того, кто позвал."""
    from . import keyfile, keys

    held = keyfile.read(state) or {}
    if held.get("person") is None:
        _no_key_elsewhere(conn, uid, _own_id(conn) is not None)
        keyfile.make(conn, state, uuid.UUID(uid))
    elif "base" in held and held["base"] != keyfile._base(conn):
        _no_key_elsewhere(conn, uid, True)
    pair = keys.derive(keyfile.opened(state, opener), "identity")
    kid = pair.id()
    prior = conn.execute("SELECT denies FROM people_card WHERE id = %s AND signed IS NOT NULL", (kid,)).fetchone()
    denied = denies or bool(prior and prior[0])               # «Это не я» остаётся в следующих версиях
    envelope = sign_own(pair, kid, name=name, **text, was=was, n=next_n(today, _former_n(conn, kid, today)),
                        today=today, denies=denied)
    verdict, fields = judge_card(envelope, pair.public(), today=today)
    if verdict != "fits":
        raise CardError("the card did not pass its own check")
    return pair, envelope, fields


def key_after_restore(conn: psycopg.Connection, state, uid: str) -> None:
    """«Готово» первого шага после запуска из бэкапа (card_step.restored): ключа копия не несёт, и нажатие делает
    новый. Прежний id — «Раньше», текст его визитки ждёт подписи в черновике. В остальное время не делает ничего."""
    from . import card_step, keyfile

    if not card_step.restored(state) or keyfile.settle(conn, state, uuid.UUID(uid))["state"] != "missing":
        return
    draft = _draft(conn, uid)
    text = _draft_text(conn, _own_id(conn), draft)
    conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (uid,))
    conn.execute("UPDATE people_note SET draft = %s WHERE who = %s", (Jsonb({**draft, **text}), uid))
    keyfile.renew(conn, state, uuid.UUID(uid))


def sign(conn: psycopg.Connection, state, uid: str, name: str | None, opener=None, *,
         today: date | None = None) -> dict:
    """«Готово» без «Показать»: своя визитка подписана черновиком и лежит только здесь (HIDDEN). Кристаллов не
    спрашивает и не отмечает, наружу не уходит ничего. Тот же текст второй раз не подписывается. Показанную меняет
    только show: новая версия, о которой серверы не знают, разошлась бы с той, что у людей. Показанная, а кристалла
    здесь уже нет (_placed), меняется и так: показать её негде, а данные человек меняет когда угодно."""
    today = today or _utc_today()
    kid = _own_id(conn)

    def not_shown(kid: str | None) -> None:
        if _stands(conn, kid) and kid not in hidden(conn) and _placed(conn, kid):
            raise PeopleError("the card is shown: change it with show", code="shown", status=409)

    not_shown(kid)
    draft = _draft(conn, uid)
    was, text = _was(conn, kid, draft), _draft_text(conn, kid, draft)
    if not _same_card(conn, kid, name, text, was, today=today):
        pair, envelope, fields = _new_version(conn, state, uid, name, opener, text, was, today=today)
        with conn.transaction():
            conn.execute("SELECT pg_advisory_xact_lock(hashtext('amemo.people_seq'))")
            not_shown(fields["id"])                   # пароль считается секунды: «Показать» могло успеть раньше
            _hide(conn, fields["id"], True)
            _keep_leaving(conn, fields["id"])
            keep_card(conn, envelope, pair.public(), fields)
            _gone_ready(conn, pair, fields["id"], fields["n"])
    _spent(conn, uid, text)
    return mine(conn, uid, name)


def show(conn: psycopg.Connection, state, uid: str, name: str | None, opener=None, *,
         today: date | None = None, denies: bool = False) -> dict:
    """«Показать» и «Готово» показанной: ключ человека (сделан при первом «Показать» из `none`), подпись визиткой
    черновика, новая версия в people_card и «показать здесь» у отмеченных кристаллов. Отправку на серверы делает
    обмен; где визитка уже стояла, он сначала спросит, стоит ли ещё (CHECK). Ключ, о котором никто не знает
    (keyfile.loose), пока сервер называет другой id этого человека, — тоже «Ключ на другом компьютере»: показанная
    визитка оставила бы у одного человека два id."""
    from . import keyfile, people_net

    today = today or _utc_today()
    draft = _draft(conn, uid)
    clouds = [c for c in _clouds(conn) if not c["older"]]
    # «Это не я» жмут, не видя черновика: визитка остаётся там, где показана
    where = [c["remote"] for c in clouds if (c["want"] if denies else c["remote"] in draft.get("where", []))]
    if not where:
        raise PeopleError("where: choose a cloud crystal", code="no_crystal", status=409)
    if keyfile.loose(conn) is not None:
        _no_key_elsewhere(conn, uid)
    kid = _own_id(conn)
    was, text = _was(conn, kid, draft), _draft_text(conn, kid, {} if denies else draft)
    same = _same_card(conn, kid, name, text, was, today=today, denies=denies)
    if not same:
        pair, envelope, fields = _new_version(conn, state, uid, name, opener, text, was, today=today, denies=denies)
        kid = fields["id"]
    with conn.transaction():
        if not same:
            _keep_leaving(conn, kid)
            keep_card(conn, envelope, pair.public(), fields)
            _gone_ready(conn, pair, kid, fields["n"])
        reveal(conn, kid)
        # снятая галочка: визитку убирает DELETE /people/cards/me при обмене. Ответа на последнюю версию могло ещё не
        # быть, а прежняя там лежит: убрать просят всегда, где её не было — ничего не изменится
        # (сервер без визиток об этом не спрашивают: строка не ждёт)
        none = [rid for rid, has in people_net.servers_with_cards(conn).items() if not has]
        conn.execute("UPDATE people_there t SET want = false, result = CASE WHEN t.remote::text = ANY(%s) THEN NULL "
                     f"ELSE 'unshow' END WHERE t.id = %s AND {_SHOWN} AND NOT (t.remote::text = ANY(%s))",
                     (none, kid, where))
        for remote in where:
            # ответ пуст и у той же подписи: обмен положит визитку ещё раз — администратор мог убрать её и вернуть id
            # («Вернуть на сервер»), а этому компьютеру об этом никто не скажет (read-18 people-records-1). Где она уже
            # стоит (LIES), её меняют, а не показывают заново: снятую с другого своего компьютера нажатие не вернёт
            conn.execute("INSERT INTO people_there AS t (remote, id, want) VALUES (%s, %s, true) ON CONFLICT (remote, "
                         f"id) DO UPDATE SET want = t.want OR NOT {LIES}, result = CASE WHEN {LIES} THEN '{CHECK}' "
                         f"END, n = CASE WHEN %s OR {LIES} THEN t.n END", (remote, kid, same))
        # my pointers go there after it once more: «Убрать» took them off the server together with the card
        conn.execute("UPDATE people_there t SET n = NULL, result = NULL FROM people_card c WHERE c.id = t.id "
                     "AND (c.now_id = %s OR c.id = ANY(%s::text[])) AND t.remote::text = ANY(%s)",
                     (kid, _own_former(conn, kid), where))
        _spent(conn, uid, text)
    return mine(conn, uid, name)


def found(conn: psycopg.Connection, uid, former, own, *, today: date | None = None) -> None:
    """«Нашёлся прежний ключ» (keyfile._before: оба секрета открыты, former и own — keys.Pair). Прежняя визитка
    становится указателем (`now` — свой id); своя показанная подписывается заново с прежним id в `was` и с теми, кого
    называла прежняя (указатель их уже не назовёт), её текст тот же; непоказанной не появляется: `was` ждёт в
    черновике, пустое «О себе» берётся из прежней. По двум визиткам остальные соединяют сами (_join_proven). Ответ «Нет»
    или «Разные люди» остаётся в силе: ничего не подписывается. Наружу обе уходят обменом и только туда, где своя
    показана. Зовётся в транзакции «Ввести ключ»; второй раз — ничего нового."""
    today = today or _utc_today()
    me, kid, old = str(uid), own.id(), former.id()
    note = conn.execute("SELECT draft, coalesce(apart, '{}') FROM people_note WHERE who = %s", (me,)).fetchone()
    draft, parted = (note[0] or {}, note[1]) if note else ({}, [])

    def refused(who: str) -> bool:
        return bool({who, holder(conn, who)} & set(parted))

    if refused(old):
        return
    held = ("SELECT name, about, was, denies, now_id, signed FROM people_card WHERE id = %s AND signed IS NOT NULL "
            "AND NOT gone")
    before = conn.execute(held, (old,)).fetchone()
    card = conn.execute(held + " AND now_id IS NULL", (kid,)).fetchone()

    def was(named) -> list[str]:
        ids = dict.fromkeys([*((before[2] if before is not None else None) or []), *(named or [])])
        return [*(w for w in ids if w not in (old, kid) and not refused(w)), old][-WAS_MAX:]

    draft = {**draft, "was": was(draft.get("was"))}
    if card is None and before is not None:
        for field, text in {"about": before[1], **more(before[5])}.items():
            if text and not draft.get(field):
                draft[field] = text

    def lay(pair, **fields) -> int:
        n = next_n(today, _former_n(conn, pair.id(), today))
        envelope = sign_own(pair, pair.id(), n=n, today=today, **fields)
        keep_card(conn, envelope, pair.public(), judge_card(envelope, pair.public(), today=today)[1])
        return n

    with conn.transaction():
        conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (me,))
        conn.execute("UPDATE people_note SET draft = %s WHERE who = %s", (Jsonb(draft), me))
    try:
        with conn.transaction():
            if before is None or before[4] != kid:
                lay(former, now=kid)
                # «Убрать» у старой визитки, которое ждёт связи, остаётся в силе
                conn.execute("UPDATE people_there SET result = NULL, n = NULL WHERE id = %s "
                             "AND (want OR coalesce(result, '') NOT IN ('remove', 'unshow'))", (old,))
            if card is not None and set(ids := was(card[2])) != set(card[2] or []):
                rest = {field: text or "" for field, text in more(card[5]).items()}
                _gone_ready(conn, own, kid, lay(own, name=card[0], about=card[1] or "", **rest, was=ids,
                                                denies=card[3]))
                conn.execute("UPDATE people_there SET result = NULL, n = NULL WHERE id = %s AND want", (kid,))
    except CardError:
        return                            # сто версий за день: прежний ключ введён, завтра его можно ввести ещё раз


def remove_own(conn: psycopg.Connection, state, uid: str, name: str | None, *, today: date | None = None,
               opener: dict | None = None) -> dict:
    """«Убрать» свою визитку, без пароля: её текст — в черновик, а набранный там остаётся; отзыв ключом человека:
    подписанный сейчас, если секрет открыт или введён (opener), иначе подписанный вместе с визиткой (_gone_ready). Нет и
    его — здесь остаётся порог, а сервер убирает её токеном: DELETE /people/cards/me; галочки сняты. Повтор, пока сервер
    не ответил, шлёт тот же отзыв. Старые визитки прежних id уходят этим же нажатием. repairs-net-4: a server
    that kept the card (`held`) gets the removal again, now with a revocation."""
    from . import keyfile, keys

    today = today or _utc_today()
    kid = _own_id(conn)
    row = conn.execute("SELECT n, about, gone AND signed IS NOT NULL, EXISTS (SELECT 1 FROM people_there t "
                       "WHERE t.id = c.id AND t.result = 'held'), signed FROM people_card c WHERE id = %s",
                       (kid,)).fetchone() if kid else None
    if row is None:
        _former_leave(conn, kid)
        return mine(conn, uid, name)
    with conn.transaction():
        _former_leave(conn, kid)
        draft = _draft(conn, uid)
        rest = {f: draft.get(f) or text for f, text in {"about": row[1], **more(row[4])}.items() if text}
        conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (uid,))
        conn.execute("UPDATE people_note SET draft = %s WHERE who = %s", (Jsonb(
            {**draft, **rest, "where": []}), uid))
        person = (keyfile.read(state) or {}).get("person") or {}
        can_sign, revoked, held = person.get("state") == "open" or opener is not None, row[2], row[3]
        if revoked and not (can_sign and held):
            pass                                    # подписан и ещё едет: порог на его месте оставил бы копии у других
        elif can_sign:
            pair = keys.derive(keyfile.opened(state, opener), "identity")
            envelope = sign_own(pair, kid, n=next_n(today, _former_n(conn, kid, today)), today=today, gone=True)
            keep_card(conn, envelope, pair.public(), judge_card(envelope, pair.public(), today=today)[1])
        elif (ready := _signed_before(conn, kid, today)) is not None:
            keep_card(conn, *ready)
        else:
            threshold(conn, kid, today=today)
        conn.execute("UPDATE people_there t SET want = false, result = 'remove' WHERE t.id = %s "
                     f"AND (t.want OR t.result = 'held' OR NOT %s AND {_SHOWN})", (kid, revoked))
    return mine(conn, uid, name)


# --- вызовы других частей (net-6 person_keys._bind_people, team.remove): в той же транзакции ---

def own_id(conn: psycopg.Connection, uid, kid: str) -> None:
    """id стал id участника (`bound`): принесённая раньше визитка этого id снимается с полки, остаётся порог."""
    row = conn.execute("SELECT brought_by FROM people_card WHERE id = %s AND signed IS NOT NULL", (kid,)).fetchone()
    if row is not None and row[0] is not None:
        threshold(conn, kid)


def holder(conn: psycopg.Connection, kid: str, crystal=None) -> str | None:
    """The uid that holds an id for cards: the one whose row was presented first (others can learn the id only after
    it was presented). crystal None — any crystal. An id from a bundle holds nothing. None — nobody here."""
    if not conn.execute("SELECT to_regclass('person_key')").fetchone()[0]:
        return None
    # inside one crystal (the server) since moves on every change of state (accept_by_time, «Принять»): seen, the
    # local time the row was first presented, decides first there (read-7 keys-people-0)
    order = HOLDER_FIRST if crystal is None else "seen, since"
    row = conn.execute("SELECT person::text FROM person_key WHERE id = %s AND by <> 'import' "
                       "AND (%s::uuid IS NULL AND crystal IS NOT NULL OR crystal = %s::uuid) "
                       f"ORDER BY {order} LIMIT 1", (kid, crystal, crystal)).fetchone()
    return row[0] if row else None


def closed(conn: psycopg.Connection, uid, kid: str) -> None:
    """id отклонён или `barred`: его визитка здесь убирается, остаётся порог — только если этот uid держит id
    (signatures-2: id чужого человека, названный своим, не снимает его визитку)."""
    if holder(conn, kid) not in (None, str(uid)):
        return
    if conn.execute("SELECT 1 FROM people_card WHERE id = %s AND signed IS NOT NULL", (kid,)).fetchone():
        threshold(conn, kid)


def left(conn: psycopg.Connection, uid) -> None:
    """Участника исключили: его визитка и полка удаляются, остаются пороги; визитка остаётся, если тот же id принят
    здесь у другого участника."""
    if conn.execute("SELECT to_regclass('people_card')").fetchone()[0] is None:
        return
    for (kid,) in conn.execute("SELECT DISTINCT id FROM person_key k WHERE k.person = %s AND NOT EXISTS ("
                               "SELECT 1 FROM person_key o WHERE o.id = k.id AND o.person <> k.person "
                               "AND o.state = 'bound')", (uid,)).fetchall() \
            if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] else []:
        closed(conn, uid, kid)
    for (kid,) in conn.execute("SELECT id FROM people_card WHERE brought_by = %s AND signed IS NOT NULL",
                               (uid,)).fetchall():
        threshold(conn, kid)
