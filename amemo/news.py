"""«Новое» кристалла и отметка «прочитано до сих пор» (спецификация 2026-12-14-amemo-team-work-design, план того же
дня, решение e).

Отметка — read_mark (кристалл, человек). На сервере команды у командного кристалла — номер журнала sync_log (seq):
одна на все устройства участника. В своём amemo у личного кристалла — время (at). Подключённая копия своей отметки
не держит: «Новое» и «прочитано» уходят на сервер (api.crystal_news, api.crystal_read).

События после отметки (по умолчанию — решения, отклонения и вопросы; everything — любые новые записи):
- created — новая запись (ревизия 1): на сервере — первая строка журнала этой ревизии после отметки;
- superseded — запись выведена из оборота (статус superseded): строка status_log не раньше первой строки журнала
  этой записи после отметки (с запасом SKEW: событие у самой отметки может повториться, но не потеряется);
- divergence — открытый пункт расхождения, первая строка журнала которого после отметки;
- question_closed — действующая связь answers от решения к вопросу, первая строка журнала которой после отметки.
Автор события — человек пакета (changeset.person) или, у статуса, человек агента status_log. Свои события (тот же
uid — и модели человека пишут с его uid) не показываются; автор неизвестен (агент программы) — показывается.
Только записи, которые сейчас в этом кристалле; подпись — текущей ревизии. Тема — полнотекстовый отбор по
search_document, без журнала поиска.

Чтение «Нового» отметку не двигает. Двигает только read (человек нажал «прочитано» или долистал): до cursor ответа
«Нового», только вперёд.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

import psycopg

from . import lang

KINDS = ("decision", "deviation", "question")
LIMIT_DEFAULT, LIMIT_MAX = 20, 500
TOPIC_MAX = 400
SKEW = "1 second"              # запас сверки времени строки status_log с журналом (_touched)
EVENTS = ("created", "superseded", "divergence", "question_closed")


class NewsError(ValueError):
    code = "bad_request"


def _server(conn: psycopg.Connection) -> bool:
    from . import team
    return team.initialised(conn)


def _since(mode: str, ref: str, time: str) -> str:
    """Условие «появилось после отметки и не позже снимка»: по журналу (log) — первая строка ref после отметки; по
    времени (time) — time после отметки."""
    if mode == "log":
        return (f"(NOT EXISTS (SELECT 1 FROM sync_log o WHERE o.ref = {ref} AND o.seq <= %(mark)s) AND EXISTS "
                f"(SELECT 1 FROM sync_log o WHERE o.ref = {ref} AND o.seq > %(mark)s AND o.seq <= %(last)s))")
    return f"({time} > %(at)s AND {time} <= %(now)s)"


def _touched(mode: str, ref: str, row: str, time: str) -> str:
    """Строка status_log row записи ref — после отметки: по журналу — не раньше первой строки журнала этой записи
    после отметки, с запасом SKEW (время строки берёт код и бывает чуть раньше начала её транзакции, а номер
    транзакции не годится: запись в точке сохранения получает свой); по времени — time после отметки."""
    if mode == "log":
        return (f"{time} >= (SELECT min(o.at) FROM sync_log o WHERE o.ref = {ref} AND o.kind = 'atom' "
                f"AND o.seq > %(mark)s AND o.seq <= %(last)s) - interval '{SKEW}'")
    return f"({time} > %(at)s AND {time} <= %(now)s)"


def _topic(topic: str | None) -> str:
    if topic is None:
        return ""
    return (" AND EXISTS (SELECT 1 FROM search_document d WHERE d.target = 'atom' AND d.record_id = a.id "
            f"AND d.search_vector @@ {lang.tsquery('%(topic)s')})")


def _queries(mode: str, topic: str | None, everything: bool) -> list[str]:
    """SQL событий: (событие, id записи, вид, uid автора, агент автора, время, порядок)."""
    from . import visibility

    # облачный вызов: события скрытых записей не попадают ни в список, ни в число (повтор ревью NEW-9)
    where_topic = _topic(topic) + f" AND {visibility.sql('a')}"
    kinds = "" if everything else " AND a.kind = ANY(%(kinds)s)"
    return [
        "SELECT 'created', a.id, a.kind, cs.person, cs.agent, r.recorded_at FROM atom_revision r "
        "JOIN atom a ON a.id = r.atom_id JOIN changeset cs ON cs.id = r.changeset_id "
        f"WHERE r.n = 1 AND a.crystal = %(crystal)s{kinds} AND {_since(mode, 'r.id', 'r.recorded_at')}{where_topic}",
        "SELECT 'superseded', a.id, a.kind, p.uid, s.agent, s.changed_at FROM status_log s "
        "JOIN atom a ON a.id = s.record_id LEFT JOIN person p ON p.agent = s.agent "
        "WHERE s.status = 'superseded' AND a.crystal = %(crystal)s AND a.status = 'superseded' "
        f"AND {_touched(mode, 'a.id', 's', 's.changed_at')}{where_topic}",
        "SELECT 'divergence', a.id, a.kind, cs.person, cs.agent, i.created_at FROM review_item i "
        "JOIN atom a ON a.id = i.record_id LEFT JOIN changeset cs ON cs.id = i.changeset_id "
        "WHERE i.reason = 'divergence' AND i.state IN ('queued', 'claimed') AND a.crystal = %(crystal)s "
        f"AND {_since(mode, 'i.id', 'i.created_at')}{where_topic}",
        "SELECT 'question_closed', a.id, a.kind, cs.person, cs.agent, l.created_at FROM link l "
        "JOIN atom a ON a.id = l.dst_atom JOIN atom d ON d.id = l.src_atom JOIN changeset cs ON cs.id = l.changeset_id "
        "WHERE l.rel = 'answers' AND l.retired_at IS NULL AND a.kind = 'question' AND d.kind = 'decision' "
        f"AND a.crystal = %(crystal)s AND {_since(mode, 'l.id', 'l.created_at')}{where_topic} "
        f"AND {visibility.sql('d')}",
    ]


def _limit(value) -> int:
    if value is None:
        return LIMIT_DEFAULT
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= LIMIT_MAX:
        raise NewsError(f"limit: from 1 to {LIMIT_MAX}")
    return value


def _topic_text(value) -> str | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if not isinstance(value, str) or len(value) > TOPIC_MAX or "\x00" in value:
        raise NewsError(f"topic: a text of up to {TOPIC_MAX} characters")
    return value.strip()


NEVER = datetime(1, 1, 1, tzinfo=timezone.utc)      # отметки нет: всё — новое


def _mark(conn, crystal: uuid.UUID, person: uuid.UUID | None) -> tuple[int, datetime]:
    row = conn.execute("SELECT seq, at FROM read_mark WHERE crystal = %s AND person = %s",
                       (crystal, person)).fetchone() if person is not None else None
    return (row[0], row[1] or NEVER) if row else (0, NEVER)


def _related(conn, crystal: uuid.UUID, shown: list[tuple]) -> dict[tuple, uuid.UUID]:
    """Вторая строка события (экран «Новое»): у нового отклонения — что оно заменяет (его связь supersedes), у
    заменённой записи — отклонение, которое её заменило, у закрытого вопроса — решение (связь answers). Только
    действующие связи и записи этого кристалла; первая по времени связи."""
    want = {
        "deviation": [r[1] for r in shown if r[0] == "created" and r[2] == "deviation"],
        "superseded": [r[1] for r in shown if r[0] == "superseded"],
        "question_closed": [r[1] for r in shown if r[0] == "question_closed"],
    }
    if not any(want.values()):
        return {}
    from . import visibility

    out: dict[tuple, uuid.UUID] = {}
    # облачный вызов: скрытая запись второй строкой не становится — строки нет, а не событие пропадает целиком
    pick = ("SELECT %s::text, l.{atom}, l.{other}, l.created_at FROM link l JOIN atom o ON o.id = l.{other} "
            "WHERE l.rel = %s AND l.retired_at IS NULL AND l.{atom} = ANY(%s) AND o.crystal = %s")
    seen = f" AND {visibility.sql('o')}"          # после format: в условии есть фигурные скобки литерала массива
    sql = " UNION ALL ".join([
        pick.format(atom="src_atom", other="dst_atom") + seen,
        pick.format(atom="dst_atom", other="src_atom") + seen + " AND o.kind = 'deviation'",
        pick.format(atom="dst_atom", other="src_atom") + seen + " AND o.kind = 'decision'",
    ]) + " ORDER BY 1, 2, 4"
    rows = conn.execute(sql, ("created", "supersedes", want["deviation"], crystal,
                              "superseded", "supersedes", want["superseded"], crystal,
                              "question_closed", "answers", want["question_closed"], crystal)).fetchall()
    for event, atom, other, _at in rows:
        out.setdefault((event, atom), other)
    return out


def events(conn: psycopg.Connection, crystal: uuid.UUID, *, person: uuid.UUID | None, everything: bool = False,
           topic=None, limit=None) -> dict:
    """News: события кристалла после отметки человека person (новые первыми), их число и cursor — докуда отметит
    read. Одним снимком; ничего не пишет."""
    limit, topic = _limit(limit), _topic_text(topic)
    mode = "log" if _server(conn) else "time"
    fresh = conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
    with conn.transaction():
        if fresh:                                         # внутри чужой транзакции — её снимок
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        seq, at = _mark(conn, crystal, person)
        last = conn.execute("SELECT coalesce(max(seq), 0) FROM sync_log").fetchone()[0] if mode == "log" else 0
        now = conn.execute("SELECT clock_timestamp()").fetchone()[0]
        params = {"crystal": crystal, "kinds": list(KINDS), "mark": seq, "last": last, "at": at, "now": now,
                  "topic": topic}
        def gather(every: bool) -> dict[tuple, tuple]:
            found: dict[tuple, tuple] = {}
            for sql in _queries(mode, topic, every):
                for event, atom, kind, uid, agent, when in conn.execute(sql, params).fetchall():
                    if person is not None and uid == person:
                        continue                          # свои действия (и своих моделей) — не новость
                    found.setdefault((event, atom), (event, atom, kind, uid, agent, when))
            return found

        # один проход по всем событиям: «важное» — те же строки без новых записей других видов. Отметка одна на все
        # события: «прочитано» до cursor закрывает и то, чего этот ответ не показал (заметки при «важном», события за
        # limit). unread_all — сколько закрыла бы отметка; экран отмечает при долистывании, только показав всё
        every = gather(True)
        unread_all = len(every)
        found = every if everything else {key: row for key, row in every.items()
                                          if row[0] != "created" or row[2] in KINDS}
        rows = sorted(found.values(), key=lambda r: (r[5], str(r[1])), reverse=True)
        shown = rows[:limit]
        related = _related(conn, crystal, shown)
        labels = dict(conn.execute("SELECT atom_id, payload->'label' FROM atom_current WHERE atom_id = ANY(%s)",
                                   ([r[1] for r in shown] + list(related.values()),)).fetchall())
        names = dict(conn.execute("SELECT uid, name FROM person WHERE uid = ANY(%s)",
                                  ([r[3] for r in shown if r[3] is not None],)).fetchall())
    out = [{"event": event, "kind": kind, "ref": f"atm:{atom}", "label": lang.pick(labels.get(atom), lang.current()),
            "by": {"uid": str(uid) if uid else None, "name": names.get(uid), "agent": agent},
            "at": when.isoformat(),
            "related": ({"ref": f"atm:{related[(event, atom)]}",
                         "label": lang.pick(labels.get(related[(event, atom)]), lang.current())}
                        if (event, atom) in related else None)}
           for event, atom, kind, uid, agent, when in shown]
    cursor = str(last) if mode == "log" else now.isoformat()
    return {"crystal": str(crystal), "all": everything, "topic": topic, "unread": len(rows), "unread_all": unread_all,
            "events": out,
            "cursor": cursor, "mark": str(seq) if mode == "log" else (None if at == NEVER else at.isoformat())}


def read(conn: psycopg.Connection, crystal: uuid.UUID, *, person: uuid.UUID, up_to=None) -> dict:
    """Отметить прочитанным до up_to (cursor ответа «Нового»; без него — до конца сейчас). Отметка только движется
    вперёд и не дальше конца журнала (времени)."""
    if _server(conn):
        last = conn.execute("SELECT coalesce(max(seq), 0) FROM sync_log").fetchone()[0]
        if up_to is None:
            target = last
        else:
            try:
                target = int(str(up_to))
            except ValueError:
                raise NewsError("up_to: the cursor of a news answer is required") from None
            if not 0 <= target <= last:
                raise NewsError(f"up_to: from 0 to {last}")
        conn.execute("INSERT INTO read_mark (crystal, person, seq) VALUES (%s, %s, %s) ON CONFLICT (crystal, person) "
                     "DO UPDATE SET seq = greatest(read_mark.seq, EXCLUDED.seq)", (crystal, person, target))
    else:
        now = conn.execute("SELECT clock_timestamp()").fetchone()[0]
        if up_to is None:
            target = now
        else:
            try:
                target = datetime.fromisoformat(str(up_to))
            except ValueError:
                raise NewsError("up_to: the cursor of a news answer is required") from None
            if target.tzinfo is None:
                raise NewsError("up_to: the cursor of a news answer is required")
            target = min(target, now)
        conn.execute("INSERT INTO read_mark (crystal, person, at) VALUES (%s, %s, %s) ON CONFLICT (crystal, person) "
                     "DO UPDATE SET at = greatest(read_mark.at, EXCLUDED.at)", (crystal, person, target))
    seq, at = _mark(conn, crystal, person)
    return {"crystal": str(crystal), "mark": str(seq) if _server(conn) else at.isoformat()}


def count(conn: psycopg.Connection, crystal: uuid.UUID, *, person: uuid.UUID | None) -> int:
    """Число непрочитанных событий (по умолчанию — решения, отклонения, вопросы) для счётчика GET /crystals."""
    return events(conn, crystal, person=person, limit=1)["unread"]
