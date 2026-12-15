// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.chat.call-strip-layout, video-call.privacy.first-call-warning
import XCTest

@MainActor
final class NativeVoiceCallControlsUITests: XCTestCase {
    #if os(iOS)
    // contract-test: supporting surface=gui.apple assertions=video-call.chat.launch-and-provider
    func testSignedInWelcomeCallReachesProviderReadyAndHangsUp() throws {
        continueAfterFailure = false
        let credentials = try RealAccountTestCredentials.fromEnvironment()
        let (app, _) = signInAndStartCall(credentials: credentials, serverKind: "development")
        defer { app.terminate() }
        finishCall(app)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.fast-voice-handoff,video-call.audio.authenticated-playback-socket,assistant-speech.playback.fast-call-order
    func testIsolatedSignedInCallPlaysSpokenReply() throws {
        continueAfterFailure = false
        let settings = RealAccountTestCredentials.configurationValue
        guard let host = settings("OPENMATES_ISOLATED_VOICE_HOST") else {
            throw XCTSkip("Requires the protected isolated voice lane")
        }
        let pcm = try XCTUnwrap(settings("OPENMATES_TEST_VOICE_PCM"))
        let ingress = try XCTUnwrap(settings("OPENMATES_ISOLATED_VOICE_TRAFFIC_TOKEN"))
        let scenario = settings("OPENMATES_ISOLATED_VOICE_CASE") ?? "simple"
        let savedChatID = settings("OPENMATES_ISOLATED_VOICE_CHAT_ID")
        XCTAssertTrue(["simple", "search", "coding", "overview"].contains(scenario))
        if scenario == "coding" || scenario == "overview" {
            XCTAssertNotNil(savedChatID.flatMap { UUID(uuidString: $0) }, "Use a saved authorized Project chat")
        } else {
            XCTAssertNil(savedChatID, "Use a new chat for the greeting and search cases")
        }
        XCTAssertTrue(host.hasSuffix(".e2b.app"), "The proof account belongs only to the isolated backend")
        let stimulus = try XCTUnwrap(Data(base64Encoded: pcm), "A spoken PCM fixture is required")
        XCTAssertTrue((100...80_000).contains(stimulus.count) && stimulus.count.isMultiple(of: 2))
        var fixtureEnvironment = [
            "OPENMATES_SERVER_DOMAIN": host,
            "OPENMATES_ISOLATED_VOICE_TRAFFIC_TOKEN": ingress,
        ]
        // Keep individual XCTest launch-environment values small. The entire
        // synthetic sentence can exceed limits in the simulator launch channel.
        let encoded = Array(pcm.utf8)
        let chunkOffsets = Array(stride(from: 0, to: encoded.count, by: 4_096))
        fixtureEnvironment["OPENMATES_TEST_VOICE_PCM_CHUNKS"] = String(chunkOffsets.count)
        for (index, offset) in chunkOffsets.enumerated() {
            fixtureEnvironment["OPENMATES_TEST_VOICE_PCM_\(index)"] =
                String(decoding: encoded[offset..<min(offset + 4_096, encoded.count)], as: UTF8.self)
        }
        let credentials = try RealAccountTestCredentials.fromEnvironment()
        let (app, previousReplyCount) = signInAndStartCall(credentials: credentials, serverKind: "self_hosted",
                                                          savedChatID: savedChatID, launchEnvironment: fixtureEnvironment,
                                                          captureReady: false)
        defer { app.terminate() }
        // XCTest's accessibility snapshots contend with the live app while the
        // short fixture speaks. Let the app record the real PCM playback timing
        // before asking XCTest to repeatedly inspect its chat hierarchy.
        RunLoop.current.run(until: Date().addingTimeInterval(8))
        let replies = app.descendants(matching: .any).matching(identifier: "message-assistant")
        let reply = replies.element(boundBy: previousReplyCount)
        XCTAssertTrue(reply.waitForExistence(timeout: 60), "Expected a real assistant reply to the spoken user turn")
        let complete = RealAccountUITestSupport.accessibilityElement(in: app, identifier: "assistant-response-feedback")
        XCTAssertTrue(complete.waitForExistence(timeout: 45), "The spoken turn must finish in the normal chat")
        XCTAssertEqual(replies.count, previousReplyCount + 1, "The opener and completed answer share one chat message")
        XCTAssertGreaterThan(reply.label.count, 8, "The persisted reply must contain readable text")
        if scenario == "search" {
            let activity = app.buttons.matching(identifier: "assistant-activity-toggle")
                .matching(NSPredicate(format: "label CONTAINS[c] %@", "web")).firstMatch
            XCTAssertTrue(activity.waitForExistence(timeout: 15), "The spoken search must show the saved Web activity")
            let search = app.buttons.matching(identifier: "embed-preview")
                .matching(NSPredicate(format: "label CONTAINS[c] %@", "search")).firstMatch
            if !search.exists { activity.tap() }
            XCTAssertTrue(search.waitForExistence(timeout: 15), "The spoken search must retain its Web result card")
        } else if scenario == "coding" {
            let edit = app.buttons.matching(identifier: "embed-preview")
                .matching(NSPredicate(format: "label CONTAINS[c] %@", "menu.html")).firstMatch
            XCTAssertTrue(edit.waitForExistence(timeout: 15), "The spoken Project edit must retain its code card")
            let models = app.descendants(matching: .any).matching(identifier: "message-model-attribution")
            XCTAssertTrue(models.allElementsBoundByIndex.last?.label.localizedCaseInsensitiveContains("Sonnet 5.5") == true,
                          "The Project edit must use the normal Sonnet pipeline")
        } else if scenario == "overview" {
            XCTAssertTrue(reply.label.localizedCaseInsensitiveContains("garden party"),
                          "The overview must include the authorized Project context")
        }
        // Keep the call alive while the PCM render callback and the recording
        // finish. The lane independently requires the first audible buffer.
        RunLoop.current.run(until: Date().addingTimeInterval(scenario == "simple" ? 4 : 30))
        retainScreenshot(app, name: "Signed-in isolated voice reply in chat")
        finishCall(app)
    }

    private func signInAndStartCall(credentials: RealAccountTestCredentials, serverKind: String,
                                    savedChatID: String? = nil,
                                    launchEnvironment: [String: String] = [:],
                                    captureReady: Bool = true) -> (XCUIApplication, Int) {
        RealAccountUITestSupport.installNotificationPermissionHandler(on: self)
        var arguments = ["--ui-test-open-login", "--ui-test-read-only-performance"]
        arguments.append(savedChatID == nil ? "--ui-test-start-new-chat" : "--ui-test-expose-chat-ids")
        let app = RealAccountUITestSupport.launchApp(disableAuthCache: true,
            extraArguments: arguments, launchEnvironment: launchEnvironment)
        let accountProbe = app.descendants(matching: .any)
        let expectedProfile = "server-kind=\(serverKind)"
        let selectedProfile = accountProbe.matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@",
            "read-only-responsiveness-metrics", expectedProfile
        )).firstMatch
        XCTAssertTrue(selectedProfile.waitForExistence(timeout: 10), "Only sign in on the expected server")
        let signedInAccount = accountProbe.matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@ AND NOT (label CONTAINS %@)",
            "read-only-responsiveness-metrics", expectedProfile, "account-hash=none"
        )).firstMatch
        RealAccountUITestSupport.logIn(app: app, credentials: credentials, authenticated: signedInAccount)
        XCTAssertTrue(signedInAccount.waitForExistence(timeout: 30), "Voice proof requires a signed-in account")
        if let savedChatID {
            let row = accountProbe.matching(NSPredicate(format: "identifier == %@ AND value == %@",
                "chat-item-wrapper", "user-chat:\(savedChatID)")).firstMatch
            if !row.isHittable { app.buttons["sidebar-toggle"].tap() }
            XCTAssertTrue(row.waitForExistence(timeout: 25), "The saved Project chat must sync")
            row.tap()
            XCTAssertTrue(accountProbe.matching(identifier: "chat-view-\(savedChatID)").firstMatch
                .waitForExistence(timeout: 25), "The call must start in the saved Project chat")
            XCTAssertTrue(RealAccountUITestSupport.accessibilityElement(in: app, identifier: "assistant-response-feedback")
                .waitForExistence(timeout: 25), "The saved Project context must be loaded before the call")
        }
        let previousReplyCount = accountProbe.matching(identifier: "message-assistant").count
        let start = app.buttons["voice-call-start"]
        RealAccountUITestSupport.resolveStartupNotificationPrompt()
        let startReady = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            start.exists && start.isEnabled && start.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [startReady], timeout: 45), .completed)
        start.tap()

        let consent = app.buttons["voice-call-consent-continue"]
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let microphone = springboard.alerts.containing(NSPredicate(
            format: "label CONTAINS[c] %@", "microphone")).firstMatch

        // The app disables mute during connection and enables it after the provider's ready frame.
        let mute = app.buttons["voice-call-mute"]
        let nextAction = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            consent.isHittable || microphone.exists || (mute.exists && mute.isEnabled)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [nextAction], timeout: 25), .completed,
            "The call must present consent or microphone permission, or reach provider ready")
        if consent.isHittable {
            consent.tap()
            let consentSaved = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                microphone.exists || (mute.exists && mute.isEnabled)
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [consentSaved], timeout: 25), .completed,
                "Saving call consent must allow microphone activation")
        }
        if microphone.exists { microphone.buttons["Allow"].tap() }
        let callError = app.staticTexts["voice-call-error"]
        let connectedOrFailed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (mute.exists && mute.isEnabled) || callError.exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [connectedOrFailed], timeout: 25), .completed,
            "The authenticated new-chat call must reach provider ready")
        if callError.exists { XCTFail("Native call ended before provider ready: \(callError.label)") }
        XCTAssertTrue(mute.exists && mute.isEnabled, "The provider-ready call must offer microphone mute")
        if captureReady { retainScreenshot(app, name: "Signed-in iPhone voice call ready") }
        return (app, previousReplyCount)
    }

    private func finishCall(_ app: XCUIApplication) {
        let hangup = app.buttons["voice-call-hangup"]
        XCTAssertTrue(hangup.isHittable)
        hangup.tap()
        XCTAssertTrue(app.buttons["voice-call-mute"].waitForNonExistence(timeout: 10), "Hang up must close the live controls")
    }

    private func retainScreenshot(_ app: XCUIApplication, name: String) {
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = name
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }
    #endif

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.call-strip-layout
    // contract-test: supporting surface=gui.apple assertions=video-call.chat.call-strip-layout
    func testProductionControlsMuteAndHangUp() {
        let app = launch(variant: "native-voice-call")
        let bar = app.otherElements["voice-call-bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        XCTAssertEqual(bar.frame.height, 68, accuracy: 1)
        let mute = app.buttons["voice-call-mute"]
        XCTAssertEqual(mute.frame.width, 44, accuracy: 1)
        XCTAssertEqual(mute.label, "Mute")
        mute.tap()
        expectation(for: NSPredicate(format: "label == %@", "Unmute"), evaluatedWith: mute)
        waitForExpectations(timeout: 3)
        XCTAssertEqual(mute.value as? String, "Microphone muted")
        XCTAssertFalse(app.buttons["voice-call-minimize"].exists)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "Native voice call controls muted fixture"; screenshot.lifetime = .keepAlways; add(screenshot)
        app.buttons["voice-call-hangup"].tap()
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: bar)
        waitForExpectations(timeout: 3)
    }
    // contract-test: supporting surface=gui.apple assertions=video-call.video.input-and-output,video-call.video.apple-screen-share
    // contract-test: supporting surface=gui.apple assertions=video-call.chat.call-strip-layout
    func testLiveControlsShowVideoAndScreenShareForWebComparison() {
        let app = launch(variant: "native-voice-call")
        let bar = app.otherElements["voice-call-bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        let video = app.buttons["voice-call-video"]
        XCTAssertTrue(video.waitForExistence(timeout: 3))
        XCTAssertEqual(video.frame.width, 44, accuracy: 1)
        XCTAssertGreaterThanOrEqual(video.frame.minY, bar.frame.minY - 0.5)
        XCTAssertLessThanOrEqual(video.frame.maxY, bar.frame.maxY + 0.5)
        // Web grid order: video at the left edge, duration + waveform centered, hang-up at the right edge.
        let timer = app.buttons["voice-call-return"], mute = app.buttons["voice-call-mute"]
        let hangup = app.buttons["voice-call-hangup"]
        XCTAssertLessThan(video.frame.minX - bar.frame.minX, 20)
        XCTAssertLessThan(bar.frame.maxX - hangup.frame.maxX, 20)
        XCTAssertLessThan(timer.frame.maxX, mute.frame.minX + 0.5)
        // The duration + waveform group is centered: equal room on both sides of it.
        // The mic sits at the waveform's middle, so the waveform ends as far right of it as it starts left.
        let waveRight = mute.frame.midX + (mute.frame.midX - timer.frame.maxX)
        XCTAssertEqual(timer.frame.minX - bar.frame.minX, bar.frame.maxX - waveRight, accuracy: 12)
        #if os(iOS)
        let share = app.buttons["voice-call-screen-share"]
        XCTAssertTrue(share.waitForExistence(timeout: 3))
        XCTAssertEqual(share.frame.width, 44, accuracy: 1)
        XCTAssertLessThan(video.frame.maxX, share.frame.minX + 0.5)
        XCTAssertLessThan(share.frame.maxX, timer.frame.minX + 0.5)
        #endif
        let live = XCTAttachment(screenshot: app.screenshot())
        live.name = "parity-live-call-controls-390"; live.lifetime = .keepAlways; add(live)
    }
    // contract-test: supporting surface=gui.apple assertions=video-call.privacy.first-call-warning
    // contract-test: direct surface=gui.apple assertions=video-call.chat.call-strip-layout
    func testCallStripSitsBelowHeaderAtRestAndPinsWithMoreAndCloseWhenScrolled() {
        let app = launch(variant: "native-voice-call-chat")
        let header = app.descendants(matching: .any)["chat-header-banner"]
        let bar = app.otherElements["voice-call-bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        XCTAssertTrue(header.exists)
        XCTAssertGreaterThanOrEqual(bar.frame.minY, header.frame.maxY - 0.5, "strip sits directly beneath the header at rest")
        XCTAssertLessThan(bar.frame.minY - header.frame.maxY, 24)
        XCTAssertFalse(app.buttons["voice-call-more"].exists)
        XCTAssertFalse(app.buttons["voice-call-close-chat"].exists)
        let restDuration = app.buttons["voice-call-return"]
        XCTAssertTrue(restDuration.exists)
        let restDurationWidth = restDuration.frame.width
        let rest = XCTAttachment(screenshot: app.screenshot())
        rest.name = "parity-strip-rest"; rest.lifetime = .keepAlways; add(rest)
        for _ in 0..<4 where !app.buttons["voice-call-more"].exists {
            app.swipeUp(velocity: .slow)
        }
        let more = app.buttons["voice-call-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        let pinned = app.otherElements["voice-call-bar"]
        XCTAssertLessThan(pinned.frame.minY - app.windows.firstMatch.frame.minY, 140, "strip stays at the top of the viewport")
        let video = app.buttons["voice-call-video"], hangup = app.buttons["voice-call-hangup"]
        let close = app.buttons["voice-call-close-chat"]
        XCTAssertTrue(close.exists)
        XCTAssertLessThan(more.frame.maxX, video.frame.minX + 0.5, "More comes before Video")
        XCTAssertLessThan(hangup.frame.maxX, close.frame.minX + 0.5, "Close comes after Hang up")
        XCTAssertEqual(app.otherElements.matching(identifier: "voice-call-bar").count, 1, "controls are not duplicated")
        // Phone width: the pinned strip keeps the full duration readable (no "0…" truncation).
        let duration = app.buttons["voice-call-return"]
        XCTAssertTrue(duration.exists)
        XCTAssertGreaterThanOrEqual(duration.frame.width, restDurationWidth - 0.5,
            "duration keeps its full at-rest width while pinned")
        XCTAssertFalse(app.buttons["voice-call-screen-share"].exists, "screen share leaves the pinned strip unless a share runs")
        let fixed = XCTAttachment(screenshot: app.screenshot())
        fixed.name = "parity-strip-pinned"; fixed.lifetime = .keepAlways; add(fixed)
    }
    // contract-test: direct surface=gui.apple assertions=video-call.chat.fixed-binding
    func testHeaderPillReplacesBrandWhileBoundChatIsClosedAndReturnsToIt() {
        let app = launch(variant: "native-voice-call-header-pill")
        let pill = app.buttons["voice-call-pill"]
        XCTAssertTrue(pill.waitForExistence(timeout: 10))
        XCTAssertTrue(pill.isHittable)
        let header = app.descendants(matching: .any)["fixture-global-header"]
        XCTAssertTrue(header.exists)
        XCTAssertTrue(header.frame.contains(CGPoint(x: pill.frame.midX, y: pill.frame.midY)), "pill sits in the header brand slot")
        XCTAssertFalse(app.descendants(matching: .any)["fixture-header-brand"].exists, "pill replaces the brand mark")
        XCTAssertEqual(app.descendants(matching: .any)["voice-call-pill-timer"].label, "00:15")
        XCTAssertGreaterThanOrEqual(pill.frame.height, 40)
        XCTAssertFalse(app.otherElements["voice-call-bar"].exists, "no floating call bar while the pill shows")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "parity-header-pill-390"; shot.lifetime = .keepAlways; add(shot)
        pill.tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat-header-banner"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.otherElements["voice-call-bar"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.otherElements.matching(identifier: "voice-call-bar").count, 1, "the chat strip takes over")
        XCTAssertTrue(app.descendants(matching: .any)["fixture-header-brand"].waitForExistence(timeout: 5), "brand returns")
        XCTAssertFalse(app.buttons["voice-call-pill"].exists)
        let returned = XCTAttachment(screenshot: app.screenshot())
        returned.name = "parity-header-pill-returned-390"; returned.lifetime = .keepAlways; add(returned)
    }
    // contract-test: direct surface=gui.apple assertions=video-call.chat.fixed-binding
    func testCallStaysLiveAndTurnLandsInCallChatWhileAnotherChatIsOpen() {
        let app = launch(variant: "native-voice-call-header-pill")
        let pill = app.buttons["voice-call-pill"]
        XCTAssertTrue(pill.waitForExistence(timeout: 10), "call is live while another chat is open")
        let deliver = app.buttons["fixture-deliver-turn"]
        XCTAssertTrue(deliver.waitForExistence(timeout: 5))
        deliver.tap()
        XCTAssertTrue(pill.exists, "delivering a turn never ends the call")
        pill.tap()
        XCTAssertTrue(app.descendants(matching: .any)["fixture-call-chat-turn"].waitForExistence(timeout: 5),
                      "the turn spoken while away is in the call's chat")
        XCTAssertTrue(app.otherElements["voice-call-bar"].waitForExistence(timeout: 5), "call still live in its chat")
        XCTAssertFalse(app.buttons["voice-call-return"].label.isEmpty)
    }
    // contract-test: supporting surface=gui.apple assertions=video-call.privacy.first-call-warning
    func testConsentBlocksCallControlsUntilExplicitContinue() {
        let app = launch(variant: "native-voice-call-consent")
        XCTAssertTrue(app.otherElements["voice-call-consent"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Mistral")).firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any)["voice-call-consent-terms"].isHittable)
        XCTAssertTrue(app.buttons["voice-call-consent-continue"].isHittable)
        app.buttons["voice-call-consent-continue"].tap()
        XCTAssertTrue(app.otherElements["voice-call-bar"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.otherElements["voice-call-consent"].exists)
        // Fixture cannot prove saved profile consent or actual microphone order.
    }
    private func launch(variant: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "composer", "--dev-preview-variant", variant,
            "--dev-preview-theme", "light", "--dev-preview-width", "390",
            "--ui-test-disable-auth-cache", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch(); return app
    }
}
