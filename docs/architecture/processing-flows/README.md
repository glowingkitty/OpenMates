# Fast Project edits and voice calls

Two pictures of how the newer processing works. Read from the code on 13 December 2026. Red borders and 🔒 mark security steps (encryption, permissions, Jev safety checks). Times are approximate and measured in isolated test runs, not in production.

## Project edit

On dev behind a development-only switch. Needs the cloud workspace and a Personal (not team) Project.

![Project edit flow](project-edit-flow.png)

1. After a first edit the server keeps your rights and AI setup in memory, so the next one starts at once.
2. The model writes while safety checks run beside it; you see the change after about 1.3–1.7 s.
3. It is saved (about 2.6–3.3 s) only after every check passes; credits are charged afterwards.

- The early model start needs a request that names one file. Other requests, and the first edit, are slower (about 9 s for the first).
- The live preview is display only and does not wait for the safety check or the message save. Writes do wait.
- Totals and most step times come from a benchmark on commit `ffebded3ea`. The message-save and Jev step times are estimates from earlier measurements.

Code: `backend/apps/ai/tasks/warm_project_*.py`, `backend/apps/ai/processing/warm_speculation.py`, `warm_edit_safety.py`, `project_code_fence_commit.py`.

## Voice call

**Not on dev.** The code is an unmerged candidate, switched off by default (`OPENMATES_FAST_VOICE_ENABLED`).

![Voice call flow](voice-call-flow.png)

1. When the call starts, the speech services are connected before you say anything.
2. While you finish speaking, a short opener is drafted and checked; you hear it after about 1.4–1.8 s.
3. The full answer is prepared alongside and follows in the same message; hanging up stops sound, not the work.

- Times are one sample each (greeting, search, edit, overview) from an earlier candidate. The latest candidate is unmeasured because the voice provider ran out of credits.
- If the call-owned opener cannot be released, the normal answer worker may still play a checked opener of its own.

Code (candidate): `backend/core/api/app/routes/voice_call.py`, `backend/apps/ai/assistant_speech/`, `backend/apps/ai/processing/fast_voice_opening.py`. Notes: `docs/plans/fast-voice-calls/latency.md` (candidate only).

## Updating the pictures

Edit the `.mmd` sources and render them with any Mermaid renderer.
