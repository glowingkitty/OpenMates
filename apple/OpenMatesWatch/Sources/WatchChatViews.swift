// Specification: specifications/features/apple-watch/specification.yml
// Assertions: apple-watch.offline.recent-cohort, apple-watch.embeds.read-only-fullscreen
// Specification: specifications/features/apple-watch/specification.yml
// Assertions: apple-watch.guest.compact-workspace
// Specification: specifications/architecture/storage-lifecycle/specification.yml
// Assertions: storage.versions.metadata-and-payload, storage.versions.bounded-reconstruction
// Watch chat list, transcript, and composer shell.
// Provides the dark Watch-native chat surface for the standalone watchOS client
// without using stock List/Form/navigation chrome. Runtime state is supplied by
// WatchChatRuntime so this file stays visual and platform-specific.

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/ChatHistory.svelte
//          frontend/packages/ui/src/components/ChatMessage.svelte
//          frontend/packages/ui/src/components/ChatHeader.svelte
//          frontend/packages/ui/src/components/settings/share/SettingsShare.svelte
//          frontend/packages/ui/src/components/embeds/EmbedInlineLink.svelte
//          frontend/packages/ui/src/components/enter_message/MessageInput.svelte
// CSS:     frontend/packages/ui/src/styles/chat.css
//          frontend/packages/ui/src/styles/fields.css
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/apple-watch/specification.yml
// Assertions: apple-watch.chats.input-actions, apple-watch.chats.local-transcription,
//             apple-watch.chats.browse-search-open, apple-watch.chats.compact-layout,
//             apple-watch.pairing.iphone-first-fallback, apple-watch.pairing.private-session
// Specification: specifications/features/apple-notifications/specification.yml
// Assertions: apple-notifications.action.routing-coherent, apple-notifications.delivery.idempotent-visible

import AVFoundation
import SwiftUI

@MainActor
private final class WatchAudioRecorder: ObservableObject {
    @Published private(set) var isRecording = false
    @Published private(set) var duration: TimeInterval = 0
    @Published private(set) var isArming = false
    @Published private(set) var levels = Array(repeating: Float(0), count: 17)
    private var generation: UInt64 = 0
    @Published var errorMessage: String?

    private var audioRecorder: AVAudioRecorder?
    private var audioLease: WatchAudioOwnership.Lease?
    private var recordingURL: URL?
    private var timer: Timer?

    func requestPermission() async -> Bool {
        await withCheckedContinuation { continuation in
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                continuation.resume(returning: granted)
            }
        }
    }

    func startRecording() async {
        guard !isArming, !isRecording else { return }
        generation &+= 1
        let attempt = generation
        isArming = true
        defer { if attempt == generation { isArming = false } }
        errorMessage = nil
        let granted = await requestPermission()
        guard attempt == generation, !Task.isCancelled else { return }
        guard granted else {
            errorMessage = WatchStrings.microphoneBlocked
            return
        }

        do {
            WatchAudioPlaybackLoader.stopCurrentPlayback()
            audioLease = try WatchAudioOwnership.shared.acquire(owner: .recording)
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default)
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            cancelRecording()
            errorMessage = error.localizedDescription
            return
        }

        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("watch-recording-\(UUID().uuidString).m4a")
        recordingURL = url
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 44_100.0,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ]

        do {
            audioRecorder = try AVAudioRecorder(url: url, settings: settings)
            audioRecorder?.isMeteringEnabled = true
            guard audioRecorder?.record() == true else {
                cancelRecording()
                errorMessage = WatchStrings.microphoneBlocked
                return
            }
            isRecording = true
            duration = 0
            timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.isRecording else { return }
                    self.duration = self.audioRecorder?.currentTime ?? self.duration
                    self.audioRecorder?.updateMeters()
                    let decibels = self.audioRecorder?.averagePower(forChannel: 0) ?? -160
                    self.levels.removeFirst()
                    self.levels.append(min(1, max(0, pow(10, decibels / 20))))
                }
            }
        } catch {
            cancelRecording()
            errorMessage = error.localizedDescription
        }
    }

    func stopRecording() -> URL? {
        guard isRecording else { return nil }
        audioRecorder?.stop()
        timer?.invalidate()
        timer = nil
        isRecording = false
        audioRecorder = nil
        releaseAudioLease()
        return recordingURL
    }

    func cancelRecording() {
        generation &+= 1
        isArming = false
        audioRecorder?.stop()
        audioRecorder = nil
        timer?.invalidate(); timer = nil
        isRecording = false
        if let recordingURL { try? FileManager.default.removeItem(at: recordingURL) }
        recordingURL = nil
        duration = 0
        levels = Array(repeating: 0, count: 17)
        releaseAudioLease()
    }

    private func releaseAudioLease() {
        guard let lease = audioLease else { return }
        audioLease = nil
        guard WatchAudioOwnership.shared.isCurrent(lease) else { return }
        // Never deactivate another recorder/call's audio session on navigation.
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        WatchAudioOwnership.shared.release(lease)
    }

}

@MainActor
enum WatchChatCopy {
    static var chats: String { WatchLocalization.text("common.chats") }
    static var search: String { WatchLocalization.text("activity.search") }
    static var settings: String { WatchLocalization.text("common.settings") }
    static var chatsLoadFailed: String {
        WatchLocalization.text("common.detail_load_error", replacements: ["item": chats])
    }
    static var recording: String { WatchLocalization.text("enter_message.record_audio.recording") }
    static func welcomeGreeting(username: String?) -> String {
        guard let username = username?.trimmingCharacters(in: .whitespacesAndNewlines), !username.isEmpty else {
            return WatchLocalization.text("chat.welcome.hey_guest")
        }
        return WatchLocalization.text("chat.welcome.hey_user", replacements: ["username": username])
    }
    static var welcomePrompt: String { WatchLocalization.text("watch.chats.welcome_prompt") }
}

// Watch artboards use a dedicated black, blue, and teal palette at 184 × 224 pt.
enum WatchChatPalette {
    static let background = Color.black
    static let foreground = Color.white
    static let muted = Color(red: 0.68, green: 0.69, blue: 0.72)
    static let surface = Color(red: 0.18, green: 0.19, blue: 0.20)
    static let blue = Color(red: 79.0 / 255, green: 117.0 / 255, blue: 216.0 / 255)
    static let teal = Color(red: 0.02, green: 0.69, blue: 0.57)
    static let orange = Color(red: 1.0, green: 0.33, blue: 0.24)
    static let recordingGradient = LinearGradient(
        colors: [Color(red: 0.02, green: 0.78, blue: 0.64), Color(red: 0.02, green: 0.65, blue: 0.53)],
        startPoint: .top, endPoint: .bottom
    )
}

struct WatchChatShellView: View {
    @StateObject private var runtime: WatchChatRuntime
    @StateObject private var phoneBridge = WatchPhoneLoginBridge.shared
    private let startsNetworkTasks: Bool
    private let seedsRemoteDraftFixture: Bool
    private let onOpenHub: (() -> Void)?
    private let onOpenSettings: (() -> Void)?
    private let initialSearchText: String?
    private let showsRecordingFixture: Bool
    private let currentUsername: String?
    private let notificationRoute: WatchNotificationRoute?
    private let isVisible: Bool
    private let fixtureNotificationChatID: String?
    @State private var networkReady = false
    @State private var resolvingRouteID: UUID?

    init(runtime: WatchChatRuntime, currentUsername: String? = nil,
         notificationRoute: WatchNotificationRoute? = nil, isVisible: Bool = true,
         onOpenHub: (() -> Void)? = nil, onOpenSettings: (() -> Void)? = nil) {
        _runtime = StateObject(wrappedValue: runtime)
        startsNetworkTasks = !runtime.isPreviewFixture && !runtime.isOfflineCohortFixture
        seedsRemoteDraftFixture = false
        self.onOpenHub = onOpenHub
        self.onOpenSettings = onOpenSettings
        initialSearchText = nil
        showsRecordingFixture = false
        self.currentUsername = currentUsername
        self.notificationRoute = notificationRoute
        self.isVisible = isVisible
        self.fixtureNotificationChatID = nil
    }

#if DEBUG
    init(uiTestSnapshot: WatchChatSnapshot, selectedChatId: String?, initialDraft: String? = nil, remoteDraftFixture: Bool = false, initialSearchText: String? = nil, showsRecordingFixture: Bool = false, currentUsername: String? = nil, onOpenHub: (() -> Void)? = nil, onOpenSettings: (() -> Void)? = nil, fixtureNotificationChatID: String? = nil, audioFixtureData: Data? = nil) {
        let fixtureRuntime = WatchChatRuntime(
            uiTestSnapshot: uiTestSnapshot,
            selectedChatId: selectedChatId, initialDraft: initialDraft
        )
        if let audioFixtureData { fixtureRuntime.seedAudioPlaybackFixture(audioFixtureData, embedID: "watch-mobile-preview") }
        _runtime = StateObject(wrappedValue: fixtureRuntime)
        startsNetworkTasks = false
        seedsRemoteDraftFixture = remoteDraftFixture
        self.onOpenHub = onOpenHub
        self.onOpenSettings = onOpenSettings
        self.initialSearchText = initialSearchText
        self.showsRecordingFixture = showsRecordingFixture
        self.currentUsername = currentUsername
        self.notificationRoute = nil
        self.isVisible = true
        self.fixtureNotificationChatID = fixtureNotificationChatID
    }
#endif

    var body: some View {
        ZStack {
            if runtime.selectedChatId == nil {
                WatchChatListView(runtime: runtime, onOpenHub: onOpenHub,
                                  onOpenSettings: onOpenSettings, initialSearchText: initialSearchText)
            } else {
                WatchChatThreadView(runtime: runtime, currentUsername: currentUsername, showsRecordingFixture: showsRecordingFixture)
                    .environmentObject(phoneBridge)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(WatchChatPalette.background)
        .environment(\.watchRetainedThumbnailLoader, { content in try await runtime.retainedThumbnailData(for: content) })
        .ignoresSafeArea(edges: .bottom)
        .task {
#if DEBUG
            if seedsRemoteDraftFixture { await runtime.seedRemoteDraftPreview() }
            if let fixtureNotificationChatID {
                _ = await runtime.openNotificationChat(chatID: fixtureNotificationChatID)
            }
#endif
            guard startsNetworkTasks else { return }
            phoneBridge.startAuthenticatedTransport()
            await runtime.refresh()
            WatchPushNotificationManager.shared.viewedChatID = isVisible ? runtime.selectedChatId : nil
            runtime.setVisibleChatID(isVisible ? runtime.selectedChatId : nil)
            networkReady = true
        }
        .task(id: networkReady ? notificationRoute?.id : nil) {
            await resolveNotificationRoute()
        }
        .onChange(of: runtime.isSyncing) { _, syncing in
            if !syncing { Task { await resolveNotificationRoute() } }
        }
        .onChange(of: runtime.selectedChatId) { _, chatID in
            if startsNetworkTasks {
                WatchPushNotificationManager.shared.viewedChatID = isVisible ? chatID : nil
                runtime.setVisibleChatID(isVisible ? chatID : nil)
            }
        }
        .onChange(of: isVisible) { _, visible in
            if startsNetworkTasks {
                WatchPushNotificationManager.shared.viewedChatID = visible ? runtime.selectedChatId : nil
                runtime.setVisibleChatID(visible ? runtime.selectedChatId : nil)
            }
        }
        .onDisappear {
            if startsNetworkTasks {
                WatchPushNotificationManager.shared.viewedChatID = nil
                runtime.setVisibleChatID(nil)
            }
        }
    }

    @MainActor
    private func resolveNotificationRoute() async {
        guard networkReady, let notificationRoute, resolvingRouteID != notificationRoute.id,
              WatchPushNotificationManager.shared.permitsOpen(notificationRoute) else { return }
        resolvingRouteID = notificationRoute.id
        defer { if resolvingRouteID == notificationRoute.id { resolvingRouteID = nil } }
        let result = await runtime.openNotificationChat(chatID: notificationRoute.chatID)
        guard WatchPushNotificationManager.shared.permitsOpen(notificationRoute) else { return }
        if result == .opened || result == .unavailable {
            WatchPushNotificationManager.shared.consume(notificationRoute)
        }
        WatchPushNotificationManager.shared.viewedChatID = isVisible ? runtime.selectedChatId : nil
    }
}

private struct WatchChatListView: View {
    @ObservedObject var runtime: WatchChatRuntime
    let onOpenHub: (() -> Void)?
    let onOpenSettings: (() -> Void)?
    @State private var isSearching: Bool
    @State private var searchText: String

    init(runtime: WatchChatRuntime, onOpenHub: (() -> Void)?, onOpenSettings: (() -> Void)?, initialSearchText: String?) {
        self.runtime = runtime
        self.onOpenHub = onOpenHub
        self.onOpenSettings = onOpenSettings
        _isSearching = State(initialValue: initialSearchText != nil)
        _searchText = State(initialValue: initialSearchText ?? "")
    }

    private var visibleChats: [WatchChatSummary] {
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        let visible = runtime.chats.filter { !RetiredIntroChatPolicy.excludes($0.id) }
        guard !query.isEmpty else { return visible }
        return visible.filter {
            ($0.title ?? "").localizedCaseInsensitiveContains(query)
                || ($0.preview ?? "").localizedCaseInsensitiveContains(query)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Button {
                onOpenHub?()
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "bubble.left.and.bubble.right.fill")
                        .font(.system(size: 18, weight: .semibold))
                    Image(systemName: "arrowtriangle.down.fill")
                        .font(.system(size: 18))
                }
                .foregroundStyle(WatchChatPalette.foreground)
                .frame(width: 95, height: 37)
                .background(
                    LinearGradient(
                        colors: [Color(red: 0.30, green: 0.43, blue: 0.81), Color(red: 0.34, green: 0.52, blue: 0.91)],
                        startPoint: .topLeading, endPoint: .bottomTrailing
                    ), in: Capsule()
                )
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: 49)
            .padding(.leading, .spacing4)
            .background(WatchChatPalette.background)
            .accessibilityLabel(WatchChatCopy.chats)
            .accessibilityIdentifier("watch-chats-heading")
            .zIndex(1)

            WatchPullRefreshScrollView(action: { await runtime.refresh() }) {
                LazyVStack(alignment: .leading, spacing: .spacing3) {
                    HStack(spacing: 0) {
                        Button {
                            isSearching.toggle()
                            if !isSearching { searchText = "" }
                        } label: {
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 24))
                                .frame(maxWidth: .infinity, minHeight: 30)
                        }
                        .accessibilityLabel(WatchChatCopy.search)
                        .accessibilityIdentifier("watch-chat-search-button")

                        Button {
                            Task { await runtime.createNewChat() }
                        } label: {
                            Image(systemName: "square.and.pencil")
                                .font(.system(size: 24))
                                .frame(maxWidth: .infinity, minHeight: 30)
                        }
                        .accessibilityLabel(WatchStrings.newChat)
                        .accessibilityIdentifier("watch-new-chat-button")

                        Button {
                            onOpenSettings?()
                        } label: {
                            Image(systemName: "gearshape.fill")
                                .font(.system(size: 24))
                                .frame(maxWidth: .infinity, minHeight: 30)
                        }
                        .disabled(onOpenSettings == nil)
                        .accessibilityLabel(WatchChatCopy.settings)
                        .accessibilityIdentifier("watch-chat-settings-button")
                    }
                    .foregroundStyle(WatchChatPalette.blue)
                    .buttonStyle(.plain)
                    .padding(.top, 27)

                    // The first conversation sits below the three large controls
                    // in the 184-point Figma Watch frame.
                    Color.clear.frame(height: 25)

                    if isSearching {
                        TextField(WatchChatCopy.search, text: $searchText)
                            .font(.omXs)
                            .foregroundStyle(WatchChatPalette.foreground)
                            .tint(WatchChatPalette.blue)
                            .padding(.horizontal, .spacing3)
                            .frame(height: 28)
                            .background(WatchChatPalette.surface, in: Capsule())
                            .accessibilityIdentifier("watch-chat-search-input")
                    }

                    if runtime.isOffline {
                        WatchStatusPill(text: WatchStrings.offlineBanner)
                            .accessibilityIdentifier("watch-chat-offline")
                    }

                    if runtime.chatLoadFailed && !runtime.isOffline {
                        WatchStatusPill(text: WatchChatCopy.chatsLoadFailed)
                            .accessibilityIdentifier("watch-chat-load-error")
                        Button {
                            Task { await runtime.refresh() }
                        } label: {
                            Text(WatchStrings.retry)
                                .font(.omXs)
                                .foregroundStyle(WatchChatPalette.foreground)
                                .padding(.horizontal, .spacing4)
                                .frame(minHeight: 28)
                                .background(WatchChatPalette.blue, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("watch-chat-load-retry")
                    }

                    if runtime.unavailableChatCount > 0 {
                        WatchStatusPill(text: WatchLocalization.text("workflows.builder.chats_unavailable"))
                            .accessibilityIdentifier("watch-chat-unavailable")
                    }

                    if runtime.chats.isEmpty && !runtime.isSyncing && !runtime.isOffline && !runtime.chatLoadFailed && runtime.unavailableChatCount == 0 {
                        Text(WatchStrings.noChats)
                            .font(.omSmall)
                            .foregroundStyle(Color.grey0.opacity(0.76))
                            .frame(maxWidth: .infinity, alignment: .center)
                            .padding(.vertical, .spacing8)
                            .accessibilityIdentifier("watch-chat-empty")
                    }

                    ForEach(visibleChats) { chat in
                        Button {
                            Task { await runtime.openChat(chat) }
                        } label: {
                            WatchChatRow(chat: chat)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("watch-chat-row-\(chat.id)")
                    }
                }
                .padding(.horizontal, .spacing4)
                .padding(.bottom, .spacing5)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(WatchChatPalette.background)
        .ignoresSafeArea(edges: .top)
    }
}

private struct WatchVisibleMessageFrames: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]

    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, newer in newer })
    }
}

private struct WatchChatThreadView: View {
    @ObservedObject var runtime: WatchChatRuntime
    let currentUsername: String?
    @EnvironmentObject private var phoneBridge: WatchPhoneLoginBridge
    @StateObject private var audioRecorder = WatchAudioRecorder()
    @ObservedObject private var callActions: WatchCallActionAdapter
    @FocusState private var keyboardFocused: Bool
    @State private var recordingTask: Task<Void, Never>?
    @State private var draft = ""
    @State private var isSending = false
    @State private var pendingRecording: (url: URL, duration: TimeInterval)?
    @State private var recordingPreviewActive: Bool
    @State private var geometricallyVisibleMessageIDs: Set<String> = []
    @State private var transcriptMeasurementID = UUID()
    @State private var transcriptScrollID: String?
    @State private var fullscreenReturnMessageID: String?
    @State private var showsMessageZoomControls = false
    @State private var continuationEmbed: WatchEmbedPreviewModel?
    @State private var sharingChat: WatchChatSummary?
    @State private var shareContext: WatchChatRequestContext?

    private var transcriptIsDisplayed: Bool {
        !audioRecorder.isRecording && !recordingPreviewActive && pendingRecording == nil && !runtime.isPreparingRecordingDraft && continuationEmbed == nil && sharingChat == nil
    }

    init(runtime: WatchChatRuntime, currentUsername: String? = nil, showsRecordingFixture: Bool = false) {
        self.runtime = runtime
        self.callActions = runtime.callActions
        self.currentUsername = currentUsername
        _recordingPreviewActive = State(initialValue: showsRecordingFixture)
        _draft = State(initialValue: runtime.selectedChatId.flatMap { runtime.composerDrafts[$0] } ?? "")
    }

    var body: some View {
        ZStack {
            if let sharingChat {
                WatchChatShareView(chat: sharingChat, context: shareContext, dependencies: shareDependencies, onClose: { self.sharingChat = nil })
            } else if let continuationEmbed {
                WatchEmbedFullscreenView(model: continuationEmbed, loadAudio: { try await runtime.audioPlaybackData(for: $0) }, loadHistory: { runtime.artifactHistorySession(for: $0) }, onOpenDevice: { model in
                    sendEmbedOpenNotification(model)
                    closeEmbedFullscreen()
                }, onClose: closeEmbedFullscreen)
            } else if audioRecorder.isRecording || recordingPreviewActive || pendingRecording != nil || runtime.isPreparingRecordingDraft {
                recordingView
            } else {
                // The Watch text-entry control can remain discoverable by AX
                // behind an accessibilityHidden overlay. Fullscreen is an
                // exclusive screen, so its underlying composer is not mounted.
                threadView
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay {
            if showsMessageZoomControls && continuationEmbed == nil {
                ZStack {
                    Color.grey100.opacity(0.55).onTapGesture { showsMessageZoomControls = false }
                    WatchMessageZoomControls(onClose: { showsMessageZoomControls = false }, onShare: openShare)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .zIndex(2)
            }
        }
        .background(WatchChatPalette.background)
        .ignoresSafeArea(edges: .top)
        .onChange(of: draft) { _, text in
            if let chatId = runtime.selectedChatId, runtime.composerDrafts[chatId] != text { runtime.updateComposerDraft(text, chatId: chatId) }
        }
        .onChange(of: runtime.composerDrafts) { _, drafts in
            if let chatId = runtime.selectedChatId, let restored = drafts[chatId], restored != draft {
                draft = restored
            }
        }
        .onChange(of: runtime.hydratedEmbedPreviews) { _, refs in
            if let opened = continuationEmbed {
                continuationEmbed = WatchEmbedPreviewMapper.refreshedModel(opened, hydratedRefs: refs)
            }
        }
        .onChange(of: runtime.selectedMessages) { _, _ in
            runtime.updateVisibleMessages(
                transcriptIsDisplayed ? geometricallyVisibleMessageIDs : [],
                chatID: runtime.selectedChatId)
        }
        .onChange(of: runtime.visibleChatID) { _, chatID in
            runtime.updateVisibleMessages(
                transcriptIsDisplayed ? geometricallyVisibleMessageIDs : [], chatID: chatID)
        }
        .onChange(of: runtime.selectedChatId) { _, _ in
            cancelRecording()
            draft = runtime.selectedChatId.flatMap { runtime.composerDrafts[$0] } ?? ""
            geometricallyVisibleMessageIDs = []
            continuationEmbed = nil
            sharingChat = nil; shareContext = nil
            transcriptScrollID = nil
            fullscreenReturnMessageID = nil
            showsMessageZoomControls = false
        }
        .onDisappear { cancelRecording() }
        .onChange(of: audioRecorder.duration) { _, duration in
            if duration >= 30, audioRecorder.isRecording { finishRecording() }
        }
        .onChange(of: transcriptIsDisplayed) { _, displayed in
            geometricallyVisibleMessageIDs = []
            runtime.updateVisibleMessages([], chatID: runtime.selectedChatId)
            if displayed { transcriptMeasurementID = UUID() }
        }
    }

    private var shareDependencies: WatchChatShareDependencies {
#if DEBUG
        if runtime.isPreviewFixture { return .fixture }
#endif
        return .live
    }

    private func openShare() {
        guard let chat = runtime.selectedChat else { return }
        showsMessageZoomControls = false
        shareContext = runtime.selectedChatShareContext()
#if DEBUG
        if runtime.isPreviewFixture {
            shareContext = WatchChatRequestContext(accountID: "watch-share-fixture", profile: ServerProfile.current(), accountGeneration: WatchChatAccountLifecycle.generation)
        }
#endif
        sharingChat = chat
    }

    private func closeEmbedFullscreen() {
        transcriptScrollID = fullscreenReturnMessageID
        continuationEmbed = nil
        fullscreenReturnMessageID = nil
    }

    private var threadView: some View {
        VStack(spacing: 0) {
            navigationHeader

            GeometryReader { viewport in
                ScrollView {
                    LazyVStack(spacing: .spacing3) {
                        if let chat = runtime.selectedChat, !runtime.selectedMessages.isEmpty {
                            WatchChatHeaderView(chat: chat)
                        }
                        if runtime.hasMoreRemoteMessages && runtime.offlinePageIndex == nil {
                            Button { Task { await runtime.loadOlderMessages() } } label: {
                                Text(WatchLocalization.text("chats.watch_older_messages"))
                                    .font(.omSmall).foregroundStyle(Color.grey0)
                                    .padding(.spacing2).frame(maxWidth: .infinity)
                                    .background(Color.grey80, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .disabled(runtime.isLoadingRemoteMessages || runtime.isOffline)
                            .accessibilityIdentifier("watch-chat-remote-older-messages")
                        }
                        if let page = runtime.offlinePageIndex, page > 0 {
                            offlinePageButton(older: true, page: page - 1)
                        }
                        if let page = runtime.offlinePageIndex, page + 1 < runtime.offlinePageCount {
                            offlinePageButton(older: false, page: page + 1)
                        }
                        if runtime.selectedMessages.isEmpty {
                            emptyChatWelcome
                        }
                        ForEach(runtime.selectedMessages) { message in
                            WatchMessageBubble(message: runtime.messageWithHydratedEmbeds(message),
                                               hydratedChildren: runtime.hydratedChildRecords(for: message),
                                               localAudio: runtime.localAudioPreviews(for: message.chatId),
                                               loadAudio: { try await runtime.audioPlaybackData(for: $0) },
                                               onShowZoom: { showsMessageZoomControls = true }) { model in
                                fullscreenReturnMessageID = transcriptScrollID ?? message.id
                                continuationEmbed = WatchEmbedPreviewMapper.refreshedModel(
                                    model, hydratedRefs: runtime.hydratedEmbedPreviews)
                                // An unavailable card remains actionable. Retry the existing
                                // authorized request path, then update the exclusive detail
                                // screen from the published hydration rather than a stale copy.
                                Task { await runtime.requestSelectedEmbedPreviews() }
                            }
                            .background {
                                GeometryReader { row in
                                    Color.clear.preference(key: WatchVisibleMessageFrames.self,
                                        value: [message.id: row.frame(in: .named("watch-chat-scroll"))])
                                }
                            }
                            .id(message.id)
                        }
                    }
                    .scrollTargetLayout()
                    .padding(.horizontal, .spacing4)
                    .padding(.bottom, .spacing2)
                }
                .scrollPosition(id: $transcriptScrollID, anchor: .top)
                .coordinateSpace(name: "watch-chat-scroll")
                .onPreferenceChange(WatchVisibleMessageFrames.self) { frames in
                    guard transcriptIsDisplayed else {
                        geometricallyVisibleMessageIDs = []
                        runtime.updateVisibleMessages([], chatID: runtime.selectedChatId)
                        return
                    }
                    let visible = Set(frames.compactMap { id, frame -> String? in
                        guard frame.width > 0, frame.height > 0,
                              frame.maxY > 0, frame.minY < viewport.size.height else { return nil }
                        return id
                    })
                    geometricallyVisibleMessageIDs = visible
                    runtime.updateVisibleMessages(visible, chatID: runtime.selectedChatId)
                }
                .accessibilityIdentifier("watch-chat-shell")
            }
            .id(transcriptMeasurementID)

            if let errorMessage = audioRecorder.errorMessage ?? runtime.errorMessage, !errorMessage.isEmpty {
                WatchStatusPill(text: errorMessage)
                    .padding(.horizontal, .spacing4)
                    .accessibilityIdentifier("watch-audio-error")
            }
            if runtime.hasSelectedRecordingDraft {
                HStack(spacing: .spacing2) {
                    Text(WatchStrings.voiceRecording).font(.omMicro).foregroundStyle(Color.grey30)
                    Button {
                        Task { await runtime.removeSelectedRecordingDraft() }
                    } label: {
                        Image(systemName: "xmark").font(.omMicro)
                            .frame(minWidth: .spacing12, minHeight: .spacing12)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(WatchLocalization.text("enter_message.attachments.remove_pending_file"))
                    .accessibilityIdentifier("watch-composer-remove-recording")
                    .disabled(isSending || runtime.isPreparingRecordingDraft)
                }
                .accessibilityIdentifier("watch-composer-recording-draft")
            }
            ForEach(runtime.pendingAudioEmbeds) { embed in
                WatchPendingAudioEmbedView(embed: embed).padding(.horizontal, .spacing4)
            }
            composer

        }
        .padding(.bottom, .spacing4)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func offlinePageButton(older: Bool, page: Int) -> some View {
        Button {
            Task { await runtime.loadOfflinePage(page) }
        } label: {
            Text(WatchLocalization.text(older ? "chats.watch_older_messages" : "chats.watch_newer_messages"))
                .font(.omSmall).foregroundStyle(Color.grey0)
                .padding(.spacing2).frame(maxWidth: .infinity)
                .background(Color.grey80, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(runtime.isLoadingOfflinePage)
        .accessibilityIdentifier(older ? "watch-chat-older-messages" : "watch-chat-newer-messages")
    }

    private var navigationHeader: some View {
        HStack(spacing: 2) {
            Button {
                Task { await runtime.leaveChat() }
            } label: {
                HStack(spacing: 2) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(WatchChatPalette.background)
                        .frame(width: 20, height: 20)
                        .background(WatchChatPalette.blue, in: Circle())
                    Text(WatchChatCopy.chats)
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(WatchChatPalette.blue)
                }
                // watchOS reserves the top 38 points for the status window.
                // The visible control matches Figma's top row; its hit target
                // extends below that window so taps reach this button.
                .frame(height: 76, alignment: .top)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(WatchStrings.back)
            .accessibilityIdentifier("watch-chat-back")
            .padding(.bottom, -56)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, .spacing4)
        .padding(.top, .spacing4)
        .zIndex(1)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(runtime.selectedChat?.title ?? WatchStrings.untitledChat)
        .accessibilityIdentifier("watch-chat-thread")
    }

    private var emptyChatWelcome: some View {
        VStack(spacing: 21) {
            VStack(spacing: 0) {
                Text(WatchChatCopy.welcomeGreeting(username: currentUsername))
                Text(WatchChatCopy.welcomePrompt)
            }
            .font(.custom(FontRegistration.fontFamily, size: 14).weight(.bold))
            .foregroundStyle(WatchChatPalette.foreground)
            .multilineTextAlignment(.center)
            .frame(maxWidth: 120)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 6)
    }

    private var recordingView: some View {
        VStack(spacing: 3) {
            HStack(spacing: 2) {
                Button {
                    cancelRecording()
                } label: {
                    HStack(spacing: 2) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 12, weight: .bold))
                            .foregroundStyle(WatchChatPalette.background)
                            .frame(width: 20, height: 20)
                            .background(WatchChatPalette.blue, in: Circle())
                        Text(recordingPreviewActive ? WatchStrings.newChat : (runtime.selectedChat?.title ?? WatchStrings.newChat))
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(WatchChatPalette.blue)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("watch-audio-back-button")
                Spacer(minLength: 0)
            }
            .padding(.horizontal, .spacing4)
            .frame(height: 31)

            recordingCard
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(WatchChatPalette.background)
    }

    private var recordingCard: some View {
        VStack(spacing: 0) {
            HStack(spacing: 5.5) {
                ForEach(Array(audioRecorder.levels.enumerated()), id: \.offset) { _, level in
                    Capsule()
                        .fill(WatchChatPalette.foreground)
                        .frame(width: 3, height: .spacing2 + .spacing12 * CGFloat(level))
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: 31)
            .padding(.top, 8)
            .accessibilityHidden(true)

            Text(runtime.isPreparingRecordingDraft ? WatchStrings.transcribing : WatchChatCopy.recording)
                .font(.custom(FontRegistration.fontFamily, size: 14).weight(.bold))
                .foregroundStyle(WatchChatPalette.foreground)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .frame(height: 28, alignment: .top)
                .padding(.top, 12)

            Text(String(format: "%02d:%02d", Int(recordingPreviewActive ? 1 : audioRecorder.duration) / 60, Int(recordingPreviewActive ? 1 : audioRecorder.duration) % 60))
                .font(.custom(FontRegistration.fontFamily, size: 16).weight(.bold))
                .foregroundStyle(WatchChatPalette.foreground)
                .frame(width: 84, height: 31)
                .background(Color.red, in: Capsule())
                .padding(.top, 12)
                .accessibilityIdentifier("watch-audio-recording-duration")

            Spacer(minLength: 0)

            HStack(spacing: 8) {
                Button {
                    cancelRecording()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 28, weight: .medium))
                        .foregroundStyle(WatchChatPalette.foreground)
                        .frame(width: 42, height: 42)
                        .background(WatchChatPalette.teal, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(WatchStrings.cancel)
                .accessibilityIdentifier("watch-audio-cancel-button")

                Button {
                    finishRecording()
                } label: {
                    Text(WatchLocalization.text("enter_message.record_audio.finish"))
                        .font(.custom(FontRegistration.fontFamily, size: 16).weight(.medium))
                        .foregroundStyle(WatchChatPalette.foreground)
                        .frame(maxWidth: .infinity)
                        .frame(height: 41)
                        .background(WatchChatPalette.orange, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isSending || runtime.isPreparingRecordingDraft)
                .accessibilityIdentifier("watch-audio-finish-button")
            }
            .padding(.bottom, .spacing2)
            Button {
                finishRecording(attachAudio: false)
            } label: {
                Text(WatchLocalization.text("watch.chats.insert_transcript_only"))
                    .font(.omMicro).foregroundStyle(Color.fontButton)
                    .padding(.spacing2).frame(maxWidth: .infinity)
            }
            .buttonStyle(.plain)
            .disabled(isSending || runtime.isPreparingRecordingDraft)
            .accessibilityIdentifier("watch-audio-transcript-only-button")
            if let error = runtime.errorMessage, pendingRecording != nil, !runtime.isPreparingRecordingDraft {
                Text(error).font(.omMicro).foregroundStyle(Color.fontButton)
                    .accessibilityIdentifier("watch-audio-draft-error")
            }
        }
        .padding(.horizontal, .spacing4)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(WatchChatPalette.recordingGradient, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("watch-audio-recording-screen")
    }

    private var composerPolicy: WatchComposerControlPolicy {
        WatchComposerControlPolicy(busy: isSending || audioRecorder.isArming || runtime.isPreparingRecordingDraft,
            callOwnsAudio: callActions.projection.ownsAudio, hasRecordingDraft: runtime.hasSelectedRecordingDraft,
            hasText: !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private var composer: some View {
        VStack(spacing: .spacing2) {
            if callActions.projection.ownsAudio {
                Text(WatchLocalization.text(callActions.projection.phase == .connecting ? "videocall.connecting" : "videocall.conversation")
                     + " · " + callActions.projection.elapsedText)
                    .font(.omMicro).foregroundStyle(Color.grey30)
                    .accessibilityIdentifier("watch-call-state")
            }
            HStack(spacing: .spacing2) {
                TextField(WatchStrings.messagePlaceholder, text: $draft)
                    .textFieldStyle(.plain).controlSize(.small)
                    .font(.omXs).foregroundStyle(WatchChatPalette.foreground)
                    .tint(Color.buttonPrimary)
                    .focused($keyboardFocused)
                    .frame(height: 38).clipped().contentShape(Rectangle())
                    .disabled(!composerPolicy.canEdit)
                    .accessibilityValue(draft)
                    .accessibilityIdentifier("watch-message-input")
                if composerPolicy.canSend {
                    Button { sendDraft() } label: {
                        Text(runtime.hasPendingVoiceCallTypedDraft ? WatchStrings.pendingSend : WatchStrings.send).font(.omMicro).fontWeight(.semibold)
                            .foregroundStyle(Color.fontButton)
                            .padding(.horizontal, .spacing2).padding(.vertical, .spacing1)
                            .background(Color.buttonPrimary, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("watch-message-send")
                    .disabled(runtime.hasPendingVoiceCallTypedDraft)
                }
            }
            .padding(.horizontal, .spacing4)
            .background(WatchChatPalette.surface, in: Capsule())
            WatchComposerActionBar(policy: composerPolicy, call: callActions.projection, tint: WatchChatPalette.blue,
                onCall: { keyboardFocused = false; Task { await runtime.activateCallAction() } },
                onKeyboard: { keyboardFocused = true },
                onRecord: {
                    if callActions.projection.phase == .live {
                        Task { await callActions.toggleMuted() }
                        return
                    }
                    guard runtime.beginRecordingCapture() else { return }
                    keyboardFocused = false
                    Task { @MainActor in
                        await audioRecorder.startRecording()
                        if !audioRecorder.isRecording { runtime.endRecordingCapture() }
                    }
                })
        }
        .padding(.horizontal, .spacing4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("watch-composer")
    }

    private func sendDraft() {
        guard composerPolicy.canSend else { return }
        let text = draft
        isSending = true
        Task { @MainActor in
            defer { isSending = false }
            if await runtime.sendText(text), draft == text { draft = "" }
        }
    }

    private func finishRecording(attachAudio: Bool = true) {
        guard !isSending, !runtime.isPreparingRecordingDraft else { return }
        if pendingRecording == nil {
            let duration = min(30, audioRecorder.duration)
            guard let url = audioRecorder.stopRecording() else { return }
            pendingRecording = (url, duration)
            runtime.endRecordingCapture()
        }
        guard let recording = pendingRecording else { return }
        recordingTask = Task { @MainActor in
            if await runtime.prepareRecordingDraft(fileURL: recording.url, duration: recording.duration, attachAudio: attachAudio) {
                try? FileManager.default.removeItem(at: recording.url)
                pendingRecording = nil
                recordingPreviewActive = false
                draft = runtime.selectedChatId.flatMap { runtime.composerDrafts[$0] } ?? draft
                keyboardFocused = true
            }
        }
    }

    private func cancelRecording() {
        recordingTask?.cancel()
        let task = recordingTask
        recordingTask = nil
        let recording = pendingRecording
        pendingRecording = nil
        recordingPreviewActive = false
        Task { @MainActor in
            await runtime.cancelRecordingDraftPreparation()
            await task?.value
            if let recording { try? FileManager.default.removeItem(at: recording.url) }
            audioRecorder.cancelRecording()
            runtime.endRecordingCapture()
        }
    }

    private func sendEmbedOpenNotification(_ model: WatchEmbedPreviewModel) {
        guard !runtime.isStopped,
              (model.continuation.chatId ?? runtime.selectedChatId) == runtime.selectedChatId else { return }
        guard let request = WatchEmbedOpenRequest(
            chatId: model.continuation.chatId ?? runtime.selectedChatId,
            embedId: model.id
        ) else { return }
        phoneBridge.sendEmbedOpenRequest(request)
    }
}

private struct WatchPendingAudioEmbedView: View {
    let embed: WatchPendingAudioEmbed

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing1) {
            Text(WatchStrings.voiceRecording)
                .font(.omMicro)
                .fontWeight(.semibold)
                .foregroundStyle(Color.grey30)
            Text(embed.transcript ?? embed.filename)
                .font(.omXs)
                .foregroundStyle(Color.grey0)
                .lineLimit(2)
        }
        .padding(.horizontal, .spacing3)
        .padding(.vertical, .spacing2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.grey90, in: RoundedRectangle(cornerRadius: .radius6, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: .radius6, style: .continuous)
                .stroke(Color.buttonPrimary.opacity(0.55), lineWidth: 1)
        )
        .accessibilityIdentifier("watch-pending-audio-embed")
    }
}

private struct WatchChatHeader: View {
    let title: String
    let isSyncing: Bool

    var body: some View {
        HStack(spacing: .spacing3) {
            Circle()
                .fill(LinearGradient.primary)
                .frame(width: .iconSizeLg, height: .iconSizeLg)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.omP)
                    .fontWeight(.semibold)
                    .foregroundStyle(Color.grey0)
                Text(isSyncing ? WatchStrings.syncing : WatchStrings.loadingChats)
                    .font(.omMicro)
                    .foregroundStyle(Color.grey30)
            }
        }
    }
}

struct WatchChatRow: View {
    let chat: WatchChatSummary

    var body: some View {
        HStack(alignment: .center, spacing: .spacing2) {
            Icon(WatchChatIdentityPresentation.icon(for: chat), size: 16)
                .foregroundStyle(Color.white)
                .frame(width: 28, height: 28)
                .background(WatchChatIdentityPresentation.gradient(for: chat.category), in: Circle())
                .accessibilityLabel(WatchChatCopy.chats)
                .accessibilityValue(WatchChatIdentityPresentation.icon(for: chat))
                .accessibilityIdentifier("watch-chat-row-icon-\(chat.id)")
            Text(chat.title ?? WatchStrings.untitledChat)
                .font(.custom(FontRegistration.fontFamily, size: 14).weight(.bold))
                .foregroundStyle(WatchChatPalette.foreground)
                .lineLimit(3)
                .multilineTextAlignment(.leading)
                .accessibilityIdentifier("watch-chat-row-title-\(chat.id)")
        }
        .padding(.vertical, .spacing2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .contain)
    }
}

struct WatchMessageBubble: View {
    let message: WatchChatMessage
    let onOpenEmbed: (WatchEmbedPreviewModel) -> Void
    let loadAudio: ((WatchEmbedPreviewModel) async throws -> Data)?
    let onShowZoom: () -> Void
    @AppStorage("watch.transcript.zoom") private var zoomLevel = 0
    private let segments: [WatchRenderedMessageSegment]
    private var isUser: Bool { message.role == .user }

    init(message: WatchChatMessage, hydratedChildren: [EmbedRecord] = [], localAudio: [String: Data] = [:],
         loadAudio: ((WatchEmbedPreviewModel) async throws -> Data)? = nil,
         onShowZoom: @escaping () -> Void, onOpenEmbed: @escaping (WatchEmbedPreviewModel) -> Void) {
        self.message = message
        self.onOpenEmbed = onOpenEmbed
        self.loadAudio = loadAudio
        self.onShowZoom = onShowZoom
        segments = WatchMessageRenderProjection.segments(message: message, hydratedChildren: hydratedChildren, localAudio: localAudio)
            .map(WatchRenderedMessageSegment.init)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing2) {
            ForEach(segments) { segment in
                switch segment.content {
                case .markdown:
                    WatchMarkdownContent(blocks: segment.markdownBlocks, zoomLevel: zoomLevel)
                        .padding(.horizontal, .spacing3)
                        .contentShape(Rectangle())
                        .onLongPressGesture(perform: onShowZoom)
                        .accessibilityElement(children: .contain)
                case .embeds(let previews):
                    if previews.count == 1, let preview = previews.first {
                        WatchEmbedPreviewCard(model: preview, onOpen: { onOpenEmbed(preview) }, loadAudio: loadAudio)
                    } else {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(alignment: .top, spacing: .spacing3) {
                                ForEach(Array(previews.reversed())) { preview in
                                    WatchEmbedPreviewCard(model: preview, onOpen: { onOpenEmbed(preview) }, loadAudio: loadAudio)
                                }
                            }
                        }
                        .accessibilityIdentifier("watch-message-embed-group-\(segment.id)")
                    }
                }
            }
            if segments.isEmpty {
                Text(WatchStrings.clientEncrypted).modifier(WatchTranscriptType(zoomLevel: zoomLevel))
                    .foregroundStyle(WatchChatPalette.foreground)
            }
            if message.isPending {
                Text(WatchStrings.pendingSend).font(.omMicro).foregroundStyle(WatchChatPalette.muted)
            }
        }
        .padding(.vertical, .spacing2)
        .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
        .background(isUser ? WatchChatPalette.surface : WatchChatPalette.background,
                    in: RoundedRectangle(cornerRadius: 13, style: .continuous))
        // A container identifier must not replace its readable descendants
        // or the preview Buttons in the watchOS accessibility tree.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("watch-message-\(message.id)")
    }

}

/// This menu belongs to the viewport, not the message height. Long messages
/// and embedded cards cannot move its actions underneath the fixed composer.
struct WatchMessageZoomControls: View {
    let onClose: () -> Void
    var onShare: (() -> Void)? = nil
    @AppStorage("watch.transcript.zoom") private var zoomLevel = 0
    var body: some View {
        VStack(spacing: .spacing2) {
            if let onShare {
            Button(action: onShare) {
                HStack(spacing: .spacing2) {
                    Icon("share", size: 18)
                    Text(WatchLocalization.text("common.share")).font(.omSmall)
                }.frame(maxWidth: .infinity, minHeight: 38).contentShape(Rectangle())
            }
            .accessibilityIdentifier("watch-message-share")
            }
            HStack(spacing: .spacing2) {
            zoomButton(increase: false)
            zoomButton(increase: true)
            Button(action: onClose) {
                Image(systemName: "xmark").font(.omSmall)
                    .frame(width: 38, height: 38).contentShape(Rectangle())
            }
            .accessibilityLabel(WatchLocalization.text("common.close"))
            .accessibilityIdentifier("watch-message-zoom-close")
            }
        }
        .buttonStyle(.plain).foregroundStyle(WatchChatPalette.blue)
        .padding(.spacing3)
        .background(Color.grey90, in: RoundedRectangle(cornerRadius: .radius4))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("watch-message-zoom-controls")
    }

    private func zoomButton(increase: Bool) -> some View {
        Button { zoomLevel = WatchTranscriptZoom.adjust(zoomLevel, increase: increase) } label: {
            Image(systemName: increase ? "plus.magnifyingglass" : "minus.magnifyingglass")
                .font(.omSmall).frame(width: 38, height: 38).contentShape(Rectangle())
        }
        .disabled(increase ? zoomLevel >= WatchTranscriptZoom.maximum : zoomLevel <= WatchTranscriptZoom.minimum)
        .accessibilityLabel(WatchLocalization.text(increase ? "sketchview.zoom_in" : "sketchview.zoom_out"))
        .accessibilityIdentifier(increase ? "watch-message-zoom-in" : "watch-message-zoom-out")
    }
}

private struct WatchRenderedMessageSegment: Identifiable {
    let id: Int
    let content: WatchMessageRenderSegment.Content
    let markdownBlocks: [WatchRenderedMarkdownBlock]
    init(_ segment: WatchMessageRenderSegment) {
        id = segment.id; content = segment.content
        if case .markdown(let text) = segment.content {
            markdownBlocks = WatchMarkdownParser.blocks(text).map(WatchRenderedMarkdownBlock.init)
        } else { markdownBlocks = [] }
    }
}

private struct WatchStatusPill: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.omMicro)
            .foregroundStyle(WatchChatPalette.foreground)
            .padding(.horizontal, .spacing3)
            .padding(.vertical, .spacing2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(WatchChatPalette.surface, in: Capsule())
            .overlay(Capsule().stroke(WatchChatPalette.blue.opacity(0.55), lineWidth: 1))
    }
}

struct WatchRenderedMarkdownBlock: Identifiable {
    let block: WatchMarkdownBlock
    let inlineText: AttributedString
    var id: Int { block.id }
    init(_ block: WatchMarkdownBlock) {
        self.block = block
        if case .code = block.kind { inlineText = AttributedString(block.text) }
        else { inlineText = (try? AttributedString(markdown: block.text,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(block.text) }
    }
}

struct WatchMarkdownContent: View {
    let blocks: [WatchRenderedMarkdownBlock]
    var zoomLevel: Int = 0
    var body: some View {
        VStack(alignment: .leading, spacing: .spacing2) {
            ForEach(blocks) { rendered in
                switch rendered.block.kind {
                case .divider:
                    Rectangle().fill(WatchChatPalette.muted.opacity(0.4)).frame(height: 1)
                case .heading(let level):
                    Text(rendered.inlineText).modifier(WatchTranscriptType(baseSize: level <= 2 ? 18 : 16, weight: .bold, zoomLevel: zoomLevel))
                        .accessibilityIdentifier("watch-markdown-heading-\(rendered.id)")
                case .list(let marker):
                    HStack(alignment: .top, spacing: 4) {
                        Text(marker)
                        Text(rendered.inlineText).frame(maxWidth: .infinity, alignment: .leading)
                    }.modifier(WatchTranscriptType(zoomLevel: zoomLevel)).accessibilityIdentifier("watch-markdown-list-\(rendered.id)")
                case .quote:
                    HStack(alignment: .top, spacing: 5) {
                        Rectangle().fill(WatchChatPalette.blue).frame(width: 2)
                        Text(rendered.inlineText).italic()
                    }.modifier(WatchTranscriptType(zoomLevel: zoomLevel))
                case .code:
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(rendered.block.text).modifier(WatchTranscriptType(monospaced: true, zoomLevel: zoomLevel))
                    }.padding(5).background(WatchChatPalette.surface, in: RoundedRectangle(cornerRadius: 4))
                        .accessibilityIdentifier("watch-markdown-code-\(rendered.id)")
                case .paragraph:
                    Text(rendered.inlineText).modifier(WatchTranscriptType(zoomLevel: zoomLevel))
                        .accessibilityIdentifier("watch-markdown-paragraph-\(rendered.id)")
                }
            }
        }
        .foregroundStyle(WatchChatPalette.foreground)
        .tint(WatchChatPalette.blue)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// Scales transcript text with the wearer's Dynamic Type setting, with the
/// user-approved 15-point default and explicit persisted zoom preference.
struct WatchTranscriptType: ViewModifier {
    let weight: Font.Weight
    let monospaced: Bool
    let zoomLevel: Int
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 15
    init(baseSize: CGFloat = 15, weight: Font.Weight = .regular, monospaced: Bool = false, zoomLevel: Int = 0) {
        self.weight = weight; self.monospaced = monospaced; self.zoomLevel = zoomLevel
        _size = ScaledMetric(wrappedValue: baseSize, relativeTo: .body)
    }
    func body(content: Content) -> some View {
        let readableSize = max(15, size) * CGFloat(WatchTranscriptZoom.scale(for: zoomLevel))
        let font: Font = monospaced
            ? .system(size: readableSize, design: .monospaced)
            : (FontRegistration.isRegistered ? .custom(FontRegistration.fontFamily, fixedSize: readableSize)
                                            : .system(size: readableSize))
        content.font(font.weight(weight))
    }
}

#if DEBUG
/// Disposable disk-backed offline fixture; transport is disconnected before
/// interaction and never uses a signed-in account or real network request.
struct WatchOfflineCohortUITestView: View {
    @StateObject private var runtime = WatchChatRuntime.offlineCohortFixture()
    var body: some View {
        WatchChatShellView(runtime: runtime)
            .task { await runtime.prepareOfflineCohortFixture() }
    }
}
#endif

#if DEBUG
struct WatchMessageWindowUITestView: View {
    @StateObject private var runtime = WatchChatRuntime.messageWindowFixture()
    var body: some View {
        WatchChatShellView(runtime: runtime).task { await runtime.prepareMessageWindowFixture() }
    }
}
#endif

private struct WatchPullTopOffset: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// watchOS exposes RefreshAction but does not promise a native pull control for
/// ScrollView. Observe its actual top overscroll, then refresh on finger release.
private struct WatchPullRefreshScrollView<Content: View>: View {
    let action: @MainActor () async -> Void
    private let content: () -> Content
    @State private var coordinateSpace = UUID()
    @State private var gesture = WatchPullRefreshGesture()
    @State private var topOffset: CGFloat = 0
    @State private var refreshRevision = 0
    @State private var isRefreshing = false

    init(action: @escaping @MainActor () async -> Void, @ViewBuilder content: @escaping () -> Content) {
        self.action = action
        self.content = content
    }

    var body: some View {
        GeometryReader { viewport in
            if #available(watchOS 11.0, *) {
                scrollView(viewportHeight: viewport.size.height)
                    .onScrollGeometryChange(for: CGFloat.self) { geometry in
                        // Read the native viewport, including rubber-band
                        // overscroll, rather than a content preference that
                        // watchOS can coalesce while its scroll recognizer owns
                        // the finger. Insets define the resting top position.
                        max(0, -geometry.contentOffset.y - geometry.contentInsets.top)
                    } action: { _, offset in
                        observe(offset)
                    }
                    .onScrollPhaseChange { _, phase in
                        switch phase {
                        case .tracking, .interacting:
                            guard !isRefreshing else { return }
                            gesture.begin()
                            gesture.observe(topOffset: Double(topOffset))
                        case .decelerating, .idle:
                            release()
                        case .animating:
                            gesture.cancel()
                        @unknown default:
                            gesture.cancel()
                        }
                    }
            } else {
                // watchOS 10 has no native scroll geometry/phase callbacks.
                scrollView(viewportHeight: viewport.size.height)
                    .onPreferenceChange(WatchPullTopOffset.self) { observe($0) }
                    .simultaneousGesture(DragGesture(minimumDistance: 10)
                        .onChanged { _ in
                            guard !isRefreshing else { return }
                            gesture.begin()
                            gesture.observe(topOffset: Double(topOffset))
                        }
                        .onEnded { _ in release() })
            }
        }
    }

    private func scrollView(viewportHeight: CGFloat) -> some View {
        ScrollView(.vertical) {
            content()
                .frame(minHeight: viewportHeight, alignment: .top)
                .background {
                    GeometryReader { geometry in
                        Color.clear.preference(key: WatchPullTopOffset.self,
                            value: geometry.frame(in: .named(coordinateSpace)).minY)
                    }
                }
        }
        .accessibilityIdentifier("watch-chat-list")
        .coordinateSpace(name: coordinateSpace)
        .scrollBounceBehavior(.always)
        .overlay(alignment: .top) {
            if isRefreshing {
                ProgressView().tint(.white)
                    .padding(6).background(Color.black, in: Capsule())
                    .accessibilityIdentifier("watch-chat-refresh-progress")
            } else if gesture.isArmed {
                Image(systemName: "arrow.clockwise").foregroundStyle(.white)
                    .padding(6).background(Color.black, in: Capsule())
                    .accessibilityIdentifier("watch-chat-refresh-armed")
            }
        }
        .task(id: refreshRevision) {
            guard refreshRevision > 0 else { return }
            defer { isRefreshing = false }
            await action()
        }
        .onDisappear { gesture.cancel() }
    }

    private func observe(_ offset: CGFloat) {
        topOffset = offset
        guard !isRefreshing else { return }
        gesture.observe(topOffset: Double(offset))
    }

    private func release() {
        guard !isRefreshing, gesture.release() else { return }
        isRefreshing = true
        refreshRevision &+= 1
    }
}

#if DEBUG && targetEnvironment(simulator)
/// Synthetic transport exercises the production list refresh path without an
/// account, phone session, network request, or fixture-only refresh button.
struct WatchChatRefreshUITestFixtureView: View {
    @StateObject private var runtime: WatchChatRuntime
    init() {
        _runtime = StateObject(wrappedValue: WatchChatRuntime(
            api: WatchChatRefreshFixtureAPI(),
            cache: WatchChatOfflineCache(directory: FileManager.default.temporaryDirectory
                .appendingPathComponent("watch-refresh-fixture-" + UUID().uuidString)),
            crypto: WatchChatRefreshFixtureCrypto(), syncSocket: nil))
    }
    var body: some View {
        WatchHubView(chatRuntime: runtime, currentUserId: nil, fixtureTasks: [], fixtureWorkflows: [],
            onOpenItem: { _ in }, onOpenSettings: {}, onCreate: { _ in })
    }
}

private actor WatchChatRefreshFixtureAPI: WatchChatAPI {
    private var revision = 0
    func fetchRecentChats(limit: Int, offset: Int, context: WatchChatRequestContext) async throws -> [WatchRemoteChat] {
        try await context.check()
        guard offset == 0 else { return [] }
        revision += 1
        return [WatchRemoteChat(id: "watch-refresh-chat", title: "Refresh revision \(revision)",
            lastMessageAt: "1800000000", updatedAt: nil, chatSummary: nil, isPinned: false,
            encryptedTitle: nil, encryptedChatSummary: nil, encryptedChatKey: nil)]
    }
    func fetchMessages(chatId: String, context: WatchChatRequestContext) async throws -> [WatchRemoteMessage] { [] }
    func fetchMessagesVersion(chatId: String, context: WatchChatRequestContext) async throws -> Int? { nil }
    func uploadAudioRecording(data: Data, filename: String, chatId: String, context: WatchChatRequestContext) async throws -> WatchUploadedAudio { throw WatchChatRuntimeError.audioUploadFailed }
    func transcribeAudioRecording(_ upload: WatchUploadedAudio, chatId: String, context: WatchChatRequestContext) async throws -> WatchTranscriptionMetadata? { throw WatchChatRuntimeError.audioUploadFailed }
}

@MainActor
private final class WatchChatRefreshFixtureCrypto: WatchChatCrypto {
    func decryptChat(_ chat: WatchRemoteChat) async -> WatchChatSummary? {
        WatchChatSummary(id: chat.id, title: chat.title, lastMessageAt: chat.lastMessageAt,
            preview: nil, isPinned: false, encryptedTitle: nil, encryptedPreview: nil, encryptedChatKey: nil)
    }
    func decryptMessage(_ message: WatchRemoteMessage) async -> WatchChatMessage {
        WatchChatMessage(id: message.id, chatId: message.chatId, role: message.role, content: message.content,
            encryptedContent: nil, createdAt: message.createdAt, isPending: false)
    }
    func encryptText(_ text: String, for chat: WatchChatSummary) async throws -> String { throw WatchChatRuntimeError.missingChatKey }
    func createChat() async throws -> WatchChatSummary { throw WatchChatRuntimeError.missingChatKey }
    func recoveryPublicKey(for chat: WatchChatSummary) async throws -> String { throw WatchChatRuntimeError.missingChatKey }
    func encryptedAudioEmbed(_ embed: WatchPendingAudioEmbed, chat: WatchChatSummary, messageId: String) async throws -> [[String: Any]] { throw WatchChatRuntimeError.missingChatKey }
}
#endif
