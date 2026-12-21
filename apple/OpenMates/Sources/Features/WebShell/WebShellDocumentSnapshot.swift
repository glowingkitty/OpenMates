// The web interface's start document, kept on the device (owner, 19 Dec,
// TASK-6155): the app shows the web app at once and offline instead of waiting
// for the network.
//
// The server sends the web app's start page ("/") with `no-store`, so WebKit
// never caches it: every start waited for the network and a start in flight
// mode had nothing to show. That page is prerendered and identical for every
// visitor (no account data, no cookies needed), so the app keeps its own copy in
// Application Support, shows it immediately with `loadSimulatedRequest` at the
// real https origin (cookies, passkeys and permission checks unchanged), and
// refreshes the copy in the background with a cookie-less request.
// The hashed script and style files it references are immutable and stay in
// WebKit's persistent cache; chats and messages come from the web app's own
// client-side encrypted device store.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.instant-start, apple-web-interface.shell.offline-cached-start

import Foundation

struct WebShellDocumentSnapshot {
    /// Largest start document kept; the real one is a few kilobytes.
    static let maximumBytes = 512 * 1024

    let directory: URL

    static var standard: WebShellDocumentSnapshot {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return WebShellDocumentSnapshot(directory: base.appendingPathComponent("WebShell", isDirectory: true))
    }

    /// One file per server host, so a switch between servers never shows the other's page.
    func fileURL(for origin: URL) -> URL? {
        guard origin.scheme?.lowercased() == "https", let host = origin.host()?.lowercased(), !host.isEmpty,
              host.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" }) else { return nil }
        return directory.appendingPathComponent("start-\(host).html", isDirectory: false)
    }

    func load(for origin: URL) -> String? {
        guard let url = fileURL(for: origin), let data = try? Data(contentsOf: url),
              let html = String(data: data, encoding: .utf8), Self.isWebAppStartDocument(html) else { return nil }
        return html
    }

    /// Saves the document only when it is the web app's start page.
    @discardableResult
    func save(_ data: Data, statusCode: Int, mimeType: String?, for origin: URL) -> Bool {
        guard statusCode == 200, mimeType?.lowercased() == "text/html", data.count <= Self.maximumBytes,
              let html = String(data: data, encoding: .utf8), Self.isWebAppStartDocument(html),
              let url = fileURL(for: origin) else { return false }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            #if os(iOS)
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            #else
            try data.write(to: url, options: .atomic)
            #endif
            return true
        } catch {
            NativeDiagnostics.warning("Web shell start document not saved: \(type(of: error))",
                                      category: "app_interface")
            return false
        }
    }

    func remove(for origin: URL) {
        guard let url = fileURL(for: origin) else { return }
        try? FileManager.default.removeItem(at: url)
    }

    /// The SvelteKit start page: an HTML document that boots the app's hashed entry files.
    static func isWebAppStartDocument(_ html: String) -> Bool {
        let head = html.prefix(4096).lowercased()
        return head.contains("<html") && html.contains("/_app/immutable/")
    }

    /// Fetches the current start document without cookies or stored credentials
    /// (it is public) and keeps it for the next start.
    func refresh(origin: URL) async {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 20
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        do {
            let (data, response) = try await session.data(from: origin)
            guard let http = response as? HTTPURLResponse else { return }
            let saved = save(data, statusCode: http.statusCode, mimeType: http.mimeType, for: origin)
            NativeDiagnostics.event("web_shell_snapshot_refresh", category: "app_interface",
                                    flags: ["saved": saved])
        } catch {
            NativeDiagnostics.event("web_shell_snapshot_refresh", category: "app_interface",
                                    flags: ["saved": false])
        }
    }
}
