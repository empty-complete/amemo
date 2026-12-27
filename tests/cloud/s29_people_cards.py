"""Pass Cards across two servers (net-12, net-13): shown, read, passed on after «Включить», removed everywhere.

Two team servers that know nothing of each other (World.second()). Anna, a member of the first, shows her card there.
Boris, a member of both, reads it with his exchange of the first. The administrator of the second turns on «Чужие
Pass Card»; Boris turns on «Передавать», and his exchange with the second brings Anna's card there (the seven days a
card waits at home before it is passed on are stood in for by an older got_at in Boris's base). Vera, a member of the
second only, reads it there. Anna removes her card: the revocation goes to the first with her exchange, to Boris with
his, to the second with Boris's next exchange there (the once-a-day mark is cleared in his base), and to Vera. At the
end the card is gone on both servers and on every computer that had it.
"""
from live import check, step

DAYS = "8 days"          # more than BRING_AFTER_DAYS (7): the card has been at Boris's home long enough


def _card(sql, kid: str) -> str:
    """'kept' — a signed card that is not gone; 'gone' — a revocation or a threshold; 'none' — nothing of it."""
    row = sql(f"SELECT CASE WHEN bool_or(signed IS NOT NULL AND NOT gone) THEN 'kept' WHEN count(*) > 0 THEN 'gone' "
              f"ELSE 'none' END FROM people_card WHERE id = '{kid}'").strip()
    return row or "none"


def run(world):
    second = world.second()
    team = world.team("Анна", "Борис")
    anna, boris = team.members
    first_crystal = boris.team_id

    with step("Anna shows her card on the first server"):
        own = anna.get("/api/v1/people/me")
        here = [c for c in own["crystals"] if c.get("crystal_id") == anna.team_id]
        check(len(here) == 1, "the card row of Anna does not name the crystal of the first server", own)
        anna.request("PUT", "/api/v1/people/me", {"about": "Испытания стекла · s29", "where": [here[0]["remote"]],
                                                  "was": []})
        shown = anna.post("/api/v1/people/me/show", {})
        kid = shown.get("id") or anna.get("/api/v1/people/me")["id"]
        check(kid, "«Показать» gave Anna no id", shown)
        anna.exchange()
        check(_card(world.server.sql, kid) == "kept", "the first server does not keep Anna's card after her exchange")

    with step("Boris reads it with his exchange of the first"):
        boris.exchange()
        check(_card(boris.sql, kid) == "kept", "Boris's amemo did not read Anna's card from the first server")

    with step("the second server: its administrator turns on «Чужие Pass Card», Vera and Boris join"):
        admin2 = world.member("s29admin2", "Администратор второго")
        admin2.connect(second.invite(role="admin"))
        on = admin2.request("PUT", f"/api/v1/crystals/{admin2.team_id}/team/people", {"brought": True})
        check(on.get("brought") is True, "«Чужие Pass Card» did not turn on on the second server", on)
        vera = world.member("s29vera", "Вера")
        vera.connect(second.invite(role="member"))
        boris.connect(second.invite(role="member"))
        second_crystal = boris.team_id
        check(_card(second.sql, kid) == "none", "Anna's card is on the second server before anyone passed it on")

    with step("Boris turns on «Передавать»: his exchange with the second brings Anna's card there"):
        # first the age, then the switch: an exchange of the service between them would spend the pass of the day
        boris.sql(f"UPDATE people_card SET got_at = now() - interval '{DAYS}' WHERE id = '{kid}'")
        got = boris.request("PUT", "/api/v1/people/settings", {"pass": True})
        check(got.get("pass") is True, "«Передавать» did not turn on", got)
        boris.team_id = second_crystal
        boris.exchange()
        check(_card(second.sql, kid) == "kept", "Boris's exchange did not bring Anna's card to the second server")
        by = second.sql(f"SELECT count(*) FROM people_card WHERE id = '{kid}' AND brought_by IS NOT NULL").strip()
        check(by == "1", "the second server keeps Anna's card, but not on the shelf of the member who brought it", by)

    with step("Vera, on the second only, reads it there"):
        vera.exchange()
        check(_card(vera.sql, kid) == "kept", "Vera's amemo did not read Anna's card from the second server")
        page = vera.get(f"/api/v1/people/{kid}")
        check((page.get("card") or {}).get("about") == "Испытания стекла · s29",
              "Vera's page of Anna does not show the card's «О себе»", page)

    with step("Anna removes her card: gone on both servers and on every computer"):
        anna.post("/api/v1/people/me/remove")
        anna.exchange()
        check(_card(world.server.sql, kid) == "gone", "the first server still keeps Anna's card after «Убрать»")
        boris.team_id = first_crystal
        boris.exchange()
        check(_card(boris.sql, kid) == "gone", "Boris's amemo did not take the revocation from the first server")
        # the next passing on is tomorrow: clear the once-a-day mark in Boris's base
        boris.sql("UPDATE meta SET value = jsonb_set(value, '{servers}', (SELECT coalesce(jsonb_object_agg(k, v - "
                  "'brought_day'), '{}'::jsonb) FROM jsonb_each(value->'servers') AS e(k, v))) "
                  "WHERE key = 'people' AND value ? 'servers'")
        boris.team_id = second_crystal
        boris.exchange()
        check(_card(second.sql, kid) == "gone", "Boris's exchange did not bring the revocation to the second server")
        vera.exchange()
        check(_card(vera.sql, kid) == "gone", "Vera's amemo still keeps Anna's card after it was removed")
        check(_card(anna.sql, kid) == "gone", "Anna's own amemo still shows her card")
