"""Private question attachments, with no model or external account."""
import json
import os
import uuid

import pytest

from amemo import private
from amemo.agents import chat, chat_files
from conftest import SERVICE_URL

FILES = "/api/v1/chat/files"
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 24


def upload(http, raw, name="plan.txt"):
    return http.post(FILES, headers={"Origin": SERVICE_URL}, files={"file": (name, raw, "application/octet-stream")})


def test_type_comes_from_bytes_and_private_spans_cross_pages(tmp_path):
    folder = tmp_path / str(uuid.uuid4())
    folder.mkdir()
    path = folder / "data"
    path.write_bytes(PNG)
    assert chat_files.save(folder, "mine", b"memo.txt")["type"] == "image/png"
    path.write_bytes(b"first<private>never\f<private>second</private>secret\flast</private>end")
    meta = chat_files.save(folder, "mine", b"../photo.png")
    assert meta["type"] == "text/plain" and meta["name"] == "photo.png"
    assert json.loads((folder / "text.json").read_text()) == [{"n": 1, "text": "first"}, {"n": 3, "text": "end"}]
    assert private.strip_pages(["keep< Private >", "hidden"]) == ["keep", ""]
    with pytest.raises(chat.ChatError) as error:
        chat_files.download(tmp_path, "another", meta["id"])
    assert error.value.code == "file_gone"


def test_whole_pages_in_order_with_room_for_every_file():
    def doc(*sizes):
        return {"pages": [{"n": n, "text": "x" * size} for n, size in enumerate(sizes, 1)],
                "read": 0, "total": len(sizes)}
    items = [doc(20000, 20000, 1), doc(19000, 1000, 1)]
    chat_files.budget(items)
    assert [item["read"] for item in items] == [1, 2]
    assert [[page["n"] for page in item["pages"]] for item in items] == [[1], [1, 2]]
    with pytest.raises(chat.ChatError) as exc:
        chat_files.budget([doc(30000), doc(10001)])
    assert exc.value.code == "page_too_long"


def test_owner_origin_size_and_abandoned_upload(serve, monkeypatch):
    http = serve()
    assert upload(http, b"secret").status_code == 403
    http.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    assert http.post(FILES, files={"file": ("file.txt", b"secret")}).status_code == 403
    root = http.app.state.catalyst_registry.chat_files
    crash = root / str(uuid.uuid4())
    crash.mkdir(parents=True)
    (crash / "data").write_bytes(b"unfinished")
    os.utime(crash, (1, 1))
    monkeypatch.setattr(chat_files, "PICTURE", 10)
    monkeypatch.setattr(chat_files, "LIMIT", 50)
    for raw, code in [(PNG, "too_large"), (b"x" * 51, "too_large"), (b"<private>secret", "private_only"),
                      (b"\x00secret", "unsupported_file"), (b" ", "no_text")]:
        refused = upload(http, raw, "secret.txt")
        assert refused.json()["code"] == code and "secret" not in refused.text
        assert not list(root.iterdir())
    raw = b"public<private>private</private>"
    staged = upload(http, raw, "sample.html")
    assert staged.status_code == 201
    url = FILES + "/" + staged.json()["id"]
    response = http.get(url)
    assert response.content == raw and response.headers["content-disposition"].startswith("attachment;")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert http.delete(url).status_code == 204 and http.get(url).status_code == 404
