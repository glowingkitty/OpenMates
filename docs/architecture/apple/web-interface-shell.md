# Apple app: web interface shell

Status: in rollout (TASK-4146, owner decision 19 Dec 2026, report
`docs/reports/apple-app-speed-and-parity.md` option c).
Specification: `specifications/features/apple-web-interface/specification.yml`.

## What it is

On iPhone and iPad the app can show the OpenMates web app full screen in a
`WKWebView` instead of the native SwiftUI interface. The interface then matches
the web app by construction (embed previews, full-screen views, settings), and
performance is the web app's. The native interface stays as a fallback until the
web interface is proven on the owner's iPhone; after that `AppInterfaceMode.defaultMode`
becomes `.web` and a cleanup plan deletes the native screens that are no longer used.

## Switch

`apple/OpenMates/Sources/Features/WebShell/AppInterfaceMode.swift`

1. Launch argument `--app-interface web|native` (UI tests).
2. Stored choice (`openmates.appInterface.mode.v1`), set by opening
   `openmates://app-interface/web` or `openmates://app-interface/native`.
3. Built-in default (`native` until proven).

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

## Navigation and permissions

`WebShellController.swift`

- Main-frame navigation loads only the app's own https origin (same host, default
  port). Other hosts open in the system browser; other schemes go to the system.
- Camera and microphone requests are granted only to the app origin (the system
  permission prompt still applies). File, photo and camera upload use WebKit's
  standard pickers. Downloads go through `WKDownload` and the share sheet.
- Keyboard and safe areas follow WebKit's defaults, as in Safari.

## Bridge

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

The bridge never carries keys, chat content or session credentials.

## Push

Push stays native (APNs, notification service extension). In web mode the web app
registers the installation itself with its own session: it asks the bridge for
the token and keys and calls `POST /v1/notifications/register-device`, exactly as
the native app does. Logout calls `DELETE /v1/notifications/unregister-device`
before the server logout, while the session is still valid. A notification tap
sets `window.location.hash = "chat-id=…&embed-id=…"`, or queues it until the
page reports `ready`.

## Known limits (tracked in TASK-4146)

- Inline notification reply, the Share extension hand-off, Watch relay and widgets
  rely on the native session, which web mode does not refresh. They return in the
  follow-up work once the web interface is the default.
- Web purchases inside the iOS app conflict with App Store rule 3.1.1; this
  must be settled before an App Store release (internal TestFlight is unaffected).
