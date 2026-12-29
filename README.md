<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/banner-dark.svg">
    <img alt="amemo — another memory" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/banner-light.svg" width="100%">
  </picture>
</p>

<h3 align="center">Shared memory for people and agents.</h3>

<p align="center">
  Write a thought down while you remember it. It stays next to what your agents have observed.
  When a claim comes from a document, its link takes you back to the exact passage.
</p>

<p align="center">
  <a href="https://github.com/empty-complete/amemo/actions/workflows/ci.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/empty-complete/amemo/ci.yml?branch=main&label=tests&style=flat-square"></a>
  <a href="https://github.com/empty-complete/amemo/actions/workflows/web.yml"><img alt="Web UI" src="https://img.shields.io/github/actions/workflow/status/empty-complete/amemo/web.yml?branch=main&label=web%20ui&style=flat-square"></a>
  <a href="https://github.com/empty-complete/amemo/blob/v0.1.0a20/LICENSE.txt"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-2a78d6?style=flat-square"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776ab?style=flat-square&logo=python&logoColor=white">
  <img alt="PostgreSQL 18 with pgvector" src="https://img.shields.io/badge/PostgreSQL-18%20%C2%B7%20pgvector-4169e1?style=flat-square&logo=postgresql&logoColor=white">
  <img alt="Status: alpha" src="https://img.shields.io/badge/status-alpha-eb6834?style=flat-square">
</p>

<p align="center">
  <a href="#download-and-install"><b>Download</b></a> ·
  <a href="#features"><b>Features</b></a> ·
  <a href="#see-it-in-action"><b>Demo</b></a> ·
  <a href="#agents"><b>Agents</b></a> ·
  <a href="#catalyst"><b>Catalyst</b></a> ·
  <a href="#cloud-crystals-and-working-as-a-team"><b>Team</b></a> ·
  <a href="#documentation"><b>Documentation</b></a> ·
  <a href="#roadmap"><b>Roadmap</b></a> ·
  <a href="https://github.com/empty-complete/amemo/blob/v0.1.0a20/README.ru.md"><b>Русский</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/map-dark.png">
    <img alt="The Memory Map: the records of the sample crystal and the links between them" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/map-light.png" width="100%">
  </picture>
</p>

> [!IMPORTANT]
> **amemo is alpha software.** The Windows app, the web UI, the CLI, the MCP server and agent memory work and are
> tested in CI on PostgreSQL 18. The database layout and the HTTP contract may still change.
> Your records are in PostgreSQL on your computer. A connected agent sees what it reads from amemo.
> When amemo updates itself, it makes a backup before it changes the database. If you update by hand, make a backup
> first: `amemo backup create`.

**New in 0.1.0a20:** [a search window, tabs, editing by voice and auto backup](#features), [requests in notes, files in a
question and a model of your own](#catalyst), [what each app may do](#agents).

## Download and install

**Windows 10 and 11.** [amemo-setup-windows-x64.exe](https://github.com/empty-complete/amemo/releases/download/updates/amemo-setup-windows-x64.exe) —
an installer for the current user, with no administrator rights and no terminal. The wizard downloads PostgreSQL,
Python and the semantic search model (about 450 MB) and creates a crystal in the folder you choose. Then it connects
the programs you tick among those it finds: Claude Code, the Claude app, Codex, VS Code, Cursor, OpenCode, Gemini CLI,
Kimi Code, Orca IDE. On a new computer **Restore from a backup** brings the crystals back from the
folder of the auto backup. The app updates itself; you can turn this off in its tray menu.

The installer is not code-signed yet. If SmartScreen says "Windows protected your PC", choose **More info → Run
anyway**. Every version is on the [releases page](https://github.com/empty-complete/amemo/releases).

**With your agent.** Paste this into Claude Code, Codex or another coding agent:

```text
Install amemo on this computer following https://raw.githubusercontent.com/empty-complete/amemo/main/docs/install-agent.md
```

The agent looks at what is already installed, sets up PostgreSQL with pgvector, amemo itself, and connects it to your
agents. It asks before `sudo`, a reboot or a large download. The steps are in
[`docs/install-agent.md`](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/install-agent.md). On Windows the installer is easier: the agent path without Docker
downloads another 2–3 GB of build tools.

**Linux, macOS and servers.** You need Python 3.11+ and Docker for PostgreSQL 18 with pgvector:

```bash
git clone https://github.com/empty-complete/amemo.git && cd amemo
docker compose up -d --wait db                     # PostgreSQL 18 + pgvector on 127.0.0.1:5435
pipx install 'amemo[web,embed]'                    # or uv tool install; without embed, no semantic search
amemo init --dsn postgresql://amemo:amemo@127.0.0.1:5435/amemo   # the database; the address goes to amemo.toml
amemo embed enable                                 # optional: semantic search, a ~250 MB model
amemo connect all                                  # connect Claude Code, Codex and other programs
amemo serve                                        # open http://127.0.0.1:8767/ui/
```

Your own PostgreSQL without Docker, the documents folder, Docker compose and updates are in [docs/service.md](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/service.md).

## Why amemo

A thought can outlive the session where you wrote it down. In amemo it gets its own address. At that address lives a
**record**: a thought, a question or a fact from a document. You can go back to an earlier version and follow links to
other records.

<table>
  <tr>
    <td width="50%" valign="top">
      <b>A claim from a document has its quote</b><br>The quote is checked against the real text of the file: a PDF page, a Markdown section, a range of spreadsheet cells.
    </td>
    <td width="50%" valign="top">
      <b>Nothing is overwritten</b><br>Every edit is a new version with a reason, an author and a content hash. A mistake is not erased but replaced.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>Checked on every write</b><br>Schema, units, the quote, common sense and duplicates are checked before a record enters the crystal. A rejected batch writes nothing.
    </td>
    <td width="50%" valign="top">
      <b>The human has the last word</b><br>Catalyst compares records written by agents with their sources. Contradictions and edits of your records wait for your decision. You can write a thought of your own at once: no queue, no folder and no source needed.
    </td>
  </tr>
</table>

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/record-dark.png"><img alt="The record TH-20 humidity accuracy: its value, its text and the quote highlighted on the PDF page" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/record-light.png"></picture>
      <h3>A claim next to its source</h3> A record reads like a note: properties, a Markdown body and the quote highlighted on the real page of the file. Files stay in their folder: amemo remembers their place and fingerprint and does not copy them.
    </td>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/review-dark.png"><img alt="The New page: three questions, each with its answers" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/review-light.png"></picture>
      <h3>New: only what needs you</h3> Let a person in, choose between two values, accept an edit to your text. Agents check each other and do not ask you to confirm their records. What Catalyst did is listed below the questions: <b>Undo</b> takes a merge back, <b>Remove</b> takes a link away.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/card-dark.png"><img alt="The WS-100 automatic weather station record, with each value linked to the record it came from" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/card-light.png"></picture>
      <h3>Properties of a record</h3> The kind’s profile lists the parameters a record needs. Each value on the record’s page leads to the record it came from. If records disagree, both values appear. An agent sees what is missing (<code>amemo_card</code>). The list is built from the records on the fly, so it does not go stale.
    </td>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/agent-dark.png"><img alt="An agent session over MCP: amemo_search, amemo_get with the source quote, amemo_helpful" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/agent-light.png"></picture>
      <h3>Memory for agents</h3> Claude Code, Codex, OpenCode and other agents ask amemo first. They read short cards, fetch only the records they need and mark what helped. This costs fewer tokens than reading whole files.
    </td>
  </tr>
</table>

**What else is in the app**

- **Capture.** Type or dictate a thought. Press <kbd>Enter</kbd> to send and <kbd>Shift</kbd>+<kbd>Enter</kbd>
  for a new line. On a phone, use the arrow to send. **+** adds files. A PDF or another document becomes a source
  without being copied. Other files are attached. Sent thoughts wait for the connection to return. If the service
  rejects one, open Library → **Drafts** to edit it.
- **Several crystals.** You can keep a separate crystal for a topic, a project or notes moved from another app.
  Create, rename or merge them in Settings → Crystals. In the record list and in search, choose **Filters → Crystal**.
  On the Capture screen and on the map, use the switcher to see one crystal or **All crystals**. New records go to
  **Inbox** or to the crystal chosen at the capture field or in Settings → Crystals. A record begun on another record's
  page goes to the same crystal. The default for agents is **From agents**.
- **Editing by voice.** On a record press <kbd>Ctrl</kbd>+<kbd>R</kbd>, say what to change and press <kbd>Enter</kbd>. The
  changes are marked in the text, and nothing is saved until you press **Accept**.
- **Kinds of records.** A kind is a Markdown text and the properties a new record begins with. Change one or make your
  own in Settings → Atoms → **Record kinds**.
- **Moving from Obsidian, Notion and Evernote.** Settings → Crystals → Add → **Move notes**: amemo shows what it
  will move and what it cannot, then moves notes, folders, tags, links and attachments into a new crystal. The PDFs
  of an Obsidian folder stay where they lie.
- **Tags and links in the text.** Type `#tag` right in the text; tags filter the record list and the map, and Settings
  → Atoms → Tags renames and merges them. `[[Title]]` links the thought to another record, `@Name` marks a person.
- **Duplicates.** Choose **More → Merge with a record** on a record page. A merge can be undone.
- **Search.** Settings → General: search by meaning; Settings → Documents: scans. <kbd>Ctrl</kbd>+<kbd>K</kbd>
  opens the search window: records, documents, people, pages and actions in one list; <kbd>/</kbd> there opens
  the filters.
- **History.** **New → Changes** shows what people and agents wrote. For a group of edits by an agent,
  choose **Undo all**. For a group of new records, choose **Remove all**.
- **Backups and files.** Settings → General → **Auto backup** copies the database and the files amemo keeps to a folder
  of yours every day, week or month. Records go to a file and come from one in Settings → Crystals → **Export to file**
  and **Import from file**.
- **Tabs.** In the app, <kbd>Ctrl</kbd> and a click open a record, a folder or a section in a new tab. The tabs come
  back after a restart. In a browser its own tabs do this.

## Documents and sources

Open **Documents** in the left column and choose **Add** → **Files…** or **Folder…**. In a browser, choose files
in the system dialog or enter a path for a folder. The file stays in place. amemo keeps its card, location,
fingerprint and quotes. **Keep copy** saves a copy. **Auto backup** and `amemo backup create --snapshot` carry it, a
plain `amemo backup create` holds the database only. When a copy is not needed any more, the page says how much space
it takes and offers to remove it.

- **A card for any document:** an article, a book, a standard, a report, a letter, a drawing. It is there even when
  only the file name is known. For a card without a file, choose **Add** → **By link or DOI…**, enter the link,
  DOI or ISBN, press **Find**, then **Add**. To fill in selected cards, use **More** → **Fill in cards…**.
- **Quotes.** The text of the pages stays on this computer and shows a quote without the file. **Forget text** erases
  it; the quotes stay. amemo knows a moved file by its fingerprint and says **Not found** when it cannot find it.
- **Reference list.** Choose documents, open **More** → **Reference list…**, choose the style and press **Copy**.
  To add a CSL file, open Settings → Documents → Bibliography → Reference style and press **Choose**.
- **Reference files.** **More** → **Export…** saves the chosen cards as BibTeX, RIS or CSL-JSON for LaTeX,
  EndNote and Zotero. Without a selection it exports every card.
- **Zotero.** Choose Zotero in Settings → Documents → Bibliography. Choose collections or **Whole library**
  and press **Read**. amemo reads cards and attachments locally. To send selected cards, use
  **More** → **Send to Zotero…**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/documents-dark.png">
  <img alt="Documents with file status and a selection. Reference list and Export are under More" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/documents-light.png" width="100%">
</picture>

## People and the private key

- **Your Pass Card.** The first launch asks for your name, and **Done** makes the number and the key on this computer,
  without signing up, and signs the card. Its portrait is drawn from the number. Add or change what you do, a site and a
  link any time: Settings → Profile → **Edit**.
- **Private key.** Save it to a password-protected file and write down the 12 words: Settings → Profile → **Private
  key**. It never goes to a server. On a second computer press **I have one** at the first launch and choose the key
  file or type the 12 words. Or press **Add computer** on the first one, copy the link and paste it there: it joins all
  cloud crystals and works for 24 hours. The second computer must not be connected to a crystal under its own number
  yet. On the first computer, look for **Let in Laptop?** in **New** or **Let in Laptop with the code …?** in
  **Computers**. Compare the codes on both computers and press **Let in** only if they match.
- **A lost key.** Only you have your private key. **New key** gives a new number to new records. Old ones do not change.
  **Revoke** under **Computers** closes a computer that is not yours any more.
- **Directory of people.** Settings → Profile → **People**: who wrote in the cloud crystals of this computer. **My name
  for them**, **Remove** and **Same person as…** stay with you. Others see your Pass Card only after **Show**. Pass
  Cards of others travel between crystals only after **Turn on**.

## See it in action

The recordings below show the real service on a sample crystal: weather stations with sensors, PDF manuals, notes.

**Start with one thought.** The field is on the first screen. Type a thought and press <kbd>Enter</kbd>.

<img alt="Capture: a thought is typed on the Capture screen, Enter saves it, and a link to the note appears under the field" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/demo-write.gif" width="100%">

**From a question to the source.** Search, open a record, and the quote is highlighted on the real PDF page, in the dark theme too.

<img alt="A search for humidity accuracy, the record about the TH-20 sensor, the quote highlighted on the PDF page, then the dark theme" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/demo-source.gif" width="100%">

**New from the keyboard.** Press <kbd>G</kbd>, <kbd>N</kbd>. Move through questions with
<kbd>J</kbd> and <kbd>K</kbd>. Press <kbd>1</kbd> or <kbd>2</kbd> to choose the left or right answer.

<img alt="The New page: J moves to the next question, 2 gives the right answer, and Undo takes its place" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/demo-review.gif" width="100%">

**Values.** Everything known about the station is on its page. Press a value to open the record it came from.

<img alt="The WS-100 automatic weather station: its values, a press on one opens the record it came from" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/demo-card.gif" width="100%">

**The Memory Map.** Arrow keys follow the links, <kbd>Enter</kbd> opens the record, <kbd>Esc</kbd> clears the selection.

<img alt="The Memory Map lays itself out, arrow keys follow the links, Enter opens a record" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/demo-map.gif" width="100%">

## Agents

Settings → Apps shows who may open your records: the programs on this computer and inside WSL, the sites, and the apps
with a key. Each row says whether it is connected and when it last called amemo. **Connect** in a row connects one;
**Connect all** at the head of Claude or ChatGPT connects the rest of that family and opens the window of its site last.
If something is in the way, the row says so, and the mark beside it says why. The first launch shows the same list.
From a terminal: `amemo connect`, `amemo connect all`.

| Program | How amemo connects it |
|---|---|
| Claude Code | the `amemo@amemo` plugin with auto-update |
| Claude on the computer (Claude Desktop) | an existing account plugin or a command in `claude_desktop_config.json` |
| ChatGPT and Codex, OpenCode | a command in their settings, and the skills |
| Gemini CLI, Cursor, Kimi Code, VS Code | the address of the amemo service on this computer |
| Claude Code, Codex inside WSL | the program’s own `mcp add` command, run in the distribution |
| Orca IDE | its own plugin from the releases page |
| Claude Cloud, ChatGPT Cloud: the site and the phone | an address on the internet |
| Any other app that takes an MCP address and a key | an access key: Settings → Apps → Another app |

An agent writes under its own name. Catalyst compares its records with their sources. By default it writes in your own
crystals and only reads cloud ones; a project folder that you trusted with a cloud crystal opens it for writing.
Hooks remind the agent to search amemo first and to record its findings at the end.

**VS Code.** After **Connect**, VS Code asks you itself: press **Install**, then **Trust**.

**WSL.** **Connect** starts the distribution and sets the program up there. If that did not work, the row says **One
step left**: press **Show**, copy the command and paste it into the terminal of the distribution. The place is connected
after the program’s first call.

**Claude Cloud and ChatGPT Cloud.** The sites and the phones cannot see programs on your computer; they need an address
on the internet. It is closed until you ask for it. **Connect** in the row of the site opens a window with the steps,
one button each:

1. **Sign in** to [Tailscale](https://tailscale.com/), then **Allow** the public address there. If you have an HTTPS
   address of your own, press **Own address** in the same step instead.
2. **Add to Claude** opens Claude with the name and the address filled in: press **Add**, then **Connect**. **Open
   ChatGPT** copies the address and opens the plugins page: paste it there, the sign-in is OAuth. A personal ChatGPT
   account may not have this page.
3. The site asks for access, and the window shows what it will read and where it will write. Press **Allow** and type
   the code from amemo on the page of the site.

For another site press the copy sign in the row **MCP address**, which stands there while the address is open, and paste
the address on that site. amemo waits for its sign-in for ten minutes, the row says until when, and the request appears
at the top of the same page. A site works while the computer is on and amemo is running. When you disconnect the last
one, the address closes too. ChatGPT has not been tried on a real account yet.

**Access key.** An app that cannot sign in uses a key. Press **Add** in the row **Another app**, give the app a name,
say whether it is on this computer or on the internet, and what it may do. **Create key** shows the address, the key and
the text for the app’s settings, each with its own copy sign. amemo shows the key once and keeps only its hash;
**Disconnect** deletes it. After you restore a backup, every key and every sign-in stops working: **Create again** in
the row of a key makes a new one, a site is connected anew.

**What an app may do.** **Crystals** in the «…» menu of an app sets **Read and write**, **Read** or **No access** for
all your own crystals, for all cloud ones, and for any crystal apart. By default every app reads and writes your own
crystals and only reads cloud ones. **Agents** on the page of a crystal shows the same from the other side. A change
works at once, without a new sign-in. A site or a key does not see a crystal you make later until you open it there.

MCP tools, manual settings, the plugin and the hooks are in [docs/agents.md](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/agents.md).

## Catalyst

Catalyst is the assistant inside amemo. Select **Catalyst** in the left column and ask: it answers from your records,
and the linked words of an answer open them. A question can be about the record that is open beside it, or name records:
`[[` by the title, `@` a person. On the map select nodes and choose **Ask Catalyst**. Catalyst works through your Claude
Code, Codex, OpenCode or an API key. In Settings → Catalyst the last entry of **Answered by**, **Own model…**, lets a
model of your own answer in the panel and edit by voice: Ollama, LM Studio, OpenRouter or another address. That address
receives your question with the records it is about and matching records or, for a voice edit, your transcribed request
and full draft; with a model on this computer they stay on it. The rest is asked for in words too:

| Say | What happens |
|---|---|
| “Write down: …” | your words become a record at once; **Undo** on its card takes the record away |
| “Write that down” | a thought of the talk on a card; it becomes a record when you press **Write it down** |
| “Check my records” or “Check the crystal ‘Garden’” | looks for contradictions and gaps and builds a report |
| “Search the internet for …” | finds sources online and proposes new records |
| “Review the articles on …” | reviews the literature on a topic, with sources |
| “Which kinds of records do I need for …?” | chooses kinds and links for one crystal |

A check, a search and a choice of kinds show a card first: nothing starts before you press. Any answer becomes a
record by **Write it down** beside Catalyst or in the menu of its message. The length and the language of the answers
are in Settings → Catalyst → **Answers**. **Helpers** there shows who it gives work to, each with a task. One
that works on request can have a model of its own.

- **Files in a question.** Choose **+**, drop files on the panel or paste a picture: up to five files of 20 MB, a picture
  of 5 MB. Catalyst reads text, PDF text, DOCX, XLSX and PPTX on this computer and gives the agent whole pages, up to
  40,000 characters, only with the question and without `<private>…</private>`. Files stay on this computer until you
  delete the conversation. A picture goes to the model whole and is not kept after a reload of the page.
- **Connections and spending.** Settings → Catalyst → **Usage** → **Connections and spending** sets the order of the
  connections. Jobs spend no money by an API key until you choose a sum in **Jobs by key per day**; answers and
  background work by a key are paid apart from it. At a subscription limit a job waits, or you let it go on for money.
  Before a check of a crystal or a search on the web starts, you see the limit and the words that will leave.
- **What it may do.** Settings → Catalyst → **Crystals** gives every crystal **Read and write**, **Read** or **No
  access**. By default Catalyst writes in your own crystals and only reads cloud ones. Only you can delete or
  publish. It remembers conclusions about you only if you turned on **Remember me** in **Memory**. By default what you
  wrote changes only after your decision or at a request in the record itself.
- **Requests in notes.** Write it right in a note: “Link it to the cable car, tag load”. Catalyst does it and takes
  these words out. It adds the people a note is about without a request, and asks under the title when it is not sure.
  What it did stands there too: **Undo** takes all of it back. It obeys only what you typed yourself in a crystal where
  it may write: pasted text, documents and records of programs command nothing.
- **Background work** starts when you connect the first agent for background tasks and runs once a day. Choosing **Own
  model** in the panel leaves it unchanged. Settings → Catalyst → **Background work** turns it off and sets when it
  runs: at once, once a day, once a week or by a button. Catalyst looks for links between new records and for
  duplicates. It checks every proposal in a separate run; to have another model check, turn on **Second model
  checks**. By default it also compares records written by programs with their sources and merges duplicates. You can
  undo a merge.

Larger jobs and background work run while the amemo app for Windows is open. On Linux and macOS larger jobs do not run
yet, and `amemo maintain now` starts a background pass.
The jobs of Catalyst's helpers have not been tried on real subscriptions and keys yet. More in
[docs/agents.md](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/agents.md#catalysts-background-work).

## Cloud crystals and working as a team

A cloud crystal lives on [your own server](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/team-server.md).
The server is installed from a ready Docker image. One person with several computers can use it, or a team.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/crystals-dark.png">
  <img alt="Settings → Crystals: the list of crystals with their records, Add, and the crystals for new records" src="https://raw.githubusercontent.com/empty-complete/amemo/v0.1.0a20/docs/assets/readme/en/crystals-light.png" width="100%">
</picture>

- **Invitation.** The server administrator issues an invitation. A member opens Settings → Crystals → Add → **Connect a
  cloud crystal** and pastes the invitation link.
- **Roles.** Reader, member, administrator. **Members** on the crystal’s page opens invitations, members, devices and the
  access log.
- **A copy on your computer.** amemo keeps a copy of the cloud crystal. Without a network you can read it and add to
  it, and new records go when the connection is back.
- **Your own records on the server.** Export records as a bundle, and the administrator imports it into the cloud
  crystal. When you connect, amemo recognises your records and shows each one once, without duplicates. An exchange
  never changes your text.
- **Versions of one record.** If a record was changed in the cloud, its page says **There is another text**. Press it:
  its **History** opens beside, and the differences are marked right in the text. You decide: **Use this text**,
  **Merge with mine…**, **Keep mine** or **More → Send a copy to**. Members accept a version that was sent, merge it
  or do not accept it. The previous text stays in the versions, and an action can be undone. A reader compares and
  merges at home; a member can send a version.
- **Who edits.** When a member presses the pencil in a record of a cloud crystal, the others see **Anna is
  editing**; reading is told to nobody. **Write together** opens one text with everyone's cursors; **Copy to “Main”**
  under **⋯** makes your own record.
- **Network of crystals.** Crystals live on several servers; a record two servers hold is one row while the texts are
  equal. The icon at the crystal switcher opens **About**: topics and neighbours. An administrator can make a link to
  the crystal: with it a person from outside presses **Ask for access**, and the request waits for an administrator.
- **In brief.** Turning off **Copy on this computer** keeps the connection without a copy here: a topic, a record and
  **Search other people's crystals** ask the server only when pressed. When the server moves, the owner signs a
  **New address**, and amemo finds it.
- **Project folders.** Open a crystal in Settings → Crystals, then choose Folders → **Add folder**,
  or `amemo project bind CRYSTAL_ID`. Commit the `.amemo.toml` that appears. Each member presses **Allow** for this
  project once in their own amemo. After that, agents in the folder write the project's decisions, deviations and
  notes to this crystal, and facts about a person to the personal one.
- **New.** The count in the sidebar tells you how many questions need an answer. Team events remain available
  through `amemo news`. An agent in a bound project gets a short summary at the start of a session.

A cloud crystal was tried on a real server on the internet, but not yet between computers in two different networks.

**What leaves the computer, and when.**

- A cloud crystal gets the record, its card and quotes. The publish window lists the records and files that will
  leave. Where the server allows a choice, **Send** starts checked for pictures. A document file goes only if you
  tick **Send**. Records written directly in the cloud crystal go with the next exchange. Attached pictures go
  without a separate tick in that exchange and when you use **Send version**. Page text and file locations never leave.
- To the members: the id of a record after the pencil; your draft after **Write together**; your Pass Card after
  **Show**.
- To the model you chose for Catalyst: your question and the chat, the files and pictures you attach, the record open
  beside the talk, the records and files it reads for an answer, a larger job or background work; for a voice edit your
  words and the text; with a note where it looks for requests, the names of similar records, people, folders and tags;
  after **Fill in cards…** → **Fill in** on chosen documents or **Fill with Catalyst** → **Fill in** on one, the first
  two pages and the last page of the file. A connected agent gives its model what it reads from amemo, and the records
  that match your prompt.
- To the internet: a DOI, arXiv number, ISBN or title after **Look up online** or **Fill in cards…** → **Fill in**; a
  **Search other people's crystals** query to the crystals you keep in brief; the words on the card of a search to
  Europe PMC after **Search**, and a request for the page whose address you give there; the address of a picture in a
  text to its site, once: at once if you typed it, after **Show** if it came with a pasted text or an agent or another
  person wrote it. By itself amemo asks GitHub and PyPI for a new version; nothing of yours goes with it.
- To Zotero on this computer: cards and files after **Send to Zotero**; Zotero may upload the files to its server.
- Your private key: only as a file or the words.

## How it works

```mermaid
flowchart LR
  people["People<br/>app · web UI · CLI"] -- write --> check
  agents["Agents<br/>MCP · CLI · hooks"] -- propose --> check
  catalyst["Catalyst"] -- proposes --> check
  check["check<br/>1 schema and templates<br/>2 quote found in the file<br/>3 common sense<br/>4 duplicates"]
  check -- one transaction --> base[("crystal<br/>PostgreSQL + pgvector")]
  check -. place and fingerprint .-> files[("your files<br/>stay in their folder")]
  base <-. synchronisation .-> cloud[("cloud crystal<br/>on a server")]
  base --> queue{{"questions for you"}}
  queue -- decide --> people
  base -- search --> agents
```

Record statuses, search recipes and the format of a record are in the [library reference](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/library.md).

## Documentation

| | |
|---|---|
| [Service](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/service.md) | Starting it, your own PostgreSQL, updates, Docker compose, OCR, semantic search, access and tokens |
| [Command line](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/cli.md) | All commands by group, exit codes, settings and environment |
| [Agents](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/agents.md) | MCP tools, manual settings, the plugin and hooks, the explorer in a chat, Catalyst's background work |
| [Library reference](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/library.md) | The Python library: data model, search, checks, bundles, backups |
| [Cloud crystal server](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/team-server.md) | Setting up a server, invitations, roles, backups |
| [Install with your agent](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/install-agent.md) | Steps for Claude Code or Codex |
| [HTTP API v1](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/api/) | The OpenAPI contract between the service and the web UI (notes in Russian) |
| [Web UI](https://github.com/empty-complete/amemo/blob/v0.1.0a20/web/README.md) | How to run and check it during development |
| [Manifesto](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/MANIFESTO.md) | Why amemo exists |
| [Specs and plans](https://github.com/empty-complete/amemo/blob/v0.1.0a20/docs/superpowers/) | How decisions were made (mostly in Russian) |

## Roadmap

- [x] A Windows app, a web UI, a CLI, an HTTP service and an MCP server.
- [x] Several crystals on one computer; cloud crystals on your own server and team work.
- [x] Versions of one record in your own and a cloud crystal: a list of versions, comparing, merging.
- [x] Moving notes from Obsidian, Notion and Evernote.
- [x] Connecting Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor, Kimi Code, OpenCode, Claude Cloud and ChatGPT
  Cloud.
- [x] Catalyst: answers from your records, comparing them with their sources, duplicates, a check of a whole crystal,
  research, requests in notes, your own helpers, a model of your own.
- [x] Documents without copies, cards, reference lists, BibTeX, RIS, CSL-JSON, Zotero; own id, people, writing together.
- [ ] Testing on real data: a cloud crystal on a server on the internet and two computers, the sites through
  Tailscale, moving from Notion and Evernote, Catalyst's jobs on real subscriptions and keys.
- [ ] A new look of the app: one frame that the panels come out of.

## Development

```bash
python3 -m venv .venv && .venv/bin/pip install -e ".[dev]"
docker compose --profile test up -d --wait db-test   # test database: PostgreSQL 18 on port 5433
.venv/bin/pytest -q && .venv/bin/ruff check amemo tests tools
```

The backup tests need the PostgreSQL 18 client; `AMEMO_TEST_DSNS` names other servers. A missing test database is a
failure, not a skip. If other tools set `PYTHONPATH` (ROS, for example), run `env -u PYTHONPATH .venv/bin/pytest -q`.
After editing `amemo/schema/amemo_v1.yaml` run `tools/gen_schema.py`. A change to a pack in `amemo/packs/` needs a new
`version` in its `pack.yaml` ([`amemo/packs/README.md`](https://github.com/empty-complete/amemo/blob/v0.1.0a20/amemo/packs/README.md)). The web UI is in
[`web/`](https://github.com/empty-complete/amemo/blob/v0.1.0a20/web/README.md): Node 24+, `npm ci`, `npm run dev:mock` (no service needed), the checks and a sample crystal on
the real service.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), in English, at most 100 characters.
`git config core.hooksPath tools/hooks` turns on the checks of messages and of private text (the patterns are in
`~/.config/amemo/private-patterns.txt`); `python3 tools/check_commits.py --revs origin/main..HEAD` checks by hand.

## Contributing

amemo is built in the open. Send questions, bugs and proposals to [issues](https://github.com/empty-complete/amemo/issues).
For a larger change, open an issue first so we can agree on the approach. Every pull request runs `ci` (tests on
PostgreSQL 18), `commits` (commit messages) and `ui-review` (screenshots). Changes to `web/`, `amemo/` and `docs/api/`
also run `web`.

## Built with

[PostgreSQL](https://www.postgresql.org/) · [pgvector](https://github.com/pgvector/pgvector) ·
[LinkML](https://linkml.io/) · [OCFL](https://ocfl.io/) · [PyMuPDF](https://pymupdf.readthedocs.io/) ·
[fastembed](https://github.com/qdrant/fastembed) · [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk) ·
[React](https://react.dev/) · [HeroUI](https://www.heroui.com/) · [force-graph](https://github.com/vasturiano/force-graph) ·
[PDF.js](https://mozilla.github.io/pdf.js/) · [Tauri](https://tauri.app/) (the Windows app) ·
[Tailscale tsnet](https://pkg.go.dev/tailscale.com/tsnet) (the address on the internet)

## License

GNU Affero General Public License v3.0 only (AGPL-3.0-only), see [LICENSE.txt](https://github.com/empty-complete/amemo/blob/v0.1.0a20/LICENSE.txt) and [NOTICE.txt](https://github.com/empty-complete/amemo/blob/v0.1.0a20/NOTICE.txt).


You may use, study, change and share amemo freely. If you distribute a modified version, or run one as a
service for other people over a network, you must offer its complete source code under the same license.

The domain packs in `amemo/packs` (vocabularies and templates) are data and stay under the MIT license, so they
can be reused anywhere.

A commercial license without the AGPL conditions (for example, for a closed hosted service) is available from
the author — open an issue on GitHub. Versions released before the change to AGPL remain available under MIT.

<p align="center"><sub>amemo is a tool for remembering well.</sub></p>
