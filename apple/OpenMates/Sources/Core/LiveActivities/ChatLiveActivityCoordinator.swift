#if os(iOS)
@preconcurrency import ActivityKit
import Foundation
import UIKit

@MainActor
final class ChatLiveActivityCoordinator {
    static let shared = ChatLiveActivityCoordinator()
    private typealias RunningActivity = Activity<ChatLiveActivityAttributes>

    struct Registration: Codable, Equatable, Sendable {
        let capability: String
        let deviceID: String
        let accountID: String
        let apiURL: URL
    }

    private struct DeviceRow: Decodable, Sendable {
        let chatID: String
        let runID: String
        let startedAt: Int
        let allowTitle: Bool
    }

    private struct Snapshot: Decodable, Sendable {
        let rows: [DeviceRow]
        let content: ChatLiveActivityAttributes.ContentState
    }

    private struct TokenUpdate: Encodable {
        let activityID: String
        let token: String?
        let dismissed: Bool
    }

    private struct StopRequest: Encodable {
        let chatID: String
        let runID: String
        let startedAt: Int
    }

    private enum RequestError: Error { case unavailable, rejected }
    private static let registrationKey = "running-chats.live-activity.registration-v1"
    private static let confirmationInterval: TimeInterval = 4
    private var registration: Registration?
    private var observers: [Task<Void, Never>] = []
    private var activityObservers: [Task<Void, Never>] = []
    private var activityID: String?
    private var lastUpload: String?
    private var foregroundStart: Task<Void, Never>?
    private var generation = UUID()
    private let network = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)

    var pushToStartToken: String? {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
        return RunningActivity.pushToStartToken.map(Self.hex)
    }

    func launch() {
        guard observers.isEmpty else { return }
        if let bytes = try? KeychainHelper.load(key: Self.registrationKey),
           let saved = try? JSONDecoder().decode(Registration.self, from: bytes),
           saved.apiURL == ServerConfiguration.current.apiBaseURL {
            registration = saved
        }
        observeExistingActivity()
        observers.append(Task { [weak self] in
            for await activity in RunningActivity.activityUpdates {
                guard let self, !Task.isCancelled else { return }
                self.observe(activity)
            }
        })
        observers.append(Task { [weak self] in
            for await _ in RunningActivity.pushToStartTokenUpdates {
                guard let self, !Task.isCancelled else { return }
                self.notifyWebRegistrationChanged()
            }
        })
        observers.append(Task { [weak self] in
            for await enabled in ActivityAuthorizationInfo().activityEnablementUpdates {
                guard let self, !Task.isCancelled else { return }
                if !enabled { await self.revoke() }
                self.notifyWebRegistrationChanged()
            }
        })
    }

    func bind(deviceID: String, accountID: String, capability: String) throws {
        let apiURL = ServerConfiguration.current.apiBaseURL
        guard apiURL.scheme == "https", UUID(uuidString: deviceID) != nil,
              UUID(uuidString: accountID) != nil, capability.utf8.count == 43 else {
            throw RequestError.unavailable
        }
        let next = Registration(capability: capability, deviceID: deviceID, accountID: accountID, apiURL: apiURL)
        if let current = registration,
           (current.accountID != next.accountID || current.apiURL != next.apiURL) {
            clear()
        }
        try KeychainHelper.save(key: Self.registrationKey, data: JSONEncoder().encode(next))
        registration = next
        generation = UUID()
        lastUpload = nil
        observeExistingActivity()
        Task { await refresh(allowLocalStart: true) }
    }

    func revoke() async {
        if let scope = registration {
            try? await data(scope, path: "registration", method: "DELETE", body: nil)
        }
        clear()
    }

    private func clear() {
        foregroundStart?.cancel()
        foregroundStart = nil
        registration = nil
        generation = UUID()
        activityID = nil
        lastUpload = nil
        activityObservers.forEach { $0.cancel() }
        activityObservers.removeAll()
        try? KeychainHelper.delete(key: Self.registrationKey)
        try? KeychainHelper.delete(key: ChatLiveActivityLocalSnapshot.keychainKey)
        for activity in RunningActivity.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    func foreground() {
        guard registration?.apiURL == ServerConfiguration.current.apiBaseURL else {
            if registration != nil { clear() }
            return
        }
        Task { await refresh(allowLocalStart: true) }
    }

    func pageReady() {
        Task { await refresh(allowLocalStart: true) }
    }

    func chatStarted() {
        guard UIApplication.shared.applicationState == .active else { return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            NativeDiagnostics.warning("Live Activities are disabled in iOS settings", category: "live_activities")
            return
        }
        guard foregroundStart == nil else { return }
        foregroundStart = Task { [weak self] in
            guard let self else { return }
            defer { self.foregroundStart = nil }
            // The chat acknowledgement can arrive just before the worker records
            // the first status. The server owns the fallback once iOS backgrounds us.
            for delay in [0, 250, 500, 1_000, 2_000] {
                if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
                guard !Task.isCancelled, UIApplication.shared.applicationState == .active else { return }
                await self.refresh(allowLocalStart: true)
                if self.currentActivity() != nil { return }
            }
        }
    }

    private func observeExistingActivity() {
        if let activity = currentActivity() { observe(activity) }
    }

    private func currentActivity() -> RunningActivity? {
        let visible = RunningActivity.activities.filter {
            $0.activityState == .active || $0.activityState == .stale
        }
        return visible.first(where: { $0.id == activityID }) ?? visible.last
    }

    private func observe(_ activity: RunningActivity) {
        guard activity.attributes.version == 1 else { return }
        // A delayed remote start must not displace our registered activity.
        if let activityID, activityID != activity.id,
           RunningActivity.activities.contains(where: { $0.id == activityID &&
               ($0.activityState == .active || $0.activityState == .stale) }) {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
            return
        }
        if activity.id != activityID {
            activityObservers.forEach { $0.cancel() }
            activityObservers.removeAll()
            activityID = activity.id
            lastUpload = nil
            activityObservers.append(Task { [weak self] in
                for await token in activity.pushTokenUpdates {
                    guard let self, !Task.isCancelled else { return }
                    await self.upload(activity: activity, token: Self.hex(token))
                }
            })
            activityObservers.append(Task { [weak self] in
                for await state in activity.activityStateUpdates {
                    guard let self, !Task.isCancelled else { return }
                    if state == .ended || state == .dismissed {
                        await self.finished(activity, dismissed: state == .dismissed)
                        return
                    }
                }
            })
            activityObservers.append(Task { [weak self] in
                var previous = activity.content.state.rows.map(\.startedAt)
                for await content in activity.contentUpdates {
                    guard let self, !Task.isCancelled else { return }
                    let rows = content.state.rows.map(\.startedAt)
                    guard rows != previous else { continue }
                    previous = rows
                    await self.refresh(allowLocalStart: false)
                }
            })
        }
        if let token = activity.pushToken, lastUpload != Self.hex(token) {
            Task { await upload(activity: activity, token: Self.hex(token)) }
        }
    }

    private func upload(activity: RunningActivity, token: String) async {
        guard let registration, activity.id == activityID, lastUpload != token else { return }
        let captured = generation
        do {
            try await request(registration, path: "token", method: "PUT",
                              body: JSONEncoder().encode(TokenUpdate(activityID: activity.id, token: token, dismissed: false)))
            guard captured == generation, activity.id == activityID else { return }
            lastUpload = token
            if UIApplication.shared.applicationState == .active { await refresh(allowLocalStart: false) }
        } catch {
            // Foreground reconciliation retries an unacknowledged or rotated token.
            NativeDiagnostics.warning("Live Activity update token was not acknowledged", category: "live_activities")
        }
    }

    private func finished(_ activity: RunningActivity, dismissed: Bool) async {
        guard activity.id == activityID else { return }
        activityID = nil
        lastUpload = nil
        try? KeychainHelper.delete(key: ChatLiveActivityLocalSnapshot.keychainKey)
        guard let registration else { return }
        try? await request(registration, path: "token", method: "PUT",
                           body: JSONEncoder().encode(TokenUpdate(activityID: activity.id, token: nil, dismissed: dismissed)))
    }

    private func refresh(allowLocalStart: Bool) async {
        guard let registration, ActivityAuthorizationInfo().areActivitiesEnabled,
              UIApplication.shared.applicationState == .active else { return }
        let captured = generation
        do {
            let bytes = try await data(registration, path: "snapshot", method: "GET", body: nil)
            let snapshot = try JSONDecoder().decode(Snapshot.self, from: bytes)
            guard captured == generation, UIApplication.shared.applicationState == .active else { return }
            var activity = currentActivity()
            if activity == nil, allowLocalStart, snapshot.content.total > 0 {
                try await request(registration, path: "claim", method: "POST", body: Data())
                guard captured == generation, UIApplication.shared.applicationState == .active else { return }
                do {
                    activity = try Self.requestActivity(state: snapshot.content, push: true)
                } catch {
                    // Report the error type and code only. Activity content stays local.
                    let code = (error as NSError).code
                    NativeDiagnostics.warning("ActivityKit request failed (code \(code))", category: "live_activities")
                    return
                }
            }
            guard let activity else { return }
            let rows = await localDetails(snapshot.rows, accountID: registration.accountID)
            guard captured == generation, RunningActivity.activities.contains(where: { $0.id == activity.id }) else { return }
            let local = ChatLiveActivityLocalSnapshot(activityID: activity.id, expiresAt: Date().addingTimeInterval(8 * 3600), rows: rows)
            try KeychainHelper.save(key: ChatLiveActivityLocalSnapshot.keychainKey, data: JSONEncoder().encode(local))
            var state = snapshot.content
            if (activity.content.state.confirmation?.deadline ?? 0) > Self.nowMillis {
                state.confirmation = activity.content.state.confirmation
            }
            await activity.update(ActivityContent(state: state, staleDate: Date().addingTimeInterval(180)))
            observe(activity)
        } catch {
            NativeDiagnostics.warning("Live Activity reconciliation unavailable", category: "live_activities")
        }
    }

    static func requestActivity(state: ChatLiveActivityAttributes.ContentState, push: Bool) throws
        -> Activity<ChatLiveActivityAttributes> {
        try Activity.request(
            attributes: ChatLiveActivityAttributes(version: 1),
            content: ActivityContent(state: state, staleDate: Date().addingTimeInterval(180)),
            pushType: push ? .token : nil
        )
    }

    private func localDetails(_ rows: [DeviceRow], accountID: String) async -> [ChatLiveActivityLocalDetails] {
        let display = await WebShellController.shared.liveChatDetails(chatIDs: rows.map(\.chatID), accountID: accountID)
        return rows.compactMap { row in
            guard let local = display[row.chatID] else { return nil }
            let detail = row.allowTitle ? local : [:]
            return ChatLiveActivityLocalDetails(
                chatID: row.chatID, runID: row.runID, startedAt: row.startedAt,
                title: detail["title"], category: detail["category"], icon: detail["icon"]
            )
        }
    }

    func open(activityID: String, startedAt: Int) {
        if let activity = RunningActivity.activities.first(where: { $0.id == activityID }),
           activity.content.state.confirmation != nil {
            Task {
                var state = activity.content.state
                state.confirmation = nil
                await activity.update(ActivityContent(state: state, staleDate: activity.content.staleDate))
            }
        }
        guard let registration, registration.apiURL == ServerConfiguration.current.apiBaseURL,
              let snapshot = ChatLiveActivityLocalSnapshot.load(activityID: activityID),
              let row = snapshot.details(for: startedAt),
              RunningActivity.activities.contains(where: { $0.id == activityID &&
                  $0.content.state.rows.contains(where: { $0.startedAt == startedAt }) }),
              let link = URL(string: "openmates://chat/" + row.chatID) else {
            if let link = URL(string: "openmates://running-chats") { ExternalLinkDeliveryCenter.shared.receive(link) }
            return
        }
        ExternalLinkDeliveryCenter.shared.receive(link)
    }

    func stop(activityID: String, startedAt: Int) async throws {
        guard let registration, let activity = RunningActivity.activities.first(where: { $0.id == activityID }),
              let row = activity.content.state.rows.first(where: { $0.startedAt == startedAt }),
              let details = ChatLiveActivityLocalSnapshot.load(activityID: activityID)?.details(for: startedAt)
        else { throw RequestError.unavailable }

        var state = activity.content.state
        if state.confirmStop(for: row, now: Date()) {
            await activity.update(ActivityContent(state: state, staleDate: activity.content.staleDate))
            try await request(registration, path: "stop", method: "POST",
                              body: JSONEncoder().encode(StopRequest(chatID: details.chatID, runID: details.runID, startedAt: startedAt)))
            return
        }

        guard let deadline = state.confirmation?.deadline else { return }
        await activity.update(ActivityContent(state: state, staleDate: activity.content.staleDate))
        Task {
            try? await Task.sleep(for: .seconds(Self.confirmationInterval))
            var current = activity.content.state
            guard current.confirmation?.deadline == deadline else { return }
            current.confirmation = nil
            await activity.update(ActivityContent(state: current, staleDate: activity.content.staleDate))
        }
    }

    private func notifyWebRegistrationChanged() {
        guard UIApplication.shared.applicationState == .active,
              AppInterfaceSettings.shared.mode == .web else { return }
        WebShellController.shared.notifyLiveActivityRegistrationChanged()
    }

    private func request(_ scope: Registration, path: String, method: String, body: Data) async throws {
        _ = try await data(scope, path: path, method: method, body: body)
    }

    private func data(_ scope: Registration, path: String, method: String, body: Data?) async throws -> Data {
        guard registration == scope, ServerConfiguration.current.apiBaseURL == scope.apiURL,
              scope.apiURL.scheme == "https" else { throw RequestError.unavailable }
        let captured = generation
        let url = scope.apiURL.appendingPathComponent("v1/notifications/live-activity")
            .appendingPathComponent(scope.deviceID).appendingPathComponent(path)
        var request = URLRequest(url: url, timeoutInterval: 12)
        request.httpMethod = method
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("OpenMates-Apple/LiveActivity", forHTTPHeaderField: "User-Agent")
        request.setValue("ios", forHTTPHeaderField: "X-OpenMates-Client")
        request.setValue(Bundle.main.bundleIdentifier, forHTTPHeaderField: "X-OpenMates-Bundle-Id")
        request.setValue(scope.capability, forHTTPHeaderField: "X-OpenMates-Activity-Registration")
        let (bytes, response) = try await network.data(for: request)
        guard captured == generation, (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw RequestError.rejected
        }
        return bytes
    }

    private static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }

    private static var nowMillis: Int { Int(Date().timeIntervalSince1970 * 1000) }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}
#endif
