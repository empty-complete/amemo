"""Versions of one record, part 2, the rest: a server rebuilt from a bundle (scenario 4), a server restored from an older
backup that numbers new revisions again, and bundles that hold one version per record and import into the personal
version."""
import json
import uuid

import pytest

from amemo import bundle, canon, records, remote, sync, team
from amemo.ids import uuid7
from amemo.ocfl_store import ObjectStore
from sync_support import doc, personal_rows, upload

pytest_plugins = ["test_team_service", "sync_support"]


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def own(member, label):
    return rid(member.write(doc(label), crystal=None))


def twin(member, record_id):
    row = member.conn.execute("SELECT id FROM atom WHERE crystal = %s AND origin = %s",
                              (member.crystal, record_id)).fetchone()
    return row[0] if row else None


def labels(conn, record_id) -> list[str]:
    return [r[0] for r in conn.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                       "ORDER BY n", (record_id,)).fetchall()]


def current(conn, record_id) -> str:
    return conn.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                        (record_id,)).fetchone()[0]


@pytest.fixture
def twins(two, tmp_path):
    b = two["b"]
    p = own(b, "Своя запись")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    return {**two, "p": p, "t": twin(b, p)}


# --- 1. a server rebuilt from a bundle (scenario 4) ---

NEW = uuid7()


def _rebuilt_server(monkeypatch, server, *, joined: dict):
    """The server answers as if it was made again from a bundle: the same records, another crystal id."""
    def request(method, url, *, body=None, token=None, opener=None):
        if url.endswith("/join/preview"):
            return {**team.preview(server, body["code"]), "crystal": {"id": str(NEW), "name": "Заново"}}
        made = team.join(server, body["code"], name=body["name"], uid=body["uid"], device=body["device"])
        joined.update(made)
        return {**made, "crystal": {"id": str(NEW), "name": "Заново"}}
    monkeypatch.setattr(remote, "_request", request)


def test_the_invitation_preview_names_a_sample_of_record_ids(twins):
    code = team.invite(twins["server"], member=twins["b"].uid)["code"]
    seen = team.preview(twins["server"], code)
    assert str(twins["p"]) in seen["records"] and len(seen["records"]) <= team.PREVIEW_RECORDS
    assert set(seen) >= {"crystal", "role", "device", "expires_at", "format", "records"}


def test_rebuilt_is_found_by_address_and_by_most_record_ids(twins):
    b, server = twins["b"], twins["server"]
    url = b.conn.execute("SELECT url FROM remote WHERE name = 'team'").fetchone()[0]
    sample = team.preview(server, team.invite(server, member=b.uid)["code"])["records"]
    by_address = remote.rebuilt(b.conn, url, NEW, [])
    assert by_address["by"] == "address" and by_address["crystal"] == str(b.crystal)
    by_records = remote.rebuilt(b.conn, "https://rebuilt.example", NEW, sample)
    assert by_records["by"] == "records" and by_records["matched"] == len(sample)
    assert remote.rebuilt(b.conn, "https://rebuilt.example", NEW, [str(uuid7()) for _ in range(5)]) is None
    assert remote.rebuilt(b.conn, url, b.crystal, sample) is None              # the same crystal: no question


def test_connecting_a_rebuilt_server_asks_first_and_spends_no_code(twins, monkeypatch):
    b, server = twins["b"], twins["server"]
    code = team.invite(server, member=b.uid)["code"]
    _rebuilt_server(monkeypatch, server, joined={})
    seen = remote.preview(b.conn, "https://rebuilt.example", code)
    assert seen["rebuilt"]["crystal"] == str(b.crystal) and seen["rebuilt"]["by"] == "records"
    with pytest.raises(remote.RemoteError) as e:
        remote.add(b.conn, "https://rebuilt.example", code, agent=b.agent)
    assert e.value.code == "rebuilt_question"
    assert server.execute("SELECT count(*) FROM invitation WHERE used_at IS NOT NULL AND hash = %s",
                          (team.digest(code),)).fetchone()[0] == 0
    assert b.conn.execute("SELECT count(*) FROM remote").fetchone()[0] == 1


def test_yes_keeps_the_old_copy_readable_and_moves_the_pairs(twins, monkeypatch):
    b, server, p, t = twins["b"], twins["server"], twins["p"], twins["t"]
    pair = b.conn.execute("SELECT id FROM version_pair WHERE mine = %s", (p,)).fetchone()[0]
    b.conn.execute("INSERT INTO version_answer (id, pair, answer, seen_key, agent) VALUES (%s, %s, 'keep', 'k1', %s)",
                   (uuid7(), pair, b.agent))
    before = personal_rows(b.conn)
    code = team.invite(server, member=b.uid)["code"]
    _rebuilt_server(monkeypatch, server, joined={})
    made = remote.add(b.conn, "https://rebuilt.example", code, agent=b.agent, rebuilt=True)
    assert made["rebuilt"]["pairs"] == 1
    old = b.conn.execute("SELECT sync, sync_state FROM remote WHERE name = 'team'").fetchone()
    assert old == (False, "detached")
    assert labels(b.conn, t) == ["Своя запись"]                         # the old copy stays as it was
    row = b.conn.execute("SELECT crystal, cloud, wire FROM version_pair WHERE id = %s", (pair,)).fetchone()
    assert row == (NEW, None, p)
    assert b.conn.execute("SELECT answer FROM version_answer WHERE pair = %s", (pair,)).fetchone()[0] == "keep"
    assert personal_rows(b.conn) == before


def test_no_makes_a_new_cloud_crystal_and_moves_nothing(twins, monkeypatch):
    b, server, p = twins["b"], twins["server"], twins["p"]
    code = team.invite(server, member=b.uid)["code"]
    _rebuilt_server(monkeypatch, server, joined={})
    made = remote.add(b.conn, "https://rebuilt.example", code, agent=b.agent, rebuilt=False)
    assert "rebuilt" not in made
    assert b.conn.execute("SELECT crystal FROM version_pair WHERE mine = %s", (p,)).fetchone()[0] == b.crystal
    assert b.conn.execute("SELECT sync FROM remote WHERE name = 'team'").fetchone()[0] is True


# --- 2. a server restored from an older backup numbers new revisions again ---

def _lost_revision(member, record_id, label):
    with sync.applying(member.conn, member.crystal):
        lost = records.commit(member.conn, [records.Item("atom", doc(label), record_id, checkpoint=True)],
                              agent=member.agent).revisions[0].revision_id
        member.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                            "FROM remote", (lost,))
    return lost


def test_a_clashing_server_revision_takes_the_next_number_and_is_seen_at_once(two):
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    lost = _lost_revision(a, record_id, "Потерял сервер")               # local n=2, the server does not have it
    b.write(records=[(record_id, 1, doc("Правка после восстановления"))])   # the server's n=2
    a.exchange()
    row = a.conn.execute("SELECT n, origin_n FROM atom_revision WHERE atom_id = %s AND payload->'label'->>'ru' = %s",
                         (record_id, "Правка после восстановления")).fetchone()
    assert row == (3, 2)
    assert current(a.conn, record_id) == "Правка после восстановления"   # seen at once
    assert a.conn.execute("SELECT n FROM atom_revision WHERE id = %s", (lost,)).fetchone()[0] == 2
    summary = sync.summary(a.conn, a.crystal)
    assert summary["parked"] == 0 and summary["lost"] == 1             # «есть только у вас»
    assert a.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0


def test_an_edit_after_renumbering_goes_out_with_the_server_number(two):
    a, b, server = two["a"], two["b"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    _lost_revision(a, record_id, "Потерял сервер")
    b.write(records=[(record_id, 1, doc("Правка после восстановления"))])
    a.exchange()
    a.write(records=[(record_id, 3, doc("Дальше"))])                    # local 3 is the server's 2
    assert [r[0] for r in server.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                         "ORDER BY n", (record_id,))][-1] == "Дальше"
    assert sync.server_numbers(a.conn, [{"record_id": str(record_id), "base_revision": 3}]) == \
        [{"record_id": str(record_id), "base_revision": 2}]


def test_one_button_sends_back_what_the_server_lost(two):
    a, b, server = two["a"], two["b"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    lost = _lost_revision(a, record_id, "Потерял сервер")
    b.write(records=[(record_id, 1, doc("Правка после восстановления"))])
    a.exchange()
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    texts = {label: state for label, state in server.execute(
        "SELECT payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s", (record_id,))}
    assert texts["Потерял сервер"] == "pending"                          # a divergence the person decides
    assert a.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (lost,)).fetchone() is None
    summary = sync.summary(a.conn, a.crystal)
    assert summary["lost"] == 0 and summary["parked"] == 0
    assert sync.get(a.conn, "team").state == "in_sync"


def test_two_server_histories_under_one_number_still_park(two):
    from test_sync_e2e import V1
    a, b = two["a"], two["b"]
    a.write(doc("Запись"))
    a.exchange()
    remote_ = sync.get(b.conn, "team")
    batch = b.transport.request("GET", f"{V1}/sync/changes",
                                params={"after": remote_.cursor, "mark": str(remote_.cursor_mark)}).json()
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    batch["documents"].append({**revision, "id": str(uuid7())})          # the server's own number, another id
    sync.apply_batch(b.conn, remote_, batch)
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 1
    assert b.conn.execute("SELECT count(*) FROM atom_revision WHERE origin_n IS NOT NULL").fetchone()[0] == 0


# --- 3. bundles: one version per record out, the personal version in ---

def _rows(folder) -> list[dict]:
    return [json.loads(line) for line in (folder / "atoms.jsonl").read_text(encoding="utf-8").splitlines() if line]


def test_an_export_holds_one_version_per_record_and_says_how_many_were_left_out(twins, tmp_path):
    b, p, t = twins["b"], twins["p"], twins["t"]
    folder = tmp_path / "out"
    both = bundle.Selection(refs=(f"atm:{p}", f"atm:{t}"))
    made = bundle.export(b.conn, store=b.store, folder=folder, selection=both, agent=b.agent)
    assert bundle.count(b.conn, both)["records"] == 1                   # the count says it before the file is made
    rows = _rows(folder)
    assert [r["id"] for r in rows] == [str(p)]                          # the personal one
    assert made["counts"]["left_out"] == 1 and "1 other versions" in made["warnings"][0]
    assert rows[0]["revision"]["content_hash"] == canon.content_hash(rows[0]["revision"]["payload"])


def test_a_full_export_of_a_cloud_crystal_speaks_wire_ids(twins, tmp_path):
    b, p, t = twins["b"], twins["p"], twins["t"]
    folder = tmp_path / "cloud"
    bundle.export(b.conn, store=b.store, folder=folder, selection=bundle.Selection(), agent=b.agent,
                  crystal=b.crystal, with_files=True)
    rows = {r["id"]: r for r in _rows(folder)}
    assert str(p) in rows and str(t) not in rows                         # the chosen crystal's version, by wire id
    for r in rows.values():
        assert r["revision"]["content_hash"] == canon.content_hash(r["revision"]["payload"])
        assert str(t) not in json.dumps(r)


def test_an_import_writes_to_the_personal_version_and_never_touches_the_cloud_row(twins, tmp_path):
    b, server, p, t = twins["b"], twins["server"], twins["p"], twins["t"]
    server_store = ObjectStore(tmp_path / "objects")
    admin = twins["world"]["admin"]["agent"]
    records.commit(server, [records.Item("atom", doc("Правка на сервере"), p)], agent=admin)
    folder = tmp_path / "from-server"
    bundle.export(server, store=server_store, folder=folder, selection=bundle.Selection(refs=(f"atm:{p}",)),
                  agent=admin)
    cloud_before = b.conn.execute("SELECT row_to_json(r)::text FROM atom_revision r WHERE atom_id = %s ORDER BY n",
                                  (t,)).fetchall()
    done = bundle.import_(b.conn, b.store, folder, agent=b.agent)
    assert done.counts["pending"] == 1                                   # the personal record gets a pending revision
    assert "Правка на сервере" in labels(b.conn, p)
    assert b.conn.execute("SELECT row_to_json(r)::text FROM atom_revision r WHERE atom_id = %s ORDER BY n",
                          (t,)).fetchall() == cloud_before


def test_a_record_only_the_cloud_has_comes_in_as_a_personal_one_with_origin(two, tmp_path):
    a, b, server = two["a"], two["b"], two["server"]
    w = rid(a.write(doc("Только в облаке")))
    a.exchange()
    b.exchange()
    assert b.conn.execute("SELECT crystal FROM atom WHERE id = %s", (w,)).fetchone()[0] == b.crystal
    folder = tmp_path / "cloud-only"
    bundle.export(server, store=ObjectStore(tmp_path / "objects"), folder=folder,
                  selection=bundle.Selection(refs=(f"atm:{w}",)), agent=two["world"]["admin"]["agent"])
    original = _rows(folder)[0]["revision"]["id"]
    cloud_before = b.conn.execute("SELECT row_to_json(a)::text FROM atom a WHERE id = %s", (w,)).fetchone()
    done = bundle.import_(b.conn, b.store, folder, agent=b.agent)
    assert done.counts["created"] == 1
    mine = b.conn.execute("SELECT a.id, a.crystal FROM atom a JOIN crystal c ON c.id = a.crystal "
                          "WHERE a.origin = %s AND c.id <> %s", (w, b.crystal)).fetchone()
    assert mine is not None and mine[0] != w
    assert b.conn.execute("SELECT parents FROM atom_revision WHERE atom_id = %s", (mine[0],)).fetchone()[0] == \
        [uuid.UUID(original)]
    assert b.conn.execute("SELECT found, cloud, crystal FROM version_pair WHERE mine = %s", (mine[0],)).fetchone() == \
        ("import", w, b.crystal)
    assert b.conn.execute("SELECT row_to_json(a)::text FROM atom a WHERE id = %s", (w,)).fetchone() == cloud_before
    again = bundle.import_(b.conn, b.store, folder, agent=b.agent)       # the same bundle again changes nothing
    assert again.counts["created"] == 0 and again.counts["unchanged"] == 1
