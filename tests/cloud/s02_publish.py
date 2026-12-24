"""A publishes a personal record with its chain; a personal record that was not published never reaches the server."""
import json
import urllib.request

from live import URL, check, check_own_rows_kept, step, unique


def server_answer(path: str, token: str) -> str:
    req = urllib.request.Request(URL + path, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode()


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    secret = unique("ЛИЧНОЕ-НЕ-ПУБЛИКОВАТЬ")
    chain_head, chain_tail = unique("Публикуемая запись"), unique("Её опора")
    with step("A writes personal records: one to publish with what it refers to, one that stays personal"):
        head, tail = a.write_many(
            [{"target": "atom", "payload": {"kind": "document", "ref": "@head", "label": {"ru": chain_head}}},
             {"target": "atom", "payload": {"kind": "document", "ref": "@tail", "label": {"ru": chain_tail}}}],
            [{"rel": "see_also", "src": "@head", "dst": "@tail"}], a.personal)
        a.write(secret, crystal=a.personal)
    with step("publishing without the chain is refused with a plain reason, with the chain it goes"):
        from live import HTTPError
        preview = a.post(f"/api/v1/crystals/{a.team_id}/publish/preview", {"refs": [head]})
        try:
            # the digest of the preview without the chain: what the person saw; the chain is still refused first
            a.post(f"/api/v1/crystals/{a.team_id}/publish", {"refs": [head], "digest": preview["digest"]})
            refused = None
        except HTTPError as e:
            refused = e
        check(refused is not None and refused.status == 409 and refused.code == "chain_required",
              "publishing a record whose chain stays personal was not refused with chain_required",
              refused and refused.body)
        check(tail in json.dumps(preview), "the publish preview does not name the record the published one "
              "refers to", preview)
        mark = a.wire.mark()
        done = a.post(f"/api/v1/crystals/{a.team_id}/publish", {"refs": [head], "with_links": True,
                                                                     "digest": preview["digest_with_links"]})
        check(set(done["published"]) >= {head, tail}, "publishing with the chain did not take both records", done)
        own, asked = a.own_rows(), a.questions()
        a.exchange()
        b_mark = b.wire.mark()
        b.exchange()
        # the answers come gzip-compressed (Caddy, Accept-Encoding: gzip); the recorder unpacks them before looking
        check(b.wire.packed(since=b_mark) > 0, "no answer of the server to B came gzip-compressed")
        check(b.wire.contains(chain_head, since=b_mark, direction="received"),
              "the published record is not among what B received from the server")
        check_own_rows_kept(own, a.own_rows(), "an exchange after publishing", may_add=False)
        sent = a.wire.requests(mark)
        check(any(m == "POST" and "/sync/" in p for m, p in sent), "the recorder saw no push of A to the server",
              sent)
        check(a.wire.contains(chain_head, since=mark), "the published record did not cross the wire")
        world.report.append(f"- A's exchange after publishing: {len(sent)} requests to the server, questions "
                            f"before {asked['total']}, after {a.questions()['total']}")
        check(b.has(head) and b.has(tail), "B does not have the published record and its chain", [head, tail])
    with step("the personal record is in no answer of the server, not in its database, not on the wire"):
        check(not a.wire.contains(secret, direction="both"), "the text of a personal record that was never "
              "published crossed the wire between A and the server")
        check(secret not in server.dump_text(), "the text of a personal record that was never published is in the "
              "database of the server")
        token = a.sql(f"SELECT token FROM remote WHERE crystal = '{a.team_id}'").strip()
        check(token, "the device of A has no token of the server")
        changes = server_answer("/api/v1/sync/changes?after=0&limit=1000", token)
        found = server_answer("/api/v1/search?q=" + urllib.request.quote(secret.split()[0]) + "&limit=100", token)
        check(secret not in changes and secret not in found, "the server answers with the text of a personal "
              "record that was never published")
        check(b.count(secret) == 0 and not b.sql(
            f"SELECT 1 FROM atom_revision WHERE payload->'label'->>'ru' = '{secret}'").strip(),
              "the personal record of A reached the device of B")
        check(a.count(secret, a.personal) == 1, "the personal record of A is no longer in the personal crystal")
