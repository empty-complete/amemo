# amemo service

[Справка на русском](service.ru.md) · [Back to README](../README.md)

This page is about the amemo service on your own computer or server: how to start it, who may use it,
updates, Docker, scan recognition and semantic search. The commands are in [the CLI reference](cli.md),
agents in [agents.md](agents.md), and the server for several people in [team-server.md](team-server.md).

## Starting the service

The HTTP service serves the [v1 contract](api/http-v1.openapi.yaml) at `/api/v1`, the MCP server at `/mcp` and
the web UI at `/ui`. The Windows app starts it by itself. Otherwise run `amemo serve` (or `python -m amemo.service`):

```bash
# not needed when amemo.toml already names the database (amemo init --dsn or amemo setup)
export AMEMO_DSN=postgresql://amemo:amemo@127.0.0.1:5435/amemo
amemo serve      # http://127.0.0.1:8767; --host and --port change the address; in a checkout: .venv/bin/amemo
```

Then open <http://127.0.0.1:8767/ui/>. `/ui` needs the web package `amemo[web]`. Without it `/ui` answers 404 with a
hint, and the API works as usual.

`GET /api/v1/records/counts?by=author,tag` counts visible records for each value under the other filters.
Tag counts also require every selected tag. Use `q` to find values by part of their name, ignoring case.

## PostgreSQL

amemo needs PostgreSQL 18 with pgvector. There are three ways to get it.

- **Docker.** In a clone of the repository `docker compose up -d --wait db` starts PostgreSQL 18 with pgvector on
  `127.0.0.1:5435` (user, password and database `amemo`). Then `amemo init --dsn
  postgresql://amemo:amemo@127.0.0.1:5435/amemo` prepares the database and remembers the address.
- **Native install.** [install-agent.md](install-agent.md), step 3, has the steps for Linux, macOS and Windows.
- **Your own server.** Give its address to `amemo init --dsn`.

`amemo init --dsn` remembers the connection string in `~/.config/amemo/amemo.toml` (mode `0600`). If that file already
exists, the command does not change it. Set the folder with the documents amemo cites in the same file
(`docs = "/path/to/folder"`) or in Settings → Documents → Documents folder. Without it, records that name a
file by its path from the root of this folder are not accepted; a document added to amemo can be quoted without it.

### Own PostgreSQL in a data folder

You need PostgreSQL 18 programs with pgvector. On Debian and Ubuntu these are the packages `postgresql-18` and
`postgresql-18-pgvector` from PGDG. On Windows the EDB archive has no pgvector and you build it separately
([install-agent.md](install-agent.md), step 3); the Windows installer is easier. The command `amemo setup` itself
needs no Docker, no system service and no administrator rights:

```bash
amemo setup --pg-bin /usr/lib/postgresql/18/bin --docs ~/Documents --agents claude-code
```

It creates a cluster in `~/amemo-data/pg` (role `amemo` with a random password, `127.0.0.1` only, the first free port
from 5436). It writes `amemo.toml` with the connection string, the file store, the state and the backups under
`~/amemo-data`, starts the cluster and prepares the database like `amemo init`.

- `--agents` takes `claude-code`, `claude-desktop`, `codex`, `cursor`, `vscode`, `opencode`, `gemini` and `kimi`,
  separated by commas. A program that refuses does not stop the setup: the report names it, and you connect it later in
  Settings → Apps. `--docs` sets the documents folder.
- `--embed` turns on semantic search: it needs the package `amemo[web,embed]` and downloads the model (about 250 MB)
  without asking. `--ocr rus,eng` turns on scan recognition. Only a person can run `--embed` and `--ocr`, not an agent.
- `--restore FOLDER` begins with the newest whole copy of the auto backup in this folder, also only by a person. The
  computer takes the person of the copy (`agent` in `amemo.toml`), and auto backup goes on into the same folder. Only
  the empty base that setup made is replaced: with a record, a folder of yours or a Pass Card in it, or with another base
  in `dsn`, setup refuses. A restore that was cut leaves nothing or a whole base. The private key is not in a copy: enter
  it in the step «Your Pass Card» or make a new one. Connect cloud crystals and programs again.
- A second run continues where the first stopped and keeps the password. If `amemo.toml` was not made by this command
  (for example, by `amemo init --dsn`), setup stops with an error and does not change the file: name another file in
  `AMEMO_CONFIG` or move the old one.
- After a reboot run `amemo pg start`, then `amemo serve`. `amemo pg stop` and `amemo pg status` also exist. Backups use
  the same `pg_bin`. The Windows installer runs this command.

## Who may use the service

- **Local trust.** By default the service listens on `127.0.0.1` only. It answers only to its own name in `Host`
  (`127.0.0.1`, `localhost`, `[::1]`, the bind address) and only to its own page or `AMEMO_UI_ORIGINS` in `Origin`.
  Writes take JSON. File uploads and dictation use their own formats and work only from the interface page (the
  `Origin` header is required).
- **The person's cookie.** The web UI gets a person cookie, new on every start. When you type the address into the
  browser, the page itself gets no cookie: the UI's first `fetch` to `/api/v1/session` receives it. After a restart
  of the service an open window takes the new cookie by itself. A write with the earlier cookie does not become a
  write of a model: the answer is `403 session_old`, nothing is written, and the window repeats the request as the
  person. Requests without the cookie (scripts, agents) write as a model, and their writes go through the checks. In
  every crystal such a program may do what you allowed it: by default it reads and writes your own crystals and only
  reads cloud ones. It names itself in the header `X-Amemo-Agent`; without the header it has the rights of every
  other program. While a crystal is closed to it, requests that do not tell the crystals apart (maintenance,
  statistics of the whole base) answer `403 forbidden`. This is a rule for honest programs, not a lock: a program
  under your account can still ask for the cookie or read the database.
- **Sites.** While the address on the internet is open for Claude Cloud, ChatGPT Cloud and keys made for the internet,
  the service also listens on `127.0.0.1:8768`. `AMEMO_CLOUD_PORT` changes the port, and `off` disables it.
- **Access key.** An app with an access key (`Authorization: Bearer amk_…`) reaches only `/mcp`, with the right the
  person gave the key in each crystal. A wrong or deleted key, or any other `Authorization` at `/mcp`, answers `401`:
  such a request never passes as a program of this computer. A key made for this computer does not work from the
  internet. A key limits the app that uses it; it does not lock amemo from other programs on this computer.
- **No proxy.** A personal service on `127.0.0.1` cannot be opened through your own proxy: requests with
  proxy headers (`X-Forwarded-For` and others) get `403 forwarded_request`. For sites there is Settings → Apps, for
  several people a [server](team-server.md).
- **Access by tokens.** With `AMEMO_TOKENS` (a `0600` file with token hashes) every API request needs
  `Authorization: Bearer <token>`. `amemo token create person:NAME` issues a token. A token made with `--read-only`
  only reads: writes answer `403 read_only`. `/health` and the UI's static files stay public. A `--host` other than
  loopback without tokens is refused; `--no-auth` allows it for a closed network and prints a warning. The service
  reads the tokens file at start, so restart it after you issue or revoke a token.
- **Behind a name.** With `--host 0.0.0.0` (for example, in docker compose) list the names clients use in
  `AMEMO_ALLOWED_HOSTS`: `AMEMO_ALLOWED_HOSTS=amemo` accepts `Host: amemo:8767`. List only names you control: a name a
  browser can resolve to someone else's address opens the service to DNS rebinding.
- **Several people.** For them there is a server with a cloud crystal: invitations, roles, HTTPS. See
  [team-server.md](team-server.md). The tokens file has no effect on such a server.

## State

`AMEMO_STATE` (`~/.local/state/amemo`) keeps drafts, the update state and dictation models. Bundles you exported or
uploaded for import stay there for 24 hours and take up to `AMEMO_STATE_QUOTA` per owner (10 GiB). Pictures that texts
show by their address stay in `pictures`, up to 500 MB: the longest unread go first, and no backup or exchange takes
them. Attachments of records go to the documents folder and are not deleted; PDFs and other documents are not copied.
The query log is `AMEMO_STATE/queries.jsonl`; `AMEMO_QUERY_LOG=off` turns it off. The service writes its own log to
stderr.

Catalyst keeps original documents, including private passages, in `AMEMO_STATE/chat-files/<base_id>/` until the
conversation is deleted. Pictures expire after the exchange. A sweep removes unused uploads after 24 hours.
Backups omit these files. If a restored database has no reference to a sent document, the service waits 24 hours
from the first sweep that found it missing before removing the document. Restoring the reference resets that timer.

A thought you saved while the service was stopped becomes a record when the service starts or the app opens. A thought
you did not finish is kept there too, but it does not become a record by itself: it stays a draft until you save it. A
text on the page of a record, old or new, is saved when you finish writing or leave the page.

## Updates

The service watches the [GitHub releases](https://github.com/empty-complete/amemo/releases) of amemo: at start and
every 6 hours, quietly when there is no network. A pre-release (`a`, `b`, `rc`) follows pre-releases too; a stable
version follows stable ones only.

Installed with pipx, `uv tool install` or pip in a venv, amemo updates itself by default. The new version is first
installed into a temporary venv and checked against your database (migrations run in a transaction that is rolled
back). If there are new migrations but no PostgreSQL 18 client for a backup, the update is not installed. Then the
exact version is installed in place. After 2 minutes without requests the service makes a backup, if migrations are
needed, and restarts. **Restart** in Settings → General skips the two-minute wait. The service still waits for
requests and backups to finish.

The service does not retry a version that failed. The reason and the **Retry** button are in Settings → General →
Version. A running `amemo mcp` process answers the next call, adds "amemo was updated … — restart the
agent" to the answer and exits. Restart the agent after that.

```bash
amemo update             # check now: current version, latest release, what happens next (--json)
amemo update install     # install the available version now (a person only)
amemo update auto off    # stop updating by itself; the same in the web: Settings → General → Update by itself
```

- **The Windows app** updates itself and the service: it checks releases at start and every 6 hours. The switch is
  **Update automatically** in the menu of the amemo tray icon. If amemo on Windows was installed with pipx, uv or pip,
  restart the service yourself after an update.
- **Turn it off for good** with `auto_update = false` in `amemo.toml` or `AMEMO_AUTO_UPDATE=false`: the service then
  only reports that a new version is available. The switch in the web UI is stored in `AMEMO_STATE/updates.json`, not
  in `amemo.toml`.
- **Docker and source checkouts** are not updated by the service, it only reports the new version. The first start of
  the new version changes the database and makes no copy, so run `amemo backup create` first (in Docker:
  `docker compose exec amemo amemo backup create`, with the web UI
  `docker compose exec amemo-web amemo backup create`). For the image: `git pull`, then
  `docker compose up -d --build amemo` or, if you run the web UI,
  `docker compose --profile web up -d --build amemo-web`. For a checkout: `git pull` and `pip install -e .`. Update a
  wheel from a local file the way you installed it. `pipx run` takes the latest version at its next run.
- **Rollback.** Database migrations are not undone. To return to the previous version, run `amemo update auto off`
  first, or amemo updates itself again. Then stop the service, install the previous version, create an empty database,
  set it as `dsn` in `amemo.toml` and restore the backup taken before the update: `amemo backup restore FILE`. FILE is
  the `.json` beside the `.dump` that `amemo backup create` prints; keep both. Records written after the update are
  lost. The Windows app cannot go back this way. In Docker the address of the database is fixed: check out the
  previous tag and build it, stop the service, empty the database with `dropdb` and `createdb` in the `db` container
  and run `docker compose run --rm amemo amemo backup restore /var/lib/amemo/backups/NAME.json` (with the web UI
  `amemo-web` instead of the first `amemo`). Deprecated API parameters are marked in the
  [contract](api/http-v1.openapi.yaml).

## Writing from the web

- **Forms from templates.** Each record kind has its own form. Fields come from the template's rules, so the form
  asks for what amemo will check. `GET /templates` returns the forms of one crystal's kinds (`crystal`, the main one by
  default), and `view=library` those of the whole installed library. How a pack template sets the form (the `ui`
  block) is in [amemo/packs/README.md](../amemo/packs/README.md).
- **Record text.** A pack template can set `ui.style` for reading and editing. It accepts only `font` (`text` or
  `mono`), `size` (`text` or `small`) and `width` (`text` or `wide`). Each defaults to `text`. For each key the last
  template that sets it wins. The style stays in the template.
- **Your own kinds.** A person creates a kind in Settings → Atoms → Record kinds, **New kind**. The page of a kind is a
  name, properties and the text of a new record, and each field is saved when it is left. A saved kind, and every later
  change of it, works at once in all crystals of this computer that belong to no server. A crystal where the same code
  is another kind stays as it is, and so does one whose kinds come from Git, unless it is the main one. The kinds of a
  cloud crystal are the ones of its server. On a team server your own kinds stay in the library: a crystal takes them in
  Settings → Crystals → the crystal → Kinds file → Ready-made kinds → Add → My own set. Your kinds are stored in the database
  as the `mine` pack, one for all its crystals, and pass the same checks as a pack from files. A kind can be deleted only while it has no records
  (`409 template_in_use`); a taken code is refused (`409 template_exists`). If the kind was changed in another window
  meanwhile, the save answers `409 kind_changed`. Only a person creates, edits and deletes kinds.
- **Text of a new record.** A kind can have a starting text (`start`): a new record begins with it. A pack sets it as
  the hint of the field `body` in the `ui` block. On its page in the settings a kind out of the box also takes a text and
  properties of your own (`PUT /templates/{code}/page`): they work in your own crystals, stay after an update and never
  leave this computer.
- **Records between crystals.** A crystal takes only records of the kinds it has. A move, a merge or a publication into
  a crystal without the kind is refused as a whole with `409 kind_missing`, which names the crystal and the kind.
- **Kinds in bundles.** A bundle made with `with_packs` carries your kinds and the crystal's schema. If the target
  crystal lacks a kind of that schema or asks something else of its records (other names and texts do not count), the
  import answers `bundle_ontology_mismatch`: first apply the schema from the bundle in
  Settings → Crystals → the crystal → Kinds file. The same kind code with other content is a `bundle_pack_conflict`.
- **Files.** The **Add a file** button on the Capture screen does not copy a PDF or another document: amemo finds the
  file on the disk or holds it until you name its place. Any other file goes into the documents folder, by default as
  `Загрузки/<file name>`. Set the folder in Settings → Documents → Documents folder or in `AMEMO_DOCS`. If
  another file is already at that path, it stays as it is and the upload answers `409 object_path_taken`. Without a
  documents folder the answer is `503 docs_unavailable`. In the API this is `POST /objects` (multipart, the `Origin`
  header is required); `GET /objects?q=` finds files by part of the name or path.
- **Cards in a cloud crystal.** The abstract, the note and other fields of a card that never leave a computer stay as
  they are on the server when a member edits the card from their own amemo: `home_removed` names the ones that person
  took out, and if the server is older and would erase them, the answer is `409 card_home_old` and nothing is sent.
  Such a field typed in a new card here stays in the text of this copy under every later text of the server, until the
  person takes it out; the server and the other members never have it. While the server has the same field itself, its
  text is shown; the own one stays in the versions of the card and is back when the server's goes.
- **Tasks for agents.** On the file page, expand **Not parsed yet** and select **Ask an agent**. A
  connected agent takes it when it asks for tasks over MCP (`amemo_tasks`); no agent starts by itself. An agent holds a
  task for 30 minutes, then another one can take it. `amemo tasks list` shows the tasks, `amemo tasks cancel ID`
  cancels one.

## Dictation

On the Capture screen, select the microphone beside the thought field. If there is no model yet, **Settings →
General → Dictation** opens. Download **Fast** (148 MB), **Normal** (486 MB) or **Exact** (1.6 GB).
A model you downloaded before, such as Tiny, stays in the list and keeps working. Choose automatic language
detection, Russian or English. Select the microphone again, dictate the thought and finish the recording.
The text appears at the cursor, and you can edit it before saving. One recording lasts up to three minutes. If the
speech was not recognised, **Again** retries with the same sound. **Cancel** drops it.

On a record, use **Ctrl+R** (**Command+R** on a Mac). In the editor, dictation goes to the current cursor.
Starting from a form field moves the cursor to the end of the body. **Done** or **Ctrl+Enter** (**Command+Enter**
on a Mac) waits for recognition before saving. If the recording breaks off, the editor stays open with
the words it caught and a warning. If you switch pages or tabs in amemo, the sound stays in memory.
Open the same editor and choose **Again** to finish the dictation. The voice shortcut also offers the
interrupted recording first. If you lose write access, recognised words stay in a local draft.
If the record form is still loading, amemo keeps the sound in memory instead.

When reading, you can speak a change if an agent is available and allowed to read the text. Press **Enter**
to finish speaking, review the marks, then press **Enter** to accept. If recording stops on its own, the
order waits in the strip for **Enter** before it goes to the agent. **Escape** cancels. In the editor,
**Tab** switches between dictation and a change while recording. Source mode only takes dictation.

Beside **Another model**, select **Add**. Enter a link to a public multilingual faster-whisper (CTranslate2)
model on Hugging Face, or its short name, such as `Systran/faster-whisper-medium`. A GitHub project with a
model zip in a release also works. Select **Check** to see the size and whether the model fits. Select
**Download** to get the model files. amemo verifies any checksums the site supplies and runs the model once.
A failed download leaves nothing on the disk.

To remove a model, open **⋯ → Remove from this computer** and, if it is in use, choose a replacement or
**No dictation** before you select **Delete**.

The speech engine is part of the Windows app and of `amemo[web]`. amemo asks these sites only about a model you name
and downloads it only when you select **Download**; the files are in `AMEMO_STATE/speech`. Audio is processed in the
memory of the computer that runs the service and is not saved. The microphone needs localhost or HTTPS and the
browser's permission. A server with a cloud crystal has no dictation: dictate in your own amemo.

## Docker compose

`docker-compose.yml` runs the database and the service for one person on this machine; settings live in `.env` (copy
`.env.example`), the file itself holds no secrets. The server for several people with a cloud crystal and HTTPS is
another file, `docker-compose.team.yml`; the setup is in [team-server.md](team-server.md).

```bash
cp .env.example .env                          # set AMEMO_PG_PASSWORD and AMEMO_AGENT
docker compose up -d --wait amemo              # PostgreSQL 18 + pgvector and the service on http://127.0.0.1:8767
docker compose exec amemo amemo doctor
docker compose --profile web up -d --wait amemo-web   # the same with the web UI at /ui (instead of amemo)
```

- **Database password.** `AMEMO_PG_PASSWORD` is used only when the database is first created. If you already ran
  `docker compose up -d --wait db`, the password is `amemo`. Keep it in `.env` or first change it in the database:
  `docker compose exec db psql -U amemo -c "ALTER ROLE amemo PASSWORD 'new password'"`.
- **Inside and outside.** The service listens on `0.0.0.0:8767` inside the compose network and is published only on
  `127.0.0.1:8767`. `AMEMO_ALLOWED_HOSTS=amemo` lets other containers call it as `http://amemo:8767`.
  `AMEMO_PUBLISH_PORT` in `.env` changes the port on this machine.
- **Login.** Without `AMEMO_TOKENS` the service runs with `--no-auth`: anyone who reaches the port reads the crystal
  and writes to it, also in your name. That is why the port is open only on `127.0.0.1`. To turn on sign-in by tokens,
  issue a token (`docker compose exec amemo amemo token create person:me --file /var/lib/amemo/state/tokens`), set
  `AMEMO_TOKENS=/var/lib/amemo/state/tokens` in `.env` and run `docker compose up -d amemo`.
  `docker compose restart` does not read the new `.env`.
- **Volumes.** `amemo-pg` (database), `amemo-objects` (file store), `amemo-state` (bundles, query log, tokens, models),
  `amemo-backups` (`docker compose exec amemo amemo backup create`; the image has the PostgreSQL 18 client).
- **Auto backup** sees only what is mounted into the container. Mount a folder of the host: `/mnt/nas/amemo:/backup` in
  `volumes` of the service. Then choose `/backup` in Settings → General → Backup. To restore, empty the database as in
  **Rollback**, connect an empty volume in place of `amemo-objects` and run
  `docker compose run --rm amemo amemo backup restore /backup`.
- **Documents.** `AMEMO_DOCS_DIR` mounts your documents folder read-only. So files cannot be added through the web UI
  in this setup: put them into this folder yourself.
- **Health.** Both the image and compose check `/health`; `docker compose up --wait` waits for it.
- **Profile `web`.** `amemo-web` is the same service with the web UI. They share the port and the volumes, so run
  either `amemo` or `amemo-web`. If `amemo-web` is running, use its name in the commands too:
  `docker compose exec amemo-web amemo doctor`.
- **Semantic search.** Build the image with the fastembed package and create the container again:
  `docker compose build --build-arg AMEMO_EXTRAS=embed amemo`, then `docker compose up -d --wait amemo` and
  `docker compose exec amemo amemo embed enable --yes`. For the web UI use `amemo-web` instead of `amemo`. Give
  `--build-arg` at every new build: `docker compose up -d --build` builds the image without fastembed. The model is on
  the `amemo-state` volume and survives a rebuilt container.
- **Scan recognition.** Set `AMEMO_OCR_LANGS="rus eng"` in `.env` and rebuild the image:
  `docker compose up -d --build amemo`. The languages are downloaded during the build and cannot be added from the app
  in the container. Empty means an image without OCR. Without compose use `--build-arg OCR_LANGS="rus eng"`.

## Scanned PDFs (OCR)

A scanned PDF page is an image without a text layer: a quote from it can be checked only after the page is recognised.
Recognition (OCR) is optional. Without it everything works, and scanned pages are reported as having no text.

In Settings → Documents, turn on **Read scans**. You can also use the terminal.

```bash
amemo ocr install rus eng            # download languages and turn OCR on (or: amemo init --ocr rus,eng)
amemo ocr install deu --quality best # more accurate, several times larger files
amemo ocr list                       # mode, languages, data folder
amemo ocr remove deu
```

- **What is installed.** Recognition runs in the Tesseract library built into PyMuPDF: no `tesseract` program is
  needed, only the `.traineddata` language files. `amemo ocr install` downloads them over HTTPS from
  [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) (the default, `--quality fast`) or
  [tessdata_best](https://github.com/tesseract-ocr/tessdata_best) (`--quality best`) into `ocr_data`
  (`~/.local/share/amemo/tessdata`) and writes `ocr = "tesseract"` and `ocr_languages` to `amemo.toml`. Running it again
  downloads nothing; `--force` downloads anew.
- **Languages.** tessdata codes: `rus`, `eng`, `deu`, `fra`, `chi_sim` and any other from the repository. `rus` and
  `eng` are recognised by default.
- **Settings.** Switch **Read scans** on or off under Settings → Documents. Choose the languages under
  **Scan languages**. amemo downloads missing language data when you choose a language.
  In `amemo.toml`, `ocr = "tesseract"` — recognise,
  `ocr = "none"` — do not, no key — recognise when language data is found. `ocr_languages` is the list of languages,
  `ocr_data` the data folder. The variables `AMEMO_OCR`, `AMEMO_OCR_LANGUAGES` (languages separated by `+`, comma or
  space) and `AMEMO_OCR_DATA` override the file; a mode or languages set by a variable cannot be changed in the app.
- **System Tesseract.** `apt install tesseract-ocr-rus`, `brew install tesseract-lang` or `TESSDATA_PREFIX` work too:
  they are used when `ocr_data` has none of the needed languages.
- **Who installs.** Only a person: a model gets exit code 2 from `amemo ocr install` and `remove`, since they change
  the installation.
- **Checking.** `amemo doctor` shows an OCR line: mode, languages and folder, and warns when `ocr = "tesseract"` but
  there is no data.

## What the service asks on the internet

By itself the service checks for new versions of amemo at start and every 6 hours (`api.github.com`, and `pypi.org`
for a newer version) and exchanges with the servers of the connected cloud crystals. A picture you typed into a text
by its address, `![](https://…)`, is fetched when you read the text. While **Work in the background** is on, the daily
pass and the reading of new notes ask the model: with an API key at `api.anthropic.com` or `api.openai.com`, otherwise
through the program you signed in to. Each other request below starts with a press in the app, so a firewall must let
it through only if you want that button to work. The requests go from the service, by an API key also from Claude Code
and Codex, which it starts. They name `amemo/<version>`, except those to a model, and carry no e-mail.

| Button | Address | What leaves |
|---|---|---|
| **Look up online** on a card or **Fill in cards…** in **More** | `doi.org` and the registry of the DOI, `export.arxiv.org`, `openlibrary.org`, `api.crossref.org` | the DOI, arXiv number, ISBN or title of that card |
| **Retracted works…** → **Check** in **Documents** | `gitlab.com/crossref/retraction-watch-data` | amemo downloads the list and compares it locally, also on **Try again** |
| **Download** when a CSL file needs a parent style | `raw.githubusercontent.com/citation-style-language/styles` | the name of the parent style |
| **Download** in Settings → General → Dictation | `huggingface.co` and its file hosts `*.huggingface.co`, `*.hf.co`; for a GitHub link `api.github.com`, `github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com` | the name of the model |
| the card of a search in the talk with Catalyst → **Search** | `www.ebi.ac.uk` (Europe PMC) and the page whose address you gave | the words in the field **Words sent to Europe PMC** |
| **Account** → **Add a key…** in Settings → Catalyst, then work by this key, in the background too | `api.anthropic.com` or `api.openai.com` | the key; with work, the question or the task and the records for it |
| **Check** of an own model, then questions to it and voice edits | the address you gave | a sample question; then the question and the records for it, or the draft you change |
| **Search other people's crystals**, a topic or a record of a crystal kept in brief | the server of that crystal | the query, or what you open; your public key and the closing of a lost computer, while they wait |
| **Ask** on the page of a crystal link | the server of that link | your name, the message, a hash of the code |
| **Show** in the place of a picture that an agent, another person or an import wrote by its address, or that came with a pasted text, or nobody here knows who | the site of the picture | the whole address, as the row shows it |

A site gives a picture once: the copy stays here for everybody on this computer; **Retry** asks again. Only `https`,
port 443 and public addresses are asked, with no cookies and no page address; what comes must be PNG, JPEG, GIF or WebP
up to 10 MB. For a cloud crystal opened on its server the server asks.

Zotero is asked at `127.0.0.1:23119` only while Zotero is on in Settings → Documents → Bibliography. A server that this
amemo asks without a connection must be `https` with a public address; `AMEMO_OUTSIDE_PRIVATE` (key `outside_private`)
names the servers in a private network that are allowed anyway ([team-server.md](team-server.md)).

## Semantic search

Codes and search by words work out of the box. Semantic search finds records by meaning, across languages. It runs on
your computer: a multilingual model (`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` through fastembed,
about 250 MB) computes a vector for each record, and nothing leaves the machine.

The Windows installer installs semantic search together with the program; there is nothing to do. With pip, pipx or
uv it is optional: the model is downloaded only when a person allows it.

```bash
pipx install 'amemo[web,embed]'      # or uv tool install; embed adds the fastembed package
amemo embed enable                   # asks, downloads the model, embeds every record, switches the search on
amemo embed status                   # active model, how many records have a vector, what to do next
```

- **What `enable` does.** It checks the database and the package, then downloads the model into `AMEMO_MODELS` (by
  default `~/.local/share/amemo/models`; `FASTEMBED_CACHE_PATH` works too). It asks first; where nobody can answer
  (`--json`, scripts, CI) pass `--yes`, otherwise nothing is downloaded and the exit code is 2. Then it registers the
  model in the database, computes a vector for every current record and makes the model active.
- **New records.** The running service computes them itself: within about half a minute a new or changed record gets
  its vector. If the database has no active model but the model files are already on disk (a restored or moved
  database), the service switches the search back on; it never downloads anything. Without a running service run
  `amemo embed enable` again: it downloads nothing and embeds only the records added or changed since.
  `amemo embed status` shows how many lack a vector; `GET /api/v1/search?…&coverage=1` counts the share as
  `embedding_coverage`.
- **Who enables.** Only a person: a model gets exit code 2 from `amemo embed enable`, since it downloads a model and
  changes the installation. `amemo embed status` is for everyone.
- **Turning it off and on.** Settings → General → Search by meaning. The same in `amemo.toml`:
  `backend = "none"`. `amemo embed enable` turns it back on. The variable `AMEMO_BACKEND=none` overrides both: while
  it is set, neither the app nor the command can turn the search on. Without semantic search, search by words keeps
  working and results say `semantic: unavailable`.
- **Checking.** `amemo doctor` shows a `semantic search` line: the active model and the share of records with a
  vector, or why the search is unavailable and which command fixes it. In the app the same state is in Settings →
  General.
