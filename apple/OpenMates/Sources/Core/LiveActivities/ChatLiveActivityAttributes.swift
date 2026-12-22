#if os(iOS)
import ActivityKit
import AppIntents
import Foundation

/// Status-only APNs schema. Device-local titles, identifiers and icons live in Keychain.
struct ChatLiveActivityAttributes: ActivityAttributes {
    enum Phase: String, Codable, Hashable, Sendable {
        case thinking, writing, skill, waiting, done, failed
    }

    struct Row: Codable, Hashable, Sendable {
        let startedAt: Int
        let phase: Phase
        let skill: String?

        var start: Date { Date(timeIntervalSince1970: Double(startedAt) / 1000) }
    }

    struct Confirmation: Codable, Hashable, Sendable {
        let startedAt: Int
        let deadline: Int

        func matches(_ row: Row, now: Date) -> Bool {
            row.startedAt == startedAt && Int(now.timeIntervalSince1970 * 1000) < deadline
        }
    }

    struct ContentState: Codable, Hashable, Sendable {
        let rows: [Row]
        let total: Int
        let waiting: Int
        let terminal: Phase?
        var confirmation: Confirmation?

        static let empty = Self(rows: [], total: 0, waiting: 0, terminal: nil)

        mutating func confirmStop(for row: Row, now: Date) -> Bool {
            if confirmation?.matches(row, now: now) == true {
                confirmation = nil
                return true
            }
            confirmation = Confirmation(startedAt: row.startedAt, deadline: Int(now.timeIntervalSince1970 * 1000) + 4_000)
            return false
        }
    }

    let version: Int
}

struct ChatLiveActivityLocalDetails: Codable, Equatable, Sendable {
    let chatID: String
    let runID: String
    let startedAt: Int
    var title: String?
    var category: String?
    var icon: String?
}

struct ChatLiveActivityLocalSnapshot: Codable, Equatable, Sendable {
    static let keychainKey = "running-chats.live-activity.local-v1"
    let activityID: String
    let expiresAt: Date
    let rows: [ChatLiveActivityLocalDetails]

    static func load(activityID: String, now: Date = Date()) -> Self? {
        guard let bytes = try? KeychainHelper.load(key: keychainKey),
              let snapshot = try? JSONDecoder().decode(Self.self, from: bytes),
              snapshot.activityID == activityID, snapshot.expiresAt > now else { return nil }
        return snapshot
    }

    func details(for startedAt: Int) -> ChatLiveActivityLocalDetails? {
        let matches = rows.filter { $0.startedAt == startedAt }
        return matches.count == 1 ? matches.first : nil
    }
}

struct OpenChatLiveActivityIntent: AppIntent {
    static let title: LocalizedStringResource = "live_activities.running.open"
    static let openAppWhenRun = true
    static let isDiscoverable = false

    #if DEBUG && !OPENMATES_WIDGET_EXTENSION
    @MainActor static var fixtureActions: [String: @MainActor (Int) async -> Void] = [:]
    #endif

    @Parameter(title: "live_activities.running.activity") var activityID: String
    @Parameter(title: "live_activities.running.row") var startedAt: Int

    init() {}
    init(activityID: String, startedAt: Int = 0) {
        self.activityID = activityID
        self.startedAt = startedAt
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        #if !OPENMATES_WIDGET_EXTENSION
        #if DEBUG
        if let action = Self.fixtureActions[activityID] {
            await action(startedAt)
            return .result()
        }
        #endif
        ChatLiveActivityCoordinator.shared.open(activityID: activityID, startedAt: startedAt)
        #endif
        return .result()
    }
}

struct StopChatLiveActivityIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "live_activities.running.stop"
    static let openAppWhenRun = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static let isDiscoverable = false

    #if DEBUG && !OPENMATES_WIDGET_EXTENSION
    @MainActor static var fixtureActions: [String: @MainActor (Int) async -> Void] = [:]
    #endif

    @Parameter(title: "live_activities.running.activity") var activityID: String
    @Parameter(title: "live_activities.running.row") var startedAt: Int

    init() {}
    init(activityID: String, startedAt: Int) {
        self.activityID = activityID
        self.startedAt = startedAt
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        #if !OPENMATES_WIDGET_EXTENSION
        #if DEBUG
        if let action = Self.fixtureActions[activityID] {
            await action(startedAt)
            return .result()
        }
        #endif
        try await ChatLiveActivityCoordinator.shared.stop(activityID: activityID, startedAt: startedAt)
        #endif
        return .result()
    }
}
#endif
