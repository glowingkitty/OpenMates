// Account and server scope captured before a Watch chat request is sent.
// Specification: specifications/features/apple-watch/specification.yml
// Assertions: apple-watch.pairing.private-session

import Foundation

/// Captured by the originating MainActor service/runtime before the API actor
/// hop. Rotation cannot replace this account's pair deadline or lifecycle scope.
struct WatchChatRequestContext: Sendable {
    let accountID: String?
    let profile: ServerProfile
    let accountGeneration: UInt64
    private let pairDeadline: Int?
    private let deadline: @MainActor @Sendable (String) -> Int?
    private let now: @MainActor @Sendable () -> Int
    private let validate: @MainActor @Sendable () throws -> Void

    @MainActor init(accountID: String?, profile: ServerProfile, accountGeneration: UInt64,
        deadline: @escaping @MainActor @Sendable (String) -> Int? = { PairSessionDeadlineStore.deadline(userID: $0) },
        now: @escaping @MainActor @Sendable () -> Int = { Int(Date().timeIntervalSince1970) },
        validate: @escaping @MainActor @Sendable () throws -> Void = {}) {
        self.accountID = accountID
        self.profile = profile
        self.accountGeneration = accountGeneration
        self.pairDeadline = accountID.flatMap { deadline($0) }
        self.deadline = deadline
        self.now = now
        self.validate = validate
    }

    @MainActor func check() throws {
        try Task.checkCancellation()
        guard accountGeneration == WatchChatAccountLifecycle.generation,
              profile == ServerProfile.current() else { throw CancellationError() }
        if let accountID {
            guard deadline(accountID) == pairDeadline,
                  pairDeadline.map({ now() < $0 }) ?? true else { throw CancellationError() }
        }
        try validate()
    }
}
