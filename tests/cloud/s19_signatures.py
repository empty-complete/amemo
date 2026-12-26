"""Signatures of texts (net-11): a new record and an edit of a member with a private key are signed, kept on the
server and fit on the computer of another member; a member without a key writes as before and nobody gets a mark.

Anna makes her private key in her own amemo; her first exchange presents her id and the key of the computer. Each of
her texts then leaves with a signature, and the server answers `kept` in the same transaction as the revision. Boris
has no key: his record leaves without a signature, and the server is not told anything else. On Boris's computer
Anna's signatures are checked again over his copy: a right signature shows nothing at her name.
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
    with step("Anna makes her private key; the exchange presents her id and the key of the computer"):
        anna.post("/api/v1/identity/make", {})
        anna.exchange()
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
    with step("Boris without a key writes as before: no signature, nothing refused"):
        boris.write("Подпись: без ключа", crystal=boris.team_id)
        boris.exchange()
        check(_server_signatures(world, "Подпись: без ключа") == [], "a text without a key got a signature")
        check(boris.count("Подпись: без ключа", crystal=boris.team_id) == 1, "the record of Boris is not there")
    with step("Boris's copy checks Anna's signatures itself: they fit, and her name has no mark"):
        boris.exchange()
        fits = boris.sql("SELECT coalesce(fits::text, 'null') FROM revision_signature WHERE signed IS NOT NULL")
        check(fits.split() == ["true", "true"], "the signatures do not fit on Boris's computer", fits)
        mine = _local(boris, boris.team_id, "Подпись: точка росы, поправлено")
        view = boris.record(f"atm:{mine}")
        check("check" not in view, "a right signature shows a mark", view.get("check"))
    with step("Anna sees no mark at the record of Boris"):
        anna.exchange()
        theirs = _local(anna, anna.team_id, "Подпись: без ключа")
        check("check" not in anna.record(f"atm:{theirs}"), "a text without a signature got a mark")
    world.report.append("- signatures: two texts of Anna kept on the server and fit at Boris; Boris without a key "
                        "wrote as before")
