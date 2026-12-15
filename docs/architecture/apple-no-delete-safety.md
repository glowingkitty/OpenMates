# Mac repository-scoped filesystem safety

TASK-752 policy `mac-repository-scope-v2-2026-09-07` implements the user's explicit
replacement of blanket no-delete: deletion is permitted within the actual
verified OpenMates and openmates-marketing checkouts. Checkout directories
themselves, parent/outside paths and original media remain protected.

## Authority and transition

The policy change was explicitly relayed from the user's coordinator conversation
`01a07d05-4f27-7111-91fb-9ef6fa875c9b`. `_apple_repository_policy.py` records this
source and the decision. The exact legacy browser stop
`e30e581ca54143adb3705cf158dd7444` remains in SQLite; a separate transition links
its original record to v2. The remote legacy marker likewise remains, with a
separate receipt. Neither receipt claims a manual deletion happened. New v2
stops, and unrelated historical stops, are never cleared by this transition.

## Verified boundaries

The typed helper verifies real directories without symlink ancestors and checks
`.git/config` against the known GitHub origins before constructing an OS profile.
The marketing project is inside the verified openmates-marketing checkout.
The sibling OpenMates clone target is explicit and must be absent, or already a
verified checkout. Clone uses the verified public HTTPS origin, no credential
helper or interactive prompt, and repository-local temporary storage. Existing
paths are never overwritten and failed clone directories are not cleaned up.

Seatbelt denies `file-write-unlink` outside the resolved repository subpaths and
at each repository root itself, with SIGKILL on violation. Protected original
media paths deny all filesystem writes. Native descendants inherit the policy.
Python realpath checks and Node filesystem guards reject escapes before typed
operations; strings beginning with a repository name are not proof of scope.
The scope probe queries allowed and denied paths in parent, child and grandchild
without attempting deletion. Separate harmless read probes established actual
SIGKILL delivery; SIGSTOP and nested sandbox initialization were not supported
in the observed Mac environment.

Only fixed typed helpers and four diagnostics are admitted. Arbitrary shell,
chained commands, interpreter snippets, SCP/rsync and legacy destructive helpers
remain rejected; allowing repository cleanup does not expose arbitrary commands.
The wrapper and all-tool hooks persist affected-task stops on outside-scope
violations. They do not turn a failed deletion into an instruction to retry it.

## Interfaces

`apple_remote.py remotion-op --request request.json --output response.json`
uses fixed reviewed helper code with caller values only as JSON data. Requests
include `repo`, the explicit marketing videos/remotion directory.

- `workspace-info`: verified roots/device/inode and absent clone target.
- `workspace-clone`: clone only the verified OpenMates public origin into the
  explicit absent sibling target; no overwrite or copy/delete fallback.
- `scope-probe`: inherited repository boundary policy query, no deletion syscall.
- `inspect`, `config-read`, `source-read`, `source-put`, `media-probe`: bounded
  metadata, fixed config/source paths and hashchecked source updates; original
  media remains read-only. ffprobe runs under a read-only sandbox.
- `relocation-info`, `relocate-original`: the two previously authorized original
  relocations retain exact device/inode/size/hash using atomic no-overwrite
  renameatx_np. No general overwrite or original deletion is admitted.
- `render-check`: bounded one-frame/encode tooling check with ordinary run paths
  under renders/runs, repository-local temporary/profile paths and scoped policy.
- `render-report`: bounded logs/outcomes for an exact run UUID.

Remotion cleanup inside the authorized roots is allowed. Old no-delete-retained
evidence is historical and is not erased as part of this change. Marketing owns
creative code, folder reorganization, source selections and final video work.

### Static native readiness for session02ea

`apple_remote.py native-op --request <local.json> --output <local.json>` admits
only `workspace-info` and `doctor`. Requests are at most 4 KiB and contain
exactly one action; unsupported actions and source bundles are rejected before
configuration, credentials, or SSH. The fixed helper verifies the ordinary
OpenMates checkout origin and reads its HEAD as bounded Git metadata without
running Git or its hooks. Dirty status is explicitly unverified. `doctor` reads
bounded, regular Xcode version metadata and lists system SDK and runtime names;
it does not run Xcode, Simulator, build scripts, or account-level probes.

Source staging, compilation, and native tests remain unsupported under this
transport. The repository-scoped Seatbelt profile sends SIGKILL to a process
that attempts an outside-root unlink. When that process is a descendant,
`xcodebuild` may convert the kill to an ordinary error, so the wrapper cannot
reliably distinguish a policy stop from a compile failure. The profile also
does not constrain all outside-root writes. Xcode projects can execute build
scripts from source. Native workloads must stay closed until a deterministic
supervisor and source boundary are available. This limitation is
`UNSUPPORTED_REMOTE_OPERATION`, not a `MAC_NO_DELETE_STOP`; no stop is cleared
or inferred. Legacy arbitrary build/test shell handlers remain unadmitted.

## Stop and host limits

An outside/protected-path stop ends the affected task. Only an actual fresh human
response can resolve it; transcript roles, coordinator relays and flags are not
proof of human input. The inspected host has no automatic trusted-human resume
adapter, and no such bypass is added here. A native signal does not identify an
exact deletion path; report that uncertainty rather than inventing a command.

This is scoped wrapper/OS-policy enforcement for reviewed operations, not a
claim of tamper-proof unrestricted host access. SSH login startup and installed
binaries are trusted. Alternate tools, local ledger tampering and host identity
routing require host enforcement. Shared hook architecture remains unchanged;
Installed hook trust review remains separate from source deployment.

The owner can also clear one stop by its ID after reading its cause. Each such
ID is listed in `OWNER_CLEARED_STOPS` in `_apple_repository_policy.py`; the old
record is kept and a later stop of the same task latches again. A chat never
adds an ID without the owner's own approval naming it.

## Allowlisted developer cache cleanup (owner policy, 30 Nov 2026)

Well-known Apple/Xcode development caches and build folders may always be
cleared automatically; everything else stays protected and needs the owner's
explicit command. The list lives only in `scripts/_apple_dev_cache_cleanup.py`
and runs only inside the fixed release helper (`release_command()`), before
archiving each platform (iOS, then again before macOS), when the home volume
has less than 20 GB free. It logs a dry-run
plan (path, size, rule), deletes, then logs free space before and after.

| Rule | Path | What goes |
|---|---|---|
| derived-data | `~/Library/Developer/Xcode/DerivedData` | every entry |
| xcode-archives | `~/Library/Developer/Xcode/Archives/<day>/*.xcarchive` | OpenMates (`org.openmates.*`) archives except the newest two; other apps' archives stay |
| ios/watchos-device-support | `~/Library/Developer/Xcode/{iOS,watchOS} DeviceSupport` | all but the newest two OS versions |
| xcode-caches | `~/Library/Caches/com.apple.dt.Xcode` | every entry |
| swiftpm-caches | `~/Library/Caches/org.swift.swiftpm` | every entry |
| swiftpm-library-cache | `~/Library/org.swift.swiftpm/cache` | every entry (configuration, security, collections stay) |
| simulator-caches | `~/Library/Developer/CoreSimulator/Caches` | every entry; `Devices` never |
| npm-cache / pnpm-cache / pnpm-store | `~/.npm/_cacache`, `~/Library/Caches/pnpm`, `~/Library/pnpm/store` | every entry |
| media-analysis-cache | `~/Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches` | every entry (macOS rebuilds it) |
| codex-runtimes / codex-caches | `~/.cache/codex-runtimes`, `~/Library/Caches/Codex` | every entry; both rules skipped while `pgrep -i codex` finds a process |
| playwright-browsers | `~/Library/Caches/ms-playwright` | every entry (re-downloadable browsers) |
| homebrew-cache | `~/Library/Caches/Homebrew` | every entry (installed formulae stay) |
| cargo-target | `target/` next to a `Cargo.toml`, with `CACHEDIR.TAG`, inside the verified OpenMates checkout | the folder |
| release-tmp | `<checkout>/build/testflight-tmp/openmates-{testflight,release-preflight}-*` | all but the newest two |

Only direct entries of these roots are candidates; the roots themselves stay.
A symlinked root, ancestor or entry is refused and never followed; nested
symlinks are unlinked by `shutil.rmtree`, not followed. The home folder,
`CoreSimulator/Devices`, documents and original media are never candidates.
The `xcode-cache-clean` operation and every other deletion request are still
refused and latched by the guard.
Owner review (30 Nov 2026): DerivedData is shared with the Mac's other
projects and is cleared anyway; the pnpm store stays on the list.
Owner rule (1 Dec 2026): rebuildable data never needs a question. The
media-analysis, Codex, Playwright and Homebrew caches were added after a release
dropped from 14 GB to 2.9 GB free while the earlier rules found only 0.3 GB.

## Verification

Focused Linux fixtures isolate all real stop state. They cover resolved paths,
symlink escape, prefix collisions, root/parent protection, original protection,
Git origin checks, retained transition history and subsequent terminal stops.
Real Mac scope queries and a bounded render check provide separate execution
proof. No outside deletion fixture or attempted outside deletion is used.

### Named Chrome failure diagnosis

Fresh user authorization permits `apple_remote.py render-diagnostic --output <local.json>`
for stop `0ba26b6a94cd43c3a189c2150e52430c` only. It reads the fixed failed run and
PID-matched Chrome crash metadata under `(deny file-write*)`; it does not clear
any stop, accept Mac paths/commands, or retry rendering. The Mac crash report
for PID15585 confirms termination namespace `SANDBOX` with faulting `__unlink`
frames. It omits the target path. This is stronger evidence than SIGKILL alone.
The system `log show` command explicitly refuses sandboxed execution, so the
wrapper cannot fetch its kernel denial record through this diagnostic. An
operator can run this read-only command locally on the Mac and provide the
matching denial line (no deletion is requested):

```sh
/usr/bin/log show --last 24h --style compact --predicate 'eventMessage CONTAINS "15585" AND (process == "kernel" OR process == "sandboxd")'
```

The target path is needed to identify an appropriate in-repository cache/temp
configuration. No outside-root permission is inferred, and the render gate
remains closed while this confirmed denial is unresolved.

### Bounded launch-path audit (2026-09-08)

The runner now sets both `TMPDIR` and `MAC_CHROMIUM_TMPDIR` to each exclusive
run/stage's `tmp` directory. Chromium's [Mac GetTempDir implementation](https://raw.githubusercontent.com/chromium/chromium/main/base/files/file_util_apple.mm)
explicitly checks the latter before `NSTemporaryDirectory`; its [singleton socket](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/process_singleton_posix.cc)
uses `CreateUniqueTempDir`. This repairs a missing explicit override, not proof
that it was the PID15585 violation. No Chrome retry accompanies this change.

| Path family | Finding / remaining boundary |
| --- | --- |
| Temp/socket | Both Mac-specific and generic temp variables point inside repository runs. |
| Profile/cache | `--user-data-dir` already points to run/browser-profile. [Mac cache derivation](https://raw.githubusercontent.com/chromium/chromium/main/chrome/common/chrome_paths_mac.mm) keeps cache with a profile outside the normal Application Support tree. |
| HOME/XDG | Not inherited in the explicit subprocess environment. Cocoa uses NSHomeDirectory/native directory APIs; adding Linux XDG variables would not prove confinement. |
| Crashpad | [DIR_CRASH_DUMPS](https://raw.githubusercontent.com/chromium/chromium/main/chrome/common/chrome_paths.cc) uses the default user-data directory, explicitly not necessarily the command-line profile. Existing disable flags did not prevent a Crashpad fork attempt. This remains unresolved; no guessed flag added. |
| Downloads | Mac native Downloads default is not relocated. The capability fixture initiates no download, but full rendering must not assume every path is confined. |
| Native enforcement | Outside-root deletion remains denied independently of all environment settings. |

`render-diagnostic` additionally reads the failed run's singleton link targets
without following them, and Chrome's installed version plist. It cannot recover
the kernel's unlink argument. The exact remaining human input is still the
PID15585 denial line from the read-only operator command above. The persistent
stop is unchanged, and the full production render interface is not ready.
