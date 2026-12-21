// Specification: specifications/features/issue-reporting/specification.yml
// Assertions: issue-reporting.logs.apple-startup-pilot

import Foundation
#if canImport(MetricKit)
import MetricKit
#endif

/// The release timing pilot uses a dedicated payload and never uses the
/// console log collector. All timestamps are relative to a monotonic origin.
@MainActor
enum NativeStartupTimings {
    enum Step: String, Encodable, Hashable, Sendable {
        case appInitFinished = "app-init-finished"
        case rootTaskStarted = "root-task-started"
        case coreStartInvoked = "core-start-invoked"
        case cachedChatListReceived = "cached-chat-list-received"
        case cachedProfileReady = "cached-profile-ready"
        case cachedScopeActivated = "cached-scope-activated"
        case freshProfileReady = "fresh-profile-ready"
        case freshScopeActivated = "fresh-scope-activated"
        case mainShellInit = "main-shell-init"
        case firstRowAppeared = "first-row-appeared"
        case socketOpened = "socket-opened"
        case firstSyncBatchStarted = "first-sync-batch-started"
        case firstSyncBatchDecoded = "first-sync-batch-decoded"
        case firstSyncBatchPublished = "first-sync-batch-published"
        case initialSyncComplete = "initial-sync-complete"
        case chatHistoryTaskStarted = "chat-history-task-started"
        case chatLoadStarted = "chat-load-started"
        case chatFirstMessageAppeared = "chat-first-message-appeared"
        case resumeHandlerStarted = "resume-handler-started"
        case resumeAccountChecked = "resume-account-checked"
        case resumeWelcomeWorkScheduled = "resume-welcome-work-scheduled"
        case resumeSyncActivated = "resume-sync-activated"
        case resumeHandlerReturned = "resume-handler-returned"
        case resumeMainQueueTurn = "resume-main-queue-turn"
    }

    struct Timing: Encodable, Sendable {
        let step: Step
        let elapsedMS: Int

        enum CodingKeys: String, CodingKey {
            case step
            case elapsedMS = "elapsed_ms"
        }
    }

    struct Timeline: Encodable, Sendable {
        let timings: [Timing]
    }

    private struct Consent: Codable {
        let accountID: String
        let expiresAt: Date
    }

    private struct Lease: Decodable {
        let remainingSeconds: Int
    }

    private struct UploadContext: Equatable {
        let accountID: String
        let scope: UUID

        @MainActor var isCurrent: Bool {
            AuthManager.captureNetworkAuthority()?.accountID == accountID
                && OfflineStore.shared.scopeGeneration == scope
                && ServerProfile.current() == .development
        }
    }

    nonisolated private static let key = "openmates.apple-startup-timings.consent"
    private static let path = "/v1/settings/apple-startup-timings"
    private static let maxDurationMS = 120_000
    private static var launchStart: ContinuousClock.Instant?
    private static var consent: Consent?
    private static var readLaunchConsent = false
    private static var leaseRequest: UploadContext?
    private static var uploadContext: UploadContext?
    private static var sentLaunch = false
    private static var sentChat = false
    private static var backgrounded = false
    private static var resumeStart: ContinuousClock.Instant?
    private static var resumeTimings: [Timing] = []
    private static var pendingMetricReports: [NativePilotMetricReport] = []
    private static var sendingMetricReport = false
    private static var selectedChat: (id: String, start: ContinuousClock.Instant)?
    private static var launchTimings: [Timing] = []
    private static var chatTimings: [Timing] = []

    static var isCapturing: Bool {
        consent.map { $0.expiresAt > Date() } ?? false
    }

    nonisolated static func canCollectMetricKit() -> Bool {
        guard ServerProfile.current() == .development,
              let data = UserDefaults.standard.data(forKey: key),
              let saved = try? JSONDecoder().decode(Consent.self, from: data) else { return false }
        return saved.expiresAt > Date()
    }

    static func beginLaunch() {
        guard !readLaunchConsent else { return }
        readLaunchConsent = true
        let start = ContinuousClock.now
        guard ServerProfile.current() == .development,
              let data = UserDefaults.standard.data(forKey: key),
              let saved = try? JSONDecoder().decode(Consent.self, from: data),
              saved.expiresAt > Date() else { return }
        consent = saved
        launchStart = start
    }

    static func mark(_ step: Step) {
        guard isCapturing, !sentLaunch, let launchStart else { return }
        append(step, since: launchStart, to: &launchTimings)
    }

    static func beginChat(_ chatID: String) {
        guard isCapturing, !sentChat else { return }
        selectedChat = (chatID, .now)
        chatTimings.removeAll(keepingCapacity: true)
    }

    static func markChat(_ step: Step, chatID: String) {
        guard isCapturing, !sentChat, let selectedChat, selectedChat.id == chatID else { return }
        append(step, since: selectedChat.start, to: &chatTimings)
        if step == .chatFirstMessageAppeared { flushChatIfReadable() }
    }

    static func enteredBackground() {
        backgrounded = true
    }

    static func startResume() {
        guard backgrounded else { return }
        backgrounded = false
        guard isCapturing else { return }
        flushMetricKitIfReady()
        resumeTimings.removeAll(keepingCapacity: true)
        resumeStart = .now
        markResume(.resumeHandlerStarted)
    }

    static func markResume(_ step: Step) {
        guard isCapturing, let resumeStart else { return }
        append(step, since: resumeStart, to: &resumeTimings)
    }

    static func finishResume() {
        guard let start = resumeStart else { return }
        markResume(.resumeHandlerReturned)
        DispatchQueue.main.async {
            guard resumeStart == start else { return }
            guard let context = uploadContext, context.isCurrent else {
                resumeStart = nil
                resumeTimings.removeAll()
                return
            }
            markResume(.resumeMainQueueTurn)
            let timeline = Timeline(timings: resumeTimings)
            resumeStart = nil
            resumeTimings.removeAll()
            Task { _ = await send(timeline, context: context) }
        }
    }

    static func accountDidChange(to accountID: String?) {
        guard let consent, consent.accountID != accountID else { return }
        clearConsent()
    }

    private static func append(_ step: Step, since start: ContinuousClock.Instant, to timings: inout [Timing]) {
        guard !timings.contains(where: { $0.step == step }) else { return }
        let duration = start.duration(to: .now).components
        let ms = duration.seconds * 1_000 + duration.attoseconds / 1_000_000_000_000_000
        guard (0...Int64(maxDurationMS)).contains(ms) else { return }
        timings.append(Timing(step: step, elapsedMS: Int(ms)))
    }

    /// Fetch consent after admitted sign-in. A new grant enables chat and
    /// resume samples immediately. Cold startup begins on the next launch.
    static func refreshAfterAdmission(accountID: String) {
        let context = UploadContext(accountID: accountID, scope: OfflineStore.shared.scopeGeneration)
        guard context.isCurrent, leaseRequest != context else { return }
        leaseRequest = context
        Task {
            do {
                let lease: Lease = try await APIClient.shared.request(.get, path: path,
                    serverProfile: .development, expectedAccountID: accountID, expectedScope: context.scope)
                guard context.isCurrent else {
                    if leaseRequest == context { leaseRequest = nil }
                    return
                }
                guard (1...604_800).contains(lease.remainingSeconds) else {
                    clearConsent()
                    return
                }
                let saved = Consent(accountID: accountID,
                    expiresAt: Date().addingTimeInterval(TimeInterval(lease.remainingSeconds)))
                UserDefaults.standard.set(try JSONEncoder().encode(saved), forKey: key)
                consent = saved
                uploadContext = context
                flushChatIfReadable()
                flushMetricKitIfReady()
                guard launchStart != nil, !sentLaunch else { return }
                // Include startup catch-up without limiting when a chat can
                // be opened or delaying the chat sample.
                try await Task.sleep(for: .seconds(45))
                guard isCapturing, context.isCurrent else { return }
                let timeline = Timeline(timings: launchTimings)
                sentLaunch = true
                launchTimings.removeAll()
                guard !timeline.timings.isEmpty else { return }
                _ = await send(timeline, context: context)
            } catch APIError.httpError(status: 403, message: _) {
                if context.isCurrent { clearConsent() }
            } catch APIError.httpError(status: 404, message: _) {
                if context.isCurrent { clearConsent() }
            } catch {
                if leaseRequest == context { leaseRequest = nil }
                NativeDiagnostics.event("startup_timing_request_failed", category: "startup_timing", level: .debug)
            }
        }
    }

    private static func flushChatIfReadable() {
        guard !sentChat, chatTimings.contains(where: { $0.step == .chatFirstMessageAppeared }),
              let context = uploadContext, context.isCurrent else { return }
        let timeline = Timeline(timings: chatTimings)
        sentChat = true
        selectedChat = nil
        chatTimings.removeAll()
        Task {
            if !(await send(timeline, context: context)), context.isCurrent { sentChat = false }
        }
    }

    private static func send<Payload: Encodable & Sendable>(_ payload: Payload, context: UploadContext) async -> Bool {
        guard isCapturing, context.isCurrent else { return false }
        do {
            _ = try await APIClient.shared.request(.post, path: path, serverProfile: .development,
                body: payload, expectedAccountID: context.accountID, expectedScope: context.scope)
            return true
        } catch APIError.httpError(status: 403, message: _) {
            if context.isCurrent { clearConsent() }
        } catch {
            NativeDiagnostics.event("startup_timing_upload_failed", category: "startup_timing", level: .debug)
        }
        return false
    }

    static func receiveMetricKit(_ report: NativePilotMetricReport) {
        guard isCapturing, !report.hangs.isEmpty || !report.launchMetrics.isEmpty else { return }
        if pendingMetricReports.count == 4 { pendingMetricReports.removeFirst() }
        pendingMetricReports.append(report)
        flushMetricKitIfReady()
    }

    private static func flushMetricKitIfReady() {
        guard !sendingMetricReport, let context = uploadContext, context.isCurrent,
              !pendingMetricReports.isEmpty else { return }
        sendingMetricReport = true
        Task {
            defer { sendingMetricReport = false }
            while isCapturing, context.isCurrent, !pendingMetricReports.isEmpty {
                let report = pendingMetricReports.removeFirst()
                guard await send(report, context: context) else {
                    if isCapturing, context.isCurrent, pendingMetricReports.count < 4 {
                        pendingMetricReports.insert(report, at: 0)
                    }
                    return
                }
            }
        }
    }

    private static func clearConsent() {
        UserDefaults.standard.removeObject(forKey: key)
        consent = nil
        discardMeasurements()
    }

    private static func discardMeasurements() {
        sentLaunch = false
        sentChat = false
        launchStart = nil
        uploadContext = nil
        resumeStart = nil
        resumeTimings.removeAll()
        launchTimings.removeAll()
        chatTimings.removeAll()
        selectedChat = nil
        pendingMetricReports.removeAll()
    }
}

struct NativePilotMetricReport: Encodable, Sendable {
    struct Frame: Encodable, Sendable {
        let binaryUuid: UUID
        let offset: Int
        let depth: Int
    }

    struct Hang: Encodable, Sendable {
        let durationMs: Int
        let frames: [Frame]
    }

    struct LaunchBucket: Encodable, Sendable {
        let kind: String
        let startMs: Int
        let endMs: Int
        let count: Int
    }

    var hangs: [Hang] = []
    var launchMetrics: [LaunchBucket] = []

    /// Keep a bounded attributed stack for symbolication. Numeric offsets and
    /// binary UUIDs are enough without absolute addresses or binary paths.
    static func stack(from data: Data) -> [Frame] {
        guard data.count <= 512_000,
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              // MXCallStackTree.jsonRepresentation() is the tree itself; full payload JSON nests it.
              let threads = ((root["callStackTree"] as? [String: Any]) ?? root)["callStacks"] as? [[String: Any]],
              let thread = threads.first(where: { $0["threadAttributed"] as? Bool == true }) ?? threads.first,
              let roots = thread["callStackRootFrames"] as? [[String: Any]] else { return [] }
        var frames: [Frame] = []
        func visit(_ nodes: [[String: Any]], depth: Int) {
            guard depth < 64 else { return }
            for node in nodes.prefix(64) {
                guard frames.count < 64 else { return }
                if let id = (node["binaryUUID"] as? String).flatMap(UUID.init(uuidString:)),
                   let offset = node["offsetIntoBinaryTextSegment"] as? Int,
                   (0...(1 << 40)).contains(offset) {
                    frames.append(.init(binaryUuid: id, offset: offset, depth: depth))
                }
                if let children = node["subFrames"] as? [[String: Any]] {
                    visit(children, depth: depth + 1)
                }
            }
        }
        visit(roots, depth: 0)
        return frames
    }
}

#if canImport(MetricKit)
extension NativePilotMetricReport {
    init(_ payload: MXDiagnosticPayload) {
        hangs = (payload.hangDiagnostics ?? []).prefix(4).compactMap { hang in
            let duration = NativePerformanceSignals.milliseconds(hang.hangDuration)
            guard (0...120_000).contains(duration) else { return nil }
            return Hang(durationMs: duration, frames: Self.stack(from: hang.callStackTree.jsonRepresentation()))
        }
    }

    init(_ payload: MXMetricPayload) {
        let launches = payload.applicationLaunchMetrics
        launchMetrics = Self.buckets(launches?.histogrammedTimeToFirstDraw, kind: "first-draw")
        #if os(iOS)
        launchMetrics += Self.buckets(launches?.histogrammedApplicationResumeTime, kind: "resume")
        #endif
    }

    private static func buckets(_ histogram: MXHistogram<UnitDuration>?, kind: String) -> [LaunchBucket] {
        NativePerformanceSignals.buckets(histogram).filter {
            (0...120_000).contains($0.startMS) && ($0.startMS...120_000).contains($0.endMS)
                && (1...1_000_000).contains($0.count)
        }.prefix(16).map {
            LaunchBucket(kind: kind, startMs: $0.startMS, endMs: $0.endMS, count: $0.count)
        }
    }
}
#endif
