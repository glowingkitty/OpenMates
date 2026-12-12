# Isolated GitHub application tests

Implementation status: core profiles are admitted; unsupported profiles remain held. Fair admission is active. Shared exact-source preparation is the default for E2E and visual-smoke submissions after successful schema-restore and two-consumer proof. `submit --no-prepared-builds` retains the independent cold path for diagnostics. Live evidence is tracked in `docs/plans/isolated-github-tests/efficiency-verification-2026-09-20.md`. A component pass does not certify a full application journey.

## Execution and ownership

```mermaid
flowchart LR
  W[Preserved session worktree] --> U[Local focused unit tests]
  W --> P[Publish private expiring patch + immutable identity]
  D[Daily scheduler: exact dev SHA] --> Q[Shared durable CI queue]
  P --> Q
  Q --> G[GitHub-hosted VM]
  G --> H[Versioned CI harness]
  G --> B[Detached base checkout]
  B --> S[Verify patch digest and reconstruct exact candidate]
  S --> I[Cached dependency image builds]
  I --> A[Disposable Docker API and workers]
  I --> F[Runner-local web process and browser]
  A --> DB[Disposable PostgreSQL / CMS / cache / Vault]
  F --> A
  A --> T[Fresh real CLI signup and encrypted account state]
  T --> E[Selected E2E assertions and proof recordings]
  E --> R[Source-bound result artifact]
  R --> Q
  Q --> W
  E --> X[Delete runtime containers and databases]
```

The Hetzner host retains source worktrees, focused unit execution, the queue and bounded result artifacts. It does not start candidate Docker stacks. `ci_environment.py` rejects execution outside a GitHub-hosted job before Docker is invoked. Shared dev domains resolve to a rejected loopback endpoint in both the runner and application containers; verification checks the runner's failed HTTPS connection.

Every ordinary E2E job contains exactly one Playwright spec. A submission naming
multiple specs is split into separate GitHub jobs, so each spec receives its own
VM, Compose project, database, volumes, credentials and web process. The backend
is containerized; the exact SvelteKit build is served by a runner-host process on
`localhost:5173`. Because the GitHub VM is already the isolation boundary, the
web process does not need a second container. Tests inside one spec intentionally
share that spec's disposable stack.

The workflow checks out its trusted bootstrap separately from the immutable subject. For a worktree candidate it checks out the reachable base in detached state, downloads a private 48-hour patch, verifies its SHA-256, reconstructs the deterministic tree and commit, and rejects any identity mismatch. No candidate branch or other Git ref is created. Image builds and frontend compilation use the subject checkout. The pytest, Vitest and standard real-inference test drivers also run from the reconstructed commit, including the recovery-epoch rules used by Project tests. Receipts identify the subject, bootstrap and executed test driver. The trusted runtime harness provisions protected keys and verifies isolation. The separately reviewed Codex proof lanes use their trusted driver.

Runtime topology changes in `ci_environment.py` must reach the trusted dev
harness before candidate checks can use them. A candidate's planned Compose
profile does not change the separately checked-out harness. Camera-call fixtures
require the guarded AI worker to consume `app_ai`, `app_ai_routing` and
`app_videos`, alongside the isolated upload service. Startup verifies the
worker's actual queue configuration and records its queue names in
`ci-environment.json`; missing or inconsistent queues fail startup instead of
leaving detached generation jobs waiting indefinitely.

## Apple lanes (macOS runners)

`apple-core`, `apple-unit` and `apple-ui` run in the separate `apple` job of
`isolated-tests.yml` on GitHub-hosted `macos-26` arm64 with Xcode 26.6
(`DEVELOPER_DIR`, the version the release Mac builds with). They use no secrets,
accounts or runtime seeds, and are not lightweight (macOS runners are scarce, about 5 concurrent).
`scripts/ci_apple.py` runs the steps and writes the usual `ci-results.json`;
`ci_results.py` admits only `macos-26` GitHub-hosted runners for these modes.

- `apple-core --spec all`: rustup 1.98.1 with the iOS, simulator, macOS and stable watchOS
  targets; runs the `openmates-sdk` (`packages/openmates-rust`) and
  `openmates-apple-bindings` tests natively on macOS, checks the committed UniFFI bindings in
  `apple/OpenMatesCore` are fresh (`build-xcframework.sh --check-bindings`), builds the
  OpenMatesCoreFFI xcframework (iOS, simulator, macOS) and then, as its own step, the Watch slices
  (`--watch`, arm64_32 through the pinned nightly build-std), and prints the sizes. Cargo state is
  cached on `Cargo.lock`. apple-unit and apple-ui get the core through the Xcode "Build
  OpenMatesCore" phase (cached under `.tmp/apple-core-{cargo,rustup}`).
- `apple-unit --spec all` (or `OpenMatesTests/<Class>[/<test>]`): fetches the
  pinned Whistle link inputs (`WhistleBridge/prepare-build.py --fetch`, cached on
  `whistle-assets.lock.json`), then `xcodebuild test` of scheme `OpenMates_iOS`
  on `iPhone 17` limited to `-only-testing OpenMatesTests`, unsigned. The
  committed `OpenMates.xcodeproj` is used as is (no xcodegen). The `.xcresult`
  bundle is uploaded with the result artifact. XCUITests are never run here.
  Each test has a 300 s allowance (`-test-timeouts-enabled`), so a hung test fails
  instead of stalling the lane; the same applies to `apple-ui`.
- `apple-ui --spec OpenMatesUITests/<Class>[/<test>]` (one or more, never `all`):
  the same generated inputs, then `xcodebuild test` of exactly those XCUITests on
  `iPhone 17`, serially. The app is the Debug build, so tests that reach a server
  talk to the dev backend (for example the signed-out anonymous chat test). No
  secrets are passed, so real-account tests skip themselves; those stay on the
  Mac. Screenshots, recordings, the result summary and the `.xcresult` are
  uploaded as the separate `apple-ui-evidence` artifact.

Rounds. GitHub Free runs at most 5 macOS jobs at once (20 jobs in total). The
coordinator dispatches at most 5 Apple jobs (`OPENMATES_CI_MAX_MACOS`, counting
other macOS jobs of the account) and keeps the rest queued in its own fair queue,
so one chat's large round cannot hold every macOS runner, queued Apple jobs hold no
Linux slot, and a newer candidate for the same check supersedes an older queued one.
Running jobs are never cancelled. With the `apple-shared-build` speedup
(`scripts/ci_speedups.py`), one owner's round on one source builds once: the first
Xcode job (`apple-build`, `apple-unit` or `apple-ui`) is the producer. It builds, uploads
its Debug products as the 1-day `apple-products` artifact, then runs its own tests.
A new Xcode job waits up to 60 s for its round's siblings. That owner's other
`apple-unit`/`apple-ui` jobs on the same source wait in the
coordinator ("waiting for the shared Apple build"), are dispatched with the producer's
run as `prepared_run_id`, verify source commit, tree and build identity, and run only
`xcodebuild test-without-building`, with the same selectors, recordings and evidence.
If the producer publishes nothing (build error, cancel, 75 minutes), they build
themselves. The private startup benchmark never shares products.

```sh
python3 scripts/ci_coordinator.py submit --session SESSION --mode apple-core --spec all
python3 scripts/ci_coordinator.py submit --session SESSION --mode apple-ui \
  --spec OpenMatesUITests/LandingOnboardingParityUITests
```

## Commands

Focused worktree request, once the migration readiness checkpoint is published:

```sh
python3 scripts/tests.py run --spec example.spec.ts --session SESSION
```

A supported old-worktree adoption inserts forwarding before any legacy test preflight. It preserves the existing worktree and dirty source, and saves dispatcher preimages and hashes:

```sh
python3 scripts/sessions.py ci-adopt --session SESSION
```

The canonical `ci_dispatch.py` checks `logs/ci-coordinator/cutover.json`; absent readiness fails closed. There is no shared-dev fallback. The retired single-spec workflow also fails explicitly instead of consuming shared accounts or endpoints. Local `--suite pytest` and `--suite vitest` remain available during HOLD.

The implementation pilot uses these lower-level coordinator commands:

```sh
python3 scripts/sessions.py ci-source --session SESSION
python3 scripts/ci_coordinator.py submit --session SESSION --source FULL_SHA --spec example.spec.ts
python3 scripts/ci_coordinator.py status REQUEST_ID
python3 scripts/ci_coordinator.py result REQUEST_ID
python3 scripts/ci_coordinator.py health
```

Passing several `--spec` arguments returns several request records, one per
isolated job. Ordinary E2E rejects `--preview-url`; deployment and Vercel are not
prerequisites for candidate verification.

Run one real Project edit benchmark while iterating, using a fresh E2B runner
and the protected CI provider keys:

```sh
python3 scripts/ci_coordinator.py submit --session SESSION --source FULL_SHA \
  --mode e2e --runner e2b --no-prepared-builds --spec real-inference-warm-project-edit.spec.ts
```

Submit the full affected suite before deployment. An available prebuilt E2B
template contains the API, Directus, schema initializer and sanitized schema
images. A filesystem snapshot keeps the images in a dedicated Docker store.
The warmer opens a second sandbox and verifies all image tags before making
the snapshot available to jobs. The runner checks each image against the
candidate's compatibility key, loads any missing archives in parallel, and
creates a new database volume and disposable account. A template miss is
visible in the runner state and image receipt. The hosted schema publisher and
the E2B warm timer prepare the next template after relevant inputs change.
If an older candidate falls back to fresh schema initialization, refresh the
worktree onto current dev and publish a new candidate before iterating. If
the candidate itself changes schema inputs, it needs compatible preparation.
Provider keys enter only when the protected job starts, through the existing
Vault provisioning path.

The focused benchmark still builds the candidate's browser client and any CLI
or Rust/WASM packages it uses. Inspect those phases separately from Docker
image reuse, backend startup, and the benchmark checks in the result timing.
Explicit E2B jobs wait for E2B capacity and the GitHub request budget. They
can dispatch while a hosted-runner capacity scan is unavailable.
The host monitor retries timed-out sandbox probes for up to two minutes
since its last successful probe, within the overall workflow deadline.
The runner status records how many probes timed out and why monitoring
ended when it could not recover.

`status` reads local state only. `result` fetches and validates artifacts once, then returns the cached receipt and GitHub artifact link. Phone and laptop proofs use separate `--proof-video-profile web-phone` / `web-laptop` requests. Review and delivery requirements remain in force; an artifact link alone does not certify a video review.

For a reviewed stale-base patch:

```sh
python3 scripts/sessions.py ci-source --session SESSION --base REVIEWED_FULL_SHA --resolved-patch REVIEWED_PATCH --patch-sha256 REVIEWED_DIGEST
```

This publishes a candidate through a temporary index. It does not integrate or deploy the patch to dev, change the original checkout, or solve a separate deploy conflict.

## Queue, cost and retained space

One flocked reconciler dispatches up to 20 hosted jobs by default and reserves one slot for lightweight component and unit jobs. Within explicit priority, admission balances active jobs across owners before FIFO. `OPENMATES_CI_MAX_ACTIVE` and `OPENMATES_CI_LIGHTWEIGHT_RESERVE` configure these bounds. New submissions keep queued revisions, so a candidate cannot discard its baseline. An operator can explicitly replace matching undispatched jobs with `--supersede-queued-generations`. Intent is durable before the request. Ambiguous dispatches retain their slot for reconciliation. Routine status polling is shared at 30 seconds. GitHub request reserve and backoff also apply to artifact retrieval.

### Prepare once, run independently

```mermaid
flowchart LR
  S[Exact candidate source] --> C[Component: Vite and browser only]
  S --> P[One keyed preparation job]
  P --> I[Verified immutable web, CLI, locale and backend artifacts]
  I --> A[Spec A: fresh VM, Docker backend, DB, account and web]
  I --> B[Spec B: fresh VM, Docker backend, DB, account and web]
  A --> R[Source-bound results and phase timings]
  B --> R
  C --> R
```

E2E and visual-smoke submissions attach to one preparation for the exact source,
harness and capabilities by default. `submit --no-prepared-builds` is available
for a deliberate cold-path diagnostic.
Unchanged candidate publication retains its validated patch and private URL
while sufficient validity remains. Independent attempt IDs share preparation
only for the same owner, source, candidate identity, harness and capabilities.
Queued/running producers are shared; completed producers require a validated
private ticket with more than one hour remaining. Expired, failed or corrupt
retention creates a new producer without rewriting history. Set
`OPENMATES_CI_REUSE_PREPARATION=0` on submitters to restore per-attempt producers;
existing shared consumers still finish normally. Test attempts remain separate.
Consumers download only that successful producer run's artifact;
they verify the manifest, source/tree, harness, build contract and content hashes.
Published compatible images use immutable digests. Cache misses build once and
travel as checksummed Docker archives in the existing private candidate bucket.
Public Actions artifacts must not contain preparation bundles. The coordinator
keeps owner-readable, expiring upload/download capabilities for each preparation;
only its producer receives upload permission, and consumers receive read-only
access. Upload writes the source/run-bound manifest last; download verifies it
before accepting the allowlisted, size-bounded and checksummed files. Objects
use the existing two-day candidate lifecycle. No storage credentials go to CI.
Schema carriers must pass two independent fresh-database restores before
publication. Each consumer still receives new databases, volumes, credentials,
accounts and containers. Only immutable build output is shared.

Preparation failure blocks dependent tests without crediting coverage. Missing
or incompatible consumer artifacts report an explicit cold fallback. Component
tests bypass preparation, application builds, CLI and backend startup entirely.
The explicit supersession option retires older, matching, undispatched
generations for one owner. Running jobs and other owners keep their place.
Producers can finish and serve another consumer.

Status distinguishes preparation wait, admission queue, GitHub queue and the
active runner step. Result receipts retain actual step durations and total
request latency; absent timestamps are not reported as zero. After deploying
coordinator changes, restart the exact `openmates-ci-coordinator.service` under
the coordinator queue lock so the running daemon uses the new code. Preserve
its queue database and already-dispatched GitHub jobs.

Install or audit the coordinator with `python3 scripts/ci_coordinator_service.py
--install` or `--check`. The checked-in installer creates an enabled user service
with restart-on-failure and requires user lingering, so it survives logout and
reboot. The 03:00 cron launcher connects to the linger user bus with explicit
runtime variables; it never starts a transient service. If the service is down,
the selected jobs remain queued and the daily manifest records a visible
coordinator blocker for the hourly notifier.

Focused backend runs accept repeatable `--test-target` with `--suite pytest`
(or `--mode pytest` on the coordinator), including `::test_node` selectors.
Only those targets execute; an empty selection retains the broad daily suite.
Local source preflight checks touched syntax and existing contract metadata.
For a resolved patch that is not materialized, syntax/metadata preflight is
explicitly deferred rather than recorded as passed.

Stack startup retries only recognized transient registry/network failures with
bounded backoff. Source errors, unhealthy application services and failed
initializers are not retried and remain visible failures.

Candidate publication and artifact retrieval preserve at least 30 GiB free on the host. Candidate patches are bounded to 100 MiB, stored in a private bucket, addressed by digest, and expire after two days. Result artifact downloads are bounded to 256 MiB, extracted data to 512 MiB and 10,000 files, with a one-minute download deadline. Unsafe paths, symlinks and private account state are rejected. GitHub result-artifact retention is seven days. Local manifests retain the exact reviewed bytes needed by reviewed deployment.

Fresh accounts are created through real CLI signup and security initialization. Generated credentials and client state stay in a private runner directory. The private email verification code is obtained from that account's local cache key; no shared Gmail account is used for account provisioning. This is not a replacement for email-delivery assertions. Any skipped selected case makes coverage incomplete. Signup creation is paced against the real per-IP rate limit. Fresh CLI keys have a lifetime credit cap and expiry; the fresh owner approves the exact registered CLI device through the authenticated API. Earlier completed results survive later fixture failures.

## Coverage and readiness limits

The current portable profile is the self-host edition. It is not equivalent to official-cloud billing, anonymous eligibility or provider-spend enforcement. Cloud-only tests must not silently become self-host tests. Their private-code execution and cost decision is pending. External email, provider, upload and broader worker coverage must be admitted explicitly before complete migration is claimed.

Core cold daily accounts, real SvelteKit routes and cleanup have passed on hosted runners. The manifest distinguishes admitted execution from passing product assertions. Existing committed AI responses use an additional AI worker on an internal Docker network; a credential-free TCP gateway exposes API/CMS only to the runner. Cached-pipeline replay keeps its original server-signed marker authorization, with an explicit allowlist of identities generated for that job. No pre-existing account credentials are imported, and no paid provider key is supplied.

The storage-capacity harness (`scripts/storage_capacity.py` and
`scripts/storage_capacity_client.mjs`) reuses this signed replay boundary. Its
default plan specifies 1000 heavy user-days and 500 simultaneous executions;
it does not imply that the runner has reached those rates. A capacity result is
accepted only with disposable client account states, a private internal network
and absent provider credentials, real client cryptography, exact operation and
version-content ledger, all worker receipts, and uncached archive-page timings
through decryption and page readiness. The accelerated volume profile and
paced representative profile have separate result reports. The focused
backend test target `backend/tests/test_storage_capacity_replay.py` verifies
the zero-call boundary and fixture behavior; the full load requires a dedicated
isolated-stack job and cannot be credited by unit tests or seeded rows.
Select `storage-capacity-replay.spec.ts` as a dedicated E2E batch; the
coordinator includes the CLI build for E2E mode and `ci_run_tests.py` runs a
two-user, 30-round pilot with 20 KiB messages after the browser case; the
larger pilot messages force a real compression checkpoint. The separate
`storage-capacity-calibration.spec.ts` runs eight users through 30 rounds with
four live prefork slots. Its passing private receipt binds the exact source,
harness, CI run, operation report and environment report, aggregate container
cgroup memory peaks, driver process RSS, measured disk growth and throughput.
The default GitHub-hosted 60-minute workflow can run these pilots; it cannot
admit the full target.

`storage-capacity-target.spec.ts` requires a dedicated isolated self-hosted
runner with that same-source calibration staged privately. Admission projects
125 four-slot AI-worker containers and 500 client workers with memory headroom,
checks available host/cgroup memory and Docker/source disk, and requires a job
timeout covering the measured workload allowance. Startup then verifies all
500 live prefork processes. The target is 1000 users, 500 simultaneously active
server executions, 500000 rounds, 200000 new embeds and 1000000 versions.
The accelerated target workload and paced representative traffic require separate reports;
a passing pilot or configured worker count does not satisfy either target.
Submit the target through `ci_coordinator.py submit` with
`--capacity-calibration-job <successful-calibration-request-id>` and the measured
`--capacity-timeout-seconds`; the workflow uses only the dedicated
`openmates-capacity` runner label and fetches that exact CI run's bounded private
calibration artifact. Selecting this spec provisions no runner. A pilot submitted
with `--capacity-profile sustained --capacity-duration-seconds 900` measures a
declared 15-minute representative traffic window; its volume remains labeled a
pilot. A literal 24-hour run is available when explicitly selected, and is not
a completion requirement for the separate accelerated target. Set
`CI_STORAGE_CAPACITY_PILOT_ROUNDS=2` for a short smoke that does not exercise
compression, child dispatch or archive page reads.
The runner builds private CLI crypto helpers and requires real signed replay,
Project approvals, checkpoint copying, first-time archive reads, and a
zero-real-call receipt from every completed task. A missing adapter or raw
object-store operation counter fails full target acceptance.
Before the workload, `storage_archive_integration.py` runs inside the
disposable API container against real Directus PostgreSQL transactions and the
isolated S3 server. Its own synthetic ciphertext fixture exercises copy and
verified read, retry and row-lock serialization, the 24-hour source-copy gate,
pending-recovery refusal, exact prune count and deletion fencing. It also
checks Team-owned archive reads after pruning, overlapping page locators,
PostgreSQL JSON array readback, and Project chat/upload/embed attachment and
key-wrapper guards against concurrent deletion. Personal master and retiring
Team chat wrappers are checked separately. Its seeded rows are correctness
fixtures and never count toward capacity volume; a local unit test only verifies
the profile gate, not the PostgreSQL or S3 behavior.
The disposable account fence case checks that a same-owner personal Project
embed remains protected until its synthetic deletion fence exists, while a
Team Project link remains protected after that fence.
Client in-flight load and server task overlap are reported separately; a
four-process test AI worker cannot be mistaken for 500 concurrent executions.


### Reviewed current-base deployment

Publishing a candidate is not deployment. A preserved worktree can deploy an exact
reviewed candidate with `sessions.py deploy --session <existing> --reviewed-candidate
<full-sha> --reviewed-base <parent-sha> --only <all-candidate-paths> --title ...`.
Use `ci-source --base ... --resolved-patch ... --patch-sha256 ...` first. The adapter
requires the session's retained local candidate manifest and patch, exact parent,
digest, tree, commit identity, and full changed-path inventory.
It runs the ordinary integration gates and push lock, rejects selected-path upstream
drift and deletion amplification, and requires staged selected files to equal the
candidate. It checks original worktree/HEAD/index identity and skips source
synchronization; it never rewrites the source to fabricate a newer base.

### Remaining legacy coverage holds

These legacy workflows now fail explicitly before shared-dev execution. They are
unmigrated coverage, not passing skips: typed Task/Workflow CLI smoke, main-processor
CLI smoke and release core journeys. Their runner-local profiles and
cloud-only/provider requirements must be implemented before release. Public
self-host mocks do not replace official-cloud billing, eligibility or budget proof.


### Verified core admission

`ci_coordinator.py verify-pilot REQUEST_ID --activate` validates an overall passing
GitHub job, non-skipped real account browser preflight, runner-local source receipt
and shared-dev rejection before enabling core dispatch. It rejects runtime source
drift since the verified harness. `scripts/ci_coverage.py` lists supported core
specs; unported and cloud-only specs produce explicit holds, including in daily
batches. This partial cutover never means all E2E has migrated. The coordinator's
low-level submit command enforces the same coverage boundary.

The public core profile supplies fresh encrypted accounts and the real CLI. Task
spec admission permits candidate verification; it does not certify the candidate's
creator/eligibility contract or declare those product tests passed. Their selected
source must include the reviewed compatible implementation. Proof artifact links
retain source/harness/profile identities; visual review remains a separate gate.


### Installer coverage in the shared queue

`selfhost-smoke.spec.ts` uses the distinct `selfhost` execution mode. The adapter
executes the candidate's existing source-mode and image-mode installer workflow
commands and original Playwright assertions inside the same hosted job. It uses
the real installed API/frontend, creates its own user, and tests admin promotion.
It does not reuse the ordinary core fixture or claim that a core preflight proves
installation. Unsupported workflow expressions/actions fail visibly.

The outer workflow supplies Node/pnpm/Python setup and artifact transport. The
adapter records immutable workflow/source hashes, actual built image IDs, test
counts and verified container/volume cleanup. Private installer logs and generated
account material are excluded. The standalone legacy installer schedule must be
disabled at repository level after this routing is deployed, so all test jobs
share the coordinator's four-job cap. Admission still requires a real hosted run
before installer coverage can be marked verified.


### Disposable object storage

The `object_storage` capability adds a digest-pinned SeaweedFS S3 server,
loopback-only port9000, fresh runner credentials in the private Vault, and an
empty named volume removed with the batch. API/upload clients accept an explicit
`S3_ENDPOINT_URL` origin only with one configured `S3_REGIONS` entry. Default
Hetzner endpoints and region naming are unchanged. Both Docker DNS and runner
DNS resolve `storage.ci.test` to this disposable server; no shared bucket is read.

Startup verifies actual authenticated put/get/delete, per-bucket CORS,
presigned download and unsigned-access rejection. The selected original specs
then verify application persistence. This provides S3 protocol/application
coverage, not Hetzner multi-region failover or external email-delivery proof.
SeaweedFS is used because the application requires per-bucket CORS; the MinIO
community edition does not implement that API. See the upstream
[SeaweedFS quickstart](https://github.com/seaweedfs/seaweedfs/blob/master/README.md)
and [MinIO API limits](https://github.com/minio/minio/blob/master/docs/minio-limits.md).


The `uploads` capability adds the exact candidate upload image and a pinned
ClamAV daemon with genuine signature updates and mandatory healthy scanning.
The browser sends uploads through the runner's same-origin proxy; it forwards
unaltered multipart bytes and cookies to port8001 and sets `X-Target-Env: dev`.
Both internal target configurations point only to this runner's API. The upload
image builds only for batches that require it. This preserves scan/encryption
and persistence behavior; official cross-origin gateway policy and credentialed
SightEngine/transcription behavior are not claimed by this profile. Documentation
capture retains its original assertions and JPEG outputs in a separate artifact.


The `workflow_weather` capability retains the original real weather requests
(Bright Sky/DWD and Open-Meteo, with no provider credentials) and fresh Workflow
state. It adds the workflow queue and a Beat process filtered to the canonical
`workflows.scan_due_triggers` entry at its original interval. User AI-assignment
jobs and all other periodic jobs are excluded. The dispatcher keeps these suites
in separate batches from offline replay/storage; direct mixed submissions fail
closed. This capability does not authorize paid inference or search-provider keys.

Fresh account invites grant exactly 1,000 disposable credits. Provisioning accepts
the gift through the real first-party authenticated endpoint and verifies the
returned balance before browser execution; it never writes encrypted balances
directly. Credits do not provide paid-provider credentials or loosen network
restrictions. Receipts record the amount and real gift-acceptance method.

Committed replay suites with an original public-provider CLI phase can use the
existing gateway's fixed HTTPS CONNECT allowlist for explicitly configured supported sources. Backend/AI containers remain on the internal network; the proxy port
is not published on the host. Private DNS answers, paid-provider authorities and
shared-dev destinations are rejected before upstream connection. TLS remains
end-to-end with normal client certificate validation. Original provider requests
and assertions remain unchanged; no provider credentials are provisioned.

The shared-chat viewer receives a newly encrypted synthetic archived transcript,
not a historical shared-dev link. The fixture reuses candidate CLI crypto, seeds
only encrypted rows in the runner CMS, and performs actual authenticated client
sync and share creation before the original logged-out viewer assertions. It
does not claim audio generation/transcription-provider coverage. Missing fixture
setup fails explicitly; no external shared-chat URL is used as fallback.
