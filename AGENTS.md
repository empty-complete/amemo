# Repository navigation

- Tests: on this computer run only a few test files that use mocks, never a
  database. Everything else (the suite, the database tests, builds,
  Playwright, ui-review) runs once in GitHub Actions, as the final check of a
  pull request that is ready (a draft runs only the commit check). Do not push
  just to see what happens: commit, check what you can here, then push once.
- Scale and timing tests (marked `scale`) run only by hand
  (workflow_dispatch of ci), once before a tag; so do the four ui-review
  variants.

- If `graphify-out/graph.json` exists, start cross-file code searches with
  `graphify query "<symbols or question>" --budget 600`. Use `--seed <path>`
  to narrow ambiguous queries. Read the relevant source lines to verify results.
- For text outside the symbol graph, try
  `python3 tools/index-text.py search "<terms>"` if the local text index exists.
  Fall back to `rg` for exact searches or when either index is unavailable.
- Refresh the code graph with `graphify update .` and the text index with
  `python3 tools/index-text.py build` after changes that affect search results.
