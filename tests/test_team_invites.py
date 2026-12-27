"""«Токены» и «Кто приглашает» на уровне базы (amemo/team.py; спецификация 2026-12-24-amemo-crystal-access-design,
разделы «Токены» и «Кто приглашает»): via, отзыв списком, удаление приглашений, close; роль не выше своей; двадцать
первое приглашение; шестой вошедший за сутки; понижение гасит приглашения; chain=1 берёт вчерашнего и не берёт
вошедшего месяц назад."""
import uuid

import pytest

from amemo import limits, sync_docs, team

pytest_plugins = ["test_service_write"]       # фикстура kb


def world(kb) -> dict:
    """Режим команды: администратор Анна и участник Борис (его ноутбук)."""
    made = team.init(kb)
    anna = team.join(kb, made["invitation"]["code"], name="Anna", device="laptop")
    boris = team.join(kb, team.invite(kb, role="member")["code"], name="Boris", device="laptop")
    return {"admin": uuid.UUID(anna["member"]["uid"]), "admin_token": anna["token_id"],
            "member": uuid.UUID(boris["member"]["uid"]), "member_token": uuid.UUID(boris["token_id"])}


def code_of(e) -> str:
    return e.value.code


def test_a_device_token_knows_the_token_it_came_from(kb):
    w = world(kb)
    made = team.invite(kb, member=w["member"], actor=w["member"], token=w["member_token"])
    phone = team.join(kb, made["code"], device="phone")
    listed = {t["id"]: t for t in team.tokens(kb, person=w["member"])["tokens"]}
    assert listed[phone["token_id"]]["via"] == str(w["member_token"])
    assert listed[str(w["member_token"])]["via"] is None
    assert listed[phone["token_id"]]["agent"] is False and listed[phone["token_id"]]["closed"] is False


def test_revoking_a_list_closes_the_tokens_and_deletes_their_invitations(kb):
    w = world(kb)
    made = team.invite(kb, member=w["member"], actor=w["member"], token=w["member_token"])
    phone = team.join(kb, made["code"], device="phone")
    pending = team.invite(kb, member=w["member"], actor=w["member"], token=uuid.UUID(phone["token_id"]))
    out = team.revoke_tokens(kb, [phone["token_id"]], actor=w["member"], actor_token=w["member_token"])
    assert out["invitations_deleted"] == 1 and out["tokens"][0]["closed"] is True
    assert kb.execute("SELECT 1 FROM invitation WHERE id = %s", (pending["id"],)).fetchone() is None
    assert team.authenticate(kb, phone["token"]) is None
    # свой токен своим же запросом — отозван, но не closed: вход по ключу его вернёт
    own = team.revoke_tokens(kb, [str(w["member_token"])], actor=w["member"], actor_token=w["member_token"])
    assert own["tokens"][0]["closed"] is False and own["tokens"][0]["revoked_at"]


def test_revoking_by_another_token_deletes_device_invitations_made_before_the_update(kb):
    """fix-3: приглашение своего устройства без by_token (до обновления) удаляется, когда токен человека отзывает
    другой — у занявшего чужой uid кода не остаётся."""
    w = world(kb)
    old = team.invite(kb, member=w["member"], actor=w["member"])            # by_token пуст
    team.revoke_tokens(kb, [str(w["member_token"])], actor=w["admin"], actor_token=uuid.UUID(w["admin_token"]))
    assert kb.execute("SELECT 1 FROM invitation WHERE id = %s", (old["id"],)).fetchone() is None


def test_an_unknown_token_in_the_list_changes_nothing(kb):
    w = world(kb)
    with pytest.raises(team.TeamError) as e:
        team.revoke_tokens(kb, [str(w["member_token"]), str(uuid.UUID(int=5))], actor=w["admin"])
    assert code_of(e) == "not_found"
    assert team.tokens(kb, person=w["member"])["tokens"][0]["revoked_at"] is None
    for bad in ([], "x", [str(uuid.UUID(int=1))] * 201):
        with pytest.raises(team.TeamError):
            team.revoke_tokens(kb, bad, actor=w["admin"])


def test_an_administrator_device_invitation_closes_the_earlier_computers(kb):
    w = world(kb)
    made = team.invite(kb, member=w["member"], actor=w["admin"], close=[str(w["member_token"])])
    assert made["closed"] == [str(w["member_token"])]
    row = kb.execute("SELECT revoked_at IS NOT NULL, closed FROM access_token WHERE id = %s",
                     (w["member_token"],)).fetchone()
    assert row == (True, True)
    assert team.join(kb, made["code"], device="new laptop")["member"]["uid"] == str(w["member"])
    with pytest.raises(team.TeamError) as e:                  # чужой токен в close — отказ, ничего не создано
        team.invite(kb, member=w["member"], actor=w["admin"], close=[w["admin_token"]])
    assert code_of(e) == "bad_request"
    with pytest.raises(team.TeamError) as e:                  # участник своих прежних не закрывает этим путём
        team.invite(kb, member=w["member"], actor=w["member"], close=[str(w["member_token"])])
    assert code_of(e) == "forbidden"


def test_the_token_for_ai_is_a_device_of_its_own_and_counts_to_ten(kb):
    w = world(kb)
    made = team.agent_token(kb, w["member"], "Claude", token=w["member_token"])
    assert made["device"] == "Agent · Claude" and made["token"].startswith(team.TOKEN_PREFIX)
    principal = team.authenticate(kb, made["token"])
    assert principal.agent_token is True and principal.person == w["member"]
    listed = {t["id"]: t for t in team.tokens(kb, person=w["member"])["tokens"]}
    assert listed[made["token_id"]]["agent"] is True and listed[made["token_id"]]["via"] == str(w["member_token"])
    for _ in range(limits.AGENT_TOKENS - 1):
        team.agent_token(kb, w["member"], "Codex", token=w["member_token"])
    with pytest.raises(team.TeamError) as e:
        team.agent_token(kb, w["member"], "Codex", token=w["member_token"])
    assert code_of(e) == "too_many"
    logged = kb.execute("SELECT count(*) FROM access_log WHERE action = 'token_agent'").fetchone()[0]
    assert logged == limits.AGENT_TOKENS


def test_by_default_only_administrators_invite_people(kb):
    w = world(kb)
    assert team.pass_on(kb) is False and team.team_settings(kb) == {"pass_on": False}
    with pytest.raises(team.TeamError) as e:
        team.invite(kb, role="reader", actor=w["member"])
    assert code_of(e) == "forbidden"
    assert team.invite(kb, member=w["member"], actor=w["member"])          # своё устройство — как сегодня


def test_with_everyone_a_member_invites_a_role_not_above_their_own(kb):
    w = world(kb)
    team.set_pass_on(kb, True, actor=w["admin"])
    made = team.invite(kb, role="member", actor=w["member"], token=w["member_token"])
    vera = team.join(kb, made["code"], name="Vera")
    assert team.member(kb, vera["member"]["uid"])["invited_by"] == str(w["member"])
    assert team.member(kb, vera["member"]["uid"])["invited_by_name"] == "Boris"
    with pytest.raises(team.TeamError) as e:
        team.invite(kb, role="admin", actor=w["member"])
    assert code_of(e) == "forbidden"
    with pytest.raises(team.TeamError) as e:                  # author («Вернуть», «Это автор») — администратор
        team.invite(kb, role="reader", author=str(uuid.UUID(int=9)), actor=w["member"])
    assert code_of(e) == "forbidden"
    seen = team.members(kb, viewer=w["member"])["members"]
    assert {m["uid"] for m in seen} == {str(w["member"]), vera["member"]["uid"]}
    assert [i["created_by"] for i in team.invitations(kb, creator=w["member"])["invitations"]] == [str(w["member"])]


def test_the_twenty_first_unused_invitation_is_refused(kb):
    w = world(kb)
    team.set_pass_on(kb, True, actor=w["admin"])
    for _ in range(limits.OPEN_INVITATIONS):
        team.invite(kb, role="reader", actor=w["member"])
    with pytest.raises(team.TeamError) as e:
        team.invite(kb, role="reader", actor=w["member"])
    assert code_of(e) == "too_many"
    assert team.invite(kb, role="reader", actor=w["admin"])                # администратор — без предела


def test_the_sixth_person_a_day_by_one_member_waits_and_the_code_is_kept(kb):
    w = world(kb)
    team.set_pass_on(kb, True, actor=w["admin"])
    codes = [team.invite(kb, role="reader", actor=w["member"])["code"] for _ in range(limits.JOINS_A_DAY + 1)]
    for i, c in enumerate(codes[:-1]):
        team.join(kb, c, name=f"Guest {i}")
    with pytest.raises(team.TeamError) as e:
        team.join(kb, codes[-1], name="Sixth")
    assert code_of(e) == "too_many" and e.value.extra["retry_after"] > 3600
    kb.execute("UPDATE invitation SET used_at = used_at - interval '25 hours' WHERE used_at IS NOT NULL "
               "AND created_by = %s", (w["member"],))
    assert team.join(kb, codes[-1], name="Sixth")["member"]["role"] == "reader"     # код цел


def test_switching_everyone_off_and_demotion_expire_the_invitations(kb):
    w = world(kb)
    team.set_pass_on(kb, True, actor=w["admin"])
    first = team.invite(kb, role="reader", actor=w["member"])
    team.set_pass_on(kb, False, actor=w["admin"])
    with pytest.raises(team.TeamError) as e:
        team.join(kb, first["code"], name="Late")
    assert code_of(e) == "invitation_invalid"
    # приглашение, выданное при «все», не действует, когда настройку выключили, даже если строка не истекла
    team.set_pass_on(kb, True, actor=w["admin"])
    second = team.invite(kb, role="member", actor=w["member"])
    team.set_role(kb, w["member"], "reader", actor=w["admin"])
    with pytest.raises(team.TeamError) as e:
        team.join(kb, second["code"], name="Late")
    assert code_of(e) == "invitation_invalid"
    log = [e["action"] for e in team.access_log(kb)["entries"]]
    assert log.count("pass_on_change") == 3


def test_chain_removal_takes_yesterday_and_not_a_month_ago(kb):
    w = world(kb)
    team.set_pass_on(kb, True, actor=w["admin"])
    yesterday = team.join(kb, team.invite(kb, role="member", actor=w["member"])["code"], name="Vera")
    old = team.join(kb, team.invite(kb, role="member", actor=w["member"])["code"], name="Gleb")
    kb.execute("UPDATE member SET joined_at = now() - interval '1 day' WHERE person = %s",
               (yesterday["member"]["uid"],))
    kb.execute("UPDATE member SET joined_at = now() - interval '30 days' WHERE person = %s",
               (old["member"]["uid"],))
    # через вошедшего месяц назад цепочка идёт дальше: его вчерашний приглашённый — тоже
    grand = team.join(kb, team.invite(kb, role="reader", actor=uuid.UUID(old["member"]["uid"]))["code"], name="Dina")
    admin2 = team.join(kb, team.invite(kb, role="member", actor=w["member"])["code"], name="Egor")
    team.set_role(kb, admin2["member"]["uid"], "admin", actor=w["admin"])     # администратор в счёт не входит
    chain = {m["name"] for m in team.chain(kb, w["member"])}
    assert chain == {"Vera", "Dina"}
    out = team.remove(kb, w["member"], actor=w["admin"], with_chain=True)
    assert set(out["chain"]) == {yesterday["member"]["uid"], grand["member"]["uid"]}
    states = {m["name"]: m["removed_at"] is not None for m in team.members(kb)["members"]}
    assert states == {"Anna": False, "Boris": True, "Vera": True, "Gleb": False, "Dina": True, "Egor": False}
    rows = kb.execute("SELECT detail->>'chain_of' FROM access_log WHERE action = 'member_remove' "
                      "AND detail ? 'chain_of'").fetchall()
    assert {r[0] for r in rows} == {str(w["member"])} and len(rows) == 2


def test_a_chain_removal_is_one_transaction(kb, monkeypatch):
    """Отказ на ком-то из цепочки (владелец) — не исключён никто."""
    w = world(kb)
    team.set_pass_on(kb, True, actor=w["admin"])
    vera = team.join(kb, team.invite(kb, role="member", actor=w["member"])["code"], name="Vera")
    monkeypatch.setattr(team, "owner", lambda conn: uuid.UUID(vera["member"]["uid"]))
    with pytest.raises(team.TeamError) as e:
        team.remove(kb, w["member"], actor=w["admin"], with_chain=True)
    assert code_of(e) == "owner"
    assert all(m["removed_at"] is None for m in team.members(kb)["members"])


def test_the_state_names_the_last_person_a_member_brought(kb):
    w = world(kb)
    assert sync_docs._team_state(kb, "admin") == {"pass_on": False, "team": {"joined": None, "name": None, "asks": 0}}
    team.set_pass_on(kb, True, actor=w["admin"])
    team.join(kb, team.invite(kb, role="reader", actor=w["member"])["code"], name="Vera")
    team.join(kb, team.invite(kb, role="reader", actor=w["admin"])["code"], name="Gleb")    # от администратора
    seen = sync_docs._team_state(kb, "admin")
    assert seen["pass_on"] is True and seen["team"]["name"] == "Vera" and isinstance(seen["team"]["joined"], int)
    assert sync_docs._team_state(kb, "member") == {"pass_on": True}
    assert {"agent_token", "pass_on"} <= set(sync_docs.FEATURES)
