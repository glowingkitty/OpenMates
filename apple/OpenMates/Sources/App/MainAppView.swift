// Specification: specifications/features/billing/specification.yml
// Assertions: billing.usage.landing-complete, billing.access.authenticated-first-party
// Specification: specifications/features/daily-inspiration/specification.yml
// Assertions: daily-inspiration.apple-startup-offline, daily-inspiration.personalized-priority, daily-inspiration.guest-isolated
// Specification: specifications/features/apple-notifications/specification.yml
// Assertions: apple-notifications.delivery.confirmed-action-haptics
// Specification: specifications/architecture/storage-lifecycle/specification.yml
// Assertions: storage.versions.metadata-and-payload, storage.versions.bounded-reconstruction
// Specification: specifications/features/apple-controls/specification.yml
// Assertions: apple-controls.availability, apple-controls.quick-actions, apple-controls.workflow, apple-controls.project, apple-controls.private-cache
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.projects.nested-readable, chat-navigation.activity.global-running, chat-navigation.projects.organize, chat-navigation.open.local-first-coherent, chat-navigation.startup.apple-explicit-open
// Specification: specifications/features/auth/specification.yml
// Assertions: auth.session.lifecycle, auth.session.authoritative-enforcement, auth.session.isolation
// Specification: specifications/features/notifications/specification.yml
// Assertions: notifications.workflow-run.chat-target, notifications.workflow-run.run-target
// Main app shell after authentication.
// Uses NavigationSplitView for adaptive layout across iPhone, iPad, and Mac.
// Sidebar shows chat list; detail shows active chat or empty state.
// Manages WebSocket connection and phased sync lifecycle.
// The chat sidebar's user rows come from the client core (`CoreChatList`,
// plan apple-client-core-migration A4 lane 2) in the core's display order.
// Specification: specifications/architecture/client-core/specification.yml
// Assertions: client-core.viewmodel.capability-contract, client-core.apple.strangler-order
// Specification: specifications/features/message-input/specification.yml
// Assertions: message-input.layout.responsive-parity, message-input.recording.lifecycle, message-input.embeds.gated-send, message-input.send.ownership, message-input.privacy-context, message-input.drafts.preview-persistence, message-input.suggestions.contextual
// Specification: specifications/features/issue-reporting/specification.yml
// Assertions: issue-reporting.entry.device-shake
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.surface.semantic-parity, chats.direction.reviewed-correction, chats.send.immediate-admission
// Specification: specifications/architecture/sync/specification.yml
// Assertions: sync.surface.semantic-parity, sync.startup.bounded-phases, sync.access.first-party-authenticated, sync.startup.recent-metadata-cap
// Specification: specifications/features/rules/specification.yml — rules.transparency.applied-set
// Specification: specifications/features/focus-modes/specification.yml — focus-modes.project-authoring-click, focus-modes.project-authoring-persistence
// Specification: specifications/features/apple-notifications/specification.yml
// Assertions: apple-notifications.delivery.idempotent-visible
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.order.sidebar-header-match, chat-navigation.draft-only.addressable, chat-navigation.empty-new-chat.excluded, chat-navigation.open.local-first-coherent
// Specification: specifications/architecture/drafts/specification.yml
// Assertions: drafts.draft-only.lifecycle, drafts.draft-only.presentation, drafts.established-chat.presentation-unchanged
// Specification: specifications/features/app-skills/code-run/specification.yml
// Assertions: code-run.output.chat-bound-encrypted
// Specification: specifications/features/workspace-shell/specification.yml
// Assertions: workspace-shell.nav.released-surfaces-visible, workspace-shell.start.shared-affordances

// Specification: specifications/architecture/storage-lifecycle/specification.yml
// Assertions: storage.background.complete-sealed-recovery, storage.background.saved-output-retention, storage.surface.semantic-parity

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/apps/web_app/src/routes/+page.svelte  (top-level layout)
//          frontend/packages/ui/src/components/chats/Chats.svelte (shared sidebar header)
//          frontend/packages/ui/src/components/ChatHistory.svelte (sidebar)
//          frontend/packages/ui/src/components/Header.svelte (top nav)
//          frontend/packages/ui/src/components/ActiveChat.svelte (new-chat welcome)
//          frontend/packages/ui/src/components/NewChatSuggestions.svelte
//          frontend/packages/ui/src/components/workspace/WorkspaceHomeShell.svelte
//          frontend/packages/ui/src/components/enter_message/MessageInput.svelte
// CSS:     frontend/packages/ui/src/components/enter_message/MessageInput.styles.css
// Default: Opens the new-chat welcome surface on cold boot. The welcome surface
//          contains the guest/account interest selector and local ranking system.
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI
import Combine
import WidgetKit
import CoreSpotlight
import LucideIcons
import CryptoKit
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Cache/receipt notifications do not carry a chat catalog. They must never
/// trigger another catalog fetch while a user is navigating the application.
/// Web: chatSyncServiceHandlersCoreSync.ts and websocketService.ts.
enum NativeSyncCatalogWork: Equatable {
    case content, legacyFallback, control

    static func classify(_ type: String) -> Self {
        switch type {
        case "phase_1_last_chat_ready", "phase_1b_chat_content_ready", "background_message_sync",
             "phase_2_last_20_chats_ready", "phase_3_last_100_chats_ready", "sync_metadata_chats_response",
             "code_run_outputs_sync_ready", "phased_sync_complete":
            return .content
        case "initial_sync_response", "initial_sync_error":
            return .legacyFallback
        default:
            // Correlated content requests, status/cache notices and unknown
            // future signals have their own owners. No speculative REST load.
            return .control
        }
    }

    static let fallbackLimit = 20
}

enum MainAppLayoutParity {
    static let settingsPanelWidth: CGFloat = 323

    struct PaneDragOffsets: Equatable {
        let chats: CGFloat
        let settings: CGFloat
    }

    static func paneDragOffsets(target: ShellSwipeTarget?, dragOffset: CGFloat) -> PaneDragOffsets {
        switch target {
        case .openChats, .closeChats:
            return PaneDragOffsets(chats: dragOffset, settings: 0)
        case .openSettings, .closeSettings:
            return PaneDragOffsets(chats: 0, settings: dragOffset)
        case nil:
            return PaneDragOffsets(chats: 0, settings: 0)
        }
    }

    static func sideBySideSettingsWidth(isOpen: Bool, dragOffset: CGFloat) -> CGFloat {
        if isOpen {
            return max(0, min(settingsPanelWidth, settingsPanelWidth - max(0, dragOffset)))
        }
        return max(0, min(settingsPanelWidth, -dragOffset))
    }

    static func inspirationHeight(for size: CGSize, isSettingsOpen: Bool) -> CGFloat {
        if size.width <= 730 { return 190 }
        return isSettingsOpen ? 240 : max(240, size.height * 0.35)
    }
}

enum MainAppChatHeaderActionPolicy {
    enum ShareDestination: Equatable {
        case publicLink
        case ownerSettings
    }

    struct Actions: Equatable {
        let shareDestination: ShareDestination
        let exposesOwnerSettings: Bool
    }

    static func actions(isPublic: Bool) -> Actions {
        if isPublic {
            return Actions(shareDestination: .publicLink, exposesOwnerSettings: false)
        }
        return Actions(shareDestination: .ownerSettings, exposesOwnerSettings: true)
    }
}

enum MainAppQuickActionRoute: Equatable {
    case focusedNewChat
    case focusedNewTask
    case recordingNewChat
    case photoNewChat
    case search
    case incognitoChat

    static func route(for action: AppQuickAction) -> Self {
        switch action {
        case .ask: .focusedNewChat
        case .newTask: .focusedNewTask
        case .recordRequest: .recordingNewChat
        case .askAboutPhoto: .photoNewChat
        case .search: .search
        case .incognitoAsk: .incognitoChat
        }
    }
}

enum NativeClientLifecyclePolicy {
    static func isCompletionCapable(_ phase: ScenePhase) -> Bool {
        switch phase {
        case .active:
            return true
        case .inactive:
            #if os(macOS)
            return true
            #else
            return false
            #endif
        case .background:
            return false
        @unknown default:
            return false
        }
    }

    static func isMacForeground(_ phase: ScenePhase, appIsActive: Bool) -> Bool {
        guard appIsActive else { return false }
        switch phase {
        case .active, .inactive: return true
        case .background: return false
        @unknown default: return false
        }
    }
}

/// Product window visibility is separate from application activation. A
/// windowless/minimized Mac app may remain active; a second chat window may
/// simultaneously own the shared socket's active chat.
enum NativeMacWindowVisibilityPolicy {
    enum Publication: Equatable { case preserveOtherOwner, clearActiveChat, background }
    static func publication(appIsActive: Bool, hasVisibleWindow: Bool, hasKeyWindow: Bool) -> Publication {
        if !appIsActive || !hasVisibleWindow { return .background }
        return hasKeyWindow ? .preserveOtherOwner : .clearActiveChat
    }
}

enum NativeActiveChatAnnouncement {
    static func message(chatID: String?) -> WSOutboundMessage {
        WSOutboundMessage(type: "set_active_chat", payload: ["chat_id": chatID.map { $0 as Any } ?? NSNull()])
    }
}

enum ChatHistoryPresentationInterruption {
    static func invalidate(pendingChatID: inout String?, generation: inout UUID, selectedChatID: String?) {
        guard let pendingChatIDValue = pendingChatID, pendingChatIDValue != selectedChatID else { return }
        pendingChatID = nil
        generation = UUID()
    }
}

/// Context-event ownership survives async highlight setup and completion route consumption.
struct WorkflowCompletionContextRefresh {
    let completionOwnedEvent: Bool

    @MainActor
    func run(isCurrent: @MainActor () -> Bool, configureHighlights: @MainActor () async -> Void,
             loadWorkspace: @MainActor () async -> Void) async {
        guard isCurrent() else { return }
        await configureHighlights()
        guard isCurrent(), !completionOwnedEvent else { return }
        await loadWorkspace()
    }
}

/// A completion may request Personal once, after initial retained Team restoration.
/// The ready epoch fences delivery and routing without overriding later Team choices.
struct WorkflowCompletionPersonalHandoff {
    struct Identity: Equatable {
        let accountID: String
        let profile: ServerProfile
        let offlineScope: UUID
        let authorityGeneration: UUID
    }
    enum Decision: Equatable { case wait, selectPersonal, ready, cancel }
    private enum Phase { case restoring, selecting, awaitingContext(UInt64), ready(UInt64), cancelled }
    let id = UUID()
    let route: WorkflowCompletionRoute
    let identity: Identity
    private var phase = Phase.restoring

    init(route: WorkflowCompletionRoute, identity: Identity) {
        self.route = route
        self.identity = identity
    }

    mutating func decision(route: WorkflowCompletionRoute?, identity: Identity?,
                           restored: Bool, loading: Bool, teamID: String?,
                           teamEpoch: UInt64, handledTeamEpoch: UInt64) -> Decision {
        guard route == self.route, identity == self.identity else { phase = .cancelled; return .cancel }
        switch phase {
        case .cancelled: return .cancel
        case .selecting: return .wait
        case .ready(let epoch):
            guard restored, teamID == nil, teamEpoch == epoch else { phase = .cancelled; return .cancel }
            return .ready
        case .awaitingContext(let epoch):
            guard teamID == nil, teamEpoch == epoch else { phase = .cancelled; return .cancel }
            guard !loading, handledTeamEpoch == epoch else { return .wait }
            phase = .ready(epoch); return .ready
        case .restoring:
            guard restored, !loading else { return .wait }
            // Even temporary Personal may retain a Team preference after an uncached roster failure.
            phase = .selecting; return .selectPersonal
        }
    }

    mutating func didSelectPersonal(teamID: String?, teamEpoch: UInt64) {
        guard case .selecting = phase else { return }
        phase = teamID == nil ? .awaitingContext(teamEpoch) : .cancelled
    }

    var ownsRouting: Bool {
        if case .cancelled = phase { return false }
        return true
    }

    func isReady(route: WorkflowCompletionRoute?, identity: Identity?, teamID: String?, teamEpoch: UInt64) -> Bool {
        guard case .ready(let epoch) = phase else { return false }
        return route == self.route && identity == self.identity && teamID == nil && teamEpoch == epoch
    }
}

struct MainAppView: View {
    /// One shared 25 s heartbeat. Created in `body`, the timer was rebuilt and
    /// resubscribed on every shell invalidation (device lag report, build 100).
    private static let lifecycleHeartbeat = Timer.publish(every: 25, on: .main, in: .common).autoconnect()
    let launchCommand: AppWindowLaunchCommand?

    private static let encryptedUserStorageRetryLimit = 3
    private static let encryptedUserStorageRetryDelayMilliseconds = 200

    private struct PendingExternalEmbedOpen: Equatable {
        let chatId: String
        let embedId: String
    }

    private struct SharedBrowserDestination: Identifiable {
        let id = UUID()
        let url: URL
    }

    @EnvironmentObject var authManager: AuthManager
    @EnvironmentObject var themeManager: ThemeManager
    @EnvironmentObject var pushManager: PushNotificationManager
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var appSession = AppSessionCoordinator.shared
    @StateObject private var chatStore = AppSessionCoordinator.shared.chatStore
    @StateObject private var appsStore = AppsWorkspaceStore()
    @StateObject private var workflowStore = WorkflowStore()
    @State private var workflowCompletionInFlight: (handoff: UUID, attempt: UUID)?
    @State private var workflowCompletionHandoff: WorkflowCompletionPersonalHandoff?
    @State private var workflowCompletionHandledTeamEpoch = TeamWorkspaceContext.shared.contextEpoch
    @State private var workflowCompletionRetryCount = 0
    @ObservedObject private var sidebarActivity = NativeChatActivityStore.shared
    /// The sidebar's user rows, from the client core (created at app start).
    @ObservedObject private var coreChatList = CoreChatList.shared
    @State private var pendingSpotlightIdentifier: String?
    @State private var chatProjectLocation: ChatProjectLocation?
    @State private var revealRunningChatsRequest = 0
    @State private var widgetRunningChatsOnly = false
    @State private var widgetLinkTask: Task<Void, Never>?
    @State private var widgetLinkGeneration = UUID()
    @State private var workflowWidgetRunTask: Task<Void, Never>?
    @State private var workflowWidgetRunGeneration = UUID()
    @State private var pendingHiddenWidgetChatID: String?
    @StateObject private var projectsStore = ProjectsWorkspaceStore()
    @StateObject private var tasksStore = TasksWorkspaceStore()
    @State private var taskDeepLinkRequestID: UUID?
    @State private var taskDeepLinkScope: ChatSidebarDisplayPolicy.Scope?
    @State private var taskDeepLinkTeamEpoch: UInt64?
    @State private var taskNavigationGeneration = UUID()
    @StateObject private var projectTasksStore = TasksWorkspaceStore()
    @StateObject private var teamContext = TeamWorkspaceContext.shared
    @StateObject private var nativeVoiceCalls = NativeVoiceCallRootRuntime()
    @StateObject private var wsManager = AppSessionCoordinator.shared.webSocketManager
    @StateObject private var deepLinkHandler = DeepLinkHandler()
    @StateObject private var incognitoManager = IncognitoManager()
    @StateObject private var handoffManager = HandoffManager()
    @StateObject private var authFlowState = AuthFlowState()
    @StateObject private var anonymousFreeUsage = AnonymousFreeUsageService.shared
    #if os(iOS)
    @StateObject private var phoneWatchLoginBridge = PhoneWatchLoginBridge.shared
    #endif
    @State private var syncBridge: OfflineSyncBridge?
    @State private var isOfflinePrefetching = false
    @State private var selectedChatId: String?
    @State private var pendingHistoryPresentationChatID: String?
    @State private var completedHistoryPresentations: Set<String> = []
    @State private var historyPresentationGeneration = UUID()
    @State private var selectedWorkspace: WorkspaceDestination = .chat
    @State private var workspaceMaintenanceResume: Task<Void, Never>?
    @State private var workspaceMaintenanceGeneration = UUID()
    @State private var taskComposerFocusRequestID: UUID?
    @State private var isChatsPanelOpen = false
    @State private var currentViewportWidth: CGFloat = 0
    #if DEBUG
    @State private var activeChatAnnouncementRevision = 0
    @State private var fixtureWelcomeBrowseCallbackCount = 0
    @State private var fixtureNextCallbackCount = 0
    @State private var fixtureNextCallbackSource = "nil"
    @State private var fixtureNextCallbackTarget = "nil"
    @State private var fixtureRouteCount = 0
    @State private var fixtureRouteTarget = "nil"
    @State private var fixtureRouteResult = "nil"
    @State private var fixtureSelectionChangeCount = 0
    @State private var fixtureSelectionTransition = "nil"
    @State private var fixtureCloseRequestCount = 0
    @State private var fixtureCloseRejectedCount = 0
    @State private var fixtureCloseSource = "nil"
    @State private var fixtureDraftAdoptionRequestCount = 0
    @State private var fixtureDraftAdoptionRejectedCount = 0
    @State private var fixtureDraftAdoptionAcceptedCount = 0
    #endif
    @State private var showSettings = false
    @State private var reportIssuePrefill: ReportIssuePrefill?
    @State private var messageSettingsTarget: AssistantMessageSettingsTarget?
    @State private var referralCodeRequest = 0
    @State private var showNewChat = false
    @State private var showExplore = false
    @State private var showSearch = false
    @State private var settingsShareChatId: String?
    @State private var settingsEmbedShareTarget: EmbedShareSettingsTarget?
    @State private var settingsForkContext: NativeMessageForkContext?
    @State private var settingsChatInitialTab: ChatSettingsTab = .plan
    @State private var settingsProjectID: String?
    @State private var settingsDeepLinkPath: String?
    @State private var settingsDeepLinkRequest = 0
    @State private var projectFullscreenEmbed: EmbedRecord?
    @State private var showHiddenChats = false
    @State private var hiddenChatsUnlocked = false
    @State private var showPairAuthorize = false
    @State private var pairToken: String?
    @State private var searchText = ""
    @State private var searchSelection: ChatSearchSelection?
    @State private var dailyInspirations: [DailyInspirationBanner.DailyInspiration] = []
    @State private var personalInspirations = NativeDailyInspirationStore()
    @State private var dailyInspirationContextGeneration = UUID()
    @State private var syncedNewChatSuggestions: [NewChatSuggestionsView.ChatSuggestion] = []
    @State private var accountInterestTagIds: [InterestTagId] = []
    @State private var totalChatCount = 0
    @State private var showRenameAlert = false
    @State private var renameChatId: String?
    @State private var renameChatTitle = ""
    @State private var showAuthSheet = false
    @State private var isReauthenticatingCachedSession = false
    @State private var projectPickerChatID: String?
    @State private var projectPickerScope: ChatProjectDragPayload?
    @State private var projectPickerMoves = false
    @State private var projectPickerLocation: ChatProjectLocation?
    @State private var actionChat: Chat?
    @State private var didBootstrapAuthenticatedSession = false
    @State private var authenticatedRuntimeGeneration = UUID()
    @State private var windowRuntimeID = UUID()
    @State private var workflowTemplateLink: WorkflowTemplateLink?
    @State private var sharedBrowserDestination: SharedBrowserDestination?
    @State private var sharedChatDestination: SharedBrowserDestination?
    #if os(macOS)
    @State private var isKeyChatWindow = false
    @State private var isVisibleChatWindow = false
    #endif
    @State private var didApplyLaunchCommand = false
    @State private var shellSwipeTarget: ShellSwipeTarget?
    @State private var shellDragOffset: CGFloat = 0
    @State private var visibleUserChatLimit = Self.initialUserChatLimit
    @State private var lastActiveSidebarSelection: ChatSidebarDisplayPolicy.RetainedSelection?
    @State private var syncProcessingTask: Task<Void, Never>?
    @State private var visibleMetadataKeyRetry: Task<Void, Never>?
    @State private var welcomeGridMetadataIDs: Set<String>?
    @State private var phaseDeliveryTasks: [String: (id: UUID, task: Task<Void, Never>)] = [:]
    @State private var backgroundSyncFlushTask: Task<Void, Never>?
    @State private var pendingAssistantResponseFlushTask: Task<Void, Never>?
    @State private var isBackgroundSyncFlushInProgress = false
    @State private var pendingBackgroundSyncContent = PendingSyncedContent()
    @State private var pendingTypingMetadata = TypingMetadataReplayBuffer()
    @State private var lastForegroundInteractionAt = Date.distantPast
    @State private var pendingExternalEmbedOpen: PendingExternalEmbedOpen?
    @State private var newChatFocusRequest = 0
    @State private var newChatPrefillText: String?
    @State private var newChatPrefillRequest = 0
    @State private var newChatRecordRequest = 0
    @State private var newChatCameraCaptureRequest = 0
    @State private var freshNewChatRequest = 0
    @State private var chatInputFocusRequest = 0
    @State private var chatCameraCaptureRequest = 0

    init(launchCommand: AppWindowLaunchCommand? = nil) {
        self.launchCommand = launchCommand
        NativeStartupTimings.mark(.mainShellInit)
        #if DEBUG
        NativeStartupBenchmark.mark(.mainShellInit)
        #endif
    }

    #if DEBUG
    private static let welcomeRecentOverflowUITestSeedCount = 10
    @State private var workspaceSidebarFixtureReady = false
    #endif

    /// Whether the user is currently authenticated
    private var isAuthenticated: Bool {
        authManager.state == .authenticated
    }

    private var isConnectionAuthenticationPresented: Bool {
        if case .requiresReauthentication = authManager.sessionValidationState { return true }
        return showAuthSheet
    }

    private var shouldShowAuthenticatedHeaderAffordances: Bool {
        #if DEBUG
        return isAuthenticated || ProcessInfo.processInfo.arguments.contains("--ui-test-authenticated-header")
        #else
        return isAuthenticated
        #endif
    }

    private var filteredSidebarUserChats: [Chat] {
        let projectIDs = chatProjectLocation.flatMap { location in
            projectsStore.chatNavigationProjects.first(where: { $0.id == location.projectID })?.chatIDs(in: location.folderID)
        }
        let organized = Set(projectsStore.chatNavigationProjects.flatMap { $0.contents.items.filter { $0.kind == "chat" }.map(\.targetID) })
        let runningRoots = sidebarActivity.rootIDs(chats: chatStore.chats)
        // The core's display order (due, last opened, pinned, drafts, recency); never re-sorted here.
        return coreChatList.chats.filter { chat in
            let rootEligible = ChatSidebarDisplayPolicy.isRootUserChatEligible(chat, teamID: teamContext.teamID)
            let folderEligible = !chat.isRetiredBundledIntro && !chat.isHiddenFromNormalSurfaces && !isEmptyShellChat(chat) &&
                chat.teamId == teamContext.teamID && (chat.isPinned == true || chat.isArchived != true)
            let visible = publicChatGroup(for: chat.id) == nil && (chatProjectLocation == nil ? rootEligible : folderEligible)
            let inLocation = chatProjectLocation == nil ? !organized.contains(chat.id) : projectIDs?.contains(chat.id) == true
            return visible && inLocation && !runningRoots.contains(chat.id) &&
                (searchText.isEmpty || chat.displayTitle.localizedCaseInsensitiveContains(searchText))
        }
    }

    /// Start-row source: the core's rows first (current draft, edit time and
    /// decrypted title, as the sidebar uses), then ChatStore-only rows such as
    /// bundled examples. ChatStore copies can carry stale draft and edit fields,
    /// which put the "Continue where you left off" row out of the web order.
    private var welcomeContinuationChats: [Chat] {
        let core = coreChatList.chats
        let coreIDs = Set(core.map(\.id))
        return core + chatStore.chats.filter { !coreIDs.contains($0.id) }
    }

    private var recentActiveSidebarChats: [Chat] {
        let runningRoots = sidebarActivity.rootIDs(chats: chatStore.chats)
        let history = coreChatList.chats.filter { chat in
            publicChatGroup(for: chat.id) == nil && !runningRoots.contains(chat.id) &&
                ChatSidebarDisplayPolicy.isRootUserChatEligible(chat, teamID: teamContext.teamID)
        }
        return ChatSidebarDisplayPolicy.visibleChats(sortedUserChats: history, limit: visibleUserChatLimit,
            selectedChatID: selectedChatId,
            lastActiveChatID: lastActiveSidebarSelection?.chatID(in: sidebarAccountScope) ?? authManager.currentUser?.lastOpened)
            + orderedRunningSidebarChats
    }

    private var workflowChatChoices: [WorkflowChatChoice] {
        guard isAuthenticated, let accountID = authManager.currentUser?.id,
              workflowStore.accountId == accountID,
              OfflineStore.shared.activeScopeId == OfflineStore.scopeId(userId: accountID,
                apiBaseURL: ServerProfile.current().apiBaseURL) else { return [] }
        return chatStore.sortedChats.compactMap { chat in
            guard isVisibleUserChat(chat), !IncognitoChatSession.isIncognitoChatId(chat.id),
                  let title = chat.title?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !title.isEmpty else { return nil }
            return WorkflowChatChoice(id: chat.id, title: title, category: chat.category,
                icon: chat.icon, summary: chat.chatSummary)
        }
    }

    private func isVisibleUserChat(_ chat: Chat) -> Bool {
        publicChatGroup(for: chat.id) == nil &&
            isTopLevelUserChat(chat) &&
            !isEmptyShellChat(chat) &&
            !chat.isRetiredBundledIntro && !chat.isHiddenFromNormalSurfaces
    }

    private func isEmptyShellChat(_ chat: Chat) -> Bool {
        WelcomeScreenState.isEmptyShell(chat, draftPreview: DraftService.shared.displayDraftPreviews[chat.id])
    }

    private func isTopLevelUserChat(_ chat: Chat) -> Bool {
        chat.parentId == nil && chat.isSubChat != true
    }

    private var sidebarAccountScope: ChatSidebarDisplayPolicy.Scope {
        .init(userID: authManager.currentUser?.id, serverOrigin: ServerProfile.current().apiBaseURL.absoluteString)
    }

    private var visibleSidebarUserChats: [Chat] {
        // The core's display order; only the display window is applied here.
        let sorted = filteredSidebarUserChats
        guard isAuthenticated, searchText.isEmpty, chatProjectLocation == nil else { return sorted }
        return ChatSidebarDisplayPolicy.visibleChats(sortedUserChats: sorted, limit: visibleUserChatLimit,
            selectedChatID: selectedChatId,
            lastActiveChatID: lastActiveSidebarSelection?.chatID(in: sidebarAccountScope) ?? authManager.currentUser?.lastOpened)
    }

    private var orderedRunningSidebarChats: [Chat] {
        // Running roots are resolved by the activity store; their rows are the core's.
        return sidebarActivity.orderedRootIDs(chats: chatStore.chats).compactMap { coreChatList.chat(for: $0) }.filter {
            !$0.isRetiredBundledIntro && !$0.isHiddenFromNormalSurfaces && $0.teamId == teamContext.teamID
        }
    }

    private var visibleSidebarChatIds: [String] {
        if widgetRunningChatsOnly { return widgetRunningChats.map(\.id) }
        let running = orderedRunningSidebarChats
        let userChatIds = running.map(\.id) + visibleSidebarUserChats.map(\.id)
        let publicChatIds = (chatProjectLocation == nil ? [PublicChatGroup.intro, .examples, .announcements, .legal] : [])
            .flatMap { publicChats(in: $0).map(\.id) }
        return userChatIds + publicChatIds
    }

    private var widgetRunningChatIDs: [String] {
        let coordinator = ActiveChatsCoordinator.shared
        let scope = coordinator.currentScope
        let matches = scope?.accountID == authManager.currentUser?.id && scope?.server == ServerProfile.current()
            && scope?.scope == OfflineStore.shared.scopeGeneration && scope?.teamID == teamContext.teamID
            && scope?.teamEpoch == teamContext.contextEpoch
        let ordered = matches ? coordinator.policy.orderedItems.map(\.chatID) : []
        return ordered + sidebarActivity.processingIDs.subtracting(Set(ordered)).sorted()
    }

    private var widgetRunningChats: [Chat] {
        ActiveChatsWidgetNavigationPolicy.rows(ids: widgetRunningChatIDs, chats: chatStore.chats,
            teamID: teamContext.teamID, hiddenUnlocked: hiddenChatsUnlocked)
    }

    /// Visible parents with running work for the Chats start row (web activeChatCount).
    private var startRowActiveChatIDs: Set<String> {
        var ids = sidebarActivity.rootIDs(chats: chatStore.chats).filter { id in
            guard let chat = chatStore.chat(for: id) else { return false }
            return !chat.isRetiredBundledIntro && !chat.isHiddenFromNormalSurfaces && chat.teamId == teamContext.teamID
        }
        #if DEBUG
        // Synthetic fixture: the second visible chat counts as running, so UI tests see it move first.
        if ProcessInfo.processInfo.arguments.contains("--ui-test-start-row-active-chat"),
           let chat = chatStore.chats.filter({ !$0.isRetiredBundledIntro && !$0.isHiddenFromNormalSurfaces && $0.teamId == teamContext.teamID }).dropFirst().first {
            ids.insert(chat.id)
        }
        #endif
        return ids
    }

    private var activeChatsWidgetMetadata: [String] {
        widgetRunningChatIDs.flatMap { id in
            guard let chat = chatStore.chat(for: id) else { return [id] }
            return [id, chat.title ?? "", chat.teamId ?? "", String(chat.isHiddenFromNormalSurfaces)]
        }
    }

    private var isCompactShell: Bool {
        currentViewportWidth > 0 && currentViewportWidth <= 600
    }

    private func paneMetrics(width: CGFloat) -> WorkspacePaneMetrics {
        WorkspacePaneMetrics(windowWidth: width, sidebarOpen: isChatsPanelOpen,
            settingsOpen: showSettings, embedOpen: false, embedHasChatContext: false, chatHidden: false)
    }

    private func isCompactShell(width: CGFloat) -> Bool {
        paneMetrics(width: width).sidebarOverlays
    }

    private var isUITestShellMetricsEnabled: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-test-shell-metrics")
            || ProcessInfo.processInfo.environment["UI_TEST_SHELL_METRICS"] == "1"
    }

    private var isWelcomeRecentOverflowUITestEnabled: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-recent-overflow")
            || ProcessInfo.processInfo.environment["UI_TEST_WELCOME_RECENT_OVERFLOW"] == "1"
        #else
        false
        #endif
    }

    private var isShellPerformanceUITestEnabled: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-shell-performance-fixture")
            || ProcessInfo.processInfo.environment["UI_TEST_SHELL_PERFORMANCE_FIXTURE"] == "1"
        #else
        false
        #endif
    }

    private var isChatNavigationUITestEnabled: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-authenticated-chat-navigation")
            || ProcessInfo.processInfo.environment["UI_TEST_AUTHENTICATED_CHAT_NAVIGATION"] == "1"
        #else
        false
        #endif
    }

    #if DEBUG
    private var isFixtureNavigationDiagnosticEnabled: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-test-nav-callback-diagnostics")
            && ((isChatNavigationUITestEnabled && authManager.currentUser?.id == "ui-test-chat-navigation-user")
                || (isWindowDraftUITestEnabled && authManager.currentUser?.id == "ui-test-window-drafts-user"))
    }

    private var fixtureNavigationDiagnosticSuffix: String {
        guard isFixtureNavigationDiagnosticEnabled else { return "" }
        return "; welcome-browse-callback-count=\(fixtureWelcomeBrowseCallbackCount); next-callback-count=\(fixtureNextCallbackCount); next-callback-source=\(fixtureNextCallbackSource); next-callback-target=\(fixtureNextCallbackTarget); route-count=\(fixtureRouteCount); route-target=\(fixtureRouteTarget); route-result=\(fixtureRouteResult); selection-change-count=\(fixtureSelectionChangeCount); selection-transition=\(fixtureSelectionTransition); show-new-chat=\(showNewChat); close-request-count=\(fixtureCloseRequestCount); close-rejected-count=\(fixtureCloseRejectedCount); close-source=\(fixtureCloseSource); draft-adoption-request-count=\(fixtureDraftAdoptionRequestCount); draft-adoption-rejected-count=\(fixtureDraftAdoptionRejectedCount); draft-adoption-accepted-count=\(fixtureDraftAdoptionAcceptedCount); history-presentation-pending=\(pendingHistoryPresentationChatID ?? "nil")"
    }
    #endif

    private var isWindowDraftUITestEnabled: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-window-drafts")
        #else
        false
        #endif
    }

    private func isSettingsSideBySide(width: CGFloat) -> Bool {
        !paneMetrics(width: currentViewportWidth > 0 ? currentViewportWidth : width).settingsOverlays
    }

    private var platformScreenWidth: CGFloat {
        #if os(iOS)
        UIScreen.main.bounds.width
        #elseif os(macOS)
        NSScreen.main?.visibleFrame.width ?? 390
        #endif
    }

    // Web `.active-chat-container`: border-radius: 17px.
    private let activeChatContainerRadius: CGFloat = 17
    private static let desktopChatsPanelWidth: CGFloat = 325
    private static let initialUserChatLimit = ChatSidebarDisplayPolicy.initialLimit
    private static let backgroundSyncFlushDelayNs: UInt64 = 450_000_000
    private static let backgroundSyncFlushChunkSize = 4
    private static let backgroundSyncMaxEmbedsPerChunk = 120
    private static let backgroundSyncInterChunkPauseNs: UInt64 = 40_000_000
    private static let backgroundSyncForegroundPauseNs: UInt64 = 180_000_000
    private static let foregroundInteractionGraceSeconds: TimeInterval = 2.0
    private static let workspaceTabsEnabled = true

    private enum MetadataDecryptionScope {
        case all
        case visibleOnly
        case none
    }

    private var shouldShowWorkspaceSwitcher: Bool {
        #if DEBUG
        let forcedForUITest = ProcessInfo.processInfo.arguments.contains("--ui-test-show-workspace-tabs")
        #else
        let forcedForUITest = false
        #endif
        return (isAuthenticated || forcedForUITest) && Self.workspaceTabsEnabled
    }

    private var dailyInspirationScope: NativeWorkspaceOfflineScope? {
        guard isAuthenticated, let accountID = authManager.currentUser?.id else { return nil }
        return NativeWorkspaceOfflineScope(accountID: accountID,
            server: ServerProfile.current().apiBaseURL.absoluteString, teamID: teamContext.teamID,
            accountGeneration: OfflineStore.shared.scopeGeneration, teamEpoch: teamContext.contextEpoch)
    }

    private var visibleDailyInspirations: [DailyInspirationData] {
        guard isAuthenticated else { return dailyInspirations }
        return personalInspirations.visibleItems(accountID: authManager.currentUser?.id,
            server: ServerProfile.current().apiBaseURL.absoluteString, teamID: teamContext.teamID,
            generation: OfflineStore.shared.scopeGeneration, teamEpoch: teamContext.contextEpoch)
    }

    private var currentDailyInspiration: DailyInspirationBanner.DailyInspiration? {
        visibleDailyInspirations.first
    }

    private var currentWindowTitle: String {
        if let selectedChatId,
           let chatTitle = chatStore.chat(for: selectedChatId)?.displayTitle.trimmingCharacters(in: .whitespacesAndNewlines),
           !chatTitle.isEmpty {
            return chatTitle
        }
        return selectedChatId == nil || showNewChat ? AppStrings.newChat : AppStrings.openMatesName
    }

    private enum PublicChatGroup: String {
        case intro
        case examples
        case announcements
        case legal
    }

    private let publicChatOrder: [String: Int] = [
        "example-gigantic-airplanes": 10,
        "example-artemis-ii-mission": 11,
        "example-beautiful-single-page-html": 12,
        "example-flights-berlin-bangkok": 13,
        "example-eu-chat-control-law": 14,
        "example-creativity-drawing-meetups-berlin": 15,
        "announcements-introducing-openmates-v09": 20,
        "legal-privacy": 30,
        "legal-terms": 31,
        "legal-imprint": 32
    ]

    private var shellWithLifecycleRoutes: some View {
        let content = shellWithOverlays
        .environment(\.nativeVoiceCallRuntime, nativeVoiceCalls)
        .overlay {
            NativeVoiceCallRootOverlay(runtime: nativeVoiceCalls) { chatID in
                selectedWorkspace = .chat; selectedChatId = chatID; showNewChat = false
            }
        }
        .task(id: NativeVoiceCallRootRuntime.identity(auth: authManager)) {
            await nativeVoiceCalls.configure(auth: authManager, store: chatStore, socket: wsManager,
                artifacts: { scope, callID, frame in
                    try await routeVoiceCallArtifact(scope: scope, callID: callID, frame: frame)
                })
        }
        .onReceive(syncBridge?.$isPrefetching.eraseToAnyPublisher() ?? Just(false).eraseToAnyPublisher()) {
            isOfflinePrefetching = $0
        }
        #if DEBUG
        .overlay(alignment: .topLeading) {
            if ProcessInfo.processInfo.arguments.contains("--ui-test-read-only-performance") {
                NativeReadOnlyResponsivenessProbe(accountID: authManager.currentUser?.id,
                    serverKind: ServerProfile.current().diagnosticsKind,
                    selectedChatID: selectedChatId, searchVisible: showSearch,
                    sidebarVisible: isChatsPanelOpen,
                    populatedSidebarRows: startupBenchmarkPopulatedSidebarRows)
            }
        }
        #endif
        #if DEBUG
        .overlay(alignment: .topLeading) {
            if ProcessInfo.processInfo.arguments.contains("--ui-test-expose-chat-ids") {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    Color.clear
                        .frame(width: 1, height: 1)
                        .accessibilityElement()
                        .accessibilityIdentifier("startup-sync-trace")
                        .accessibilityLabel(NativeStartupSyncTrace.shared.summary)
                }
            }
        }
        #endif
        .overlay(alignment: .topLeading) {
            Color.clear
                .frame(width: 1, height: 1)
                // A bare clear colour is not an accessibility element on macOS,
                // and macOS XCTest does not read this element's value: the
                // label carries the state as well.
                .accessibilityElement()
                .accessibilityIdentifier("chat-sync-complete")
                .accessibilityLabel(appSession.isInitialSyncComplete ? "Chat sync complete" : "Chat sync pending")
                .accessibilityValue(appSession.isInitialSyncComplete ? "true" : "false")
        }
        #if DEBUG && os(macOS)
        .overlay(alignment: .topLeading) {
            if ProcessInfo.processInfo.arguments.contains("--ui-test-authenticated-chat-navigation") {
                Color.clear
                    .frame(width: 1, height: 1)
                    .accessibilityIdentifier("shared-socket-active-chat")
                    .accessibilityLabel(appSession.debugLastAnnouncedActiveChat)
            }
        }
        #endif
        #if os(macOS)
        .onOpenURL { url in
            deepLinkHandler.handle(url: url)
        }
        #endif
        // Handoff: continue a chat from another Apple device
        .onContinueUserActivity(HandoffManager.viewChatActivityType) { activity in
            handleViewChatActivity(activity)
        }
        .onContinueUserActivity(HandoffManager.browseChatsActivityType) { _ in
            // Just bring the app to the chat list — no specific action needed
        }
        // Spotlight: open a chat from system search results
        .onContinueUserActivity(CSSearchableItemActionType) { activity in
            handleSpotlightActivity(activity)
        }
        // Global keyboard shortcuts (iPad + Mac)
        .appKeyboardShortcuts(
            onNewChat: openNewChatScreen,
            onSearch: openSearchOverlay,
            onSettings: {
                settingsForkContext = nil
                settingsEmbedShareTarget = nil
                showSettings = true
            }
        )
        .modifier(externalEventHandlers)
        .onChange(of: deepLinkHandler.pendingChatId, pendingDeepLinkChatDidChange)
        .onChange(of: deepLinkHandler.pendingActiveChatsWidgetLink) { _, _ in openPendingActiveChatsWidgetLink() }
        .onChange(of: hiddenChatsUnlocked) { _, unlocked in
            if unlocked, pendingHiddenWidgetChatID != nil { openPendingActiveChatsWidgetLink() }
        }
        .onChange(of: showHiddenChats) { _, shown in
            if !shown, pendingHiddenWidgetChatID != nil {
                pendingHiddenWidgetChatID = nil
                deepLinkHandler.pendingActiveChatsWidgetLink = nil
            }
        }
        .onChange(of: isChatsPanelOpen) { _, open in
            if !open { widgetRunningChatsOnly = false }
        }
        .onChange(of: deepLinkHandler.pendingPairToken, pendingPairTokenDidChange)
        .onChange(of: deepLinkHandler.pendingInspirationId, pendingInspirationDidChange)
        .onChange(of: deepLinkHandler.pendingMessageText) { _, text in
            guard let text else { return }
            openNewChatScreen()
            showSettings = false
            newChatPrefillText = text
            newChatPrefillRequest += 1
            deepLinkHandler.pendingMessageText = nil
        }
        .onChange(of: deepLinkHandler.pendingSettingsPath) { _, path in
            guard let path else { return }
            openSettingsDeepLink(path)
            deepLinkHandler.pendingSettingsPath = nil
        }
        return taskDeepLinks(content: content)
        .onChange(of: deepLinkHandler.pendingAppsPath) { _, path in
            guard let path else { return }
            selectWorkspace(.apps)
            appsStore.openRoute(path.isEmpty ? "apps" : "apps/" + path)
            deepLinkHandler.pendingAppsPath = nil
        }
        .onChange(of: deepLinkHandler.pendingAppId) { _, id in
            guard let id else { return }
            openSettingsDeepLink("apps/\(id)")
            deepLinkHandler.pendingAppId = nil
        }
        #if os(iOS)
        .onChange(of: phoneWatchLoginBridge.pendingRequest, phoneWatchLoginRequestDidChange)
        #endif
        .onReceive(NotificationCenter.default.publisher(for: .newChat)) { _ in
            openNewChatScreen()
        }
    }

    private func taskDeepLinks<Content: View>(content: Content) -> some View {
        content
        .onChange(of: deepLinkHandler.pendingTasksWorkspace) { _, requested in
            guard requested else { return }
            selectWorkspace(.tasks)
            deepLinkHandler.pendingTasksWorkspace = false
        }
        .onChange(of: deepLinkHandler.pendingNewTask) { _, requested in
            guard requested else { return }
            openNewTaskScreen()
            deepLinkHandler.pendingNewTask = false
        }
        .onChange(of: deepLinkHandler.pendingTaskRequest, initial: true) { _, _ in
            if deepLinkHandler.pendingTaskRequest == nil {
                tasksStore.cancelPendingTaskDetail()
                taskNavigationGeneration = UUID()
            }
            consumePendingTaskDeepLink()
        }
        .onChange(of: authManager.state) { _, _ in consumePendingTaskDeepLink() }
        .onChange(of: sidebarAccountScope) { _, _ in consumePendingTaskDeepLink() }
        .onChange(of: teamContext.contextEpoch) { _, _ in consumePendingTaskDeepLink() }
        .onChange(of: teamContext.isLoading) { _, _ in consumePendingTaskDeepLink(); consumePendingSpotlight() }
        .onChange(of: didBootstrapAuthenticatedSession) { _, _ in consumePendingTaskDeepLink() }
        .onChange(of: tasksStore.presentedTaskID) { _, _ in finishPendingTaskDeepLink() }
    }

    private var shellWithLifecycle: some View {
        shellWithLifecycleRoutes
        .onReceive(NotificationCenter.default.publisher(for: .settingsComposerHandoffRequested)) { _ in
            selectedWorkspace = .chat
            showSettings = false
            if showNewChat || selectedChatId == nil {
                showNewChat = true
                newChatFocusRequest += 1
            } else {
                chatInputFocusRequest += 1
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .toggleIncognito)) { _ in
            incognitoManager.toggle()
            IncognitoSettingsSession.shared.isEnabled = incognitoManager.isEnabled
            ToastManager.shared.show(
                incognitoManager.isEnabled ? AppStrings.incognitoModeOn : AppStrings.incognitoModeOff,
                type: .info
            )
        }
        .onReceive(NotificationCenter.default.publisher(for: .settingsIncognitoModeRequested)) { notification in
            guard let action = notification.object as? SettingsIncognitoAction else { return }
            switch action {
            case .activate:
                IncognitoSettingsSession.shared.isEnabled = true
                if !isAuthenticated,
                   ProcessInfo.processInfo.arguments.contains("--ui-test-account-settings-fixture") {
                    let chatId = makeTransientChat(isIncognito: true)
                    selectedWorkspace = .chat
                    selectedChatId = chatId
                    showNewChat = false
                    incognitoManager.isEnabled = true
                } else {
                    openIncognitoAskChat()
                }
                ToastManager.shared.show(AppStrings.incognitoModeOn, type: .info)
            case .deactivate:
                incognitoManager.isEnabled = false
                incognitoManager.clear()
                IncognitoSettingsSession.shared.isEnabled = false
                let incognitoChatIDs = chatStore.chats
                    .map(\.id)
                    .filter(IncognitoChatSession.isIncognitoChatId)
                chatStore.performWithoutPersistence {
                    incognitoChatIDs.forEach(chatStore.removeChat)
                }
                if let selectedChatId, IncognitoChatSession.isIncognitoChatId(selectedChatId) {
                    openNewChatScreen()
                }
                ToastManager.shared.show(AppStrings.incognitoModeOff, type: .info)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .openAuth)) { _ in
            showAuthSheet = true
        }
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: .handoffChatReceived)) { notification in
            if let chatId = notification.userInfo?["chatId"] as? String {
                if let embedId = notification.userInfo?["embedId"] as? String {
                    pendingExternalEmbedOpen = PendingExternalEmbedOpen(chatId: chatId, embedId: embedId)
                }
                selectedChatId = chatId
                showNewChat = false
            }
        }
        #endif
        .task { await startShellLifecycle() }
        .onDisappear(perform: stopShellLifecycle)
    }

    private func startShellLifecycle() async {
        if isAuthenticated { registerRuntimeWindow() }
        #if os(iOS)
        phoneWatchLoginBridge.start(isAuthenticated: { authManager.state == .authenticated })
        #endif
        await runStartupTask()
        if let fixture = workflowUITestFixture {
            selectedWorkspace = .workflows
            isChatsPanelOpen = fixture == "sidebar"
            workflowStore.showFixture(fixture)
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-test-apps-workspace") {
            selectedWorkspace = .apps
            await appsStore.load()
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-test-workspace-sidebar-fixture") {
            tasksStore.installPreview()
            projectsStore.installPreview(variant: "landing")
            workflowStore.showFixture("home")
            workspaceSidebarFixtureReady = true
        }
        #endif
    }

    private func stopShellLifecycle() {
        nativeVoiceCalls.revokeOwner()
        visibleMetadataKeyRetry?.cancel()
        widgetLinkTask?.cancel()
        workflowWidgetRunTask?.cancel()
        workspaceMaintenanceResume?.cancel()
        ProjectWorkspaceReviewRuntime.shared.deactivate(ownerID: windowRuntimeID)
        appSession.unregisterWindow(windowRuntimeID)
        #if os(macOS)
        scheduleMacWindowVisibilityPublication()
        #endif
    }

    private func registerRuntimeWindow() {
        appSession.registerWindow(windowRuntimeID)
        #if os(macOS)
        appSession.updateWindowVisibility(windowRuntimeID, isVisible: isVisibleChatWindow, isKey: isKeyChatWindow)
        #endif
    }

    private var shellWithReportEvents: some View {
        shellWithLifecycle
        .environment(\.embedReportIssueAction, EmbedReportIssueAction(open: { prefill in
            openReportIssue(prefill: prefill)
        }))
        .onDeviceShakeToReportIssue {
            openReportIssue(prefill: .deviceShake())
        }
    }

    private var shellWithChatTransportEvents: some View {
        shellWithReportEvents
        .onReceive(NotificationCenter.default.publisher(for: .wsMessageReceived)) { notification in
            handleChatUpdate(notification)
        }
        .onReceive(NotificationCenter.default.publisher(for: .wsEmbedUpdate)) { notification in
            handleEmbedUpdate(notification)
        }
        .onReceive(NotificationCenter.default.publisher(for: .wsSyncEvent)) { notification in
            handleSyncEvent(notification)
        }
        .onReceive(NotificationCenter.default.publisher(for: .chatKeyMaterialAvailable)) { notification in
            guard notification.userInfo?["accountScope"] as? UUID == OfflineStore.shared.scopeGeneration else { return }
            retryVisibleMetadataAfterKeyArrival()
            Task { await wsManager.retryPendingCompressionCheckpoints() }
        }
    }

    private var shellWithTransportEvents: some View {
        shellWithChatTransportEvents
        .onReceive(NotificationCenter.default.publisher(for: .wsHistoryRequested)) { notification in
            handleHistoryRequest(notification)
        }
        .onReceive(NotificationCenter.default.publisher(for: .pendingDeferredSendRequested)) { notification in
            handlePendingDeferredSend(notification)
        }
        .onReceive(NotificationCenter.default.publisher(for: .wsForceLogout)) { notification in
            let reason = notification.userInfo?["reason"] as? String ?? "session_revoked"
            Task {
                await authManager.signOut(reason: reason)
            }
        }
        .onChange(of: authManager.currentUser?.lastOpened) { _, _ in
            Task { await decryptVisibleChatMetadata(reason: "resumeSelection") }
        }
    }

    private var shellWithActivityEvents: some View {
        shellWithTransportEvents
        .task(id: "inspirations|\(dailyInspirationContextGeneration)|\(memoryActivityRuntimeIdentity)|\(authManager.hasNetworkAuthority)|\(didBootstrapAuthenticatedSession)|\(scenePhase)") {
            guard isAuthenticated, let accountID = authManager.currentUser?.id else {
                personalInspirations.reset(); return
            }
            guard scenePhase == .active else { return }
            do {
                let captured = NativeWorkspaceOfflineScope(accountID: accountID,
                    server: ServerProfile.current().apiBaseURL.absoluteString, teamID: teamContext.teamID,
                    accountGeneration: OfflineStore.shared.scopeGeneration, teamEpoch: teamContext.contextEpoch)
                try? await personalInspirations.restore(scope: captured)
                guard !Task.isCancelled else { return }
                if authManager.hasNetworkAuthority { try? await personalInspirations.refresh() }
                // One daily boundary wake while foreground; cancellation on
                // scene/scope change cancels the sleep. This is not a retry loop.
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(max(1, personalInspirations.nextBoundary.timeIntervalSinceNow)))
                    personalInspirations.invalidateExpired()
                    if authManager.hasNetworkAuthority {
                        try? await personalInspirations.refresh()
                        guard !Task.isCancelled else { return }
                        await syncInspirationToWidget()
                    }
                }
            } catch {
                // A transient refresh failure preserves the decrypted local set.
                // No auth repair or extra retry loop is started by this surface.
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .wsSyncEvent)) { notification in
            guard let type = notification.userInfo?["type"] as? String,
                  NativeDailyInspirationStore.eventTypes.contains(type),
                  isAuthenticated, let accountID = authManager.currentUser?.id,
                  let event = ChatCompressionNotificationReceipt(notification),
                  event.transportGeneration == wsManager.transportGeneration,
                  event.matches(scope: OfflineStore.shared.scopeGeneration,
                      transport: wsManager.transportGeneration) else { return }
            let expectedTransport = wsManager.transportGeneration
            let expectedScope = OfflineStore.shared.scopeGeneration
            let captured = NativeWorkspaceOfflineScope(accountID: accountID,
                server: ServerProfile.current().apiBaseURL.absoluteString, teamID: teamContext.teamID,
                accountGeneration: expectedScope, teamEpoch: teamContext.contextEpoch)
            Task {
                guard let decoded = try? await event.fields(),
                      wsManager.transportGeneration == expectedTransport,
                      OfflineStore.shared.scopeGeneration == expectedScope else { return }
                try? await personalInspirations.ingest(fields: decoded.fields, type: type, scope: captured)
            }
        }
        .task(id: "\(memoryActivityRuntimeIdentity)|\(wsManager.connectionState)|\(scenePhase)") {
            sidebarActivity.configure(accountID: isAuthenticated ? authManager.currentUser?.id : nil,
                scope: OfflineStore.shared.scopeGeneration, server: ServerProfile.current(), teamID: teamContext.teamID, teamEpoch: teamContext.contextEpoch)
            if scenePhase == .active && isAuthenticated && authManager.hasNetworkAuthority {
                await sidebarActivity.refresh()
                if let accountID = authManager.currentUser?.id {
                    await projectsStore.refreshChatNavigation(accountID: accountID, teamID: teamContext.teamID)
                }
            }
        }
        .task(id: memoryActivityRuntimeIdentity) {
            configureMemoryActivities()
            if scenePhase == .active {
                WelcomeContinueService.shared.becameActive()
                await UpcomingMemoryLiveActivityBridge.shared.foreground()
            }
        }
        .onChange(of: authManager.currentUser?.pushNotificationEnabled) { _, _ in
            configureMemoryActivities()
        }
        .onChange(of: authManager.state, authStateDidChange)
        .onChange(of: sidebarAccountScope, sidebarAccountScopeDidChange)
        .onChange(of: projectsStore.projects.map { "\($0.id)|\($0.name)" }) { _, _ in
            if let accountID = authManager.currentUser?.id, projectsStore.loadedAccountID == accountID {
                ControlProjectsBridge.publish(projectsStore.projects, accountID: accountID, teamID: teamContext.teamID)
            }
        }
        .onChange(of: projectsStore.chatNavigationProjects.map(\.id)) { _, ids in
            if let location = chatProjectLocation, !ids.contains(location.projectID) { chatProjectLocation = nil }
        }
        .onChange(of: sidebarActivity.processingIDs) { _, ids in
            Task { await hydrateProjectChats(Array(ids.union(sidebarActivity.rootIDs(chats: chatStore.chats)))) }
        }
        .onChange(of: sidebarActivity.ancestry) { _, _ in
            Task { await hydrateProjectChats(Array(sidebarActivity.rootIDs(chats: chatStore.chats))) }
        }
        .onChange(of: chatStore.metadataReadRevision) { _, _ in ActiveChatsWidgetBridge.shared.metadataChanged() }
        .onChange(of: activeChatsWidgetMetadata) { _, _ in ActiveChatsWidgetBridge.shared.metadataChanged() }
    }

    private var shellWithWorkspaceEvents: some View {
        shellWithActivityEvents
        .onChange(of: selectedWorkspace) { _, workspace in
            if workspace != .chat { UnreadMessagesStore.shared.setActiveChat(nil) }
            foregroundWorkspaceDidNavigate()
        }
        .onChange(of: workflowStore.selectedWorkflow?.id) { _, _ in foregroundWorkspaceDidNavigate() }
        .onChange(of: projectsStore.selectedProjectID) { _, _ in foregroundWorkspaceDidNavigate() }
        .onChange(of: tasksStore.selectedTaskID) { _, _ in foregroundWorkspaceDidNavigate() }
        .onReceive(NotificationCenter.default.publisher(for: TeamWorkspaceOfflineRetention.chatMetadataChanged)) { event in
            guard isAuthenticated, event.userInfo?["accountID"] as? String == authManager.currentUser?.id,
                  event.userInfo?["scope"] as? UUID == OfflineStore.shared.scopeGeneration,
                  event.userInfo?["server"] as? ServerProfile == ServerProfile.current() else { return }
            let readable = Set(teamContext.teams.filter(\.canRead).map(\.id))
            let teamID = event.userInfo?["teamID"] as? String
            if let teamID, !readable.contains(teamID) { return }
            let cached = ChatSearchContextPolicy.eligible(
                OfflineStore.shared.loadRecentChats(teamID: teamID), readableTeamIDs: readable)
            let missing = ChatSearchMetadata.missingCachedChats(cached, loaded: chatStore.chats)
            if !missing.isEmpty { chatStore.performWithoutPersistence { chatStore.upsertChats(missing) } }
            scheduleGlobalSpotlight(reason: "allContextMetadata")
            consumePendingSpotlight()
        }
        .onChange(of: teamContext.rosterEpoch) { _, _ in scheduleGlobalSpotlight(reason: "membership"); consumePendingSpotlight() }
        .onChange(of: teamContext.contextEpoch) { _, _ in
            nativeVoiceCalls.revokeOwner()
            NativePersonalPrivacyRuntime.shared.invalidate()
            invalidateDailyInspirationContext()
            UnreadMessagesStore.shared.setActiveTeam(teamContext.teamID)
            PendingProjectFocusStore.shared.reset()
            NativeProjectAuthoringClient.shared.reset()
            HighlightsManager.shared.reset()
            widgetRunningChatsOnly = false
            projectFullscreenEmbed = nil
            workflowStore.invalidateTransientContext()
            projectsStore.reset(accountId: authManager.currentUser?.id)
            chatProjectLocation = nil
            projectPickerChatID = nil
            projectPickerScope = nil
            tasksStore.reset(accountID: authManager.currentUser?.id)
            projectTasksStore.reset(accountID: authManager.currentUser?.id)
            appsStore.reset(accountId: authManager.currentUser?.id)
            NativeWorkspaceOfflineRuntime.pauseMaintenance()
            TeamWorkspaceOfflineRetention.pause()
            configureMemoryActivities()
            maintainOfflineWorkspaces()
            // Finish synchronous Team invalidation before a completion captures Personal scope.
            workflowCompletionHandledTeamEpoch = teamContext.contextEpoch
            openPendingWorkflowCompletion()
            let context = teamContext.snapshot
            let offlineScope = OfflineStore.shared.scopeGeneration
            let server = ServerProfile.current()
            // Capture event ownership before any await: a successful route may clear its handoff meanwhile.
            let refresh = WorkflowCompletionContextRefresh(completionOwnedEvent:
                canOpenWorkflowCompletion && workflowCompletionHandoff?.ownsRouting == true)
            let contextIsCurrent: @MainActor @Sendable () -> Bool = {
                teamContext.isCurrent(context) && OfflineStore.shared.scopeGeneration == offlineScope &&
                    ServerProfile.current() == server && authManager.currentUser?.id == context.accountID
            }
            Task {
                await refresh.run(isCurrent: contextIsCurrent, configureHighlights: {
                    let scope = await MessageHighlightRuntimeScope.capture(scope: offlineScope,
                        server: server, team: context)
                    guard contextIsCurrent() else { return }
                    await HighlightsManager.shared.configure(scope)
                }, loadWorkspace: { await loadSelectedWorkspace() })
            }
        }
    }

    var body: some View {
        shellWithWorkspaceEvents
        .task(id: "\(deepLinkHandler.pendingControlProject?.identifier ?? "")|\(deepLinkHandler.pendingProjectsWorkspace)|\(memoryActivityRuntimeIdentity)") {
            await openPendingControlProject()
        }
        .onChange(of: deepLinkHandler.pendingWorkflowTemplate) { _, _ in
            openPendingWorkflowTemplate()
        }
        .onChange(of: deepLinkHandler.pendingWorkflowWidgetRun) { _, _ in
            openPendingWorkflowWidgetRun()
        }
        .onChange(of: deepLinkHandler.pendingProjectID) { _, id in
            guard let id, isAuthenticated else { return }
            let filePath = deepLinkHandler.pendingProjectFilePath
            deepLinkHandler.pendingProjectFilePath = nil
            openWorkspaceProject(id, filePath: filePath); deepLinkHandler.pendingProjectID = nil
        }
        .onChange(of: deepLinkHandler.pendingWorkflowID) { _, id in
            guard let id, isAuthenticated else { return }
            openWorkspaceWorkflow(id); deepLinkHandler.pendingWorkflowID = nil
        }
        .onChange(of: deepLinkHandler.pendingWorkflowCompletion) { old, new in
            if let new, old != new { workflowCompletionRetryCount = 0 }
            openPendingWorkflowCompletion()
        }
        .onChange(of: pushManager.pendingWorkflowCompletion) { old, new in
            if let new, old != new { workflowCompletionRetryCount = 0 }
            openPendingWorkflowCompletion()
        }
        .onChange(of: teamContext.isLoading) { _, _ in openPendingWorkflowCompletion() }
        .onChange(of: teamContext.hasRestoredInitialSelection) { _, _ in openPendingWorkflowCompletion() }
        .onChange(of: deepLinkHandler.pendingWorkflowsWorkspace) { _, requested in
            guard requested else { return }
            selectWorkspace(.workflows)
            deepLinkHandler.pendingWorkflowsWorkspace = false
        }
        .onChange(of: deepLinkHandler.pendingShortLinkError) { _, failed in
            if failed {
                ToastManager.shared.show(AppStrings.error, type: .error)
                deepLinkHandler.pendingShortLinkError = false
            }
        }
        .onChange(of: deepLinkHandler.pendingSharedBrowserURL) { _, url in
            if let url {
                sharedBrowserDestination = .init(url: url)
                deepLinkHandler.pendingSharedBrowserURL = nil
            }
        }
        .onChange(of: deepLinkHandler.pendingSharedChatURL, pendingSharedChatDidChange)
        // Startup validation can finish before this retained account surface
        // mounts. Reconcile its current authority as well as later transitions.
        .onChange(of: authManager.sessionValidationState, initial: true, sessionValidationDidChange)
        .onChange(of: authManager.networkAuthority, networkAuthorityDidChange)
        .onChange(of: pushManager.pendingChatId, pendingPushChatDidChange)
        .onChange(of: pushManager.replyQueueRevision) { _, _ in
            Task { await flushQueuedNotificationReplies() }
        }
        .onChange(of: selectedChatId, selectedChatDidChange)
        .onChange(of: showNewChat, showNewChatDidChange)
        .onChange(of: showSettings, showSettingsDidChange)
        .onReceive(OfflineAIModelPackPresentation.shared.settingsRequests) { _ in
            openSettingsDeepLink("ai/localmodels")
        }
        .onChange(of: scenePhase, scenePhaseDidChange)
        .onChange(of: wsManager.connectionState, websocketConnectionStateDidChange)
        .onReceive(Self.lifecycleHeartbeat) { _ in
            guard isAuthenticated, didBootstrapAuthenticatedSession,
                  wsManager.connectionState == .connected else { return }
            #if os(macOS)
            guard NativeClientLifecyclePolicy.isMacForeground(scenePhase, appIsActive: NSApp.isActive),
                  isKeyChatWindow else { return }
            #else
            guard NativeClientLifecyclePolicy.isCompletionCapable(scenePhase) else { return }
            #endif
            sendNativeClientForegroundAndActiveChat()
        }
    }

    private var shellWithOverlays: some View {
        shellWithProductOverlays
        .overlay { sharedChatRecipientOverlay }
        .overlay(alignment: .top) {
            topStatusOverlay
                .allowsHitTesting(false)
        }
        .sheet(item: $sharedBrowserDestination) { destination in
            sharedBrowserContent(destination)
        }
    }

    private func pendingSharedChatDidChange(_ oldURL: URL?, _ newURL: URL?) {
        guard let newURL else { return }
        sharedChatDestination = SharedBrowserDestination(url: newURL)
        deepLinkHandler.pendingSharedChatURL = nil
    }

    private var shellWithProductOverlays: some View {
        rootShell
        .overlay { projectEmbedOverlay }
        #if os(macOS)
        .background {
            MacWindowTitleUpdater(title: currentWindowTitle) { isKey, isVisible in
                macWindowVisibilityDidChange(isKey: isKey, isVisible: isVisible)
            }
                .frame(width: 0, height: 0)
        }
        #endif
        .overlay {
            ToastOverlay()
        }
        .overlay { chatProjectPicker }
        .overlay {
            if let actionChat {
                chatActionsOverlay(for: actionChat)
            }
        }
        .overlay {
            appOverlays
        }
    }

    private func sharedBrowserContent(_ destination: SharedBrowserDestination) -> some View {
        VStack(spacing: 0) {
            #if os(macOS)
            HStack {
                Spacer()
                OMIconButton(icon: "close", label: AppStrings.close, size: 32) {
                    sharedBrowserDestination = nil
                }
            }
            .padding(.spacing3)
            #endif
            SharedLinkBrowserView(url: destination.url)
        }
        #if os(macOS)
        .frame(minWidth: 640, idealWidth: 1000, minHeight: 480, idealHeight: 750)
        #endif
    }

    @ViewBuilder
    private var sharedChatRecipientOverlay: some View {
        if let destination = sharedChatDestination {
            SharedChatRecipientView(url: destination.url, onClose: { sharedChatDestination = nil })
                .id(destination.id)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.grey0)
                .accessibilityIdentifier("shared-chat-recipient-overlay")
        }
    }

    private var externalEventHandlers: MainAppExternalEventModifier {
        MainAppExternalEventModifier(
            deepLinkHandler: deepLinkHandler,
            onDeepLink: { url in
                deepLinkHandler.handle(url: url)
            },
            onQuickAction: { action in
                handleQuickAction(action)
                AppQuickActionCenter.shared.clearPendingAction(action)
            },
            onNewChatDeepLink: {
                openNewChatScreen()
                deepLinkHandler.pendingNewChat = false
            },
            onSearchDeepLink: {
                openSearchOverlay()
                deepLinkHandler.pendingSearch = false
            }
        )
    }

    private func pendingDeepLinkChatDidChange(_ oldValue: String?, _ chatId: String?) {
        if let chatId {
            if let embedId = deepLinkHandler.pendingEmbedId {
                pendingExternalEmbedOpen = PendingExternalEmbedOpen(chatId: chatId, embedId: embedId)
            }
            openWorkspaceChat(chatId)
            deepLinkHandler.clearPending()
        }
    }

    private func openPendingActiveChatsWidgetLink() {
        guard let route = deepLinkHandler.pendingActiveChatsWidgetLink else { return }
        guard authManager.state != .initializing else { return }
        guard isAuthenticated, didBootstrapAuthenticatedSession,
              let accountID = authManager.currentUser?.id else {
            if authManager.state == .unauthenticated { deepLinkHandler.pendingActiveChatsWidgetLink = nil }
            return
        }
        widgetLinkTask?.cancel()
        let operation = UUID()
        widgetLinkGeneration = operation
        let server = ServerProfile.current(), runtime = OfflineStore.shared.scopeGeneration
        guard route.belongsTo(accountID: accountID, apiBaseURL: server.apiBaseURL, teamID: route.teamID) else {
            pendingHiddenWidgetChatID = nil
            deepLinkHandler.pendingActiveChatsWidgetLink = nil
            return
        }
        widgetLinkTask = Task { @MainActor in
            // Membership and Team keys come from the existing account-fenced
            // service, never from the URL or a saved widget title.
            // Personal cached chats can open offline. Team routes still refresh
            // membership and keys before accepting a widget destination.
            if route.teamID != nil { await teamContext.load(accountID: accountID) }
            guard !Task.isCancelled, widgetLinkGeneration == operation,
                  deepLinkHandler.pendingActiveChatsWidgetLink == route,
                  isAuthenticated, authManager.currentUser?.id == accountID,
                  ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime else { return }
            guard (route.teamID == nil || teamContext.error == nil),
                  ActiveChatsWidgetNavigationPolicy.accepts(route, accountID: accountID, server: server,
                    readableTeamIDs: Set(teamContext.teams.filter(\.canRead).map(\.id))) else {
                deepLinkHandler.pendingActiveChatsWidgetLink = nil
                return
            }
            if teamContext.teamID != route.teamID { await teamContext.selectTeam(route.teamID) }
            let team = teamContext.snapshot
            guard !Task.isCancelled, widgetLinkGeneration == operation,
                  deepLinkHandler.pendingActiveChatsWidgetLink == route,
                  isAuthenticated, authManager.currentUser?.id == accountID,
                  ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime,
                  teamContext.isCurrent(team), team.teamID == route.teamID,
                  (route.teamID == nil || teamContext.error == nil) else { return }
            configureMemoryActivities()
            sidebarActivity.configure(accountID: accountID, scope: runtime, server: server,
                teamID: team.teamID, teamEpoch: team.epoch)
            switch route.destination {
            case .chat(let id):
                await hydrateProjectChat(id)
                guard !Task.isCancelled, widgetLinkGeneration == operation,
                      deepLinkHandler.pendingActiveChatsWidgetLink == route,
                      isAuthenticated, authManager.currentUser?.id == accountID,
                      ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime,
                      teamContext.isCurrent(team), let chat = chatStore.chat(for: id), chat.teamId == team.teamID else { return }
                if !ActiveChatsWidgetNavigationPolicy.canOpen(chat, teamID: team.teamID, hiddenUnlocked: hiddenChatsUnlocked) {
                    pendingHiddenWidgetChatID = id
                    showHiddenChats = true
                    return
                }
                pendingHiddenWidgetChatID = nil
                deepLinkHandler.pendingActiveChatsWidgetLink = nil
                showHiddenChats = false
                showSettings = false
                openWorkspaceChat(id)
            case .all:
                await sidebarActivity.refresh()
                guard !Task.isCancelled, widgetLinkGeneration == operation,
                      deepLinkHandler.pendingActiveChatsWidgetLink == route,
                      isAuthenticated, authManager.currentUser?.id == accountID,
                      ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime,
                      teamContext.isCurrent(team) else { return }
                await hydrateProjectChats(widgetRunningChatIDs)
                guard !Task.isCancelled, widgetLinkGeneration == operation,
                      deepLinkHandler.pendingActiveChatsWidgetLink == route,
                      isAuthenticated, authManager.currentUser?.id == accountID,
                      ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime,
                      teamContext.isCurrent(team) else { return }
                pendingHiddenWidgetChatID = nil
                deepLinkHandler.pendingActiveChatsWidgetLink = nil
                selectedWorkspace = .chat
                selectedChatId = nil
                showNewChat = false
                showSettings = false
                showSearch = false
                showExplore = false
                searchText = ""
                searchSelection = nil
                chatProjectLocation = nil
                widgetRunningChatsOnly = true
                isChatsPanelOpen = true
                revealRunningChatsRequest &+= 1
            }
        }
    }

    private func pendingPairTokenDidChange(_ oldValue: String?, _ token: String?) {
        if let token {
            pairToken = token
            showPairAuthorize = true
            deepLinkHandler.pendingPairToken = nil
        }
    }

    #if os(iOS)
    private func phoneWatchLoginRequestDidChange(_ oldValue: WatchPairLoginRequest?, _ request: WatchPairLoginRequest?) {
        guard request != nil else { return }
        openSettingsDeepLink("account/security/sessions")
    }
    #endif

    private func pendingInspirationDidChange(_ oldValue: String?, _ inspirationId: String?) {
        if inspirationId != nil {
            selectedChatId = nil
            showNewChat = true
            deepLinkHandler.pendingInspirationId = nil
        }
    }

    @Environment(\.accessibilityReduceMotion) private var workspaceReduceMotion
    /// Reported directly by the welcome composer (its only owner) instead of a
    /// preference reduced through the launch hierarchy (launch hang 09C1EC35).
    @State private var welcomeComposerKeyboardEligible = false
    #if os(iOS)
    @Environment(\.verticalSizeClass) private var workspaceVerticalSizeClass
    @State private var workspaceSoftwareKeyboardVisible = false

    private var collapsesHeaderForKeyboard: Bool {
        MessageComposerMetric.compactKeyboardLayout(
            isPhone: UIDevice.current.userInterfaceIdiom == .phone,
            compactHeight: workspaceVerticalSizeClass == .compact,
            keyboardVisible: workspaceSoftwareKeyboardVisible) && welcomeComposerKeyboardEligible
            && (showNewChat || selectedChatId == nil)
    }

    private func updateWorkspaceKeyboardVisibility(_ notification: Notification) {
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
              let window = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?
                .windows.first(where: \.isKeyWindow) else { return }
        let keyboard = window.convert(frame, from: nil)
        let visible = window.bounds.intersection(keyboard).height > 0
        if workspaceSoftwareKeyboardVisible != visible { workspaceSoftwareKeyboardVisible = visible }
    }
    #else
    private var collapsesHeaderForKeyboard: Bool { false }
    #endif

    /// The inputs of the keyboard collapse, as the header's accessibility value,
    /// so UI tests can tell which input kept the header (counts and flags only).
    private var headerKeyboardStateValue: String {
        #if os(iOS)
        "keyboard=\(workspaceSoftwareKeyboardVisible) eligible=\(welcomeComposerKeyboardEligible) "
            + "compactHeight=\(workspaceVerticalSizeClass == .compact) welcome=\(showNewChat || selectedChatId == nil)"
        #else
        ""
        #endif
    }
    @State private var workspaceWindowFrame: CGRect = .zero
    #if DEBUG
    @State private var workspaceContentFrame: CGRect = .zero
    #endif

    private var rootShell: some View {
        GeometryReader { geo in
            let viewportWidth = geo.size.width
            let compactShell = isCompactShell(width: viewportWidth)
            let compactPanelWidth = viewportWidth
            let paneDragOffsets = MainAppLayoutParity.paneDragOffsets(
                target: shellSwipeTarget,
                dragOffset: shellDragOffset
            )
            let chatsPanelOffset = compactShell
                ? (isChatsPanelOpen
                    ? max(0, compactPanelWidth + paneDragOffsets.chats)
                    : max(0, paneDragOffsets.chats))
                : 0

            WorkspaceSidebarLayout(
                width: viewportWidth,
                isOpen: isChatsPanelOpen,
                dragOffset: paneDragOffsets.chats
            ) {
                chatsPanel
            } content: {
                activeAppChrome(viewportWidth: regularMainWidth(for: viewportWidth))
                    .frame(maxHeight: .infinity)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .contentShape(Rectangle())
            .simultaneousGesture(shellSwipeGesture(viewportSize: geo.size))
            .animation(workspaceReduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.3), value: isChatsPanelOpen)
            .overlay(alignment: .bottomLeading) {
                shellMetricsProbe(viewportWidth: viewportWidth, compactPanelWidth: compactPanelWidth)
            }
            .overlay(alignment: .bottomTrailing) {
                chatNavigationUITestProbe
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { workspaceWindowFrame = $0 }
            .onChange(of: isChatsPanelOpen) { _, opened in
                if opened && viewportWidth <= 600 { showSettings = false }
            }
            .onAppear {
                currentViewportWidth = viewportWidth
            }
            .onChange(of: viewportWidth) { _, newWidth in
                currentViewportWidth = newWidth
            }
        }
        #if os(iOS)
        // The iPad surface already supplies its web 20-point bottom inset.
        // Adding the container's home-indicator inset made it wider than the
        // side gutters. Retain keyboard avoidance and the top/status inset.
        .ignoresSafeArea(.container, edges: UIDevice.current.userInterfaceIdiom == .pad ? .bottom : [])
        #endif
        .background(Color.grey0)
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification), perform: updateWorkspaceKeyboardVisibility)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification), perform: updateWorkspaceKeyboardVisibility)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            if workspaceSoftwareKeyboardVisible { workspaceSoftwareKeyboardVisible = false }
        }
        #endif
        #if DEBUG
        .overlay(alignment: .bottomLeading) {
            if ProcessInfo.processInfo.arguments.contains("--ui-test-app-link-fixture") {
                HStack(spacing: .spacing4) {
                    Link(AppStrings.settings,
                         destination: uiTestSettingsLinkURL)
                        .accessibilityIdentifier("ui-test-settings-link")
                    Link(AppStrings.chat,
                         destination: URL(string: "\(ServerProfile.current().webBaseURL.absoluteString)#message=Synthetic%20linked%20draft")!)
                        .accessibilityIdentifier("ui-test-message-link")
                }
                .buttonStyle(.plain)
                .padding(.spacing4)
                .background(Color.grey0)
            }
        }
        .overlay(alignment: .topLeading) {
            if ProcessInfo.processInfo.arguments.contains("--ui-test-focus-phase-probe") {
                DevFocusPhaseStateProbe(chatID: selectedChatId,
                    ciphertext: selectedChatId.flatMap { chatStore.chat(for: $0)?.encryptedFocusPhaseState })
            }
        }
        #endif
    }

    #if DEBUG
    // Public settings paths exercise the normal link router and its auth guards.
    // Keep the original language destination when no test override is supplied.
    private var uiTestSettingsLinkURL: URL {
        let path = SettingsDeepLinkRoute(
            ProcessInfo.processInfo.environment["UI_TEST_SETTINGS_LINK_PATH"] ?? "interface/language"
        ).path
        var components = URLComponents(url: ServerProfile.current().webBaseURL, resolvingAgainstBaseURL: false)!
        components.fragment = path.isEmpty ? "settings" : "settings/\(path)"
        return components.url!
    }
    #endif

    @ViewBuilder
    private var chatNavigationUITestProbe: some View {
        #if DEBUG
        if isChatNavigationUITestEnabled || (isWindowDraftUITestEnabled && isFixtureNavigationDiagnosticEnabled) {
            VStack(alignment: .trailing, spacing: 2) {
                if ProcessInfo.processInfo.arguments.contains("--ui-test-workspace-search") {
                    // Exercise the global keyboard/quick-action Search callback
                    // without driving SpringBoard shortcuts from this fixture.
                    Button("Search", action: openSearchOverlay)
                        .accessibilityIdentifier("workspace-search-ui-test")
                }
                if ProcessInfo.processInfo.arguments.contains("--ui-test-encrypted-welcome-grid") {
                    let records = chatStore.chats.filter { $0.id.hasPrefix("ui-test-grid-") }
                    let hydrated = records.filter { !WelcomeScreenState.needsMetadataDecryption($0) }.map(\.id).sorted().joined(separator: ",")
                    let preserved = records.allSatisfy {
                        $0.messagesV == 2 && $0.titleV == 3 && $0.metadataV == 7
                            && $0.encryptedTitle != nil && $0.encryptedCategory != nil
                            && $0.encryptedIcon != nil && $0.encryptedChatSummary != nil
                    }
                    Text("hydrated=\(hydrated);records=\(records.count);preserved=\(preserved)")
                        .font(.omMicro).lineLimit(1)
                        .accessibilityIdentifier("welcome-grid-fixture-metadata")
                }
            let navigationLabel = "chat-navigation-order=\(visibleSidebarChatIds.joined(separator: ",")); selected-chat-id=\(selectedChatId ?? "nil"); selected-workspace=\(selectedWorkspace.rawValue); active-chat-id=\(appSession.debugLastAnnouncedActiveChat); active-chat-revision=\(activeChatAnnouncementRevision)\(fixtureNavigationDiagnosticSuffix)"
            Text(navigationLabel)
                .font(.omMicro)
                .foregroundStyle(Color.fontTertiary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.horizontal, .spacing5)
                .padding(.vertical, .spacing1)
                .background(Color.grey0.opacity(0.86))
                .accessibilityElement(children: .ignore)
                .accessibilityIdentifier("chat-navigation-order-metrics")
                .accessibilityLabel(navigationLabel)
            }
        }
        #endif
    }

    @ViewBuilder
    private func shellMetricsProbe(viewportWidth: CGFloat, compactPanelWidth: CGFloat) -> some View {
        if isUITestShellMetricsEnabled {
            let metrics = shellMetricsLabel(viewportWidth: viewportWidth, compactPanelWidth: compactPanelWidth)
            Text(metrics)
                .font(.omMicro)
                .foregroundStyle(Color.fontTertiary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, .spacing5)
                .padding(.vertical, .spacing1)
                .background(Color.grey0.opacity(0.86))
                .accessibilityElement(children: .ignore)
                .accessibilityIdentifier("shell-responsive-metrics")
                .accessibilityLabel(metrics)
        }
    }

    private func shellMetricsLabel(viewportWidth: CGFloat, compactPanelWidth: CGFloat) -> String {
        let compactShell = isCompactShell(width: viewportWidth)
        let shellMode = compactShell ? "compact" : "regular"
        let panelMode = compactShell ? "drawer" : "side-by-side"
        let activeMainWidth = compactShell ? viewportWidth : regularMainWidth(for: viewportWidth)
        var metrics = [
            "shell-width=\(Int(viewportWidth.rounded()))",
            "shell-mode=\(shellMode)",
            "panel-mode=\(panelMode)",
            "chat-panel-open=\(isChatsPanelOpen)",
            "chat-panel-visible=\(isChatsPanelOpen)",
            "active-chat-visible=true",
            "chat-panel-width=\(Int(compactPanelWidth.rounded()))",
            "active-main-width=\(Int(activeMainWidth.rounded()))"
        ]
        #if DEBUG
        if isUITestShellMetricsEnabled {
            metrics.append("workspace-x=\(Int(workspaceContentFrame.minX.rounded()))")
            metrics.append("workspace-y=\(Int(workspaceContentFrame.minY.rounded()))")
            metrics.append("workspace-width=\(Int(workspaceContentFrame.width.rounded()))")
            metrics.append("workspace-height=\(Int(workspaceContentFrame.height.rounded()))")
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-test-workspace-sidebar-fixture") {
            metrics.append("fixture-ready=\(workspaceSidebarFixtureReady)")
        }
        #endif
        if isShellPerformanceUITestEnabled {
            let frameSummary = NativePerformanceMonitor.shared.summary()
            let frameSamples = intMetric("sample_count", in: frameSummary)
            let worstFrameMS = intMetric("worst_frame_ms", in: frameSummary)
            let jankCount = intMetric("jank_count", in: frameSummary)
            metrics.append("shell-performance=true")
            metrics.append("seeded-chat-count=\(shellPerformanceUITestSeedCount)")
            metrics.append("stored-chat-count=\(chatStore.chats.count)")
            metrics.append("frame-samples=\(frameSamples)")
            metrics.append("worst-frame-ms=\(worstFrameMS)")
            metrics.append("jank-count=\(jankCount)")
        }
        return metrics.joined(separator: "; ")
    }

    private func intMetric(_ key: String, in summary: [String: Any]) -> Int {
        if let value = summary[key] as? Int { return value }
        if let value = summary[key] as? NSNumber { return value.intValue }
        return 0
    }

    private func regularMainWidth(for viewportWidth: CGFloat) -> CGFloat {
        guard !isCompactShell(width: viewportWidth) else { return viewportWidth }
        let chatsDragOffset = MainAppLayoutParity.paneDragOffsets(
            target: shellSwipeTarget,
            dragOffset: shellDragOffset
        ).chats
        return max(0, viewportWidth - WorkspaceSidebarLayoutPolicy.leadingInset(
            width: viewportWidth,
            isOpen: isChatsPanelOpen,
            dragOffset: chatsDragOffset
        ))
    }

    private func selectedChatDidChange(_ oldValue: String?, _ chatId: String?) {
        if let chatId, RetiredIntroChatPolicy.excludes(chatId) {
            selectedChatId = nil; showNewChat = true; pendingHistoryPresentationChatID = nil
            return
        }
        // Tap-to-readable timing starts with the selection; the transcript ends it.
        if let chatId, chatId != oldValue { ChatOpenTiming.shared.begin(chatId: chatId, label: "select") }
        #if DEBUG
        if isFixtureNavigationDiagnosticEnabled {
            fixtureSelectionChangeCount += 1
            fixtureSelectionTransition = (oldValue ?? "nil") + ">" + (chatId ?? "nil")
        }
        #endif
        ChatHistoryPresentationInterruption.invalidate(pendingChatID: &pendingHistoryPresentationChatID,
            generation: &historyPresentationGeneration, selectedChatID: chatId)
        if oldValue != chatId {
            coreChatList.pauseBackgroundHistoryPreparation()
            syncBridge?.foregroundDidNavigate()
            foregroundWorkspaceDidNavigate()
        }
        if let chatId {
            lastActiveSidebarSelection = .init(chatID: chatId, scope: sidebarAccountScope)
        }
        if let chatId, let accountId = authManager.currentUser?.id,
           let chat = chatStore.chat(for: chatId), WelcomeScreenState.isContinuationEligible(chat, draftPreview: DraftService.shared.displayDraftPreviews[chat.id]) {
            authManager.updateLastOpened(chatId, accountId: accountId)
        }
        if chatId != nil {
            lastForegroundInteractionAt = Date()
            selectedWorkspace = .chat
            Task { await decryptVisibleChatMetadata(reason: "selection") }
        }
        Task { await announceActiveChat(chatId) }
    }

    private func sessionValidationDidChange(_ oldValue: AuthManager.SessionValidationState,
                                            _ validation: AuthManager.SessionValidationState) {
        switch validation {
        case .requiresReauthentication:
            wsManager.disconnect()
            pushManager.invalidateRegistration()
            workspaceMaintenanceGeneration = UUID()
            workspaceMaintenanceResume?.cancel()
            NativeWorkspaceOfflineRuntime.pauseMaintenance()
            TeamWorkspaceOfflineRetention.pause()
            guard !isReauthenticatingCachedSession else { return }
            // Keep cached history available while refreshing the server session.
            isReauthenticatingCachedSession = true
            authFlowState.resetForAnotherAccount()
            authFlowState.authMode = .login
            showAuthSheet = true
        case .onlineAuthenticated:
            if isReauthenticatingCachedSession {
                isReauthenticatingCachedSession = false
                showAuthSheet = false
                authFlowState.reset()
            }
            // A successor can rotate only the socket credential while the
            // existing account grant and background-service budget stay stable.
            if authManager.hasNetworkAuthority, didBootstrapAuthenticatedSession {
                openPendingWorkflowCompletion()
                connectWebSocket()
            }
        default: break
        }
    }

    private func networkAuthorityDidChange(_ oldValue: AuthSessionRecoveryContext?,
                                           _ authority: AuthSessionRecoveryContext?) {
        if authority == nil, oldValue != nil {
            if case .requiresReauthentication = authManager.sessionValidationState {
                wsManager.disconnect()
            } else if let oldValue {
                wsManager.suspendNetworkAuthority(for: oldValue,
                    currentContext: authManager.sessionRecoveryContext)
            }
            pushManager.invalidateRegistration()
            workspaceMaintenanceGeneration = UUID()
            workspaceMaintenanceResume?.cancel()
            NativeWorkspaceOfflineRuntime.pauseMaintenance()
            TeamWorkspaceOfflineRetention.pause()
            // Lost while in use (a readmit failed): keep re-admitting so the
            // socket returns without waiting for a scene change. TASK-1410.
            if scenePhase == .active {
                authManager.recoverNetworkAuthorityWhileForeground { Self.isAppForeground }
            }
            return
        }
        guard authority != nil, oldValue == nil, authManager.hasNetworkAuthority,
              didBootstrapAuthenticatedSession else { return }
        openPendingWorkflowWidgetRun()
        wsManager.admitFreshRetryBudget()
        connectWebSocket()
        openPendingWorkflowCompletion()
        maintainOfflineWorkspaces(force: true)
        pushManager.refreshRegistration()
        Task { await loadSelectedWorkspace(force: true) }
        Task { await loadAccountTopicPreferences() }
        if let accountID = authManager.currentUser?.id { Task { await teamContext.load(accountID: accountID) } }
    }

    private func sidebarAccountScopeDidChange(_ oldScope: ChatSidebarDisplayPolicy.Scope,
                                              _ newScope: ChatSidebarDisplayPolicy.Scope) {
        NativePersonalPrivacyRuntime.shared.invalidate()
        invalidateDailyInspirationContext()
        pushManager.invalidateRegistration()
        resetWorkspaceState()
        selectedChatId = nil
        showNewChat = false
        // A cached authenticated identity can change without changing AuthState.
        // Clear only this window's old work; AuthManager already reset the shared
        // account runtime before activating the new OfflineStore scope.
        authenticatedRuntimeGeneration = UUID()
        let generation = authenticatedRuntimeGeneration
        let scope = OfflineStore.shared.scopeGeneration
        didBootstrapAuthenticatedSession = false
        syncProcessingTask?.cancel()
        syncProcessingTask = nil
        backgroundSyncFlushTask?.cancel()
        backgroundSyncFlushTask = nil
        pendingAssistantResponseFlushTask?.cancel()
        pendingAssistantResponseFlushTask = nil
        isBackgroundSyncFlushInProgress = false
        isOfflinePrefetching = false
        pendingHistoryPresentationChatID = nil
        completedHistoryPresentations.removeAll()
        historyPresentationGeneration = UUID()
        pendingBackgroundSyncContent = PendingSyncedContent()
        pendingTypingMetadata.removeAll()
        accountInterestTagIds = []
        syncBridge = nil
        guard isAuthenticated else { return }
        registerRuntimeWindow()
        Task { @MainActor in
            guard authenticatedRuntimeIsCurrent(generation: generation, scope: scope, account: newScope) else { return }
            await bootstrapAuthenticatedSession()
            guard authenticatedRuntimeIsCurrent(generation: generation, scope: scope, account: newScope) else { return }
            await loadSelectedWorkspace()
        }
    }

    private func authenticatedRuntimeIsCurrent(generation: UUID, scope: UUID,
                                              account: ChatSidebarDisplayPolicy.Scope) -> Bool {
        !Task.isCancelled && isAuthenticated && authenticatedRuntimeGeneration == generation &&
            OfflineStore.shared.scopeGeneration == scope && sidebarAccountScope == account
    }

    private func invalidateDailyInspirationContext() {
        // Clear decrypted state synchronously before any Team/auth work awaits.
        // Restart a restore that could already have begun in this same render.
        personalInspirations.reset()
        dailyInspirationContextGeneration = UUID()
    }

    private func authStateDidChange(_ oldValue: AuthManager.AuthState, _ newState: AuthManager.AuthState) {
        nativeVoiceCalls.revokeOwner()
        NativePersonalPrivacyRuntime.shared.invalidate()
        invalidateDailyInspirationContext()
        if newState == .authenticated {
            registerRuntimeWindow()
            showAuthSheet = false
            authFlowState.reset()
            Task {
                await bootstrapAuthenticatedSession()
                openPendingWorkflowTemplate()
                if let settingsDeepLinkPath { openSettingsDeepLink(settingsDeepLinkPath) }
                #if DEBUG
                if ProcessInfo.processInfo.arguments.contains("--ui-test-fresh-new-chat") {
                    openNewChatScreen()
                } else if ProcessInfo.processInfo.arguments.contains("--ui-test-start-new-chat") {
                    resumeNewChatScreen()
                }
                #endif
                await flushQueuedNotificationReplies()
                openPendingWorkflowCompletion()
            }
        } else if newState == .unauthenticated {
            resetToUnauthenticatedSession()
        }
    }

    private func pendingPushChatDidChange(_ oldValue: String?, _ chatId: String?) {
        guard let chatId, isAuthenticated, didBootstrapAuthenticatedSession,
              wsManager.connectionState == .connected else { return }
        Task {
            do {
                _ = try await pushManager.chatForNotification(chatId)
                guard pushManager.pendingChatId == chatId, isAuthenticated else { return }
                if let embedId = pushManager.pendingEmbedId {
                    pendingExternalEmbedOpen = PendingExternalEmbedOpen(chatId: chatId, embedId: embedId)
                }
                selectedWorkspace = .chat
                selectedChatId = chatId
                showNewChat = false
                pushManager.pendingEmbedId = nil
                pushManager.pendingChatId = nil
            } catch {
                NativeDiagnostics.warning("Notification chat open remains pending: \(type(of: error))", category: "push_notifications")
            }
        }
    }

    private var canOpenWorkflowCompletion: Bool {
        #if os(macOS)
        NativeClientLifecyclePolicy.isMacForeground(scenePhase, appIsActive: NSApp.isActive) && isKeyChatWindow
        #else
        NativeClientLifecyclePolicy.isCompletionCapable(scenePhase)
        #endif
    }

    private var pendingWorkflowCompletionRoute: WorkflowCompletionRoute? {
        pushManager.pendingWorkflowCompletion ?? deepLinkHandler.pendingWorkflowCompletion
    }

    private var workflowCompletionIdentity: WorkflowCompletionPersonalHandoff.Identity? {
        guard isAuthenticated, didBootstrapAuthenticatedSession, authManager.hasNetworkAuthority,
              let accountID = authManager.currentUser?.id,
              let generation = authManager.networkAuthority?.generation else { return nil }
        return .init(accountID: accountID, profile: ServerProfile.current(),
                     offlineScope: OfflineStore.shared.scopeGeneration, authorityGeneration: generation)
    }

    private func openPendingWorkflowCompletion() {
        guard let route = pendingWorkflowCompletionRoute else {
            workflowCompletionHandoff = nil
            return
        }
        if workflowCompletionHandoff?.route != route { workflowCompletionHandoff = nil }
        guard canOpenWorkflowCompletion, let identity = workflowCompletionIdentity else { return }
        if workflowCompletionHandoff == nil {
            workflowCompletionHandoff = WorkflowCompletionPersonalHandoff(route: route, identity: identity)
        }
        guard var handoffState = workflowCompletionHandoff else { return }
        let decision = handoffState.decision(route: route, identity: identity,
            restored: teamContext.isInitialSelectionReady(accountID: identity.accountID),
            loading: teamContext.isLoading, teamID: teamContext.teamID,
            teamEpoch: teamContext.contextEpoch, handledTeamEpoch: workflowCompletionHandledTeamEpoch)
        workflowCompletionHandoff = handoffState
        let handoff = handoffState
        switch decision {
        case .wait: return
        case .cancel:
            // Expire this action so a fresh tap can request a new one-shot handoff.
            if pushManager.pendingWorkflowCompletion == route { pushManager.pendingWorkflowCompletion = nil }
            if deepLinkHandler.pendingWorkflowCompletion == route { deepLinkHandler.pendingWorkflowCompletion = nil }
            return
        case .selectPersonal:
            Task {
                // selectTeam uses the existing account/server/offline fence at its async boundary.
                let selectionIsCurrent: @MainActor @Sendable () -> Bool = {
                    workflowCompletionHandoff?.id == handoff.id &&
                        workflowCompletionIdentity == identity && pendingWorkflowCompletionRoute == route
                }
                guard selectionIsCurrent() else { return }
                await teamContext.selectTeam(nil, isCurrent: selectionIsCurrent)
                guard workflowCompletionHandoff?.id == handoff.id,
                      workflowCompletionIdentity == identity, pendingWorkflowCompletionRoute == route else { return }
                workflowCompletionHandoff?.didSelectPersonal(teamID: teamContext.teamID,
                                                             teamEpoch: teamContext.contextEpoch)
                openPendingWorkflowCompletion()
            }
            return
        case .ready: break
        }
        guard route.chatID == nil || wsManager.connectionState == .connected,
              workflowCompletionInFlight?.handoff != handoff.id else { return }
        let attemptID = UUID()
        workflowCompletionInFlight = (handoff: handoff.id, attempt: attemptID)
        let accountID = identity.accountID
        let isCurrent: @MainActor @Sendable () -> Bool = {
            canOpenWorkflowCompletion && teamContext.hasRestoredInitialSelection &&
                workflowCompletionHandoff?.id == handoff.id &&
                workflowCompletionHandoff?.isReady(route: pendingWorkflowCompletionRoute,
                    identity: workflowCompletionIdentity, teamID: teamContext.teamID,
                    teamEpoch: teamContext.contextEpoch) == true
        }
        if route.chatID == nil {
            selectWorkspace(.workflows, loadContent: false)
            Task {
                defer { if workflowCompletionInFlight?.attempt == attemptID { workflowCompletionInFlight = nil } }
                guard isCurrent() else { return }
                await workflowStore.load(accountId: accountID)
                guard isCurrent(), selectedWorkspace == .workflows else { return }
                await workflowStore.select(id: route.workflowID)
                guard isCurrent(), selectedWorkspace == .workflows,
                      workflowStore.selectedWorkflow?.id == route.workflowID else { return }
                await workflowStore.selectRun(route.runID)
                guard isCurrent(), selectedWorkspace == .workflows,
                      workflowStore.selectedRunDetail?.id == route.runID else { return }
                workflowCompletionRetryCount = 0
                if pushManager.pendingWorkflowCompletion == route { pushManager.pendingWorkflowCompletion = nil }
                if deepLinkHandler.pendingWorkflowCompletion == route { deepLinkHandler.pendingWorkflowCompletion = nil }
            }
            return
        }
        Task {
            defer { if workflowCompletionInFlight?.attempt == attemptID { workflowCompletionInFlight = nil } }
            do {
                guard isCurrent() else { return }
                try await WorkflowCompletionDelivery.persistIfNeeded(route, accountID: accountID, socket: wsManager,
                                                                    isCurrent: isCurrent)
                guard isCurrent(), let chatID = route.chatID, let messageID = route.messageID else { return }
                _ = try await pushManager.workflowMessageForNotification(chatId: chatID, messageId: messageID,
                                                                         isCurrent: isCurrent)
                guard isCurrent() else { return }
                selectedWorkspace = .chat
                selectedChatId = chatID
                showNewChat = false
                workflowCompletionRetryCount = 0
                if pushManager.pendingWorkflowCompletion == route { pushManager.pendingWorkflowCompletion = nil }
                if deepLinkHandler.pendingWorkflowCompletion == route { deepLinkHandler.pendingWorkflowCompletion = nil }
            } catch {
                NativeDiagnostics.warning("Workflow completion destination remains pending: \(type(of: error))",
                                          category: "push_notifications")
                guard isCurrent() else { return }
                if let chatID = route.chatID, let messageID = route.messageID,
                   await WorkflowCompletionDelivery.authorizesPersistedTarget(route, accountID: accountID),
                   isCurrent(),
                   (try? await pushManager.workflowMessageForNotification(chatId: chatID, messageId: messageID,
                                                                         isCurrent: isCurrent)) != nil {
                    guard isCurrent() else { return }
                    selectedWorkspace = .chat
                    selectedChatId = chatID
                    showNewChat = false
                    workflowCompletionRetryCount = 0
                    if pushManager.pendingWorkflowCompletion == route { pushManager.pendingWorkflowCompletion = nil }
                    if deepLinkHandler.pendingWorkflowCompletion == route { deepLinkHandler.pendingWorkflowCompletion = nil }
                    return
                }
                guard isCurrent() else { return }
                workflowCompletionRetryCount += 1
                if workflowCompletionRetryCount >= 12 {
                    ToastManager.shared.show(AppStrings.error, type: .error)
                    return
                }
                // Existing encrypted-delivery recovery interval; not a Team readiness timer.
                try? await Task.sleep(for: .seconds(3))
                guard isCurrent() else { return }
                if workflowCompletionInFlight?.attempt == attemptID { workflowCompletionInFlight = nil }
                openPendingWorkflowCompletion()
            }
        }
    }

    private func showNewChatDidChange(_ oldValue: Bool, _ isOpen: Bool) {
        if isOpen {
            selectedWorkspace = .chat
            Task { await announceActiveChat(nil) }
        }
    }

    private func showSettingsDidChange(_ oldValue: Bool, _ isOpen: Bool) {
        #if os(iOS)
        if !isOpen, phoneWatchLoginBridge.pendingRequest != nil {
            phoneWatchLoginBridge.denyPendingRequest()
        }
        #endif
        if isOpen {
            lastForegroundInteractionAt = Date()
        } else {
            reportIssuePrefill = nil
            settingsShareChatId = nil
            settingsForkContext = nil
            settingsEmbedShareTarget = nil
            settingsProjectID = nil
            messageSettingsTarget = nil
        }
    }

    #if os(macOS)
    private func macWindowVisibilityDidChange(isKey: Bool, isVisible: Bool) {
        guard isKeyChatWindow != isKey || isVisibleChatWindow != isVisible else { return }
        isKeyChatWindow = isKey
        isVisibleChatWindow = isVisible
        appSession.updateWindowVisibility(windowRuntimeID, isVisible: isVisible, isKey: isKey)
        if isKey, isAuthenticated, didBootstrapAuthenticatedSession {
            sendNativeClientForegroundAndActiveChat()
        } else {
            ProjectWorkspaceReviewRuntime.shared.deactivate(ownerID: windowRuntimeID)
            scheduleMacWindowVisibilityPublication()
        }
    }

    private func scheduleMacWindowVisibilityPublication() {
        guard isAuthenticated, didBootstrapAuthenticatedSession, let account = authManager.currentUser?.id else { return }
        let scope = OfflineStore.shared.scopeGeneration
        let profile = ServerProfile.current()
        let socketGeneration = wsManager.transportGeneration
        Task { @MainActor in
            @MainActor func current() -> Bool {
                isAuthenticated && authManager.currentUser?.id == account
                    && OfflineStore.shared.scopeGeneration == scope && ServerProfile.current() == profile
                    && wsManager.transportGeneration == socketGeneration && wsManager.connectionState == .connected
            }
            // AppKit resign-key arrives before become-key during a window handoff.
            // Read aggregate ownership after both callbacks have had their turn.
            await Task.yield()
            guard current() else { return }
            let action = NativeMacWindowVisibilityPolicy.publication(appIsActive: NSApp.isActive,
                hasVisibleWindow: appSession.hasVisibleChatWindow, hasKeyWindow: appSession.hasKeyChatWindow)
            guard action != .preserveOtherOwner else { return }
            do {
                try await wsManager.send(NativeActiveChatAnnouncement.message(chatID: nil))
                guard current() else { return }
                let background = NativeMacWindowVisibilityPolicy.publication(appIsActive: NSApp.isActive,
                    hasVisibleWindow: appSession.hasVisibleChatWindow, hasKeyWindow: appSession.hasKeyChatWindow) == .background
                if background { await sendNativeClientLifecycleMessage(isForeground: false) }
                NativeDiagnostics.event("mac_window_visibility_published", category: "app_lifecycle",
                    flags: ["background": background])
            } catch {
                NativeDiagnostics.failure("mac_window_visibility_publish_failed", category: "app_lifecycle", level: .warning, error: error)
            }
        }
    }
    #endif

    private func scenePhaseDidChange(_ oldValue: ScenePhase, _ newValue: ScenePhase) {
        if newValue == .background { NativeStartupTimings.enteredBackground() }
        if newValue == .active { NativeStartupTimings.startResume() }
        defer { if newValue == .active { NativeStartupTimings.finishResume() } }
        // The frame clock runs only in the foreground, so a resume gap is
        // never reported as a main-thread stall.
        if newValue == .background {
            NativePerformanceMonitor.shared.stopSampling()
        } else if newValue == .active {
            NativePerformanceMonitor.shared.startSampling()
        }
        if newValue != .active {
            #if os(macOS)
            if !NSApp.isActive || !appSession.hasVisibleChatWindow { UnreadMessagesStore.shared.setActiveChat(nil) }
            #else
            UnreadMessagesStore.shared.setActiveChat(nil)
            #endif
        }
        if newValue == .active, case .requiresReauthentication = authManager.sessionValidationState {
            sessionValidationDidChange(authManager.sessionValidationState, authManager.sessionValidationState)
            showAuthSheet = true
            return
        }
        if newValue == .active, isAuthenticated, !authManager.hasNetworkAuthority {
            // Re-admit until the authority returns; its return reconnects the
            // main socket (networkAuthorityDidChange). TASK-1410.
            authManager.recoverNetworkAuthorityWhileForeground { Self.isAppForeground }
        } else if newValue == .background {
            authManager.stopNetworkAuthorityRecovery()
        }
        NativeStartupTimings.markResume(.resumeAccountChecked)
        configureMemoryActivities()
        if newValue == .active, authManager.hasNetworkAuthority {
            WelcomeContinueService.shared.becameActive()
            Task {
                await UpcomingMemoryLiveActivityBridge.shared.foreground()
                await pushManager.refreshAuthorizationAndRegistration()
            }
            ActiveChatsCoordinator.shared.foreground()
            foregroundWorkspaceDidNavigate()
            openPendingWorkflowCompletion()
        } else {
            WelcomeContinueService.shared.becameInactive()
            UpcomingMemoryLiveActivityBridge.shared.background()
            workspaceMaintenanceGeneration = UUID()
            workspaceMaintenanceResume?.cancel()
            NativeWorkspaceOfflineRuntime.pauseMaintenance()
            TeamWorkspaceOfflineRetention.pause()
        }

        NativeStartupTimings.markResume(.resumeWelcomeWorkScheduled)
        syncBridge?.setForegroundActive(newValue == .active)
        NativeStartupTimings.markResume(.resumeSyncActivated)
        if newValue != .active {
            ProjectWorkspaceReviewRuntime.shared.deactivate(ownerID: windowRuntimeID)
        }
        guard isAuthenticated, didBootstrapAuthenticatedSession, authManager.hasNetworkAuthority else { return }
        #if os(macOS)
        let isCompletionCapable = NativeClientLifecyclePolicy.isMacForeground(newValue, appIsActive: NSApp.isActive)
        #else
        let isCompletionCapable = NativeClientLifecyclePolicy.isCompletionCapable(newValue)
        #endif
        if isCompletionCapable {
            sendNativeClientForegroundAndActiveChat()
        } else {
            #if os(macOS)
            // A non-key window can become inactive while another chat window
            // remains foregrounded on the same shared WebSocket.
            if NSApp.isActive && appSession.hasVisibleChatWindow { return }
            #endif
            sendNativeClientLifecycle(isForeground: false)
        }

        guard isCompletionCapable else { return }
        Task { await flushQueuedNotificationReplies() }
        switch wsManager.connectionState {
        case .connected, .connecting, .reconnecting:
            schedulePendingAssistantResponseFlush()
        case .disconnected:
            wsManager.admitFreshRetryBudget()
            Task {
                guard authManager.sessionRecoveryContext != nil else { return }
                await authManager.ensureAdmitted()
                connectWebSocket()
            }
        }
    }

    /// The app can still use the network (not suspended in the background).
    private static var isAppForeground: Bool {
        #if os(iOS)
        UIApplication.shared.applicationState != .background
        #else
        true
        #endif
    }

    private func websocketConnectionStateDidChange(_ oldValue: WebSocketManager.ConnectionState, _ newValue: WebSocketManager.ConnectionState) {
        guard newValue == .connected else {
            if oldValue == .connected, appSession.ownsSharedSync(windowRuntimeID) {
                coreChatList.pauseReconnectRefresh()
            }
            return
        }
        maintainOfflineWorkspaces(force: true)
        // Each visible app window owns its pending URL/tap; reconnect work
        // coordination must not suppress that window's destination retry.
        openPendingWorkflowCompletion()
        if let isReconnect = appSession.claimSharedReconnectWork(windowRuntimeID) {
            if isReconnect, authManager.hasNetworkAuthority { coreChatList.resumeAfterReconnect() }
            pendingPushChatDidChange(nil, pushManager.pendingChatId)
            Task {
                await syncBridge?.replayPendingActions()
                await DraftService.shared.refreshLocalPreviews()
                await flushQueuedNotificationReplies()
            }
        }
        #if os(macOS)
        let isCompletionCapable = NativeClientLifecyclePolicy.isMacForeground(scenePhase, appIsActive: NSApp.isActive)
        #else
        let isCompletionCapable = NativeClientLifecyclePolicy.isCompletionCapable(scenePhase)
        #endif
        if isCompletionCapable {
            sendNativeClientForegroundAndActiveChat()
        } else {
            sendNativeClientLifecycle(isForeground: false)
        }
    }

    private func flushQueuedNotificationReplies() async {
        await pushManager.flushQueuedReplies()
    }

    private func openNewChatScreen() {
        coreChatList.pauseBackgroundHistoryPreparation()
        newChatPrefillText = nil
        resumeNewChatScreen()
        freshNewChatRequest += 1
    }

    private func resumeNewChatScreen() {
        widgetRunningChatsOnly = false
        cancelPendingWidgetNavigation()
        selectedWorkspace = .chat
        selectedChatId = nil
        searchSelection = nil
        showNewChat = true
        showAuthSheet = false
        showSearch = false
        showExplore = false
        settingsShareChatId = nil
        showHiddenChats = false
        searchSelection = nil
        actionChat = nil
    }

    private func openFocusedNewChatScreen(incognito: Bool = false) {
        openNewChatScreen()
        incognitoManager.isEnabled = incognito
        newChatFocusRequest += 1
    }

    private func closeChatToWorkspaceLanding() {
        coreChatList.pauseBackgroundHistoryPreparation()
        #if os(macOS)
        // A close previously inherited both shell route animations. AppKit
        // flushed and remeasured the outgoing selectable transcript inside the
        // button action, delaying the landing view. Commit this route directly;
        // card/button hover animations remain scoped to their own controls.
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction) { resetClosedChatToWorkspaceLanding() }
        #else
        resetClosedChatToWorkspaceLanding()
        #endif
    }

    private func resetClosedChatToWorkspaceLanding() {
        // A focus request from an earlier New Chat window must not replay when
        // the welcome view is mounted again after closing an existing chat.
        newChatFocusRequest = 0
        chatInputFocusRequest = 0
        openNewChatScreen()
    }

    private func openNewChatRecordingScreen() {
        openNewChatScreen()
        incognitoManager.isEnabled = false
        newChatRecordRequest += 1
    }

    private func openNewChatWithCameraCapture() {
        guard isAuthenticated else {
            openFocusedNewChatScreen()
            showAuthSheet = true
            return
        }
        openNewChatScreen()
        incognitoManager.isEnabled = false
        newChatCameraCaptureRequest += 1
    }

    private func openIncognitoAskChat() {
        guard isAuthenticated else {
            openFocusedNewChatScreen(incognito: true)
            showAuthSheet = true
            return
        }
        let chatId = makeTransientChat(isIncognito: true)
        selectedWorkspace = .chat
        selectedChatId = chatId
        searchSelection = nil
        showNewChat = false
        showAuthSheet = false
        showSearch = false
        showExplore = false
        settingsShareChatId = nil
        showHiddenChats = false
        actionChat = nil
        incognitoManager.isEnabled = true
        chatInputFocusRequest += 1
    }

    private func makeTransientChat(isIncognito: Bool) -> String {
        let now = ChatSendPipeline.isoString(from: Date())
        let chatId = isIncognito ? IncognitoManager.makeChatId() : UUID().uuidString.lowercased()
        let chat = Chat(
            id: chatId,
            title: nil,
            lastMessageAt: nil,
            createdAt: now,
            updatedAt: now,
            isArchived: false,
            isPinned: false,
            appId: "ai",
            encryptedTitle: nil,
            encryptedChatKey: nil,
            messagesV: 0,
            titleV: 0,
            draftV: 0
        )
        chatStore.performWithoutPersistence {
            chatStore.upsertChat(chat)
        }
        return chatId
    }

    private func selectWorkspace(_ workspace: WorkspaceDestination, loadContent: Bool = true) {
        coreChatList.pauseBackgroundHistoryPreparation()
        widgetRunningChatsOnly = false
        cancelPendingWidgetNavigation()
        foregroundWorkspaceDidNavigate()
        selectedWorkspace = workspace
        workflowTemplateLink = nil
        sharedBrowserDestination = nil
        sharedChatDestination = nil
        projectFullscreenEmbed = nil
        showAuthSheet = false
        showSearch = false
        showExplore = false
        settingsShareChatId = nil
        showHiddenChats = false
        actionChat = nil
        ProjectWorkspaceReviewRuntime.shared.deactivate(ownerID: windowRuntimeID)
        if workspace == .chat {
            activateProjectReviewOwner(chatID: showNewChat ? nil : selectedChatId)
            Task { await announceActiveChat(showNewChat ? nil : selectedChatId) }
        } else {
            Task { await announceActiveChat(nil) }
            if loadContent { Task { await loadSelectedWorkspace() } }
        }
        if isCompactShell {
            withAnimation(.easeInOut(duration: 0.24)) {
                isChatsPanelOpen = false
            }
        }
    }

    private func resetWorkspaceState() {
        widgetLinkTask?.cancel()
        workflowWidgetRunTask?.cancel()
        workflowWidgetRunGeneration = UUID()
        widgetLinkGeneration = UUID()
        widgetRunningChatsOnly = false
        pendingHiddenWidgetChatID = nil
        if authManager.state != .initializing,
           let route = deepLinkHandler.pendingActiveChatsWidgetLink,
           (!isAuthenticated || (authManager.currentUser?.id).map({ route.belongsTo(accountID: $0,
                apiBaseURL: ServerProfile.current().apiBaseURL, teamID: route.teamID) }) != true) {
            deepLinkHandler.pendingActiveChatsWidgetLink = nil
        }
        settingsForkContext = nil
        settingsEmbedShareTarget = nil
        let accountID = isAuthenticated ? authManager.currentUser?.id : nil
        appsStore.reset(accountId: accountID)
        workflowStore.reset(accountId: accountID)
        projectsStore.reset(accountId: accountID)
        chatProjectLocation = nil
        projectPickerChatID = nil
        projectPickerScope = nil
        tasksStore.reset(accountID: accountID)
        projectTasksStore.reset(accountID: accountID)
        teamContext.reset(accountID: accountID)
        ProjectWorkspaceReviewRuntime.shared.reset()
        NativeProjectAuthoringClient.shared.reset()
        PendingProjectFocusStore.shared.reset()
        settingsProjectID = nil
        projectFullscreenEmbed = nil
        workflowTemplateLink = nil
        sharedBrowserDestination = nil
        sharedChatDestination = nil
    }

    private var memoryActivityRuntimeIdentity: String {
        [authManager.currentUser?.id ?? "", ServerProfile.current().apiBaseURL.absoluteString,
         OfflineStore.shared.scopeGeneration.uuidString, teamContext.teamID ?? "",
         String(teamContext.contextEpoch), String(isAuthenticated),
         String(authManager.currentUser?.pushNotificationEnabled == true)].joined(separator: "|")
    }

    private func configureMemoryActivities() {
        ActiveChatsWidgetBridge.shared.setChatLookup { chatStore.chat(for: $0) }
        TasksWidgetBridge.configure(accountID: isAuthenticated ? authManager.currentUser?.id : nil)
        ControlProjectsBridge.configure(accountID: isAuthenticated ? authManager.currentUser?.id : nil)
        WorkflowsWidgetBridge.configure(accountID: isAuthenticated ? authManager.currentUser?.id : nil)
        ActiveChatsCoordinator.shared.configure(accountID: authManager.currentUser?.id,
            server: ServerProfile.current(), scope: OfflineStore.shared.scopeGeneration,
            team: .init(epoch: teamContext.contextEpoch, teamID: teamContext.teamID),
            authenticated: isAuthenticated)
        LegacyProcessingActivityRetirement.retire()
        WelcomeContinueService.shared.configure(accountID: authManager.currentUser?.id,
            server: ServerProfile.current(), generation: OfflineStore.shared.scopeGeneration,
            team: .init(epoch: teamContext.contextEpoch, teamID: teamContext.teamID), authenticated: isAuthenticated)
        UpcomingMemoryLiveActivityBridge.shared.configure(accountID: authManager.currentUser?.id,
            server: ServerProfile.current(), scope: OfflineStore.shared.scopeGeneration,
            team: .init(epoch: teamContext.contextEpoch, teamID: teamContext.teamID),
            authenticated: isAuthenticated,
            notificationsEnabled: authManager.currentUser?.pushNotificationEnabled == true)
    }

    // Foreground navigation cancels maintenance before starting its own loads.
    // A cancellable grace period prevents a burst of workspace/chat switches from
    // repeatedly restarting full inventories alongside visible rendering.
    private func foregroundWorkspaceDidNavigate() {
        workspaceMaintenanceGeneration = UUID()
        workspaceMaintenanceResume?.cancel()
        NativeWorkspaceOfflineRuntime.pauseMaintenance()
        TeamWorkspaceOfflineRetention.pause()
        guard isAuthenticated, scenePhase == .active else { return }
        workspaceMaintenanceResume = Task(priority: .utility) {
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            guard !Task.isCancelled else { return }
            maintainOfflineWorkspaces()
        }
    }

    private func maintainOfflineWorkspaces(force: Bool = false) {
        guard isAuthenticated, let accountID = authManager.currentUser?.id else { return }
        let context = teamContext.snapshot
        let generation = workspaceMaintenanceGeneration
        Task(priority: .utility) {
            do {
                _ = try await NativeWorkspaceOfflineRuntime.configure(accountID: accountID, teamID: context.teamID)
                guard generation == workspaceMaintenanceGeneration,
                      isAuthenticated, authManager.currentUser?.id == accountID,
                      teamContext.isCurrent(context), scenePhase == .active,
                      wsManager.connectionState == .connected else { return }
                NativeWorkspaceOfflineRuntime.startMaintenance(accountID: accountID, teamID: context.teamID, force: force)
                TeamWorkspaceOfflineRetention.refresh(fence: .init(accountID: accountID),
                    teams: teamContext.teams, removedIDs: [], force: force)
            } catch {
                NativeDiagnostics.event("workspace_cache_unavailable", category: "offline", level: .warning)
            }
        }
    }

    private func loadSelectedWorkspace(force: Bool = false) async {
        if selectedWorkspace == .apps { await appsStore.load(); return }
        guard isAuthenticated, let accountID = authManager.currentUser?.id else { return }
        #if DEBUG
        if selectedWorkspace == .workflows, let fixture = workflowUITestFixture {
            workflowStore.showFixture(fixture)
            return
        }
        #endif
        switch selectedWorkspace {
        case .workflows:
            await workflowStore.load(accountId: accountID)
        case .projects:
            await projectsStore.load(accountId: accountID, teamId: teamContext.teamID)
        case .tasks:
            await tasksStore.load(accountID: accountID, teamID: teamContext.teamID, force: force)
        case .chat, .apps:
            break
        }
    }

    private func openNewTaskScreen() {
        selectWorkspace(.tasks)
        tasksStore.closeDetail()
        taskComposerFocusRequestID = UUID()
    }

    private func openWorkspaceChat(_ id: String) {
        chatInputFocusRequest = 0
        selectWorkspace(.chat, loadContent: false)
        presentChatRoute(id)
        showAuthSheet = false
        activateProjectReviewOwner(chatID: id)
        Task { await announceActiveChat(id) }
    }

    private func openPendingControlProject() async {
        guard isAuthenticated, let accountID = authManager.currentUser?.id else { return }
        if deepLinkHandler.pendingProjectsWorkspace {
            deepLinkHandler.pendingProjectsWorkspace = false
            selectWorkspace(.projects)
            return
        }
        guard let route = deepLinkHandler.pendingControlProject else { return }
        let server = ServerProfile.current()
        let team = teamContext.snapshot
        let scope = sidebarAccountScope
        guard let snapshot = ControlProjectsStorage.shared.load(), snapshot.teamID == team.teamID,
              snapshot.owner == WidgetWorkflowsOwner.identity(accountID: accountID, apiBaseURL: server.apiBaseURL, teamID: team.teamID),
              let target = route.project(in: snapshot) else {
            deepLinkHandler.pendingControlProject = nil
            return
        }
        // Revalidate inventory before showing the selected fullscreen Project.
        let available = await projectsStore.refreshForControl(projectID: target.id, accountID: accountID, teamID: team.teamID)
        guard !Task.isCancelled, deepLinkHandler.pendingControlProject == route,
              sidebarAccountScope == scope, teamContext.isCurrent(team), ServerProfile.current() == server,
              isAuthenticated else { return }
        guard available else { deepLinkHandler.pendingControlProject = nil; return }
        selectWorkspace(.projects, loadContent: false)
        // Keep the route until detail loading finishes: clearing it changes the
        // SwiftUI task identity and would cancel our own asynchronous selection.
        await ControlProjectNavigation.selectAndComplete(isCurrent: {
            !Task.isCancelled && deepLinkHandler.pendingControlProject == route &&
            sidebarAccountScope == scope && teamContext.isCurrent(team) &&
            ServerProfile.current() == server && isAuthenticated && selectedWorkspace == .projects
        }, select: { await projectsStore.selectProject(target.id) }, complete: {
            deepLinkHandler.pendingControlProject = nil
        })
    }

    private func openWorkspaceProject(_ id: String) {
        openWorkspaceProject(id, filePath: nil)
    }

    /// Opens a Project, and with `filePath` (web `#project-id=X&project-file=path`)
    /// that hosted file's fullscreen inside the Project once its contents load.
    private func openWorkspaceProject(_ id: String, filePath: String?) {
        selectWorkspace(.projects, loadContent: false)
        guard let accountID = authManager.currentUser?.id else { return }
        let scope = sidebarAccountScope
        let context = teamContext.snapshot
        Task {
            guard teamContext.isCurrent(context) else { return }
            await projectsStore.load(accountId: accountID, teamId: context.teamID)
            guard sidebarAccountScope == scope, teamContext.isCurrent(context),
                  selectedWorkspace == .projects, isAuthenticated else { return }
            await projectsStore.selectProject(id)
            guard let filePath, sidebarAccountScope == scope, teamContext.isCurrent(context),
                  projectsStore.selectedProjectID == id, selectedWorkspace == .projects,
                  let item = projectsStore.items.first(where: { $0.filePath == filePath }) else { return }
            openProjectEmbed(item)
        }
    }

    private func openWorkspaceWorkflow(_ id: String, runID: String? = nil) {
        selectWorkspace(.workflows, loadContent: false)
        guard let accountID = authManager.currentUser?.id else { return }
        let scope = sidebarAccountScope
        Task {
            await workflowStore.load(accountId: accountID)
            guard sidebarAccountScope == scope, selectedWorkspace == .workflows, isAuthenticated else { return }
            await workflowStore.select(id: id)
            guard sidebarAccountScope == scope, selectedWorkspace == .workflows, isAuthenticated else { return }
            if let runID { await workflowStore.selectRun(runID) }
        }
    }

    private func openWorkspaceTasks(projectID: String? = nil, planID: String? = nil, taskID: String? = nil) {
        let generation = UUID()
        taskNavigationGeneration = generation
        let destination: WorkspaceDestination = .tasks
        selectWorkspace(destination, loadContent: false)
        guard let accountID = authManager.currentUser?.id else { return }
        let scope = sidebarAccountScope
        let context = teamContext.snapshot
        Task {
            guard taskNavigationGeneration == generation, sidebarAccountScope == scope,
                  teamContext.isCurrent(context) else { return }
            await tasksStore.load(accountID: accountID, projectID: projectID, teamID: context.teamID,
                requestedTaskID: taskID)
            guard taskNavigationGeneration == generation, sidebarAccountScope == scope, teamContext.isCurrent(context),
                  selectedWorkspace == destination, isAuthenticated else { return }
            if let planID { tasksStore.openPlan(planID) }
            finishPendingTaskDeepLink()
        }
    }

    private func consumePendingTaskDeepLink() {
        guard let request = deepLinkHandler.pendingTaskRequest,
              authManager.state != .initializing else { return }
        guard isAuthenticated, authManager.currentUser?.id != nil else {
            deepLinkHandler.pendingTaskID = nil
            return
        }
        guard didBootstrapAuthenticatedSession else { return }
        guard teamContext.loadedAccountID == authManager.currentUser?.id, !teamContext.isLoading else { return }
        if taskDeepLinkRequestID == request.id {
            if taskDeepLinkScope != sidebarAccountScope || taskDeepLinkTeamEpoch != teamContext.contextEpoch {
                deepLinkHandler.pendingTaskID = nil
                taskNavigationGeneration = UUID()
            }
            return
        }
        taskDeepLinkRequestID = request.id
        taskDeepLinkScope = sidebarAccountScope
        taskDeepLinkTeamEpoch = teamContext.contextEpoch
        openWorkspaceTasks(taskID: request.taskID)
    }

    private func finishPendingTaskDeepLink() {
        guard let request = deepLinkHandler.pendingTaskRequest, request.id == taskDeepLinkRequestID,
              taskDeepLinkScope == sidebarAccountScope, taskDeepLinkTeamEpoch == teamContext.contextEpoch,
              selectedWorkspace == .tasks, tasksStore.selectedTask?.id == request.taskID,
              tasksStore.presentedTaskID == request.taskID else { return }
        deepLinkHandler.pendingTaskID = nil
    }

    private func openProjectSettings(_ projectID: String) {
        settingsForkContext = nil
        settingsEmbedShareTarget = nil
        settingsDeepLinkPath = nil
        settingsProjectID = projectID
        showSettings = true
    }

    private func openPendingWorkflowTemplate() {
        guard let link = deepLinkHandler.pendingWorkflowTemplate,
              link.webDomain == ServerConfiguration.current.selectedDomain else { return }
        guard isAuthenticated, authManager.currentUser?.id != nil else {
            showAuthSheet = true
            return
        }
        selectWorkspace(.workflows, loadContent: false)
        workflowTemplateLink = link
        deepLinkHandler.pendingWorkflowTemplate = nil
    }

    private func openPendingWorkflowWidgetRun() {
        guard let route = deepLinkHandler.pendingWorkflowWidgetRun,
              authManager.state != .initializing else { return }
        guard isAuthenticated, didBootstrapAuthenticatedSession,
              let accountID = authManager.currentUser?.id else {
            if authManager.state == .unauthenticated { deepLinkHandler.pendingWorkflowWidgetRun = nil }
            return
        }
        let server = ServerProfile.current(), runtime = OfflineStore.shared.scopeGeneration
        let team = teamContext.snapshot
        // Clear the shared handoff synchronously so a second window cannot
        // dispatch the same action. The service verifies its encrypted ticket.
        deepLinkHandler.pendingWorkflowWidgetRun = nil
        guard route.belongsTo(accountID: accountID, apiBaseURL: server.apiBaseURL, teamID: team.teamID) else {
            ToastManager.shared.show(AppStrings.error, type: .error)
            return
        }
        let operation = UUID()
        workflowWidgetRunGeneration = operation
        workflowWidgetRunTask?.cancel()
        selectWorkspace(.workflows, loadContent: false)
        workflowWidgetRunTask = Task { @MainActor in
            do {
                let run = try await WorkflowWidgetRunService.shared.run(route, accountID: accountID)
                guard !Task.isCancelled, workflowWidgetRunGeneration == operation,
                      isAuthenticated, authManager.currentUser?.id == accountID,
                      ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime,
                      teamContext.isCurrent(team), selectedWorkspace == .workflows else { return }
                await workflowStore.select(id: route.workflowID)
                guard !Task.isCancelled, workflowWidgetRunGeneration == operation,
                      isAuthenticated, authManager.currentUser?.id == accountID,
                      ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime,
                      teamContext.isCurrent(team), selectedWorkspace == .workflows else { return }
                await workflowStore.selectRun(run.id)
            } catch {
                guard !Task.isCancelled, workflowWidgetRunGeneration == operation,
                      isAuthenticated, authManager.currentUser?.id == accountID,
                      ServerProfile.current() == server, OfflineStore.shared.scopeGeneration == runtime,
                      teamContext.isCurrent(team) else { return }
                ToastManager.shared.show(AppStrings.error, type: .error)
            }
        }
    }

    private func openProjectEmbed(_ item: ProjectWorkspaceItem) {
        if let chatID = item.metadata["chat_id"], !chatID.isEmpty {
            pendingExternalEmbedOpen = .init(chatId: chatID, embedId: item.targetID)
            openWorkspaceChat(chatID)
            return
        }
        guard isAuthenticated, let projectID = projectsStore.selectedProjectID else { return }
        let scope = sidebarAccountScope
        let context = teamContext.snapshot
        Task {
            do {
                let embed = try await projectsStore.openLinkedEmbed(item: item)
                guard sidebarAccountScope == scope, teamContext.isCurrent(context),
                      projectsStore.selectedProjectID == projectID,
                      selectedWorkspace == .projects, isAuthenticated else { return }
                projectFullscreenEmbed = embed
            } catch {
                guard sidebarAccountScope == scope, teamContext.isCurrent(context),
                      selectedWorkspace == .projects, isAuthenticated else { return }
                ToastManager.shared.show(AppStrings.projectError(error), type: .error)
            }
        }
    }

    @ViewBuilder
    // Specification: specifications/architecture/storage-lifecycle/specification.yml
    // Assertions: storage.versions.metadata-and-payload, storage.versions.bounded-reconstruction
    private var projectEmbedOverlay: some View {
        if let embed = projectFullscreenEmbed {
            EmbedFullscreenContainer(embeds: [embed], initialEmbedId: embed.id,
                allEmbedRecords: [embed.id: embed], chatId: nil,
                onClose: { projectFullscreenEmbed = nil },
                onOpenShareSettings: openEmbedShareSettings,
                responsiveViewportWidth: currentViewportWidth,
                loadVersionHistory: { record in await projectsStore.artifactHistorySession(embedID: record.id) })
        }
    }

    private func openSearchOverlay() {
        widgetRunningChatsOnly = false
        selectWorkspace(.chat, loadContent: false)
        isChatsPanelOpen = true
        showSearch = true
        lastForegroundInteractionAt = Date()
    }

    private func closeSearch() {
        showSearch = false
        searchSelection = nil
    }

    private func handleSearchSelection(_ selection: ChatSearchSelection) {
        guard let chat = chatStore.chat(for: selection.chatId), chat.teamId == selection.teamID else { return }
        let scope = OfflineStore.shared.scopeGeneration
        let accountID = authManager.currentUser?.id
        let server = ServerProfile.current()
        Task { @MainActor in
            guard scope == OfflineStore.shared.scopeGeneration, accountID == authManager.currentUser?.id,
                  server == ServerProfile.current() else { return }
            if let teamID = selection.teamID, !teamContext.teams.contains(where: { $0.id == teamID && $0.canRead }) { return }
            if teamContext.teamID != selection.teamID { await teamContext.selectTeam(selection.teamID) }
            guard scope == OfflineStore.shared.scopeGeneration, accountID == authManager.currentUser?.id,
                  server == ServerProfile.current(), teamContext.teamID == selection.teamID else { return }
            if let teamID = selection.teamID, teamContext.selectedTeam?.id != teamID || teamContext.selectedTeam?.canRead != true { return }
            openWorkspaceChat(selection.chatId)
            searchSelection = selection
            if isCompactShell { withAnimation(.easeInOut(duration: 0.2)) { isChatsPanelOpen = false } }
        }
    }

    private func handleQuickAction(_ action: AppQuickAction) {
        switch MainAppQuickActionRoute.route(for: action) {
        case .focusedNewTask:
            openNewTaskScreen()
        case .focusedNewChat:
            openFocusedNewChatScreen()
        case .recordingNewChat:
            openNewChatRecordingScreen()
        case .photoNewChat:
            openNewChatWithCameraCapture()
        case .search:
            openSearchOverlay()
        case .incognitoChat:
            openIncognitoAskChat()
        }
    }

    private func resetToUnauthenticatedSession() {
        configureMemoryActivities()
        UpcomingMemoryLiveActivityBridge.shared.background()
        ActiveChatsCoordinator.shared.reset()
        workspaceMaintenanceResume?.cancel()
        Task {
            guard !isAuthenticated else { return }
            await LocalModelLiveActivityCoordinator.shared.reset()
            guard !isAuthenticated else { return }
            await NativeWorkspaceOfflineRuntime.deactivate()
        }

        pushManager.invalidateRegistration()
        settingsDeepLinkPath = nil
        newChatPrefillText = nil
        resetWorkspaceState()
        selectedWorkspace = .chat
        traceNativeStartupSync("phase=startupReset markerWasComplete=\(appSession.isInitialSyncComplete)")
        authenticatedRuntimeGeneration = UUID()
        didBootstrapAuthenticatedSession = false
        appSession.isInitialSyncComplete = false
        syncProcessingTask?.cancel()
        syncProcessingTask = nil
        backgroundSyncFlushTask?.cancel()
        backgroundSyncFlushTask = nil
        pendingAssistantResponseFlushTask?.cancel()
        pendingAssistantResponseFlushTask = nil
        isBackgroundSyncFlushInProgress = false
        isOfflinePrefetching = false
        pendingHistoryPresentationChatID = nil
        completedHistoryPresentations.removeAll()
        historyPresentationGeneration = UUID()
        pendingBackgroundSyncContent = PendingSyncedContent()
        pendingTypingMetadata.removeAll()
        appSession.resetTransientRuntime()
        totalChatCount = 0
        accountInterestTagIds = []
        selectedChatId = nil
        showNewChat = false
        visibleUserChatLimit = Self.initialUserChatLimit
        lastActiveSidebarSelection = nil
        loadDemoChats()
        Task { @MainActor in
            await anonymousFreeUsage.loadAnonymousChats(into: chatStore) { !isAuthenticated }
        }
    }

    private func applyLaunchCommandIfNeeded() {
        guard !didApplyLaunchCommand else { return }
        didApplyLaunchCommand = true

        #if DEBUG
        let shouldStartNewChatForUITest = ProcessInfo.processInfo.arguments.contains("--ui-test-start-new-chat")
        let shouldStartFreshNewChatForUITest = ProcessInfo.processInfo.arguments.contains("--ui-test-fresh-new-chat")
        let shouldStartRecordingForUITest = ProcessInfo.processInfo.arguments.contains("--ui-test-start-recording")
        let shouldOpenLoginForUITest = ProcessInfo.processInfo.arguments.contains("--ui-test-open-login")
        #else
        let shouldStartNewChatForUITest = false
        let shouldStartFreshNewChatForUITest = false
        let shouldStartRecordingForUITest = false
        let shouldOpenLoginForUITest = false
        #endif

        if shouldOpenLoginForUITest && !isAuthenticated {
            authFlowState.reset()
            authFlowState.authMode = .login
            showAuthSheet = true
        } else if shouldStartRecordingForUITest {
            openNewChatRecordingScreen()
        } else if launchCommand?.action == .newChat {
            openFocusedNewChatScreen()
        } else if launchCommand?.action == .newWindow {
            openNewChatScreen()
        } else if shouldStartFreshNewChatForUITest {
            openNewChatScreen()
        } else if shouldStartNewChatForUITest {
            resumeNewChatScreen()
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-test-share-settings-chat") {
            let fixture = Chat(id: "ui-test-share-settings-chat", title: "Launch preparation",
                lastMessageAt: nil, createdAt: "2026-10-01T12:00:00Z", updatedAt: nil,
                isArchived: false, isPinned: false, appId: nil,
                chatSummary: "Coordinate the work and verify the outcome before completion.",
                encryptedTitle: nil, encryptedChatKey: nil, budgetSpent: 24)
            chatStore.performWithoutPersistence { chatStore.upsertChat(fixture) }
            openShareSettings(for: "ui-test-share-settings-chat")
        }
        #endif
    }

    private func runStartupTask() async {
        #if DEBUG
        // The synthetic Chat Settings route must not wait for public API
        // startup requests or import anonymous account data.
        if isChatSettingsUITestFixture {
            applyLaunchCommandIfNeeded()
            return
        }
        // The sidebar fixture owns synchronous local records and must not
        // wait for public startup or anonymous-account hydration.
        if ProcessInfo.processInfo.arguments.contains("--ui-test-workspace-sidebar-fixture") {
            if isChatNavigationUITestEnabled && isAuthenticated {
                await bootstrapAuthenticatedSession()
            } else {
                loadDemoChats()
                resumeNewChatScreen()
            }
            applyLaunchCommandIfNeeded()
            return
        }
        #endif
        if isAuthenticated {
            await bootstrapAuthenticatedSession()
            await loadAccountTopicPreferences()
        } else {
            // Unauthenticated: populate the sidebar, but keep the welcome/new-chat surface active.
            loadDemoChats()
            seedWelcomeRecentOverflowUITestStateIfNeeded()
            seedShellPerformanceUITestStateIfNeeded()
            resumeNewChatScreen()
            #if DEBUG
            // The explicit test route opens the genuine form independently
            // of anonymous status or history requests.
            if ProcessInfo.processInfo.arguments.contains("--ui-test-open-login") {
                applyLaunchCommandIfNeeded()
            }
            #endif
            await anonymousFreeUsage.refreshStatus()
            await anonymousFreeUsage.loadAnonymousChats(into: chatStore) { !isAuthenticated }
            // Fetch default daily inspirations (public endpoint, no auth required)
            Task { await syncInspirationToWidget() }
        }
        applyLaunchCommandIfNeeded()
        applyPendingQuickActionIfNeeded()
    }

    private func promoteAnonymousChatsAfterAuthentication(isCurrent: @escaping @MainActor () -> Bool) async {
        guard isCurrent(), let userId = authManager.currentUser?.id else { return }
        for _ in 0..<120 {
            guard isCurrent() else { return }
            if wsManager.connectionState == .connected {
                break
            }
            do { try await Task.sleep(nanoseconds: 250_000_000) } catch { return }
        }
        guard isCurrent() else { return }
        _ = await anonymousFreeUsage.promoteAnonymousChats(
            chatStore: chatStore,
            wsManager: wsManager,
            userId: userId,
            isCurrent: isCurrent
        )
    }

    private func applyPendingQuickActionIfNeeded() {
        guard let action = AppQuickActionCenter.shared.consumePendingAction() else { return }
        handleQuickAction(action)
    }

    private func handleViewChatActivity(_ activity: NSUserActivity) {
        if let chatId = activity.userInfo?["chatId"] as? String {
            selectedChatId = chatId
            showNewChat = false
        }
    }

    private func handleSpotlightActivity(_ activity: NSUserActivity) {
        guard let identifier = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String else { return }
        pendingSpotlightIdentifier = identifier
        consumePendingSpotlight()
    }

    private func consumePendingSpotlight() {
        guard isAuthenticated, !teamContext.isLoading, teamContext.loadedAccountID == authManager.currentUser?.id,
              let identifier = pendingSpotlightIdentifier else { return }
        pendingSpotlightIdentifier = nil
        guard let chatID = SpotlightIndexer.shared.chatID(for: identifier),
              let chat = chatStore.chat(for: chatID) ?? coreChatList.chat(for: chatID) ?? OfflineStore.shared.loadChat(id: chatID),
              isVisibleUserChat(chat), chat.teamId == nil || teamContext.teams.contains(where: { $0.id == chat.teamId && $0.canRead }) else { return }
        if chatStore.chat(for: chatID) == nil { chatStore.performWithoutPersistence { chatStore.upsertChats([chat]) } }
        handleSearchSelection(.init(chatId: chatID, messageId: nil, query: "", teamID: chat.teamId))
    }

    private var topStatusOverlay: some View {
        // Dismiss a legacy routine card; connection status lives beside profile.
        EmptyView().onAppear { ToastManager.shared.dismiss(dedupeKey: "network-connection-status") }
    }

    private func shellSwipeGesture(viewportSize: CGSize) -> some Gesture {
        // A shell-wide recognizer at 8pt can cancel taps on nested chat search
        // results while the keyboard is open. Edge swipes still exceed 45pt.
        DragGesture(minimumDistance: 45)
            .onChanged { updateShellSwipeProgress($0, viewportSize: viewportSize) }
            .onEnded { handleShellSwipe($0, viewportSize: viewportSize) }
    }

    private func updateShellSwipeProgress(_ value: DragGesture.Value, viewportSize: CGSize) {
        if ShellSwipePolicy.isCancelledByVerticalMovement(value.translation) {
            shellSwipeTarget = nil
            shellDragOffset = 0
            return
        }
        guard abs(value.translation.width) > abs(value.translation.height) * 1.2 else {
            shellDragOffset = 0
            return
        }
        switch currentShellSwipeTarget(for: value, viewportSize: viewportSize) {
        case .openChats:
            shellDragOffset = min(value.translation.width, min(viewportSize.width - 10, 390))
        case .closeChats:
            shellDragOffset = min(0, value.translation.width)
        case .openSettings:
            shellDragOffset = max(value.translation.width, -min(viewportSize.width - 40, 323))
        case .closeSettings:
            shellDragOffset = min(value.translation.width, min(viewportSize.width - 40, 323))
        case nil:
            shellDragOffset = 0
        }
    }

    private func handleShellSwipe(_ value: DragGesture.Value, viewportSize: CGSize) {
        defer {
            shellSwipeTarget = nil
            shellDragOffset = 0
        }
        guard !ShellSwipePolicy.isCancelledByVerticalMovement(value.translation),
              let target = currentShellSwipeTarget(for: value, viewportSize: viewportSize) else { return }
        let open = ShellSwipePolicy.shouldSettleOpen(
            target: target, translation: value.translation, viewportWidth: viewportSize.width
        )

        withAnimation(.easeInOut(duration: 0.24)) {
            switch target {
            case .openChats, .closeChats:
                isChatsPanelOpen = open
            case .openSettings, .closeSettings:
                showSettings = open
            }
        }
    }

    private func currentShellSwipeTarget(for value: DragGesture.Value, viewportSize: CGSize) -> ShellSwipeTarget? {
        if let shellSwipeTarget { return shellSwipeTarget }
        let target = ShellSwipePolicy.target(
            startLocation: value.startLocation,
            translation: value.translation,
            viewportSize: viewportSize,
            chatsOpen: isChatsPanelOpen,
            settingsOpen: showSettings,
            settingsSideBySide: isSettingsSideBySide(width: viewportSize.width)
        )
        shellSwipeTarget = target
        return target
    }

    private func activeAppChrome(viewportWidth: CGFloat) -> some View {
        let sideBySideSettingsWidth = resolvedSideBySideSettingsWidth(viewportWidth: viewportWidth)
        return VStack(spacing: 0) {
            OpenMatesWebHeader(
                viewportWidth: viewportWidth,
                viewportHeight: workspaceWindowFrame.height,
                isAuthenticated: shouldShowAuthenticatedHeaderAffordances || showAuthSheet,
                isChatsPanelOpen: isChatsPanelOpen,
                isSettingsOpen: showSettings,
                profileUserId: authManager.currentUser?.id,
                profileImageUrl: authManager.currentUser?.profileImageUrl,
                onToggleChats: { withAnimation(.easeInOut(duration: 0.2)) { isChatsPanelOpen.toggle() } },
                selectedWorkspace: selectedWorkspace,
            onSelectWorkspace: { selectWorkspace($0) },
                onNewChat: openNewChatScreen,
                showWorkspaceSwitcher: shouldShowWorkspaceSwitcher,
                onShareChat: {
                    if let selectedChatId {
                        openShareSettings(for: selectedChatId)
                    }
                },
                canShareChat: selectedChatId != nil,
                onOpenSettings: {
                    withAnimation(.easeInOut(duration: 0.3)) {
                        showSettings.toggle()
                    }
                },
                onOpenReferral: openReferralCodeSettings,
                onOpenAuth: { showAuthSheet = true },
                isSyncing: isAuthenticated && (wsManager.isPhasedSyncActive || isBackgroundSyncFlushInProgress),
                connectionManager: wsManager,
                connectionAuthenticated: isAuthenticated,
                connectionCheckingAuth: authManager.sessionValidationState == .validating,
                connectionAuthenticationPresented: isConnectionAuthenticationPresented,
                onReconnect: retryNativeConnection,
                onReturnToCallChat: { chatID in
                    selectedWorkspace = .chat; selectedChatId = chatID; showNewChat = false
                }
            )
            // Native short-keyboard adaptation: retain header/editor identity
            // while yielding the chrome's height to the keyboard-safe workspace.
            .fixedSize(horizontal: false, vertical: true)
            .frame(height: collapsesHeaderForKeyboard ? 0 : nil)
            // The workspace picker extends below this header's layout bounds.
            // Opacity and interaction suppression hide collapsed keyboard chrome
            // without clipping the dropdown in the normal reading layout.
            .opacity(collapsesHeaderForKeyboard ? 0 : 1)
            .allowsHitTesting(!collapsesHeaderForKeyboard)
            .disabled(collapsesHeaderForKeyboard)
            .accessibilityHidden(collapsesHeaderForKeyboard)
            // Accessibility measures this container from its overflowing
            // children, so the collapsed state carries its own identifier.
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(collapsesHeaderForKeyboard ? "main-app-web-header-collapsed" : "main-app-web-header")
            .accessibilityValue(headerKeyboardStateValue)
            .animation(workspaceReduceMotion ? nil : .easeInOut(duration: 0.15), value: collapsesHeaderForKeyboard)
            .zIndex(2)

            chatContainer {
                WorkspaceSettingsLayout(
                    windowWidth: currentViewportWidth,
                    windowFrame: workspaceWindowFrame,
                    isOpen: $showSettings,
                    dragOffset: MainAppLayoutParity.paneDragOffsets(
                        target: shellSwipeTarget,
                        dragOffset: shellDragOffset
                    ).settings
                ) {
                    shellContent
                } settings: {
                    settingsPanel(width: 323, closesOnExampleChatOpen: currentViewportWidth <= 1100)
                }
            }
        }
    }

    // MARK: - Web-style shell

    private func chatContainer<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            #if DEBUG
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: {
                if isUITestShellMetricsEnabled { workspaceContentFrame = $0 }
            }
            #endif
            .padding(.leading, .spacing5)
            .padding(.trailing, currentViewportWidth <= 600 ? .spacing5 : .spacing10)
            .padding(.top, .spacing5)
            .padding(.bottom, currentViewportWidth <= 600 ? .spacing5 : .spacing10)
    }

    private var chatContainerBottomPadding: CGFloat {
        #if os(iOS)
        .spacing1
        #else
        .spacing5
        #endif
    }

    private func resolvedSideBySideSettingsWidth(viewportWidth: CGFloat) -> CGFloat {
        guard isSettingsSideBySide(width: viewportWidth) else { return 0 }
        let settingsDragOffset = MainAppLayoutParity.paneDragOffsets(
            target: shellSwipeTarget,
            dragOffset: shellDragOffset
        ).settings
        return MainAppLayoutParity.sideBySideSettingsWidth(
            isOpen: showSettings,
            dragOffset: settingsDragOffset
        )
    }

    @ViewBuilder
    private var appOverlays: some View {
        if showExplore {
            appOverlay(title: AppStrings.explore, isPresented: $showExplore) {
                PublicChatListView()
            }
        }

        if showHiddenChats {
            appOverlay(title: AppStrings.hiddenChats, isPresented: $showHiddenChats) {
                if hiddenChatsUnlocked {
                    HiddenChatsListView(
                        onSelectChat: { chatId in
                            selectedChatId = chatId
                            showHiddenChats = false
                        },
                        onUnhideChat: { chatId in
                            unhideChat(chatId)
                        }
                    )
                } else {
                    HiddenChatsUnlockView(isUnlocked: $hiddenChatsUnlocked)
                }
            }
        }

        if showPairAuthorize, let pairToken {
            appOverlay(title: AppStrings.pairNewDevice, isPresented: $showPairAuthorize) {
                CLIPairAuthorizeView(token: pairToken)
            }
        }


        if showRenameAlert {
            renameOverlay
        }
    }

    // MARK: - Settings slide panel (web: slides from right, 323px wide, shadow)

    private func settingsPanel(width: CGFloat, closesOnExampleChatOpen: Bool) -> some View {
        Group {
        if settingsEmbedShareTarget == nil, let chatID = settingsShareChatId, let chat = chatStore.chat(for: chatID) {
            ChatSettingsView(
                chat: chat,
                messages: chatStore.messages(for: chatID),
                embeds: chatStore.embeds(for: chatID),
                accountID: authManager.currentUser?.id,
                isExample: publicChatGroup(for: chatID) != nil,
                exampleUsageLoader: { PublicChatUsageCatalog.rows(chatID: chatID) },
                exampleFileLoader: { PublicChatFileCatalog.rows(chatID: chatID) },
                onBack: { settingsShareChatId = nil },
                isPreview: isChatSettingsUITestFixture,
                initialTab: settingsChatInitialTab,
                viewportWidth: currentViewportWidth
            )
            .id(chat.id)
        } else {
        SettingsView(
            reportIssuePrefill: reportIssuePrefill,
            referralCodeRequest: referralCodeRequest,
            shareChatId: settingsShareChatId,
            embedShareTarget: settingsEmbedShareTarget,
            messageSettingsTarget: messageSettingsTarget,
            forkContext: settingsForkContext,
            projectID: settingsProjectID,
            teamContext: teamContext,
            deepLinkPath: settingsDeepLinkPath,
            deepLinkRequest: settingsDeepLinkRequest,
            viewportWidth: currentViewportWidth,
            onClose: {
                withAnimation(.easeInOut(duration: 0.3)) {
                    showSettings = false
                }
            },
            onOpenExampleChat: { chatId in
                selectedChatId = chatId
                showNewChat = false
                if closesOnExampleChatOpen {
                    withAnimation(.easeInOut(duration: 0.3)) { showSettings = false }
                }
            },
            memoriesEmbedRecords: loadedSettingsMemoryEmbeds,
            usageContext: settingsBillingUsageContext,
            onOpenMemoryEmbed: openSettingsMemoryEmbed
        )
        }
        }
        .environmentObject(authManager)
        .environmentObject(themeManager)
        .environmentObject(chatStore)
        #if os(iOS)
        .environment(\.phoneWatchPairBridge, phoneWatchLoginBridge)
        #endif
        .frame(width: width)
        .frame(maxHeight: .infinity)
        .background(Color.grey20)
        .clipShape(RoundedRectangle(cornerRadius: activeChatContainerRadius))
        .shadow(color: .black.opacity(0.25), radius: 12, x: 0, y: 0)
    }

    // Billing uses the same scoped store and exact-target navigation as search.
    // Specification: specifications/features/billing/specification.yml
    // Assertions: billing.usage.landing-complete, billing.surface.semantic-parity
    private var settingsBillingUsageContext: BillingUsageContext {
        let owner = authManager.currentUser?.id
        let scope = OfflineStore.shared.scopeGeneration
        let server = ServerProfile.current()
        let team = teamContext.snapshot
        let current: () -> Bool = {
            isAuthenticated && authManager.currentUser?.id == owner && owner != nil
                && OfflineStore.shared.scopeGeneration == scope
                && ServerProfile.current() == server && teamContext.isCurrent(team)
        }
        return BillingUsageContext(hiddenChatsUnlocked: hiddenChatsUnlocked,
            chat: { id in
                guard current() else { return nil }
                return chatStore.chat(for: id) ?? OfflineStore.shared.loadChat(id: id)
            }, messages: { id in
                guard current() else { return [] }
                let live = chatStore.messages(for: id)
                return live + OfflineStore.shared.loadMessages(chatId: id)
            }, embeds: { id in
                guard current() else { return [] }
                let live = chatStore.embeds(for: id)
                return live + OfflineStore.shared.loadEmbeds(chatId: id)
            }, openTarget: { target in
                guard current() else { return }
                let chatID: String
                switch target {
                case .message(let id, _), .embed(let id, _): chatID = id
                }
                guard let chat = chatStore.chat(for: chatID) ?? OfflineStore.shared.loadChat(id: chatID),
                      ActiveChatsWidgetNavigationPolicy.canOpen(chat, teamID: chat.teamId,
                          hiddenUnlocked: hiddenChatsUnlocked),
                      chat.teamId == nil || teamContext.teams.contains(where: { $0.id == chat.teamId && $0.canRead }) else { return }
                if chatStore.chat(for: chatID) == nil {
                    chatStore.performWithoutPersistence { chatStore.upsertChats([chat]) }
                }
                let messageID: String?
                switch target {
                case .message(_, let id):
                    let rows = chatStore.messages(for: chatID) + OfflineStore.shared.loadMessages(chatId: chatID)
                    guard let row = rows.first(where: { $0.id == id || $0.serverMessageId == id }) else { return }
                    messageID = row.id
                case .embed(_, let id):
                    let records = chatStore.embeds(for: chatID) + OfflineStore.shared.loadEmbeds(chatId: chatID)
                    guard records.contains(where: { $0.id == id }) else { return }
                    pendingExternalEmbedOpen = .init(chatId: chatID, embedId: id)
                    messageID = nil
                }
                showSettings = false
                handleSearchSelection(.init(chatId: chatID, messageId: messageID, query: "", teamID: chat.teamId))
            })
    }

    private var loadedSettingsMemoryEmbeds: [String: EmbedRecord] {
        guard isAuthenticated else { return [:] }
        // Only already-decrypted records in this account's active ChatStore.
        // Memories never installs keys or silently fetches another chat's data.
        return chatStore.chats.reduce(into: [:]) { records, chat in
            for embed in chatStore.embeds(for: chat.id) { records[embed.id] = embed }
        }
    }

    private func openSettingsMemoryEmbed(_ embed: EmbedRecord) {
        guard isAuthenticated,
              let chat = chatStore.chats.first(where: { chat in
                  chatStore.embeds(for: chat.id).contains(where: { $0.id == embed.id })
              }) else { return }
        pendingExternalEmbedOpen = .init(chatId: chat.id, embedId: embed.id)
        openWorkspaceChat(chat.id)
        showSettings = false
    }

    private func openSettingsDeepLink(_ path: String) {
        settingsForkContext = nil
        settingsEmbedShareTarget = nil
        let route = SettingsDeepLinkRoute(path)
        settingsDeepLinkPath = route.path
        settingsDeepLinkRequest += 1
        reportIssuePrefill = nil
        settingsShareChatId = nil
        messageSettingsTarget = nil
        settingsProjectID = nil
        if route.requiresAuthentication, !isAuthenticated {
            showSettings = false
            showAuthSheet = true
            return
        }
        showAuthSheet = false
        showSettings = true
    }

    private func openReportIssue(prefill: ReportIssuePrefill) {
        settingsForkContext = nil
        settingsEmbedShareTarget = nil
        settingsShareChatId = nil
        settingsProjectID = nil
        settingsDeepLinkPath = nil
        messageSettingsTarget = nil
        reportIssuePrefill = prefill
        withAnimation(.easeInOut(duration: 0.3)) {
            showSettings = true
        }
    }

    private func openReferralCodeSettings() {
        settingsForkContext = nil
        settingsEmbedShareTarget = nil
        settingsShareChatId = nil
        settingsProjectID = nil
        settingsDeepLinkPath = nil
        messageSettingsTarget = nil
        referralCodeRequest += 1
        withAnimation(.easeInOut(duration: 0.3)) {
            showSettings = true
        }
    }

    private func openShareSettings(for chatId: String) {
        openChatSettings(for: chatId, tab: .share)
    }

    private func openForkSettings(_ context: NativeMessageForkContext) {
        settingsShareChatId = nil
        settingsEmbedShareTarget = nil
        settingsDeepLinkPath = nil
        messageSettingsTarget = nil
        settingsProjectID = nil
        reportIssuePrefill = nil
        settingsForkContext = context
        withAnimation(.easeInOut(duration: 0.3)) { showSettings = true }
    }

    private func openEmbedShareSettings(_ target: EmbedShareSettingsTarget) {
        settingsShareChatId = nil
        settingsDeepLinkPath = nil
        messageSettingsTarget = nil
        settingsProjectID = nil
        reportIssuePrefill = nil
        settingsEmbedShareTarget = target
        withAnimation(.easeInOut(duration: 0.3)) { showSettings = true }
    }

    private func openChatSettings(for chatId: String, tab: ChatSettingsTab = .plan) {
        settingsForkContext = nil
        settingsEmbedShareTarget = nil
        settingsDeepLinkPath = nil
        messageSettingsTarget = nil
        selectedChatId = chatId
        settingsChatInitialTab = tab
        settingsShareChatId = chatId
        actionChat = nil
        withAnimation(.easeInOut(duration: 0.3)) {
            showSettings = true
        }
    }

    private var isChatSettingsUITestFixture: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.arguments.contains("--ui-test-share-settings-chat")
        #else
        return false
        #endif
    }

    private func openAssistantMessageSettings(_ target: AssistantMessageSettingsTarget) {
        settingsForkContext = nil
        settingsEmbedShareTarget = nil
        reportIssuePrefill = nil
        settingsShareChatId = nil
        messageSettingsTarget = target
        withAnimation(.easeInOut(duration: 0.3)) {
            showSettings = true
        }
    }

    /// Public/example chats already have a stable web route and can be shared
    /// without opening authenticated chat-sharing settings.
    private func sharePublicChat(_ chatId: String) {
        Task {
            let webURL = await APIClient.shared.webAppURL
            let encodedChatId = chatId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? chatId
            guard let shareURL = URL(string: "\(webURL.absoluteString)#chat-id=\(encodedChatId)") else { return }
            #if os(iOS)
            let activity = UIActivityViewController(activityItems: [shareURL], applicationActivities: nil)
            guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
                  let presenter = scene.windows.first(where: \.isKeyWindow)?.rootViewController else { return }
            presenter.present(activity, animated: true)
            #elseif os(macOS)
            let picker = NSSharingServicePicker(items: [shareURL])
            picker.show(relativeTo: .zero, of: NSApp.keyWindow?.contentView ?? NSView(), preferredEdge: .minY)
            #endif
        }
    }

    private func settingsSlidePanel(viewportWidth: CGFloat) -> some View {
        ZStack(alignment: .trailing) {
            // Dimmed backdrop — web: .active-chat-container.dimmed opacity 0.3
            if showSettings {
                Color.black.opacity(0.35)
                    .ignoresSafeArea()
                    .onTapGesture { withAnimation(.easeInOut(duration: 0.3)) { showSettings = false } }
                    .transition(.opacity)
            }

            // Settings panel — web: 323px, fixed right, translateX slide
            let panelWidth = min(viewportWidth - 40, 323)
            let settingsDragOffset = MainAppLayoutParity.paneDragOffsets(
                target: shellSwipeTarget,
                dragOffset: shellDragOffset
            ).settings
            let dragReveal = !showSettings
                ? max(0, -settingsDragOffset)
                : max(0, panelWidth - settingsDragOffset)
            if showSettings || dragReveal > 0 {
                HStack(spacing: 0) {
                    Spacer(minLength: 0)
                    settingsPanel(width: panelWidth, closesOnExampleChatOpen: true)
                        .offset(x: showSettings
                            ? max(0, settingsDragOffset)
                            : max(0, panelWidth + settingsDragOffset))
                }
                .transition(.move(edge: .trailing))
            }
        }
        .animation(.easeInOut(duration: 0.3), value: showSettings)
    }

    private func appOverlay<Content: View>(
        title: String,
        isPresented: Binding<Bool>,
        maxWidth: CGFloat = 760,
        maxHeight: CGFloat = 760,
        showHeader: Bool = true,
        @ViewBuilder content: () -> Content
    ) -> some View {
        ZStack {
            Color.black.opacity(0.35)
                .ignoresSafeArea()
                .onTapGesture {
                    isPresented.wrappedValue = false
                }

            VStack(spacing: 0) {
                if showHeader {
                    HStack(spacing: .spacing4) {
                        Text(title)
                            .font(.omH3)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.fontPrimary)
                        Spacer()
                        OMIconButton(icon: "close", label: AppStrings.close, size: 34) {
                            isPresented.wrappedValue = false
                        }
                    }
                    .padding(.spacing6)
                    .background(Color.grey0)
                }

                content()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(maxWidth: maxWidth, maxHeight: maxHeight)
            .background(Color.grey0)
            .clipShape(RoundedRectangle(cornerRadius: .radius8))
            .overlay(
                RoundedRectangle(cornerRadius: .radius8)
                    .stroke(Color.grey20, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.18), radius: 24, x: 0, y: 12)
            .padding(.spacing8)
        }
    }

    private var renameOverlay: some View {
        ZStack {
            Color.black.opacity(0.35)
                .ignoresSafeArea()
                .onTapGesture {
                    showRenameAlert = false
                }

            VStack(alignment: .leading, spacing: .spacing5) {
                HStack {
                    Text(AppStrings.renameChat)
                        .font(.omH3)
                        .fontWeight(.semibold)
                        .foregroundStyle(Color.fontPrimary)
                    Spacer()
                    OMIconButton(icon: "close", label: AppStrings.cancel, size: 34) {
                        showRenameAlert = false
                    }
                }

                TextField(AppStrings.chatTitle, text: $renameChatTitle)
                    .textFieldStyle(OMTextFieldStyle())

                HStack(spacing: .spacing3) {
                    Button(AppStrings.cancel) {
                        showRenameAlert = false
                    }
                    .buttonStyle(OMSecondaryButtonStyle())

                    Button(AppStrings.rename) {
                        submitRename()
                    }
                    .buttonStyle(OMPrimaryButtonStyle())
                }
            }
            .padding(.spacing6)
            .frame(maxWidth: 420)
            .background(Color.grey0)
            .clipShape(RoundedRectangle(cornerRadius: .radius8))
            .overlay(
                RoundedRectangle(cornerRadius: .radius8)
                    .stroke(Color.grey20, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.18), radius: 24, x: 0, y: 12)
            .padding(.spacing8)
        }
    }

    @ViewBuilder
    private var shellContent: some View {
        ZStack {
            if showAuthSheet { authContent } else { detailContent }
        }
        .animation(workspaceReduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.3), value: selectedChatId)
        .animation(workspaceReduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.3), value: showNewChat)
    }

    private var authContent: some View {
        AuthFlowView(onBackToDemo: {
            authFlowState.reset()
            showAuthSheet = false
            openNewChatScreen()
        }, flowState: authFlowState)
        .environmentObject(authManager)
    }

    @ViewBuilder
    private var detailContent: some View {
        if let link = workflowTemplateLink, let accountID = authManager.currentUser?.id, isAuthenticated {
            let scope = sidebarAccountScope
            ScrollView {
                VStack(alignment: .leading, spacing: .spacing4) {
                    HStack {
                        Spacer()
                        OMIconButton(icon: "close", label: AppStrings.cancel, size: 32) {
                            workflowTemplateLink = nil
                            Task { await loadSelectedWorkspace() }
                        }
                    }
                    WorkflowTemplateImportPanel(templateId: link.templateID,
                        fragmentKey: link.fragmentKey, accountId: accountID,
                        onImported: { _ in
                            guard sidebarAccountScope == scope, workflowTemplateLink == link else { return }
                            await workflowStore.load(accountId: accountID)
                        },
                        onEnabled: { workflow in
                            guard sidebarAccountScope == scope, authManager.currentUser?.id == accountID,
                                  workflowTemplateLink == link else { return }
                            workflowTemplateLink = nil
                            await workflowStore.load(accountId: accountID)
                            guard sidebarAccountScope == scope, selectedWorkspace == .workflows else { return }
                            await workflowStore.select(id: workflow.id)
                        })
                }
                .frame(maxWidth: 680)
                .padding(.horizontal, .spacing4)
                .padding(.top, .spacing8)
                .padding(.bottom, .spacing12)
                .frame(maxWidth: .infinity)
            }
            .background(Color.grey0)
            .id("workflow-template-\(accountID)-\(OfflineStore.shared.scopeGeneration)")
            .accessibilityIdentifier("workflow-template-share-page")
        } else if selectedWorkspace == .apps {
            AppsWorkspaceView(store: appsStore,
                greetingName: authManager.currentUser?.username ?? "",
                onOpenWorkflow: { openWorkspaceWorkflow($0) },
                onOpenExampleChat: openWorkspaceChat,
                onOpenSettings: openSettingsDeepLink,
                onReportIssue: { openReportIssue(prefill: .init(title: AppStrings.apps, category: "bug")) },
                onSignup: { showAuthSheet = true })
        } else if selectedWorkspace == .workflows {
            WorkflowWorkspaceView(store: workflowStore, authManager: authManager,
                onReportIssue: { openReportIssue(prefill: .init(title: AppStrings.workflows, category: "bug")) },
                chatChoices: workflowChatChoices)
        } else if selectedWorkspace == .projects {
            ProjectsWorkspaceView(store: projectsStore, chatStore: chatStore, hydrateProjectChat: hydrateProjectChat,
                processingChatIDs: sidebarActivity.processingIDs, tasksStore: projectTasksStore,
                greetingName: authManager.currentUser?.username ?? "there",
                // Today's inspirations; the view keeps the unopened Projects ones (web ZSN8N).
                inspirations: visibleDailyInspirations,
                onOpenChat: openWorkspaceChat,
                onOpenWorkflow: { openWorkspaceWorkflow($0) },
                onOpenPlan: { openWorkspaceTasks(planID: $0) },
                onOpenTasks: { openWorkspaceTasks(projectID: $0) },
                onOpenEmbed: openProjectEmbed,
                onOpenSettings: openProjectSettings,
                onReportIssue: { _ in openReportIssue(prefill: .init(title: AppStrings.projects, category: "bug")) })
            .task(id: "\(authManager.currentUser?.id ?? "")|\(OfflineStore.shared.scopeGeneration)|\(teamContext.contextEpoch)|\(projectsStore.selectedProjectID ?? "")") {
                #if DEBUG
                // Existing signed-out full-shell fixture: use the separate
                // Project board store without a component-preview route.
                if ProcessInfo.processInfo.arguments.contains("--ui-test-workspace-sidebar-fixture") {
                    if let projectID = projectsStore.selectedProjectID {
                        projectTasksStore.installPreview(projectID: projectID)
                    } else {
                        projectTasksStore.reset(accountID: nil)
                    }
                    return
                }
                #endif
                let context = teamContext.snapshot
                guard isAuthenticated, let accountID = authManager.currentUser?.id,
                      let projectID = projectsStore.selectedProjectID,
                      teamContext.isCurrent(context) else {
                    projectTasksStore.reset(accountID: authManager.currentUser?.id)
                    return
                }
                // This store is separate from the global Tasks workspace. A
                // Project's board selection cannot alter its global filters.
                await projectTasksStore.load(accountID: accountID, projectID: projectID,
                    teamID: context.teamID)
            }
        } else if selectedWorkspace == .tasks {
            TasksWorkspaceView(store: tasksStore, composerFocusRequestID: taskComposerFocusRequestID,
                onOpenProject: openWorkspaceProject, onOpenChat: openWorkspaceChat,
                onOpenWorkflowRun: { openWorkspaceWorkflow($0, runID: $1) },
                onReportIssue: { openReportIssue(prefill: .init(title: AppStrings.tasks, category: "bug")) })
        } else if showNewChat || selectedChatId == nil {
            NewChatWelcomeView(
                isIncognito: incognitoManager.isEnabled,
                inspirations: visibleDailyInspirations,
                inspirationScope: dailyInspirationScope,
                isAuthenticated: isAuthenticated || isWelcomeRecentOverflowUITestEnabled,
                currentUser: authManager.currentUser,
                chats: welcomeContinuationChats,
                composerSearchStore: chatStore,
                prepareComposerSearchMetadata: { await prepareSearchMetadata(forComposer: true) },
                totalChatCount: totalChatCount,
                serverSuggestions: syncedNewChatSuggestions,
                accountInterestTagIds: accountInterestTagIds,
                restoreExistingNewChatDraft: launchCommand == nil,
                freshSessionRequest: freshNewChatRequest,
                focusRequest: newChatFocusRequest,
                recordRequest: newChatRecordRequest,
                cameraCaptureRequest: newChatCameraCaptureRequest,
                isSettingsOpen: currentViewportWidth > 1100 && showSettings,
                onCompactKeyboardEligibilityChange: { eligible in
                    if welcomeComposerKeyboardEligible != eligible { welcomeComposerKeyboardEligible = eligible }
                },
                onReportIssue: { openReportIssue(prefill: .init(title: "", category: "bug")) },
                onCreateChatWithMessage: { message, piiMappings, composerEmbeds, speechScope, draftID in
                    let now = ChatSendPipeline.isoString(from: Date())
                    if incognitoManager.isEnabled {
                        let chatId = makeTransientChat(isIncognito: true)
                        let chat = chatStore.chat(for: chatId)
                        if let chat {
                            let result = ChatSendPipeline().makeLocalIncognitoUserMessage(
                                content: message,
                                in: chat,
                                existingMessages: [],
                                piiMappings: piiMappings
                            )
                            chatStore.performWithoutPersistence {
                                chatStore.upsertChat(result.chat)
                                chatStore.appendMessage(result.message, to: chatId)
                            }
                            try await ChatSendPipeline().sendIncognitoUserMessage(
                                message: result.message,
                                in: result.chat,
                                historyMessages: [result.message],
                                wsManager: wsManager
                            )
                        }
                        return chatId
                    } else if isAuthenticated {
                        let chatId = draftID
                        #if DEBUG
                        if ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-send-stage") {
                            print("[WelcomeSendStage] speech-transfer-start")
                        }
                        #endif
                        try await AssistantSpeechAppRuntime.shared.transferDraft(from: speechScope, to: chatId)
                        #if DEBUG
                        if ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-send-stage") {
                            print("[WelcomeSendStage] speech-transfer-returned")
                        }
                        #endif
                        let chat = Chat(
                            id: chatId,
                            title: nil,
                            lastMessageAt: nil,
                            createdAt: now,
                            updatedAt: now,
                            isArchived: false,
                            isPinned: false,
                            appId: nil,
                            encryptedTitle: nil,
                            encryptedChatKey: nil,
                            messagesV: 0,
                            titleV: 0,
                            draftV: 0
                        )
                        if CoreChatActions.shared.isAttached {
                            let records = composerEmbeds.compactMap { CoreSendMapping.embedRecord(from: $0) }
                            guard records.count == composerEmbeds.count else {
                                throw CoreChatActionsError.noCore
                            }
                            let options = CoreSendMapping.options(
                                reservedChatId: chatId,
                                embeds: records,
                                piiMappings: ChatSendPipeline().combinedPIIMappings(
                                    textMappings: piiMappings,
                                    composerEmbeds: composerEmbeds
                                )
                            )
                            chatStore.performWithoutPersistence { chatStore.upsertChat(chat) }
                            let acceptance = await CoreChatActions.shared.startTurn(
                                .send(text: message, options: options), chatId: nil
                            ) { _ in }
                            switch acceptance {
                            case .accepted:
                                // `.accepted` means the server admitted the message (old path: confirmHaptic).
                                NativeHaptics.shared.confirmed(.messageAccepted, id: chatId,
                                                               scope: wsManager.messageHapticScope)
                                return chatId
                            case .rejected(let failure): throw failure
                            case .cancelled: throw CancellationError()
                            case .noCore: throw CoreChatActionsError.noCore
                            }
                        }
                        let result = try await ChatSendPipeline().sendUserMessage(
                            content: message,
                            in: chat,
                            existingMessages: [],
                            wsManager: wsManager,
                            chatStore: chatStore,
                            waitForRemoteSend: true,
                            waitForInferenceReceipt: true,
                            confirmHaptic: true,
                            composerEmbeds: composerEmbeds,
                            piiMappings: ChatSendPipeline().combinedPIIMappings(
                                textMappings: piiMappings,
                                composerEmbeds: composerEmbeds
                            )
                        )
                        return result.chat.id
                    }
                    return try await anonymousFreeUsage.createAnonymousChatWithMessage(
                        message,
                        now: now,
                        chatStore: chatStore,
                        piiMappings: piiMappings
                    )
                },
                onChatCreated: { chatId in
                    selectedChatId = chatId
                    showNewChat = false
                },
                onDraftPersisted: { chatId, wasFocused in
                    #if DEBUG
                    if isFixtureNavigationDiagnosticEnabled { fixtureDraftAdoptionRequestCount += 1 }
                    #endif
                    guard showNewChat, selectedChatId == nil,
                          chatStore.chat(for: chatId)?.hasNonEmptyDraft == true else {
                        #if DEBUG
                        if isFixtureNavigationDiagnosticEnabled { fixtureDraftAdoptionRejectedCount += 1 }
                        #endif
                        return false
                    }
                    #if DEBUG
                    if isFixtureNavigationDiagnosticEnabled { fixtureDraftAdoptionAcceptedCount += 1 }
                    #endif
                    DraftService.shared.releaseNewChatDraftId(ifMatches: chatId)
                    if wasFocused { chatInputFocusRequest += 1 }
                    selectedChatId = chatId
                    showNewChat = false
                    return true
                },
                onOpenChat: { chatId in
                    NativeStartupTimings.beginChat(chatId)
                    chatInputFocusRequest = 0
                    presentChatRoute(chatId)
                },
                onShowChatActions: { chatId in
                    actionChat = chatStore.chat(for: chatId)
                },
                onShowAllChats: {
                    #if DEBUG
                    if isFixtureNavigationDiagnosticEnabled { fixtureWelcomeBrowseCallbackCount += 1 }
                    #endif
                    showSearch = false
                    isChatsPanelOpen = false
                },
                onSearchChats: openSearchOverlay,
                onBrowseMetadataChanged: { ids in
                    welcomeGridMetadataIDs = ids
                    if ids != nil {
                        Task {
                            await decryptVisibleChatMetadata(reason: "welcomeGrid")
                            await installDelayedWelcomeFixtureKeysIfNeeded(ids: ids ?? [])
                        }
                    }
                },
                prepareBrowseSearchMetadata: { await prepareSearchMetadata(forWelcomeGrid: true) },
                onInspirationViewed: { inspirationId in
                    guard isAuthenticated else { return }
                    Task {
                        do {
                            try await wsManager.send(
                                WSOutboundMessage(
                                    type: "inspiration_viewed",
                                    payload: ["inspiration_id": inspirationId]
                                )
                            )
                        } catch {
                            print("[MainApp] Failed to mark inspiration viewed: \(error)")
                        }
                    }
                },
                onOpenAuth: { showAuthSheet = true },
                activeChatID: selectedChatId,
                activeChatIDs: startRowActiveChatIDs,
                canSendAnonymously: anonymousFreeUsage.canSendAnonymously,
                prefillText: newChatPrefillText,
                prefillRequest: newChatPrefillRequest,
                onPrefillConsumed: { newChatPrefillText = nil },
                onStartVoiceCall: isAuthenticated && !incognitoManager.isEnabled && teamContext.teamID == nil ? { draftID in
                    guard let id = UUID(uuidString: draftID), nativeVoiceCalls.canStart(chat: chatStore.chat(for: draftID)) else { return }
                    let openingRequest = freshNewChatRequest
                    if let existing = chatStore.chat(for: draftID), existing.encryptedChatKey != nil {
                        await nativeVoiceCalls.start(.existing(chatID: draftID))
                    } else {
                        await nativeVoiceCalls.start(.newPersonal(chatID: id, mateCategory: "general_knowledge"))
                    }
                    if nativeVoiceCalls.coordinator?.boundChatID == draftID, freshNewChatRequest == openingRequest,
                       selectedChatId == nil || selectedChatId == draftID {
                        selectedChatId = draftID; showNewChat = false
                    }
                } : nil
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat-workspace-welcome")
        } else if isAuthenticated, let chatId = selectedChatId {
            let isPublic = publicChatGroup(for: chatId) != nil
            let headerActions = MainAppChatHeaderActionPolicy.actions(isPublic: isPublic)
            let historyReady = pendingHistoryPresentationChatID != chatId
            let coreRow = isPublic ? nil : coreChatList.chat(for: chatId)
            let initialChat = isPublic ? nil : chatStore.chat(for: chatId) ?? coreRow
            let startsCoreHistoryDuringPresentation = CoreChatWindow.shared.isAttached && coreRow != nil
            let neighbors = chatNavigationActions(for: chatId)
            let initialWindow: [Message] = isPublic || !historyReady ? [] : ChatHistoryWindowPolicy.initialMessages(
                chatStore.messages(for: chatId), anchor: initialChat?.lastVisibleMessageId)
            ChatView(
                chatId: chatId,
                projectReviewOwnerID: isPublic ? nil : windowRuntimeID,
                bannerState: chatStore.chat(for: chatId).map { WelcomeScreenState.isDraftOnly($0, draftPreview: DraftService.shared.displayDraftPreviews[$0.id]) } == true
                    ? nil : isPublic ? demoBannerState(for: chatId) : nil,
                bannerCreatedAt: nil,
                initialChat: initialChat,
                initialMessages: initialWindow,
                historyPresentationReady: historyReady,
                startsCoreHistoryDuringPresentation: startsCoreHistoryDuringPresentation,
                initialEmbeds: isPublic || !historyReady ? [] : chatStore.initialEmbedsForVisibleWindow(for: chatId, messages: initialWindow),
                wsManager: wsManager,
                chatStore: chatStore,
                inputFocusRequest: chatInputFocusRequest,
                cameraCaptureRequest: chatCameraCaptureRequest,
                prepareComposerSearchMetadata: { await prepareSearchMetadata(forComposer: true) },
                searchTarget: searchSelection?.chatId == chatId ? searchSelection : nil,
                initialEmbedId: pendingExternalEmbedOpen?.chatId == chatId ? pendingExternalEmbedOpen?.embedId : nil,
                isSettingsOpen: currentViewportWidth > 1100 && showSettings,
                onShareChat: {
                    switch headerActions.shareDestination {
                    case .publicLink:
                        sharePublicChat(chatId)
                    case .ownerSettings:
                        openShareSettings(for: chatId)
                    }
                },
                onOpenForkSettings: openForkSettings,
                onOpenEmbedShareSettings: openEmbedShareSettings,
                onOpenChatSettings: headerActions.exposesOwnerSettings ? {
                    openChatSettings(for: chatId)
                } : nil,
                onCloseChat: {
                    #if DEBUG
                    if isFixtureNavigationDiagnosticEnabled {
                        fixtureCloseRequestCount += 1
                        fixtureCloseSource = chatId
                    }
                    #endif
                    guard selectedChatId == chatId else {
                        #if DEBUG
                        if isFixtureNavigationDiagnosticEnabled { fixtureCloseRejectedCount += 1 }
                        #endif
                        return
                    }
                    closeChatToWorkspaceLanding()
                },
                onPreviousChat: neighbors.previous,
                onNextChat: neighbors.next,
                onOpenPublicChat: openPublicChat,
                onOpenChat: { chatID in
                    NativeStartupTimings.beginChat(chatID)
                    chatInputFocusRequest = 0
                    selectedChatId = chatID
                    showNewChat = false
                },
                onNewChat: openNewChatScreen,
                onReportIssue: openReportIssue,
                onOpenMateSettings: { id in openAssistantMessageSettings(.mate(id)) },
                onOpenModelSettings: { id in openAssistantMessageSettings(.model(id)) },
                onScrollPositionChanged: { messageId in
                    sendScrollPositionUpdate(chatId: chatId, messageId: messageId)
                },
                onFinalMessagesVisible: { messageIds in
                    await reportVisibleChatMessages(chatId: chatId, messageIds: messageIds)
                },
                onInitialEmbedOpened: { embedId in
                    if pendingExternalEmbedOpen == PendingExternalEmbedOpen(chatId: chatId, embedId: embedId) {
                        pendingExternalEmbedOpen = nil
                    }
                }
            )
            .id(chatId)
            .transition(workspaceReduceMotion ? .opacity : .move(edge: .bottom))
        } else if !isAuthenticated, let chatId = selectedChatId {
            let isAnonymous = anonymousFreeUsage.isAnonymousChat(chatId)
            let neighbors = chatNavigationActions(for: chatId)
            let initialWindow = isAnonymous ? ChatHistoryWindowPolicy.initialMessages(
                chatStore.messages(for: chatId), anchor: chatStore.chat(for: chatId)?.lastVisibleMessageId) : []
            ChatView(
                chatId: chatId,
                bannerState: isAnonymous ? nil : demoBannerState(for: chatId),
                bannerCreatedAt: nil,
                initialChat: isAnonymous ? chatStore.chat(for: chatId) : nil,
                initialMessages: initialWindow,
                chatStore: chatStore,
                inputFocusRequest: chatInputFocusRequest,
                cameraCaptureRequest: chatCameraCaptureRequest,
                prepareComposerSearchMetadata: { await prepareSearchMetadata(forComposer: true) },
                searchTarget: searchSelection?.chatId == chatId ? searchSelection : nil,
                initialEmbedId: pendingExternalEmbedOpen?.chatId == chatId ? pendingExternalEmbedOpen?.embedId : nil,
                isSettingsOpen: currentViewportWidth > 1100 && showSettings,
                onShareChat: { sharePublicChat(chatId) },
                onOpenForkSettings: openForkSettings,
                onOpenEmbedShareSettings: openEmbedShareSettings,
                onCloseChat: {
                    guard selectedChatId == chatId else { return }
                    closeChatToWorkspaceLanding()
                },
                onPreviousChat: neighbors.previous,
                onNextChat: neighbors.next,
                onOpenPublicChat: openPublicChat,
                onNewChat: openNewChatScreen,
                onReportIssue: openReportIssue,
                onOpenMateSettings: { id in openAssistantMessageSettings(.mate(id)) },
                onOpenModelSettings: { id in openAssistantMessageSettings(.model(id)) },
                onInitialEmbedOpened: { embedId in
                    if pendingExternalEmbedOpen == PendingExternalEmbedOpen(chatId: chatId, embedId: embedId) {
                        pendingExternalEmbedOpen = nil
                    }
                }
            )
            .id(chatId)
            .transition(workspaceReduceMotion ? .opacity : .move(edge: .bottom))
        }
    }

    // MARK: - Chat navigation (prev/next)
    // Web: chatNavigationStore — navigatePrev/navigateNext switch to adjacent chat in sidebar list.

    /// Ordered chat list matching the currently rendered sidebar sections.
    private var orderedChatIds: [String] {
        visibleSidebarChatIds
    }

    /// Track the slide separately from the shared core's selected-chat read.
    /// The legacy Swift history inputs are prepared after the slide settles.
    private func presentChatRoute(_ chatID: String) {
        coreChatList.pauseBackgroundHistoryPreparation()
        guard !RetiredIntroChatPolicy.excludes(chatID) else {
            selectedChatId = nil; showNewChat = true; pendingHistoryPresentationChatID = nil
            return
        }
        #if DEBUG
        if isFixtureNavigationDiagnosticEnabled {
            fixtureRouteCount += 1
            fixtureRouteTarget = chatID
        }
        #endif
        historyPresentationGeneration = UUID()
        let generation = historyPresentationGeneration
        if workspaceReduceMotion || completedHistoryPresentations.contains(chatID) || selectedChatId == chatID {
            pendingHistoryPresentationChatID = nil
            completedHistoryPresentations.insert(chatID)
            selectedChatId = chatID
            #if DEBUG
            if isFixtureNavigationDiagnosticEnabled { fixtureRouteResult = selectedChatId ?? "nil" }
            #endif
            showNewChat = false
            return
        }
        pendingHistoryPresentationChatID = chatID
        withAnimation(.timingCurve(0.25, 0.1, 0.25, 1, duration: 0.3), completionCriteria: .removed) {
            selectedChatId = chatID
            #if DEBUG
            if isFixtureNavigationDiagnosticEnabled { fixtureRouteResult = selectedChatId ?? "nil" }
            #endif
            showNewChat = false
        } completion: {
            guard generation == historyPresentationGeneration, selectedChatId == chatID else { return }
            completedHistoryPresentations.insert(chatID)
            pendingHistoryPresentationChatID = nil
        }
    }

    /// Previous/next actions for the open chat from one sidebar projection.
    /// Each `orderedChatIds` read re-filters every chat in the account, so the
    /// header's two buttons share a single read per body pass.
    private func chatNavigationActions(for chatId: String) -> (previous: (() -> Void)?, next: (() -> Void)?) {
        let order = orderedChatIds
        return (previousChatAction(for: chatId, in: order), nextChatAction(for: chatId, in: order))
    }

    private func previousChatAction(for chatId: String, in order: [String]) -> (() -> Void)? {
        guard let idx = order.firstIndex(of: chatId), idx < order.count - 1 else { return nil }
        let prevId = order[idx + 1]
        return {
            chatInputFocusRequest = 0
            presentChatRoute(prevId)
            searchSelection = nil
        }
    }

    private func nextChatAction(for chatId: String, in order: [String]) -> (() -> Void)? {
        guard let idx = order.firstIndex(of: chatId), idx > 0 else { return nil }
        let nextId = order[idx - 1]
        return {
            #if DEBUG
            if isFixtureNavigationDiagnosticEnabled {
                fixtureNextCallbackCount += 1
                fixtureNextCallbackSource = chatId
                fixtureNextCallbackTarget = nextId
            }
            #endif
            chatInputFocusRequest = 0
            presentChatRoute(nextId)
            searchSelection = nil
        }
    }

    private func openPublicChat(_ chatId: String) {
        guard chatStore.chat(for: chatId) != nil else {
            print("[MainApp] Public chat card selected unknown chat id: \(chatId)")
            return
        }
        presentChatRoute(chatId)
        searchSelection = nil
        if isCompactShell {
            isChatsPanelOpen = false
        }
    }

    private func closeWorkspaceSidebar() {
        widgetRunningChatsOnly = false
        cancelPendingWidgetNavigation()
        withAnimation(.easeInOut(duration: 0.24)) { isChatsPanelOpen = false }
    }

    private func cancelPendingWidgetNavigation() {
        guard deepLinkHandler.pendingActiveChatsWidgetLink != nil else { return }
        widgetLinkTask?.cancel()
        widgetLinkGeneration = UUID()
        pendingHiddenWidgetChatID = nil
        deepLinkHandler.pendingActiveChatsWidgetLink = nil
    }

    @ViewBuilder
    private var chatsPanel: some View {
        if selectedWorkspace == .apps {
            appsSidebarPanel
        } else if selectedWorkspace == .workflows {
            workflowsSidebarPanel
        } else if selectedWorkspace == .projects {
            ProjectsSidebarView(store: projectsStore,
                onClose: closeWorkspaceSidebar, onOpenProject: openWorkspaceProject)
        } else if selectedWorkspace == .tasks {
            TasksSidebarView(store: tasksStore, onClose: closeWorkspaceSidebar,
                onOpenTask: { openWorkspaceTasks(taskID: $0) },
                onOpenPlan: { openWorkspaceTasks(planID: $0) })
        } else {
            chatHistorySidebarPanel
        }
    }

    private var appsSidebarPanel: some View {
        AppsSidebarView(store: appsStore, onClose: closeWorkspaceSidebar) { app in
            appsStore.selectApp(app)
            if isCompactShell { closeWorkspaceSidebar() }
        }
    }

    private var workflowsSidebarPanel: some View {
        WorkflowSidebarView(store: workflowStore, onClose: closeWorkspaceSidebar) { workflow in
            Task { await workflowStore.select(workflow) }
            if isCompactShell {
                withAnimation(.easeInOut(duration: 0.2)) { isChatsPanelOpen = false }
            }
        }
    }

    private struct ChatSidebarPresentation {
        let userSections: [ChatSidebarSection]
        let publicSections: [ChatSidebarSection]
        let emptyMessage: String?
        let loadMore: ChatSidebarLoadMore?
        let accountChatCount: Int?
    }

    private var chatSidebarPresentation: ChatSidebarPresentation {
        // Filter/sort once per sidebar render. Draft-preview updates consume
        // this snapshot instead of repeating the full user-chat projection.
        let filteredChats = filteredSidebarUserChats
        let appliesChatDisplayLimit = isAuthenticated && searchText.isEmpty && chatProjectLocation == nil
        let snapshot = ChatSidebarDisplayPolicy.snapshot(sortedUserChats: filteredChats,
            appliesDisplayLimit: appliesChatDisplayLimit,
            limit: visibleUserChatLimit, selectedChatID: selectedChatId,
            lastActiveChatID: lastActiveSidebarSelection?.chatID(in: sidebarAccountScope) ?? authManager.currentUser?.lastOpened)
        let locale = Locale(identifier: LocalizationManager.shared.currentLanguage.code)
        let historySections: [ChatSidebarSection] = snapshot.groups.map { group in
            ChatSidebarSection(id: group.key,
                title: ChatSidebarDisplayPolicy.title(for: group.key, locale: locale), chats: group.chats)
        }
        let running: [Chat] = widgetRunningChatsOnly ? widgetRunningChats : orderedRunningSidebarChats
        let userSections: [ChatSidebarSection] = (running.isEmpty ? [] : [ChatSidebarSection(id: "running", title: AppStrings.localized("chats.activity.heading"), chats: running)]) + (widgetRunningChatsOnly ? [] : historySections)
        let publicSections: [ChatSidebarSection] = !widgetRunningChatsOnly && chatProjectLocation == nil ? sidebarPublicSections : []
        let emptyMessage: String? = widgetRunningChatsOnly ? (running.isEmpty ? AppStrings.localized("apple.active_chats_widget.empty") : nil) : snapshot.visibleChats.isEmpty && isAuthenticated &&
            publicSections.first(where: { $0.id == PublicChatGroup.intro.rawValue })?.chats.isEmpty == true
            ? AppStrings.noChats : nil
        // "Show more" counts the account total the core reported, like the web
        // "Load more (N)"; a search or project filter counts the filtered rows only.
        let accountTotal = appliesChatDisplayLimit ? coreChatList.totalCount ?? 0 : 0
        let availableCount = max(snapshot.filteredCount, accountTotal)
        let loadMore: ChatSidebarLoadMore? = !widgetRunningChatsOnly && appliesChatDisplayLimit &&
            availableCount > snapshot.visibleChats.count ? ChatSidebarLoadMore(
                totalCount: availableCount, loadedCount: snapshot.visibleChats.count,
                isLoading: coreChatList.isLoadingMoreMetadata) : nil
        return ChatSidebarPresentation(userSections: userSections, publicSections: publicSections,
            emptyMessage: emptyMessage, loadMore: loadMore,
            accountChatCount: !widgetRunningChatsOnly && teamContext.teamID == nil && accountTotal > 100 ? accountTotal : nil)
    }

    #if DEBUG
    private var startupBenchmarkPopulatedSidebarRows: Int {
        guard ProcessInfo.processInfo.arguments.contains("--ui-test-startup-chat-readiness"),
              isAuthenticated, searchText.isEmpty, chatProjectLocation == nil else { return 0 }
        let rows = ChatSidebarDisplayPolicy.visibleChats(sortedUserChats: filteredSidebarUserChats,
            limit: visibleUserChatLimit, selectedChatID: selectedChatId,
            lastActiveChatID: lastActiveSidebarSelection?.chatID(in: sidebarAccountScope))
        return Set(rows.compactMap { chat -> UUID? in
            guard let id = UUID(uuidString: chat.id),
                  let title = chat.title?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !title.isEmpty, title.localizedCaseInsensitiveCompare("Untitled Chat") != .orderedSame,
                  title.localizedCaseInsensitiveCompare("New Chat") != .orderedSame else { return nil }
            return id
        }).count
    }
    #endif

    private var chatHistorySidebarPanel: some View {
        let presentation = chatSidebarPresentation
        let recentActiveChats = recentActiveSidebarChats
        return ChatSidebarDraftContext { draftPreviews in
            chatSidebarContent(presentation: presentation, recentActiveChats: recentActiveChats, draftPreviews: draftPreviews)
        }
    }

    private func chatSidebarContent(presentation: ChatSidebarPresentation, recentActiveChats: [Chat], draftPreviews: [String: String]) -> some View {
        ChatSidebarContent(projectNavigation: isAuthenticated && !widgetRunningChatsOnly ? chatProjectNavigation : nil,
            recentActiveChats: recentActiveChats,
            revealRunningRequest: revealRunningChatsRequest,
            showsHiddenChatsButton: !widgetRunningChatsOnly,
            processingChatIDs: widgetRunningChatsOnly ? Set(widgetRunningChatIDs) : [],
            userSections: presentation.userSections, publicSections: presentation.publicSections,
            selectedChatID: selectedChatId, draftPreviews: widgetRunningChatsOnly ? [:] : draftPreviews, previewsAreFormatted: true,
            rowPresentations: widgetRunningChatsOnly ? [:] : coreChatList.presentations,
            showSearch: showSearch, emptyMessage: presentation.emptyMessage, loadMore: presentation.loadMore,
            accountChatCount: presentation.accountChatCount,
            actions: chatSidebarActions, refresh: refreshChatSidebar) {
                chatSidebarSearchContent(draftPreviews: draftPreviews)
            }
            .accessibilityIdentifier(widgetRunningChatsOnly ? "active-chats-widget-destination" : "chat-history-panel")
    }

    private var chatSidebarActions: ChatSidebarActions {
        let showActions: ((Chat) -> Void)? = isAuthenticated && !widgetRunningChatsOnly ? { actionChat = $0 } : nil
        let dragPayload: ((Chat) -> ChatProjectDragPayload?)? = widgetRunningChatsOnly ? nil : { chat in sidebarDragPayload(chat) }
        let dropChat: ((ChatProjectDragPayload, Chat) -> Void)? = widgetRunningChatsOnly ? nil : { payload, chat in groupSidebarChats(payload, chat) }
        return ChatSidebarActions(select: selectSidebarChat,
            showActions: showActions,
            search: openSearchOverlay, close: closeWorkspaceSidebar,
            showHidden: openHiddenChatsFromSidebar, loadMore: showMoreUserChats,
            dragPayload: dragPayload, dropChat: dropChat)
    }

    private func refreshChatSidebar() async {
        if widgetRunningChatsOnly {
            await sidebarActivity.refresh()
            await hydrateProjectChats(widgetRunningChatIDs)
        } else if isAuthenticated {
            await coreChatList.refresh()
        }
    }

    private func chatSidebarSearchContent(draftPreviews: [String: String]) -> some View {
        ChatSearchView(chats: chatStore.chats, activeChatId: selectedChatId,
            chatStore: chatStore, onSelectResult: handleSearchSelection, onClose: closeSearch,
            prepareSearchMetadata: { await prepareSearchMetadata() }, draftPreviews: draftPreviews)
    }

    private var chatProjectNavigation: ChatProjectNavigationContext {
        .init(projects: projectsStore.chatNavigationProjects, location: chatProjectLocation,
            runningIDs: sidebarActivity.processingAncestorIDs(chats: chatStore.chats), activeSubChatCounts: sidebarActivity.activeSubChatCounts(chats: chatStore.chats), isOrganizing: projectsStore.isOrganizingChats, errorMessage: projectsStore.chatOrganizationErrorMessage,
            navigate: { location in
                chatProjectLocation = location
                if let project = projectsStore.chatNavigationProjects.first(where: { $0.id == location?.projectID }) {
                    Task { await hydrateProjectChats(Array(project.chatIDs(in: location?.folderID))) }
                }
            }, drop: { payload, location in
                guard acceptsSidebarDrag(payload), let chat = chatStore.chat(for: payload.chatID) else { return }
                Task { await projectsStore.moveChats([chat], to: location) }
            }, createFolder: { location, name in Task { await projectsStore.createChatFolder(at: location, name: name) } },
            openProject: openWorkspaceProject)
    }

    private func sidebarDragPayload(_ chat: Chat) -> ChatProjectDragPayload? {
        guard isAuthenticated, let accountID = authManager.currentUser?.id,
              ChatProjectEligibility.canOrganize(chat, teamID: teamContext.teamID) else { return nil }
        return .init(chatID: chat.id, accountID: accountID, scope: OfflineStore.shared.scopeGeneration,
            serverOrigin: ServerConfiguration.current.apiBaseURL.absoluteString, teamID: teamContext.teamID)
    }
    private func acceptsSidebarDrag(_ payload: ChatProjectDragPayload) -> Bool {
        guard isAuthenticated, payload.accountID == authManager.currentUser?.id,
              payload.scope == OfflineStore.shared.scopeGeneration,
              payload.serverOrigin == ServerConfiguration.current.apiBaseURL.absoluteString,
              payload.teamID == teamContext.teamID, let chat = chatStore.chat(for: payload.chatID) else { return false }
        return ChatProjectEligibility.canOrganize(chat, teamID: teamContext.teamID)
    }
    private func groupSidebarChats(_ payload: ChatProjectDragPayload, _ target: Chat) {
        guard acceptsSidebarDrag(payload), payload.chatID != target.id,
              ChatProjectEligibility.canOrganize(target, teamID: teamContext.teamID),
              let source = chatStore.chat(for: payload.chatID) else { return }
        Task {
            if let id = await projectsStore.createChatOrganization(chats: [source, target]) { openWorkspaceProject(id) }
        }
    }
    private func hydrateProjectChat(_ id: String) async { await hydrateProjectChats([id]) }
    private func hydrateProjectChats(_ ids: [String], visited: Set<String> = []) async {
        guard isAuthenticated, let accountID = authManager.currentUser?.id else { return }
        let context = teamContext.snapshot, scope = OfflineStore.shared.scopeGeneration
        let deletionRevision = chatStore.metadataReadRevision
        let visited = visited.union(ids)
        let missing = ids.filter { chatStore.chat(for: $0) == nil }
        if !missing.isEmpty {
            do {
                struct Response: Decodable { let chats: [Chat] }
                let suffix = context.teamID.map { "?team_id=" + ($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "") } ?? ""
                for start in stride(from: 0, to: missing.count, by: 100) {
                    let batch = Array(missing[start..<min(start + 100, missing.count)])
                    let response: Response = try await APIClient.shared.request(.post, path: "/v1/chats/metadata/batch" + suffix,
                        serverProfile: ServerProfile.current(), body: ["chat_ids": batch], expectedAccountID: accountID,
                        expectedScope: scope, expectedTeamContext: .init(epoch: context.epoch, teamID: context.teamID))
                    guard teamContext.isCurrent(context), OfflineStore.shared.scopeGeneration == scope,
                          chatStore.metadataReadRevision == deletionRevision else { return }
                    let safe = response.chats.filter { batch.contains($0.id) && $0.teamId == context.teamID }
                    if let teamID = context.teamID {
                        let team = try await TeamWorkspaceService().getTeam(teamID, fence: TeamWorkspaceFence(accountID: accountID))
                        for chat in safe {
                            if let wrapper = chat.encryptedChatKey {
                                _ = await ChatKeyManager.shared.loadChatKey(chatId: chat.id, encryptedChatKey: wrapper, masterKey: team.key)
                            }
                        }
                    }
                    guard teamContext.isCurrent(context), OfflineStore.shared.scopeGeneration == scope,
                          chatStore.metadataReadRevision == deletionRevision else { return }
                    chatStore.upsertChats(safe)
                    let missingParents = safe.compactMap(\.parentId).filter { chatStore.chat(for: $0) == nil && !visited.contains($0) }
                    if !missingParents.isEmpty { await hydrateProjectChats(missingParents, visited: visited) }
                }
            } catch { return }
        }
        guard teamContext.isCurrent(context), OfflineStore.shared.scopeGeneration == scope,
              chatStore.metadataReadRevision == deletionRevision else { return }
        await decryptAndUpsertChatMetadata(ids.compactMap { chatStore.chat(for: $0) }, reason: "projectChat")
    }

    private var sidebarPublicSections: [ChatSidebarSection] {
        let groups: [(PublicChatGroup, String)] = [(.intro, AppStrings.introSection),
            (.examples, AppStrings.exampleChatsSection), (.announcements, AppStrings.announcementsSection), (.legal, AppStrings.legalSection)]
        return groups.map { group, title in
            ChatSidebarSection(id: group.rawValue, title: title, chats: publicChats(in: group))
        }
    }
    private func selectSidebarChat(_ chat: Chat) {
        if widgetRunningChatsOnly {
            guard let accountID = authManager.currentUser?.id else { return }
            deepLinkHandler.pendingActiveChatsWidgetLink = .init(destination: .chat(chat.id),
                owner: WidgetActiveChatsOwner.identity(accountID: accountID,
                    apiBaseURL: ServerProfile.current().apiBaseURL, teamID: teamContext.teamID), teamID: teamContext.teamID)
            return
        }
        NativeStartupTimings.beginChat(chat.id)
        #if DEBUG
        NativeStartupBenchmark.chatTapped(chat.id)
        #endif
        chatInputFocusRequest = 0
        presentChatRoute(chat.id)
        searchSelection = nil
        if isCompactShell {
            withAnimation(.easeInOut(duration: 0.2)) { isChatsPanelOpen = false }
        }
    }
    private func openHiddenChatsFromSidebar() {
        if isAuthenticated { showHiddenChats = true }
        else {
            showAuthSheet = true
            withAnimation(.easeInOut(duration: 0.24)) { isChatsPanelOpen = false }
        }
    }

    private var workflowUITestFixture: String? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "--ui-test-workflows-fixture"), arguments.indices.contains(index + 1) else {
            return ProcessInfo.processInfo.environment["UI_TEST_WORKFLOWS_FIXTURE"]
        }
        return arguments[index + 1]
    }

    private func publicChatGroup(for chatId: String) -> PublicChatGroup? {
        if chatId.hasPrefix("demo-") {
            return .intro
        }
        if chatId.hasPrefix("example-") {
            return .examples
        }
        if chatId.hasPrefix("announcements-") {
            return .announcements
        }
        if chatId.hasPrefix("legal-") {
            return .legal
        }
        return nil
    }

    private func publicChats(in group: PublicChatGroup) -> [Chat] {
        let chats = chatStore.chats.filter { !$0.isRetiredBundledIntro && publicChatGroup(for: $0.id) == group }
        let filtered = searchText.isEmpty
            ? chats
            : chats.filter { $0.displayTitle.localizedCaseInsensitiveContains(searchText) }
        return filtered.sorted {
            (publicChatOrder[$0.id] ?? Int.max) < (publicChatOrder[$1.id] ?? Int.max)
        }
    }

    private func showChatProjectPicker(_ chat: Chat, move: Bool) {
        guard let payload = sidebarDragPayload(chat) else { return }
        actionChat = nil; projectPickerScope = payload; projectPickerChatID = chat.id
        projectPickerMoves = move; projectPickerLocation = nil
    }
    private var chatProjectPicker: some View {
        OMSheet(isPresented: Binding(get: { projectPickerChatID != nil }, set: { shown in
            if !shown && !projectsStore.isOrganizingChats { projectPickerChatID = nil; projectPickerScope = nil }
        }), title: AppStrings.localized(projectPickerMoves ? "chats.projects.move" : "chats.projects.add")) {
            VStack(alignment: .leading, spacing: .spacing6) {
                if projectsStore.isOrganizingChats {
                    HStack(spacing: .spacing6) { ProgressView(); Text(AppStrings.localized("chats.projects.organizing")).font(.omSmall) }
                } else {
                    ChatProjectNavigator(context: .init(projects: projectsStore.chatNavigationProjects, location: projectPickerLocation,
                        runningIDs: sidebarActivity.processingIDs, navigate: { projectPickerLocation = $0 }, drop: { _, _ in },
                        createFolder: { at, name in Task { await projectsStore.createChatFolder(at: at, name: name) } },
                        openProject: { id in projectPickerChatID = nil; openWorkspaceProject(id) }))
                }
                if let error = projectsStore.chatOrganizationErrorMessage { Text(error).font(.omSmall).foregroundStyle(Color.error).accessibilityIdentifier("chat-project-picker-error") }
                HStack(spacing: .spacing4) {
                    Button(AppStrings.localized("chats.projects.create")) { submitChatProjectPicker(create: true) }
                        .buttonStyle(OMSecondaryButtonStyle()).accessibilityIdentifier("chat-project-create")
                    if projectPickerLocation != nil {
                        Button(AppStrings.localized(projectPickerMoves ? "chats.projects.move_here" : "chats.projects.add_here")) { submitChatProjectPicker(create: false) }
                            .buttonStyle(OMPrimaryButtonStyle()).accessibilityIdentifier("chat-project-add-here")
                    }
                }.disabled(projectsStore.isOrganizingChats)
            }.accessibilityIdentifier("chat-project-picker")
        }
    }
    private func submitChatProjectPicker(create: Bool) {
        guard let payload = projectPickerScope, acceptsSidebarDrag(payload),
              let chat = chatStore.chat(for: payload.chatID) else { return }
        let location = projectPickerLocation, moves = projectPickerMoves
        Task {
            if create {
                if let id = await projectsStore.createChatOrganization(chats: [chat]) {
                    projectPickerChatID = nil; openWorkspaceProject(id)
                }
            } else if let location {
                await projectsStore.moveChats([chat], to: location, removeOtherLinks: moves)
                if projectsStore.chatOrganizationErrorMessage == nil { projectPickerChatID = nil }
            }
        }
    }

    private func chatActionsOverlay(for chat: Chat) -> some View {
        ZStack {
            Color.black.opacity(0.28)
                .ignoresSafeArea()
                .onTapGesture {
                    actionChat = nil
                }

            VStack(alignment: .leading, spacing: .spacing2) {
                Text(chat.displayTitle)
                    .font(.omSmall)
                    .fontWeight(.semibold)
                    .foregroundStyle(Color.fontSecondary)
                    .lineLimit(1)
                    .padding(.horizontal, .spacing4)
                    .padding(.top, .spacing3)

                // Order and keys mirror chatMenuItems.ts (web): projects, share, hide, pin, delete.
                // Web-only actions without a native path yet: open in new tab, select, download, copy,
                // mark read/unread, debug toggle.
                if ChatProjectEligibility.canOrganize(chat, teamID: teamContext.teamID) {
                    chatActionRow(icon: "project", title: AppStrings.localized("chats.projects.add")) { showChatProjectPicker(chat, move: false) }
                        .accessibilityIdentifier("chat-context-add-to-project")
                    chatActionRow(icon: "create", title: AppStrings.localized("chats.projects.create")) {
                        actionChat = nil
                        Task { if let id = await projectsStore.createChatOrganization(chats: [chat]) { openWorkspaceProject(id) } }
                    }.accessibilityIdentifier("chat-context-create-project")
                    chatActionRow(icon: "project", title: AppStrings.localized("chats.projects.move")) { showChatProjectPicker(chat, move: true) }
                        .accessibilityIdentifier("chat-context-move-to-project")
                }

                chatActionRow(icon: "share", title: AppStrings.share) {
                    selectedChatId = chat.id
                    openShareSettings(for: chat.id)
                }
                .accessibilityIdentifier("chat-context-share")

                chatActionRow(icon: "hidden", title: AppStrings.localized("chats.context_menu.hide")) {
                    hideChat(chat.id)
                    actionChat = nil
                }
                .accessibilityIdentifier("chat-context-hide")

                chatActionRow(icon: "pin", title: AppStrings.localized(chat.isPinned == true ? "chats.context_menu.unpin" : "chats.context_menu.pin")) {
                    pinChat(chat)
                    actionChat = nil
                }
                .accessibilityIdentifier(chat.isPinned == true ? "chat-context-unpin" : "chat-context-pin")

                chatActionRow(icon: "delete", title: AppStrings.delete, isDestructive: true) {
                    deleteChat(chat.id)
                    actionChat = nil
                }
                .accessibilityIdentifier("chat-context-delete")
            }
            .padding(.vertical, .spacing2)
            .frame(width: 280)
            .background(Color.grey0)
            .clipShape(RoundedRectangle(cornerRadius: .radius7))
            .overlay(
                RoundedRectangle(cornerRadius: .radius7)
                    .stroke(Color.grey20, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.18), radius: 18, x: 0, y: 10)
            .accessibilityIdentifier("chat-actions-menu")
        }
    }

    private func chatActionRow(
        icon: String,
        title: String,
        isDestructive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: .spacing3) {
                Icon(icon, size: 17)
                    .foregroundStyle(isDestructive ? Color.error : Color.fontSecondary)
                Text(title)
                    .font(.omSmall)
                    .fontWeight(.medium)
                    .foregroundStyle(isDestructive ? Color.error : Color.fontPrimary)
                Spacer()
            }
            .padding(.horizontal, .spacing4)
            .padding(.vertical, .spacing3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Demo chats for unauthenticated users

    /// Populates the sidebar with all public chats while the main surface stays on new chat by default.
    /// Mirrors: INTRO_CHATS + LEGAL_CHATS + announcements + example chats from demo_chats/index.ts
    private func loadDemoChats() {
        let now = ISO8601DateFormatter().string(from: Date())
        // All strings via AppStrings → LocalizationManager → i18n JSON (never hardcoded English)
        let demoChats: [Chat] = [
            // Example chats — real conversations (exampleChatStore.ts)
            Chat(id: "example-gigantic-airplanes", title: AppStrings.exampleGiganticAirplanesTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "general_knowledge", encryptedTitle: nil, encryptedChatKey: nil),
            Chat(id: "example-artemis-ii-mission", title: AppStrings.exampleArtemisMissionTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "science", encryptedTitle: nil, encryptedChatKey: nil),
            Chat(id: "example-beautiful-single-page-html", title: AppStrings.exampleBeautifulHtmlTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "software_development", encryptedTitle: nil, encryptedChatKey: nil),
            Chat(id: "example-eu-chat-control-law", title: AppStrings.exampleEuChatControlTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "legal_law", encryptedTitle: nil, encryptedChatKey: nil),
            Chat(id: "example-flights-berlin-bangkok", title: AppStrings.exampleFlightsBerlinBangkokTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "general_knowledge", encryptedTitle: nil, encryptedChatKey: nil),
            Chat(id: "example-creativity-drawing-meetups-berlin", title: AppStrings.exampleCreativityDrawingTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "general_knowledge", encryptedTitle: nil, encryptedChatKey: nil),
            // Announcements newsletter chats
            Chat(id: "announcements-introducing-openmates-v09", title: AppStrings.demoAnnouncementsV09Title,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "openmates", encryptedTitle: nil, encryptedChatKey: nil),
            // Legal chats (accessible via sidebar + settings)
            Chat(id: "legal-privacy", title: AppStrings.legalPrivacyTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "openmates", encryptedTitle: nil, encryptedChatKey: nil),
            Chat(id: "legal-terms", title: AppStrings.legalTermsTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "openmates", encryptedTitle: nil, encryptedChatKey: nil),
            Chat(id: "legal-imprint", title: AppStrings.legalImprintTitle,
                 lastMessageAt: now, createdAt: now, updatedAt: now,
                 isArchived: false, isPinned: false,
                 appId: "openmates", encryptedTitle: nil, encryptedChatKey: nil),
        ]
        chatStore.upsertChats(demoChats)
    }

    private func seedWelcomeRecentOverflowUITestStateIfNeeded() {
        #if DEBUG
        guard isWelcomeRecentOverflowUITestEnabled else { return }
        let formatter = ISO8601DateFormatter()
        let now = Date()
        let seededChats = (0..<Self.welcomeRecentOverflowUITestSeedCount).map { index in
            let timestamp = formatter.string(from: now.addingTimeInterval(TimeInterval(-index * 60)))
            return Chat(
                id: "ui-test-welcome-recent-\(index)",
                title: "Recent Chat \(index + 1)",
                lastMessageAt: timestamp,
                createdAt: timestamp,
                updatedAt: timestamp,
                isArchived: false,
                isPinned: index == 0,
                appId: "openmates",
                category: "productivity",
                icon: "message-square",
                chatSummary: "Seeded compact recent card",
                encryptedTitle: nil,
                encryptedChatKey: nil
            )
        }
        chatStore.upsertChats(seededChats)
        totalChatCount = Self.welcomeRecentOverflowUITestSeedCount + 4
        #endif
    }

    private func seedShellPerformanceUITestStateIfNeeded() {
        #if DEBUG
        guard isShellPerformanceUITestEnabled else { return }
        let formatter = ISO8601DateFormatter()
        let now = Date()
        let seededChats = (0..<shellPerformanceUITestSeedCount).map { index in
            let timestamp = formatter.string(from: now.addingTimeInterval(TimeInterval(-index * 60)))
            return Chat(
                id: "ui-test-shell-perf-chat-\(index)",
                title: "Shell Perf Chat \(index + 1)",
                lastMessageAt: timestamp,
                createdAt: timestamp,
                updatedAt: timestamp,
                isArchived: false,
                isPinned: index < 5,
                appId: "openmates",
                category: "productivity",
                icon: "message-square",
                chatSummary: "Seeded shell performance chat",
                encryptedTitle: nil,
                encryptedChatKey: nil,
                messagesV: 0
            )
        }
        chatStore.performWithoutPersistence {
            chatStore.upsertChats(seededChats)
        }
        totalChatCount = seededChats.count
        #endif
    }

    #if OPENMATES_CORE_TEST_SUPPORT
    /// Realistic chat-open bench (with the chat-navigation fixture's offline
    /// account): the core holds the encrypted chats; the embeds go into the
    /// app's embed store, where synced embeds live.
    private func seedRealisticChatBenchEmbedsIfNeeded() {
        guard ProcessInfo.processInfo.arguments.contains("--ui-test-realistic-chat-bench"),
              let fixtureUser = authManager.currentUser, fixtureUser.id == "ui-test-chat-navigation-user" else { return }
        let records = CoreUITestRealisticChats.embedRecords(now: Int64(Date().timeIntervalSince1970))
        for (chatId, embeds) in records { chatStore.upsertEmbeds(embeds, for: chatId) }
        NativeDiagnostics.info("realistic_bench_embeds chats=\(records.count) embeds=\(records.values.map(\.count).reduce(0, +))",
                               category: "core_bridge")
    }
    #endif

    private func seedChatNavigationUITestState() async {
        #if DEBUG
        guard isChatNavigationUITestEnabled else { return }
        guard let fixtureUser = authManager.currentUser,
              fixtureUser.id == "ui-test-chat-navigation-user" else { return }
        do {
            // Keep synthetic draft ciphertext in the fixture account's own scope.
            try OfflineStore.shared.activate(userId: fixtureUser.id, apiBaseURL: ServerProfile.current().apiBaseURL)
            CoreLegacyAccess.installFixtureMasterKey(SymmetricKey(data: Data(repeating: 0x43, count: 32)), for: fixtureUser.id)
            let attachmentFixture = ProcessInfo.processInfo.arguments.contains("--ui-test-nav-draft-attachments")
            let image = ComposerPendingEmbed.uiTestFixture
            let audio = EmbedRecord(id: "ui-test-draft-audio", type: "audio-recording", status: .finished,
                data: .raw(["type": AnyCodable("audio-recording"), "filename": AnyCodable("synthetic.m4a"),
                    "title": AnyCodable("Synthetic audio draft"), "duration": AnyCodable(5)]),
                parentEmbedId: nil, appId: "audio", skillId: "recording", embedIds: nil, createdAt: nil)
            let audioReference = "```json\n{\"type\": \"audio-recording\", \"embed_id\": \"ui-test-draft-audio\"}\n```"
            let markdown = attachmentFixture ? image.markdownReference + "\n\n" + audioReference : "Header navigation draft"
            let existing = attachmentFixture ? try await DraftService.shared.loadDraft(chatId: "ui-test-draft-chat") : nil
            if existing?.attachments.count != 2 {
                try await DraftService.shared.saveDraft(canonicalMarkdown: markdown,
                    preview: attachmentFixture ? "Synthetic attachment draft" : "Header navigation draft",
                    chatId: "ui-test-draft-chat", revision: 1, draftVersion: 1, useStoredDraftVersion: true,
                    attachments: attachmentFixture ? [ComposerDraftAttachment(embedRecord: image.record, localData: image.localData),
                        ComposerDraftAttachment(embedRecord: audio, localData: Data([0, 1, 2, 3]))] : nil)
            }
        } catch {
            NativeDiagnostics.error("Chat navigation encrypted draft fixture setup failed", category: "apple_composer")
            return
        }
        let formatter = ISO8601DateFormatter()
        let now = Date()
        let draftPreview = "Header navigation draft"
        let draftCreatedAt = formatter.string(from: now.addingTimeInterval(-30))
        let newerCreatedAt = formatter.string(from: now.addingTimeInterval(-60))
        // `--ui-test-voice-call-ready` gives the selected chat a UUID id so the voice-call
        // runtime supports it and the header shows the call button (web parity screenshots).
        let currentChatID = ProcessInfo.processInfo.arguments.contains("--ui-test-voice-call-ready")
            ? "0c6f6a8e-2d4b-4c1e-9a57-5b1d3e7f9a01" : "ui-test-current-chat"
        let selectedCreatedAt = formatter.string(from: now.addingTimeInterval(-120))
        let olderCreatedAt = formatter.string(from: now.addingTimeInterval(-180))
        let emptyCreatedAt = formatter.string(from: now.addingTimeInterval(-240))

        let seededChats = [
            Chat(
                id: "ui-test-draft-chat",
                title: nil,
                lastMessageAt: nil,
                createdAt: draftCreatedAt,
                updatedAt: draftCreatedAt,
                isArchived: false,
                isPinned: false,
                appId: nil,
                category: nil,
                icon: nil,
                encryptedTitle: nil,
                encryptedChatKey: nil,
                messagesV: 0,
                titleV: 0,
                draftV: 1,
                hasNonEmptyDraft: true
            ),
            Chat(
                id: "ui-test-newer-chat",
                title: "Newer Chat",
                lastMessageAt: newerCreatedAt,
                createdAt: newerCreatedAt,
                updatedAt: newerCreatedAt,
                isArchived: false,
                isPinned: false,
                appId: "general_knowledge",
                category: "general_knowledge",
                icon: "message-square",
                chatSummary: "Newer seeded chat",
                encryptedTitle: nil,
                encryptedChatKey: nil,
                messagesV: 1,
                titleV: 1,
                draftV: 0
            ),
            Chat(
                id: currentChatID,
                title: "Current Chat",
                lastMessageAt: selectedCreatedAt,
                createdAt: selectedCreatedAt,
                updatedAt: selectedCreatedAt,
                isArchived: false,
                isPinned: false,
                appId: "general_knowledge",
                category: "general_knowledge",
                icon: "message-square",
                chatSummary: "Selected seeded chat",
                encryptedTitle: nil,
                encryptedChatKey: nil,
                messagesV: 1,
                titleV: 1,
                draftV: 0
            ),
            Chat(
                id: "ui-test-older-chat",
                title: "Older Chat",
                lastMessageAt: olderCreatedAt,
                createdAt: olderCreatedAt,
                updatedAt: olderCreatedAt,
                isArchived: false,
                isPinned: false,
                appId: "general_knowledge",
                category: "general_knowledge",
                icon: "message-square",
                chatSummary: "Older seeded chat",
                encryptedTitle: nil,
                encryptedChatKey: nil,
                messagesV: 1,
                titleV: 1,
                draftV: 0
            ),
            Chat(
                id: "ui-test-empty-shell-chat",
                title: nil,
                lastMessageAt: nil,
                createdAt: emptyCreatedAt,
                updatedAt: emptyCreatedAt,
                isArchived: false,
                isPinned: false,
                appId: "general_knowledge",
                encryptedTitle: nil,
                encryptedChatKey: nil,
                messagesV: 0,
                titleV: 0,
                draftV: 0
            )
        ]

        chatStore.performWithoutPersistence {
            chatStore.upsertChats(seededChats)
            for chat in seededChats where (chat.messagesV ?? 0) > 0 {
                chatStore.setMessages(for: chat.id, messages: [
                    Message(
                        id: "message-\(chat.id)",
                        chatId: chat.id,
                        role: .user,
                        content: chat.displayTitle,
                        encryptedContent: nil,
                        createdAt: chat.lastMessageAt ?? chat.createdAt,
                        updatedAt: chat.updatedAt,
                        appId: chat.appId,
                        isStreaming: false,
                        embedRefs: nil
                    )
                ])
            }
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-test-sheet-reference-hydration") {
            chatStore.performWithoutPersistence {
                chatStore.setMessages(for: currentChatID, messages: [Message(
                    id: "ui-test-sheet-message", chatId: currentChatID, role: .assistant,
                    content: "Saved table\n\n```json\n{\"type\":\"sheet\",\"embed_id\":\"ui-test-sheet-reference\",\"app_id\":\"sheets\",\"skill_id\":\"sheet\"}\n```",
                    encryptedContent: nil, createdAt: selectedCreatedAt, updatedAt: selectedCreatedAt,
                    appId: "sheets", isStreaming: false, embedRefs: nil)])
            }
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-test-navigation-embed") {
            let embedID = "ui-test-navigation-code"
            let embed = EmbedRecord(id: embedID, type: "code-code", status: .finished,
                data: .raw(["type": AnyCodable("code"), "language": AnyCodable("python"),
                    "code": AnyCodable("print(42)"), "filename": AnyCodable("example.py"),
                    "line_count": AnyCodable(1)]),
                parentEmbedId: nil, appId: "code", skillId: nil, embedIds: nil, createdAt: selectedCreatedAt)
            chatStore.performWithoutPersistence {
                chatStore.upsertEmbeds([embed], for: currentChatID)
                chatStore.setMessages(for: currentChatID, messages: [Message(
                    id: "message-ui-test-current-chat", chatId: currentChatID, role: .assistant,
                    content: "Current Chat\n\n```json\n{\"type\":\"code\",\"embed_id\":\"\(embedID)\",\"language\":\"python\",\"filename\":\"example.py\",\"code\":\"print(42)\"}\n```",
                    encryptedContent: nil, createdAt: selectedCreatedAt, updatedAt: selectedCreatedAt,
                    appId: "code", isStreaming: false,
                    embedRefs: [EmbedRef(id: embedID, type: "code-code", status: "finished", data: nil)]
                )])
            }
        }
        if ProcessInfo.processInfo.arguments.contains("--ui-test-focus-phase-fixture") {
            // Exercise the actual system-message renderer and transcript hit testing.
            // Overlaying notices at the window bottom put their targets over the composer.
            let encoder = JSONEncoder()
            encoder.keyEncodingStrategy = .convertToSnakeCase
            chatStore.performWithoutPersistence {
                chatStore.appendMessage(Message(id: "ui-test-malformed-phase-notice", chatId: currentChatID,
                    role: .system, content: #"{"type":"focus_phase_changed","phase_id":"understand"}"#,
                    encryptedContent: nil, createdAt: formatter.string(from: now), updatedAt: nil,
                    appId: nil, isStreaming: false, embedRefs: nil), to: currentChatID)
                for project in [false, true] {
                    let event = DevFocusPhaseFixture.event(project: project, chatID: currentChatID)
                    guard let payload = try? encoder.encode(event),
                          let content = String(data: payload, encoding: .utf8) else { continue }
                    chatStore.appendMessage(Message(id: event.eventId, chatId: event.chatId,
                        role: .system, content: content, encryptedContent: nil,
                        createdAt: formatter.string(from: now), updatedAt: nil,
                        appId: nil, isStreaming: false, embedRefs: nil), to: event.chatId)
                }
            }
        }
        DraftService.shared.seedUITestDraftPreview(chatId: "ui-test-draft-chat", preview: draftPreview)
        totalChatCount = seededChats.filter { !isEmptyShellChat($0) }.count
        if !ProcessInfo.processInfo.arguments.contains("--ui-test-launch-with-chat-history") {
            selectedChatId = currentChatID
            showNewChat = false
        }
        // Session validation may have opened reauthentication while fixture
        // key/draft setup awaited. Seeding cached rows must preserve that route.
        if ProcessInfo.processInfo.arguments.contains("--ui-test-stale-composer-focus") { chatInputFocusRequest = 1 }
        await seedEncryptedWelcomeGridUITestStateIfNeeded()
        #endif
    }

    /// Synthetic account fixture only: ciphertext follows production CryptoManager
    /// encoding, and key arrival uses the same notification as phased sync.
    private func seedEncryptedWelcomeGridUITestStateIfNeeded() async {
        #if DEBUG
        guard isChatNavigationUITestEnabled,
              ProcessInfo.processInfo.arguments.contains("--ui-test-encrypted-welcome-grid") else { return }
        let key = SymmetricKey(data: Data(repeating: 0x64, count: 32))
        let formatter = ISO8601DateFormatter()
        let now = Date()
        var records: [Chat] = []
        do {
            for index in 0..<65 {
                let id = "ui-test-grid-\(index)"
                let timestamp = formatter.string(from: now.addingTimeInterval(TimeInterval(-index * 60)))
                let title = try await CryptoManager.shared.encryptContent("Encrypted Grid Chat \(index)", key: key)
                let summary = try await CryptoManager.shared.encryptContent("Preserved grid summary \(index)", key: key)
                let category = try await CryptoManager.shared.encryptContent("science", key: key)
                let icon = try await CryptoManager.shared.encryptContent("search", key: key)
                records.append(Chat(id: id, title: nil, lastMessageAt: timestamp, createdAt: timestamp,
                    updatedAt: timestamp, isArchived: false, isPinned: false, appId: "science",
                    encryptedTitle: title, encryptedCategory: category, encryptedIcon: icon,
                    encryptedChatSummary: summary, encryptedChatKey: nil, messagesV: 2, titleV: 3, metadataV: 7))
                if ![25, 45, 64].contains(index) { ChatKeyManager.shared.setKey(key, for: id) }
            }
            chatStore.performWithoutPersistence {
                chatStore.upsertChats(records)
                // These cards represent saved conversations, so open them with
                // actual local history through the same store as navigation fixtures.
                for chat in records {
                    chatStore.setMessages(for: chat.id, messages: [
                        Message(id: "message-\(chat.id)-user", chatId: chat.id, role: .user,
                            content: "Synthetic saved grid question \(chat.id)", encryptedContent: nil,
                            createdAt: chat.createdAt, updatedAt: chat.updatedAt,
                            appId: chat.appId, isStreaming: false, embedRefs: nil),
                        Message(id: "message-\(chat.id)-assistant", chatId: chat.id, role: .assistant,
                            content: "Synthetic saved grid answer \(chat.id)", encryptedContent: nil,
                            createdAt: formatter.string(from: (chat.createdDate ?? now).addingTimeInterval(1)),
                            updatedAt: chat.updatedAt, appId: chat.appId, isStreaming: false, embedRefs: nil)
                    ])
                }
            }
            totalChatCount += records.count
            resumeNewChatScreen()
        } catch {
            NativeSyncPerfLog.info("phase=welcomeGridFixture result=encryption_failed")
        }
        #endif
    }

    private func installDelayedWelcomeFixtureKeysIfNeeded(ids: Set<String>) async {
        #if DEBUG
        guard isChatNavigationUITestEnabled,
              ProcessInfo.processInfo.arguments.contains("--ui-test-encrypted-welcome-grid") else { return }
        let delayed = [25, 45, 64].map { "ui-test-grid-\($0)" }.filter {
            ids.contains($0) && !ChatKeyManager.shared.hasKey(for: $0)
        }
        guard !delayed.isEmpty else { return }
        let scope = OfflineStore.shared.scopeGeneration
        do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
        guard scope == OfflineStore.shared.scopeGeneration,
              authManager.currentUser?.id == "ui-test-chat-navigation-user" else { return }
        let key = SymmetricKey(data: Data(repeating: 0x64, count: 32))
        for id in delayed { ChatKeyManager.shared.setKey(key, for: id) }
        #endif
    }

    private var shellPerformanceUITestSeedCount: Int {
        #if DEBUG
        let rawValue = ProcessInfo.processInfo.environment["UI_TEST_SHELL_CHAT_COUNT"]
        let parsed = rawValue.flatMap(Int.init) ?? 600
        return min(max(parsed, 1), 2_000)
        #else
        0
        #endif
    }

    /// Returns the gradient banner state for a given demo/legal/example chat ID.
    /// All strings via AppStrings → i18n JSON — never hardcoded English.
    private func demoBannerState(for chatId: String) -> ChatBannerState? {
        switch chatId {
        // INTRO_CHATS
        case "demo-who-develops-openmates":
            return .loaded(title: AppStrings.demoWhoDevTitle, appId: "openmates_official",
                           summary: AppStrings.demoWhoDevDescription)
        // Announcements
        case "announcements-introducing-openmates-v09":
            return .loaded(title: AppStrings.demoAnnouncementsV09Title, appId: "openmates_official",
                           summary: AppStrings.demoAnnouncementsV09Description)
        // Legal chats
        case "legal-privacy":
            return .loaded(title: AppStrings.legalPrivacyTitle, appId: "ai",
                           summary: AppStrings.legalPrivacyDescription)
        case "legal-terms":
            return .loaded(title: AppStrings.legalTermsTitle, appId: "ai",
                           summary: AppStrings.legalTermsDescription)
        case "legal-imprint":
            return .loaded(title: AppStrings.legalImprintTitle, appId: "ai",
                           summary: AppStrings.legalImprintDescription)
        // Example chats
        case "example-gigantic-airplanes":
            return .loaded(title: AppStrings.exampleGiganticAirplanesTitle, appId: "general_knowledge",
                           summary: AppStrings.exampleGiganticAirplanesSummary)
        case "example-artemis-ii-mission":
            return .loaded(title: AppStrings.exampleArtemisMissionTitle, appId: "science",
                           summary: AppStrings.exampleArtemisMissionSummary)
        case "example-beautiful-single-page-html":
            return .loaded(title: AppStrings.exampleBeautifulHtmlTitle, appId: "software_development",
                           summary: AppStrings.exampleBeautifulHtmlSummary)
        case "example-eu-chat-control-law":
            return .loaded(title: AppStrings.exampleEuChatControlTitle, appId: "legal_law",
                           summary: AppStrings.exampleEuChatControlSummary)
        case "example-flights-berlin-bangkok":
            return .loaded(title: AppStrings.exampleFlightsBerlinBangkokTitle, appId: "general_knowledge",
                           summary: AppStrings.exampleFlightsBerlinBangkokSummary)
        case "example-creativity-drawing-meetups-berlin":
            return .loaded(title: AppStrings.exampleCreativityDrawingTitle, appId: "general_knowledge",
                           summary: AppStrings.exampleCreativityDrawingSummary)
        default:
            return nil
        }
    }

    // MARK: - Data loading

    private func bootstrapAuthenticatedSession() async {
        guard isAuthenticated, !didBootstrapAuthenticatedSession else { return }
        let generation = authenticatedRuntimeGeneration
        let scope = OfflineStore.shared.scopeGeneration
        let account = sidebarAccountScope
        @MainActor func isCurrent() -> Bool {
            authenticatedRuntimeIsCurrent(generation: generation, scope: scope, account: account)
        }
        defer {
            if isCurrent() {
                openPendingActiveChatsWidgetLink()
                openPendingWorkflowWidgetRun()
            }
        }
        didBootstrapAuthenticatedSession = true
        UnreadMessagesStore.shared.setActiveTeam(teamContext.teamID)
        if let accountID = authManager.currentUser?.id, !isChatNavigationUITestEnabled {
            Task {
                guard isCurrent() else { return }
                await teamContext.load(accountID: accountID)
            }
        }
        if !appSession.hasLoadedAuthenticatedRuntime {
            appSession.isInitialSyncComplete = false
        }
        traceNativeStartupSync("phase=startupBootstrap marker=false")

        print("[MainApp] Bootstrapping authenticated session")

        // The account runtime and chat store are shared across macOS windows.
        // A later window must preserve chats already loaded by the first one.
        if !appSession.hasLoadedAuthenticatedRuntime {
            chatStore.clearInMemory()
        }
        totalChatCount = chatStore.chats.filter { isVisibleUserChat($0) }.count
        visibleUserChatLimit = Self.initialUserChatLimit
        lastActiveSidebarSelection = nil
        loadDemoChats()

        if isChatNavigationUITestEnabled {
            await seedChatNavigationUITestState()
            #if OPENMATES_CORE_TEST_SUPPORT
            seedRealisticChatBenchEmbedsIfNeeded()
            #endif
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("--ui-test-rejected-native-session") {
                await authManager.ensureAdmitted(forceReadmit: true)
            }
            #endif
            return
        }

        if let user = authManager.currentUser?.id { appSession.modelPreferences.activate(server: ServerProfile.current().apiBaseURL.absoluteString, user: user) }
        let bridge = appSession.prepareAuthenticatedRuntime(lastOpenedChatId: (authManager.currentUser?.lastOpened).flatMap { RetiredIntroChatPolicy.excludes($0) ? nil : $0 })
        syncBridge = bridge
        configureMemoryActivities()
        if authManager.hasNetworkAuthority {
            maintainOfflineWorkspaces(force: true)
            pushManager.refreshRegistration()
        }
        appSession.configureDraftsIfNeeded()

        if isWindowDraftUITestEnabled {
            appSession.isInitialSyncComplete = true
            resumeNewChatScreen()
            return
        }

        Task {
            guard isCurrent() else { return }
            if authManager.sessionValidationState != .onlineAuthenticated {
                await authManager.ensureAdmitted()
            }
            guard isCurrent(), didBootstrapAuthenticatedSession, authManager.hasNetworkAuthority else { return }
            connectWebSocket()
            if authManager.sessionValidationState == .onlineAuthenticated {
                await loadAccountTopicPreferences()
            }
        }
        Task { @MainActor in
            await Task.yield()
            guard isCurrent(), didBootstrapAuthenticatedSession else { return }
            await decryptVisibleChatMetadata(reason: "offlineColdLoad")
        }
        Task {
            guard isCurrent() else { return }
            await promoteAnonymousChatsAfterAuthentication(isCurrent: isCurrent)
        }
        scheduleInitialDataFallback()
        pendingPushChatDidChange(nil, pushManager.pendingChatId)
        guard isCurrent() else { return }
        openPendingWorkflowCompletion()
        Task {
            guard isCurrent() else { return }
            await syncInspirationToWidget()
        }
        guard isCurrent() else { return }
        await flushQueuedNotificationReplies()
    }

    private func scheduleInitialDataFallback() {
        let generation = authenticatedRuntimeGeneration
        let scope = OfflineStore.shared.scopeGeneration
        let account = sidebarAccountScope
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard authenticatedRuntimeIsCurrent(generation: generation, scope: scope, account: account),
                  didBootstrapAuthenticatedSession else { return }
            let userChats = chatStore.chats.filter { publicChatGroup(for: $0.id) == nil }
            if userChats.isEmpty {
                await loadInitialData(limit: Self.initialUserChatLimit)
            }
        }
    }

    private func loadInitialData(limit: Int? = nil) async {
        guard isAuthenticated, let accountID = authManager.currentUser?.id else { return }
        let scope = OfflineStore.shared.scopeGeneration
        let profile = ServerProfile.current()
        let team = teamContext.snapshot
        do {
            let start = NativeSyncPerfLog.now()
            let path = limit.map { "/v1/chats?limit=\($0)" } ?? "/v1/chats"
            let response: ChatListResponse = try await APIClient.shared.request(.get, path: path,
                serverProfile: profile, expectedAccountID: accountID, expectedScope: scope,
                expectedTeamContext: .init(epoch: team.epoch, teamID: team.teamID))
            guard !Task.isCancelled, isAuthenticated, authManager.currentUser?.id == accountID,
                  OfflineStore.shared.scopeGeneration == scope, teamContext.isCurrent(team),
                  ServerProfile.current().apiBaseURL == profile.apiBaseURL else { return }

            await upsertSyncedChats(response.chats, metadataDecryption: .visibleOnly)

            NativeSyncPerfLog.info(
                "phase=restInitialLoad chats=\(response.chats.count) limit=\(limit ?? 0) elapsedMs=\(NativeSyncPerfLog.ms(since: start))"
            )
        } catch {
            print("[MainApp] Failed to load chats: \(error)")
        }
    }

    /// Load master key from Keychain, then bulk-unwrap all per-chat encryption keys.
    private func loadChatKeys(chats: [Chat], userId: String) async {
        let scope = OfflineStore.shared.scopeGeneration
        let server = ServerProfile.current()
        let roster = teamContext.rosterEpoch
        let keyGeneration = ChatKeyManager.shared.cacheGeneration
        func isCurrent() -> Bool {
            !Task.isCancelled && scope == OfflineStore.shared.scopeGeneration &&
                server == ServerProfile.current() && userId == authManager.currentUser?.id &&
                roster == teamContext.rosterEpoch && keyGeneration == ChatKeyManager.shared.cacheGeneration
        }
        do {
            guard let masterKey = try await CryptoManager.shared.loadMasterKey(for: userId), isCurrent() else { return }
            for team in teamContext.teams.filter(\.canRead) {
                guard isCurrent() else { return }
                let records = chats.filter { $0.teamId == team.id }.compactMap { chat -> (chatId: String, encryptedChatKey: String)? in
                    guard let encrypted = chat.encryptedChatKey, !ChatKeyManager.shared.hasKey(for: chat.id) else { return nil }
                    return (chat.id, encrypted)
                }
                await ChatKeyManager.shared.loadChatKeys(from: records, masterKey: team.key, isCurrent: {
                    isCurrent() && teamContext.teams.contains { $0.id == team.id && $0.canRead && $0.updatedAt == team.updatedAt }
                })
                guard isCurrent() else { return }
            }
            let records = chats.compactMap { chat -> (chatId: String, encryptedChatKey: String)? in
                guard chat.teamId == nil, let encrypted = chat.encryptedChatKey, !ChatKeyManager.shared.hasKey(for: chat.id) else { return nil }
                return (chat.id, encrypted)
            }
            guard isCurrent(), !records.isEmpty else { return }
            await ChatKeyManager.shared.loadChatKeys(from: records, masterKey: masterKey, isCurrent: isCurrent)
        } catch {
            print("[MainApp] Failed to load chat keys: \(error)")
        }
    }

    private func loadAccountTopicPreferences() async {
        guard let user = authManager.currentUser,
              let masterKey = try? await CryptoManager.shared.loadMasterKey(for: user.id) else {
            accountInterestTagIds = []
            return
        }

        do {
            let payload = try await TopicPreferencesSettingsStore.decrypt(
                encryptedSettings: user.encryptedSettings,
                masterKey: masterKey
            )
            accountInterestTagIds = payload?.selectedTagIds ?? []
        } catch {
            print("[MainApp] Failed to decrypt topic preferences for local ranking: \(error)")
            accountInterestTagIds = []
        }
    }

    /// Fetches the current daily inspiration from the public API and writes it
    /// to the App Group container so the WidgetKit extension can display it.
    private func syncInspirationToWidget() async {
        let captured = authManager.currentUser.map { user in
            NativeWorkspaceOfflineScope(accountID: user.id,
                server: ServerProfile.current().apiBaseURL.absoluteString, teamID: teamContext.teamID,
                accountGeneration: OfflineStore.shared.scopeGeneration, teamEpoch: teamContext.contextEpoch)
        }
        let baseURL = await ServerProfile.current().apiBaseURL.absoluteString
        let sourceLanguage = "en"
        guard let url = URL(string: "\(baseURL)/v1/default-inspirations?lang=\(sourceLanguage)") else { return }

        do {
            let (data, _) = try await URLSession.shared.data(from: url)

            let response = try DailyInspirationAPIResponse.decode(data)
            if let captured { try? await personalInspirations.acceptPublic(data, scope: captured) }
            if let first = response.inspirations.first {
                // Populate the daily inspiration state for the welcome screen
                dailyInspirations = response.inspirations.map { $0.bannerData(sourceLanguage: sourceLanguage) }

                // Encode as WidgetInspirationData and write to shared App Group container
                let widgetData = WidgetInspirationData(
                    phrase: first.phrase,
                    title: first.title,
                    category: first.category,
                    inspirationId: first.inspirationId,
                    videoTitle: first.video?.title,
                    channelName: first.video?.channelName,
                    thumbnailUrl: first.video?.thumbnailUrl,
                    updatedAt: Date()
                )
                if let defaults = UserDefaults(suiteName: OpenMatesSharedEnvironment.appGroupIdentifier),
                   let encoded = try? JSONEncoder().encode(widgetData) {
                    defaults.set(encoded, forKey: "widget_daily_inspiration")
                }
                WidgetCenter.shared.reloadAllTimelines()
            }
        } catch {
            print("[MainApp] Inspiration API unavailable, using hardcoded default")
            // Hardcoded fallback matching web's hardcodedInspirations.ts
            if dailyInspirations.isEmpty {
                dailyInspirations = [
                    DailyInspirationBanner.DailyInspiration(
                        inspirationId: "hardcoded-dreams",
                        text: "Why does your brain create entire worlds while you sleep?",
                        title: nil,
                        category: "science",
                        iconName: nil
                    ),
                    DailyInspirationBanner.DailyInspiration(
                        inspirationId: "hardcoded-history",
                        text: "What forgotten event quietly changed how people live today?",
                        title: nil,
                        category: "history",
                        iconName: nil
                    ),
                    DailyInspirationBanner.DailyInspiration(
                        inspirationId: "hardcoded-activism",
                        text: "Which everyday choice has a bigger social impact than it seems?",
                        title: nil,
                        category: "activism",
                        iconName: nil
                    )
                ]
            }
        }
    }

    private func deleteChat(_ id: String) {
        let generation = OfflineStore.shared.scopeGeneration
        let scope = sidebarAccountScope
        Task { @MainActor in
            // The core deletes on every device, closes the chat's window and
            // emits the chat list; the Swift stores drop their copy.
            do {
                try await CoreChatActions.shared.deleteChat(chatId: id)
                guard sidebarAccountScope == scope, generation == OfflineStore.shared.scopeGeneration,
                      isAuthenticated else { return }
                applySyncedChatDeletion(id)
                // Confirmed delete is a primary commit action: one light tap.
                NativeHaptics.shared.confirmed(.chatDeleted, id: id, scope: generation.uuidString)
            } catch {
                guard let message = CoreChatActions.userMessage(for: error) else { return }
                ToastManager.shared.show(message, type: .error)
            }
        }
    }

    /// Sidebar and composer search use the bounded recent metadata window.
    /// Opening an older chat directly still uses its authorized selected read.
    private func prepareSearchMetadata(forComposer: Bool = false, forWelcomeGrid: Bool = false) async {
        guard isAuthenticated else { return }
        let scope = OfflineStore.shared.scopeGeneration
        let account = authManager.currentUser?.id
        let profile = ServerProfile.current().apiBaseURL
        let team = teamContext.snapshot
        func isCurrent() -> Bool {
            !Task.isCancelled && isAuthenticated && (forComposer || showSearch || (forWelcomeGrid && welcomeGridMetadataIDs != nil)) &&
                profile == ServerProfile.current().apiBaseURL && ComposerSearchSuggestionsController.isTeamContextCurrent(team) &&
                scope == OfflineStore.shared.scopeGeneration && account == authManager.currentUser?.id
        }
        guard isCurrent() else { return }
        let readableTeams = Set(teamContext.teams.filter(\.canRead).map(\.id))
        let cached = OfflineStore.shared.loadStartupChats(lastOpenedChatId: nil, limit: 100).filter {
            isVisibleUserChat($0) && ($0.teamId == nil || $0.teamId.map(readableTeams.contains) == true)
        }
        let missing = ChatSearchMetadata.missingCachedChats(cached, loaded: chatStore.chats)
        if !missing.isEmpty {
            chatStore.performWithoutPersistence {
                chatStore.upsertChats(missing)
            }
        }
        let recent = cached.filter { WelcomeScreenState.needsMetadataDecryption($0) }
        for start in stride(from: 0, to: recent.count, by: 25) {
            guard isCurrent() else { return }
            await decryptAndUpsertChatMetadata(Array(recent[start..<min(start + 25, recent.count)]), reason: "searchMetadata")
        }
    }

    /// Reveal the next local rows, fetching one metadata page only after this action.
    private func showMoreUserChats() {
        let next = ChatSidebarDisplayPolicy.nextLimit(after: visibleUserChatLimit)
        if filteredSidebarUserChats.count >= next || coreChatList.remainingChatCount == 0 {
            visibleUserChatLimit = next
            return
        }
        let scope = sidebarAccountScope
        let workspace = teamContext.snapshot
        let generation = OfflineStore.shared.scopeGeneration
        Task {
            guard await coreChatList.loadMoreMetadata(), scope == sidebarAccountScope,
                  teamContext.isCurrent(workspace), OfflineStore.shared.scopeGeneration == generation else { return }
            visibleUserChatLimit = next
        }
    }

    private func pinChat(_ chat: Chat) {
        let isPinned = !(chat.isPinned ?? false)
        Task {
            try? await APIClient.shared.request(
                .patch, path: "/v1/chats/\(chat.id)",
                body: ["is_pinned": isPinned]
            ) as Data
            await loadInitialData()
            await coreChatList.refresh()
        }
    }

    private func hideChat(_ id: String) {
        Task {
            try? await APIClient.shared.request(
                .post, path: "/v1/chats/\(id)/hide"
            ) as Data
            chatStore.removeChat(id)
            if selectedChatId == id { selectedChatId = nil }
            await coreChatList.refresh()
        }
    }

    private func renameChat(_ chat: Chat) {
        renameChatId = chat.id
        renameChatTitle = chat.displayTitle
        showRenameAlert = true
    }

    private func submitRename() {
        guard let chatId = renameChatId, !renameChatTitle.isEmpty else { return }
        Task {
            try? await APIClient.shared.request(
                .patch, path: "/v1/chats/\(chatId)",
                body: ["title": renameChatTitle]
            ) as Data
            await loadInitialData()
            await coreChatList.refresh()
        }
    }

    private func unhideChat(_ id: String) {
        Task {
            try? await APIClient.shared.request(
                .post, path: "/v1/chats/\(id)/unhide"
            ) as Data
            await loadInitialData()
            await coreChatList.refresh()
        }
    }

    private func archiveChat(_ id: String) {
        Task {
            try? await APIClient.shared.request(
                .patch, path: "/v1/chats/\(id)",
                body: ["is_archived": true]
            ) as Data
            chatStore.removeChat(id)
            if selectedChatId == id { selectedChatId = nil }
            await coreChatList.refresh()
        }
    }

    // MARK: - WebSocket

    private func retryNativeConnection() {
        guard isAuthenticated, let expected = authManager.sessionRecoveryContext else { return }
        let scope = OfflineStore.shared.scopeGeneration
        let teamEpoch = teamContext.contextEpoch
        Task { @MainActor in
            await authManager.ensureAdmitted(forceReadmit: true)
            guard let current = authManager.sessionRecoveryContext,
                  current.accountID == expected.accountID, current.profile == expected.profile,
                  current.sessionID == expected.sessionID,
                  scope == OfflineStore.shared.scopeGeneration, teamEpoch == teamContext.contextEpoch,
                  authManager.sessionValidationState == .onlineAuthenticated,
                  wsManager.connectionState != .connected else { return }
            // Explicit manual retry admits a new bounded transport budget only
            // after validation, retaining offline keys and pending ciphertext.
            wsManager.disconnect()
            connectWebSocket()
        }
    }

    private func connectWebSocket() {
        #if DEBUG
        // The authenticated navigation fixture has no real server identity.
        guard !isChatNavigationUITestEnabled else { return }
        #endif
        guard isAuthenticated, authManager.hasNetworkAuthority,
              let identity = authManager.sessionRecoveryContext else { return }
        wsManager.configureSessionRecovery { authenticationRejected in
            guard let current = authManager.sessionRecoveryContext,
                  current.accountID == identity.accountID, current.profile == identity.profile,
                  current.sessionID == identity.sessionID else { return .rejected }
            // Transport loss alone does not invalidate the admitted session.
            // A forced readmit recreates the core client and cancels its in-flight REST work.
            await authManager.ensureAdmitted(forceReadmit: authenticationRejected)
            guard let recovered = authManager.sessionRecoveryContext,
                  recovered.accountID == identity.accountID, recovered.profile == identity.profile,
                  recovered.sessionID == identity.sessionID else { return .rejected }
            switch authManager.sessionValidationState {
            case .onlineAuthenticated:
                do {
                    let grant = try await CoreLegacyAccess.socketGrant()
                    return .authenticated(sessionID: grant.sessionId, token: grant.wsToken)
                } catch {
                    NativeDiagnostics.warning("phase=ws.grant error=\(CoreSession.errorClass(error))", category: "websocket")
                    return .rejected
                }
            case .requiresReauthentication, .unauthenticated:
                return .rejected
            default:
                return .unavailable
            }
        }
        wsManager.configureSyncStateProvider {
            chatStore.makeSyncClientState(
                clientSuggestionsCount: syncedNewChatSuggestions.count
            )
        }
        Task { @MainActor in
            // The socket credential is the core's (`CoreLegacyAccess`).
            let grant: LegacySocketGrantRecord
            do {
                grant = try await CoreLegacyAccess.socketGrant()
            } catch {
                NativeDiagnostics.warning("phase=ws.grant error=\(CoreSession.errorClass(error))", category: "websocket")
                return
            }
            guard let current = authManager.sessionRecoveryContext, current.accountID == identity.accountID,
                  current.profile == identity.profile, authManager.hasNetworkAuthority else { return }
            wsManager.connect(
                sessionId: grant.sessionId,
                token: grant.wsToken,
                syncState: chatStore.makeSyncClientState(
                    clientSuggestionsCount: syncedNewChatSuggestions.count
                )
            )
            schedulePendingAssistantResponseFlush()
        }
    }

    private func sendNativeClientLifecycle(isForeground: Bool) {
        guard isAuthenticated, didBootstrapAuthenticatedSession else { return }
        #if os(macOS)
        if !isForeground && NSApp.isActive && appSession.hasVisibleChatWindow { return }
        #endif
        #if os(iOS)
        // A voice call keeps running in the background and needs this chat
        // socket; announce the background state once the call has ended.
        if !isForeground, NativeVoiceCallBackgroundPresence.shared.deferWhileCallRuns(
            callRunning: AssistantSpeechAppRuntime.shared.hasLiveCallReservation,
            { sendNativeClientLifecycle(isForeground: false) }) { return }
        #endif
        wsManager.recoveryLifecycleChanged(isForeground: isForeground)
        Task { @MainActor in
            await sendNativeClientLifecycleMessage(isForeground: isForeground)
        }
    }

    private func sendNativeClientForegroundAndActiveChat() {
        guard isAuthenticated, didBootstrapAuthenticatedSession else { return }
        #if os(macOS)
        guard isKeyChatWindow else { return }
        #endif
        wsManager.recoveryLifecycleChanged(isForeground: true)
        activateProjectReviewOwner(chatID: showNewChat ? nil : selectedChatId)
        Task { @MainActor in
            #if os(macOS)
            guard isKeyChatWindow else { return }
            #endif
            await sendNativeClientLifecycleMessage(isForeground: true)
            await announceActiveChat(showNewChat ? nil : selectedChatId)
        }
    }

    private func sendNativeClientLifecycleMessage(isForeground: Bool) async {
        #if DEBUG
        guard !isChatNavigationUITestEnabled else { return }
        #endif
        #if os(macOS)
        if !isForeground && NSApp.isActive && appSession.hasVisibleChatWindow { return }
        #endif
        wsManager.recoveryLifecycleChanged(isForeground: isForeground)
        #if os(iOS)
        let acknowledgement = NativeLifecycleAcknowledgementCoordinator.shared
        if isForeground {
            guard scenePhase == .active else { return }
            acknowledgement.cancelPending()
        } else {
            guard scenePhase != .active else { return }
            func currentContext() -> NativeLifecycleDeliveryContext? {
                guard isAuthenticated, didBootstrapAuthenticatedSession,
                      let accountID = authManager.currentUser?.id else { return nil }
                return NativeLifecycleDeliveryContext(accountID: accountID, profile: ServerProfile.current(),
                    scope: OfflineStore.shared.scopeGeneration, socketGeneration: wsManager.transportGeneration,
                    scene: scenePhase, applicationIsBackground: UIApplication.shared.applicationState == .background)
            }
            guard let captured = currentContext() else { return }
            let attempt = acknowledgement.begin(captured: captured, current: currentContext,
                disconnect: { wsManager.disconnect() })
            let backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "OpenMatesNativeLifecycle") {
                Task { @MainActor in attempt.expire() }
            }
            attempt.attachBackgroundExecutionEnd {
                if backgroundTask != .invalid { UIApplication.shared.endBackgroundTask(backgroundTask) }
            }
            await attempt.waitForAcknowledgement {
                do {
                    _ = try await wsManager.sendAndWait(WSOutboundMessage(
                        type: "native_client_lifecycle", payload: ["is_foreground": false, "client_type": "apple"]),
                        responseTypes: ["native_client_lifecycle_ack"], timeout: .seconds(3),
                        matching: { ($0["is_foreground"] as? Bool) == false }, beforeSend: {
                            guard let current = currentContext(), captured.matchesSession(current),
                                  current.scene != .active else { throw CancellationError() }
                        })
                } catch {
                    NativeDiagnostics.warning("Native background lifecycle acknowledgement failed: \(type(of: error))",
                                              category: "app_lifecycle")
                    throw error
                }
            }
            return
        }
        #endif

        do {
            try await wsManager.send(WSOutboundMessage(
                type: "native_client_lifecycle",
                payload: ["is_foreground": isForeground, "client_type": "apple"]
            ))
        } catch {
            NativeDiagnostics.warning(
                "Failed to announce native \(isForeground ? "foreground" : "background") state: \(type(of: error))",
                category: "app_lifecycle"
            )
        }
    }

    private func schedulePendingAssistantResponseFlush() {
        guard isAuthenticated, didBootstrapAuthenticatedSession else { return }
        guard !PendingAssistantResponseQueue.shared.all().isEmpty else { return }
        pendingAssistantResponseFlushTask?.cancel()
        pendingAssistantResponseFlushTask = Task { @MainActor in
            for _ in 0..<20 {
                guard isAuthenticated, didBootstrapAuthenticatedSession else { return }
                if wsManager.connectionState == .connected { break }
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            guard wsManager.connectionState == .connected else { return }
            await ChatSendPipeline().flushPendingAssistantResponses(
                wsManager: wsManager,
                chatStore: chatStore
            )
        }
    }

    private func sendScrollPositionUpdate(chatId: String, messageId: String) {
        chatStore.updateLastVisibleMessage(chatId: chatId, messageId: messageId)
        Task {
            do {
                try await wsManager.send(
                    WSOutboundMessage(
                        type: "scroll_position_update",
                        payload: [
                            "chat_id": chatId,
                            "message_id": messageId
                        ]
                    )
                )
            } catch {
                print("[MainApp] Failed to sync scroll position chat=\(chatId.prefix(8)) message=\(messageId.prefix(8)): \(error)")
            }
        }
    }

    private func reportVisibleChatMessages(chatId: String, messageIds: Set<String>) async -> Set<String> {
        guard let accountID = authManager.currentUser?.id else { return [] }
        let scope = OfflineStore.shared.scopeGeneration
        let socketGeneration = wsManager.transportGeneration
        func contextIsCurrent() -> Bool {
            guard isAuthenticated, authManager.currentUser?.id == accountID,
                  OfflineStore.shared.scopeGeneration == scope,
                  wsManager.transportGeneration == socketGeneration,
                  wsManager.connectionState == .connected,
                  selectedWorkspace == .chat, !showNewChat,
                  selectedChatId == chatId, scenePhase == .active else { return false }
            #if os(macOS)
            return isKeyChatWindow && NSApp.isActive
            #else
            return true
            #endif
        }
        guard contextIsCurrent() else { return [] }
        var acknowledged: Set<String> = []
        for messageID in messageIds.sorted() {
            guard contextIsCurrent() else { break }
            let requestID = UUID().uuidString
            do {
                let response = try await wsManager.sendAndWait(
                    WSOutboundMessage(type: "chat_message_viewed", payload: [
                        "request_id": requestID, "chat_id": chatId, "message_id": messageID
                    ]), responseTypes: ["notification_message_viewed_ack", "notification_message_viewed_error"],
                    matching: { ($0["request_id"] as? String) == requestID }, beforeSend: {
                        guard contextIsCurrent() else { throw CancellationError() }
                    }
                )
                guard contextIsCurrent() else { break }
                if response.type == "notification_message_viewed_ack",
                   response.fields["chat_id"] as? String == chatId,
                   response.fields["message_id"] as? String == messageID,
                   response.fields["viewed"] as? Bool == true {
                    acknowledged.insert(messageID)
                }
            } catch {
                NativeDiagnostics.warning("Visible message acknowledgement failed: \(type(of: error))",
                                          category: "chat.notifications")
            }
        }
        return acknowledged
    }

    private func handleChatUpdate(_ notification: Notification) {
        guard appSession.ownsSharedSync(windowRuntimeID) else { return }
        guard let type = notification.userInfo?["type"] as? String,
              let raw = notification.userInfo?["raw"] as? Data else {
            Task { await loadInitialData() }
            return
        }
        // The selected chat's scope-fenced observer applies these receipts.
        // Reloading all workspaces for every queue update creates unnecessary sync.
        if ["message_queued", "queued_message_status", "queued_message_updated",
            "queued_message_started", "queued_message_steered", "queued_message_steer_deferred",
            "queued_handoff_paused", "queued_messages_snapshot"].contains(type) { return }
        if type == "chat_read_status_updated" {
            guard isAuthenticated,
                  let json = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
                  let payload = (json["payload"] ?? json["data"]) as? [String: Any],
                  let id = payload["chat_id"] as? String, let count = payload["unread_count"] as? Int,
                  let chat = chatStore.chat(for: id) ?? OfflineStore.shared.loadChat(id: id),
                  chat.teamId == teamContext.teamID else { return }
            // No suspension: inbound transport and current cached owner scope
            // cannot change between validation and accepting this read receipt.
            if chatStore.chat(for: id) == nil { chatStore.performWithoutPersistence { chatStore.upsertChat(chat) } }
            chatStore.updateUnreadCount(chatId: id, count: count)
            var receiptChat = chat; receiptChat.unreadCount = count
            queueActiveUnreadReadReceipts([receiptChat])
            return
        }
        if type == "last_opened_updated" {
            guard isAuthenticated else { return }
            // Apply before any await so a queued event cannot cross an account
            // switch. The existing socket generation fences the inbound frame.
            if let accountId = authManager.currentUser?.id,
               let envelope = try? syncDecoder.decode(WSEnvelope<LastOpenedChatSyncPayload>.self, from: raw),
               let payload = envelope.payload ?? envelope.data {
                if chatStore.chat(for: payload.chatId) == nil,
                   let cached = OfflineStore.shared.loadChat(id: payload.chatId) {
                    chatStore.performWithoutPersistence { chatStore.upsertChat(cached) }
                }
                authManager.updateLastOpened(payload.chatId, accountId: accountId)
            }
            return
        }
        let messageScope = notification.userInfo?["accountScope"] as? UUID
        let messageTransport = notification.userInfo?["transportGeneration"] as? Int
        let messageTeam = teamContext.snapshot
        Task { @MainActor in
            guard messageScope == nil || messageScope == OfflineStore.shared.scopeGeneration,
                  messageTransport == nil || messageTransport == wsManager.transportGeneration,
                  teamContext.isCurrent(messageTeam) else { return }
            if Self.draftSyncEventTypes.contains(type) {
                return
            }
            await processChatUpdate(type: type, raw: raw)
        }
    }

    private func processChatUpdate(type: String, raw: Data) async {
        do {
            switch type {
            case "project_task_sync":
                if let envelope = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
                   let payload = envelope["payload"] as? [String: Any], payload["final"] as? Bool == true,
                   let accountID = authManager.currentUser?.id {
                    NativeWorkspaceOfflineRuntime.markDirty(accountID: accountID, teamID: teamContext.teamID)
                    foregroundWorkspaceDidNavigate()
                }
            case "workflow_chat_deliveries_available":
                guard let envelope = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
                      let payload = (envelope["payload"] ?? envelope["data"]) as? [String: Any],
                      let deliveries = payload["deliveries"] as? [[String: Any]] else { return }
                await applyAvailableWorkflowMessages(deliveries)
            case "new_chat_message":
                let envelope = try syncDecoder.decode(WSEnvelope<NewChatMessagePayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                await applyNewChatMessage(payload)

            case "ai_typing_started":
                let envelope = try syncDecoder.decode(WSEnvelope<AITypingStartedSyncPayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                await applyTypingStartedMetadata(payload)

            case "ai_background_response_completed":
                let envelope = try syncDecoder.decode(WSEnvelope<AIBackgroundResponseCompletedPayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                await applyAssistantCompletion(
                    chatId: payload.chatId,
                    messageId: payload.messageId,
                    userMessageId: payload.userMessageId,
                    content: payload.fullContent,
                    createdAt: nil,
                    modelName: payload.modelName,
                    category: payload.category,
                    rejectionReason: payload.rejectionReason,
                    source: "background",
                    continuesTurn: payload.continuesTurn
                )

            case "pending_ai_response":
                let envelope = try syncDecoder.decode(WSEnvelope<PendingAIResponsePayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                await applyAssistantCompletion(
                    chatId: payload.chatId,
                    messageId: payload.messageId,
                    userMessageId: nil,
                    content: payload.content,
                    createdAt: payload.firedAt,
                    modelName: payload.modelName,
                    category: payload.category,
                    rejectionReason: nil,
                    source: "pending"
                )

            case "chat_deleted":
                let envelope = try syncDecoder.decode(WSEnvelope<ChatDeletedSyncPayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                applySyncedChatDeletion(payload.chatId)

            case "focus_mode_pending":
                guard isAuthenticated, let envelope = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
                      let payload = (envelope["payload"] ?? envelope["data"]) as? [String: Any] else { return }
                configurePendingProjectFocus()
                PendingProjectFocusStore.shared.ingest(fields: payload, scope: OfflineStore.shared.scopeGeneration)

            case "chat_context_applied":
                guard let envelope = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
                      let payload = (envelope["payload"] ?? envelope["data"]) as? [String: Any] else { return }
                await applyChatContextReceipt(payload)

            case "project_authoring_available":
                guard let envelope = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
                      let frame = (envelope["payload"] ?? envelope["data"]) as? [String: Any],
                      let chatID = frame["chat_id"] as? String else { return }
                let events = try await NativeProjectAuthoringClient.shared.assess(frame, messages: chatStore.messages(for: chatID))
                for event in events { await applyChatContextReceipt(["chat_id": chatID, "event": event]) }

            case "new_system_message":
                guard let envelope = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
                      let payload = (envelope["payload"] ?? envelope["data"]) as? [String: Any] else { return }
                await applyEncryptedSystemMessage(payload)

            case "focus_mode_activated":
                let envelope = try syncDecoder.decode(WSEnvelope<FocusModeActivatedPayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                await applyFocusModeActivated(payload)

            case "focus_phases_updated":
                let envelope = try syncDecoder.decode(WSEnvelope<FocusPhasesUpdatedPayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                enqueueFocusPhasesUpdated(payload)

            default:
                await loadInitialData()
            }
        } catch {
            NativeDiagnostics.warning("Chat update unavailable: \(type)", category: "chat.sync")
            await loadInitialData()
        }
    }

    // Broker identity stays outside payload routing; tools never choose another
    // account/chat or invoke an ordinary text send to simulate completion.
    private func routeVoiceCallArtifact(scope: NativeVoiceCallScope, callID: String,
                                       frame: NativeVoiceCallFrame) async throws -> NativeVoiceCallArtifactDisposition {
        try nativeVoiceCalls.require(scope: scope, callID: callID)
        guard frame["call_id"]?.string == callID,
              let assistantID = frame["assistant_message_id"]?.string, !assistantID.isEmpty,
              let userID = frame["user_message_id"]?.string, !userID.isEmpty,
              frame["function_call_id"]?.string?.isEmpty == false,
              let payload = frame["payload"]?.object,
              payload["chat_id"] == nil || payload["chat_id"]?.string == scope.chatID else { throw NativeVoiceCallError.invalidResponse }
        let bytes = try JSONEncoder().encode(payload)
        guard bytes.count <= NativeVoiceCallWire.maximumFrameBytes,
              var fields = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw NativeVoiceCallError.invalidResponse }
        fields["chat_id"] = scope.chatID
        let transport = wsManager.transportGeneration
        let ownerFence: @MainActor () throws -> Void = {
            try nativeVoiceCalls.requireOwner(scope)
            guard wsManager.transportGeneration == transport else { throw NativeVoiceCallError.connectionLost }
        }
        switch frame["type"]?.string {
        case "voice_embed":
            return try await nativeVoiceCalls.finishAdmittedArtifact(scope: scope, callID: callID) {
                try await persistVoiceCallArtifact(scope: scope, callID: callID, frame: frame,
                    transport: transport)
            }
        case "voice_context":
            guard var event = fields["event"] as? [String: Any] else { throw NativeVoiceCallError.invalidResponse }
            event["chat_id"] = scope.chatID; event["assistant_message_id"] = assistantID; event["user_message_id"] = userID
            let routed: [String: Any] = ["chat_id": scope.chatID, "event": event]
            guard let receipt = AppliedChatContextReceipt.parse(routed) else { throw NativeVoiceCallError.invalidResponse }
            await applyChatContextReceipt(routed)
            try ownerFence()
            guard let stored = chatStore.messages(for: scope.chatID).first(where: { $0.id == receipt.messageID }),
                  stored.content == receipt.content, stored.encryptedContent?.isEmpty == false,
                  !PendingAssistantResponseQueue.shared.all().contains(where: { $0.chatId == scope.chatID && $0.messageId == receipt.messageID })
            else { throw NativeVoiceCallError.persistenceFailed }
            return .presented
        case "voice_focus":
            guard let focusID = fields["focus_id"] as? String, !focusID.isEmpty else { throw NativeVoiceCallError.invalidResponse }
            let event = fields["event"] as? String ?? fields["event_for_client"] as? String
            if event == "focus_mode_pending" {
                // Existing native countdown currently implements only a Project
                // base with delayed activation. Other policies need their real UI.
                guard focusID.hasPrefix("project-"), fields["selected_specialist"] == nil || fields["selected_specialist"] is NSNull,
                      fields["activation_policy"] == nil || fields["activation_policy"] as? String == "delayed",
                      let embedID = fields["embed_id"] as? String, UUID(uuidString: embedID) != nil,
                      let seconds = fields["expires_at"] as? NSNumber, seconds.doubleValue.isFinite else { return .unsupported }
                fields["expires_at"] = seconds.doubleValue
                configurePendingProjectFocus()
                PendingProjectFocusStore.shared.ingest(fields: fields, scope: scope.workspaceGeneration)
                guard PendingProjectFocusStore.shared.entry(chatID: scope.chatID, embedID: embedID) != nil else { throw NativeVoiceCallError.invalidResponse }
                return .presented
            }
            guard event == "focus_mode_activated", let existing = chatStore.chat(for: scope.chatID),
                  let key = ChatKeyManager.shared.key(for: scope.chatID) else { return .unsupported }
            let encrypted = try await CryptoManager.shared.encryptContent(focusID, key: key)
            try ownerFence()
            var phases = existing.encryptedFocusPhaseState
            if let saved = phases {
                let text = try await CryptoManager.shared.decryptContent(base64String: saved, key: key)
                try ownerFence()
                guard let data = text.data(using: .utf8), var states = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw NativeVoiceCallError.contextUnavailable }
                if !focusID.hasPrefix("project-") { states.removeValue(forKey: focusID) }
                let serialized = try JSONSerialization.data(withJSONObject: states)
                phases = try await CryptoManager.shared.encryptContent(String(decoding: serialized, as: UTF8.self), key: key)
                try ownerFence()
            }
            try await wsManager.send(WSOutboundMessage(type: "update_encrypted_active_focus_id", payload: [
                "chat_id": scope.chatID, "encrypted_active_focus_id": encrypted]), beforeSend: ownerFence)
            try ownerFence()
            chatStore.updateActiveFocus(chatId: scope.chatID, encryptedActiveFocusId: encrypted, activeFocusId: focusID)
            chatStore.updateFocusPhaseState(chatId: scope.chatID, encrypted: phases)
            return .presented // Broker confirmed activation; actual local projection + encrypted metadata send.
        default: return .unsupported
        }
    }

    /// Actual committed artifacts may finish after normal hangup. They retain
    /// their original call/user/assistant/function identity and owner send fence.
    private func persistVoiceCallArtifact(scope: NativeVoiceCallScope, callID: String,
        frame: NativeVoiceCallFrame, transport: Int
    ) async throws -> NativeVoiceCallArtifactDisposition {
        guard let payload = frame["payload"]?.object,
              let assistantID = frame["assistant_message_id"]?.string,
              let userID = frame["user_message_id"]?.string,
              let functionID = frame["function_call_id"]?.string else { throw NativeVoiceCallError.invalidResponse }
        let data = try JSONEncoder().encode(payload)
        guard var fields = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let embedID = fields["embed_id"] as? String else { throw NativeVoiceCallError.invalidResponse }
        fields["chat_id"] = scope.chatID; fields["message_id"] = assistantID
        let ownerFence: @MainActor () throws -> Void = {
            try nativeVoiceCalls.requireOwner(scope)
            guard wsManager.transportGeneration == transport else { throw NativeVoiceCallError.connectionLost }
        }
        try ownerFence()
        let committed: Bool
        if fields["content"] == nil, fields["embed_reference"] is String {
            _ = try NativeVoiceCallArtifactReference.fromPayload(payload)
            var materialized = false
            // The ordinary sync socket owns reference-only content. This bounded
            // wait observes actual ciphertext, never acknowledges a queued read.
            for attempt in 0..<20 {
                materialized = try await wsManager.requestVoiceArtifactReference(embedID: embedID,
                    chatID: scope.chatID, validate: ownerFence)
                if materialized { break }
                if attempt < 19 { try await Task.sleep(for: .milliseconds(100)) }
            }
            guard materialized else { throw NativeVoiceCallError.persistenceFailed }
            committed = true
        } else {
            committed = try await wsManager.handleVoiceArtifact(fields, validate: ownerFence)
            if !committed, fields["status"] as? String != "processing" { throw NativeVoiceCallError.persistenceFailed }
        }
        try ownerFence()
        if committed, let reference = try NativeVoiceCallArtifactReference.fromPayload(payload) {
            try await nativeVoiceCalls.associateCommittedArtifact(scope: scope, callID: callID,
                functionCallID: functionID, assistantMessageID: assistantID, userMessageID: userID,
                reference: reference.fields)
            try ownerFence()
        }
        return .presented
    }

    private func configurePendingProjectFocus() {
        PendingProjectFocusStore.shared.configure(scope: OfflineStore.shared.scopeGeneration,
            complete: { try await NativeProjectAuthoringClient.shared.completePendingFocus($0) },
            reject: { try await NativeProjectAuthoringClient.shared.rejectPendingFocus($0) })
    }

    /// Persist only accepted live receipts through the existing chat ciphertext boundary.
    private func applyChatContextReceipt(_ payload: [String: Any]) async {
        guard isAuthenticated, let receipt = AppliedChatContextReceipt.parse(payload),
              let accountID = authManager.currentUser?.id,
              let chat = chatStore.chat(for: receipt.chatID),
              let key = ChatKeyManager.shared.key(for: receipt.chatID),
              ChatKeyManager.shared.encryptedKey(for: receipt.chatID) == chat.encryptedChatKey else { return }
        let scope = OfflineStore.shared.scopeGeneration
        let keyGeneration = ChatKeyManager.shared.cacheGeneration
        let server = ServerProfile.current()
        let transport = wsManager.transportGeneration
        let receiptTeam = TeamWorkspaceContext.shared.snapshot
        guard chat.teamId == receiptTeam.teamID else { return }
        let contextIsCurrent = {
            isAuthenticated && authManager.currentUser?.id == accountID && OfflineStore.shared.scopeGeneration == scope &&
                ChatKeyManager.shared.cacheGeneration == keyGeneration && ServerProfile.current() == server && wsManager.transportGeneration == transport &&
                TeamWorkspaceContext.shared.isCurrent(receiptTeam)
        }
        guard !chatStore.messages(for: receipt.chatID).contains(where: { $0.id == receipt.messageID }) else { return }
        do {
            let encrypted = try await CryptoManager.shared.encryptContent(receipt.content, key: key)
            guard contextIsCurrent(), !chatStore.messages(for: receipt.chatID).contains(where: { $0.id == receipt.messageID }) else { return }
            let message = Message(id: receipt.messageID, chatId: receipt.chatID, role: .system,
                content: receipt.content, encryptedContent: encrypted, createdAt: Self.isoString(fromUnixSeconds: receipt.createdAt),
                updatedAt: nil, appId: nil, isStreaming: false, embedRefs: nil)
            do {
                _ = try await ChatSendPipeline().persistCompletedAssistantMessage(message, userMessageId: nil,
                    wsManager: wsManager, chatStore: chatStore)
            } catch {
                guard contextIsCurrent() else { return }
                PendingAssistantResponseQueue.shared.add(messageId: receipt.messageID, chatId: receipt.chatID)
                NativeDiagnostics.warning("Applied context ciphertext queued for retry", category: "chat.context")
            }
        } catch {
            NativeDiagnostics.warning("Applied context receipt encryption unavailable", category: "chat.context")
        }
    }

    /// Other devices already persisted this record. Decrypt without replaying work or acknowledgments.
    private func applyEncryptedSystemMessage(_ payload: [String: Any]) async {
        guard isAuthenticated, let chatID = payload["chat_id"] as? String,
              let record = payload["data"] as? [String: Any], record["role"] as? String == "system",
              let id = record["message_id"] as? String, let encrypted = record["encrypted_content"] as? String,
              let createdAt = record["created_at"] as? Int, let accountID = authManager.currentUser?.id else { return }
        let scope = OfflineStore.shared.scopeGeneration
        await loadChatKeyIfNeeded(chatId: chatID, encryptedChatKey: record["encrypted_chat_key"] as? String)
        guard authManager.currentUser?.id == accountID, OfflineStore.shared.scopeGeneration == scope,
              chatStore.chat(for: chatID) != nil, let key = ChatKeyManager.shared.key(for: chatID),
              !chatStore.messages(for: chatID).contains(where: { $0.id == id }) else { return }
        do {
            let content = try await CryptoManager.shared.decryptContent(base64String: encrypted, key: key)
            guard authManager.currentUser?.id == accountID, OfflineStore.shared.scopeGeneration == scope,
                  !chatStore.messages(for: chatID).contains(where: { $0.id == id }) else { return }
            chatStore.appendMessage(Message(id: id, chatId: chatID, role: .system, content: content, encryptedContent: encrypted,
                createdAt: Self.isoString(fromUnixSeconds: createdAt), updatedAt: nil, appId: nil, isStreaming: false, embedRefs: nil), to: chatID)
            if let versions = payload["versions"] as? [String: Any], let version = versions["messages_v"] as? Int {
                chatStore.advanceMessagesVersion(chatId: chatID, to: version)
            }
        } catch { NativeDiagnostics.warning("Synced system receipt decryption unavailable", category: "chat.context") }
    }

    /// Discovery and notification taps use one existing owner-fenced encrypted
    /// delivery protocol. Run success is not required for a committed message.
    private func applyAvailableWorkflowMessages(_ deliveries: [[String: Any]]) async {
        guard authManager.hasNetworkAuthority, let accountID = authManager.currentUser?.id,
              teamContext.teamID == nil else { return }
        let scope = OfflineStore.shared.scopeGeneration
        let team = teamContext.snapshot
        let transport = wsManager.transportGeneration
        let authority = authManager.networkAuthority?.generation
        let isCurrent: @MainActor () -> Bool = {
            authManager.hasNetworkAuthority && authManager.currentUser?.id == accountID &&
                authManager.networkAuthority?.generation == authority &&
                OfflineStore.shared.scopeGeneration == scope && teamContext.isCurrent(team) &&
                wsManager.transportGeneration == transport && wsManager.connectionState == .connected
        }
        for delivery in deliveries {
            guard isCurrent(), ["delivery_pending", "claimed"].contains(delivery["status"] as? String ?? "") else { continue }
            let fields = delivery.compactMapValues { $0 as? String }
            guard let route = WorkflowCompletionRoute.parse(fields),
                  let chatID = route.chatID, let messageID = route.messageID else { continue }
            // An unexpired other-device lease is retried after its fence expires.
            if let expires = delivery["claim_expires_at"] as? Int,
               expires > Int(Date().timeIntervalSince1970), delivery["status"] as? String == "claimed" {
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(expires - Int(Date().timeIntervalSince1970) + 1))
                    guard isCurrent() else { return }
                    await applyAvailableWorkflowMessages([delivery.merging(["status": "delivery_pending"]) { _, new in new }])
                }
                continue
            }
            do {
                let freshlyCommitted = try await WorkflowCompletionDelivery.persistIfNeeded(route, accountID: accountID,
                    socket: wsManager, isCurrent: isCurrent)
                guard isCurrent() else { return }
                let chat = try await pushManager.workflowMessageForNotification(chatId: chatID,
                    messageId: messageID, isCurrent: isCurrent)
                guard isCurrent(), let message = chatStore.messages(for: chatID).first(where: { $0.id == messageID }) else { continue }
                if freshlyCommitted { showAssistantNotificationIfNeeded(chat: chat, message: message, source: "pending") }
            } catch {
                NativeDiagnostics.warning("Workflow message recovery remains pending: \(type(of: error))", category: "push_notifications")
            }
        }
    }

    // A named function, not a local closure: the closure form crashes the Swift 6.4.2
    // (Xcode 27.2) optimiser in SemanticARCOpts during Release archives.
    private static func containsFinalizedMessage(_ messages: [Message], id: String) -> Bool {
        for message in messages where message.id == id && message.isStreaming != true {
            if message.content?.isEmpty == false || message.encryptedContent?.isEmpty == false {
                return true
            }
        }
        return false
    }

    private func applyNewChatMessage(_ payload: NewChatMessagePayload) async {
        guard authManager.hasNetworkAuthority else { return }
        let authority = authManager.networkAuthority?.generation
        let scope = OfflineStore.shared.scopeGeneration
        let team = teamContext.snapshot
        let account = authManager.currentUser?.id
        let hadMessage = Self.containsFinalizedMessage(
            chatStore.messages(for: payload.chatId), id: payload.messageId
        ) || Self.containsFinalizedMessage(
            OfflineStore.shared.loadMessages(chatId: payload.chatId), id: payload.messageId
        )
        await loadChatKeyIfNeeded(chatId: payload.chatId, encryptedChatKey: payload.encryptedChatKey)
        guard authManager.hasNetworkAuthority, authority == authManager.networkAuthority?.generation,
              scope == OfflineStore.shared.scopeGeneration, teamContext.isCurrent(team),
              account == authManager.currentUser?.id else { return }
        var content = payload.content
        if content.isEmpty, let ciphertext = payload.encryptedContent {
            guard let key = ChatKeyManager.shared.key(for: payload.chatId),
                  let plaintext = try? await CryptoManager.shared.decryptContent(base64String: ciphertext, key: key) else { return }
            guard authManager.hasNetworkAuthority, authority == authManager.networkAuthority?.generation,
                  scope == OfflineStore.shared.scopeGeneration, teamContext.isCurrent(team),
                  account == authManager.currentUser?.id else { return }
            content = plaintext
        }

        let createdAt = Self.isoString(fromUnixSeconds: payload.createdAt)
        let lastMessageAt = Self.isoString(fromUnixSeconds: payload.lastEditedOverallTimestamp ?? payload.createdAt)
        let existing = chatStore.chat(for: payload.chatId)
        var chat = Chat(
            id: payload.chatId,
            title: existing?.title,
            lastMessageAt: lastMessageAt,
            createdAt: existing?.createdAt ?? createdAt,
            updatedAt: lastMessageAt,
            isArchived: existing?.isArchived ?? false,
            isPinned: existing?.isPinned ?? false,
            appId: existing?.appId ?? "ai",
            category: existing?.category,
            icon: existing?.icon,
            chatSummary: existing?.chatSummary,
            encryptedTitle: payload.encryptedTitle ?? existing?.encryptedTitle,
            encryptedCategory: payload.encryptedCategory ?? existing?.encryptedCategory,
            encryptedIcon: existing?.encryptedIcon,
            encryptedChatSummary: existing?.encryptedChatSummary,
            encryptedFollowUpRequestSuggestions: existing?.encryptedFollowUpRequestSuggestions,
            encryptedAutoSpeakResponse: existing?.encryptedAutoSpeakResponse,
            encryptedChatKey: payload.encryptedChatKey ?? existing?.encryptedChatKey,
            messagesV: payload.messagesV ?? existing?.messagesV,
            // An encrypted title in the first-message payload can be the
            // empty preflight placeholder. Only a confirmed metadata version
            // marks the generated title as established.
            titleV: existing?.titleV ?? 0,
            draftV: existing?.draftV,
            lastVisibleMessageId: existing?.lastVisibleMessageId,
            parentId: payload.parentId ?? existing?.parentId,
            isSubChat: payload.isSubChat ?? existing?.isSubChat,
            encryptedFocusPhaseState: existing?.encryptedFocusPhaseState,
            encryptedActiveFocusId: existing?.encryptedActiveFocusId,
            activeFocusId: existing?.activeFocusId,
            isHidden: existing?.isHidden,
            isHiddenCandidate: existing?.isHiddenCandidate
        )
        chat = await decryptChatMetadata(chat)
        guard authManager.hasNetworkAuthority, authority == authManager.networkAuthority?.generation,
              scope == OfflineStore.shared.scopeGeneration, teamContext.isCurrent(team),
              account == authManager.currentUser?.id else { return }
        chatStore.upsertChat(chat)

        let message = Message(
            id: payload.messageId,
            chatId: payload.chatId,
            role: MessageRole(rawValue: payload.role ?? "user") ?? .user,
            content: content,
            encryptedContent: payload.encryptedContent,
            createdAt: createdAt,
            updatedAt: nil,
            appId: payload.role == "assistant" ? (chat.category ?? chat.appId) : nil,
            isStreaming: false,
            embedRefs: nil,
            encryptedPIIMappings: payload.encryptedPiiMappings
        )
        chatStore.appendMessage(message, to: payload.chatId)
        if !hadMessage { showAssistantNotificationIfNeeded(chat: chat, message: message, source: "background") }
        if let pendingTyping = pendingTypingMetadata.take(for: payload.messageId) {
            await applyTypingStartedMetadata(pendingTyping)
        }
        NativeSyncPerfLog.info("phase=newChatMessageSync chat=\(payload.chatId.prefix(8)) message=\(payload.messageId.prefix(8))")
    }

    private func applyTypingStartedMetadata(_ payload: AITypingStartedSyncPayload) async {
        if let turnID = payload.userMessageId ?? payload.messageId,
           let scope = ActiveChatsCoordinator.shared.currentScope {
            ActiveChatsCoordinator.shared.started(chatID: payload.chatId, turnID: turnID,
                scope: scope)
            if let messageID = payload.messageId, messageID != turnID {
                ActiveChatsCoordinator.shared.adoptServerTurn(chatID: payload.chatId,
                    provisionalTurnID: turnID, serverTurnID: messageID, scope: scope)
            }
        }
        await loadChatKeyIfNeeded(chatId: payload.chatId, encryptedChatKey: payload.encryptedChatKey)

        let existing = chatStore.chat(for: payload.chatId)
        let now = ISO8601DateFormatter().string(from: Date())
        var chat = Chat(
            id: payload.chatId,
            title: existing?.title,
            lastMessageAt: existing?.lastMessageAt ?? now,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            isArchived: existing?.isArchived ?? false,
            isPinned: existing?.isPinned ?? false,
            appId: existing?.appId ?? "ai",
            category: existing?.category,
            icon: existing?.icon,
            chatSummary: existing?.chatSummary,
            encryptedTitle: existing?.encryptedTitle,
            encryptedCategory: existing?.encryptedCategory,
            encryptedIcon: existing?.encryptedIcon,
            encryptedChatSummary: existing?.encryptedChatSummary,
            encryptedFollowUpRequestSuggestions: existing?.encryptedFollowUpRequestSuggestions,
            encryptedAutoSpeakResponse: existing?.encryptedAutoSpeakResponse,
            encryptedChatKey: payload.encryptedChatKey ?? existing?.encryptedChatKey,
            messagesV: existing?.messagesV,
            titleV: existing?.titleV,
            draftV: existing?.draftV,
            lastVisibleMessageId: existing?.lastVisibleMessageId,
            parentId: existing?.parentId,
            isSubChat: existing?.isSubChat,
            encryptedFocusPhaseState: existing?.encryptedFocusPhaseState,
            encryptedActiveFocusId: existing?.encryptedActiveFocusId,
            activeFocusId: existing?.activeFocusId
        )
        chatStore.upsertChat(chat)
        if pendingTypingMetadata.deferIfMessageMissing(
            payload,
            messageExists: payload.userMessageId.map {
                userMessageId in chatStore.messages(for: payload.chatId).contains { $0.id == userMessageId }
            } ?? true
        ) {
            NativeSyncPerfLog.info("phase=typingStartedMetadataDeferred chat=\(payload.chatId.prefix(8))")
            return
        }
        chat = await persistEncryptedUserStorage(payload: payload, initialChat: chat)
        chat = await decryptChatMetadata(chat)
        chatStore.upsertChat(chat)
        NativeSyncPerfLog.info("phase=typingStartedMetadata chat=\(payload.chatId.prefix(8)) hasTitle=\(payload.title != nil) hasCategory=\(payload.category != nil)")
    }

    private func persistEncryptedUserStorage(
        payload: AITypingStartedSyncPayload,
        initialChat: Chat
    ) async -> Chat {
        guard let assistantMessageId = payload.messageId,
              !assistantMessageId.isEmpty,
              let userMessageId = payload.userMessageId else {
            NativeDiagnostics.warning("Encrypted user storage metadata is incomplete", category: "chat_sync")
            return initialChat
        }
        let metadata = StreamingClient.ChatMetadata(
            title: payload.title,
            iconNames: payload.iconNames ?? [],
            category: payload.category,
            modelName: payload.modelName,
            providerName: payload.providerName,
            serverRegion: payload.serverRegion,
            userMessageId: userMessageId,
            encryptedChatKey: payload.encryptedChatKey
        )

        for attempt in 0...Self.encryptedUserStorageRetryLimit {
            if let userMessage = chatStore.messages(for: payload.chatId).first(where: { $0.id == userMessageId }) {
                do {
                    return try await ChatSendPipeline().sendEncryptedUserStoragePackage(
                        chat: chatStore.chat(for: payload.chatId) ?? initialChat,
                        userMessage: userMessage,
                        assistantTaskId: assistantMessageId,
                        metadata: metadata,
                        wsManager: wsManager,
                        chatStore: chatStore
                    )
                } catch {
                    if attempt == Self.encryptedUserStorageRetryLimit {
                        NativeDiagnostics.error(
                            "Encrypted user storage retry exhausted errorType=\(type(of: error))",
                            category: "chat_sync"
                        )
                        return initialChat
                    }
                }
            } else if attempt == Self.encryptedUserStorageRetryLimit {
                NativeDiagnostics.warning(
                    "Encrypted user storage retry exhausted because the originating message is unavailable",
                    category: "chat_sync"
                )
                return initialChat
            }
            try? await Task.sleep(for: .milliseconds(Self.encryptedUserStorageRetryDelayMilliseconds))
            guard !Task.isCancelled else { return initialChat }
        }
        return initialChat
    }

    private func applyAssistantCompletion(
        chatId: String,
        messageId: String,
        userMessageId: String?,
        content: String,
        createdAt: Int?,
        modelName: String?,
        category: String?,
        rejectionReason: String?,
        source: String,
        continuesTurn: Bool = false
    ) async {
        guard !chatId.isEmpty, !messageId.isEmpty else { return }
        let completionScope = OfflineStore.shared.scopeGeneration
        let completionAccount = authManager.currentUser?.id
        let completionTeam = teamContext.snapshot
        if !continuesTurn, let scope = ActiveChatsCoordinator.shared.currentScope {
            ActiveChatsCoordinator.shared.finished(chatID: chatId, turnID: messageId, scope: scope)
            if let userMessageId {
                ActiveChatsCoordinator.shared.finished(chatID: chatId, turnID: userMessageId, scope: scope)
            }
        }
        guard !content.isEmpty else { return }
        // The core persists and draws the replies of its own turns; a second Swift copy would double-store them.
        guard !CoreChatActions.shared.turnMessageIDs.contains(messageId),
              !CoreChatActions.shared.hasActiveTurn(in: chatId) else {
            NativeSyncPerfLog.info("phase=assistantCompletionSkip source=\(source) chat=\(chatId.prefix(8)) message=\(messageId.prefix(8)) reason=core_turn")
            return
        }
        guard !chatStore.messages(for: chatId).contains(where: { $0.id == messageId }) else {
            NativeSyncPerfLog.info("phase=assistantCompletionSkip source=\(source) chat=\(chatId.prefix(8)) message=\(messageId.prefix(8)) reason=duplicate")
            return
        }
        guard let existingChat = chatStore.chat(for: chatId) else {
            NativeSyncPerfLog.warning("phase=assistantCompletionMissingChat source=\(source) chat=\(chatId.prefix(8))")
            await loadInitialData()
            return
        }

        let timestamp = Self.isoString(fromUnixSeconds: createdAt)
        let role: MessageRole = rejectionReason == nil ? .assistant : .system
        let rawMessage = Message(
            id: messageId,
            chatId: chatId,
            role: role,
            content: content,
            encryptedContent: nil,
            createdAt: timestamp,
            updatedAt: nil,
            appId: category ?? existingChat.category ?? existingChat.appId,
            isStreaming: false,
            embedRefs: nil,
            modelName: modelName,
            category: category
        )
        let message = rawMessage

        let nextMessagesV = max(existingChat.messagesV ?? 0, chatStore.messages(for: chatId).count) + 1
        let updatedChat = Chat(
            id: existingChat.id,
            title: existingChat.title,
            lastMessageAt: timestamp,
            createdAt: existingChat.createdAt,
            updatedAt: timestamp,
            isArchived: existingChat.isArchived,
            isPinned: existingChat.isPinned,
            appId: existingChat.appId,
            category: category ?? existingChat.category,
            icon: existingChat.icon,
            chatSummary: existingChat.chatSummary,
            encryptedTitle: existingChat.encryptedTitle,
            encryptedCategory: existingChat.encryptedCategory,
            encryptedIcon: existingChat.encryptedIcon,
            encryptedChatSummary: existingChat.encryptedChatSummary,
            encryptedFollowUpRequestSuggestions: existingChat.encryptedFollowUpRequestSuggestions,
            encryptedAutoSpeakResponse: existingChat.encryptedAutoSpeakResponse,
            encryptedChatKey: existingChat.encryptedChatKey,
            messagesV: nextMessagesV,
            titleV: existingChat.titleV,
            draftV: existingChat.draftV,
            lastVisibleMessageId: existingChat.lastVisibleMessageId,
            parentId: existingChat.parentId,
            isSubChat: existingChat.isSubChat,
            subChatSettings: existingChat.subChatSettings,
            budgetLimit: existingChat.budgetLimit,
            budgetSpent: existingChat.budgetSpent,
            encryptedFocusPhaseState: existingChat.encryptedFocusPhaseState,
            encryptedActiveFocusId: existingChat.encryptedActiveFocusId,
            activeFocusId: existingChat.activeFocusId
        )
        guard completionScope == OfflineStore.shared.scopeGeneration,
              completionAccount == authManager.currentUser?.id, teamContext.isCurrent(completionTeam) else { return }
        chatStore.upsertChat(updatedChat)
        chatStore.appendMessage(message, to: chatId)
        NativeSyncPerfLog.info("phase=assistantCompletionApplied source=\(source) chat=\(chatId.prefix(8)) message=\(messageId.prefix(8)) role=\(role.rawValue)")
        // The accepted store merge preserves Team/count/share identity when a
        // completion payload only carries response metadata.
        let acceptedChat = chatStore.chat(for: chatId) ?? updatedChat
        if !continuesTurn { showAssistantNotificationIfNeeded(chat: acceptedChat, message: message, source: source) }

        if !wsManager.ownsRecoveryPersistence(messageId: messageId) {
            do {
                _ = try await ChatSendPipeline().persistCompletedAssistantMessage(
                    message,
                    userMessageId: userMessageId,
                    wsManager: wsManager,
                    chatStore: chatStore
                )
            } catch {
                print("[MainApp] Failed to persist assistant completion source=\(source) chat=\(chatId.prefix(8)) message=\(messageId.prefix(8)): \(error)")
            }
        }
    }

    private func showAssistantNotificationIfNeeded(chat: Chat, message: Message, source: String) {
        guard source == "background" || source == "pending" else { return }
        guard message.role == .assistant, chat.teamId == teamContext.teamID, isAuthenticated else { return }
        if !UnreadMessagesStore.shared.isActivelyViewing(chatID: chat.id, teamID: chat.teamId) {
            if let count = UnreadMessagesStore.shared.incrementUnread(chatId: chat.id, messageID: message.id, teamID: chat.teamId) {
                chatStore.updateUnreadCount(chatId: chat.id, count: count)
            }
        }
        guard scenePhase != .active else { return }

        pushManager.showChatMessageNotification(
            chatId: chat.id, message: message
        )
    }

    private func applyFocusModeActivated(_ payload: FocusModeActivatedPayload) async {
        guard let existing = chatStore.chat(for: payload.chatId) else { return }
        await loadChatKeyIfNeeded(chatId: payload.chatId, encryptedChatKey: existing.encryptedChatKey)
        guard let key = ChatKeyManager.shared.key(for: payload.chatId),
              let encryptedFocusId = try? await CryptoManager.shared.encryptContent(payload.focusId, key: key) else {
            NativeSyncPerfLog.warning("phase=focusModeActivated reason=missingKey")
            return
        }
        var phaseCiphertext = existing.encryptedFocusPhaseState
        if let saved = phaseCiphertext,
           let text = try? await CryptoManager.shared.decryptContent(base64String: saved, key: key),
           let data = text.data(using: .utf8),
           var states = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            if !payload.focusId.hasPrefix("project-") { states.removeValue(forKey: payload.focusId) }
            if let retained = try? JSONSerialization.data(withJSONObject: states) {
                phaseCiphertext = try? await CryptoManager.shared.encryptContent(String(decoding: retained, as: UTF8.self), key: key)
            }
        }
        let updated = Chat(
            id: existing.id,
            title: existing.title,
            lastMessageAt: existing.lastMessageAt,
            createdAt: existing.createdAt,
            updatedAt: ISO8601DateFormatter().string(from: Date()),
            isArchived: existing.isArchived,
            isPinned: existing.isPinned,
            appId: existing.appId,
            category: existing.category,
            icon: existing.icon,
            chatSummary: existing.chatSummary,
            encryptedTitle: existing.encryptedTitle,
            encryptedCategory: existing.encryptedCategory,
            encryptedIcon: existing.encryptedIcon,
            encryptedChatSummary: existing.encryptedChatSummary,
            encryptedFollowUpRequestSuggestions: existing.encryptedFollowUpRequestSuggestions,
            encryptedAutoSpeakResponse: existing.encryptedAutoSpeakResponse,
            encryptedChatKey: existing.encryptedChatKey,
            messagesV: existing.messagesV,
            titleV: existing.titleV,
            draftV: existing.draftV,
            lastVisibleMessageId: existing.lastVisibleMessageId,
            parentId: existing.parentId,
            isSubChat: existing.isSubChat,
            subChatSettings: existing.subChatSettings,
            budgetLimit: existing.budgetLimit,
            budgetSpent: existing.budgetSpent,
            encryptedFocusPhaseState: phaseCiphertext,
            encryptedActiveFocusId: encryptedFocusId,
            activeFocusId: payload.focusId
        )
        chatStore.upsertChat(updated)
        chatStore.updateActiveFocus(
            chatId: payload.chatId,
            encryptedActiveFocusId: encryptedFocusId,
            activeFocusId: payload.focusId
        )
        do {
            try await wsManager.send(WSOutboundMessage(
                type: "update_encrypted_active_focus_id",
                payload: [
                    "chat_id": payload.chatId,
                    "encrypted_active_focus_id": encryptedFocusId
                ]
            ))
        } catch {
            print("[MainApp] Failed to persist focus sync metadata")
        }
    }

    private func enqueueFocusPhasesUpdated(_ payload: FocusPhasesUpdatedPayload) {
        let previous = phaseDeliveryTasks[payload.chatId]?.task
        let deliveryID = UUID()
        let scope = OfflineStore.shared.scopeGeneration
        let accountID = authManager.currentUser?.id
        let task = Task { @MainActor in
            await previous?.value
            guard !Task.isCancelled, isAuthenticated,
                  scope == OfflineStore.shared.scopeGeneration,
                  accountID == authManager.currentUser?.id else { return }
            await applyFocusPhasesUpdated(payload)
            if phaseDeliveryTasks[payload.chatId]?.id == deliveryID {
                phaseDeliveryTasks.removeValue(forKey: payload.chatId)
            }
        }
        phaseDeliveryTasks[payload.chatId] = (deliveryID, task)
    }

    private func applyFocusPhasesUpdated(_ payload: FocusPhasesUpdatedPayload) async {
        let scope = OfflineStore.shared.scopeGeneration
        let accountID = authManager.currentUser?.id
        func isCurrent() -> Bool {
            FocusPhaseDeliveryPolicy.isCurrentDelivery(scope: scope,
                currentScope: OfflineStore.shared.scopeGeneration, accountID: accountID,
                currentAccountID: authManager.currentUser?.id, authenticated: isAuthenticated,
                cancelled: Task.isCancelled)
        }
        guard let chat = chatStore.chat(for: payload.chatId), !IncognitoChatSession.isIncognitoChatId(payload.chatId) else { return }
        await loadChatKeyIfNeeded(chatId: payload.chatId, encryptedChatKey: chat.encryptedChatKey)
        guard isCurrent(), let key = ChatKeyManager.shared.key(for: payload.chatId) else { return }
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        do {
            var savedStates: [String: FocusPhaseState] = [:]
            if let saved = chat.encryptedFocusPhaseState {
                let text = try await CryptoManager.shared.decryptContent(base64String: saved, key: key)
                let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
                if let data = text.data(using: .utf8), let old = try? decoder.decode([String: FocusPhaseState].self, from: data) {
                    savedStates = old
                }
            }
            guard let states = FocusPhaseDeliveryPolicy.merged(payload.states, saved: savedStates,
                                                               chatID: payload.chatId) else { return }
            let data = try encoder.encode(states)
            let encrypted = try await CryptoManager.shared.encryptContent(String(decoding: data, as: UTF8.self), key: key)
            guard isCurrent() else { return }
            chatStore.updateFocusPhaseState(chatId: payload.chatId, encrypted: encrypted)
            try await wsManager.send(WSOutboundMessage(type: "encrypted_chat_metadata", payload: [
                "chat_id": payload.chatId, "encrypted_focus_phase_state": encrypted
            ]))
            for event in FocusPhaseDeliveryPolicy.unseenTransitions(in: states, chatID: payload.chatId,
                existingIDs: Set(chatStore.messages(for: payload.chatId).map(\.id))) {
                    guard isCurrent() else { return }
                    guard !chatStore.messages(for: payload.chatId).contains(where: { $0.id == event.id }) else { continue }
                    let content = String(decoding: try encoder.encode(event), as: UTF8.self)
                    let message = Message(id: event.id, chatId: payload.chatId, role: .system,
                        content: content, encryptedContent: nil, createdAt: Self.isoString(fromUnixSeconds: event.createdAt),
                        updatedAt: Self.isoString(fromUnixSeconds: event.createdAt),
                        appId: nil, isStreaming: false, embedRefs: nil)
                    chatStore.appendMessage(message, to: payload.chatId)
                    _ = try await ChatSendPipeline().persistCompletedAssistantMessage(message,
                        userMessageId: nil, wsManager: wsManager, chatStore: chatStore)
            }
        } catch { NativeDiagnostics.error("Focus phase persistence failed", category: "chat.focus") }
    }

    private func activateProjectReviewOwner(chatID: String?) {
        guard isAuthenticated, let accountID = authManager.currentUser?.id, scenePhase == .active else {
            ProjectWorkspaceReviewRuntime.shared.deactivate(ownerID: windowRuntimeID)
            return
        }
        #if os(macOS)
        guard isKeyChatWindow, NSApp.isActive else { return }
        #endif
        guard selectedWorkspace == .chat else {
            ProjectWorkspaceReviewRuntime.shared.deactivate(ownerID: windowRuntimeID)
            return
        }
        ProjectWorkspaceReviewRuntime.shared.activate(accountID: accountID,
            chatID: chatID,
            ownerID: windowRuntimeID, socket: wsManager)
    }

    private func announceActiveChat(_ chatId: String?) async {
        guard isAuthenticated, authManager.currentUser?.id != nil, scenePhase == .active else { return }
        #if os(macOS)
        guard isKeyChatWindow, NSApp.isActive else { return }
        #endif
        let activeChatID = selectedWorkspace == .chat ? chatId : nil
        UnreadMessagesStore.shared.setActiveTeam(teamContext.teamID)
        let unreadBeforeOpen = activeChatID.map { UnreadMessagesStore.shared.getUnreadCount(chatId: $0) } ?? 0
        UnreadMessagesStore.shared.setActiveChat(activeChatID)
        if let activeChatID, unreadBeforeOpen > 0,
           chatStore.chat(for: activeChatID)?.teamId == teamContext.teamID {
            let viewedChat = chatStore.chat(for: activeChatID)
            chatStore.updateUnreadCount(chatId: activeChatID, count: 0)
            if var receipt = viewedChat {
                receipt.unreadCount = unreadBeforeOpen
                queueActiveUnreadReadReceipts([receipt])
            }
        }
        activateProjectReviewOwner(chatID: activeChatID)
        #if DEBUG
        appSession.debugLastAnnouncedActiveChat = activeChatID ?? "none"
        activeChatAnnouncementRevision += 1
        if isChatNavigationUITestEnabled { return }
        #endif
        do {
            try await wsManager.send(NativeActiveChatAnnouncement.message(chatID: activeChatID))
        } catch {
            print("[MainApp] Failed to announce active chat \(chatId?.prefix(8) ?? "nil"): \(error)")
        }
    }

    private func loadChatKeyIfNeeded(chatId: String, encryptedChatKey: String?, teamID: String? = nil) async {
        let scope = OfflineStore.shared.scopeGeneration
        let server = ServerProfile.current()
        let account = authManager.currentUser?.id
        let roster = teamContext.rosterEpoch
        guard let encryptedChatKey,
              ChatKeyManager.shared.shouldLoadServerKey(chatId: chatId, encryptedChatKey: encryptedChatKey),
              let userId = authManager.currentUser?.id,
              let masterKey = try? await CryptoManager.shared.loadMasterKey(for: userId) else {
            return
        }
        guard scope == OfflineStore.shared.scopeGeneration, server == ServerProfile.current(), account == authManager.currentUser?.id else { return }
        let wrappingKey: SymmetricKey
        if let teamID = teamID ?? chatStore.chat(for: chatId)?.teamId {
            guard let team = teamContext.teams.first(where: { $0.id == teamID && $0.canRead }) else { return }
            wrappingKey = team.key
        } else { wrappingKey = masterKey }
        await ChatKeyManager.shared.loadChatKey(
            chatId: chatId,
            encryptedChatKey: encryptedChatKey,
            masterKey: wrappingKey,
            isCurrent: {
                scope == OfflineStore.shared.scopeGeneration && server == ServerProfile.current() &&
                    account == authManager.currentUser?.id && roster == teamContext.rosterEpoch &&
                    ((teamID ?? chatStore.chat(for: chatId)?.teamId) == nil || teamContext.teams.contains {
                        $0.id == (teamID ?? chatStore.chat(for: chatId)?.teamId) && $0.canRead
                    })
            }
        )
        guard scope == OfflineStore.shared.scopeGeneration, server == ServerProfile.current(),
              account == authManager.currentUser?.id, roster == teamContext.rosterEpoch else { return }
        await wsManager.handleRecoveryChatKeyAvailabilityChanged()
    }

    private func handleSyncEvent(_ notification: Notification) {
        guard appSession.ownsSharedSync(windowRuntimeID) else { return }
        guard let type = notification.userInfo?["type"] as? String else { return }
        guard NativeSyncCatalogWork.classify(type) != .control else { return }
        guard let raw = notification.userInfo?["raw"] as? Data else {
            NativeDiagnostics.error("Sync content notification is missing its payload", category: "sync")
            return
        }
        traceNativeStartupSync("phase=syncEventQueued type=\(type)")
        let expectedScope = OfflineStore.shared.scopeGeneration
        let expectedTransport = wsManager.transportGeneration
        if let eventScope = notification.userInfo?["accountScope"] as? UUID, eventScope != expectedScope { return }
        if let eventTransport = notification.userInfo?["transportGeneration"] as? Int, eventTransport != expectedTransport { return }
        let previousTask = syncProcessingTask
        syncProcessingTask = Task { @MainActor in
            await previousTask?.value
            guard expectedScope == OfflineStore.shared.scopeGeneration,
                  expectedTransport == wsManager.transportGeneration,
                  appSession.ownsSharedSync(windowRuntimeID) else { return }
            traceNativeStartupSync("phase=syncEventStarted type=\(type) cancelled=\(Task.isCancelled)")
            let start = NativeSyncPerfLog.now()
            await processSyncEvent(type: type, raw: raw, expectedScope: expectedScope, expectedTransport: expectedTransport)
            traceNativeStartupSync("phase=syncEventEnded type=\(type)")
            NativeSyncPerfLog.info(
                "phase=wsSyncEvent type=\(type) rawBytes=\(raw.count) elapsedMs=\(NativeSyncPerfLog.ms(since: start))"
            )
        }
    }

    /// Draft events of the legacy socket: drafts go through the core
    /// (`CoreDrafts`), so these are not chat updates and are ignored here.
    private static let draftSyncEventTypes: Set<String> = [
        "chat_draft_updated",
        "draft_update_receipt",
        "draft_deleted",
        "draft_delete_receipt",
        "draft_versions_response",
        "draft_conflict",
        "chat_details",
    ]

    private func handleHistoryRequest(_ notification: Notification) {
        guard appSession.ownsSharedSync(windowRuntimeID) else { return }
        guard let raw = notification.userInfo?["raw"] as? Data else { return }
        Task { @MainActor in
            do {
                let envelope = try syncDecoder.decode(WSEnvelope<HistoryRequestPayload>.self, from: raw)
                guard let payload = envelope.payload ?? envelope.data else { return }
                await resendChatHistory(chatId: payload.chatId)
            } catch {
                print("[MainApp] Failed to decode history request: \(error)")
            }
        }
    }

    private func handlePendingDeferredSend(_ notification: Notification) {
        guard appSession.ownsSharedSync(windowRuntimeID) else { return }
        if notification.userInfo?["dispatchThroughActiveComposer"] as? Bool == true {
            return
        }
        guard let chatId = notification.userInfo?["chatId"] as? String,
              let content = notification.userInfo?["content"] as? String,
              let chat = chatStore.chat(for: chatId) else { return }
        Task { @MainActor in
            do {
                let acceptance = await CoreChatActions.shared.startTurn(
                    .send(text: content, options: CoreSendMapping.options()), chatId: chat.id
                ) { _ in }
                switch acceptance {
                case .accepted: break
                case .rejected(let failure): throw failure
                case .cancelled: throw CancellationError()
                case .noCore: throw CoreChatActionsError.noCore
                }
            } catch {
                print("[MainApp] Deferred upload send failed for chat \(chatId.prefix(8)): \(error)")
            }
        }
    }

    private func handleEmbedUpdate(_ notification: Notification) {
        guard appSession.ownsSharedSync(windowRuntimeID) else { return }
        // Forward embed updates so the active ChatView can reload its embeds.
        // The notification carries the raw WS data; ChatViewModel listens for
        // embed refresh signals via NotificationCenter.
        NotificationCenter.default.post(name: .embedRefreshNeeded, object: nil, userInfo: notification.userInfo)
    }

    private func resendChatHistory(chatId: String) async {
        let chat = chatStore.chat(for: chatId)
        var messages = chatStore.messages(for: chatId)
        guard !messages.isEmpty else {
            print("[MainApp] Cannot resend history; no messages for chat \(chatId.prefix(8))")
            return
        }
        if messages.contains(where: { ($0.content ?? "").isEmpty && $0.encryptedContent != nil }) {
            messages = await decryptHistoryMessages(messages, chatId: chatId)
        }
        guard let latestUserMessage = messages
            .filter({ $0.role == .user })
            .sorted(by: { $0.createdAt > $1.createdAt })
            .first,
            let content = latestUserMessage.content,
            !content.isEmpty else {
            print("[MainApp] Cannot resend history; missing latest user message for chat \(chatId.prefix(8))")
            return
        }

        let history = messages.map { message -> [String: Any] in
            [
                "message_id": message.id,
                "role": message.role.rawValue,
                "content": message.content ?? "",
                "category": message.appId as Any,
                "created_at": ChatSendPipeline.unixSeconds(from: message.createdAt)
            ]
        }
        let chatHasTitle = (chat?.titleV ?? 0) > 0
        var messagePayload: [String: Any] = [
            "message_id": latestUserMessage.id,
            "role": latestUserMessage.role.rawValue,
            "content": content,
            "created_at": ChatSendPipeline.unixSeconds(from: latestUserMessage.createdAt),
            "sender_name": "user",
            "chat_has_title": chatHasTitle,
            "message_history": history
        ]
        if chatHasTitle {
            messagePayload["current_chat_title"] = chat?.title
        }

        do {
            try await wsManager.send(WSOutboundMessage(
                type: "chat_message_added",
                payload: [
                    "chat_id": chatId,
                    "message": messagePayload,
                    "encrypted_chat_key": chat?.encryptedChatKey as Any
                ]
            ))
        } catch {
            print("[MainApp] Failed to resend chat history for \(chatId.prefix(8)): \(error)")
        }
    }

    private func decryptHistoryMessages(_ messages: [Message], chatId: String) async -> [Message] {
        var result: [Message] = []
        for var message in messages {
            if (message.content ?? "").isEmpty,
               let encryptedContent = message.encryptedContent,
               let decrypted = await ChatKeyManager.shared.decryptMessageContent(
                   chatId: chatId,
                   encryptedContent: encryptedContent
               ) {
                message.content = decrypted
            }
            result.append(message)
        }
        return result
    }

    private func processSyncEvent(type: String, raw: Data, expectedScope: UUID, expectedTransport: Int) async {
        guard expectedScope == OfflineStore.shared.scopeGeneration,
              expectedTransport == wsManager.transportGeneration,
              appSession.ownsSharedSync(windowRuntimeID) else { return }
        do {
            switch type {
            case "phase_1_last_chat_ready":
                let start = NativeSyncPerfLog.now()
                NativeStartupTimings.mark(.firstSyncBatchStarted)
                let envelope = try await NativeSyncPayloadDecoder.shared.decode(WSEnvelope<Phase1SyncPayload>.self, from: raw).value
                NativeStartupTimings.mark(.firstSyncBatchDecoded)
                traceNativeStartupSync("phase=phase1Decoded")
                guard expectedScope == OfflineStore.shared.scopeGeneration,
                      expectedTransport == wsManager.transportGeneration,
                      appSession.ownsSharedSync(windowRuntimeID) else { return }
                guard let payload = envelope.payload ?? envelope.data else { return }
                await upsertSyncedChats(
                    ([payload.chatDetails].compactMap { $0 }) + (payload.recentChatMetadata ?? []),
                    metadataDecryption: .all
                )
                traceNativeStartupSync("phase=phase1ChatsUpserted")
                await updateSyncedSuggestions(payload.newChatSuggestions ?? [])
                NativeStartupTimings.mark(.firstSyncBatchPublished)
                traceNativeStartupSync("phase=phase1SuggestionsUpdated")
                NativeSyncPerfLog.info(
                    "phase=phase1a recent=\(payload.recentChatMetadata?.count ?? 0) suggestions=\(payload.newChatSuggestions?.count ?? 0) processMs=\(NativeSyncPerfLog.ms(since: start))"
                )

            case "phase_1b_chat_content_ready", "background_message_sync":
                let start = NativeSyncPerfLog.now()
                let envelope = try await NativeSyncPayloadDecoder.shared.decode(WSEnvelope<PhaseContentSyncPayload>.self, from: raw).value
                guard expectedScope == OfflineStore.shared.scopeGeneration,
                      expectedTransport == wsManager.transportGeneration,
                      appSession.ownsSharedSync(windowRuntimeID) else { return }
                guard let payload = envelope.payload ?? envelope.data else { return }
                if let embedKeys = payload.embedKeys, !embedKeys.isEmpty {
                    EmbedKeyManager.shared.store(embedKeys, source: type)
                    OfflineStore.shared.persistEmbedKeys(embedKeys)
                }
                var messagesByChat: [String: [Message]] = [:]
                for item in payload.chats ?? [] {
                    guard let messages = item.messages, !messages.isEmpty else { continue }
                    messagesByChat[item.chatId] = messages
                }
                var embedsByChat: [String: [EmbedRecord]] = [:]
                var duplicateEmbedIdsByChat: [String: Int] = [:]
                if let embeds = payload.embeds, !embeds.isEmpty {
                    var chatIdsByHash: [String: String] = [:]
                    for item in payload.chats ?? [] {
                        chatIdsByHash[sha256Hex(item.chatId)] = item.chatId
                    }
                    let grouped = Dictionary(grouping: embeds) { embed in
                        embed.rawData?["chat_id"]?.value as? String
                            ?? embed.rawData?["chatId"]?.value as? String
                            ?? chatIdsByHash[embed.hashedChatId ?? ""]
                            ?? ""
                    }
                    for (chatId, chatEmbeds) in grouped where !chatId.isEmpty {
                        embedsByChat[chatId, default: []].append(contentsOf: chatEmbeds)
                    }
                    for item in payload.chats ?? [] {
                        let messages = messagesByChat[item.chatId] ?? chatStore.messages(for: item.chatId)
                        let relatedEmbeds = embedsForChat(item.chatId, messages: messages, from: embeds)
                        embedsByChat[item.chatId, default: []].append(contentsOf: relatedEmbeds)
                    }
                }
                let dedupedEmbedsByChat = embedsByChat.mapValues { embeds in
                    EmbedRecord.deduplicatedById(
                        embeds,
                        context: "sync.\(type)",
                        duplicateReporter: { duplicateIds in
                            guard !duplicateIds.isEmpty else { return }
                            duplicateEmbedIdsByChat["chatsWithDuplicates", default: 0] += 1
                            duplicateEmbedIdsByChat["duplicateIds", default: 0] += duplicateIds.count
                            duplicateEmbedIdsByChat["duplicateEntries", default: 0] += duplicateIds.values.reduce(0) { $0 + $1 - 1 }
                        }
                    )
                }
                if !duplicateEmbedIdsByChat.isEmpty {
                    NativeSyncPerfLog.warning(
                        "phase=embedDedup context=sync.\(type) chatsWithDuplicates=\(duplicateEmbedIdsByChat["chatsWithDuplicates"] ?? 0) duplicateIds=\(duplicateEmbedIdsByChat["duplicateIds"] ?? 0) duplicateEntries=\(duplicateEmbedIdsByChat["duplicateEntries"] ?? 0)"
                    )
                }
                if type == "background_message_sync" {
                    enqueueBackgroundSyncedContent(
                        messagesByChat: messagesByChat,
                        embedsByChat: dedupedEmbedsByChat
                    )
                } else {
                    chatStore.applySyncedContent(
                        messagesByChat: messagesByChat,
                        embedsByChat: dedupedEmbedsByChat
                    )
                }
                guard expectedScope == OfflineStore.shared.scopeGeneration else { return }
                await CodeRunOutputStore.shared.ingestRows(payload.codeRunOutputs ?? [], expectedScope: expectedScope)
                NativeSyncPerfLog.info(
                    "phase=phase1bContent chats=\(payload.chats?.count ?? 0) messages=\(messagesByChat.values.reduce(0) { $0 + $1.count }) embeds=\(payload.embeds?.count ?? 0) relatedEmbedChats=\(dedupedEmbedsByChat.count) embedKeys=\(payload.embedKeys?.count ?? 0) decrypt=deferred processMs=\(NativeSyncPerfLog.ms(since: start))"
                )

            case "code_run_outputs_sync_ready":
                let envelope = try await NativeSyncPayloadDecoder.shared.decode(WSEnvelope<CodeRunOutputsSyncReadyPayload>.self, from: raw).value
                guard expectedScope == OfflineStore.shared.scopeGeneration,
                      expectedTransport == wsManager.transportGeneration,
                      appSession.ownsSharedSync(windowRuntimeID) else { return }
                guard let payload = envelope.payload ?? envelope.data else { return }
                guard expectedScope == OfflineStore.shared.scopeGeneration else { return }
                await CodeRunOutputStore.shared.ingestRows(payload.outputs, expectedScope: expectedScope)

            case "phase_2_last_20_chats_ready", "phase_3_last_100_chats_ready", "sync_metadata_chats_response":
                let start = NativeSyncPerfLog.now()
                let envelope = try await NativeSyncPayloadDecoder.shared.decode(WSEnvelope<PhaseBulkSyncPayload>.self, from: raw).value
                guard expectedScope == OfflineStore.shared.scopeGeneration,
                      expectedTransport == wsManager.transportGeneration,
                      appSession.ownsSharedSync(windowRuntimeID) else { return }
                guard let payload = envelope.payload ?? envelope.data else { return }
                totalChatCount = payload.totalChatCount ?? totalChatCount
                let deletedIds = Set(payload.deletedChatIds ?? [])
                for chatId in deletedIds { applySyncedChatDeletion(chatId) }
                await upsertSyncedChats(
                    (payload.chats ?? []).compactMap(\.chatDetails).filter { !deletedIds.contains($0.id) },
                    metadataDecryption: .visibleOnly
                )
                await updateSyncedSuggestions(payload.newChatSuggestions ?? [])
                NativeSyncPerfLog.info(
                    "phase=metadataSync type=\(type) chats=\(payload.chats?.count ?? 0) total=\(totalChatCount) processMs=\(NativeSyncPerfLog.ms(since: start))"
                )

            case "load_more_chats_response":
                // The correlated request owns this response; do not reload startup data.
                break

            case "phased_sync_complete":
                if !isBackgroundSyncFlushInProgress {
                    backgroundSyncFlushTask?.cancel()
                    backgroundSyncFlushTask = nil
                    await flushBackgroundSyncedContent(reason: "syncComplete")
                }
                appSession.isInitialSyncComplete = true
                NativeStartupTimings.mark(.initialSyncComplete)
                traceNativeStartupSync("phase=startupMarkerComplete marker=true")
                syncBridge?.startOfflinePrefetchIfEligible(reason: "startupSyncComplete")
                maintainOfflineWorkspaces()
                ChatKeyManager.shared.markInitialSyncReady()
                await appSession.markRecoveryInitialSyncReady()

            case "initial_sync_response", "initial_sync_error":
                // Legacy servers do not send the current phased payloads.
                // Keep a bounded fallback; normal pagination owns older rows.
                await loadInitialData(limit: NativeSyncCatalogWork.fallbackLimit)

            default:
                break
            }
        } catch {
            print("[MainApp] Failed to process sync event \(type): \(error)")
        }
    }

    private func applySyncedChatDeletion(_ chatId: String) {
        chatStore.removeChat(chatId)
        ChatKeyManager.shared.removeKey(for: chatId)
        SpotlightIndexer.shared.removeChat(chatId)
        pendingTypingMetadata.remove(chatId: chatId)
        pendingBackgroundSyncContent.remove(chatId: chatId)
        if selectedChatId == chatId {
            closeChatToWorkspaceLanding()
        }
    }

    private func enqueueBackgroundSyncedContent(
        messagesByChat: [String: [Message]],
        embedsByChat: [String: [EmbedRecord]]
    ) {
        pendingBackgroundSyncContent.merge(
            messagesByChat: messagesByChat,
            embedsByChat: embedsByChat
        )
        backgroundSyncFlushTask?.cancel()
        NativeSyncPerfLog.info(
            "phase=backgroundSyncBuffered chats=\(messagesByChat.count) messages=\(messagesByChat.values.reduce(0) { $0 + $1.count }) embedChats=\(embedsByChat.count) embeds=\(embedsByChat.values.reduce(0) { $0 + $1.count }) pendingChats=\(pendingBackgroundSyncContent.chatCount)"
        )
        if !isBackgroundSyncFlushInProgress {
            scheduleBackgroundSyncFlush(delay: Self.backgroundSyncFlushDelayNs, reason: "debounced")
        }
    }

    private func scheduleBackgroundSyncFlush(delay: UInt64, reason: String) {
        backgroundSyncFlushTask?.cancel()
        backgroundSyncFlushTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: delay)
            guard !Task.isCancelled else { return }
            await flushBackgroundSyncedContent(reason: reason)
        }
    }

    private func flushBackgroundSyncedContent(reason: String) async {
        guard !pendingBackgroundSyncContent.isEmpty, !isBackgroundSyncFlushInProgress else { return }
        isBackgroundSyncFlushInProgress = true
        let start = NativeSyncPerfLog.now()
        let (messagesByChat, embedsByChat) = pendingBackgroundSyncContent.drain()
        var chatIds = Array(Set(messagesByChat.keys).union(embedsByChat.keys))
        if let selectedChatId, let selectedIndex = chatIds.firstIndex(of: selectedChatId) {
            chatIds.remove(at: selectedIndex)
            chatIds.insert(selectedChatId, at: 0)
        }
        let chunks = backgroundSyncChunks(chatIds: chatIds, embedsByChat: embedsByChat)
        for chunk in chunks {
            guard isAuthenticated else {
                isBackgroundSyncFlushInProgress = false
                return
            }
            if shouldDeferBackgroundSyncChunk(chunk) {
                try? await Task.sleep(nanoseconds: Self.backgroundSyncForegroundPauseNs)
            }
            let chunkMessages = messagesByChat.filter { chunk.contains($0.key) }
            let chunkEmbeds = embedsByChat.filter { chunk.contains($0.key) }
            chatStore.applySyncedContent(
                messagesByChat: chunkMessages,
                embedsByChat: chunkEmbeds
            )
            await Task.yield()
            try? await Task.sleep(nanoseconds: Self.backgroundSyncInterChunkPauseNs)
        }
        NativeSyncPerfLog.info(
            "phase=backgroundSyncFlush reason=\(reason) chats=\(messagesByChat.count) messages=\(messagesByChat.values.reduce(0) { $0 + $1.count }) embedChats=\(embedsByChat.count) embeds=\(embedsByChat.values.reduce(0) { $0 + $1.count }) elapsedMs=\(NativeSyncPerfLog.ms(since: start))"
        )
        isBackgroundSyncFlushInProgress = false
        backgroundSyncFlushTask = nil
        if !pendingBackgroundSyncContent.isEmpty {
            scheduleBackgroundSyncFlush(delay: Self.backgroundSyncInterChunkPauseNs, reason: "followUp")
        }
    }

    private func shouldDeferBackgroundSyncChunk(_ chatIds: [String]) -> Bool {
        guard Date().timeIntervalSince(lastForegroundInteractionAt) < Self.foregroundInteractionGraceSeconds else {
            return false
        }
        if showSettings {
            return true
        }
        guard let selectedChatId else { return false }
        return !chatIds.contains(selectedChatId)
    }

    private func backgroundSyncChunks(
        chatIds: [String],
        embedsByChat: [String: [EmbedRecord]]
    ) -> [[String]] {
        var chunks: [[String]] = []
        var current: [String] = []
        var currentEmbedCount = 0

        for chatId in chatIds {
            let embedCount = embedsByChat[chatId]?.count ?? 0
            let exceedsChatLimit = current.count >= Self.backgroundSyncFlushChunkSize
            let exceedsEmbedLimit = !current.isEmpty &&
                currentEmbedCount + embedCount > Self.backgroundSyncMaxEmbedsPerChunk
            if exceedsChatLimit || exceedsEmbedLimit {
                chunks.append(current)
                current = []
                currentEmbedCount = 0
            }
            current.append(chatId)
            currentEmbedCount += embedCount
        }

        if !current.isEmpty {
            chunks.append(current)
        }
        return chunks
    }

    private func embedsForChat(_ chatId: String, messages: [Message]? = nil, from embeds: [EmbedRecord]) -> [EmbedRecord] {
        let messages = messages ?? chatStore.messages(for: chatId)
        let referencedIds = Set(messages.flatMap { $0.embedRefs?.map(\.id) ?? [] })
        guard !referencedIds.isEmpty else {
            let hashedChatId = sha256Hex(chatId)
            let hashedEmbeds = embeds.filter { $0.hashedChatId == hashedChatId }
            return hashedEmbeds.isEmpty ? embeds : hashedEmbeds
        }
        var includedIds = referencedIds
        var changed = true
        while changed {
            changed = false
            for embed in embeds {
                let referencesIncludedParent = embed.parentEmbedId.map { includedIds.contains($0) } ?? false
                let referencesIncludedChild = !Set(embed.childEmbedIds).isDisjoint(with: includedIds)
                if (referencesIncludedParent || referencesIncludedChild), includedIds.insert(embed.id).inserted {
                    changed = true
                }
            }
        }
        return embeds.filter { embed in
            includedIds.contains(embed.id) ||
            (embed.parentEmbedId.map { includedIds.contains($0) } ?? false) ||
            !Set(embed.childEmbedIds).isDisjoint(with: includedIds)
        }
    }

    private func sha256Hex(_ value: String) -> String {
        let digest = SHA256.hash(data: Data(value.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private static func isoString(fromUnixSeconds seconds: Int?) -> String {
        guard let seconds else {
            return ISO8601DateFormatter().string(from: Date())
        }
        return ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(seconds)))
    }

    private var syncDecoder: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return decoder
    }

    private func queueActiveUnreadReadReceipts(_ chats: [Chat]) {
        let active = chats.filter { ($0.unreadCount ?? 0) > 0 &&
            UnreadMessagesStore.shared.isActivelyViewing(chatID: $0.id, teamID: $0.teamId) }
        guard !active.isEmpty else { return }
        for id in Set(active.map(\.id)) {
            OfflineStore.shared.queueOfflineAction(type: "chat_read_status_update", payload: ["chat_id": id, "unread_count": 0])
        }
        let runtime = OfflineStore.shared.scopeGeneration, team = teamContext.snapshot
        NativeUnreadReadReplay.schedule(isCurrent: {
            runtime == OfflineStore.shared.scopeGeneration && teamContext.isCurrent(team)
        }, replay: { await syncBridge?.replayPendingActions() })
    }

    private func upsertSyncedChats(
        _ chats: [Chat],
        metadataDecryption: MetadataDecryptionScope,
        serverSortOffset: Int = 0
    ) async {
        guard !chats.isEmpty else { return }
        let scopeGeneration = OfflineStore.shared.scopeGeneration
        let start = NativeSyncPerfLog.now()
        queueActiveUnreadReadReceipts(chats)
        chatStore.upsertChats(chats, serverSortOrder: chats.map(\.id), serverSortOffset: serverSortOffset, authoritativeMetadata: true)
        appSession.modelPreferences.metadataChanged()

        switch metadataDecryption {
        case .all:
            await decryptAndUpsertChatMetadata(chats, reason: "all")
        case .visibleOnly:
            let visibleIds = visibleChatIdsForMetadataDecryption()
            let visibleChats = chats.filter { visibleIds.contains($0.id) }
            await decryptAndUpsertChatMetadata(visibleChats, reason: "visibleOnly")
        case .none:
            break
        }

        guard !Task.isCancelled, scopeGeneration == OfflineStore.shared.scopeGeneration else { return }

        scheduleGlobalSpotlight(reason: "syncMetadata")
        NativeSyncPerfLog.info(
            "phase=upsertSyncedChats chats=\(chats.count) metadataDecryption=\(metadataDecryption) elapsedMs=\(NativeSyncPerfLog.ms(since: start))"
        )
    }

    private func scheduleGlobalSpotlight(reason: String) {
        guard isAuthenticated else { SpotlightIndexer.shared.removeAllItems(); return }
        SpotlightIndexer.shared.scheduleIndexCatalog(reason: reason, catalogProvider: {
            let scopes: [String?] = [nil] + teamContext.teams.filter(\.canRead).map { Optional($0.id) }
            return scopes.flatMap { teamID in
                OfflineStore.shared.loadRecentChats(teamID: teamID).compactMap { retained in
                    let chat = chatStore.chat(for: retained.id) ?? retained
                    return chat.teamId == teamID && isVisibleUserChat(chat) ? chat : nil
                }
            }
        }, metadataProvider: { chat in
            await decryptChatMetadataEnsuringKey(chat)
        })
    }

    private func decryptVisibleChatMetadata(reason: String) async {
        let visibleIds = visibleChatIdsForMetadataDecryption()
        let chats = chatStore.chats.filter { visibleIds.contains($0.id) && WelcomeScreenState.needsMetadataDecryption($0) }
        await decryptAndUpsertChatMetadata(chats, reason: reason)
    }

    private func retryVisibleMetadataAfterKeyArrival() {
        visibleMetadataKeyRetry?.cancel()
        let scope = OfflineStore.shared.scopeGeneration
        let accountID = authManager.currentUser?.id
        visibleMetadataKeyRetry = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            guard !Task.isCancelled, isAuthenticated,
                  accountID == authManager.currentUser?.id,
                  scope == OfflineStore.shared.scopeGeneration else { return }
            let visibleIDs = visibleChatIdsForMetadataDecryption()
            let pending = chatStore.chats.filter {
                visibleIDs.contains($0.id) && ChatKeyManager.shared.hasKey(for: $0.id)
                    && WelcomeScreenState.needsMetadataDecryption($0)
            }
            let hydrated = await ChatKeyManager.shared.decryptMetadata(pending, replaceEmptyTitle: true)
            guard !Task.isCancelled, accountID == authManager.currentUser?.id,
                  scope == OfflineStore.shared.scopeGeneration else { return }
            // Keys are already available: avoid requesting or reinstalling them
            // here, which would produce another key-arrival notification.
            if !hydrated.isEmpty {
                chatStore.upsertChats(hydrated.filter { chatStore.chat(for: $0.id) != nil })
                NativeSyncPerfLog.info("phase=visibleMetadataKeyRetry chats=\(hydrated.count)")
            }
        }
    }

    private func visibleChatIdsForMetadataDecryption() -> Set<String> {
        var ids = Set<String>()
        if let selectedChatId {
            ids.insert(selectedChatId)
        }
        if let lastOpened = authManager.currentUser?.lastOpened,
           !lastOpened.isEmpty,
           lastOpened != "/chat/new" {
            ids.insert(lastOpened)
        }
        // The welcome carousel sorts independently from the sidebar (drafts
        // first there). Its visible cards also need their encrypted metadata.
        // Same rows and cut as the start row, so every card it can show is queued.
        let rowChats = welcomeContinuationChats.filter { $0.teamId == teamContext.teamID }
        let resume = WelcomeScreenState.resumeChat(from: rowChats, lastOpened: authManager.currentUser?.lastOpened,
            draftPreview: { DraftService.shared.displayDraftPreviews[$0] })
        if let resume { ids.insert(resume.id) }
        // One extra slot covers the active chat the row leaves out.
        WelcomeScreenState.recentChats(from: rowChats, excluding: resume?.id,
            limit: WelcomeScreenState.recentChatLimit + 1,
            draftPreview: { DraftService.shared.displayDraftPreviews[$0] })
            .forEach { ids.insert($0.id) }
        if let welcomeGridMetadataIDs { ids.formUnion(welcomeGridMetadataIDs) }
        return ids
    }

    private func decryptAndUpsertChatMetadata(_ chats: [Chat], reason: String) async {
        guard !chats.isEmpty else { return }
        let scopeGeneration = OfflineStore.shared.scopeGeneration
        let accountId = authManager.currentUser?.id
        let server = ServerProfile.current()
        let roster = teamContext.rosterEpoch
        let keyGeneration = ChatKeyManager.shared.cacheGeneration
        func isCurrent() -> Bool {
            !Task.isCancelled && scopeGeneration == OfflineStore.shared.scopeGeneration &&
                accountId == authManager.currentUser?.id && server == ServerProfile.current() &&
                roster == teamContext.rosterEpoch && keyGeneration == ChatKeyManager.shared.cacheGeneration
        }
        func canRead(_ chat: Chat) -> Bool {
            chat.teamId == nil || teamContext.teams.contains { $0.id == chat.teamId && $0.canRead }
        }
        let start = NativeSyncPerfLog.now()
        if let userId = authManager.currentUser?.id {
            await loadChatKeys(chats: chats, userId: userId)
        }
        traceNativeStartupSync("phase=metadataKeysLoaded reason=\(reason) chats=\(chats.count)")
        // Keys first (the bulk load above, then per-chat fallbacks for wrappers
        // it could not cover), then one batched core decrypt for every chat.
        var readable: [Chat] = []
        readable.reserveCapacity(chats.count)
        for chat in chats {
            guard isCurrent() else { return }
            guard canRead(chat) else { continue }
            if let encryptedChatKey = chat.encryptedChatKey,
               ChatKeyManager.shared.shouldLoadServerKey(chatId: chat.id, encryptedChatKey: encryptedChatKey) {
                await loadChatKeyIfNeeded(chatId: chat.id, encryptedChatKey: encryptedChatKey, teamID: chat.teamId)
                guard isCurrent() else { return }
            }
            readable.append(chat)
        }
        traceNativeStartupSync("phase=metadataFallbackKeysLoaded readable=\(readable.count)")
        let decryptedChats = await ChatKeyManager.shared.decryptMetadata(readable, replaceEmptyTitle: true)
        traceNativeStartupSync("phase=metadataDecrypted")
        guard isCurrent() else { return }
        chatStore.upsertChats(decryptedChats.filter { canRead($0) && chatStore.chat(for: $0.id) != nil })
        NativeSyncPerfLog.info(
            "phase=decryptChatMetadata reason=\(reason) chats=\(chats.count) elapsedMs=\(NativeSyncPerfLog.ms(since: start))"
        )
    }

    private func decryptChatMetadataEnsuringKey(_ chat: Chat) async -> Chat {
        let scope = OfflineStore.shared.scopeGeneration
        let account = authManager.currentUser?.id
        let server = ServerProfile.current()
        let roster = teamContext.rosterEpoch
        let generation = ChatKeyManager.shared.cacheGeneration
        func isCurrent() -> Bool {
            !Task.isCancelled && scope == OfflineStore.shared.scopeGeneration && account == authManager.currentUser?.id &&
                server == ServerProfile.current() && roster == teamContext.rosterEpoch && generation == ChatKeyManager.shared.cacheGeneration &&
                (chat.teamId == nil || teamContext.teams.contains { $0.id == chat.teamId && $0.canRead })
        }
        guard isCurrent() else { return chat }
        await loadChatKeyIfNeeded(chatId: chat.id, encryptedChatKey: chat.encryptedChatKey, teamID: chat.teamId)
        guard isCurrent() else { return chat }
        let decrypted = await decryptChatMetadata(chat)
        return isCurrent() ? decrypted : chat
    }

    /// One chat through the batched core decrypt (title also replaces an empty value).
    private func decryptChatMetadata(_ chat: Chat) async -> Chat {
        await ChatKeyManager.shared.decryptMetadata(of: chat, replaceEmptyTitle: true)
    }

    private func updateSyncedSuggestions(_ suggestions: [SyncedNewChatSuggestion]) async {
        guard !suggestions.isEmpty, let userId = authManager.currentUser?.id else { return }
        guard let masterKey = try? await CryptoManager.shared.loadMasterKey(for: userId) else { return }

        var decrypted: [NewChatSuggestionsView.ChatSuggestion] = []
        for suggestion in suggestions {
            if let text = suggestion.text {
                decrypted.append(suggestion.chatSuggestion(text: text))
                continue
            }
            guard let encrypted = suggestion.encryptedSuggestion,
                  let text = try? await CryptoManager.shared.decryptContent(base64String: encrypted, key: masterKey) else {
                continue
            }
            decrypted.append(suggestion.chatSuggestion(text: text))
        }

        if !decrypted.isEmpty {
            syncedNewChatSuggestions = decrypted
        }
    }
}

@MainActor
private struct MainAppExternalEventModifier: ViewModifier {
    @ObservedObject var deepLinkHandler: DeepLinkHandler

    let onDeepLink: @MainActor (URL) -> Void
    let onQuickAction: @MainActor (AppQuickAction) -> Void
    let onNewChatDeepLink: @MainActor () -> Void
    let onSearchDeepLink: @MainActor () -> Void

    func body(content: Content) -> some View {
        content
            .environment(\.openURL, OpenURLAction { url in
                if DeepLinkHandler.shouldInterceptAppURL(url,
                    selectedDomain: ServerConfiguration.current.selectedDomain) {
                    onDeepLink(url)
                    return .handled
                }
                return .systemAction(url)
            })
            .onReceive(ExternalLinkDeliveryCenter.shared.didReceiveURL) { _ in
                if let url = ExternalLinkDeliveryCenter.shared.takePendingURL() {
                    onDeepLink(url)
                }
            }
            .onAppear {
                if let url = ExternalLinkDeliveryCenter.shared.takePendingURL() {
                    onDeepLink(url)
                }
            }
            #if os(macOS)
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                if let url = SceneExternalURLRouting.browsingWebURL(from: activity) {
                    onDeepLink(url)
                }
            }
            #endif
            .onReceive(NotificationCenter.default.publisher(for: .deepLinkReceived)) { notification in
                if let url = notification.userInfo?["url"] as? URL {
                    onDeepLink(url)
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .quickActionReceived)) { notification in
                if let rawAction = notification.userInfo?["action"] as? String,
                   let action = AppQuickAction(rawValue: rawAction) {
                    onQuickAction(action)
                }
            }
            .onChange(of: deepLinkHandler.pendingNewChat) { _, shouldOpen in
                if shouldOpen {
                    onNewChatDeepLink()
                }
            }
            .onChange(of: deepLinkHandler.pendingSearch) { _, shouldOpen in
                if shouldOpen {
                    onSearchDeepLink()
                }
            }
    }
}

private struct PendingSyncedContent {
    private(set) var messagesByChat: [String: [Message]] = [:]
    private var embedsByChat: [String: [String: EmbedRecord]] = [:]

    var isEmpty: Bool {
        messagesByChat.isEmpty && embedsByChat.isEmpty
    }

    var chatCount: Int {
        Set(messagesByChat.keys).union(embedsByChat.keys).count
    }

    mutating func merge(
        messagesByChat incomingMessages: [String: [Message]],
        embedsByChat incomingEmbeds: [String: [EmbedRecord]]
    ) {
        for (chatId, messages) in incomingMessages where !messages.isEmpty {
            var mergedById: [String: Message] = [:]
            for message in messagesByChat[chatId] ?? [] {
                mergedById[message.id] = message
            }
            for message in messages {
                mergedById[message.id] = message
            }
            messagesByChat[chatId] = mergedById.values.sorted { $0.createdAt < $1.createdAt }
        }

        for (chatId, embeds) in incomingEmbeds where !embeds.isEmpty {
            var mergedById = embedsByChat[chatId] ?? [:]
            for embed in embeds {
                mergedById[embed.id] = embed
            }
            embedsByChat[chatId] = mergedById
        }
    }

    mutating func remove(chatId: String) {
        messagesByChat.removeValue(forKey: chatId)
        embedsByChat.removeValue(forKey: chatId)
    }

    mutating func drain() -> (messagesByChat: [String: [Message]], embedsByChat: [String: [EmbedRecord]]) {
        let drainedMessages = messagesByChat
        let drainedEmbeds = embedsByChat.mapValues { Array($0.values) }
        messagesByChat = [:]
        embedsByChat = [:]
        return (drainedMessages, drainedEmbeds)
    }
}

private extension Array {
    func chunked(into size: Int) -> [[Element]] {
        guard size > 0 else { return [self] }
        return stride(from: 0, to: count, by: size).map {
            Array(self[$0..<Swift.min($0 + size, count)])
        }
    }
}

private struct WSEnvelope<Payload: Decodable>: Decodable {
    let payload: Payload?
    let data: Payload?
}

private struct NewChatMessagePayload: Decodable {
    let chatId: String
    let messageId: String
    let content: String
    let encryptedContent: String?
    let role: String?
    let createdAt: Int?
    let messagesV: Int?
    let lastEditedOverallTimestamp: Int?
    let encryptedChatKey: String?
    let encryptedTitle: String?
    let encryptedCategory: String?
    let encryptedPiiMappings: String?
    let parentId: String?
    let isSubChat: Bool?
}

struct AITypingStartedSyncPayload: Decodable {
    let chatId: String
    let messageId: String?
    let title: String?
    let category: String?
    let iconNames: [String]?
    let modelName: String?
    let providerName: String?
    let serverRegion: String?
    let userMessageId: String?
    let encryptedChatKey: String?
}

struct TypingMetadataReplayBuffer {
    private static let maximumCount = 20
    private var payloadByUserMessageId: [String: AITypingStartedSyncPayload] = [:]
    private var insertionOrder: [String] = []

    mutating func deferIfMessageMissing(
        _ payload: AITypingStartedSyncPayload,
        messageExists: Bool
    ) -> Bool {
        guard !messageExists,
              let userMessageId = payload.userMessageId,
              !userMessageId.isEmpty else {
            return false
        }
        if payloadByUserMessageId[userMessageId] == nil {
            insertionOrder.append(userMessageId)
        }
        payloadByUserMessageId[userMessageId] = payload
        while insertionOrder.count > Self.maximumCount {
            payloadByUserMessageId.removeValue(forKey: insertionOrder.removeFirst())
        }
        return true
    }

    mutating func take(for userMessageId: String) -> AITypingStartedSyncPayload? {
        insertionOrder.removeAll { $0 == userMessageId }
        return payloadByUserMessageId.removeValue(forKey: userMessageId)
    }

    mutating func remove(chatId: String) {
        let removedIds = payloadByUserMessageId.compactMap { userMessageId, payload in
            payload.chatId == chatId ? userMessageId : nil
        }
        for userMessageId in removedIds {
            payloadByUserMessageId.removeValue(forKey: userMessageId)
        }
        insertionOrder.removeAll { removedIds.contains($0) }
    }

    mutating func removeAll() {
        payloadByUserMessageId.removeAll()
        insertionOrder.removeAll()
    }
}

enum ChatSelectionSyncPolicy {
    static func shouldCloseRemovedDraft(
        selectedChatId: String?, eventChatId: String?, eventScope: UUID?, currentScope: UUID,
        chatRemoved: Bool, hasComposerContent: Bool, hasMessages: Bool
    ) -> Bool {
        selectedChatId != nil && selectedChatId == eventChatId && eventScope == currentScope
            && chatRemoved && !hasComposerContent && !hasMessages
    }

    static func shouldClearSelection(
        selectedChatId: String?,
        eventType: String,
        eventChatId: String?
    ) -> Bool {
        eventType == "chat_deleted" && selectedChatId != nil && selectedChatId == eventChatId
    }
}

private struct AIBackgroundResponseCompletedPayload: Decodable {
    let chatId: String
    let messageId: String
    let userMessageId: String?
    let taskId: String?
    let fullContent: String
    let modelName: String?
    let category: String?
    let awaitingAsyncSkillContinuation: Bool?
    let interruptedBySoftLimit: Bool?
    let interruptedByRevocation: Bool?
    let rejectionReason: String?
    let recoveryJobId: String?
    let recoveryProtocolVersion: Int?
    var continuesTurn: Bool {
        ChatStreamFinalityPolicy.continuesTurn([
            "awaiting_async_skill_continuation": awaitingAsyncSkillContinuation ?? false,
            "interrupted_by_soft_limit": interruptedBySoftLimit ?? false,
            "interrupted_by_revocation": interruptedByRevocation ?? false,
            "rejection_reason": rejectionReason ?? ""
        ])
    }
}

private struct PendingAIResponsePayload: Decodable {
    let chatId: String
    let messageId: String
    let content: String
    let userId: String?
    let firedAt: Int?
    let modelName: String?
    let category: String?
}

private struct ChatDeletedSyncPayload: Decodable {
    let chatId: String
}

private struct FocusModeActivatedPayload: Decodable {
    let chatId: String
    let focusId: String
}

private struct Phase1SyncPayload: Decodable {
    let chatDetails: Chat?
    let recentChatMetadata: [Chat]?
    let newChatSuggestions: [SyncedNewChatSuggestion]?
}

struct PhaseBulkSyncPayload: Decodable {
    let chats: [PhaseChatItem]?
    let totalChatCount: Int?
    let newChatSuggestions: [SyncedNewChatSuggestion]?
    // Only explicit tombstones authorize deletion; metadata windows are partial.
    let deletedChatIds: [String]?
}

struct LastOpenedChatSyncPayload: Decodable {
    let chatId: String
}

struct ChatMetadataPage: Decodable {
    let chats: [PhaseChatItem]?
    let offset: Int
    let totalCount: Int?
    let hasMore: Bool?
    let error: String?
}

private struct PhaseContentSyncPayload: Decodable {
    let chats: [PhaseChatContentItem]?
    let embeds: [EmbedRecord]?
    let embedKeys: [EmbedKeyRecord]?
    let codeRunOutputs: [CodeRunOutputSyncedPayload]?

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        chats = try container.decodeIfPresent([PhaseChatContentItem].self, forKey: .chats)
        do {
            embeds = try container.decodeIfPresent([EmbedRecord].self, forKey: .embeds) ?? []
        } catch {
            print("[MainApp][sync][decode] embeds failed: \(error)")
            embeds = []
        }
        do {
            embedKeys = try container.decodeIfPresent([EmbedKeyRecord].self, forKey: .embedKeys) ?? []
        } catch {
            print("[MainApp][sync][decode] embed_keys failed: \(error)")
            embedKeys = []
        }
        codeRunOutputs = try? container.decodeIfPresent([CodeRunOutputSyncedPayload].self, forKey: .codeRunOutputs)
    }

    private enum CodingKeys: String, CodingKey {
        case chats
        case embeds
        case embedKeys
        case codeRunOutputs
    }
}

private struct CodeRunOutputsSyncReadyPayload: Decodable {
    let outputs: [CodeRunOutputSyncedPayload]
}

private struct HistoryRequestPayload: Decodable {
    let chatId: String
    let reason: String?

    private enum CodingKeys: String, CodingKey {
        case chatId
        case reason
    }
}

struct PhaseChatItem: Decodable {
    let chatDetails: Chat?
}

private struct PhaseChatContentItem: Decodable {
    let chatId: String
    let messages: [Message]?

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        chatId = try container.decode(String.self, forKey: .chatId)

        if let decodedMessages = try? container.decodeIfPresent([Message].self, forKey: .messages) {
            messages = decodedMessages
            return
        }

        let rawMessages = (try? container.decodeIfPresent([String].self, forKey: .messages)) ?? []
        let messageDecoder = JSONDecoder()
        messageDecoder.keyDecodingStrategy = .convertFromSnakeCase
        messages = rawMessages.compactMap { raw in
            guard let data = raw.data(using: .utf8) else { return nil }
            return try? messageDecoder.decode(Message.self, from: data)
        }
    }

    private enum CodingKeys: String, CodingKey {
        case chatId
        case messages
    }
}

struct SyncedNewChatSuggestion: Decodable {
    let id: String?
    let text: String?
    let encryptedSuggestion: String?
    let appId: String?
    let category: String?
    let icon: String?

    func chatSuggestion(text: String) -> NewChatSuggestionsView.ChatSuggestion {
        NewChatSuggestionsView.ChatSuggestion(
            id: id ?? encryptedSuggestion ?? text,
            text: text,
            appId: appId,
            category: category,
            icon: icon
        )
    }
}

// MARK: - Web app header

/// Account-scoped activity comes from work being performed, not a timer.
enum NativeHeaderSyncActivityPolicy {
    static func isActive(authenticated: Bool, initialSyncComplete: Bool,
                         prefetching: Bool, flushing: Bool) -> Bool {
        authenticated && (!initialSyncComplete || prefetching || flushing)
    }
}

private struct NativeHeaderSyncIndicator: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var rotating = false
    var body: some View {
        // Latest web Lucide arrows rotate only this small layer, without a
        // TimelineView or invalidating the workspace body.
        LucideNativeIcon("refresh-cw", size: 18)
            .foregroundStyle(Color.grey60)
            .rotationEffect(.degrees(rotating && !reduceMotion ? 360 : 0))
            .animation(reduceMotion ? nil : .linear(duration: 2.4).repeatForever(autoreverses: false), value: rotating)
            .frame(width: 30, height: 30)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(AppStrings.syncing)
            .accessibilityIdentifier("header-sync-indicator")
            .allowsHitTesting(false)
            .onAppear { rotating = true }
    }
}

struct OpenMatesWebHeader: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.openURL) private var openURL
    @Environment(\.nativeVoiceCallRuntime) private var voiceCallRuntime

    let viewportWidth: CGFloat
    let viewportHeight: CGFloat
    let isAuthenticated: Bool
    let isChatsPanelOpen: Bool
    let isSettingsOpen: Bool
    let profileUserId: String?
    let profileImageUrl: String?
    let onToggleChats: () -> Void
    let selectedWorkspace: WorkspaceDestination
    let onSelectWorkspace: (WorkspaceDestination) -> Void
    let onNewChat: () -> Void
    let showWorkspaceSwitcher: Bool
    let onShareChat: () -> Void
    let canShareChat: Bool
    let onOpenSettings: () -> Void
    let onOpenReferral: () -> Void
    let onOpenAuth: () -> Void
    var isSyncing = false
    var connectionManager: WebSocketManager? = nil
    var connectionAuthenticated = false
    var connectionCheckingAuth = false
    var connectionAuthenticationPresented = false
    var onReconnect: () -> Void = {}
    /// Opens the chat bound to the running call (header call pill).
    var onReturnToCallChat: (String) -> Void = { _ in }
    @State private var callPillVisible = false
    @State private var headerConnectionState: NativeConnectionFeedbackState = .idle
    private static let compactHeaderMaxWidth: CGFloat = 894
    @State private var leadingControlsWidth: CGFloat = 0
    @State private var trailingControlsWidth: CGFloat = 0
    @State private var intrinsicLogoWidth: CGFloat = 38
    @State private var intrinsicGiftWidth: CGFloat = 38
    @State private var requiredTrailingWidth: CGFloat = 38
    private static let githubURL = URL(string: "https://github.com/glowingkitty/OpenMates")!

    private var isCompact: Bool {
        horizontalSizeClass == .compact || viewportWidth <= Self.compactHeaderMaxWidth
    }

    private var controlsLayout: NativeHeaderControlsLayoutPolicy.Presentation {
        NativeHeaderControlsLayoutPolicy.presentation(headerWidth: viewportWidth,
            leadingRequiredWidth: isChatsPanelOpen ? 0 : 44,
            logoWidth: intrinsicLogoWidth, trailingRequiredWidth: requiredTrailingWidth,
            giftWidth: isAuthenticated ? intrinsicGiftWidth : 0,
            logoRequired: callPillVisible || headerConnectionState == .reconnecting || headerConnectionState == .offline)
    }
    private var centerWidth: CGFloat {
        if isAuthenticated, showWorkspaceSwitcher { return controlsLayout.centerWidth }
        return WorkspaceSwitcherLayoutPolicy.availableWidth(headerWidth: viewportWidth,
            leadingWidth: leadingControlsWidth, trailingWidth: trailingControlsWidth)
    }
    private var showsHeaderLogo: Bool {
        callPillVisible || !isAuthenticated || !showWorkspaceSwitcher || controlsLayout.showsLogo
    }
    private var showsHeaderGift: Bool {
        !showWorkspaceSwitcher || controlsLayout.showsGift
    }
    private var isCompactWorkspace: Bool {
        centerWidth < WorkspaceSwitcherLayoutPolicy.tabsWidth
    }

    var body: some View {
        ZStack {
            HStack(alignment: .center, spacing: .spacing4) {
                HStack(spacing: 0) {
                    if !isChatsPanelOpen {
                        Button(action: onToggleChats) {
                            Icon("menu", size: 25)
                                .foregroundStyle(LinearGradient.primary)
                                .frame(width: 25, height: 25)
                        }
                        .buttonStyle(.plain)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                        .accessibilityIdentifier("sidebar-toggle")
                        .help(Text(LocalizationManager.shared.text("header.toggle_menu")))
                        .accessibilityLabel(LocalizationManager.shared.text("header.toggle_menu"))
                    }

                    headerBrandSlot
                        .fixedSize()
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { intrinsicLogoWidth = $0 }
                        .padding(.leading, isChatsPanelOpen ? 0 : .spacing4)
                        .frame(width: showsHeaderLogo ? nil : 0)
                        .clipped()
                        .opacity(showsHeaderLogo ? 1 : 0)
                        .allowsHitTesting(showsHeaderLogo)
                        .accessibilityHidden(!showsHeaderLogo)
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { leadingControlsWidth = $0 }

                Spacer(minLength: .spacing4)

                HStack(spacing: 0) {
                    if !isAuthenticated {
                        Button {
                            openURL(Self.githubURL)
                        } label: {
                            Icon("github", size: 22)
                                .foregroundStyle(LinearGradient.primary)
                                .frame(width: 42, height: 42)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("github-repo-button")
                        .help(Text(LocalizationManager.shared.text("signup.view_on_github")))
                        .accessibilityLabel(LocalizationManager.shared.text("signup.view_on_github"))
                        .padding(.trailing, .spacing4)

                        Button(action: onOpenAuth) {
                            Text(isCompact ? AppStrings.login : AppStrings.loginSignup)
                                .font(.omP)
                                .foregroundStyle(Color.fontButton)
                                .lineLimit(1)
                                .padding(.horizontal, .spacing6)
                                .padding(.vertical, .spacing4)
                                .background(Color.buttonPrimary)
                                .clipShape(RoundedRectangle(cornerRadius: .radius3))
                                .shadow(color: .black.opacity(0.15), radius: 8, x: 0, y: 2)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("header-login-signup-btn")
                        .help(Text(isCompact ? AppStrings.login : AppStrings.loginSignup))
                        .accessibilityLabel(isCompact ? AppStrings.login : AppStrings.loginSignup)
                        .padding(.trailing, .spacing4)
                    }

                    if isAuthenticated, !showsHeaderGift {
                        // Yielded gift: same-width placeholder, absent from accessibility.
                        Color.clear.frame(width: intrinsicGiftWidth, height: 38)
                            .accessibilityHidden(true)
                            .padding(.trailing, .spacing4)
                            .frame(width: 0)
                            .clipped()
                    } else if isAuthenticated {
                        Button(action: onOpenReferral) {
                            HStack(spacing: .spacing3) {
                                Icon("gift", size: 22)
                                    .foregroundStyle(LinearGradient.primary)
                                    .frame(width: 38, height: 38)
                                    .background(Color.grey10)
                                    .clipShape(Circle())

                                if !isCompact {
                                    Text(AppStrings.getFreeCredits)
                                        .font(.omSmall)
                                        .fontWeight(.semibold)
                                        .foregroundStyle(LinearGradient.primary)
                                        .lineLimit(1)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("referral-cta")
                        .help(Text(AppStrings.getFreeCredits))
                        .accessibilityLabel(AppStrings.getFreeCredits)
                        .fixedSize()
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { intrinsicGiftWidth = $0 }
                        .padding(.trailing, .spacing4)
                        .frame(width: showsHeaderGift ? nil : 0)
                        .clipped()
                        .opacity(showsHeaderGift ? 1 : 0)
                        .allowsHitTesting(showsHeaderGift)
                        .accessibilityHidden(!showsHeaderGift)
                    }

                    HStack(spacing: 0) {
                    if let connectionManager {
                        NativeConnectionStatusIndicator(wsManager: connectionManager,
                            authenticated: connectionAuthenticated, checkingAuth: connectionCheckingAuth,
                            syncing: isSyncing, authenticationPresented: connectionAuthenticationPresented,
                            onReconnect: onReconnect,
                            onFeedbackChange: { headerConnectionState = $0 })
                            .padding(.trailing, headerConnectionState == .idle ? 0 : .spacing4)
                    } else if isAuthenticated, isSyncing {
                        NativeHeaderSyncIndicator()
                    }

                    Button(action: onOpenSettings) {
                        // Web: settings affordance changes into the close affordance while the panel is open.
                        headerSettingsIcon
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("settings-button")
                    .help(Text(isSettingsOpen ? AppStrings.close : AppStrings.settings))
                    .accessibilityLabel(isSettingsOpen ? AppStrings.close : AppStrings.settings)
                    }
                    .fixedSize()
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { requiredTrailingWidth = $0 }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { trailingControlsWidth = $0 }
            }

            if showWorkspaceSwitcher {
                WorkspaceSwitcherTabs(
                    isCompact: isCompactWorkspace,
                    selectedWorkspace: selectedWorkspace,
                    onSelectWorkspace: onSelectWorkspace,
                    onNewChat: onNewChat,
                    viewportSize: CGSize(width: viewportWidth, height: viewportHeight),
                    availableCenterWidth: centerWidth
                )
                    .offset(x: isAuthenticated ? controlsLayout.centerOffset : 0)
                    .zIndex(1)
            }
        }
        .padding(.horizontal, .spacing10)
        .padding(.top, .spacing5)
        .padding(.bottom, .spacing3)
        .background(Color.grey0)
    }

    /// Web Header brand slot: the call pill replaces the logo while a call's
    /// bound chat is not on screen.
    @ViewBuilder
    private var headerBrandSlot: some View {
#if !os(watchOS)
        if let voiceCallRuntime {
            NativeVoiceCallHeaderBrandSlot(runtime: voiceCallRuntime, onReturn: onReturnToCallChat,
                                           onPillVisibilityChange: { callPillVisible = $0 }) { headerLogo }
        } else {
            headerLogo
        }
#else
        headerLogo
#endif
    }

    @ViewBuilder
    private var headerLogo: some View {
        if isCompact, !showsHeaderLogo {
            // A yielded logo leaves the accessibility tree (an opacity-0 button
            // stays queryable); the placeholder keeps the measured slot width.
            Color.clear.frame(width: 38, height: 38).accessibilityHidden(true)
        } else if isCompact {
            Button(action: { onSelectWorkspace(.chat) }) {
                Image("openmates-favicon-png")
                    .renderingMode(.original)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 30, height: 30)
                    .clipShape(RoundedRectangle(cornerRadius: .radius4))
                    .accessibilityIdentifier("compact-logo-image")
                    .frame(width: 38, height: 38)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("compact-logo-button")
            .help(Text(AppStrings.openMatesName))
            .accessibilityLabel(AppStrings.openMatesName)
        } else {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 0) {
                    // Web: "Open" uses var(--color-primary) gradient as text color.
                    Text("Open")
                        .font(.omH3)
                        .fontWeight(.bold)
                        .foregroundStyle(LinearGradient.primary)

                    Text("Mates")
                        .font(.omH3)
                        .fontWeight(.bold)
                        .foregroundStyle(Color.grey100)
                }
                .accessibilityElement(children: .ignore)
                .help(Text(AppStrings.openMatesName))
                .accessibilityLabel(AppStrings.openMatesName)

                Text(AppStrings.signupVersionTitle)
                    .font(.omXs)
                    .foregroundStyle(Color.grey60)
                    .lineLimit(1)
                    .accessibilityIdentifier("app-version-label")
            }
        }
    }

    @ViewBuilder
    private var headerSettingsIcon: some View {
        if isSettingsOpen {
            Icon("close", size: 25)
                .foregroundStyle(LinearGradient.primary)
                .frame(width: 38, height: 38)
        } else if isAuthenticated, let profileImageUrl = effectiveProfileImageUrl {
            AuthenticatedProfileImage(urlString: profileImageUrl) {
                Icon("settings", size: 22)
                    .foregroundStyle(LinearGradient.primary)
                    .frame(width: 38, height: 38)
                    .background(Color.grey10)
            }
            .frame(width: 38, height: 38)
            .clipShape(Circle())
        } else {
            Icon("settings", size: 22)
                .foregroundStyle(LinearGradient.primary)
                .frame(width: 38, height: 38)
                .background(Color.grey10)
                .clipShape(Circle())
        }
    }

    private var effectiveProfileImageUrl: String? {
        if let profileImageUrl,
           !profileImageUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return profileImageUrl
        }
        guard let profileUserId,
              !profileUserId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let encodedUserId = profileUserId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
            return nil
        }
        return "/v1/users/\(encodedUserId)/profile-image"
    }
}


private struct WorkspacePlaceholderView: View {
    let workspace: WorkspaceDestination
    let onReturnToChats: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: .spacing8) {
                ZStack {
                    Circle()
                        .fill(LinearGradient.primary)
                        .frame(width: 88, height: 88)
                    Icon(workspace.placeholderIcon, size: 42)
                        .foregroundStyle(Color.white)
                }
                .accessibilityHidden(true)

                VStack(spacing: .spacing3) {
                    Text(AppStrings.workspacePreviewEyebrow)
                        .font(.omXs)
                        .fontWeight(.semibold)
                        .foregroundStyle(Color.fontTertiary)
                        .textCase(.uppercase)
                        .tracking(0.8)

                    Text(AppStrings.workspacePreviewTitle(workspace.label))
                        .font(.omH2)
                        .fontWeight(.semibold)
                        .foregroundStyle(Color.fontPrimary)
                        .multilineTextAlignment(.center)

                    Text(AppStrings.workspacePreviewBody(workspace.label))
                        .font(.omP)
                        .foregroundStyle(Color.fontSecondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: 560)
                }

                Button(AppStrings.workspacePreviewReturnToChats, action: onReturnToChats)
                    .buttonStyle(OMPrimaryButtonStyle())
                    .accessibilityIdentifier("workspace-placeholder-return-to-chats")
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, .spacing10)
            .padding(.vertical, .spacing16)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.grey0)
        .accessibilityIdentifier("workspace-placeholder-\(workspace.rawValue)")
    }
}

// Both settings and the app-header avatar share one account/session/server fence.
// The backend decrypts authenticated profile images; legacy public images use a
// credential-free transport in SettingsProfileImageLoader.
struct AuthenticatedProfileImage<Fallback: View>: View {
    let urlString: String
    @ViewBuilder let fallback: () -> Fallback
    @EnvironmentObject private var authManager: AuthManager

    var body: some View {
        if let ownerID = authManager.currentUser?.id {
            SettingsProfileAvatar(ownerID: ownerID, rawURL: urlString, fallback: fallback)
        } else {
            fallback()
        }
    }
}

#if os(macOS)
private struct MacWindowTitleUpdater: NSViewRepresentable {
    let title: String
    let onKeyChange: (Bool, Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onKeyChange: onKeyChange) }

    func makeNSView(context: Context) -> NSView {
        let view = WindowTrackingView(frame: .zero)
        view.onWindowChange = { [weak coordinator = context.coordinator] window in
            coordinator?.attach(to: window)
            if let window, window.title != title { window.title = title }
        }
        DispatchQueue.main.async {
            updateWindowTitle(for: view)
        }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        context.coordinator.onKeyChange = onKeyChange
        DispatchQueue.main.async {
            updateWindowTitle(for: nsView)
        }
    }

    private func updateWindowTitle(for view: NSView) {
        guard let window = view.window, window.title != title else { return }
        window.title = title
    }

    final class WindowTrackingView: NSView {
        var onWindowChange: ((NSWindow?) -> Void)?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            onWindowChange?(window)
        }
    }

    // SwiftUI and NotificationCenter's .main delivery keep this coordinator on
    // the main thread; the observer closure needs a Sendable capture.
    final class Coordinator: @unchecked Sendable {
        var onKeyChange: (Bool, Bool) -> Void
        private weak var window: NSWindow?
        private var observers: [NSObjectProtocol] = []

        init(onKeyChange: @escaping (Bool, Bool) -> Void) {
            self.onKeyChange = onKeyChange
        }

        deinit {
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
        }

        func attach(to nextWindow: NSWindow?) {
            guard window !== nextWindow else { return }
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
            window = nextWindow
            observers = []
            guard let nextWindow else { onKeyChange(false, false); return }
            for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification,
                         NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification,
                         NSWindow.didChangeOcclusionStateNotification, NSWindow.willCloseNotification] {
                observers.append(NotificationCenter.default.addObserver(forName: name, object: nextWindow, queue: .main) { [weak self] notification in
                    let isClosing = notification.name == NSWindow.willCloseNotification
                    MainActor.assumeIsolated {
                        guard let self, let window = self.window else { return }
                        let visible = !isClosing && window.isVisible && !window.isMiniaturized
                        self.onKeyChange(visible && window.isKeyWindow, visible)
                    }
                })
            }
            let visible = nextWindow.isVisible && !nextWindow.isMiniaturized
            onKeyChange(visible && nextWindow.isKeyWindow, visible)
        }
    }
}
#endif

private struct WebMenuDotsIcon: View {
    var body: some View {
        HStack(spacing: .spacing1) {
            Circle().frame(width: 4, height: 4)
            Circle().frame(width: 4, height: 4)
            Circle().frame(width: 4, height: 4)
        }
        .foregroundStyle(Color.fontPrimary)
        .frame(width: 22, height: 22)
    }
}

private struct WebHeaderIconButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(Color.fontPrimary)
            .frame(width: 34, height: 34)
            .background(configuration.isPressed ? Color.grey10 : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: .radius3))
    }
}

private struct DailyInspirationCarouselProgressBar: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let restartToken: Int
    let duration: TimeInterval
    let onComplete: () -> Void

    @State private var progress: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            Rectangle()
                .fill(Color.white.opacity(0.2))
                .frame(width: proxy.size.width * progress, height: proxy.size.height, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(height: 2)
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("daily-inspiration-carousel-progress")
        .task(id: restartToken) {
            progress = 0
            guard !reduceMotion else { return }
            await Task.yield()
            withAnimation(.linear(duration: duration)) {
                progress = 1
            }
            do {
                try await Task.sleep(for: .seconds(duration))
            } catch {
                return
            }
            guard !Task.isCancelled else { return }
            onComplete()
        }
    }
}

// MARK: - Inline new chat welcome screen
// Shown for ALL users (authenticated and unauthenticated) when no chat is selected.
// Matches the web app's ActiveChat.svelte showWelcome state.

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/ActiveChat.svelte (showWelcome state)
//          frontend/packages/ui/src/components/DailyInspirationBanner.svelte
//          frontend/packages/ui/src/components/NewChatSuggestions.svelte
//          frontend/packages/ui/src/components/GuestInterestTags.svelte
//          frontend/packages/ui/src/demo_chats/hardcodedInspirations.ts
// Specification: specifications/features/landing-onboarding/specification.yml
// Assertions: landing-onboarding.apple-web-parity
// CSS:     ActiveChat.svelte <style> — .welcome-text, .new-chat-cta-button,
//          .daily-inspiration-area, .center-content, .message-input-action-row
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift, GradientTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

struct WelcomeChatCardData: Identifiable, Equatable {
    let id: String
    let title: String
    let summary: String?
    let category: String
    let iconName: String
    let isPinned: Bool
    var draftPreview: String? = nil
    var isDraftOnly: Bool = false
    var savedMemory: SettingsMemoryEntry? = nil
    var priorityLabel: String? = nil
    /// Running chat (or parent of a running sub-chat): web StartScreenChatCard `active`.
    var isActive = false
}

@MainActor
enum WelcomeScreenState {
    static let recentChatLimit = 10

    /// Normal public content is available immediately, before API defaults arrive.
    static var signedOutFallbackInspirations: [DailyInspirationBanner.DailyInspiration] {
        [
            .init(inspirationId: "hardcoded-dreams", text: AppStrings.signedOutInspirationDreams, category: "science"),
            .init(inspirationId: "hardcoded-history", text: AppStrings.signedOutInspirationHistory, category: "history"),
            .init(inspirationId: "hardcoded-activism", text: AppStrings.signedOutInspirationActivism, category: "activism")
        ]
    }

    static func availableGuestTopics(from chats: [Chat]) -> Set<InterestTagId> {
        let ids = Set(guestExampleChats(from: chats, selected: []).map(\.id))
        return Set(InterestTagId.allCases.filter { !ids.isDisjoint(with: $0.exampleChats) })
    }

    /// Topic selection narrows the existing public catalog; private chats never
    /// enter this surface and clearing selection restores the same catalog order.
    static func guestExampleChats(from chats: [Chat], selected: [InterestTagId]) -> [Chat] {
        let publicChats = chats.filter {
            !$0.isRetiredBundledIntro && !$0.isHiddenFromNormalSurfaces &&
            ($0.id.hasPrefix("demo-") || $0.id.hasPrefix("example-") || $0.id.hasPrefix("announcements-"))
        }
        guard !selected.isEmpty else { return publicChats }
        let allowed = InterestTagRanking.surfaceIds(selected: selected, keyPath: \.exampleChats)
        let matching = publicChats.filter { allowed.contains($0.id) }
        let rankedIDs = InterestTagRanking.rankIds(matching.map(\.id), selected: selected, keyPath: \.exampleChats)
        let byID = Dictionary(matching.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return rankedIDs.compactMap { byID[$0] }
    }

    static func priorityCards(items: [WelcomeContinueItem], chats: [Chat], teamID: String?, now: Date,
                              draftPreview: (String) -> String? = { _ in nil }, previewIsFormatted: Bool = false) -> [WelcomeChatCardData] {
        items.compactMap { item -> WelcomeChatCardData? in
            if let chatID = item.chatID {
                guard let chat = chats.first(where: { $0.id == chatID && $0.teamId == teamID && !$0.isHiddenFromNormalSurfaces
                    && !isPublicChat($0.id) && !IncognitoChatSession.isIncognitoChatId($0.id)
                    && $0.parentId == nil && $0.isSubChat != true }) else { return nil }
                let preview = draftPreview(chatID)
                guard !isEmptyShell(chat, draftPreview: preview), isContinuationPreviewReady(chat, draftPreview: preview) else { return nil }
                var card = WelcomeScreenState.cardData(for: chat, draftPreview: preview, previewIsFormatted: previewIsFormatted)
                card.priorityLabel = item.priority.label(now: now)
                return card
            }
            guard let memory = item.memory else { return nil }
            let category = memory.appId
            return WelcomeChatCardData(id: item.id,
                title: memory.fields["title"]?.string ?? memory.fields["name"]?.string ?? memory.key,
                summary: memory.fields["location"]?.string ?? memory.fields["description"]?.string,
                category: category, iconName: category == "travel" ? "plane" : category == "health" ? "stethoscope" : "calendar-days",
                isPinned: false, savedMemory: memory, priorityLabel: item.priority.label(now: now))
        }.prefix(recentChatLimit).map { $0 }
    }

    static func needsMetadataDecryption(_ chat: Chat) -> Bool {
        (chat.title?.isEmpty != false && chat.encryptedTitle != nil)
            || (chat.category == nil && chat.encryptedCategory != nil)
            || (chat.icon == nil && chat.encryptedIcon != nil)
            || (chat.chatSummary == nil && chat.encryptedChatSummary != nil)
            || (chat.activeFocusId == nil && chat.encryptedActiveFocusId != nil)
    }

    static func shouldShowWelcomeNewChatCTA(inputText: String) -> Bool {
        false
    }

    static func shouldShowInFieldSendButton(inputText: String) -> Bool {
        !inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func shouldHideMobileNewChatLabel(isCompact: Bool) -> Bool {
        isCompact
    }

    static func isPublicChat(_ chatId: String) -> Bool {
        chatId.hasPrefix("demo-") ||
        chatId.hasPrefix("legal-") ||
        chatId.hasPrefix("example-") ||
        chatId.hasPrefix("announcements-") ||
        chatId.hasPrefix("tips-")
    }

    // Web: ActiveChat.loadRecentChats + chatSortUtils.sortChats, called without
    // sidebar server ordering. Keep hidden chats behind their privacy boundary.
    static func isContinuationEligible(_ chat: Chat, draftPreview: String? = nil) -> Bool {
        // Web `loadRecentChats()` uses the same persisted top-level set as the
        // sidebar. Pinned archived chats stay addressable; unpinned archived
        // chats and empty new-chat shells do not become continuation cards.
        (chat.isPinned == true || chat.isArchived != true) &&
        !chat.isRetiredBundledIntro && !chat.isHiddenFromNormalSurfaces && !isEmptyShell(chat, draftPreview: draftPreview) &&
        !isPublicChat(chat.id) && !IncognitoChatSession.isIncognitoChatId(chat.id) &&
        chat.parentId == nil && chat.isSubChat != true
    }

    static func isEmptyShell(_ chat: Chat, draftPreview: String? = nil) -> Bool {
        !ChatSidebarDisplayPolicy.hasDraftContent(chat, preview: draftPreview) && !ChatSidebarDisplayPolicy.hasChatContent(chat)
    }

    private static func hasGeneratedMetadata(_ chat: Chat) -> Bool {
        ChatSidebarDisplayPolicy.hasGeneratedMetadata(chat)
    }

    static func isDraftOnly(_ chat: Chat) -> Bool {
        isDraftOnly(chat, draftPreview: nil)
    }

    static func isDraftOnly(_ chat: Chat, draftPreview: String?) -> Bool {
        let hasDraft = ChatSidebarDisplayPolicy.hasDraftContent(chat, preview: draftPreview)
        return hasDraft && (chat.messagesV ?? 0) == 0 && chat.lastVisibleMessageId == nil && !hasGeneratedMetadata(chat)
    }

    /// Pending or undecryptable draft previews are not empty-draft evidence.
    /// Keep the stored draft, but wait for display content before making a card.
    static func isContinuationPreviewReady(_ chat: Chat, draftPreview: String?) -> Bool {
        ChatSidebarDisplayPolicy.isPresentationReady(chat, preview: draftPreview?.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    static func resumeChat(from chats: [Chat], lastOpened: String?,
                           draftPreview: (String) -> String? = { _ in nil }) -> Chat? {
        guard let lastOpened, !lastOpened.isEmpty, lastOpened != "/chat/new" else { return nil }
        return chats.first { $0.id == lastOpened && isContinuationEligible($0, draftPreview: draftPreview($0.id))
            && !isDraftOnly($0, draftPreview: draftPreview($0.id)) }
    }

    static func recentChats(from chats: [Chat], excluding resumeChatId: String?, activeChatId: String? = nil,
                            limit: Int = recentChatLimit, draftPreview: (String) -> String? = { _ in nil }) -> [Chat] {
        chats
            .filter { isContinuationEligible($0, draftPreview: draftPreview($0.id)) && $0.id != resumeChatId && $0.id != activeChatId }
            .sorted { lhs, rhs in
                if (lhs.isPinned == true) != (rhs.isPinned == true) { return lhs.isPinned == true }
                // A draft-only chat gets its own rank. A follow-up draft keeps the chat's activity rank.
                let lhsDraftOnly = isDraftOnly(lhs, draftPreview: draftPreview(lhs.id))
                let rhsDraftOnly = isDraftOnly(rhs, draftPreview: draftPreview(rhs.id))
                if lhsDraftOnly != rhsDraftOnly { return lhsDraftOnly }
                let lhsTime = lhs.sidebarActivityDate ?? .distantPast
                let rhsTime = rhs.sidebarActivityDate ?? .distantPast
                if lhsTime != rhsTime { return lhsTime > rhsTime }
                let lhsUpdated = lhs.updatedDate ?? .distantPast
                let rhsUpdated = rhs.updatedDate ?? .distantPast
                if lhsUpdated != rhsUpdated { return lhsUpdated > rhsUpdated }
                // Web sortChats(..., []) preserves the input order for ties.
                return false
            }
            .prefix(max(0, limit - (resumeChatId == nil ? 0 : 1)))
            .map { $0 }
    }

    /// Start-row chats after the resume card: cut to the row size first, then hide
    /// cards whose metadata is not decrypted yet. Hiding before the cut pulled in
    /// older chats whose titles were never queued and showed them as empty cards.
    static func recentRowChats(from chats: [Chat], excluding resumeChatId: String?, activeChatId: String?,
                               draftPreview: (String) -> String?) -> [Chat] {
        recentChats(from: chats, excluding: resumeChatId, activeChatId: activeChatId, draftPreview: draftPreview)
            .filter { isContinuationPreviewReady($0, draftPreview: draftPreview($0.id)) }
    }

    /// Web `loadRecentChats` reads up to 100 persisted chats; the core list may hold
    /// only its first page. True while the row has room for more and the core
    /// still knows chats it has not listed (the core owns the page offset).
    static func startRowNeedsMoreHistory(chats: [Chat], resumeChatId: String?, activeChatId: String?,
                                         remainingChatCount: Int,
                                         draftPreview: (String) -> String? = { _ in nil }) -> Bool {
        guard remainingChatCount > 0 else { return false }
        let ready = recentRowChats(from: chats, excluding: resumeChatId, activeChatId: activeChatId, draftPreview: draftPreview)
        return ready.count < recentChatLimit - (resumeChatId == nil ? 0 : 1)
    }

    static func cardData(for chat: Chat, draftPreview: String? = nil, previewIsFormatted: Bool = false) -> WelcomeChatCardData {
        let category = chat.category ?? category(for: chat)
        let formatted: String? = chat.hasNonEmptyDraft == false ? nil : draftPreview.map {
            previewIsFormatted ? $0 : ChatDraftPreviewFormatter.format($0)
        }
        let preview = formatted.flatMap { $0.isEmpty ? nil : $0 }
        let draftOnly = isDraftOnly(chat, draftPreview: preview)
        return WelcomeChatCardData(
            id: chat.id,
            title: draftOnly ? AppStrings.draftBadge : (chat.title.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? AppStrings.untitled),
            summary: chat.chatSummary ?? summary(for: chat.id),
            category: category,
            iconName: chat.icon ?? cardIconName(for: chat),
            isPinned: chat.isPinned == true && !isPublicChat(chat.id),
            draftPreview: preview.map { $0.count > 80 ? String($0.prefix(80)) + "…" : $0 },
            isDraftOnly: draftOnly
        )
    }

    private static func category(for chat: Chat) -> String {
        switch chat.id {
        case "demo-who-develops-openmates",
             "announcements-introducing-openmates-v09":
            return "openmates_official"
        case "example-beautiful-single-page-html":
            return "software_development"
        case "example-artemis-ii-mission":
            return "science"
        case "example-eu-chat-control-law":
            return "legal_law"
        case "example-gigantic-airplanes",
             "example-flights-berlin-bangkok",
             "example-creativity-drawing-meetups-berlin":
            return "general_knowledge"
        default:
            return "general_knowledge"
        }
    }

    private static func cardIconName(for chat: Chat) -> String {
        switch chat.id {
        case "demo-who-develops-openmates",
             "announcements-introducing-openmates-v09":
            return "shield-check"
        case "example-beautiful-single-page-html":
            return "code"
        case "example-artemis-ii-mission":
            return "rocket"
        case "example-eu-chat-control-law":
            return "shield"
        case "example-gigantic-airplanes",
             "example-flights-berlin-bangkok":
            return "plane"
        case "example-creativity-drawing-meetups-berlin":
            return "pencil"
        default:
            return CategoryMapping.lucideIconName(for: category(for: chat))
        }
    }

    private static func summary(for chatId: String) -> String? {
        switch chatId {
        case "demo-who-develops-openmates":
            return AppStrings.demoWhoDevDescription
        case "announcements-introducing-openmates-v09":
            return AppStrings.demoAnnouncementsV09Description
        case "example-gigantic-airplanes":
            return AppStrings.exampleGiganticAirplanesSummary
        case "example-artemis-ii-mission":
            return AppStrings.exampleArtemisMissionSummary
        case "example-beautiful-single-page-html":
            return AppStrings.exampleBeautifulHtmlSummary
        case "example-eu-chat-control-law":
            return AppStrings.exampleEuChatControlSummary
        case "example-flights-berlin-bangkok":
            return AppStrings.exampleFlightsBerlinBangkokSummary
        case "example-creativity-drawing-meetups-berlin":
            return AppStrings.exampleCreativityDrawingSummary
        default:
            return nil
        }
    }
}

private enum GuestLandingStoryKind: Equatable {
    case intro
    case actionable
    case privacy
    case mates
    case platform
    case signup
}

private struct GuestLandingStory: Identifiable, Equatable {
    let id: String
    let kind: GuestLandingStoryKind
    let phrase: String
    let title: String
    let assistantResponse: String
    let icon: String
    let featureTitle: String
    let featureDescription: String
    let suggestions: [String]
}

private struct LandingIntroRequest: Identifiable, Equatable {
    let appId: String
    let label: String

    var id: String { appId }
}

private enum WelcomeComposerOverlay: Equatable {
    case location
    case sketch
    case recording
}

private enum WelcomeComposerPendingKind {
    case file
    case image
    case audio
}

struct NewChatWelcomeView: View {
    #if os(iOS)
    @Environment(\.verticalSizeClass) private var welcomeVerticalSizeClass
    private var compactKeyboardLayout: Bool {
        MessageComposerMetric.compactKeyboardLayout(
            isPhone: UIDevice.current.userInterfaceIdiom == .phone,
            compactHeight: welcomeVerticalSizeClass == .compact,
            keyboardVisible: keyboardEndMinY != nil) && compactKeyboardComposerEligible
    }
    #else
    private var compactKeyboardLayout: Bool { false }
    #endif
    private var compactKeyboardComposerEligible: Bool {
        isFocused && composerOverlay == nil && pendingComposerEmbeds.isEmpty
            && !anonymousAttachmentPending
            && !composerSession.controller.document.nodes.contains(where: { $0.kind == "embed" })
    }
    let isIncognito: Bool
    @Environment(\.nativeVoiceCallRuntime) private var voiceCallRuntime
    @EnvironmentObject private var authManager: AuthManager
    @StateObject private var modelHost = NativeComposerModelHost()
    @State private var modelDraftID = UUID().uuidString.lowercased()
    let inspirations: [DailyInspirationBanner.DailyInspiration]
    let inspirationScope: NativeWorkspaceOfflineScope?
    let isAuthenticated: Bool
    let currentUser: UserProfile?
    let chats: [Chat]
    let composerSearchStore: ChatStore
    var prepareComposerSearchMetadata: () async -> Void = {}
    let totalChatCount: Int
    let serverSuggestions: [NewChatSuggestionsView.ChatSuggestion]
    let accountInterestTagIds: [InterestTagId]
    let restoreExistingNewChatDraft: Bool
    let freshSessionRequest: Int
    let focusRequest: Int
    let recordRequest: Int
    let cameraCaptureRequest: Int
    let isSettingsOpen: Bool
    /// Reports whether the welcome composer may take the compact keyboard layout.
    let onCompactKeyboardEligibilityChange: (Bool) -> Void
    var onReportIssue: (() -> Void)?
    let onCreateChatWithMessage: (String, [PIIMapping], [ComposerPendingEmbed], AssistantSpeechScope?, String) async throws -> String
    let onChatCreated: (String) -> Void
    let onDraftPersisted: (String, Bool) -> Bool
    let onOpenChat: (String) -> Void
    let onShowChatActions: (String) -> Void
    var onShowAllChats: () -> Void = {}
    var onSearchChats: () -> Void = {}
    var onBrowseMetadataChanged: (Set<String>?) -> Void = { _ in }
    var prepareBrowseSearchMetadata: () async -> Void = {}
    let onInspirationViewed: (String) -> Void
    let onOpenAuth: () -> Void
    var activeChatID: String? = nil
    /// Visible parents with running work; web chatActivityStore.activeChatCount groups them the same way.
    var activeChatIDs: Set<String> = []
    private var activeChatCount: Int { activeChatIDs.count }
    var canSendAnonymously = false
    var prefillText: String? = nil
    var prefillRequest = 0
    var onPrefillConsumed: () -> Void = {}
    var onStartVoiceCall: ((String) async -> Void)? = nil
    @ObservedObject private var continueService = WelcomeContinueService.shared
    @ObservedObject private var welcomeDraftService = DraftService.shared
    @StateObject private var composerSession = NativeComposerSession()
    @State private var suggestions: [NewChatSuggestionsView.ChatSuggestion] = []
    @ObservedObject private var composerSearchTeam = TeamWorkspaceContext.shared
    @StateObject private var composerSearch = ComposerSearchSuggestionsController()
    @State private var composerSearchPreview: EmbedRecord?
    @State private var composerSearchPreviewRecords: [String: EmbedRecord] = [:]
    @State private var hiddenSuggestionIds = Set<String>()
    @State private var inspirationIndex = 0
    @State private var browsingChatGrid = false
    @Environment(\.accessibilityReduceMotion) private var gridReduceMotion
    @State private var inspirationProgressRestartToken = 0
    @State private var viewedInspirationIds = Set<String>()
    @State private var landingStoryIndex = 0
    @State private var landingProgressRestartToken = 0
    @State private var landingIntroRequestIndex = 0
    @State private var isComposerActivated = false
    @State private var didAdoptPersistedDraft = false
    #if DEBUG
    @State private var attachmentDraftSavedRevision = -1
    @State private var welcomeBrowseCallbackCount = 0
    @State private var welcomeBrowseResetCount = 0
    @State private var welcomeBrowseResetReason = "none"
    @State private var welcomeCardCallbackCount = 0
    #endif
    @State private var hasClaimedLegacyDraft = false
    @State private var isComposerExpanded = false
    @State private var guestSelectedInterestTagIds: [InterestTagId] = []
    @State private var appliedGuestInterestTagIds: [InterestTagId] = []
    @State private var isGuestInterestSelectionActive = false
    @State private var handledFocusRequest = 0
    @State private var handledPrefillRequest = 0
    @State private var handledRecordRequest = 0
    @State private var handledCameraCaptureRequest = 0
    @State private var handledFreshSessionRequest = 0
    @StateObject private var piiDetectionCoordinator = ComposerPIIDetectionCoordinator()
    @ObservedObject private var piiDetectionService = EnhancedPIIDetectionService.shared
    @ObservedObject private var piiModelController = EnhancedPIIModelDownloadController.shared
    @Environment(\.scenePhase) private var piiScenePhase
    @Environment(\.workspacePaneIsVisible) private var piiParentPaneVisible
    @State private var piiExcludedValues = Set<String>()
    @State private var isVerifyingWelcomePIISend = false
    @State private var detectedPIIMatches: [PIIMatch] = []
    @State private var welcomePIISendCheck = PIISendCheck()
    @State private var piiExclusions = Set<String>()
    @State private var anonymousAttachmentPending = false
    @State private var pendingComposerEmbeds: [ComposerPendingEmbed] = []
    @State private var attachmentUploadTasks: [String: Task<Void, Never>] = [:]
    @State private var showAttachmentMenu = false
    @State private var showCameraCapture = false
    @State private var shouldFocusAfterCameraCapture = true
    @State private var composerOverlay: WelcomeComposerOverlay?
    @State private var micPermissionState: MicPermissionState = .unknown
    @State private var recordHintVisible = false
    @State private var recordDragOffsetX: CGFloat = 0
    @State private var recordAttemptActive = false
    @State private var recordGestureCancelled = false
    @State private var recordingKeyboardDismissalGeneration = 0
    @State private var recordStartedFromKeyboard = false
    @State private var collapseComposerAfterRecordingCancel = false
    @State private var recordStartTask: Task<Void, Never>?
    @State private var recordHintTask: Task<Void, Never>?
    @State private var draftSaveTask: Task<Void, Never>?
    @State private var suppressNextDraftSave = false
    @State private var isCreatingChat = false
    @State private var isRecordingUploadPending = false
    @State private var recordingUploadID: UUID?
    @State private var recordingUploadTask: Task<Void, Never>?
    @State private var recordingTemporaryURL: URL?
    @State private var welcomeRecordingUploadTasks: [String: Task<Void, Never>] = [:]
    @State private var welcomeRecordingUploadIDs: [String: UUID] = [:]
    @State private var welcomeRecordingTemporaryFiles: [String: URL] = [:]
    @State private var guestRecordingNodeIDs = Set<String>()
    @State private var activeRecordingRealtimeSession: AudioRecordingRealtimeSession?
    @State private var recordingLiveTranscript = ""
    @State private var recordingRealtimeConnecting = false
    @State private var dictationFinishTask: Task<Void, Never>?
    #if DEBUG
    @State private var welcomeSendStage = "idle"
    #endif
    @StateObject private var piiPrivacySettingsStore = PIIPrivacySettingsStore.shared
    @StateObject private var composerRecorder = VoiceRecorder()
    @State private var isFocused = false
    @State private var measuredWelcomeComposerHeight: CGFloat = 0
    @State private var measuredWelcomeComposerTop: CGFloat?
    @State private var measuredWelcomeSuggestionsHeight: CGFloat = 0
    @State private var measuredStartSuggestionsHeight: CGFloat = 0
    @State private var keyboardEndMinY: CGFloat?

    private var messageText: String {
        get { composerSession.canonicalMarkdown }
        nonmutating set { composerSession.replaceMarkdown(newValue) }
    }

    private static let inspirationAutoRotationInterval: TimeInterval = 20
    private static let landingAutoRotationInterval: TimeInterval = 20
    private static let landingIntroRequestRotationInterval: TimeInterval = 2.1
    private static let landingIntroRequests = [
        LandingIntroRequest(appId: "health", label: "Find doctor appointments"),
        LandingIntroRequest(appId: "events", label: "Find events"),
        LandingIntroRequest(appId: "code", label: "Build a web app"),
        LandingIntroRequest(appId: "news", label: "Explain the news")
    ]
    private static let guestLandingStories = [
        GuestLandingStory(
            id: "openmates-intro",
            kind: .intro,
            phrase: "Your AI team for getting things done",
            title: "OpenMates for Everyone",
            assistantResponse: "Ask naturally and OpenMates routes the work to specialized mates and apps inside one chat workspace.",
            icon: "sparkles",
            featureTitle: "Meet OpenMates",
            featureDescription: "Ask naturally and let specialized mates and apps help from one workspace.",
            suggestions: [
                "Show me how OpenMates protects privacy",
                "What can app skills do?",
                "How is this different from one chatbot?"
            ]
        ),
        GuestLandingStory(
            id: "openmates-actionable-events",
            kind: .actionable,
            phrase: "Actionable. Not just a wall of text.",
            title: "Find language-learning events",
            assistantResponse: "OpenMates can turn a simple request into useful results, previews, and details instead of only writing a long answer.",
            icon: "calendar-search",
            featureTitle: "Actionable results",
            featureDescription: "Search for real-world options and inspect useful details from one chat.",
            suggestions: [
                "Find language-learning events in Berlin",
                "Show beginner-friendly events this week",
                "Compare event options near me"
            ]
        ),
        GuestLandingStory(
            id: "openmates-privacy-safety",
            kind: .privacy,
            phrase: "Privacy & safety by design.",
            title: "Stay in control of personal data",
            assistantResponse: "OpenMates is built around encrypted chats, local-first controls, and explicit choices before sensitive context is shared.",
            icon: "shield-check",
            featureTitle: "Privacy & safety",
            featureDescription: "Encrypted chats and clear controls help you decide what is shared, when, and why.",
            suggestions: [
                "How does OpenMates protect private chats?",
                "Show privacy controls",
                "Explain local memories"
            ]
        ),
        GuestLandingStory(
            id: "openmates-mates-focus",
            kind: .mates,
            phrase: "No deep tech knowledge needed.",
            title: "Work with the right mate",
            assistantResponse: "OpenMates can keep a chat focused on learning, planning, building, researching, or another job instead of treating every request the same way.",
            icon: "users",
            featureTitle: "Mates & focus modes",
            featureDescription: "Use specialized guidance for different jobs without leaving the chat workspace.",
            suggestions: ["Show focus modes", "Which mate should help me?", "Plan a project step by step"]
        ),
        GuestLandingStory(
            id: "openmates-provider-cross-platform",
            kind: .platform,
            phrase: "Built for people & the best possible experience.",
            title: "Bring OpenMates across your tools",
            assistantResponse: "OpenMates is designed around portable chats, multiple AI providers, and clients beyond one browser tab.",
            icon: "network",
            featureTitle: "Independent workspace",
            featureDescription: "Avoid locking your work into one model provider or one app surface.",
            suggestions: ["Compare AI providers", "Show the CLI", "How portable are my chats?"]
        ),
        GuestLandingStory(
            id: "openmates-signup-cta",
            kind: .signup,
            phrase: "Start using OpenMates",
            title: "Signup",
            assistantResponse: "Create your OpenMates account to start using a private, pay-per-use AI workspace.",
            icon: "check",
            featureTitle: "Signup",
            featureDescription: "No ads, no subscription, privacy focus, and pay per use.",
            suggestions: ["No ads", "No subscription", "Privacy focus", "Pay per use"]
        )
    ]

    private var welcomeInspirations: [DailyInspirationBanner.DailyInspiration] {
        // UI-test seed: one synthetic video inspiration that carries a picture URL (example.org,
        // never fetched); the row card must still be the normal chat card.
        if ProcessInfo.processInfo.arguments.contains("--ui-test-start-inspiration") {
            return [DailyInspirationData(inspirationId: "ui-test-inspiration-video",
                text: "What makes a great developer experience?", title: "A great developer experience",
                category: "software_development",
                video: DailyInspirationVideo(youtubeId: nil, title: "A great developer experience",
                    channelName: nil, thumbnailUrl: "https://example.org/inspiration-thumbnail.jpg",
                    durationSeconds: nil, viewCount: nil, publishedAt: nil),
                contentType: "video")]
        }
        return !isAuthenticated && inspirations.isEmpty ? WelcomeScreenState.signedOutFallbackInspirations : inspirations
    }

    private var activeInspiration: DailyInspirationBanner.DailyInspiration? {
        guard !welcomeInspirations.isEmpty else { return nil }
        return welcomeInspirations[min(inspirationIndex, welcomeInspirations.count - 1)]
    }

    private var activeLandingStory: GuestLandingStory {
        Self.guestLandingStories[min(landingStoryIndex, Self.guestLandingStories.count - 1)]
    }

    private var activeLandingIntroRequest: LandingIntroRequest {
        Self.landingIntroRequests[min(landingIntroRequestIndex, Self.landingIntroRequests.count - 1)]
    }

    private var displayName: String {
        let username = currentUser?.username.trimmingCharacters(in: .whitespacesAndNewlines)
        return (username?.isEmpty == false ? username : nil) ?? "OpenMates"
    }

    private var resumeChat: Chat? { resumeChat(in: teamScopedChats) }

    private var startRowNeedsMoreHistory: Bool {
        guard isAuthenticated else { return false }
        return WelcomeScreenState.startRowNeedsMoreHistory(chats: teamScopedChats, resumeChatId: resumeChat?.id,
            activeChatId: activeChatID, remainingChatCount: CoreChatList.shared.remainingChatCount,
            draftPreview: { welcomeDraftService.displayDraftPreviews[$0] })
    }

    private var teamScopedChats: [Chat] { chats.filter { $0.teamId == composerSearchTeam.teamID } }

    private func resumeChat(in teamChats: [Chat]) -> Chat? {
        WelcomeScreenState.resumeChat(from: teamChats, lastOpened: currentUser?.lastOpened,
            draftPreview: { welcomeDraftService.displayDraftPreviews[$0] })
    }

    private var recentChatCards: [WelcomeChatCardData] {
        var cards: [WelcomeChatCardData] = []
        // One team filter and one resume lookup per build (iPad hang reports).
        let teamChats = teamScopedChats
        let resume = resumeChat(in: teamChats)
        let readyResume = resume.flatMap { chat in
            WelcomeScreenState.isContinuationPreviewReady(chat,
                draftPreview: welcomeDraftService.displayDraftPreviews[chat.id]) ? chat : nil
        }
        if let resumeChat = readyResume {
            cards.append(WelcomeScreenState.cardData(for: resumeChat, draftPreview: welcomeDraftService.displayDraftPreviews[resumeChat.id], previewIsFormatted: true))
        }
        cards.append(contentsOf: WelcomeScreenState
            .recentRowChats(from: teamChats, excluding: resume?.id, activeChatId: activeChatID,
                draftPreview: { welcomeDraftService.displayDraftPreviews[$0] })
            .map { WelcomeScreenState.cardData(for: $0, draftPreview: welcomeDraftService.displayDraftPreviews[$0.id], previewIsFormatted: true) })
        let priority = WelcomeScreenState.priorityCards(items: continueService.items, chats: chats,
            teamID: composerSearchTeam.teamID, now: continueService.now,
            draftPreview: { welcomeDraftService.displayDraftPreviews[$0] }, previewIsFormatted: true)
        let promotedIDs = Set(priority.map(\.id))
        let ordered = priority + cards.filter { !promotedIDs.contains($0.id) }
        // Web daily-inspiration.start-row-active-first: running chats lead the row with an Active pill.
        let active = chats
            .filter { activeChatIDs.contains($0.id) && $0.teamId == composerSearchTeam.teamID }
            .sorted { ($0.sidebarActivityDate ?? .distantPast) > ($1.sidebarActivityDate ?? .distantPast) }
            .map { chat -> WelcomeChatCardData in
                var card = ordered.first(where: { $0.id == chat.id }) ?? WelcomeScreenState.cardData(for: chat,
                    draftPreview: welcomeDraftService.displayDraftPreviews[chat.id], previewIsFormatted: true)
                card.isActive = true
                card.priorityLabel = nil
                return card
            }
        return Array((active + ordered.filter { !activeChatIDs.contains($0.id) }).prefix(WelcomeScreenState.recentChatLimit))
    }

    private var nonAuthChatCards: [WelcomeChatCardData] {
        WelcomeScreenState.guestExampleChats(from: chats, selected: effectiveInterestTagIds)
            .map { WelcomeScreenState.cardData(for: $0) }
    }

    private var shownChatCards: [WelcomeChatCardData] {
        if shouldShowGuestInterestTags { return [] }
        return isAuthenticated ? recentChatCards : nonAuthChatCards
    }

    private var allChatGridCards: [WelcomeChatCardData] {
        guard isAuthenticated else { return nonAuthChatCards }
        let eligible = chats.filter { $0.teamId == composerSearchTeam.teamID &&
            WelcomeScreenState.isContinuationEligible($0, draftPreview: welcomeDraftService.displayDraftPreviews[$0.id]) && WelcomeScreenState.isContinuationPreviewReady($0,
                draftPreview: welcomeDraftService.displayDraftPreviews[$0.id]) }
        let scopedResume = resumeChat.flatMap { resume in eligible.first(where: { $0.id == resume.id }) }
        let ordered = (scopedResume.map { [$0] } ?? []) + WelcomeScreenState.recentChats(
            from: eligible, excluding: scopedResume?.id, activeChatId: activeChatID, limit: eligible.count + 1,
            draftPreview: { welcomeDraftService.displayDraftPreviews[$0] })
        return ordered.map { WelcomeScreenState.cardData(for: $0,
            draftPreview: welcomeDraftService.displayDraftPreviews[$0.id], previewIsFormatted: true) }
    }

    private func openWelcomeCard(_ chatID: String) {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-test-encrypted-welcome-grid") {
            welcomeCardCallbackCount += 1
        }
        #endif
        onOpenChat(chatID)
    }

    private func showAllChatGrid() {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--ui-test-encrypted-welcome-grid") {
            welcomeBrowseCallbackCount += 1
        }
        #endif
        withAnimation(gridReduceMotion ? nil : .easeInOut(duration: 0.2)) { browsingChatGrid = true }
        onShowAllChats()
    }

    private func restoreRecentChatCards() {
        withAnimation(gridReduceMotion ? nil : .easeInOut(duration: 0.2)) { browsingChatGrid = false }
    }

    private var shouldShowGuestInterestTags: Bool {
        !isAuthenticated && isGuestInterestSelectionActive
    }

    private var effectiveInterestTagIds: [InterestTagId] {
        isAuthenticated ? accountInterestTagIds : appliedGuestInterestTagIds
    }

    private var isWelcomeDraftPreview: Bool {
        MessageComposerPresentation.showsDraftPreview(
            document: composerSession.controller.document, isFocused: isFocused,
            isExpanded: isComposerExpanded,
            hasActiveOverlay: composerOverlay != nil || recordAttemptActive || showAttachmentMenu
        )
    }

    // Inactive drafts retain a compact summary while the workspace becomes usable.
    private var isWelcomeWorkspaceSuppressed: Bool {
        guard !isWelcomeDraftPreview else { return false }
        return isFocused || isComposerActivated || isComposerExpanded || recordAttemptActive
            || anonymousAttachmentPending || composerOverlay != nil || showAttachmentMenu
    }

    private var isComposerActive: Bool {
        guard !isWelcomeDraftPreview else { return false }
        return isFocused ||
        isComposerActivated ||
        isComposerExpanded ||
        anonymousAttachmentPending ||
        !pendingComposerEmbeds.isEmpty ||
        composerOverlay != nil ||
        showAttachmentMenu ||
        WelcomeScreenState.shouldShowInFieldSendButton(inputText: messageText)
    }

    private var activePIIMatches: [PIIMatch] {
        detectedPIIMatches.filter { !piiExclusions.contains($0.id) && !piiExcludedValues.contains($0.value) }
    }

    private var recordHintText: String? {
        if micPermissionState == .denied {
            return AppStrings.microphoneBlocked
        }
        if recordHintVisible && micPermissionState != .granted {
            return AppStrings.allowMicrophoneAccess
        }
        if recordHintVisible {
            return AppStrings.pressAndHoldToRecord
        }
        return nil
    }

    private func overflowCount(shown: [WelcomeChatCardData]) -> Int {
        let visibleChats = shown.filter { $0.savedMemory == nil }.count
        guard isAuthenticated, totalChatCount > visibleChats else { return 0 }
        return totalChatCount - visibleChats
    }

    private var subtitle: String {
        if !isAuthenticated, shouldShowGuestInterestTags {
            return AppStrings.interestsActiveTitle
        }
        if !isAuthenticated {
            return AppStrings.resumeLastChatGuestTitle
        }
        if isAuthenticated, !shownChatCards.isEmpty || !rowInspirations.isEmpty {
            return AppStrings.resumeLastChatTitle
        }
        if isAuthenticated {
            return AppStrings.whatDoYouNeedHelpWith
        }
        return AppStrings.exploreOpenMatesTitle
    }

    var body: some View {
        welcomeInteractionObservers
            .overlay(alignment: .topLeading) {
                if !isWelcomeWorkspaceSuppressed, !browsingChatGrid, let onReportIssue {
                    WorkspaceReportIssueButton(accessibilityIdentifier: "report-issue-button", action: onReportIssue)
                        .padding(.horizontal, .spacing6)
                        .padding(.top, .spacing4)
                }
            }
            .overlay {
                if let record = composerSearchPreview {
                    EmbedFullscreenContainer(embeds: [record], initialEmbedId: record.id,
                        allEmbedRecords: composerSearchPreviewRecords,
                        chatId: nil, onClose: { composerSearchPreview = nil })
                }
            }
    }

    private var welcomeLayout: some View {
        GeometryReader { proxy in
            let containerMaxY = proxy.frame(in: .global).maxY
            let keyboardOverlap = max(0, containerMaxY - (keyboardEndMinY ?? containerMaxY))
            // The web composer gives atomic embeds the full editor lane. Keeping
            // suggestions mounted above a 300x200 attachment on a phone reduces
            // the remaining field height enough for its metadata bar to slide
            // under the bottom action row.
            let proposedSuggestionsReserve = measuredWelcomeSuggestionsHeight + .spacing8
            let focusedFieldAndDismissal = MessageComposerMetric.focusedEmptyHeight
                + MessageComposerMetric.expandedTopReservedHeight
            let suggestionsFit = proxy.size.height - keyboardOverlap
                >= proposedSuggestionsReserve + focusedFieldAndDismissal
            let suggestionsAreVisible = isWelcomeWorkspaceSuppressed
                && suggestionsFit
                && (!suggestions.isEmpty || composerSearch.hasResults)
                && !anonymousAttachmentPending
                && composerOverlay == nil
                && pendingComposerEmbeds.isEmpty
                && !isComposerExpanded
                && !composerSession.controller.document.nodes.contains(where: { $0.kind == "embed" })
            let suggestionsReserve = suggestionsAreVisible
                ? measuredWelcomeSuggestionsHeight + .spacing8
                : 0
            let keyboardSafeComposerHeight = max(
                0,
                proxy.size.height - keyboardOverlap - suggestionsReserve
            )
            let composerReserve: CGFloat = isComposerActive
                ? max(
                    activePIIMatches.isEmpty ? 156 : 236,
                    measuredWelcomeComposerHeight + .spacing8
                )
                : 100

            // Web AJV2Q: the start suggestions sit directly above the composer, so the
            // row is centred in the space above them.
            let startSuggestionsShown = !isWelcomeWorkspaceSuppressed && !browsingChatGrid
                && !shouldShowGuestInterestTags && !startScreenSuggestionTexts.isEmpty
            let startSuggestionsReserve = startSuggestionsShown ? measuredStartSuggestionsHeight + .spacing8 : 0
            // The start screen has no banner (web start-row contract): content begins at the top.
            let continuation = WorkspaceContinuationLayoutPolicy.resolve(width: proxy.size.width, height: proxy.size.height,
                bannerBottom: 0,
                composerTop: max(0, (measuredWelcomeComposerTop ?? max(0, proxy.size.height - composerReserve - keyboardOverlap))
                    - startSuggestionsReserve))

            ZStack(alignment: .bottom) {
                WorkspacePromptBackdrop(active: isWelcomeWorkspaceSuppressed,
                    identifier: "welcome-composer-workspace-backdrop", onDismiss: dismissWelcomeComposer)
                    .ignoresSafeArea(.container)

                if !isWelcomeWorkspaceSuppressed {
                    if browsingChatGrid {
                        WelcomeChatGrid(cards: allChatGridCards, width: proxy.size.width,
                            height: continuation.availableHeight, onBack: restoreRecentChatCards,
                            onOpenChat: openWelcomeCard, onShowChatActions: onShowChatActions,
                            onMetadataRangeChanged: onBrowseMetadataChanged, prepareSearchMetadata: prepareBrowseSearchMetadata)
                            .position(x: proxy.size.width / 2, y: continuation.centerY)
                            .transition(.opacity)
                    } else {
                    WelcomeContinuationLayout(placement: continuation, width: proxy.size.width) {
                    VStack(spacing: .spacing2) {
                        welcomeHeader(containerSize: proxy.size)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("welcome-workspace-greeting")

                        if shouldShowGuestInterestTags {
                            GuestInterestTagsView(
                                selectedTagIds: $guestSelectedInterestTagIds,
                                availableTagIds: WelcomeScreenState.availableGuestTopics(from: chats),
                                minimumTagsToContinue: 1,
                                onContinue: continueGuestInterestSelection,
                                onSkip: skipGuestInterestSelection
                            )
                            .transition(.opacity)
                        } else if !shownChatCards.isEmpty || !rowInspirations.isEmpty {
                            welcomeCardsCarousel(containerSize: CGSize(width: proxy.size.width, height: continuation.availableHeight))
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    }
                    .transition(.opacity)
                    }
                }

                if suggestionsAreVisible {
                    suggestionsCarousel
                        .frame(maxWidth: .infinity)
                        .onGeometryChange(for: CGFloat.self) { geometry in
                            geometry.size.height
                        } action: { height in
                            measuredWelcomeSuggestionsHeight = height
                        }
                        .padding(.bottom, composerReserve + keyboardOverlap)
                        .transition(.opacity)
                }

                if startSuggestionsShown {
                    startScreenSuggestionRows
                        .onGeometryChange(for: CGFloat.self) { geometry in
                            geometry.size.height
                        } action: { height in
                            measuredStartSuggestionsHeight = height
                        }
                        .padding(.bottom, composerReserve + keyboardOverlap)
                        .transition(.opacity)
                }

                WelcomeComposer(
                    speechDraftID: modelDraftID,
                    speechSupported: currentUser != nil && !isIncognito,
                    modelHost: modelHost,
                    session: composerSession,
                    availableHeight: keyboardSafeComposerHeight,
                    compactKeyboardLayout: compactKeyboardLayout,
                    isActivated: $isComposerActivated,
                    isExpanded: $isComposerExpanded,
                    isFocused: $isFocused,
                    isAuthenticated: isAuthenticated,
                    canSendAnonymously: canSendAnonymously,
                    piiMatches: activePIIMatches,
                    piiVerifying: isVerifyingWelcomePIISend,
                    anonymousAttachmentPending: anonymousAttachmentPending,
                    isSubmitting: isCreatingChat || isRecordingUploadPending
                        || (composerSession.isDictating && composerOverlay == .recording),
                    pendingComposerEmbeds: pendingComposerEmbeds,
                    recordHintText: recordHintText,
                    recordAttemptActive: recordAttemptActive,
                    isOverlayActive: composerOverlay != nil,
                    isRecordingOverlayActive: composerOverlay == .recording,
                    isAttachmentMenuPresented: $showAttachmentMenu,
                    onRemovePendingEmbed: removePendingComposerEmbed,
                    piiNewMatchIds: welcomePIISendCheck.newIds,
                    piiNotSentCount: welcomePIISendCheck.count,
                    onExcludePII: { match in piiExclusions.insert(match.id); piiExcludedValues.insert(match.value) },
                    onNeverFlagPII: { match in
                        piiExclusions.insert(match.id); piiExcludedValues.insert(match.value)
                        Task { await ApplePrivacySettingsService.shared.addNeverFlagWord(match.value) }
                    },
                    onUndoAllPII: { piiExclusions.formUnion(detectedPIIMatches.map(\.id)); piiExcludedValues.formUnion(detectedPIIMatches.map(\.value)) },
                    onSend: {
                        if composerSession.isDictating {
                            composerSession.finishDictation(nil)
                            cancelWelcomeRealtimeRecording()
                        }
                        createChatWith(message: messageText)
                    },
                    onOpenAuth: onOpenAuth,
                    onBlockedAttachment: blockAnonymousAttachment,
                    onAttachmentDataSelected: { data, filename, kind in
                        handleAttachmentSelection(data: data, filename: filename, kind: kind)
                    },
                    onLocation: openLocationOverlay,
                    onSketch: openSketchOverlay,
                    onCamera: { openCameraCapture() },
                    onRecordStart: startWelcomeRecordingIfNeeded,
                    onRecordChanged: handleRecordGestureChanged,
                    onDismiss: dismissWelcomeComposer,
                    overlayContent: welcomeComposerOverlayView()
                )
                .overlay(alignment: .bottomLeading) {
                    #if DEBUG
                    if ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-send-stage") {
                        Text(welcomeSendStage).font(.omTiny).frame(width: 1, height: 1).opacity(0.01)
                            .accessibilityIdentifier("welcome-send-stage")
                            .allowsHitTesting(false)
                    }
                    #endif
                }
                .task(id: modelContext) { await modelHost.activate(modelContext) }
                .onDisappear { modelHost.deactivate() }
                .onGeometryChange(for: CGFloat.self) { geometry in
                    geometry.size.height
                } action: { height in
                    measuredWelcomeComposerHeight = height
                }
                .padding(.bottom, keyboardOverlap)
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("welcome-continuation-layout")).minY } action: {
                    measuredWelcomeComposerTop = $0
                }
            }
            .coordinateSpace(name: "welcome-continuation-layout")
            .animation(.easeInOut(duration: 0.2), value: isComposerActive)
            .animation(.easeInOut(duration: 0.2), value: isWelcomeWorkspaceSuppressed)
        }
        .background(Color.clear)
    }

    #if os(iOS)
    private func updateWelcomeKeyboardFrame(_ notification: Notification) {
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let window = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?
            .windows.first(where: \.isKeyWindow)
        let keyboard = window?.convert(frame, from: nil) ?? frame
        keyboardEndMinY = window.map { $0.bounds.intersection(keyboard).height > 0 } == true
            ? keyboard.minY : nil
    }
    #endif

    private var welcomeCameraSurface: some View {
        welcomeLayout
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification), perform: updateWelcomeKeyboardFrame)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification), perform: updateWelcomeKeyboardFrame)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardEndMinY = nil
        }
        // The welcome composer is the only owner. Send its settled layout
        // directly to the header when it changes, without reducing preferences
        // through the launch view hierarchy.
        .onAppear { onCompactKeyboardEligibilityChange(compactKeyboardComposerEligible) }
        .onChange(of: compactKeyboardComposerEligible) { _, eligible in onCompactKeyboardEligibilityChange(eligible) }
        .onDisappear { onCompactKeyboardEligibilityChange(false) }
        #endif
        #if os(iOS)
        .fullScreenCover(isPresented: $showCameraCapture) {
            CameraCaptureView(
                onCapture: { data, filename in
                    showCameraCapture = false
                    let shouldFocus = shouldFocusAfterCameraCapture
                    shouldFocusAfterCameraCapture = true
                    handleAttachmentSelection(
                        data: data,
                        filename: filename,
                        kind: .image,
                        shouldFocus: shouldFocus
                    )
                },
                onCancel: {
                    shouldFocusAfterCameraCapture = true
                    showCameraCapture = false
                }
            )
            .ignoresSafeArea()
        }
        #endif
    }

    private var welcomeLifecycleSurface: some View {
        welcomeCameraSurface
        #if DEBUG
        .overlay(alignment: .topLeading) {
            if ProcessInfo.processInfo.arguments.contains("--ui-test-encrypted-welcome-grid") {
                let label = "browse-callbacks=\(welcomeBrowseCallbackCount);browsing=\(browsingChatGrid);reset-count=\(welcomeBrowseResetCount);reset-reason=\(welcomeBrowseResetReason);card-callbacks=\(welcomeCardCallbackCount);suppressed=\(isWelcomeWorkspaceSuppressed)"
                Text(label).font(.omTiny).frame(width: 1, height: 1).opacity(0.01).allowsHitTesting(false)
                    .accessibilityIdentifier("welcome-grid-interaction-metrics")
                    .accessibilityLabel(label)
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-test-window-drafts"),
               ProcessInfo.processInfo.arguments.contains("--ui-test-nav-callback-diagnostics") {
                Text("draft-id=\(modelDraftID);length=\(composerSession.canonicalMarkdown.count);revision=\(composerSession.revision);saved-revision=\(attachmentDraftSavedRevision);adopted=\(didAdoptPersistedDraft)")
                    .font(.omTiny).frame(width: 1, height: 1).opacity(0.01).allowsHitTesting(false)
                    .accessibilityIdentifier("welcome-draft-adoption-probe")
            }
            if ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-draft-attachments") {
                Text("nodes=\(composerSession.controller.document.nodes.filter { $0.kind == "embed" }.count);resolved=\(pendingComposerEmbeds.count);revision=\(composerSession.revision);saved=\(attachmentDraftSavedRevision)")
                    .font(.omTiny).frame(width: 1, height: 1).opacity(0.01).allowsHitTesting(false)
                    .accessibilityIdentifier("welcome-draft-attachment-probe")
            }
        }
        #endif
        .overlay(alignment: .topTrailing) {
            if let onStartVoiceCall, !isIncognito, isAuthenticated,
               let coordinator = voiceCallRuntime?.coordinator {
                NativeVoiceCallStartControl(coordinator: coordinator, chatID: modelDraftID, overlapsHeader: false,
                    canBegin: !isCreatingChat && !recordAttemptActive && !isRecordingUploadPending && attachmentUploadTasks.isEmpty) {
                    let draftID = modelDraftID
                    DraftService.shared.rememberNewChatDraftIfNeeded(draftID)
                    // This window's composer owns the call binding even when
                    // another draft is the account's default restore target.
                    Task { await onStartVoiceCall(draftID) }
                }.padding(.spacing6)
            }
        }
        .task(id: freshSessionRequest) {
            let isReadyForRequestedAction: Bool
            if freshSessionRequest > handledFreshSessionRequest {
                isReadyForRequestedAction = await beginFreshNewChatSession()
            } else {
                await restoreNewChatDraft()
                isReadyForRequestedAction = true
            }
            if isReadyForRequestedAction {
                applyPrefillRequestIfNeeded()
                applyFocusRequestIfNeeded()
                applyRecordRequestIfNeeded()
                applyCameraCaptureRequestIfNeeded()
            }
            await loadSuggestions()
            await ApplePrivacySettingsService.shared.load()
            updatePIIMatches(for: messageText)
            if isReadyForRequestedAction { startLivePhotoUploadFixtureIfNeeded() }
        }
        .onAppear {
            applyWelcomeComposerUITestFlagsIfNeeded()
        }
        .onChange(of: isFocused) { _, focused in
            if focused, isAuthenticated, !isIncognito, authManager.state == .authenticated {
                OfflineAIModelPack.shared.offerIfNeeded()
            }
        }
        .onChange(of: focusRequest) { _, _ in
            applyFocusRequestIfNeeded()
        }
        .onChange(of: prefillRequest) { _, _ in
            applyPrefillRequestIfNeeded()
        }
        .onChange(of: recordRequest) { _, _ in
            applyRecordRequestIfNeeded()
        }
        .onChange(of: cameraCaptureRequest) { _, _ in
            applyCameraCaptureRequestIfNeeded()
        }
    }

    private var welcomeInteractionObservers: some View {
        welcomeLifecycleSurface
        .onChange(of: serverSuggestions.map(\.id)) { _, _ in
            if !serverSuggestions.isEmpty {
                suggestions = serverSuggestions
                hiddenSuggestionIds.removeAll()
            }
        }
        .onChange(of: effectiveInterestTagIds.map(\.rawValue)) { _, _ in
            if serverSuggestions.isEmpty {
                suggestions = Self.defaultSuggestions(selected: effectiveInterestTagIds)
                hiddenSuggestionIds.removeAll()
            }
        }
        .onChange(of: messageText) { _, newValue in
            updatePIIMatches(for: newValue)
            scheduleComposerSearch()
        }
        .onReceive(composerSearchStore.objectWillChange) { _ in scheduleComposerSearch(storeChanged: true) }
        .onChange(of: isComposerActive) { _, active in
            if active { scheduleComposerSearch() } else { composerSearch.cancel() }
            updatePIIMatches(for: messageText)
        }
        .onChange(of: currentUser?.id) { _, _ in
            #if DEBUG
            welcomeBrowseResetCount += 1
            welcomeBrowseResetReason = "account"
            #endif
            browsingChatGrid = false
            composerSearch.cancel(); scheduleComposerSearch()
            resetWelcomePIIDetection(); updatePIIMatches(for: messageText)
        }
        .onChange(of: composerSearchTeam.contextEpoch) { _, _ in
            #if DEBUG
            welcomeBrowseResetCount += 1
            welcomeBrowseResetReason = "team"
            #endif
            browsingChatGrid = false
            composerSearch.cancel(); scheduleComposerSearch()
        }
        .onChange(of: composerSession.revision) { _, _ in
            if suppressNextDraftSave {
                suppressNextDraftSave = false
            } else if !composerSession.isDictating {
                scheduleNewChatDraftSave()
            }
        }
        .onChange(of: composerSession.isDictating) { _, active in
            if !active { scheduleNewChatDraftSave() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .composerDraftDidChange)) { notification in
            guard notification.userInfo?["reloadComposer"] as? Bool != false,
                  let chatId = notification.userInfo?["chatId"] as? String else { return }
            Task { await applyInboundNewChatDraftIfCurrent(chatId: chatId) }
        }
        .onDisappear {
            composerSearch.cancel()
            draftSaveTask?.cancel()
            attachmentUploadTasks.values.forEach { $0.cancel() }
            attachmentUploadTasks.removeAll()
            if !didAdoptPersistedDraft {
                Task { @MainActor in _ = await flushNewChatDraft() }
            }
            if composerOverlay == .recording || recordAttemptActive {
                cancelWelcomeRecording()
            } else {
                cancelWelcomeRealtimeRecording()
            }
        }
        .onChange(of: piiPrivacySettingsStore.settings) { _, _ in
            updatePIIMatches(for: messageText)
        }
        .onChange(of: piiScenePhase) { _, _ in updatePIIMatches(for: messageText) }
        .onChange(of: piiParentPaneVisible) { _, _ in updatePIIMatches(for: messageText) }
        .onChange(of: modelDraftID) { _, _ in resetWelcomePIIDetection(); updatePIIMatches(for: messageText) }
        .onReceive(piiDetectionCoordinator.$publication) { applyWelcomePIIPublication($0) }
        .onDisappear { resetWelcomePIIDetection() }
        .onKeyPress(.init("m"), phases: .down) { press in
            handleKeyboardRecordShortcut(press)
        }
        .onKeyPress(.return, phases: .down) { press in
            handleKeyboardRecordEnter(press)
        }
        .onKeyPress(.escape, phases: .down) { _ in
            handleKeyboardRecordEscape()
        }
    }

    private func blockAnonymousAttachment() {
        anonymousAttachmentPending = true
        isComposerActivated = true
        isFocused = true
    }

    private func handleAttachmentSelection(
        data: Data?,
        filename: String,
        kind: WelcomeComposerPendingKind,
        shouldFocus: Bool = true
    ) {
        if case .image = kind, let data, isAuthenticated {
            enqueueWelcomeImageUpload(data: data, filename: filename)
            showAttachmentMenu = false
            isComposerActivated = true
            isFocused = shouldFocus
            return
        }
        addPendingComposerEmbed(filename: filename, kind: kind, data: data)
        showAttachmentMenu = false
        isComposerActivated = true
        isFocused = shouldFocus
        ToastManager.shared.show(filename, type: .info)
    }

    private func enqueueWelcomeImageUpload(data: Data, filename: String) {
        let nodeID = "composer:embed:\(UUID().uuidString.lowercased())"
        do {
            try composerSession.insertPendingEmbed(
                nodeID: nodeID,
                embedType: "image",
                title: filename,
                localPreviewData: data
            )
        } catch {
            NativeDiagnostics.error(
                "Welcome image insertion failed: \(type(of: error))",
                category: "apple_composer"
            )
            return
        }
        performWelcomeImageUpload(nodeID: nodeID, data: data, filename: filename)
    }

    private func performWelcomeImageUpload(nodeID: String, data: Data, filename: String) {
        attachmentUploadTasks[nodeID]?.cancel()
        let draftID = modelDraftID
        let scopeGeneration = OfflineStore.shared.scopeGeneration
        PendingUploadStore.shared.startUpload(id: nodeID, chatId: draftID, filename: filename)
        try? composerSession.updateEmbed(
            nodeID: nodeID,
            status: AppleComposerEmbedLifecycleState.uploading.rawValue
        )
        attachmentUploadTasks[nodeID] = Task { @MainActor in
            defer { attachmentUploadTasks.removeValue(forKey: nodeID) }
            do {
                let response = try await APIClient.shared.uploadFile(
                    data: data,
                    filename: filename,
                    contentType: welcomeImageContentType(filename: filename),
                    chatId: draftID
                )
                try Task.checkCancellation()
                guard modelDraftID == draftID,
                      OfflineStore.shared.scopeGeneration == scopeGeneration,
                      composerSession.controller.document.nodes.contains(where: { $0.id == nodeID }) else {
                    return
                }
                let decoder = JSONDecoder()
                decoder.keyDecodingStrategy = .convertFromSnakeCase
                let upload = try decoder.decode(UploadFileResponse.self, from: response)
                let embed = ComposerPendingEmbed.from(
                    upload: upload,
                    localData: data,
                    transcription: nil,
                    duration: nil
                )
                pendingComposerEmbeds.removeAll { $0.id == embed.id }
                pendingComposerEmbeds.append(embed)
                try composerSession.resolveEmbed(
                    nodeID: nodeID,
                    durableEmbedID: embed.id,
                    referenceType: embed.referenceType,
                    status: embed.status,
                    embedRecord: embed.record,
                    localPreviewData: data
                )
                try composerSession.configureEmbedActions(
                    nodeID: nodeID,
                    onOpen: { _ in },
                    onRetry: { _ in
                        performWelcomeImageUpload(nodeID: nodeID, data: data, filename: filename)
                    },
                    onRemove: { _ in
                        attachmentUploadTasks.removeValue(forKey: nodeID)?.cancel()
                        PendingUploadStore.shared.cancelUpload(id: nodeID)
                        pendingComposerEmbeds.removeAll { $0.id == embed.id }
                    }
                )
                PendingUploadStore.shared.markFinished(id: nodeID)
                ToastManager.shared.show(filename, type: .info)
            } catch is CancellationError {
                PendingUploadStore.shared.cancelUpload(id: nodeID)
            } catch {
                PendingUploadStore.shared.markError(id: nodeID, message: AppStrings.uploadProgressError)
                try? composerSession.updateEmbed(
                    nodeID: nodeID,
                    status: AppleComposerEmbedLifecycleState.error.rawValue
                )
                try? composerSession.configureEmbedActions(
                    nodeID: nodeID,
                    onOpen: { _ in },
                    onRetry: { _ in
                        performWelcomeImageUpload(nodeID: nodeID, data: data, filename: filename)
                    },
                    onRemove: { _ in
                        attachmentUploadTasks.removeValue(forKey: nodeID)?.cancel()
                        PendingUploadStore.shared.cancelUpload(id: nodeID)
                    }
                )
                NativeDiagnostics.error(
                    "Welcome image upload failed: \(type(of: error))",
                    category: "apple_composer"
                )
            }
        }
    }

    private func welcomeImageContentType(filename: String) -> String {
        switch URL(fileURLWithPath: filename).pathExtension.lowercased() {
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "heic": return "image/heic"
        case "heif": return "image/heif"
        default: return "image/png"
        }
    }

    private func startLivePhotoUploadFixtureIfNeeded() {
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("--ui-test-photo-live-upload"),
              isAuthenticated,
              pendingComposerEmbeds.isEmpty,
              attachmentUploadTasks.isEmpty,
              !composerSession.controller.document.nodes.contains(where: { $0.kind == "embed" }),
              let data = Self.livePhotoUploadFixtureData() else { return }
        handleAttachmentSelection(
            data: data,
            filename: "quick-action-photo.png",
            kind: .image,
            shouldFocus: false
        )
        #endif
    }

    #if DEBUG
    static func livePhotoUploadFixtureData() -> Data? {
        #if os(iOS)
        // A large, uniform red image lets the real AI test prove that images.view
        // received pixels, rather than merely showing an upload/skill card.
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 256, height: 256))
        return renderer.pngData { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 256, height: 256))
        }
        #else
        return Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        #endif
    }
    #endif

    @discardableResult
    private func addPendingComposerEmbed(filename: String, kind: WelcomeComposerPendingKind, data: Data? = nil, duration: TimeInterval? = nil, appendAtEnd: Bool = false) -> Bool {
        let embed = makePendingComposerEmbed(filename: filename, kind: kind, data: data, duration: duration)
        let nodeID = "composer:embed:\(UUID().uuidString.lowercased())"
        do {
            if appendAtEnd {
                try composerSession.appendPendingEmbed(nodeID: nodeID, embedType: nativePreviewType(for: kind),
                                                       title: filename, localPreviewData: data)
            } else {
                try composerSession.insertPendingEmbed(nodeID: nodeID, embedType: nativePreviewType(for: kind),
                                                       title: filename, localPreviewData: data)
            }
            try composerSession.resolveEmbed(
                nodeID: nodeID,
                durableEmbedID: embed.id,
                referenceType: embed.referenceType,
                status: AppleComposerEmbedLifecycleState.finished.rawValue,
                embedRecord: embed.record,
                localPreviewData: embed.localData
            )
            try composerSession.configureEmbedActions(
                nodeID: nodeID,
                onOpen: { _ in },
                onRetry: { _ in },
                onRemove: { _ in pendingComposerEmbeds.removeAll { $0.id == embed.id } }
            )
        } catch {
            NativeDiagnostics.error("Welcome composer attachment insertion failed: \(type(of: error))", category: "apple_composer")
            return false
        }
        pendingComposerEmbeds.append(embed)
        anonymousAttachmentPending = false
        return true
    }

    private func removePendingComposerEmbed(_ embed: ComposerPendingEmbed) {
        pendingComposerEmbeds.removeAll { $0.id == embed.id }
        if let nodeID = composerSession.controller.document.nodes.first(where: { $0.contentRef == "embed:\(embed.id)" })?.id {
            try? composerSession.removeEmbed(nodeID: nodeID)
        }
    }

    private func nativePreviewType(for kind: WelcomeComposerPendingKind) -> String {
        switch kind {
        case .file: "docs-doc"
        case .image: "image"
        case .audio: "recording"
        }
    }

    private func makePendingComposerEmbed(
        filename: String,
        kind: WelcomeComposerPendingKind,
        data: Data? = nil,
        duration: TimeInterval? = nil
    ) -> ComposerPendingEmbed {
        let embedId = "welcome-\(UUID().uuidString.lowercased())"
        let embedType: String
        let referenceType: String
        let appId: String
        switch kind {
        case .file:
            embedType = "docs-doc"
            referenceType = "file"
            appId = "docs"
        case .image:
            embedType = "images-image"
            referenceType = "image"
            appId = "images"
        case .audio:
            embedType = "audio-recording"
            referenceType = "audio-recording"
            appId = "audio"
        }

        let size = max(data?.count ?? 0, 1)
        var displayData: [String: AnyCodable] = [
            "app_id": AnyCodable(appId),
            "filename": AnyCodable(filename),
            "title": AnyCodable(filename),
            "type": AnyCodable(referenceType),
            "status": AnyCodable("finished")
        ]
        if let duration {
            displayData["duration"] = AnyCodable(duration)
        }
        let record = EmbedRecord(
            id: embedId,
            type: embedType,
            status: .finished,
            data: .raw(displayData),
            parentEmbedId: nil,
            appId: appId,
            skillId: kind == .audio ? "transcribe" : nil,
            embedIds: nil,
            createdAt: String(Int(Date().timeIntervalSince1970))
        )
        return ComposerPendingEmbed(
            id: embedId,
            type: embedType,
            referenceType: referenceType,
            status: "finished",
            content: nil,
            textPreview: filename,
            record: record,
            localData: data,
            filename: filename,
            size: size,
            piiMappings: []
        )
    }

    private func openLocationOverlay() {
        if isUITestWelcomeLocationPreselected {
            insertSharedLocation(ComposerLocationSelection(
                latitude: 52.52,
                longitude: 13.405,
                name: AppStrings.selectedLocation,
                address: nil,
                placeType: nil,
                isPrecise: true
            ))
            isComposerActivated = true
            isFocused = true
            return
        }

        withAnimation(.easeInOut(duration: 0.2)) {
            composerOverlay = .location
            isComposerActivated = true
            isFocused = false
        }
    }

    private func insertSharedLocation(_ selection: ComposerLocationSelection) {
        let embed = selection.makePendingEmbed()
        let nodeID = "composer:embed:\(UUID().uuidString.lowercased())"
        pendingComposerEmbeds.append(embed)
        do {
            try composerSession.insertPendingEmbed(
                nodeID: nodeID,
                embedType: "maps",
                title: selection.name
            )
            try composerSession.resolveEmbed(
                nodeID: nodeID,
                durableEmbedID: embed.id,
                referenceType: embed.referenceType,
                status: AppleComposerEmbedLifecycleState.finished.rawValue,
                embedRecord: embed.record
            )
            try composerSession.configureEmbedActions(
                nodeID: nodeID,
                onOpen: { _ in },
                onRetry: { _ in },
                onRemove: { _ in pendingComposerEmbeds.removeAll { $0.id == embed.id } }
            )
        } catch {
            pendingComposerEmbeds.removeAll { $0.id == embed.id }
            NativeDiagnostics.error(
                "Welcome composer location insertion failed: \(type(of: error))",
                category: "apple_composer"
            )
        }
        composerOverlay = nil
    }

    private func openSketchOverlay() {
        guard isAuthenticated || isUITestWelcomeSketchEnabled else {
            blockAnonymousAttachment()
            return
        }
        #if os(iOS)
        withAnimation(.easeInOut(duration: 0.2)) {
            composerOverlay = .sketch
            isComposerActivated = true
            isFocused = false
        }
        #else
        ToastManager.shared.show(AppStrings.sketchAction, type: .info)
        #endif
    }

    private func openCameraCapture(shouldFocusAfterCapture: Bool = true) {
        guard isAuthenticated else {
            blockAnonymousAttachment()
            return
        }
        #if os(iOS)
        self.shouldFocusAfterCameraCapture = shouldFocusAfterCapture
        showCameraCapture = true
        #else
        ToastManager.shared.show(AppStrings.takePhoto, type: .info)
        #endif
    }

    private func handleRecordGestureChanged(_ value: DragGesture.Value) {
        guard !recordGestureCancelled else { return }
        startWelcomeRecordingIfNeeded()
    }

    private func startWelcomeRecordingIfNeeded() {
        guard !recordAttemptActive, !composerSession.isDictating, composerOverlay != .recording else { return }
        beginRecordAttempt()
    }

    // Only this new-chat composer owns the allocation. Neither usage rows nor
    // generic realtime sessions may manufacture draft-audio evidence.
    private func welcomeAudioPreallocation(recordingChatID: String) -> BillingUsageDraftAudioRegistry.ConfirmedPreallocation? {
        let draft = composerSearchStore.chat(for: modelDraftID) ?? OfflineStore.shared.loadChat(id: modelDraftID)
        let hasAcceptedUserMessage = (draft?.messagesV ?? 0) > 0
            || composerSearchStore.messages(for: modelDraftID).contains { $0.role == .user }
            || OfflineStore.shared.loadMessages(chatId: modelDraftID).contains { $0.role == .user }
        return .init(draftChatID: modelDraftID, recordingChatID: recordingChatID,
            isNewChatComposer: isAuthenticated && !isIncognito,
            hasAcceptedUserMessage: hasAcceptedUserMessage, teamID: composerSearchTeam.teamID)
    }

    private func prepareWelcomeRealtimeRecording() {
        recordingLiveTranscript = ""
        recordingRealtimeConnecting = false
        composerRecorder.setPCMHandler(nil)
        if ComposerDictationCapture.isFixture {
            composerSession.beginDictation()
            composerSession.updateDictation(ComposerDictationCapture.fixturePartial)
            return
        }
        #if DEBUG
        if isUITestWelcomeSimulatedRecording || isUITestWelcomeGuestLocalRecording { return }
        #endif
        let transcribing = LocalModelStore.shared.recordingTranscriptionPreference != .off
        if transcribing { composerSession.beginDictation() }
        guard transcribing || (isAuthenticated && authManager.state == .authenticated) else { return }
        let session = AudioRecordingRealtimeSession()
        activeRecordingRealtimeSession = session
        let allocation = isAuthenticated ? welcomeAudioPreallocation(recordingChatID: modelDraftID) : nil
        let ownerID = authManager.currentUser?.id
        let markerGeneration = OfflineStore.shared.scopeGeneration
        let markerProfile = ServerProfile.current()
        let markerTeamEpoch = composerSearchTeam.contextEpoch
        session.begin(authManager: authManager, chatID: isAuthenticated ? modelDraftID : nil, beforeRemoteStart: {
            guard allocation != nil else { return }
            try await BillingUsageDraftAudioRegistry.shared.markCaptured(allocation, accountID: ownerID,
                cacheGeneration: markerGeneration, serverProfile: markerProfile, teamEpoch: markerTeamEpoch)
        }) { transcript, isConnecting in
            guard activeRecordingRealtimeSession === session else { return }
            if composerSession.isDictating { composerSession.updateDictation(transcript) }
            else { recordingLiveTranscript = transcript }
            recordingRealtimeConnecting = isConnecting
        }
        composerRecorder.setPCMHandler { [weak session] samples, sampleRate in
            session?.append(samples: samples, sampleRate: sampleRate)
        }
    }

    private func finishWelcomeRealtimeRecording(
        duration: TimeInterval
    ) -> (
        waveform: AudioRecordingWaveform?,
        realtimeResult: AudioRecordingRealtimeResultProvider?,
        realtimeSession: AudioRecordingRealtimeSession?
    ) {
        let waveform = composerRecorder.recordingWaveform(duration: duration)
        composerRecorder.setPCMHandler(nil)
        guard let session = activeRecordingRealtimeSession else { return (waveform, nil, nil) }
        session.finish()
        activeRecordingRealtimeSession = nil
        recordingLiveTranscript = ""
        recordingRealtimeConnecting = false
        let provider: AudioRecordingRealtimeResultProvider = { [session] in
            await session.awaitResult()
        }
        return (waveform, provider, session)
    }

    private func cancelWelcomeRealtimeRecording() {
        dictationFinishTask?.cancel()
        dictationFinishTask = nil
        composerSession.cancelDictation()
        composerRecorder.setPCMHandler(nil)
        guard let session = activeRecordingRealtimeSession else { return }
        activeRecordingRealtimeSession = nil
        recordingLiveTranscript = ""
        recordingRealtimeConnecting = false
        Task { await session.cancel() }
    }

    @discardableResult
    private func enqueueWelcomeRecordingUpload(url: URL, duration: TimeInterval,
                                               retryNodeID: String? = nil,
                                               retryWaveform: AudioRecordingWaveform? = nil,
                                               retryRealtimeResult: AudioRecordingRealtimeResultProvider? = nil) -> Bool {
        guard isAuthenticated, authManager.state == .authenticated else {
            if retryNodeID != nil {
                ToastManager.shared.show(AppStrings.localized("settings.app_settings_memories.authentication_required"), type: .error)
                return false
            }
            cancelWelcomeRealtimeRecording()
            return addGuestRecordingPreview(url: url, duration: duration)
        }
        let context = retryNodeID == nil ? finishWelcomeRealtimeRecording(duration: duration)
            : (waveform: retryWaveform, realtimeResult: retryRealtimeResult, realtimeSession: nil)
        let nodeID = retryNodeID ?? "composer:embed:\(UUID().uuidString.lowercased())"
        let uploadScope = AudioRecordingUploadScope.capture()
        let uploadDraftID = modelDraftID
        let allocation = welcomeAudioPreallocation(recordingChatID: uploadDraftID)
        let markerOwnerID = authManager.currentUser?.id
        let markerProfile = ServerProfile.current()
        let markerTeamEpoch = composerSearchTeam.contextEpoch
        do {
            if retryNodeID != nil {
                guard composerSession.controller.document.nodes.contains(where: { $0.id == nodeID }) else { return false }
                try composerSession.updateEmbed(nodeID: nodeID, status: AppleComposerEmbedLifecycleState.transcribing.rawValue)
            } else {
                try composerSession.appendPendingEmbed(nodeID: nodeID, embedType: "recording",
                    title: AppStrings.audioRecording, localPreviewData: try? Data(contentsOf: url))
            }
            try composerSession.configureEmbedActions(nodeID: nodeID,
                onOpen: { _ in },
                onRetry: { _ in
                    guard uploadScope.isCurrent, modelDraftID == uploadDraftID else { return }
                    enqueueWelcomeRecordingUpload(url: url, duration: duration, retryNodeID: nodeID,
                        retryWaveform: context.waveform, retryRealtimeResult: context.realtimeResult)
                },
                onRemove: { durableID in
                    pendingComposerEmbeds.removeAll { $0.id == durableID }
                    PendingUploadStore.shared.cancelUpload(id: nodeID)
                    welcomeRecordingUploadIDs.removeValue(forKey: nodeID)
                    welcomeRecordingUploadTasks.removeValue(forKey: nodeID)?.cancel()
                    isRecordingUploadPending = !welcomeRecordingUploadTasks.isEmpty
                    cleanupWelcomeRecordingTemporaryFile(expectedURL: url)
                })
        } catch {
            try? FileManager.default.removeItem(at: url)
            NativeDiagnostics.error("Welcome recording insertion failed: \(type(of: error))", category: "apple_composer")
            showRecordHint(duration: 0)
            return false
        }
        NativeDiagnostics.event(
            "recording_pending_embed_inserted",
            category: "apple_composer",
            counts: ["duration_ms": duration.isFinite ? Int(max(0, min(duration, 3_600)) * 1_000) : 0]
        )

        let uploadID = UUID()
        recordingUploadID = uploadID
        welcomeRecordingUploadIDs[nodeID] = uploadID
        welcomeRecordingTemporaryFiles[nodeID] = url
        recordingTemporaryURL = url
        isRecordingUploadPending = true
        isComposerActivated = true
        context.realtimeSession?.observeRawTranscript { transcript in
            guard welcomeRecordingUploadIDs[nodeID] == uploadID, uploadScope.isCurrent, modelDraftID == uploadDraftID,
                  composerSession.controller.document.nodes.contains(where: { $0.id == nodeID }) else { return }
            try? composerSession.updateEmbed(
                nodeID: nodeID,
                status: AppleComposerEmbedLifecycleState.correcting.rawValue
            )
            try? composerSession.updatePendingEmbedTitle(nodeID: nodeID, title: transcript)
        }
        let task = Task { @MainActor in
            do {
                try await BillingUsageDraftAudioRegistry.shared.markCaptured(allocation, accountID: markerOwnerID,
                    cacheGeneration: uploadScope.accountGeneration, serverProfile: markerProfile, teamEpoch: markerTeamEpoch)
            } catch {
                if welcomeRecordingUploadIDs[nodeID] == uploadID, uploadScope.isCurrent, modelDraftID == uploadDraftID {
                    welcomeRecordingUploadIDs.removeValue(forKey: nodeID)
                    welcomeRecordingUploadTasks.removeValue(forKey: nodeID)
                    isRecordingUploadPending = !welcomeRecordingUploadTasks.isEmpty
                    try? composerSession.updateEmbed(nodeID: nodeID, status: AppleComposerEmbedLifecycleState.error.rawValue)
                }
                return
            }
            let embed = await AudioRecordingUploadService.prepare(
                url: url,
                duration: duration,
                chatId: uploadDraftID,
                waveform: context.waveform,
                realtimeResult: context.realtimeResult,
                localTranscription: context.realtimeSession?.usesLocalTranscription == true,
                trackingId: nodeID
            )
            guard welcomeRecordingUploadIDs[nodeID] == uploadID, uploadScope.isCurrent, modelDraftID == uploadDraftID, !Task.isCancelled else {
                if let embed { pendingComposerEmbeds.removeAll { $0.id == embed.id } }
                if welcomeRecordingUploadIDs[nodeID] == uploadID {
                    welcomeRecordingUploadIDs.removeValue(forKey: nodeID)
                    welcomeRecordingUploadTasks.removeValue(forKey: nodeID)
                    isRecordingUploadPending = !welcomeRecordingUploadTasks.isEmpty
                    cleanupWelcomeRecordingTemporaryFile(expectedURL: url)
                }
                return
            }
            welcomeRecordingUploadIDs.removeValue(forKey: nodeID)
            welcomeRecordingUploadTasks.removeValue(forKey: nodeID)
            isRecordingUploadPending = !welcomeRecordingUploadTasks.isEmpty
            if recordingUploadID == uploadID { recordingUploadID = nil; recordingUploadTask = nil }
            guard let embed else {
                NativeDiagnostics.event("recording_upload_failed", category: "apple_composer", level: .warning)
                try? composerSession.updateEmbed(nodeID: nodeID, status: AppleComposerEmbedLifecycleState.error.rawValue)
                // Keep the local playable attachment and its retry/remove actions.
                // Failure does not dispatch the user's queued send.
                isComposerActivated = true
                return
            }
            try? composerSession.updatePendingEmbedTitle(
                nodeID: nodeID,
                title: embed.textPreview.flatMap { $0.isEmpty ? nil : $0 } ?? AppStrings.audioRecording
            )
            pendingComposerEmbeds.removeAll { $0.id == embed.id }
            pendingComposerEmbeds.append(embed)
            do {
                try composerSession.resolveEmbed(
                    nodeID: nodeID,
                    durableEmbedID: embed.id,
                    referenceType: embed.referenceType,
                    status: embed.status,
                    embedRecord: embed.record,
                    localPreviewData: embed.localData
                )
                try composerSession.configureEmbedActions(
                    nodeID: nodeID,
                    onOpen: { _ in },
                    onRetry: { _ in },
                    onRemove: { _ in pendingComposerEmbeds.removeAll { $0.id == embed.id } }
                )
                NativeDiagnostics.event(
                    "recording_embed_resolved",
                    category: "apple_composer",
                    flags: ["has_local_audio": embed.localData != nil]
                )
                // A completed recording is a durable composer atom. Persist its
                // markdown and encrypted companion snapshot atomically; the
                // normal typing debounce can be cancelled by an immediate close.
                draftSaveTask?.cancel()
                let draftID = modelDraftID
                let revision = composerSession.revision
                let markdown = composerSession.canonicalMarkdown
                try await saveNewChatDraft(
                    markdown: markdown,
                    revision: revision
                )
                cleanupWelcomeRecordingTemporaryFile(expectedURL: url)
                adoptPersistedNewChatDraftIfCurrent(
                    draftID: draftID, revision: revision, markdown: markdown, wasFocused: isFocused
                )
            } catch {
                if composerSession.controller.document.nodes.first(where: { $0.id == nodeID })?.contentRef == nil {
                    pendingComposerEmbeds.removeAll { $0.id == embed.id }
                    try? composerSession.updateEmbed(nodeID: nodeID, status: AppleComposerEmbedLifecycleState.error.rawValue)
                }
                // A draft persistence error must retain an already resolved recording.
                isComposerActivated = true
                NativeDiagnostics.error(
                    "Welcome recording resolution failed: \(type(of: error))",
                    category: "apple_composer"
                )
                showRecordHint(duration: 0)
            }
        }
        welcomeRecordingUploadTasks[nodeID] = task
        recordingUploadTask = task
        return true
    }

    @discardableResult
    private func addGuestRecordingPreview(url: URL, duration: TimeInterval) -> Bool {
        defer { try? FileManager.default.removeItem(at: url) }
        guard let data = try? Data(contentsOf: url), !data.isEmpty else {
            showRecordHint(duration: 0)
            return false
        }
        let nodeID = "composer:embed:\(UUID().uuidString.lowercased())"
        do {
            try composerSession.appendPendingEmbed(
                nodeID: nodeID,
                embedType: "recording",
                title: url.lastPathComponent,
                localPreviewData: data
            )
            try composerSession.updateEmbed(
                nodeID: nodeID,
                status: AppleComposerEmbedLifecycleState.finished.rawValue
            )
            try composerSession.configureEmbedActions(
                nodeID: nodeID,
                onOpen: { _ in },
                onRetry: { _ in },
                onRemove: { _ in guestRecordingNodeIDs.remove(nodeID) }
            )
            guestRecordingNodeIDs.insert(nodeID)
            anonymousAttachmentPending = true
            isComposerActivated = true
            return true
        } catch {
            try? composerSession.removeEmbed(nodeID: nodeID)
            showRecordHint(duration: 0)
            return false
        }
    }

    private func beginRecordAttempt(startedFromKeyboard: Bool = false) {
        dismissWelcomeKeyboardForRecording()
        recordGestureCancelled = false
        recordStartedFromKeyboard = startedFromKeyboard
        recordAttemptActive = true
        recordDragOffsetX = 0
        recordStartTask?.cancel()

        if micPermissionState == .denied { micPermissionState = composerRecorder.microphonePermission }
        if micPermissionState == .denied {
            restoreCompactComposerAfterRecordRequestIfNeeded()
            showRecordHint(duration: 0)
            return
        }

        if micPermissionState == .unknown {
            Task { @MainActor in
                let granted = await composerRecorder.requestPermission()
                micPermissionState = granted ? .granted : composerRecorder.microphonePermission
                if granted && (recordAttemptActive || startedFromKeyboard) {
                    beginRecordAttempt(startedFromKeyboard: startedFromKeyboard)
                } else {
                    recordAttemptActive = false
                    recordStartedFromKeyboard = false
                    restoreCompactComposerAfterRecordRequestIfNeeded()
                    showRecordHint(duration: granted ? 2500 : 0)
                }
            }
            return
        }

        prepareWelcomeRealtimeRecording()
        composerRecorder.startRecording()
        guard composerRecorder.error == nil else {
            cancelWelcomeRealtimeRecording()
            micPermissionState = composerRecorder.microphonePermission
            recordAttemptActive = false
            recordStartedFromKeyboard = false
            restoreCompactComposerAfterRecordRequestIfNeeded()
            showRecordHint(duration: 0)
            return
        }
        withAnimation(.easeInOut(duration: 0.15)) {
            composerOverlay = .recording
            isComposerActivated = true
            isFocused = false
        }
        dismissWelcomeKeyboardForRecording(afterCurrentGesture: true)
    }

    private func restoreWelcomeEditorAfterRecording(inserted: Bool) {
        recordingKeyboardDismissalGeneration += 1
        guard inserted else { return }
        isComposerExpanded = false
        isComposerActivated = true
        isFocused = true
    }

    private func dismissWelcomeKeyboardForRecording(afterCurrentGesture: Bool = false) {
        recordingKeyboardDismissalGeneration += 1
        let generation = recordingKeyboardDismissalGeneration
        isFocused = false
        #if os(iOS)
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil,
            from: nil,
            for: nil
        )
        #endif
        guard afterCurrentGesture else { return }
        Task { @MainActor in
            await Task.yield()
            guard generation == recordingKeyboardDismissalGeneration, !isFocused else { return }
            isFocused = false
            #if os(iOS)
            UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder),
                to: nil,
                from: nil,
                for: nil
            )
            #endif
        }
    }

    private func completeWelcomeCapture(url: URL, send: Bool = false) {
        composerOverlay = nil
        recordAttemptActive = false
        recordGestureCancelled = false
        recordStartedFromKeyboard = false
        collapseComposerAfterRecordingCancel = false
        recordDragOffsetX = 0
        if composerSession.isDictating {
            composerRecorder.setPCMHandler(nil)
            let realtime = activeRecordingRealtimeSession
            activeRecordingRealtimeSession = nil
            let scope = AudioRecordingUploadScope.capture()
            let draft = modelDraftID
            let teamEpoch = composerSearchTeam.contextEpoch
            dictationFinishTask = ComposerDictationCapture.finish(url: url, realtime: realtime,
                editor: composerSession, isCurrent: {
                    scope.isCurrent && draft == modelDraftID && teamEpoch == composerSearchTeam.contextEpoch
                }) { inserted, readyToSend in
                dictationFinishTask = nil
                if readyToSend && send { createChatWith(message: messageText) }
                else { restoreWelcomeEditorAfterRecording(inserted: inserted) }
            }
            return
        }
        let duration = max(composerRecorder.duration, 1)
        let inserted: Bool
        if isUITestWelcomeSimulatedRecording && !isUITestWelcomeGuestLocalRecording {
            cancelWelcomeRealtimeRecording()
            inserted = addPendingComposerEmbed(filename: url.lastPathComponent, kind: .audio,
                duration: duration, appendAtEnd: true)
        } else {
            inserted = enqueueWelcomeRecordingUpload(url: url, duration: duration)
        }
        restoreWelcomeEditorAfterRecording(inserted: inserted)
    }

    private func finishRecordAttempt() {
        recordStartTask?.cancel()
        recordStartTask = nil

        if recordGestureCancelled {
            recordGestureCancelled = false
            return
        }

        if composerOverlay == .recording {
            if let url = composerRecorder.stopRecording() {
                completeWelcomeCapture(url: url)
            } else {
                cancelWelcomeRecording()
                showRecordHint(duration: 0)
            }
            return
        }

        if recordAttemptActive && micPermissionState == .granted {
            showRecordHint()
        }
        recordAttemptActive = false
        recordGestureCancelled = false
        recordStartedFromKeyboard = false
        recordDragOffsetX = 0
        dismissWelcomeKeyboardForRecording(afterCurrentGesture: true)
    }

    private func cancelWelcomeRecording(markGestureCancelled: Bool = false) {
        recordStartTask?.cancel()
        recordStartTask = nil
        composerRecorder.cancelRecording()
        cancelWelcomeRealtimeRecording()
        composerOverlay = nil
        recordAttemptActive = false
        recordGestureCancelled = markGestureCancelled
        recordStartedFromKeyboard = false
        recordDragOffsetX = 0
        restoreCompactComposerAfterRecordRequestIfNeeded()
        dismissWelcomeKeyboardForRecording(afterCurrentGesture: true)
    }

    private func restoreCompactComposerAfterRecordRequestIfNeeded() {
        guard collapseComposerAfterRecordingCancel else { return }
        collapseComposerAfterRecordingCancel = false
        isComposerActivated = false
        isComposerExpanded = false
        isFocused = false
    }

    private func showRecordHint(duration: Int = 2500) {
        recordHintVisible = true
        recordHintTask?.cancel()
        guard duration > 0 else { return }
        recordHintTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(duration))
            guard !Task.isCancelled else { return }
            recordHintVisible = false
        }
    }

    private var isUITestWelcomeSimulatedRecording: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-simulated-recording")
        #else
        false
        #endif
    }

    private var isUITestWelcomeGuestLocalRecording: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-guest-local-recording")
        #else
        false
        #endif
    }

    private var isUITestWelcomeKeyboardRecordingOverlayForced: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-force-keyboard-recording-overlay")
        #else
        false
        #endif
    }

    private var isUITestWelcomeLocationPreselected: Bool {
        ProcessInfo.processInfo.arguments.contains("--ui-test-location-preselected") ||
        ProcessInfo.processInfo.environment["UI_TEST_LOCATION_PRESELECTED"] == "1"
    }

    private var isUITestWelcomeSketchEnabled: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-sketch-enabled")
        #else
        false
        #endif
    }

    private func applyWelcomeComposerUITestFlagsIfNeeded() {
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--ui-test-welcome-mic-granted") {
            micPermissionState = .granted
        }
        if arguments.contains("--ui-test-welcome-record-hint") {
            showRecordHint(duration: 0)
        }
        if arguments.contains("--ui-test-welcome-restored-recording") {
            composerSession.replaceMarkdown(
                "```json\n{\"type\":\"audio-recording\",\"embed_id\":\"ui-test-recording\"}\n```"
            )
            isComposerActivated = true
        }
        if arguments.contains("--ui-test-welcome-seed-suggestions") {
            suggestions = Self.defaultSuggestions(selected: effectiveInterestTagIds)
        }
        if arguments.contains("--ui-test-welcome-seed-pending-content"), pendingComposerEmbeds.isEmpty {
            addPendingComposerEmbed(filename: "welcome-file.pdf", kind: .file)
            addPendingComposerEmbed(
                filename: "welcome-sketch.png",
                kind: .image,
                data: Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            )
            addPendingComposerEmbed(filename: "welcome-recording.m4a", kind: .audio, duration: 1)
            isComposerActivated = true
            isFocused = true
        }
        if arguments.contains("--ui-test-photo-quick-action-result"), pendingComposerEmbeds.isEmpty {
            addPendingComposerEmbed(
                filename: "quick-action-photo.png",
                kind: .image,
                data: Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            )
            isGuestInterestSelectionActive = false
            isComposerActivated = true
            isFocused = false
        }
        if arguments.contains("--ui-test-welcome-draft-attachments"),
           arguments.contains("--ui-test-window-drafts"), pendingComposerEmbeds.isEmpty {
            addPendingComposerEmbed(filename: "synthetic-image.png", kind: .image,
                data: Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
            addPendingComposerEmbed(filename: "synthetic-audio.m4a", kind: .audio, duration: 5)
            isComposerActivated = true
            isFocused = true
        }
        if arguments.contains("--ui-test-welcome-long-image-filename"), pendingComposerEmbeds.isEmpty {
            addPendingComposerEmbed(
                filename: "Screenshot 2026-09-24 at 11.16.43 in OpenMates.jpg",
                kind: .image,
                data: Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            )
            isGuestInterestSelectionActive = false
            isComposerActivated = true
            isFocused = true
        }
        if arguments.contains("--ui-test-welcome-seed-finished-audio"), pendingComposerEmbeds.isEmpty {
            addPendingComposerEmbed(filename: "welcome-recording.m4a", kind: .audio, duration: 5)
            isComposerActivated = true
            isFocused = true
        }
        if isUITestWelcomeKeyboardRecordingOverlayForced {
            micPermissionState = .granted
            recordAttemptActive = true
            recordStartedFromKeyboard = true
            composerOverlay = .recording
            isComposerActivated = true
            isFocused = false
        }
        #endif
    }

    private func handleKeyboardRecordEscape() -> KeyPress.Result {
        guard recordStartedFromKeyboard else { return .ignored }
        cancelWelcomeRecording()
        return .handled
    }

    private func handleKeyboardRecordShortcut(_ press: KeyPress) -> KeyPress.Result {
        guard press.modifiers == [.command, .shift] || press.modifiers == [.control, .shift] else { return .ignored }
        guard recordStartedFromKeyboard else {
            beginRecordAttempt(startedFromKeyboard: true)
            return .handled
        }
        finishRecordAttempt()
        return .handled
    }

    private func handleKeyboardRecordEnter(_ press: KeyPress) -> KeyPress.Result {
        guard press.modifiers.isEmpty, recordStartedFromKeyboard else { return .ignored }
        finishRecordAttempt()
        return .handled
    }

    private func dismissWelcomeComposer() {
        let markdown = composerSession.canonicalMarkdown
        let hasDraftContent = !markdown
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !pendingComposerEmbeds.isEmpty
            || composerSession.controller.document.nodes.contains { $0.kind == "embed" }
        if hasDraftContent {
            let draftID = modelDraftID
            let revision = composerSession.revision
            Task { @MainActor in
                guard await flushNewChatDraft() else { return }
                guard modelDraftID == draftID, composerSession.revision == revision else { return }
                completeWelcomeComposerDismissal(clearDraftContent: false)
                adoptPersistedNewChatDraftIfCurrent(
                    draftID: draftID, revision: revision, markdown: markdown, wasFocused: false
                )
            }
            return
        }
        completeWelcomeComposerDismissal(clearDraftContent: true)
    }

    private func completeWelcomeComposerDismissal(clearDraftContent: Bool) {
        recordStartTask?.cancel()
        recordStartTask = nil
        recordHintTask?.cancel()
        recordHintTask = nil
        if composerOverlay == .recording {
            composerRecorder.cancelRecording()
            cancelWelcomeRealtimeRecording()
            recordAttemptActive = false
            recordGestureCancelled = false
            recordDragOffsetX = 0
        }
        recordHintVisible = false
        recordStartedFromKeyboard = false
        isComposerActivated = false
        isFocused = false
        isComposerExpanded = false
        anonymousAttachmentPending = false
        recordingUploadID = nil
        recordingUploadTask?.cancel()
        recordingUploadTask = nil
        cleanupWelcomeRecordingTemporaryFile()
        if clearDraftContent {
            for nodeID in guestRecordingNodeIDs {
                try? composerSession.removeEmbed(nodeID: nodeID)
            }
            guestRecordingNodeIDs.removeAll()
            pendingComposerEmbeds = []
        }
        isRecordingUploadPending = false
        showAttachmentMenu = false
        composerOverlay = nil
    }

    private func cleanupWelcomeRecordingTemporaryFile(expectedURL: URL? = nil) {
        if let expectedURL {
            for (id, url) in welcomeRecordingTemporaryFiles where url == expectedURL {
                welcomeRecordingTemporaryFiles.removeValue(forKey: id)
            }
            if recordingTemporaryURL == expectedURL { recordingTemporaryURL = nil }
            try? FileManager.default.removeItem(at: expectedURL)
            return
        }
        for task in welcomeRecordingUploadTasks.values { task.cancel() }
        welcomeRecordingUploadTasks.removeAll()
        welcomeRecordingUploadIDs.removeAll()
        let files = Set(welcomeRecordingTemporaryFiles.values).union(recordingTemporaryURL.map { [$0] } ?? [])
        welcomeRecordingTemporaryFiles.removeAll()
        recordingTemporaryURL = nil
        for url in files { try? FileManager.default.removeItem(at: url) }
    }

    private func welcomeComposerOverlayView() -> AnyView? {
        guard let composerOverlay else { return nil }
        switch composerOverlay {
        case .location:
            return AnyView(
                ComposerLocationOverlay(
                    isFullscreen: $isComposerExpanded,
                    onShare: insertSharedLocation,
                    onCancel: { self.composerOverlay = nil }
                )
            )
        case .sketch:
            #if os(iOS)
            return AnyView(
                SketchComposerOverlay(
                    isFullscreen: $isComposerExpanded,
                    onSave: { data, filename in
                        self.composerOverlay = nil
                        handleAttachmentSelection(data: data, filename: filename, kind: .image)
                    },
                    onCancel: { self.composerOverlay = nil }
                )
            )
            #else
            return nil
            #endif
        case .recording:
            return AnyView(
                ComposerRecordingOverlay(
                    recorder: composerRecorder,
                    dragOffsetX: recordDragOffsetX,
                    startedFromKeyboard: recordStartedFromKeyboard,
                    liveTranscript: recordingLiveTranscript,
                    isRealtimeConnecting: recordingRealtimeConnecting,
                    compact: true,
                    onStop: { completeWelcomeCapture(url: $0) },
                    onSend: composerSession.isDictating ? { completeWelcomeCapture(url: $0, send: true) } : nil,
                    onCancel: { cancelWelcomeRecording() },
                    onFailure: {
                        cancelWelcomeRecording()
                        showRecordHint(duration: 0)
                    }
                )
            )
        }
    }

    private func welcomeHeader(containerSize: CGSize) -> some View {
        let backgroundIconSize = max(76, min(128, containerSize.width * 0.11))

        return VStack(spacing: .spacing3) {
            // Web start-screen heading: "Hey <name>!" signed in, "Hey there!" for guests.
            Text(isAuthenticated ? AppStrings.welcomeHeyUser(displayName) : AppStrings.welcomeHeyGuest)
                .font(.custom("Lexend Deca", size: 30).weight(.semibold))
                .foregroundStyle(Color.fontPrimary)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .accessibilityIdentifier("chat-welcome-heading")

            // Web ActiveChatsHeading: while chats run, "You have N chats active:" (plain text)
            // replaces the subtitle; the running chats are the first cards of the row.
            if isAuthenticated && activeChatCount > 0 {
                Text(AppStrings.startRowActiveTitle(count: activeChatCount))
                    .font(.custom("Lexend Deca", size: 16).weight(.semibold))
                    .foregroundStyle(Color.fontSecondary)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .transition(.opacity)
                    .accessibilityIdentifier("active-chats-heading")
            } else {
            Text(subtitle)
                .font(.custom("Lexend Deca", size: 16).weight(.semibold))
                .fontWeight(.semibold)
                .foregroundStyle(Color.fontSecondary)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .accessibilityIdentifier(isAuthenticated ? "welcome-workspace-subtitle" : "guest-interest-prompt")
            }
        }
        .animation(gridReduceMotion ? nil : .easeInOut(duration: 0.3), value: activeChatCount > 0)
        .background {
            Icon("chat", size: backgroundIconSize)
                .foregroundStyle(Color.grey30)
                .offset(y: -2)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, .spacing6)
    }

    private func welcomeCardsCarousel(containerSize: CGSize) -> some View {
        let shown = shownChatCards
        return WelcomeContinuationCarousel(cards: shown, overflowCount: overflowCount(shown: shown),
            containerSize: containerSize, onOpenChat: openWelcomeContinuationCard, onShowChatActions: onShowChatActions,
            embedRecords: welcomeContinueEmbedRecords, inspirations: rowInspirations,
            onOpenInspiration: { createChatWith(message: $0.text) }, actions: rowActions)
            .task(id: "startRowHistory|\(startRowNeedsMoreHistory)|\(chats.count)") {
                // Fill the start row to its web size of 10 from the core's next metadata page.
                guard startRowNeedsMoreHistory else { return }
                _ = await CoreChatList.shared.loadMoreMetadata()
            }
        #if DEBUG
            .overlay { continuationDiagnosticsProbe }
        #endif
    }

    #if DEBUG
    /// UI-test-only counts explaining which start-row candidates were dropped
    /// (device report: "Continue" showed 2 cards). Counts only, never titles or ids.
    @ViewBuilder private var continuationDiagnosticsProbe: some View {
        if ProcessInfo.processInfo.arguments.contains("--ui-test-read-only-performance") {
            Color.clear.frame(width: 1, height: 1)
                .accessibilityElement()
                .accessibilityIdentifier("welcome-continuation-diagnostics")
                // The label, not the value: macOS exposes no value for this element.
                .accessibilityLabel(continuationDiagnostics)
        }
    }

    private var continuationDiagnostics: String {
        let scoped = chats.filter { $0.teamId == composerSearchTeam.teamID }
        let preview: (String) -> String? = { welcomeDraftService.displayDraftPreviews[$0] }
        let eligible = scoped.filter { WelcomeScreenState.isContinuationEligible($0, draftPreview: preview($0.id)) }
        let cut = WelcomeScreenState.recentChats(from: scoped, excluding: resumeChat?.id, activeChatId: activeChatID,
                                                 draftPreview: preview)
        let notReady = cut.filter { !WelcomeScreenState.isContinuationPreviewReady($0, draftPreview: preview($0.id)) }
        func count(_ rows: [Chat], _ test: (Chat) -> Bool) -> Int { rows.filter(test).count }
        return [
            "chats=\(chats.count)", "scoped=\(scoped.count)", "eligible=\(eligible.count)", "cut=\(cut.count)",
            "notReady=\(notReady.count)", "resume=\(resumeChat == nil ? 0 : 1)", "cards=\(shownChatCards.count)",
            "nrNoMessagesV=\(count(notReady) { ($0.messagesV ?? 0) == 0 })",
            "nrNoLastVisible=\(count(notReady) { $0.lastVisibleMessageId == nil })",
            "nrUntitled=\(count(notReady) { ($0.title ?? "").trimmingCharacters(in: .whitespaces).isEmpty || $0.title?.lowercased() == "untitled chat" })",
            "nrEncryptedTitle=\(count(notReady) { $0.encryptedTitle?.isEmpty == false })",
            "nrDraft=\(count(notReady) { $0.hasNonEmptyDraft == true })",
            "eligibleNoMessagesV=\(count(eligible) { ($0.messagesV ?? 0) == 0 })",
            "eligibleUntitled=\(count(eligible) { ($0.title ?? "").isEmpty || $0.title?.lowercased() == "untitled chat" })",
        ].joined(separator: " ")
    }
    #endif

    private var startScreenSuggestionTexts: [String] {
        StartScreenSuggestions.visibleTexts(from: rankedSuggestions(suggestions).map(\.text))
    }

    /// Web TASK-1321/AJV2Q: up to three prompts directly above the composer; tapping fills it.
    @ViewBuilder private var startScreenSuggestionRows: some View {
        let texts = startScreenSuggestionTexts
        if !texts.isEmpty {
            FollowUpSuggestions(suggestions: texts, singleLine: true, alignStart: true,
                maxVisible: StartScreenSuggestions.maxVisible,
                containerIdentifier: "start-screen-suggestions",
                rowIdentifierPrefix: "start-screen-suggestion-") { text in
                    messageText = text
                    isFocused = true
                }
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
        }
    }

    /// Today's unopened video/article inspirations that belong in the start-screen row.
    private var rowInspirations: [DailyInspirationData] { StartScreenRow.chatRowInspirations(welcomeInspirations) }

    /// Browse actions tile (last row item): Show all, Search; guests: Select interests, Show all.
    private var rowActions: [StartRowAction] {
        var actions: [StartRowAction] = []
        if !isAuthenticated {
            actions.append(.init(title: AppStrings.interestsSelect, icon: "heart",
                identifier: "guest-interest-select-interests") { isGuestInterestSelectionActive = true })
        }
        actions.append(.init(title: AppStrings.welcomeShowAllChats, icon: "message-square",
            identifier: isAuthenticated ? "welcome-show-all-chats" : "guest-show-all-examples", action: showAllChatGrid))
        if isAuthenticated {
            actions.append(.init(title: AppStrings.search, icon: "search", identifier: "welcome-search-chats", action: onSearchChats))
        }
        return actions
    }

    private var welcomeContinueEmbedRecords: [String: EmbedRecord] {
        guard isAuthenticated else { return [:] }
        return chats.reduce(into: [:]) { records, chat in
            for embed in composerSearchStore.embeds(for: chat.id) { records[embed.id] = embed }
        }
    }

    private func openWelcomeContinuationCard(_ id: String) {
        if let memory = shownChatCards.first(where: { $0.id == id })?.savedMemory,
           let embedID = memory.fields["embed_id"]?.string,
           let record = welcomeContinueEmbedRecords[embedID] ?? WelcomeContinuePolicy.savedRecord(memory) {
            composerSearchPreviewRecords = welcomeContinueEmbedRecords
            composerSearchPreviewRecords[record.id] = record
            composerSearchPreview = record
        } else { openWelcomeCard(id) }
    }

    private var suggestionsCarousel: some View {
        GeometryReader { proxy in
            let cardWidth: CGFloat = proxy.size.width <= 730 ? 210 : 300
            let sideInset = max((proxy.size.width - cardWidth) / 2, proxy.size.width <= 730 ? 15 : 48)

            VStack(alignment: .leading, spacing: .spacing3) {
                Text(suggestionsNoMatch ? AppStrings.composerSuggestionsNoMatch : AppStrings.suggestionsHeader)
                    .font(proxy.size.width <= 730 ? .omSmall : .omP)
                    .foregroundStyle(Color.grey60)
                    .tracking(0.5)
                    .opacity(0.9)
                    .padding(.leading, sideInset)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: proxy.size.width <= 730 ? .spacing5 : .spacing6) {
                        ForEach(composerSearch.embeds) { result in
                            ComposerSearchResultCard(title: result.title,
                                subtitle: result.subtitle,
                                icon: AppIconView.iconName(forAppId: result.appID), appID: result.appID,
                                width: cardWidth, identifier: "recent-embed-search-result") {
                                    insertComposerSearchEmbed(result)
                                }
                        }
                        if !composerSearch.embeds.isEmpty && !composerSearch.chats.isEmpty { composerSearchDivider }
                        ForEach(composerSearch.chats) { chat in
                            ComposerSearchResultCard(title: chat.displayTitle, subtitle: composerSearchDate(chat),
                                icon: chat.icon ?? CategoryMapping.iconName(for: chat.category ?? "general_knowledge"),
                                appID: chat.category ?? "general_knowledge", width: cardWidth,
                                identifier: "chat-search-result") { openComposerSearchChat(chat.id) }
                        }
                        if composerSearch.hasResults && !filteredSuggestions.isEmpty { composerSearchDivider }
                        ForEach(filteredSuggestions) { suggestion in
                            SuggestionChip(suggestion: suggestion, width: cardWidth) {
                                hiddenSuggestionIds.insert(suggestion.id)
                                messageText = suggestion.parsedBody
                                isFocused = true
                            }
                        }
                    }
                    .padding(.leading, sideInset)
                    .padding(.trailing, proxy.size.width <= 730 ? 15 : 48)
                    .padding(.top, .spacing2)
                    .padding(.bottom, proxy.size.width <= 730 ? 8 : 14)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("composer-search-results-carousel")
            }
            .frame(maxHeight: .infinity, alignment: .bottom)
            .mask(
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0),
                        .init(color: .black, location: proxy.size.width <= 730 ? 0.05 : 0.035),
                        .init(color: .black, location: proxy.size.width <= 730 ? 0.95 : 0.965),
                        .init(color: .clear, location: 1)
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
        }
        .frame(height: 106)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("new-chat-suggestions")
    }

    private func guestLandingCarousel(containerSize: CGSize) -> some View {
        let story = activeLandingStory
        let bannerHeight = Self.guestLandingBannerHeight(for: containerSize, story: story)
        return ZStack(alignment: .bottom) {
            GuestLandingStoryCard(
                story: story,
                introRequest: story.kind == .intro ? activeLandingIntroRequest : nil,
                introRequests: Self.landingIntroRequests,
                height: bannerHeight,
                onSignup: onOpenAuth
            )
            .frame(maxWidth: .infinity)

            if story.kind != .signup {
                DailyInspirationCarouselProgressBar(
                    restartToken: landingProgressRestartToken,
                    duration: Self.landingAutoRotationInterval,
                    onComplete: showNextLandingStory
                )
            }

            HStack {
                if landingStoryIndex > 0 {
                    carouselArrow(label: AppStrings.previousInspiration, identifier: "daily-inspiration-previous", height: bannerHeight) {
                        showPreviousLandingStory()
                    }
                }
                Spacer()
                if landingStoryIndex < Self.guestLandingStories.count - 1 {
                    carouselArrow(label: AppStrings.nextInspiration, identifier: "daily-inspiration-next", height: bannerHeight) {
                        showNextLandingStory()
                    }
                    .scaleEffect(x: -1, y: 1)
                }
            }
            .padding(.horizontal, .spacing2)
        }
        .frame(maxWidth: .infinity)
        .frame(height: bannerHeight)
        .contentShape(.interaction, Rectangle())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("daily-inspiration-banner")
        .task(id: story.id) {
            guard story.kind == .intro else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.landingIntroRequestRotationInterval))
                guard !Task.isCancelled else { return }
                landingIntroRequestIndex = (landingIntroRequestIndex + 1) % Self.landingIntroRequests.count
            }
        }
    }

    private static func guestLandingBannerHeight(for size: CGSize, story: GuestLandingStory) -> CGFloat {
        if story.kind == .intro {
            return size.width <= 730 ? min(max(380, size.height - 210), 620) : min(max(420, size.height * 0.68), 650)
        }
        if size.width <= 730 { return 260 }
        return max(290, min(360, size.height * 0.42))
    }

    private func showPreviousLandingStory() {
        guard landingStoryIndex > 0 else { return }
        landingStoryIndex -= 1
        landingIntroRequestIndex = 0
        restartLandingProgress()
    }

    private func showNextLandingStory() {
        guard landingStoryIndex < Self.guestLandingStories.count - 1 else { return }
        landingStoryIndex += 1
        landingIntroRequestIndex = 0
        restartLandingProgress()
    }

    private func restartLandingProgress() {
        landingProgressRestartToken += 1
    }

    private static func inspirationBannerHeight(for size: CGSize, isSettingsOpen: Bool) -> CGFloat {
        MainAppLayoutParity.inspirationHeight(for: size, isSettingsOpen: isSettingsOpen)
    }

    private func showPreviousInspiration() {
        guard welcomeInspirations.count > 1 else { return }
        inspirationIndex = (inspirationIndex - 1 + welcomeInspirations.count) % welcomeInspirations.count
        restartInspirationProgress()
    }

    private func showNextInspiration() {
        guard welcomeInspirations.count > 1 else { return }
        inspirationIndex = (inspirationIndex + 1) % welcomeInspirations.count
        restartInspirationProgress()
    }

    private func restartInspirationProgress() {
        inspirationProgressRestartToken += 1
    }

    private func carouselArrow(label: String, identifier: String, height: CGFloat, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Icon("back", size: 22)
                .foregroundStyle(.white.opacity(0.85))
                .frame(width: 40, height: height)
                .background(.white.opacity(0.001))
        }
        .buttonStyle(OMInspirationNavigationButtonStyle())
        .help(Text(label))
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }

    private func sendViewedEvent(for inspiration: DailyInspirationBanner.DailyInspiration) {
        guard let inspirationId = inspiration.inspirationId, !viewedInspirationIds.contains(inspirationId) else { return }
        viewedInspirationIds.insert(inspirationId)
        onInspirationViewed(inspirationId)
    }

    private func openComposerSearchChat(_ chatID: String) {
        let draftID = modelDraftID
        draftSaveTask?.cancel()
        composerSearch.cancel()
        suppressNextDraftSave = true
        composerSession.replaceMarkdown("")
        pendingComposerEmbeds = []
        isFocused = false
        Task { @MainActor in
            try? await DraftService.shared.clearDraft(chatId: draftID)
            onOpenChat(chatID)
        }
    }

    private func scheduleComposerSearch(storeChanged: Bool = false) {
        guard isComposerActive, composerOverlay == nil, !anonymousAttachmentPending else {
            composerSearch.cancel()
            return
        }
        composerSearch.schedule(text: ComposerPIIDecorations.visibleText(document: composerSession.controller.document),
            store: composerSearchStore, authenticated: isAuthenticated,
            accountID: currentUser?.id, prepareMetadata: prepareComposerSearchMetadata, storeChanged: storeChanged)
    }

    private var suggestionsNoMatch: Bool {
        !composerSearch.query.isEmpty && !composerSearch.hasResults &&
            !suggestions.contains { $0.parsedBody.localizedCaseInsensitiveContains(composerSearch.query) ||
                $0.resolvedAppId.localizedCaseInsensitiveContains(composerSearch.query) }
    }

    private var composerSearchDivider: some View {
        Color.grey30.opacity(0.4).frame(width: 1, height: 40)
    }

    private func composerSearchDate(_ chat: Chat) -> String? { ComposerSearchSuggestionsHost.dateLabel(chat) }

    private func insertComposerSearchEmbed(_ result: ComposerEmbedSearchResult) {
        let nodeID = "composer:search:\(UUID().uuidString.lowercased())"
        do {
            try result.insert(into: composerSession, nodeID: nodeID)
            for record in result.relatedRecords { composerSearchPreviewRecords[record.id] = record }
            composerSearchPreviewRecords[result.id] = result.record
            if !pendingComposerEmbeds.contains(where: { $0.id == result.id }) { pendingComposerEmbeds.append(result.pendingReference) }
            try composerSession.configureEmbedActions(nodeID: nodeID,
                onOpen: { _ in composerSearchPreview = result.record }, onRetry: { _ in },
                onRemove: { _ in
                    if !composerSession.controller.document.nodes.contains(where: { $0.contentRef == "embed:\(result.id)" }) {
                        pendingComposerEmbeds.removeAll { $0.id == result.id }
                    }
                })
            composerSearch.cancel()
            isFocused = true
        } catch {
            NativeDiagnostics.error("Composer search reference insertion failed: \(type(of: error))", category: "apple_composer")
        }
    }

    /// Filter suggestions based on typed text, matching web's debounced filter behavior
    private var filteredSuggestions: [NewChatSuggestionsView.ChatSuggestion] {
        let ranked = rankedSuggestions(suggestions)
        let visibleSuggestions = ranked.filter { !hiddenSuggestionIds.contains($0.id) }
        guard !composerSearch.query.isEmpty else { return visibleSuggestions }
        let query = composerSearch.query
        let filtered = visibleSuggestions.filter {
            $0.parsedBody.lowercased().contains(query) ||
            $0.resolvedAppId.lowercased().contains(query)
        }
        return filtered.isEmpty && !composerSearch.hasResults ? visibleSuggestions : filtered
    }

    private func loadSuggestions() async {
        if !serverSuggestions.isEmpty {
            suggestions = serverSuggestions
            hiddenSuggestionIds.removeAll()
            return
        }

        do {
            suggestions = try await APIClient.shared.request(
                .get, path: "/v1/chat/suggestions"
            )
        } catch {
            print("[NewChatWelcome] Suggestions API unavailable, using defaults")
        }

        // Hardcoded fallback when API is unavailable (matches web DEFAULT_NEW_CHAT_SUGGESTION_KEYS)
        if suggestions.isEmpty {
            suggestions = Self.defaultSuggestions(selected: effectiveInterestTagIds)
        }
        hiddenSuggestionIds.removeAll()
    }

    private func applyPrefillRequestIfNeeded() {
        guard handledFreshSessionRequest >= freshSessionRequest,
              prefillRequest > 0, handledPrefillRequest != prefillRequest,
              let prefillText else { return }
        handledPrefillRequest = prefillRequest
        composerSession.replaceMarkdown(prefillText)
        onPrefillConsumed()
        isGuestInterestSelectionActive = false
        isComposerActivated = true
        isComposerExpanded = false
        Task { @MainActor in
            await Task.yield()
            isFocused = true
        }
    }

    private func applyFocusRequestIfNeeded() {
        guard handledFreshSessionRequest >= freshSessionRequest else { return }
        guard focusRequest > 0, handledFocusRequest != focusRequest else { return }
        handledFocusRequest = focusRequest
        if let mention = SettingsComposerHandoff.consume() {
            composerSession.replaceMarkdown(SettingsComposerHandoff.appending(mention: mention, to: composerSession.canonicalMarkdown))
        }
        isGuestInterestSelectionActive = false
        isComposerActivated = true
        isComposerExpanded = false
        Task { @MainActor in
            await Task.yield()
            isFocused = true
        }
    }

    private func applyRecordRequestIfNeeded() {
        guard handledFreshSessionRequest >= freshSessionRequest else { return }
        guard recordRequest > 0, handledRecordRequest != recordRequest else { return }
        handledRecordRequest = recordRequest
        isGuestInterestSelectionActive = false
        collapseComposerAfterRecordingCancel = true
        isComposerExpanded = false
        Task { @MainActor in
            await Task.yield()
            beginRecordAttempt()
        }
    }

    private func applyCameraCaptureRequestIfNeeded() {
        guard handledFreshSessionRequest >= freshSessionRequest else { return }
        guard cameraCaptureRequest > 0,
              handledCameraCaptureRequest != cameraCaptureRequest else { return }
        handledCameraCaptureRequest = cameraCaptureRequest
        isGuestInterestSelectionActive = false
        isComposerActivated = true
        isComposerExpanded = true
        isFocused = false
        openCameraCapture(shouldFocusAfterCapture: false)
    }

    private func rankedSuggestions(_ source: [NewChatSuggestionsView.ChatSuggestion]) -> [NewChatSuggestionsView.ChatSuggestion] {
        guard !effectiveInterestTagIds.isEmpty else { return source }
        let rankedIds = InterestTagRanking.rankIds(source.map(\.id), selected: effectiveInterestTagIds, keyPath: \.suggestions)
        let allowedIds = InterestTagRanking.surfaceIds(selected: effectiveInterestTagIds, keyPath: \.suggestions)
        let suggestionById = Dictionary(uniqueKeysWithValues: source.map { ($0.id, $0) })
        let ranked = rankedIds.compactMap { id -> NewChatSuggestionsView.ChatSuggestion? in
            guard allowedIds.contains(id) else { return nil }
            return suggestionById[id]
        }
        return ranked.isEmpty ? source : ranked
    }

    private func skipGuestInterestSelection() {
        appliedGuestInterestTagIds = []
        isGuestInterestSelectionActive = false
    }

    private func continueGuestInterestSelection() {
        appliedGuestInterestTagIds = guestSelectedInterestTagIds
        isGuestInterestSelectionActive = false
    }

    /// Hardcoded default suggestion keys matching the web app's defaultNewChatSuggestions.ts.
    private static let defaultSuggestionKeys = [
        "chat.new_chat_suggestions.discover_web_search",
        "chat.new_chat_suggestions.discover_image_generate",
        "chat.new_chat_suggestions.discover_news_search",
        "chat.new_chat_suggestions.discover_video_search",
        "chat.new_chat_suggestions.discover_math_calculate",
        "chat.new_chat_suggestions.quantum_computing",
        "chat.new_chat_suggestions.plan_trip_japan",
        "chat.new_chat_suggestions.ai_news",
        "chat.new_chat_suggestions.photosynthesis",
        "chat.new_chat_suggestions.professional_email",
        "chat.new_chat_suggestions.healthy_breakfast",
        "chat.new_chat_suggestions.blockchain",
        "chat.new_chat_suggestions.learn_spanish",
        "chat.new_chat_suggestions.ml_vs_ai",
        "chat.new_chat_suggestions.improve_productivity",
        "chat.new_chat_suggestions.theory_relativity",
        "chat.new_chat_suggestions.workout_plan",
        "chat.new_chat_suggestions.cybersecurity",
        "chat.new_chat_suggestions.learn_coding",
        "chat.new_chat_suggestions.use_openmates_cli_api",
        "chat.new_chat_suggestions.stock_market",
        "chat.new_chat_suggestions.cover_letter",
        "chat.new_chat_suggestions.writing_prompts",
        "chat.new_chat_suggestions.carbon_footprint",
        "chat.new_chat_suggestions.internet_history",
        "chat.new_chat_suggestions.meal_prep",
    ]

    private static func defaultSuggestions(selected: [InterestTagId]) -> [NewChatSuggestionsView.ChatSuggestion] {
        let keys = selected.isEmpty
            ? defaultSuggestionKeys
            : InterestTagRanking.rankIds(defaultSuggestionKeys, selected: selected, keyPath: \.suggestions)
                .filter { InterestTagRanking.surfaceIds(selected: selected, keyPath: \.suggestions).contains($0) }

        return keys.map { key in
            .init(id: key, text: LocalizationManager.shared.text(key), appId: "ai", category: nil, icon: nil)
        }
    }

    private func restoreNewChatDraft() async {
        guard restoreExistingNewChatDraft, isAuthenticated, !isCreatingChat else { return }
        let initialDraftID = modelDraftID
        let initialFreshRequest = freshSessionRequest
        let selectedAlias = DraftService.shared.activeNewChatDraftId
        do {
            NativeDiagnostics.info(
                "New-chat audio restore started scopeActive=\(OfflineStore.shared.activeScopeId != nil) draftAliasActive=\(DraftService.shared.activeNewChatDraftId != nil)",
                category: "apple_composer"
            )
            let draft = try await loadNewChatDraftForRestore(
                chatId: selectedAlias ?? DraftService.syntheticNewChatId
            )
            let restoredID = selectedAlias ?? DraftService.shared.activeNewChatDraftId
            if let draft, let restoredID,
               !Task.isCancelled, !isCreatingChat,
               freshSessionRequest == initialFreshRequest,
               modelDraftID == initialDraftID,
               composerSession.canonicalMarkdown.isEmpty {
                modelDraftID = restoredID
                hasClaimedLegacyDraft = true
                composerSession.replaceMarkdown(draft.canonicalMarkdown)
                hydrateNewChatDraftEmbeds(draft.attachments)
            } else {
                NativeDiagnostics.info("New-chat audio restore found no loadable draft", category: "apple_composer")
            }
        } catch ComposerDraftError.masterKeyUnavailable {
            return
        } catch {
            NativeDiagnostics.warning("New-chat draft restore failed: \(type(of: error))", category: "apple_composer")
        }
    }

    private func beginFreshNewChatSession() async -> Bool {
        guard freshSessionRequest > handledFreshSessionRequest else { return true }
        let requestedSession = freshSessionRequest
        draftSaveTask?.cancel()

        let markdown = composerSession.canonicalMarkdown
        // DraftService treats empty markdown as deletion. Never project an
        // unresolved attachment-only composer over the prior synced draft.
        let hasDraftContent = !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !pendingComposerEmbeds.isEmpty
            || composerSession.controller.document.nodes.contains { $0.kind == "embed" }
        if isAuthenticated, hasDraftContent, !isCreatingChat {
            guard await flushNewChatDraft(), !Task.isCancelled,
                  freshSessionRequest == requestedSession else { return false }
        }
        handledFreshSessionRequest = requestedSession
        // The retiring send's cleanup is fenced by its previous draft ID.
        // The fresh draft owns its own submission state immediately.
        isCreatingChat = false
        isVerifyingWelcomePIISend = false

        if composerOverlay == .recording || recordAttemptActive {
            cancelWelcomeRecording()
        } else {
            cancelWelcomeRealtimeRecording()
        }
        recordingUploadTask?.cancel()
        recordingUploadTask = nil
        cleanupWelcomeRecordingTemporaryFile()
        isRecordingUploadPending = false
        recordingUploadID = nil
        pendingComposerEmbeds = []
        guestRecordingNodeIDs.removeAll()
        composerOverlay = nil
        showAttachmentMenu = false
        anonymousAttachmentPending = false
        isComposerActivated = false
        isComposerExpanded = false
        isFocused = false

        DraftService.shared.releaseNewChatDraftId(ifMatches: modelDraftID)
        modelDraftID = UUID().uuidString.lowercased()
        if !composerSession.canonicalMarkdown.isEmpty {
            suppressNextDraftSave = true
            composerSession.replaceMarkdown("")
        }
        detectedPIIMatches = []
        piiExclusions = []
        return true
    }

    private func loadNewChatDraftForRestore(chatId: String) async throws -> ComposerDraft? {
        // The first encrypted read can cross a startup draft-sync update. Keep
        // DraftService's strict version check and retry the latest snapshot.
        for attempt in 0..<5 {
            do {
                return try await DraftService.shared.loadDraft(chatId: chatId)
            } catch {
                guard case ComposerDraftError.verificationFailed = error, attempt < 4 else { throw error }
                try await Task.sleep(for: .milliseconds(250 * (attempt + 1)))
            }
        }
        return nil
    }

    private func hydrateNewChatDraftEmbeds(_ attachments: [ComposerDraftAttachment]) {
        let cachedAttachments = Dictionary(
            attachments
                .map { ($0.embedRecord.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        let embedNodes = composerSession.controller.document.nodes.filter { $0.kind == "embed" }
        NativeDiagnostics.info(
            "New-chat embed hydrate nodes=\(embedNodes.count) cachedAttachments=\(cachedAttachments.count) aliasActive=\(DraftService.shared.activeNewChatDraftId != nil)",
            category: "apple_composer"
        )
        for node in embedNodes {
            guard let durableID = node.contentRef?.replacingOccurrences(of: "embed:", with: ""),
                  let attachment = cachedAttachments[durableID],
                  let embed = restoredDraftEmbed(from: attachment) else { continue }
            let record = attachment.embedRecord
            if !pendingComposerEmbeds.contains(where: { $0.id == embed.id }) {
                pendingComposerEmbeds.append(embed)
            }
            try? composerSession.controller.configureEmbedPreview(
                id: node.id, embedRecord: record, localPreviewData: attachment.localData
            )
            try? composerSession.configureEmbedActions(
                nodeID: node.id,
                onOpen: { _ in },
                onRetry: { _ in },
                onRemove: { _ in pendingComposerEmbeds.removeAll { $0.id == durableID } }
            )
            if record.type == "audio-recording" {
                restoreCachedRecordingAudio(nodeID: node.id, durableID: durableID, record: record)
            }
        }
        NativeDiagnostics.info(
            "New-chat embed hydrate completed pending=\(pendingComposerEmbeds.count)",
            category: "apple_composer"
        )
    }

    private func restoredDraftEmbed(from attachment: ComposerDraftAttachment) -> ComposerPendingEmbed? {
        let record = attachment.embedRecord
        if record.type == "audio-recording" {
            return ComposerPendingEmbed.restoredRecording(from: record)
        }
        guard let raw = record.rawData else { return nil }
        let object = raw.mapValues(\.value)
        guard JSONSerialization.isValidJSONObject(object),
              let encoded = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
              let content = String(data: encoded, encoding: .utf8) else { return nil }
        let filename = raw["filename"]?.value as? String ?? raw["title"]?.value as? String ?? record.id
        let referenceType = raw["type"]?.value as? String ?? (record.type == "images-image" ? "image" : "file")
        return ComposerPendingEmbed(
            id: record.id,
            type: record.type,
            referenceType: referenceType,
            status: record.status.rawValue,
            content: content,
            textPreview: raw["title"]?.value as? String,
            record: record,
            localData: attachment.localData,
            filename: filename,
            size: attachment.localData?.count ?? 0,
            piiMappings: []
        )
    }

    private func restoreCachedRecordingAudio(nodeID: String, durableID: String, record: EmbedRecord) {
        let raw = record.rawData
        guard let s3URL = EmbedMediaPayload.s3URL(from: raw),
              let aesKey = EmbedMediaPayload.string(raw, keys: ["aes_key"]) else { return }
        let s3Key = EmbedMediaPayload.s3Key(from: raw)
        let nonce = EmbedMediaPayload.string(raw, keys: ["aes_nonce"])
        let encryption = EmbedMediaPayload.encryption(from: raw)
        guard nonce != nil || encryption != nil else { return }
        let draftID = modelDraftID
        Task { @MainActor in
            guard let audioData = try? await S3MediaClient.shared.fetchAndDecrypt(
                s3Url: s3URL,
                aesKeyHex: aesKey,
                aesNonceHex: nonce,
                encryption: encryption,
                s3Key: s3Key
            ), modelDraftID == draftID,
               composerSession.controller.document.nodes.contains(where: {
                   $0.id == nodeID && $0.contentRef == "embed:\(durableID)"
               }) else { return }
            try? composerSession.controller.configureEmbedPreview(
                id: nodeID, embedRecord: record, localPreviewData: audioData
            )
        }
    }

    private func applyInboundNewChatDraftIfCurrent(chatId: String) async {
        guard !isCreatingChat else { return }
        if chatId != modelDraftID && chatId != DraftService.syntheticNewChatId {
            guard restoreExistingNewChatDraft, freshSessionRequest == 0,
                  !hasClaimedLegacyDraft,
                  composerSession.canonicalMarkdown.isEmpty,
                  DraftService.shared.activeNewChatDraftId == chatId else { return }
            modelDraftID = chatId
            hasClaimedLegacyDraft = true
        }
        let requestedDraftID = modelDraftID
        let revision = composerSession.revision
        let scopeGeneration = OfflineStore.shared.scopeGeneration
        guard chatId == requestedDraftID ||
                (chatId == DraftService.syntheticNewChatId &&
                 DraftService.shared.activeNewChatDraftId == requestedDraftID) else { return }
        do {
            let draft = try await loadNewChatDraftForRestore(chatId: requestedDraftID)
            let markdown = draft?.canonicalMarkdown ?? ""
            guard !isCreatingChat, revision == composerSession.revision,
                  modelDraftID == requestedDraftID,
                  scopeGeneration == OfflineStore.shared.scopeGeneration else { return }
            if markdown != composerSession.canonicalMarkdown {
                suppressNextDraftSave = true
                composerSession.replaceMarkdown(markdown)
            }
            hydrateNewChatDraftEmbeds(draft?.attachments ?? [])
        } catch ComposerDraftError.masterKeyUnavailable {
            return
        } catch {
            NativeDiagnostics.warning("New-chat inbound draft refresh failed: \(type(of: error))", category: "draft_sync")
        }
    }

    private func scheduleNewChatDraftSave() {
        guard isAuthenticated, !isCreatingChat else { return }
        draftSaveTask?.cancel()
        let markdown = composerSession.canonicalMarkdown
        // An unresolved recording is a real composer atom but has no durable
        // markdown yet. Clearing this empty projection would release its chat ID
        // while the upload is still associating the recording with that ID.
        if isRecordingUploadPending && markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return
        }
        let revision = composerSession.revision
        let draftID = modelDraftID
        draftSaveTask = Task { @MainActor in
            #if DEBUG
            let debounceMilliseconds = ProcessInfo.processInfo.arguments.contains("--ui-test-window-drafts") ? 3_000 : 500
            #else
            let debounceMilliseconds = 500
            #endif
            try? await Task.sleep(for: .milliseconds(debounceMilliseconds))
            guard !Task.isCancelled else { return }
            do {
                try await saveNewChatDraft(markdown: markdown, revision: revision)
                if !Task.isCancelled {
                    adoptPersistedNewChatDraftIfCurrent(
                        draftID: draftID, revision: revision, markdown: markdown, wasFocused: isFocused
                    )
                }
            } catch {
                NativeDiagnostics.warning("New-chat draft save failed: \(type(of: error))", category: "apple_composer")
            }
        }
    }

    private func adoptPersistedNewChatDraftIfCurrent(
        draftID: String, revision: Int, markdown: String, wasFocused: Bool
    ) {
        guard !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              attachmentUploadTasks.isEmpty,
              !isRecordingUploadPending,
              !recordAttemptActive,
              composerOverlay == nil,
              !composerSession.controller.document.nodes.contains(where: { $0.kind == "embed" }),
              composerSession.revision == revision,
              modelDraftID == draftID else { return }
        // The live attachment editor owns preview and upload state. Saving its
        // draft must not replace that editor with a different chat route.
        didAdoptPersistedDraft = onDraftPersisted(draftID, wasFocused)
    }

    private func flushNewChatDraft() async -> Bool {
        guard isAuthenticated else { return true }
        guard !isCreatingChat else { return false }
        draftSaveTask?.cancel()
        let markdown = composerSession.canonicalMarkdown
        let markdownIsEmpty = markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if markdownIsEmpty && (isRecordingUploadPending || !pendingComposerEmbeds.isEmpty) {
            return false
        }
        let revision = composerSession.revision
        do {
            try await saveNewChatDraft(markdown: markdown, revision: revision)
            return true
        } catch {
            NativeDiagnostics.warning("New-chat draft flush failed: \(type(of: error))", category: "apple_composer")
            return false
        }
    }

    private func saveNewChatDraft(markdown: String, revision: Int) async throws {
        guard !Task.isCancelled, !isCreatingChat else { throw CancellationError() }
        if markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           isRecordingUploadPending || !pendingComposerEmbeds.isEmpty {
            throw CancellationError()
        }
        let draftID = modelDraftID
        try await DraftService.shared.saveDraft(
            canonicalMarkdown: markdown,
            preview: String(markdown.prefix(160)),
            chatId: draftID,
            revision: revision,
            draftVersion: 0,
            useStoredDraftVersion: true,
            attachments: pendingComposerEmbeds.map {
                ComposerDraftAttachment(embedRecord: $0.record, localData: $0.localData)
            }
        )
        #if DEBUG
        attachmentDraftSavedRevision = revision
        #endif
    }

    private var modelContext: ComposerModelPreferenceController.Context {
        guard let user = currentUser else { return .guest(sessionID: modelDraftID) }
        if isIncognito { return .incognito(server: ServerProfile.current().apiBaseURL.absoluteString, userID: user.id, chatID: modelDraftID) }
        return .draft(server: ServerProfile.current().apiBaseURL.absoluteString, userID: user.id, draftID: modelDraftID)
    }

    private func recordWelcomeSendStage(_ stage: String) {
        #if DEBUG
        guard ProcessInfo.processInfo.arguments.contains("--ui-test-welcome-send-stage") else { return }
        welcomeSendStage = stage
        // Only fixed stage/category strings: never prompt, account, identifiers or credentials.
        print("[WelcomeSendStage] " + stage)
        #endif
    }

    private func createChatWith(message: String) {
        let sendActionStarted = NativeSyncPerfLog.now()
        if voiceCallRuntime?.blocksOrdinarySend == true {
            ToastManager.shared.show(AppStrings.nativeCall("return_to_chat"), type: .error)
            return
        }
        recordWelcomeSendStage("callback")
        guard !isCreatingChat else { return }
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !pendingComposerEmbeds.isEmpty else { return }

        // Self-hosted or exhausted anonymous usage still goes through signup.
        guard isAuthenticated || canSendAnonymously else {
            onOpenAuth()
            return
        }

        guard let ordinaryPreparation = NativeVoiceCallSendAdmission.shared.beginOrdinary(chatID: modelDraftID) else {
            ToastManager.shared.show(AppStrings.nativeCall("return_to_chat"), type: .error); return
        }
        let sendTimingToken = NativeChatSendTiming.shared.beginAction(chatID: modelDraftID, startedAt: sendActionStarted)
        let sendDocument = composerSession.controller.document
        let sendOptions = piiPrivacySettingsStore.detectionOptions()
        let sendExclusions = piiExclusions
        let excludedOriginals = piiExcludedValues
        let piiOwner = welcomePIIContext
        let dispatchFence = ComposerPIIDispatchFence(context: piiOwner, options: sendOptions)
        isCreatingChat = true
        isVerifyingWelcomePIISend = true
        draftSaveTask?.cancel()
        draftSaveTask = nil

        let sendingOwner = ComposerModelSendOwnership(server: ServerProfile.current().apiBaseURL.absoluteString,
            accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID)
        let context = modelContext
        let pendingEmbeds = pendingComposerEmbeds
        Task { @MainActor in
            var timingAccepted = false
            defer {
                if !timingAccepted { NativeChatSendTiming.shared.cancel(chatID: sendingOwner.chatID, token: sendTimingToken) }
                NativeVoiceCallSendAdmission.shared.endOrdinary(ordinaryPreparation)
                // A cancelled/stale activation must not strand this same draft's
                // submit state. Never write into a replacement account or draft.
                if sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                    accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID) {
                    isCreatingChat = false
                    isVerifyingWelcomePIISend = false
                }
            }
            do {
                let redaction = await piiDetectionCoordinator.verifiedRedaction(document: sendDocument,
                    excludedIds: sendExclusions, excludedOriginals: excludedOriginals,
                    options: sendOptions, context: piiOwner)
                guard piiOwner == welcomePIIContext, welcomePIIForeground, sendOptions == piiPrivacySettingsStore.detectionOptions(),
                      sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                        accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID) else { return }
                isVerifyingWelcomePIISend = false
                // Same send-time check as the chat composer: a value not highlighted before blocks this send once.
                if welcomePIISendCheck.blocksSend(mappings: redaction.mappings, highlighted: &detectedPIIMatches) {
                    isCreatingChat = false
                    return
                }
                let outboundText = try ComposerMarkdownAdapter.serialize(redaction.document)
                recordWelcomeSendStage("model-activate")
                await modelHost.activate(context)
                let routingGeneration = modelHost.sendGeneration
                recordWelcomeSendStage("model-route")
                let routedText = try await modelHost.textForSend(outboundText, expectedGeneration: routingGeneration)
                recordWelcomeSendStage("model-routed")
                guard sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                    accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID),
                    context == modelContext, modelHost.sendGeneration == routingGeneration else { return }
                guard dispatchFence.permits(currentContext: welcomePIIContext,
                    currentOptions: piiPrivacySettingsStore.detectionOptions(),
                    foreground: welcomePIIForeground, cancelled: Task.isCancelled) else {
                    // This draft is still owned here and has not been cleared.
                    // Resume its durable save after abandoning the old snapshot.
                    isCreatingChat = false; isVerifyingWelcomePIISend = false
                    scheduleNewChatDraftSave()
                    return
                }
                guard !NativeVoiceCallSendAdmission.shared.blocksOrdinary else { throw NativeVoiceCallError.callUnavailable }
                recordWelcomeSendStage("create-start")
                let chatId = try await onCreateChatWithMessage(
                    routedText,
                    redaction.mappings,
                    pendingEmbeds,
                    isIncognito ? nil : AssistantSpeechAppRuntime.shared.scope(for: modelDraftID),
                    modelDraftID
                )
                timingAccepted = true
                recordWelcomeSendStage("create-returned")
                guard sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                    accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID),
                    context == modelContext, modelHost.sendGeneration == routingGeneration else { return }
                if case .draft(_, let userID, let draftID) = context {
                    do {
                        try await modelHost.controller?.promoteDraft(draftID: draftID,
                            to: .init(server: sendingOwner.server, userID: userID, chatID: chatId), waitForRemote: false)
                    } catch {
                        // Message already committed: do not rerun creation on a preference failure.
                        guard sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                            accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID),
                            context == modelContext, modelHost.sendGeneration == routingGeneration else { return }
                        modelHost.error = LocalizationManager.shared.text("login.cant_connect_to_server")
                    }
                }
                guard sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                    accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID),
                    context == modelContext, modelHost.sendGeneration == routingGeneration else { return }
                if composerSession.controller.document == sendDocument {
                    messageText = ""
                    isComposerActivated = false
                    isComposerExpanded = false
                    isFocused = false
                    anonymousAttachmentPending = false
                    pendingComposerEmbeds = []
                    try? await DraftService.shared.clearDraft(chatId: modelDraftID)
                    DraftService.shared.releaseNewChatDraftId(ifMatches: modelDraftID)
                    guard sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                        accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID),
                        context == modelContext, modelHost.sendGeneration == routingGeneration else { return }
                    detectedPIIMatches = []; piiExclusions = []; piiExcludedValues = []; welcomePIISendCheck = PIISendCheck()
                }
                showAttachmentMenu = false
                composerOverlay = nil
                detectedPIIMatches = []
                piiExclusions = []
                recordWelcomeSendStage("route-chat")
                onChatCreated(chatId)
            } catch {
                guard sendingOwner.matches(server: ServerProfile.current().apiBaseURL.absoluteString,
                    accountGeneration: OfflineStore.shared.scopeGeneration, chatID: modelDraftID) else { return }
                isCreatingChat = false
                scheduleNewChatDraftSave()
                recordWelcomeSendStage("failed-" + String(describing: type(of: error)))
                ToastManager.shared.show(LocalizationManager.shared.text("login.cant_connect_to_server"), type: .error)
                NativeDiagnostics.warning("Welcome chat creation failed: \(type(of: error))", category: "chat_send")
            }
        }
    }

    private var welcomePIIContext: ComposerPIIContext {
        .init(server: ServerProfile.current().apiBaseURL.absoluteString,
              accountGeneration: OfflineStore.shared.scopeGeneration, routeID: "new:" + modelDraftID)
    }
    private var welcomePIIForeground: Bool { piiScenePhase == .active && piiParentPaneVisible && isComposerActive }
    private func updatePIIMatches(for _: String) {
        let visible = ComposerPIIDecorations.visibleText(document: composerSession.controller.document)
        piiExcludedValues = piiExcludedValues.filter { visible.contains($0) }
        piiDetectionCoordinator.submit(text: visible, options: piiPrivacySettingsStore.detectionOptions(),
            context: welcomePIIContext, enabled: piiPrivacySettingsStore.settings.masterEnabled,
            foreground: welcomePIIForeground)
    }
    private func applyWelcomePIIPublication(_ publication: ComposerPIIDetectionPublication?) {
        guard let publication else { detectedPIIMatches = []; return }
        guard welcomePIIForeground, publication.snapshot.context == welcomePIIContext,
              publication.snapshot.options == piiPrivacySettingsStore.detectionOptions(),
              publication.snapshot.text == ComposerPIIDecorations.visibleText(document: composerSession.controller.document) else { return }
        detectedPIIMatches = publication.result.matches
        piiExclusions = Set(detectedPIIMatches.filter { piiExcludedValues.contains($0.value) }.map(\.id))
    }
    private func resetWelcomePIIDetection() {
        piiDetectionCoordinator.invalidate(); detectedPIIMatches = []; piiExclusions = []; piiExcludedValues = []; welcomePIISendCheck = PIISendCheck()
        isVerifyingWelcomePIISend = false
    }

}

private struct GuestLandingStoryCard: View {
    let story: GuestLandingStory
    let introRequest: LandingIntroRequest?
    let introRequests: [LandingIntroRequest]
    let height: CGFloat
    let onSignup: () -> Void

    private var isCompact: Bool { height <= 300 }

    var body: some View {
        ZStack(alignment: .topLeading) {
            CategoryCardBackground(category: "openmates_official", iconName: story.icon)
                .allowsHitTesting(false)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: isCompact ? .spacing3 : .spacing5) {
                landingMetric
                featureHeader

                Group {
                    switch story.kind {
                    case .intro:
                        introContent
                    case .actionable:
                        actionableContent
                    case .privacy, .mates, .platform:
                        productStoryContent
                    case .signup:
                        signupContent
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
            }
            .padding(.horizontal, isCompact ? 38 : 44)
            .padding(.top, isCompact ? 14 : 18)
            .padding(.bottom, isCompact ? 18 : 22)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .zIndex(2)
        }
        .frame(maxWidth: .infinity)
        .frame(height: height)
        .contentShape(.interaction, Rectangle())
        .clipShape(RoundedRectangle(cornerRadius: .radius6))
        .shadow(color: .black.opacity(0.15), radius: .spacing4, x: 0, y: .spacing2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("daily-inspiration-card")
    }

    private var landingMetric: some View {
        Text("landing-story-id=\(story.id)")
            .font(.omTiny)
            .frame(width: 1, height: 1)
            .foregroundStyle(Color.clear)
            .accessibilityIdentifier("landing-story-id")
            .accessibilityLabel("landing-story-id=\(story.id)")
    }

    private var featureHeader: some View {
        HStack(spacing: .spacing3) {
            LucideNativeIcon(story.icon, size: 16)
                .foregroundStyle(.white.opacity(0.9))
            Text(story.featureTitle)
                .font(.custom("Lexend Deca", size: 12).weight(.bold))
                .foregroundStyle(.white.opacity(0.9))
                .textCase(.uppercase)
                .tracking(0.8)
        }
    }

    private var introContent: some View {
        VStack(spacing: isCompact ? .spacing5 : .spacing6) {
            AppIconView(appId: "openmates", size: isCompact ? 58 : 72)
                .overlay(Circle().stroke(.white.opacity(0.55), lineWidth: 2))
                .accessibilityIdentifier("guest-intro-ai-icon")

            Text("Your AI team for getting things done")
                .font(.custom("Lexend Deca", size: isCompact ? 34 : 44).weight(.semibold))
                .foregroundStyle(.white)
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.82)
                .accessibilityIdentifier("landing-intro-headline")

            if let introRequest {
                Text(introRequest.label)
                    .font(.custom("Lexend Deca", size: isCompact ? 18 : 22).weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, .spacing8)
                    .padding(.vertical, .spacing4)
                    .background(.black.opacity(0.22))
                    .clipShape(RoundedRectangle(cornerRadius: .radiusFull))
                    .overlay(RoundedRectangle(cornerRadius: .radiusFull).stroke(.white.opacity(0.26), lineWidth: 1))
                    .accessibilityIdentifier("landing-intro-request")
            }

            introRails
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("landing-intro-expanded")
    }

    private var introRails: some View {
        VStack(spacing: .spacing3) {
            ForEach(0..<2, id: \.self) { row in
                HStack(spacing: isCompact ? .spacing5 : .spacing8) {
                    ForEach(introRequests) { request in
                        let highlighted = request.appId == introRequest?.appId
                        AppIconView(appId: request.appId, size: highlighted ? (isCompact ? 62 : 76) : (isCompact ? 44 : 54))
                            .overlay(Circle().stroke(.white.opacity(highlighted ? 0.82 : 0.18), lineWidth: highlighted ? 3 : 1))
                            .shadow(color: .black.opacity(highlighted ? 0.28 : 0.14), radius: highlighted ? 12 : 6, x: 0, y: 5)
                            .accessibilityIdentifier("landing-intro-app-icon-\(request.appId)")
                            .accessibilityLabel("app-id=\(request.appId); highlighted=\(highlighted ? "true" : "false"); row=\(row)")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .center)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("landing-intro-app-rail")
            }
        }
    }

    private var actionableContent: some View {
        HStack(alignment: .center, spacing: isCompact ? .spacing4 : .spacing8) {
            storyCopy

            VStack(alignment: .leading, spacing: .spacing3) {
                chatBubble("Find language-learning events in Berlin", isUser: true)
                chatBubble("I found beginner-friendly events with dates, locations, and source links.", isUser: false)

                VStack(alignment: .leading, spacing: .spacing2) {
                    HStack(spacing: .spacing2) {
                        LucideNativeIcon("calendar-search", size: 16)
                        Text("Language Exchange Berlin")
                            .font(.custom("Lexend Deca", size: 14).weight(.bold))
                    }
                    Text("Tonight · Mitte · beginner friendly")
                        .font(.custom("Lexend Deca", size: 12).weight(.medium))
                    Button("View event") {}
                        .font(.custom("Lexend Deca", size: 12).weight(.semibold))
                        .foregroundStyle(.white)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("landing-actionable-event-cta")
                }
                .foregroundStyle(.white)
                .padding(.spacing4)
                .background(.white.opacity(0.16))
                .clipShape(RoundedRectangle(cornerRadius: .radius6))
                .overlay(RoundedRectangle(cornerRadius: .radius6).stroke(.white.opacity(0.22), lineWidth: 1))
            }
            .frame(maxWidth: isCompact ? 170 : 300)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("landing-actionable-demo")
        }
    }

    private var productStoryContent: some View {
        HStack(alignment: .center, spacing: isCompact ? .spacing4 : .spacing8) {
            storyCopy

            VStack(alignment: .leading, spacing: .spacing3) {
                ForEach(productStoryItems, id: \.self) { item in
                    HStack(spacing: .spacing3) {
                        LucideNativeIcon(productStoryIcon, size: 15)
                            .foregroundStyle(.white.opacity(0.9))
                        Text(item)
                            .font(.custom("Lexend Deca", size: 12).weight(.semibold))
                            .foregroundStyle(.white)
                            .lineLimit(2)
                    }
                    .padding(.horizontal, .spacing4)
                    .padding(.vertical, .spacing3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.white.opacity(0.14))
                    .clipShape(RoundedRectangle(cornerRadius: .radius4))
                }
            }
            .frame(maxWidth: isCompact ? 170 : 300)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("landing-product-story-\(story.id)")
        }
    }

    private var signupContent: some View {
        HStack(alignment: .center, spacing: isCompact ? .spacing4 : .spacing8) {
            storyCopy

            VStack(alignment: .center, spacing: .spacing4) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: isCompact ? 88 : 118), spacing: .spacing3)], spacing: .spacing3) {
                    ForEach(story.suggestions, id: \.self) { benefit in
                        Text(benefit)
                            .font(.custom("Lexend Deca", size: 12).weight(.semibold))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                            .padding(.horizontal, .spacing3)
                            .padding(.vertical, .spacing3)
                            .frame(maxWidth: .infinity)
                            .background(.white.opacity(0.16))
                            .clipShape(RoundedRectangle(cornerRadius: .radius4))
                    }
                }
                .accessibilityIdentifier("landing-signup-benefits")

                Button(action: onSignup) {
                    Text("Sign up")
                }
                .buttonStyle(OMPrimaryButtonStyle())
                .accessibilityIdentifier("landing-signup-cta")
            }
            .frame(maxWidth: isCompact ? 180 : 320)
        }
    }

    private var storyCopy: some View {
        VStack(alignment: .leading, spacing: .spacing3) {
            Text(story.phrase)
                .font(.custom("Lexend Deca", size: isCompact ? 20 : 28).weight(.bold))
                .foregroundStyle(.white)
                .lineLimit(2)
                .minimumScaleFactor(0.78)
                .accessibilityIdentifier("landing-story-heading")

            Text(story.assistantResponse)
                .font(.custom("Lexend Deca", size: isCompact ? 13 : 15).weight(.semibold))
                .foregroundStyle(.white.opacity(0.86))
                .lineLimit(isCompact ? 4 : 5)
                .minimumScaleFactor(0.82)

            suggestionChips
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var suggestionChips: some View {
        VStack(alignment: .leading, spacing: .spacing2) {
            ForEach(story.suggestions.prefix(isCompact ? 2 : 3), id: \.self) { suggestion in
                Text(suggestion)
                    .font(.custom("Lexend Deca", size: 11).weight(.medium))
                    .foregroundStyle(.white.opacity(0.86))
                    .lineLimit(1)
                    .padding(.horizontal, .spacing3)
                    .padding(.vertical, .spacing2)
                    .background(.black.opacity(0.18))
                    .clipShape(Capsule())
            }
        }
    }

    private func chatBubble(_ text: String, isUser: Bool) -> some View {
        Text(text)
            .font(.custom("Lexend Deca", size: 12).weight(.semibold))
            .foregroundStyle(.white)
            .lineLimit(3)
            .padding(.horizontal, .spacing4)
            .padding(.vertical, .spacing3)
            .background(isUser ? Color.buttonPrimary.opacity(0.86) : .white.opacity(0.16))
            .clipShape(RoundedRectangle(cornerRadius: .radius5))
            .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
    }

    private var productStoryItems: [String] {
        switch story.kind {
        case .privacy:
            ["Encrypted chats", "Local-first controls", "Explicit sharing choices"]
        case .mates:
            ["Learning mate", "Planning mate", "Research and build focus modes"]
        case .platform:
            ["Portable chats", "Multiple AI providers", "Web, CLI, and Apple clients"]
        default:
            []
        }
    }

    private var productStoryIcon: String {
        switch story.kind {
        case .privacy: "shield-check"
        case .mates: "users"
        case .platform: "network"
        default: story.icon
        }
    }
}

private struct GuestInterestTagsView: View {
    @Binding var selectedTagIds: [InterestTagId]
    var availableTagIds = Set(InterestTagId.allCases)
    var minimumTagsToContinue = 4
    let onContinue: () -> Void
    let onSkip: () -> Void

    private let availableTagLimit = 10
    private let tagRailCenterItemWidth: CGFloat = 150

    private var visibleTags: [InterestTagId] {
        let selectedSet = Set(selectedTagIds)
        let ranked = InterestTagRanking.rankTags(selected: selectedTagIds).filter { availableTagIds.contains($0) }
        let selected = selectedTagIds.filter { availableTagIds.contains($0) }
        let available = ranked.filter { !selectedSet.contains($0) }
        return selected + Array(available.prefix(availableTagLimit))
    }

    private var canContinue: Bool {
        selectedTagIds.filter { availableTagIds.contains($0) }.count >= minimumTagsToContinue
    }

    var body: some View {
        VStack(spacing: .spacing2) {
            GeometryReader { proxy in
                let sideInset = max(CGFloat(6), (proxy.size.width / 2) - (tagRailCenterItemWidth / 2))

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: .spacing4) {
                        ForEach(visibleTags, id: \.self) { tag in
                            InterestTagChip(tag: tag, isActive: selectedTagIds.contains(tag)) {
                                toggle(tag)
                            }
                        }
                    }
                    .padding(.top, .spacing2)
                    .padding(.bottom, .spacing4)
                    .padding(.leading, sideInset)
                    .padding(.trailing, sideInset)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("guest-interest-rail")
            }
            .frame(height: 48)

            HStack(spacing: .spacing8) {
                if canContinue {
                    Button(action: onContinue) {
                        Text(AppStrings.interestsContinue)
                            .font(.omSmall.weight(.semibold))
                            .foregroundStyle(Color.fontButton)
                            .padding(.horizontal, .spacing8)
                            .padding(.vertical, .spacing4)
                            .background(Color.buttonPrimary)
                            .clipShape(Capsule())
                            .shadow(color: .black.opacity(0.22), radius: 4, x: 0, y: 4)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("guest-interest-continue")
                }

                Button(action: onSkip) {
                    Text(AppStrings.interestsSkip)
                        .font(.omSmall.weight(.semibold))
                        .foregroundStyle(Color.grey60)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("guest-interest-skip")
            }
            .frame(minHeight: 40)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, .spacing5)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("guest-interest-tags")
    }

    private func toggle(_ tag: InterestTagId) {
        if selectedTagIds.contains(tag) {
            selectedTagIds.removeAll { $0 == tag }
        } else {
            selectedTagIds.append(tag)
        }
    }
}

private struct InterestTagChip: View {
    let tag: InterestTagId
    let isActive: Bool
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: .spacing3) {
                LucideNativeIcon(tag.icon, size: 15)
                    .foregroundStyle(Color.fontButton)

                Text(tag.label)
                    .font(.omSmall)
                    .foregroundStyle(Color.fontButton)
                    .lineLimit(1)
            }
            .padding(.horizontal, (CGFloat.spacing5 + .spacing6) / 2)
            .padding(.vertical, .spacing4)
            .background(CategoryMapping.gradient(for: tag.gradientCategory))
            .clipShape(Capsule())
            .overlay(Capsule().stroke(Color.white.opacity(isActive ? 0.72 : 0.28), lineWidth: 1))
            .overlay(alignment: .topTrailing) {
                if isActive {
                    Circle()
                        .fill(Color.buttonPrimary)
                        .frame(width: 18, height: 18)
                        .overlay {
                            Icon("check", size: 11)
                                .foregroundStyle(Color.fontButton)
                        }
                        .overlay(Circle().stroke(Color.grey20, lineWidth: 2))
                        .offset(x: 5, y: -5)
                        .accessibilityIdentifier("interest-tag-\(tag.rawValue)-check")
                }
            }
            .opacity(isActive ? 1 : 0.78)
            .shadow(color: .black.opacity(isActive ? 0.24 : 0.18), radius: isActive ? 6 : 4, x: 0, y: 4)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("interest-tag-\(tag.rawValue)")
        .help(Text(tag.label))
        .accessibilityLabel(tag.label)
        .accessibilityValue(isActive ? AppStrings.on : AppStrings.off)
    }
}

// Measured continuation region used by the real welcome screen and its
// isolated geometry fixture. Content cannot overlap inspiration or composer.
struct WelcomeContinuationLayout<Content: View>: View {
    let placement: WorkspaceContinuationLayoutPolicy.Placement
    let width: CGFloat
    @ViewBuilder let content: () -> Content
    var body: some View {
        content()
            .frame(width: width, height: placement.availableHeight)
            .clipped()
            .position(x: width / 2, y: placement.centerY)
    }
}

// Cached card browse surface, shared by the landing page and synthetic UI host.
// Filtering and account/team eligibility remain with the caller.
struct WelcomeChatGrid: View {
    let cards: [WelcomeChatCardData]
    let width: CGFloat
    let height: CGFloat
    let onBack: () -> Void
    let onOpenChat: (String) -> Void
    let onShowChatActions: (String) -> Void
    var onMetadataRangeChanged: (Set<String>?) -> Void = { _ in }
    var prepareSearchMetadata: () async -> Void = {}
    @State private var query = ""
    @State private var limit = 30
    @FocusState private var searchFocused: Bool

    private var matchingCards: [WelcomeChatCardData] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return cards }
        return cards.filter { card in
            [card.title, card.summary ?? "", card.draftPreview ?? ""].contains {
                $0.localizedCaseInsensitiveContains(text)
            }
        }
    }

    // Search can reveal any cached card after its key arrives. Normal browsing
    // requests only the current page; hydrated fields are skipped by the caller.
    private var metadataIDs: Set<String> {
        Set((query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
             ? Array(matchingCards.prefix(limit)) : cards).map(\.id))
    }

    var body: some View {
        let cardWidth = max(180, min(300, width - 32))
        VStack(spacing: .spacing5) {
            WorkspaceContinuationLink(title: AppStrings.welcomeBackToRecent, icon: "grid-2x2",
                identifier: "welcome-back-to-recent") { searchFocused = false; onBack() }
                .frame(maxWidth: .infinity, alignment: .center)
            HStack(spacing: .spacing3) {
                LucideNativeIcon("search", size: 18).foregroundStyle(Color.grey60)
                TextField(AppStrings.search, text: $query)
                    .textFieldStyle(OMTextFieldStyle()).focused($searchFocused)
                    .submitLabel(.search).onSubmit { searchFocused = false }
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .accessibilityIdentifier("welcome-browse-search")
            }
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: cardWidth, maximum: cardWidth))], spacing: .spacing6) {
                    ForEach(Array(matchingCards.prefix(limit))) { card in
                        Group {
                            if card.isDraftOnly {
                                WelcomeDraftCard(card: card, width: cardWidth,
                                    onTap: { searchFocused = false; onOpenChat(card.id) },
                                    onLongPress: { onShowChatActions(card.id) })
                            } else {
                                WelcomeResumeCard(card: card, width: cardWidth, height: 200,
                                    onTap: { searchFocused = false; onOpenChat(card.id) },
                                    onLongPress: { onShowChatActions(card.id) })
                            }
                        }
                    }
                }
                .padding(.vertical, .spacing5)
                if matchingCards.isEmpty { Text(AppStrings.noChats).font(.omP).foregroundStyle(Color.grey60) }
                if matchingCards.count > limit {
                    Button(AppStrings.tasksShowMore) { limit += 30 }
                        .accessibilityIdentifier("welcome-browse-load-more")
                }
            }
            .accessibilityIdentifier("welcome-chat-grid-list")
        }
        .padding(.horizontal, .spacing6)
        .padding(.top, .spacing3)
        .frame(width: width, height: height, alignment: .top)
        .clipped()
        .onChange(of: query) { _, _ in limit = 30 }
        .onAppear { onMetadataRangeChanged(metadataIDs) }
        .onChange(of: metadataIDs) { _, ids in onMetadataRangeChanged(ids) }
        .onDisappear { onMetadataRangeChanged(nil) }
        .task(id: query) {
            guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            await prepareSearchMetadata()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("welcome-chat-grid")
    }
}

// Production continuation carousel shared with isolated component tests.
// Web: ActiveChat.svelte resume cards; selection/filtering stays in WelcomeScreenState.
struct WelcomeContinuationCarousel: View {
    /// containerSize is the measured banner-to-composer gap, not the viewport.
    static let largeCardContentHeightThreshold = WorkspaceContinuationLayoutPolicy.minimumExpandedGap
    let cards: [WelcomeChatCardData]
    var overflowCount = 0
    let containerSize: CGSize
    let onOpenChat: (String) -> Void
    let onShowChatActions: (String) -> Void
    var embedRecords: [String: EmbedRecord] = [:]
    var inspirations: [DailyInspirationData] = []
    var onOpenInspiration: (DailyInspirationData) -> Void = { _ in }
    var actions: [StartRowAction] = []
    var largeCardIdentifierPrefix = "welcome-chat-card-"
    var compactCardIdentifierPrefix = "welcome-chat-compact-card-"
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Web startRowMotionEnabled: off while the row fills after opening, so loading is not motion.
    @State private var motionEnabled = false
    private var rowEntries: [StartScreenRowEntry<WelcomeChatCardData, DailyInspirationData>] {
        StartScreenRow.interleave(own: cards, inspirations: inspirations)
    }
    private var usesLargeCards: Bool { Self.usesLargeCards(for: containerSize) }
    static func usesLargeCards(for size: CGSize) -> Bool {
        WorkspaceContinuationLayoutPolicy.resolve(width: size.width, height: size.height, bannerBottom: 0, composerTop: size.height).expanded
    }
    @ViewBuilder private func priorityPill(_ card: WelcomeChatCardData) -> some View {
        if let label = card.priorityLabel {
            Label(label, systemImage: "clock").font(.omMicro).padding(.spacing3)
                .background(Color.grey20, in: Capsule()).padding(.spacing3)
                .accessibilityIdentifier("welcome-priority-pill")
        }
    }
    var body: some View {
        // Interleave and resolve the layout once per body pass: both are read
        // per card and again for the animation value (iPad hang reports).
        let rowEntries = self.rowEntries
        let usesLargeCards = self.usesLargeCards
        let rowEntryIDs = rowEntries.map(\.id)
        return GeometryReader { proxy in
            let cardWidth: CGFloat = max(180, min(300, proxy.size.width - 20))
            let sideInset = max((proxy.size.width - cardWidth) / 2, CGFloat.spacing5)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: .spacing8) {
                    ForEach(rowEntries) { entry in
                        switch entry {
                        case .inspiration(let inspiration):
                            StartRowInspirationCard(inspiration: inspiration, width: cardWidth, large: usesLargeCards) {
                                onOpenInspiration(inspiration)
                            }
                        case .own(let card):
                        Group {
                        if usesLargeCards, let memory = card.savedMemory,
                           let embedID = memory.fields["embed_id"]?.string,
                           let record = embedRecords[embedID] ?? WelcomeContinuePolicy.savedRecord(memory) {
                            EmbedPreviewCard(embed: record, allEmbedRecords: embedRecords, variant: .compact,
                                onTap: { onOpenChat(card.id) })
                                .frame(width: cardWidth)
                                .overlay(alignment: .topTrailing) { priorityPill(card) }
                                .accessibilityIdentifier("welcome-priority-embed-" + embedID)
                        } else if let memory = card.savedMemory {
                            WelcomeResumeCompactCard(card: card, width: cardWidth) {
                                onOpenChat(card.id)
                            } onLongPress: { }
                            .overlay(alignment: .topTrailing) { priorityPill(card) }
                            .accessibilityIdentifier("welcome-priority-embed-" + (memory.fields["embed_id"]?.string ?? memory.id))
                        } else if card.isDraftOnly {
                            WelcomeDraftCard(card: card, width: cardWidth) {
                                onOpenChat(card.id)
                            } onLongPress: {
                                onShowChatActions(card.id)
                            }
                        } else if usesLargeCards {
                            WelcomeResumeCard(identifierPrefix: largeCardIdentifierPrefix, card: card, width: cardWidth, height: 200) {
                                onOpenChat(card.id)
                            } onLongPress: {
                                onShowChatActions(card.id)
                            }
                        } else {
                            WelcomeResumeCompactCard(identifierPrefix: compactCardIdentifierPrefix, card: card, width: cardWidth) {
                                onOpenChat(card.id)
                            } onLongPress: {
                                onShowChatActions(card.id)
                            }
                        }
                        }
                        .overlay(alignment: .topTrailing) { if card.savedMemory == nil && !card.isActive { priorityPill(card) } }
                        // Web .resume-chat-large-card.active: light ring plus the corner Active pill.
                        .overlay {
                            if card.isActive {
                                RoundedRectangle(cornerRadius: WelcomeResumeCard.cornerRadius)
                                    .stroke(.white.opacity(0.85), lineWidth: 2).padding(-1)
                                    .allowsHitTesting(false).accessibilityHidden(true)
                            }
                        }
                        .overlay(alignment: .topLeading) { if card.isActive { StartRowActivePill() } }
                        .accessibilityValue(card.isActive ? AppStrings.startRowActiveCardLabel : "")
                        }
                    }
                    .transition(StartRowMotion.cardInsertion)
                    if !actions.isEmpty {
                        StartRowActionsTile(actions: actions, width: cardWidth, height: usesLargeCards ? 200 : 72)
                    } else if overflowCount > 0 {
                        OverflowCard(count: overflowCount, compact: !usesLargeCards)
                    }
                }
                .padding(.leading, sideInset)
                .padding(.trailing, .spacing12)
                .padding(.top, usesLargeCards ? 17.5 : 6)
                .padding(.bottom, usesLargeCards ? 17 : 6)
                .animation(StartRowMotion.animation(enabled: motionEnabled, reduceMotion: reduceMotion), value: rowEntryIDs)
            }
            // Keep the full shadow while halving the visible card-to-links gap.
            // The enclosing continuation region still bounds horizontal overflow.
            .scrollClipDisabled()
            .accessibilityIdentifier("welcome-chat-cards-carousel")
        }
        .frame(height: usesLargeCards ? 234.5 : 72)
        .task {
            do { try await Task.sleep(for: StartRowMotion.enableDelay) } catch { return }
            motionEnabled = true
        }
    }
}

// Web ActiveChat.svelte .resume-chat-draft-card: neutral label + preview,
// always compact even in the large continuation carousel; no category gradient.
struct WelcomeDraftCard: View {
    let card: WelcomeChatCardData
    let width: CGFloat
    let onTap: () -> Void
    let onLongPress: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing1) {
            Text(AppStrings.draftBadge).font(.omP).foregroundStyle(Color.grey60)
            Text(card.draftPreview ?? "").font(.omP).fontWeight(.medium)
                .foregroundStyle(Color.fontPrimary).lineLimit(3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .spacing8).padding(.vertical, .spacing5)
        .frame(width: width, alignment: .leading)
        .background(Color.grey10)
        .clipShape(RoundedRectangle(cornerRadius: .radius8))
        .contentShape(RoundedRectangle(cornerRadius: .radius8))
        .onLongPressGesture(minimumDuration: 0.6, perform: onLongPress)
        .onTapGesture(perform: onTap)
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("welcome-draft-card-\(card.id)")
        .accessibilityLabel([AppStrings.draftBadge, card.draftPreview ?? ""].joined(separator: " "))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: Text(AppStrings.openChat), onTap)
    }
}

struct WelcomeResumeCard: View {
    static let cornerRadius = CGFloat.radius8 + .spacing5

    /// Accessibility id prefix; Projects keeps its `project-card-` ids in the shared row.
    var identifierPrefix = "welcome-chat-card-"
    var badge: String? = nil
    var summaryLineLimit = 4
    var processing = false
    let card: WelcomeChatCardData
    let width: CGFloat
    let height: CGFloat
    let onTap: () -> Void
    let onLongPress: () -> Void
    @State private var suppressNextTap = false

    var body: some View {
        ZStack {
            if processing { Color.grey10 }
            else {
                WelcomeResumeCardBackground(category: card.category, iconName: card.iconName)
            }

            VStack(spacing: .spacing2) {
                if let badge {
                    Text(badge).font(.custom("Lexend Deca", size: 10.56).weight(.bold))
                        .foregroundStyle((processing ? Color.fontSecondary : Color.fontButton).opacity(0.94))
                        .padding(.vertical, (CGFloat.spacing1 + .spacing2) / 2)
                        .padding(.horizontal, (CGFloat.spacing3 + .spacing4) / 2)
                        .background(Color.grey100.opacity(0.18), in: Capsule())
                }
                if processing { ChatProcessingWheel().frame(width: 32, height: 32) }
                else { WelcomeCardIcon(name: card.iconName, size: 32) }

                Text(card.title)
                    .font(.custom("Lexend Deca", size: 16).weight(.bold))
                    .fontWeight(.bold)
                    .foregroundStyle(processing ? Color.fontPrimary : Color.white)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.82)

                if let summary = card.summary {
                    Text(summary)
                        .font(.custom("Lexend Deca", size: 12).weight(.medium))
                        .foregroundStyle((processing ? Color.fontSecondary : Color.white).opacity(0.85))
                        .multilineTextAlignment(.center)
                        .lineLimit(summaryLineLimit)
                }
            }
            .padding(.horizontal, .spacing12)
            .shadow(color: .black.opacity(0.28), radius: 4, x: 0, y: 1)

            if card.isPinned {
                Icon("pin", size: 16)
                    .foregroundStyle(.white)
                    .frame(width: 30, height: 30)
                    .background(.black.opacity(0.18))
                    .clipShape(Circle())
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                    .padding(.spacing4)
            }
        }
        .frame(width: width, height: height)
        .clipShape(RoundedRectangle(cornerRadius: Self.cornerRadius))
        .shadow(color: .black.opacity(0.18), radius: 16, x: 0, y: 8)
        .contentShape(RoundedRectangle(cornerRadius: Self.cornerRadius))
        .simultaneousGesture(
            LongPressGesture(minimumDuration: 0.6)
                .onEnded { _ in handleLongPress() }
        )
        .onTapGesture(perform: handleTap)
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("\(identifierPrefix)\(card.id)")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: Text(AppStrings.openChat), onTap)
        .help(Text(card.title))
        .accessibilityLabel([card.title, card.summary].compactMap { $0 }.joined(separator: ". "))
        .omCardHoverFeedback()
    }

    private func handleTap() {
        guard !suppressNextTap else {
            suppressNextTap = false
            return
        }
        onTap()
    }

    private func handleLongPress() {
        suppressNextTap = true
        onLongPress()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(250))
            suppressNextTap = false
        }
    }
}


/// The card keeps the category artwork in a fixed pose while idle.
private struct WelcomeResumeCardBackground: View {
    let category: String
    let iconName: String

    var body: some View {
        CategoryCardBackground(category: category, iconName: iconName)
            .accessibilityHidden(true)
    }
}

struct WelcomeResumeCompactCard: View {
    var identifierPrefix = "welcome-chat-compact-card-"
    let card: WelcomeChatCardData
    let width: CGFloat
    let onTap: () -> Void
    let onLongPress: () -> Void

    var body: some View {
        HStack(spacing: .spacing6) {
            WelcomeCardIcon(name: card.iconName, size: 18)
                .frame(width: 18, height: 18)

            Text(card.title)
                .font(.custom("Lexend Deca", size: 16).weight(.semibold))
                .foregroundStyle(.white.opacity(0.96))
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)

            if card.isPinned {
                Icon("pin", size: 14)
                    .foregroundStyle(.white.opacity(0.9))
                    .frame(width: 18, height: 18)
            }

            LucideNativeIcon("chevron-right", size: 16)
                .foregroundStyle(.white.opacity(0.88))
                .frame(width: 16, height: 16)
        }
        .padding(.horizontal, .spacing8)
        .padding(.vertical, .spacing5)
        .frame(width: width)
        .frame(minHeight: 44)
        .background(CategoryMapping.gradient(for: card.category))
        .clipShape(RoundedRectangle(cornerRadius: .radius8))
        .overlay(
            RoundedRectangle(cornerRadius: .radius8)
                .stroke(.white.opacity(0.14), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.16), radius: 12, x: 0, y: 8)
        .contentShape(RoundedRectangle(cornerRadius: .radius8))
        .overlay {
            #if os(iOS)
            WelcomeCardInteractionSurface(onTap: onTap, onLongPress: onLongPress)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            #else
            Color.clear
                .contentShape(RoundedRectangle(cornerRadius: .radius8))
                .onLongPressGesture(minimumDuration: 0.6, perform: onLongPress)
                .onTapGesture(perform: onTap)
            #endif
        }
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("\(identifierPrefix)\(card.id)")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: Text(AppStrings.openChat), onTap)
        .help(Text(card.title))
        .accessibilityLabel(card.title)
    }
}

#if os(iOS)
private struct WelcomeCardInteractionSurface: UIViewRepresentable {
    let onTap: () -> Void
    let onLongPress: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onTap: onTap, onLongPress: onLongPress)
    }

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = true
        view.isAccessibilityElement = false
        view.accessibilityElementsHidden = true

        let longPress = UILongPressGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handleLongPress(_:))
        )
        longPress.minimumPressDuration = 0.6
        longPress.cancelsTouchesInView = false
        longPress.delegate = context.coordinator

        let tap = UITapGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handleTap)
        )
        tap.cancelsTouchesInView = false
        tap.delegate = context.coordinator
        tap.require(toFail: longPress)

        view.addGestureRecognizer(longPress)
        view.addGestureRecognizer(tap)
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.onTap = onTap
        context.coordinator.onLongPress = onLongPress
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var onTap: () -> Void
        var onLongPress: () -> Void

        init(onTap: @escaping () -> Void, onLongPress: @escaping () -> Void) {
            self.onTap = onTap
            self.onLongPress = onLongPress
        }

        @objc func handleTap() {
            onTap()
        }

        @objc func handleLongPress(_ recognizer: UILongPressGestureRecognizer) {
            guard recognizer.state == .began else { return }
            onLongPress()
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }
    }
}
#endif

private struct CategoryCardBackground: View {
    let category: String
    let iconName: String

    var body: some View {
        GeometryReader { geo in
            ZStack {
                CategoryMapping.gradient(for: category)

                resumeOrb(color: CategoryMapping.orbColor(for: category), size: CGSize(width: 280, height: 240), opacity: 0.35)
                    .position(x: -20, y: 20)
                resumeOrb(color: CategoryMapping.orbColor(for: category), size: CGSize(width: 260, height: 220), opacity: 0.35)
                    .position(x: geo.size.width + 20, y: geo.size.height + 10)
                resumeOrb(color: CategoryMapping.orbColor(for: category), size: CGSize(width: 200, height: 180), opacity: 0.38)
                    .position(x: geo.size.width * 0.48, y: 50)

                decoIcon(size: 80, rotation: -15)
                    .position(x: 30, y: geo.size.height - 12)
                decoIcon(size: 80, rotation: 15)
                    .position(x: geo.size.width - 30, y: geo.size.height - 12)
            }
        }
        .clipped()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func resumeOrb(color: Color, size: CGSize, opacity: Double) -> some View {
        Ellipse()
            .fill(
                RadialGradient(
                    colors: [color, color, color.opacity(0)],
                    center: .center,
                    startRadius: 0,
                    endRadius: max(size.width, size.height) * 0.45
                )
            )
            .frame(width: size.width, height: size.height)
            .blur(radius: 22)
            .opacity(opacity)
    }

    private func decoIcon(size: CGFloat, rotation: Double) -> some View {
        WelcomeCardIcon(name: iconName, size: size)
            .opacity(0.3)
            .rotationEffect(.degrees(rotation))
    }
}

struct WelcomeCardIcon: View {
    let name: String
    let size: CGFloat

    var body: some View {
        LucideNativeIcon(name, size: size)
            .foregroundStyle(.white)
    }
}

struct LucideNativeIcon: View {
    let name: String
    let size: CGFloat

    init(_ name: String, size: CGFloat) {
        self.name = name
        self.size = size
    }

    var body: some View {
        #if os(iOS)
        if let image = UIImage(lucideId: name) ?? UIImage(lucideId: "message-square") {
            Image(uiImage: image)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            EmptyView()
        }
        #elseif os(macOS)
        if let image = NSImage.image(lucideId: name) ?? NSImage.image(lucideId: "message-square") {
            Image(nsImage: image)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            EmptyView()
        }
        #endif
    }
}

private struct OverflowCard: View {
    let count: Int
    let compact: Bool

    private var width: CGFloat {
        compact ? 60 : 92
    }

    private var height: CGFloat {
        compact ? 44 : 200
    }

    private var cornerRadius: CGFloat {
        compact ? 18 : .radius8
    }

    var body: some View {
        Text("+\(count)")
            .font(compact ? .omP : .omH3)
            .fontWeight(.bold)
            .foregroundStyle(Color.fontPrimary)
            .frame(width: width, height: height)
            .background(Color.grey10)
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius)
                    .stroke(Color.grey20, lineWidth: 1)
            )
            .accessibilityIdentifier(compact ? "welcome-chat-overflow-compact" : "welcome-chat-overflow-large")
    }
}

private struct WelcomeComposer: View {
    let speechDraftID: String
    let speechSupported: Bool
    @ObservedObject var modelHost: NativeComposerModelHost
    @ObservedObject var session: NativeComposerSession
    let availableHeight: CGFloat
    let compactKeyboardLayout: Bool
    @Binding var isActivated: Bool
    @Binding var isExpanded: Bool
    @Binding var isFocused: Bool
    let isAuthenticated: Bool
    let canSendAnonymously: Bool
    let piiMatches: [PIIMatch]
    let piiVerifying: Bool
    let anonymousAttachmentPending: Bool
    let isSubmitting: Bool
    let pendingComposerEmbeds: [ComposerPendingEmbed]
    let recordHintText: String?
    let recordAttemptActive: Bool
    let isOverlayActive: Bool
    let isRecordingOverlayActive: Bool
    @Binding var isAttachmentMenuPresented: Bool
    let onRemovePendingEmbed: (ComposerPendingEmbed) -> Void
    var piiNewMatchIds = Set<String>()
    var piiNotSentCount = 0
    let onExcludePII: (PIIMatch) -> Void
    let onNeverFlagPII: (PIIMatch) -> Void
    let onUndoAllPII: () -> Void
    let onSend: () -> Void
    let onOpenAuth: () -> Void
    let onBlockedAttachment: () -> Void
    let onAttachmentDataSelected: (Data?, String, WelcomeComposerPendingKind) -> Void
    let onLocation: () -> Void
    let onSketch: () -> Void
    let onCamera: () -> Void
    let onRecordStart: () -> Void
    let onRecordChanged: (DragGesture.Value) -> Void
    let onDismiss: () -> Void
    let overlayContent: AnyView?

    private var text: String { session.canonicalMarkdown }

    private var hasContent: Bool {
        WelcomeScreenState.shouldShowInFieldSendButton(inputText: text)
    }

    private var hasPendingComposerEmbeds: Bool {
        !pendingComposerEmbeds.isEmpty
    }

    private var hasComposerEmbedNodes: Bool {
        session.controller.document.nodes.contains { $0.kind == "embed" }
    }

    private var hasDraftContent: Bool {
        hasContent || hasPendingComposerEmbeds || hasComposerEmbedNodes
    }

    private var isOpen: Bool {
        hasContent || isFocused || isActivated || isExpanded || isOverlayActive || anonymousAttachmentPending || hasPendingComposerEmbeds
    }

    private var isDraftPreview: Bool {
        MessageComposerPresentation.showsDraftPreview(
            document: session.controller.document, isFocused: isFocused,
            isExpanded: isExpanded, hasActiveOverlay: isOverlayActive || recordAttemptActive || isAttachmentMenuPresented
        )
    }

    private var isSubmitBlocked: Bool {
        anonymousAttachmentPending || isSubmitting
    }

    private var shouldShowSendOrAuthButton: Bool {
        hasContent || anonymousAttachmentPending || hasPendingComposerEmbeds
    }

    private var expandedHeight: CGFloat {
        maximumViewportFieldHeight
    }

    private var overlayHeight: CGFloat {
        isRecordingOverlayActive
            ? ComposerRecordingOverlay.compactPanelHeight + (session.isDictating ? MessageComposerMetric.focusedEmptyHeight : 0)
            : min(400, maximumViewportFieldHeight)
    }

    private var maximumViewportFieldHeight: CGFloat {
        // Match the web fullscreen top gutter while retaining the native composer's bottom inset.
        MessageComposerMetric.welcomeMaximumFieldHeight(
            availableHeight: availableHeight, compactKeyboardLayout: compactKeyboardLayout)
    }

    private var responsiveFieldHeight: CGFloat {
        guard hasComposerEmbedNodes else { return MessageComposerMetric.expandedMinHeight }
        // Keep the complete 200pt card and its metadata above the 60pt action
        // reserve. The TextKit editor owns scrolling once three text lines are
        // visible; shrinking the outer field would instead cover the card with
        // the plus/model/audio/send row.
        return MessageComposerMetric.embedTextFieldMaxHeight
    }

    var body: some View {
        VStack(spacing: .spacing2) {
            if piiVerifying {
                ProgressView(AppStrings.enhancedPIIModelVerifying).font(.omXs)
                    .accessibilityIdentifier("composer-pii-verifying")
            }
            PIIWarningBanner(matches: piiMatches,
                             notSentCount: piiMatches.contains { piiNewMatchIds.contains($0.id) } ? piiNotSentCount : 0,
                             onUndoAll: onUndoAllPII)

            PIIHighlightStrip(matches: piiMatches, newMatchIds: piiNewMatchIds,
                              onNeverFlag: onNeverFlagPII, onExclude: onExcludePII)

            MessageComposerView(
                session: session,
                isFocused: $isFocused,
                compact: !isOpen || isDraftPreview,
                placeholder: AppStrings.typeMessage,
                compactHeight: 60,
                compactCornerRadius: 24,
                showActionButtonsWhenCompact: isOpen && !isDraftPreview,
                expandedMinHeight: isExpanded ? expandedHeight : (isOverlayActive ? overlayHeight : responsiveFieldHeight),
                maxWidth: MessageComposerMetric.mainAppMaxWidth,
                accessibilityHint: AppStrings.typeMessage,
                piiDecorations: ComposerPIIDecorations.nativeDecorations(
                    matches: piiMatches,
                    visibleText: session.controller.attributedString.string
                ),
                onExcludePII: { matchId in
                    if let match = piiMatches.first(where: { $0.id == matchId }) {
                        onExcludePII(match)
                    }
                },
                onSubmit: {
                    guard !isSubmitBlocked else { return }
                    (isAuthenticated || canSendAnonymously) ? onSend() : onOpenAuth()
                },
                inlineFieldContent: nil,
                overlayAtBottom: isRecordingOverlayActive && session.isDictating,
                idleFieldContent: !isOpen && !isDraftPreview ? idleFieldControls : nil,
                showsDraftPreview: isDraftPreview,
                draftPreviewMicrophone: AnyView(recordGestureButton),
                onRestoreDraft: { isActivated = true; isFocused = true },
                preFieldContent: { EmptyView() },
                overlayContent: {
                    if let overlayContent {
                        overlayContent
                    }
                },
                actionButtons: {
                    GeometryReader { actionGeometry in
                        ComposerAttachmentActionRow(viewportWidth: actionGeometry.size.width,
                            onDrawing: onSketch, onLocation: onLocation, onCamera: onCamera,
                            onFiles: { if isAuthenticated { isAttachmentMenuPresented = true } else { onBlockedAttachment() } },
                            model: { NativeComposerModelHostView(host: modelHost, viewportWidth: actionGeometry.size.width) }, speech: { ComposerSpeechHostView(chatID: speechDraftID, supported: speechSupported) }, record: { recordActionControls }, submit: {
                        if shouldShowSendOrAuthButton {
                            MessageComposerSendButton(
                                title: (isAuthenticated || canSendAnonymously) ? AppStrings.sendAction : AppStrings.signUp,
                                disabled: isSubmitBlocked
                            ) {
                                guard !isSubmitBlocked else { return }
                                (isAuthenticated || canSendAnonymously) ? onSend() : onOpenAuth()
                            }
                        }
                            })
                            .background {
                                AttachmentPicker(isPresented: $isAttachmentMenuPresented,
                                    onImageSelected: { data, name in onAttachmentDataSelected(data, name, .image) },
                                    onFileSelected: { data, name in onAttachmentDataSelected(data, name, .file) }, externalFilesOnly: true)
                            }
                    }.frame(height: 56).transition(.opacity)
                }
            )
            .environment(\.composerFieldMaximumHeight, maximumViewportFieldHeight)
            .environment(\.composerFullscreen, isExpanded)
            .simultaneousGesture(
                TapGesture().onEnded {
                    guard !isOverlayActive, !isDraftPreview, !recordAttemptActive else { return }
                    isActivated = true
                    isFocused = true
                }
            )
            .environment(\.composerFullscreenControlHandler,
                ComposerFullscreenControlHandler(isEnabled: overlayContent == nil, action: {
                    isExpanded.toggle()
                    // The field changes size, but the existing insertion point
                    // remains active after AppKit handles the button click.
                    Task { @MainActor in
                        await Task.yield()
                        isFocused = true
                    }
                }))
            if (isFocused || isActivated || isExpanded) && !isOverlayActive && !isDraftPreview {
                Button {
                    onDismiss()
                } label: {
                    ComposerDismissLabel(title: hasDraftContent ? AppStrings.save : AppStrings.cancel)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("new-chat-draft-dismiss-button")
                .padding(.top, .spacing3)
                .transition(.opacity)
            }
        }
        .frame(maxWidth: 629)
        .padding(.horizontal, .spacing5)
        .padding(.bottom, compactKeyboardLayout ? 0 : .spacing10)
        .animation(.easeInOut(duration: 0.2), value: isOpen)
        .animation(.easeInOut(duration: 0.2), value: hasContent)
    }

    private var recordActionControls: some View {
        // Guidance must not occupy the speech/microphone/Send action lane.
        // Keep the same record control mounted as hint visibility changes.
        recordGestureButton
            .overlay(alignment: .topTrailing) {
                if let recordHintText {
                    Text(recordHintText)
                        .font(.omXs)
                        .fontWeight(.medium)
                        .foregroundStyle(Color.fontTertiary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(.bottom, .spacing2)
                        // A zero-height anchor on the control's top edge: the
                        // hint grows upward, clear of the action lane.
                        .frame(height: 0, alignment: .bottom)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                        .accessibilityIdentifier("press-hold-label")
                }
            }
    }

    private var recordGestureButton: some View {
        Button(action: onRecordStart) {
            Icon("recordaudio", size: 25)
                .foregroundStyle(recordAttemptActive ? AnyShapeStyle(Color.error) : AnyShapeStyle(LinearGradient.primary))
                .frame(width: 25, height: 25)
        }
        .buttonStyle(.plain)
        .contentShape(Circle())
        .simultaneousGesture(
            DragGesture(minimumDistance: 0)
                .onChanged(onRecordChanged)
                .onEnded { _ in }
        )
        .help(Text(AppStrings.recordAudio))
        .accessibilityLabel(AppStrings.recordAudio)
        .accessibilityIdentifier("record-audio-button")
    }

    // Web MessageInput.svelte shows these controls while its empty action row is hidden.
    // Spec: specifications/features/message-input/specification.yml (message-input.actions.visibility).
    private var idleFieldControls: AnyView {
        AnyView(ComposerIdleFieldControls { recordGestureButton })
    }
}

// InspirationCard is defined in DailyInspirationView.swift — matches
// DailyInspirationBanner.svelte gradient card with living gradient orbs,
// category-specific gradient, mate profile, phrase text, and CTA.

#if DEBUG
/// A leaf probe keeps sampling out of the shell's state and body invalidation.
/// Available only for explicit read-only account verification in Simulator.
private struct NativeReadOnlyResponsivenessProbe: View {
    let accountID: String?
    let serverKind: String
    let selectedChatID: String?
    let searchVisible: Bool
    let sidebarVisible: Bool
    let populatedSidebarRows: Int
    @State private var shellMountUptimeMS: Int?
    @State private var firstRowReadyUptimeMS: Int?
    @State private var tenRowsReadyUptimeMS: Int?

    var body: some View {
        snapshotView
            .onAppear {
                if shellMountUptimeMS == nil {
                    shellMountUptimeMS = Int(ProcessInfo.processInfo.systemUptime * 1_000)
                }
            }
            .onChange(of: populatedSidebarRows, initial: true) { _, count in
                let now = Int(ProcessInfo.processInfo.systemUptime * 1_000)
                if count > 0, firstRowReadyUptimeMS == nil { firstRowReadyUptimeMS = now }
                if count >= 10, tenRowsReadyUptimeMS == nil { tenRowsReadyUptimeMS = now }
            }
    }

    @ViewBuilder private var snapshotView: some View {
        #if os(iOS)
        NativeReadOnlyMetricSnapshot(snapshot: { metrics })
            .frame(width: 1, height: 1)
        #else
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in
            Color.clear.frame(width: 1, height: 1)
                .accessibilityElement(children: .ignore)
                .accessibilityIdentifier("read-only-responsiveness-metrics")
                .accessibilityLabel(metrics)
                .allowsHitTesting(false)
        }
        #endif
    }

    private var metrics: String {
        let frames = NativePerformanceMonitor.shared.summary()
        let identity = accountID.map {
            SHA256.hash(data: Data($0.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        } ?? "none"
        let route = selectedChatID.map {
            SHA256.hash(data: Data($0.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        } ?? "none"
        return "account-hash=\(identity);server-kind=\(serverKind);route-hash=\(route);search-visible=\(searchVisible);sidebar-visible=\(sidebarVisible);sidebar-populated-rows=\(populatedSidebarRows);app-entry-uptime-ms=\(NativeStartupBenchmark.appEntryUptimeMS);shell-mount-uptime-ms=\(shellMountUptimeMS ?? 0);sidebar-first-row-uptime-ms=\(firstRowReadyUptimeMS ?? 0);sidebar-ten-rows-uptime-ms=\(tenRowsReadyUptimeMS ?? 0);\(NativeStartupBenchmark.stageFields);scope-setup-ms=\(NativeStartupBenchmark.scopeSetupDurationMS);scope-pending-count-ms=\(NativeStartupBenchmark.scopePendingCountDurationMS);samples=\(frames["sample_count"] ?? 0);average-fps=\(frames["average_fps"] ?? 0);worst-frame-ms=\(frames["worst_frame_ms"] ?? 0);jank-count=\(frames["jank_count"] ?? 0);session-worst-frame-ms=\(frames["session_worst_frame_ms"] ?? 0);session-hang-count=\(frames["session_hang_count"] ?? 0);session-hangs-ms=\(frames["session_hangs_ms"] ?? "")"
    }
}

#if os(iOS)
/// Read live sampled counters only when AX requests them, with no periodic
/// rendering. Identity and route remain hashed by the existing probe formatter.
private struct NativeReadOnlyMetricSnapshot: UIViewRepresentable {
    let snapshot: () -> String

    func makeUIView(context: Context) -> ProbeView {
        let view = ProbeView()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = true
        view.accessibilityIdentifier = "read-only-responsiveness-metrics"
        view.backgroundColor = .clear
        view.snapshot = snapshot
        return view
    }

    func updateUIView(_ uiView: ProbeView, context: Context) { uiView.snapshot = snapshot }

    final class ProbeView: UIView {
        var snapshot: (() -> String)?
        override var accessibilityLabel: String? {
            get { snapshot?() ?? super.accessibilityLabel }
            set { super.accessibilityLabel = newValue }
        }
    }
}
#endif

#endif
