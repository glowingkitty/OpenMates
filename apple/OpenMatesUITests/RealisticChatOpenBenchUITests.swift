// Realistic chat-open and scroll benchmark through the Rust core. The app
// launches over three encrypted chats seeded into the core's real cache
// (`--ui-test-realistic-chat-bench`, CoreUITestSeed): 100, 1,000 and 10,000
// messages mixing assistant answers, embed previews of all types with images,
// focus-mode activations, system lines, long markdown, code and tables. The
// test opens them from the sidebar by tapping their rows, in rounds, and the
// app times each open from the selection until the newest rows are on screen
// (ChatOpenTiming). The probe (`--ui-test-chat-open-probe`) also counts layout
// shifts on screen during two seconds after that (embed pop-in) and runs an
// in-app scroll pass over the 10,000-message chat timing every frame. The test
// does not query the app while an open or the scroll run is measured.
// Targets (owner, 30 Nov): median open under 1 s per size, no layout shift
// after the first readable frame, no scroll frame over 100 ms.
// No credentials, private chat IDs, or network-backed user data are used here.

import XCTest

@MainActor
final class RealisticChatOpenBenchUITests: XCTestCase {
    /// Sidebar titles and ids of the seeded chats, smallest first (CoreUITestRealisticChats).
    static let chats: [(title: String, id: String)] = [
        ("Kitchen renovation plan", "7c1e0000-0000-4000-8000-000000000100"),
        ("Trip to Japan research", "7c1e0000-0000-4000-8000-000000001000"),
        ("Startup launch notebook", "7c1e0000-0000-4000-8000-000000010000"),
    ]
    private let rounds = 5
    private let openTargetMilliseconds = 1_000
    private let frameStallMilliseconds = 100

    override func setUpWithError() throws {
        continueAfterFailure = true
        #if os(iOS)
        XCUIDevice.shared.orientation = .portrait
        #endif
    }

    // contract-test: supporting surface=gui.apple assertions=chat-navigation.open.local-first-coherent
    func testRealisticChatsOpenFromSidebarUnderOneSecondWithoutPopInAndScrollSmoothly() throws {
        try runBench(webCards: true)
    }

    /// The same run with the native Swift cards: the before/after baseline for
    /// the shared web card renderer (docs/architecture/apple/web-card-renderer.md).
    // contract-test: supporting surface=gui.apple assertions=chat-navigation.open.local-first-coherent
    func testRealisticChatsOpenWithNativeCardsBaseline() throws {
        try runBench(webCards: false)
    }

    private func runBench(webCards: Bool) throws {
        let label = webCards ? "web cards" : "native cards"
        let app = XCUIApplication()
        // The chat-navigation flag provides the offline fixture account.
        app.launchArguments = ["--ui-test-authenticated-chat-navigation", "--ui-test-realistic-chat-bench",
                               "--ui-test-chat-open-probe", "--web-cards", webCards ? "on" : "off"]
        app.launchEnvironment["UI_TEST_REALISTIC_CHAT_BENCH"] = "1"
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        let probe = app.descendants(matching: .any)["chat-open-probe"]
        XCTAssertTrue(probe.waitForExistence(timeout: 60), app.debugDescription)

        for _ in 0..<rounds {
            for chat in Self.chats {
                try openFromSidebar(chat.title, in: app)
                // No queries while the open and its shift watch are measured.
                Thread.sleep(forTimeInterval: 3.5)
            }
        }
        attach(XCUIScreen.main.screenshot(), name: "Realistic 10,000-message chat after open (\(label))")

        // The last open is the 10,000-message chat: scroll it in the app.
        app.buttons["chat-open-probe-scroll"].tap()
        Thread.sleep(forTimeInterval: 14)
        attach(XCUIScreen.main.screenshot(), name: "Realistic 10,000-message chat after scroll run (\(label))")

        let summary = probe.label
        let text = XCTAttachment(string: summary)
        text.name = "realistic-chat-open-bench-\(webCards ? "web" : "native")"
        text.lifetime = .keepAlways
        add(text)

        let opens = Self.opens(in: summary)
        var table: [String] = []
        for chat in Self.chats {
            let mine = opens.filter { $0.chatId == chat.id }
            XCTAssertEqual(mine.count, rounds, "\(chat.id) opened \(mine.count) of \(rounds) times: \(summary)")
            let values = mine.map(\.milliseconds).sorted()
            guard !values.isEmpty else { continue }
            let median = values[values.count / 2]
            table.append("\(chat.id) median=\(median) runs=\(mine.map(\.milliseconds)) first=\(mine[0].milliseconds)")
            XCTAssertLessThan(median, openTargetMilliseconds, "\(chat.id) median \(median) ms: \(summary)")
            for open in mine {
                XCTAssertEqual(open.shifts, 0,
                               "\(chat.id) shifted \(open.shifts) times (max \(open.maxShift) pt) after it was readable")
            }
        }
        let scroll = Self.scroll(in: summary)
        XCTAssertNotNil(scroll, "no scroll run: \(summary)")
        if let scroll {
            table.append("scroll \(scroll.raw)")
            XCTAssertEqual(scroll.over100, 0, "scroll frames over \(frameStallMilliseconds) ms: \(scroll.raw)")
        }
        // App start (process start to first window) and peak app memory, for the
        // before/after comparison; reported, not gated.
        for key in ["start", "mem"] {
            if let value = summary.split(separator: " ").first(where: { $0.hasPrefix("\(key)=") }) {
                table.append(String(value))
            }
        }
        let result = XCTAttachment(string: table.joined(separator: "\n"))
        result.name = "realistic-chat-open-table-\(webCards ? "web" : "native")"
        result.lifetime = .keepAlways
        add(result)
    }

    private func openFromSidebar(_ title: String, in app: XCUIApplication) throws {
        let panel = app.descendants(matching: .any)["chat-history-panel"]
        if !panel.exists {
            let toggle = app.buttons["sidebar-toggle"]
            XCTAssertTrue(toggle.waitForExistence(timeout: 10), app.debugDescription)
            toggle.tap()
            XCTAssertTrue(panel.waitForExistence(timeout: 10), app.debugDescription)
        }
        let row = app.staticTexts.matching(NSPredicate(format: "label == %@", title)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "missing sidebar row \(title)")
        row.tap()
    }

    private func attach(_ screenshot: XCUIScreenshot, name: String) {
        let shot = XCTAttachment(screenshot: screenshot)
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    struct Open { let chatId: String; let milliseconds: Int; let shifts: Int; let maxShift: Int }

    /// `opens=<id>:<ms>:<shifts>:<maxShift>,…` from the probe summary.
    static func opens(in summary: String) -> [Open] {
        guard let part = summary.split(separator: " ").first(where: { $0.hasPrefix("opens=") }) else { return [] }
        return part.dropFirst("opens=".count).split(separator: ",").compactMap { entry in
            let fields = entry.split(separator: ":")
            guard fields.count == 4, let ms = Int(fields[1]), let shifts = Int(fields[2]),
                  let maxShift = Int(fields[3]) else { return nil }
            return Open(chatId: String(fields[0]), milliseconds: ms, shifts: shifts, maxShift: maxShift)
        }
    }

    /// The first scroll run: `scroll=frames:N/fps:F/p95:P/worst:W/over50:A/over100:B`.
    static func scroll(in summary: String) -> (raw: String, over100: Int)? {
        guard let part = summary.split(separator: " ").first(where: { $0.hasPrefix("scroll=") }),
              let run = part.dropFirst("scroll=".count).split(separator: ",").first else { return nil }
        let over100 = run.split(separator: "/").first { $0.hasPrefix("over100:") }
            .flatMap { Int($0.dropFirst("over100:".count)) }
        return over100.map { (String(run), $0) }
    }
}
