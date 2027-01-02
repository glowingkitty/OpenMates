// Pure routing rules for the web interface: which native link opens which web
// app location. Kept free of UIKit so the unit tests run on every platform.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.push.tap-opens-chat, apple-web-interface.shell.offline-cached-start,
//   apple-web-interface.shell.device-app-shell, apple-web-interface.shell.never-raw-server-error

import Foundation
import WebKit

enum WebShellRoutes {
    enum Route: Equatable {
        case chat(chatID: String, embedID: String?)
        case page(URL)
        case runningChats
        case unsupported
    }

    /// URL errors that mean "no network", where the cached app should open.
    static let offlineErrorCodes: Set<Int> = [
        NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorTimedOut,
        NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorDNSLookupFailed,
        NSURLErrorDataNotAllowed, NSURLErrorInternationalRoamingOff
    ]

    /// The web app's hash route for a chat (`#chat-id=…`, optional `&embed-id=…`).
    static func chatFragment(chatID: String, embedID: String?) -> String {
        var fragment = "chat-id=" + encode(chatID)
        if let embedID, !embedID.isEmpty { fragment += "&embed-id=" + encode(embedID) }
        return fragment
    }

    /// How a tapped notification's route reaches the page in each app state.
    enum RouteDelivery: Equatable {
        /// Cold start: the page has not started loading; the route rides in the start URL.
        case startURL
        /// The page is loading (cold start already begun, or woken from the background
        /// after the page was discarded): wait for its "ready", then hand it over.
        case afterReady
        /// The page runs (app in front or resumed from the background): hand it over now.
        case now
    }

    static func routeDelivery(started: Bool, pageReady: Bool) -> RouteDelivery {
        guard started else { return .startURL }
        return pageReady ? .now : .afterReady
    }

    /// Hands `fragment` to the page's route queue (`openNativeRoute` in
    /// nativeAppShell.ts); an older page without it gets the hash set directly.
    static let openRouteScript = """
        if (typeof window.__openmatesOpenNativeRoute === "function") {
            window.__openmatesOpenNativeRoute("#" + fragment);
        } else {
            window.location.hash = fragment;
        }
        """

    /// The web app's hash route for a tapped notification: the chat, the exact
    /// message and, for a Workflow output, the same keys the server's own link
    /// carries (`workflow_chat_notification_service.message_url`), so the web
    /// app opens the chat at that message with its Workflow run context.
    static func notificationFragment(chatID: String, embedID: String?, messageID: String?,
                                     workflow: WorkflowCompletionRoute?) -> String {
        var fragment = chatFragment(chatID: chatID, embedID: embedID)
        if let messageID = messageID ?? workflow?.messageID, !messageID.isEmpty {
            fragment += "&message-id=" + encode(messageID)
        }
        if let workflow, let deliveryID = workflow.deliveryID, !deliveryID.isEmpty {
            fragment += "&delivery-id=" + encode(deliveryID) + "&workflow-id=" + encode(workflow.workflowID)
                + "&run-id=" + encode(workflow.runID) + "&workflow-tab=runs"
        }
        return fragment
    }

    /// Maps a link the system handed to the app onto the web interface.
    static func route(for url: URL, appOrigin: URL) -> Route {
        let scheme = url.scheme?.lowercased()
        if scheme == "https" {
            guard url.host()?.lowercased() == appOrigin.host()?.lowercased(), url.user == nil,
                  url.password == nil, url.port == nil else { return .unsupported }
            return .page(url)
        }
        if scheme == "openmates", url.host == "running-chats", url.path.isEmpty, url.query == nil,
           url.fragment == nil, url.user == nil, url.password == nil, url.port == nil {
            return .runningChats
        }
        guard scheme == "openmates", url.host?.lowercased() == "chat" else { return .unsupported }
        guard let chatID = url.pathComponents.last(where: { $0 != "/" }), !chatID.isEmpty else { return .unsupported }
        let embedID = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
            .first(where: { $0.name == "embed-id" || $0.name == "embed_id" })?.value
        return .chat(chatID: chatID, embedID: embedID)
    }

    /// Camera/microphone decision for a page asking to capture: granted only to
    /// the app's own https origin on the default port, denied to everyone else.
    static func mediaCaptureDecision(originProtocol: String, originHost: String, originPort: Int,
                                     isMainFrame: Bool, appHost: String) -> WKPermissionDecision {
        let trusted = isMainFrame && originProtocol.lowercased() == "https" && !appHost.isEmpty
            && originHost.lowercased() == appHost.lowercased() && originPort == 0
        return trusted ? .grant : .deny
    }

    /// The hosts listed under `WKAppBoundDomains` in the app's Info.plist.
    static var bundleAppBoundDomains: [String] {
        Bundle.main.object(forInfoDictionaryKey: "WKAppBoundDomains") as? [String] ?? []
    }

    /// Only an app-bound host can run the web app's service worker inside the
    /// app (WebKit's rule), so only there the shell limits navigation to those
    /// hosts. Other servers (self-hosted) load as before, without it.
    static func isAppBoundHost(_ host: String, boundDomains: [String]) -> Bool {
        let host = host.lowercased()
        return !host.isEmpty && boundDomains.contains { $0.lowercased() == host }
    }

    /// A server error page for the whole app (not an embedded frame) is never shown.
    static func isServerErrorPage(statusCode: Int, isMainFrame: Bool) -> Bool {
        isMainFrame && statusCode >= 500
    }

    /// Quiet retries while the server fails: 2 s, 5 s, 15 s, then every 30 s.
    static func serverRetryDelay(attempt: Int) -> Duration {
        let seconds = [2, 5, 15]
        return .seconds(attempt < seconds.count ? seconds[max(attempt, 0)] : 30)
    }

    private static func encode(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_.~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }
}
