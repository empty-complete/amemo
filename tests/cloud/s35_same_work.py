"""lit-32 (П10.15): A and B keep one list of sources in one cloud crystal. Each has its own card of the same work
(one DOI) and a record citing a file of it. A publishes first; B publishes without a connection, so A's card is not
there yet and the server answers card_exists: B's amemo pairs its card with A's, sends the record again and gets no
refusal. The crystal holds one card of the work, and both records cite it."""
from live import check, step, unique

DOI = "10.5555/s35.same.work"


def card_and_note(member, path: str, text: str) -> tuple[str, str]:
    data = f"# Работа\n\n## Пункт\n\n{text}.\n".encode()
    member.upload(path, data)
    card = member.write("Wind loads on facades", crystal=member.personal, sources=[{"path": path}],
                        bib={"type": "article-journal", "title": "Wind loads on facades", "DOI": DOI,
                             "issued": {"date-parts": [[2020]]}, "abstract": "stays at home"})
    note = member.write(unique("Запись о работе"), crystal=member.personal, sources=[
        {"path": path, "selectors": [{"type": "heading", "value": "Пункт"}], "quote": f"{text}."}])
    return card, note


def publish(member, ref: str) -> dict:
    preview = member.post(f"/api/v1/crystals/{member.team_id}/publish/preview", {"refs": [ref]})
    member.post(f"/api/v1/crystals/{member.team_id}/publish", {"refs": [ref], "digest": preview["digest"]})
    return preview


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    text = unique("Нагрузка на фасад")
    with step("A and B each have their own card of the same work and a record citing it"):
        card_a, note_a = card_and_note(a, "Работы/s35-a.md", text)
        card_b, note_b = card_and_note(b, "Работы/s35-b.md", text)
    with step("A publishes and exchanges; B publishes without a connection: one copy leaves from each"):
        # with a connection the publication asks the server first, meets A's card and wants another look (409)
        b.idle()
        b.wire.offline = True
        try:
            publish(a, note_a)
            a.exchange()
            publish(b, note_b)
        finally:
            b.wire.offline = False
    with step("B exchanges: the server answers card_exists, B pairs its card and sends the record again"):
        b.exchange()
        b.exchange()
        cards = server.sql("SELECT count(DISTINCT k.atom_id) FROM card_key k JOIN atom a ON a.id = k.atom_id "
                           f"WHERE k.kind = 'doi' AND k.value = '{DOI}' AND a.status <> 'deprecated'").strip()
        check(cards == "1", "the crystal does not hold one card of the work", cards)
        refused = b.sql("SELECT count(*) FROM sync_outbox WHERE state = 'rejected'").strip()
        check(refused == "0", "B's unit was refused instead of being sent again", refused)
        check(b.has(note_b) and a.has(note_a), "a record did not arrive")
        editions = server.sql("SELECT count(DISTINCT c.payload->'sources'->0->>'edition') FROM atom_current c "
                              f"WHERE c.atom_id IN ('{note_a[4:]}', '{note_b[4:]}')").strip()
        check(editions == "1", "the two records do not cite one card", editions)
    with step("B's own card stays at home whole"):
        home = b.record(card_b)["payload"]["bib"]
        check(home.get("abstract") == "stays at home", "B's own card lost a home field", home)
    with step("A exchanges: no second card arrives"):
        a.exchange()
        count = a.sql("SELECT count(*) FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE a.crystal = "
                      f"'{a.team_id}' AND c.payload->'bib'->>'DOI' = '{DOI}' AND a.status <> 'deprecated'").strip()
        check(count == "1", "A got a second card of the work", count)
