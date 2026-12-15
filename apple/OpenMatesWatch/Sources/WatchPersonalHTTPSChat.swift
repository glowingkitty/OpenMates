// Lazy bridge from the authenticated Watch workspace to shared Personal chat.
// Specification: specifications/architecture/client-core/specification.yml
// Assertions: client-core.viewmodel.capability-contract, client-core.credentials.snapshot-boundary

import CryptoKit
import Foundation

@MainActor
final class WatchPersonalHTTPSChat {
    private struct AccountID: Decodable {
        let id: String
    }

    private struct PendingReply: Codable {
        let chatID: String
        let turnID: String
        let userMessageID: String
        var state: String
        let recoveryJobID: String?
        let assistantMessageID: String?
        let draftRevision: UInt64
        var checkpoint: Data?

        init(receipt: ApplePersonalTurnReceipt, revision: UInt64) {
            chatID = receipt.chatId
            turnID = receipt.turnId
            userMessageID = receipt.userMessageId
            state = receipt.state
            recoveryJobID = receipt.recoveryJobId
            assistantMessageID = receipt.assistantMessageId
            draftRevision = revision
        }

        var receipt: ApplePersonalTurnReceipt {
            ApplePersonalTurnReceipt(chatId: chatID, turnId: turnID, userMessageId: userMessageID,
                state: state, recoveryJobId: recoveryJobID, assistantMessageId: assistantMessageID)
        }
    }

    private struct Workspace {
        let core: ViewModelCore
        let directory: URL
    }

    private final class Listener: ViewListener, Sendable {
        func onEvent(event: ViewEventRecord) {}
    }

    private let context: WatchChatRequestContext
    private var workspace: Workspace?

    init(context: WatchChatRequestContext) {
        self.context = context
    }

    static func removeRevokedWorkspace(accountID: String, profile: ServerProfile, sessionID: String) throws {
        let name = storageName(accountID: accountID, origin: profile.apiBaseURL, sessionID: sessionID)
        try KeychainCredentialStore(account: name).delete()
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: false).appendingPathComponent(name, isDirectory: true)
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    func send(_ text: String, chatID: String, newChat: Bool, revision: UInt64, webSocketToken: String?) async throws -> Bool {
        try context.check()
        guard let id = UUID(uuidString: chatID), id.uuidString.lowercased() == chatID else {
            throw CoreError.ProtocolError
        }
        let cancellation = CoreCancellation()
        return try await withTaskCancellationHandler {
            let workspace = try await restore(webSocketToken: webSocketToken, cancellation: cancellation)
            let path = workspace.directory.appendingPathComponent(chatID + ".json", isDirectory: false)
            let previous: PendingReply?
            do {
                let saved = try JSONDecoder().decode(PendingReply.self, from: Data(contentsOf: path))
                guard saved.chatID == chatID, ["processing", "finished"].contains(saved.state) else {
                    throw CoreError.ProtocolError
                }
                previous = saved
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
                previous = nil
            }
            if let previous, previous.state == "processing" {
                try await settle(previous, at: path, core: workspace.core, cancellation: cancellation)
            }
            let receipt = try await workspace.core.admitPersonalTextHttps(
                chatId: chatID, newChat: newChat && previous == nil,
                editorRevision: revision, text: text, cancellation: cancellation)
            try context.check()
            guard receipt.chatId == chatID, ["processing", "finished"].contains(receipt.state) else {
                throw CoreError.ProtocolError
            }
            let pending = PendingReply(receipt: receipt, revision: revision)
            try save(pending, to: path)
            if pending.state == "processing" {
                try await settle(pending, at: path, core: workspace.core, cancellation: cancellation)
            }
            return true
        } onCancel: {
            cancellation.cancel()
        }
    }

    private func settle(
        _ original: PendingReply, at path: URL, core: ViewModelCore, cancellation: CoreCancellation
    ) async throws {
        var pending = original
        switch try await core.stagePersonalCompletionHttps(
            receipt: pending.receipt, checkpoint: pending.checkpoint, cancellation: cancellation) {
        case .deferred:
            throw CoreError.Offline
        case .canonical:
            break
        case .ready(let stage, let checkpoint):
            try context.check()
            pending.checkpoint = checkpoint
            try save(pending, to: path)
            let saved = try JSONDecoder().decode(PendingReply.self, from: Data(contentsOf: path))
            guard saved.receipt == pending.receipt, saved.draftRevision == pending.draftRevision,
                  let readback = saved.checkpoint else { throw CoreError.ProtocolError }
            try await core.commitPersonalCompletionHttps(
                stage: stage, readback: readback, cancellation: cancellation)
        }
        try context.check()
        pending.state = "finished"
        pending.checkpoint = nil
        try save(pending, to: path)
    }

    private func restore(webSocketToken: String?, cancellation: CoreCancellation) async throws -> Workspace {
        if let workspace { return workspace }
        guard let accountID = context.accountID else { throw CoreError.Authentication }
        let sessionID = WatchCompatibleSession.nativeSessionId
        let origin = context.profile.apiBaseURL
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: true)
        let name = Self.storageName(accountID: accountID, origin: origin, sessionID: sessionID)
        let credentials = KeychainCredentialStore(account: name)
        let core = try ViewModelCore.withPlatformHttp(
            config: CoreConfig(apiUrl: origin.absoluteString, appUrl: context.profile.webBaseURL.absoluteString,
                cacheContainer: directory.path, cacheDirectoryName: name),
            credentials: credentials, listener: Listener(), http: WatchPlatformHTTP(context: context))
        credentials.attach(core: core)
        if try credentials.load() != nil {
            try await core.start(cancellation: cancellation)
        } else {
            let identity = try PairVerifiedAccountStore.identity(for: accountID)
            let cookies = (OpenMatesSharedEnvironment.cookieStorage.cookies(for: origin) ?? [])
                .map { SessionCookieRecord(name: $0.name, value: $0.value) }
            guard let master = try await CryptoManager.shared.loadMasterKey(for: accountID) else {
                throw CoreError.Authentication
            }
            try context.check()
            let expiry = PairSessionDeadlineStore.deadline(userID: accountID).flatMap { UInt64(exactly: $0) }
            let session = AdoptedSessionRecord(sessionId: sessionID, cookies: cookies, wsToken: webSocketToken,
                masterKey: master.withUnsafeBytes { Data($0) }, hashedEmail: identity.hashedEmail,
                userEmailSalt: identity.emailSalt, emailEncryptionKey: nil,
                pairedSessionExpiresAt: expiry.map { $0 * 1_000 })
            try await core.adoptSession(session: session, cancellation: cancellation)
        }
        let profile = try await core.userProfile()
        try context.check()
        guard profile.fresh, try JSONDecoder().decode(AccountID.self, from: profile.json).id == accountID else {
            throw CoreError.Authentication
        }
        let workspace = Workspace(core: core, directory: directory.appendingPathComponent(name, isDirectory: true))
        self.workspace = workspace
        return workspace
    }

    private func save(_ pending: PendingReply, to path: URL) throws {
        try context.check()
        try JSONEncoder().encode(pending).write(to: path, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        let file = try FileHandle(forWritingTo: path)
        defer { try? file.close() }
        try file.synchronize()
    }

    private static func storageName(accountID: String, origin: URL, sessionID: String) -> String {
        let namespace = SHA256.hash(data: Data("\(origin.absoluteString)|\(accountID)|\(sessionID)".utf8))
            .map { String(format: "%02x", $0) }.joined()
        return "watch-personal-" + namespace
    }
}
