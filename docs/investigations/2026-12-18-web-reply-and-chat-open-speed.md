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

Note: the dev probe created about 25 new chats on the Personal DevTest account.
