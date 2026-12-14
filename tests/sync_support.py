"""Два amemo и сервер команды в тестах синхронизации: сервер — служба в процессе на базе pg (фикстуры world и
server_ из test_team_service), клиенты — свои схемы pg2 и pg3 с подключённым кристаллом, транспорт — AppTransport,
который тест может оборвать (cut), повторить (repeat) и лишить ответа (drop_answer)."""
from __future__ import annotations

from dataclasses import dataclass, field

import pytest

from amemo import api, db, identity, sync, team
from amemo.ids import uuid7
from amemo.ocfl_store import ObjectStore


class AppTransport(sync.Transport):
    """HTTP к службе в процессе (starlette TestClient) с токеном участника."""

    def __init__(self, http, token: str):
        self.http, self.token = http, token
        self.cut = False
        self.drop_answer = 0          # столько запросов POST/PUT сервер выполнит, а ответ «потеряется»
        self.repeat = 0               # столько раз каждый запрос отправляется ещё раз
        self.rewrite = None           # (method, path, Answer) → Answer: подменить ответ сервера
        self.calls: list[tuple[str, str]] = []

    def request(self, method, path, *, params=None, json_body=None, data=None, headers=None):
        if self.cut:
            raise sync.TransportError("the test cut the connection")
        kw = {"params": params, "headers": {"Authorization": f"Bearer {self.token}", **(headers or {})}}
        if json_body is not None:
            kw["json"] = json_body
        if data is not None:
            kw["content"] = data
            kw["headers"]["Content-Type"] = "application/octet-stream"
        response = None
        for _ in range(1 + self.repeat):
            response = self.http.request(method, path, **kw)
        self.calls.append((method, path))
        if self.drop_answer and method in ("POST", "PUT") and path.endswith("/sync/push"):
            self.drop_answer -= 1
            raise sync.TransportError("the answer was lost", sent=True)
        answer = sync.Answer(response.status_code, response.content, response.headers.get("content-type", ""))
        return self.rewrite(method, path, answer) if self.rewrite else answer


@dataclass
class Member:
    conn: object
    store: ObjectStore
    transport: AppTransport
    agent: str
    uid: str
    name: str = "team"
    crystal: object = None
    personal: object = None
    docs: object = None
    extra: dict = field(default_factory=dict)

    def write(self, *payloads, links=None, crystal="team", records=None):
        """Пачка через свою службу (api.submit): новые записи — в командный кристалл (или личный), правки —
        records: [(record_id, base, payload)]."""
        proposals = [{"target": "atom", "payload": p} for p in payloads]
        for record_id, base, payload in records or []:
            proposals.append({"target": "atom", "record_id": str(record_id), "base_revision": base,
                              "payload": payload})
        target = self.crystal if crystal == "team" else crystal
        return api.submit(self.conn, self.store, self.docs, agent=self.agent, proposals=proposals, links=links,
                          crystal=str(target) if target else None)

    def exchange(self):
        return sync.exchange(self.conn, self.name, self.transport, store=self.store)


def doc(label: str, **extra) -> dict:
    return {"kind": "document", "label": {"ru": label}, **extra}


def connect(server_kb, http, conn, tmp_path, who: str, *, role: str = "member") -> Member:
    """Клиент: своя база, человек who, участник сервера с тем же uid, подключённый кристалл с синхронизацией."""
    db.prepare(conn)
    agent = f"person:{who}"
    me = identity.show(conn, agent)
    joined = team.join(server_kb, team.invite(server_kb, role=role)["code"], name=me["name"], uid=me["uid"],
                       device=f"{who}-laptop")
    crystal = team.crystal(server_kb)
    conn.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, state) "
                 "VALUES (%s, 'team', 'http://127.0.0.1:8767', %s, %s, %s, %s, %s, %s, 'connected')",
                 (uuid7(), joined["token"], joined["token_id"], crystal["id"], crystal["name"], role,
                  joined["member"]["uid"]))
    transport = AppTransport(http, joined["token"])
    docs = tmp_path / f"docs-{who}"
    docs.mkdir(parents=True, exist_ok=True)
    member = Member(conn, ObjectStore(tmp_path / f"objects-{who}"), transport, agent, me["uid"], docs=docs,
                    extra={"token_id": joined["token_id"]})
    sync.enable(conn, "team", transport, store=member.store)
    member.crystal = sync.get(conn, "team").crystal
    member.personal = conn.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()[0]
    return member


@pytest.fixture
def pg3(request, pg):
    """Третья чистая схема на том же сервере — второй участник."""
    from conftest import _schema
    with _schema(request.node.callspec.params["pg"]) as conn:
        yield conn


@pytest.fixture
def two(server_, world, kb, pg2, pg3, tmp_path, monkeypatch):
    """Сервер и два участника, a и b; sync.transport_for отдаёт транспорт участника по его соединению."""
    http = server_()
    a = connect(kb, http, pg2, tmp_path, "alex")
    b = connect(kb, http, pg3, tmp_path, "bella")
    by_conn = {id(a.conn): a.transport, id(b.conn): b.transport}
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: by_conn[id(conn)])
    return {"server": kb, "http": http, "a": a, "b": b, "world": world}


def snapshot(conn) -> dict:
    """Содержимое таблиц копии (кроме remote и служебных): для «повтор ничего не меняет»."""
    out = {}
    for table in ("atom", "atom_revision", "changeset", "link", "status_log", "folder_log", "review_item",
                  "verification", "source", "object", "object_version", "person", "agent", "sync_known",
                  "atom_about", "revision_verbatim", "folder", "sync_object"):
        rows = conn.execute(f"SELECT to_jsonb(t)::text FROM {table} t ORDER BY 1").fetchall()
        out[table] = [r[0] for r in rows]
    return out
