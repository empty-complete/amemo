"""lit-30a, П10.2 (service): A cites a file of the documents folder, amemo's own check finds the quote, and A
publishes the record. The witness of that check leaves with the record, the server keeps it under the revision and B
gets it; the quote itself never leaves A's computer."""
import hashlib

from live import check, step, unique


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    text = unique("Пункт акта проверен")
    data = f"# Акт\n\n## Пункт\n\n{text}.\n".encode()
    quote = "sha256:" + hashlib.sha256(f"{text}.".encode()).hexdigest()
    path = "Отчёты/сверено.md"
    with step("A cites a file in a personal record; its own check finds the quote; A publishes it"):
        a.upload(path, data)
        ref = a.write(unique("Запись со сверкой"), crystal=a.personal, sources=[
            {"path": path, "selectors": [{"type": "heading", "value": "Пункт"}], "quote": f"{text}."}])
        verdicts = a.sql("SELECT string_agg(DISTINCT verdict, ',') FROM source WHERE quote = "
                         f"'{text}.'").strip()
        check("ok" in verdicts or "moved" in verdicts, "amemo's own check did not find the quote", verdicts)
        preview = a.post(f"/api/v1/crystals/{a.team_id}/publish/preview", {"refs": [ref]})
        a.post(f"/api/v1/crystals/{a.team_id}/publish", {"refs": [ref], "digest": preview["digest"]})
    with step("A exchanges: the server keeps the witness under the revision, with the hash of the quote only"):
        a.exchange()
        kept = server.sql(f"SELECT count(*) FROM source_witness WHERE quote_hash = '{quote}'").strip()
        check(kept == "1", "the server does not keep the witness of A's check", kept)
        leaked = server.sql(f"SELECT count(*) FROM source_witness WHERE signed LIKE '%{text}%'").strip()
        check(leaked == "0", "the quote itself left with the witness", leaked)
    with step("B exchanges and has the witness"):
        b.exchange()
        check(b.has(ref), "B does not have the record", ref)
        got = b.sql(f"SELECT verdict FROM source_witness WHERE quote_hash = '{quote}'").strip()
        check(got in ("ok", "moved", "by_locator"), "the witness did not reach B", got)
