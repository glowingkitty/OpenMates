# Timeline interface: design, version 13 (24 Dec 2026)

Finished and approved by the owner on 24 December 2026. This folder holds only the approved version; older drawings are in the Git history.

## What is the reference
1. `prototype.html` is the reference for look, layout, wording and motion. Open it in a browser; the bar on top switches phone/laptop, day/morning/evening/night, light/dark, days/months. Rebuild it 1:1. Do not redesign, and do not copy the old screens.
2. `source/src.html` is the readable result (CSS, state, rendering, gestures) without inlined pictures. The parts it is built from are in `source/p11`, `source/p14` and `source/p16`; `REPO-NOTE.md` says how to build.
3. Pictures, phone unless the name starts with `L_`:
   - `screens/*.webp`: every state of the timeline. `source/p14/shots_all.py.txt` lists the state behind each picture (`PT.S`).
   - `screens/v13/`: full-screen results, steps, memories, settings, notifications, visuals (`source/p14/sh.py.txt`, `shv.py.txt`).
   - `screens/results/`: every kind of result (`source/p14/gal/`).
   - `screens/templates/`: the picture templates with real questions (`source/p16/`).
   - `screens/emails/`: the 16 emails (`source/p14/em/em.py.txt`).
   Use the same states for side-by-side comparison of the new app.
4. `concept.pdf` (103 pages) explains it. If PDF and prototype differ, the prototype wins. If a section further down differs from "Version 13", version 13 wins.
5. `website/` is the concept for landing page, news/press, blog. `landing.html` is the start page (links to it are written `index.html`). Imprint, terms and privacy get the same style with their current texts unchanged. One News link in the header, filters inside, press link at the top right, signup at the bottom, footer quiet, without underlines, with social links. It goes live only together with the new design. Not part of the first build.

The prototype is a sketch in code, not production code: global state, string templates, invented content. Take over CSS values, structure, timings and behaviour; write clean Svelte 5 components.

## Version 13: what holds everywhere
### A. Rules
1. One icon for projects: the layers (`G.al`). The folder is only for folders of files.
2. Main button: orange `#d2490c`, white text, always with an icon. Never black, never blue. If it leads to another page: arrow icon, and the text names the place ("Book on bahn.de"). No money or cart icon unless something is really bought there.
3. Icons wherever something has to be understood quickly: buttons, menus, download formats, "Show all", "Always use this".
4. One line of buttons in an opened result, always visible, never two lines: pen (left), main button (middle, only if there is one), chat (right). `.ga`.
5. The pen is one round button. A tap opens the row from the left (.3 s): text marker (only where there is text), red, blue, yellow, undo, X on the right. Main button and chat step aside, scrolling stops. X folds it back with the same movement. The marks go along with the next words. `penrow()`.
6. Yellow is the user's mark. Blue is the part OpenMates used for its answer.
7. Download: always top right, next to the three dots, on every result that is or has a file. Several formats: a small menu with icons (Word, PDF, text / Excel, CSV, PDF / PowerPoint, PDF). One format: saves at once, short note "Saved". Sharing is behind the three dots.
8. Everything in a list that can be tapped is a card of its own with an arrow (`.trl`, `.rws`).
9. Pictures at the top of results all have the same shape (ratio 1.6).
10. A card never grows and never gets buttons of its own. If input is needed, the card shows the question mark and a picture of what the question is about. Tap: full question view, answered there (or by voice in a call). Then the card's own picture comes straight back.


### B. One single result fills the screen (`.fullv`, field `fu` in `source/p14/gal/v.js`)
Document, PDF, table, slides, picture, design, video, diagram, mind map, circuit, 3D model, app, ZIP file. Title and size in the top bar.
- Documents: real text on full-width pages. Slides on the phone: one below the other; laptop: large slide with the strip below. Tables scroll both ways, headers stay. Video: controls across the full width, centred. App: runs over the whole screen, its files behind the code button bottom right. No preview possible: symbol, name, size.
- Edit: round button bottom right (documents, tables, slides, designs). Main button only for "Present", "Run it", "Open in the browser".
- Reading mode (`.imm`): scrolling down shrinks the top bar and hides the button line; a pill shows the page ("3 of 14"). Scrolling up a little brings all back.
- Context: when the user speaks or writes while looking at something, what is on the screen goes along: file, page, slide or cell range, and marks.
- Editing view: small format row, own cursor, OpenMates' cursor with its name, built on the live editing work. Live editing of email drafts comes later.
- Results with facts and text (flat, recipe, event, connection) keep the picture at the top and scroll.
- Places and events: own picture first (else a fitting symbol), then text, then map with address and travel time.


### C. Steps ("Used Travel, Weather and 4 more")
1. One step is one real skill call, or one thing the answer itself created (document, table, slides, code, diagram). A single lamp, flat or job is never a step: it is one result inside its search. No invented steps.
2. A search shows exactly the results the decision model kept, the same ones the answering model gets.
3. Created documents, tables and code leave the answer text. The answer stays short and points to them with the existing embed references; the last referenced one becomes the hero picture. While it is written the step says "Writing a document"; tapping it opens the normal full view, filling in live.
4. Plain sentences, not skill names: "Turned your recording into text", "Made a spoken recording", "Got the text of the video".
5. Memories and helper chats are steps too ("Remembered 2 things", "2 helper chats").
6. Previews: websites show their real preview image, else their favicon on a gradient in its colour. Videos: real 16:9 thumbnail, one below the other, upright ones in their own row, else the channel icon. No emoji tiles where a picture exists.
7. Travel: time badges with sun or moon (`departure_is_daytime`, `arrival_is_daytime`); the line between them has the colours of the sky during the trip (`skyg()`). Overnight and waiting times are said clearly (`legs()`).
8. Under every answer the first icon is the speaker: read aloud, becomes a small player. Web: server speech, costs credits. Apple app: local model.


### D. Memories
1. New memories are used automatically. Existing settings stay untouched. Only memories set to "Ask me" cause a question.
2. The card shows the titles only. Before the yes the model has only the titles; content stays on the device.
3. Full view: title, category, first two lines, "Show all", a switch for each, and "Always use this" (changes the setting for good). Button "Use these 2".
4. After the yes: own picture back, status line "Remembered 2 things". Test: exactly the memories left switched on reach the model, no others.
5. Learning: "Remember this?" with "Yes, remember it" / "Yes, but ask me each time" / "No, only this time".
6. Long titles shrink, then three dots; more than two: "+3 more". "What do you know about me?" gives a normal card.

### E. Picture templates: 33 (`source/p16/tpl.js`, data in `source/p16/ex.js`)
1. The decision model picks first the kind (7), then the template, at most 8 options per step. The answering model has no say in it and only fills in facts and colours.
2. True to scale: the model gives numbers, the code calculates every size. If one part is too small to see, the large one grows out of the picture; the small one is never drawn larger than it is.
3. Colours: optional hex fields `color`, `color2` (gradient), `accent`, and `color` per part. The code corrects the contrast (`paint()`, `clear()`). Fixed colours only for yes/no, for/against, day/night.
4. Missing or wrong data: "One fact". Never a broken picture, never only text. No template if a real photo, map, video or result answers better.
5. Words first, the picture 1 to 3 seconds later; its place stays free.
6. The source checks no input. Product code validates the data first and sets photo and credit itself, never from a model.

### F. Settings
"On its own" is a normal settings page (picture, icon rows with switches, "Never without your yes"), reached from Settings and from every "Prepared" card (`PG.own` in `source/p14/set.js`).

### G. Emails
`source/p14/em/em.py.txt` writes 16 emails (tables, inline styles). They replace the look of the templates in `backend/core/api/templates/email`; the mapping is on the last page of the chapter "Emails" in the PDF. Orange buttons with a small PNG icon and empty alt text. Legal sentences, deadlines and warnings stay complete. Nothing is sent to newsletter subscribers without the owner's explicit yes.

### H. Website
Unchanged, except that main buttons are orange with an icon, as in the app.

## Look
Font Lexend Deca. Tokens (light / dark) are at the top of `src.html`: --bg #fbfbfd/#111318, --card #fff/#1f232c, --ink #17191e/#f3f4f7, --mut #5a5f6a/#a9afbc, --line #dfe3ec/#2e3440, --btn #e6ebfb/#272f47, --bi #3753b4/#b1c3ff, needs-you #f08a3c, done #13734a on #dcf2e6. The microphone keeps the gradient #4867cd to #5a85eb; main buttons are orange (A2). Evening has its own set (`.dv.eve`).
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
- A tap on a card fills the screen with its picture, whatever it is made of (photo, stitch pattern, page, code, document, table); only the speech bubble there opens the chat, and one more tap on the picture opens the result with all it has (owner, 26 Dec). A card that shows only a message opens its chat.
- A picture in the person's own message is only the picture with round corners, however the message carries it (stored file, drawing as SVG code, older types); a tap opens it large. Never the preview of a file with an app symbol and buttons (owner, 26 Dec).
- See-through pictures stand on the light ground of a finished embroidery (`--ground`), in light and dark: in the message, on the card and large (owner, 26 Dec).
- The opened picture is always the full one, also when the card shows its small kept copy.
- A name never holds a placeholder such as "[Image]": without a name a chat is called by the words of its first message, and a message without words by what was sent ("Picture", "Recording", "File").
- Opened result: swipe to the next card. Buttons and pen: A4 and A5. Pens on every result that can be marked. Interactive results stay usable; an open pen row freezes them for drawing. No send button: the drawing goes with the next words or message. Drawing tools and chat button appear only while a result is open, never inside an open chat.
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

## Done means
- Side-by-side pictures of every state in `screens/` against the new app, phone and laptop, light and dark.
- Real test account with at least 200 chats; opening and scrolling measured in the browser and in the real iPhone app in the simulator.
- The current app is unchanged: its tests pass, no shared component altered without need.
- Marco sees previews of each step before anything goes further. Nothing on production without his OK. The iPhone fix and the 24 Dec release always come first.

## Settings (owner approved 24 Dec 2026)
- Source: `source/p14/set.css`, `set.js`, `set.html`. The profile button top right opens it through `sett()`.
- Names and numbers in the drawing (Sam, 2,480 and so on) are examples and are never shipped.
- The fonts Figtree and Atkinson are not embedded in the prototype; they fall back to the embedded Lexend.
- Strength of a model (owner, 26 Dec 2026): wherever a model is chosen, its logo carries the strength bars of the current app (the same component): in "Choose a model", with the flag of the country where the text is processed, on the button beside the field once a model is chosen, and above a default model in Settings / AI.
- A link of the documentation can bring the beginning of a message (owner, 26 Dec 2026): it stands in the field with the caret behind it; above it, in the quiet style of "Checking your message", "Finish the sentence, or tap the microphone and say it."
- Group "Together" (owner, 26 Dec 2026): teams, projects and shared chats. No row "Mates"; the drawing still shows one.
- Icons: every card title, list row, section heading and main button has its icon, in the whole new interface
- Quiet hours (owner, 24 Dec 2026) live at the top of the Settings page "Notifications": From and Until, the switch, the days, what may still reach you, then the two summaries, then the notification switches. The times are stored with the user's other settings, valid on all devices, in the user's time zone, also across midnight; they drive the evening view, the quiet hours part of the timeline and the night screen.

## Notifications (owner approved 24 Dec 2026, version 6)
- Source: `source/p14/nt.css` and `nt.js`. In the prototype: open Settings and wait three seconds.
- Same `notificationStore` as the current app (grouping, sounds, timers and security behaviour stay; the current app's own components are not changed). Only look and motion are new.
- Three forms: chat (hero picture, project icon and title, one line, round reply button; orange edge and the question when an answer is needed), one action (icon tile, title, one line, one button), small line (pill with icon and a few words).
- A deck, never a list: the newest in front and the only one that can be used, at most two edges looking out above it (10 px, 5.5 % smaller each), the number of all waiting ones top left from two on, a round X top right (28 px, touch 44 px) unless the store says it cannot be dismissed.
- Motion: slides in from above the top edge with a fade in .5 s, out upwards in .35 s; the front card follows finger or mouse, leaves beyond 46 px or a fast flick, else springs back; a drag is never a tap.
- Always centred at the top, at most 460 px, never over the call bar or bottom buttons. None for an open chat or a card visible on the timeline. In quiet hours only what the user allows. Texts only from data decrypted on the device. All texts in the drawing are examples.
- The permission banner for push, the input preview and the timeline's own toasts get the same style.

## Everyday answers and the call bar
- Call bar: one message at a time (profile picture or OpenMates icon in front), at most two text lines, in a small bar. No clock: the words use the full width up to the right edge (owner, 25 Dec 2026; the prototype and the pictures still show a time there). The conversation keeps "Call, 2 minutes" after the call. During a call the rainbow glow around the card in Now is the only sign of the current topic: no topic label, no choice to tap.
- Opened question: a normal chat with the person's message once. The large "Your question / Looking it up" card is only for the timeline.
- Rules for a picture: canvas 1000 x 625 (16:10), scaled to the card. The answer is the one huge thing (90 to 190 px). Smallest text 28 px, about 25 words at most. Font Lexend Deca. Colours from the subject, different each time; no boxes in boxes, no small grey text. Only looked-up or given facts; scales and sums are computed. A found photo names its source; a real photo, video, map or app result that answers better wins. Text alternative for screen readers. No outside requests from the HTML.
- Card flow: at once the question set large, title "Your question", line "Looking it up"; then the picture with a soft change, a short title, one line with a tick. Opened: the question as a bubble, the picture, one to three sentences, the source.

## Version 13 additions: message bubbles and private details (owner approved 24 Dec 2026)

Approved by the owner on 24 Dec 2026. These points replace older rules on the same subjects, including the notice above the field. Copy the code as drawn; do not reinterpret it. Where a drawing is missing, ask for one before building.

### Part 1: message bubbles

- 1.1 New chat on the timeline, from sending until the answer has its picture: the card's picture is the person's own message as a chat bubble (not large plain text, no heading "Your question"). Title: the short chat title as soon as it exists. Line below: dots plus "Looking it up" or what is really happening. When the picture arrives it replaces the bubble with the usual soft change, no jump in size.
- 1.2 A finished chat WITHOUT a picture of its own must never show the start of the ANSWER as if it were a message (today: "The capital of Germany is Berlin", "Many people did, and each of them built on others"). Until the visual for every answer is there: show the person's first message as the bubble.
- 1.3 Long messages: at most three lines, then dots. Never smaller type.
- 1.4 Existing chat that already has a picture: a new message is NOT shown on the card. The picture stays; only the line below changes ("Working on your reply").
- 1.5 Opened chat: the person's message is a bubble on the right with a tail at the bottom right. The ANSWER now has its own bubble on the left with a tail at the bottom left: picture at the top, then text, source, and the row of small actions, all inside. No "OpenMates" name, no icon, no face above it.
- 1.6 The tail is a real tail, not only a smaller corner. Same on phone, iPad and laptop; on wide screens the answer bubble is at most 660 px wide (long tables and code may use up to 760 px), the person's bubble at most 560 px. Dark mode: person's bubble #2b3a6b with light text, answer bubble = card colour, tails in the same colour as their bubble.


CSS as drawn (light):

```css
/* card picture while waiting */
.bubble-stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:flex-end;padding:16px 26px 16px 16px;background:#eef2fd;border-radius:inherit}
.bubble-me{position:relative;background:#d9e2fc;color:#17191e;border-radius:22px;padding:13px 17px;max-width:92%;font-size:16.5px;line-height:1.5;text-align:left;font-weight:400}
.bubble-me .clamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.bubble-me::after{content:"";position:absolute;right:-8px;bottom:0;width:26px;height:22px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 22'%3E%3Cpath d='M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z' fill='%23d9e2fc'/%3E%3C/svg%3E") no-repeat}
/* opened chat */
.bubble-answer{position:relative;background:#fff;border-radius:22px;padding:14px 14px 10px;margin:0 14px 0 8px;box-shadow:0 1px 0 #e3e6f0,0 4px 18px rgba(38,52,110,.09);display:flex;flex-direction:column;gap:12px}
.bubble-answer::before{content:"";position:absolute;left:-8px;bottom:0;width:26px;height:22px;transform:scaleX(-1);background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 22'%3E%3Cpath d='M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z' fill='%23ffffff'/%3E%3C/svg%3E") no-repeat}
.bubble-answer p{margin:0;font-size:17px;line-height:1.5}
.bubble-answer .picture{border-radius:16px;overflow:hidden;aspect-ratio:1.62}
.bubble-answer .source{color:#3450b8;font-size:14.5px;font-weight:500}
```


### Part 2: private details while typing

This replaces the box above the field completely.

- 2.1 No box, no buttons above the field, no "Keep all", no "Not sent yet: 2 more items found".
- 2.2 Found private details are marked softly inside the text field while typing. One quiet line under the text, above the buttons: shield icon plus "3 private details hidden from the AI" ("1 private detail hidden from the AI"). Nothing found: no line.
- 2.3 Send works at once, one tap. If the on-device check finds something only at the moment of sending, it is hidden, the message goes out, and the mark shows in the sent bubble. So nothing is hidden unseen, and nothing leaves the device in the clear: sending still waits for the finished check, exactly as today, and if the check cannot run, the existing behaviour stays. Do not loosen the check itself. The rule "send stops and needs a second tap" ends for the timeline only; the current app stays unchanged.
- 2.4 Tap a marked word: a small menu directly above the word, not covering it, with "Share this time" (eye icon) and "Never hide this name" (tick icon; "this address", "this number" to match). They are the existing "Keep this" and "Never flag this word". A marked word in an already sent bubble only shows that it was hidden.
- 2.5 The sent bubble keeps the soft marks.

CSS as drawn:

```css
.private{background:#ffe9a6;color:#2b2410;border-radius:7px;padding:1px 6px 2px;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.private.open{background:#ffd76a;box-shadow:0 0 0 2px #17191e}
.private-line{display:flex;align-items:center;gap:8px;font-size:14.5px;font-weight:500;color:var(--mut,#565b66);margin:8px 0 10px}
.private-line svg{color:#7a5a00} /* 19px shield: M12 3l7.5 3v5.5c0 4.500-3 8-7.500 9.500-4.500-1.500-7.500-5-7.500-9.500V6z */
.private-menu{position:absolute;z-index:60;background:var(--card);border-radius:22px;box-shadow:0 18px 50px rgba(20,28,60,.32);padding:7px;width:262px}
.private-menu>*{display:flex;gap:12px;align-items:center;padding:12px 13px;font-size:16px;font-weight:500}
.private-menu>*+*{border-top:1px solid var(--line)}
```


- 2.6 FAMOUS NAMES ARE NOT PRIVATE (his decision). "When was Albert Einstein born?" must mark nothing.
- The model (Redact) only knows its fixed labels and cannot be told this, so it is a step AFTER the model, in the shared Rust merge (web_pii.rs), with the TypeScript twin kept equal: a list of well-known people on the device, a few thousand names, looked up as a set. The text never leaves the device for this.
- List: public data with a free licence (Wikidata, CC0), people with articles in many languages, historical and living; first name plus surname, and single names only when unmistakable (Einstein, Mozart, Cleopatra). Leave out names that are also very common private names. Note source and licence in the repo.
- A listed name IS still marked when the message points to a private person: words such as "my", "our", "mein", "meine" with a relation (doctor, landlord, boss, neighbour, teacher, friend ...) next to it, or a phone number, email or street address in the same message. When in doubt: mark it.
- Only names are affected. Emails, numbers, addresses, keys and secrets are checked exactly as before. City names alone stay unmarked, as today.
- Put it behind the timeline first; the current app stays unchanged until Marco says otherwise.
- Tests, few and quick: Einstein question marks nothing; "my doctor Albert Einstein" marks the name; "Sabine Koch, 0151 2345678" marks both; a surname such as "Müller" alone stays marked; English and German.

## Version 13 additions: first steps, nothing running, "For you" (owner approved 24 Dec 2026)

The reference is `first-steps/index.html` in this folder, complete and runnable. Open it, tap a question and watch. `?t=4.1` freezes a moment (tap at 3.4 s, answer at 6.6 s), `?dark=1` is the night version. The scene, colours, TIME table and `seek()` are the design: rebuild them as Svelte components on the real timeline, take the SVG, times and curves as they are. The grey circles and the simple list in the file only stand in for the real top bar, bottom buttons and cards.

- The scene, colours, TIME table and seek() are the design. Rebuild them as Svelte components on the real timeline; take the SVG as it is, take times and curves as they are. The grey circles and the simple list in the file are only stand-ins for the real top bar, bottom buttons and cards.

### A. NEW ACCOUNT (no chats yet), also for visitors without an account

- A1. The moving picture fills the whole screen behind the top bar and the bottom buttons. Only the profile button is at the top; no "Now", no rail, no project names, no strip. "Ask me anything" / "Tap the button and talk, or type." Two first questions as buttons, side by side, never scrolling sideways.
- A2. It moves gently and without end: balloon, train, clouds, birds, sun. Transforms and opacity only, no layout work, paused when the tab is hidden. With "reduce motion" the picture stands still and the change is a simple fade.
- A3. Asking (tap, voice or typing, all the same): the question is sent at once through the normal send, with the normal checks. The picture shrinks into the picture of the first card in 0.95 s, the person's bubble appears on it, title and "Looking it up" below, the "For you" cards come in one after the other. When the real answer picture is ready it fades in over 0.6 s, never before 1.9 s after the tap. No jump: the picture ends exactly on the card's real picture area, measured at that moment.
- A4. If sending does not work: the picture stays full, the words are kept, the normal "Not sent yet" shows. Never an empty first card.
- A5. Laptop and iPad: same file, the scene is wider by itself.

### B. NOTHING IS RUNNING (chats exist)

- B1. There is no "Now" section at all. "Next" and "For you" move up. The text "Nothing is running here." goes.
- B2. "Now" exists only for what is running, needs input, or has just finished in this visit. A fresh answer stays large there until the person moves on (opens something else, asks something new, or comes back later). A new question brings the timeline to "Now" by itself, from wherever it was asked and however (tapped suggestion, typed, spoken, plus menu, link): the view glides there in half a second, with reduced motion it is there at once (owner, 26 Dec).

### C. "FOR YOU", always, directly below "Next"

- C1. Normal small timeline cards in the normal grid: two columns on the phone, four on a laptop. Never a row that scrolls sideways.
- C2. Ideas to ask: picture, then "Ask:" in blue and the question, at most two lines, 14.5 px on the phone. Tapping sends the question; the idea becomes a real chat card in "Now" and leaves "For you"; the next idea takes its place. Two taps must not send twice.
- C3. The ideas are the existing new chat suggestions of the app (services/startScreenSuggestions.ts, defaultNewChatSuggestions.ts), only shown in this form. Take questions that fit two lines (about 40 characters); longer ones are not shown here. Picture: one emoji that fits the question on a soft colour from the file; if there is none, the app's own icon in white on the app's colour.
- C4. Four ideas on the phone, up to eight on a laptop. Prepared things ("Prepared") stay in the same section and come first.

### D. ONE QUICK QUESTION, "What do you like?"

- D1. Later, not on the first screen: after the second finished chat or on the next visit, once. A normal card with the question mark and "One quick question"; its picture shows the six topics. It can be ignored, blocks nothing and disappears after a week or after "Skip"; then never again.
- D2. Tapped: full view with six tiles, several can be chosen: Cooking, Trips, Learning, Work, Making things, Everyday life. Orange button "Show me ideas" with a tick, "Skip" beside it. Speaking works too.
- D3. The answer only decides which ideas "For you" shows. Use the existing interest tags (demo_chats/interestTags.ts, guestSmartSelection.ts); stored like other settings, encrypted, changeable in Settings.
- D4. Colours of the tiles: #ffd9cc, #d3ecd9, #cfd8fb, #e4e0d3, #f6d3e6, #fbe6b0. Emoji: 🍳 🧳 📚 💼 🎨 🏠.

### Order

1. B1 and B2 (small, visible every day). 2. C. 3. A with the full animation: M is the right one for it, after the opening of cards is smooth. 4. D last.

The short list and the message bubbles stay first. No change to the current app, all texts through the normal translations, production untouched.


### How it counts as done

For A, send a real screen recording from dev (phone and laptop) plus pictures at 0.4, 4.1, 4.4, 5.5 and 8.6 s next to the same moments of the reference file (?t=...). The owner compares them. "The tests are green" is not enough here. If something cannot be built like the file, ask before changing the look.

## Version 13 additions: answers to open cases (owner approved 24 Dec 2026)

- Opened chat: the picture fills the answer bubble; the bubble is at most 660 px wide on iPad and laptop, so the picture stays close to the size of the "Now" card. Long tables and code may use up to 760 px. The step list sits between picture and words, inside the bubble. The small actions stand only under the newest answer, inside its bubble.
- An answer of plain words has no picture place above it. Dark mode has no bubble shadow.
- Card title: the title line stays empty, with its height kept, until the short title exists.
- Bubble on the small list card (165 x 103). Stage: `padding: 9px 16px 9px 9px`, radius 18, `#eef2fd`, bubble right-aligned and vertically centred. Bubble: `13.5px/1.35`, `padding: 8px 11px`, radius 15, `max-width: 100%`, three lines then dots. Tail: the same 26 x 22 shape with `transform: scale(.62); transform-origin: 100% 100%; right: -5px; bottom: 0`. Dark colours as for the large bubble.
- Rail (50 x 32) for a chat without a picture: no words, only the filled speech bubble icon, 19 px, `#5a7be0` on `#eef2fd` (dark `#9fb3ff` on `#262d47`): `<path d="M4 5h16v11h-9l-4 4v-4H4z" fill="currentColor"/>`.
- Finished answer while the morning or evening summary has the large place: the summary keeps its place. The answer stands as the small card directly above it, where a running chat stands, with a tick. The heading is "Just finished" when only finished ones are there, "Running" as soon as one is running. "Stays large" applies outside these hours.
- "Moves on" means: the person opens another card or summary, goes to another page, asks something new, reloads, or comes back after 30 minutes away. Opening the answer itself is not moving on. The small "Now" jump button stays.
- Result detail line on the phone: two rows, so the price is never cut. Below 700 px width the 14 px line under a result in the step list wraps once (line height 1.3) and the row keeps its 68 px; on wider screens it stays one row.
