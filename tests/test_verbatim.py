"""Requirement L1: the author's exact text and its language survive capture, the full editor, search, backup and
bundles, while the canonical body (NFC), content_hash and search keys of every revision stay as they were."""
import json
import unicodedata
import uuid

import psycopg
import pytest

from amemo import api, backup, bundle, canon, db, records, verbatim
from amemo.records import Item

OWNER = "person:ann"
V1 = "/api/v1"
ORIGIN = {"Sec-Fetch-Site": "same-origin", "Origin": "http://127.0.0.1:8767"}

NFD = "Кафе\u0301 у моста\n\n  второй абзац, e\u0301 и пробелы  \n"   # decomposed, as macOS or a PDF gives it
RU = "Журнал измерений\n\n  Датчик в мастерской, проба 12.  \n"
EN = "Check the mast  \n\n  after the wind, #rig @shed  "
MIXED = "Проверить API endpoint после deploy\nи записать latency"


def points(text):
    return [hex(ord(c)) for c in text]


def capture_payload(text, slot):
    """What quick capture sends: one text in the slot of its letters, the first line as the title."""
    label = {slot: text.strip().split("\n")[0]}
    return {"ref": "@n0", "kind": "note", "basis": "author", "label": label, "summary_plain": label,
            "body": {slot: text}}


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


# --- module ---

def test_collect_keeps_only_what_nfc_changed_and_apply_never_changes_meaning():
    original = {"label": {"ru": "Cafe\u0301"}, "body": {"ru": "plain", "en": "cafe\u0301"},
                "sources": [{"quote": "e\u0301"}], "tags": ["x"]}
    body = {"label": {"ru": "Caf\u00e9"}, "body": {"ru": "plain", "en": "café"}, "sources": [{"quote": "é"}],
            "tags": ["x"]}
    strings = verbatim.collect(original, body)
    assert strings == {"label.ru": "Cafe\u0301", "body.en": "cafe\u0301", "sources[0].quote": "e\u0301"}
    assert verbatim.apply(body, strings) == original
    assert body["label"]["ru"] == "Caf\u00e9"                                   # the input is not changed
    # a string that no longer matches the body (other words, damaged row, wrong path) is ignored
    assert verbatim.apply(body, {"label.ru": "Друго\u0301е", "body.xx": "a", "tags[5]": "b", "..": "c"}) == body


# --- capture through the service ---

def _session(client):
    assert client.get(f"{V1}/session", headers=ORIGIN).status_code == 200


def _submit(client, payload, key):
    return client.post(f"{V1}/submit", headers=ORIGIN,
                       json={"proposals": [{"target": "atom", "payload": payload}], "links": [], "client_key": key})


@pytest.mark.parametrize("text,slot", [(NFD, "ru"), (RU, "ru"), (EN, "en"), (MIXED, "ru"),
                                     ("Съе\u0308мка в саду", "ru"), ("cafe\u0301 near home", "en")],
                         ids=["nfd", "russian", "english", "mixed", "decomposed-yo", "decomposed-acute"])
def test_capture_first_read_update_and_search_keep_the_exact_text(serve, pg, text, slot):
    db.prepare(pg)
    client = serve({"AMEMO_AGENT": OWNER})
    _session(client)
    made = _submit(client, capture_payload(text, slot), f"draft:{uuid.uuid4().hex}:0000000000000001")
    assert made.status_code == 200, made.text
    ref = made.json()["records"][0]["ref"]

    first = client.get(f"{V1}/records/{ref}", headers=ORIGIN).json()
    assert first["payload"]["body"] == {slot: text}
    assert points(first["payload"]["body"][slot]) == points(text)
    assert first["payload"]["label"] == {slot: text.strip().split("\n")[0]}

    # the canonical revision did not change: NFC body, the same hash rules, no other slot invented
    row = pg.execute("SELECT payload, content_hash FROM atom_current WHERE atom_id = %s",
                     (uuid.UUID(ref.split(":")[1]),)).fetchone()
    assert row[0]["body"] == {slot: unicodedata.normalize("NFC", text)}
    assert row[1] == canon.content_hash(row[0])

    # full editor: the record comes back exact, a second language is added, the first one is untouched
    other, title = ("ru", "Второй язык") if slot == "en" else ("en", "Second language")
    edited = {**first["payload"], "label": {**first["payload"]["label"], other: title}}
    upd = client.post(f"{V1}/submit", headers=ORIGIN, json={"proposals": [
        {"target": "atom", "record_id": ref.split(":")[1], "base_revision": first["revision"], "payload": edited}],
        "links": []})
    assert upd.status_code == 200, upd.text
    second = client.get(f"{V1}/records/{ref}", headers=ORIGIN).json()
    assert second["revision"] == first["revision"] + 1
    assert second["payload"]["body"] == {slot: text} and points(second["payload"]["body"][slot]) == points(text)
    assert second["payload"]["label"] == {slot: first["payload"]["label"][slot], other: title}
    old = client.get(f"{V1}/records/{ref}", headers=ORIGIN, params={"revision": 1}).json()
    assert old["payload"]["body"] == {slot: text}

    # search finds it by the composed and by the decomposed spelling, under either interface language
    word = text.strip().split()[0]
    for q in {word, unicodedata.normalize("NFC", word), unicodedata.normalize("NFD", word)}:
        for lang in ("ru", "en"):
            found = client.get(f"{V1}/search", headers={**ORIGIN, "Accept-Language": lang}, params={"q": q}).json()
            assert ref in [i["ref"] for i in found["items"]], (q, lang)


def test_rejected_then_retried_capture_lands_once_with_the_exact_text(serve, pg):
    db.prepare(pg)
    client = serve({"AMEMO_AGENT": OWNER})
    _session(client)
    key = f"draft:{uuid.uuid4().hex}:00000000000000aa"
    bad = {**capture_payload(NFD, "ru"), "kind": "no_such_kind"}
    rejected = _submit(client, bad, key)
    assert 400 <= rejected.status_code < 500
    assert pg.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
    ok = _submit(client, capture_payload(NFD, "ru"), f"{key[:-2]}bb")
    again = _submit(client, capture_payload(NFD, "ru"), f"{key[:-2]}bb")      # the response was lost: replay
    assert ok.status_code == 200 and again.status_code == 200, (ok.text, again.text)
    assert again.json()["records"][0]["ref"] == ok.json()["records"][0]["ref"]
    assert pg.execute("SELECT count(*) FROM atom").fetchone()[0] == 1
    got = client.get(f"{V1}/records/{ok.json()['records'][0]['ref']}", headers=ORIGIN).json()
    assert points(got["payload"]["body"]["ru"]) == points(NFD)


# --- revisions ---

def _note(text, slot="ru", record_id=None):
    return Item("atom", {"kind": "note", "basis": "author", "label": {slot: text.split("\n")[0]},
                         "summary_plain": {slot: text.split("\n")[0]}, "body": {slot: text}}, record_id=record_id)


def test_same_words_in_other_code_points_are_a_new_revision_and_revert_brings_them_back(kb):
    rid = records.commit(kb, [_note(NFD)], agent=OWNER).revisions[0].record_id
    ref = f"atm:{rid}"
    nfc = unicodedata.normalize("NFC", NFD)
    retyped = records.commit(kb, [_note(nfc, record_id=rid)], agent=OWNER).revisions[0]
    assert retyped.created and retyped.n == 2                       # otherwise the NFD original would stay
    assert api.record(kb, ref)["payload"]["body"]["ru"] == nfc
    same = records.commit(kb, [_note(nfc, record_id=rid)], agent=OWNER).revisions[0]
    assert not same.created                                          # a true repeat is still no revision
    hashes = [h for (h,) in kb.execute("SELECT content_hash FROM atom_revision WHERE atom_id = %s ORDER BY n",
                                       (rid,))]
    assert hashes[0] == hashes[1]                                    # the hash is the hash of the words
    cs = kb.execute("SELECT changeset_id FROM atom_revision WHERE atom_id = %s AND n = 2", (rid,)).fetchone()[0]
    records.revert(kb, cs, agent=OWNER, reason="back")
    assert points(api.record(kb, ref)["payload"]["body"]["ru"]) == points(NFD)


def test_records_written_before_the_migration_read_as_before(kb):
    """A revision without a verbatim row (every revision of an older base) reads exactly as stored."""
    rid = records.commit(kb, [_note(RU)], agent=OWNER).revisions[0].record_id
    assert kb.execute("SELECT count(*) FROM revision_verbatim").fetchone()[0] == 0
    view = api.record(kb, f"atm:{rid}")
    stored = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert view["payload"] == stored
    records.commit(kb, [_note(NFD)], agent=OWNER)
    with pytest.raises(psycopg.errors.RaiseException):                  # kept like the revisions themselves
        kb.execute("DELETE FROM revision_verbatim")


# --- bundles and backups ---

def _export(conn, store, folder):
    return bundle.export(conn, store=store, folder=folder, selection=bundle.Selection(), agent=OWNER,
                         with_files=False, with_history=True)


def test_bundle_round_trip_keeps_exact_strings_and_old_bundles_still_import(pg, pg2, store, store2, tmp_path):
    db.prepare(pg)
    db.prepare(pg2)
    nfd = records.commit(pg, [_note(NFD)], agent=OWNER).revisions[0].record_id
    en = records.commit(pg, [_note(EN, "en")], agent=OWNER).revisions[0].record_id
    _export(pg, store, tmp_path / "b")
    rows = [json.loads(line) for line in (tmp_path / "b" / "atoms.jsonl").read_text(encoding="utf-8").splitlines()]
    by_id = {row["id"]: row for row in rows}
    # Cyrillic "е" + U+0301 has no composed form, so only the body (with Latin "e" + U+0301) needs a verbatim string
    assert by_id[str(nfd)]["revision"]["verbatim"] == {"body.ru": NFD}
    assert by_id[str(nfd)]["revision"]["payload"]["body"]["ru"] == unicodedata.normalize("NFC", NFD)
    assert "verbatim" not in by_id[str(en)]["revision"]

    bundle.import_(pg2, store2, tmp_path / "b", agent=OWNER)
    assert points(api.record(pg2, f"atm:{nfd}")["payload"]["body"]["ru"]) == points(NFD)
    assert api.record(pg2, f"atm:{en}")["payload"]["body"] == {"en": EN}
    # another base records the exporter's hash in provenance; the exact bytes come back beside the NFC body
    payload, local_hash = pg2.execute("SELECT payload, content_hash FROM atom_current WHERE atom_id = %s",
                                      (nfd,)).fetchone()
    assert payload["provenance"]["origin_revision_hash"] == by_id[str(nfd)]["revision"]["content_hash"]
    assert local_hash == canon.content_hash(payload)
    assert payload["body"]["ru"] == unicodedata.normalize("NFC", NFD)
    exact = api.record(pg2, f"atm:{nfd}")["payload"]["body"]["ru"].encode("utf-8")
    assert exact == NFD.encode("utf-8") and exact != unicodedata.normalize("NFC", NFD).encode("utf-8")


def test_backup_restore_keeps_exact_strings(pgdb, tmp_path):
    src, dst = pgdb(), pgdb()
    with db.connect(src) as conn:
        db.prepare(conn)
        rid = records.commit(conn, [_note(NFD)], agent=OWNER).revisions[0].record_id
        before = conn.execute("SELECT content_hash FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    made = backup.create(src, tmp_path / "bk")
    backup.restore(made["manifest"], dst)
    with db.connect(dst) as conn:
        assert points(api.record(conn, f"atm:{rid}")["payload"]["body"]["ru"]) == points(NFD)
        assert conn.execute("SELECT content_hash FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0] == before
