// Parity of message cards drawn by the shared web card renderer with web.
//
// The fixture (`--dev-chat-cards-fixture web-cards`) renders the replies of the
// web reference run (frontend/apps/web_app/tests/components/apple-card-renderer.spec.ts)
// through the real transcript renderer at the width web used. For each reply
// this test fails when a card is missing, empty, still a placeholder, drawn by
// the native fallback, of another type, shows other text, or differs in
// height by more than 10%. Synthetic and public example content only; no
// account, sync or provider calls.
// Design: docs/architecture/apple/web-card-renderer.md

import XCTest

@MainActor
final class WebCardRendererParityUITests: XCTestCase {
    private static let cases = ["code-application", "web-search", "events", "code-refs", "code-diff",
                                "project-folder", "focus-activation"]

    override func setUpWithError() throws {
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .portrait
    }

    // contract-test: direct surface=gui.apple assertions=chats.rendering.apple-shared-web-cards,chats.rendering.embed-references-never-raw
    func testWebCardsMatchWebReference() {
        let app = launchFixture()
        for name in Self.cases {
            let expectedMarker = element("web-card-expected-\(name)", in: app)
            scrollUntilExists(app: app, element: expectedMarker)
            XCTAssertTrue(expectedMarker.exists, "Missing fixture case \(name)")
            let expected = Self.parse(expectedMarker.label)
            XCTAssertFalse(expected.isEmpty, "Web laid out no cards for \(name)")
            let container = element("web-card-case-\(name)", in: app)
            let slots = container.descendants(matching: .any).matching(identifier: "web-card-slot")
            let placeholders = container.descendants(matching: .any).matching(identifier: "web-card-placeholder")
            let deadline = Date().addingTimeInterval(name == Self.cases.first ? 40 : 15)
            while (slots.count < expected.count || placeholders.count > 0) && Date() < deadline {
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
            }
            XCTAssertEqual(slots.count, expected.count, "\(name): web drew \(expected.count) card rows")
            XCTAssertEqual(placeholders.count, 0, "\(name): a card never finished rendering")
            XCTAssertFalse(container.descendants(matching: .any)["embed-preview"].firstMatch.exists,
                           "\(name): a native fallback card is shown")
            for (index, want) in expected.enumerated() where index < slots.count {
                let slot = slots.element(boundBy: index)
                XCTAssertEqual(slot.value as? String, want.type, "\(name)[\(index)] card type")
                XCTAssertFalse(slot.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "\(name)[\(index)] is empty")
                XCTAssertEqual(Self.normalized(slot.label), Self.normalized(want.text), "\(name)[\(index)] visible text")
                let height = slot.frame.height
                XCTAssertLessThanOrEqual(abs(height - want.height), max(8, want.height * 0.1),
                                         "\(name)[\(index)] height \(height) vs web \(want.height)")
                scrollUntilHittable(app: app, element: slot)
                attach(slot.screenshot(), name: "Web card|\(name)|\(index)")
            }
        }
    }

    // contract-test: direct surface=gui.apple assertions=projects.agentic.folder-card
    func testProjectChatReplyWithManyFilesShowsFolderTile() {
        let app = launchFixture()
        let container = element("web-card-case-project-folder-tile", in: app)
        scrollUntilExists(app: app, element: container)
        let slot = container.descendants(matching: .any).matching(identifier: "web-card-slot").firstMatch
        XCTAssertTrue(slot.waitForExistence(timeout: 40))
        scrollUntilHittable(app: app, element: slot)
        // One Projects folder tile (name and file count), not a row of seven code cards.
        XCTAssertTrue(slot.label.contains("Workout log"), "The tile shows the Project name")
        XCTAssertTrue(slot.label.contains("7 files"), "The tile shows the file count")
        attach(slot.screenshot(), name: "Project folder tile|7 files")
    }

    // contract-test: direct surface=gui.apple assertions=chats.rendering.apple-shared-web-cards,chats.rendering.embed-references-never-raw
    func testTapOnProjectFileCardOpensFile() {
        let app = launchFixture()
        let container = element("web-card-case-project-folder", in: app)
        scrollUntilExists(app: app, element: container)
        let slot = container.descendants(matching: .any).matching(identifier: "web-card-slot").firstMatch
        XCTAssertTrue(slot.waitForExistence(timeout: 40))
        scrollUntilHittable(app: app, element: slot)
        // More than five Project files: one card per file, as web draws them.
        // The first card's expand button, the point the web reference run tapped.
        slot.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 275, dy: 70)).tap()
        let opened = element("web-card-opened", in: app)
        let deadline = Date().addingTimeInterval(10)
        while opened.label.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
        XCTAssertFalse(opened.label.isEmpty, "Tapping a Project file card opens that file")
        attach(XCUIScreen.main.screenshot(), name: "Project file card|opened")
    }

    // contract-test: direct surface=gui.apple assertions=chats.rendering.apple-shared-web-cards
    func testTapOnWebSearchCardOpensWebFullscreen() {
        let app = launchFixture()
        let container = element("web-card-case-web-search", in: app)
        scrollUntilExists(app: app, element: container)
        let slot = container.descendants(matching: .any).matching(identifier: "web-card-slot").firstMatch
        XCTAssertTrue(slot.waitForExistence(timeout: 40))
        scrollUntilHittable(app: app, element: slot)
        scrollFullyOnScreen(app: app, element: slot)
        // The first search card of the group: the point the web reference run tapped.
        slot.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 120, dy: 120)).tap()
        let opened = element("web-card-opened", in: app)
        let fullscreen = element("web-card-fullscreen", in: app)
        XCTAssertTrue(fullscreen.waitForExistence(timeout: 15), "The search result opens in the web fullscreen (opened: \(opened.label))")
        RunLoop.current.run(until: Date().addingTimeInterval(4))
        XCTAssertFalse(element("web-card-native-fullscreen", in: app).exists,
                       "The web fullscreen mounted instead of falling back to native")
        XCTAssertTrue(fullscreen.exists)
        attach(XCUIScreen.main.screenshot(), name: "Web fullscreen|web-search")
    }

    /// Each reply with today's native cards: the "before" of the owner's
    /// approval next to the web reference (docs/architecture/frontend/ui-approval.md).
    // contract-test: supporting surface=gui.apple assertions=chats.rendering.apple-shared-web-cards
    func testOwnerReviewScreensNativeCards() {
        captureOwnerReview(webCards: false)
    }

    /// Each reply with the web card components: the "after" of that approval.
    // contract-test: supporting surface=gui.apple assertions=chats.rendering.apple-shared-web-cards
    func testOwnerReviewScreensWebCards() {
        captureOwnerReview(webCards: true)
    }

    private func captureOwnerReview(webCards: Bool) {
        // One reply at a time (--web-cards-step): no scrolling, which made
        // the accessibility queries on the long list too slow for the lane.
        let app = launchFixture(webCards: webCards, extra: ["--web-cards-step"])
        let next = element("web-card-next", in: app)
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        for (index, name) in Self.cases.enumerated() {
            if index > 0 { next.tap() }
            let container = element("web-card-case-\(name)", in: app)
            XCTAssertTrue(container.waitForExistence(timeout: 10), "Missing fixture case \(name)")
            let placeholders = container.descendants(matching: .any).matching(identifier: "web-card-placeholder")
            let deadline = Date().addingTimeInterval(index == 0 ? 40 : 15)
            while placeholders.count > 0 && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.5)) }
            RunLoop.current.run(until: Date().addingTimeInterval(1.5))
            attach(XCUIScreen.main.screenshot(), name: "Owner review|\(webCards ? "web" : "native")|\(name)")
        }
    }

    // MARK: - Helpers

    private struct Expected { let type: String; let height: CGFloat; let text: String }

    private static func parse(_ label: String) -> [Expected] {
        label.split(separator: "\u{1E}", omittingEmptySubsequences: true).compactMap { row in
            let parts = row.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false)
            guard parts.count == 3, let height = Double(parts[1]) else { return nil }
            return Expected(type: String(parts[0]), height: CGFloat(height), text: String(parts[2]))
        }
    }

    private static func normalized(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private func launchFixture(webCards: Bool = true, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--web-card-fullscreen", "on", "--dev-preview", "embeds", "--dev-chat-cards-fixture", "web-cards",
                               "--web-cards", webCards ? "on" : "off",
                               "--dev-preview-theme", "light", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launch()
        XCTAssertTrue(element("dev-chat-cards-fixture", in: app).waitForExistence(timeout: 10))
        return app
    }

    private func element(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func attach(_ screenshot: XCUIScreenshot, name: String) {
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func scrollUntilExists(app: XCUIApplication, element: XCUIElement) {
        for _ in 0..<12 where !element.exists { app.swipeUp() }
    }

    /// Drags the list until the whole element is inside the screen.
    private func scrollFullyOnScreen(app: XCUIApplication, element: XCUIElement) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        for _ in 0..<6 where element.frame.maxY > app.frame.maxY - 40 {
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -250)))
        }
    }

    private func scrollUntilHittable(app: XCUIApplication, element: XCUIElement) {
        for _ in 0..<12 where !element.isHittable { app.swipeUp() }
    }
}
