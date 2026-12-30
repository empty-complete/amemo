"""The roads by which a program reaches the records (amemo/rights.py): the same crystal closed, only read and open to
writing, through each entrance. What the database answers and how the guard stands is in tests/test_rights.py."""
import json
from types import SimpleNamespace

import anyio
import psycopg
import pytest

import contract
from amemo import api, binding, bundle, crystals, db, oauth, review, rights, sync, visibility
from amemo.agents import hooks
from amemo.ids import uuid7
from amemo.service import access, http_find_all, http_rights, http_v1
from test_mcp import call, connect
from test_rights import OWNER, choose, note, own_crystal, right, server_crystal
from test_service_write import ORIGIN, V1, fact
from versions_support import cloud_crystal, head, many, twin, write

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

            # nothing of the refused batches was written; a link to what is only read is a write of its own
            assert count() == before
            err, done = await call(client, "amemo_submit", proposals=[new],
                                   links=[{"rel": "part_of", "src": "@a", "dst": seen}])
            assert not err, done
            choose(kb, "codex", "service", crystal=lab)
            err, done = await call(client, "amemo_move", ref=seen, folder="Архив")
            assert not err and done["folder"] == "Архив"
    anyio.run(main)


def test_text_links_use_the_programs_read_right_even_during_a_write(env, kb):
    lab, shut, seen, hidden = frames(kb)
    choose(kb, "catalyst", "deny", crystal=lab)

    async def main():
        async with connect(env, agent=CODEX) as client:
            async def submit(ref):
                payload = note("Осмотр рамы", basis="assumed", summary_plain={"ru": "Проверить раму."})
                payload["body"] = {"ru": f"Проверить [[{ref}|раму]]."}
                return await call(client, "amemo_submit", crystal=str(crystals.main_id(kb)),
                                  proposals=[{"target": "atom", "payload": payload}])

            for ref in (hidden, "atm:018f0000-0000-7000-8000-000000000001"):
                err, body = await submit(ref)
                assert err and body["code"] == "check_rejected"
                assert body["issues"] == [{
                    "code": "ref_unknown", "severity": "violation", "ref": "proposals[0]", "path": "body.ru",
                    "message": "No such record: link 1 in this text. Use amemo_search or leave plain words."}]
                assert ref[4:] not in json.dumps(body)
                assert str(shut) not in json.dumps(body) and "закрыта" not in json.dumps(body, ensure_ascii=False)
            err, body = await submit(seen)
            assert not err, body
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


# --- the command line ---

@pytest.fixture
def told(run):
    """told(*argv, code=0) — what a command run by Codex answers."""
    def ask(*argv, code=0):
        got, out, err = run(*argv, "--json", extra={"AMEMO_AS_MODEL": "codex"})
        assert got == code, (argv, out, err)
        return json.loads(out)
    return ask


def test_a_command_of_a_program_sees_and_writes_only_what_is_open_to_it(kb, run, told, tmp_path):
    lab, shut, seen, hidden = frames(kb)
    team, away = server_crystal(kb, "team"), server_crystal(kb, "away")
    choose(kb, "codex", "deny", crystal=away)

    def submit(*proposals) -> dict:
        path = tmp_path / "batch.json"
        path.write_text(json.dumps({"proposals": list(proposals)}, ensure_ascii=False), encoding="utf-8")
        return told("submit", str(path), code=2)

    assert {i["ref"] for i in told("search", "рама")["items"]} == {seen}
    listed = {c["id"]: c["access"] for c in told("crystal", "list")["crystals"]}
    assert [listed[str(c)] for c in (crystals.main_id(kb), lab, team)] == ["read_write", "read", "read"]
    assert not {str(shut), str(away)} & set(listed)
    assert told("base")["counts"]["atoms"] == json.loads(run("base", "--json")[1])["counts"]["atoms"] - 1
    assert str(shut) not in json.dumps(told("news", "--all"))
    never = told("get", "atm:018f0000-0000-7000-8000-000000000001", code=4)
    assert told("get", hidden, code=4) == never and never["code"] == "not_found"
    assert run("get", hidden, "--agent", CODEX)[0] == 4
    assert [r["name"] for r in told("remote", "list")] == [r["name"] for r in told("remote", "status")] == ["team"]
    assert told("remote", "sync", "away", code=4)["detail"] == "no connected crystal 'away': amemo remote list"

    refused = submit({"target": "atom", "record_id": seen[4:], "base_revision": 1, "payload": note("Рама")})
    assert refused["code"] == "crystal_read_only" and WHERE in refused["detail"]
    assert told("crystal", "publish", str(team), seen, code=2)["code"] == "forbidden"
    choose(kb, "codex", "read", crystal=crystals.main_id(kb))
    assert submit({"target": "atom", "payload": fact()})["code"] == "crystal_read_only"
    code, _, err = run("submit", str(tmp_path / "batch.json"), extra={"AMEMO_AS_MODEL": "codex"})
    assert code == 2 and "hint: nothing was written" in err
    choose(kb, "codex", "deny", crystal=crystals.main_id(kb))
    shown = submit({"target": "atom", "payload": fact()})
    assert WHERE in shown["detail"] and str(crystals.main_id(kb)) not in json.dumps(shown)
    # the id of the base is the one of its main crystal, which is closed now, and its name is the name of that crystal
    assert run("base", "name", "Рабочая")[0] == 0
    for command in (["base"], ["init"], ["doctor", "--project", str(tmp_path)]):
        shown = json.dumps(told(*command), ensure_ascii=False)
        assert str(crystals.main_id(kb)) in shown and "Рабочая" not in shown, command

    for who in ("codex", "*"):                                   # the person's own command knows no limit
        choose(kb, who, "deny", sort="own")
        choose(kb, who, "deny", sort="cloud")
    assert {i["ref"] for i in json.loads(run("search", "рама", "--json")[1])["items"]} == {seen, hidden}
    assert run("submit", str(tmp_path / "batch.json"))[0] == 0


def test_a_folder_bound_to_a_closed_crystal_tells_a_program_only_what_its_file_says(kb, told, tmp_path):
    shut = own_crystal(kb, "Закрытый")
    choose(kb, "codex", "deny", crystal=shut)
    root = tmp_path / "repo"
    (root / ".git").mkdir(parents=True)
    binding.write(root, shut, "frames")
    shown = told("project", "show", "--dir", str(root))
    assert (shown["state"], shown["name"], shown["crystal"]) == ("missing", "frames", str(shut))
    lab = own_crystal(kb, "lab")
    binding.write(root, lab, "lab", force=True)
    binding.request(kb, root, lab, "lab")
    binding.decide(kb, root, lab, "trust", agent=OWNER)
    choose(kb, "codex", "deny", crystal=crystals.main_id(kb))
    shown = told("project", "show", "--dir", str(root))
    assert (shown["state"], shown["personal"]) == ("bound", None)
    assert "closed to you" in shown["rules"] and str(crystals.main_id(kb)) not in shown["rules"]


def test_a_bundle_of_a_program_neither_takes_nor_names_a_closed_record(kb):
    _, shut, _, hidden = frames(kb)
    mine = write(kb, note("Рама своя", about=[hidden]))
    chosen = bundle.Selection(refs=(f"atm:{mine}",))
    assert len(bundle.gather(kb, chosen)[0]) == 2                                 # the person
    with rights.using(kb, rights.of(kb, OWNER, ("codex",))):
        with pytest.raises(bundle.BundleError) as refused:
            bundle.gather(kb, chosen)
        assert hidden[4:] not in str(refused.value) and refused.value.details["blocked"] == []
        assert [r["ref"] for r in refused.value.details["records"]] == [f"atm:{mine}"]


# --- the HTTP API ---

def asked(client, path, params=None, *, who=CODEX, status=200, method="get", route=None, **body):
    """The answer of the service to a program (who None — it gives no name), checked against the contract."""
    response = client.request(method.upper(), f"{V1}{path}", params=params, json=body or None,
                              headers={"X-Amemo-Agent": who} if who else {})
    assert response.status_code == status, (path, response.text)
    return contract.check(response, route or path, method)


def test_crystal_list_keeps_the_merge_count_for_the_person(start, kb):
    person, program = start(person=True), start()
    work = own_crystal(kb, "Мастерская")
    write(kb, note("Рама"), crystal=work)

    def counts():
        shown = asked(program, "/crystals")["crystals"]
        assert all("atoms_all" not in c for c in shown)
        visible = next(c for c in shown if c["id"] == str(work))
        assert (visible["access"], visible["atoms"]) == ("read_write", 1)
        listed = contract.check(person.get(f"{V1}/crystals"), "/crystals")["crystals"]
        own = next(c for c in listed if c["id"] == str(work))
        assert "access" not in own
        return own["atoms"], own["atoms_all"]

    assert counts() == (1, 1)
    write(kb, note("Личное", scope={"visibility": "private"}), crystal=work)
    assert counts() == (2, 2)
    write(kb, note("Убранная"), status="deprecated", crystal=work)
    card = {"kind": "document", "label": {"ru": "Смета"}, "bib": {"type": "report", "title": "Смета"}}
    write(kb, card, crystal=work)
    assert counts() == (2, 4)
    merged = person.post(f"{V1}/crystals/{work}/merge", json={"into": str(crystals.main_id(kb))})
    assert contract.check(merged, "/crystals/{id}/merge", "post")["atoms"] == 4


def test_unfinished_connections_are_only_listed_for_the_person(start, kb):
    person, program = start(person=True), start()
    before = asked(program, "/crystals")
    assert before["crystals"] and before["unfinished"] == []
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, sync_error) "
               "VALUES (%s, 'workshop', 'https://workshop.example', 'amt_test', %s, 'Мастерская', 'Сбой входа')",
               (uuid7(), uuid7()))
    assert asked(program, "/crystals") == before
    choose(kb, "codex", "deny", sort="own")
    choose(kb, "codex", "deny", sort="cloud")
    assert asked(program, "/crystals") == {"crystals": [], "unfinished": []}
    listed = contract.check(person.get(f"{V1}/crystals"), "/crystals")
    assert listed["unfinished"] == [{"name": "workshop", "url": "https://workshop.example",
                                     "crystal_name": "Мастерская", "error": "Сбой входа"}]


def exchange_counts(remote):
    return remote["unsent"], remote["rejected"], remote["diverged"]


def refuse_unit(kb, remote, *expected):
    assert sync.queue_units(kb, remote) == 1
    records, = kb.execute("UPDATE sync_outbox SET state = 'rejected' WHERE remote = %s AND state = 'unsent' "
                          "RETURNING records", (remote.id,)).fetchone()
    assert set(records) == set(expected)


def divergence(kb, record):
    item = review.insert_item(kb, "atom", record, head(kb, record)[0], "divergence", changeset_id=None,
                              details={}, agent=OWNER, at=kb.execute("SELECT now()").fetchone()[0])
    return item["id"]


def test_exchange_counts_follow_the_selected_records_of_this_crystal(kb):
    team = server_crystal(kb, "team")
    remote = sync.get(kb, "team")
    with sync.local_writes(kb):
        first, retry, known, moved = many(kb, [note(s) for s in ("Рама", "Ось", "Вал", "Опора")], crystal=team)
        divergence(kb, first)
        claimed = divergence(kb, known)
        closed = divergence(kb, retry)
        kb.execute("UPDATE review_item SET state = 'claimed', claimed_by = %s, "
                   "claimed_until = now() + interval '1 hour' WHERE id = %s", (OWNER, claimed))
        kb.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE id = %s", (closed,))
    refuse_unit(kb, remote, first, retry, known, moved)
    kb.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, 'atom')", (known, remote.id))
    with sync.local_writes(kb):
        withdrawn = write(kb, note("Отозвана"), status="deprecated", crystal=team)
        document = {"kind": "document", "label": {"ru": "Смета"}, "bib": {"type": "report", "title": "Смета"}}
        card = write(kb, document, crystal=team)

    def counts():
        return exchange_counts(sync.summary(kb, team))

    assert counts() == (4, 3, 2)
    with visibility.using([team], atoms=[first, known, withdrawn]):
        assert counts() == (1, 1, 2)
    with visibility.using([team], atoms=[card]):
        assert counts() == (1, 0, 0)
    with visibility.using([team], atoms=[retry, card]):
        assert counts() == (2, 1, 0)
    with visibility.using([team], atoms=[]):
        assert counts() == (0, 0, 0)
    with visibility.using([]):
        assert counts() == (0, 0, 0)

    # A new attempt supersedes only its own refusal. The old unit still mentions the record taken home.
    with sync.local_writes(kb):
        write(kb, note("Новая ось"), record_id=retry)
    sync.queue_units(kb, remote)
    home = crystals.main_id(kb)
    assert api.crystal_move(kb, home, [f"atm:{moved}"], agent=OWNER)["count"] == 1
    assert counts() == (3, 2, 2)
    with visibility.using([team, home]):
        assert counts() == (3, 1, 2)
    with visibility.using([team], atoms=[retry, card]):
        assert counts() == (2, 0, 0)


def test_http_and_cli_exchange_counts_ignore_private_records_and_their_changes(kb, start, run, told):
    person, program = start(person=True), start()
    team = server_crystal(kb, "team")
    remote = sync.get(kb, "team")
    choose(kb, "codex", "deny", crystal=crystals.main_id(kb))

    def counts(rows, access):
        row = next(c for c in rows if c["id"] == str(team))
        assert row.get("access") == access
        return exchange_counts(row["remote"])

    def compare(full, limited):
        assert counts(asked(program, "/crystals")["crystals"], "read") == limited
        assert counts(told("remote", "status"), "read") == limited
        listed = contract.check(person.get(f"{V1}/crystals"), "/crystals")
        assert counts(listed["crystals"], None) == full
        code, out, err = run("remote", "status", "--json")
        assert code == 0, err
        assert counts(json.loads(out), None) == full

    private = {"visibility": "private"}
    with sync.local_writes(kb):
        hidden = write(kb, note("Личная запись", scope=private), crystal=team)
        divergence(kb, hidden)
    refuse_unit(kb, remote, hidden)
    compare((1, 1, 1), (0, 0, 0))

    with sync.local_writes(kb):
        seen, other = many(kb, [note("Рама"), note("Эскиз", scope=private)], crystal=team)
        divergence(kb, seen)
        closed = divergence(kb, other)
    refuse_unit(kb, remote, seen, other)
    compare((3, 3, 3), (1, 1, 1))
    assert counts(told("crystal", "list")["crystals"], "read") == (1, 1, 1)

    with sync.local_writes(kb):
        kb.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE id = %s", (closed,))
        write(kb, note("Новый эскиз", scope=private), record_id=other)
    assert sync.queue_units(kb, remote) == 1
    compare((3, 2, 2), (1, 1, 1))
    kb.execute("UPDATE sync_outbox SET state = 'accepted' WHERE state = 'unsent' AND %s = ANY(records)", (other,))
    kb.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, 'atom')", (other, remote.id))
    compare((2, 2, 2), (1, 1, 1))

    with sync.local_writes(kb):
        added = write(kb, note("Расчёт", scope=private), crystal=team)
        divergence(kb, added)
    refuse_unit(kb, remote, added)
    compare((3, 3, 3), (1, 1, 1))
    path = f"/crystals/{team}/sync/records"
    states = contract.check(person.get(f"{V1}{path}"), "/crystals/{id}/sync/records")["records"]
    assert {r["ref"] for r in states if r["state"] == "rejected" and r["item"]} == {
        f"atm:{rid}" for rid in (hidden, seen, added)}
    assert asked(program, path, status=403, route="/crystals/{id}/sync/records")["code"] == "forbidden"


def test_forwarding_never_exposes_a_hidden_record_by_its_cloud_version(start, kb, monkeypatch):
    lab, shut = cloud_crystal(kb), own_crystal(kb, "shut")
    hidden = write(kb, note("Рама"), crystal=shut)
    twin(kb, hidden, lab)
    edit = write(kb, note("Осмотр"), crystal=lab)
    choose(kb, "codex", "deny", crystal=shut)
    choose(kb, "codex", "service", crystal=lab)
    monkeypatch.setattr(api, "_sync_route", lambda *a: (SimpleNamespace(crystal=lab), True))
    monkeypatch.setattr(sync, "forward", lambda *a, **kw: pytest.fail("the link reached the server"))
    client = start()

    def refused(target):
        body = note("Осмотр", basis="assumed", body={"ru": f"Проверить [[atm:{target}|раму]]."})
        proposal = {"target": "atom", "record_id": str(edit), "base_revision": 1, "payload": body}
        return asked(client, "/submit", method="post", status=422, proposals=[proposal])

    missing = refused("018f0000-0000-7000-8000-000000000001")
    assert missing["code"] == "check_rejected" and missing["issues"][0]["code"] == "ref_unknown"
    assert refused(hidden) == missing


def test_a_request_without_the_cookie_is_held_to_the_rights_of_its_program(start, kb):
    lab, shut, seen, hidden = frames(kb)
    home, secret = crystals.main_id(kb), write(kb, note("Рама скрыта", scope={"visibility": "private"}))
    client, new = start(), {"target": "atom", "payload": fact()}

    def found(path="/search", *, who=CODEX, by=client):
        return {i["ref"] for i in asked(by, path, {"q": "рама"} if path == "/search" else None, who=who)["items"]}

    assert found() == found("/records") == {seen}
    counts = asked(client, "/records/counts", {"by": "crystal,kind,author"})
    assert [x["id"] for x in counts["crystal"]["items"]] == [str(lab)]
    assert all([x["n"] for x in page["items"]] == [1] for page in counts.values())
    denied = asked(client, "/records/counts", {"by": "crystal", "crystal": str(shut)}, status=404)
    assert denied["code"] == "crystal_not_found" and str(shut) not in json.dumps(denied)
    assert found(who=None) == {seen, hidden}                     # no name — the rights of every other program
    listed = {c["id"]: c["access"] for c in asked(client, "/crystals")["crystals"]}
    assert (listed[str(home)], listed[str(lab)]) == ("read_write", "read") and str(shut) not in listed
    atoms = [asked(client, "/base", who=who)["counts"]["atoms"] for who in (CODEX, None)]
    assert atoms[0] == atoms[1] - 1
    assert "Рама закрыта" not in json.dumps(asked(client, "/changes"), ensure_ascii=False)
    one = {"status": 404, "route": "/records/{ref}"}
    never = asked(client, "/records/atm:018f0000-0000-7000-8000-000000000001", **one)
    assert never["code"] == "not_found"
    assert asked(client, f"/records/{hidden}", **one) == asked(client, f"/records/atm:{secret}", **one) == never
    for chosen in ({"crystal": str(shut)}, {"crystal": str(shut), "versions": "newer"}):
        shown = asked(client, "/records", chosen, status=404)
        assert shown["code"] == "crystal_not_found" and str(shut) not in json.dumps(shown)

    def refused(path, method="post", route=None, **body):
        shown = asked(client, path, status=403, method=method, route=route, **body)
        assert shown["code"] == "crystal_read_only" and WHERE in shown["detail"], shown

    folder = "/records/{ref}/folder"
    refused("/submit", proposals=[new], crystal=str(lab))
    refused(f"/records/{seen}/folder", "patch", folder, folder="Архив")
    refused("/records/move", refs=[seen], folder="Архив")
    for path, method, route, body in (("/submit", "post", None, {"proposals": [new], "crystal": str(shut)}),
                                      (f"/records/{hidden}/folder", "patch", folder, {"folder": "Архив"}),
                                      ("/records/move", "post", None, {"refs": [hidden], "folder": "Архив"})):
        shown = json.dumps(asked(client, path, status=404, method=method, route=route, **body), ensure_ascii=False)
        assert str(shut) not in shown and hidden not in shown and "закрыта" not in shown

    # the person: by the cookie, and by their page before it has one; the header makes a program even of these
    person, page = start(person=True), start(page=True)
    for theirs in (person, page):
        assert found(who=None, by=theirs) == {seen, hidden, f"atm:{secret}"}
        assert found(by=theirs) == {seen}
    moved = person.patch(f"{V1}/records/{hidden}/folder", json={"folder": "Архив"})
    assert moved.status_code == 200, moved.text


def test_the_search_window_finds_for_a_program_only_what_is_open_to_it(start, kb):
    shut = own_crystal(kb, "shut")
    seen = f"atm:{write(kb, note('Рама прогибается', tags=['ремонт']))}"
    hidden = f"atm:{write(kb, note('Рама', tags=['ремонт', 'ремень']), crystal=shut)}"
    choose(kb, "codex", "deny", crystal=shut)
    client = start()

    def rows(q, **program):
        found = asked(client, "/find", {"q": q}, **program)
        assert "documents" not in found
        return [i["ref"] for i in found["records"]["items"]], found.get("exact"), found["tags"]["items"]

    assert rows("рама") == ([seen], None, []) and rows("рем")[2] == ["ремонт"]
    newest = asked(client, "/find", {"in": "records"})["records"]["items"]
    assert seen in {i["ref"] for i in newest} and hidden not in {i["ref"] for i in newest}
    assert asked(client, "/find", {"in": "documents"}) == {}
    assert rows("рама", who=None) == ([hidden, seen], hidden, [])                # another program: nothing is closed
    refused = asked(client, "/find", {"q": "рама", "crystal": str(shut)}, status=404)
    assert refused["code"] == "crystal_not_found" and str(shut) not in json.dumps(refused)


def test_a_choice_of_the_person_holds_for_a_write_begun_before_it_and_then_waits_for_it(start, kb, told, monkeypatch):
    """By HTTP and by a command, as by a tool of MCP: the rights are read again, and held until the write is done."""
    client, home = start(), crystals.main_id(kb)
    mine = f"atm:{write(kb, note('Рама своя'))}"
    read, move, late, held = rights.of, api.record_folder, [], []

    def of(conn, owner, who=rights.CATALYST, **grant):
        found = read(conn, owner, who, **grant)
        if late:                                                 # the person chooses right after the first reading
            choose(kb, "codex", late.pop(), crystal=home)
        return found

    def record_folder(conn, *args, **more):
        try:
            kb.execute("SELECT 1 FROM catalyst_policy_epoch WHERE owner = %s FOR UPDATE NOWAIT", (OWNER,))
            held.append(False)
        except psycopg.errors.LockNotAvailable:                  # what choose() would wait for
            held.append(True)
        return move(conn, *args, **more)

    def by_http(status):
        return asked(client, f"/records/{mine}/folder", method="patch", route="/records/{ref}/folder", status=status,
                     folder="Архив")

    def by_command(status):
        return told("folders", "move", mine, "Архив", code=0 if status == 200 else 2)

    monkeypatch.setattr(rights, "of", of)
    monkeypatch.setattr(api, "record_folder", record_folder)
    for road in (by_http, by_command):
        late.append("read")
        assert road(403)["code"] == "crystal_read_only", road
        choose(kb, "codex", "service", crystal=home)
        assert road(200)["folder"] == "Архив" and held.pop(), road


def test_what_is_not_divided_by_crystals_waits_until_every_one_is_open(start, kb):
    _, shut, _, _ = frames(kb)
    client = start()
    refused = asked(client, "/review/queue", status=403)
    assert refused["code"] == "forbidden" and WHERE in refused["detail"] and str(shut) not in json.dumps(refused)
    asked(client, "/review/queue", who=None)
    choose(kb, "codex", None, crystal=shut)
    asked(client, "/review/queue")


def test_no_answer_to_a_program_names_what_is_closed_to_it(start, kb):
    """The second line of defence: a reference to a hidden record inside a visible one, and the id of the base."""
    _, shut, _, hidden = frames(kb)
    text = f"Рама своя, см. {hidden}"
    mine = f"atm:{write(kb, note(text, about=[hidden]))}"
    client, home = start(), crystals.main_id(kb)
    assert asked(client, "/records/counts", {"by": "subject"})["subject"] == {"items": [], "more": False}
    for path, route in ((f"/records/{mine}", "/records/{ref}"), (f"/records/{mine}/history", "/records/{ref}/history"),
                        ("/records", None), ("/graph", None), ("/changes", None)):
        shown = json.dumps(asked(client, path, route=route), ensure_ascii=False)
        assert mine in shown and hidden[4:] not in shown and str(shut) not in shown, path
    # amemo mcp finds the service of its base by this id, which is also the one of the main crystal; its name stays here
    db.set_base_name(kb, "Дом")
    assert asked(client, "/base")["name"] == asked(client, "/session")["base_name"] == "Дом"
    choose(kb, "codex", "deny", crystal=home)
    base, session = asked(client, "/base"), asked(client, "/session")
    assert (base["base_id"], base["name"], session["base"], session["base_name"]) == (str(home), None, str(home), None)


def test_a_program_sees_the_file_it_brought_and_then_only_through_a_record(start, kb):
    client = start()
    sent = client.post(f"{V1}/objects", files={"file": ("рама.txt", "Рама прогибается".encode(), "text/plain")},
                       headers={"Origin": ORIGIN, "X-Amemo-Agent": CODEX})
    assert sent.status_code == 201, sent.text
    file = contract.check(sent, "/objects", "post")["id"]
    asked(client, f"/objects/{file}", status=404, route="/objects/{id}")
    write(kb, note("Рама прогибается", attachments=[{"object": f"obj:{file}", "object_version": 1}]))
    assert asked(client, f"/objects/{file}", route="/objects/{id}")["id"] == file


def test_every_route_open_to_a_program_is_a_real_one():
    real = {(method, route.path) for route in (*http_v1.ROUTES, *http_find_all.ROUTES) for method in route.methods}
    assert access.PROGRAM_HTTP <= real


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
    page = put(version=page["version"], who="catalyst", crystal=str(lab), mode="service")
    assert next(c for c in page["crystals"] if c["id"] == str(lab))["effective"] == "service"
    for who in ("claude-web", "someone"):                        # a site has a grant, not a right of a program
        assert client.get(f"{V1}/rights", params={"who": who}).status_code == 400
    choose(kb, "*", "deny", sort="own")
    choose(kb, "*", "deny", sort="cloud")
    body = {"proposals": [{"target": "atom", "payload": fact()}], "crystal": home}
    assert client.post(f"{V1}/submit", json=body).status_code == 200
    assert client.get(f"{V1}/rights", params={"who": "*"}, headers={"X-Amemo-Agent": CODEX}).status_code == 403


def test_the_page_of_a_crystal_names_its_agents_and_the_page_of_apps_what_each_sees(start, kb, monkeypatch):
    lab, home = cloud_crystal(kb, "lab"), crystals.main_id(kb)
    key = f"grant:{oauth.create_key(kb, name='n8n', crystals={str(home): 'read'})[0]['id']}"
    choose(kb, "gemini", "deny", crystal=home)
    monkeypatch.setattr(http_rights.connections, "in_use", lambda env, state: {"codex"})
    client = start(person=True)
    page = contract.check(client.get(f"{V1}/rights/crystals/{home}"), "/rights/crystals/{id}")
    assert (page["crystal"]["id"], page["crystal"]["sort"], page["crystal"]["server"]) == (str(home), "own", "service")
    assert [(a["who"], a["kind"], a["name"], a["effective"]) for a in page["agents"]] == [
        ("catalyst", "catalyst", None, "service"), ("codex", "program", "Codex", "service"),
        ("gemini", "program", "Gemini CLI", "deny"), (key, "key", "n8n", "read"), ("*", "other", None, "service")]
    there = contract.check(client.get(f"{V1}/rights/crystals/{lab}"), "/rights/crystals/{id}")
    assert {a["who"]: a["mode"] for a in there["agents"]} == {
        "catalyst": "read", "codex": "read", "gemini": "read", key: "deny", "*": "read"}

    every = contract.check(client.get(f"{V1}/rights/agents"), "/rights/agents")
    counts = {a["who"]: (a["seen"], a["writes"]) for a in every["agents"]}
    n, = kb.execute("SELECT count(*) FROM crystal WHERE retired_at IS NULL").fetchone()
    assert (every["total"], every["own"]) == (n, n - 1)
    assert counts["codex"] == counts["catalyst"] == (n, n - 1)
    assert counts["gemini"] == (n - 1, n - 2) and counts[key] == (1, 0)
    for path, status in ((f"crystals/{uuid7()}", 404), ("crystals/lab", 400)):
        assert client.get(f"{V1}/rights/{path}").status_code == status
    for path in (f"crystals/{home}", "agents"):
        assert client.get(f"{V1}/rights/{path}", headers={"X-Amemo-Agent": CODEX}).status_code == 403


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
