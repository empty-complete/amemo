"""Поддельный Zotero против страницы живой проверки Zotero 10.0.11 (zotero-live-facts.md), строка за строкой
(план литературы, lit-33 и раздел 5.1), и общая проверка подделки (П2.4). Запросы — сырым http.client, мимо клиента
amemo: проверяется сама подделка."""
import hashlib
import http.client
import json
import urllib.parse
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

import pytest

import fake_zotero

ZOTERO = {"Host": "localhost:23119", "User-Agent": "test/1"}


@pytest.fixture
def zotero(tmp_path):
    with fake_zotero.serve(tmp_path) as fake:
        yield fake


def ask(fake, path, *, method="GET", headers=None, body=None):
    """(статус, заголовки, тело) или исключение, если подделка закрыла соединение без ответа."""
    conn = http.client.HTTPConnection("127.0.0.1", urlsplit(fake.base).port, timeout=5)
    conn.request(method, path, body=body, headers={**ZOTERO, **(headers or {})})
    response = conn.getresponse()
    data = response.read()
    conn.close()
    return response.status, response.headers, data


def items(fake, path="/api/users/0/items", **query):
    status, headers, body = ask(fake, path + ("?" + urllib.parse.urlencode(query) if query else ""))
    assert status == 200, body
    return headers, json.loads(body)


# --- «Reaching it»


def test_headers_on_every_answer(zotero):
    for path in ("/api/", "/api/users/0/items?limit=1", "/api/users/0/deleted?since=0", "/api/users/0/collections"):
        _, headers, _ = ask(zotero, path)
        assert headers["Zotero-API-Version"] == "3"
        assert headers["Zotero-Schema-Version"] == "44"
        assert headers["Zotero-Server-ID"] == zotero.server_id
        assert headers["X-Zotero-Version"] == "10.0.11"


def test_list_headers(zotero):
    headers, got = items(zotero, limit=2)
    assert int(headers["Total-Results"]) > len(got) == 2
    assert int(headers["Last-Modified-Version"]) == zotero.version
    assert 'rel="next"' in headers["Link"] and 'rel="last"' in headers["Link"]


def test_foreign_host_is_400(zotero):
    status, _, body = ask(zotero, "/api/", headers={"Host": "example.org:23119"})
    assert (status, body) == (400, b"Bad request")


@pytest.mark.parametrize("headers", [{"Origin": "http://localhost:5173"},
                                     {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64)"}])
def test_origin_or_mozilla_is_dropped_without_answer(zotero, headers):
    with pytest.raises((http.client.RemoteDisconnected, ConnectionError)):
        ask(zotero, "/api/", headers=headers)
    status, _, _ = ask(zotero, "/api/", headers={**headers, "Zotero-Allowed-Request": "1"})
    assert status == 200


def test_user_zero_and_own_number_work_other_number_is_400(zotero):
    assert ask(zotero, "/api/users/0/items?limit=1")[0] == 200
    assert ask(zotero, f"/api/users/{zotero.user_id}/items?limit=1")[0] == 200
    assert ask(zotero, f"/api/users/{zotero.user_id + 1}/items?limit=1")[0] == 400


# --- «Items and changes»


def test_pages_complete_without_doubles_and_no_cap_at_100(tmp_path):
    with fake_zotero.serve(tmp_path, fake_zotero.big_library(330)) as fake:
        keys = []
        for start in range(0, 400, 100):
            keys += [i["key"] for i in items(fake, limit=100, start=start)[1]]
        assert len(keys) == len(set(keys)) == 330
        headers, everything = items(fake, limit=1000)
        assert len(everything) == int(headers["Total-Results"]) == 330


def test_since_with_versions_and_keys(zotero):
    old = zotero.version
    zotero.change("A2B3C4D5", title="Новое название")
    _, versions = items(zotero, since=old, format="versions")
    assert versions == {"A2B3C4D5": zotero.version}
    status, _, body = ask(zotero, f"/api/users/0/items?since={old}&format=keys")
    assert (status, body.split()) == (200, [b"A2B3C4D5"])
    assert [i["key"] for i in items(zotero, since=old)[1]] == ["A2B3C4D5"]


def test_deleted_does_not_exist_trash_does(zotero):
    status, _, body = ask(zotero, "/api/users/0/deleted?since=0")
    assert (status, body) == (404, b"No endpoint found")
    assert [i["key"] for i in items(zotero, "/api/users/0/items/trash")[1]] == ["T2T3T4T5"]


@pytest.mark.parametrize("path", ["/api/users/0/collections", "/api/users/0/tags", "/api/users/0/groups",
                                  "/api/itemTypes", "/api/itemFields", "/api/creatorFields", "/api/schema"])
def test_other_endpoints_work(zotero, path):
    assert ask(zotero, path)[0] == 200


def test_items_new_does_not_exist(zotero):
    assert ask(zotero, "/api/users/0/items/new")[0] == 404


def test_empty_fields_are_not_sent(zotero):
    item = {i["key"]: i for i in items(zotero)[1]}["A2B3C4D5"]["data"]
    assert "issue" not in item and item["volume"] == "14"
    assert "edition" not in {i["key"]: i for i in items(zotero)[1]}["B2C3D4E5"]["data"]


def test_without_notes(zotero):
    """Документация: itemType=-note — элементы без заметок, Total-Results — их число."""
    headers, got = items(zotero, itemType="-note")
    assert got and all(i["data"]["itemType"] != "note" for i in got)
    assert int(headers["Total-Results"]) == len(got)
    zotero.no_minus_note = True                       # выключатель: местный Zotero этого отбора «не знает»
    assert any(i["data"]["itemType"] == "note" for i in items(zotero, itemType="-note")[1])


# --- «Files»


def test_file_answers_302_and_view_url_200(zotero):
    path = zotero.file_path("P2Q3R4S5")
    for tail in ("file", "file/view"):
        status, headers, _ = ask(zotero, f"/api/users/0/items/P2Q3R4S5/{tail}")
        assert status == 302 and headers["Location"] == path.as_uri()
    status, _, body = ask(zotero, "/api/users/0/items/P2Q3R4S5/file/view/url")
    assert status == 200 and body.decode() == path.as_uri()
    assert Path(urllib.request.url2pathname(urlsplit(body.decode()).path)).exists()


def test_md5_of_item_is_md5_of_file_and_enclosure(zotero):
    attachments = [i for i in items(zotero, itemType="attachment")[1]]
    assert len(attachments) == 4
    for item in attachments:
        path = zotero.file_path(item["key"])
        assert item["data"]["md5"] == hashlib.md5(path.read_bytes()).hexdigest()
        enclosure = item["links"]["enclosure"]
        assert enclosure["type"] == item["data"]["contentType"]
        assert enclosure["title"] == item["data"]["filename"]
        assert enclosure["length"] == path.stat().st_size
        assert item["data"]["linkMode"] in ("imported_file", "imported_url")


# --- «Text of files»


def test_fulltext(zotero):
    def text(key):
        status, _, body = ask(zotero, f"/api/users/0/items/{key}/fulltext")
        return status, json.loads(body) if status == 200 else body
    _, pdf = text("P2Q3R4S5")
    assert pdf["indexedPages"] == pdf["totalPages"] == 3
    assert pdf["content"].count("\f") == pdf["totalPages"] - 1          # страницы через form feed
    _, part = text("K2L3M4N5")
    assert part["indexedPages"] < part["totalPages"]                     # прочитан не до конца
    _, epub = text("E2F3G4H5")
    assert set(epub) == {"content", "indexedChars", "totalChars"}
    assert text("W2X3Y4Z5")[0] == 404                                    # новый файл: текста ещё нет


def test_fulltext_since_lists_keys_with_versions(zotero):
    status, _, body = ask(zotero, "/api/users/0/fulltext?since=0")
    known = json.loads(body)
    assert status == 200 and set(known) == {"P2Q3R4S5", "E2F3G4H5", "K2L3M4N5"}
    assert all(isinstance(v, int) for v in known.values())


# --- «Highlights»


def test_annotations(zotero):
    got = items(zotero, itemType="annotation")[1]
    assert {i["data"]["annotationType"] for i in got} == {"highlight", "underline"}
    for item in got:
        data = item["data"]
        for name in ("annotationText", "annotationColor", "annotationPageLabel", "annotationSortIndex",
                     "annotationPosition", "parentItem"):
            assert data[name]
        position = json.loads(data["annotationPosition"])               # текст JSON
        assert isinstance(position["pageIndex"], int) and position["rects"]


# --- «Lists»


@pytest.mark.parametrize("fmt", ["ris", "biblatex", "csljson"])
def test_export_formats_answer(zotero, fmt):
    status, _, body = ask(zotero, f"/api/users/0/items?format={fmt}")
    assert status == 200
    if fmt == "csljson":
        assert isinstance(json.loads(body), list)                        # в этой версии — простой список


@pytest.mark.parametrize("query", ["format=bib&style=apa", "format=bib", "style=gost-r-7-0-5-2008-numeric"])
def test_formatted_list_fails_the_test(tmp_path, query):
    with pytest.raises(AssertionError, match="formatted list"):
        with fake_zotero.serve(tmp_path) as fake:
            ask(fake, f"/api/users/0/items?{query}")


# --- П2.4: ни PUT, PATCH, DELETE; POST — только «Отправить»


@pytest.mark.parametrize("method", ["PUT", "PATCH", "DELETE"])
def test_p2_4_changing_methods_fail_the_test(tmp_path, method):
    with pytest.raises(AssertionError, match="never changes or removes"):
        with fake_zotero.serve(tmp_path) as fake:
            ask(fake, "/api/users/0/items/A2B3C4D5", method=method, body=b"{}")


def test_p2_4_post_outside_sending_fails_the_test(tmp_path):
    with pytest.raises(AssertionError, match="outside"):
        with fake_zotero.serve(tmp_path) as fake:
            ask(fake, "/api/local/authorize", method="POST", body=b"")


def test_p2_4_post_inside_sending_passes(zotero):
    with zotero.sending():
        assert _authorize(zotero)[0] == 200
    assert zotero.violations == []


# --- запись (документация): окно, ключ на один раз, отказы, файл в три шага


def _authorize(fake):
    status, _, body = ask(fake, "/api/local/authorize", method="POST", body=b'{"appName": "amemo"}',
                          headers={"Zotero-Server-ID": fake.server_id, "Content-Type": "application/json"})
    return status, json.loads(body) if status == 200 else None


def _write(fake, key, objects, **headers):
    h = {"Zotero-API-Key": key, "Zotero-Server-ID": fake.server_id, "Content-Type": "application/json", **headers}
    return ask(fake, "/api/users/0/items", method="POST", headers=h, body=json.dumps(objects).encode())


def test_write_once_key_expires_after_first_write(zotero):
    with zotero.sending():
        status, grant = _authorize(zotero)
        assert status == 200 and grant["remember"] is False
        status, _, body = _write(zotero, grant["key"], [{"key": "Z2Z3Z4Z5", "itemType": "book", "title": "Новая"}])
        assert status == 200 and json.loads(body)["success"] == {"0": "Z2Z3Z4Z5"}     # ключ amemo принят
        assert _write(zotero, grant["key"], [{"itemType": "book", "title": "Ещё"}])[0] == 401
        zotero.window = "always"
        _, grant = _authorize(zotero)
        assert grant["remember"] is True
        assert _write(zotero, grant["key"], [{"itemType": "book", "title": "Раз"}])[0] == 200
        assert _write(zotero, grant["key"], [{"itemType": "book", "title": "Два"}])[0] == 200
        zotero.window = "deny"
        assert _authorize(zotero)[0] == 403


def test_write_refusals(zotero):
    zotero.window = "always"
    with zotero.sending():
        _, grant = _authorize(zotero)
        key = grant["key"]
        h = {"Zotero-API-Key": key, "Content-Type": "application/json"}
        assert ask(zotero, "/api/users/0/items", method="POST", headers=h, body=b"[]")[0] == 428
        status, headers, _ = _write(zotero, key, [], **{"Zotero-Server-ID": "another"})
        assert status == 412 and headers["Zotero-Server-ID"] == zotero.server_id
        assert _write(zotero, key, [], **{"If-Unmodified-Since-Version": str(zotero.version - 1)})[0] == 412
        assert _write(zotero, key, [{"itemType": "book"}] * 51)[0] == 413
        for _ in range(4):
            _authorize(zotero)
        assert _authorize(zotero)[0] == 429                               # шестое окно за минуту


def test_break_after_create(zotero):
    zotero.window, zotero.break_after_create = "always", True
    with zotero.sending():
        _, grant = _authorize(zotero)
        with pytest.raises((http.client.RemoteDisconnected, ConnectionError)):
            _write(zotero, grant["key"], [{"key": "Y2Y3Y4Y5", "itemType": "book", "title": "Оборвалось"}])
    assert "Y2Y3Y4Y5" in zotero.items()


@pytest.mark.parametrize("wrong_md5", [False, True])
def test_file_in_three_steps(zotero, wrong_md5):
    zotero.window, zotero.wrong_md5 = "always", wrong_md5
    data = b"%PDF-1.4\nnew file\n"
    md5 = hashlib.md5(data).hexdigest()
    with zotero.sending():
        _, grant = _authorize(zotero)
        _write(zotero, grant["key"], [{"key": "X2X3X4X5", "itemType": "attachment", "parentItem": "B2C3D4E5",
                                       "linkMode": "imported_file", "contentType": "application/pdf"}])
        h = {"Zotero-API-Key": grant["key"], "Zotero-Server-ID": zotero.server_id, "If-None-Match": "*",
             "Content-Type": "application/x-www-form-urlencoded"}
        form = urllib.parse.urlencode({"md5": md5, "filename": "new.pdf", "filesize": len(data), "mtime": 1}).encode()
        status, _, body = ask(zotero, "/api/users/0/items/X2X3X4X5/file", method="POST", headers=h, body=form)
        step = json.loads(body)
        assert status == 200 and step["uploadKey"]
        url = urlsplit(step["url"])
        assert ask(zotero, url.path, method="POST", body=data)[0] == 201
        done = urllib.parse.urlencode({"upload": step["uploadKey"]}).encode()
        assert ask(zotero, "/api/users/0/items/X2X3X4X5/file", method="POST", headers=h, body=done)[0] == 204
        status, _, body = ask(zotero, "/api/users/0/items/X2X3X4X5/file", method="POST", headers=h, body=form)
        if wrong_md5:
            assert "uploadKey" in json.loads(body)                       # md5 не тот: файла «нет»
        else:
            assert json.loads(body) == {"exists": 1}                     # тот же файл: байты не нужны
    assert (zotero.items()["X2X3X4X5"]["data"]["md5"] == md5) is not wrong_md5


# --- выключатели сбоев


def test_switches(zotero):
    zotero.zotero_version = "10.0.5"
    assert ask(zotero, "/api/")[1]["X-Zotero-Version"] == "10.0.5"
    zotero.short_list = True
    headers, got = items(zotero)
    assert int(headers["Total-Results"]) == len(got) + 1
    zotero.short_list, zotero.bump_after = False, 0
    first = int(items(zotero, limit=1)[0]["Last-Modified-Version"])
    assert int(items(zotero, limit=1, start=1)[0]["Last-Modified-Version"]) == first + 1
    old = zotero.server_id
    assert zotero.new_server_id() != old and ask(zotero, "/api/")[1]["Zotero-Server-ID"] == zotero.server_id


def test_big_library_has_3000_items(tmp_path):
    library, files = fake_zotero.big_library(3000)
    assert len(library["items"]) == 3000 and len({i["key"] for i in library["items"]}) == 3000
    assert files and all(k in {i["key"] for i in library["items"]} for k in files)
