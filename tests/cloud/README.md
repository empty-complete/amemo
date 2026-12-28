# Live cloud check

The team server of [docs/team-server.md](../../docs/team-server.md) started for real in GitHub Actions
(`.github/workflows/cloud.yml`), and members as separate installations of the built wheel. Nothing here is collected
by pytest (no `test_` files): it runs only in that workflow.

- `live.py` — the helpers: `Server` (the documented `docker compose` commands plus `compose.ci.yml`), `Member` (one
  person's own amemo: its venv, database, state folder and port, driven through the routes of the app), `check`,
  `step`, `wait`.
- `sNN_name.py` — one scenario each, run in order by `run.py main` against one server (then the versions `vNN`); a scenario reads what an
  earlier one left in `world.notes`. `uNN_name.py` covers one release in `run.py upgrade`.
- `measure.py` — time and memory of a command (the image build).
- `delay.py` — a slow network for one member: `world.member("vera", delay=300)` puts a CONNECT proxy in front of
  its server (and of its `Wire`) that holds every byte for half of 300 ms each way and passes it on as it comes, so
  a stream keeps flowing. `tests/test_cloud_delay.py` checks it (it is the only file here pytest runs).
- `lNN_name.py` — a load, one job of `cloud-small` each (`run.py load l01`). `live.Light` is the light client for
  loads: a thread, `http.client` and the token of one invitation, no installation of its own.
- `run.py small FIRST-LAST` — the job `cloud-small`: the `release` target built from the wheels of the branch
  (`AMEMO_WHEELS=1`) at 1 GB. It checks that the image says `wheels` and that the base has every migration of the
  checkout, then runs the range. `s01-s09` stop at the first failure. `s10-s29` and `l*` each take their own people
  (`world.team()`), all of them run, and the end names those that failed. `Server.peak()` reads `memory.peak`,
  `anon` and `shmem` of every container every 5 seconds, before every recreation and at the end. A greatest `anon`
  above 800 MiB for the three containers together fails the job.

A scenario is a module with a docstring (its first line is the title in the log) and `run(world)`. Every check has a
plain message: what a person would see go wrong. To add one, copy the nearest scenario, give it the next number and
use `world.member(key, name)` for a new person.

`world.second()` starts a second team server beside the first (`live.SecondServer`, the network of crystals, s28):
its own compose project `amemo-team2`, network, volumes, Caddy authority and domain `CLOUD_SECOND_DOMAIN` on
`CLOUD_SECOND_ADDRESS` (127.0.0.5, a line in `/etc/hosts`); the clients trust both authorities. It is taken down at the
end of the run; its memory is not counted in the limits of the first. s18 loads the database of the first into it (the
server moved) and takes it down at its end, so s28 starts a new one.

`CLOUD_ONLY=s01_connect,s02_publish` runs only those scenarios (they still run in order).

The certificate: `compose.ci.yml` mounts the shipped `deploy/team/Caddyfile` with `local_certs` added to its global
options (`Server.prepare`), so Caddy issues the certificate of the test domain from its own authority; the clients
check it against that root (`SSL_CERT_FILE`).

`s08_bundle_import.py` writes down today's behaviour of importing a bundle into the server and connecting, and
checks only that nothing is lost: it is the state that the record versions design
(`docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md`) will change.

## Released members and servers

`cloud-upgrade` runs two independent jobs on eligible pull requests. Each builds a server from the tag
`v$FROM` and installs `amemo==$FROM` from PyPI into two separate environments. The members use the HTTP
service directly. `FROM=0.1.0a18` runs `u01` with connections made before exchange existed.
`FROM=0.1.0a19` runs `u02` with an exchanging team. Both update the first member, the server, then the
second member. Each job has 25 minutes.

`cloud-versions` runs manually and before release. `run.py versions` starts with a member from PyPI
(`m01`), then runs the large import and server rebuild. `run.py older-server` starts a fresh server from
the same release tag (`o01`). The table gives the expected results. Paths below are under `amemo/` unless
otherwise marked. `a19` means the source at `v0.1.0a19`.

| Step | Expected result | Source |
|---|---|---|
| m01 joins and writes | The administrator allows facts and formulas. Objects need no permission change. A note and a fact arrive from a19. | `team_kinds.py:33,244–273`, `api.py:3030–3062`, a19 `sync.py:2415–2422` |
| m01 receives object and formula | Core 2.2.3 names 2.2.0 in the schema. Both definitions belong to the crystal and a19 reads both records. | `packs.py:410–413`, `ontology/artifact.py:26–30,66–87`, a19 `ontology/artifact.py:241–294`, a19 `sync.py:904–924,1109–1113` |
| m01 and o01 propose | a19 sends and receives proposals. The main text can change independently. | a19 `versions/actions.py:1048–1156`, a19 `versions/view.py:1101–1144`, `versions/view.py:422–435` |
| m01 edits a card | Abstracts typed in a copy stay there. An a19 title edit leaves the server's own abstract and note intact. | a19 `cards.py:278–284,324–345`, a19 `api.py:3959–3993`, `api.py:4713–4723`, `cards.py:457–482` |
| o01 publishes a selection | Preview and publish both return 409 `kind_missing` before any record moves. | `sync.py:4399–4409,4845`, `crystals.py:370–387`, `service/problems.py:105,204–206` |
| o01 edits a server card | The member returns 409 `card_home_old`. The edit stays off the wire and the original text remains. | `sync.py:3266–3275,3293–3317`, `web/src/api/errors.ts:12–20,83–87`, `web/src/i18n/{ru,en}.json:1256` |
| o01 reopens a decision | a19 lacks `reopen`. The member refuses locally. The only permitted HTTP error is the separate GET /needs probe returning 404. | a19 `sync_docs.py:39–41`, `sync_docs.py:40–42,205–210`, `versions/actions.py:1411–1426`, `sync.py:2865,3390–3402` |
| u02 exchanges after each update | The original histories, folder, tag, authors, devices, roles and waiting proposal survive. Each step adds one note. Members receive the updated schema before writing again. | a19 `ontology/exchange.py:94–133`, a19 `sync_docs.py:444–538`, `sql/0033_team.sql:7–29,69–82`, `sync.py:3817–3856` |
| u02 checks program access | Explicit per-crystal rights and priorities survive. A cloud write grant remains writable by programs and read-only for Catalyst. | a19 `catalyst/scope.py:55–68,89–115`, `sql/0096_crystal_rights.sql:43–70` |

An ordinary a19 push names the server's schema digest and generation (a19 `sync.py:2420–2421,2515`).
`A19_PINS` matters when a19 resends a lost version without naming a schema
(`ontology/exchange.py:9–16,25–35,147–154`).

The separate database upgrade check includes every tag from 0.1.0a14 through the package version,
except a tag pointing at HEAD (`tools/upgrade_check.py:29,39–56`). This includes a19 on later commits
even while the package still has the a19 version number.

## Helpers for the scenarios of record versions

- `world.member(key, name, wire=True)` records the member's own traffic with the server (`Member.wire`, a recording
  proxy with its own authority, used by that member only): `wire.mark()`, `wire.requests(since)` — (method, path) of
  what the member's amemo sent, `wire.responses()` for method, path and status without query parameters,
  `wire.contains(text, since=, direction="sent"|"received"|"both")`.
- `Member.calls` — every request of the app's page to the member's amemo, with its answer.
- `Member.questions()` — what waits for the person's answer: open review items by reason, divergences, refused and
  lost records per connected crystal, and whatever `live.QUESTION_PROBES` adds (the versions of a record).
- `Member.own_rows()` and `rows_changed(before, after)` / `check_own_rows_kept(before, after, what)` — every row of
  the person's own crystals (records, revisions, links, sources, file versions) before and after a step: nothing
  lost, nothing changed.
- `versions.py` — the actions of a person on the versions of one record (take, keep, merge, own, send, undo, bulk)
  and `part()`: after every scenario no own row changed without a click, no private marker crossed the wire, and
  the questions each person was asked against the number the check allows (the summary counts only as the last
  step of the connect dialog, where the app opens it).
- `w01_three_computers_random_steps.py` — the random walk, `run.py walk`, one seed per job of `cloud-walk`
  (`CLOUD_WALK_SEEDS`, `CLOUD_WALK_STEPS`). The log prints the steps as `CLOUD_WALK_REPLAY=kind:who:record:pick,…`;
  set it to replay a walk. A failed walk is cut to the shortest list that breaks the same rule and printed so.
