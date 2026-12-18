// Specification: specifications/features/pii-protection/specification.yml
// Assertions: pii.surface.semantic-parity
import XCTest

@MainActor
final class PrivacyProtectionUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    private func launch(_ variant: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "component", "--dev-preview-component", "privacy-protection",
            "--dev-preview-variant", variant, "--dev-preview-theme", "light", "--ui-test-privacy-settings-fixture",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "privacy-protection-preview-\(variant)").firstMatch.waitForExistence(timeout: 15))
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    // contract-test: direct surface=gui.apple assertions=pii.composer.category-choices,pii.surface.semantic-parity
    func testSettingsShowPrivacyProtectionChoices() {
        let app = launch("settings")
        XCTAssertTrue(element("settings-hide-personal-data-toggle", in: app).waitForExistence(timeout: 10))
        for key in ["names", "email_addresses", "addresses", "cities", "organisations"] {
            let toggle = element("privacy-category-\(key)", in: app)
            for _ in 0..<6 where !toggle.exists { app.swipeUp() }
            XCTAssertTrue(toggle.exists, "missing privacy-category-\(key)")
        }
        XCTAssertEqual(element("privacy-category-cities", in: app).value as? String, "Off", "City names is off by default")
        XCTAssertEqual(element("privacy-category-organisations", in: app).value as? String, "Off")
        for _ in 0..<6 where !element("privacy-never-flag-add", in: app).exists { app.swipeUp() }
        XCTAssertTrue(element("privacy-never-flag-add", in: app).exists)
        XCTAssertTrue(app.staticTexts["Kubernetes"].exists)
        attach(app, "privacy-protection-settings")
    }

    // contract-test: direct surface=gui.apple assertions=pii.composer.highlight-choices,pii.surface.semantic-parity
    func testHighlightMenuOffersKeepAndNeverFlag() {
        let app = launch("highlightMenu")
        let highlight = app.buttons.matching(identifier: "pii-highlight-NAME").firstMatch
        XCTAssertTrue(highlight.waitForExistence(timeout: 10))
        highlight.tap()
        XCTAssertTrue(app.buttons["pii-keep-this"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["pii-never-flag"].exists)
        attach(app, "privacy-protection-highlight-menu")
        app.buttons["pii-never-flag"].tap()
        let neverFlagged = element("privacy-preview-never-flagged", in: app)
        XCTAssertTrue(neverFlagged.waitForExistence(timeout: 5), "The word is added to the never-flag list")
        XCTAssertTrue(neverFlagged.label.contains("Jana Wolff") || neverFlagged.label.contains("posteo"))
    }

    // contract-test: direct surface=gui.apple assertions=pii.composer.nothing-replaced-unseen,pii.surface.semantic-parity
    func testFoundAtSendShowsNotSentYetBanner() {
        let app = launch("foundAtSend")
        let title = element("pii-banner-title", in: app)
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertTrue(title.label.contains("Not sent yet: 1 more item found"))
        attach(app, "privacy-protection-found-at-send")
    }
}
