"""Mixed versions, the other side: this client with a server of the older main (CLOUD_OLD_REPO, 4b915f6d).

Comparing and taking work at home; sending says in plain words that the server needs an update and nothing leaves;
nothing is lost."""
from live import HTTPError, check, log, step, unique
from versions import body_lines, edit_note, graph, other, own, part, send_preview, strip, take, write_note


def scenario_older_server(world):
    def run(w):
        n, m = w.member("o1n", "Нестор"), w.member("o1m", "Мария")
        label = unique("Запись на старом сервере")
        with step("older server: an own version of a cloud record works at home"):
            cloud = write_note(m, label, [f"{label}: раз"])
            m.exchange()
            n.exchange()
            mine = own(n, cloud)
            g = graph(n, mine)
            w.expect(g.get("server") == "old", "the screen «Версии» does not say the server is old",
                     {"server": g.get("server"), "versions": g.get("versions")})
        with step("older server: sending is off and refused in plain words; nothing leaves"):
            edit_note(n, mine, lines=[f"{label}: раз", "моя строка"])
            s = strip(n, mine)
            check(s.get("send_off") == "old_server" and not s.get("can", {}).get("send"), "after an edit, sending "
                  "is offered to a server that cannot take proposals", s)
            mark = n.wire.mark()
            preview = send_preview(n, mine)
            check(preview.get("blocked") == "old_server", "the send preview does not say the server is old", preview)
            try:
                n.post(f"/api/v1/records/{mine}/versions/send", {"crystal": n.team_id, "digest": preview["digest"],
                                                                "head": n.record(mine)["revision_id"]})
                check(False, "a version was sent to a server that does not take proposals")
            except HTTPError as e:
                text = str(e.body)
                log(f"refused: {text[:300]}")
                check(e.status == 409 and "old_server" in text and ("update" in text.lower() or "обнов" in text),
                      "the refusal does not say plainly that the server needs an update", e.body)
            check(not n.wire.contains("моя строка", since=mark), "the own text crossed the wire")
        with step("older server: Мария edits the cloud text; Нестор takes it, his line stays a dot"):
            edit_note(m, cloud, lines=[f"{label}: раз от Марии"])
            m.exchange()
            n.exchange()
            w.look(n)
            check((other(n, mine) or {}).get("state") in ("apart_clean", "apart_same", "newer"),
                  "the cloud edit is not seen against my version", strip(n, mine))
            take(n, mine)
            check(body_lines(n, mine) == [f"{label}: раз от Марии"], "«Обновить» did not take the cloud text")
            check(any("моя строка" in str(x) for x in n.sql(
                f"SELECT payload FROM atom_revision WHERE atom_id = '{mine.removeprefix('atm:')}'").splitlines()),
                "my earlier text is gone from the history")
    part(world, "mixed 2", "the new client with an older server", {"*": {"asked": 1, "review": 0}},
         run)


def run(world):
    scenario_older_server(world)
