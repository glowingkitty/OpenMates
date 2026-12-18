// Message input audio recording parity coverage for Apple UI contracts.
// Exercises the real native composer record gesture inside the debug-only ChatView
// preview and asserts the same structural identifiers captured from web
// RecordAudio.svelte are exposed to XCUITest.

import XCTest
#if os(iOS)
import UIKit
#endif

@MainActor
final class MessageInputAudioRecordingUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    // contract-test: direct surface=gui.apple assertions=message-input.audio.live-editor-transcript,message-input.audio.editable-transcript
    func testWelcomeDictationStreamsEditableWordsAndFinishesWithoutAttachment() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-composer-dictation", "--ui-test-welcome-mic-granted",
        ])
        try assertEditableDictation(in: app, evidence: "welcome")
    }

    // contract-test: supporting surface=gui.apple assertions=message-input.recording.lifecycle,message-input.audio.editable-transcript
    func testWelcomeDictationCanRetryAfterInputStartFailsWithPermissionGranted() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-composer-dictation", "--ui-test-welcome-mic-granted",
            "--ui-test-dictation-transient-input-failure",
        ])
        let mic = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(mic.waitForExistence(timeout: 20))
        mic.tap()
        XCTAssertFalse(element(in: app, identifier: "record-overlay").exists)
        try assertEditableDictation(in: app, evidence: "welcome-retry")
    }

    // contract-test: direct surface=gui.apple assertions=message-input.audio.live-editor-transcript,message-input.audio.editable-transcript
    func testOpenChatDictationStreamsEditableWordsAndFinishesWithoutAttachment() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "chat-opening", "--ui-test-chat-mic-granted", "--ui-test-composer-dictation"]
        app.launch()
        try assertEditableDictation(in: app, evidence: "open-chat")
    }

    // contract-test: direct surface=gui.apple assertions=message-input.audio.editable-transcript,message-input.send.ownership
    func testDictationSendArrowSubmitsFinalTextExactlyOnce() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "chat-opening", "--ui-test-chat-mic-granted",
            "--ui-test-composer-dictation", "--ui-test-composer-send", "accepted"]
        app.launch()
        let mic = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(mic.waitForExistence(timeout: 20))
        mic.tap()
        let send = element(in: app, identifier: "record-send-button")
        XCTAssertTrue(send.waitForExistence(timeout: 8))
        send.tap()
        let message = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@", "message-user", "Simulator dictation is editable."
        ))
        XCTAssertTrue(message.firstMatch.waitForExistence(timeout: 15))
        XCTAssertEqual(message.count, 1)
        XCTAssertFalse(send.exists)
        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = "dictation-send-arrow-text-message"
        proof.lifetime = .keepAlways
        add(proof)
    }

    // contract-test: supporting surface=gui.apple assertions=message-input.send.ownership
    func testTypedTextEnablesSendAndAppearsOnce() throws {
        try assertTypedTextEnablesSendAndAppearsOnce()
    }

    #if os(iOS)
    // contract-test: supporting surface=gui.apple assertions=message-input.send.ownership
    func testTypedTextEnablesSendAndAppearsOnceOnIPad() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Requires the iPad simulator")
        try assertTypedTextEnablesSendAndAppearsOnce()
    }
    #endif

    private func assertTypedTextEnablesSendAndAppearsOnce() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "chat-opening", "--ui-test-composer-send", "accepted"]
        app.launch()
        let editor = try XCTUnwrap(RealAccountUITestSupport.waitForMessageEditor(in: app, timeout: 12))
        XCTAssertTrue(RealAccountUITestSupport.focusForTextEntry(editor, in: app, identifier: "message-editor"))
        let sendButtons = app.buttons.matching(identifier: "send-button")
        let emptySend = sendButtons.firstMatch
        XCTAssertFalse(emptySend.exists && emptySend.isEnabled, "An empty draft cannot be sent")

        let text = "One typed simulator message"
        editor.typeText(text)
        XCTAssertEqual(editor.value as? String, text)
        retainTypedSendScreenshot(app, name: "Typed message before tapping Send")
        let send = sendButtons.firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5), "Typing must expose the Send accessibility element")
        XCTAssertTrue(send.isEnabled, "Typing must enable Send")
        XCTAssertTrue(send.isHittable, "The enabled Send button must be tappable")
        send.tap()

        let messages = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@", "message-user", text
        ))
        XCTAssertTrue(messages.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(messages.count, 1)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        retainTypedSendScreenshot(app, name: "Typed message appears once after Send")
    }

    private func retainTypedSendScreenshot(_ app: XCUIApplication, name: String) {
        let proof = XCTAttachment(screenshot: app.screenshot())
        proof.name = name
        proof.lifetime = .keepAlways
        add(proof)
    }

    private func assertEditableDictation(in app: XCUIApplication, evidence: String) throws {
        let mic = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(mic.waitForExistence(timeout: 20))
        mic.tap()
        let editor = element(in: app, identifier: "message-editor")
        let partial = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (editor.value as? String ?? "").contains("simulator dictation")
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [partial], timeout: 10), .completed)
        XCTAssertTrue(element(in: app, identifier: "record-send-button").isHittable)
        let during = XCTAttachment(screenshot: app.screenshot())
        during.name = "\(evidence)-dictation-live-editor"
        during.lifetime = .keepAlways
        add(during)

        element(in: app, identifier: "record-finish-button").tap()
        let final = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (editor.value as? String ?? "").contains("Simulator dictation is editable.")
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [final], timeout: 10), .completed)
        XCTAssertFalse(element(in: app, identifier: "record-overlay").exists)
        XCTAssertFalse(element(in: app, identifier: "composer-embed-node").exists)
        XCTAssertFalse(element(in: app, identifier: "audio-recording-preview").exists)
        editor.tap()
        editor.typeText(" Extra")
        XCTAssertTrue((editor.value as? String ?? "").contains("Extra"))
        let finished = XCTAttachment(screenshot: app.screenshot())
        finished.name = "\(evidence)-dictation-editable"
        finished.lifetime = .keepAlways
        add(finished)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.drafts.preview-persistence
    func testRealAccountRecordingAppearsInComposerAndSurvivesRelaunch() throws {
        let credentials = try RealAccountTestCredentials.fromEnvironment()
        RealAccountUITestSupport.installNotificationPermissionHandler(on: self)
        let app = RealAccountUITestSupport.launchApp(
            extraArguments: ["--ui-test-fresh-new-chat", "-openmates.recording-transcription.preference", "off"]
        )
        // Keep this dedicated simulator's test-account session when present.
        // The unauthenticated header can remain in the accessibility tree while
        // SwiftUI transitions; tapping that stale button has no screen hit point.
        if !app.buttons["referral-cta"].waitForExistence(timeout: 10) {
            RealAccountUITestSupport.logIn(app: app, credentials: credentials)
        }
        let microphone = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(microphone.waitForExistence(timeout: 15))
        XCTAssertTrue(microphone.isHittable)
        microphone.tap()
        let recording = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(recording.waitForExistence(timeout: 10))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        let finish = element(in: app, identifier: "record-finish-button")
        XCTAssertTrue(finish.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 3)
        finish.tap()

        let card = element(in: app, identifier: "native-composer-preview-recording-finished")
        XCTAssertTrue(card.waitForExistence(timeout: 90), "The real upload must finish in the composer")
        let field = element(in: app, identifier: "message-field")
        XCTAssertTrue(field.frame.contains(card.frame), "Recording preview must fit inside the message field")
        let initialScreenshot = XCTAttachment(screenshot: app.screenshot())
        initialScreenshot.name = "Real recording in message field"
        initialScreenshot.lifetime = .keepAlways
        add(initialScreenshot)

        // Give the encrypted draft write its normal short completion window;
        // the user can then force-quit and still recover the finished card.
        Thread.sleep(forTimeInterval: 2)

        app.terminate()
        app.launchArguments = ["--ui-test-start-new-chat"]
        app.launch()
        let summary = app.buttons["message-draft-summary"]
        XCTAssertTrue(summary.waitForExistence(timeout: 30), "Restored audio draft starts as an inactive summary")
        summary.tap()
        let restoredCard = element(in: app, identifier: "native-composer-preview-recording-finished")
        XCTAssertTrue(
            restoredCard.waitForExistence(timeout: 30),
            "The audio draft must restore after relaunch"
        )
        let restoredField = element(in: app, identifier: "message-field")
        XCTAssertTrue(restoredField.frame.contains(restoredCard.frame),
                      "Restored recording must remain inside the expanded message field")
        XCTAssertTrue(element(in: app, identifier: "native-composer-audio-play-button")
            .waitForExistence(timeout: 20),
                      "Restored recording must retain its playback controls")
        let restoredScreenshot = XCTAttachment(screenshot: app.screenshot())
        restoredScreenshot.name = "Restored real recording in message field"
        restoredScreenshot.lifetime = .keepAlways
        add(restoredScreenshot)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.embeds.gated-send,chats.persistence.client-encrypted
    func testRealAccountRecordingSendsAndPersistsInChatHistory() throws {
        let prompt = "Audio attachment check: reply with one short sentence."
        let credentials = try RealAccountTestCredentials.fromEnvironment()
        RealAccountUITestSupport.installNotificationPermissionHandler(on: self)
        let app = RealAccountUITestSupport.launchApp(
            extraArguments: ["--ui-test-fresh-new-chat", "-openmates.recording-transcription.preference", "off", "--ui-test-expose-chat-ids"]
        )
        if !app.buttons["referral-cta"].waitForExistence(timeout: 10) {
            RealAccountUITestSupport.logIn(app: app, credentials: credentials)
        }

        let microphone = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(microphone.waitForExistence(timeout: 15))
        microphone.tap()
        let finish = element(in: app, identifier: "record-finish-button")
        XCTAssertTrue(finish.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 3)
        finish.tap()
        let recording = element(in: app, identifier: "native-composer-preview-recording-finished")
        XCTAssertTrue(recording.waitForExistence(timeout: 90), "Recording upload and transcription must finish")

        let editor = element(in: app, identifier: "message-editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.typeText(prompt)
        XCTAssertTrue(app.buttons["send-button"].waitForExistence(timeout: 5))
        app.buttons["send-button"].tap()

        let userMessage = RealAccountUITestSupport.accessibilityElement(
            in: app,
            identifier: "message-user",
            labelContaining: prompt
        )
        XCTAssertTrue(userMessage.waitForExistence(timeout: 60), "Typed text and recording must form one user message")
        XCTAssertFalse(textContaining("Upload failed", in: app).exists)
        let playback = element(in: app, identifier: "recording-playback-toggle")
        let playbackVisible = playback.waitForExistence(timeout: 30)
        let probe = element(in: app, identifier: "chat-recovery-state")
        XCTAssertTrue(
            playbackVisible,
            "The sent user message must render its durable audio embed. " +
                "State: \(probe.value as? String ?? "unavailable")"
        )
        RealAccountUITestSupport.assertAssistantResponds(app: app, timeout: 120)

        let activeChat = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-view-"))
            .firstMatch
        XCTAssertTrue(activeChat.exists)
        let chatID = String(activeChat.identifier.dropFirst("chat-view-".count))
        XCTAssertFalse(chatID.isEmpty)

        app.terminate()
        app.launchArguments = ["--ui-test-prefer-password-login", "--ui-test-expose-chat-ids"]
        app.launch()
        XCTAssertTrue(waitForInitialSyncComplete(in: app, timeout: 35))
        openChatsPanel(in: app)
        let row = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND value == %@", "chat-item-wrapper", "user-chat:\(chatID)"
        )).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "The audio chat must remain in synced history")
        row.tap()
        let restoredUserMessage = RealAccountUITestSupport.accessibilityElement(
            in: app,
            identifier: "message-user",
            labelContaining: prompt
        )
        XCTAssertTrue(restoredUserMessage.waitForExistence(timeout: 30))
        XCTAssertTrue(
            element(in: app, identifier: "recording-playback-toggle").waitForExistence(timeout: 30),
            "The audio embed must hydrate after cold relaunch"
        )
        XCTAssertTrue(app.otherElements.matching(identifier: "message-assistant").firstMatch.exists)
        XCTAssertFalse(textContaining("Upload failed", in: app).exists)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.drafts.preview-persistence
    func testRestoredRecordingDraftShowsAudioCardInsteadOfGenericAttachment() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-test-disable-auth-cache",
            "--ui-test-start-new-chat",
            "--ui-test-welcome-restored-recording"
        ]
        app.launch()

        let skipInterests = app.buttons["guest-interest-skip"]
        if skipInterests.waitForExistence(timeout: 3) {
            skipInterests.tap()
        }

        let summary = app.buttons["message-draft-summary"]
        XCTAssertTrue(summary.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["send-button"].exists)
        summary.tap()
        XCTAssertTrue(element(in: app, identifier: "native-composer-preview-recording-finished")
            .waitForExistence(timeout: 8))
        XCTAssertTrue(element(in: app, identifier: "native-composer-audio-content").exists)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.embeds.gated-send
    func testFinishedRecordingLongPressStaysAliveAndInlineRemoveStillWorks() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-test-disable-auth-cache",
            "--ui-test-start-new-chat",
            // This fixture goes through the production insertion path, including
            // the action callbacks. The restored-markdown-only fixture above is
            // limited to renderer restoration and has no host data with which to
            // bind removal cleanup.
            "--ui-test-welcome-seed-finished-audio"
        ]
        app.launch()

        let skipInterests = app.buttons["guest-interest-skip"]
        if skipInterests.waitForExistence(timeout: 3) {
            skipInterests.tap()
        }

        let card = element(in: app, identifier: "native-composer-preview-recording-finished")
        XCTAssertTrue(card.waitForExistence(timeout: 8))
        card.press(forDuration: 1)

        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertTrue(card.exists, "Long-pressing the hosted recording card must not terminate the app")
        let remove = element(in: app, identifier: "native-composer-preview-action-close")
        XCTAssertTrue(remove.waitForExistence(timeout: 3))
        XCTAssertTrue(remove.isHittable)
        remove.tap()
        XCTAssertTrue(waitForAbsence(card))
    }

    // contract-test: direct surface=gui.apple assertions=message-input.actions.visibility,message-input.recording.lifecycle
    func testIdleWelcomeComposerShowsAiAndMicAndRecordsWithoutKeyboard() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-test-disable-auth-cache",
            "--ui-test-start-new-chat",
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-simulated-recording"
        ]
        app.launch()

        let skipInterests = app.buttons["guest-interest-skip"]
        if skipInterests.waitForExistence(timeout: 3) {
            skipInterests.tap()
        }

        XCTAssertTrue(element(in: app, identifier: "message-input-idle-actions").waitForExistence(timeout: 5))
        let recordButton = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(recordButton.isHittable)
        XCTAssertFalse(app.keyboards.firstMatch.exists)

        let screenshotAttachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshotAttachment.name = "Idle welcome composer AI and microphone controls"
        screenshotAttachment.lifetime = .keepAlways
        add(screenshotAttachment)

        recordButton.tap()
        XCTAssertTrue(element(in: app, identifier: "record-overlay").waitForExistence(timeout: 5))
        XCTAssertFalse(app.keyboards.firstMatch.waitForExistence(timeout: 2))
    }

    // contract-test: direct surface=gui.apple assertions=message-input.actions.visibility,message-input.recording.lifecycle
    func testIdleChatComposerShowsAiAndMicWithoutOpeningKeyboard() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "chat-opening", "--ui-test-chat-mic-granted", "--ui-test-simulated-recording"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "chat-opening"
        app.launch()

        XCTAssertTrue(app.staticTexts["Native Chat Opening Preview"].waitForExistence(timeout: 12))
        XCTAssertTrue(element(in: app, identifier: "message-input-idle-actions").waitForExistence(timeout: 5))
        let recordButton = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(recordButton.isHittable)
        XCTAssertFalse(app.keyboards.firstMatch.exists)

        recordButton.tap()
        XCTAssertTrue(element(in: app, identifier: "record-overlay").waitForExistence(timeout: 5))
        XCTAssertFalse(app.keyboards.firstMatch.waitForExistence(timeout: 2))
    }

    // contract-test: direct surface=gui.apple assertions=message-input.actions.visibility,message-input.recording.lifecycle
    func testSignedOutWelcomeSingleTapStartsRecordingUntilExplicitCancel() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-simulated-recording"
        ])

        let recordButton = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(recordButton.waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        recordButton.tap()

        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 5))
        XCTAssertEqual(
            app.descendants(matching: .any)
                .matching(NSPredicate(format: "identifier == %@", "record-overlay"))
                .count,
            1,
            "A tap must start exactly one recording overlay"
        )
        assertCompactRecordingBar(in: app)
        XCTAssertTrue(element(in: app, identifier: "record-cancel-button").isHittable)
        XCTAssertFalse(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        XCTAssertEqual(overlay.frame.height, 48, accuracy: 1)
        let messageField = element(in: app, identifier: "message-field")
        XCTAssertTrue(messageField.exists, "The welcome composer must stay mounted beneath its recording panel")
        XCTAssertTrue(
            messageField.frame.intersects(overlay.frame),
            "The 48pt compact recording bar must occupy the actual welcome composer instead of a detached preview"
        )
        let screenshotAttachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshotAttachment.name = "Actual welcome composer recording overlay"
        screenshotAttachment.lifetime = .keepAlways
        add(screenshotAttachment)

        element(in: app, identifier: "record-cancel-button").tap()
        XCTAssertTrue(waitForAbsence(overlay))
        XCTAssertFalse(app.keyboards.firstMatch.waitForExistence(timeout: 2))
        XCTAssertFalse(element(in: app, identifier: "native-composer-preview-recording-finished").exists)
        XCTAssertTrue(element(in: app, identifier: "message-field").isHittable)
        messageField.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.embeds.gated-send
    func testSignedOutWelcomeHoldReleaseInsertsRecordingPreview() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-simulated-recording"
        ])

        let recordButton = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(recordButton.waitForExistence(timeout: 5))
        recordButton.press(forDuration: 0.6)

        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 5))
        XCTAssertTrue(element(in: app, identifier: "record-finish-button").isHittable)
        element(in: app, identifier: "record-finish-button").tap()

        XCTAssertTrue(element(in: app, identifier: "native-composer-preview-recording-finished").waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5),
                      "Finishing recording must reopen the editor")
        XCTAssertFalse(element(in: app, identifier: "message-draft-summary").exists)
        XCTAssertFalse(element(in: app, identifier: "pending-composer-embed").exists)
        XCTAssertTrue(textContaining("recording", in: app).waitForExistence(timeout: 5))
        XCTAssertFalse(textContaining("```json", in: app).exists)
        XCTAssertTrue(app.buttons["send-button"].waitForExistence(timeout: 5))
        // The field's center is occupied by the 200pt audio card. Tap the
        // editor's empty line below it, which is where typing should focus.
        let editor = element(in: app, identifier: "message-editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.94)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.focus.guest-welcome-suppression
    func testChatRecordingOverlayNeverShowsSoftwareKeyboard() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "chat-opening",
            "--ui-test-chat-mic-granted",
            "--ui-test-simulated-recording"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "chat-opening"
        app.launch()

        XCTAssertTrue(app.staticTexts["Native Chat Opening Preview"].waitForExistence(timeout: 12))
        let editor = element(in: app, identifier: "message-editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.tap()

        element(in: app, identifier: "record-audio-button").tap()
        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 5))
        XCTAssertFalse(app.keyboards.firstMatch.waitForExistence(timeout: 3))

        element(in: app, identifier: "record-cancel-button").tap()
        XCTAssertTrue(waitForAbsence(overlay))
        XCTAssertFalse(app.keyboards.firstMatch.waitForExistence(timeout: 2))
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle
    func testFirstTapRecordsAfterMicrophonePermissionIsGranted() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-mic-request-granted",
            "--ui-test-welcome-simulated-recording"
        ])

        let recordButton = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(recordButton.waitForExistence(timeout: 5))
        recordButton.tap()

        XCTAssertTrue(element(in: app, identifier: "record-overlay").waitForExistence(timeout: 5))
        element(in: app, identifier: "record-finish-button").tap()

        XCTAssertTrue(
            element(in: app, identifier: "native-composer-preview-recording-finished").waitForExistence(timeout: 5),
            "The first tap should continue recording after permission is granted"
        )
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.embeds.gated-send
    func testFailedRecordingOutputNeverCreatesFinishedWelcomeEmbed() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-recording-output-failure"
        ])

        element(in: app, identifier: "record-audio-button").tap()
        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 5))
        element(in: app, identifier: "record-finish-button").tap()

        XCTAssertTrue(waitForAbsence(overlay))
        XCTAssertFalse(element(in: app, identifier: "native-composer-preview-recording-finished").exists)
        XCTAssertFalse(element(in: app, identifier: "pending-composer-embed").exists)
        XCTAssertFalse(app.buttons["send-button"].exists)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle,message-input.embeds.gated-send,message-input.privacy-context
    func testGuestRecordingKeepsPlayableLocalPreviewWithoutDurableIdentity() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-guest-local-recording"
        ])

        element(in: app, identifier: "record-audio-button").tap()
        XCTAssertTrue(element(in: app, identifier: "record-overlay").waitForExistence(timeout: 5))
        element(in: app, identifier: "record-finish-button").tap()

        let preview = element(in: app, identifier: "native-composer-preview-recording-finished")
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        XCTAssertEqual(preview.value as? String, "local-preview-no-durable-id")
        XCTAssertFalse(element(in: app, identifier: "pending-composer-embed").exists)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.focus.guest-welcome-suppression,message-input.recording.lifecycle
    func testRecordRequestLaunchStartsWelcomeRecordingOverlay() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--ui-test-disable-auth-cache",
            "--ui-test-start-recording",
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-simulated-recording"
        ]
        app.launch()

        let skipInterests = app.buttons["guest-interest-skip"]
        if skipInterests.waitForExistence(timeout: 3) {
            skipInterests.tap()
        }

        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 8))
        assertCompactRecordingBar(in: app)
        XCTAssertTrue(element(in: app, identifier: "record-finish-button").waitForExistence(timeout: 2))
        XCTAssertFalse(app.keyboards.firstMatch.exists, "The voice quick action must behave like a microphone tap")
        XCTAssertEqual(overlay.frame.height, 48, accuracy: 1, "The voice quick action must use the web compact recording bar")
        assertWelcomeSuppressedAndComposerUsable(in: app)

        element(in: app, identifier: "record-cancel-button").tap()

        XCTAssertTrue(waitForAbsence(overlay))
        XCTAssertTrue(
            element(in: app, identifier: "message-input-idle-actions").waitForExistence(timeout: 5),
            "Cancel must restore the compact idle composer"
        )
        XCTAssertFalse(element(in: app, identifier: "message-input-fullscreen-button").exists)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle
    func testSignedOutWelcomeRecordingCancelDoesNotInsertPreview() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-simulated-recording",
            "--ui-test-welcome-force-keyboard-recording-overlay"
        ])

        XCTAssertTrue(element(in: app, identifier: "record-overlay").waitForExistence(timeout: 5))
        assertCompactRecordingBar(in: app)
        XCTAssertTrue(element(in: app, identifier: "record-cancel-button").waitForExistence(timeout: 2))

        element(in: app, identifier: "record-cancel-button").tap()

        XCTAssertTrue(waitForAbsence(element(in: app, identifier: "record-overlay")))
        XCTAssertFalse(element(in: app, identifier: "native-composer-preview-recording-finished").exists)
        XCTAssertFalse(element(in: app, identifier: "pending-composer-embed").exists)
    }

    // contract-test: direct surface=gui.apple assertions=message-input.recording.lifecycle
    func testSignedOutWelcomePointerReleaseDoesNotFinishOrCancelRecording() throws {
        let app = launchFocusedWelcomeComposer(extraArguments: [
            "--ui-test-welcome-mic-granted",
            "--ui-test-welcome-simulated-recording"
        ])

        let recordButton = element(in: app, identifier: "record-audio-button")
        XCTAssertTrue(recordButton.waitForExistence(timeout: 5))
        let start = recordButton.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let end = recordButton.coordinate(withNormalizedOffset: CGVector(dx: -5.0, dy: 0.5))
        start.press(forDuration: 0.35, thenDragTo: end)

        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 5))
        XCTAssertFalse(element(in: app, identifier: "native-composer-preview-recording-finished").exists)
        XCTAssertFalse(element(in: app, identifier: "pending-composer-embed").exists)

        element(in: app, identifier: "record-cancel-button").tap()
        XCTAssertTrue(waitForAbsence(overlay))
    }

    // contract-test: direct surface=gui.apple assertions=message-input.actions.visibility,message-input.recording.lifecycle
    func testRecordButtonAndForcedOverlayMatchContractStructure() throws {
        let app = XCUIApplication()

        app.launchArguments = ["--dev-preview", "chat-opening-recording"]
        app.launchEnvironment["DEV_PREVIEW"] = "chat-opening-recording"
        app.launch()

        XCTAssertTrue(app.staticTexts["Native Chat Opening Preview"].waitForExistence(timeout: 12))
        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 2))
        XCTAssertEqual(
            overlay.frame.height,
            220,
            accuracy: 1,
            "The native recording surface must match MessageInput's fixed 220px web contract"
        )
        let releaseText = element(in: app, identifier: "release-text")
        XCTAssertTrue(releaseText.waitForExistence(timeout: 2))
        XCTAssertTrue(releaseText.label.localizedCaseInsensitiveContains("Recording"), "Expected pointer overlay recording text; label=\(releaseText.label)")
        XCTAssertTrue(element(in: app, identifier: "record-shortcuts").waitForExistence(timeout: 2))
        XCTAssertTrue(element(in: app, identifier: "timer-pill").waitForExistence(timeout: 2))
        XCTAssertTrue(element(in: app, identifier: "record-action-buttons").waitForExistence(timeout: 2))
        XCTAssertTrue(element(in: app, identifier: "record-cancel-button").waitForExistence(timeout: 2))
        XCTAssertTrue(element(in: app, identifier: "record-finish-button").waitForExistence(timeout: 2))

        let controls = element(in: app, identifier: "record-controls")
        XCTAssertTrue(controls.waitForExistence(timeout: 2))
        XCTAssertGreaterThanOrEqual(
            controls.frame.height,
            44,
            "The 41pt web control visuals must retain Apple minimum touch targets"
        )
        XCTAssertTrue(element(in: app, identifier: "record-cancel-button").isHittable)
        XCTAssertTrue(element(in: app, identifier: "record-finish-button").isHittable)
        let fieldMatches = app.descendants(matching: .any).matching(identifier: "message-field")
        XCTAssertEqual(fieldMatches.count, 1, "Recording geometry must resolve one active field")
        let field = fieldMatches.firstMatch
        XCTAssertEqual(overlay.frame.minX, field.frame.minX, accuracy: 1)
        XCTAssertEqual(overlay.frame.maxX, field.frame.maxX, accuracy: 1)
        XCTAssertEqual(controls.frame.minX - overlay.frame.minX,
                       overlay.frame.maxX - controls.frame.maxX, accuracy: 1,
                       "Recording controls must have equal horizontal inset")
        for identifier in ["timer-pill", "record-cancel-button", "record-finish-button"] {
            let control = element(in: app, identifier: identifier)
            XCTAssertTrue(overlay.frame.insetBy(dx: -1, dy: -1).contains(control.frame),
                          "Recording control must remain fully inside the panel: \(identifier)")
        }
        XCTAssertGreaterThanOrEqual(
            controls.frame.minY - releaseText.frame.maxY,
            64,
            "The decorative 64pt waveform track must remain between the release text and controls"
        )
        XCTAssertFalse(element(in: app, identifier: "recording-waveform").exists)

        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = "Message input recording overlay contract state"
        attachment.lifetime = .keepAlways
        add(attachment)

        app.terminate()

        app.launchArguments = ["--dev-preview", "chat-opening", "--ui-test-force-keyboard-recording-overlay"]
        app.launchEnvironment["DEV_PREVIEW"] = "chat-opening"
        app.launchEnvironment["UI_TEST_FORCE_KEYBOARD_RECORDING_OVERLAY"] = "1"
        app.launch()

        XCTAssertTrue(app.staticTexts["Native Chat Opening Preview"].waitForExistence(timeout: 12))
        assertRecordingOverlayCopy(in: app)
        XCTAssertTrue(element(in: app, identifier: "record-cancel-button").waitForExistence(timeout: 2))
        XCTAssertTrue(element(in: app, identifier: "record-finish-button").waitForExistence(timeout: 2))
    }

    // contract-test: supporting surface=gui.apple assertions=message-input.recording.lifecycle
    func testLiveTranscriptKeepsNewestLineInSingleLineRecordingViewport() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "chat-opening",
            "--ui-test-force-recording-overlay",
            "--ui-test-recording-multiline-transcript"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "chat-opening"
        app.launch()

        XCTAssertTrue(app.staticTexts["Native Chat Opening Preview"].waitForExistence(timeout: 12))
        let liveTranscript = element(in: app, identifier: "release-text")
        XCTAssertTrue(liveTranscript.waitForExistence(timeout: 5))
        XCTAssertEqual(liveTranscript.label, "Earlier transcript line\nNewest transcript line")
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "Recording overlay newest live transcript line"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        // The accessibility frame includes the clipped, offscreen transcript
        // flow. The attached rendered screenshot proves the one-line viewport;
        // ChatAudioPipelineTests checks the measured scroll-to-last-line offset.
        XCTAssertTrue(element(in: app, identifier: "record-finish-button").isHittable)
    }

    // contract-test: supporting surface=gui.apple assertions=message-input.recording.lifecycle,message-input.embeds.gated-send,message-input.send.ownership
    func testPendingRecordingShowsRawThenCorrectedTranscriptOnSameComposerNode() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "chat-opening", "--ui-test-seed-recording-raw-pending"]
        app.launchEnvironment["DEV_PREVIEW"] = "chat-opening"
        app.launch()

        XCTAssertTrue(app.staticTexts["Native Chat Opening Preview"].waitForExistence(timeout: 12))
        let pendingCard = element(in: app, identifier: "native-composer-preview-recording-correcting")
        XCTAssertTrue(pendingCard.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Raw realtime transcript"].waitForExistence(timeout: 2))
        XCTAssertTrue(app.buttons["send-button"].isHittable, "Send remains available while the recording atom is blocking")
        XCTAssertEqual(
            app.descendants(matching: .any)
                .matching(NSPredicate(format: "identifier BEGINSWITH %@", "native-composer-preview-recording-"))
                .count,
            1
        )

        XCTAssertTrue(app.staticTexts["Corrected realtime transcript"].waitForExistence(timeout: 10))
        XCTAssertTrue(element(in: app, identifier: "native-composer-preview-recording-finished").exists)
        XCTAssertEqual(
            app.descendants(matching: .any)
                .matching(NSPredicate(format: "identifier BEGINSWITH %@", "native-composer-preview-recording-"))
                .count,
            1,
            "Raw and corrected transcript states must reuse one composer atom"
        )
    }

    private func element(in app: XCUIApplication, identifier: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", identifier))
            .firstMatch
    }

    private func textContaining(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.staticTexts
            .matching(NSPredicate(format: "label CONTAINS[c] %@", text))
            .firstMatch
    }

    // contract-test: supporting surface=gui.apple assertions=message-input.audio.live-editor-transcript
    private func assertCompactRecordingBar(in app: XCUIApplication,
                                           file: StaticString = #filePath, line: UInt = #line) {
        let overlay = element(in: app, identifier: "record-overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 2), file: file, line: line)
        XCTAssertEqual(overlay.frame.height, 48, accuracy: 1,
                       "Composer recording bar must match the web compact 48px bar", file: file, line: line)
        XCTAssertTrue(element(in: app, identifier: "record-cancel-button").isHittable, file: file, line: line)
        XCTAssertTrue(element(in: app, identifier: "record-finish-button").isHittable, file: file, line: line)
        XCTAssertFalse(element(in: app, identifier: "timer-pill").exists,
                       "Compact bar hides the timer pill", file: file, line: line)
        XCTAssertFalse(element(in: app, identifier: "record-shortcuts").exists,
                       "Compact bar hides the shortcut hint", file: file, line: line)
    }

    private func assertRecordingOverlayCopy(in app: XCUIApplication) {
        let releaseText = element(in: app, identifier: "release-text")
        XCTAssertTrue(releaseText.waitForExistence(timeout: 2))
        XCTAssertTrue(
            releaseText.label.localizedCaseInsensitiveContains("Recording"),
            "Expected release text to match web recording label; label=\(releaseText.label)"
        )

        let shortcuts = element(in: app, identifier: "record-shortcuts")
        XCTAssertTrue(shortcuts.waitForExistence(timeout: 2))
        XCTAssertTrue(
            shortcuts.label.localizedCaseInsensitiveContains("Enter") &&
            shortcuts.label.localizedCaseInsensitiveContains("Escape"),
            "Expected web shortcut copy in record-shortcuts; label=\(shortcuts.label)"
        )
    }

    private func assertWelcomeSuppressedAndComposerUsable(in app: XCUIApplication) {
        XCTAssertFalse(element(in: app, identifier: "daily-inspiration-card").exists)
        XCTAssertFalse(element(in: app, identifier: "guest-interest-tags").exists)
        XCTAssertFalse(element(in: app, identifier: "welcome-chat-cards-carousel").exists)

        let messageField = element(in: app, identifier: "message-field")
        XCTAssertTrue(messageField.waitForExistence(timeout: 2))
        XCTAssertTrue(messageField.isHittable, "Message input must remain mounted and hittable while welcome UI is suppressed")
    }

    private func waitForAbsence(_ element: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let predicate = NSPredicate(format: "exists == false")
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: element)
        return XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed
    }

    private func waitForInitialSyncComplete(in app: XCUIApplication, timeout: TimeInterval) -> Bool {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ AND value == %@", "chat-sync-complete", "true"))
            .firstMatch
            .waitForExistence(timeout: timeout)
    }

    private func openChatsPanel(in app: XCUIApplication) {
        let toggle = app.buttons["sidebar-toggle"]
        let rows = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND (value == %@ OR value BEGINSWITH %@)",
            "chat-item-wrapper", "user-chat", "user-chat:"
        ))
        for _ in 0..<3 where !rows.firstMatch.exists {
            guard toggle.waitForExistence(timeout: 3) else { break }
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = rows.firstMatch.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 15))
    }

    private func launchFocusedWelcomeComposer(extraArguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-test-disable-auth-cache", "--ui-test-start-new-chat"] + extraArguments
        app.launch()

        let skipInterests = app.buttons["guest-interest-skip"]
        if skipInterests.waitForExistence(timeout: 12) {
            skipInterests.tap()
        }

        if !extraArguments.contains("--ui-test-welcome-force-keyboard-recording-overlay") {
            let editor = waitForMessageEditor(in: app)
            editor.tap()
        }
        XCTAssertTrue(element(in: app, identifier: "record-audio-button").waitForExistence(timeout: 5))
        return app
    }

    private func waitForMessageEditor(in app: XCUIApplication) -> XCUIElement {
        let candidates = [element(in: app, identifier: "message-editor")]

        for candidate in candidates where candidate.waitForExistence(timeout: 5) {
            return candidate
        }

        XCTFail("Expected welcome message editor to exist. Visible UI: \(app.debugDescription)")
        return candidates[0]
    }
}
