"""Правило имени тега и переписывание тега в одной записи (amemo/tags.py): чистые функции, без базы."""
import unicodedata

import pytest

from amemo import tags, titles


def quick(text: str, **extra) -> dict:
    """Тело быстрой заметки: заголовок и «простыми словами» — из текста, как пишет редактор."""
    title = titles.title_of(text)
    return {"kind": "note", "label": {"ru": title}, "summary_plain": {"ru": title}, "body": {"ru": text}, **extra}


def test_tag_is_replaced_once_and_the_rest_keep_their_order():
    assert tags.rewrite({"tags": ["a", "yfxer", "b"]}, "yfxer", "научка")["tags"] == ["a", "научка", "b"]
    assert tags.rewrite({"tags": ["научка", "a", "yfxer"]}, "yfxer", "научка")["tags"] == ["научка", "a"]


def test_hashtag_in_the_text_follows_but_not_in_code_links_and_addresses():
    text = "#yfxer первая\n\nи #YFXER, и `#yfxer`, и [[#yfxer]], и https://x.test/ #yfxer-2 [т](u#yfxer)"
    got = tags.rewrite(quick(text, tags=["yfxer"]), "yfxer", "научка")
    assert got["body"]["ru"] == "#научка первая\n\nи #научка, и `#yfxer`, и [[#yfxer]], и https://x.test/ #yfxer-2 [т](u#yfxer)"
    assert got["label"]["ru"] == "научка первая" and got["summary_plain"]["ru"] == "научка первая"


def test_tag_rename_updates_a_title_made_before_colons_were_kept():
    old = {"ru": "Созвон в 8 00 про смм"}
    p = quick("Созвон в 8:00 про #смм", tags=["смм"], label=old, summary_plain=old)
    got = tags.rewrite(p, "смм", "рекламу")
    assert got["body"] == {"ru": "Созвон в 8:00 про #рекламу"}
    assert got["label"] == got["summary_plain"] == {"ru": "Созвон в 8:00 про рекламу"}


def test_title_written_by_hand_stays():
    p = {**quick("#yfxer первая\n\nтекст", tags=["yfxer"]), "label": {"ru": "Про yfxer"}}
    got = tags.rewrite(p, "yfxer", "научка")
    assert got["label"]["ru"] == "Про yfxer" and got["body"]["ru"].startswith("#научка")


def test_summary_and_description_follow_and_a_plain_string_body_too():
    p = {"tags": ["yfxer"], "summary_plain": {"ru": "#yfxer коротко"}, "description": {"en": "about #yfxer"},
         "body": "#yfxer"}
    got = tags.rewrite(p, "yfxer", "научка")
    assert (got["summary_plain"]["ru"], got["description"]["en"], got["body"]) == \
        ("#научка коротко", "about #научка", "#научка")


def test_decomposed_text_is_not_corrupted():
    typed = unicodedata.normalize("NFD", "#всё и точка")
    got = tags.rewrite({"tags": ["всё"], "body": {"ru": typed}}, "всё", "all")
    assert got["body"]["ru"] == "#all и точка"
    other = unicodedata.normalize("NFD", "#всё2 и точка")
    assert tags.rewrite({"tags": ["всё"], "body": {"ru": other}}, "всё", "all")["body"]["ru"] == other


def test_nested_hashtag_follows_unless_it_is_a_tag_of_its_own():
    assert tags.rewrite({"tags": ["old"], "body": {"en": "#old/sub"}}, "old", "new")["body"]["en"] == "#new/sub"
    both = {"tags": ["old", "old/sub"], "body": {"en": "#old/sub #old"}}
    assert tags.rewrite(both, "old", "new")["body"]["en"] == "#old/sub #new"
    assert tags.rewrite({"tags": ["old/sub"], "body": {"en": "#old/sub"}}, "old/sub", "x")["body"]["en"] == "#x"


def test_other_fields_and_the_input_stay():
    p = {"tags": ["yfxer"], "codes": ["yfxer"], "aliases": ["yfxer"], "body": {"ru": "#yfxer"}}
    got = tags.rewrite(p, "yfxer", "научка")
    assert (got["codes"], got["aliases"]) == (["yfxer"], ["yfxer"]) and p["tags"] == ["yfxer"]


@pytest.mark.parametrize("bad", ["", " ", "#", "12", "a b", "a/b", "a:b", "-_-", "x" * 81])
def test_names_that_are_not_tags(bad):
    assert not tags.valid(tags.clean(bad))


def test_clean_and_fold():
    assert tags.clean("  #Научка ") == "Научка" and tags.clean("#é") == "é"
    assert tags.valid("Научка-2_б") and tags.fold("Научка") == tags.fold("НАУЧКА")
    assert tags.fold("straße") == tags.fold("STRASSE")
