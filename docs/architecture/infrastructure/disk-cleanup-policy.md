# Disk cleanup policy (dev host and build Mac)

Owner decision, 5 Dec 2026 (TASK-6543): disk space never blocks work, cleanup is
automatic and deterministic, and it is never a question for Marco. Chats do not delete
build data by hand: they call the one system below.

## Standing owner rule (22 Dec 2026, TASK-790)

Obvious test data and rebuildable data is removed automatically and deterministically by the
disk guard, by age and size rules, and is never a question for Marco: old dev database history
and snapshots, test proofs, screenshots and videos from tests, CI and E2B artifacts, build caches,
stale worktrees, and Docker layers and images that can be rebuilt. Only data that cannot be
rebuilt is a question for him: real user data, production backups, secrets, unpushed work. The
dev host stays below about 80% used (the coordinator cleans harder from 75%). A cause no rule
covers gets a new rule in `config/disk-policy/`. Nobody asks about it or deletes it by hand.

- `dev-db-history` (`scripts/host_disk_dev_db.py`): dev CMS revisions older than 7 days, in
  batches of 20,000 rows, then VACUUM, and VACUUM FULL while the table stays above 2 GB.
- `root-owned-leftovers` (`scripts/host_disk_root_leftovers.py`): candidates another rule chose
  but that hold root-owned files written by containers go through one throwaway container
  (no network, only the parent folder bound, only under the checkout or the recovery root).

## The system

| Piece | Where |
|---|---|
| Policy, dev host | `config/disk-policy/dev-host.json` |
| Policy, build Mac | `config/disk-policy/build-mac.json` (embedded into the Mac helper) |
| Policy, one project | optional `<repo>/.disk-policy.json` in a sibling project: `budget_gib`, `rebuildable_names`, `never_touch`, `state_worktrees` (keep-newest globs), `state_files` (max age) |
| Exact rules for sibling projects, idle workspaces and landed checkouts | `devhost disk sweep [--apply]` with `disk-rules.json` in the dev connector repository; without `--apply` it only counts. Log: `~/.local/state/devhost/disk-sweep.jsonl` |
| Entry point | `python3 scripts/disk_policy.py show / validate / run --machine dev-host [--apply] / run --machine build-mac / log` |
| Dev engines | `host_disk_cleanup.py` (age rules), `host_disk_budgets.py` (budgets, oldest first), `host_disk_projects.py` (sibling projects and sub-agent worktrees), `docker-cleanup.sh` (images and build cache), all run by `disk_coordinator.py` |
| Mac engine | `_apple_dev_cache_cleanup.py` inside the fixed release helper; scheduled maintenance through the Mac queue (`mac_testflight_queue.py enqueue-maintenance`, `scripts/mac-maintenance-setup.sh`) |
| Run log | `logs/disk-policy/<machine>.jsonl`: one line per run with policy version, mode, reason, free space before and after, and every path with its rule, size and why |
| Wake-ups | a build that failed for space is held (`disk_blocked`), the maintenance runs, the build is requeued and its chat told to continue; chats register `claude_chat_waiters.py add --kind disk` and are woken at 20 GiB free |

Deterministic means: every engine reads its numbers from the policy (the policy test
fails if `docker-cleanup.sh` or `resource_budget.py` drift from it), candidates are
ordered by (last use, path), so the same state gives the same plan, and a dry run
(`disk_policy.py run --machine dev-host`, `host_disk_cleanup.py` without `--apply`,
`host_disk_projects.py`) lists exactly what an apply would remove.

## Build Mac: SSD data root

Xcode's heavy data (DerivedData, Archives, iOS DeviceSupport, simulator devices) lives on the
external APFS volume "Photos & More" (case-sensitive, encrypted; policy `data_volume`). The Mac
maintenance moves it there automatically (`scripts/_apple_data_volume.py`; by hand:
`scripts/mac_xcode_data_to_ssd.sh`): ditto copy, entry-count check, link at the old path,
simctl device-count check for the simulator devices (else moved back), then the internal
original is deleted. Nothing moves while Xcode, Simulator or xcodebuild runs. The first run
finds the volume by name and records its APFS volume UUID in
`~/.config/openmates/mac-data-root` (root path, then `volume_uuid=`); later runs and the build
helpers find it by UUID, and links to an old mount path are re-pointed, so renaming the
volume does not break builds. Xcode.app and the system simulator runtimes stay internal.
With that file the remote helpers put `build/physical-device`, `build/testflight-tmp` and
`build/dsyms` in `<root>/openmates-build/` and fail at once with "The Xcode data SSD
("Photos & More") is not mounted or still locked" when the volume is missing (no fallback to
the internal disk). The cleanup follows a symlinked root only when it resolves to a real
directory inside the data root on a mounted non-boot volume; every other symlink stays
refused. The checkout rules apply to the relocated folders.

## Build Mac: no build data on the internal disk (enforced)

Owner rule (19 Dec 2026, TASK-8594): no project's build data stays on the Mac's internal disk;
policy `build_data_guard`, code `scripts/_mac_build_data_guard.py`.

- **launchd guard.** The Mac maintenance installs `~/Library/LaunchAgents/org.openmates.build-data-guard.plist`
  (a standalone copy of the guard with its policy, in
  `~/Library/Application Support/OpenMates/build-data-guard/`) and runs one pass itself. The agent runs
  every 10 minutes. A pass waits for no build: it skips while any project's build holds
  `/tmp/openmates-apple-xcode.lock` or Xcode, xcodebuild, Simulator or cargo runs. It sets Xcode's
  `IDECustomDerivedDataLocation` and `IDECustomDistributionArchivesLocation` to the SSD, moves the
  standard Xcode folders (above), then moves every existing `link_roots` folder (every project's
  `apple/build`, `.local`, `target`, simulator checkouts, `~/*-build`, `~/*-dSYMs`, DeviceSupport,
  Previews, SwiftPM, CocoaPods and cargo caches) to `<data root>/home/<same path>` and leaves a link.
  macOS privacy protection (TCC) refuses a launchd job write access to the external volume, so the
  agent's own moves fail with `Operation not permitted`; it still sets the Xcode defaults, finds every
  internal build folder and raises the alerts. The dev-host SSD watch reads its status every 10 minutes
  and, when the guard left a folder behind for any reason except an active build, queues one ssh
  maintenance pass (which has the access) at most every 30 minutes.
  Each pass also writes every linked folder into its checkout's local `.git/info/exclude`
  (`/apple/build`, `/.local`, never committed). Ignore rules with a trailing slash (`apple/build/`)
  match only real folders, so git listed the link as untracked; a release script that saves local
  changes before its checkout then committed the link to a backup branch, the checkout deleted it
  and the next build wrote about 14 GB to the internal disk again.
  Rebuildable `dd`/`DerivedData` folders inside are deleted instead of copied; everything else is
  moved, never deleted. A folder changed in the last 20 minutes waits for the next pass; `never_move`
  (Pictures, Movies, Documents, keychains, simulator devices, marketing originals) is never touched.
  Each pass writes `status.json` (free space, what moved, what is still internal, alert).
- **Fail fast.** Without the SSD the guard changes nothing. Builds then fail at the dangling links
  (OpenMates' release helper also refuses with "The Xcode data SSD ... is not mounted"), and the
  queue (`mac_testflight_queue.py`) checks the SSD read-only before every build: a missing SSD stops
  the build before it starts (exit 75, `ssd_blocked`), never a fallback to the internal disk.
- **Alerts.** `openmates-mac-ssd-watch.timer` (dev host, every 10 minutes,
  `mac_testflight_queue.py ssd-check`) reads the status with the read-only, write-denied
  `_mac_build_data_status.py`. It sends Marco one ❓ per spell when the SSD is missing, one alert when
  internal free space is under `alert_free_gib` (20 GiB), requeues held builds when the SSD is back,
  and queues a maintenance when the guard is not loaded or stale. `ssd-check --simulate-unmounted`
  checks an unknown volume UUID on the real Mac and prints what would happen without alerting.

## Build Mac: rebuildable build output of every project

Owner decision (11 Dec 2026): chats and the automatic maintenance delete rebuildable build
output without asking (`build_output_rules`): `~/*-build` folders, per-run folders under
`~/git/*/apple/build/` and `~/git/*/.local/*/apple/build/`, and their `dd` DerivedData. A
matched folder stays when it changed in the last 60 minutes, is a release folder
(`testflight*`), holds an archive or app package (`.xcarchive`, `.ipa`) or a Git worktree;
for such a folder only its `dd` goes. Symlinks, the OpenMates checkout (own rules) and
simulator devices are never matched. To clean now, queue a maintenance
(`python3 scripts/mac_testflight_queue.py enqueue-maintenance`); the no-delete guard admits
only that fixed helper, and everything else stays blocked as before.

- Nested worktrees count too (12 Dec 2026: 21 GB in `~/git/<project>/.local/<name>/<id>/apple/build`): `~/git/*/.local/*/*/apple/build/*` and its `dd` folders follow the same protections. DerivedData kept directly in such a worktree (`~/git/*/.local/*/dd`, `~/git/*/.local/*/*/dd`) is deleted too (12 Dec 2026: 12.5 GB). The usage report lists `~/git` six levels deep.

## Triggers

- Dev host: the coordinator schedule (hourly, every 30 min from 75% used, every 5
  minutes below the 45 GiB target while free space keeps dropping by 1 GiB between runs,
  otherwise every 30 min, since a rescan of an unchanged disk frees nothing), before every disk-reserving step (CI sources,
  deploys, builds) through the coordinator ledger, and on demand.
- Build Mac: every 4 h (systemd timer queues a maintenance in the shared Mac queue),
  before each release platform when less than 40 GiB is free, and after a build failed
  for disk space. Each Mac-queue project with a `maintenance` script runs it too.
- Build Mac, local Time Machine snapshots: whenever the Mac cleanup runs below the target,
  it first runs `tmutil thinlocalsnapshots / <target bytes> 4` (no admin rights; backups on
  the external Time Machine disk are untouched), and again after deleting, because deleted
  build output stays on disk inside a snapshot (11 Dec 2026: 23 GB deleted, 9.3 GB free).
  `deletelocalsnapshots` and `sudo` are never used.
- Alerts: one Discord push only when cleanup cannot reach the target, naming the
  largest users of the space. Never a request to delete things.

## Incidents behind the rules (5 Nov to 5 Dec 2026)

| # | Date | Machine | What filled up / blocked | Intervention | Rule now |
|---|---|---|---|---|---|
| 1 | 11-10 | dev | 185 worktrees, 98 GB | coordinator fix (5a78c1f55b) | `openmates-agent-worktrees` (24 h expiry, archive) |
| 2 | 11-12 | dev | worktrees 61 GB, own Rust targets; CI sources parked | chats deleted targets by hand | `rust-budget`, `rust-idle` |
| 3 | 11-15 to 17 | dev | Rust 38 GB, 1,540 CI runs; three chats waited, one reaped | b825a846 | `rust-budget`, `ci-artifacts-budget`, disk waiters |
| 4 | 11-23 to 27 | dev | 97% used, worktree evidence, sibling targets | Codex chat, d944bde6 | `worktree-rebuildables-budget`, `project-worktrees` |
| 5 | 11-28 | dev | 4.6 GB free, coordinator ledger full | ea2af50c25 | target 45 GiB, ledger reserve |
| 6 | 11-30 | dev | 5.8 GiB free; 21 GB Rust in idle sibling projects | d944bde6 by hand | `project-worktrees` (sibling targets are rebuildables) |
| 7 | 12-02 to 03 | dev | 3.3 GiB free; worktree creation refused | Codex chats by hand | separate Docker worker, `docker-images-cache` |
| 8 | 12-04 | dev | 4.8 GiB free; idle checkouts never archived; alerts rejected | cff3c25b by hand | `openmates-agent-worktrees`, alert text fixed |
| 9 | 12-05 | dev | 28 GiB free; dev-runtime images +6 GB/day, sibling projects 49 GB, 109 idle worktrees | this work | `docker-images-cache` (2 h unused-image age below target), `project-worktrees` |
| 10 | 12-05 to 19 | dev | 97% used, 11 GiB free; CI sources refused | this work (TASK-3137) | two silent crashes fixed (`host_disk_projects._within` Path vs str killed every host cleanup; the hourly size log failed its import under `python3 -I`); the disk notice now names failing cleanup kinds; root cleanup daily and started at 85% |
| 11 | 12-25 | dev | 8.8 GiB free while the automatic cleanup freed almost nothing: landed deploy checkouts kept for their own `.env` link and logs, one upload copy per worktree and commit (290 MB each), 4 GB of old AI test user recordings, and two sibling project folders (45 GB together, about half of it build and test data) that no rule covered | this work (TASK-2218) | `deploy_scaffolding_only`, one upload copy per repository and commit (`e2b-run-uploads`), `ai-test-user-media`, `devhost disk sweep` for sibling projects and idle workspaces; `vercel build`, `trunk` and `build*.sh` are refused on the dev server |
| M1 | 11-27 | Mac | 7.8 GiB free before upload | recovered | 40 GiB target, 4 h maintenance |
| M2 | 11-27 | Mac | `ld` errno 28, 4 GB free | another project's chat by hand | `derived-data`, checkout `cargo-target` |
| M3 | 11-28 to 30 | Mac | old release run folders, 2.9 GB free | automatic, partial | `release-tmp` (keep 2), project maintenance step |
| M4 | 11-30 | Mac | ENOSPC in an OpenMates archive | Marco by hand on the Mac | allowlisted cache rules (c60955efb4) |
| M5 | 11-30 to 12-01 | Mac | 9 failed OpenMates builds; caches not allowlisted | chat retried | media-analysis, Codex, Playwright, Homebrew caches; requeue after maintenance |
| M6 | 12-03 | Mac | back-to-back releases | automatic | 4 h maintenance keeps 40 GiB |
| M7 | 12-04 | Mac | duplicate 7.9 GB simulator runtime | chats removed it by hand | none: simulators are never deleted (owner, 6 Dec); the 4 h maintenance frees space elsewhere |
| M8 | 12-05 | Mac | 153 Xcode export temp folders (15 GB), 121 MB free; OpenMates build at 5.1 GB between platforms | a chat by hand | `xcode-export-temp`, `xcode-archives` (newest per app and platform) |
| M9 | 12-05 | Mac | 4 per-commit device-lane builds (23 GB), 11 GiB free; maintenance also blocked by a missing guard identity, `simctl` without Xcode over SSH and a dead queue worker | this work | `physical-device-builds` (newest 2 stay), maintenance identity, `DEVELOPER_DIR`, orphaned queue entries recovered |

Root-only space (orphaned Docker overlay2 layers, container json logs, the journal)
is handled by `scripts/host_disk_root.py` once `sudo bash scripts/host-disk-root-setup.sh`
is installed: a daily timer, plus `disk_policy.py run --apply` starting the unit at 85%
used through a sudoers rule limited to that one `systemctl start` (TASK-3137). On
19 Dec 2026, before it was installed, 45 GB in 1,076 overlay2 folders were referenced
by no image or container.
