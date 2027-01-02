import XCTest

@MainActor
final class ChatLiveActivityUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    // contract-test: direct surface=gui.apple assertions=apple-live-activities.processing.combined,apple-live-activities.processing.actions
    func testCombinedRowsOpenAndRequireTwoTapsToStop() {
        let app = launch()
        let lock = app.descendants(matching: .any)["running-chats-lock-screen-fixture"]
        XCTAssertTrue(lock.waitForExistence(timeout: 10))
        XCTAssertLessThanOrEqual(lock.frame.height, 160)
        let first = lock.descendants(matching: .any)["running-chat-row-0"]
        let stop = first.buttons["running-chat-stop-0"]
        let open = first.buttons["running-chat-open-0"]
        XCTAssertTrue(stop.isHittable)
        XCTAssertLessThan(stop.frame.midX, open.frame.midX)
        open.tap()
        let route = app.staticTexts["running-chat-fixture-route"]
        XCTAssertTrue(route.waitForExistence(timeout: 3))
        XCTAssertEqual(route.label, "Kitchen renovation")
        stop.tap()
        let confirmation = first.staticTexts["Tap again to stop"]
        XCTAssertTrue(confirmation.waitForExistence(timeout: 3))
        attach("Stop confirmation", app: app)
        stop.tap()
        XCTAssertTrue(first.staticTexts["Monthly budget"].waitForExistence(timeout: 3))
        XCTAssertFalse(lock.staticTexts["Kitchen renovation"].exists)
        attach("Three rows and the expanded Island", app: app)
    }

    // contract-test: direct surface=gui.apple assertions=apple-live-activities.processing.lifecycle
    func testStartsARealActivityKitActivityOnTheSimulator() {
        let app = launch()
        let start = app.buttons["running-chat-fixture-start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
        XCTAssertTrue(app.staticTexts["ActivityKit active"].waitForExistence(timeout: 8))
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let attachment = XCTAttachment(screenshot: springboard.screenshot())
        attachment.name = "iPhone home with a real ActivityKit activity"
        attachment.lifetime = .keepAlways
        add(attachment)
        app.activate()
        XCTAssertTrue(app.staticTexts["ActivityKit updated in background"].waitForExistence(timeout: 8))
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embed-share", "--dev-chat-live-activity-fixture", "--ui-test-disable-auth-cache"]
        app.launch()
        return app
    }

    private func attach(_ name: String, app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
