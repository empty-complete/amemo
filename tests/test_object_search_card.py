"""lit-17b: the search of «+ Источник» also asks the card of a file (no database: the query as built)."""
from amemo import lookup


class Conn:
    def __init__(self):
        self.sql, self.args = "", {}

    def execute(self, sql, args=None):
        self.sql, self.args = sql, args or {}
        return self

    def fetchall(self):
        return []


def test_every_word_of_the_query_is_asked_of_the_card():
    conn = Conn()
    assert lookup.object_search(conn, "  Петров   2019 ")["items"] == []
    assert "cite_key" in conn.sql and "cs.quote IS NULL" in conn.sql and "ca.kind = 'document'" in conn.sql
    assert conn.args["q"] == "Петров   2019" and conn.args["w0"] == "Петров" and conn.args["w1"] == "2019"
    assert "%(w0)s" in conn.sql and "%(w1)s" in conn.sql
    conn = Conn()
    lookup.object_search(conn, None)
    assert "cite_key" not in conn.sql
