"""Signatures of texts (net-11): a new record and an edit of a member with a private key are signed, kept on the
server and fit on the computer of another member, and nobody gets a mark.

The first exchange makes the private key of each member by itself and presents the id and the key of the computer.
Each text then leaves with a signature, and the server answers `kept` in the same transaction as the revision. On
Boris's computer Anna's signatures are checked again over his copy: a right signature shows nothing at her name.
"""
from live import check, step


def _local(member, crystal: str, label: str) -> str:
    return member.sql(f"SELECT id FROM atom WHERE crystal = '{crystal}' AND id IN (SELECT atom_id FROM atom_revision "
                      f"WHERE payload->'label'->>'ru' = '{label}')").strip()


def _server_signatures(world, label: str) -> list[str]:
    rows = world.server.sql("SELECT s.role || ':' || coalesce(s.fits::text, 'null') FROM revision_signature s "
                            "JOIN atom_revision r ON r.id = s.revision "
                            f"WHERE r.payload->'label'->>'ru' LIKE '{label}%' ORDER BY r.n")
    return [r for r in rows.split() if r]


def run(world):
    team = world.team("Анна", "Борис")
    anna, boris = team.members
    with step("the first exchange made Anna's private key and presented her id and the key of the computer"):
        anna.exchange()
        me = anna.get("/api/v1/identity")
        check(me["key"]["state"] == "open", "Anna has no private key after the exchange", me)
        features = anna.sql(f"SELECT value FROM meta WHERE key = 'versions_features:{anna.team_id}'")
        check("signatures" in features, "the server does not take signatures", features)
    with step("a new record and an edit of Anna are signed and kept on the server"):
        ref = anna.write("Подпись: точка росы", crystal=anna.team_id)
        anna.exchange()
        anna.edit(ref, 1, "Подпись: точка росы, поправлено")
        anna.exchange()
        kept = _server_signatures(world, "Подпись: точка росы")
        check(len(kept) == 2 and all(k.endswith(":true") for k in kept), "a text of Anna is not signed and kept",
              kept)
        check(not any(k.startswith("none") for k in kept), "the server wrote a row without a signature", kept)
    with step("a record of Boris is signed with his own key"):
        boris.write("Подпись: запись Бориса", crystal=boris.team_id)
        boris.exchange()
        kept = _server_signatures(world, "Подпись: запись Бориса")
        check(len(kept) == 1 and kept[0].endswith(":true"), "the record of Boris is not signed and kept", kept)
        check(boris.count("Подпись: запись Бориса", crystal=boris.team_id) == 1, "the record of Boris is not there")
    with step("Boris's copy checks Anna's signatures itself: they fit, and her name has no mark"):
        boris.exchange()
        fits = boris.sql("SELECT coalesce(s.fits::text, 'null') FROM revision_signature s JOIN atom_revision r "
                         "ON r.id = s.revision WHERE s.signed IS NOT NULL "
                         "AND r.payload->'label'->>'ru' LIKE 'Подпись: точка росы%'")
        check(fits.split() == ["true", "true"], "the signatures do not fit on Boris's computer", fits)
        mine = _local(boris, boris.team_id, "Подпись: точка росы, поправлено")
        view = boris.record(f"atm:{mine}")
        check("check" not in view, "a right signature shows a mark", view.get("check"))
    with step("Anna sees no mark at the record of Boris"):
        anna.exchange()
        theirs = _local(anna, anna.team_id, "Подпись: запись Бориса")
        check("check" not in anna.record(f"atm:{theirs}"), "a right signature of Boris shows a mark")
    world.report.append("- signatures: two texts of Anna and one of Boris kept on the server; they fit on the "
                        "other computer")
