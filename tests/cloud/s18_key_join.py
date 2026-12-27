"""The login by key (net-10): a second computer joins with the key file and no invitation, follows the crystal to its
new address by key, and a removed member is refused.

Anna is a member; her key is made at her first exchange and saved as a key file with a password. Boris is removed by
the administrator: «Подключить» by key is refused (403 key_refused) and the server gives him no token. A new computer
of Anna enters the key file: the crystal of the file has its row, «Подключить» logs in by key at the address of the
file, and her records come. The administrator, the owner so far, hands the crystal over to Anna with a signature: both
computers of Anna follow from the owner they remembered to her (a20). Then the server moves: its database goes to the
second server of the stand (the same base at another address) and Anna, the new owner, signs the new address on the old
one. The statement comes to the new computer with an ordinary exchange, and «Перейти» logs in by key at the second
server, again without a code. The second server is taken down at the end: the scenarios after this one start their own.
"""
import json

from live import HTTPError, check, step, wait

PASSWORD = "липа-Кедр-47-ольха"


def _door(m) -> dict:
    """X-Amemo-Door: the value of the door file in the key folder, as the app of the same system user reads it."""
    path = m.home / "state" / "keys" / "door"
    if not path.exists():
        m.request("POST", "/api/v1/identity/window", {"for": "save"}, ok=(403,))   # the first ask makes the file
    return {"X-Amemo-Door": path.read_text().strip()}


def _window(m, purpose: str) -> str:
    return m.request("POST", "/api/v1/identity/window", {"for": purpose}, extra=_door(m))["window"]


def _key_state(m):
    return (m.get("/api/v1/identity").get("key") or {}).get("state")


def _joined_by_key(server, uid: str) -> int:
    return int(server.sql(f"SELECT count(*) FROM access_log WHERE action = 'join_key' AND actor = '{uid}'").strip())


def _move(first, second) -> None:
    """The same base at another address: the database of the first server is loaded into the second one."""
    dump = first.run("exec", "-T", "db", "pg_dump", "-U", "amemo", "-d", "amemo", "--no-owner", quiet=True).stdout
    second.run("stop", "amemo")
    second.run("exec", "-T", "db", "dropdb", "-U", "amemo", "amemo")
    second.run("exec", "-T", "db", "createdb", "-U", "amemo", "amemo")
    second.run("exec", "-T", "db", "psql", "-U", "amemo", "-d", "amemo", "-q", "-v", "ON_ERROR_STOP=1", input=dump,
               quiet=True)
    second.up()


def run(world):
    server = world.server
    second = world.second()                    # before the new computer starts: it trusts both authorities
    try:
        _road(world, server, second)
    finally:
        second.down()
        world._second = None


def _road(world, server, second):
    team = world.team("Анна", "Борис")
    alex, (anna, boris) = team.admin, team.members
    crystal = alex.team_id

    with step("Anna's key is bound on the server and saved as a key file"):
        for m in (alex, anna, boris):
            if _key_state(m) != "open":
                m.exchange()
            check(_key_state(m) == "open", f"{m.name} has no own key after the exchange", m.get("/api/v1/identity"))
        bound = server.sql(f"SELECT count(*) FROM person_key WHERE person = '{anna.uid}' AND state = 'bound'").strip()
        check(bound == "1", "Anna's id is not bound on the server", bound)
        win = _window(anna, "save")
        document = anna.request("POST", "/api/v1/identity/save", {"window": win, "password": PASSWORD},
                                extra=_door(anna))
        anna.request("POST", "/api/v1/identity/saved", {"window": win, "password": PASSWORD}, extra=_door(anna))
        check(_key_state(anna) == "locked", "the saved key is not locked", anna.get("/api/v1/identity"))
        ref = anna.write("Запись Анны до второго компьютера")
        anna.exchange()

    with step("a removed member is refused by key and gets no token"):
        alex.request("DELETE", f"/api/v1/crystals/{crystal}/team/members/{boris.uid}")
        try:
            boris.post(f"/api/v1/crystals/{crystal}/remote/key")
            refused = None
        except HTTPError as e:
            refused = e
        check(refused is not None and refused.status == 403 and (refused.body or {}).get("code") == "key_refused",
              "the removed member was not refused by key", refused and refused.body)
        check(_joined_by_key(server, boris.uid) == 0, "the server let the removed member in by key")
        world.report.append("- login by key: a removed member is refused")

    new = world.member("s18anna2", "Анна")
    with step("a new computer enters the key file and connects by key, without an invitation"):
        win = _window(new, "enter")
        opener = {"file": json.dumps(document), "password": PASSWORD}
        found = new.request("POST", "/api/v1/identity/enter", {"window": win, "opener": opener}, extra=_door(new))
        check(found["case"] == "connect" and found["id"] == document["id"], "the key file is not taken as Anna's",
              found)
        done = new.request("POST", "/api/v1/identity/enter", {"window": win, "opener": opener, "yes": True},
                           extra=_door(new))
        rows = [r for r in done.get("join") or [] if r["id"] == crystal]
        check(rows and not rows[0]["connected"], "the crystal of the key file has no row with «Подключить»", done)
        made = new.post("/api/v1/remotes/key", {"url": rows[0]["url"], "crystal": crystal})
        check(made["crystal"]["id"] == crystal, "the login by key connected another crystal", made)
        new.team_id = crystal
        new.idle()
        check(new.has(ref), "Anna's record did not come to the new computer")
        check(_joined_by_key(server, anna.uid) == 1, "the server has no join by key of Anna")
        world.report.append("- login by key: a new computer joined with the key file, no invitation")

    about = f"/api/v1/crystals/{crystal}/about"

    def followed(m) -> str | None:
        """The owner this amemo remembers: the one whose new address it accepts."""
        m.exchange()
        return m.get(about).get("owner_id")

    with step("the owner hands the crystal over to Anna with a signature; her computers follow"):
        page = alex.request("PUT", f"{about}/owner", {"uid": alex.uid})
        first = (page.get("owner") or {}).get("id")
        check(first, "the owner has no id on the page", page)
        for m in (anna, new):
            wait(f"{m.key} remembers the first owner", lambda m=m: followed(m) == first, timeout=60)
        alex.request("PATCH", f"/api/v1/crystals/{crystal}/team/members/{anna.uid}", {"role": "admin"})
        alex.exchange()
        to = alex.request("GET", f"{about}/owner", params={"uid": anna.uid}, extra=_door(alex))["to"]
        check(to == document["id"], "the hand-over is not for the id of Anna's key", to)
        page = alex.request("POST", f"{about}/owner", {"uid": anna.uid, "to": to, "window": _window(alex, "owner")},
                            extra=_door(alex))
        check(page["owner"]["uid"] == anna.uid and page["owner_id"] == to and "handover" not in page,
              "the page after the signed hand-over", page)
        for m in (anna, new):
            wait(f"{m.key} follows to the new owner", lambda m=m: followed(m) == to, timeout=60)
        world.report.append("- a signed hand-over: the members' amemo follow from the former owner to the new one")

    with step("the server moves to the second address; the new owner signs it"):
        _move(server, second)
        signed = anna.request("POST", f"{about}/moved", {"url": second.url, "window": _window(anna, "moved"),
                                                         "opener": {"password": PASSWORD}}, extra=_door(anna))
        check(signed.get("put") is True, "the statement of the new address did not go to the old server", signed)

    with step("«Перейти»: the new computer goes to the second server by key, without a code"):
        def moved():
            new.exchange()                                   # no «Обновить»: the state of the server says it (a20)
            return (new.remote().get("moved") or {}).get("url") == second.url
        wait("the new computer reads the checked statement of the new address", moved, timeout=60)
        before = _joined_by_key(second, anna.uid)            # the copied journal holds the join on the first server
        new.request("POST", f"/api/v1/crystals/{crystal}/remote/key", {"moved": True}, ok=(201,))
        new.idle()
        check(new.remote()["url"] == second.url, "the copy is not connected at the new address", new.remote())
        check(_joined_by_key(second, anna.uid) == before + 1, "the second server has no join by key of Anna")
        world.report.append("- login by key: «Перейти» to the moved server, no code")
