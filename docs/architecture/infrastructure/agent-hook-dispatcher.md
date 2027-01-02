---
status: active
last_verified: 2026-12-22
key_files:
- .claude/hooks/run.sh
- .claude/hooks/manifest.json
- .claude/settings.json
- scripts/codex_hook_adapter.py
- scripts/tests/test_hook_runner.py
---

# Agent hook dispatcher

Agent chats (Claude Code, and Codex through `scripts/codex_hook_adapter.py`) run the
repository's hook scripts before and after tool calls. Each script used to be its own
entry in `.claude/settings.json`, so every file edit started about 20 shell and Python
programs and every shell command about 70 processes. With 20 chats working, that was most
of the 170 to 230 process starts per second measured on the dev server on 22 Dec 2026.

Now one settings entry per hook group starts one dispatcher process. It reads the tool
call once, decides which scripts of the group can act on it at all, and starts only those,
in parallel.

## Parts

| Part | Role |
|---|---|
| `.claude/settings.json` | One entry per group: `run.sh --group <name>`. Matchers stay here. |
| `.claude/hooks/run.sh --group <name>` | Finds the main checkout and hands the group to the dispatcher. |
| `.claude/hooks/manifest.json` | The scripts of each group and when each one can act. |
| Dispatcher (`~/.local/bin/devhost hook`) | The dev server's orchestration binary (Rust). Not part of this repository. |

Groups: `pre-all`, `pre-bash`, `pre-edit`, `pre-read`, `post-all`, `post-edit`. The
prompt, session start, stop and sub-agent entries still call their scripts one by one.

## The manifest

Each script has `run` (path from the repository root), optional `args`, `timeout` in
seconds, `async` (started and not waited for) and `when`.

`when` is a superset of the script's own early exits: when a condition is false, the
script would have exited 0 without output and without side effects, so it is not started.
All conditions must hold for the script to run. Without `when` the script always runs.

| Condition | The script runs when |
|---|---|
| `path` | the edited file's absolute path matches the pattern |
| `path_not` | the path does not match the pattern |
| `content` | the new text (`Write` content, `Edit` new string) matches the pattern |
| `command` | the shell command matches the pattern |
| `agent: true` | the call comes from a sub-agent |
| `absent` | none of the listed payload fields is set |
| `listed_in` | the edited file's name appears in that file (main checkout or the file's own checkout) |
| `stop_row` | that database holds a stop record for this chat |

Patterns use Rust `regex` syntax (`(?i)` for case-insensitive, no look-around). Anything
that cannot be decided counts as "runs": a tool without a path or text (`MultiEdit`,
`apply_patch`), a payload that is not JSON, a pattern that does not compile, a file that
cannot be read, an unknown condition.

**When you change a hook script's early exits, change its `when` in the same commit.**
When unsure, leave `when` out. `test_hook_runner.py` checks that every group in the
settings exists in the manifest and every listed script exists.

## Results

The answers are merged the way Claude Code merges separate hooks: any exit code 2 refuses
the call (all refusal texts are shown); a JSON answer that denies or blocks wins over the
rest; several `additionalContext` texts are joined. A script that crashes or runs past its
timeout is reported and does not block.

## Safety net

- `verify_percent` in the manifest: on that share of calls the dispatcher also runs the
  scripts it would have skipped. One that refuses or prints something is recorded as a
  `mismatch` in `~/.local/state/devhost/hooks.jsonl`, and its answer is used. A mismatch
  means a `when` is too narrow: widen it.
- No dispatcher on the machine (another developer's laptop, a fresh server): `run.sh`
  runs every script of the group one after another, and the first refusal wins. Slower,
  never weaker.
- The log holds only group and script names, exit codes and timings, never payload text.

## Measured (dev server, 22 Dec 2026)

26 synthetic tool calls, each through the old chain and through the dispatcher: the same
verdict in all 26, and no skipped script would have spoken up.

| Tool call | Before | After |
|---|---|---|
| Plain file edit, scripts started | 20 | 3 |
| Plain file edit, hook time | about 1,480 ms | about 150 ms |
| Any tool call, the two always-on hooks before and after | about 300 ms | about 20 ms |
| Ranged file read | about 110 ms | about 10 ms |
