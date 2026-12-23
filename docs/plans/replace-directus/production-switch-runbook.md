# Production: switch proven Rust areas on, one at a time

Owner decision (21 Dec): production runs every area
that is proven on dev on Rust; only unproven parts stay on Directus. Switch one
area at a time through the OpenMates CLI only, with a live check right after
and a one-setting rollback ready.

## Why a release is needed

v0.36 has no Rust data service on production: no published `openmates-data-layer`
image, no `data-layer` service in the release compose, no workload logins, and
no CLI command to set them up. The next release adds these, off by default.
After that release every switch is a runtime setting; no further release is
needed per area.

## What "proven" means

1. The area passes the full-schema parity workflow (Rust and Directus give the
   same result on the real schema), and
2. it has run on dev on Rust with no data-layer errors.

## Proven areas, in switch order

Read-only areas first, then writes, then account and billing. `--area` names
are the catalog names (`config/data-layer-areas.json`).

| # | Area (`--area`) | What moves to Rust | Settings |
|---|---|---|---|
| 1 | `reads` | Items reads, all collections | `OPENMATES_DATA_ITEMS_BACKEND=rust`, `OPENMATES_DATA_ITEMS_COLLECTIONS=*` |
| 2 | `chat` | Chat message window and sync feed | `OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND`, `OPENMATES_CHAT_SYNC_FEED_BACKEND` |
| 3 | `privacy-snapshot` | Personal Memory snapshot | `OPENMATES_PRIVACY_SNAPSHOT_BACKEND` |
| 4 | `workflow-authoring-reads` | Workflow authoring reads | `OPENMATES_WORKFLOW_AUTHORING_READ_BACKEND` |
| 5 | `embed-scoped-reads` | Scoped embed reads | `OPENMATES_EMBED_SCOPED_READ_BACKEND` |
| 6 | `chat-recovery-status` | Recovery status reads | `OPENMATES_CHAT_RECOVERY_STATUS_BACKEND` |
| 7 | `chat-queue-reads` | Send queue reads | `OPENMATES_CHAT_QUEUE_READ_BACKEND` |
| 8 | `server-admin-projection` | Admin projection | `OPENMATES_SERVER_ADMIN_PROJECTION_BACKEND` |
| 9 | `writes` (+ `voice`, `files`) | Ordinary item writes (chats, messages, embeds, uploads, Projects, …) | `OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=<list>` |
| 10 | `workflow-writes` | Workflow records | `OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS=<list>` |
| 11 | `workflow-run-status` | Latest run status | `OPENMATES_WORKFLOW_RUN_STATUS_BACKEND` |
| 12 | `chat-message-version` | Message version bumps | `OPENMATES_CHAT_MESSAGE_VERSION_BACKEND` |
| 13 | `chat-sync-retention` | Sync retention | database flag `openmates_chat_sync_retention.use_rust` |
| 14 | `sync-hints` | Sync commit hints | `OPENMATES_SYNC_HINTS_BACKEND` |
| 15 | `email-feedback` | Email delivery feedback | `OPENMATES_EMAIL_FEEDBACK_BACKEND` |
| 16 | `server-admins` | Admin grants | `OPENMATES_SERVER_ADMIN_WRITE_BACKEND` |
| 17 | `account-profile` | Account profile writes | `OPENMATES_ACCOUNT_PROFILE_WRITE_BACKEND` |
| 18 | `session-revocation` | Durable session revocation | `OPENMATES_SESSION_REVOCATION_BACKEND` |
| 19 | `personal-charge-write` | Personal credit charges | `OPENMATES_PERSONAL_CHARGE_WRITE_BACKEND` |

All single-key settings take the value `rust`.

Second wave: these went on Rust on dev on 21 Dec and are proven once they have
run there for a day without errors. Switch them on production only after that:
`account-security-metadata`, `inference-dispatch-receipt`,
`project-task-sync-snapshot`, `project-task-chat-deletion`.

Third wave: every one of these passed parity on 22 Dec (run on 95046f3, all
34 area proofs green) and went on Rust on dev that day in two batches. Switch
them on production after a day on dev without errors and a green isolated e2e
run with `--data-layer rust`:
- billing: `billing-items`, `personal-refund`, `personal-charge-read`,
  `provider-spend`, `storage-metering`;
- auth and remaining writes: `account-session-refresh` (dev since 22 Dec,
  00:30 UTC), `account-session-login`, `account-access-identity`,
  `specification-write`, `chat-queue-dispatch`, `inference-outbox-release`,
  `workflow-run-admission`.

Fourth wave: these went on Rust on dev on 22 and 23 Dec, after full-schema
parity passed. Every area in the catalog runs on Rust on dev since the morning
of 23 Dec, and a 30-minute trial (09:44-10:15 UTC) with Directus stopped served real dev traffic without one
Directus call. Switch them on production after a day on dev without errors,
in this order:
- chat hot path: `chat-turn-admission`, `chat-queue-revision`,
  `chat-inference-lifecycle`, `sub-chat-orchestration`, `anonymous-usage`,
  `embed-version`, `chat-archive`, `chat-metadata-recovery`;
- recovery: `chat-recovery-jobs`, `chat-recovery-producers`,
  `chat-recovery-outputs`, `chat-recovery-output-reads`, `chat-recovery-legacy`;
- workflows: `workflow-runtime` (needs migration 0104), `workflow-authoring-write`;
- account and billing, last: `account-settings`, `account-safety`,
  `account-signup`, `account-billing`, `storage-billing`,
  `account-credentials`, `account-deletion`.

On dev, several areas switch with one restart:
`python3 scripts/data_layer_dev.py switch --area A --area B --to rust --session <id>`.

End-to-end proof, 22 Dec: isolated e2e with every area on Rust
(`DATA-LAYER-RUST-ON areas=37`, harness ee6d09fc) passed signup with Stripe,
buy credits, gift card redemption, backup-code login, recovery-key login and
the real-model release chat. Rerun with
`ci_coordinator.py submit --mode e2e --data-layer rust --spec <spec>`.

## Procedure on the production host

```bash
openmates server data-layer status
openmates server data-layer provision --area <area> --yes
openmates server data-layer switch --area <area> --to rust --yes
# rollback, one setting:
openmates server data-layer switch --area <area> --to directus --yes
```

The switch runs the live check by itself: the data layer is reachable from the
api, `/v1/health` is ok, and api and workers log no data-layer errors for 60 s.
After each area, also check the product path it serves (for example open a
chat after `chat`, send a message after `writes`, and after
`personal-charge-write` confirm that one real charge leaves exactly one usage
row). On any failure, roll back that area and stop.

## Dev watch item

On 21 Dec at 17:31 one `GET /v1/user-tasks` read returned 400 from the items
gateway (two log lines, one request). Every query shape the task code builds
returns OK now and it has not recurred; the stored log line is truncated, so
the filter is unknown. Watch for a repeat before switching `reads` on production.
