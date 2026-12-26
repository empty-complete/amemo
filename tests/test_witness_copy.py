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
        if "FROM source s" in sql and "verdict = ANY" in sql:
            return Rows([(0, "ok", 1, "sha256:" + "ab" * 32, "цитата", None)])
        return super().execute(sql, params)


def test_a_record_of_another_person_leaves_without_my_witness():
    # read-7 witness-programs-7: sending lost records again signed the checks of others as the sender's own
    kw = {"revision": uuid.uuid4(), "record_wire": str(uuid.uuid4()), "text": "vk1:x"}
    assert witness.make(Sent(OTHER), None, None, **kw) == []
    assert len(witness.make(Sent(ME), None, None, **kw)) == 1
    assert len(witness.make(Sent(None), None, None, **kw)) == 1
