// Focused, account-free interaction coverage for the isolated preview host.
// Every scenario launches production components with synthetic fixture state.
// No test account, backend, notification injector, or saved draft is required.
// These checks prove local interaction wiring; visual parity still requires a
// rendered comparison against each registry URL and user approval of the web UI.

import XCTest
#if os(iOS)
import UIKit
#endif

@MainActor
final class DevComponentPreviewUITests: XCTestCase {
    // contract-test: direct surface=gui.apple assertions=apple-local-model-lab.optional-downloads,settings-ui.composition.canonical-and-accessible
    func testDownloadedOfflineCapabilitiesToggleIndependentlyAndRemoveWithoutCompletedProgress() {
        let app = launch(component: "notification", variant: "offline-ready")
        XCTAssertTrue(element(app, "settings-offline-models-page").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "offline-ai-download-progress").exists)
        XCTAssertFalse(element(app, "offline-ai-settings-progress-summary").exists)
        XCTAssertFalse(app.buttons["offline-ai-settings-download"].exists)
        for title in ["Speech to text", "Text to speech", "Enhanced anonymization"] {
            XCTAssertTrue(app.staticTexts[title].exists)
        }
        let receipt = app.staticTexts["offline-ai-fixture-capabilities"]
        for id in ["whisper", "supertonic3", "privacyFilter"] {
            let row = element(app, "offline-ai-capability-\(id)")
            let toggle = row.switches.firstMatch
            XCTAssertTrue(toggle.waitForExistence(timeout: 3))
            XCTAssertTrue(toggle.isHittable)
            XCTAssertEqual(toggle.value as? String, "On")
            toggle.tap()
            XCTAssertEqual(toggle.value as? String, "Off")
            XCTAssertTrue(receipt.label.contains("ready=privacyFilter,supertonic3,whisper"))
            let remainingEnabled = ["privacyFilter", "supertonic3", "whisper"].filter { $0 != id }.joined(separator: ",")
            XCTAssertEqual(receipt.label, "enabled=\(remainingEnabled);ready=privacyFilter,supertonic3,whisper")
            toggle.tap()
            XCTAssertEqual(toggle.value as? String, "On")
            XCTAssertEqual(receipt.label, "enabled=privacyFilter,supertonic3,whisper;ready=privacyFilter,supertonic3,whisper")
            let remove = app.buttons["offline-ai-remove-\(id)"]
            XCTAssertTrue(remove.isHittable)
        }
        attachScreenshot("Downloaded offline capabilities have independent toggles and delete icons without a completed progress bar")
        app.buttons["offline-ai-remove-whisper"].tap()
        XCTAssertFalse(app.buttons["offline-ai-remove-whisper"].exists)
        XCTAssertTrue(app.buttons["offline-ai-remove-supertonic3"].exists)
        XCTAssertTrue(app.buttons["offline-ai-remove-privacyFilter"].exists)
        XCTAssertTrue(receipt.label.contains("ready=privacyFilter,supertonic3"))
        XCTAssertTrue(app.buttons["offline-ai-settings-download"].isHittable)
        XCTAssertFalse(element(app, "offline-ai-download-progress").exists)
        attachScreenshot("Removing one capability preserves the other installed capabilities")
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        if let testRun, testRun.failureCount > 0 {
            attachScreenshot("Component preview failure — \(name)")
            let hierarchy = XCTAttachment(string: XCUIApplication().debugDescription)
            hierarchy.name = "Component preview accessibility hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
        }
        try super.tearDownWithError()
    }

    // contract-test: supporting surface=gui.apple assertions=apple-local-model-lab.optional-downloads
    func testOfflineModelOfferRequiresExplicitDownloadAndLaterDismissesWithoutTransfer() {
        let app = launch(component: "notification", variant: "offline-offer")
        let later = app.buttons["offline-ai-later"], download = app.buttons["offline-ai-download"]
        XCTAssertTrue(later.waitForExistence(timeout: 10))
        XCTAssertTrue(later.isHittable); XCTAssertTrue(download.isHittable)
        XCTAssertEqual(app.staticTexts["offline-ai-fixture-actions"].label, "downloads=0;later=0;phase=offered")
        attachScreenshot("Optional offline model consent before any download")
        later.tap()
        XCTAssertEqual(app.staticTexts["offline-ai-fixture-actions"].label, "downloads=0;later=1;phase=deferred")
        XCTAssertFalse(download.exists)
    }

    // contract-test: supporting surface=gui.apple assertions=apple-local-model-lab.optional-downloads
    func testOfflineModelDownloadUsesOpacityHeaderAndOpensOfflineSettings() {
        let app = launch(component: "notification", variant: "offline-offer")
        let download = app.buttons["offline-ai-download"]
        XCTAssertTrue(download.waitForExistence(timeout: 10)); XCTAssertTrue(download.isHittable)
        download.tap()
        let header = app.buttons["offline-ai-download-status"]
        XCTAssertTrue(header.waitForExistence(timeout: 3)); XCTAssertTrue(header.isHittable)
        XCTAssertEqual(header.value as? String, "downloading;motion=opacity")
        XCTAssertFalse(element(app, "offline-ai-model-pack-notification").exists)
        attachScreenshot("Active download uses the subtle opacity header indicator")
        header.tap()
        XCTAssertTrue(element(app, "settings-offline-models-page").waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["offline-ai-pause"].isHittable)
        XCTAssertEqual(app.staticTexts["offline-ai-fixture-settings-route"].label, "ai/localmodels")
    }

    // contract-test: supporting surface=gui.apple assertions=apple-local-model-lab.optional-downloads,apple-live-activities.download.progress
    func testOfflineModelDownloadShowsHeaderAndSettingsProgressPauseResumeAndCancelWithReducedMotion() {
        let app = launch(component: "notification", variant: "offline-reduced")
        let download = app.buttons["offline-ai-download"]
        XCTAssertTrue(download.waitForExistence(timeout: 10)); XCTAssertTrue(download.isHittable)
        download.tap()
        let header = app.buttons["offline-ai-download-status"]
        XCTAssertTrue(header.waitForExistence(timeout: 3)); XCTAssertTrue(header.isHittable)
        XCTAssertFalse(element(app, "offline-ai-model-pack-notification").exists,
                       "Download must dismiss the consent notification without replacing it with a progress banner")
        XCTAssertFalse(app.buttons["offline-ai-pause"].exists, "Transfer controls live in settings")
        XCTAssertEqual(header.value as? String, "downloading;motion=static")
        XCTAssertEqual(app.staticTexts["offline-ai-fixture-live-activity"].label, "items=1;bytes=575000000/2300000000")
        attachScreenshot("Download keeps only a subtle static header icon with reduced motion")
        header.tap()
        XCTAssertEqual(app.staticTexts["offline-ai-fixture-settings-route"].label, "ai/localmodels")
        XCTAssertTrue(element(app, "settings-offline-models-page").waitForExistence(timeout: 3))
        let pause = app.buttons["offline-ai-pause"]
        XCTAssertTrue(pause.isHittable)
        let progress = element(app, "offline-ai-download-progress")
        XCTAssertTrue(progress.exists); XCTAssertEqual(progress.value as? String, "25%")
        let summary = app.staticTexts["offline-ai-settings-progress-summary"].label
        XCTAssertTrue(summary.hasPrefix("Speech to text: Downloading."))
        XCTAssertFalse(summary.contains("Whisper")); XCTAssertFalse(summary.contains("Supertonic"))
        XCTAssertTrue(app.staticTexts["Text to speech"].exists)
        XCTAssertTrue(app.staticTexts["Enhanced anonymization"].exists)
        attachScreenshot("Offline models settings shows capabilities byte progress and pause cancel controls")
        pause.tap()
        let resume = app.buttons["offline-ai-resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 3)); XCTAssertTrue(resume.isHittable)
        XCTAssertFalse(element(app, "offline-ai-model-pack-notification").exists)
        resume.tap()
        XCTAssertTrue(pause.waitForExistence(timeout: 3))
        app.buttons["offline-ai-cancel"].tap()
        XCTAssertEqual(app.staticTexts["offline-ai-fixture-actions"].label, "downloads=2;later=0;phase=cancelled")
        XCTAssertEqual(app.staticTexts["offline-ai-fixture-live-activity"].label, "items=0;bytes=0/0")
        XCTAssertFalse(header.exists)
        XCTAssertFalse(pause.exists)
        XCTAssertFalse(element(app, "offline-ai-model-pack-notification").exists)
    }

    // contract-test: supporting surface=gui.apple assertions=settings-ui.composition.canonical-and-accessible,apple-notifications.delivery.confirmed-action-haptics
    func testNotificationStackShowsThreeCardsAndRevealsRetainedNoticeAfterDismiss() {
        let app = launch(component: "notification", variant: "stack")
        let dismiss = app.buttons["notification-dismiss"]
        XCTAssertTrue(dismiss.waitForExistence(timeout: 10))
        XCTAssertTrue(dismiss.isHittable)
        XCTAssertEqual(app.buttons.matching(identifier: "notification-dismiss").count, 1,
            "Only the visible top card may participate in notification feedback")
        XCTAssertTrue(app.staticTexts["Changes saved"].exists)
        attachScreenshot("Production three-card notification stack")
        dismiss.tap()
        XCTAssertTrue(app.staticTexts["Reconnecting..."].firstMatch.waitForExistence(timeout: 3))
        XCTAssertTrue(dismiss.isHittable)
        XCTAssertEqual(app.buttons.matching(identifier: "notification-dismiss").count, 1,
            "Only the visible top card may participate in notification feedback")
        attachScreenshot("Dismissed success reveals existing processing connection")
        dismiss.tap()
        XCTAssertTrue(app.staticTexts["First notice"].waitForExistence(timeout: 3))
        XCTAssertTrue(dismiss.isHittable)
        XCTAssertEqual(app.buttons.matching(identifier: "notification-dismiss").count, 1,
            "Only the visible top card may participate in notification feedback")
        XCTAssertTrue(dismiss.isEnabled, "A promoted retained card must enable its real dismiss button")
        dismiss.tap()
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: dismiss)
        waitForExpectations(timeout: 3)
        XCTAssertFalse(app.staticTexts["First notice"].exists)
        XCTAssertFalse(element(app, "notification").exists, "All three production cards must be removed")
    }

    // contract-test: supporting surface=gui.apple assertions=settings-ui.composition.canonical-and-accessible
    func testNotificationCardRendersAndDismissesProductionControl() {
        let app = launch(component: "notification", variant: "connection")
        let card = element(app, "notification")
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertGreaterThanOrEqual(card.frame.height, 90)
        XCTAssertLessThanOrEqual(card.frame.width, 430)
        let dismiss = app.buttons["notification-dismiss"]
        XCTAssertTrue(dismiss.isHittable)
        XCTAssertTrue(element(app, "notification-activity").exists)
        attachScreenshot("Production reconnect notification cloud card and activity")
        dismiss.tap()
        let removed = NSPredicate(format: "exists == false")
        expectation(for: removed, evaluatedWith: card)
        waitForExpectations(timeout: 3)
    }

    // contract-test: supporting surface=gui.apple assertions=settings-ui.composition.canonical-and-accessible
    func testNotificationCardProgressAndSuccessLayout() {
        let app = launch(component: "notification", variant: "progress")
        let card = element(app, "notification")
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Your settings have been updated successfully."].exists)
        let progress = element(app, "notification-progress")
        XCTAssertTrue(progress.exists)
        XCTAssertEqual(progress.frame.height, 4, accuracy: 0.5)
        let initialWidth = progress.frame.width
        XCTAssertGreaterThan(initialWidth, 0)
        XCTAssertLessThan(initialWidth, card.frame.width,
                          "The duration bar must expose its partially filled width")
        XCTAssertEqual(progress.frame.minX, card.frame.minX, accuracy: 1)
        let fillAdvances = NSPredicate { _, _ in
            progress.frame.width > initialWidth + card.frame.width * 0.05
                && progress.frame.width <= card.frame.width + 1
        }
        expectation(for: fillAdvances, evaluatedWith: progress)
        waitForExpectations(timeout: 3)
        XCTAssertEqual(progress.frame.maxY, card.frame.maxY, accuracy: 1)
        XCTAssertTrue(app.buttons["notification-dismiss"].isHittable)
        attachScreenshot("Production success notification with timed progress")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testBerlinResultsMapFitsCityMarkersAndKeepsSelectionCalendarFilters() {
        let app = launch(component: "message", variant: "results-berlin-map")
        let map = element(app, "embeds-results-view-panel-map")
        XCTAssertTrue(map.waitForExistence(timeout: 10))
        let markers = app.buttons.matching(identifier: "embeds-map-view-endpoint-marker")
        XCTAssertEqual(markers.count, 3)
        let cityMarkers = markers.allElementsBoundByIndex
        cityMarkers.forEach {
            XCTAssertTrue($0.isHittable, "The city camera must expose all Berlin markers")
            XCTAssertTrue(map.frame.contains($0.frame), "Pins must fit completely inside the map")
        }
        let initialSpread = cityMarkers.map { $0.frame.midX }.max()! - cityMarkers.map { $0.frame.midX }.min()!
        XCTAssertGreaterThan(initialSpread, 70, "Nearby venues must be visibly separated at city scale")
        attachScreenshot("Berlin events city map with Apple Maps tiles")

        let zoomOut = app.buttons["embeds-map-view-zoom-out"]
        XCTAssertTrue(zoomOut.isHittable)
        zoomOut.tap()
        let spreadShrinks = NSPredicate { _, _ in
            let frames = markers.allElementsBoundByIndex.map { $0.frame.midX }
            guard let first = frames.min(), let last = frames.max() else { return false }
            return last - first < initialSpread * 0.8
        }
        expectation(for: spreadShrinks, evaluatedWith: app)
        waitForExpectations(timeout: 5)
        app.buttons["embeds-map-view-zoom-in"].tap()

        markers.allElementsBoundByIndex.first(where: { $0.isHittable })?.tap()
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-card").count, 1,
                       "A map pin must select its actual event card")
        let showAll = app.buttons["embeds-map-view-show-all"]
        XCTAssertTrue(showAll.isHittable)
        showAll.tap()
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-card").count, 3)

        app.buttons["embeds-results-view-tab-calendar"].tap()
        XCTAssertTrue(element(app, "embeds-results-view-panel-calendar").waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-results-view-calendar-item").count, 3)
        attachScreenshot("Berlin events calendar after map selection")
        app.buttons["embeds-map-view-filter-button"].tap()
        XCTAssertTrue(element(app, "embeds-map-view-filter-price").exists)
        XCTAssertTrue(element(app, "embeds-map-view-filter-providers").exists)
        app.buttons["embeds-map-view-filter-button"].tap()
        app.buttons["embeds-results-view-tab-map"].tap()
        XCTAssertEqual(app.buttons.matching(identifier: "embeds-map-view-endpoint-marker").count, 3)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testComposerEditsSubmitsAndRemovesLocalAttachment() throws {
        let app = launch(component: "composer", variant: "filled", props: ["text": "Synthetic preview draft"])
        let editor = element(app, "message-editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.tap()
        editor.typeText(" edited")
        XCTAssertTrue((editor.value as? String)?.contains("edited") == true)
        attachScreenshot("Production composer focused with edited text")
        app.buttons["send-button"].tap()
        assertAction("submitted-locally", in: app)

        app.terminate()
        let attachmentApp = launch(component: "composer", variant: "attachment")
        // Use the real translated control so missing catalog keys fail visibly.
        let remove = attachmentApp.buttons["Remove"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        remove.tap()
        assertAction("attachment-removed", in: attachmentApp)
        XCTAssertFalse(remove.exists)
        XCTAssertFalse((element(attachmentApp, "message-editor").value as? String)?.contains("Synthetic preview draft") == true,
                       "Launching another fixture must not restore an earlier preview draft")
        attachScreenshot("Composer local attachment removed")
    }

    // contract-test: direct surface=gui.apple assertions=message-input.actions.visibility
    func testComposerAttachmentMenuOpensAndSelectsLocalFileFixture() throws {
        let app = launch(component: "composer", variant: "focused")
        let toggle = app.buttons["composer-attachment-toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        XCTAssertTrue(toggle.isHittable)
        toggle.tap()

        for identifier in ["composer-attachment-drawing", "composer-attachment-location", "composer-attachment-camera", "composer-attachment-files"] {
            let action = app.buttons[identifier]
            XCTAssertTrue(action.waitForExistence(timeout: 5), "Missing menu action: \(identifier)")
            XCTAssertTrue(action.isHittable, "Menu action is covered: \(identifier)")
        }
        attachScreenshot("Isolated composer attachment menu open")

        app.buttons["composer-attachment-files"].tap()
        assertAction("attachment-added", in: app)
        XCTAssertFalse(app.buttons["composer-attachment-files"].exists)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testMessageThinkingExpandsAndCollapses() {
        let app = launch(component: "message", variant: "thinking")
        let expand = app.buttons["Expand AI reasoning"]
        XCTAssertTrue(expand.waitForExistence(timeout: 10))
        expand.tap()
        let collapse = app.buttons["Collapse AI reasoning"]
        XCTAssertTrue(collapse.waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@",
                         "The user wants to migrate from Svelte 4 to Svelte 5.")).firstMatch.exists)
        attachScreenshot("Production message thinking expanded")
        collapse.tap()
        XCTAssertTrue(expand.waitForExistence(timeout: 3))
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testAssistantResultsViewShowsMapCalendarAndDerivedFilters() {
        let app = launch(component: "message", variant: "results-map")
        let results = element(app, "embeds-map-view")
        XCTAssertTrue(results.waitForExistence(timeout: 10))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-card").count, 5,
                       "The travel source must expand to all five web preview connection children")
        XCTAssertTrue(app.staticTexts["EUR 636"].exists, "The native preview must expose a flight price")
        XCTAssertTrue(app.staticTexts["Berlin (BER) → Bangkok (BKK)"].exists,
                      "The native preview must render the connection route instead of a generic Place card")
        XCTAssertTrue(element(app, "embeds-results-view-panel-map").exists)
        attachScreenshot("Assistant results map and cards")

        let calendar = app.buttons["embeds-results-view-tab-calendar"]
        XCTAssertTrue(calendar.isHittable)
        calendar.tap()
        XCTAssertTrue(element(app, "embeds-results-view-panel-calendar").waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-results-view-calendar-day").count, 7)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-results-view-calendar-item").count, 10,
                       "Five overnight flights must render on both departure and arrival days")
        let visibleCalendarItem = app.descendants(matching: .any)
            .matching(identifier: "embeds-results-view-calendar-item")
            .allElementsBoundByIndex.first(where: { $0.isHittable })
        XCTAssertNotNil(visibleCalendarItem,
                        "The initial calendar viewport should show an overnight connection segment")
        if let visibleCalendarItem {
            XCTAssertGreaterThan(visibleCalendarItem.frame.height, 46,
                                 "An overnight connection spans more than one hourly time row")
        }
        attachScreenshot("Assistant results calendar week")

        let map = app.buttons["embeds-results-view-tab-map"]
        XCTAssertTrue(map.isHittable)
        map.tap()
        XCTAssertTrue(element(app, "embeds-results-view-panel-map").waitForExistence(timeout: 5))

        let filter = app.buttons["embeds-map-view-filter-button"]
        XCTAssertTrue(filter.isHittable)
        filter.tap()
        XCTAssertTrue(element(app, "embeds-map-view-filter-menu").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "embeds-map-view-filter-price").exists,
                      "Only facets exposed by the referenced embeds should appear")
        XCTAssertTrue(element(app, "embeds-map-view-filter-transferMinutes").exists,
                      "Layover durations nested under travel legs must become a derived filter")
        let lowerPrice = element(app, "embeds-map-view-filter-price-lower")
        let upperPrice = element(app, "embeds-map-view-filter-price-upper")
        let priceRail = element(app, "embeds-map-view-filter-price-rail")
        let filterScroll = element(app, "embeds-map-view-filter-scroll")
        for _ in 0..<4 where !lowerPrice.isHittable || !upperPrice.isHittable { filterScroll.swipeUp() }
        XCTAssertTrue(lowerPrice.isHittable)
        XCTAssertTrue(upperPrice.isHittable)
        XCTAssertTrue(priceRail.exists)
        XCTAssertEqual(lowerPrice.frame.midY, upperPrice.frame.midY, accuracy: 2,
                       "The lower and upper thumbs must share one range rail")
        let lowerBefore = lowerPrice.value as? String
        let upperBefore = upperPrice.value as? String
        lowerPrice.press(forDuration: 0.1, thenDragTo: upperPrice)
        XCTAssertNotEqual(lowerPrice.value as? String, lowerBefore,
                          "Dragging the minimum thumb must move the minimum bound")
        XCTAssertEqual(upperPrice.value as? String, upperBefore,
                       "Dragging the minimum thumb must leave the maximum bound unchanged")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-card").count, 1)
        let clear = app.buttons["embeds-map-view-clear-filters"]
        for _ in 0..<4 where !clear.isHittable { filterScroll.swipeDown() }
        XCTAssertTrue(clear.isHittable)
        clear.tap()
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-card").count, 5)
        attachScreenshot("Assistant results derived filter panel")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testCalendarPhoneViewportPinsWeekSelectorRevealsFirstEventAndScrollsGridBothAxes() throws {
        let app = launch(component: "message", variant: "results-visual")
        guard app.windows.firstMatch.frame.width < 600 else {
            throw XCTSkip("This regression proves the iPhone calendar viewport")
        }
        app.buttons["embeds-results-view-tab-calendar"].tap()
        let panel = element(app, "embeds-results-view-panel-calendar")
        let toolbar = element(app, "embeds-results-view-calendar-toolbar")
        let scroll = element(app, "embeds-results-view-calendar-scroll")
        XCTAssertTrue(toolbar.waitForExistence(timeout: 5))
        XCTAssertTrue(scroll.exists)
        let bounds = panel.frame
        let toolbarBefore = toolbar.frame
        let scrollBefore = scroll.frame
        XCTAssertEqual(bounds.width, 326, accuracy: 2)
        XCTAssertLessThanOrEqual(bounds.maxX, app.windows.firstMatch.frame.maxX)
        XCTAssertEqual(toolbarBefore.width, 260, accuracy: 2)
        XCTAssertGreaterThanOrEqual(toolbarBefore.minX, bounds.minX)
        XCTAssertLessThanOrEqual(toolbarBefore.maxX, bounds.maxX)
        XCTAssertLessThanOrEqual(toolbarBefore.maxY, scrollBefore.minY)
        for id in ["embeds-results-view-calendar-previous-week", "embeds-results-view-calendar-next-week"] {
            let control = app.buttons[id]
            XCTAssertTrue(control.exists)
            XCTAssertTrue(bounds.contains(control.frame), "Both week controls must stay inside the phone calendar")
        }

        // The earliest flight departs Tuesday at10:00. Wednesday's midnight
        // continuation determines the week timeline's00:00 start; opening must
        // therefore scroll on both axes to Tuesday10:00 rather than empty Monday.
        let earliest = app.descendants(matching: .any)
            .matching(identifier: "embeds-results-view-calendar-item")
            .matching(NSPredicate(format: "label CONTAINS %@", "10:00")).firstMatch
        XCTAssertTrue(earliest.waitForExistence(timeout: 5))
        let firstEventVisible = NSPredicate { _, _ in
            earliest.isHittable && earliest.frame.minY >= scroll.frame.minY - 2
                && earliest.frame.minY <= scroll.frame.minY + 48
                && earliest.frame.minX >= scroll.frame.minX - 2
                && earliest.frame.minX <= scroll.frame.minX + 20
        }
        expectation(for: firstEventVisible, evaluatedWith: app)
        waitForExpectations(timeout: 5)
        XCTAssertGreaterThanOrEqual(earliest.frame.width, 80,
                                   "Five overlapping flights must retain readable title lanes, not blank11pt bars")
        attachScreenshot("Phone calendar reveals earliest flight with viewport-sized week selector")

        let eventX = earliest.frame.minX
        scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.45))
            .press(forDuration: 0.05, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.45)))
        expectation(for: NSPredicate { _, _ in earliest.frame.minX < eventX - 40 }, evaluatedWith: app)
        waitForExpectations(timeout: 5)
        XCTAssertEqual(toolbar.frame.minX, toolbarBefore.minX, accuracy: 1)
        XCTAssertEqual(toolbar.frame.minY, toolbarBefore.minY, accuracy: 1)

        let eventY = earliest.frame.minY
        scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.85))
            .press(forDuration: 0.05, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.25)))
        expectation(for: NSPredicate { _, _ in earliest.frame.minY < eventY - 40 }, evaluatedWith: app)
        waitForExpectations(timeout: 5)
        XCTAssertEqual(toolbar.frame.minX, toolbarBefore.minX, accuracy: 1)
        XCTAssertEqual(toolbar.frame.minY, toolbarBefore.minY, accuracy: 1)
        XCTAssertEqual(scroll.frame, scrollBefore, "Only the grid content moves inside the fixed calendar viewport")
        attachScreenshot("Calendar grid scrolls both axes while week selector stays fixed")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testResultsViewVisualSurfaceAtWebPhoneWidth() {
        let app = launch(component: "message", variant: "results-visual")
        let carousel = element(app, "embeds-map-view-carousel")
        XCTAssertTrue(carousel.waitForExistence(timeout: 10))
        XCTAssertEqual(carousel.frame.width, 326, accuracy: 2,
                       "The visual fixture matches the deployed 390-point web preview's 326-point results panel")
        XCTAssertEqual(carousel.frame.minX, 32, accuracy: 2)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-endpoint-marker").count, 2)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-stop-marker").count, 4)
        attachScreenshot("Results map at deployed web phone width")
        app.buttons["embeds-results-view-tab-calendar"].tap()
        XCTAssertTrue(element(app, "embeds-results-view-calendar-week").waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-results-view-calendar-item").count, 10)
        let highlightedSegments = app.descendants(matching: .any)
            .matching(identifier: "embeds-results-view-calendar-item")
            .allElementsBoundByIndex.filter { ($0.value as? String) == "highlighted" }
        XCTAssertEqual(highlightedSegments.count, 2,
                       "The highlighted connection must retain its accent border across both overnight segments")
        attachScreenshot("Results calendar at deployed web phone width")

        app.buttons["embeds-map-view-filter-button"].tap()
        XCTAssertTrue(element(app, "embeds-map-view-filter-menu").waitForExistence(timeout: 5))
        attachScreenshot("Results filters at deployed web phone width")
        app.buttons["embeds-map-view-filter-button"].tap()
        app.buttons["embeds-results-view-tab-map"].tap()
        app.buttons.matching(identifier: "embeds-map-view-stop-marker").firstMatch.tap()
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-card").count, 2,
                       "Selecting the shared Doha stop scopes the carousel to its two connections")
        let showAll = app.buttons["embeds-map-view-show-all"]
        showAll.tap()
        XCTAssertTrue(showAll.waitForNonExistence(timeout: 5),
                      "Show all must clear the map selection before the full carousel returns")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "embeds-map-view-card").count, 5)
    }

    // contract-test: supporting surface=gui.apple assertions=tasks.lifecycle.visible,tasks.surface.semantic-parity
    func testTasksLoadFailureShowsHittableRetryWithoutCrossingPreviewAccountFence() {
        let app = launch(component: "tasks", variant: "task-load-failure")
        XCTAssertTrue(element(app, "tasks-load-error").waitForExistence(timeout: 10))
        let retry = app.buttons["tasks-retry-load"]
        XCTAssertTrue(retry.waitForExistence(timeout: 3))
        XCTAssertTrue(retry.isHittable)
        XCTAssertTrue(retry.isEnabled)
        retry.tap()
        XCTAssertTrue(element(app, "tasks-load-error").exists,
                      "The signed-out fixture must not start authenticated requests")
        XCTAssertFalse(element(app, "tasks-loading").exists)
        XCTAssertEqual(element(app, "dev-preview-root").value as? String,
                       "auth=not-started;store=detached;socket=disconnected")
        attachScreenshot("Tasks failure with production Retry control")
    }

    // contract-test: supporting surface=gui.apple assertions=tasks.detail.embed-responsive,tasks.surface.semantic-parity
    func testTasksWorkspaceReaderUsesAvailableWidthSplitOnTablet() throws {
        #if os(iOS)
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        #endif
        let app = launch(component: "tasks", variant: "default", theme: "dark")
        let workspace = element(app, "tasks-workspace")
        XCTAssertTrue(workspace.waitForExistence(timeout: 10))
        guard workspace.frame.width >= 1100 else {
            throw XCTSkip("Tasks split requires at least 1100 points of available workspace width")
        }
        XCTAssertTrue(app.buttons["#Self driving ballpit"].exists,
                      "The wide workspace initially shows its rendered label filters")
        let task = app.buttons.matching(identifier: "task-card-open").firstMatch
        XCTAssertTrue(task.isHittable)
        task.tap()
        XCTAssertTrue(element(app, "tasks-workspace-split").waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["task-detail-minimize"].isHittable)
        XCTAssertTrue(element(app, "task-board").exists)
        XCTAssertFalse(app.buttons["task-search-link"].exists,
                       "The 32 percent board uses remaining width for its narrow controls")
        attachScreenshot("Tasks wide workspace reader split")
        app.buttons["task-detail-minimize"].tap()
        XCTAssertTrue(element(app, "tasks-workspace-split").waitForNonExistence(timeout: 3))
        XCTAssertTrue(task.isHittable)
        XCTAssertTrue(app.buttons["task-search-link"].exists)
    }

    // contract-test: supporting surface=gui.apple assertions=tasks.lifecycle.visible,tasks.surface.semantic-parity
    func testTasksWorkspaceFiltersRenderedLabels() {
        let app = launch(component: "tasks", variant: "default")
        XCTAssertTrue(element(app, "task-board").waitForExistence(timeout: 10))
        let filter = app.buttons["task-filter-button"]
        XCTAssertTrue(filter.isHittable)
        let label = app.buttons["#Self driving ballpit"]
        if !label.exists { filter.tap() }
        XCTAssertTrue(label.waitForExistence(timeout: 3))
        XCTAssertTrue(label.isHittable)
        label.tap()
        let cards = app.descendants(matching: .any).matching(identifier: "task-card")
        expectation(for: NSPredicate(format: "count == 2"), evaluatedWith: cards)
        waitForExpectations(timeout: 3)
        XCTAssertEqual(cards.count, 2)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-board-plan-card").count, 0)
        XCTAssertFalse(element(app, "tasks-filter-empty").exists)
        attachScreenshot("Tasks rendered label filters production board")
    }

    // contract-test: supporting surface=gui.apple assertions=tasks.lifecycle.visible,tasks.surface.semantic-parity
    func testTasksWorkspaceMountsTwentyThenTwentyItemsAndKeepsFullFilteredTotals() {
        let app = launch(component: "tasks", variant: "manyBacklog")
        let backlog = element(app, "task-column-backlog")
        XCTAssertTrue(backlog.waitForExistence(timeout: 10))
        let tasks = backlog.descendants(matching: .any).matching(identifier: "task-card")
        let plans = backlog.descendants(matching: .any).matching(identifier: "task-board-plan-card")
        let count = app.staticTexts["task-column-count-backlog"]
        let more = app.buttons["task-column-show-more-backlog"]
        XCTAssertEqual(count.label, "(56)")
        XCTAssertEqual(tasks.count, 20)
        XCTAssertEqual(plans.count, 0)
        for expected in [40, 55] {
            for _ in 0..<35 where !more.isHittable { app.swipeUp() }
            XCTAssertTrue(more.isHittable, "Show more must be reachable through the page scroll")
            more.tap()
            expectation(for: NSPredicate(format: "count == %d", expected), evaluatedWith: tasks)
            waitForExpectations(timeout: 3)
            XCTAssertEqual(tasks.count, expected)
            XCTAssertEqual(count.label, "(56)", "The header reports all records, including the remaining Plan")
        }
        XCTAssertEqual(plans.count, 1)
        XCTAssertFalse(more.exists)
        attachScreenshot("Tasks bounded mounting twenty then twenty with complete totals")

        let filter = app.buttons["task-filter-button"]
        for _ in 0..<65 where !filter.isHittable { app.swipeDown() }
        XCTAssertTrue(filter.isHittable)
        let label = app.buttons["#Self driving ballpit"]
        if !label.exists { filter.tap() }
        XCTAssertTrue(label.isHittable)
        label.tap()
        expectation(for: NSPredicate(format: "count == 1"), evaluatedWith: tasks)
        waitForExpectations(timeout: 3)
        XCTAssertEqual(count.label, "(1)")
        XCTAssertEqual(plans.count, 0)
        label.tap()
        expectation(for: NSPredicate(format: "count == 55"), evaluatedWith: tasks)
        waitForExpectations(timeout: 3)
        XCTAssertEqual(count.label, "(56)")
        XCTAssertEqual(plans.count, 1, "Clearing a filter restores the expanded window like web")
        XCTAssertFalse(more.exists)
    }

    // contract-test: supporting surface=gui.apple assertions=tasks.detail.embed-responsive,tasks.lifecycle.visible,tasks.surface.semantic-parity
    func testTasksWorkspaceBoardAndTaskDetailAtWebPhoneWidth() {
        let app = launch(component: "tasks", variant: "default", theme: "dark")
        XCTAssertTrue(element(app, "task-board").waitForExistence(timeout: 10))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-column-backlog").count, 1)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-card").count, 6,
                       "Five web preview tasks and one workflow projection must render")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-board-plan-card").count, 2)
        XCTAssertTrue(element(app, "task-workspace-composer").exists)
        XCTAssertTrue(app.buttons["task-workspace-mic"].exists)
        attachScreenshot("Tasks workspace deployed web phone fixture")

        let firstTask = app.buttons.matching(identifier: "task-card-open").firstMatch
        XCTAssertTrue(firstTask.isHittable)
        firstTask.tap()
        XCTAssertTrue(element(app, "task-detail-content").waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-detail-content").count, 1)
        XCTAssertFalse(element(app, "task-action-menu-items").exists,
                       "A normal tap opens one reader and cannot activate the long-press menu")
        XCTAssertTrue(app.staticTexts["Research how expensive hoverboard motors are to carry 2–3 people"].exists)
        XCTAssertTrue(app.buttons["task-detail-report-issue"].exists,
                      "Task detail must expose the shared report-issue action in its header")
        XCTAssertTrue(app.staticTexts["High"].exists,
                      "Native detail must use the deployed preview task priority")
        XCTAssertTrue(element(app, "task-activity").exists)
        let statusSelect = element(app, "task-detail-status-select")
        XCTAssertTrue(statusSelect.isHittable)
        statusSelect.tap()
        let selectedStatus = app.buttons["Backlog"].firstMatch
        XCTAssertTrue(selectedStatus.waitForExistence(timeout: 3))
        selectedStatus.tap()
        let assigneeSelect = element(app, "task-detail-assignee-select")
        XCTAssertTrue(assigneeSelect.isHittable)
        assigneeSelect.tap()
        let selectedAssignee = app.buttons["OpenMates"].firstMatch
        XCTAssertTrue(selectedAssignee.waitForExistence(timeout: 3))
        selectedAssignee.tap()
        attachScreenshot("Tasks detail deployed web phone fixture")
        let close = app.buttons["task-detail-minimize"]
        XCTAssertTrue(close.isHittable)
        close.tap()
        XCTAssertTrue(element(app, "task-detail-content").waitForNonExistence(timeout: 3))
        XCTAssertTrue(firstTask.isHittable, "Closing the custom reader restores the retained board")
        #if os(macOS)
        firstTask.rightClick()
        #else
        firstTask.press(forDuration: 1)
        #endif
        let actions = element(app, "task-action-menu-items")
        XCTAssertTrue(actions.waitForExistence(timeout: 3))
        XCTAssertFalse(element(app, "task-detail-content").exists,
                       "A long press opens actions without also running the title tap")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-action-menu-items").count, 1)
        XCTAssertTrue(app.buttons["task-move-todo"].isHittable,
                      "The custom card popup exposes real production actions")
        attachScreenshot("Tasks custom card actions")
        let openTask = app.buttons["task-detail-link"]
        XCTAssertTrue(openTask.isHittable)
        openTask.tap()
        XCTAssertTrue(element(app, "task-detail-content").waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-detail-content").count, 1)
        XCTAssertFalse(element(app, "task-action-menu-items").exists)
    }

    // contract-test: supporting surface=gui.apple assertions=plans.surface.semantic-parity
    func testPlansWorkspaceBoardAndPlanReviewAtWebPhoneWidth() {
        let app = launch(component: "tasks", variant: "plans")
        XCTAssertTrue(element(app, "task-board").waitForExistence(timeout: 10))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-card").count, 0)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "task-board-plan-card").count, 2)
        attachScreenshot("Plans workspace deployed web phone fixture")

        let plan = app.buttons["Prepare the OpenMates launch plan"]
        XCTAssertTrue(plan.exists)
        let openPlan = app.buttons.matching(identifier: "task-board-open-plan").firstMatch
        XCTAssertTrue(openPlan.isHittable)
        openPlan.tap()
        XCTAssertTrue(element(app, "plan-detail-page").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "plan-assumptions-section").exists)
        XCTAssertTrue(element(app, "plan-criteria-section").exists)
        attachScreenshot("Plan detail deployed web phone fixture")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.access.explicit-context,projects.files.search-scoped
    func testProjectsWorkspaceLandingOverviewAndFilesAtWebPhoneWidth() {
        let landing = launch(component: "projects", variant: "landing")
        XCTAssertTrue(landing.staticTexts["Hey there!"].waitForExistence(timeout: 10))
        let name = landing.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ OR placeholderValue == %@", "project-input-textarea", "Name a new project"
        )).firstMatch
        XCTAssertTrue(name.exists)
        let card = landing.buttons["project-card-preview-project"]
        XCTAssertTrue(card.isHittable)
        attachScreenshot("Projects deployed landing at phone width")
        XCTAssertTrue(name.isHittable)
        name.tap()
        // UIKit's tap-to-edit can land after a busy first layout pass; type
        // only once the tapped editor really owns the keyboard.
        let nameFocused = landing.textViews.matching(NSPredicate(
            format: "identifier == %@ AND hasKeyboardFocus == true", "project-input-textarea")).firstMatch
        XCTAssertTrue(nameFocused.waitForExistence(timeout: 8), "Tapping the project name field must focus it")
        attachScreenshot("Projects focused composer at phone width")
        nameFocused.typeText("Synthetic preview Project")
        XCTAssertTrue(landing.buttons["project-input-submit"].isHittable)
        XCTAssertEqual(element(landing, "project-input-composer").frame.height, 64, accuracy: 1)
        attachScreenshot("Projects typed composer at phone width")
        landing.buttons["project-input-submit"].tap()
        XCTAssertTrue(element(landing, "project-write-policy-setup").waitForExistence(timeout: 3))
        // The focused composer keeps its own Cancel (outside the form, like web);
        // dismiss the write-policy sheet with the sheet's Cancel.
        landing.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@",
            "Cancel", "project-input-composer-cancel")).firstMatch.tap()
        XCTAssertTrue(element(landing, "project-write-policy-setup").waitForNonExistence(timeout: 5))
        XCTAssertFalse(landing.keyboards.firstMatch.exists)
        XCTAssertTrue(card.isHittable)
        card.tap()
        XCTAssertTrue(landing.buttons["project-header-edit"].waitForExistence(timeout: 5))
        XCTAssertTrue(element(landing, "project-readme-empty").exists)
        attachScreenshot("Projects deployed overview at phone width")
        let create = landing.buttons["project-overview-create"]
        XCTAssertTrue(create.isHittable)
        create.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let readmeNotice = landing.staticTexts["notification-message"]
        XCTAssertTrue(readmeNotice.waitForExistence(timeout: 3))
        XCTAssertEqual(readmeNotice.label, "Creating READMEs directly in OpenMates is coming soon.")
        XCTAssertFalse(landing.buttons["project-create-chat"].exists)
        attachScreenshot("Projects empty README Create notification")
        landing.buttons["notification-dismiss"].tap()
        landing.buttons["project-tab-files"].tap()
        XCTAssertTrue(landing.textFields["project-files-search"].waitForExistence(timeout: 5))
        XCTAssertEqual(landing.buttons["project-file-select"].frame.height, 41, accuracy: 1)
        XCTAssertTrue(landing.buttons["project-files-view-tile"].isSelected)
        landing.buttons["project-files-view-list"].tap()
        XCTAssertTrue(landing.buttons["project-files-view-list"].isSelected)
        landing.buttons["project-files-view-tile"].tap()
        XCTAssertEqual(landing.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@", "project-folder-")).count, 2)
        XCTAssertTrue(landing.buttons["project-files-sync"].exists)
        attachScreenshot("Projects deployed files at phone width")

        let search = landing.textFields["project-files-search"]
        XCTAssertTrue(search.isHittable)
        search.tap()
        let searchFocused = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: search
        )
        XCTAssertEqual(XCTWaiter.wait(for: [searchFocused], timeout: 3), .completed)
        search.typeText("architecture")
        XCTAssertTrue(element(landing, "project-item-project-file").waitForExistence(timeout: 3))
        XCTAssertFalse(element(landing, "project-folder-backend").exists)
        attachScreenshot("Projects scoped stored-file search")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.access.explicit-context
    func testProjectsInspirationCyclesToFeatureAtWebPhoneWidth() {
        let app = launch(component: "projects", variant: "landing")
        let banner = app.buttons["daily-inspiration-card"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue((banner.value as? String ?? "").contains("Start every project"))
        attachScreenshot("Projects inspiration phrase at phone width")

        let featurePhase = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "Project planning tip"),
            object: banner
        )
        XCTAssertEqual(XCTWaiter.wait(for: [featurePhase], timeout: 13), .completed)
        attachScreenshot("Projects inspiration feature at phone width")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.files.search-scoped
    func testProjectsConnectedSourceAndSidebarAtWebPhoneWidth() {
        let connected = launch(component: "projects", variant: "connectedSource")
        XCTAssertTrue(connected.textFields["project-files-search"].waitForExistence(timeout: 10))
        let page = connected.scrollViews.firstMatch
        XCTAssertFalse(connected.buttons["project-source-source-preview"].exists,
                       "Files opens the default connected repository automatically")
        XCTAssertTrue(element(connected, "project-remote-entry-frontend").waitForExistence(timeout: 5))
        XCTAssertTrue(connected.buttons["project-remote-entry-frontend"].exists)
        attachScreenshot("Projects source browser at phone width")
        let readme = connected.buttons["project-remote-entry-README.md"]
        for _ in 0..<3 where !readme.isHittable { page.swipeUp() }
        XCTAssertTrue(readme.isHittable)
        readme.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(element(connected, "project-remote-file-detail").waitForExistence(timeout: 5))
        XCTAssertTrue(element(connected, "code-source-panel").waitForExistence(timeout: 5))
        XCTAssertTrue(connected.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "A private workspace")).firstMatch.waitForExistence(timeout: 5))
        attachScreenshot("Projects connected README detail")
        connected.terminate()

        let sidebar = launch(component: "projects", variant: "sidebar")
        XCTAssertTrue(element(sidebar, "projects-sidebar").waitForExistence(timeout: 10))
        XCTAssertTrue(sidebar.buttons["project-sidebar-card-preview-project"].exists)
        attachScreenshot("Projects sidebar at phone width")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.files.search-scoped
    func testProjectsSearchAcrossNestedStoredFilesAndConnectedSource() {
        let app = launch(component: "projects", variant: "largeConnectedSource")
        XCTAssertTrue(app.textFields["project-files-search"].waitForExistence(timeout: 10))
        let search = app.textFields["project-files-search"]
        let page = app.scrollViews.firstMatch
        for _ in 0..<2 where !search.isHittable { page.swipeUp() }
        XCTAssertTrue(search.isHittable)
        search.tap()
        search.typeText("needle")
        XCTAssertTrue(element(app, "project-search-across-heading").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "project-search-current-heading").exists)
        XCTAssertTrue(element(app, "project-search-across-heading").exists)
        let stored = element(app, "project-item-large-stored-nested")
        for _ in 0..<4 where !stored.exists { page.swipeUp() }
        XCTAssertTrue(stored.waitForExistence(timeout: 3))
        let remote = element(app, "project-search-result-remote:source-preview:nested/needle-child.ts")
        for _ in 0..<4 where !remote.exists { page.swipeUp() }
        XCTAssertTrue(remote.waitForExistence(timeout: 3))
        attachScreenshot("Projects deployed cross-folder search at phone width")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.access.explicit-context
    func testProjectsOverviewAndFilesAtDeployedIPadWidth() throws {
        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .pad else {
            throw XCTSkip("1376-point Projects reference is an iPad landscape viewport")
        }
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        #endif
        let landing = launch(component: "projects", variant: "landing")
        XCTAssertTrue(landing.buttons["project-card-preview-project"].waitForExistence(timeout: 10))
        XCTAssertTrue(landing.buttons["daily-inspiration-card"].label.contains("Project planning tip"))
        XCTAssertEqual(element(landing, "project-input-composer").frame.height, 64, accuracy: 1)
        attachScreenshot("Projects deployed landing at 1376 by 1032")
        landing.terminate()
        let app = launch(component: "projects", variant: "default")
        XCTAssertEqual(app.windows.firstMatch.frame.width, 1376, accuracy: 6)
        XCTAssertEqual(app.windows.firstMatch.frame.height, 1032, accuracy: 6)
        XCTAssertTrue(app.buttons["project-header-edit"].waitForExistence(timeout: 10))
        let panel = element(app, "project-overview-panel")
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        XCTAssertEqual(panel.frame.width, 1024, accuracy: 2)
        let more = app.buttons["project-more-button"]
        if !more.exists || !more.isHittable {
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Projects wide More control accessibility hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
        }
        XCTAssertTrue(more.isHittable)
        XCTAssertEqual(more.frame.width, 44, accuracy: 1)
        XCTAssertEqual(more.frame.height, 44, accuracy: 1)
        XCTAssertEqual(more.value as? String, "collapsed")
        more.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["project-menu-settings"].waitForExistence(timeout: 3))
        XCTAssertEqual(more.value as? String, "expanded")
        XCTAssertTrue(app.buttons["project-menu-settings"].isHittable)
        more.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let create = app.buttons["project-overview-create"]
        XCTAssertTrue(create.isHittable)
        create.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let readmeNotice = app.staticTexts["notification-message"]
        XCTAssertTrue(readmeNotice.waitForExistence(timeout: 3))
        XCTAssertEqual(readmeNotice.label, "Creating READMEs directly in OpenMates is coming soon.")
        XCTAssertFalse(app.buttons["project-create-workflow"].exists)
        attachScreenshot("Projects deployed overview at 1376 by 1032")
        app.buttons["notification-dismiss"].tap()
        app.buttons["project-tab-files"].tap()
        XCTAssertTrue(app.textFields["project-files-search"].waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "project-folder-backend").exists)
        XCTAssertEqual(element(app, "project-files-panel").frame.width, 1024, accuracy: 2)
        let search = app.textFields["project-files-search"]
        let sort = app.buttons["project-files-sort"]
        XCTAssertEqual(search.frame.midY, sort.frame.midY, accuracy: 1,
                       "Wide file count, compact Search and sort share one row")
        XCTAssertLessThanOrEqual(search.frame.width, 81)
        XCTAssertEqual(app.buttons["project-file-select"].frame.midY,
                       app.buttons["project-files-view-tile"].frame.midY, accuracy: 1,
                       "Wide Select and view mode controls share the entries row")
        let filesCreate = app.buttons["project-files-create"]
        XCTAssertTrue(filesCreate.isHittable)
        filesCreate.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["project-create-plan"].waitForExistence(timeout: 3))
        // The expanded Files actions remain in the Project's scrolling content.
        // At this viewport the tray starts near the bottom, so reveal its menu.
        for _ in 0..<3 where !app.buttons["project-create-plan"].isHittable { app.swipeUp() }
        XCTAssertTrue(app.buttons["project-create-plan"].isHittable)
        let chatOption = app.buttons["project-create-chat"]
        let workflowOption = app.buttons["project-create-workflow"]
        let planOption = app.buttons["project-create-plan"]
        for option in [chatOption, workflowOption, planOption] {
            XCTAssertTrue(option.isHittable)
            XCTAssertEqual(option.frame.height, 160, accuracy: 1)
            XCTAssertEqual(option.frame.midY, filesCreate.frame.midY, accuracy: 1,
                           "Wide expanded Create options stay beside the action tray")
        }
        XCTAssertEqual(chatOption.frame.width, workflowOption.frame.width, accuracy: 1)
        XCTAssertEqual(workflowOption.frame.width, planOption.frame.width, accuracy: 1)
        XCTAssertEqual(chatOption.frame.maxX, workflowOption.frame.minX, accuracy: 1)
        XCTAssertEqual(workflowOption.frame.maxX, planOption.frame.minX, accuracy: 1)
        attachScreenshot("Projects expanded Files tray at deployed wide width")
        app.buttons["project-create-plan"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        assertAction("opened-plan-preview-project", in: app)
        attachScreenshot("Projects deployed files at 1376 by 1032")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.workspace.contract-plan-task-check-chain
    func testProjectTasksTabEmbedsLinkedBoardAtWebPhoneWidth() {
        let app = launch(component: "projects", variant: "tasks")
        XCTAssertTrue(element(app, "task-board").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "project-task-workspace-composer").exists)
        XCTAssertTrue(app.buttons["project-task-workspace-mic"].exists)
        XCTAssertTrue(element(app, "task-board").exists)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(
            format: "label CONTAINS[c] %@", "Teams feature")).firstMatch.exists)
        XCTAssertFalse(element(app, "project-open-tasks").exists)
        attachScreenshot("Project linked Tasks board at phone width")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.workspace.contract-plan-task-check-chain,projects.surface.semantic-parity,tasks.detail.embed-responsive
    func testProjectTaskReaderKeepsCompleteProjectPageBesideDetailOnWideViewport() throws {
        #if os(iOS)
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        #endif
        let app = launch(component: "projects", variant: "tasks")
        let workspace = element(app, "project-task-workspace")
        XCTAssertTrue(workspace.waitForExistence(timeout: 10))
        guard workspace.frame.width >= 1024 else {
            throw XCTSkip("Project reader split requires 1024 points of available workspace width")
        }
        let page = element(app, "project-detail-scroll")
        let task = app.buttons.matching(identifier: "task-card-open").firstMatch
        if !task.isHittable { page.swipeUp() }
        XCTAssertTrue(task.isHittable)
        let taskFrame = task.frame
        task.tap()
        let reader = workspace.descendants(matching: .any)
            .matching(identifier: "workspace-embed").firstMatch
        XCTAssertTrue(reader.waitForExistence(timeout: 5))
        XCTAssertTrue(reader.descendants(matching: .any)
            .matching(identifier: "task-detail-fullscreen").firstMatch.exists)
        XCTAssertEqual(reader.staticTexts["task-detail-title"].label, "Teams feature")
        XCTAssertTrue(reader.buttons["task-detail-status-select"].exists)
        XCTAssertTrue(reader.buttons["task-detail-assignee-select"].exists)
        XCTAssertTrue(reader.buttons["task-detail-project-card"].exists,
                      "The shared pane contains the complete task detail")
        let projectPane = element(app, "workspace-transcript")
        XCTAssertEqual(projectPane.frame.width, 400, accuracy: 1)
        XCTAssertLessThanOrEqual(projectPane.frame.maxX, reader.frame.minX)
        XCTAssertTrue(element(app, "task-board").exists,
                      "The linked Tasks board remains beside the complete project page")
        XCTAssertTrue(task.isHittable, "The Project task board remains usable beside its reader")
        XCTAssertTrue(app.buttons["project-tab-tasks"].isSelected)
        XCTAssertTrue(app.buttons["project-tab-tasks"].isHittable)
        XCTAssertTrue(app.buttons["task-detail-minimize"].isHittable)
        attachScreenshot("Project Tasks board beside shared task reader")
        app.buttons["task-detail-minimize"].tap()
        XCTAssertTrue(reader.waitForNonExistence(timeout: 3))
        XCTAssertTrue(task.isHittable)
        XCTAssertTrue(app.buttons["project-tab-tasks"].isSelected)
        XCTAssertEqual(task.frame.minY, taskFrame.minY, accuracy: 2,
                       "Closing the reader restores the retained project scroll position")
        XCTAssertFalse(app.buttons["project-card-preview-project"].exists,
                       "Closing a task retains the selected project")
    }

    // contract-test: supporting surface=gui.apple assertions=projects.workspace.contract-plan-task-check-chain,tasks.detail.embed-responsive
    func testCompactProjectTaskReaderRestoresLinkedBoardAndSelectedTab() throws {
        let app = launch(component: "projects", variant: "tasks")
        let workspace = element(app, "project-task-workspace")
        XCTAssertTrue(workspace.waitForExistence(timeout: 10))
        guard workspace.frame.width < 1024 else {
            throw XCTSkip("Compact project fallback requires less than 1024 points")
        }
        let page = element(app, "project-detail-scroll")
        let task = app.buttons.matching(identifier: "task-card-open").firstMatch
        if !task.isHittable { page.swipeUp() }
        XCTAssertTrue(task.isHittable)
        let taskFrame = task.frame
        task.tap()
        let reader = workspace.descendants(matching: .any)
            .matching(identifier: "workspace-embed").firstMatch
        XCTAssertTrue(reader.waitForExistence(timeout: 5))
        XCTAssertTrue(reader.descendants(matching: .any)
            .matching(identifier: "task-detail-fullscreen").firstMatch.exists)
        XCTAssertEqual(reader.staticTexts["task-detail-title"].label, "Teams feature")
        XCTAssertTrue(reader.buttons["task-detail-status-select"].exists)
        XCTAssertTrue(reader.buttons["task-detail-assignee-select"].exists)
        XCTAssertTrue(reader.buttons["task-detail-project-card"].exists,
                      "The shared pane contains the complete task detail")
        XCTAssertEqual(reader.frame.width, workspace.frame.width, accuracy: 1)
        XCTAssertTrue(app.buttons["task-detail-minimize"].isHittable)
        app.buttons["task-detail-minimize"].tap()
        XCTAssertTrue(reader.waitForNonExistence(timeout: 3))
        XCTAssertTrue(task.isHittable)
        XCTAssertTrue(app.buttons["project-tab-tasks"].isSelected)
        XCTAssertEqual(task.frame.minY, taskFrame.minY, accuracy: 2)
        XCTAssertFalse(app.buttons["project-card-preview-project"].exists)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testAssistantResultsViewDateOnlyAndInvalidReferences() {
        let dateOnly = launch(component: "message", variant: "results-date-only")
        XCTAssertTrue(element(dateOnly, "embeds-map-view").waitForExistence(timeout: 10))
        let week = element(dateOnly, "embeds-results-view-calendar-week")
        XCTAssertTrue(week.waitForExistence(timeout: 5))
        week.swipeLeft()
        XCTAssertTrue(element(dateOnly, "embeds-results-view-calendar-date-only").waitForExistence(timeout: 5),
                      "The Sunday date-only result must appear when the calendar scrolls to its day")
        XCTAssertFalse(element(dateOnly, "embeds-results-view-panel-map").exists)
        attachScreenshot("Assistant date-only results calendar")
        dateOnly.terminate()

        let invalid = launch(component: "message", variant: "results-invalid")
        XCTAssertFalse(element(invalid, "embeds-map-view").exists)
        XCTAssertFalse(element(invalid, "embeds-map-view-card").exists)
    }

    // contract-test: direct surface=gui.apple assertions=chats.rendering.assistant-document-convergence,chats.surface.semantic-parity
    func testAssistantSubChatBatchRendersCardsAndOpensChild() {
        let app = launch(component: "message", variant: "sub-chat-batch")
        let carousel = element(app, "sub-chats-carousel")
        XCTAssertTrue(carousel.waitForExistence(timeout: 10))
        let first = app.buttons.matching(identifier: "sub-chat-card").firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        // XCUI's Button frame includes the card's outer shadow. The nominal
        // visual box is the exact 260×188 web mobile CSS card size.
        XCTAssertEqual(first.value as? String, "260x188")
        XCTAssertGreaterThan(first.frame.width, 260)
        XCTAssertTrue(element(app, "sub-chat-status-completed").exists)
        XCTAssertTrue(first.label.contains("Research US egg supply recover"))
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS %@", "sub_chat_batch"
        )).firstMatch.exists, "The internal JSON marker must not appear as a code fence")
        attachScreenshot("Assistant sub-chat batch at phone width")
        first.tap()
        assertAction("opened-sub-chat-preview-egg-supply", in: app)
    }

    // contract-test: direct surface=gui.apple assertions=chats.layout.responsive-history,chats.surface.semantic-parity
    func testFollowUpSuggestionsRenderAsRightAlignedQuickSendActions() {
        let app = launch(component: "follow-up-suggestions", variant: "legacy-markup")
        let wrapper = element(app, "suggestions-wrapper")
        XCTAssertTrue(wrapper.waitForExistence(timeout: 10))

        let actions = app.buttons.matching(identifier: "follow-up-suggestion-item")
        XCTAssertEqual(actions.count, 4, "Web limits the visible quick-send list to four unique actions")
        let first = actions.element(boundBy: 0)
        XCTAssertEqual(first.label, "Compare the sources")
        XCTAssertFalse(first.label.contains("[web-search]"))
        XCTAssertFalse(first.label.contains("<strong>"))

        let rightEdges = (0..<actions.count).map { actions.element(boundBy: $0).frame.maxX }
        XCTAssertLessThanOrEqual(
            (rightEdges.max() ?? 0) - (rightEdges.min() ?? 0),
            2,
            "Quick-send actions should share the web list's trailing alignment"
        )
        attachScreenshot("Follow-up quick-send actions")

        XCTAssertTrue(first.isHittable)
        first.tap()
        assertAction("quick-sent-Compare the sources", in: app)
        XCTAssertTrue(first.waitForNonExistence(timeout: 2), "The selected list should fade out immediately")
    }

    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity
    func testWebSearchOverflowKeepsQueryLeadingAndClipsThumbnailViewport() {
        assertSearchOverflowGeometry(variant: "search-overflow", appID: "web", fullWidthStrip: false)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.inline-entity-interaction
    func testImageSearchOverflowKeepsQueryLeadingAndClipsThumbnailViewport() {
        assertSearchOverflowGeometry(variant: "images-search-overflow", appID: "images", fullWidthStrip: true)
    }

    private func assertSearchOverflowGeometry(variant: String, appID: String, fullWidthStrip: Bool,
                                              file: StaticString = #filePath, line: UInt = #line) {
        for theme in ["light", "dark"] {
            let app = launch(component: "embed-preview", variant: variant,
                             extraArguments: ["--dev-preview-width", "390", "--dev-preview-height", "844"], theme: theme)
            let card = app.buttons["embed-preview"].firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 10), file: file, line: line)
            let query = element(app, "\(appID)-search-query")
            let provider = element(app, "\(appID)-search-provider")
            let strip = element(app, "\(appID)-search-thumbnail-strip")
            XCTAssertTrue(query.waitForExistence(timeout: 5), file: file, line: line)
            XCTAssertTrue(strip.waitForExistence(timeout: 5), file: file, line: line)
            let loaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "loaded"), object: strip)
            XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 20), .completed,
                           "The overflow fixture must paint real public thumbnail bytes", file: file, line: line)
            XCTAssertEqual(card.frame.width, 300, accuracy: 2, file: file, line: line)
            XCTAssertEqual(card.frame.height, 200, accuracy: 2, file: file, line: line)
            XCTAssertEqual(query.label, "Leading search query with ten thumbnails", file: file, line: line)
            XCTAssertEqual(query.frame.minX, card.frame.minX + 20, accuracy: 2,
                           "Wide thumbnail content must not push the query's beginning outside the card", file: file, line: line)
            XCTAssertEqual(provider.frame.minX, query.frame.minX, accuracy: 2, file: file, line: line)
            XCTAssertLessThanOrEqual(query.frame.maxX, card.frame.maxX - 20 + 2, file: file, line: line)
            XCTAssertEqual(strip.frame.minX, card.frame.minX + (fullWidthStrip ? 0 : 20), accuracy: 2, file: file, line: line)
            XCTAssertEqual(strip.frame.width, fullWidthStrip ? 300 : 260, accuracy: 2,
                           "The strip clips at the offered viewport instead of requiring all ten cells to fit", file: file, line: line)
            XCTAssertEqual(strip.frame.height, 30, accuracy: 1, file: file, line: line)
            let firstImage = element(app, "\(appID)-search-thumbnail")
            XCTAssertTrue(firstImage.exists, file: file, line: line)
            XCTAssertEqual(firstImage.frame.minX, strip.frame.minX, accuracy: 2, file: file, line: line)
            XCTAssertEqual(firstImage.frame.width, 40, accuracy: 1, file: file, line: line)
            attachScreenshot("\(appID) search leading query and clipped ten-thumbnail viewport \(theme)")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.inline-entity-interaction
    func testEventBannerStaysWithinFullscreenAndCloseRemainsHittable() {
        for theme in ["light", "dark"] {
            let app = launch(component: "embed-fullscreen", variant: "event-image",
                             extraArguments: ["--dev-preview-width", "390", "--dev-preview-height", "844"], theme: theme)
            // The requested 390pt component canvas is centered inside the 402pt window.
            // Compare production geometry with its offered canvas, not the outer window.
            let root = element(app, "dev-component-preview-embed-fullscreen")
            XCTAssertTrue(root.waitForExistence(timeout: 5))
            XCTAssertEqual(root.frame.width, 390, accuracy: 1)
            let header = element(app, "embed-fullscreen-header")
            let image = element(app, "event-fullscreen-image")
            XCTAssertTrue(image.waitForExistence(timeout: 10))
            let loaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "loaded"), object: image)
            XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 20), .completed)
            XCTAssertEqual(header.frame.minX, root.frame.minX, accuracy: 2,
                           "The loaded banner must not shift the fullscreen header to the right")
            XCTAssertLessThanOrEqual(header.frame.maxX, root.frame.maxX + 2)
            XCTAssertGreaterThanOrEqual(image.frame.minX, root.frame.minX)
            XCTAssertLessThanOrEqual(image.frame.maxX, root.frame.maxX + 2)
            XCTAssertEqual(image.frame.height, 190, accuracy: 2)
            let close = app.buttons["embed-minimize"].firstMatch
            XCTAssertTrue(close.isHittable, "Close must stay inside the visible viewport after the banner loads")
            XCTAssertGreaterThanOrEqual(close.frame.minX, root.frame.minX)
            XCTAssertLessThanOrEqual(close.frame.maxX, root.frame.maxX + 2)
            attachScreenshot("Event loaded banner bounded fullscreen and reachable close \(theme)")
            close.tap()
            assertAction("embed-minimized", in: app)
            XCTAssertTrue(app.buttons["embed-preview"].firstMatch.waitForExistence(timeout: 5))
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testEmbedPreviewOpensChildAndMinimizesBackToCard() {
        let app = launch(component: "embed-preview")
        let preview = app.buttons["embed-preview"].firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        XCTAssertEqual(preview.frame.width, 300, accuracy: 2, "Regular cards retain their web width on phones and tablets")
        XCTAssertEqual(preview.frame.height, 200, accuracy: 2)
        preview.tap()
        let fullscreen = element(app, "dev-preview-embed-fullscreen")
        XCTAssertTrue(fullscreen.waitForExistence(timeout: 5))
        waitForEmbedPresentation(app)
        let child = app.buttons["embed-preview-preview-web-search-result-1"].firstMatch
        if !child.isHittable { app.swipeUp() }
        XCTAssertTrue(child.waitForExistence(timeout: 5))
        child.tap()
        waitForEmbedPresentation(app)
        assertAction("opened-preview-web-search-result-1", in: app)
        let title = app.staticTexts["Top 10 Restaurants in Berlin - Local Guide"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        let websiteBody = element(app, "website-fullscreen-body")
        let description = app.staticTexts["website-description"].firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 5))
        let bodyWidth = websiteBody.frame.width
        if bodyWidth <= 400 {
            XCTAssertEqual(description.frame.width, bodyWidth - 32, accuracy: 2,
                           "Phone source body must use the rendered web's 16pt side padding")
        }
        XCTAssertFalse(app.embedAction("embed-previous").exists,
                       "The first result has no previous result; its parent is a separate route")
        let next = app.embedAction("embed-next")
        XCTAssertTrue(next.isHittable)
        next.tap()
        XCTAssertTrue(app.staticTexts["Berlin Food Scene: A Complete Guide"].firstMatch.waitForExistence(timeout: 5))
        let previous = app.embedAction("embed-previous")
        XCTAssertTrue(previous.isHittable)
        previous.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        attachScreenshot("Production child embed fullscreen")
        let minimize = app.buttons["embed-minimize"].firstMatch
        XCTAssertTrue(minimize.isHittable, "Fullscreen controls must remain outside the system status area")
        XCTAssertGreaterThanOrEqual(title.frame.minY, minimize.frame.maxY,
                                    "The embed title must appear below the fullscreen controls")
        minimize.tap()
        XCTAssertTrue(child.waitForExistence(timeout: 5), "Minimizing a child must restore its parent results")
        waitForEmbedPresentation(app)
        XCTAssertTrue(minimize.isHittable)
        minimize.tap()
        XCTAssertTrue(fullscreen.waitForNonExistence(timeout: 5))
        XCTAssertTrue(preview.exists)
        assertAction("embed-minimized", in: app)
    }

    // Local state changes model a sibling hydration update while a result is open.
    // contract-test: supporting surface=gui.apple assertions=sync.surface.semantic-parity
    func testEmbedSelectionSurvivesInsertedAndRemovedResults() {
        let app = launch(component: "embed-preview", extraArguments: ["--ui-test-embed-navigation-mutations"])
        app.buttons["embed-preview"].firstMatch.tap()
        waitForEmbedPresentation(app)
        let child = app.buttons["embed-preview-preview-web-search-result-1"].firstMatch
        if !child.isHittable { app.swipeUp() }
        XCTAssertTrue(child.waitForExistence(timeout: 5))
        child.tap()
        waitForEmbedPresentation(app)
        let next = app.embedAction("embed-next")
        XCTAssertTrue(next.isHittable)
        next.tap()
        assertFullscreenSelection("preview-web-search-result-2", title: "Berlin Food Scene: A Complete Guide", app: app)
        app.buttons["dev-preview-insert-result"].tap()
        assertFullscreenSelection("preview-web-search-result-2", title: "Berlin Food Scene: A Complete Guide", app: app)
        app.embedAction("embed-next").tap()
        assertFullscreenSelection("preview-web-search-result-3", title: "Where to Eat in Berlin - Travel Blog", app: app)
        app.embedAction("embed-next").tap()
        assertFullscreenSelection("preview-web-search-result-4", title: "Berlin Restaurant Guide 2026", app: app)
        XCTAssertFalse(app.embedAction("embed-next").exists)
        app.embedAction("embed-previous").tap()
        app.embedAction("embed-previous").tap()
        app.buttons["dev-preview-remove-result-2"].tap()
        assertFullscreenSelection("preview-web-search-result-1", title: "Top 10 Restaurants in Berlin - Local Guide", app: app)
        app.buttons["embed-minimize"].firstMatch.tap()
        XCTAssertTrue(app.buttons["embed-preview-preview-web-search-result-inserted"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["embed-minimize"].firstMatch.tap()
        XCTAssertTrue(element(app, "dev-preview-embed-fullscreen").waitForNonExistence(timeout: 5))
    }

    // contract-test: supporting surface=gui.apple assertions=sync.surface.semantic-parity
    func testFullscreenPeerNavigationRestoresActualParentAfterChildClose() {
        let app = launch(component: "embed-fullscreen", variant: "withNavigation")
        XCTAssertTrue(app.embedAction("embed-previous").isHittable)
        XCTAssertTrue(app.embedAction("embed-next").isHittable)
        app.embedAction("embed-next").tap()
        assertFullscreenSelection("preview-web-search-1-next", title: "Next search fixture", app: app)
        XCTAssertFalse(app.embedAction("embed-next").exists)
        let child = app.buttons["embed-preview-preview-web-search-result-1"].firstMatch
        if !child.isHittable { app.swipeUp() }
        XCTAssertTrue(child.waitForExistence(timeout: 5))
        child.tap()
        assertFullscreenSelection("preview-web-search-result-1", title: "Top 10 Restaurants in Berlin - Local Guide", app: app)
        app.buttons["embed-minimize"].firstMatch.tap()
        assertFullscreenSelection("preview-web-search-1-next", title: "Next search fixture", app: app)
        app.buttons["embed-minimize"].firstMatch.tap()
        XCTAssertTrue(app.buttons["embed-preview"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "embed-fullscreen-header").exists)
    }

    private func waitForEmbedPresentation(_ app: XCUIApplication,
                                          file: StaticString = #filePath, line: UInt = #line) {
        let state = element(app, "embed-presentation-state")
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "ready"), object: state)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed,
                       "Wait for the actual slide animation before resolving tap coordinates", file: file, line: line)
    }

    private func assertFullscreenSelection(_ id: String, title: String, app: XCUIApplication,
                                           file: StaticString = #filePath, line: UInt = #line) {
        waitForEmbedPresentation(app, file: file, line: line)
        let header = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND value == %@", "embed-fullscreen-header", id)).firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 5), file: file, line: line)
        let actualTitle = header.descendants(matching: .staticText).matching(identifier: "embed-header-title").firstMatch
        XCTAssertTrue(actualTitle.waitForExistence(timeout: 5), file: file, line: line)
        XCTAssertEqual(actualTitle.label, title, file: file, line: line)
        XCTAssertTrue(actualTitle.isHittable, "Assert real rendered content, not only a callback/route metric", file: file, line: line)
    }

    // contract-test: supporting surface=gui.apple assertions=sync.surface.semantic-parity
    func testFullscreenHeaderUsesWebBreakpointInRegularWidthEnvironment() throws {
        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .pad else {
            throw XCTSkip("Run the 730/731 width boundary on iPad Simulator so both viewports fit")
        }
        #endif
        var heights: [CGFloat] = []
        var titleHeights: [CGFloat] = []
        for width in [730, 731] {
            let app = launch(component: "embed-fullscreen", extraArguments: ["--dev-preview-width", "\(width)"])
            let header = element(app, "embed-fullscreen-header")
            XCTAssertTrue(header.waitForExistence(timeout: 5))
            XCTAssertEqual(header.frame.width, CGFloat(width), accuracy: 1)
            let title = app.staticTexts.matching(identifier: "embed-header-title").firstMatch
            XCTAssertTrue(title.isHittable)
            let minimize = app.buttons["embed-minimize"].firstMatch
            XCTAssertTrue(minimize.isHittable)
            XCTAssertGreaterThanOrEqual(title.frame.minY, minimize.frame.maxY)
            heights.append(header.frame.height)
            titleHeights.append(title.frame.height)
            attachScreenshot("Embed header at width \(width)")
            app.terminate()
        }
        XCTAssertEqual(heights[1] - heights[0], 50, accuracy: 1,
                       "Web body height changes from 190 to 240; native system insets remain unchanged")
        XCTAssertGreaterThan(titleHeights[1], titleHeights[0], "The title must use the corresponding larger web type size")
    }

    // Matches WebSearchEmbedFullscreen.preview.ts and SearchResultsTemplate's
    // real card-open/child-close flow, not a fixture-only callback counter.
    // contract-test: supporting surface=gui.apple assertions=sync.surface.semantic-parity
    func testSearchResultsUseResponsiveWebGridAndOpenFourthSource() throws {
        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .pad else {
            throw XCTSkip("Run both 390/730 preview widths on iPad Simulator")
        }
        #endif
        for width in [390, 730] {
            let app = launch(component: "embed-fullscreen", extraArguments: ["--dev-preview-width", "\(width)"])
            let header = element(app, "embed-fullscreen-header")
            let first = app.buttons["embed-preview-preview-web-search-result-1"].firstMatch
            let second = app.buttons["embed-preview-preview-web-search-result-2"].firstMatch
            XCTAssertTrue(first.waitForExistence(timeout: 5))
            XCTAssertTrue(second.waitForExistence(timeout: 5))
            XCTAssertEqual(first.frame.width, 320, accuracy: 1)
            XCTAssertEqual(first.frame.height, 200, accuracy: 1)
            if width == 730 {
                XCTAssertEqual(first.frame.minX - header.frame.minX, 23.5, accuracy: 1)
                XCTAssertEqual(second.frame.minX - first.frame.minX, 363, accuracy: 1)
                XCTAssertEqual(second.frame.minY, first.frame.minY, accuracy: 1)
            } else {
                XCTAssertEqual(first.frame.minX - header.frame.minX, 35, accuracy: 1)
                XCTAssertEqual(second.frame.minX, first.frame.minX, accuracy: 1)
                XCTAssertEqual(second.frame.minY - first.frame.minY, 210, accuracy: 1)
            }
            attachScreenshot("Website result cards at width \(width)")
            let fourth = app.buttons["embed-preview-preview-web-search-result-4"].firstMatch
            let scroll = element(app, "dev-preview-embed-fullscreen").scrollViews.firstMatch
            for _ in 0..<5 where !fourth.isHittable { scroll.swipeUp() }
            XCTAssertTrue(fourth.isHittable)
            fourth.tap()
            assertFullscreenSelection("preview-web-search-result-4", title: "Berlin Restaurant Guide 2026", app: app)
            XCTAssertFalse(app.embedAction("embed-next").exists)
            app.embedAction("embed-previous").tap()
            assertFullscreenSelection("preview-web-search-result-3", title: "Where to Eat in Berlin - Travel Blog", app: app)
            app.buttons["embed-minimize"].firstMatch.tap()
            XCTAssertTrue(first.waitForExistence(timeout: 5), "Closing the source returns to the actual search results")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=sync.surface.semantic-parity
    func testInvalidPreviewPropsStayInPreviewErrorSurface() {
        let app = launch(component: "composer", props: ["notAComposerProp": "invalid"])
        XCTAssertTrue(element(app, "dev-preview-error").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "message-composer").exists)
        XCTAssertFalse(app.buttons["auth-login-tab"].exists,
                       "An invalid requested preview must never fall through to account UI")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testTasksSupplementaryLoadFailuresKeepBoardVisible() {
        let app = launch(component: "tasks", variant: "supplementary-load-failure")
        XCTAssertTrue(element(app, "task-board").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "tasks-plans-load-error").exists)
        XCTAssertTrue(element(app, "tasks-project-names-load-error").exists)
        XCTAssertFalse(element(app, "tasks-load-error").exists)
        XCTAssertTrue(app.buttons.matching(identifier: "task-card-open").firstMatch.isHittable)
        attachScreenshot("Task board remains visible after supplementary loads fail")
    }

    // contract-test: supporting surface=gui.apple assertions=workspace-shell.nav.released-surfaces-visible,chats.surface.semantic-parity
    func testWorkspaceHomeComposersFocusTypeAndSelectText() {
        let fixtures = [
            ("tasks", "default", "task-workspace-input", "task-workspace-submit"),
            ("projects", "landing", "project-input-textarea", "project-input-submit"),
            ("workflows", "home", "workflow-input-textarea", "workflow-input-submit"),
        ]
        for (component, variant, inputID, submitID) in fixtures {
            let app = launch(component: component, variant: variant)
            let editor = element(app, inputID)
            XCTAssertTrue(editor.waitForExistence(timeout: 10), "Missing \(component) editor")
            XCTAssertTrue(editor.isHittable, "The \(component) editor must accept pointer input")
            let hitRegion = element(app, "\(inputID)-hit-region")
            XCTAssertTrue(hitRegion.exists)
            XCTAssertGreaterThanOrEqual(hitRegion.frame.height, 64)
            // Clicking the empty top portion of the field must focus the editor.
            hitRegion.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)).tap()
            editor.typeText("Synthetic editable prompt")
            XCTAssertEqual(editor.value as? String, "Synthetic editable prompt")
            XCTAssertTrue(app.buttons[submitID].isHittable)
            #if os(macOS)
            editor.typeKey("a", modifierFlags: .command)
            #else
            editor.press(forDuration: 1.2)
            let selectAll = app.menuItems["Select All"]
            XCTAssertTrue(selectAll.waitForExistence(timeout: 5), "Text selection must be available")
            selectAll.tap()
            #endif
            editor.typeText("Replacement prompt")
            XCTAssertEqual(editor.value as? String, "Replacement prompt")
            attachScreenshot("\(component) home composer focused with selected text replaced")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testLargeContinuationCardIncludesSummaryAndCompactCardOmitsIt() {
        let tall = launch(component: "welcome", variant: "continuation",
                          extraArguments: ["--dev-preview-height", "744"])
        let largeCard = element(tall, "welcome-chat-card-fixture-resume")
        XCTAssertTrue(largeCard.waitForExistence(timeout: 10))
        XCTAssertEqual(largeCard.frame.height, 200, accuracy: 1)
        XCTAssertTrue(largeCard.label.contains("A synthetic summary of the research and its next steps."))
        attachScreenshot("Large continuation card with decrypted summary")
        tall.terminate()

        let short = launch(component: "welcome", variant: "continuation",
                           extraArguments: ["--dev-preview-height", "620"])
        let compactCard = element(short, "welcome-chat-compact-card-fixture-resume")
        XCTAssertTrue(compactCard.waitForExistence(timeout: 10))
        XCTAssertFalse(compactCard.label.contains("A synthetic summary"))
        attachScreenshot("Compact continuation card with title")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testWebsiteFullscreenDescriptionUsesNativeSelectionAndReadOnlyCopy() {
        // This local quote fixture has no remote image/media source.
        let app = launch(component: "message", variant: "quote-scroll")
        let open = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Open source without quote")).firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10))
        open.tap()
        waitForEmbedPresentation(app)
        let description = app.textViews["website-description"].firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 5), app.debugDescription)
        description.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 26, dy: 12)).press(forDuration: 1.2)
        let copy = app.buttons["website-description-copy-selection"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(copy.isHittable)
        XCTAssertFalse(app.buttons["message-selection-highlight"].exists)
        copy.tap()
        XCTAssertTrue(description.exists)
        attachScreenshot("Website native substring selection with Copy")
    }

    // contract-test: direct surface=gui.apple assertions=chats.surface.semantic-parity
    func testSourceQuoteClickHighlightsVisibleExcerptAndOrdinaryOpenClearsIt() throws {
        let app = launch(component: "message", variant: "quote-scroll")
        let quote = app.buttons["source-quote-block"].firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 10))
        XCTAssertTrue(quote.isHittable)
        quote.tap()
        waitForEmbedPresentation(app)
        let highlight = element(app, "embed-source-text-highlight")
        XCTAssertTrue(highlight.waitForExistence(timeout: 5))
        let centered = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let frame = highlight.frame
            return frame.height > 0 && frame.minY >= app.frame.minY + 70 && frame.maxY <= app.frame.maxY - 40
                && abs(frame.midY - app.frame.midY) <= app.frame.height * 0.15
        }, object: highlight)
        XCTAssertEqual(XCTWaiter.wait(for: [centered], timeout: 5), .completed,
                       "The quoted excerpt below twelve context paragraphs must scroll into the visible fullscreen viewport")
        XCTAssertTrue(highlight.label.contains("Svelte writes code that updates the DOM when state changes"))
        #if os(iOS)
        try assertSourceQuoteYellowPixels(in: highlight.frame)
        #endif
        attachScreenshot("Source quote visibly highlighted and centered in fullscreen")
        app.buttons["embed-minimize"].firstMatch.tap()
        XCTAssertTrue(element(app, "dev-preview-embed-fullscreen").waitForNonExistence(timeout: 5))
        let ordinaryLink = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Open source without quote")).firstMatch
        XCTAssertTrue(ordinaryLink.waitForExistence(timeout: 5))
        XCTAssertTrue(ordinaryLink.isHittable)
        ordinaryLink.tap()
        waitForEmbedPresentation(app)
        XCTAssertFalse(element(app, "embed-source-text-highlight").exists,
                       "An ordinary embed click must not inherit an earlier source excerpt")
    }

    #if os(iOS)
    private func assertSourceQuoteYellowPixels(in frame: CGRect) throws {
        let image = XCUIScreen.main.screenshot().image
        let cgImage = try XCTUnwrap(image.cgImage)
        let scale = CGFloat(cgImage.width) / image.size.width
        let region = frame.applying(CGAffineTransform(scaleX: scale, y: scale))
        let crop = try XCTUnwrap(cgImage.cropping(to: region))
        var bytes = [UInt8](repeating: 0, count: crop.width * crop.height * 4)
        let yellowPixels = try bytes.withUnsafeMutableBytes { buffer -> Int in
            let context = try XCTUnwrap(CGContext(data: buffer.baseAddress, width: crop.width, height: crop.height,
                bitsPerComponent: 8, bytesPerRow: crop.width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(crop, in: CGRect(x: 0, y: 0, width: CGFloat(crop.width), height: CGFloat(crop.height)))
            let pixels = buffer.bindMemory(to: UInt8.self)
            var count = 0
            for offset in stride(from: 0, to: pixels.count, by: 4) {
                // Web mark is rgba(255,213,0,.4); blended yellow has strong
                // red/green and a materially lower blue channel than the card.
                let red = Int(pixels[offset])
                let green = Int(pixels[offset + 1])
                let blue = Int(pixels[offset + 2])
                if red > 190, green > 170, red - blue > 55, green - blue > 35 {
                    count += 1
                }
            }
            return count
        }
        XCTAssertGreaterThan(yellowPixels, 80, "The visible excerpt must have painted yellow highlight pixels")
    }
    #endif

    private func launch(component: String, variant: String = "default", props: [String: String] = [:],
                        extraArguments: [String] = [], theme: String = "light") -> XCUIApplication {
        let offlineOffer = component == "notification" && variant.hasPrefix("offline-")
        #if os(iOS)
        if offlineOffer { XCUIDevice.shared.orientation = .portrait }
        #endif
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", component, "--dev-preview-variant", variant,
                               "--dev-preview-theme", theme, "--ui-test-embed-presentation", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extraArguments
        if !props.isEmpty,
           let data = try? JSONSerialization.data(withJSONObject: props, options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8) {
            app.launchArguments += ["--dev-preview-props", json]
        }
        app.launch()
        if offlineOffer {
            let portrait = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                let frame = app.windows.firstMatch.frame
                return frame.width > 0 && frame.height > frame.width
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [portrait], timeout: 5), .completed,
                           "Offline model consent must settle in its portrait test viewport before tapping")
        }
        let root = element(app, "dev-preview-root")
        XCTAssertTrue(root.waitForExistence(timeout: 10))
        XCTAssertEqual(root.value as? String, "auth=not-started;store=detached;socket=disconnected",
                       "Preview startup must leave the real account runtime inactive")
        XCTAssertFalse(element(app, "dev-preview-error").exists,
                       "The registered preview fixture must load before measuring product geometry")
        if component == "embed-fullscreen" { waitForEmbedPresentation(app) }
        return app
    }

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func assertAction(_ action: String, in app: XCUIApplication,
                              file: StaticString = #filePath, line: UInt = #line) {
        let actionProbe = element(app, "dev-preview-local-action")
        let delivered = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", action), object: actionProbe)
        XCTAssertEqual(XCTWaiter.wait(for: [delivered], timeout: 5), .completed, file: file, line: line)
    }

    nonisolated private func attachScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

@MainActor
final class EmbedHeaderActionComponentUITests: XCTestCase {
    // contract-test: supporting surface=gui.apple assertions=sync.surface.semantic-parity
    func testPhoneCodeMoreUsesRealCopyAndCloseActions() {
        let app = launchHeader(variant: "actions-code", width: 390)
        let more = app.buttons["embed-more-button"]
        XCTAssertTrue(more.waitForExistence(timeout: 8)); more.tap()
        let copy = app.embedAction("embed-copy-button")
        XCTAssertTrue(copy.waitForExistence(timeout: 3))
        XCTAssertEqual(copy.value as? String, "content-control", "Overflow pills must opt out of header-white styling")
        copy.tap()
        XCTAssertTrue(app.staticTexts["Code copied to clipboard"].waitForExistence(timeout: 3),
                      "The production copy action must complete, not only dismiss More")
        XCTAssertFalse(copy.exists, "A real menu action closes More")
        // The real toast auto-dismisses after three seconds. Waiting for its
        // removal avoids tapping a disappearing dismiss control (hit point -1,-1)
        // or reopening More while its full-screen overlay still intercepts hits.
        XCTAssertTrue(app.staticTexts["Code copied to clipboard"].waitForNonExistence(timeout: 5))
        let moreReady = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            more.exists && more.isHittable && more.value as? String == "collapsed"
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [moreReady], timeout: 3), .completed)
        more.tap()
        let reopened = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            more.value as? String == "expanded"
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [reopened], timeout: 3), .completed)
        XCTAssertTrue(app.embedAction("embed-download-button").waitForExistence(timeout: 3))
        app.buttons["embed-minimize"].tap()
        XCTAssertTrue(app.buttons["embed-more-button"].waitForNonExistence(timeout: 3))
    }
    // contract-test: supporting surface=gui.apple assertions=sync.surface.semantic-parity
    func testHeaderControlsSwitchStyleWhenScrolledAwayAtNarrowAndWideWidths() {
        for width in [390, 800] {
            let app = launchHeader(variant: "default", width: width, height: 400)
            let close = app.buttons["embed-minimize"]
            XCTAssertTrue(close.waitForExistence(timeout: 8))
            XCTAssertEqual(close.value as? String, "header-overlay")
            XCTAssertFalse(app.buttons["embed-more-button"].exists)
            let fullscreen = app.descendants(matching: .any)["dev-preview-embed-fullscreen"].firstMatch
            let scroll = fullscreen.scrollViews.firstMatch
            for _ in 0..<8 {
                if close.value as? String == "content-control" { break }
                scroll.swipeUp()
            }
            XCTAssertEqual(close.value as? String, "content-control")
            app.terminate()
        }
    }
    private func launchHeader(variant: String, width: Int, height: Int = 844) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embed-fullscreen", "--dev-preview-variant", variant,
            "--dev-preview-width", String(width), "--dev-preview-height", String(height),
            "--ui-test-embed-presentation", "-AppleLanguages", "(en)"]
        app.launch()
        return app
    }
}

@MainActor
final class SearchSheetComponentPreviewUITests: XCTestCase {
    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity
    func testSearchQueryProviderAndThreeLineQueryRemainVisible() {
        for variant in ["default", "search-long"] {
            let app = launch(variant: variant)
            let card = app.buttons["embed-preview"].firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 10))
            XCTAssertEqual(card.frame.width, 300, accuracy: 2)
            XCTAssertEqual(card.frame.height, 200, accuracy: 2)
            let query = element(app, "web-search-query")
            let provider = element(app, "web-search-provider")
            XCTAssertTrue(query.exists)
            XCTAssertTrue(query.isHittable, "The real query must remain visible in the card")
            XCTAssertTrue(provider.isHittable)
            XCTAssertTrue(query.label.hasPrefix("best restaurants in Berlin"))
            XCTAssertEqual(provider.label, "via Brave Search")
            XCTAssertGreaterThan(query.frame.height, 16)
            screenshot("Search query and provider — " + variant)
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testSheetsRenderCellsTitleAndDeclaredDimensions() {
        for variant in ["sheet", "sheet-wide"] {
            let app = launch(variant: variant)
            let card = app.buttons["embed-preview"].firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 10))
            XCTAssertEqual(card.frame.width, 300, accuracy: 2)
            XCTAssertEqual(card.frame.height, 200, accuracy: 2)
            XCTAssertTrue(element(app, "sheet-preview-table").exists)
            if variant == "sheet" {
                XCTAssertTrue(app.staticTexts["Alice Johnson"].exists)
                XCTAssertTrue(app.staticTexts["Senior Engineer"].exists)
                XCTAssertTrue(app.staticTexts["Team Directory"].exists)
                XCTAssertTrue(app.staticTexts["5 rows × 4 columns"].exists)
                XCTAssertTrue(app.staticTexts["+2"].exists)
            } else {
                XCTAssertTrue(app.staticTexts["Widget A"].exists)
                XCTAssertTrue(app.staticTexts["12400"].exists)
                XCTAssertTrue(app.staticTexts["Sales Report Q4 2025"].exists)
                XCTAssertTrue(app.staticTexts["150 rows × 8 columns"].exists)
                XCTAssertTrue(app.staticTexts["+4"].exists)
            }
            screenshot("Sheet preview actual cells — " + variant)
            card.tap()
            let expectedEmbedID = variant == "sheet" ? "preview-sheet-1" : "preview-sheet-large"
            let opened = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "label == %@", "opened-" + expectedEmbedID),
                object: element(app, "dev-preview-local-action"))
            XCTAssertEqual(XCTWaiter.wait(for: [opened], timeout: 5), .completed,
                           "The production preview button must dispatch its fullscreen route")
            XCTAssertTrue(element(app, "sheet-fullscreen-table").waitForExistence(timeout: 5))
            let fullscreen = element(app, "dev-preview-embed-fullscreen")
            let cellText = variant == "sheet" ? "Alice Johnson" : "Widget A"
            #if os(iOS)
            let firstCell = fullscreen.textViews.matching(NSPredicate(format: "value == %@", cellText)).firstMatch
            #else
            let firstCell = fullscreen.staticTexts[cellText].firstMatch
            #endif
            XCTAssertTrue(firstCell.waitForExistence(timeout: 5))
            let paintedCell = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                firstCell.exists && firstCell.isHittable
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [paintedCell], timeout: 5), .completed,
                           "Capture the spreadsheet after its visible cells paint")
            screenshot("Sheet actual cells and fullscreen — " + variant)
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testLargeSheetUsesExpandedColumnAndRowBudget() throws {
        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("930-point reference requires iPad Simulator") }
        #endif
        let app = launch(variant: "sheet-large", width: 930)
        let card = app.buttons["embed-preview"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertEqual(card.frame.width, 930, accuracy: 2)
        XCTAssertGreaterThanOrEqual(card.frame.height, 400)
        XCTAssertTrue(app.staticTexts["Department"].exists)
        XCTAssertTrue(app.staticTexts["Start Date"].exists)
        XCTAssertTrue(app.staticTexts["Eva Martinez"].exists)
        screenshot("Large Sheet matches deployed full-column group")
        app.terminate()
    }

    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity,chats.surface.semantic-parity
    func testSearchGroupUsesRegularCardsAndTwelvePointGap() throws {
        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("Two regular group cards require iPad Simulator") }
        #endif
        let app = launch(variant: "search-group", width: 730)
        let newest = element(app, "embed-preview-preview-search-group-3")
        let second = element(app, "embed-preview-preview-search-group-2")
        XCTAssertTrue(newest.waitForExistence(timeout: 10))
        XCTAssertTrue(second.exists)
        XCTAssertEqual(newest.frame.width, 300, accuracy: 2)
        XCTAssertEqual(newest.frame.height, 200, accuracy: 2)
        XCTAssertEqual(second.frame.minX - newest.frame.maxX, 12, accuracy: 2)
        XCTAssertEqual(second.frame.minY, newest.frame.minY, accuracy: 2)
        let newestButton = newest.buttons["embed-preview"].firstMatch
        let secondButton = second.buttons["embed-preview"].firstMatch
        XCTAssertTrue(newestButton.isHittable, "The newest card's production button must be visible and clickable")
        XCTAssertTrue(secondButton.isHittable, "The second card's production button must be visible and clickable")
        XCTAssertEqual(newest.staticTexts["web-search-query"].label, "Berlin restaurant search 3")
        XCTAssertEqual(second.staticTexts["web-search-query"].label, "Berlin restaurant search 2")
        screenshot("Grouped Search regular cards and 12-point gap")
        newestButton.tap()
        let fullscreen = element(app, "dev-preview-embed-fullscreen")
        XCTAssertTrue(fullscreen.waitForExistence(timeout: 5))
        let presented = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "ready"),
                                                  object: element(app, "embed-presentation-state"))
        XCTAssertEqual(XCTWaiter.wait(for: [presented], timeout: 5), .completed)
        XCTAssertEqual(fullscreen.value as? String, "preview-search-group-3")
        let title = app.staticTexts["embed-header-title"].firstMatch
        XCTAssertTrue(title.isHittable)
        XCTAssertTrue(title.label.contains("Berlin restaurant search 3"))
        screenshot("Grouped Search newest card opens its production fullscreen")
        let minimize = app.buttons["embed-minimize"].firstMatch
        XCTAssertTrue(minimize.isHittable)
        minimize.tap()
        XCTAssertTrue(fullscreen.waitForNonExistence(timeout: 5))
        XCTAssertTrue(newestButton.isHittable, "Minimize must restore the same actionable group card")
        app.terminate()
    }

    private func launch(variant: String, width: Int? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embed-preview", "--dev-preview-variant", variant,
                               "--dev-preview-theme", "light", "--ui-test-embed-presentation", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        if let width { app.launchArguments += ["--dev-preview-width", String(width)] }
        app.launch()
        return app
    }
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        let hierarchy = XCTAttachment(string: XCUIApplication().debugDescription)
        hierarchy.name = name + " — accessibility"
        hierarchy.lifetime = .keepAlways
        add(hierarchy)
    }
}
