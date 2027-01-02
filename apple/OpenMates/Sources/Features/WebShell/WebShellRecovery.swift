// The web interface never stays blank (owner crash report, TASK-6546 follow-up):
// iOS can end the web view's content process (memory pressure, for example
// while the system camera is open) or the page can hang or render nothing. The
// app then sees only its dark background. `WebShellController` reloads the web
// app from the device (app shell or kept start page) when that happens and asks
// this type what to restore and when to check.
//
// - The open chat: the last app URL's fragment (`#chat-id=...`) is reapplied.
// - The draft text: the web app saves it on blur and on page hide, so the
//   reloaded page reads it back itself.
// - A photo from the camera: kept natively until the page confirms it
//   (WebShellCameraBridge.swift).
// - Liveness: when the app becomes active, and every `probeInterval` while it
//   stays active, a tiny script must answer within `probeTimeout` and report a
//   page with content; otherwise the page is reloaded the same way.
//
// Diagnostics hold only reasons and counts, never URLs or fragments.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.content-process-recovery

#if os(iOS)
import Foundation

struct WebShellRecovery {
    enum Reason: String {
        case processEnded = "process_ended"
        case unresponsive
        case blank
    }

    static let probeInterval: Duration = .seconds(15)
    static let probeTimeout: Duration = .seconds(6)
    /// The page answers `true` when something is visible on it: text or an image. A
    /// page whose app crashed shows neither, only the dark background.
    static let probeScript = WebShellVisibleContent.script(minimumText: 1, minimumPictureArea: 16,
                                                           countsTransparent: true)

    private(set) var lastFragment: String?
    private(set) var recoveries = 0
    private(set) var pendingReport: Reason?

    /// Remembers the open route of the app page (same-document hash changes included).
    mutating func noteURL(_ url: URL?, appOrigin: URL) {
        guard let url, Self.sameOrigin(url, appOrigin) else { return }
        lastFragment = url.fragment
    }

    /// The URL to reload: the app origin plus the last open route.
    func restoreURL(appOrigin: URL) -> URL {
        guard let lastFragment, !lastFragment.isEmpty,
              var components = URLComponents(url: appOrigin, resolvingAgainstBaseURL: false) else { return appOrigin }
        components.fragment = lastFragment
        return components.url ?? appOrigin
    }

    /// Records a recovery and returns how long to wait before reloading: at once
    /// for the first ones, then up to 10 s so a page that ends every time does
    /// not spin, while the app never gives up.
    mutating func begin(_ reason: Reason) -> Duration {
        recoveries += 1
        pendingReport = reason
        let seconds = recoveries <= 2 ? 0 : min(10, 1 << min(recoveries - 2, 4))
        return .seconds(seconds)
    }

    /// The report for the reloaded page, once.
    mutating func takeReport() -> (reason: Reason, count: Int)? {
        guard let pendingReport else { return nil }
        self.pendingReport = nil
        return (pendingReport, recoveries)
    }

    static func sameOrigin(_ url: URL, _ origin: URL) -> Bool {
        url.scheme?.lowercased() == origin.scheme?.lowercased()
            && url.host()?.lowercased() == origin.host()?.lowercased()
            && url.port == origin.port
    }
}
#endif
