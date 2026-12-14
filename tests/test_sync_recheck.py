"""Находки повторной проверки PR #175 (план 2026-12-14-amemo-crystal-sync, раздел «После проверки»): по тесту на
каждую, который падал на коде до исправления."""
import json
import uuid

import pytest

from amemo import sync
from sync_support import doc

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


# --- H4 (остаток): 5xx на отправке не мешает получению ---

def test_a_push_failing_with_5xx_does_not_stop_the_pull(two):
    a, b = two["a"], two["b"]
    a.write(doc("Сервер падает на ней"))
    later = rid(b.write(doc("От другого")))
    b.exchange()

    def broken(method, path, answer):
        if method == "POST" and path.endswith("/sync/push"):
            return sync.Answer(500, json.dumps({"code": "internal", "detail": "boom"}).encode())
        return answer

    a.transport.rewrite = broken
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert a.conn.execute("SELECT 1 FROM atom WHERE id = %s", (later,)).fetchone() is not None


# --- P1: путь источника не заставляет сервер читать файл ---

def test_a_member_cannot_make_the_team_server_read_a_file_by_path(two, docs):
    from test_service_write import fact
    from test_team_service import auth
    http, world, server = two["http"], two["world"], two["server"]
    (docs / "Заметки").mkdir(exist_ok=True)
    (docs / "Заметки" / "секрет.md").write_text("# Секрет\n\n## Пункт\n\nТайна оператора.\n", encoding="utf-8")
    payload = fact(label="Ссылка на файл сервера",
                   sources=[{"path": "Заметки/секрет.md", "selectors": [{"type": "heading", "value": "Пункт"}],
                             "quote": "Тайна оператора."}])
    response = http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": payload}]},
                         headers=auth(world, "member"))
    assert response.status_code == 422
    assert any(i["code"] == "source_unresolved" for i in response.json()["issues"])
    assert server.execute("SELECT 1 FROM object_path WHERE path = 'Заметки/секрет.md'").fetchone() is None


def test_a_forwarded_edit_does_not_send_a_local_path(two):
    from amemo import api
    a = two["a"]
    record_id = rid(a.write(doc("На сервере")))
    a.exchange()
    with pytest.raises(api.BadRequest, match="not a path on this device"):
        a.write(records=[(record_id, 1, {**doc("Правка с файлом"), "sources": [{"path": "мой.md", "quote": "x"}]})])
