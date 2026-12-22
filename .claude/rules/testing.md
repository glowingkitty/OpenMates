---
paths:
  - "**/tests/**"
  - "**/__tests__/**"
  - "**/*.spec.ts"
  - "**/*.test.ts"
  - "**/test_*.py"
  - "apple/**/*Tests*/**"
  - "scripts/ci_coordinator.py"
  - "scripts/ci_evidence.py"
  - ".github/workflows/**"
---
# Verification

## Coverage
- Every behavior fix/feature updates relevant E2E coverage: extend an existing
  case or add a focused one. Mechanical/docs changes need no invented case.
  Routine test maintenance within authorized work needs no extra permission.
- Keep unit checks for the underlying cause; a fixture-only component test does
  not prove an end-to-end failure is fixed. Use existing `contract-test`
  metadata and stable assertion IDs; classify tooling tests as such.
- Changed web UI: the focused component spec on the `/dev/preview` page
  (`tests/components/`, `/verify-component-preview`) runs and is green, with its
  screenshots viewed and sent to the user, before any route-level or full E2E
  spec is submitted.
- Never weaken assertions to force a pass. Do not claim a pass from a queued,
  cancelled, unrelated or stale run, or from mocks/replays.
- Honor execution waivers (`skip E2E`) and report what was not run; a waiver
  does not waive updating coverage unless the user says so.
- Project names: tests, fixtures, scripts and manual checks of Project features
  use clear natural-language names a person would choose ("Kitchen
  renovation", "Spanish lessons"), never timestamps, random ids or bare
  numbers. For uniqueness use `naturalProjectName(topic)` from
  `frontend/apps/web_app/tests/helpers/project-names.ts` (adds a word nickname,
  not digits). Digits only when the check is about digits, e.g. a reference
  number in a name for a privacy regression.
- Performance tests use realistic chats only (owner, 30 Nov). Apple and web
  chat-open, scroll and streaming benchmarks never use plain-text-only chats.
  Every fixture mixes assistant answers, embed previews of all types with
  images, focus-mode activations, system events (voice call lines, app skill
  status) and long markdown with code blocks and tables. Apple seeds them
  through the Rust core's encrypted cache (`CoreUITestSeed` realistic bench).
  A plain-text fixture may stay only in a functional test, never as
  performance proof.
- Chat open shows no embed pop-in (owner, 30 Nov). An opened chat is fully
  rendered: messages appear with their embed previews in place, or with a
  placeholder of the final size. Text first and embed previews inserted
  later, shifting the layout, is a failure. The open benchmarks assert that
  no layout shift and no late embed insertion happens after the first
  readable frame.

## Where checks run
- Locally in the worktree: lint, `tsc`, `cargo
  fmt/metadata/tree`. Pytest runs in E2B or isolated GitHub CI. Use
  the E2B repository runner for `scripts/` tooling tests.
  `heavy_slot.py run -- python3 -m pytest ...` also routes standalone pytest
  to E2B and fails if E2B is unavailable. Use the CI coordinator for tests
  that need its prepared stack or protected keys.
- Builds, unit tests and benchmarks (`cargo build/test/check/clippy/run/bench`,
  `rustc`, `wasm-pack`, vitest, `svelte-check` (several GB per run),
  `vite`/`svelte-kit`/`pnpm build`, local
  headless-browser benches) may run on the dev server only through
  `python3 scripts/heavy_slot.py run -- <command>`. `.claude/hooks/bash-guard.sh`
  blocks direct runs. For every other project on the host (and Codex chats),
  `scripts/dev_host_heavy_hook.py` runs from the user-level Claude and Codex
  hooks and refuses builds and test suites before they start (no override;
  this includes project wrappers like `scripts/cargo.sh test`, Go, Bun, Deno,
  make/just, JVM, CMake/Ninja and PlatformIO builds) and names the command
  to run instead: `e2b-run [--cwd DIR] -- <command>` (`scripts/e2b_run.py`,
  the same in every project: uploads the checkout including uncommitted
  files, installs JS dependencies from the lockfile, streams output, copies
  created files back; in OpenMates it hands plain commands to heavy_slot).
  Agent shells also get PATH shims (`scripts/agent_shims.py`) that send
  builds started by scripts, git hooks and Makefiles to `e2b-run` instead;
  the connector's workload watchdog stops any that still start (SIGTERM, then
  SIGKILL after 8 s). One heavy command per chat at a time; parallel lanes
  queue, they never bypass it.
  - E2B first: `cargo test/check/clippy/build` (host target), `vitest` without
    `-u`, the translation build, `svelte-check`/`svelte-kit sync` and Playwright
    runs (a proof config folder under `/tmp` is copied in, its results, videos
    and the files the command changed are copied back) run in an E2B sandbox
    (8 CPUs, 8 GB, no local slot). Write such commands directly (`cargo test -p
    openmates-sdk`, `npm --prefix frontend/packages/ui run build:translations`,
    or `bash -c "cd DIR && CMD 2>&1 | grep -E 'a|b'; echo done"`); file
    redirection, `&` and substitution run locally.
  - Dev E2B use is capped at 70% of the team's concurrency limit (E2B Pro: 100;
    the rest stays free for product usage) with a $100 daily budget
    (`scripts/e2b_dev_capacity.py status`). `scripts/e2b_credits.py` shows the
    daily spend, the credit balance (an estimate: E2B has no balance API) and
    the runway, and pushes "Feedback needed" below 30 days of runway. At the cap, cargo/vitest/Playwright
    runs wait in the E2B queue; the translation build runs locally instead.
    `scripts/e2b_repo_run.py --repo PATH --sandbox-root DIR
    [--revision REV] [--timeout S] -- CMD` runs CMD on one committed revision of any
    local git repository in the same template, slot and budget and exits with
    its status (no GitHub Actions, no host fallback).
    Remote-eligible runs never wait for host memory
    (`OPENMATES_HEAVY_REMOTE_ENV`/`_DIRS` pass extra env and /tmp
    inputs). If E2B is unavailable or the budget is used up it says so and runs
    locally, logged as `heavy_remote_fallback`; `--local` forces a local run.
    What must stay on the host, and why: `heavy_slot.py` docstring. Refresh the template with
    `heavy_slot.py remote-template` when it reports a stale baseline.
  - Local runs wait for a healthy host and size by class: heavy (builds,
    other Rust, docker; 6 GB, 4 CPUs, max 2 at once), browser (3 GB) and light
    (translation build, tsc, eslint; 2 GB), each started only when its
    cap fits in free memory, in a systemd scope at low priority.
  Prefer isolated GitHub CI (`ci_coordinator.py submit --mode
  rust-check|rust-wasm|rust-native-dev|vitest|pytest`) for full suites.
- Product REST/WebSocket, CLI/SDK and browser E2E: isolated GitHub CI or its E2B runner (one
  browser spec per job, disposable backend, fresh accounts). Specs marked
  `reason=isolated_component_preview` use the Vite-only component profile.
  e2e and component jobs build the web app with the Rust client core ON (as
  dev/production serve it; job log shows `RUST-CORE-ON`); `--no-web-rust-core`
  opts out, `--web-rust-core` is an accepted no-op. Daily reports list `web_build`.
  Flow: `sessions.py ci-source` → `ci_coordinator.py submit` →
  `ci_coordinator.py wait <id> [<id> ...]`: one background wait for the whole
  set, which returns once (all final, or `--first-failure`) with one summary,
  so a set brings one notification, not one per job. Never start a second scheduler, deploy before
  E2E, or use the shared dev stack for these tests.
  - E2B overflow: when the 20 GitHub-hosted slots are full, the coordinator
    runs queued component, pytest and e2e jobs (e2e once its preparation
    succeeded) on a single-use E2B GitHub runner
    (`scripts/ci_e2b_runner.py`, label `openmates-e2b`), within the 70% dev
    E2B cap and daily budget; otherwise they wait for GitHub. Switch:
    `logs/ci-coordinator/e2b-overflow.json` `{"enabled": true}`. Evidence is
    admitted only when GitHub names the exact runner registered for that job.
    `submit --runner e2b` forces one job onto E2B (component, pytest, e2e;
    never the daily batch). Runs at 90% of the 8 GB sandbox or with an OOM
    kill go to Discord and `logs/ci-coordinator/e2b/memory-alerts.jsonl`;
    `ci_e2b_runner.py memory` lists runs by peak memory.
- Real AI inference: in isolated CI, never waiting on dev. Write it as a
  `real-inference-*.spec.ts` spec in the `real_inference` group of
  `scripts/ci_coverage_manifest.json` and submit it like any e2e spec (one per
  job). The job gets its own stack, the protected `real-inference` environment's
  configured dev-only keys and egress limited to configured providers. Never
  add a provider whose key is shared with production. Guard
  the spec with `requireRealInference()` (`tests/helpers/real-inference-guard.ts`).
  A real-inference spec stays outside the group only while it needs what the
  job lacks (another key, outside sites); it then runs as an E2B-runner job
  (`--runner e2b`), never against dev. There is no dev test lock: deploys and
  dev restarts never wait for a test. Use disposable Projects and isolated CLI
  state. Fail if the persisted assistant
  model differs from the selected model. Log the actual provider per call.
  Test models (owner, 21 Dec): one setting,
  `backend/shared/testing/real_inference_models.json`, two tiers with model and
  host: `simple` = Claude Haiku 5.5, `complex` = Claude Sonnet 5.6 (agentic and
  multi-step proofs), both on the Anthropic API directly. Every real-model
  spec picks a tier with `realInferenceModel('simple'|'complex')`
  (`tests/helpers/real-inference-model.ts`); backend tests use
  `backend/shared/testing/real_inference_models.py`. `OPENMATES_TEST_MODELS`
  (JSON) overrides the file for one run; the CI repository variable of that
  name overrides it for every job. In the real-inference stack the backend
  pins the tiers to their host: no OpenRouter, Bedrock, Vertex or other host
  and no fallback; a missing host fails the run. Never Gemini, Mercury or
  another model unless the test is about that provider. A billing error means
  the credits are used up: report it, do not switch models.

  Small test costs (a few dollars at most), including live calls and protected
  real-inference CI, are pre-approved. Choose the safest in-scope option and
  proceed without asking. Report the choice, revision and results.

  Dev-host runs (`*_real_test.py`, the personal dev test account,
  `scripts/dev_test_account.py`) are only for the physical-device lane or an
  owner-approved exception, see "Dev server is not a test target" below.
  Personal account details: `docs/contributing/guides/testing.md`.
- Choose checks for the changed behavior and affected clients; a web-only fix
  does not trigger Apple verification.
- Client-core capability work (`.claude/rules/client-core.md`): core contract tests
  plus `sdk-conformance`; web Playwright with the core flag on; Apple
  `apple-unit`/`apple-core`/`apple-ui` on GitHub `macos-26`. Parity vectors never gate.

## Dev server is not a test target (owner, 5 Dec 2026, enforced)
- All unit and end-to-end tests of the web app, CLI and backend, including
  proof recordings and benchmarks, run on isolated GitHub CI (E2B runner when
  CI has no free slot) with their own backend stack and the CI/E2B keys.
- Apple simulator unit and UI suites run on GitHub CI (`apple-unit`,
  `apple-core`, `apple-ui`) against a CI backend, never the dev server.
- Only physical-device tests (Marco's cable-connected iPad,
  `scripts/mac_testflight_queue.py enqueue-device`) use the dev server: real
  personal dev test account, real domain, real pushes. One at a time through
  the Mac queue, and only against what is already properly deployed to dev.
  Never deploy a half-finished backend to dev for a device test.
- Any other dev-server test, and any deploy to dev made only to test, needs
  Marco's permission first: `agent_question.py ask` with one sentence why.
  Then prefix the command with `OPENMATES_DEV_TEST_APPROVAL=<receipt>` of his
  verified dev-connector answer; uses are logged in
  `logs/dev-test-guard/approvals.jsonl`.
- A run that needs a provider the isolated stack lacks (Anthropic/Haiku, E2B
  for cloud Project VMs, Jev/Typesafe, search, ...) is never a reason to use
  dev or to ask Marco (owner, 5 Dec): copy the dev server's existing key into
  the protected CI environment with `python3 scripts/ci_provider_secret.py sync
  --provider <vault name> --name OPENMATES_REAL_<NAME>_API_KEY` (Vault to
  `gh secret set` on stdin, never printed, logged or committed), then add it to
  `REAL_INFERENCE_PROVIDERS` (`ci_environment.py`), its hosts to
  `REAL_INFERENCE_HOSTS` (`ci_tcp_gateway.py`) and the secret to the "Start
  isolated backend" step of `isolated-tests.yml`.
- Real-inference CI is always on (owner, 5 Dec; the 3 Dec pause is lifted) and
  runs the test-model tiers above. Small test costs are pre-approved. Never ask
  Marco about enabling it, its cost, or running on dev instead.
- `scripts/dev_server_test_guard.py` (run by `.claude/hooks/bash-guard.sh`)
  refuses test, proof and benchmark commands that point at
  `*.dev.openmates.org`, the dev-host harnesses (`*_real_test.py`,
  `benchmark_chat_latency_*`, `chat_latency_benchmark.py`,
  `personal_devtest_terminal.py`, `dev_test_account.py`), the flags
  `--personal-dev-test-account`/`--allow-paid-dev-inference`,
  `OPENMATES_PROOF_REAL_DEV`, the `ci_coordinator.py` Personal DevTest
  evidence options, and deploys whose title or message says they exist only
  to test.

## Report every failure, then rerun only the failures
- Run the whole selected set and report ALL failures in one result: never
  `pytest -x`/`--maxfail`, vitest `--bail`, Playwright `--max-failures`/
  `maxFailures`, `cargo test` without `--no-fail-fast`, `xcodebuild` without
  continuing after errors, or `set -e` around a test loop (capture each exit
  code and continue). `forbidOnly` stays on in CI; never use `.only` to narrow
  a run. `scripts/tests.py run` runs every spec by default (`--fail-fast` is
  opt-in).
- Fail fast only where an early failure makes the rest meaningless: the build
  or code generation is broken, or the server/stack did not start.
- Never cancel the rest of a submitted set because one job failed; start on
  the first failure while the others finish. Then
  `ci_coordinator.py failures <id> [<id> ...]` lists every failure of the set
  with its trace lines, screenshots, videos and traces, and prints the
  `submit` arguments that rerun only the failed targets (failed spec files,
  exact pytest node IDs, failed vitest files). After the fix, rerun only
  those; run the full set again once they pass. Locally the same rule:
  `pytest --lf`, `playwright test --last-failed`, `vitest` with the failed
  files.

## Debugging bounds
Existing browser observations, logs or failing checks suffice to start; do not
re-reproduce known bugs. After two failed attempts with the same approach,
reassess. Triage gate (owner, 22 Nov): once a spec failed twice in a row for
your chat (any commits, no success since), `ci_coordinator.py submit` refuses
it until you diagnose the cause (`ci_coordinator.py failures <ids>`,
`test-failure-triager`, `e2e-test-investigator`) and pass
`--after-triage "<cause found and what this run changes>"`
(`scripts/ci_triage_gate.py`, notes in `logs/ci-coordinator/triage-notes.jsonl`,
switch `logs/ci-coordinator/triage-gate.json`). Loop brake (owner, 23 and 29 Nov): at
the third identical failure in a row, Claude and Codex stop repeating that
attempt but do NOT ask Marco whether to keep going. They write down what they
learned (Task activity or the chat) and switch to a genuinely different
approach: more diagnostics, a different hypothesis, or a smaller reproduction.
For coordinated CI, `wait` reports the brake and `submit` refuses even with
`--after-triage` until it carries `--new-approach "<what you learned; what is
different now>"`; an approach already tried for that target is refused. For
proofs outside the coordinator, compare the failure diagnostics yourself and
apply the same rule. `agent_question.py ask` refuses "keep going?" questions
whose recommendation is yes. After 10 failed attempts of one target since its
last success, `submit` stops accepting retries for that target. New approaches
do not reset the cap. Record the cause and options in the Task. Ask Marco only
for a real product decision or authorization for larger spend, production
changes or irreversible actions. If one of those decisions is needed, send one
❓ with the cause and options (`agent_question.py ask`). Resubmit only with
`--after-owner-answer <receipt>` of his dev-connector answer, which
`owner_message.py` must verify for this chat. The existing E2B and spend guards
stay as they are. Keep unrelated repair and scope expansion out of the fix
and preserve the patch and evidence.

## E2E recording delivery (web, component, CLI)
1. `ci_coordinator.py wait <id>` downloads artifacts on success; for failed or
   cancelled runs use `ci_coordinator.py result <id>`.
2. Run the receipt's `ci_evidence_command` (older receipts name it
   `codex_evidence_command`; normally `python3 scripts/ci_evidence.py <dir>
   --upload`). Its output is an internal inventory; never paste it wholesale.
3. In the final reply link, per requested flow, only the latest successful
   recording (or, if it never passed, the latest failed one), labelled with test
   and result. Include extra device/participant views only when required. No
   appendix of attempts.
3b. Videos must come from a run whose source is the deployed commit. Older-commit
   recordings are never proof for the current change. Download or open the
   screenshots, inspect them, and send them to the user with `SendUserFile`;
   without that tool, open them with the Read tool and post the full signed
   link (see "How to show an image" in `CLAUDE.md`).
4. Report missing capture, expiry or upload failure beside the test result.
   Retry uploads or renew signed links from S3; never rerun a test just for
   media. Do not pass `--ack` (Claude has no delivered-message ID).
4b. Sound (owner, 22 Nov): Playwright video is silent, so every spec or script
   whose flow plays or records audio (voice calls, assistant speech, chimes,
   dictation) wraps its `test` with `withProofAudio` and launches with
   `proofAudioLaunchArgs()` from `tests/helpers/proof-audio.ts` (scripts with
   their own contexts: `installProofAudio(context, dir)` then `finish()`). It
   records every Web Audio output, every playing media element and the fake
   microphone (a spoken test voice, `TEST_VOICE_WAV`) inside the page and muxes
   them in sync into `video-with-audio.webm`, which is the proof video to send.
   Without ffmpeg in the run the manifest is attached and `ci_evidence.py` or
   `proof_video_audio.py mux-all <folder>` muxes it on the host. The spec audit
   asks for it; opt out only with `// proof-audio: not_required reason=<why>`.
   Check the sound is there: `proof_video_audio.py loudness <video>`.
5. Keep Playwright video on for all attempts: every Playwright run in GitHub CI
   or E2B records one (`playwright.config.ts` refuses `PLAYWRIGHT_VIDEO_MODE=off`
   under `CI`). A chat that ran Playwright (CI e2e/component/visual-smoke job or a
   heavy_slot run) attaches the video to its push, whether or not anything was
   deployed; `agent_question.py` refuses a screenshot alone (owner, 23 Nov).
   Voice and audio flows attach the `*-with-audio.webm`. CLI E2E needs real terminal
   recordings (`cli-tui-proof-helpers.ts` / `cli_video_capture.py`). Dev-host
   real-inference recordings: `response_media.py <video> --output markdown`.
6. Edited/captioned proof videos only when requested (`/create-demo-video`,
   `sessions.py update --require-proof-video`). Never publish private
   production evidence or personal data.

## Mandatory result video (new feature, drastic update, new provider)
Applies without the user asking when the work adds a feature, drastically
changes one (new flow, redesigned UI, replaced pipeline, different output) or
adds a provider. Small fixes, refactors without visible change, docs and
tooling follow the normal delivery rules above.
1. Decide at the start which flow the video will show and make sure a spec
   records it: a web or Apple flow for visible work, a real terminal recording
   (`cli-tui-proof-helpers.ts` / `cli_video_capture.py`) when there is no UI.
2. The video shows the result, not just a green check: the feature used end to
   end with its real output on screen. New provider: a real request through
   the deployed stack answered with that provider's data (result rendered in
   the chat, embed or CLI output). Mocks, fixture replay and direct function
   calls do not count.
3. It comes from a run on the deployed commit and is shown in the final reply
   as the signed link or `<video>` HTML, next to 1-3 screenshots from it. One
   video per new flow or provider; raw recordings are enough, captions and
   edits only on request.
4. Watch enough of it (frames or screenshots) to confirm the result is really
   visible, and name any defect you see.
5. No video means not done: do not mark the Task Done or call the work
   verified. If capture is impossible, say why and what is unproven; only the
   user can waive the video.

## E2B and CI usage is pre-approved (owner, 19 Dec)
E2B and GitHub CI test runs, including private sandboxes (private cloud overlay,
payment providers in test mode, throwaway database deleted after each run), never
need owner approval. Keep a technical per-run cap as a default safety limit, but
never ask Marco about E2B/CI usage, sandboxes or caps. Missing test-mode provider
keys: send only `openmates server env set <NAME>` commands, never ask for values.
