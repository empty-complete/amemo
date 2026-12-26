"""Record versions, review round 4 of PR 253: the confirmation of «Отправить мою версию» says how many personal
records the text names, not only the first 50 (exposure-r4-5). Fails without its fix."""
from amemo import outgoing, records
from amemo.versions import actions
from test_versions_round3_send import edit_mine, uploaded  # noqa: F401 — the fixture

pytest_plugins = ["test_team_service", "sync_support"]


def test_exposure_r4_5_the_send_preview_counts_every_personal_record_it_names(uploaded):  # noqa: F811
    b, p = uploaded["b"], uploaded["ps"][0]
    many = outgoing.MENTIONS_MAX + 30
    titles = [f"Личная заметка {i}" for i in range(many)]
    records.commit(b.conn, [records.Item("atom", {"kind": "note", "label": {"ru": t}, "basis": "author"})
                            for t in titles], agent=b.agent)
    edit_mine(b, p, {"body": {"ru": " ".join(f"[[{t}]]" for t in titles)}})
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert len(preview["mentions"]) == outgoing.MENTIONS_MAX
    assert preview["mentions_total"] == many
