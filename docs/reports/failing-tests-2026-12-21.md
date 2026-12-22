# Failing tests, ranked by impact (21 Dec 2026)

Task: TASK-4070. Inventory taken from existing data only (no suite re-run):
hourly production smoke, daily production paid-chat and app-skill smokes, the
public status page (provider health), the CI coordinator queue (last 5 days),
GitHub Actions on `dev`, the PR 554 release gate, the nightly run archive and
the Apple CI jobs. Grouped by root cause, not by test.

## Data gaps found first

- **The nightly full run has not run since 25 Nov.** Its cron entry (and the
  provider-contract cron) is commented out as "PAUSED dev inference emergency".
  Every daily report since then is `blocked` with 0 jobs, so the last full
  numbers are from 25 Nov (480 of 1934 web E2E failed, 240 specs). Those are
  too old to rank individually; the list below uses the live sources instead.
  Re-enabling it is an owner decision (it was paused by an emergency).
- Most CI coordinator failures are candidate patches of active chats, not
  `dev` itself. Only failures on `dev`, on production, or repeated across many
  attempts are ranked.

## Ranked root causes

### 1. Production monitors and release journeys

| # | Root cause | Evidence | Owner / status |
|---|------------|----------|----------------|
| 1 | Release usage journey: billing charge returns 500 `transaction_failed` | `real-inference-release-usage-token-breakdown.spec.ts` failed 20 of 20 runs today; PR 554 gate "Verify isolated journey evidence" red (evidence missing for the merged head) | Rust data layer billing path, TASK-3572 (aca4, chat d7f1f948). Code run hanging on Processing: TASK-4933 (chat 431f405f). Coordinate, do not duplicate. |
| 2 | Release catalog-sources journey | `real-inference-release-catalog-sources.spec.ts` 12 of 12 failed today | TASK-2220 (9ea2) is iterating; cause to confirm |
| 3 | Production web search fails ("Search provider request failed") | Daily prod app-skill smoke red 19, 20, 21 Dec (green before) | Unowned: investigate here |
| 4 | Public status page shows "down" | Providers `inception` down since 20 Dec 13:14, `hetzner` and `openmates` down since 21 Dec 19:14; Vercel/API server "unknown" for 90 days | Unowned: check the health probes vs real outage |
| 5 | Guest reply smoke hit `anonymous_usage_limit` (HTTP 429) | Hourly prod smoke 22:05 (first red in 2 days) | Watch next runs; fix if the guest allowance pool is drained by the smoke itself |

### 2. Daily use and the 40C3 demo

| # | Root cause | Evidence | Owner / status |
|---|------------|----------|----------------|
| 6 | Rust crates CI red on `dev`: CLI catalog not re-synced after the electronics and 40C3 app-skill changes | `cli::catalog_tests::inventory_is_consistent_and_source_snapshots_are_current` (hash of `appSkills.ts` stale), runs on 20 and 21 Dec | **Fixing now in this task** (catalog sync, no test change) |
| 7 | iPhone web-mode shell | `OpenMatesTests/WebInterfaceShellTests` 9 of 16 red, `WebInterfaceShellUITests` 5 of 9 red, two `apple-ui` runs red on `912b0505` | TASK-410 (2025), TASK-1219 Apple CI queue (0f73) |
| 8 | Mac web-mode chat flow | `ChatFlowRealAccountUITests/testSplitViewLaunchLeavesRecentChatClosedUntilTapped` 6 of 7 red | TASK-2932 (28ed) |
| 9 | Watch voice-first and dictation | `components/watch-voice-first-preview.spec.ts` 10 of 16 red; Watch offline dictation unit tests | TASK-4806 (c986) |
| 10 | Voice recording / reconnect on web | `audio-recording.spec.ts` 4 of 4, `connection-resilience.spec.ts` 6 of 6 (last 20 Dec) | Owning sessions merged; re-check on `dev` and take over if still red |
| 11 | Embeds in messages | `components/grouped-result-preview.spec.ts`, `read-only-message-embed-flow.spec.ts`, `chat-message-timeline.spec.ts` | TASK-913 (8f2b), embed overlap chat 0d7d5e32 |

### 3. Flaky (pass and fail on the same code)

- `offline-draft-replay.spec.ts` 10 of 19, `watch-voice-first-preview` 10 of 16,
  `WebInterfaceShellTests` 9 of 16: timing-dependent. Make them deterministic
  once the owners above land their fixes.
- Real-model tests move to the shared Haiku/Sonnet test tier in TASK-6632
  (chat dc036dba); not duplicated here.

### 4. Old unit pile

- Vitest on `dev` (GitHub "Vitest: Unit Tests", 21 Dec): green.
- Full pytest, last known (18 Dec, TASK-6635): green except
  `test_example_chat_scaffold` (10 example chats missing; they must come from
  real CLI chats).
- The 25 Nov nightly list (handler instrumentation 86, newsletter publisher 49,
  websocket metadata dispatch 28, ...) predates the 18 Dec repair; re-measure
  when the nightly run is back.

## Order of work in this task

1. #6 Rust catalog (in progress).
2. #3 production web search, #4 status page probes, #5 guest allowance.
3. #10 voice web specs if still red on `dev`.
4. Hand findings for #1, #2, #7 to #11 to the owning chats.

## Fixed so far

| Root cause | Fix | Proof |
|---|---|---|
| Status page "down": Hetzner and the OpenMates cloud server probed without a key | Reported as not configured (69d9d41) | pytest `test_health_status_alerts.py` green, isolated CI |
| Rust crates CI red: stale CLI catalog snapshot | Catalog synced (2d1c905) | rust-check `openmates` green |
| Release usage journey 20/20 red: after the user allows the E2B upload, the continuation turn had no durable admission and the AI worker refused it ("Saved AI task lacks durable admission authority"), so the code run never answered | The paused turn stores its admission fields; the continuation inherits them as its root admission (same as memory-permission continuations). The usage poll stays below the 30/min rate limit of `chat-entries` | `real-inference-release-usage-token-breakdown.spec.ts` and `test_e2b_upload_consent_assistant_flow.py` green, isolated CI |
| `connection-resilience.spec.ts` orphan test hung: it wrote to the `messages` store that chats_db v34 renamed to `saved_messages_v34` | Spec resolves the physical store and fails fast on errors (test was wrong) | spec green, isolated CI |
| CI blocked for every chat: queued macOS jobs counted against the Linux CI slots, so Linux jobs never started | Linux slot count ignores queued macOS jobs (3a94a6a) | `scripts/tests/test_ci_coordinator.py` green |
| #10 `audio-recording.spec.ts` red: the CI stack has no speech-to-text key (session.error closed the bar), assertions predated the compact recording bar, and Escape during a pending correction collapsed the composer and parked the user's draft as a card (product bug: the composer swallowed Escape, then RecordAudio's cancel+close ran the cleanup twice and the second marked the composer dismissed) | Realtime transcription mock and spec-aligned assertions (test was wrong); composer leaves Escape to the recorder and keeps the draft open after a correction cancel (a0f61f0) | `audio-recording.spec.ts` green, isolated CI run 51068969880 |

Follow-ups logged: the E2B consent system rows reach the model as plain system rows and break the next Anthropic turn (TASK-2923, owned by the Code app chat); connected-account permission continuations have the same admission gap (own Task); the Brave health check misses monthly quota exhaustion.
