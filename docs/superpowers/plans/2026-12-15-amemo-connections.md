# Plan: «Подключения», one-click connect, marketplace plugin, thin plugin

Spec: `docs/superpowers/specs/2026-12-15-amemo-connections-and-cloud-access-design.md`, parts 1 and 2 and the
evening change, items 1, 2, 3 and 6. Part 3 (OAuth, tunnel, items 4 and 5) is another branch.

## Research: which program can use amemo, and how (checked 15 December 2026)

Sources were read on that day; links are in the «Source» column, and «Verified how» says whether a row rests on
the product's docs or source, on a web search only, or on a test. No row was tested on a real program. «amemo» = what `amemo connect` does by itself.

| Program | MCP support | Way amemo uses | amemo does | Left to the person | Source | Verified how |
|---|---|---|---|---|---|---|
| Claude Code | stdio and HTTP servers, plugins, marketplaces, skills over MCP (v2.1.331+) | plugin `amemo@amemo` from the marketplace in this repo at the release branch `plugin-stable`, auto-update on unless the person set it | only while `plugin-stable` exists: `claude plugin marketplace add empty-complete/amemo#plugin-stable`, `claude plugin install amemo@amemo`; after the plugin is in `claude plugin list`, `extraKnownMarketplaces.amemo` = our source with the ref and `autoUpdate: true` unless the person set it (a foreign source is kept); removes the direct install when the plugin is on. A working direct install is kept; switching is a row action | nothing; a running session needs `/reload-plugins` | code.claude.com/docs/en/plugins/install, …/host-marketplace, …/loading, …/settings-reference | docs read (code.claude.com, Context7) |
| Claude app (Cowork, chat on this computer) | account plugins (upload ZIP), synced to the machine | the same plugin, ZIP built by amemo | builds `~/amemo-plugin.zip`, opens the folder | one upload: Customize → Plugins → Upload. amemo cannot upload into the account (no documented API) | claude.com/docs/plugins/build | docs read; the upload step not tested |
| Claude Desktop (chat with local servers) | stdio only, `claude_desktop_config.json` → `mcpServers` `{command, args, env}` | command `amemo mcp --agent model:claude-desktop` | writes the active file (part 2) | restart the app | modelcontextprotocol.io/docs/develop/connect-local-servers, anthropics/claude-code issues 26073, 25579 | Store app move observed in 20.5529, undocumented |
| Codex CLI and app | stdio and HTTP, `[mcp_servers.NAME]` in `config.toml`; `startup_timeout_sec` (default 30 s), `env_vars` | command, as now, plus `startup_timeout_sec = 60` | writes the block; a hand-written `[mcp_servers.amemo]` outside the block is shown and replaced only with `--replace` | approve new hooks once | github.com/openai/codex codex-rs/config/src/mcp_types.rs, codex-mcp/src/rmcp_client.rs | source read (codex-rs) |
| ChatGPT (web, apps) | remote MCP over HTTPS only, custom connector (developer mode), OAuth | address + OAuth (part 3) | nothing in this branch | part 3 | developers.openai.com/api/docs/guides/developer-mode | docs read |
| Claude chat on claude.ai, phone | remote connectors over HTTPS, OAuth | address + OAuth (part 3) | nothing in this branch | part 3 | claude.com/docs connectors | docs read |
| Gemini CLI | `~/.gemini/settings.json` → `mcpServers`; `httpUrl` for Streamable HTTP | address of the local service | writes `{httpUrl, headers}` | nothing | github.com/google-gemini/gemini-cli docs/tools/mcp-server.md | search only (docs page quoted by search) |
| Cursor | `~/.cursor/mcp.json` → `mcpServers`; `url` for HTTP | address of the local service | writes `{url, headers}` | nothing | cursor.com/docs (mcp) | search only |
| Kimi Code CLI | `~/.kimi-code/mcp.json` (`KIMI_CODE_HOME`); found by that folder only (the older `kimi-cli` also installs a `kimi` command) → `mcpServers`; `url` (HTTP default) | address of the local service | writes `{url, headers}` | nothing | kimi.com/code/docs/en/kimi-code-cli/customization/mcp | search only (one docs page) |
| Kimi chat (kimi.com) | no custom MCP found in the chat app | — | shows «Пока не подключается.» | — | same search; no documentation of custom connectors | search only: nothing found |
| GigaChat (chat) | no way to add your own MCP server in the chat; MCP only in GigaChain code (developer agents) | — | shows «Пока не подключается.» | — | developers.sber.ru/help/gigachat-api/model-context-protocol | search only |
| Алиса AI | plugins are MCP servers, but placement goes through a moderated application form (beta); the agent «Действуй!» takes an MCP address, reachable from Yandex's cloud | address + OAuth (part 3), then the form | shows «needs a public address» | part 3 | alice.yandex.ru/support/ru/assistant/chat/plugins | search only |
| OpenCode | `opencode.json` → `mcp` | command (already supported) | as now | nothing | existing installer | existing installer, tested in CI |

In a20 the Claude app keeps an existing plugin or connects by `claude_desktop_config.json`. VS Code is
added: `code --add-mcp '{"name":"amemo","type":"http",…}'` writes the user's `mcp.json`, without the command `code` the
person opens a `vscode:mcp/install?…` link (code.visualstudio.com/docs/agent-customization/mcp-servers; docs read).
For Claude Code and Codex inside WSL, **Connect** runs the program’s own `mcp add` in the distribution.
If that fails, the person can copy the command into the distribution’s terminal (spec, part 1).

Programs that are not found on the machine are listed folded. Programs without MCP are listed as unavailable,
with the reason. No closed or undocumented endpoints are used.

## Thin plugin (item 3)

What moves out of the plugin into the MCP server:

- skills → served by the server through the MCP Skills extension (`io.modelcontextprotocol/skills`: `skill://NAME/SKILL.md`
  resources, `skills/list`, `skills/get`). Claude Code loads them from v2.1.331. They are off by default for Team
  and Enterprise sign-ins until the organisation turns them on (`disableDirectMcpSkills`); on Pro, Max and Ultra they
  are on. The server instructions still describe the search → timeline → get flow, so tools work without skills.
- commands → MCP prompts (`/amemo:search`, … appear as `/plugin_amemo_amemo:search (MCP)` in Claude Code).
- hooks already call the `amemo_hook` tool: the logic lives in the service.

What cannot move: helper agents (`agents/*.md`) — MCP has no way to serve subagents; the hook wiring
(`hooks/hooks.json`) and the server address. These stay in the plugin and change rarely.

The plugin sends `X-Amemo-Plugin: <PLUGIN_API>`. The service remembers it per agent; the «Подключения» screen and
the hook tool say «update the plugin» when it is below `MIN_PLUGIN_API`. Old plugins send no header: they are
recognised by their files (version in `plugin.json`).

Not verified here: whether Cowork in the Claude app loads skills over MCP. The owner checks it on the real app.

## Marketplace (item 2)

- The marketplace entry points at the branch `plugin-stable`. Only the release job moves it, fast-forward only,
  before any release file is uploaded; a tag that does not descend from it stops the release. Every release is
  still an alpha, so the ref moves on every release tag for now. Branch protection (only Actions may push to
  `plugin-stable`) is a repository setting for the owner.

- `.claude-plugin/marketplace.json` at the repository root, plugin source `./plugins/amemo`.
- `plugins/amemo/` holds the thin plugin files, generated from `amemo.agents.cowork.plugin_files()`. The marketplace copy
  has no `version` field, so Claude Code tracks commits (documented behaviour); the ZIP keeps the amemo version.
- A test checks that `plugin/` equals the generated files, so the two never drift.
- Auto-update for third-party marketplaces is off by default and `marketplace.json` cannot turn it on; amemo writes
  `autoUpdate: true` in the user's `extraKnownMarketplaces` entry (documented, the first source Claude Code reads).

## Part 2: installers

- `codex`: `startup_timeout_sec = 60`; duplicate `[mcp_servers.amemo]` outside the block → error that shows both
  and suggests `--replace`; `--replace` removes the hand-written table (text span of that table only) and writes the block.
- `claude-desktop`: JSON `mcpServers.amemo = {command, args, env}`; paths: macOS `~/Library/Application Support/Claude`,
  Windows `%APPDATA%\Claude` or the existing `LocalCache\Roaming\Claude` copy of the Store package.
  Use `%LOCALAPPDATA%\Claude-Data\claude_pzs8sxrjxfjjc` instead when it contains the settings file or the previous
  folder has `.user-data-left.claude_pzs8sxrjxfjjc`. Disconnect also removes amemo’s own entries from older copies.
  Only the `rpm\*\*\manifest.json` with the highest `lastUpdated` can confirm the app connection without a call.
  A compatible plugin there also works in the Code tab. The separate `claude` command has its own list.
  Linux has no official app.
- `gemini`, `cursor`, `kimi`: JSON `mcpServers.amemo` with the local address.
- Every JSON or TOML write: backup next to the file, atomic write, parse again; on a parse error the backup comes
  back. Other content is kept byte for byte where the format allows (TOML: text block; JSON: re-dump with the
  original indent of 2 — same as today for Claude Code).

## Part 1: screen and API

- `amemo/agents/connections.py`: one row per program: `id, name, kind, installed, state, way, problems, conflict, paste, plugin_version,
  amemo_version, last_seen, action, problems[]`. States: `connected`, `not_connected`, `old_version`, `never_called`,
  `broken`, `not_installed`, `unavailable`.
- `amemo connect [--all | PROGRAM] [--check PROGRAM] [--dry-run] [--json]` and the same through HTTP:
  `GET /api/v1/connections`, `POST /api/v1/connections/connect {program | "all"}`, `POST /api/v1/connections/check
  {program}`, `POST /api/v1/connections/wizard`. Since a20 there is no `claude-app` row and no plugin ZIP on the screen
  (`amemo install cowork` stays), `GET` also gives families of places, a place in WSL is `claude-code@wsl:NAME`, and
  `POST /api/v1/connections/look {place}` looks into a distribution. Writes are person-only (`session.person_only`).
- Last call: the service keeps `agent, client, place → {time, plugin_api}` for `/mcp` requests in memory and in
  `STATE/connections-seen.json` (written at most once a minute per agent).
- «Проверить»: runs the program's own way: stdio command → `initialize`, `tools/call amemo_search`; address →
  the same over HTTP. Result in words: service not running, program not set up, old version, OK.
- Web: «Настройки → Подключения»: one «Подключить всё» button, rows with icon, name, state icon and phrase, way,
  versions, last call, one action. Both themes, phone width.

## Order

1. Spec and plan (this file). Draft PR.
2. Installers (part 2) with tests.
3. Thin plugin: server skills and prompts, plugin files, marketplace, archive test.
4. Connections core, last-seen, CLI, HTTP API, OpenAPI.
5. Web section, i18n, unit tests, screenshot spec.
6. README «Память агентов».

Tests run in GitHub Actions only.

## Wizard (owner's decision of 15 December, items 1–3)

- Opens by itself on first run and once after the update that brings it: `GET /connections` → `wizard_due`
  (`STATE/connections-wizard.json` holds the wizard version that was finished). Only for the person of the local
  app (`session.local`, `session.owner`, no team role). Later it opens from «Подключения».
- Steps, each one sentence with «Принять» / «Пропустить» (Accept has the focus, nothing runs without a press):
  (a) connect the found programs — marks, one Accept runs `POST /connections/connect {"program": "all"}`;
  (b) cloud access — only when `GET /cloud-access` is not 404 (capability check, feat/cloud-access branch):
  `off` → Accept calls `POST /cloud-access/start`; `needs_sign_in` / `needs_approval` → one sentence and a button
  that opens `action_url`, then the state is polled; `on` → `connector_url` with a copy button; `error` with
  «no public address yet» → «not available yet», not a failure;
  (c) summary: what was connected, the one step left in another app, errors in words.
- Closing the wizard by any way marks it finished (`POST /connections/wizard` with the answers): a skipped step is
  not offered again by itself.
