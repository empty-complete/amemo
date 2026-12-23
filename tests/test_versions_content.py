"""The version key and the proven common revision (amemo/versions/content.py): equal content gives one key whatever
the ids, the import and the order; the base is proven only by what this computer can check."""
import unicodedata

from amemo import canon
from amemo.ids import uuid7
from amemo.versions import content

DIGEST = "sha256:" + "ab" * 32


def body(**extra) -> dict:
    return {"kind": "note", "label": {"ru": "Ветровое давление"}, "body": {"ru": "Первая строка\nвторая строка"},
            "tags": ["ветер", "нагрузка"], **extra}


def test_a_bundle_import_does_not_change_the_key():
    home = body(key="wind.w0", confidence=0.7)
    server = {**body(), "provenance": {"origin_base": str(uuid7()), "origin_revision_hash": canon.content_hash(home),
                                       "origin_agent": "person:anna"}}
    assert content.version_key(home) == content.version_key(server)
    assert canon.content_hash(home) != canon.content_hash(server)


def test_own_fields_are_not_part_of_the_key():
    assert content.version_key(body(scope={"visibility": "private", "discipline": "facade"})) \
        == content.version_key(body(scope={"discipline": "facade"}))
    assert content.version_key(body(scope={"discipline": "facade"})) != content.version_key(body())


def test_ids_of_records_and_files_are_compared_as_shared_ids_and_hashes():
    shared, mine, theirs = str(uuid7()), str(uuid7()), str(uuid7())
    obj_mine, obj_theirs = f"obj:{uuid7()}", f"obj:{uuid7()}"
    own = body(about=[f"atm:{mine}"], body={"ru": f"см. atm:{mine}"},
               sources=[{"object": obj_mine, "object_version": 1, "digest": DIGEST, "quote": "табл. 11.1"}])
    cloud = body(about=[f"ent:{theirs}"], body={"ru": f"см. atm:{theirs}"},
                 sources=[{"object": obj_theirs, "object_version": 3, "digest": DIGEST, "quote": "табл. 11.1"}])
    assert content.version_key(own, ids={mine: shared}) == content.version_key(cloud, ids={theirs: shared})
    assert content.version_key(own) != content.version_key(cloud)


def test_a_file_without_digest_is_found_by_its_hash():
    a, b = f"obj:{uuid7()}", f"obj:{uuid7()}"
    own = body(attachments=[{"name": "plan.pdf", "object": a, "object_version": 1}])
    cloud = body(attachments=[{"name": "plan.pdf", "object": b, "object_version": 2}])
    assert content.version_key(own, files={(a, 1): DIGEST}) == content.version_key(cloud, files={(b, 2): DIGEST})


def test_order_of_sets_spaces_at_line_ends_and_unicode_forms_do_not_count():
    own = body(tags=["нагрузка", "ветер", "ветер"], body={"ru": "\n\nПервая строка  \nвторая строка\n\n"})
    nfd = unicodedata.normalize("NFD", "Ветровое давление й")
    cloud = body(label={"ru": nfd}, tags=["ветер", "нагрузка"])
    assert content.version_key(own) == content.version_key(body())
    assert content.version_key(cloud) == content.version_key(body(label={"ru": "Ветровое давление й"}))


def test_values_are_a_set_with_their_qualifiers():
    q1 = {"property": "temperature", "amount": 20, "unit": "Cel"}
    q2 = {"property": "humidity", "amount": 50, "unit": "%"}
    v1 = {"property": "load", "amount": 1, "qualifiers": [q1, q2]}
    v2 = {"property": "load", "amount": 2}
    a = body(content={"values": [v1, v2]})
    b = body(content={"values": [v2, {**v1, "qualifiers": [q2, q1]}]})
    assert content.version_key(a) == content.version_key(b)


def test_a_different_text_differs():
    assert content.version_key(body()) != content.version_key(body(body={"ru": "Первая строка\nдругая строка"}))
    assert content.version_key(body()) != content.version_key(body(tags=["ветер"]))
    assert content.version_key(body()).startswith(f"{content.KEY_VERSION}:")


def _rev(id_, b, **kw):
    return content.revision(id_, b, **kw)


def test_common_revision_of_a_bundle_upload_is_found_by_origin_hash():
    r1, r2 = body(body={"ru": "один"}), body(body={"ru": "два"})
    own = [_rev("r1", r1), _rev("r2", r2)]
    imported = {**r2, "provenance": {"origin_revision_hash": canon.content_hash(r2)}, "tags": ["другое"]}
    cloud = [_rev("c1", imported)]
    found = content.common_revision(own, cloud)
    assert found is not None and found.how == "origin" and found.own.id == "r2"


def test_common_revision_by_key_prefers_the_newest_own_revision():
    a, b, c = body(body={"ru": "a"}), body(body={"ru": "b"}), body(body={"ru": "c"})
    own = [_rev("o1", a), _rev("o2", b), _rev("o3", c)]
    cloud = [_rev("c1", a), _rev("c2", b), _rev("c3", body(body={"ru": "d"}))]
    found = content.common_revision(own, cloud)
    assert (found.own.id, found.cloud.id, found.how) == ("o2", "c2", "key")


def test_the_same_revision_id_with_another_text_proves_nothing():
    own = [_rev("r1", body())]
    cloud = [_rev("r1", body(body={"ru": "подменённый текст"}))]
    assert content.common_revision(own, cloud) is None
    same = content.common_revision(own, [_rev("r1", body())])
    assert same is not None and same.how == "revision"


def test_no_common_past_is_none():
    assert content.common_revision([_rev("a", body())], [_rev("b", body(tags=["x"]))]) is None
    assert content.common_revision([], []) is None
