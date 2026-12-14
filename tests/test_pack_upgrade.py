"""Обновление базы, в которую пакеты загрузил прежний выпуск: дайджест пакета без текстов skills/.

До 0.1.0a17 дайджест пакета считался и по skills/*.md: правка текста навыка без новой версии ядра (0.1.0a15, 0.1.0a16)
давала «pack core 2.0.0: already loaded with other content», и обновление с 0.1.0a14 откатывалось. Ядро из
tests/fixtures/core-v0.1.0a14 — пакет ровно таким, каким его поставил выпуск 0.1.0a14 (git archive v0.1.0a14)."""
from pathlib import Path

from amemo import db, packs

CORE_A14 = Path(__file__).with_name("fixtures") / "core-v0.1.0a14"
A14, A15 = ("99e76cb96c50c0fcb6ee7c292cc8b0bb82dfcc715ec052dea99bb5eb07fdb72d",
            "0266d89f66b8ed356d3e524d38248563f8be61d7873c72656d6fedbb493a756e")


def _state(conn):
    pack = conn.execute("SELECT name, version, digest FROM pack ORDER BY name, version").fetchall()
    concepts = {tuple(r) for r in conn.execute("SELECT scheme, code FROM concept WHERE origin = 'core'")}
    active = conn.execute("SELECT code, version FROM template_active ORDER BY code").fetchall()
    return pack, concepts, active


def test_base_prepared_by_0_1_0a14_prepares_with_current_code(pg, monkeypatch):
    """База, в которую ядро поставил 0.1.0a14, готовится нынешним кодом без ошибки, и её состояние — как у новой.

    Выпуск 0.1.0a14 записал строку ядра с дайджестом прежнего вида своих файлов (A14, test_fixture_is_the_core_of_0_1_0a14):
    он и записывается в строку после загрузки фикстуры."""
    with monkeypatch.context() as m:
        m.setattr(packs, "discover", lambda: [CORE_A14])
        db.prepare(pg)
    pg.execute("UPDATE pack SET digest = %s WHERE name = 'core'", (A14,))
    _, concepts_before, active_before = _state(pg)

    db.prepare(pg)

    core = packs.load_pack(packs.CORE_PACK)
    pack, concepts, active = _state(pg)
    assert pack == [("core", "2.0.0", core.digest)]                    # одна строка ядра, дайджест нового вида
    assert concepts == concepts_before == {(c.scheme, c.code) for c in core.concepts}
    assert active == active_before == sorted((t.code, t.version) for t in core.templates)
    assert pg.execute("SELECT count(*) FROM template_active").fetchone()[0] == \
        pg.execute("SELECT count(DISTINCT code) FROM template_active").fetchone()[0]
    db.prepare(pg)                                                       # повторно — без ошибок и перемен
    assert _state(pg) == (pack, concepts, active)
