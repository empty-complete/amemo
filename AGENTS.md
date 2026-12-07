# Repository navigation

- Run tests and full builds on GitHub Actions. Commit and push changes to a
  feature branch and check its CI results. Run tests on this computer only
  when the user explicitly requests a local run.

- If `graphify-out/graph.json` exists, start cross-file code searches with
  `graphify query "<symbols or question>" --budget 600`. Use `--seed <path>`
  to narrow ambiguous queries. Read the relevant source lines to verify results.
- For text outside the symbol graph, try
  `python3 tools/index-text.py search "<terms>"` if the local text index exists.
  Fall back to `rg` for exact searches or when either index is unavailable.
- Refresh the code graph with `graphify update .` and the text index with
  `python3 tools/index-text.py build` after changes that affect search results.
