# TestFlight notes: user-visible changes

One line per change: `- DATE | new|fixed | sentence`. Plain words, no commit hashes. Added with scripts/testflight_notes.py.
- 2026-12-19 | new | The app starts faster from a saved copy of the start page, and no longer shows a blank screen when you open it offline.
- 2026-12-19 | new | Using the microphone in the app now only shows the iPhone's own permission prompt.
- 2026-12-19 | new | Subtle haptic feedback when you send a message, start or stop a voice recording, add a file or photo, or start a call.
- 2026-12-19 | new | Dictation and your side of voice calls are turned into text on your iPhone, offline and free, once the speech model has downloaded on Wi-Fi.
- 2026-12-20 | fixed | From the second launch after this update, the app opens from files kept on your phone instead of waiting for the server (please try flight mode too).
- 2026-12-20 | fixed | If the server fails, the app no longer shows an error page; it keeps your chats on screen and retries quietly.
- 2026-12-20 | fixed | Dictation and voice calls switch to server transcription instead of stopping when on-device transcription gets stuck.
- 2026-12-21 | fixed | Swiping on the start screen no longer moves the whole app.
- 2026-12-21 | fixed | The app now uses the full screen height, and the settings panel opens full width on iPhone.
- 2026-12-21 | fixed | The arrows and Done bar above the keyboard are gone.
- 2026-12-21 | fixed | Taking a photo no longer leaves a dark screen: the app reloads at the open chat and keeps the photo and draft.
- 2026-12-21 | new | A cold start shows your last start screen right away while the app loads.
- 2026-12-21 | new | Start-up timing is measured on your phone (opt-in) so slow steps can be found.
- 2026-12-22 | fixed | On the Mac, clicking and scrolling work again, including sideways scrolling of the recent chats with the trackpad or mouse wheel.
- 2026-12-22 | fixed | iPad: typing in Report Issue in landscape no longer turns the screen blank.
- 2026-12-22 | fixed | iPad: the start screen fills the whole screen with the message field visible, in every orientation and window size.
- 2026-12-22 | fixed | Report Issue and the other settings panels dim the chat behind them on iPad too.
- 2026-12-22 | fixed | The app no longer reloads itself after an update when you open a screen for the first time.
- 2026-12-22 | fixed | The app no longer opens to a shifted start screen and then a blank grey page; if a start ever fails, it shows Reload, Reset cached app files and Report issue.
