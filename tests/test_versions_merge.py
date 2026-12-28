"""The three-text merge (amemo/versions/merge.py): a place to choose only where both sides changed one part after the
base; sets never ask; texts by units; the same three texts give the same version key on any computer."""
import collections
import copy
import random

import pytest

from amemo import model_v1
from amemo.ids import uuid7
from amemo.versions import content, merge


def where(result) -> list[str]:
    """The paths of the places without the digest of their values."""
    return [p.path.split("~")[0] for p in result.places]


def body(text="один\nдва\nтри", **extra) -> dict:
    return {"kind": "note", "label": {"ru": "Запись"}, "body": {"ru": text}, **extra}


def test_every_schema_field_has_a_rule():
    assert set(merge.RULES) == set(model_v1.AtomPayload.model_fields)
    assert set(merge.SCOPE_RULES) == set(model_v1.Scope.model_fields)
    assert set(merge.CONTENT_RULES) == set(model_v1.Content.model_fields)
    assert set(merge.RULES.values()) <= {"drop", "own", "single", "lang", "text", "set", "content", "map", "scope",
                                         "bib", "properties"}
    assert {merge.RULES[f] for f in ("bib", "bib_en", "bib_by")} == {"bib"}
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
    assert out.first_both == {"body.ru": len("x\ny\n")}


def pieces(result, name="body.ru") -> list:
    """The text in its order: a plain piece as it is, a place or a taken piece as (whose, what stood, what stands)."""
    known = {p.path: ("open", p.own, p.cloud) for p in result.places}
    known |= {p.path: (p.side, p.base, getattr(p, p.side)) for p in result.taken}
    return [part["text"] if "text" in part else known[part["id"]] for part in result.texts[name]]


def test_what_one_side_wrote_is_named_and_can_be_left_out():
    base = body("один\nдва\nтри\nчетыре")
    own, cloud = body("один\nДВА\nтри\nчетыре"), body("один\nдва\nтри\nпять")
    out = merge.merge3(base, own, cloud, lay=True)
    assert out.done and out.body["body"]["ru"] == "один\nДВА\nтри\nпять"
    assert pieces(out) == ["один", ("own", "два", "ДВА"), "три", ("cloud", "четыре", "пять")]
    left = merge.merge3(base, own, cloud, choices={out.taken[1].path: "own"})
    assert left.done and not left.unused and left.body["body"]["ru"] == "один\nДВА\nтри\nчетыре"
    assert merge.merge3(base, own, cloud).taken == []                # nobody looks: only the text is made


@pytest.mark.parametrize("text, order, without", [
    ("один\nтри", ["один", ("cloud", "два", ""), "три"], "один\nдва\nтри"),          # removed
    ("один\nдва\nновое\nтри", ["один\nдва", ("cloud", "", "новое"), "три"], "один\nдва\nтри"),
])
def test_a_change_of_the_other_side_alone_can_be_left_out(text, order, without):
    out = merge.merge3(body(), body(), body(text), lay=True)
    assert out.body["body"]["ru"] == text and pieces(out) == order
    left = merge.merge3(body(), body(), body(text), choices={out.taken[0].path: "own"})
    assert left.body["body"]["ru"] == without


def test_what_both_added_at_one_point_is_each_ones_own_piece():
    base, own, cloud = body("x\ny"), body("x\ny\nмоё"), body("x\ny\nоблачное")
    out = merge.merge3(base, own, cloud, lay=True)
    assert pieces(out) == ["x\ny", ("cloud", "", "облачное"), ("own", "", "моё")]
    left = merge.merge3(base, own, cloud, choices={out.taken[0].path: "own"})
    assert left.body["body"]["ru"] == "x\ny\nмоё"


@pytest.mark.parametrize("text, wrote", [("один\nДВА\nтри", "ДВА"), ("один\nтри", "")])
def test_a_change_of_the_other_side_beside_ones_own_addition_is_named_too(text, wrote):
    own = body("один\nдва\nмоё\nтри")
    out = merge.merge3(body(), own, body(text), lay=True)
    assert pieces(out) == ["один", ("cloud", "два", wrote), ("own", "", "моё"), "три"]
    left = merge.merge3(body(), own, body(text), choices={out.taken[0].path: "own"})
    assert left.done and left.body["body"]["ru"] == own["body"]["ru"]


def test_a_place_stands_among_the_pieces_also_when_a_side_removed_it():
    out = merge.merge3(body(), body("один\nтри"), body("один\nДВА\nтри"), lay=True)
    assert pieces(out) == ["один", ("open", "", "ДВА"), "три"]


def test_two_list_items_edited_are_no_conflict():
    base = body("- [ ] хлеб\n- [ ] молоко\n- [ ] сыр")
    out = merge.merge3(base, body("- [x] хлеб\n- [ ] молоко\n- [ ] сыр"), body("- [ ] хлеб\n- [x] молоко\n- [ ] сыр"))
    assert out.done and out.body["body"]["ru"] == "- [x] хлеб\n- [x] молоко\n- [ ] сыр"
    far = merge.merge3(base, body("- [x] хлеб\n- [ ] молоко\n- [ ] сыр"), body("- [ ] хлеб\n- [ ] молоко\n- [x] сыр"))
    assert far.done and far.body["body"]["ru"] == "- [x] хлеб\n- [ ] молоко\n- [x] сыр"


def test_words_moved_from_description_into_the_body_are_one_text_on_every_side():
    """An edit by a person writes them into the body (search.one_text), an older app leaves them where they are."""
    base = {"kind": "note", "label": {"ru": "Мост"}, "description": {"ru": "Пролёт\nОпоры"}}
    moved = {"kind": "note", "label": {"ru": "Мост"}, "body": {"ru": "Пролёт 42 м\nОпоры"}}
    out = merge.merge3(base, moved, base | {"tags": ["мост"]})
    assert out.done and out.body == moved | {"tags": ["мост"]}
    new = {"ru": "Пролёт\nОпоры новые"}
    for theirs in (moved | {"body": new}, base | {"description": new}):
        for sides in ((moved, theirs), (theirs, moved)):
            out = merge.merge3(base, *sides)
            assert out.done and out.body == moved | {"body": {"ru": "Пролёт 42 м\nОпоры новые"}}
    # nobody moved anything: the field is merged under its own name
    out = merge.merge3(base, base | {"description": new}, base | {"tags": ["мост"]})
    assert out.done and out.body == base | {"description": new, "tags": ["мост"]}


def test_the_same_line_changed_by_both_is_one_place():
    base, own, cloud = body(), body("один\nДВА\nтри"), body("один\ndva\nтри")
    out = merge.merge3(base, own, cloud)
    assert not out.done and where(out) == ["body.ru@1-2"]
    place = out.places[0]
    assert (place.base, place.own, place.cloud, place.preset, place.text) == ("два", "ДВА", "dva", None, True)
    assert out.body["body"]["ru"] == "один\nДВА\nтри"            # own stays there until it is chosen
    for pick, text in (("own", "один\nДВА\nтри"), ("cloud", "один\ndva\nтри"), ("both", "один\ndva\nДВА\nтри"),
                       ({"write": "два!"}, "один\nдва!\nтри"), ({"write": ""}, "один\nтри")):
        chosen = merge.merge3(base, own, cloud, choices={place.path: pick})
        assert chosen.done and chosen.body["body"]["ru"] == text and chosen.chosen == {place.path: pick}


def test_removed_on_one_side_and_changed_on_the_other_is_a_place():
    out = merge.merge3(body(), body("один\nтри"), body("один\nдва!\nтри"))
    assert where(out) == ["body.ru@1-2"]
    assert out.places[0].own == ""


def test_both_made_the_same_change_takes_it_once():
    out = merge.merge3(body(), body("один\nДВА\nтри\nконец"), body("один\nДВА\nтри\nконец"))
    assert out.done and out.body["body"]["ru"] == "один\nДВА\nтри\nконец" and not out.both_added


def test_a_code_block_is_one_unit():
    text = "до\n```\nx = 1\ny = 2\n```\nпосле"
    assert merge.units(text) == ["до", "```\nx = 1\ny = 2\n```", "после"]
    out = merge.merge3(body(text), body(text.replace("x = 1", "x = 10")), body(text.replace("y = 2", "y = 20")))
    assert where(out) == ["body.ru@1-2"]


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
    assert set(where(out)) == {"kind", "label.ru", "body.ru"}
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
    assert where(clash) == ["content.values[load@temperature=20Cel]"]


def test_a_property_both_changed_is_asked():
    # read-20 live-1: the form of an own kind keeps its fields as qualifiers; both values were written, and the next
    # edit dropped the other person's
    def at(*values):
        return body(qualifiers=[{"property": p, "value_text": v} for p, v in values])
    base = at(("status", "новая"), ("room", "12"))
    out = merge.merge3(base, at(("status", "в работе"), ("room", "12")), at(("status", "готово"), ("room", "14")))
    assert where(out) == ["qualifiers.status"]
    taken = merge.merge3(base, at(("status", "в работе"), ("room", "12")), at(("status", "готово"), ("room", "14")),
                         choices={out.places[0].path: "cloud"})
    assert taken.done and taken.body == at(("status", "готово"), ("room", "14"))
    # one side only: its change, its removal and its addition are taken
    assert merge.merge3(base, at(("room", "12"), ("mark", "М1")), base).body == at(("room", "12"), ("mark", "М1"))
    assert merge.merge3(base, base, at(("room", "12"), ("mark", "М1"))).body == at(("room", "12"), ("mark", "М1"))
    # removed on one side and changed on the other: a question too
    gone = merge.merge3(base, at(("room", "12")), at(("status", "готово"), ("room", "12")))
    assert where(gone) == ["qualifiers.status"]
    assert merge.merge3(base, at(("room", "12")), at(("status", "готово"), ("room", "12")),
                        choices={gone.places[0].path: "own"}).body == at(("room", "12"))


def test_a_property_with_several_values_stays_a_set():
    def zones(*values):
        return body(qualifiers=[{"property": "zone", "value_text": v} for v in values])
    out = merge.merge3(zones("а", "б"), zones("а", "б", "в"), zones("б", "г"))
    assert out.done and out.body == zones("б", "в", "г")
    # without a common past a value only one side has is taken, two different ones are asked
    assert merge.merge3(None, body(), zones("а")).body == zones("а")
    assert where(merge.merge3(None, zones("а"), zones("б"))) == ["qualifiers.zone"]


def test_a_place_of_a_property_shows_its_values():
    from amemo.versions import actions
    sides = [body(qualifiers=[{"property": "status", "value_text": v}]) for v in ("новая", "в работе", "готово")]
    shown = actions._place_json(merge.merge3(*sides).places[0])
    assert (shown["field"], shown["name"], shown["mine"], shown["other"]) == ("qualifiers", "status", "в работе",
                                                                            "готово")
    assert shown["own_text"] is False


def test_a_bad_choice_is_refused_and_an_unused_one_is_reported():
    base, own, cloud = body(kind="a"), body(kind="b"), body(kind="c")
    kind = merge.merge3(base, own, cloud).places[0].path
    with pytest.raises(merge.MergeError):
        merge.merge3(base, own, cloud, choices={kind: "both"})
    out = merge.merge3(base, own, cloud, choices={kind: "cloud", "label.en": "own"})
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
        assert len({p.path for p in first.places}) == len(first.places)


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


# --- the examples of the review of 2026-12-23 (versions-review-1, chapter merge) ---

def test_a_choice_is_bound_to_the_texts_that_were_shown():
    """merge-2: Boris saves main while Anna chooses; her choice must not reach his text."""
    base, main, proposal = body(), body("один\nДВА\nтри"), body("один\ndva\nтри")
    shown = merge.merge3(base, main, proposal)
    choice = {shown.places[0].path: "cloud"}
    assert merge.merge_chosen(base, main, proposal, choices=choice, digest=shown.digest).body["body"]["ru"] \
        == "один\ndva\nтри"
    moved = body("один\nДВА и важное примечание Бориса\nтри")
    with pytest.raises(merge.MergeError) as e:
        merge.merge_chosen(base, moved, proposal, choices=choice, digest=shown.digest)
    assert e.value.code == "version_moved"
    with pytest.raises(merge.MergeError) as e:
        merge.merge_chosen(base, moved, proposal, choices=choice, digest=merge.merge3(base, moved, proposal).digest)
    assert e.value.code == "unknown_choice"
    again = merge.merge3(base, moved, proposal, choices=choice)
    assert not again.done and "Бориса" in again.body["body"]["ru"] and again.unused == list(choice)


def test_values_with_text_qualifiers_are_two_places():
    """merge-3: one choice must not decide two values."""
    corner = [{"property": "zone", "value_text": "угол"}]
    middle = [{"property": "zone", "value_text": "середина"}]

    def values(a, b):
        return body(content={"values": [{"property": "load", "amount": a, "qualifiers": corner},
                                        {"property": "load", "amount": b, "qualifiers": middle}]})
    first = merge.merge3(values(1, 1), values(2, 2), values(3, 3))
    assert where(first) == ["content.values[load@zone=угол]", "content.values[load@zone=середина]"]
    assert len({p.path for p in first.places}) == 2
    out = merge.merge3(values(1, 1), values(2, 2), values(3, 3),
                       choices={first.places[0].path: "own", first.places[1].path: "cloud"})
    assert out.done and [v["amount"] for v in out.body["content"]["values"]] == [2, 3]
    bounds = [{"property": "zone", "lower_bound": 1, "upper_bound": 2}]
    assert merge._value_name({"property": "load", "qualifiers": bounds}) == "load@zone=1..2"


@pytest.mark.parametrize("base,own,cloud,text", [
    ("x", "x\na\na2", "x\na", "x\na\na2"),                     # my proposal accepted, then my next line
    ("x", "x\na", "x\na\nq", "x\na\nq"),                       # accepted, then the colleague's next line
    ("x\ny", "x\nnew\ny", "x\nnew\nY", "x\nnew\nY"),           # the same addition beside a replaced line
    ("x\ny\nz", "x\nY\nz", "x\nY\nZ", "x\nY\nZ"),              # the same edit, and one more only in the cloud
])
def test_what_both_wrote_stays_once(base, own, cloud, text):
    """merge-4: the main flow of the release."""
    out = merge.merge3(body(base), body(own), body(cloud))
    assert out.done and out.body["body"]["ru"] == text and not out.both_added


def test_removed_at_home_and_changed_in_the_cloud_beside_an_addition_is_a_place():
    out = merge.merge3(body("x\ny"), body("x\nnew"), body("x\nnew\nY"))
    assert not out.done


def test_both_renamed_one_tag_to_different_names_keeps_both():
    """merge-6"""
    out = merge.merge3(body("#a x", tags=["a"]), body("#b x", tags=["b"]), body("#c x", tags=["c"]),
                       renames_own=[("a", "b")], renames_cloud=[("a", "c")])
    assert out.done and out.body["tags"] == ["b", "c"] and out.body["body"]["ru"] == "#b x"


@pytest.mark.parametrize("value", [5, None, ["x"], {"a": 1}])
def test_a_written_value_must_fit_its_place(value):
    """merge-7"""
    base, own, cloud = body(), body("один\nДВА\nтри"), body("один\ndva\nтри")
    path = merge.merge3(base, own, cloud).places[0].path
    with pytest.raises(merge.MergeError):
        merge.merge3(base, own, cloud, choices={path: {"write": value}})
    label = merge.merge3(body(), body(label={"ru": "Моё"}), body(label={"ru": "Их"}))
    with pytest.raises(merge.MergeError):
        merge.merge3(body(), body(label={"ru": "Моё"}), body(label={"ru": "Их"}),
                     choices={label.places[0].path: {"write": value if value is not None else ""}})


def test_a_written_value_must_be_a_list_of_values_for_values():
    at = [{"property": "t", "amount": 1}]
    b, o, c = (body(content={"values": [{"property": "load", "amount": a, "qualifiers": at}]}) for a in (1, 2, 3))
    path = merge.merge3(b, o, c).places[0].path
    with pytest.raises(merge.MergeError):
        merge.merge3(b, o, c, choices={path: {"write": {"property": "load", "amount": 9}}})
    out = merge.merge3(b, o, c, choices={path: {"write": [{"property": "load", "amount": 9, "qualifiers": at}]}})
    assert out.done and out.body["content"]["values"][0]["amount"] == 9


def test_what_is_equal_by_the_version_key_is_no_place():
    """merge-8: NFD against NFC, 20.0 against 20, ent: against atm:, a space at the end of a title."""
    import unicodedata
    lines = ["йод", "ёж", "лёд", "иней", "снег"]
    nfd = [unicodedata.normalize("NFD", x) for x in lines]
    base = body("\n".join(nfd))
    own = body("\n".join([nfd[0], unicodedata.normalize("NFD", "ёжик")] + nfd[2:]))
    cloud = body("\n".join(lines[:4] + ["снег идёт"]))
    out = merge.merge3(base, own, cloud)
    assert out.done and unicodedata.normalize("NFC", out.body["body"]["ru"]) == "йод\nёжик\nлёд\nиней\nснег идёт"

    def load(amount, at=None):
        value = {"property": "load", "amount": amount}
        return body(content={"values": [{**value, "qualifiers": at} if at else value]})
    out = merge.merge3(load(20.0), load(25), load(20))
    assert out.done and out.body["content"]["values"][0]["amount"] == 25
    at20, at20f = [{"property": "t", "amount": 20}], [{"property": "t", "amount": 20.0}]
    out = merge.merge3(load(5, at20f), load(1, at20f), load(5, at20))
    assert out.done and [v["amount"] for v in out.body["content"]["values"]] == [1]
    x = str(uuid7())
    out = merge.merge3(body(about=[f"ent:{x}"]), body(), body(about=[f"atm:{x}"]))
    assert out.done and "about" not in out.body
    out = merge.merge3(body(label={"ru": "Имя"}), body(label={"ru": "Имя "}), body(label={"ru": "Другое"}))
    assert out.done and out.body["label"] == {"ru": "Другое"}


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_repeated_lines_are_bounded_in_time():
    """merge-9: 1000 equal lines, every second one changed on each side."""
    import time
    n = 1000
    base = body("\n".join(["- [ ] x"] * n))
    own = body("\n".join("- [ ] x" if i % 2 else "- [x] x" for i in range(n)))
    cloud = body("\n".join("- [x] x" if i % 2 else "- [ ] x" for i in range(n)))
    started = time.monotonic()
    out = merge.merge3(base, own, cloud)
    assert time.monotonic() - started < 3
    assert where(out) == ["body.ru"]
    long = body("\n".join(f"строка {i}" for i in range(merge.MAX_UNITS + 1)))
    assert where(merge.merge3(long, body("а"), body("б"))) == ["body.ru"]


def test_renames_before_keep_mine_still_count():
    """merge-12: renamed at home, «Оставить мою», then the cloud edits the line."""
    base, own, cloud = body("#a x", tags=["a"]), body("#b x", tags=["b"]), body("#a x more", tags=["a"])
    assert not merge.merge3(base, own, cloud).done
    out = merge.merge3(base, own, cloud, renames_own=[("a", "b")])
    assert out.done and out.body["body"]["ru"] == "#b x more" and out.body["tags"] == ["b"]


def test_inline_code_and_indented_backticks_are_no_fences():
    """merge-13"""
    assert merge.units("```x``` cmd\nl2\nl3\nl4") == ["```x``` cmd", "l2", "l3", "l4"]
    assert merge.units("```\na\n    ```\nb\n```\nc") == ["```\na\n    ```\nb\n```", "c"]
    out = merge.merge3(body("```x``` cmd\nl2\nl3\nl4"), body("```x``` cmd\nL2\nl3\nl4"), body("```x``` cmd\nl2\nl3\nL4"))
    assert out.done and out.body["body"]["ru"] == "```x``` cmd\nL2\nl3\nL4"


def test_two_paragraphs_added_at_one_point_stay_apart():
    """merge-14"""
    out = merge.merge3(body("p1\n\np2"), body("p1\n\np2\n\nmine"), body("p1\n\np2\n\ncloud"))
    assert out.done and out.body["body"]["ru"] == "p1\n\np2\n\ncloud\n\nmine"
    out = merge.merge3(body("p1"), body("p1\n---\nmine"), body("p1\ncloud"))
    assert out.done and out.body["body"]["ru"] == "p1\ncloud\n\n---\nmine"
    lists = merge.merge3(body("x\ny"), body("x\ny\nмоё"), body("x\ny\nоблачное"))
    assert lists.body["body"]["ru"] == "x\ny\nоблачное\nмоё"


def test_take_whole_keeps_the_own_fields_of_the_main_version():
    """merge-15 and server-14"""
    main = body(confidence=0.9, scope={"visibility": "company", "discipline": "a"})
    proposal = body("другой текст", key="mine.k", confidence=0.4,
                    scope={"visibility": "department", "discipline": "b"}, ref="@x")
    whole = merge.take_whole(main, proposal)
    assert whole["body"] == {"ru": "другой текст"} and "key" not in whole and "ref" not in whole
    assert whole["confidence"] == 0.9 and whole["scope"] == {"visibility": "company", "discipline": "b"}
    assert "confidence" not in merge.take_whole(body(), proposal)
    assert merge.take_whole(body(key="main.k"), proposal)["key"] == "main.k"
    assert "scope" not in merge.take_whole(body(), body(scope={"visibility": "private"}))


@pytest.mark.parametrize("base,own,cloud,lines", [
    ("A\nB", "K\nA\nB2\nD", "K\nD\nB", ["K", "D", "B2"]),
    ("A\nB", "A\nW\nX", "A2\nX\nB", ["A2", "X", "W"]),
    ("A\nB", "X\nB", "C\nA\nX\nB2", ["C", "X", "B2"]),
])
def test_a_line_both_wrote_in_other_regions_stands_once(base, own, cloud, lines):
    """The fuzzing of 4d380c16: a line both sides added (an accepted proposal), each in another region."""
    out = merge.merge3(body(base), body(own), body(cloud))
    result = out.body["body"]["ru"].split("\n")
    assert out.done
    assert result == lines
    assert all(n == 1 for n in collections.Counter(result).values()), result


@pytest.mark.parametrize("line", ["- позвонить клиенту", "---", "TODO", "| a | b |", "## Итог"])
def test_the_same_line_added_under_two_headings_stays_twice(line):
    """fixes-server-2: the same line added under two different headings, with unchanged base lines between them, is
    two lines: neither copy leaves the merge."""
    base = "# Анна\nx\n# Борис\ny"
    own = f"# Анна\n{line}\nx\n# Борис\ny"
    cloud = f"# Анна\nx\n# Борис\ny\n{line}"
    out = merge.merge3(body(base), body(own), body(cloud))
    assert out.done and not out.places
    assert out.body["body"]["ru"] == f"# Анна\n{line}\nx\n# Борис\ny\n{line}"
    swapped = merge.merge3(body(base), body(cloud), body(own))
    assert swapped.body["body"]["ru"] == f"# Анна\n{line}\nx\n# Борис\ny\n{line}"


def test_a_line_added_at_one_point_by_both_stands_once():
    """fixes-server-2: the same line at the same base point is one line."""
    out = merge.merge3(body("a\nb"), body("a\nnew\nb"), body("a\nnew\nb"))
    assert out.done and out.body["body"]["ru"] == "a\nnew\nb"


def test_a_line_one_side_wrote_twice_stays_twice():
    out = merge.merge3(body("A"), body("A\nX\nX"), body("A\nB"))
    assert out.done and out.body["body"]["ru"].split("\n").count("X") == 2


def card(title, title_en=None, by="person", **more):
    out = {"kind": "document", "label": {"ru": "Метеостанции"}, "bib": {"type": "book", "title": title, **more},
           "bib_by": {"type": "person", "title": by}}
    if title_en:
        out["bib_en"] = {"title": title_en}
    return out


def test_a_card_field_its_latin_form_and_origin_are_one_place():
    base = card("Метеостанции", "Meteostantsii")
    own = card("Метеостанции России", "Meteostantsii Rossii")
    cloud = card("Метеостанции мира", "Meteostantsii mira", by="crossref")
    out = merge.merge3(base, own, cloud)
    assert where(out) == ["bib.title"]
    place = out.places[0]
    assert place.own == {"bib": "Метеостанции России", "bib_en": "Meteostantsii Rossii", "bib_by": "person"}
    assert place.cloud == {"bib": "Метеостанции мира", "bib_en": "Meteostantsii mira", "bib_by": "crossref"}
    chosen = merge.merge3(base, own, cloud, choices={place.path: "cloud"})
    assert chosen.done
    assert chosen.body["bib"]["title"] == "Метеостанции мира" and chosen.body["bib_en"] == {"title": "Meteostantsii mira"}
    assert chosen.body["bib_by"]["title"] == "crossref" and chosen.body["bib"]["type"] == "book"


def test_card_fields_changed_on_one_side_each_need_no_choice():
    base = card("Метеостанции")
    own = card("Метеостанции", publisher="Гидрометеоиздат")
    cloud = card("Метеостанции", page="120-131")
    out = merge.merge3(base, own, cloud)
    assert out.places == [] and out.done
    assert out.body["bib"] == {"type": "book", "title": "Метеостанции", "publisher": "Гидрометеоиздат",
                               "page": "120-131"}


def test_a_body_without_a_card_merges_as_before():
    out = merge.merge3(body(), body(), body(text="один\nдва"))
    assert not {"bib", "bib_en", "bib_by"} & set(out.body)
