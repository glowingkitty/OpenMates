// APNs push notification registration and handling.
// Registers device token with backend, handles notification categories,
// and routes taps to the appropriate chat.
// Specification: specifications/features/apple-watch/specification.yml
// Assertions: apple-watch.handoff.exact-private
// Specification: specifications/features/apple-notifications/specification.yml
// Assertions: apple-notifications.registration.lifecycle, apple-notifications.action.routing-coherent, apple-notifications.action.direct-reply
// Specification: specifications/features/notifications/specification.yml
// Assertions: notifications.workflow-run.completed-delivery, notifications.workflow-run.chat-target

import Foundation
import CryptoKit
import Combine
import UserNotifications
import SwiftUI

struct PushRegistrationContext: Equatable {
    let accountID: String
    let profile: ServerProfile
    let scope: UUID
    let authorityGeneration: UUID?
    let notificationsEnabled: Bool

    init(accountID: String, profile: ServerProfile, scope: UUID, authorityGeneration: UUID? = nil, notificationsEnabled: Bool = true) {
        self.accountID = accountID; self.profile = profile; self.scope = scope
        self.authorityGeneration = authorityGeneration
        self.notificationsEnabled = notificationsEnabled
    }
}

/// A tap asks for a fresh bounded read even when the destination is already open.
/// It survives reconnects, but never crosses account, server, Team or deletion.
struct ChatNotificationCatchUpIntent {
    let id: UUID
    let chatID: String
    let messageID: String?
    let accountHint: String?
    let server: ServerProfile
    var context: Context?

    struct Context {
        let accountID: String
        let scope: UUID
        let team: TeamWorkspaceSnapshot
        let deletion: Int
    }

    @MainActor init(chatID: String, messageID: String?) {
        id = UUID(); self.chatID = chatID; self.messageID = messageID
        accountHint = AuthManager.notificationAccountId
        server = ServerProfile.current()
    }

    /// Cold-launch taps bind once the existing session/Team has restored. A
    /// bound intent never rebinds to a different account or workspace.
    @MainActor mutating func bindIfReady() {
        guard context == nil, server == ServerProfile.current(),
              AuthManager.notificationSession.hasNetworkAuthority,
              let accountID = AuthManager.notificationAccountId,
              accountHint == nil || accountHint == accountID else { return }
        let team = TeamWorkspaceContext.shared.snapshot
        let scope = OfflineStore.shared.scopeGeneration
        guard team.accountID == accountID, team.server == server, team.scope == scope else { return }
        context = Context(accountID: accountID, scope: scope, team: team,
            deletion: OfflineStore.shared.chatDeletionVersion(chatID))
    }

    @MainActor var isCurrent: Bool {
        guard let context else { return false }
        let current = TeamWorkspaceContext.shared.snapshot
        return context.accountID == AuthManager.notificationAccountId && server == ServerProfile.current()
            && context.scope == OfflineStore.shared.scopeGeneration && context.team.epoch == current.epoch
            && context.team.teamID == current.teamID && context.team.accountID == current.accountID
            && context.team.server == current.server && context.team.scope == current.scope
            && context.deletion == OfflineStore.shared.chatDeletionVersion(chatID)
    }
}

enum PushCompletionNoticePolicy {
    struct PreviewPreferences: Decodable {
        let alertsEnabled: Bool
        let includeChatTitle: Bool
        let includeAnswerText: Bool
    }

    @MainActor static func display(chat: Chat, message: Message, preferences: PreviewPreferences) -> NotificationPreviewCrypto.Display? {
        guard preferences.alertsEnabled, chat.id == message.chatId, !chat.isHiddenFromNormalSurfaces,
              !IncognitoChatSession.isIncognitoChatId(chat.id), message.role == .assistant else { return nil }
        let title = preferences.includeChatTitle ? chat.title.flatMap(NotificationPreviewCrypto.safeDisplayPreview) : nil
        let lines = preferences.includeAnswerText ? message.renderDocument?.blocks.compactMap { block -> String? in
            switch block.kind {
            case .paragraph, .heading, .blockquote:
                return block.text.flatMap(NotificationPreviewCrypto.safeDisplayPreview)
            case .unorderedList, .orderedList:
                return NotificationPreviewCrypto.safeDisplayPreview(block.items.joined(separator: "\n"))
            default:
                return nil
            }
        } ?? [] : []
        let excerpt = String(lines.joined(separator: "\n").prefix(1200))
        guard !excerpt.isEmpty || title != nil else { return nil }
        // Title is the chat title, body the message text: no Mate name (owner, 19 Dec 2026).
        let body = excerpt.isEmpty ? AppStrings.newMessageReceived : excerpt
        return .init(title: title, body: body)
    }

    static func permits(expected: PushRegistrationContext, current: PushRegistrationContext?, notificationsEnabled: Bool) -> Bool {
        notificationsEnabled && expected == current
    }
    static func receiptID(context: PushRegistrationContext, chatID: String, messageID: String) -> String {
        let fields = [context.accountID, context.profile.apiBaseURL.absoluteString, chatID, messageID]
        let data = (try? JSONEncoder().encode(fields)) ?? Data()
        return "openmates-chat-completion-" + SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

/// Only exact acknowledged messages may dismiss cards. Legacy chat-only and
/// unscoped cards remain because their recipient/workspace cannot be proven.
enum PushReadCardPolicy {
    static let scopeKey = "openmates_read_scope"

    static func scopeID(accountID: String, profile: ServerProfile, teamID: String?) -> String {
        let fields = [accountID, profile.apiBaseURL.absoluteString, teamID ?? ""]
        let data = (try? JSONEncoder().encode(fields)) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func matches(userInfo: [AnyHashable: Any], scopeID: String, chatID: String,
                        messageIDs: Set<String>) -> Bool {
        guard !messageIDs.isEmpty,
              userInfo[scopeKey] as? String == scopeID,
              userInfo["chat_id"] as? String == chatID,
              let messageID = userInfo["message_id"] as? String else { return false }
        return messageIDs.contains(messageID)
    }
}


enum WorkflowCompletionDeliveryError: Error {
    case changedContext, invalidClaim, missingMasterKey, invalidEmbed
}

/// A notification can arrive before any client has transformed the Vault
/// delivery into ordinary chat ciphertext. Commit it through the same fenced
/// owner WebSocket protocol used by web/CLI before navigating to the chat.
@MainActor
enum WorkflowCompletionDelivery {
    private static var inFlight = Set<String>()
    static func authorizesPersistedTarget(_ route: WorkflowCompletionRoute, accountID: String) async -> Bool {
        guard route.chatID != nil, route.messageID != nil, route.deliveryID != nil else { return false }
        let auth = AuthManager.notificationSession
        guard auth.hasNetworkAuthority, auth.currentUser?.id == accountID else { return false }
        let authorityGeneration = auth.networkAuthority?.generation
        let scope = WorkflowAPIOperationScope.capture(accountID: accountID)
        guard let detail = try? await WorkflowAPI().runDetail(
            workflowId: route.workflowID, runId: route.runID, scope: scope),
              auth.hasNetworkAuthority, auth.networkAuthority?.generation == authorityGeneration,
              auth.currentUser?.id == accountID,
              scope.profile == ServerProfile.current(),
              scope.offlineScope == OfflineStore.shared.scopeGeneration else { return false }
        return matchesCompletedRun(detail, route: route)
    }

    static func matchesCompletedRun(_ detail: WorkflowRunDetail, route: WorkflowCompletionRoute) -> Bool {
        guard let chatID = route.chatID, let messageID = route.messageID,
              let deliveryID = route.deliveryID,
              detail.id == route.runID, detail.workflowId == route.workflowID else { return false }
        // A committed Send remains a real chat message if a later node fails.
        // Legacy first-target receipts cannot mask other Send nodes in the run.
        if let pinned = detail.completionNotification, pinned.deliveryID == deliveryID {
            return !pinned.notificationID.isEmpty && pinned.chatID == chatID
                && pinned.messageID == messageID && pinned.deliveryID == deliveryID
        }
        return detail.nodeRuns.contains { node in
            node.nodeType == .sendChatMessage && node.status == "completed"
                && node.outputSummary["delivery_id"]?.value as? String == deliveryID
                && node.outputSummary["chat_id"]?.value as? String == chatID
                && node.outputSummary["message_id"]?.value as? String == messageID
        }
    }

    @discardableResult
    static func persistIfNeeded(_ route: WorkflowCompletionRoute, accountID: String,
                                socket: WebSocketManager,
                                isCurrent: @escaping @MainActor () -> Bool = { true }) async throws -> Bool {
        guard let deliveryID = route.deliveryID, let chatID = route.chatID,
              let messageID = route.messageID else { return false }
        let profile = ServerProfile.current()
        let operation = accountID + "|" + profile.apiBaseURL.absoluteString + "|" + deliveryID
        guard inFlight.insert(operation).inserted else { throw WorkflowCompletionDeliveryError.invalidClaim }
        defer { inFlight.remove(operation) }
        let scope = OfflineStore.shared.scopeGeneration
        let generation = socket.transportGeneration
        let team = TeamWorkspaceContext.shared.snapshot
        let auth = AuthManager.notificationSession
        let authorityGeneration = auth.networkAuthority?.generation
        func check() throws {
            try Task.checkCancellation()
            guard isCurrent(), auth.hasNetworkAuthority,
                  auth.networkAuthority?.generation == authorityGeneration,
                  auth.currentUser?.id == accountID,
                  ServerProfile.current() == profile,
                  OfflineStore.shared.scopeGeneration == scope,
                  socket.transportGeneration == generation,
                  TeamWorkspaceContext.shared.isCurrent(team), team.teamID == nil,
                  socket.connectionState == .connected else { throw WorkflowCompletionDeliveryError.changedContext }
        }
        var wasAlreadyPersisted = false
        try await persist(route, exchange: { type, payload, responseType, validate in
            let requestID = payload["request_id"] as? String
            let response = try await socket.sendAndWait(WSOutboundMessage(type: type, payload: payload),
                responseType: responseType,
                matching: { $0["request_id"] as? String == requestID &&
                            $0["delivery_id"] as? String == deliveryID }, beforeSend: validate)
            if type == "workflow_chat_delivery_claim" {
                wasAlreadyPersisted = response.fields["client_persisted"] as? Bool == true
            }
            return response.fields
        }, encryptClaim: { claim in
            try await encrypt(claim, accountID: accountID, chatID: chatID, messageID: messageID)
        }, check: check)
        return !wasAlreadyPersisted
    }

    // Tests suspend one exchange without using a real session or transport.
    // Production retains its synchronous fence at the queued socket send.
    typealias Exchange = @MainActor (String, [String: Any], String,
                                     @escaping @MainActor () throws -> Void) async throws -> [String: Any]

    static func persist(_ route: WorkflowCompletionRoute, exchange: @escaping Exchange,
                        encryptClaim: @escaping @MainActor ([String: Any]) async throws -> (metadata: String, message: String),
                        check: @escaping @MainActor () throws -> Void) async throws {
        guard let deliveryID = route.deliveryID, let chatID = route.chatID,
              let messageID = route.messageID else { return }
        try check()
        let requestID = UUID().uuidString
        let claim = try await exchange("workflow_chat_delivery_claim",
            ["delivery_id": deliveryID, "request_id": requestID], "workflow_chat_delivery_claimed", check)
        try check()
        guard claim["delivery_id"] as? String == deliveryID,
              claim["chat_id"] as? String == chatID,
              claim["message_id"] as? String == messageID,
              claim["workflow_id"] as? String == route.workflowID,
              claim["run_id"] as? String == route.runID,
              let token = claim["claim_token"] as? String, !token.isEmpty,
              let claimGeneration = claim["claim_generation"] as? Int, claimGeneration > 0,
              let issuedAt = claim["claim_issued_at"] as? Int,
              let expiresAt = claim["claim_expires_at"] as? Int,
              expiresAt > Int(Date().timeIntervalSince1970) else { throw WorkflowCompletionDeliveryError.invalidClaim }
        let fence: [String: Any] = ["delivery_id": deliveryID, "claim_token": token,
            "claim_generation": claimGeneration, "claim_issued_at": issuedAt,
            "claim_expires_at": expiresAt]
        if claim["client_persisted"] as? Bool != true {
            let ciphertext = try await encryptClaim(claim)
            try check()
            let persistID = UUID().uuidString
            var payload = fence
            payload["encrypted_chat_metadata"] = ciphertext.metadata
            payload["encrypted_message"] = ciphertext.message
            payload["request_id"] = persistID
            _ = try await exchange("workflow_chat_delivery_persist", payload,
                                   "workflow_chat_delivery_persisted", check)
        }
        try check()
        let ackID = UUID().uuidString
        var ack = fence
        ack["request_id"] = ackID
        _ = try await exchange("workflow_chat_delivery_ack", ack,
                               "workflow_chat_delivery_acknowledged", check)
        try check()
    }

    /// Revalidate before the loader captures its own cache generation. A key
    /// returned after logout must never enter the replacement account's cache.
    static func installChatKeyIfCurrent(loadMasterKey: @MainActor () async throws -> SymmetricKey?,
                                       isCurrent: @MainActor () -> Bool,
                                       install: @MainActor (SymmetricKey) async -> Void) async throws {
        guard isCurrent(), !Task.isCancelled else { throw WorkflowCompletionDeliveryError.changedContext }
        let masterKey = try await loadMasterKey()
        guard isCurrent(), !Task.isCancelled else { throw WorkflowCompletionDeliveryError.changedContext }
        if let masterKey { await install(masterKey) }
        guard isCurrent(), !Task.isCancelled else { throw WorkflowCompletionDeliveryError.changedContext }
    }

    private static func encrypt(_ claim: [String: Any], accountID: String,
                                chatID: String, messageID: String) async throws -> (metadata: String, message: String) {
        guard let title = claim["title"] as? String, let content = claim["message"] as? String,
              let masterKey = try await CryptoManager.shared.loadMasterKey(for: accountID) else {
            throw WorkflowCompletionDeliveryError.missingMasterKey
        }
        let existing = claim["existing_chat"] as? [String: Any]
        let chatKey: SymmetricKey
        let encryptedChatKey: String
        if let existing {
            guard let wrapped = existing["encrypted_chat_key"] as? String, !wrapped.isEmpty else {
                throw WorkflowCompletionDeliveryError.missingMasterKey
            }
            chatKey = try await CryptoManager.shared.unwrapChatKey(encryptedChatKeyBase64: wrapped, masterKey: masterKey)
            encryptedChatKey = wrapped
        } else {
            chatKey = await CryptoManager.shared.generateChatKey()
            encryptedChatKey = try await CryptoManager.shared.wrapChatKey(chatKey, masterKey: masterKey)
        }
        let encryptedTitle: String
        if let value = existing?["encrypted_title"] as? String, !value.isEmpty {
            encryptedTitle = value
        } else {
            encryptedTitle = try await CryptoManager.shared.encryptContent(title, key: chatKey)
        }
        let encryptedCategory: String
        if let value = existing?["encrypted_category"] as? String, !value.isEmpty {
            encryptedCategory = value
        } else {
            encryptedCategory = try await CryptoManager.shared.encryptContent("openmates_official", key: chatKey)
        }
        let createdAt = (claim["created_at"] as? Int) ?? Int(Date().timeIntervalSince1970)
        let metadata: [String: Any] = [
            "encrypted_title": encryptedTitle, "encrypted_category": encryptedCategory,
            "encrypted_chat_key": encryptedChatKey,
            "created_at": existing?["created_at"] ?? createdAt,
            "messages_v": ((existing?["messages_v"] as? Int) ?? 0) + 1,
            "title_v": (existing?["title_v"] as? Int) ?? 1
        ]
        var embeds: [[String: Any]] = []
        for item in (claim["embeds"] as? [[String: Any]]) ?? [] {
            guard let embedID = item["embed_id"] as? String,
                  let type = item["content_type"] as? String,
                  let source = item["content"] as? [String: Any],
                  JSONSerialization.isValidJSONObject(source) else { throw WorkflowCompletionDeliveryError.invalidEmbed }
            var contents = source
            contents["type"] = type
            let data = try JSONSerialization.data(withJSONObject: contents)
            guard let serialized = String(data: data, encoding: .utf8) else { throw WorkflowCompletionDeliveryError.invalidEmbed }
            let embedKey = ComposerEmbedCrypto.deriveKey(chatKey: chatKey, embedId: embedID)
            let preview = (source["title"] as? String) ?? (source["name"] as? String) ?? "Workflow result"
            embeds.append([
                "embed_id": embedID,
                "encrypted_content": try ComposerEmbedCrypto.encryptContent(serialized, using: embedKey),
                "encrypted_type": try ComposerEmbedCrypto.encryptContent(type, using: embedKey),
                "encrypted_text_preview": try ComposerEmbedCrypto.encryptContent(preview, using: embedKey),
                "embed_keys": [
                    ["key_type": "master", "encrypted_embed_key": try ComposerEmbedCrypto.wrapKey(embedKey, using: masterKey)],
                    ["key_type": "chat", "encrypted_embed_key": try ComposerEmbedCrypto.wrapKey(embedKey, using: chatKey)]
                ]
            ])
        }
        let message: [String: Any] = ["role": "assistant",
            "encrypted_content": try await CryptoManager.shared.encryptContent(content, key: chatKey),
            "created_at": createdAt, "embeds": embeds]
        let metadataData = try JSONSerialization.data(withJSONObject: metadata)
        let messageData = try JSONSerialization.data(withJSONObject: message)
        guard let metadataJSON = String(data: metadataData, encoding: .utf8),
              let messageJSON = String(data: messageData, encoding: .utf8) else {
            throw WorkflowCompletionDeliveryError.invalidClaim
        }
        return (metadataJSON, messageJSON)
    }
}

/// One installation token, fenced by the verified account and server. Transient
/// failures retry within a bounded burst; the next online transition can resume.
@MainActor
final class PushDeviceRegistration {
    private let context: () -> PushRegistrationContext?
    private let register: @MainActor (String, PushRegistrationContext) async throws -> Void
    private let sleep: @MainActor (Duration) async throws -> Void
    private let acknowledge: (Bool) -> Void
    private let retryDelays: [Duration]
    private var task: Task<Void, Never>?
    private var generation = UUID()
    private var activeContext: PushRegistrationContext?
    private var activeToken: String?
    private var acknowledged = false
    private var exhausted = false

    init(context: @escaping () -> PushRegistrationContext?,
         register: @escaping @MainActor (String, PushRegistrationContext) async throws -> Void,
         sleep: (@MainActor (Duration) async throws -> Void)?,
         retryDelays: [Duration],
         acknowledge: @escaping (Bool) -> Void) {
        self.context = context
        self.register = register
        self.sleep = sleep ?? { delay in try await Task.sleep(for: delay) }
        self.retryDelays = retryDelays
        self.acknowledge = acknowledge
    }

    func invalidate() {
        generation = UUID()
        task?.cancel()
        task = nil
        activeContext = nil
        activeToken = nil
        acknowledged = false
        exhausted = false
        acknowledge(false)
    }

    func refresh(token: String) {
        guard !token.isEmpty, let captured = context() else {
            invalidate()
            return
        }
        if captured == activeContext, token == activeToken {
            guard task == nil, !acknowledged, !exhausted else { return }
        } else {
            invalidate()
            activeContext = captured
            activeToken = token
        }
        let capturedGeneration = generation
        task = Task { [weak self] in
            guard let self else { return }
            defer { if self.generation == capturedGeneration { self.task = nil } }
            for attempt in 0...self.retryDelays.count {
                guard !Task.isCancelled, self.generation == capturedGeneration,
                      self.context() == captured else { return }
                do {
                    try await self.register(token, captured)
                    guard !Task.isCancelled, self.generation == capturedGeneration,
                          self.context() == captured else { return }
                    self.acknowledged = true
                    self.acknowledge(true)
                    return
                } catch {
                    guard !Task.isCancelled, self.generation == capturedGeneration,
                          self.context() == captured else { return }
                    self.acknowledge(false)
                    NativeDiagnostics.warning("APNs device registration acknowledgement failed: \(type(of: error))",
                                              category: "push_notifications")
                }
                guard attempt < self.retryDelays.count else { self.exhausted = true; return }
                do { try await self.sleep(self.retryDelays[attempt]) } catch { return }
            }
        }
    }
}

// The OS may suspend the app after its response completion handler returns.
// Store replies and exact prepared turns in Keychain before acknowledging them.
struct NotificationPreparedTurn: Codable, Equatable {
    let turnId: String
    let preflight: Data
    let outbound: Data

    init(turnId: String, preflight: [String: Any], outbound: [String: Any]) throws {
        self.turnId = turnId
        self.preflight = try JSONSerialization.data(withJSONObject: preflight)
        self.outbound = try JSONSerialization.data(withJSONObject: outbound)
    }

    func payloads() throws -> (preflight: [String: Any], outbound: [String: Any]) {
        guard let preflight = try JSONSerialization.jsonObject(with: preflight) as? [String: Any],
              let outbound = try JSONSerialization.jsonObject(with: outbound) as? [String: Any] else {
            throw NotificationReplyError.invalidPreparedTurn
        }
        return (preflight, outbound)
    }
}

enum NotificationReplyError: Error {
    case invalidPreparedTurn, accountChanged, chatUnavailable
}

struct NotificationReplyRequest: Identifiable, Equatable, Codable {
    let id: String
    let chatId: String
    let content: String
    let accountId: String
    let serverURL: String
    var preparedTurn: NotificationPreparedTurn?
    var target: NotificationReplyTarget?

    init(id: String = UUID().uuidString, chatId: String, content: String,
         accountId: String, serverURL: String, target: NotificationReplyTarget? = nil) {
        self.id = id
        self.chatId = chatId
        self.content = content
        self.accountId = accountId
        self.serverURL = serverURL
        self.target = target
    }
}

struct NotificationReplyLedger: Codable {
    var pending: [NotificationReplyRequest] = []
    var completedIds: [String] = []

    mutating func enqueue(_ request: NotificationReplyRequest) {
        guard !completedIds.contains(request.id), !pending.contains(where: { $0.id == request.id }) else { return }
        pending.append(request)
    }

    func requests(accountId: String, serverURL: String) -> [NotificationReplyRequest] {
        pending.filter { $0.accountId == accountId && $0.serverURL == serverURL }
    }

    mutating func complete(_ id: String) {
        pending.removeAll { $0.id == id }
        if !completedIds.contains(id) { completedIds.append(id) }
        completedIds = Array(completedIds.suffix(128))
    }
}

/// Called exclusively from an already durable explicit notification Send.
/// Expansion does not load memberships or alter the selected workspace.
@MainActor
enum NotificationReplyWorkspaceRestorer {
    static func restore(_ workspace: NotificationReplyContext.Workspace, accountID: String,
                        context: TeamWorkspaceContext, validateOwner: @MainActor () throws -> Void) async throws {
        try validateOwner()
        guard workspace.isValid else { throw NotificationReplyError.chatUnavailable }
        let wasReady = context.isInitialSelectionReady(accountID: accountID)
        let previous = context.snapshot
        // A Team hash must resolve against a fresh authoritative membership
        // roster; cached read access never authorizes notification sending.
        if !wasReady || workspace.kind == "team" {
            await context.load(accountID: accountID)
            try validateOwner()
            if wasReady, !context.isCurrent(previous) { throw NotificationReplyError.accountChanged }
        }
        guard context.isInitialSelectionReady(accountID: accountID) else { throw NotificationReplyError.chatUnavailable }
        let targetTeamID: String?
        if workspace.kind == "personal" {
            targetTeamID = nil
        } else {
            guard context.hasAuthoritativeRoster, !context.usingCachedRoster,
                  context.error == nil, !context.isLoading else { throw NotificationReplyError.chatUnavailable }
            let matches = context.teams.filter { $0.canContribute && workspace.matches(teamID: $0.id) }
            guard matches.count == 1 else { throw NotificationReplyError.chatUnavailable }
            targetTeamID = matches[0].id
        }
        let selection = context.snapshot
        try validateOwner()
        // Even an already selected Team receives the ordinary fresh detail
        // authorization. A revoked/viewer/offline detail cannot fall back.
        if targetTeamID != nil || selection.teamID != targetTeamID {
            await context.selectTeam(targetTeamID, isCurrent: {
                (try? validateOwner()) != nil && context.isCurrent(selection)
            })
            try validateOwner()
        }
        guard workspace.matches(teamID: context.snapshot.teamID) else { throw NotificationReplyError.chatUnavailable }
        if let targetTeamID {
            guard !context.isLoading, context.error == nil, !context.usingCachedRoster,
                  context.selectedTeam?.id == targetTeamID,
                  context.selectedTeam?.canContribute == true else { throw NotificationReplyError.chatUnavailable }
        }
    }
}

private final class NotificationCompletionBox: @unchecked Sendable {
    private let completionHandler: () -> Void

    init(_ completionHandler: @escaping () -> Void) {
        self.completionHandler = completionHandler
    }

    func complete() {
        completionHandler()
    }
}

@MainActor
final class PushNotificationManager: NSObject, ObservableObject {
    static let shared = PushNotificationManager()

    private static let installationIDKey = "openmates.push.installationId"
    private static let deviceTokenKey = "openmates.push.deviceToken"

    private enum NotificationAction {
        static let chatMessageCategory = "OPENMATES_CHAT_MESSAGE"
        static let reply = "OPENMATES_REPLY"
        static let openChat = "OPENMATES_OPEN_CHAT"
    }

    @Published var isRegistered = false
    @Published var pendingChatId: String?
    @Published private(set) var completionCatchUpIntent: ChatNotificationCatchUpIntent?

    func completionCatchUpIntent(for chatID: String) -> ChatNotificationCatchUpIntent? {
        guard var intent = completionCatchUpIntent, intent.chatID == chatID else { return nil }
        if intent.context == nil {
            intent.bindIfReady()
            if intent.context != nil { completionCatchUpIntent = intent }
        }
        return intent
    }

    func finishCompletionCatchUp(_ id: UUID) {
        if completionCatchUpIntent?.id == id { completionCatchUpIntent = nil }
    }
    @Published var pendingWorkflowCompletion: WorkflowCompletionRoute?
    @Published var pendingEmbedId: String?
    /// A tapped notification's web app hash route (web interface only): the chat,
    /// its message and any Workflow context. `WebShellController` opens it and
    /// clears it, whether the tap started the app, woke it or arrived in front.
    @Published var pendingWebShellFragment: String?
    @Published private(set) var replyQueueRevision = 0
    private static let replyLedgerKey = "openmates.notification.replyLedger.v1"
    private var completedReplyIds = Set<String>()
    private var isSendingReplies = false
    private var connectionObserver: AnyCancellable?
    private var badgeActivationObserver: AnyCancellable?
    private var registrationAuthObserver: AnyCancellable?
    private weak var registrationAuthSession: AuthManager?
    private var permissionAuthorized = false
    private var installationToken: String?
    private var preferenceRefreshTask: Task<Void, Never>?
    private var preferenceRefreshContext: PushRegistrationContext?
    private var replyRegistrationCandidate: (context: PushRegistrationContext, binding: NotificationReplyBinding)?
    private var schedulingCompletionReceipts: Set<String> = []
    private static let completionNoticeLedgerKey = "openmates.chat-completion-notices.v1"
    private lazy var deviceRegistration = makeDeviceRegistration()
    private func makeDeviceRegistration() -> PushDeviceRegistration {
        PushDeviceRegistration(
        context: { [weak self] in self?.registrationContext() },
        register: { [weak self] token, context in
            guard let self else { throw CancellationError() }
            let publicKey = NotificationPreviewCrypto.loadOrCreatePublicKey()
            var body: [String: Any] = [
                "token": token, "platform": Self.apnsPlatform, "environment": Self.apnsEnvironment,
                "encryption_version": NotificationPreviewCrypto.encryptionVersion,
                "device_id": Self.installationID
            ]
            body["alerts_enabled"] = self.permissionAuthorized && context.notificationsEnabled
            // The device can always open sealed previews. What a preview may show
            // (chat title, answer text) is the account's choice, applied by the
            // server before sealing. Tying this to the alert switch turned every
            // preview off whenever the session profile reported alerts as off.
            body["preview_enabled"] = true
            var replyBinding: NotificationReplyBinding?
            if let publicKey {
                body["notification_public_key"] = publicKey
                replyBinding = self.replyBinding(context: context, publicKey: publicKey)
                body["reply_context_id"] = replyBinding?.registrationContextID
            }
            else { NativeDiagnostics.warning("Notification preview key is unavailable", category: "push_notifications") }
            let acknowledgement: Data = try await APIClient.shared.request(.post,
                path: "/v1/notifications/register-device", serverProfile: context.profile, body: body,
                expectedAccountID: context.accountID, expectedScope: context.scope)
            guard !Task.isCancelled, self.registrationContext() == context,
                  let response = try JSONSerialization.jsonObject(with: acknowledgement) as? [String: Any],
                  response["success"] as? Bool == true else { throw CancellationError() }
            if let replyBinding {
                guard self.replyRegistrationCandidate?.binding == replyBinding else { throw CancellationError() }
                if replyBinding.isAcknowledged(by: response) {
                    try NotificationReplyStore().acknowledge(replyBinding)
                } else {
                    // An older server can ACK legacy registration while ignoring
                    // the new request fields. Its response grants no editor scope.
                    NotificationReplyStore().revoke()
                }
            }
        }, sleep: nil, retryDelays: [.seconds(1), .seconds(4), .seconds(16)],
        acknowledge: { [weak self] registered in
            guard let self else { return }
            self.isRegistered = registered
            if registered { self.refreshAuthoritativePreferenceAfterRegistration() }
            NativeDiagnostics.event("push_registration_ack", category: "push_notifications", flags: ["acknowledged": registered])
        })
    }

    private func replyBinding(context: PushRegistrationContext, publicKey: String) -> NotificationReplyBinding? {
        guard let fingerprint = NotificationPreviewCrypto.publicKeyFingerprint(publicKey) else { return nil }
        if let candidate = replyRegistrationCandidate, candidate.context == context,
           candidate.binding.keyFingerprint == fingerprint { return candidate.binding }
        let store = NotificationReplyStore()
        // A process restart can retain the ACKed generation. New identities,
        // profiles, preferences and key rotations invalidate the old generation.
        let existing = try? store.registration()
        let binding: NotificationReplyBinding
        if let existing, existing.accountID == context.accountID,
           existing.serverURL == context.profile.apiBaseURL.absoluteString,
           existing.keyFingerprint == fingerprint {
            binding = existing
        } else {
            store.revoke()
            binding = NotificationReplyBinding(registrationContextID: UUID().uuidString.lowercased(),
                accountID: context.accountID, serverURL: context.profile.apiBaseURL.absoluteString,
                keyFingerprint: fingerprint)
        }
        replyRegistrationCandidate = (context, binding)
        return binding
    }

    private func registrationContext() -> PushRegistrationContext? {
        let auth = AuthManager.notificationSession
        guard permissionAuthorized, auth.state == .authenticated,
              auth.hasNetworkAuthority,
              let account = auth.currentUser?.id else { return nil }
        return PushRegistrationContext(accountID: account, profile: ServerProfile.current(),
                                       scope: OfflineStore.shared.scopeGeneration,
                                       authorityGeneration: auth.networkAuthority?.generation,
                                       notificationsEnabled: auth.currentUser?.pushNotificationEnabled == true)
    }

    func invalidateRegistration() {
        NotificationReplyStore().revoke()
        replyRegistrationCandidate = nil
        deviceRegistration.invalidate()
        if preferenceRefreshContext != currentAuthenticatedNoticeContext() {
            preferenceRefreshTask?.cancel(); preferenceRefreshTask = nil
            preferenceRefreshContext = nil
        }
    }

    private func currentAuthenticatedNoticeContext() -> PushRegistrationContext? {
        let auth = AuthManager.notificationSession
        guard auth.hasNetworkAuthority, let accountID = auth.currentUser?.id else { return nil }
        return .init(accountID: accountID, profile: ServerProfile.current(), scope: OfflineStore.shared.scopeGeneration,
                     authorityGeneration: auth.networkAuthority?.generation,
                     notificationsEnabled: auth.currentUser?.pushNotificationEnabled == true)
    }

    private func refreshAuthoritativePreferenceAfterRegistration() {
        guard let context = registrationContext(), preferenceRefreshContext != context else { return }
        // One coalesced authoritative read per verified registration context.
        // OS permission alone never creates an account notification preference.
        preferenceRefreshContext = context
        guard AuthManager.notificationSession.currentUser?.pushNotificationEnabled != true else { return }
        preferenceRefreshTask?.cancel()
        preferenceRefreshTask = Task { [weak self] in
            guard let self else { return }
            defer { if self.preferenceRefreshContext == context { self.preferenceRefreshTask = nil } }
            do {
                // The core's admitted profile replaces the /v1/auth/session read.
                let user = try await AuthManager.admittedProfile()
                guard !Task.isCancelled, self.preferenceRefreshContext == context,
                      self.currentAuthenticatedNoticeContext() == context, user.id == context.accountID,
                      ServerProfile.current() == context.profile else { return }
                AuthManager.notificationSession.applyAuthoritativePushNotificationPreference(user,
                    accountID: context.accountID, profile: context.profile, scope: context.scope)
                NativeDiagnostics.event("push_preference_profile_refreshed", category: "push_notifications",
                    flags: ["enabled": user.pushNotificationEnabled == true])
            } catch {
                guard !Task.isCancelled else { return }
                NativeDiagnostics.event("push_preference_profile_refresh_failed", category: "push_notifications", level: .warning)
            }
        }
    }

    /// Refresh permissions after returning from OS Settings; keep diagnostic
    /// output to state flags and never print installation tokens or identities.
    func refreshAuthorizationAndRegistration() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        permissionAuthorized = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        if permissionAuthorized {
            refreshRegistration()
            if currentAuthenticatedNoticeContext() != nil { await registerForRemoteNotifications() }
        } else { invalidateRegistration() }
        let auth = AuthManager.notificationSession
        let stored = try? KeychainHelper.load(key: Self.deviceTokenKey)
        NativeDiagnostics.event("push_registration_state", category: "push_notifications", flags: [
            "permission": permissionAuthorized, "token_present": installationToken != nil || stored != nil,
            "server_ack": isRegistered, "notifications_opt_in": auth.currentUser?.pushNotificationEnabled == true,
            "online_session": auth.sessionValidationState == .onlineAuthenticated,
            "socket_connected": AppSessionCoordinator.shared.webSocketManager.connectionState == .connected,
            "production_environment": Self.apnsEnvironment == "production"
        ], counts: ["authorization": settings.authorizationStatus.rawValue])
    }

    func refreshRegistration() {
        observeRegistrationAuthentication()
        if let binding = try? NotificationReplyStore().registration() {
            let auth = AuthManager.notificationSession
            if (auth.currentUser?.id != nil && auth.currentUser?.id != binding.accountID)
                || ServerProfile.current().apiBaseURL.absoluteString != binding.serverURL {
                NotificationReplyStore().revoke(); replyRegistrationCandidate = nil
            }
        }
        let stored = try? KeychainHelper.load(key: Self.deviceTokenKey)
        guard let token = installationToken ?? stored.flatMap({ String(data: $0, encoding: .utf8) }) else { return }
        deviceRegistration.refresh(token: token)
    }

    private func observeRegistrationAuthentication() {
        let auth = AuthManager.notificationSession
        guard registrationAuthSession !== auth else { return }
        registrationAuthSession = auth
        let accountIDs = auth.$currentUser.map { user -> String in
            (user?.id ?? "") + "|" + String(user?.pushNotificationEnabled == true)
        }
        let contexts = Publishers.CombineLatest3(auth.$state, auth.$networkAuthority, accountIDs)
        registrationAuthObserver = contexts
            .removeDuplicates { previous, current in
                previous.0 == current.0 && previous.1 == current.1 && previous.2 == current.2
            }
            .sink { [weak self] _ in
                // Published values are emitted before assignment. Read the
                // complete verified context on the following actor turn.
                Task { @MainActor in self?.refreshRegistration() }
            }
    }

    private func replyLedger() throws -> NotificationReplyLedger {
        guard let data = try KeychainHelper.load(key: Self.replyLedgerKey) else { return NotificationReplyLedger() }
        return try JSONDecoder().decode(NotificationReplyLedger.self, from: data)
    }

    private func saveReplyLedger(_ ledger: NotificationReplyLedger) throws {
        try KeychainHelper.save(key: Self.replyLedgerKey, data: JSONEncoder().encode(ledger))
        completedReplyIds = Set(ledger.completedIds)
        replyQueueRevision += 1
    }

    func pendingReplies(accountId: String) throws -> [NotificationReplyRequest] {
        try replyLedger().requests(accountId: accountId, serverURL: ServerConfiguration.current.apiBaseURL.absoluteString)
    }

    func enqueueReply(_ request: NotificationReplyRequest) throws {
        var ledger = try replyLedger()
        ledger.enqueue(request)
        try saveReplyLedger(ledger)
    }

    func prepareReply(_ id: String, turn: NotificationPreparedTurn) throws {
        var ledger = try replyLedger()
        guard let index = ledger.pending.firstIndex(where: { $0.id == id }) else { throw NotificationReplyError.chatUnavailable }
        ledger.pending[index].preparedTurn = turn
        try saveReplyLedger(ledger)
    }

    func completeReply(_ id: String) throws {
        var ledger = try replyLedger()
        if let target = ledger.pending.first(where: { $0.id == id })?.target {
            try NotificationReplyStore().complete(target)
        }
        ledger.complete(id)
        try saveReplyLedger(ledger)
    }

    /// Resolve a notification target beyond the initial sidebar metadata page.
    func chatForNotification(_ chatId: String,
                             isCurrent operationIsCurrent: @escaping @MainActor () -> Bool = { true }) async throws -> Chat {
        let authManager = AuthManager.notificationSession
        let accountId = authManager.currentUser?.id
        let server = ServerConfiguration.current.apiBaseURL
        let scope = OfflineStore.shared.scopeGeneration
        func validate() throws {
            guard operationIsCurrent(), !Task.isCancelled, authManager.hasNetworkAuthority, accountId != nil,
                  authManager.currentUser?.id == accountId,
                  ServerConfiguration.current.apiBaseURL == server,
                  OfflineStore.shared.scopeGeneration == scope else { throw NotificationReplyError.accountChanged }
        }
        try validate()
        let chatStore = AppSessionCoordinator.shared.chatStore
        let wsManager = AppSessionCoordinator.shared.webSocketManager
        let syncDecoder = JSONDecoder()
        syncDecoder.keyDecodingStrategy = .convertFromSnakeCase
        var chat = chatStore.chat(for: chatId)
            ?? OfflineStore.shared.loadChats().first(where: { $0.id == chatId })
        var offset = 0
        while chat == nil {
            let pageOffset = offset
            let response = try await wsManager.sendAndWait(
                WSOutboundMessage(type: "load_more_chats", payload: ["offset": pageOffset, "limit": 50, "context_epoch": 0]),
                responseType: "load_more_chats_response",
                matching: { ($0["offset"] as? Int) == pageOffset }, beforeSend: validate)
            try validate()
            let page = try syncDecoder.decode(ChatMetadataPage.self,
                from: JSONSerialization.data(withJSONObject: response.fields))
            guard page.error == nil else { throw NotificationReplyError.chatUnavailable }
            let items = page.chats ?? []
            chat = items.compactMap(\.chatDetails).first(where: { $0.id == chatId })
            offset = page.offset + items.count
            if page.hasMore != true || items.isEmpty { break }
        }
        try validate()
        guard let target = chat, target.id == chatId,
              !target.id.hasPrefix("incognito-") else {
            throw NotificationReplyError.chatUnavailable
        }
        chatStore.upsertChat(target)
        return target
    }

    /// Verify the exact workflow output is in ordinary owner chat history
    /// before resolving a tap, including when a second device won the claim.
    func workflowMessageForNotification(chatId: String, messageId: String,
                                        isCurrent operationIsCurrent: @escaping @MainActor () -> Bool = { true }) async throws -> Chat {
        let auth = AuthManager.notificationSession
        let accountId = auth.currentUser?.id
        let authorityGeneration = auth.networkAuthority?.generation
        let profile = ServerProfile.current()
        let scope = OfflineStore.shared.scopeGeneration
        let socket = AppSessionCoordinator.shared.webSocketManager
        let generation = socket.transportGeneration
        func isCurrent() -> Bool {
            operationIsCurrent() && auth.hasNetworkAuthority &&
                  auth.networkAuthority?.generation == authorityGeneration &&
                  auth.currentUser?.id == accountId &&
                  ServerProfile.current() == profile &&
                  OfflineStore.shared.scopeGeneration == scope &&
                  socket.transportGeneration == generation && !Task.isCancelled
        }
        func validate() throws {
            guard isCurrent() else { throw NotificationReplyError.accountChanged }
        }
        try validate()
        let target = try await chatForNotification(chatId, isCurrent: isCurrent)
        try validate()
        let response = try await socket.requestChatContentBatch(chatId: target.id, beforeSend: { try validate() })
        try validate()
        let batch = try ChatContentBatchPayload.decode(response.fields)
        let store = AppSessionCoordinator.shared.chatStore
        let cached = ChatContentBatchPayload.mergedMessages(
            snapshot: OfflineStore.shared.loadMessages(chatId: target.id), preserving: store.messages(for: target.id))
        let history = ChatContentBatchPayload.mergedMessages(
            snapshot: try batch.messages(for: target.id), preserving: cached)
        guard history.contains(where: { $0.id == messageId }) else { throw NotificationReplyError.chatUnavailable }
        if let accountId {
            try await WorkflowCompletionDelivery.installChatKeyIfCurrent(
                loadMasterKey: { try await CryptoManager.shared.loadMasterKey(for: accountId) },
                isCurrent: isCurrent, install: { masterKey in
                    await ChatKeyManager.shared.loadChatKey(chatId: target.id, wrappers: batch.chatKeyWrappers,
                                                           masterKey: masterKey, isCurrent: isCurrent)
                })
        }
        try validate()
        store.upsertChat(target)
        store.advanceMessagesVersion(chatId: target.id, to: batch.messagesVersion(for: target.id) ?? 0)
        store.applySyncedContent(messagesByChat: [target.id: history], embedsByChat: [:])
        return target
    }

    private func sendNotificationReply(_ request: NotificationReplyRequest, authManager: AuthManager) async throws {
        #if os(iOS)
        // Old unbound replies cannot become authorized by loading cached_user.
        guard request.target != nil else { throw NotificationReplyError.chatUnavailable }
        #endif
        let runtime = AppSessionCoordinator.shared
        let chatStore = runtime.chatStore
        let wsManager = runtime.webSocketManager
        let scope = OfflineStore.shared.scopeGeneration
        let authorityGeneration = authManager.networkAuthority?.generation
        let profile = ServerProfile.current()
        func requireOwner() throws {
            guard authManager.hasNetworkAuthority, authManager.currentUser?.id == request.accountId,
                  authManager.networkAuthority?.generation == authorityGeneration,
                  request.serverURL == profile.apiBaseURL.absoluteString, ServerProfile.current() == profile,
                  scope == OfflineStore.shared.scopeGeneration else { throw NotificationReplyError.accountChanged }
            if let target = request.target {
                guard target.context.isValid, target.context.chatID == request.chatId,
                      target.binding.accountID == request.accountId, target.binding.serverURL == request.serverURL,
                      target.binding.permits(target.context) else { throw NotificationReplyError.accountChanged }
            }
        }
        try requireOwner()
        let teamContext = TeamWorkspaceContext.shared
        if let target = request.target {
            try await NotificationReplyWorkspaceRestorer.restore(target.context.workspace,
                accountID: request.accountId, context: teamContext, validateOwner: requireOwner)
        }
        let transportGeneration = wsManager.transportGeneration
        let team = teamContext.snapshot
        let deletion = OfflineStore.shared.chatDeletionVersion(request.chatId)
        guard deletion == 0 else { throw NotificationReplyError.chatUnavailable }
        func requireCurrentAccount() throws {
            try requireOwner()
            guard transportGeneration == wsManager.transportGeneration,
                  teamContext.isCurrent(team), deletion == OfflineStore.shared.chatDeletionVersion(request.chatId) else {
                throw NotificationReplyError.accountChanged
            }
        }
        try requireCurrentAccount()
        // Resolve the exact authorized chat and complete encrypted message batch
        // even for a prepared retry. Never substitute the active conversation.
        let target = try await chatForNotification(request.chatId,
            isCurrent: { (try? requireCurrentAccount()) != nil })
        try requireCurrentAccount()
        if let context = request.target?.context {
            guard context.workspace.matches(teamID: target.teamId), target.isSharedByOthers != true else {
                throw NotificationReplyError.chatUnavailable
            }
        }
        let response = try await wsManager.requestChatContentBatch(chatId: target.id,
            beforeSend: { try requireCurrentAccount() })
        try requireCurrentAccount()
        let batch = try ChatContentBatchPayload.decode(response.fields)
        let cached = ChatContentBatchPayload.mergedMessages(
            snapshot: OfflineStore.shared.loadMessages(chatId: target.id),
            preserving: chatStore.messages(for: target.id))
        let history = ChatContentBatchPayload.mergedMessages(
            snapshot: try batch.messages(for: target.id), preserving: cached)
        if let context = request.target?.context {
            // A cached old message is insufficient after deletion/revocation.
            let remoteMessages = try batch.messages(for: target.id)
            guard remoteMessages.contains(where: { $0.id == context.messageID }) else { throw NotificationReplyError.chatUnavailable }
        }
        if let masterKey = try await CryptoManager.shared.loadMasterKey(for: request.accountId) {
            try requireCurrentAccount()
            await ChatKeyManager.shared.loadChatKey(chatId: target.id, wrappers: batch.chatKeyWrappers,
                masterKey: masterKey, isCurrent: { (try? requireCurrentAccount()) != nil })
        }
        try requireCurrentAccount()
        let pipeline = ChatSendPipeline()
        if let prepared = request.preparedTurn {
            let payloads = try prepared.payloads()
            try await pipeline.sendSavedChatTurn(turnId: prepared.turnId,
                preflightPayload: payloads.preflight, outboundPayload: payloads.outbound,
                transport: wsManager, waitForInferenceReceipt: true, validateRemoteSend: requireCurrentAccount)
            try requireCurrentAccount()
            try completeReply(request.id)
            return
        }
        chatStore.upsertChat(target)
        chatStore.advanceMessagesVersion(chatId: target.id, to: batch.messagesVersion(for: target.id) ?? 0)
        chatStore.applySyncedContent(messagesByChat: [target.id: history], embedsByChat: [:])
        try requireCurrentAccount()
        guard let resolved = chatStore.chat(for: target.id) else { throw NotificationReplyError.chatUnavailable }
        _ = try await pipeline.sendUserMessage(content: request.content, in: resolved,
            existingMessages: history, wsManager: wsManager, chatStore: chatStore, activateChat: false, waitForInferenceReceipt: true,
            beforeRemoteSend: { turnId, preflight, outbound in
                try requireCurrentAccount()
                try self.prepareReply(request.id, turn: NotificationPreparedTurn(
                    turnId: turnId, preflight: preflight, outbound: outbound))
            }, validateRemoteSend: requireCurrentAccount)
        try requireCurrentAccount()
        try completeReply(request.id)
        NativeDiagnostics.info("Notification reply forwarded to chat processing", category: "push_notifications")
    }

    // Import is the durable user-intent boundary. Subsequent registration
    // revocation blocks new editors/imports, while this normal outbox remains
    // owner/profile/workspace/message/deletion fenced through remote ACK.
    private func importReplySubmission(_ submission: NotificationReplySubmission) throws {
        let target = submission.target
        guard target.binding.permits(target.context), !submission.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw NotificationReplyStoreError.invalidContext
        }
        try enqueueReply(NotificationReplyRequest(id: submission.id, chatId: target.context.chatID,
            content: submission.content, accountId: target.binding.accountID,
            serverURL: target.binding.serverURL, target: target))
    }

    /// One app-scoped drain also runs when no product window is mounted.
    func flushQueuedReplies() async {
        guard !isSendingReplies, let accountId = AuthManager.notificationAccountId else { return }
        isSendingReplies = true
        defer { isSendingReplies = false }
        do {
            // An explicit Send survives termination before its forwarded callback.
            for submission in try NotificationReplyStore().submissions() {
                try importReplySubmission(submission)
            }
            guard try !pendingReplies(accountId: accountId).isEmpty else { return }
            let authManager = AuthManager.notificationSession
            if authManager.state == .initializing { await authManager.checkSession() }
            guard authManager.state == .authenticated, authManager.currentUser?.id == accountId else { return }
            if !authManager.hasNetworkAuthority { await authManager.ensureAdmitted() }
            guard authManager.hasNetworkAuthority else { return }
            let runtime = AppSessionCoordinator.shared
            _ = runtime.prepareAuthenticatedRuntime(lastOpenedChatId: authManager.currentUser?.lastOpened)
            let socket = runtime.webSocketManager
            if socket.connectionState != .connected {
                let grant = try await authManager.socketGrant()
                guard authManager.state == .authenticated, authManager.currentUser?.id == accountId else { return }
                socket.connect(sessionId: grant.sessionId, token: grant.wsToken,
                               syncState: runtime.chatStore.makeSyncClientState(clientSuggestionsCount: 0))
                let deadline = Date().addingTimeInterval(10)
                while socket.connectionState != .connected, Date() < deadline, !Task.isCancelled {
                    try await Task.sleep(for: .milliseconds(100))
                }
            }
            guard socket.connectionState == .connected else { return }
            var attempted = Set<String>()
            var failedChats = Set<String>()
            while let reply = try pendingReplies(accountId: accountId).first(where: {
                !attempted.contains($0.id) && !failedChats.contains($0.chatId)
            }) {
                attempted.insert(reply.id)
                do {
                    try await sendNotificationReply(reply, authManager: authManager)
                } catch {
                    failedChats.insert(reply.chatId)
                    NativeDiagnostics.warning("Notification reply remains queued: \(type(of: error))", category: "push_notifications")
                }
            }
        } catch {
            NativeDiagnostics.warning("Notification reply queue unavailable: \(type(of: error))", category: "push_notifications")
        }
    }

    override private init() {
        super.init()
        configureForLaunch()
    }

    func configureForLaunch() {
        #if DEBUG
        // Component preview processes never register devices or drain real replies.
        guard DevPreviewLaunchConfiguration.current == nil else { return }
        #endif
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        configureChatMessageCategory(center: center)
        if connectionObserver == nil {
            connectionObserver = AppSessionCoordinator.shared.webSocketManager.$connectionState
                .removeDuplicates()
                .sink { [weak self] state in
                    Task { @MainActor in
                        guard let self else { return }
                        if state == .connected {
                            self.refreshRegistration()
                            await self.flushQueuedReplies()
                        } else { self.refreshRegistration() }
                    }
                }
        }
        observeBadgeActivation()
        observeRegistrationAuthentication()
        Task { @MainActor in
            let settings = await center.notificationSettings()
            permissionAuthorized = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
            refreshRegistration()
            if permissionAuthorized, currentAuthenticatedNoticeContext() != nil {
                await registerForRemoteNotifications()
            }
        }
    }

    private func observeBadgeActivation() {
        #if os(iOS)
        guard badgeActivationObserver == nil else { return }
        badgeActivationObserver = NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)
            .sink { _ in
                Task { @MainActor in UnreadMessagesStore.shared.resynchronizeBadge() }
            }
        #endif
    }

    func requestPermission() async -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        configureChatMessageCategory(center: center)

        do {
            let granted = try await center.requestAuthorization(options: [.alert, .badge, .sound])
            permissionAuthorized = granted
            if granted {
                refreshRegistration()
                await registerForRemoteNotifications()
            } else { invalidateRegistration() }
            return granted
        } catch {
            NativeDiagnostics.warning("Notification permission request failed: \(type(of: error))", category: "push_notifications")
            return false
        }
    }

    func registerForRemoteNotifications() async {
        #if os(iOS)
        await MainActor.run {
            UIApplication.shared.registerForRemoteNotifications()
        }
        #elseif os(macOS)
        NSApplication.shared.registerForRemoteNotifications()
        #endif
    }

    func handleDeviceToken(_ token: Data) {
        let tokenString = token.map { String(format: "%02x", $0) }.joined()
        NativeDiagnostics.info("APNs device token received", category: "push_notifications")

        installationToken = tokenString
        do { try KeychainHelper.save(key: Self.deviceTokenKey, data: Data(tokenString.utf8)) }
        catch { NativeDiagnostics.warning("APNs installation token persistence failed: \(type(of: error))", category: "push_notifications") }
        refreshRegistration()
    }

    func unregisterCurrentDevice() async {
        invalidateRegistration()
        permissionAuthorized = false
        let auth = AuthManager.notificationSession
        let accountID = auth.currentUser?.id
        let profile = ServerProfile.current()
        let scope = OfflineStore.shared.scopeGeneration
        guard let stored = try? KeychainHelper.load(key: Self.deviceTokenKey),
              let token = String(data: stored, encoding: .utf8),
              !token.isEmpty, let accountID, auth.state == .authenticated else {
            isRegistered = false
            return
        }
        do {
            let _: Data = try await APIClient.shared.request(
                .delete,
                path: "/v1/notifications/unregister-device",
                serverProfile: profile,
                body: ["token": token, "device_id": Self.installationID],
                expectedAccountID: accountID, expectedScope: scope
            )
            guard auth.currentUser?.id == accountID, ServerProfile.current() == profile,
                  OfflineStore.shared.scopeGeneration == scope, installationToken == nil || installationToken == token else { return }
            try KeychainHelper.delete(key: Self.deviceTokenKey)
            installationToken = nil
            isRegistered = false
            #if os(iOS)
            UIApplication.shared.unregisterForRemoteNotifications()
            #elseif os(macOS)
            NSApplication.shared.unregisterForRemoteNotifications()
            #endif
        } catch {
            NativeDiagnostics.warning(
                "APNs device unregister acknowledgement failed: \(type(of: error))",
                category: "push_notifications"
            )
        }
    }

    private static var installationID: String {
        if let stored = try? KeychainHelper.load(key: installationIDKey),
           let existing = String(data: stored, encoding: .utf8),
           !existing.isEmpty {
            return existing
        }
        let created = UUID().uuidString.lowercased()
        do {
            try KeychainHelper.save(key: installationIDKey, data: Data(created.utf8))
        } catch {
            NativeDiagnostics.warning(
                "APNs installation identity persistence failed: \(type(of: error))",
                category: "push_notifications"
            )
        }
        return created
    }

    static var apnsPlatform: String {
        #if os(macOS)
        "macos"
        #else
        "ios"
        #endif
    }

    private static var apnsEnvironment: String {
        #if DEBUG
        "sandbox"
        #else
        "production"
        #endif
    }

    func handleRegistrationError(_ error: Error) {
        let failure = error as NSError
        NativeDiagnostics.warning("APNs registration failed: domain=\(failure.domain) code=\(failure.code)", category: "push_notifications")
    }

    func showChatMessageNotification(chatId: String, message: Message) {
        guard !chatId.isEmpty, let captured = currentAuthenticatedNoticeContext(),
              PushCompletionNoticePolicy.permits(expected: captured, current: currentAuthenticatedNoticeContext(),
                  notificationsEnabled: AuthManager.notificationSession.currentUser?.pushNotificationEnabled == true) else { return }
        let workspace = TeamWorkspaceContext.shared.snapshot
        let deletionVersion = OfflineStore.shared.chatDeletionVersion(chatId)
        Task {
            await scheduleChatMessageNotification(chatId: chatId, message: message, captured: captured,
                                                  workspace: workspace, deletionVersion: deletionVersion)
        }
    }

    private func scheduleChatMessageNotification(
        chatId: String, message: Message, captured: PushRegistrationContext,
        workspace: TeamWorkspaceSnapshot, deletionVersion: Int
    ) async {
        let messageID = message.id
        func isCurrent() -> Bool {
            TeamWorkspaceContext.shared.isCurrent(workspace)
                && OfflineStore.shared.chatDeletionVersion(chatId) == deletionVersion
                && PushCompletionNoticePolicy.permits(expected: captured, current: currentAuthenticatedNoticeContext(),
                    notificationsEnabled: AuthManager.notificationSession.currentUser?.pushNotificationEnabled == true)
        }
        guard isCurrent() else { return }
        let chatStore = AppSessionCoordinator.shared.chatStore
        let noticeChat = chatStore.chat(for: chatId) ?? OfflineStore.shared.loadChat(id: chatId)
        let readScope = noticeChat.map { PushReadCardPolicy.scopeID(accountID: captured.accountID,
            profile: captured.profile, teamID: $0.teamId) }
        let identifier = PushCompletionNoticePolicy.receiptID(context: captured, chatID: chatId, messageID: messageID)
        let ledger = UserDefaults.standard.stringArray(forKey: Self.completionNoticeLedgerKey) ?? []
        guard !ledger.contains(identifier), schedulingCompletionReceipts.insert(identifier).inserted else { return }
        defer { schedulingCompletionReceipts.remove(identifier) }
        let center = UNUserNotificationCenter.current()
        configureChatMessageCategory(center: center)

        let settings = await center.notificationSettings()
        guard (settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional), isCurrent() else {
            return
        }

        var display: NotificationPreviewCrypto.Display?
        var fallback = "chat_unavailable"
        if let noticeChat, noticeChat.teamId == workspace.teamID,
           !noticeChat.isHiddenFromNormalSurfaces, !IncognitoChatSession.isIncognitoChatId(chatId) {
            do {
                let preferences: PushCompletionNoticePolicy.PreviewPreferences = try await APIClient.shared.request(
                    .get, path: "/v1/push/preferences", serverProfile: captured.profile,
                    expectedAccountID: captured.accountID, expectedScope: captured.scope)
                guard preferences.alertsEnabled else { return }
                if let currentChat = chatStore.chat(for: chatId), currentChat.teamId == workspace.teamID {
                    display = PushCompletionNoticePolicy.display(chat: currentChat, message: message, preferences: preferences)
                    fallback = "no_display_content"
                }
            } catch {
                fallback = "preferences_unavailable"
            }
        }
        guard isCurrent() else { return }

        let content = UNMutableNotificationContent()
        content.title = display?.title ?? AppStrings.openMatesName
        content.body = display?.body ?? AppStrings.newMessageReceived
        content.sound = .default
        content.categoryIdentifier = NotificationAction.chatMessageCategory
        content.threadIdentifier = chatId
        content.userInfo = ["chat_id": chatId, "message_id": messageID]
        if let readScope { content.userInfo[PushReadCardPolicy.scopeKey] = readScope }
        if let noticeChat,
           let binding = try? NotificationReplyStore().unlockedBinding(),
           binding.accountID == captured.accountID,
           binding.serverURL == captured.profile.apiBaseURL.absoluteString {
            content.userInfo["openmates_local_reply_context"] = UUID().uuidString.lowercased()
            let workspace = NotificationReplyContext.Workspace(kind: noticeChat.teamId == nil ? "personal" : "team",
                hashedTeamID: noticeChat.teamId.map { NotificationReplyStore.digest(Data($0.utf8)) })
            let target = NotificationReplyContext(version: 1, registrationContextID: binding.registrationContextID,
                recipientAccountID: captured.accountID, notificationID: UUID().uuidString.lowercased(),
                chatID: chatId, messageID: messageID, workspace: workspace)
            if let digest = NotificationReplyStore.payloadDigest(userInfo: content.userInfo) {
                try? NotificationReplyStore().saveValidatedTarget(target, requestID: identifier,
                    payloadDigest: digest, keyFingerprint: binding.keyFingerprint)
            }
        }

        let request = UNNotificationRequest(
            identifier: identifier,
            content: content,
            trigger: nil
        )

        do {
            try await center.add(request)
            guard isCurrent() else {
                center.removePendingNotificationRequests(withIdentifiers: [identifier])
                center.removeDeliveredNotifications(withIdentifiers: [identifier])
                return
            }
            var updated = UserDefaults.standard.stringArray(forKey: Self.completionNoticeLedgerKey) ?? []
            if !updated.contains(identifier) { updated.append(identifier) }
            UserDefaults.standard.set(Array(updated.suffix(256)), forKey: Self.completionNoticeLedgerKey)
            NativeDiagnostics.event("chat_completion_notice_scheduled", category: "push_notifications",
                flags: ["local_preview": display != nil])
            if display == nil {
                NativeDiagnostics.info("Local chat notification fallback reason=\(fallback)", category: "push_notifications")
            }
        } catch {
            NativeDiagnostics.warning("Chat notification scheduling failed: \(type(of: error))", category: "push_notifications")
        }
    }

    func showWatchEmbedNotification(chatId: String, embedId: String) async {
        let center = UNUserNotificationCenter.current()
        var settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            settings = await center.notificationSettings()
        }
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
            return
        }

        let content = UNMutableNotificationContent()
        content.title = AppStrings.openMatesName
        content.body = AppStrings.embedTapToShowDetails
        content.sound = .default
        content.threadIdentifier = chatId
        content.userInfo = ["chat_id": chatId, "embed_id": embedId]

        let request = UNNotificationRequest(
            identifier: "openmates-watch-embed-\(chatId)-\(embedId)-\(UUID().uuidString)",
            content: content,
            trigger: nil
        )

        do {
            try await center.add(request)
        } catch {
            NativeDiagnostics.warning("Watch embed notification scheduling failed: \(type(of: error))", category: "push_notifications")
        }
    }

    func showWatchWebOpenNotification(_ payload: WatchPhoneOpenPayload) async {
        guard payload.destination(currentProfile: ServerProfile.current()) != nil else { return }
        let center = UNUserNotificationCenter.current()
        var settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            settings = await center.notificationSettings()
        }
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }

        let content = UNMutableNotificationContent()
        content.title = AppStrings.openMatesName
        content.body = AppStrings.tapToExplore
        content.sound = .default
        content.userInfo = payload.message
        let request = UNNotificationRequest(
            identifier: "openmates-watch-web-\(UUID().uuidString)",
            content: content,
            trigger: nil
        )
        do {
            try await center.add(request)
        } catch {
            NativeDiagnostics.warning("Watch web notification scheduling failed: \(type(of: error))", category: "push_notifications")
        }
    }

    private func configureChatMessageCategory(center: UNUserNotificationCenter) {
        center.setNotificationCategories(Self.notificationCategories())
    }

    static func notificationCategories() -> Set<UNNotificationCategory> {
        #if os(iOS)
        let replyAction = UNNotificationAction(identifier: NotificationAction.reply,
            title: AppStrings.sendAction, options: [.authenticationRequired])
        #else
        let replyAction = UNTextInputNotificationAction(
            identifier: NotificationAction.reply,
            title: AppStrings.clickToRespond,
            options: [],
            textInputButtonTitle: AppStrings.sendAction,
            textInputPlaceholder: AppStrings.typeMessage
        )
        #endif
        let category = UNNotificationCategory(
            identifier: NotificationAction.chatMessageCategory,
            actions: [replyAction],
            intentIdentifiers: [],
            options: []
        )
        return [category]
    }
}

// MARK: - UNUserNotificationCenterDelegate

extension PushNotificationManager: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        NativeDiagnostics.event("notification_presented", category: "push_notifications", flags: [
            "remote_push": notification.request.trigger is UNPushNotificationTrigger,
            "local_request": notification.request.trigger == nil
        ])
        guard notification.request.content.userInfo["type"] as? String != "workflow.run_completed" else { return [] }
        return [.banner, .sound, .badge]
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        NativeDiagnostics.event("notification_response", category: "push_notifications", flags: [
            "remote_push": response.notification.request.trigger is UNPushNotificationTrigger,
            "local_request": response.notification.request.trigger == nil
        ])
        let userInfo = response.notification.request.content.userInfo
        // Delayed retired pushes cannot open or resurrect a Workflow status alert.
        if userInfo["type"] as? String == "workflow.run_completed" {
            center.removeDeliveredNotifications(withIdentifiers: [response.notification.request.identifier])
            completionHandler()
            return
        }
        if userInfo["delivery_id"] != nil,
           response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            let fields = Dictionary(uniqueKeysWithValues: userInfo.compactMap { key, value -> (String, String)? in
                guard let key = key as? String, let value = value as? String else { return nil }
                return (key, value)
            })
            let route = WorkflowCompletionRoute.parse(fields)
            let completion = NotificationCompletionBox(completionHandler)
            let categoryIdentifier = response.notification.request.content.categoryIdentifier
            Task { @MainActor in
                defer { completion.complete() }
                guard categoryIdentifier == Self.NotificationAction.chatMessageCategory,
                      let route, let chatID = route.chatID else {
                    NativeDiagnostics.warning("Workflow notification tap had no chat route", category: "push_notifications")
                    return
                }
                if AppInterfaceSettings.shared.mode == .web {
                    // The web interface opens the Workflow's chat message itself.
                    NativeDiagnostics.info("Workflow notification tap routed to the web interface", category: "push_notifications")
                    pendingWebShellFragment = WebShellRoutes.notificationFragment(
                        chatID: chatID, embedID: nil, messageID: route.messageID, workflow: route)
                } else {
                    pendingWorkflowCompletion = route
                }
                UnreadMessagesStore.shared.resynchronizeBadge()
            }
            return
        }
        let watchMessage = Dictionary(uniqueKeysWithValues: userInfo.compactMap { key, value -> (String, Any)? in
            guard let key = key as? String else { return nil }
            return (key, value)
        })
        let completionMessageID = (userInfo["message_id"] as? String) ?? (userInfo["messageId"] as? String)
        if let payload = WatchPhoneOpenPayload.parse(watchMessage) {
            let actionIdentifier = response.actionIdentifier
            let completion = NotificationCompletionBox(completionHandler)
            Task { @MainActor in
                defer { completion.complete() }
                guard actionIdentifier == UNNotificationDefaultActionIdentifier,
                      let destination = payload.destination(currentProfile: ServerProfile.current()) else { return }
                #if os(iOS)
                UIApplication.shared.open(destination)
                #elseif os(macOS)
                NSWorkspace.shared.open(destination)
                #endif
            }
            return
        }
        #if os(iOS)
        if response.actionIdentifier == Self.NotificationAction.reply {
            let completion = NotificationCompletionBox(completionHandler)
            let requestID = response.notification.request.identifier
            let digest = NotificationReplyStore.payloadDigest(userInfo: userInfo)
            let category = response.notification.request.content.categoryIdentifier
            Task { @MainActor in
                defer { completion.complete() }
                guard category == Self.NotificationAction.chatMessageCategory, let digest else { return }
                do {
                    guard let submission = try NotificationReplyStore().submission(requestID: requestID, payloadDigest: digest) else { return }
                    // The immutable extension record, never cached_user or outer
                    // payload claims, supplies the queued owner/profile/target.
                    try self.importReplySubmission(submission)
                    await self.flushQueuedReplies()
                    UnreadMessagesStore.shared.resynchronizeBadge()
                } catch {
                    NativeDiagnostics.warning("Notification reply handoff remains pending", category: "push_notifications")
                }
            }
            return
        }
        #endif
        guard let chatId = (userInfo["chat_id"] as? String) ?? (userInfo["chatId"] as? String) else {
            completionHandler()
            return
        }
        let embedId = (userInfo["embed_id"] as? String) ?? (userInfo["embedId"] as? String)

        let actionIdentifier = response.actionIdentifier
        let replyText = (response as? UNTextInputNotificationResponse)?.userText
        let notificationId = response.notification.request.identifier
        let completion = NotificationCompletionBox(completionHandler)
        Task { @MainActor in
            defer { completion.complete() }
            if actionIdentifier == Self.NotificationAction.reply {
                let reply = replyText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let auth = AuthManager.notificationSession
                guard !reply.isEmpty, auth.hasNetworkAuthority, let accountId = auth.currentUser?.id else {
                    NativeDiagnostics.warning("Notification reply requires an account session", category: "push_notifications")
                    return
                }
                let identity = accountId + "\n" + ServerConfiguration.current.apiBaseURL.absoluteString + "\n" + notificationId + "\n" + chatId + "\n" + reply
                let id = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
                do {
                    try enqueueReply(NotificationReplyRequest(id: id, chatId: chatId, content: reply,
                        accountId: accountId, serverURL: ServerConfiguration.current.apiBaseURL.absoluteString))
                    NativeDiagnostics.info("Notification reply saved for delivery", category: "push_notifications")
                    Task { @MainActor in await self.flushQueuedReplies() }
                    // Allow normal session bootstrap/send to finish while the OS
                    // grants execution time. An offline reply remains protected
                    // in Keychain and is replayed on reconnect or the next launch.
                    let deadline = Date().addingTimeInterval(15)
                    while !completedReplyIds.contains(id), Date() < deadline, !Task.isCancelled {
                        try? await Task.sleep(for: .milliseconds(250))
                    }
                    UnreadMessagesStore.shared.resynchronizeBadge()
                } catch {
                    NativeDiagnostics.warning("Notification reply persistence failed: \(type(of: error))", category: "push_notifications")
                }
            } else {
                handleNotificationResponse(actionIdentifier: actionIdentifier, chatId: chatId, embedId: embedId,
                    messageID: completionMessageID)
            }
        }
    }

    private func handleNotificationResponse(actionIdentifier: String, chatId: String, embedId: String?, messageID: String?) {
        if actionIdentifier == Self.NotificationAction.openChat ||
            actionIdentifier == UNNotificationDefaultActionIdentifier {
            NativeDiagnostics.info("Notification open action received", category: "push_notifications")
            completionCatchUpIntent = ChatNotificationCatchUpIntent(chatID: chatId, messageID: messageID)
            if AppInterfaceSettings.shared.mode == .web {
                NativeDiagnostics.info("Notification tap routed to the web interface", category: "push_notifications")
                pendingWebShellFragment = WebShellRoutes.notificationFragment(
                    chatID: chatId, embedID: embedId, messageID: messageID, workflow: nil)
            } else {
                pendingEmbedId = embedId
                pendingChatId = chatId
            }
            // Chat activation clears only its target; retain other unread chats.
            UnreadMessagesStore.shared.resynchronizeBadge()
        }
    }

    /// Best effort on this executing device after the exact viewed-message ACK.
    /// Account/server/Team/deletion fences are rechecked after OS inventory reads.
    func removeAcknowledgedChatNotifications(chatID: String, messageIDs: Set<String>,
        accountID: String, profile: ServerProfile, scope: UUID, team: TeamWorkspaceSnapshot,
        deletion: Int) async {
        func isCurrent() -> Bool {
            let current = TeamWorkspaceContext.shared.snapshot
            return !Task.isCancelled && AuthManager.notificationSession.hasNetworkAuthority
                && AuthManager.notificationAccountId == accountID && ServerProfile.current() == profile
                && OfflineStore.shared.scopeGeneration == scope && current.accountID == team.accountID
                && current.server == team.server && current.scope == team.scope
                && current.teamID == team.teamID && current.epoch == team.epoch
                && team.accountID == accountID && team.server == profile && team.scope == scope
                && OfflineStore.shared.chatDeletionVersion(chatID) == deletion
        }
        guard !messageIDs.isEmpty, isCurrent() else { return }
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        guard isCurrent() else { return }
        let pending = await center.pendingNotificationRequests()
        guard isCurrent() else { return }
        let readScope = PushReadCardPolicy.scopeID(accountID: accountID, profile: profile, teamID: team.teamID)
        let deliveredIDs = delivered.compactMap { notification in
            PushReadCardPolicy.matches(userInfo: notification.request.content.userInfo, scopeID: readScope,
                chatID: chatID, messageIDs: messageIDs) ? notification.request.identifier : nil
        }
        let pendingIDs = pending.compactMap { request in
            PushReadCardPolicy.matches(userInfo: request.content.userInfo, scopeID: readScope,
                chatID: chatID, messageIDs: messageIDs) ? request.identifier : nil
        }
        if !deliveredIDs.isEmpty { center.removeDeliveredNotifications(withIdentifiers: deliveredIDs) }
        if !pendingIDs.isEmpty { center.removePendingNotificationRequests(withIdentifiers: pendingIDs) }
    }
}

// MARK: Web interface registration (TASK-4146)

/// What the web interface needs to register this installation itself. The web
/// app posts it to `/v1/notifications/register-device` with its own session, so
/// the account check stays the server's. The preview key pair stays in the
/// Keychain; only its public half leaves the device, exactly as in native mode.
struct WebShellPushRegistration: Equatable, Sendable {
    let permission: String
    let token: String?
    let deviceID: String
    let environment: String
    let publicKey: String?
    let encryptionVersion: String
}

extension PushNotificationManager {
    func webShellRegistration(prompt: Bool) async -> WebShellPushRegistration {
        let center = UNUserNotificationCenter.current()
        var status = await center.notificationSettings().authorizationStatus
        if status == .notDetermined, prompt {
            _ = await requestPermission()
            status = await center.notificationSettings().authorizationStatus
        }
        let permission: String
        switch status {
        case .authorized, .provisional, .ephemeral: permission = "granted"
        case .denied: permission = "denied"
        default: permission = "default"
        }
        // APNs hands out the current token on each registration; the stored one
        // is only a fallback when this launch has not received one in time.
        if permission == "granted", installationToken == nil {
            await registerForRemoteNotifications()
            for _ in 0..<50 where installationToken == nil {
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
        let token = installationToken ?? storedDeviceToken()
        return WebShellPushRegistration(
            permission: permission, token: permission == "granted" ? token : nil,
            deviceID: Self.installationID, environment: Self.apnsEnvironment,
            publicKey: NotificationPreviewCrypto.loadOrCreatePublicKey(),
            encryptionVersion: NotificationPreviewCrypto.encryptionVersion)
    }

    private func storedDeviceToken() -> String? {
        guard let stored = try? KeychainHelper.load(key: Self.deviceTokenKey),
              let token = String(data: stored, encoding: .utf8), !token.isEmpty else { return nil }
        return token
    }
}
