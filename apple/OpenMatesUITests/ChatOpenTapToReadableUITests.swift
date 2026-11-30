// Tap-to-readable chat-open benchmark. Launches the debug-only bench preview,
// which seeds a small, a 1,000-message and a 10,000-message chat in memory,
// opens each one several times through ChatView and measures in the app from
// the open action until the newest rows are laid out on screen. The test only
// waits for the finished summary, so XCUITest queries do not run during opens.
// Target (owner, 30 Nov): every chat readable in under one second.
// No credentials, private chat IDs, or network-backed user data are used here.

import XCTest

@MainActor
final class ChatOpenTapToReadableUITests: XCTestCase {
    private let targetMilliseconds = 1_000

    override func setUpWithError() throws {
        continueAfterFailure = true
        #if os(iOS)
        XCUIDevice.shared.orientation = .portrait
        #endif
    }

    // contract-test: supporting surface=gui.apple assertions=chat-navigation.open.local-first-coherent
    func testEveryChatSizeIsReadableUnderOneSecondFromTap() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "chat-opening", "--ui-test-chat-open-bench"]
        app.launchEnvironment["DEV_PREVIEW"] = "chat-opening"
        app.launchEnvironment["UI_TEST_CHAT_OPEN_BENCH_RUNS"] = "7"
        app.launch()

        let done = app.staticTexts["chat-open-bench-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 420), app.debugDescription)
        let summary = done.label
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "Chat open bench final chat"
        shot.lifetime = .keepAlways
        add(shot)
        let text = XCTAttachment(string: summary)
        text.name = "chat-open-tap-to-readable"
        text.lifetime = .keepAlways
        add(text)

        for size in ["small", "large", "huge"] {
            let median = Self.value(for: size, in: summary)
            XCTAssertNotNil(median, "missing \(size) median in: \(summary)")
            if let median {
                XCTAssertGreaterThanOrEqual(median, 0, "\(size) never became readable: \(summary)")
                XCTAssertLessThan(median, targetMilliseconds, "\(size) median \(median) ms: \(summary)")
            }
        }
    }

    private static func value(for key: String, in summary: String) -> Int? {
        summary.split(separator: " ").lazy
            .compactMap { part -> Int? in
                let pieces = part.split(separator: "=", maxSplits: 1)
                guard pieces.count == 2, pieces[0] == key else { return nil }
                return Int(pieces[1])
            }
            .first
    }
}
