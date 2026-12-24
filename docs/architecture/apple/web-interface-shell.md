# Apple app: web interface shell

Status: in rollout (TASK-4146, owner decision 19 Dec 2026, report
`docs/reports/apple-app-speed-and-parity.md` option c).
Specification: `specifications/features/apple-web-interface/specification.yml`.

## What it is

On iPhone and iPad the app can show the OpenMates web app full screen in a
`WKWebView` instead of the native SwiftUI interface. The interface then matches
the web app by construction (embed previews, full-screen views, settings), and
performance is the web app's. Release builds (TestFlight) start in web mode
(owner, 19 Dec); the native interface stays as a fallback for one or two builds.
After the owner's iPhone test of web mode passes, a cleanup plan deletes the
native screens that are no longer used. The agent rules for Apple work
(`apple/CLAUDE.md`, provisional until that test) follow from this: UI changes go
to the web app, native code only for platform features and device bridges.

## Switch

`apple/OpenMates/Sources/Features/WebShell/AppInterfaceMode.swift`

1. Launch argument `--app-interface web|native` (UI tests).
2. Stored choice (`openmates.appInterface.mode.v1`), set by opening
   `openmates://app-interface/web` or `openmates://app-interface/native`.
3. Built-in default: `web` in release builds, `native` in debug builds (the
   simulator UI suites test the native interface; they opt into web with the
   launch argument).

In web mode the app does not start the native Rust core runtime (session, chat
list, chat window, drafts), so the two interfaces never sync at the same time.
MetricKit and startup timing reports keep running in both modes so hangs and cold
starts can be compared.

## Why the page comes from the server origin, not from bundled files

The request asked for files bundled in the app. That is not possible without
weakening login: the session cookies are HttpOnly, Secure and scoped to the
server domain; passkeys need the relying-party domain (`openmates.org`,
`app.dev.openmates.org`) as the page origin; and `WKURLSchemeHandler` cannot
serve `https`, so a bundled page would run on a custom scheme that is neither
that origin nor a secure context. So the shell loads the real https origin the
app already uses (`ServerEndpointConfiguration.current.webAppURL`) with the
persistent WebKit data store. The web app's assets are content-hashed and cached
by WebKit, so after the first start only data goes over the network. When the
device is offline, the shell retries once with `.returnCacheDataDontLoad`, so a
previously opened app starts offline and shows its locally stored chats.

## Instant and offline start (TASK-6155)

The server sends the start page (`/`) with `no-store`, so WebKit never caches it:
before this, every start waited for the network and a start in flight mode was
blank. The page is prerendered and the same for every visitor, so
`WebShellDocumentSnapshot` keeps a copy per server host in Application Support
(only a 200 `text/html` page that boots `/_app/immutable/` files). At start the
shell shows it at once with `loadSimulatedRequest` at the real https origin
(cookies, passkeys and permission checks unchanged) and refreshes the copy in the
background with a cookie-less request. The page's hashed files come from
WebKit's persistent cache; chats come from the web app's client-side encrypted
device store, which the web app reads before any network check and before it
reports "ready". If "ready" does not arrive within 12 seconds (the page's files
are gone or outdated), the shell loads from the network.

## App shell on the device (TASK-6546)

Owner report on TestFlight 118 (19 Dec): the first launch after an update showed
a blank screen and then the web app's own "500 Internal Error" page; later starts
stayed blank for seconds. The web app had been deployed six times that evening;
the page the phone still had asked for code files the new deployment no longer
served, and SvelteKit fell into `+error.svelte`. The dev API logged no 5xx in
that window.

- **Service worker, Apple app only.** `frontend/apps/web_app/src/service-worker.ts`
  is registered by `$lib/appShellCache` only when the page runs inside the shell
  (`svelte.config.js` `serviceWorker.register: false`). Browsers keep no web-app
  service worker (`static/sw.js` stays the unregister-only worker of the 27 May
  decision, which removed the PWA after stale cached code damaged encryption
  metadata). It keeps the start document `/` and the files it loads (these must
  succeed), plus SvelteKit `/_app/` files and `static/` files on first use:
  same origin, GET, no query. The install stays this small on purpose: it is
  what lets a new version take over. Keeping every file of the build (about
  2,000) made the install take minutes on a phone; the update never finished,
  the older version kept serving pages whose lazy files the server no longer
  had, and the iPhone app stayed blank (owner, 22 Dec, builds 126 and 127). A
  page whose lazy file is gone reloads into the new version instead
  (`lib/appShellCache.ts`). It never touches API calls, auth requests or user data; chats stay
  in the web app's client-side encrypted IndexedDB.
- **Versions.** One cache per app version. The start document always comes from
  the active version's cache, so a page and its files always match. Hashed files
  are served from any version's cache first. A new version installs in the
  background and waits; it takes over at the next launch, or when the update
  notice reloads (`activateNewAppShellVersion`), never in the middle of a session.
  On activation only this version's and the previous version's caches remain.
- **WebKit rule.** WKWebView runs service workers only for app-bound domains:
  `WKAppBoundDomains` in `apple/OpenMates/Resources/Info.plist` lists `openmates.org` and
  `app.dev.openmates.org`, and the shell sets
  `limitsNavigationsToAppBoundDomains` when the selected server is one of them
  (other hosts open in the system browser anyway; embedded frames are not
  limited). Self-hosted servers load as before, without a service worker.
- **Launch.** Once the page reports `appShell {kept: true}` over the bridge, the
  next launch loads the real URL and the worker answers from the device; before
  that the kept start document (TASK-6155) is used.
- **Never a raw error.** A 5xx answer to the app's own page is refused by the
  shell; the kept page stays or shows and the load is retried quietly (2 s, 5 s,
  15 s, then every 30 s). In the web app, a failed load of an outdated file
  (`vite:preloadError`) or a 5xx error page reloads once quietly (at most once
  per app version) before any error text shows.

## Cold start and its timeline (TASK-6546)

Owner report on TestFlight 120: a cold start showed a dark screen for seconds,
then a spinner, then the app. Changes:

- The app creates the web view and requests the start page in
  `AppDelegate.didFinishLaunching` (not when SwiftUI first shows the view), at
  screen size, unless the launch is in the background. The page's theme is
  applied to the window once the running web view joins it.
- The launch screen (`UILaunchScreen` in `apple/OpenMates/Resources/Info.plist`)
  uses the `grey-0` colour asset, the start screen's background (light
  `#ffffff`, dark `#171717`), instead of the plain system background.
- The root layout's language spinner (`language-startup`) appears only after
  0.6 s; a normal start goes from the background straight to the app.

Measurement: `WebShellLaunchTimes.swift` records the app's steps as epoch
milliseconds (process start from the kernel, or the entry point after an iOS
pre-warm; app init; launch finished; web view created; page requested; page
committed) and hands them to the page over the bridge (`launchTimes`).
`frontend/apps/web_app/src/lib/shellStartTimes.ts` adds the page's steps
(navigation timing, scripts started, first paint, language ready, page
mounted, start screen ready, chat list shown, chat visible, session confirmed,
socket open, sync complete) and sends one timeline per cold start, plus one per
return from the background (`openmates-native-resume` from the app), to the
opt-in, development-only upload `/v1/settings/apple-startup-timings`
(`shell-*` steps; consenting account only) and to one `[ColdStart]` console
line. Step names and milliseconds only.

## Server choice

A fresh Release or TestFlight install opens `https://openmates.org`. The app uses
the saved choice after a restart. The signed-out login footer opens Production,
Development and Custom URL. The shell checks the selected HTTPS site's public
web app and `/v1/server` API before changing its profile. Each server gets its
own persistent WebKit store. Existing installations keep their original store
on the origin selected at upgrade.

Apple passkeys work in the embedded app when the relying party has a signed
`webcredentials` association. Arbitrary custom domains can use their
OpenMates password or pair sign-in and the standalone website can use Safari
passkeys if configured. WebKit restricts the native bridge on non-app-bound
domains. Their signed-out footer can ask the shell to change servers through
a main-frame navigation from the currently selected HTTPS origin.

The paired Watch receives the phone's selected domain as a pairing hint. No
credentials travel with this hint. The Watch can choose its own custom URL,
and a paired Watch session stays on the server that issued it.

## Navigation and permissions

`WebShellController.swift`

- Main-frame navigation loads only the app's own https origin (same host, default
  port). Other hosts open in the system browser; other schemes go to the system.
- The WKUIDelegate grants camera and microphone requests from the main frame of
  the app origin. The iOS permission prompt still applies. WebKit captures
  audio for both the composer and voice calls. Voz receives samples from that
  stream through the bridge. File, photo and
  camera upload use WebKit's pickers. Downloads use `WKDownload` and the share
  sheet.
- The web view fills the window. The page fits the composer to the intersection
  of the safe area and the visual viewport, so the bottom is clear of the home
  indicator and the on-screen keyboard.
- Keyboard and iPad (build 124: Report Issue in landscape went blank). Inside the
  app the page cannot zoom (`maximum-scale=1, user-scalable=no` in app.html), so
  WebKit never zooms into a focused small-text field. While a docked keyboard is
  up the container view ends the web view at the keyboard's top edge
  (`WebShellKeyboardFrame`, following the keyboard's animation); a floating or
  split keyboard, or a Stage Manager window above the keyboard, leaves it full
  size. The root scroll view's offset is held at zero, so WebKit cannot scroll
  the fixed panels away to reveal a field. In the app, an open settings panel
  dims the chat at every width (`settings-chat-backdrop`), also in iPad
  landscape where the panel sits beside the chat.

## Bridge

`haptic` (`{cue: tap|accepted|notification|error}`): the web app calls
`nativeHaptic(cue)` from `nativeAppShell.ts` for user actions (send, recording
start and stop, file added, call start). The app plays the native interface's
cue (`NativeHaptics`), respects silent mode and spaces cues 0.15 s apart.
Camera and microphone: the shell's WKUIDelegate grants the app origin itself, so
only the one-time iOS permission appears, not WebKit's site prompt.

`WebShellBridge.swift` (native) and `frontend/packages/ui/src/services/nativeAppShell.ts` (web).

A document-start script sets a frozen `window.__openmatesNativeShell` marker. The
handler `openmatesNative` (page content world, reply-capable) answers only the
app's own https origin in the main frame:

| type | reply |
|---|---|
| `hello` | platform, bridge version, app version and build |
| `ready` | ms since the controller started (cold start); flushes a queued notification tap |
| `theme` | status bar and system sheets follow the page theme |
| `push.registration` | permission, installation id, environment, APNs token, preview public key |
| `openExternal` | opens an https link in the system browser |

| `speech.*` | on-device speech to text (below) |

The bridge never carries keys, chat content or session credentials.

### On-device speech to text

`WebShellSpeechBridge.swift` (native) and `frontend/packages/ui/src/services/nativeSpeech.ts`
(web); Specification `specifications/features/apple-on-device-speech/`.

In the app, dictation in the message field and the user's side of voice calls are
transcribed on the device with Voz by Desert Ant Labs (SwiftPM `desert-ant-core`
6.0.1, products `Voz` and `DesertAnt`). The web app keeps its own microphone
capture and sends 16 kHz mono PCM16 chunks (base64) to the bridge; live text
comes back as `{kind: "update", session_id, committed, tentative, final}` through
`window.__openmatesNativeSpeech`, and model state changes as `{kind: "status"}`.

| type | reply |
|---|---|
| `speech.status` | `{state, progress?, bytes_total?}`: `ready`, `downloading`, `waiting_for_wifi`, `unsupported_language`, `unavailable` |
| `speech.download {allow_cellular}` | the user allowed mobile data for the model download |
| `speech.start {purpose, vocabulary}` | `{session_id}`; purpose `dictation` or `call` (calls re-read every 0.5 s instead of 1 s) |
| `speech.append {session_id, audio}` | `{ok}` |
| `speech.finish {session_id}` | `{text}` |
| `speech.cancel {session_id}` | `{ok}` |

Dictation then skips the server entirely (no transcription, no correction, no
credits). A call sends `transcription: "device"` in its start frame and
`device_transcript` text frames instead of `mic_audio`; the server
(`backend/shared/providers/device_voice.py`) turns them into the same turn,
delta and revision events the cloud provider produces, so the fast voice layer
and AI replies are unchanged, and bills no speech to text.

The model (`VozModelStore.swift`): 18 Core ML files, 337 MB, pinned to one
Hugging Face commit, downloaded on the offline-model background session after
the first launch of the web interface, checked file by file (size, SHA-256),
excluded from backups, resumable. Requests stay off expensive networks until
the user allows mobile data (`LocalModelNetworkPolicy`). Staging lives in
`LocalModels/partial-voz-<revision>`, the model in `OnDeviceSpeech/voz-<revision>`.
The first load (Neural Engine specialisation, 10–30 s) runs as soon as the
model is ready. Until then, for languages outside Voz's 25, or when the user
turns on cloud transcription in privacy settings (`localStorage`
`openmates.cloudTranscription`), the web app uses its server path.

The licence key comes from the build setting `DESERT_ANT_API_KEY` (Info.plist
`DesertAntAPIKey`, empty by default and never committed; empty means the SDK's
development mode). The SDK's licence check (about monthly, no audio or text) is
its only network use besides the model download.

## Push

Push stays native (APNs, notification service extension). In web mode the web app
registers the installation itself with its own session: it asks the bridge for
the token and keys and calls `POST /v1/notifications/register-device`, exactly as
the native app does. Logout calls `DELETE /v1/notifications/unregister-device`
before the server logout, while the session is still valid. A notification tap
sets `window.location.hash = "chat-id=…&embed-id=…"`, or queues it until the
page reports `ready`.

## Known limits (tracked in TASK-4146)

- The Share extension and inline notification reply run in their own extension
  processes on the native session and keys in the Keychain: they keep working in
  web mode while a native login exists on the device, but a login made only in
  web mode does not reach them. The Watch relay (pair-login approval, embed open)
  and widget refreshes run inside the native interface and pause in web mode.
  Handing the web login and keys to them safely is follow-up work.
- Proof: the iPhone flows (login, reply, full-screen embed, chat list, push
  registration) run as `apple-web-interface-iphone.spec.ts` in WebKit at iPhone
  size against the isolated stack; the simulator suite proves the shell itself.
- Web purchases inside the iOS app conflict with App Store rule 3.1.1; this
  must be settled before an App Store release (internal TestFlight is unaffected).

## Never a blank screen: restoring the page (owner crash report, TestFlight 120)

What happened: after a photo from the composer's camera, tapping the message
field left only the dark app background, with no way back. The page that went
blank stopped logging at that moment, and a new page started only when the app
was relaunched. iOS had ended the web content process (memory pressure while
the system camera was open, with a full-size photo going into the page), and
the old handler called `reload()`, which repeats a kept (simulated) load or
waits on the network and can stay blank.

What the app does now (`WebShellRecovery.swift`, `WebShellController.recoverPage`):

- **The process ended** (`webViewWebContentProcessDidTerminate`): reload the web
  app from the device, the same way as a launch (app shell, then the kept start
  page, then the network), at the route that was open (`#chat-id=...`, read
  from the web view's URL, hash changes included).
- **The page hangs or shows nothing**: when the app becomes active and every
  15 s while it stays active, a tiny script must answer within 6 s and report
  text or an image on the page; otherwise the page is restored the same way.
- **Backoff without giving up**: the first two restores run at once, later ones
  wait 2, 4, 8 and then 10 s.
- **Draft text** comes back from the web app's own draft store (saved on blur
  and page hide).
- **Photo**: bridge version 2 opens the camera natively (`WebShellCameraBridge`,
  `camera.capture`). The photo is downscaled to at most 2560 px JPEG and kept
  in the app's caches folder until the page confirms it (`camera.consumed`). A
  page restored meanwhile asks for it at start (`camera.pending`). Older pages,
  and app builds before bridge version 2, keep the web file input.
- **Diagnostics**: `NativeDiagnostics` event `web_shell_recover` (reason flags and
  a count) and, in the restored page, one console line `[WebShell] page restored
  by the app` (reason and count), which reaches the opt-in admin log forwarding.

Tests: `WebInterfaceShellTests.testKilledWebContentProcessReloadsTheAppAtTheOpenChat`
kills the real content process through WebKit's test hook and checks the reload
targets the open chat. `apple-web-interface-camera.spec.ts` proves the camera
button and the kept photo in the web app.

## Never a blank start: the start guard (owner, 22 Dec, iPhone builds 126 and 127)

On Marco's iPhone the app showed the start screen picture shifted sideways,
then, after 4 seconds, only the dark background. The picture had been taken on
an earlier build whose page could be moved sideways, and it went on a timer
whether or not the page had drawn; behind it the page never drew. The page's
own files came from the app's kept older version, whose lazy files were gone
from the server, while the new version's install took too long to take over
(see "App shell on the device").

What the app does now (`WebShellStartGuard.swift`, `WebShellStartFailedView.swift`):

- **Cover**: the start screen picture goes only once the page really drew
  (`startScreenShown` or `chatVisible` from the page, or visible content found
  by a probe script). Each app build keeps its own picture, and a page moved
  sideways or zoomed is never kept.
- **Guard**: every start is watched. Nothing drawn after 8 seconds and no
  visible content: a native screen with Reload, Reset cached app files and
  Report issue replaces the blank page, and one report goes to
  `/v1/settings/issues` automatically (at most one every 6 hours; flags,
  counts and the server host only).
- **Reset cached app files** removes the service worker, its caches and the
  HTTP cache (`WKWebsiteDataStore` types), the kept start document and the
  app-shell flag, then starts again from the network. IndexedDB, local storage
  and cookies stay: they hold the login, the keys and unsent messages.

Tests: `WebInterfaceShellTests.testStartThatNeverDrawsShowsTheFailureScreenOnce`,
`testResetCachedAppFilesKeepsLoginKeysAndUnsentMessages` and
`testLaunchCoverStaysUntilThePageReallyDrawsAndIsNeverKeptMoved`;
`apple-web-interface-offline-start.spec.ts` checks that a version keeps only
its start files at install, so a new version takes over quickly.
