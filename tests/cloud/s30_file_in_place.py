"""lit-1: A cites a file of the documents folder in a personal record and publishes it with its tick. amemo does not copy
the file into A's store, A's exchange never downloads its own file back, the server keeps its copy, and B gets the record
but no bytes until B opens the file (s34)."""
import hashlib

from live import check, step, unique


def holds(folder, data: bytes) -> bool:
    """Some file under folder has exactly these bytes."""
    return folder.exists() and any(p.is_file() and p.stat().st_size == len(data) and p.read_bytes() == data
                                   for p in folder.rglob("*"))


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    text = unique("Файл лежит на месте")
    data = f"# Место\n\n## Пункт\n\n{text}.\n".encode()
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    path = "Отчёты/на-месте.md"
    with step("A puts a file into the documents folder and cites it in a personal record: no copy in the store"):
        a.upload(path, data)
        ref = a.write(unique("Запись о файле на месте"), crystal=a.personal, sources=[
            {"path": path, "selectors": [{"type": "heading", "value": "Пункт"}], "quote": f"{text}."}])
        check(not holds(a.home / "objects", data), "the file of the documents folder was copied into A's store")
        oid = a.sql(f"SELECT object_id FROM object_version WHERE digest = '{digest}'").strip()
        state = a.get(f"/api/v1/objects/{oid}")
        check([v.get("state") for v in state["versions"]] == ["in_place"], "the object page of A does not say "
              "«На месте»", state["versions"])
    with step("A publishes the record and exchanges twice: the file goes up, nothing comes back down"):
        mark = a.wire.mark()
        files = {digest: True}
        preview = a.post(f"/api/v1/crystals/{a.team_id}/publish/preview", {"refs": [ref], "files": files})
        a.post(f"/api/v1/crystals/{a.team_id}/publish", {"refs": [ref], "digest": preview["digest"], "files": files})
        a.exchange()
        a.exchange()
        sent = a.wire.requests(mark)
        check(any(m == "PUT" and "/sync/objects/" in p for m, p in sent), "A's exchange did not send the file", sent)
        check(not any(m == "GET" and "/sync/objects" in p for m, p in sent),
              "A's exchange downloaded its own file back from the server", sent)
        check(not holds(a.home / "objects", data), "A's store holds a copy of the file after the exchange")
        on_server = server.sql(f"SELECT count(*) FROM object_version WHERE digest = '{digest}'").strip()
        check(on_server == "1", "the server does not know the file once", on_server)
    with step("B exchanges and has the record; the file does not come by itself"):
        b.exchange()
        check(b.has(ref), "B does not have the published record", ref)
        check(not holds(b.home / "objects", data), "the file of a document came to B by itself")
