# amemo · Authorship and scoped search (stage 2)

Delivery «Авторство и поиск» of the [full-cycle plan](2026-12-04-amemo-full-cycle.md). Sources: product spec §2–3 and §6 stage 2, UX spec «Поиск», legacy registry C1, C8, W6, W8, L1, H6. Coordinator decisions (4 Dec): the graph node carries the original-author class (graph worker owns the map filter and styling); only a leading `!` means Mine; a quoted initial `!` and a trailing `!` stay literal; no word aliases.

## Rules

- **Original author** of a record = the creator of revision 1, never the latest editor.
  - Revision 1 written by bundle import: `provenance.origin_agent` of that revision (atoms), else the `n = 1` row of `import_history`, else unknown.
  - Revision 1 in a `migration` activity: unknown.
  - Otherwise the changeset agent of revision 1.
- **Classes** relative to the owner (`settings.agent`): `owner`, `agent` (`model:*`), `person` (another human), `unknown`.
- **Scopes**: `all` (every visible record, including unknown and other people), `mine` (class owner), `ai` (class agent). The scope is applied inside each search channel before ranking, the channel limit, `candidate_count` and rendering. Existing status visibility is unchanged.
- **Trust**: origin fields of `provenance` (`origin_base`, `origin_revision_hash`, `origin_agent`) on a new record through `submit` are refused; only bundle import writes them. A client name or an empty model never establishes authorship.
- **Exact search** works without a model: lexical channels only (`provider=None`, `AMEMO_BACKEND=none`).

## Files

| File | Change |
|---|---|
| `amemo/authorship.py` (new) | origin SQL expression, `classify`, `origins(conn, refs)`, scope condition |
| `amemo/search.py`, `amemo/recipes.py` | `author`/`owner` channel filters in `exact_fact` and `similar` |
| `amemo/api.py` | `search`, `similar`, `list_records`, `graph` take `author`/`owner`; hits and nodes get `author`; `submit` refuses forged origin |
| `amemo/lookup.py` | `list_records(author=, owner=)` for recent Mine before a query |
| `amemo/service/http_v1.py`, `amemo/service/mcp.py`, `amemo/cli/commands/read.py` | `author` parameter; owner = `settings.agent` |
| `amemo/bundle.py` | export the original author per record; import writes it to `origin_agent` (old bundles: only a revision 1 agent is trusted) |
| OpenAPI (`amemo/service/http-v1.openapi.yaml`, `docs/api/http-v1.openapi.yaml`), `web/src/api/schema.ts` | additive `author` parameter and fields |
| `web/src/features/search/*`, `web/src/features/palette/CommandField.tsx`, `web/src/app/i18n.ts` | one visible All/Mine/AI switch, leading `!`, recent Mine with an empty query, «Search the whole base», author label, scope kept in the URL for Back |

## TDD order

1. RED `tests/test_authorship.py`: classes; agent edit keeps the owner; migration and imported-without-author are unknown; Mine before the limit; AI scope; exact phrase without model; hit and node `author`; recent Mine list; forged origin refused; bundle round trip; HTTP parameter and 400.
2. GREEN in the order of the table. Then the web unit tests (`params`, `!` parser, SearchResults switch) and one service E2E.
3. Verify: touched pytest suites, web unit tests, type check, lint.

Commands: `/tmp/amemo-orca-linking-mpMMuzVI/test-amemo -q tests/test_authorship.py` (disposable schemas), `cd web && npx vitest run src/features/search`.
