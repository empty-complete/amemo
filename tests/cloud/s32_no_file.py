"""lit-29, П10.1 (service): A cites a file of the documents folder and publishes the record; the file is gone before
the exchange. The new server takes the record without the bytes, B gets it with the state «not sent» and asks for no
bytes by itself, and the server answers the bytes with 404 not_sent."""
import hashlib

from live import check, step, unique


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    text = unique("Файл остался у автора")
    data = f"# Отчёт\n\n## Пункт\n\n{text}.\n".encode()
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    path = "Отчёты/без-файла.md"
    with step("A cites a file of the documents folder in a personal record and publishes it"):
        a.upload(path, data)
        ref = a.write(unique("Запись без файла"), crystal=a.personal, sources=[
            {"path": path, "selectors": [{"type": "heading", "value": "Пункт"}], "quote": f"{text}."}])
        preview = a.post(f"/api/v1/crystals/{a.team_id}/publish/preview", {"refs": [ref]})
        a.post(f"/api/v1/crystals/{a.team_id}/publish", {"refs": [ref], "digest": preview["digest"]})
    with step("the file is gone before the exchange: the record goes, the bytes do not"):
        (a.home / "docs" / path).unlink()
        mark = a.wire.mark()
        a.exchange()
        sent = a.wire.requests(mark)
        check(not any(m == "PUT" and "/sync/objects/" in p for m, p in sent), "A sent bytes of a file it has not", sent)
        kept = server.sql(f"SELECT count(*) FROM object_version WHERE digest = '{digest}'").strip()
        check(kept == "1", "the server does not know the file version", kept)
        never = server.sql(f"SELECT count(*) FROM sync_file WHERE digest = '{digest}' AND sent_by IS NULL").strip()
        check(never == "1", "the server does not say the bytes were never sent", never)
    with step("B gets the record with an honest state of the file and asks for no bytes"):
        mark = b.wire.mark()
        b.exchange()
        check(b.has(ref), "B does not have the record", ref)
        state = b.sql(f"SELECT stored FROM cloud_file WHERE digest = '{digest}'").strip()
        check(state == "f", "B does not know the file was not sent", state)
        asked = [(m, p) for m, p in b.wire.requests(mark) if "/sync/objects/" in p]
        check(not asked, "B asked the server for bytes it does not hold", asked)
