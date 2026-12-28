# amemo command line

[Справка на русском](cli.ru.md) · [Back to README](../README.md)

You get the `amemo` command by installing with pipx, pip or uv (see the [README](../README.md#download-and-install));
in a copy of the repository `pip install -e .` provides it. After the Windows installer it is
`%LOCALAPPDATA%\amemo\bin\amemo.exe`. The command talks to the database directly and does not need the service. It takes
the database address from `AMEMO_DSN` or from `~/.config/amemo/amemo.toml`, where `amemo init --dsn …` writes it.

## Commands

```
# setup and running
amemo init [--dsn DSN] [--ocr LANGS]      database and file store; --ocr rus,eng — recognise scans
amemo setup --pg-bin DIR [--data DIR]     own PostgreSQL in a data folder, amemo.toml, database (--docs --restore --embed --ocr --agents)
amemo pg start|stop|status                the PostgreSQL that amemo setup created
amemo serve [--host --port --no-auth]     HTTP API, /mcp and the web UI
amemo doctor [--project DIR]              check: database, store, model, documents, OCR, agents, service
amemo update [check|install|auto on|off]  updates
amemo backup create|list|restore|verify   database backups
amemo ocr install|list|remove             languages for recognising scans
amemo embed enable|status                 semantic search

# records
amemo search QUERY [--kind --limit --about --author]   search, step 1
amemo timeline REF                        what is around a record, step 2
amemo get REF...                          full records, step 3
amemo card REF                            properties of a record
amemo submit FILE.json                    write a batch: proposals, links, reason ("-" reads stdin)
amemo revert CHANGESET                    revert a whole batch (person only)
amemo review list|claim|release|resolve|stats   review queue (a program claims and resolves only on a team server)
amemo duplicates scan|clear|undo|auto     find duplicates, merge clear ones, undo a merge
amemo folders tree|create|delete|rename|move    folders
amemo export|inspect|import FILE.zip      bundles (import is a dry run without --apply)
amemo migrate obsidian|notion|evernote PATH     move notes into a new crystal (--into an existing one, --dry-run)

# crystals and team
amemo base [name [NAME]]                  database summary and name
amemo crystal [list]|create|rename|move|merge|publish|kinds   crystals of this database
amemo news [CRYSTAL] [--topic --read]     what others wrote since you last read
amemo project bind|show|trust|untrust     bind a repository to a crystal
amemo remote add|list|sync|status|remove  connected cloud crystals
amemo team init|invite|members|role|remove|log|admit   the server of a cloud crystal (run on the server)
amemo identity [adopt UID] [--name NAME]  your permanent id and name
amemo token create|list|revoke            tokens of a shared service

# agents
amemo connect [PROGRAM|all]               list or connect programs (all skips WSL for agents and shared services)
amemo connect PROGRAM@wsl:NAME            connect claude-code or codex in WSL (--dry-run prints the command)
amemo disconnect PROGRAM@wsl:NAME         disconnect it in WSL (--dry-run prints the command)
amemo install|uninstall AGENT             connect or disconnect one agent
amemo tasks list|cancel                   tasks for agents
amemo maintain enable|disable|pause|resume|status|now|configure   Catalyst's background work
amemo mcp [--agent model:NAME]            MCP server on stdio; an agent starts it (--place wsl:NAME: from WSL)
amemo hook EVENT                          hook; an agent starts it
```

`amemo COMMAND --help` shows every option of a command. The service, Docker, OCR and semantic search are described in
[service.md](service.md). See [agents.md](agents.md) for `connect`, `disconnect`, `install`, `mcp`, `hook` and `maintain`.

## Output

Text for people, or `--json` with the same object the HTTP API returns for that operation. Command messages are in
English. An error names what to do next: «set AMEMO_DSN or run amemo init». `--lang ru|en` selects the language of
record labels and excerpts.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Environment: no database, no file store |
| `2` | Wrong call, or the command is for a person only |
| `3` | Ambiguous text instead of a reference; the candidates are printed |
| `4` | Not found |
| `5` | The check rejected the batch; the report is printed |
| `6` | Conflict: the item is already resolved, the folder is taken, a bundle collision |

`AMEMO_DEBUG=1` adds the traceback of an internal error to stderr.

## Who writes

In a plain terminal it is the person `AMEMO_AGENT` (by default `person:` and your OS user name). When the environment
belongs to an agent, the command runs as a model: `CLAUDECODE=1` gives `model:claude-code`, the Codex sandbox variables
give `model:codex`, `AMEMO_AS_MODEL=name` gives `model:name`. `--agent` sets the agent explicitly, but never `person:`
inside an agent's environment.

A command run by a model sees and changes only what you opened to its program: by default it reads and writes your own
crystals and only reads the cloud ones ([agents.md](agents.md)). Private records and closed crystals do not exist for
it, in lists and counts too. Your own commands know no such limit.

A model may run `amemo backup create`, but without rotation: `--keep` and `restore` are for people. Only a person
installs OCR languages, turns on semantic search, changes crystals and issues tokens.

## Crystals

One database holds several crystals, and every record belongs to one of them. In the app they are in Settings →
Crystals. A record you write without choosing a crystal goes to **Inbox**, and a record of a connected agent over MCP
or HTTP goes to **From agents** («Входящие» and «От агентов» when the screen is Russian). amemo creates these crystals itself; you can choose others in
Settings → Catalyst → Where notes go. `amemo submit` writes new records to the main crystal.

`amemo crystal list` shows the crystals with record counts. `create NAME` adds one, `rename ID NAME` renames it,
`move ID REF...` moves records into it without a new revision. `merge ID --into ID` moves all records into another
crystal and closes the first one. There is no delete. The main crystal and the crystals that receive new records
cannot be merged away. `publish ID REF...` moves personal records into a connected cloud crystal, `kinds ID` shows
and sets the kinds of records a crystal accepts. Only a person changes crystals. The main crystal and the database
share one name: `amemo base name NAME` changes both.

## Cloud crystals

`amemo remote add ADDRESS CODE` accepts an invitation (`-` reads the code from stdin). An invitation made for another
id, such as one for a second computer of the same person, is refused with `409 identity_mismatch` before the code is
used; `--this-is-me` takes that id, and the own records of this computer move to it. `--rebuilt` or `--not-rebuilt`
answers whether a crystal the server names is the same crystal made again from the copy kept here.

`amemo remote sync [NAME]` exchanges now. `--off --confirm` keeps the crystal in brief: the connection stays and the
copy on this computer is removed; `--move-to CRYSTAL` takes the records that were not sent into a personal crystal.
`--on` makes the copy again. `--resend-lost` sends again the revisions a server lost when it was restored from a
backup; a version that waited for a decision waits there again, and so does an edit of a program over the text of a
person. A waiting version stays here when it would not wait there, when another version of yours already waits there,
and when another member wrote it: it leaves from their own computer. A text the server refuses stays here too, and
the others still go. The answer names each such record.
`amemo remote list --check` asks each server for the role and the state of the connection.

`amemo search --about atm:…` keeps to a record and its parts; `--author` chooses whose records: `mine`, `agents`,
`keeper` (Catalyst), `others` (other people and unknown authors) or the id of a writer, such as `person:anna`. Repeat it
for several authors.

Documents, reference lists, styles and Zotero have no commands: they are in the app and in the MCP tools
`amemo_references` and `amemo_document` ([agents.md](agents.md)).

## Tokens

`amemo token create person:ann` (or `model:…`, `--read-only`) prints the token once. Only its hash is written to the
file `AMEMO_TOKENS` (or `--file FILE`); without either the command fails. The service reads the file when it starts, so
restart it after you issue or revoke a token. Only a person issues and revokes tokens. The server of a cloud crystal
does not read this file: `amemo team invite` invites people there ([team-server.md](team-server.md)).

## Backups

`amemo backup create` makes a copy of the database; with `--snapshot` it also copies the file store: the copies of
files amemo keeps, not the files that stay in their place; `--snapshot --with-files` carries those too, and restored
they become copies. `amemo backup verify` restores the copy into a temporary database and checks it. `amemo backup
restore FILE` restores into an empty database; `--objects DIR` puts the snapshot's file store there instead of
`AMEMO_DATA`. A backup needs the PostgreSQL 18 client (`pg_dump`, `pg_restore`, `psql`) in `PATH`, in the folder
`AMEMO_PG_BIN` or in `pg_bin` of `amemo.toml`.

**Auto backup** (Settings → General → Backup) makes a folder `amemo-…` in the folder you chose. Its copies share the files, so
keep it whole. A new computer begins with it by «Restore from a backup» in the installer (the step of the data folder)
or by `amemo setup --restore FOLDER`. To restore by hand, stop the service, create an empty database, put it as `dsn`
and a new empty folder as `data` into `amemo.toml` and run `amemo backup restore FOLDER` with the folder you chose: the
newest whole copy comes back, the database and the files. The `.json` of an older copy instead of the folder restores
that one.

## Settings and environment

Each setting can be a key in `amemo.toml` or a variable. The variable is stronger than the file.

| Key in `amemo.toml` | Variable | What it sets |
|---|---|---|
| `dsn` | `AMEMO_DSN` | The PostgreSQL connection string |
| — | `AMEMO_CONFIG` | Another `amemo.toml` instead of `~/.config/amemo/amemo.toml` |
| `data` | `AMEMO_DATA` | The file store with copies of cited files (OCFL) |
| `docs` | `AMEMO_DOCS` | The documents folder that sources point to |
| `state` | `AMEMO_STATE` | Drafts, bundles, Catalyst files outside backups, query log, update state, dictation models, pictures of texts (`~/.local/state/amemo`) |
| `state_quota` | `AMEMO_STATE_QUOTA` | Space for temporary bundles per owner (10 GiB) |
| `backups` | `AMEMO_BACKUPS` | The folder for backups |
| `pg_bin` | `AMEMO_PG_BIN` | The PostgreSQL 18 programs for backups and `amemo setup` |
| `host`, `port` | `AMEMO_HOST`, `AMEMO_PORT` | The address of the service (`127.0.0.1:8767`) |
| `tokens` | `AMEMO_TOKENS` | The tokens file of a shared service |
| `allowed_hosts` | `AMEMO_ALLOWED_HOSTS` | Extra names the service answers to |
| `ui_origins` | `AMEMO_UI_ORIGINS` | Extra pages allowed in `Origin` |
| `cloud_port` | `AMEMO_CLOUD_PORT` | The port behind the address on the internet (service port + 1; `off` disables it) |
| `agent` | `AMEMO_AGENT` | The person who writes from a terminal |
| `model_agent` | `AMEMO_MODEL_AGENT` | The model name for clients that name none (`model:local`) |
| — | `AMEMO_AS_MODEL` | Write as `model:NAME` (set by the installer for agents) |
| `lang` | `AMEMO_LANG` | The language of labels when the client asks for none |
| `query_log` | `AMEMO_QUERY_LOG` | `off` turns the query log off |
| `auto_update` | `AMEMO_AUTO_UPDATE` | `false` turns self-update off |
| `backend` | `AMEMO_BACKEND` | `none` turns semantic search off |
| — | `AMEMO_MODELS` | The folder of the semantic search model |
| `ocr`, `ocr_languages`, `ocr_data` | `AMEMO_OCR`, `AMEMO_OCR_LANGUAGES`, `AMEMO_OCR_DATA` | Scan recognition |
| — | `AMEMO_PACKS` | Extra domain packs, separated by the path separator |
| — | `AMEMO_MCP_BRIDGE` | `0` keeps `amemo mcp` on its own, without the running service |
| — | `AMEMO_URL` | The address of the service for the Claude plugin |
| — | `AMEMO_DEBUG` | `1` prints tracebacks of internal errors |

The keys `public_url` and `trusted_proxies` are for the server of a cloud crystal ([team-server.md](team-server.md)).
