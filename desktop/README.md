# amemo for Windows (Tauri 2)

The desktop app from the [installer spec](../docs/superpowers/specs/2026-11-10-amemo-desktop-installer-design.md):
one program that is the installer wizard, the amemo window and the tray icon.

- **First start — the wizard** (`web/src/setup`, built into `web/dist-setup`; Rust side — `src-tauri/src/setup.rs`):
  it downloads the runtime and the semantic search model of this version from the GitHub release (resumes a broken
  download, checks SHA-256), unpacks the runtime into `runtime\<version>` and runs `amemo setup --progress` from it —
  PostgreSQL in the chosen data folder, the base, semantic search, programs. A person decides four things: the
  language, the folders, the programs and the start with Windows. Scan recognition is turned on in Settings →
  Documents; the desktop icon is a tick of the NSIS installer. The wizard checks that PostgreSQL can open the data
  folder (8.3 short names for paths outside the ANSI code page) and offers `C:\amemo-data` otherwise.
- **Restore from a backup** — a link in the step of the data folder: a folder with the auto backup →
  `src-tauri/src/backup.rs` finds its newest whole copy (Python is not here yet) → `amemo setup --restore FOLDER`
  (`amemo/cli/first_restore.py`) checks every byte and begins the crystal with it. A refusal comes back to that step, and
  the cluster and `amemo.toml` this run made go, so another data folder can be chosen. The app closed in the middle: the
  next start of the wizard finds nothing or a whole base.
- **Programs** (`src-tauri/src/programs.rs`): the wizard offers the programs of Settings → Apps found on this
  computer — Claude Code, Claude, Codex, VS Code, Cursor, OpenCode, Gemini CLI, Kimi Code — and Orca IDE, which has a
  step of its own. A program connected already, by an amemo entry in its settings or by an amemo plugin (one built
  before the thin plugin does not count), is shown as connected. `amemo setup --agents …` connects the ticked ones and
  leaves an entry the person wrote as it is; one that refuses does not stop the setup, the last screen names it.
- **Claude** uses its existing account plugin or gets a command in its current settings file. The wizard recognises
  the Store app’s move to `Claude-Data`. Only the newest `rpm` list confirms a plugin in the app and its Code tab. The
  standalone `claude` command has its own plugin list. `amemo install cowork` still builds the zip on request.
  Claude Code is connected directly. If it has an amemo plugin (from the account, `amemo@synced`, or from the
  marketplace), the app removes the direct install there, and puts it back when the plugin goes away — at start and
  hourly (`amemo install claude-code --unless-synced`). With only the app’s plugin and no `claude` command, this
  leaves the direct installation alone for editors. An amemo entry the person wrote there always stays.
- **Background** (`src-tauri/src/service.rs`): PostgreSQL (`amemo pg start`) and `amemo serve` run as child processes
  of the app; the window switches to the web UI of the service (`http://127.0.0.1:8767/ui/`) once `/health` answers.
  A service that exits by itself is restarted (more than three times in 10 minutes — an error on the start screen).
  Tray: `Open amemo`, `Pause` / `Resume` (stops and starts the service and PostgreSQL), `Quit` (also `Quit amemo` in
  the menu `…` of the window).
- Closing the window hides it — agents keep using amemo; before the wizard is finished, closing quits.
- `--background` — start without a window (autostart at Windows sign-in, enabled by the wizard; `HKCU\…\Run`, no
  administrator rights). `--quit` — stop the running app with its service and PostgreSQL and wait for it (the
  uninstaller does this first, `src-tauri/windows/hooks.nsh`).
- `bin\amemo.exe` (`launcher/`) — the permanent path to amemo for agents and the terminal: it runs amemo of the
  current runtime (`runtime\current`) with the same arguments, input, output and exit code.
- A second start (desktop or Start menu shortcut) only brings the window forward (single-instance plugin); window
  size and position are remembered.
- The NSIS installer installs for the current user into `%LOCALAPPDATA%\amemo` — no administrator rights, no UAC;
  WebView2 comes from the bootstrapper when Windows lacks it.
- **Updates** (`src-tauri/src/update.rs`, `upgrade.rs`): at start and every 6 hours the app reads
  `releases/download/updates/latest.json` (`latest-pre.json` for a pre-release app) and installs a newer version at
  once (NSIS passive, the app restarts with the same arguments). The new version then moves amemo to its runtime:
  `amemo backup create`, a copy of the cluster folder and `amemo.toml`, `amemo setup` with the new runtime
  (migrations), start; if the service does not come up, the copy is put back and the previous runtime runs. When the
  backup or the download fails, the previous runtime runs too and the app tries again at its next start. Settings
  name the reason in both cases. Tray: `Update automatically`.
- **Uninstall** stops the background, removes the connections of all programs, the runtime, logs and state; the data
  folder and `amemo.toml` stay.
- Commands of the app are allowed to its own pages only (`capabilities/main.json`, `build.rs`); the amemo web UI on
  `http://127.0.0.1:*` may use the commands of `capabilities/service.json`: those of the window — it draws the window
  buttons in its top bar (`web/src/app/shell/WindowControls.tsx`) — the zoom of the page, and a few of the app that
  check themselves who calls them (documents, folders, links, `update_now`, `quit_app`). They also want a word: the
  service writes it to `keys/desktop-word` in its state folder and gives it to its own page alone, because WebView2
  puts the bridge into every frame (a page with scripts of a record is one). Only `quit_app` wants none: a service
  that is silent could not give it. The app takes the file away before it starts a service or uses one that answers
  already; one that writes none there (0.1.0a19, or another state folder) is asked for none.

Releases (D8): a `v*` tag runs `release.yml`, whose `desktop` job calls `desktop.yml` with `release: true` — the
owner's signing key is required (the release refuses without it), and the release gets the installer with its `.sig`,
the runtime, the model and `.sha256` files; the updater manifests and the permanent `amemo-setup-windows-x64.exe`
link live in the release `updates`. The carousel animations ship as WebP (`tools/carousel.py`).
Until D8 a release has no runtime to download: CI serves the runtime of the branch from a local server
(`AMEMO_RELEASE_BASE`).

## Build

CI builds it on every change (`.github/workflows/desktop.yml`): icons from `web/public/favicon.svg`, the version
from `amemo/__init__.py` (`python tools/release.py semver`, Tauri needs semver), `tauri build` (its
`beforeBuildCommand` builds the wizard pages and the launcher). Then, with the runtime and the model built by
`runtime.yml` for the same branch: a silent install, the wizard install without a window
(`amemo.exe --setup-unattended choices.json`, a data folder with Cyrillic letters), a background start until
`/health` answers, the launcher, a second start, `--quit` and a silent uninstall. Locally, with Rust and Node on
Windows:

```powershell
cd ..\web; npm ci; cd ..\desktop
npm ci
npx tauri icon ../web/public/favicon.svg -o src-tauri/icons
npx tauri build
```

How WebView2 itself behaves is asked by hand, never as a check: `gh workflow run desktop.yml --ref <branch> -f
probe=true` builds the program with its probe helper (cargo feature `probe`, `src-tauri/src/probe.rs`, in no shipped
build), installs it and writes one table into the summary of the job `probe`: which keys and mouse buttons reach the
page, what a second transparent window does, which global shortcuts are free (`web/tools/webview-probe.mjs`).

A page with scripts of a record must not leave its frame, and only the real app can prove it: in every check a
“thief” (`web/tools/webview-thief.mjs`) puts such pages into a record, presses them and tries every way out — the
commands of the app, the service, a foreign site, a window, the keys, the clipboard, the history, a loop without end.
The table is in the summary of the job `check`; one open way, or a WebView2 older than Chromium 152, is red. By
itself: `gh workflow run desktop.yml --ref <branch> -f thief=true`.

`src-tauri/Cargo.lock` holds the packages every build is made of; `advisories.yml` looks them through. After a change of
`Cargo.toml` commit the new one: it is the artifact `desktop-cargo-lock` of the job `build`. To take newer packages,
run `cargo update` there.

The wizard pages alone run in a browser with a mock of the app (`cd web; npm run dev:setup`, parameters in
`web/src/setup/mock.ts`).

## Update signing key (repository owner, once)

Updates must be signed with a Tauri key pair. The public key of the pair is in `plugins.updater.pubkey` of
`src-tauri/tauri.conf.json`. The private key and its password belong in the repository secrets
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; until they are set, CI signs with a throwaway
key per run, which checks the signing step but is useless for releases.

Keep the private key outside the repository: losing it means installed apps can no longer be updated. A new pair
(`npx tauri signer generate -w amemo-updater.key`) replaces both the secrets and the public key, and apps installed
with the old public key will not accept updates signed with the new one.

If **Orca IDE** is selected, the wizard offers the separate amemo plugin after
the base is set up. Open Orca, check the permission it returns, and approve
installation. The plugin is also distributed as `amemo-orca-plugin.zip`.
Extract it and run `orca plugin install <path-to-amemo-orca>` to install it
without the wizard. Orca manages the installed copy and its removal.
