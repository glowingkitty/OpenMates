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
  metadata). It keeps the start document `/` and the files it loads, plus
  SvelteKit `/_app/` files and `static/` files on first use: same origin, GET,
  no query. It never touches API calls, auth requests or user data; chats stay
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
  per 30 s) before any error text shows.

## Navigation and permissions

`WebShellController.swift`

- Main-frame navigation loads only the app's own https origin (same host, default
  port). Other hosts open in the system browser; other schemes go to the system.
- Camera and microphone requests are granted only to the app origin (the system
  permission prompt still applies). File, photo and camera upload use WebKit's
  standard pickers. Downloads go through `WKDownload` and the share sheet.
- Keyboard and safe areas follow WebKit's defaults, as in Safari. Both are on the
  iPhone checklist; any layout change to them goes through UI approval.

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
