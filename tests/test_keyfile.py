"""Личный ключ на диске, файл ключа, 12 слов, ввести и новый ключ (net-5; спецификация
2026-12-24-amemo-person-keys-design, «Ключ дома», «Сохранить», «Ввести ключ», «Новый ключ», «Сбои»).

Каждая строка таблицы «файл и база» — свой тест; обрыв сохранения на каждом шаге; секрета нет ни в журнале, ни в тексте
ошибки, ни в базе (значит, и в её копии), ни в ответе модели или агента."""
import json
import logging
import os
import re
import uuid
from pathlib import Path

import pytest
from psycopg.types.json import Jsonb

import contract
from amemo import backup, identity, keyfile, keys
from test_service_core import tokens_file
from test_service_write import PERSON, V1, problem

pytest_plugins = ["test_service_write", "test_cli"]     # фикстуры kb, start, env

PASSWORD = "липа-Кедр-47-ольха"
OTHER = "совсем-другой-пароль-9"


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    """Argon2id на нижнем пределе чтения (64 МиБ) и свой счёт неверных паролей у каждого теста."""
    monkeypatch.setattr(keyfile, "KDF", {**keyfile.KDF, "memory": keyfile.READ_MEMORY[0]})
    monkeypatch.setattr(keyfile, "GUARD", keyfile._Guard())


@pytest.fixture
def state(tmp_path):
    return tmp_path / "state"


@pytest.fixture
def me(kb):
    return identity.ensure(kb, PERSON)


def own_rows(kb):
    return kb.execute("SELECT id, state FROM person_key WHERE crystal IS NULL ORDER BY since, id").fetchall()


def doc(state):
    return json.loads((keyfile.folder(state) / keyfile.NAME).read_text(encoding="utf-8"))


def put(state, data):
    (keyfile.folder(state) / keyfile.NAME).write_text(json.dumps(data), encoding="utf-8")


def secret_of(state) -> bytes:
    return keys.unb64url(doc(state)["person"]["secret"])


def locked(kb, state, me):
    keyfile.make(kb, state, me)
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    keyfile.saved(kb, state, me, document, PASSWORD)
    return document


def sealed(secret: bytes, password: str, uid, name: str) -> dict:
    """Файл ключа другого компьютера, сделанный тем же кодом, что «Сохранить»."""
    return keyfile._seal(secret, keyfile.password_bytes(password), {"uid": str(uid), "name": name, "crystals": []})


def other_id(n: int = 7) -> str:
    return keys.derive(bytes([n]) * 16, "identity").id()


# --- таблица «файл и база» ---

def test_no_file_and_no_row_is_the_first_start(kb, state, me):
    assert keyfile.settle(kb, state, me)["state"] == "none"
    assert own_rows(kb) == []
    assert not keyfile.folder(state).exists()                    # ключ человека сам не делается


def test_file_without_row_and_the_same_base_binds_the_key_to_own_uid(kb, state, me):
    made = keyfile.make(kb, state, me)
    kb.execute("DELETE FROM person_key")                         # старая копия базы: строки нет
    found = keyfile.settle(kb, state, me)
    assert found == {"state": "open", "id": made["id"], "saved": None}
    assert kb.execute("SELECT person, id, state FROM person_key").fetchall() == [(me, made["id"], "own")]


def test_file_and_a_row_with_another_id_trusts_the_file(kb, state, me):
    made = keyfile.make(kb, state, me)
    kb.execute("UPDATE person_key SET id = %s WHERE state = 'own'", (other_id(),))
    assert keyfile.settle(kb, state, me)["id"] == made["id"]
    assert set(own_rows(kb)) == {(other_id(), "replaced"), (made["id"], "own")}
    assert keyfile.view(kb, state, me)["was"] == [{"id": other_id(), "shown": keys.shown(other_id())}]


def test_file_of_another_base_does_not_sign(kb, state, me):
    made = keyfile.make(kb, state, me)
    data = doc(state)
    put(state, {**data, "base": str(uuid.uuid4())})
    found = keyfile.settle(kb, state, me)
    assert found["state"] == "missing"                           # «Ключа здесь нет»
    assert own_rows(kb) == [(made["id"], "own")]                 # база не тронута


def test_no_file_and_a_row_makes_no_new_key(kb, state, me):
    keyfile.make(kb, state, me)
    (keyfile.folder(state) / keyfile.NAME).unlink()
    assert keyfile.settle(kb, state, me)["state"] == "missing"
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.make(kb, state, me)
    assert refused.value.code == "key_exists"
    assert not (keyfile.folder(state) / keyfile.NAME).exists()


@pytest.mark.parametrize("damage", ["{not json", '{"format": "amem.keys/1"}', "[]", ""])
def test_a_damaged_file_is_set_aside_with_the_date_and_counts_as_none(kb, state, me, damage):
    keyfile.make(kb, state, me)
    (keyfile.folder(state) / keyfile.NAME).write_text(damage, encoding="utf-8")
    assert keyfile.settle(kb, state, me)["state"] == "missing"   # строка в базе есть, файла «нет»
    aside = [p.name for p in keyfile.folder(state).iterdir()]
    assert keyfile.NAME not in aside
    assert len(aside) == 1 and re.fullmatch(r"person-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.broken\.json", aside[0])
    assert (keyfile.folder(state) / aside[0]).read_text(encoding="utf-8") == damage


def test_a_damaged_file_without_a_row_is_the_first_start(kb, state, me):
    keyfile.folder(state).mkdir(parents=True)
    (keyfile.folder(state) / keyfile.NAME).write_text("{", encoding="utf-8")
    assert keyfile.settle(kb, state, me)["state"] == "none"


# --- файл на диске ---

@pytest.mark.skipif(os.name != "posix", reason="права папки — POSIX")
def test_folder_0700_and_file_0600(kb, state, me):
    keyfile.make(kb, state, me)
    assert keyfile.folder(state).stat().st_mode & 0o777 == 0o700
    assert (keyfile.folder(state) / keyfile.NAME).stat().st_mode & 0o777 == 0o600


def test_person_json_has_the_format_of_the_design(kb, state, me):
    made = keyfile.make(kb, state, me)
    data = doc(state)
    assert data["format"] == "amem.keys/1" and data["set"] == "mldsa44-ed25519"
    assert data["base"] == kb.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()[0]
    assert keys.valid_id(data["computer"]["id"]) and len(keys.unb64url(data["computer"]["secret"])) == 32
    assert data["person"]["state"] == "open" and data["person"]["id"] == made["id"]
    assert len(secret_of(state)) == 16 and data["person"]["saved"] is None


def test_a_write_broken_off_keeps_the_previous_file(kb, state, me, monkeypatch):
    keyfile.make(kb, state, me)
    before = (keyfile.folder(state) / keyfile.NAME).read_bytes()

    def broken(*a, **k):
        raise OSError("disk full")
    monkeypatch.setattr(keyfile.os, "replace", broken)
    with pytest.raises(keyfile.KeyfileError) as refused:              # «На этом компьютере не работает», не 500
        keyfile.write(state, {**doc(state), "base": "x"})
    assert refused.value.code == "no_work" and refused.value.status == 503
    assert (keyfile.folder(state) / keyfile.NAME).read_bytes() == before
    assert sorted(p.name for p in keyfile.folder(state).iterdir()) == [keyfile.NAME]   # временного нет


def test_the_service_falling_between_file_and_row_binds_on_the_next_read(kb, state, me, monkeypatch):
    def fall(*a, **k):
        raise RuntimeError("the service stopped")
    monkeypatch.setattr(keyfile, "_bind", fall)
    with pytest.raises(RuntimeError):
        keyfile.make(kb, state, me)
    monkeypatch.undo()
    keyfile.GUARD = keyfile._Guard()
    assert own_rows(kb) == []
    assert keyfile.settle(kb, state, me)["state"] == "open"
    assert own_rows(kb) == [(doc(state)["person"]["id"], "own")]


# --- сохранить: два шага и обрыв на каждом ---

def test_save_gives_a_file_and_changes_nothing(kb, state, me):
    keyfile.make(kb, state, me)
    before = (keyfile.folder(state) / keyfile.NAME).read_bytes()
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    assert (keyfile.folder(state) / keyfile.NAME).read_bytes() == before        # отмена окна — «не сохранён»
    assert keyfile.settle(kb, state, me)["state"] == "open"
    assert document["format"] == "amem.secret/1" and document["kdf"]["name"] == "argon2id"
    assert document["kdf"]["passes"] == 3 and document["kdf"]["lanes"] == 1
    opened = keyfile.open_file(document, PASSWORD)
    assert opened["secret"] == secret_of(state) and opened["uid"] == me and opened["name"] == "Анна"
    assert keyfile.file_name(document["id"]) == f"amemo-key-{keys.shown(document['id'])[:4]}.json"


def test_the_saved_file_uses_256_mib_by_default(monkeypatch):
    monkeypatch.undo()                                            # без быстрого Argon2id этого файла
    assert keyfile.KDF == {"name": "argon2id", "memory": 262144, "passes": 3, "lanes": 1}


def test_saved_with_the_password_from_again_locks_the_key(kb, state, me):
    document = locked(kb, state, me)
    data = doc(state)["person"]
    assert data["state"] == "locked" and data["secret"] == "" and data["saved"] == document["at"]
    assert data["locked"] == document
    assert keyfile.settle(kb, state, me) == {"state": "locked", "id": document["id"], "saved": document["at"]}


def test_saved_with_another_password_keeps_the_key_open(kb, state, me):
    keyfile.make(kb, state, me)
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.saved(kb, state, me, document, OTHER)
    assert refused.value.code == "wrong_password"
    assert keyfile.settle(kb, state, me)["state"] == "open"


def test_the_file_saved_and_the_service_fell_before_saved_stays_open_and_the_file_works(kb, state, me):
    keyfile.make(kb, state, me)
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    # /saved не пришёл: служба упала
    assert keyfile.settle(kb, state, me)["state"] == "open"
    assert keyfile.open_file(document, PASSWORD)["secret"] == secret_of(state)


def test_a_key_that_changed_between_save_and_saved_is_refused(kb, state, me):
    keyfile.make(kb, state, me)
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    keyfile.renew(kb, state, me)
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.saved(kb, state, me, document, PASSWORD)
    assert refused.value.code == "changed"
    assert keyfile.settle(kb, state, me)["state"] == "open"


def test_a_locked_key_gives_the_same_file_again_without_a_password(kb, state, me):
    document = locked(kb, state, me)
    assert keyfile.save_document(kb, state, me, "Анна", None) == document         # файл потерян — тот же файл


def test_edited_open_fields_do_not_open(kb, state, me):
    keyfile.make(kb, state, me)
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.open_file({**document, "at": "2020-01-01T00:00:00Z"}, PASSWORD)
    assert refused.value.code == "wrong_password"


# --- пароль ---

@pytest.mark.parametrize("password, problem_", [
    ("короткий", {"code": "short", "count": 4}),
    ("12345678901234", {"code": "simple"}),
    ("aaaaaaaaaaaaab", {"code": "simple"}),                       # меньше 5 разных знаков
    ("qwertyuiop12", {"code": "simple"}),                         # ряд клавиатуры длиннее половины
    ("йцукенгшщзх7!", {"code": "simple"}),
    ("abcdefghijk-77", {"code": "simple"}),                       # алфавит
    ("Password1234", {"code": "simple"}),                         # список, без регистра, цифры в конце
    ("Administrator1", {"code": "simple"}),
    ("АннаПетрова12", {"code": "simple"}),                        # своё имя и не больше 4 знаков сверх него
    (PASSWORD, None),
    ("ветер над рекой 1", None),
])
def test_simple_passwords_are_refused(password, problem_):
    assert keyfile.password_problem(password, "Анна Петрова") == problem_


def test_the_password_is_nfc_before_argon2id(kb, state, me):
    keyfile.make(kb, state, me)
    composed = "ёлка-Сосна-47-ель"
    decomposed = "е\u0308лка-Сосна-47-ель"
    document = keyfile.save_document(kb, state, me, "Анна", composed)
    assert keyfile.open_file(document, decomposed)["secret"] == secret_of(state)


def test_five_wrong_passwords_pause_a_minute(kb, state, me):
    document = locked(kb, state, me)
    for _ in range(4):
        with pytest.raises(keyfile.KeyfileError):
            keyfile.open_file(document, OTHER)
    with pytest.raises(keyfile.KeyfileError):
        keyfile.open_file(document, OTHER, quiet=True)            # человек ещё набирает: не в счёт
    with pytest.raises(keyfile.KeyfileError) as fifth:
        keyfile.open_file(document, OTHER)
    assert fifth.value.code == "wrong_password"
    with pytest.raises(keyfile.KeyfileError) as paused:
        keyfile.open_file(document, PASSWORD)
    assert paused.value.code == "paused" and paused.value.status == 429 and paused.value.extra["seconds"] <= 60


# --- файл ключа чужой или новее ---

def test_reading_limits_of_a_key_file(kb, state, me):
    document = locked(kb, state, me)
    for bad in ({**document, "kdf": {**document["kdf"], "memory": 2 * 1048576}},
                {**document, "kdf": {**document["kdf"], "memory": 1024}},
                {**document, "kdf": {**document["kdf"], "passes": 11}},
                {**document, "kdf": {**document["kdf"], "lanes": 4}},
                {**document, "nonce": "AAAA"}, {**document, "extra": 1}, {"format": "amem.keys/1"}):
        with pytest.raises(keyfile.KeyfileError) as refused:
            keyfile.parse_file(bad)
        assert refused.value.code == "not_file"
    with pytest.raises(keyfile.KeyfileError) as big:
        keyfile.parse_file(b" " * (64 * 1024 + 1))
    assert big.value.code == "not_file"
    for newer in ({**document, "format": "amem.secret/2"}, {**document, "set": "slh-dsa"}):
        with pytest.raises(keyfile.KeyfileError) as refused:
            keyfile.parse_file(newer)
        assert refused.value.code == "update"
    assert keyfile.parse_file(json.dumps(document)) == document


# --- 12 слов ---

def test_words_only_for_a_locked_key_and_they_change_nothing(kb, state, me):
    keyfile.make(kb, state, me)
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.words(state, PASSWORD)
    assert refused.value.code == "not_saved"
    secret = secret_of(state)
    locked_doc = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    keyfile.saved(kb, state, me, locked_doc, PASSWORD)
    before = (keyfile.folder(state) / keyfile.NAME).read_bytes()
    shown = keyfile.words(state, PASSWORD)
    assert len(shown["words"]) == 12 and keyfile.from_words(shown["words"]) == secret
    assert shown["id"] == locked_doc["id"] and len(shown["check"]) == 3 and shown["check"] == sorted(shown["check"])
    assert (keyfile.folder(state) / keyfile.NAME).read_bytes() == before         # закрыто окно — ничего не изменилось
    expected = keyfile.asked_words(shown)
    assert sorted(expected) == shown["check"]                     # служба держит три слова, не все 12
    ok = keyfile.check_words(expected, {str(n): shown["words"][n - 1].upper() + " " for n in shown["check"]})
    assert ok == {"ok": True}
    n = shown["check"][1]
    wrong = {str(k): shown["words"][k - 1] for k in shown["check"]} | {str(n): "zoo"}
    assert keyfile.check_words(expected, wrong) == {"ok": False, "n": n}


def test_words_wrong_password(kb, state, me):
    locked(kb, state, me)
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.words(state, OTHER)
    assert refused.value.code == "wrong_password"


def test_entering_words_ignores_case_and_spaces_and_names_a_wrong_word():
    secret = bytes(range(16))
    words = keyfile.to_words(secret)
    assert keyfile.from_words("  " + "   ".join(w.upper() for w in words) + "\n") == secret
    with pytest.raises(keyfile.KeyfileError) as word:
        keyfile.from_words(" ".join(words[:3] + ["кот"] + words[4:]))
    assert word.value.code == "word_wrong" and word.value.extra == {"n": 4}
    for last in keyfile._mnemonic().wordlist:                     # слово из списка, но сумма не сходится
        try:
            keyfile.from_words(words[:11] + [last])
        except keyfile.KeyfileError as e:
            assert e.code == "words_wrong"
            break
    else:
        pytest.fail("every last word fits")
    with pytest.raises(keyfile.KeyfileError) as short:
        keyfile.from_words(words[:11])
    assert short.value.code == "words_wrong"


def test_the_known_words_of_a_known_secret():
    # BIP-39, английский список: 16 нулевых байт
    assert keyfile.to_words(bytes(16)) == ["abandon"] * 11 + ["about"]


# --- ввести ключ ---

def test_enter_key_counts_only_library_records_in_personal_crystals(kb, state, me):
    from amemo import crystals, folders, ids, records
    from amemo.agents import memory
    from amemo.catalyst import destinations, scope
    from versions_support import cloud_crystal, write

    homes = destinations.ensure(kb, PERSON)
    write(kb, {"kind": "fact", "label": {"ru": "Личное"}, "scope": {"visibility": "private"}})
    write(kb, {"kind": "document", "label": {"ru": "План"}}, crystal=homes["agent_inbox"], agent="model:bot")
    write(kb, {"kind": "document", "label": {"ru": "Отчёт"}, "bib": {"type": "report", "title": "Отчёт"}})
    away = write(kb, {"kind": "fact", "label": {"ru": "Убранная"}})
    records.set_status(kb, "atom", away, "deprecated", agent=PERSON)
    with scope.operation(kb, PERSON, service=True):
        memory.write(kb, None, None, "Вывод из личной памяти", owner=PERSON, purpose="agreement", sources=())
    library = folders.tree(kb, author="library", owner=PERSON)
    assert keyfile.view(kb, state, me)["personal"] == library["total"] == 2

    write(kb, {"kind": "fact", "label": {"ru": "Копия"}}, crystal=cloud_crystal(kb))
    team = crystals.create(kb, "Команда", agent=PERSON)["id"]
    write(kb, {"kind": "fact", "label": {"ru": "Общая"}}, crystal=team)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal) "
               "VALUES (%s, 'team', 'https://team.example', 't', %s)", (ids.uuid7(), team))
    assert folders.tree(kb, author="library", owner=PERSON)["total"] == 4
    found = keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(bytes(16))})
    assert found["personal"] == 2


def test_enter_a_key_file_on_another_computer_takes_its_uid(kb, state, me, tmp_path):
    there = tmp_path / "there"
    document = locked(kb, there, me)
    kb.execute("DELETE FROM person_key")
    kb.execute("UPDATE person SET uid = %s WHERE agent = %s", (uuid.uuid4(), PERSON))
    new_me = identity.ensure(kb, PERSON)
    found = keyfile.enter(kb, state, PERSON, new_me, {"file": json.dumps(document), "password": PASSWORD})
    assert found["case"] == "connect" and found["id"] == document["id"] and found["name"] == "Анна"
    assert not keyfile.folder(state).exists() and own_rows(kb) == []           # до «Подключить» ничего не записано
    done = keyfile.enter(kb, state, PERSON, new_me, {"file": document, "password": PASSWORD}, yes=True)
    assert done["done"] and done["identity"]["key"]["state"] == "locked"
    assert identity.find(kb, PERSON)["uid"] == str(me)                          # uid из файла
    assert doc(state)["person"]["locked"] == document and doc(state)["person"]["saved"] == document["at"]
    assert own_rows(kb) == [(document["id"], "own")]
    assert kb.execute("SELECT uid FROM person_was").fetchall() == [(new_me,)]


def test_a_key_file_entered_on_a_new_computer_vouches_this_computer_for_the_login_by_key(kb, state, me, tmp_path):
    """read-7 keys-people-1: the secret is open on the one action of «Подключить»; it signs `computer` for this
    computer, so the proof of the login by key carries it while the key stays locked."""
    from amemo import key_join

    document = locked(kb, tmp_path / "there", me)                 # the file made on the lost computer
    kb.execute("DELETE FROM person_key")
    kb.execute("DELETE FROM computer_key")
    keyfile.enter(kb, state, PERSON, me, {"file": document, "password": PASSWORD}, yes=True)
    assert doc(state)["person"]["state"] == "locked"
    this = keys.derive(keys.unb64url(doc(state)["computer"]["secret"]), "computer").id()
    proof = key_join.proof(kb, state, me, server="https://team.example", crystal=uuid.uuid4())
    vouches = [keys.parse_signed(e["signed"]) for e in proof["keys"]
               if (keys.parse_signed(e["signed"]) or {}).get("what") == "computer"]
    assert [(c["id"], c["key"]) for c in vouches] == [(document["id"], this)]


def test_the_crystals_of_an_entered_key_file_get_rows_with_their_own_addresses(kb, state, me):
    """net-10: after «Подключить» the crystals of the file come back as rows; their addresses are good for
    POST /remotes/key for 10 minutes, another address is not; before the press nothing was offered."""
    from amemo import key_join, remote

    lab = str(uuid.uuid4())
    secret = bytes([3]) * 16
    document = keyfile._seal(secret, keyfile.password_bytes(PASSWORD), {
        "uid": str(me), "name": "Анна", "crystals": [{"id": lab, "name": "Лаборатория", "url": "https://lab.example"}]})
    found = keyfile.enter(kb, state, PERSON, me, {"file": document, "password": PASSWORD})
    assert found["crystals"] == ["Лаборатория"] and "join" not in found
    assert key_join.offered("https://lab.example", lab) is None
    done = keyfile.enter(kb, state, PERSON, me, {"file": document, "password": PASSWORD}, yes=True)
    assert done["join"] == [{"id": lab, "name": "Лаборатория", "url": "https://lab.example", "connected": False}]
    assert key_join.checked_address(kb, "https://lab.example", lab) == "https://lab.example"
    with pytest.raises(remote.RemoteError) as e:
        key_join.checked_address(kb, "https://evil.example", lab)
    assert e.value.code == "address_unknown"


def test_enter_words_with_nothing_to_compare_asks_yours(kb, state, me):
    secret = bytes(range(16))
    found = keyfile.enter(kb, state, PERSON, me, {"words": " ".join(keyfile.to_words(secret))})
    assert found["case"] == "yours" and found["id"] == "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0"
    keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(secret)}, yes=True)
    assert doc(state)["person"]["state"] == "open" and secret_of(state) == secret


def test_enter_the_same_key_after_the_file_was_lost(kb, state, me):
    keyfile.make(kb, state, me)
    secret = secret_of(state)
    (keyfile.folder(state) / keyfile.NAME).unlink()
    identity.rename(kb, PERSON, "Анна")
    found = keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(secret)})
    assert found["case"] == "place" and found["name"] == "Анна"   # у слов имени нет: имя человека здесь
    keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(secret)}, yes=True)
    assert keyfile.settle(kb, state, me)["state"] == "open"


def test_a_forgotten_password_and_the_words_open_the_key_again(kb, state, me):
    keyfile.make(kb, state, me)
    secret = secret_of(state)
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    keyfile.saved(kb, state, me, document, PASSWORD)
    keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(secret)}, yes=True)
    assert keyfile.settle(kb, state, me)["state"] == "open"
    # «Сохранить» — уже с новым паролем
    again = keyfile.save_document(kb, state, me, "Анна", OTHER)
    assert keyfile.open_file(again, OTHER)["secret"] == secret


def test_entering_the_key_that_is_here_already(kb, state, me):
    keyfile.make(kb, state, me)
    with pytest.raises(keyfile.KeyfileError) as same:
        keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(secret_of(state))})
    assert same.value.code == "same_key"


def test_own_accepted_key_stays_and_the_entered_one_becomes_before(kb, state, me):
    keyfile.make(kb, state, me)
    own = doc(state)["person"]["id"]
    assert keyfile.takes_uid(kb)                          # nobody has accepted the own id: a file brings its uid
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', 'server')",
               (me, uuid.uuid4(), own))
    assert not keyfile.takes_uid(kb)
    entered = bytes([9]) * 16
    found = keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(entered)})
    assert found["case"] == "before" and found["own"]["needed"] is False
    done = keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(entered)}, yes=True)
    theirs = keys.derive(entered, "identity")
    assert done["before"] == keys.shown(theirs.id())
    assert doc(state)["person"]["id"] == own and doc(state)["person"]["state"] == "open"   # своё состояние прежнее
    row = kb.execute("SELECT state, next_id, next_signed, next_sig, next_sig_to FROM person_key "
                     "WHERE id = %s", (theirs.id(),)).fetchone()
    assert row[0] == "replaced" and row[1] == own
    envelope = {"signed": row[2], "sig": keys.b64url(row[3]), "sig_to": keys.b64url(row[4])}
    mine = keys.derive(secret_of(state), "identity")
    assert keys.check(envelope, "replace", theirs.public(), public_to=mine.public()) == keys.FITS
    assert json.loads(row[2])["why"] == "merge"
    assert entered.hex() not in (keyfile.folder(state) / keyfile.NAME).read_text()     # введённый забыт


def _card(kb, pair, **kw) -> dict:
    """Визитка id, как она лежит здесь после «Показать»."""
    from datetime import date, timedelta

    from amemo import people
    day = date.today() - timedelta(days=5)
    env = people.sign_own(pair, pair.id(), n=people.next_n(day, None), today=day, **kw)
    people.keep_card(kb, env, pair.public(), people.judge_card(env, pair.public())[1])
    return env


def _cards(kb) -> dict:
    return {r[0]: r[1:] for r in kb.execute("SELECT id, name, about, was, now_id FROM people_card").fetchall()}


def _accepted_key(kb, state, me):
    keyfile.make(kb, state, me)
    own = keys.derive(secret_of(state), "identity")
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', 'server')",
               (me, uuid.uuid4(), own.id()))
    return own


def test_a_found_former_key_makes_both_cards_name_each_other(kb, state, me):
    """net-13, «Нашёлся прежний ключ»: прежняя визитка — указатель на свой id, показанная своя подписана заново с
    прежним id, её текст тот же, и она снова едет на серверы; второй раз ничего не подписывается."""
    from amemo import ids, people
    own, theirs = _accepted_key(kb, state, me), keys.derive(bytes([9]) * 16, "identity")
    _card(kb, theirs, name="Анна", about="старый текст")
    _card(kb, own, name="Анна П.", about="новый текст")
    remote = ids.uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote,))
    kb.execute("INSERT INTO people_there (remote, id, want, result, n) VALUES (%s, %s, true, 'seen', 1)",
               (remote, own.id()))
    people.save_draft(kb, str(me), {"about": "ещё не показано", "where": [str(remote)]})
    words = {"words": keyfile.to_words(bytes([9]) * 16)}
    keyfile.enter(kb, state, PERSON, me, words)
    assert _cards(kb)[theirs.id()][3] is None                                     # the question alone signs nothing
    keyfile.enter(kb, state, PERSON, me, words, yes=True)
    assert _cards(kb) == {theirs.id(): (None, None, None, own.id()),
                          own.id(): ("Анна П.", "новый текст", [theirs.id()], None)}
    page = people.mine(kb, str(me), "Анна П.")
    assert page["draft"] == {"about": "ещё не показано", "where": [str(remote)], "was": [theirs.id()]}
    assert page["before"] == [] and [(c["want"], c["result"]) for c in page["crystals"]] == [(True, None)]
    assert page["proven"] == [theirs.id()]                    # nobody has to look for the new id on a site
    signed = kb.execute("SELECT id, signed FROM people_card ORDER BY id").fetchall()
    keyfile.enter(kb, state, PERSON, me, words, yes=True)
    assert kb.execute("SELECT id, signed FROM people_card ORDER BY id").fetchall() == signed


def test_a_card_that_was_not_shown_is_not_made_and_the_former_text_waits_in_the_draft(kb, state, me):
    own, theirs = _accepted_key(kb, state, me), keys.derive(bytes([9]) * 16, "identity")
    _card(kb, theirs, name="Анна", about="старый текст")
    keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(bytes([9]) * 16)}, yes=True)
    assert _cards(kb) == {theirs.id(): (None, None, None, own.id())}
    draft = kb.execute("SELECT draft FROM people_note WHERE who = %s", (str(me),)).fetchone()[0]
    assert draft == {"about": "старый текст", "was": [theirs.id()]}


@pytest.mark.parametrize("shown", [True, False])
def test_the_ids_the_former_card_named_stay_named(kb, state, me, shown):
    """Три ключа по очереди: визитка второго называла первый, а став указателем, ничего не называет. Его id берёт своя
    визитка, и та, что второй уже назвала; не показана — черновик."""
    from amemo import people
    own, second, first = _accepted_key(kb, state, me), keys.derive(bytes([9]) * 16, "identity"), \
        keys.derive(bytes([8]) * 16, "identity")
    _card(kb, first, now=second.id())
    _card(kb, second, name="Анна", was=[first.id()])
    if shown:
        _card(kb, own, name="Анна П.", was=[second.id()])
    words = {"words": keyfile.to_words(bytes([9]) * 16)}
    keyfile.enter(kb, state, PERSON, me, words, yes=True)
    draft = kb.execute("SELECT draft FROM people_note WHERE who = %s", (str(me),)).fetchone()[0]
    assert draft["was"] == [first.id(), second.id()]
    if shown:
        assert _cards(kb)[own.id()][2] == [first.id(), second.id()]
        assert people._own_former(kb, own.id()) == [second.id(), first.id()]
    signed = kb.execute("SELECT id, signed FROM people_card ORDER BY id").fetchall()
    keyfile.enter(kb, state, PERSON, me, words, yes=True)                         # once more: nothing new
    assert kb.execute("SELECT id, signed FROM people_card ORDER BY id").fetchall() == signed


def test_a_former_id_i_answered_no_about_is_not_joined_by_its_key(kb, state, me):
    """«Нет» у «Раньше вы были»: ключ введён и стоит под «Раньше», визитки не меняются."""
    from amemo import people
    own, theirs = _accepted_key(kb, state, me), keys.derive(bytes([9]) * 16, "identity")
    _card(kb, theirs, name="Анна", about="старый текст")
    _card(kb, own, name="Анна П.")
    people.not_before(kb, str(me), theirs.id())
    held = _cards(kb)
    done = keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(bytes([9]) * 16)}, yes=True)
    assert done["before"] == keys.shown(theirs.id()) and _cards(kb) == held


def test_without_password_puts_the_file_id_into_before(kb, state, me, tmp_path):
    keyfile.make(kb, state, me)
    other = sealed(bytes([5]) * 16, "чужой-пароль-Боба-3", uuid.uuid4(), "Боб")
    with pytest.raises(keyfile.KeyfileError):
        keyfile.enter(kb, state, PERSON, me, {"file": other, "password": OTHER})
    done = keyfile.enter(kb, state, PERSON, me, {"file": other}, without=True, yes=True)
    assert done["before"] == keys.shown(other["id"])
    assert (other["id"], "replaced") in own_rows(kb)


def test_records_under_the_file_uid_with_another_key_ask_is_it_you(kb, state, me, tmp_path):
    stranger = uuid.uuid4()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Анна')", (stranger,))
    from amemo import records
    from amemo.records import Item
    written = records.commit(kb, [Item("atom", {"ref": "@a", "kind": "fact", "label": {"ru": "Шаг 300 мм"}})],
                             agent="model:import")
    kb.execute("UPDATE changeset SET person = %s WHERE id = %s", (stranger, written.changeset_id))
    document = sealed(bytes([6]) * 16, PASSWORD, stranger, "Анна")
    found = keyfile.enter(kb, state, PERSON, me, {"file": document, "password": PASSWORD})
    assert found["case"] == "is_you" and found["name"] == "Анна" and found["count"] == 1
    assert identity.find(kb, PERSON)["uid"] == str(me)                          # до «Да» uid не берётся


# --- новый ключ ---

def test_new_key_signs_the_replace_with_the_open_previous_one(kb, state, me):
    keyfile.make(kb, state, me)
    old = keys.derive(secret_of(state), "identity")
    keyfile.renew(kb, state, me)
    fresh = keys.derive(secret_of(state), "identity")
    assert fresh.id() != old.id() and doc(state)["person"]["state"] == "open"
    row = kb.execute("SELECT state, next_id, next_signed, next_sig, next_sig_to FROM person_key WHERE id = %s",
                     (old.id(),)).fetchone()
    assert row[0] == "replaced" and row[1] == fresh.id()
    envelope = {"signed": row[2], "sig": keys.b64url(row[3]), "sig_to": keys.b64url(row[4])}
    assert keys.check(envelope, "replace", old.public(), public_to=fresh.public()) == keys.FITS
    assert json.loads(row[2])["why"] == "lost"
    assert keys.b64url(old.private_bytes()) not in (keyfile.folder(state) / keyfile.NAME).read_text()


def test_new_key_after_stolen_makes_no_replace(kb, state, me):
    keyfile.make(kb, state, me)
    old = doc(state)["person"]["id"]
    keyfile.renew(kb, state, me, stolen=True)
    row = kb.execute("SELECT state, next_signed, stolen FROM person_key WHERE id = %s", (old,)).fetchone()
    assert row == ("replaced", None, True)


def test_new_key_from_missing(kb, state, me):
    keyfile.make(kb, state, me)
    (keyfile.folder(state) / keyfile.NAME).unlink()
    keyfile.renew(kb, state, me)
    assert keyfile.settle(kb, state, me)["state"] == "open"


def test_no_work_shows_and_refuses(kb, state, me, monkeypatch):
    monkeypatch.setattr(keyfile, "works", lambda: False)
    assert keyfile.view(kb, state, me)["key"]["state"] == "no_work"
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.make(kb, state, me)
    assert refused.value.code == "no_work"


# --- окно ---

def test_window_is_one_time_and_for_one_action():
    windows = keyfile.Windows()
    value = windows.open("save")
    windows.get(value, "save")
    with pytest.raises(keyfile.KeyfileError):
        windows.get(value, "words")
    windows.spend(value)
    with pytest.raises(keyfile.KeyfileError) as spent:
        windows.get(value, "save")
    assert spent.value.code == "window" and spent.value.status == 403
    late = keyfile.Windows(seconds=-1)
    with pytest.raises(keyfile.KeyfileError):
        late.get(late.open("new"), "new")


# --- службой: адреса, no-store, агенты ---

def window(client, purpose):
    response = client.post(f"{V1}/identity/window", json={"for": purpose})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()["window"]


def test_the_whole_way_through_the_service(start, kb):
    person = start(person=True)
    assert contract.check(person.get(f"{V1}/identity"), "/identity", "get")["key"]["state"] == "none"
    made = contract.check(person.post(f"{V1}/identity/make"), "/identity/make", "post")
    assert made["key"]["state"] == "open" and made["shown"] == keys.shown(made["id"])
    w = window(person, "save")
    simple = person.post(f"{V1}/identity/save", json={"window": w, "password": "qwertyuiop12"})
    assert problem(simple, 400, "simple", "/identity/save", "post")
    short = problem(person.post(f"{V1}/identity/save", json={"window": w, "password": "ab"}), 400, "short",
                    "/identity/save", "post")
    assert short["count"] == 10
    saved_file = person.post(f"{V1}/identity/save", json={"window": w, "password": PASSWORD})
    assert saved_file.status_code == 200 and saved_file.headers["cache-control"] == "no-store"
    assert f'filename="amemo-key-{made["shown"][:4]}.json"' in saved_file.headers["content-disposition"]
    contract.check(saved_file, "/identity/save", "post")
    problem(person.post(f"{V1}/identity/saved", json={"window": w, "password": OTHER}), 400, "wrong_password",
            "/identity/saved", "post")
    done = person.post(f"{V1}/identity/saved", json={"window": w, "password": PASSWORD})
    assert contract.check(done, "/identity/saved", "post")["key"]["state"] == "locked"
    problem(person.post(f"{V1}/identity/saved", json={"window": w, "password": PASSWORD}), 403, "window",
            "/identity/saved", "post")                            # окно потрачено
    w = window(person, "words")
    words_answer = person.post(f"{V1}/identity/words", json={"window": w, "opener": {"password": PASSWORD}})
    assert words_answer.headers["cache-control"] == "no-store"   # единственный ответ с секретом в открытую
    shown = contract.check(words_answer, "/identity/words", "post")
    held = person.app.state.key_windows.open_[w]["data"]["expected"]
    assert sorted(held) == shown["check"] and len(held) == 3      # в памяти службы — три слова, не 12
    answers = {str(n): shown["words"][n - 1] for n in shown["check"]}
    checked = person.post(f"{V1}/identity/words/check", json={"window": w, "words": answers})
    assert contract.check(checked, "/identity/words/check", "post") == {"ok": True}
    assert w not in person.app.state.key_windows.open_            # проверено — окно и три слова ушли
    problem(person.post(f"{V1}/identity/words/check", json={"window": w, "words": answers}), 403, "window",
            "/identity/words/check", "post")
    w = window(person, "new")
    renewed = contract.check(person.post(f"{V1}/identity/new", json={"window": w}), "/identity/new", "post")
    assert renewed["key"]["state"] == "open" and renewed["id"] != made["id"]


@pytest.mark.parametrize("signed,refused", [(False, "GET"), (True, "POST")])
def test_unknown_revocation_survives_a_background_retry_and_a_new_service(start, kb, monkeypatch, signed, refused):
    from types import SimpleNamespace

    from amemo import person_keys, sync
    from test_person_keys import revoked_tokens, team_token
    from test_rights import server_crystal

    person = start(person=True)
    made = contract.check(person.post(f"{V1}/identity/make"), "/identity/make", "post")
    lost = keys.derive(b"\x05" * 32, "computer").id()
    kb.execute("INSERT INTO computer_key (id, key, person) VALUES (%s, %s, %s)", (made["id"], lost, made["uid"]))
    if signed:
        # The laptop is only known under the previous id when the person signs the revocation.
        new = person.post(f"{V1}/identity/new", json={"window": window(person, "new")})
        assert contract.check(new, "/identity/new", "post")["id"] != made["id"]
    else:
        del person.headers["X-Amemo-Door"]

    lab = server_crystal(kb, "lab")
    calls = []
    laptop = team_token(made["uid"], "laptop", key=lost)
    child = team_token(made["uid"], "child", via=laptop["id"])
    legacy = team_token(made["uid"], "legacy")
    here = team_token(made["uid"], "here", current=True)
    tokens = [laptop, child, legacy, here]
    revoked = revoked_tokens(laptop, child)

    def request(method, path, *, json_body=None, **kwargs):
        calls.append((method, path, json_body))
        if path == "/api/v1/sync/state":
            return sync.Answer(200, b"{}")
        if method == refused:
            return sync.Answer(403, b"{}")
        body = {"tokens": tokens, "device_invitations": []} if method == "GET" else revoked
        return sync.Answer(200, json.dumps(body).encode())

    wire = SimpleNamespace(request=request)
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: wire)
    get = ("GET", "/api/v1/team/tokens", None)
    post = ("POST", "/api/v1/team/tokens/revoke", {"tokens": sorted([laptop["id"], child["id"]])})
    send = [("GET", "/api/v1/sync/state", None)] if signed else []

    def revoke(client, outcome):
        response = client.post(f"{V1}/identity/computers/{lost}/revoke", json={"window": window(client, "revoke")})
        answer = contract.check(response, "/identity/computers/{key}/revoke", "post")
        assert answer["crystals"] == [{"crystal": str(lab), "name": "lab", "state": outcome}]
        return answer["signed"]

    def check(client, waiting):
        shown = contract.check(client.get(f"{V1}/identity"), "/identity")
        row, = [c for c in shown["computers"] if c["key"] == lost]
        assert row["state"] == ("revoked" if signed else "closed")
        assert row["waiting"] == waiting

    assert revoke(person, "waiting") is signed
    check(person, ["lab"])
    assert calls == ([get, post] if refused == "POST" else [get]) + send

    # A background retry can close the known family. The remaining token has no identifiable computer.
    calls.clear()
    refused = None
    remote = sync.get(kb, "lab")
    person_keys.retry_closing(kb, remote, wire)
    assert calls == [get, post]
    tokens = [legacy, here]
    again = start(person=True)
    del again.headers["X-Amemo-Door"]       # the retry itself signs nothing
    check(again, ["lab"])
    calls.clear()
    assert revoke(again, "unknown") is False
    check(again, ["lab"])
    assert calls == [get] + send

    calls.clear()
    legacy["key"] = lost
    revoked = revoked_tokens(legacy)
    assert revoke(again, "closed") is False
    check(again, [])
    person_keys.retry_closing(kb, remote, wire)
    assert calls == [get, ("POST", "/api/v1/team/tokens/revoke", {"tokens": [legacy["id"]]})] + send


@pytest.mark.parametrize("retry", ["press", "exchange"])
def test_incomplete_revoke_reply_keeps_the_computer_waiting_until_every_token_is_confirmed(
        start, kb, monkeypatch, retry):
    from types import SimpleNamespace

    from amemo import person_keys, sync
    from test_person_keys import revoked_tokens, team_token
    from test_rights import server_crystal

    person = start(person=True)
    made = contract.check(person.post(f"{V1}/identity/make"), "/identity/make", "post")
    del person.headers["X-Amemo-Door"]
    lab = server_crystal(kb, "lab")
    kb.execute("UPDATE remote SET member = %s WHERE crystal = %s", (made["uid"], lab))
    remote = sync.get(kb, "lab")
    lost = keys.derive(b"\x05" * 32, "computer").id()
    kb.execute("INSERT INTO computer_key (id, key, person) VALUES (%s, %s, %s)", (made["id"], lost, made["uid"]))
    laptop = team_token(made["uid"], "laptop", key=lost)
    child = team_token(made["uid"], "child", via=laptop["id"])
    listed = {"tokens": [laptop, child], "device_invitations": []}
    ids = sorted([laptop["id"], child["id"]])
    calls = []

    def request(method, path, *, json_body=None, **kwargs):
        calls.append((method, path, json_body))
        return sync.Answer(200, json.dumps(listed if method == "GET" else reply).encode())

    wire = SimpleNamespace(request=request)
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: wire)

    def attempt(how, waiting):
        calls.clear()
        if how == "exchange":
            person_keys.retry_closing(kb, remote, wire)
        else:
            body = {"window": window(person, "revoke")}
            response = person.post(f"{V1}/identity/computers/{lost}/revoke", json=body)
            answer = contract.check(response, "/identity/computers/{key}/revoke", "post")
            assert answer["signed"] is False
            state = "waiting" if waiting else "closed"
            assert answer["crystals"] == [{"crystal": str(lab), "name": "lab", "state": state}]
        shown = contract.check(person.get(f"{V1}/identity"), "/identity")
        row, = [c for c in shown["computers"] if c["key"] == lost]
        assert row["waiting"] == waiting
        assert calls == [("GET", "/api/v1/team/tokens", None),
                         ("POST", "/api/v1/team/tokens/revoke", {"tokens": ids})]

    reply = {}
    attempt("press", ["lab"])
    for reply in ({"invitations_deleted": 0}, {"tokens": None, "invitations_deleted": 0},
                  {"tokens": {}, "invitations_deleted": 0}, revoked_tokens(), revoked_tokens(laptop)):
        attempt(retry, ["lab"])
    reply = revoked_tokens(laptop, child)
    attempt(retry, [])
    calls.clear()
    person_keys.retry_closing(kb, remote, wire)
    assert calls == []


@pytest.mark.parametrize("first,second,renew,latest", [
    ("exchange", "press", False, "unknown"),
    ("exchange", "press", True, "unknown"),
    ("press", "exchange", False, "unknown"),
    ("press", "press", True, "unknown"),
    ("exchange", "exchange", False, "unknown"),
    ("press", "press", False, "incomplete"),
    ("exchange", "press", False, "incomplete_post"),
    ("press", "exchange", False, "closed"),
])
def test_late_revocation_answer_cannot_replace_the_newer_result(start, kb, dsn, monkeypatch,
                                                              first, second, renew, latest):
    """Two connections to the same base. The first server reply is already formed when the next attempt begins."""
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from types import SimpleNamespace

    from psycopg.pq import TransactionStatus

    from amemo import db, person_keys, sync
    from test_person_keys import revoked_tokens, team_token
    from test_rights import server_crystal

    person = start(person=True)
    made = contract.check(person.post(f"{V1}/identity/make"), "/identity/make", "post")
    lost = keys.derive(b"\x06" * 32, "computer").id()
    lab, side = server_crystal(kb, "lab"), server_crystal(kb, "side")
    kb.execute("INSERT INTO computer_key (id, key, person, closing) VALUES (%s, %s, %s, %s)",
               (made["id"], lost, made["uid"], [lab, side]))
    remote = sync.get(kb, "lab")
    ready, release = threading.Event(), threading.Event()
    replies = {"closed": {"tokens": [], "device_invitations": []},
               "unknown": {"tokens": [team_token(made["uid"], "unassigned")], "device_invitations": []},
               "incomplete": {},
               "incomplete_post": {"tokens": [team_token(made["uid"], "laptop", key=lost)], "device_invitations": []}}
    calls = []

    def wire(name, result, delay=False):
        def request(method, path, **kwargs):
            if path == "/api/v1/sync/state":
                return sync.Answer(200, b"{}")
            calls.append((name, method, path))
            body = revoked_tokens() if result == "incomplete_post" and method == "POST" else replies[result]
            answer = sync.Answer(200, json.dumps(body).encode())
            if delay:
                ready.set()
                release.wait(10)
            return answer
        return SimpleNamespace(request=request)

    slow = wire("lab", "unknown" if latest == "closed" else "closed", delay=True)
    ways = {"lab": wire("lab", latest), "side": wire("side", "closed")}
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: ways[name])

    def earlier(conn):
        if first == "exchange":
            return person_keys.retry_closing(conn, remote, slow)
        return person_keys.revoke(conn, person.app.state.settings.state, uuid.UUID(made["uid"]), lost,
                                  transports={**ways, "lab": slow})

    def check(pending):
        shown = contract.check(person.get(f"{V1}/identity"), "/identity")
        row, = [c for c in shown["computers"] if c["key"] == lost]
        assert row["state"] == ("revoked" if renew else "closed")
        assert row["waiting"] == pending

    with db.connect(dsn) as other, ThreadPoolExecutor(max_workers=1) as pool:
        old = pool.submit(earlier, other)
        try:
            assert ready.wait(10)
            if renew:
                changed = person.post(f"{V1}/identity/new", json={"window": window(person, "new")})
                assert contract.check(changed, "/identity/new", "post")["id"] != made["id"]
            else:
                del person.headers["X-Amemo-Door"]
            if second == "press":
                body = {"window": window(person, "revoke")}
                reply = person.post(f"{V1}/identity/computers/{lost}/revoke", json=body)
                got = contract.check(reply, "/identity/computers/{key}/revoke", "post")
                assert {r["name"]: r["state"] for r in got["crystals"]} == {
                    "lab": "waiting" if latest in ("incomplete", "incomplete_post") else latest, "side": "closed"}
            else:
                person_keys.retry_closing(kb, remote, ways["lab"])
                if first == "exchange":
                    person_keys.retry_closing(kb, sync.get(kb, "side"), ways["side"])
            pending = [] if latest == "closed" else ["lab"]
            check(pending + (["side"] if (first, second) == ("press", "exchange") else []))
            assert not old.done()
            assert other.info.transaction_status == TransactionStatus.IDLE
        finally:
            release.set()
        result = old.result(timeout=10)
    if first == "press":
        assert {r["name"]: r["state"] for r in result["crystals"]} == {
            "lab": "waiting" if pending else "closed", "side": "closed"}
    check(pending)
    expected = [("lab", "GET", "/api/v1/team/tokens")] * 2
    if latest == "incomplete_post":
        expected.append(("lab", "POST", "/api/v1/team/tokens/revoke"))
    assert [c for c in calls if c[0] == "lab"] == expected
    person_keys.retry_closing(kb, remote, wire("lab", "closed"))
    check([])
    assert not kb.execute("SELECT 1 FROM meta WHERE key LIKE 'keys_closing:%'").fetchall()


def test_revoking_a_computer_has_no_choice_of_crystals(start, kb, monkeypatch):
    """a20: доступ закрывается на каждом подключённом сервере. Тело с частью кристаллов (0.1.0a19) — отказ: ничего не
    спрошено, и окно не потрачено."""
    from amemo import person_keys

    monkeypatch.setattr(person_keys, "revoke", lambda *a, **kw: pytest.fail("a server was asked"))
    person = start(person=True)
    w = window(person, "revoke")
    problem(person.post(f"{V1}/identity/computers/{'K' * 43}/revoke",
                        json={"window": w, "crystals": ["0193b7c2-5e1a-7d40-9f2e-000000000001"]}), 400, "bad_request",
            "/identity/computers/{key}/revoke", "post")
    assert w in person.app.state.key_windows.open_


def test_enter_through_the_service_writes_only_with_yes(start, kb):
    person = start(person=True)
    words = " ".join(keyfile.to_words(bytes(range(16))))
    w = window(person, "enter")
    found = contract.check(person.post(f"{V1}/identity/enter", json={"window": w, "opener": {"words": words}}),
                           "/identity/enter", "post")
    assert found["case"] == "yours" and "done" not in found
    assert person.get(f"{V1}/identity").json()["key"]["state"] == "none"
    wrong = problem(person.post(f"{V1}/identity/enter", json={"window": w, "opener": {"words": "abandon " * 11 + "кот"}}),
                    400, "word_wrong", "/identity/enter", "post")
    assert wrong["n"] == 12
    done = person.post(f"{V1}/identity/enter", json={"window": w, "opener": {"words": words}, "yes": True})
    assert contract.check(done, "/identity/enter", "post")["identity"]["key"]["state"] == "open"


def test_a_former_key_entered_sends_the_cards_to_crystals_in_brief_with_the_same_press(start, monkeypatch):
    """people-network-12: a crystal in brief has no exchange, so «Ввести ключ» carries the signed cards itself. The
    question alone and a key that signs no card carry nothing."""
    from amemo import people_net
    person, sent, answer = start(person=True), [], {}
    monkeypatch.setattr(keyfile, "enter", lambda *a, yes=False, **kw: {**answer, **({"done": True} if yes else {})})
    monkeypatch.setattr(people_net, "send_in_brief", lambda conn: sent.append(answer["case"]))
    for case in ("before", "yours", "connect"):
        answer["case"] = case
        w = window(person, "enter")
        for body in ({}, {"yes": True}):
            asked = person.post(f"{V1}/identity/enter", json={"window": w, "opener": {"words": "x"}, **body})
            assert asked.status_code == 200, asked.text
    assert sent == ["before"]


IDENTITY_POSTS = ("window", "make", "id", "save", "saved", "words", "words/check", "enter", "new", "computers/link")


def test_a_model_an_agent_header_and_a_token_get_403_on_every_identity_address(start, kb, tmp_path):
    model = start()
    person = start(person=True)
    by_token = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-bot", "model:helper", True))})
    by_token.headers["Authorization"] = "Bearer t-bot"
    for client, headers in ((model, {}), (person, {"X-Amemo-Agent": "model:helper"}), (by_token, {})):
        assert client.get(f"{V1}/identity", headers=headers).status_code == 403
        for end in IDENTITY_POSTS:
            refused = client.post(f"{V1}/identity/{end}", json={"for": "save", "window": "x"}, headers=headers)
            assert refused.status_code == 403, (end, refused.text)
            assert refused.json()["code"] == "person_required"
    kept = tmp_path / "home" / ".local" / "state" / "amemo" / "keys"
    assert {p.name for p in kept.glob("*")} <= {"door", "desktop-word"}  # no key: only what the app reads


def test_amemo_mcp_has_no_key_tool(env, kb):
    import anyio
    from test_mcp import connect

    async def main():
        async with connect(env) as client:
            return [t.name for t in (await client.list_tools()).tools]
    names = anyio.run(main)
    assert names and not [n for n in names if "identity" in n or "key" in n.split("_")]


# --- секрет нигде ---

def _everything_in_the_base(kb) -> str:
    tables = [r[0] for r in kb.execute("SELECT tablename FROM pg_tables WHERE schemaname = current_schema()")]
    return "\n".join(str(row) for t in tables for row in kb.execute(f'SELECT t::text FROM "{t}" t'))


def test_the_secret_is_in_no_log_no_error_no_answer_and_not_in_the_base(start, kb, caplog, tmp_path):
    caplog.set_level(logging.DEBUG)
    person = start(person=True)
    person.post(f"{V1}/identity/make")
    state = tmp_path / "home" / ".local" / "state" / "amemo"
    secret = secret_of(state)
    words = keyfile.to_words(secret)
    w = window(person, "save")
    answers = [person.post(f"{V1}/identity/save", json={"window": w, "password": "ab"}),
               person.post(f"{V1}/identity/save", json={"window": w, "password": PASSWORD})]
    answers.append(person.post(f"{V1}/identity/saved", json={"window": w, "password": OTHER}))
    answers.append(person.post(f"{V1}/identity/saved", json={"window": w, "password": PASSWORD}))
    w = window(person, "words")
    answers.append(person.post(f"{V1}/identity/words", json={"window": w, "opener": {"password": OTHER}}))
    shown = person.post(f"{V1}/identity/words", json={"window": w, "opener": {"password": PASSWORD}})
    assert shown.json()["words"] == words                         # слова — только в этом ответе
    w = window(person, "enter")
    answers.append(person.post(f"{V1}/identity/enter", json={"window": w, "opener": {"words": " ".join(words)}}))
    answers.append(person.post(f"{V1}/identity/enter", json={"window": w, "opener": {"password": OTHER}}))
    answers.append(person.get(f"{V1}/identity"))
    answers.append(start().get(f"{V1}/identity"))
    forms = [" ".join(words), ",".join(words), ", ".join(words), json.dumps(words), json.dumps(words, ensure_ascii=False),
             str(words), repr(tuple(words)), "\n".join(words), " ".join(words[:6])]
    forms += [f.upper() for f in forms] + [f.title() for f in forms]
    secrets_ = [keys.b64url(secret), secret.hex(), secret.hex().upper(), PASSWORD, OTHER, *forms]
    places = {"log": caplog.text, "answers": "\n".join(a.text + str(a.headers) for a in answers),
              "base": _everything_in_the_base(kb)}
    for where, text in places.items():
        for s in secrets_:
            assert s not in text, (where, s[:3])
    # файл ключа: секрет зашифрован
    assert keys.b64url(secret) not in answers[1].text and secret.hex() not in answers[1].text


def test_key_tables_go_into_the_copy_and_the_keys_folder_does_not():
    """Таблицы ключей считаются в манифесте копии; секрет — в <state>/keys, которой копия не касается (amemo backup
    create говорит об этом строкой backup.KEYS_NOTE: tests/test_cli.py). В базе секрета нет — выше."""
    counted = backup.counted_tables({"0061_keys.sql"})
    assert {"key_public", "person_key", "computer_key", "revision_signature", "person_was", "written_here"} <= set(counted)


# --- ревью net-5b: каждая починка — тест, который без неё падает ---

def _other_base(state):
    data = doc(state)
    put(state, {**data, "base": str(uuid.uuid4()), "person": {**data["person"], "made": "2001-01-01T00:00:00Z"}})
    return doc(state)


def _asides(state, why):
    return sorted(p for p in keyfile.folder(state).iterdir() if p.name.endswith(f".{why}.json"))


@pytest.mark.parametrize("press", ["new", "enter", "place"])
def test_a_key_file_of_another_base_is_set_aside_not_erased(kb, state, me, press):
    """KF-1, P1, S3: «Новый ключ», «Ввести ключ» и «Подключить» на том же id над person.json другой базы."""
    keyfile.make(kb, state, me)
    theirs = _other_base(state)
    assert keyfile.settle(kb, state, me)["state"] == "missing"
    if press == "new":
        keyfile.renew(kb, state, me)
    elif press == "enter":
        keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(bytes([3]) * 16)}, yes=True)
    else:                                                          # тот же id, что строка own: _place
        keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(keys.unb64url(theirs["person"]["secret"]))},
                      yes=True)
    [aside] = _asides(state, "other")
    assert json.loads(aside.read_text(encoding="utf-8")) == theirs   # секрет другой базы цел, рядом с датой
    assert doc(state)["computer"] == theirs["computer"]                 # ключ компьютера тот же
    assert doc(state)["person"]["made"] != "2001-01-01T00:00:00Z"   # made файла другой базы не взят


def test_a_file_that_is_not_utf8_is_set_aside_as_damaged(kb, state, me):
    """S1, KF-4: байты не UTF-8 — повреждённый файл, не 400 и не 500."""
    keyfile.folder(state).mkdir(parents=True)
    (keyfile.folder(state) / keyfile.NAME).write_bytes(b"\xff\xfe{")
    assert keyfile.settle(kb, state, me)["state"] == "none"
    assert len(_asides(state, "broken")) == 1 and not (keyfile.folder(state) / keyfile.NAME).exists()


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="права — POSIX, не root")
def test_a_keys_folder_that_cannot_be_used_says_it_does_not_work_here(start, kb, tmp_path):
    """S1, KF-4, N5B-ACC-3: файл не прочесть — no_work и файл цел; папку не записать — 503 no_work, не 500."""
    person = start(person=True)
    state = tmp_path / "home" / ".local" / "state" / "amemo"
    person.post(f"{V1}/identity/make")
    path = keyfile.folder(state) / keyfile.NAME
    before = path.read_bytes()
    path.chmod(0)
    try:
        shown = person.get(f"{V1}/identity")
        assert shown.status_code == 200 and shown.json()["key"]["state"] == "no_work"
        problem(person.post(f"{V1}/identity/new", json={"window": window(person, "new")}), 503, "no_work",
                "/identity/new", "post")
    finally:
        path.chmod(0o600)
    assert path.read_bytes() == before                             # файл, который не прочесть, не перезаписан


def test_an_os_error_of_a_write_is_no_work_through_the_service(start, kb, monkeypatch):
    """N5B-ACC-3: диск полон при «Сделать» — 503 no_work, не 500 internal."""
    person = start(person=True)

    def full(*a, **k):
        raise OSError(28, "No space left on device")
    monkeypatch.setattr(keyfile.os, "fsync", full)
    problem(person.post(f"{V1}/identity/make"), 503, "no_work", "/identity/make", "post")


def test_an_id_marked_replaced_here_stays_before_and_is_never_own_again(kb, state, me):
    """S2: «Ввести ключ» с прежним (потерянным) id: он остаётся «Раньше», нынешний — свой."""
    first = bytes([11]) * 16
    keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(first)}, yes=True)
    old = keys.derive(first, "identity")
    keyfile.renew(kb, state, me)
    now = doc(state)["person"]["id"]
    found = keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(first)})
    assert found["case"] == "before"
    keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(first)}, yes=True)
    assert doc(state)["person"]["id"] == now                       # секрет нынешнего не перезаписан
    assert set(own_rows(kb)) == {(old.id(), "replaced"), (now, "own")}


def test_bind_clears_the_statements_on_a_row_it_makes_own(kb, state, me):
    """S2: файл снова держит прежний id (копия папки) — на строке own не остаётся replace и «украден»."""
    keyfile.make(kb, state, me)
    old = doc(state)
    keyfile.renew(kb, state, me, stolen=True)
    keyfile.write(state, old)
    keyfile.settle(kb, state, me)
    row = kb.execute("SELECT state, next_id, next_signed, next_sig, next_sig_to, stolen FROM person_key "
                     "WHERE id = %s", (old["person"]["id"],)).fetchone()
    assert row == ("own", None, None, None, None, False)


def test_saved_locks_only_the_key_that_is_in_the_file_after_the_password_check(kb, state, me, monkeypatch):
    """KF-3, S4: «Новый ключ» из другого окна, пока идёт Argon2id в saved, — changed; новый секрет цел."""
    keyfile.make(kb, state, me)
    document = keyfile.save_document(kb, state, me, "Анна", PASSWORD)
    slow = keyfile.open_file

    def meanwhile(*a, **k):
        out = slow(*a, **k)
        keyfile.renew(kb, state, me)
        return out
    monkeypatch.setattr(keyfile, "open_file", meanwhile)
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.saved(kb, state, me, document, PASSWORD)
    assert refused.value.code == "changed"
    assert doc(state)["person"]["state"] == "open" and doc(state)["person"]["id"] != document["id"]


def test_a_new_key_broken_off_in_the_base_keeps_the_previous_file(kb, state, me, monkeypatch):
    """S5: файл пишется последним в транзакции: строка не легла — прежний секрет на диске, замена не потеряна."""
    keyfile.make(kb, state, me)
    before = (keyfile.folder(state) / keyfile.NAME).read_bytes()

    def fall(*a, **k):
        raise RuntimeError("the connection was lost")
    monkeypatch.setattr(keyfile, "_bind", fall)
    with pytest.raises(RuntimeError):
        keyfile.renew(kb, state, me)
    assert (keyfile.folder(state) / keyfile.NAME).read_bytes() == before


def test_adopt_keeps_the_former_uid_whichever_way_it_is_called(kb, state, me):
    """S6: amemo identity adopt и POST /identity/adopt тоже кладут прежний uid в person_was."""
    from amemo import ids

    keyfile.make(kb, state, me)
    born = str(ids.uuid7())
    identity.adopt(kb, PERSON, born)
    assert kb.execute("SELECT uid FROM person_was").fetchall() == [(me,)]
    assert kb.execute("SELECT DISTINCT person FROM person_key").fetchall() == [(uuid.UUID(born),)]


def test_an_expired_window_is_dropped_on_get():
    """KF-2, N5B-ACC-2, P10: истёкшее окно с его данными не остаётся в памяти."""
    late = keyfile.Windows(seconds=-1)
    value = late.open("words")
    late.open_[value]["data"]["expected"] = {3: "abandon"}
    with pytest.raises(keyfile.KeyfileError):
        late.get(value, "words")
    assert value not in late.open_


def test_a_quiet_check_does_not_queue_behind_another(kb, state, me):
    """KF-6: пока идёт одна проверка, тихая отвечает busy сразу и соединение не держит."""
    import threading

    document = locked(kb, state, me)
    refused = {}

    def check():
        try:
            keyfile.open_file(document, PASSWORD, quiet=True)
        except keyfile.KeyfileError as e:
            refused.update(code=e.code, status=e.status)
    keyfile.GUARD.lock.acquire()
    try:
        waiting = threading.Thread(target=check, daemon=True)
        waiting.start()
        waiting.join(10)                                           # без починки она ждала бы в очереди
    finally:
        keyfile.GUARD.lock.release()
    assert refused == {"code": "busy", "status": 429}


@pytest.mark.parametrize("at", ["yesterday", "\ud800", "9999-99-99T99:99:99Z", "2026-12-24 05:02:11", 5])
def test_at_of_a_key_file_is_a_time_or_it_is_not_a_key_file(kb, state, me, monkeypatch, at):
    """KF-5: `at` проверяется до Argon2id: «Это не файл ключа», не 400 общий и не 500."""
    document = {**sealed(bytes([4]) * 16, PASSWORD, me, "Анна"), "at": at}
    monkeypatch.setattr(keys, "unlock", lambda *a, **k: pytest.fail("Argon2id ran"))
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.parse_file(json.dumps(document))
    assert refused.value.code == "not_file"


def test_crystals_that_are_not_a_list_do_not_fail_the_file(kb, state, me):
    """KF-5: crystals не список внутри файла — пусто, не 500."""
    secret = bytes([8]) * 16
    document = keyfile._seal(secret, keyfile.password_bytes(PASSWORD), {"uid": str(me), "name": "", "crystals": 5})
    assert keyfile.open_file(document, PASSWORD)["crystals"] == []


@pytest.mark.skipif(os.name != "posix", reason="права папки — POSIX")
def test_a_keys_folder_open_to_others_is_named_in_the_log_and_the_check(kb, state, me, monkeypatch, caplog, dsn):
    """KF-7: chmod ничего не сделал (WSL на диске Windows) — одна строка в журнале и поле --check с папкой."""
    from amemo import db, settings, updates

    monkeypatch.setattr(updates, "preload", lambda: [])          # поле --check, не весь пакет и не миграции
    monkeypatch.setattr(db, "rehearse", lambda conn: [])
    keyfile.folder(state).mkdir(parents=True, mode=0o755)
    keyfile.folder(state).chmod(0o755)
    monkeypatch.setattr(keyfile.os, "chmod", lambda *a, **k: None)
    caplog.set_level(logging.WARNING, logger="amemo.keys")
    keyfile.make(kb, state, me)
    assert [r for r in caplog.records if str(keyfile.folder(state)) in r.getMessage()]
    assert keyfile.open_to_others(state) == str(keyfile.folder(state))
    checked = updates.self_check(settings.load({"AMEMO_DSN": dsn, "AMEMO_STATE": str(state), "HOME": str(state)}))
    assert checked["keys_folder_open"] == str(keyfile.folder(state))


def test_opened_refuses_a_file_of_another_id_before_argon2id(kb, state, me, monkeypatch):
    """P9: свой ключ locked, файл с чужим id — not_own без Argon2id."""
    locked(kb, state, me)
    other = sealed(bytes([5]) * 16, PASSWORD, me, "Анна")
    monkeypatch.setattr(keys, "unlock", lambda *a, **k: pytest.fail("Argon2id ran"))
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.opened(state, {"file": other, "password": PASSWORD})
    assert refused.value.code == "not_own"


SAMPLE = Path(__file__).parent / "fixtures" / "amem-secret-1.json"
SAMPLE_PASSWORD = "образец-файла-ключа-2026"
SAMPLE_SECRET = bytes(range(100, 116))


def test_the_key_file_format_against_a_fixed_sample():
    """P9: файл ключа amem.secret/1, сделанный один раз и лежащий в репозитории, открывается тем же паролем в тот
    же секрет: смена AAD, KDF или полей, которая сломала бы уже сохранённые файлы, видна сразу."""
    document = json.loads(SAMPLE.read_text(encoding="utf-8"))
    assert set(document) == {"format", "set", "id", "at", "kdf", "nonce", "box"}
    assert document["format"] == "amem.secret/1" and document["kdf"]["memory"] == 262144
    opened_ = keyfile.open_file(keyfile.parse_file(SAMPLE.read_bytes()), SAMPLE_PASSWORD)
    assert opened_["secret"] == SAMPLE_SECRET and opened_["name"] == "Образец"
    assert document["id"] == keys.derive(SAMPLE_SECRET, "identity").id()


IDENTITY_POSTS_BODY = {"for": "save", "window": "x"}


def test_key_addresses_are_closed_on_a_service_open_to_the_network_without_tokens(start, kb):
    """N5B-ACC-1: служба без токенов не на loopback (--no-auth): каждый POST /identity/* — 403 local_only."""
    person = start({"AMEMO_HOST": "0.0.0.0"}, person=True)
    assert person.get(f"{V1}/identity").status_code == 200
    for end in IDENTITY_POSTS:
        refused = person.post(f"{V1}/identity/{end}", json=IDENTITY_POSTS_BODY)
        assert refused.status_code == 403 and refused.json()["code"] == "local_only", (end, refused.text)
    home = start(person=True)                                      # на loopback окно открывается
    assert home.post(f"{V1}/identity/window", json={"for": "save"}).status_code == 200


def test_key_addresses_want_the_door_not_a_bare_cookie(start, kb, tmp_path):
    """N5B-ACC-1, net-6: cookie общего компьютера без значения двери — 403 door на каждом POST /identity/*; дверь —
    файл 0600 в папке ключей, одна и та же у службы и приложения."""
    home = start(person=True)
    state = home.app.state.settings.state
    door = home.headers.pop("X-Amemo-Door")
    assert door == keyfile.door(state) and len(door) == 43
    if os.name == "posix":
        assert (keyfile.folder(state) / keyfile.DOOR).stat().st_mode & 0o777 == 0o600
    for end in IDENTITY_POSTS:
        refused = home.post(f"{V1}/identity/{end}", json=IDENTITY_POSTS_BODY)
        assert refused.status_code == 403 and refused.json()["code"] == "door", (end, refused.text)
        wrong = home.post(f"{V1}/identity/{end}", json=IDENTITY_POSTS_BODY, headers={"X-Amemo-Door": "x" * 43})
        assert wrong.json()["code"] == "door", end
    assert home.get(f"{V1}/identity").status_code == 200       # сам вид без секрета открыт
    assert home.post(f"{V1}/identity/window", json={"for": "save"}, headers={"X-Amemo-Door": door}).status_code == 200


def test_make_refuses_while_a_server_names_an_id_of_this_person_unless_anyway(start, kb):
    """repairs-net-1: on a second computer a server already names Anna's id; «Сделать» would make a second id that
    bars the real one: 409 key_elsewhere. «Сделать новый» (anyway) makes it for a person who lost everything."""
    person = start(person=True)
    uid = identity.ensure(kb, PERSON)
    other = keys.derive(bytes([56]) * 16, "identity").id()
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', 'server')",
               (uid, uuid.uuid4(), other))
    problem(person.post(f"{V1}/identity/make"), 409, "key_elsewhere", "/identity/make", "post")
    assert kb.execute("SELECT count(*) FROM person_key WHERE person = %s AND state = 'own'", (uid,)).fetchone()[0] == 0
    made = contract.check(person.post(f"{V1}/identity/make", json={"anyway": True}), "/identity/make", "post")
    assert made["key"]["state"] == "open" and keyfile.loose(kb) is None     # chosen: it gives way to nothing


# --- второй компьютер: id без секрета («Ваш id сделан на «Ноутбуке». Это вы?» — «Да») ---

def asked(kb, id_, name="Ноутбук") -> str:
    """Вопрос сервера, как его оставляет обмен (person_keys._send); ответ — id кристалла."""
    crystal = str(uuid.uuid4())
    kb.execute("INSERT INTO meta (key, value) VALUES (%s, %s)",
               (f"keys_ask:{crystal}", Jsonb({"ids": [id_], "id": id_, "computers": [name]})))
    return crystal


def test_take_gives_the_id_without_the_secret(kb, state, me):
    """net-6: id другого компьютера — свой, секрета здесь нет (absent)."""
    asked(kb, other_id())
    assert keyfile.take(kb, state, me, other_id()) is True
    shown = keyfile.view(kb, state, me)
    assert shown["id"] == other_id() and shown["key"]["state"] == "absent" and shown["asks"] == []
    assert own_rows(kb) == [(other_id(), "own")]
    person = doc(state)["person"]
    assert "secret" not in person and person["locked"] is None and doc(state)["computer"]["id"]
    assert keyfile.take(kb, state, me, other_id()) is False            # тот же id — уже взят
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.take(kb, state, me, "не id")
    assert refused.value.code == "bad_request" and doc(state)["person"]["id"] == other_id()
    # «Новый ключ» на первом компьютере: id без секрета сменяется по новому «Да», прежний остаётся в «Раньше»
    assert keyfile.take(kb, state, me, other_id(8)) is True
    shown = keyfile.view(kb, state, me)
    assert (shown["id"], shown["key"]["state"], [w["id"] for w in shown["was"]]) == (other_id(8), "absent", [other_id()])


# a20: «Готово» визитки в первом запуске делает ключ на каждом новом компьютере; пока о нём никто не знает, он уступает

def _signed(kb, state, me) -> str:
    """Первый запуск: ключ и подписанная, никому не показанная визитка."""
    from amemo import people
    people.save_draft(kb, str(me), {"about": "Лаборатория"})
    return people.sign(kb, state, str(me), "Анна")["id"]


@pytest.mark.parametrize("road", ["yes", "words", "file"])
def test_a_key_nobody_knows_gives_way_without_a_trace(kb, state, me, road):
    from amemo import people
    _signed(kb, state, me)
    if road == "yes":
        assert keyfile.take(kb, state, me, other_id()) is True
    else:
        opener = {"words": keyfile.to_words(bytes([7]) * 16)} if road == "words" \
            else {"file": sealed(bytes([7]) * 16, PASSWORD, me, "Анна"), "password": PASSWORD}
        assert keyfile.enter(kb, state, PERSON, me, opener, yes=True)["case"] in ("yours", "connect")
    shown = keyfile.view(kb, state, me)
    assert (shown["id"], shown["was"]) == (other_id(), []) and own_rows(kb) == [(other_id(), "own")]
    assert kb.execute("SELECT count(*) FROM people_card").fetchone()[0] == 0 and people.hidden(kb) == []
    page = people.mine(kb, str(me), "Анна")
    assert (page["draft"]["about"], page["card"], page["before"]) == ("Лаборатория", None, [])
    assert keyfile.loose(kb) is None                                 # принесённый ключ другому уже не уступает


@pytest.mark.parametrize("known", ["server", "former", "shown", "anyway", "entered"])
def test_a_key_somebody_knows_or_the_person_chose_never_gives_way(kb, state, me, known):
    from amemo import ids, people
    own = _signed(kb, state, me)
    if known == "former":                                            # «Новый ключ», а прежний id знает кристалл
        first, own = own, keyfile.renew(kb, state, me)["id"]
    if known in ("server", "former"):
        kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'waiting', 'server')",
                   (me, uuid.uuid4(), first if known == "former" else own))
    elif known == "shown":
        remote = ids.uuid7()
        kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', "
                   "'https://lab.example.org', 'amt_x', 'Лаборатория')", (remote,))
        people.save_draft(kb, str(me), {"about": "Лаборатория", "where": [str(remote)]})
        people.show(kb, state, str(me), "Анна")
    elif known == "anyway":                                          # «Сделать новый», «Новый ключ» при вопросе
        asked(kb, other_id())
        own = keyfile.renew(kb, state, me)["id"]
    else:
        keyfile.enter(kb, state, PERSON, me, {"words": keyfile.to_words(bytes([3]) * 16)}, yes=True)
        own = other_id(3)
    with pytest.raises(keyfile.KeyfileError) as refused:
        keyfile.take(kb, state, me, other_id())
    assert refused.value.code == "key_exists" and doc(state)["person"]["id"] == own


def test_the_words_open_the_key_of_a_taken_id(kb, state, me):
    """absent — не тупик: слова или файл того же id кладут секрет и сюда."""
    keyfile.take(kb, state, me, other_id())
    words = {"words": keyfile.to_words(bytes([7]) * 16)}
    for opener in (None, {}, {"password": PASSWORD}):                # a20: пароля к чужому компьютеру здесь нет
        with pytest.raises(keyfile.KeyfileError) as refused:
            keyfile.opened(state, opener)
        assert (refused.value.code, refused.value.status) == ("key_elsewhere", 409)
    assert keyfile.opened(state, words) == bytes([7]) * 16           # на одно действие
    keyfile.enter(kb, state, PERSON, me, words, yes=True)
    shown = keyfile.view(kb, state, me)
    assert shown["id"] == other_id() and shown["key"]["state"] == "open"


def test_the_entered_key_becomes_own_when_a_crystal_asks_about_it(kb, state, me):
    """read-21 keys-0: here is an id without its secret that one crystal accepted, and another crystal asks about the
    new id. The secret of the new one settles it; before, it went to «Раньше» and the new id could not be taken."""
    keyfile.take(kb, state, me, other_id())
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', 'server')",
               (me, uuid.uuid4(), other_id()))
    words = {"words": keyfile.to_words(bytes([8]) * 16)}
    assert keyfile.enter(kb, state, PERSON, me, words)["case"] == "before"          # nobody asks: the own one stays
    asked(kb, other_id(8))
    keyfile.enter(kb, state, PERSON, me, words, yes=True)
    shown = keyfile.view(kb, state, me)
    assert (shown["id"], shown["key"]["state"]) == (other_id(8), "open")


def test_yes_takes_exactly_the_id_that_was_shown(start, kb):
    """Сервер один id сюда не ставит: до «Да» ключа нет; id не из вопроса и чужой кристалл — отказ, ничего не
    записано."""
    person = start(person=True)
    crystal = asked(kb, other_id())
    seen = contract.check(person.get(f"{V1}/identity"), "/identity", "get")
    assert seen["key"]["state"] == "none"
    assert seen["asks"] == [{"kind": "made_on", "crystal": crystal, "crystal_name": None, "name": "Ноутбук", "id": other_id(),
                             "shown": keys.shown(other_id())}]
    for body, status, code in (({"crystal": crystal, "id": other_id()}, 400, "bad_request"),
                               ({"crystal": crystal, "id": other_id(8), "yes": True}, 409, "changed"),
                               ({"crystal": str(uuid.uuid4()), "id": other_id(), "yes": True}, 404, "not_found")):
        problem(person.post(f"{V1}/identity/id", json=body), status, code, "/identity/id", "post")
    assert person.get(f"{V1}/identity").json()["key"]["state"] == "none"
    body = {"crystal": crystal, "id": other_id(), "yes": True}
    taken = contract.check(person.post(f"{V1}/identity/id", json=body), "/identity/id", "post")
    assert taken["id"] == other_id() and taken["key"]["state"] == "absent" and taken["asks"] == []


def test_the_link_for_a_second_computer_wants_a_window_and_the_password_of_a_saved_key(start, kb, monkeypatch):
    """net-10: ссылка на день открывает все облачные кристаллы человека, поэтому сохранённый ключ просит пароль."""
    from amemo import pair

    monkeypatch.setattr(pair, "make", lambda conn, *, agent, opener=None: {
        "link": "amemo-add:e30", "expires_at": "2026-12-28T10:00:00+00:00", "crystals": []})
    person = start(person=True)
    state, uid, path = person.app.state.settings.state, identity.ensure(kb, PERSON), "/identity/computers/link"
    keyfile.make(kb, state, uid)

    def link(**body):
        return person.post(f"{V1}{path}", json=body)
    problem(link(), 403, "window", path, "post")
    problem(link(window=window(person, "save")), 403, "window", path, "post")
    w = window(person, "link")
    made = link(window=w)                                          # ключ открыт — пароля ещё нет
    assert made.headers["cache-control"] == "no-store"
    assert contract.check(made, path, "post")["link"] == "amemo-add:e30"
    problem(link(window=w), 403, "window", path, "post")           # окно потрачено
    document = keyfile.save_document(kb, state, uid, "Анна", PASSWORD)
    keyfile.saved(kb, state, uid, document, PASSWORD)
    w = window(person, "link")
    problem(link(window=w), 400, "bad_request", path, "post")
    problem(link(window=w, opener={"password": OTHER}), 400, "wrong_password", path, "post")
    assert contract.check(link(window=w, opener={"password": PASSWORD}), path, "post")["link"] == "amemo-add:e30"
