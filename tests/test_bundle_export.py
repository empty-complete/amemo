"""Экспорт подборки amem.bundle/3: отбор, замыкание, части, файлы, пакеты, zip, inspect (спецификация 3c, разд. 4.1–4.2)."""
import hashlib
import json
import os
import zipfile
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from ontology_support import activate_library

from amemo import api, bundle, check, crystals, db, lookup, model_v1, packs, records
from amemo.check import Proposal
from amemo.records import Item
from check_support import atom, entity, source_md, value

PACKS = Path(__file__).with_name("packs")
PERSON = "person:alice"
PARTS = {"atoms.jsonl", "links.jsonl", "objects.jsonl", "sources.jsonl", "concepts.jsonl",
         "splits.jsonl", "molecules.jsonl"}


@pytest.fixture
def world(pg, monkeypatch, store, docs):
    """Проект, стойка с датчиком (part_of), параметр датчика с источником, заметки с тегом shared и без."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(pg)
    r = check.submit(pg, store, docs, [
        Proposal("atom", entity("@p", cls="project")),
        Proposal("atom", entity("@rack", cls="device")),
        Proposal("atom", entity("@s", cls="sensor")),
        Proposal("atom", atom("@m", kind="parameter", about=["@s"], tags=["shared"], scope={"project": "@p"},
                              sources=[source_md("заметка.md", "Масса 3 кг")],
                              content={"values": [value("mass", 3, "kg")]})),
        Proposal("atom", atom("@n", kind="note", body={"ru": "Общая."}, basis="author", tags=["shared"],
                              sources=None)),
        Proposal("atom", atom("@priv", kind="note", body={"ru": "Моё."}, basis="author", tags=["shared"],
                              scope={"visibility": "private"}, sources=None)),
        Proposal("atom", atom("@other", kind="note", body={"ru": "Не в теге."}, basis="author", sources=None)),
    ], links=[{"rel": "part_of", "src": "@s", "dst": "@rack"},
              {"rel": "see_also", "src": "@n", "dst": "@m", "note": {"ru": "связаны"}}], agent=PERSON)
    assert r.state == "approved", r.report
    refs = {rec["label"]: f"atm:{rec['record_id']}" for rec in r.records}
    return pg, refs


def _rows(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def _ids(path: Path) -> set[str]:
    return {row["id"] for row in _rows(path)}


def _id(ref: str) -> str:
    return ref.split(":", 1)[1]


def test_export_by_tag_closes_over_about_and_links(world, tmp_path):
    pg, refs = world
    out = tmp_path / "b"
    m = bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("shared",)), agent=PERSON)
    # private исключён, @other не в теге; объекты @s и @p — по about и scope.project, @rack — нет
    assert _ids(out / "atoms.jsonl") == {_id(refs[r]) for r in ("@m", "@n", "@s", "@p")}
    assert not (out / "entities.jsonl").exists()
    links = _rows(out / "links.jsonl")
    assert [(l["rel"], l["src"], l["dst"]) for l in links] == [("see_also", refs["@n"], refs["@m"])]
    assert links[0]["note"] == {"ru": "связаны"} and links[0]["agent"] == PERSON and links[0]["retired_at"] is None
    assert m["format"] == "amem.bundle/3" and {p["name"] for p in m["packs"]} == {"core", "quantities", "ontology"}
    # ядро с новыми словами названо выпуском, коды которого повторяет: прежний amemo подборку примет
    core = next(p for p in m["packs"] if p["name"] == "core")
    [(version, digest)] = pg.execute("SELECT version, digest FROM pack WHERE name = 'core'").fetchall()
    assert (core["version"], core["digest"]) == packs.SAME_CODES.get(("core", version), (version, digest))
    assert m["counts"] == {"atoms": 4, "links": 1, "objects": 1, "sources": 1,
                           "concepts": 0, "splits": 0, "molecules": 0}
    for name in ("splits.jsonl", "molecules.jsonl"):
        assert (out / name).read_bytes() == b"" and m["parts"][name] == hashlib.sha256(b"").hexdigest()
    assert set(m["parts"]) == PARTS and m["base_id"] == pg.execute(
        "SELECT value FROM meta WHERE key = 'base_id'").fetchone()[0]
    assert m["agent"] == PERSON and m["selection"]["tags"] == ["shared"] and m["with_files"] is False
    model_v1.BundleManifest.model_validate(m)
    assert json.loads((out / "manifest.json").read_text(encoding="utf-8")) == m


def test_record_rows_carry_current_revision_as_is(world, tmp_path):
    pg, refs = world
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(refs=(refs["@m"],)), agent=PERSON)
    [row] = [r for r in _rows(out / "atoms.jsonl") if r["id"] == _id(refs["@m"])]   # и объекты @s, @p замыканием
    current = pg.execute("SELECT id, n, content_hash, payload FROM atom_current WHERE atom_id = %s",
                         (_id(refs["@m"]),)).fetchone()
    rev = row["revision"]
    assert (rev["id"], rev["n"], rev["content_hash"], rev["payload"]) == (str(current[0]), *current[1:])
    assert row["kind"] == "parameter" and row["status"] == "verified" and rev["agent"] == PERSON
    assert rev["review_state"] == "none" and "history" not in row
    [src] = _rows(out / "sources.jsonl")
    assert src["revision_id"] == rev["id"] and src["position"] == 0 and src["verdict"] == "ok"
    [obj] = _rows(out / "objects.jsonl")
    # П10.10: names of folders do not leave in a bundle; the object page here still has them
    assert obj["kind"] == "file" and "logical_paths" not in obj and obj["status"] is None
    assert lookup.get_object(pg, obj["id"])["logical_paths"] == ["заметка.md"]
    assert f"obj:{obj['id']}" == rev["payload"]["sources"][0]["object"]
    model_v1.ObjectRecord.model_validate({k: v for k, v in obj.items() if k != "status"})


def test_export_by_project_includes_part_of_chain(world, tmp_path):
    pg, refs = world
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(project=refs["@p"]), agent=PERSON)
    assert _ids(out / "atoms.jsonl") == {_id(refs[r]) for r in ("@m", "@s", "@p", "@rack")}
    assert {l["rel"] for l in _rows(out / "links.jsonl")} == {"part_of"}


def test_export_by_project_takes_parts_of_project_and_their_atoms(world, tmp_path, store, docs):
    pg, refs = world
    done = records.commit(pg, [Item("atom", entity("@unit", cls="device")),
                               Item("atom", atom("@u", kind="note", about=["@unit"], basis="author", sources=None))],
                          [{"rel": "part_of", "src": "@unit", "dst": refs["@p"]}], agent=PERSON)
    unit, u = (f"atm:{rev.record_id}" for rev in done.revisions)
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(project=refs["@p"]), agent=PERSON)
    assert {_id(refs["@m"]), _id(u), _id(unit)} <= _ids(out / "atoms.jsonl")   # атом о части проекта — тоже его


def test_a_private_object_above_the_project_stays_at_home(world, tmp_path):
    pg, refs = world
    done = records.commit(pg, [Item("atom", entity("@box", cls="device", scope={"visibility": "private"}))],
                          [{"rel": "part_of", "src": refs["@rack"], "dst": "@box"}], agent=PERSON)
    box = str(done.revisions[0].record_id)
    bundle.export(pg, store=None, folder=tmp_path / "b", selection=bundle.Selection(project=refs["@p"]), agent=PERSON)
    ids = _ids(tmp_path / "b" / "atoms.jsonl")
    assert _id(refs["@rack"]) in ids and box not in ids
    bundle.export(pg, store=None, folder=tmp_path / "c", agent=PERSON,
                  selection=bundle.Selection(project=refs["@p"], include_private=True))
    assert box in _ids(tmp_path / "c" / "atoms.jsonl")


def test_crystals_projects_authors_and_tags_mean_the_same_in_the_export_its_count_and_the_list(world, tmp_path):
    """taken — подходят под отбор: их считает count и показывает список; brought — приходят следом по ссылкам."""
    pg, refs = world
    work = str(crystals.create(pg, "Работа", agent=PERSON)["id"])
    done = records.commit(pg, [Item("atom", entity("@q", cls="project")),
                               Item("atom", _note("@qn", about=["@q"], tags=["dx"]))], agent=PERSON, crystal=work)
    q, qn = (f"atm:{r.record_id}" for r in done.revisions)
    [made] = records.commit(pg, [Item("atom", _note("@ai", tags=["shared", "dx"]))], agent="model:claude").revisions
    ai, p, m, n, s, rack = f"atm:{made.record_id}", *(refs[r] for r in ("@p", "@m", "@n", "@s", "@rack"))
    both = {"project": [p, q]}
    for i, (selection, taken, brought, listed) in enumerate((
            ({"crystals": (work,)}, {q, qn}, set(), {"crystal": work}),
            ({"projects": (p, q)}, {p, m, q, qn}, {s, rack}, both),
            ({"project": p, "projects": (q,)}, {p, m, q, qn}, {s, rack}, both),
            ({"authors": ("agents",)}, {ai}, set(), {"author": "agents"}),
            ({"authors": ("mine",), "tags": ("dx",)}, {qn}, {q}, {"author": "mine", "tag": "dx"}),
            ({"authors": ("agents", PERSON), "tags": ("dx",)}, {ai, qn}, {q},
             {"author": ["agents", PERSON], "tag": "dx"}),
            ({"tags": ("shared", "dx")}, {m, n, ai, qn}, {s, p, q}, None),          # any of the tags
            ({"tags": ("shared", "dx"), "tags_mode": "all"}, {ai}, set(), {"tag": ["shared", "dx"]}))):
        chosen = bundle.Selection(**selection)
        assert bundle.count(pg, chosen, owner=PERSON)["records"] == len(taken), selection
        bundle.export(pg, store=None, folder=tmp_path / str(i), selection=chosen, agent=PERSON, owner=PERSON)
        assert _ids(tmp_path / str(i) / "atoms.jsonl") == {_id(ref) for ref in taken | brought}, selection
        if listed:
            page = api.record_list(pg, owner=PERSON, **listed)
            assert {item["ref"] for item in page["items"]} == taken and page["total"] == len(taken), selection


def test_a_count_says_what_a_wider_selection_would_add(world):
    pg, refs = world
    records.set_status(pg, "atom", _id(refs["@n"]), "deprecated", agent=PERSON)
    shared = bundle.Selection(tags=("shared",), statuses=("verified",))
    assert bundle.count(pg, shared) == {"records": 1, "outdated": 1, "private": 1}
    wide = replace(shared, statuses=bundle.DEFAULT_STATUSES, include_private=True)
    assert bundle.count(pg, wide) == {"records": 3, "outdated": 0, "private": 0}
    # кто не владелец базы, о личной записи не узнаёт и по числам
    assert bundle.count(pg, wide, private=False) == {"records": 2, "outdated": 0, "private": 0}


def test_export_private_explicit(world, tmp_path):
    pg, refs = world
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("shared",), include_private=True),
                  agent=PERSON)
    assert _id(refs["@priv"]) in _ids(out / "atoms.jsonl")


def test_selection_by_kind_class_status_since_and_everything(world, tmp_path):
    pg, refs = world
    def atoms(sel, name):
        bundle.export(pg, store=None, folder=tmp_path / name, selection=sel, agent=PERSON)
        return _ids(tmp_path / name / "atoms.jsonl")
    got = atoms(bundle.Selection(kinds=("note",)), "kinds")
    assert got == {_id(refs["@n"]), _id(refs["@other"])}
    got = atoms(bundle.Selection(entity_classes=("device",)), "classes")    # устаревшее имя kinds
    assert got == {_id(refs["@rack"])}                                       # вид не наследуется: sensor — нет
    soon = datetime.now(timezone.utc) + timedelta(hours=1)
    for name, empty in (("status", {"statuses": ("draft",)}), ("since", {"since": soon})):     # здесь всё verified
        with pytest.raises(bundle.BundleError) as e:
            atoms(bundle.Selection(tags=("shared",), **empty), name)
        assert e.value.code == "bundle_empty" and not (tmp_path / name).exists()
    got = atoms(bundle.Selection(), "all")                                      # без условий — вся база без private
    assert got == {_id(refs[r]) for r in ("@m", "@n", "@other", "@p", "@rack", "@s")}


def test_selection_refs_by_key_and_unknown(world, tmp_path):
    pg, refs = world
    done = records.commit(pg, [Item("atom", atom("@k", kind="note", key="note.k", basis="author", sources=None))],
                          agent=PERSON)
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(refs=("atm:note.k", refs["@s"])), agent=PERSON)
    assert _ids(out / "atoms.jsonl") == {str(done.revisions[0].record_id), _id(refs["@s"])}
    with pytest.raises(bundle.BundleError, match="atm:nope: no such record"):
        bundle.export(pg, store=None, folder=tmp_path / "c", selection=bundle.Selection(refs=("atm:nope",)),
                      agent=PERSON)
    assert not (tmp_path / "c").exists()


def test_retired_link_is_exported_with_retired_at(world, tmp_path):
    pg, refs = world
    pg.execute("UPDATE link SET retired_at = created_at, retired_by = changeset_id WHERE rel = 'see_also'")
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("shared",)), agent=PERSON)
    [link] = _rows(out / "links.jsonl")
    assert link["retired_at"] is not None


def test_with_history_keeps_older_revisions(world, tmp_path):
    pg, refs = world
    body = {k: v for k, v in atom(None, kind="note", body={"ru": "Общая, правка."}, basis="author",
                                     tags=["shared"], sources=None).items()}
    records.commit(pg, [Item("atom", body, record_id=_id(refs["@n"]))], agent=PERSON)
    out = tmp_path / "b"
    m = bundle.export(pg, store=None, folder=out, selection=bundle.Selection(refs=(refs["@n"],)), agent=PERSON,
                      with_history=True)
    [row] = _rows(out / "atoms.jsonl")
    assert row["revision"]["n"] == 2 and [h["n"] for h in row["history"]] == [1]
    assert row["history"][0]["payload"]["body"] == {"ru": "Общая."} and row["history"][0]["agent"] == PERSON
    assert m["with_history"] is True


def test_export_with_files_and_inspect(world, tmp_path, store):
    pg, refs = world
    out = tmp_path / "b"
    bundle.export(pg, store=store, folder=out, selection=bundle.Selection(refs=(refs["@m"],)), agent=PERSON,
                  with_files=True)
    [file] = list((out / "objects" / "sha256").iterdir())
    assert hashlib.sha256(file.read_bytes()).hexdigest() == file.name
    [obj] = _rows(out / "objects.jsonl")
    assert obj["versions"][0]["digest"] == f"sha256:{file.name}"
    info = bundle.inspect(out)
    assert info["ok"] is True and info["damaged"] == [] and info["counts"]["atoms"] == 3      # @m, @s, @p
    assert f"objects/sha256/{file.name}" in info["parts"]
    (out / "atoms.jsonl").write_text("{}\n", encoding="utf-8")
    file.write_bytes(b"other")
    info = bundle.inspect(out)
    assert info["ok"] is False and set(info["damaged"]) == {"atoms.jsonl", f"objects/sha256/{file.name}"}
    (out / "links.jsonl").unlink()
    assert "links.jsonl" in bundle.inspect(out)["damaged"]


def test_with_files_needs_store(world, tmp_path):
    pg, refs = world
    with pytest.raises(bundle.BundleError, match="object store"):
        bundle.export(pg, store=None, folder=tmp_path / "b", selection=bundle.Selection(refs=(refs["@m"],)),
                      agent=PERSON, with_files=True)
    assert not (tmp_path / "b").exists()


def test_export_refuses_existing_folder(world, tmp_path):
    pg, _ = world
    (tmp_path / "b").mkdir()
    with pytest.raises(bundle.BundleError, match="already exists"):
        bundle.export(pg, store=None, folder=tmp_path / "b", selection=bundle.Selection(), agent=PERSON)


def test_export_with_packs_checks_digest(world, tmp_path):
    pg, refs = world
    out = tmp_path / "b"
    m = bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("shared",)), agent=PERSON,
                      with_packs=True)
    assert (out / "packs" / "ontology" / "pack.yaml").exists() and (out / "packs" / "core" / "vocab").is_dir()
    assert "packs/ontology/pack.yaml" in m["parts"] and bundle.inspect(out)["ok"] is True
    pg.execute("UPDATE pack SET digest = 'deadbeef' WHERE name = 'ontology'")
    with pytest.raises(bundle.BundleError, match="the digest of the pack ontology"):
        bundle.export(pg, store=None, folder=tmp_path / "c", selection=bundle.Selection(tags=("shared",)),
                      agent=PERSON, with_packs=True)
    assert not (tmp_path / "c").exists()


def test_agent_concepts_go_to_concepts_jsonl(world, tmp_path):
    pg, refs = world
    data = {"scheme": "property", "code": "glow", "label": {"ru": "свечение", "en": "glow"}}
    pg.execute("INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES ('property', 'glow', %s, "
               "'agent', now())", (json.dumps(data),))
    records.commit(pg, [Item("atom", atom("@g", kind="parameter", about=[refs["@s"]], tags=["glow"], basis="author",
                                          sources=None, content={"values": [value("glow", 1, "1")]}))],
                   agent=PERSON)
    out = tmp_path / "b"
    m = bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("glow",)), agent=PERSON)
    assert _rows(out / "concepts.jsonl") == [data] and m["counts"]["concepts"] == 1


def test_export_zip(world, tmp_path, store):
    pg, refs = world
    out = tmp_path / "b.zip"
    m = bundle.export(pg, store=store, folder=out, selection=bundle.Selection(tags=("shared",)), agent=PERSON,
                      with_files=True)
    with zipfile.ZipFile(out) as z:
        names = {i.filename: i for i in z.infolist()}
    assert "manifest.json" in names and set(m["parts"]) <= set(names)
    assert all(i.compress_type == zipfile.ZIP_STORED for n, i in names.items() if n.startswith("objects/"))
    info = bundle.inspect(out)
    assert info["ok"] is True and info["counts"]["atoms"] == 4          # @m, @n и объекты @s, @p
    assert [p.name for p in tmp_path.iterdir() if p.name.startswith((".b", "b"))] == ["b.zip"]   # без временных


def test_inspect_rejects_other_format(tmp_path):
    (tmp_path / "b").mkdir()
    (tmp_path / "b" / "manifest.json").write_text(json.dumps({"format": "amem.bundle/2"}), encoding="utf-8")
    with pytest.raises(bundle.BundleError, match="amem.bundle/2"):
        bundle.inspect(tmp_path / "b")
    with pytest.raises(bundle.BundleError, match="manifest.json"):
        bundle.inspect(tmp_path / "nothing")


def _note(ref, **fields):
    return atom(ref, kind="note", basis="author", sources=None, **fields)


def test_closure_takes_atom_refs_and_their_refs(world, tmp_path):
    pg, refs = world
    done = records.commit(pg, [
        Item("atom", _note("@base", about=[refs["@rack"]])),
        Item("atom", _note("@t", body={"ru": "Обозначение массы."})),
        Item("atom", _note("@d", tags=["dx"], derived_from=["@base"])),
        Item("atom", atom("@f", kind="fact", basis="author", sources=None, tags=["dx"],
                          content={"formula": {"latex": "m = \\rho V", "symbols": [{"symbol": "m", "term": "@t"}]}})),
    ], agent=PERSON)
    base, term, derived, formula = (str(r.record_id) for r in done.revisions)
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("dx",)), agent=PERSON)
    # derived_from и term вне отбора, @rack — about атома из замыкания
    assert _ids(out / "atoms.jsonl") == {base, term, derived, formula, _id(refs["@rack"])}


def test_closure_refuses_rejected_and_private_targets(world, tmp_path):
    pg, refs = world
    done = records.commit(pg, [Item("atom", _note("@base")),
                               Item("atom", _note("@d", tags=["dx"], derived_from=["@base", refs["@priv"]]))],
                          agent=PERSON)
    base = done.revisions[0].record_id
    records.set_status(pg, "atom", base, "rejected", agent=PERSON)
    with pytest.raises(bundle.BundleError) as e:
        bundle.export(pg, store=None, folder=tmp_path / "b", selection=bundle.Selection(tags=("dx",)), agent=PERSON)
    assert f"atm:{base} (rejected)" in str(e.value) and f"{refs['@priv']} (private)" in str(e.value)
    assert e.value.code == "bundle_blocked"
    assert {(t["ref"], t["why"]) for t in e.value.details["blocked"]} == {(f"atm:{base}", "rejected"),
                                                                         (refs["@priv"], "private")}
    [held] = e.value.details["records"]
    assert held["ref"] == f"atm:{done.revisions[1].record_id}" and held["why"] == "private" and "(d)" in held["label"]
    assert not (tmp_path / "b").exists()
    records.set_status(pg, "atom", base, "draft", agent=PERSON)
    bundle.export(pg, store=None, folder=tmp_path / "c", selection=bundle.Selection(tags=("dx",), include_private=True),
                  agent=PERSON)
    assert {str(base), _id(refs["@priv"])} <= _ids(tmp_path / "c" / "atoms.jsonl")


def test_leave_out_keeps_at_home_what_leads_to_a_private_record_and_names_it(world, tmp_path):
    pg, refs = world
    done = records.commit(pg, [Item("atom", _note("@mid", derived_from=[refs["@priv"]])),
                               Item("atom", _note("@far", tags=["dx"], derived_from=["@mid"])),
                               Item("atom", _note("@near", tags=["dx"], derived_from=[refs["@priv"]])),
                               Item("atom", _note("@free", tags=["dx"], about=[refs["@rack"]]))], agent=PERSON)
    _, far, near, free = (f"atm:{r.record_id}" for r in done.revisions)
    out = tmp_path / "b"
    made = bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("dx",)), agent=PERSON,
                         leave_out=True)
    # @far ведёт к личной через @mid: обе дома, @mid, которую привела только @far, — тоже
    assert _ids(out / "atoms.jsonl") == {_id(free), _id(refs["@rack"])}
    assert {(r["ref"], r["why"]) for r in made["left"]} == {(far, "private"), (near, "private")}
    assert "left" not in json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    assert bundle.inspect(out)["ok"] is True
    with pytest.raises(bundle.BundleError) as e:                    # не осталось ничего
        bundle.export(pg, store=None, folder=tmp_path / "c", selection=bundle.Selection(refs=(near,)), agent=PERSON,
                      leave_out=True)
    assert e.value.code == "bundle_blocked" and [r["ref"] for r in e.value.details["records"]] == [near]


def test_selection_rejects_string_instead_of_tuple():
    with pytest.raises(bundle.BundleError, match="Selection.tags"):
        bundle.Selection(tags="shared")
    with pytest.raises(bundle.BundleError, match="Selection.refs"):
        bundle.Selection(refs=[1])
    with pytest.raises(bundle.BundleError, match="Selection.authors"):
        bundle.Selection(authors=("all", "mine"))
    with pytest.raises(bundle.BundleError, match="Selection.tags_mode"):
        bundle.Selection(tags_mode="none")


def _counts(pg) -> dict:
    tables = [r[0] for r in pg.execute("SELECT table_name FROM information_schema.tables WHERE table_schema = "
                                       "current_schema() AND table_type = 'BASE TABLE' ORDER BY 1")]
    return {t: pg.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0] for t in tables}


def test_export_changes_nothing_and_is_repeatable(world, tmp_path, store):
    pg, refs = world
    before = _counts(pg)
    sel = bundle.Selection(tags=("shared",))
    a = bundle.export(pg, store=store, folder=tmp_path / "a", selection=sel, agent=PERSON, with_files=True,
                      with_history=True, with_packs=True)
    b = bundle.export(pg, store=store, folder=tmp_path / "b.zip", selection=sel, agent=PERSON, with_files=True,
                      with_history=True, with_packs=True)
    assert _counts(pg) == before
    assert {k: v for k, v in a.items() if k != "created_at"} == {k: v for k, v in b.items() if k != "created_at"}


def test_with_files_a_store_that_is_away_is_bundle_error(world, docs, tmp_path, monkeypatch):
    from amemo import objects
    from amemo.ocfl_store import ObjectStore
    pg, refs = world
    (docs / "заметка.md").unlink()                      # its place is read before the store
    monkeypatch.setattr(objects, "volume_away", lambda *_args: True)
    with pytest.raises(bundle.BundleError, match="is not copied from the store"):
        bundle.export(pg, store=ObjectStore(tmp_path / "empty"), folder=tmp_path / "b",
                      selection=bundle.Selection(refs=(refs["@m"],)), agent=PERSON, with_files=True)
    assert not (tmp_path / "b").exists()


def test_with_files_a_file_that_is_not_here_is_left_out_and_named(world, docs, tmp_path):
    from amemo.ocfl_store import ObjectStore
    pg, refs = world
    (docs / "заметка.md").unlink()
    manifest = bundle.export(pg, store=ObjectStore(tmp_path / "empty"), folder=tmp_path / "b",
                             selection=bundle.Selection(refs=(refs["@m"],)), agent=PERSON, with_files=True)
    assert manifest["warnings"] == ["1 files are not here and are left out: заметка.md v1"]
    assert (manifest["missing_files"], manifest["missing_names"]) == (1, ["заметка.md"])
    assert not list((tmp_path / "b" / "objects" / "sha256").iterdir())


def test_inspect_requires_every_part(world, tmp_path):
    pg, _ = world
    out = tmp_path / "b"
    bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("shared",)), agent=PERSON)
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    del manifest["parts"]["links.jsonl"]
    (out / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    info = bundle.inspect(out)
    assert info["ok"] is False and info["damaged"] == ["links.jsonl"] and info["unexpected"] == ["links.jsonl"]


def _zip(path: Path, members: dict[str, bytes], symlink: str | None = None) -> Path:
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("manifest.json", json.dumps({"format": "amem.bundle/1"}))
        for name, raw in members.items():
            z.writestr(zipfile.ZipInfo(name), raw, compress_type=zipfile.ZIP_DEFLATED)
        if symlink:
            info = zipfile.ZipInfo(symlink)
            info.external_attr = (0o120777 << 16)
            z.writestr(info, "/etc/passwd")
    return path


@pytest.mark.parametrize("name", ["../evil.txt", "/abs.txt", "a\\..\\b.txt", "C:/win.txt"])
def test_zip_with_bad_names_is_refused_before_unpacking(tmp_path, name):
    with pytest.raises(bundle.BundleError, match="not allowed in the archive"):
        bundle.inspect(_zip(tmp_path / "b.zip", {name: b"x"}))
    assert not (tmp_path / "evil.txt").exists()


def test_zip_with_symlink_is_refused(tmp_path):
    with pytest.raises(bundle.BundleError, match="symbolic link"):
        bundle.inspect(_zip(tmp_path / "b.zip", {}, symlink="atoms.jsonl"))


def test_zip_bomb_limits(tmp_path, monkeypatch):
    path = _zip(tmp_path / "b.zip", {"atoms.jsonl": b"\0" * (2 << 20)})          # 2 МиБ нулей: сжатие ~1000:1
    with pytest.raises(bundle.BundleError, match="zip bomb"):
        bundle.inspect(path)
    monkeypatch.setattr(bundle, "MAX_RATIO", 10 ** 6)
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 1 << 20)
    with pytest.raises(bundle.BundleError, match="over the limit"):
        bundle.inspect(path)
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 1 << 30)
    monkeypatch.setattr(bundle, "MAX_MEMBERS", 1)
    with pytest.raises(bundle.BundleError, match="entries in the archive"):
        bundle.inspect(path)


def test_export_with_packs_writes_own_kinds(world, tmp_path, store, docs):
    """Свой вид («Мои виды») едет пакетом packs/mine/, собранным из базы; запись вида в подборке ссылается на него.
    Шаблон вида ссылается на класс sensor пакета ontology — пакет-владелец класса тоже в подборке."""
    from amemo import mine

    pg, refs = world
    mine.put(pg, "weighing", {
        "label": {"ru": "Взвешивание"}, "target": "atom", "family": "source",
        "form": [{"key": "about", "path": "about", "label": {"ru": "Датчик"}, "type": "object",
                  "accepts": {"entity_classes": ["sensor"], "kinds": []}},
                 {"key": "mass", "path": "content.values[property=mass]", "label": {"ru": "Масса"},
                  "type": "quantity", "required": True, "property": "mass"}],
        "body": "wanted", "widgets": ["sources"]}, agent=PERSON)
    activate_library(pg)
    r = check.submit(pg, store, docs, [Proposal("atom", atom("@w", kind="weighing", tags=["weighed"], basis="author",
                                                             sources=None,
                                                             content={"values": [value("mass", 2, "kg")]}))],
                     agent=PERSON)
    assert r.state == "approved", r.report
    out = tmp_path / "b"
    m = bundle.export(pg, store=None, folder=out, selection=bundle.Selection(tags=("weighed",)), agent=PERSON,
                      with_packs=True)
    by_name = {p["name"]: p for p in m["packs"]}
    assert by_name["mine"]["version"] == "0.0.1" and "ontology" in by_name
    for part in ("packs/mine/pack.yaml", "packs/mine/vocab/kind.yaml", "packs/mine/templates/weighing.yaml"):
        assert part in m["parts"], part
    assert [row["kind"] for row in _rows(out / "atoms.jsonl")] == ["weighing"]
    assert [c.code for c, _ in mine.read_pack(out / "packs" / "mine")] == ["weighing"]
    assert bundle.inspect(out)["ok"] is True
    # без with_packs — тот же пакет в манифесте, но без папки
    m2 = bundle.export(pg, store=None, folder=tmp_path / "c", selection=bundle.Selection(tags=("weighed",)),
                       agent=PERSON)
    assert {p["name"] for p in m2["packs"]} >= {"mine", "ontology"} and not (tmp_path / "c" / "packs").exists()


def test_export_is_bundle_v2_without_entities(pg, tmp_path):
    db.prepare(pg)
    rid = records.commit(pg, [Item("atom", {"kind": "project", "label": {"ru": "Альфа"}})],
                         agent=PERSON).revisions[0].record_id
    manifest = bundle.export(pg, store=None, folder=tmp_path / "b",
                             selection=bundle.Selection(refs=(f"ent:{rid}",)), agent=PERSON)
    assert manifest["format"] == "amem.bundle/3"
    assert "entities.jsonl" not in manifest["parts"] and "entities" not in manifest["counts"]
    [row] = _rows(tmp_path / "b" / "atoms.jsonl")
    assert row["id"] == str(rid) and row["kind"] == "project"
