# Timeline interface: design handover (24 Dec 2026)

Approved by Marco: "UI is ready from my side." Fine tuning can follow later.

## What is the reference
1. `prototype.html` is the reference for look, layout, wording and motion. Open it in a browser; the bar on top switches phone/laptop, day/morning/evening/night, light/dark, days/months. Rebuild it 1:1. Do not redesign, and do not copy the old screens.
2. `source/src.html` is the readable source (CSS, state, rendering, gestures) without inlined pictures. `python3 build.py` builds the prototype.
3. `screens/*.webp` are pictures of every state (L_ = laptop). `source/screens.py` lists, for each picture, the state (`PT.S`) that produces it. Use the same list for side-by-side comparison of the new app.
4. `concept.pdf` explains why. If PDF and prototype differ, the prototype wins.
5. `website/` is the concept for landing page, news/press, blog. `landing.html` is the start page (links to it are written `index.html`). Imprint, terms and privacy get the same style with their current texts unchanged. One News link in the header, filters inside, press link at the top right, signup at the bottom, footer quiet, without underlines, with social links. It goes live only together with the new design. Not part of the first build.

The prototype is a sketch in code, not production code: global state, string templates, invented content. Take over CSS values, structure, timings and behaviour; write clean Svelte 5 components.

## Look
Font Lexend Deca. Tokens (light / dark) are at the top of `src.html`: --bg #fbfbfd/#111318, --card #fff/#1f232c, --ink #17191e/#f3f4f7, --mut #5a5f6a/#a9afbc, --line #dfe3ec/#2e3440, --btn #e6ebfb/#272f47, --bi #3753b4/#b1c3ff, needs-you #f08a3c, done #13734a on #dcf2e6. Main button gradient #4867cd to #5a85eb. Evening has its own set (`.dv.eve`).
Later rules in `src.html` override earlier ones; read computed styles in the browser when in doubt.

## Motion
- Moving between states: shared elements glide (View Transitions, .55 s). Cards keep their identity (`c-<id>`).
- Conversation drawer: up .42 s cubic-bezier(.2,.8,.2,1), down .35 s.
- Next/previous result: out .2 s, in .28 s.
- Marked screenshot: .72 s, jumps up 34 px first, then falls into the call bar or the text field; flies back when the keyboard closes.
- Call glow: five blurred shapes, 1.05 to 1.7 s; colour change .55 s. User speaks: blue/violet. OpenMates speaks: all colours. Nobody: faint, 3.2 s.
- Card chosen on the line pops, the others fade (1.3 s).
- `prefers-reduced-motion`: no movement. Animate only transform and opacity; the blur layer must not cost frames on an iPhone.

## Behaviour
- Timeline: past above, Running in pairs, one large card under Now, Next, For you. Large card = newest that needs input, else newest started. What the user has just started is large for that moment.
- Line on the left runs over the full height; slide or hover opens the list.
- Projects at the top centre, swipe between them. View menu top left. Settings top right.
- Opened result: swipe to the next card. Centred above the microphone: pen icon, three colours, undo, round chat button (icon only). Pens only on visual results (picture, video, web page, chart, map), never on lists or texts. Interactive results stay usable; picking a colour freezes them for drawing, tapping it again releases them. No send button: the drawing goes with the next words or message.
- Choices act directly: camera, file picker, or an answer. Voice and typing always work too.
- Call bar: one message at a time, at most two lines (approved 24 Dec, see below); text always in the normal colour, OpenMates icon in front of its words.
- One conversation with the orchestrator for all projects. Pull up the handle (or tap the text line) to read it. It shows automatic project switches and, under an answer, "In this answer": the chats that answer started, changed or talked about (max 3, may be none). Nothing extra is shown after a call.
- Evening: "Your day", then a "Quiet hours" section with start and end time, then Next (only what comes after). When quiet hours begin, the cards fade, dusk turns into night and the moon rises (2 s); in the morning the other way round.
- Summaries: tapping "While you slept" or "Your day" opens a full screen; the pictures of the card move to their places (shared elements). Order: title, questions strip (jumps down), results (largest first, each opens its card, back returns here), then morning: "Waiting for you" and "Today"; evening: "Can wait until tomorrow" and "Goes on tonight". "Listen" reads it aloud and a frame follows. Chat button opens the chat "My days".
- Tasks: Done shows today only and is faded; a task may have no picture.
- Workflows: real structure (trigger, app skill, AI step, check with branches, send message; tabs Steps and Runs), changed by voice or text first.
- Suggestions under an answer are the existing follow-up suggestions; they may wrap to two lines.
- No files in the timeline; files live in the Projects view.

## Where the data comes from
| Card part | Source |
|---|---|
| Picture | new client-encrypted pointer to the newest visual embed of the chat; fallback: small generated picture, then project icon + title |
| State | running / needs you / done; the server already knows it from the running work (`SpawnedChatState`) |
| Line, "done means", question | new client-encrypted chat metadata, next to `encrypted_title` and `encrypted_chat_summary` |
| Timeline order | merged on the device from chats, workflow runs, appointments, suggestions |

All additions are additive, ignored by the current app, and switched off by default.

## Encryption (do not weaken anything)
- Card details use the chat key, exactly like title and summary. No new cryptography, no server-held chat keys, nothing readable at rest.
- Work while all devices are off: reuse the sealed recovery jobs (per-chat X25519 public key, seven days). Check whether the sealed generated-metadata job (`chat_metadata_recovery_jobs`) can carry the new fields; extend it instead of adding a second path.
- New chats while no device is online: Marco wants this, and workflows already do it (work on the server, result kept only as Vault ciphertext, an owner device creates the chat key and saves it: `workflows.chat-delivery.pending-private`). The orchestrator's start-chat still waits for a device (`chat-orchestration.privacy.device-executed`). Close this gap in the plan without weakening anything: reuse the workflow delivery, or let devices register a small stock of unused chat ids with wrapped chat key and recovery public key in advance, so a chat started at night can seal its results. The server never gets a chat key.
- Reading an older chat always needs an online device.
- Finding the right chat: rank titles and summaries ON THE DEVICE (existing `@related-chats` ranking), send at most eight records (id, title, line, state), never messages. Transcript parts only through the existing device search. All of it is untrusted data.
- APPROVED by Marco (24 Dec): the orchestrator conversation may know which chats the user has and write into them when the user asks. One-time consent per user, revocable, valid ONLY in that conversation. This changes `chat-awareness.consent.no-implicit-discovery` and `chat-orchestration.safety.linked-chats-only` for that one conversation. All loop limits, "user requested only" and "visible on both sides" rules stay. Every other chat keeps today's rules. Write it into both specifications before code.

## Address
Own address on the development server so it opens on real devices. The dev API accepts signed-in requests only from https://app.dev.openmates.org. Prefer a path under that host, so no origin, cookie or passkey rule changes. A separate host needs Marco's OK.

## Order
1. Folder, login, sync, timeline with real chats. In parallel: specification of the card details.
2. Opened cards, chat, three buttons, call bar, conversation.
3. Projects, tasks, workflows on existing data.
4. Card pictures, lines, questions; test account first.
5. Drawing, morning/evening, months, For you.

## How the work is split (Marco, 24 Dec)
1. One planning chat (Claude Fable): reads this folder and the code, writes the plan and the shared parts (tokens, data model, card component contract), splits the work by files so chats do not collide. Marco sees the plan's short version.
2. Implementation chats (Claude Opus), at most three at once, each with its own folder or view, each ending with side-by-side pictures.
3. The planning chat checks every finished part against the prototype and the encryption rules before it counts as done.

## Done means
- Side-by-side pictures of every state in `screens/` against the new app, phone and laptop, light and dark.
- Real test account with at least 200 chats; opening and scrolling measured in the browser and in the real iPhone app in the simulator.
- The current app is unchanged: its tests pass, no shared component altered without need.
- Marco sees previews of each step before anything goes further. Nothing on production without his OK. The iPhone fix and the 24 Dec release always come first.

## Settings (owner approved 24 Dec 2026)
- `source/settings.css` and `source/settings.js` are the owner-approved Settings drawing (version 2), saved verbatim; do not edit them.
- `settings.css` is inserted just before the closing `</style>` of `source/src.html`; `settings.js` just before `let P=null,ht,sup=0`. The profile button top right opens it through `sett()`.
- Names and numbers in the drawing (Sam, 2,480 and so on) are examples and are never shipped.
- The fonts Figtree and Atkinson are not embedded in the prototype; they fall back to the embedded Lexend.
- Icons: every card title, list row, section heading and main button has its icon, in the whole new interface
- Quiet hours (owner, 24 Dec 2026) live at the top of the Settings page "Notifications": From and Until, the switch, the days, what may still reach you, then the two summaries, then the notification switches. His patch is applied to `settings.css`, `settings.js` and `src.html`. The times are stored with the user's other settings, valid on all devices, in the user's time zone, also across midnight; they drive the evening view, the quiet hours part of the timeline and the night screen.

## Notifications (owner approved 24 Dec 2026, version 6)
- `source/notifications.css` and `source/notifications.js`, saved as sent and inserted after the Settings source; `${S.nt?notif():""}` starts `dv.innerHTML`. In the prototype: open Settings and wait three seconds.
- Same `notificationStore` as the current app (grouping, sounds, timers and security behaviour stay; the current app's own components are not changed). Only look and motion are new.
- Three forms: chat (hero picture, project icon and title, one line, round reply button; orange edge and the question when an answer is needed), one action (icon tile, title, one line, one button), small line (pill with icon and a few words).
- A deck, never a list: the newest in front and the only one that can be used, at most two edges looking out above it (10 px, 5.5 % smaller each), the number of all waiting ones top left from two on, a round X top right (28 px, touch 44 px) unless the store says it cannot be dismissed.
- Motion: slides in from above the top edge with a fade in .5 s, out upwards in .35 s; the front card follows finger or mouse, leaves beyond 46 px or a fast flick, else springs back; a drag is never a tap.
- Always centred at the top, at most 460 px, never over the call bar or bottom buttons. None for an open chat or a card visible on the timeline. In quiet hours only what the user allows. Texts only from data decrypted on the device. All texts in the drawing are examples.
- The permission banner for push, the input preview and the timeline's own toasts get the same style.

## Everyday answers and the three-line call bar (owner, 24 Dec 2026)

**Corrected by the owner later the same day; the drawing still shows the older version of these two parts:**

- Call bar: one message at a time (profile picture or OpenMates icon in front), at most two text lines, in a smaller bar. Not three transcript lines. During a call the rainbow glow around the card in Now is the only sign of the current topic: no topic label, no choice to tap. Approved.
- Opened question: a normal chat with the person's message once. The large "Your question / Looking it up" card is only for the timeline. Drawing tools and chat button appear only while an embed is open, never inside an open chat.
- Not approved yet: the look of app skills in the opened chat. The current app's skill preview cards do not go there; a new drawing is with the owner.

**Picture templates (approved by the owner, 24 Dec 2026):** `source/tpl.js` holds 13 templates, `source/ex.js` the data of 39 real questions, both saved as sent. `render(name, data, seed)` returns the HTML of a 1000 x 625 canvas. They are the starting point: copy, do not redraw. The three photos named in `ex.js` are not part of the folder. Known flaw: in "rank" a very long name nearly touches the bar. The source checks no input, so product code validates the data first, sets photo and credit itself and never takes them from a model.

Source: `source/everyday-visuals.html` (13 drawn pictures, 1000 x 625), `source/everyday.js` (card flow, question and answer, three-line transcript) and `source/everyday.css`, saved as sent. For models that draw freely the pictures are examples in the instructions. They are also the starting quality of the template library (owner, later the same day): weaker models never write HTML or SVG, they pick a template and return data, and code fills it in. The rules are in `CONTRACT.md` of the timeline.
- Rules for a picture: canvas 1000 x 625 (16:10), scaled to the card. The answer is the one huge thing (90 to 190 px). Smallest text 28 px, about 25 words at most. Font Lexend Deca. Colours from the subject, different each time; no boxes in boxes, no small grey text. Only looked-up or given facts; scales and sums are computed. A found photo names its source; a real photo, video, map or app result that answers better wins. Text alternative for screen readers. No outside requests from the HTML.
- Patterns: when (date huge), how big (to scale), how long or many (number huge), may I or is it safe (yes or no first, then what to do), how does it work (at most four steps), A or B (side by side), how do I say it (phrase in blocks), how much (the sum, result large), now or today (one word, the day as bars), how do I do it (photo, at most four steps).
- Card flow: at once the question set large (picture `asked`), title "Your question", line "Looking it up"; then the picture with a soft change, a short title, one line with a tick. Opened: the question as a bubble, the picture, one to three sentences, the source.
- In the prototype the 13 pictures sit in `EVV` and are drawn inside the card picture (`pic()`, scaled with a resize observer, clipped to its radius, hidden from screen readers). The page switch "Everyday" plays the flow.
- Call bar (older version, replaced by the correction above): always the last three LINES of the transcript, user and assistant, not messages; a long answer may fill two or three. Fixed height 74 px, newest line at the bottom and never cut off, older lines lighter, the user's picture or the OpenMates icon (19 px) in front. While someone speaks the text grows in place. Tap or swipe up opens the conversation. Before the first word: "Listening".
