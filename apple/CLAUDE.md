# Claude / Human Implementation Notes

## Apple app = the web app in a native shell (owner, 19 Dec; PROVISIONAL, final after Marco's iPhone test of web mode)

These rules override everything below that says otherwise (porting Svelte UI to
SwiftUI, native parity screens, native embed renderers).

1. The Apple app shows the web app (web mode: a WKWebView with a narrow bridge,
   `apple/OpenMates/Sources/Features/WebShell/`, design
   `docs/architecture/apple/web-interface-shell.md`, Specification
   `specifications/features/apple-web-interface/`). Web mode is the default in
   release builds (TestFlight); the native interface stays as a fallback
   (`openmates://app-interface/native`). Parity with the web comes from the web
   code itself: never port Svelte UI to SwiftUI.
2. Native code only for: push, Share extension, Watch, Siri, widgets,
   Keychain/passkey login, offline storage and the device bridges (camera,
   microphone, uploads, keyboard, safe areas). Every other UI change happens in
   the web app (`frontend/`), and reaches the Apple app with the next web deploy.
3. No new native UI screens and no new native embed renderers. Change native-mode
   UI only to fix a critical bug while native is still the fallback.
4. Testing: submit affected Apple tests through the shared queue in `apple/AGENTS.md`.
   Run `apple-web-interface*` web tests in WebKit at iPhone size through E2B,
   TestFlight through the build Mac, and the real iPhone only for device-only
   features (push, passkeys, camera, microphone, Share extension, Watch).

After Marco's iPhone test passes, this section becomes final and gets the
native cleanup plan (which Swift code is deleted).


The Apple app must not be implemented with stock iOS/macOS product UI. Use the custom OpenMates SwiftUI design system and generated web design tokens.

**Owner approval first (owner, 6 Dec 2026, hard rule):** no new SwiftUI view and no changed look ships before Marco approved it: the approved web `/dev/preview/compare/<slug>` page is the reference, plus a simulator screenshot of the Apple version next to it (`scripts/ui_approval.py request ... --apple-screenshot`). Reuse existing views and the shared web card renderer before any new container. Deploy gate: `scripts/ui_approval_guard.py`. Flow: `docs/architecture/frontend/ui-approval.md`.

OpenMates is SwiftUI-first, not SwiftUI-only. Keep app chrome, screen composition, and Svelte-to-native product UI parity in SwiftUI by default. Use UIKit selectively for measured performance bottlenecks, platform-owned capabilities, and surfaces where UIKit's reuse/direct-manipulation model is clearly better.

The rendered web Svelte app is the source of truth for:

- chat header structure
- message input/composer behavior
- settings layout and rows
- embed cards, grouping, and fullscreen
- custom menus, overlays, and action buttons
- spacing, color, typography, gradients, icons, and interaction states

Before reproducing or changing Apple product UI, load the actual web app route where the component appears and inspect the rendered DOM plus computed CSS values. Prefer the regular product route; use `/dev/preview` only for isolated states that are not reachable in the normal app. For complex interaction states, drive the existing `*.spec.ts` test or a temporary scripted browser flow based on existing tests, then inspect the rendered state.

Svelte and CSS source files are required context, but they are not the final visual contract. The browser-computed output wins when CSS variables, media/container queries, inherited styles, runtime classes, pseudo-elements, transitions, or parent layout affect the result.

Do not introduce product UI using:

- `List`
- `Form`
- default navigation bars/toolbars
- `ToolbarItem`
- `.navigationTitle`
- default `Menu`
- default `Picker`
- default `Toggle`
- default button styling
- app-owned default sheets/alerts/context menus

Use OS UI only for OS-owned workflows: camera/photo/file pickers, share sheets, passkeys, permissions, and similar system contracts.

Use UIKit wrappers for long virtualized feeds, chat transcript/message lists with proven scroll or streaming jank, rich embed lists with heavy media, gesture-heavy real-time interactions, PDF/map/video/web/canvas surfaces, and similar performance-critical views. Prefer `UIViewRepresentable`/`NSViewRepresentable` or a contained UIKit/AppKit component over migrating the whole screen or app shell.

Before replacing SwiftUI with UIKit, identify a concrete bottleneck, optimize expensive SwiftUI `body` work and state invalidation first, then move only the hot surface. For scrolling/reuse problems, prefer a UIKit `UICollectionView`/`UIScrollView` wrapper while preserving surrounding SwiftUI composition.

If a touched file still uses default product UI, migrate that touched surface toward reusable OpenMates primitives rather than layering more modifiers onto native controls.

Every touched Svelte product UI file must include a `Native Swift counterparts:` block in its header comment. Every touched Swift product UI file must include the matching Svelte/CSS source files in its header comment. Do not leave counterpart mapping implicit.

Every touched production Swift file that implements Specification behavior must
also list the approved `specifications/**/specification.yml` path and exact
assertion IDs in its header. Put `// contract-test: direct|supporting
surface=gui.apple assertions=<ids>` immediately above each Apple test that proves
those assertions. Ensure the Specification declares Apple in
`applies_to.gui.implementations.apple`, then regenerate the assertion index; its
recorded Apple test paths and lines are the supported reciprocal links from the
Specification to proof. Do not add unsupported implementation-path fields to
Specification YAML.

## Core logic lives in Rust

Swift implements UI, platform APIs and Keychain storage only. Transport, sync,
crypto, the encrypted cache, drafts, send, streaming, recovery, search and
policies live in the shared Rust core (`packages/openmates-rust`) and are reached
through the UniFFI bindings in `apple/OpenMatesCore` (generated, committed). Never add such logic in Swift;
add it to the core. Details, migration order and testing (GitHub `macos-26`
XCTest/XCUITest; Mac only for TestFlight, device/APNs, real accounts):
`apple/AGENTS.md` "Core logic lives in Rust" and `.claude/rules/client-core.md`.
The UI rules above are unchanged.

## TestFlight notes
For a user-visible Apple change run `python3 scripts/testflight_notes.py add new|fixed "short plain sentence"` and commit apple/TESTFLIGHT_CHANGES.md. The queue builds "New in this build" (only since the last uploaded build) and "Worth testing" (last 14 days) from it.
