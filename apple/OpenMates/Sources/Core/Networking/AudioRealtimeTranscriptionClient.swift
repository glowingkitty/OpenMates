// Dedicated, short-lived realtime audio transcription transport.
// Mirrors the authenticated browser protocol without sharing the long-lived chat socket.
// Specification: specifications/features/message-input/specification.yml
// Assertions: message-input.recording.lifecycle, message-input.embeds.gated-send, message-input.privacy-context
// Specification: specifications/features/apple-local-model-lab/specification.yml
// Assertions: apple-local-model-lab.local-execution, apple-local-model-lab.serialized-cancellation

import Foundation

protocol AudioRealtimeSocketTransport: Sendable {
    func connect(_ request: URLRequest) async throws
    func send(_ text: String) async throws
    func receive() async throws -> String
    func close(code: Int, reason: Data?) async
}

actor URLSessionAudioRealtimeSocketTransport: AudioRealtimeSocketTransport {
    private let session: URLSession
    private var task: URLSessionWebSocketTask?

    init() {
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieAcceptPolicy = .always
        configuration.httpShouldSetCookies = true
        configuration.httpCookieStorage = OpenMatesSharedEnvironment.cookieStorage
        session = URLSession(configuration: configuration)
    }

    func connect(_ request: URLRequest) throws {
        guard task == nil else { throw AudioRealtimeTranscriptionError.invalidState }
        let socket = session.webSocketTask(with: request)
        task = socket
        socket.resume()
    }

    func send(_ text: String) async throws {
        guard let task else { throw AudioRealtimeTranscriptionError.notConnected }
        try await task.send(.string(text))
    }

    func receive() async throws -> String {
        guard let task else { throw AudioRealtimeTranscriptionError.notConnected }
        switch try await task.receive() {
        case .string(let text):
            return text
        case .data(let data):
            guard let text = String(data: data, encoding: .utf8) else {
                throw AudioRealtimeTranscriptionError.invalidServerMessage
            }
            return text
        @unknown default:
            throw AudioRealtimeTranscriptionError.invalidServerMessage
        }
    }

    func close(code: Int, reason: Data?) {
        let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .goingAway
        task?.cancel(with: closeCode, reason: reason)
        task = nil
        session.invalidateAndCancel()
    }
}

enum AudioRealtimeTranscriptionError: Error, Equatable, Sendable {
    case authenticationUnavailable
    case invalidState
    case notConnected
    case audioQueueFull
    case invalidAudioFormat
    case invalidServerMessage
    case serverFailure
    case reportDictationDailyLimit
    case connectionEndedEarly
    case connectionTimedOut
    case localTranscriptionFailed
}

actor AudioRealtimeTranscriptionClient {
    static let model = "voxtral-mini-transcribe-realtime-2602"
    static let targetSampleRate = 16_000
    static let maximumQueuedChunks = 96
    static let maximumChunkBytes = 256 * 1_024
    static let tokenRefreshLeeway: TimeInterval = 30
    static let readinessTimeout: Duration = .seconds(15)
    static let completionTimeout: Duration = .seconds(90)

    enum Purpose: Equatable, Sendable { case chat, reportIssue }

    struct Authentication: Sendable {
        let apiBaseURL: URL
        let webOrigin: String
        let sessionID: String
        let webSocketToken: String
        var anonymousID: String? = nil
    }

    struct TranscriptionResult: Equatable, Sendable {
        let transcript: String
        let language: String?
        let model: String
    }

    struct CorrectionResult: Equatable, Sendable {
        let transcript: String
        let language: String?
        let model: String
        let title: String?
        let transcriptOriginal: String
        let transcriptCorrected: String?
        let useCorrected: Bool
        let correctionModel: String?
    }

    enum Status: Equatable, Sendable {
        case connecting
        case listening
        case correcting
        case completed
        case cancelled
        case failed(AudioRealtimeTranscriptionError)
    }

    enum Event: Equatable, Sendable {
        case status(Status)
        case transcript(String)
        case transcriptionDone(TranscriptionResult)
        case correctionDone(CorrectionResult)
    }

    enum Deadline: Sendable {
        case readiness
        case completion
    }

    typealias AuthenticationProvider = @MainActor @Sendable (_ forceRefresh: Bool) async throws -> Authentication
    typealias EventHandler = @Sendable (Event) async -> Void
    typealias TransportFactory = @Sendable () -> any AudioRealtimeSocketTransport

    private enum Phase: Equatable {
        case idle
        case connecting
        case ready
        case finishing
        case completed
        case cancelled
        case failed
    }

    private let localScopeIsCurrent: @MainActor @Sendable () async -> Bool
    private let localRuntime: (any LocalPCMTranscribing)?
    private var localSamples: [Float] = []
    private var localDecodeTask: Task<Void, Never>?
    private var localTranscript = ""
    private static let localChunkSamples = 16_000 * 8
    private static let maximumLocalSamples = 16_000 * 60
    nonisolated let usesLocalTranscription: Bool
    nonisolated let transcriptionDisabled: Bool
    private let localModelIdentifier: String
    private let onTerminal: @Sendable () async -> Void
    private var terminalOwnerReleased = false

    private let purpose: Purpose
    private let authenticationProvider: AuthenticationProvider
    private let transportFactory: TransportFactory
    private let eventHandler: EventHandler
    private var transport: (any AudioRealtimeSocketTransport)?
    private var receiveTask: Task<Void, Never>?
    private var readinessTimeoutTask: Task<Void, Never>?
    private var completionTimeoutTask: Task<Void, Never>?
    private var phase: Phase = .idle
    private var queuedAudio: [String] = []
    private var pendingChatID: String?
    private var hasReceivedReady = false
    private var accumulatedTranscript = ""
    private var rawResult: TranscriptionResult?
    private var correctionSettled = false
    private var didSendEnd = false
    private var authenticationRetryStarted = false

    init(
        authenticationProvider: @escaping AuthenticationProvider,
        purpose: Purpose = .chat,
        localRuntime: (any LocalPCMTranscribing)? = nil,
        localModelIdentifier: String = "whisper-large-v3-local",
        transcriptionDisabled: Bool = false,
        onTerminal: @escaping @Sendable () async -> Void = {},
        localScopeIsCurrent: @escaping @MainActor @Sendable () async -> Bool = { true },
        transportFactory: @escaping TransportFactory = { URLSessionAudioRealtimeSocketTransport() },
        eventHandler: @escaping EventHandler
    ) {
        self.localRuntime = localRuntime
        self.localModelIdentifier = localModelIdentifier
        self.transcriptionDisabled = transcriptionDisabled
        self.onTerminal = onTerminal
        self.localScopeIsCurrent = localScopeIsCurrent
        self.usesLocalTranscription = localRuntime != nil
        self.purpose = purpose
        self.authenticationProvider = authenticationProvider
        self.transportFactory = transportFactory
        self.eventHandler = eventHandler
    }

    @MainActor
    static func live(
        authManager: AuthManager,
        purpose: Purpose = .chat,
        eventHandler: @escaping EventHandler
    ) -> AudioRealtimeTranscriptionClient {
        let owner = authManager.currentUser?.id
        let scope = CodeRunScopeFence(store: OfflineStore.shared)
        let profile = ServerProfile.current()
        // Freeze the selected route before capture. Explicit local choices never
        // acquire a server route after missing assets or an inference failure.
        let store = LocalModelStore.shared
        let selection = store.recordingTranscriptionSelection()
        let clientOwner = UUID()
        let usesChatPreferences = purpose == .chat
        let client = AudioRealtimeTranscriptionClient(
            authenticationProvider: { @MainActor [weak authManager] forceRefresh in
                guard let authManager, authManager.currentUser?.id == owner,
                      scope.isCurrent(in: OfflineStore.shared),
                      !usesChatPreferences || LocalModelStore.shared.recordingTranscriptionGeneration == selection.preferenceGeneration,
                      ServerProfile.current().apiBaseURL == profile.apiBaseURL else {
                    throw AudioRealtimeTranscriptionError.authenticationUnavailable
                }
                if owner == nil, purpose == .reportIssue, authManager.state == .unauthenticated {
                    return Authentication(apiBaseURL: profile.apiBaseURL, webOrigin: profile.webBaseURL.absoluteString,
                                          sessionID: "", webSocketToken: "")
                }
                if owner == nil, purpose == .chat, authManager.state == .unauthenticated, profile == .development || profile == .production {
                    return Authentication(apiBaseURL: profile.apiBaseURL, webOrigin: profile.webBaseURL.absoluteString,
                        sessionID: "", webSocketToken: "", anonymousID: AnonymousFreeUsageService.shared.anonymousId)
                }
                guard owner != nil else { throw AudioRealtimeTranscriptionError.authenticationUnavailable }
                let grant: LegacySocketGrantRecord
                do {
                    grant = try await authManager.socketGrant(force: forceRefresh, needsRefresh: { tokenNeedsRefresh($0) })
                } catch {
                    throw AudioRealtimeTranscriptionError.authenticationUnavailable
                }
                guard authManager.state == .authenticated,
                      authManager.currentUser?.id == owner,
                      scope.isCurrent(in: OfflineStore.shared),
                      !usesChatPreferences || LocalModelStore.shared.recordingTranscriptionGeneration == selection.preferenceGeneration,
                      ServerProfile.current().apiBaseURL == profile.apiBaseURL,
                      authManager.sessionValidationState == .onlineAuthenticated,
                      let token = grant.wsToken,
                      !tokenNeedsRefresh(token) else {
                    throw AudioRealtimeTranscriptionError.authenticationUnavailable
                }
                return Authentication(
                    apiBaseURL: profile.apiBaseURL,
                    webOrigin: profile.webBaseURL.absoluteString,
                    sessionID: grant.sessionId,
                    webSocketToken: token
                )
            },
            purpose: purpose,
            localRuntime: usesChatPreferences ? selection.runtime : nil,
            localModelIdentifier: selection.route.localModelIdentifier ?? "whisper-large-v3-local",
            transcriptionDisabled: usesChatPreferences && selection.isDisabled,
            onTerminal: { [weak store] in await store?.unregisterRecordingTranscriptionOwner(clientOwner) },
            localScopeIsCurrent: { @MainActor [weak authManager] in
                authManager?.currentUser?.id == owner && scope.isCurrent(in: OfflineStore.shared) &&
                    ServerProfile.current().apiBaseURL == profile.apiBaseURL &&
                    LocalModelStore.shared.recordingTranscriptionGeneration == selection.preferenceGeneration
            },
            eventHandler: eventHandler
        )
        if usesChatPreferences && !selection.isDisabled {
            store.registerRecordingTranscriptionOwner(clientOwner, generation: selection.preferenceGeneration) { [weak client] in
                await client?.cancel()
            }
        }
        return client
    }

    func start(chatID: String? = nil) async throws {
        guard phase == .idle else { throw AudioRealtimeTranscriptionError.invalidState }
        if transcriptionDisabled {
            // Explicit Off records the attachment without live transcription,
            // authentication, PCM conversion, network transport or native inference.
            phase = .completed
            await eventHandler(.status(.completed))
            await releaseTerminalOwner()
            return
        }
        phase = .connecting
        pendingChatID = chatID
        await eventHandler(.status(.connecting))
        try await requireActiveStart()

        if localRuntime != nil {
            guard await localScopeIsCurrent() else { await cancel(); throw CancellationError() }
            phase = .ready
            await eventHandler(.status(.listening))
            return
        }

        let authentication: Authentication
        do {
            authentication = try await authenticationProvider(false)
        } catch is CancellationError {
            await cancel()
            throw CancellationError()
        } catch let error as AudioRealtimeTranscriptionError {
            await fail(error)
            throw error
        } catch {
            await fail(.authenticationUnavailable)
            throw AudioRealtimeTranscriptionError.authenticationUnavailable
        }

        do {
            try await requireActiveStart()
            let request = try Self.makeRequest(authentication: authentication, purpose: purpose)
            let activeTransport = transportFactory()
            transport = activeTransport
            try await activeTransport.connect(request)
            guard canContinueAuthenticationRetry else {
                // A suspended connect can complete after cancel() closed the
                // transport. Close the late connection before any audio flows.
                await activeTransport.close(code: 1_000, reason: Data("start cancelled".utf8))
                await cancel()
                throw CancellationError()
            }
            receiveTask = Task { [weak self] in
                await self?.receiveLoop()
            }
            scheduleReadinessTimeout()
        } catch is CancellationError {
            await cancel()
            throw CancellationError()
        } catch let error as AudioRealtimeTranscriptionError {
            await fail(error)
            throw error
        } catch {
            await fail(.connectionEndedEarly)
            throw AudioRealtimeTranscriptionError.connectionEndedEarly
        }
    }

    private func requireActiveStart() async throws {
        guard canContinueAuthenticationRetry else {
            if Task.isCancelled { await cancel() }
            throw CancellationError()
        }
    }

    func append(samples: [Float], sourceSampleRate: Double) async throws {
        if transcriptionDisabled { return }
        if localRuntime != nil {
            guard await localScopeIsCurrent() else { await cancel(); throw CancellationError() }
            guard phase == .ready else { throw AudioRealtimeTranscriptionError.invalidState }
            let samples = try Self.resampledPCM(samples, sourceSampleRate: sourceSampleRate)
            guard localSamples.count + samples.count <= Self.maximumLocalSamples else {
                await fail(.audioQueueFull)
                throw AudioRealtimeTranscriptionError.audioQueueFull
            }
            localSamples.append(contentsOf: samples)
            scheduleLocalDecode()
            return
        }
        let encoded = try Self.pcm16Base64(samples: samples, sourceSampleRate: sourceSampleRate)
        try await appendEncodedPCM(encoded)
    }

    func setChatID(_ chatID: String) async throws {
        guard !chatID.isEmpty, chatID.utf8.count <= 128 else { return }
        pendingChatID = chatID
        if localRuntime == nil && hasReceivedReady && (phase == .ready || phase == .finishing) {
            try await sendJSON(["type": "session.metadata", "chat_id": chatID])
        }
    }

    func finish() async {
        guard phase == .connecting || phase == .ready else { return }
        if localRuntime != nil {
            phase = .finishing
            scheduleCompletionTimeoutIfNeeded()
            scheduleLocalDecode()
            return
        }
        if phase == .connecting {
            phase = .finishing
            scheduleCompletionTimeoutIfNeeded()
            return
        }
        phase = .finishing
        scheduleCompletionTimeoutIfNeeded()
        await sendEndIfNeeded()
    }

    func cancel() async {
        // Multiple capture/forwarder cancellation paths can enter while the
        // first caller is draining native inference. Every caller must join it.
        if phase == .cancelled || phase == .failed {
            await stopLocalDecode()
            return
        }
        guard phase != .completed else { return }
        let canNotifyServer = hasReceivedReady && (phase == .ready || phase == .finishing)
        phase = .cancelled
        await stopLocalDecode()
        queuedAudio.removeAll(keepingCapacity: false)
        accumulatedTranscript = ""
        rawResult = nil
        if canNotifyServer {
            try? await sendJSON(["type": "session.cancel"])
        }
        await closeTransport(code: 1_000, reason: "cancelled")
        await releaseTerminalOwner()
        await eventHandler(.status(.cancelled))
    }

    private func scheduleLocalDecode() {
        guard localDecodeTask == nil, localRuntime != nil,
              phase == .finishing || localSamples.count >= Self.localChunkSamples else { return }
        localDecodeTask = Task { [weak self] in await self?.decodeLocalBuffer() }
    }

    private func decodeLocalBuffer() async {
        guard let localRuntime else { return }
        do {
            while phase == .ready || phase == .finishing {
                guard phase == .finishing || localSamples.count >= Self.localChunkSamples else { break }
                if localSamples.isEmpty { break }
                let count = min(Self.localChunkSamples, localSamples.count)
                let chunk = Array(localSamples.prefix(count))
                localSamples.removeFirst(count)
                guard await localScopeIsCurrent() else { await rejectLocalScopeFromDecode(); return }
                try Task.checkCancellation()
                let text = try await localRuntime.transcribe(chunk)
                try Task.checkCancellation()
                guard await localScopeIsCurrent() else { await rejectLocalScopeFromDecode(); return }
                guard phase == .ready || phase == .finishing else { return }
                if !text.isEmpty {
                    localTranscript += (localTranscript.isEmpty ? "" : " ") + text
                    await eventHandler(.transcript(localTranscript))
                }
            }
            localDecodeTask = nil
            if phase == .finishing {
                guard await localScopeIsCurrent() else { await rejectLocalScopeFromDecode(); return }
                let transcript = localTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
                let result = TranscriptionResult(transcript: transcript, language: nil, model: localModelIdentifier)
                await eventHandler(.transcriptionDone(result))
                // Terminal events release the app's recording reservation.
                // Release native ownership before publishing that boundary.
                await stopLocalDecode()
                try Task.checkCancellation()
                guard phase == .finishing else { return }
                guard await localScopeIsCurrent() else { await rejectLocalScopeFromDecode(); return }
                await complete(with: CorrectionResult(transcript: transcript, language: nil, model: result.model,
                    title: nil, transcriptOriginal: transcript, transcriptCorrected: nil,
                    useCorrected: false, correctionModel: nil))
            }
        } catch {
            localDecodeTask = nil
            if phase != .cancelled && phase != .failed {
                await fail(.localTranscriptionFailed)
            }
        }
    }

    private func rejectLocalScopeFromDecode() async {
        localDecodeTask = nil
        // An external cancellation may already be awaiting this decode task.
        // Return to its drain instead of joining it from the task it owns.
        guard phase == .ready || phase == .finishing else { return }
        await cancel()
    }

    private var localStopTask: Task<Void, Never>?
    #if DEBUG
    var localDrainStartedForTesting: Bool { localStopTask != nil }
    #endif
    private func stopLocalDecode() async {
        if let localStopTask { await localStopTask.value; return }
        let decoding = localDecodeTask
        decoding?.cancel()
        let runtime = localRuntime
        // Join one drain/unload operation across all capture and forwarder
        // callers. Internal decode cancellation clears its task before entry.
        let stop = Task {
            await decoding?.value
            _ = await runtime?.unload()
        }
        localStopTask = stop
        await stop.value
        localDecodeTask = nil
        localSamples.removeAll(); localTranscript = ""
    }

    // Bounded mono downsampling also used by the local-only route. No encoding,
    // request construction or authentication occurs for local capture.
    static func resampledPCM(_ samples: [Float], sourceSampleRate: Double) throws -> [Float] {
        guard !samples.isEmpty, sourceSampleRate.isFinite, sourceSampleRate >= 8_000,
              samples.count <= 262_144 else { throw AudioRealtimeTranscriptionError.invalidAudioFormat }
        let ratio = sourceSampleRate / 16_000
        let count = max(1, Int(floor(Double(samples.count) / ratio)))
        return (0..<count).map { index in
            let start = min(samples.count - 1, Int(Double(index) * ratio))
            let end = min(samples.count, max(start + 1, Int(Double(index + 1) * ratio)))
            let sum = samples[start..<end].reduce(Float.zero) { $0 + ($1.isFinite ? max(-1, min(1, $1)) : 0) }
            return sum / Float(end - start)
        }
    }

    private func appendEncodedPCM(_ audio: String) async throws {
        switch phase {
        case .connecting:
            guard queuedAudio.count < Self.maximumQueuedChunks else {
                await fail(.audioQueueFull)
                throw AudioRealtimeTranscriptionError.audioQueueFull
            }
            queuedAudio.append(audio)
        case .ready:
            try await sendJSON(["type": "input_audio.append", "audio": audio])
        default:
            throw AudioRealtimeTranscriptionError.invalidState
        }
    }

    private func receiveLoop() async {
        guard let transport else { return }
        do {
            while !Task.isCancelled {
                let text = try await transport.receive()
                try await handleServerMessage(text)
                if phase == .completed || phase == .cancelled || phase == .failed { return }
            }
        } catch is CancellationError {
            return
        } catch let error as AudioRealtimeTranscriptionError {
            if await retryConnectionBeforeReady() { return }
            await fail(error)
        } catch {
            if await retryConnectionBeforeReady() { return }
            await fail(.connectionEndedEarly)
        }
    }

    /// Match the browser client: a rejected/closed first handshake gets one
    /// forced session refresh while the already captured PCM remains queued.
    /// This is deliberately limited to the pre-ready phase so a provider failure
    /// after streaming starts cannot duplicate billable audio.
    private func retryConnectionBeforeReady() async -> Bool {
        guard !hasReceivedReady,
              !authenticationRetryStarted,
              phase == .connecting || phase == .finishing else { return false }
        authenticationRetryStarted = true
        readinessTimeoutTask?.cancel()
        readinessTimeoutTask = nil
        let previousTransport = transport
        transport = nil
        await previousTransport?.close(code: 1_000, reason: Data("refreshing authentication".utf8))
        guard canContinueAuthenticationRetry else { return false }

        var replacementTransport: (any AudioRealtimeSocketTransport)?
        do {
            let authentication = try await authenticationProvider(true)
            guard canContinueAuthenticationRetry else { return false }
            let request = try Self.makeRequest(authentication: authentication, purpose: purpose)
            let replacement = transportFactory()
            replacementTransport = replacement
            try await replacement.connect(request)
            guard canContinueAuthenticationRetry else {
                await replacement.close(code: 1_000, reason: Data("retry cancelled".utf8))
                return false
            }
            transport = replacement
            receiveTask = Task { [weak self] in
                await self?.receiveLoop()
            }
            scheduleReadinessTimeout()
            return true
        } catch {
            await replacementTransport?.close(code: 1_000, reason: Data("retry failed".utf8))
            return false
        }
    }

    private var canContinueAuthenticationRetry: Bool {
        !Task.isCancelled && !hasReceivedReady && (phase == .connecting || phase == .finishing)
    }

    private func handleServerMessage(_ text: String) async throws {
        guard let data = text.data(using: .utf8),
              let message = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = message["type"] as? String else {
            throw AudioRealtimeTranscriptionError.invalidServerMessage
        }

        switch type {
        case "session.ready":
            guard phase == .connecting || phase == .finishing else { return }
            hasReceivedReady = true
            readinessTimeoutTask?.cancel()
            readinessTimeoutTask = nil
            let finishWasRequested = phase == .finishing
            phase = .ready
            await eventHandler(.status(.listening))
            let buffered = queuedAudio
            queuedAudio.removeAll(keepingCapacity: false)
            for audio in buffered {
                try await sendJSON(["type": "input_audio.append", "audio": audio])
            }
            if let pendingChatID {
                try await sendJSON(["type": "session.metadata", "chat_id": pendingChatID])
            }
            if finishWasRequested {
                phase = .finishing
                await sendEndIfNeeded()
            }

        case "transcription.text.delta", "text.delta":
            guard phase != .completed, phase != .cancelled, phase != .failed else { return }
            accumulatedTranscript += message["text"] as? String ?? ""
            await eventHandler(.transcript(accumulatedTranscript.trimmingCharacters(in: .whitespacesAndNewlines)))

        case "transcription.done":
            guard rawResult == nil else { return }
            scheduleCompletionTimeoutIfNeeded()
            let transcript = (message["transcript"] as? String ?? accumulatedTranscript)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            accumulatedTranscript = transcript
            let result = TranscriptionResult(
                transcript: transcript,
                language: Self.nonemptyString(message["language"]),
                model: Self.nonemptyString(message["model"]) ?? Self.model
            )
            rawResult = result
            await eventHandler(.transcript(transcript))
            await eventHandler(.transcriptionDone(result))

        case "correction.started":
            guard rawResult != nil, !correctionSettled else { return }
            await eventHandler(.status(.correcting))

        case "correction.done":
            guard let rawResult, !correctionSettled else { return }
            correctionSettled = true
            let corrected = Self.nonemptyString(message["transcript"])
            let result = CorrectionResult(
                transcript: corrected ?? rawResult.transcript,
                language: rawResult.language,
                model: rawResult.model,
                title: Self.nonemptyString(message["title"]),
                transcriptOriginal: rawResult.transcript,
                transcriptCorrected: corrected,
                useCorrected: true,
                correctionModel: Self.nonemptyString(message["correction_model"])
            )
            await complete(with: result)

        case "correction.failed":
            guard let rawResult, !correctionSettled else { return }
            correctionSettled = true
            let result = CorrectionResult(
                transcript: rawResult.transcript,
                language: rawResult.language,
                model: rawResult.model,
                title: nil,
                transcriptOriginal: rawResult.transcript,
                transcriptCorrected: nil,
                useCorrected: false,
                correctionModel: nil
            )
            await complete(with: result)

        case "session.error":
            if purpose == .reportIssue, message["code"] as? String == "daily_limit" {
                throw AudioRealtimeTranscriptionError.reportDictationDailyLimit
            }
            throw AudioRealtimeTranscriptionError.serverFailure

        default:
            return
        }
    }

    private func complete(with result: CorrectionResult) async {
        guard phase != .completed, phase != .cancelled, phase != .failed else { return }
        phase = .completed
        await eventHandler(.correctionDone(result))
        await eventHandler(.status(.completed))
        accumulatedTranscript = ""
        rawResult = nil
        await closeTransport(code: 1_000, reason: "complete")
        await releaseTerminalOwner()
    }

    private func sendEndIfNeeded() async {
        guard !didSendEnd else { return }
        didSendEnd = true
        do {
            try await sendJSON(["type": "input_audio.end"])
        } catch {
            await fail(.connectionEndedEarly)
        }
    }

    private func sendJSON(_ value: [String: String]) async throws {
        guard let transport else { throw AudioRealtimeTranscriptionError.notConnected }
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        guard let text = String(data: data, encoding: .utf8) else {
            throw AudioRealtimeTranscriptionError.invalidServerMessage
        }
        try await transport.send(text)
    }

    private func fail(_ error: AudioRealtimeTranscriptionError) async {
        guard phase != .completed, phase != .cancelled, phase != .failed else { return }
        phase = .failed
        await stopLocalDecode()
        queuedAudio.removeAll(keepingCapacity: false)
        accumulatedTranscript = ""
        rawResult = nil
        await closeTransport(code: 1_011, reason: "failed")
        await releaseTerminalOwner()
        await eventHandler(.status(.failed(error)))
    }

    private func releaseTerminalOwner() async {
        guard !terminalOwnerReleased else { return }
        terminalOwnerReleased = true
        await onTerminal()
    }

    private func closeTransport(code: Int, reason: String) async {
        receiveTask?.cancel()
        receiveTask = nil
        readinessTimeoutTask?.cancel()
        readinessTimeoutTask = nil
        completionTimeoutTask?.cancel()
        completionTimeoutTask = nil
        let activeTransport = transport
        transport = nil
        await activeTransport?.close(code: code, reason: Data(reason.utf8))
    }

    private func scheduleReadinessTimeout() {
        readinessTimeoutTask?.cancel()
        readinessTimeoutTask = Task { [weak self] in
            do {
                try await Task.sleep(for: Self.readinessTimeout)
            } catch {
                return
            }
            await self?.deadlineElapsed(.readiness)
        }
    }

    private func scheduleCompletionTimeoutIfNeeded() {
        guard completionTimeoutTask == nil else { return }
        completionTimeoutTask = Task { [weak self] in
            do {
                try await Task.sleep(for: Self.completionTimeout)
            } catch {
                return
            }
            await self?.deadlineElapsed(.completion)
        }
    }

    func deadlineElapsed(_ deadline: Deadline) async {
        switch deadline {
        case .readiness:
            guard !hasReceivedReady && (phase == .connecting || phase == .finishing) else { return }
            await fail(.connectionTimedOut)
        case .completion:
            guard phase == .finishing || (rawResult != nil && !correctionSettled) else { return }
            await fail(localRuntime == nil ? .connectionTimedOut : .localTranscriptionFailed)
        }
    }

    static func tokenNeedsRefresh(_ token: String?, now: Date = Date()) -> Bool {
        guard let token, !token.isEmpty else { return true }
        let parts = token.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false)
        // Keep compatibility with opaque development tokens. Production HMAC
        // tokens always use <token_hash>:<expiry>:<signature>.
        guard parts.count == 3 else { return false }
        guard let expiry = TimeInterval(parts[1]) else { return true }
        return expiry <= now.timeIntervalSince1970 + tokenRefreshLeeway
    }

    static func makeRequest(authentication: Authentication, purpose: Purpose = .chat) throws -> URLRequest {
        let anonymousReport = purpose == .reportIssue && authentication.sessionID.isEmpty && authentication.webSocketToken.isEmpty
        let guestID = purpose == .chat ? authentication.anonymousID : nil
        guard anonymousReport || guestID != nil || !tokenNeedsRefresh(authentication.webSocketToken),
              var components = URLComponents(url: authentication.apiBaseURL, resolvingAgainstBaseURL: false) else {
            throw AudioRealtimeTranscriptionError.authenticationUnavailable
        }
        components.scheme = components.scheme == "http" ? "ws" : "wss"
        components.path = "/v1/apps/audio/realtime-transcription"
        if let guestID {
            components.queryItems = [URLQueryItem(name: "anonymous_id", value: guestID)]
        } else if anonymousReport {
            components.queryItems = nil
        } else {
            components.queryItems = [
                URLQueryItem(name: "sessionId", value: authentication.sessionID),
                URLQueryItem(name: "token", value: authentication.webSocketToken),
            ]
            if purpose == .reportIssue {
                components.queryItems?.append(URLQueryItem(name: "purpose", value: "report_issue"))
            }
        }
        guard let url = components.url else { throw AudioRealtimeTranscriptionError.authenticationUnavailable }
        var request = URLRequest(url: url)
        request.timeoutInterval = 30
        // The signed grant comes from the core. The legacy shared cookie jar
        // can still contain a previous login, which the server would check first.
        request.httpShouldHandleCookies = false
        request.setValue(authentication.webOrigin, forHTTPHeaderField: "Origin")
        APIClient.nativeClientHeaders.forEach { key, value in
            request.setValue(value, forHTTPHeaderField: key)
        }
        return request
    }

    static func pcm16Base64(samples: [Float], sourceSampleRate: Double) throws -> String {
        guard !samples.isEmpty, sourceSampleRate.isFinite, sourceSampleRate > 0 else {
            throw AudioRealtimeTranscriptionError.invalidAudioFormat
        }
        let output: [Float]
        if sourceSampleRate == Double(targetSampleRate) {
            output = samples
        } else {
            let ratio = sourceSampleRate / Double(targetSampleRate)
            let outputCount = max(1, Int(floor(Double(samples.count) / ratio)))
            output = (0..<outputCount).map { outputIndex in
                let start = Int(floor(Double(outputIndex) * ratio))
                let proposedEnd = Int(floor(Double(outputIndex + 1) * ratio))
                let end = min(samples.count, max(start + 1, proposedEnd))
                guard start < samples.count, start < end else { return 0 }
                let sum = samples[start..<end].reduce(Float.zero, +)
                return sum / Float(end - start)
            }
        }
        var data = Data(capacity: output.count * MemoryLayout<Int16>.size)
        guard output.count * MemoryLayout<Int16>.size <= maximumChunkBytes else {
            throw AudioRealtimeTranscriptionError.invalidAudioFormat
        }
        for rawSample in output {
            let sample = rawSample.isFinite ? max(-1, min(1, rawSample)) : 0
            let scaled = sample < 0 ? sample * 32_768 : sample * 32_767
            var littleEndian = Int16(scaled).littleEndian
            withUnsafeBytes(of: &littleEndian) { data.append(contentsOf: $0) }
        }
        return data.base64EncodedString()
    }

    private static func nonemptyString(_ value: Any?) -> String? {
        guard let value = value as? String, !value.isEmpty else { return nil }
        return value
    }

}
