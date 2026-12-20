# TestFlight notes: user-visible changes

One line per change: `- DATE | new|fixed | sentence`. Plain words, no commit hashes. Added with scripts/testflight_notes.py.
- 2026-12-19 | new | The app starts faster from a saved copy of the start page, and no longer shows a blank screen when you open it offline.
- 2026-12-19 | new | Using the microphone in the app now only shows the iPhone's own permission prompt.
- 2026-12-19 | new | Subtle haptic feedback when you send a message, start or stop a voice recording, add a file or photo, or start a call.
- 2026-12-19 | new | Dictation and your side of voice calls are turned into text on your iPhone, offline and free, once the speech model has downloaded on Wi-Fi.
- 2026-12-20 | fixed | From the second launch after this update, the app opens from files kept on your phone instead of waiting for the server (please try flight mode too).
- 2026-12-20 | fixed | If the server fails, the app no longer shows an error page; it keeps your chats on screen and retries quietly.
- 2026-12-20 | fixed | Dictation and voice calls switch to server transcription instead of stopping when on-device transcription gets stuck.
