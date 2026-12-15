// Shared real-account UI-test helpers.
// contract-test-file: infrastructure
// Keeps credential loading, password + OTP login, TOTP generation, and stable
// chat selectors in one place for native live-dev chat tests. Credentials are
// read only from the XCTest process environment or the local live-test file
// written by scripts/apple_remote.py, and must never be logged or committed.

import CryptoKit
import XCTest
#if os(iOS)
import UIKit
#endif

@MainActor
enum RealAccountUITestSupport {
    struct ProgressiveResponseProof {
        let firstChunkVisibleAt: Date
        let completedAt: Date
    }

    private static let streamingAccessibilitySettleInterval: TimeInterval = 20
    private static let proofResponseSettleInterval: TimeInterval = 35

    static func launchApp(
        preferPasswordLogin: Bool = true,
        disableAuthCache: Bool = false,
        extraArguments: [String] = [],
        launchEnvironment: [String: String] = [:]
    ) -> XCUIApplication {
        let app = XCUIApplication()
        var launchArguments: [String] = []
        if preferPasswordLogin {
            launchArguments.append("--ui-test-prefer-password-login")
        }
        if disableAuthCache {
            launchArguments.append("--ui-test-disable-auth-cache")
        }
        launchArguments.append(contentsOf: extraArguments)
        app.launchArguments = launchArguments
        app.launchEnvironment.merge(launchEnvironment, uniquingKeysWith: { _, override in override })
        app.launch()
        return app
    }

    #if os(iOS)
    // Normal field/edit-menu submission. Clipboard text is never passed to
    // XCTest typeText(), activity names, assertions or attachments.
    static func submitCurrentWatchPairTOTP(app: XCUIApplication,
        credentials: RealAccountTestCredentials, field: XCUIElement,
        submit: XCUIElement) throws {
        let safeWindow = NSPredicate { _, _ in Int(Date().timeIntervalSince1970) % 30 < 25 }
        guard XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: safeWindow, object: nil)], timeout: 8) == .completed else {
            throw XCTSkip("No sufficient current TOTP window")
        }
        guard focusForTextEntry(field, in: app, identifier: "watch-pair-step-up-code") else {
            throw XCTSkip("Normal Watch verification field could not receive focus")
        }
        clearOtpCode(in: field, app: app)
        let priorClipboard = UIPasteboard.general.items
        defer { UIPasteboard.general.items = priorClipboard }
        UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: TOTP.generate(secret: credentials.otpKey)]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(45)])
        field.press(forDuration: 1.1)
        let menuPaste = app.menuItems["Paste"]
        let buttonPaste = app.buttons["Paste"]
        let offersPaste = NSPredicate { _, _ in menuPaste.exists || buttonPaste.exists }
        guard XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: offersPaste, object: nil)], timeout: 3) == .completed else {
            throw XCTSkip("Normal text edit menu did not offer Paste")
        }
        (menuPaste.exists ? menuPaste : buttonPaste).tap()
        let allowPaste = app.alerts.buttons["Allow Paste"]
        if allowPaste.waitForExistence(timeout: 2) { allowPaste.tap() }
        let canSubmit = NSPredicate { _, _ in submit.exists && submit.isEnabled && submit.isHittable }
        if XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: canSubmit, object: nil)], timeout: 3) != .completed {
            app.scrollViews["settings-watch-pair-page"].swipeUp()
        }
        guard XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: canSubmit, object: nil)], timeout: 3) == .completed else {
            clearOtpCode(in: field, app: app)
            throw XCTSkip("Normal Watch verification action is unavailable")
        }
        submit.tap()
        // Production clears the OTP on both success and a handled server error.
        // Clear it through the ordinary field if the response stalls, before
        // allowing the runner to attach a failure screenshot.
        let noVisibleCode = NSPredicate { _, _ in
            !field.exists || !(field.value as? String ?? "").contains(where: \.isNumber)
        }
        guard XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: noVisibleCode, object: nil)], timeout: 10) == .completed else {
            clearOtpCode(in: field, app: app)
            throw XCTSkip("Watch verification did not clear its input after submission")
        }
    }
    #endif

    static func installNotificationPermissionHandler(on testCase: XCTestCase) {
        testCase.addUIInterruptionMonitor(withDescription: "Notification Permission") { alert in
            let allowButtons = [
                alert.buttons["Allow"],
                alert.buttons["Allow Notifications"],
                alert.buttons["OK"]
            ]
            if let button = allowButtons.first(where: { $0.exists }) {
                NativeUITestElementResolution.activate(button)
                return true
            }
            return false
        }
    }

    /// Settle the system notification sheet before passively waiting on app content.
    /// Passive XCTest queries do not invoke UI interruption monitors.
    static func resolveStartupNotificationPrompt(timeout: TimeInterval = 5) {
        #if os(iOS)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let notification = springboard.alerts.containing(NSPredicate(
            format: "label CONTAINS %@ AND label CONTAINS %@",
            "OpenMates", "Would Like to Send You Notifications")).firstMatch
        let allow = notification.buttons["Allow"]
        if allow.waitForExistence(timeout: timeout) { allow.tap() }
        #endif
    }

    // The retained settings subtree can exist while translated beyond the
    // window and disabled. Existence alone does not prove a successful open.
    static func waitForVisibleSettingsHome(in app: XCUIApplication, timeout: TimeInterval = 8) -> Bool {
        let panel = app.otherElements["workspace-settings"].firstMatch
        let menu = app.scrollViews["settings-menu"].firstMatch
        let window = app.windows.firstMatch
        let visible = NSPredicate { _, _ in
            guard panel.exists, panel.isEnabled, menu.exists, menu.isEnabled,
                  window.exists, !panel.frame.isEmpty else { return false }
            return window.frame.insetBy(dx: -1, dy: -1).contains(panel.frame)
                && menu.frame.intersects(window.frame) && menu.isHittable
        }
        return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: visible, object: nil)],
            timeout: timeout) == .completed
    }

    static func logIn(
        app: XCUIApplication,
        credentials: RealAccountTestCredentials,
        submitPasswordUsingKeyboard: Bool = false,
        authenticated: XCUIElement? = nil
    ) {
        let loginSignupButton = app.buttons["header-login-signup-btn"]
        let loginTab = app.buttons["auth-login-tab"]
        if !loginTab.waitForExistence(timeout: 2),
           !loginSignupButton.waitForExistence(timeout: 3),
           let editor = waitForMessageEditor(in: app, timeout: 2),
           editor.isHittable {
            return
        }
        if !loginTab.exists {
            XCTAssertTrue(loginSignupButton.waitForExistence(timeout: 15))
            NativeUITestElementResolution.activate(loginSignupButton)
        }
        XCTAssertTrue(loginTab.waitForExistence(timeout: 10))
        NativeUITestElementResolution.activate(loginTab)

        let emailInput = app.textFields["email-input"]
        let emailVisible = emailInput.waitForExistence(timeout: 10)
        if !emailVisible {
            XCTContext.runActivity(named: "Login tab did not expose email entry") { activity in
                let screenshot = XCTAttachment(screenshot: app.screenshot())
                screenshot.lifetime = .keepAlways
                activity.add(screenshot)
            }
        }
        XCTAssertTrue(emailVisible)
        guard focusAuthField(emailInput, in: app, identifier: "email-input") else { return }
        #if os(macOS)
        app.typeText(credentials.email)
        let continueButton = app.buttons["continue-button"]
        let emailAccepted = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            continueButton.exists && continueButton.isEnabled
        }, object: nil)
        guard XCTWaiter.wait(for: [emailAccepted], timeout: 3) == .completed else {
            XCTFail("Email entry must reach the real form before submitting")
            return
        }
        guard revealAuthControl(continueButton, in: app) else { return }
        NativeUITestElementResolution.activate(continueButton)
        #else
        // The keyboard can cover the button on compact screens.
        app.typeText(credentials.email + "\n")
        #endif

        guard let passwordInput = waitForPasswordInput(app: app),
              focusAuthField(passwordInput, in: app, identifier: "password-input") else { return }
        #if os(iOS)
        if submitPasswordUsingKeyboard {
            // Opt-in for phone readiness: AX snapshots can omit the already
            // focused SecureField. Type exactly once, then invoke its real
            // production onSubmit path; never retry/append based on missing AX.
            app.typeText(credentials.password + "\n")
            submitPasswordAndOtpIfNeeded(app: app, credentials: credentials, passwordAlreadySubmitted: true,
                                         authenticated: authenticated)
            if authenticated == nil { XCTAssertNotNil(waitForMessageEditor(in: app, timeout: 25)) }
            return
        }
        #endif
        app.typeText(credentials.password)
        let loginButton = app.buttons["login-button"]
        let passwordAccepted = NSPredicate { _, _ in
            guard let value = passwordInput.value as? String else { return false }
            return !value.isEmpty && value != passwordInput.placeholderValue && loginButton.isEnabled
        }
        if XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: passwordAccepted, object: nil)], timeout: 2) != .completed {
            // Retry only an empty field: never append a second password to a
            // partially delivered value, and never expose the value in a failure.
            let value = passwordInput.value as? String ?? ""
            if value.isEmpty || value == passwordInput.placeholderValue {
                guard focusAuthField(passwordInput, in: app, identifier: "password-input") else { return }
                app.typeText(credentials.password)
            }
        }
        let entered = XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: passwordAccepted, object: nil)], timeout: 2) == .completed
        XCTAssertTrue(entered, "Password entry must reach the real form before submitting")
        guard entered else { return }

        submitPasswordAndOtpIfNeeded(app: app, credentials: credentials, authenticated: authenticated)

        if authenticated == nil { XCTAssertNotNil(waitForMessageEditor(in: app, timeout: 25)) }
    }

    static func focusAuthField(_ field: XCUIElement, in app: XCUIApplication,
                               identifier: String) -> Bool {
        #if os(macOS)
        // Scroll the real form before clicking. An AppKit field editor may
        // report focus under a different accessibility element.
        guard revealAuthControl(field, in: app) else { return false }
        field.click()
        return true
        #else
        return focusForTextEntry(field, in: app, identifier: identifier)
        #endif
    }

    #if os(macOS)
    /// Auth on the hosted Mac can start with the footer below the viewport.
    /// The same ScrollView contains every password and OTP step.
    static func revealAuthControl(_ control: XCUIElement, in app: XCUIApplication) -> Bool {
        let scroll = app.scrollViews["auth-flow-scroll"].firstMatch
        if control.exists, control.isHittable { return true }
        guard scroll.exists else {
            XCTFail("The authentication scroll view must contain the control")
            return false
        }
        for _ in 0..<6 {
            let viewport = scroll.frame.intersection(app.windows.firstMatch.frame)
            guard !viewport.isEmpty, control.exists else { break }
            let frame = control.frame
            let amount = max(120, viewport.height * 0.5)
            let delta = !frame.isEmpty && frame.midY < viewport.midY ? amount : -amount
            scroll.scroll(byDeltaX: 0, deltaY: delta)
            if control.isHittable { return true }
        }
        XCTFail("The authentication control must scroll into view before activation")
        return false
    }
    #endif

    private static func waitForAuthentication(in app: XCUIApplication, timeout: TimeInterval,
                                              authenticated: XCUIElement?) -> Bool {
        if let authenticated { return authenticated.waitForExistence(timeout: timeout) }
        return waitForMessageEditor(in: app, timeout: timeout) != nil
    }

    #if os(iOS)
    struct SendMateTimingProof {
        let attempt: String
        let eventReceivedMilliseconds: Double
        let reducerAppliedMilliseconds: Double
        let frameOpportunityMilliseconds: Double
        let identityObservedAt: Date
        let actionAt: Date
    }

    static func awaitSelectedMateTiming(app: XCUIApplication, timeout: TimeInterval = 30) throws -> SendMateTimingProof {
        let identities = app.descendants(matching: .any).matching(identifier: "message-sender-name")
        var result: SendMateTimingProof?
        let ready = NSPredicate { _, _ in
            for identity in identities.allElementsBoundByIndex where identity.exists && identity.isHittable && !identity.frame.isEmpty {
                guard let value = identity.value as? String else { continue }
                let fields = Dictionary(value.split(separator: ";").compactMap { part -> (String, String)? in
                    let pair = part.split(separator: "=", maxSplits: 1)
                    return pair.count == 2 ? (String(pair[0]), String(pair[1])) : nil
                }, uniquingKeysWith: { _, last in last })
                guard let attempt = fields["attempt"], UUID(uuidString: attempt) != nil,
                      let actionUnixMs = fields["actionUnixMs"].flatMap(Double.init),
                      let received = fields["mateEventReceived"].flatMap(Double.init),
                      let applied = fields["mateReducerApplied"].flatMap(Double.init),
                      let frame = fields["selectedMateFrameOpportunity"].flatMap(Double.init) else { continue }
                result = .init(attempt: attempt, eventReceivedMilliseconds: received,
                    reducerAppliedMilliseconds: applied, frameOpportunityMilliseconds: frame, identityObservedAt: Date(),
                    actionAt: Date(timeIntervalSince1970: actionUnixMs / 1000))
                return true
            }
            return false
        }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: ready, object: nil)], timeout: timeout), .completed,
            "Expected the same turn's visible, server-authoritative Mate identity and frame opportunity timing")
        let proof = try XCTUnwrap(result)
        XCTAssertGreaterThanOrEqual(proof.eventReceivedMilliseconds, 0)
        XCTAssertGreaterThanOrEqual(proof.reducerAppliedMilliseconds, proof.eventReceivedMilliseconds)
        XCTAssertGreaterThanOrEqual(proof.frameOpportunityMilliseconds, proof.reducerAppliedMilliseconds)
        // No subtraction of login, helper return, XCTest tap or server latency.
        // Rounding to whole milliseconds would incorrectly pass e.g. 1500.9ms.
        XCTAssertLessThanOrEqual(proof.frameOpportunityMilliseconds, 1500,
            "Actual Send action to authoritative Mate frame opportunity exceeded 1500ms; recorded visible frames must corroborate presentation")
        return proof
    }

    static func deferOptionalOfflineModelOffer(app: XCUIApplication, editor: XCUIElement) -> Bool {
        // Use the ordinary, optional Later action. Do not download multi-GB
        // models or dismiss authentication, consent or security prompts.
        let later = app.buttons["offline-ai-later"]
        guard later.waitForExistence(timeout: 3) else { return true }
        guard later.isHittable else {
            XCTFail("The optional offline-model Later action is not reachable")
            return false
        }
        later.tap()
        let dismissed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: later)
        guard XCTWaiter.wait(for: [dismissed], timeout: 5) == .completed else {
            XCTFail("The optional offline-model offer did not dismiss through Later")
            return false
        }
        return focusForTextEntry(editor, in: app, identifier: "message-editor")
    }

    static func sendWelcomePrompt(app: XCUIApplication, prompt: String) {
        openNewChatIfNeeded(app: app)
        guard let editor = waitForMessageEditor(in: app, timeout: 20) else {
            XCTFail("Expected message editor to appear")
            return
        }
        guard focusForTextEntry(editor, in: app, identifier: "message-editor") else { return }
        guard deferOptionalOfflineModelOffer(app: app, editor: editor) else { return }
        // Failed live runs intentionally retain their draft. Replace only this
        // test's known prompt through the real editor; preserve unknown content.
        if let restored = editor.value as? String, !restored.isEmpty {
            let preservesPhotoAttachment = app.launchArguments.contains("--ui-test-photo-live-upload")
            let attachmentPlaceholder = "\u{fffc}"
            var remaining = restored
            for _ in 0..<4 {
                let reduced = remaining.replacingOccurrences(of: prompt, with: "")
                if reduced == remaining { break }
                remaining = reduced
            }
            let remainingText = preservesPhotoAttachment
                ? remaining.replacingOccurrences(of: attachmentPlaceholder, with: "")
                : remaining
            guard remainingText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                XCTFail("An unrelated draft is present; the live test preserved it")
                return
            }
            if !remaining.contains(attachmentPlaceholder) {
                editor.press(forDuration: 1.1)
                let menuSelectAll = app.menuItems["Select All"]
                let selectAll = menuSelectAll.exists ? menuSelectAll : app.buttons["Select All"]
                guard selectAll.waitForExistence(timeout: 3) else {
                    XCTFail("Expected native Select All to replace the retained test draft")
                    return
                }
                selectAll.tap()
                app.typeText(XCUIKeyboardKey.delete.rawValue)
                XCTAssertEqual(editor.value as? String, "", "Native editing must clear the retained test draft")
            }
        }
        app.typeText(prompt)
        if app.launchArguments.contains("--ui-test-photo-live-upload") {
            XCTAssertTrue(
                (editor.value as? String)?.contains(prompt) == true,
                "Typing must preserve the complete prompt beside the photo attachment before send"
            )
        } else {
            XCTAssertEqual(editor.value as? String, prompt, "Typing must preserve the complete prompt before send")
        }

        let send = app.buttons["send-button"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        if app.launchArguments.contains("--ui-test-send-mate-timing") {
            let row = accessibilityElement(in: app, identifier: "action-buttons")
            let mic = row.buttons["record-audio-button"]
            let speech = row.buttons["assistant-speech-toggle"]
            XCTAssertTrue(mic.exists && mic.isHittable)
            XCTAssertTrue(speech.exists, "The authenticated new composer must expose its speech control")
            XCTAssertLessThanOrEqual(speech.frame.maxX, mic.frame.minX)
            XCTAssertLessThanOrEqual(mic.frame.maxX, send.frame.minX)
            XCTAssertLessThanOrEqual(mic.frame.minX - speech.frame.maxX, 20)
            XCTAssertEqual(mic.frame.midY, send.frame.midY, accuracy: 3)
            XCTContext.runActivity(named: "Authenticated new composer speech mic Send order") { activity in
                let screenshot = XCTAttachment(screenshot: app.screenshot())
                screenshot.lifetime = .keepAlways
                activity.add(screenshot)
            }
        }
        send.tap()

        let userMessage = accessibilityElement(
            in: app,
            identifier: "message-user",
            labelContaining: prompt
        )
        XCTAssertTrue(
            userMessage.waitForExistence(timeout: 60),
            "Expected sent user message after tapping send. Stage: \(app.staticTexts["welcome-send-stage"].firstMatch.exists ? app.staticTexts["welcome-send-stage"].firstMatch.label : "unavailable"). Visible UI: \(visibleStateLabels(in: app))"
        )
    }

    static func assertAssistantResponds(app: XCUIApplication, timeout: TimeInterval = 90) {
        let streamingBanner = accessibilityElement(in: app, identifier: "streaming-banner")
        let streamingIndicator = accessibilityElement(in: app, identifier: "streaming-indicator")
        let streamingStarted = streamingBanner.waitForExistence(timeout: 30)
            || streamingIndicator.waitForExistence(timeout: 2)

        let assistantMessage = app.otherElements.matching(identifier: "message-assistant").firstMatch
        XCTAssertTrue(
            streamingStarted || assistantMessage.waitForExistence(timeout: 10),
            "Expected assistant streaming or an assistant message to appear"
        )
        XCTAssertTrue(assistantMessage.waitForExistence(timeout: timeout))
        RunLoop.current.run(until: Date().addingTimeInterval(streamingAccessibilitySettleInterval))
        let completionMarker = accessibilityElement(in: app, identifier: "assistant-response-feedback")
        XCTAssertTrue(
            completionMarker.waitForExistence(timeout: timeout),
            "Assistant response did not finish streaming"
        )

        let completedLabel = assistantMessage.label
        XCTAssertGreaterThan(completedLabel.count, 8)
        XCTAssertFalse(completedLabel.contains("app_skill_use"), "Assistant response exposed protocol metadata")
    }

    static func awaitAssistantResponseForProof(app: XCUIApplication, timeout: TimeInterval = 90) -> Date {
        let assistantMessage = app.otherElements.matching(identifier: "message-assistant").firstMatch
        XCTAssertTrue(
            assistantMessage.waitForExistence(timeout: timeout),
            "Expected an assistant response to appear"
        )
        let responseVisibleAt = Date()
        RunLoop.current.run(until: Date().addingTimeInterval(proofResponseSettleInterval))
        return responseVisibleAt
    }

    static func awaitProgressiveAssistantResponseForProof(
        app: XCUIApplication,
        timeout: TimeInterval = 90
    ) -> ProgressiveResponseProof {
        let assistantMessage = app.otherElements.matching(identifier: "message-assistant").firstMatch
        XCTAssertTrue(
            assistantMessage.waitForExistence(timeout: timeout),
            "Expected the first assistant response chunk to appear"
        )
        let firstChunkVisibleAt = Date()
        let firstChunkLabel = assistantMessage.label
        XCTAssertFalse(firstChunkLabel.isEmpty, "First assistant response chunk was empty")

        let completionMarker = accessibilityElement(in: app, identifier: "assistant-response-feedback")
        let deadline = Date().addingTimeInterval(timeout)
        var observedLongerContent = false
        while Date() < deadline, !completionMarker.exists {
            if assistantMessage.label.count > firstChunkLabel.count {
                observedLongerContent = true
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        XCTAssertTrue(completionMarker.exists, "Assistant response did not finish streaming")
        XCTAssertTrue(observedLongerContent, "Assistant response did not visibly grow after its first chunk")
        return ProgressiveResponseProof(firstChunkVisibleAt: firstChunkVisibleAt, completedAt: Date())
    }

    static func revealLatestAssistantResponse(app: XCUIApplication) {
        let assistantMessages = accessibilityElements(in: app, identifier: "message-assistant")
        let assistantTails = accessibilityElements(in: app, identifier: "message-assistant-tail")
        let history = accessibilityElement(in: app, identifier: "chat-history-container")
        let composer = accessibilityElement(in: app, identifier: "message-editor")
        let assistantMessage = assistantMessages.firstMatch
        let assistantTail = assistantTails.firstMatch
        let visibilityDeadline = Date().addingTimeInterval(10)
        var tailIsVisible = false
        repeat {
            let tailFrame = assistantTail.frame
            tailIsVisible = assistantTail.exists
                && !tailFrame.isEmpty
                && history.frame.intersects(tailFrame)
                && tailFrame.maxY <= composer.frame.minY + 1
            if !tailIsVisible {
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
            }
        } while !tailIsVisible && Date() < visibilityDeadline

        XCTAssertTrue(assistantMessage.exists, "Completed assistant response was missing from the proof chat")
        XCTAssertTrue(
            tailIsVisible,
            "Completed assistant response tail did not become visible without manual scrolling. "
                + "Tail: \(assistantTail.frame), history: \(history.frame), composer: \(composer.frame)"
        )
        XCTAssertLessThanOrEqual(
            assistantTail.frame.maxY,
            history.frame.maxY + 1,
            "Completed assistant response extended below the visible chat history"
        )
        XCTAssertLessThanOrEqual(
            assistantTail.frame.maxY,
            composer.frame.minY + 1,
            "Completed assistant response was covered by the composer"
        )
    }

    #endif

    static func waitForMessageEditor(in app: XCUIApplication, timeout: TimeInterval) -> XCUIElement? {
        let editor = accessibilityElement(in: app, identifier: "message-editor")
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if editor.exists {
                return editor
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        } while Date() < deadline
        return nil
    }

    static func accessibilityElement(in app: XCUIApplication, identifier: String) -> XCUIElement {
        accessibilityElements(in: app, identifier: identifier).firstMatch
    }

    private static func accessibilityElements(in app: XCUIApplication, identifier: String) -> XCUIElementQuery {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", identifier))
    }

    static func accessibilityElement(
        in app: XCUIApplication,
        identifier: String,
        labelContaining label: String
    ) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ AND label CONTAINS[cd] %@", identifier, label))
            .firstMatch
    }

    private static func submitPasswordAndOtpIfNeeded(
        app: XCUIApplication,
        credentials: RealAccountTestCredentials,
        passwordAlreadySubmitted: Bool = false,
        authenticated: XCUIElement? = nil
    ) {
        let loginButton = app.buttons["login-button"]
        if !passwordAlreadySubmitted {
            XCTAssertTrue(loginButton.waitForExistence(timeout: 10))
            XCTAssertTrue(loginButton.isEnabled, "Password form must be valid before submission")
            guard loginButton.isEnabled else { return }
            #if os(macOS)
            guard revealAuthControl(loginButton, in: app) else { return }
            NativeUITestElementResolution.activate(loginButton)
            #else
            // The landscape keyboard can cover the button. Use the production
            // SecureField onSubmit path while its confirmed input remains focused.
            if loginButton.isHittable && app.frame.contains(loginButton.frame) {
                NativeUITestElementResolution.activate(loginButton)
            } else {
                app.typeText("\n")
            }
            #endif
        }

        let tfaInput = app.textFields["tfa-code-input"]
        let authenticationDeadline = Date().addingTimeInterval(15)
        let passwordError = app.staticTexts["password-login-error"]
        repeat {
            if tfaInput.exists { break }
            if waitForAuthentication(in: app, timeout: 0.2, authenticated: authenticated) { return }
            if passwordError.exists {
                // An invalid password may reveal OTP during the same transition.
                if tfaInput.exists { break }
                XCTFail("Password submission failed (\(authFormFailureClass(passwordError)))")
                return
            }
        } while Date() < authenticationDeadline
        if !tfaInput.exists {
            return
        }

        let offsets = [0, -1, 1, 0, -1]
        var otpFailure = "no_authenticated_state"
        for (index, offset) in offsets.enumerated() {
            guard focusAuthField(tfaInput, in: app, identifier: "tfa-code-input") else { return }
            clearOtpCode(in: tfaInput, app: app)
            // Simulator keyboard and accessibility actions can consume much of
            // the remaining TOTP window. Wait after preparing the input field.
            waitPastTotpBoundaryIfNeeded()
            app.typeText(TOTP.generate(secret: credentials.otpKey, windowOffset: offset))
            #if os(macOS)
            guard revealAuthControl(loginButton, in: app) else { return }
            #endif
            NativeUITestElementResolution.activate(loginButton)

            if waitForAuthentication(in: app, timeout: 12, authenticated: authenticated) { return }
            if passwordError.exists {
                otpFailure = authFormFailureClass(passwordError)
            } else {
                otpFailure = tfaInput.exists ? "code_form_still_visible" : "no_authenticated_state"
            }

            if index < offsets.count - 1 {
                sleep(UInt32(index < 2 ? 3 : 5))
            }
        }

        XCTFail("Login did not complete after OTP retries (\(otpFailure))")
    }

    #if os(iOS)
    static func openNewChatIfNeeded(app: XCUIApplication) {
        if app.launchArguments.contains("--ui-test-fresh-new-chat"),
           let editor = waitForMessageEditor(in: app, timeout: 10) {
            // Fresh-session setup saves any restored draft before replacing
            // the composer. Wait for that transition instead of navigating
            // away from the already selected new-chat workspace.
            let livePhotoFixture = app.descendants(matching: .any)
                .matching(identifier: "native-composer-preview-image-finished").firstMatch
            let cleared = NSPredicate { _, _ in
                let value = editor.value as? String ?? ""
                return value.isEmpty
                    || value == editor.placeholderValue
                    || (app.launchArguments.contains("--ui-test-photo-live-upload") && livePhotoFixture.exists)
            }
            XCTAssertEqual(
                XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: cleared, object: editor)], timeout: 15),
                .completed,
                "Fresh chat must present an empty editor after preserving the previous draft"
            )
            return
        }
        // The launch argument can already land on the empty Chat workspace.
        // Opening the workspace switcher in that state does not expose another
        // Chats action, so keep the fresh composer instead of failing setup.
        if accessibilityElement(in: app, identifier: "new-chat-suggestions").exists,
           waitForMessageEditor(in: app, timeout: 2) != nil {
            return
        }
        let chatNavigation = accessibilityElement(in: app, identifier: "chats-nav-link")
        if !chatNavigation.exists || !chatNavigation.isHittable {
            let workspaceSwitcher = accessibilityElement(in: app, identifier: "workspace-switcher")
            if workspaceSwitcher.waitForExistence(timeout: 2), workspaceSwitcher.isHittable {
                workspaceSwitcher.tap()
            }
        }
        guard chatNavigation.waitForExistence(timeout: 3), chatNavigation.isHittable else {
            XCTFail("Expected the Chat workspace action to start a fresh chat")
            return
        }
        chatNavigation.tap()
        XCTAssertNotNil(waitForMessageEditor(in: app, timeout: 10))
    }

    #endif

    private static func waitForPasswordInput(app: XCUIApplication) -> XCUIElement? {
        let passwordInput = app.secureTextFields["password-input"]
        let lookupError = app.staticTexts["lookup-error"]
        let lookupCompleted = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            passwordInput.exists || lookupError.exists
        }, object: nil)
        _ = XCTWaiter.wait(for: [lookupCompleted], timeout: 30)
        if passwordInput.exists { return passwordInput }
        if lookupError.exists {
            XCTFail("Email lookup failed (\(authFormFailureClass(lookupError)))")
        } else {
            XCTFail("Email lookup did not reach the password step or show a form error")
        }
        return nil
    }

    /// A fixed failure class is enough for CI triage. Never report form values or raw error text.
    private static func authFormFailureClass(_ error: XCUIElement) -> String {
        let text = [error.label, error.value as? String ?? ""].joined(separator: " ").lowercased()
        if text.contains("server error (502)") || text.contains("bad gateway") { return "http_bad_gateway" }
        if text.contains("server error (503)") || text.contains("service unavailable") { return "http_service_unavailable" }
        if text.contains("server error (504)") || text.contains("gateway timeout") { return "http_gateway_timeout" }
        if text.contains("coreerror") { return "core_error" }
        return "form_error"
    }

    private static func visibleStateLabels(in app: XCUIApplication) -> String {
        let buttons = elementSummaries(app.buttons.allElementsBoundByIndex, prefix: "button")
        let textFields = elementSummaries(app.textFields.allElementsBoundByIndex, prefix: "textField")
        let staticTexts = elementSummaries(app.staticTexts.allElementsBoundByIndex, prefix: "text")
        return (buttons + textFields + staticTexts).prefix(30).joined(separator: " | ")
    }

    private static func elementSummaries(_ elements: [XCUIElement], prefix: String) -> [String] {
        elements.compactMap { element in
            let identifier = element.identifier.trimmingCharacters(in: .whitespacesAndNewlines)
            let label = redactedLabel(for: element) ?? ""
            guard !identifier.isEmpty || !label.isEmpty else { return nil }
            if identifier.isEmpty { return "\(prefix):\(label)" }
            if label.isEmpty || label == identifier { return "\(prefix)#\(identifier)" }
            return "\(prefix)#\(identifier)=\(label)"
        }
    }

    private static func redactedLabel(for element: XCUIElement) -> String? {
        let label = element.label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { return nil }
        return label.contains("@") ? "<email>" : label
    }

    private static func waitPastTotpBoundaryIfNeeded() {
        let secondsIntoWindow = Int(Date().timeIntervalSince1970) % 30
        guard secondsIntoWindow >= 25 else { return }
        sleep(UInt32(30 - secondsIntoWindow + 2))
    }

    static func focusForTextEntry(
        _ element: XCUIElement,
        in app: XCUIApplication,
        identifier: String
    ) -> Bool {
        let focusedElement = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ AND hasKeyboardFocus == true", identifier))
            .firstMatch
        for _ in 0..<3 {
            let center = element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            #if os(macOS)
            center.click()
            #else
            center.tap()
            #endif
            if focusedElement.waitForExistence(timeout: 1) {
                return true
            }
        }
        XCTFail("Expected \(identifier) to receive keyboard focus")
        return false
    }

    private static func clearOtpCode(in element: XCUIElement, app: XCUIApplication) {
        guard let value = element.value as? String else { return }
        let digitCount = value.filter(\.isNumber).count
        guard digitCount > 0 else { return }
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: min(max(digitCount, 6), 12)))
    }
}

struct RealAccountTestCredentials {
    let email: String
    let password: String
    let otpKey: String

    static func fromEnvironment() throws -> RealAccountTestCredentials {
        let environment = ProcessInfo.processInfo.environment
        if let credentials = read(environment: environment, prefix: "OPENMATES_TEST_ACCOUNT") {
            return credentials
        }

        if let credentials = read(environment: readCredentialFile(), prefix: "OPENMATES_TEST_ACCOUNT") {
            return credentials
        }

        throw XCTSkip("Missing OPENMATES_TEST_ACCOUNT_EMAIL/PASSWORD/OTP_KEY")
    }

    static func fromPersonalDevEnvironment() throws -> RealAccountTestCredentials {
        // Keep the operator's established ACOUNT spelling exactly.
        let prefix = "OPENMATES_PERSONAL_TEST_ACOUNT"
        if let credentials = read(environment: ProcessInfo.processInfo.environment, prefix: prefix)
            ?? read(environment: readCredentialFile(), prefix: prefix) { return credentials }
        throw XCTSkip("Missing explicit personal development account credentials")
    }

    static func fromReservedSlot(_ slot: Int) throws -> RealAccountTestCredentials {
        guard (14...20).contains(slot) else {
            throw XCTSkip("Reserved Apple account slot must be 14-20")
        }

        return try fromSlot(slot)
    }

    static func fromSlot(_ slot: Int) throws -> RealAccountTestCredentials {
        guard (1...20).contains(slot) else {
            throw XCTSkip("Apple test account slot must be 1-20")
        }

        let environment = ProcessInfo.processInfo.environment
        let prefix = "OPENMATES_TEST_ACCOUNT_\(slot)"
        if let credentials = read(environment: environment, prefix: prefix) {
            return credentials
        }

        if let credentials = read(environment: readCredentialFile(), prefix: prefix) {
            return credentials
        }

        throw XCTSkip("Missing credentials for slot \(slot)")
    }

    private static func read(environment: [String: String], prefix: String) -> RealAccountTestCredentials? {
        guard let email = environment["\(prefix)_EMAIL"], !email.isEmpty,
              let password = environment["\(prefix)_PASSWORD"], !password.isEmpty,
              let otpKey = environment["\(prefix)_OTP_KEY"], !otpKey.isEmpty else {
            return nil
        }
        return RealAccountTestCredentials(email: email, password: password, otpKey: otpKey)
    }

    static func configurationValue(for key: String) -> String? {
        ProcessInfo.processInfo.environment[key] ?? readCredentialFile()[key]
    }

    private static func readCredentialFile() -> [String: String] {
        let sourceFileURL = URL(fileURLWithPath: #filePath)
        let credentialFileURL = sourceFileURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent(".openmates-live-test-account.env")
        guard let contents = try? String(contentsOf: credentialFileURL, encoding: .utf8) else {
            return [:]
        }

        var values: [String: String] = [:]
        for rawLine in contents.split(separator: "\n") {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.isEmpty, !line.hasPrefix("#") else { continue }
            let parts = line.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2 else { continue }
            values[String(parts[0])] = String(parts[1])
        }
        return values
    }
}

private enum TOTP {
    static func generate(secret: String, windowOffset: Int = 0, date: Date = Date()) -> String {
        let key = SymmetricKey(data: base32Decode(secret))
        let counter = UInt64(Int64(floor(date.timeIntervalSince1970 / 30.0)) + Int64(windowOffset))
        var counterBigEndian = counter.bigEndian
        let counterData = Data(bytes: &counterBigEndian, count: MemoryLayout<UInt64>.size)
        let hash = HMAC<Insecure.SHA1>.authenticationCode(for: counterData, using: key)
        let bytes = Array(hash)
        let offset = Int(bytes[19] & 0x0f)
        let code = (UInt32(bytes[offset] & 0x7f) << 24)
            | (UInt32(bytes[offset + 1]) << 16)
            | (UInt32(bytes[offset + 2]) << 8)
            | UInt32(bytes[offset + 3])
        return String(format: "%06u", code % 1_000_000)
    }

    private static func base32Decode(_ value: String) -> Data {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
        let lookup = Dictionary(uniqueKeysWithValues: alphabet.enumerated().map { ($1, $0) })
        var bits = 0
        var bitBuffer = 0
        var output = Data()

        for character in value.uppercased() where character != "=" && character != " " {
            guard let index = lookup[character] else { continue }
            bitBuffer = (bitBuffer << 5) | index
            bits += 5
            if bits >= 8 {
                bits -= 8
                output.append(UInt8((bitBuffer >> bits) & 0xff))
            }
        }

        return output
    }
}

// Shared resolution for retained SwiftUI panes. Queries can expose hidden
// mounted duplicates; select the current on-screen candidate before an action.
enum NativeUITestElementResolution {
    static func activate(_ element: XCUIElement) {
        #if os(macOS)
        element.click()
        #else
        element.tap()
        #endif
    }

    static func isOnScreen(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        guard element.exists else { return false }
        let frame = element.frame
        guard !frame.isEmpty else { return false }
        let viewport = app.windows.firstMatch.frame
        return viewport.contains(CGPoint(x: frame.midX, y: frame.midY))
    }

    static func visible(_ query: XCUIElementQuery, in app: XCUIApplication,
                        actionable: Bool = true) -> XCUIElement? {
        let candidates = query.allElementsBoundByIndex
        guard !candidates.isEmpty else { return nil }
        // One resolution pass shares its viewport snapshot. Fetch each native
        // candidate frame once while retaining midpoint and actionable checks.
        let viewport = app.windows.firstMatch.frame
        return candidates.first {
            guard $0.exists else { return false }
            let frame = $0.frame
            return !frame.isEmpty && viewport.contains(CGPoint(x: frame.midX, y: frame.midY))
                && (!actionable || ($0.isEnabled && $0.isHittable))
        }
    }

    static func requireVisible(_ query: XCUIElementQuery, in app: XCUIApplication,
                               timeout: TimeInterval = 5, actionable: Bool = true,
                               file: StaticString = #filePath, line: UInt = #line) throws -> XCUIElement {
        if let element = visible(query, in: app, actionable: actionable) { return element }
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            visible(query, in: app, actionable: actionable) != nil
        }, object: app)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: timeout), .completed,
                       "Expected an on-screen production element", file: file, line: line)
        return try XCTUnwrap(visible(query, in: app, actionable: actionable),
                            "No on-screen candidate resolved", file: file, line: line)
    }
}
