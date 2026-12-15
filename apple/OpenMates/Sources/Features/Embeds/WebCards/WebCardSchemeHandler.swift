// Serves the web card renderer from the app bundle under `omcards://app/`.
//
// Only files inside the bundled `WebCardRenderer` folder and the app's
// existing `i18n` locale folder are served; anything else is a 404. The
// renderer never loads code or data from the network.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/apple-renderer/index.html
//          frontend/packages/ui/apple-renderer/src/i18nSetup.ts (./i18n/<code>.json)
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.rendering.apple-shared-web-cards, chats.rendering.embed-references-never-raw

import Foundation
import UniformTypeIdentifiers
import WebKit

@MainActor
final class WebCardSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "omcards"
    static let entryURL = URL(string: "omcards://app/index.html")!

    private let rendererRoot: URL
    private let localeRoot: URL?

    init(rendererRoot: URL, localeRoot: URL?) {
        self.rendererRoot = rendererRoot.standardizedFileURL
        self.localeRoot = localeRoot?.standardizedFileURL
    }

    /// The bundled renderer folder, or nil when the app was built without it.
    static func bundledRoot() -> URL? {
        Bundle.main.url(forResource: "WebCardRenderer", withExtension: nil)
    }

    static func bundledLocales() -> URL? {
        Bundle.main.url(forResource: "i18n", withExtension: nil)
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, let file = resolve(url),
              let data = FileManager.default.contents(atPath: file.path) else {
            let missing = HTTPURLResponse(url: urlSchemeTask.request.url ?? Self.entryURL, statusCode: 404,
                                          httpVersion: "HTTP/1.1", headerFields: [:])!
            urlSchemeTask.didReceive(missing)
            urlSchemeTask.didFinish()
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": Self.mimeType(for: file),
            "Content-Length": String(data.count),
            "Cache-Control": "no-store",
        ])!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    /// Maps a request path into one of the two allowed folders; rejects escapes.
    func resolve(_ url: URL) -> URL? {
        guard url.scheme == Self.scheme, url.host == "app" else { return nil }
        let path = url.path.isEmpty || url.path == "/" ? "/index.html" : url.path
        let (root, relative): (URL?, String) = path.hasPrefix("/i18n/")
            ? (localeRoot, String(path.dropFirst("/i18n/".count)))
            : (rendererRoot, String(path.dropFirst()))
        guard let root, !relative.isEmpty else { return nil }
        let candidate = root.appendingPathComponent(relative).standardizedFileURL
        guard candidate.path.hasPrefix(root.path + "/") else { return nil }
        return candidate
    }

    static func mimeType(for file: URL) -> String {
        switch file.pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "wasm": return "application/wasm"
        default: return UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
    }
}
