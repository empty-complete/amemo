"""The network of crystals (net-8, net-9, net-14): a crystal of the second server is found through the first, asked
for, connected, and stays readable and in exchange when the first server is gone.

Two team servers that know nothing of each other (World.second()). Bea keeps the crystal of the second server: its
page and a crystal link. Alex, the administrator of the first, adds it as a neighbour from that link. Rita, a member of
the first only, sees the neighbour on the page of her crystal, looks at it through her own amemo, presses «Попросить»;
Bea accepts; Rita connects and exchanges both ways. Vera asks too and keeps it «кратко»: «Искать в чужих кристаллах»
finds Bea's record on the second server and opens it, and nothing of it is copied. Then the first server stops: Rita's
records of the first stay readable, the second crystal goes on exchanging, the search in it goes on. The first server
starts again at the end (the scenarios after this one need it).
"""
from live import check, health, step, wait


def _crystals(m) -> dict:
    return {c["id"]: c for c in m.crystals()["crystals"]}


def run(world):
    second = world.second()
    team = world.team("Рита", "Вера")
    alex, (rita, vera) = team.admin, team.members
    a_crystal = alex.team_id
    bea = world.member("s28bea", "Беа")
    bea.connect(world.notes["second_admin_link"])
    b_crystal = bea.team_id

    with step("Bea describes the crystal of the second server and makes a crystal link"):
        bea.request("PUT", f"/api/v1/crystals/{b_crystal}/about",
                    {"about": "Испытания стекла на втором сервере", "topics": ["стекло", "испытания"]})
        made = bea.post(f"/api/v1/crystals/{b_crystal}/about/links", {"label": "для соседей"})
        link = f"{second.url}/about#{made['code']}"
        bea_ref = bea.write("Прочность закалённого стекла 120 МПа")
        bea.exchange()

    with step("Alex reads the page behind the link through the own amemo and adds it as a neighbour of the first"):
        page = alex.post("/api/v1/about/look", {"link": link})
        check(page["crystal"]["id"] == b_crystal and "ask" in page.get("features", []),
              "the page behind the link is not the crystal of the second server, or it takes no requests", page)
        alex.post(f"/api/v1/crystals/{a_crystal}/neighbours",
                  {"url": page["url"], "link": made["code"], "crystal": b_crystal, "name": page["crystal"]["name"],
                   "about": page["about"], "topics": [t["name"] if isinstance(t, dict) else t for t in page["topics"]],
                   "records": page["records"]})

    with step("Rita, a member of the first only, sees the neighbour on her page and looks at it"):
        mine = rita.get(f"/api/v1/crystals/{a_crystal}/about", fresh="1")
        found = [n for n in mine.get("neighbours") or [] if n["crystal"] == b_crystal]
        check(found, "the page of the first crystal does not show the neighbour from the second server", mine)
        seen = rita.post(f"/api/v1/crystals/{a_crystal}/neighbours/{found[0]['id']}/look")
        check(seen["crystal"]["id"] == b_crystal and seen["url"] == second.url,
              "the neighbour's page was not read from the second server", seen)

    def ask_and_join(m, keep: str) -> str:
        m.post("/api/v1/asks", {"link": seen["link"], "name": m.name, "note": "Нашла у соседей"})
        waiting = bea.get(f"/api/v1/crystals/{b_crystal}/team/asks")["asks"]
        theirs = [a for a in waiting if a["name"] == m.name]
        check(len(theirs) == 1, f"Bea does not see one request of {m.name}", waiting)
        bea.post(f"/api/v1/crystals/{b_crystal}/team/asks/{theirs[0]['id']}", {"accept": True, "role": "member"})
        asked = [a for a in m.get("/api/v1/asks")["asks"] if a["crystal"] == b_crystal]
        check(len(asked) == 1, f"{m.name} does not keep the request", asked)
        joined = m.post(f"/api/v1/asks/{asked[0]['id']}/connect", {"keep": keep})
        check(joined["crystal"]["id"] == b_crystal, "the request did not connect the crystal of the second server",
              joined)
        check(not m.get("/api/v1/asks")["asks"], f"the request of {m.name} stays after joining")
        return joined["crystal"]["id"]

    with step("Rita asks, Bea accepts, Rita connects; records go both ways"):
        ask_and_join(rita, "full")
        rita.team_id = b_crystal
        rita.idle()
        check(rita.has(bea_ref), "Bea's record did not come to Rita with the first exchange")
        rita_ref = rita.write("Испытание на удар: стекло выдержало")
        rita.exchange()
        bea.exchange()
        check(bea.has(rita_ref), "Rita's record did not come to Bea through the second server")
        hits = rita.get("/api/v1/search", q="закалённого стекла", limit=20).get("items", [])
        check(any(h.get("ref") == bea_ref or _label(h) == "Прочность закалённого стекла 120 МПа" for h in hits),
              "Rita's own search does not find Bea's record", hits)

    with step("Vera keeps it «кратко»: «Искать в чужих кристаллах» finds the record on the second server and opens it"):
        ask_and_join(vera, "brief")
        check(vera.count("Прочность закалённого стекла 120 МПа", "*") == 0, "the brief crystal copied records")

        def far():
            groups = vera.post("/api/v1/search/far", {"q": "закалённого стекла"})["groups"]
            return [i for g in groups for i in g["items"] if g["state"] == "fresh"]
        items = wait("the far search finds Bea's record", far, timeout=60)
        opened = vera.get(f"/api/v1/crystals/{b_crystal}/far/records/{items[0]['wire']}")
        check("120 МПа" in str(opened), "the found record does not open", opened)

    a_ref = rita.write("Запись первого кристалла", crystal=a_crystal)
    rita.team_id = a_crystal
    rita.exchange()
    rita.team_id = b_crystal
    before = rita.own_rows()
    try:
        with step("the first server stops; the second goes on"):
            world.server.run("stop")
            wait("the first server does not answer", lambda: not _answers(), timeout=60)
            check(rita.has(a_ref), "Rita's record of the first crystal is gone with the server")
            check(a_crystal in _crystals(rita), "the first crystal left Rita's list with the server")
            late = bea.write("Испытание после остановки первого сервера")
            bea.exchange()
            rita.exchange()
            check(rita.has(late), "the second crystal stopped exchanging when the first server went")
            items = vera.post("/api/v1/search/far", {"q": "закалённого стекла"})["groups"]
            check(any(g["state"] == "fresh" and g["items"] for g in items),
                  "«Искать в чужих кристаллах» stopped finding on the second server", items)
            after = rita.own_rows()
            lost = {k: v for k, v in before.items() if k not in after}
            check(not lost, "Rita's own rows were lost while the first server was gone", lost)
            world.report.append("- network: found through a neighbour, asked, connected; the second server went on "
                                "alone")
    finally:
        world.server.run("start")
        wait("the first server answers again", lambda: _answers(), timeout=120)


def _label(item: dict):
    label = item.get("label")
    return label.get("ru") if isinstance(label, dict) else label


def _answers() -> bool:
    try:
        return health()
    except Exception:                                       # noqa: BLE001 — no answer
        return False
