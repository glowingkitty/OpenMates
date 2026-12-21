# Directus code retired by the Rust data layer (running list)

Part of the `replace-directus` Plan. Owner policy (19 Dec):

1. This file lists every Directus path, extension, config and Python/JS
   data-access code that is unused once its area runs on Rust. Update it in the
   same commit as each switch or cleanup.
2. Each area keeps its one-setting rollback (`scripts/data_layer_dev.py switch
   --area <area> --to directus`) until it has been stable on Rust on dev for a
   few days **and** has shipped in a release. Then one cleanup pass per area
   deletes its old code (with tests) and its rollback switch.
3. Final step, after 40C3 and once nothing uses it: remove Directus completely
   (container, config, extensions, docs) and measure the memory saved.

This is the first step of moving the whole backend to Rust. New Rust code lives
in `backend/core/data_layer` with one module per capability (`items_gateway/`,
`chat_message_window`, `chat_sync_feed`, ...), so later areas (and the API
itself) can move module by module.

## Areas

| Area | On Rust on dev since (UTC) | In a release | Rollback |
|---|---|---|---|
| chat (items gateway for chat tables, hot message window, sync feed) | 18 Dec 18:27 | no | `switch --area chat --to directus` |
| voice (voice call tables) | 18 Dec 22:03 | no | `switch --area voice --to directus` |
| files (upload, file and embed tables) | 18 Dec 22:50 | no | `switch --area files --to directus` |
| reads (every other `/items` read, `*`) | 19 Dec 02:45 | no | `switch --area reads --to directus` |
| writes (82 tables, Projects and archive rollout included) | 19 Dec 05:24 | no | `switch --area writes --to directus` |
| writes: `signup_funnel_daily`, `workflow_chat_deliveries` (migration 0019) | 19 Dec 21:31, grants applied after the 21:41 flush | no | same switch |
| writes: `daily_inspiration_defaults` (migration 0020) | 21 Dec, after the 20 Dec trial and rollback | no | same switch |
| workflow item and proposal writes (migrations 0020 and 0022) | 21 Dec | no | `switch --area workflow-writes --to directus` |
| server-admin grant ledger (migration 0021) | 21 Dec | no | `switch --area server-admins --to directus` |
| email delivery feedback (migration 0025) | 21 Dec | no | `switch --area email-feedback --to directus` |
| workflow authoring receipt and undo reads (migration 0027) | 21 Dec | no | `switch --area workflow-authoring-reads --to directus` |
| durable refresh credential revocation (migration 0028) | 21 Dec | no | `switch --area session-revocation --to directus` |
| ordinary account profile updates (migration 0026) | 21 Dec | no | `switch --area account-profile --to directus` |
| chat and Project Task sync commit hints (migration 0030) | 21 Dec | no | `switch --area sync-hints --to directus` |
| workflow latest run-status write (migration 0031) | 21 Dec | no | `switch --area workflow-run-status --to directus` |
| encrypted embed continuation reads (migration 0032) | 21 Dec | no | `switch --area embed-scoped-reads --to directus` |
| pending and finished chat recovery status (migration 0033) | 21 Dec | no | `switch --area chat-recovery-status --to directus` |
| chat send-queue reads (migration 0035) | 21 Dec | no | `switch --area chat-queue-reads --to directus` |
| chat message version bump (migration 0036) | 21 Dec | no | `switch --area chat-message-version --to directus` |
| `directus_users.is_admin` projection (migration 0037) | 21 Dec | no | `switch --area server-admin-projection --to directus` |
| chat sync log retention (migration 0038) | 21 Dec | no | `switch --area chat-sync-retention --to directus` |
| Personal charge commit (migrations 0050 and 0051) | 21 Dec 12:18 on API, later on workers | no | `switch --area personal-charge-write --to directus` |
| authoritative Personal Memory snapshots (migration 0023) | 20 Dec | no | `switch --area privacy-snapshot --to directus` |

None is deletable yet: no area has shipped in a release.

## Unused while the area runs on Rust

### chat
- Directus extension `chat-sync` (`readChanges`, clock): replaced by Rust
  `chat_sync_feed` (`/internal/v1/chat-sync-feed/{changes,clock}`).
  Python rollback branch: the Directus call in
  `chat_sync_feed_service.py` (used when `rust_feed` is `None`). The
  Active commit hint delivery moved with the separate sync-hints switch.
- `chat-archive-transaction` operations `hot_message_window` and
  `hot_message_timeline` (`src/hot-message-window.js`): replaced by Rust
  `chat_message_window`. Python rollback branch: the Directus call in
  `chat_methods.py` (`_fetch_message_window_rows` when `_message_window_client()` is
  `None`). The extension's other operations (restore/retire pages, mutation
  lookup, abort) are **still used**.
- Directus REST `/items` serving for the chat tables (permissions, cache and
  collection metadata for them in Directus).

### voice, files
- Directus REST `/items` serving for their tables.

### reads, writes
- Calls through the Python items router use Rust for generic reads and for
  writes to the 85 tables in `OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS` on dev.
  Keep the Directus REST handlers while requests still reach them.
- Python: the Directus branch of `items_gateway_routing.resolve()` /
  `resolve_sync()` callers (`DirectusService._make_api_request`, workflow
  store, workflow chat delivery) for routed calls.
- The Directus branch of `DirectusService.bulk_delete_items` serves only
  collections outside the switched write lists. Routed collections use Rust
  for bulk deletes with the same `{"keys": [...]}` body and no retry.
- Directus role permissions and `directus_collections` metadata used only by
  those REST calls (schema stays: the tables are plain Postgres tables).

### Personal Memory snapshots

- The Directus extension `personal-privacy-snapshot` and the Python legacy
  branch in `personal_privacy_snapshot.py` are retained for rollback. The Rust
  reader uses the existing generation clock and owner-scoped encrypted
  settings and memories. The exact data-service revision `716c918` passed
  full-schema parity. Dev API and workers run `7b375f9` with the same snapshot
  adapter and the Rust switch enabled.

### Workflow item and proposal writes

- The Directus item branches for encrypted blobs, chat notifications, input
  events, input mutations, input sessions, runs, template projections, triggers
  and assistant proposals are dormant on dev. The native writer appends
  matching activity and revision records in the same transaction. The exact
  `b888318` full-schema CI covered audit parity, owner and state predicates,
  concurrency and rollback. [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50696534672/job/156435505960)
- The exact-revision items-gateway job passed 1,674 parity cases with zero
  failures for the earlier 0020 trial and confirmed 121 chat hot-read response
  pairs. The focused isolated
  workflow test also verified byte preservation across the backend switch and
  rollback. [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50679379020/job/156381232998)

### Server-admin grant ledger

- The legacy `server_admins` mutations in `admin_methods.py` remain available
  for rollback. The audit actor, timestamp spelling, grant uniqueness and
  owner-scoped revocation matched Directus in both switch directions.
  [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50696534672/job/156435505960)

### Email delivery feedback

- The `email-delivery-feedback` extension and legacy suppression insert path
  remain for rollback. The Rust writer keeps the same suppression identity,
  compare-and-swap revision, permanent suppression rules and audit
  history. [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50696534672/job/156435505960)

### Workflow authoring receipt and undo reads

- The `/receipt` and `/operation` branches in
  `workflow-authoring-transaction` remain available for rollback. The Rust
  reader matches owner checks, operation ID and request-hash conflict
  responses, ordering and opaque undo references. Authoring transaction
  writes still use the extension.
  [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50696534672/job/156435505960)

### Durable refresh credential revocation

- The Directus `/auth/logout` branch and legacy account-wide deletion code
  in `user_authentication.py` remain available for rollback. Native
  revocation works with existing Directus-issued sessions and cannot
  enumerate refresh credentials. Logout still uses the separate recovery
  extension where it invalidates a recovery lease.
  [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50696534672/job/156435505960)

### Ordinary account profile updates

- The Directus `PATCH /users/{id}` path remains available for rollback.
  The Rust writer accepts the scoped profile fields and retains the same
  masked activity and revision history. The isolated suite compared current
  and older schemas, including encrypted profile values stored as opaque
  bytes. [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50696534672/job/156435505960)

### Chat and Project Task sync commit hints

- The Directus PostgreSQL listeners remain available for rollback. The API
  accepts their legacy requests and selects the Rust stream for delivery.
  The isolated comparison verified commit ordering, coalescing, credentials
  and delivery retry. Both Rust listeners connected on dev.
  [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50702103378/job/156453122977)

### Workflow latest run status and embed continuation

- The latest-run-status operation in `workflow-runtime-transaction` and its
  Python fallback remain for rollback. The Rust writer checks run ownership
  and deletion fences before changing the status.
- The `/scoped-read` branch of `embed-version-transaction` and the Python
  fallback remain for rollback. The Rust reader checks the requesting user and
  key wrapper, and returns the original ciphertext.

### Chat recovery, send queue and message versions

- The status read and queue listing branches of `chat-recovery-transaction`
  remain for rollback. Native recovery status tests covered pending and
  finished turns. Queue parity covered Personal, Team and Direct chat access,
  stable ordering, bounded reads, and queue and job revisions. Queue mutations
  and recovery operations beyond the status read still use the legacy route.
- The chat message version update through the Directus item path remains for
  rollback. The native operation atomically applies the higher version for the
  owning account and preserves concurrent sync notifications.

### Server-admin projection and chat sync log retention

- The account flag PATCH from `admin_methods.py` remains for rollback. The Rust
  projection checks the grant ledger and records masked account revisions in the
  same transaction.
- The hourly pruning hook in `chat-sync` remains available for rollback. One
  durable setting selects which process may prune. Both use a strict 30-day
  age cutoff and a single batch of at most 5,000 rows per hour.
- The seven dedicated parity checks passed on deployed `4ab4aea`. The Items
  sweep had two failures because the CMS administrator can see the private
  retention table, whose database permissions deny the Items reader. The
  follow-up adds an explicit gateway denial and checks the denial in the Items
  suite. [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50707616657/job/156470643234)

### Personal charge commit

- The API, workers and scheduler route Personal debits through the Rust charge writer. The
  `commit_personal_charge` branch in `sub-chat-orchestration-transaction` and
  its Python routing fallback remain available for rollback. Refund routing is separate.
- Dev revision `37a3540` charged one credit, recorded one encrypted Code usage
  row, and returned the same receipt on replay. The full-schema charge and
  refund parity checks also passed. [GitHub CI evidence](https://github.com/glowingkitty/OpenMates/actions/runs/50794746391/job/156753637661)

## Still on Directus (not retired)

- The audit-policy check found activity and revision history for the trial
  workflow collections, administrator grants and daily inspiration defaults.
  The workflow and daily inspiration trials were rolled back on 20 Dec and
  the Directus item cache was cleared. The separately tested Rust atomic
  revision guard remains live.

- Transaction extensions, all fast (p95 under 60 ms):
  `workflow-runtime-transaction`, `chat-recovery-transaction`,
  `anonymous-usage-transaction`, `sub-chat-orchestration-transaction`,
  `workflow-authoring-transaction`, `embed-version-transaction`, and the
  remaining `chat-archive-transaction` operations. No traffic in the
  observation window, still called by Python: `project-task-sync`,
  `provider-spend-transaction`, `specification-transaction`,
  `storage-usage-metering`.
- Project Task snapshots and external-chat deletion reconciliation still use
  their Directus extension.
- `/users` creation, deletion and patches that include auth, permissions,
  account lifecycle, credit, generation or other fields outside the ordinary
  profile allowlist.
- Auth login for end users and internal callers, access-token validation and
  profile lookup through `/users/me`, and token refresh.
- `/items` writes for ordinary billing records, credits and settlement.
  Ordinary billing records have a separately permissioned writer in test.
  Signup and payment journeys use the release chat's isolated test-mode suite.
- Chat admission, send-queue mutations, credit reservation, other charge commits,
  recovery mutations, and embed version writes still use Directus extensions. Chat archive
  retention, workflow runtime and authoring transitions, and storage and
  provider metering also retain their legacy transaction paths.
- Dev CMS access logs between 19 Dec 21:32 and 20 Dec 12:33 UTC also show
  writes to `workflow_chat_notifications`, `workflow_encrypted_blobs`,
  `daily_inspiration_defaults`, `creator_income`, and `user_task_archives`.
  The logs show deletes against `browser_pool_claims`, `browser_pool`, and
  `messages` despite those tables being on the Python router's write list.
  The CMS logs alone do not identify the callers.

## Migration 0019 verification

- The isolated parity run on `f45a405dc5` passed the create, update and delete
  cases for both tables. See
  [Rust data layer parity](https://github.com/glowingkitty/OpenMates/actions/runs/50540053313).
- The 21:41 signup flush received HTTP 500 because the writer grants had not
  been applied. After the grants were applied, archived dev logs show 13
  successful Rust PATCH requests starting at 21:51 UTC. The CMS logs show
  zero requests for either table in the observation window.
- Archived dev logs show successful Rust reads for workflow chat deliveries.
  The write evidence for that table comes from the isolated parity run.

## Memory

Measured with `docker stats` on dev:

| When | Directus (`cms`) | Rust `data-layer` | Note |
|---|---|---|---|
| 19 Dec 19:40, all five areas on Rust | 381 MiB | 17 MiB | `cms` running since 15 Dec |
| 20 Dec 12:32, migration 0019 in use | 376 MiB | 17 MiB | Point-in-time sample, rounded to MiB |

Directus is one Node process that keeps serving the extensions above, so its
memory does not shrink per area. The per-area effect shows as Directus request
time instead: after the last area switch, Directus spends about 4 s per
12 minutes in total, mostly the extensions. The memory saving is measured once,
when Directus is removed. Earlier per-area memory readings were not taken.
