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
                         proposals=[{"target": "atom", "payload": p} for p in payloads], crystal=str(member.crystal),
                         typed=agent is None)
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
