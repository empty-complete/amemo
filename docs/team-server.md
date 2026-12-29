# Team server

This guide belongs to the release named in its commands. The `release` build target and the 1 GB size below come with
0.1.0 alpha 19; the releases before it build the web interface with Node, which needs about 2 GB of memory or a swap file
("Size of the server"): for them read the guide of their own tag.

A team server holds one **cloud crystal** that several people use over the network: in the browser, through
`/mcp` for their agents, and from their own amemo (`amemo remote`). One server is one cloud crystal; a second team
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

Catalyst (the talk with him, his accounts and background work), dictation, drafts on a device, renaming of tags and
other owner-only features of a personal crystal are **off** on a team server for everyone. Members use Catalyst in
their own amemo. There he only reads a cloud crystal until the member lets him write in it (Settings → Catalyst → Crystals); then
he comes to the server as `model:keeper.<member's name>`, with the role of that member and the checks of any model. He
may revert only his own batches of links. On a server of 0.1.0 alpha 19 he makes links and leaves the texts alone.
Each refused route answers `403 off_in_team` with the reason.

## Requirements

- A VPS with a public IPv4 or IPv6 address, 1 GB of RAM and 20 GB of disk to start with ("Size of the server" below
  has the measured numbers).
- Docker Engine with the Compose plugin and git, for example on Debian or Ubuntu:
  `curl -fsSL https://get.docker.com | sudo sh && sudo apt-get install -y git`. If you are not root, then run
  `sudo usermod -aG docker "$USER"` and sign in again: the `docker` commands below are written without `sudo`.
- A domain name whose A/AAAA record points at the server. Check it before the first start: `dig +short
  team.example.org` (or `getent hosts team.example.org`) must print the address of the server; Caddy cannot get a
  certificate until it does.
- Ports 80 and 443 (TCP, and UDP 443 for HTTP/3) open to the internet (Caddy uses 80 for the certificate challenge).
  Nothing else needs to be open: the service and PostgreSQL listen only on the internal Docker network. With `ufw`:

  ```sh
  sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp
  sudo ufw enable
  ```

  A firewall of the hosting provider (a "security group") needs the same ports. Docker publishes ports past `ufw`, so
  do not rely on `ufw` to close a port that compose publishes.
- Nothing else on the server listening on ports 80 and 443: some images come with a web server running. `sudo ss
  -ltnp '( sport = :80 or sport = :443 )'` must print nothing; otherwise stop and disable that service (for example
  `sudo systemctl disable --now nginx`), or Caddy fails to start with `address already in use`.

## Start

```sh
git clone --depth 1 --branch v0.1.0a19 https://github.com/empty-complete/amemo.git && cd amemo
cp .env.team.example .env.team
$EDITOR .env.team                       # AMEMO_DOMAIN and AMEMO_PG_PASSWORD (openssl rand -hex 24)
docker compose -f docker-compose.team.yml --env-file .env.team pull
docker compose -f docker-compose.team.yml --env-file .env.team run --rm amemo sh -c "amemo init && amemo team init"
docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
curl -fsS https://team.example.org/health          # prints ok: Caddy has the certificate and the service answers
```

`v0.1.0a19` is the release this document belongs to. The newest release is on
<https://github.com/empty-complete/amemo/releases>; clone that tag and read its `docs/team-server.md`.
`pull` downloads the ready image of that release, `ghcr.io/empty-complete/amemo:0.1.0a19` (named in
`docker-compose.team.yml`; linux/amd64 only), with PostgreSQL and Caddy; nothing is downloaded without this command.
A tag appears in git a few minutes before its image: if `pull` says the image is not found, wait until the release
is on the releases page and pull again.

Build it yourself instead of `pull` (an arm64 machine, or to see what goes in) with
`docker compose -f docker-compose.team.yml --env-file .env.team --progress plain build`; the rest is the same.
`build` installs amemo of the release named by the checkout from PyPI (the `release` target of the `Dockerfile`, no
Node) and prints one line `amemo 0.1.0a19 installed from PyPI (release v0.1.0a19)`; `--progress plain` keeps that
line and any warning on the screen (without it the build folds them away), and `cat /usr/share/amemo/version` prints
`0.1.0a19 pypi` afterwards (in the pulled image: `0.1.0a19 wheels`, built from the same wheels the release put on
PyPI). A checkout that is not a release tag (a branch) builds too, with a warning: the image
still holds the released package, not those sources. If that checkout has database migrations the released package
does not have, the build stops instead and names the tag to check out: an older package would refuse a database that
these sources already migrated. The sources and their web interface build with the `web` target
(`build: {context: ., target: web}` in `docker-compose.team.yml`), which needs Node and about 1.5 GB of memory: that is
for development and CI.

Every `docker compose` command for this server needs both `-f docker-compose.team.yml` and `--env-file .env.team`:
without the second, compose stops with `required variable AMEMO_PG_PASSWORD is missing a value`, whatever the
command. `docker compose -f docker-compose.team.yml --env-file .env.team ps` shows the three services; `amemo` and
`db` are `healthy`. If `curl` fails, `docker compose -f docker-compose.team.yml --env-file .env.team logs caddy` says
why (most often: the DNS record does not point here yet, or port 80 is closed).

`amemo team init` (the `run` line above) turns on team mode and prints the **first administrator invitation** once,
in that terminal: a code and a link `https://<domain>/join#<code>`. Keep it private; it is valid for 7 days
(`--days N`) and works once. Running `amemo team init` again prints the state and makes no new invitation while an
administrator exists or an administrator invitation is still waiting. If the link is lost before anyone used it,
make another one: `docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo team invite --role
admin`. Team mode never switches off.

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

`AMEMO_OUTSIDE_PRIVATE` (key `outside_private` in `amemo.toml`, a list of names, empty by default) is needed only
when another server this amemo asks without a connection lives in a home or other private network: for exactly those
names it lifts the check that refuses private addresses, and nothing else.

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

In the amemo app the same is **Settings → Crystals → Add → Connect a cloud crystal** (Настройки → Кристаллы → Добавить →
Подключить облачный): paste the invitation link, or type the server address (`https://` may be left out) and the code. The
window shows the crystal, your access and the record count before the code is spent. Older servers omit the count.
«Подключить» connects.
The first exchange starts at once and its progress is shown. The app shows the state of the exchange on the
crystal's row and the records that did not reach the server.

From the browser you enter a name and work in the page; the page does not show a person id. To use your own amemo
later, make a device link in «Команда» on the server's page and paste it into your amemo: the window says «Вы там:
Анна», and «Подключить» takes your id from the server (`amemo identity adopt`), with the records you made before.
If that amemo already has crystals connected under its own id, it refuses before the code is spent; then use an
invitation for a new person, or disconnect them first.

**A personal base that became the server** (`amemo team init` on a base with records): its own person wrote those
records and is not a member yet. While there is no active member, the code printed by `amemo team init` admits that
person under the same id: accept it from the amemo that holds the base (`amemo remote add`). Once there is an active
member, an administrator invites the person as the author of those records: `amemo team invite --role admin
--author <uid>` (the uid from `amemo identity`), or «Кто» in the invitation form of «Команда». Such an invitation
admits only that id, and only from its own amemo.

## Invitations

Administrators invite people in the app (Settings → Crystals → the cloud crystal → Members, or Settings → Team when
the app is opened on the server itself; Настройки → Кристаллы, Настройки → Команда), through the API (`POST /api/v1/team/invitations` with `{"role": "member"}`; the
answer carries the code and the link once) or on the server:

```sh
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo team invite --role member        # or reader, admin
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo team members
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo team role <uid> reader
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo team remove <uid>
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo team log
```

- An invitation code is 256 random bits, is shown once, works once and expires (7 days by default, at most 30).
  Only its SHA-256 hash is stored.
- A wrong, unknown, expired or used code gets the same answer. Refused joins (10 per 10 minutes) and failed sign-ins
  (10 per 5 minutes) are limited per client address, IPv6 per /64 (`429` with `Retry-After`); successful joins and
  valid tokens are never limited.
- An invitation works only while its creator may still issue it: removing a member, or demoting an administrator,
  expires the unused invitations they created (a demoted administrator keeps invitations of their own devices), and
  each join checks the creator again.
- A person id that is already known in this crystal joins only with an invitation made for that id; an ordinary
  invitation refuses it with `409 identity_taken` before the code is used (`reason`: `member` for a member,
  `known` for anyone else the server knows), and the code stays valid. **An author of imported or exchanged records**
  (never a member) joins with an *author invitation*: an administrator picks them under «Кто» (Who) in the
  invitation form, which lists the authors who are not members with their record counts (`GET /api/v1/team/authors`),
  or runs `amemo team invite --role member --author <uid>`. The person who joins with it becomes a member under that
  id and the records keep their author; the access log and the member list say so, with the name the records came
  with («joined as the author of 12 imported records, before: Olga», «вход как автор 12 перенесённых записей, раньше:
  Ольга»; also in `amemo team members` and `amemo team log`). The invitation page shows «Вы автор 12 записей» (You are
  the author of 12 records) only to the id it was made for. A person who joins without a known id gets a new one
  from the server. **A second device of a member** joins with a *device invitation*: the member creates one for themselves with a signed-in device
  (`POST /api/v1/team/invitations` with `{"member": "<their uid>"}`), or an administrator creates one for a member
  who lost every device (`amemo team invite --member <uid>`). A device invitation keeps the member's role and expires
  in 24 hours by default. An administrator's device invitation for someone else is written to the access log and
  shows up in that member's own device list.
- A removed member loses access at once: all their tokens are revoked. Their records stay, with their name. The last
  administrator cannot be removed or demoted.
- **A removed member comes back** with a device invitation an administrator makes for them: `amemo team invite
  --member <uid>` (their earlier role) or `--member <uid> --role reader` (another role), or Readmit (Вернуть) under
  Removed (Исключённые) in the member list. When they join with it the removal is lifted, the role is set, the name
  they send replaces the old one and the access log has a new `join_device` row that says so. Their old tokens stay
  revoked.
- **A signed join needs no invitation made for the id.** The amemo of a person signs the join with their own key. When
  the id of that key is accepted on this server for the same person id (`bound` or `replaced`), and the computer is
  neither revoked nor closed, any ordinary invitation lets the author in under their id, and an ordinary invitation an
  administrator (or `amemo team invite`) made **after** the removal brings a removed member back with its role; the
  row in the access log carries the id. An id that waits for «Принять» or came with a bundle proves nothing: the join
  is refused as above and waits under «Ждёт вас». The signature holds for this server (`AMEMO_PUBLIC_URL`), this crystal and
  this code only.
- If a connection breaks after the server accepted the code but before the answer arrived (a timeout), connecting
  again with the same code from the same device within 15 minutes (`amemo remote add`, Connect a crystal in Settings
  or the browser page) gives a new token, as long as the first one was never used. amemo asks again by itself after
  2 and 5 seconds; the browser page keeps the code for the tab and the name of the browser («Браузер · a1b2c3»), so
  pressing Enter (Войти) again does the same. Later, or from another device, the code is used up: ask the
  administrator for a device invitation.
- The invitation page checks the code without using it and offers «Открыть в amemo» (Open in amemo: the own amemo of
  this computer gets the link and asks «Сервер: host» · «Продолжить» before anything goes to the server) and
  «Войти здесь» (Sign in here, in this browser).
- A name changed in Settings while a cloud crystal is connected changes there too («Имя изменится везде.»): the next
  exchange sends it (`PUT /api/v1/team/me`, five times a day). A name changed on the server is taken by the
  computer when it still has the old one.
- The owner of the crystal cannot be removed or demoted (`409 owner`); give the crystal to someone else first.
- A device invitation pasted into the amemo of another computer that still has its own id takes the member's id only
  with the person's yes: the window shows «Вы там: <name>» before «Подключить», and `amemo remote add` refuses with
  `409 identity_mismatch` before the code is used unless `--this-is-me` is given; it then prints the new id. The own
  records of that computer move to the id. Or enter the key file of the first device there first (Settings → Profile →
  «Личный ключ» → «Ввести», Private key → Enter: the file carries the member's id), then connect with the same code.
- One amemo has one person id. A computer already connected to a cloud crystal under its own id keeps it: a link of
  «Добавить компьютер» (Add a computer) and an invitation made for another id are refused there («Другой номер», another
  number) before a code is used, and nothing changes. Make an ordinary invitation and connect with it: that computer joins
  as one more member, and the others can join the two rows in «Люди» with «Объединить с…». To have one id on both
  computers, paste the link before the second one is connected anywhere. Do not enter the key file of the first
  computer on such a computer: its id would become a former id of the second one, while the first still uses it.

### When an id is refused

`409 identity_taken` means the server already knows the id that this computer presented. With `reason: member` the
id is a member's: join from their own device, or ask for a device invitation. With `reason: known` the id is an author
of records here: ask an administrator for an author invitation (`--author <uid>`, «Кто» in the invitation form).

Each device gets its own token (`amt_…`, 256 random bits, shown once; only its hash is stored). A member lists and
revokes their own devices (`GET`/`DELETE /api/v1/team/tokens`); an administrator sees and revokes any. Revocation,
removal and role changes apply to the next request: tokens are checked against the database on every request.

A member's computer keeps its server token unprotected in its own database, so whoever copies that disk has the
member's access until the device is revoked (Компьютер участника хранит токен сервера в своей базе открытым текстом:
кто скопирует диск, получит доступ участника, пока устройство не отозвано).

A member's agents use the same token with the header `X-Amemo-Agent: model:<name>` (`/mcp` always runs as a model;
without the header it is `model:member.<member's name>`, a name no other member's model gets). Their batches record
both the model and the member, and stay drafts until a person reviews them. The names `model:amemo-…` (the program)
and `model:member.…` cannot be sent in the header. A reader's token cannot write through HTTP or MCP. The same program
works for every member: the server puts the member at the end of its name (`model:claude-code` of `person:anna` is
`model:claude-code.anna`), and the screens show «Claude Code». amemo 0.1.0 alpha 20 sends this name itself, so it works
with a server of alpha 19 too. A name an agent used before without the member stays that member's. A name that already belongs
to another member's agent gets `409 model_taken`. A record with the basis «author's statement» is the word of a person:
it is sent as theirs also after their Catalyst corrected a letter in it, and its signature says `agent`.

Folders: members move records into existing folders; only an administrator creates, renames or deletes folders,
including by moving a record into a path that does not exist yet.

### Token for an agent

In «Команда» (Team) or «Участники» (Members), open «Доступ для агентов» (Access for agents) and press
«Создать» (Create). Enter the name of the agent, press «Создать ключ» (Create key) and copy the MCP address
and the access key (`POST /api/v1/team/tokens
{"agent": true, "name": "Claude"}`, shown once, at most 10 live ones per person). Every request with it is a model
request, with or without `X-Amemo-Agent`: it writes drafts and gets `403` on everything only a person does (team
management, invitations, tokens, the name, the settings). The key appears under its name in Access for agents. Revoke it there, like a device.

Each token remembers the token it came from (`via` in `GET /api/v1/team/tokens`: the token that made the invitation
it joined by; a token for an agent comes from the token that asked for it). `POST /api/v1/team/tokens/revoke {"tokens":
[…]}` revokes several at once: they are marked `closed` and the unused invitations they made are deleted.
`DELETE /api/v1/team/tokens/{id}` does the same for one. When someone else revokes a person's token, the unused
device invitations that person made before this update are deleted too. An administrator's device invitation for
another member can close that member's earlier computers at once («Закрыть прежние», `close` in
`POST /api/v1/team/invitations`).

### Who invites

«Приглашать могут все» ("Everyone may invite") is off by default. Only administrators invite new people. With
the switch on (`PUT /api/v1/team/settings {"pass_on": true}`, an administrator) any active member invites new people with a
role not above their own. Author invitations, «Вернуть» and devices of other members stay with administrators.

- A member who is not an administrator holds at most 20 unused invitations, and at most 5 people a day join by their
  invitations: the sixth gets `429 too_many` with `Retry-After`, and the code stays valid for later.
- An invitation works only while its maker may still give it: switching «Приглашать могут все» off
  expires the unused invitations of members, and an invitation for a role above the maker's present role stops.
- Such a member sees «Приглашения» with their own links and, under «Участники» ("Members"), themselves and the people
  they invited: `GET /api/v1/team/members` names no others to them. Administrators see «приглашение: Борис»
  ("invited by Boris") at every member, and a point «Новый участник: Вера» ("New member: Vera") in the status bar of
  their own amemo when someone joins by a member's invitation.
- «Исключить» ("Remove") offers «Исключить и вошедших по приглашению за 7 дней: N» ("Also remove those who joined
  through them within 7 days: N"), off as the window opens: with it goes everyone who joined through that person, down the
  chain, within the last 7 days, in one transaction
  (`DELETE /api/v1/team/members/{uid}?chain=1`). Administrators are not removed, and the chain stops at them. People
  who joined earlier stay.

A server older than this has no `/api/v1/team/settings`: «Команда» then shows «Сервер старее.» ("The server is
older.") instead of these buttons.

### The private key of a member

The first launch of a member's own amemo asks for their name on «Ваша Pass Card» ("Your Pass Card"), and «Готово» makes
their private key; without that step it is made in Settings → Profile → «Нет Pass Card» → «Сделать» → «Подписать». The member saves it
as a password-protected key file and, once saved, writes down its 12 words. The key and its words never reach the
server: the server page in a browser has no field for them. The public part is the id shown as `K7QF-2MXD-9TRA-H4WP-6BNC`. On another computer the
member enters the key file or the words («Нет Pass Card» → «⋯» → «Ввести ключ»); a lost key is replaced with «Новый ключ», and old
records keep their id. A backup of the member's own amemo does not contain the key (`amemo backup create` says so):
keep the file.

### People of the crystals

Each member's own amemo has Settings → Profile → «Люди» ("People"): the people who wrote in the cloud crystals of this
computer («Общие кристаллы: Лаборатория»), each with a number when names are equal («Анна (2)», in the order they appeared
here). The search reads the name, «Имя у меня» and «Чем занимаетесь» of all of them; the command «Люди» opens the page.
A press on an author's name opens the person's page. «Имя у меня» gives a person one's own name for them, «Убрать» hides
them from the list and «Вернуть» brings them back, «Объединить с…» joins two rows and «Разделить» parts them. All of
it stays on that computer: records, the names at them and signatures do not change, nothing goes to the server, and
models, tokens of agents and the server page never see these names or numbers. Text written by an agent carries a small
«агент» bubble at the person's name; its tooltip is only the model and its effort, for example «Opus 5.6 XHigh».

A member has a Pass Card (on top of the Profile): the name, a few words «Чем занимаетесь» ("What you do"), and a site
and a link, up to 80 characters each, signed by the member's own key. Its portrait is drawn from the id of that key on
every computer; no picture is sent or loaded. An older server or member keeps a card with a site and a link and passes
it on, but does not show these two. A card may be signed before it is shown to anybody: it then stays in the member's
own base, also when that base becomes a server. It reaches a server only after «Показать» for that crystal; the server
keeps it only for an id it knows for that member (`GET`/`PUT /api/v1/people/cards`, feature `people`), and every
member's amemo checks the signature and keeps the card, so it stays when the server is gone; a changed or foreign card
is not kept. «Изменить» signs the changed card again with the same key, and «Обновить у всех» sends it where the card is
shown: each server is asked first, so a card taken off there with another computer of the member stays off. It is signed
again in the last month of its year too, since a card older than a year is not taken. «Не показывать» takes it off every
crystal: «Убрать» in its window lays a revocation, which reaches the others too. It is signed together with the card,
and until then lies only in the member's own base, so no password is asked. A card shown by an older amemo or changed on another
computer has none there: when the key is saved with a password, the window offers a field for it;
without it the servers drop the card by the token and copies others hold may stay. After «Новый ключ» the card shown
with the former id stays where the new one is not shown: the Profile names it («Старая карточка: Кухня»), and «Убрать»
beside it takes it off that server only. Without a connection the line is «Уйдёт при связи: Кухня», and the same
«Убрать» sends it again. An administrator removes a card from the server and closes its id («Убрать с сервера» on the
person's page, `DELETE /api/v1/team/people/{id}`) and opens it again («Вернуть на сервер» in the same place, `PUT`;
access log `people_close`, `people_open`); the card itself returns when the member shows it again. The closed ids stand
in `GET /api/v1/team/people` (`closed`). Two members with one id show the administrator «Тот же номер: Анна (2)» on the
person's page; a press opens «Команда». Readers lay their own card only; agents' tokens get 403 on every card address,
and cards are not in search, MCP or the Catalyst.

Cards may also travel between crystals, but only after a member presses «Включить» under «Люди»: once a day that
member's amemo brings up to 50 cards it has held for a week to each of its servers. On the server they lie on that
member's shelf (200 cards, 50 new a day, 2 000 on the server; the oldest goes first); an id of a member here is never
brought by others. Servers never talk to each other. An administrator sees the number of «Чужие Pass Card» and switches them off
with `PUT /api/v1/team/people {brought: false}`, which removes the brought cards (access log `people_brought`). At home
they stand under «Нет общих записей» until the person meets them; «Очистить» removes them, and «Получать» off reads
no new ones (the switch stands under «Люди» while a server with cards is connected). A person who lost the key names the old id on
the new card («Раньше вы были» · «Да»); somebody who knew the old id sees «Анна Петрова – это Анна П.?» · «Проверить» with the
old card and joins the two by «Один человек»; a claim alone changes no name, record or right. A person who finds
the old key and enters it («Ввести другой ключ» in the menu of «Личный ключ») needs no such press: the old card is
signed as a pointer to the new id, the shown new card names the old one, and everybody who has both cards sees one row.
«Разделить» parts it again on one's own computer.

### Signatures of texts

A server with the feature `signatures` takes a signature with each new text: the member's amemo signs it with the key
of that computer, which the member's private key vouched for (`signature` of a record in `POST /api/v1/sync/push` and
of a proposal in `POST /api/v1/submit`). The role is set by how the text came about (`author`, `agent`, `sender`);
the request names none. The server checks the signature over the version it has just stored and keeps it in the same
transaction: the answer is `signature: "kept"` or `{"refused": "<code>"}`, and the text is accepted either way. An
agent’s token may sign only `agent` or `sender`. An older server gets no `signature` field.

Every member's amemo checks each signature again over its own copy (`signatures` of a version in `GET
/api/v1/sync/changes`, the keys in the person document). A right signature shows nothing. A text the server changed,
or one that names another author, says «Подпись не подходит» ("The signature does not match") in the grey line of the
record and at the row of that version, whatever the reason. New id requests appear in **New**. The settings show the
full id for comparison before the administrator decides. The page of a person says «Подписано записей 40 из 52» ("Signed records 40 of 52"): their
texts in this computer's cloud crystals since their id is known here. «Объединить с…» between a person and the card
of another id accepts that id here, so its signatures under that person carry no mark; «Разделить» takes it back. Both
stay on that computer.

A bundle carries the signatures of the shown versions and `keys.jsonl` (one line per signer: the person, computer and
cancel statements); the format stays `amem.bundle/3`, so an older amemo still reads it. An import keeps a signature only
when it fits the written text and the record, and an id from a bundle is `waiting`, `by: import`: it is never
accepted by itself and proves nothing about who the person is.

### What the roles do not protect against

- A device token belongs to the person. An agent that holds it can leave out `X-Amemo-Agent` on HTTP and act as
  the person: its writes are then not drafts, and with an administrator's token it reaches administrator routes.
  Give an agent its own key under «Доступ для агентов» (Access for agents).
- An administrator can create a device invitation for any member and join as that member. This is the recovery path
  for a member who lost every device; it is written to the access log and shows in the member's own device list,
  but the member is not notified.
- Members write to every record. Besides reverting their own batches, a member can edit another member's record or
  queue it for review and refute it; the history keeps every step.
- The person id is not secret. Only an administrator decides who joins under a known id (an author invitation);
  whoever holds that invitation gets the id, so send it to the author only.

## Backups

```sh
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo backup create
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo backup create --snapshot
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo backup list
```

`backup create` copies the database; `backup create --snapshot` copies the database and the uploaded files (the
`amemo-team-objects` volume) into one folder and prints its path and the restore command for it. `backup list` shows
the database copies and, as `snapshot <path>`, the snapshots. Keep a snapshot whenever members upload files: a
database copy alone restores records whose files are missing. Backups go to the `amemo-team-backups` volume; copy them off the server (for example with `docker run --rm -v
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

### Restoring a backup

`amemo backup restore` writes only into an empty database and, for a snapshot, an empty objects volume. Stop the
service and Caddy, empty the database (and the objects volume), restore, start again. A snapshot (with files):

```sh
docker compose -f docker-compose.team.yml --env-file .env.team stop amemo caddy
docker compose -f docker-compose.team.yml --env-file .env.team rm -f amemo
docker volume rm amemo-team-objects            # the files of now; the snapshot brings back the files of then
docker compose -f docker-compose.team.yml --env-file .env.team exec db dropdb -U amemo amemo
docker compose -f docker-compose.team.yml --env-file .env.team exec db createdb -U amemo amemo
docker compose -f docker-compose.team.yml --env-file .env.team run --rm amemo \
  amemo backup restore <snapshot>
docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
```

`<snapshot>` is the whole path `backup create --snapshot` printed (`/var/lib/amemo/backups/2026-12-24T10-00-00Z`),
or one of the `snapshot …` lines of `backup list`; write it down before the database is emptied. A database copy (`<name>.json` from `backup list`)
restores the same way without the two middle lines about the volume: `amemo backup restore
/var/lib/amemo/backups/<name>.json`; the files already in the volume stay.

**A restore revokes every token and puts login by key on hold. Members can open the warning on the crystal page
to read "The server was restored and waits for the administrator." («Сервер восстановлен, ждёт администратора.»).
The administrator signs in with a device invitation from the command line, checks the members (Team shows "Copy of …: check the members." — «Копия от
…: проверьте участников.»), removes or demotes anyone removed or demoted since the copy, and presses "Let in"
(«Впустить») or runs `amemo team admit`. Then every member whose computer holds their key comes back by itself, under
the same id, with their copy and unsent records. A member without a key on that computer needs a device invitation
(`amemo team invite --member <uid>`) as before.**

The login by key needs `AMEMO_PUBLIC_URL`: the proof of a member is signed for that address and no other.

A restored server holds the login by key until an administrator checks the members: the crystal page shows
«Копия от …: проверьте участников.» (Copy of …: check the members) with «Впустить» (Let in), or run `amemo team admit`
in the `exec amemo` form (`POST /api/v1/team/admit`). Until then members who press «Войти» (Sign in) must wait.
After that, they can sign in again under the same id (`POST /api/v1/join` with a proof and no code).

The restore prints the members with their roles as of the copy. Check them as said above, then make a device
invitation for each member (`amemo team invite --member <uid>` in the `exec amemo` form) and send it: each member
connects the crystal again in the app with that link (Settings → Crystals → Add → Connect a cloud crystal; Настройки → Кристаллы →
Добавить → Подключить облачный); their copy and
their unsent records stay on their device.

## Updating

```sh
git fetch --depth 1 origin tag v0.1.0a19 && git checkout v0.1.0a19      # the new release tag
docker compose -f docker-compose.team.yml --env-file .env.team pull      # or build, as in Start
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo backup create
docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
```

The service applies database migrations when it starts. The image does not update itself. The new release tag is the
newest on <https://github.com/empty-complete/amemo/releases>; the backup is made by the running old version before
`up` starts the new one. Settings → General → Version (Настройки → Общие → Версия) and `amemo update` on the
server name these commands with the version they found. An older version refuses the updated database: to go back, check out
the old tag, build it and follow "Restoring a backup" with the backup made before the update. Records written since
are lost, and each member needs a new device invitation. The versions of the dependencies are fixed for each release
(`/usr/share/amemo/constraints.txt` in the image), so a rebuild of the same tag installs the same ones, and their
fixes come with the next release.

### Before a release: the wheels of a branch

To try a change on your own server before it has a tag, build the same `release` target from the wheels of its
branch instead of PyPI. Take the artifact `cloud-wheels` of the branch's run of the workflow `cloud` (GitHub,
Actions, the run, Artifacts), unpack its `.whl` files into `deploy/wheels/` of a checkout of that same commit, then:

```sh
AMEMO_WHEELS=1 docker compose -f docker-compose.team.yml --env-file .env.team --progress plain build
docker compose -f docker-compose.team.yml --env-file .env.team exec amemo amemo backup create
AMEMO_WHEELS=1 docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
```

No Node and no image registry are needed. The dependencies are the pinned ones of the checkout. The build stops if
one `.py` or `.sql` file of the checkout differs from the wheels, so wheels of another commit are never installed.
`/usr/share/amemo/version` in the image says `<version> wheels`. To go back to a release, check out its tag and build
without `AMEMO_WHEELS`. A database migrated by a branch cannot go back to an older release, so try a branch only on a
server you can restore from a backup.

## Size of the server

Measured by CI (`.github/workflows/cloud.yml`, a 4-core runner) on every change of the server:

- **Building the image** (`docker compose … build`, the `release` target): about 60 seconds and about 0.3 GB of
  memory above an idle machine at its peak, almost all of it `pip` installing amemo from PyPI (job `cloud-release`).
- **The running server** with a small crystal: the service about 90 MB, PostgreSQL about 45–60 MB, Caddy about 15 MB.
- **Enforced, not only measured**: the job `cloud` runs every scenario with the three containers limited to 1 GB
  together (the service 640 MB, PostgreSQL 288 MB, Caddy 96 MB, no swap on top; `tests/cloud/compose.ci.yml`).
- **The release image under load** (job `cloud-small`): the `release` target built from the wheels of the branch
  runs the scenarios and the loads (`tests/cloud/l*.py`: 2 000 records at once, 200 at 100 and 300 ms of network
  delay, light readers) within the same 1 GB. The job summary shows the greatest `memory.peak`, `anon` and `shmem` of
  each container. The job fails when a container is killed for memory, or when the greatest `anon` of the three
  together is above 800 MB: on a real server of 1 GB the system needs the rest. `memory.peak` counts file pages the
  system gives back by itself, and `shmem` is the shared memory of PostgreSQL, so both are only shown.

So **1 GB of RAM is enough** to build and run the server, also when an update builds while the server keeps running;
no swap is needed. Building the sources with the `web` target (development, CI) is different: the web interface is
built with Node, which takes about 75 seconds and about 1.5 GB of memory at its peak (`vite build` alone 1.3 GB,
`npm ci` 0.6 GB; job `cloud`). On a small machine add a swap file before such a build:

```sh
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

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

## Synchronisation with members

A member who connected the crystal (`amemo remote add`) keeps a copy of it in their own amemo: search, the map and
the feed work over it without a network. Their amemo exchanges with the server at start, every 30 seconds (the pause
doubles after failures, up to 15 minutes), right after an edit and on `amemo remote sync`.

- **The server** keeps a change log of the crystal (`sync_log`). A change gets its number when it commits, under one
  lock, so a member reading "after N" never misses a change that commits later. Members read it with
  `GET /api/v1/sync/changes` (reader) and send new records written without a network with `POST /api/v1/sync/push`
  (member): the push goes through the same check as `POST /api/v1/submit`, as the person of the token, keeps the ids
  of the member, and a repeat is answered again without writing anything.
- **Edits of existing records, status changes and review decisions** go to the server's ordinary API, so they need
  a connection. An edit made from an older version than the current one is not refused: it waits as a version
  with a review item `divergence`, and any member takes or declines it. No text is lost either way.
- **On the member's device** the copy is guarded by the database: only an applied batch and the device's own unsent
  records change it. A link from a team record to a personal record is refused. `amemo remote status` shows the
  connection state and the unsent, refused and diverged records; `amemo remote sync NAME --off --confirm
  [--move-to CRYSTAL]` removes the copy after unsent records are moved to a personal crystal; records that personal
  records refer to stay, and so does a card with a field no server has, like an abstract typed in the copy.
  `amemo crystal publish CRYSTAL REF... [--with-links]` moves personal records into the cloud crystal; they go to the
  server at the next exchange and cannot be taken back.

After the server is restored from a backup or rebuilt, a member's amemo stops exchanging (`revoked` after a restore,
because a restore revokes every device token; `history_changed` or `other_server` after a rebuild) and keeps its copy
untouched; connect the crystal again (`amemo remote add` with a device
invitation; after a rebuild see [A server made again from a bundle](#a-server-made-again-from-a-bundle)).

## Working as a team

### Binding a repository to the crystal

`amemo project bind CRYSTAL` writes `.amemo.toml` at the git root (`crystal = "<id>"`, `name = "…"`); commit it, so
everyone who works in the repository shares the binding. The id of the cloud crystal is the same for every member;
without a token it gives nothing. `amemo project show` prints the binding and the rules an agent gets.

At the start of a session (with the plugin: with the first prompt) each member's own amemo reads the file — never the
server — and tells the agent the project's rules: decisions, deviations, open questions and notes about the project go
to the project crystal; facts about the user and anything "only for me" go to the personal crystal; a deviation is
written when the work departs from the project records; a project record never links to a personal one; personal
records are never published by the agent. With the plugin, `amemo_submit` without `crystal` then writes to the
project crystal for the rest of the session; with a direct install the agent passes `crystal` itself. An explicit
`crystal` always wins. The file is read as untrusted input: only those two keys, at most 4 KB, never through a
symbolic link. If the crystal is not connected on this device, or the member is a reader there, the agent is told so
in one line and records go to the personal crystal.

**A binding works only after you trust it in the amemo app**, like workspace trust in an editor: a repository can
name any crystal, so the file alone routes nothing. When an agent starts a session in the repository, your amemo
records a request: it stands in «Новое» (New) and in Settings → Crystals, with Allow and Refuse or Decline.
Until then the agent is told that the project asks to be bound, that you have
not confirmed it and where you confirm it, and records go to your personal crystal. Trust is granted only there, by
you signed in to the app: no command or MCP tool grants it, because a model with a shell can run any command a person
can. `amemo project bind` writes the file and records the request; `amemo project trust` only says where to confirm
(`--open` opens the page); `amemo project untrust` withdraws the trust of the repository's crystal on this device.
Agents on a member's computer only read a cloud crystal by default; a trusted folder opens its crystal to them for
writing, unless the member chose another right for that crystal. Trusted folders open nothing to Catalyst: only the
member's choice does.
Trust is kept for the repository root exactly as the agent's hook reported it and for the crystal: a renamed folder,
another path through a symbolic link, or another crystal in the file asks again (with the service on Windows and the
agent in WSL, the path is the one the service sees, as listed in the app). Only an agent with its own MCP session gets
the "project crystal by default" behaviour; a client without a session id passes `crystal` itself.

### Kinds of records

A cloud crystal accepts **decision**, **deviation**, **question** and **note** by default (the pack `team` ships the
deviation; the others are core kinds). An administrator chooses other kinds among the installed ones:
`amemo crystal kinds CRYSTAL --allow decision,deviation,question,note,lesson` or `PUT
/api/v1/crystals/{id}/kinds`. The kinds `person`, `place`, `document`, `project` and the like are not governed by the
list. They are always allowed. Creating a record of a disallowed kind or changing an existing record to that kind
fails with `kind_not_allowed`. The list reaches members during synchronisation, so a member's device refuses the
same record offline. A model never writes a **personal kind** (`person` by default; an administrator may add
more) into a cloud crystal: `personal_kind`.

A **deviation** has all three parts and says what it concerns: a `supersedes` link to the record or document it
departs from ("what it was"), `body` (what did not work and why), `description` (what was decided and done) and
`about`. Only a person accepts it: when a person writes it, or confirms a deviation a model wrote, the record
it departs from becomes `superseded` in the same step, in that person's name; the record stays, with the chain in its
links. A model's deviation from a record a person wrote or confirmed is a question to a person (`needs_review`);
a deviation from a record of a program asks nobody and stays a draft. A document is never superseded; the link stays.

### What is new

Every member has a read mark per crystal; for a cloud crystal it lives on the server and is the same on every
device. `amemo news [CRYSTAL] [--topic TOPIC] [--all]`, `GET /api/v1/crystals/{id}/news`, the MCP tool `amemo_news`
and the plugin command `/amemo:news [topic]` list what other people and their models did after the mark: new
decisions, deviations and open questions, records superseded by a deviation, divergences waiting for a decision and
closed questions (`--all` adds notes and every other new record). Your own actions and your models' are never listed,
nor, in a crystal of your own, records whose author is not known: a program of yours wrote them. The mark of a new
member stands at the moment of joining: what was written before is not news. Reading never moves the
mark; only the person does, with `amemo news --read` or `POST /api/v1/crystals/{id}/read` (a model gets 403). In a
bound repository the agent gets a short summary at the start of a session (at most five lines, once per session); it
does not move the mark either. `GET /api/v1/crystals` carries the unread count of each crystal; on a member's device
it comes from the last exchange.

What needs an answer comes apart from the news: `GET /api/v1/needs` gives a person only the questions addressed to
them. An edit, another version, an import or a contradiction goes to the authors of the texts it is about, a departure
from a decision to the author of that decision, a request for access and a new id of a member to the administrators.
The questions of an author who does not write here any more go to the administrators too. A reader and a model get
none. The member's own amemo brings these questions with each exchange (amemo 0.1.0 alpha 20 on both sides) and sends
the answer to the server, `POST /api/v1/needs/{key}`; `POST /api/v1/needs/answers/{id}/undo` takes it back.

## The crystal page, links and neighbours

Every member sees the page «О кристалле» ("About"): what the crystal is about, its topics with counts, the number of
records and the owner. An administrator writes «О чём» and picks up to 20 topics (`PUT /api/v1/about`); the number and
the frequent tags are counted at most once an hour.

Nobody outside sees the crystal until an administrator makes a link (`POST /api/v1/about/links`, at most 20 open). The
link `https://<address>/about#<code>` shows only the name, «О чём», the chosen topics and the number rounded to two
digits. The code is shown once and kept only as a hash. At the foot of the page, «Открыть в amemo» (Open in amemo)
opens «Подключить кристалл» in the reader's own amemo with this link. It asks the server only after «Продолжить».
When the server accepts requests, «Попросить доступ» (Ask for access) is the main button to the right.
Without a link, with a wrong or a closed one the server answers 404, the same way each time.

A neighbour is an introduction: the page of another crystal, added by its link (`POST /api/v1/neighbours`, at most 50).
Servers never talk to each other: «Посмотреть» in a member's amemo asks the neighbour's server directly, so a server
that goes down cuts nobody off from the others. «Назначить владельцем» makes an acting administrator the owner; the
owner cannot be removed until another owner is named. The owner does it in their own amemo on the computer with their
key: the window shows the id of the new owner, and the key signs the change (see
[Moving the server to another address](#moving-the-server-to-another-address)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/en/crystal-page-dark.png">
  <img alt="The page About of a cloud crystal: what it is about, the number of records, the owner, topics and a neighbour" src="assets/readme/en/crystal-page-light.png" width="100%">
</picture>

### Requests for access

A person from outside asks only through a crystal link: they paste it into «Подключить кристалл» (Connect a crystal),
see the crystal's page and press «Попросить доступ» (Ask for access) with a name and an optional message. Their amemo makes the
invitation code itself and sends only its hash (`POST /api/v1/asks` without a sign-in). An administrator sees
it in «Новое» (New) and under «Ждёт вас» (Waits for you) in «Команда» (`GET /api/v1/team/asks`) with the name and the
message (the label of the link is behind the sign beside the name), and answers «Впустить» with a role (reader by default) or «Отклонить»
(`POST /api/v1/team/asks/{id}`). Accepting turns the hash into an ordinary invitation for 30 days; the asker's amemo learns the answer by itself (`POST
/api/v1/asks/look`, every five minutes the first day, then hourly) and joins with the code it kept. «Отозвать»
withdraws a request (`POST /api/v1/asks/withdraw`). Closing a link closes its waiting requests. An answer given
through `/api/v1/needs` can be taken back, an accepted one until the person has joined; then the request waits again.

The asker's amemo signs the request with the person's own key, for this server, this crystal and this link, valid for
five minutes. When the id of the key is accepted here for a person the server knows, the row says so without «Называет
себя» (Calls themselves): «Просит впустить · автор 128 записей» with «Впустить», or «Доступ закрыт 3 декабря» with
«Вернуть». An active member hears «Вы уже здесь» (You are here already). The code of such a request then lets in only
the same id. A request signed by an id that is not accepted here names only an author: «Называет себя автором 128
записей» with «Это автор»; the window of that answer shows the number in the request over the earlier one. Any other
request has the words «Называет себя: Анна» behind the sign.

Limits: 5 new requests a day from one address (IPv6 per /48), 20 waiting per link (a new one pushes out the oldest),
100 waiting per crystal; beyond that the asker sees «Заявки не принимаются» (Requests are not accepted). A wrong or
closed link and an unknown hash all answer `404`. Every request, answer and answer taken back is in the access log
(`ask`, `ask_answer`, `ask_reopen`).

### Moving the server to another address

Before the old address goes away, the owner opens «О кристалле» in their own amemo, presses «Новый адрес», types the
new address and presses «Подписать». Their amemo signs `{crystal, url, n, id}` with the owner's private key and puts
the statement on the server (`PUT /api/v1/about/moved`; anyone reads it without signing in at
`GET /api/v1/about/moved`). When the server accepts the statement, amemo shows «Готово».
If delivery fails, press «Скопировать» beside «Адрес с подписью» to send it manually or «Повторить» to sign it again.

Each member's amemo remembers the owner's id from the first page that names it and never takes another id from a
later page alone: only the signature of the remembered owner under «Назначить владельцем» leads to the next one. Only a
statement signed by that id, about this crystal, with a larger number and an `https://` address counts; of a former
owner — the last one they signed before the change. Then the crystal's page in Settings shows «Кристалл переехал:
<host>» · «Перейти». Nothing moves by itself. «Перейти» signs in at the new address with the key of the computer, so
one press is enough. A server that does not know the key opens the connect window on the new address, and «Попросите
новую ссылку» (Ask for a new link) says what to do. The copy keeps its connection row and its unsent edits, and the
token of the old address is never sent to the new one. If the old address is already silent, a member can press «Новый
адрес» on that page and paste the address the owner sent: the statement is read there and checked the same way. The
same field takes the copied signed address; then nobody is asked. A crystal kept in brief has «Новый адрес» at
any time and stays in brief at the new address.

The owner can be changed before the move or after it, as long as the former owner signs the change: the server keeps
the signed changes (`owners` on the page and beside the statement, the last 20), and the members' amemo follow them
one by one. A change made on the server's own page, by another administrator or without the password of the key is not
signed. Nor is one made in a plain browser that was not given the code of the computer (`amemo identity`), or for an
id the server named in place of the one your amemo knew («Новый номер: …»). Then the members' amemo still know the former
owner, the new one sees no «Новый адрес», and «О кристалле» says to the administrators who can sign it: «Передачу
подписывает Анна в своём amemo.» Anna opens «О кристалле» on the computer with her key and presses «Подписать» (a
plain browser asks for the code first); the change itself is not repeated. She can do it while she is an administrator
and the key is the same. After several such changes the former owners sign in turn, the earliest first. «Здесь
передачу не подписать.» means that this computer has no open key of the former owner or does not know the id of the
new one. «Передачу подписать некому.» means that nobody can any more: the members who joined before connect to a new
address with an invitation.

The signatures need amemo 0.1.0 alpha 20 on the server and on the members' computers. A server of alpha 19 changes the
owner without one, and a member's amemo of alpha 19 stays with the first owner it remembered.

### A server made again from a bundle

A server set up from an exported bundle holds the records, but none of the old members and devices. So nobody is let in
by themselves, and one crystal link brings everybody back:

1. The owner sets up the server, imports the bundle and makes one crystal link («Ссылки» on «О кристалле»,
   `POST /api/v1/about/links`), then sends it to all members.
2. A member pastes the link into the window that «Перейти» or «Подключить кристалл» opens and presses «Попросить доступ».
3. An administrator answers under «Ждёт вас». A person whose records the bundle holds stands there as «Называет себя автором
   128 записей», because the bundle alone proves nothing about them: compare the numbers in the window and press «Это
   автор». Anybody else gets «Принять». The amemo of an author without a personal key, and a server without its public
   address (`AMEMO_PUBLIC_URL`), cannot sign or check the request: then it is «Принять» first and «Это автор» after the
   member's «Подключить».
4. The member presses «Подключить» and answers «Это кристалл «…», созданный заново?» (Is this …, made
   anew?). After the yes the new copy comes from the server, and the old one stays readable with everything in it.

One record that two servers hold (one bundle on both, or a record published into a second crystal with the mark
«Отметка: есть и в кристалле …») is one row in a member's amemo while the texts are equal; different texts show both
rows, each with the mark «Есть и в кристалле …», until the person says «Одна запись» or «Разные записи». The page of
such a record says «Есть другой текст», and a press opens those two buttons in its versions.

## Keeping a crystal in brief

A member can keep a crystal **in brief** («кратко») instead of **in full** («целиком»): the connection and its token
stay, but no copy of the records is made on the member's computer. Choose **Copy on this computer**
(«Копия на этом компьютере») when joining or on the crystal page. The switch is on by default.
If a local copy already exists, leave it on when joining and turn it off on the crystal page afterwards.

- A crystal in brief is never asked in the background. Its page, a topic, a record, a file of a source and «Искать в
  чужих кристаллах» are each one click, and only that click reaches the server. «О кристалле» opens from the switcher of
  crystals and from the crystal's page in Settings.
- The person's key goes to its server when the crystal is connected and with the next such click after the key
  changes. A computer revoked in «Компьютеры» is closed there first, before anything else is asked; «Повторить» in
  the row of the computer does it at once. The own card, its new version and «Убрать» go with the press; without a
  connection the row says «ждёт связи», and the same press sends it again.
- The server sees what such a member opens and searches, and when. A search asks with `quiet=1`, so this server writes
  no retrieval row and no line of the query journal for it; an older or a changed server may still record it.
- An opened record is kept on the member's computer as a page (at most 200 a crystal, 1.5 MiB each, the oldest goes).
  A page is not a record: it is in no search, map, hint, chat or backup, and it is removed when the crystal is kept in
  full again or disconnected.
- “Save to mine” takes the text of a page into a personal crystal. Links to records that are not on the computer and
  sources whose files are not there are named before anything is written.
- When the server cannot be reached, the kept pages and «Недавние» are still read; everything else says «Нет связи».

### Who edits

When a member opens the editor of a record of the cloud crystal (the pencil), the others see «Анна правит» on that
record at once, readers too; «Анна, Борис правят» for several. Only the pencil is told, never reading: opening a
record sends nothing. The pencil sends the id of the record and nothing of its text. It never locks the record:
anyone may edit beside, and «⋯» → «Скопировать в «Основной»» makes an own record of it. When another saves while the
editor is open, the editor stays. A press writes and sends: «Готово» (Done), Ctrl+Enter or Ctrl+E. It joins the two
changes by itself. Where both changed the same place nothing is sent: the typed text stays on the page with «Есть
правка: Анна» · «Объединить…», which asks for a choice at each such place and then saves. «Отменить» is there for 8 s.
Esc, a link or another page send nothing: the typed text stays in this browser and on the page of its record, with
«Правки видны только вам» · «Отправить». So does a text whose window was closed. The pencil needs no connection: what
was sent without one says «Нет сети» and goes by itself once the server is there. When access ends, «Сохранить у
себя» stands in the place of «Готово» and makes an own record of the text; nothing more is sent to the server.
«Библиотека → Черновики» lists every text that waits, and why.

The channel is `GET /api/v1/live` (`text/event-stream`, feature `live` in `GET /api/v1/sync/state`) and
`POST /api/v1/live`; a client whose stream does not open reads `GET /api/v1/live/editing` every 10 s. It is for
people only: a model, `X-Amemo-Agent` and a token for an agent get 403. Everything of it lives in the memory of the server
process: nothing is written to the database, the log or a backup. Limits: 100 streams per server, 6 per person,
4 records a person edits at once, 10 messages a second. A revoked token or a removed member loses the stream within
5 s. Each own amemo holds one stream per server, however many tabs are open, and closes it 30 s after the last tab;
a crystal kept in brief or disconnected is never asked. After any change on the server the stream says `look`, and
the own amemo exchanges with that server at once instead of waiting for its 30-second turn; each server has its own
exchange and its own pause, so a silent server holds back no other. Caddy passes the stream as it is
(`Cache-Control: no-transform`); the Caddyfile needs no change.

### One text for two people

Two members may write one record together (feature `together`). One asks («Писать вместе»), the one who edits answers,
and the server opens a room: the text of the record as a Yjs document (pycrdt on the server, yjs in the app), its other
fields as whole values, each held by one person at a time. Messages `ask`, `answer` and `room.*` go through
`POST /api/v1/live`; the room's changes and cursors come back through the stream. Only people in the room receive them; a
reader never enters one. A message of at most 3 MiB: a person who comes back sends the document whole. The writer
freezes a version (`room.freeze`) and sends it with `together {room, version}` in `POST /api/v1/submit`: the version
is the writer's, and `atom_revision.together` names who typed with them (`with`) and whether letters of unknown people
are in it (`more`, after a break). Someone who typed and erased is not named. A model or a token for an agent gets 403
`person_required`.

A room lives only in the memory of the server process: nothing of it is written to the database, the log or a backup.
It is made from the current version of the record; what each person typed before goes in as their own typing. It
closes 15 minutes after its last person left, and with every restart of the server; the first one who comes back then
makes it again from the whole document of their editor. A document that comes back adds each letter once, however old
it is, and an erased letter does not return. A version written from outside while a room is open is merged into it; a
single field in dispute keeps the room's value, and every editor sees the field with its current value marked,
and the one of its author under it. A press on one sets it for everybody; a save waits for nobody's choice and writes the
value that stands in the room. Limits: 50 rooms per server, 20 people per room, 512 KiB of text, 30 changes a second per
stream. A text with a `<private>` mark is refused before the room keeps or sends it (422 `private_mark`).

In the app, «Писать вместе» stands on a record of a cloud crystal whose server announced `together`, while another
person edits it: in the open editor, and beside «Анна правит» in reading, where it opens the editor and asks. The other one sees
«Борис хочет писать вместе» · «Да» · «Нет» in the grey line under the title, where everything about the text is said, one
state at a time. Several people are answered at once. After 20 seconds without an answer «Писать вместе» can
be pressed again, and a late yes still opens the text; after a no there is no «Писать вместе» for 10 minutes. A person's
own other computer is only named («Вы на другом компьютере: …»); it cannot be asked yet. Nothing of the text leaves the computer
before both said «Писать вместе». The editor then shows the others' cursors with their names; Ctrl+Z undoes only one's
own typing. The title, the tags, a property or the sources are changed by one person at a time: such a field has the name of
the one who is in it and cannot be typed in meanwhile, and what they set appears in every form. A person who leaves the
field, the record or the connection holds nothing any more. «Готово» writes the text and closes the editor of the one
who pressed it, the others stay; Esc or another page only leaves it, and nothing is asked. The own amemo keeps the
shared text as a draft on this computer (`/api/v1/live/drafts`, a file readable only by its owner) every second, with
the whole document, and on the server's own page the browser keeps it; after a closed tab, a restart or a lost
connection the record shows the text that was left, with one line and «Отправить»; the pencil goes back into the room
with it. The draft goes when the shared text is saved. When the shared text cannot go on («Дальше пишете только вы»), the
text goes on in the ordinary editor and «Готово» writes it as any other edit. When access ends while typing (a removed
member, a reader now, a closed record), the line says «Здесь больше нельзя писать» and why; the text stays with its last
letter and can be typed on, and «Сохранить у себя» makes an own record of it. «Скопировать текст» and «Скачать текст» are
under «⋯» beside it; on the server's own page «Скопировать» stands in its place.

## Documents in a cloud crystal

A published record takes along the cards of the documents it cites, as copies; the own card stays at home whole. Some
fields never leave: the abstract, the note, the keywords, the date of access, the cite label, the address and the call
number. A field written on the server's own page stays there when a member edits the card from their own amemo.
Removing that field sends only its name. A field typed in a new card of a copy stays in that copy even after later
edits on the server. If the server has the same field, its own text appears there.

The publish window lists each card and the files that will go with it. Where the server allows a choice,
«Отправить» (Send) starts checked for pictures. A document file goes only if you tick Send. Records written directly
in the cloud crystal go with the next exchange. Attached pictures go without a separate tick in that exchange and
when you use «Отправить версию» (Send version). Page text and file locations never leave.

The sender or an administrator takes a file back with `DELETE /api/v1/sync/objects/{digest}` (others get
`403 not_yours`; the person's own amemo asks it with `DELETE /api/v1/crystals/{id}/files/{digest}`): the records stay,
and the members learn it from the journal. When two members hold one work, their cards become a pair and are compared
by fields: the summary of the crystal counts «Документы изменены у вас: N», «Документы новее в кристалле: N» and
«Документы, нужно посмотреть: N».

Members need amemo 0.1.0 alpha 19 for records with cards; an older member's exchange stops with a sign from the server
(the first card in the crystal sets it), and their data stays whole. An older server is named in the window as «Обновите
сервер.» (Update the server), and nothing is sent to it. The same words stop an edit of a card on a server that would
erase such a field (0.1.0 alpha 19).

## Known limits

These are known and accepted for now. Plan around them.

- **The access log is not a complete record of refused attempts.** Refused sign-ins and refused joins are summarised:
  at most one row per client address (IPv6 per /64) and action in ten minutes, and at most ten refusal rows a minute
  for the whole service. A flood of refused requests from many addresses uses up that budget, and the refusals it
  crowds out are only counted (`suppressed_before` on the next written row, which may belong to another address).
  Refusal rows are also deleted after 30 days or beyond the newest 20 000, so a long flood pushes older refusal rows
  out early. Rows about joins, invitations, tokens, role changes and removals are never dropped.
- **Refused sign-ins still cost a database lookup.** Every request with a token is checked against the database
  before the per-address limit applies, so that a valid token is never blocked. A flood of made-up tokens therefore
  keeps the database busy even from an address that is already over the limit, and refused joins do the same (each
  also waits half a second). If the server is attacked, limit requests at the proxy. Caddy's core has no rate limit;
  build Caddy with the `caddy-ratelimit` module and give it a limit per client address, for example:

  ```dockerfile
  # deploy/team/Caddy.Dockerfile
  FROM caddy:2.11.9-builder AS builder
  RUN xcaddy build --with github.com/mholt/caddy-ratelimit
  FROM caddy:2.11.9
  COPY --from=builder /usr/bin/caddy /usr/bin/caddy
  ```

  ```caddyfile
  {
  	order rate_limit before reverse_proxy
  }

  {$AMEMO_DOMAIN} {
  	rate_limit {
  		zone per_client {
  			key {remote_host}
  			events 120
  			window 1m
  		}
  	}
  	reverse_proxy amemo:8767 {
  		header_up -Forwarded
  		header_up -X-Real-IP
  		transport http {
  			keepalive 2s
  		}
  	}
  }
  ```

  In `docker-compose.team.yml`, replace `image: caddy:2.11.9` with `build: {context: ., dockerfile:
  deploy/team/Caddy.Dockerfile}`. Pick `events` so that your busiest member (the web interface makes several requests
  per screen) stays well below it. A connection limit on the host firewall (for example `nft` or `ufw limit` on
  ports 80 and 443) works too. Neither is set up by default and neither is tested in CI.
- **Restoring an older backup reports members and roles but does not reconcile them.** The restored server has the
  members and roles of the moment of the copy, and the access log has no events after it. `amemo backup restore`
  prints the active members with their roles and the time of the copy. Before sending any invitation, the
  administrator must check by hand, against their own records of what happened after that time:
  - every member removed since the copy: remove them again (`amemo team remove UID`);
  - every role changed since the copy, especially administrators demoted since: set it again (`amemo team role UID
    ROLE`);
  - every invitation sent since the copy: it no longer exists; send a new one only if it is still wanted.
  Only then create device invitations for the remaining members (`amemo team invite --member UID`).
- **Probing person ids with one valid code.** Someone holding a valid invitation code can learn whether a person id
  is already known in this crystal (`409 identity_taken`); the code is not spent. An id known only as the author of
  imported records is refused with an ordinary invitation too (`409 known`); only an invitation made for that author
  admits it. Each such answer counts toward the
  per-address limit of refused joins, but these probes are not written to the access log.
- **A service that was already running when `amemo team init` ran** keeps accepting the old tokens file for up to
  one second before it notices team mode and answers `503 team_restart`. Reading the mode on every request would add
  a database query to every request of every local service, so the check runs at most once a second. Run
  `amemo team init` before starting the service, as in "Start", and this does not arise.
- **Synchronisation covers the main crystal of the server only.** A crystal an administrator creates on the server
  besides it is not sent to members, and a link from the main crystal into it does not reach their copies.
- **The kinds of a cloud crystal come from its server.** The exchange brings them to the members' copies; a member's own
  kinds stay at home. When they change while a member has unsent changes, the exchange stops until the member presses
  «Принять виды сервера» (Take the server's kinds) on the crystal's page in Settings; nothing unsent is lost.
- **The kinds are checked when a record is written through the check.** A bundle import or a migration by an
  administrator brings records of any kind, and an edit that keeps an old kind passes after the list is narrowed.
- **Upgrading keeps the kinds a team already uses.** A crystal that holds records when this release is installed
  accepts the default four kinds plus every kind already in it (`upgraded_at` in `GET /api/v1/crystals/{id}/kinds`).
  A queued record of a kind outside the list is rejected with the reason and stays with its author, editable and
  movable to a personal crystal. A device whose server is older and sends no list does not restrict by kind.
- **A unit that refers to a record the server refused is not sent** and keeps the reason `depends_on_rejected`; fix
  that record and send it again. Links to records queued earlier in the same exchange travel with their source.
- **A deviation supersedes only when it first becomes verified**, and only through the `supersedes` links it has at
  that moment. A link added later, an edit of the deviation or a confirmed audit item supersedes nothing; a record
  the deviation superseded once and a person restored stays restored. Supersede a record by hand (its status) or
  write a new deviation.
- **Trusting a project stops agents that work through amemo's own interfaces, not a program that imitates the
  browser.** The app gives the person's session cookie to any request that says it comes from the app's own page
  (`Sec-Fetch-Site: same-origin`); a process that runs as you on your machine can send that header and then trust a
  project. No MCP tool, CLI command or hook grants trust, so an agent that uses amemo's interfaces, or a repository
  file that tells it to, cannot. Limiting the cookie to the page itself would only raise the effort, not change this
  limit, and it would break the development setup, so it is not done. With a tokens file nobody can trust a project
  (it fails closed). `amemo project untrust` withdraws this repository only; `--all` withdraws every repository of
  the crystal. At most 20 requests wait; the oldest drop out, and a declined one is not shown again.
- **A model holding a member's token without `X-Amemo-Agent` acts as that person**: it can accept deviations (and so
  supersede records), write personal kinds into the cloud crystal, move the read mark, and with an administrator's
  token change the kinds. It cannot trust a project binding: only the app does that, under your session. Give agents a token only on a device you trust with your
  own access.
- **News of a status change at the very moment of the read mark may be listed twice**, never missed.
- **Records written without a network go to the server with their current version only.** Earlier local versions
  of such a record stay in the history on the author's device. The author's device keeps its own time and batch of
  the versions it sent; other members see the server's.
- **A member whose amemo was offline across a restore of the server** keeps records the server no longer has. They
  are not sent again until the member reconnects (`amemo remote remove`, then `amemo remote add` with a device
  invitation): the first exchange then marks what the server has and sends the rest as new records, each with its
  current version only.
- **After the server is restored and has moved on by two or more edits**, a version of yours that the restored
  server lost may not be counted as lost: its number is taken, and the server's version with that number is set
  aside. The crystal stays marked incomplete (`partial` in `amemo remote status`), the record is listed as
  incomplete, and your text is never deleted. To resolve it, open the record's history on your device, copy the text
  of your version and make it an edit on the server (or a new record); the server's later edits then arrive and
  your version stays in the history.
- **Uploading a file to a path where another file already lies** answers 409, which tells a member that some file is
  there; the file itself is neither read nor served.
