"""Without a network (the server stopped) B reads and writes; after the start the record arrives once."""
from live import check, step, unique, wait


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    label = unique("Без сети")
    with step("the server stops"):
        server.run("stop")
    with step("B reads the copy and writes a record without the server"):
        view = b.record(world.notes["first"])
        check(view["payload"]["label"]["ru"] == world.notes["first_label"], "B cannot read the copy without the "
              "server", view)
        ref = b.write(label)
        b.exchange(ok=(200, 409, 502, 503))
        remote = b.remote()
        check(remote["state"] == "offline", "B is not shown that there is no connection", remote)
        check(remote["unsent"] >= 1, "the record B wrote without a network is not counted as unsent", remote)
    with step("the server starts again and the record arrives once"):
        server.up()
        wait("the record of B reaches the server", lambda: (b.exchange(ok=(200, 409, 502, 503)) or True)
             and b.remote()["unsent"] == 0, timeout=120, every=5)
        a.exchange()
        check(a.count(label) == 1 and b.count(label) == 1, "the record written without a network did not arrive "
              "exactly once", {"alex": a.count(label), "bella": b.count(label)})
        check(a.has(ref), "A does not have the record B wrote without a network", ref)
