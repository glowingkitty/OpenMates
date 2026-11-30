// XCUITest: the slides editor works on the slide itself like web
// (`--ui-test-code-edit-versions` uses the in-memory versions client). A tap
// selects a text box (frame + eight handles + selection tools), a drag moves it,
// a handle drag resizes it, a second tap types in place in the box with its
// formatting, the toolbar changes size and adds a slide, and the header check
// mark saves the deck as the next version. Screenshots are named for the web
// side-by-side comparison.
import XCTest

final class SlidesDeckEditUITests: XCTestCase {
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

    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// The hit box of element `id`; its value is "<id> <kind> <x> <y> <w> <h>".
    private func hitBox(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == 'slides-editor-element' AND value BEGINSWITH %@", "\(id) "))
            .firstMatch
    }

    private func geometry(_ element: XCUIElement) -> [Int] {
        ((element.value as? String) ?? "").split(separator: " ").dropFirst(2).compactMap { Int($0) }
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.edit.next-version,embed-user-edits.header.edit-save-button
    func testEditDeckOnTheSlideSavesNextVersion() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "docs",
                               "--embed-registry-key", "slides-deck", "--embed-surface", "fullscreen", "--embed-variant", "default",
                               "--ui-test-code-edit-versions", "--dev-preview-theme", "light",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        attachScreenshot("Deck before edit")

        headerButton(app, "embed-edit-button").tap()
        XCTAssertTrue(any(app, "slides-editor").waitForExistence(timeout: 10), "Edit opens the slides editor")
        XCTAssertTrue(any(app, "slides-editor-toolbar").exists)
        XCTAssertTrue(app.buttons["slides-editor-undo"].exists && app.buttons["slides-editor-add-text"].exists)
        XCTAssertFalse(app.textFields["slides-editor-text-input"].exists, "No text fields under the slide")
        attachScreenshot("Side by side 1 - editor open")

        // Select: frame, eight handles and the selection tools.
        let second = hitBox(app, "e3")
        XCTAssertTrue(second.waitForExistence(timeout: 5), "Each element has a hit box on the slide")
        second.tap()
        XCTAssertTrue(any(app, "slides-editor-selection").waitForExistence(timeout: 5), "A tap selects the box")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "slides-editor-handle").count, 8)
        XCTAssertTrue(app.buttons["slides-editor-delete-element"].isHittable)
        XCTAssertTrue(app.buttons["slides-editor-bold"].isHittable, "Text tools show for a text box")
        attachScreenshot("Side by side 2 - text box selected")

        // Drag moves it.
        let before = geometry(second)
        let center = second.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        center.press(forDuration: 0.2, thenDragTo: center.withOffset(CGVector(dx: 40, dy: 20)))
        let afterMove = geometry(hitBox(app, "e3"))
        XCTAssertEqual(afterMove.count, 4)
        XCTAssertGreaterThan(afterMove[0], before[0], "Drag moves the box right")
        XCTAssertGreaterThan(afterMove[1], before[1], "Drag moves the box down")
        XCTAssertEqual(Array(afterMove[2...]), Array(before[2...]), "A move keeps the size")

        // The south-east handle resizes it.
        let corner = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == 'slides-editor-handle' AND value == 'se'")).firstMatch
        XCTAssertTrue(corner.exists)
        attachScreenshot("Text box moved")
        // Press where the handle is drawn: centred 7pt outside the box corner (web
        // .slides-editor-handle-se), not on the handle's accessibility frame.
        let moved = hitBox(app, "e3")
        let grip = moved.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 1)).withOffset(CGVector(dx: 7, dy: 7))
        grip.press(forDuration: 0.2, thenDragTo: grip.withOffset(CGVector(dx: 40, dy: 20)))
        let afterResize = geometry(hitBox(app, "e3"))
        attachScreenshot("Text box resized")
        XCTAssertGreaterThan(afterResize[2], afterMove[2], "Resize widens the box (\(afterMove) -> \(afterResize))")
        XCTAssertGreaterThan(afterResize[3], afterMove[3], "Resize makes the box taller (\(afterMove) -> \(afterResize))")
        XCTAssertEqual(Array(afterResize[..<2]), Array(afterMove[..<2]), "The south-east handle keeps the top left")

        // Toolbar: larger text.
        let size = app.textFields["slides-editor-font-size"]
        let sizeBefore = Int((size.value as? String) ?? "") ?? 0
        app.buttons["slides-editor-size-up"].tap()
        XCTAssertEqual(Int((size.value as? String) ?? ""), sizeBefore + 4, "Larger text steps the size by 4")

        // Type in place in the formatted title.
        let title = hitBox(app, "e1")
        title.tap()
        title.tap()
        let typing = any(app, "slides-editor-text-input")
        XCTAssertTrue(typing.waitForExistence(timeout: 5), "A second tap types in the box on the slide")
        XCTAssertFalse(any(app, "slides-editor-selection").exists, "The frame gives way to the typing box")
        // The box is a local HTML page; on a fresh CI simulator the first web content
        // process can take well over 10s to start, and an empty page cannot take focus.
        XCTAssertTrue(typing.textViews.firstMatch.waitForExistence(timeout: 30), "The typing box page is loaded")
        typing.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        if dismissKeyboardTip(app), !typing.waitForExistence(timeout: 2) {
            // The tip's focus change can end typing; enter the box again.
            title.tap()
            title.tap()
            XCTAssertTrue(typing.waitForExistence(timeout: 5))
        }
        typing.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        // Dismissing the tip can leave the web text box without focus (no keyboard);
        // a tap at the end of the text gives it back before typing.
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) {
            typing.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        }
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "The typing box takes keyboard focus")
        app.typeText(" now")
        attachScreenshot("Side by side 3 - typing on the slide")
        XCTAssertTrue(typing.staticTexts.containing(NSPredicate(format: "label CONTAINS 'now'")).firstMatch
            .waitForExistence(timeout: 3), "The typed text shows in the box")
        // A press on the empty slide ends typing: right of the title, above the
        // resized box, and above the keyboard (which covers the slide's lower part).
        any(app, "slides-editor-canvas").coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.35)).tap()
        XCTAssertFalse(typing.waitForExistence(timeout: 2), "Leaving the box ends typing")

        app.buttons["slides-editor-add-slide"].tap()
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "slides-editor-strip-item").count, 3,
                       "Add slide inserts a slide")
        app.buttons["slides-editor-slide-actions"].tap()
        XCTAssertTrue(any(app, "slides-editor-slide-actions-menu").waitForExistence(timeout: 3))
        attachScreenshot("Side by side 4 - slide actions")
        app.buttons["slides-editor-slide-actions"].tap()

        headerButton(app, "embed-edit-button").tap()
        XCTAssertTrue(any(app, "slides-saved-deck").waitForExistence(timeout: 10),
                      "The check mark saves and shows the saved deck")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'plan now'")).firstMatch
            .waitForExistence(timeout: 5), "The saved deck shows the text typed on the slide")
        XCTAssertFalse(any(app, "slides-editor-save-failed").exists)
        attachScreenshot("Deck saved as next version")
    }
}
