// Web source: frontend/packages/ui/src/services/voiceCall.ts, voiceCallPrivacy.ts
// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.privacy.first-call-warning, video-call.chat.fixed-binding,
// video-call.lifecycle.recovery-and-billing, video-call.provider.boundary

import Foundation

protocol NativeVoiceCallTransport: Sendable {
    func connect(_ request: URLRequest) async throws
    func send(_ text: String) async throws
    func receive() async throws -> String
    func close() async
}

/// One instance per attempt. This transport never reconnects or refreshes a paid
/// call. Watch must separately prove legitimate audio/CallKit network eligibility.
actor NativeVoiceCallURLSessionTransport: NativeVoiceCallTransport {
    private let session: URLSession
    private var socket: URLSessionWebSocketTask?
    private var closed = false

    init(cookieStorage: HTTPCookieStorage) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = cookieStorage
        configuration.httpShouldSetCookies = true
        #if DEBUG && os(iOS) && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
        let isolated = ProcessInfo.processInfo.environment["OPENMATES_ISOLATED_VOICE_TRAFFIC_TOKEN"] != nil
        session = URLSession(configuration: configuration,
                             delegate: isolated ? ServerConfiguration.IsolatedVoiceNoRedirect() : nil,
                             delegateQueue: nil)
        #else
        session = URLSession(configuration: configuration)
        #endif
    }

    func connect(_ request: URLRequest) throws {
        guard !closed, socket == nil else { throw NativeVoiceCallError.invalidState }
        #if DEBUG && os(iOS) && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
        let request = ServerConfiguration.isolatedVoiceIngress(request) ?? request
        #endif
        let task = session.webSocketTask(with: request)
        socket = task
        task.resume()
    }

    func send(_ text: String) async throws {
        guard !closed, let socket else { throw NativeVoiceCallError.connectionLost }
        try await socket.send(.string(text))
    }

    func receive() async throws -> String {
        guard !closed, let socket else { throw NativeVoiceCallError.connectionLost }
        switch try await socket.receive() {
        case .string(let value): return value
        case .data(let value):
            guard value.count <= NativeVoiceCallWire.maximumFrameBytes,
                  let text = String(data: value, encoding: .utf8) else { throw NativeVoiceCallError.invalidResponse }
            return text
        @unknown default: throw NativeVoiceCallError.invalidResponse
        }
    }

    func close() {
        closed = true
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        session.invalidateAndCancel()
    }
}

struct NativeVoiceCallAuthentication: Sendable {
    let apiBaseURL: URL
    let webOrigin: String
    let sessionID: String
    let webSocketToken: String
    let nativeHeaders: [String: String]

    func request() throws -> URLRequest {
        guard !sessionID.isEmpty, !webSocketToken.isEmpty,
              var components = URLComponents(url: apiBaseURL, resolvingAgainstBaseURL: false),
              components.scheme == "https" || components.scheme == "http",
              let origin = URLComponents(string: webOrigin), origin.host != nil,
              origin.scheme == "https" || origin.scheme == "http"
        else { throw NativeVoiceCallError.callUnavailable }
        components.scheme = components.scheme == "https" ? "wss" : "ws"
        components.path = "/v1/voice-call"
        components.queryItems = [URLQueryItem(name: "sessionId", value: sessionID),
                                 URLQueryItem(name: "token", value: webSocketToken)]
        components.fragment = nil
        guard let url = components.url else { throw NativeVoiceCallError.callUnavailable }
        var request = URLRequest(url: url)
        request.timeoutInterval = 10
        request.httpShouldHandleCookies = false
        for (key, value) in nativeHeaders { request.setValue(value, forHTTPHeaderField: key) }
        request.setValue(webOrigin, forHTTPHeaderField: "Origin")
        return request
    }
}

/// The server and web require version 3 for the current provider disclosure.
struct NativeVoiceCallConsentAcknowledgment: Decodable {
    static let path = "/v1/settings/voice-processing-ack"
    private static let currentVersion = 3

    struct Submission: Encodable, Sendable {
        let version = NativeVoiceCallConsentAcknowledgment.currentVersion
    }

    let version: Int
    let acknowledged: Bool
    let acknowledgedAt: Int?

    static func read(_ data: Data) throws -> Self {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        guard let receipt = try? decoder.decode(Self.self, from: data),
              receipt.version == currentVersion,
              (receipt.acknowledged ? (receipt.acknowledgedAt ?? 0) > 0 : receipt.acknowledgedAt == nil)
        else { throw NativeVoiceCallError.consentUnavailable }
        return receipt
    }
}

/// Adapters verify this scope after every auth, profile or key suspension. If
/// the current disclosure has not been accepted, they ask before writing it.
/// Authentication may refresh once BEFORE this socket opens. No retry after open.
struct NativeVoiceCallEnvironment: Sendable {
    let isCurrent: @Sendable (NativeVoiceCallScope) async -> Bool
    let ensureConsent: @Sendable (NativeVoiceCallScope) async throws -> Void
    let authentication: @Sendable (NativeVoiceCallScope) async throws -> NativeVoiceCallAuthentication
    let context: @Sendable (NativeVoiceCallScope) async throws -> NativeVoiceCallContext
    let openingRouting: @Sendable (NativeVoiceCallScope) async throws -> NativeVoiceCallFrame?
    /// After genuine capture starts, confirm the encrypted chat/canonical scope
    /// before any provider connection. Watch low-level networking depends on it.
    let prepare: @Sendable (NativeVoiceCallScope) async throws -> Void
    let submitTurn: @Sendable (NativeVoiceCallScope, NativeVoiceCallTranscript) async throws -> Void
    let interruptAssistant: @Sendable (NativeVoiceCallScope, String?, String?) async throws -> Void
    let now: @Sendable () -> Date
    let sleep: @Sendable (Duration) async throws -> Void

    init(isCurrent: @escaping @Sendable (NativeVoiceCallScope) async -> Bool,
         ensureConsent: @escaping @Sendable (NativeVoiceCallScope) async throws -> Void,
         authentication: @escaping @Sendable (NativeVoiceCallScope) async throws -> NativeVoiceCallAuthentication,
         context: @escaping @Sendable (NativeVoiceCallScope) async throws -> NativeVoiceCallContext,
         openingRouting: @escaping @Sendable (NativeVoiceCallScope) async throws -> NativeVoiceCallFrame? = { _ in nil },
         prepare: @escaping @Sendable (NativeVoiceCallScope) async throws -> Void = { _ in },
         submitTurn: @escaping @Sendable (NativeVoiceCallScope, NativeVoiceCallTranscript) async throws -> Void = { _, _ in throw NativeVoiceCallError.unsupportedTransport },
         interruptAssistant: @escaping @Sendable (NativeVoiceCallScope, String?, String?) async throws -> Void = { _, _, _ in },
         now: @escaping @Sendable () -> Date = { Date() },
         sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.isCurrent = isCurrent
        self.ensureConsent = ensureConsent
        self.authentication = authentication
        self.context = context
        self.openingRouting = openingRouting
        self.prepare = prepare
        self.submitTurn = submitTurn
        self.interruptAssistant = interruptAssistant
        self.now = now
        self.sleep = sleep
    }
}

/// Serialize actual wire writes across actor reentrancy. End markers cannot
/// overtake PCM and interruption/hangup cannot race an earlier queued send.
actor NativeVoiceCallOrderedWriter {
    private let transport: any NativeVoiceCallTransport
    private let isCurrent: @Sendable () async -> Bool
    private var writing = false
    private var waiting: [CheckedContinuation<Void, any Error>] = []
    private var writeFailure: (any Error)?
    private var closed = false
    #if DEBUG && os(iOS) && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
    private var tracedPCMFrames = 0
    #endif

    init(transport: any NativeVoiceCallTransport, isCurrent: @escaping @Sendable () async -> Bool = { true }) {
        self.transport = transport; self.isCurrent = isCurrent
    }

    func send(_ frame: NativeVoiceCallFrame) async throws {
        guard !closed else { throw NativeVoiceCallError.connectionLost }
        if let writeFailure { throw writeFailure }
        let text = try NativeVoiceCallWire.encode(frame)
        #if DEBUG && os(iOS) && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
        let tracedFrame: Int? = if NativeVoiceCallSimulatorProbe.fixtureRequested,
            frame["type"]?.string == "mic_audio", tracedPCMFrames < 6 { tracedPCMFrames } else { nil }
        if tracedFrame != nil { tracedPCMFrames += 1 }
        let clock = ContinuousClock()
        let queuedAt = clock.now
        let contended = writing
        #endif
        // The idle writer runs on the caller's task. Only contended writes
        // suspend here, and a waiter owns the slot as soon as it is resumed.
        if writing {
            try await withCheckedThrowingContinuation { waiting.append($0) }
        } else {
            writing = true
        }
        do {
            guard !closed else { throw NativeVoiceCallError.connectionLost }
            try Task.checkCancellation()
            #if DEBUG && os(iOS) && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
            let scopeStarted = clock.now
            #endif
            guard await isCurrent() else { throw NativeVoiceCallError.scopeChanged }
            guard !closed else { throw NativeVoiceCallError.connectionLost }
            #if DEBUG && os(iOS) && targetEnvironment(simulator) && OPENMATES_CORE_TEST_SUPPORT
            let socketStarted = clock.now
            defer {
                if let tracedFrame {
                    NativeVoiceCallSimulatorProbe.writerTiming(
                        tracedFrame, contended: contended, queued: queuedAt.duration(to: scopeStarted),
                        scope: scopeStarted.duration(to: socketStarted),
                        socket: socketStarted.duration(to: clock.now)
                    )
                }
            }
            #endif
            try await transport.send(text)
            guard !closed else { throw NativeVoiceCallError.connectionLost }
        } catch {
            writeFailure = error
            failWaitingWrites(with: error)
            writing = false
            throw error
        }
        if waiting.isEmpty {
            writing = false
        } else {
            waiting.removeFirst().resume()
        }
    }

    func close() async {
        closed = true
        failWaitingWrites(with: NativeVoiceCallError.connectionLost)
        await transport.close()
    }

    private func failWaitingWrites(with error: any Error) {
        let pending = waiting
        waiting.removeAll()
        for waiter in pending { waiter.resume(throwing: error) }
    }
}
