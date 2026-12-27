"""Командный кристалл на уровне базы (amemo/team.py): режим команды, приглашения, вход по токену, роли, последний
администратор (в том числе при двух одновременных соединениях), журнал доступа."""
import re
import threading
import uuid
from pathlib import Path

import psycopg
import pytest

from amemo import db, ids, identity, settings, team

pytest_plugins = ["test_service_write"]       # фикстура kb


def initialised(kb) -> dict:
    """Режим команды и первый администратор Анна: {code, admin, admin_token}."""
    made = team.init(kb)
    joined = team.join(kb, made["invitation"]["code"], name="Anna", device="laptop")
    return {"code": made["invitation"]["code"], "admin": uuid.UUID(joined["member"]["uid"]),
            "admin_token": joined["token"]}


def joined(kb, role: str, name: str, **kw) -> dict:
    made = team.invite(kb, role=role)
    return team.join(kb, made["code"], name=name, **kw)


def test_secrets_are_256_bits_and_only_hashes_are_stored(kb):
    world = initialised(kb)
    assert len(world["code"]) == 64 and not world["code"].startswith("-") and world["admin_token"].startswith("amt_") and len(world["admin_token"]) == 47
    stored = kb.execute("SELECT hash FROM access_token UNION ALL SELECT hash FROM invitation").fetchall()
    assert stored and all(h.startswith("sha256:") for (h,) in stored)
    for table in ("access_token", "invitation", "access_log", "meta", "member", "person"):
        text = kb.execute(f"SELECT coalesce(string_agg(t::text, ' '), '') FROM {table} t").fetchone()[0]
        assert world["admin_token"] not in text and world["code"] not in text, table
    assert kb.execute("SELECT 1 FROM access_token WHERE hash = %s",
                      (settings.token_hash(world["admin_token"]),)).fetchone() is not None


def test_init_turns_team_mode_on_once_and_never_off(kb):
    assert not team.initialised(kb)
    first = team.init(kb)
    assert first["created"] and first["invitation"]["role"] == "admin" and team.initialised(kb)
    again = team.init(kb)                                      # ждёт неиспользованное приглашение — нового нет
    assert again["created"] is False and again["admin_invitations"] == 1 and "invitation" not in again
    team.join(kb, first["invitation"]["code"], name="Anna")
    assert team.init(kb)["created"] is False                   # есть администратор
    assert kb.execute("SELECT count(*) FROM invitation WHERE role = 'admin'").fetchone()[0] == 1
    assert [e["action"] for e in team.access_log(kb)["entries"]][-1] == "team_init"


def test_init_after_an_expired_admin_invitation_makes_a_new_one(kb):
    team.init(kb)
    kb.execute("UPDATE invitation SET created_at = now() - interval '9 days', expires_at = now() - interval '1 day'")
    assert team.init(kb)["created"] is True


def test_join_creates_a_person_member_and_token(kb):
    world = initialised(kb)
    ann = identity.find(kb, "person:anna")
    assert ann == {"uid": str(world["admin"]), "name": "Anna"}
    principal = team.authenticate(kb, world["admin_token"])
    assert (principal.person, principal.agent, principal.role) == (world["admin"], "person:anna", "admin")
    member = team.member(kb, world["admin"])
    assert member["role"] == "admin" and member["tokens"] == 1


def test_join_takes_the_presented_uid_of_a_new_person(kb):
    initialised(kb)
    mine = ids.uuid7()
    made = joined(kb, "member", "Boris", uid=str(mine))
    assert made["member"]["uid"] == str(mine) and made["member"]["role"] == "member"


def test_presented_uid_already_known_here_is_refused_and_the_code_is_kept(kb):
    world = initialised(kb)
    invitation = team.invite(kb, role="member")
    with pytest.raises(team.TeamError) as e:                   # чужой uid (администратора) — не присвоить
        team.join(kb, invitation["code"], name="Mallory", uid=str(world["admin"]))
    assert e.value.code == "identity_taken" and e.value.extra == {"reason": "member"}
    local = ids.uuid7()                                         # человек этой службы (с агентом) — тоже не присвоить
    kb.execute("INSERT INTO agent (id) VALUES ('person:local')")
    kb.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:local')", (local,))
    with pytest.raises(team.TeamError, match="already known") as e:
        team.join(kb, invitation["code"], name="Mallory", uid=str(local))
    assert e.value.extra == {"reason": "known", "asked": True}         # net-14: the refusal waits as a request
    assert team.join(kb, invitation["code"], name="Boris")["member"]["role"] == "member"   # код не потрачен


def authored(kb, store, docs, uid: uuid.UUID, *labels: str) -> list[str]:
    """Записи, перенесённые от человека uid: он известен серверу только как автор (строка person без агента)."""
    from test_service_write import PERSON, written

    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Ольга из переноса') ON CONFLICT DO NOTHING", (uid,))
    made = []
    for label in labels:                                        # заметка: вид, который командный кристалл принимает
        note = {"ref": "@n", "kind": "note", "label": {"ru": label}, "summary_plain": {"ru": "Перенесённая заметка."},
                "body": {"ru": f"{label}: текст заметки."}, "basis": "author"}
        rid = written(kb, store, docs, note, agent=PERSON).records[0]["record_id"]
        kb.execute("UPDATE changeset SET person = %s WHERE id IN (SELECT changeset_id FROM atom_revision "
                   "WHERE atom_id = %s)", (uid, rid))
        made.append(str(rid))
    return made


def test_a_uid_that_is_or_was_a_member_is_refused(kb, store, docs):
    """Участник — reason member; исключённый участник с обычным приглашением — reason known. Записи не помогают."""
    world = initialised(kb)
    boris = uuid.UUID(joined(kb, "member", "Boris")["member"]["uid"])
    team.remove(kb, boris, actor=world["admin"])
    for uid, label, reason in ((world["admin"], "Анкер держит кронштейн фасада", "member"),
                               (boris, "Стеклопакет ставят на подкладки", "known")):
        authored(kb, store, docs, uid, label)                   # и записи у них есть — всё равно отказ
        with pytest.raises(team.TeamError) as e:
            joined(kb, "member", "Mallory", uid=str(uid))
        assert e.value.code == "identity_taken" and e.value.extra == (
            {"reason": reason} if reason == "member" else {"reason": reason, "asked": True})
    assert kb.execute("SELECT count(*) FROM member").fetchone()[0] == 2


def test_an_invited_person_cannot_claim_the_uid_of_a_member(kb, store, docs):
    """Враждебный случай: приглашённый присылает uid действующего участника, у которого есть записи, — отказ;
    участник и его токен не тронуты, код не потрачен."""
    world = initialised(kb)
    authored(kb, store, docs, world["admin"], "Анкер держит кронштейн фасада")
    code = team.invite(kb, role="reader")["code"]
    with pytest.raises(team.TeamError) as e:
        team.join(kb, code, name="Mallory", uid=str(world["admin"]))
    assert e.value.code == "identity_taken"
    assert team.authenticate(kb, world["admin_token"]).name == "Anna"
    assert team.member(kb, world["admin"])["tokens"] == 1
    assert team.join(kb, code, name="Mallory")["member"]["uid"] != str(world["admin"])


def test_without_a_valid_code_a_uid_is_not_told(kb, store, docs):
    """Без верного кода ответ один и тот же — есть такой uid на сервере или нет."""
    initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Кронштейн")
    answers = set()
    for uid in (olga, ids.uuid7()):
        with pytest.raises(team.TeamError) as e:
            team.join(kb, "0" * 64, name="Stranger", uid=str(uid))
        answers.add((e.value.code, str(e.value)))
    assert answers == {("invitation_invalid", team.INVALID)}
    assert kb.execute("SELECT agent FROM person WHERE uid = %s", (olga,)).fetchone() == (None,)


def test_two_joins_under_one_author_uid_at_the_same_moment(kb, dsn, store, docs):
    """Два приглашения для одного автора принимаются одновременно: участником становится ровно один."""
    initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Кронштейн")
    codes = [team.invite(kb, role="member", author=str(olga))["code"] for _ in range(2)]
    other = db.connect(dsn)
    holder = db.connect(dsn)
    results = []
    try:
        with holder.transaction():
            team._lock(holder)

            def take(conn, code, name):
                try:
                    results.append(team.join(conn, code, name=name, uid=str(olga))["member"]["uid"])
                except team.TeamError as e:
                    results.append(e.code)
            threads = [threading.Thread(target=take, args=(kb, codes[0], "Ольга")),
                       threading.Thread(target=take, args=(other, codes[1], "Не Ольга"))]
            for t in threads:
                t.start()
            for t in threads:
                t.join(0.5)
            assert results == []
        for t in threads:
            t.join(10)
    finally:
        holder.close()
        other.close()
    assert sorted(results) == sorted([str(olga), "identity_taken"])
    assert kb.execute("SELECT count(*) FROM member WHERE person = %s", (olga,)).fetchone()[0] == 1
    assert kb.execute("SELECT count(*) FROM invitation WHERE used_by = %s", (olga,)).fetchone()[0] == 1


def test_the_name_the_records_came_with_stays_in_the_log_and_the_member_list(kb, store, docs):
    """Приглашение для автора: имя, с которым пришли записи, остаётся в журнале и в списке («вошёл как автор N
    записей, раньше: Ольга из переноса»), и командная строка его показывает."""
    from amemo.cli.commands.team import _log_note, _member_line

    initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Анкер держит кронштейн фасада")
    team.join(kb, team.invite(kb, role="member", author=str(olga))["code"], name="Mallory", uid=str(olga),
              device="laptop")
    entry = next(e for e in team.access_log(kb)["entries"] if e["action"] == "join" and e["person"] == str(olga))
    assert entry["detail"]["as_author"] == 1 and entry["detail"]["as_author_name"] == "Ольга из переноса"
    row = team.member(kb, olga)
    assert row["name"] == "Mallory" and row["as_author_name"] == "Ольга из переноса"
    assert "before: Ольга из переноса" in _member_line(row) and "before: Ольга из переноса" in _log_note(entry)


def test_a_removed_member_is_readmitted_with_a_device_invitation(kb):
    """Путь назад для исключённого участника: приглашение устройства от администратора снимает исключение, роль —
    названная (иначе прежняя), имя обновляется, в журнале — новая строка; обычное приглашение по-прежнему отказ."""
    from amemo.cli.commands.team import _log_note

    world = initialised(kb)
    boris = joined(kb, "member", "Boris", device="laptop")
    uid = boris["member"]["uid"]
    team.remove(kb, uid, actor=world["admin"])
    with pytest.raises(team.TeamError) as e:                    # обычным приглашением — нет
        joined(kb, "member", "Boris", uid=uid)
    assert e.value.code == "identity_taken" and "readmits a removed member" in str(e.value)
    carol = uuid.UUID(joined(kb, "member", "Carol")["member"]["uid"])
    with pytest.raises(team.TeamError) as e:                    # не администратор — нет
        team.invite(kb, member=uid, actor=carol)
    assert e.value.code == "forbidden"
    made = team.invite(kb, member=uid, role="reader", actor=world["admin"])
    assert made["readmit"] == "reader"
    assert team.preview(kb, made["code"])["role"] == "reader"
    back = team.join(kb, made["code"], name="Борис", uid=uid, device="phone")
    assert back["member"] == {"uid": uid, "name": "Борис", "agent": boris["member"]["agent"], "role": "reader"}
    row = team.member(kb, uid)
    assert row["removed_at"] is None and row["role"] == "reader" and row["name"] == "Борис" and row["tokens"] == 1
    assert team.authenticate(kb, back["token"]).person == uuid.UUID(uid)
    assert team.authenticate(kb, boris["token"]) is None          # старые токены остаются отозванными
    entry = next(e for e in team.access_log(kb)["entries"] if e["action"] == "join_device")
    assert entry["detail"]["readmitted"] == {"role": "reader", "name_before": "Boris"}
    assert "readmitted as reader" in _log_note(entry)
    team.remove(kb, uid, actor=world["admin"])                  # без роли — прежняя
    again = team.join(kb, team.invite(kb, member=uid)["code"], uid=uid)
    assert again["member"]["role"] == "reader" and again["member"]["name"] == "Борис"
    with pytest.raises(team.TeamError) as e:                    # для действующего участника роль не меняют так
        team.invite(kb, member=uid, role="admin")
    assert e.value.code == "bad_request"


def test_the_guide_quotes_the_screen_text_of_a_taken_author_id():
    """Руководство цитирует строку журнала так, как её показывает приложение (web/src/features/team/i18n)."""
    import json
    root = Path(__file__).parents[1]
    guide = (root / "docs" / "team-server.md").read_text(encoding="utf-8")
    guide = re.sub(r"\s+", " ", guide)
    for lang, name in (("ru", "Ольга"), ("en", "Olga")):
        texts = json.loads((root / "web/src/features/team/i18n" / f"{lang}.json").read_text(encoding="utf-8"))
        section = texts["team"]["section"]
        shown = (section["joined_as_author_many" if lang == "ru" else "joined_as_author_other"]
                 .replace("{{count}}", "12") + ", " + section["before"].replace("{{name}}", name))
        assert f"«{shown}»" in guide, shown


@pytest.mark.serial(reason="measures time")
def test_the_author_count_reads_each_import_report_once(kb):
    """Число записей автора при входе: отчёт импорта разворачивается один раз, а не на каждую запись; тысячи
    перенесённых записей считаются быстро и точно (раньше — квадрат от размера импорта)."""
    import time

    from psycopg.types.json import Jsonb

    initialised(kb)
    olga, other = ids.uuid7(), ids.uuid7()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Ольга'), (%s, 'Пётр')", (olga, other))
    kb.execute("INSERT INTO agent (id) VALUES ('person:importer') ON CONFLICT DO NOTHING")
    persons = {f"atm:{ids.uuid7()}": str(olga if i % 5 else other) for i in range(6000)}
    kb.execute("INSERT INTO changeset (id, agent, state, check_report, created_at) VALUES (%s, 'person:importer', "
               "'approved', %s, now())", (ids.uuid7(), Jsonb({"format": "amem.import/1", "author_persons": persons})))
    started = time.monotonic()
    listed = team.authors(kb)["authors"]
    assert [(a["uid"], a["records"]) for a in listed] == [(str(olga), 4800), (str(other), 1200)]
    team.join(kb, team.invite(kb, role="member", author=str(olga))["code"], name="Ольга", uid=str(olga),
              device="laptop")
    assert time.monotonic() - started < 5
    assert team.member(kb, olga)["as_author"] == 4800
    assert [a["uid"] for a in team.authors(kb)["authors"]] == [str(other)]   # участник из «Кто» уходит


def test_the_same_code_again_after_a_lost_answer_gives_a_new_token(kb):
    """Клиент не дождался ответа (тайм-аут), а вход уже записан: тот же код с тем же uid и устройством в пределах
    15 минут даёт новый токен, а прежний, ни разу не использованный, отзывается. Чужой uid и другое устройство —
    обычный отказ invitation_invalid; повтор без предпросмотра (fix-1)."""
    initialised(kb)
    code = team.invite(kb, role="member")["code"]
    olga = str(ids.uuid7())
    first = team.join(kb, code, name="Ольга", uid=olga, device="laptop")
    for uid, device in ((str(ids.uuid7()), "laptop"), (olga, "phone"), (None, "phone")):
        with pytest.raises(team.TeamError) as e:
            team.join(kb, code, name="Ольга", uid=uid, device=device)
        assert e.value.code == "invitation_invalid"
    second = team.join(kb, code, name="Ольга", uid=olga, device="laptop")
    assert second["member"]["uid"] == olga and second["token"] != first["token"]
    assert team.authenticate(kb, first["token"]) is None and team.authenticate(kb, second["token"]) is not None
    assert team.member(kb, olga)["tokens"] == 1
    entry = team.access_log(kb)["entries"][0]
    assert entry["action"] == "join" and entry["detail"]["repeated"] is True
    kb.execute("UPDATE access_token SET last_used_at = now() WHERE revoked_at IS NULL AND person = %s", (olga,))
    with pytest.raises(team.TeamError) as e:                    # ответ дошёл и токен работает — повтор не нужен
        team.join(kb, code, name="Ольга", uid=olga, device="laptop")
    assert e.value.code == "invitation_invalid"
    kb.execute("UPDATE invitation SET used_at = now() - interval '1 hour' WHERE used_by = %s", (olga,))
    kb.execute("UPDATE access_token SET last_used_at = NULL WHERE person = %s", (olga,))
    with pytest.raises(team.TeamError) as e:                    # и только в пределах 15 минут
        team.join(kb, code, name="Ольга", uid=olga, device="laptop")
    assert e.value.code == "invitation_invalid"


def test_a_bad_device_name_in_the_preview_is_refused_the_same_for_every_code(kb):
    """join-3: неверное имя устройства — 400 и для неизвестного, и для только что использованного кода: предпросмотр
    не отличает недавно принятый код от неверного."""
    initialised(kb)
    used = team.invite(kb, role="member")
    team.join(kb, used["code"], name="Вера", uid=str(ids.uuid7()), device="laptop")
    for code in (used["code"], "0" * 64, team.invite(kb, role="reader")["code"]):
        with pytest.raises(team.TeamError) as e:
            team.preview(kb, code, device="x" * 201)
        assert e.value.code == "bad_request", code


def test_wrong_codes_are_indistinguishable(kb):
    world = initialised(kb)
    expired = team.invite(kb, role="member", hours=1)
    kb.execute("UPDATE invitation SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' "
               "WHERE id = %s", (expired["id"],))
    answers = set()
    for code in (world["code"], expired["code"], "x" * 43, "", None, 42, world["code"][:-1] + "A"):
        with pytest.raises(team.TeamError) as e:
            team.join(kb, code, name="Eve", uid=str(world["admin"]))       # и с чужим uid — тот же ответ
        answers.add((e.value.code, e.value.status, str(e.value)))
    assert answers == {("invitation_invalid", 403, team.INVALID)}
    refused = [e for e in team.access_log(kb)["entries"] if e["action"] == "join_refused"]
    assert len(refused) == 7 and all(e["detail"] is None for e in refused)


def test_invitation_is_single_use(kb):
    initialised(kb)
    invitation = team.invite(kb, role="reader")
    team.join(kb, invitation["code"], name="Boris", device="laptop")
    # another device (the same one repeats a lost answer within REJOIN_WINDOW: test_a_browser_repeats_…)
    with pytest.raises(team.TeamError, match=team.INVALID):
        team.join(kb, invitation["code"], name="Boris again", device="phone")


def test_device_invitation_keeps_the_member_and_their_role(kb):
    world = initialised(kb)
    boris = joined(kb, "member", "Boris")
    uid = boris["member"]["uid"]
    device = team.invite(kb, member=uid, actor=uuid.UUID(uid))
    assert device["role"] is None
    expires = kb.execute("SELECT expires_at - created_at FROM invitation WHERE id = %s", (device["id"],)).fetchone()[0]
    assert expires.total_seconds() == team.DEVICE_HOURS * 3600
    second = team.join(kb, device["code"], name="ignored", uid=uid, device="phone")
    assert second["member"] == {**boris["member"]} and second["token"] != boris["token"]
    assert team.member(kb, uid)["tokens"] == 2
    other = team.invite(kb, member=uid, actor=world["admin"])         # восстановление администратором
    with pytest.raises(team.TeamError) as e:
        team.join(kb, other["code"], uid=str(world["admin"]))
    assert e.value.code == "identity_mismatch"
    actions = [(x["action"], x["actor"], x["person"]) for x in team.access_log(kb)["entries"]]
    assert ("device_invite", uid, uid) in actions
    assert ("device_invite_for_member", str(world["admin"]), uid) in actions
    pending = team.tokens(kb, person=uid)["device_invitations"]
    assert [p["id"] for p in pending] == [other["id"]] and pending[0]["created_by"] == str(world["admin"])


def test_revoked_token_and_removed_member_stop_at_once(kb):
    world = initialised(kb)
    boris = joined(kb, "member", "Boris")
    assert team.authenticate(kb, boris["token"]) is not None
    team.revoke_token(kb, boris["token_id"], actor=world["admin"])
    assert team.authenticate(kb, boris["token"]) is None
    carol = joined(kb, "member", "Carol")
    second = team.join(kb, team.invite(kb, member=carol["member"]["uid"])["code"])
    gone = team.remove(kb, carol["member"]["uid"], actor=world["admin"])
    assert gone["removed_at"] and gone["tokens"] == 0
    assert team.authenticate(kb, carol["token"]) is None and team.authenticate(kb, second["token"]) is None
    assert identity.find(kb, carol["member"]["agent"])["name"] == "Carol"        # записи и имя остаются


def test_last_admin_is_neither_removed_nor_demoted(kb):
    world = initialised(kb)
    for action in (lambda: team.remove(kb, world["admin"], actor=world["admin"]),
                   lambda: team.set_role(kb, world["admin"], "member", actor=world["admin"])):
        with pytest.raises(team.TeamError) as e:
            action()
        assert e.value.code == "last_admin"
    boris = joined(kb, "admin", "Boris")
    team.set_role(kb, world["admin"], "reader", actor=uuid.UUID(boris["member"]["uid"]))
    with pytest.raises(team.TeamError, match="last administrator"):
        team.remove(kb, boris["member"]["uid"], actor=None)


def test_two_connections_cannot_demote_the_last_two_admins_at_once(kb, dsn):
    """Два администратора, два соединения: каждое понижает другого. Блокировка изменений состава ставит их в
    очередь — второе видит, что администратор остался один, и получает last_admin."""
    world = initialised(kb)
    boris = uuid.UUID(joined(kb, "admin", "Boris")["member"]["uid"])
    other = db.connect(dsn)
    try:
        holder = db.connect(dsn)
        with holder.transaction():
            team._lock(holder)                               # первое соединение держит блокировку состава
            results = {}

            def demote(conn, who, key):
                try:
                    results[key] = team.set_role(conn, who, "member", actor=None)["role"]
                except team.TeamError as e:
                    results[key] = e.code
            first = threading.Thread(target=demote, args=(kb, world["admin"], "anna"))
            second = threading.Thread(target=demote, args=(other, boris, "boris"))
            first.start()
            second.start()
            first.join(0.5)
            second.join(0.5)
            assert results == {}                             # оба ждут блокировку
        first.join(10)
        second.join(10)
        holder.close()
    finally:
        other.close()
    assert sorted(results.values()) == ["last_admin", "member"]
    assert kb.execute("SELECT count(*) FROM member WHERE role = 'admin' AND removed_at IS NULL").fetchone()[0] == 1


def test_new_member_never_gets_the_agent_of_the_service_person(kb):
    initialised(kb)
    made = team.join(kb, team.invite(kb, role="member")["code"], name="Ann", reserved=frozenset({"person:ann"}))
    assert made["member"]["agent"] == "person:ann-2"
    russian = joined(kb, "reader", "Борис")
    assert russian["member"]["agent"] == "person:member"


def test_team_tables_are_guarded(kb):
    initialised(kb)
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице access_log запрещено"):
        kb.execute("UPDATE access_log SET action = 'join'")
    with pytest.raises(psycopg.errors.CheckViolation):
        kb.execute("INSERT INTO invitation (id, hash, role, member, expires_at) VALUES (%s, %s, 'member', %s, "
                   "now() + interval '1 day')", (ids.uuid7(), "sha256:" + "0" * 64, ids.uuid7()))
    with pytest.raises(psycopg.errors.CheckViolation):
        kb.execute("INSERT INTO access_token (id, hash, person, device) SELECT %s, 'plain', person, 'x' FROM member",
                   (ids.uuid7(),))


def test_owner_clash_is_found(kb):
    initialised(kb)
    assert team.owner_clash(kb, "person:anna") and not team.owner_clash(kb, "person:ann")


@pytest.mark.parametrize("how", ["remove", "demote"])
def test_invitations_of_a_removed_or_demoted_admin_stop_working(kb, how):
    """Исключение или понижение администратора делает его неиспользованные приглашения истёкшими (обычные и
    приглашения устройств других людей); пониженный сохраняет приглашение своего устройства."""
    world = initialised(kb)
    boris = joined(kb, "admin", "Boris")
    bid = uuid.UUID(boris["member"]["uid"])
    spare = team.invite(kb, role="admin", days=30, actor=bid)
    other = team.invite(kb, member=world["admin"], actor=bid)
    own = team.invite(kb, member=bid, actor=bid)
    if how == "remove":
        gone = team.remove(kb, bid, actor=world["admin"])
        assert gone["removed_at"]
    else:
        team.set_role(kb, bid, "reader", actor=world["admin"])
    for code in (spare["code"], other["code"]):
        with pytest.raises(team.TeamError) as e:
            team.join(kb, code, name="Boris again")
        assert e.value.code == "invitation_invalid"
    if how == "demote":
        assert team.join(kb, own["code"], uid=str(bid))["member"]["role"] == "reader"
    entry = next(e for e in team.access_log(kb)["entries"] if e["action"] in ("member_remove", "role_change"))
    assert entry["detail"]["invitations_expired"] == 2       # своё устройство исключённого удалено, а не истекло


def test_join_rechecks_the_issuer_even_when_the_invitation_was_not_expired(kb):
    """Защита при использовании: если строка приглашения пережила исключение создателя (например, восстановление
    копии), join всё равно отказывает — создатель больше не вправе его выдать."""
    world = initialised(kb)
    boris = uuid.UUID(joined(kb, "admin", "Boris")["member"]["uid"])
    spare = team.invite(kb, role="member", actor=boris)
    kb.execute("UPDATE member SET role = 'reader' WHERE person = %s", (boris,))    # мимо set_role
    with pytest.raises(team.TeamError, match=team.INVALID):
        team.join(kb, spare["code"], name="Eve")
    kb.execute("UPDATE member SET role = 'admin' WHERE person = %s", (boris,))
    assert team.join(kb, spare["code"], name="Eve")["member"]["role"] == "member"
    assert world["admin"] != boris


def test_two_connections_cannot_use_one_code_twice(kb, dsn):
    """Два соединения одновременно принимают одно приглашение: вход получает ровно одно."""
    initialised(kb)
    code = team.invite(kb, role="reader")["code"]
    other = db.connect(dsn)
    holder = db.connect(dsn)
    results = []
    try:
        with holder.transaction():
            team._lock(holder)

            def take(conn, name):
                try:
                    results.append(team.join(conn, code, name=name, device=name)["member"]["name"])
                except team.TeamError as e:
                    results.append(e.code)
            threads = [threading.Thread(target=take, args=(kb, "Vera")),
                       threading.Thread(target=take, args=(other, "Gleb"))]
            for t in threads:
                t.start()
            for t in threads:
                t.join(0.5)
            assert results == []
        for t in threads:
            t.join(10)
    finally:
        holder.close()
        other.close()
    assert sorted(r == "invitation_invalid" for r in results) == [False, True]


def test_an_author_only_uid_joins_with_an_invitation_for_that_uid(kb, store, docs):
    """Сервер знает uid только как автора перенесённых записей: обычное приглашение без author его не впускает
    (join-1), приглашение «Кто: Ольга» — впускает под этим uid; записи сохраняют автора, журнал и список участников
    говорят «вошёл как автор N записей»."""
    world = initialised(kb)
    olga = ids.uuid7()
    records = authored(kb, store, docs, olga, "Анкер держит кронштейн фасада", "Стеклопакет ставят на подкладки")
    plain = team.invite(kb, role="member", actor=world["admin"])["code"]
    with pytest.raises(team.TeamError) as e:                    # держатель обычного кода — не автор
        team.join(kb, plain, name="Mallory", uid=str(olga), device="laptop")
    assert e.value.code == "identity_taken" and e.value.extra == {"reason": "known", "asked": True}
    said = str(e.value).replace(str(olga), "")
    assert "2" not in said and "Ольга" not in said                     # ни числа записей, ни прежнего имени
    made = team.invite(kb, role="member", author=str(olga), actor=world["admin"])
    assert made["author"] == str(olga)
    for stranger in (None, str(ids.uuid7())):                   # браузер без uid и чужой uid — не она, код цел
        with pytest.raises(team.TeamError) as e:
            team.join(kb, made["code"], name="Mallory", uid=stranger, device="Браузер · m4ll0r")
        assert e.value.code == "identity_mismatch"
    came = team.join(kb, made["code"], name="Ольга", uid=str(olga), device="laptop")
    assert came["member"]["uid"] == str(olga) and came["member"]["role"] == "member" and "as_author" not in came
    assert team.authenticate(kb, came["token"]).person == olga
    assert identity.find(kb, came["member"]["agent"]) == {"uid": str(olga), "name": "Ольга"}
    authors = kb.execute("SELECT DISTINCT c.person FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                         "WHERE r.atom_id = ANY(%s::uuid[])", (records,)).fetchall()
    assert authors == [(olga,)]                                 # записи по-прежнему её
    assert team.member(kb, olga)["as_author"] == 2
    entry = next(e for e in team.access_log(kb)["entries"] if e["action"] == "join" and e["person"] == str(olga))
    assert entry["detail"]["as_author"] == 2
    others = [m for m in team.members(kb)["members"] if m["uid"] != str(olga)]
    assert others and all(m["as_author"] is None for m in others)
    with pytest.raises(team.TeamError) as e:                    # теперь она участник: второй раз — только устройством
        team.join(kb, plain, name="Ольга-2", uid=str(olga))
    assert e.value.code == "identity_taken" and e.value.extra == {"reason": "member"}
    assert team.join(kb, plain, name="Boris")["member"]["role"] == "member"     # обычный код цел после 409


def test_an_author_id_is_not_taken_by_the_holder_of_an_ordinary_code(kb, store, docs):
    """Путь запроса 256 закрыт: Mallory с обычным кодом под id Ольги не входит (known), код цел; администратор
    делает приглашение «Кто: Ольга», Ольга входит тем же путём, что первый администратор. Отказ называет раздел
    руководства, который в нём есть (fix-6)."""
    world = initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Анкер держит кронштейн фасада")
    code = team.invite(kb, role="reader", actor=world["admin"])["code"]
    with pytest.raises(team.TeamError) as e:
        team.join(kb, code, name="Mallory", uid=str(olga), device="laptop")
    assert e.value.code == "identity_taken"
    taken = str(e.value)
    assert team.uid_state(kb, olga) == "author"
    back = team.invite(kb, role="member", author=str(olga), actor=world["admin"])
    came = team.join(kb, back["code"], name="Ольга", uid=str(olga), device="olga")
    assert came["member"]["name"] == "Ольга" and came["member"]["role"] == "member"
    assert team.uid_state(kb, olga) == "member"
    assert team.join(kb, code, name="Mallory")["member"]["role"] == "reader"   # под своим uid — можно
    guide = (Path(__file__).parents[1] / "docs" / "team-server.md").read_text(encoding="utf-8")
    section = re.search(r"docs/team-server\.md, ([^)]+)\)", taken).group(1)
    assert section == "Invitations" and f"\n## {section}\n" in guide


def test_a_browser_repeats_with_the_same_code_and_device(kb):
    """Браузер uid не присылает: его выдаёт сервер, повтор узнаётся по коду и названию устройства «Браузер · …»."""
    initialised(kb)
    code = team.invite(kb, role="reader")["code"]
    first = team.join(kb, code, name="Гость", device="Браузер · k3x9qa")
    with pytest.raises(team.TeamError) as e:                    # другое устройство — отказ
        team.join(kb, code, name="Гость", device="Браузер · zzzzzz")
    assert e.value.code == "invitation_invalid"
    second = team.join(kb, code, name="Гость", device="Браузер · k3x9qa")
    assert second["member"]["uid"] == first["member"]["uid"] and second["token"] != first["token"]
    assert team.authenticate(kb, first["token"]) is None


def test_the_person_of_the_base_joins_under_their_id_with_an_invitation_for_them(kb):
    """Личная база стала сервером: её человек (с агентом, без строки member) входит под тем uid, которым писал
    записи, по приглашению с author (CLI или администратор). Другой uid и вход без uid (браузер) этим кодом — обычный
    новый участник, а сам uid без author — 409 known, код цел. Прежний --member ему — not_found (нет участника)."""
    world = initialised(kb)
    owner = ids.uuid7()
    kb.execute("INSERT INTO agent (id) VALUES ('person:owner')")
    kb.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:owner')", (owner,))
    assert team.uid_state(kb, owner) == "service"
    with pytest.raises(team.TeamError) as e:                    # приглашение устройства — только участнику
        team.invite(kb, member=str(owner), actor=world["admin"])
    assert e.value.code == "not_found"
    with pytest.raises(team.TeamError) as e:                    # обычное приглашение — отказ
        joined(kb, "member", "Хозяин", uid=str(owner))
    assert e.value.code == "identity_taken" and e.value.extra == {"reason": "known", "asked": True}
    made = team.invite(kb, role="admin", author=str(owner))
    assert made["role"] == "admin" and made["member"] is None and made["author"] == str(owner)
    came = team.join(kb, made["code"], name="Филипп", uid=str(owner), device="laptop")
    assert came["member"] == {"uid": str(owner), "name": "Филипп", "agent": "person:owner", "role": "admin"}
    assert kb.execute("SELECT count(*) FROM person WHERE agent = 'person:owner'").fetchone()[0] == 1
    entry = team.access_log(kb)["entries"][0]
    assert entry["action"] == "join" and entry["detail"]["as_author"] == 0
    # ответ не дошёл, первый токен ни разу не использован: тот же код даёт новый токен
    again = team.join(kb, made["code"], name="Филипп", uid=str(owner), device="laptop")
    assert again["member"]["uid"] == str(owner) and team.member(kb, owner)["tokens"] == 1
    assert team.authenticate(kb, came["token"]) is None
    assert team.authenticate(kb, again["token"]).person == owner
    with pytest.raises(team.TeamError) as e:                    # теперь участник: author ему не ставят
        team.invite(kb, role="admin", author=str(owner))
    assert e.value.code == "bad_request"
    assert team.invite(kb, member=str(owner))["member"] == str(owner)
    with pytest.raises(team.TeamError) as e:                    # неизвестный uid — как раньше
        team.invite(kb, role="member", author=str(ids.uuid7()))
    assert e.value.code == "not_found"


def test_only_an_administrator_says_who_an_invitation_is_for(kb):
    """author ставит администратор или командная строка; участник — нет (даже при «Приглашают: все»)."""
    world = initialised(kb)
    carol = uuid.UUID(joined(kb, "member", "Carol")["member"]["uid"])
    author = ids.uuid7()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Ольга')", (author,))
    with pytest.raises(team.TeamError) as e:
        team.invite(kb, role="member", author=str(author), actor=carol)
    assert e.value.code == "forbidden"
    assert team.invite(kb, role="member", author=str(author), actor=world["admin"])["author"] == str(author)
    with pytest.raises(team.TeamError) as e:                    # author — у обычного приглашения, не устройства
        team.invite(kb, member=str(carol), author=str(author))
    assert e.value.code == "bad_request"


def test_the_person_the_service_runs_as_joins_with_a_free_agent(kb):
    """Человек службы (Settings.agent, reserved): агент службы участнику не достаётся (owner_clash), он получает
    свободное имя агента; записи и uid — его."""
    initialised(kb)
    owner = ids.uuid7()
    kb.execute("INSERT INTO agent (id) VALUES ('person:owner')")
    kb.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:owner')", (owner,))
    made = team.invite(kb, role="admin", author=str(owner))
    came = team.join(kb, made["code"], name="Хозяин", uid=str(owner), device="laptop",
                     reserved=frozenset({"person:owner"}))
    assert came["member"]["uid"] == str(owner) and came["member"]["agent"] not in ("person:owner", None)
    assert kb.execute("SELECT agent FROM person WHERE uid = %s", (owner,)).fetchone()[0] == came["member"]["agent"]


def test_the_first_administrator_joins_under_their_id_after_an_import(kb, store, docs):
    """Условие 2: приглашение командной строки, пока действующих участников нет, — первый администратор входит под
    своим uid, даже если сначала перенёс записи; когда участник есть, такое же приглашение без author — 409."""
    made = team.init(kb)
    anna = ids.uuid7()
    authored(kb, store, docs, anna, "Анкер держит кронштейн фасада")
    came = team.join(kb, made["invitation"]["code"], name="Анна", uid=str(anna), device="laptop")
    assert came["member"]["uid"] == str(anna) and came["member"]["role"] == "admin"
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Стеклопакет ставят на подкладки")
    with pytest.raises(team.TeamError) as e:
        team.join(kb, team.invite(kb, role="member")["code"], name="Ольга", uid=str(olga))
    assert e.value.extra == {"reason": "known", "asked": True}


def test_a_removed_member_comes_back_with_an_invitation_for_them(kb):
    """«Вернуть» обычным приглашением: author = uid исключённого — та же строка member, роль приглашения; без
    author — 409 known."""
    world = initialised(kb)
    boris = joined(kb, "member", "Boris", device="laptop")
    uid = boris["member"]["uid"]
    team.remove(kb, uid, actor=world["admin"])
    assert team.uid_state(kb, uid) == "removed"
    back = team.invite(kb, role="reader", author=uid, actor=world["admin"])
    came = team.join(kb, back["code"], name="Борис", uid=uid, device="phone")
    assert came["member"] == {"uid": uid, "name": "Борис", "agent": boris["member"]["agent"], "role": "reader"}
    assert team.uid_state(kb, uid) == "member" and team.member(kb, uid)["removed_at"] is None
    assert team.authenticate(kb, boris["token"]) is None


def test_uid_state_reads_only_person_and_member(kb):
    world = initialised(kb)
    author, local = ids.uuid7(), ids.uuid7()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Автор')", (author,))
    kb.execute("INSERT INTO agent (id) VALUES ('person:local')")
    kb.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:local')", (local,))
    boris = joined(kb, "member", "Boris")["member"]["uid"]
    team.remove(kb, boris, actor=world["admin"])
    assert [team.uid_state(kb, u) for u in (ids.uuid7(), author, local, boris, world["admin"])] == \
        ["unknown", "author", "service", "removed", "member"]


def test_the_preview_tells_the_author_only_to_the_uid_the_code_admits(kb, store, docs):
    """«Вы автор N записей»: предпросмотр приглашения для этого uid; обычный код и чужой uid — ничего."""
    world = initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Анкер", "Кронштейн")
    plain = team.invite(kb, role="member", actor=world["admin"])["code"]
    assert "you" not in team.preview(kb, plain, uid=str(olga))
    made = team.invite(kb, role="member", author=str(olga), actor=world["admin"])["code"]
    assert team.preview(kb, made, uid=str(olga))["you"] == {"author": 2}
    assert "you" not in team.preview(kb, made, uid=str(ids.uuid7()))
    assert "you" not in team.preview(kb, made)


def test_every_logged_action_is_listed_and_an_unknown_one_is_an_error(kb):
    """Проверку access_log заменил образец (0062): список действий держит team.ACTIONS, _log другого не пишет; база
    принимает новое действие по образцу, прежнее — как раньше."""
    initialised(kb)
    with pytest.raises(ValueError):
        team._log(kb, "join_by_magic")
    for action in team.ACTIONS:
        assert re.fullmatch(r"[a-z][a-z0-9_]{1,39}", action), action
    kb.execute("INSERT INTO access_log (action) VALUES ('name_change')")
    with pytest.raises(psycopg.errors.CheckViolation):
        kb.execute("INSERT INTO access_log (action) VALUES ('Bad Action')")


def test_an_action_has_a_word_in_both_dictionaries():
    import json
    root = Path(__file__).parents[1]
    for lang in ("ru", "en"):
        texts = json.loads((root / "web/src/features/team/i18n" / f"{lang}.json").read_text(encoding="utf-8"))
        words = texts["team"]["section"]["action"]
        missing = [a for a in team.ACTIONS if not words.get(a)]
        assert not missing, (lang, missing)


def test_the_owner_of_the_crystal_is_neither_removed_nor_demoted(kb, monkeypatch):
    """409 owner: владельца кристалла (crystal_about.owner) не исключают и не понижают; таблицы нет — отказа нет."""
    world = initialised(kb)
    boris = uuid.UUID(joined(kb, "admin", "Boris")["member"]["uid"])
    assert team.owner(kb) is None
    monkeypatch.setattr(team, "owner", lambda conn: boris)
    for call in (lambda: team.remove(kb, boris, actor=world["admin"]),
                 lambda: team.set_role(kb, boris, "member", actor=world["admin"])):
        with pytest.raises(team.TeamError) as e:
            call()
        assert e.value.code == "owner" and e.value.status == 409
    assert team.member(kb, boris)["role"] == "admin"


def test_the_name_changes_at_most_five_times_a_day(kb):
    world = initialised(kb)
    for i in range(team.NAME_CHANGES):
        assert team.set_name(kb, world["admin"], f"Анна {i}")["name"] == f"Анна {i}"
    assert team.set_name(kb, world["admin"], f"Анна {team.NAME_CHANGES - 1}")["name"]     # то же имя — не смена
    with pytest.raises(team.TeamError) as e:
        team.set_name(kb, world["admin"], "Анна снова")
    assert e.value.code == "too_many" and e.value.status == 429
    with pytest.raises(team.TeamError) as e:
        team.set_name(kb, world["admin"], "Анна\u202e")
    # one short line on the screen («Уберите скрытый знак.»): the code of the character stays in the service log
    assert e.value.code == "hidden_character" and e.value.status == 400 and "U+" not in str(e.value)
    log = [e for e in team.access_log(kb)["entries"] if e["action"] == "name_change"]
    assert len(log) == team.NAME_CHANGES and log[0]["detail"]["to"] == f"Анна {team.NAME_CHANGES - 1}"
    assert identity.find(kb, "person:anna")["name"] == f"Анна {team.NAME_CHANGES - 1}"


def test_the_preview_of_a_device_invitation_names_the_member(kb):
    """«Вы там: Анна»: предпросмотр приглашения устройства называет участника; обычное — нет."""
    world = initialised(kb)
    made = team.invite(kb, member=str(world["admin"]))
    assert team.preview(kb, made["code"])["member"] == {"uid": str(world["admin"]), "name": "Anna"}
    assert "member" not in team.preview(kb, team.invite(kb, role="reader")["code"])
