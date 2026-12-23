"""Both edit the same record: both texts exist, the state is shown, one of them resolves it."""
from live import HTTPError, check, step, unique, wait


def run(world):
    a, b = world.members["alex"], world.members["bella"]
    label = unique("Общая запись")
    with step("a record both have"):
        ref = a.write(label)
        a.exchange()
        b.exchange()
        check(b.has(ref), "B does not have the record A wrote", ref)
    text_a, text_b = unique("Правка Алекса"), unique("Правка Беллы")
    with step("A and B edit the same revision"):
        a.edit(ref, 1, text_a)
        b.edit(ref, 1, text_b)
        a.exchange()
        b.exchange()
    with step("both texts are kept and the divergence is shown on both devices"):
        for m in (a, b):
            texts = set()
            for n in range(1, 6):
                try:
                    texts.add(m.record(ref, revision=n)["payload"]["label"]["ru"])
                except HTTPError as e:
                    if e.status != 404:
                        raise
            check({text_a, text_b} <= texts, f"{m.name} does not keep both texts of the edited record", sorted(texts))
            remote = m.remote()
            check(remote["diverged"] >= 1, f"{m.name} is not shown that the record diverged", remote)
            items = m.get("/api/v1/review/items", reason="divergence", record=ref)
            check(any(i["state"] in ("queued", "claimed") for i in items),
                  f"{m.name} has no open divergence item to decide", items)
    with step("A takes one text and the divergence closes for both"):
        item = next(i for i in a.get("/api/v1/review/items", reason="divergence", record=ref)
                    if i["state"] in ("queued", "claimed"))
        a.post(f"/api/v1/review/items/{item['id']}/resolve", {"outcome": "confirmed"})
        a.exchange()
        b.exchange()
        for m in (a, b):
            wait(f"the divergence closes on the device of {m.name}",
                 lambda m=m: (m.exchange() or True) and m.remote()["diverged"] == 0, timeout=60, every=3)
        world.notes["diverged"] = ref
