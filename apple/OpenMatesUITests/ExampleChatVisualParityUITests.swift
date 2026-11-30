// Opens the public "Gigantic airplanes" example chat as a guest in the real app shell and
// captures the transcript at its top and after scrolling to the end. The web
// counterpart (apple-chat-history-contracts.spec.ts, iphone-light-ltr) renders
// the same example chat, so the screenshots compare Apple and web side by side.
// Specification: specifications/features/chats/specification.yml
// Public example content only; no account, credentials or private chat data.
import XCTest

#if os(iOS)
@MainActor
final class ExampleChatVisualParityUITests: XCTestCase {
    private let exampleID = "example-gigantic-airplanes"

    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.layout.responsive-history
    func testExampleChatTranscriptMatchesWebAtTopAndEnd() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--ui-test-disable-auth-cache", "--ui-test-start-new-chat",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()

        let carousel = element(app, "welcome-chat-cards-carousel")
        XCTAssertTrue(carousel.waitForExistence(timeout: 15), app.debugDescription)
        let card = app.descendants(matching: .any).matching(NSPredicate(format:
            "identifier == %@ OR identifier == %@", "welcome-chat-card-\(exampleID)",
            "welcome-chat-compact-card-\(exampleID)")).firstMatch
        for _ in 0..<12 where !(card.exists && card.isHittable) { carousel.swipeLeft() }
        XCTAssertTrue(card.isHittable, "The example card is reachable in the start row")
        card.tap()

        let history = element(app, "chat-history-container")
        XCTAssertTrue(history.waitForExistence(timeout: 15), app.debugDescription)
        let userBubble = element(app, "user-message-content")
        XCTAssertTrue(userBubble.waitForExistence(timeout: 15), "The example transcript shows its messages")
        XCTAssertTrue(userBubble.isHittable)
        XCTAssertTrue(element(app, "message-editor").exists, "The composer stays below the transcript")
        attach(app, "apple-example-chat-top")

        // Scroll with real gestures to the end of the transcript.
        for _ in 0..<30 where app.buttons["scroll-to-bottom-button"].exists { history.swipeUp() }
        XCTAssertFalse(app.buttons["scroll-to-bottom-button"].exists, "Swiping reaches the end of the example chat")
        attach(app, "apple-example-chat-end")

        // ChatMessage.svelte action row under an assistant answer: copy and report.
        let copy = app.buttons["copy-message-button"].firstMatch
        let report = app.buttons["report-bad-answer-button"].firstMatch
        for _ in 0..<8 where !(copy.exists && copy.isHittable) { history.swipeDown() }
        XCTAssertTrue(copy.exists && copy.isHittable, "Copy sits in the action row under an assistant answer")
        XCTAssertTrue(report.exists && report.isHittable, "Report sits in the action row under an assistant answer")
        XCTAssertGreaterThanOrEqual(copy.frame.width, 28, "Action buttons keep the 28pt hit area")
        XCTAssertLessThan(copy.frame.minX, report.frame.minX, "Copy precedes report like web")
        attach(app, "apple-example-chat-action-row")

        // The inline link continues the sentence: its first word shares the line of the text before it.
        let linkWord = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'video'")).firstMatch
        for _ in 0..<12 where !linkWord.exists { history.swipeUp() }
        XCTAssertTrue(linkWord.exists, "The video link renders as a link")
        let before = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'see'")).allElementsBoundByIndex
            .first { abs($0.frame.midY - linkWord.frame.midY) < 40 }
        XCTAssertNotNil(before, "The text before the link is rendered next to it")
        if let before {
            XCTAssertEqual(before.frame.minY, linkWord.frame.minY, accuracy: 4,
                           "The link stays on the same line as the surrounding text")
        }
        attach(app, "apple-example-chat-inline-link")
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
#endif
