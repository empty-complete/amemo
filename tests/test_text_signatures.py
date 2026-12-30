"""Подпись текста уходит и хранится (net-11, первая половина; «Личность» 6, «Подпись текста»; общая страница,
раздел 2, «Чья подпись у текста»). На экране ничего не меняется: текст принят всегда, подпись — kept или refused.

Без базы: ключ версии без файлов — тот же vk1, повтор правки — тот же запрос (signature вынута до хэша), сервер без
signatures подписи не получает. С базой: подпись уходит с push, сервер её хранит, второй участник получает её в
документе ревизии, роль по строкам 1, 2 и 5, плохая подпись — refused, а текст записан."""
import uuid

import pytest

from amemo import api, keys, text_signatures
from amemo.versions import content


# --- без базы ---

class _NoRows:
    """Соединение, у которого ни о чём не спрашивают: тело без файлов."""

    def execute(self, *_a, **_k):                       # pragma: no cover — вызов значит ошибку теста
        raise AssertionError("text_key of a body without files asks the base nothing")


BODY = {"kind": "note", "label": {"ru": "Сушка ели"}, "body": {"ru": "Ель сохнет за 14 дней при 20 °C."},
        "about": ["atm:0193b7c2-0000-7000-8000-0000000000a1"]}


def test_text_key_of_a_body_without_files_is_its_version_key():
    assert text_signatures.text_key(_NoRows(), None, BODY) == content.version_key(BODY, ids={})
    assert text_signatures.text_key(_NoRows(), None, BODY).startswith("vk1:")


def test_a_repeat_is_the_same_request_the_signature_is_taken_out():
    one = keys.sign_claim(keys.derive(b"\1" * 32, "computer"), {"what": "text", "at": "2026-12-26T10:00:00Z",
                          "as": "author", "uid": str(uuid.UUID(int=1)), "id": "x" * 43, "key": "y" * 43,
                          "record": "r", "base": None, "text": "vk1:0"})
    two = {**one, "sig": one["sig"][::-1]}
    first = [{"target": "atom", "record_id": "r", "base_revision": 2, "payload": BODY, "signature": one}]
    again = [{"target": "atom", "record_id": "r", "base_revision": 2, "payload": BODY, "signature": two}]
    sig1, out1 = api._take_signatures(first)
    sig2, out2 = api._take_signatures(again)
    assert out1 == out2 == [{"target": "atom", "record_id": "r", "base_revision": 2, "payload": BODY}]
    assert sig1 == {"r": (one, 2)} and sig2 == {"r": (two, 2)}
    assert "signature" in first[0]                      # тело запроса не меняется на месте


def test_a_server_without_signatures_gets_no_signature():
    assert not text_signatures.can_sign(None)
    assert not text_signatures.can_sign({"features": ["keys"], "key_sets": [keys.SET]})
    assert not text_signatures.can_sign({"features": ["signatures"], "key_sets": ["other"]})
    assert text_signatures.can_sign({"features": ["keys", "signatures"], "key_sets": [keys.SET]})


def test_no_role_no_signature():
    assert text_signatures.sign(_NoRows(), None, record="r", base=None, text="vk1:0", as_=None) is None
    assert text_signatures.sign(_NoRows(), None, record="r", base=None, text="vk1:0", as_="boss") is None


# Таблица «Чья подпись у текста» (общая страница, раздел 2): по случаю на каждую из 13 строк. Признаки собирают
# role() (строки 1–6, 11), drafts.deliver и http_v1.submit (typed), sign_revision и api._sync_route (12, 13);
# комната (8–10) и cards.origin (7) приходят с net-15 и литературой — до них их признаков нет.
ROWS = [
    (1, {"typed": True, "writer": "person:anna"}, "author"),
    (2, {"writer": "model:claude"}, "agent"),
    (3, {"writer": "person:anna"}, "sender"),                                   # «Взять эту», «Объединить»
    (4, {"writer": "model:claude", "restored": True}, "sender"),                # возврат прежней ревизии
    (5, {"writer": "model:claude", "imported": True}, "sender"),                # подборка, Markdown, Zotero
    (6, {"rename": "agent", "typed": True}, "agent"),                           # роль ревизии под переименованием
    (7, {"card": None, "writer": "model:claude"}, "sender"),                    # cards.origin ещё нет
    (8, {"room": {"with": ["u2"], "unknown": False}, "typed": True}, "together"),
    (9, {"in_room": True, "typed": True}, None),
    (10, {"writer": "person:anna", "received": True}, "sender"),                # «Своя версия» общего текста
    (11, {"before": "agent", "typed": True}, "agent"),                          # потерянная — прежняя роль
    (12, {"typed": True, "server_id": False}, None),                            # нет id сервера, ключа нет
    (13, {"composed": True, "typed": True}, None),                              # составил сервер
]


@pytest.mark.parametrize("row,facts,want", ROWS, ids=[f"row{r[0]}" for r in ROWS])
def test_whose_signature_a_text_carries(row, facts, want):
    assert text_signatures.decide(**facts) == want


def test_the_table_has_its_nuances():
    """8: менял только записавший — author, буквы неизвестно чьи — без подписи; 11: общий — без подписи;
    7: у карточки решает её происхождение; 12: подписывать нечем."""
    assert text_signatures.decide(room={"with": [], "unknown": False}) == "author"
    assert text_signatures.decide(room={"with": ["u2"], "unknown": True}) is None
    assert text_signatures.decide(before="together") is None
    assert text_signatures.decide(card="author") == "author"
    assert text_signatures.decide(typed=True, key=False) is None
    assert text_signatures.decide(writer="model:claude", received=True) == "sender"


# --- с базой: сервер и два участника ---

pytest_plugins = ["test_team_service", "sync_support"]


@pytest.fixture
def signing(two, tmp_path, monkeypatch):
    """Участник a с ключом на этом компьютере: служба a — своя (person_keys.HOME)."""
    from amemo import keyfile, person_keys

    a = two["a"]
    state = tmp_path / "state-alex"
    keyfile.make(a.conn, state, uuid.UUID(str(a.uid)))
    monkeypatch.setattr(person_keys, "HOME", [state])
    a.exchange()                                        # id и ключ компьютера — на сервере до первого текста
    return two


def _published(member, *payloads, agent=None):
    from sync_support import publish
    written = api.submit(member.conn, member.store, member.docs, agent=agent or member.agent,
                         proposals=[{"target": "atom", "payload": p} for p in payloads], typed=agent is None)
    refs = [r["ref"] for r in written["records"]]
    publish(member, refs)
    member.exchange()
    return written


def _server_rows(two):
    return two["server"].execute("SELECT s.revision, s.role, s.signed, s.fits, r.payload FROM revision_signature s "
                                 "JOIN atom_revision r ON r.id = s.revision ORDER BY s.first_seen").fetchall()


def test_a_published_text_is_signed_kept_on_the_server_and_carried_to_the_other_member(signing):
    from sync_support import doc
    two = signing
    a, b = two["a"], two["b"]
    _published(a, doc("Сушка ели"))
    rows = _server_rows(two)
    assert len(rows) == 1
    revision, role, signed, fits, payload = rows[0]
    claim = keys.parse_signed(signed)
    assert role == "author" and fits is True and claim["as"] == "author" and claim["base"] is None
    assert claim["text"] == text_signatures.text_key(two["server"], None, payload)
    # ключ компьютера отмечен (keys.used), и компьютер этого ключа — в документе person
    assert two["server"].execute("SELECT used FROM computer_key WHERE key = %s", (claim["key"],)).fetchone()[0]
    b.exchange()
    copy = b.conn.execute("SELECT s.signed, r.payload FROM revision_signature s JOIN atom_revision r "
                          "ON r.id = s.revision").fetchall()
    assert [c[0] for c in copy] == [signed]
    assert text_signatures.text_key(b.conn, None, copy[0][1]) == claim["text"]
    # своя ревизия a тоже помнит свою подпись: потерянная правка уйдёт с той же ролью
    assert a.conn.execute("SELECT role FROM revision_signature").fetchall() == [("author",)]


def test_a_text_of_a_model_is_signed_as_agent_and_a_bundle_text_as_sender(signing):
    from sync_support import doc
    two = signing
    _published(two["a"], doc("Ель от модели"), agent="model:claude")
    roles = [r[1] for r in _server_rows(two)]
    assert roles == ["agent"]


class _Counted:
    """A connection that counts its statements."""

    def __init__(self, conn):
        self.conn, self.n = conn, 0

    def execute(self, *a, **k):
        self.n += 1
        return self.conn.execute(*a, **k)


def test_the_roles_of_a_unit_are_read_together_and_are_those_of_each_revision(signing):
    """Sending 2000 records read the whole check report of their package once for each of them: about 40 seconds."""
    from amemo import tags
    from sync_support import doc
    a = signing["a"]

    def written(*payloads, agent=None):
        made = api.submit(a.conn, a.store, a.docs, agent=agent or a.agent, typed=agent is None,
                          proposals=[{"target": "atom", "payload": p} for p in payloads])
        return [r[0] for r in a.conn.execute("SELECT id FROM atom_revision WHERE changeset_id = %s",
                                             (made["changeset_id"],)).fetchall()]

    typed = written(doc("Ель одна"), doc("Ель две", body={"ru": "Срок  14 дней."}),
                    {**doc("Ель три"), "tags": ["ель"]})
    model = written(doc("Сосна от модели"), agent="model:claude")
    tags.rename(a.conn, "ель", "ёлка", agent=a.agent)           # a rename keeps the role of the text under it
    [untidy] = a.conn.execute("SELECT atom_id FROM atom_current WHERE payload->'label'->>'ru' = 'Ель две'").fetchone()
    assert tags.tidy(a.conn, untidy, 1, agent=a.agent) == (2, True)             # and a tidied layout too
    renamed = [r[0] for r in a.conn.execute("SELECT r.id FROM atom_revision r JOIN changeset c ON c.id = "
                                            "r.changeset_id WHERE c.report_format IN ('amem.tags/1', 'amem.form/1')")]
    assert len(typed) == 3 and len(model) == 1 and len(renamed) == 2
    everything = typed + model + renamed
    want = {**{r: "author" for r in typed + renamed}, model[0]: "agent"}
    many, few = _Counted(a.conn), _Counted(a.conn)
    assert text_signatures.roles(many, everything) == want
    assert {r: text_signatures.role(a.conn, r) for r in everything} == want
    text_signatures.roles(few, [typed[0], model[0], renamed[0]])
    assert many.n == few.n                                        # no question for each record
    gone = uuid.uuid4()
    assert text_signatures.roles(a.conn, [gone]) == {gone: None} and text_signatures.role(a.conn, gone) is None


def test_the_wire_ids_of_a_unit_are_read_together_and_are_those_of_each_record(signing):
    from amemo import sync
    from amemo.sync_ids import Ids
    from sync_support import doc
    a = signing["a"]
    written = _published(a, doc("Пихта одна"), doc("Пихта две"))
    refs = [uuid.UUID(r["record_id"]) for r in written["records"]] + [uuid.uuid4()]
    remote = sync.get(a.conn, "team")
    counted, single = _Counted(a.conn), Ids(a.conn, remote.id, remote.crystal)
    together = Ids(counted, remote.id, remote.crystal)
    together.prime(refs)
    assert [together.record_wire(r) for r in refs] == [single.record_wire(r) for r in refs]
    assert counted.n == 1


def test_a_bad_signature_is_refused_and_the_text_is_written(signing, monkeypatch):
    from sync_support import doc
    two = signing
    real = text_signatures.sign

    def spoiled(*a, **k):
        env = real(*a, **k)
        return {**env, "sig": env["sig"][:-4] + ("AAAA" if not env["sig"].endswith("AAAA") else "BBBB")}

    monkeypatch.setattr(text_signatures, "sign", spoiled)
    written = _published(two["a"], doc("Подменённая подпись"))
    assert _server_rows(two) == []
    ref = written["records"][0]["record_id"]
    assert two["server"].execute("SELECT count(*) FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
                                 "WHERE a.origin = %s OR a.id = %s", (ref, ref)).fetchone()[0] >= 1


def test_a_server_without_the_feature_gets_no_signature_field(signing, monkeypatch):
    from amemo import sync_docs
    from sync_support import doc
    two = signing
    monkeypatch.setattr(sync_docs, "FEATURES", tuple(f for f in sync_docs.FEATURES if f != "signatures"))
    _published(two["a"], doc("Прежний сервер"))
    assert _server_rows(two) == []


def test_an_edit_sent_twice_with_one_client_key_keeps_one_revision_and_one_signature(signing):
    from sync_support import doc
    two = signing
    a = two["a"]
    written = _published(a, doc("Правка дважды"))
    record = written["records"][0]["record_id"]
    edit = [{"target": "atom", "record_id": record, "base_revision": 1, "payload": doc("Правка дважды, новая")}]
    first = api.submit(a.conn, a.store, a.docs, agent=a.agent, proposals=edit, client_key="edit-twice-1",
                       typed=True)
    again = api.submit(a.conn, a.store, a.docs, agent=a.agent, proposals=edit, client_key="edit-twice-1",
                       typed=True)
    assert again.get("replayed") is True and first["changeset_id"] == again["changeset_id"]
    assert [r[1] for r in _server_rows(two)] == ["author", "author"]      # публикация и одна правка


def test_an_edit_of_a_program_is_tidied_before_it_is_signed(signing):
    """Оформление поправляет компьютер программы, до подписи: на сервере подпись по-прежнему от этого текста. Прежний
    абзац человека — буква в букву."""
    from sync_support import doc
    two = signing
    a = two["a"]
    record = _published(a, doc("Сушка сосны", body={"ru": "Срок\u00a0 14 дней."}))["records"][0]["record_id"]
    api.submit(a.conn, a.store, a.docs, agent="model:claude", outside=True, tidy=True, proposals=[
        {"target": "atom", "record_id": record, "base_revision": 1,
         "payload": doc("Сушка сосны", body={"ru": "Срок\u00a0 14 дней.\n\nНужно:\n• штабель\n• навес"})}])
    _, role, _, fits, payload = _server_rows(two)[-1]
    assert (role, fits) == ("agent", True)
    assert payload["body"] == {"ru": "Срок\u00a0 14 дней.\n\nНужно:\n\n- штабель\n- навес"}


def test_words_of_a_program_the_server_lost_go_first_and_not_under_the_hand_of_the_person(signing):
    """Сервер восстановили из старой копии, а человек правит текст, который программа написала после неё."""
    from amemo import sync
    from sync_support import doc
    from test_sync_recheck import _lost_revision, _of_a_program
    two = signing
    a, b, server = two["a"], two["b"], two["server"]

    def edited(record, label) -> None:
        api.submit(a.conn, a.store, a.docs, agent=a.agent, typed=True, proposals=[
            {"target": "atom", "record_id": record, "base_revision": 2, "payload": doc(label)}])

    def texts(record, state="none") -> list:
        return server.execute(
            "SELECT r.payload->'label'->>'ru', c.agent, s.role FROM atom_revision r JOIN changeset c "
            "ON c.id = r.changeset_id LEFT JOIN revision_signature s ON s.revision = r.id WHERE r.atom_id = %s "
            "AND r.review_state = %s ORDER BY r.n", (record, state)).fetchall()

    record = str(_of_a_program(a, "Сушка дуба"))
    lost = _lost_revision(a, uuid.UUID(record), "Сушка дуба, по нормам", agent="model:claude")
    edited(record, "Сушка дуба, по нормам и опыту")
    assert texts(record)[1:] == [("Сушка дуба, по нормам", "model:claude.alex", "agent"),
                                 ("Сушка дуба, по нормам и опыту", a.agent, "author")]
    assert server.execute("SELECT 1 FROM atom_revision WHERE id = %s", (lost,)).fetchone()
    # новейший текст программы над текстом человека сервер оставляет ждать: подпись программы стоит и под ним
    record = _published(a, doc("Сушка клёна"))["records"][0]["record_id"]
    _lost_revision(a, uuid.UUID(str(record)), "Сушка клёна, по нормам", agent="model:claude")
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert texts(record, "pending") == [("Сушка клёна, по нормам", "model:claude.alex", "agent")]
    # над текстом человека слова программы ждали бы там решения, и правка стала бы расхождением: они уходят с ней
    record = _published(a, doc("Сушка ели"))["records"][0]["record_id"]
    _lost_revision(a, uuid.UUID(str(record)), "Сушка ели, по нормам", agent="model:claude")
    edited(record, "Сушка ели, по нормам и опыту")
    assert texts(record) == [("Сушка ели", a.agent, "author"), ("Сушка ели, по нормам и опыту", a.agent, "sender")]
    # сервер успел уйти вперёд: слова программы уходят с правкой, но человек их автором не назван
    record = _published(a, doc("Сушка липы"))["records"][0]["record_id"]
    b.exchange()
    _lost_revision(a, uuid.UUID(str(record)), "Сушка липы, по нормам", agent="model:claude")
    b.write(records=[(record, 1, doc("Сушка липы у коллеги"))])
    a.exchange()
    edited(record, "Сушка липы, по нормам и опыту")
    assert texts(record)[1:] == [("Сушка липы у коллеги", b.agent, None)]
    assert texts(record, "pending") == [("Сушка липы, по нормам и опыту", a.agent, "sender")]


# --- подборка: подписи и keys.jsonl (часть 8) ---

def test_a_bundle_carries_signatures_and_keys_and_the_import_keeps_only_a_fitting_one(signing, tmp_path):
    import json

    from amemo import bundle
    from sync_support import doc
    two = signing
    a, b = two["a"], two["b"]
    _published(a, doc("Подписанная ель"))
    b.exchange()
    signed, record = b.conn.execute("SELECT s.signed, r.atom_id FROM revision_signature s JOIN atom_revision r "
                                    "ON r.id = s.revision").fetchone()
    folder = tmp_path / "signed"
    made = bundle.export(b.conn, store=b.store, folder=folder, selection=bundle.Selection(refs=(f"atm:{record}",)),
                         agent=b.agent)
    assert made["format"] == bundle.FORMAT and bundle.KEYS_PART in made["parts"]      # остаётся /3
    row = json.loads((folder / "atoms.jsonl").read_text(encoding="utf-8").splitlines()[0])
    assert [s["signed"] for s in row["revision"]["signatures"]] == [signed]
    lines = [json.loads(x) for x in (folder / bundle.KEYS_PART).read_text(encoding="utf-8").splitlines()]
    assert [x["uid"] for x in lines] == [str(a.uid)]
    whats = sorted(keys.parse_signed(s["signed"])["what"] for s in lines[0]["keys"]["statements"])
    assert whats == ["computer", "person"]
    # третий человек: только cloud copy holds it here, so the import makes a personal record with the signature
    assert bundle.import_(b.conn, b.store, folder, agent=b.agent).counts["created"] == 1
    mine = b.conn.execute("SELECT r.id FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.origin = %s "
                          "AND a.crystal::text = %s", (row["id"], b.personal)).fetchone()[0]
    kept = b.conn.execute("SELECT signed, fits FROM revision_signature WHERE revision = %s", (mine,)).fetchall()
    assert kept == [(signed, True)] and text_signatures.check(b.conn, mine) is None
    # a signature that names another record, or another author, is not kept
    b.conn.execute("DELETE FROM revision_signature WHERE revision = %s", (mine,))
    items = row["revision"]["signatures"]
    assert text_signatures.take_bundled(b.conn, mine, items, record=str(uuid.uuid4()), author=None, proved=set()) == 0
    assert text_signatures.take_bundled(b.conn, mine, items, record=row["id"], author=str(b.uid), proved=set()) == 0
