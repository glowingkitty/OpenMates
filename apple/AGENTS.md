# OpenMates Apple App Instructions

This app must be built as a custom OpenMates interface, not as a stock iOS/macOS app with native controls.

**Owner approval first (owner, 6 Dec 2026, hard rule):** no new SwiftUI view and no changed look ships before Marco approved it: the approved web `/dev/preview/compare/<slug>` page is the reference, plus a simulator screenshot of the Apple version next to it (`scripts/ui_approval.py request ... --apple-screenshot`). Reuse existing views and the shared web card renderer before any new container. Deploy gate: `scripts/ui_approval_guard.py`. Flow: `docs/architecture/frontend/ui-approval.md`.

## Product UI Rule

Do not use default platform product UI for OpenMates screens. Product UI includes chat, settings, embeds, fullscreen embeds, account/auth flows, share flows, legal/public chats, and app chrome.

Avoid these SwiftUI defaults in product UI:

- `List`
- `Form`
- default `NavigationStack` / `NavigationView` chrome
- `.toolbar`, `ToolbarItem`, `.navigationTitle`, `.navigationBarTitleDisplayMode`
- default `Menu`
- default `Picker`
- default `Toggle`
- default `Button` appearance
- default `.sheet` or `.alert` for app-owned flows
- default `.contextMenu` for app-owned menus

Allowed exceptions are OS-owned capability pickers or controllers where the system UI is the product contract, such as photo picker, file importer/exporter, share sheet, camera capture, passkeys, permissions, and platform authentication prompts.

## Required Architecture

Build product UI from OpenMates primitives in `OpenMates/Sources/Shared/Components`.

Use custom primitives for:

- buttons and icon buttons
- text inputs and composer controls
- settings rows, settings sections, tabs, and selectors
- app-owned overlays, dialogs, popovers, action menus, and fullscreen chrome
- embed cards, embed grouping, and embed fullscreen controls
- chat header, chat list rows, message actions, and composer

Every primitive should consume generated design tokens from the web app where possible:

- `ColorTokens.generated.swift`
- `SpacingTokens.generated.swift`
- `TypographyTokens.generated.swift`
- `GradientTokens.generated.swift`
- `ComponentTokens.generated.swift`
- `Icons.xcassets`

The rendered Svelte app is the source of truth for component structure, behavior, and visual values. Native SwiftUI should mirror the browser-computed component intentionally instead of approximating it from platform defaults or source files alone.

Before touching native product UI, inspect the rendered web component and record its element tree plus computed CSS values. For focused component debugging, prefer its user-confirmed isolated `/dev/preview/<component-path>?chrome=0` state and the corresponding Apple Debug Simulator preview. A registry mapping or source file alone is not visual approval. Use the regular product route when the isolated fixture cannot represent the required state, and verify the final change in its real parent flow to cover container layout, navigation, stores, and responsive behavior. See [isolated Apple component previews](../docs/architecture/apple/component-previews.md) for configuration, isolation, and verification.

If an interaction state is needed, drive the existing `*.spec.ts` test or a temporary browser/scripted flow based on existing tests to reach that state, then inspect the computed values. Svelte and CSS source files explain intent, but the browser-computed output is the final parity target.

## Core logic lives in Rust

Non-UI logic does not belong in Swift. The shared Rust client core
(`packages/openmates-rust`, crate `openmates-sdk`) owns transport and reconnect,
sync, keys and crypto, the encrypted local cache, drafts, send, streaming,
completion recovery, search and settings/project policies. The Apple app reaches
it through UniFFI (`packages/openmates-apple-bindings`): the "Build OpenMatesCore"
script phase builds one static library per build (`build-xcframework.sh
--xcode-phase`), and the generated Swift, C header and modulemap are committed in
`apple/OpenMatesCore` and compiled into the app targets (regenerate with
`build-xcframework.sh --update-bindings`; CI `apple-core` fails when they are
stale). Swift keeps SwiftUI/UIKit
views and view state, platform APIs (APNs, widgets, Live Activities, Spotlight,
StoreKit, media, haptics, pickers, passkeys, background tasks) and Keychain
storage of the core's credential snapshots.

- Do not add or change protocol, sync, crypto, cache or retry/deletion policy in
  `Sources/Core/**` or `OpenMatesShared/**`; add it to the core and bind to it.
  A defect fix in not-yet-migrated Swift logic is allowed and is marked
  `shell-only: bugfix-in-frozen-code <capability>` in the deploy message.
- Migration order and per-capability status: `docs/plans/client-core-one-core-three-shells/plan.yml`
  (bridge, crypto+keys, sync+cache, send/stream/recovery, drafts/search/settings/projects).
  Each step deletes the Swift it replaces and the web-parity tests of that subject.
- `apple-unit` and `apple-ui` jobs compile first (all Swift errors of the app and test
  targets listed when the build fails) and test on that build; submit them together.
  `ci_coordinator.py submit --mode apple-build --spec all` is the build alone.
- XCTest/XCUITest run on GitHub `macos-26` (`ci_coordinator.py --mode apple-unit`,
  `--mode apple-core`). The Mac is for TestFlight, device/APNs and real-account tests.
- Rules: `.claude/rules/client-core.md`; contract: `specifications/architecture/client-core/`.
  The UI rules in this file are unchanged.

## Apple/Web Parity Program

Parity here means UI and user-visible behavior. Logic parity between Swift and web TypeScript is no longer a goal: logic moves into the Rust core and its parity tests are deleted with it (see "Core logic lives in Rust").

For broad Apple UI parity work, use the program Plan in `docs/plans/apple-ui-parity-program/plan.yml` and the matrix in `docs/architecture/apple/parity-matrix.md` before adding one-off native UI tests.

For deterministic debugging and parity evidence, start with `python3 scripts/apple_evidence_bundle.py --surface chat` or `--surface all`. This writes a sanitized JSON bundle under `test-results/apple-evidence/`, runs the Linux-safe static parity gates by default, and can opt into remote Mac evidence with `--remote build-ios`, `--remote test-ios --only-testing <target>`, or `--remote startup-ios`.

The current rollout is chat-first. Regenerate the inventory with `python3 scripts/apple_parity_audit.py`; the program data lives in `test-results/apple-parity-inventory.json` under `programs.apple_ui_parity_program`.

Use the hybrid gate consistently:

- Blocking from the start: missing mappings, missing required identifiers, missing fixtures, stale fixtures, missing native tests, missing known renderers, forbidden generic fallbacks, broken behavior, and structural order drift.
- Warning from the start: unpromoted visual/style drift from typography, spacing, color, radius, shadow, animation, or rasterization.
- Promotable to blocking: reviewed visual/style checks with an explicit surface, state, tolerance, artifact source, and native-difference rule.

For chat parity changes, run `python3 scripts/apple_chat_parity_audit.py` after regenerating the inventory. It verifies the chat guardrails and the Apple UI parity program inventory before Mac/Xcode evidence is available.

## SwiftUI / UIKit Strategy

OpenMates is SwiftUI-first for product UI composition, design-token usage, and parity with the Svelte web source of truth. Do not rewrite screens to UIKit by default.

Use UIKit selectively when a surface is performance-critical, platform-owned, or cannot be implemented correctly in SwiftUI:

- long virtualized feeds
- chat transcript/message lists when profiling shows scroll hitches or streaming jank
- rich embed grids/lists with many images, videos, maps, PDFs, animations, or dynamically-sized cells
- gesture-heavy real-time interactions where direct view manipulation avoids SwiftUI state-diffing churn
- PDF, map, video, web, camera, canvas/sketching, share, authentication, and similar system-backed views

Before replacing a SwiftUI product surface with UIKit:

1. Identify a concrete bottleneck through profiling, visible jank, or a repeatable reproduction.
2. First reduce expensive SwiftUI body work, broad state invalidation, and avoidable layout churn.
3. If the issue is scrolling, virtualization, reuse, or frame stability, wrap a UIKit `UICollectionView` or `UIScrollView` implementation in SwiftUI with `UIViewRepresentable`.
4. Keep surrounding app chrome and screen composition in SwiftUI unless the whole surface is proven problematic.

## Svelte ↔ Swift Cross References

Every Swift product UI file must list its source Svelte/CSS files in the header comment.

Every Svelte product UI file must list its native Swift counterpart files in its header comment when a counterpart exists. The header should include a `Native Swift counterparts:` section with project-relative paths, for example:

```svelte
<!--
  Native Swift counterparts:
  - apple/OpenMates/Sources/Features/Chat/Views/ChatView.swift
  - apple/OpenMates/Sources/Features/Chat/Views/ChatHeaderView.swift
-->
```

If no native counterpart exists yet, write `Native Swift counterparts: none yet` so the gap is explicit.

## Specification ↔ Apple Proof Traceability

Every touched production Swift file that implements approved Specification
behavior must list the project-relative `specifications/**/specification.yml`
path and exact assertion IDs in its file header. Every Apple unit or UI test that
proves those assertions must carry the repository's existing metadata immediately
above the test declaration, for example:

```swift
// contract-test: direct surface=gui.apple assertions=pii.composer.detect-redact-exclude
func testComposerReplacesDetectedPIIBeforeSend() { ... }
```

Classify partial or lower-level evidence as `supporting`. The Specification must
declare Apple through `applies_to.gui.implementations.apple`; do not invent new
Specification YAML fields for source paths. After metadata changes, run
`python3 scripts/specifications.py generate` and validate the affected bundle.
The generated `specifications/generated/assertion-index.yml` provides the
reciprocal link from each assertion to its Apple proof path and line. Production
source references establish implementation ownership; contract-linked tests
establish proof.

## Implementation Standard

When touching a screen that still uses default product UI, convert the touched area to OpenMates primitives before adding new behavior. Do not add new default controls to legacy screens.

Prefer:

- `ScrollView` / `LazyVStack` with custom rows over `List` or `Form`
- custom header bars over `.toolbar`
- custom segmented/select controls over `Picker`
- custom toggle rows over `Toggle`
- custom overlays over app-owned `.sheet`
- `Icon(...)` assets over `Image(systemName:)`
- `.buttonStyle(.plain)` plus OpenMates styling over default button rendering

Performance matters. Avoid expensive work in SwiftUI `body`, including markdown parsing, JSON parsing, image decoding, sorting/filtering large arrays, embed payload normalization, and repeated formatter construction. Cache parsed render data with stable IDs, and keep state scoped narrowly so message-level updates do not invalidate entire screens.

## Native Diagnostics And Logging

### Core UI test recordings

For material Apple UI and interaction changes, retain and deliver video of the
successful core relevant end-to-end tests. Use a focused Xcode test plan with
Automatic Screen Capture set to “On, and keep all” and video as the preferred
format; do not record the entire suite by default. Preserve failure/retry clips
when present. Export the recordings from the original result bundle and bind
each clip to its test, result, source identity and app version/build.

Show the playable recordings in the final response for user inspection.
Keep personal-account evidence private. A passing test without a usable video
leaves the requested visual proof pending; report capture/export limitations
accurately. Retry an export or upload from retained artifacts without rerunning
an otherwise passing test. Screenshots supplement the required core videos.

### LLDB runtime investigation

Use LLDB for reproducible native crashes, hangs, unexpected state transitions,
and runtime failures on iOS, iPadOS, macOS, and watchOS. After reading existing
evidence, inspect the smallest relevant failure with a source-matched Debug
Simulator build or another already-authorized debuggable process. Capture a
targeted breakpoint/backtrace or exception stop before selecting a runtime fix;
use Instruments and phase timings for performance measurements as appropriate.
Compiler errors and purely static reviews do not require a debugger session.

Use Xcode's debugger or the installed Xcode's `xcrun lldb`. Record the source,
binary version/build, target, breakpoint or stack observation, and sanitized
conclusion. Keep attachments bounded: a stopped process cannot serve normal
network traffic. Resume and detach promptly, and do not treat a disconnect or
latency measurement produced while stopped as an independent product failure.

Preserve the user's delivery route and installed app/account data. If TestFlight
signing, device permissions, tooling, or a resource guard prevents attachment,
record that actual limitation and continue with symbols, crash reports and
privacy-safe diagnostics; never re-sign an installed app or bypass a guard.
LLDB output must not contain message/draft plaintext, keys, credentials, tokens,
cookies, private payloads, or share fragments. Prefer stacks, counts and control
state; do not mutate application state or invoke side-effecting expressions to
bypass authentication, privacy checks, or persistence protocols.

Use `NativeDiagnostics` for Apple product diagnostics instead of adding new ad-hoc `print` calls or isolated `Logger` calls. Use `NativeSyncPerfLog` for sync/chat-opening/embed-hydration phase timings so those entries continue to reach unified logging and issue/debug buffers.

Diagnostics must remain privacy-safe: never log message plaintext, encryption keys, auth/session tokens, cookies, push tokens, full share URL fragments, request/response bodies, private file paths, or raw typed text. For performance instrumentation, use the approved diagnostics helpers (`NativePerformanceMonitor`, MetricKit summaries, or signpost-style phase logs) and keep payloads to counts, durations, sanitized categories, and hashed/prefixed identifiers only.

## Local Mac Build

A fresh checkout needs inputs that are generated rather than committed. On the
Mac run `scripts/apple_local_prepare.sh` once per pull (`--check` only reports
missing tools). It needs Xcode 26.2 or newer, Node.js, python3 and rustup. It
writes the design tokens and locales, the pinned Whistle link inputs, and the
Rust toolchain with Apple targets in `<repo>/.tmp`. The UniFFI Swift bindings
are committed in `apple/OpenMatesCore`. The "Build OpenMatesCore" phase builds
the Rust static library on each build, so the first build of a platform takes
several minutes longer.

- macOS: scheme `OpenMates_macOS`, destination My Mac. Without the project's
  signing team, `scripts/apple_local_macos.sh` builds an ad-hoc signed copy.
  That copy has no App Groups or shared keychain.
- iOS Simulator: scheme `OpenMates_iOS` on an iPhone 17 simulator. A physical
  device needs the project's signing team in Xcode. The embedded Watch app adds
  a watchOS core build (arm64_32 uses the pinned nightly build-std toolchain).
- Debug builds default to the development server (`app.dev.openmates.org`).
  Switch servers under Settings, Server connection.

## Remote Mac Verification

XCTest and XCUITest suites run first on GitHub `macos-26` runners
(`ci_coordinator.py submit --mode apple-unit|apple-core|apple-ui`). Use the Mac below for
TestFlight, physical-device/APNs and real-account tests, or while those CI modes
are unavailable.

When the active coding session runs on a Linux/dev server, verify Apple-backed
surfaces (chat, sync, auth, settings, embeds, billing, shared UI, app chrome,
provider result rendering) first through the CI modes
(`ci_coordinator.py submit --mode apple-core|apple-unit|apple-ui`). Use the redacted
wrapper in `scripts/apple_remote.py` only for the exceptions: TestFlight,
physical device/APNs and real-account tests.

Use only operator-provided connection details from local runtime configuration,
such as `~/.ssh/config`, environment variables, or the current chat. Never commit
private connection details to the open source repository. This includes
hostnames, IP addresses, usernames, SSH aliases, tailnet names, device names,
auth keys, and local filesystem paths outside generic placeholders.

Remote verification flow:

1. Run `python3 scripts/apple_remote.py status` to confirm redacted SSH reachability before running build commands.
2. Run `python3 scripts/apple_remote.py doctor` to verify Xcode, simulator,
   repository, scheme, and current Watch-test readiness. The doctor command is
   intentionally sanitized and should be the first stop for AI agents before
   deeper native debugging.
3. Locate the Mac checkout without printing private paths. Prefer known local
   configuration; if needed, use a sanitized project lookup for
   `apple/OpenMates.xcodeproj` and report only success or `project_not_found`.
4. Commit and push intended local changes before Mac verification. Do not copy
   edited source files to the Mac checkout by hand except for throwaway local
   experiments that will never be committed. Git is the source of truth for
   getting updated source onto the Mac.
5. In the Mac checkout, run `git status --short` and avoid overwriting local user changes.
6. Update the Mac checkout with `git pull --ff-only` when the tree is clean. If
   the Mac checkout is dirty, stop and resolve the dirty state explicitly before
   testing committed changes.
7. Before native end-to-end UI tests that depend on first-run, login, signup,
   permissions, local storage, Keychain, or notification prompts, uninstall the
   app from the target simulator so the run starts from a clean app container:
   `python3 scripts/apple_remote.py simctl -- uninstall booted org.openmates.app`.
   Ignore the uninstall error only when the app is already absent.
8. At minimum, run `python3 scripts/apple_remote.py build-ios --simulator "iPhone 17"`
   to prove the native project compiles.
9. For native test coverage, run `python3 scripts/apple_remote.py test-ios --simulator "iPhone 17" --only-testing "OpenMatesUITests/<testName>"`.
10. For iOS startup, crash, screenshot-status, and log-status evidence, run
    `python3 scripts/apple_remote.py verify-ios-startup --simulator "iPhone 17" --duration 60`.
    Add `--fresh-install` only when the check intentionally needs first-run or
    clean-container state.
11. For macOS startup, crash, and log evidence, run
    `python3 scripts/apple_remote.py verify-macos-startup --duration 60`.
    The macOS verifier skips broad desktop screenshots by default for privacy;
    use a targeted macOS UI test artifact for visual evidence.
12. For Apple Watch runtime launch checks, run
    `python3 scripts/apple_remote.py verify-watch-startup --simulator "Apple Watch Series 11 (46mm)" --duration 60`.
    Current Watch unit tests live under the iOS unit-test target, so use
    `python3 scripts/apple_remote.py test-ios --only-testing "OpenMatesTests/<WatchTestName>"`
    until `doctor` reports a dedicated Watch test scheme.
13. After verification, shut down any simulator booted by the session with
    `python3 scripts/apple_remote.py cleanup` unless the operator explicitly asks
    to keep it running.
14. Clean up only temporary artifacts created by the current session, such as
    copied screenshots or throwaway build logs. Do not delete unrelated
    DerivedData, caches, or local checkout changes.
15. Report only generic evidence in committed docs and summaries: build command
    class, scheme, simulator family, result, and sanitized failure classes such as
    `ssh_failed`, `project_not_found`, or `xcode_build_failed`. Keep private
    connection details in local shell history or operator notes, not repo files.

For cross-client work, the parity wrapper from the repo root can run Mac checks
for the exceptions above (CI modes `apple-core|apple-unit` come first):

```bash
python3 scripts/verify_parity.py --run --web-spec <name>.spec.ts --apple build
```

Use `--apple test --only-testing "OpenMatesUITests/<testName>"` when a targeted
native test exists. Use `--apple skip --skip-apple "Apple not affected"` only
when the changed surface has no Apple counterpart.

## TestFlight delivery

Every TestFlight milestone updates all supported Apple platforms together: the
iOS archive must contain the companion Watch app, and macOS must be uploaded
separately with the same marketing version and build number. On the release Mac,
use `python3 scripts/apple_testflight_release.py`. It archives both products,
checks the embedded Watch app and universal macOS architectures, reuses the
existing ExportOptions plist, uploads both archives, and waits for both App Store
Connect builds to become valid. Stages are resumable from source-bound receipts
under `.runtime/testflight-build-N/`; use `--rebuild-stale-archives` when the
script reports that preserved archives no longer match current source. Run
`--dry-run --build-number N` for a bounded command preview.

App Store Connect API credentials may come from `APP_STORE_CONNECT_API_*` or the
existing `~/.config/openmates/apple-remote.json`. With credentials configured,
one invocation selects the next unified build number and verifies processing.
Without them, pass `--build-number N`; Xcode may use its signed-in account for
upload, but the script must finish as `uploaded_processing_unverified` and print
the exact `--verify-only` resume command. That status is not a completed
TestFlight release. No Vercel credential is part of Apple release delivery.

Use `scripts/apple_remote.py deploy-latest-testflight --branch dev` only when the
release must execute on the configured remote Mac. It must meet the same
all-platform and processing requirements. A successful iOS upload alone is not
a complete release.

Validated 2026-06-08 from the Linux dev server: a configured SSH alias reached
a Tailscale Mac, `xcodebuild -version` responded, sanitized project lookup found
the checkout, `xcodebuild -showBuildSettings` worked, and a generic
`OpenMates_iOS` iOS Simulator build completed successfully.
