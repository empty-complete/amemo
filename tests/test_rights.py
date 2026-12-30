"""Rights per crystal (amemo/rights.py, 0096): what Catalyst and each program may do in every crystal. The database
answers, rights puts the answer around an operation, and the guard of 0096 stands under every write. The person is
never bound by it. The roads of a program from outside are in tests/test_rights_roads.py."""
import ast
import threading
import uuid
from pathlib import Path

import psycopg
import pytest

import amemo
from amemo import api, crystals, db, derived, folders, oauth, records, rights, visibility
from amemo.catalyst import scope
from amemo.ids import uuid7
from conftest import app_connect
from test_cloud_actions import CLOUD
from versions_support import cloud_crystal, write

pytest_plugins = ["test_service_write"]          # the fixture kb

OWNER = "person:ann"
CODEX = "model:codex"


def note(text="Прогиб рамы", **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "body": {"ru": text}, **extra}


def own_crystal(conn, name) -> uuid.UUID:
    return uuid.UUID(crystals.create(conn, name, agent=OWNER)["id"])


def server_crystal(conn, name, role="member") -> uuid.UUID:
    """A crystal connected to a server (without exchange: its rows are the records of this base)."""
    crystal = own_crystal(conn, name)
    conn.execute("INSERT INTO remote (id, name, url, token, crystal, role) VALUES (%s, %s, 'https://team.example', "
                 "'t', %s, %s)", (uuid7(), name, crystal, role))
    return crystal


def choose(conn, who, mode, *, sort=None, crystal=None) -> dict:
    return rights.choose(conn, OWNER, who, seen=rights.version(conn, OWNER), sort=sort, crystal=crystal, mode=mode)


def give(conn, chosen, *, own="service", cloud="read") -> str:
    """An access key with these rights, as rights.choose names it."""
    grant, _ = oauth.create_key(conn, name="Cursor", own=own, cloud=cloud,
                                crystals={str(c): mode for c, mode in chosen.items()})
    return rights.grant_of(grant["id"])[0]


def right(conn, who, crystal) -> str:
    return conn.execute("SELECT amemo_right(%s, %s, %s)", (OWNER, who, crystal)).fetchone()[0]


def trust(conn, crystal, root="/home/ann/work/frames") -> None:
    conn.execute("INSERT INTO project_trust (root, crystal, crystal_name, state, decided_at) "
                 "VALUES (%s, %s, 'x', 'trusted', now())", (root, crystal))


# --- the answer ---

def test_every_step_of_the_order_beats_the_one_below_it(kb):
    lab = server_crystal(kb, "lab")
    assert [right(kb, who, lab) for who in ("catalyst", "codex", "*")] == ["read"] * 3        # the rule: cloud — read
    choose(kb, "*", "deny", sort="cloud")
    assert right(kb, "codex", lab) == "deny"                       # all programs, all cloud crystals
    trust(kb, lab)
    assert right(kb, "codex", lab) == "service"                    # a folder of the person bound to the crystal
    choose(kb, "codex", "read", sort="cloud")
    assert right(kb, "codex", lab) == "read" and right(kb, "gemini", lab) == "service"       # this one, all cloud
    choose(kb, "*", "deny", crystal=lab)
    assert right(kb, "codex", lab) == right(kb, "gemini", lab) == "deny"                     # all, this crystal
    choose(kb, "codex", "service", crystal=lab)
    assert right(kb, "codex", lab) == "service" and right(kb, "gemini", lab) == "deny"       # this one, this crystal
    kb.execute("UPDATE remote SET role = 'reader' WHERE crystal = %s", (lab,))
    assert right(kb, "codex", lab) == "read"                       # never more than the server allows
    kb.execute("UPDATE remote SET state = 'removed' WHERE crystal = %s", (lab,))
    assert right(kb, "codex", lab) == right(kb, "catalyst", lab) == "deny"


def test_what_is_chosen_for_programs_says_nothing_about_catalyst(kb):
    lab, home = server_crystal(kb, "lab"), crystals.main_id(kb)
    trust(kb, lab)
    choose(kb, "*", "deny", sort="own")
    choose(kb, "*", "deny", crystal=lab)
    assert right(kb, "catalyst", home) == "service" and right(kb, "catalyst", lab) == "read"
    choose(kb, "catalyst", "deny", crystal=home)
    assert right(kb, "catalyst", home) == "deny"


def test_a_folder_that_is_unlinked_takes_its_right_with_it(kb):
    lab = cloud_crystal(kb, "lab")
    trust(kb, lab)
    assert right(kb, "codex", lab) == "service"
    kb.execute("UPDATE project_trust SET state = 'declined'")
    assert right(kb, "codex", lab) == "read"


def test_a_crystal_is_cloud_while_it_is_a_copy_of_one(kb):
    home = own_crystal(kb, "home")
    assert right(kb, "codex", home) == "service"
    kb.execute("UPDATE crystal SET mirror = %s::jsonb WHERE id = %s", ('{"url": "https://team.example"}', home))
    assert right(kb, "codex", home) == right(kb, "catalyst", home) == "read"          # published: a cloud one
    kb.execute("UPDATE crystal SET mirror = mirror || '{\"left\": true}' WHERE id = %s", (home,))
    assert right(kb, "codex", home) == "service"                                      # the person kept it as own
    lab = server_crystal(kb, "lab")
    kb.execute("UPDATE remote SET sync_state = 'detached' WHERE crystal = %s", (lab,))
    assert right(kb, "codex", lab) == "deny"                                          # a copy nobody answers for


def test_a_group_does_not_open_what_was_closed_by_name(kb):
    a, b = own_crystal(kb, "a"), own_crystal(kb, "b")
    choose(kb, "codex", "deny", crystal=a)
    choose(kb, "codex", "read", sort="own")
    shown = choose(kb, "codex", "service", sort="own")
    assert right(kb, "codex", a) == "deny" and right(kb, "codex", b) == "service"
    assert {c["name"] for c in shown["crystals"] if c["named"]} == {"a"}
    # a choice equal to what holds without it is not kept: the crystal follows its group again
    choose(kb, "codex", "service", crystal=a)
    assert kb.execute("SELECT count(*) FROM crystal_right").fetchone()[0] == 0
    choose(kb, "codex", "read", sort="own")
    assert right(kb, "codex", a) == "read"


def test_a_site_or_a_key_has_rights_of_its_own_and_a_new_crystal_is_closed_to_it(kb):
    home, diary, lab = crystals.main_id(kb), own_crystal(kb, "diary"), server_crystal(kb, "lab")
    key = give(kb, {home: "service", diary: "deny", lab: "read"})
    choose(kb, "*", "deny", crystal=home)                          # a choice for programs says nothing about it
    choose(kb, "*", "deny", sort="cloud")
    trust(kb, lab)
    fresh = own_crystal(kb, "fresh")

    def have():
        return [right(kb, key, crystal) for crystal in (home, diary, fresh, lab)]

    assert have() == ["service", "deny", "deny", "read"]
    # a choice for a group moves what stands with it; what stands apart stays closed, whatever the group says next
    choose(kb, key, "read", sort="own")
    assert have() == ["read", "deny", "deny", "read"]
    choose(kb, key, "deny", sort="own")
    choose(kb, key, "service", sort="own")
    assert have() == ["service", "deny", "deny", "read"]
    choose(kb, key, None, crystal=fresh)                           # the person gives it: with all own ones again
    shown = choose(kb, key, "service", crystal=lab)
    assert {c["name"] for c in shown["crystals"] if c["named"]} >= {"diary", "lab"}
    assert have() == ["service", "deny", "service", "service"]
    kb.execute("UPDATE remote SET role = 'reader' WHERE crystal = %s", (lab,))
    assert rights.of(kb, OWNER, (key,)).writable == {home, fresh} and right(kb, key, lab) == "read"

    def word():
        return kb.execute("SELECT scope FROM oauth_grant").fetchone()[0]

    assert word() == "amemo.read amemo.write"
    for sort in ("own", "cloud"):
        choose(kb, key, "deny", sort=sort)
    choose(kb, key, "deny", crystal=lab)
    assert have() == ["deny"] * 4 and word() == "amemo.read"        # seeing nothing is a choice too
    oauth.revoke_grant(kb, key.removeprefix(rights.GRANT), "person")
    with pytest.raises(api.Missing):
        rights.listing(kb, OWNER, key)


def test_counts_follow_the_key_when_a_crystal_is_opened_or_closed(kb):
    home, diary = crystals.main_id(kb), own_crystal(kb, "diary")
    key = give(kb, {home: "read", diary: "deny"})
    write(kb, note("Рама", tags=["рама"]))
    write(kb, note("Арка", tags=["арка"]), crystal=diary)

    def tags():
        with rights.using(kb, rights.of(kb, OWNER, (key,))):
            page = api.record_counts(kb, by="tag", q="А")["tag"]
            return {r["id"] for r in page["items"]}

    assert tags() == {"рама"}
    choose(kb, key, "read", crystal=diary)
    assert tags() == {"рама", "арка"}
    choose(kb, key, "deny", crystal=home)
    assert tags() == {"арка"}


def test_an_own_crystal_that_becomes_a_cloud_one_falls_to_the_choice_for_cloud_ones(kb):
    home = own_crystal(kb, "home")
    key, by_name = give(kb, {home: "service"}), give(kb, {home: "service"}, own="read")
    kb.execute("UPDATE crystal SET mirror = %s::jsonb WHERE id = %s", ('{"url": "https://team.example"}', home))
    assert right(kb, key, home) == "read" and right(kb, by_name, home) == "service"


def test_a_program_is_known_by_its_name_and_never_becomes_catalyst(kb):
    assert rights.program_of(CODEX) == ("codex",)
    assert rights.program_of("model:cowork") == ("claude-code", "claude-desktop")
    assert rights.program_of("model:cowork", "claude-code") == ("claude-code",)
    assert rights.program_of("model:cowork", "claude-ai") == ("claude-desktop",)
    assert rights.program_of("model:catalyst") == rights.program_of("model:Some.Thing") == ("*",)
    home = crystals.main_id(kb)
    choose(kb, "claude-desktop", "read", sort="own")
    assert home not in rights.of(kb, OWNER, rights.program_of("model:cowork")).writable        # the lower of the two
    assert home in rights.of(kb, OWNER, rights.program_of("model:cowork", "claude-code")).writable
    assert home not in rights.of(kb, OWNER, rights.unnamed(kb, OWNER)).writable          # no name: the lowest of all


@pytest.mark.parametrize("owner", [None, "", "model:claude-code"])
def test_no_trusted_owner_is_an_error_and_never_every_crystal(owner):
    with pytest.raises(ValueError, match="trusted owner"):
        rights.of(None, owner)


# --- the choice ---

def test_narrowing_catalyst_stops_his_run_and_nothing_else_does(kb):
    home, other = crystals.main_id(kb), own_crystal(kb, "other")
    run = uuid7()
    kb.execute("INSERT INTO maintenance_run(id, role, client, flags, state) "
               "VALUES (%s, 'linker', 'codex', '{}', 'running')", (run,))
    choose(kb, "catalyst", "read", crystal=other)
    with scope.operation(kb, OWNER, service=True) as epoch:
        scope.bind_run(kb, run)
    choose(kb, "catalyst", "service", crystal=other)                 # wider
    choose(kb, "codex", "deny", crystal=home)                        # another agent
    with scope.run_operation(kb, OWNER, run) as current:
        assert current == epoch
        # the run keeps the set it started with: what was opened since is not its to change
        assert home in rights.writable() and other not in rights.writable() and other in visibility.current()
    choose(kb, "catalyst", "read", crystal=home)
    with pytest.raises(api.Conflict):
        with scope.run_operation(kb, OWNER, run):
            pytest.fail("a run under the old right")


def test_a_choice_from_an_old_page_or_for_no_crystal_is_refused(kb):
    seen = rights.version(kb, OWNER)
    rights.choose(kb, OWNER, "codex", seen=seen, sort="own", mode="read")
    with pytest.raises(api.Conflict) as old:
        rights.choose(kb, OWNER, "codex", seen=seen, sort="own", mode="deny")
    assert old.value.code == "policy_changed" and right(kb, "codex", crystals.main_id(kb)) == "read"
    with pytest.raises(api.Missing):
        choose(kb, "codex", "deny", crystal=uuid7())
    with pytest.raises(api.BadRequest):
        choose(kb, "codex", "write", sort="own")


def test_catalyst_writes_a_cloud_crystal_where_the_person_says_so_and_may_write_themself(kb):
    lab = server_crystal(kb, "lab")
    choose(kb, "catalyst", "service", crystal=lab)
    with scope.operation(kb, OWNER, service=True):
        assert lab in rights.writable()
    kb.execute("UPDATE remote SET role = 'reader' WHERE crystal = %s", (lab,))
    assert right(kb, "catalyst", lab) == "read"                      # the choice stays, the server allows no more
    with scope.operation(kb, OWNER, service=True):
        assert lab not in rights.writable()


# --- the update ---

def test_the_update_keeps_what_was_chosen_and_tells_the_rest_once(pg, migrations_before):
    """One setting governed Catalyst and the programs: after the update each has the right it had, letter by letter."""
    names = ("own-deny", "own-read", "own-service", "cloud-deny", "cloud-read", "cloud-service", "cloud-plain")
    with migrations_before("0096_crystal_rights.sql"):
        db.prepare(pg)
        made = {name: (cloud_crystal if name.startswith("cloud") else own_crystal)(pg, name) for name in names}
        pg.execute("INSERT INTO catalyst_policy_epoch(owner, epoch, priority_edits) VALUES (%s, 7, 2)", (OWNER,))
        for name in names[:-1]:
            pg.execute("INSERT INTO catalyst_policy(owner, crystal, mode, priority) VALUES (%s, %s, %s, 'high')",
                       (OWNER, made[name], name.partition("-")[2]))
    db.migrate(pg)
    trust(pg, made["cloud-read"])                                     # a folder does not open what the person closed
    got = {name: (right(pg, "catalyst", made[name]), right(pg, "codex", made[name])) for name in names}
    assert got == {"own-deny": ("deny", "deny"), "own-read": ("read", "read"), "own-service": ("service", "service"),
                   "cloud-deny": ("deny", "deny"), "cloud-read": ("read", "read"),
                   "cloud-service": ("read", "service"),              # Catalyst never could write there
                   "cloud-plain": ("read", "read")}
    settings = scope.settings(pg, OWNER)
    assert settings["epoch"] == 7 and settings["version"] == 9        # his talk and the mark of his pass stay
    assert {c["priority"] for c in settings["crystals"] if c["name"] in names[:-1]} == {"high"}
    # «cloud-plain» was written by programs until now: this is said once
    assert rights.notice_due(pg, OWNER)
    rights.answer_notice(pg, OWNER, undo=True)
    assert right(pg, "codex", made["cloud-plain"]) == "service" and right(pg, "codex", made["cloud-deny"]) == "deny"
    assert right(pg, "catalyst", made["cloud-plain"]) == "read" and not rights.notice_due(pg, OWNER)
    choose(pg, "*", "read", sort="cloud")
    rights.answer_notice(pg, OWNER, undo=True)                        # a page left open says nothing any more
    assert right(pg, "codex", made["cloud-plain"]) == "read"


def test_the_update_keeps_every_access_as_it_was_the_minute_before(pg, migrations_before):
    """0099. Until now: the list of the access, one word for all of it, and a choice for all programs that names the
    crystal. After: the same right in every crystal, letter by letter, and groups that would not change it."""
    names = ("home", "shut", "half", "lab", "far")
    with migrations_before("0099_grant_rights.sql"):
        db.prepare(pg)
        made = {name: (cloud_crystal if name in ("lab", "far") else own_crystal)(pg, name) for name in names}
        for name, mode in (("shut", "deny"), ("half", "read")):
            pg.execute("INSERT INTO crystal_right(owner, who, crystal, mode) VALUES (%s, '*', %s, %s)",
                       (OWNER, made[name], mode))

        def old(scope, *given) -> str:
            grant = uuid7()
            pg.execute("INSERT INTO oauth_grant (id, kind, client_name, agent, scope, crystals, key_tail) "
                       "VALUES (%s, 'key', 'Cursor', 'model:cloud-key', %s, %s, 'abcd')",
                       (grant, scope, [made[name] for name in given]))
            return rights.grant_of(grant)[0]

        writes, reads = old("amemo.read amemo.write", *names[:-1]), old("amemo.read", "home", "lab")
        cloud = old("amemo.read amemo.write", "lab")
        pg.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris) VALUES ('client-1', 'dcr', 'Claude', "
                   "ARRAY['https://claude.ai/cb'])")

        def allowed(handle, *given) -> str:
            """Allowed in amemo, and the code is typed after the update."""
            pg.execute("INSERT INTO oauth_request (id, handle_hash, confirm, client, redirect_uri, code_challenge, "
                       "scope, resource, expires_at, approved_at, approved_scope, approved_crystals) VALUES (%s, %s, "
                       "'ABC-DEF', 'client-1', 'https://claude.ai/cb', %s, 'amemo.read', 'r', "
                       "now() + interval '5 minutes', now(), 'amemo.read amemo.write', %s)",
                       (uuid7(), oauth.digest(oauth.HANDLE_PREFIX + handle), "x" * 43, [made[name] for name in given]))
            return oauth.HANDLE_PREFIX + handle

        waits = allowed("wide", "home", "shut", "half"), allowed("narrow", "half")
    db.migrate(pg)

    def have(who):
        return [right(pg, who, made[name]) for name in names]

    assert have(writes) == ["service", "deny", "read", "service", "deny"]
    assert have(reads) == ["read", "deny", "deny", "read", "deny"]
    assert have(cloud) == ["deny", "deny", "deny", "service", "deny"]
    signed = [oauth.confirm(pg, handle, "ABC-DEF")["grant"] for handle in waits]
    wide, narrow = (rights.grant_of(grant)[0] for grant in signed)
    assert have(wide) == ["service", "deny", "read", "deny", "deny"]          # «shut» and «half» stay as they were
    assert have(narrow) == ["deny", "deny", "read", "deny", "deny"]
    assert [pg.execute("SELECT scope FROM oauth_grant WHERE id = %s", (grant,)).fetchone()[0] for grant in signed] == [
        f"{oauth.READ} {oauth.WRITE}", oauth.READ]
    shown = [rights.listing(pg, OWNER, who) for who in (writes, reads, cloud, wide, narrow)]
    assert [(page["own"]["mode"], page["cloud"]["mode"]) for page in shown] == [
        ("service", "service"), ("read", "read"), ("deny", "service"), ("service", "deny"), ("read", "deny")]


def test_nothing_is_told_where_no_right_has_changed(pg, migrations_before):
    with migrations_before("0096_crystal_rights.sql"):
        db.prepare(pg)
        lab = cloud_crystal(pg, "lab")
        pg.execute("INSERT INTO catalyst_policy_epoch(owner) VALUES (%s), ('person:bob')", (OWNER,))
        pg.execute("INSERT INTO catalyst_policy(owner, crystal, mode) VALUES (%s, %s, 'read')", (OWNER, lab))
    db.migrate(pg)
    assert not rights.notice_due(pg, OWNER) and rights.notice_due(pg, "person:bob")
    # a choice for a program says that the person knows
    rights.choose(pg, "person:bob", "codex", seen=rights.version(pg, "person:bob"), sort="cloud", mode="deny")
    assert not rights.notice_due(pg, "person:bob")


# --- the net in the database ---

def _pending(conn, record):
    item = records.Item("atom", note("Ждёт решения"), record, review_state="pending")
    return records.commit(conn, [item], agent=OWNER).revisions[0].revision_id


# every way a record of a crystal is changed, straight into the write path; a, b — two linked records of it
WRITES = {
    "a new record": lambda conn, lab, a, b, waiting: write(conn, note("Новая"), crystal=lab, agent=CODEX),
    "an edit": lambda conn, lab, a, b, waiting: write(conn, note("Правка"), record_id=a, agent=CODEX),
    "a status": lambda conn, lab, a, b, waiting: records.set_status(conn, "atom", a, "deprecated", agent=CODEX),
    "a decision": lambda conn, lab, a, b, waiting: records.decide(conn, "atom", waiting, True, agent=CODEX),
    "a folder": lambda conn, lab, a, b, waiting: folders.move(conn, f"atm:{a}", "Архив", agent=CODEX),
    "a link": lambda conn, lab, a, b, waiting: records.commit(
        conn, [], [{"src": f"atm:{b}", "dst": f"atm:{a}", "rel": "see_also"}], agent=CODEX),
    "a group": lambda conn, lab, a, b, waiting: derived.molecule_create(
        conn, agent=OWNER, name="Рама", rationale="Одна рама", members=[f"atm:{a}", f"atm:{b}"]),
}


@pytest.mark.parametrize("way", WRITES)
def test_the_database_refuses_a_write_that_forgot_to_ask(kb, monkeypatch, way):
    lab = own_crystal(kb, "lab")
    a, b = write(kb, note("Первая"), crystal=lab), write(kb, note("Вторая"), crystal=lab)
    records.commit(kb, [], [{"src": f"atm:{a}", "dst": f"atm:{b}", "rel": "depends_on"}], agent=OWNER)
    waiting = _pending(kb, a)
    choose(kb, "codex", "read", crystal=lab)
    monkeypatch.setattr(rights, "require", lambda *_args, **_kw: None)
    monkeypatch.setattr(rights, "require_records", lambda *_args, **_kw: None)
    with rights.using(kb, rights.of(kb, OWNER, ("codex",))):
        with pytest.raises(psycopg.errors.RaiseException, match=f"amemo_right: {lab}"):
            WRITES[way](kb, lab, a, b, waiting)
        with rights.pressed(kb, [lab]):                              # the person's own press goes through
            WRITES[way](kb, lab, a, b, waiting)


def test_the_limit_of_a_call_ends_with_the_call(kb):
    lab = own_crystal(kb, "lab")
    choose(kb, "codex", "read", crystal=lab)
    limit = rights.of(kb, OWNER, ("codex",))

    def setting():
        return kb.execute("SELECT current_setting('amemo.writable', true)").fetchone()[0] or ""

    assert setting() == "" and rights.writable() is None              # the person
    with rights.using(kb, limit):
        inside = setting()
        assert str(crystals.main_id(kb)) in inside and str(lab) not in inside
        with rights.using(kb, rights.of(kb, OWNER, ("gemini",))):     # never wider than the step around
            assert setting() == inside and lab not in rights.writable()
        with rights.exchanging(kb):                                   # a crystal closed to the program is received too
            assert setting() == "" and rights.writable() is None and visibility.current() is None
        assert setting() == inside and visibility.current() == limit.visible
    assert setting() == "" and rights.writable() is None
    with pytest.raises(RuntimeError), rights.using(kb, limit):
        raise RuntimeError
    assert setting() == ""
    with pytest.raises(psycopg.errors.UndefinedTable), kb.transaction(), rights.using(kb, limit):
        kb.execute("SELECT 1 FROM no_such_table")
    assert setting() == "" and rights.writable() is None
    kb.execute("SELECT set_config('amemo.writable', '{}', false)")
    rights.forget(kb)                                                 # what a pool does when a connection comes back
    assert setting() == ""


def test_a_choice_waits_for_the_write_under_way_and_stops_the_next(kb, dsn):
    lab = own_crystal(kb, "lab")
    seen, done = choose(kb, "codex", "read", sort="cloud")["version"], threading.Event()
    with app_connect(dsn, autocommit=True) as page:
        def narrow():
            rights.choose(page, OWNER, "codex", seen=seen, crystal=lab, mode="read")
            done.set()

        with kb.transaction(), scope.operation(kb, OWNER, who=("codex",), service=True):
            kb.execute("SELECT epoch FROM catalyst_policy_epoch WHERE owner = %s FOR SHARE", (OWNER,))
            saving = threading.Thread(target=narrow, daemon=True)
            saving.start()
            assert not done.wait(0.5)
            write(kb, note(), crystal=lab, agent=CODEX)
        assert done.wait(20)
        saving.join(20)
    with scope.operation(kb, OWNER, who=("codex",), service=True), pytest.raises(rights.CrystalReadOnly):
        rights.require(kb, [lab])


# --- the words ---

def test_a_refusal_says_what_is_closed_and_where_it_is_opened_and_nothing_hidden(kb):
    lab, shut = own_crystal(kb, "Секретная лаборатория"), own_crystal(kb, "Закрытый")
    open_, hidden = write(kb, note(), crystal=lab), write(kb, note("Закрытая рама"), crystal=shut)
    choose(kb, "codex", "read", crystal=lab)
    choose(kb, "codex", "deny", crystal=shut)
    with rights.using(kb, rights.of(kb, OWNER, ("codex",))):
        with pytest.raises(rights.CrystalReadOnly) as refused:
            rights.require_records(kb, [open_])
        assert str(refused.value) == (
            f"you can only read the crystal {lab}: the person opens it for writing in amemo, Settings → Apps → Codex "
            "→ Crystals (Настройки → Приложения → Codex → Кристаллы)")
        assert refused.value.extra == {"crystal": {"id": str(lab), "name": "Секретная лаборатория"},
                                       "ref": f"atm:{open_}"}
        for ask in (lambda: rights.require(kb, [shut]), lambda: rights.require_records(kb, [hidden])):
            with pytest.raises(api.Missing) as missing:               # as for a record that never was
                ask()
            assert str(missing.value) == "no such record"
    rights.require_records(kb, [open_, hidden])                       # the person
    assert "Settings → Catalyst → Crystals" in rights.sentence(lab, ("catalyst",))
    assert "Settings → Apps → this app → Crystals" in rights.sentence(lab, rights.grant_of(uuid7()))
    assert "Settings" not in rights.sentence(lab, ("codex",), server="read")       # not the person's to open


# --- who asks, and who goes round ---

def _callers(name: str) -> set[str]:
    """file:function of every use of rights.<name> in the package (the function of the module, not one inside it)."""
    root, found = Path(amemo.__file__).parent, set()
    for path in root.rglob("*.py"):
        for part in ast.parse(path.read_text(encoding="utf-8")).body:
            if any(isinstance(node, ast.Attribute) and node.attr == name and isinstance(node.value, ast.Name)
                   and node.value.id == "rights" for node in ast.walk(part)):
                found.add(f"{path.relative_to(root).as_posix()}:{getattr(part, 'name', '(module)')}")
    return found


def test_only_the_persons_own_press_and_the_exchange_go_round_the_right():
    """A new caller here needs a reason: pressed — the person pressed a button inside a step of an agent; exchanging —
    an exchange with a server brings and sends what is due, for nobody; lost_first — texts the server already had and
    lost go back to it before an edit of the person."""
    assert _callers("exchanging") == {"sync.py:exchange", "sync.py:lost_first", "api.py:_catch_up"}
    assert _callers("pressed") == {"agents/grouping.py:create", "agents/memory.py:write",
                                   "catalyst/dialogue.py:confirm", "service/http_catalyst_memory.py:change"}


# What holds an agent that only reads a crystal, for each function of amemo/api.py that writes (the list and the search
# for new ones are those of tests/test_cloud_actions.py). Whatever is not named here is done only by a person.
ASKS = {"submit", "record_folder", "records_folder", "review_resolve"}             # rights.* before the first write
TAKES = {"review_claim", "review_release"}                       # only an item of a record the agent may change
RUNS = {"link_propose", "link_review_claim", "link_review_resolve", "link_review_release", "enrich_propose",
        "enrich_review", "enrich_queue", "duplicate_propose", "keeper_note", "keeper_lesson"}   # a run of Catalyst
FREE = {"crystal_news", "object_mark", "object_upload", "object_upload_begin", "upload_finish", "ontology_upload",
        "task_create"}                                           # files, tasks and reading: no record of a crystal
BELOW = {"review_enqueue", "migration_start", "migration_run"}                 # refused to an agent one call deeper
PERSON = ("_person_crystals(", "_merge_person(", "_person_only(", "_owner(", 'startswith("person:")')


def test_every_writing_function_of_the_api_has_a_decision_about_rights():
    source = Path(api.__file__).read_text(encoding="utf-8")
    code = {node.name: ast.get_source_segment(source, node) for node in ast.parse(source).body
            if isinstance(node, ast.FunctionDef)}
    for name in ASKS:
        assert any(ask in code[name] for ask in ("rights.require", "_may_write(", "_move_folder(")), name
    for name in RUNS:
        assert "principal" in code[name], name
    undecided = [name for name in sorted(CLOUD.keys() - ASKS - TAKES - RUNS - FREE - BELOW)
                 if not any(only in code[name] for only in PERSON)]
    assert not undecided, f"say what holds an agent that only reads the crystal: {undecided}"


def test_every_pool_forgets_the_limit_of_a_call():
    for path in ("service/app.py", "service/mcp.py"):
        source = (Path(amemo.__file__).parent / path).read_text(encoding="utf-8")
        assert source.count("ConnectionPool(settings") == source.count("reset=rights.forget") == 1
