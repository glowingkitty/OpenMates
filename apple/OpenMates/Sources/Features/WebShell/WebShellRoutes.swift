// Pure routing rules for the web interface: which native link opens which web
// app location. Kept free of UIKit so the unit tests run on every platform.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.push.tap-opens-chat, apple-web-interface.shell.offline-cached-start

import Foundation
import WebKit

enum WebShellRoutes {
    enum Route: Equatable {
        case chat(chatID: String, embedID: String?)
        case page(URL)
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

    /// Maps a link the system handed to the app onto the web interface.
    static func route(for url: URL, appOrigin: URL) -> Route {
        let scheme = url.scheme?.lowercased()
        if scheme == "https" {
            guard url.host()?.lowercased() == appOrigin.host()?.lowercased(), url.user == nil,
                  url.password == nil, url.port == nil else { return .unsupported }
            return .page(url)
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
                                     appHost: String) -> WKPermissionDecision {
        let trusted = originProtocol.lowercased() == "https" && !appHost.isEmpty
            && originHost.lowercased() == appHost.lowercased() && originPort == 0
        return trusted ? .grant : .deny
    }

    private static func encode(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_.~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }
}
