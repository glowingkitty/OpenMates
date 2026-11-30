// UI parity smoke coverage for native embed preview/fullscreen surfaces.
// Uses the debug-only embed gallery so assertions are deterministic and do not
// require credentials, private chat records, provider APIs, or AI calls. The
// paired web contract spec captures the browser source of truth; this simulator
// test exports native screenshots for agent visual review.

import XCTest
import UIKit

@MainActor
final class EmbedRenderingParityUITests: XCTestCase {
    private let canonicalRegistryKeys = [
        "app:audio:generate", "app:audio:speak", "app:business:company_financials",
        "app:calendar:create-event", "app:calendar:delete-event", "app:calendar:get-events",
        "app:calendar:list-calendars", "app:calendar:update-event", "app:code:get_docs",
        "app:code:search_repos", "app:design:search_icons", "app:electronics:search_components",
        "app:events:search", "app:finance:check_accounts", "app:fitness:search_classes",
        "app:fitness:search_locations", "app:health:search_appointments", "app:home:search",
        "app:images:generate", "app:images:generate_draft", "app:images:search",
        "app:mail:search", "app:maps:search", "app:math:calculate", "app:models3d:generate",
        "app:models3d:search", "app:music:generate", "app:news:search",
        "app:nutrition:search_recipes", "app:reminder:cancel-reminder",
        "app:reminder:list-reminders", "app:reminder:set-reminder",
        "app:shopping:search_products", "app:social_media:get-posts", "app:social_media:search",
        "app:tasks:create", "app:tasks:search", "app:travel:get_flight",
        "app:travel:price_calendar", "app:travel:search_connections", "app:travel:search_stays",
        "app:videos:create", "app:videos:generate", "app:videos:get_transcript",
        "app:videos:search", "app:weather:forecast", "app:weather:rain_radar",
        "app:web:read", "app:web:search", "app:workflows:create-or-modify",
        "app:workflows:search", "business-company-financial-result", "code-application",
        "code-code", "code-notebook", "code-repo", "design-icon-result", "docs-doc",
        "electronics-component", "electronics-pcb-schematic", "events-event", "file-file",
        "fitness-class", "fitness-location", "focus-mode-activation", "health-appointment",
        "home-listing", "image", "images-image-result", "mail-email", "maps", "maps-place",
        "math-plot", "mindmaps-mindmap", "models3d-model-result", "nutrition-recipe", "pdf",
        "recording", "sheets-sheet", "shopping-product", "social-media-post", "tasks-task",
        "travel-connection", "travel-stay", "videos-video", "weather-day", "web-website",
        "workflows-workflow"
    ]
    private let appSlugs = [
        "audio",
        "business",
        "calendar",
        "code",
        "design",
        "diagrams",
        "docs",
        "electronics",
        "events",
        "fitness",
        "health",
        "home",
        "images",
        "mail",
        "maps",
        "math",
        "mindmaps",
        "models3d",
        "music",
        "news",
        "nutrition",
        "pdf",
        "reminder",
        "sheets",
        "shopping",
        "social_media",
        "tasks",
        "travel",
        "videos",
        "weather",
        "web",
        "workflows"
    ]

    override func setUpWithError() throws {
        continueAfterFailure = false
        // A test that times out skips its `defer` orientation reset, and the
        // restarted runner assumes portrait while the simulator stays rotated.
        // Set portrait explicitly so one timeout cannot run later tests in landscape.
        XCUIDevice.shared.orientation = .portrait
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.surface-parity
    func testFileArtifactFullscreenUsesFilenameMetadataAndSharedDownloadAction() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "code",
                               "--embed-registry-key", "file-file", "--embed-surface", "fullscreen",
                               "--dev-preview-theme", "light", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let card = app.descendants(matching: .any)["file-embed-fullscreen"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["embed-header-title"].label, "berlin-weather.csv")
        XCTAssertEqual(app.staticTexts["embed-header-subtitle"].label, "text/csv · 24.0 KB")
        XCTAssertTrue(app.staticTexts["artifacts/reports/berlin-weather.csv"].exists)
        XCTAssertFalse(app.buttons["file-download-button"].exists,
                       "The file content card must not duplicate the shared toolbar download")
        XCTAssertGreaterThanOrEqual(card.frame.minX, 15)
        XCTAssertLessThanOrEqual(card.frame.maxX, app.frame.maxX - 15)
        attachScreenshot(name: "File artifact filename metadata and web card layout")
        let more = app.buttons["embed-more-button"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        XCTAssertTrue(app.embedAction("embed-download-button").waitForExistence(timeout: 5),
                      "An unexpired file link must remain available through More")
        attachScreenshot(name: "File artifact shared More download action")
    }

    /// Compare painted screen regions, independent of production animation phase metadata.
    private func footerPixelSamples(_ app: XCUIApplication, frame: CGRect, name: String) throws -> [[UInt8]] {
        var samples: [[UInt8]] = []
        for index in 0..<8 {
            let screenshot = app.screenshot()
            let attachment = XCTAttachment(screenshot: screenshot)
            attachment.name = "\(name)-\(index)"; attachment.lifetime = .keepAlways; add(attachment)
            guard let image = screenshot.image.cgImage else { throw NSError(domain: "FooterPixels", code: 1) }
            let scale = CGFloat(image.width) / app.frame.width
            guard let crop = image.cropping(to: CGRect(x: frame.minX * scale, y: frame.minY * scale,
                width: frame.width * scale, height: frame.height * scale).integral) else { throw NSError(domain: "FooterPixels", code: 2) }
            var pixels = [UInt8](repeating: 0, count: crop.width * crop.height * 4)
            let drawn = pixels.withUnsafeMutableBytes { bytes -> Bool in
                guard let context = CGContext(data: bytes.baseAddress, width: crop.width, height: crop.height,
                    bitsPerComponent: 8, bytesPerRow: crop.width * 4, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
                context.draw(crop, in: CGRect(x: 0, y: 0, width: crop.width, height: crop.height)); return true
            }
            XCTAssertTrue(drawn); samples.append(pixels)
            // Sampling only; no production time probes or counters.
            if index < 7 { Thread.sleep(forTimeInterval: 0.17) }
        }
        return samples
    }

    private func maximumPixelDifference(_ samples: [[UInt8]]) -> Double {
        guard let first = samples.first, !first.isEmpty else { return 0 }
        return samples.dropFirst().map { sample in
            zip(first, sample).enumerated().reduce(0.0) { total, item in
                item.offset % 4 == 3 ? total : total + abs(Double(item.element.0) - Double(item.element.1))
            } / Double(first.count / 4 * 3)
        }.max() ?? 0
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,web-search.surface-parity
    func testRuntimeWebSkillRendersPrimaryGlobeAndSecondarySearchInBothStates() throws {
        // Prior rotation tests may fail before their asynchronous restore settles.
        // Establish the intended coordinate space before sampling painted pixels.
        XCUIDevice.shared.orientation = .portrait
        defer { XCUIDevice.shared.orientation = .portrait }
        let app = XCUIApplication()
        for (variant, reducedMotion) in [("processing", false), ("default", false), ("processing", true)] {
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web",
                "--embed-registry-key", "app:web:search", "--embed-surface", "preview",
                "--embed-variant", variant, "--dev-runtime-skill-icon-preview"]
            // Synthetic Simulator input exercises the production reduced-motion
            // branch; this does not claim a change to the OS accessibility setting.
            if reducedMotion { app.launchArguments.append("--dev-processing-reduced-motion") }
            app.launch()
            let portraitWindow = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                let frame = app.windows.firstMatch.frame
                return frame.width > 0 && frame.height > frame.width
            }, object: app.windows.firstMatch)
            XCTAssertEqual(XCTWaiter.wait(for: [portraitWindow], timeout: 5), .completed,
                           "Pixel sampling requires a settled portrait window")
            let wire = app.descendants(matching: .any)["runtime-embed-wire-contract"].firstMatch
            XCTAssertTrue(wire.waitForExistence(timeout: 10))
            XCTAssertEqual(wire.label, "app-skill-use|raw:web:search|\(variant == "processing" ? "processing" : "finished")")
            let preview = app.buttons["embed-preview"].firstMatch
            XCTAssertTrue(preview.waitForExistence(timeout: 5))
            XCTAssertEqual(preview.frame.width, 300, accuracy: 1)
            XCTAssertEqual(preview.frame.height, 200, accuracy: 1)
            XCTAssertTrue(app.frame.intersects(preview.frame))
            let primaryImage = app.images["embed-primary-app-icon-web"].firstMatch
            let secondaryImage = app.images["embed-secondary-skill-icon-search"].firstMatch
            XCTAssertTrue(primaryImage.waitForExistence(timeout: 5))
            XCTAssertTrue(secondaryImage.waitForExistence(timeout: 5))
            XCTAssertGreaterThan(primaryImage.frame.width, 0)
            XCTAssertGreaterThan(secondaryImage.frame.width, 0)
            XCTAssertTrue(preview.frame.insetBy(dx: -1, dy: -1).contains(primaryImage.frame))
            XCTAssertTrue(preview.frame.insetBy(dx: -1, dy: -1).contains(secondaryImage.frame))
            XCTAssertTrue(app.frame.contains(primaryImage.frame))
            XCTAssertTrue(app.frame.contains(secondaryImage.frame))
            XCTAssertGreaterThan(secondaryImage.frame.minX, primaryImage.frame.maxX)
            XCTAssertFalse(app.images["embed-secondary-skill-icon-web"].exists)
            func bounds(_ role: String) throws -> CGRect {
                let probe = app.descendants(matching: .any)["runtime-embed-\(role)-bounds"].firstMatch
                XCTAssertTrue(probe.waitForExistence(timeout: 5))
                let ready = NSPredicate { _, _ in
                    probe.label.split(separator: ",").compactMap { Double($0) }.count == 4
                }
                XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: ready, object: probe)], timeout: 5), .completed)
                let values = probe.label.split(separator: ",").compactMap { Double($0) }
                guard values.count == 4 else { throw NSError(domain: "RuntimeEmbedGlyphBounds", code: 1) }
                return CGRect(x: values[0], y: values[1], width: values[2], height: values[3])
            }
            let card = try bounds("card")
            let primary = try bounds("primary-app-icon-web")
            let secondary = try bounds("secondary-skill-icon-search")
            XCTAssertEqual(primary.width, 25, accuracy: 0.5)
            XCTAssertEqual(primary.height, 25, accuracy: 0.5)
            XCTAssertEqual(secondary.width, 29, accuracy: 0.5)
            XCTAssertEqual(secondary.height, 29, accuracy: 0.5)
            XCTAssertTrue(card.contains(primary)); XCTAssertTrue(card.contains(secondary))
            XCTAssertGreaterThan(secondary.minX, primary.maxX)
            XCTAssertFalse(app.descendants(matching: .any)["runtime-embed-secondary-skill-icon-web-bounds"].exists)
            if variant == "processing" {
                let status = app.staticTexts["embed-basic-info-status"].firstMatch
                let stop = app.images["embed-processing-stop-icon"].firstMatch
                XCTAssertTrue(status.waitForExistence(timeout: 5)); XCTAssertTrue(stop.waitForExistence(timeout: 5))
                let statusChange = maximumPixelDifference(try footerPixelSamples(app, frame: status.frame, name: "Processing text reduced=\(reducedMotion)"))
                let stopChange = maximumPixelDifference(try footerPixelSamples(app, frame: stop.frame, name: "Stop pulse reduced=\(reducedMotion)"))
                if reducedMotion {
                    XCTAssertLessThan(statusChange, 0.1); XCTAssertLessThan(stopChange, 0.1)
                } else {
                    XCTAssertGreaterThan(statusChange, 0.3); XCTAssertGreaterThan(stopChange, 1.0)
                }
                let oldPreviewFrame = preview.frame
                let originalTitle = app.staticTexts["embed-basic-info-title"].firstMatch.label
                app.buttons["runtime-finish-processing"].tap()
                XCTAssertTrue(app.staticTexts["runtime-embed-wire-contract"].waitForExistence(timeout: 5))
                let finished = NSPredicate { _, _ in wire.label == "app-skill-use|raw:web:search|finished" && !stop.exists }
                XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: finished, object: nil)], timeout: 5), .completed)
                XCTAssertEqual(preview.frame, oldPreviewFrame)
                XCTAssertTrue(primaryImage.exists); XCTAssertTrue(secondaryImage.exists)
                // Completion deliberately cycles through encryption/open-details
                // hints before this generic skill's subtitle disappears. Observe
                // the settled terminal layout before sampling its painted text.
                let settled = NSPredicate { _, _ in
                    let title = app.staticTexts["embed-basic-info-title"].firstMatch
                    return !status.exists && !stop.exists && title.exists
                        && title.frame.width > 0 && title.frame.height > 0
                }
                XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: settled, object: nil)], timeout: 5), .completed)
                let finishedTitle = app.staticTexts["embed-basic-info-title"].firstMatch
                XCTAssertFalse(status.exists); XCTAssertFalse(stop.exists)
                XCTAssertEqual(finishedTitle.label, originalTitle)
                XCTAssertTrue(preview.frame.insetBy(dx: -1, dy: -1).contains(finishedTitle.frame))
                XCTAssertLessThan(maximumPixelDifference(try footerPixelSamples(app, frame: finishedTitle.frame, name: "Finished static text")), 0.1)
            }
            attachScreenshot(name: "Runtime web skill globe app and search skill \(variant)")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,web-search.surface-parity
    func testGalleryProcessingVariantAndQuoteOpenUseSelectedState() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web",
                               "--embed-registry-key", "app:web:search", "--embed-surface", "preview",
                               "--embed-variant", "processing", "--dev-preview-theme", "dark"]
        app.launch()
        let marker = app.descendants(matching: .any)["dev-embed-canonical-preview"].firstMatch
        XCTAssertTrue(marker.waitForExistence(timeout: 10))
        XCTAssertEqual(marker.value as? String, "app:web:search|processing")
        let preview = app.buttons["embed-preview"].firstMatch
        XCTAssertTrue(preview.exists)
        XCTAssertEqual(preview.value as? String, "Loading")
        attachScreenshot(name: "Web search processing variant dark")
        app.terminate()

        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web",
                               "--embed-registry-key", "web-website", "--embed-surface", "quote",
                               "--embed-direction", "rtl", "--dev-preview-theme", "dark"]
        app.launch()
        let quote = app.buttons["dev-embed-quote-open"]
        XCTAssertTrue(quote.waitForExistence(timeout: 10))
        attachScreenshot(name: "Website quote dark RTL")
        quote.tap()
        XCTAssertTrue(app.descendants(matching: .any)["dev-embed-opened-fullscreen"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["website-fullscreen-body"].waitForExistence(timeout: 10))
        attachScreenshot(name: "Website quote opened production fullscreen")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testGalleryLargeGroupCyclesDataVariants() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web",
                               "--embed-registry-key", "web-website", "--embed-surface", "group-large",
                               "--dev-preview-theme", "light"]
        app.launch()
        let group = app.descendants(matching: .any)["dev-embed-group-large"].firstMatch
        XCTAssertTrue(group.waitForExistence(timeout: 10))
        XCTAssertEqual(group.value as? String, "default")
        attachScreenshot(name: "Website large group default variant")
        app.buttons["dev-embed-large-next"].tap()
        XCTAssertEqual(group.value as? String, "richMetadata")
        XCTAssertFalse(app.descendants(matching: .any)["dev-embed-registry-missing"].exists)
        attachScreenshot(name: "Website large group rich metadata variant")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testDoctorAppointmentCalendarActionUsesResponsiveHeaderAndExportsFile() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "health",
            "--embed-registry-key", "health-appointment", "--embed-surface", "fullscreen",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.buttons["external-provider-cta"].waitForExistence(timeout: 10))
        assertFullscreenSettled(app: app, key: "health-appointment")
        let map = app.descendants(matching: .any)["embed-location-map"].firstMatch
        XCTAssertTrue(map.waitForExistence(timeout: 5))
        // The provider CTA is the source action under the compact top bar, in the content.
        let provider = app.buttons["external-provider-cta"]
        XCTAssertTrue(provider.isHittable, "The provider CTA must stay usable in the content")
        XCTAssertGreaterThanOrEqual(provider.frame.height, 36)
        XCTAssertTrue(app.frame.contains(provider.frame), "The provider button's hit bounds must stay on screen")
        XCTAssertFalse(provider.frame.intersects(app.buttons["embed-more-button"].frame),
                       "The provider CTA must not overlap the compact bar actions")
        let calendar = app.buttons["embed-calendar-button"]
        // Compact bar: every action but More / Close lives in More, at every width.
        let more = app.buttons["embed-more-button"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        XCTAssertTrue(more.isHittable)
        XCTAssertFalse(calendar.exists)
        more.tap()
        XCTAssertTrue(app.embedAction("embed-share-button").waitForExistence(timeout: 5))
        XCTAssertTrue(calendar.waitForExistence(timeout: 5))
        XCTAssertTrue(calendar.isHittable)
        XCTAssertEqual(calendar.label, "Add to calendar")
        attachScreenshot(name: "Appointment responsive calendar header action")
        calendar.tap()
        // Since e97f14609f the action opens the system event editor prefilled
        // with the appointment (NativeEmbedActionController.calendar), not an ICS share sheet.
        assertSystemCalendarEditor(app: app, titleContaining: "Sophie Müller",
                                   screenshot: "Appointment native calendar event editor")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testDoctorAppointmentFullscreenRendersLocationMapMarkerAndAddress() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "health",
            "--embed-registry-key", "health-appointment", "--embed-surface", "fullscreen",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let map = app.descendants(matching: .any)["embed-location-map"].firstMatch
        XCTAssertTrue(map.waitForExistence(timeout: 10), "Appointment with provider coordinates must show its map")
        XCTAssertGreaterThanOrEqual(map.frame.height, 150)
        let rendered = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "rendered"), object: map)
        XCTAssertEqual(XCTWaiter.wait(for: [rendered], timeout: 20), .completed, "Real map tiles must finish rendering")
        let marker = app.descendants(matching: .any)["embed-location-marker"].firstMatch
        XCTAssertTrue(marker.waitForExistence(timeout: 5))
        XCTAssertTrue(marker.label.contains("Sophie Müller"))
        XCTAssertTrue(map.frame.intersects(marker.frame), "Doctor marker must be visible inside the actual map")
        XCTAssertGreaterThan(mapsGreenPixelCount(in: marker.screenshot().image), 20,
                             "The rendered pin must contain maps-start green (#11672D), not a black SVG")
        let address = app.staticTexts["health-appointment-address"]
        XCTAssertTrue(address.exists)
        XCTAssertTrue(address.label.contains("Maximilianstraße 12"))
        let zoom = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Zoom in")).firstMatch
        XCTAssertTrue(zoom.isHittable, "App-owned map controls remain usable")
        XCTAssertEqual(zoom.frame.width, 57, accuracy: 1,
                       "Deployed global Leaflet buttons use a 57pt pill")
        XCTAssertEqual(zoom.frame.height, 57, accuracy: 1)
        let zoomOut = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Zoom out")).firstMatch
        XCTAssertEqual(zoomOut.frame.minY, zoom.frame.maxY, accuracy: 1)
        XCTAssertEqual(zoomOut.frame.minX, zoom.frame.minX, accuracy: 1)
        attachScreenshot(name: "Doctor map green maps-start marker and primary gradient zoom pill")
        zoom.tap()
        XCTAssertTrue(marker.exists)
        attachScreenshot(name: "Rendered doctor practice map marker and provider address")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testHealthSearchShowsDoctorSlotsAndAppointmentProviderLink() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "health",
            "--dev-health-search-route-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let results = app.descendants(matching: .any)["health-search-results"].firstMatch
        XCTAssertTrue(results.waitForExistence(timeout: 10))
        let first = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Dr. Markus Reinholz")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertTrue(first.isHittable)
        XCTAssertFalse(app.staticTexts["health-appointment"].exists)
        attachScreenshot(name: "Health search doctor slots and provider metadata")
        first.tap()
        let route = app.staticTexts["dev-embed-active-route"].firstMatch
        XCTAssertTrue(waitForLabel(route, containing: "preview-health-search-fs-result-1", timeout: 5),
                      "The production doctor card must navigate to its actual child record")
        let details = app.descendants(matching: .any)["health-appointment-fullscreen"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        let provider = app.buttons["external-provider-cta"]
        XCTAssertTrue(provider.waitForExistence(timeout: 5))
        XCTAssertTrue(provider.isHittable)
        XCTAssertTrue(provider.label.contains("ExampleClinicB"))
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Hautarzt")).firstMatch.exists)
        attachScreenshot(name: "Appointment date doctor specialty and booking provider CTA")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testCanonicalRegistryKeysRenderPreviewAndFullscreenWithoutGenericFallback() throws {
        // Collect every key's screenshot even if a preceding key fails. XCTest still
        // reports each assertion as a failure for the canonical parity gate.
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .portrait
        captureCanonicalRegistryKeys(try selectedCanonicalRegistryKeys())
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence,chats.surface.semantic-parity
    func testMediaSearchRegistryKeysRenderPreviewAndFullscreen() {
        continueAfterFailure = true
        captureCanonicalRegistryKeys([
            "app:audio:generate", "app:audio:speak", "app:music:generate", "app:videos:generate",
            "app:videos:search", "app:web:search", "app:images:search", "image",
            "images-image-result", "pdf", "recording", "videos-video"
        ])
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence,chats.surface.semantic-parity
    func testJobsAndRainRadarEmbedsRenderPreviewAndFullscreen() {
        continueAfterFailure = true
        captureCanonicalRegistryKeys([
            "app:jobs:search", "jobs-job-result", "app:weather:rain_radar"
        ])
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.layout.responsive-history
    func testImagesSearchFullscreenNarrowGridMatchesWebBoundsAndSpacing() throws {
        XCUIDevice.shared.orientation = .portrait
        let app = launchImagesSearchFullscreen()
        guard app.frame.width <= 500 else {
            throw XCTSkip("The narrow fullscreen contract requires a phone viewport at or below 500 points")
        }
        let scroll = app.scrollViews["embed-fullscreen-scroll"].firstMatch
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        let first = imageSearchResult(1, in: app)
        let second = imageSearchResult(2, in: app)
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        attachSearchGridMeasurements(app: app, name: "Images narrow", header: header, scroll: scroll,
                                     cards: [first, second])
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            abs(first.frame.minY - header.frame.maxY - 16) <= 1
                && abs(second.frame.minY - first.frame.maxY - 10) <= 1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 5), .completed,
                       "Narrow search results must use rendered 16pt top padding and 10pt row spacing")
        XCTAssertEqual(header.frame.width, scroll.frame.width, accuracy: 1)
        XCTAssertEqual(first.frame.width, min(320, scroll.frame.width - 12), accuracy: 1,
                       "The image grid must own its gutters without generic fullscreen padding")
        XCTAssertEqual(first.frame.midX, scroll.frame.midX, accuracy: 1)
        XCTAssertEqual(second.frame.minX, first.frame.minX, accuracy: 1)
        XCTAssertEqual(first.frame.height, 200, accuracy: 1)
        XCTAssertEqual(second.frame.width, first.frame.width, accuracy: 1)
        assertImageResultContentInsideCard(first)
        assertImageResultContentInsideCard(second)
        XCTAssertTrue(first.isHittable)
        XCTAssertTrue(app.frame.contains(first.frame))
        attachScreenshot(name: "Images search narrow fullscreen web grid bounds")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.layout.responsive-history
    func testImagesSearchFullscreenWideGridMatchesWebBoundsAndSpacing() {
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        let app = launchImagesSearchFullscreen()
        XCTAssertGreaterThan(app.frame.width, 500, "Run the wide grid contract in a landscape viewport")
        let scroll = app.scrollViews["embed-fullscreen-scroll"].firstMatch
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        let first = imageSearchResult(1, in: app)
        let second = imageSearchResult(2, in: app)
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        attachSearchGridMeasurements(app: app, name: "Images wide", header: header, scroll: scroll,
                                     cards: [first, second])
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            abs(first.frame.minY - header.frame.maxY - 24) <= 1
                && abs(second.frame.minY - first.frame.minY) <= 1
                && second.frame.minX > first.frame.maxX
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 5), .completed,
                       "Wide search results must use rendered 24pt top padding and multiple columns")
        XCTAssertEqual(header.frame.width, scroll.frame.width, accuracy: 1)
        let availableWidth = min(1000, scroll.frame.width - 20)
        let columns = max(1, Int((availableWidth + 16) / 296))
        let cellWidth = (availableWidth - CGFloat(columns - 1) * 16) / CGFloat(columns)
        XCTAssertEqual(first.frame.width, min(320, cellWidth), accuracy: 1)
        XCTAssertEqual(second.frame.midX - first.frame.midX, cellWidth + 16, accuracy: 1)
        XCTAssertEqual(first.frame.height, 200, accuracy: 1)
        XCTAssertEqual(second.frame.width, first.frame.width, accuracy: 1)
        assertImageResultContentInsideCard(first)
        assertImageResultContentInsideCard(second)
        let gridLeft = scroll.frame.midX - availableWidth / 2
        XCTAssertEqual(first.frame.midX, gridLeft + cellWidth / 2, accuracy: 1,
                       "The image grid must own its gutters without generic fullscreen padding")
        XCTAssertGreaterThanOrEqual(first.frame.minX, scroll.frame.minX + 10 - 1)
        XCTAssertLessThanOrEqual(second.frame.maxX, scroll.frame.maxX - 10 + 1)
        if !first.isHittable { app.swipeUp() }
        XCTAssertTrue(first.isHittable)
        if columns == 2 {
            // The third canonical result begins a second row on wide phones.
            app.swipeUp()
            let third = imageSearchResult(3, in: app)
            XCTAssertTrue(third.waitForExistence(timeout: 5))
            XCTAssertEqual(third.frame.minY - first.frame.maxY, 16, accuracy: 1)
        }
        attachScreenshot(name: "Images search wide fullscreen web grid bounds")
    }

    private func launchImagesSearchFullscreen() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "images",
                               "--embed-registry-key", "app:images:search", "--embed-surface", "fullscreen"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["images-search-fullscreen-results"]
            .waitForExistence(timeout: 8))
        return app
    }

    private func imageSearchResult(_ index: Int, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["images-search-result-preview-images-search-result-\(index)"].firstMatch
    }

    private func assertImageResultContentInsideCard(_ card: XCUIElement) {
        let content = card.descendants(matching: .any)["image-result-preview-content"].firstMatch
        XCTAssertTrue(content.exists, "The image viewport must stay measurable before and after image decoding")
        XCTAssertEqual(content.frame.width, card.frame.width, accuracy: 1)
        XCTAssertGreaterThanOrEqual(content.frame.minX, card.frame.minX - 1)
        XCTAssertLessThanOrEqual(content.frame.maxX, card.frame.maxX + 1)
        let image = card.descendants(matching: .any)["image-result-preview-image"].firstMatch
        // The original public-image fixture also exercises its placeholder.
        // Validate any decoded bitmap without making layout proof wait on a CDN.
        if image.exists {
            // object-fit:contain preserves the source aspect ratio; a portrait
            // image may paint160pt wide inside the unchanged320pt viewport.
            XCTAssertGreaterThan(image.frame.width, 0)
            XCTAssertGreaterThan(image.frame.height, 0)
            XCTAssertLessThanOrEqual(image.frame.width, content.frame.width + 1)
            XCTAssertLessThanOrEqual(image.frame.height, content.frame.height + 1)
            XCTAssertEqual(image.frame.midX, content.frame.midX, accuracy: 1)
            XCTAssertEqual(image.frame.midY, content.frame.midY, accuracy: 1)
            XCTAssertGreaterThanOrEqual(image.frame.minX, content.frame.minX - 1)
            XCTAssertLessThanOrEqual(image.frame.maxX, content.frame.maxX + 1)
            XCTAssertGreaterThanOrEqual(image.frame.minY, content.frame.minY - 1)
            XCTAssertLessThanOrEqual(image.frame.maxY, content.frame.maxY + 1)
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.layout.responsive-history
    func testVideoRepositoryAndElectronicsNarrowSearchGridsOwnTheirGutters() throws {
        XCUIDevice.shared.orientation = .portrait
        try assertAdditionalSearchGridBounds(narrow: true)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.layout.responsive-history
    func testVideoRepositoryAndElectronicsWideSearchGridsUseWebColumnParameters() throws {
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        try assertAdditionalSearchGridBounds(narrow: false)
    }

    private func assertAdditionalSearchGridBounds(narrow: Bool) throws {
        let cases: [(app: String, key: String, grid: String, cardPrefix: String, minimum: CGFloat, maximum: CGFloat)] = [
            ("videos", "app:videos:search", "videos-search-fullscreen-results",
             "videos-search-result-preview-videos-search-result-", 280, 1000),
            ("code", "app:code:search_repos", "code-repo-search-fullscreen-results",
             "embed-preview-preview-code-repo-", 320, 1000),
            ("electronics", "app:electronics:search_components", "electronics-search-fullscreen",
             "embed-preview-preview-electronics-search-fullscreen-component-", 280, 1100),
        ]
        for item in cases {
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", item.app,
                                   "--embed-registry-key", item.key, "--embed-surface", "fullscreen"]
            app.launch()
            let grid = app.descendants(matching: .any)[item.grid].firstMatch
            XCTAssertTrue(grid.waitForExistence(timeout: 8), item.key)
            let scroll = app.scrollViews["embed-fullscreen-scroll"].firstMatch
            let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
            if narrow && scroll.frame.width > 500 {
                app.terminate()
                throw XCTSkip("The narrow grid contract requires a phone viewport at or below 500 points")
            }
            if !narrow { XCTAssertGreaterThan(scroll.frame.width, 500, item.key) }
            let first = app.descendants(matching: .any)["\(item.cardPrefix)1"].firstMatch
            let second = app.descendants(matching: .any)["\(item.cardPrefix)2"].firstMatch
            XCTAssertTrue(first.waitForExistence(timeout: 5), item.key)
            XCTAssertTrue(second.waitForExistence(timeout: 5), item.key)
            attachSearchGridMeasurements(app: app, name: "\(item.key) \(narrow ? "narrow" : "wide")",
                                         header: header, scroll: scroll, cards: [first, second])
            let topPadding: CGFloat = narrow ? 16 : 24
            let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                abs(first.frame.minY - header.frame.maxY - topPadding) <= 1
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 5), .completed, item.key)
            XCTAssertEqual(header.frame.width, scroll.frame.width, accuracy: 1, item.key)
            let horizontalPadding: CGFloat = narrow ? 6 : 10
            let availableWidth = min(item.maximum, scroll.frame.width - 2 * horizontalPadding)
            let columns = narrow ? 1 : max(1, Int((availableWidth + 16) / (item.minimum + 16)))
            let cellWidth = (availableWidth - CGFloat(columns - 1) * 16) / CGFloat(columns)
            XCTAssertEqual(first.frame.width, min(320, cellWidth), accuracy: 1, item.key)
            XCTAssertEqual(second.frame.width, first.frame.width, accuracy: 1, item.key)
            XCTAssertEqual(first.frame.height, 200, accuracy: 1, item.key)
            let gridLeft = scroll.frame.midX - availableWidth / 2
            XCTAssertEqual(first.frame.midX, gridLeft + cellWidth / 2, accuracy: 1, item.key)
            if columns == 1 {
                XCTAssertEqual(second.frame.minY - first.frame.maxY, narrow ? 10 : 16, accuracy: 1, item.key)
            } else {
                XCTAssertEqual(second.frame.minY, first.frame.minY, accuracy: 1, item.key)
                XCTAssertEqual(second.frame.midX - first.frame.midX, cellWidth + 16, accuracy: 1, item.key)
            }
            if !first.isHittable { app.swipeUp() }
            XCTAssertTrue(first.isHittable, item.key)
            attachScreenshot(name: "\(item.key) \(narrow ? "narrow" : "wide") fullscreen web grid bounds")
            app.terminate()
        }
    }

    private func attachSearchGridMeasurements(
        app: XCUIApplication, name: String, header: XCUIElement, scroll: XCUIElement, cards: [XCUIElement]
    ) {
        // A transparent SwiftUI accessibility container can report its child
        // union instead of its padded layout frame. Measure independently
        // rendered header/scroll bounds and retain actual geometry before waits.
        let measurements = XCTAttachment(string: "header=\(header.frame); viewport=\(scroll.frame); cards=\(cards.map(\.frame))")
        measurements.name = "Search grid bounds|\(name)"
        measurements.lifetime = .keepAlways
        add(measurements)
        attachScreenshot(name: "Search grid before geometry assertion|\(name)")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testRemotionVideoCreateControlsMatchNoMediaFixture() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "videos",
                               "--embed-registry-key", "app:videos:create",
                               "--embed-surface", "fullscreen"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["dev-embed-canonical-fullscreen"]
            .waitForExistence(timeout: 8))
        let video = app.buttons["video-create-tab-video"]
        let timeline = app.buttons["video-create-tab-timeline"]
        let code = app.buttons["video-create-tab-code"]
        let playback = app.buttons["video-create-playback"]
        XCTAssertTrue(video.exists)
        XCTAssertTrue(timeline.exists)
        XCTAssertTrue(code.exists)
        XCTAssertTrue(playback.exists)
        XCTAssertFalse(playback.isEnabled, "The canonical fullscreen fixture has no playable video")
        XCTAssertTrue(app.buttons["video-create-rerender"].exists)
        XCTAssertTrue(app.buttons["video-create-render-version"].exists)
        timeline.tap()
        let timelineSelected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "selected"), object: timeline
        )
        XCTAssertEqual(XCTWaiter.wait(for: [timelineSelected], timeout: 3), .completed)
        XCTAssertFalse(app.buttons["video-create-playback"].exists)
        code.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "ProductLaunch")).firstMatch
            .waitForExistence(timeout: 3))
        attachScreenshot(name: "Remotion create controls and source")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testImageGeneratePromptCopyUsesCanonicalPublicFixture() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "images",
                               "--embed-registry-key", "app:images:generate",
                               "--embed-surface", "fullscreen"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["dev-embed-canonical-fullscreen"]
            .waitForExistence(timeout: 8))
        let copy = app.buttons["image-generate-copy-prompt"]
        XCTAssertTrue(copy.waitForExistence(timeout: 5))
        copy.tap()
        // The app reads its own clipboard after writing it. Reading UIPasteboard
        // from the XCTest runner triggers iOS's cross-app paste permission alert.
        let copiedPrompt = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@",
                                   "A serene mountain landscape at sunset with vibrant orange and purple skies"),
            object: copy
        )
        XCTAssertEqual(XCTWaiter.wait(for: [copiedPrompt], timeout: 5), .completed)
        attachScreenshot(name: "Image generation prompt copy")
    }

    // contract-test: direct surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testImageOriginalDownloadHeaderRequiresExplicitEncryptedOriginal() {
        for hasOriginal in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "images",
                                   "--embed-registry-key", "image", "--embed-surface", "fullscreen"]
            if hasOriginal { app.launchArguments.append("--dev-image-original-header") }
            app.launch()
            XCTAssertTrue(app.descendants(matching: .any)["dev-embed-canonical-fullscreen"]
                .waitForExistence(timeout: 8))
            let more = app.buttons["embed-more-button"]
            if hasOriginal {
                XCTAssertTrue(more.waitForExistence(timeout: 3))
                more.tap()
                XCTAssertTrue(app.embedAction("embed-download-button").waitForExistence(timeout: 3))
            } else {
                // Content embeds keep More (Report issue). Web ImageEmbedFullscreen
                // shows Share and Download only with an encrypted original.
                XCTAssertTrue(more.waitForExistence(timeout: 3))
                more.tap()
                XCTAssertTrue(app.descendants(matching: .any)["embed-more-actions"].firstMatch.waitForExistence(timeout: 3))
                XCTAssertFalse(app.buttons["embed-download-button"].exists,
                               "Without an encrypted original the opened More menu must not offer download")
                XCTAssertFalse(app.buttons["embed-share-button"].exists,
                               "Web showShare={!!files?.original}: no Share without an encrypted original")
            }
            attachScreenshot(name: "Image original download header \(hasOriginal ? "available" : "absent")")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity
    func testWebsitePreviewUsesLoadedAndFailedImageInset() {
        for (flag, expectedLoaded) in [
            ("--dev-website-loaded-preview", true),
            ("--dev-website-failed-preview", false)
        ] {
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web",
                                   "--embed-registry-key", "web-website",
                                   "--embed-surface", "preview", flag]
            app.launch()
            XCTAssertTrue(app.descendants(matching: .any)["dev-embed-canonical-preview"]
                .waitForExistence(timeout: 8))
            let card = app.buttons["embed-preview"].firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 5))
            let title = app.staticTexts["embed-basic-info-title"].firstMatch
            XCTAssertTrue(title.waitForExistence(timeout: 5), "The caption title stays visible")
            let image = app.descendants(matching: .any)["website-preview-image"].firstMatch
            if expectedLoaded {
                XCTAssertTrue(image.waitForExistence(timeout: 5))
                let decoded = XCTNSPredicateExpectation(
                    predicate: NSPredicate(format: "value == %@", "loaded"), object: image)
                XCTAssertEqual(XCTWaiter.wait(for: [decoded], timeout: 15), .completed,
                               "Public website preview image did not decode")
                XCTAssertEqual(image.frame.minX, card.frame.minX + 48, accuracy: 2)
                XCTAssertEqual(image.frame.maxX, card.frame.maxX - 48, accuracy: 2)
                XCTAssertLessThanOrEqual(image.frame.maxY, title.frame.minY + 1)
                // Web compact ResultEmbedCard hides the description next to media.
                XCTAssertFalse(app.descendants(matching: .any)["website-preview-description"].exists,
                               "With an image the compact card shows no description")
            } else {
                let gone = XCTNSPredicateExpectation(
                    predicate: NSPredicate { _, _ in !image.exists }, object: nil)
                XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 15), .completed,
                               "Failed image must not keep a placeholder reserving space")
                XCTAssertTrue(app.descendants(matching: .any)["website-preview-description"].firstMatch
                    .waitForExistence(timeout: 3), "Without media the description takes the image space")
            }
            attachScreenshot(name: expectedLoaded
                ? "Website preview decoded inset image"
                : "Website preview failed image caption only")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity
    func testWebSearchPreviewShowsDecodedThumbnailStrip() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web",
                               "--embed-registry-key", "app:web:search",
                               "--embed-surface", "preview", "--dev-web-search-loaded-preview"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["dev-embed-canonical-preview"]
            .waitForExistence(timeout: 8))
        let strip = app.descendants(matching: .any)["web-search-thumbnail-strip"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 5))
        let decoded = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "loaded"), object: strip)
        XCTAssertEqual(XCTWaiter.wait(for: [decoded], timeout: 15), .completed,
                       "Web search thumbnail strip did not decode a public image")
        attachScreenshot(name: "Web search decoded thumbnail strip")
    }

    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity
    func testWebSearchSVGThumbnailLoadsAndPaintsActualSource() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embed-preview", "--dev-preview-variant", "search-thumbnail",
                               "--dev-preview-theme", "light"]
        app.launch()
        let strip = app.descendants(matching: .any)["web-search-thumbnail-strip"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 10))
        let loaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "loaded"), object: strip)
        XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 20), .completed)
        XCTAssertEqual(strip.frame.height, 30, accuracy: 1)
        let screenshot = strip.screenshot()
        let bitmap = try XCTUnwrap(UIImage(data: screenshot.pngRepresentation)?.cgImage)
        var pixels = Data(count: bitmap.width * bitmap.height * 4)
        let bluePixels = try pixels.withUnsafeMutableBytes { buffer -> Int in
            let context = try XCTUnwrap(CGContext(data: buffer.baseAddress, width: bitmap.width, height: bitmap.height,
                bitsPerComponent: 8, bytesPerRow: bitmap.width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(bitmap, in: CGRect(x: 0, y: 0, width: CGFloat(bitmap.width), height: CGFloat(bitmap.height)))
            let bytes = buffer.bindMemory(to: UInt8.self)
            return stride(from: 0, to: bytes.count, by: 4).filter { index in
                let r = Int(bytes[index]), g = Int(bytes[index + 1]), b = Int(bytes[index + 2])
                return b > 150 && b - r > 40 && b - g > 20
            }.count
        }
        XCTAssertGreaterThan(bluePixels, 100, "The real selected favicon SVG must paint its blue gradient in the thumbnail strip")
        attachScreenshot(name: "Web search original SVG thumbnail loaded and painted")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testMediaFullscreenHeaderMetadataAndActions() {
        let cases: [(key: String, title: String, subtitle: String?, more: Bool)] = [
            ("image", "golden-gate-sunset.jpg", "JPEG · 2.3 MB", true),
            ("recording", "voice-memo-2026-03-10.webm", "0:42 · Voxtral Mini", true),
            ("videos-video", "Understanding Svelte 5 Runes — Complete Tutorial", nil, true)
        ]
        for item in cases {
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web",
                                   "--embed-registry-key", item.key,
                                   "--embed-surface", "fullscreen"]
            app.launch()
            XCTAssertTrue(app.descendants(matching: .any)["dev-embed-canonical-fullscreen"]
                .waitForExistence(timeout: 8))
            let title = app.descendants(matching: .any)["embed-header-title"].firstMatch
            XCTAssertTrue(title.waitForExistence(timeout: 5))
            XCTAssertEqual(title.label, item.title)
            if let subtitle = item.subtitle {
                XCTAssertEqual(app.descendants(matching: .any)["embed-header-subtitle"].firstMatch.label,
                               subtitle)
            }
            XCTAssertEqual(app.buttons["embed-more-button"].exists, item.more)
            // Web hides Share for images without an original and for recordings.
            if item.key == "videos-video" {
                XCTAssertTrue(app.embedAction("embed-share-button").waitForExistence(timeout: 3),
                              "Video fullscreen offers Share embed in More")
            }
            attachScreenshot(name: "Media fullscreen header|\(item.key)")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testVideosSearchFullscreenUsesThreePreviewCards() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "videos",
                               "--embed-registry-key", "app:videos:search",
                               "--embed-surface", "fullscreen"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["videos-search-fullscreen-results"]
            .waitForExistence(timeout: 8))
        for index in 1...3 {
            let card = app.descendants(matching: .any)["videos-search-result-preview-videos-search-result-\(index)"].firstMatch
            if !card.waitForExistence(timeout: 2) { app.swipeUp() }
            XCTAssertTrue(card.waitForExistence(timeout: 5))
            XCTAssertEqual(card.frame.width, 320, accuracy: 1)
            XCTAssertEqual(card.frame.height, 200, accuracy: 1)
        }
        let thirdCard = app.descendants(matching: .any)["videos-search-result-preview-videos-search-result-3"].firstMatch
        XCTAssertEqual(thirdCard.value as? String, "Building a Full App with SvelteKit 2")
        attachScreenshot(name: "Videos search three fullscreen cards")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence,chats.layout.responsive-history
    func testCanonicalRegistryKeysRenderWideFullscreen() throws {
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        captureCanonicalRegistryKeys(try selectedCanonicalRegistryKeys(),
                                     surfaces: ["fullscreen"],
                                     viewportLabel: "ipad-landscape-light-ltr")
    }

    private func selectedCanonicalRegistryKeys() throws -> [String] {
        XCTAssertEqual(canonicalRegistryKeys.count, 88, "The canonical native evidence inventory must track all generated registry keys.")
        let environment = ProcessInfo.processInfo.environment
        guard let requested = environment["EMBED_REGISTRY_KEYS"] ?? environment["EMBED_REGISTRY_KEY"] else {
            return canonicalRegistryKeys
        }
        let keys = requested.split(separator: ",", omittingEmptySubsequences: false)
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
        let unknown = keys.filter { !canonicalRegistryKeys.contains($0) }
        guard unknown.isEmpty else {
            XCTFail("Unknown EMBED_REGISTRY_KEYS: \(unknown.joined(separator: ","))")
            throw NSError(domain: "EmbedRegistryCapture", code: 1)
        }
        return keys
    }

    private func captureCanonicalRegistryKeys(
        _ keys: [String],
        surfaces: [String] = ["preview", "fullscreen"],
        viewportLabel: String = "iphone-light-ltr"
    ) {

        for key in keys {
            for surface in surfaces {
                let app = XCUIApplication()
                app.launchArguments = [
                    "--dev-preview", "embeds",
                    "--dev-preview-app", "web",
                    "--dev-preview-theme", "light",
                    "--embed-registry-key", key,
                    "--embed-surface", surface
                ]
                app.launchEnvironment["DEV_PREVIEW"] = "embeds"
                app.launchEnvironment["DEV_PREVIEW_APP"] = "web"
                app.launchEnvironment["DEV_PREVIEW_THEME"] = "light"
                app.launch()

                let identifier = "dev-embed-canonical-\(surface)"
                let canonical = app.descendants(matching: .any)[identifier]
                guard canonical.waitForExistence(timeout: 8) else {
                    XCTFail("Missing canonical \(surface) for \(key)")
                    attachScreenshot(name: "Embed parity missing|\(key)|\(surface)|\(viewportLabel)")
                    app.terminate()
                    continue
                }
                XCTAssertEqual(canonical.value as? String, "\(key)|default")
                XCTAssertFalse(app.descendants(matching: .any)["dev-embed-registry-missing"].exists, "Missing native fixture for \(key)")

                if key == "docs-doc" {
                    let canvas = app.descendants(matching: .any)["docs-document-\(surface)"]
                    if canvas.waitForExistence(timeout: 8) {
                        let painted = XCTNSPredicateExpectation(
                            predicate: NSPredicate(format: "value BEGINSWITH %@", "ready:"), object: canvas
                        )
                        XCTAssertEqual(XCTWaiter.wait(for: [painted], timeout: 12), .completed,
                                       "Document canvas did not finish painting for \(surface)")
                    } else {
                        XCTFail("Document canvas was absent for \(surface)")
                    }
                }

                if surface == "fullscreen" {
                    assertFullscreenSettled(app: app, key: key)
                } else {
                    let isAudioCard = ["app:audio:generate", "app:audio:speak", "recording"].contains(key)
                    let preview = key == "focus-mode-activation"
                        ? app.descendants(matching: .any)["focus-mode-bar"].firstMatch
                        : isAudioCard
                            ? app.descendants(matching: .any)["embed-preview-card"].firstMatch
                            : app.buttons["embed-preview"].firstMatch
                    if preview.waitForExistence(timeout: 3) {
                        let frame = preview.frame
                        let expectedWidth: CGFloat = key == "focus-mode-activation" ? 326 : 300
                        let expectedHeight: CGFloat = key == "focus-mode-activation" ? 61 : 200
                        XCTAssertEqual(frame.width, expectedWidth, accuracy: 1,
                                       "Preview width drift for \(key)")
                        XCTAssertEqual(frame.height, expectedHeight, accuracy: 1,
                                       "Preview height drift for \(key)")
                        let geometry = """
                        {"key":"\(key)","surface":"preview","viewportWidth":\(app.frame.width),"viewportHeight":\(app.frame.height),"x":\(frame.minX),"y":\(frame.minY),"width":\(frame.width),"height":\(frame.height)}
                        """
                        let attachment = XCTAttachment(string: geometry)
                        attachment.name = "Embed geometry|\(key)|preview|\(viewportLabel)"
                        attachment.lifetime = .keepAlways
                        add(attachment)
                    } else {
                        XCTFail("Missing measurable preview card for \(key)")
                    }
                }

                XCTAssertFalse(
                    app.staticTexts.matching(NSPredicate(format: "label == %@", key)).firstMatch.exists,
                    "\(key) rendered the generic raw-data fallback in \(surface)"
                )
                XCTAssertFalse(app.tables.firstMatch.exists, "\(key) rendered default List/table chrome")
                attachScreenshot(name: "Embed parity|\(key)|\(surface)|\(viewportLabel)")
                app.terminate()
            }
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testEventSearchFullscreenPresentationReachesReady() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "web",
            "--embed-registry-key", "app:events:search", "--embed-surface", "fullscreen"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "web"
        app.launch()

        let canonical = app.descendants(matching: .any)["dev-embed-canonical-fullscreen"]
        XCTAssertTrue(canonical.waitForExistence(timeout: 8))
        XCTAssertEqual(canonical.value as? String, "app:events:search|default")
        assertFullscreenSettled(app: app, key: "app:events:search")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence,chats.layout.responsive-history
    func testTravelFullscreenCanonicalDetailsNarrow() throws {
        try assertTravelFullscreenDetails(wide: false)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence,chats.layout.responsive-history
    func testTravelFullscreenCanonicalDetailsWide() throws {
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        try assertTravelFullscreenDetails(wide: true)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.layout.responsive-history
    func testTravelConnectionCopyAndCalendarActionsNarrow() throws {
        try assertTravelConnectionActions(wide: false)
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.layout.responsive-history
    func testTravelConnectionCopyAndCalendarActionsWide() throws {
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        try assertTravelConnectionActions(wide: true)
    }

    private func assertTravelConnectionActions(wide: Bool) throws {
        XCUIDevice.shared.orientation = wide ? .landscapeLeft : .portrait
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "travel",
                               "--embed-registry-key", "travel-connection", "--embed-surface", "fullscreen",
                               "--ui-test-embed-presentation",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        try settleTravelOrientation(app: app, wide: wide)
        assertFullscreenSettled(app: app, key: "travel-connection")
        let presentation = app.descendants(matching: .any)["embed-presentation-state"].firstMatch
        XCTAssertTrue(presentation.waitForExistence(timeout: 5))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "ready"), object: presentation)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
        // Copy + calendar overflow at both widths under the production policy.
        XCTAssertTrue(app.buttons["embed-more-button"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["embed-copy-button"].exists, "Copy lives in More, not inline in the bar")
        try openTravelMoreIfPresent(app: app)
        let copy = app.embedAction("embed-copy-button")
        XCTAssertTrue(copy.waitForExistence(timeout: 3))
        XCTAssertTrue(copy.isHittable)
        copy.tap()
        let feedback = app.staticTexts["Copied to clipboard"]
        XCTAssertTrue(feedback.waitForExistence(timeout: 3))
        // The feedback dismisses itself; querying its dismiss button races with that.
        let feedbackGone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: feedback)
        XCTAssertEqual(XCTWaiter.wait(for: [feedbackGone], timeout: 10), .completed,
                       "Copy feedback must clear before operating the header underneath")
        try openTravelMoreIfPresent(app: app)
        let calendar = app.buttons["embed-calendar-button"]
        XCTAssertTrue(calendar.waitForExistence(timeout: 3))
        XCTAssertTrue(calendar.isHittable)
        attachScreenshot(name: "Travel connection copy and calendar responsive actions")
        calendar.tap()
        assertSystemCalendarEditor(app: app, titleContaining: "London Heathrow",
                                   screenshot: "Travel connection native calendar event editor")
    }

    /// The calendar action presents EventKit's editor prefilled with the embed's
    /// event; the test cancels it so nothing is saved to the simulator calendar.
    private func assertSystemCalendarEditor(app: XCUIApplication, titleContaining title: String, screenshot: String) {
        let editor = app.descendants(matching: .any)["native-embed-calendar-editor"].firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 8), "The action must present the system calendar event editor")
        XCTAssertTrue(app.frame.intersects(editor.frame))
        let titleField = app.textFields.matching(NSPredicate(format: "value CONTAINS %@", title)).firstMatch
        XCTAssertTrue(titleField.waitForExistence(timeout: 5), "The editor must be prefilled with the embed's event title")
        let cancel = app.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        XCTAssertTrue(cancel.isHittable, "The system editor must stay dismissible")
        attachScreenshot(name: screenshot)
        cancel.tap()
        // EventKit may confirm discarding the unsaved editor on some OS versions.
        let discard = app.buttons["Discard Changes"].firstMatch
        if discard.waitForExistence(timeout: 1) { discard.tap() }
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5))
    }

    private func assertTravelFullscreenDetails(wide: Bool) throws {
        for key in ["travel-connection", "travel-stay"] {
            XCUIDevice.shared.orientation = wide ? .landscapeLeft : .portrait
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "travel",
                                   "--embed-registry-key", key, "--embed-surface", "fullscreen",
                                   "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
            app.launchEnvironment["DEV_PREVIEW"] = "embeds"
            app.launchEnvironment["DEV_PREVIEW_APP"] = "travel"
            app.launch()
            try settleTravelOrientation(app: app, wide: wide)
            assertFullscreenSettled(app: app, key: key)
            if key == "travel-connection" {
                let fare = app.staticTexts["connection-fare-summary"]
                XCTAssertTrue(fare.waitForExistence(timeout: 3))
                XCTAssertEqual(fare.label, "EUR 189")
                let times = app.staticTexts.matching(identifier: "connection-segment-time")
                XCTAssertEqual(times.count, 2)
                XCTAssertEqual(times.element(boundBy: 0).label, "08:30 AM")
                XCTAssertEqual(times.element(boundBy: 1).label, "10:00 AM")
                revealTravelDetail(fare, app: app)
                XCTAssertTrue(fare.isHittable)
                revealTravelDetail(times.element(boundBy: 1), app: app)
                XCTAssertTrue(times.element(boundBy: 1).isHittable)
            } else {
                let name = app.staticTexts["stay-name"]
                XCTAssertTrue(name.waitForExistence(timeout: 3))
                XCTAssertEqual(name.label, "Hotel Maximilian")
                XCTAssertTrue(app.staticTexts["Search stays"].exists)
                let price = app.staticTexts["stay-price-per-night"]
                revealTravelDetail(price, app: app)
                XCTAssertEqual(price.label, "EUR 129")
                XCTAssertTrue(price.isHittable)
                XCTAssertEqual(app.staticTexts["stay-total-price"].label, "EUR 387 total")
            }
            attachScreenshot(name: "Travel details|\(key)|\(wide ? "wide" : "narrow")")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testTravelStayPreviewShowsStarsAndPropertyFooter() throws {
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "travel",
                               "--embed-registry-key", "travel-stay", "--embed-surface", "preview"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "travel"
        app.launch()
        try settleTravelOrientation(app: app, wide: false)
        XCTAssertTrue(app.descendants(matching: .any)["dev-embed-canonical-preview"].waitForExistence(timeout: 8))
        let preview = app.buttons["embed-preview"].firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 3))
        let stars = app.staticTexts["stay-preview-stars"]
        XCTAssertTrue(stars.waitForExistence(timeout: 3))
        XCTAssertEqual(stars.label, "★★★★")
        XCTAssertTrue(stars.isHittable)
        XCTAssertGreaterThan(stars.frame.width, 60, "All four star glyphs must retain their visible width")
        XCTAssertGreaterThanOrEqual(stars.frame.minY, preview.frame.minY + 52 - 1,
                                    "Stars belong below the 52pt identity header")
        XCTAssertLessThanOrEqual(stars.frame.maxY, preview.frame.maxY,
                                 "The four stars must sit fully inside the card (no footer anymore)")
        XCTAssertEqual(app.staticTexts["embed-basic-info-title"].label, "Hotel Maximilian")
        XCTAssertEqual(preview.frame.width, 300, accuracy: 1)
        XCTAssertEqual(preview.frame.height, 200, accuracy: 1)
        attachScreenshot(name: "Travel stay image stars and property footer")
    }

    private func settleTravelOrientation(app: XCUIApplication, wide: Bool) throws {
        XCUIDevice.shared.orientation = wide ? .landscapeLeft : .portrait
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            wide ? app.frame.width > app.frame.height : app.frame.width < app.frame.height
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 8), .completed,
                       "Travel must render in the requested viewport before checking visibility")
        XCTAssertEqual(app.frame.width > app.frame.height, wide)
    }

    private func openTravelMoreIfPresent(app: XCUIApplication) throws {
        let more = app.buttons["embed-more-button"].firstMatch
        guard more.exists else { return }
        XCTAssertTrue(more.isHittable)
        if more.value as? String != "expanded" {
            let before = XCTAttachment(string: app.debugDescription)
            before.name = "Travel More actual AX tree before tap"
            before.lifetime = .keepAlways; add(before)
            attachScreenshot(name: "Travel More rendered target before tap")
            more.tap()
            let after = XCTAttachment(string: app.debugDescription)
            after.name = "Travel More actual AX tree after tap"
            after.lifetime = .keepAlways; add(after)
            attachScreenshot(name: "Travel More rendered state after tap")
        }
        let expanded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            // Read-only check: embedAction may tap More and close the menu again.
            more.value as? String == "expanded" && app.buttons["embed-copy-button"].firstMatch.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [expanded], timeout: 3), .completed)
    }

    private func revealTravelDetail(_ element: XCUIElement, app: XCUIApplication) {
        let scroll = app.scrollViews["embed-fullscreen-scroll"].firstMatch
        let composer = app.descendants(matching: .any)["embed-followup-composer"].firstMatch
        for _ in 0..<4 {
            // The sticky follow-up composer covers the bottom of the scroll view.
            if element.isHittable && !(composer.exists && element.frame.maxY > composer.frame.minY) { return }
            XCTAssertTrue(scroll.exists, "Fullscreen details must remain in the real product scroll view")
            // Drag over the detail card at the left, avoiding the interactive map,
            // and start above the composer, which the scroll view runs under.
            let start = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.6))
            let end = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.1))
            start.press(forDuration: 0.05, thenDragTo: end)
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testTravelConnectionPreviewShowsCompactRouteAndTimes() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "travel",
            "--embed-registry-key", "travel-connection", "--embed-surface", "preview"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "travel"
        app.launch()

        let preview = app.descendants(matching: .any)["dev-embed-canonical-preview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["connection-time"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["connection-route"].exists)
        XCTAssertEqual(app.staticTexts["embed-basic-info-title"].label, "MUC → LHR")
        attachScreenshot(name: "Travel connection compact route and times")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testAllEmbedPreviewAppsRenderProductChrome() throws {
        let app = launchAllAppsGallery()
        for appSlug in appSlugs {
            switchGalleryApp(app, to: appSlug)

            let gallery = app.descendants(matching: .any)["dev-embed-preview-gallery"]
            XCTAssertTrue(gallery.waitForExistence(timeout: 8), "\(appSlug) gallery did not load")

            let skillSection = app.descendants(matching: .any)
                .matching(NSPredicate(format: "identifier BEGINSWITH %@", "dev-preview-skill-"))
                .firstMatch
            XCTAssertTrue(skillSection.waitForExistence(timeout: 5), "\(appSlug) has no visible skill section")
            XCTAssertFalse(app.tables.firstMatch.exists, "Embed product UI must not render default List/table chrome")

            attachScreenshot(name: "Embed gallery \(appSlug)")
        }
    }

    /// One launch for a whole app loop: the simulator on CI is too slow to relaunch per app.
    private func launchAllAppsGallery() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "all"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "all"
        app.launch()
        return app
    }

    private func switchGalleryApp(_ app: XCUIApplication, to slug: String) {
        let button = app.buttons["dev-embed-app-switch-\(slug)"]
        XCTAssertTrue(button.waitForExistence(timeout: 8), "\(slug) app switcher button missing")
        // The switcher is a wrapping grid above the gallery scroll view, so every
        // button has an on-screen frame; no swiping is needed.
        XCTAssertTrue(app.windows.firstMatch.frame.intersects(button.frame),
            "\(slug) app switcher button must be on screen")
        button.tap()
    }

    // contract-test: direct surface=gui.apple assertions=code-run.surface-parity
    func testCodePreviewProcessingAndErrorMatchPersistedStatus() {
        for (variant, expectedIdentifier, unexpectedIdentifier) in [
            ("processing", "code-embed-processing", "code-embed-empty"),
            ("error", "code-embed-empty", "code-embed-processing")
        ] {
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "code",
                "--embed-registry-key", "code-code", "--embed-surface", "preview", "--embed-variant", variant]
            app.launch()
            let preview = app.descendants(matching: .any)[expectedIdentifier].firstMatch
            XCTAssertTrue(preview.waitForExistence(timeout: 8), "Code \(variant) preview did not reflect its saved status")
            XCTAssertFalse(app.descendants(matching: .any)[unexpectedIdentifier].exists)
            XCTAssertFalse(app.descendants(matching: .any)["code-embed-source-preview"].exists,
                "An empty record must never manufacture source")
            attachScreenshot(name: "Code \(variant) preview status")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.surface-parity
    func testShortCodeLinesStartAtLeadingGutterInBothThemes() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "code",
                "--embed-registry-key", "code-code", "--embed-surface", "fullscreen",
                "--embed-variant", "longCode", "--dev-preview-theme", theme]
            app.launch()
            let panel = app.descendants(matching: .any)["code-source-panel"].firstMatch
            XCTAssertTrue(panel.waitForExistence(timeout: 8))
            let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
            let fullscreen = app.descendants(matching: .any)["embed-fullscreen-scroll"].firstMatch
            XCTAssertTrue(header.exists && fullscreen.exists)
            XCTAssertEqual(header.frame.minY, fullscreen.frame.minY, accuracy: 1,
                           "The CTA reserve belongs below the banner, not in a blank top strip")
            let firstLine = panel.textViews["code-readonly-source"].firstMatch
            XCTAssertTrue(firstLine.waitForExistence(timeout: 3))
            XCTAssertTrue(firstLine.label.hasPrefix("line_1 = \"content for line 1\""),
                          "The selectable source must retain the actual first line")
            // The fixture's widest line is 33 characters: narrower than the
            // phone source viewport. A horizontal ScrollView must not center it.
            XCTAssertLessThanOrEqual(firstLine.frame.minX, panel.frame.minX + 64)
            XCTAssertGreaterThanOrEqual(firstLine.frame.minX, panel.frame.minX + 40)
            let gutter = panel.staticTexts.matching(NSPredicate(format: "label == %@", "1")).firstMatch
            XCTAssertTrue(gutter.exists)
            XCTAssertLessThanOrEqual(gutter.frame.maxX, panel.frame.minX + 41)
            attachScreenshot(name: "Code leading gutter \(theme)")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,code-run.surface-parity
    func testCodeFullscreenNativeRangeOffersReadOnlyCopyWhileGutterStaysSeparate() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "code",
            "--embed-registry-key", "code-code", "--embed-surface", "fullscreen", "--embed-variant", "longCode"]
        app.launch()
        let source = app.textViews["code-readonly-source"].firstMatch
        XCTAssertTrue(source.waitForExistence(timeout: 8))
        XCTAssertTrue(source.label.hasPrefix("line_1 = \"content for line 1\""))
        let firstWord = source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 22, dy: 12))
        firstWord.press(forDuration: 1.2)
        let copy = app.buttons["code-readonly-source-copy-selection"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(copy.isHittable)
        XCTAssertFalse(app.buttons["message-selection-highlight"].exists)
        copy.tap()
        XCTAssertTrue(source.exists)
        let panel = app.descendants(matching: .any)["code-source-panel"].firstMatch
        XCTAssertTrue(panel.staticTexts.matching(NSPredicate(format: "label == %@", "1")).firstMatch.exists)
        attachScreenshot(name: "Native code range copy with separate gutter")
    }

    // contract-test: direct surface=gui.apple assertions=code-run.surface-parity
    func testFinishedIndexHTMLRendersSourceInPreviewAndFullscreen() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "code",
                               "--dev-code-hydrated-index"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "code"
        app.launch()

        let sourcePreview = app.descendants(matching: .any)["code-embed-source-preview"].firstMatch
        XCTAssertTrue(sourcePreview.waitForExistence(timeout: 8), "Finished index.html remained in the processing preview")
        XCTAssertFalse(app.descendants(matching: .any)["code-embed-processing"].exists)

        let previewButton = app.buttons
            .matching(identifier: "embed-preview")
            .containing(.any, identifier: "code-embed-source-preview")
            .firstMatch
        XCTAssertTrue(previewButton.waitForExistence(timeout: 3), "Finished source was not inside a tappable embed preview")
        previewButton.tap()
        let sourcePanel = app.descendants(matching: .any)["code-source-panel"].firstMatch
        XCTAssertTrue(
            sourcePanel.waitForExistence(timeout: 5),
            "Fullscreen did not receive the hydrated index.html source"
        )
        XCTAssertFalse(app.staticTexts["Processing"].exists)
        attachScreenshot(name: "Finished index.html preview and fullscreen")
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.surface-parity
    func testSavedCodeRunOutputAppearsInPreview() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "code",
            "--dev-code-run-output-preview"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "code"
        app.launch()

        let output = app.descendants(matching: .any)["code-run-output-preview"].firstMatch
        XCTAssertTrue(output.waitForExistence(timeout: 8), "Saved run output did not replace source in the preview")
        XCTAssertTrue(output.label.contains("Run complete"))
        attachScreenshot(name: "Saved code run output preview")
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.artifacts.chat-bound-versioned
    func testSavedCodeRunOutputReopensInFullscreenAndCanBeCopied() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "code",
            "--embed-registry-key", "code-code", "--embed-surface", "fullscreen",
            "--dev-code-run-output-preview"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "code"
        app.launch()

        let showOutput = app.buttons["embed-run-button"].firstMatch
        XCTAssertTrue(showOutput.waitForExistence(timeout: 8))
        showOutput.tap()
        let terminal = app.descendants(matching: .any)["code-run-terminal"].firstMatch
        XCTAssertTrue(terminal.waitForExistence(timeout: 5), "Saved output did not open in fullscreen")
        let savedText = app.descendants(matching: .any)
            .matching(identifier: "code-run-output-text")
            .matching(NSPredicate(format: "label CONTAINS %@", "Run complete"))
            .firstMatch
        XCTAssertTrue(savedText.waitForExistence(timeout: 3), "Saved output text was absent from the reopened terminal")
        let copy = app.buttons["code-run-copy-output"].firstMatch
        XCTAssertTrue(copy.isEnabled, "Saved output must remain copyable after reopening")
        copy.tap()
        attachScreenshot(name: "Reopened saved code output fullscreen")
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.surface-parity
    func testCodeFullscreenUsesSharedPIIRevealControl() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "code",
            "--embed-registry-key", "code-code", "--embed-surface", "fullscreen",
            "--dev-pii-embed-preview"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "code"
        app.launch()

        let toggle = app.buttons["embed-pii-toggle"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 8))
        XCTAssertEqual(toggle.value as? String, "false")
        let source = app.descendants(matching: .any)["code-source-panel"].firstMatch
        XCTAssertTrue(source.textViews.matching(NSPredicate(format: "label CONTAINS %@", "[HTML_NAME]")).firstMatch.exists)
        toggle.tap()
        XCTAssertEqual(toggle.value as? String, "true")
        XCTAssertTrue(source.textViews.matching(NSPredicate(format: "label CONTAINS %@", "OpenMates preview")).firstMatch.exists)
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.surface-parity
    func testOwnerPIIMappingFollowsSelectedEmbedAndFailsClosedDuringNavigation() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "code",
            "--dev-owner-pii-navigation-preview"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "code"
        app.launch()

        let source = app.descendants(matching: .any)["code-source-panel"].firstMatch
        XCTAssertTrue(source.waitForExistence(timeout: 8))
        XCTAssertTrue(source.textViews.containing(NSPredicate(format: "label CONTAINS %@", "Owner A")).firstMatch.waitForExistence(timeout: 3))

        app.embedAction("embed-next").tap()
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        XCTAssertTrue(waitForValue(header, containing: "preview-owner-pii-b", timeout: 5),
                      "Next did not select the second embed")
        XCTAssertTrue(source.textViews.containing(NSPredicate(format: "label CONTAINS %@", "[COUNTERPARTY_1]")).firstMatch.waitForExistence(timeout: 3))
        XCTAssertFalse(source.textViews.containing(NSPredicate(format: "label CONTAINS %@", "Owner A")).firstMatch.exists)

        app.buttons["dev-owner-pii-load-b"].tap()
        XCTAssertTrue(source.textViews.containing(NSPredicate(format: "label CONTAINS %@", "Owner B")).firstMatch.waitForExistence(timeout: 3))
        XCTAssertFalse(source.textViews.containing(NSPredicate(format: "label CONTAINS %@", "Owner A")).firstMatch.exists)
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.artifacts.chat-bound-versioned
    func testVersionedCodeEmbedFullscreenTimelineRendersAndRestores() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "code"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "code"
        app.launch()

        let gallery = app.descendants(matching: .any)["dev-embed-preview-gallery"]
        XCTAssertTrue(gallery.waitForExistence(timeout: 8), "Code embed gallery did not load")

        let timeline = app.descendants(matching: .any)["embed-version-timeline"]
        scrollUntilVisible(app: app, element: timeline)
        XCTAssertTrue(timeline.exists, "Versioned code embed timeline did not render")
        XCTAssertTrue(app.descendants(matching: .any)["embed-version-dot-1"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["embed-version-dot-3"].exists)

        app.descendants(matching: .any)["embed-version-dot-1"].tap()

        let historicalStatus = app.staticTexts
            .containing(NSPredicate(format: "label CONTAINS %@", "Viewing historical version v1"))
            .firstMatch
        XCTAssertTrue(historicalStatus.waitForExistence(timeout: 3))

        let restoreButton = app.descendants(matching: .any)["embed-version-restore-button"]
        XCTAssertTrue(restoreButton.exists)
        restoreButton.tap()

        let confirmRestore = app.buttons
            .containing(NSPredicate(format: "label CONTAINS %@", "Confirm restore v1"))
            .firstMatch
        XCTAssertTrue(confirmRestore.waitForExistence(timeout: 3))
        XCTAssertFalse(app.tables.firstMatch.exists, "Embed timeline must not render default List/table chrome")

        attachScreenshot(name: "Versioned code embed timeline")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testSheetsPreviewAndFullscreenUseSpreadsheetChrome() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "sheets"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "sheets"
        app.launch()

        XCTAssertTrue(
            app.descendants(matching: .any)["sheet-preview-table"].waitForExistence(timeout: 8),
            "Sheets preview must render spreadsheet cells instead of a generic table card."
        )
        attachScreenshot(name: "Sheets preview")

        app.descendants(matching: .any)["embed-preview"].firstMatch.tap()

        XCTAssertTrue(
            app.descendants(matching: .any)["sheet-fullscreen-table"].waitForExistence(timeout: 5),
            "Sheets fullscreen must preserve spreadsheet-specific content."
        )
        XCTAssertFalse(app.tables.firstMatch.exists, "Sheets embed must not render default List/table chrome")
        attachScreenshot(name: "Sheets fullscreen")
    }

    // contract-test: direct surface=gui.apple assertions=chats.surface.semantic-parity
    func testIPhoneSheetColumnHeadersStayAtContentTopAfterBodyScroll() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "sheets",
            "--embed-registry-key", "sheets-sheet", "--embed-surface", "fullscreen",
            "--embed-variant", "sticky-long", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let filter = app.descendants(matching: .any)["sheet-filter-toggle"].firstMatch
        XCTAssertTrue(filter.waitForExistence(timeout: 10)); XCTAssertTrue(filter.isHittable)
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        let sort = app.descendants(matching: .any)["sheet-sort-column-0"].firstMatch
        let initialTop = filter.frame.minY
        XCTAssertEqual(initialTop, header.frame.maxY, accuracy: 2)
        let initialHeaderTop = sort.frame.minY
        let firstRow = app.textViews.matching(NSPredicate(format: "value == %@", "Row 0")).firstMatch
        XCTAssertTrue(firstRow.isHittable)
        let body = app.descendants(matching: .any)["sheet-fullscreen-table"].firstMatch
        for _ in 0..<3 { body.swipeUp() }
        XCTAssertFalse(firstRow.isHittable, "The actual sheet rows must move, while the headers remain pinned")
        XCTAssertEqual(filter.frame.minY, initialTop, accuracy: 2)
        XCTAssertEqual(sort.frame.minY, initialHeaderTop, accuracy: 2)
        XCTAssertTrue(filter.isHittable); XCTAssertTrue(sort.isHittable)
        filter.tap()
        let input = app.textFields["sheet-filter-input-0"]
        XCTAssertTrue(input.waitForExistence(timeout: 5)); XCTAssertTrue(input.isHittable)
        attachScreenshot(name: "Sheet headers pinned at content top after significant scrolling")
    }

    // contract-test: direct surface=gui.apple assertions=code-run.surface-parity
    func testCodePreviewNullFilenameUsesMarkdownAndRealFilenameRemainsVisible() {
        for (variant, title) in [("markdown-absent-filename", "Markdown"), ("markdown-json-null", "Markdown"), ("markdown-string-null", "Markdown"),
                                 ("markdown-blank-filename", "Markdown"), ("markdown-real-filename", "null.md")] {
            let app = XCUIApplication()
            app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "code",
                "--embed-registry-key", "code-code", "--embed-surface", "preview", "--embed-variant", variant,
                "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
            app.launch()
            let renderedTitle = app.staticTexts[title].firstMatch
            XCTAssertTrue(renderedTitle.waitForExistence(timeout: 10)); XCTAssertTrue(renderedTitle.isHittable)
            XCTAssertFalse(app.staticTexts["null"].exists)
            attachScreenshot(name: "Code preview filename \(variant)")
            app.terminate()
        }
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testCanonicalSheetFullscreenUsesWebFixtureAndEdgeToEdgeTable() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "sheets",
                               "--embed-registry-key", "sheets-sheet", "--embed-surface", "fullscreen",
                               "--dev-preview-theme", "light", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let table = app.descendants(matching: .any)["sheet-fullscreen-table"].firstMatch
        XCTAssertTrue(table.waitForExistence(timeout: 10))
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        // UICollectionViewCell retains button traits but XCTest may expose it
        // as a Cell; identify the actual control independently of SDK type.
        let filter = app.descendants(matching: .any)["sheet-filter-toggle"].firstMatch
        if !header.exists || !filter.exists {
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Canonical sheet missing control accessibility hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
            attachScreenshot(name: "Canonical sheet missing control")
        }
        XCTAssertTrue(header.exists)
        XCTAssertTrue(filter.exists)
        XCTAssertTrue(filter.isHittable)
        XCTAssertEqual(app.staticTexts["embed-header-title"].label, "Team Directory")
        XCTAssertEqual(app.staticTexts["embed-header-subtitle"].label, "8 rows × 6 columns")
        XCTAssertEqual(table.frame.minX, app.frame.minX, accuracy: 1)
        XCTAssertEqual(table.frame.width, app.frame.width, accuracy: 1)
        // The column letters start at the fullscreen content viewport's top.
        XCTAssertEqual(filter.frame.minY, header.frame.maxY, accuracy: 2)
        XCTAssertEqual(filter.frame.minX, app.frame.minX, accuracy: 1)
        // Sheet values are selectable UITextViews, matching web cell selection.
        let firstValue = app.textViews.matching(NSPredicate(format: "value == %@", "Alice Johnson")).firstMatch
        let lastValue = app.textViews.matching(NSPredicate(format: "value == %@", "Henry Davis")).firstMatch
        if !firstValue.exists || !lastValue.exists {
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Canonical sheet cell accessibility hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
            attachScreenshot(name: "Canonical sheet cell accessibility")
        }
        XCTAssertTrue(firstValue.isHittable)
        XCTAssertTrue(lastValue.isHittable)
        XCTAssertFalse(app.tables.firstMatch.exists)
        attachScreenshot(name: "Canonical sheet fullscreen web fixture and table geometry")
    }

    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity
    func testWebSearchPreviewShowsResultThumbnailStrip() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "web"
        app.launch()

        let strip = app.descendants(matching: .any)["web-search-thumbnail-strip"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 8))
        // The strip and its thumbnails sit inside the preview card button (web: the strip is
        // part of the clickable card), so taps hit-test to the card and neither is hittable
        // on its own; prove a rendered, on-screen strip and thumbnail through their frames.
        let thumbnail = app.descendants(matching: .any)["web-search-thumbnail"].firstMatch
        XCTAssertTrue(thumbnail.waitForExistence(timeout: 8))
        let window = app.windows.firstMatch
        // Scroll toward the strip; scrolling away would let the lazy gallery drop it.
        // Overflowing thumbnails are clipped on the trailing side by design (web: overflow
        // hidden), and the strip's accessibility frame spans them, so check the vertical
        // row position and the leading edge rather than full containment.
        func stripRowIsOnScreen() -> Bool {
            let frame = strip.frame, bounds = window.frame
            return frame.minY >= bounds.minY && frame.maxY <= bounds.maxY && frame.minX >= bounds.minX
        }
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        for _ in 0..<12 where strip.exists && !stripRowIsOnScreen() {
            // Short drags so the strip is not overshot; content follows the finger.
            let step: CGFloat = strip.frame.minY < window.frame.minY + 80 ? 180 : -180
            middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: step)))
        }
        XCTAssertTrue(strip.exists, "Thumbnail strip left the gallery while scrolling into view")
        XCTAssertTrue(stripRowIsOnScreen(), "Thumbnail strip row must render on screen")
        XCTAssertGreaterThanOrEqual(strip.frame.height, 30, "Thumbnail strip must keep its 30pt row height")
        // Other gallery cards carry strips too, and cells whose image failed carry no
        // identifier, so later cells can sit in the clipped overflow. Require at least one
        // 40x30 thumbnail of an on-screen strip to render inside the window.
        let strips = app.descendants(matching: .any).matching(identifier: "web-search-thumbnail-strip").allElementsBoundByIndex
        let thumbnailFrames = strips
            .filter { $0.frame.minY >= window.frame.minY && $0.frame.maxY <= window.frame.maxY }
            .flatMap { $0.descendants(matching: .any).matching(identifier: "web-search-thumbnail").allElementsBoundByIndex.map(\.frame) }
        XCTAssertFalse(thumbnailFrames.isEmpty, "On-screen strip must contain a thumbnail cell")
        let visibleThumbnail = thumbnailFrames.first { window.frame.intersection($0).width >= 20 }
        XCTAssertNotNil(visibleThumbnail, "Thumbnail must render inside the window; window \(window.frame), cells \(thumbnailFrames)")
        if let visibleThumbnail {
            XCTAssertTrue(visibleThumbnail.width >= 40 && visibleThumbnail.height >= 30, "Thumbnail cell must render at 40x30, got \(visibleThumbnail)")
        }
        attachScreenshot(name: "Web search thumbnail preview")
    }

    // contract-test: supporting surface=gui.apple assertions=web-search.surface-parity
    func testYouTubeWebSearchResultUsesVideoCardAndPlayer() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--dev-preview", "embeds", "--dev-preview-app", "web",
            "--dev-youtube-search-route-preview"
        ]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "web"
        app.launch()

        let route = app.staticTexts["dev-embed-active-route"].firstMatch
        XCTAssertTrue(route.waitForExistence(timeout: 8))
        XCTAssertTrue(route.isHittable, "YouTube search result route did not become visible")
        XCTAssertTrue(route.label.contains("preview-web-search-youtube-1"))

        let videoCard = app.descendants(matching: .any)["youtube-video-preview"].firstMatch
        XCTAssertTrue(videoCard.exists, "YouTube search result must use a video preview")
        let resultCard = app.buttons["embed-preview-preview-web-search-youtube-result-1"].firstMatch
        XCTAssertTrue(resultCard.waitForExistence(timeout: 5))
        XCTAssertTrue(resultCard.isHittable, "YouTube result was not tappable in the parent fullscreen grid")
        resultCard.tap()
        XCTAssertTrue(waitForLabel(route, containing: "preview-web-search-youtube-result-1", timeout: 5))

        let play = app.buttons["youtube-video-play"].firstMatch
        scrollUntilHittable(app: app, element: play)
        XCTAssertTrue(play.isHittable, "YouTube player must require a visible play action")
        play.tap()
        XCTAssertTrue(app.descendants(matching: .any)["youtube-video-player"].firstMatch.waitForExistence(timeout: 5))
        attachScreenshot(name: "YouTube web search video player")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.rendering.assistant-document-convergence
    func testTaskWorkflowAndModelEmbedsUseSpecificNativeChrome() throws {
        let cases: [(appSlug: String, previewIdentifiers: [String], childFullscreenIdentifier: String)] = [
            ("tasks", ["task-create-embed-preview", "task-search-embed-preview", "task-embed-card"], "task-embed-fullscreen"),
            ("workflows", ["workflow-create-embed-preview", "workflow-search-embed-preview", "workflow-embed-card"], "workflow-embed-fullscreen"),
            ("models3d", ["models3d-search-preview", "models3d-result-card", "models3d-generate-preview"], "models3d-result-fullscreen")
        ]

        let app = launchAllAppsGallery()
        for testCase in cases {
            switchGalleryApp(app, to: testCase.appSlug)

            let gallery = app.descendants(matching: .any)["dev-embed-preview-gallery"]
            XCTAssertTrue(gallery.waitForExistence(timeout: 8), "\(testCase.appSlug) gallery did not load")

            for identifier in testCase.previewIdentifiers {
                let element = app.descendants(matching: .any)[identifier]
                scrollUntilVisible(app: app, element: element)
                XCTAssertTrue(element.exists, "\(testCase.appSlug) missing specific preview chrome: \(identifier)")
            }

            // The harness is an accessibility container whose centre lands on its inline
            // fullscreen, so scroll to its own leaf control instead of the container.
            let routeHarness = app.descendants(matching: .any)["dev-embed-fullscreen-route-harness"]
            let firstChildButton = app.buttons["dev-embed-route-open-first-child"]
            // Swipe flicks can skip the harness in the in-place gallery's shorter viewport;
            // the gallery's jump control scrolls to it deterministically.
            let jump = app.buttons["dev-embed-jump-route-harness"]
            XCTAssertTrue(jump.waitForExistence(timeout: 5), "\(testCase.appSlug) route harness jump missing")
            jump.tap()
            _ = firstChildButton.waitForExistence(timeout: 3)
            scrollUntilHittableInEitherDirection(app: app, element: firstChildButton)
            XCTAssertTrue(routeHarness.exists, "\(testCase.appSlug) fullscreen route harness did not render")
            XCTAssertTrue(firstChildButton.isHittable, "\(testCase.appSlug) has no visible parent-to-child fullscreen route")
            firstChildButton.tap()

            XCTAssertTrue(
                app.descendants(matching: .any)[testCase.childFullscreenIdentifier].waitForExistence(timeout: 5),
                "\(testCase.appSlug) child fullscreen did not render specific native chrome: \(testCase.childFullscreenIdentifier)"
            )
            XCTAssertFalse(app.tables.firstMatch.exists, "\(testCase.appSlug) embed product UI must not render default List/table chrome")
            attachScreenshot(name: "Embed specific chrome \(testCase.appSlug)")
        }
    }

    // contract-test: supporting surface=gui.apple assertions=code-run.artifacts.parent-child-navigation
    func testFullscreenParentChildRouteStackReturnsToParentBeforeClosing() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "web"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "web"
        app.launch()

        let gallery = app.descendants(matching: .any)["dev-embed-preview-gallery"]
        XCTAssertTrue(gallery.waitForExistence(timeout: 8), "Web embed gallery did not load")

        let routeHarness = app.descendants(matching: .any)["dev-embed-fullscreen-route-harness"]
        scrollUntilHittableInEitherDirection(app: app, element: routeHarness)
        XCTAssertTrue(routeHarness.isHittable, "Fullscreen route harness did not become visible")

        let routeLabel = app.staticTexts["dev-embed-active-route"]
        XCTAssertTrue(routeLabel.label.contains("preview-web-search-1"), "Parent fullscreen route was not active")

        let firstChildButton = app.buttons["dev-embed-route-open-first-child"]
        // The harness can be on screen while its opener is still below the fold.
        scrollUntilHittableInEitherDirection(app: app, element: firstChildButton)
        XCTAssertTrue(firstChildButton.isHittable, "First child route opener was not tappable")
        firstChildButton.tap()

        XCTAssertTrue(
            waitForLabel(routeLabel, containing: "preview-web-search-result-1", timeout: 5),
            "Opening a child from parent fullscreen did not make the child route active"
        )

        tapFirstHittableButton(app: app, identifier: "embed-minimize")
        XCTAssertTrue(
            waitForLabel(routeLabel, containing: "preview-web-search-1", timeout: 5),
            "Closing child fullscreen did not return to the parent fullscreen route"
        )
        XCTAssertTrue(
            app.buttons["embed-minimize"].firstMatch.waitForExistence(timeout: 3),
            "Returning from a child must re-present the reused parent container"
        )
        XCTAssertTrue(
            app.buttons.matching(identifier: "embed-minimize").allElementsBoundByIndex.contains(where: { $0.isHittable }),
            "The returned parent controls must remain interactive"
        )

        tapFirstHittableButton(app: app, identifier: "embed-minimize")
        XCTAssertTrue(
            waitForLabel(routeLabel, containing: "none", timeout: 5),
            "Closing parent fullscreen did not return to the non-fullscreen state"
        )
        XCTAssertTrue(app.buttons["dev-embed-route-reset"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.tables.firstMatch.exists, "Embed fullscreen route stack must not render default List/table chrome")

        attachScreenshot(name: "Fullscreen parent child route stack")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testModels3DChildCloseRestoresInteractiveParentSurface() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embeds", "--dev-preview-app", "models3d"]
        app.launchEnvironment["DEV_PREVIEW"] = "embeds"
        app.launchEnvironment["DEV_PREVIEW_APP"] = "models3d"
        app.launch()

        let routeHarness = app.descendants(matching: .any)["dev-embed-fullscreen-route-harness"]
        scrollUntilHittableInEitherDirection(app: app, element: routeHarness)
        XCTAssertTrue(routeHarness.isHittable, "3D model fullscreen route harness did not become visible")

        let routeLabel = app.staticTexts["dev-embed-active-route"]
        XCTAssertTrue(
            waitForLabel(routeLabel, containing: "preview-models3d-search-1", timeout: 5),
            "The 3D model parent fullscreen route was not active"
        )

        let firstChildButton = app.buttons["dev-embed-route-open-first-child"]
        XCTAssertTrue(firstChildButton.waitForExistence(timeout: 3))
        firstChildButton.tap()
        XCTAssertTrue(
            waitForLabel(routeLabel, containing: "preview-models3d-result-1", timeout: 5),
            "The 3D model child fullscreen route did not open"
        )

        // The gallery shows other inline fullscreens near the harness; close the child's own.
        tapFirstHittableButton(in: routeHarness, identifier: "embed-minimize")
        XCTAssertTrue(
            waitForLabel(routeLabel, containing: "preview-models3d-search-1", timeout: 5),
            "Closing the 3D model child did not restore its parent"
        )
        // The restored parent's bar can sit outside the viewport; bring it in first.
        scrollUntilHittableInEitherDirection(
            app: app, element: routeHarness.buttons.matching(identifier: "embed-minimize").firstMatch)
        XCTAssertTrue(
            routeHarness.buttons.matching(identifier: "embed-minimize").allElementsBoundByIndex.contains(where: { $0.isHittable }),
            "The restored 3D model parent fullscreen must remain interactive"
        )

        tapFirstHittableButton(in: routeHarness, identifier: "embed-minimize")
        let reset = app.buttons["dev-embed-route-reset"]
        XCTAssertTrue(reset.waitForExistence(timeout: 3))
        XCTAssertTrue(reset.isHittable, "Closing the parent must restore interaction to the underlying surface")
        reset.tap()
        XCTAssertTrue(
            waitForLabel(routeLabel, containing: "preview-models3d-search-1", timeout: 5),
            "The underlying surface remained unresponsive after closing 3D model fullscreen"
        )

        attachScreenshot(name: "3D model fullscreen dismissal remains interactive")
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity,chats.rendering.image-gestures
    func testNewsSearchCentersPreviewAndOpensRegularArticleCardsWithImages() {
        let app = XCUIApplication()
        app.launchArguments = ["--dev-preview", "embed-preview", "--dev-preview-variant", "news-search",
                               "--ui-test-embed-presentation"]
        app.launch()
        let query = app.staticTexts["news-search-query"]
        XCTAssertTrue(query.waitForExistence(timeout: 8))
        let provider = app.staticTexts["news-search-provider"]
        let details = app.descendants(matching: .any)["news-search-preview-details"].firstMatch
        XCTAssertTrue(provider.exists)
        XCTAssertGreaterThan(query.frame.minY, details.frame.minY + 20,
                             "The news details stack must be vertically centered below its thumbnail")
        XCTAssertLessThan(provider.frame.maxY, details.frame.maxY)
        attachScreenshot(name: "News search centered preview and search icon")
        let preview = app.buttons["embed-preview"].firstMatch
        XCTAssertTrue(preview.isHittable)
        preview.tap()
        let first = app.descendants(matching: .any)["embed-preview-preview-news-result-1"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 8))
        let articleButton = first.buttons["embed-preview"].firstMatch
        XCTAssertTrue(articleButton.waitForExistence(timeout: 3))
        XCTAssertEqual(first.frame.height, 200, accuracy: 1)
        XCTAssertEqual(first.frame.width, 320, accuracy: 1)
        let image = first.descendants(matching: .any)["news-preview-image"].firstMatch
        XCTAssertTrue(image.waitForExistence(timeout: 8))
        let loaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "loaded"), object: image)
        XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 15), .completed)
        XCTAssertEqual(image.frame.minX, first.frame.minX + 48, accuracy: 2)
        XCTAssertEqual(image.frame.maxX, first.frame.maxX - 48, accuracy: 2)
        let articleTitle = first.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "AI Advances Continue to Transform Software Development")).firstMatch
        XCTAssertTrue(articleTitle.waitForExistence(timeout: 3))
        XCTAssertLessThanOrEqual(image.frame.maxY, articleTitle.frame.minY + 1,
                                 "The inset image sits above the source line and title caption")
        XCTAssertTrue(articleButton.label.contains("AI Advances Continue to Transform Software Development"))
        XCTAssertTrue(articleButton.isHittable)
        attachScreenshot(name: "News fullscreen regular image article cards")
        articleButton.tap()
        XCTAssertTrue(app.descendants(matching: .any)["website-fullscreen-body"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["embed-header-title"].label.contains("AI Advances Continue to Transform Software Development"))
        attachScreenshot(name: "News article drill down")

        #if os(iOS)
        let leadImage = app.descendants(matching: .any)["website-fullscreen-image"].firstMatch
        XCTAssertTrue(leadImage.waitForExistence(timeout: 8))
        XCTAssertTrue(waitForValue(leadImage, containing: "100%", timeout: 5))
        let frame = leadImage.frame
        let titleFrame = app.staticTexts["embed-header-title"].frame
        leadImage.pinch(withScale: 2.2, velocity: 1.2)
        XCTAssertNotEqual(leadImage.value as? String, "100%")
        leadImage.swipeLeft()
        XCTAssertEqual(leadImage.frame, frame)
        XCTAssertEqual(app.staticTexts["embed-header-title"].frame, titleFrame)
        attachScreenshot(name: "News article image zoomed and panned")
        leadImage.doubleTap()
        XCTAssertTrue(waitForValue(leadImage, containing: "100%", timeout: 5))
        #endif
    }

    // contract-test: direct surface=gui.apple assertions=videos.transcript.surface-parity
    func testGroupedVideoTranscriptRendersPreviewAndFullscreenContent() throws {
        for surface in ["preview", "fullscreen"] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--dev-preview", "embeds",
                "--dev-preview-app", "videos",
                "--embed-registry-key", "app:videos:get_transcript",
                "--embed-surface", surface
            ]
            app.launchEnvironment["DEV_PREVIEW"] = "embeds"
            app.launchEnvironment["DEV_PREVIEW_APP"] = "videos"
            app.launchEnvironment["DEV_TRANSCRIPT_METADATA_RESPONSE"] = """
                {"title":"Resolved transcript metadata fixture","channel_name":"Resolved fixture channel"}
                """
            app.launch()

            if surface == "preview" {
                XCTAssertTrue(app.descendants(matching: .any)["video-transcript-preview"].waitForExistence(timeout: 8))
                XCTAssertTrue(
                    app.staticTexts["Get Transcript"].waitForExistence(timeout: 5),
                    "The preview footer must use the localized web skill catalog name."
                )
                let title = app.staticTexts["video-transcript-title"]
                XCTAssertTrue(
                    waitForLabel(title, containing: "Resolved transcript metadata fixture", timeout: 5),
                    "Preview must resolve the real video title from the source URL when the transcript result contains no metadata."
                )
                XCTAssertTrue(
                    waitForLabel(app.staticTexts["video-transcript-subtitle"], containing: "Resolved fixture channel", timeout: 5),
                    "Preview must resolve the channel through the privacy-preserving preview endpoint."
                )
            } else {
                XCTAssertTrue(
                    app.staticTexts.matching(NSPredicate(
                        format: "label CONTAINS %@", "Resolved transcript metadata fixture"
                    )).firstMatch.waitForExistence(timeout: 8),
                    "Fullscreen must preserve metadata resolved from the transcript source URL."
                )
                XCTAssertTrue(
                    app.staticTexts.matching(NSPredicate(
                        format: "label CONTAINS %@", "Resolved fixture channel"
                    )).firstMatch.waitForExistence(timeout: 8),
                    "Fullscreen must preserve the resolved channel metadata."
                )
                XCTAssertTrue(
                    app.buttons["video-transcript-video-preview"].waitForExistence(timeout: 8),
                    "Fullscreen must include the linked web-style video preview above the transcript."
                )
                XCTAssertTrue(
                    waitForLabel(app.staticTexts["video-transcript-fullscreen-metadata"], containing: "words", timeout: 5),
                    "Fullscreen must show the transcript word count above the content."
                )
                // Selectable transcript text (.textSelection) is exposed as a text view.
                let transcript = app.textViews["video-transcript-fullscreen-text"]
                XCTAssertTrue(transcript.waitForExistence(timeout: 8), "Grouped skill results must load the actual transcript in fullscreen.")
                XCTAssertTrue(transcript.label.contains("Grouped transcript fixture proof text"))
                XCTAssertFalse(app.descendants(matching: .any)["video-transcript-fullscreen-empty"].exists)
            }

            attachScreenshot(name: "Video transcript grouped result \(surface)")
            app.terminate()
        }
    }

    private func attachScreenshot(name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func scrollUntilVisible(app: XCUIApplication, element: XCUIElement) {
        for _ in 0..<8 where !element.exists {
            app.swipeUp()
        }
    }

    private func scrollUntilHittable(app: XCUIApplication, element: XCUIElement) {
        for _ in 0..<10 where !element.isHittable {
            app.swipeUp()
        }
    }

    /// The route harness sits in its skill's section; earlier preview checks may
    /// already have scrolled past it, so search downward first, then back up.
    private func scrollUntilHittableInEitherDirection(app: XCUIApplication, element: XCUIElement) {
        scrollUntilHittable(app: app, element: element)
        for _ in 0..<14 where !element.isHittable {
            app.swipeDown()
        }
    }

    private func waitForLabel(_ element: XCUIElement, containing expected: String, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.label.contains(expected) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        return element.label.contains(expected)
    }

    private func waitForValue(_ element: XCUIElement, containing expected: String, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if (element.value as? String)?.contains(expected) == true { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        return (element.value as? String)?.contains(expected) == true
    }

    private func assertFullscreenSettled(app: XCUIApplication, key: String) {
        let header = app.descendants(matching: .any)["embed-fullscreen-header"].firstMatch
        let close = app.buttons["embed-minimize"].firstMatch
        guard header.waitForExistence(timeout: 8) else {
            XCTFail("Fullscreen header missing for \(key)")
            return
        }
        guard close.waitForExistence(timeout: 3) else {
            XCTFail("Fullscreen close action missing for \(key)")
            return
        }

        let deadline = Date().addingTimeInterval(3)
        while Date() < deadline {
            let frame = header.frame
            if frame.width > 0,
               // The rendered banner reaches the top pixel; XCTest includes
               // up to 11pt of CTA/shadow inset in this grouped AX frame.
               frame.minY >= app.frame.minY - 1,
               frame.minY <= app.frame.minY + 12,
               close.isHittable {
                return
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        XCTFail("Fullscreen did not settle visibly for \(key): header frame \(header.frame)")
    }

    private func tapFirstHittableButton(app: XCUIApplication, identifier: String) {
        tapFirstHittableButton(in: app, identifier: identifier)
    }

    private func tapFirstHittableButton(in scope: XCUIElement, identifier: String) {
        let matches = scope.buttons.matching(identifier: identifier).allElementsBoundByIndex
        if let button = matches.first(where: { $0.isHittable }) {
            button.tap()
            return
        }
        XCTFail("No hittable button found for identifier \(identifier)")
    }

    /// Inspect rendered annotation pixels, independent of its AX label or model
    /// color. Nearby map tiles are pale; the shared dark green pin is #11672D.
    private func mapsGreenPixelCount(in image: UIImage) -> Int {
        guard let source = image.cgImage else { return 0 }
        let width = source.width
        let height = source.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        return pixels.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(data: bytes.baseAddress, width: width, height: height,
                bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
            else { return 0 }
            context.draw(source, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
            let rgba = bytes.bindMemory(to: UInt8.self)
            var count = 0
            for offset in stride(from: 0, to: rgba.count, by: 4) {
                let redMatches = abs(Int(rgba[offset]) - 17) <= 15
                let greenMatches = abs(Int(rgba[offset + 1]) - 103) <= 15
                let blueMatches = abs(Int(rgba[offset + 2]) - 45) <= 15
                if redMatches && greenMatches && blueMatches { count += 1 }
            }
            return count
        }
    }

}
