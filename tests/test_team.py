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
    assert e.value.code == "identity_taken"
    local = ids.uuid7()                                         # человек этой службы (с агентом) — тоже не присвоить
    kb.execute("INSERT INTO agent (id) VALUES ('person:local')")
    kb.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:local')", (local,))
    with pytest.raises(team.TeamError, match="already taken"):
        team.join(kb, invitation["code"], name="Mallory", uid=str(local))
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


def test_an_author_only_uid_joins_with_an_ordinary_invitation(kb, store, docs):
    """Сервер знает uid только как автора перенесённых записей: обычное приглашение принимается под этим uid,
    записи сохраняют автора, журнал и список участников говорят «вошёл как автор N записей»."""
    initialised(kb)
    olga = ids.uuid7()
    records = authored(kb, store, docs, olga, "Анкер держит кронштейн фасада", "Стеклопакет ставят на подкладки")
    made = joined(kb, "member", "Ольга", uid=str(olga), device="laptop")
    assert made["member"]["uid"] == str(olga) and made["member"]["role"] == "member" and "as_author" not in made
    assert team.authenticate(kb, made["token"]).person == olga
    assert identity.find(kb, made["member"]["agent"]) == {"uid": str(olga), "name": "Ольга"}
    authors = kb.execute("SELECT DISTINCT c.person FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                         "WHERE r.atom_id = ANY(%s::uuid[])", (records,)).fetchall()
    assert authors == [(olga,)]                                 # записи по-прежнему её
    assert team.member(kb, olga)["as_author"] == 2
    entry = next(e for e in team.access_log(kb)["entries"] if e["action"] == "join" and e["person"] == str(olga))
    assert entry["detail"]["as_author"] == 2
    assert team.member(kb, made["member"]["uid"])["tokens"] == 1
    others = [m for m in team.members(kb)["members"] if m["uid"] != str(olga)]
    assert others and all(m["as_author"] is None for m in others)
    with pytest.raises(team.TeamError) as e:                    # теперь она участник: второй раз — только устройством
        joined(kb, "member", "Ольга-2", uid=str(olga))
    assert e.value.code == "identity_taken"


def test_a_uid_that_is_or_was_a_member_is_refused(kb, store, docs):
    """Участник, исключённый участник и автор, которому уже выдавали приглашение, — отказ identity_taken."""
    world = initialised(kb)
    boris = uuid.UUID(joined(kb, "member", "Boris")["member"]["uid"])
    team.remove(kb, boris, actor=world["admin"])
    for uid, label in ((world["admin"], "Анкер держит кронштейн фасада"), (boris, "Стеклопакет ставят на подкладки")):
        authored(kb, store, docs, uid, label)                   # и записи у них есть — всё равно отказ
        with pytest.raises(team.TeamError) as e:
            joined(kb, "member", "Mallory", uid=str(uid))
        assert e.value.code == "identity_taken"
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
    """Два приглашения одновременно принимаются под одним uid автора: участником становится ровно один."""
    initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Кронштейн")
    codes = [team.invite(kb, role="member")["code"] for _ in range(2)]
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
    """Обычное приглашение занимает uid автора: имя, с которым пришли записи, остаётся в журнале и в списке
    («вошёл как автор N записей, раньше: Ольга из переноса»), и командная строка его показывает."""
    from amemo.cli.commands.team import _log_note, _member_line

    initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Анкер держит кронштейн фасада")
    joined(kb, "member", "Mallory", uid=str(olga), device="laptop")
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


def test_an_author_id_taken_by_someone_else_goes_back_by_remove_and_readmit(kb, store, docs):
    """Весь путь из docs/team-server.md «When someone joined under another person's id»: перенос с автором Ольгой,
    Mallory входит обычным приглашением под её id и заводит себе приглашение устройства на 30 дней; администратор
    исключает участника и возвращает id приглашением устройства. Ольга — участник под своим именем, токены Mallory
    отозваны, а сохранённое Mallory приглашение не принимается."""
    world = initialised(kb)
    olga = ids.uuid7()
    authored(kb, store, docs, olga, "Анкер держит кронштейн фасада")
    taker = joined(kb, "reader", "Mallory", uid=str(olga), device="laptop")
    kept = team.invite(kb, member=str(olga), days=30, actor=olga)   # читатель — для своего id
    with pytest.raises(team.TeamError) as e:
        team.join(kb, team.invite(kb, role="member")["code"], name="Ольга", uid=str(olga), device="olga")
    assert e.value.code == "identity_taken"
    taken = str(e.value)
    team.remove(kb, olga, actor=world["admin"])
    back = team.invite(kb, member=str(olga), role="member", actor=world["admin"])
    came = team.join(kb, back["code"], name="Ольга", uid=str(olga), device="olga")
    assert came["member"]["name"] == "Ольга" and came["member"]["role"] == "member"
    row = team.member(kb, olga)
    assert row["removed_at"] is None and row["name"] == "Ольга" and row["tokens"] == 1
    assert kb.execute("SELECT name FROM person WHERE uid = %s", (olga,)).fetchone()[0] == "Ольга"
    assert team.authenticate(kb, taker["token"]) is None
    with pytest.raises(team.TeamError) as e:                    # приглашение, сохранённое захватчиком, удалено
        team.join(kb, kept["code"], name="Mallory", uid=str(olga), device="mallory")
    assert e.value.code == "invitation_invalid"
    with pytest.raises(team.TeamError):
        team.preview(kb, kept["code"])
    assert team.authenticate(kb, came["token"]).person == olga
    guide = (Path(__file__).parents[1] / "docs" / "team-server.md").read_text(encoding="utf-8")
    steps = guide.split("### When someone joined under another person's id", 1)[1].split("\n\n", 3)[2]
    assert steps.startswith("1. Remove the member") and "amemo team invite --member" in steps
    # отказ identity_taken называет раздел руководства, который в нём есть
    section = re.search(r"docs/team-server\.md, ([^)]+)\)", taken).group(1)
    assert f"\n## {section}\n" in guide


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
    joined(kb, "member", "Ольга", uid=str(olga), device="laptop")
    assert time.monotonic() - started < 5
    assert team.member(kb, olga)["as_author"] == 4800


def test_the_same_code_again_after_a_lost_answer_gives_a_new_token(kb):
    """Клиент не дождался ответа (тайм-аут), а вход уже записан: тот же код с тем же uid и устройством в пределах
    15 минут даёт новый токен, а прежний, ни разу не использованный, отзывается. Чужой uid, другое устройство и
    использованный токен — обычный отказ invitation_invalid."""
    initialised(kb)
    code = team.invite(kb, role="member")["code"]
    olga = str(ids.uuid7())
    first = team.join(kb, code, name="Ольга", uid=olga, device="laptop")
    for uid, device in ((str(ids.uuid7()), "laptop"), (olga, "phone"), (None, "laptop")):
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


def test_the_person_of_the_base_joins_under_their_id_only_with_a_server_cli_invitation(kb):
    """Личная база стала сервером: её человек (с агентом, без строки member) входит под тем uid, которым писал
    записи, только по приглашению CLI сервера (actor None), привязанному к этому uid. Веб (actor — участник) его не
    делает; другой uid и вход без uid (браузер) — identity_mismatch, и код не тратится."""
    world = initialised(kb)
    owner = ids.uuid7()
    kb.execute("INSERT INTO agent (id) VALUES ('person:owner')")
    kb.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:owner')", (owner,))
    with pytest.raises(team.TeamError) as e:                    # из веба (действует участник) — нельзя
        team.invite(kb, member=str(owner), actor=world["admin"])
    assert e.value.code == "not_found"
    with pytest.raises(team.TeamError) as e:                    # обычное приглашение — по-прежнему отказ
        joined(kb, "member", "Хозяин", uid=str(owner))
    assert e.value.code == "identity_taken"
    made = team.invite(kb, member=str(owner))
    assert made["role"] == "admin" and made["member"] is None and made["person"] == str(owner)
    for uid in (str(ids.uuid7()), None):
        with pytest.raises(team.TeamError) as e:
            team.join(kb, made["code"], name="Mallory", uid=uid, device="browser")
        assert e.value.code == "identity_mismatch"
    came = team.join(kb, made["code"], name="Филипп", uid=str(owner), device="laptop")
    assert came["member"] == {"uid": str(owner), "name": "Филипп", "agent": "person:owner", "role": "admin"}
    assert kb.execute("SELECT count(*) FROM person WHERE agent = 'person:owner'").fetchone()[0] == 1
    entry = team.access_log(kb)["entries"][0]
    assert entry["action"] == "join" and entry["detail"]["own_person"] is True
    # ответ не дошёл, первый токен ни разу не использован: тот же код даёт новый токен
    again = team.join(kb, made["code"], name="Филипп", uid=str(owner), device="laptop")
    assert again["member"]["uid"] == str(owner) and team.member(kb, owner)["tokens"] == 1
    assert team.authenticate(kb, came["token"]) is None
    assert team.authenticate(kb, again["token"]).person == owner
    with pytest.raises(team.TeamError) as e:                    # теперь участник: приглашение устройства
        team.invite(kb, member=str(owner), role="admin")
    assert e.value.code == "bad_request"
    assert team.invite(kb, member=str(owner))["member"] == str(owner)
    with pytest.raises(team.TeamError) as e:                    # неизвестный uid — как раньше
        team.invite(kb, member=str(ids.uuid7()))
    assert e.value.code == "not_found"


def test_the_person_the_service_runs_as_is_never_admitted(kb):
    """join-2: человек службы (Settings.agent, reserved) как участник не дал бы службе запуститься (owner_clash). CLI
    отказывает до приглашения, вход — не тратя код; после смены AMEMO_AGENT службы тот же код подходит."""
    initialised(kb)
    owner = ids.uuid7()
    kb.execute("INSERT INTO agent (id) VALUES ('person:owner')")
    kb.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:owner')", (owner,))
    before = kb.execute("SELECT count(*) FROM invitation").fetchone()[0]
    with pytest.raises(team.TeamError) as e:
        team.invite(kb, member=str(owner), reserved=frozenset({"person:owner"}))
    assert e.value.code == "service_person" and e.value.status == 409 and "AMEMO_AGENT" in str(e.value)
    assert kb.execute("SELECT count(*) FROM invitation").fetchone()[0] == before        # приглашения нет
    made = team.invite(kb, member=str(owner))          # сделано, пока служба работала от другого агента
    with pytest.raises(team.TeamError) as e:
        team.join(kb, made["code"], name="Хозяин", uid=str(owner), device="laptop",
                  reserved=frozenset({"person:owner"}))
    assert e.value.code == "service_person" and "restart" in str(e.value)
    assert kb.execute("SELECT used_at FROM invitation WHERE id = %s", (made["id"],)).fetchone()[0] is None
    assert kb.execute("SELECT count(*) FROM member WHERE person = %s", (owner,)).fetchone()[0] == 0
    came = team.join(kb, made["code"], name="Хозяин", uid=str(owner), device="laptop",
                     reserved=frozenset({"person:amemo-server"}))
    assert came["member"]["agent"] == "person:owner"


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
    team.join(kb, invitation["code"], name="Boris")
    with pytest.raises(team.TeamError, match=team.INVALID):
        team.join(kb, invitation["code"], name="Boris again")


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
                    results.append(team.join(conn, code, name=name)["member"]["name"])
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
