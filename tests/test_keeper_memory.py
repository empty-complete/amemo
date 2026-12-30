"""Author scopes All / Mine / Agents / Keeper (and the older ai) and the keeper's memory (spec
2026-12-10-amemo-ui-polish-design, items 14 and 15): notes the keeper wrote itself are its context in the chat and
the background pass; it writes new ones only while the owner allows it, and never edits the owner's records."""
import json
import os
import uuid

import pytest

from amemo import api, authorship, db, records, rights
from amemo.catalyst import memory_policy, scope
from amemo.agents import chat, memory
from amemo.maintenance import runner, runs
from amemo.records import Item

OWNER, MODEL, KEEPER = "person:ann", "model:claude-code", authorship.KEEPER_AGENT


@pytest.fixture
def kb(pg):
    db.prepare(pg, owner=OWNER)
    return pg


def write(conn, text, agent, kind="note"):
    payload = {"kind": kind, "label": {"en": text}, "summary_plain": {"en": text}, "body": {"en": text}}
    done = records.commit(conn, [Item("atom", payload)], agent=agent)
    return f"atm:{done.revisions[0].record_id}"


def refs(result):
    return {item["ref"] for item in result["items"]}


# --- item 14: author scopes ---

def test_keeper_is_its_own_author_class_and_scope(kb):
    mine = write(kb, "Bracket torque owner note", OWNER)
    agent = write(kb, "Bracket torque agent note", MODEL)
    keeper = write(kb, "Bracket torque keeper note", KEEPER)
    assert authorship.classes(kb, [mine, agent, keeper], OWNER) == {mine: "owner", agent: "agent", keeper: "keeper"}
    search = {scope: refs(api.search(kb, "bracket torque", agent=OWNER, owner=OWNER, author=scope))
              for scope in authorship.SCOPES}
    assert search["all"] == {mine, agent, keeper}
    assert search["mine"] == {mine}
    assert search["agents"] == {agent}
    assert search["keeper"] == {keeper}
    assert search["ai"] == {agent, keeper}                        # the older switch: every model, keeper included
    listed = {scope: refs(api.record_list(kb, author=scope, owner=OWNER)) for scope in ("agents", "keeper", "ai")}
    assert listed == {"agents": {agent}, "keeper": {keeper}, "ai": {agent, keeper}}
    hits = api.search(kb, "bracket torque", agent=OWNER, owner=OWNER)["items"]
    assert {h["ref"]: h["author"] for h in hits}[keeper] == "keeper"
    with pytest.raises(api.BadRequest):
        api.search(kb, "bracket", agent=OWNER, owner=OWNER, author="robots")


def test_graph_roles_accept_the_new_scopes(kb):
    from amemo import recipes

    write(kb, "Lone keeper note", KEEPER)
    for author in ("agents", "keeper", "ai"):
        assert recipes.graph_roles(kb, scope=author, owner=OWNER)["scope"] == author


# --- item 15: memory ---

@pytest.fixture
def scoped(kb):
    with scope.operation(kb, OWNER, service=True):
        yield


def agreement(conn, text):
    return memory.write(conn, None, None, text, owner=OWNER, purpose="agreement", sources=())["ref"]


def test_recall_gives_only_registered_notes_relevant_first_and_bounded(kb, scoped):
    write(kb, "Owner thinks about pumps", OWNER)
    write(kb, "Agent thinks about pumps", MODEL)
    pump = agreement(kb, "Agreed with the owner: pumps are checked monthly")
    for i in range(memory.LIMIT + 3):
        agreement(kb, f"Keeper observation {i} about valves")
    found = memory.recall(kb, "pumps checked monthly", owner=OWNER)
    # the pump agreement is older than the newest notes, so only the search by the question brings it back
    assert pump in [n["ref"] for n in found[:memory.SEARCHED]] and len(found) == memory.LIMIT
    assert len({n["ref"] for n in found}) == len(found)
    assert pump not in [n["ref"] for n in memory.recall(kb, owner=OWNER)]
    assert all("Owner" not in n["label"] and "Agent" not in n["label"] for n in found)
    assert all(set(n) == {"ref", "revision", "label", "note", "purpose"} and len(n["note"]) <= memory.SNIPPET for n in found)


def test_keeper_writes_its_own_note_only_while_allowed(kb, store):
    assert memory.allowed(kb)
    memory_policy.set_consent(kb, OWNER, True, 0)
    with scope.operation(kb, OWNER):
        note = memory.write(kb, store, None, "The owner prefers short titles.", owner=OWNER)
    assert authorship.classes(kb, [note["ref"]], OWNER)[note["ref"]] == "keeper"
    assert note["ref"] in refs(api.record_list(kb, author="keeper", owner=OWNER))
    runs.set_flags(kb, keeper_writes=False)
    with pytest.raises(api.Conflict) as refused:
        memory.write(kb, store, None, "Another note")
    assert refused.value.code == "keeper_writes_off"
    assert len(refs(api.record_list(kb, author="keeper", owner=OWNER))) == 1
    runs.set_flags(kb, keeper_writes=True)
    with pytest.raises(api.BadRequest):
        memory.write(kb, store, None, "<private>pin 1234</private>")


def test_a_keeper_note_uses_the_words_of_an_unavailable_link(kb, store):
    memory_policy.set_consent(kb, OWNER, True, 0)
    with scope.operation(kb, OWNER):
        note = memory.write(kb, store, None, f"Inspect [[atm:{uuid.uuid4()}|the latch]].", owner=OWNER)
    assert note["label"] == "Inspect the latch."
    assert api.record(kb, note["ref"])["payload"]["body"]["en"] == note["label"]


def test_note_tool_needs_the_keepers_own_run(kb, store, scoped):
    memory_policy.set_consent(kb, OWNER, True, 0)
    with pytest.raises(api.RunCredentialRequired):
        api.keeper_note(kb, store, None, principal=None, text="x")
    reviewer = runs.RunPrincipal(run_id=uuid.uuid4(), role="reviewer", agent="model:codex", model=None,
                                 model_source="unknown")
    with pytest.raises(api.Forbidden):
        api.keeper_note(kb, store, None, principal=reviewer, text="x")
    linker = runs.RunPrincipal(run_id=uuid.uuid4(), role="linker", agent="model:claude-code", model=None,
                               model_source="unknown")
    note = api.keeper_note(kb, store, None, principal=linker, owner=OWNER, text="Observation: bracket notes cluster by site.")
    assert authorship.origins(kb, [note["ref"]])[note["ref"]] == KEEPER


def test_background_pass_gets_memory_and_the_write_permission(kb, scoped):
    memory_policy.set_consent(kb, OWNER, True, 0)
    agreement(kb, "Keeper conclusion about bracket torque")
    write(kb, "Bracket torque measured again", OWNER)
    text = runner.keeper_memory(kb, runs.state(kb), OWNER)
    assert "Keeper conclusion about bracket torque" in text and "amemo_keeper_note" in text
    assert "do not call" not in text
    runs.set_flags(kb, keeper_writes=False)
    assert "do not call amemo_keeper_note" in runner.keeper_memory(kb, runs.state(kb), OWNER)


def test_background_linker_prompt_carries_the_memory(kb, scoped):
    from test_maintenance_runner import go

    agreement(kb, "Keeper agreement: tag sensors by room")
    _, spawn, _ = go(kb, owner=OWNER)
    linker = next(c for c in spawn.seen if c["role"] == "linker")
    assert any("Keeper agreement: tag sensors by room" in a for a in linker["argv"])


# --- the chat ---

@pytest.fixture
def connected(kb, tmp_path, monkeypatch):
    from test_agent_chat import PROFILE

    monkeypatch.setenv("PATH", str(tmp_path))
    (tmp_path / "codex").write_text("")
    (tmp_path / "codex").chmod(0o755)
    chat.configure(kb, "linker", PROFILE, os.environ)
    return PROFILE


def ask(kb, profile, question, complete, store):
    return chat.respond(kb, login="test", owner=OWNER, slot="linker", profile=profile, key=uuid.uuid4(),
                        question=question, env=os.environ, complete=complete, store=store)


def test_chat_context_has_the_keepers_memory_and_saves_an_agreement(kb, connected, store, scoped):
    memory_policy.set_consent(kb, OWNER, True, 0)
    agreement(kb, "Agreed: weekly review on Fridays")
    write(kb, "Owner note: Friday is busy", OWNER)
    prompts = []

    def complete(_client, _model, prompt, _env):
        payload = json.loads(prompt.split("\n", 1)[1])
        prompts.append((prompt, payload))
        return json.dumps({"remember": "Agreed: review moves to Mondays", "answer": "Noted, Mondays from now on."})
    turn = ask(kb, connected, "Let's move the weekly review to Mondays, remember that", complete, store)
    prompt, payload = prompts[0]
    assert [n["label"] for n in payload["keeper_memory"]] == ["Agreed: weekly review on Fridays"]
    assert "keeper_memory" in prompt and '"remember"' in prompt
    assert turn["answer"] == "Noted, Mondays from now on."
    (source,) = turn["sources"]
    assert authorship.origins(kb, [source["ref"]])[source["ref"]] == KEEPER
    assert source["ref"] in {n["ref"] for n in memory.recall(kb, owner=OWNER)}


def test_chat_refuses_to_save_when_the_owner_turned_it_off(kb, connected, store):
    runs.set_flags(kb, keeper_writes=False)
    prompts = []

    def complete(_client, _model, prompt, _env):
        prompts.append(prompt)
        return json.dumps({"remember": "Something", "answer": "Okay."})
    turn = ask(kb, connected, "Remember that I like tea", complete, store)
    assert turn["sources"] == [] and turn["answer"] == "Okay."
    assert "turned off by the owner" in prompts[0]
    assert not refs(api.record_list(kb, author="keeper", owner=OWNER))


def test_old_answer_and_new_context_drop_after_revoking_one_of_two_sources(kb, connected, store):
    roles = dict(kb.execute("SELECT purpose, crystal FROM catalyst_destination WHERE owner=%s", (OWNER,)))
    bases = []
    for role, name in (("agent_inbox", "Weather measurements"), ("inbox", "Bike itinerary")):
        result = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": name}, "body": {"en": name}})],
                                agent=OWNER, crystal=roles[role])
        bases.append(result.revisions[0].revision_id)
    memory_policy.set_consent(kb, OWNER, True, 0)
    with scope.operation(kb, OWNER):
        memory.write(kb, store, None, "Cycling on dry Sundays", owner=OWNER, sources=bases)
        turn = ask(kb, connected, "Which days?", lambda *_: "Cycling on dry Sundays", store)
        assert chat.history(kb, "test", "linker", connected, os.environ, turn["thread"], owner=OWNER)["turns"] == [turn]
    rights.choose(kb, OWNER, "catalyst", seen=rights.version(kb, OWNER), crystal=roles["agent_inbox"], mode="deny")
    prompts = []
    def answer(_client, _model, prompt, _env):
        prompts.append(prompt)
        return "I have no observation about that."
    with scope.operation(kb, OWNER):
        [old] = chat.history(kb, "test", "linker", connected, os.environ, turn["thread"], owner=OWNER)["turns"]
        assert old["question"] == "Which days?" and old["answer"] == "" and old["withheld"]
        ask(kb, connected, "What should I remember?", answer, store)
    assert prompts and "Cycling on dry Sundays" not in prompts[0]
