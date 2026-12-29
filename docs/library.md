# amemo library reference

[Справочник на русском](library.ru.md) · [Back to README](../README.md)

This page documents the Python library: the data model,
search, automatic checks, the review queue, profiles and cards, bundles, folders and backups.
The HTTP service, CLI and MCP server build on these same functions (see the [roadmap](../README.md#roadmap)).

## Quick start

amemo needs Python 3.11+ and Docker (for PostgreSQL) on Linux, macOS or Windows. On Windows, run the commands in
PowerShell with Docker Desktop, and the venv's pip is `.venv\Scripts\pip`; without Docker,
[`install-agent.md`](install-agent.md) sets PostgreSQL up natively. WSL2 works too.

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
store = ObjectStore(Path("amemo-objects"), docs)   # earlier copies; files are read where they lie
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

Levels 1–4 passed; the file was marked by its digest and stays in `my-docs`. The atom stays a `draft` until the semantic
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

The sections below cover the rest.

## How it works

- **Records** — each record has one kind, such as a fact, decision, formula, project, document or person.
  In the code, and in parts of this page, a record is an *atom*.
  The kind supplies a template with properties and optional starting text for a new record. A change to the
  template leaves existing records as they are.
- **Files** — a source file stays where it lies. amemo keeps its digest and path. Copies made by earlier
  versions stay in the OCFL store. A source may also be a web page or a message.
- **Links** — typed relations between records, with end-pair rules, symmetry and retirement instead of deletion.
- **Revisions** — nothing is overwritten: every change is a new revision (a *version* on the screens) with
  a canonical body and a content hash (JSON Canonicalization Scheme, `sha256-c1:`).
- **Checks** — sources are resolved to file versions and digests, the quote
  matcher finds a quote in the actual file text, and every submitted record goes
  through the automatic check pipeline (see [Automatic checks](#automatic-checks)).
- **Domain packs** — vocabularies and templates are pluggable packages
  (`amemo/packs/core` is the kernel itself; more packs via the `AMEMO_PACKS`
  environment variable). Codes used by records are enforced by foreign keys.
  A pack may depend on others (`requires`: pack name → version range); packs load
  in dependency order, the core (version 2.2.3) first, cycles and unmet ranges are errors,
  and a concept's `broader` must lead to a code of the same scheme in a loaded pack. The `family` of a kind
  (`source`, `work` or `object`) sets its colour in the app. A kind without one counts as `work`.
- **Basis and confidence** — a record whose value does not come from a document carries a `basis`.
  The choices are `default` (the domain's rule, "on the safe side"), `assumed`
  (accepted to go on, needs confirmation) or `author` (the person's own word; only a
  `person:` agent may set it). `default` and `assumed` without `derived_from` get a warning.
  For kinds outside `source`, an external submission gets an informational message instead.
  A model's own estimate goes in `confidence` (0 to 1). A person's record has none.
- **Hub groundwork** — every database has a stable `base_id`; atoms imported
  from another crystal carry `provenance.origin_base`.

## Statuses and the atom format

When the checks reject nothing, each record gets a status:

| Status | Meaning |
|---|---|
| `draft` | Passed levels 1–4; waits for the comparison with its source (level 5) |
| `needs_review` | A person is asked about it, its document says otherwise, or it was imported and its source is not confirmed here |
| `auto_verified` | Passed all five levels with low risk |
| `verified` | Confirmed by a person against the source. A person's new record is verified at once. Changing a quoted source returns it to draft |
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

## Search

Five named recipes in `amemo.recipes`, each returning plain JSON-compatible data:

- `exact_fact(conn, query, agent=…)` — codes and marks (exact and prefix), Russian full text
  and vectors merged with RRF; an exact code always comes first, ambiguity returns all candidates;
- `similar(conn, query, agent=…)` — semantic neighbours of a text or of a record (`atm:` ref; `ent:` is the same address), with a text fallback;
- `what_changed(conn, ref=…, since=…, until=…)` — revisions, review decisions, statuses, folder moves and links over time;
- `around_entity(conn, ref, depth=1, rels=…, statuses=…)` — shortest paths over links and the
  `about` / `derived_from` fields; a path's confidence is its weakest scored link, and its
  `evidence_role` is the weakest source role; it stops at `limit` (300 by default), and `total` counts nodes without it;
- `overview(conn, limit=…, project=…)` — the whole crystal without a starting record (the map): hubs by `degree`,
  their neighbours and the edges between them.

Agents mark atoms that helped (`amemo.usefulness.mark_helpful`); marks decay over time and give
a small capped boost in ranking — they never change status or checks.

Vectors are local and optional: `pip install -e ".[embed]"` adds fastembed (a model is downloaded
only with explicit permission). `AMEMO_BACKEND=none` turns the semantic channel off — lexical search
keeps working and results say `semantic: unavailable`.

The semantic channel uses the one active model in `embedding_model`. From the shell a person turns it
on with `amemo embed enable` and checks it with `amemo embed status` (see the README). From Python
it is three steps in `amemo.embed`, which is what the command does:

```python
from amemo import embed

provider = embed.FastembedProvider(allow_download=True)   # the default multilingual model, 384 dims
model = embed.register_model(conn, provider)              # idempotent: name, version, backend, dims
embed.sync_embeddings(conn, model["id"], provider)        # current documents without a fresh vector
embed.activate_model(conn, model["id"])                   # refused until every current document has one
```

- `embedding_coverage(conn, model_id)` → `{total, covered, missing, complete}` over current documents;
  `embed_revision(conn, target, revision_id, model_id)` embeds one revision.
- Model files live in `embed.models_dir()`: `AMEMO_MODELS`, else `FASTEMBED_CACHE_PATH`, else
  `~/.local/share/amemo/models` (not fastembed's temporary folder, which a reboot may clear). Without
  `allow_download=True` the provider reads only those files and never goes to the network.
- A write does not embed its revision yet: `sync_embeddings` (or `amemo embed enable` again) catches
  up; `exact_fact(..., coverage=True)` counts how many documents are covered as `embedding_coverage`.

## Automatic checks

`amemo.check.submit(conn, store, docs, proposals, links, agent=…)` is the single entry point for
writing knowledge: it checks the whole batch, then writes it in one transaction.

1. schema and templates — fields, types, link rules, UCUM units;
2. binding to the source — the quote is found in the file, the page matches, numbers of the claim
   are present in the fragment; works for PDF, Markdown, xlsx and docx;
3. common sense — value ranges, units, contradictions with existing atoms;
4. duplicates — by text and by vector.

A batch a program sends through a tool, HTTP or the command line (`outside=True`) is also judged by how its records are
written (`amemo/check/writing.py`): a short label, one place for the text, short paragraphs and numbers
that stand in the quotes. An edit is judged only by what it changes; a person is never refused for this.

An error at level 1 or 2 rejects the whole batch with a report; nothing is written. Otherwise each
record gets a status: `draft`, `needs_review` or `auto_verified` (an edit of a verified record waits
for a human decision). The answer (`Submitted`) separates what is done from what is only queued:
`complete` is false when review items were created, `queued` lists them, and level 5 (semantic
review by another model or a human) is reported as `queued`. Numbers recomputed by an agent must carry
`role: "derived"` in the source. A person is asked only about a contradiction with another record, about a
`deviation` from a record a person wrote or confirmed, and about a kind whose own template says
`high_risk: [always]`; such a record is `needs_review`. Any other remark or risk leaves a draft that waits
for the comparison with its source.

The review queue lives in `amemo.review`. `lane(conn, item_id)` says whose an open item is: `person` (a question, or a
record a person put into the queue by hand), `catalyst` (Catalyst can compare the record with its source) or `quiet`
(there is nothing to compare yet, or the program put the item there itself: a copy of a cloud record nobody checked, a
record brought back that is no longer checked); it is computed, so an item moves by itself when its file comes.
`claim(conn, agent=…)` hands out the oldest items the agent may decide, with a lease (15 minutes by default) so that
parallel reviewers never take the same item; `release` gives an item back, `items` lists items for interfaces.
`resolve(conn, item_id, outcome, agent=…)` records a verdict and applies it, also without a prior claim. A model
(`model:…`) decides only `semantic` (Catalyst in its own pass takes the whole `catalyst` lane), never for its own
batch, and gives a `confidence`: `confirmed` at 0.8 or more makes an atom `auto_verified`, `refuted` at 0.8 or more
makes it `needs_review`, anything else is not decided and leaves a draft. A refuted text of a program stays as it is
and is marked: `refutations(conn, revisions)` gives the source and the words of the document, and `api.record` puts
them on that source as `refuted`. The mark goes with a new text, a confirmation or an undo. About a text or a status of
a person, and always on a team server, a human is asked with a `semantic_doubt` item. A status a person set stays, then
just the verdict is recorded. In a personal database the service, the MCP tools and the commands give a model nothing
to decide (`api.review_claim`, `api.review_resolve`): there Catalyst compares. On a team server a model gets no text
that another program of the same person wrote. A human (`person:…`) decides everything with `confirmed` or `refuted`:
the record becomes `verified` or `rejected` and its other open items (except `source_changed`) are closed; for `edit`
the edit is accepted or declined and the record stays `verified`. `enqueue` lets a human put a record into the queue by
hand (`calibration`, `audit`), `stats` reports queue sizes, decision times, rejected batches and audit results. When a
file gets a new version (`objects.ingest`), only quotations that can no longer be confirmed prompt a
`source_changed` question on current and pending revisions. A source without a quote prompts no question.
A quote of at least 15 characters on its checked page still counts even if the old text was forgotten.
Shorter quotes and page moves need both texts. When a move is clear, amemo updates the page automatically.
If the new text is incomplete, the question waits for the file to be read (`moved.arrived`). An answer from
Documents covers the file versions shown in the window. Later changes get a new question. This skips
rejected, deprecated and superseded records.

A new record written by a person (`person:…`) is `verified` at once. Levels 1 to 4 still run and their remarks
stay in the report. When a person changes a quoted source, the record returns to `draft` for another comparison.
An edit by a model of a person's record waits for a human decision. A low `confidence`
(below 0.8) means high risk when the template enables the `low_confidence` rule.

## Profiles and cards

An atom template may have a `parameters` section — the profile of a kind: which quantities (codes of the
`property` vocabulary) describe records of that kind. (An old pack's `target: entity` template is read as an atom template
extending the core abstract template `object`; its `entity_class` vocabulary is read as kinds of family `object`.)
A rule sets the quantity, `required` (a blocker if missing), `group`, `origin` (where the value
usually comes from, vocabulary `parameter_origin`), `default` (shown, but never counted as a
value), and `ask` / `hint` / `when` (whom to ask, where to look, when it applies). Profiles
inherit through `extends`: a descendant's rule replaces its ancestor's rule for the same quantity.

`group` is a code. To show groups in words, a pack may add an optional `parameter_group` vocabulary
(code, label); the core does not check it, and the web UI falls back to the code itself
(`operating_conditions` → “Operating conditions”). The sample pack `tools/sample-pack/meteo` shows all of it.

`amemo.profile.card(conn, ref, ancestors=True)` builds the properties of any record (format `amem.card/2`, the
record in `record`; `profile.as_card_v1` gives the deprecated `amem.card/1` shape)
from the live `parameter` atoms about it; nothing is stored. Each field in `fields` has a `state`:

- `known` — one value (or several equal ones); the field also tells the `status` of the atom,
  who wrote it (`by`), `basis`, `confidence`, `rank`, source role and `sources`; other values go to `candidates`;
- `conflict` — different values with no single `preferred`, or "not applicable" against a value;
- `na` — the document says the quantity does not apply;
- `asked` — there is no value, but a question atom about it is open;
- `missing` — nothing is known yet.

`extra` lists atoms about quantities outside the profile (a kind without a profile has only `extra`),
`summary` counts fields by state, open blockers (`blockers_open`) and fields with a basis, and
`ancestors` holds the properties of the records above along `part_of`. `amemo.profile.rules_for_kind(conn,
kind)` returns the rules a kind gets from its templates.

`amemo.records.rebuild_projections(conn)` rebuilds the projections of atoms from all revisions
(idempotent, revision bodies stay as they are): `atom_property` is erased and built again, while
`atom_about` and `atom_derived` are protected from deletion and only get missing rows.

## Bundles

A bundle (`amem.bundle/3`; import also reads `amem.bundle/2` and `amem.bundle/1`, whose `entities.jsonl` rows become atoms with the
same ids) is a selection of records carried from one database to another: a folder
or a zip with the same layout. `manifest.json` is written last and holds the sha256 of every part;
the parts are `atoms.jsonl`, `links.jsonl`, `sources.jsonl`, `objects.jsonl` and
`concepts.jsonl`, and optionally the files of the source documents (`objects/sha256/…`), the
revision history and copies of the packs.

```python
from amemo import bundle

bundle.export(conn, store=store, folder=Path("out/shared"), agent="person:anna",
              selection=bundle.Selection(tags=("shared",), kinds=("parameter",)),
              with_files=True, with_history=False, with_packs=False)
bundle.inspect(Path("out/shared"))        # integrity check, no database needed
bundle.import_(conn, store, Path("out/shared"), agent="person:boris", trust="keep", dry_run=True)
```

**Export.** `Selection` narrows by `crystals`, `tags` (any of them; `tags_mode="all"` — every one), `kinds` (the
deprecated `entity_classes` is merged into it), explicit `refs`, `projects` (any of them; `project` is the older field
for one), `authors` (the words and ids of the author filter; `owner` of `export` says whose records `mine` are),
`statuses` and `since`; a record must match every condition that is set. By default all statuses
except `rejected` are taken, and private records (`visibility: private`) stay out unless
`include_private=True`. A selection that matches nothing is refused with the code `bundle_empty`; `bundle.count(conn,
selection)` tells the numbers beforehand and writes no file: `records` taken, and `outdated` and `private` ones that
match but stay out. The selection is then closed over references: records the atoms are about,
editions of sources, links with both ends in the bundle, metadata for each source, and the
packs that own the codes used. A reference to a private, rejected or missing record would break at the
receiver, so such an export is refused with the code `bundle_blocked` and the records in `details`;
`leave_out=True` leaves those records at home instead and names them in `left` of the answer.
`with_files` adds the files from storage (the ones not found are counted in `missing_files`), `with_history`
all revisions instead of the current one, `with_packs` copies of the pack folders. The result is
built aside and appears under its name only whole.

**Inspect.** `bundle.inspect(path)` returns the manifest plus `ok`, `damaged` (parts that are
missing or whose sha256 differs) and `unexpected` (files outside the manifest). A zip is checked
before it is unpacked: names, symbolic links, total size, number of entries and compression ratio.

**Import.** `bundle.import_(conn, store, folder, agent=…, trust="keep" | "review", dry_run=…)` never
overwrites, and runs in one transaction:

- a record the database does not have is created with the same id; its `provenance` tells the
  origin crystal, the hash of the original revision and the original agent;
- a record the database has already seen (any local revision with the same body) is left alone,
  so importing the same bundle twice does nothing;
- a record that differs gets a new `pending` revision and a review item with reason `imported`;
  the current revision does not change;
- a record with another `key`, or a `key` taken by another record, is a collision: the import is
  refused before anything is written (`dry_run` lists collisions instead); deprecated and superseded
  local records are skipped with a warning.

The packs of the manifest must be loaded with the same name, version and digest; otherwise
`BundleError` with `code="bundle_pack_missing"` says what is required and what is present (and the
path to add to `AMEMO_PACKS` if the bundle carries the packs). Other errors have their codes too:
`bundle_key_collision` (also a link id taken by a link with another `rel` or other ends),
`bundle_object_conflict`, `bundle_damaged`, `bundle_level1` (with the `amem.check/1` report). A file already in both databases is matched by
digest (a web page or a message — by address or name), and its copy is not stored twice. With
`trust="keep"` the status from the bundle is kept, except when the importer is a model (not `person:…`):
then a record that was checked or decided there (`verified`, `auto_verified`, `rejected`, `deprecated`,
`superseded`), a record with `basis: author`, or one written by a person waits for review
(`needs_review`, item `imported`) instead. With
`trust="review"` everything created is `needs_review`. The source check results are not taken on
trust: they are computed again against the local copies of the files, `no_file` where there is none; an
atom whose place is not confirmed that way (`fuzzy`, `not_found`, `no_file`) waits for review. A link is
retired by the import only if it is the same link (same id, `rel` and ends); agent concepts are taken only
for quantities (`property`), valid by schema and with a UCUM unit. Sources with new versions, paths or files are
accepted before the write, each in its own transaction (`objects.adopt`). As in `objects.ingest`, the
exclusive lock lasts only while one source and its copies are stored. The source check runs without it.
The write transaction holds a shared lock, so `submit` does not wait for an import. If the import is
then refused, the database keeps the sources and their copies, the `source_changed` items for new versions
of known files, the text cache and the agent. Importing the same bundle again accepts these sources as they
are, without the exclusive lock. If a copy was skipped because the previous version was missing from storage,
each import retries that file under the exclusive lock until the copies arrive.
`dry_run=True` writes nothing and returns the plan: counts per action, warnings, collisions and the
level 1 report. The returned `Imported` also carries `changeset_id`, `queued` and `complete`.

## Folders, lists and file cards

- **Folders** (`amemo.folders`) sort records for people; a folder is a path like `Projects/Alpha`
  and is not part of a revision. The registry holds the folders (`create`, `delete`, `rename`;
  a new crystal gets four: Projects, Areas, Resources, Archive); `move(conn, ref, folder, agent=...)`
  moves a record without a new revision and logs the move; `tree(conn)` returns the tree
  with counts (a record in `a/b` counts in `a` too; retired and `rejected` records are not counted) and the
  number of records with no folder.
  `lookup.get` shows the record's `folder`.
- **References** — `atm:` takes a UUID or a `key` (`atm:sp20_13330`); `ent:` is a permanent alias of the same
  address. An old key does not
  resolve (`records.resolve`, `RecordNotFound`). The database has a name: `db.set_base_name` / `db.base_name`.
- **Lists** — `lookup.list_records(conn, folder=, kinds=, statuses=, tag=, about=, limit=, cursor=)`
  returns summaries, newest first, by cursor, with `total` of the filter. `about` is a record
  (`atm:...`) or a file (`obj:<UUID>` or a bare UUID): records whose current revision cites it.
  `lookup.labels(conn, refs)` gives labels for many references in one query.
- **File card** — `lookup.object_view(conn, id)` shows the file with its versions, `status` (last mark),
  `cited_by` (sources of current revisions: record, file version, selectors, quote, verdict),
  `pages` (from the text cache, `None` if the text was never extracted; reading never extracts)
  and `sheets` (sheet names of xlsx/xlsm, else `None`).
- **Sheet window** — `objects.sheet(conn, store, id, n, name, "B2:D10")` returns `{name, range, rows}`
  with cell values as in the text used by checks. At most 10 000 cells per call (counted as a rectangle,
  empty cells too); without a range the window is `A1:L40`, cut at the data. `ObjectError.code` is
  `not_found`, `invalid` or `too_large`.
- **Document cards** — a card is a record of kind `document` with a block `bib` (CSL-JSON field names; `bib_en`
  for the English form). `cards.types()` lists the seventeen types, `cards.label(bib, bib_en)` gives the label by language
  (a designation before the title for standards and the like, the file name when there is no title).
- **Reference lists** — `reference_list.make(conn, style=, order="cited" | "alpha", language="en" | "ru",
  latin=False, refs= | folder= | tag= | keys= | text=)` takes exactly one source and returns `{style, lines, text,
  html, latex, missing, left}`; without `style` the last choice is used, and `latex` is a `thebibliography` block. A
  label without a card goes to `missing`, not to a refusal; `left` names the cited files whose work is not in the list.
  `exchange.text_of(conn, source, "bibtex" | "ris" | "csl")` returns the cards as a file and their count.

## Backup

`amemo.backup` needs the PostgreSQL 18 client (`pg_dump`, `pg_restore`, `psql`) — in `PATH`
or in the folder given by `AMEMO_PG_BIN` or by `pg_bin` in `amemo.toml` (written by `amemo setup`).

- `create(dsn, folder)` — a `pg_dump -Fc` dump plus a JSON manifest (SHA-256, `base_id`,
  migrations, record counts — taken from the same snapshot as the dump); the last 14 copies are kept;
- `snapshot(dsn, objects_root, folder)` — a full snapshot: the dump and a copy of the OCFL file store,
  tied together by `base_id` and SHA-256;
- `restore(source, dsn, objects_root=…)` — into an empty database (and an empty folder) only,
  everything is checked before anything is written;
- `verify(source, dsn)` — a real trial restore into a temporary database and a search, then cleanup.

Storage is PostgreSQL 18 with pgvector; the schema of record is LinkML
(`amemo/schema/amemo_v1.yaml`), from which the Pydantic models and JSON Schema
are generated.
