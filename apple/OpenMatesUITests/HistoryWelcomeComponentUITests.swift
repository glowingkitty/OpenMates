import XCTest
#if os(iOS)
import UIKit
#endif

@MainActor
final class HistoryWelcomeComponentUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }
    // contract-test: supporting surface=gui.apple assertions=chat-navigation.projects.organize,chat-navigation.projects.nested-readable
    func testActualSidebarDragCreatesProjectAndOpensGroupedChats() {
        let app = launchSidebar("organization")
        defer {
            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "Sidebar real drag final state"; screenshot.lifetime = .keepAlways; add(screenshot)
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Sidebar real drag accessibility and delivery receipt"; hierarchy.lifetime = .keepAlways; add(hierarchy)
        }
        let readiness = app.staticTexts["sidebar-fixture-project-ready"]
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "ready"), object: readiness)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed,
            "The synthetic Project account and inventory must be ready before the real drag")
        let transferContract = app.staticTexts["sidebar-fixture-project-state"].label
        XCTAssertTrue(transferContract.contains("dragTypeDeclared=true"), transferContract)
        XCTAssertTrue(transferContract.contains("dragTypeData=true"), transferContract)
        XCTAssertTrue(transferContract.contains("dragTypeBundleDeclared=true"),
                      "The installed app must declare its owned Codable drag type: \(transferContract)")
        let source = sidebarRow("sidebar-pinned", app: app), target = sidebarRow("sidebar-draft", app: app)
        XCTAssertTrue(source.waitForExistence(timeout: 5)); XCTAssertTrue(target.waitForExistence(timeout: 5))
        XCTAssertTrue(source.isHittable); XCTAssertTrue(target.isHittable)
        XCTAssertFalse(app.buttons["chat-project-root-preview-project"].exists,
            "A Project without a recent organized member must not occupy the chat sidebar")
        // Complete the native lift/target handoff before release. This short
        // row-to-row travel otherwise ends while UIKit is still lifting.
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.7, thenDragTo: target.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
                   withVelocity: .default, thenHoldForDuration: 0.35)
        let project = app.buttons["chat-project-root-preview-project"]
        let appeared = project.waitForExistence(timeout: 8)
        let receipt = app.staticTexts["sidebar-fixture-project-state"].label
        if !appeared {
            let metrics = XCTAttachment(string: String(describing: app.descendants(matching: .any)
                .matching(identifier: "native-drag-diagnostics").firstMatch.value) + "\n" + app.debugDescription)
            metrics.name = "Sidebar real drag lifecycle and geometry"; metrics.lifetime = .keepAlways; add(metrics)
            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "Sidebar real drag failure viewport"; screenshot.lifetime = .keepAlways; add(screenshot)
        }
        XCTAssertTrue(appeared, "Linking recent chats must make their Project eligible before top-level organization removes those rows. Synthetic receipt: \(receipt)")
        let creation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@",
            "drop=1;accepted=1;creation=created"), object: app.staticTexts["sidebar-fixture-project-state"])
        XCTAssertEqual(XCTWaiter.wait(for: [creation], timeout: 5), .completed,
            "The whole-card drag must deliver exactly one accepted grouping operation")
        XCTAssertTrue(project.isHittable)
        XCTAssertEqual(app.staticTexts["sidebar-fixture-action-count"].label, "0", "The production drag gesture must not invoke the non-nil action callback")
        XCTAssertFalse(app.staticTexts["sidebar-fixture-action-chat"].exists, "Drag must leave the action overlay closed")
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "Sidebar chat drag creates encrypted Project organization"; shot.lifetime = .keepAlways; add(shot)
        XCTAssertFalse(sidebarRow("sidebar-pinned", app: app).exists, "Organized chats leave top-level history")
        project.tap()
        let grouped = sidebarRow("sidebar-pinned", app: app)
        XCTAssertTrue(grouped.waitForExistence(timeout: 5)); XCTAssertTrue(grouped.isHittable)
        grouped.tap()
        XCTAssertTrue(app.staticTexts["sidebar-fixture-selected-id"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["sidebar-fixture-selected-id"].label, "sidebar-pinned")
    }

    // contract-test: supporting surface=gui.apple assertions=chat-navigation.projects.organize,chats.surface.semantic-parity
    func testStationarySidebarHoldShowsActionsAndNextTapStillSelectsChat() {
        let app = launchSidebar("organization")
        let row = sidebarRow("sidebar-pinned", app: app)
        XCTAssertTrue(row.waitForExistence(timeout: 5)); XCTAssertTrue(row.isHittable)
        row.press(forDuration: 1.1)
        let action = app.staticTexts["sidebar-fixture-action-chat"]
        let opened = action.waitForExistence(timeout: 5)
        if !opened {
            let metrics = XCTAttachment(string: String(describing: app.descendants(matching: .any)
                .matching(identifier: "native-drag-diagnostics").firstMatch.value) + "\n" + app.debugDescription)
            metrics.name = "Sidebar stationary hold lifecycle"; metrics.lifetime = .keepAlways; add(metrics)
            let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "Sidebar stationary hold failure viewport"
            shot.lifetime = .keepAlways; add(shot)
        }
        XCTAssertTrue(opened, "A stationary hold must still open the custom action callback")
        XCTAssertEqual(action.label, "sidebar-pinned")
        XCTAssertEqual(app.staticTexts["sidebar-fixture-action-count"].label, "1")
        XCTAssertFalse(app.staticTexts["sidebar-fixture-selected-id"].exists, "The hold must not also select its Button")
        app.buttons["sidebar-fixture-action-close"].tap()
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: action)
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 5), .completed)
        XCTAssertTrue(row.isHittable); row.tap()
        let selected = app.staticTexts["sidebar-fixture-selected-id"]
        XCTAssertTrue(selected.waitForExistence(timeout: 5)); XCTAssertEqual(selected.label, "sidebar-pinned")
        XCTAssertEqual(app.staticTexts["sidebar-fixture-action-count"].label, "1")
    }

    // contract-test: direct surface=gui.apple assertions=chat-navigation.order.sidebar-header-match,chat-navigation.draft-only.addressable,chat-navigation.empty-new-chat.excluded,drafts.draft-only.presentation
    func testContinuationUsesProductionFilteringAndDraftCard() {
        let app = launch("welcome")
        let ids = app.staticTexts["dev-welcome-eligible-ids"]
        XCTAssertTrue(ids.waitForExistence(timeout: 5))
        // Web sortChats(..., []) preserves encounter order when pin, draft,
        // activity and update values tie; archived pins gain no extra priority.
        XCTAssertEqual(ids.label, "fixture-resume,fixture-pinned,fixture-pinned-archived,fixture-draft",
                       "Tied pinned chats retain fixture encounter order")
        XCTAssertFalse(app.descendants(matching: .any)["welcome-draft-card-fixture-pending-draft"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["welcome-draft-card-fixture-empty-preview"].exists)
        XCTAssertFalse(app.staticTexts["New Chat"].exists)
        let resume = app.descendants(matching: .any).matching(NSPredicate(format: "identifier IN %@", ["welcome-chat-card-fixture-resume", "welcome-chat-compact-card-fixture-resume"])).firstMatch
        resume.tap()
        XCTAssertTrue(app.staticTexts["Continue the research"].firstMatch.exists)
        let carousel = app.scrollViews["welcome-chat-cards-carousel"]
        carousel.swipeLeft(); carousel.swipeLeft()
        let draft = app.descendants(matching: .any)["welcome-draft-card-fixture-draft"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 3))
        XCTAssertEqual(draft.label, "Draft: Before [Audio] after [Image] describe it",
                       "The production continuation carousel must display readable media labels and surrounding text")
        draft.tap()
        XCTAssertTrue((app.descendants(matching: .any)["dev-preview-local-action"].firstMatch.label).contains("open:fixture-draft"))
    }
    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testRealHistoryWindowPagesAndReflowsWithoutAccount() {
        let app = launch("history")
        let transcript = app.descendants(matching: .any)["chat-history-content"].firstMatch
        XCTAssertTrue(transcript.waitForExistence(timeout: 5))
        let initial = transcript.value as? String ?? ""
        XCTAssertTrue(initial.contains("total=160")); XCTAssertTrue(initial.contains("rendered=50"))
        let scroll = app.descendants(matching: .any)["chat-history-container"].firstMatch
        for _ in 0..<12 {
            if (transcript.value as? String ?? "") != initial { break }
            scroll.swipeDown()
        }
        XCTAssertNotEqual(transcript.value as? String, initial, "Actual older navigation must replace the bounded window")
        XCTAssertTrue((transcript.value as? String ?? "").contains("rendered=50"))
        for _ in 0..<12 { scroll.swipeUp() }
        XCTAssertTrue((transcript.value as? String ?? "").contains("rendered=50"))
        #if os(iOS)
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(transcript.exists)
        XCUIDevice.shared.orientation = .portrait
        #endif
        // Native link action is inherited from the isolated host's OpenURLAction.
        var visibleLink: XCUIElement?
        for _ in 0..<8 {
            visibleLink = app.buttons.matching(identifier: "a citation").allElementsBoundByIndex.first { $0.isHittable }
            if visibleLink != nil { break }
            scroll.swipeDown()
        }
        guard let link = visibleLink else {
            XCTFail("Citation must remain interactive after paging/reflow"); return
        }
        link.tap()
        XCTAssertEqual(app.descendants(matching: .any)["dev-preview-local-action"].firstMatch.label, "external-link-intercepted")
        // Citation paragraphs use InlineMarkdownFlowLayout: appendText emits a
        // separate Text element for every whitespace-terminated word. The full
        // rendered sentence is intentionally not one AX StaticText element.
        let words = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", #"^\s*paragraph\s*$"#))
        var paragraphWord: XCUIElement?
        for _ in 0..<6 {
            let viewport = scroll.frame.intersection(app.windows.firstMatch.frame).insetBy(dx: 12, dy: 12)
            paragraphWord = words.allElementsBoundByIndex.reversed().first { word in
                guard word.exists else { return false }
                let frame = word.frame
                return !frame.isEmpty && viewport.contains(frame) && word.isHittable
            }
            if paragraphWord != nil { break }
            scroll.swipeDown()
        }
        guard let word = paragraphWord else {
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "History long-press accessibility hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
            XCTFail("A fully visible rendered paragraph word is missing"); return
        }
        word.press(forDuration: 0.8)
        let copy = app.buttons["message-action-copy"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 3), "Long press must open the real production message menu")
        copy.tap()
        let menuDismissed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: copy)
        XCTAssertEqual(XCTWaiter.wait(for: [menuDismissed], timeout: 3), .completed,
                       "The real Copy message action must run and dismiss the menu")

    }
    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testSidebarUsesFullWidthWrappedProductionRowsAndSelectionSurvivesCollapse() {
        let app = launchSidebar("account")
        let panel = app.otherElements["chat-history-panel"]
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        XCTAssertEqual(panel.frame.width, 390, accuracy: 1)
        let top = app.otherElements["chat-sidebar-topbar"]
        XCTAssertEqual(top.frame.height, 65, accuracy: 1)
        let more = app.buttons["load-more-chats"]
        XCTAssertTrue(more.waitForExistence(timeout: 5)); more.tap()
        let longRow = app.descendants(matching: .any).matching(NSPredicate(format:
            "identifier == 'chat-item-wrapper' AND value == %@", "user-chat:sidebar-long")).firstMatch
        XCTAssertTrue(longRow.waitForExistence(timeout: 5))
        let scroll = app.scrollViews["chat-sidebar-scroll"]
        for _ in 0..<4 { if longRow.isHittable { break }; scroll.swipeUp() }
        XCTAssertEqual(longRow.frame.width, 390, accuracy: 1)
        XCTAssertGreaterThan(longRow.frame.height, 66, "The actual title must wrap across multiple lines, not truncate to a single row")
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "sidebar-account-wrapped-row"; attachment.lifetime = .keepAlways; add(attachment)
        // The trailing blank area belongs to the same production row hit target.
        longRow.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.5)).tap()
        let selectedID = app.staticTexts["sidebar-fixture-selected-id"]
        XCTAssertTrue(selectedID.waitForExistence(timeout: 5)); XCTAssertEqual(selectedID.label, "sidebar-long")
        XCTAssertTrue(app.staticTexts["sidebar-fixture-selected-content"].label.contains("telescope lenses"))
        XCTAssertFalse(panel.exists)
        app.buttons["sidebar-fixture-reopen"].tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        let selected = app.descendants(matching: .any).matching(NSPredicate(format:
            "identifier == 'chat-item-wrapper' AND value == %@", "user-chat:sidebar-long")).firstMatch
        XCTAssertTrue(selected.exists)
        app.buttons["chat-sidebar-close"].tap()
        XCTAssertTrue(selectedID.waitForExistence(timeout: 5)); XCTAssertEqual(selectedID.label, "sidebar-long")
    }

    // contract-test: direct surface=gui.apple assertions=message-input.drafts.preview-persistence
    func testSidebarPureDraftShowsOnlyDraftAndPreviewAndRemainsAddressable() {
        let app = launchSidebar("account")
        let more = app.buttons["load-more-chats"]
        XCTAssertTrue(more.waitForExistence(timeout: 5)); more.tap()
        let draft = sidebarRow("sidebar-pure-draft", app: app)
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertTrue(draft.label.contains("Draft"))
        XCTAssertTrue(draft.label.contains("Before [Audio] after [Image] describe it"))
        XCTAssertFalse(draft.label.contains("embed_id"))
        XCTAssertFalse(draft.label.contains("```"))
        XCTAssertFalse(sidebarRow("sidebar-empty-shell", app: app).exists)
        XCTAssertFalse(sidebarRow("sidebar-pending-draft", app: app).exists)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Sidebar canonical mixed-media draft preview"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertFalse(draft.label.contains("New Chat"))
        XCTAssertFalse(draft.descendants(matching: .any)["chat-row-title"].exists)
        XCTAssertFalse(draft.descendants(matching: .any)["chat-row-profile"].exists)
        draft.tap()
        XCTAssertTrue(app.staticTexts["sidebar-fixture-selected-id"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["sidebar-fixture-selected-id"].label, "sidebar-pure-draft")
        app.buttons["sidebar-fixture-reopen"].tap()
        let titled = sidebarRow("sidebar-long", app: app)
        XCTAssertTrue(titled.waitForExistence(timeout: 5)); titled.tap()
        XCTAssertEqual(app.staticTexts["sidebar-fixture-selected-id"].label, "sidebar-long")
    }

    // contract-test: direct surface=gui.apple assertions=chats.surface.semantic-parity
    func testSidebarPhysicalClicksSwitchBetweenDistinctRows() {
        let app = launchSidebar("account")
        for id in ["sidebar-pinned", "sidebar-draft", "sidebar-pinned"] {
            let row = sidebarRow(id, app: app)
            XCTAssertTrue(row.waitForExistence(timeout: 5)); XCTAssertTrue(row.isHittable)
            // Coordinate events exercise the Button's physical hit path, rather
            // than an accessibility press that can bypass competing gestures.
            row.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.5)).tap()
            let selected = app.staticTexts["sidebar-fixture-selected-id"]
            let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", id), object: selected)
            XCTAssertEqual(XCTWaiter.wait(for: [changed], timeout: 5), .completed)
            XCTAssertEqual(selected.label, id)
            app.buttons["sidebar-fixture-reopen"].tap()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testSidebarSearchUsesActualInMemoryEngineAndOpensMatchingConversation() {
        let app = launchSidebar("account")
        let openSearch = app.buttons["search-button"]
        XCTAssertTrue(openSearch.waitForExistence(timeout: 5)); openSearch.tap()
        let input = app.textFields["search-input"]
        XCTAssertTrue(input.waitForExistence(timeout: 5)); input.typeText("telescope\n")
        let result = app.buttons.matching(identifier: "search-chat-item").matching(NSPredicate(format: "label == %@", "Telescope research")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons.matching(identifier: "search-message-snippet").firstMatch.exists,
            "The same production engine must find message text from the detached store")
        // Replace a completed query through the real field. A cancelled matcher
        // must not republish the prior transcript while the new query settles.
        let missing = "unmatched"
        replaceSearchQuery(input, with: missing, in: app)
        XCTAssertTrue(app.staticTexts["search-no-results"].waitForExistence(timeout: 5))
        XCTAssertFalse(result.exists)
        replaceSearchQuery(input, with: "telescope", in: app)
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        result.tap()
        let selectedID = app.staticTexts["sidebar-fixture-selected-id"]
        XCTAssertTrue(selectedID.waitForExistence(timeout: 5)); XCTAssertEqual(selectedID.label, "sidebar-pinned")
        XCTAssertTrue(app.staticTexts["sidebar-fixture-selected-content"].label.contains("telescope lenses"))
        app.buttons["sidebar-fixture-reopen"].tap()
        XCTAssertTrue(app.buttons["search-button"].waitForExistence(timeout: 5))
        XCTAssertFalse(input.exists, "Selection closes the actual search state before reopening the sidebar")
    }

    private func replaceSearchQuery(_ input: XCUIElement, with query: String, in app: XCUIApplication) {
        guard let existing = input.value as? String, existing != input.placeholderValue else {
            XCTFail("A real existing search query is required for replacement")
            return
        }
        XCTAssertLessThanOrEqual(existing.count, 12, "Keep the query fully visible for deterministic native caret placement")
        // Both synthetic queries fit completely in the field. A tap beyond
        // their rendered text places the native caret at the end.
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: existing.count))
        let cleared = input.value as? String
        guard let cleared, cleared.isEmpty || cleared == input.placeholderValue else {
            let state = XCTAttachment(string: app.debugDescription)
            state.name = "search-native-delete-did-not-clear-field"; state.lifetime = .keepAlways; add(state)
            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "search-native-delete-partial-query"; screenshot.lifetime = .keepAlways; add(screenshot)
            XCTFail("Native deletion must empty the complete query before replacement")
            return
        }
        input.typeText(query)
        XCTAssertEqual(input.value as? String, query,
            "Check the actual field value before evaluating search results")
        input.typeText("\n")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testSidebarSearchClearAndCloseRestoreListAndHiddenActionDoesNotFakeUnlock() {
        let app = launchSidebar("guest")
        app.buttons["search-button"].tap()
        let input = app.textFields["search-input"]
        XCTAssertTrue(input.waitForExistence(timeout: 5)); input.typeText("no-matching-guest-fixture\n")
        XCTAssertTrue(app.staticTexts["search-no-results"].waitForExistence(timeout: 5))
        app.buttons["search-close-button"].tap()
        XCTAssertTrue(app.otherElements["chat-history-panel"].waitForExistence(timeout: 5))
        XCTAssertFalse(input.exists)
        XCTAssertFalse(app.staticTexts["chat-sidebar-section-intro"].exists)
        XCTAssertTrue(app.staticTexts["chat-sidebar-section-examples"].exists)
        app.buttons["chat-sidebar-show-hidden"].tap()
        XCTAssertTrue(app.staticTexts["sidebar-fixture-hidden-boundary"].waitForExistence(timeout: 5))
        app.buttons["sidebar-fixture-hidden-return"].tap()
        XCTAssertFalse(app.staticTexts["sidebar-fixture-hidden-boundary"].exists)
        XCTAssertTrue(app.buttons["chat-sidebar-show-hidden"].exists)
    }

    // Same visible-row expansion contract as web show-more-chats-flow.spec.ts;
    // use the real production button, rows and selected transcript fixture.
    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testSidebarDateGroupsAndShowMoreRevealTheNextTwentyPersonalChats() {
        let app = launchSidebar("dated")
        XCTAssertTrue(app.staticTexts["chat-sidebar-section-today"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["chat-sidebar-section-pinned"].exists,
                       "Pins keep their sort priority but use the same web date sections")
        let scroll = app.scrollViews["chat-sidebar-scroll"]
        let more = app.buttons["load-more-chats"]
        for _ in 0..<8 { if more.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(more.isHittable); more.tap()
        let row = sidebarRow("sidebar-dated-30", app: app)
        for _ in 0..<10 { if row.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(row.isHittable, "The first expansion exposes the actual 31st personal row")
        XCTAssertTrue(app.staticTexts["chat-sidebar-section-month_2026_8"].exists)
        row.tap()
        XCTAssertEqual(app.staticTexts["sidebar-fixture-selected-id"].label, "sidebar-dated-30")
        XCTAssertTrue(app.staticTexts["sidebar-fixture-selected-content"].label.contains("telescope lenses"))
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testSidebarKeepsSearchSelectedOldChatWhenReturningToNewChat() {
        let app = launchSidebar("dated")
        app.buttons["search-button"].tap()
        let input = app.textFields["search-input"]
        XCTAssertTrue(input.waitForExistence(timeout: 5)); input.typeText("Historic\n")
        let result = app.buttons.matching(identifier: "search-chat-item")
            .matching(NSPredicate(format: "label == %@", "Historic telescope archive")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 5)); result.tap()
        let selected = app.staticTexts["sidebar-fixture-selected-id"]
        XCTAssertTrue(selected.waitForExistence(timeout: 5)); XCTAssertEqual(selected.label, "sidebar-dated-34")
        app.buttons["sidebar-fixture-new-chat"].tap()
        XCTAssertFalse(selected.exists)
        let retained = sidebarRow("sidebar-dated-34", app: app)
        let scroll = app.scrollViews["chat-sidebar-scroll"]
        for _ in 0..<8 { if retained.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(retained.isHittable, "The old search selection remains a real mounted row outside the recent window")
        XCTAssertTrue(app.staticTexts["chat-sidebar-section-month_2026_7"].exists)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "sidebar-retained-old-chat-date-section"; screenshot.lifetime = .keepAlways; add(screenshot)
        retained.tap()
        XCTAssertTrue(selected.waitForExistence(timeout: 5)); XCTAssertEqual(selected.label, "sidebar-dated-34")
        XCTAssertTrue(app.staticTexts["sidebar-fixture-selected-content"].label.contains("telescope lenses"))
    }

    private func sidebarRow(_ id: String, app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format:
            "identifier == 'chat-item-wrapper' AND value == %@", "user-chat:\(id)")).firstMatch
    }

    // contract-test: supporting surface=gui.apple assertions=landing-onboarding.legacy-intros-retired,public-example-chats.catalog.discoverable
    func testGuestSidebarKeepsClickableExamplesAfterRetiringIntroSeeds() {
        let app = launchSidebar("guest")
        XCTAssertFalse(app.staticTexts["chat-sidebar-section-intro"].exists)
        XCTAssertFalse(app.staticTexts["Who develops OpenMates?"].exists)
        XCTAssertTrue(app.staticTexts["chat-sidebar-section-examples"].exists)
        let row = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND value == %@", "chat-item-wrapper", "public-chat")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.isHittable)
        row.tap()
        let selection = app.staticTexts["sidebar-fixture-selected-id"]
        XCTAssertTrue(selection.waitForExistence(timeout: 5))
        XCTAssertTrue(selection.label.hasPrefix("example-"), selection.label)
    }

    private func launchSidebar(_ variant: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "sidebar", "--ui-test-drag-diagnostics", "--dev-preview-variant", variant,
            "--dev-preview-width", "390", "--dev-preview-height", "844", "--ui-test-expose-chat-ids",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let root = app.descendants(matching: .any)["dev-preview-root"].firstMatch
        XCTAssertTrue(root.waitForExistence(timeout: 10))
        XCTAssertEqual(root.value as? String, "auth=not-started;store=detached;socket=disconnected")
        return app
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testWorkspaceKeepsActualEmbedRouteAcrossReflow() throws {
        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("Split workspace acceptance runs on iPad") }
        let previousOrientation = XCUIDevice.shared.orientation
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = previousOrientation }
        #endif
        let app = launch("history", variant: "workspace")
        #if os(iOS)
        // Launch may restore the app's prior orientation. Establish the actual
        // mounted split viewport after launch, rather than assuming the request stuck.
        XCUIDevice.shared.orientation = .landscapeLeft
        #endif
        let workspace = app.descendants(matching: .any)["chat-embed-workspace"].firstMatch
        let landscapeReady = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            workspace.exists && workspace.frame.width >= 1024
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [landscapeReady], timeout: 8), .completed,
            "Workspace acceptance requires the actual wide mounted viewport")
        let card = app.buttons["embed-preview"].firstMatch
        let scroll = app.descendants(matching: .any)["chat-history-container"].firstMatch
        let anchor = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Workspace result reference")).firstMatch
        func targetIsFullyVisible() -> Bool {
            guard card.exists, anchor.exists else { return false }
            let viewport = scroll.frame.intersection(app.windows.firstMatch.frame).insetBy(dx: 4, dy: 12)
            return card.isHittable && anchor.isHittable
                && viewport.contains(card.frame) && viewport.contains(anchor.frame)
        }
        // A sliver of a card at the lower edge is hittable, but cannot be the
        // scroll-restoration baseline. Capture its actual adjacent paragraph too.
        for _ in 0..<8 {
            if targetIsFullyVisible() { break }
            scroll.swipeUp()
        }
        guard targetIsFullyVisible() else {
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Workspace anchor accessibility hierarchy"; hierarchy.lifetime = .keepAlways; add(hierarchy)
            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "Workspace anchor viewport"; screenshot.lifetime = .keepAlways; add(screenshot)
            XCTFail("The complete embed card and exact transcript anchor must both be visible before opening")
            return
        }
        let history = app.descendants(matching: .any)["chat-history-content"].firstMatch
        let historyWindowBefore = history.value as? String
        XCTAssertNotNil(historyWindowBefore)
        XCTAssertTrue(historyWindowBefore?.contains("total=8") == true,
                      "The pane fixture stays small; the separate160-row fixture covers long history")
        XCTAssertTrue(historyWindowBefore?.contains("rendered=8") == true)
        card.tap()
        let pane = app.descendants(matching: .any)["workspace-transcript"].firstMatch
        let embedPane = app.descendants(matching: .any)["workspace-embed"].firstMatch
        XCTAssertTrue(embedPane.waitForExistence(timeout: 5))
        let settledSplit = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            abs(pane.frame.width - 400) <= 2 && abs(embedPane.frame.minX - pane.frame.maxX - 10) <= 2
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settledSplit], timeout: 5), .completed)
        XCTAssertEqual(pane.frame.width, 400, accuracy: 2)
        XCTAssertEqual(embedPane.frame.minX - pane.frame.maxX, 10, accuracy: 2)
        XCTAssertEqual(embedPane.frame.width, workspace.frame.width - 410, accuracy: 2)
        XCTAssertEqual(embedPane.frame.maxX, workspace.frame.maxX, accuracy: 2,
                       "The split embed pane must consume the complete trailing workspace width")
        let fullscreenHeader = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        XCTAssertTrue(fullscreenHeader.waitForExistence(timeout: 3))
        XCTAssertEqual(fullscreenHeader.frame.minX, embedPane.frame.minX, accuracy: 2)
        XCTAssertEqual(fullscreenHeader.frame.maxX, embedPane.frame.maxX, accuracy: 2,
                       "Fullscreen content must render across the complete pane, without a blank chat-width strip")
        let child = app.buttons["embed-preview-preview-web-search-result-1"].firstMatch
        XCTAssertTrue(child.waitForExistence(timeout: 5))
        if !child.isHittable { app.swipeUp() }
        child.tap()
        let title = app.staticTexts["Top 10 Restaurants in Berlin - Local Guide"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        let hideChat = app.buttons["workspace-hide-chat"]
        XCTAssertTrue(hideChat.isHittable, "iPad landscape must expose real split hide control")
        hideChat.tap()
        let restore = app.buttons["embed-show-chat-button"]
        XCTAssertTrue(restore.waitForExistence(timeout: 3))
        restore.tap()
        XCTAssertTrue(hideChat.waitForExistence(timeout: 3))

        app.buttons["Toggle sidebar"].tap()
        app.buttons["Toggle sidebar"].tap()
        XCTAssertTrue(title.waitForExistence(timeout: 3), "Sidebar must preserve the selected result route")
        app.buttons["Toggle settings"].tap()
        // The owned guest preview opens the existing Learning setup route directly.
        // The public guest menu does not expose a Learning toggle.
        XCTAssertFalse(app.switches["learning-mode-toggle-wrapper"].firstMatch.exists)
        let learningPage = app.scrollViews["learning-mode-settings-page"]
        XCTAssertTrue(learningPage.waitForExistence(timeout: 3))
        app.buttons["learning-mode-enable-button"].tap()
        XCTAssertTrue(app.buttons["learning-mode-disable-button"].waitForExistence(timeout: 3),
                      "Actual production settings controls mutate only their owned guest fixture session")
        for width in ["730pt", "390pt", "Available width"] {
            app.buttons[width].tap()
            XCTAssertTrue(learningPage.waitForExistence(timeout: 3), "Actual settings destination must survive reflow")
            XCTAssertTrue(app.buttons["learning-mode-disable-button"].exists, "Owned local learning state must also survive reflow")
        }
        app.buttons["390pt"].tap()
        app.buttons["Toggle sidebar"].tap()
        let sidebarClose = app.buttons["chat-sidebar-close"]
        let settingsPane = app.descendants(matching: .any)["workspace-settings"].firstMatch
        let learningDisable = app.buttons["learning-mode-disable-button"]
        let sidebarPanel = app.descendants(matching: .any)["chat-history-panel"].firstMatch
        func settingsIsInactive(outside visibleBounds: CGRect) -> Bool {
            // XCUI retains native nodes from the mounted hidden subtree. Their
            // existence is not visibility: require both disabled real actions
            // and zero overlap with the actual constrained workspace viewport.
            (!settingsPane.exists || (!settingsPane.isEnabled && !settingsPane.frame.intersects(visibleBounds)))
                && (!learningDisable.exists || (!learningDisable.isEnabled && !learningDisable.frame.intersects(visibleBounds)))
        }
        let phoneSidebarSettled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            sidebarClose.exists && sidebarClose.isHittable && sidebarPanel.exists
                && abs(sidebarPanel.frame.width - 390) <= 1 && settingsIsInactive(outside: sidebarPanel.frame)
        }, object: nil)
        guard XCTWaiter.wait(for: [phoneSidebarSettled], timeout: 3) == .completed else {
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Phone sidebar settings accessibility"; hierarchy.lifetime = .keepAlways; add(hierarchy)
            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "Phone sidebar settings settled viewport"; screenshot.lifetime = .keepAlways; add(screenshot)
            XCTFail("Phone sidebar must be interactive while retained settings actions are disabled and outside its visible bounds")
            return
        }
        let phoneVisibleBounds = sidebarPanel.frame
        // Use the actual product close control rather than the fixture toggle.
        sidebarClose.tap()
        let phoneWorkspaceSettled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (!sidebarClose.exists || !sidebarClose.isHittable) && settingsIsInactive(outside: phoneVisibleBounds)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [phoneWorkspaceSettled], timeout: 3), .completed,
                       "Closing sidebar must not reopen settings")
        app.buttons["Toggle settings"].tap()
        let settingsRestored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            learningDisable.exists && learningDisable.isEnabled && learningDisable.isHittable
                && phoneVisibleBounds.intersects(learningDisable.frame)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settingsRestored], timeout: 3), .completed,
                       "Reopening restores the existing settings destination, enabled state and actual visible action")
        learningDisable.tap()
        XCTAssertTrue(app.buttons["learning-mode-enable-button"].waitForExistence(timeout: 3),
                      "Restored settings controls remain functional after their ancestor was hidden")
        app.buttons["Toggle settings"].tap()
        app.buttons["Available width"].tap()
        XCTAssertTrue(title.waitForExistence(timeout: 3), "Actual selected child must survive settings and reflow")
        app.buttons["embed-minimize"].firstMatch.tap()
        XCTAssertTrue(child.waitForExistence(timeout: 3), "Close child restores parent route")
        app.buttons["embed-minimize"].firstMatch.tap()
        XCTAssertTrue(scroll.waitForExistence(timeout: 3), "Close parent restores the same mounted transcript")
        XCTAssertEqual(history.value as? String, historyWindowBefore, "No history page replacement on pane transitions")
        XCTAssertTrue(anchor.isHittable, "The original visible transcript anchor must remain visible")
    }

    private func launch(_ component: String, variant: String = "default") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", component, "--ui-test-history-window-metrics", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launchArguments += ["--dev-preview-variant", variant]
        app.launch()
        let root = app.descendants(matching: .any)["dev-preview-root"].firstMatch
        XCTAssertTrue(root.waitForExistence(timeout: 10))
        XCTAssertEqual(root.value as? String, "auth=not-started;store=detached;socket=disconnected")
        return app
    }
}
