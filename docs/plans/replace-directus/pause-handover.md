# Directus migration handover

TASK-3572 is paused by the owner until the Codex weekly reset on 27 December at 12:29:58 UTC. Continue from the existing Task and worktree. Keep the legacy branches and per-area rollback settings until each area has been stable and shipped.

## Dev

- The Rust Items gateway handles all routed reads, the approved ordinary write collections and the separate workflow write collections. Chat hot windows and sync feed, voice, file records, Projects, delivery and funnel writes run on Rust.
- Independent dev switches on Rust cover server admin grants and projection, the Personal Memory snapshot, email delivery feedback, account profile writes, workflow authoring reads and latest run status, durable session revocation, sync commit hints, scoped embed reads, recovery status, queue reads, message version bumps, and chat sync retention. Sync retention uses the database singleton.
- The API, workers and scheduler use the Rust Personal charge writer. The additive fix uses the internal user UUID independently of the account reference. Dedicated debit and refund checks passed in E2B and against the full CI schema. At `37a3540` on dev a real charge deducted one credit, wrote one encrypted Code usage row and returned the same receipt on replay. The disposable account was removed. Refund, billing items, and the charge receipt reader retain their legacy dev routes.
- Pending work outside the billing fix and handover is in session `aca4`.

## Resume in this order

1. Read the Task and retirement list, recover the worktree and reconcile exact runtime and test results. Confirm the protected billing journey with the release chat before any other billing cutover.
2. Finish proof for published account, Specification, Project Task, storage, and inference-receipt workloads. Resolve the full-schema failures in account refresh, login, Specification writes and provider spend. Verify the drafted identity, workflow admission, queue dispatch and outbox release independently.
3. Finish account lifecycle and remaining user writes, then workflow runtime and authoring transitions, chat admission, queue revisions, recovery and embed writes.
4. Finish Team, anonymous and storage billing with the release chat. Remove runtime startup dependencies and prove normal operation with Directus stopped and Postgres running.

## PR 554 production settings

Audited release source `15644e302e` and the prior production baseline `84970596d9`. On the standard release path none of the backend migration areas switches on. Keep every routing selector below **unset**, which selects Directus. The release templates and official-cloud overlay contain no activation settings. Production keeps its existing runtime environment file, and the release does not copy dev's settings.

```text
OPENMATES_ACCOUNT_PROFILE_WRITE_BACKEND
OPENMATES_ACCOUNT_SECURITY_METADATA_BACKEND
OPENMATES_ACCOUNT_SESSION_LOGIN_BACKEND
OPENMATES_ACCOUNT_SESSION_REFRESH_BACKEND
OPENMATES_ANALYTICS_READ_BACKEND
OPENMATES_ANALYTICS_ROLLUP_BACKEND
OPENMATES_ANALYTICS_WRITE_BACKEND
OPENMATES_BILLING_ITEMS_BACKEND
OPENMATES_CHAT_CLEANUP_BACKEND
OPENMATES_CHAT_MESSAGE_VERSION_BACKEND
OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND
OPENMATES_CHAT_PREFERENCES_READ_BACKEND
OPENMATES_CHAT_PREFERENCES_WRITE_BACKEND
OPENMATES_CHAT_QUEUE_READ_BACKEND
OPENMATES_CHAT_RECOVERY_STATUS_BACKEND
OPENMATES_CHAT_SYNC_FEED_BACKEND
OPENMATES_DATA_ITEMS_BACKEND
OPENMATES_EMAIL_FEEDBACK_BACKEND
OPENMATES_EMBED_SCOPED_READ_BACKEND
OPENMATES_HEALTH_EVENTS_READ_BACKEND
OPENMATES_HEALTH_EVENTS_WRITE_BACKEND
OPENMATES_INFERENCE_DISPATCH_RECEIPT_BACKEND
OPENMATES_INSPIRATION_AUDIT_DELETE_BACKEND
OPENMATES_INSPIRATION_COUNTER_BACKEND
OPENMATES_INSPIRATION_DEFAULTS_BACKEND
OPENMATES_INSPIRATION_DEFAULTS_WRITE_BACKEND
OPENMATES_INSPIRATION_POOL_WRITE_BACKEND
OPENMATES_ONBOARDING_WRITE_BACKEND
OPENMATES_PERSONAL_CHARGE_READ_BACKEND
OPENMATES_PERSONAL_CHARGE_WRITE_BACKEND
OPENMATES_PERSONAL_CHAT_DRAFT_BACKEND
OPENMATES_PERSONAL_REFUND_BACKEND
OPENMATES_PRIVACY_SNAPSHOT_BACKEND
OPENMATES_PROJECT_TASK_CHAT_DELETION_BACKEND
OPENMATES_PROJECT_TASK_SYNC_SNAPSHOT_BACKEND
OPENMATES_PROVIDER_SPEND_BACKEND
OPENMATES_REMINDERS_CREATE_BACKEND
OPENMATES_REMINDERS_OWNER_READ_BACKEND
OPENMATES_REMINDERS_OWNER_WRITE_BACKEND
OPENMATES_REMINDERS_SYSTEM_READ_BACKEND
OPENMATES_REMINDERS_SYSTEM_WRITE_BACKEND
OPENMATES_SERVER_ADMIN_PROJECTION_BACKEND
OPENMATES_SERVER_ADMIN_WRITE_BACKEND
OPENMATES_SESSION_REVOCATION_BACKEND
OPENMATES_SPECIFICATION_WRITE_BACKEND
OPENMATES_STORAGE_METERING_BACKEND
OPENMATES_SYNC_HINTS_BACKEND
OPENMATES_UPLOAD_IMAGE_INDEX_BACKEND
OPENMATES_USER_EXISTENCE_BACKEND
OPENMATES_USER_INSPIRATIONS_OPEN_BACKEND
OPENMATES_USER_INSPIRATIONS_READ_BACKEND
OPENMATES_USER_INSPIRATIONS_WRITE_BACKEND
OPENMATES_WORKFLOW_AUTHORING_READ_BACKEND
OPENMATES_WORKFLOW_RUN_STATUS_BACKEND
```

| Other control | Production after release |
|---|---|
| `OPENMATES_DATA_ITEMS_COLLECTIONS` | Unset, no read allowlist |
| `OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS` | Unset, no write allowlist |
| `OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS` | Unset, no workflow write allowlist |
| `OPENMATES_DATA_WRITE_ACCOUNTABILITY` | Unset, private writer configuration |
| `OPENMATES_DATA_ENV_FILE`, `OPENMATES_DATA_URL`, workload `OPENMATES_DATA_*_DATABASE_URL` and `OPENMATES_DATA_*_TOKEN` | Unset on the standard release path |
| Compose profile `rust-data-layer` and optional `docker-compose.data-layer.yml` overlay | Disabled and unselected |
| `openmates_chat_sync_retention.use_rust` | False if the migration/table exists; the standard path leaves it absent |

No manual change is needed when these keys are absent. Since the updater preserves existing overrides, inspect the registered production installation before updating. For any explicitly configured selector or collection override in this inventory, run `openmates server env unset <EXACT_KEY> --yes` on that host and use the normal release update to recreate the services. If `COMPOSE_PROFILES` explicitly includes `rust-data-layer`, remove only that profile with `openmates server env set COMPOSE_PROFILES --value '<remaining profiles>'`, or unset the key if it was the only profile. If someone manually added the optional overlay, omit it from the standard release invocation. A nonstandard pre-existing retention singleton with `use_rust = true` must be reset to false. This Task did not connect to production or change its settings.

### Optional workload activation keys

All 57 database URL keys below are unset on the standard production release path. The optional Rust service uses these settings for its workload connections. Credentials and corresponding service tokens remain unset.

```text
OPENMATES_DATA_ACCOUNT_PROFILE_DATABASE_URL
OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_DATABASE_URL
OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_DATABASE_URL
OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_DATABASE_URL
OPENMATES_DATA_ANALYTICS_READ_DATABASE_URL
OPENMATES_DATA_ANALYTICS_ROLLUP_DATABASE_URL
OPENMATES_DATA_ANALYTICS_WRITE_DATABASE_URL
OPENMATES_DATA_AUDIT_DATABASE_URL
OPENMATES_DATA_BILLING_ITEMS_WRITE_DATABASE_URL
OPENMATES_DATA_CHAT_CLEANUP_DATABASE_URL
OPENMATES_DATA_CHAT_MESSAGE_VERSION_DATABASE_URL
OPENMATES_DATA_CHAT_MESSAGE_WINDOW_DATABASE_URL
OPENMATES_DATA_CHAT_PREFERENCES_DATABASE_URL
OPENMATES_DATA_CHAT_PREFERENCES_WRITE_DATABASE_URL
OPENMATES_DATA_CHAT_QUEUE_READ_DATABASE_URL
OPENMATES_DATA_CHAT_RECOVERY_STATUS_DATABASE_URL
OPENMATES_DATA_CHAT_SYNC_FEED_DATABASE_URL
OPENMATES_DATA_CHAT_SYNC_RETENTION_DATABASE_URL
OPENMATES_DATA_DATABASE_URL
OPENMATES_DATA_COUNTER_DATABASE_URL
OPENMATES_DATA_EMAIL_FEEDBACK_DATABASE_URL
OPENMATES_DATA_EMBED_SCOPED_READ_DATABASE_URL
OPENMATES_DATA_HEALTH_DATABASE_URL
OPENMATES_DATA_HEALTH_WRITE_DATABASE_URL
OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_DATABASE_URL
OPENMATES_DATA_ITEMS_DATABASE_URL
OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL
OPENMATES_DATA_ONBOARDING_DATABASE_URL
OPENMATES_DATA_PERSONAL_CHARGE_READ_DATABASE_URL
OPENMATES_DATA_PERSONAL_CHARGE_WRITE_DATABASE_URL
OPENMATES_DATA_PERSONAL_CHAT_DRAFT_DATABASE_URL
OPENMATES_DATA_PERSONAL_REFUND_DATABASE_URL
OPENMATES_DATA_POOL_WRITER_DATABASE_URL
OPENMATES_DATA_PRIVACY_SNAPSHOT_DATABASE_URL
OPENMATES_DATA_PROJECT_TASK_CHAT_DELETION_DATABASE_URL
OPENMATES_DATA_PROJECT_TASK_SYNC_SNAPSHOT_DATABASE_URL
OPENMATES_DATA_PROVIDER_SPEND_READ_DATABASE_URL
OPENMATES_DATA_PROVIDER_SPEND_WRITE_DATABASE_URL
OPENMATES_DATA_REMINDERS_CREATE_DATABASE_URL
OPENMATES_DATA_REMINDERS_OWNER_WRITE_DATABASE_URL
OPENMATES_DATA_REMINDERS_READ_DATABASE_URL
OPENMATES_DATA_REMINDERS_SYSTEM_DATABASE_URL
OPENMATES_DATA_REMINDERS_SYSTEM_WRITE_DATABASE_URL
OPENMATES_DATA_SERVER_ADMIN_DATABASE_URL
OPENMATES_DATA_SERVER_ADMIN_PROJECTION_DATABASE_URL
OPENMATES_DATA_SESSION_REVOCATION_DATABASE_URL
OPENMATES_DATA_SPECIFICATION_WRITE_DATABASE_URL
OPENMATES_DATA_STORAGE_METERING_DATABASE_URL
OPENMATES_DATA_SYNC_HINTS_DATABASE_URL
OPENMATES_DATA_UPLOAD_IMAGE_INDEX_DATABASE_URL
OPENMATES_DATA_USER_EXISTENCE_DATABASE_URL
OPENMATES_DATA_USER_INSPIRATIONS_DATABASE_URL
OPENMATES_DATA_USER_INSPIRATIONS_OPEN_DATABASE_URL
OPENMATES_DATA_USER_INSPIRATIONS_WRITE_DATABASE_URL
OPENMATES_DATA_WORKFLOW_AUTHORING_READ_DATABASE_URL
OPENMATES_DATA_WORKFLOW_RUN_STATUS_DATABASE_URL
OPENMATES_DATA_WRITER_DATABASE_URL
```

## Billing browser evidence

The canonical `usage-token-breakdown` test passed in E2B against dev with API `8427416098` and data layer `37a3540ca7`. The test ran the Code skill, opened its billing receipt, and matched 38,322 system tokens, 498 user tokens, and 2,245 skill tokens to the recorded total of 41,065 input tokens. The earlier protected isolated run stopped at the consent prompt. The earlier dev run reached the billing assertions but its isolated release wrapper failed when it attempted to configure the model through localhost.
