# How a call works

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/how-call-dark.webp"><img width="164" alt="Calls" src="../images/pages/how-call-light.webp"></picture>

You speak, OpenMates answers aloud. The result also lands on your timeline.

1. **It listens** And hears when you are finished. <!-- recordaudio -->
2. **It writes your words down** A speech service turns your voice into text. <!-- text -->
3. **It answers** A short first sentence, then the answer. <!-- ai -->
4. **It speaks** While it is still writing. <!-- audio -->

## How long it takes <!-- time -->

Five real calls on our development server, 25 December 2026.

- **First sound** | 1.7 to 2.7 s
- **The answer** | 5.5 to 8.5 s

## Who can hear or read it <!-- visible -->

- **You** Everything <!-- user lock -->
- **Speech service** Mistral hears your voice while you speak <!-- recordaudio visible -->
- **The fast first model** It reads your words as you said them. That is Mercury 3 by Inception, or another model when that one cannot be reached <!-- ai visible -->
- **The model for the answer** Reads your words. Private details that were found are replaced <!-- ai visible -->
- **Voice service** AssemblyAI, or ElevenLabs if it fails, reads the answer aloud <!-- audio visible -->

> **Note:** Private details are not fully protected in a call. The speech service and the fast first model get your words as you said them.

OpenMates keeps no recording of your voice.

## In the code <!-- github -->

- [What must be true](../../specifications/features/video-call/specification.yml)
- [Guest calls](../../backend/core/api/app/routes/voice_call_guest.py)
- [The fast first model](../../backend/shared/python_utils/fast_voice_settings.py)
- [The call screen](../../frontend/apps/web_app/src/routes/dev/timeline/lib/call)

Last checked against the code: 26 December 2026
