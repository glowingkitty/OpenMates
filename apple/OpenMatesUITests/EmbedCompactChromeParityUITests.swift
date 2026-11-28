// EmbedCompactChromeParityUITests — content embed previews and fullscreens use
// the web result shell: corner tile, compact bar, More menu, article order and
// the sticky follow-up composer. App skill embeds keep the large header.
//
// Web reference: /dev/preview/embeds/<app>/<Component>?chrome=0 on the dev web app.

import XCTest

final class EmbedCompactChromeParityUITests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = true
    }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testSheetsUsesCornerTileAndCompactBar() { checkContentChrome("sheets-sheet") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testDocsUsesCornerTileAndCompactBar() { checkContentChrome("docs-doc") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testCodeUsesCornerTileAndCompactBar() { checkContentChrome("code-code") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testDesignUsesCornerTileAndCompactBar() { checkContentChrome("design-document") }

    // contract-test: supporting surface=gui.apple assertions=shared-embed-fullscreen.content
    func testDesignCanvasFillsTheFullscreenViewport() {
        let app = launch("design-document", surface: "fullscreen")
        let workspace = app.descendants(matching: .any)["design-workspace"].firstMatch
        XCTAssertTrue(workspace.waitForExistence(timeout: 8), app.debugDescription)
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        let composer = app.descendants(matching: .any)["embed-followup-composer"].firstMatch
        XCTAssertTrue(composer.exists)
        // The canvas runs from the bar to the composer instead of collapsing
        // inside an unbounded scroll view.
        XCTAssertGreaterThan(workspace.frame.height, app.frame.height * 0.5, "Design canvas collapsed")
        XCTAssertLessThanOrEqual(header.frame.maxY, workspace.frame.minY + 1)
        attach("Design canvas fills viewport|design-document")
    }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testWebsiteUsesCornerTileAndCompactBar() { checkContentChrome("web-website") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testEventUsesCornerTileAndCompactBar() { checkContentChrome("events-event") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testVideoUsesCornerTileAndCompactBar() { checkContentChrome("videos-video") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testMailUsesCornerTileAndCompactBar() { checkContentChrome("mail-email") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testPDFUsesCornerTileAndCompactBar() { checkContentChrome("pdf") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testImageUsesCornerTileAndCompactBar() { checkContentChrome("image") }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.content
    func testAppSkillEmbedKeepsLargeHeader() {
        let skill = launch("app:web:search", surface: "fullscreen")
        XCTAssertTrue(skill.descendants(matching: .any)["embed-fullscreen-header"].firstMatch.waitForExistence(timeout: 8))
        // Result cards inside the skill have their own corner tiles; only the header matters.
        let header = skill.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        XCTAssertFalse(header.descendants(matching: .any)["embed-preview-corner"].firstMatch.exists,
                       "App skill search must keep the large header")
        // Every fullscreen embed, skills included, keeps the follow-up composer.
        XCTAssertTrue(skill.descendants(matching: .any)["embed-followup-composer"].firstMatch.exists)
        attach("Skill fullscreen keeps large header|app:web:search")
    }

    /// One preview and one fullscreen launch per test: a relaunch that hangs in
    /// the simulator then only affects its own embed type.
    private func checkContentChrome(_ key: String) {
        let preview = launch(key, surface: "preview")
        let shell = preview.descendants(matching: .any)["embed-result-preview"].firstMatch
        XCTAssertTrue(shell.waitForExistence(timeout: 8), "No content preview shell for \(key)")
        XCTAssertTrue(preview.descendants(matching: .any)["embed-preview-corner"].firstMatch.exists,
                      "No corner tile on the \(key) preview")
        attach("Content preview|\(key)")

        let app = launch(key, surface: "fullscreen")
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 8), "No fullscreen header for \(key)")
        let corner = app.descendants(matching: .any)["embed-preview-corner"].firstMatch
        XCTAssertTrue(corner.exists, "No corner tile in the \(key) bar")
        if corner.exists {
            XCTAssertEqual(corner.frame.width, 44, accuracy: 1)
            XCTAssertEqual(corner.frame.minX, app.frame.minX, accuracy: 1, "Tile not flush left for \(key)")
            // The bar starts below the status bar, where the flush tile sits; web min-height 56.
            XCTAssertLessThanOrEqual(header.frame.maxY - corner.frame.minY, 57, "Header not compact for \(key)")
        }
        XCTAssertTrue(app.buttons["embed-more-button"].exists, "No More for \(key)")
        XCTAssertTrue(app.buttons["embed-minimize"].exists, "No Close for \(key)")
        attach("Compact fullscreen|\(key)")
    }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.article
    func testWebsiteArticleShowsHeadingImageSourceActionThenText() {
        let app = launch("web-website", surface: "fullscreen")
        let heading = app.descendants(matching: .any)["embed-article-heading"].firstMatch
        let source = app.buttons["embed-article-source-action"].firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(source.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertLessThan(heading.frame.maxY, source.frame.minY, "Heading must come before the source action")
        let image = app.descendants(matching: .any)["website-fullscreen-image"].firstMatch
        if image.exists {
            XCTAssertLessThanOrEqual(heading.frame.maxY, image.frame.minY + 1)
            XCTAssertLessThanOrEqual(image.frame.maxY, source.frame.minY + 1)
        }
        attach("Article order|web-website|top")
        app.swipeUp()
        app.swipeUp()
        attach("Article order|web-website|scrolled")
    }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.menu
    func testMoreMenuOffersShareEmbedReportAndTypeActions() {
        let app = launch("code-code", surface: "fullscreen")
        let more = app.buttons["embed-more-button"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 8))
        more.tap()
        XCTAssertTrue(app.descendants(matching: .any)["embed-more-actions"].firstMatch.waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["embed-share-button"].exists, "Share embed missing")
        XCTAssertTrue(app.buttons["embed-report-button"].exists, "Report issue missing")
        XCTAssertTrue(app.buttons["embed-copy-button"].exists, "Copy missing")
        XCTAssertFalse(app.buttons["chat-share-button"].exists, "Chat-only Share chat must stay out")
        attach("More menu|code-code")
    }

    // contract-test: direct surface=gui.apple assertions=shared-embed-fullscreen.followup
    func testFollowupComposerStaysAtTheBottom() {
        let app = launch("docs-doc", surface: "fullscreen")
        let composer = app.descendants(matching: .any)["embed-followup-composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertGreaterThan(composer.frame.minY, app.frame.midY, "Composer must sit at the bottom")
        let before = composer.frame
        app.swipeUp()
        XCTAssertEqual(composer.frame.minY, before.minY, accuracy: 2, "Composer must stay put while content scrolls")
        attach("Follow-up composer|docs-doc")
    }

    private func launch(_ key: String, surface: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "web", "--dev-preview-theme", "light",
            "--embed-registry-key", key, "--embed-surface", surface
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "web"
        app.launchEnvironment["DEV_PREVIEW_THEME"] = "light"
        app.launch()
        return app
    }

    private func attach(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
