"""What Catalyst does at the words of a note is one package of his, the text stays the person's, and one press takes
all of it back (amemo/catalyst/requests_write.py)."""
import uuid

import pytest

from amemo import api, crystals, db, enrichment, folders, sync_docs
from amemo.catalyst import credits, requests_write
from amemo.versions import view
from ontology_support import schema, uploaded
from requests_support import OWNER, Model, head, links, make, named, open_marks, package, read, say, text, write
from test_crystal_ontology import install

NOTE = ("Запас троса двадцать процентов, это Анна сказала. Свяжи с канатной дорогой. "
        "Поставь тег расчёт и положи в папку Расчёты.")
LEFT = "Запас троса двадцать процентов, это Анна сказала."


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    return pg


def acts(note, data):
    return [say("link", "Свяжи с канатной дорогой", to=named(data, "Канатная дорога")),
            say("tag", "Поставь тег расчёт", name="расчёт"),
            say("folder", "положи в папку Расчёты", to=named(data, "Расчёты", "folders", "path")),
            say("person", "Анна", False, to=named(data, "Анна Белова", "people", "name"), name="Анна", sure=True)]


@pytest.fixture
def done(kb, store):
    """(the note after the turn, the road, Anna)"""
    road, anna = make(kb, "project", "Канатная дорога"), make(kb, "person", "Анна Белова")
    folders.create(kb, "Расчёты", agent=OWNER)
    note = write(kb, store, NOTE)
    assert read(kb, Model(acts)) == 1
    return note, road, anna


def test_cutting_a_request_updates_a_title_made_before_colons_were_kept():
    text = "Созвон в 8:00, поставь тег работа."
    title = {"ru": "Созвон в 8 00, поставь тег работа"}
    old = {"body": {"ru": text}, "label": title, "summary_plain": title}
    job = requests_write.Job(uuid.uuid4(), 1, "ru")
    plan = requests_write._Plan(job, uuid.uuid4(), 1, old, uuid.uuid4(), "note", None, old)
    got = requests_write._body(plan, text, "Созвон в 8:00.")
    assert got["label"] == got["summary_plain"] == {"ru": "Созвон в 8:00"}


def test_one_note_one_package(kb, done):
    note, road, anna = done
    n, payload = head(kb, note)
    assert (n, payload["body"]["ru"], payload["tags"], payload["about"]) == (2, LEFT, ["расчёт"], [f"atm:{anna}"])
    assert links(kb, note) == {road}
    assert kb.execute("SELECT folder FROM atom WHERE id = %s", (note,)).fetchone() == ("Расчёты",)
    changeset, told = package(kb, note)
    assert kb.execute("SELECT count(*) FROM changeset WHERE report_format = 'amem.requests/1'").fetchone() == (1,)
    assert [a["do"] for a in told["acts"]] == ["link", "tag", "folder", "person"]
    assert told["was"] == {"folder": None} and "".join(NOTE[a:b] for a, b in told["cut"]) == NOTE[len(LEFT):]
    # the package is his, the text stays the person's: titles and typos are proposed for it as before
    assert kb.execute("SELECT agent LIKE 'model:%%' FROM changeset WHERE id = %s", (changeset,)).fetchone() == (True,)
    assert credits.current(kb, [f"atm:{note}"])[f"atm:{note}"]["writer"] == OWNER
    enrichment._human_head(kb, note)
    # the row of his version says what he did
    assert [(v["who"]["agent"], v.get("did")) for v in view.graph(kb, f"atm:{note}", agent=OWNER)["nodes"]] == \
        [("model:keeper", ["link", "tag", "person", "folder"]), (None, None)]
    # a member of a server sees an ordinary version of his, and not what he was told
    assert sync_docs._changeset_rows(kb, [changeset])[0]["check_report"] is None


def test_one_press_takes_all_of_it_back(kb, done):
    note, road, anna = done
    out = api.revert_changeset(kb, package(kb, note)[0], agent=OWNER)
    n, payload = head(kb, note)
    assert out["restored"] == [f"atm:{note}"] and out["links"] == 1 and out["skipped"] == []
    assert (n, payload["body"]["ru"], payload.get("tags"), payload.get("about")) == (3, NOTE, None, None)
    assert links(kb, note) == set()
    assert kb.execute("SELECT folder FROM atom WHERE id = %s", (note,)).fetchone() == (None,)
    # the words are there again, and nobody obeys them twice
    model = Model(acts)
    assert read(kb, model) == 0 and model.seen == []


def test_the_old_words_stay_unheard_after_a_new_edit(kb, store, done):
    note, road, _anna = done
    api.revert_changeset(kb, package(kb, note)[0], agent=OWNER)
    write(kb, store, f"{NOTE} Купить крюк.", record=note)
    model = Model(lambda n, data: [say("link", "Свяжи с канатной дорогой", to=None, name="дорога")])
    assert read(kb, model) == 1
    assert model.seen[0]["notes"][0]["new"] == ["Купить крюк."]
    assert text(kb, note) == f"{NOTE} Купить крюк." and links(kb, note) == set() and open_marks(kb) == []


def test_a_note_changed_since_stays_whole_and_is_named(kb, store, done):
    note, road, _anna = done
    write(kb, store, f"{LEFT} Купить крюк.", record=note)
    out = api.revert_changeset(kb, package(kb, note)[0], agent=OWNER)
    assert out["skipped"] == [{"ref": f"atm:{note}", "why": "changed_later"}] and out["restored"] == []
    assert text(kb, note) == f"{LEFT} Купить крюк." and links(kb, note) == {road}
    assert kb.execute("SELECT folder FROM atom WHERE id = %s", (note,)).fetchone() == ("Расчёты",)


def test_kind_and_crystal_come_back_too(kb, store):
    work = uuid.UUID(crystals.create(kb, "Работа", agent=OWNER)["id"])
    note = write(kb, store, "Какой запас у троса? Запиши как вопрос. Перенеси в кристалл Работа.")
    home = kb.execute("SELECT crystal FROM atom WHERE id = %s", (note,)).fetchone()[0]
    assert read(kb, Model(lambda n, data: [
        say("kind", "Запиши как вопрос", to=named(data, "вопрос", "kinds", "name")),
        say("crystal", "Перенеси в кристалл Работа", to=named(data, "Работа", "crystals", "name"))])) == 1
    where = "SELECT a.kind, a.crystal, p.kind FROM atom a LEFT JOIN kind_pin p ON p.atom_id = a.id WHERE a.id = %s"
    assert text(kb, note) == "Какой запас у троса?"
    assert kb.execute(where, (note,)).fetchone() == ("question", work, "question")
    api.revert_changeset(kb, package(kb, note)[0], agent=OWNER)
    assert kb.execute(where, (note,)).fetchone() == ("note", home, None)


def test_a_crystal_that_lacks_the_kind_is_left_out_and_the_other_words_are_done(kb, store):
    crystals.create(kb, "Работа", agent=OWNER)
    note = write(kb, store, "Крюк на мачте ржавый. Запиши как обход. Перенеси в кристалл Работа.")
    home = kb.execute("SELECT crystal FROM atom WHERE id = %s", (note,)).fetchone()[0]
    doc = schema(kb, home)
    doc["concepts"].append({"scheme": "kind", "code": "round", "family": "work", "label": {"ru": "обход"}})
    install(kb, home, uploaded(doc))
    assert read(kb, Model(lambda n, data: [
        say("kind", "Запиши как обход", to=named(data, "обход", "kinds", "name")),
        say("crystal", "Перенеси в кристалл Работа", to=named(data, "Работа", "crystals", "name"))])) == 1
    assert "Перенеси в кристалл Работа" in text(kb, note) and "Запиши" not in text(kb, note)
    assert kb.execute("SELECT kind, crystal FROM atom WHERE id = %s", (note,)).fetchone() == ("round", home)


def test_a_link_he_was_denied_before_is_made_when_asked(kb, store):
    from amemo import link_review
    road, note = make(kb, "project", "Канатная дорога"), write(kb, store, "Менять трос весной.")
    link_review.withdraw(kb, owner=OWNER, rel="see_also", src=f"atm:{note}", dst=f"atm:{road}", reason="нет")
    write(kb, store, "Менять трос весной. Свяжи с канатной дорогой.", record=note)
    model = Model(lambda n, data: [say("link", "Свяжи с канатной дорогой", to=named(data, "Канатная дорога"))])
    assert read(kb, model) == 1
    assert links(kb, note) == {road} and text(kb, note) == "Менять трос весной."
    # the title came from the first words and follows them
    assert head(kb, note)[1]["label"]["ru"] == "Менять трос весной"
