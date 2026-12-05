# Apple physical-device testing

The Mac queue serializes cabled iPhone and iPad work with TestFlight builds. GitHub CI runs simulator tests.

Connect one iPhone or iPad by USB, unlock it, and trust the Mac. Enable Developer Mode and enable UI Automation for XCTest. Keep the device unlocked while an operator is using it and confirm the exact device family before submitting.

Use the full published dev commit for each operation. The queue checks the hardware family, cable transport and pairing. Install and XCTest also require Developer Mode. The build uses Debug signing and can register that physical device with the configured development team. A successful install checks that the bundle embeds the notification service extension before installing and launching OpenMates.

```bash
python3 scripts/mac_testflight_queue.py enqueue-device --commit "$revision" --device ipad --action status
python3 scripts/mac_testflight_queue.py enqueue-device --commit "$revision" --device ipad --action install
python3 scripts/mac_testflight_queue.py status
```

Use `launch` to open the installed OpenMates app. `test` and `test-without-building` require one full `--selector OpenMatesUITests/Class/testMethod` or `OpenMatesTests/Class/testMethod`. The latter reuses products from the same commit. UI tests retain XCTest screenshots and recordings in the private result bundle on the Mac. The queue chooses the device ID from Apple hardware discovery. It does not accept a destination string, a shell command, or simulator requests.

Use `screenshot` if the Mac has `idevicescreenshot`. The queue saves the PNG as a private file and reports its path. Xcode Device Hub can also take a screenshot or record the physical device. `logs` collects a five-minute device log archive. `crash-logs` requests crash and hang reports through CoreDevice. `build-report --evidence-job <queue-job>` reports redacted errors for a completed build in the same chat. The Mac retains raw evidence privately under `build/physical-device/<queue-job>`. Share a reviewed image of the synthetic test alert or recording only. The queue log reports readiness and command outcomes without device identifiers.

For notification delivery, select the dev server in the app, sign in with the designated test account and allow notifications. Send a synthetic chat prompt through the dev service for the same account and put the app in the background. Capture the system notification showing its chat title, assistant name and answer text. Mark the device result separately from server sealing, simulator injection and XCTest assertions.

`crash-logs` copies the device's diagnostic files to the Mac and transfers up to five OpenMates reports to private queue storage on the dev host. If CoreDevice does not expose a report, AirDrop the OpenMates report from iPad Analytics Data to the Mac, then run `enqueue-device --action import-app-diagnostics` with the same commit and device family. This reads only recent matching diagnostic files in Downloads. The queue log gives the private file path for review.

Use `profile` with the installed OpenMates build already running on the cabled device. It records a 30-second Time Profiler trace of the OpenMates process and retains it in the Mac queue's private job folder. For a before-and-after comparison, repeat the same chat and interaction sequence on the same device, and record the time to the first readable transcript, the duration and count of main-thread stalls, and the scroll or streaming interval being compared.

After notification capture, use the device microphone to start a voice call, speak, verify an audible answer, and hang up. Dictate a known phrase into the editor and verify the level meter responds and editable words appear. Record those interactions through Device Hub with only synthetic content visible.
