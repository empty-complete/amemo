"""Versions of one record, third review round (versions-review-3.md, fixes-storage-*, fixes-server-3 and -5, and three
points of the coordinator): every test fails without its fix."""
import json
import uuid
from pathlib import Path

import pytest

from amemo import api, bundle, crystals, records, remote, sync, team
from amemo.ids import uuid7
from amemo.sync_ids import Ids
from amemo.versions import store
from amemo.ocfl_store import ObjectStore
from sync_support import doc, publish, upload

pytest_plugins = ["test_team_service", "sync_support"]


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def own(member, label, **extra):
    return rid(member.write(doc(label, **extra), crystal=None))


def labels(conn, record_id) -> list[str]:
    return [r[0] for r in conn.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                       "ORDER BY n", (record_id,)).fetchall()]


def crystal_of(conn, record_id):
    row = conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (record_id,)).fetchone()
    return row[0] if row else None


# --- fixes-storage-1 ---

def test_turning_off_after_an_own_bundle_was_imported_beside_a_published_record_keeps_both(two, tmp_path):
    b = two["b"]
    p = own(b, "Опубликую")
    folder = tmp_path / "own"
    bundle.export(b.conn, store=b.store, folder=folder, selection=bundle.Selection(refs=(f"atm:{p}",)),
                  agent=b.agent)
    publish(b, [p])
    b.exchange()
    b.write(records=[(p, 1, doc("Правка в облаке"))])
    b.exchange()
    assert bundle.import_(b.conn, b.store, folder, agent=b.agent).counts["created"] == 1
    imported = b.conn.execute("SELECT id FROM atom WHERE origin = %s", (p,)).fetchone()[0]
    assert crystal_of(b.conn, imported) == b.personal
    assert sync.plan(b.conn, "team", "disable")["twins"] == 1
    done = sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert done["home"] == 1 and any(str(imported) in n for n in done.get("notes", []))
    assert crystal_of(b.conn, p) == b.personal and crystal_of(b.conn, imported) == b.personal
    assert labels(b.conn, p)[-1] == "Правка в облаке" and labels(b.conn, imported) == ["Опубликую"]
    assert b.conn.execute("SELECT origin FROM atom WHERE id = %s", (imported,)).fetchone()[0] is None


# --- fixes-storage-2 ---

def test_an_own_bundle_with_a_key_imports_beside_the_cloud_row_holding_the_key(two, tmp_path):
    a, b, server = two["a"], two["b"], two["server"]
    w = rid(a.write(doc("Регламент в облаке", key="rules_cloud")))
    a.exchange()
    b.exchange()
    folder = tmp_path / "cloud-only-key"
    bundle.export(server, store=ObjectStore(tmp_path / "objects"), folder=folder,
                  selection=bundle.Selection(refs=(f"atm:{w}",)), agent=two["world"]["admin"]["agent"])
    done = bundle.import_(b.conn, b.store, folder, agent=b.agent)
    assert done.counts["created"] == 1
    mine = b.conn.execute("SELECT id, crystal::text, key FROM atom WHERE origin = %s", (w,)).fetchone()
    assert mine[1] == b.personal and mine[2] == "rules_cloud"
    assert b.conn.execute("SELECT key FROM atom WHERE id = %s", (w,)).fetchone()[0] == "rules_cloud"


def test_a_full_export_of_a_cloud_crystal_gives_links_their_server_ids(two, tmp_path):
    b, server = two["b"], two["server"]
    q = own(b, "Цель")
    p = rid(b.write(doc("Источник", ref="@p"), links=[{"rel": "see_also", "src": "@p", "dst": f"atm:{q}"}],
                    crystal=None))
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, [p, q])
    b.exchange()
    local = b.conn.execute("SELECT l.id, l.origin FROM link l JOIN atom a ON a.id = l.src_atom "
                           "WHERE a.crystal = %s", (b.crystal,)).fetchall()
    assert local and all(o is not None for _, o in local)               # the cloud links got local ids
    folder = tmp_path / "cloud"
    bundle.export(b.conn, store=b.store, folder=folder, selection=bundle.Selection(), agent=b.agent,
                  crystal=b.crystal)
    exported = {json.loads(line)["id"] for line in (folder / "links.jsonl").read_text(encoding="utf-8").splitlines()
                if line}
    on_server = {str(r[0]) for r in server.execute("SELECT id FROM link").fetchall()}
    assert exported and exported <= on_server


# --- fixes-storage-3 ---

NEW = uuid7()


def _rebuilt_server(monkeypatch, server):
    """The server answers as if it was made again from a bundle: the same records, another crystal id."""
    def request(method, url, *, body=None, token=None, opener=None):
        if url.endswith("/join/preview"):
            return {**team.preview(server, body["code"]), "crystal": {"id": str(NEW), "name": "Заново"}}
        made = team.join(server, body["code"], name=body["name"], uid=body["uid"], device=body["device"])
        return {**made, "crystal": {"id": str(NEW), "name": "Заново"}}
    monkeypatch.setattr(remote, "_request", request)


def test_turning_off_the_old_copy_of_a_rebuilt_server_keeps_texts_the_new_one_lacks(two, monkeypatch):
    a, b, server = two["a"], two["b"], two["server"]
    w = rid(a.write(doc("Написано в облаке за неделю")))
    a.exchange()
    b.exchange()
    assert crystal_of(b.conn, w) == str(b.crystal)
    code = team.invite(server, member=b.uid)["code"]
    _rebuilt_server(monkeypatch, server)
    remote.add(b.conn, "https://rebuilt.example", code, agent=b.agent, rebuilt=True)
    plan = sync.plan(b.conn, "team", "disable")
    assert (plan["only_here"], plan["removed"]) == (1, plan["records"] - 1)
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert labels(b.conn, w) == ["Написано в облаке за неделю"]           # the text is still here


# --- fixes-storage-4 ---

def _lost_revision(member, record_id, label):
    with sync.applying(member.conn, member.crystal):
        lost = records.commit(member.conn, [records.Item("atom", doc(label), record_id, checkpoint=True)],
                              agent=member.agent).revisions[0].revision_id
        member.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                            "FROM remote", (lost,))
    return lost


def _server_current(server, record_id) -> str:
    return server.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (record_id,)).fetchone()[0]


def test_an_edit_from_a_lost_revision_reaches_the_server_as_a_divergence(two):
    a, b, server = two["a"], two["b"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    _lost_revision(a, record_id, "Потерял сервер")                     # local 2: the server does not have it
    b.write(records=[(record_id, 1, doc("Правка коллеги"))])            # the server's own 2
    a.exchange()
    assert sync.server_numbers(a.conn, [{"record_id": str(record_id), "base_revision": 2}]) == \
        [{"record_id": str(record_id), "base_revision": 1}]
    a.write(records=[(record_id, 2, doc("Моя правка от потерянной"))])
    assert _server_current(server, record_id) == "Правка коллеги"       # not replaced without a question
    assert server.execute("SELECT count(*) FROM review_item WHERE record_id = %s AND reason = 'divergence' "
                          "AND state IN ('queued', 'claimed')", (record_id,)).fetchone()[0] == 1


def test_restoring_a_lost_revision_sends_its_text_from_the_confirmed_base(two):
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    _lost_revision(a, record_id, "Потерял сервер")
    b.write(records=[(record_id, 1, doc("Правка коллеги"))])
    a.exchange()
    out = sync.server_numbers(a.conn, [{"record_id": str(record_id), "base_revision": 3, "restore_revision": 2}])
    assert "restore_revision" not in out[0] and out[0]["payload"]["label"] == {"ru": "Потерял сервер"}
    assert out[0]["base_revision"] == 2                                 # local 3 is the server's 2


# --- fixes-storage-5 ---

def test_a_pair_changed_on_both_sides_keeps_its_base_after_a_rebuilt_server(two, tmp_path, monkeypatch):
    a, b, server = two["a"], two["b"], two["server"]
    p = own(b, "Общий текст")
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    a.exchange()
    a.write(records=[(p, 1, doc("Правка коллеги"))])
    a.exchange()
    b.exchange()
    b.write(records=[(p, 1, doc("Моя правка"))], crystal=None)
    common = b.conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = 1", (p,)).fetchone()[0]
    expected = store.Keys(b.conn).key(common)
    pair = store.pairs_of(b.conn, p)[0]
    assert store.facts(b.conn, [pair])[0].base_key == expected            # proven with the old cloud row
    code = team.invite(server, member=b.uid)["code"]
    _rebuilt_server(monkeypatch, server)
    remote.add(b.conn, "https://rebuilt.example", code, agent=b.agent, rebuilt=True)
    rows = b.conn.execute("SELECT answer, seen_key FROM version_answer WHERE pair = %s", (pair.id,)).fetchall()
    assert rows == [("base", expected)]
    moved = store.pair_by_id(b.conn, pair.id)
    assert moved.crystal == NEW and moved.cloud is None
    assert store.facts(b.conn, [moved])[0].base_key == expected


# --- fixes-storage-6 ---

def test_later_revisions_are_not_lost_while_the_full_read_goes_on(two):
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Первая")))
    a.write(records=[(record_id, 1, doc("Вторая"))])
    a.write(records=[(record_id, 2, doc("Третья"))])
    a.exchange()
    b.exchange()
    sync.restart(b.conn, sync.get(b.conn, "team"))
    confirmed = "SELECT count(*) FROM sync_known WHERE ref = %s AND confirmed"
    for _ in range(20):                                                 # pages of one, until the record is confirmed
        r = sync.get(b.conn, "team")
        params = {"after": r.cursor, "limit": 1, **({"mark": str(r.cursor_mark)} if r.cursor else {})}
        batch = b.transport.request("GET", "/api/v1/sync/changes", params=params).json()
        sync.apply_batch(b.conn, r, batch)
        if b.conn.execute(confirmed, (record_id,)).fetchone()[0]:
            break
    r = sync.get(b.conn, "team")
    third = b.conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = 3", (record_id,)).fetchone()[0]
    assert b.conn.execute(confirmed, (record_id,)).fetchone()[0] == 1
    assert b.conn.execute(confirmed, (third,)).fetchone()[0] == 0        # its later revision comes later
    assert sync.lost_revisions(b.conn, r) == []
    assert sync.summary(b.conn, b.crystal)["lost"] == 0
    sync.pull(b.conn, "team", b.transport)
    assert sync.lost_revisions(b.conn, sync.get(b.conn, "team")) == []


# --- fixes-storage-7 ---

def test_a_former_copy_merged_away_with_its_row_kept_comes_back_active(two, monkeypatch):
    b, server = two["b"], two["server"]
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    monkeypatch.setattr(remote, "_request", lambda *args, **kw: {})
    remote.remove(b.conn, "team")
    assert b.conn.execute("SELECT count(*) FROM remote WHERE crystal = %s", (b.crystal,)).fetchone()[0] == 1
    crystals.merge(b.conn, b.crystal, b.personal, agent=b.agent)
    code = team.invite(server, member=b.uid)["code"]
    joined = {}

    def request(method, url, *, body=None, token=None, opener=None):
        if url.endswith("/join/preview"):
            return team.preview(server, body["code"])
        joined.update(team.join(server, body["code"], name=body["name"], uid=body["uid"], device=body["device"]))
        return joined

    monkeypatch.setattr(remote, "_request", request)
    remote.add(b.conn, "http://127.0.0.1:8767", code, agent=b.agent)
    assert b.conn.execute("SELECT retired_at, merged_into FROM crystal WHERE id = %s",
                          (b.crystal,)).fetchone() == (None, None)
    assert str(b.crystal) in {str(c["id"]) for c in crystals.listing(b.conn)}


# --- fixes-storage-8 ---

def test_an_unsent_link_to_a_record_with_a_version_there_can_be_withdrawn(two, tmp_path):
    b, server = two["b"], two["server"]
    p = own(b, "Есть и в облаке")
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    r = rid(b.write(doc("Ссылается на свою", ref="@r"), links=[{"rel": "see_also", "src": "@r", "dst": f"atm:{p}"}],
                    crystal=None))
    b.transport.cut = True                                             # offline: publishing only moves the rows
    publish(b, [r])
    b.transport.cut = False
    link = b.conn.execute("SELECT id FROM link WHERE src_atom = %s", (r,)).fetchone()[0]
    api.link_withdraw(b.conn, link, agent=b.agent, can_write=True, owner=b.agent, reason="не нужна")
    assert b.conn.execute("SELECT retired_at IS NOT NULL FROM link WHERE id = %s", (link,)).fetchone()[0] is True
    b.exchange()
    assert server.execute("SELECT count(*) FROM link WHERE src_atom = %s", (r,)).fetchone()[0] == 0


# --- point b: a new cloud record that names an own record with a version there ---

def test_a_new_cloud_record_about_an_own_record_names_its_version_there(two, tmp_path):
    b, server = two["b"], two["server"]
    p = own(b, "Своя, есть в облаке")
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    t = b.conn.execute("SELECT id FROM atom WHERE crystal = %s AND origin = %s", (b.crystal, p)).fetchone()[0]
    new = rid(b.write(doc("Новая облачная", about=[f"atm:{p}"])))
    body = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (new,)).fetchone()[0]
    assert body["about"] == [f"atm:{t}"]
    b.exchange()
    assert server.execute("SELECT payload->'about' FROM atom_current WHERE atom_id = %s",
                          (new,)).fetchone()[0] == [f"atm:{p}"]                # it leaves with the wire id


# --- fixes-storage-9 ---

def test_forwarded_ids_are_looked_up_only_for_the_ids_a_message_names(two, tmp_path, monkeypatch):
    b, server = two["b"], two["server"]
    mine = [own(b, f"Своя {i}") for i in range(5)]
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, mine)
    b.exchange()
    r = sync.get(b.conn, "team")
    twins = dict(b.conn.execute("SELECT origin, id FROM atom WHERE crystal = %s AND origin IS NOT NULL",
                                (r.crystal,)).fetchall())
    assert len(twins) == 5
    ids = Ids(b.conn, r.id, r.crystal)
    read = []
    pairs = Ids._pairs
    monkeypatch.setattr(Ids, "_pairs", lambda self, *a, **kw: read.append(pairs(self, *a, **kw)) or read[-1])
    one = mine[0]
    message = {"path": f"/records/atm:{twins[one]}", f"{twins[one]}": [f"see {twins[one]}", "no id here"]}
    out = ids.outward(message)
    assert out == {"path": f"/records/atm:{one}", f"{one}": [f"see {one}", "no id here"]}
    assert ids.inward(out) == message
    assert [len(x) for x in read] == [1, 1]                             # one pair read, not every pair of the crystal


# --- fixes-server-3 ---

def test_the_base_walk_stops_at_an_old_style_accepted_proposal_that_was_main(server_, world, kb):
    from amemo import review
    from test_versions_server import lines_doc, push, version
    from test_sync_server import record

    client = server_()
    first = {**record("Журнал"), "payload": lines_doc("A\nB")}
    push(client, world, kb, first, role="admin")
    rid = uuid.UUID(first["id"])
    d = {**version(kb, rid, first["revision"], ""), "payload": lines_doc("A\nB\nZ")}
    push(client, world, kb, d)
    # accepted as before merges were written separately: the proposal itself became the main version
    records.decide(kb, "atom", uuid.UUID(d["revision"]), True, agent=world["admin"]["agent"])
    assert kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0] == \
        uuid.UUID(d["revision"])
    texts, proven = review._texts(kb, "atom", rid, {"base_revision_id": d["revision"]})
    assert proven and [text["body"]["ru"] for text in texts] == ["A\nB\nZ"]     # D itself, not the revision before it


# --- fixes-server-5 ---

def test_a_record_paired_by_its_own_version_counts_as_held(two):
    from amemo.versions import actions

    a, b, server = two["a"], two["b"], two["server"]
    c = rid(a.write(doc("Облачная запись")))
    a.exchange()
    b.exchange()
    m = uuid.UUID(actions.own(b.conn, f"atm:{c}", {}, agent=b.agent)["ref"].split(":", 1)[1])
    assert m != c and crystal_of(b.conn, m) == b.personal
    y = rid(b.write(doc("Ссылается на свою версию", ref="@y", about=[f"atm:{m}"]),
                    links=[{"rel": "see_also", "src": "@y", "dst": f"atm:{m}"}], crystal=None))
    with pytest.raises(sync.SyncError) as e:
        publish(b, [m])                                                 # its version is there already
    assert e.value.code == "version_there"
    with pytest.raises(crystals.CrystalError) as e:
        crystals.move(b.conn, b.crystal, [f"atm:{m}"], agent=b.agent)
    assert e.value.code == "version_there"
    publish(b, [y])                                                     # no chain: m counts as published
    b.exchange()
    assert crystal_of(b.conn, m) == b.personal
    assert server.execute("SELECT payload->'about' FROM atom_current WHERE atom_id = %s",
                          (y,)).fetchone()[0] == [f"atm:{c}"]
    assert server.execute("SELECT dst_atom FROM link WHERE src_atom = %s", (y,)).fetchone()[0] == c
    assert server.execute("SELECT count(*) FROM atom WHERE id = %s", (m,)).fetchone()[0] == 0


def test_a_new_cloud_record_about_an_own_version_of_another_id_names_the_cloud_row(two):
    from amemo.versions import actions

    a, b = two["a"], two["b"]
    c = rid(a.write(doc("Облачная запись")))
    a.exchange()
    b.exchange()
    m = actions.own(b.conn, f"atm:{c}", {}, agent=b.agent)["ref"]
    new = rid(b.write(doc("Новая облачная", about=[m])))
    body = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (new,)).fetchone()[0]
    assert body["about"] == [f"atm:{c}"]


def test_an_edit_waits_for_the_first_read_after_a_reconnect(two):
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Общая")))
    a.write(records=[(record_id, 1, doc("Вторая"))])
    a.exchange()
    b.exchange()
    proposal = [{"record_id": str(record_id), "base_revision": 2}]
    assert sync.server_numbers(b.conn, proposal) == proposal          # a connection read to the end: as it is
    sync.restart(b.conn, sync.get(b.conn, "team"))                      # reconnect: nothing confirmed, read not ended
    with pytest.raises(sync.SyncError) as e:
        sync.server_numbers(b.conn, proposal)
    assert e.value.code == "first_read_running"
    sync.pull(b.conn, "team", b.transport)
    assert sync.server_numbers(b.conn, proposal) == proposal


def test_a_broken_first_read_shows_how_far_it_is_and_goes_on_from_its_last_page(two):
    a, b = two["a"], two["b"]
    for i in range(3):
        a.write(doc(f"Запись {i}"))
    a.exchange()
    pages = []

    def cut_after_one(method, path, answer):
        if path.endswith("/sync/changes"):
            pages.append(json.loads(answer.body))
            if len(pages) == 2:
                raise sync.TransportError("the test cut the connection")
        return answer
    b.transport.rewrite = cut_after_one
    with pytest.raises(sync.SyncError):
        sync.pull(b.conn, "team", b.transport, limit=1)
    b.transport.rewrite = None
    first = pages[0]
    assert first["more"] and first["last"] > first["next"]
    assert sync.get(b.conn, "team").cursor == first["next"]                 # the applied page stays applied
    assert sync.summary(b.conn, b.crystal)["reading"] == {"done": first["next"], "of": first["last"]}
    b.transport.calls.clear()
    sync.pull(b.conn, "team", b.transport)
    assert sync.summary(b.conn, b.crystal)["reading"] is None
    assert sync.get(b.conn, "team").cursor == first["last"]
    have = {r[0] for r in b.conn.execute("SELECT payload->'label'->>'ru' FROM atom_current c JOIN atom a "
                                         "ON a.id = c.atom_id WHERE a.crystal = %s", (b.crystal,)).fetchall()}
    assert have >= {f"Запись {i}" for i in range(3)}


def test_a_reference_compares_under_the_wire_id_of_the_crystal_of_the_comparison(kb):
    from versions_support import cloud_crystal, write

    x, y = cloud_crystal(kb, "x"), cloud_crystal(kb, "y")
    wy = uuid7()                                     # the smaller wire id: the one of the other crystal
    wx = uuid7()
    m = write(kb, doc("Узел"))
    cx = write(kb, doc("Узел"), crystal=x)
    cy = write(kb, doc("Узел"), crystal=y)
    kb.execute("UPDATE atom SET origin = %s WHERE id = %s", (wx, cx))
    kb.execute("UPDATE atom SET origin = %s WHERE id = %s", (wy, cy))
    store.make_pair(kb, m, x, wx, cx, "id")
    store.make_pair(kb, m, y, wy, cy, "id")
    n = write(kb, doc("Заметка", about=[f"atm:{m}"]))
    cn = write(kb, doc("Заметка", about=[f"atm:{cx}"]), crystal=x)
    pair = store.make_pair(kb, n, x, cn, cn, "id")
    f, = store.facts(kb, [pair])
    assert f.own.key == f.cloud.key                  # the same text: «about» names one record in crystal x


def test_an_own_version_is_paired_again_when_its_cloud_row_comes_back(two):
    from amemo.versions import actions

    a, b = two["a"], two["b"]
    c = rid(a.write(doc("Облачная запись")))
    a.exchange()
    b.exchange()
    m = uuid.UUID(actions.own(b.conn, f"atm:{c}", {}, agent=b.agent)["ref"].split(":", 1)[1])
    pair_id, wire, row = b.conn.execute("SELECT id, wire, cloud FROM version_pair WHERE mine = %s",
                                        (m,)).fetchone()
    b.conn.execute("UPDATE version_pair SET cloud = NULL WHERE id = %s", (pair_id,))   # the row was removed
    assert store.discover(b.conn, crystal=b.crystal) >= 1                           # the fourth rule
    assert b.conn.execute("SELECT cloud FROM version_pair WHERE id = %s", (pair_id,)).fetchone()[0] == row
    b.conn.execute("UPDATE version_pair SET cloud = NULL WHERE id = %s", (pair_id,))
    sync._Apply(b.conn, sync.get(b.conn, "team"), [])._pair(wire, row)               # the row applied again
    assert b.conn.execute("SELECT cloud FROM version_pair WHERE id = %s", (pair_id,)).fetchone()[0] == row


def test_a_record_that_is_a_version_in_another_cloud_crystal_is_published_and_its_pair_sleeps(two):
    """net-2: the refusal version_elsewhere is gone. The record is published; its pair with crystal y sleeps (the
    own side lies in a cloud crystal now), so the row of y is listed by itself, not hidden under the published row."""
    from versions_support import cloud_crystal, write
    from amemo.versions import view

    b = two["b"]
    m = write(b.conn, doc("Своя"), agent=b.agent)
    y = cloud_crystal(b.conn, "y")
    cy = write(b.conn, doc("Своя"), crystal=y)
    store.make_pair(b.conn, m, y, cy, cy, "id")
    preview = sync.publish_preview(b.conn, "team", [f"atm:{m}"])
    sync.publish(b.conn, "team", [f"atm:{m}"], with_links=False, agent=b.agent, digest=preview["digest"],
                 transport=b.transport)
    assert crystal_of(b.conn, m) == str(b.crystal)
    shown = b.conn.execute(f"SELECT {view.folded_sql('a')} FROM atom a WHERE a.id = %s", (cy,)).fetchone()[0]
    assert shown
    assert "version_elsewhere" not in Path(sync.__file__).read_text(encoding="utf-8")


def test_an_unticked_box_sends_no_marks_left_from_an_earlier_publishing(two):
    """network-7: a record that came home with marks from another cloud crystal and is published with the box unticked
    leaves without them."""
    from versions_support import write
    from amemo.versions import family

    b = two["b"]
    m = write(b.conn, doc("Вернулась домой"), agent=b.agent)
    b.conn.execute("UPDATE atom SET same = %s WHERE id = %s", ([family.mark(uuid7())], m))
    preview = sync.publish_preview(b.conn, "team", [f"atm:{m}"])
    sync.publish(b.conn, "team", [f"atm:{m}"], with_links=False, agent=b.agent, digest=preview["digest"],
                 transport=b.transport, mark=False)
    assert crystal_of(b.conn, m) == str(b.crystal)
    assert b.conn.execute("SELECT same FROM atom WHERE id = %s", (m,)).fetchone()[0] is None


def test_a_record_that_lay_in_another_cloud_crystal_shows_the_box_with_its_name(two):
    """network-7: its own mark leaves with it, so the preview names that crystal and the dialog shows the box."""
    from versions_support import cloud_crystal, personal_crystal, write

    b = two["b"]
    m = write(b.conn, doc("Была в облаке"), agent=b.agent)
    y = cloud_crystal(b.conn, "y")
    b.conn.execute("INSERT INTO crystal_log (agent, action, crystal, source, atom_id) VALUES (%s, 'move', %s, %s, %s)",
                   (b.agent, y, personal_crystal(b.conn), m))
    preview = sync.publish_preview(b.conn, "team", [f"atm:{m}"])
    assert preview["records"][0]["same"] == ["y"]
