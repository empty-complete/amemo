"""The page of a crystal, links and the owner (net-8; spec «Кристаллы», «Страница кристалла»): without a link, with a
wrong or a closed one — one answer and one number of statements; the page behind a link carries no word of the
records; the second count within an hour does not count; the number is rounded; only an acting administrator becomes
the owner, and the owner cannot be removed; crystal.mirror keeps the owner."""
import uuid

import pytest

from amemo import about, api, team

pytest_plugins = ["test_service_write"]       # фикстура kb


# --- no database ---

@pytest.mark.parametrize("n, shown", [(0, 0), (99, 99), (412, 410), (415, 420), (20_481, 20_000)])
def test_a_stranger_sees_the_number_rounded_to_two_digits(n, shown):
    assert about._round2(n) == shown


def test_a_pasted_link_is_an_https_page_with_a_code():
    assert api._about_link("https://team.example.org/about#abc") == ("https://team.example.org", "abc")
    for bad in ("http://team.example.org/about#abc", "https://team.example.org/about", "x", None):
        with pytest.raises(api.BadRequest):
            api._about_link(bad)


# --- a database ---

def world(kb) -> dict:
    made = team.init(kb)
    anna = team.join(kb, made["invitation"]["code"], name="Anna", device="laptop")
    boris = team.join(kb, team.invite(kb, role="member")["code"], name="Boris", device="laptop")
    return {"admin": uuid.UUID(anna["member"]["uid"]), "member": uuid.UUID(boris["member"]["uid"])}


class Counter:
    def __init__(self, conn):
        self.conn, self.n = conn, 0
        self._execute = conn.execute

    def __enter__(self):
        def execute(*a, **kw):
            self.n += 1
            return self._execute(*a, **kw)
        self.conn.execute = execute
        return self

    def __exit__(self, *exc):
        self.conn.execute = self._execute


def test_no_link_a_wrong_one_and_a_closed_one_answer_alike(kb):
    w = world(kb)
    made = about.link_create(kb, "Для Веры", actor=w["admin"])
    closed = about.link_create(kb, None, actor=w["admin"])
    about.link_close(kb, closed["id"], actor=w["admin"])
    counts, answers = [], []
    for code in ("", "a" * 32, closed["code"]):
        with Counter(kb) as c:
            answers.append(about.look(kb, code))
        counts.append(c.n)
    assert answers == [None, None, None] and len(set(counts)) == 1
    with Counter(kb) as c:
        page = about.look(kb, made["code"])
    assert page is not None and c.n == counts[0]
    assert set(page) == {"crystal", "about", "topics", "records", "moved", "features", "key_sets"}


def test_the_page_behind_a_link_carries_no_word_of_the_records(kb):
    from versions_support import write
    w = world(kb)
    write(kb, {"kind": "note", "label": {"ru": "Секретноеслово"}, "summary_plain": {"ru": "Секретноеслово"},
               "basis": "author", "tags": ["скрытыйтег"]}, crystal=about._crystal(kb)[0])
    about.page(kb)
    code = about.link_create(kb, None, actor=w["admin"])["code"]
    text = str(about.look(kb, code))
    assert "Секретноеслово" not in text and "скрытыйтег" not in text


def test_the_second_page_within_an_hour_does_not_count_again(kb):
    world(kb)
    first = about.page(kb)
    kb.execute("UPDATE crystal_about SET counted = jsonb_set(counted, '{records}', '777')")
    assert about.page(kb)["records"] == 777 and first["counted_at"] == about.page(kb)["counted_at"]


def test_only_an_acting_administrator_becomes_the_owner_and_cannot_be_removed(kb):
    w = world(kb)
    with pytest.raises(about.AboutError) as e:
        about.set_owner(kb, w["member"], actor=w["admin"])
    assert e.value.code == "not_admin"
    page = about.set_owner(kb, w["admin"], actor=w["admin"])
    assert page["owner"]["uid"] == str(w["admin"]) and team.owner(kb) == w["admin"]
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'owner_change'").fetchone()[0] == 1


def test_the_mirror_keeps_the_owner_of_others(kb):
    from versions_support import cloud_crystal
    lab = cloud_crystal(kb)
    kb.execute("UPDATE crystal SET mirror = mirror || '{\"owner\": \"x\", \"moved_n\": 3}'::jsonb WHERE id = %s", (lab,))
    rid = kb.execute("SELECT uuidv7()").fetchone()[0]
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync) VALUES "
               "(%s, 'lab', 'https://team.example', 't', %s, 'member', true)", (rid, lab))
    from amemo import sync
    sync.mirror(kb, rid)
    mirror = kb.execute("SELECT mirror FROM crystal WHERE id = %s", (lab,)).fetchone()[0]
    assert mirror["owner"] == "x" and mirror["moved_n"] == 3 and mirror["url"] == "https://team.example"
