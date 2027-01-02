// The web interface never leaves a blank screen at launch (owner, 22 Dec,
// iPhone builds 126 and 127: the start screen picture went after 4 seconds and
// only the dark background stayed). Every start of the page is watched:
//
// - The page reports that it drew its start screen or the first chat
//   (`startScreenShown`, `chatVisible`). Only then does the launch cover (the
//   picture of the last start screen) go.
// - No report within `renderTimeout`: a small script checks whether the page
//   shows real content. If it does, the start counts as drawn. If not, the app
//   shows its native start failure screen (Reload, Reset cached app files,
//   Report issue) and sends one diagnostic report automatically. It keeps
//   checking every `lateDrawCheck`; when the page draws late the failure
//   screen goes by itself.
// - "Reset cached app files" deletes only the web app's kept program files
//   (service worker, its caches, the HTTP cache) plus the app's own kept start
//   document and picture. Website storage (IndexedDB, local storage, cookies)
//   holds the login, the keys and unsent messages and is never touched.
//
// The automatic report holds counts, flags and the server host only: no URL
// paths, fragments, page text or user data.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.never-blank-start

#if os(iOS)
import Foundation
import WebKit

/// Asks the page whether a person can see something on it. The page always holds
/// text for search engines, placed far off screen (`#seo-fallback` in app.html).
/// Counting that text made every loaded but white page look drawn: the start failure
/// screen went after seconds and white stayed for 50 s (CI run 51481734710).
enum WebShellVisibleContent {
    /// Answers `true` when enough text, or one picture, lies inside the visible page.
    nonisolated static func script(minimumText: Int, minimumPictureArea: Int, countsTransparent: Bool) -> String {
        """
        if (!document.body) return false;
        const seen = (el) => {
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return false;
          if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
          return !el.checkVisibility
            || el.checkVisibility({ visibilityProperty: true, opacityProperty: \(!countsTransparent) });
        };
        let text = 0;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const length = walker.currentNode.data.trim().length;
          if (length === 0 || !walker.currentNode.parentElement || !seen(walker.currentNode.parentElement)) continue;
          text += length;
          if (text >= \(minimumText)) return true;
        }
        return Array.from(document.querySelectorAll('img, svg, canvas, video')).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width * r.height >= \(minimumPictureArea) && seen(el);
        });
        """
    }
}

@MainActor
final class WebShellStartGuard: ObservableObject {
    /// How long a start may take before the page must show something.
    nonisolated static let renderTimeout: Duration = .seconds(8)
    /// After a failed start, how often the page is checked again for a late draw.
    nonisolated static let lateDrawCheck: Duration = .seconds(2)
    /// At most one automatic report in this time, however often the start fails.
    nonisolated static let reportInterval: TimeInterval = 6 * 3600
    /// The page counts as drawn when a person can see at least this much text, or a large picture.
    static let contentProbeScript = WebShellVisibleContent.script(minimumText: 20, minimumPictureArea: 20000,
                                                                  countsTransparent: false)

    /// The web app's kept program files. Never website storage: see the file header.
    nonisolated static let cachedAppFileTypes: Set<String> = [
        WKWebsiteDataTypeServiceWorkerRegistrations,
        WKWebsiteDataTypeFetchCache,
        WKWebsiteDataTypeDiskCache,
        WKWebsiteDataTypeMemoryCache,
        WKWebsiteDataTypeOfflineWebApplicationCache,
    ]

    enum State: Equatable {
        case starting
        case rendered
        case failed
    }

    @Published private(set) var state: State = .rendered
    private var watch: Task<Void, Never>?
    private var startedUptime = ProcessInfo.processInfo.systemUptime
    private let defaults: UserDefaults
    private let reportKey = "webShell.startFailureReportedAt"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var isFailed: Bool { state == .failed }

    /// A new start of the page: watch it until it draws. `probe` answers whether
    /// the page shows content; `onFailure` runs once when it does not.
    func begin(timeout: Duration = renderTimeout,
               lateCheck: Duration = lateDrawCheck,
               probe: @escaping @MainActor () async -> Bool,
               onFailure: @escaping @MainActor (_ elapsedMS: Int) -> Void) {
        watch?.cancel()
        state = .starting
        startedUptime = ProcessInfo.processInfo.systemUptime
        watch = Task { @MainActor [weak self] in
            try? await Task.sleep(for: timeout)
            guard let self, !Task.isCancelled, self.state == .starting else { return }
            if await probe() {
                guard self.state == .starting else { return }
                NativeDiagnostics.event("web_shell_start_drawn_unreported", category: "app_interface", flags: [:])
                self.pageRendered()
                return
            }
            guard !Task.isCancelled, self.state == .starting else { return }
            self.state = .failed
            onFailure(self.elapsedMS)
            // A slow start can still draw after the failure screen appeared without the
            // page reporting it (CI run 51451845435: ready after 84 s, screen stayed on
            // top). Keep checking, so the failure screen never covers a working page.
            while !Task.isCancelled, self.state == .failed {
                try? await Task.sleep(for: lateCheck)
                guard !Task.isCancelled, self.state == .failed else { return }
                if await probe(), self.state == .failed {
                    NativeDiagnostics.event("web_shell_start_drawn_late", category: "app_interface", flags: [:])
                    self.pageRendered()
                    return
                }
            }
        }
    }

    /// The page drew its start screen or a chat. Returns true the first time for this start.
    @discardableResult
    func pageRendered() -> Bool {
        watch?.cancel()
        watch = nil
        let first = state != .rendered
        state = .rendered
        return first
    }

    var elapsedMS: Int { Int((ProcessInfo.processInfo.systemUptime - startedUptime) * 1000) }

    /// True when no automatic report went out recently; records this one.
    func shouldSendAutomaticReport(now: Date = Date()) -> Bool {
        let last = defaults.double(forKey: reportKey)
        guard last == 0 || now.timeIntervalSince1970 - last >= Self.reportInterval else { return false }
        defaults.set(now.timeIntervalSince1970, forKey: reportKey)
        return true
    }

    /// The automatic report: what the start did, as flags and counts.
    static func reportPayload(state: [String: Any]) -> [String: Any] {
        var payload = IssueReportPayloadBuilder.makePayload(
            title: "Apple app: web interface did not draw its start screen",
            issueType: .bugReport,
            userFlow: "Opened the app",
            expectedBehaviour: "The start screen or the opened chat appears",
            actualBehaviour: "Nothing was drawn within \(Int(renderTimeout.components.seconds)) seconds",
            screenshotData: nil,
            consoleLogs: "",
            runtimeDebugState: state,
            actionHistory: "native:web_shell/start_failed"
        )
        payload["send_email_notification"] = false
        return payload
    }

    /// Sends the automatic report without an account (the web app holds the login).
    static func sendReport(state: [String: Any]) {
        let payload = reportPayload(state: state)
        Task { @MainActor in
            do {
                let data = try JSONSerialization.data(withJSONObject: payload)
                let response: IssueReportResponse = try await APIClient.shared.request(
                    .post, path: "/v1/settings/issues", serverProfile: ServerProfile.current(),
                    body: JSONRawBody(data: data))
                NativeDiagnostics.event("web_shell_start_failure_reported", category: "app_interface",
                                        flags: ["accepted": response.success])
            } catch {
                NativeDiagnostics.failure("web_shell_start_failure_report_failed", category: "app_interface",
                                          level: .warning, error: error)
            }
        }
    }

    /// Deletes the web app's kept program files, never its storage.
    static func resetCachedAppFiles(in store: WKWebsiteDataStore) async {
        await store.removeData(ofTypes: cachedAppFileTypes, modifiedSince: .distantPast)
    }
}
#endif
