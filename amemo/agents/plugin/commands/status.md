---
description: Check that amemo memory works — database, semantic search, what waits for review
---

Check the amemo memory and report in three or four lines, in the user's language.

1. Run `amemo doctor` in the terminal. If a terminal is not available here, or the command is missing, call
   `amemo_search` with the query `amemo` instead and read `semantic` and `embedding_coverage` from the result.
2. Say plainly: is the database reachable, is semantic search on and how many records still lack a vector, and
   does anything wait for a person's review.
3. If something is off, name the one command or action that fixes it. Do not change anything yourself.

If the `amemo_*` tools are missing, the amemo app is not running or listens on another address. Tell the user to
start amemo, or to set the `AMEMO_URL` environment variable (default `http://127.0.0.1:8767`) and restart the
agent. In WSL with NAT networking `127.0.0.1` is not the Windows host: `AMEMO_URL` must hold the host address.
