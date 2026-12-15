# Proposal: why warm Project edits are slow, and the architecture to fix it

Status: proposal for the owner, 8 Dec 2026. Planning only: no code was changed for it.
Task: TASK-7146. Earlier work: TASK-4218 (`docs/plans/fast-project-work/plan.yml`, AC-7 and AC-8).

## 1. Summary

A warm Project edit takes about 7.6 s on dev and about 9 s in CI until the change is saved, against a target of 1.5 s to the first visible change and 3 s to complete. The model accounts for about 1.4 s of that.

Three things cause the miss. Earlier work tuned steps inside this structure and did not change it.

1. **The model waits for a client → server → client → server handshake.** The edit goes out as `chat_turn_admit`. The browser then waits for the server's acknowledgement, and only then collects and sends the Project context in two more frames (`chat_turn_context_ready`, phases `routing` and `details`). The AI worker polls for those frames and does not start the safety decision or the model before the `details` frame has been handled. In CI the details frame is acknowledged a median 2.9 s after the click (p90 above 8 s).
2. **After the handshake the server still spends 3.7 s (dev) to 5.4 s (CI) to produce a 1.4 s model answer.** Each turn re-opens the session: a worker hand-off, a claim, about 1–2 s of setup reads, prompt assembly, then the model, then the apply and write.
3. **The fast path only exists for three sentence patterns.** The warm route is selected by regular expressions that require a named file and quoted new text. "Make the heading bold" does not match and takes the ordinary route with a routing queue, a second queue and both decision passes. The benchmark only sends sentences that match, so the published numbers describe the best case.

The owner's suspicion is confirmed in substance and corrected in one detail. The second message that holds the model is `chat_turn_context_ready`, not `encrypted_chat_metadata`. The encrypted storage copy does not gate the model; it does add load on the same socket and event loop (section 4).

The proposal is a long-lived edit session per focused Project chat, on both sides. The client prepares the edit while the user types and sends one frame. The server session keeps the verified rights, the decrypted context, the file and the cached prompt in memory and starts the model immediately. Safety, admission and storage run beside the stream and gate the write, as today. Expected result: first change at about 1.3–1.6 s and saved at about 3.0–3.5 s, in steps of roughly 19–25 working days in total for dev, plus 4–6 for production (section 7).

## 2. How this was investigated

- Code reading of the web send path, the Rust client core, the WebSocket handlers, the AI worker and the sandbox services. File and line references are from `dev` at `1de642fd67`.
- The three earlier chats (Codex 4b9e7844, Claude c6c5b663, Claude 32c45c84) were read for what was tried and measured.
- Timings: 132 warm edit samples from 36 stored CI runs of `frontend/apps/web_app/tests/real-inference-warm-project-edit.spec.ts` (5–6 Dec, Haiku direct, E2B sandbox), the dev benchmark of 12 samples from chat c6c5b663, and stage logs of single dev turns.
- Nothing was run for this proposal. No new measurement was taken.

Limits of the evidence:

- Browser and server clocks are not joined in one record. The per-segment numbers below combine browser marks (click-anchored) with server stage logs from other turns.
- The ordinary route with an active Project focus (the "make the heading bold" case) has no benchmark. Its cost is taken from the Codex chat's dev measurements (7–13 s) and from the code path.
- CI hosts vary by a factor of two between runs of the same commit.

## 3. The current flow, from the code

### 3.1 Is the owner's model of the design right?

| Owner's understanding | What the code does |
| --- | --- |
| The client sends the plaintext message inside TLS for immediate inference. | Correct. `chat_turn_admit` carries `inference_request.message.content` in plaintext after the on-device privacy scan has replaced personal data with placeholders (`sendersChatMessages.ts:1616`). |
| A separate client-side encrypted copy is sent for storage and never blocks inference. | Half correct. The encrypted user message travels **in the same frame** (`encrypted_user_message`, `encrypted_chat_key`) and the server commits it durably before it acknowledges. So storage of the user message is in the critical path by design, at a cost of about 0.3 s. A second encrypted package (`encrypted_chat_metadata`) is sent later, when the server reports `ai_typing_started`; it does not gate the model (`chatSyncServiceHandlersAI.ts:1385`, `websockets.py:5067`). |
| After the admission reply the browser sends a second message, and the model cannot start until it is acknowledged. | Correct, with a different frame. The second message is `chat_turn_context_ready`, sent twice (`routing`, then `details`) from the acknowledgement callback (`sendersChatMessages.ts:1624-1645`). The worker waits for `routing` at `ask_skill_task.py:3815` and for `details` at `preprocessor.py:3522`, polling Redis every 50 ms for up to 20 s (`client_context_continuation.py:21,394`). |
| Nobody documented why. | The reason is in the code comments and follows from the encryption model. Project Focus instructions, Project context documents, memories, task and plan references are stored client-encrypted; the server cannot read them at rest, so the client must decrypt and deliver them for each turn. They are sent after the acknowledgement because "a rejected frame cannot publish a phase" (`sendersChatMessages.ts:1622`): the server binds the context to a turn it has already committed. The rule protects correctness. It does not require the wait; section 6 keeps the binding and removes the wait. |

### 3.2 Client ↔ server messages for one send

| # | Direction | Frame | Contents | Why it exists | Blocks the model? |
| --- | --- | --- | --- | --- | --- |
| 1 | C→S | `set_active_chat` | chat id | Stream chunks for a new chat are not dropped | No |
| 2 | C→S | `chat_turn_admit` | Plaintext request (redacted text, history for saved chats, title, summary, active focus, model restrictions, `client_context_pending=true`), the client-encrypted user message and chat key, privacy receipt, expected message version, turn id. First Project message: `explicit_project_activation`. | One durable admission: commit the user message, check version, accept the turn | Yes, by design |
| 3 | S→C | `chat_turn_preflight_ack` | turn id, state, confirmed Project focus, inventory revision | Confirms the durable commit | The client waits for it before step 4 |
| 4 | C→S | `chat_turn_context_ready` phase `routing` | Candidate Projects | Lets the routing decision see Projects the server cannot list in plaintext | Yes |
| 5 | C→S | `chat_turn_context_ready` phase `details` | Tasks, plan, memory keys, `project_focus_documents`, `project_context_documents`, connected-account references | Client-decrypted private context for this turn | Yes |
| 6 | S→C | acknowledgement of each context frame | | | |
| 7 | S→C | `ai_task_initiated`, `ai_typing_started` | Task id, selected Mate, model | UI feedback | No |
| 8 | C→S | `encrypted_chat_metadata` | Client-encrypted user message again; for a new chat also title, icon, category | Long-term storage of what only the client can encrypt | No, but handled inline on the same socket |
| 9 | C→S | `delete_draft` | | Remove the server draft; deliberately held until the context frames are out | No |
| 10 | S→C | `ai_message_update` (repeated) | Cumulative answer text with the diff or code card | Streaming | |
| 11 | S↔C | `project_file_operation_*`, `embed_update`, `commit_embed_revision` and its result | Applied change, encrypted revision | The client encrypts and commits the new file revision | No; it is the save |
| 12 | S→C | final marker, suggestions, post-processing metadata | | | |
| 13 | C→S | encrypted assistant message and metadata | | Storage | No |

Fallback: when the server lacks the admission capability or the message is not eligible (code blocks, an embed, `@memory`, a table, Team chat, connected account, incognito), the client uses the older `chat_turn_preflight` → acknowledgement → `chat_message_added` sequence, which adds one more round trip (`sendersChatMessages.ts:1900-1915, 3502-3570`).

The Rust client core (CLI, SDK, Apple) is more sequential than the web path: it sends `personal_send_context_snapshot`, waits for its result, sends `chat_turn_admit`, waits for the acknowledgement, then sends both context frames (`packages/openmates-rust/src/client/send_prepared_turn.rs:26-163`, `send_project_binding.rs:43-95`). The web shell builds its frames in TypeScript today; the Rust core is only consulted for a few decisions.

### 3.3 Client work between click and the first frame

All sequential unless noted (`sendHandlers.ts:816+`, `sendersChatMessages.ts:1342-1620`):

1. Editor snapshot, optimistic message row.
2. Model selection.
3. Privacy scan of the text. Reused from the typing-time scan when the text is unchanged; otherwise run now (1.3 s median in the throttled dev test browser, up to 4.2 s).
4. Wait for the local database and for the draft save to go idle; write chat and message to IndexedDB.
5. Wait for the previous turn's admission and, unless a marker says it is settled, a server round trip to recover completed replies (`personalChatTurnBarrier.ts:85`).
6. Chat key, wrapped chat key and user profile (parallel).
7. Recovery key pair derivation and encrypted chat fields (parallel).
8. Project focus preparation: Project, encrypted settings, default focus.
9. Full read of the chat's messages for history; decrypt focus, phase state, title and summary one after another.
10. Memory metadata keys.
11. Journal commit in IndexedDB.
12. Chat key re-check, privacy receipt.
13. A dynamic import of the tracing module, awaited on every send, then `ws.send` (`websocketService.ts:1329`).

Measured click → frame on the wire: 0.6 s median in CI (0.4–1.8), 2.6 s median in the dev benchmark where the typing-time scan was not yet reused.

### 3.4 Server steps

Common front half, on the single API process and its one event loop (`backend/core/api/Dockerfile:70` starts uvicorn without workers):

1. The receive loop reads one frame at a time per socket and awaits its handler. A read-ahead of up to 64 frames lets context frames pass ordinary ones (`frame_read_ahead.py`).
2. Session refresh in Redis.
3. `chat_turn_admit`: privacy receipt authority check, envelope validation, active task hint, then the durable admission transaction and the acknowledgement (`chat_turn_admit_handler.py:132-309`).
4. `handle_message_received`, as a task when context is pending: vault key fetch, server-side encryption of the content for the cache, cache write, history and embed resolution, preferences, active Project context, message classification, outbox release (database call), in-process dispatch of the `ask` skill, outbox mark, `ai_task_initiated` (`message_received_handler.py:1503-3488`).

**First message of a chat** (Project picked by preprocessing or explicitly activated):

5. Explicit activation starts the sandbox warm-up as a background task.
6. First queue hop: `process_ai_stage_one_task` on the routing queue. Admission check, saved-turn preparation, configuration and secrets, wait for the `routing` context frame, credit check and Project validation in parallel, the compact routing decision (Jev stage 1), selected Mate published.
7. Second queue hop: the main `ask` task. Secrets, claim, user cache, summary and artifact reads, configuration, wait for the `details` frame, the detailed decision (Jev stage 2) with safety and model choice, billing preflight.
8. Main processing: focus authorization, Project sources, skills, references, task context, tool schemas, prompt assembly.
9. Model call with streaming. Tool or code-fence apply in the sandbox (cold start measured at 3.7 s on dev), write authorization, durable transaction, client publish, client commit.
10. Billing (HTTP call), chat metadata write, validation, final marker, post-processing with suggestions.

Measured: 12.9–23.0 s from click to the saved first file in CI.

**Warm follow-up edit** that matches the warm grammar (`project_edit_prefetch.py:46-59, 512-535`):

5. `try_warm_project_dispatch`: lease lookup, encrypted envelope to Redis, notify the warm worker, wait up to 2.0 s for its receipt; on decline or timeout fall back to the ordinary queue (`project_warm_turn_dispatch.py`).
6. Warm worker: load envelope, verify turn and admission are current, use cached rights when the rights epoch matches, otherwise read focus, consent and sources (`warm_project_turn.py:150-235`).
7. Claim, then the same task function as the ordinary route with the warm claim: secrets, execution state write, user cache, summary and artifact reads, configuration.
8. Start sandbox attach; wait for the `routing` frame; start the early file read.
9. Stage 1 skipped. Wait for the `details` frame. The previous turn's decision is reused to start, and this turn's own Jev and safety decision runs beside the model as a gate.
10. Main setup, prompt assembly (about 24,700 input tokens for a heading change; about 22,000 read from the provider's cache).
11. Model call: first output after 1.4 s median on dev (n=9, 1.1–2.2 s).
12. When the code fence closes: card update, apply in the sandbox (0.2 s), write authorization (0.14 s), durable transaction, client publish, client encrypts and commits the revision (writeback 0.4 s in total). Every write waits for the Jev gate.
13. Billing, metadata, final marker. The warm session accepts the next turn at the final marker.

**Warm follow-up that does not match the grammar** ("make the heading bold"): steps 6–10 of the first-message flow, without the sandbox cold start. Two queue hops and both decision passes. Not benchmarked.

The warm transport is enabled only where `SERVER_ENVIRONMENT` is a dev value (`warm_project_turn.py:57`); production takes the ordinary queue for every edit.

### 3.5 Where the time goes

CI, 132 warm samples over 36 runs, median (10th–90th percentile):

| Segment | Time | What happens |
| --- | --- | --- |
| Click → frame on the wire | 0.61 s (0.41–1.79) | Client preparation, section 3.3 |
| Wire → admission acknowledged | 0.77 s (0.36–2.60) | Receive loop, authority check, durable commit |
| Acknowledged → details frame sent | 0.50 s (0.33–0.82) | Client collects and decrypts Project context |
| Details sent → details acknowledged | 1.02 s (0.07–4.16) | Waiting on the server socket and event loop |
| **Click → model may start** | **about 2.9 s** | |
| Details acknowledged → revision saved | 5.35 s (3.70–6.78) | Hand-off, claim, setup, model, apply, write |
| **Click → saved** | **8.95 s (5.63–14.75)** | |
| Saved → shown in the open file editor | 4.31 s (2.39–8.18) | The editor updates after the durable receipt |

Dev, 12 warm samples (chat c6c5b663, 6 Dec): sent 2.6 s, accepted 3.0 s, details confirmed 4.0 s, preview and saved 7.6 s, file displayed 9.25 s.

Inside "details acknowledged → saved", from stage logs of single turns:

| Step | Dev | CI |
| --- | --- | --- |
| Warm worker hand-off and claim | 0.3–0.6 s | 0.45 s |
| Setup before the model (reads, attach, file read, prompt) | 1.2 s | 2.1 s |
| Model, request to complete answer | 1.4 s | 1.4 s |
| Apply, authorization, durable write, client commit | 0.6–0.8 s | 0.7 s |

These steps sum to about 4.6 s in CI; the remaining 0.7 s of the 5.35 s segment is not attributed by any log.

Two patterns matter more than any single number:

- Three runs of the same commit, started together, gave details acknowledgements at 1.2 s, 5.2 s and 8.3 s after the click. The code was identical; the wait is contention on the shared socket and the single API event loop. Chat c6c5b663 measured a plain `ping` at 0.82 s on that loop.
- The best stored run (`9d3ffb5961`) reached 3.7–5.5 s to saved when the handshake completed in 1.1 s. So with no contention the present design bottoms out at about 4–5 s. The target cannot be reached by tuning it.

## 4. Slowdowns, by category

Estimated cost is per warm edit, from the measurements above. "Proven" means measured; "inferred" means read from the code.

**Redundant requests**

- R1. The user message is encrypted and sent twice: in `chat_turn_admit` and again in `encrypted_chat_metadata` after `ai_typing_started`. The handler runs inline on the receive loop. The code review found no guard that skips it on admitted turns (inferred; to confirm with a frame trace in step 0). Cost: 0.1–0.5 s of loop time, and it sits in front of later frames.
- R2. The privacy authority is checked at the socket before the admit handler and again inside admission (0.38–0.63 s measured by the Codex chat for the first).
- R3. The chat key is verified twice on the client before sending; the user's vault key id is fetched twice on the warm worker (`warm_project_turn.py:99,165`).
- R4. Per-turn admission re-check on the warm worker repeats what the claim proves (flagged by chat 32c45c84, not removed). 0.1–1.0 s under load.
- R5. Reply recovery round trip before a follow-up send when the settled marker is missing.

**Requests that can be merged**

- M1. `chat_turn_admit` + `routing` + `details` into one frame. Removes one full round trip and two receive-loop turns: 1.5 s median, 4 s at the 90th percentile (proven, section 3.5).
- M2. The Rust core's `personal_send_context_snapshot` request and result before the admit frame (CLI, SDK, Apple).
- M3. `set_active_chat` into the admit frame.
- M4. The two context acknowledgements into the admission acknowledgement.

**Requests that can be cut**

- C1. The `routing` phase for a turn with a confirmed active focus. Stage 1 is already skipped on the warm route; the worker still waits for the frame.
- C2. Unchanged Project context. Focus instructions and context documents rarely change between two edits. The client can send a revision id and the session can keep the body (decision D2).
- C3. The remote draft delete as a separate frame; the admission can clear the draft.
- C4. The legacy `chat_turn_preflight` → `chat_message_added` route for edits with code blocks or tables, which adds a round trip to exactly the messages developers write.

**Work that can run in parallel without blocking**

- P1. Model start and durable admission. Today the model cannot start before commit, acknowledgement, context round trip and claim. Nothing the model produces is shown or written before the admission succeeded, so the two can overlap (decision D1).
- P2. Client steps 8–11 in section 3.3 are sequential and independent of each other.
- P3. Server setup stages before the model (focus authorization, sources, skills, references, task context, tools) are partly sequential. Chat 32c45c84 parallelised some; 1.2–2.1 s remain.
- P4. Billing (1.3 s) and the chat metadata write run before the final marker. They do not delay the visible change but hold the warm session, so a quick second edit is declined (3 of 12 in chat 32c45c84's run) and falls back to the slow route.
- P5. Jev already runs beside the model on the grammar route. It does not on the ordinary route.

**Storage and encryption work in the inference critical path**

- S1. Durable admission transaction before anything else: about 0.3 s. Justified; it can overlap with the model start (P1).
- S2. Server-side encryption of the message for the cache and the cache write before dispatch (`message_received_handler.py:1612,1649`).
- S3. Sealing the private context, and sealing and loading the warm envelope through Redis for a process that could hold it in memory.
- S4. Outbox release and mark as database calls before and after dispatch.
- S5. Client journal commit in IndexedDB before `ws.send`.
- S6. Execution state write before preprocessing.
- S7. Per revision: write authorization, consume, embed version transaction, in strict order. About 0.4 s, after the model. Keep.

**Hot data read every turn instead of kept in the warm session**

- H1. User record and credits, secrets manager initialisation, discovered apps, base instructions, model pricing: per task.
- H2. Focus, consent and sources when the rights epoch is not cached; the fresh Project and warm Project metadata; focus authorization, Project sources and orchestration skills in main setup.
- H3. Sandbox attach and manifest, and the target file read (0.35–1.3 s before the single-call read, 0.1–0.6 s after).
- H4. Chat history: resolved from the cache on the server and fully read and decrypted on the client for every send.
- H5. Prompt assembly from scratch each turn (0.24 s formatting, tool schemas, tokenizer).

Together these are the 1.2–2.1 s "setup" and most of the 0.6 s client preparation.

**Head-of-line blocking on the WebSocket**

- W1. One socket per client, one serial receive loop per socket. An edit frame waits behind any slower handler: `encrypted_chat_metadata`, draft updates, embed stores, post-processing metadata (0.5–2.8 s each in CI, chat 32c45c84).
- W2. One API process and one event loop for all sockets and all handlers. Work that holds the loop delays every frame of every user. An event-loop watchdog found configuration parsing and tokenizer loading on the loop; both were moved, more remain.
- W3. `handle_message_received` is about 2,000 lines of sequential awaits on that loop.
- W4. The metadata lane: an admit frame waits for a running metadata write of the previous reply.
- W5. Read-ahead and frame priority (chat 32c45c84, round 5) did not move the median. That result says the wait is the loop itself and the round trip, not the order of frames.

**Prompt caching**

- K1. Fixed on 5 Dec (`4dbe446`): the stable prefix is cached and about 22,000 of 24,700 input tokens are read from cache. First output is still 1.4 s.
- K2. The cache lives 5 minutes. A user who thinks for 6 minutes pays a full write. A one-hour lifetime or a keep-alive while the editor is open avoids it.
- K3. 24,700 input tokens for a one-line change is large. The Codex chat cut 33,000 → 29,000 and the model wait fell 2.6 → 1.95 s. A session-scoped edit prompt (file, focus instructions, edit tool) of a few thousand tokens would cut the time to first output further.
- K4. History is not in the cached prefix. An append-only message list with a moving cache point lets every turn reuse the previous one.

**Streaming does not show the first tokens early**

- T1. Code fences other than `svg` and `html` are held until the fence closes. The first visible change is the finished card, not the first token.
- T2. The output is cumulative: every update carries the whole answer so far.
- T3. The file editor shows the change 1.6 s (dev) to 4.3 s (CI) after the save, because it follows the durable receipt. The pending preview added on 6 Dec did not appear in its last live test.
- T4. Model first output at 1.4 s is the complete-answer wait on the one-call route; streamed first output was measured at 0.6–0.8 s.

**Other findings**

- O1. The warm route is chosen by regular expressions over the user's sentence. Natural edits miss it. The benchmark sentence (`Change the heading in index.html to "…"`) is one of the three patterns.
- O2. The warm transport is dev-only; production has no fast route at all.
- O3. The warm worker is one process on one host (`project_warm_sessions.host_id`). A busy worker declines within 2.0 s and the edit pays that wait plus the slow route.
- O4. The first message crosses two queues (routing, then main) with a sealed hand-off between them.
- O5. There is no per-turn timeline. Browser marks, API frame logs (`turn_hash`) and worker logs (task id) use three different keys and two clocks, which is why three chats could not say where the 5 s wait sits.

## 5. How Claude Code and Codex get their speed

Both are local agents; the comparison is about structure, not about their internals in detail.

| | Claude Code / Codex | OpenMates warm edit today |
| --- | --- | --- |
| Session state | One long-lived process holds conversation, tools, permissions and file state in memory | Re-opened per turn from Redis, the database and the browser |
| Requests per turn before the model | One streaming request to the model provider | Three client frames, two acknowledgements, a worker hand-off and a claim |
| Routing | None; the main model decides what to do | A decision model before the main model (skipped only for three sentence patterns) |
| Prompt | Append-only; system prompt, tools and history are a cached prefix | Reassembled each turn; cached prefix since 5 Dec, history outside it |
| Permission and safety checks | Local rules in memory; checks run on the tool call, beside the stream | Server reads per turn; Jev beside the stream on the grammar route only |
| Edit | A tool call with old and new text, applied to the local file in milliseconds, shown as it streams | Fence closes → sandbox call → authorization → transaction → client commit |
| Persistence | Appended to a local transcript after the fact | Durable commit before the model, encrypted copies during and after |
| Rendering | Token deltas | Cumulative text, code held until the block closes |

What OpenMates cannot copy: there is a network between user and model, the server must not keep readable private data at rest, and Jev must be able to stop a turn. What it can copy: one in-memory session, one request, an append-only cached prompt, checks beside the stream, and showing the edit while it is produced.

## 6. Target architecture

**An edit session per focused Project chat, held on both sides while the chat is open.**

Client (in the Rust core, per the client-core rule; the web shell only wires UI):

- When the Project focus is active and the composer has focus, the core keeps the turn ready: chat key, recovery key, history tail, the decrypted focus instructions and context documents with their revisions, the inventory revision and the typing-time privacy scan.
- Send builds one frame from that state: the admission, the encrypted user message and the context (or its revision ids). Target: 100 ms from click to wire.
- The encrypted storage package for metadata goes out after the answer has started, on a low-priority lane, and never ahead of a turn frame.

Server:

- The session lives in the warm worker's memory for the lease lifetime. It holds the verified rights with their epoch, the sandbox handle and manifest, the current file content and head, the decrypted context delivered by the client, and the append-only prompt with its provider cache point.
- On the frame, three things start together: the durable admission transaction, the Jev and safety decision, and the model request. The cheap current checks (lease, rights epoch, consent and focus revision, file head) are in-memory comparisons with invalidation by event, as chat 32c45c84 already built for rights.
- The stream is forwarded once the admission committed (about 0.3 s, before the first token arrives). The edit is shown in the diff card and in the open editor as it is produced, marked pending.
- The write happens when the edit block is complete, the admission committed and Jev allowed the turn. Authorization, revision check, outbox and encrypted commit are unchanged. A Jev block or a failed admission cancels the model request and withdraws the pending display; nothing was written.
- Billing, metadata, suggestions and post-processing run after the session is released for the next edit.
- Any turn with an active focus and a live session takes this path. The main model decides whether the request is a file edit, a question or a larger task, using its tools. The regular expressions go.
- The API process forwards turn frames to the session without awaiting unrelated work. Turn frames get their own lane, or a second socket, so storage frames cannot delay them.

Guarantees, unchanged in strength:

| Guarantee | Today | Target |
| --- | --- | --- |
| Encryption at rest | User message, files and context stored client-encrypted | Same. Decrypted context lives only in session memory for the lease, as files already do in the sandbox (decision D2) |
| Privacy scan | On device before any text leaves | Same; done while typing, re-run at send if the text changed |
| Permissions | Checked per write and at session open | Same checks; per-turn reads replaced by epoch comparison with event invalidation; per-write authorization unchanged |
| Revisions | Expected head checked at write; conflicts refuse | Unchanged |
| Jev | Must allow before a write; can stop the stream | Unchanged; also beside the stream for non-pattern edits (decision D3) |
| Durable admission | Before the model starts | Before anything is shown or written (decision D1) |
| Billing | Preflight before the model, charge at the end | Balance kept in the session and re-checked on change; charge at the end |

Budget for a warm edit:

| Step | Target |
| --- | --- |
| Click → frame on the wire | 0.1 s |
| Network and receive | 0.05–0.1 s |
| Session checks, model request sent | 0.1 s |
| Model first output (streamed, cached, smaller prompt) | 0.6–0.9 s |
| **First change visible** | **about 1.0–1.3 s** |
| Rest of the answer (about 180 output tokens) | 0.8–1.2 s |
| Apply and authorize | 0.3 s |
| **Complete and shown** | **about 2.3–3.0 s** |
| Encrypted revision committed | +0.4 s, in the background, with the pending mark until the receipt |

This budget is the design floor on an unloaded host. Section 7 gives the more cautious CI estimates.

The first message of a chat stays slower: the sandbox must start (3.7 s) and the Project must be chosen. Its floor is about 6–8 s with one queue instead of two and the sandbox start overlapping the decision. It is out of scope for the 1.5 s target and listed as the last step.

## 7. Plan

Each step is proven with the CI spec `real-inference-warm-project-edit.spec.ts` (real Haiku, E2B sandbox, isolated stack), at least 12 warm samples per run, three runs, reported as median and 10th–90th percentile. No step is measured on the dev server.

| Step | What | Expected saving (warm edit, median) | Effort | Risk | Proof |
| --- | --- | --- | --- | --- | --- |
| 0 | **One timeline per turn.** A single record keyed by turn id with client marks (click, wire, each frame, first token painted, card, editor) and server marks (frame received, admitted, context complete, session claimed, setup done, model request, first output, block complete, applied, committed, final marker, session released). Add a benchmark sentence that does not match the grammar ("make the heading bold") and a quick second edit. | None; makes every later number attributable | 2 days | Low | The spec prints the joined timeline; segments sum to the total within 50 ms |
| 1 | **One frame.** Context travels in `chat_turn_admit` (web TypeScript path first, then the Rust core for CLI and Apple; see D5). The worker no longer polls for context on this path. The `routing` phase is dropped when a focus is confirmed. Old servers and clients keep the three-frame path through the capability flags. | 1.5 s; 4 s at the 90th percentile | 3–4 days | Medium: frame size (limit 256 kB today), failure handling when context preparation fails, compatibility | Timeline: "admitted → context complete" is 0; frame count per send falls from 3 to 1 |
| 2 | **Turn frames never wait.** Skip the duplicate `encrypted_chat_metadata` user copy on admitted turns; storage frames on a background lane; turn frames handed to a task at once; remaining blocking work off the API loop. | 0.5 s median, most of the spread | 2–3 days | Medium: frame ordering for sync | Timeline: "wire → frame received" under 100 ms at the 90th percentile with a metadata frame sent just before |
| 3 | **Prepared send on the client.** Keep keys, history tail, focus and inventory ready while the composer is focused; run the remaining steps in parallel; remove the awaited tracing import and the journal commit from the path before `ws.send` (commit beside it). | 0.4–0.5 s (2 s on slow devices) | 2–3 days | Low to medium: stale prepared state; needs the existing fresh checks at send | Timeline: click → wire at or below 150 ms median |
| 4 | **Session-resident server state.** The warm session keeps user, credits, configuration, rights, manifest, file content and the assembled prompt; turn setup becomes comparison of epochs and heads. Session released before billing and metadata. | 1.2–1.8 s; removes the declined quick follow-ups | 4–5 days | High: every cached value needs an invalidation event and a test; memory per session | Timeline: "session claimed → model request" at or below 150 ms; revocation, consent change and stale head tests still refuse |
| 5 | **Model beside admission, edit shown while streamed.** Start the model request with the admission; forward tokens after commit; stream the diff into the card and the open editor as pending; write at block end after all checks. Token deltas instead of cumulative text. | 0.3–0.5 s to first change; first change moves from "after the write" to "first tokens" (about 2 s earlier) | 3–4 days | Medium: withdraw on block or failed admission must be exact; model cost for rejected turns | Timeline: first token painted at or below 1.5 s; a Jev block during the stream leaves no revision and no card content |
| 6 | **Every focused turn uses the session.** Replace the sentence patterns by "active focus and live session"; the main model chooses the edit tool; Jev beside the stream for these turns. Smaller session prompt and one-hour cache lifetime. | Brings natural edits from 7–13 s to the same 3.0–3.5 s | 3–4 days | High: this widens optimistic Jev from three patterns to all focused edits; needs the Jev rule review | The new "make the heading bold" benchmark within 20% of the pattern benchmark |
| 7 | **Production transport and first message.** Warm sessions outside dev (more than one worker host, routing by lease), one queue for the first message, sandbox start overlapping the decision. | First message 13–23 s → about 6–8 s; production gets the fast path | 4–6 days | High: multi-host session ownership, capacity | First-message timeline; production rollout plan as its own Plan |

Effort: steps 0–6 are 19–25 working days; step 7 adds 4–6.

Order and dependencies: step 0 first. Steps 1, 2 and 3 are independent and can run in parallel lanes. Step 4 needs 1. Step 5 needs 4. Step 6 needs 5. Step 7 can start after 4.

Expected medians in CI after each stage, from today's 8.95 s to saved:

| After | Click → first change | Click → saved |
| --- | --- | --- |
| Today | about 9 s (the card appears with the save) | 8.95 s |
| Steps 1–3 | about 6.5 s | about 6.5 s |
| Step 4 | about 4.8 s | about 4.8 s |
| Step 5 | about 1.3–1.6 s | about 3.0–3.5 s |
| Step 6 | same, for natural sentences | same |

These are estimates from segment medians that were measured on different turns; step 0 exists to replace them with joined numbers before the larger steps start.

Records needed before building: steps 1, 4, 5 and 6 change sync, permissions and the AI pipeline, so they need a durable Plan and an update of the `projects.agentic.warm-edit-pipeline` Specification in the same commits. Steps 1 and 3 belong in the Rust client core.

## 8. Decisions for the owner

- **D1. May the model request start before the durable admission has committed?** Nothing is shown or written until it has. Cost: a rejected turn (version conflict, no credits) wastes one model request of about 25,000 cached input tokens. Saves about 0.3 s. Recommendation: yes.
- **D2. May the warm session keep the client-decrypted Project context (focus instructions, context documents) in worker memory for the lease, so the client sends only revision ids on later edits?** Today that content is sealed in Redis for 120 s per turn and the Project files are already decrypted in the sandbox for the session. Recommendation: yes, in memory only, dropped at lease end and on any rights event.
- **D3. May Jev run beside the stream for every edit in a focused warm session, not only for the three sentence patterns?** Jev stays the decision model and still gates every write; a block withdraws the stream. Without this, natural sentences stay at 7 s or more. Recommendation: yes, after a review of the Jev rules for this wider case.
- **D4. Which target is binding?** 1.5 s to the first visible change and 3 s to "applied and shown, save pending", with the encrypted commit confirmed about 0.4 s later; or 3 s to the confirmed encrypted save. The first is reachable with this plan; the second needs the write path shortened as well. Recommendation: the first.
- **D5. Web first or all clients together?** Step 1 can ship in the web TypeScript path in 2 days less, but the client-core rule says send logic lives in Rust, and the web shell does not send through the core yet. Recommendation: build it in the Rust core and move the web send onto it for this path only, accepting the extra days.
- **D6. Is production in scope now?** The warm transport is dev-only. Step 7 is the largest and riskiest piece. Recommendation: finish steps 0–6 on dev, then plan production separately.
- **D7. Model for edits.** Haiku is the measured model. A smaller edit prompt (step 6) changes what the main model sees for focused edits. Recommendation: keep Haiku and the current prompt until step 5 is measured, then decide.
- **D8. Second socket or one socket with lanes for turn frames?** A dedicated turn socket removes head-of-line blocking completely but doubles connections per client. Recommendation: lanes on the existing socket first; decide on a second socket from the step 2 numbers.
