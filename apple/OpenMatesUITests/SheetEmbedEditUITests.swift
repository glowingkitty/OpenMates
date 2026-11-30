// XCUITest: a sheet embed fullscreen in edit mode saves an edited cell as the
// next version (`--ui-test-code-edit-versions` uses the in-memory versions client).
import XCTest

final class SheetEmbedEditUITests: XCTestCase {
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
    func testEditSheetCellSavesNextVersion() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "sheets",
                               "--embed-registry-key", "sheets-sheet", "--embed-surface", "fullscreen", "--embed-variant", "default",
                               "--ui-test-code-edit-versions", "--dev-preview-theme", "light",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        attachScreenshot("Sheet embed before edit")

        headerButton(app, "embed-edit-button").tap()
        let editor = app.descendants(matching: .any)["sheet-editor"].firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 5), "Edit keeps the regular fullscreen sheet")
        XCTAssertTrue(app.descendants(matching: .any)["sheet-fullscreen-table"].firstMatch.exists)
        // The header and filter controls are collection cells (UIKit grid), not buttons.
        XCTAssertTrue(app.descendants(matching: .any)["sheet-sort-column-0"].firstMatch.waitForExistence(timeout: 5),
                      "Sort controls stay while editing")
        XCTAssertTrue(app.descendants(matching: .any)["sheet-filter-toggle"].firstMatch.exists, "The filter bar toggle stays")
        let cell = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == 'sheet-cell' AND label == 'A1'")).firstMatch
        XCTAssertTrue(cell.waitForExistence(timeout: 5))
        cell.tap()
        let input = app.textFields["sheet-cell-input"].firstMatch
        // The one-time keyboard tip takes focus from the first field and its blur
        // closes the input (as on web); after the tip the cell is tapped again.
        if dismissKeyboardTip(app), !input.waitForExistence(timeout: 2) { cell.tap() }
        XCTAssertTrue(input.waitForExistence(timeout: 5), "Tapping a cell opens its input")
        // The grid stays visible around the open input while the keyboard is up (as on web).
        let neighbour = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == 'sheet-cell' AND label == 'B1'")).firstMatch
        XCTAssertTrue(neighbour.waitForExistence(timeout: 3) && neighbour.isHittable,
                      "The other cells stay visible while a cell is edited")
        attachScreenshot("Side by side - sheet editing")
        let before = (input.value as? String) ?? ""
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: before.count + 2))
        input.typeText("Edited on Apple\n")
        let edited = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == 'sheet-cell' AND label == 'A1'")).firstMatch
        XCTAssertTrue(edited.waitForExistence(timeout: 5))
        XCTAssertEqual(edited.value as? String, "Edited on Apple", "The cell shows the new value at once")
        attachScreenshot("Sheet cell edited")

        headerButton(app, "embed-edit-button").tap()
        let saved = app.descendants(matching: .any)["sheet-saved-table"].firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 10), "The check mark saves and shows the saved version")
        // The saved grid shows values in selectable text views, not plain labels.
        XCTAssertTrue(saved.descendants(matching: .any).matching(
            NSPredicate(format: "label == 'Edited on Apple' OR value == 'Edited on Apple'")).firstMatch
            .waitForExistence(timeout: 5),
                      "The saved table shows the edited cell")
        attachScreenshot("Sheet saved as next version")
    }
}
