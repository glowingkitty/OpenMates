# Voice calls: how much sooner could the answer start?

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
