"""The three-text merge (amemo/versions/merge.py): a place to choose only where both sides changed one part after the
base; sets never ask; texts by units; the same three texts give the same version key on any computer."""
import copy
import random

import pytest

from amemo import model_v1
from amemo.ids import uuid7
from amemo.versions import content, merge


def body(text="один\nдва\nтри", **extra) -> dict:
    return {"kind": "note", "label": {"ru": "Запись"}, "body": {"ru": text}, **extra}


def test_every_schema_field_has_a_rule():
    assert set(merge.RULES) == set(model_v1.AtomPayload.model_fields)
    assert set(merge.SCOPE_RULES) == set(model_v1.Scope.model_fields)
    assert set(merge.CONTENT_RULES) == set(model_v1.Content.model_fields)
    assert set(merge.RULES.values()) <= {"drop", "own", "single", "lang", "text", "set", "content", "map", "scope"}
    for field in ("key", "provenance", "confidence"):
        assert merge.RULES[field] == "own"


def test_one_side_changed_takes_that_change():
    base = body()
    cloud = body(text="один\nдва\nтри\nчетыре", kind="norm", label={"ru": "Новое", "en": "New"})
    out = merge.merge3(base, base, cloud)
    assert out.done and out.body == {k: v for k, v in cloud.items()}
    assert merge.merge3(base, cloud, base).body == cloud


def test_a_removed_tag_stays_removed():
    base, own, cloud = body(tags=["a", "b"]), body(tags=["a"]), body(tags=["a", "b", "c"])
    out = merge.merge3(base, own, cloud)
    assert out.done and out.body["tags"] == ["a", "c"]
    assert merge.merge3(base, cloud, own).body["tags"] == ["a", "c"]


def test_both_add_a_line_at_one_point_both_are_kept_cloud_first():
    base = body("x\ny")
    out = merge.merge3(base, body("x\ny\nмоё"), body("x\ny\nоблачное"))
    assert out.done and out.body["body"]["ru"] == "x\ny\nоблачное\nмоё"
    assert out.both_added == ["body.ru@2"]


def test_two_list_items_edited_are_no_conflict():
    base = body("- [ ] хлеб\n- [ ] молоко\n- [ ] сыр")
    out = merge.merge3(base, body("- [x] хлеб\n- [ ] молоко\n- [ ] сыр"), body("- [ ] хлеб\n- [x] молоко\n- [ ] сыр"))
    assert out.done and out.body["body"]["ru"] == "- [x] хлеб\n- [x] молоко\n- [ ] сыр"
    far = merge.merge3(base, body("- [x] хлеб\n- [ ] молоко\n- [ ] сыр"), body("- [ ] хлеб\n- [ ] молоко\n- [x] сыр"))
    assert far.done and far.body["body"]["ru"] == "- [x] хлеб\n- [ ] молоко\n- [x] сыр"


def test_the_same_line_changed_by_both_is_one_place():
    base, own, cloud = body(), body("один\nДВА\nтри"), body("один\ndva\nтри")
    out = merge.merge3(base, own, cloud)
    assert not out.done and [p.path for p in out.places] == ["body.ru@1-2"]
    place = out.places[0]
    assert (place.base, place.own, place.cloud, place.preset, place.text) == ("два", "ДВА", "dva", None, True)
    assert out.body["body"]["ru"] == "один\nДВА\nтри"            # own stays there until it is chosen
    for pick, text in (("own", "один\nДВА\nтри"), ("cloud", "один\ndva\nтри"), ("both", "один\ndva\nДВА\nтри"),
                       ({"write": "два!"}, "один\nдва!\nтри")):
        chosen = merge.merge3(base, own, cloud, choices={"body.ru@1-2": pick})
        assert chosen.done and chosen.body["body"]["ru"] == text and chosen.chosen == {"body.ru@1-2": pick}


def test_removed_on_one_side_and_changed_on_the_other_is_a_place():
    out = merge.merge3(body(), body("один\nтри"), body("один\nдва!\nтри"))
    assert [p.path for p in out.places] == ["body.ru@1-2"]
    assert out.places[0].own == ""


def test_both_made_the_same_change_takes_it_once():
    out = merge.merge3(body(), body("один\nДВА\nтри\nконец"), body("один\nДВА\nтри\nконец"))
    assert out.done and out.body["body"]["ru"] == "один\nДВА\nтри\nконец" and not out.both_added


def test_a_code_block_is_one_unit():
    text = "до\n```\nx = 1\ny = 2\n```\nпосле"
    assert merge.units(text) == ["до", "```\nx = 1\ny = 2\n```", "после"]
    out = merge.merge3(body(text), body(text.replace("x = 1", "x = 10")), body(text.replace("y = 2", "y = 20")))
    assert [p.path for p in out.places] == ["body.ru@1-2"]


def test_blank_lines_belong_to_the_unit_above():
    assert merge.units("a\n\nb\n\n\nc") == ["a\n", "b\n\n", "c"]
    assert merge.units("\n\na") == ["\n", "a"]
    out = merge.merge3(body("a\n\nb"), body("a\n\nb\n\nмоё"), body("A\n\nb"))
    assert out.done and out.body["body"]["ru"] == "A\n\nb\n\nмоё"


def test_units_join_back_to_the_text():
    rng = random.Random(7)
    pieces = ["a", "", " ", "```", "~~~~", "code", "  b", "- [ ] c"]
    for _ in range(500):
        text = "\n".join(rng.choice(pieces) for _ in range(rng.randint(0, 12)))
        assert "\n".join(merge.units(text)) == text


def test_a_renamed_tag_and_an_edited_paragraph_are_no_conflict():
    base = body("#старый первый\nвторой #старый", tags=["старый"])
    own = body("#новый первый\nвторой #новый", tags=["новый"])
    cloud = body("#старый первый\nвторой #старый и ещё", tags=["старый"])
    plain = merge.merge3(base, own, cloud)
    assert not plain.done
    out = merge.merge3(base, own, cloud, renames_own=[("старый", "новый")])
    assert out.done and out.body["body"]["ru"] == "#новый первый\nвторой #новый и ещё"
    assert out.body["tags"] == ["новый"]


def test_no_base_takes_nothing_silently():
    own = body("моё", tags=["a"], kind="note")
    cloud = body("облачное", tags=["b"], kind="norm", label={"ru": "Другое"})
    out = merge.merge3(None, own, cloud)
    assert {p.path for p in out.places} == {"kind", "label.ru", "body.ru"}
    assert all(p.preset == "own" and p.base is None for p in out.places)
    assert out.body["tags"] == ["a", "b"]
    assert {k: out.body[k] for k in ("kind", "label", "body")} == {k: own[k] for k in ("kind", "label", "body")}


def test_own_fields_always_stay_own():
    base = body(key="mine.k", confidence=0.4, scope={"visibility": "private", "discipline": "a"})
    own = copy.deepcopy(base)
    cloud = body(key="their.k", confidence=0.9, provenance={"origin_base": str(uuid7())},
                 scope={"visibility": "team", "discipline": "b"})
    out = merge.merge3(base, own, cloud)
    assert out.done
    assert (out.body["key"], out.body["confidence"], out.body.get("provenance")) == ("mine.k", 0.4, None)
    assert out.body["scope"] == {"visibility": "private", "discipline": "b"}


def test_values_are_places_by_property_and_qualifiers():
    at20 = [{"property": "temperature", "amount": 20, "unit": "Cel"}]
    at40 = [{"property": "temperature", "amount": 40, "unit": "Cel"}]
    base = body(content={"values": [{"property": "load", "amount": 1, "qualifiers": at20}]})
    own = body(content={"values": [{"property": "load", "amount": 2, "qualifiers": at20}]})
    cloud = body(content={"values": [{"property": "load", "amount": 1, "qualifiers": at20},
                                     {"property": "load", "amount": 5, "qualifiers": at40}]})
    out = merge.merge3(base, own, cloud)
    assert out.done and [v["amount"] for v in out.body["content"]["values"]] == [2, 5]
    clash = merge.merge3(base, own, body(content={"values": [{"property": "load", "amount": 3, "qualifiers": at20}]}))
    assert [p.path for p in clash.places] == ["content.values[load@temperature=20Cel]"]


def test_a_bad_choice_is_refused_and_an_unused_one_is_reported():
    base, own, cloud = body(kind="a"), body(kind="b"), body(kind="c")
    with pytest.raises(merge.MergeError):
        merge.merge3(base, own, cloud, choices={"kind": "both"})
    out = merge.merge3(base, own, cloud, choices={"kind": "cloud", "label.en": "own"})
    assert out.done and out.body["kind"] == "c" and out.unused == ["label.en"]


# --- the same three texts give the same version key, whoever merges ---

WORDS = ["ветер", "снег", "лёд", "стекло", "рама", "#тег", "#окно", "- [ ] пункт", "- [x] готово", "", "```", "x = 1"]


def _text(rng) -> str:
    return "\n".join(rng.choice(WORDS) for _ in range(rng.randint(0, 10)))


def _edit(rng, b: dict, refs: list[str]) -> dict:
    b = copy.deepcopy(b)
    lines = b.get("body", {}).get("ru", "").split("\n")
    for _ in range(rng.randint(1, 3)):
        step = rng.randrange(7)
        if step == 0 and lines:
            lines[rng.randrange(len(lines))] = rng.choice(WORDS) + rng.choice(["", " ещё", "!"])
        elif step == 1:
            lines.insert(rng.randint(0, len(lines)), rng.choice(WORDS))
        elif step == 2 and lines:
            del lines[rng.randrange(len(lines))]
        elif step == 3:
            b["tags"] = sorted(set(b.get("tags", [])) ^ {rng.choice(["a", "b", "c", "d"])})
        elif step == 4:
            b["label"] = {**b["label"], rng.choice(["ru", "en"]): rng.choice(["Запись", "Заметка", "Note"])}
        elif step == 5:
            b["about"] = sorted(set(b.get("about", [])) ^ {rng.choice(refs)})
        else:
            b["kind"] = rng.choice(["note", "norm", "fact"])
    b["body"] = {"ru": "\n".join(lines)}
    return b


def _shuffled(b: dict, rng) -> dict:
    """The same body as another computer may hold it: sets in another order, fields in another order."""
    out = {}
    for k in reversed(list(b)):
        v = b[k]
        if isinstance(v, list):
            v = list(v)
            rng.shuffle(v)
        out[k] = v
    return out


def _translated(b: dict, ids: dict) -> dict:
    """The same body on a computer where the records have other local ids."""
    return content._ids(b, ids)


def test_merging_the_same_three_texts_gives_one_key_on_every_computer():
    rng = random.Random(20261223)
    shared = [str(uuid7()) for _ in range(3)]
    here = {s: str(uuid7()) for s in shared}                    # shared id → local id, computer 1
    there = {s: str(uuid7()) for s in shared}                   # computer 2
    to_shared_here = {v: k for k, v in here.items()}
    to_shared_there = {v: k for k, v in there.items()}
    refs = [f"atm:{here[s]}" for s in shared]
    local = {here[s]: there[s] for s in shared}                 # computer 1 id → computer 2 id
    for _ in range(400):
        base = {"kind": "note", "label": {"ru": "Запись"}, "body": {"ru": _text(rng)}, "tags": ["a"],
                "about": [refs[0]]}
        own, cloud = _edit(rng, base, refs), _edit(rng, base, refs)
        first = merge.merge3(base, own, cloud)
        picks = {p.path: rng.choice(["own", "cloud", "both"] if p.text else ["own", "cloud"]) for p in first.places}
        one = merge.merge3(base, own, cloud, choices=picks)
        again = merge.merge3(_shuffled(base, rng), _shuffled(own, rng), _shuffled(cloud, rng), choices=picks)
        other = merge.merge3(*(_translated(x, local) for x in (base, own, cloud)), choices=picks)
        assert one.done and again.done and other.done
        key = content.version_key(one.body, ids=to_shared_here)
        assert content.version_key(again.body, ids=to_shared_here) == key
        assert content.version_key(other.body, ids=to_shared_there) == key
        assert [p.path for p in merge.merge3(_shuffled(base, rng), own, cloud).places] == [p.path for p in first.places]


def test_a_place_is_only_where_both_changed():
    rng = random.Random(5)
    refs = [f"atm:{uuid7()}"]
    for _ in range(400):
        base = {"kind": "note", "label": {"ru": "Запись"}, "body": {"ru": _text(rng)}}
        own, cloud = _edit(rng, base, refs), _edit(rng, base, refs)
        for p in merge.merge3(base, own, cloud).places:
            assert not merge._same(p.base, p.own) and not merge._same(p.base, p.cloud), p
            assert not merge._same(p.own, p.cloud), p


def test_sides_that_differ_only_in_blank_lines_made_the_same_change():
    out = merge.merge3(body("один\nдва\nтри"), body("один\nтри"), body("один\n\nтри"))
    assert out.done and out.body["body"]["ru"] == "один\n\nтри"       # the blank line belongs to the line above
    blanked = merge.merge3(body("один\nдва\nтри"), body("один\nтри"), body("один\n \nтри"))
    assert blanked.done and not blanked.places
