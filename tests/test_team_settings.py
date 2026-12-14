"""Настройки сервера команды (AMEMO_PUBLIC_URL, AMEMO_TRUSTED_PROXIES) и проверка открытости перед запуском в режиме
команды: на адресе не loopback — только с https в public_url."""
import pytest

from amemo import settings
from amemo.service import server

PUBLIC_URL = "https://team.example.org"


def test_team_mode_refuses_a_network_address_without_https(tmp_path):
    base = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann",
                          "AMEMO_HOST": "0.0.0.0"})
    with pytest.raises(server.Exposed, match="AMEMO_PUBLIC_URL must be an https"):
        server.exposure(base, team=True)
    http = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann",
                          "AMEMO_HOST": "0.0.0.0", "AMEMO_PUBLIC_URL": "http://team.example.org"})
    with pytest.raises(server.Exposed):
        server.exposure(http, team=True)
    ok = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann",
                        "AMEMO_HOST": "0.0.0.0", "AMEMO_PUBLIC_URL": PUBLIC_URL})
    assert "no effect" in server.exposure(ok, no_auth=True, team=True)
    local = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann"})
    assert server.exposure(local, team=True) is None                 # loopback — без https можно


def test_bad_public_url_settings(tmp_path):
    for value in ("team.example.org", "https://team.example.org/path", "ftp://x", "https://user@team.example.org"):
        with pytest.raises(settings.SettingsError, match="AMEMO_PUBLIC_URL"):
            settings.load({"HOME": str(tmp_path), "AMEMO_PUBLIC_URL": value})
    with pytest.raises(settings.SettingsError, match="AMEMO_TRUSTED_PROXIES"):
        settings.load({"HOME": str(tmp_path), "AMEMO_TRUSTED_PROXIES": "caddy"})
    good = settings.load({"HOME": str(tmp_path), "AMEMO_PUBLIC_URL": "HTTPS://Team.Example.org/",
                          "AMEMO_TRUSTED_PROXIES": "172.30.0.2, 10.0.0.0/24"})
    assert good.public_url == "https://team.example.org"
    assert good.trusted_proxies == ("172.30.0.2/32", "10.0.0.0/24")


@pytest.mark.parametrize("password", ["change-me", "amemo", "Postgres"])
def test_team_mode_refuses_a_sample_database_password_on_the_network(tmp_path, password):
    env = {"HOME": str(tmp_path), "USER": "ann", "AMEMO_HOST": "0.0.0.0", "AMEMO_PUBLIC_URL": PUBLIC_URL,
           "AMEMO_DSN": f"postgresql://amemo:{password}@db:5432/amemo"}
    with pytest.raises(server.Exposed, match="sample or default"):
        server.exposure(settings.load(env), team=True)
    strong = settings.load({**env, "AMEMO_DSN": "postgresql://amemo:6f1e9c0a7b2d4e8f@db:5432/amemo"})
    assert server.exposure(strong, team=True) is None
    local = settings.load({**env, "AMEMO_HOST": "127.0.0.1"})
    assert server.exposure(local, team=True) is None                  # на своей машине — как раньше


def test_service_without_team_mode_refuses_the_network_without_tokens(dsn, tmp_path, capsys):
    """Отказ «закрыто по умолчанию» в конфигурации compose сервера команды: адрес 0.0.0.0, без --no-auth и без
    файла токенов, а строки meta team в базе нет (например, восстановлена копия до amemo team init) — служба не
    стартует (код 2), до приложения дело не доходит."""
    from amemo import db

    with db.connect(dsn) as conn:
        db.prepare(conn)
    calls = []
    code = server.main(["--host", "0.0.0.0"], env={"AMEMO_DSN": dsn, "HOME": str(tmp_path), "USER": "ann",
                                                    "AMEMO_PUBLIC_URL": PUBLIC_URL},
                       runner=lambda app, **kw: calls.append(kw))
    assert code == 2 and calls == [] and "without sign-in" in capsys.readouterr().err
