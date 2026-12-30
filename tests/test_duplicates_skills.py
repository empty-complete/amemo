"""Тексты для агентов о дубликатах (план 2026-12-15-amemo-duplicates, задача 13): дословно — по-английски и без
двусмысленности; «не сливать заметки» остаётся, но не запрещает объединять две записи одной вещи."""
import re

from amemo.agents import install

REMEMBER = ("Before you create a person, an organization or another named thing, search for its name with "
            "`amemo_search`\n   and reuse the record you find. A different key does not make a different thing.")
REFUSED = ("- `same_thing` — the batch was refused: a live record of this kind already has this name, here or in "
           "another crystal\n  of the owner. Add what is new to that record, or refer to it, as the message says. Only "
           "if it is a different thing,\n  submit again with `distinct_from` and a reason that says how they differ.")
NOTES = "Do not merge notes about the same thing: name a group as a section"
RECORDS = ("Two records of one named thing (the same person, organization or product) are a duplicate, not a group: "
           "propose them with `amemo_duplicate_propose` and one sentence why, only when you are sure; the service "
           "itself finds records with the same name, and another run of Catalyst decides.")


def test_remember_skill_says_search_before_creating_and_what_same_thing_means():
    text = install.skill_text("amemo-remember")
    assert REMEMBER in text and REFUSED in text


def test_link_skill_keeps_notes_whole_but_not_duplicates():
    text = install.skill_text("amemo-link")
    assert NOTES in text and RECORDS in text
    assert text.index(NOTES) < text.index(RECORDS)


def test_skill_texts_are_english():
    for name in ("amemo-remember", "amemo-link"):
        assert not re.search("[А-Яа-яЁё]", install.skill_text(name)), name
