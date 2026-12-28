"""An a19 server and two exchanging a19 members update in turn, with a proposal still waiting."""
import json

from live import check, check_own_rows_kept, rows_changed, step, unique
from mixed import server_card, upgrade_member, upgrade_server
from versions import body_lines, edit_note, graph, own, send, write_note


def records(db):
    """Compare each database with itself. A copy can have its own revision numbers and local ids."""
    rows = db.sql(
        "SELECT a.id, jsonb_build_object('crystal', a.crystal, 'kind', a.kind, 'status', a.status, 'folder', a.folder, "
        "'versions', jsonb_agg(jsonb_build_object('id', r.id, 'n', r.n, 'parents', r.parents, "
        "'review', r.review_state, 'text', r.payload, 'author', c.person, 'name', p.name, 'agent', c.agent) "
        "ORDER BY r.n)) "
        "FROM atom a JOIN atom_revision r ON r.atom_id = a.id JOIN changeset c ON c.id = r.changeset_id "
        "LEFT JOIN person p ON p.uid = c.person GROUP BY a.id")
    return dict(line.split("|", 1) for line in rows.splitlines())


def devices(server):
    rows = server.sql("SELECT m.person, m.role, t.id, t.device FROM member m JOIN access_token t USING (person) "
                      "WHERE m.removed_at IS NULL AND t.revoked_at IS NULL ORDER BY m.person, t.id")
    return [line.split("|", 3) for line in rows.splitlines()]


def check_access(server, people, expected):
    got = devices(server)
    check(len(got) == 2 and got == expected, "the members, roles or devices changed on the server", got)
    for member, role in zip(people, ("admin", "member")):
        remote = member.remote()
        check(remote["role"] == role and remote["member"] == member.uid
              and [member.uid, role, remote["device"]] in [row[:3] for row in got],
              f"{member.name} lost the device or role", remote)
        check(remote["sync"] and remote["state"] == "in_sync" and not remote["error"]
              and not any(remote[k] for k in ("unsent", "rejected", "parked", "lost")),
              f"{member.name} did not finish the exchange", remote)


def grant(member, choices):
    """In a19 one setting covered all programs. A high priority makes even an explicit 'service' a stored row."""
    path = "/api/v1/catalyst/policy"
    policy = member.get(path)
    for crystal, mode in choices.items():
        policy = member.request("PUT", path, {"version": policy["version"], "crystal": crystal,
                                              "mode": mode, "priority": "high"})


def check_grants(member, choices, updated):
    # 0096 keeps the choice for programs. Catalyst could never write in the cloud on a19.
    fields = ("amemo_right(owner, 'codex', crystal), amemo_right(owner, 'catalyst', crystal)" if updated else "mode")
    rows = member.sql(f"SELECT crystal, priority, {fields} FROM catalyst_policy WHERE owner = 'person:{member.key}'")
    got = dict(line.split("|", 1) for line in rows.splitlines())
    for crystal, mode in choices.items():
        catalyst = "read" if crystal == member.team_id and mode == "service" else mode
        wanted = f"high|{mode}|{catalyst}" if updated else f"high|{mode}"
        check(got.get(crystal) == wanted, f"{member.name} lost the choice {wanted} for {crystal}", got)


def waiting(db, ref, item):
    rows = db.sql("SELECT coalesce(origin, id) FROM review_item WHERE reason = 'divergence' AND state = 'queued' "
                  f"AND record_id = '{ref.removeprefix('atm:')}' AND details->>'proposal' = 'true'")
    check(rows.splitlines() == [item], "the proposal stopped waiting or was duplicated", rows)


def run(world):
    server = world.server
    with step("a19: an administrator and a member write in the cloud and in their own crystals"):
        p = world.member("pavel", "Павел", venv="first")
        q = world.member("quinn", "Квинн", venv="second")
        people = (p, q)
        p.connect(world.notes["admin_link"])
        q.connect(server.invite(role="member"))
        home = p.post("/api/v1/crystals", {"name": unique("Свой кристалл")})["id"]
        for member, crystal in ((p, home), (q, q.personal)):
            label = unique(f"Личное {member.name}")
            write_note(member, label, [label], crystal=crystal)
            check(member.count(label, crystal) == 1, "an own note is missing before the upgrade")
        title, folder, tag = unique("Наблюдения"), unique("Съёмка"), "берег"
        cloud = write_note(p, title, ["Начало"], tags=[tag])
        p.exchange()
        p.request("PATCH", f"/api/v1/records/{cloud}/folder", {"folder": folder})
        card, bib = server_card(p)
        q.exchange()
    with step("a19: both edit one note in turn, then Квинн sends an own version and nobody answers"):
        second = ["Начало", "Запись Квинн"]
        final = [*second, "Запись Павла"]
        proposed = [*final, "Предложение Квинн"]
        edit_note(q, cloud, lines=second)
        q.exchange()
        p.exchange()
        check(body_lines(p, cloud) == second, "Павел did not receive the first edit")
        edit_note(p, cloud, lines=final)
        p.exchange()
        q.exchange()
        mine = own(q, cloud)
        edit_note(q, mine, lines=proposed)
        item = send(q, mine)["proposal"]
        p.exchange()
        q.exchange()
        check(item and body_lines(q, mine) == proposed, "the own version was not proposed")
        for member in people:
            check(member.count(title) == member.count(bib["title"]) == 1, "a19 did not receive both records once")
            check(bib.items() <= member.record(card)["payload"]["bib"].items(), "a19 lost fields of the card")
            check(body_lines(member, cloud) == final and tag in member.record(cloud)["payload"]["tags"],
                  "a19 lost the text or tag of the note")
    with step("a19: save each person's choices for programs and take the three histories"):
        choices = {p: {home: "read", p.team_id: "service"}, q: {q.personal: "deny", q.team_id: "deny"}}
        for member in people:
            grant(member, choices[member])
            check_grants(member, choices[member], updated=False)
        access = devices(server)
        check_access(server, people, access)
        private = {m: m.own_rows() for m in people}
        before = {db: records(db) for db in (server, p, q)}
        for db, rows in before.items():
            note = json.loads(rows[cloud.removeprefix("atm:")])
            history = note["versions"]
            check(note["folder"] == folder and [v["author"] for v in history] == [p.uid, q.uid, p.uid, q.uid]
                  and history[-1]["text"]["body"]["ru"].splitlines() == proposed,
                  "the starting history lacks the folder, an author, an edit or the proposal", note)
            waiting(db, cloud, item)
    updated = set()
    for target, writer, reader in ((p, p, q), (server, q, p), (q, p, q)):
        who = "server" if target is server else target.name
        with step(f"update {who}, then {writer.name} writes and {reader.name} receives a new note"):
            if target is server:
                upgrade_server(server)
                applied = server.sql("SELECT name FROM schema_migrations").split()
                check("0096_crystal_rights.sql" in applied, "the server is still on the old schema")
                # First receive the new schema. With unsent edits a19 would stop for the person to decide.
                for member in people:
                    member.exchange()
            else:
                upgrade_member(target)
                updated.add(target)
            label = unique(f"После обновления {who}")
            fresh = write_note(writer, label, [label])
            writer.exchange()
            reader.exchange()
            check_access(server, people, access)
            for member in people:
                check_grants(member, choices[member], member in updated)
                check_own_rows_kept(private[member], member.own_rows(), member.name, may_add=False)
                check(member.count(label) == 1 and body_lines(member, fresh) == [label]
                      and member.record(fresh)["person"]["uid"] == writer.uid,
                      f"{member.name} did not get the new note once with its author")
                check(body_lines(member, cloud) == final and any(
                    node["proposal"] == item for node in graph(member, cloud)["nodes"]),
                    f"{member.name} lost the main text or no longer sees the waiting proposal")
            for db, saved in before.items():
                waiting(db, cloud, item)
                after = records(db)
                key = fresh.removeprefix("atm:")
                check(after.keys() - saved.keys() == {key}, f"expected just one new record after updating {who}")
                versions = json.loads(after[key])["versions"]
                check(len(versions) == 1 and versions[0]["author"] == writer.uid
                      and versions[0]["text"]["body"]["ru"] == label, "the new note has the wrong history", versions)
                diff = rows_changed({"records": saved}, {"records": {k: v for k, v in after.items() if k != key}})
                check(not diff, f"records or authors changed after updating {who}", diff)
                before[db] = after
            world.report.append(f"- updated {who}: a new note exchanged, earlier histories, devices and rights "
                                "kept, one proposal still waiting")
