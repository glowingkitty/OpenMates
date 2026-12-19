# Why the Apple app is slow and not at web parity

Report for discussion, 19 December 2026 (TASK-9534). Read-only investigation:
code, plans, git history, the TestFlight build queue and the findings of the
hang work (TASK-368). No builds or tests were run for it. "Measured" means read
from code, logs or scripts; "inferred" means a conclusion not yet confirmed on
the phone.

## Executive summary

1. **The app is a second, hand-written copy of the web app, and the copy cannot
   keep up.** The Apple app is about 252,000 lines of Swift in 676 files. The
   web app it has to match has 529 Svelte components (355 of them embed
   components) and changes every day. Parity is a moving target that a manual
   port never reaches: 51 Apple plans exist, none is complete.
2. **The "render the web components in the app" decision was built, but only for
   part of the chat, and it is switched off on the phone.** The shared web card
   renderer has been in the app since 6 December. It is on only in debug builds
   or when the app talks to the dev server. A TestFlight build on the production
   server shows the old native cards. Even when on, it draws only some card
   types (code, diff, folder, search, events, app skills) as snapshot pictures
   inside the native chat. Images and generated media are not part of it.
3. **The hangs come from the native shell, not from the cards.** The chat list,
   start screen, chat view and their state live in two very large Swift files
   that do their work on the main thread. Web cards do not touch that. We still
   have no call stack for any hang: build 113 sent four hangs (0.97 s, 0.61 s,
   0.28 s, 0.28 s) without stacks because of a parsing bug. The fix is on dev
   but in no build.
4. **Fixes did not reach the phone, and proof never came from the phone.**
   Build 114 was made from a commit of 18 December 19:38 UTC. Five later Apple
   fixes (among them the start screen with ten chats and Daily Inspirations) are
   not in it. Every build since has failed because the build Mac is unreachable.
   Of 160 build requests in the queue, 89 failed. "Done" for Apple work has
   meant green tests on an iPad simulator with sample data, never the iPhone
   with the real account.
5. **Recommendation: stop porting. Make the web app the app's user interface
   inside a native shell**, and keep native code only for what the web cannot
   do (push, Share extension, Watch, Siri, widgets, Keychain). This gives full
   parity by construction and the web app's speed, and it is the only option
   with a realistic chance of a usable iPhone app around 27 December. The first
   step is a one to two day spike on the real iPhone that proves or disproves
   it before anything else is built.

## 1. Architecture: plan and reality

### What runs on the phone today

| Part | How it is built in build 114 |
| --- | --- |
| Start screen, chat list, sidebar, settings | Native SwiftUI |
| Chat transcript, bubbles, text, tables | Native SwiftUI |
| Composer | Native (TextKit) |
| Embed cards | Native SwiftUI, about 100 hand-written renderers; unknown types get a generic card |
| Embed cards via web components | In the binary, switched off on the production server |
| Diagrams, SVG plots, document canvas | Small web views, always on |
| Sync, keys, decryption, cache | Mix of Swift and the shared Rust core, see below |

### The web card renderer

- Decision (owner, 5 December): one renderer for message cards, because the
  native rebuilds drifted from web. Built and merged on 6 December (commit
  `2c85b25df2`), described in `docs/architecture/apple/web-card-renderer.md`.
- The switch: `WebCardFeature.isEnabled`
  (`apple/OpenMates/Sources/Features/Embeds/WebCards/WebCardModels.swift:22`)
  is true in debug builds, and in release builds only when the selected server
  is the dev server. Release builds default to the production server
  (`ServerConfiguration.swift:216`). The document says it stays off in
  production "until the iPad numbers are green". Those numbers were never
  taken, and the work behind it (TASK-3810) has been parked since about
  8 December. Nobody flipped the switch. Inferred: Marco's build 114 runs
  against production, so he sees none of it.
- Scope: it covers inline cards for code, diff, Project folder, search and
  event groups, app-skill cards and focus activation. The web view renders a
  card off screen and the native chat shows a snapshot picture of it. Uploaded
  images and generated media are not in its list, and its security policy
  allows no network access for the web side, so encrypted images cannot load
  there without extra native work (inferred from the policy in the document).
- Fallback: when the web card is off, fails or comes back empty, the app
  silently draws the native card. A failure is therefore invisible in tests
  and to us.
- The web fullscreen view is off everywhere except tests, waiting for approval.

So the answer to "didn't we move to web components?" is: yes for a slice, as a
flagged experiment that keeps the full native path alive beside it. The chat
itself, the start screen, the composer and everything else stayed a native
port. It adds a third rendering path instead of replacing one.

### Changes of direction

- Composer: a web view composer was added on 9 July and replaced by a native
  one on 10 July. Three composer plans exist.
- Cards: native by rule ("SwiftUI-first"), then web cards by decision on
  5 December, with both rules still in the repository
  (`.claude/rules/apple-ui.md` and `apple/CLAUDE.md`).
- Plans: `apple-embed-rendering-parity` (native, implementing),
  `apple-native-chat-transcript` (native, approved), `apple-ui-parity-program`
  (hybrid, implementing). Of 51 Apple plans, 31 are implementing, 14 verified,
  6 approved, 0 complete.

### Shared Rust core on Apple

Measured from `docs/migration/rust/capabilities.yml`: of 21 capabilities, none
is finished on Apple (old Swift code deleted). 8 are still Swift only, 11 run
the Rust core beside the old Swift code, 2 stay in the shell by design. On web,
8 are finished. The Apple app therefore carries two data layers for most of
what it does, which costs speed, memory and clarity about which one a bug is in.

## 2. Parity: the gaps and their causes

### What Marco saw in build 114

| What he saw | Cause | State |
| --- | --- | --- |
| "generated_image via Recraft" shows a text-file card with the word "generated_image" | Measured. The native app has no case for the embed type `generated_image`. It falls to the generic card, which shows a text icon and the type name (`EmbedContentView.swift:404`, `MiscRenderers.swift:2084`). The native image-generation renderer exists but is only reached for another type name. The same gap applies to generated audio, video, music and 3D models. | Not fixed |
| Uploaded image stays an empty grey card | Code path measured, trigger inferred. The grey card is the loading or "data missing" state of the native image renderer (`ImageEmbedRenderer.swift:311`, `MediaRenderers.swift:720`). It stays grey when the embed record is not decrypted yet, or when the storage address or key field is missing in the form the app expects. No error is shown in that state. Needs one look at the real record on the phone. | Not fixed, cause not confirmed |
| Embeds do not look like web | Measured. 15 of the 57 embed type names the server sends have no native mapping (generated media, authored results, TV, templates, job results, HTML diagrams and others). The rest are hand-written lookalikes. The web cards that would fix part of this are switched off. | Not fixed |
| Floating buttons overlap the chat text | Inferred. Both clients float these buttons over the chat by design. On the iPhone the row has four to five buttons with no fade or inset under it (`ChatView.swift:1745`), so it sits on the text. Needs a side-by-side screenshot at phone width. | Not fixed |
| Start screen shows 3 chats and no Daily Inspirations | Measured. The start row only saw the first ten chats and filtered most away; inspirations needed six chat records and got Project records instead. | Fixed on dev (`00e8f310e7`, 18 December 21:30 UTC), not in any build |

### How large the gap is

- Feature overview for Apple (`feature_overview.py gaps --surface apple`,
  results from mid November, so somewhat stale): 164 feature rows are not done
  on Apple.
- Examples of tests passing on Apple: Images 1 of 31, Audio 0 of 26, Videos 3
  of 27, Message input 13 of 27, Chats 14 of 36, Projects 17 of 88, Billing 6
  of 34, App skill execution 3 of 27, Code 9 of 40, Design 1 of 26.
- The October audit already counted 500 required Apple checks with 294 having
  no Apple test at all.

### Why parity is this hard

1. **Architecture.** Every web component has to be rebuilt by hand in another
   language, and rebuilt again each time web changes. Web had about 3,600
   commits in the last twelve weeks; Apple had 189. The gap grows by default.
2. **Silent fallbacks.** An unknown embed type draws a harmless-looking generic
   card, a missing image draws a grey box, a failed web card draws the native
   card. Nothing fails loudly, so tests and agents report success.
3. **Tests check sample data.** Apple tests use fixtures built by the same
   agent that wrote the renderer. The real server sends `generated_image`; the
   fixtures use the name the renderer already knows.
4. **Many chats in parallel.** Dozens of plans and chats each own a slice.
   Nobody owns "the app as Marco uses it". Recent history has 38 Apple commits
   that restore or redo something.

## 3. Performance: what causes the hangs

### Measured

- Build 113 sent four hangs from Marco's iPhone: 970 ms, 613 ms, 284 ms and
  283 ms. All four arrived without call stacks, because the report parser only
  read one of the two formats Apple sends. Fixed on dev in `3ad4cc8c5a`, which
  also resends reports that were lost. No hang data from build 114 was found.
- The startup timing pilot defines 24 steps, but no stored numbers were found
  in the plans or notes for phone, simulator or web. There is no baseline to
  compare against.
- 23 Apple commits in the last eight weeks were hang or speed fixes. Most were
  proven on the simulator with CI budgets. A real-device hang test exists
  (`b88fbe3681`, fails on any hang over 250 ms in five minutes) but no record
  shows it passing on a phone. The device queue reported "found 0" connected
  iPhones on 18 December.

So the honest statement is: the culprits below are suspects from reading the
code. The first build with call stacks will confirm or replace them. TASK-368
owns that and is waiting for the build Mac.

### Suspects, in order (all main thread, paths under `apple/OpenMates/Sources/`)

1. **`App/MainAppView.swift`, 13,138 lines.** The start screen and sidebar
   lists are computed again on every redraw: they re-filter all chats, rebuild
   sets from every Project and look up groups per chat (lines 492 to 530). This
   runs when returning to the start screen and while the sidebar is visible.
2. **Chat switch.** `selectedChatDidChange` (line 1824) runs several steps on
   the main thread at every switch and starts a metadata decryption task that
   stays on the main thread (line 7311).
3. **`Core/CoreBridge/CoreChatList.swift`.** One object with seven published
   values feeds the whole shell. Every chat list update from the core is
   decoded and mapped on the main thread (line 243) and redraws everything that
   watches it. Startup sync is started from the main thread (lines 292, 347).
4. **`Features/Chat/ViewModels/ChatViewModel.swift`, 7,609 lines.** One object
   with 29 published values. Opening a chat resets about twelve of them one by
   one, and each change redraws the whole transcript.
5. **`Core/Persistence/OfflineStore.swift`.** Database reads without a limit
   that run on the caller's thread (lines 868 to 925), and a blocking wait for
   pending embed writes in five places (line 535 and others). If any of these
   is reached from the main thread, the app freezes until the queue drains.
6. **Markdown.** Messages are parsed when a chat opens
   (`RichMarkdownRenderer.swift:687`); a long chat can parse every visible
   message on the main thread.
7. **Two data layers at once** (section 1): Swift stores and Rust core both run
   during startup sync.

The common pattern: very large view and state files where any change redraws
most of the screen, and data work that starts on the main thread. This is a
structural property of the native shell, which is why single fixes have not
changed how the app feels.

## 4. Process: why weeks of fixes did not show up

1. **The fixes are not in the build.** Build 114 is commit `6162f142aa`
   (18 December 19:38 UTC). Not in it: start screen fix, hang stacks, push
   notification titles, privacy protection changes. Later builds failed at
   23:31, 23:32 and 00:50 because the build Mac did not answer.
2. **The build pipeline is unreliable.** Queue totals: 160 requests, 65 done,
   89 failed, 6 superseded. Causes: Mac unreachable, disk space under the
   limit, device scope checks failing. No build at all from 15 to 18 December.
   Only builds 108, 109, 110, 113 and 114 were uploaded in the last week.
3. **Features that are present but switched off.** Web cards (dev server
   only), web fullscreen (tests only), startup and hang reporting (opt-in
   pilot). A commit can be "shipped" and change nothing on the phone.
4. **Proof comes from the wrong place.** Apple checks run on a simulator in
   CI, mostly iPad, against a test backend with sample data. Several tests skip
   on iPhone. There is no check on a physical iPhone, no check with a real
   account and real images, and no speed gate. A simulator on a fast Mac does
   not hang where a phone does.
5. **"Done" is defined per commit, not per experience.** Each chat proved its
   own change and closed its Task. Nothing measured "open the app, open three
   chats, go back" on the phone before and after.
6. **Failures were not escalated.** The build Mac going offline blocked every
   Apple release, and the coordination tool classified the message about it as
   routine housekeeping, so Marco was not told.

## 5. Options

Target: as fast as the web app and at full parity around 27 December (40C3),
and sustainable after.

| | (a) Keep porting natively | (b) Web components inside the native chat | (c) Web app in a native shell | (d) Hybrid: (c) now, native pieces only where they pay |
| --- | --- | --- | --- | --- |
| What it is | Today's path | Today's web cards, extended to all embeds or to the whole transcript | The app's main window is the web app in a web view; native handles push, share, Watch, Siri, Keychain | (c), plus selected native screens later if measured need |
| Effort to usable | Months, never finished | 2 to 4 weeks for all embeds, more for the transcript | About 1 week to a first build, 2 to 3 weeks to solid | Same as (c) first |
| Parity | Always behind | Embeds match; start screen, composer, settings, sharing still ported | Full, by construction; every web change arrives without Apple work | Full |
| Speed | Hangs remain until the shell is rewritten | Hangs remain (they are in the shell); snapshots add work | Same as the web app in Safari, which Marco already finds usable | Same as (c) |
| Risk | High: proven not to converge | Medium: three rendering paths, bridges for images | Medium: unknowns listed below, each testable in days | Medium |
| What is lost | Nothing new | Nothing new | Native scrolling and transitions, native text input; most of the 252k lines of Swift become unused | Same, recoverable piece by piece |
| What is gained | Native feel where it works | Embed parity | Parity, speed, one codebase, one test suite; Apple work shrinks to the shell | Same |

### Notes on (c)

- The web app already runs on the same engine on the same phone, with the same
  Rust core (compiled for the browser), local storage and encryption. Web view
  pages run at the same speed as Safari.
- It fits the "one core, thin shells" plan: the Apple shell would use the
  finished web binding of the core. The half-finished Apple binding work (11
  capabilities running twice) could stop, except what Watch and extensions
  need.
- Already in place: the app's entitlements list the web domains for passkeys
  and links, a service worker exists for the web app, and the app already
  bundles and serves web code locally for cards.
- Unknowns to test first, on the real iPhone:
  1. Login and passkeys inside the web view.
  2. The shared background worker and service worker inside a web view (may
     need the app-bound domain setting or a fallback worker).
  3. Storage that survives restarts and weeks without use.
  4. Keyboard, safe areas, file and camera upload, microphone for dictation and
     calls.
  5. Push: native registration, and a tap on a notification opening the right
     chat in the web view.
  6. Cold start time compared with Safari.
  7. App review: a web view app needs real native features to pass. Push, Share
     extension, Watch app, Siri and widgets cover that.
- UI approval: the web UI is already the approved look, so no new approval
  rounds per screen.

### Why not (b)

It fixes the cards and leaves everything Marco complained about besides cards:
hangs at start and on navigation, the start screen, the overlapping buttons,
the composer. It also keeps the native cards as fallback, so nothing gets
simpler.

## Recommendation

**Choose (d): the web app as the app's interface in a native shell, native only
where the web cannot do the job.**

1. **Today, independent of the decision:** bring the build Mac back and ship
   the next build. It contains the start screen fix and hang reports with call
   stacks. This needs Marco or someone with access to the Mac.
2. **Spike, 1 to 2 days:** a TestFlight build with a switch in settings
   ("Web interface") that opens the web app full screen in the web view. Test
   the seven unknowns above on Marco's iPhone with his real account. Success
   means: login works, the chat from his screenshots shows both images, start
   and chat switching feel like Safari.
3. **If the spike passes, by 27 December:** make the web interface the default,
   with native push and notification taps wired in. Keep the native interface
   as a fallback switch for one or two builds.
4. **January:** Share extension hand-off, offline behaviour, Siri and widgets
   on the new shell; Watch stays native. Then delete the native chat interface
   and close the 51 native parity plans.
5. **If the spike fails** on a point that cannot be solved in days: fall back
   to the smallest native fixes for 40C3 (map the generated media types, find
   the image loading cause on the phone, fix the hangs the call stacks name)
   and show the web app at the congress.

Process changes that apply to every option:

- **One owner for the iPhone experience**, one Task, instead of many parallel
  Apple chats.
- **Done means the phone:** a fixed script (start, open three chats, return to
  the start screen, open a chat with images) run on a physical iPhone with a
  real account, with hang and timing numbers before and after. No Discord "done"
  for Apple work without the build number that contains it.
- **No silent fallbacks:** an unknown embed type or an image that fails to load
  must show as an error in test builds and fail the test.
- **Build Mac health is an alert**, not housekeeping: when no build can be made
  for more than an hour, Marco hears about it.

## Open points for the discussion

1. Go or no-go for the spike in step 2.
2. Which server Marco's TestFlight app is signed in to (this decides whether he
   has ever seen the web cards).
3. Whether losing native scrolling and text input is acceptable in exchange for
   parity and speed.
4. Who brings the build Mac back, and whether it needs a more reliable setup.
