# Voice calls: how much sooner could the answer start?

## Recommendation after the prototype

**Use direct Claude Haiku 5.5 as the only speaker, keep ElevenLabs, and give search and Sonnet 5.5 silent background jobs.** Keep paid inference behind final turn authorization. On the simple question, speculative drafts saved just **38 ms** between sample medians. A bigger gain came from skipping “I’ll look that up” when search had already found the answer: the caller heard the useful result **3,128 ms sooner**.

### What the caller heard

Milliseconds from the last voiced sample to non-silent Chromium playback on E2B. “Result starts” is the first sound of the sentence containing the fact or confirmed change. “Finished” includes speaking that sentence. Figures are medians, three trials per row. The first three rows used the actual Redis call registry and waited for the final transcript. The last two used an encrypted local test turn to evaluate alternative timing.

| Scenario | First sound | Result starts | Finished speaking |
|---|---:|---:|---:|
| Simple question | 1,758 | 1,758 | 4,371 |
| Brave search, with a spoken acknowledgment | 1,712 | 5,585 | 10,012 |
| Sonnet edit, with a spoken acknowledgment | 1,729 | 5,259 | 10,164 |
| Search, skip acknowledgment if the result arrives within 350 ms | 2,238 | 2,238 | 6,707 |
| Interrupt the edit and also request larger type | 1,625 | 8,678 | 12,591 including amendment |

**Budget about two seconds to first speech on a simple signed-in turn.** The current admission exchange took 244–794 ms in the separate signed-in test below. If that is fully serial, the prototype’s first sound moves to roughly **2.0–2.6 seconds**, before additional network or queue delays. Subsecond signed-in replies remain unproven. Synthetic microphone audio went only to Voxtral. Haiku, Mercury, Sonnet, Brave and ElevenLabs received text.

**Search.** In six alternating trials on the same runner, acknowledging first gave 1,464 ms to first sound, 5,366 ms to the useful answer and 9,882 ms to finish. Skipping the acknowledgment traded **774 ms** of initial silence for a **3,128 ms** earlier answer. Pass the verified domain to Haiku. Passing only the URL made it decline to report the result in two earlier trials.

**Project edits.** Sonnet called a scoped tool and the E2B prototype read back the updated stylesheet. Two signed-in GitHub runs pinned direct Sonnet, granted sandbox access and watched a real Project file. Cold creation took **16,183 / 16,585 ms** from Send to encrypted save. Four warm edits took **6,447 / 8,666 / 8,847 / 13,312 ms** to save. Admission was acknowledged at **1,041–1,645 ms**, detailed context at **1,515–5,982 ms**, and the saved file displayed at **10,101–20,269 ms**. For a similar warm edit, a spoken save confirmation might *start* at **9–16 seconds**, assuming about 1.4 seconds to dispatch and another second for Haiku and speech after the save. That estimate joins separate experiments. [Signed-in Project run](https://github.com/glowingkitty/OpenMates/actions/runs/48823746172) · [Independent repeat](https://github.com/glowingkitty/OpenMates/actions/runs/48825650513)

### One voice and one ordered turn

| Example | What appears in the turn, in order |
|---|---|
| Simple | **User:** What is the capital of France? → **Voice:** The capital of France is Paris. |
| Search | **User:** Search for the official website of Berlin Zoo. → **Voice:** The official Berlin Zoo website is zoo dash berlin dot de. |
| Project | **User:** Make the heading blue in my project. → **Voice:** [interrupted] → **User:** Also make the font bigger. → **Voice:** I’ll make the font bigger. → **Voice:** The heading style is now blue with 20-pixel text. |

Store the spoken sentences, user amendments and the worker’s source or file revision under one turn ID. Only the voice layer can enqueue speech. Interrupt locally, mark the playback boundary and increment the revision. Cancel outstanding work where possible. If an edit already landed, amend the saved revision. Speak a verified result at the next quiet boundary. Persist only delivery-confirmed speech and suppress replayed or superseded results.

All nine main trials retained one turn card. Replaying a result produced zero extra utterances. In three microphone-triggered interruptions, assistant sound persisted **6, 8 and 8 ms** after speech detection. The first edit had already landed in each case, and only the amended result was spoken. An earlier interruption aborted an unfinished write. In two cancellation trials after a save, Haiku correctly said the request was closed and the heading was already blue. Device echo cancellation, Bluetooth and cross-device replay still need testing.

### Hanging up while a job is running

**End call stops listening, the Haiku voice request, playback and queued speech. The chat keeps the admitted job.** Search and coding belong to the chat turn, with their own permission checks and cancellation controls. Only an explicit request to stop the work cancels it. End call should return the user to the same chat immediately, showing “working” until its normal message or file card arrives.

In four E2B trials we ended the call during audible speech, after the provider request had been sent and before the worker returned. The browser then reopened the same chat and either typed a follow-up or started a new call. A separate process ran real Brave search or direct Sonnet 5.5, applied the authorized sandbox edit where applicable, and saved the result against the original turn. Each worker used the repository’s Redis-backed call check to confirm text-only delivery after hangup.

| Work in flight | Return by typing · time to saved result after hangup | Return by calling back · time to saved result after hangup |
|---|---:|---:|
| Find Berlin Zoo’s official website | 401 ms | 303 ms |
| Change the Project heading to blue | 832 ms | 852 ms |

**All four reopened chats first showed work in progress.** Both typed follow-ups arrived before the original save. After reload, each chat showed exactly two completed turns in order: the original request with one source or file card, then the follow-up with its answer. Duplicate result writes were rejected. In each trial the microphone and speech connections closed, the in-flight Haiku request aborted and one queued speech segment was dropped. Browser audio from the old call persisted for at most 4 ms after hangup. Calling back spoke only the answer to the new question.

Use a durable chat, turn and operation ID to recover progress and commit each result once. Bind audio and drafts separately to the call session so a late result cannot speak in either the ended call or a newly opened one. If the call closes before durable admission, show the unsent request with a retry action. If ordinary permissions change after admission, report the outcome in the original turn. The E2B runs used an encrypted prototype chat store and local Project file. Their post-hangup times measure the remaining work, not the full search or edit. All 11 repository admission tests also passed, including rejection of foreign or unissued turns after hangup. [Admission tests in CI](https://github.com/glowingkitty/OpenMates/actions/runs/48836903790)

A separate signed-in browser test stopped before hangup on both attempts. The worker received no usable Jev answer-safety decision and withheld the answer. Recovery through the signed-in product chat still needs verification.

### What to stream and where the checks belong

1. **At call start**, authenticate the owner and bind the call to the personal chat. Confirm consent, allowed providers and Project scope. Warm the speech socket and cache stable voice instructions. Keep private history outside the shared instruction prefix. A fixed speaker removes model selection from the path.
2. **During speech**, stream to Voxtral and prepare locally. The first partial arrived **170–1,615 ms before speech ended**, often before the subject. In the speculative lane, eight of ten utterances had a draft matching the final text. The latest candidate drafts began **410–728 ms after speech ended**. Ten utterances launched 19 draft attempts. The current call registry rejects unissued partials. Keep real partials inside that boundary. [Call admission code](../../backend/shared/python_utils/voice_call_admission.py)
3. **At the pause**, confirm the transcript and run Jev. A 320 ms quiet window and 240 ms Voxtral streaming target gave **737 ms** median to final text. Jev’s pause decision took **62 ms**, its 34-question batch **104 ms**, in parallel on final text. Preserve holds, safety and wellbeing decisions. In the registry-backed run, issuing and admitting the final ID took **1.08 ms** median on local Redis. Rechecking the active call before paid dispatch took **0.53 ms**. The wider signed-in exchange includes durable storage and authorized context. Preserve encryption, privacy, permissions, credits and claim checks before the corresponding paid work or audio release.
4. **During the reply**, hand the first complete, authorized sentence to ElevenLabs. The same Haiku request can request background work. Workers return typed receipts. Speak “saved” or “cancelled” only after the actual operation confirms it.

Keep the conservative endpoint available. One clean question reached final text in **603 / 721 / 1,041 ms** with 160 / 320 / 640 ms silence windows. On two constructed 400 ms hesitations, both shorter cutoffs lost the continuation, including “actually, make it green.” Jev treated both prefixes as finished. The 640 ms window captured both continuations.

### Why Haiku

Today voice enters the normal text router. Both original signed-in calls used **Mercury 3**, the default low-tier model. Preferences and complexity can select others. Six mixed prompts went directly to each candidate with the same instruction prefix and no routing step.

| Direct model | Median first text | Median first sentence | Slowest first text | Confirmed prefix-cache reads |
|---|---:|---:|---:|---:|
| Haiku 5.5 | 615 ms | 654 ms | 2,155 ms | 6/6 |
| Mercury 3 instant | 429 ms | 429 ms | 4,092 ms | 1/6 |

For six identical capital questions, Haiku read the cached 9,090-token test prefix every time and returned first text in **553 ms** median. Mercury reported zero cache hits and took **1,797 ms** median, reaching **10,728 ms** once. Both answered Paris correctly. Mercury omitted the edit action once and changed the hyphen in the zoo domain to a dot. Haiku chose the edit correctly, but once claimed cancellation before receiving a receipt. Keep the receipt check independent of the model. [Anthropic cache measurement](https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics)

## Original baseline and TTS comparison

**Keep ElevenLabs. Investigate the delay before the answer is written, then test earlier transcription.** In two signed-in GitHub CI calls, the final transcript appeared roughly **1.6–1.9 seconds** after speech ended. The answer then took **another 3.84 or 5.87 seconds** to appear. Both calls reported a speech-output error before the answer played. Neither yielded a stop-to-first-audio time or a recording. [First run](https://github.com/glowingkitty/OpenMates/actions/runs/48793382317) · [Repeat](https://github.com/glowingkitty/OpenMates/actions/runs/48794917247)

A separate E2B experiment connected real Voxtral, Jev, Mercury 3 and ElevenLabs to the OpenMates Chromium audio stream. Four of five trials produced non-silent browser audio in approximately **1.32, 1.73, 3.70 and 3.88 seconds**. One timed out waiting for non-silent playback. **Around 1.5–2 seconds is worth testing as a target for simple turns.** This experiment used a short prompt, sequential decisions, a complete short answer and a local browser handoff. The signed-in app also pays for encrypted admission, history, queues and network delivery.

## Where the time goes

Measurements on 11 December 2026 used dev provider credentials on isolated runners and source `309941ab95f3`. The two web estimates use the known last voiced sample (2,794 ms into the fixture) and the timestamps bracketing its scheduled start. UI observation adds polling delay. The following component medians overlap and should not be added.

| From speech end to playback | Measurement |
|---|---|
| Detect silence and transcribe | Web checks 32 ms audio frames. It closes the microphone stream after 320 ms of verified quiet on the clear-speech path or 640 ms on its conservative path. Apple sends a stream-end marker on idle or mute. With the current Voxtral setting and a 320 ms tail, the last words arrived at **660 ms**, the final transcript at **851 ms**. With 640 ms, those were **894 and 1,086 ms**. |
| Decide whether the user finished | Jev checks meaning while the transcript settles. Four direct pause checks took **63 ms** median, 37–151 ms. A “still thinking” verdict adds **2,000 ms** of silence, “unsure” adds **6,000 ms**. An explicit wait holds the turn. The frequency of each verdict is unknown. |
| Admit the turn and choose the response | A likely-end hint lets the Rust core prepare text-independent work. The final transcript commits the turn. The client supplies authorized context, and the server verifies scope, privacy, permissions, credits and the durable turn. In a signed-in web test of this shared admission path, two turns took **279 / 244 ms** from sending the turn to its first acknowledgment, **379 / 645 ms** to routing-context acknowledgment and **768 / 794 ms** to detail-context acknowledgment. These are elapsed times from the same start. The test used fixture replies after real encrypted admission. [Admission run](https://github.com/glowingkitty/OpenMates/actions/runs/48796787503) The worker runs routing and safety decisions. The repository’s 34 first-message routing and safety questions took **72 ms** median directly at Jev (66–266 ms, ten requests). |
| Generate the first words | Mercury 3 instant took **278 ms** median to first nonempty text on 14 short English/German requests. Nine were under 300 ms. Four took **3.67, 3.82, 9.40 and 33.91 seconds**. These measurements exclude the worker queue and full chat history. Only stable, authorized prose goes to speech. |
| Synthesize and deliver | The owned turn can pre-open ElevenLabs while the model writes. It sends approved phrases and flushes the first. Claim, credit and active-call checks gate release to the app socket. Direct v4 Turbo took **124 ms English / 122 ms German** from text to first MP3 (five each), or **184 / 177 ms** including connection setup. |
| Play the first sound | With the George call voice, the product MediaSource stream took **103 ms** median from first browser bytes to non-silent output in headless Chromium (95–153 ms, five turns). iPhone parses MP3, converts to PCM and schedules buffers on the call’s audio engine. On an iPhone 17 simulator, delivering a short MP3 to that path took **200 ms** to reach the software mixer (one trial). [Apple run](https://github.com/glowingkitty/OpenMates/actions/runs/48794318905) |

The protected web runs stopped before outbound audio. App-to-device network time, physical speaker onset and Bluetooth delay remain unmeasured on both platforms.

On clear speech, the measured stages ranked by typical elapsed time were **transcription including endpointing (851 ms), admission to detailed context acknowledgment (768–794 ms in a separate two-turn test), model to first word (278 ms), synthesis (122–124 ms), browser playback (103 ms), routing decisions (72 ms), pause decision (63 ms)**. A 2,000 or 6,000 ms intentional hold changes that order.

## Changes worth discussing, in priority order

1. **Diagnose the CI speech error and trace the 3,838–5,869 ms from visible transcript to visible reply.** Record admission, queue, first model text and first approved phrase on the same turn. The 34-question Jev check is only 72 ms in isolation. The slow model calls alone show seconds of variation. A reliable saving for the full app is still unknown.
2. **Test shorter endpoint timing.** On one clean English recording, reaching the existing 320 ms quiet path instead of 640 ms delivered the final transcript **235 ms sooner**. With that path fixed, lowering Voxtral’s delay target from 480 to 240 ms saved a further **118 ms** (851 → 733 ms). All nine transcripts were correct. Keeping the microphone stream open instead advanced only the *early hint* by 240 ms, with no improvement to median confirmed turn end. Test resumed speech, German sentence endings and noise before changing defaults.
3. **Keep the current speech transport while evaluating cost.** Socket setup cost about **55 ms** and already overlaps generation on the owned path. An integrated speed gain from switching providers has not been demonstrated.

## AssemblyAI versus ElevenLabs

| First MP3 over the same streaming HTTP route | English | German with AssemblyAI’s native Magdalena voice |
|---|---:|---:|
| ElevenLabs v4 Turbo | 272 ms | 286 ms |
| AssemblyAI TTS 1.1 | 503 ms | 535 ms |

Each language used six real requests per provider on one E2B runner, alternating provider order and using identical text. AssemblyAI took about **230–250 ms longer** through OpenRouter. Both streamed audio before completion. AssemblyAI also supports incremental text and cancellation over a direct WebSocket. The direct-key lookup was empty. Speko measured **60 ms median** direct from US East. Neither the routed measurements nor Speko’s result settles how the direct socket would perform in OpenMates. [AssemblyAI streaming](https://www.assemblyai.com/docs/tts/openrouter.md) · [WebSocket protocol](https://www.assemblyai.com/blog/raw-websocket-voice-agent-quickstart) · [Speko direct test](https://speko.com/benchmarks/tts/assemblyai-assemblyai-tts-1-1)

**Quality.** Both models spoke the English and German train announcement intelligibly. With brand labels hidden and presentation order reversed, Gemini 3.8 Flash preferred ElevenLabs for English phrasing and German rhythm. It also preferred ElevenLabs when AssemblyAI used its native German voice. This was one automated judge evaluating one sentence per language. The original MP3s are available privately for human comparison. [AssemblyAI voice catalog](https://www.assemblyai.com/docs/tts/voices.md)

**Cost.** List prices are **$15 vs $40 per million input characters**, or **$0.009 vs $0.024 per generated minute** at 600 characters/minute. At 130,000 characters/month, approximately the November v4 Turbo workspace volume, that is **$1.95 vs $5.20**, a **$3.25 monthly difference**. The proxy includes other uses of the same model. Included credits can reduce actual cash savings. [AssemblyAI pricing](https://www.assemblyai.com/pricing) · [ElevenLabs pricing](https://elevenlabs.io/pricing/api)

Preserve encryption, consent, permission and credit checks, Jev decisions, interruption handling and rejection of stale audio in every experiment.
