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
