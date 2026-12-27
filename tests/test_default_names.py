"""Default names of the own crystals follow the language of the screen: an English install sees «Main», «Inbox», «From
agents» and «Catalyst»; a name the person changed, a name taken by another crystal and a cloud copy stay; nothing goes
into the journal of the person's changes."""
import pytest

from amemo import crystals, db
from amemo.catalyst import destinations

OWNER = "person:ann"


# --- no database ---

def test_both_languages_name_the_main_crystal_and_the_three_destinations():
    assert set(crystals.DEFAULT_NAMES) == {"main", *destinations.NAMES}
    assert all(set(v) == {"ru", "en"} for v in crystals.DEFAULT_NAMES.values())
    assert destinations.NAMES == {p: crystals.DEFAULT_NAMES[p]["ru"] for p in destinations.NAMES}


# --- a database ---

def _names(pg) -> dict:
    roles = destinations.assignments(pg, OWNER)
    out = {p: crystals.get(pg, c)["name"] for p, c in roles.items()}
    out["main"] = crystals.get(pg, crystals.main_id(pg))["name"]
    return out


def test_english_renames_only_the_default_names_and_back(pg):
    db.prepare(pg, owner=OWNER)
    pg.execute("UPDATE crystal SET name = 'Основной' WHERE id = %s", (crystals.main_id(pg),))
    roles = destinations.assignments(pg, OWNER)
    crystals.rename(pg, roles["inbox"], "Мои заметки", agent=OWNER)
    journal = pg.execute("SELECT count(*) FROM crystal_log").fetchone()[0] \
        if pg.execute("SELECT to_regclass('crystal_log')").fetchone()[0] else None
    renamed = crystals.default_names(pg, "en", OWNER)
    assert {r["to"] for r in renamed} == {"Main", "From agents", "Catalyst"}
    assert _names(pg) == {"main": "Main", "inbox": "Мои заметки", "agent_inbox": "From agents", "catalyst": "Catalyst"}
    if journal is not None:
        assert pg.execute("SELECT count(*) FROM crystal_log").fetchone()[0] == journal
    assert crystals.default_names(pg, "en", OWNER) == []
    crystals.default_names(pg, "ru", OWNER)
    assert _names(pg)["agent_inbox"] == "От агентов" and _names(pg)["main"] == "Основной"


def test_a_numbered_default_follows_and_a_taken_name_stays(pg):
    db.prepare(pg, owner=OWNER)
    roles = destinations.assignments(pg, OWNER)
    pg.execute("UPDATE crystal SET name = 'От агентов (2)' WHERE id = %s", (roles["agent_inbox"],))
    crystals.create(pg, "Catalyst", agent=OWNER)
    crystals.default_names(pg, "en", OWNER)
    names = _names(pg)
    assert names["agent_inbox"] == "From agents (2)" and names["catalyst"] == "Каталист"


@pytest.mark.parametrize("lang,old,new", [("ru", "От AI", "От агентов"), ("en", "От AI (3)", "From agents (3)"),
                                          ("en", "From AI", "From agents")])
def test_the_default_name_of_an_earlier_version_follows_the_new_word(pg, lang, old, new):
    db.prepare(pg, owner=OWNER)
    pg.execute("UPDATE crystal SET name = %s WHERE id = %s", (old, destinations.assignments(pg, OWNER)["agent_inbox"]))
    crystals.default_names(pg, lang, OWNER)
    assert _names(pg)["agent_inbox"] == new
    assert crystals.default_names(pg, lang, OWNER) == []


def test_a_cloud_copy_and_another_language_are_left_alone(pg):
    db.prepare(pg, owner=OWNER)
    pg.execute("UPDATE crystal SET name = 'Основной', mirror = '{\"url\": \"https://team.example\"}'::jsonb "
               "WHERE id = %s", (crystals.main_id(pg),))
    crystals.default_names(pg, "en", OWNER)
    assert crystals.get(pg, crystals.main_id(pg))["name"] == "Основной"
    with pytest.raises(crystals.CrystalError):
        crystals.default_names(pg, "de", OWNER)


def test_read6_a_crystal_the_person_named_keeps_its_name_even_with_a_default_word(pg):
    db.prepare(pg, owner=OWNER)
    roles = destinations.assignments(pg, OWNER)
    crystals.rename(pg, roles["inbox"], "Inbox", agent=OWNER)       # a Russian screen, an English name by choice
    crystals.default_names(pg, "ru", OWNER)
    assert _names(pg)["inbox"] == "Inbox"
