# Apple app hangs and chat rendering parity — 2026-12-18

Status: hang reporting is being shipped; causes are suspects until real iPhone stacks confirm them.
Task: TASK-368 (continues TASK-2237).

## Reported symptoms (owner's iPhone, TestFlight)

| # | Hang | When |
|---|------|------|
| a | ~1 s main-thread hang | cold start |
| b | ~0.6 s main-thread hang | cold start |
| c | ~280 ms hang | scrolling |
| d | several hangs in a row | every return to the foreground |

Build 110 cold start, measured on the real iPhone from app entry: cached profile 418 ms,
cached list 1389 ms, first row 2154 ms, socket open 3742 ms, first sync batch 4812 ms,
full initial sync 7675 ms.

## Evidence pipeline

The development-only performance pilot (`NativeStartupTimings`, route
`/v1/settings/apple-startup-timings`, consent for the opted-in dev account only)
now also forwards automatically:

- MetricKit hang diagnostics with up to 64 attributed call-stack frames
  (binary UUID, text-segment offset, depth only; no paths or absolute addresses),
  symbolicated offline with the TestFlight build's dSYMs;
- MetricKit launch (time to first draw) and resume histograms;
- foreground-resume step timings that bracket the scene-phase handler
  (`resume-handler-started` → `account-checked` → `welcome-work-scheduled` →
  `sync-activated` → `handler-returned` → `main-queue-turn`).

## Suspects from a code read (to confirm against stacks)

Cold start (a, b):
1. `OfflineStore.activate` (SwiftData `ModelContainer` open/migrate, `embedWriteQueue.sync`,
   `fetchCount`) on the main actor, reached from `AuthManager.applyRestored`/`applyAdmitted`;
   it can run twice when the cached and fresh scopes differ.
2. `CoreSession.launch()` → synchronous UniFFI `ViewModelCore` construction in the App `init`.
3. Smaller: font registration, push-registration Keychain reads, first sidebar presentation pass.

Scrolling (c):
1. `ChatListRow` observes the whole `UnreadMessagesStore`; any unread change re-renders all rows,
   and `MainAppView.chatSidebarPresentation` refilters/regroups on parent invalidation.
2. `ChatView.transcriptScrollSurface` rebuilds message dictionaries, merged display list and
   `AgentContextEvent.parse` per body pass.
3. `ChatTranscriptListController` reconfigures every visible cell after a generation bump.

Foreground (d): one foreground passes background → inactive → active; each transition runs
`MainAppView.scenePhaseDidChange` synchronously (widget/Live Activity bridges, push
registration Keychain reads, `WelcomeContinueService.becameActive` three times, unread
recalculation), restarts `.task(id: …scenePhase)` blocks (inspirations, sidebar activity,
project navigation) and may run the offline prefetch on the main actor, re-armed 1 s later.

## Confirmed causes

Pending the first stacks from the new TestFlight build.

## Rendering parity (web is the source of truth)

Shared fixture: web `ChatMessage` preview variant `richMarkdownParity`
(`chat-message-rich-markdown-parity.spec.ts`) and Apple `rich-markdown-parity`
(`DevComponentPreviewUITests.testRichMarkdownParityAssistantMessage`), same markdown text.

Differences found in source, to confirm with the side-by-side screenshots:

1. Assistant code fences: web shows a code embed card; Apple draws an inline code block.
2. Nested lists flatten on Apple; markers and indents differ.
3. Tables: Apple does not fill width, lacks vertical borders and zebra rows, drops inline markdown in cells.
4. Blockquote border, background and text colour differ.
5. Math: web renders KaTeX; Apple shows plain-text approximations.
6. Markdown images inside a message are not handled on Apple.
7. Block spacing: Apple uses a flat 12 pt gap; web uses 1em margins with 1.6 line height.
8. Heading sizes, horizontal rule weight, inline code size, bold and link colours.
9. Embed cards/groups/fullscreen: needs side-by-side check.
