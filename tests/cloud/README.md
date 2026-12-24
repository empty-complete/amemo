# Live cloud check

The team server of [docs/team-server.md](../../docs/team-server.md) started for real in GitHub Actions
(`.github/workflows/cloud.yml`), and members as separate installations of the built wheel. Nothing here is collected
by pytest (no `test_` files): it runs only in that workflow.

- `live.py` — the helpers: `Server` (the documented `docker compose` commands plus `compose.ci.yml`), `Member` (one
  person's own amemo: its venv, database, state folder and port, driven through the routes of the app), `check`,
  `step`, `wait`.
- `sNN_name.py` — one scenario each, run in order by `run.py main` against one server; a scenario reads what an
  earlier one left in `world.notes`. `uNN_name.py` — the path from the released version, `run.py upgrade`.
- `measure.py` — time and memory of a command (the image build).

A scenario is a module with a docstring (its first line is the title in the log) and `run(world)`. Every check has a
plain message: what a person would see go wrong. To add one, copy the nearest scenario, give it the next number and
use `world.member(key, name)` for a new person.

`CLOUD_ONLY=s01_connect,s02_publish` runs only those scenarios (they still run in order).

The certificate: `compose.ci.yml` mounts the shipped `deploy/team/Caddyfile` with `local_certs` added to its global
options (`Server.prepare`), so Caddy issues the certificate of the test domain from its own authority; the clients
check it against that root (`SSL_CERT_FILE`).

`s08_bundle_import.py` writes down today's behaviour of importing a bundle into the server and connecting, and
checks only that nothing is lost: it is the state that the record versions design
(`docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md`) will change.

## Helpers for the scenarios of record versions

- `world.member(key, name, wire=True)` records the member's own traffic with the server (`Member.wire`, a recording
  proxy with its own authority, used by that member only): `wire.mark()`, `wire.requests(since)` — (method, path) of
  what the member's amemo sent, `wire.contains(text, since=, direction="sent"|"received"|"both")`.
- `Member.calls` — every request of the app's page to the member's amemo, with its answer.
- `Member.questions()` — what waits for the person's answer: open review items by reason, divergences, refused and
  lost records per connected crystal, and whatever `live.QUESTION_PROBES` adds (the versions of a record).
- `Member.own_rows()` and `rows_changed(before, after)` / `check_own_rows_kept(before, after, what)` — every row of
  the person's own crystals (records, revisions, links, sources, file versions) before and after a step: nothing
  lost, nothing changed.
