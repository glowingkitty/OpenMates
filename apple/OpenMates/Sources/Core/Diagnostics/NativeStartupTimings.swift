// Specification: specifications/features/issue-reporting/specification.yml
// Assertions: issue-reporting.logs.apple-startup-pilot

import Foundation

/// The release timing pilot uses a dedicated payload and never uses the
/// console log collector. All timestamps are relative to a monotonic origin.
@MainActor
enum NativeStartupTimings {
    enum Step: String, Encodable, Hashable {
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
    }

    struct Timing: Encodable {
        let step: Step
        let elapsedMS: Int

        enum CodingKeys: String, CodingKey {
            case step
            case elapsedMS = "elapsed_ms"
        }
    }

    struct Timeline: Encodable {
        let timings: [Timing]
    }

    private struct Consent: Codable {
        let accountID: String
        let expiresAt: Date
    }

    private struct Lease: Decodable {
        let remainingSeconds: Int
    }

    private static let key = "openmates.apple-startup-timings.consent"
    private static let path = "/v1/settings/apple-startup-timings"
    private static let maxDurationMS = 120_000
    private static var launchStart: ContinuousClock.Instant?
    private static var consent: Consent?
    private static var readLaunchConsent = false
    private static var startedRequest = false
    private static var sentLaunch = false
    private static var selectedChat: (id: String, start: ContinuousClock.Instant)?
    private static var launchTimings: [Timing] = []
    private static var chatTimings: [Timing] = []

    static var isCapturing: Bool {
        guard !sentLaunch, let consent, consent.expiresAt > Date() else { return false }
        return true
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
        guard isCapturing, let launchStart else { return }
        append(step, since: launchStart, to: &launchTimings)
    }

    static func beginChat(_ chatID: String) {
        guard isCapturing, selectedChat == nil else { return }
        selectedChat = (chatID, .now)
    }

    static func markChat(_ step: Step, chatID: String) {
        guard isCapturing, let selectedChat, selectedChat.id == chatID else { return }
        append(step, since: selectedChat.start, to: &chatTimings)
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

    /// Fetches consent after admitted sign-in. A new grant starts measurement
    /// on the next launch so earlier activity cannot enter the pilot.
    static func refreshAfterAdmission(accountID: String) {
        guard ServerProfile.current() == .development, !startedRequest,
              AuthManager.captureNetworkAuthority()?.accountID == accountID else { return }
        startedRequest = true
        let scope = OfflineStore.shared.scopeGeneration
        Task {
            do {
                let lease: Lease = try await APIClient.shared.request(.get, path: path,
                    serverProfile: .development, expectedAccountID: accountID, expectedScope: scope)
                guard AuthManager.captureNetworkAuthority()?.accountID == accountID,
                      OfflineStore.shared.scopeGeneration == scope else { return }
                guard (1...604_800).contains(lease.remainingSeconds) else {
                    clearConsent()
                    return
                }
                let saved = Consent(accountID: accountID,
                    expiresAt: Date().addingTimeInterval(TimeInterval(lease.remainingSeconds)))
                UserDefaults.standard.set(try JSONEncoder().encode(saved), forKey: key)
                guard consent?.accountID == accountID, isCapturing else {
                    discardMeasurements()
                    return
                }
                // Allow the initial sync and first explicit selection to
                // progress without putting an upload on the startup path.
                try await Task.sleep(for: .seconds(45))
                guard isCapturing, AuthManager.captureNetworkAuthority()?.accountID == accountID,
                      OfflineStore.shared.scopeGeneration == scope else {
                    discardMeasurements()
                    return
                }
                let timeline = Timeline(timings: launchTimings + chatTimings)
                discardMeasurements()
                guard !timeline.timings.isEmpty else { return }
                _ = try await APIClient.shared.request(.post, path: path, serverProfile: .development,
                    body: timeline, expectedAccountID: accountID, expectedScope: scope)
            } catch APIError.httpError(status: 403, message: _) {
                clearConsent()
            } catch APIError.httpError(status: 404, message: _) {
                clearConsent()
            } catch {
                discardMeasurements()
                NativeDiagnostics.event("startup_timing_request_failed", category: "startup_timing", level: .debug)
            }
        }
    }

    private static func clearConsent() {
        UserDefaults.standard.removeObject(forKey: key)
        consent = nil
        discardMeasurements()
    }

    private static func discardMeasurements() {
        sentLaunch = true
        launchTimings.removeAll()
        chatTimings.removeAll()
        selectedChat = nil
    }
}
