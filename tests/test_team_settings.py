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
