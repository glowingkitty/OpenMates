// The chat view model's message source for saved chats: the Rust core's open
// chat window (`CoreChatWindow`, plan apple-client-core-migration A4 lane 3).
// `loadChat` opens the chat through the core; the core decrypts, orders,
// pages and caches the messages, and this extension only places its mapped
// messages into the transcript's bounded row window (`ChatHistoryWindowPolicy`):
// - a window change replaces the rows once (cached first paint, then the
//   strict read, live updates and older pages);
// - a per-message update while a reply streams patches that one row.
// A chat shape the core refuses (incognito, anonymous, local fixtures; typed
// `.refused`) and a host without a core keep the local loader in
// `ChatViewModel`. Rows the frozen Swift send pipeline added locally (pending
// sends, its streaming reply) and the core has not delivered yet are kept in
// time order until the core's window carries them (send moves to the core in A5).
// Still Swift for an open core chat, until the core exposes them: the chat key
// and the encrypted header metadata, follow-up suggestions, embed content
// hydration, the stream/embed/lifecycle subscriptions of the Swift send path
// and queued follow-up state.
// Specification: specifications/architecture/client-core/specification.yml
// Assertions: client-core.viewmodel.capability-contract, client-core.viewmodel.stream-updates, client-core.shell.allowed-responsibilities, client-core.apple.strangler-order

import Combine
import Foundation

/// The view model's tie to the shared core window for the chat it shows.
struct ChatCoreWindowBinding {
    /// The chat this view model reads from the core (`nil`: none).
    var chatID: String?
    /// The request of this view model's last open.
    var request: UInt64 = 0
    /// Changes with every bind; async work of an older bind compares it.
    var token = UUID()
    var subscription: AnyCancellable?
    /// Ids the core delivered for this chat; a row with another id is local.
    var messageIDs = Set<String>()
    var openTask: Task<Void, Never>?
    /// `loadChat` waiting for the first window (`nil` result) or the open's end.
    var firstWindowWaiter: CheckedContinuation<CoreChatOpenOutcome?, Never>?
    /// The open ended before the first window arrived.
    var finishedOutcome: CoreChatOpenOutcome?
    /// A core window was placed into the rows.
    var painted = false
    var startsAtNewestTail = false
    /// An adopted window can render inline previews before legacy keys are ready.
    var waitsForAdoptedHeader = false
    /// Embed ids already handed to embed hydration for this bind.
    var hydratedEmbedIDs = Set<String>()
    /// The window placement in flight (decrypting its embeds first) and its sequence number.
    var placementTask: Task<Void, Never>?
    var placementSequence = 0
}

extension ChatViewModel {
    /// Whether `chatId`'s messages come from the core window.
    func ownsCoreWindow(_ chatId: String) -> Bool {
        coreBinding.chatID == chatId
    }

    /// The core reports older messages for the shown chat.
    var startsAtNewestCoreTail: Bool { coreBinding.startsAtNewestTail }

    var coreWindowHasOlderMessages: Bool {
        guard let bound = coreBinding.chatID, bound == chat?.id else { return false }
        return coreWindow.hasOlderMessages
    }

    /// Closes this view model's core window (the chat view disappeared).
    func closeCoreWindow() {
        detachCoreWindow(closing: true)
    }

    /// Binds this view model to `chatId` in the core window under a new
    /// request and follows its changes.
    @discardableResult
    func beginCoreWindow(chatId: String, adopting startupRequest: UInt64? = nil) -> UInt64 {
        detachCoreWindow(closing: false)
        let request = startupRequest ?? coreWindow.begin(chatId: chatId)
        coreBinding.chatID = chatId
        coreBinding.request = request
        coreBinding.startsAtNewestTail = startupRequest != nil
        coreBinding.subscription = coreWindow.changes.sink { [weak self] change in
            self?.applyCoreWindowChange(change)
        }
        return request
    }

    /// Opens `id` through the core. Returns `false` only when the core does
    /// not own this chat shape (`.refused`) or the app has no core; the caller
    /// then reads the local copy. Returns once the first window is shown or
    /// the open ended without one.
    func openThroughCore(id: String, initialChat: Chat?, initialEmbeds: [EmbedRecord], generation: Int) async -> Bool {
        guard !Task.isCancelled else { return true }
        guard coreWindow.isAttached else {
            detachCoreWindow(closing: false)
            return false
        }
        let adopted = coreWindow.adoptedStartupRequest(for: id)
        let request = beginCoreWindow(chatId: id, adopting: adopted)
        let token = coreBinding.token
        let window = coreWindow
        let adoptionScope = adopted.map { _ in
            (scope: offlineStore.scopeGeneration, deletion: offlineStore.chatDeletionVersion(id),
             server: ServerProfile.current(), workspaceEpoch: TeamWorkspaceContext.shared.contextEpoch)
        }
        func isCurrentOpen() -> Bool {
            guard coreBinding.token == token, generation == loadGeneration else { return false }
            guard let adoptionScope else { return true }
            return !Task.isCancelled && coreBinding.request == request
                && window.adoptedStartupRequest(for: id) == request && window.openRequest == request
                && offlineStore.scopeGeneration == adoptionScope.scope
                && offlineStore.chatDeletionVersion(id) == adoptionScope.deletion
                && ServerProfile.current() == adoptionScope.server
                && TeamWorkspaceContext.shared.contextEpoch == adoptionScope.workspaceEpoch
        }
        if adopted == nil {
            coreBinding.openTask = Task { @MainActor [weak self] in
                let outcome = await window.open(request: request, chatId: id)
                self?.finishCoreOpen(outcome, token: token)
            }
        } else {
            guard isCurrentOpen() else { return true }
            coreBinding.waitsForAdoptedHeader = true
            chat = CoreChatList.shared.chat(for: id)
                ?? initialChat.flatMap { $0.id == id ? $0 : nil }
                ?? coreShellHeader(for: id)
            applyCoreWindowChange(.window(chatId: id, reason: .opened))
            // Let the composed viewport render before a legacy disk/key read.
            await Task.yield()
            guard isCurrentOpen() else { return true }
        }

        // The header (title, icon, chat key) still comes from the local chat
        // row, else from the core's chat list row.
        let supplied = adopted == nil ? initialChat : initialChat.flatMap { $0.id == id ? $0 : nil }
        if let local = supplied ?? chatStore?.chat(for: id) ?? offlineStore.loadChat(id: id) {
            if local.encryptedChatKey == nil, let cached = offlineStore.loadChat(id: id) {
                await ensureChatKey(for: cached)
                guard adopted == nil || isCurrentOpen() else { return true }
            }
            await ensureChatKey(for: local)
            guard adopted == nil || isCurrentOpen() else { return true }
            let header = await decryptMetadata(for: local)
            guard isCurrentOpen() else { return true }
            chat = header
        } else if let row = CoreChatList.shared.chat(for: id) {
            chat = row
        }

        if adopted != nil {
            guard isCurrentOpen() else { return true }
            coreBinding.waitsForAdoptedHeader = false
            hydrateCoreEmbedsIfNeeded(chatId: id)
        }

        let outcome: CoreChatOpenOutcome? = await withCheckedContinuation { continuation in
            if coreBinding.token != token {
                continuation.resume(returning: .cancelled)
            } else if coreBinding.painted {
                continuation.resume(returning: nil)
            } else if let finished = coreBinding.finishedOutcome {
                continuation.resume(returning: finished)
            } else {
                coreBinding.firstWindowWaiter = continuation
            }
        }
        guard isCurrentOpen() else { return true }
        switch outcome {
        case nil, .opened?:
            break
        case .refused?, .noCore?:
            detachCoreWindow(closing: false)
            return false
        case .cancelled?:
            return true
        case .failed(let failure)?:
            error = failure == .Offline ? AppStrings.reconnecting : AppStrings.genericProcessingError
            isLoading = false
            NativeSyncPerfLog.warning(
                "phase=core.window.loadChat chat=\(id.prefix(8)) outcome=\(CoreSession.errorClass(failure))")
            return true
        }
        if chat?.id != id { chat = coreShellHeader(for: id) }
        isLoading = false
        await finishCoreChatOpening(chatId: id, token: token, initialEmbeds: initialEmbeds, isCurrent: isCurrentOpen)
        return true
    }

    private func coreShellHeader(for id: String) -> Chat {
        Chat(id: id, title: coreWindow.title, lastMessageAt: nil, createdAt: "", updatedAt: nil,
             isArchived: nil, isPinned: nil, appId: nil,
             category: coreWindow.category.isEmpty ? nil : coreWindow.category,
             encryptedTitle: nil, encryptedChatKey: nil)
    }

    /// The Swift parts of an open chat that the core window does not carry yet.
    private func finishCoreChatOpening(chatId: String, token: UUID, initialEmbeds: [EmbedRecord],
                                       isCurrent: () -> Bool) async {
        if let header = chat {
            let stored = await decryptFollowUpSuggestions(for: header)
            guard isCurrent() else { return }
            followUpSuggestions = ChatFollowUpSuggestionPolicy.restore(
                stored: stored,
                hasStoredCiphertext: header.encryptedFollowUpRequestSuggestions != nil,
                legacyExtracted: extractFollowUpSuggestions(from: messages))
        }
        subscribeToStream(chatId: chatId)
        subscribeToEmbedUpdates(chatId: chatId)
        subscribeToChatLifecycle(chatId: chatId)
        for fields in Array(pendingQueuedEvents.values) {
            await applyQueuedFollowupEvent(type: "queued_message_updated", fields: fields)
        }
        guard isCurrent() else { return }
        if !initialEmbeds.isEmpty { await applySyncedEmbeds(initialEmbeds) }
        guard isCurrent() else { return }
        if !IncognitoChatSession.isIncognitoChatId(chatId) {
            // Edits made on other devices: written notices arrive as system
            // messages (the timeline refolds on them); the embeds are refetched.
            Task { @MainActor [weak self] in
                guard let self else { return }
                let report = await self.embedNoticeReconciler.reconcileOnOpen(chatId: chatId, openToken: token)
                guard let report, report.written > 0, self.coreBinding.token == token else { return }
                await self.refreshEmbedsAfterVersionChange()
            }
        }
        Task { @MainActor [weak self] in
            await self?.flushPendingSubChatSpawns()
            await self?.flushPendingSubChatCompletions()
        }
    }

    /// The core's open of this bind ended.
    private func finishCoreOpen(_ outcome: CoreChatOpenOutcome, token: UUID) {
        guard coreBinding.token == token else { return }
        coreBinding.openTask = nil
        if let waiter = coreBinding.firstWindowWaiter {
            coreBinding.firstWindowWaiter = nil
            waiter.resume(returning: outcome)
            return
        }
        guard coreBinding.painted else {
            coreBinding.finishedOutcome = outcome
            return
        }
        // The cached window is shown; the strict read failed. Offline keeps
        // the cached rows quietly, any other failure is reported.
        if case .failed(let failure) = outcome, failure != .Offline {
            error = AppStrings.genericProcessingError
            NativeSyncPerfLog.warning(
                "phase=core.window.refresh outcome=\(CoreSession.errorClass(failure))")
        }
    }

    /// Unbinds from the core window; `closing` also closes this bind's window
    /// in the core (a newer open by another reader is left alone).
    func detachCoreWindow(closing: Bool) {
        let binding = coreBinding
        coreBinding = ChatCoreWindowBinding()
        binding.openTask?.cancel()
        binding.placementTask?.cancel()
        binding.firstWindowWaiter?.resume(returning: .cancelled)
        guard closing, let chatID = binding.chatID else { return }
        let window = coreWindow
        let request = binding.request
        Task { @MainActor in await window.close(request: request, expectedChatId: chatID) }
    }

    /// Applies one change of the core window to the rows.
    func applyCoreWindowChange(_ change: CoreChatWindowChange) {
        switch change {
        case .window(let chatId, let reason):
            guard chatId == coreBinding.chatID else { return }
            placeCoreWindowWithEmbeds(chatId: chatId, reason: reason)
        case .message(let chatId, let messageId):
            guard chatId == coreBinding.chatID, let message = coreWindow.message(id: messageId) else { return }
            patchCoreMessage(message, chatId: chatId)
        case .unavailable(let chatId):
            guard chatId == coreBinding.chatID else { return }
            emptyCoreRows()
            if !coreBinding.painted {
                error = AppStrings.genericProcessingError
                isLoading = false
                resumeFirstWindowWaiter(.cancelled)
            }
        case .cleared:
            guard coreBinding.chatID != nil else { return }
            emptyCoreRows()
            isLoading = false
            resumeFirstWindowWaiter(.cancelled)
        }
    }

    /// Local embed records of the given rows that still need decryption.
    func embedRecordsNeedingDecryption(for rows: [Message], chatId: String) -> [EmbedRecord] {
        let embedded = PublicChatContent.attachEmbeds(to: rows)
        let referenced = Set(embedded.messages.flatMap { $0.embedRefs?.map(\.id) ?? [] })
        guard !referenced.isEmpty else { return [] }
        return relatedEmbedRecords(referencedIds: referenced, from: chatStore?.embeds(for: chatId) ?? [])
            .filter { record in
                guard Self.embedRecordRequiresHydration(record) else { return false }
                guard let current = embedRecords[record.id] else { return true }
                return Self.embedRecordRequiresHydration(current)
            }
    }

    /// Decrypts the embeds the given rows reference (same keys and code as the
    /// delayed hydration) and merges them, so the rows paint with their previews.
    func prehydrateEmbeds(for rows: [Message], chatId: String) async {
        let pending = embedRecordsNeedingDecryption(for: rows, chatId: chatId)
        guard !pending.isEmpty else { return }
        let start = NativeSyncPerfLog.now()
        let decrypted = await decryptEmbedRecords(pending, chatId: chatId, existingRecords: embedRecords)
        embedRecords = PublicChatContent.mergingHydratedRecords(
            existing: embedRecords,
            inline: EmbedRecord.dictionaryById(decrypted, context: "chatViewModel.prePaintHydration"))
        NativeSyncPerfLog.info(
            "phase=core.window.prePaintEmbeds chat=\(chatId.prefix(8)) embeds=\(pending.count) decrypted=\(decrypted.filter { $0.rawData != nil }.count) elapsedMs=\(NativeSyncPerfLog.ms(since: start))")
    }

    /// Places a core window; rows referencing locally stored encrypted embeds
    /// wait for their decryption so no preview pops in after the first paint.
    private func placeCoreWindowWithEmbeds(chatId: String, reason: CoreChatWindowChange.Reason) {
        let rows = coreWindow.messages
        let previous = coreBinding.placementTask
        if previous == nil, embedRecordsNeedingDecryption(for: rows, chatId: chatId).isEmpty {
            placeCoreWindow(chatId: chatId, reason: reason)
            return
        }
        let token = coreBinding.token
        coreBinding.placementSequence += 1
        let sequence = coreBinding.placementSequence
        coreBinding.placementTask = Task { @MainActor [weak self] in
            await previous?.value
            guard let self, self.coreBinding.token == token, self.coreBinding.chatID == chatId else { return }
            await self.prehydrateEmbeds(for: self.coreWindow.messages, chatId: chatId)
            guard !Task.isCancelled, self.coreBinding.token == token, self.coreBinding.chatID == chatId else { return }
            self.placeCoreWindow(chatId: chatId, reason: reason)
            if self.coreBinding.placementSequence == sequence { self.coreBinding.placementTask = nil }
        }
    }

    private func resumeFirstWindowWaiter(_ outcome: CoreChatOpenOutcome?) {
        guard let waiter = coreBinding.firstWindowWaiter else { return }
        coreBinding.firstWindowWaiter = nil
        waiter.resume(returning: outcome)
    }

    /// The core window as the row source plus local rows it does not carry yet.
    private func placeCoreWindow(chatId: String, reason: CoreChatWindowChange.Reason) {
        let core = coreWindow.messages
        let coreIDs = Set(core.map(\.id))
        let localOnly = allMessages.filter {
            $0.chatId == chatId && !coreIDs.contains($0.id) && !coreBinding.messageIDs.contains($0.id)
        }
        coreBinding.messageIDs.formUnion(coreIDs)
        var source = core
        for local in localOnly {
            let index = source.firstIndex { $0.createdAt > local.createdAt } ?? source.endIndex
            source.insert(local, at: index)
        }

        let destination: ChatHistoryWindowDestination
        var current = visibleWindowStartIndex..<visibleWindowEndIndex
        let firstShown = messages.first?.id
        if !coreBinding.painted {
            destination = coreBinding.startsAtNewestTail ? .latest : .initial(anchor: chat?.lastVisibleMessageId)
        } else if reason == .olderPage, let firstShown, let start = source.firstIndex(where: { $0.id == firstShown }) {
            current = start..<min(source.count, start + messages.count)
            destination = .older
        } else if !hasNewerMessages {
            destination = .latest
        } else {
            destination = firstShown.map { .preserve(firstMessage: $0) } ?? .latest
        }
        guard let range = ChatHistoryWindowPolicy.range(in: source, destination: destination, current: current) else { return }
        allMessages = source
        let embedded = PublicChatContent.attachEmbeds(to: Array(source[range]))
        embedRecords = PublicChatContent.mergingHydratedRecords(existing: embedRecords, inline: embedded.records)
        messages = embedded.messages
        visibleWindowStartIndex = range.lowerBound
        visibleWindowEndIndex = range.upperBound
        refreshWindowBoundaries()
        historyWindowRevision += 1
        isLoading = false
        coreBinding.painted = true
        resumeFirstWindowWaiter(nil)
        hydrateCoreEmbedsIfNeeded(chatId: chatId)
    }

    /// One streaming message: its row is patched in place, never re-merged.
    private func patchCoreMessage(_ mapped: Message, chatId: String) {
        coreBinding.messageIDs.insert(mapped.id)
        let embedded = PublicChatContent.attachEmbeds(to: [mapped])
        guard let message = embedded.messages.first else { return }
        if !embedded.records.isEmpty {
            embedRecords = PublicChatContent.mergingHydratedRecords(existing: embedRecords, inline: embedded.records)
        }
        let wasAtTail = !hasNewerMessages
        if let index = allMessages.firstIndex(where: { $0.id == message.id }) {
            allMessages[index] = message
        } else {
            allMessages.append(message)
        }
        if let index = messages.firstIndex(where: { $0.id == message.id }) {
            messages[index] = message
        } else if wasAtTail {
            messages.append(message)
            if messages.count > ChatHistoryWindowPolicy.capacity {
                messages.removeFirst(messages.count - ChatHistoryWindowPolicy.capacity)
            }
            visibleWindowEndIndex = allMessages.count
            visibleWindowStartIndex = max(0, allMessages.count - messages.count)
        }
        refreshWindowBoundaries()
        hydrateCoreEmbedsIfNeeded(chatId: chatId)
    }

    private func emptyCoreRows() {
        coreBinding.messageIDs = []
        allMessages = []
        messages = []
        visibleWindowStartIndex = 0
        visibleWindowEndIndex = 0
        refreshWindowBoundaries()
        historyWindowRevision += 1
    }

    /// Embed content still hydrates in Swift (core gap); only new references start it.
    private func hydrateCoreEmbedsIfNeeded(chatId: String) {
        guard !coreBinding.waitsForAdoptedHeader else { return }
        let referenced = Set(messages.flatMap { $0.embedRefs?.map(\.id) ?? [] })
        guard !referenced.isSubset(of: coreBinding.hydratedEmbedIDs) else { return }
        coreBinding.hydratedEmbedIDs.formUnion(referenced)
        scheduleEmbedHydration(
            syncedEmbeds: chatStore?.embeds(for: chatId) ?? [],
            referencedIds: referenced,
            chatId: chatId,
            generation: loadGeneration,
            existingRecords: embedRecords,
            source: "coreWindow")
    }

    /// A synced header for the open core chat: messages stay the core's.
    func applySyncedHeaderToCoreWindow(_ synced: Chat, embeds: [EmbedRecord]) async {
        let token = coreBinding.token
        await ensureChatKey(for: synced)
        let header = await decryptMetadata(for: synced)
        let stored = await decryptFollowUpSuggestions(for: header)
        guard coreBinding.token == token, ownsCoreWindow(header.id) else { return }
        chat = header
        if header.encryptedFollowUpRequestSuggestions != nil {
            followUpSuggestions = ChatFollowUpSuggestionPolicy.restore(
                stored: stored, hasStoredCiphertext: true, legacyExtracted: [])
        }
        if !embeds.isEmpty { await applySyncedEmbeds(embeds) }
    }

    /// A push refreshes the open window. True when the pushed reply is stored and complete.
    func refreshCoreWindowForNotification(chatID: String, messageID: String?,
                                          isCurrent: @escaping @MainActor () -> Bool) async -> Bool {
        guard !isLoading, isCurrent() else { return false }
        guard await coreWindow.refreshOpenChat(chatId: chatID), isCurrent(),
              ownsCoreWindow(chatID) else { return false }
        if let messageID {
            let reply = coreWindow.message(id: messageID)
                ?? coreWindow.messages.last(where: { $0.serverMessageId == messageID })
            return reply.map { $0.isStreaming != true } ?? false
        }
        guard let reply = coreWindow.messages.last(where: { $0.role != .user }) else { return false }
        return reply.isStreaming != true
    }

    /// Row navigation for a core chat: older pages come from the core; every
    /// other move re-windows the rows already held.
    func loadCoreMessageWindow(_ destination: ChatHistoryWindowDestination) -> Task<Void, Never>? {
        guard !isLoading, !isLoadingOlder, let chatId = coreBinding.chatID else { return nil }
        if destination == .older, visibleWindowStartIndex < ChatHistoryWindowPolicy.stride, coreWindow.hasOlderMessages {
            explicitWindowNavigationGeneration += 1
            isLoadingOlder = true
            let token = coreBinding.token
            let window = coreWindow
            olderMessagesTask = Task { @MainActor [weak self] in
                // The merged window arrives as a `.olderPage` change.
                _ = await window.loadOlder()
                guard let self, self.coreBinding.token == token else { return }
                self.isLoadingOlder = false
                self.olderMessagesTask = nil
            }
            return olderMessagesTask
        }
        if destination == .older && !hasOlderMessages { return nil }
        if destination == .newer && !hasNewerMessages { return nil }
        let current = visibleWindowStartIndex..<visibleWindowEndIndex
        guard let next = ChatHistoryWindowPolicy.range(in: allMessages, destination: destination, current: current),
              next != current else { return nil }
        explicitWindowNavigationGeneration += 1
        let embedded = PublicChatContent.attachEmbeds(to: Array(allMessages[next]))
        embedRecords = PublicChatContent.mergingHydratedRecords(existing: embedRecords, inline: embedded.records)
        messages = embedded.messages
        visibleWindowStartIndex = next.lowerBound
        visibleWindowEndIndex = next.upperBound
        refreshWindowBoundaries()
        historyWindowRevision += 1
        hydrateCoreEmbedsIfNeeded(chatId: chatId)
        return Task { @MainActor in }
    }
}
