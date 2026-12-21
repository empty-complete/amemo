from test_catalyst_orchestrator import dialogue_run as dialogue_run

from amemo.catalyst.team.styles import customize, presets


def test_preset_copies_are_independent():
    scholar = presets()["scholar"]
    a = customize(scholar, {"initiative": "medium"}, "first")
    b = customize(scholar, {"initiative": "high"}, "second")
    assert a["id"] != b["id"] and not a["builtin"]
    assert scholar == presets()["scholar"] and scholar["initiative"] == "low"


def test_style_copy_selection_and_locale_are_bound_to_admission(dialogue_run):
    from amemo.catalyst import jobs
    from test_catalyst_team import accept, review

    client, app, body, _, _ = dialogue_run
    for key in ("first", "second"):
        state = accept(
            client, review(client, "style", {"base": "scholar", "id": key, "patch": {"initiative": "medium"}})
        )
    assert {s["id"] for s in state["styles"]} >= {"scholar", "first", "second"}
    accept(client, review(client, "select", {"style": "first", "language": "system"}))
    result = client.post(
        "/api/v1/catalyst/dialogue", json={**body, "context": {**body["context"], "ui_language": "ru"}}
    )
    result.raise_for_status()
    accept(client, review(client, "select", {"style": "second", "language": "en"}))
    with app.pool.connection() as conn:
        old = jobs._row(conn, app.catalyst_owner, result.json()["id"])
        assert "Russian" in old["snapshot"]["team"]["style"]
    result = client.post(
        "/api/v1/catalyst/dialogue",
        json={**body, "client_key": "new", "context": {**body["context"], "ui_language": "ru"}},
    )
    result.raise_for_status()
    with app.pool.connection() as conn:
        new = jobs._row(conn, app.catalyst_owner, result.json()["id"])
        assert "English" in new["snapshot"]["team"]["style"]
