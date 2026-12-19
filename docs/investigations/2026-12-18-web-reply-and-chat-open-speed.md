# Web reply start and chat open speed (TASK-9482, 18 Dec 2026)

Goal: first visible reply word about as fast as ChatGPT/Claude (~1 s) and
instant chat opening on the web app.

## How it was measured

`frontend/apps/web_app/tests/web-speed-probe.spec.ts` drives the real web app
with Playwright on E2B: 20 short messages (new chats) and 10 openings of
existing chats per run. Times are from the Send/open click, read from the
WebSocket frames and the rendered DOM. Production used a labelled throwaway
account (deleted afterwards); dev used the Personal DevTest account. Server
phases come from the per-turn Redis timeline (`turn_timeline:v1:*`).
Samples where the memory permission prompt appeared are excluded.

## Results (medians)

| | Prod (old) | Dev before | Dev after 6d23a5c | Dev after c0bd467 |
|---|---|---|---|---|
| Typing indicator | 4337 ms | 2756 ms | 3065 ms | **2336 ms** |
| First reply chunk received | 8021 ms | 5406 ms | 6108 ms | **5171 ms** |
| First visible word | 8890 ms | 5556 ms | 6817 ms | **5346 ms** |
| Open chat → text readable | 1529 ms | 764 ms | 512 ms | **522 ms** |

First visible word p10/p90 on dev now: 4970 / 13501 ms. The long tail is
prompts that run skills (event search): 12-22 s. Opening chats with many embeds
takes 1.4-3.4 s; one open in the first dev run showed no text before timeout.

## What eats the time (dev, after c0bd467)

Client, from the click:
- Privacy scan before the message leaves: 0.35-0.55 s. The probe inserts the
  text and clicks at once; a person typing normally gets this from the
  typing-time scan. Owned by the privacy protection work (TASK-3289).
- `GET /v1/projects` at send time gated the routing context: 1.3-2.3 s before
  c0bd467 (one key-wrapper query per Project). Routing context now reaches the
  server at ~0.54 s instead of ~1.5 s.

Server, ms after the server receives the message:

| Step | Start → end | Cost |
|---|---|---|
| Admission transaction | 5 → 194 | ~190 |
| Encrypt + cache user message, dispatch | 194 → 350 | ~155 |
| Stage-one task waits for client routing context | 364 → 749 | ~385 |
| Stage-one Project routing model call | ~850 → ~1450 | ~600 |
| Hand-off to main task, claim, setup, summary write | ~1600 → 2173 | ~570 |
| Focus catalogue, fresh Project read | 2173 → 2465 | ~290 |
| Decision model call (skills, safety, model) | 2466 → 2877 | ~410 |
| Main setup to model request | 2912 → 3137 | ~225 |
| Main model first token | 3137 → 4507 | ~1370 |

Three model calls run one after another before the first token (~2.4 s), plus
~2 s of reads and task hops between them.

## Fixes shipped to dev

- 6d23a5c: history decrypted in one batch, app catalogue loaded during
  stage one, summary write no longer delays preprocessing, streak reset and
  chat classification run together. Server time to the model request fell
  from ~3.8 s to ~3.1 s.
- c0bd467: the Project list reads every Project's key wrappers in one
  owner-scoped batch instead of one query per Project. Same order, same
  50-row cap, and a failed read fails the whole list.
- Chat open: 1529 ms (prod) → 522 ms (dev); most of that came from work
  already on dev, not from these commits.

No encryption, privacy or permission check was removed or weakened.

## What is left to reach ~1 s

1. Overlap the decision model call with the Project routing call, or merge
   them, for turns where routing finds no Project. Saves ~0.4-0.6 s.
2. Run the main-task setup in the stage-one worker instead of a second Celery
   task. Saves ~0.4-0.6 s.
3. A faster first token from the main model, or a model routed only for the
   first reply turn. Mercury 3 time to first token is ~1.4 s.
4. Admission transaction (~0.2 s) belongs to the Rust data layer work
   (TASK-5733).
5. Chats with many embeds still open slowly; they must stay without embed
   pop-in.

Even with 1-3 done the first word lands around 2.5-3 s. ~1 s needs the main
answer to start before routing has finished, which changes how safety and
skill decisions gate the answer.

## Round two (owner order, 18 Dec evening)

The owner kept the order "preprocessing first, then the main reply" and asked
for four steps, measured after each (dev, 20 sends / 10 opens, medians):

| | Dev before | After c0bd467 | Step 1 (1d2a05d) | Step 2a (af48e7c) |
|---|---|---|---|---|
| Typing indicator | 2756 ms | 2336 ms | 2180 ms | **1789 ms** |
| First reply chunk received | 5406 ms | 5171 ms | 4280 ms | **3607 ms** |
| First visible word | 5556 ms | 5346 ms | 4479 ms | **3759 ms** |
| Open chat → text readable | 764 ms | 522 ms | 535 ms | **483 ms** |

- Step 1, 1d2a05d: a chat turn runs preprocessing and the main model in one
  worker task, like a voice call turn. No hand-off to a second task and no
  second load of the turn's data.
- Step 2a, af48e7c: timing marks (5fbd62d) showed each decision call spent
  more time preparing than waiting on the decision service. Stage one took
  ~610 ms for a ~290 ms request; stage two ~390 ms for a ~220 ms request.
  Packing re-tokenized every growing prefix of the question set. Now a set
  that fits is checked once, one token-count cache spans each decision, and
  each turn opens one keep-alive connection to the decision service while its
  context loads (no user content). Stage one fell to ~300 ms, stage two to
  ~257 ms, and the server reached "model selected" at 1467 ms instead of
  1993 ms.
- Step 2, merging the two decision calls: not done. Stage two asks only about
  the skills of the apps stage one shortlisted. Private Project, Rule and
  memory catalogues enter only after stage one has authorized the Project.
  One merged call would have to send those catalogues before authorization.
  The remaining gap between the calls is ~110 ms.

Server now, ms after the server receives the admit frame: admitted 153,
worker started 368, routing context in 595, stage one 706 → 1007, stage two
1210 → 1467, model request 1679, first chunk 2887 (Mercury 3 first token
~1.2 s).

Browser side (from click): admit frame leaves at ~490 ms (privacy scan, local
store), admission ack arrives at ~830 ms, routing context leaves at ~890 ms,
details context at ~1400 ms. The browser's API requests take 300-650 ms each,
while the server spans are 20-200 ms. The rest is network and browser queueing
between the E2B browser and the dev server. Production users close to the
server see less of it.

### Step 4: privacy scan at send

The first message frame carries the redacted text, so it cannot leave before
the scan ends without sending unredacted content. Only ~70 ms of other
preparation could overlap the scan.

- Paste and click at once (the default probe): the scan holds the send ~260 ms.
- Typed (new probe mode `WEB_SPEED_TYPE_DELAY_MS=40`,
  `WEB_SPEED_PAUSE_BEFORE_SEND_MS=300`): the typing-time scan is reused, and
  the send-time scan takes ~26 ms.

Two regressions appeared on dev late on 18 Dec, both reported to their owners:

1. The privacy change 28795cb (TASK-3289) runs a check before every send
   that waits for the preview scan and then scans the text twice more:
   ~390 ms from click to send start, against 4 ms before.
2. The Rust data layer switch (TASK-5733): the worker's first chat read of
   every turn fails with a `RuntimeError` (pooled client bound to the previous
   task's closed event loop) and retries after a 1 s sleep. Worker start went
   from ~370 ms to ~1380 ms after queueing.

With both, the typed run measured 4979 ms to the first visible word. Without
them the same code measured 3759 ms (paste mode).

Note: the dev probe created about 85 new chats on the Personal DevTest account.

## Re-measured after both regression fixes (19 Dec)

Dev with a60be92 (data layer: one HTTP client per event loop) and f593de8
(privacy: one send-time scan). Medians of the sends that use no skill (15 to 16
of 20). One of the four probe prompts runs a skill, so its first chunk is the skill call
and its text follows 7 to 15 s later. Those sends are left out here on both
sides, because the all-sends median mixes the two kinds.

| ms after click | Before (17 Dec) | af48e7c | Now, paste | Now, typed |
|---|---|---|---|---|
| send start | ~4 | 4 | 277 | 213 |
| message frame leaves | ~490 | 515 | 687 | 537 |
| reply typing started | 2756* | 1808 | 2035 | 1978 |
| first chunk | 5406* | 3520 | 3924 | 3810 |
| first visible word | 5556* | 3649 | 4106 | 3988 |
| open chat to readable | 764 | 483 | 460 | – |

\* all 20 sends; the 17 Dec run had the same prompt mix.

What changed since af48e7c:
- The privacy check before send still costs ~210 to 270 ms. Typed text does
  not reuse the scan made while typing, and pasted text is scanned twice.
  Reported to the privacy chat (TASK-3289) with the numbers.
- The worker start is back at ~400 ms after admission (it was 1377 ms
  during the data-layer regression).

Server split now (ms after admission, server clock):

| Step | ms |
|---|---|
| Routing context arrives from the browser | ~550 to 616 |
| Stage 1 decision call | 737 → 1087 |
| Small reads (Project, related chats, details) | 1087 → 1356 |
| Stage 2 decision call | 1359 → 1617 |
| Main setup (memories, references, embeds) | 1655 → 1897 |
| Model to first token (Mercury 3) | ~1200 |

Where the rest of the time goes, and what would remove it:
1. Model to first token, ~1.2 s. Only a faster first-token model, or starting
   the reply before preprocessing ends, removes it. The owner ruled the second
   out for now.
2. Two decision calls, ~600 ms. They cannot be merged without sending private
   Project catalogues before Stage 1 has authorized the Project.
3. Browser to server round trips before preprocessing, ~550 ms from E2B.
   The browser sends the routing context only after the server confirms the
   message. Focused Project turns already skip this wait: their context travels
   inside the admit frame (`chat_turn_admit_inline_context_v1`). Extending that
   to ordinary turns would save one round trip (~350 ms from E2B, less for
   users near the server). It is a client-core (Rust) and server change.
4. Privacy check at send, ~210 to 270 ms, which the privacy chat can bring
   down to ~30 ms.
5. Many small server steps, ~500 ms in all, each 30 to 90 ms.

Against the owner's goal (halve 5556 ms, about 2.8 s), the first visible word
is now about 4.0 s. Items 3 and 4 would bring it to about 3.4 s. Reaching
2.8 s also needs item 1.

## Round three: rebuild step 1 (19 Dec, 884c12b)

Step 1 of the owner's rebuild brief ships independent server reads side by
side: API admission (Redis pipelines), worker start, preprocessing and the
main setup. Same models, same order, same checks. Probe as before, Personal
DevTest on dev, Playwright on E2B. Main model chosen with an @-mention:
Claude Haiku 5.5 (20 sends) and Claude Sonnet 5.5 (12 sends).

| ms after click (median, all sends) | Haiku before | Haiku after | Sonnet after |
|---|---|---|---|
| message frame leaves | 712 | 712 | 712 |
| reply typing started | 2093 | 6629 | 2167 |
| first chunk | 4714 | 8063 | 4671 |
| first visible word | 8239 | 9967 | 5482 |
| sends held 5 s by a draft save | 5 of 20 | 12 of 20 | 0 of 12 |

Server, ms after the admit frame arrives (19 turns, server clock):

| Step | Before | After |
|---|---|---|
| Worker reaches the main model call | 2044 | 2022 |
| of which decision calls (model time) | ~600 | ~630 |
| First chunk from the model | 3350 | 3948 (Sonnet, larger prompt) |

The server gain from step 1 is small (~20 to 260 ms per turn). Most of the
turn's server time is waiting, not reading.

### The 5 s hold at Send (new root cause)

In the sends that wait, the browser holds the send for exactly 5 s in
`waitForDraftSaveIdle` (`DRAFT_SAVE_IDLE_TIMEOUT_MS`). The draft save that
starts 1.2 s after the last keystroke cannot borrow the Rust client core: the
core is still busy with the previous reply's embed recovery (`store_embed`,
recovery output acks, each embed fetched twice, about 4 s). The borrow times
out after 3 s, the save retries, and the send waits out its limit. Whether a
send is hit depends on how long the user pauses before Send, so the count
varies from run to run (0 to 12 of 20). Handed to the client core as
TASK-1979.

### Item 4: text 7 to 15 s after the first chunk

Every fourth probe prompt runs `events.search`. Logged for one Sonnet turn:

| Step | ms |
|---|---|
| Tool call streamed, skill dispatched | 0 |
| `events.search` returns (the provider failed: 0 of 1 requests) | 1350 |
| Skill result to second model call | 690 |
| Second model call to first token (17 k cached, 22.7 k new tokens) | 5220 |

So the gap is the provider plus a slow second model call, not a hidden queue.
The system prompt is cached only up to its shared rules (25 k characters).
The rest (41 to 64 k characters, ~10 to 16 k tokens) starts with the clock
and changes every turn, so the first call of each turn processes it uncached
and a tool turn's second call writes it again.

### Memory (`docker stats`, dev)

| Container | Before | After |
|---|---|---|
| api | 635 MiB | 576 MiB |
| interactive worker | 781 MiB | 628 MiB |
| background worker | 446 MiB | 618 MiB |
| heavy worker | 270 MiB | 275 MiB |
| user-work worker | 254 MiB | 263 MiB |

Step 1 adds no long-lived state. The readings follow a restart, so the
differences are restart and load noise, not a change.

### Where the remaining non-model time goes (Sonnet, no draft hold)

| Part | ms |
|---|---|
| Browser: click to admit frame (privacy check, local store 150, active chat, credentials) | ~710 |
| Network round trip E2B to dev, per frame | ~240 |
| Admission (atomic preflight 130, message receive and dispatch 220) | ~380 |
| Queue hop and claim | ~160 |
| Waiting for the browser's routing context (sealed, polled every 50 ms, opened) | ~150 |
| Credit check | ~100 |
| Small preprocessing reads and joins | ~250 |
| Main setup before the model call | ~330 |
| First chunk to visible word in the browser | ~150 to 250 |

Next steps, in order of saving:
1. TASK-1979: no send waits behind earlier-reply work in the core (up to 5 s).
2. Routing and details context inside the admit frame for every turn (today
   only for focused Project turns): removes a round trip, the poll and two
   seal and open steps (~400 ms from E2B).
3. Cache the stable part of the dynamic system prompt (move the clock after
   it): cuts model time to first token, mainly on tool turns.
4. One warm per-chat worker session instead of the queue hop, claim and
   repeated setup reads (~500 ms), with idle expiry and a per-server cap.
5. Credit check beside the routing wait, and the main setup's remaining
   serial reads (~300 ms).
