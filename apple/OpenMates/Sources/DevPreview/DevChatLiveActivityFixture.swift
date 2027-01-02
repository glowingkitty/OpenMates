#if DEBUG && os(iOS)
@preconcurrency import ActivityKit
import SwiftUI
import UIKit

@MainActor
private final class ChatLiveActivityFixture: ObservableObject {
    @Published var state: ChatLiveActivityAttributes.ContentState
    @Published var route = ""
    @Published var systemState = ""
    let details: [ChatLiveActivityLocalDetails]
    private var activity: Activity<ChatLiveActivityAttributes>?
    private(set) var identifier = UUID().uuidString

    init() {
        let start = Int(Date().addingTimeInterval(-140).timeIntervalSince1970 * 1000)
        state = .init(rows: [
            .init(startedAt: start, phase: .waiting, skill: nil),
            .init(startedAt: start + 1_000, phase: .waiting, skill: nil),
            .init(startedAt: start + 2_000, phase: .writing, skill: nil)
        ], total: 5, waiting: 2, terminal: nil)
        details = [
            .init(chatID: "one", runID: "run-one", startedAt: start, title: "Kitchen renovation", category: "maker_prototyping"),
            .init(chatID: "two", runID: "run-two", startedAt: start + 1_000, title: "Monthly budget", category: "finance"),
            .init(chatID: "three", runID: "run-three", startedAt: start + 2_000, title: "Release notes", category: "software_development")
        ]
        installActions()
    }

    private func installActions() {
        OpenChatLiveActivityIntent.fixtureActions[identifier] = { [weak self] startedAt in
            guard let self else { return }
            self.state.confirmation = nil
            self.route = self.details.first { $0.startedAt == startedAt }?.title ?? "Running chats"
        }
        StopChatLiveActivityIntent.fixtureActions[identifier] = { [weak self] startedAt in
            guard let self, let row = self.state.rows.first(where: { $0.startedAt == startedAt }) else { return }
            if self.state.confirmStop(for: row, now: Date()) {
                self.state = .init(
                    rows: self.state.rows.filter { $0.startedAt != startedAt },
                    total: self.state.total - 1, waiting: self.state.waiting - (row.phase == .waiting ? 1 : 0),
                    terminal: nil
                )
            }
            if let activity = self.activity {
                await activity.update(ActivityContent(state: self.state, staleDate: nil))
            }
        }
    }

    func start() async {
        guard activity == nil else { return }
        do {
            let item = try ChatLiveActivityCoordinator.requestActivity(state: state, push: false)
            StopChatLiveActivityIntent.fixtureActions.removeValue(forKey: identifier)
            OpenChatLiveActivityIntent.fixtureActions.removeValue(forKey: identifier)
            activity = item
            identifier = item.id
            let snapshot = ChatLiveActivityLocalSnapshot(
                activityID: item.id, expiresAt: Date().addingTimeInterval(300), rows: details
            )
            try KeychainHelper.save(key: ChatLiveActivityLocalSnapshot.keychainKey, data: JSONEncoder().encode(snapshot))
            await item.update(ActivityContent(state: state, staleDate: nil))
            installActions()
            systemState = item.activityState == .active ? "ActivityKit active" : "ActivityKit unavailable"
            proveBackgroundUpdate(item)
        } catch {
            systemState = "ActivityKit unavailable"
        }
    }

    private func proveBackgroundUpdate(_ item: Activity<ChatLiveActivityAttributes>) {
        let application = UIApplication.shared
        let background = application.beginBackgroundTask(withName: "Live Activity simulator fixture")
        Task {
            defer {
                if background != .invalid { application.endBackgroundTask(background) }
            }
            for _ in 0..<40 {
                try? await Task.sleep(for: .milliseconds(250))
                if application.applicationState == .background {
                    let updated = ChatLiveActivityAttributes.ContentState(
                        rows: self.state.rows, total: self.state.total + 1,
                        waiting: self.state.waiting, terminal: nil
                    )
                    await item.update(ActivityContent(state: updated, staleDate: nil))
                    if item.content.state.total == updated.total {
                        self.systemState = "ActivityKit updated in background"
                    }
                    return
                }
            }
        }
    }

    func cleanup() {
        StopChatLiveActivityIntent.fixtureActions.removeValue(forKey: identifier)
        OpenChatLiveActivityIntent.fixtureActions.removeValue(forKey: identifier)
        if let activity {
            try? KeychainHelper.delete(key: ChatLiveActivityLocalSnapshot.keychainKey)
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
}

struct DevChatLiveActivityFixture: View {
    @StateObject private var fixture = ChatLiveActivityFixture()

    var body: some View {
        VStack(spacing: .spacing6) {
            ChatLiveActivityRows(activityID: fixture.identifier, state: fixture.state, limit: 3, fixture: fixture.details)
                .padding(.vertical, .spacing2)
                .padding(.horizontal, .spacing3)
                .frame(maxWidth: 371)
                .background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius8))
                .accessibilityIdentifier("running-chats-lock-screen-fixture")
            VStack(spacing: .spacing1) {
                ChatLiveActivityCount(state: fixture.state)
                ChatLiveActivityRows(activityID: fixture.identifier, state: fixture.state, limit: 2, fixture: fixture.details)
            }
            .padding(.spacing3)
            .frame(maxWidth: 371)
            .background(.black, in: RoundedRectangle(cornerRadius: .radiusFull))
            .environment(\.colorScheme, .dark)
            .accessibilityIdentifier("running-chats-expanded-fixture")
            Text(fixture.route).accessibilityIdentifier("running-chat-fixture-route")
            Text(fixture.systemState).accessibilityIdentifier("running-chat-fixture-system-state")
            Button("Start Live Activity") { Task { await fixture.start() } }
                .accessibilityIdentifier("running-chat-fixture-start")
        }
        .padding(.spacing5)
        .onDisappear { fixture.cleanup() }
    }
}
#endif
