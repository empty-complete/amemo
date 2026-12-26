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
