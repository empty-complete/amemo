# Client output fixtures for `amemo.maintenance.executors`

Captured on 2026-12-04 from one tool-free, synthetic prompt ("Reply with the single word READY.") run in an empty
scratch directory with no MCP servers. No vault and no notes were involved.

## Real (captured), sanitized

| File | Client | Command | Sanitized |
|---|---|---|---|
| `claude_print_result.json` | Claude Code 2.1.330 | `claude -p … --output-format json --model claude-opus-5-5 --no-session-persistence --strict-mcp-config --mcp-config '{"mcpServers":{}}' --tools "" --setting-sources ""` | removed `session_id`, `uuid`, `credential_expires_at` |
| `codex_exec_events.jsonl` | codex-cli 0.171.0 | `codex exec --json --ephemeral --ignore-user-config --ignore-rules --skip-git-repo-check -s read-only -m gpt-5.6-luna` | `thread_id` zeroed |
| `codex_exec_unsupported_model.jsonl` | codex-cli 0.171.0 | same with `-m gpt-5.5` (exit 1: model not supported with a ChatGPT account) | `thread_id` zeroed |

**Claude Code:** the exact model ID is at the top level of the final `type: "result"` object, as the keys of
`modelUsage` (here exactly one key, `claude-opus-5-5`, with `canonicalModel` equal to it). `subtype: "success"`,
`is_error: false`, `terminal_reason: "completed"`.

**Codex:** `exec --json` emits only `thread.started`, `turn.started`, `item.completed`, `turn.completed`
(usage counts), and on failure `error` / `turn.failed`. **No event carries an exact model ID.** Codex runs therefore
always get model source `unknown` and cannot be the attested side of a publication. Codex also blocks reading stdin
when stdin is left open, so the executor closes it.

## Synthetic (hand-written, marked `"_synthetic"` inside the file)

Shaped after the real Claude result. They exercise branches that were not reproduced live, and the error texts are
assumptions, not captured strings: `synthetic_claude_fallback.json` (two models in `modelUsage`),
`synthetic_claude_other_model.json`, `synthetic_claude_auth_expired.json`, `synthetic_claude_usage_limit.json`,
`synthetic_claude_max_turns.json`, `synthetic_claude_injected_text.json` (model JSON inside the reply text).

`synthetic_openai_responses.sse` is a synthetic provider stream for a successful Codex API turn.
The model is taken solely from the upstream HTTP exchange. `response.completed.response.model`
names the generated response's model. Disagreement with an OpenAI-Model header fails the check.
The real Codex CLI test runs against this fixture in CI with a temporary home and a dummy credential.
[OpenAI Response object](https://platform.openai.com/docs/api-reference/responses/object)
[Codex stream events](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/codex-api/src/sse/responses.rs)
