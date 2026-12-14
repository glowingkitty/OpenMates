# AssemblyAI streaming call speech

Official API, checked 2026-12-14:
[WebSocket reference](https://www.assemblyai.com/docs/tts/api-reference/websocket-api),
[voices](https://www.assemblyai.com/docs/tts/voices),
[privacy policy](https://www.assemblyai.com/legal/privacy-policy). List price for
`assemblyai-tts-1`: $15 per 1M characters, pay as you go.

- Endpoint `wss://tts.eu.assemblyai.com/v1/ws` (override: `ASSEMBLYAI_TTS_URL`),
  `Authorization` header, key `SECRET__ASSEMBLYAI__API_KEY`
  (Vault `kv/data/providers/assemblyai`, `api_key`).
- Client messages: `Generate`, `Flush`, `Terminate`. Server: `Begin`, `Audio`
  (base64 PCM), `FlushDone`, `Termination`, `Error`.
- The socket has no MP3 output, so a per-turn ffmpeg process encodes PCM to the
  44.1 kHz mono 128 kbit/s MP3 that call playback already uses.
- No word timing is used: calls spoken by AssemblyAI have no word highlighting.

## Provider order

`VOICE_CALL_TTS_PROVIDERS` sets the order (default `assemblyai,elevenlabs`); put
`elevenlabs` first to make it primary, then recreate the AI worker. Failover
rules: `backend/apps/audio/assistant_speech/speech_failover.py`.
