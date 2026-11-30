# Draft: allowlisted Mac dev-cache cleanup before TestFlight archives

Status: **draft for owner review, not applied.** The patch is
`mac-dev-cache-cleanup.diff` in this folder. Nothing in it runs until the owner
applies it.

## Why

The Mac no-delete guard refuses every deletion on the release Mac. When the disk
fills with Xcode build data, TestFlight uploads stop and wait for a person to
free space by hand. Owner policy (30 Nov 2026): well-known Apple/Xcode development
caches and build folders may always be cleared automatically; everything else
(documents, personal folders, simulator devices, original media, anything not
listed) stays protected and needs his explicit command.

## What the patch allows

Only inside the fixed TestFlight release helper (the queue worker's
`release_command()`), before archiving, and only when the home volume has
**less than 20 GB free**:

| Rule | Path | What goes | Why it is safe |
|---|---|---|---|
| derived-data | `~/Library/Developer/Xcode/DerivedData` | every entry | build intermediates; rebuilt on the next build |
| xcode-archives | `~/Library/Developer/Xcode/Archives/<day>/*.xcarchive` | OpenMates (`org.openmates.*`) archives except the newest two | other apps' archives are never touched |
| ios/watchos-device-support | `~/Library/Developer/Xcode/{iOS,watchOS} DeviceSupport` | all but the newest two OS versions | Xcode re-copies symbols from a connected device |
| xcode-caches | `~/Library/Caches/com.apple.dt.Xcode` | every entry | Xcode's own caches |
| swiftpm-caches | `~/Library/Caches/org.swift.swiftpm` | every entry | re-fetched on the next resolve |
| swiftpm-library-cache | `~/Library/org.swift.swiftpm/cache` | every entry | its `configuration`, `security` (fingerprints) and collections stay |
| simulator-caches | `~/Library/Developer/CoreSimulator/Caches` | every entry | `CoreSimulator/Devices` is never a candidate |
| npm-cache | `~/.npm/_cacache` | every entry | download cache |
| pnpm-cache / pnpm-store | `~/Library/Caches/pnpm`, `~/Library/pnpm/store` | every entry | re-downloaded on install |
| cargo-target | `target/` next to a `Cargo.toml` with `CACHEDIR.TAG`, at most 3 levels deep in the verified OpenMates checkout | the folder (includes `incremental/`) | cargo rebuilds it |
| release-tmp | `<checkout>/build/testflight-tmp/openmates-{testflight,release-preflight}-*` | all but the newest two | see note below |

Rules enforced in code (`scripts/_apple_dev_cache_cleanup.py`):

- Only direct entries of these roots are candidates; the roots themselves stay.
- A symlinked root, ancestor (up to home) or entry is refused and logged, never
  followed. Nested symlinks inside a cache are unlinked, not followed.
- The home folder, its parents, `CoreSimulator/Devices`, documents and media
  are never candidates (`refuse_reason`).
- Log order: free space before, dry-run plan (rule, size, path, reason),
  deletions, free space after and bytes freed. A locked entry is logged as
  `dev_cache_cleanup_failed` and the release continues.
- Every other deletion is still refused and latched by the guard, including the
  existing `xcode-cache-clean` verb. The Claude/Codex hook is unchanged.

Files changed: `scripts/_apple_dev_cache_cleanup.py` (new),
`scripts/_apple_release_remote.py` (calls it before archiving),
`scripts/apple_no_delete_guard.py` (embeds it into `release_command()`),
`scripts/mac_testflight_queue.py` (docstring),
`docs/architecture/apple-no-delete-safety.md` (policy section), tests in
`scripts/tests/test_apple_dev_cache_cleanup.py` (new) and
`scripts/tests/test_apple_no_delete_guard.py` (cleanup runs before any
release script).

## Points for review

1. **Archives.** Our release scripts do not write to
   `~/Library/Developer/Xcode/Archives`; they archive into temporary folders under
   `<checkout>/build/testflight-tmp/`. The patch therefore prunes both: OpenMates
   archives in the Xcode folder (by bundle id) and our own temporary archive
   folders, keeping the newest two of each.
2. **DerivedData is shared.** Clearing it also clears other projects' build data
   on the Mac and slows the next build of each. It only happens under 20 GB free.
3. **`~/Library/org.swift.swiftpm`.** Only its `cache` subfolder is allowed; the
   rest holds configuration and package security fingerprints.
4. **pnpm store.** Allowed as a cache; drop the `pnpm-store` row if you prefer.

## Verification (on the dev server, against a fake home folder)

`pytest scripts/tests/test_apple_dev_cache_cleanup.py
scripts/tests/test_apple_no_delete_guard.py scripts/tests/test_mac_testflight_queue.py
scripts/tests/test_apple_remote_testflight.py
scripts/tests/test_apple_remote_repository_policy.py`: 145 passed with the patch
applied. Covered: allowlisted entries deleted; newest versions/archives, roots,
other apps' archives, SwiftPM config, documents and media kept; paths outside the
list, `CoreSimulator/Devices`, home and its parents refused; a symlink escaping a
root refused and its target kept; a symlinked root refused; nested symlinks not
followed; dry run deletes nothing; skip above 20 GB; cleanup runs before any
release script. Nothing was run on the Mac.

## How to apply

Tell an agent chat: **"Apply the Mac cache cleanup draft (TASK-312)."** It then
applies the patch from the canonical checkout, runs the tests above and deploys:

    git apply docs/architecture/apple/drafts/mac-dev-cache-cleanup.diff

After applying, delete this drafts folder in the same commit.
