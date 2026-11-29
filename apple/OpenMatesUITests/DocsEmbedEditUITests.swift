// XCUITest: the document embed editor saves an edited document as the
// next version (`--ui-test-code-edit-versions` uses the in-memory versions client).
import XCTest

final class DocsEmbedEditUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func headerButton(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let direct = app.buttons[id]
        if direct.waitForExistence(timeout: 3), direct.isHittable { return direct }
        let more = app.buttons["embed-more-button"]
        XCTAssertTrue(more.waitForExistence(timeout: 5), "\(id) must be in the header or its More menu")
        more.tap()
        XCTAssertTrue(direct.waitForExistence(timeout: 5))
        // The menu fades in; a tap during the transition does not reach the action.
        let hittable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: direct)
        XCTAssertEqual(XCTWaiter().wait(for: [hittable], timeout: 5), .completed, "\(id) becomes tappable")
        return direct
    }

    /// A fresh simulator shows the one-time keyboard tip ("Continue") over the
    /// app the first time a text field takes focus; it is OS chrome, not app UI.
    @discardableResult
    private func dismissKeyboardTip(_ app: XCUIApplication) -> Bool {
        let tip = app.buttons["Continue"].firstMatch
        guard tip.waitForExistence(timeout: 2) else { return false }
        tip.tap()
        return true
    }

    private func attachScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.edit.next-version,embed-user-edits.header.edit-save-button
    func testEditDocumentSavesNextVersion() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "docs",
                               "--embed-registry-key", "docs-doc", "--embed-surface", "fullscreen", "--embed-variant", "default",
                               "--ui-test-code-edit-versions", "--dev-preview-theme", "light",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        attachScreenshot("Document before edit")

        headerButton(app, "embed-edit-button").tap()
        XCTAssertTrue(app.descendants(matching: .any)["docs-editor"].firstMatch.waitForExistence(timeout: 5),
                      "Edit opens the document editor")
        XCTAssertTrue(app.buttons["docs-editor-bold"].firstMatch.waitForExistence(timeout: 5), "The toolbar is shown")
        let page = app.webViews["docs-editor-content"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10))
        let editable = page.textViews.firstMatch
        // The page is local HTML; the first web content process of a fresh CI
        // simulator can take longer than 10s to start, so allow 30s for it.
        XCTAssertTrue(editable.waitForExistence(timeout: 30), "The page is editable")
        editable.tap()
        dismissKeyboardTip(app)
        app.buttons["docs-editor-h2"].firstMatch.tap()
        editable.typeText("Edited on Apple")
        attachScreenshot("Side by side - docs editing")

        headerButton(app, "embed-edit-button").tap()
        let saved = app.descendants(matching: .any)["docs-saved-document"].firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 10), "The check mark saves and shows the saved version")
        // Typed at the caret (start of the first heading), so it joins that line's text.
        let edited = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Edited on Apple'")).firstMatch
        // The saved page is a fresh web view; allow the same 30s start-up as the editor.
        XCTAssertTrue(edited.waitForExistence(timeout: 30),
                      "The saved document shows the edited text")
        XCTAssertFalse(app.descendants(matching: .any)["docs-editor-error"].firstMatch.exists)
        attachScreenshot("Document saved as next version")
    }
}
