# Handover: finish the Directus replacement before 40C3 (27 Dec)

Written 20 Dec for the Codex chat that takes over from the Claude chat that ran
the Rust data layer migration (TASK-5733, session `bdb1`). Read this first, then
`retired-directus-code.md` (same folder) and `plan.yml`.

## Goal (owner, 20 Dec)

Directus is no longer needed on dev: it can be stopped and everything still
works. Every remaining area is moved, including billing, server admins,
`/users` writes, workflow table writes, the transaction extensions and auth.
For each area: parity proven, no data loss, a one-setting rollback, then the
switch on dev (standing owner permission). Test the changed path, not
everything. Billing and credits need extra care: the release chat (session
`ea44`, TASK-6635) runs the billing journeys, so coordinate with it and let
those journeys prove the billing switch. `retired-directus-code.md` must be
complete at the end, ready for deletion after the release.

## State on dev (23 Dec, Claude chat, session `aca4`)

- Every area in `config/data-layer-areas.json` (55 switches) runs on Rust on dev.
  Migrations up to 0104 are applied. The newest areas are `account-credentials`
  (email change and vault-key clear, 0101), `account-deletion` (0103), invoice
  copies in `billing-items` (0102), and `ui_font` and the billing-day preference
  stored by the account writers (0099). Parity is green: 69 Rust cases, 1781
  gateway cases and every per-area script.
- Directus traffic: in the six hours before the trial, the cms log shows only
  its own container health check (every 10 s), plus one admin login and one
  `user_task_archives` write at 04:00, before that area was switched.
- Trial with Directus stopped (23 Dec 09:44-10:15 UTC, `cms` container stopped,
  real dev traffic): about 7,200 data-layer requests, none reached Directus.
  It found one real Rust bug: the workflow delivery history function read a
  column instead of its own variable (`use_column` shadowing), fixed in 0104.
  It also found one caller issue that Directus has too: a chats lookup with
  an `openai-...` creator id fails on the uuid column.
- PL/pgSQL trap found twice today: never name a local variable like a column
  under `#variable_conflict use_column`, and never declare a variable `found`,
  because it hides PL/pgSQL's FOUND flag.

What still ties dev to Directus:
1. Startup: `wait-for-vault.sh` and `main.py` ping `cms` (they warn and go on),
   and 20 services have `depends_on: cms: service_healthy` in the compose
   file, so any restart brings Directus back.
2. Schema setup: `cms-setup` (`setup_schemas.py`) creates collections through
   the Directus API from 175 YAML files. Schema files change rarely (6 commits
   in 30 days). The versioned SQL owner `openmates-schema` already passed CI
   (verify, stamp, init with Directus stopped) but is not wired in.
3. Production runs Directus until Marco approves the release. Code deletion
   follows `retired-directus-code.md`: only after an area has shipped in a
   release and stayed stable, so each area keeps its one-setting rollback.

## State on dev (20 Dec, history)

| Area | On Rust since (UTC) | Rollback |
|---|---|---|
| chat (chat tables, hot message window, sync feed) | 18 Dec 18:27 | `switch --area chat --to directus` |
| voice (assistant speech tables) | 18 Dec 22:03 | `switch --area voice --to directus` |
| files (upload_files, image_enhance_jobs) | 18 Dec 22:50 | `switch --area files --to directus` |
| reads: every `/items` and `/users` read (`*`) | 19 Dec 02:45 | `switch --area reads --to directus` |
| writes: 84 tables incl. Projects, signup_funnel_daily, workflow_chat_deliveries | 19 Dec 05:24 / 21:31 | `switch --area writes --to directus` |

Rolling an area back also returns the areas stacked on it to Directus (the lists
are cumulative). Every switch rebuilds and recreates api, background-worker,
heavy-worker, interactive-worker, task-scheduler and user-work-worker (~6.5 min).

What still reaches Directus (cms log, 19 Dec 21:32 to 20 Dec 20:17):

- Transaction extension calls, every 10 s or per request:
  `workflow-runtime-transaction`, `sub-chat-orchestration-transaction`,
  `chat-recovery-transaction`, `anonymous-usage-transaction`,
  `workflow-authoring-transaction` (+ `/health`), `embed-version-transaction/health`,
  the archive operations of `chat-archive-transaction`. Called by Python, no traffic
  in the window: `email-delivery-feedback`, `personal-privacy-snapshot`,
  `project-task-sync`, `provider-spend-transaction`, `specification-transaction`,
  `storage-usage-metering`.
- `/items` calls that bypass the gateway (184 in that window):
  - `PATCH workflow_chat_notifications` (54) and `POST/DELETE workflow_encrypted_blobs`
    (42): workflow services (`workflow_service.py`,
    `workflow_chat_notification_service.py`) on tables not in the write list.
  - `DELETE browser_pool` / `browser_pool_claims` (58) and `DELETE messages` (3):
    `DirectusService.bulk_delete_items` (`directus.py:1595`, a DELETE with a JSON
    body) is not routed through `items_gateway_routing`, although both tables are
    in the write list. Route it (and add a gateway parity case for body deletes).
  - `POST/DELETE daily_inspiration_defaults` (24): inspiration defaults writer, not
    in the write list.
- `/users` writes (`PATCH /users/<id>`, 184 call sites including auth fields) and
  `/auth/login` (one shared admin token, refreshed every 14 min; the static
  `DIRECTUS_TOKEN` in the containers is invalid).
- Billing records and server admin grants (`/items` writes kept on Directus on
  purpose; see migrations 0016 and 0018 comments).

## Remaining areas, in priority order

1. **Gateway bypasses (small, everyday):** route `bulk_delete_items`; add
   `workflow_chat_notifications`, `workflow_encrypted_blobs` and
   `daily_inspiration_defaults` to the write list (new migration + parity cases,
   like 0019). After this, no `/items` call reaches Directus.
2. **Chat extensions (hot path):** `chat-recovery-transaction`,
   `sub-chat-orchestration-transaction`, `anonymous-usage-transaction` (admission,
   send queue, credits, charge commit), `embed-version-transaction`, the archive
   operations of `chat-archive-transaction`. Each extension is one Node module
   running SQL in a transaction: port it to an endpoint module in
   `backend/core/data_layer` (one module per capability, like
   `chat_message_window`), keep the request/response contract, and compare both
   with the extension's own tests (`extensions/<name>/test/*.test.js`) as the
   parity source. Python callers pick the backend through a switch like
   `OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND`.
3. **Workflow extensions:** `workflow-runtime-transaction` (the most frequent call),
   `workflow-authoring-transaction`; same approach.
4. **Billing and credits:** `provider-spend-transaction`, `storage-usage-metering`,
   billing record writes. Coordinate with the release chat (`ea44`) before the
   switch; its billing journeys are the proof. Never run billing tests on dev.
5. **`/users` writes and server admins:** add the users table to the gateway writer
   with column-level grants (as migration 0018 did for Specifications), parity
   cases per field group (auth fields, settings, credits).
6. **Auth (`/auth/login`):** once nothing calls Directus, the admin login and the
   token cache (`sync_admin_token.py`, `ensure_auth_token`) go away with it.
7. **Remaining extensions:** `email-delivery-feedback`, `personal-privacy-snapshot`,
   `project-task-sync`, `specification-transaction`.
8. **Stop trial:** stop the `cms` container on dev and run the everyday flows.
   `backend/core/data_layer/tests/directus_stop_trial.py` is an earlier CI check of
   this; extend it as areas move. Then measure the memory saved (baseline below).

## How to switch an area

1. Code: a migration in `backend/core/data_layer/migrations/` (next is 0020) with
   the grants; the tables added to `WRITE_COLLECTIONS` in
   `backend/core/data_layer/tests/items_gateway_write_cases.py` and to the area
   list in `scripts/data_layer_dev.py` (same order; a test enforces it).
2. Run `scripts/tests/test_data_layer_dev.py` in E2B
   (`python3 scripts/heavy_slot.py run -- python3 -m pytest -q scripts/tests/test_data_layer_dev.py`).
3. Deploy (`python3 scripts/sessions.py deploy --session <id> --lock-timeout 3600 ...`;
   other chats often hold the deploy lock).
4. Parity proof: `.github/workflows/rust-data-layer-parity.yml` runs on every dev
   push that touches the data layer (job `items-gateway`, about 1480 cases against a
   real Directus on the full schema). Check that the new tables appear in its log
   (`[write] <table>:...`) and that it ends `0 failed`.
5. **Apply the migration on dev:** `python3 scripts/data_layer_dev.py provision --area <area>`.
   Since a243972, `switch` refuses while a migration is unapplied.
6. Switch: `python3 scripts/data_layer_dev.py switch --area <area> --to rust --session <id>`.
   Running it again also brings deployed Python changes live (deploy alone does not
   rebuild the Python services).
7. Live check: the callers' httpx INFO lines show `HTTP Request: <METHOD>
   http://data-layer:8073/items/...` with 2xx (the data-layer container itself does
   not log requests), and `docker logs cms` shows no more calls for that path.
   Container names are `openmates-core-<service>-1`, plus `api`, `cms`,
   `cms-database`, `data-layer`.

CI for Python changes: `S=$(python3 scripts/sessions.py ci-source --session <id> | tail -1 | ...)`,
`python3 scripts/ci_coordinator.py submit --session <id> --source $S --mode pytest --spec backend/tests/<file>.py`,
then `ci_coordinator.py wait <ids>` in the background.

## Known problems and traps

- **Migration grants:** the 19 Dec 21:31 switch routed `signup_funnel_daily` before
  0019 was applied, and one stats flush got `500 permission denied`. No data lost
  (the flush writes the day's absolute totals). Always run `provision` before
  `switch`; the guard now enforces it.
- **Unverified live write:** no `signup_funnel_daily` or `workflow_chat_deliveries`
  write was observed after the grant fix: the funnel flush skips all-zero days and
  no workflow delivery ran. Parity covers both; confirm on the first real write.
- **ElevenLabs on dev:** the dev key is rejected (HTTP 401), so spoken replies in
  voice calls never play, on Rust and on Directus alike (Task "ElevenLabs key
  rejected on dev (401)"). Voice proofs cannot pass until the key is replaced; it is
  not a data layer problem.
- **Image to SVG on dev:** `images.vectorize` fails with "Source embed missing
  required encryption fields": the client-built embed lacks `vault_wrapped_aes_key`,
  `s3_base_url` or `aes_nonce` (Task "Images vectorize fails on dev"). Upload itself
  works through Rust. Client-side, not a data layer problem.
- **Directus filter limits:** Directus 11.5.1, and the Rust gateway with it, refuse
  `_gt`/`_lt` on string and uuid fields. Two cursor bugs came from this (user work
  queue, Task activity paging, both fixed). Watch for more when porting.
- **Pre-existing failures** (not data layer, Task 23ada2d1):
  `test_websocket_integration` (needs a live server) and the chat pin E2E.
- **Logging guard:** log lines must not contain token, secret, password, response,
  request, payload or email unless with `type(...)`/`len(...)`/"redacted"; tests must
  not assign secret-like literals (build them from parts).
- **Old-code policy (owner, 19 Dec):** keep each area's rollback until it has been
  stable on dev for a few days and shipped in a release; then delete its old code and
  switch together, with tests. Update `retired-directus-code.md` in the same commit as
  each switch.

## Memory baseline (19 Dec 19:40)

`cms` (Directus) 381 MiB, `cms-database` 486 MiB, `data-layer` 17 MiB, `api` 569 MiB.
Directus memory only drops when it stops, so measure once at the stop trial.

## Tasks

- TASK-5733 (Rust data layer, `fdfd6dc0-d127-44fc-860f-ddca995390f9`): history.
- The new scope (whole migration before 40C3) gets its own Task, created with this note.
