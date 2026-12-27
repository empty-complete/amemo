"""The roads by which a program reaches the records (amemo/rights.py): the same crystal closed, only read and open to
writing, through each entrance. What the database answers and how the guard stands is in tests/test_rights.py."""
import json

import anyio

import contract
from amemo import crystals, folders, rights
from amemo.agents import hooks
from test_mcp import call, connect
from test_rights import OWNER, choose, note, own_crystal, right
from test_service_write import V1, fact
from versions_support import cloud_crystal, write

pytest_plugins = ["test_service_write", "test_cli"]          # the fixtures kb, env, run and start

CODEX = "model:codex"
WHERE = "Settings → Apps → Codex → Crystals (Настройки → Приложения → Codex → Кристаллы)"


def frames(kb):
    """A cloud crystal (only read by the rule), one closed to Codex, and a record about a frame in each."""
    lab, shut = cloud_crystal(kb, "lab"), own_crystal(kb, "shut")
    seen, hidden = write(kb, note("Рама прогибается"), crystal=lab), write(kb, note("Рама закрыта"), crystal=shut)
    choose(kb, "codex", "deny", crystal=shut)
    return lab, shut, f"atm:{seen}", f"atm:{hidden}"


# --- MCP ---

def test_a_program_reads_a_cloud_crystal_and_is_told_why_it_may_not_write(env, kb):
    lab, shut, seen, hidden = frames(kb)
    mine = f"atm:{write(kb, note('Рама своя'))}"
    folders.create(kb, "Архив", agent=OWNER)
    new = {"target": "atom", "payload": fact()}

    def count():
        return kb.execute("SELECT count(*) FROM atom").fetchone()[0]

    async def main():
        async with connect(env, agent=CODEX) as client:
            before = count()
            err, found = await call(client, "amemo_search", query="рама")
            assert not err and {i["ref"] for i in found["items"]} == {seen, mine}
            err, news = await call(client, "amemo_news", everything=True)
            told = {c["crystal"]: c["access"] for c in news["crystals"]}
            assert told[str(lab)] == "read" and told[str(crystals.main_id(kb))] == "read_write"
            assert str(shut) not in told
            assert not (await call(client, "amemo_get", refs=[seen]))[0]

            # every write into the read crystal: one refusal, which says where the person opens it
            supersedes = [{"rel": "supersedes", "src": "@a", "dst": seen}]
            for name, arguments in (
                    ("amemo_submit", {"proposals": [new], "crystal": str(lab)}),
                    ("amemo_submit", {"proposals": [{"target": "atom", "record_id": seen[4:], "base_revision": 1,
                                                     "payload": note("Рама не прогибается")}]}),
                    ("amemo_submit", {"proposals": [new], "links": [{"rel": "see_also", "src": seen, "dst": "@a"}]}),
                    ("amemo_submit", {"proposals": [new], "links": supersedes}),
                    ("amemo_move", {"ref": seen, "folder": "Архив"})):
                err, body = await call(client, name, **arguments)
                assert err and (body["status"], body["code"]) == (403, "crystal_read_only"), (name, body)
                assert WHERE in body["detail"] and str(lab) in body["detail"] and body["crystal"]["id"] == str(lab)

            # the closed crystal does not exist for it: the words of a record that never was
            for name, arguments in (
                    ("amemo_get", {"refs": [hidden]}),
                    ("amemo_submit", {"proposals": [new], "crystal": str(shut)}),
                    ("amemo_submit", {"proposals": [{"target": "atom", "record_id": hidden[4:], "base_revision": 1,
                                                     "payload": note("Рама")}]}),
                    ("amemo_submit", {"proposals": [new], "links": [{"rel": "see_also", "src": "@a", "dst": hidden}]}),
                    ("amemo_move", {"ref": hidden, "folder": "Архив"})):
                err, body = await call(client, name, **arguments)
                said = json.dumps(body, ensure_ascii=False)
                assert err and body["code"] == "not_found", (name, body)
                assert str(shut) not in said and hidden not in said and "закрыта" not in said

            # nothing of the refused batches was written; citing and linking to what is only read is a write of its own
            assert count() == before
            err, done = await call(client, "amemo_submit", proposals=[new],
                                   links=[{"rel": "see_also", "src": "@a", "dst": seen}])
            assert not err, done
            choose(kb, "codex", "service", crystal=lab)
            err, done = await call(client, "amemo_move", ref=seen, folder="Архив")
            assert not err and done["folder"] == "Архив"
    anyio.run(main)


def test_a_program_that_calls_itself_catalyst_has_the_rights_of_a_program(env, kb):
    home = crystals.main_id(kb)
    choose(kb, "*", "read", sort="own")
    assert right(kb, "catalyst", home) == "service"

    async def main():
        async with connect(env, agent="model:catalyst") as client:
            err, body = await call(client, "amemo_submit", proposals=[{"target": "atom", "payload": fact()}],
                                   crystal=str(home))
            assert err and body["code"] == "crystal_read_only"
    anyio.run(main)


# --- the command hook ---

def test_the_command_hook_shows_what_the_program_it_runs_for_may_read(kb, env):
    lab, shut = cloud_crystal(kb, "lab"), own_crystal(kb, "shut")
    seen = write(kb, note("Рама прогибается", codes=["ВН-70"]), crystal=lab)
    hidden = write(kb, note("Рама закрыта", codes=["ВН-71"]), crystal=shut)
    choose(kb, "codex", "deny", crystal=shut)

    def told(code, **program):
        data = json.dumps({"session_id": "s-1", "prompt": f"Что с {code}?"}, ensure_ascii=False)
        return hooks.run("UserPromptSubmit", data, {**env, **program})

    assert str(seen) in told("ВН-70", AMEMO_AS_MODEL="codex") and told("ВН-71", AMEMO_AS_MODEL="codex") == ""
    assert str(hidden) in told("ВН-71", CLAUDECODE="1")
    assert told("ВН-71") == "" and str(seen) in told("ВН-70")        # no name, as on Windows: the lowest right of all
    choose(kb, "codex", None, crystal=shut)
    assert str(hidden) in told("ВН-71")


# --- the page of the person ---

def test_the_person_chooses_and_is_never_bound(start, kb):
    lab, home = cloud_crystal(kb, "lab"), str(crystals.main_id(kb))
    client = start(person=True)

    def put(status=200, **body):
        contract.check_request(body, "/rights", "put")
        response = client.put(f"{V1}/rights", json=body)
        assert response.status_code == status, response.text
        return contract.check(response, "/rights", "put")

    page = contract.check(client.get(f"{V1}/rights", params={"who": "catalyst"}), "/rights", "get")
    rows = {c["id"]: c for c in page["crystals"]}
    assert (page["own"]["mode"], page["cloud"]["mode"]) == ("service", "read")
    assert (rows[str(lab)]["sort"], rows[str(lab)]["effective"], rows[str(lab)]["named"]) == ("cloud", "read", False)
    page = put(version=page["version"], who="catalyst", crystal=home, mode="deny")
    assert next(c for c in page["crystals"] if c["id"] == home)["effective"] == "deny"
    assert put(409, version=page["version"] - 1, who="catalyst", sort="own", mode="read")["code"] == "policy_changed"
    refused = put(422, version=page["version"], who="catalyst", crystal=str(lab), mode="service")
    assert refused["code"] == "catalyst_reads_cloud"
    for who in ("claude-web", "someone"):                        # a site has a grant, not a right of a program
        assert client.get(f"{V1}/rights", params={"who": who}).status_code == 400
    choose(kb, "*", "deny", sort="own")
    choose(kb, "*", "deny", sort="cloud")
    body = {"proposals": [{"target": "atom", "payload": fact()}], "crystal": home}
    assert client.post(f"{V1}/submit", json=body).status_code == 200
    assert client.get(f"{V1}/rights", params={"who": "*"}, headers={"X-Amemo-Agent": CODEX}).status_code == 403


def test_the_notice_is_told_once_and_only_to_who_let_a_program_in(start, kb):
    cloud_crystal(kb, "lab")
    client, path = start(person=True), f"{V1}/rights/notice"
    rights.version(kb, OWNER, lock=True)
    kb.execute("UPDATE catalyst_policy_epoch SET right_notice = 'due' WHERE owner = %s", (OWNER,))

    def due() -> bool:
        return contract.check(client.get(path), "/rights/notice", "get")["due"]

    assert not due()                                             # no program has ever called
    state = client.app.state.settings.state
    state.mkdir(parents=True, exist_ok=True)
    (state / "connections-seen.json").write_text('{"model:codex": {"at": "2026-12-27T10:00:00Z", "plugin": null}}',
                                                 encoding="utf-8")
    assert due()
    contract.check_request({"answer": "ok"}, "/rights/notice", "post")
    assert contract.check(client.post(path, json={"answer": "ok"}), "/rights/notice", "post") == {"due": False}
    assert not due() and right(kb, "codex", crystals.main_id(kb)) == "service"
