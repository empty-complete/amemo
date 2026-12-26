"""Кэш просмотра файлов облачного кристалла (lit-31; литература 10.7; П10.3). Без базы: соединение — подделка,
которая держит строки view_cache в словаре."""
import hashlib

import pytest

from amemo import sync, view_cache
from amemo.ocfl_store import ObjectStore


def _digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


class Conn:
    """Только те запросы, что шлёт view_cache: строки view_cache (отпечаток → [размер, время использования])."""

    def __init__(self):
        self.rows: dict[str, list] = {}
        self.clock, self.out = 0, []

    def execute(self, sql: str, args=()):
        self.clock += 1
        head, self.out = sql.split()[0], []
        if head == "SELECT" and "ORDER BY used_at" in sql:
            self.out = [(d, r[0]) for d, r in sorted(self.rows.items(), key=lambda x: (x[1][1], x[0]))]
        elif head == "SELECT":
            self.out = [(1,)] if args[0] in self.rows else []
        elif head == "INSERT":
            self.rows[args[0]] = [args[1], self.clock]
        elif head == "UPDATE" and args[0] in self.rows:
            self.rows[args[0]][1] = self.clock
        elif head == "DELETE":
            self.rows.pop(args[0], None)
        return self

    def fetchall(self):
        return self.out

    def fetchone(self):
        return self.out[0] if self.out else None


class Server(sync.Transport):
    """Сервер облачного кристалла: GET /sync/objects/{digest} отдаёт bytes_ (или подменённые байты)."""

    def __init__(self, files: dict[str, bytes]):
        self.files, self.calls = files, []

    def request(self, method, path, **kw):
        self.calls.append(path)
        digest = path.rsplit("/", 1)[-1]
        if digest not in self.files:
            return sync.Answer(404, b'{"code": "not_sent", "detail": "taken back"}')
        return sync.Answer(200, self.files[digest], "application/octet-stream")


class Remote:
    name = "team"


@pytest.fixture
def cache(tmp_path):
    view_cache.configure(tmp_path / "state")
    yield tmp_path
    view_cache.configure(None)


def test_p10_3_the_cache_has_a_limit_and_trim_never_drops_a_kept_copy(cache, monkeypatch):
    """Три файла по 10 байт при пределе 25: самый старый уходит. Тот, что стал копией («Хранить копию»), лежит в
    хранилище: trim до нуля убирает файлы кэша, а копия остаётся."""
    monkeypatch.setattr(view_cache, "LIMIT", 25)
    conn = Conn()
    data = [bytes([65 + i]) * 10 for i in range(3)]
    server = Server({_digest(d): d for d in data})
    for d in data:
        view_cache.open_(conn, Remote(), _digest(d), transport=server)
    assert sorted(conn.rows) == sorted(_digest(d) for d in data[1:])          # the oldest went: 20 <= 25
    assert view_cache.file_of(_digest(data[0])) is None
    assert sum(r[0] for r in conn.rows.values()) <= 25

    store = ObjectStore(cache / "objects")
    store.init(create=True)
    kept = _digest(data[2])
    store.keep_digest(view_cache.file_of(kept), "c.pdf", kept, user="person:ann", message="keep")
    view_cache.trim(conn, limit=0)
    assert conn.rows == {} and view_cache.file_of(kept) is None
    assert store.digest_content(kept).read_bytes() == data[2]                 # the kept copy stays


def test_p10_3_a_file_from_the_server_is_checked_against_its_digest_before_it_opens(cache):
    conn = Conn()
    asked = _digest(b"the article")
    server = Server({asked: b"something else"})
    with pytest.raises(view_cache.ViewError) as e:
        view_cache.open_(conn, Remote(), asked, transport=server)
    assert e.value.code == "other_file"
    assert view_cache.file_of(asked) is None and conn.rows == {}
    assert list((cache / "state" / "view-cache").iterdir()) == []             # nothing half-written stays


def test_a_taken_file_is_said_plainly(cache):
    with pytest.raises(view_cache.ViewError) as e:
        view_cache.open_(Conn(), Remote(), _digest(b"gone"), transport=Server({}))
    assert e.value.code == "taken"


def test_victims_keep_the_file_being_opened():
    rows = [("a", 10), ("b", 10), ("c", 10)]
    assert view_cache.victims(rows, 15, keep=("a",)) == ["b", "c"]
    assert view_cache.victims(rows, 30) == []
