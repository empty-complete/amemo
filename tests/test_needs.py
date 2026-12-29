"""«Новое» (design of 27 December, parts 2, 3 and 6.4; amemo/needs.py, amemo/catalyst/done.py): every question of the
closed list appears, is answered and comes back; whose it is on a server; what the exchange brings; what Catalyst
did and how it is taken back."""
import base64
import contextlib
import uuid
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from psycopg import Rollback
from psycopg.errors import RaiseException
from psycopg.types.json import Jsonb

import contract
from amemo import (about, api, asks, authorship, autobackup, away, bundle, db, identity, link_review, merges, needs,
                   records, review, rights, sync)
from amemo.agents import seen
from amemo.catalyst import credits, done
from amemo.ids import uuid7
from amemo.maintenance import runs
from amemo.versions import actions
from catalyst_support import distinct
from check_support import CHECK_PACK, value
from maintenance_support import cloud
from merge_support import OWNER, checked_pair, put
from test_enrichment import accept, linker, reviewer, seal
from test_recipes_graph_roles import published
from test_service_write import BOT, PERSON, V1, batch, fact, queued, written
from test_team_kinds import deviation
from test_team_service import at_server, auth
from test_versions_review_259_server import edit
from versions_support import cloud_crystal, head, my_edit, write

pytest_plugins = ["test_team_service", "sync_support"]

KEEPER = authorship.KEEPER_AGENT
ID, KEY = (base64.urlsafe_b64encode(bytes([n]) * 32).decode().rstrip("=") for n in (1, 2))
YESTERDAY = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
IDENTITY = {"id": ID, "key": {"state": "open", "saved": False, "made": YESTERDAY},
            "computers": [{"key": KEY, "since": YESTERDAY, "label": "Ноутбук", "state": "ask"},
                          {"key": ID, "since": YESTERDAY, "label": "Рабочий", "state": "here"}],
            "asks": [{"kind": "made_on", "crystal": str(uuid7()), "id": None, "name": "Рабочий"}]}
BROKEN = {**autobackup.sound({}, str(uuid7())), "on": True, "folder": "/b", "path": "/b", "last": {"at": YESTERDAY},
          "fail": {"reason": "store", "name": "Паспорт.pdf", "since": YESTERDAY}}


def body(text: str, *values, kind="note", **extra) -> dict:
    return {"kind": kind, "label": {"ru": text}, "summary_plain": {"ru": text}, "body": {"ru": text},
            "basis": "author", **({"content": {"values": list(values)}} if values else {}), **extra}


def page(call: needs.Call) -> dict:
    """The page as the service gives it, checked against the contract, the values of each kind too."""
    out = needs.page(call)
    contract.component("Needs", out)
    for row in out["items"]:
        assert not row["items"] or set(row["values"]) == ({"file"} if row["kind"] == "import" else set())
        for one in row["items"] or [row]:
            contract.validate(one["values"], contract.pointer("components", "schemas", "NeedValues", "properties",
                                                              one["kind"]))
    return out


def kinds(view: dict) -> list[str]:
    return [row["kind"] for row in view["items"]]


# --- no database ---

def test_the_closed_list_is_the_same_in_the_contract():
    assert list(needs.CASES) == list(contract.spec()["components"]["schemas"]["NeedValues"]["properties"])


def test_four_of_a_group_are_one_row_and_the_rest_of_many_waits():
    def rows(kind, n, **kw):
        return [needs.Row(kind, f"{kind}{i}", None, **kw) for i in range(n)]
    own = needs.Call(None, uuid7(), PERSON)
    assert [r.n for r in needs._grouped(rows("edit", 3, group="bot"))] == [1, 1, 1]
    [whole] = needs._grouped(rows("edit", 4, group="bot"))
    assert (whole.n, len(whole.items)) == (4, 4) and whole.key != whole.mark
    assert len(needs._grouped(rows("edit", 3, group="bot") + rows("edit", 1, group="other"))) == 4
    assert [r.n for r in needs._grouped(rows("edit", 2, group="tidied", least=2) + rows("edit", 2, group="bot"))] == [
        2, 1, 1]
    # contradictions, own and cloud ones together, and the questions about records of one cloud crystal
    assert needs._late(own, rows("refuted", 2) + rows("two_values", 2)) == [False] * 3 + [True]
    cloud = {"remote": uuid7(), "crystal": {"id": "one", "name": None}}
    other = {"remote": uuid7(), "crystal": {"id": "two", "name": None}}
    assert needs._late(own, rows("versions", 4, **cloud) + rows("ask", 1, **cloud) + rows("versions", 1, **other)) == [
        False, False, False, True, False, False]
    assert needs._late(own, rows("edit", 5)) == [False] * 5


def test_a_day_goes_on_past_a_silent_server_and_a_refusal(monkeypatch):
    asked = []
    conn = SimpleNamespace(transaction=contextlib.nullcontext, execute=lambda sql, params: SimpleNamespace(
        fetchone=lambda: (params[0].split("-")[0],)))

    def back(_conn, _id, record, _agent):
        asked.append(record)
        if record.startswith("silent"):
            raise sync.SyncError("no connection", state="offline", code="needs_connection")
        if record.startswith("strict"):
            raise sync.SyncError("not by this person", code="forbidden")
        if record.startswith("left"):                        # done at home, its record is in a cloud crystal by now
            raise RaiseException("amemo_sync: the crystal is synchronised with a team server")
        return True

    records_ = ["silent-1", "own-1", "silent-2", "strict-1", "left-1", "own-2"]
    monkeypatch.setitem(done._BACK, "linked", back)
    monkeypatch.setattr(done, "_things", lambda conn, **kw: [("linked", n, None, r) for n, r in enumerate(records_)])
    group = {"day": date.today().isoformat(), "group": "linked"}
    keys = [f"linked:{n}" for n in range(len(records_))]
    for guard in ({"keys": keys[:-1]}, {"keys": keys[:-1] + ["linked:other"]}, {"expected": len(keys) - 1}):
        with pytest.raises(needs.NeedError) as changed:
            done.undo(conn, agent=PERSON, **group, **guard)
        assert changed.value.code == "group_changed" and not asked
    out = done.undo(conn, agent=PERSON, **group, keys=keys[::-1])
    contract.component("NeedUndone", out)
    assert out["undone"] == 2 and asked == ["silent-1", "own-1", "strict-1", "left-1", "own-2"]
    assert [(s["ref"], s["code"]) for s in out["skipped"]] == [
        ("atm:silent-1", "needs_connection"), ("atm:silent-2", "needs_connection"), ("atm:strict-1", "refused"),
        ("atm:left-1", "changed_since")]


def test_things_are_put_back_past_a_silent_server_and_a_refusal(monkeypatch):
    asked = []

    def again(_call, entry) -> bool:
        asked.append(entry["ref"])
        if entry["crystal"] == "silent":
            raise sync.SyncError("no connection", state="offline", code="needs_connection")
        if entry["crystal"] == "strict":
            raise sync.SyncError("not by this person", code="forbidden")
        if entry["crystal"] == "left":
            raise RaiseException("amemo_sync: the crystal is synchronised with a team server")
        return entry["crystal"] == "own"

    kept = [{"key": f"typos:{n}", "done": "typos", "ref": f"atm:{n}", "crystal": crystal}
            for n, crystal in enumerate(["silent", "own", "silent", "strict", "changed", "left"])]
    conn = SimpleNamespace(transaction=lambda: contextlib.suppress(Rollback), execute=lambda sql, params: None)
    monkeypatch.setitem(done._AGAIN, "typos", again)
    monkeypatch.setattr(needs, "_kept", lambda *_: {"rows": kept})
    call = needs.Call(conn, uuid7(), PERSON)
    out = needs.undo(call, uuid7())
    contract.component("NeedUndone", out)
    assert out["undone"] == 1 and asked == ["atm:0", "atm:1", "atm:3", "atm:4", "atm:5"]
    assert [(s["ref"], s["code"]) for s in out["skipped"]] == [
        ("atm:0", "needs_connection"), ("atm:2", "needs_connection"), ("atm:3", "refused"),
        ("atm:4", "changed_since"), ("atm:5", "changed_since")]
    del kept[1:]                                             # nothing but the silence is left: the page says so
    with pytest.raises(sync.SyncError) as e:
        needs.undo(call, uuid7())
    assert e.value.code == "needs_connection"


@pytest.mark.parametrize("key, asked", [
    ({}, True), ({"saved": True}, False), ({"state": "absent"}, False),
    ({"made": datetime.now().astimezone().isoformat()}, False)])
def test_the_key_is_asked_about_from_the_second_day(key, asked):
    call = needs.Call(None, uuid7(), PERSON, memo={"identity": {"id": ID, "key": {**IDENTITY["key"], **key}},
                                                   "connected": ["a cloud crystal"]})
    assert bool(needs._key(call)) is asked
    call.memo["connected"] = []                              # without a cloud crystal nothing rests on it
    assert needs._key(call) == []


def test_a_backup_that_failed_is_one_row_until_a_copy_is_made():
    def rows(read) -> list:
        return needs._backup(needs.Call(None, uuid7(), PERSON, backup=read))

    def held():
        raise PermissionError(13, "held")
    [row] = rows(lambda: BROKEN)
    assert row.values == {"reason": "store", "name": "Паспорт.pdf", "last": YESTERDAY}
    assert rows(lambda: {**BROKEN, "fail": {**BROKEN["fail"], "tries": 9}})[0].key == row.key     # however often
    assert rows(lambda: {**BROKEN, "fail": None}) == rows(lambda: {**BROKEN, "on": False}) == []
    assert rows(held) == rows(None) == []                    # the other questions are shown all the same


def test_a_row_of_a_server_names_the_site_that_made_the_change(monkeypatch, tmp_path):
    """Two accesses of one address stay apart, and each is found in the log of the programs."""
    crystal = uuid7()
    monkeypatch.setattr(sync, "known_member", lambda _conn, asked: {crystal: "person:anna"}.get(asked))
    call = needs.Call(None, uuid7(), PERSON, state=tmp_path)
    server = needs.Connected(uuid7(), "team", crystal, "Команда", True, None, {}, {})
    for site, client, name in (("model:cloud-claude.ai-00dd", "claude-ai", "Claude"),
                               ("model:cloud-claude.ai-11ee", "Claude Web", "Claude Web")):
        assert seen.record(tmp_path, site, client=client)
        sent = {"uid": None, "name": None, "agent": identity.on_server(site, "person:anna"), "client": None}
        row = needs._from_server(call, server, {"key": f"edit:{uuid7()}", "kind": "edit", "who": sent})
        assert row.who == {"uid": None, "name": None, "agent": site, "client": name}


def test_one_row_of_a_group_of_a_server_goes_back_there(monkeypatch):
    server = needs.Connected(uuid7(), "team", uuid7(), "Команда", True, None, {}, {})
    home, sent, ended = f"cloud.{server.id}.", [], []
    kept = {"rows": [{"key": f"{home}edit:g:1.aaaaaaaa", "cloud": str(server.id), "undo": "there"}]}

    def execute(sql, params):
        ended.extend(params if sql.startswith("UPDATE") else ())
        return SimpleNamespace(fetchone=lambda: (kept, None))

    def forward(_conn, _remote, _method, path, body, *, agent):
        sent.append((path, body))
        if body == {"key": "edit:2"}:
            raise sync.SyncError("it was changed since", code="changed_since", extra={
                "skipped": [{"key": "edit:2", "ref": None, "code": "changed_since"}]})
        return {"undone": 1, "skipped": []}
    monkeypatch.setattr(sync, "get", lambda *_: None)
    monkeypatch.setattr(sync, "forward", forward)
    monkeypatch.setattr(needs, "_again", lambda *_: None)
    call = needs.Call(SimpleNamespace(execute=execute), uuid7(), PERSON, memo={"connected": [server]})
    answer_id = uuid7()
    assert needs.undo(call, answer_id, f"{home}edit:1") == {"undone": 1, "skipped": []}
    with pytest.raises(needs.NeedError) as e:
        needs.undo(call, answer_id, f"{home}edit:2")
    assert (e.value.code, e.value.extra["skipped"][0]["key"]) == ("changed_since", f"{home}edit:2")
    assert ended == []                                       # the others are still answered
    needs.undo(call, answer_id)
    assert ended == [answer_id] and sent == [
        ("/api/v1/needs/answers/there/undo", b) for b in ({"key": "edit:1"}, {"key": "edit:2"}, None)]


# --- the own amemo ---

@pytest.fixture
def own(pg, monkeypatch, tmp_path):
    """The own base of a person; each call is a new request."""
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    uid = identity.ensure(pg, PERSON)
    return lambda **kw: needs.Call(pg, uid, PERSON, state=tmp_path, owner="ann", **kw)


def question(kb, record, reason: str, *, text: dict | None = None, details: dict | None = None):
    """A question about a record as the check, an import or an old base leaves it; text — another text that waits."""
    revision, _, payload, _ = head(kb, record)
    changeset = None
    if text is not None:
        made = records.commit(kb, [records.Item("atom", {**payload, **text}, record, review_state="pending")],
                              agent=BOT)
        revision, changeset = made.revisions[0].revision_id, made.changeset_id
    records._ensure_agent(kb, BOT)
    return review.insert_item(kb, "atom", record, revision, reason, changeset_id=changeset, details=details or {},
                              agent=BOT, at=datetime.now(timezone.utc))["id"]


def refuted(kb, store, docs):
    """The record of a program in which the person wrote a line: only about such words Catalyst asks."""
    made = written(kb, store, docs, distinct(0, content={"values": [value("pressure", 0.3, "kPa")]}))
    record = made.records[0]["record_id"]
    my_edit(kb, record, {"body": {"ru": "Проверить по расчёту."}})
    contradicted(kb, record, "w0 = 0,30 кПа")
    return [record]


def contradicted(kb, record, quote: str) -> None:
    """Catalyst found another value in the document of the record."""
    review.resolve(kb, question(kb, record, "semantic"), "refuted", agent=KEEPER, confidence=0.9,
                   place={"source": 0, "quote": quote})


def corrected(kb, *_):
    """The document names the value of the record, and nothing about it is open (check.said)."""
    record = write(kb, body("Высота опоры", value("length", 12, "m"), body={"ru": "От плиты до башмака 12 м."}),
                   status="verified")
    contradicted(kb, record, "высота опоры 4 от плиты до башмака составляет 14 м")
    return [record]


def two_values(kb, *_):
    first = write(kb, body("Давление на стекло", value("pressure", 12, "kPa")), status="verified")
    second = write(kb, body("Давление по расчёту", value("pressure", 15, "kPa")), agent=BOT, status="needs_review")
    question(kb, second, "high_risk", details={"risk": ["conflict"], "candidates": [
        {"code": "conflict", "ref": f"atm:{first}", "suggest": "contradicts"}]})
    return [first, second]


def changed(kb, *_):
    record = write(kb, body("Длина трассы", value("length", 186, "m")), status="verified")
    question(kb, record, "edit", text={"content": {"values": [value("length", 188, "m")]}})
    return [record]


def departure(kb, *_):
    decision = write(kb, body("Опоры из стали", kind="decision"), status="verified")
    payload = {**deviation(f"atm:{decision}"), "basis": "assumed"}
    made = records.commit(kb, [records.Item("atom", payload, status="needs_review")],
                          [{"rel": "supersedes", "src": "@x", "dst": f"atm:{decision}"}], agent=BOT)
    record = made.revisions[0].record_id
    question(kb, record, "high_risk", details={"risk": ["template:deviation:always"]})
    return [decision, record]


def other_text(reason: str, title: str):
    def make(kb, *_):
        record = write(kb, body(title), status="verified")
        question(kb, record, reason, text={"body": {"ru": f"{title}: другой текст"}}, details={"base_revision": 1})
        return [record]
    return make


def always(kb, *_):
    record = write(kb, body("Закрыть в феврале", value("length", 2, "m"), kind="rule"), agent=BOT,
                   status="needs_review")
    question(kb, record, "high_risk", details={"risk": ["template:rule:always"]})
    return [record]


def folder(kb, *_):
    kb.execute("INSERT INTO project_trust (root, crystal, crystal_name) VALUES ('/work/cable-car', %s, 'Работа')",
               (uuid7(),))
    return []


def file(kb, *_, name="Паспорт.pdf"):
    kb.execute("INSERT INTO file_request (id, path, host, agent, asked_at) VALUES (%s, %s, 'posix', %s, now())",
               (uuid7(), f"/home/ann/{name}", BOT))
    return []


def signin(kb, *_):
    kb.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris) VALUES ('client-one', 'dcr', 'Claude', "
               "ARRAY['https://claude.ai/cb'])")
    kb.execute("INSERT INTO oauth_request (id, handle_hash, confirm, client, redirect_uri, code_challenge, scope, "
               "resource, expires_at) VALUES (%s, 'h', 'ABC-DEF', 'client-one', 'https://claude.ai/cb', %s, "
               "'amemo.read', 'r', now() + interval '10 minutes')", (uuid7(), "c" * 43))


def login(kb, *_):
    kb.execute("UPDATE maintenance_state SET enabled = true, last_reasons = '[\"auth_required\"]'")
    kb.execute("INSERT INTO maintenance_run (id, role, client, state, reason, finished_at) VALUES "
               "(%s, 'linker', 'claude-code', 'failed', 'auth_required', now())", (uuid7(),))


def paid(kb, *_, owner="ann"):
    kb.execute("INSERT INTO catalyst_settings (owner) VALUES (%s) ON CONFLICT DO NOTHING", (owner,))
    kb.execute("INSERT INTO catalyst_job (id, owner, thread, intent, context, snapshot, limits, plan, work_key, state, "
               "proposal) VALUES (%s, %s, 't', 'ask', %s, '{}', '{}', '{}', 'w', 'waiting_user', %s)",
               (uuid7(), owner, Jsonb({"message": "Сравни опоры"}),
                Jsonb({"id": str(uuid7()), "switch": "usage_limit", "clients": ["anthropic"], "cost": 0.4})))


def test_a_free_retry_in_news_offers_the_key_until_the_person_answers(own):
    kb = own().conn
    paid(kb)
    kb.execute("UPDATE catalyst_job SET deadline=now()")
    assert len(needs._paid(own())) == 1
    kb.execute("UPDATE catalyst_job SET state='waiting_budget',retry_at=now(),"
               "proposal=proposal||%s", (Jsonb({"waiting": "subscription", "switch": "provider_limit"}),))
    assert len(needs._paid(own())) == 1
    for answer in ("wait", "paid"):
        kb.execute("UPDATE catalyst_job SET switch=%s", (answer,))
        assert not needs._paid(own())


def accepted(kb, *_):
    kb.execute("INSERT INTO asked (id, url, name, link, code, state, role) VALUES "
               "(%s, 'https://team.example', 'Кухня', 'secret', 'code', 'yes', 'member')", (uuid7(),))


def refused(kb, *_):
    """A cloud crystal whose server refused a record; its first exchange went through."""
    lab, remote = cloud_crystal(kb), uuid7()
    record = write(kb, body("Смета ремонта"), crystal=lab)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync, sync_state, synced_at) VALUES "
               "(%s, 'lab', 'https://team.example', 't', %s, 'member', true, 'in_sync', now())", (remote, lab))
    kb.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state, reason, "
               "answered_at) VALUES (%s, %s, %s, %s, %s, '{}', '{}', 'rejected', %s, now())",
               (uuid7(), remote, uuid7(), PERSON, [record],
                Jsonb({"issues": [{"severity": "violation", "message": "нет поля «Подрядчик»"}]})))


ASKED = {"signin": signin, "login": login, "paid": paid, "accepted": accepted, "folder": folder, "file": file,
         "refuted": refuted, "two_values": two_values, "edit": changed, "deviation": departure,
         "versions": other_text("divergence", "Порядок пуска"), "import": other_text("imported", "Осмотр опор"),
         "rule": always, "refused": refused}


def test_every_question_of_the_own_amemo_is_on_the_page(own, store, docs, monkeypatch):
    kb = own().conn
    assert page(own()) == {"count": 0, "items": [], "crystals": [], "failed": [],
                           "done": {"fresh": 0, "any": False}}
    for make in ASKED.values():
        make(kb, store, docs)
    monkeypatch.setattr(needs.keyfile, "view", lambda *_: IDENTITY)
    write(kb, {**body("Мост"), "body": {"ru": "Длина моста сорок два метра. " * 40}})
    runs.set_executor(kb, "linker", "claude-code:claude-sonnet-4-5")
    runs.set_when(kb, "now")
    needs.warm_tidy(own())
    seen = page(own(backup=lambda: BROKEN))
    assert kinds(seen) == [k for k, case in needs.CASES.items() if case.where != "server"]
    assert seen["count"] == len(seen["items"]) and [c["unread"] for c in seen["crystals"]] == [0]
    rows = {row["kind"]: row for row in seen["items"]}
    assert (rows["refuted"]["place"]["quote"], rows["refuted"]["values"]["value"]["amount"]) == ("w0 = 0,30 кПа", 0.3)
    assert rows["refuted"]["values"]["says"] is None and rows["refuted"]["values"]["claim"]      # the same number
    assert [s["value"]["amount"] for s in rows["two_values"]["values"]["sides"]] == [12, 15]     # the older one first
    change = rows["edit"]["values"]
    assert (change["fields"], change["value"]["before"]["amount"], change["value"]["after"]["amount"]) == ([], 186, 188)
    assert [r["title"] for r in rows["deviation"]["refs"]] == ["Анкер М10 заменили на М12", "Опоры из стали"]
    assert rows["edit"]["who"]["agent"] == BOT and rows["login"]["values"] == {"id": "claude-code"}
    assert rows["refused"]["values"] == {"reason": "нет поля «Подрядчик»"}
    [one] = rows["import"]["items"]                          # a file is a list, however few its records
    assert (one["values"]["fields"], one["refs"]) == (["body"], rows["import"]["refs"])
    assert rows["accepted"]["crystal"] == {"id": None, "name": "Кухня"}
    assert rows["mine"]["values"]["computer"] == "Ноутбук"
    for kind, case in needs.CASES.items():                   # what is answered in its own place is refused here
        if kind in rows and case.answer is None:
            with pytest.raises(needs.NeedError, match="own place"):
                needs.answer(own(), rows[kind]["key"], "right")


def test_the_offer_to_tidy_counts_the_same_walls_as_the_pass_and_can_be_refused_for_good(own, monkeypatch):
    from amemo.maintenance import runs, tidy
    kb = own().conn
    for name in ("Bridge", "Quay"):
        write(kb, {**body(name), "body": {"en": "It stands over the canal. " * 40}})
    write(kb, {**body("Deck"), "body": {"en": "It stands over the canal.\n\n" * 40}})
    # a text of the person that is asked about already is not laid out on top of that, and not counted
    question(kb, write(kb, {**body("Pier"), "body": {"en": "It stands over the canal. " * 40}}), "audit")
    monkeypatch.delenv("AMEMO_MAINTAIN_LINKER", raising=False)
    runs.set_executor(kb, "linker", "codex:gpt-5.5")
    runs.set_flags(kb, enabled=True)
    runs.set_when(kb, "now")
    assert not page(own())["items"]                   # a cold read does not scan the records
    needs.warm_tidy(own())
    runs.set_executor(kb, "linker", None)
    assert not needs._tidy(own())                     # no agent for background passes
    runs.set_executor(kb, "linker", "codex:gpt-5.5")
    runs.set_flags(kb, enabled=False)
    assert not needs._tidy(own())
    runs.set_flags(kb, enabled=True, paused=True)
    assert not needs._tidy(own())
    runs.set_flags(kb, paused=False)
    runs.set_when(kb, "button")
    assert not needs._tidy(own())
    runs.set_when(kb, "now")
    [row] = page(own())["items"]
    assert row["kind"] == "tidy" and row["n"] == len(tidy.waiting(kb)) == 2
    runs.set_flags(kb, tidies=True)
    assert page(own())["items"] == []
    runs.set_flags(kb, tidies=False)
    write(kb, body("A short note"), agent=PERSON)
    assert needs._tidy(own())[0].n == 2
    needs.seen(own(), row["key"])
    assert kb.execute("SELECT seen_at FROM need_mark WHERE person = %s AND key = 'tidy:old'",
                      (own().person,)).fetchone()[0] is not None
    needs.warm_tidy(own())
    assert page(own())["items"] == [] and len(tidy.waiting(kb)) == 2


def test_tidy_counts_only_in_the_background_and_reuses_zero_until_the_stamp_changes(own, monkeypatch):
    from amemo.maintenance import tidy
    kb = own().conn
    runs.set_executor(kb, "linker", "codex:gpt-5.5")
    runs.set_flags(kb, enabled=True)
    runs.set_when(kb, "now")
    calls = []

    def count(conn):
        calls.append(conn)
        return len(calls) - 1

    monkeypatch.setattr(tidy, "count", count)
    assert not needs._tidy(own()) and not calls
    needs.warm_tidy(own())
    needs.warm_tidy(own())
    assert not needs._tidy(own()) and len(calls) == 1
    record = write(kb, body("Кабина"), agent=PERSON)
    needs.warm_tidy(own())
    assert needs._tidy(own())[0].n == 1
    records.set_status(kb, "atom", record, "deprecated", agent=PERSON)
    assert needs._tidy(own())[0].n == 1 and len(calls) == 2
    needs.warm_tidy(own())
    assert needs._tidy(own())[0].n == 2
    rights.choose(kb, PERSON, "catalyst", seen=rights.version(kb, PERSON), sort="own", mode="read")
    assert not needs._tidy(own()) and len(calls) == 3
    needs.warm_tidy(own())
    needs.warm_tidy(own())
    assert needs._tidy(own())[0].n == 3 and len(calls) == 4
    runs.set_flags(kb, paused=True)
    needs.seen(own(), "tidy:old")                     # still offered in another window
    runs.set_flags(kb, paused=False)
    needs.warm_tidy(own())
    assert not needs._tidy(own()) and len(calls) == 4


def standing(kb, ids) -> list[tuple]:
    return [kb.execute("SELECT a.status, c.content_hash FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                       "WHERE a.id = %s", (i,)).fetchone() for i in ids]


@pytest.mark.parametrize("kind, choice, statuses, taken", [
    ("folder", "right", [], False),
    ("refuted", "left", ["verified"], False),
    ("refuted", "right", ["rejected"], False),
    ("corrected", "left", ["verified"], False),
    ("corrected", "right", ["verified"], True),
    ("two_values", "right", ["deprecated", "verified"], False),
    ("two_values", "both", ["verified", "verified"], False),
    ("edit", "left", ["verified"], False),
    ("edit", "right", ["verified"], True),
    ("deviation", "right", ["superseded", "verified"], False),
    ("versions", "left", ["verified"], False),
    ("versions", "right", ["verified"], True),
    ("import", "right", ["verified"], True),
    ("rule", "right", ["verified"], False)])
def test_an_answer_does_what_it_says_and_comes_back_whole(own, store, docs, kind, choice, statuses, taken):
    kb = own().conn
    ids = {**ASKED, "corrected": corrected}[kind](kb, store, docs)
    before, [row] = standing(kb, ids), page(own())["items"]
    undo = uuid.UUID(needs.answer(own(), row["key"], choice)["undo"])
    after = standing(kb, ids)
    assert page(own())["items"] == [] and [s for s, _ in after] == statuses
    assert ([h for _, h in after] != [h for _, h in before]) is taken
    with pytest.raises(needs.NeedError) as late:             # the same press from another window
        needs.answer(own(), row["key"], choice)
    assert (late.value.code, late.value.extra["answer"]) == ("already", choice)
    assert needs.undo(own(), undo) == {"undone": 1, "skipped": []}
    [again] = page(own())["items"]
    assert standing(kb, ids) == before
    same = ("kind", "refs", "who", "crystal")
    assert [again[f] for f in same] == [row[f] for f in same]
    with pytest.raises(needs.NeedError) as twice:
        needs.undo(own(), undo)
    assert twice.value.code == "already_undone"
    if again["key"] != row["key"]:                           # a window that still shows the first one asks again
        with pytest.raises(needs.NeedError) as old:
            needs.answer(own(), row["key"], choice)
        assert old.value.code == "changed"
    assert needs.answer(own(), again["key"], choice)["undo"]                  # and it can be answered anew
    assert [s for s, _ in standing(kb, ids)] == statuses


def test_the_value_of_the_document_is_written_into_a_text_of_the_person(own):
    """A new version by the one who answers, in the words too; the former text and its writer come back whole."""
    kb = own().conn
    [record] = corrected(kb)
    [row] = page(own())["items"]
    values = row["values"]
    assert (values["value"]["amount"], values["says"]["amount"], values["claim"]) == (12, 14, None)
    undo = uuid.UUID(needs.answer(own(), row["key"], "right")["undo"])
    revision, n, payload, _ = head(kb, record)
    assert (n, payload["body"]["ru"], payload["label"]["ru"]) == (2, "От плиты до башмака 14 м.", "Высота опоры")
    assert payload["content"]["values"] == [value("length", 14, "m")]
    assert credits.revisions(kb, [revision])[str(revision)]["writer"] == PERSON
    assert needs.undo(own(), undo) == {"undone": 1, "skipped": []}
    assert head(kb, record)[2]["body"]["ru"] == "От плиты до башмака 12 м."


def test_a_value_is_not_offered_where_it_would_not_be_written_or_would_hide_an_edit(own):
    kb = own().conn
    [record] = corrected(kb)
    [row] = page(own())["items"]
    main = uuid.UUID(row["crystal"]["id"])
    with rights.using(kb, rights.Rights(("codex",), frozenset({main}), frozenset())):       # it only reads here
        [narrow] = needs._rows(own(), "refuted")
        with pytest.raises(needs.NeedError) as e:
            needs.answer(own(), row["key"], "right")
    assert (narrow.values["says"], narrow.values["claim"]) == (None, "От плиты до башмака 12 м.")
    assert (e.value.code, head(kb, record)[1]) == ("changed", 1)
    question(kb, record, "edit", text={"label": {"ru": "Высота опоры 4"}})
    [again] = [r for r in page(own())["items"] if r["kind"] == "refuted"]
    assert (again["values"]["says"], again["key"]) == (None, narrow.key)
    with pytest.raises(needs.NeedError) as e:                # a window that still shows two values
        needs.answer(own(), row["key"], "right")
    assert (e.value.code, head(kb, record)[3]) == ("changed", "verified")


def test_a_record_put_into_the_queue_by_hand_is_a_question_and_a_sample_is_not(own):
    kb = own().conn
    record, sampled = (write(kb, body(t), agent=BOT, status="auto_verified") for t in ("Высота опоры", "Шаг опор"))
    review.enqueue(kb, f"atm:{record}", "audit", agent=PERSON)
    question(kb, sampled, "audit")                           # of the check, for nobody
    for _ in range(2):                                       # and it comes back the same
        [row] = page(own())["items"]
        assert (row["kind"], row["who"], row["values"]) == ("rule", None, {"kind": None})
        assert [r["ref"] for r in row["refs"]] == [f"atm:{record}"] and api.base(kb)["review_open"] == 1
        undo = uuid.UUID(needs.answer(own(), row["key"], "right")["undo"])
        assert page(own())["items"] == [] and head(kb, record)[3] == "verified"
        assert needs.undo(own(), undo) == {"undone": 1, "skipped": []} and head(kb, record)[3] == "auto_verified"


def test_what_the_program_puts_into_the_queue_for_the_person_asks_nothing(own, store, docs):
    """An own version and a personal copy of a cloud record nobody checked, and a record brought back whose status
    the log does not know: the person pressed another thing and asked nothing."""
    kb = own().conn
    lab = cloud_crystal(kb)
    one, two = (f"atm:{write(kb, body(t), crystal=lab, agent=BOT, status='auto_verified')}"
                for t in ("Высота опоры", "Шаг опор"))
    made = [actions.own(kb, one, {}, agent=PERSON)["ref"]]
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync, sync_state, synced_at) VALUES "
               "(%s, 'lab', 'https://team.example', 't', %s, 'member', true, 'in_sync', now())", (uuid7(), lab))
    made += [api.personal_copy(kb, store, docs, two, agent=PERSON)["ref"],
             f"atm:{write(kb, body('Старая запись'), status='deprecated')}"]
    assert away.bring_back(kb, made[2:], agent=PERSON)["done"] == made[2:]
    waits = dict(kb.execute("SELECT 'atm:' || record_id, id FROM review_item WHERE reason = 'audit' "
                            "AND state = 'queued'").fetchall())
    assert set(waits) == set(made) and {head(kb, r[4:])[3] for r in made} == {"needs_review"}
    assert page(own())["items"] == [] and api.base(kb)["review_open"] == 0
    # now the person asks about each of them, and that is a question
    asked = [review.enqueue(kb, r, "audit", agent=PERSON) for r in made]
    assert not {*asked} & {*waits.values()}
    assert [review.enqueue(kb, r, "audit", agent=PERSON) for r in made] == asked
    seen = page(own())["items"]
    assert {(row["kind"], row["refs"][0]["ref"]) for row in seen} == {("rule", r) for r in made}
    assert len(seen) == api.base(kb)["review_open"] == 3


def test_a_departure_from_a_decision_out_of_use_asks_nothing(own):
    kb = own().conn
    decision, _ = departure(kb)
    assert page(own())["count"] == api.base(kb)["review_open"] == 1
    records.set_status(kb, "atom", decision, "deprecated", agent=PERSON)
    assert page(own())["count"] == api.base(kb)["review_open"] == 0


def test_a_question_that_is_another_one_by_now_is_not_answered(own):
    kb = own().conn
    first, second = two_values(kb)
    [row] = page(own())["items"]
    my_edit(kb, first, {"content": {"values": [value("pressure", 14, "kPa")]}})
    with pytest.raises(needs.NeedError) as e:
        needs.answer(own(), row["key"], "right")
    assert (e.value.status, e.value.code) == (409, "changed")
    needs.answer(own(), page(own())["items"][0]["key"], f"atm:{first}")
    assert [s for s, _ in standing(kb, [first, second])] == ["verified", "deprecated"]
    with pytest.raises(needs.NeedError) as e:
        needs.answer(own(), row["key"], "right")
    assert e.value.code == "already" and e.value.extra["who"]["uid"] == str(own().person)
    assert e.value.extra["answer"] == f"atm:{first}"


def test_the_value_the_person_chose_is_not_disputed_any_more(own, store, docs):
    """Catalyst marked the record, and the question is of the other one: the choice of the person is an answer too."""
    kb = own().conn
    made = written(kb, store, docs, distinct(0, content={"values": [value("pressure", 0.3, "kPa")]}))
    marked = made.records[0]["record_id"]
    review.resolve(kb, queued(made, "semantic"), "refuted", agent=KEEPER, confidence=0.9,
                   place={"source": 0, "quote": "w0 = 0,30 кПа"})
    other = write(kb, body("Давление по расчёту", value("pressure", 15, "kPa")), agent=BOT, status="needs_review")
    question(kb, other, "high_risk", details={"risk": ["conflict"], "candidates": [
        {"code": "conflict", "ref": f"atm:{marked}", "suggest": "contradicts"}]})

    def disputed() -> bool:
        return "refuted" in api.record(kb, f"atm:{marked}")["sources"][0]
    assert disputed()
    [row] = page(own())["items"]
    undo = uuid.UUID(needs.answer(own(), row["key"], f"atm:{marked}")["undo"])
    assert [s for s, _ in standing(kb, [marked, other])] == ["verified", "deprecated"] and not disputed()
    assert needs.undo(own(), undo) == {"undone": 1, "skipped": []} and disputed()


def test_a_question_settled_in_another_place_says_how(own, store, docs):
    """On the page of the record, in the queue, in the settings: the row here says the same word."""
    kb = own().conn
    for make in (refuted, changed, departure, always, folder, file):
        make(kb, store, docs)
    rows = {row["kind"]: row["key"] for row in page(own())["items"]}

    def told(kind: str):
        with pytest.raises(needs.NeedError) as e:
            needs.answer(own(), rows[kind], "left")
        assert e.value.code == "already"
        return e.value.extra["answer"]
    for kind, verdict in (("refuted", "refuted"), ("edit", "confirmed"), ("deviation", "refuted")):
        review.resolve(kb, uuid.UUID(rows[kind].split(":")[1].split(".")[0]), verdict, agent=PERSON)
    ruled = kb.execute("SELECT record_id FROM review_item WHERE id = %s", (rows["rule"].split(":")[1],)).fetchone()[0]
    assert away.put_away(kb, [f"atm:{ruled}"], agent=PERSON)["skipped"] == []
    kb.execute("UPDATE project_trust SET state = 'trusted', decided_at = now(), decided_by = %s", (PERSON,))
    kb.execute("UPDATE file_request SET state = 'declined', decided_at = now()")
    assert [told(kind) for kind in ("refuted", "edit", "deviation", "rule", "folder", "file")] == [
        "right", "right", "left", "left", "right", "left"]


def test_what_was_changed_since_the_answer_stays(own):
    kb = own().conn
    [record] = changed(kb)
    [row] = page(own())["items"]
    undo = uuid.UUID(needs.answer(own(), row["key"], "right")["undo"])
    my_edit(kb, record, {"body": {"ru": "Длину померили ещё раз."}})
    kept = standing(kb, [record])
    for _ in range(2):                                       # and it can be asked for again: the words are the same
        with pytest.raises(needs.NeedError) as e:
            needs.undo(own(), undo)
        assert (e.value.status, e.value.code, e.value.extra["skipped"]) == (409, "changed_since", [
            {"key": row["key"], "ref": f"atm:{record}", "code": "changed_since"}])
    assert standing(kb, [record]) == kept and page(own())["items"] == []


def lengths(view: dict) -> list:
    """What the edits of the length on the page propose, a group opened."""
    return sorted(one["values"]["value"]["after"]["amount"] for row in view["items"] for one in row["items"] or [row])


def longer(kb, record) -> None:
    """A second edit of a record made by changed(), while the first one waits."""
    question(kb, record, "edit", text={"content": {"values": [value("length", 190, "m")]}})


def test_a_group_with_two_edits_of_one_record_goes_back_whole(own):
    kb = own().conn
    ids = [changed(kb)[0] for _ in range(3)]
    longer(kb, ids[0])
    before, [whole] = standing(kb, ids), page(own())["items"]
    undo = uuid.UUID(needs.answer(own(), whole["key"], "right")["undo"])
    assert whole["n"] == 4 and head(kb, ids[0])[2]["content"]["values"][0]["amount"] == 190
    assert needs.undo(own(), undo) == {"undone": 4, "skipped": []}
    assert standing(kb, ids) == before and lengths(page(own())) == [188, 188, 188, 190]


def test_one_row_of_a_group_goes_back_and_the_others_stay_answered(own):
    kb = own().conn
    ids = [changed(kb)[0] for _ in range(5)]
    before, [whole] = standing(kb, ids), page(own())["items"]
    rows = {r["refs"][0]["ref"][4:]: r["key"] for r in whole["items"]}
    undo = uuid.UUID(needs.answer(own(), whole["key"], "right")["undo"])
    one, moved = (rows[str(i)] for i in ids[:2])

    def refused(key=None) -> str:
        with pytest.raises(needs.NeedError) as e:
            needs.undo(own(), undo, key)
        return e.value.code
    assert needs.undo(own(), undo, one) == {"undone": 1, "skipped": []}
    after = standing(kb, ids)
    assert after[0] == before[0] and all(a != b for a, b in zip(after[1:], before[1:]))
    assert len(page(own())["items"]) == 1 and refused(one) == "already_undone" and refused("edit:x") == "not_found"
    my_edit(kb, ids[1], {"body": {"ru": "Померили ещё раз."}})
    kept = standing(kb, ids[1:2])
    assert refused(moved) == "changed_since"
    # the common one gives back only what is still answered
    assert needs.undo(own(), undo) == {"undone": 3, "skipped": [
        {"key": moved, "ref": f"atm:{ids[1]}", "code": "changed_since"}]}
    assert standing(kb, ids) == before[:1] + kept + before[2:] and page(own())["items"][0]["n"] == 4
    assert refused() == "changed_since"


def test_feed_offers_only_batches_the_member_can_revert(own):
    kb = own().conn
    record = write(kb, body("Кабина"), agent=PERSON)
    ref = f"atm:{record}"
    crystal = cloud(kb, ref)
    author, = kb.execute("SELECT c.person FROM atom_revision v JOIN changeset c ON c.id = v.changeset_id "
                         "WHERE v.atom_id = %s", (record,)).fetchone()
    assert author

    def offered(role, member):
        kb.execute("UPDATE remote SET role = %s, member = %s WHERE crystal = %s", (role, member, crystal))
        events = api.changes(kb)["events"]
        return next(e["whole_batch"] for e in events if e["type"] == "revision" and e["ref"] == ref)

    assert not offered("reader", author)
    assert not offered("member", uuid7())
    assert offered("member", author)
    assert offered("admin", uuid7())


def test_a_batch_split_between_own_and_connected_crystals_has_no_whole_revert(own):
    kb = own().conn
    made = records.commit(kb, [records.Item("atom", body(name)) for name in ("Cabin", "Deck")], agent=PERSON)
    crystal = cloud(kb, f"atm:{made.revisions[0].record_id}")
    kb.execute("UPDATE remote SET role = 'admin' WHERE crystal = %s", (crystal,))
    rows = [e for e in api.changes(kb)["events"] if e["type"] == "revision"
            and e.get("changeset") == str(made.changeset_id)]
    assert [row["whole_batch"] for row in rows] == [False, False]


def test_a_record_that_went_into_a_cloud_crystal_since_the_answer_stays(own):
    kb = own().conn
    ids = [changed(kb)[0] for _ in range(4)]
    before, [whole] = standing(kb, ids), page(own())["items"]
    undo = uuid.UUID(needs.answer(own(), whole["key"], "right")["undo"])
    cloud(kb, f"atm:{ids[0]}")
    kept = standing(kb, ids[:1])
    out = needs.undo(own(), undo)
    assert (out["undone"], [(s["ref"], s["code"]) for s in out["skipped"]]) == (3, [(f"atm:{ids[0]}", "changed_since")])
    assert standing(kb, ids) == kept + before[1:]


@pytest.mark.parametrize("taken", [188, 190])
def test_the_other_edit_of_the_record_still_waits_after_the_way_back(own, taken):
    kb = own().conn
    [record] = changed(kb)
    longer(kb, record)
    before = standing(kb, [record])
    [row] = [r for r in page(own())["items"] if r["values"]["value"]["after"]["amount"] == taken]
    undo = uuid.UUID(needs.answer(own(), row["key"], "right")["undo"])
    assert lengths(page(own())) == ([190] if taken == 188 else [])
    assert needs.undo(own(), undo) == {"undone": 1, "skipped": []}
    assert standing(kb, [record]) == before and lengths(page(own())) == [188, 190]


def test_two_answers_about_one_record_are_taken_back_one_after_the_other(own):
    kb = own().conn
    [record] = changed(kb)
    longer(kb, record)
    before, undo = standing(kb, [record]), []
    for _ in range(2):                                       # the older edit, then the newer one
        row = min(page(own())["items"], key=lambda r: r["values"]["value"]["after"]["amount"])
        undo.append(uuid.UUID(needs.answer(own(), row["key"], "right")["undo"]))
    assert page(own())["items"] == []
    for one in reversed(undo):
        assert needs.undo(own(), one) == {"undone": 1, "skipped": []}
    assert standing(kb, [record]) == before and lengths(page(own())) == [188, 190]


def imported(kb, *lengths) -> list:
    """A file that says another length about so many records."""
    ids = [write(kb, body(f"Пролёт {n}", value("length", 186, "m")), status="verified") for n in range(len(lengths))]
    texts = [{**head(kb, i)[2], "content": {"values": [value("length", n, "m")]}} for i, n in zip(ids, lengths)]
    made = records.commit(kb, [records.Item("atom", text, i, review_state="pending") for i, text in zip(ids, texts)],
                          agent=BOT)
    for r in made.revisions:
        review.insert_item(kb, "atom", r.record_id, r.revision_id, "imported", changeset_id=made.changeset_id,
                           details={}, agent=BOT, at=datetime.now(timezone.utc))
    return ids


def test_the_records_of_an_import_are_answered_and_go_back_one_by_one(own):
    kb = own().conn
    ids = imported(kb, 188, 190, 192)
    before, [whole] = standing(kb, ids), page(own())["items"]
    rows = {r["refs"][0]["ref"][4:]: r for r in whole["items"]}
    assert (whole["n"], [str(i) in rows for i in ids], lengths({"items": [whole]})) == (3, [True] * 3, [188, 190, 192])
    first, moved, other = map(str, ids)
    one = uuid.UUID(needs.answer(own(), rows[first]["key"], "right")["undo"])
    [left] = page(own())["items"]                            # the answer to one leaves the others open
    assert (left["kind"], left["n"], [r["key"] for r in left["items"]]) == (
        "import", 2, [r["key"] for r in whole["items"] if r is not rows[first]])
    undo = uuid.UUID(needs.answer(own(), left["key"], "right")["undo"])
    my_edit(kb, uuid.UUID(moved), {"body": {"ru": "Своими словами."}})
    kept = standing(kb, ids[1:2])
    assert needs.undo(own(), undo) == {"undone": 1, "skipped": [
        {"key": rows[moved]["key"], "ref": f"atm:{moved}", "code": "changed_since"}]}
    [again] = page(own())["items"]
    assert (again["n"], again["refs"][0]["ref"], again["items"][0]["values"]) == (
        1, f"atm:{other}", rows[other]["values"])
    assert standing(kb, ids[1:]) == kept + before[2:] and head(kb, ids[0])[2]["content"]["values"][0]["amount"] == 188
    assert needs.undo(own(), one) == {"undone": 1, "skipped": []} and standing(kb, ids[:1]) == before[:1]


def test_a_group_later_and_its_cancel(own):
    kb = own().conn
    for n in range(5):
        file(kb, name=f"{n}.pdf")
    [whole] = page(own())["items"]
    assert (whole["n"], whole["values"], len(whole["items"])) == (5, {}, 5)
    one = whole["items"][0]["key"]
    until = needs.later(own(), one)["until"]
    assert until > datetime.now(timezone.utc).isoformat() and needs.later(own(), one)["until"] == until
    with pytest.raises(needs.NeedError) as e:                # the list that was shown had five
        needs.answer(own(), whole["key"], "left")
    assert e.value.code == "changed"
    [four] = page(own())["items"]
    needs.later(own(), four["key"])
    assert page(own())["count"] == 0
    needs.not_later(own(), four["key"])                      # what this press put off, not the one before it
    [back] = page(own())["items"]
    assert back["key"] == four["key"] and one not in [i["key"] for i in back["items"]]
    undo = uuid.UUID(needs.answer(own(), back["key"], "left")["undo"])
    assert page(own())["items"] == []
    assert needs.undo(own(), undo) == {"undone": 4, "skipped": []}
    assert page(own())["items"][0]["n"] == 4


def test_the_third_later_of_the_key_is_the_last(own, monkeypatch):
    kb = own().conn
    refused(kb)
    kb.execute("DELETE FROM sync_outbox")
    monkeypatch.setattr(needs.keyfile, "view", lambda *_: {**IDENTITY, "computers": [], "asks": []})
    [row] = page(own())["items"]
    for last in (False, False, True):
        assert (needs.later(own(), row["key"])["until"] is None) is last and page(own())["items"] == []
        kb.execute("UPDATE need_mark SET later_until = now() - interval '1 second' WHERE isfinite(later_until)")
        assert (page(own())["items"] == []) is last


def test_an_id_that_is_not_mine_is_never_asked_about_again(own, monkeypatch):
    """Nothing leaves: the answer is a mark of this amemo."""
    asks_ = [{"kind": "made_on", "crystal": str(uuid7()), "id": id_, "name": "Рабочий"} for id_ in (ID, KEY)]
    monkeypatch.setattr(needs.keyfile, "view", lambda *_: {**IDENTITY, "computers": [], "asks": asks_})
    monkeypatch.setattr(sync, "forward", lambda *_, **__: pytest.fail("the crystal is told"))
    kb, [row, other] = own().conn, page(own())["items"]
    with pytest.raises(needs.NeedError) as e:                # «Подтвердить» takes the id: a call of the profile
        needs.answer(own(), row["key"], "right")
    assert (e.value.status, page(own())["count"]) == (400, 2)
    undo = uuid.UUID(needs.answer(own(), row["key"], "left")["undo"])
    kb.execute("UPDATE need_mark SET later_until = later_until - interval '99 years'")          # however long
    assert page(own())["items"] == [other]
    assert needs.undo(own(), undo) == {"undone": 1, "skipped": []} and page(own())["items"] == [row, other]
    undo = uuid.UUID(needs.answer(own(), row["key"], "left")["undo"])
    needs.not_later(own(), row["key"])                       # the other way back
    assert page(own())["items"] == [row, other]
    with pytest.raises(needs.NeedError) as e:
        needs.undo(own(), undo)
    assert e.value.code == "already_undone"


def test_an_import_is_one_question_with_the_name_of_its_file(own, pg2, store, store2, tmp_path):
    kb = own().conn
    record = write(kb, body("Высота опоры"), status="verified")

    def carry(source, folder_, target, into, agent, **kw):
        bundle.export(source, store=store, folder=tmp_path / folder_, agent=PERSON,
                      selection=bundle.Selection(refs=(f"atm:{record}",)))
        return bundle.import_(target, into, tmp_path / folder_, agent=agent, **kw)
    db.prepare(pg2)
    carry(kb, "there", pg2, store2, "person:bob")
    my_edit(pg2, record, {"body": {"ru": "Высота опоры — 14 м."}}, agent="person:bob")
    my_edit(kb, record, {"body": {"ru": "Высота опоры — 12 м."}})
    assert carry(pg2, "back", kb, store, PERSON, name="campus.amemo").counts["pending"] == 1
    [row] = page(own())["items"]
    assert (row["kind"], row["n"], row["values"], row["who"]) == ("import", 1, {"file": "campus.amemo"}, None)
    assert "body" in row["items"][0]["values"]["fields"]


def test_the_routes_of_the_page_are_for_a_person_only(start, kb):
    file(kb)
    calls = [("GET", "/needs", "/needs", None), ("GET", "/catalyst/done", "/catalyst/done", None),
             ("POST", "/needs/file:x", "/needs/{key}", {"answer": "left"}),
             ("POST", "/catalyst/done/undo", "/catalyst/done/undo", {"key": "typos:x"})]
    program = start()
    for method, path, _, sent in calls:
        assert program.request(method, f"{V1}{path}", json=sent).status_code == 403, path
    person = start(person=True)

    def ask(method, path, shape, sent=None, status=200):
        response = person.request(method, f"{V1}{path}", json=sent)
        assert response.status_code == status, response.text
        return contract.check(response, shape, method.lower())
    [row] = ask("GET", "/needs", "/needs")["items"]
    path = f"/needs/{row['key']}"
    assert ask("POST", f"{path}/later", "/needs/{key}/later")["until"]
    ask("DELETE", f"{path}/later", "/needs/{key}/later", status=204)
    ask("POST", f"{path}/seen", "/needs/{key}/seen", status=400)
    undo = ask("POST", path, "/needs/{key}", {"answer": "left"})["undo"]
    assert ask("POST", path, "/needs/{key}", {"answer": "left"}, 409)["code"] == "already"
    ask("POST", f"/needs/answers/{undo}/undo", "/needs/answers/{id}/undo", {"row": row["key"]}, 400)
    assert ask("POST", f"/needs/answers/{undo}/undo", "/needs/answers/{id}/undo", {"key": row["key"]})["undone"] == 1
    ask("POST", path, "/needs/{key}", {"answer": "maybe"}, 400)
    ask("POST", "/needs/nothing:x", "/needs/{key}", {"answer": "left"}, 404)
    assert ask("GET", "/catalyst/done", "/catalyst/done") == {"days": []}
    ask("POST", "/catalyst/done/seen", "/catalyst/done/seen", status=204)
    ask("GET", "/catalyst/done?day=today", "/catalyst/done", status=400)
    route = "/catalyst/done/undo"
    ask("POST", route, route, {"key": f"typos:{uuid7()}"}, 409)
    group = {"day": date.today().isoformat(), "group": "linked"}
    for guard in ({}, {"keys": []}, {"keys": [1]}, {"expected": True}):
        ask("POST", route, route, {**group, **guard}, 400)
    for guard in ({"keys": [f"linked:{uuid7()}"]}, {"expected": 1}):
        assert ask("POST", route, route, {**group, **guard}, 409)["code"] == "group_changed"


# --- a team server ---

def there(client, world, role: str, **headers) -> list[dict]:
    response = client.get(f"{V1}/needs", headers=auth(world, role, **headers))
    assert response.status_code == 200, response.text
    return contract.check(response, "/needs")["items"]


def press(client, world, role: str, path: str, sent=None, status=200) -> dict:
    response = client.post(f"{V1}/needs/{path}", json=sent, headers=auth(world, role))
    assert response.status_code == status, response.text
    return response.json() if response.content else {}


def correction(record, payload: dict) -> dict:
    return {"proposals": [{"target": "atom", "record_id": record, "base_revision": 1, "payload": payload}]}


def text_of(kb, record) -> str:
    return head(kb, record)[2]["label"]["ru"]


def test_the_server_offers_a_whole_batch_to_its_member_and_the_admin_only(server_, world, kb):
    from amemo import team
    world["other"] = team.join(kb, team.invite(kb, role="member")["code"], name="Nina")
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(), fact("@b", label="Шаг анкеров 300 мм")),
                       headers=auth(world, "member", **{"X-Amemo-Agent": "model:helper"})).json()
    for role in ("member", "other", "reader", "admin"):
        events = client.get(f"{V1}/changes", headers=auth(world, role)).json()["events"]
        offered = [e["whole_batch"] for e in events if e["type"] == "revision"
                   and e.get("changeset") == made["changeset_id"]]
        assert offered == [role in ("member", "admin")] * 2, role


def test_a_member_sees_only_what_is_addressed_to_them(server_, world, kb):
    client = server_()
    assert client.get(f"{V1}/needs", headers=auth(world, "member", **{"X-Amemo-Agent": "model:helper"})
                      ).status_code == 403
    made = client.post(f"{V1}/submit", json=batch(body("Высота опоры")), headers=auth(world, "member")).json()
    record = made["records"][0]["record_id"]
    client.post(f"{V1}/submit", json=correction(record, body("Высота мачты", basis="assumed")),
                headers=auth(world, "member", **{"X-Amemo-Agent": "model:helper"})).raise_for_status()
    [row] = there(client, world, "member")                   # a program of the member changes the text of the member
    assert (row["kind"], row["who"]["agent"]) == ("edit", at_server("model:helper", world, "member"))
    assert there(client, world, "admin") == there(client, world, "reader") == []
    press(client, world, "admin", row["key"], {"answer": "right"}, 409)
    kb.execute("UPDATE member SET removed_at = now() WHERE person = %s", (world["member"]["uid"],))
    assert [r["key"] for r in there(client, world, "admin")] == [row["key"]]  # the author does not write here any more


def test_two_versions_are_answered_by_either_of_their_authors(server_, world, kb):
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст")), headers=auth(world, "admin")).json()
    record = made["records"][0]["record_id"]
    edit(client, world, "member", record, 1, "Правка участника")
    # a program writes for its person
    client.post(f"{V1}/submit", json=correction(record, fact(label="Правка администратора")),
                headers=auth(world, "admin", **{"X-Amemo-Agent": "model:helper"})).raise_for_status()
    [his], [hers] = there(client, world, "member"), there(client, world, "admin")
    assert (his["who"]["name"], hers["who"]["name"]) == ("Anna", "Boris") and his["key"] == hers["key"]
    assert (his["values"]["mine"], his["values"]["theirs"]) == (hers["values"]["theirs"], hers["values"]["mine"])
    assert his["values"]["version"] != hers["values"]["version"]

    undo = press(client, world, "member", his["key"], {"answer": "left"})["undo"]      # his text stays
    [told] = there(client, world, "admin")
    assert (told["kind"], told["who"]["name"], text_of(kb, record)) == ("declined", "Boris", "Правка участника")
    press(client, world, "member", f"answers/{undo}/undo")
    [again] = there(client, world, "admin")                  # nothing was declined, and her text is still hers
    assert again["kind"] == "versions" and again["key"] != hers["key"]
    press(client, world, "admin", f"answers/{undo}/undo", status=404)                   # an answer of another person
    press(client, world, "admin", again["key"], {"answer": "left"})                     # her text, the proposed one
    assert text_of(kb, record) == "Правка администратора"
    late = press(client, world, "member", again["key"], {"answer": "right"}, 409)
    # she kept hers, that is, his was replaced
    assert (late["code"], late["who"]["name"], late["answer"]) == ("already", "Anna", "right")


def test_the_requests_of_people_are_for_the_administrator(server_, world, kb):
    client = server_()
    link = about.link_create(kb, "для лаборатории", actor=world["admin"]["uid"])["code"]
    for n in range(4):
        asks.ask(kb, {"link": link, "code_hash": asks.new_code()[1], "name": f"Вера {n}"}, address=None)
    old, new = (base64.urlsafe_b64encode(bytes([n]) * 32).decode().rstrip("=") for n in (3, 4))
    for id_, state in ((old, "bound"), (new, "waiting")):
        kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, amemo_main_crystal(), %s, %s, "
                   "'device')", (world["member"]["uid"], id_, state))
    assert there(client, world, "member") == []
    whole, changed_id = there(client, world, "admin")
    assert (whole["kind"], whole["n"], changed_id["kind"], changed_id["who"]["name"]) == ("ask", 4, "new_id", "Boris")
    undo = press(client, world, "admin", whole["key"], {"answer": "left"})["undo"]
    assert press(client, world, "admin", f"answers/{undo}/undo") == {"undone": 4, "skipped": []}
    press(client, world, "admin", whole["items"][0]["key"], {"answer": "editor"})
    assert kb.execute("SELECT role FROM invitation WHERE ask IS NOT NULL").fetchall() == [("member",)]
    assert press(client, world, "admin", changed_id["key"], {"answer": "right"}) == {"undo": None}     # no way back
    assert kb.execute("SELECT state FROM person_key WHERE id = %s", (new,)).fetchone() == ("bound",)
    assert [r["kind"] for r in there(client, world, "admin")] == ["ask"] * 3


def test_an_answer_to_my_question_is_there_until_it_is_opened(server_, world, kb):
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(body("Кто считает опору 4?", kind="question")),
                       headers=auth(world, "member")).json()
    asked = f"atm:{made['records'][0]['record_id']}"
    said = batch(body("Опору 4 считаю я", kind="decision", ref="@d"), links=[
        {"rel": "answers", "src": "@d", "dst": asked}])
    client.post(f"{V1}/submit", json=said, headers=auth(world, "admin")).raise_for_status()
    [row] = there(client, world, "member")
    assert (row["kind"], row["refs"][0]["ref"], row["who"]["name"]) == ("answered", asked, "Anna")
    assert there(client, world, "admin") == []
    press(client, world, "member", row["key"], {"answer": "right"}, 400)
    press(client, world, "member", f"{row['key']}/seen", status=204)
    assert there(client, world, "member") == []


# --- the own amemo and its server ---

def test_the_question_of_a_server_is_answered_from_the_own_amemo(two, tmp_path):
    a, b, http = two["a"], two["b"], two["http"]

    def of(member):
        return needs.Call(member.conn, uuid.UUID(str(member.uid)), member.agent, state=tmp_path, store=member.store,
                          owner="ann")

    def submit(sent, **headers):
        response = http.post(f"{V1}/submit", json=sent, headers={"Authorization": f"Bearer {a.transport.token}",
                                                                 **headers})
        assert response.status_code == 200, response.text
        return response.json()["records"][0]["record_id"]
    record = submit(batch(body("Высота опоры")))
    submit(correction(record, body("Высота мачты", basis="assumed")), **{"X-Amemo-Agent": "model:helper"})

    def older(_method, path, answer):                        # 0.1.0a19: no such address
        return sync.Answer(404, b"{}") if path == "/api/v1/needs" else answer
    a.transport.rewrite = older
    a.exchange()
    assert page(of(a))["items"] == []
    a.transport.rewrite = None
    a.exchange(), b.exchange()
    [row] = page(of(a))["items"]
    assert row["key"].startswith("cloud.") and (row["kind"], row["crystal"]["id"]) == ("edit", str(a.crystal))
    assert row["who"]["agent"] == "model:helper"             # at home the program has its own name again
    assert page(of(b))["items"] == []                        # it is addressed to a
    a.transport.rewrite = older                              # a failure keeps what the last exchange brought
    assert sync.refresh_needs(a.conn, sync.get(a.conn, "team")) is False and page(of(a))["items"] == [row]
    a.transport.rewrite = None

    a.transport.cut = True
    with pytest.raises(sync.SyncError) as e:
        needs.answer(of(a), row["key"], "right")
    offline = page(of(a))
    assert e.value.code == "needs_connection" and offline["items"] == [row] and offline["crystals"][0]["offline"]
    a.transport.cut = False
    undo = uuid.UUID(needs.answer(of(a), row["key"], "right")["undo"])
    assert text_of(two["server"], record) == "Высота мачты" and page(of(a))["items"] == []
    assert text_of(a.conn, record) == "Высота мачты"         # the copy here has it at once
    assert needs.undo(of(a), undo) == {"undone": 1, "skipped": []}
    [back] = page(of(a))["items"]
    assert (back["kind"], text_of(two["server"], record)) == ("edit", "Высота опоры")
    needs.later(of(a), back["key"])                          # «Позже» is of this computer
    a.exchange()
    assert page(of(a))["items"] == []
    sync.set_state(a.conn, sync.get(a.conn, "team").id, "revoked")
    assert a.conn.execute("SELECT needs FROM remote").fetchone() == (None,)


# --- what Catalyst did ---

def compared(kb, store, docs, n: int, outcome: str, confidence: float):
    made = written(kb, store, docs, distinct(n))
    review.resolve(kb, queued(made, "semantic"), outcome, agent=KEEPER, confidence=confidence,
                   place={"source": 0, "quote": "w0 = 0,30 кПа"} if outcome == "confirmed" else None)
    return made.records[0]["record_id"]


def open_reasons(kb, record) -> list[str]:
    return [r[0] for r in kb.execute("SELECT reason FROM review_item WHERE record_id = %s AND state = ANY(%s)",
                                     (record, list(review.OPEN))).fetchall()]


def test_what_catalyst_did_is_told_and_each_thing_is_taken_back(own, store, docs):
    kb, person = own().conn, own().person
    sure = compared(kb, store, docs, 1, "confirmed", 0.95)
    unsure = compared(kb, store, docs, 2, "uncertain", 0.3)
    src, dst = write(kb, body("Опора 4")), write(kb, body("Канатная дорога"))
    records.commit(kb, [], [{"rel": "refines", "src": f"atm:{src}", "dst": f"atm:{dst}"}], agent=BOT)
    published(kb, f"atm:{src}", f"atm:{dst}", "refines")
    stays, gone = checked_pair(kb)
    merges.merge(kb, stays, gone, agent=merges.CATALYST, auto=True, rule="same_name")
    note = write(kb, body("Заметка", body={"ru": "Я бы бы хотел записать."}))
    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    writer, reader = linker(kb), reviewer(kb)
    accept(kb, needs_clarify(kb, writer, note), reader)
    seal(kb, writer, reader)
    assert head(kb, note)[2]["body"] == {"ru": "Я бы хотел записать."}

    out = done.view(kb)
    contract.component("CatalystDone", out)
    [today] = out["days"]
    rows = {g["group"]: g["rows"][0] for g in today["groups"]}
    # a text laid out in parts, the sixth group, has its own tests: tests/test_maintenance_tidy.py
    assert (*rows, "tidied") == done.GROUPS and all(g["n"] == 1 for g in today["groups"])
    assert rows["compared"]["quote"] == "w0 = 0,30 кПа" and rows["no_proof"]["quote"] is None
    assert [r["ref"] for r in rows["linked"]["refs"]] == [f"atm:{src}", f"atm:{dst}"]
    assert rows["linked"]["rel"]["code"] == "refines" and rows["merged"]["refs"][1]["ref"] == f"atm:{gone}"
    assert (rows["typos"]["before"], rows["typos"]["after"]) == ("бы бы", "бы")
    [one] = done.view(kb, today["day"], "merged")["days"][0]["groups"]
    assert (one["group"], one["n"], one["rows"]) == ("merged", 1, [rows["merged"]])
    # what he only compared changed nothing: it is not in the number of the line, and he still tells of it in the talk
    assert done.summary(kb, person) == {"fresh": 3, "any": True} and sum(done.counts(kb, person).values()) == 5
    done.seen(kb, person)
    assert done.summary(kb, person) == {"fresh": 0, "any": True}

    records.set_status(kb, "atom", unsure, "verified", agent=PERSON)          # the person has decided since
    skipped = done.undo(kb, agent=PERSON, key=rows["no_proof"]["key"])
    assert skipped == {"undone": 0, "skipped": [{"key": rows["no_proof"]["key"], "ref": f"atm:{unsure}",
                                                 "code": "changed_since"}]}
    for group in ("compared", "linked", "merged", "typos"):
        assert done.undo(kb, agent=PERSON, day=today["day"], group=group) == {"undone": 1, "skipped": []}, group
        with pytest.raises(needs.NeedError) as e:
            done.undo(kb, agent=PERSON, key=rows[group]["key"])
        assert e.value.code == "already_undone"
    assert (head(kb, sure)[3], open_reasons(kb, sure)) == ("draft", ["semantic"])
    assert kb.execute("SELECT retired_at IS NOT NULL FROM link WHERE rel = 'refines'").fetchall() == [(True,)]
    assert head(kb, gone)[3] == "auto_verified"
    assert head(kb, note)[2]["body"] == {"ru": "Я бы бы хотел записать."}
    my_edit(kb, note, {"body": {"ru": "Записал сам."}})       # what was taken back does not come back with an edit
    assert [g["group"] for g in done.view(kb)["days"][0]["groups"]] == ["no_proof"]
    assert done.summary(kb, person) == {"fresh": 0, "any": False}


def test_two_repeats_of_one_record_stand_apart_again(own):
    kb = own().conn
    stays, second = checked_pair(kb)
    third = put(kb, {**OWNER, "key": "palchikovsky_v", "summary_plain": {"ru": "Вёл авторский надзор."}},
                status="auto_verified")
    ids = [stays, second, third]
    before = standing(kb, ids)
    for gone in ids[1:]:
        merges.merge(kb, stays, gone, agent=merges.CATALYST, auto=True, rule="same_name")
    together, told = standing(kb, ids), done.view(kb)
    [group] = told["days"][0]["groups"]
    assert (group["group"], group["n"]) == ("merged", 2)
    out = done.take_back(own(), day=date.today().isoformat(), group="merged")
    assert (out["undone"], out["skipped"]) == (2, [])
    assert standing(kb, ids) == before and done.view(kb) == {"days": []}
    # and both are one record again, in the order they became it
    assert needs.undo(own(), uuid.UUID(out["undo"])) == {"undone": 2, "skipped": []}
    assert standing(kb, ids) == together and done.view(kb) == told


def his_work(kb) -> dict[str, list]:
    """A link, a merge and a corrected word of Catalyst: the records of each."""
    src, dst = write(kb, body("Опора 4")), write(kb, body("Канатная дорога"))
    records.commit(kb, [], [{"rel": "refines", "src": f"atm:{src}", "dst": f"atm:{dst}"}], agent=link_review.PUBLISHER)
    published(kb, f"atm:{src}", f"atm:{dst}", "refines")
    stays, gone = checked_pair(kb)
    merges.merge(kb, stays, gone, agent=merges.CATALYST, auto=True, rule="same_name")
    note = write(kb, body("Заметка", body={"ru": "Я бы бы хотел записать."}))
    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    writer, reader = linker(kb), reviewer(kb)
    accept(kb, needs_clarify(kb, writer, note), reader)
    seal(kb, writer, reader)
    return {"linked": [src, dst], "merged": [gone, stays], "typos": [note]}


def test_what_is_taken_back_from_catalyst_can_be_put_back_again(own):
    """«Убрана · Отменить», «Возвращено · Отменить», as often as the person likes: the thing keeps its place and key."""
    kb = own().conn
    ids = [record for some in his_work(kb).values() for record in some]
    before, told = standing(kb, ids), done.view(kb)
    keys = {g["group"]: g["rows"][0]["key"] for g in told["days"][0]["groups"]}
    assert set(keys) == {"linked", "merged", "typos"}
    for by in ({}, {"day": told["days"][0]["day"]}):         # by the thing, then by the group of the day
        undo = {}
        for group, key in keys.items():
            out = done.take_back(own(), **({**by, "group": group} if by else {"key": key}))
            contract.component("NeedUndone", out)
            assert (out["undone"], out["skipped"]) == (1, []), group
            undo[group] = uuid.UUID(out["undo"])
        assert done.view(kb) == {"days": []} and api.links(kb, f"atm:{ids[0]}") == []
        for group, id_ in undo.items():
            assert needs.undo(own(), id_, keys[group]) == {"undone": 1, "skipped": []}, group
            with pytest.raises(needs.NeedError) as twice:
                needs.undo(own(), id_)
            assert twice.value.code == "already_undone"
        assert standing(kb, ids) == before and done.view(kb) == told
        assert [link["rel"] for link in api.links(kb, f"atm:{ids[0]}")] == ["refines"]


def test_a_thing_changed_since_it_was_taken_back_is_not_put_back(own):
    kb = own().conn
    for group, (record, *_) in his_work(kb).items():
        out = done.take_back(own(), day=date.today().isoformat(), group=group)
        my_edit(kb, record, {"summary_plain": {"ru": "Записал сам."}})
        kept = standing(kb, [record])
        with pytest.raises(needs.NeedError) as e:
            needs.undo(own(), uuid.UUID(out["undo"]))
        assert e.value.code == "changed_since", group
        assert standing(kb, [record]) == kept and done.view(kb, date.today().isoformat(), group) == {"days": []}


def needs_clarify(kb, run, record) -> dict:
    from amemo import enrichment
    return enrichment.propose(kb, principal=run, op="clarify", body={
        "atom": f"atm:{record}", "revision": 1, "lang": "ru", "before": "бы бы", "after": "бы",
        "reason": "Remove a repeated word."})


def test_a_verdict_that_proved_nothing_asks_nobody_and_can_be_taken_back(own, store, docs):
    kb = own().conn
    record = compared(kb, store, docs, 3, "uncertain", 0.3)
    assert (head(kb, record)[3], open_reasons(kb, record), page(own())["items"]) == ("draft", [], [])
    out = done.take_back(own(), day=date.today().isoformat(), group="no_proof")
    assert (out["undone"], out["undo"]) == (1, None)         # its question is asked anew: nothing to cancel
    assert (head(kb, record)[3], open_reasons(kb, record)) == ("draft", ["semantic"])


def test_a_question_other_than_the_meaning_comes_back_as_itself(own, store, docs):
    """Catalyst compares warnings, imports and the like too (review.KEEPER_REASONS)."""
    kb = own().conn
    made = written(kb, store, docs, distinct(4))
    record = made.records[0]["record_id"]
    kb.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE record_id = %s", (record,))
    item = question(kb, record, "warning", details={"codes": ["unit"]})
    run = runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    review.resolve(kb, item, "confirmed", agent=KEEPER, confidence=0.95, run_id=run,
                   place={"source": 0, "quote": "w0 = 0,30 кПа"})
    assert done.undo(kb, agent=PERSON, day=date.today().isoformat(), group="compared")["undone"] == 1
    assert (head(kb, record)[3], open_reasons(kb, record)) == ("draft", ["warning"])
