// Server endpoint configuration for the Apple app.
// Specification: specifications/features/message-input/specification.yml
// Assertions: message-input.embeds.gated-send, message-input.recording.lifecycle
// Keeps the native API, web app origin, and passkey relying-party domain aligned.
// The selected web domain is persisted locally so testers can switch servers
// without rebuilding the app. Simulator/debug builds default to dev.
// Native passkeys still require the chosen web credential domain to be present
// in the app entitlement and in the domain's apple-app-site-association file.

import Foundation
import CryptoKit
import CoreFoundation

struct ServerProfile: Equatable, Codable, Sendable {
    let id: String
    let displayDomain: String
    let webBaseURL: URL
    let apiBaseURL: URL
    let webSocketBaseURL: URL
    let uploadBaseURL: URL

    var diagnosticsKind: String {
        switch id {
        case "production": return "production"
        case "development": return "development"
        default: return "self_hosted"
        }
    }

    var endpointConfiguration: ServerEndpointConfiguration {
        ServerEndpointConfiguration(
            selectedDomain: displayDomain,
            customDomains: id == "production" ? [] : [displayDomain]
        )
    }

    static let production = ServerProfile(domain: ServerEndpointConfiguration.productionDomain, id: "production")
    static let development = ServerProfile(domain: ServerEndpointConfiguration.developmentDomain, id: "development")

    static func custom(domain: String) -> ServerProfile {
        let normalized = ServerEndpointConfiguration.normalizedDomain(domain)
        return ServerProfile(domain: normalized, id: "custom:\(normalized)")
    }

    static func validatedSelfHostedURL(_ rawValue: String) throws -> ServerProfile {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.lowercased().hasPrefix("http://") else {
            throw ServerProfileValidationError.invalidHTTPSURL
        }
        let urlString = trimmed.lowercased().hasPrefix("https://") ? trimmed : "https://\(trimmed)"
        guard let components = URLComponents(string: urlString),
              components.scheme == "https",
              components.host?.isEmpty == false,
              components.user == nil,
              components.password == nil,
              components.port == nil,
              components.path.isEmpty || components.path == "/",
              components.query == nil,
              components.fragment == nil else {
            throw ServerProfileValidationError.invalidHTTPSURL
        }
        return custom(domain: components.host ?? "")
    }

    static func current() -> ServerProfile {
        from(configuration: ServerConfiguration.current)
    }

    static func from(configuration: ServerEndpointConfiguration) -> ServerProfile {
        switch configuration.selectedDomain {
        case ServerEndpointConfiguration.productionDomain:
            return .production
        case ServerEndpointConfiguration.developmentDomain:
            return .development
        default:
            return .custom(domain: configuration.selectedDomain)
        }
    }

    static func fromPayload(
        id: String,
        webBaseURLString: String,
        apiBaseURLString: String,
        uploadBaseURLString: String?
    ) -> ServerProfile? {
        guard let webBaseURL = URL(string: webBaseURLString),
              let apiBaseURL = URL(string: apiBaseURLString) else { return nil }
        let uploadBaseURL = uploadBaseURLString.flatMap { URL(string: $0) } ?? uploadBaseURL(for: id, apiBaseURL: apiBaseURL)
        return ServerProfile(
            id: id,
            displayDomain: webBaseURL.host() ?? webBaseURLString,
            webBaseURL: webBaseURL,
            apiBaseURL: apiBaseURL,
            webSocketBaseURL: webSocketURL(for: apiBaseURL),
            uploadBaseURL: uploadBaseURL
        )
    }

    private init(domain: String, id: String) {
        let normalized = ServerEndpointConfiguration.normalizedDomain(domain)
        let webBaseURL = ServerEndpointConfiguration.webAppURL(forDomain: normalized)
        let apiBaseURL = ServerEndpointConfiguration.apiURL(forWebDomain: normalized)
        self.init(
            id: id,
            displayDomain: normalized,
            webBaseURL: webBaseURL,
            apiBaseURL: apiBaseURL,
            webSocketBaseURL: Self.webSocketURL(for: apiBaseURL),
            uploadBaseURL: Self.uploadBaseURL(for: id, apiBaseURL: apiBaseURL)
        )
    }

    private init(
        id: String,
        displayDomain: String,
        webBaseURL: URL,
        apiBaseURL: URL,
        webSocketBaseURL: URL,
        uploadBaseURL: URL
    ) {
        self.id = id
        self.displayDomain = displayDomain
        self.webBaseURL = webBaseURL
        self.apiBaseURL = apiBaseURL
        self.webSocketBaseURL = webSocketBaseURL
        self.uploadBaseURL = uploadBaseURL
    }

    private static func webSocketURL(for apiBaseURL: URL) -> URL {
        var components = URLComponents(url: apiBaseURL, resolvingAgainstBaseURL: false)
        components?.scheme = apiBaseURL.scheme == "http" ? "ws" : "wss"
        components?.path = "/v1/ws"
        return components?.url ?? URL(string: "wss://api.openmates.org/v1/ws")!
    }

    private static func uploadBaseURL(for id: String, apiBaseURL: URL) -> URL {
        // Both hosted environments use the upload satellite. Its Caddy route
        // selects the dev/prod core API from the request's web Origin.
        // Self-hosted profiles keep their own API/upload origin.
        (id == "production" || id == "development") ? ServerEndpointConfiguration.uploadBaseURL : apiBaseURL
    }
}

enum ServerProfileValidationError: Error {
    case invalidHTTPSURL
}

struct WatchServerProfileStore {
    private static let successfulProfileKey = "openmates.watch.successfulServerProfile"

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func currentProfile() -> ServerProfile {
        guard let data = defaults.data(forKey: Self.successfulProfileKey),
              let profile = try? JSONDecoder().decode(ServerProfile.self, from: data) else {
            return .production
        }
        return profile
    }

    func saveSuccessfulProfile(_ profile: ServerProfile) {
        guard profile != .production, let data = try? JSONEncoder().encode(profile) else {
            resetToProduction()
            return
        }
        defaults.set(data, forKey: Self.successfulProfileKey)
    }

    func resetToProduction() {
        defaults.removeObject(forKey: Self.successfulProfileKey)
    }
}

struct ServerEndpointConfiguration: Equatable {
    let selectedDomain: String
    let customDomains: [String]

    var apiBaseURL: URL {
        Self.apiURL(forWebDomain: selectedDomain)
    }

    var webAppURL: URL {
        Self.webAppURL(forDomain: selectedDomain)
    }

    /// Where the web app itself is served. Production's own domain serves the
    /// public website; the web app is at app.openmates.org (22 Dec: release
    /// builds opened the website inside the app).
    static func webAppURL(forDomain domain: String) -> URL {
        let normalized = normalizedDomain(domain)
        if normalized == productionDomain { return URL(string: "https://\(productionWebAppHost)")! }
        return httpsURL(for: normalized)
    }

    static let productionWebAppHost = "app.openmates.org"


    var uploadBaseURL: URL {
        Self.uploadBaseURL
    }

    var displayDomain: String {
        Self.normalizedDomain(selectedDomain)
    }

    var selectableDomains: [String] {
        Self.uniqueDomains([Self.productionDomain] + customDomains)
    }

    init(selectedDomain: String, customDomains: [String]) {
        let normalizedCustomDomains = Self.uniqueDomains(customDomains.map(Self.normalizedDomain))
        let normalizedSelected = Self.normalizedDomain(selectedDomain)
        let fallback = Self.defaultSelectedDomain
        self.customDomains = normalizedCustomDomains
        self.selectedDomain = ([Self.productionDomain] + normalizedCustomDomains).contains(normalizedSelected)
            ? normalizedSelected
            : fallback
    }

    static let productionDomain = "openmates.org"
    static let developmentDomain = "app.dev.openmates.org"
    static let uploadBaseURL = URL(string: "https://upload.openmates.org")!

    static var defaultSelectedDomain: String {
        #if DEBUG
        developmentDomain
        #else
        productionDomain
        #endif
    }

    static var defaultCustomDomains: [String] {
        #if DEBUG
        [developmentDomain]
        #else
        []
        #endif
    }

    static func normalizedDomain(_ domain: String) -> String {
        let withoutScheme = domain
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "https://", with: "")
            .replacingOccurrences(of: "http://", with: "")
        let host = withoutScheme.split(separator: "/").first.map(String.init) ?? ""
        return host.isEmpty ? productionDomain : host.lowercased()
    }

    static func httpsURL(for domain: String) -> URL {
        let normalized = normalizedDomain(domain)
        return URL(string: "https://\(normalized)") ?? URL(string: "https://openmates.org")!
    }

    private static func uniqueDomains(_ domains: [String]) -> [String] {
        var seen: Set<String> = []
        return domains.compactMap { domain in
            let normalized = normalizedDomain(domain)
            guard !seen.contains(normalized) else { return nil }
            seen.insert(normalized)
            return normalized
        }
    }

    static func apiURL(forWebDomain domain: String) -> URL {
        let host = httpsURL(for: domain).host() ?? domain
        let apiHost: String
        if host == "openmates.org" || host == "app.openmates.org" {
            apiHost = "api.openmates.org"
        } else if host == "app.dev.openmates.org" {
            apiHost = "api.dev.openmates.org"
        } else if host.hasPrefix("app.") {
            apiHost = "api." + host.dropFirst(4)
        } else {
            apiHost = host
        }
        return URL(string: "https://\(apiHost)") ?? URL(string: "https://api.openmates.org")!
    }
}

enum ServerConfiguration {
    static let didChangeNotification = Notification.Name("OpenMatesServerConfigurationDidChange")

    private static let selectedDomainKey = "openmates.server.selectedDomain"
    private static let customDomainsKey = "openmates.server.customDomains"
    private static let debugDefaultMigrationKey = "openmates.server.debugDefaultMigration.v1"

    /// Debug builds only: a launch environment value that pins the app to one backend host
    /// (CI points XCUITests at an isolated stack this way). It never changes stored settings.
    /// figma-visual-proof: not-required (no visible UI; backend host selection only)
    static let backendDomainOverrideKey = "OPENMATES_SERVER_DOMAIN"

    #if DEBUG && os(iOS) && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
    // Test transport only. A private sandbox token never follows a redirect
    // or leaves the exact HTTPS/WSS origin selected by the isolated runner.
    static func isolatedVoiceIngress(_ request: URLRequest) -> URLRequest? {
        let environment = ProcessInfo.processInfo.environment
        guard let host = environment[backendDomainOverrideKey],
              host.range(of: #"^[0-9]{2,5}-[a-z0-9]{8,40}\.e2b\.app$"#,
                         options: .regularExpression) != nil,
              let url = request.url, url.host == host,
              url.scheme == "https" || url.scheme == "wss",
              (url.port ?? 443) == 443, url.user == nil, url.password == nil,
              let token = environment["OPENMATES_ISOLATED_VOICE_TRAFFIC_TOKEN"],
              !token.isEmpty, token.utf8.count <= 2048,
              token.utf8.allSatisfy({ (33...126).contains($0) })
        else { return nil }
        var authorized = request
        authorized.setValue(token, forHTTPHeaderField: "E2B-Traffic-Access-Token")
        return authorized
    }

    final class IsolatedVoiceNoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
    #endif

    static var current: ServerEndpointConfiguration {
        get {
            #if DEBUG
            if let raw = ProcessInfo.processInfo.environment[backendDomainOverrideKey], !raw.isEmpty {
                let domain = ServerEndpointConfiguration.normalizedDomain(raw)
                return ServerEndpointConfiguration(selectedDomain: domain, customDomains: [domain])
            }
            #endif
            migrateDebugDefaultIfNeeded()
            let selectedDomain = defaults.string(forKey: selectedDomainKey)
                ?? ServerEndpointConfiguration.defaultSelectedDomain
            let customDomains = defaults.stringArray(forKey: customDomainsKey)
                ?? ServerEndpointConfiguration.defaultCustomDomains
            return ServerEndpointConfiguration(selectedDomain: selectedDomain, customDomains: customDomains)
        }
        set {
            defaults.set(newValue.selectedDomain, forKey: selectedDomainKey)
            defaults.set(newValue.customDomains, forKey: customDomainsKey)
            NotificationCenter.default.post(name: didChangeNotification, object: nil)
        }
    }

    private static var defaults: UserDefaults {
        OpenMatesSharedEnvironment.defaults
    }

    private static func migrateDebugDefaultIfNeeded() {
        #if DEBUG
        guard !defaults.bool(forKey: debugDefaultMigrationKey) else { return }
        let storedDomain = defaults.string(forKey: selectedDomainKey)
        let normalizedDomain = storedDomain.map(ServerEndpointConfiguration.normalizedDomain)
        if normalizedDomain == nil || normalizedDomain == ServerEndpointConfiguration.productionDomain {
            defaults.set(ServerEndpointConfiguration.developmentDomain, forKey: selectedDomainKey)
        }
        let customDomains = defaults.stringArray(forKey: customDomainsKey)
            ?? ServerEndpointConfiguration.defaultCustomDomains
        let migratedDomains = ServerEndpointConfiguration(
            selectedDomain: ServerEndpointConfiguration.developmentDomain,
            customDomains: customDomains + [ServerEndpointConfiguration.developmentDomain]
        ).customDomains
        defaults.set(migratedDomains, forKey: customDomainsKey)
        defaults.set(true, forKey: debugDefaultMigrationKey)
        #endif
    }
}

// Ordinary canonical storage is enabled only for an explicitly verified full
// server profile. Development storage API activation is recorded in the Apple
// handoff (1e7b84c33ea33734ec53c85deda27b90aad3124d +
// 9f42f3f23c5550c1166d0fdab792c3b113c0c82d). Production remains legacy.
// Epoch 1, incoming frames and recovery keys cannot enable this policy.
// Specification: specifications/architecture/storage-lifecycle/specification.yml
// Assertions: storage.privacy.ciphertext-boundary, storage.surface.semantic-parity
enum CanonicalEmbedReceiptPolicy: Equatable {
    case requireCanonicalDigest
    case allowLegacyReceipt
}

struct CanonicalEmbedStorageConfiguration: Equatable {
    static let deployed = Self(verifiedServerProfile: .development)
    private let verifiedServerProfile: ServerProfile?

    init(verifiedServerProfile: ServerProfile? = nil) {
        self.verifiedServerProfile = verifiedServerProfile
    }

    func receiptPolicy(for profile: ServerProfile) -> CanonicalEmbedReceiptPolicy {
        verifiedServerProfile == profile ? .requireCanonicalDigest : .allowLegacyReceipt
    }

    func capabilities(for profile: ServerProfile) -> [String] {
        receiptPolicy(for: profile) == .requireCanonicalDigest ? ["canonical_embed_receipts_v1"] : []
    }

    func socketURL(profile: ServerProfile, sessionID: String, token: String?, additionalCapabilities: [String] = []) -> URL? {
        guard var components = URLComponents(url: profile.webSocketBaseURL, resolvingAgainstBaseURL: false) else { return nil }
        var query = [URLQueryItem(name: "sessionId", value: sessionID)]
        let capabilities = additionalCapabilities + capabilities(for: profile)
        if !capabilities.isEmpty { query.append(.init(name: "client_capabilities", value: capabilities.joined(separator: ","))) }
        if let token, !token.isEmpty { query.append(.init(name: "token", value: token)) }
        components.queryItems = query
        return components.url
    }

    func socketRequest(profile: ServerProfile, sessionID: String, token: String?, origin: String,
                       headers: [String: String], additionalCapabilities: [String] = []) -> URLRequest? {
        guard let url = socketURL(profile: profile, sessionID: sessionID, token: token,
                                  additionalCapabilities: additionalCapabilities) else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue(origin, forHTTPHeaderField: "Origin")
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        // A refresh cookie takes precedence at the server. Keep it off signed
        // requests so the grant selects the verified session.
        if let token, !token.isEmpty {
            request.httpShouldHandleCookies = false
            request.setValue(nil, forHTTPHeaderField: "Cookie")
        }
        return request
    }
}

enum CanonicalEmbedStorageReceiptError: Error {
    case invalidHead
    case invalidKeys
    case updateRequired
}

enum CanonicalEmbedStorageReceipts {
    static func digest(_ ciphertext: String) -> String {
        SHA256.hash(data: Data(ciphertext.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func validateHead(payload: [String: Any], receipt: [String: Any], requestID: String,
                             policy: CanonicalEmbedReceiptPolicy) throws {
        if receipt["code"] as? String == "client_capability_required" { throw CanonicalEmbedStorageReceiptError.updateRequired }
        guard receipt["code"] == nil, receipt["request_id"] as? String == requestID,
              let embedID = payload["embed_id"] as? String, !embedID.isEmpty,
              receipt["embed_id"] as? String == embedID,
              let ciphertext = payload["encrypted_content"] as? String, !ciphertext.isEmpty else {
            throw CanonicalEmbedStorageReceiptError.invalidHead
        }
        if let supplied = receipt["canonical_digest"] {
            guard supplied as? String == digest(ciphertext) else { throw CanonicalEmbedStorageReceiptError.invalidHead }
        } else if policy != .allowLegacyReceipt { throw CanonicalEmbedStorageReceiptError.invalidHead }
        if let source = receipt["canonical_source"] {
            guard source as? String == "head" else { throw CanonicalEmbedStorageReceiptError.invalidHead }
        } else if policy != .allowLegacyReceipt { throw CanonicalEmbedStorageReceiptError.invalidHead }
    }

    static func validateKeys(payload: [String: Any], receipt: [String: Any], requestID: String,
                             policy: CanonicalEmbedReceiptPolicy) throws {
        if receipt["code"] as? String == "client_capability_required" { throw CanonicalEmbedStorageReceiptError.updateRequired }
        guard receipt["code"] == nil, receipt["request_id"] as? String == requestID,
              let keys = payload["keys"] as? [[String: Any]], !keys.isEmpty,
              count(receipt["created_count"]) == keys.count, count(receipt["failed_count"]) == 0 else {
            throw CanonicalEmbedStorageReceiptError.invalidKeys
        }
        if let requested = receipt["requested_count"] {
            guard count(requested) == keys.count else { throw CanonicalEmbedStorageReceiptError.invalidKeys }
        } else if policy != .allowLegacyReceipt { throw CanonicalEmbedStorageReceiptError.invalidKeys }
    }

    private static func count(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              !["f", "d"].contains(String(cString: number.objCType)), number.int64Value >= 0,
              number.uint64Value <= UInt64(Int.max) else { return nil }
        return number.intValue
    }
}
