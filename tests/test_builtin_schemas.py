"""The built-in schemas «Исследование» and «Проект» through the routes the app uses."""

from amemo import crystals
from ontology_support import uploaded


def person(client):
    assert client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).json()["agent"] == "person:ann"
    return client


def apply_builtin(client, home, name):
    root = f"/api/v1/crystals/{home}/ontology"
    preview = client.post(root + "/preview", json={"builtin": name})
    assert preview.status_code == 200, preview.text
    assert preview.json()["preview"], preview.json()["conflicts"]
    applied = client.post(root + "/apply", json={"preview": preview.json()["preview"]})
    assert applied.status_code == 200, applied.text
    return preview.json()


def kinds_of(client, home):
    return {row["code"] for row in client.get("/api/v1/vocab/kind", params={"crystal": home}).json()}


def record(kind, label, ref="@n0", **extra):
    return {"target": "atom", "payload": {"ref": ref, "kind": kind, "basis": "author", "label": {"ru": label},
                                          "summary_plain": {"ru": label}, **extra}}


def submit(client, proposals, links=(), crystal=None):
    body = {"proposals": proposals, "links": list(links), **({"crystal": crystal} if crystal else {})}
    reply = client.post("/api/v1/submit", json=body)
    assert reply.status_code == 200, reply.text
    body = reply.json()
    issues = [i for i in (body.get("report") or {}).get("issues") or [] if i.get("severity") == "violation"]
    assert body["complete"] and not issues, issues
    return body


def test_experiment_keeps_about_and_links(serve, pg):
    client = person(serve())
    home = str(crystals.main_id(pg))
    apply_builtin(client, home, "research")
    hypothesis = submit(client, [record("hypothesis", "Клей держит на морозе")], crystal=home)["records"][0]["ref"]
    other = submit(client, [record("note", "Заметка о клее")], crystal=home)["records"][0]["ref"]
    # «О чём», a [[link]] (see_also) and the recommended link, all in one record
    saved = submit(
        client,
        [record("experiment", "Опыт при −20 °C", about=[other])],
        [{"src": "@n0", "dst": other, "rel": "see_also"}, {"src": "@n0", "dst": hypothesis, "rel": "tests_hypothesis"}],
        crystal=home,
    )
    experiment = saved["records"][0]["ref"]
    # a link from another record to the experiment (see_also is symmetric)
    submit(client, [record("note", "Ещё заметка")], [{"src": "@n0", "dst": experiment, "rel": "see_also"}], crystal=home)
    # without the recommended link it is a hint, not a refusal
    alone = submit(client, [record("experiment", "Опыт без гипотезы")], crystal=home)
    assert alone["records"][0]["ref"]


def test_builtin_kinds_have_russian_names(serve, pg):
    client = person(serve())
    home = str(crystals.main_id(pg))
    apply_builtin(client, home, "project")
    rows = client.get("/api/v1/vocab/kind", params={"crystal": home}).json()
    names = {row["code"]: row["label"] for row in rows}
    assert names["milestone"]["ru"] == "Веха" and names["deliverable"]["ru"] == "Результат"


def test_builtin_joins_own_kinds(serve, pg):
    from amemo.ontology import artifact
    from amemo.ontology.lock import encode, make_lock
    from test_crystal_ontology import install

    client = person(serve())
    home = crystals.main_id(pg)
    version = artifact.core().version
    own = {"format": "amemo.ontology/1", "id": "own", "version": version, "core": version, "templates": [],
           "concepts": [{"scheme": "kind", "code": "sample", "family": "work", "label": {"ru": "Образец"}}]}
    raw = encode(own)
    pin = make_lock(own, raw, {"kind": "local", "path": "ontology.json"})
    install(pg, home, {"lock": encode(pin).decode(), "artifact": raw.decode()})
    joined = apply_builtin(client, str(home), "research")
    assert joined["diff"]["removed"] == [] and not joined["conflicts"]
    assert "concept.kind.hypothesis" in joined["diff"]["added"]
    codes = {row["code"] for row in client.get("/api/v1/vocab/kind", params={"crystal": str(home)}).json()}
    assert {"sample", "hypothesis", "experiment"} <= codes


def test_adding_the_library_keeps_the_research_kinds(serve, pg):
    """An own kind is in the crystal as soon as it is saved. Once a file of a schema took it out, «Добавить в кристалл»
    brings it back: the kinds of «Исследование» and their records stay, nothing is removed."""
    from amemo import mine
    from amemo.ontology import registry
    from test_crystal_ontology import install

    client = person(serve())
    home = str(crystals.main_id(pg))
    apply_builtin(client, home, "research")
    submit(client, [record("hypothesis", "Клей держит на морозе")], crystal=home)
    mine.put(pg, "log_entry", {"target": "atom", "family": "work", "label": {"ru": "Запись журнала"},
                               "form": [], "body": "wanted", "widgets": []}, agent="person:ann")
    assert "log_entry" in kinds_of(client, home)
    doc = registry.document(pg, registry.state(pg, home)["digest"])
    install(pg, home, uploaded({**doc, **{part: [d for d in doc[part] if d["code"] != "log_entry"]
                                          for part in ("concepts", "templates")}}))
    assert "log_entry" not in kinds_of(client, home)
    root = f"/api/v1/crystals/{home}/ontology"
    preview = client.post(root + "/preview", json={"library": True})
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["diff"]["removed"] == [] and not body["conflicts"] and body["preview"]
    assert "concept.kind.log_entry" in body["diff"]["added"]
    assert client.post(root + "/apply", json={"preview": body["preview"]}).status_code == 200
    assert {"hypothesis", "experiment", "log_entry"} <= kinds_of(client, home)


def test_the_core_keeps_object_and_formula(serve, pg):
    """The core as a chosen schema: the kinds of «Исследование» go, the two that every base has out of the box stay."""
    client = person(serve())
    home = str(crystals.main_id(pg))
    apply_builtin(client, home, "research")
    assert "concept.kind.hypothesis" in apply_builtin(client, home, "core")["diff"]["removed"]
    assert {"note", "object", "formula"} <= kinds_of(client, home)
