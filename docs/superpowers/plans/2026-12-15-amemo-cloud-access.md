# amemo · Cloud chat access: OAuth for the MCP service (plan)

Spec: `docs/superpowers/specs/2026-12-15-amemo-connections-and-cloud-access-design.md`, part 3 and items 4–5 of the
evening change of 15 December. Parts 1–2 (the «Подключения» screen, installers) are on `feat/connections`. This
branch adds the OAuth sign-in, the cloud listener, the manual public address with its check, and a minimal
settings section. The one-button tunnel waits for the owner's choice (section 6). The team-server relay is a later,
separate PR (section 7).

## 1. Research (read on 2026-12-15)

### 1.1 MCP authorization, version 2026-07-28 (current)

The versioning page names `2026-07-28` as current: <https://modelcontextprotocol.io/specification/versioning>.
Pages: [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization),
[server discovery](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery),
[client registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration),
[security considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations),
[security best practices](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices).

- MCP servers MUST implement Protected Resource Metadata (RFC 9728). Discovery: `resource_metadata` in
  `WWW-Authenticate` on 401, or the well-known URI. Clients try `/.well-known/oauth-protected-resource/mcp` first,
  then `/.well-known/oauth-protected-resource`. `authorization_servers` MUST name at least one server.
- 401 header: `Bearer resource_metadata="…", scope="…"`; invalid or expired tokens MUST get 401. Insufficient scope:
  SHOULD be 403 with `error="insufficient_scope"`.
- Authorization servers MUST publish RFC 8414 or OpenID discovery. Issuer without a path: clients try
  `/.well-known/oauth-authorization-server`, then `/.well-known/openid-configuration`. The `issuer` MUST equal the
  issuer used to build the URL. Without `code_challenge_methods_supported` clients MUST refuse.
- Client registration order for clients: pre-registered, then Client ID Metadata Documents (CIMD) if
  `client_id_metadata_document_supported`, then Dynamic Client Registration (DCR) if `registration_endpoint`. CIMD:
  servers SHOULD support; the fetched `client_id` MUST equal the URL; redirect URIs MUST be validated; SSRF must be
  considered. DCR is deprecated in 2026-07-28 (MAY).
- PKCE: clients MUST use S256. The RFC 8707 `resource` parameter MUST be sent in authorize and token requests. The
  MCP server MUST reject tokens not issued for it (audience) and MUST NOT pass tokens through.
- All authorization endpoints MUST be HTTPS; redirect URIs MUST be `localhost` or HTTPS; exact redirect match is
  MUST. Authorization servers SHOULD send `iss` (RFC 9207) and then MUST advertise
  `authorization_response_iss_parameter_supported`. Public clients: refresh tokens MUST rotate. Access tokens
  SHOULD be short-lived (no number given).
- Consent page MUST name the client, show scopes and the redirect URI host, use CSRF protection and forbid framing.

### 1.2 Claude custom connectors

Pages: <https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp>,
<https://claude.com/docs/connectors/building/authentication>, <https://claude.com/docs/connectors/building>,
<https://claude.com/docs/connectors/building/troubleshooting.md>. The older article 11503834 now answers 404.

- Auth: OAuth, a static header, or none. OAuth per MCP 2025-03-26, 2025-06-18 and 2025-11-25.
- Registration: the dialog offers «Claude's OAuth client (CIMD)», «Automatic registration (DCR)» or «Your own OAuth
  client». Claude uses CIMD only when the server advertises `client_id_metadata_document_supported: true` and
  `none` in `token_endpoint_auth_methods_supported`; otherwise DCR. The hosted CIMD URL for claude.ai is not
  published.
- Callback for claude.ai, Desktop, mobile and Cowork: `https://claude.ai/api/mcp/auth_callback`.
- PKCE S256 always; `resource` = canonical server URL with path, no trailing slash. Scopes: from the 401 header,
  else `scopes_supported`; adds `offline_access` when the server metadata lists it.
- Refresh: on 401 and up to 5 minutes before expiry; dead refresh tokens must get `invalid_grant`.
- Network: requests come from Anthropic's cloud; public HTTPS on port 443 only; IPv4 only. Timeouts: 10 s for
  discovery, registration and token; 30 s for refresh. Free plan: one custom connector.

### 1.3 ChatGPT custom MCP servers

Pages: <https://developers.openai.com/apps-sdk/build/auth>, <https://developers.openai.com/apps-sdk/deploy/connect-chatgpt>,
<https://developers.openai.com/api/docs/guides/developer-mode>,
<https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta>.

- Needs protected resource metadata (`resource`, `authorization_servers`), authorization server metadata at
  `/.well-known/oauth-authorization-server` or `/.well-known/openid-configuration` with
  `code_challenge_methods_supported` including `S256`. Sends `resource` in authorize and token requests.
- Registration: CIMD preferred (client id `https://chatgpt.com/oauth/client.json` or
  `https://chatgpt.com/oauth/{callback_id}/client.json`, auth `none` or `private_key_jwt`); DCR also used.
- Redirect: `https://chatgpt.com/connector_platform_oauth_redirect` when the server meets RFC 9207 (sends `iss`),
  else `https://chatgpt.com/connector/oauth/{callback_id}`.
- Refresh tokens: request `offline_access`; the server must list it in `scopes_supported`.
- Write actions need confirmation by default; tools with `readOnlyHint` are read actions.
- Custom MCP servers: Business, Enterprise and Edu on the web (admins create). Plus and Pro are not named.

### 1.4 What amemo does for both

| Piece | Claude | ChatGPT | amemo |
|---|---|---|---|
| Protected resource metadata | yes | yes | both well-known paths and `resource_metadata` in 401 |
| AS metadata | RFC 8414 | RFC 8414 or OIDC | RFC 8414 at the root issuer |
| Registration | CIMD (needs `none`) or DCR | CIMD preferred, DCR | both; public clients only (`none`) |
| Redirect | `https://claude.ai/api/mcp/auth_callback` | `https://chatgpt.com/connector_platform_oauth_redirect` | any registered HTTPS or loopback URI, exact match |
| `iss` in response | — | required for the stable redirect | always sent, advertised |
| Refresh | uses it | needs `offline_access` listed | always issued; `offline_access` listed |
| PKCE | S256 | S256 | S256 only, required |

## 2. Design

### 2.1 Where a cloud request comes from

A tunnel runs on the same computer, so its requests reach amemo from `127.0.0.1`. The peer address cannot tell a
tunnel from a local program, and headers a proxy sets cannot be trusted. So amemo opens a second listener,
**the cloud port** (`AMEMO_CLOUD_PORT`, default port + 1 = 8768, `off` disables it), bound to `127.0.0.1` only. The
tunnel points at it. The guard decides by the local socket the connection arrived on (`scope["server"]`, set by
uvicorn from `getsockname()`), never by a header:

- a request on the cloud port is always a cloud request;
- with cloud access on, a request on the main port that carries forwarding headers (`Forwarded`,
  `X-Forwarded-*`, `CF-Connecting-IP`, `Tailscale-*`, …) or names the public host in `Host` is also treated as a
  cloud request. Headers can only make a request stricter, never local.

A cloud request never gets the person's cookie, never counts as the person, and reaches only the OAuth endpoints
and `/mcp` with a bearer token. Everything else on the cloud port is 404.

Cloud access is available only on a personal local service: loopback host, no `AMEMO_TOKENS`, no team mode. On a
team server the setting cannot be turned on and every OAuth route is refused (owner's correction: the only entry
point is the local amemo).

### 2.2 The setting

Table `cloud_access` (one row): `enabled` (default false), `public_url` (`https://host` only), `instance` (random
id for the address check), the last check. While off, the OAuth routes answer 404 on every port and the cloud port
answers 404 to everything. Turning it on, changing the address and every grant decision are person-only actions
(`session.person_only`).

### 2.3 OAuth server (amemo/oauth.py, amemo/service/http_cloud.py)

Endpoints (on the cloud port, under the public address):

- `GET /.well-known/oauth-protected-resource[/mcp]` — `resource = <public>/mcp`, `authorization_servers =
  [<public>]`, `scopes_supported = [amemo.read, amemo.write]`.
- `GET /.well-known/oauth-authorization-server` — issuer `<public>`, endpoints, `S256`, `none`,
  `client_id_metadata_document_supported`, `authorization_response_iss_parameter_supported`, scopes with
  `offline_access`.
- `POST /oauth/register` — DCR (RFC 7591), public clients only; the answer says `token_endpoint_auth_method:
  none`.
- `GET /oauth/authorize` — checks the client and the exact redirect URI first; if either fails, an error page and
  no redirect. Then PKCE S256, `response_type=code`, `resource`. Creates a waiting request and shows a page with a
  short confirmation code. The page refreshes itself.
- `GET /oauth/authorize/wait?request=…` — waiting: the same page; approved: one code, 303 to the redirect URI with
  `code`, `state`, `iss`; denied: `error=access_denied`.
- `POST /oauth/token` — `authorization_code` (code, verifier, redirect URI, client, resource) and `refresh_token`
  (rotation; a reused refresh token or code revokes the whole grant).
- `POST /oauth/revoke` — RFC 7009.

Consent: the browser that opened the authorize page is not trusted (it is on the internet side). The person
approves in the amemo app on the computer: «Настройки → Облачные чаты» lists the waiting request with the client
name, the redirect host, where it came from, the scopes and the same short code. Approve (read, or read and write)
or deny — person-only (`POST /api/v1/cloud-access/requests/{id}`).

Grant scope is read or read-and-write over the crystals the person leaves ticked (sections 8 and 11).

Tokens: random 256-bit secrets with prefixes `amo_` (access), `amor_` (refresh), `amoc_` (code), `amow_`
(waiting page); only sha256 in the database. Access token: 1 hour. Refresh token: 30 days, rotates on every use. Code: 5 minutes, single use.
Waiting request: 10 minutes. Each token belongs to a grant; revoking the grant (button «Отозвать», reuse
detection) ends every token at once, checked on every request.

Agent: `model:cloud-<client name slug>` (for example `model:cloud-claude`). The prefix keeps a cloud client from
writing as a local agent name. Records go through the same check and queue as any model's records.

### 2.4 Scopes and the MCP tool layer

`amemo.read` and `amemo.write`; the challenge of a 401 names both (section 11). The decision is made in
`mcp._Server.call_tool` before any tool runs (`access.cloud_tool_refusal`), and `can_write` is false for a read-only
grant as a second line.

| Tool | Cloud access |
|---|---|
| amemo_search, amemo_similar, amemo_timeline, amemo_get, amemo_card, amemo_browse, amemo_explore, amemo_explorer_view, amemo_graph_roles, amemo_graph_bridge, amemo_vocab, amemo_object_status, amemo_tasks, amemo_news | read (`amemo.read`) |
| amemo_submit, amemo_helpful, amemo_move, amemo_mark_object, amemo_review_claim, amemo_review_release, amemo_review_resolve, amemo_task_claim, amemo_task_release, amemo_task_done, amemo_task_cancel | **write** (`amemo.write`) |
| amemo_link_propose, amemo_link_review_claim, amemo_link_review_resolve, amemo_link_review_release, amemo_link_changes, amemo_enrich_propose, amemo_enrich_queue, amemo_enrich_review, amemo_keeper_note, amemo_hook | never (maintenance runs, Каталист, local files) |

The list follows `access.TOOLS` (reader → read, member → write, the rest off); a test keeps them in step.

### 2.5 Limits and logs

Behind a tunnel every peer is `127.0.0.1`, so limits are per endpoint, not per address: register 10 per 10
minutes, authorize 30 per minute, wait page 240 per minute, token 60 per minute, wrong bearer tokens 30 per 5
minutes (a valid token is checked first and never blocked), at most 20 waiting requests. 429 with `Retry-After`.
Secrets never go to a log line or an error text: tokens and codes are not in any URL amemo logs (they travel in
the POST body or the `Location` header), and problem details never echo them.

### 2.6 CIMD fetch

`client_id` that is an `https://` URL with a path: amemo fetches it (no redirects, 5 s, 64 KiB, JSON), only if every
address of the host is a global address, and caches it for 24 hours. Known limit: the address is resolved twice
(check and connect), so DNS rebinding between them is possible; the fetch reads only the answer, sends no secrets,
and the answer must still be a valid client document whose `client_id` equals the URL.

### 2.7 Public address and its check

`PUT /api/v1/cloud-access/address` stores `https://host` (no path, port 443 — Claude accepts only 443). `POST
/api/v1/cloud-access/check` fetches `<public>/oauth/instance` and compares it with this service's `instance`: success means
this very service answers at that address. The settings section then shows the connector address `<public>/mcp`
to paste into Claude and ChatGPT.

### 2.8 UI (minimal; joins the «Подключения» screen later)

«Настройки → Облачные чаты»: switch (off by default, one sentence on what it opens), public address field with
«Проверить», connector address with copy, waiting requests («Посмотреть» opens the window with the rights, section 13),
granted access (client, granted, last used, what it lacks, «Кристаллы», «Отозвать»), the note that the chat works only
while the computer and amemo are on. Both themes, phone width, HeroUI.

### 2.9 API for the wizard (agreed with the coordinator for `feat/connections`)

- `GET /api/v1/cloud-access` → 200 `{enabled, state, address, connector_url, action_url, detail, grants}`;
  `state` is `off | starting | needs_sign_in | needs_approval | on | error`. 404 — no cloud access on this service
  (team server, shared-token service, non-loopback address): the wizard hides the step.
- `POST /api/v1/cloud-access/start`, `POST /api/v1/cloud-access/stop` — person-only, return the same body; start is
  idempotent and checks the address.
- `needs_sign_in` / `needs_approval`: open `action_url` (Tailscale login, then the one-time Funnel approval) and
  poll `GET`. They come with the Tailscale helper (next PR); with a manual address the states are `off`, `on`,
  `error`.
- Also: `PUT …/address`, `POST …/check`, `GET …/requests`, `POST …/requests/{id}`, `GET …/grants`,
  `PATCH …/grants/{id}` (writing and crystals), `DELETE …/grants/{id}`.

## 3. Tasks

1. Migration `0044_cloud_access.sql` (tables `cloud_access`, `oauth_client`, `oauth_request`, `oauth_grant`,
   `oauth_token`; hashes only); pinned list in `tests/test_db.py`; `sync_schema.TABLES` local.
2. `amemo/oauth.py`: registration, CIMD, requests, decisions, codes, tokens, rotation, reuse, revocation, pruning.
3. `amemo/service/http_cloud.py`: well-known, OAuth endpoints, consent pages, management API.
4. `session.Guard`: cloud request detection, cloud routing, bearer check, rate limits.
5. `mcp`: cloud tool refusal; agent fixed by the grant.
6. `server.serve`: the cloud listener; `Settings.cloud_port`.
7. `access.HTTP` rows (off on a team server), `access.CLOUD_TOOLS`.
8. OpenAPI paths for `/cloud…`, `schema.d.ts`, settings section, i18n.
9. Tests (CI only): full flow with a sample client, no token without approval, read-only cannot write, revoked
   token fails, code and refresh reuse rejected and revoke the grant, foreign redirect rejected without redirect,
   OAuth routes silent when off, forged «local» headers on the main port require sign-in, cloud port never gets
   the person, rate limits.

## 4. Not verified here

Real Claude and ChatGPT accounts were not used. Not verified: that Claude's and ChatGPT's CIMD documents pass
amemo's checks; ChatGPT's DCR request body; which plans let the owner add the connector; how each tunnel passes
`Host` and forwarding headers (this does not affect safety: the cloud port decides).

## 5. Joining with `feat/connections`

The «Облачные чаты» row of the Подключения screen should take its state from `GET /api/v1/cloud` and open this
section. The status bar icon when cloud access is on (spec 3.3) is left for that join.

## 6. Tunnel (waiting for the owner)

No tunnel gives a stable HTTPS address without an account, a domain or a command line (checked 2026-12-15):

- Cloudflare Quick Tunnel — no account, but a new address on every start, «for testing and development», no SSE:
  <https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/>.
- Tailscale Funnel — stable `https://<machine>.<tailnet>.ts.net`, free on all plans, beta, needs a Tailscale
  account: <https://tailscale.com/kb/1223/funnel>, <https://tailscale.com/kb/1311/tailscale-funnel>. Client
  BSD-3-Clause (Windows GUI closed).
- Cloudflare named tunnel — stable, free, needs an account and a domain on Cloudflare:
  <https://developers.cloudflare.com/tunnel/>. cloudflared is Apache-2.0.
- ngrok — free account gets one fixed `*.ngrok-free.app` domain; closed-source agent whose terms forbid
  redistribution to people without their own account; browser warning page on free plan:
  <https://ngrok.com/docs/pricing-limits/free-plan-limits>, <https://ngrok.com/tos>.
- localtunnel, Serveo, localhost.run, Pinggy — no stable address without an account or payment.

The two documented manual options in the settings section: **Tailscale Funnel** (`tailscale funnel --bg 8768`)
and **Cloudflare named tunnel** (published application → `http://127.0.0.1:8768`). Both point at the cloud port.

**Owner's decision (15 December, wizard):** Tailscale Funnel, hidden, accept/skip only. Checked 2026-12-15:
tsnet (<https://pkg.go.dev/tailscale.com/tsnet>, BSD-3-Clause) runs a userspace node without admin rights and
without the system client, has `ListenFunnel(..., FunnelOnly())`, prints a login URL, keeps its own state folder and
leaves an existing Tailscale untouched. Funnel is off by default per tailnet (HTTPS certificates and the `funnel`
policy attribute; a one-time web approval), and HTTPS puts machine and tailnet names in public Certificate
Transparency logs, so the node name is neutral. Terms (<https://tailscale.com/terms>) allow personal and internal
business use; the free Personal plan is «only suitable for non-commercial use» (pricing FAQ). The helper is a small
Go program cross-built in CI and shipped with checksums and the BSD-3 notice; its state lives in amemo's data
folder. That is the **next PR**, behind the API in 2.9.

## 7. Team server relay (later PR)

Owner allows it as an optional setting; default stays local. The connected team server keeps a public HTTPS
address and forwards chat requests over an outbound connection from the computer; sign-in and rights stay in the
local amemo. Own plan section and own security review.

## 8. After the security review (review-202)

- **Consent identity (P2-4).** A request is shown by its redirect host, which is what decides where the code goes.
  The name a client gives itself is shown as «называет себя …», and a name that looks like Claude or ChatGPT on a
  host that is not theirs (`oauth.KNOWN_HOSTS`) is marked «имя не проверено». Approving needs the code from the
  chat's sign-in page: the app never shows it, so a request the person did not start cannot be approved by a click.
  Five wrong codes decline the request. The author of the grant's records is `model:cloud-<host>-<grant>`.
- **Known limit, unchanged:** any program running as the person on this computer can get the person's cookie
  with one request (session.py docstring). Such a program could approve its own sign-in if it can also read the
  sign-in page. An OS-level confirmation would close it; it is not built.
- **Crystals (P1-1).** A grant names its crystals (`oauth_grant.crystals`); the consent row lists them all
  ticked (section 11) and team crystals marked «в нём записи других людей». Every cloud MCP call goes through
  `amemo/cloud_scope.py`: arguments may name only granted crystals and records; answers lose every element that
  names a record outside the grant or a private record, mentions in text become `atm:hidden`, and an answer that
  still names something outside is refused (`outside_grant`). Cloud tools are an explicit list
  (`access.CLOUD_TOOLS`): read — search, similar, timeline, get, card, browse, explore, explorer_view, graph_roles,
  graph_bridge (without totals), vocab, news; write — submit, helpful, move. Never: review queue, file intake,
  tasks and object status (local files), hook, maintenance, Каталист. No MCP tool is person-only today; any such
  action would be off for cloud by the same list.
- **Proxied requests (P2-1).** On a personal service, forwarding headers or the public host on the main port are
  never local: cloud path when access is on, otherwise 403 `forwarded_request` naming the header (this also answers
  the P3 note about a browser extension that adds `X-Forwarded-For`).
- **Client documents (P2-2).** Read outside any DB connection, total deadline 8 s, two at a time, failures cached
  5 minutes, waiting cap checked first.
- **Backups (P2-3).** Tokens and codes are never dumped; restore revokes every grant and turns access off.
- **P3.** Limits keyed by client; expired genuine token → 401; 3 waiting sign-ins per client; refresh retry within
  30 s replaces a lost pair; refresh needs `client_id`; a fresh registration gets error pages, not redirects; the
  cloud port stays held after «off»; Origin is not checked on cloud routes (no cookies there).

## 9. After the recheck (review-202-recheck)

- **Consent (N7, owner's decision: both cheap steps).**
  - *Connect window.* A sign-in reaches the waiting list only while the person has a «Подключить чат» window open
    in the app (10 minutes, closed by the first approval). Outside it the sign-in page says in one sentence to start
    the sign-in in amemo, «Настройки → Приложения». The connector URL stays stable; there is no secret path.
  - *Reversed code.* «Пустить» in the app answers with the code, shown with «Никому не сообщайте этот код»; the code
    is typed on the browser sign-in page that holds the request's handle, and only then the grant exists. Five
    wrong codes decline the request. The app shows the request's age, and a request older than 2 minutes cannot be
    approved.
  - *Known limits.* A local program with a shell can mint the person cookie, open the window, start its own
    sign-in and approve it. A person who reads the code out to someone still hands over access. An OS-level
    confirmation would close the first; it is deferred.
- **Visibility (N1, N2, N4).** `amemo/visibility.py`: for every cloud call, `records.resolve`, the search channels
  (lexical and vector, before ranking and limit) and the duplicate check's candidates see only the grant's crystals
  without private records. A hidden record answers exactly like a missing one. Every cloud error passes a strict
  filter. Graph roles need a grant over every crystal. Agent-added kinds show only when the grant's crystals use
  them.
- **Registry (N3).** Every announced tool, resource and prompt has a written cloud decision: `CLOUD_TOOLS`,
  `CLOUD_RESOURCES` or `CLOUD_NEVER`. The canary test calls every cloud tool with probes and hidden refs.
- **N5–N9.** Error redirects only for clients with an active grant; a global registration ceiling; only failed token
  calls count per client; the fetch deadline covers headers; a replaced refresh pair is kept as superseded, and its
  later use revokes the chain.
- **N10.** Migration 0044 was edited before release: a database that applied an earlier 0044 of this branch must be
  recreated.

## 10. SQL audit for cloud calls (third check, NEW-1)

Every SQL statement that selects or changes `atom`, `atom_revision`/`atom_current`, entity aliases or `link` rows by
id and that the 15 tools in `access.CLOUD_TOOLS` can reach. Lines are as of this commit. Method: a scan of every SQL
string (plain and f-string) in the modules those tools call (`api`, `records`, `check/*`, `search`, `recipes`,
`lookup`, `profile`, `news`, `folders`, `usefulness`, `duplicates`, `sync`, `authorship`, `service/mcp_explorer`),
then a reading of each function that holds one. Classes:

- **V — applies visibility.** The statement carries `visibility.sql(...)` (or goes through a function that does), so a
  record outside the grant or a private record is not found. These are the entry points: every id or text that comes
  from the caller is looked up here first.
- **R — keyed by an id that already passed a V lookup.** The input record is visible; the statement reads or writes
  only that record (status, folder, revisions, its own projections).
- **O — expands to other records; the answer is filtered.** The statement reads neighbours (links, about, parents,
  merge family, labels of other ends). A neighbour may be hidden; `cloud_scope.clean` drops every element whose
  identity names it and masks mentions in text, and a strict clean covers errors. Nothing here writes.
- **W — writes only the caller's own rows.** New records in a granted crystal, the new changeset, links whose both ends
  passed V, projections of those rows, the caller's own retrieval and usefulness rows.
- **N — not reachable from the 15 cloud tools.**

| Where | What | Class / why |
|---|---|---|
| `records.resolve` 316, 318 | id or key of a ref → atom | **V** |
| `search._lexical_channel` 374–388 (via `_crystal_condition`) | code exact/prefix, full text | **V** (before ranking and limit) |
| `search._vector` 550 (via `_crystal_condition`) | vector channel | **V** |
| `search._code_fuzzy` 447 | candidate codes | **V** (NEW-5) |
| `check/level1.existing` 259 | edited `record_id` exists | **V** (NEW-1) |
| `records.commit` 780 | edited `record_id` exists | **V** (NEW-1) |
| `check/level4` text channel 54–60, `duplicates.candidates` 50–55 | duplicate candidates | **V** (N2) |
| `recipes._role_projection` 922–927 | graph nodes and their edges | **V** (NEW-5); graph tools also need every crystal |
| `mcp_explorer._visible` 79–85 | explorer notes and neighbours | **V** (NEW-4) |
| `cloud_scope.check_inputs` | ids in record positions of the arguments | **V** (second line, NEW-1) |
| `api.timeline` 833, `history` | status, folder, events of the resolved record | R |
| `api.record`/`record_for_agent`, `profile.card` | the resolved record's view and card | R; the merge target (`records.merged_into` 283) is O |
| `check/__init__` 269, 275, 323; `records._commit_planned` 831; `check/level4._home` 105 | status, revision number, crystal of an edited record | R (the edit passed V) |
| `records.set_status_locked`, `_end_redirect` 873–879 | status of an edited record; retire its own `merged_into` redirect | R — the link's source is the visible edited record |
| `folders.move`, `folders._log` 157 | folder and folder log of the resolved record | R (ref passed V in `pick`) |
| `lookup.links` 485, `lookup.labels` 437, `lookup.merged_family` 467, `_merged_targets` 457 | neighbours and their labels | O |
| `api._current_about` 512, `api._ancestors` 682, `profile._atoms_about` 55, `profile._parents` 209 | about targets, parents | O |
| `search._enrich` 644, `search._current_embedding` 508, `authorship.origins` 174, `origin_persons` 186 | labels, snippets, seed vector, authorship of records already found by V channels | R |
| `search.object_scope` 294, `_scope_conditions` 309 | the `about` filter of a search | O — the results still come from V channels |
| `mcp.amemo_news` targets | which crystals news reads | **V** — for a cloud caller the targets are the grant's crystals, never `crystal_list` (NEW-9) |
| `news._queries` 78–92, `events` 144 | events and the unread count of a granted crystal | **V** — every query carries `visibility.sql` for the event's record (and for the deciding record of `question_closed`), so private events neither show nor count (NEW-9) |
| `api.crystal_news` → `sync.forward` | the news of a connected team crystal, asked from its server | R — only for a granted crystal (NEW-9); a crystal outside the grant is never asked |
| `api._catch_up` → `sync.pull`, `apply_batch` | after a forwarded edit of a team record, the pending batches of that team crystal are pulled and applied | W — the team's own data written by the exchange; nothing reaches the answer except through clean |
| `check/level1` retired path → `records.merged_into` (`level1.py:274-283`) | merge target of a visible edited record | O (error) — the issue text that names a hidden target is removed by the strict error filter |
| `cloud_scope.vocab` — `SELECT DISTINCT kind FROM atom WHERE crystal = ANY(...)` | kinds the granted crystals use | R — counts kinds of every record in the granted crystals, private ones too: a kind used only by a private record stays listed (cosmetic) |
| `cloud_scope.keep_hidden` — `SELECT payload FROM atom_current WHERE atom_id = %s` | current payload of a visible edited record | R — restores the hidden entries of its reference lists, or refuses the edit (NEW-8); the restored ids are allowed for the rest of that call only (`visibility.keep`) |
| `check/level1.stored_links` 603, `check/level3.about_target` 106, `stored` 151 | links and about of an edited record; about targets | O (errors are strictly cleaned); about refs go through `resolve` (V) |
| `records._plan_link` 689, `_active_link` 745 | crystals and existing link of two ends | R — both ends came from `resolve_ref` → `resolve` (V) |
| `records._check_closed` 478, 490 | team-crystal check of body refs | R — hidden and missing get the same refusal |
| `records._insert_record` 410, `_write_link` 729, `_project_atom` 538–541, `_refresh` 626–634, `search.refresh_record` 167–204 | new records, links, projections | W |
| `usefulness.mark_helpful`, journal | helpful marks and the query log | W — only items of the caller's own retrieval, which came from V channels |
| `sync.forward`, `sync.local_writes`, `api._sync_route` 2618–2641 | outbox of the changeset just written | W |
| `records.retire_link` 1042–1048, `records.revert` 957–1012, `records.rebuild_projections`, `search.rebuild_search` | | N |
| `api.thought_suggestions`, `suggest`, `tag_counts`, `base`, `review_*`, `link_vetoes`, `link_withdraw`, `_team_copy_remote`, `_item_context`, `_review_rows` | | N |
| `recipes.what_changed`, `_graph_*` (around_entity), `_overview_filtered`, `_source_document` | map and history recipes | N |
| `folders.tree`, `rename`, `_records_in`, `_has_content` | folder screen | N |
| `duplicates` (all but `candidates`), the rest of `sync.py` | merges, exchange | N |

Rule for new code: a function that a cloud tool can reach and that takes an id or text from the caller must look it
up through `visibility.sql`; anything else it reads about other records must reach the caller only through
`cloud_scope.clean`. The canary test (`test_canary_no_cloud_tool_ever_shows_or_changes_hidden_records`) checks both
for every tool in `CLOUD_TOOLS`, reads and writes.

## 11. After the first real sign-in (a20)

The first real chat, claude.ai on a19, could only read the main crystal, and nothing could change that. The owner's
decision of 27 December: by default every crystal, reading and writing, still with one press of the person.

- **The person decides, not the client.** The 401 challenge named only `amemo.read`, so Claude asked only for it and
  the app hid writing. The challenge names both scopes, and the grant is what the person chose even when the client
  asked for less (RFC 6749, 3.3): every token answer names the scope given. `write_requested` is gone from the API. A
  refresh ignores the scope it asks for and answers with the scope of the grant.
- **Every crystal is ticked** and «Читать и писать» is the main button. The approval must name the crystals: an empty
  or missing list is refused. A grant is a fixed list, so a crystal made later is added by the person. A crystal
  closed to AI (`amemo/catalyst/scope.py`) stays closed inside any grant.
- **Rights change in place.** `PATCH /api/v1/cloud-access/grants/{id}` (person-only) sets writing, the crystals or
  both. The grant is read on every request, so open sessions follow at once.
- **One press to connect.** «Добавить в Claude» opens the page of Claude with the name and the address
  (<https://claude.com/docs/connectors/building/directory-vs-custom>) and the 10-minute window together. ChatGPT has no
  such link: its page opens and the address is copied.

The crystals and the right of this section are replaced by section 13.

## 12. Access keys (a20)

For an app without an OAuth sign-in: `POST /api/v1/cloud-access/keys` (person-only) makes a grant of kind `key` and
answers with the key once. It is the same `oauth_grant` row, so the list, the rights, `DELETE` and the tool list of a
cloud chat apply without a second set of rules (`amemo/sql/0088_access_keys.sql`).

- **Both ports, one rule.** At `/mcp` of the main port a request without `Authorization` is still a program of this
  computer with the full right. A request that shows any `Authorization`, or a key in another header or in the query,
  is an app that means to sign in: a valid key or `401`, never a silent local entry. While the base does not answer,
  a key or a token gets `503`, so nobody replaces a good one.
- **Where a key works.** On this computer only by default; `outside: true` lets it in at the public address too. A key
  is not bound to that address: a new address ends the sign-ins and leaves the keys.
- **Not an OAuth token.** The token and revocation endpoints do not know keys, and a key opens nothing but `/mcp`. The
  kind is checked in the base, not by the prefix `amk_`.
- **Where the key can leak.** The base and the lists hold its sha256 and last 4 characters; a backup holds neither the
  key nor the hash. The access log cuts the query of `/mcp` and any `amk_…` in an address.
- **After a restore** the grants stay with `revoked_why = 'restored'` and come in `restored` of the list until the
  person deletes the row, makes the key again (`replaces`), or the app signs in again (the same name and return host:
  apps of this computer share `127.0.0.1`).
- **Known limit.** A key limits the app that uses it. Any program of this computer can still call `/mcp` without one.

## 13. A right in every crystal (a20)

A person pressed «Разрешить», typed the code, and the app could only read: the window did not say what it gives. Now the
right stands in the window before the press, and what stands there is what is given.

- **One rule, one place.** A site or a key is the agent `grant:<id>` for `amemo_right()` (`amemo/sql/0099_grant_rights.sql`)
  and for `GET` and `PUT /api/v1/rights`: the same three rights, the same screen «Кристаллы» as for Catalyst and the
  programs of this computer. `PATCH /api/v1/cloud-access/grants/{id}` is gone.
- **The default** is reading and writing in own crystals and reading in cloud ones. `GET /cloud-access/requests` gives
  it as `rights`; `POST /cloud-access/requests/{id}` takes `own`, `cloud` and `crystals`, a map of every crystal to its
  right as the screen showed it. A crystal that is not named is closed, and so is one made later.
- **What was given stays.** The update writes the list and the word of an access down crystal by crystal and widens
  nothing.
- **Two sides.** `GET /rights/agents` says how much each agent sees and writes; `GET /rights/crystals/{id}` lists the
  agents of one crystal, the page «Агенты».
