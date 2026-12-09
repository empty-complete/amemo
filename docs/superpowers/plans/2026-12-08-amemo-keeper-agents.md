# amemo · Keeper and agents (part 4 of the UX overhaul): implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One keeper («Хранитель») does all agent work in amemo: it chats, proposes links, reviews them in a separate run and does the rest of the background work. The owner connects it in one settings tab built like Orca's Settings → Agents: a default agent, a provider list with account state, and models picked from the provider's own list.

**Architecture:** The publication gate in `amemo/link_review.py` becomes `gate()`. It always requires two different finished runs (a proposer run and a reviewer run). It requires two different observed models only when the owner turns on `maintenance_state.independent_review` («Проверять другой моделью», off by default, migration `0028_keeper_review.sql`). Each applied review records `independent` (true, false, or NULL for decisions made before 0028). `review_class` reports `accepted` (independent) or the new `reviewed` (same or unconfirmed model). A new provider registry (`amemo/agents/providers.py`) detects installed CLIs, reads their sign-in state and lists their models. The web settings get one «Хранитель» section that replaces both «Хранитель» (agent connection) and «Фоновое связывание».

**Tech Stack:** Python 3.12, psycopg 3, PostgreSQL 18, Starlette (HTTP v1), pytest; React 19, TanStack Query, react-i18next, HeroUI, MSW, Vitest, Playwright. **All tests run in GitHub Actions only** (`AGENTS.md`, owner rule): the Python suite is job `ci / test` (`.github/workflows/ci.yml`, step `pytest -q -p no:cacheprovider -rA`); the web unit tests, contract lint, `api:check`, typecheck and mock e2e are job `web / web` (`.github/workflows/web.yml`); the e2e against a real service is job `web / web-service` (`playwright.service.config.ts`). No step in this plan runs a test on the local machine. Each task ends with a push to `feat/ux-overhaul` and a check of the named job. If a GitHub run hangs, close and reopen the PR to restart it.

**Spec:** [UX overhaul, part 4 «Хранитель и агенты»](../specs/2026-12-08-amemo-ux-overhaul-design.md#4-хранитель-и-агенты) · [linking policy](../specs/2026-12-04-amemo-agent-linking-policy.md) · [HTTP contract notes](../../api/README.md#link-review-machine-links).

---

## 1. Owner decisions (8 December 2026, not to be re-asked)

| # | Decision | Where it lands |
|---|---|---|
| D1 | One keeper does everything: chat, proposing links, reviewing, other background work. The separate settings section «Фоновое связывание» is removed. Its on/off switch, pause, schedule and status move into the «Хранитель» tab. | Tasks 3, 11 |
| D2 | A second independent model is **not** required. The review stays a separate run. With one agent the same model reviews its own proposals in that separate run. | Tasks 1–3 |
| D3 | Every applied review records whether it was independent (two different observed exact models). Link details say so plainly. | Tasks 2, 12 |
| D4 | Two-model independence stays as an optional setting «Проверять другой моделью», **off by default**. When it is on, today's attestation rules apply unchanged (`attest.independent`: two observed runs, two different exact models, different model families). | Tasks 2, 3, 11 |
| D5 | Agent connection follows Orca's Settings → Agents / AI provider: a default agent, a provider list (Claude via Claude Code CLI; ChatGPT via Codex CLI or the OpenAI API; OpenCode; Antigravity; others from a registry), the account or sign-in state of each provider, and models fetched from the connected provider and chosen from a list. There is no free-text `client:model` field. | Tasks 5–9, 11 |
| D6 | A provider without a supported headless CLI (Antigravity today) is listed only when a supported CLI is detected. The UI never shows an «unsupported» note for it. | Task 5 |
| D7 | Exact model IDs are still needed for attestation when independence is on. | Tasks 5, 6 |
| D8 | The UI no longer mentions Cowork, Claude Code cloud tasks or unsupported clients. Unclear copy («Разрешить ИИ уточнять формулировки», «что дальше включить», …) is rewritten with the exact strings in Task 11. | Tasks 4, 10 |
| D9 | The «Подключить агента» flow lives in the «Хранитель» settings tab and uses the app's settings style: label on the left, control on the right (`settings__row`), no fieldsets, no inline essays. | Tasks 9, 11 |

## 2. Review and independence: the decided design

**Gate.** `link_review.gate(conn, proposer, reviewer) -> (pending_reason | None, independent: bool)` replaces `link_review._independent`. `enrichment.apply_ready` uses the same gate. Both arguments come from the runner's own `maintenance_run` record (`runner_evidence`), as today.

| Situation | `independent_review` off (default) | `independent_review` on |
|---|---|---|
| A run has no finished runner record | waits, `run_incomplete` | waits, `model_unattested` (unchanged) |
| Both sides are the same run, or the same client output digest | waits, `same_run` | waits, `model_unattested` (unchanged) |
| Two runs, same exact model or same model family | **publishes**, `independent = false` | waits, `same_model` (unchanged) |
| Two runs, a model is unknown or only claimed | **publishes**, `independent = false` | waits, `model_unattested` (unchanged) |
| Two runs, two different observed exact models | publishes, `independent = true` | publishes, `independent = true` |

Every other check is unchanged: current revisions, active atoms, typed ends, readability, owner veto, lease expiry, staged verdicts sealed only by the trusted runner.

**Data (migration `amemo/sql/0028_keeper_review.sql`, after `0027_keeper_grouping.sql`).**

- `maintenance_state.independent_review boolean NOT NULL DEFAULT false`. Existing vaults get `false`, per D4. A reviewer saved earlier stays in `maintenance_state.reviewer`, and turning the switch on uses it again.
- `link_review.independent boolean` and `enrich_review.independent boolean`, nullable. `NULL` means the decision was applied before 0028. Every publication then went through the two-model gate, so `NULL` counts as independent. No backfill runs, and legacy rows stay byte-for-byte unchanged.
- The `linker` and `reviewer` CHECKs of `maintenance_state` are relaxed to `'^[a-z0-9-]+:[A-Za-z0-9][A-Za-z0-9._/:-]*$'`. Provider model IDs such as OpenCode's `openai/gpt-5.4` now fit (the 0015 pattern refused `/`).

**`review_class` values** (`LinkView.review_class`, `link_review.review_classes`):

| Value | Meaning | Counts in the graph projection |
|---|---|---|
| `manual` | A person wrote the link | yes |
| `accepted` | A machine link published after a review in a separate run **on a different observed model** (`independent` true or NULL) | yes |
| `reviewed` | **New.** A machine link published after a review in a separate run on the same or an unconfirmed model (`independent = false`) | yes (owner decision D2: the keeper's checked work is the map) |
| `unknown` | Any other machine link (legacy or imported, no review record) | no (unchanged) |

**Pending reasons.** `run_incomplete` and `same_run` join `WAITING_REASONS`. `same_model` and `model_unattested` can only appear when independence is on.

**Runner.** When independence is off, `runner.configured()` makes the reviewer role the keeper itself: same client and model, `source = "keeper"`. An environment override `AMEMO_MAINTAIN_REVIEWER` still wins. `runner.publication()` then depends only on the keeper's own problems. When independence is on, behaviour is exactly today's.

## 3. Provider research (8 December 2026)

Sources were checked on 8 December 2026. The installed `claude` 2.1.330 and `codex-cli` 0.174.0 were run on a developer machine. OpenCode v2.4.6 was checked against its `dev` source.

| Provider (registry id → client) | Headless run | Models list | Account state | Served-model evidence |
|---|---|---|---|---|
| **Claude** (`claude` → `claude-code`, Claude Code CLI) | `claude -p --model <alias or id> --output-format json` (already used by `chat.completion` and `executors.claude_argv`) | **No CLI command.** `claude models` is *not* a subcommand: it is taken as a prompt and starts a paid run, so never use it as a probe. With `ANTHROPIC_API_KEY`: `GET https://api.anthropic.com/v1/models` → `{data:[{id, display_name, …}], has_more}`. Without a key: the aliases `opus`, `sonnet`, `haiku`. Each alias resolves to an exact ID; the resolution can be redirected by `ANTHROPIC_DEFAULT_*_MODEL`. | `claude auth status` → JSON `{loggedIn, authMethod, email, orgName, subscriptionType, …}`, exit 0 when signed in, 1 when not. `authMethod` is one of `none`, `claude.ai`, `oauth_token`, `api_key`, `api_key_helper`, `third_party`. | `modelUsage` keys in the `--output-format json` result are exact IDs, each with `canonicalModel`. `--model haiku` gave `claude-haiku-5-5`. There can be several keys. |
| **ChatGPT** (`chatgpt` → `codex`, Codex CLI with a ChatGPT sign-in) | `codex exec --json -m <slug> …` (already used) | `codex debug models` → `{"models":[{slug, display_name, visibility, supported_in_api, …}]}` for the signed-in account (`--bundled` skips the refresh). It sits under `debug`. The stable alternative is `codex app-server` JSON-RPC `model/list`. | `codex login status` → `Logged in using ChatGPT` / `Logged in using an API key …`, exit 0. The exit code when signed out is not documented, so the probe reads the text from stdout and stderr together. | None in `exec --json` (unchanged: `model_source = unknown`). |
| **OpenAI API** (`openai` → `codex-api`) | Codex CLI through amemo's local Responses relay (already used) | `GET https://api.openai.com/v1/models` with `OPENAI_API_KEY` → `{data:[{id, owned_by, …}]}` | The key is present in the service environment | The relay observes the serving model (unchanged: `observed`) |
| **OpenCode** (`opencode` → `opencode`) | `opencode run --model provider/model --format json` (already used) | `opencode models` → plain text, one `providerID/modelID` per line. V2 has no provider argument and no `--verbose`/`--refresh`. | No status command. `opencode auth list --format json` exists, but its schema is not confirmed. The plan treats a non-empty `opencode models` as signed in. | None in JSON events (unchanged: `unknown`) |
| **Antigravity** (`antigravity` → `antigravity`) | `agy -p <prompt> --model <slug> --output-format json\|stream-json` exists (Gemini CLI was replaced by Antigravity CLI on 18 June 2026). **But** there is no flag to pass an MCP config, restrict built-in tools or ignore `~/.gemini/antigravity-cli/settings.json`. MCP servers are added only with `agy mcp add` into the user's config. | `agy models` (output format not documented) | No status command (`agy usage --json` or `agy models` act as probes) | No model field in the JSON envelope |
| Gemini CLI, GitHub Copilot CLI, Cursor/Grok CLI | Not added. Gemini CLI is superseded by `agy`. Copilot has no model listing and no model field. Cursor's CLI docs now redirect to xAI's `grok` CLI, so its status is unclear. | | | |

Consequences for this plan:

- **Claude.** Use the API list when the service has `ANTHROPIC_API_KEY`; otherwise list the three aliases. On save, an alias is resolved to its exact ID by one minimal headless run (`modelUsage` key whose `canonicalModel` equals itself and contains the alias). The stored profile always holds the exact ID, which `attest.pin` and attestation (D7) need. The settings row says so in one line («Точная версия определится при сохранении»).
- **ChatGPT.** Use `codex debug models` and keep `visibility == "list"` entries. If a future Codex drops the subcommand, the error is `models_unavailable` and the app-server `model/list` is the replacement (a separate change).
- **OpenAI API.** Filter `/v1/models` to text models (`gpt-*`, `o<digit>*`, without audio/realtime/tts/transcribe/image/search/embedding/moderation) that pass `attest.pin`.
- **OpenCode.** Keep only lines that pass `attest.pin(client="opencode")`, which drops `-latest` and aliases.
- **Antigravity.** It is a registry entry with client `antigravity`, which is **not** in `executors.SUPPORTED`. It is listed only when its client is supported *and* `agy help` names every isolation flag the keeper needs (`--print`, `--model`, `--output-format`, `--mcp-config`, `--allowed-tools`). Today neither holds, so it is never listed, and no «unsupported» note appears (D6). Once Google ships such flags, a follow-up adds the executor argv and puts the client into `SUPPORTED`.

Sources:
- Claude Code CLI reference: https://code.claude.com/docs/en/cli-reference
- Claude Code model config: https://code.claude.com/docs/en/model-config
- Anthropic models list: https://platform.claude.com/docs/en/api/models/list
- Codex non-interactive mode: https://learn.chatgpt.com/docs/non-interactive-mode
- Codex app-server: https://learn.chatgpt.com/docs/app-server
- OpenAI models list: https://developers.openai.com/api/reference/resources/models/methods/list
- OpenCode V2 CLI: https://opencode.ai/v2/docs/cli/commands/
- OpenCode providers: https://opencode.ai/v2/docs/cli/providers
- OpenCode V1 CLI: https://opencode.ai/v1/docs/cli.md
- OpenCode source: `anomalyco/opencode` `packages/cli/src/commands/handlers/models.ts`
- Antigravity CLI headless: https://antigravity.google/docs/cli/headless/
- Antigravity CLI reference: https://antigravity.google/docs/cli/reference/
- Gemini CLI headless: https://geminicli.com/docs/cli/headless/
- Copilot CLI: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference
- Grok CLI (formerly Cursor CLI docs): https://docs.grok.com/build/cli/headless-scripting

## 4. File map

| File | Change |
|---|---|
| `docs/superpowers/specs/2026-12-04-amemo-agent-linking-policy.md` | Task 1: optional independence, `reviewed`, projection |
| `docs/superpowers/specs/2026-12-08-amemo-ux-overhaul-design.md` | Task 1: the open question is closed with the decision |
| `docs/api/README.md` | Task 1: link review section, provider routes |
| `amemo/sql/0028_keeper_review.sql` | Task 2: create |
| `amemo/maintenance/attest.py` | Task 2: `separate()`, docstring without Cowork |
| `amemo/link_review.py` | Task 2: `require_independent`, `gate`, `independent` column, `classify`/`review_classes` |
| `amemo/enrichment.py` | Task 2: use `gate`, record `independent` |
| `amemo/recipes.py` | Task 2: `reviewed` counts in `_role_projection` |
| `amemo/packs/core/skills/amemo-link/SKILL.md` | Task 2: "for review in a separate run" |
| `tests/test_link_review.py` | Task 2: strict fixture on two-model tests |
| `tests/test_link_review_keeper.py` | Task 2: create (single-agent publish, strict wait, legacy) |
| `tests/test_recipes_graph_roles.py` | Task 2: `reviewed` link counts |
| `amemo/maintenance/runs.py` | Task 3: `independent_review` flag |
| `amemo/maintenance/runner.py` | Task 3: keeper as reviewer, publication, labels |
| `amemo/maintenance/status.py` | Task 3–4: `independent_review`, no `unsupported_executors`, synthetic |
| `amemo/maintenance/executors.py` | Task 4: drop `UNSUPPORTED` |
| `amemo/service/maintenance_http.py` | Task 3: `independent_review` key |
| `tests/test_maintenance_runner.py`, `tests/test_maintenance_status.py`, `tests/test_maintenance_http.py`, `tests/test_agent_chat.py` | Tasks 3–4 |
| `amemo/agents/providers.py` | Task 5: create (registry, detection, account, models) |
| `tests/test_agent_providers.py` | Task 5: create |
| `tests/fake_agents/providers.py` | Task 5: create (fake CLIs for listing and auth) |
| `amemo/agents/chat.py` | Task 6: `connections()` returns providers; `configure()` checks the model list |
| `amemo/service/http_chat.py` | Task 6: `GET /chat/providers/{id}/models` |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml`, `web/src/api/schema.d.ts` | Task 7 |
| `web/src/features/settings/Row.tsx` | Task 9: create (shared settings row) |
| `web/src/features/keeper/api.ts` | Task 8: create |
| `web/src/features/keeper/` (`KeeperSettings.tsx`, `ConnectionRows.tsx`, `BackgroundRows.tsx`, `keeper.css`, `KeeperSettings.test.tsx`) | Task 11: create |
| `web/src/features/chat/AgentSettings.tsx`, `web/src/features/maintenance/MaintenanceSection.tsx`, `MaintenanceSection.test.tsx`, `maintenance.css` | Task 11: delete |
| `web/src/features/maintenance/api.ts`, `synthetic.json` | Tasks 4, 8: keep the hooks, regenerate the snapshot |
| `web/src/features/settings/SettingsView.tsx`, `settings.css` | Tasks 9, 11: shared row, one «Хранитель» section |
| `web/src/features/chat/AgentChat.tsx`, `AgentChat.test.tsx`, `api.ts`, `chat.css` | Tasks 8, 11 |
| `web/src/features/linkreview/LinkEvidence.tsx`, `LinkEvidence.test.tsx` | Task 12 |
| `web/src/i18n/ru.json`, `web/src/i18n/en.json` | Task 10 |
| `web/src/mocks/handlers-chat.ts` | Task 8 |
| `web/e2e/service/agent-chat.spec.ts`, `web/e2e/service/chat-clients.ts`, `web/e2e/linking/linking.spec.ts` | Task 13 |

Dependency on other parts: part 5 («Настройки», `2026-12-08-amemo-settings-cleanup.md`) also edits `SettingsView.tsx`. It leaves the `linking` and `agents` sections to this plan and makes `Row` drop its explanatory hints. This plan follows that rule: keeper rows have short labels, and `hint` is used only for one-line state notes (`keeper.alias_hint`, `keeper.env_locked`). Whichever plan lands second rebases Task 9 as follows. If part 5 is already merged, `Row.tsx` takes part 5's `Row` body and adds back only the optional `hint` prop for those two state notes, and part 5's divider CSS stays as it is. If this plan lands first, part 5's `Row` step edits `settings/Row.tsx` instead of `SettingsView.tsx`.

---

## Task 1: Record the decision in the linking policy, the UX spec and the API notes

Docs only. Every later task implements what this task states.

**Files:**
- Modify: `docs/superpowers/specs/2026-12-04-amemo-agent-linking-policy.md`
- Modify: `docs/superpowers/specs/2026-12-08-amemo-ux-overhaul-design.md` (section 4)
- Modify: `docs/api/README.md` (section «Link review (machine links)» and the «Изменения» list)

- [ ] **Step 1: Linking policy, step 5 of «Как провести одну мысль через базу».** Replace the paragraph that starts with `5. **Передать пару независимому рецензенту.**` with:

```markdown
5. **Передать пару на проверку.** Проверяет отдельный запуск хранителя, а если владелец включил «Проверять другой моделью» — запуск второй модели. Проверяющий читает обе версии, проверяет фрагменты, ищет альтернативное толкование и принимает тип и направление, отклоняет гипотезу с причиной или оставляет её до появления данных. При иной трактовке открывается исправленное предложение. В карту попадают принятые рёбра. Нулевой результат обхода допустим. Полезный итог может состоять из одной связи со старой записью.
```

- [ ] **Step 2: Linking policy, «Проекция».** Replace `В расчёт берёт действующие ручные и независимо принятые машинные` with:

```markdown
В расчёт берёт действующие ручные и принятые после проверки машинные (классы `accepted` и `reviewed`)
```

- [ ] **Step 3: Linking policy, «Контракт обхода и проверки».** Replace the sentences from `Сервис присоединяет удостоверенные данные исполнителя` to `Обязательной задачи владельцу не возникает.` with:

```markdown
Сервис присоединяет удостоверенные данные запуска, который предложил связь, и отдельного запуска, который её проверил. Публикация требует двух разных завершённых запусков. Модель может быть одна: хранитель проверяет свои предложения отдельным запуском. Каждое решение записывает, была ли проверка независимой, то есть были ли у запусков два установленных и различных идентификатора фактических моделей. Карточка связи говорит это прямо: `accepted` — проверена другой моделью, `reviewed` — проверена отдельным запуском той же или неподтверждённой модели. Владелец может включить «Проверять другой моделью» (по умолчанию выключено). Тогда публикация, как прежде, требует двух установленных и различных моделей, а та же или неизвестная модель ждёт. Название клиента или самоотчёт агента независимость не подтверждают. Решения, принятые до этого изменения, остаются независимыми. При недоступной проверке предложение ждёт автоматически. Обязательной задачи владельцу не возникает.
```

- [ ] **Step 4: Linking policy, the two «Правила…» paragraphs.** Replace `Планируемая отдельная операция должна обеспечить сохранение и независимую проверку пары.` with `Отдельная операция сохраняет пару и передаёт её на проверку отдельным запуском.` Replace `Правила для двух исполнителей входят в установку Claude Code, Codex и архив Cowork.` with `Правила связывания и проверки входят в пакет интеграций.` Replace the link text `[Инструкция независимого рецензента]` with `[Инструкция проверки связи]`.

- [ ] **Step 5: Linking policy, the instruction quote.** In «Текст инструкции обхода» replace `Propose the edge for independent review, or return no proposal.` with `Propose the edge for review in a separate run, or return no proposal.` (Task 2 makes the same change in `amemo/packs/core/skills/amemo-link/SKILL.md`.)

- [ ] **Step 6: Linking policy, «Приёмка через TDD» item 3.** Replace `Повтор двух процессов, другая оболочка той же модели, неизвестная модель, недоступный рецензент,` with:

```markdown
Повтор двух процессов; при выключенной проверке другой моделью — публикация той же модели после отдельного запуска проверки с классом `reviewed`; при включённой — ожидание для другой оболочки той же модели и для неизвестной модели; недоступная проверка,
```

- [ ] **Step 7: UX spec, section 4.** Replace the bullet that starts with `**Открытый вопрос владельцу.**` with:

```markdown
- **Решено 8 декабря.** Вторая модель не обязательна. Проверка остаётся отдельным запуском; при одном агенте
  свои предложения проверяет та же модель. Каждое решение записывает, была ли проверка независимой, и карточка
  связи это показывает. Независимость двумя моделями — настройка «Проверять другой моделью», по умолчанию
  выключена. [План](../plans/2026-12-08-amemo-keeper-agents.md)
```

- [ ] **Step 8: `docs/api/README.md`, link review section.** Replace the first paragraph (from `A model never writes a semantic link directly` to `` `link_veto`). ``) with:

```markdown
A model never writes a semantic link directly: `/submit` rejects machine links of the six semantic relations with
`machine_link_requires_review`. A linker run proposes a link between two exact atom revisions, a separate reviewer
run judges it, and the service publishes it when both runs are finished and are two different runs
(`link_review.gate`). By default one keeper does both runs on the same model. Every applied review stores
`independent` — whether the two runs had two different observed exact models (`amemo/maintenance/attest.py`).
When the owner turns on `independent_review` («Проверять другой моделью», `PUT /maintenance`), publication also
requires that independence, as before. Implementation: `amemo/link_review.py`, `amemo/link_review_claims.py`,
migrations `0014_link_review.sql` (tables `link_run`, `link_proposal`, `link_review`, `link_veto`) and
`0028_keeper_review.sql` (`independent`, `independent_review`).
```

Replace the states-table rows `published` and `rejected` with:

```markdown
| `published` | Accepted by a review in a separate run on current revisions; `link_id` is the active link |
| `rejected` | The review in a separate run rejected it |
```

Replace the `pending_reason while waiting` paragraph with:

```markdown
`pending_reason` while waiting: `run_incomplete` (a run has no finished runner record), `same_run` (the proposal and
its review came from one run), `reviewer_unavailable` (no review ran), `access_changed` (an end is no longer readable
by the run). Only with `independent_review` on: `model_unattested` (a model could not be observed for one run) and
`same_model` (both runs used the same exact model or model family). Verdicts are `accept`, `reject` and `counter`; a
verdict is immutable and takes effect only at the gate. Waiting never creates an owner task.
```

Replace the `**`LinkView.review_class`.**` paragraph with:

```markdown
**`LinkView.review_class`.** `manual` — a person's link; `accepted` — a machine link published after a review in a
separate run on a different observed model (also every decision made before 0028); `reviewed` — a machine link
published after a review in a separate run on the same or an unconfirmed model; `unknown` — any other machine link
(legacy or imported, without a review record). `accepted` and `reviewed` both count in the graph projection.
```

- [ ] **Step 9: `docs/api/README.md`, «Изменения».** Append this bullet at the end of the list:

```markdown
- **Часть 4 переделки интерфейса (хранитель).** `GET /chat/providers` — провайдеры агентов (`AgentProvider`: `id`, `name`, `client`, `installed`, `account.state` — `signed_in`, `api_key`, `signed_out`, `missing`, `unknown`; `account.label` — адрес почты или `null`), только для владельца; `?refresh=true` перечитывает состояние входа. `GET /chat/providers/{provider}/models` — модели подключённого провайдера (`ProviderModels`: `source` — `cli`, `api` или `aliases`; `models[]` — `id`, `label`, `exact`); 404 `not_found` — провайдера нет в списке, 409 `executor_missing` или `auth_required` — не установлен или нет входа, 503 `models_unavailable` — провайдер не ответил. `PUT /chat/agents` принимает псевдоним Claude (`claude-code:opus`) и сохраняет точный идентификатор, который вернул один короткий запуск (503 `model_unresolved`, если он не определился). У `ChatAgents` нет `clients`, есть `independent_review`. `MaintenanceStatus`: новое `independent_review`, нет `unsupported_executors`; `MaintenanceExecutor.source` — ещё `keeper` (проверяет сам хранитель). `PUT /maintenance` принимает `independent_review`, менять его может только владелец. `LinkView.review_class` — ещё `reviewed`.
```

- [ ] **Step 10: Commit and push**

```bash
git add docs/superpowers/specs/2026-12-04-amemo-agent-linking-policy.md docs/superpowers/specs/2026-12-08-amemo-ux-overhaul-design.md docs/api/README.md
git commit -m "docs(linking): let one keeper review its own proposals in a separate run and record independence"
git push
```

Expected: job `commits / commits` passes (Conventional Commits). No code changed.

---

## Task 2: Gate, migration 0028 and the `reviewed` class

**Files:**
- Create: `amemo/sql/0028_keeper_review.sql`
- Modify: `amemo/maintenance/attest.py` (module docstring, new `separate`)
- Modify: `amemo/link_review.py` (docstring, `require_independent`, `gate`, `_apply`, `classify`, `review_classes`, `WAITING_REASONS`; delete `_independent`)
- Modify: `amemo/enrichment.py` (module docstring line «same_model / model_unattested (waits)», `_apply`)
- Modify: `amemo/recipes.py:930` (`_role_projection`)
- Modify: `amemo/packs/core/skills/amemo-link/SKILL.md` (description and instruction)
- Modify: `tests/test_link_review.py`, `tests/test_enrichment.py`, `tests/test_maintain_acceptance.py`, `tests/test_attest.py`, `tests/test_recipes_graph_roles.py`
- Create: `tests/test_link_review_keeper.py`

- [ ] **Step 1: Write the failing tests for the keeper gate**

Create `tests/test_link_review_keeper.py`:

```python
"""One keeper reviews its own proposals in a separate run (plan 2026-12-08-amemo-keeper-agents §2). Every applied
review records whether it was independent; independence is required only when the owner turns it on."""
import pytest

from amemo import link_review, records
from test_link_review import (active_links, finished, kb, pair, proposal_state, review_rows,  # noqa: F401
                              running, seal, seal_both, staged_accept, staged_pair)


def independence(kb, on=True):
    kb.execute("UPDATE maintenance_state SET independent_review = %s WHERE id = 1", (on,))


def independent_flag(kb, pid):
    return kb.execute("SELECT independent FROM link_review WHERE proposal_id = %s AND outcome = 'applied'",
                      (pid,)).fetchone()[0]


def test_migration_0028_starts_with_one_keeper(kb):
    assert kb.execute("SELECT independent_review FROM maintenance_state WHERE id = 1").fetchone() == (False,)
    assert "0028_keeper_review.sql" in [r[0] for r in kb.execute("SELECT name FROM schema_migrations")]


def test_one_keeper_publishes_its_own_proposal_after_a_separate_review_run(kb, staged_pair):
    pid, lnk, rev = staged_pair
    out = seal_both(kb, lnk, rev, lm="claude-opus-5-5", rm="claude-opus-5-5")
    assert out["published"] == 1
    [(link_id, *_)] = active_links(kb)
    assert proposal_state(kb, pid) == ("published", None, link_id, None)
    assert independent_flag(kb, pid) is False
    assert link_review.review_classes(kb) == {link_id: "reviewed"}


@pytest.mark.parametrize("rm, rs", [(None, "unknown"), ("gpt-5.5-codex", "claimed")])
def test_an_unconfirmed_model_publishes_as_reviewed(kb, staged_pair, rm, rs):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, rm=rm, rs=rs)
    [(link_id, *_)] = active_links(kb)
    assert independent_flag(kb, pid) is False and link_review.review_classes(kb) == {link_id: "reviewed"}


def test_two_observed_models_are_recorded_as_independent(kb, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev)                                   # claude-opus-5-5 and gpt-5.5-codex, both observed
    [(link_id, *_)] = active_links(kb)
    assert independent_flag(kb, pid) is True and link_review.review_classes(kb) == {link_id: "accepted"}


def test_the_proposing_run_cannot_be_its_own_review(kb, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, rm="claude-opus-5-5", sha="a" * 64)     # one client output sealed twice
    assert active_links(kb) == [] and proposal_state(kb, pid)[:2] == ("pending", "same_run")


def test_without_runner_records_nothing_publishes(kb, staged_pair):
    pid, lnk, rev = staged_pair
    link_review.complete_run(kb, finished(lnk, "claude-opus-5-5"))
    link_review.complete_run(kb, finished(rev, "claude-opus-5-5"))
    assert active_links(kb) == [] and proposal_state(kb, pid)[1] == "run_incomplete"


@pytest.mark.parametrize("rm, rs, reason", [
    ("claude-opus-5-5", "observed", "same_model"),
    ("claude-opus-5-5-20261101", "observed", "same_model"),
    (None, "unknown", "model_unattested")])
def test_with_checking_by_another_model_on_the_same_model_waits(kb, staged_pair, rm, rs, reason):
    independence(kb)
    pid, lnk, rev = staged_pair
    out = seal_both(kb, lnk, rev, rm=rm, rs=rs)
    assert out["published"] == 0 and active_links(kb) == []
    assert proposal_state(kb, pid) == ("pending", reason, None, None)
    assert review_rows(kb, pid)[0][:2] == ("void", reason)


def test_turning_the_option_off_lets_a_waiting_proposal_publish_on_the_next_review(kb, staged_pair):
    independence(kb)
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, rm="claude-opus-5-5")
    assert proposal_state(kb, pid)[1] == "same_model"
    independence(kb, on=False)
    again = running()
    staged_accept(kb, pid, again)
    seal(kb, again, "claude-opus-5-5")
    assert proposal_state(kb, pid)[0] == "published"
    assert [row[:2] for row in review_rows(kb, pid)] == [("void", "same_model"), ("applied", None)]


def test_decisions_applied_before_0028_stay_accepted(kb, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev)
    [(link_id, *_)] = active_links(kb)
    kb.execute("UPDATE link_review SET independent = NULL WHERE proposal_id = %s", (pid,))   # the row as 0014 wrote it
    assert link_review.review_classes(kb) == {link_id: "accepted"}


def test_legacy_machine_links_without_a_review_stay_unknown(kb, pair):
    q, a = pair
    legacy = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": q}], agent="model:claude-code").links[0]
    assert link_review.review_classes(kb) == {legacy: "unknown"}


def test_classify_names_a_same_model_review():
    assert link_review.classify("model:amemo-link-review", True, independent=False) == "reviewed"
    assert link_review.classify("model:amemo-link-review", True) == "accepted"
    assert link_review.classify("person:ann", True, independent=False) == "manual"
```

- [ ] **Step 2: Put today's two-model tests behind the option**

In `tests/test_link_review.py` change the module docstring's last sentence to `It becomes one active link only after a review in a separate run accepts it on current revisions; with the owner's independent_review on, the two runs need different exact models.` After the `active_links` helper add:

```python
@pytest.fixture
def strict(kb):
    """«Проверять другой моделью» on: today's two-model attestation (plan 2026-12-08-amemo-keeper-agents, D4)."""
    kb.execute("UPDATE maintenance_state SET independent_review = true WHERE id = 1")
```

Add the `strict` argument to exactly these test functions (signature only, bodies unchanged): `test_same_or_unknown_model_defers_and_publishes_nothing(kb, staged_pair, lm, rm, reason, strict)`, `test_claimed_model_never_publishes(kb, staged_pair, strict)`, `test_identical_evidence_digest_is_one_run_and_publishes_nothing(kb, staged_pair, strict)`, `test_default_publication_reads_runner_records_not_the_caller(kb, staged_pair, strict)`, `test_publication_with_real_maintenance_runs(kb, pair, reviewer_model, reviewer_state, published, strict)`.

In `tests/test_enrichment.py` add the same `strict` fixture after the module's `kb` fixture, and add `strict` to `test_classification_waits_without_genuine_independent_runs(kb, lm, rm, ls, rs, reason, strict)`. Then add below it:

```python
def test_one_keeper_classification_applies_and_is_recorded_as_not_independent(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(), reviewer()
    p = classify(kb, lnk, (q, "question"))
    accept(kb, p, rev)
    seal(kb, lnk, rev, lm="claude-opus-5-5", rm="claude-opus-5-5")
    assert enrichment.proposal(kb, p["id"])["state"] == "applied" and head(kb, q)[2] == "question"
    assert kb.execute("SELECT independent FROM enrich_review WHERE proposal_id = %s",
                      (p["id"],)).fetchone() == (False,)
```

In `tests/test_maintain_acceptance.py` add after `pair`:

```python
@pytest.fixture
def strict(kb):
    kb.execute("UPDATE maintenance_state SET independent_review = true WHERE id = 1")
```

Add `strict` to `test_same_model_is_refused_and_nothing_runs`, `test_reviewer_without_model_evidence_leaves_proposal_pending`, `test_default_codex_reviewer_waits_without_owner_task`, `test_opencode_background_uses_run_scoped_mcp_and_leaves_proposals_pending` and `test_codex_api_review_seals_only_authenticated_independent_models`. Then add (it passes only after Task 3):

```python
def test_one_keeper_links_and_reviews_in_two_runs(kb, menv, pair):
    menv.pop("AMEMO_MAINTAIN_REVIEWER")
    out = maintain(menv, "run", "--once")
    assert out["result"] == "done" and out["publication"] == {"enabled": True, "reason": None}
    assert out["linker"]["run"] != out["reviewer"]["run"]
    assert out["linker"]["observed_model"] == out["reviewer"]["observed_model"] == "claude-opus-5-5"
    assert published(kb) == 1
    assert list(link_review.review_classes(kb).values()) == ["reviewed"]
```

In `tests/test_attest.py` append:

```python
def test_separate_runs_need_not_differ_in_model():
    assert attest.separate(ev("claude-opus-5-5", run_id="r1"), ev("claude-opus-5-5", run_id="r2", sha="1" * 64)).ok
    same = attest.separate(ev("claude-opus-5-5", run_id="r1"), ev("claude-opus-5-5", run_id="r1"))
    assert not same.ok and same.reason == "same_run"
    digest = attest.separate(ev("a-1", run_id="r1", sha="a" * 64), ev("b-1", run_id="r2", sha="a" * 64))
    assert digest.reason == "same_run"
```

In `tests/test_recipes_graph_roles.py` append:

```python
def test_a_keeper_reviewed_link_counts_like_an_accepted_one(kb):
    from amemo.ids import uuid7

    refs = nine(kb)
    o, a = refs["O"], refs["A"]
    published(kb, o, a)
    link_id, pid = kb.execute("SELECT link_id, id FROM link_proposal WHERE state = 'published'").fetchone()
    kb.execute("INSERT INTO link_review (id, proposal_id, reviewer_run_id, verdict, reason, outcome, finalized_at, "
               "link_id, independent) VALUES (%s, %s, %s, 'accept', 'same keeper', 'applied', now(), %s, false)",
               (uuid7(), pid, uuid7(), link_id))
    assert by_ref(roles(kb))[o]["neighbours"] == 1
```

- [ ] **Step 3: Write the migration**

Create `amemo/sql/0028_keeper_review.sql`:

```sql
-- One keeper links and reviews (spec 2026-12-08-amemo-ux-overhaul-design, part 4; plan 2026-12-08-amemo-keeper-agents).
-- The review stays a separate run. A second model is the owner's option, off by default.
-- independent: did the two runs have two different observed exact models. NULL — applied before this migration,
-- when publication required exactly that, so NULL counts as independent. Old rows are not rewritten.
ALTER TABLE maintenance_state ADD COLUMN independent_review boolean NOT NULL DEFAULT false;
ALTER TABLE link_review ADD COLUMN independent boolean;
ALTER TABLE enrich_review ADD COLUMN independent boolean;
-- Model IDs now come from provider lists: OpenCode uses provider/model.
ALTER TABLE maintenance_state
    DROP CONSTRAINT maintenance_state_linker_check,
    DROP CONSTRAINT maintenance_state_reviewer_check,
    ADD CONSTRAINT maintenance_state_linker_check CHECK (linker ~ '^[a-z0-9-]+:[A-Za-z0-9][A-Za-z0-9._/:-]*$'),
    ADD CONSTRAINT maintenance_state_reviewer_check CHECK (reviewer ~ '^[a-z0-9-]+:[A-Za-z0-9][A-Za-z0-9._/:-]*$');
```

- [ ] **Step 4: `attest.separate`**

In `amemo/maintenance/attest.py`, replace the docstring paragraph that starts with `Publishing a machine edge needs two` with:

```python
Publishing a machine edge needs two different finished runs (separate). Whether they were also independent — two
observed runs of different exact models (independent) — is recorded on every review and required only when the
owner turns on independent_review. Client labels (claude-code, codex, opencode) never decide independence. The
reasons returned are the shared ``pending_reason`` values ``same_run``, ``model_unattested`` and ``same_model``;
``Verdict.detail`` names the finer cause.
```

Change the comment of `ModelEvidence.client` to `# label only: claude-code | codex | codex-api | opencode`. Add after `independent`:

```python
def separate(a: ModelEvidence, b: ModelEvidence) -> Verdict:
    """Two different finished runs; the model may be the same or unknown. One keeper reviews its own proposals in a
    separate run unless the owner asked for a second model."""
    if (a.run_id and b.run_id and a.run_id == b.run_id) or (
            a.evidence_sha256 and a.evidence_sha256 == b.evidence_sha256):
        return Verdict(False, "same_run", "same_run")
    return Verdict(True)
```

- [ ] **Step 5: The gate in `amemo/link_review.py`**

In the module docstring replace `publication needs attest.independent() on both finished runs,` with `publication needs gate(): two different finished runs (two different observed models only when the owner turned on independent_review),`. Replace the whole `_independent` function with:

```python
def require_independent(conn) -> bool:
    """The owner's «Проверять другой моделью» (maintenance_state.independent_review, migration 0028)."""
    row = conn.execute("SELECT independent_review FROM maintenance_state WHERE id = 1").fetchone()
    return bool(row and row[0])


def gate(conn, proposer, reviewer) -> tuple[str | None, bool]:
    """(pending reason or None, independent) for the trusted records of two finished runs.

    Always: both runs finished (a runner record exists) and they are two different runs. independent — two different
    observed exact models (attest.independent); it is recorded on the review and required only when the owner turned
    on independent_review. Used by link publication and by enrichment.apply_ready."""
    strict = require_independent(conn)
    if proposer is None or reviewer is None:
        return ("model_unattested" if strict else "run_incomplete"), False
    verdict = attest.independent(proposer, reviewer)
    if strict:
        return (None if verdict.ok else verdict.reason), verdict.ok
    apart = attest.separate(proposer, reviewer)
    return (None if apart.ok else apart.reason), verdict.ok
```

In `_apply`, replace

```python
    not_independent = _independent(trusted_p, trusted_r)
    if not_independent:
        return void(not_independent, pending=not_independent)
```

with

```python
    waiting, independent = gate(conn, trusted_p, trusted_r)
    if waiting:
        return void(waiting, pending=waiting)
    conn.execute("UPDATE link_review SET independent = %s WHERE id = %s", (independent, review_id))
```

Replace `classify` and `review_classes` with:

```python
def classify(agent: str, accepted: bool, independent: bool = True) -> str:
    """manual — a person's link; accepted — a machine link published by a review in a separate run on a different
    observed model (or before migration 0028); reviewed — published by a review in a separate run on the same or an
    unconfirmed model; unknown — any other machine link (legacy, no review record)."""
    if _manual(agent):
        return "manual"
    if not accepted:
        return "unknown"
    return "accepted" if independent else "reviewed"


def review_classes(conn, link_ids: Iterable | None = None) -> dict[uuid.UUID, str]:
    """{link id: manual | accepted | reviewed | unknown} for active links (all of them, or those among link_ids).
    Retired links — withdrawn, hidden as stale, replaced — are absent, so pending, rejected and stale decisions never
    count. A review applied before 0028 has independent NULL and stays accepted."""
    sql = ("SELECT l.id, l.agent, "
           "EXISTS (SELECT 1 FROM link_proposal p WHERE p.link_id = l.id AND p.state = 'published' AND p.link_created), "
           "NOT EXISTS (SELECT 1 FROM link_review r WHERE r.link_id = l.id AND r.outcome = 'applied' "
           "AND r.independent = false) "
           "FROM link l WHERE l.retired_at IS NULL")
    params: tuple = ()
    if link_ids is not None:
        sql += " AND l.id = ANY(%s::uuid[])"
        params = ([str(i) for i in link_ids],)
    return {row[0]: classify(row[1], row[2], row[3]) for row in conn.execute(sql, params)}
```

Change `WAITING_REASONS` to:

```python
WAITING_REASONS = ("reviewer_unavailable", "run_incomplete", "same_run", "model_unattested", "same_model",
                   "access_changed")
```

- [ ] **Step 6: Enrichment uses the same gate**

In `amemo/enrichment.py` replace in the module docstring `same_model / model_unattested (waits)` with `run_incomplete / same_run, and with independent_review on same_model / model_unattested (waits)`. In `_apply` replace

```python
    waiting = link_review._independent(read_run(conn, p["proposer_run_id"]), read_run(conn, r["reviewer_run_id"]))
    if waiting:
        finish("void", "pending", waiting, void_reason=waiting)
        return "waiting:" + waiting
```

with

```python
    waiting, independent = link_review.gate(conn, read_run(conn, p["proposer_run_id"]),
                                            read_run(conn, r["reviewer_run_id"]))
    if waiting:
        finish("void", "pending", waiting, void_reason=waiting)
        return "waiting:" + waiting
    conn.execute("UPDATE enrich_review SET independent = %s WHERE id = %s", (independent, review_id))
```

Run `rg -n "_independent\(" amemo tests` and confirm no other caller remains.

- [ ] **Step 7: The graph projection counts `reviewed`**

In `amemo/recipes.py` (`_role_projection`) replace `in ("manual", "accepted")` with `in ("manual", "accepted", "reviewed")`. Change the module docstring of `tests/test_recipes_graph_roles.py` from `only manual and accepted links count` to `only manual and reviewed (accepted or reviewed) links count`.

- [ ] **Step 8: The linker skill**

In `amemo/packs/core/skills/amemo-link/SKILL.md` replace `for independent review` (description) with `for review in a separate run`, and `Propose the edge for independent review, or return no proposal.` with `Propose the edge for review in a separate run, or return no proposal.` Run `rg -n "for independent review" amemo tests` and confirm no test pins the old wording.

- [ ] **Step 9: Commit, push, check CI**

```bash
git add amemo/sql/0028_keeper_review.sql amemo/maintenance/attest.py amemo/link_review.py amemo/enrichment.py amemo/recipes.py amemo/packs/core/skills/amemo-link/SKILL.md tests/test_link_review_keeper.py tests/test_link_review.py tests/test_enrichment.py tests/test_maintain_acceptance.py tests/test_attest.py tests/test_recipes_graph_roles.py
git commit -m "feat(linking): publish after a separate review run and record whether it was independent"
git push
```

Expected in job `ci / test`: the tests in `tests/test_link_review_keeper.py`, the new tests in `test_attest.py`, `test_enrichment.py` and `test_recipes_graph_roles.py`, and every `strict` test pass. `tests/test_maintain_acceptance.py::test_one_keeper_links_and_reviews_in_two_runs` FAILS until Task 3 (its reviewer is still the default Codex). That failure is the only one expected.

---

## Task 3: The runner treats the keeper as its own reviewer

**Files:**
- Modify: `amemo/maintenance/runs.py` (`set_flags`)
- Modify: `amemo/maintenance/runner.py` (`LABELS`, `REASONS`, `configured`, `publication`, `run_once`)
- Modify: `amemo/maintenance/status.py` (`status`, `synthetic`)
- Modify: `amemo/service/maintenance_http.py` (`KEYS`, validation, `_apply`, `_synthetic_apply`)
- Modify: `amemo/agents/chat.py` (`_agents`)
- Modify: `tests/test_maintenance_runner.py`, `tests/test_maintenance_status.py`, `tests/test_maintenance_http.py`, `tests/test_agent_chat.py`

- [ ] **Step 1: Write the failing tests**

In `tests/test_maintenance_runner.py` add after `SAME_CLI`:

```python
@pytest.fixture
def strict(kb):
    runs.set_flags(kb, independent_review=True)


def test_one_keeper_reviews_in_a_second_run_with_its_own_model(kb):
    out, spawn, _ = go(kb)
    assert out["publication"] == {"enabled": True, "reason": None}
    assert [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    linker, reviewer = spawn.seen
    assert linker["secret"] != reviewer["secret"]
    assert out["executors"]["reviewer"] == {"client": "claude-code", "model": "claude-opus-5-5", "source": "keeper",
                                            "available": True, "reason": None}
    assert "model_unattested" not in out["reasons"]


def test_one_keeper_on_an_unobservable_client_still_reviews(kb):
    out, spawn, _ = go(kb, {"AMEMO_MAINTAIN_LINKER": "codex:gpt-5.5-codex"})
    assert out["publication"]["enabled"] and [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    assert out["result"] == "done" and "model_unattested" not in out["reasons"]


def test_turning_on_checking_by_another_model_uses_the_saved_reviewer_again(kb):
    runs.set_executor(kb, "reviewer", "claude-code:claude-sonnet-5-5")
    out, _, _ = go(kb)
    assert out["executors"]["reviewer"]["model"] == "claude-opus-5-5"
    runs.set_flags(kb, independent_review=True)
    out, _, _ = go(kb)
    assert out["executors"]["reviewer"]["model"] == "claude-sonnet-5-5" and out["publication"]["enabled"]
```

Add the `strict` argument to: `test_default_codex_reviewer_cannot_publish_and_says_why(kb, strict)`, `test_same_model_is_refused_before_any_spawn(kb, strict)`, `test_same_family_is_refused(kb, strict)`, `test_reviewer_without_model_evidence_stays_pending(kb, strict)`, `test_executor_from_database_and_env_overrides_it(kb, strict)`.

In `tests/test_maintenance_status.py` set

```python
FIELDS = {"enabled", "paused", "allow_clarity", "independent_review", "state", "checkpoint", "last_success",
          "last_run", "publication", "executors", "pending", "schedule", "runs"}
```

and in `test_fresh_vault_is_off_with_all_fields` replace the last three asserts with:

```python
    assert s["independent_review"] is False
    assert s["executors"]["reviewer"]["source"] == "keeper"
    assert s["publication"] == {"enabled": True, "reason": None, "label": None}
```

In `tests/test_maintenance_http.py` replace `test_person_configures_reviewer` with:

```python
def test_person_configures_reviewer(client):
    person(client)
    r = client.put(f"{V1}/maintenance", json={"independent_review": True,
                                              "reviewer": "claude-code:claude-sonnet-5-5"}, headers=SAME)
    assert r.status_code == 200 and r.json()["executors"]["reviewer"]["source"] == "settings"
    r = client.put(f"{V1}/maintenance", json={"reviewer": "claude-code:sonnet"}, headers=SAME)
    assert r.status_code == 400 and r.json()["code"] == "model_unpinned"
    r = client.put(f"{V1}/maintenance", json={"reviewer": None}, headers=SAME)
    assert r.json()["executors"]["reviewer"]["source"] == "default"


def test_owner_turns_on_checking_with_another_model(client):
    s = client.get(f"{V1}/maintenance").json()
    assert s["independent_review"] is False and s["executors"]["reviewer"]["source"] == "keeper"
    assert client.put(f"{V1}/maintenance", json={"independent_review": True}).status_code == 403
    person(client)
    s = client.put(f"{V1}/maintenance", headers=SAME, json={"independent_review": True}).json()
    assert s["independent_review"] is True and s["executors"]["reviewer"]["source"] == "default"
    bad = client.put(f"{V1}/maintenance", headers=SAME, json={"independent_review": "yes"})
    assert bad.status_code == 400
```

In `test_every_reason_code_has_an_english_label` add `"run_incomplete", "same_run", "agent_not_connected"` to `codes`.

In `tests/test_agent_chat.py` replace `test_one_connected_codex_can_propose_without_fallback_reviewer` with:

```python
def test_one_connected_codex_also_reviews_in_a_separate_run(client, pg):
    from test_maintenance_runner import go
    start(client)
    out, spawn, _ = go(pg)
    assert out["result"] == "done"
    assert [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    assert out["publication"] == {"enabled": True, "reason": None}
    assert out["executors"]["reviewer"]["source"] == "keeper"
```

- [ ] **Step 2: `runs.set_flags` accepts the new switch**

In `amemo/maintenance/runs.py`, `set_flags`: `allowed = {"enabled", "paused", "allow_clarity", "independent_review"}`.

- [ ] **Step 3: `runner.configured` and `runner.publication`**

In `amemo/maintenance/runner.py` replace `configured` with:

```python
def configured(conn, env, *, executors=None, st: dict | None = None) -> dict[str, Role]:
    """The two roles: environment over the database over the defaults. Unless the owner turned on independent_review,
    the keeper (the linker) also reviews, in its own run (source keeper); an environment reviewer still wins."""
    executors = executors or _executors()
    st = st if st is not None else runs.state(conn)
    out = {}
    for role in ("linker", "reviewer"):
        if env.get(ENV[role], "").strip():
            spec, source = env[ENV[role]].strip(), "env"
        elif role == "reviewer" and not st.get("independent_review"):
            keeper = out["linker"]
            out[role] = Role(role, keeper.client, keeper.model, "keeper", keeper.problem)
            continue
        elif st.get(role):
            spec, source = st[role], "settings"
        elif st.get("explicit_agents"):
            out[role] = Role(role, "", "", "settings", "agent_not_connected")
            continue
        else:
            spec, source = DEFAULTS[role], "default"
        client, _, model = spec.partition(":")
        problem = None
        if client not in SUPPORTED:
            problem = "executor_unsupported"
        else:
            try:
                attest.pin(model, client=client)
            except attest.Unpinned:
                problem = "model_unpinned"
        if problem is None:
            problem = executors.available(client, env=env)
        out[role] = Role(role, client, model, source, problem)
    return out
```

Replace the head of `publication` (signature and the first lines down to and including the `for r in (linker, reviewer):` loop) with:

```python
def publication(roles: dict[str, Role], *, executors=None, independent: bool = True) -> dict:
    """Whether this configuration can publish at all, and the first reason it cannot. independent — the owner's
    independent_review; without it the keeper reviews its own proposals and only the roles' own problems count."""
    executors = executors or _executors()
    observable = getattr(executors, "OBSERVABLE", DEFAULT_OBSERVABLE)
    linker, reviewer = roles["linker"], roles["reviewer"]
    if linker.problem == "agent_not_connected":
        return {"enabled": False, "reason": "agent_not_connected"}
    for r in (linker, reviewer):
        if r.problem in ("executor_unsupported", "executor_incompatible", "model_unpinned"):
            return {"enabled": False, "reason": r.problem}
    if not independent:
        if linker.problem:
            return {"enabled": False, "reason": linker.problem}
        if reviewer.problem:
            return {"enabled": False, "reason": "reviewer_unavailable" if reviewer.problem in (
                "executor_missing", "agent_not_connected") else reviewer.problem}
        return {"enabled": True, "reason": None}
```

Keep the rest of the function (from `if "auth_required" in (linker.problem, reviewer.problem):` on) unchanged.

- [ ] **Step 4: `run_once`**

In `run_once` replace `pub = publication(roles, executors=executors)` with:

```python
        strict = bool(st.get("independent_review"))
        pub = publication(roles, executors=executors, independent=strict)
```

Replace `if out["linker"]["model_source"] != "observed":` with `if strict and out["linker"]["model_source"] != "observed":`, and `elif out["reviewer"]["model_source"] != "observed":` with `elif strict and out["reviewer"]["model_source"] != "observed":`.

- [ ] **Step 5: English labels**

In `LABELS` set `"refused": "The pass did not start: the keeper's connection needs attention.",`. In `REASONS` replace these entries and add the two new ones:

```python
    "agent_not_connected": "Connect the keeper in Settings → Keeper.",
    "same_model": "Checking by another model is on, but both roles use the same model; choose another model.",
    "model_unattested": "Checking by another model needs both models confirmed by their runs (Claude Code or the "
                        "OpenAI API). Proposals wait.",
    "executor_unsupported": "Choose an agent from the list in Settings → Keeper.",
    "reviewer_unavailable": "The check did not run; proposals wait for the next pass.",
    "run_incomplete": "A run did not finish; proposals wait for the next pass.",
    "same_run": "A proposal is checked in a separate run; it waits for the next pass.",
```

Update the module docstring sentence `Staged verdicts are applied only when both runs are sealed with independent observed models, so a missing, mismatched, same or unknown model, an interrupted or expired run all leave proposals unpublished.` to `Staged verdicts are applied only when both runs are sealed (link_review.gate): an interrupted or expired run, or one run used twice, leaves proposals unpublished; with the owner's independent_review a missing, mismatched, same or unknown model does too.`

- [ ] **Step 6: Status**

In `amemo/maintenance/status.py` delete `UNSUPPORTED`. In `status()` add `"independent_review": st["independent_review"],` after `"allow_clarity"`, pass `independent=bool(st["independent_review"])` to `runner.publication`, and delete the `"unsupported_executors"` entry. Update the module docstring field list: replace `runs (last ten, newest first, no secrets), unsupported_executors` with `runs (last ten, newest first, no secrets), independent_review`. In `synthetic()`:

```python
    executors = {"linker": {"client": "claude-code", "model": "claude-opus-5-5", "source": "default",
                            "available": True, "reason": None},
                 "reviewer": {"client": "claude-code", "model": "claude-opus-5-5", "source": "keeper",
                              "available": True, "reason": None}}
    pub = {"enabled": True, "reason": None}
    out = {"allow_clarity": False, "independent_review": kind == "waiting", "enabled": kind != "off",
           "paused": kind == "paused", "state": kind if kind in ("off", "running", "paused") else "idle",
           "checkpoint": None, "last_success": None, "last_run": None, "executors": executors, "pending": {},
           "schedule": {"installed": kind != "off", "name": schedule.NAME, "platform": "systemd", "error": None},
           "runs": []}
```

The `waiting` branch keeps setting the Codex reviewer and `model_unattested`; also set `executors["reviewer"]["source"] = "default"` there (it already does through the dict it assigns).

- [ ] **Step 7: HTTP**

In `amemo/service/maintenance_http.py`:

```python
KEYS = {"enabled", "paused", "allow_clarity", "independent_review", "linker", "reviewer"}
```

In `put_maintenance` replace `{"allow_clarity", "linker", "reviewer"} & body.keys()` with `{"allow_clarity", "independent_review", "linker", "reviewer"} & body.keys()` and the error text with `"only the vault owner changes agent connections, checking by another model or the wording-edit permission"`. Replace the boolean loop key tuple with `("enabled", "paused", "allow_clarity", "independent_review")`. In `_apply` add after the `allow_clarity` branch:

```python
        if "independent_review" in body:
            runs.set_flags(conn, independent_review=body["independent_review"])
```

In `_synthetic_apply` change the first loop tuple to `("enabled", "paused", "allow_clarity", "independent_review")`. Update the module docstring: `chooses the executors or starts a pass` → `chooses the agents, turns checking by another model on or off, or starts a pass`.

- [ ] **Step 8: Chat connections report the keeper as reviewer**

In `amemo/agents/chat.py` replace `_agents` with:

```python
def _agents(conn, env, state):
    roles = runner.configured(conn, env, st=state)
    linker = bool(state["linker"] or env.get(runner.ENV["linker"], "").strip())
    def connected(k):
        if roles[k].source == "keeper":
            return linker
        return bool(state[k] or env.get(runner.ENV[k], "").strip())
    return [dict(slot=k, connected=connected(k), **roles[k].to_json()) for k in SLOTS]
```

- [ ] **Step 9: Commit, push, check CI**

```bash
git add amemo/maintenance/runs.py amemo/maintenance/runner.py amemo/maintenance/status.py amemo/service/maintenance_http.py amemo/agents/chat.py tests/test_maintenance_runner.py tests/test_maintenance_status.py tests/test_maintenance_http.py tests/test_agent_chat.py
git commit -m "feat(maintenance): let the keeper review its own proposals unless checking by another model is on"
git push
```

Expected in job `ci / test`: all tests pass, including `test_maintain_acceptance.py::test_one_keeper_links_and_reviews_in_two_runs` from Task 2. `tests/test_service_contract.py` FAILS on `independent_review` and the missing `unsupported_executors` until Task 7 updates the contract. Tasks 3–7 are meant to land as one PR, so the contract task follows directly.

---

## Task 4: Remove the Cowork and cloud notes from the service

**Files:**
- Modify: `amemo/maintenance/executors.py` (delete `UNSUPPORTED`)
- Modify: `tests/test_maintenance_status.py` (the `unsupported_executors` assert was already removed in Task 3)
- Modify: `web/src/features/maintenance/synthetic.json` (regenerated)

- [ ] **Step 1:** Delete the `UNSUPPORTED = {...}` dict (two lines) from `amemo/maintenance/executors.py`. Run `rg -n "UNSUPPORTED|claude-code-cloud" amemo` and expect no matches. `tests/test_executors.py:87` (`available("cowork") == "executor_unsupported"`) stays: `cowork` is still not a background client. That is an API answer, not a UI note.

- [ ] **Step 2: Regenerate the UI snapshot of the synthetic statuses.** This is a data dump, not a test run:

```bash
python -c "import json; from amemo.maintenance import status; print(json.dumps({k: status.synthetic(k) for k in status.SYNTHETIC}, indent=2, ensure_ascii=False))" > web/src/features/maintenance/synthetic.json
```

Then confirm `rg -n "cowork|unsupported" web/src/features/maintenance/synthetic.json` prints nothing.

- [ ] **Step 3: Commit and push**

```bash
git add amemo/maintenance/executors.py web/src/features/maintenance/synthetic.json
git commit -m "refactor(maintenance): drop the notes about Cowork and cloud tasks"
git push
```

Expected: job `ci / test` as after Task 3. Job `web / web` fails on typecheck (`unsupported_executors` is still read in `MaintenanceSection.tsx`) until Tasks 7 and 10.

---

## Task 5: Provider registry: detection, sign-in state, model lists

**Files:**
- Create: `amemo/agents/providers.py`
- Create: `tests/test_agent_providers.py`

- [ ] **Step 1: Write the failing tests**

Create `tests/test_agent_providers.py`:

```python
"""Agent providers (plan 2026-12-08-amemo-keeper-agents, Task 5): which CLIs are installed, sign-in state, model
lists from the provider, and the exact ID saved for a Claude alias. Fake CLIs only; no real client starts."""
import json  # noqa: F401  (used inside the fake CLIs' source)
import os
import sys

import pytest

from amemo.agents import providers

pytestmark = pytest.mark.skipif(os.name == "nt", reason="POSIX fake executables")


def tool(bin_, name, body):
    """A fake CLI: `args` are its arguments; it may print and sys.exit like the real one."""
    exe = bin_ / name
    exe.write_text(f"#!{sys.executable}\nimport json, sys\nargs = sys.argv[1:]\n" + body, encoding="utf-8")
    exe.chmod(0o755)


@pytest.fixture(autouse=True)
def fresh():
    providers.reset()


def env_for(tmp_path, **extra):
    return {"PATH": str(tmp_path), "HOME": str(tmp_path), **extra}


def listed(tmp_path, **extra):
    return {p["id"]: p for p in providers.listing(env_for(tmp_path, **extra))["providers"]}


def test_nothing_installed_lists_the_main_providers_as_missing(tmp_path):
    out = providers.listing(env_for(tmp_path))["providers"]
    assert [p["id"] for p in out] == ["claude", "chatgpt", "openai", "opencode"]
    assert [p["name"] for p in out] == ["Claude", "ChatGPT", "OpenAI API", "OpenCode"]
    assert all(not p["installed"] and p["account"] == {"state": "missing", "label": None} for p in out)


def test_claude_account_comes_from_auth_status(tmp_path):
    tool(tmp_path, "claude", "assert args == ['auth', 'status']\n"
                             "print(json.dumps({'loggedIn': True, 'authMethod': 'claude.ai', "
                             "'email': 'ann@example.com'}))\n")
    claude = listed(tmp_path)["claude"]
    assert claude["installed"] and claude["client"] == "claude-code"
    assert claude["account"] == {"state": "signed_in", "label": "ann@example.com"}


def test_claude_signed_out_and_api_key_states(tmp_path):
    tool(tmp_path, "claude", "print(json.dumps({'loggedIn': False, 'authMethod': 'none'}))\nsys.exit(1)\n")
    assert listed(tmp_path)["claude"]["account"] == {"state": "signed_out", "label": None}
    providers.reset()
    tool(tmp_path, "claude", "print(json.dumps({'loggedIn': True, 'authMethod': 'api_key'}))\n")
    assert listed(tmp_path)["claude"]["account"] == {"state": "api_key", "label": None}


def test_claude_models_are_aliases_without_an_api_key_and_no_prompt_is_sent(tmp_path):
    tool(tmp_path, "claude", "sys.exit(3)\n")
    out = providers.models("claude", env_for(tmp_path))
    assert out["source"] == "aliases" and [m["id"] for m in out["models"]] == ["opus", "sonnet", "haiku"]
    assert not any(m["exact"] for m in out["models"])


def test_claude_models_come_from_the_api_with_a_key(tmp_path, monkeypatch):
    tool(tmp_path, "claude", "sys.exit(3)\n")
    seen = {}

    def fake(url, headers):
        seen.update(url=url, headers=headers)
        return {"data": [{"id": "claude-opus-5-5", "display_name": "Claude Opus 5.5"},
                         {"id": "claude-haiku-5-5", "display_name": "Claude Haiku 5.5"}], "has_more": False}
    monkeypatch.setattr(providers, "_http_json", fake)
    out = providers.models("claude", env_for(tmp_path, ANTHROPIC_API_KEY="k"))
    assert out["source"] == "api"
    assert out["models"][0] == {"id": "claude-opus-5-5", "label": "Claude Opus 5.5", "exact": True}
    assert seen["url"].startswith("https://api.anthropic.com/v1/models") and seen["headers"]["x-api-key"] == "k"


def test_chatgpt_lists_the_accounts_codex_models(tmp_path):
    tool(tmp_path, "codex", "if args == ['login', 'status']:\n"
                            "    print('Logged in using ChatGPT', file=sys.stderr)\n"
                            "    sys.exit(0)\n"
                            "assert args == ['debug', 'models']\n"
                            "print(json.dumps({'models': [\n"
                            "    {'slug': 'gpt-5.6-luna', 'display_name': 'GPT-5.6 Luna', 'visibility': 'list'},\n"
                            "    {'slug': 'gpt-5.5-old', 'display_name': 'Old', 'visibility': 'hide'},\n"
                            "    {'slug': 'codex-auto', 'display_name': 'Auto', 'visibility': 'list'}]}))\n")
    assert listed(tmp_path)["chatgpt"]["account"] == {"state": "signed_in", "label": None}
    assert providers.models("chatgpt", env_for(tmp_path)) == {
        "provider": "chatgpt", "source": "cli",
        "models": [{"id": "gpt-5.6-luna", "label": "GPT-5.6 Luna", "exact": True}]}


def test_a_failing_model_list_is_an_error_not_an_empty_list(tmp_path):
    tool(tmp_path, "codex", "sys.exit(2)\n")
    with pytest.raises(providers.ProviderError) as e:
        providers.models("chatgpt", env_for(tmp_path))
    assert (e.value.status, e.value.code) == (503, "models_unavailable")


def test_openai_api_needs_a_key_and_lists_text_models(tmp_path, monkeypatch):
    tool(tmp_path, "codex", "sys.exit(1)\n")
    with pytest.raises(providers.ProviderError) as e:
        providers.models("openai", env_for(tmp_path))
    assert (e.value.status, e.value.code) == (409, "auth_required")
    ids = ("gpt-5.4-2026-03-05", "gpt-4o-realtime-preview-2025-06-03", "text-embedding-3-large",
           "o4-mini-2025-04-16", "dall-e-3")
    monkeypatch.setattr(providers, "_http_json", lambda url, headers: {"data": [{"id": i} for i in ids]})
    out = providers.models("openai", env_for(tmp_path, OPENAI_API_KEY="k"))
    assert [m["id"] for m in out["models"]] == ["gpt-5.4-2026-03-05", "o4-mini-2025-04-16"]
    assert listed(tmp_path, OPENAI_API_KEY="k")["openai"]["account"]["state"] == "api_key"


def test_opencode_keeps_exact_provider_model_lines(tmp_path):
    tool(tmp_path, "opencode", "assert args == ['models']\n"
                               "print('anthropic/claude-opus-5-5\\nopenai/gpt-5.4\\nopenai/gpt-latest\\nnot a model')\n")
    out = providers.models("opencode", env_for(tmp_path))
    assert [m["id"] for m in out["models"]] == ["anthropic/claude-opus-5-5", "openai/gpt-5.4"]
    assert listed(tmp_path)["opencode"]["account"]["state"] == "signed_in"


def test_model_lists_are_cached_until_refresh(tmp_path):
    counter = tmp_path / "calls"
    tool(tmp_path, "opencode", f"open({str(counter)!r}, 'a').write('x')\nprint('openai/gpt-5.4')\n")
    providers.models("opencode", env_for(tmp_path))
    providers.models("opencode", env_for(tmp_path))
    assert counter.read_text() == "x"
    providers.models("opencode", env_for(tmp_path), refresh=True)
    assert counter.read_text() == "xx"


def test_unknown_or_unlisted_provider_is_not_found(tmp_path):
    for name in ("nope", "antigravity"):
        with pytest.raises(providers.ProviderError) as e:
            providers.models(name, env_for(tmp_path))
        assert (e.value.status, e.value.code) == (404, "not_found")


def test_antigravity_is_listed_only_with_a_supported_isolating_cli(tmp_path, monkeypatch):
    tool(tmp_path, "agy", "print('Usage: agy --print --model --output-format --mcp-config --allowed-tools')\n")
    assert "antigravity" not in listed(tmp_path)          # amemo has no executor for agy yet
    monkeypatch.setattr(providers.executors, "SUPPORTED", (*providers.executors.SUPPORTED, "antigravity"))
    providers.reset()
    assert listed(tmp_path)["antigravity"]["name"] == "Antigravity"
    tool(tmp_path, "agy", "print('Usage: agy -p --model --output-format --sandbox')\n")   # today's agy
    providers.reset()
    assert "antigravity" not in listed(tmp_path)


def test_a_claude_alias_is_saved_as_the_exact_model_one_minimal_run_reports(tmp_path):
    tool(tmp_path, "claude", "assert args[args.index('--model') + 1] == 'opus' and args[args.index('--tools') + 1] == ''\n"
                             "assert '-p' in args and sys.stdin.read()\n"
                             "print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False,\n"
                             "    'modelUsage': {'claude-opus-5-5': {'canonicalModel': 'claude-opus-5-5'}}}))\n")
    assert providers.exact("claude-code", "opus", env_for(tmp_path)) == "claude-opus-5-5"
    assert providers.exact("claude-code", "claude-sonnet-5-5", env_for(tmp_path)) == "claude-sonnet-5-5"
    assert providers.exact("codex", "gpt-5.6-luna", env_for(tmp_path)) == "gpt-5.6-luna"


def test_an_alias_that_names_two_models_is_refused(tmp_path):
    tool(tmp_path, "claude", "sys.stdin.read()\n"
                             "print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False,\n"
                             "    'modelUsage': {'claude-opus-5-5': {'canonicalModel': 'claude-opus-5-5'},\n"
                             "                   'claude-opus-5-6': {'canonicalModel': 'claude-opus-5-6'}}}))\n")
    with pytest.raises(providers.ProviderError) as e:
        providers.exact("claude-code", "opus", env_for(tmp_path))
    assert (e.value.status, e.value.code) == (503, "model_unresolved")
```

- [ ] **Step 2: Write the registry**

Create `amemo/agents/providers.py`:

```python
"""Agent providers for the keeper, like Orca's Settings → Agents (plan 2026-12-08-amemo-keeper-agents, Task 5):
which CLIs are installed, whether the owner is signed in, and which models the connected account offers.

Every probe is bounded and sends no prompt, except exact(): saving a Claude alias runs one minimal turn to read the
exact ID from modelUsage. Model IDs come from the provider, never from free text. Checked 2026-12-08:
* Claude Code — `claude auth status` (JSON, exit 1 when signed out). There is no model listing command, and
  `claude models` is taken as a prompt. With ANTHROPIC_API_KEY: GET /v1/models; otherwise the aliases.
* Codex — `codex login status` (text on stdout or stderr), `codex debug models` (JSON catalogue of the account).
* OpenAI API — GET /v1/models with OPENAI_API_KEY (the codex-api client).
* OpenCode — `opencode models`: one provider/model per line.
* Antigravity — `agy` has no flag to pass an MCP config, restrict tools or ignore user settings. It is listed only
  when amemo has an executor for it and `agy help` names every flag in help_flags.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass

from ..maintenance import attest, executors

TIMEOUT = 15
TTL = 600                                     # seconds a model list or an account state is reused
ALIASES = (("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku"))
OPENAI_TEXT = re.compile(r"^(?:gpt-|o[0-9])")
OPENAI_SKIP = ("audio", "realtime", "tts", "transcribe", "image", "search", "embedding", "moderation")


class ProviderError(ValueError):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code = status, code


@dataclass(frozen=True)
class Provider:
    id: str
    name: str
    client: str                            # executors client
    executable: str
    always: bool = True                    # listed even when not installed
    help_flags: tuple[str, ...] = ()       # otherwise listed only when `<executable> help` names all of them


REGISTRY = (
    Provider("claude", "Claude", "claude-code", "claude"),
    Provider("chatgpt", "ChatGPT", "codex", "codex"),
    Provider("openai", "OpenAI API", "codex-api", "codex"),
    Provider("opencode", "OpenCode", "opencode", "opencode"),
    Provider("antigravity", "Antigravity", "antigravity", "agy", always=False,
             help_flags=("--print", "--model", "--output-format", "--mcp-config", "--allowed-tools")),
)
BY_ID = {p.id: p for p in REGISTRY}
_cache: dict = {}


def reset() -> None:
    """Forget cached accounts, help texts and model lists (tests; the next read probes again)."""
    _cache.clear()


def _cached(key, refresh: bool, make):
    hit = _cache.get(key)
    if hit and not refresh and time.monotonic() - hit[0] < TTL:
        return hit[1]
    value = make()
    _cache[key] = (time.monotonic(), value)
    return value


def _which(p: Provider, env) -> str | None:
    return shutil.which(p.executable, path=env.get("PATH") or None)


def _probe(p: Provider, args: list[str], env) -> tuple[int | None, str, str]:
    """(exit code, stdout, stdout + stderr) of one prompt-free CLI call in an empty folder; None when it could not
    start or timed out."""
    from .chat import _client_env

    with tempfile.TemporaryDirectory(prefix="amemo-probe-") as tmp:
        try:
            res = subprocess.run([p.executable, *args], env=_client_env(env, p.client), cwd=tmp,
                                 stdin=subprocess.DEVNULL, capture_output=True, timeout=TIMEOUT)
        except (OSError, subprocess.SubprocessError):
            return None, "", ""
    out = res.stdout.decode("utf-8", "replace")
    return res.returncode, out, out + "\n" + res.stderr.decode("utf-8", "replace")


def _http_json(url: str, headers: dict) -> dict:
    request = urllib.request.Request(url, headers={**headers, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as res:
            return json.loads(res.read(8 * 1024 * 1024))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise ProviderError(409, "auth_required", "the provider refused the API key") from None
        raise ProviderError(503, "models_unavailable", f"the provider answered {e.code}") from None
    except (OSError, ValueError):
        raise ProviderError(503, "models_unavailable", "the provider did not answer") from None


def _listed(p: Provider, env) -> bool:
    if p.client not in executors.SUPPORTED:
        return False
    if p.always:
        return True
    if _which(p, env) is None:
        return False
    code, _out, text = _cached(("help", p.id), False, lambda: _probe(p, ["help"], env))
    return code == 0 and all(flag in text for flag in p.help_flags)


def _account(p: Provider, env) -> dict:
    if _which(p, env) is None:
        return {"state": "missing", "label": None}
    if p.client == "codex-api":
        return {"state": "api_key" if env.get("OPENAI_API_KEY", "").strip() else "signed_out", "label": None}
    if p.client == "claude-code":
        code, out, _ = _probe(p, ["auth", "status"], env)
        try:
            data = json.loads(out)
        except ValueError:
            return {"state": "unknown" if code == 0 else "signed_out", "label": None}
        if code != 0 or not isinstance(data, dict) or not data.get("loggedIn"):
            return {"state": "signed_out", "label": None}
        if data.get("authMethod") in ("api_key", "api_key_helper"):
            return {"state": "api_key", "label": None}
        label = data.get("email") or data.get("orgName")
        return {"state": "signed_in", "label": label if isinstance(label, str) else None}
    if p.client == "codex":
        code, _, text = _probe(p, ["login", "status"], env)
        if code == 0 and "Logged in using ChatGPT" in text:
            return {"state": "signed_in", "label": None}
        if code == 0 and "Logged in using an API key" in text:
            return {"state": "api_key", "label": None}
        return {"state": "signed_out", "label": None}
    if p.client == "opencode":
        try:
            return {"state": "signed_in" if _opencode(p, env)["models"] else "signed_out", "label": None}
        except ProviderError:
            return {"state": "signed_out", "label": None}
    return {"state": "unknown", "label": None}


def listing(env, *, refresh: bool = False) -> dict:
    """{providers: [AgentProvider]} in registry order. Account states are cached for TTL seconds."""
    out = []
    for p in REGISTRY:
        if not _listed(p, env):
            continue
        out.append({"id": p.id, "name": p.name, "client": p.client, "installed": _which(p, env) is not None,
                    "account": _cached(("account", p.id), refresh, lambda p=p: _account(p, env))})
    return {"providers": out}


def _exact(model_id: str, client: str) -> bool:
    try:
        attest.pin(model_id, client=client)
    except attest.Unpinned:
        return False
    return True


def _claude(p: Provider, env) -> dict:
    key = env.get("ANTHROPIC_API_KEY", "").strip()
    if not key:
        return {"source": "aliases", "models": [{"id": a, "label": label, "exact": False} for a, label in ALIASES]}
    data = _http_json("https://api.anthropic.com/v1/models?limit=1000",
                      {"x-api-key": key, "anthropic-version": "2023-06-01"})
    models = [{"id": m["id"], "label": m.get("display_name") or m["id"], "exact": True}
              for m in data.get("data", []) if isinstance(m, dict) and _exact(m.get("id"), "claude-code")]
    return {"source": "api", "models": models}


def _codex(p: Provider, env) -> dict:
    code, out, _ = _probe(p, ["debug", "models"], env)
    try:
        catalogue = json.loads(out)["models"] if code == 0 else None
    except (ValueError, KeyError, TypeError):
        catalogue = None
    if not isinstance(catalogue, list):
        raise ProviderError(503, "models_unavailable", "Codex did not list its models")
    models = [{"id": m["slug"], "label": m.get("display_name") or m["slug"], "exact": True}
              for m in catalogue if isinstance(m, dict) and m.get("visibility", "list") == "list"
              and _exact(m.get("slug"), "codex")]
    return {"source": "cli", "models": models}


def _openai(p: Provider, env) -> dict:
    key = env.get("OPENAI_API_KEY", "").strip()
    if not key:
        raise ProviderError(409, "auth_required", "set OPENAI_API_KEY for the amemo service")
    data = _http_json("https://api.openai.com/v1/models", {"Authorization": "Bearer " + key})
    ids = sorted(m["id"] for m in data.get("data", []) if isinstance(m, dict) and isinstance(m.get("id"), str)
                 and OPENAI_TEXT.match(m["id"]) and not any(s in m["id"] for s in OPENAI_SKIP)
                 and _exact(m["id"], "codex-api"))
    return {"source": "api", "models": [{"id": i, "label": i, "exact": True} for i in ids]}


def _opencode(p: Provider, env) -> dict:
    code, out, _ = _probe(p, ["models"], env)
    if code != 0:
        raise ProviderError(503, "models_unavailable", "OpenCode did not list its models")
    ids = [line.strip() for line in out.splitlines() if _exact(line.strip(), "opencode")]
    return {"source": "cli", "models": [{"id": i, "label": i, "exact": True} for i in ids]}


LISTERS = {"claude-code": _claude, "codex": _codex, "codex-api": _openai, "opencode": _opencode}


def models(provider_id: str, env, *, refresh: bool = False) -> dict:
    """ProviderModels of one listed, installed provider; cached for TTL seconds unless refresh."""
    p = BY_ID.get(provider_id)
    if p is None or p.client not in LISTERS or not _listed(p, env):
        raise ProviderError(404, "not_found", "unknown agent provider")
    if _which(p, env) is None:
        raise ProviderError(409, "executor_missing", f"{p.name} is not installed on the service computer")
    return _cached(("models", p.id), refresh, lambda: {"provider": p.id, **LISTERS[p.client](p, env)})


def exact(client: str, model: str, env) -> str:
    """The model ID to store. Provider IDs are exact already. A Claude alias (opus, sonnet, haiku) becomes the exact
    ID that one minimal headless turn reports in modelUsage; anything else is refused."""
    if client != "claude-code" or model not in dict(ALIASES):
        return model
    from .chat import _client_env

    cmd = ["claude", "-p", "--model", model, "--output-format", "json", "--no-session-persistence",
           "--disable-slash-commands", "--setting-sources", "", "--strict-mcp-config",
           "--mcp-config", '{"mcpServers":{}}', "--tools", ""]
    with tempfile.TemporaryDirectory(prefix="amemo-alias-") as tmp:
        res = executors.spawn(cmd, env=_client_env(env, client), timeout=60, cwd=tmp,
                              input_text="Reply with the single word OK.")
    if res.state != "done":
        raise ProviderError(503, res.reason or "client_error", "Claude Code could not run the chosen model")
    try:
        usage = json.loads(res.stdout)["modelUsage"]
    except (ValueError, KeyError, TypeError):
        usage = None
    names = [m for m, info in (usage or {}).items()
             if isinstance(info, dict) and info.get("canonicalModel") == m and model in m and _exact(m, client)]
    if len(names) != 1:
        raise ProviderError(503, "model_unresolved", f"the alias {model} did not name one exact model")
    return names[0]
```

- [ ] **Step 3: Commit, push, check CI**

```bash
git add amemo/agents/providers.py tests/test_agent_providers.py
git commit -m "feat(agents): add a provider registry with sign-in state and model lists from each provider"
git push
```

Expected in job `ci / test`: `tests/test_agent_providers.py` passes. `tests/test_service_contract.py` keeps failing until Task 7, as after Task 3.

---

## Task 6: Provider routes and alias resolution in the service

**Files:**
- Modify: `amemo/agents/chat.py` (`connections`, new `resolve`; import `providers`)
- Modify: `amemo/service/http_chat.py` (PUT resolves the profile first; two new routes)
- Modify: `tests/test_agent_chat.py`

- [ ] **Step 1: Write the failing test** (append to `tests/test_agent_chat.py`)

```python
@pytest.mark.skipif(os.name == "nt", reason="POSIX fake executables")
def test_owner_reads_providers_and_models_and_saves_a_listed_model(serve, tmp_path, monkeypatch):
    from test_agent_providers import tool
    from amemo.agents import providers

    providers.reset()
    tool(tmp_path, "codex", "if args == ['login', 'status']:\n    print('Logged in using ChatGPT')\n    sys.exit(0)\n"
                            "print(json.dumps({'models': [{'slug': 'gpt-5.6-luna', 'display_name': 'GPT-5.6 Luna',"
                            " 'visibility': 'list'}]}))\n")
    monkeypatch.setenv("PATH", str(tmp_path))
    c = serve()
    assert c.get(V1 + "/chat/providers").status_code == 403
    assert c.get(V1 + "/session", headers=SAME).json()["owner"]
    states = {p["id"]: p["account"]["state"] for p in c.get(V1 + "/chat/providers").json()["providers"]}
    assert states == {"claude": "missing", "chatgpt": "signed_in", "openai": "signed_out", "opencode": "missing"}
    models = c.get(V1 + "/chat/providers/chatgpt/models").json()
    assert models == {"provider": "chatgpt", "source": "cli",
                      "models": [{"id": "gpt-5.6-luna", "label": "GPT-5.6 Luna", "exact": True}]}
    assert c.get(V1 + "/chat/providers/antigravity/models").status_code == 404
    missing = c.get(V1 + "/chat/providers/claude/models")
    assert missing.status_code == 409 and missing.json()["code"] == "executor_missing"
    saved = c.put(AGENTS, json={"slot": "linker", "profile": "codex:gpt-5.6-luna"}).json()
    assert saved["agents"][0]["model"] == "gpt-5.6-luna" and saved["agents"][0]["connected"]
    assert "clients" not in saved and saved["independent_review"] is False
    assert saved["agents"][1]["source"] == "keeper" and saved["agents"][1]["connected"]
```

- [ ] **Step 2: `chat.connections` and `chat.resolve`**

In `amemo/agents/chat.py` change the import line to `from . import grouping, providers`. Replace the `return {...}` of `connections` with:

```python
    return {
        "activity": _activity(conn, keeper, state, interactive),
        "enabled": state["enabled"], "paused": state["paused"],
        "independent_review": state["independent_review"],
        "agents": agents,
    }
```

Add after `connections`:

```python
def resolve(spec, env):
    """client:model with a Claude alias replaced by the exact ID one minimal run reports (providers.exact). Anything
    else passes through to configure(), which validates it."""
    if not isinstance(spec, str) or ":" not in spec:
        return spec
    client, _, model = spec.partition(":")
    if client not in executors.SUPPORTED:
        return spec
    try:
        return client + ":" + providers.exact(client, model, env)
    except providers.ProviderError as e:
        raise ChatError(e.status, e.code, str(e)) from e
```

In `configure`, change the message of the `bad_request` error to `"expected client:model from the provider's list, or null"`, and of `model_unpinned` to `"choose a model from the provider's list"`.

- [ ] **Step 3: Routes**

In `amemo/service/http_chat.py` add `from starlette.concurrency import run_in_threadpool` and change `from ..agents import chat` to `from ..agents import chat, providers`. In `agents()`, change the first line of `change(conn)` so that the alias is resolved before the transaction:

```python
    def change(conn):
        profile = chat.resolve(body["profile"], env)
        with conn.transaction():
            chat.configure(conn, body["slot"], profile, env)
```

(the rest of `change` is unchanged). Add before `ROUTES`:

```python
async def provider_list(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    return JSONResponse(await run_in_threadpool(lambda: providers.listing(os.environ, refresh=refresh)))


async def provider_models(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    name = request.path_params["provider"]
    try:
        out = await run_in_threadpool(lambda: providers.models(name, os.environ, refresh=refresh))
    except providers.ProviderError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(out)
```

and extend `ROUTES`:

```python
ROUTES = [Route(API + "/chat/agents", agents, methods=["GET", "PUT"]),
          Route(API + "/chat/providers", provider_list, methods=["GET"]),
          Route(API + "/chat/providers/{provider}/models", provider_models, methods=["GET"]),
          Route(API + "/chat/conversations/{slot}", conversation, methods=["GET", "POST", "DELETE"]),
          Route(API + "/chat/conversations/{slot}/turns/{turn_id:uuid}/apply", apply_grouping, methods=["POST"])]
```

- [ ] **Step 4: Commit, push, check CI**

```bash
git add amemo/agents/chat.py amemo/service/http_chat.py tests/test_agent_chat.py
git commit -m "feat(service): serve agent providers and their models, and save a Claude alias as its exact model"
git push
```

Expected in job `ci / test`: the new test passes. `tests/test_service_contract.py` fails on the two undeclared paths and the changed schemas until Task 7.

---

## Task 7: HTTP contract and generated types

**Files:**
- Modify: `docs/api/http-v1.openapi.yaml`
- Copy: `amemo/service/http-v1.openapi.yaml` (byte-for-byte copy)
- Regenerate: `web/src/api/schema.d.ts`

- [ ] **Step 1: Paths.** After the `/chat/agents` path add:

```yaml
  /chat/providers:
    get:
      operationId: getAgentProviders
      summary: Agent providers with installation and sign-in state; only the signed-in vault owner.
      parameters:
        - { name: refresh, in: query, required: false, schema: { type: boolean, default: false } }
      responses:
        "200": { description: Providers, content: { application/json: { schema: { $ref: "#/components/schemas/AgentProviders" } } } }
        default: { $ref: "#/components/responses/Problem" }

  /chat/providers/{provider}/models:
    parameters:
      - { name: provider, in: path, required: true, schema: { type: string } }
    get:
      operationId: getProviderModels
      summary: Models the connected provider offers; only the signed-in vault owner.
      description: 404 not_found — the provider is not listed; 409 executor_missing or auth_required; 503 models_unavailable.
      parameters:
        - { name: refresh, in: query, required: false, schema: { type: boolean, default: false } }
      responses:
        "200": { description: Models, content: { application/json: { schema: { $ref: "#/components/schemas/ProviderModels" } } } }
        default: { $ref: "#/components/responses/Problem" }
```

In `/chat/agents` `get.summary` write `Read the keeper, the optional second model, and live keeper activity.`; `put.summary` `Choose the keeper or, with checking by another model on, the second model.`; `put.description` `Only the signed-in vault owner. The model comes from GET /chat/providers/{provider}/models. A Claude alias (claude-code:opus) is stored as the exact ID one minimal run reports; 503 model_unresolved when it does not name one model.`; `profile.description` `client:model from the provider's list, or null to disconnect`.

In `PUT /maintenance` add the body property `independent_review: { type: boolean, description: "«Проверять другой моделью». Off: the keeper reviews its own proposals in a separate run. On: publication needs two different observed models. Owner only." }`, and in its `description` replace `The owner chooses the agents and wording-edit permission.` with `The owner chooses the agents, checking by another model and the wording-edit permission.`

- [ ] **Step 2: Schemas.** Add next to `ChatAgents`:

```yaml
    AgentProvider:
      type: object
      required: [id, name, client, installed, account]
      properties:
        id: { type: string, description: "claude | chatgpt | openai | opencode | antigravity" }
        name: { type: string }
        client: { type: string, description: "Executor client: claude-code | codex | codex-api | opencode" }
        installed: { type: boolean }
        account:
          type: object
          required: [state, label]
          properties:
            state: { type: string, enum: [signed_in, api_key, signed_out, missing, unknown] }
            label: { type: [string, "null"], description: "Account e-mail or organization when the CLI reports it" }
    AgentProviders:
      type: object
      required: [providers]
      properties:
        providers: { type: array, items: { $ref: "#/components/schemas/AgentProvider" } }
    ProviderModels:
      type: object
      required: [provider, source, models]
      properties:
        provider: { type: string }
        source: { type: string, enum: [cli, api, aliases] }
        models:
          type: array
          items:
            type: object
            required: [id, label, exact]
            properties:
              id: { type: string }
              label: { type: string }
              exact: { type: boolean, description: "false — an alias; saving it stores the exact ID one minimal run reports" }
```

In `ChatAgents` set `required: [agents, enabled, paused, independent_review, activity]`, delete the `clients` property and add `independent_review: { type: boolean }`.

In `MaintenanceExecutor.source` set `enum: [env, settings, default, keeper]` with `description: "keeper — the keeper reviews its own proposals (checking by another model is off)"`.

In `MaintenanceStatus` set `required: [enabled, paused, independent_review, state, checkpoint, last_success, last_run, publication, executors, pending, schedule, runs]`, add `independent_review: { type: boolean, description: "«Проверять другой моделью»; off by default" }`, and delete `unsupported_executors`. In `publication.reason.description` prepend `agent_not_connected | ` and append ` (same_model and model_unattested only with independent_review on)`.

In `LinkView.review_class` set:

```yaml
        review_class:
          type: string
          enum: [manual, accepted, reviewed, unknown]
          description: "manual — a person's link; accepted — published after a review in a separate run on a different observed model (and every decision before 0028); reviewed — published after a review in a separate run on the same or an unconfirmed model; unknown — any other machine link (legacy or imported, no review record)."
```

- [ ] **Step 3: Copy and regenerate.** These are file generators, not tests:

```bash
cp docs/api/http-v1.openapi.yaml amemo/service/http-v1.openapi.yaml
cd web && npm run api:types && cd ..
```

- [ ] **Step 4: Commit, push, check CI**

```bash
git add docs/api/http-v1.openapi.yaml amemo/service/http-v1.openapi.yaml web/src/api/schema.d.ts
git commit -m "feat(api): describe agent providers, checking by another model and the reviewed link class"
git push
```

Expected: job `ci / test` is fully green, including `tests/test_service_contract.py` and `tests/test_service_read.py`. In job `web / web`, the redocly lint and `api:check` pass; `typecheck` fails (`AgentSettings.tsx` reads `clients`, `MaintenanceSection.tsx` reads `unsupported_executors`) until Task 11.

---

## Task 8: Web data layer: providers, mocks, provider names

**Files:**
- Create: `web/src/features/keeper/api.ts`
- Modify: `web/src/features/chat/api.ts` (`clientNames`)
- Modify: `web/src/features/maintenance/api.ts` (`MaintenanceChange`)
- Modify: `web/src/mocks/handlers-chat.ts`

- [ ] **Step 1: `web/src/features/keeper/api.ts`**

```ts
// Провайдеры агентов Хранителя: GET /chat/providers и GET /chat/providers/{provider}/models
// (amemo/agents/providers.py). Модели берутся у подключённого провайдера; своего списка моделей здесь нет.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type Provider = components["schemas"]["AgentProvider"];
export type ProviderModels = components["schemas"]["ProviderModels"];
export const PROVIDERS_KEY = ["chat-providers"] as const;
const modelsKey = (provider: string) => ["chat-models", provider] as const;

/** Провайдер готов отдать модели: установлен и вход выполнен (или задан ключ). */
export const ready = (p: Provider | undefined) =>
  !!p && p.installed && (p.account.state === "signed_in" || p.account.state === "api_key" || p.account.state === "unknown");

export function useProviders(enabled: boolean) {
  return useQuery({
    queryKey: PROVIDERS_KEY,
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => data(await api.GET("/chat/providers")),
  });
}

export function useModels(provider: Provider | undefined) {
  return useQuery({
    queryKey: modelsKey(provider?.id ?? ""),
    enabled: ready(provider),
    staleTime: 600_000,
    retry: false,
    queryFn: async () =>
      data(await api.GET("/chat/providers/{provider}/models", { params: { path: { provider: provider?.id ?? "" } } })),
  });
}

/** «Обновить»: служба перечитывает провайдера мимо своего кэша. */
export function useRefresh() {
  const qc = useQueryClient();
  return {
    models: async (provider: string) =>
      qc.setQueryData(
        modelsKey(provider),
        data(
          await api.GET("/chat/providers/{provider}/models", {
            params: { path: { provider }, query: { refresh: true } },
          }),
        ),
      ),
    providers: async () =>
      qc.setQueryData(PROVIDERS_KEY, data(await api.GET("/chat/providers", { params: { query: { refresh: true } } }))),
  };
}

export const providerOf = (providers: Provider[] | undefined, client: string) =>
  providers?.find((p) => p.client === client);
```

- [ ] **Step 2: Provider names in the status bar and chat header.** In `web/src/features/chat/api.ts` set:

```ts
const clientNames: Record<string, string> = {
  "claude-code": "Claude",
  codex: "ChatGPT",
  "codex-api": "OpenAI API",
  opencode: "OpenCode",
};
```

- [ ] **Step 3: `MaintenanceChange`.** In `web/src/features/maintenance/api.ts` add `independent_review?: boolean;` to `MaintenanceChange`. Change the file's first comment line to `// Фоновая работа Хранителя: GET/PUT /maintenance и POST /maintenance/run службы`.

- [ ] **Step 4: Mocks.** In `web/src/mocks/handlers-chat.ts` replace the `clients` constant and the `clients` field of `state` with:

```ts
  const providers = [
    {
      id: "claude",
      name: "Claude",
      client: "claude-code",
      installed: true,
      account: { state: "signed_in", label: "owner@example.com" },
    },
    { id: "chatgpt", name: "ChatGPT", client: "codex", installed: true, account: { state: "signed_in", label: null } },
    { id: "openai", name: "OpenAI API", client: "codex-api", installed: true, account: { state: "signed_out", label: null } },
    { id: "opencode", name: "OpenCode", client: "opencode", installed: false, account: { state: "missing", label: null } },
  ] satisfies components["schemas"]["AgentProvider"][];
  const models: Record<string, components["schemas"]["ProviderModels"]> = {
    claude: {
      provider: "claude",
      source: "aliases",
      models: [
        { id: "opus", label: "Opus", exact: false },
        { id: "sonnet", label: "Sonnet", exact: false },
        { id: "haiku", label: "Haiku", exact: false },
      ],
    },
    chatgpt: {
      provider: "chatgpt",
      source: "cli",
      models: [{ id: "gpt-5.5-codex", label: "GPT-5.5 Codex", exact: true }],
    },
  };
```

In `state` replace `clients,` with `independent_review: false,`. In the PUT handler, before `Object.assign`, map a Claude alias to an exact ID the way the service does:

```ts
      const exact = client === "claude-code" && model && !model.includes("-") ? `claude-${model}-5-5` : model;
```

and use `model: exact ?? ""` in `Object.assign`. Add two handlers to the returned array:

```ts
    http.get("/api/v1/chat/providers", () => HttpResponse.json({ providers })),
    http.get("/api/v1/chat/providers/:provider/models", ({ params }) => {
      const found = models[String(params.provider)];
      return found
        ? HttpResponse.json(found)
        : HttpResponse.json(
            { type: "about:blank", title: "Not found", status: 404, code: "not_found", detail: "unknown provider" },
            { status: 404, headers: { "Content-Type": "application/problem+json" } },
          );
    }),
```

In `web/src/features/chat/AgentChat.test.tsx` replace `clients: [],` with `independent_review: false,`.

- [ ] **Step 5: Commit and push**

```bash
git add web/src/features/keeper/api.ts web/src/features/chat/api.ts web/src/features/maintenance/api.ts web/src/mocks/handlers-chat.ts web/src/features/chat/AgentChat.test.tsx
git commit -m "feat(web): read agent providers and their models"
git push
```

Expected: job `web / web` still fails at `typecheck` on the two old components only (fixed in Task 11).

---

## Task 9: One settings row component

**Files:**
- Create: `web/src/features/settings/Row.tsx`
- Modify: `web/src/features/settings/SettingsView.tsx`

- [ ] **Step 1: `Row.tsx`**

```tsx
// Строка настройки по образцу настроек Orca: подпись и короткая подсказка слева, значение справа.
import type { ReactNode } from "react";

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="settings__row">
      <span>
        {label}
        {hint && <small className="muted">{hint}</small>}
      </span>
      <span className="settings__ctl">{children}</span>
    </div>
  );
}

/** Переключатель в строке настройки. */
export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="settings__switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="sr-only">{label}</span>
    </label>
  );
}
```

- [ ] **Step 2: `SettingsView.tsx` uses it.** Delete the local `Row` function and add `import { Row, Switch } from "./Row";`. Replace the body of `CoreToggle` with:

```tsx
function CoreToggle({ id }: { id: CorePlugin }) {
  const { t } = useTranslation();
  const on = useCorePlugin(id);
  return <Switch label={t(`settings.core.${id}`)} checked={on} onChange={(v) => setCorePlugin(id, v)} />;
}
```

In `.settings__ctl` (`web/src/features/settings/settings.css`) add `align-items: center; gap: var(--s-xs);` so that a select and a small button sit side by side.

- [ ] **Step 3: Commit and push**

```bash
git add web/src/features/settings/Row.tsx web/src/features/settings/SettingsView.tsx web/src/features/settings/settings.css
git commit -m "refactor(web): share the settings row and switch"
git push
```

Expected: job `web / web` unchanged (still the two old components at typecheck).

---

## Task 10: Strings: the keeper tab and rewritten copy (ru and en)

**Files:**
- Modify: `web/src/i18n/ru.json`, `web/src/i18n/en.json`

Keys are listed as `path: ru | en`. Add every key below. Delete every key in «Delete». Keep `maintenance.reason.*`, `maintenance.result.*`, `maintenance.run_state.*`, `maintenance.model_source.*`, `maintenance.waiting_*` and `maintenance.runs_*`: the status bar, the run log and link history read them.

- [ ] **Step 1: Add a top-level `keeper` object**

| Key | ru | en |
|---|---|---|
| `keeper.title` | Хранитель | Keeper |
| `keeper.h_connection` | Подключение | Connection |
| `keeper.agent` | Агент по умолчанию | Default agent |
| `keeper.agent_none` | Не подключён | Not connected |
| `keeper.model` | Модель | Model |
| `keeper.model_pick` | Выберите модель | Choose a model |
| `keeper.models_loading` | Загружаем модели… | Loading models… |
| `keeper.models_failed` | Не удалось получить список моделей. | Could not load the model list. |
| `keeper.refresh` | Обновить | Refresh |
| `keeper.alias_hint` | Точная версия определится при сохранении. | The exact version is set when you save. |
| `keeper.env_locked` | Задано в окружении службы. | Set by the service environment. |
| `keeper.independent` | Проверять другой моделью | Check with another model |
| `keeper.reviewer_agent` | Агент для проверки | Checking agent |
| `keeper.reviewer_model` | Модель для проверки | Checking model |
| `keeper.h_providers` | Провайдеры | Providers |
| `keeper.account.signed_in` | Вход выполнен | Signed in |
| `keeper.account.signed_in_as` | Вход: {{who}} | Signed in as {{who}} |
| `keeper.account.api_key` | Ключ API | API key |
| `keeper.account.signed_out` | Войдите в {{name}} в терминале | Sign in to {{name}} in a terminal |
| `keeper.account.missing` | Не установлен | Not installed |
| `keeper.account.unknown` | Вход не проверен | Sign-in not checked |
| `keeper.h_background` | Фоновая работа | Background work |
| `keeper.background` | Фоновая работа | Background work |
| `keeper.pause` | Пауза | Pause |
| `keeper.clarity` | Исправлять опечатки и неясные места | Fix typos and unclear wording |
| `keeper.status` | Состояние | Status |
| `keeper.state.off` | Выключена | Off |
| `keeper.state.paused` | На паузе | Paused |
| `keeper.state.idle` | Ждёт следующего прохода | Waiting for the next pass |
| `keeper.state.running` | Работает | Running |
| `keeper.last` | Последний проход | Last pass |
| `keeper.never` | Проходов ещё не было | No passes yet |
| `keeper.run_now` | Запустить сейчас | Run now |
| `keeper.run_started` | Проход запущен. | Pass started. |
| `keeper.schedule` | Расписание | Schedule |
| `keeper.schedule_on` | Ежедневно | Daily |
| `keeper.schedule_off` | Нет | None |
| `keeper.schedule_missing` | Не установлено | Not installed |
| `keeper.schedule_error` | Не удалось установить расписание. Ответ системы: | Could not install the schedule. System response: |
| `keeper.schedule_retry` | Повторить | Retry |
| `keeper.waiting` | Ждут проверки | Waiting for a check |
| `keeper.log` | Журнал запусков | Run log |
| `keeper.role.linker` | Связывание | Linking |
| `keeper.role.reviewer` | Проверка | Checking |
| `keeper.read_only` | Менять настройки Хранителя может только владелец. | Only the owner can change the keeper settings. |
| `keeper.settings_link` | Настройки Хранителя | Keeper settings |

- [ ] **Step 2: Rewrite these existing strings**

| Key | ru | en |
|---|---|---|
| `chat.empty` | Подключите агента, чтобы искать мысли, смотреть статистику и наводить порядок в записях. | Connect an agent to find thoughts, see statistics and tidy up notes. |
| `chat.activity.reviewing` | Проверяет связи… | Checking links… |
| `chat.passHelp` | Ищет связи между записями и проверяет их отдельным запуском. | Looks for links between notes and checks them in a separate run. |
| `chat.errors.model_unavailable` | Эта модель недоступна. Выберите другую в настройках Хранителя. | This model is unavailable. Choose another in the keeper settings. |
| `chat.errors.agent_changed` | Подключение изменилось. Откройте настройки Хранителя. | The connection changed. Open the keeper settings. |
| `chat.errors.client_error` | Агент не ответил. Проверьте вход в провайдера. | The agent did not reply. Check the provider sign-in. |
| `maintenance.result.refused` | Не начат: проверьте подключение Хранителя | Did not start: check the keeper connection |
| `maintenance.reason.agent_not_connected` | Подключите Хранителя в настройках. | Connect the keeper in Settings. |
| `maintenance.reason.same_model` | Включена проверка другой моделью, но выбрана та же модель. Выберите другую. | Checking with another model is on, but the same model is chosen. Choose another. |
| `maintenance.reason.model_unattested` | Для проверки другой моделью нужны две модели, которые подтверждает запуск (Claude или OpenAI API). Предложения ждут. | Checking with another model needs two models that their runs confirm (Claude or the OpenAI API). Proposals wait. |
| `maintenance.reason.executor_unsupported` | Выберите агента из списка в настройках Хранителя. | Choose an agent from the list in the keeper settings. |
| `maintenance.reason.executor_missing` | Программа агента не найдена на компьютере службы. | The agent program was not found on the service computer. |
| `maintenance.reason.model_unpinned` | Выберите модель из списка провайдера. | Choose a model from the provider's list. |
| `maintenance.reason.reviewer_unavailable` | Проверка не запускалась. Предложения ждут следующего прохода. | The check did not run. Proposals wait for the next pass. |
| `maintenance.reason.run_incomplete` (new) | Запуск не завершился. Предложения ждут следующего прохода. | A run did not finish. Proposals wait for the next pass. |
| `maintenance.reason.same_run` (new) | Предложение проверяется отдельным запуском и ждёт следующего прохода. | A proposal is checked in a separate run and waits for the next pass. |
| `maintenance.reason.models_unavailable` (new) | Провайдер не отдал список моделей. | The provider did not return its model list. |
| `maintenance.reason.model_unresolved` (new) | Не удалось определить точную версию модели. | Could not determine the exact model version. |
| `linkhistory.class.accepted` | Установлена: проверена другой моделью по обоим текстам. | Established: checked by another model against both texts. |
| `linkhistory.class.reviewed` (new) | Установлена: Хранитель проверил оба текста отдельным запуском. Другой моделью не проверялась. | Established: the keeper checked both texts in a separate run. Not checked by another model. |
| `linkhistory.restore_hint` | Возврат только снимает запрет: связь появится после новой проверки или если вы сделаете её сами. | Restoring lifts the block only: the link returns after a new check or when you make it yourself. |
| `kind.by_agents` | агенты, после проверки | agents, after a check |
| the `executor_unsupported` entry of the problem titles (en.json line ~1328 and its ru twin) | Этот агент не выполняет фоновую работу. | This agent does not run background work. |

- [ ] **Step 3: Delete**

`chat.settings`, `chat.linker`, `chat.reviewer`, `chat.client`, `chat.model`, `chat.connectionsHelp`, `chat.missing`, `chat.managed`, `chat.process`, `chat.save`, `chat.disconnect`, `chat.reviewerOptions`, `chat.clientUpdate`, `chat.apiKeyRequired`, `chat.apiBilling`, `chat.unattestedClient`, `chat.reviewerHelp`, `chat.defaultHelp`, `chat.processVault`; `maintenance.clarity_toggle`, `maintenance.clarity_hint`, `maintenance.title`, `maintenance.lead`, `maintenance.absent`, `maintenance.state`, `maintenance.state_hint`, `maintenance.h_last`, `maintenance.h_review`, `maintenance.h_waiting`, `maintenance.h_schedule`, `maintenance.never`, `maintenance.last_success`, `maintenance.review_on`, `maintenance.review_off`, `maintenance.role`, `maintenance.source`, `maintenance.unavailable`, `maintenance.not_configured`, `maintenance.waiting_none`, `maintenance.waiting_review`, `maintenance.waiting_hint`, `maintenance.schedule_on`, `maintenance.schedule_off`, `maintenance.schedule_missing`, `maintenance.schedule_error`, `maintenance.schedule_retry`, `maintenance.enable`, `maintenance.disable`, `maintenance.pause`, `maintenance.resume`, `maintenance.run_now`, `maintenance.run_started`, `maintenance.read_only`, `maintenance.choose`, `maintenance.choose_hint`, `maintenance.env_locked`, `maintenance.save_executors`, `maintenance.default_executors`, `maintenance.saved`, `maintenance.unsupported`, `maintenance.unsupported_why`.

After editing, run `rg -n "Cowork|облачн|cloud routines|claude-code-cloud" web/src/i18n` and expect no matches. (The setup wizard strings in `web/src/setup/i18n/*.json` describe installing the Cowork plugin, which is a real install target. They are not notes about unsupported clients and stay.)

- [ ] **Step 4: Commit and push**

```bash
git add web/src/i18n/ru.json web/src/i18n/en.json
git commit -m "feat(web): write short keeper settings copy and drop notes about unsupported clients"
git push
```

Expected: job `web / web` keeps failing at typecheck and tests until Task 11 removes the components that used the deleted keys.

---

## Task 11: The «Хранитель» settings tab

**Files:**
- Create: `web/src/features/keeper/KeeperSettings.tsx`, `web/src/features/keeper/ConnectionRows.tsx`, `web/src/features/keeper/BackgroundRows.tsx`, `web/src/features/keeper/keeper.css`, `web/src/features/keeper/KeeperSettings.test.tsx`
- Delete: `web/src/features/chat/AgentSettings.tsx`, `web/src/features/maintenance/MaintenanceSection.tsx`, `web/src/features/maintenance/MaintenanceSection.test.tsx`, `web/src/features/maintenance/maintenance.css`
- Modify: `web/src/features/settings/SettingsView.tsx`, `web/src/features/chat/AgentChat.tsx`, `web/src/features/chat/chat.css`

- [ ] **Step 1: Write the failing test** `web/src/features/keeper/KeeperSettings.test.tsx`:

```tsx
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import synthetic from "../maintenance/synthetic.json";
import type { MaintenanceStatus } from "../maintenance/api";
import { SettingsView } from "../settings/SettingsView";
import { KeeperSettings } from "./KeeperSettings";

function serve() {
  const calls: { path: string; body: unknown }[] = [];
  const status = structuredClone(synthetic.off) as unknown as MaintenanceStatus;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("/api/v1/maintenance", () => HttpResponse.json(status)),
    http.put("/api/v1/maintenance", async ({ request }) => {
      const body = (await request.json()) as Partial<MaintenanceStatus>;
      calls.push({ path: "/maintenance", body });
      Object.assign(status, body);
      status.state = status.paused ? "paused" : status.enabled ? "idle" : "off";
      return HttpResponse.json(status);
    }),
    http.put("/api/v1/chat/agents", async ({ request }) => {
      const body = await request.clone().json();
      calls.push({ path: "/chat/agents", body });
      return undefined; // the default chat handler answers
    }),
  );
  return { calls };
}

test("владелец выбирает агента и модель из списка провайдера, без ручного ввода", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const agent = await screen.findByRole("combobox", { name: "Агент по умолчанию" });
  expect(within(agent).queryByRole("option", { name: "OpenCode" })).toBeNull(); // не установлен
  await user.selectOptions(agent, "chatgpt");
  const model = await screen.findByRole("combobox", { name: "Модель" });
  await waitFor(() => expect(within(model).getByRole("option", { name: "GPT-5.5 Codex" })).toBeInTheDocument());
  await user.selectOptions(model, "gpt-5.5-codex");
  await waitFor(() =>
    expect(calls).toContainEqual({ path: "/chat/agents", body: { slot: "linker", profile: "codex:gpt-5.5-codex" } }),
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText("Вход: owner@example.com")).toBeInTheDocument();
  expect(screen.getByText("Не установлен")).toBeInTheDocument();
});

test("Claude предлагает псевдонимы и говорит, что точная версия определится при сохранении", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<KeeperSettings />);
  await user.selectOptions(await screen.findByRole("combobox", { name: "Агент по умолчанию" }), "claude");
  expect(await screen.findByRole("option", { name: "Opus" })).toBeInTheDocument();
  expect(screen.getByText("Точная версия определится при сохранении.")).toBeInTheDocument();
});

test("проверка другой моделью выключена по умолчанию; включение открывает выбор второй модели", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const toggle = await screen.findByRole("switch", { name: "Проверять другой моделью" });
  expect(toggle).not.toBeChecked();
  expect(screen.queryByRole("combobox", { name: "Агент для проверки" })).toBeNull();
  await user.click(toggle);
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { independent_review: true } }));
});

test("фоновая работа, пауза и опечатки — переключатели в той же вкладке", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  await user.click(await screen.findByRole("switch", { name: "Фоновая работа" }));
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { enabled: true } }));
  expect(await screen.findByText("Ждёт следующего прохода")).toBeInTheDocument();
  await user.click(screen.getByRole("switch", { name: "Пауза" }));
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { paused: true } }));
  expect(screen.getByRole("switch", { name: "Исправлять опечатки и неясные места" })).not.toBeChecked();
  expect(screen.queryByText(/Cowork|облачн/)).toBeNull();
});

test("в настройках один раздел «Хранитель», раздела «Фоновое связывание» нет", async () => {
  serve();
  await renderWithApp(<SettingsView initial="keeper" />);
  expect(await screen.findByRole("heading", { name: "Хранитель", level: 2 })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Фоновое связывание" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Хранитель" })).toHaveLength(1);
});
```

(The `http.put("/api/v1/chat/agents")` override reads a clone of the body, records it and returns `undefined`, so MSW falls through to the default handler from `handlers-chat.ts`, which reads the original body.)

- [ ] **Step 2: `ConnectionRows.tsx`**

```tsx
// Подключение Хранителя по образцу настроек Orca: агент по умолчанию, модель из списка провайдера, провайдеры с
// состоянием входа. Выбор сохраняется сразу. Вторая модель — только при «Проверять другой моделью».
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { type Agent, type Connections, useConnections } from "../chat/api";
import { MAINTENANCE_KEY, useMaintenanceActions } from "../maintenance/api";
import { Row, Switch } from "../settings/Row";
import { type Provider, providerOf, ready, useModels, useProviders, useRefresh } from "./api";

function AgentRows({
  agent,
  providers,
  label,
  modelLabel,
  busy,
  onSave,
}: {
  agent: Agent;
  providers: Provider[];
  label: string;
  modelLabel: string;
  busy: boolean;
  onSave: (profile: string | null) => void;
}) {
  const { t } = useTranslation();
  const locked = agent.source === "env";
  const [id, setId] = useState(agent.connected ? (providerOf(providers, agent.client)?.id ?? "") : "");
  const provider = providers.find((p) => p.id === id);
  const models = useModels(provider);
  const refresh = useRefresh();
  const current = agent.connected && provider?.client === agent.client ? agent.model : "";
  const options = models.data?.models ?? [];
  const shown = current && !options.some((m) => m.id === current) ? [{ id: current, label: current }, ...options] : options;
  return (
    <>
      <Row label={label} hint={locked ? t("keeper.env_locked") : undefined}>
        <select
          className="fld"
          aria-label={label}
          value={id}
          disabled={busy || locked}
          onChange={(e) => {
            setId(e.target.value);
            if (!e.target.value) onSave(null);
          }}
        >
          <option value="">{t("keeper.agent_none")}</option>
          {providers.filter(ready).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Row>
      {provider && (
        <Row label={modelLabel} hint={models.data?.source === "aliases" ? t("keeper.alias_hint") : undefined}>
          {models.isError ? (
            <span role="alert">{errorText(models.error, t("keeper.models_failed"))}</span>
          ) : (
            <select
              className="fld"
              aria-label={modelLabel}
              value={current}
              disabled={busy || locked || models.isPending}
              onChange={(e) => e.target.value && onSave(`${provider.client}:${e.target.value}`)}
            >
              <option value="">{models.isPending ? t("keeper.models_loading") : t("keeper.model_pick")}</option>
              {shown.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="chat-link" disabled={busy} onClick={() => void refresh.models(provider.id)}>
            {t("keeper.refresh")}
          </button>
        </Row>
      )}
    </>
  );
}

function account(t: (k: string, o?: object) => string, p: Provider) {
  const a = p.account;
  if (a.state === "signed_in") return a.label ? t("keeper.account.signed_in_as", { who: a.label }) : t("keeper.account.signed_in");
  if (a.state === "signed_out") return t("keeper.account.signed_out", { name: p.name });
  return t(`keeper.account.${a.state}`);
}

export function ConnectionRows({ connections }: { connections: Connections }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { key } = useConnections();
  const providers = useProviders(true);
  const refresh = useRefresh();
  const act = useMaintenanceActions();
  const save = useMutation({
    mutationFn: async (body: { slot: "linker" | "reviewer"; profile: string | null }) =>
      data(await api.PUT("/chat/agents", { body })),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      void qc.invalidateQueries({ queryKey: MAINTENANCE_KEY });
    },
  });
  const list = providers.data?.providers ?? [];
  const keeper = connections.agents.find((a) => a.slot === "linker");
  const reviewer = connections.agents.find((a) => a.slot === "reviewer");
  const error = save.error ?? act.change.error ?? providers.error;
  return (
    <>
      <h3>{t("keeper.h_connection")}</h3>
      {keeper && (
        <AgentRows
          key={`linker/${keeper.client}:${keeper.model}/${list.length}`}
          agent={keeper}
          providers={list}
          label={t("keeper.agent")}
          modelLabel={t("keeper.model")}
          busy={save.isPending}
          onSave={(profile) => save.mutate({ slot: "linker", profile })}
        />
      )}
      <Row label={t("keeper.independent")}>
        <Switch
          label={t("keeper.independent")}
          checked={connections.independent_review}
          disabled={act.change.isPending}
          onChange={(v) =>
            act.change.mutate({ independent_review: v }, { onSuccess: () => qc.invalidateQueries({ queryKey: key }) })
          }
        />
      </Row>
      {connections.independent_review && reviewer && (
        <AgentRows
          key={`reviewer/${reviewer.client}:${reviewer.model}/${list.length}`}
          agent={reviewer}
          providers={list}
          label={t("keeper.reviewer_agent")}
          modelLabel={t("keeper.reviewer_model")}
          busy={save.isPending}
          onSave={(profile) => save.mutate({ slot: "reviewer", profile })}
        />
      )}
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      <h3>
        {t("keeper.h_providers")}{" "}
        <button type="button" className="chat-link" onClick={() => void refresh.providers()}>
          {t("keeper.refresh")}
        </button>
      </h3>
      {list.map((p) => (
        <Row key={p.id} label={p.name}>
          <span className="muted">{account(t, p)}</span>
        </Row>
      ))}
    </>
  );
}
```

- [ ] **Step 3: `BackgroundRows.tsx`** (status, switches and run log from the removed `MaintenanceSection`)

```tsx
// Фоновая работа Хранителя: включение, пауза, исправление опечаток, состояние, расписание и журнал запусков.
// Менять может человек с правом записи; исправление опечаток — только владелец. Решения принимает служба.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { q } from "../../api/queries";
import { formatDate } from "../../ui/format";
import { RelativeTime } from "../../ui/RelativeTime";
import { type MaintenanceRun, reasonBase, useMaintenance, useMaintenanceActions } from "../maintenance/api";
import { Row, Switch } from "../settings/Row";

function Runs({ runs }: { runs: MaintenanceRun[] }) {
  const { t, i18n } = useTranslation();
  if (!runs.length) return null;
  return (
    <details className="keeper-set__runs">
      <summary>{t("keeper.log")}</summary>
      <ul>
        {runs.map((r) => (
          <li key={r.id} data-state={r.state}>
            <span>
              {t(`keeper.role.${r.role}`)} · {t(`maintenance.run_state.${r.state}`, { defaultValue: r.state })}
            </span>
            <span className="muted">
              <code>{r.observed_model ?? r.requested_model ?? "?"}</code> ·{" "}
              {t(`maintenance.model_source.${r.model_source}`, { defaultValue: r.model_source })}
            </span>
            {r.reason && <span>{t(`maintenance.reason.${reasonBase(r.reason)}`, { defaultValue: r.reason })}</span>}
            {r.started_at && (
              <time className="muted" dateTime={r.started_at}>
                {formatDate(r.started_at, i18n.language, true)}
              </time>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function BackgroundRows() {
  const { t } = useTranslation();
  const m = useMaintenance();
  const act = useMaintenanceActions();
  const session = useQuery(q.session());
  const s = m.data;
  const writer = !!session.data && session.data.can_write && session.data.agent.startsWith("person:");
  const owner = session.data?.owner === true;
  const busy = act.change.isPending || act.run.isPending;
  const reason = (code: string) => t(`maintenance.reason.${reasonBase(code)}`, { defaultValue: code });
  const failed = act.change.error ?? act.run.error;
  if (m.isPending) return <p className="muted">{t("region.loading")}</p>;
  if (m.isError || !s)
    return (
      <div className="fielderr" role="alert">
        <p>{m.error instanceof ApiError && m.error.status ? problemText(m.error) : t("region.offline")}</p>
        <Button variant="outline" size="sm" onPress={() => m.refetch()}>
          {t("region.retry")}
        </Button>
      </div>
    );
  const last = s.last_run;
  const at = last?.finished_at ?? last?.started_at;
  const waiting = Object.values(s.pending).reduce((a, n) => a + n, 0);
  return (
    <>
      <h3>{t("keeper.h_background")}</h3>
      <Row label={t("keeper.background")}>
        <Switch
          label={t("keeper.background")}
          checked={s.enabled}
          disabled={!writer || busy}
          onChange={(v) => act.change.mutate({ enabled: v })}
        />
      </Row>
      <Row label={t("keeper.pause")}>
        <Switch
          label={t("keeper.pause")}
          checked={s.paused}
          disabled={!writer || busy || !s.enabled}
          onChange={(v) => act.change.mutate({ paused: v })}
        />
      </Row>
      <Row label={t("keeper.clarity")}>
        <Switch
          label={t("keeper.clarity")}
          checked={s.allow_clarity ?? false}
          disabled={!owner || busy}
          onChange={(v) => act.change.mutate({ allow_clarity: v })}
        />
      </Row>
      <Row label={t("keeper.status")}>
        <span role="status" data-state={s.state}>
          {t(`keeper.state.${s.state}`)}
        </span>
        {writer && (
          <Button
            variant="outline"
            size="sm"
            isDisabled={busy || s.state === "running" || s.paused}
            isPending={act.run.isPending}
            onPress={() => act.run.mutate()}
          >
            {t("keeper.run_now")}
          </Button>
        )}
      </Row>
      <Row label={t("keeper.last")}>
        {last ? (
          <span>
            {t(`maintenance.result.${last.result}`, { defaultValue: last.label || last.result })}
            {at && (
              <>
                {" · "}
                <RelativeTime at={at} />
              </>
            )}
          </span>
        ) : (
          <span className="muted">{t("keeper.never")}</span>
        )}
      </Row>
      {last && last.reasons.length > 0 && (
        <ul className="keeper-set__why">
          {last.reasons.map((r) => (
            <li key={r}>{reason(r)}</li>
          ))}
        </ul>
      )}
      {!s.publication.enabled && s.publication.reason && <p className="keeper-set__why">{reason(s.publication.reason)}</p>}
      <Row label={t("keeper.schedule")}>
        <span>
          {s.schedule.installed
            ? t("keeper.schedule_on")
            : s.enabled
              ? t("keeper.schedule_missing")
              : t("keeper.schedule_off")}
        </span>
        {s.schedule.error && writer && (
          <Button variant="outline" size="sm" isDisabled={busy} onPress={() => act.change.mutate({ enabled: true })}>
            {t("keeper.schedule_retry")}
          </Button>
        )}
      </Row>
      {s.schedule.error && (
        <div className="fielderr" role="alert">
          <p>{t("keeper.schedule_error")}</p>
          <p className="keeper-set__detail">
            <code>{s.schedule.error}</code>
          </p>
        </div>
      )}
      {waiting > 0 && (
        <Row label={t("keeper.waiting")}>
          <span>{waiting}</span>
        </Row>
      )}
      {act.run.isSuccess && !failed && (
        <p className="muted" role="status">
          {t("keeper.run_started")}
        </p>
      )}
      {failed && (
        <div className="fielderr" role="alert">
          <p>{failed instanceof ApiError && failed.status ? problemText(failed) : t("region.offline")}</p>
        </div>
      )}
      {!writer && <p className="muted">{t("keeper.read_only")}</p>}
      <Runs runs={s.runs} />
    </>
  );
}
```

- [ ] **Step 4: `KeeperSettings.tsx` and `keeper.css`**

```tsx
// «Настройки → Хранитель»: один агент на всё — разговор, связи, их проверка и фоновая работа.
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { useConnections } from "../chat/api";
import { BackgroundRows } from "./BackgroundRows";
import { ConnectionRows } from "./ConnectionRows";
import "./keeper.css";

export function KeeperSettings() {
  const { t } = useTranslation();
  const { query, owner, session } = useConnections();
  return (
    <div className="keeper-set">
      {session.isPending ? (
        <p role="status">{t("chat.loading")}</p>
      ) : !owner ? null : query.data ? (
        <ConnectionRows connections={query.data} />
      ) : (
        <p role="status">{query.error ? errorText(query.error, t("chat.offline")) : t("chat.loading")}</p>
      )}
      <BackgroundRows />
    </div>
  );
}
```

```css
/* «Настройки → Хранитель»: те же строки settings__row, подзаголовки разделов — как у групп настроек */
.keeper-set {
  display: grid;
}
.keeper-set h3 {
  margin: var(--s-md) 0 var(--s-3xs);
  font-size: var(--t-label);
  font-weight: 600;
}
.keeper-set__why {
  margin: var(--s-3xs) 0;
  padding: 0;
  list-style: none;
  font-size: var(--t-meta);
}
.keeper-set__detail code {
  white-space: pre-wrap;
  word-break: break-word;
}
.keeper-set__runs {
  padding: var(--s-sm) 0;
  font-size: var(--t-meta);
}
.keeper-set__runs ul {
  display: grid;
  gap: var(--s-xs);
  margin: var(--s-xs) 0 0;
  padding: 0;
  list-style: none;
}
.keeper-set__runs li {
  display: grid;
  gap: var(--s-3xs);
}
```

- [ ] **Step 5: One settings section.** In `web/src/features/settings/SettingsView.tsx`:
  - remove the imports of `AgentSettings` and `MaintenanceSection` and add `import { KeeperSettings } from "../keeper/KeeperSettings";`;
  - add `bare?: boolean` to `type Item`, and in the render map return `<div key={it.id}>{it.render()}</div>` when `it.bare`, before the `it.wide` branch:

```tsx
            {x.items.map((it) =>
              it.bare ? (
                <div key={it.id}>{it.render()}</div>
              ) : it.wide ? (
```

  - replace the two sections `linking` and `agents` with one:

```tsx
    {
      id: "keeper",
      icon: "chat",
      title: t("keeper.title"),
      items: [{ id: "keeper", label: t("keeper.title"), bare: true, render: () => <KeeperSettings /> }],
    },
```

  - old section ids still open the new tab: at the top of `SettingsView` write `const [current, setCurrent] = useState(initial === "agents" || initial === "linking" ? "keeper" : initial);`.

- [ ] **Step 6: Chat links.** In `web/src/features/chat/AgentChat.tsx` change both `settingsWindow.open("linking")` and `settingsWindow.open("agents")` to `settingsWindow.open("keeper")`, and `t("chat.processVault")` to `t("keeper.settings_link")`. In `web/src/features/chat/chat.css` delete the rules for `.chat-settings`, `.chat-slot` (all of them), `.keeper-reviewer` and `.keeper-reviewer[open]`.

- [ ] **Step 7: Delete the old components**

```bash
git rm web/src/features/chat/AgentSettings.tsx web/src/features/maintenance/MaintenanceSection.tsx web/src/features/maintenance/MaintenanceSection.test.tsx web/src/features/maintenance/maintenance.css
rg -n "AgentSettings|MaintenanceSection|maintenance\.css" web/src
```

Expected `rg`: no matches. `pollEvery` and `reasonBase` stay in `maintenance/api.ts`. Their unit assertions lived in the deleted test, so add `import { pollEvery, reasonBase } from "../maintenance/api";` to the imports of `KeeperSettings.test.tsx` and append:

```tsx
test("опрос чаще во время прохода, подпись причины — по основе кода", () => {
  expect(pollEvery({ state: "running" } as MaintenanceStatus)).toBe(3_000);
  expect(pollEvery({ state: "idle" } as MaintenanceStatus)).toBe(60_000);
  expect(reasonBase("exit_3")).toBe("exit");
  expect(reasonBase("timeout:linker")).toBe("timeout");
});
```

- [ ] **Step 8: Commit, push, check CI**

```bash
git add web/src/features/keeper web/src/features/settings/SettingsView.tsx web/src/features/chat/AgentChat.tsx web/src/features/chat/chat.css
git commit -m "feat(web): connect the keeper in one settings tab with provider models and background work"
git push
```

Expected: job `web / web` passes lint, `api:check`, typecheck, `npm test` (including `KeeperSettings.test.tsx` and `AgentChat.test.tsx`), the build and the mock e2e.

---

## Task 12: Link details say whether the review was independent

**Files:**
- Modify: `web/src/features/linkreview/LinkEvidence.tsx` (comment of `EstablishedLine`)
- Modify: `web/src/features/linkreview/LinkEvidence.test.tsx`

- [ ] **Step 1: Write the failing test** (append to `LinkEvidence.test.tsx`; it uses the file's `serve` and `A`)

```tsx
test("связь, которую Хранитель проверил той же моделью, так и названа", async () => {
  const user = userEvent.setup();
  serve({ owner: false, reviewClass: "reviewed" });
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(
    await screen.findByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }),
  );
  expect(
    await screen.findByText(
      "Установлена: Хранитель проверил оба текста отдельным запуском. Другой моделью не проверялась.",
    ),
  ).toBeInTheDocument();
});
```

Extend the file's helper to `function serve(opts: { owner?: boolean; staleWithdraw?: boolean; reviewClass?: "accepted" | "reviewed" } = {})` and its first line to `let current = links.map((l, i) => (i === 0 && opts.reviewClass ? { ...l, review_class: opts.reviewClass } : l));`. In the English test, replace `/Established: accepted after an independent check/` with `/Established: checked by another model/`.

- [ ] **Step 2: Code.** `EstablishedLine` already renders `linkhistory.class.${cls}`, so the new string from Task 10 is enough. Update its comment to `/** Строка состояния связи: сделана человеком, проверена другой моделью, проверена Хранителем той же моделью или статус неизвестен. */`.

- [ ] **Step 3: Commit, push, check CI**

```bash
git add web/src/features/linkreview/LinkEvidence.tsx web/src/features/linkreview/LinkEvidence.test.tsx
git commit -m "feat(web): say in link details whether another model checked the link"
git push
```

Expected: job `web / web` green.

---

## Task 13: End-to-end against the real service

**Files:**
- Modify: `web/e2e/service/chat-clients.ts`
- Modify: `web/e2e/service/agent-chat.spec.ts`
- Modify: `web/e2e/linking/linking.spec.ts` (not part of any workflow; selectors only)

- [ ] **Step 1: The fake CLIs answer the provider probes and review in a second run.** In the generated script of `testAgentPath`, right after `const args = process.argv.slice(2);`, add:

```js
if (args[0] === "login" && args[1] === "status") { console.log("Logged in using ChatGPT"); process.exit(0); }
if (args[0] === "debug" && args[1] === "models") {
  console.log(JSON.stringify({ models: [{ slug: "gpt-5.5-codex", display_name: "GPT-5.5 Codex", visibility: "list" }] }));
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "e2e@example.com" }));
  process.exit(0);
}
```

and replace `AMEMO_FAKE_SCRIPT: '["changes"]'` with
`AMEMO_FAKE_SCRIPT: args.some((a) => a.includes("amemo-link-review")) ? '["accept_all"]' : '["changes"]'`.

- [ ] **Step 2: Connect through the new tab.** In `web/e2e/service/agent-chat.spec.ts` replace the block from `const first = settings.getByRole("group", { name: /Личный агент/ });` to `await first.getByRole("button", { name: "Подключить агента" }).click();` and the following `disconnect` lines with:

```ts
  await settings.getByRole("combobox", { name: "Агент по умолчанию" }).selectOption("chatgpt");
  await settings.getByRole("combobox", { name: "Модель" }).selectOption("gpt-5.5-codex");
  await expect(bar).toContainText("ChatGPT");
  await expect(bar).not.toContainText("Claude");
  const model = settings.getByRole("combobox", { name: "Модель" });
  await model.focus();
  await page.keyboard.press("Escape");
```

Replace the background-pass assertions after `toBe("done")` with:

```ts
  const pass = await maintenance();
  expect(pass.runs.map((r: { role: string }) => r.role).sort()).toEqual(["linker", "reviewer"]);
  expect(pass.publication.enabled).toBe(true);
  expect(pass.executors.reviewer.source).toBe("keeper");
```

(The «Подключить агента» button in the empty chat panel stays; it now opens the «Хранитель» tab.)

- [ ] **Step 3: The linking spec.** In `web/e2e/linking/linking.spec.ts` replace each `page.getByRole("button", { name: "Фоновое связывание" })` with `page.getByRole("button", { name: "Хранитель" })` and `section.mnt` with `.keeper-set`. In the settings test replace the expectations on the removed texts with the new ones: «Выключено» → `Выключена`, «Включено, ждёт следующего прохода» → `Ждёт следующего прохода`, the buttons «Включить»/«Приостановить»/«Продолжить»/«Выключить» → the switches `getByRole("switch", { name: "Фоновая работа" })` and `getByRole("switch", { name: "Пауза" })`, «Запустить проход сейчас» → «Запустить сейчас», «Проход запущен.» stays as `Проход запущен.`, «Повторить установку расписания» → «Повторить», «Менять фоновое связывание может только владелец с правом записи.» → «Менять настройки Хранителя может только владелец.», and delete the two lines that expect «Сейчас связи не могут быть опубликованы…» and «Ожидающих предложений нет.». This spec runs only by hand (`playwright.linking.config.ts`) and is not started in this plan.

- [ ] **Step 4: Commit, push, check CI**

```bash
git add web/e2e/service/chat-clients.ts web/e2e/service/agent-chat.spec.ts web/e2e/linking/linking.spec.ts
git commit -m "test(e2e): connect the keeper by provider and model and expect a separate review run"
git push
```

Expected: job `web / web-service` (step «e2e против службы») green; jobs `ci / test` and `web / web` stay green.

---

## Self-review against the spec

| Spec / owner requirement | Task |
|---|---|
| One keeper links, reviews and does background work; no «Фоновое связывание» section; its switches in «Хранитель» | 3, 11 |
| Independence not required; separate review run; same model allowed | 2, 3 |
| Independence recorded on the review and shown in link details | 2 (`link_review.independent`, `reviewed`), 12 |
| «Проверять другой моделью» optional, off by default, today's rules when on | 2 (`gate`), 3, 11 |
| Migration after the latest (`0027` → `0028`) | 2 |
| Tests: single-agent publish; option on + same model waits; legacy links unchanged | 2 (`test_link_review_keeper.py`) |
| Orca-style connection: default agent, providers, account state, models from the provider, no free text | 5, 6, 8, 11 |
| Antigravity listed only with a supported CLI, never an «unsupported» note | 5 |
| Exact model IDs for attestation | 5 (`exact`), 6 |
| No Cowork/cloud/unsupported notes; rewritten copy with exact ru/en strings | 4, 10 |
| Tab in the app's settings style | 9, 11 |
| Policy and API docs first | 1 |

