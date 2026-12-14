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
