# Team server

A team server holds one **team crystal** that several people use over the network: in the browser, through
`/mcp` for their agents, and from their own amemo (`amemo remote`). One server is one team crystal; a second team
gets a second instance with its own database and address.

People have one of three roles:

| Action | reader | member | admin |
|--------|:------:|:------:|:-----:|
| read records, search, see the map and history | yes | yes | yes |
| write records and links, move records into folders | — | yes | yes |
| review drafts written by models | — | yes | yes |
| revert a batch of changes | — | own | any |
| invite people, change roles, remove members | — | — | yes |
| record kinds, crystal name and crystals, folder structure, bundle import, updates | — | — | yes |

Catalyst (the keeper chat, its accounts, maintenance passes), dictation, drafts on a device, splits, groups and other
owner-only features of a personal crystal are **off** on a team server for everyone. Members use Catalyst in their own
amemo. Each refused route answers `403 off_in_team` with the reason.

## Requirements

- A VPS with a public IPv4 or IPv6 address, 2 GB of RAM and 20 GB of disk to start with.
- Docker Engine with the Compose plugin.
- A domain name whose A/AAAA record points at the server.
- Ports 80 and 443 open to the internet (Caddy uses 80 for the certificate challenge). Nothing else needs to be
  open: the service and PostgreSQL listen only on the internal Docker network.

## Start

```sh
git clone https://github.com/empty-complete/amemo.git && cd amemo
cp .env.team.example .env.team
$EDITOR .env.team                       # AMEMO_DOMAIN and AMEMO_PG_PASSWORD (openssl rand -hex 24)
docker compose -f docker-compose.team.yml --env-file .env.team build
docker compose -f docker-compose.team.yml --env-file .env.team run --rm amemo sh -c "amemo init && amemo team init"
docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
```

`amemo team init` turns on team mode and prints the **first administrator invitation** once: a code and a link
`https://<domain>/join#<code>`. Keep it private; it is valid for 7 days (`--days N`) and works once. Running
`amemo team init` again prints the state and makes no new invitation while an administrator exists or an
administrator invitation is still waiting. Team mode never switches off.

The service refuses to start on the network before team mode is on, and refuses to start in team mode unless
`AMEMO_PUBLIC_URL` is an `https://` address. Behind Caddy the compose file sets `AMEMO_PUBLIC_URL` from
`AMEMO_DOMAIN`, `AMEMO_TRUSTED_PROXIES` to Caddy's address (the client address of a request is read from
`X-Forwarded-For` only when the request comes from that address) and the `Host` and `Origin` checks follow
`AMEMO_PUBLIC_URL`.

The sample `.env.team.example` leaves `AMEMO_PG_PASSWORD` empty on purpose: compose refuses to start until it is
set, and the service refuses to start in team mode on the network with a sample or default database password
(`change-me`, `amemo`, `postgres`, `password`, `secret`).

If an older amemo service used a tokens file (`AMEMO_TOKENS`), it is not read once team mode is on; the service says
so in its log when it starts. A service that was already running when `amemo team init` ran notices it within a
second and then answers `503 team_restart` until it is restarted; in that second the old tokens still work.

### Client addresses behind Docker

Rate limits and the access log use the client address that Caddy puts into `X-Forwarded-For`; the service believes
that header only from Caddy's address (`AMEMO_TRUSTED_PROXIES`). With Docker's default userland proxy, connections
that reach the published ports over IPv6 (and some IPv4 setups) arrive at Caddy from the Docker bridge gateway, so
every such client shares one address: one client's failed sign-ins then count against all of them (a valid token
is never blocked, but refused joins and failed sign-ins are). After the first start, sign in with a wrong token once
and check `amemo team log`: the `sign_in_refused` row must show your real address. If it shows `172.30.0.1` or
another private address, set `"userland-proxy": false` (and enable IPv6 if the server has it) in
`/etc/docker/daemon.json` and restart Docker. Caddy drops a client's own `Forwarded` and `X-Real-IP` headers; the
service does not read them.

## First administrator

Open the link from `amemo team init` in a browser, or accept it from your own amemo so that the server knows you by
the same person id as your other crystals:

```sh
amemo remote add https://team.example.org          # asks for the code without echo; or: ... < code.txt
```

Passing the code as an argument also works (`amemo remote add <address> <code>`), but then it lands in the shell
history and, while the command runs, in the process list that other local users can read.

From the browser you enter a name; the server issues a person id and shows it. Run
`amemo identity adopt <id>` in your own amemo later to use the same id there.

## Invitations

Administrators invite people through the API (`POST /api/v1/team/invitations` with `{"role": "member"}`; the
answer carries the code and the link once) or on the server:

```sh
docker compose -f docker-compose.team.yml exec amemo amemo team invite --role member        # or reader, admin
docker compose -f docker-compose.team.yml exec amemo amemo team members
docker compose -f docker-compose.team.yml exec amemo amemo team role <uid> reader
docker compose -f docker-compose.team.yml exec amemo amemo team remove <uid>
docker compose -f docker-compose.team.yml exec amemo amemo team log
```

- An invitation code is 256 random bits, is shown once, works once and expires (7 days by default, at most 30).
  Only its SHA-256 hash is stored.
- A wrong, unknown, expired or used code gets the same answer. Refused joins (10 per 10 minutes) and failed sign-ins
  (10 per 5 minutes) are limited per client address, IPv6 per /64 (`429` with `Retry-After`); successful joins and
  valid tokens are never limited.
- An invitation works only while its creator may still issue it: removing a member, or demoting an administrator,
  expires the unused invitations they created (a demoted administrator keeps invitations of their own devices), and
  each join checks the creator again.
- A person id that is already known in this crystal cannot join with an ordinary invitation. **A second device of a
  member** joins with a *device invitation*: the member creates one for themselves with a signed-in device
  (`POST /api/v1/team/invitations` with `{"member": "<their uid>"}`), or an administrator creates one for a member
  who lost every device (`amemo team invite --member <uid>`). A device invitation keeps the member's role and expires
  in 24 hours by default. An administrator's device invitation for someone else is written to the access log and
  shows up in that member's own device list.
- A removed member loses access at once: all their tokens are revoked. Their records stay, with their name. The last
  administrator cannot be removed or demoted.

Each device gets its own token (`amt_…`, 256 random bits, shown once; only its hash is stored). A member lists and
revokes their own devices (`GET`/`DELETE /api/v1/team/tokens`); an administrator sees and revokes any. Revocation,
removal and role changes apply to the next request: tokens are checked against the database on every request.

A member's agents use the same token with the header `X-Amemo-Agent: model:<name>` (`/mcp` always runs as a model;
without the header it is `model:member.<member's name>`, a name no other member's model gets). Their batches record
both the model and the member, and stay drafts until a person reviews them. The names `model:amemo-…` (the program)
and `model:member.…` cannot be sent in the header. A reader's token cannot write through HTTP or MCP. Two members
whose agents send the same explicit name (for example `model:claude`) share that agent's task and review claims.

Folders: members move records into existing folders; only an administrator creates, renames or deletes folders,
including by moving a record into a path that does not exist yet.

### What the roles do not protect against

- The token belongs to the person. An agent that holds it can leave out `X-Amemo-Agent` on HTTP and act as the
  person: its writes are then not drafts, and with an administrator's token it reaches administrator routes. Give
  agents a token only on a device you trust with your own access.
- An administrator can create a device invitation for any member and join as that member. This is the recovery path
  for a member who lost every device; it is written to the access log and shows in the member's own device list,
  but the member is not notified.
- Members write to every record. Besides reverting their own batches, a member can edit another member's record or
  queue it for review and refute it; the history keeps every step.
- The person id is not secret. A newcomer can claim the id of a person who is not yet in this crystal: there is no
  proof of possession, and the first to join with an id holds it here.

## Backups

```sh
docker compose -f docker-compose.team.yml exec amemo amemo backup create
docker compose -f docker-compose.team.yml exec amemo amemo backup list
```

Backups go to the `amemo-team-backups` volume; copy them off the server (for example with `docker run --rm -v
amemo-team-backups:/b alpine tar c /b`). A backup contains the whole crystal and the access tables (members,
invitations, device tokens as SHA-256 hashes only, the access log).

**Restoring a backup revokes every device token and expires every unused invitation.** A copy holds the token
hashes of its moment, so a token revoked after the copy was made (a lost laptop, a removed member) would otherwise
come back.

**Members and roles come back as they were when the copy was made**, and the access log of the time after the copy
is gone. A member removed or an administrator demoted after the copy is active again. `amemo backup restore` prints
the members with their roles and the time of the copy: compare them with your own records, run `amemo team remove`
or `amemo team role` for anyone removed or demoted since, and only then create a device invitation for each member
(`amemo team invite --member <uid>`), or an administrator invitation (`amemo team invite --role admin`), and send them
out again.

## Updating

```sh
git pull
docker compose -f docker-compose.team.yml --env-file .env.team build
docker compose -f docker-compose.team.yml exec amemo amemo backup create
docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
```

The service applies database migrations when it starts. The image does not update itself.

## What is logged

- **The service log** (`docker compose logs amemo`): start-up, warnings, errors, and uvicorn's request lines (method,
  path, status, client address). Tokens, invitation codes and the `Authorization` header are never written to it.
  Request paths of the API carry no secrets: an invitation code travels in the URL fragment (never sent to the
  server) and in the body of `POST /api/v1/join`.
- **The access log** (`access_log` table; `amemo team log`, `GET /api/v1/team/log` for administrators): team init,
  invitations created and deleted (with role or member, never the code), joins and refused joins with the client
  address, token revocations, role changes, removals, refused sign-ins with the client address and the route. Rows
  are never changed. Refusals are summarised: at most one row per client address (IPv6 per /64) and action in ten
  minutes, and at most ten refusal rows a minute in all; each row carries how many refusals were only counted
  before it (`suppressed_before`). Refusal rows older than 30 days, or beyond the newest 20 000, are deleted by the
  service; rows about joins, invitations, tokens, roles and removals are never deleted.
- **Caddy** keeps no access log (no `log` directive in `deploy/team/Caddyfile`); it logs certificate events.
- **The query log** (`AMEMO_QUERY_LOG`, on by default) records explicit searches: the query text without private
  spans, the agent, counts and timing.
