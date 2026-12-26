"""П9.11 (литература, lit-37): ключа записи Zotero нет в базе и журналах; он живёт только в памяти отправки. Бэкап
и подборка берут данные из базы, поэтому ключа нет и в них. Тест идёт только в CI."""
import logging

from amemo.zotero import send
from test_zotero_send import card, ready

pytest_plugins = ["test_service_write", "test_zotero_files"]


def test_p9_11_the_key_of_zotero_is_nowhere(kb, store, docs, zotero, caplog):
    ready(kb, store, docs, zotero)
    card(kb, store, docs, {"type": "report", "title": "Report whose key is forgotten"})
    zotero.window = "always"
    with caplog.at_level(logging.DEBUG):
        with zotero.sending():
            send.send(kb, store, files="none", base=zotero.base)
    [key] = list(zotero._keys)
    assert key not in caplog.text
    tables = [t for (t,) in kb.execute("SELECT table_name FROM information_schema.tables WHERE table_schema = "
                                       "current_schema() AND table_type = 'BASE TABLE'")]
    for table in tables:
        found = kb.execute(f'SELECT count(*) FROM "{table}" t WHERE t::text LIKE %s', (f"%{key}%",)).fetchone()[0]
        assert found == 0, table
    assert key not in repr(send._Writer("user", zotero.base, "x", None).__dict__)
