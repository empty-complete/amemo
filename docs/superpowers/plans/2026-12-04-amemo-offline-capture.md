# Offline capture and recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every quick-capture thought survives a crash, a stopped service, a restart and a lost delivery response, and lands in the base exactly once.

**Architecture:** One on-disk draft format (`<AMEMO_STATE>/drafts/<id>.json`, version 1) is shared by the service and the Windows shell. The service writes it with fsync for the web editor (`PUT /api/v1/drafts/{id}`), the shell writes it from its own offline screen while the service is down, and the service delivers every pending file at start-up. `/submit` accepts a `client_key`. A receipt table makes a repeated key return the first response instead of a second atom. The web editor shows "Saved on device" only after the durable write and replays with the same key.

**Tech Stack:** Python 3 / psycopg / Starlette, PostgreSQL migration `0016`, React + Vitest + MSW, Tauri 2 / Rust.

Requirements: product spec §«Запись» bullets 36–39 (stable draft ID, durable save before the status, exactly one copy after restart/retry/loss, independent offline screen, verbatim text, `<private>` stays in the editor). The UX spec covers the save states. Legacy IDs: W4 (crash/retry, ID per draft) and W7 (service stop, new app start, local draft read/write, plain loss of internet).

## Draft file (shared contract)

```json
{"v": 1, "id": "<32 lowercase hex>", "text": "<verbatim>", "slot": "ru" | "en", "about": null | "atm:…", "updated": "<ISO-8601>"}
```

- `slot` is the language slot the editor chose when the thought was captured. Replay copies it and never derives a language from the text.
- The delivery key is `draft:<id>:<first 16 hex of sha256(utf-8 text)>`. The same thought replays with the same key. An edit after a lost response gets a new key, and the editor already warns in that case.
- A text with a `<private>` tag is never written to this folder by the service: `PUT` answers 422 `private_draft`. The shell may keep one locally, but the service skips it at delivery and leaves the file.

## Files

- Create `amemo/sql/0016_submit_receipt.sql`: the receipt table.
- Modify `amemo/api.py` (`submit`): accept `client_key` and use the receipts. Add `ReceiptConflict`.
- Modify `amemo/service/problems.py`: `ReceiptConflict` → 409 `client_key_reused`.
- Create `amemo/drafts.py`: validate, save durably, list and delete the draft files, plus `deliver()`.
- Modify `amemo/service/http_v1.py`: pass `client_key` through and add the `/drafts` routes (human session only).
- Modify `amemo/service/app.py`: deliver pending drafts at start-up (local service only).
- Modify `amemo/service/http-v1.openapi.yaml` and `docs/api/http-v1.openapi.yaml`: document `client_key`, `replayed` and `/drafts`.
- Test `tests/test_capture_drafts.py` (new).
- Modify `web/src/features/write/quickDrafts.ts`: `deliveryKey()`, `saveOnDevice()`, `forgetOnDevice()`.
- Modify `web/src/features/write/QuickWrite.tsx`: device-save status, key on `/submit`, deletion after confirmation.
- Modify `web/src/i18n` quick.* strings (RU/EN).
- Test `web/src/features/write/QuickWrite.offline.test.tsx` (new).
- Create `desktop/src-tauri/src/drafts.rs`: the same format with fsync. Commands `drafts_list` and `drafts_save`, plus unit tests.
- Modify `desktop/src-tauri/src/main.rs`, `build.rs` and `capabilities/main.json`: register the commands for local pages only.
- Modify `web/src/setup/bridge.ts`, `mock.ts` and `Start.tsx`: an offline drafts panel when the service is stopped, paused or failed.
- Test `web/src/setup/Start.offline.test.tsx` (new).
- Ledger: `docs/superpowers/plans/2026-12-04-amemo-full-cycle.md` and `docs/superpowers/specs/2026-12-04-amemo-legacy-requirements.md` (W4, W7).

Test runner (isolated database): `/tmp/amemo-orca-linking-mpMMuzVI/test-amemo -q <tests>`. Web: `cd web && npx vitest run <files>`. Rust: `cd desktop/src-tauri && cargo test drafts` (if the Linux Tauri toolchain is present, otherwise a standalone check of the module).

### Task 1: Idempotent `/submit`

- [x] Step 1: write failing tests in `tests/test_capture_drafts.py`:
  - `test_submit_key_replays_first_response`: `api.submit(..., client_key=K)` twice → one atom row with that label, the second result has `replayed: True` and the same `records[0].ref`.
  - `test_submit_key_other_body_conflicts`: the same K with another body → `api.ReceiptConflict`.
  - `test_submit_key_concurrent`: two threads on two connections with the same K → exactly one atom.
  - `test_submit_rejected_keeps_no_receipt`: a rejected batch with K, then a valid one with K → accepted.
  - `test_http_submit_lost_response`: over the HTTP service, POST `/submit` twice with the same `client_key` → one atom, and the second response has `replayed: true`.
- [x] Step 2: run them and confirm they FAIL (`client_key` is unexpected).
- [x] Step 3: implement:

```sql
-- 0016_submit_receipt.sql
CREATE TABLE submit_receipt (
    client_key  text PRIMARY KEY CHECK (client_key ~ '^[A-Za-z0-9:_.-]{8,200}$'),
    agent       text NOT NULL,
    digest      text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    response    jsonb NOT NULL CHECK (jsonb_typeof(response) = 'object'),
    created_at  timestamptz NOT NULL DEFAULT now()
);
```

In `api.submit`, when `client_key` is set: digest = sha256 of canonical JSON of `{proposals, links, reason}` as received. Inside `with conn.transaction():` take `pg_advisory_xact_lock(hashtextextended(key, 0))` and read the receipt. With the same agent and digest, return `{**response, "replayed": True}`; otherwise raise `ReceiptConflict`. If there is no receipt, run the existing body (its own transaction becomes a savepoint) and insert the receipt with the response. A `CheckRejected` is caught inside the block, so no receipt is written and the rejected changeset still commits, then re-raised.
- [x] Step 4: run the tests and confirm they PASS. Also run `tests/test_service_contract.py tests/test_service_core.py -q`.

### Task 2: Draft files and delivery

- [x] Step 1: failing tests:
  - `test_save_is_atomic_and_listed`: save → file exists with `v=1`, no `.tmp` left, `load_all` returns it. A bad id (`../x`, uppercase) → `ValueError`.
  - `test_service_refuses_private_draft`: `drafts.save` with `<private>` → `drafts.PrivateDraft`.
  - `test_deliver_two_drafts_once_across_crash`: two drafts. Monkeypatch `remove` to raise once, so the crash happens after submit and before delete. `deliver` twice → exactly 2 atoms with verbatim bodies (paragraphs, spaces, `#`, `@`, link), files gone.
  - `test_deliver_skips_private_file`: a file with a `<private>` tag written by the shell stays and is reported as `held`.
  - `test_http_drafts_human_only`: PUT `/api/v1/drafts/<id>` with the human cookie → 200 `{"id", "saved": "device"}`. Without the cookie (model) → 403. GET lists it and DELETE removes it.
  - `test_service_start_delivers_pending`: two files in `<state>/drafts`. Start the service → both atoms exist with the human agent and the folder is empty. A second start creates no new atoms.
- [x] Step 2: run them and confirm they FAIL (no module).
- [x] Step 3: implement `amemo/drafts.py` (`save`, `load_all`, `remove`, `key`, `proposal`, `deliver`), the routes, and the start-up call in `app.lifespan` through `anyio.to_thread.run_sync`, logging failures without stopping the service.
- [x] Step 4: run them and confirm they PASS.

### Task 3: Web editor

- [x] Step 1: failing Vitest `QuickWrite.offline.test.tsx` (MSW):
  - typing shows "Saving…", then "Saved on device" only after the PUT handler resolves. A PUT failure shows the error with "Retry", and the text stays.
  - Ctrl+Enter sends `client_key` = `draft:<id>:<sha16>`. After an aborted response, Retry sends the same key, and a `replayed` answer closes the sheet with "Saved in the base".
  - two drafts get different ids and keys.
  - a `<private>` draft never calls PUT `/drafts`.
  - after confirmation, DELETE `/drafts/<id>` is called.
- [x] Step 2: run them and confirm they FAIL.
- [x] Step 3: implement in `quickDrafts.ts` and `QuickWrite.tsx` (debounced PUT of 250 ms, awaited before submit, status line `role="status"`).
- [x] Step 4: run them and confirm they PASS, plus `QuickWrite.test.tsx` and `QuickWrite.privacy.test.tsx`.

### Task 4: Desktop offline screen

- [x] Step 1: failing tests. Rust unit tests in `drafts.rs`: save writes v1 JSON, fsyncs, leaves no temp file and lists newest first; a bad id is refused. Vitest `Start.offline.test.tsx`: with status `failed` or `paused`, the panel lets you write two drafts, each shows "Saved on device" after `bridge.drafts.save` resolves, and both are listed and readable after a remount.
- [x] Step 2: run them and confirm they FAIL.
- [x] Step 3: implement `drafts.rs` (state dir = `amemo.toml` `state` or `~/.local/state/amemo`, the same as `settings.load`), register the commands for `capabilities/main.json` only, and add the bridge, mock and panel.
- [x] Step 4: run them and confirm they PASS. Run `cargo check`/`cargo test` where the toolchain allows.

### Task 5: Verification and ledger

- [x] Run the touched Python suites, the web unit suites, `npx tsc --noEmit` and `npx biome check` on the touched files.
- [x] Do an end-to-end check through normal entry points on isolated data: start `amemo serve` on a temp schema, write two drafts through the HTTP routes, kill the service, start it again → two atoms, and a replayed submit → no third.
- [x] Get an independent review (a code-review agent on the diff).
- [x] Update the ledger rows with real evidence and the remaining limitations (installed Tauri build and physical Windows window).

## Revisions after review and independent probes

The coordinator's probes (real TCP, the native Rust writer, disposable databases) found four destructive cases in the first version. Each now has a regression test in `tests/test_capture_drafts.py`:

- **Key reuse for another text:** the first version treated "same agent" as already delivered and lost the offline original. Now a claim is cleared only when the receipt's principal matches and the record's current body equals the draft text in NFC, the base's canonical form. The exact code points are kept by `0018_verbatim`. Anything else moves to `drafts/held/` with `reason: conflict`, and later starts never delete it. Tests: `test_key_reused_for_another_text_keeps_the_original`, `test_same_body_lost_acknowledgement_is_cleared_once`, `test_same_text_with_another_title_is_the_same_thought`, `test_another_agent_never_clears_the_draft`.
- **Newer save during delivery:** delivery claims one exact generation by an atomic rename into `drafts/claims/`. A newer `<id>.json` written meanwhile stays, and the next start delivers it. Test: `test_newer_save_during_delivery_survives`.
- **Vault switch with a shared state folder:** the service writes `drafts/vault.json` (its `base_id`). Web saves and new native drafts carry `vault`, and a native edit keeps the draft's own vault. Delivery takes only this vault's drafts. Unbound (legacy) and foreign drafts stay in place for explicit recovery. Tests: `test_other_vault_and_unbound_drafts_are_never_delivered`, `test_service_on_another_vault_keeps_the_drafts`.
- **HTTP scope:** `GET /drafts` sends text only for this vault's drafts without a private span. `PUT` and `DELETE` answer 404 for another vault's, unbound, private and delivering drafts. An editor `DELETE` names the generation it saved (`updated`), and a newer one stays (409 `draft_changed`). Tests: `test_http_list_never_sends_private_or_foreign_text` (checks the raw response bytes), `test_http_mutation_stays_in_this_vault_and_generation`, `test_held_token_of_another_vault_is_not_deletable`.
- **Recovery for the person:** the web editor lists this vault's held drafts under "Needs your decision". You can open one as a new draft, and its held copy is dropped after the base confirms it, or discard it. The native offline screen lists every draft with its state and reopens private originals locally. A held generation reopens as a new draft.

Limits: the Tauri crate is not compiled here (no WebKitGTK and no Windows target). `drafts.rs` is built and tested through a standalone harness, and the `main.rs`, `build.rs` and capability wiring is unverified until Windows CI. There was no installed Tauri build or physical Windows window. On Windows the folder fsync is skipped (std has no folder handle), and the rename does not use `MOVEFILE_WRITE_THROUGH`.
