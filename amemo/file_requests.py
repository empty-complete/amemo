"""Программа просит файл (литература, lit-16; спецификация 2026-12-24-amemo-literature-design, раздел 6.12).

Программа цитирует файл путём от корня папки документов или ссылкой obj:. Абсолютный путь разрешается только в место,
которое добавил человек, и только у документа с галочкой «Для агентов» (place_for_agent). Иной абсолютный путь
документного типа оставляет строку file_request (ask) и отказ add_in_amemo: до «Добавить» файл не открывается:
ни stat, ни первые байты. Повторы складываются (одна открытая строка на путь), открытых не больше 20 (триггер 0070).

Наверху «Документов» строка «Claude Code просит: paper.pdf» (open_): «Добавить» (accept) добавляет файл, как
«Добавить» человека (http_add.add), и ставит документу галочку «Для агентов»; «Нет» (decline) закрывает строку.
Обратно — reopen («Вернуть» в «Новом»)."""
from __future__ import annotations

import uuid
from pathlib import PurePosixPath, PureWindowsPath

from . import objects, places
from .catalyst.dispatch import Refused
from .ids import uuid7

OPEN_LIMIT = 20


def _form(path: str) -> places.Form | None:
    try:
        return places.form(path)
    except (ValueError, places.NoDistro):
        return None


def absolute(path: str) -> bool:
    """Путь от корня диска (POSIX, C:\\…, \\\\сервер\\…), а не от корня папки документов."""
    return PurePosixPath(path).is_absolute() or PureWindowsPath(path).is_absolute() or path.startswith("\\\\")


def document_name(path: str) -> bool:
    """Документный тип по расширению: до ответа человека файл не открывается, поэтому подпись байт не читается."""
    name = PureWindowsPath(path).name if "\\" in path else PurePosixPath(path).name
    return PurePosixPath(name).suffix.lower() in places.DOCUMENT_TYPES


def place_for_agent(conn, path: str) -> objects.Version | None:
    """Версия файла, чьё живое место добавил человек и у чьего документа стоит галочка «Для агентов»; иначе None."""
    where = _form(path)
    if where is None or conn.execute("SELECT to_regclass('object_agents')").fetchone()[0] is None:
        return None
    row = conn.execute(
        "SELECT p.object_id, max(p.n) FROM object_place p JOIN object_agents g ON g.object_id = p.object_id "
        "WHERE p.kind = 'path' AND p.host = %s AND p.key = %s AND p.gone_at IS NULL "
        "AND starts_with(coalesce(p.added_by, ''), 'person:') GROUP BY p.object_id ORDER BY 2 DESC LIMIT 1",
        (where.host, where.key)).fetchone()
    if row is None:
        return None
    digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                          (row[0], row[1])).fetchone()[0]
    return objects.Version(row[0], row[1], digest, "file", False)


def _host(path: str) -> str:
    where = _form(path)
    return where.host if where is not None else places.this_side()


def declined(conn, path: str) -> bool:
    """Человек ответил «Нет» на запрос этого файла: тот же путь больше не просится (programs-7)."""
    return conn.execute("SELECT 1 FROM file_request WHERE host = %s AND path = %s AND state = 'declined' LIMIT 1",
                        (_host(path), path)).fetchone() is not None


def ask(conn, path: str, agent: str | None) -> uuid.UUID | None:
    """Оставить открытую строку запроса (повтор того же пути — та же строка); 20 открытых или путь, на который
    человек ответил «Нет», — None, строки нет."""
    host = _host(path)
    if host not in ("win", "wsl", "posix") or declined(conn, path):
        return None
    found = conn.execute("SELECT id FROM file_request WHERE host = %s AND path = %s AND state = 'open'",
                         (host, path)).fetchone()
    if found is not None:
        return found[0]
    if conn.execute("SELECT count(*) FROM file_request WHERE state = 'open'").fetchone()[0] >= OPEN_LIMIT:
        return None
    rid = uuid7()
    conn.execute("INSERT INTO file_request (id, path, host, agent, asked_at) VALUES (%s, %s, %s, %s, now()) "
                 "ON CONFLICT DO NOTHING", (rid, path, host, agent))
    return rid


def _name(path: str) -> str:
    return PureWindowsPath(path).name if "\\" in path else PurePosixPath(path).name


# имена клиентов MCP (clientInfo.name) так, как их пишет экран; иное — как прислал клиент
CLIENTS = {"claude-code": "Claude Code", "claude-ai": "Claude", "codex": "Codex", "codex-mcp-client": "Codex",
           "opencode": "OpenCode", "cursor": "Cursor"}


def client_of(state, agent: str | None) -> str | None:
    """Имя программы, которой последней пользовался агент (журнал «Подключений», ключ — seen.parts); нет — None."""
    from .agents import seen

    if not agent or state is None:
        return None
    best = None
    for key, info in seen.read(state).items():
        name, client, _ = seen.parts(key)
        if name == agent and client and (best is None or str(info.get("at")) > best[1]):
            best = (client, str(info.get("at")))
    return CLIENTS.get(best[0].lower(), best[0]) if best else None


def open_(conn, state=None) -> dict:
    """Открытые запросы для верхней строки «Документов»: имя файла, полный путь, кто просит (имя клиента MCP)."""
    rows = conn.execute("SELECT id, path, agent, asked_at FROM file_request WHERE state = 'open' "
                        "ORDER BY asked_at, id").fetchall()
    items = []
    for rid, path, agent, asked in rows:
        client = client_of(state, agent)
        items.append({"id": str(rid), "name": _name(path), "path": path, "client": client,
                      "asked": asked.isoformat()})
    return {"items": items}


def _row(conn, rid: str) -> tuple[uuid.UUID, str]:
    try:
        key = uuid.UUID(str(rid))
    except ValueError:
        raise Refused("not_found", 404) from None
    row = conn.execute("SELECT id, path FROM file_request WHERE id = %s AND state = 'open' FOR UPDATE",
                       (key,)).fetchone()
    if row is None:
        raise Refused("not_found", 404)
    return row


def accept(conn, settings, store, rid: str, *, agent: str) -> dict:
    """«Добавить»: файл добавляется, как «Добавить» человека, и документ получает галочку «Для агентов»."""
    return give(conn, settings, store, rid, agent=agent)[0]


def give(conn, settings, store, rid: str, *, agent: str) -> tuple[dict, list[str]]:
    """accept, и ещё — документы, которые получили галочку только этим ответом: их вернёт reopen."""
    from .service import http_add

    with conn.transaction():
        _, path = _row(conn, rid)
    # the request stays open when the file cannot be added (gone, not a document): the refusal says why
    result = http_add.add(conn, settings, store, agent, "files", [path])
    allowed = []
    for added in result.get("added", []):
        if not objects.agents_allowed(conn, uuid.UUID(added["id"])):
            allowed.append(added["id"])
        objects.set_agents(conn, added["id"], True, by=agent)
    conn.execute("UPDATE file_request SET state = 'accepted', decided_at = now() WHERE id = %s AND state = 'open'",
                 (uuid.UUID(str(rid)),))
    return {"added": result.get("added", []), "refused": result.get("refused", [])}, allowed


def decline(conn, rid: str) -> dict:
    with conn.transaction():
        key, _ = _row(conn, rid)
        conn.execute("UPDATE file_request SET state = 'declined', decided_at = now() WHERE id = %s", (key,))
    return {"declined": 1}


def reopen(conn, rid: str, allowed, *, agent: str) -> bool:
    """«Вернуть» ответ: запрос снова открыт. Документы allowed (give) теряют галочку «Для агентов», которую дал этот
    ответ; сами документы остаются. False — тот же файл уже просят снова или открытых запросов слишком много."""
    with conn.transaction():
        row = conn.execute("SELECT host, path FROM file_request WHERE id = %s AND state <> 'open' FOR UPDATE",
                           (uuid.UUID(str(rid)),)).fetchone()
        busy = conn.execute("SELECT count(*), count(*) FILTER (WHERE host = %s AND path = %s) FROM file_request "
                            "WHERE state = 'open'", row).fetchone() if row is not None else None
        if busy is None or busy[0] >= OPEN_LIMIT or busy[1]:
            return False
        for oid in allowed:
            if objects.agents_allowed(conn, uuid.UUID(oid)):
                objects.set_agents(conn, oid, False, by=agent)
        conn.execute("UPDATE file_request SET state = 'open', decided_at = NULL WHERE id = %s", (uuid.UUID(str(rid)),))
    return True
