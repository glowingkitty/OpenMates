# Timeline interface: build contract

The new interface, rebuilt 1:1 from `docs/design-concepts/timeline-2026-12/`
(`prototype.html` is the reference, `source/src.html` the readable source,
`screens/*.webp` the state pictures, `source/p14/shots_all.py.txt` the state behind each picture).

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
| E Projects, tasks, workflows | `projects/`, `tasks/`, `workflows/`, `own/`, `data/projectContents*`, `data/tasks*`, `data/workflows*` | `projects/{ProjectsView,ProjectView,FolderView}.svelte`, `tasks/{TasksView,TaskView}.svelte`, `workflows/{WorkflowsView,WorkflowView}.svelte`, `own/{OwnPage,OwnRow}.svelte` |
| F Testing | `frontend/apps/web_app/tests/timeline/**`, `scripts/timeline_*` | none |

### Second round (owner, 24 Dec morning): the parts nobody owned

Order: card pictures, Next and Now rows, summaries, quiet hours, months, For you.

| Part | Owner | Paths (under `lib/`) |
|---|---|---|
| Card pictures, also the small ones in the line's list | C | `data/cardPictures*`, `timeline/CardPic.svelte` (moves from A to C) |
| Line's list rows, Next and For you on the timeline, mounting of all new parts, then months | A | `timeline/` (without `CardPic`), `shell/`, `data/cards*`, `months/` |
| What is in Next, later what is in For you | E | `data/next*`, `data/forYou*` |
| Morning and evening summary | D | `summary/`, `data/myDays*` |
| Quiet hours section, night screen | B | `night/`, `data/quietHours*` |
| Test account with every kind of picture, comparison, scrolling | F | as before |

Entry components take **no props**: they read `nav` (and the data modules) and are mounted by
the shell at fixed paths. Replace your placeholder file, keep its path. Everything else inside
your folder is yours.

## Shared state

- `core/nav.svelte.ts`: `nav` (view, project filter, opened card or summary, drawer, typing,
  call, pen, device, dark, day part), `go()`, `back()`, `openCard()`, `openChatOf()`,
  `glide()`. Change places only through these, so elements glide and back works.
- Heavy work of a screen that opens waits for `await landed()` (`core/nav.svelte.ts`), so nothing
  stops the picture on its way. It always resolves: at once when nothing glides, after 1 s at the latest.
- While `opening.ahead` is true, an opening card is laid out over the old screen without being seen;
  what belongs to the old screen (top bar, room of the list) stays until it is false.
- `core/types.ts`: `TimelineCard`, `CardMeta`, `CardQuestion`, `TimelineSections`, `pickNow()`.
- Which screen a tap opens: `openCard(card.id, screenOf(card))` (`core/screenOf.ts`). Where only
  a chat id is known: `openCard(id, 'chat')`.
- The picture of a card carries `style:view-transition-name={cardName(card.id, layer)}` and the
  class `tl-glide`: a name exists only while that card glides, never on all cards. Fixed
  `c-{card.id}` names are being replaced by it. Every card element has `data-testid="tl-card"`
  with `data-card-id`.
- Root element: `<div class="tl-root" class:dark class:eve class:phone class:lap>`; prototype
  selectors `.phone` / `.lap` / `.dark` / `.eve` keep their meaning.

## Layout (fixed, so areas fit together)

- Shell root = flex column: top bar, then `<main class="stage">` (`position:relative; flex:1;
  min-height:0`) holding the current view, then the bottom stack.
- Views (timeline, projects, tasks, workflows, own, months) fill the stage as a flex:1 column
  with their own scroller and enough bottom padding for the bottom stack.
- Questions only the user may answer (a memory, a connected account, running code) stand at the end of the
  opened chat in the app's own three windows (`chat/Permissions.svelte`). `chat/permissions.ts` takes them in
  and raises a notice while their chat is closed. Without a press nothing is sent: silence is never a yes.
- `card/CardScreen` is ALWAYS mounted inside the stage after the view. It renders nothing unless
  `nav.open?.kind === 'card'` or `nav.hold`; opened, it covers the stage (absolute, inset 0);
  the bottom stack stays below it. The halfway view (`nav.hold`) covers the whole root.
- Bottom stack, top to bottom: `conversation/Handle.svelte` (D; no props, toggles `nav.drawer`;
  on every page, in a call or not), then `call/CallBar` while `nav.inCall`, else
  `input/InputBar` (ONE instance for timeline and opened card, so a draft survives opening a
  card). InputBar holds the plus menu, model menu and text field, not the handle.
- The bottom wrapper carries `data-testid="tl-bottom"` (the drawer ends where it begins).
- The shell renders `notifications/NoticeDeck` once, over the app's own `notificationStore`: the voice
  engine asks its first-call question and reports microphone errors through `notificationStore`.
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
// data/cardPictures.svelte.ts (C)
export function pictureOf(card: TimelineCard): CardPicture | undefined;      // reactive; undefined = none of its own
export function messageOf(card: TimelineCard): string | undefined;           // the person's first message, shown as a bubble while there is no picture
export function nearScreen(node: HTMLElement, card: TimelineCard): { update(card: TimelineCard): void; destroy(): void };  // action: loads only near the screen
// data/next.svelte.ts and data/forYou.svelte.ts (E); cards sorted, state 'next' / 'for_you'
export const nextUp: { ready: boolean; cards: TimelineCard[]; error: string | null };
export const forYou: { ready: boolean; cards: TimelineCard[]; error: string | null };
// data/myDays.svelte.ts (D): real finished chats of the night or day, from `timeline.all`
export const myDays: { morning: TimelineCard[]; evening: TimelineCard[] };
// summary/SummaryCard.svelte (D): props { which: 'morning' | 'evening' }; the card on the timeline, opens the full screen
// data/quietHours.svelte.ts (B): setting on this device; the shell takes nav.dayPart from it
export const quietHours: { start: string; end: string; on: boolean };
export function dayPartAt(now: Date): DayPart;
// night/QuietSection.svelte (B): no props; the section between "Your day" and Next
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

Routing of what the user says or types: a card is open -> `sendToCard`; otherwise, and with the
conversation opened over a card -> `say`. That one puts words typed in the opened conversation or in
a call into the conversation, and gives a question asked on the timeline a chat and a card of its own. The bottom area shows `call/CallBar` while
`nav.inCall`, else `input/InputBar`; the handle above it opens `conversation/ConversationDrawer`.

## Card details before the back end is on

State: running when the chat is processing (`processingChatIds`, `aiTypingByChatStore`; the server is
asked again when the finished answer is already here, `data/stillWorking.ts`), and while a card that
was being answered shows neither the answer nor its picture (`isAtWork`, `data/cardPictures.svelte.ts`),
needs-you only from a real stored question, else done. Picture: newest visual embed of the
chat found on this device, else project icon and title. Line: stored line, else nothing.
"Chats that exist already show their newest result, or the project icon and the title.
Nothing is made up."

## Pictures (second round)

- Source is the newest visual result of the chat that is already readable on this device:
  image, video still, web page preview, chart, map, document page. A stored pointer from the
  back end is used first when it exists; it only makes this faster.
- Loaded only for cards near the screen, a few at a time, never for the whole list at start.
- The cache of decrypted pictures lives in memory only, has a size limit and releases its
  object URLs. Nothing readable is written to disk or browser storage. For the next visit the last
  24 photos and web page pictures seen on a card are kept as small copies: redrawn at card size, so
  without the file's hidden data, and encrypted with the account's key (`data/cardPhoto.ts`).
- What is kept encrypted for the next visit (`data/pictureStore.ts`) goes with its chat: at once
  when the chat is deleted or hidden here, after the next sync when that happened elsewhere. The
  picture of a new answer goes when that answer is deleted, never because it is not on this device
  yet: after the first sync the server's page of the chat decides (`data/answerGone.ts`).
  Hidden, temporary, shared and team chats leave nothing. The copy of a photo also goes when the
  photo is deleted; after the first sync the server is asked whether each one still exists.
- Pictures come through the existing loaders and preview addresses. No new outside service.
- While an answer is made: the question as the person's message, until its picture is there. A
  finished answer without one: what it made or found itself, such as a table, or what the device can
  draw of it (a big number, steps, a yes or no), else its beginning as a message of OpenMates,
  never a list of points on paper. It does so at once when the answer was there before the page was
  opened, also while its picture is still on its way. A number and its unit stay on one line. The title stands below the picture, never in it. Never a stand-in picture.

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

## Third round (owner, 24 Dec late morning): the picture is the card

The earlier rule "fallback: project icon and title" is withdrawn. A chat that has any answer
never shows a field with only an icon; the icon is a small label next to the title.

Order for the picture of a chat, all on the device from decrypted content:

1. newest real visual (`pictures/real/`): image, video still, page or app preview, map, chart, diagram, document page;
2. newest result, drawn (`pictures/results/`): `resultPicture(embed, tint): DrawnPicture | undefined`;
3. latest answer, drawn (`pictures/answer/`): `cardAnswer(answers, tint)`: a table or code as
   it is; any other answer with its beginning, as a message of OpenMates (26 Dec);
   a chat without an answer: `questionPicture(text, tint): DrawnPicture`.

`data/cardPictures.svelte.ts` chooses, `timeline/CardPic.svelte` shows. Kept pictures are read
once at page start (`eachKept`), so drawn ones and bubbles stand on a card from its first moment. One renderer,
`pictures/DrawnPic.svelte`, draws every `DrawnPicture`; its size follows the card (container units).

`Now` always holds a card when the account has chats: newest that needs input, else newest
started and still running, else the most recently used chat.

## Third round (owner, 24 Dec midday): design first

Dev is open for the timeline; the release merge is no longer waited for. Each
builder lands its own green pieces, one commit per piece, own files only.

Rules for every piece:

- Every card has a real picture. The grey field with an icon does not exist for
  a chat that has an answer or a question. "Project icon and title" is no
  longer a fallback.
- Picture order, on the device from decrypted content: (a) newest real visual,
  (b) newest result embed drawn large and simplified, (c) latest answer drawn
  as a page: real heading or key sentence large, then real list points, table
  or numbers; layout by content type, tint by project or category. A chat
  without an answer shows its question in the same style.
- A loading picture is a calm placeholder in the project tint that fades in;
  never text such as "Loading preview". A failed picture falls to the next rule.
- Now is never empty when the account has chats: newest that needs input, else
  newest still running, else the chat used last, as the large card.
- Every visible state change runs through `glide()` from `core/nav.svelte.ts`.
  Only the card being opened carries a `view-transition-name` (set just before,
  removed after), plus the fixed parts. The opened screen shows the card's
  picture at once; the sharp result replaces it without a jump.
- No fixed content width: `min(860px, 100vw - 128px)` and smaller steps below;
  nothing is cut off or scrolls sideways at 820 x 1045 and at phone size.
- No "not built yet" text is reachable. A part that is missing has no entry
  point.
- Done means seen in WebKit at phone and iPad size with real touch next to
  `prototype.html`, with an account of 60 or more mostly text chats.

| Part | Owner |
| --- | --- |
| Opening a chat loads its messages through the app's existing path; shared loader `data/chatContent` (near the screen, few at a time, one limit for messages and embeds); real visuals in `pictures/real/`; partial hold on a card | C |
| Card pictures as a whole: `data/cardPictures.svelte.ts`, `timeline/CardPic.svelte`, answer and question pages, the store on the device, landing them | B |
| Results drawn as pictures (`pictures/results/`); project pictures and "Latest files"; project icons; profile button | E |
| Now card, iPad layout, chat names, faded past, day headings, smooth list, loading time, 1,000-chat measurement | A |
| Conversation on dev; swipe between projects (finger and trackpad); pinch to months; all animations; plus menu pickers | D |
| Compares every screen and animation with `prototype.html` and has a veto; writes no product code | F |

Order: opening a chat first. Then 1 card pictures, Now card, iPad layout.
2 swipe between projects, swipe up with the conversation. 3 animations, plus
menu, pickers, loading time. 4 Next and For you. 5 summaries, months, quiet hours.

## Owner decisions of 24 December (these win over anything above)

The drawing in `docs/design-concepts/timeline-2026-12/` holds them. It is version 13,
finished and approved; the section "Version 13" of its `README.md` has the rules and wins
over anything here. The acceptance list has one line per point; a
line counts only when it was seen next to the drawing at phone and iPad size.

**Every answer has a picture.** Text alone is never the answer on a card.

- Order on the card: real photo, video, map, app or stitch pattern; then the picture made
  with the answer; then the one made by the step after the answer; then the
  template filled without a model. The opened card shows the same picture.
- Leading models may draw freely; every cheaper or unknown model uses templates. One
  setting per model holds this, and the comparison test decides the cases between.
- The decision model that already runs before the answer picks the template, never
  from more than 8 options: first the kind, then the template. The
  answering model gets only that template's fields and returns data, no HTML or CSS.
- The 33 templates in `source/p16/tpl.js` of the design folder. "fact" is the last
  one and always works. New templates are checked before they join.
- Data is checked against a strict schema before drawing. Photo and credit come from
  our code, never from a model.
- One template library and one fill function serve weaker models, the step after
  the answer and the last net. Code escapes values and computes sizes, scales
  and sums. Wrong or missing data leads to the next fitting template, never to a
  broken picture.
- Same sandbox as today, no requests from inside a picture. A found photo comes
  through the existing image proxy, with its source named by our code.
- A warning, or something the person must do, stands in the first sentence.

**Asking.** On the timeline the card shows the question large at once ("Your
question", then "Looking it up"); the picture replaces it softly without a jump in
height, with a short title and one line with a tick. That large card exists only on
the timeline. Opened, a question is a normal chat: the person's message once while
the answer is being worked on, then the picture and the whole answer with its source.

**Drawing tools and chat button.** Only while an embed is open (picture, visual,
video and so on), never inside an open chat. Tapping the visual in the chat opens
it, with the tools; back returns to the same place in the chat. A card whose result
is itself an embed opens that result directly.

**Call bar.** One message at a time: the person's small profile picture with what
they say, or the OpenMates icon with what it says. At most two text lines, in a bar
sized for two; a longer message shows its newest two lines. Tap or swipe up opens
the conversation. During a call the rainbow glow around the card in Now is the only
sign of the current topic: no topic label, no choice to tap (approved by the owner,
24 Dec 2026).

**Not approved yet, do not build from guesses.** The look of app skills in the opened
chat. The current app's skill preview cards do not go there (owner, 24 Dec 2026); a new
drawing is with him. Until it is approved the chat shows the messages, the answer's
visual and its text, and leaves skill results out without a gap or a grey box.

**Notifications.** A stacked deck, newest in front, at most two edges above it,
never a list. None for the chat that is open and visible; quiet hours decide what
may appear. The timeline does not show the app's older notices.

**Settings.** The profile button shows the real picture and opens the settings of
the drawing. Quiet hours live there under Notifications and are off until the
person turns them on. Icons follow the icon rule of the design folder everywhere.

**Full screen.** Files, places and results open in one common new frame. The
current app's own full-screen views stay as they are.

**Switch.** Back end additions are off for every account except the ones on the
timeline switch. With the switch off, requests, prompts and stored data are the
same as before; each landing brings the proof.

| Part | Owner |
| --- | --- |
| Picture with the answer, template library, fill function, step after the answer | G |
| Switch, card details, quiet hours on the account, card pictures and their store | B |
| Opened card, asking, full-screen frame, drawing on results | C |
| Call bar, conversation, swipe between projects, plus menu and pickers | D |
| Projects, tasks, workflows, settings, icons | E |
| Shell, timeline list, Now card, months | A |
| Notification deck | H |
| Every change of view (`core/nav.svelte.ts` lands through the lead) | M |
| Chat and project links in one answer (Rust) | R |
| Comparison with the drawing, acceptance list, veto | F |
