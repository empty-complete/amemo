"""A connects with the invitation link, writes a record and a file; B connects and has both with author and history."""
import hashlib

from live import check, step, unique


def run(world):
    a = world.member("alex", "Алекс", wire=True)          # its traffic with the server is recorded (s02)
    b = world.member("bella", "Белла", wire=True)          # what comes back to her is read in s02
    with step("the first administrator connects with the link amemo team init printed"):
        made = a.connect(world.notes["admin_link"], label="Команда")
        check(made["preview"]["role"] == "admin", "the connect dialog did not show the role admin for the first "
              "invitation", made["preview"])
        check(a.remote()["state"] == "in_sync", "after connecting, the crystal of the first administrator is not "
              "in sync", a.remote())
    with step("A invites B from the app (the team icon of the crystal)"):
        inv = a.post(f"/api/v1/crystals/{a.team_id}/team/invitations", {"role": "member"})
        check(inv.get("link"), "an invitation made in the app has no link to send", inv)
        world.notes["link_b"] = inv["link"]
    with step("A writes a record and a file into the cloud crystal and they reach the server"):
        text = "Кронштейн КБ-14 крепится к закладной анкером М10.\n"
        data = f"# Узел\n\n{text}".encode()
        obj = a.upload("Узлы/узел.md", data)
        label = unique("Узел крепления")
        ref = a.write(label, sources=[{"path": "Узлы/узел.md", "quote": text.strip()}])
        mark = a.wire.mark()
        a.exchange()
        remote = a.remote()
        check(remote["unsent"] == 0, "the record of A stays unsent after the exchange", remote)
        world.notes.update(first=ref, first_label=label, file_digest="sha256:" + hashlib.sha256(data).hexdigest(),
                           file_object=obj["id"])
        # a document leaves only with its own tick (s34): a record written straight into the crystal has none
        check(not any(m == "PUT" and "/sync/objects/" in p for m, p in a.wire.requests(mark)),
              "the document of the record left without a tick", a.wire.requests(mark))
    with step("B connects with the link A sent and has the record, its author, its history and the place of its quote"):
        made = b.connect(world.notes["link_b"])
        check(made["preview"]["role"] == "member", "the connect dialog of B does not show the role member",
              made["preview"])
        view = b.record(ref)
        check(view["payload"]["label"]["ru"] == label, "B sees another text of the record of A", view)
        person = view.get("person") or {}
        check(person.get("uid") == a.uid and person.get("name") == a.name,
              f"B does not see A ({a.name}) as the author of the record", view)
        history = b.get(f"/api/v1/records/{ref}/history")
        check(history["events"], "B sees no history of the record of A", history)
        sources = view.get("sources") or []
        check(sources, "the record of A reached B without its source file", view)
        source = sources[0]
        oid = (source.get("object") or "").removeprefix("obj:") or obj["id"]
        version = source.get("object_version") or 1
        said = b.request("GET", f"/api/v1/objects/{oid}/versions/{version}/content", ok=(404,))
        check(said == "The file is not in the cloud crystal.", "B is told something else about a file that never went",
              said)
    with step("B sees in the news of the crystal what A did after B joined, and nothing older"):
        later = a.write(unique("Решение после входа"))
        a.exchange()
        news = b.get(f"/api/v1/crystals/{b.team_id}/news", all="true")
        check(any(e["ref"] == later and e["by"]["uid"] == a.uid for e in news["events"]),
              "the news of B do not list the record A wrote", news)
        check(not any(e["ref"] == ref for e in news["events"]), "a record older than B's joining is news to B", news)
