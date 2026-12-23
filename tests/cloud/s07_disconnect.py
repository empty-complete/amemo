"""A disconnects and keeps or removes the copy, connects again: no second records."""
from live import check, step


def run(world):
    a, server = world.members["alex"], world.server
    label = world.notes["first_label"]
    member = a.remote()["member"]
    with step("A disconnects and keeps the copy: it stays readable"):
        plan = a.get(f"/api/v1/crystals/{a.team_id}/sync/plan", action="disconnect")
        check(plan is not None, "the app cannot say what disconnecting would do")
        gone = a.request("DELETE", f"/api/v1/crystals/{a.team_id}/remote")
        check(gone.get("token_revoked") and gone.get("copy_kept", True), "disconnecting did not withdraw the token "
              "of the device or did not keep the copy", gone)
        check(a.has(world.notes["first"]), "the kept copy is not readable after disconnecting")
    with step("A connects again with a device invitation: the kept copy goes on, nothing doubles"):
        a.connect(server.invite(member=member))
        a.exchange()
        check(a.count(label) == 1, "connecting again over a kept copy doubled a record", a.count(label))
    with step("A turns synchronisation off and removes the copy, then disconnects"):
        plan = a.get(f"/api/v1/crystals/{a.team_id}/sync/plan", action="disable")
        a.post(f"/api/v1/crystals/{a.team_id}/sync", {"action": "disable", "confirm": True,
                                                       "move_to": a.personal})
        check(a.count(label) == 0, "turning synchronisation off left the copy of the crystal", plan)
        a.request("DELETE", f"/api/v1/crystals/{a.team_id}/remote")
    with step("A connects again: the copy comes back once"):
        a.connect(server.invite(member=member))
        a.exchange()
        check(a.count(label) == 1, "connecting again after removing the copy did not bring each record back once",
              a.count(label))
        check(a.remote()["role"] == "admin", "A came back without the role administrator", a.remote())
