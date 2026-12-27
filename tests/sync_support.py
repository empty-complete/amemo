"""Два amemo и сервер команды в тестах синхронизации: сервер — служба в процессе на базе pg (фикстуры world и
server_ из test_team_service), клиенты — свои схемы pg2 и pg3 с подключённым кристаллом, транспорт — AppTransport,
который тест может оборвать (cut), повторить (repeat) и лишить ответа (drop_answer)."""
from __future__ import annotations

from dataclasses import dataclass, field

import pytest

from amemo import api, db, identity, person_keys, sync, team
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
        self.sent: list[dict] = []    # every request that left, whole: path, parameters, body, file bytes, headers

    def request(self, method, path, *, params=None, json_body=None, data=None, headers=None):
        if self.cut:
            raise sync.TransportError("the test cut the connection")
        self.sent.append({"method": method, "path": path, "params": params, "json": json_body,
                          "data": data.decode("utf-8", "replace") if isinstance(data, bytes) else data,
                          "headers": headers})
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


def publish(member: "Member", refs, *, with_links: bool = False, files: bool = False) -> dict:
    """Publish as the window does: the preview first, then the click with its digest (required, amemo.outgoing).
    files — every tick «Отправить файл» on (lit-31; off by default, as in the window)."""
    refs = [r if str(r).startswith("atm:") else f"atm:{r}" for r in refs]
    preview = sync.publish_preview(member.conn, member.name, refs)
    choice = None
    if files:
        choice = {d: True for item in preview["outgoing"] for f in item["files"] for d in f.get("digests") or ()}
        preview = sync.publish_preview(member.conn, member.name, refs, files=choice)
    return sync.publish(member.conn, member.name, refs, with_links=with_links, agent=member.agent,
                        digest=preview["digest_with_links" if with_links else "digest"], files=choice)


def doc(label: str, **extra) -> dict:
    return {"kind": "document", "label": {"ru": label}, **extra}


def connect(server_kb, http, conn, tmp_path, who: str, *, role: str = "member", code: str | None = None,
            device: str | None = None) -> Member:
    """Клиент: своя база, человек who, участник сервера с тем же uid, подключённый кристалл с синхронизацией.
    code — код приглашения (устройства: второй компьютер того же uid); без него — обычное с ролью role."""
    db.prepare(conn)
    agent = f"person:{who}"
    me = identity.show(conn, agent)
    joined = team.join(server_kb, code or team.invite(server_kb, role=role)["code"], name=me["name"], uid=me["uid"],
                       device=device or f"{who}-laptop")
    crystal = team.crystal(server_kb)
    conn.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, state) "
                 "VALUES (%s, 'team', 'http://127.0.0.1:8767', %s, %s, %s, %s, %s, %s, 'connected')",
                 (uuid7(), joined["token"], joined["token_id"], crystal["id"], crystal["name"], role,
                  joined["member"]["uid"]))
    transport = AppTransport(http, joined["token"])
    docs = tmp_path / f"docs-{who}"
    docs.mkdir(parents=True, exist_ok=True)
    member = Member(conn, ObjectStore(tmp_path / f"objects-{who}", docs), transport, agent, me["uid"], docs=docs,
                    extra={"token_id": joined["token_id"]})
    sync.enable(conn, "team", transport, store=member.store)
    member.crystal = sync.get(conn, "team").crystal
    member.personal = conn.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()[0]
    return member


@pytest.fixture
def pg3(request, pg):
    """Третья чистая схема на том же сервере — второй участник."""
    from conftest import third_schema
    with third_schema(request) as conn:
        yield conn


@pytest.fixture
def two(server_, world, kb, pg2, pg3, tmp_path, monkeypatch):
    """Сервер и два участника, a и b; sync.transport_for отдаёт транспорт участника по его соединению."""
    http = server_()
    a = connect(kb, http, pg2, tmp_path, "alex")
    b = connect(kb, http, pg3, tmp_path, "bella")
    by_conn = {id(a.conn): a.transport, id(b.conn): b.transport}
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: by_conn[id(conn)])
    # no folder of keys: a service started by another test of this process leaves its own in the module, and the first
    # exchange would make a key there and sign
    monkeypatch.setattr(person_keys, "HOME", [None])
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


def outgoing(member: Member) -> str:
    """Everything this member's amemo sent to the server, as one text (the traffic recorder)."""
    import json
    return json.dumps(member.transport.sent, ensure_ascii=False, default=str)


PERSONAL_TABLES = (
    ("atom", "SELECT to_jsonb(t)::text FROM atom t WHERE t.crystal <> ALL(%(c)s)"),
    ("atom_revision", "SELECT to_jsonb(t)::text FROM atom_revision t JOIN atom a ON a.id = t.atom_id "
                      "WHERE a.crystal <> ALL(%(c)s)"),
    ("link", "SELECT to_jsonb(t)::text FROM link t JOIN atom a ON a.id = t.src_atom WHERE a.crystal <> ALL(%(c)s)"),
    ("source", "SELECT to_jsonb(t)::text FROM source t JOIN atom_revision r ON r.id = t.atom_revision_id "
               "JOIN atom a ON a.id = r.atom_id WHERE a.crystal <> ALL(%(c)s)"),
    ("review_item", "SELECT to_jsonb(t)::text FROM review_item t JOIN atom a ON a.id = t.record_id "
                    "WHERE a.crystal <> ALL(%(c)s)"),
    ("status_log", "SELECT to_jsonb(t)::text FROM status_log t JOIN atom a ON a.id = t.record_id "
                   "WHERE a.crystal <> ALL(%(c)s)"),
    ("folder_log", "SELECT to_jsonb(t)::text FROM folder_log t JOIN atom a ON a.id = t.record_id "
                   "WHERE a.crystal <> ALL(%(c)s)"),
    ("object", "SELECT to_jsonb(t)::text FROM object t WHERE NOT EXISTS (SELECT 1 FROM sync_object s "
               "WHERE s.object_id = t.id)"),
)


def personal_rows(conn) -> dict:
    """Every row of every personal record, byte for byte (rows of connected crystals left out): «the exchange never
    changes my rows» is checked against this."""
    copies = [r[0] for r in conn.execute("SELECT crystal FROM remote WHERE crystal IS NOT NULL").fetchall()]
    return {table: [r[0] for r in conn.execute(sql + " ORDER BY 1", {"c": copies}).fetchall()]
            for table, sql in PERSONAL_TABLES}


def upload(member: Member, server_kb, admin_agent: str, tmp_path, record_ids, *, with_files: bool = False) -> None:
    """The owner's own records go to the server as a bundle (scenario 1): an administrator imports them into the
    team crystal, ids kept, revisions new."""
    from amemo import bundle
    folder = tmp_path / f"bundle-{len(list(tmp_path.glob('bundle-*')))}"
    bundle.export(member.conn, store=member.store, folder=folder,
                  selection=bundle.Selection(refs=tuple(f"atm:{r}" for r in record_ids)), agent=member.agent,
                  with_files=with_files)
    bundle.import_(server_kb, ObjectStore(tmp_path / "objects"), folder, agent=admin_agent)
