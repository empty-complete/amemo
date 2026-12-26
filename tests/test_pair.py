"""«Добавить компьютер» (net-10; spec «Доступ», «Второй компьютер»): the link of the first computer carries a device
invitation of every connected crystal and only them; a crystal without a connection goes in without a code; the
second computer joins every crystal and answers with one row each, a refusal of one does not stop the others."""
import base64
import json
import uuid

import pytest

from amemo import identity, ids, pair, remote

pytest_plugins = ["test_service_write"]       # фикстура kb

PERSON = "person:ann"


def _link(doc: dict) -> str:
    return "amemo-add:" + base64.urlsafe_b64encode(json.dumps(doc).encode()).decode().rstrip("=")


# --- no database ---

def test_a_link_is_read_inside_a_message_and_anything_else_is_bad_link():
    doc = {"v": 1, "uid": str(uuid.uuid4()), "name": "Анна",
           "crystals": [{"url": "https://a.example", "crystal": str(uuid.uuid4()), "name": "Лаб", "code": "c"}]}
    assert pair.decode(f"вот ссылка: {_link(doc)} — вставь")["name"] == "Анна"
    for bad in ("https://a.example/join#c", "amemo-add:", "amemo-add:!!!", _link({**doc, "v": 2}),
                _link({**doc, "crystals": []}), _link({**doc, "crystals": doc["crystals"] * 21}),
                "amemo-add:" + "A" * 9000):
        with pytest.raises(pair.PairError) as e:
            pair.decode(bad)
        assert e.value.code == "bad_link"


# --- a database ---

def _remote(kb, name: str, url: str, token: str = "t"):
    crystal = ids.uuid7()
    kb.execute("INSERT INTO crystal (id, name) VALUES (%s, %s)", (crystal, name))
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, state) VALUES "
               "(%s, %s, %s, %s, %s, 'member', 'connected')", (ids.uuid7(), name, url, token, crystal))
    return crystal


def test_the_link_holds_a_device_invitation_of_each_crystal_and_no_code_without_a_connection(kb, monkeypatch):
    lab = _remote(kb, "lab", "https://lab.example", "tok-lab")
    kitchen = _remote(kb, "kitchen", "https://kitchen.example", "tok-kitchen")
    asked = []

    def answer(method, url, *, body=None, token=None, opener=None, **kw):
        asked.append((method, url, token, body))
        if url.startswith("https://kitchen.example"):
            raise remote.RemoteError("no connection", code="unreachable", status=503)
        return {"code": "code-lab"}

    monkeypatch.setattr(remote, "_request", answer)
    made = pair.make(kb, agent=PERSON)
    me = identity.show(kb, PERSON)
    assert [(m, u, t) for m, u, t, _ in asked] == [("POST", "https://kitchen.example/api/v1/team/invitations",
                                                    "tok-kitchen"),
                                                   ("POST", "https://lab.example/api/v1/team/invitations", "tok-lab")]
    assert all(b == {"member": me["uid"], "hours": 24} for *_, b in asked)
    assert {c["crystal"]: c["state"] for c in made["crystals"]} == {str(lab): "ready", str(kitchen): "unreachable"}
    doc = pair.decode(made["link"])
    assert doc["uid"] == me["uid"]
    assert {c["crystal"]: c.get("code") for c in doc["crystals"]} == {str(lab): "code-lab", str(kitchen): None}


def test_nothing_connected_gives_no_link(kb):
    with pytest.raises(pair.PairError) as e:
        pair.make(kb, agent=PERSON)
    assert e.value.code == "nothing_connected"


def test_the_second_computer_joins_each_crystal_and_one_refusal_does_not_stop_the_others(kb):
    here = _remote(kb, "here", "https://here.example")
    crystals = [{"url": "https://a.example", "crystal": str(uuid.uuid4()), "name": "A", "code": "ca"},
                {"url": "https://b.example", "crystal": str(uuid.uuid4()), "name": "B", "code": "cb"},
                {"url": "https://c.example", "crystal": str(uuid.uuid4()), "name": "C"},
                {"url": "https://here.example", "crystal": str(here), "name": "H", "code": "ch"}]
    joined = []

    def one(url, code):
        joined.append(code)
        if url == "https://b.example":
            raise remote.RemoteError("spent", code="invitation_invalid", status=403)
        return {"name": url.split("//")[1].split(".")[0]}

    me = identity.show(kb, PERSON)
    done = pair.connect(kb, _link({"v": 1, "uid": me["uid"], "name": "Анна Новая", "crystals": crystals}),
                        agent=PERSON, connect_one=one)
    assert joined == ["ca", "cb"]
    assert [r["state"] for r in done["crystals"]] == ["connected", "refused", "waits", "connected"]
    assert done["remotes"] == ["a"]
    assert identity.show(kb, PERSON)["name"] == "Анна Новая"      # the uid of the link is this one: its name too
