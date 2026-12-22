<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/banner-dark.svg">
    <img alt="amemo — another memory" src="docs/assets/readme/banner-light.svg" width="100%">
  </picture>
</p>

<h3 align="center">Shared memory for people and AI agents.</h3>

<p align="center">
  Write a thought while it is fresh. Keep it alongside your agents’ observations.
  When a claim comes from a document, its citation leads back to the passage.
</p>

<p align="center">
  <a href="https://github.com/empty-complete/amemo/actions/workflows/ci.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/empty-complete/amemo/ci.yml?branch=main&label=tests&style=flat-square"></a>
  <a href="https://github.com/empty-complete/amemo/actions/workflows/web.yml"><img alt="Web UI" src="https://img.shields.io/github/actions/workflow/status/empty-complete/amemo/web.yml?branch=main&label=web%20ui&style=flat-square"></a>
  <a href="LICENSE.txt"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-2a78d6?style=flat-square"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776ab?style=flat-square&logo=python&logoColor=white">
  <img alt="PostgreSQL 18 with pgvector" src="https://img.shields.io/badge/PostgreSQL-18%20%C2%B7%20pgvector-4169e1?style=flat-square&logo=postgresql&logoColor=white">
  <img alt="Status: early development" src="https://img.shields.io/badge/status-early%20development-eb6834?style=flat-square">
</p>

<p align="center">
  <a href="#download"><b>Download</b></a> ·
  <a href="#install-with-your-agent"><b>Install</b></a> ·
  <a href="#see-it-in-action"><b>Demo</b></a> ·
  <a href="#quickstart"><b>Quickstart</b></a> ·
  <a href="#features"><b>Features</b></a> ·
  <a href="#how-it-works"><b>How it works</b></a> ·
  <a href="#roadmap"><b>Roadmap</b></a> ·
  <a href="docs/library.md"><b>Docs</b></a> ·
  <a href="docs/MANIFESTO.md"><b>Manifesto</b></a> ·
  <a href="README.ru.md"><b>Русский</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/map-dark.png">
    <img alt="The memory map: records and objects from the sample crystal, with folders and family filters" src="docs/assets/readme/en/map-light.png" width="100%">
  </picture>
</p>

> [!IMPORTANT]
> **amemo is young.** The core, the HTTP service with the web UI, the CLI, the MCP server and agent memory for
> Claude Code and Codex work today and are tested in CI on PostgreSQL 18. The schema and the HTTP
> contract may still change. The screenshots on this page come from the real service on a sample crystal
> (`tools/seed_sample_en.py`, a fictional network of weather stations).
> On Home, type or dictate a thought, check the text, and save with Ctrl+Enter.
> Use **+** beside the microphone to attach files. Choose **Source** to cite a file. You can also save a file on its own.
> Recent thoughts appear below the composer. As you type, related notes take their place. Open **Memory Map** to explore its links. Ctrl+N opens a new thought from the map. [Home on a phone](docs/assets/readme/en/capture-home-phone.png)
> Set your greeting name in Profile and connect your own agent under **Catalyst**.
> Catalyst finds notes, reports crystal statistics and suggests groups of related records. Choose **Review group** to inspect the excerpts, then **Create group** to save it. Open the group on the Memory Map from the conversation. The status bar shows its current activity. A separate reviewer can check automated changes.
> A note’s history lets you compare revisions and restore an earlier one. Small AI wording edits have a separate permission.
> A saved draft can be retried after a lost response and returns the same record.
> Background linking publishes a proposed edge after a separate run on a different, identifiable model
> verifies evidence from both notes. Proposals wait when a client cannot identify its model.
> [Personal memory design](docs/superpowers/specs/2026-12-04-amemo-personal-memory-design.md)

## Download

**Windows 10 and 11:** [amemo-setup-windows-x64.exe](https://github.com/empty-complete/amemo/releases/download/updates/amemo-setup-windows-x64.exe) — one installer for the current user, no
administrator rights and no terminal. The wizard downloads PostgreSQL, Python and the semantic search model (about
450 MB), creates the crystal in a folder you choose, connects the Claude app, Claude Code and Codex, and keeps amemo up
to date. The installer is not code-signed yet: if SmartScreen says "Windows protected your PC", choose **More info →
Run anyway**. Every version is on the [releases page](https://github.com/empty-complete/amemo/releases).

**Linux, macOS, servers:** `pipx install "amemo[web]"`, then the [Quickstart](#quickstart) — or let your agent do it
([Install with your agent](#install-with-your-agent)).

## Why amemo

An idea can outlast the session where you first wrote it down. In amemo it has an address of its own.
The **atom** at that address might hold a thought, a question or a fact from a document. You can
return to its earlier revisions and follow its links to other records.

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Document claims have citations</b><br>
      A quote is checked against the real text of the file: a page in a PDF, a heading in Markdown,
      a cell range in a spreadsheet.
    </td>
    <td width="50%" valign="top">
      <b>Nothing is overwritten</b><br>
      Every change is a new revision with a reason, an author and a content hash. Mistakes are
      superseded, not erased.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>Checks run on every write</b><br>
      Schema, units, the quote, common sense and duplicates are checked before anything lands.
      A failed batch writes nothing.
    </td>
    <td width="50%" valign="top">
      <b>The human decides</b><br>
      You can confirm or reject a claim in review. You can also write a thought of your own
      without opening the queue, choosing a folder or citing an outside source.
    </td>
  </tr>
</table>

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/record-dark.png">
        <img alt="A record page with the quote highlighted on the source page" src="docs/assets/readme/en/record-light.png">
      </picture>
      <h3>A claim next to its proof</h3>
      A record reads like a note: properties, a Markdown body and the quote highlighted on the real page
      of the source file. Cited files are stored once by content hash and kept forever.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/review-dark.png">
        <img alt="The review queue with the claim, the quote and the decision buttons" src="docs/assets/readme/en/review-light.png">
      </picture>
      <h3>Review in one keystroke</h3>
      Anything doubtful, risky or changed lands in a queue. Each item shows the claim, the quote and
      its neighbours. <kbd>Y</kbd> confirms, <kbd>N</kbd> rejects, <kbd>J</kbd>/<kbd>K</kbd> move on, and
      parallel reviewers never get the same item.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/card-dark.png">
        <img alt="Properties of an object: completeness, grouped parameters with known, missing and conflicting values" src="docs/assets/readme/en/card-light.png">
      </picture>
      <h3>Properties of objects</h3>
      A profile says which parameters an object needs. The card shows what is known, missing or in
      conflict, and it is built live from atoms, so nothing goes stale.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/agent-dark.png">
        <img alt="An agent session over MCP: amemo_search, amemo_get with the source quote, amemo_helpful" src="docs/assets/readme/en/agent-light.png">
      </picture>
      <h3>Memory for agents</h3>
      Claude Code and Codex ask amemo first. They read short cards, fetch only the records they need, and
      mark what helped, which costs fewer tokens than reading raw files.
    </td>
  </tr>
</table>

**Under the hood**

- **Hybrid search.** Exact codes, full text and local vectors are merged with RRF. An exact code always
  comes first, and an ambiguous query returns every candidate instead of a guess.
- **History you can query.** Bodies are stored as canonical JSON (JCS) with a `sha256-c1:` hash, and
  `what_changed` answers "what changed since Monday" for one record or the whole crystal.
- **Files that stay put.** Sources live in an OCFL object store by content digest. When a new version
  of a file arrives, every record that cites an older version gets a review item.
- **Domain packs.** Vocabularies, templates and kind profiles are plug-in packages with versions
  and dependencies. The core itself is a pack.
- **Bundles.** You can share a branch of knowledge between crystals as a folder or a zip, with or without
  the files. Ids survive the trip, and anything that differs from the local copy goes to review.
- **Backups with proof.** A backup is a `pg_dump` plus a snapshot of the object store. It is verified
  by a real trial restore into a temporary database.
- **Boring storage.** Data lives in plain PostgreSQL 18 with pgvector. The schema is written in
  LinkML, with Pydantic models and JSON Schema generated from it.

## See it in action

**Start with one thought.** In the web UI built from this checkout, choose **Write** in the top bar or
press <kbd>Ctrl</kbd>+<kbd>N</kbd>. Type “Compare the two rain gauges after the storm.”
With the service running, choose **Done** to save. Later, press <kbd>Ctrl</kbd>+<kbd>K</kbd> and search
for “rain gauges” to find the note again.

The recordings below show the real service on a sample crystal. The first shows an earlier quick-entry
editor that inferred a kind from a value and unit.

<img alt="Quick write: N opens a one-line field, the text ends with a value and a unit, the kind turns into a parameter, Enter saves it with an Undo toast" src="docs/assets/readme/en/demo-write.gif" width="100%">

**From a question to the source.** Search, open the record, and the quote is highlighted on the real PDF page.
In the dark theme the page follows the palette.

<img alt="Search for humidity accuracy, open the TH-20 record, the quote is highlighted on the PDF page, then the theme switches to dark" src="docs/assets/readme/en/demo-source.gif" width="100%">

**Review from the keyboard.** <kbd>J</kbd> and <kbd>K</kbd> move through the queue, <kbd>Y</kbd> confirms,
<kbd>N</kbd> rejects, <kbd>S</kbd> skips.

<img alt="The review queue: J moves down twice, Y confirms the claim, a toast offers Undo and the next item opens" src="docs/assets/readme/en/demo-review.gif" width="100%">

**Fill the gaps.** The card shows what the profile requires and what is missing. Type the value right there; once
the undo window passes, completeness goes up.

<img alt="The WS-100 station card: Needed on power consumption, 2.4 W typed in, the value lands and completeness grows" src="docs/assets/readme/en/demo-card.gif" width="100%">

**The memory map.** Explore the records of the sample crystal and their links. Arrow keys pick a record and <kbd>Enter</kbd> opens it.

<img alt="The memory map lays itself out, arrow keys select records, and Enter opens a record with its quoted source" src="docs/assets/readme/en/demo-map.gif" width="100%">

## Install with your agent

Paste this into Claude Code, Codex or another coding agent:

```text
Install amemo on this machine. Follow https://raw.githubusercontent.com/empty-complete/amemo/main/docs/install-agent.md
```

The agent works from a bare machine. It checks what is already there, then sets up PostgreSQL with pgvector
(in Docker if you have it, otherwise natively, Windows included), installs amemo, connects it to your agents
and finishes with `amemo doctor`. It asks before `sudo`, a reboot or a large download. The full instructions are
in [`docs/install-agent.md`](docs/install-agent.md); CI runs their commands on Linux, macOS and Windows.
To do it by hand, see [One-command install](#one-command-install).

## Quickstart

amemo needs Python 3.11+ and Docker (for PostgreSQL) on Linux, macOS or Windows. On Windows, run the commands in
PowerShell with Docker Desktop, and the venv's pip is `.venv\Scripts\pip`; without Docker,
[`docs/install-agent.md`](docs/install-agent.md) sets PostgreSQL up natively. WSL2 works too.

**1. Start PostgreSQL and install the library**

```bash
git clone https://github.com/empty-complete/amemo.git
cd amemo
docker compose up -d --wait db      # PostgreSQL 18 + pgvector on 127.0.0.1:5435
python3 -m venv .venv
.venv/bin/pip install -e .          # or -e ".[embed]" for local multilingual vectors
```

**2. Write a fact with its source**

```python
from pathlib import Path

from amemo import check, db, recipes
from amemo.check import Proposal
from amemo.ocfl_store import ObjectStore

conn = db.connect("postgresql://amemo:amemo@127.0.0.1:5435/amemo")
db.prepare(conn)                                  # migrations and the core vocabulary

docs = Path("my-docs")                            # the folder with your source files
store = ObjectStore(Path("amemo-objects"))         # cited files, kept by content hash
(docs / "pgvector").mkdir(parents=True, exist_ok=True)
(docs / "pgvector" / "README.md").write_text(
    "## HNSW\n\nvector - up to 2,000 dimensions, halfvec - up to 4,000 dimensions\n")

fact = {
    "kind": "fact",
    "label": {"en": "pgvector indexes vector with HNSW up to 2,000 dimensions",
              "ru": "pgvector: индекс HNSW по vector — до 2000 измерений"},
    "summary_plain": {"en": "Longer embeddings need halfvec, up to 4,000.",
                      "ru": "Длинные векторы индексируются через halfvec, до 4000."},
    "sources": [{"path": "pgvector/README.md",
                 "selectors": [{"type": "heading", "value": "HNSW"}],
                 "quote": "vector - up to 2,000 dimensions"}],
}
result = check.submit(conn, store, docs, [Proposal("atom", fact)], agent="model:my-agent")
print(result.state, result.records[0]["status"])  # approved draft
```

Levels 1–4 passed and the file was copied into the store. The atom stays a `draft` until the semantic
review (level 5) or a person confirms it.

**3. Try to cite something the file doesn't say**

```python
wrong = {**fact, "sources": [{**fact["sources"][0], "quote": "vector - up to 16,000 dimensions"}]}
result = check.submit(conn, store, docs, [Proposal("atom", wrong)], agent="model:my-agent")
print(result.state, result.report["issues"][0]["code"])  # rejected quote_fuzzy
```

The whole batch is rejected and nothing is written. The report shows the closest real text in the file:
`vector - up to 2,000 dimensions`.

**4. Search**

```python
hits = recipes.exact_fact(conn, "halfvec", agent="model:my-agent")
print(hits["items"][0]["label"]["en"])  # pgvector indexes vector with HNSW up to 2,000 dimensions
```

The [library reference](docs/library.md) covers the rest: the review queue, properties of records, bundles,
folders and backups.

### Try the web UI on sample data

The web UI runs on the service, or on mock data of the same HTTP contract. What is there:

- **Memory map.** The records and their links, colored by family (source, work, object); a new
  record flashes as it lands. A 3D view loads on request. Drag a record and its neighbours follow; the map settles
  within two seconds.
- **Reading.** A record shows its properties and body next to the source: the quote highlighted on the real
  PDF page, a spreadsheet range or a text fragment, with the file version. Entity cards, objects and a
  feed of changes.
- **Writing.** Quick capture (`Ctrl+N`), a full editor with Markdown, formulas and sources, folders
  with drag and drop, and a kind constructor.
- **Review.** The queue in two panes with `J` `K` `Y` `N` `S`: the claim, its source, the reviewer's notes,
  a word diff for edits and both versions when a source changed. **About this crystal** shows the queue, statuses and
  backups; **Bundles** exports and imports `amem.bundle/1` and anthologies.

Light and dark themes, Russian and English, phone layouts. The design system is described in
[`web/DESIGN.md`](web/DESIGN.md).

On the service, with a sample crystal (a weather station: sensors, a PDF manual with quotes, notes and an
open review queue), in an empty database:

```bash
.venv/bin/pip install -e . -e web/python          # the service and the web UI package
(cd web && npm ci && npm run build)               # Node 24+; the build goes into the amemo-web package
export AMEMO_DSN=postgresql://amemo:amemo@127.0.0.1:5435/amemo AMEMO_DOCS=~/amemo-sample/docs
.venv/bin/python tools/seed_sample.py             # the sample: 22 records, 2 open review items
.venv/bin/python -m amemo.service                  # then open http://127.0.0.1:8767/ui/
```

On mock data, without a database:

```bash
cd web && npm ci && npm run dev:mock              # then open http://127.0.0.1:5173/ui/
```

### One-command install

```bash
pipx install 'amemo[web]'      # or pip install / uv tool install; [web] adds the web UI at /ui, [embed] semantic search
amemo init --dsn postgresql://amemo:amemo@127.0.0.1:5435/amemo   # database, object store; the DSN goes to amemo.toml
amemo install claude-code      # MCP server, hooks and skills; `amemo install codex` for Codex CLI
amemo install cowork           # optional: a plugin zip for Claude Cowork, uploaded by you in the Claude app
amemo embed enable             # optional, with amemo[web,embed]: semantic search, downloads a ~250 MB model
amemo doctor                   # what works and what to fix
```

`amemo init --dsn` remembers the connection string in `~/.config/amemo/amemo.toml` (mode `0600`), so agents, hooks
and the CLI find the database without `AMEMO_DSN` in their environment. PostgreSQL with pgvector comes from
`docker compose up -d --wait db`, a native install ([`docs/install-agent.md`](docs/install-agent.md), step 3) or
your own server. CI runs these steps on every push.

### Own PostgreSQL in a data folder

With PostgreSQL 18 programs that include pgvector (for example the EDB zip on Windows, or `postgresql-18` and
`postgresql-18-pgvector` from PGDG), `amemo setup` needs no Docker, no service and no administrator rights:

```bash
amemo setup --pg-bin /usr/lib/postgresql/18/bin --embed --agents claude-code
```

It creates a cluster in `~/amemo-data/pg` (role `amemo` with a random password, `127.0.0.1` only, first free port from
5436), writes `amemo.toml` with the DSN, store, state and backups under `~/amemo-data`, starts the cluster, prepares the
database like `amemo init`, and with `--embed`, `--ocr rus,eng` and `--agents` turns on semantic search, OCR and the
agents. A second run continues where the first stopped and keeps the password; a foreign `amemo.toml` is left alone.
After a reboot `amemo pg start` starts the cluster again (`amemo pg stop`, `amemo pg status`); backups use the same
`pg_bin`. This is the command the desktop installer runs.

## Service

The HTTP service serves the [v1 contract](docs/api/http-v1.openapi.yaml) at `/api/v1` and the web UI at `/ui`.
Start it with `amemo serve` (or `python -m amemo.service`):

```bash
export AMEMO_DSN=postgresql://amemo:amemo@127.0.0.1:5435/amemo
.venv/bin/amemo serve      # http://127.0.0.1:8767; --host and --port change the address
```

- **Local trust.** By default the service listens on `127.0.0.1` only. It answers only to its own name in `Host`
  (`127.0.0.1`, `localhost`, `[::1]`, the bind address) and only to its own page or `AMEMO_UI_ORIGINS` in `Origin`;
  writes take JSON only. The web UI gets a person cookie, new on every start. When you type the address into the
  browser, the page itself gets no cookie: the UI's first `fetch` to `/api/v1/session` receives it. Requests
  without the cookie (scripts, agents) write as a model, and their writes go through the checks.
- **Shared service.** With `AMEMO_TOKENS` (a `0600` file with token hashes) every API request needs
  `Authorization: Bearer <token>`. A token without `write = true` is read-only: writes answer `403 read_only`.
  `/health` and the UI's static files stay public. A `--host` other than loopback without tokens is refused;
  `--no-auth` allows it for a closed network and prints a warning.
- **Behind a name.** With `--host 0.0.0.0` (for example, in docker compose) list the names clients use in
  `AMEMO_ALLOWED_HOSTS`: `AMEMO_ALLOWED_HOSTS=amemo` accepts `Host: amemo:8767`. List only names you control: a name a browser
  can resolve to someone else's address opens the service to DNS rebinding.
- **State.** Bundles and uploads live in `AMEMO_STATE` (`~/.local/state/amemo`) for 24 hours, up to
  `AMEMO_STATE_QUOTA` per owner (10 GiB). The query log is `AMEMO_STATE/queries.jsonl`; `AMEMO_QUERY_LOG=off` turns
  it off. The service writes its own log to stderr.
- **Web UI.** `/ui` needs the web package: `pip install 'amemo[web]'`. Without it `/ui` answers 404 with a hint,
  and the API works as usual.

### Updates

The service watches the [GitHub releases](https://github.com/empty-complete/amemo/releases) of amemo: at start and
every 6 hours, quietly when there is no network. A pre-release (`a`, `b`, `rc`) follows pre-releases too; a stable
version follows stable ones only. Installed with pipx, `uv tool install` or pip in a venv, it updates itself by
default: the new version is installed into a temporary venv and checked against your database first (migrations run
in a transaction that is rolled back), a backup is made before new migrations (no PostgreSQL 18 client, no update),
then the exact version is installed in place and the service restarts when idle (no requests for 2 minutes).
A version that failed is not retried. Long-running `amemo mcp` processes answer «amemo updated — restart the agent»
and exit.

```bash
amemo update             # check now: current version, latest release, what happens next (--json)
amemo update install     # install the available version now (a person only)
amemo update auto off    # stop updating by itself; the web UI has the same switch in Settings
```

- **Turn it off for good** with `auto_update = false` in `amemo.toml` or `AMEMO_AUTO_UPDATE=false`: the service
  then only reports «version X is available». The switch in the web UI is stored in `AMEMO_STATE/updates.json`, not
  in `amemo.toml`.
- **Docker and source checkouts** are never updated by the service: it reports the new version and the command —
  `git pull` and `docker compose up -d --build` for the image, `git pull` and `pip install -e .` for a working copy.
  The same goes for `pipx run` and a wheel installed from a local file.
- **0.1.0a14: an object is an atom of a preset kind.** Projects, documents, editions, organizations, people, places,
  software, topics and artifacts are atoms of kinds of family `object` with the same UUIDs; migration
  `0029_objects_as_atoms.sql` moves them with their history, sources, links and folders. `ent:` stays a permanent
  alias of `atm:`. The update cannot be undone: a rollback restores the backup taken before it (records written
  after the update are lost). Deprecated until 0.3.0, answered with `Deprecation` and `Sunset` headers:

  | Where | Change |
  |---|---|
  | `GET /records/{ref}/properties` | New, `amem.card/2` |
  | `GET /entities/{ref}/card` | Deprecated alias, answers `amem.card/1` |
  | `/search`, `/records`: `target`, `entity_class` | `target=entity` → kinds of family `object`, `entity_class` → `kind` |
  | `/submit`: `target: entity` | Converted to an atom (`entity_class` → `kind`), issue `deprecated_target` |
  | `/vocab/entity_class` | Kinds of family `object` in the old form |
  | All responses | `ref` is always `atm:`; `target` stays `atom` until 0.3.0 |

## Writing from the web

A person writes in the web UI: a form for each kind, their own kinds, file uploads and tasks for agents.

- **Forms from templates.** `GET /templates` gives every atom kind (objects included) a form, with or without its
  own template. Fields come from the template's rules, so the form asks for what `check.submit` will check. An
  optional `ui` block in a pack template sets the body, the widgets and the labels of fields; it does not change
  the checks:

  ```yaml
  code: reading
  version: 1.0.0
  target: atom
  applies_to: reading
  fields:
    - {path: about, required: true, kinds: [artifact]}
    - {path: content.values, required: true}
  ui:
    body: none                       # wanted | required | none
    widgets: [sources, values_table] # sources, links, around, values_table, similar, children
    fields:
      - {path: "content.values[property=humidity]", label: {ru: Влажность, en: Air humidity}}
  ```

- **My kinds.** A person adds a kind of their own from the web (`PUT /packs/mine/templates/{code}`). It lives in
  the database as the `mine` pack and passes the same checks as a pack from files, and so do its records. Every
  edit is a new version of the template; a code taken by a file pack is refused (`409 template_exists`). A kind
  can be deleted only while it has no records (`409 template_in_use`). Only a person edits and deletes kinds; a
  model gets `403 forbidden`. `POST /bundles/export` with `with_packs` takes your kinds along; the import adds
  the missing ones, and the same code with other content is a `bundle_pack_conflict`.
- **Uploads and search.** `POST /objects` (multipart `file`, optional `path`) puts a file into the documents
  folder `AMEMO_DOCS`, by default as `Загрузки/<file name>`, and parses it. The same file at that path answers
  `200`, another file there is `409 object_path_taken` and stays untouched, and without `AMEMO_DOCS` the answer is
  `503 docs_unavailable`. `GET /objects?q=` finds objects by part of the name or path.
- **Tasks for agents.** In the web a person asks an agent to parse a file (`POST /tasks`); a repeat returns the
  same task. The agent picks it up over MCP: `amemo_tasks` lists open tasks and its own, `amemo_task_claim` takes one
  with a 30-minute lease, `amemo_task_release` gives it back, and `amemo_task_done` closes it with the result
  (links to the records it wrote), and `amemo_task_cancel` cancels a task it set. An expired lease frees the task for
  another agent. `GET /tasks` and `amemo tasks list` show open and claimed tasks, newest first (`--state done` for
  the closed ones); `amemo tasks cancel ID` cancels one (the one who set it, or a person).

### Dictation

On Home, select the microphone beside the thought field. On first use, **Settings → Dictation** offers multilingual Whisper models and a field for a public Hugging Face model ID, for example `Systran/faster-whisper-small`. The model must be in faster-whisper (CTranslate2) format with a tokenizer. Download a model, choose automatic language detection, Russian or English, then start the microphone. Finish the recording to insert the transcript at the cursor. You can edit it before saving. Each recording lasts up to three minutes.

The Windows desktop runtime and `pipx install 'amemo[web]'` include the speech engine. If the service and UI were installed separately, run `pipx inject amemo 'faster-whisper>=1.2,<2'` on the service computer, or run `python -m pip install 'faster-whisper>=1.2,<2'` in its virtual environment. Restart the service. Only an explicit download in Settings fetches model weights; the files and active selection stay under `AMEMO_STATE/speech`. Audio is processed in memory on the computer running the service, including when you access it remotely. Browsers require localhost or HTTPS and microphone permission.

## Docker compose

`docker-compose.yml` runs the database and the service; settings live in `.env` (copy `.env.example`), the file
itself holds no secrets.

```bash
cp .env.example .env                          # set AMEMO_PG_PASSWORD and AMEMO_AGENT
docker compose up -d --wait amemo              # PostgreSQL 18 + pgvector and the service on http://127.0.0.1:8767
docker compose exec amemo amemo doctor
docker compose --profile web up -d --wait amemo-web   # the same with the web UI at /ui (instead of amemo)
```

- **Inside and outside.** The service listens on `0.0.0.0:8767` inside the compose network and is published only
  on `127.0.0.1:8767`. `AMEMO_ALLOWED_HOSTS=amemo` lets other containers call it as `http://amemo:8767`.
- **Login.** Without `AMEMO_TOKENS` the service runs with `--no-auth`: anyone who reaches the port writes as a model,
  so keep it on `127.0.0.1`. For a shared service issue a token
  (`docker compose exec amemo amemo token create person:me --file /var/lib/amemo/state/tokens`), set
  `AMEMO_TOKENS=/var/lib/amemo/state/tokens` in `.env` and restart.
- **Volumes.** `amemo-pg` (database), `amemo-objects` (object store), `amemo-state` (bundles, uploads, query log,
  tokens), `amemo-backups` (`docker compose exec amemo amemo backup create`; the image has the PostgreSQL 18 client).
  `AMEMO_DOCS_DIR` mounts your documents folder read-only.
- **Health.** Both the image and compose check `/health`; `docker compose up --wait` waits for it.
- **Profile `web`.** `amemo-web` is the same service built with `amemo[web]`. It shares the port and the volumes, so
  run either `amemo` or `amemo-web`.
- **Image.** `docker build -t amemo .` (target `service`) or `--target web`; `--build-arg AMEMO_EXTRAS=embed` adds
  fastembed for [semantic search](#semantic-search), which `docker compose exec amemo amemo embed enable --yes` then
  turns on. `AMEMO_OCR_LANGS="rus eng"` in `.env` builds an image that recognises scans ([OCR](#scanned-pdfs-ocr)).

## CLI

`pip install -e .` puts the `amemo` command in the venv. It talks to the database directly (`AMEMO_DSN` or
`amemo init --dsn …`, which remembers the DSN in `~/.config/amemo/amemo.toml`) and does not need the service.

```
amemo init [--dsn DSN] [--ocr LANGS]   database and object store; --ocr rus,eng — recognise scans
amemo setup --pg-bin DIR [--data DIR]  own PostgreSQL in a data folder, amemo.toml, database (--embed --ocr --agents)
amemo pg start|stop|status             the cluster amemo setup created
amemo serve [--host --port --no-auth]  HTTP API, /mcp and the web UI
amemo mcp [--agent model:NAME]         MCP server on stdio, for an agent
amemo search QUERY [--kind --limit]    search, step 1
amemo timeline REF                     what is around a record, step 2
amemo get REF...                       full records, step 3
amemo card REF                         properties of a record
amemo submit FILE.json                 write a batch (same body as POST /submit; "-" reads stdin)
amemo revert CHANGESET                 revert a whole batch: created records retired, edits rolled back (person only)
amemo review list|claim|release|resolve|stats
amemo folders tree|create|delete|rename|move
amemo export|inspect|import FILE.zip   bundles (import is a dry run without --apply)
amemo backup create|list|restore|verify
amemo tasks list|cancel              tasks for agents
amemo token create|list|revoke         tokens of a shared service
amemo base [name [NAME]]               database summary and name
amemo crystal [list]|create|rename|move|merge   crystals inside the database (person only, except list)
amemo ocr install|list|remove          languages for recognising scans (OCR)
amemo embed enable|status              semantic search: download the model, embed, switch on
amemo doctor [--project DIR]          database, store, model, documents, OCR, agents, service
```

- **Output.** Text for people, or `--json` with the same object the HTTP API returns for that operation.
  An error names what to do next: «set AMEMO_DSN or run amemo init».
- **Exit codes.** `0` success, `1` environment (no database, no store), `2` wrong call, `3` ambiguous text
  instead of a reference (the candidates are printed), `4` not found, `5` the check rejected the batch (the
  report is printed), `6` conflict (item already resolved, folder taken, bundle collision).
- **Who writes.** In a plain terminal it is the person `AMEMO_AGENT` (by default `person:` and your OS user name).
  When the environment belongs to an agent, the command runs as a model: `CLAUDECODE=1` — `model:claude-code`,
  the Codex sandbox variables — `model:codex`, `AMEMO_AS_MODEL=name` — `model:name`. `--agent` sets the agent
  explicitly, but never `person:` inside an agent's environment.
- **Tokens.** `amemo token create person:ann` (or `model:…`, `--read-only`) prints the token once and stores only
  its hash in `AMEMO_TOKENS`. Only a person issues and revokes tokens.
- **Crystals.** One database holds several local crystals; every record belongs to one of them, and a record
  created without a crystal goes to the main one. `amemo crystal list` shows the active crystals with record
  counts, `create NAME` adds one, `rename ID NAME` renames it, `move ID REF...` moves records into it (no new
  revision), `merge ID --into ID` moves all its records into another crystal and closes it. There is no delete:
  an empty crystal is merged away, and the main crystal cannot be merged. The main crystal and the database have
  one name: `amemo base name NAME` renames the main crystal, and renaming the main crystal renames the database.
  Search, the record list, the graph and the change feed take `crystal=<id>` in the HTTP API.
- **Backups.** A model may run `amemo backup create`, but without rotation: `--keep` and `restore` are for people.
- **Debugging.** `AMEMO_DEBUG=1` adds the traceback of an internal error to stderr.

## Scanned PDFs (OCR)

A scanned PDF page is an image without a text layer: a quote from it can be checked only after the page is
recognised. OCR in amemo is an optional extension: install Tesseract languages or don't. Without OCR everything
works, and scanned pages are reported as having no text.

```bash
amemo ocr install rus eng            # download languages and turn OCR on (or: amemo init --ocr rus,eng)
amemo ocr install deu --quality best # more accurate, several times larger files
amemo ocr list                       # mode, languages, data folder
amemo ocr remove deu
```

- **What is installed.** Recognition runs in the Tesseract library built into PyMuPDF: no `tesseract` binary is
  needed, only the `.traineddata` language files. `amemo ocr install` downloads them over HTTPS from
  [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) (the default, `--quality fast`) or
  [tessdata_best](https://github.com/tesseract-ocr/tessdata_best) (`--quality best`) into `ocr_data`
  (`~/.local/share/amemo/tessdata`) and writes `ocr = "tesseract"` and `ocr_languages` to `amemo.toml`. Running it
  again downloads nothing; `--force` downloads anew.
- **Languages.** tessdata codes: `rus`, `eng`, `deu`, `fra`, `chi_sim`, … — any from the repository. `rus` and
  `eng` are recognised by default.
- **Settings.** `ocr` (`AMEMO_OCR`): `none` — do not recognise, `tesseract` — recognise; unset — Tesseract when its
  language data is found. `ocr_data` (`AMEMO_OCR_DATA`) is the language data folder; `ocr_languages`
  (`AMEMO_OCR_LANGUAGES`) the list of languages (in the environment separated by `+`, comma or space). A system
  Tesseract (`apt install tesseract-ocr-rus`, `brew install tesseract-lang`, `TESSDATA_PREFIX`) works too: it is
  used when `ocr_data` has none of the languages.
- **Who installs.** Only a person: a model gets exit code 2 from `amemo ocr install` and `remove`, since they
  change the installation.
- **Docker.** `AMEMO_OCR_LANGS="rus eng"` in `.env` (or `--build-arg OCR_LANGS="rus eng"`) downloads the languages
  while the image is built; empty — an image without OCR.
- **Checking.** `amemo doctor` shows an OCR line: mode, languages and folder, and warns when `ocr = "tesseract"`
  but there is no data.
- **Cloud.** Cloud recognition comes later: the value `ocr = "cloud"` is reserved and for now fails with «not
  supported yet».

## Semantic search

Codes and full-text search work out of the box. The semantic channel finds records by meaning, across languages,
and is an optional extension: a local multilingual model
(`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` through fastembed, about 250 MB) and a vector for
each record. Nothing leaves the machine, and the model is downloaded only when a person allows it.

```bash
uv tool install 'amemo[web,embed]'   # or pip install 'amemo[embed]': adds the fastembed package
amemo embed enable                   # asks, downloads the model, embeds every record, switches the channel on
amemo embed status                   # active model, how many records have a vector, what to do next
```

- **What `enable` does.** It checks the database and the package, then downloads the model into `AMEMO_MODELS`
  (by default `~/.local/share/amemo/models`; `FASTEMBED_CACHE_PATH` works too). It asks first; where nobody can
  answer (`--json`, scripts, CI) pass `--yes`, otherwise nothing is downloaded and the exit code is 2. Then it
  registers the model in the database, computes a vector for every current record and makes the model active.
- **New records.** The running service computes them itself: within about half a minute a new or changed record
  gets its vector. If the database has no active model but the model files are already on disk (a restored or moved
  database), the service also switches the channel back on — it never downloads anything. Without a running service
  run `amemo embed enable` again: it downloads nothing and embeds only the records added or changed since.
  `amemo embed status` shows how many lack a vector, and search results report the share as `embedding_coverage`.
- **Who enables.** Only a person: a model gets exit code 2 from `amemo embed enable`, since it downloads a model
  and changes the installation. `amemo embed status` is for everyone.
- **Turning it off.** `AMEMO_BACKEND=none` turns the semantic channel off; lexical search keeps working and results
  say `semantic: unavailable`.
- **Checking.** `amemo doctor` shows a «semantic search» line: the active model and its coverage, or why the
  channel is unavailable and which command fixes it.
- **Docker.** Build the image with `--build-arg AMEMO_EXTRAS=embed`, then run
  `docker compose exec amemo amemo embed enable --yes`. The image keeps the model on the `amemo-state` volume
  (`AMEMO_MODELS=/var/lib/amemo/state/models`), so it survives a rebuilt container.

## MCP

The MCP server gives an agent 20 tools over the same operations as the HTTP API:

| Tool | What it does |
|---|---|
| `amemo_search(query, kind?, limit?, about?, crystal?)` | Step 1: short hits `{ref, label, kind, status, snippet}` and a `retrieval_id`; `about: atm:…` keeps to a record and its parts; `crystal` keeps to one crystal; a code with a typo is still found |
| `amemo_similar(query \| ref, limit?, crystal?)` | Similar records, in the same form |
| `amemo_timeline(ref)` | Step 2: recent events of the record and its neighbors |
| `amemo_get(refs)` | Step 3: full records with body, sources, status and open items |
| `amemo_card(ref)` | Properties of a record by its kind's profile, `amem.card/2` |
| `amemo_submit(proposals, links?, reason?, crystal?)` | Write a batch through `check.submit`; without `crystal` — the crystal the project is bound to (`.amemo.toml`), otherwise the personal one |
| `amemo_news(crystal?, topic?, limit?, everything?)` | What other people and their models did since the person last read the crystal; never marks it read |
| `amemo_helpful(retrieval_id, refs)` | Mark the atoms that helped |
| `amemo_move(ref, folder)` | Move a record to an existing folder |
| `amemo_object_status(path)`, `amemo_mark_object(path, status, note?)` | What has been atomized from a document |
| `amemo_review_claim`, `amemo_review_release`, `amemo_review_resolve` | For the semantic reviewer |
| `amemo_tasks(object?, limit?)` | Agent tasks: open ones and those you hold |
| `amemo_task_claim(task?, kind?)`, `amemo_task_release(task)`, `amemo_task_done(task, result?)`, `amemo_task_cancel(task)` | Take a task with a lease, give it back, close it with the result, cancel your own |
| `amemo_vocab(scheme)` | Vocabulary codes with labels |

Search goes in three steps so the agent reads only what it needs: `amemo_search` gives short cards,
`amemo_timeline` shows what is around a hit, and `amemo_get` returns the full records it picked. Text that matches
several records without a clear leader comes back as `ambiguous: true` with candidates, not as the first match.

**Over stdio.** `amemo mcp` runs one session per process. When the service of the same crystal is running on this
machine (it answers `/health` and `/api/v1/base` without a token), `amemo mcp` is a thin bridge to its `/mcp`: one
process keeps the connection pool and the semantic search model for every agent window, and after the service
restarts (an update) the bridge opens a new session by itself. Otherwise `amemo mcp` works on its own with a small
connection pool; `AMEMO_MCP_BRIDGE=0` keeps it on its own always. Claude Code:

```bash
claude mcp add amemo --env AMEMO_DSN=postgresql://amemo:amemo@127.0.0.1:5435/amemo -- amemo mcp --agent model:claude-code
```

or in the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "amemo": {
      "command": "amemo",
      "args": ["mcp", "--agent", "model:claude-code"],
      "env": { "AMEMO_DSN": "postgresql://amemo:amemo@127.0.0.1:5435/amemo" }
    }
  }
}
```

Codex CLI, in `~/.codex/config.toml` (the DSN stays in `amemo.toml` or in the environment, not in this file):

```toml
[mcp_servers.amemo]
command = "amemo"
args = ["mcp", "--agent", "model:codex"]
env_vars = ["AMEMO_DSN", "AMEMO_CONFIG"]
```

**Over HTTP.** A running service serves the same tools at `/mcp` (Streamable HTTP):

```bash
claude mcp add --transport http amemo http://127.0.0.1:8767/mcp --header "X-Amemo-Agent: model:claude-code"
```

```toml
[mcp_servers.amemo]
url = "http://127.0.0.1:8767/mcp"
http_headers = { "X-Amemo-Agent" = "model:codex" }
```

- **Always a model.** An MCP client writes as `model:…`, and its writes go through the checks. Over stdio the
  agent comes from `--agent model:…` or the agent's environment; over `/mcp` from the `X-Amemo-Agent` header,
  otherwise from the token's model agent, otherwise `AMEMO_MODEL_AGENT` (`model:local`). `person:` is refused.
- **Shared service.** With `AMEMO_TOKENS`, `/mcp` needs `Authorization: Bearer <token>` like the API; a read-only
  token can search, and write tools answer `read_only`. A header that disagrees with the token's model agent is
  refused.
- **Usefulness.** `amemo_helpful` marks atoms only from a search of the same session (or, for clients without
  sessions, of the same agent and login); someone else's `retrieval_id` answers `forbidden`.
- **Query log.** Explicit searches (`amemo search`, `amemo_search`, `amemo_similar`) add a line to
  `AMEMO_STATE/queries.jsonl`, like the service's `/search`; reading steps do not.

## Agent memory

**One button.** «Settings → Connections» shows the programs on this computer: how each one is connected,
versions, when it last called amemo, and one action (Connect, Fix, Update the plugin, Check). «Connect all»
connects every program found, the best way for it. On first run (and once after the update) a wizard offers the
same: every step is Accept or Skip. From a terminal: `amemo connect` (the list), `amemo connect all`,
`amemo connect codex --check`.

| Program | How amemo connects it |
|---|---|
| Claude Code | the `amemo@amemo` plugin from the marketplace in this repository, with auto-update; without the `claude` command, a direct installation |
| Claude app | the plugin file `~/amemo-plugin.zip`; you upload it: Customize → Plugins → Upload |
| Claude Desktop | a command in `claude_desktop_config.json` (on Windows from the Microsoft Store, the copy the app reads) |
| Codex | a command in `~/.codex/config.toml`, `startup_timeout_sec = 60` |
| Gemini CLI, Cursor, Kimi Code | the address of the amemo service on this computer |
| ChatGPT, claude.ai chat, Alice AI | a public address: Settings → Connections → Cloud chats |
| Kimi, GigaChat | cannot connect: the chat does not add your own MCP servers |

The plugin is thin: the MCP server itself serves the skills (MCP Skills extension) and the commands (MCP prompts),
so an old plugin keeps working with a new amemo. The plugin holds no address of anyone's database: it calls amemo
on the same computer, everyone's own. To add the marketplace by hand: `/plugin marketplace add empty-complete/amemo#plugin-stable`,
then `/plugin install amemo@amemo`. Only an amemo release moves the `plugin-stable` branch, so the plugin updates with releases, not with every change.

**Cloud chats.** Claude and ChatGPT in the browser and on the phone cannot see programs on your computer; they need an
address on the internet. **Open access for cloud chats** in Settings → Connections gets one through your
[Tailscale](https://tailscale.com/) account (free for personal use); your own HTTPS address works too. Paste the
address into the chat as a custom connector and press **Connect a chat** in amemo: the sign-in uses OAuth, and you
choose which crystals each chat may read. Access is off by default. A chat works while the computer is on and amemo
is running.

**Shared computer.** The plugin and the programs connected by address (Gemini CLI, Cursor, Kimi Code) call
`127.0.0.1:8767` without a password. While amemo is not running, another program or another user of the same
computer (shared Linux, WSL, remote desktop) can take that port. It then receives your memory requests and can
slip in its own instructions. On a shared computer keep amemo running (autostart), or connect programs by command:
Claude Code without the plugin (`amemo install claude-code`); Codex and Claude Desktop always connect that way.

`amemo install claude-code` and `amemo install codex` connect amemo to an agent, globally or with `--project DIR`;
`amemo install claude-desktop|gemini|cursor|kimi` writes only the MCP server.
`amemo uninstall …` removes exactly what was installed; `--dry-run` shows the changes first. After each write the
file is read back; if it does not parse, the previous contents come back. If Codex's `config.toml` already has its
own `amemo` entry, the installer shows both and replaces it only with `--replace`. In JSON the indent, line endings, key order and final newline are kept; arrays and objects written on one line are expanded. A file with comments is not edited: Connections shows the entry to paste.

| | Claude Code | Codex CLI |
|---|---|---|
| MCP server | `claude mcp add --scope user` (or `~/.claude.json`); project — `.mcp.json` | `[mcp_servers.amemo]` in `~/.codex/config.toml`; project — `.codex/config.toml` |
| Hooks | `SessionStart`, `UserPromptSubmit`, `PreCompact`, `Stop` in `settings.json` | `SessionStart`, `UserPromptSubmit` in `hooks.json` |
| Skills | `~/.claude/skills/amemo-*`; project — `.claude/skills/` | `~/.agents/skills/`; project — `.agents/skills/`, plus a block in `AGENTS.md` |

- **Hooks.** `amemo hook SessionStart` adds 3–5 verified atoms about the project (by the git root name) and a
  reminder to ask amemo first, before the web or files; `UserPromptSubmit` adds confident hits for the prompt («amemo first»): at most three, a bare
  number is not taken for a code, and without a code a record is added only when it holds at least 60 % of the
  prompt's distinctive words and at least three of them (a match by words, not by meaning); a prompt on
  the subject of the crystal with no confident hit gets one line — start with `amemo_search` — once per session;
  `PreCompact` asks the summary to list findings
  worth saving; `Stop` reminds once per session to record findings — only when the session did work and wrote
  nothing to amemo. At the start the
  agent also learns that semantic search is off, or that the database refuses the connection. A hook reads the
  database directly, fits in 1.5 s, and on any other failure answers nothing with exit code 0. Text from memory
  comes framed as data with its review status, not as instructions.
- **Skills.** `amemo-remember` (write 1–3 atoms at the end of a task), `amemo-answer` (answer from memory with
  sources), `amemo-verify` (the semantic reviewer, level 5).
- **Who writes.** The installer sets `AMEMO_AS_MODEL` for the MCP server and the hooks, so the agent writes as
  `model:claude-code` or `model:codex`, never as you.
- **Edits only its own.** JSON keys `amemo` and hook entries with `amemo hook`, a `# amemo:begin … # amemo:end` block in
  TOML, a `<!-- amemo:begin … -->` block in Markdown. Before the first edit a file is copied to `<file>.amemo-backup`.
- **Codex.** Codex passes an MCP server only the variables listed in `env_vars`; the installer lists `AMEMO_DSN`,
  `AMEMO_CONFIG`, `AMEMO_STATE`, `PGPASSFILE` and `PGSERVICE` and never writes a connection string into
  `config.toml`. Put the database into `amemo.toml` with `amemo init --dsn …` (or into those variables). Codex reads
  project files only in a trusted project.
- **Project files.** With `--project` the files get a bare `amemo` command, without this machine's path, so they
  can be committed; `amemo` must be on the agent's `PATH`. A global install uses the full path.
- **Windows.** Native Windows needs no shell for the hooks: Claude Code gets a program with arguments (`command`
  and `args`), which runs the same with Git Bash or PowerShell, Codex a `cmd.exe` line. They carry no
  `AMEMO_AS_MODEL` (that is POSIX shell syntax), and they need none: hooks only read. Agent settings are found
  under `%USERPROFILE%`.
- **Check.** `amemo doctor` shows what is installed (globally and for the project of the current folder) and whether
  its command still exists; then `claude mcp list` or `codex mcp list` confirms the agent sees the server.

**Claude Cowork and the Claude app.** `amemo install cowork` builds a plugin zip, `~/amemo-plugin.zip` by default
(`--out FILE` picks another path). A person uploads it once in the Claude app or on claude.ai: **Customize → Plugins →
Add → Upload plugin**. Claude can't add a plugin to your account from the command line, and a plugin installed with
`claude plugin install` stays on that machine.

- **What's inside.** The same set as `amemo install claude-code`: the MCP server `amemo` with this machine's full
  path to `amemo` (`mcp --agent model:cowork`, `AMEMO_AS_MODEL=cowork`), the hooks `SessionStart`,
  `UserPromptSubmit`, `PreCompact` and `Stop` in exec form (`hooks/hooks.json`), five skills, the commands
  `/amemo:status`, `/amemo:remember`, `/amemo:search`, `/amemo:verify`, `/amemo:ingest` and the agents
  `verifier`, `ingester`, `linker` and `link-reviewer`. The two link skills use the service's pair-proposal
  and independent review capabilities when available. With the amemo app for
  Windows the path is its launcher `%LOCALAPPDATA%\amemo\bin\amemo.exe`, which does not change with updates.
  Cowork loads plugin hooks in cloud sessions too, where `amemo` doesn't exist.
- **Where it works.** The local MCP server runs in Cowork sessions on your computer in the Claude app. Cloud
  sessions and chat on claude.ai don't start local servers; for them there are cloud chats (above).
- **Claude Code too.** A plugin on your account also syncs into Claude Code (`amemo@synced` in
  `claude plugin list`). `amemo install claude-code --unless-synced` installs amemo into Claude Code directly until
  the plugin arrives, then removes the direct install so the server and hooks are not there twice — and puts it
  back if the plugin goes away. The amemo app for Windows runs it by itself.
- **Updates and removal.** Run `amemo install cowork` again after moving amemo, then upload the new zip.
  `amemo uninstall cowork` deletes only the zip; remove the plugin itself in **Customize → Plugins**.

**Explore notes in the conversation.** Ask “Find my notes about the seminar and show me the atoms you
opened.” In an [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) host, `amemo_explore`
opens an inline panel showing recent atoms opened by the assistant in this conversation or MCP session.
The panel follows new reads while it is open. Select a note to keep reading its pinned revision while the
list updates, follow a current link, or search for another atom. Your clicks appear under “Opened by you.”
A text-only host receives the ordered references and revisions at the time of the call.

- **Local Claude Cowork.** Install the Cowork zip above, enable amemo and enable interactive connectors in
  the Claude app. Choose a session that can run this machine’s local MCP server. The host decides whether to
  render the panel. [Interactive connectors in Claude](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude)
- **ChatGPT Work.** If the workspace permits custom MCP servers, connect amemo under Plugins → Add custom
  MCP server. Use the address from **Cloud chats** (OAuth sign-in), or a Secure MCP Tunnel to the local server; its
  stdio command is `amemo mcp --agent model:chatgpt`. Select amemo in a conversation and ask to explore. [OpenAI connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [Authentication](https://developers.openai.com/plugins/build/auth)
- **What is shared.** Successful atom opens with `amemo_browse(ref=…)` and `amemo_get` enter the assistant’s
  trail in completion order. Search hits and suggested neighbors enter the trail when opened. The visible
  panel polls amemo through the host and rechecks access to pinned revisions. It excludes private and
  inactive notes. The host receives the displayed contents.
- **Scope and retention.** The panel shows up to 20 recent read batches. ChatGPT supplies a conversation ID.
  Other hosts can use a dedicated MCP session or stdio connection. A stateless HTTP host that supplies no
  conversation ID can display specific reads with `amemo_explore(read_ids=[…])`. Their identifiers and the
  live trail expire on server restart or eviction. [ChatGPT tool-call metadata](https://developers.openai.com/plugins/reference)

The integration test loads the advertised `_meta.ui.resourceUri` in a sandboxed browser frame and forwards
its navigation and activity requests to amemo over MCP. To check a signed-in host, ask it to open the
explorer, then ask it to read another atom in the same conversation. The existing panel should gain that
atom under “Opened by the assistant.” Open a link yourself and check that it appears under “Opened by you.”

**Scheduling `amemo-verify`.** The semantic reviewer is an agent run on a schedule of your choice, for example
every night with cron:

```cron
# m h dom mon dow
30 3 * * *  cd ~/notes && claude -p "Use the amemo-verify skill: review up to 20 open semantic items." >> ~/.local/state/amemo/verify.log 2>&1
```

or a systemd user timer:

```ini
# ~/.config/systemd/user/amemo-verify.service
[Service]
Type=oneshot
WorkingDirectory=%h/notes
ExecStart=/usr/bin/env claude -p "Use the amemo-verify skill: review up to 20 open semantic items."

# ~/.config/systemd/user/amemo-verify.timer
[Timer]
OnCalendar=*-*-* 03:30
Persistent=true
[Install]
WantedBy=timers.target
```

`systemctl --user enable --now amemo-verify.timer`. The agent needs the amemo MCP server (`amemo install …`).

**Background linking (`amemo maintain`).** amemo can run one linking pass per crystal itself: a linker agent proposes
typed links between notes changed since the last pass, and a reviewer agent with a *different exact model* accepts or
rejects them. A link is published only when amemo observed both models in the clients' own output. Each run gets a
short-lived credential in its environment only; it is never written to config, logs or backups.

```bash
amemo maintain enable                      # automatic passes while the desktop app is open or in the tray
amemo maintain configure --reviewer claude-code:claude-sonnet-5-5   # exact model IDs only, not aliases
amemo maintain now                         # one pass right away
amemo maintain status                      # last pass, executors, why publication is off, pending proposals
```

In Settings → Agents, OpenCode 2 can serve as Catalyst. Enter the provider and model as shown by OpenCode,
for example `openai/gpt-5.4`. Chat runs in an archived, standalone OpenCode session with tools disabled.
Background proposals use only the amemo MCP tools. To connect an interactive OpenCode installation, run
`amemo install opencode` globally or with `--project DIR`. [OpenCode CLI](https://opencode.ai/docs/cli)

Automatic publication requires two different observed models. Choose **Codex (OpenAI API)** or **Claude Code**
for each role. For Codex API, set `OPENAI_API_KEY` in the amemo service environment and
use an exact provider snapshot such as `codex-api:gpt-5.4-2026-03-05`. This connection bills that API account.
amemo checks the serving model on every completed HTTPS response before it seals the run. The ordinary Codex
connection uses the CLI sign-in and OpenCode uses its configured provider. Their CLI streams omit serving model
evidence, so proposals from those connections wait. [Codex custom provider](https://github.com/openai/codex/tree/rust-v0.174.0/codex-rs/responses-api-proxy)

Settings → Catalyst lists each provider's accounts. **System login** is the client's own sign-in on this computer;
for Claude it is the Claude Code subscription. amemo removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from
every Claude Code process it starts, so a key set for other tools never moves Catalyst off the subscription.
If Claude Code is signed out, **Sign in** opens `claude /login` in a terminal (Windows) or shows the command. An API
key is a separate account added with **Add**: it is stored in the crystal, shown only by its last four characters and
left out of backups. Notes Catalyst writes itself are its memory; they appear under the **Catalyst** author scope,
and **Catalyst may write its own notes** turns writing them off.

**Catalyst's team.** Besides answering questions, Catalyst takes on larger jobs. Type `/` in the chat field:

| Command | What it does |
|---|---|
| `/deep_revision` | checks selected records or a crystal for contradictions and gaps and builds a report |
| `/research` | finds sources online and proposes new records |
| `/literature_review` | reviews the literature on a topic, with sources |
| `/team` | sets up the specialists: roles, models, style, version history |
| `/ontology` | shows what another schema of kinds and links would change in a crystal |

Jobs run through Claude Code, Codex, a Claude API key or an OpenAI key. You set the order of the connections and the
daily budget in Settings → Catalyst. When a subscription reaches its limit, Catalyst asks whether to wait or to go on
with a key, and names the price of a step. Records change only after your decision.

A pass
that is skipped, interrupted or does not read every changed note keeps its checkpoint, and the next pass reads the
whole interval again. Installing or removing the schedule is idempotent and never changes the on/off and pause switches.

## How it works

```mermaid
flowchart LR
    agents["Agents<br/>MCP · CLI · hooks"] -- propose --> check
    people["People<br/>web UI · CLI"] -- write --> check
    check["check.submit<br/>1 schema and templates<br/>2 quote found in the file<br/>3 common sense<br/>4 duplicates"]
    check -- one transaction --> base[("PostgreSQL + pgvector<br/>atoms · links · revisions")]
    check -. cited files by digest .-> files[("OCFL object store")]
    base --> queue{{"review queue"}}
    queue -- confirm or reject --> people
    base --> search["search recipes<br/>exact_fact · similar<br/>what_changed · around_entity"]
    search -- short cards, then full records --> agents
```

Every write goes through `check.submit`. It checks the whole batch, then writes it in one transaction:

1. **Schema and templates:** fields, types, link rules and UCUM units.
2. **Binding to the source:** the quote is found in the file, the page matches, and the numbers of the
   claim appear in the fragment. Works for PDF, Markdown, xlsx and docx. A scanned PDF page (an image
   without a text layer) is OCR'd with Tesseract through PyMuPDF when OCR is installed (`amemo ocr install rus
   eng` or a system Tesseract, see [scanned PDFs](#scanned-pdfs-ocr)). A quote matched against OCR
   text gets an `info` finding `quote_ocr` and a softer fuzzy threshold; without OCR such pages are
   reported as having no text layer.
3. **Common sense:** value ranges, units, and contradictions with atoms already in the crystal.
4. **Duplicates:** by text and by vector.

An error at level 1 or 2 rejects the batch with a report. Otherwise each record gets a status:

| Status | Meaning |
|---|---|
| `draft` | Passed levels 1–4 without remarks; waits for the semantic review (level 5) |
| `needs_review` | Has a warning or a high risk; waits for a person |
| `auto_verified` | Passed all five levels with low risk |
| `verified` | Confirmed by a person against the source. A person's own record is verified at once |
| `rejected` | Rejected by a person |
| `deprecated`, `superseded` | Retired; kept for history |

**What an atom looks like** (`amem.atom/1`):

```yaml
kind: fact
key: pgvector.hnsw_max_dimensions
label:
  en: pgvector indexes vector with HNSW up to 2,000 dimensions
  ru: "pgvector: индекс HNSW по vector — до 2000 измерений"
summary_plain:
  en: Longer embeddings need halfvec, up to 4,000.
  ru: Длинные векторы индексируются через halfvec, до 4000.
content:
  values:
    - {property: max_indexed_dimensions, amount: 2000, unit: "1"}
sources:
  - path: pgvector/README.md
    selectors: [{type: heading, value: HNSW}]
    quote: vector - up to 2,000 dimensions
    role: primary
```

The agent never sets the status; the checks and people do.

**Core concepts**

| Concept | What it is |
|---|---|
| **Atom** | A small typed claim: fact, term, method, decision, question, lesson, requirement or parameter |
| **Entity** | What atoms are about: project, document, edition, organization, person, place, software, topic |
| **Object** | A source file, web page or message. Files are stored once by content digest |
| **Link** | A typed relation between records, with rules for its ends. Links are retired, never deleted |
| **Revision** | One change of a record: a canonical body, a content hash, an author and a reason |
| **Pack** | A domain vocabulary with templates and kind profiles. The core is a pack too |
| **Bundle** | A portable selection of records (`amem.bundle/1`), with or without files |

**Search recipes.** Five named recipes return plain JSON, so agents can work with them directly:

| Recipe | Answers |
|---|---|
| `exact_fact` | *What exactly is X?* Codes, marks, full text and vectors merged with RRF |
| `similar` | *What else is like this?* Semantic neighbours of a text or a record |
| `what_changed` | *What changed since Monday?* Revisions, decisions, statuses, moves and links |
| `around_entity` | *What do we know around X?* Shortest paths over links, rated by the weakest link; stops at `limit` (300 by default, was unlimited before), `total` counts nodes without it |
| `overview` | *What does the whole crystal look like?* Hubs by number of links (`degree`), their neighbours, the edges between them; filter by `project` |

Agents mark the atoms that helped them. These marks decay over time and give a small, capped boost in
ranking. They never change a status or skip a check.

## Roadmap

- [x] **Core and storage:** LinkML schema, revisions, objects by digest, domain packs
- [x] **Search engine:** four recipes, RRF ranking, usefulness marks, backups
- [x] **Automatic checks** (levels 1–4) and a **review queue** with leases, audit and metrics
- [x] **Ontology:** entity profiles, live cards, portable bundles
- [x] **Library for the service:** folders, record lists, references by key, object view
- [x] **HTTP service:** `amemo serve` with the [v1 contract](docs/api/http-v1.openapi.yaml)
- [x] **CLI and MCP server:** three-step retrieval, usefulness marks, `<private>` stripping
- [x] **Agent memory:** Claude Code hooks, Codex CLI, `amemo install`, core skills
- [x] **Writing from the web:** forms from templates, my kinds, uploads, tasks for agents
- [x] **Web UI:** all screens, on the service and on mock data; checked end to end against the service
- [ ] **asearch:** file search as an amemo plugin

## Working as a team

A cloud crystal lives on a [server](docs/team-server.md): members connect it to their own amemo and keep a
synchronised copy. Commit `.amemo.toml` (`amemo project bind CRYSTAL`) to a repository, and agents working there write
decisions, deviations, open questions and notes to the cloud crystal and keep facts about the person in the personal
one. A deviation from the project is written in one form (what it was, what did not work, what was decided) and,
once a person accepts it, supersedes the record it departs from. `amemo news`, `/amemo:news` and a short summary at
the start of a session show what others decided since you last read.

## Documentation

| | |
|---|---|
| [Library reference](docs/library.md) | Data model, search, checks, review queue, cards, bundles, folders, backups |
| [HTTP API v1](docs/api/) | The OpenAPI contract between the service and the web UI |
| [Manifesto](docs/MANIFESTO.md) | Why amemo exists and what it stands for |
| [Design specs and plans](docs/superpowers/) | How each subproject was decided and built |

**Good to know**

- Text has two slots, `ru` and `en`; a record needs at least one, so a crystal can be kept in English only, as
  the sample is. Labels and snippets come in the language asked for — the UI language (`Accept-Language`),
  `--lang` in the CLI, `lang` in MCP tools, otherwise `AMEMO_LANG` — and fall back to the other slot. Full-text
  search indexes `ru` with the Russian configuration and `en` with the English one; the optional local vector
  model is multilingual.
- Vectors are local and optional: `pip install -e ".[embed]"` adds fastembed, and `amemo embed enable`
  downloads the model only with a person's permission ([Semantic search](#semantic-search)).
  `AMEMO_BACKEND=none` turns the semantic channel off, and lexical search keeps working.
- Backups need the PostgreSQL 18 client (`pg_dump`, `pg_restore`, `psql`) in `PATH`, in `AMEMO_PG_BIN` or in `pg_bin` of `amemo.toml`.

## Development

```bash
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"

# test database: PostgreSQL 18 (port 5433)
docker compose --profile test up -d --wait db-test

# run the tests (backup tests need the PostgreSQL 18 client)
.venv/bin/pytest -q
```

To use other ports or servers, set `AMEMO_TEST_DSNS="postgresql://…/test,postgresql://…/test"`. A missing
test database or client counts as a failure, not a skip. If your environment exports a `PYTHONPATH` from
other tooling (ROS, for example), it breaks pytest plugin autoloading, so run `env -u PYTHONPATH .venv/bin/pytest -q`.

After editing `amemo/schema/amemo_v1.yaml`, regenerate the models:

```bash
.venv/bin/python tools/gen_schema.py          # writes amemo/model_v1.py and the JSON Schema
.venv/bin/python tools/gen_schema.py --check  # CI check: generated files are up to date
```

Shipped packs (`amemo/packs/`): a change to a pack's `pack.yaml`, `vocab/` or `templates/` needs a new `version` in
its `pack.yaml`, or every installed base refuses the pack and the update rolls back. Skill texts (`skills/`) need no
new version. See [`amemo/packs/README.md`](amemo/packs/README.md); CI checks this against the latest release.
Before pushing, enable the privacy check: `git config core.hooksPath tools/hooks`; the hook reads its patterns from `~/.config/amemo/private-patterns.txt` (outside the repository).

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) in English:
`type(scope): subject`, at most 100 characters, e.g. `fix(service): reject NUL in parameters`. The same
`core.hooksPath` enables a `commit-msg` hook that checks this when you commit;
`python3 tools/check_commits.py --revs origin/main..HEAD` checks a range by hand.


The web UI lives in [`web/`](web/) (React 19, HeroUI v3, TanStack). Run `npm run lint`, `npm test` and
`npm run e2e` there.

## Contributing

amemo is built in the open. Issues and discussions are welcome. For a larger change, please open an issue
first so we can agree on the approach. Every pull request runs the `ci` workflow (tests on PostgreSQL 18)
and the `commits` workflow (Conventional Commits in English); changes to `web/` also run the `web` workflow.

## Built with

[PostgreSQL](https://www.postgresql.org/) ·
[pgvector](https://github.com/pgvector/pgvector) ·
[LinkML](https://linkml.io/) ·
[OCFL](https://ocfl.io/) ·
[PyMuPDF](https://pymupdf.readthedocs.io/) ·
[fastembed](https://github.com/qdrant/fastembed) ·
[React](https://react.dev/) ·
[HeroUI](https://www.heroui.com/) ·
[force-graph](https://github.com/vasturiano/force-graph)

## License

GNU Affero General Public License v3.0 only (AGPL-3.0-only), see [LICENSE.txt](LICENSE.txt) and [NOTICE.txt](NOTICE.txt).
© 2026 empty-complete.

You may use, study, change and share amemo freely. If you distribute a modified version, or run one as a
service for other people over a network, you must offer its complete source code under the same license.

The domain packs in `amemo/packs` (vocabularies and templates) are data and stay under the MIT license, so they
can be reused anywhere.

A commercial license without the AGPL conditions (for example, for a closed hosted service) is available from
the author — open an issue on GitHub. Versions released before the change to AGPL remain available under MIT.

<p align="center"><sub>amemo is a tool for remembering well.</sub></p>
