// WebShellRealStartUITests.swift
//
// The real-app start check (owner, 22 Dec 2026, after iPhone builds 126 and 127
// started blank): the unmodified Debug app is started from its Home Screen icon
// in the iOS simulator, and the time from the tap to a usable start screen (the
// composer can be tapped) is measured, twice: the first start of this install,
// then a normal second start. scripts/apple_real_app_start.sh runs it for a fresh
// install, for an update over the previous build with its saved files, and for
// the previous build itself (before numbers), against the web app served on the
// CI runner under the app's own host name (nothing reaches a real server).
// Elsewhere (ordinary UI lanes) it skips: it needs that runner-local web app.
//
// Spec: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.never-blank-start

import XCTest

@MainActor
final class WebShellRealStartUITests: XCTestCase {
    /// Composer accessible names: the start screen's "ask anything" placeholder button.
    private static let composer = NSPredicate(format:
        "label CONTAINS[c] 'ask anything' OR label CONTAINS[c] 'start a new chat' OR placeholderValue CONTAINS[c] 'ask anything'")
    /// How long a start may take before it counts as blank or stuck. Speed is judged
    /// separately against the script's limits (about 1 s for a normal start). On the
    /// GitHub simulator even Safari needs over 30 s to load the same site cold (run
    /// 51438736536), so 30 s could not tell a stuck start from a slow runner.
    private static let usableWithin: TimeInterval = 120

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.never-blank-start
    func testRealAppStartsUsableFromTheIcon() throws {
        let label = ProcessInfo.processInfo.environment["OPENMATES_REAL_START_LABEL"] ?? ""
        try XCTSkipIf(label.isEmpty, "Runs only in scripts/apple_real_app_start.sh, which serves the web app on the runner.")
        let app = XCUIApplication()
        app.terminate()
        let first = try startFromIcon(app, name: "\(label) first start")
        app.terminate()
        let second = try startFromIcon(app, name: "\(label) second start")
        app.terminate()
        let link = try openChatFromColdStart(app, name: "\(label) chat link")
        // The script reads this line from the test log.
        print("REAL_APP_START label=\(label) first_ms=\(first) second_ms=\(second) link_ms=\(link)")
    }

    /// A cold start straight into a chat, the way a notification tap opens one: the
    /// native route (openmates://chat/<id>) goes through the same `openFragment` as
    /// push taps. A public announcement chat works signed out.
    private func openChatFromColdStart(_ app: XCUIApplication, name: String) throws -> Int {
        let title = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] 'Code tools, daily inspirations'")).firstMatch
        let opened = Date()
        app.open(try XCTUnwrap(URL(string: "openmates://chat/announcements-introducing-openmates-v011")))
        let shown = title.waitForExistence(timeout: Self.usableWithin)
        let elapsed = Int(Date().timeIntervalSince(opened) * 1000)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(name): \(shown ? "\(elapsed) ms" : "chat not shown after \(Int(Self.usableWithin)) s")"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(shown, "\(name): the linked chat opens from a cold start, never an empty screen.")
        return elapsed
    }

    /// Taps the Home Screen icon and returns the milliseconds until the composer can be tapped.
    private func startFromIcon(_ app: XCUIApplication, name: String) throws -> Int {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCUIDevice.shared.press(.home)
        let icon = springboard.icons["OpenMates"].firstMatch
        // A newly installed app lands on the last Home Screen page.
        var pages = 0
        while !(icon.waitForExistence(timeout: 3) && icon.isHittable), pages < 3 {
            springboard.swipeLeft()
            pages += 1
        }
        guard icon.exists, icon.isHittable else {
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "\(name): no OpenMates icon on the Home Screen (app not installed?)"
            shot.lifetime = .keepAlways
            add(shot)
            throw NSError(domain: "WebShellRealStart", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "\(name): no OpenMates icon on the Home Screen"])
        }
        let composer = app.descendants(matching: .any).matching(Self.composer).firstMatch
        let tapped = Date()
        icon.tap()
        var usable = false
        var prompts = 0
        var seenMS: Int?
        let failureScreen = app.staticTexts["OpenMates didn't start"]
        while Date().timeIntervalSince(tapped) < Self.usableWithin {
            if composer.exists {
                if seenMS == nil { seenMS = Int(Date().timeIntervalSince(tapped) * 1000) }
                // Usable: on screen and not covered by the failure screen. isHittable is not
                // asked: during layout it fails the whole test instead of answering
                // (runs 51438736536 and 51451845435).
                let frame = composer.frame
                let window = app.windows.firstMatch.frame
                if !frame.isEmpty, window.contains(CGPoint(x: frame.midX, y: frame.midY)), !failureScreen.exists {
                    usable = true
                    break
                }
            }
            // A system permission prompt is part of a real first start: it is answered
            // like a person would and the time keeps running.
            let prompt = springboard.alerts.firstMatch
            if prompts < 3, prompt.exists, let button = prompt.buttons.allElementsBoundByIndex.last {
                prompts += 1
                button.tap()
            }
            // Each query snapshots the whole page's accessibility tree in the app. Asking
            // without a pause starved the app on the CI simulator (run 51451845435: about
            // 770,000 query log lines and a load average up to 739), so the start being
            // measured was slowed by the measuring. A quarter second is fine enough.
            Thread.sleep(forTimeInterval: 0.25)
        }
        if prompts > 0 { print("REAL_APP_START_PROMPTS name=\(name.replacingOccurrences(of: " ", with: "_")) count=\(prompts)") }
        let elapsed = Int(Date().timeIntervalSince(tapped) * 1000)
        // Composer present but not tappable (covered) reads differently from never drawn.
        print("REAL_APP_START_COMPOSER name=\(name.replacingOccurrences(of: " ", with: "_")) seen_ms=\(seenMS.map(String.init) ?? "never") usable=\(usable)")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(name): \(usable ? "\(elapsed) ms" : "not usable after \(Int(Self.usableWithin)) s")"
        shot.lifetime = .keepAlways
        add(shot)
        guard usable else {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "\(name): accessibility tree"
            tree.lifetime = .keepAlways
            add(tree)
            XCTFail("\(name): no usable start screen within \(Int(Self.usableWithin)) s (blank or stuck).")
            return elapsed
        }
        // Not shifted: the page and its composer sit inside the screen, edge to edge.
        let window = app.windows.firstMatch.frame
        let page = app.webViews.firstMatch.frame
        XCTAssertEqual(page.minX, window.minX, accuracy: 1, "\(name): the page is not moved sideways.")
        XCTAssertEqual(page.width, window.width, accuracy: 1, "\(name): the page fills the width.")
        let field = composer.frame
        XCTAssertGreaterThanOrEqual(field.minX, window.minX - 1, "\(name): the composer is on screen.")
        XCTAssertLessThanOrEqual(field.maxX, window.maxX + 1, "\(name): the composer is on screen.")
        return elapsed
    }
}
