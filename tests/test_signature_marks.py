"""Пометки у имени (net-11, вторая половина; «Личность» 7, «Проверка», таблица пометок): верная подпись — ничего;
подменённая — «Автор не подтверждён» (подпись не подходит); отозванный раньше компьютер — «компьютер отозван»;
id ждёт — «Новый id»; никогда не две пометки; текст принят и показан всегда."""
from amemo import text_signatures

pytest_plugins = ["test_team_service", "sync_support", "test_text_signatures"]


def _published_to_b(two):
    from sync_support import doc
    from test_text_signatures import _published
    a, b = two["a"], two["b"]
    _published(a, doc("Пометка у имени"))
    b.exchange()
    rev = b.conn.execute("SELECT revision FROM revision_signature").fetchone()[0]
    return b, rev


def test_a_right_signature_shows_nothing_and_fits_in_the_copy(signing):
    b, rev = _published_to_b(signing)
    assert b.conn.execute("SELECT fits FROM revision_signature WHERE revision = %s", (rev,)).fetchone()[0] is True
    assert text_signatures.check(b.conn, rev) is None
    assert text_signatures.sign_line(b.conn, rev) is None


def test_a_changed_text_is_marked_once_and_still_shown(signing):
    b, rev = _published_to_b(signing)
    with b.conn.transaction():
        b.conn.execute("SET LOCAL session_replication_role = replica")     # подмена, как у нечестного сервера
        b.conn.execute("UPDATE revision_signature SET fits = NULL WHERE revision = %s", (rev,))
        b.conn.execute("UPDATE atom_revision SET payload = jsonb_set(payload, '{label,ru}', '\"Подменено\"') "
                       "WHERE id = %s", (rev,))
    text_signatures.verify(b.conn, rev)
    assert text_signatures.check(b.conn, rev) == {"mark": "unconfirmed", "why": "bad", "date": None}
    assert text_signatures.sign_line(b.conn, rev) == {"state": "bad", "date": None}
    assert b.conn.execute("SELECT count(*) FROM atom_revision WHERE id = %s", (rev,)).fetchone()[0] == 1


def test_a_computer_revoked_before_the_text_is_marked(signing):
    b, rev = _published_to_b(signing)
    id_, key, first = b.conn.execute("SELECT id, key, first_seen FROM revision_signature WHERE revision = %s",
                                     (rev,)).fetchone()
    b.conn.execute("INSERT INTO computer_key (id, key, cancelled, cancel_signed, cancel_sig) VALUES "
                   "(%s, %s, %s - interval '1 day', 'x', '\\x00') ON CONFLICT (id, key) DO UPDATE SET "
                   "cancelled = EXCLUDED.cancelled, cancel_signed = 'x', cancel_sig = '\\x00'", (id_, key, first))
    assert text_signatures.check(b.conn, rev)["why"] == "revoked"


def test_a_waiting_id_says_new_id_with_its_day(signing):
    b, rev = _published_to_b(signing)
    b.conn.execute("UPDATE revision_signature SET waiting = DATE '2026-12-24' WHERE revision = %s", (rev,))
    assert text_signatures.check(b.conn, rev) == {"mark": "new_id", "why": "waiting", "date": "2026-12-24"}


# --- net-11, «Текст под моим uid» и «без подписи» ---

def _revision_of(conn, label):
    return conn.execute("SELECT r.id FROM atom_revision r WHERE r.payload->'label'->>'ru' = %s ORDER BY r.n DESC "
                        "LIMIT 1", (label,)).fetchone()[0]


def test_a_text_under_my_uid_written_elsewhere_is_not_mine(signing):
    """Записано с моим токеном прямо на сервере (строка 12): пришло обменом без подписи, без sync_outbox и sent —
    не в «Моих» (person:<имя>.<uid8>), строка none с why elsewhere, у имени «Автор не подтверждён»."""
    import uuid
    from sync_support import doc
    a = signing["a"]
    got = a.transport.request("POST", "/api/v1/submit", json_body={
        "proposals": [{"target": "atom", "payload": doc("Со страницы сервера")}], "links": []})
    assert got.status == 200, got.json()
    a.exchange()
    rev = _revision_of(a.conn, "Со страницы сервера")
    writer = a.conn.execute("SELECT writer FROM catalyst_credit WHERE revision = %s", (rev,)).fetchone()[0]
    assert writer.startswith("person:") and writer.endswith("." + uuid.UUID(str(a.uid)).hex[:8])
    assert a.conn.execute("SELECT role, why FROM revision_signature WHERE revision = %s", (rev,)).fetchall() \
        == [("none", "elsewhere")]
    assert text_signatures.check(a.conn, rev) == {"mark": "unconfirmed", "why": "not_yours", "date": None}
    # обратный ход: запоздавшая строка sent — текст снова мой
    cs = a.conn.execute("SELECT changeset_id FROM atom_revision WHERE id = %s", (rev,)).fetchone()[0]
    text_signatures.written(a.conn, cs, "sent")
    assert text_signatures.reclaim(a.conn) == 1
    own = a.conn.execute("SELECT agent FROM person WHERE uid = %s", (a.uid,)).fetchone()[0]
    assert a.conn.execute("SELECT writer FROM catalyst_credit WHERE revision = %s", (rev,)).fetchone()[0] == own
    assert text_signatures.check(a.conn, rev) is None


def test_a_text_under_my_former_uid_needs_the_same_proof(signing):
    """Прежний uid (person_was) — тоже я, но назвать его может и сервер: без признаков текст не в «Моих»."""
    import uuid
    from test_text_signatures import _published
    from sync_support import doc
    a, b = signing["a"], signing["b"]
    a.conn.execute("INSERT INTO person_was (uid) VALUES (%s)", (b.uid,))
    _published(b, doc("Под прежним uid"))
    a.exchange()
    rev = _revision_of(a.conn, "Под прежним uid")

    def writer():
        return a.conn.execute("SELECT writer, person->>'uid' FROM catalyst_credit WHERE revision = %s",
                              (rev,)).fetchone()
    assert writer()[0].endswith("." + uuid.UUID(str(b.uid)).hex[:8]) and writer()[1] == str(b.uid)
    assert text_signatures.check(a.conn, rev)["why"] == "not_yours"
    cs = a.conn.execute("SELECT changeset_id FROM atom_revision WHERE id = %s", (rev,)).fetchone()[0]
    text_signatures.written(a.conn, cs, "sent")
    assert text_signatures.reclaim(a.conn) == 1 and writer() == (a.agent, str(a.uid))


def test_my_text_from_this_computer_stays_mine(signing):
    from test_text_signatures import _published
    from sync_support import doc
    a = signing["a"]
    _published(a, doc("Моё отсюда"))
    rev = _revision_of(a.conn, "Моё отсюда")
    assert not a.conn.execute("SELECT 1 FROM revision_signature WHERE role = 'none'").fetchone()
    assert text_signatures.check(a.conn, rev) is None


def _unsigned(monkeypatch, member, label):
    from test_text_signatures import _published
    from sync_support import doc
    with monkeypatch.context() as m:                    # undo() снял бы и подмены фикстур
        m.setattr(text_signatures, "sign", lambda *a, **k: None)
        _published(member, doc(label))


def test_unsigned_is_written_once_on_receipt_when_the_id_was_known(signing, monkeypatch):
    from test_text_signatures import _published
    from sync_support import doc
    a, b = signing["a"], signing["b"]
    _published(a, doc("С подписью"))                    # id человека доходит, когда у него есть текст в кристалле
    b.exchange()                                        # id a здесь известен, полное чтение дошло до конца
    assert b.conn.execute("SELECT 1 FROM person_key WHERE person = %s", (a.uid,)).fetchone()
    _unsigned(monkeypatch, a, "Без подписи")
    b.exchange()
    rev = _revision_of(b.conn, "Без подписи")
    assert b.conn.execute("SELECT role, why FROM revision_signature WHERE revision = %s", (rev,)).fetchall() \
        == [("none", None)]
    assert text_signatures.check(b.conn, rev) is None
    assert text_signatures.sign_line(b.conn, rev) == {"state": "none", "date": None}


def test_the_first_full_read_writes_no_unsigned_for_older_texts(signing, monkeypatch):
    from amemo import sync
    a, b = signing["a"], signing["b"]
    _unsigned(monkeypatch, a, "Старый текст")
    b.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL, complete = true")    # строка от remote.add
    sync.attach(b.conn, b.name, b.transport)
    b.exchange()                                        # первое чтение: id a приходит вместе со старым текстом
    assert b.conn.execute("SELECT 1 FROM person_key WHERE person = %s", (a.uid,)).fetchone()
    rev = _revision_of(b.conn, "Старый текст")
    assert not b.conn.execute("SELECT 1 FROM revision_signature WHERE revision = %s", (rev,)).fetchone()
    assert text_signatures.sign_line(b.conn, rev) is None


def test_rows_with_empty_fits_are_checked_again_when_a_computer_arrives(signing):
    import uuid
    from amemo import person_keys
    b, rev = _published_to_b(signing)
    server, a = signing["server"], signing["a"]
    key = b.conn.execute("SELECT key FROM revision_signature WHERE revision = %s", (rev,)).fetchone()[0]
    b.conn.execute("UPDATE computer_key SET signed = NULL, sig = NULL WHERE key = %s", (key,))
    b.conn.execute("UPDATE revision_signature SET fits = NULL WHERE revision = %s", (rev,))
    assert text_signatures.verify(b.conn, rev) == 0     # computer ещё нет — не проверено
    field = person_keys.person_doc_keys(server, uuid.UUID(str(a.uid)), a.crystal)
    person_keys.take_person_keys(b.conn, uuid.UUID(str(a.uid)), b.crystal, field)
    assert b.conn.execute("SELECT fits FROM revision_signature WHERE revision = %s", (rev,)).fetchone()[0] is True


def test_a_text_of_another_member_leaves_as_sender_not_with_their_role(signing, tmp_path):
    """signatures-1: у ревизии Анны её подпись author; Борис отправляет её дальше (потерянная, другой кристалл) —
    sender, а не author его ключом."""
    import uuid
    from amemo import keyfile
    b, rev = _published_to_b(signing)
    keyfile.make(b.conn, tmp_path / "state-bella", uuid.UUID(str(b.uid)))
    assert text_signatures.role(b.conn, rev) == "sender"


# --- net-11, третья часть: «Один человек», «Разделить», «С подписью» ---

def test_one_person_takes_the_mark_away_and_separate_brings_it_back(signing):
    """Подпись другим id (строка визитки Z) у текста a: «другой id». «Один человек» a с Z — id принят здесь, пометки
    нет; «Разделить» — пометка снова. «С подписью: n из all» на странице a."""
    from amemo import people
    b, rev = _published_to_b(signing)
    a_uid = str(signing["a"].uid)
    assert people.person(b.conn, a_uid, None)["signed"] == {"n": 1, "all": 1}
    other = "Z" * 42 + "A"
    b.conn.execute("UPDATE revision_signature SET id = %s WHERE revision = %s", (other, rev))
    b.conn.execute("INSERT INTO people_note (who) VALUES (%s) ON CONFLICT (who) DO NOTHING", (other,))
    assert text_signatures.check(b.conn, rev)["why"] == "other_id"
    people.one(b.conn, a_uid, other)
    assert text_signatures.check(b.conn, rev) is None
    people.separate(b.conn, other)
    assert text_signatures.check(b.conn, rev)["why"] == "other_id"


def _signed_by_a_key_the_server_named(conn, rev, uid):
    """The text is signed by N, a key a server named `bound` for uid (device link of an administrator); O, the id
    known before, is now `barred` in that crystal."""
    crystal = conn.execute("SELECT crystal FROM person_key WHERE person = %s AND crystal IS NOT NULL "
                           "AND state = 'bound'", (uid,)).fetchone()[0]
    conn.execute("UPDATE person_key SET state = 'barred', seen = now() - interval '2 days' WHERE person = %s "
                 "AND crystal = %s AND state = 'bound'", (uid, crystal))
    conn.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, 'pk1-N', 'bound', "
                 "'server')", (uid, crystal))
    conn.execute("INSERT INTO computer_key (id, key, signed, sig) VALUES ('pk1-N', 'ck1-N', 'x', '\\x00')")
    conn.execute("UPDATE revision_signature SET id = 'pk1-N', key = 'ck1-N', fits = true WHERE revision = %s "
                 "AND role <> 'none'", (rev,))
    return crystal


def test_a_key_named_only_by_the_server_proves_nothing_and_other_members_see_a_new_id(signing):
    """people-0: an administrator's device link makes N bound and O barred. On the person's own computer a text
    signed by N is not hers (only ids known here without the server's word are), but nothing is decided while she
    has no own key here; other members see «Новый id» at her name, because O was known in that crystal before N."""
    from datetime import datetime, timezone

    import psycopg
    from sync_support import doc
    from test_text_signatures import _published
    a, b = signing["a"], signing["b"]
    _published(a, doc("Чужим ключом"))
    b.exchange()
    rev = _revision_of(a.conn, "Чужим ключом")
    assert text_signatures._proved(a.conn, rev, a.uid, None)                   # signed by her own id: hers
    crystal = _signed_by_a_key_the_server_named(a.conn, rev, a.uid)
    assert not text_signatures._proved(a.conn, rev, a.uid, None)
    now = datetime.now(timezone.utc)
    assert text_signatures.elsewhere(a.conn, crystal, rev, uid=a.uid, changeset=None, recorded_at=now)
    try:
        with a.conn.transaction():
            a.conn.execute("DELETE FROM person_key WHERE person = %s AND crystal IS NULL", (a.uid,))
            assert not text_signatures.elsewhere(a.conn, crystal, rev, uid=a.uid, changeset=None, recorded_at=now)
            raise psycopg.Rollback()
    except psycopg.Rollback:                                               # pragma: no cover — taken by the block
        pass
    brev = _revision_of(b.conn, "Чужим ключом")
    assert text_signatures.check(b.conn, brev) is None
    _signed_by_a_key_the_server_named(b.conn, brev, a.uid)
    assert text_signatures.check(b.conn, brev)["mark"] == "new_id"


def test_a_barred_id_marks_only_texts_first_seen_after_the_barring(signing):
    """people-1: after a lost key O becomes barred; the texts signed by O before that keep no mark, and the copy
    stores the day the server names for the state, not the day it heard of it."""
    from amemo import keys, person_keys
    b, rev = _published_to_b(signing)
    uid = signing["a"].uid
    first = b.conn.execute("SELECT first_seen FROM revision_signature WHERE revision = %s AND role <> 'none'",
                           (rev,)).fetchone()[0]
    b.conn.execute("UPDATE person_key SET state = 'barred', since = %s + interval '1 day' WHERE person = %s "
                   "AND crystal IS NOT NULL AND state = 'bound'", (first, uid))
    assert text_signatures.check(b.conn, rev) is None
    b.conn.execute("UPDATE person_key SET since = %s - interval '1 day' WHERE person = %s AND state = 'barred'",
                   (first, uid))
    assert text_signatures.check(b.conn, rev) == {"mark": "unconfirmed", "why": "other_id", "date": None}
    a = signing["a"]
    crystal = a.conn.execute("SELECT crystal FROM person_key WHERE person = %s AND crystal IS NOT NULL",
                             (a.uid,)).fetchone()[0]
    old = keys.b64url(bytes(31) + b"\x04")
    person_keys._take_mine(a.conn, a.uid, crystal, {"ids": [{"id": old, "state": "barred",
                                                            "since": "2026-02-03T04:05:06Z"}]})
    assert a.conn.execute("SELECT since::date::text FROM person_key WHERE id = %s", (old,)).fetchone()[0] \
        == "2026-02-03"


def test_the_word_of_another_crystal_or_a_bundle_does_not_change_the_marks_here(signing):
    """people-3: the person's id barred in another crystal B leaves her texts in this crystal unmarked; an id that
    only an imported bundle names (waiting, import) does not count as hers here."""
    import uuid
    b, rev = _published_to_b(signing)
    uid = signing["a"].uid
    first, id_ = b.conn.execute("SELECT first_seen, id FROM revision_signature WHERE revision = %s "
                                "AND role <> 'none'", (rev,)).fetchone()
    b.conn.execute("UPDATE person_key SET since = %s - interval '1 day' WHERE person = %s AND id = %s",
                   (first, uid, id_))
    b.conn.execute("INSERT INTO person_key (person, crystal, id, state, by, since) VALUES (%s, %s, %s, 'barred', "
                   "'server', %s - interval '1 second')", (uid, uuid.uuid4(), id_, first))
    assert text_signatures.check(b.conn, rev) is None
    stranger = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ"
    b.conn.execute("INSERT INTO person_key (person, crystal, id, state, by) SELECT %s, crystal, %s, 'waiting', "
                   "'import' FROM person_key WHERE person = %s AND id = %s AND state = 'bound'",
                   (uid, stranger, uid, id_))
    b.conn.execute("INSERT INTO computer_key (id, key, signed, sig) VALUES (%s, 'ck1-X', 'x', '\\x00')", (stranger,))
    b.conn.execute("UPDATE revision_signature SET id = %s, key = 'ck1-X' WHERE revision = %s AND role <> 'none'",
                   (stranger, rev))
    assert text_signatures.check(b.conn, rev) == {"mark": "unconfirmed", "why": "other_id", "date": None}


def test_a_reference_to_a_record_whose_id_was_taken_here_still_fits(signing):
    """people-4: a record arrives under a new local id L (its id W was taken here, origin = W), and the body of a
    signed text that names atm:W is stored with atm:L. The signature was made over atm:W and still fits."""
    import uuid
    from sync_support import doc
    from test_text_signatures import _published
    a, b = signing["a"], signing["b"]
    wire = str(uuid.uuid4())
    _published(a, doc(f"Ссылка на atm:{wire}"))
    _published(a, doc("Запись с занятым id"))
    b.exchange()
    rev = _revision_of(b.conn, f"Ссылка на atm:{wire}")
    local = b.conn.execute("SELECT r.atom_id FROM atom_revision r WHERE r.id = %s",
                           (_revision_of(b.conn, "Запись с занятым id"),)).fetchone()[0]
    with b.conn.transaction():
        b.conn.execute("SET LOCAL session_replication_role = replica")
        b.conn.execute("UPDATE atom SET origin = %s WHERE id = %s", (wire, local))
        b.conn.execute("UPDATE atom_revision SET payload = jsonb_set(payload, '{label,ru}', to_jsonb(%s::text)) "
                       "WHERE id = %s", (f"Ссылка на atm:{local}", rev))
        b.conn.execute("UPDATE revision_signature SET fits = NULL WHERE revision = %s", (rev,))
    text_signatures.verify(b.conn, rev)
    assert b.conn.execute("SELECT fits FROM revision_signature WHERE revision = %s AND role <> 'none'",
                          (rev,)).fetchone()[0] is True
    assert text_signatures.check(b.conn, rev) is None
