"""Резервная копия сервера команды (amemo/backup.py): таблицы доступа — в копии, токены — только хэшами; после
восстановления ни один токен и ни одно приглашение не действуют, подключённые кристаллы (remote) в копию не попадают."""
import pytest

from amemo import backup, db, ids, key_join, team


def test_restore_revokes_device_tokens_and_expires_invitations(pgdb, tmp_path):
    """Копия сервера команды несёт хэши токенов своего момента: после восстановления ни один токен не действует, ни
    одно приглашение не принимается; участники, роли и журнал — как были. Подключённые кристаллы (remote) в копию
    не попадают вовсе."""
    src, dst = pgdb(), pgdb()
    with db.connect(src) as conn:
        db.prepare(conn)
        made = team.init(conn)
        anna = team.join(conn, made["invitation"]["code"], name="Anna")
        pending = team.invite(conn, role="reader")
        conn.execute("INSERT INTO remote (id, name, url, token) VALUES (%s, 'team', 'https://t.example', 'amt_x')",
                     (ids.uuid7(),))
    dump = backup.create(src, tmp_path / "bk")
    report = backup.restore(dump["manifest"], dst)
    assert report["quiesced"]["access_token"] == 1 and report["quiesced"]["invitation"] == 1
    assert report["quiesced"]["held"] == 1                     # net-10: the login by key waits for «Впустить»
    assert report["team"]["copied_at"] == dump["created_at"]
    assert report["team"]["members"] == [{"uid": anna["member"]["uid"], "name": "Anna", "role": "admin"}]
    with db.connect(dst) as conn:
        assert team.authenticate(conn, anna["token"]) is None
        with pytest.raises(team.TeamError, match=team.INVALID):
            team.join(conn, pending["code"], name="Vera")
        assert [m["role"] for m in team.members(conn)["members"]] == ["admin"]
        assert conn.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
        assert key_join.held(conn)["copied_at"] == dump["created_at"]
        assert team.initialised(conn)
    with db.connect(src) as conn:                                   # копия только читала рабочую базу
        assert team.authenticate(conn, anna["token"]) is not None
