"""lit-31, П10.2, П10.3, П10.14, П10.32: A publishes a record with the tick «Отправить файл» on; B gets the record and
no bytes by itself, opens the file (the bytes come into the view cache) and keeps a copy; then A takes the file back.
The server lets the bytes go, B's copy stays and B sees «Автор забрал файл: 1»."""
import hashlib

from live import check, step, unique


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    text = unique("Файл по галочке")
    data = f"# Отчёт\n\n## Пункт\n\n{text}.\n".encode()
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    path = "Отчёты/по-галочке.md"
    with step("A publishes a record with its file ticked"):
        a.upload(path, data)
        ref = a.write(unique("Запись с файлом"), crystal=a.personal, sources=[
            {"path": path, "selectors": [{"type": "heading", "value": "Пункт"}], "quote": f"{text}."}])
        files = {digest: True}
        preview = a.post(f"/api/v1/crystals/{a.team_id}/publish/preview", {"refs": [ref], "files": files})
        a.post(f"/api/v1/crystals/{a.team_id}/publish", {"refs": [ref], "digest": preview["digest"], "files": files})
        mark = a.wire.mark()
        a.exchange()
        check(any(m == "PUT" and "/sync/objects/" in p for m, p in a.wire.requests(mark)), "A did not send the bytes")
    with step("B gets the record, no bytes by itself; «Открыть» brings them into the view cache"):
        mark = b.wire.mark()
        b.exchange()
        check(b.has(ref), "B does not have the record", ref)
        asked = [p for m, p in b.wire.requests(mark) if "/sync/objects/" in p]
        check(not asked, "B fetched the file of a document by itself", asked)
        oid = b.sql(f"SELECT object_id FROM object_version WHERE digest = '{digest}'").strip()
        state = b.post(f"/api/v1/objects/{oid}/versions/1/view")
        check(state == {"state": "in_cloud"}, "the file did not come into the view cache", state)
        cached = b.sql(f"SELECT count(*) FROM view_cache WHERE digest = '{digest}'").strip()
        check(cached == "1", "the view cache holds no row", cached)
        b.post(f"/api/v1/objects/{oid}/versions/1/copy")
    with step("A takes the file back; B's copy stays and B is told"):
        taken = a.request("DELETE", f"/api/v1/crystals/{a.team_id}/files/{digest}")
        check(taken.get("taken") is True, "the file was not taken back", taken)
        gone = server.sql(f"SELECT removed_at IS NOT NULL FROM sync_file WHERE digest = '{digest}'").strip()
        check(gone == "t", "the server did not note the taking back", gone)
        b.exchange()
        view = b.get(f"/api/v1/objects/{oid}")
        check(view["versions"][-1]["state"] == "copy", "B's copy was removed by A's act", view["versions"])
        check(view["cloud"]["taken"] == 1, "B is not told the author took the file back", view["cloud"])
