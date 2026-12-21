// The signed-out WebKit shell's server selection and website data binding.
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.server.signed-out-choice, apple-web-interface.server.isolated-state

#if os(iOS)
import Foundation
import WebKit

enum WebShellServerSelectionError: String, Error {
    case invalidURL = "invalid_url"
    case unreachable
    case notOpenMates = "not_openmates"
    case unavailable

    var alertMessage: String {
        switch self {
        case .invalidURL: return String(localized: "Enter an HTTPS server address.")
        case .unreachable: return String(localized: "Couldn’t reach this server. Check the address and try again.")
        case .notOpenMates: return String(localized: "This address doesn’t appear to run OpenMates.")
        case .unavailable: return String(localized: "Couldn’t change servers. Sign out and try again.")
        }
    }
}

enum WebShellServerSelection {
    static func profile(selection: String?, url: String?) throws -> ServerProfile {
        switch selection {
        case "production": return .production
        case "development": return .development
        case "custom":
            guard let url, url.utf8.count <= 512,
                  let custom = try? ServerProfile.validatedSelfHostedURL(url)
            else { throw WebShellServerSelectionError.invalidURL }
            return ServerProfile.from(configuration: custom.endpointConfiguration)
        default: throw WebShellServerSelectionError.invalidURL
        }
    }

    /// The app controls this navigation. An external link to the same scheme is
    /// ignored by the normal app router. The caller must verify the source frame.
    static func navigationRequest(_ url: URL) -> (selection: String?, url: String?)? {
        guard url.scheme == "openmates", url.host() == "server", url.path == "/select",
              url.fragment == nil, url.user == nil, url.password == nil, url.port == nil,
              let fields = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              fields.count <= 2, fields.filter({ $0.name == "selection" }).count == 1,
              fields.filter({ $0.name == "url" }).count <= 1,
              fields.allSatisfy({ ["selection", "url"].contains($0.name) }) else { return nil }
        return (fields.first { $0.name == "selection" }?.value, fields.first { $0.name == "url" }?.value)
    }

    /// A credential-free, bounded public probe. It completes before the saved
    /// selection changes, and never follows a redirect to another origin.
    static func verify(_ profile: ServerProfile) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 10
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            async let web = response(profile.webBaseURL, using: session, maximum: WebShellDocumentSnapshot.maximumBytes)
            async let api = response(profile.apiBaseURL.appendingPathComponent("v1/server"), using: session, maximum: 4096)
            let (page, server) = try await (web, api)
            guard page.1 == "text/html", let html = String(data: page.0, encoding: .utf8),
                  WebShellDocumentSnapshot.isWebAppStartDocument(html),
                  server.1 == "application/json",
                  let info = try? JSONDecoder().decode(ServerInfo.self, from: server.0),
                  info.domain?.lowercased() == profile.apiBaseURL.host()?.lowercased(),
                  ["production", "development", "self_hosted"].contains(info.edition)
            else { throw WebShellServerSelectionError.notOpenMates }
        } catch let error as WebShellServerSelectionError {
            throw error
        } catch {
            throw WebShellServerSelectionError.unreachable
        }
    }

    private struct ServerInfo: Decodable {
        let domain: String?
        let edition: String
    }

    private static func response(_ url: URL, using session: URLSession, maximum: Int) async throws -> (Data, String?) {
        let (bytes, response) = try await session.bytes(from: url)
        guard let http = response as? HTTPURLResponse else { throw WebShellServerSelectionError.unreachable }
        guard http.statusCode < 500 else { throw WebShellServerSelectionError.unreachable }
        guard http.statusCode == 200, response.expectedContentLength <= Int64(maximum)
        else { throw WebShellServerSelectionError.notOpenMates }
        var data = Data()
        for try await byte in bytes {
            guard data.count < maximum else { throw WebShellServerSelectionError.notOpenMates }
            data.append(byte)
        }
        return (data, http.mimeType)
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}

/// Keep the old default store attached to the server that owned it at upgrade.
/// Each subsequent origin gets its own persistent cookie, worker and cache store.
@MainActor
struct WebShellWebsiteDataStores {
    private static let legacyOwnerKey = "webShell.websiteStore.legacyOwner"
    private static let identifiersKey = "webShell.websiteStore.identifiers"
    let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func store(for origin: URL) -> WKWebsiteDataStore {
        guard let host = origin.host()?.lowercased() else { return .nonPersistent() }
        let owner = defaults.string(forKey: Self.legacyOwnerKey)
        if owner == nil {
            defaults.set(host, forKey: Self.legacyOwnerKey)
            return .default()
        }
        if owner == host { return .default() }
        var identifiers = defaults.dictionary(forKey: Self.identifiersKey) as? [String: String] ?? [:]
        let previous = identifiers[host].flatMap(UUID.init(uuidString:))
        let identifier = previous ?? UUID()
        if previous == nil {
            identifiers[host] = identifier.uuidString
            defaults.set(identifiers, forKey: Self.identifiersKey)
        }
        return WKWebsiteDataStore(forIdentifier: identifier)
    }
}
#endif
