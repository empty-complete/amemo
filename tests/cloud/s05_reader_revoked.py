"""A reader cannot write; a revoked device gets «access withdrawn», its copy stays readable."""
from live import HTTPError, check, step, unique


def run(world):
    a = world.members["alex"]
    c = world.member("carol", "Кира")
    with step("C connects as a reader"):
        inv = a.post(f"/api/v1/crystals/{a.team_id}/team/invitations", {"role": "reader"})
        made = c.connect(inv["link"])
        check(made["preview"]["role"] == "reader", "the connect dialog of C does not show the role reader",
              made["preview"])
        check(c.has(world.notes["first"]), "the reader does not get the records of the crystal")
    with step("a reader cannot write into the cloud crystal"):
        try:
            c.write(unique("Запись читателя"))
            refused = None
        except HTTPError as e:
            refused = e
        check(refused is not None and refused.status in (403, 409), "the reader wrote a record into the cloud "
              "crystal", refused and refused.body)
        check(c.remote()["unsent"] == 0, "a refused record of the reader waits to be sent", c.remote())
    with step("A withdraws the device of C; C is told that access is withdrawn and still reads its copy"):
        tokens = a.get(f"/api/v1/crystals/{a.team_id}/team/tokens", all="true")
        mine = c.remote()["device"]
        listed = tokens.get("tokens", tokens) if isinstance(tokens, dict) else tokens
        check(any(t.get("id") == mine for t in listed), "the administrator does not see the device of C", tokens)
        a.request("DELETE", f"/api/v1/crystals/{a.team_id}/team/tokens/{mine}")
        c.exchange(ok=(200, 401, 403, 409))
        remote = c.remote()
        check(remote["state"] == "revoked", "the device whose token was withdrawn is not shown «access withdrawn»",
              remote)
        view = c.record(world.notes["first"])
        check(view["payload"]["label"]["ru"] == world.notes["first_label"], "the copy of a withdrawn device is no "
              "longer readable", view)
