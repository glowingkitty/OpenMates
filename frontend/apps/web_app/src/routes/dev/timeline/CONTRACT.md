# Timeline interface: build contract

The new interface, rebuilt 1:1 from `docs/design-concepts/timeline-2026-12/`
(`prototype.html` is the reference, `source/src.html` the readable source,
`screens/*.webp` the state pictures, `source/screens.py.txt` the state behind each picture).

Address: `https://app.dev.openmates.org/dev/timeline` (same host as the app, so login,
cookies and passkeys are unchanged; the `/dev` layout refuses production hosts).

## Decisions taken by the lead (24 Dec, owner asleep; written down as asked)

1. **Folder and address.** Everything lives in this folder, under `/dev/timeline`. It is the
   owner's preview of an approved design on the development server. It moves into the product
   (own top-level route, i18n in 20 languages, design-token sources, Specification of the UI)
   only after the owner has tried it and said so. Nothing here is imported by the current app.
2. **Wording.** English only, as in the prototype, in one `strings.ts` per area. Other
   languages come with the move into the product.
3. **Real data only.** No fixtures in this folder. A field without a real source stays empty
   and the UI leaves that part out. An unfinished part shows `core/NotBuilt.svelte`.
4. **Old screens.** No old screen component is used. Leaves that only render content may be
   reused (message/markdown renderer, embed preview, the services and stores).
5. **Client core.** Transport, sync, crypto, cache, drafts, send, streaming and search stay
   where they are (services, Rust core). This folder is UI only; it never re-implements them.

## Who owns what (edit only your own paths)

| Area | Paths (under `lib/`) | Entry components |
|---|---|---|
| Lead | `core/` (others: read only; ask the lead chat for a change) | `Glyph`, `NotBuilt`, `nav.svelte.ts`, `types.ts`, `tokens.css` |
| A Shell and timeline | `shell/`, `timeline/`, `months/`, `data/cards*`, `data/projectList*`, `../+page.*` | `shell/Shell.svelte`, `timeline/TimelineView.svelte`, `months/MonthsView.svelte` |
| B Back end | `backend/**`, `packages/openmates-rust/**`, `specifications/**`, `data/cardMeta*`, `data/consent*` | none |
| C Card, chat, input | `card/`, `chat/`, `input/`, `draw/` | `card/CardScreen.svelte`, `input/InputBar.svelte`, `draw/DrawTools.svelte` |
| D Call and conversation | `call/`, `conversation/` | `call/CallBar.svelte`, `conversation/ConversationDrawer.svelte` |
| E Projects, tasks, workflows | `projects/`, `tasks/`, `workflows/`, `own/`, `data/projectContents*`, `data/tasks*`, `data/workflows*` | `projects/{ProjectsView,ProjectView,FolderView}.svelte`, `tasks/{TasksView,TaskView}.svelte`, `workflows/{WorkflowsView,WorkflowView}.svelte`, `own/OwnView.svelte` |
| F Testing | `frontend/apps/web_app/tests/timeline/**`, `scripts/timeline_*` | none |
| later | `summary/`, `night/` | `summary/SummaryScreen.svelte`, `night/NightScreen.svelte` |

Entry components take **no props**: they read `nav` (and the data modules) and are mounted by
the shell at fixed paths. Replace your placeholder file, keep its path. Everything else inside
your folder is yours.

## Shared state

- `core/nav.svelte.ts`: `nav` (view, project filter, opened card or summary, drawer, typing,
  call, pen, device, dark, day part), `go()`, `back()`, `openCard()`, `openChatOf()`,
  `glide()`. Change places only through these, so elements glide and back works.
- `core/types.ts`: `TimelineCard`, `CardMeta`, `CardQuestion`, `TimelineSections`, `pickNow()`.
- Every card element carries `style:view-transition-name="c-{card.id}"` (one element per card
  on screen) and `data-testid="tl-card"` with `data-card-id`.
- Root element: `<div class="tl-root" class:dark class:eve class:phone class:lap>`; prototype
  selectors `.phone` / `.lap` / `.dark` / `.eve` keep their meaning.

## Layout (fixed, so areas fit together)

- Shell root = flex column: top bar, then `<main class="stage">` (`position:relative; flex:1;
  min-height:0`) holding the current view, then the bottom stack.
- Views (timeline, projects, tasks, workflows, own, months) fill the stage as a flex:1 column
  with their own scroller and enough bottom padding for the bottom stack.
- `card/CardScreen` is ALWAYS mounted inside the stage after the view. It renders nothing unless
  `nav.open?.kind === 'card'` or `nav.hold`; opened, it covers the stage (absolute, inset 0);
  the bottom stack stays below it. The halfway view (`nav.hold`) covers the whole root.
- Bottom stack, top to bottom: `conversation/Handle.svelte` (D; no props, toggles `nav.drawer`;
  on every page, in a call or not), then `call/CallBar` while `nav.inCall`, else
  `input/InputBar` (ONE instance for timeline and opened card, so a draft survives opening a
  card). InputBar holds the plus menu, model menu and text field, not the handle.
- The bottom wrapper carries `data-testid="tl-bottom"` (the drawer ends where it begins).
- The shell renders the existing `NotificationStack` once: the voice engine asks its first-call
  question and reports microphone errors through `notificationStore`.
- Glow and other moving layers: no `filter: blur` on a moving element; baked soft gradients,
  motion by transform, colour change by opacity cross-fade.
- A colour an area needs and `core/tokens.css` lacks: use `var(--name, fallback)` and tell the
  lead the name and value; the lead adds it.
- `conversation/ConversationDrawer` is always mounted by the shell and shows itself on `nav.drawer`.
- Project icon everywhere: `core/ProjectIcon.svelte` (props `icon`, `category`; size through
  `--pi-size` / `--pi-radius`).
- Deep links (A wires them, dev only): `?view=&project=<id|name>&card=<id|now>&mode=result|chat
  &theme=light|dark&day=day|morning|evening|night&typing=1&call=1&drawer=1&pen=<colour>
  &tab=steps|runs&at=<section>`; `card=now` is the large card under Now. The root carries
  `data-testid="tl-ready"` once the first real data is drawn.

## Data modules (signatures are fixed, owners implement)

```ts
// data/cards.svelte.ts (A)
export const timeline: {
  ready: boolean;            // first real data is on screen
  sections: TimelineSections;
  all: TimelineCard[];       // every card known on this device
  total: number | null;      // chats the account has, once known
  loadingOlder: boolean;
  error: string | null;      // shown, never swallowed
};
export function cardById(id: string): TimelineCard | undefined;
export function loadOlder(): Promise<void>;   // until ALL chats are reachable by scrolling up
// data/projectList.svelte.ts (A)
export const projectList: { ready: boolean; items: ProjectRef[] };
// data/cardMeta.ts (B)
export function readCardMeta(chat: Chat): Promise<CardMeta | undefined>;   // decrypt with the chat key
export function writeCardMeta(chatId: string, meta: CardMeta): Promise<void>;
// conversation/api.svelte.ts (D)
export const conversation: { consent: 'unknown' | 'asked' | 'granted' | 'declined'; items: ConversationItem[]; busy: boolean };
export function say(text: string, attachments?: File[]): Promise<void>;     // text typed or dictated with no card open
// call/api.svelte.ts (D)
export const call: { status: 'idle' | 'connecting' | 'live' | 'ended' | 'error'; line: string; speaker: 'user' | 'assistant' | 'none'; camera: boolean; error: string | null };
export function startCall(): Promise<void>;   // sets nav.inCall; the big button's tap calls it
export function hangUp(): Promise<void>;
// card/api.ts (C)
export function sendToCard(cardId: string, text: string, attachments?: File[]): Promise<void>;
```

Wire contract of the back end (field names, messages, consent, orchestrator shapes):
`docs/plans/timeline-interface/wire-contract.md` (B).

Routing of what the user says or types: a card's chat is open -> `sendToCard`; otherwise ->
`say` (the one conversation with the orchestrator). The bottom area shows `call/CallBar` while
`nav.inCall`, else `input/InputBar`; the handle above it opens `conversation/ConversationDrawer`.

## Card details before the back end is on

State: running when the chat is processing (`processingChatIds`, `aiTypingByChatStore`),
needs-you only from a real stored question, else done. Picture: newest visual embed of the
chat found on this device, else project icon and title. Line: stored line, else nothing.
"Chats that exist already show their newest result, or the project icon and the title.
Nothing is made up."

## Rules

- Svelte 5 runes, TypeScript, header comment per file, no file over 800 lines, no `any`, no
  silent `catch`: a failure is shown to the user and reported.
- CSS: take values, structure and timings from `src.html`; later rules there override earlier
  ones, so check computed styles in the prototype. Colours only through `core/tokens.css`
  variables. Animate only `transform` and `opacity`. `prefers-reduced-motion`: no movement.
- Every interactive element gets a `data-testid` starting with `tl-`.
- Do not touch the current app: no edits to existing components, stores or routes unless a
  bug there blocks real data (then the smallest fix, with its test, named in the commit).
- Encryption, login, permission, billing and safety checks are never weakened or bypassed.
- Dev only. Nothing to production, nothing behind the owner's back into a release.

## Done for an area

Side-by-side pictures of each state of your area in `screens/` against `/dev/timeline`, phone
(390x844) and laptop (1280x800), light and dark, from a real signed-in test account in
isolated CI; a Playwright spec under `frontend/apps/web_app/tests/timeline/`; deployed to dev.
