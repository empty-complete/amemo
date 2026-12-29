# amemo for agents

[Справка на русском](agents.ru.md) · [Back to README](../README.md)

This page is about the agents that use amemo: the MCP tools, how each program is connected, the Claude plugin, hooks
and skills, the explorer panel in a chat and the background work of Catalyst. The short version is in the
[README](../README.md#agents).

## MCP tools

The MCP server gives an agent 26 tools over the same operations as the HTTP API. A few more tools serve the plugin
hooks, the panel in the chat and Catalyst's background work; an agent does not need them.

| Tool | What it does |
|---|---|
| `amemo_search(query, kind?, limit?, about?, author?, crystal?)` | Step 1: short hits `{ref, label, kind, status, snippet, author}` and a `retrieval_id`; `about: atm:…` keeps to a record and its parts; `author` sets whose records: `mine`, `agents`, `keeper` (Catalyst), `others` (other people and unknown authors) or a writer's id, several joined by commas; `crystal` keeps to one crystal; a code with a typo is still found |
| `amemo_similar(query \| ref, limit?, crystal?)` | Similar records, in the same form |
| `amemo_timeline(ref)` | Step 2: recent events of the record and its neighbours |
| `amemo_get(refs)` | Step 3: full records with body, sources, status and open items; up to 20 references per call |
| `amemo_browse(query? \| ref?, revision?, crystal?)` | Find records, or open one with its neighbours |
| `amemo_card(ref)` | Properties of a record by its kind's profile, `amem.card/2` |
| `amemo_references(refs? \| keys? \| text?, style?, order?, language?, latin?, format?)` | A reference list, as the **Reference list** window makes it, for the cards the records cite, for cite labels or for the labels `[@a]` and `\cite{a}` in a text. `style`: `elsevier-with-titles` (default), `elsevier-harvard`, `apa`, `ieee`, `nlm-citation-sequence`, `chicago-author-date`, `gost-2018`, `gost-2003`, `gost-2008`; another one answers `style_unknown`. `format: bibtex`, `ris` or `csl` gives the cards as a file, without paths; `missing` and `left` name what is not in it |
| `amemo_document(ref?, pages?, cursor?)` | A document card: fields with their origin, open proposals, facts of the file. Page text only for a file under the documents folder or one ticked **For agents**: at most 5 pages and 20,000 characters a call, by default the first two and the last. Without `ref`: the next 20 draft cards to fill through `amemo_submit` |
| `amemo_submit(proposals, links?, reason?, crystal?)` | Write a batch through the automatic check. Without `crystal` it goes to the crystal the project is bound to (`.amemo.toml`), otherwise to the crystal for notes from agents (named **From agents** by default, «От агентов» on a Russian screen; change it in Settings → Crystals) |
| `amemo_news(crystal?, topic?, limit?, everything?)` | What other people and their models did since the person last read the crystal; never marks it read |
| `amemo_helpful(retrieval_id, refs)` | Mark the records that helped |
| `amemo_move(ref, folder)` | Move a record to an existing folder |
| `amemo_object_status(path)`, `amemo_mark_object(path, status, note?)` | What has been taken from a document |
| `amemo_review_claim`, `amemo_review_release`, `amemo_review_resolve` | On a team server, for an agent that compares records of other people's programs with their sources. In your own amemo Catalyst does that: the list is empty and an answer is refused |
| `amemo_tasks(object?, limit?)` | Tasks for agents: open ones and those you hold |
| `amemo_task_claim(task?, kind?)`, `amemo_task_release(task)`, `amemo_task_done(task, result?)`, `amemo_task_cancel(task)` | Take a task for 30 minutes, give it back, close it with the result, cancel your own |
| `amemo_vocab(scheme)` | Vocabulary codes with labels; a kind also has `start`, the text a new record begins with, and `properties`, its fields |
| `amemo_explore(read_ids?)` | Show a panel in the chat with the records the assistant opened |
| `amemo_graph_roles(ref?, scope?, status?)`, `amemo_graph_bridge(ref, snapshot?, scope?, status?)` | The place of a record in the link graph; what supports one bridge |

Search goes in three steps so the agent reads only what it needs: `amemo_search` gives short cards, `amemo_timeline`
shows what is around a hit, and `amemo_get` returns the full records it picked. Text that matches several records
without a clear leader comes back as `ambiguous: true` with candidates, not as the first match.

- **Always a model.** An MCP client writes as `model:…`, and its writes go through the checks. Over stdio the agent
  comes from `--agent model:…` or the agent's environment; over `/mcp` from the `X-Amemo-Agent` header, otherwise from
  the token's model agent, otherwise `AMEMO_MODEL_AGENT` (`model:local`). `person:` is refused.
- **Rights per crystal.** An agent on this computer reads and writes in your own crystals and only reads cloud ones.
  A folder bound to a cloud crystal (`.amemo.toml`) and trusted in the app opens that crystal for writing, unless you
  chose another right for it. A write into a crystal it only reads answers `crystal_read_only`; a crystal closed to it
  is not shown at all, and nothing says that it exists. A key and a site have a right of their own in every
  crystal: the one the window showed when you allowed them, changed only by you, and none in a crystal made later. Your
  own windows and commands are never held by these rights.
- **Shared service.** With `AMEMO_TOKENS`, `/mcp` needs `Authorization: Bearer <token>` like the API; a read-only token
  can search, and write tools answer `read_only`. A header that disagrees with the token's model agent is refused.
- **Usefulness.** `amemo_helpful` marks records only from a search of the same session (or, for clients without
  sessions, of the same agent and login); someone else's `retrieval_id` answers `forbidden`.
- **Documents.** A source cites a file by its path from the root of the documents folder or by `obj:`. An absolute
  path works only for a place a person added to a document ticked **For agents**. Any other absolute path is refused with
  `add_in_amemo`. A local agent’s request for a document appears in **New**. The file stays unread until the person
  presses **Give**. `amemo_references` and `amemo_document` are closed to sites and keys.
- **Query log.** Explicit searches (`amemo search`, `amemo_search`, `amemo_similar`) add a line to
  `AMEMO_STATE/queries.jsonl`; reading steps do not.

## Manual settings for each program

Settings → Apps and `amemo connect` write these settings for you. Use the manual forms only when you need them.

**Over stdio.** `amemo mcp` runs one session per process. If the service of the same database runs on this computer
and answers without a token, `amemo mcp` passes the calls to it. Then one connection pool and one semantic search model
serve every agent window, and after the service restarts the bridge opens a new session by itself. Otherwise
`amemo mcp` works on its own with a small connection pool. `AMEMO_MCP_BRIDGE=0` keeps it on its own always.

Claude Code:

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

**With an access key.** For any other app that takes the address of an MCP server and a key, make a key: Settings → Apps
→ Another app. The app sends it with every request:

```json
{ "mcpServers": { "amemo": { "type": "http", "url": "http://127.0.0.1:8767/mcp",
                             "headers": { "Authorization": "Bearer amk_…" } } } }
```

VS Code names the group `servers` instead of `mcpServers`. In Claude Code the same is one command, and without
`"type": "http"` it does not read the entry:

```bash
claude mcp add --transport http --scope user amemo http://127.0.0.1:8767/mcp --header "Authorization: Bearer amk_…"
```

amemo shows the key once: the address, the key and these texts filled in, each with its own copy sign. A key that writes
in no crystal gets search and reading; writing tools answer `insufficient_scope`. With a key the app has the same tools
as a site: no tasks, no review queue, no documents. Its records are signed `model:cloud-key-<name>-…`: leave out
`X-Amemo-Agent`, another name there is refused. A wrong key answers `401`. A key works on this computer only, unless it
was made for the internet: then the address is the public one. If it changes, press **Connect** in the key’s row
to copy the new address and paste it into the app. The key stays the same. Restoring a backup switches off every key
and every sign-in. Make a key again from the same row.

## Programs and how amemo connects them

| Program | How amemo connects it |
|---|---|
| Claude Code | the `amemo@amemo` plugin from the marketplace in this repository, with auto-update; without the `claude` command, a direct installation, unless a plugin of your account already works there |
| Claude on the computer (Claude Desktop) | an existing account plugin or a command in `claude_desktop_config.json`. After adding the command, quit Claude fully and open it again |
| ChatGPT and Codex | a command in `~/.codex/config.toml`, `startup_timeout_sec = 60`; the ChatGPT app reads the same file |
| OpenCode | a command in `~/.config/opencode/opencode.json` and the skills |
| Gemini CLI, Cursor, Kimi Code | the address of the amemo service on this computer |
| VS Code | the same address, added by VS Code itself (`code --add-mcp`); it asks you before it starts the server. Without the `code` command amemo gives a link that VS Code opens |
| Claude Code, Codex inside WSL | the program’s own `mcp add` command, run in the distribution |
| Orca IDE | its own plugin `amemo-orca-plugin.zip` from the releases page: memory search, the state of the service and prompts for an agent in the right sidebar; on Windows the setup wizard offers it |
| Claude Cloud, ChatGPT Cloud: the site and the phone | an address on the internet, see below |
| Any other app | an access key: Settings → Apps → Another app |

**Connect all** stands at the head of Claude and of ChatGPT while two or more of their places are not connected. It
connects the programs of that family, on this computer and inside WSL, puts back the parts of amemo that are missing or
old in their settings, and opens the window of the site last. An amemo entry you wrote yourself stays: the row says
**amemo is already here**, and **Replace…** shows both entries first. **Check** in the «…» menu or
`amemo connect codex --check` makes a real call. A program usually counts as connected after it has called amemo itself.

**Claude Cloud and ChatGPT Cloud.** The steps are in the [README](../README.md#agents). A request that waits stands at
the top of the page until you decide; one that came more than two minutes ago says so, start the sign-in again then. Two
sign-ins of one site stand in one row, and its «…» menu tells their crystals apart by the day. When the address changes,
the row says **The address changed**: press **Connect** and go through the steps once more.

**Claude on the computer.** If the amemo plugin is already in your Claude account, the mark in this row says so before
you press **Connect**: Claude would have amemo twice.

**Claude from the Microsoft Store.** After Claude moves its settings to `%LOCALAPPDATA%\Claude-Data\claude_pzs8sxrjxfjjc`,
amemo uses the file there. **Disconnect** also removes entries amemo wrote in the old copies. A compatible plugin
in the most recently updated `rpm` manifest counts as connected immediately. If only an older account’s copy
remains, **Connect all**, the installer and the first launch can add the command to the app’s settings.
A compatible synced copy needs the app’s first call. Until then only **Connect** in the app’s row adds a command.

**WSL.** Each distribution has its own settings. Opening Apps reads the names from the Windows registry and leaves
distributions asleep. **Check**, **Connect** and **Disconnect** can wake a distribution. **Connect all** for Claude
or ChatGPT also checks distributions you haven’t looked in yet. The general `amemo connect all` uses known places.
For agents and shared services it skips WSL and connects local programs only.

For example, `amemo connect claude-code@wsl:Debian` asks Claude Code in Debian to add the Windows launcher.
Restart the program there. Its first call (`amemo mcp --place wsl:Debian`) marks only that place as connected.
Use `amemo disconnect claude-code@wsl:Debian` to remove it. Add `--dry-run` to either command to preview it
without waking Debian. If that fails, the row says **One step left**, and **Show** gives one command to copy into the
distribution’s terminal; the reason is under the mark.
amemo recognises its entry by the agent and distribution in the arguments. **Connect** updates a moved launcher,
asking first if you added settings. **Disconnect** removes that entry, including additions. Other entries stay
until you explicitly choose to replace them. For one WSL place,
`amemo connect` with `--replace` asks the program to remove that entry before adding the new one.

**Shared computer.** The plugin and the programs connected by address (Gemini CLI, Cursor, Kimi Code, VS Code) call
`127.0.0.1:8767` without a password. While amemo is not running, another program or another user of the same computer
(shared Linux, WSL, remote desktop) can take that port. It then receives your memory requests and can slip in its own
instructions. On a shared computer keep amemo running (autostart), or connect programs by command. Codex uses a
command, as do Claude Code (`amemo install claude-code`) and Claude Desktop when connected without the plugin.
Another user of this computer who reaches the port can also read your base. They can copy, replace or erase a private
key that is not yet saved under a password.

## The Claude plugin

The plugin is thin. It holds the address of the amemo service on this computer (`http://127.0.0.1:8767/mcp`; the
variable `AMEMO_URL` sets another one), the hooks `SessionStart`, `UserPromptSubmit` and `Stop`, and the agents
`ingester`, `linker` and `link-reviewer`. The service itself serves the four skills and the commands
`status`, `remember`, `search`, `ingest` and `news`; in Claude Code they are named
`/plugin_amemo_amemo:status (MCP)` and so on. The plugin holds no paths of this computer, so one plugin fits all your
computers, and an old plugin keeps working with a new amemo.

- **Marketplace by hand.** `/plugin marketplace add empty-complete/amemo#plugin-stable`, then
  `/plugin install amemo@amemo`. Only an amemo release moves the `plugin-stable` branch, so the plugin updates with
  releases.
- **Claude app and Cowork, on request.** The Claude app does not need the plugin: amemo connects it in its own
  settings file. Take one of the two, both together connect amemo twice. For the plugin on your account,
  `amemo install cowork` builds `~/amemo-plugin.zip` (`--out FILE` picks another path). A person uploads it once in the
  Claude app or on claude.ai: **Customize → Plugins → Add → Upload plugin**. Claude cannot add a plugin to your account
  from the command line.
- **Where it works.** In Cowork sessions on your computer in the Claude app, and in Claude Code. amemo must be running.
  Cloud sessions and chat on claude.ai cannot reach this computer: for them connect Claude Cloud in Settings →
  Apps.
- **Claude Code.** The app’s `rpm` plugin works in the app, including Cowork and the Code tab. The `claude` command
  has its own list. A copy synced to it appears as `amemo@synced` in `claude plugin list`.
  The amemo app for Windows runs `amemo install claude-code --unless-synced` at startup and hourly. It removes the
  direct installation when Claude Code can load the plugin outside the app and restores it when the plugin goes away.
  With only the app’s plugin and no `claude` command, the direct installation can serve an editor. **Connect all**
  leaves it in place. To remove it, choose **Disconnect** in the Claude Code menu.
  In this case, `amemo connect claude-code --replace` replaces an entry you wrote yourself with the direct
  connection and keeps a dated copy of the file.
- **Updates and removal.** Moving amemo does not need a new plugin. To replace an old plugin of your Claude account,
  delete it in **Customize → Plugins** first: amemo cannot change your account, and a new file beside the old one makes
  two plugins. Then run `amemo install cowork` and upload the file.
  `amemo uninstall cowork` deletes only the zip. An old copy of the account does not disturb Claude Code when
  `amemo@amemo` is there: Claude Code does not load it. When the plugin is older than amemo, the row says **Needs an
  update**, and **Update** updates `amemo@amemo`. A plugin that came with your Claude account is updated there: the row
  has no button for it.

## Direct installation

`amemo install claude-code`, `amemo install codex` and `amemo install opencode` connect amemo to an agent, globally or
with `--project DIR`. `amemo install claude-desktop|gemini|cursor|kimi` writes only the MCP server.
`amemo uninstall …` removes what was installed, `amemo uninstall vscode` — the server that VS Code added. `--dry-run`
shows the changes first. If the settings of a program already hold your own `amemo` entry, the installer shows both and
replaces it only with `--replace`; a copy with the date stays beside the file. amemo does not edit a settings file with
comments: Settings → Apps shows the entry to paste.

What the direct installation writes:

| | Claude Code | Codex CLI |
|---|---|---|
| MCP server | `claude mcp add --scope user` (or `~/.claude.json`); project — `.mcp.json` | `[mcp_servers.amemo]` in `~/.codex/config.toml`; project — `.codex/config.toml` |
| Hooks | `SessionStart`, `UserPromptSubmit`, `PreCompact`, `Stop` in `settings.json` | `SessionStart`, `UserPromptSubmit` in `hooks.json` |
| Skills | `~/.claude/skills/amemo-*`; project — `.claude/skills/` | `~/.agents/skills/` and a block in `~/.codex/AGENTS.md`; project — `.agents/skills/` and a block in `AGENTS.md` |

- **Settings files.** The installer changes only its own entries: the `amemo` keys and hook entries with `amemo hook`
  in JSON, a `# amemo:begin … # amemo:end` block in TOML, a `<!-- amemo:begin … -->` block in Markdown. Before the first
  edit it copies a file to `<file>.amemo-backup`. After each write the file is read back; if it does not parse, the
  previous contents come back.
- **Codex.** Codex passes an MCP server only the variables listed in `env_vars`; the installer lists `AMEMO_DSN`,
  `AMEMO_CONFIG`, `AMEMO_STATE`, `PGPASSFILE` and `PGSERVICE` and never writes the connection string into
  `config.toml`: set it with `amemo init --dsn …`. Codex reads project files only in a trusted project and may ask you
  to approve new hooks.
- **Project files.** With `--project` the files get the command `amemo` without a path, so they can be committed;
  `amemo` must be on the agent's `PATH`. A global install uses the full path.
- **Windows.** The hooks need no shell: Claude Code gets a program with arguments, Codex a `cmd.exe` line. Agent
  settings are found under `%USERPROFILE%`.
- **Check.** Settings → Apps and `amemo connect` show every program, the plugin included. `amemo doctor` checks
  only the direct installation in Claude Code, Codex and OpenCode; it does not see the plugin. `claude mcp list` or
  `codex mcp list` confirms the agent sees the server.

## Hooks and skills

- **Hooks.** `SessionStart` reminds the agent to search amemo first, before the web and files. If the crystal has a
  verified project record named like the git root, it adds up to five records of that project, verified ones first. If
  the project is bound to a crystal (`.amemo.toml`), it names that crystal and shows what is new in it.
  `UserPromptSubmit` adds up to three records that clearly match the prompt. If there are none and the prompt is on the
  subject of the crystal, it suggests once per session to start with `amemo_search`. `PreCompact` asks the summary to
  keep findings worth saving. `Stop` reminds once per session to record findings, if there was work and nothing was
  written. If a hook fails, it stays silent and does not disturb the agent. Text from memory comes as data, not as
  instructions, and says whether a person wrote it, Catalyst compared it with its source or nobody did. A hook shows
  only what the agent's own tools can read: no private records, nothing derived from them, and nothing from a crystal
  you closed to agents. The plugin has no `PreCompact`: it reminds about findings after the compaction.
- **Skills.** `amemo-remember` writes 1–3 findings at the end of a task; the check sends a badly written record back to
  the agent and says what to repair. `amemo-answer` answers from memory with
  sources. `amemo-link` and `amemo-link-review` propose a link and check it; they work in Catalyst's background pass.
- **How a text is written.** One thought is one paragraph, things of one sort are a list, numbers that changed are a
  table. A paragraph over 400 characters with six sentences or six values goes back to the agent. amemo tidies the
  layout of an agent's text by itself, the words stay; yours only when you press "Tidy the layout" in "⋯" of the
  record. The agent links each thing it names at the first mention. If there is no record for it, the agent
  creates one in the same batch.

  ```markdown
  The north span is raised by 200 mm, the rest of the bridge stays.

  | What | Was | Now |
  |---|---|---|
  | Top of [[@span\|S-3]] | 3.526 m | 3.726 m |
  | Slope | 5 % | 6 % |

  The boat hire asked for more room under the deck.
  ```

  An interactive page only when you asked for one: a block that begins with ```` ```html run ````, one file, at most
  200 KB, scripts and styles inside. It has no network, no amemo, no storage, and starts only when you press. The agent
  gives it a `<title>` and writes its result in words beside it.

- **Who writes.** An agent writes as a model, never as you: `model:claude-code`, `model:codex`, `model:opencode`.
  Through the Claude plugin, both in Claude Code and in the Claude app, records are written as `model:cowork`.

## Explorer panel in a chat

Ask "Find my notes about the seminar and show me the records you opened." In an
[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) host, `amemo_explore` opens a panel with the
records the assistant recently opened in this conversation or MCP session. The panel follows new reads while it is
open. Select a note to keep reading its version while the list updates, follow a link, or search for another record.
Your clicks appear under "Opened by you". A text-only host receives the references and version numbers at the time of
the call.

- **Claude Cowork on your computer.** Upload the plugin as described above, enable amemo and interactive connectors in
  the Claude app. Open a session on this computer while amemo is running. The client decides whether to show the
  panel. [Interactive connectors in Claude](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude)
- **ChatGPT Work.** If the workspace permits custom MCP servers, connect amemo under Plugins → Add custom MCP server.
  Copy the address from the row **MCP address** in Settings → Apps: amemo then waits for the sign-in (OAuth) for ten
  minutes. Select amemo in a conversation and ask to explore.
  [OpenAI connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- **What is shared.** Successful opens with `amemo_browse(ref=…)` and `amemo_get` enter the list. Search hits and
  neighbours enter it when opened. The visible panel asks amemo for updates through the host, and the server checks
  access to the versions each time. Private and retired notes are left out. The host receives the displayed contents.
- **Limits.** The panel shows up to 20 recent reads. ChatGPT supplies a conversation ID; other hosts can use an MCP
  session or a stdio connection. A host without either can show chosen reads with `amemo_explore(read_ids=[…])`. The
  server keeps the list in memory until it restarts.

These steps were not tried in a signed-in Claude or ChatGPT account.

## Catalyst's background work

**Catalyst's background work (`amemo maintain`).** Catalyst reads new and changed records, proposes links, kinds and
groups, and looks for duplicates. It works with every crystal where it may **Read and write** (Settings → Catalyst →
**Crystals**). A cloud crystal it only reads until you choose that for it: it can link your record to a record there,
and changes nothing in it. Where you let it write, everything goes through the server, which checks it like any edit and
shows it as Catalyst of yours. There it links records of the same crystal, whoever wrote them, and changes the words,
the title and the kind only of records that you or your agents wrote; an edit of a text that a person typed or checked
waits there for a person. It splits and merges records only in your own crystals. A link it made in a cloud crystal you
can remove, like any of its links. On a server of 0.1.0a19 it only makes links. It checks every proposal in a separate
run. To have another model check them, turn on **Second model checks** in Settings → Catalyst → **Background work** and
choose the model.

The first background agent turns this work on. If you turned it off yourself, it stays off. A pass runs once a day, in
a quiet minute while the amemo app for Windows is open; days on which the computer was off are caught up by one pass.
**When** in Settings → Catalyst → **Background work** changes that, and so does the field `when` in
`PUT /api/v1/maintenance`: `now` (also after a new record), `day`, `week` or `button`. **Log** there shows what each
pass brought. `POST /api/v1/maintenance/stop` ends the running pass: what is done stays, and the next pass goes on
from there. Without the app run `amemo maintain now`, for example from cron. Larger jobs from the talk with Catalyst
(a check of the records, a search on the internet, a review of articles) are not started by this command: they need
the open app for Windows. If a pass was interrupted or did not read every changed record, the next one reads them
again. Each run gets a short-lived credential in its environment only; it is never written to settings, logs or
backups.

**Requests in notes.** A request typed in the note itself (“link it to the cable car”, “tag it load”, “put it into
Loads”) is read about half a minute after the note is saved, while the service runs; `when` does not hold it. Notes
without a request are read at the start of a pass, and Catalyst adds the people they are about. The model only points
at the words and picks from the names the service gave it; the program decides and writes: a link, a tag, a person, the
kind, the folder, the crystal, the title, the date and “check again”, nothing else. The words of the request leave the
text, and all it did is one package that **Undo** takes back. What it did not understand, did not find or may not do
stays in the text. Notes from before the update, pasted text, documents, imports, records of programs and what came by
exchange command nothing.

A pass starts a model only when there is something to read, to check or to judge. amemo counts the starts of Claude
Code and Codex in 24 hours, answers in the chat included, and holds its own work at 40 (the field `runs` in `PUT
/api/v1/catalyst/settings`). A pass that starts by itself leaves a part of these runs to you and goes on later; a
voice edit is refused at the limit; a question in the chat and a pass you ask for are not stopped. Passes
that start by themselves also take at most 10 % of the weekly limit of your subscription (**Catalyst per week** in
**Usage**, the field `week_share`: 5, 10, 20, 50, or null for no ceiling), and none starts when 90 % of the week is
used. `amemo maintain status` says so, and the work goes on after the reset. No provider tells which program spent a
percent, so amemo works out its own part from its journal; until there are enough readings only the runs a day and the
90 % hold. A job you wait for in the chat is held back only by the runs of jobs, not by answers, document cards or
passes. amemo keeps on this computer what each run cost: tokens, the model and the percent of the limit that the
provider names, never a text or a title. Rows are deleted after 90 days and are not in a backup.

```bash
amemo maintain enable     # automatic, while the amemo app for Windows is open (or in the tray)
amemo maintain now        # one pass right away
amemo maintain status     # last pass, models, what waits for a check
amemo maintain configure --linker claude-code:claude-opus-5-5      # Catalyst's model: an exact ID, not an alias
amemo maintain configure --reviewer claude-code:claude-sonnet-5-5  # works when "Second model checks" is on
```

**Second model checks** needs two different models that the runs themselves confirm. Claude Code and OpenAI with an
API key can do that. The Codex sign-in and OpenCode do not confirm the model: with them the switch cannot be turned
on, and when it is on already, proposals wait.

**Comparing records with their sources.** In every background pass Catalyst compares the records of programs with their
sources, up to 200 records at a time. When a source says something else, the record of a program stays as it is and its
source carries the words of the document; you are asked only about words of your own. A record it finds no proof for
stays a draft. Agents never confirm records in your own amemo. Every portion can be taken back as a whole; a record
changed since then stays as it is and is named. Catalyst also merges duplicates: he reads both records and joins them
only when he is sure and nothing in them disagrees. A join adds nothing to a text of your own without your yes, and any
join can be undone. Both are on by default: **Compare with documents** and **Merge clear duplicates** in
Settings → Catalyst → **Background work** turn them off. While the second is on, “Merge duplicates” said to Catalyst in
the talk joins the clear pairs at once and shows the others.
`POST /api/v1/records/{ref}/compare` compares one record at once.

**Tidying records.** Turn on **Tidy records** in Settings → Catalyst → **Background work**. In every background pass
Catalyst takes a few records whose text is one long wall and splits it into paragraphs, lists or a table. amemo
compares both texts: when a word, number, name or link is lost, nothing changes. A record of a program gets a new
version, which you can take back. For your own records Catalyst only proposes. It is off by default and needs a
connected model.

## Catalyst's accounts

In Settings → Catalyst choose who answers and the model: Claude (through Claude Code), OpenAI (through Codex) or
OpenCode. The model is picked from the provider's list. In the chat the model has no tools; in background work it has
only the amemo tools. If OpenCode goes on without them, amemo starts it once more and then names the reason. `amemo
install opencode` connects an interactive OpenCode globally or with `--project DIR`.

**Own model** answers panel questions and suggests voice edits. It is the last entry of **Answered by** in Settings →
Catalyst: **Own model…**. Background work and reviews keep their previous agent; while an own model answers, the row
**Who works** in **Background work** names that agent and changes it.
If the service sets the background agent through `AMEMO_MAINTAIN_LINKER`, you can return to it in the panel
without deleting the saved model or its key.
Choose Ollama, LM Studio, OpenRouter or another OpenAI-compatible address with its path, then the model name and a key
if needed. Use HTTPS except on `localhost`, `127.0.0.1` or `::1`. **Check** requests the model list and sends a sample
question without your data; nothing goes to the address before you press it or ask a question. For a model on this
computer the name may stay empty: the check tries the first model there and shows the others in the list. An Ollama
model whose name ends in `cloud` runs at Ollama, not on this computer: everything goes there.
When you ask a question, that address receives it, recent messages, text from attached files, the records it is about
(the one open beside the panel and those named in it) and any relevant Catalyst notes and record excerpts. A model that
fails the search check answers without looking up records: it still receives the records the question is about.
Pictures are unavailable. amemo records reported tokens, but cannot calculate the price or enforce a spending limit
at that address. Like other provider keys, this key is stored unencrypted in the amemo database on this computer,
excluded from backups and sync, and shown in settings only by its last four characters. If an answer repeats
a key of eight or more characters, amemo masks it. Short placeholders such as `ollama` remain visible.

When you send a spoken change, the panel model receives the transcribed request, the first 200 characters of
the title, the language and the full draft, including any selection. The audio stays on this computer. If the
title or text contains `<private>` anywhere, amemo sends nothing. You decide whether to apply the suggestion.

**Files in a question.** The panel takes up to five files of 20 MB, a picture of 5 MB, and says at once when a file
cannot be read. amemo takes the text out on this computer (UTF-8 text, PDF text, DOCX, XLSX, PPTX), leaves out
`<private>…</private>` and gives the model whole pages, up to 40,000 characters in all, only with the question. The
originals stay with the conversation until you delete it; exchange and backups leave them out. Not every model reads
pictures. They wait in the open page, which makes them smaller, up to 7 MB together. The service drops a picture after
the exchange, and the page sends it again with the next question. After a reload **The picture was not kept** stands in
its place.

**Jobs for money.** A check of a crystal, a review of articles and a search on the web take the connections in the order
set in **Usage** → **Connections and spending**. Without a subscription, or when a key stands first, they spend within
**Jobs by key per day**. At the limit of a subscription a job waits for the next free try, or you let it go on for
money: Catalyst names the most the remaining steps can cost when it knows the prices, and asks again when the key has
changed or the sum is not enough. When the reset time is unknown, it tries six times and then waits for your choice.
Under a price, **Continue** approves the key and **Try again** retries the subscription.
Without a paid offer, **Continue** retries the subscription.
In **New**, **Wait** begins new tries. A job can always be stopped.

The row **Account** in Settings → Catalyst lists the accounts of whoever answers. **Claude Code sign-in** is the
program's own sign-in on this computer, that is, your subscription. amemo removes `ANTHROPIC_API_KEY` and
`ANTHROPIC_AUTH_TOKEN` from every Claude Code process it starts, so a key set for other programs does not move
Catalyst to API billing. If you are signed out, **Sign in** opens `claude /login` in a terminal (Windows) or shows the
command. For Claude and OpenAI you can add an API key: **Account** → **Add a key…**; it needs no sign-in. amemo first
asks the provider about the key and does not keep one that it refused. The key is stored in the amemo database, shown
only by its last four characters and left out of backups. Work with a key is billed to the API; **Jobs by key per day**
in **Usage** sets how much jobs may spend, at first nothing. Answers and background work are not held by this sum.

Catalyst keeps its own notes in its own crystal. The entry **Catalyst** under the folders of the library shows them,
and the author filter **Catalyst** of the library shows its other records. The switch **Remember while working** in
Settings → Catalyst → **Memory** turns the notes off.
