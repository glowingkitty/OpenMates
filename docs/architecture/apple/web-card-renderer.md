# Apple web card renderer

> **Superseded direction (owner, 19 Dec; provisional, final after Marco's iPhone test of web mode):**
> the Apple app shows the web app in a native shell (`web-interface-shell.md`). Parity comes from the web
> code itself; do not port further Svelte UI to SwiftUI or add native screens or embed renderers from this
> document. Native-mode UI changes only for critical bugs while native is the fallback.


The Apple app (iOS, iPadOS, macOS) shows message cards with the same Svelte
components as the web app, rendered in one shared, pre-warmed `WKWebView`.
Owner decision, 5 Dec: one renderer for message content. Native Swift card
rebuilds drifted from web (focus activation looked different, empty
"generic" fallback cards, missing code cards, slow transcript).

## What is web, what stays native

| Web renderer (shared Svelte) | Native |
| --- | --- |
| Inline cards in a reply: code, diff, Project folder card, app-skill cards, search and event groups, web result carousels, focus-mode activation | Chat list, sidebar, composer, keyboard |
| Their fullscreen views | Message list and scrolling, bubbles, text, tables |
| Card layout decisions (grouping, folder card, large-preview promotion), via the web parser | Voice, notifications, sharing, offline cache |
| | Keys, decryption, sync, permissions |

Behind the `WebCardFeature` flag: on for dev-server builds and Debug, off in
production until the iPad numbers below are green. `--web-cards on|off`
overrides it for tests. The native cards stay until the web path is proven.

## Owner approval for visible differences

Rule (owner, 6 Dec): no new UI elements or visual changes without his approval
on `/dev/preview`. Message cards are the web components unchanged. The web
fullscreen differs from web because the renderer hides actions that need the
account (follow-up composer, Report issue, Save search, Create workflow), so it
ships off (`WebCardFeature.isFullscreenEnabled`, only `--web-card-fullscreen on`
in tests) and the native fullscreen stays until he approves it. The Projects
folder card is whatever web draws; Apple follows web's component.

## Bundling

- Source: `frontend/packages/ui/apple-renderer/` (Vite entry, bridge, shims).
  It imports the real web components from `frontend/packages/ui/src`.
- Build: `python3 scripts/build_apple_card_renderer.py` runs the UI generators
  and `vite build`. The output, `apple/OpenMates/Resources/WebCardRenderer/`,
  is committed like `MermaidRuntime/` and shipped in the app bundle. It works
  offline and nothing is loaded from openmates.org.
- Swaps for native-fed modules: `embedResolver` (records come from the app),
  `i18n/setup` (English bundled, other locales read from the app's existing
  `i18n` folder), `voiceCallDetector` (voice is native), SvelteKit `$app/*`
  and `$env/*` shims. `@repo/ui` barrel imports are rewritten to direct
  imports so the bundle does not pull in the whole web app.
- The output folder is marked generated: the build writes
  `apple/OpenMates/Resources/WebCardRenderer/GENERATED.json`, listing every
  output file with its SHA-256. `scripts/code_quality_guard.py` excludes
  exactly that folder (`GENERATED_BUNDLE_DIRS`) and only files listed there
  with the staged content's hash; any other or edited file in the folder is
  refused, so no hand-written file can live there (owner decision, 6 Dec).
  The sources in `frontend/packages/ui/apple-renderer/` and
  `frontend/packages/ui/src` stay fully checked.
- Output file names are hash-only, so repository ignore rules never drop a
  chunk.

## Bridge

The page is served by a `WKURLSchemeHandler` for `omcards://app/` from the
bundle folder. Swift calls `window.OMCards` with `callAsyncJavaScript`; the
page answers through the `omCards` script message handler.

Into the renderer (decrypted display data only):

- `configure({theme, locale})`
- `layout({messageId, markdown, role, chatId, embeds})`: the decrypted reply
  markdown and the decoded embed records it references (content, type,
  status, child ids). The web parser lays the reply out and returns ordered
  card slots with the embed ids each shows.
- `render({messageId, slotId, width})`: mounts one slot through
  `ReadOnlyMessage` (the web chat's message component), waits until fonts,
  images and DOM are settled, and returns height, content width (horizontal
  card rows are laid out unclipped), emptiness and visible text.
- `tap({messageId, slotId, width, x, y})`: replays a tap at that point with
  the web's own handlers (carousel arrows, copy, folder rows, open
  fullscreen) and reports whether the card changed.
- `openFullscreen(detail)` / `closeFullscreen()` in the fullscreen web view.

Out of the renderer: `ready`, `openFullscreen` (the web `embedfullscreen`
family of events with embed id and type), `closeFullscreen`, `navigate`
(links, opened natively), `copy` (text for the native pasteboard).

## Display and sizing

Native snapshots the measured rect (`takeSnapshot`) and shows the image inside
its own bubble, so the transcript scrolls native images, never live web
content. A row wider than the bubble scrolls horizontally in a native
`ScrollView`. Images are cached in memory only (`NSCache`, never on disk,
because they are derived from plaintext). Cache key: message, slot, embed
content hashes and statuses, width, theme, locale. The visible text becomes the
accessibility label. Until a card is ready its slot keeps the last known height
(or the web placeholder size), so the list does not jump.

Theme follows the app (`data-theme` light or dark). Width is the bubble's
content width; `isMobile` follows the web's 500px container rule.

## Security

- Keys, tokens and account network stay native. The renderer receives only
  decrypted content for the cards it draws.
- CSP: `default-src 'self'`; scripts only from the bundle; images from the
  bundle, `data:`, `blob:` and `https://preview.openmates.org` (the image proxy
  cards already use); `connect-src 'self'`; no frames, objects, forms or base
  changes.
- `websiteDataStore = .nonPersistent()`: anything the web modules write to
  storage lives in memory only and is dropped with the web view.
- Navigation away from `omcards://` is cancelled and handed to the native
  link opener.

## Performance budget

| Measure | Budget |
| --- | --- |
| Renderer boot (pre-warmed at app start, off the main path) | ≤ 1.5 s on iPad, never blocks first paint |
| Card render (layout + settle + snapshot) | ≤ 250 ms median, ≤ 600 ms p95 |
| Chat with 20 code cards, first screen of cards visible | ≤ 1 s after open |
| Scrolling | no web work while scrolling a rendered chat (cached images) |
| Memory | ≤ 120 MB extra for the renderer web content process |

Measured on the cable-connected iPad (Mac real-device lane) before and after:
app start, opening a chat with many code cards, scrolling, memory. If the web
path is clearly worse, it is reverted to native.

## Tests

- Browser harness: real example chats render with no empty card.
- Apple CI (simulator): parity tests render a fixed set of chats (code, diff,
  folder, focus activation, search and events) natively and on web and fail on
  visible differences, empty cards or the generic fallback card.
