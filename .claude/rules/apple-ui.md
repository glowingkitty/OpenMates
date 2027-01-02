---
paths:
  - "apple/**"
---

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
4. Testing: E2E on GitHub CI (simulator suites `apple-unit`/`apple-ui`, plus
   `apple-web-interface*` web specs, which CI runs in WebKit at iPhone size),
   TestFlight through the build Mac, and the real iPhone only for device-only
   features (push, passkeys, camera, microphone, Share extension, Watch).

After Marco's iPhone test passes, this section becomes final and gets the
native cleanup plan (which Swift code is deleted).

# Apple UI — Web Source of Truth

Build/verify workflow and remote-Mac commands: `apple/AGENTS.md` (read when
building or testing). `apple/CLAUDE.md` loads automatically under `apple/`.

Every Swift UI file must visually match its web counterpart exactly.
The rendered web app is the design source of truth. Svelte files, CSS files,
and tokens explain how the UI is built, but the browser's computed DOM/CSS
output is the final parity target.
Design tokens are pre-generated — never hardcode colors, spacing, or radii.

OpenMates is SwiftUI-first, not SwiftUI-only. Keep product UI composition and Svelte parity in SwiftUI by default, but use UIKit/AppKit selectively for proven performance hot paths or system-backed capabilities.

---

## Build & Run Workflow

The Xcode project is `apple/OpenMates.xcodeproj`. Submit simulator and macOS app
checks through `python3 ~/projects/openmates-dev-mcp/apple_ci_queue.py request openmates`.
Use `--commit <sha>` for a published candidate and `--spec <selector>` for each
affected test. Requests without a commit check the newest main. The queue wakes
the requesting chat with the GitHub result. Queue releases and explicitly needed connected-device checks
through `scripts/mac_testflight_queue.py`. Non-UI logic belongs in the Rust core
(`.claude/rules/client-core.md`).

## Design Token Pipeline (web → Xcode)

All tokens are generated from the web app — **never duplicate or manually edit**.

```
frontend/packages/ui/src/tokens/
       ↓  built by: cd frontend/packages/ui && npm run build:tokens
frontend/packages/ui/src/tokens/generated/swift/
  ├── ColorTokens.generated.swift
  ├── SpacingTokens.generated.swift
  ├── TypographyTokens.generated.swift
  ├── GradientTokens.generated.swift
  ├── ComponentTokens.generated.swift
  ├── IconMapping.generated.swift
  ├── Icons.xcassets/          ← all web SVG icons as Xcode imagesets
  └── Assets.xcassets/         ← colors as named color assets
```

The Xcode project references these files **in-place** (not copied).
`Icons.xcassets` has `template-rendering-intent: template` on all icons.
For icons that need original colors (e.g. `openmates` favicon), use
`.renderingMode(.original)` in Swift code to override.

### Icon usage
- `Icon("name", size: N)` — renders from `Icons.xcassets` as template (tints with foregroundStyle)
- `Image("name").renderingMode(.original)` — renders with original SVG colors (rare, only for favicon-like icons)
- `AppIconView(appId:, size:)` — gradient circle + template icon overlay for app categories
- `AppIconView.iconName(forAppId:)` — maps app IDs to icon names (e.g. "openmates" → "ai")

### Avatar rendering (from `styles/mates.css`)
- `.mate-profile` = 60px circle on desktop, 25px on mobile (≤500px container)
- `.mate-profile.openmates_official` = `favicon.svg` as `background-image`, no AI badge
- Other categories = JPEG profile images or gradient+icon circles with AI badge overlay

---

## CRITICAL: No Hardcoded Strings — Ever

**Every user-visible string MUST go through `AppStrings` or `LocalizationManager`.**
Hardcoding English text in Swift files is a bug, not a shortcut.

### The chain
```
i18n YML source files  (frontend/packages/ui/src/i18n/sources/**/*.yml)
       ↓  built by npm run build:translations
i18n JSON locales      (frontend/packages/ui/src/i18n/locales/{locale}.json)
       ↓  bundled into the iOS/macOS app at build time
LocalizationManager    (apple/.../Core/I18n/LocalizationManager.swift)
       ↓  type-safe accessors
AppStrings             (apple/.../Core/I18n/AppStrings.swift)
       ↓
Swift UI
```

### Rules
1. **NEVER write `Text("Some English text")` in a Swift view.** Always `Text(AppStrings.myKey)`.
2. **NEVER call `LocalizationManager.shared.text("key")` directly from a view.** Add a
   typed accessor to `AppStrings` first, then use that.
3. **Every new string displayed in the UI needs a matching key in the YML source files**
   (under `frontend/packages/ui/src/i18n/sources/`) AND a typed accessor in `AppStrings.swift`.
4. If the key already exists in the JSON (check `en.json`), add only the `AppStrings` accessor.
5. If the key does NOT exist, add it to the appropriate YML source file FIRST, run
   `cd frontend/packages/ui && npm run build:translations`, then add the accessor.
6. Replacements (e.g. `{count}`, `{time}`) use `LocalizationManager.shared.text(key, replacements: [...])`
   wrapped in a typed `AppStrings` helper function.

### Quick reference — keys for chat banner UI (all exist in en.json)
| Displayed text | YML key | AppStrings accessor to add |
|---|---|---|
| "Creating new chat ..." | `chat.creating_new_chat` | `AppStrings.creatingNewChat` |
| "Just now" | `chat.header.just_now` | `AppStrings.chatHeaderJustNow` |
| "{n} min ago" | `chat.header.minutes_ago` | `AppStrings.chatHeaderMinutesAgo(count:)` |
| "Started today, HH:MM" | `chat.header.started_today` | `AppStrings.chatHeaderStartedToday(time:)` |
| "Started yesterday, HH:MM" | `chat.header.started_yesterday` | `AppStrings.chatHeaderStartedYesterday(time:)` |
| "Incognito Mode" | `settings.incognito_mode_active` | `AppStrings.incognitoModeActive` |
| Demo chat: "OpenMates \| For everyone" | `demo_chats.for_everyone.title` | `AppStrings.demoForEveryoneTitle` |
| Demo chat: description | `demo_chats.for_everyone.description` | `AppStrings.demoForEveryoneDescription` |
| Demo chat: "OpenMates \| For developers" | `demo_chats.for_developers.title` | `AppStrings.demoForDevelopersTitle` |
| Demo chat: description | `demo_chats.for_developers.description` | `AppStrings.demoForDevelopersDescription` |

---

## Mandatory: Web-Source Comment Block

Every `.swift` file under `apple/OpenMates/Sources/` with visual output MUST
have this block immediately after the file-level header comment:

```swift
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/ChatMessage.svelte
// CSS:     frontend/packages/ui/src/styles/chat.css
//          Classes: .mate-message-content, .user-message-content::before
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
```

Include only the files that directly drive the visual spec for that view.
Multiple Svelte files or CSS files are fine — list all that apply.

---

## Mandatory: Specification Traceability

Apple product behavior must remain linked to the same approved Specifications as
the corresponding web behavior.

- Every touched production Swift file that implements Specification behavior
  must name the project-relative `specifications/**/specification.yml` path and
  the exact assertion IDs it implements in its file header. Keep these beside the
  web-source block when both apply:

  ```swift
  // Specification: specifications/features/pii-protection/specification.yml
  // Assertions: pii.composer.detect-redact-exclude, pii.surface.semantic-parity
  ```
- Every Apple unit or UI test that proves a requirement must put the existing
  metadata comment immediately above the test declaration, using
  `surface=gui.apple` and stable assertion IDs:

  ```swift
  // contract-test: direct surface=gui.apple assertions=pii.composer.detect-redact-exclude
  func testComposerReplacesDetectedPIIBeforeSend() { ... }
  ```

  Use `direct` only when the test proves the assertion outcome; use `supporting`
  for partial or lower-level evidence.
- The approved Specification must declare Apple under
  `applies_to.gui.implementations.apple`. When Apple is required, add or update
  contract-linked Apple proof for each affected assertion. A source comment alone
  is traceability, not proof.
- Run `python3 scripts/specifications.py generate` after adding or changing test
  metadata. The generated `specifications/generated/assertion-index.yml` is the
  reciprocal Specification-to-Apple link: it records each annotated Apple test's
  path, line, proof classification, and `gui.apple` surface. Validate the affected
  Specification bundle with `python3 scripts/specifications.py validate <bundle>`.
- Do not add ad hoc implementation-path or proof fields to
  `specification.yml`; use the supported `applies_to` schema, test metadata, and
  generated assertion index.

---

## Canonical File ↔ Web Mapping

| Swift file | Svelte source | CSS source |
|---|---|---|
| `ChatView.swift` — `MessageBubble` | `components/ChatMessage.svelte` | `styles/chat.css` — `.mate-message-content`, `.user-message-content`, `::before` tails |
| `ChatView.swift` — `inputBar` | `components/enter_message/MessageInput.svelte` | `styles/fields.css` |
| `ChatView.swift` — `StreamingIndicator` | `components/ChatHistory.svelte` (typing indicator) | `styles/chat.css` |
| `ChatView.swift` — `messageList` | `components/ChatHistory.svelte` | `styles/chat.css` — `.chat-history-content`, max-width 1000px |
| `ChatHeaderView.swift` | `components/ChatHeader.svelte` | — (gradient from `GradientTokens.generated.swift`) |
| `ChatListRow.swift` | `components/chats/Chat.svelte` | — |
| `MainAppView.swift` — sidebar | `components/ChatHistory.svelte`, `components/Header.svelte` | — |
| `OMButtonStyles.swift` | — | `styles/buttons.css` |
| `FollowUpSuggestions.swift` | `components/FollowUpSuggestions.svelte` | `styles/chat.css` — `.follow-up-suggestions-wrapper` |
| `NewChatBannerView.swift` | `components/ChatHeader.svelte` | — (gradient from `GradientTokens.generated.swift`) |
| `SpeechBubbleShape.swift` | — | `styles/chat.css` — `::before` SVG mask, `static/speechbubble.svg` |

---

## Design Rules (must follow before writing any Swift UI code)

### Owner approval first (owner, 6 Dec 2026, hard rule)
A new SwiftUI view or a changed look (layout, spacing, colour, typography,
icons, a new container) ships only after Marco approved it. The approved web
`/dev/preview` page is the reference; the proposal adds a simulator screenshot
of the Apple version next to the web before/after
(`scripts/ui_approval.py request --slug <slug> ... --apple-screenshot <png>`).
Reuse existing views and the shared web card renderer before writing a new
container; a new container type is itself a proposal. Pure parity fixes that
match an already approved web look ship with `UI-Look-Unchanged: <reason>`
naming that approved look; everything else needs `UI-Approved: <receipt>`.
Gate: `scripts/ui_approval_guard.py` (new view files and changed visual
modifiers). Flow: `docs/architecture/frontend/ui-approval.md`.

### Before touching any Swift UI file
1. Read the mapped Svelte component listed above.
2. Read the mapped CSS file — note exact class names, pixel values, transitions.
3. Load the actual web app route where the component appears and inspect the rendered element tree and computed CSS values with browser tooling. Prefer the regular product route because it includes real parent layout, container widths, runtime classes, stores, and responsive state. Use `/dev/preview` pages only when the regular app route cannot expose the needed state or when an isolated component harness is more accurate for that state.
4. If interaction state is required, drive the existing `*.spec.ts` test or create a temporary browser/scripted flow based on existing tests to reach the rendered state, then inspect computed values there.
5. Read the token mapping table in `docs/architecture/frontend/apple-ui-redesign-task.md`.
6. Only then write or modify Swift code.

### Rendered Web Inspection Requirement
- The browser-rendered component is the final source of truth for Apple parity. Do not rely only on Svelte or CSS source when computed rendering differs because of CSS variables, media queries, container queries, inherited styles, runtime classes, pseudo-elements, transitions, or parent layout.
- Inspect the target element and relevant children, overlays, menus, pseudo-elements, and disabled/focused/pressed/loading states.
- Capture computed values for dimensions, min/max sizes, padding, gaps, alignment, position, z-index, border, radius, colors, typography, shadows, opacity, transforms, transitions, overflow, and responsive/container-query state.
- Capture the environment for those values: route, viewport size, container size, authentication/demo state, active feature flags, current chat state, and any interaction sequence used to reach the state.
- Use generated Swift tokens wherever they map to the computed value. If a computed web value has no generated token and is part of the product contract, document the web class/property that justifies the literal.
- If browser inspection is not possible, state that limitation before editing and treat source-file analysis as a fallback, not an equivalent replacement.

### Visual Proof Requirement
- Apple UI parity is not complete without simulator screenshot evidence, a UI test artifact, or an explicit sanitized blocker/skip reason.
- For composer, header, settings, auth, upload, audio, and navigation controls, verification must prove rendered visibility and clickability. Accessibility existence alone is not sufficient because controls can exist while hidden, covered, or visually misplaced.
- Show what you see: send each simulator or UI-test screenshot of the changed screen to the user with `SendUserFile` as soon as you have viewed it (one line: what it shows, visible defects, how it differs from the web reference), after the first build that renders the change and after each visible revision, not only in the final reply. When a web reference screenshot exists, send it alongside. Never send personal-account or private screens.
- No screenshot yet (no Mac or CI run available): say that plainly before continuing and submit the `apple-ui` CI run that produces one; do not describe the UI as verified from source reading.
- Store durable evidence in the related spec or final summary using generic artifact paths and sanitized failure classes. Do not commit private simulator paths or device details.

### SwiftUI / UIKit performance strategy
- Keep app chrome, screen composition, settings, static product UI, and Svelte-to-native component parity in SwiftUI by default.
- Do not rewrite an entire screen or the app shell to UIKit without a concrete bottleneck.
- Use UIKit/AppKit selectively for long virtualized feeds, chat transcript/message lists with proven scroll or streaming jank, rich embed grids/lists with heavy media, gesture-heavy real-time interactions, and PDF/map/video/web/canvas surfaces.
- Before replacing SwiftUI with UIKit, first reduce expensive `body` work, broad state invalidation, and avoidable layout churn.
- If the issue is scrolling, virtualization, cell reuse, or frame stability, prefer a contained `UICollectionView`/`UIScrollView` wrapper via `UIViewRepresentable` while keeping the surrounding screen in SwiftUI.
- For macOS equivalents, use the matching AppKit wrapper pattern (`NSViewRepresentable`) rather than duplicating unrelated app architecture.

### SwiftUI performance rules
- Avoid markdown parsing, JSON decoding, image decoding/resizing, sorting/filtering large arrays, embed payload normalization, and formatter construction inside `body`, computed view properties, and frequently re-rendered builders.
- Cache parsed render data with stable IDs.
- Scope state narrowly so message-level updates do not invalidate the full transcript or app shell.
- Prefer stable identity for rows, embeds, and media-heavy cells.
- Profile with Instruments when a performance-sensitive surface changes or visible jank is reported.

### Native diagnostics and logging
- Use `NativeDiagnostics` for Apple product diagnostics instead of adding new ad-hoc `print` calls or isolated `Logger` calls.
- Use `NativeSyncPerfLog` for sync, chat-opening, embed-hydration, and offline phase timings so entries reach unified logging plus issue/debug buffers.
- Use approved performance helpers (`NativePerformanceMonitor`, MetricKit summaries, or signpost-style phase logs) for expensive operations and frame/jank triage.
- Never log message plaintext, encryption keys, auth/session tokens, cookies, push tokens, full share URL fragments, request/response bodies, private file paths, or raw typed text. Keep automatic diagnostics to counts, durations, sanitized categories, and hashed/prefixed identifiers.

### Chat transcript performance
- The chat transcript is a high-risk SwiftUI performance surface because it combines streaming updates, long scroll history, markdown, embeds, images, and dynamic layout.
- If transcript scrolling or streaming becomes visibly janky, prefer a UIKit-backed transcript implementation using `UICollectionView` with reusable cells, embedded in SwiftUI.
- Do not migrate the whole app shell to UIKit to fix transcript performance.

### Colors — never hardcode
- Use `Color.*` extensions from `ColorTokens.generated.swift`.
- Use `LinearGradient.*` extensions from `GradientTokens.generated.swift`.
- No `Color(hex:)`, no `Color(.sRGB, r:g:b:)`, no `Color("name")` without a token.

### Spacing & radius — never hardcode (with one exception)
- Use `.spacingN` / `.radiusN` from `SpacingTokens.generated.swift`.
- Exception: message bubble corner radius is exactly `13` (not a token) — matches
  `border-radius: 13px` in `chat.css`.

### Typography — never hardcode
- Use `Font.omH1` … `Font.omMicro` from `TypographyTokens.generated.swift`.
- Never `Font.system(size:)` for text that appears in the UI.

### Native chrome — strip it
- `NavigationSplitView` sidebar: always `.listStyle(.plain)` +
  `.listRowBackground(Color.clear)` + `.listRowSeparator(.hidden)`.
- No `List(.sidebar)` styling.
- Sidebar column background: `.background(Color.grey0)`.

### Message bubbles (from `chat.css`)
- User bubble: `Color.greyBlue` background, `Color.grey100` text, tail bottom-right.
- Assistant bubble: `Color.grey0` background, `Color.fontPrimary` text, tail top-left.
- Both: `shadow(color: .black.opacity(0.25), radius: 4, x: 0, y: 4)`.
- `clipShape(RoundedRectangle(cornerRadius: 13))`.
- Fade-in: `opacity(0→1)` + `offset(y: 10→0)` over 0.4s `.easeIn`. Respect `accessibilityReduceMotion`.
- Max width: `Spacer(minLength: 100)` on iPhone, `Spacer(minLength: 100)` on iPad/Mac (content capped at 1000pt).

### Assistant avatar (from `styles/mates.css`)
- **Desktop (regular):** 60pt circle, AI badge 24pt white circle + 16pt gradient icon.
- **Mobile (compact):** 25pt circle, AI badge 12pt white circle + 8pt gradient icon.
  Matches `.mate-profile-small-mobile` (applied when container ≤500px).
- **openmates_official:** `Image("openmates").renderingMode(.original)` — uses favicon SVG
  with its built-in gradient. No AI badge. No gradient circle overlay.
- **Other categories:** `Circle().fill(gradient)` + template `Icon()` overlay + AI badge.

### Input field (from `fields.css`)
- Shape: `.clipShape(RoundedRectangle(cornerRadius: .radiusFull))`.
- Border: 2pt stroke, `Color.grey0` default → `Color.buttonPrimary` when focused.
- Focus glow: `shadow(color: Color.buttonPrimary.opacity(0.22), radius: 3, x:0, y:0)` +
  `shadow(color: .black.opacity(0.08), radius: 12, x:0, y:4)`.
- Tint: `.tint(Color.buttonPrimary)`.
- Send button: circle, `Color.buttonPrimary` fill when text present, `Color.grey20` when empty.
- Apply consistently — not just in `ChatView.inputBar` but in `NewChatView` too.

### Buttons (from `buttons.css`)
- Shape: `RoundedRectangle(cornerRadius: .radius8)` — `radius8` = 20pt.
- Padding: `.spacing12` horizontal, `.spacing8` vertical. Min height 41pt.
- Font: `.omP` semibold.
- Primary fill: `Color.buttonPrimary`. Text: `Color.fontButton`.
- Shadow: `shadow(color: .black.opacity(0.25), radius: 4, x: 0, y: 4)`.
- Press: scale 0.98, 0.15s easeInOut. Disabled: opacity 0.6.

### Follow-up suggestions (from `chat.css` `.follow-up-suggestions-wrapper`)
- `clipShape(RoundedRectangle(cornerRadius: .radiusFull))`.
- Background `Color.grey10`, border `Color.grey30` (1pt stroke).
- Font `.omSmall` medium, `Color.fontPrimary`.
- Padding `.spacing6` H, `.spacing3` V.
- Horizontal `ScrollView`.

### Speech bubble tail (from `speechbubble.svg` + `chat.css ::before`)
- SVG viewBox 7×11 → rendered 12×20pt.
- User message: tail on bottom-trailing, `Color.greyBlue` fill.
- Assistant message: tail on top-leading, `Color.grey0` fill.
- Implemented as `Canvas` overlay in `SpeechBubbleShape.swift` (separate file).

---

## Forbidden Native Controls

These controls inject native iOS visual chrome that conflicts with the web design system.

| Forbidden | Replacement | Why |
|---|---|---|
| `Form { }` | `ScrollView` + `VStack` + `OMSettingsSection` | Renders iOS gray grouped background, inset separators, rounded section chrome |
| `List { }` (product UI) | `ScrollView` + `LazyVStack` + `OMSettingsSection`/`OMSettingsRow` | Renders default row separators, system background, disclosure indicators |
| `Toggle(_, isOn:)` | `OMToggle` (custom primitive) | Renders blue iOS switch; web uses custom SVG toggle |
| `Picker(_, selection:)` | `OMDropdown` (custom primitive) | Renders iOS picker wheel/sheet; web uses `<select>` dropdown |
| `.navigationTitle(_)` | Custom header in `OMSettingsPage` or inline `Text` + `OMIconButton` | Renders native iOS nav bar chrome |
| `.toolbar { ToolbarItem }` | Inline `HStack` with `OMIconButton` | Renders system nav bar items |
| `NavigationStack { }` | State-driven view switching (see `SettingsView.swift` `SettingsDestination` pattern) | Renders iOS back gesture chrome and system nav bar |
| `NavigationLink { }` | `OMSettingsRow(showsChevron: true)` with action, or `Button` | Renders native disclosure indicator |
| `.sheet(isPresented:)` | `OMSheet` (custom primitive) or `ZStack` overlay | Renders native detent/drag handle/dimming |
| `.alert(_, isPresented:)` | `OMConfirmDialog` (custom primitive) | Renders system alert dialog |
| `.confirmationDialog()` | `OMConfirmDialog` | Renders system action sheet |
| `.contextMenu { }` | Custom popover overlay | Renders system context menu with blur/haptic |
| `Menu { }` | `OMDropdown` or custom popover | Renders system cascading menu |
| `TabView { }` | `OMSegmentedControl` or custom tab bar | Renders system tab bar |
| `.font(.caption/.body/.title/etc)` | `.font(.omXs)`, `.font(.omP)`, `.font(.omH3)` etc | System fonts don't match Lexend Deca |

---

## Acceptable Native Controls

These invoke OS-owned system dialogs and are correct to use natively:
- `PhotosPicker` — system photo library
- `UIDocumentPickerViewController` / `.fileImporter` — system file picker
- Camera views — system camera
- `UIActivityViewController` / share sheet — system sharing
- `ASAuthorizationController` — passkey / Sign in with Apple
- `DatePicker` — web also uses native date inputs
- `ProgressView` — system spinner (no visual chrome leak)
- System permission dialogs (notifications, location, etc.)

---

## Color.black/white Policy

Acceptable:
- `Color.black.opacity(N)` for overlay dimming and drop shadows only
- `Color.white` on gradient backgrounds (verified matches web `color: white` on gradient)
- `Color.white` for QR code backgrounds (needs pure white for scanning)

Everything else: use `Color.grey0` (backgrounds), `Color.grey100` (text on dark), or semantic tokens.

---

## What NOT to change
- Business logic, networking, WebSocket, encryption (`Core/` directory).
- Navigation flow or sheets.
- Generated token files (`*.generated.swift`).
- Siri Intents, Spotlight, Handoff, widget code.
- Accessibility labels and identifiers — preserve or update when view hierarchy changes.
- `.task {}`, `.onReceive {}`, `.onChange {}`, `.sheet {}` modifiers in `MainAppView`.
