// Web sources: services/voiceCall.ts, voiceCallMessages.ts, voiceCallPrivacy.ts.
// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.chat.fixed-binding, video-call.chat.transcripts,
// video-call.chat.compressed-context, video-call.privacy.first-call-warning,
// video-call.audio.spoken-rich-response, video-call.audio.complete-turn-admission, video-call.audio.intentional-interruption,
// video-call.video.input-and-output, video-call.video.source-frame-provenance
#if !os(watchOS)
import Foundation
import CryptoKit

/// Root passes its allocated draft UUID; this factory never creates an alternate
/// chat identity. Existing chats must already have their canonical key wrapper.
enum NativeVoiceCallAppDestination: Sendable {
    case existing(chatID: String)
    case newPersonal(chatID: UUID, mateCategory: String)
}

@MainActor
protocol NativeVoiceCallAppDriving: AnyObject {
    func bind(consent: @escaping @MainActor @Sendable () async -> Bool,
              event: @escaping @MainActor @Sendable (NativeVoiceCallEvent) async -> Void)
    func start(_ destination: NativeVoiceCallAppDestination) async throws
    func sendText(_ text: String) async throws -> String
    func setMuted(_ muted: Bool) async
    func sendCameraState(_ enabled: Bool) async
    func sendCameraFrame(_ frame: NativeVoiceCallCameraFrame) async
    func hangup() async
    func invalidate() async
    func snapshot() async -> NativeVoiceCallSnapshot
    func respondToTool(_ frame: NativeVoiceCallFrame) async throws
    /// Real audio level bars (mic while live and unmuted, assistant playback); default: none.
    func bindMeter(_ sink: @escaping @MainActor @Sendable ([Float]) -> Void)
}

extension NativeVoiceCallAppDriving {
    func bindMeter(_ sink: @escaping @MainActor @Sendable ([Float]) -> Void) {}
    func sendCameraState(_ enabled: Bool) async {}
    func sendCameraFrame(_ frame: NativeVoiceCallCameraFrame) async {}
}

/// Retain once per authenticated app root, outside navigation destinations.
/// All transport requests use the real owner/profile/workspace and personal
/// context fences. No overview page is used to assert history completeness.
@MainActor
final class NativeVoiceCallAppFactory: NativeVoiceCallAppDriving {
    private let auth: AuthManager
    private let store: ChatStore
    private let socket: WebSocketManager
    private let profile: ServerProfile
    private var consent: (@MainActor @Sendable () async -> Bool)?
    private var downstream: (@MainActor @Sendable (NativeVoiceCallEvent) async -> Void)?
    private var binding: (scope: NativeVoiceCallScope, team: TeamWorkspaceSnapshot, keyFence: KeyRevocationFence)?
    private var prepared: (chat: Chat, needsConfirmation: Bool)?
    private var metadata: NativeVoiceCallFrame = [:]
    private var pump: Task<Void, Never>?
    private var pumpDirty = false
    private var pumpID: UUID?
    private let directory: URL

    init(auth: AuthManager, store: ChatStore, socket: WebSocketManager) {
        self.auth = auth; self.store = store; self.socket = socket
        self.profile = ServerProfile.current()
        directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("OpenMates/voice-call", isDirectory: true)
    }
    func bind(consent: @escaping @MainActor @Sendable () async -> Bool,
              event: @escaping @MainActor @Sendable (NativeVoiceCallEvent) async -> Void) {
        self.consent = consent; downstream = event
    }
    // Binding the meter at launch must not build the call's audio graph: its
    // node constructors look up audio units over XPC on the main thread.
    func bindMeter(_ sink: @escaping @MainActor @Sendable ([Float]) -> Void) {
        meterSink = sink
        builtAudio?.levelSink = sink
    }
    private func check(_ scope: NativeVoiceCallScope) throws {
        guard !Task.isCancelled, let binding, binding.scope == scope else { throw NativeVoiceCallError.scopeChanged }
        let keys = ChatKeyManager.shared
        let accountCurrent = auth.state == .authenticated && auth.currentUser?.id == scope.accountID
        let profileCurrent = profile == ServerProfile.current() && scope.profileID == profile.id
        let workspaceCurrent = scope.workspaceGeneration == OfflineStore.shared.scopeGeneration
        let keyCurrent = keys.isCurrent(binding.keyFence, for: scope.chatID)
        let teamCurrent = binding.team.teamID == nil && TeamWorkspaceContext.shared.isCurrent(binding.team)
        let wrapperCurrent = prepared.map { keys.encryptedKey(for: scope.chatID) == $0.chat.encryptedChatKey } ?? true
        guard accountCurrent, profileCurrent, workspaceCurrent, keyCurrent, teamCurrent, wrapperCurrent else {
            NativeDiagnostics.event("native_call_scope_check_failed", category: "voice_call", flags: [
                "account_current": accountCurrent, "profile_current": profileCurrent,
                "workspace_current": workspaceCurrent, "key_current": keyCurrent,
                "team_current": teamCurrent, "wrapper_current": wrapperCurrent
            ])
            throw NativeVoiceCallError.scopeChanged
        }
    }
    private func current(_ scope: NativeVoiceCallScope) -> Bool { (try? check(scope)) != nil }
    private lazy var crypto = NativeVoiceCallChatCryptography(key: { @MainActor [weak self] scope in
        guard let self else { throw NativeVoiceCallError.scopeChanged }; try check(scope)
        guard let key = ChatKeyManager.shared.key(for: scope.chatID) else { throw NativeVoiceCallError.contextUnavailable }
        return key
    }, isCurrent: { [weak self] scope in await self?.current(scope) == true })
    private lazy var storage = NativeVoiceCallFileOutboxStorage(directory: directory)
    private lazy var canonical = NativeVoiceCallCanonicalPersistence(crypto: crypto,
        storage: NativeVoiceCallFileAuxiliaryStorage(directory: directory),
        isCurrent: { [weak self] scope in await self?.current(scope) == true },
        keyVersion: { @MainActor [weak self] scope in
            guard let self else { throw NativeVoiceCallError.scopeChanged }; try check(scope)
            guard let value = metadata["key_version"]?.number else { return nil }
            guard value >= 1, value <= Double(UInt32.max), value.rounded(.down) == value
            else { throw NativeVoiceCallError.contextUnavailable }; return Int(value)
        }, request: { [weak self] scope, frame, response in
            guard let self else { throw NativeVoiceCallError.scopeChanged }
            return try await self.request(scope, frame: frame, response: response)
        })
    private lazy var outbox = NativeVoiceCallOutbox(crypto: crypto, storage: storage,
        isCurrent: { [weak self] scope in await self?.current(scope) == true },
        checkpoint: { [weak self] scope, callID, frame in
            guard let self else { throw NativeVoiceCallError.scopeChanged }
            return try await self.canonical.persist(scope: scope, callID: callID, frame: frame)
        })
    private var meterSink: (@MainActor @Sendable ([Float]) -> Void)?
    private var builtAudio: NativeVoiceCallAppleAudio?
    /// Built on first use by the call controller, never at launch.
    private var audio: NativeVoiceCallAppleAudio {
        if let builtAudio { return builtAudio }
        let made = NativeVoiceCallAppleAudio(invalidated: { [weak self] in await self?.audioInvalidated() })
        made.levelSink = meterSink
        builtAudio = made
        return made
    }
    private lazy var environment: NativeVoiceCallEnvironment = {
        let base = NativeVoiceCallAppleEnvironment.make(authManager: auth, profile: profile,
            consentDecision: { [weak self] in await self?.consent?() ?? false },
            context: { [weak self] scope in
                guard let self else { throw NativeVoiceCallError.scopeChanged }
                try await self.check(scope)
                return try .init(messages: [], mateCategory: scope.mateCategory, canonicalRangeComplete: true)
            })
        return NativeVoiceCallEnvironment(isCurrent: { [weak self] scope in await self?.current(scope) == true },
            ensureConsent: base.ensureConsent, authentication: base.authentication, context: base.context,
            openingRouting: { [weak self] scope in
                guard let self else { throw NativeVoiceCallError.scopeChanged }
                return try await self.openingRouting(scope)
            },
            prepare: { [weak self] scope in
                guard let self else { throw NativeVoiceCallError.scopeChanged }; try await self.confirm(scope)
            }, submitTurn: { [weak self] scope, transcript in
                guard let self else { throw NativeVoiceCallError.scopeChanged }
                try await self.submitTurn(scope: scope, transcript: transcript)
            }, interruptAssistant: { [weak self] scope, id, taskID in
                guard let self else { throw NativeVoiceCallError.scopeChanged }
                try await self.interruptAssistant(scope: scope, messageID: id, taskID: taskID)
            }, now: base.now, sleep: base.sleep)
    }()

    private func openingRouting(_ scope: NativeVoiceCallScope) throws -> NativeVoiceCallFrame {
        try check(scope)
        let preferences = NativeModelDisabledPreferences().read(
            server: profile.apiBaseURL.absoluteString, user: scope.accountID)
        return [
            "disabled_ai_models": .array(preferences.disabled_ai_models.sorted().map(NativeVoiceCallJSON.string)),
            "disabled_ai_servers": .object(preferences.disabled_ai_servers.mapValues {
                .array($0.sorted().map(NativeVoiceCallJSON.string))
            }),
            "server_region_preference": .string(ServerRegionSetting.storedText(ServerRegionSetting.shared.preference)),
        ]
    }
    private let sourceFrames = NativeVoiceCallSourceFrames.live()
    private lazy var controller: NativeVoiceCallController = NativeVoiceCallController(environment: environment, audio: audio, persistence: outbox,
        transportFactory: { NativeVoiceCallURLSessionTransport(cookieStorage: OpenMatesSharedEnvironment.cookieStorage) },
        sourceFrameAnswer: { [sourceFrames] frame, callID, chatID in
            await sourceFrames.answer(frame: frame, callID: callID, chatID: chatID)
        },
        eventHandler: { [weak self] event in await self?.receive(event) })

    private func audioInvalidated() async { await controller.invalidateScope() }

    func start(_ destination: NativeVoiceCallAppDestination) async throws {
        let state = await controller.snapshot()
        guard state.status != .live, state.status != .connecting, consent != nil, downstream != nil,
              auth.state == .authenticated, let owner = auth.currentUser?.id,
              profile == ServerProfile.current(), TeamWorkspaceContext.shared.snapshot.teamID == nil
        else { throw NativeVoiceCallError.callUnavailable }
        let generation = OfflineStore.shared.scopeGeneration
        let team = TeamWorkspaceContext.shared.snapshot
        let chat: Chat
        let fresh: Bool
        let localDraftWasPresent: Bool
        let selectedMate: String
        switch destination {
        case .existing(let id):
            guard UUID(uuidString: id) != nil, let existing = store.chat(for: id),
                  existing.teamId == nil, existing.isSharedByOthers != true,
                  let wrapper = existing.encryptedChatKey, !wrapper.isEmpty
            else { throw NativeVoiceCallError.contextUnavailable }
            chat = existing; fresh = false; localDraftWasPresent = false
            selectedMate = existing.category ?? "general_knowledge"
        case .newPersonal(let id, let mate):
            guard !mate.isEmpty else { throw NativeVoiceCallError.invalidState }
            let chatID = id.uuidString.lowercased()
            if let local = store.chat(for: chatID) {
                guard NativeVoiceCallLocalDraftPromotion.eligible(local, chatID: chatID),
                      store.messages(for: chatID).isEmpty,
                      local.hasNonEmptyDraft == true || DraftService.shared.activeNewChatDraftId == chatID
                else { throw NativeVoiceCallError.contextUnavailable }
                chat = local; localDraftWasPresent = true
            } else {
                let now = ISO8601DateFormatter().string(from: Date())
                chat = Chat(id: chatID, title: nil, lastMessageAt: nil, createdAt: now,
                    updatedAt: nil, isArchived: false, isPinned: false, appId: nil, category: mate,
                    encryptedTitle: nil, encryptedChatKey: nil, messagesV: 0, titleV: 0, metadataV: 0)
                localDraftWasPresent = false
            }
            fresh = true; selectedMate = mate
        }
        let scope = NativeVoiceCallScope(accountID: owner, profileID: profile.id,
            workspaceGeneration: generation, chatID: chat.id, mateCategory: selectedMate)
        let keys = ChatKeyManager.shared
        let keyFence = keys.fence(for: scope.chatID)
        let previousPump = pump; previousPump?.cancel(); await previousPump?.value
        pump = nil; pumpDirty = false
        // A typed answer still streaming in this chat keeps running: starting a call never
        // waits for or cancels it (feature.video-call, same as web).
        binding = (scope, team, keyFence); prepared = nil; metadata = [:]
        do {
            try check(scope)
            guard let master = try await CryptoManager.shared.loadMasterKey(for: owner)
            else { throw NativeVoiceCallError.contextUnavailable }
            try check(scope)
            let wrapper: String
            if let existing = chat.encryptedChatKey {
                let key = try await CryptoManager.shared.unwrapChatKey(encryptedChatKeyBase64: existing, masterKey: master)
                try check(scope)
                guard keys.installValidatedKey(key, encryptedKey: existing, for: chat.id,
                    expectedGeneration: keys.cacheGeneration) == existing else { throw NativeVoiceCallError.scopeChanged }
                wrapper = existing
            } else {
                let key = await keys.createKeyForNewChat(chat.id)
                try check(scope)
                let proposed = try await CryptoManager.shared.wrapChatKey(key, masterKey: master)
                try check(scope)
                guard let stored = keys.rememberNewEncryptedKeyIfAbsent(proposed, for: chat.id, matching: key)
                else { throw NativeVoiceCallError.scopeChanged }
                wrapper = stored
            }
            var preparedChat = chat
            if fresh {
                let latest = store.chat(for: chat.id)
                guard !localDraftWasPresent || latest != nil, store.messages(for: chat.id).isEmpty else { throw NativeVoiceCallError.scopeChanged }
                // Key wrapping suspends. Preserve newer draft version/flags and
                // refuse deletion, canonical ownership or a changed Mate.
                preparedChat = try NativeVoiceCallLocalDraftPromotion.prepare(latest ?? chat,
                    chatID: chat.id, encryptedChatKey: wrapper, mate: scope.mateCategory)
                store.upsertChat(preparedChat)
            }
            prepared = (preparedChat, fresh)
            try check(scope)
            try await controller.start(scope: scope)
        } catch { binding = nil; prepared = nil; throw error }
    }
    private func expected() throws -> NativeVoiceCallChatAdmissionProof.Expected {
        guard let chat = prepared?.chat, let wrapper = chat.encryptedChatKey,
              let messages = chat.messagesV, let title = chat.titleV, let metadata = chat.metadataV
        else { throw NativeVoiceCallError.contextUnavailable }
        return .init(chatID: chat.id, encryptedChatKey: wrapper,
            versions: .init(messages: messages, title: title, metadata: metadata))
    }
    private func confirm(_ scope: NativeVoiceCallScope) async throws {
        try check(scope)
        guard socket.isConnected, let prepared else { throw NativeVoiceCallError.connectionLost }
        if prepared.needsConfirmation {
            let expected = try expected(), now = floor(Date().timeIntervalSince1970)
            let category = try await crypto.encrypt(scope.mateCategory, scope: scope)
            let ack = try await request(scope, frame: ["type": .string("encrypted_chat_metadata"),
                "chat_id": .string(scope.chatID), "encrypted_chat_key": .string(expected.encryptedChatKey),
                "encrypted_category": .string(category), "created_at": .number(now),
                "versions": .object(["messages_v": .number(0), "title_v": .number(0),
                    "metadata_v": .number(0), "last_edited_overall_timestamp": .number(now)])], response: "encrypted_metadata_stored")
            let proof = NativeVoiceCallChatAdmissionProof(readAuthoritative: { [weak self] in
                guard let self else { throw NativeVoiceCallError.scopeChanged }
                let data: Data
                do {
                    data = try await self.read(scope, method: .post, path: "/v1/chats/metadata/batch",
                        body: ["chat_ids": [scope.chatID]])
                } catch APIError.httpError(status: 404, message: _) {
                    // The queued write may still be invisible to the owner-scoped read.
                    return []
                }
                guard data.count <= 2 * 1_024 * 1_024,
                      let frame = try? JSONDecoder().decode(NativeVoiceCallFrame.self, from: data),
                      case .array(let rows)? = frame["chats"], rows.count <= 1,
                      rows.allSatisfy({ $0.object != nil }) else { throw NativeVoiceCallError.persistenceFailed }
                return rows.compactMap(\.object)
            }, checkCurrent: { [weak self] in
                guard let self else { throw NativeVoiceCallError.scopeChanged }; try await self.check(scope)
            })
            _ = try await proof.confirm(queueReceipt: ack, expected: expected)
            try check(scope); self.prepared = (prepared.chat, false)
        }
        _ = try await freshMetadata(scope)
        try await AssistantSpeechAppRuntime.shared.beginLiveCallSpeech(chatID: scope.chatID) { [weak self] speaking, generating, id, taskID, text, language in
            await self?.controller.updateAssistantState(speaking: speaking, generating: generating, messageID: id, taskID: taskID, text: text, language: language)
        }
        // Retained final revisions from an interrupted earlier call must reach
        // canonical history before this call reads context or opens a provider.
        startPump(scope)
        await pump?.value
        try check(scope)
        guard try await outbox.pendingFrames(scope: scope).isEmpty else {
            throw NativeVoiceCallError.persistenceFailed
        }
    }
    private func freshMetadata(_ scope: NativeVoiceCallScope) async throws -> NativeVoiceCallFrame {
        // A call requests an exact refresh, not a bulk inventory comparison.
        // A just-admitted chat can be absent from an older catalog snapshot.
        let frame = try await request(scope, frame: ["type": .string("phased_sync_request"), "phase": .string("phase2"),
            "refresh_chat_ids": .array([.string(scope.chatID)]), "client_chat_ids": .array([]),
            "client_chat_versions": .object([:]), "team_id": .null,
            "context_epoch": .number(Double(binding?.team.epoch ?? 0))], response: "phase_2_last_20_chats_ready")
        let rows: [NativeVoiceCallFrame]
        if case .array(let items)? = frame["chats"] { rows = items.compactMap { $0.object?["chat_details"]?.object ?? $0.object } }
        else if case .array(let items)? = frame["recent_chat_metadata"] { rows = items.compactMap(\.object) }
        else { throw NativeVoiceCallError.contextUnavailable }
        let matches = rows.filter { ($0["id"]?.string ?? $0["chat_id"]?.string) == scope.chatID }
        guard matches.count == 1, let selected = matches.first,
              selected["chat_visibility"]?.string != "public", selected["is_shared_by_others"]?.bool != true
        else { throw NativeVoiceCallError.contextUnavailable }
        _ = try NativeVoiceCallChatAdmissionProof.validate(selected, expected: expected(), exactVersions: false)
        try check(scope); metadata = selected; return selected
    }
    private func get(_ scope: NativeVoiceCallScope, path: String) async throws -> Data {
        try await read(scope, method: .get, path: path)
    }

    private func read(_ scope: NativeVoiceCallScope, method: HTTPMethod, path: String,
                      body: (any Encodable & Sendable)? = nil) async throws -> Data {
        try check(scope)
        guard let binding else { throw NativeVoiceCallError.scopeChanged }
        let data = try await APIClient.shared.request(method, path: path, serverProfile: profile, body: body,
            headers: ["Cache-Control": "no-cache", "Pragma": "no-cache"], expectedAccountID: scope.accountID,
            expectedScope: scope.workspaceGeneration,
            expectedTeamContext: .init(epoch: binding.team.epoch, teamID: nil))
        try check(scope); return data
    }
    private func freshMemoryMetadata(_ scope: NativeVoiceCallScope) async throws -> [String] {
        try check(scope)
        let receipt = try await NativePersonalPrivacyRuntime.shared.freshForQueuedRevision(
            requestID: UUID().uuidString, socket: socket)
        try check(scope)
        return receipt.privacy.metadataKeys
    }
    private func loadContext(_ scope: NativeVoiceCallScope) async throws -> NativeVoiceCallContext {
        let loader = NativeVoiceCallCanonicalContextLoader(request: { [weak self] scope, path in
            guard let self else { throw NativeVoiceCallError.scopeChanged }; return try await self.get(scope, path: path)
        }, decrypt: { [weak self] cipher, scope in
            guard let self else { throw NativeVoiceCallError.scopeChanged }; return try await self.crypto.decrypt(cipher, scope: scope)
        }, metadata: { [weak self] scope in
            guard let self else { throw NativeVoiceCallError.scopeChanged }; return try await self.freshMetadata(scope)
        }, isCurrent: { [weak self] scope in await self?.current(scope) == true },
        projectContext: { [weak self] scope, activeFocus in
            guard let self else { throw NativeVoiceCallError.scopeChanged }
            try await self.check(scope)
            let reader = await NativeVoiceCallProjectContext(scope: scope, request: { [weak self] path in
                guard let self else { throw NativeVoiceCallError.scopeChanged }
                return try await self.get(scope, path: path)
            }, checkCurrent: { [weak self] in
                guard let self else { throw NativeVoiceCallError.scopeChanged }; try self.check(scope)
            })
            var fields = try await reader.load(activeFocus: activeFocus)
            try await self.check(scope)
            // Existing first-party snapshot compiler verifies actual encrypted
            // Personal rows and reconciles current privacy. Only availability
            // keys cross the call context; bodies still require explicit consent.
            let metadata = try await self.freshMemoryMetadata(scope)
            try await self.check(scope)
            fields["app_settings_memories_metadata"] = .array(metadata.map(NativeVoiceCallJSON.string))
            return fields
        })
        return try await loader.load(scope: scope)
    }
    private func request(_ scope: NativeVoiceCallScope, frame: NativeVoiceCallFrame,
                         response: String) async throws -> NativeVoiceCallFrame {
        try check(scope)
        guard socket.isConnected, let type = frame["type"]?.string else { throw NativeVoiceCallError.connectionLost }
        let generation = socket.transportGeneration
        let data = try JSONEncoder().encode(frame)
        guard data.count <= NativeVoiceCallWire.maximumFrameBytes,
              var payload = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw NativeVoiceCallError.invalidResponse }
        payload.removeValue(forKey: "type")
        let requestID = frame["request_id"]?.string
        let messageID = frame["message_id"]?.string ?? frame["message"]?.object?["message_id"]?.string
        let checkpointID = frame["checkpoint_id"]?.string
        let isLifecycleReceipt = response == "system_message_confirmed"
        let timeout: Duration = response == "chat_compression_checkpoint_stored" ? .seconds(30)
            : response == "call_message_confirmed" || response == "system_message_confirmed" ? .seconds(15) : .seconds(5)
        let answer = try await socket.sendAndWait(WSOutboundMessage(type: type, payload: payload),
            responseType: response, timeout: timeout, matching: { fields in
                if isLifecycleReceipt {
                    NativeDiagnostics.event("native_call_notice_socket_match", category: "voice_call",
                        flags: ["chat_matches": fields["chat_id"] as? String == scope.chatID,
                                "message_matches": fields["message_id"] as? String == messageID])
                }
                if let id = fields["chat_id"] as? String, id != scope.chatID { return false }
                if response != "phase_2_last_20_chats_ready", fields["chat_id"] as? String != scope.chatID { return false }
                if let requestID, fields["request_id"] as? String != requestID { return false }
                if let messageID, fields["message_id"] as? String != messageID { return false }
                if let checkpointID,
                   (fields["checkpoint"] as? [String: Any])?["id"] as? String != checkpointID { return false }
                return true
            }, beforeSend: { [weak self] in
                guard let self else { throw NativeVoiceCallError.scopeChanged }; try check(scope)
                guard socket.transportGeneration == generation else { throw NativeVoiceCallError.connectionLost }
            })
        if isLifecycleReceipt {
            NativeDiagnostics.event("native_call_notice_socket_answer", category: "voice_call",
                flags: ["same_transport": socket.transportGeneration == generation])
        }
        try check(scope)
        guard socket.transportGeneration == generation else { throw NativeVoiceCallError.connectionLost }
        Self.advanceMessagesVersion(store, chatID: scope.chatID, receipt: response, fields: answer.fields)
        let result = try JSONSerialization.data(withJSONObject: answer.fields)
        guard result.count <= 2 * 1_024 * 1_024 else { throw NativeVoiceCallError.invalidResponse }
        var decoded = try JSONDecoder().decode(NativeVoiceCallFrame.self, from: result)
        decoded["type"] = .string(response); return decoded
    }
    /// Call/system message receipts carry the chat's authoritative `messages_v`
    /// (as in the core's VERSION_RECEIPT_FRAMES); apply it monotonically so the
    /// next typed or voice send is not built on a stale version.
    static func advanceMessagesVersion(_ store: ChatStore, chatID: String, receipt: String, fields: [String: Any]) {
        guard ["call_message_confirmed", "call_message_changed", "system_message_confirmed"].contains(receipt),
              let version = (fields["messages_v"] as? NSNumber)?.intValue else { return }
        store.advanceMessagesVersion(chatId: chatID, to: version)
    }
    private func submitTurn(scope: NativeVoiceCallScope, transcript: NativeVoiceCallTranscript) async throws {
        try check(scope)
        guard transcript.role == .user, transcript.final, store.chat(for: scope.chatID) != nil else {
            throw NativeVoiceCallError.contextUnavailable
        }
        await controller.updateAssistantState(speaking: false, generating: true, messageID: nil, text: "")
        let heardBoundary = AssistantSpeechAppRuntime.shared.pendingHeardBoundary(chatID: scope.chatID)
        // The core stores the turn, starts the reply and shows both through the
        // chat window; this only reports whether the core admitted the turn.
        let options = CoreSendMapping.options(
            reservedMessageId: transcript.messageID,
            voiceCall: CoreSendMapping.voiceCallTurn(
                callID: transcript.callID, turnID: transcript.messageID, heardBoundary: heardBoundary))
        let acceptance = await CoreChatActions.shared.startTurn(
            .send(text: transcript.text, options: options), chatId: scope.chatID, onEnd: { _ in })
        try check(scope)
        switch acceptance {
        case .accepted:
            AssistantSpeechAppRuntime.shared.acceptHeardBoundary(heardBoundary, chatID: scope.chatID)
        case .rejected(let failure):
            throw failure == .Offline ? NativeVoiceCallError.connectionLost : NativeVoiceCallError.textRejected
        case .cancelled:
            throw NativeVoiceCallError.scopeChanged
        case .noCore:
            throw NativeVoiceCallError.contextUnavailable
        }
    }
    private func interruptAssistant(scope: NativeVoiceCallScope, messageID: String?, taskID: String?) async throws {
        try check(scope)
        // Playback only: an interruption never stops the answer itself, which
        // finishes as text in the chat (feature.video-call, same as web).
        _ = await AssistantSpeechAppRuntime.shared.interruptLiveCallSpeech(chatID: scope.chatID, messageID: messageID, taskID: taskID)
        try check(scope)
    }
    private func receive(_ event: NativeVoiceCallEvent) async {
        if case .state(let snapshot) = event, snapshot.status == .live {
            AssistantSpeechAppRuntime.shared.bindLiveCallID(snapshot.callID)
        }
        // Ordinary chat sync owns all assistant markdown, embeds and attribution.
        // The call event is only a final user/composer acceptance signal.
        await downstream?(event)
    }
    private func startPump(_ scope: NativeVoiceCallScope) {
        guard pump == nil else { pumpDirty = true; return }; pumpDirty = false
        let token = UUID(); pumpID = token
        pump = Task { [weak self] in
            guard let self else { return }
            defer {
                if pumpID == token {
                    pump = nil; pumpID = nil
                    if pumpDirty, current(scope) { pumpDirty = false; startPump(scope) }
                }
            }
            do {
                while current(scope) {
                    let frames = try await outbox.pendingFrames(scope: scope)
                    if frames.isEmpty { return }
                    for frame in frames {
                        var accepted = false
                        // Same retry spacing as the web call (TURN_WRITE_RETRY_DELAYS_MS).
                        for (attempt, delay) in [1_500, 4_000, 8_000, 0].enumerated() {
                            let ack: NativeVoiceCallFrame
                            do { ack = try await request(scope, frame: frame, response: "call_message_confirmed") }
                            catch {
                                guard !Task.isCancelled, current(scope) else { throw CancellationError() }
                                if attempt < 3 { try await Task.sleep(for: .milliseconds(delay)) }
                                continue
                            }
                            // A local storage failure is unrecoverable; delivery failures are not.
                            guard try await outbox.acknowledge(scope: scope, frame: ack) else { throw NativeVoiceCallError.persistenceFailed }
                            accepted = true; break
                        }
                        // The turn stays in the durable outbox. The call keeps
                        // running and the pump delivers it later (TASK-5052,
                        // video-call.chat.fixed-binding): an undelivered turn
                        // never ends the call.
                        guard accepted else { retryPumpLater(scope); return }
                    }
                }
            } catch { pumpDirty = false; if !Task.isCancelled, current(scope) { await controller.persistenceFailed() } }
        }
    }
    private func retryPumpLater(_ scope: NativeVoiceCallScope) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard let self, !Task.isCancelled, current(scope) else { return }
            startPump(scope)
        }
    }
    /// Root calls only after the same shared embed coordinator confirms canonical
    /// encrypted storage. The controller additionally checks its issued origin.
    func associateCommittedArtifact(scope: NativeVoiceCallScope, callID: String, functionCallID: String,
        assistantMessageID: String, userMessageID: String, reference: NativeVoiceCallFrame
    ) async throws {
        try check(scope)
        try await controller.associateCommittedArtifact(scope: scope, callID: callID, functionCallID: functionCallID,
            assistantMessageID: assistantMessageID, userMessageID: userMessageID, reference: reference)
        try check(scope)
        // Do not release the post-hangup admission claim before the linked
        // ciphertext revision reaches the existing canonical message receipt.
        startPump(scope); await pump?.value
        try check(scope)
        guard try await outbox.pendingFrames(scope: scope).isEmpty else { throw NativeVoiceCallError.persistenceFailed }
    }
    func sendText(_ text: String) async throws -> String { try await controller.sendText(text) }
    func setMuted(_ muted: Bool) async { await controller.setMuted(muted) }
    func sendCameraState(_ enabled: Bool) async { await controller.sendCameraState(enabled: enabled) }
    func sendCameraFrame(_ frame: NativeVoiceCallCameraFrame) async { await controller.sendCameraFrame(frame) }
    func hangup() async { await controller.hangup() }
    func snapshot() async -> NativeVoiceCallSnapshot { await controller.snapshot() }
    func respondToTool(_ frame: NativeVoiceCallFrame) async throws { try await controller.sendToolResponse(frame) }
    func invalidate() async {
        await controller.invalidateScope()
        pumpID = nil; pumpDirty = false; pump?.cancel(); pump = nil; binding = nil; prepared = nil; metadata = [:]
    }
}
#endif
