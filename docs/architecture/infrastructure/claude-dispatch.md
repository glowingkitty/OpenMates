---
status: active
last_verified: 2026-11-02
key_files:
- scripts/claude_dispatch.py
- backend/scripts/check_prod_chat_failures.py
- backend/core/api/app/utils/claude_issue_dispatch.py
- backend/core/docker-compose.override.yml
---

# Claude chat dispatch (admin issue reports and production chat failures)

Two automations open a new Claude Code chat on the dev-server Remote Control
bridge, so the chat shows up in the owner's Claude app and can ask the admin
for input there. Both go through `scripts/claude_dispatch.py`, which runs from
the canonical checkout through cron and opens each chat as its own tab
(named after the chat title) in the persistent zellij session `claude`:

```bash
zellij --session claude action new-tab --name "<title>" -- \
  claude --remote-control "<title>" --model <model> --effort <effort> --permission-mode auto "<prompt>"
```

Admin issue reports and AI test-user investigations share the scheduled-chat
usage policy. Above 30% Claude usage remaining, the issue default is
`claude-opus-5-5` at `medium` effort (`CLAUDE_DISPATCH_ISSUE_MODEL`,
`CLAUDE_DISPATCH_ISSUE_EFFORT`). At 30% or less, they use `gpt-6.2-sol`.
If Codex is exhausted, the issue waits in the pending queue and the owner gets
one capacity notice per exhausted limit window. Production
chat-failure chats and every other chat started through `launch_claude_chat`
(the private voice connector, daily-meeting decision handovers) default to
`claude-opus-5-5` at `medium` effort (`CLAUDE_DISPATCH_MODEL`, `CLAUDE_DISPATCH_EFFORT`).

Effort cap (owner, 2026-11-22): no chat runs above `medium`. `cap_effort` lowers
`high`, `xhigh`, `max` and unknown values, including environment overrides and
queued starts. A resumed chat (waiter, WIP wake-up, connector reopen) keeps its
original effort from its transcript (`chat_effort`), capped at `medium`.

Engine routing uses the weekly Claude reading from `scripts/claude_usage_guard.py`
and the owner’s explicit model choice. With more than 30% left, the host keeps Opus
for complex work and Sonnet for simple work. At 30% or less, new chats default to
`gpt-6.2-sol`. Security and encryption stay on Claude above 10% remaining. A model
the owner names always wins.

The reserve shrinks as the weekly reset nears (owner, 2026-12-06), for Claude and
Codex alike, because unused usage is lost at the reset (`claude_weekly_model.reserve_left`):
10% is kept for essential work until 3 days before the reset, 3% within the last
3 days, and nothing in the last 24 hours. Within 3 days of a reset, a new chat without
a named model goes to the engine whose usable leftover (above its current reserve)
expires first (`expiring_engine`), even below the 30% switch; security and encryption
work still stays on Claude, and Codex is chosen only while it can run a turn.

OpenMates pauses at 25% or less weekly Claude usage left (owner, 2026-12-06 18:07;
other projects come first; `scripts/openmates_pause.py`).
The usage guard tells each active OpenMates chat (Claude and Codex) once per weekly
window to finish its current step, write a handover into its Task, park and send no
further turns. Until the weekly reset no OpenMates chat is woken (waiters, held
prompts, WIP safety, recovery watchdog, resumes), new OpenMates starts queue, and the
owner's connector messages to OpenMates chats queue and are delivered after the
reset. A start or message with `[override usage: reason]` goes through and exempts
that chat; a `STOP` message always goes through; the live voice call is exempt.
Other projects keep running down to the owner's hard stop. host_status and
chats_status show the rule's state ("OpenMates paused: Claude usage <=25% ...").

Below the reserve, active Claude work writes its handover on the Task at the
next turn boundary. The lifecycle suppresses Claude wake-ups and sends stopped
work with a saved handover to a fresh Codex chat. It keeps the workspace and Task
and archives the source chat. A stopped chat without a saved handover waits.
The live voice call is exempt. The host can designate one already-running job
to finish in the current weekly window. That designation expires at reset.

At 1% weekly Codex usage remaining, the host gives running Codex chats across
projects a same-worktree handover instruction. Codex finishes the current small
step, publishes verified work through the normal workflow, and preserves the
rest in a local checkpoint or the existing task branch. The handover command
records the worktree note and queues the successor. The lifecycle retires the
source; the usage guard waits for its process to exit before opening the
successor in the original terminal session and worktree. OpenMates session and
Task ownership follow the successor when present. Queue records are under
`~/.cache/openmates/usage-guard/codex-handovers/`; the guard logs the transfer
and sends one Discord notice per launch.

Claude can take over with more than 5% remaining. The takeover may proceed
during the normal wind-down above that boundary. At or below 5% the Claude
reserve is for voice calls. A queued takeover is retried against fresh usage
readings and can run on Codex if its weekly window resets first and it has
usable capacity. An authenticated usage override exempts the source from
automatic handover; a lower Claude floor alone does not grant access to the
voice reserve.

Claude usage comes from the account endpoint, with a Claude Code statusline reading
up to five minutes old available during endpoint errors. Codex usage comes from
the local app server's account API and is shared for up to four minutes. A
would-be usage refusal refreshes the provider immediately. The connector shows
the age of each reading in `host_status`. Held starts and Codex chats waiting on
a usage reset retry when current capacity returns.

Marco can add `[override usage: reason]` to `start_chat` or `send_message` via the
authenticated connector. The broker audits the reason, and
`owner-overrides/audit.jsonl` in the usage-guard folder records who, when, which
chat and why. The marker is stripped before the chat reads the text. The override
preserves the chosen engine and lifts both the reserve and the default 5% hard
stop for Claude and Codex (starts, messages, reopens and queued entries), and
that chat stays exempt. Marco can still set a hard stop for the chat
with `[usage floor: N%]`. The usage guard tells affected chats to stop safely
when they reach that floor.

Old chats are never woken on their own (owner, 2026-12-06, `scripts/chat_wake_policy.py`):
when a chat's wait ended more than 12 hours ago, or its Task is done, cancelled or taken
over by another chat, neither the waiter delivery nor the recovery watchdog types into
or reopens it. The chat is listed instead (stalled list, watchdog daily list) for Marco
or the orchestrator to decide: resume, hand over or archive.

Codex chats (`scripts/codex_chats.py`): `gpt-6.2-sol` by default, `gpt-6.2-astra` only
when named, effort fixed at `medium`, opened as a tab of the `claude` zellij session with
`OPENMATES_CHAT_ID` (= `CLAUDE_CODE_SESSION_ID`) so sessions, waiters, pushes and Task
links work unchanged. They share the running-chat cap (`claude_idle_chats admit`), are
stopped by the lifecycle after their ✅/❓ push like Claude chats (`codex_chats.reap`), and
are mirrored as Claude-format transcripts (`~/.openmates/codex-chats/transcripts/`) for
list_chats, chat_detail and the briefing. They obey the same rules: `AGENTS.md` is
generated from `CLAUDE.md`, rules and skills (`scripts/agents_md.py`; `sessions.py deploy`
regenerates it in every deploy, so a rule change never leaves it stale on dev; CI
`agents-md-sync.yml` fails on drift), and the fixed `.codex/hooks.json` sends every Codex
hook event to `scripts/codex_hook_adapter.py`, which runs the matching hooks of
`.claude/settings.json` (apply_patch is split into one Edit/Write payload per file) plus
two built-in guards (sub-agents keep model and medium effort; the Codex hooks and config
cannot be changed or switched off from a chat). Git hooks, the deploy freeze and the push
rules in `agent_question.py` are engine-independent already. `codex_setup.py check`
must pass before a Codex chat starts; a stale `AGENTS.md` only warns there, it never
refuses a start (owner, 23 Nov).

### Screenshot delivery

Claude Code's app uses its Remote Control connection to submit image blocks.
The connector reads those blocks and saved push proof through `view_attachment`.
Connector starts and follow-ups can take inline image bytes or a reference to an
existing push or chat attachment. The broker keeps the original upload in the
host owner's private attachment directory. Claude Code can open those files with
`Read` when the connector uses its text-only launch or relay.

Codex starts and resumes attach the files with the CLI's `--image` option. For
a running terminal chat the connector pastes each local path separately, which
the Codex composer turns into an image attachment. App-server clients can submit
`image` or `localImage` items in a turn. The Codex transcript mirror exposes
embedded image blocks to the connector's existing attachment viewer. When a
client can only send a path, Codex can open the original with its image viewer.

### Discord push eligibility

The shared sender checks eligibility before posting and again before retrying a
queued push. A completion push (✅) requires the full result to be live and
verified, with no open work or waits. The sender checks registered waiters,
active CI, background commands and results, and available workspace state.
OpenMates also checks that the linked Tasks are Done. A checkout configured
for Git-based completion instead verifies that the chat's supplied
`--merged-revision` is on the configured remote-tracking branch. The chat supplies a private
verification note and attaches required visual evidence. If a browser check is
still running, the helper returns an error to the chat and sends nothing.

A needs-input push (❓) requires one question and a recommendation when only
Marco can unblock the chat. A question covered by an existing owner decision
is refused. A parked push (⏸️) requires a registered wait or blocked Task and
an explicit reason the pause deserves Marco's attention. A paused chat keeps
its work and can resume. For example, a release waiting for tomorrow's usage
reset can send ⏸️ if Marco is expecting it today.

Progress and milestones belong in the Task or chat. The push contains only
the short title, plain-language text and relevant private proof.

The Claude app's Remote Control sessions belong to Claude Code. Forward images
from that app to a Codex chat through the connector. Native Codex app access uses
the Codex host connection.

Fable (`claude-fable-5-2`) is never a default: `launch_claude_chat` refuses it
unless the caller relays an explicit user request (`explicit_model=True`), also
when an environment override names it, and marks such chats with
`OPENMATES_FABLE_REQUESTED=1`. The `fable-guard` SessionStart hook
(`scripts/fable_guard.py`) catches Fable chats started any other way and makes
them stop and ask the user before any work; a prompt naming Fable confirms it.
Each launch is logged with its model in `logs/claude-dispatch/launches.jsonl`.

Chats are interactive sessions, not `claude --bg` jobs. Background jobs are
retired after about 8 hours idle at a prompt, so a chat waiting for the admin's
answer went offline in the Claude app and could not be resumed there. A tab
stays connected until it is closed. If the `claude` zellij session is missing
or exited, the dispatcher recreates it with a `remote-control` tab running the
`claude remote-control` bridge (for chats started from the app). It sets
`XDG_RUNTIME_DIR` because cron lacks it and zellij would not see the live session.

Before a tab opens, `launch_claude_chat` asks the chat lifecycle for room
(`claude_idle_chats.py admit`, cap of running chat processes). When the cap is
full, the chat waits in `logs/claude-dispatch/pending/` and the caller gets
`ChatQueued`. The lifecycle timer drains that queue oldest first when slots
open. The cap counts both Claude and Codex chats. An owner can skip the cap
with the connector's `start_chat` using `run="now"` or with
`python3 scripts/force_chat.py start --title T --prompt P`. Details:
[dev-host-resources.md](dev-host-resources.md).

Prompts are built only from validated identifiers and server-defined labels.
No report text or log message text is ever put into a prompt. The chat reads
those details itself through the debug tooling and treats them as data.

## 1. Admin issue report → Claude chat (development server)

1. On the development web app (`isDevEnvironment()`), admins see **Send to
   Claude chat directly** in Report Issue. It is on by default and can be
   switched off for each report.
2. `POST /v1/settings/issues` with `send_to_claude_chat=true` calls
   `handoff_admin_issue()`. It only acts when the user is an admin **and**
   `SERVER_ENVIRONMENT=development`; it fails closed otherwise. It atomically
   writes `issue-<SHORT>.json` (`kind`, `issue_id`, `short_issue_id`,
   `queued_at`) to `CLAUDE_DISPATCH_QUEUE_DIR`.
   - That directory exists only through the dev compose override:
     `logs/claude-dispatch/queue` → `/app/claude-dispatch-queue`.
   - The issue row gets `agent_action=claude_chat` and
     `agent_status=queued|unavailable`.
   - The response returns `claude_chat_status`, which the confirmation page
     shows.
3. Cron `* * * * *` runs `claude_dispatch.py issues`. It validates the IDs,
   opens one chat per issue (at most 3 per run) with `/debug-issue <id> --env
   dev`, and moves the file to `logs/claude-dispatch/processed/{ok,failed}/`.

## 2. Hourly production chat-failure check

Cron `17 * * * *` runs `claude_dispatch.py prod-errors`. That runs
`backend/scripts/check_prod_chat_failures.py` in the dev `api` container,
which queries production OpenObserve through the Admin Debug API
(`/o2/search`, Vault key `admin_debug_cli.prod_api_key`).

The check uses only signals that users cannot fake:

| Source | Counts as a failure | Why it is trustworthy |
| --- | --- | --- |
| Traces | `ai_terminal_class` in failed_before_main/failed_during_main/billing_failed/soft_limited/worker_interrupted, or `ai_status_class=error` on a user-facing phase | Structured attributes set by server code from reviewed enums (`ai_observability.py`) |
| Logs | `ERROR`/`CRITICAL` JSON lines whose logger `name` is one of the allowlisted chat-pipeline loggers on `app-ai-worker`, `app-ai-routing-worker` (or the API `message_received_handler`) | The logger name and level are set by the JSON formatter, not by message text |

Rules the check follows:

- It never matches free text. The API logs request query strings verbatim, so
  a `LIKE '%marker%'` search can be triggered by anyone who sends a request.
- Provider, tool and `main.iteration` span errors are reported as **context**
  only. They usually recover through fallbacks and never open a chat on their
  own.
- It does not use the `[CHAT_FAILURE_EMAIL]` alert as a signal, because
  `failure_stage()` also reacts to error strings in model output.
- Log messages are reduced to a one-way fingerprint (logger + normalized
  shape). Only fingerprints, labels, counts, trace IDs and task IDs leave the
  checker.

When new impact fingerprints appear (24 h cooldown per fingerprint, state in
`logs/claude-dispatch/prod-errors-state.json`), one chat is opened with the
following instructions:

- investigate against `origin/main`;
- fix on dev when the cause is clear;
- ask the admin in the chat when the cause is unclear, risky, needs a
  production change or needs a product decision.

If a query fails, the run exits 2 and writes an `error` report; it is never
treated as "no failures". Every run writes
`logs/nightly-reports/prod-chat-failures.json` for the daily meeting.

## Operations

```bash
# crontab (dev server)
* * * * * cd /home/superdev/projects/OpenMates && python3 scripts/claude_dispatch.py issues >> logs/claude-dispatch/cron.log 2>&1
17 * * * * cd /home/superdev/projects/OpenMates && python3 scripts/claude_dispatch.py prod-errors >> logs/claude-dispatch/cron.log 2>&1

python3 scripts/claude_dispatch.py prod-errors --dry-run   # check without opening a chat
tail logs/claude-dispatch/launches.jsonl                    # launched chats
```

Resume a dispatched chat from the Claude app (it keeps its title) or on the
server with `zellij attach claude` and switch to its tab. Close the tab (or
`/exit`) when the chat is finished; chats are not retired automatically.

## AI test-user reports

Owner, 23 Nov 2026: after each daily run, `scripts/ai_test_users_triage.py` sorts every
issue (kept findings grouped by cause per environment):

- Clear functional errors start a chat by themselves: console errors or exceptions, hangs
  or timeouts, raw JSON or code shown instead of an embed, failed sends, crashes, broken
  flows. The run calls `claude_dispatch.launch_test_user_chat(issue_id, short_id, env)`
  directly (same title, prompt, small-fix scope and daily cap as the queue path).
- Subjective UI, design or wording findings, slow but finished answers and findings the
  environment may explain (suspect) never start a chat. The run message lists them as
  waiting for Marco's approval; `python3 scripts/ai_test_users.py debug --env <env> --issue
  <short>` starts the chat once he approves (outside the daily cap).
- Before a chat starts, open OpenMates Tasks, running Claude chats (`agent_peers.peers`) and
  the debug chats the pipeline started in the last 2 days
  (`~/.openmates/ai-test-users/debug-chats.jsonl`) are checked for the same issue id, short
  id or a similar title; a match is linked in the message instead of a new chat. When the
  Tasks cannot be listed, no chat starts and the message says so.
- `python3 scripts/ai_test_users.py message --run <run-id>` is a dry run of a run's message
  (routes and coverage are real; nothing starts).

Issue requests in `queue/` may also carry `"origin": "ai_test_user"` and `"env": "dev"|"prod"`
(any other origin is rejected), written with
`claude_dispatch.queue_test_user_issue(issue_id, short_id, env)` (atomic write).

Rule: an AI test user never triggers feature work or large changes. Its investigation chat
(`AI test user issue <short>: investigate`) uses `ai_user_issue_prompt`: it classifies the
report first and implements only a small, clear bug; features, design/wording opinions,
product decisions, large changes and architecture decisions become one OpenMates Task for the
owner (label `ai-test-users`) and the chat stops without editing code. Such chats never ask
the owner questions mid-chat.

- Cap: at most 3 such chats per UTC day (`test-user-issues-state.json` next to the launch
  log). Above it the queue file moves to `processed/deferred/` and the launch log records a
  `deferred` line; the run message shows a deferred issue as "no debug chat yet".
- Enforcement: the chat starts with `OPENMATES_CHANGE_SCOPE=small-fix`. `sessions.py start`
  stores `change_scope` on the session (never dropped afterwards) and `sessions.py deploy`
  refuses when `scripts/change_scope.py` finds more than 6 changed files, more than 150
  changed non-test lines, a new non-test source file, a change under
  `backend/core/directus/schemas/`, migrations, `docs/plans/`, `specifications/`, or a new
  API route decorator.
