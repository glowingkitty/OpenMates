// Physical-device real-use hang session (cabled iPad/iPhone via the Mac device
// queue only). Five minutes of ordinary use on the device's signed-in DEV
// account: switch chats from the sidebar, scroll transcripts and the chat list,
// type into the composer and clear it again, open a new chat and return. The
// app's display-link monitor records every main-thread frame gap; a gap of
// 250 ms or more is a hang (Apple's hang threshold). Taps use coordinates so
// the runner queries the accessibility tree only at the start and the end and
// does not add main-thread snapshot work during the measured session.
// Nothing is sent, so the account gains no messages; typed drafts are cleared.

import Foundation
import XCTest

@MainActor
final class PhysicalDeviceRealUseHangUITests: XCTestCase {
    private let sessionSeconds: TimeInterval = 300

    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    // contract-test: supporting surface=gui.apple assertions=chats.surface.semantic-parity
    func testFiveMinuteRealUseSessionHasNoHangAt250Milliseconds() throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("Physical-device proof: run through the Mac device queue on a cabled device")
        #else
        let app = RealAccountUITestSupport.launchApp(preferPasswordLogin: false,
            extraArguments: ["--ui-test-read-only-performance"])
        let probe = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ AND label CONTAINS %@ AND NOT label CONTAINS %@",
            "read-only-responsiveness-metrics", "server-kind=development", "account-hash=none;"
        )).firstMatch
        guard probe.waitForExistence(timeout: 45) else {
            attach(screenshot: "Device not signed in to DEV")
            throw XCTSkip("The device is not signed in to a DEV account; sign in first")
        }
        attach(text: fields(probe.label).filter { !$0.key.hasSuffix("hash") }.description, named: "Start metrics")
        attach(screenshot: "Session start")

        let window = app.windows.firstMatch.frame
        let regular = window.width >= 700
        // Normalized positions: the iPad keeps the sidebar open on the left;
        // a compact phone opens it from the header toggle.
        let rowX = regular ? 0.13 : 0.5
        let transcript = CGVector(dx: regular ? 0.62 : 0.5, dy: 0.5)
        let composer = CGVector(dx: regular ? 0.62 : 0.45, dy: 0.92)
        func point(_ x: Double, _ y: Double) -> XCUICoordinate {
            app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
        }
        func openSidebarIfCompact() {
            guard !regular else { return }
            point(0.06, 0.07).tap()
            usleep(700_000)
        }

        let start = Date()
        var round = 0
        while Date().timeIntervalSince(start) < sessionSeconds {
            // Open one of the first eight chats in the list.
            openSidebarIfCompact()
            point(rowX, 0.22 + Double(round % 8) * 0.07).tap()
            usleep(2_500_000)
            // Read the conversation: scroll up through history and back down.
            let middle = point(transcript.dx, transcript.dy)
            for _ in 0..<3 {
                middle.press(forDuration: 0.05, thenDragTo: point(transcript.dx, 0.85))
                usleep(400_000)
            }
            for _ in 0..<3 {
                middle.press(forDuration: 0.05, thenDragTo: point(transcript.dx, 0.15))
                usleep(400_000)
            }
            // Every other round: type into the composer, then clear it.
            if round % 2 == 0 {
                point(composer.dx, composer.dy).tap()
                usleep(1_200_000)
                let text = "Checking the plan for next week"
                app.typeText(text)
                usleep(500_000)
                app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count))
                usleep(500_000)
                // Dismiss the keyboard by tapping the transcript.
                point(transcript.dx, 0.3).tap()
                usleep(800_000)
            }
            // Every third round: scroll the chat list.
            if round % 3 == 0 {
                openSidebarIfCompact()
                point(rowX, 0.7).press(forDuration: 0.05, thenDragTo: point(rowX, 0.25))
                usleep(600_000)
                point(rowX, 0.25).press(forDuration: 0.05, thenDragTo: point(rowX, 0.75))
                usleep(600_000)
                if !regular { point(0.95, 0.5).tap(); usleep(500_000) }
            }
            round += 1
        }

        let end = fields(probe.label)
        attach(screenshot: "Session end")
        let summary = end.filter { !$0.key.hasSuffix("hash") }
        attach(text: summary.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: "\n"),
               named: "Session metrics after \(Int(sessionSeconds)) s, \(round) rounds")
        let hangCount = Int(end["session-hang-count"] ?? "") ?? -1
        XCTAssertGreaterThanOrEqual(hangCount, 0, "The metrics probe did not report a session hang count")
        XCTAssertEqual(hangCount, 0,
            "Main-thread hangs of 250 ms or more during real use: \(end["session-hangs-ms"] ?? "?") ms; worst frame \(end["session-worst-frame-ms"] ?? "?") ms")
        #endif
    }

    private func fields(_ label: String) -> [String: String] {
        Dictionary(label.split(separator: ";").compactMap { field in
            let pair = field.split(separator: "=", maxSplits: 1)
            guard pair.count == 2 else { return nil }
            return (String(pair[0]), String(pair[1]))
        }, uniquingKeysWith: { _, latest in latest })
    }

    private func attach(screenshot name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func attach(text: String, named name: String) {
        let note = XCTAttachment(string: text)
        note.name = name
        note.lifetime = .keepAlways
        add(note)
    }
}
