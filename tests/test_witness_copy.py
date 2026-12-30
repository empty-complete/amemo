"""read-7 witness-programs-6: the copy does not take the server's word about whose check it is. An unsigned witness
in the reader's own name, or of a person whose key is known, is not stored; an unproved row never replaces a fitting
one. No database: a fake connection answers the few questions."""
import uuid

from amemo import witness

ME, OTHER, KEYED = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()


class Rows:
    def __init__(self, rows):
        self.rows = rows

    def fetchall(self):
        return self.rows

    def fetchone(self):
        return self.rows[0] if self.rows else None


class Conn:
    def __init__(self):
        self.written = []

    def execute(self, sql, params=()):
        if "state = 'own'" in sql and "SELECT id, person" in sql:
            return Rows([("ID-ME", ME)])
        if "FROM remote" in sql:
            return Rows([(ME,)])
        if "FROM person_key WHERE person" in sql:
            return Rows([(1,)] if params[0] == KEYED else [])
        if "FROM source s" in sql:
            return Rows([(0, "цитата", "sha256:" + "ab" * 32)])
        if sql.startswith("INSERT INTO source_witness"):
            self.written.append(params)
            return Rows([])
        raise AssertionError(sql)


def item(person):
    return {"claim": {"source": "0", "digest": "sha256:" + "ab" * 32, "quote": witness.quote_hash("цитата"),
                      "verdict": "ok", "at": "2026-12-26T00:00:00Z"}, "person": str(person)}


def test_an_unsigned_witness_in_my_name_or_of_a_keyed_person_is_not_stored():
    conn = Conn()
    assert witness.take_doc(conn, uuid.uuid4(), uuid.uuid4(), [item(ME), item(KEYED), item(OTHER)]) == 1
    [(wire, position, person, *_)] = conn.written
    assert person == OTHER


def test_an_unproved_row_never_replaces_a_fitting_one():
    conn = Conn()
    witness.take_doc(conn, uuid.uuid4(), uuid.uuid4(), [item(OTHER)])
    import inspect
    assert "source_witness.fits <> 'fits' OR EXCLUDED.fits = 'fits'" in inspect.getsource(witness._write)


class Sent(Conn):
    def __init__(self, person):
        super().__init__()
        self.person = person

    def execute(self, sql, params=()):
        if "SELECT cs.person" in sql:
            return Rows([(self.person,)])
        if "FROM source s" in sql and "was.verdict) = ANY" in sql:
            return Rows([(0, "ok", 1, "sha256:" + "ab" * 32, "цитата", None)])
        return super().execute(sql, params)


def test_a_record_of_another_person_leaves_without_my_witness():
    # read-7 witness-programs-7: sending lost records again signed the checks of others as the sender's own
    kw = {"revision": uuid.uuid4(), "record_wire": str(uuid.uuid4()), "text": "vk1:x"}
    assert witness.make(Sent(OTHER), None, None, **kw) == []
    assert len(witness.make(Sent(ME), None, None, **kw)) == 1
    assert len(witness.make(Sent(None), None, None, **kw)) == 1


class Keys(Conn):
    """KEYED has a known key, bound to the id ID-BOUND only; rows of source_witness to check again."""
    def __init__(self, rows=()):
        super().__init__()
        self.rows, self.gone, self.fit = list(rows), [], []

    def execute(self, sql, params=()):
        if "FROM person_key WHERE person" in sql and "AND id = %s" in sql:
            return Rows([(1,)] if params[0] == KEYED and params[1] == "ID-BOUND" else [])
        if "to_regclass" in sql:
            return Rows([("source_witness",)])
        if "FROM object_version" in sql:
            return Rows([("sha256:" + "ab" * 32,)])
        if sql.startswith("SELECT revision_wire, position, signed, sig FROM source_witness"):
            return Rows(self.rows)
        if sql.startswith("DELETE FROM source_witness"):
            self.gone.append(params)
            return Rows([])
        if sql.startswith("UPDATE source_witness"):
            self.fit.append(params)
            return Rows([])
        return super().execute(sql, params)


def signed(person, id_):
    from amemo import keys
    claim = {"what": "witness", "uid": str(person), "id": id_, "key": "not-a-key-id", "record": str(uuid.uuid4()),
             "text": "vk1:x", "source": "0", "digest": "sha256:" + "ab" * 32, "quote": witness.quote_hash("цитата"),
             "verdict": "ok", "at": "2026-12-26T00:00:00Z"}
    return {"signed": keys.canonical(claim), "sig": keys.b64url(b"not a signature")}


def test_read8_live_witness_4_a_signed_witness_of_a_keyed_person_needs_her_id():
    """A signature no key here can check is kept as unchecked only for a person without a known key, or for an id
    bound to her whose key has not come yet."""
    conn = Keys()
    items = [signed(KEYED, "ID-FOREIGN"), signed(KEYED, "ID-BOUND"), signed(OTHER, "ID-ANY")]
    assert witness.take_doc(conn, uuid.uuid4(), uuid.uuid4(), items, text="vk1:x") == 2
    assert sorted(str(p[2]) for p in conn.written) == sorted([str(KEYED), str(OTHER)])
    assert {p[10] for p in conn.written} == {"unchecked"}


def test_read8_live_witness_4_rows_are_checked_again_when_keys_come():
    from amemo import keys
    foreign, bound = signed(KEYED, "ID-FOREIGN"), signed(KEYED, "ID-BOUND")
    conn = Keys([("w1", 0, foreign["signed"], keys.unb64url(foreign["sig"])),
                 ("w2", 0, bound["signed"], keys.unb64url(bound["sig"]))])
    assert witness.rekey(conn, KEYED) == 1
    assert conn.gone == [("w1", 0, KEYED)] and conn.fit == []


def test_read8_live_witness_3_a_bundle_witness_counts_only_when_the_copy_would_keep_it():
    """The import keeps «Проверено» for a file not here only by a witness take_doc would keep: not one in the
    reader's own name, not an unsigned one of a person whose key is known here."""
    conn = Keys()
    src = {"object": f"obj:{uuid.uuid4()}", "object_version": 1, "quote": "цитата"}
    assert not witness.covers(conn, src, 0, [item(ME), item(KEYED)], {"kind": "note"})
    assert witness.covers(conn, src, 0, [item(OTHER)], {"kind": "note"})
