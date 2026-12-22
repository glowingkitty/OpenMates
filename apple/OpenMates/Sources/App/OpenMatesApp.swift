// Specification: specifications/features/apple-task-board-interactions/specification.yml
// Assertions: apple-task-board.new-task-shortcuts
// OpenMates native Apple app entry point.
// Universal app targeting iOS, iPadOS, and macOS via SwiftUI multiplatform.
// Wires up auth, push notifications, font registration, and WebSocket lifecycle.
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.persistence.client-encrypted, chats.streaming.progressive-presentation, chats.layout.responsive-history
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.open.local-first-coherent
// Specification: specifications/features/message-input/specification.yml
// Assertions: message-input.focus.parent-state
// Specification: specifications/features/issue-reporting/specification.yml
// Assertions: issue-reporting.logs.role-aware-forwarding, issue-reporting.logs.apple-startup-pilot
// Specification: specifications/architecture/client-core/specification.yml
// Assertions: client-core.viewmodel.capability-contract

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/enter_message/MessageInput.svelte
//          frontend/packages/ui/src/components/chats/Chat.svelte
// CSS:     frontend/packages/ui/src/styles/fields.css
//          frontend/packages/ui/src/styles/chat.css
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift, GradientTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI
import SwiftData
#if os(iOS)
import UIKit
#elseif os(macOS)
import UniformTypeIdentifiers
#endif

struct AppWindowLaunchCommand: Codable, Hashable {
    enum Action: String, Codable, Hashable {
        case newWindow
        case newChat
    }

    let id: String
    let action: Action

    init(action: Action, id: String = UUID().uuidString) {
        self.id = id
        self.action = action
    }

    static func newWindow() -> AppWindowLaunchCommand {
        AppWindowLaunchCommand(action: .newWindow)
    }

    static func newChat() -> AppWindowLaunchCommand {
        AppWindowLaunchCommand(action: .newChat)
    }
}

enum AppQuickAction: String {
    case newTask
    case ask
    case recordRequest
    case askAboutPhoto
    case search
    case incognitoAsk
}

#if os(iOS)
extension AppQuickAction {
    static let newTaskType = "org.openmates.new-task"
    static let askType = "org.openmates.ask"
    static let legacyNewChatType = "org.openmates.newchat"
    static let recordRequestType = "org.openmates.record-request"
    static let askAboutPhotoType = "org.openmates.ask-about-photo"
    static let searchType = "org.openmates.search"
    static let incognitoAskType = "org.openmates.incognito-ask"

    var shortcutType: String {
        switch self {
        case .newTask:
            return Self.newTaskType
        case .ask:
            return Self.askType
        case .recordRequest:
            return Self.recordRequestType
        case .askAboutPhoto:
            return Self.askAboutPhotoType
        case .search:
            return Self.searchType
        case .incognitoAsk:
            return Self.incognitoAskType
        }
    }

    @MainActor
    static var shortcutItems: [UIApplicationShortcutItem] {
        [
            UIApplicationShortcutItem(
                type: AppQuickAction.newTask.shortcutType,
                localizedTitle: AppStrings.tasksNew,
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "checklist"),
                userInfo: nil
            ),
            UIApplicationShortcutItem(
                type: AppQuickAction.ask.shortcutType,
                localizedTitle: AppStrings.quickActionAsk,
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "square.and.pencil"),
                userInfo: nil
            ),
            UIApplicationShortcutItem(
                type: AppQuickAction.recordRequest.shortcutType,
                localizedTitle: AppStrings.quickActionRecordRequest,
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "mic"),
                userInfo: nil
            ),
            UIApplicationShortcutItem(
                type: AppQuickAction.askAboutPhoto.shortcutType,
                localizedTitle: AppStrings.quickActionAskAboutPhoto,
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "camera"),
                userInfo: nil
            ),
            UIApplicationShortcutItem(
                type: AppQuickAction.search.shortcutType,
                localizedTitle: AppStrings.search,
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "magnifyingglass"),
                userInfo: nil
            ),
            UIApplicationShortcutItem(
                type: AppQuickAction.incognitoAsk.shortcutType,
                localizedTitle: AppStrings.quickActionIncognitoAsk,
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "eye.slash"),
                userInfo: nil
            )
        ]
    }
}
#endif

@MainActor
final class AppQuickActionCenter {
    static let shared = AppQuickActionCenter()

    private var pendingAction: AppQuickAction?
    private let notificationCenter: NotificationCenter

    init(notificationCenter: NotificationCenter = .default) {
        self.notificationCenter = notificationCenter
    }

    func perform(_ action: AppQuickAction) {
        pendingAction = action
        notificationCenter.post(
            name: .quickActionReceived,
            object: nil,
            userInfo: ["action": action.rawValue]
        )
    }

    func consumePendingAction() -> AppQuickAction? {
        let action = pendingAction
        pendingAction = nil
        return action
    }

    func clearPendingAction(_ action: AppQuickAction) {
        if pendingAction == action {
            pendingAction = nil
        }
    }
}

struct SharedSocketWindowOwnership {
    private(set) var windowIDs: [UUID] = []
    private(set) var reconnectWorkCount = 0
    var hasReconnected: Bool { reconnectWorkCount > 1 }
    private(set) var visibleWindowIDs = Set<UUID>()
    private(set) var keyWindowIDs = Set<UUID>()

    /// Session grants change independently from mounted window lifetimes.
    mutating func resetSessionWork() { reconnectWorkCount = 0 }

    mutating func register(_ id: UUID) {
        if !windowIDs.contains(id) { windowIDs.append(id) }
    }

    mutating func unregister(_ id: UUID) {
        windowIDs.removeAll { $0 == id }
        visibleWindowIDs.remove(id)
        keyWindowIDs.remove(id)
    }

    mutating func updateVisibility(_ id: UUID, isVisible: Bool, isKey: Bool) {
        guard windowIDs.contains(id) else { return }
        if isVisible { visibleWindowIDs.insert(id) } else { visibleWindowIDs.remove(id) }
        if isVisible && isKey { keyWindowIDs.insert(id) } else { keyWindowIDs.remove(id) }
    }

    func ownsSharedSync(_ id: UUID) -> Bool { windowIDs.first == id }

    mutating func claimReconnectWork(_ id: UUID) -> Bool {
        guard ownsSharedSync(id) else { return false }
        reconnectWorkCount += 1
        return true
    }
}

@MainActor
final class AppSessionCoordinator: ObservableObject {
    static let shared = AppSessionCoordinator()

    let chatStore = ChatStore()
    let webSocketManager = WebSocketManager()

    lazy var modelPreferences = ModelPreferenceAppRuntime(socket: webSocketManager, store: chatStore,
        directory: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("OpenMates/ModelPreferences", isDirectory: true))

    private var offlineBridgeStorage: OfflineSyncBridge?
    private var didLoadFromDisk = false
    private var didStartNetworkMonitoring = false
    private var didConfigureDrafts = false
    private var windowOwnership = SharedSocketWindowOwnership()
    @Published var isInitialSyncComplete = false
    #if DEBUG
    @Published var debugLastAnnouncedActiveChat = "unannounced"
    #endif

    var hasLoadedAuthenticatedRuntime: Bool { didLoadFromDisk }

    func registerWindow(_ id: UUID) {
        windowOwnership.register(id)
    }

    func unregisterWindow(_ id: UUID) {
        windowOwnership.unregister(id)
    }

    func updateWindowVisibility(_ id: UUID, isVisible: Bool, isKey: Bool) {
        windowOwnership.updateVisibility(id, isVisible: isVisible, isKey: isKey)
    }

    var hasVisibleChatWindow: Bool { !windowOwnership.visibleWindowIDs.isEmpty }
    var hasKeyChatWindow: Bool { !windowOwnership.keyWindowIDs.isEmpty }

    func ownsSharedSync(_ id: UUID) -> Bool {
        windowOwnership.ownsSharedSync(id)
    }

    /// Returns whether this owner's connection is a reconnect. A non-owner
    /// receives nil and leaves shared transport recovery to the owner window.
    func claimSharedReconnectWork(_ id: UUID) -> Bool? {
        guard windowOwnership.claimReconnectWork(id) else { return nil }
        return windowOwnership.hasReconnected
    }

    private init() {
        webSocketManager.configureRecoveryCoordinator(ChatCompletionRecoveryCoordinator(
            transport: webSocketManager,
            chatStore: chatStore
        ))
        webSocketManager.configureEmbedStreamCoordinator(ChatEmbedStreamCoordinator(
            transport: webSocketManager,
            chatStore: chatStore
        ))
    }

    func prepareAuthenticatedRuntime(lastOpenedChatId: String?) -> OfflineSyncBridge {
        AssistantSpeechAppRuntime.shared.configure(store: chatStore, socket: webSocketManager)
        let bridge = offlineBridge()
        chatStore.setBridge(bridge)

        if !didLoadFromDisk {
            bridge.loadFromDisk(lastOpenedChatId: lastOpenedChatId)
            didLoadFromDisk = true
        }

        if !didStartNetworkMonitoring {
            bridge.startNetworkMonitoring()
            didStartNetworkMonitoring = true
        }

        return bridge
    }

    func configureDraftsIfNeeded() {
        guard !didConfigureDrafts, let bridge = offlineBridgeStorage else { return }
        DraftService.shared.configure(chatStore: chatStore, draftOnlyCleanup: bridge)
        didConfigureDrafts = true
    }

    func resetTransientRuntime() {
        AssistantSpeechAppRuntime.shared.reset()
        // Invalidate stream readers/producers before clearing or replacing the
        // account store. The token changes synchronously; actor cleanup is fenced.
        StreamingClient.shared.resetSession()
        modelPreferences.stop()
        offlineBridgeStorage?.stopSession()
        offlineBridgeStorage = nil
        didStartNetworkMonitoring = false
        webSocketManager.disconnect()
        webSocketManager.recoveryCoordinator?.reset()
        chatStore.clearInMemory()
        didLoadFromDisk = false
        didConfigureDrafts = false
        isInitialSyncComplete = false
        // Keep mounted windows registered through logout/account replacement.
        // OfflineStore scope and transport generations fence old account work.
        windowOwnership.resetSessionWork()
    }

    func markRecoveryInitialSyncReady() async {
        await webSocketManager.markRecoveryInitialSyncReady()
    }

    private func offlineBridge() -> OfflineSyncBridge {
        if let offlineBridgeStorage {
            return offlineBridgeStorage
        }
        let hasCoreHistory = CoreSession.shared != nil
        webSocketManager.usesCoreStartupHistory = hasCoreHistory
        let bridge = OfflineSyncBridge(chatStore: chatStore, wsManager: webSocketManager, usesCoreStartupHistory: hasCoreHistory)
        offlineBridgeStorage = bridge
        return bridge
    }
}

/// The native interface's client runtime: the client core, its chat list and
/// window, chat actions and drafts. Started once, at launch or on a switch back
/// from the web interface.
@MainActor
enum NativeInterfaceRuntime {
    private(set) static var isLaunched = false

    static func launchIfNeeded() {
        guard !isLaunched else { return }
        isLaunched = true
        // The client core, its cache and its listener exist from app start,
        // and so do its chat list, which holds the cached list before the network,
        // and its chat window, the message source of the open chat, and its chat
        // actions (send, edit, stop, delete, fork), which stream into that window,
        // and its composer drafts (save, clear).
        #if OPENMATES_CORE_TEST_SUPPORT
        // UI-test fixtures: the core starts over seeded rows; `launch()` keeps it.
        _ = CoreUITestSeed.launchIfRequested()
        #endif
        CoreSession.launch()
        CoreChatList.launch()
        CoreChatWindow.launch()
        CoreChatActions.launch()
        CoreDrafts.launch()
        #if OPENMATES_CORE_TEST_SUPPORT
        CoreUITestSeed.startIfLaunched()
        #endif
        #if DEBUG && os(iOS)
        // Realistic chat-open benchmark probe; waits for the first window itself.
        Task { @MainActor in DevChatOpenProbe.shared.installIfRequested() }
        #endif
    }
}

/// Language refresh can suspend on the network independently of session restore.
@MainActor
enum NativeAppStartup {
    static func run(restoreSession: @MainActor @Sendable () async -> Void,
                    refreshTranslations: @escaping @MainActor @Sendable () async -> Void) async {
        async let refresh: Void = refreshTranslations()
        await restoreSession()
        await refresh
    }
}

#if DEBUG
/// Fixed monotonic stages for the opt-in startup measurement.
@MainActor
enum NativeStartupBenchmark {
    enum Stage: String, CaseIterable, Hashable {
        case appInitFinished = "app-init-finished"
        case rootTaskStarted = "root-task-started"
        case coreStartInvoked = "core-start-invoked"
        case cachedChatListReceived = "cached-chat-list-received"
        case cachedProfileReady = "cached-profile-ready"
        case cachedScopeActivated = "cached-scope-activated"
        case freshProfileReady = "fresh-profile-ready"
        case freshScopeActivated = "fresh-scope-activated"
        case mainShellInit = "main-shell-init"
    }

    static let isEnabled = ProcessInfo.processInfo.arguments.contains("--ui-test-startup-chat-readiness")
    static let appEntryUptimeMS = Int(ProcessInfo.processInfo.systemUptime * 1_000)
    static var scopeSetupDurationMS = -1
    static var scopePendingCountDurationMS = -1
    private static var stageUptimeMS: [Stage: Int] = [:]

    static func mark(_ stage: Stage) {
        guard isEnabled, stageUptimeMS[stage] == nil else { return }
        stageUptimeMS[stage] = Int(ProcessInfo.processInfo.systemUptime * 1_000)
    }

    /// The kernel's start time of this process on the uptime clock, so launch
    /// timings include dyld and static initialisation like a user's tap on the icon.
    static let processStartUptimeMS: Int = {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0 else { return 0 }
        let start = info.kp_proc.p_un.__p_starttime
        let startSeconds = Double(start.tv_sec) + Double(start.tv_usec) / 1_000_000
        let age = Date().timeIntervalSince1970 - startSeconds
        return Int((ProcessInfo.processInfo.systemUptime - age) * 1_000)
    }()

    /// First committed frames, recorded one main-queue turn after SwiftUI shows the view.
    private static var firstRowFrameUptimeMS = 0
    private static var firstMessageFrameUptimeMS = 0
    private static var tappedChatID: String?
    private static var tapUptimeMS = 0
    private static var tapReadableUptimeMS = 0
    /// After a tap: the chat view's history task began, then its `loadChat` call.
    private static var tapHistoryTaskUptimeMS = 0
    private static var tapLoadChatUptimeMS = 0

    static func historyTaskStarted(chatID: String) {
        guard isEnabled, tappedChatID == chatID, tapHistoryTaskUptimeMS == 0 else { return }
        tapHistoryTaskUptimeMS = nowMS
    }

    static func loadChatStarted(chatID: String) {
        guard isEnabled, tappedChatID == chatID, tapLoadChatUptimeMS == 0 else { return }
        tapLoadChatUptimeMS = nowMS
    }

    static func rowAppeared() {
        guard isEnabled, firstRowFrameUptimeMS == 0 else { return }
        DispatchQueue.main.async { if firstRowFrameUptimeMS == 0 { firstRowFrameUptimeMS = nowMS } }
    }

    static func messageAppeared(chatID: String) {
        guard isEnabled else { return }
        let needsFirst = firstMessageFrameUptimeMS == 0
        let needsTap = tapReadableUptimeMS == 0 && tappedChatID == chatID
        guard needsFirst || needsTap else { return }
        DispatchQueue.main.async {
            if firstMessageFrameUptimeMS == 0 { firstMessageFrameUptimeMS = nowMS }
            if tapReadableUptimeMS == 0, tappedChatID == chatID { tapReadableUptimeMS = nowMS }
        }
    }

    /// A deliberate sidebar selection; the next message frame of that chat ends it.
    static func chatTapped(_ chatID: String) {
        guard isEnabled else { return }
        tappedChatID = chatID
        tapUptimeMS = nowMS
        tapReadableUptimeMS = 0
        tapHistoryTaskUptimeMS = 0
        tapLoadChatUptimeMS = 0
    }

    private static var nowMS: Int { Int(ProcessInfo.processInfo.systemUptime * 1_000) }

    static var stageFields: String {
        (Stage.allCases.map { "\($0.rawValue)-uptime-ms=\(stageUptimeMS[$0] ?? 0)" } + [
            "process-start-uptime-ms=\(processStartUptimeMS)",
            "first-row-frame-uptime-ms=\(firstRowFrameUptimeMS)",
            "first-message-frame-uptime-ms=\(firstMessageFrameUptimeMS)",
            "tap-uptime-ms=\(tapUptimeMS)",
            "tap-readable-uptime-ms=\(tapReadableUptimeMS)",
            "tap-history-task-uptime-ms=\(tapHistoryTaskUptimeMS)",
            "tap-load-chat-uptime-ms=\(tapLoadChatUptimeMS)",
        ]).joined(separator: ";")
    }
}

/// Unit-test host startup is not a product session. UI tests launch the product
/// in a separate app process and retain its normal explicit fixture/auth flows.
enum NativeUnitTestHostPolicy {
    static func suppressAutomaticStartup(environment: [String: String],
        loadedBundlePaths: [String], hasXCTestCase: Bool) -> Bool {
        loadedBundlePaths.contains { URL(fileURLWithPath: $0).lastPathComponent == "OpenMatesTests.xctest" }
            || (environment["XCTestConfigurationFilePath"] != nil && hasXCTestCase)
    }
    static var isUnitTestHost: Bool {
        suppressAutomaticStartup(environment: ProcessInfo.processInfo.environment,
            loadedBundlePaths: Bundle.allBundles.map { $0.bundleURL.path },
            hasXCTestCase: NSClassFromString("XCTestCase") != nil)
    }
}
#endif

@main
struct OpenMatesApp: App {
    private static let mainWindowID = "openmates-main-window"

    @StateObject private var authManager = AuthManager()
    @StateObject private var themeManager = ThemeManager()
    @StateObject private var pushManager = PushNotificationManager.shared
    @StateObject private var locManager = LocalizationManager.shared
    @StateObject private var offlineStore = OfflineStore.shared
    @StateObject private var interfaceSettings = AppInterfaceSettings.shared

    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    #elseif os(macOS)
    @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @Environment(\.openWindow) private var openWindow
    #endif

    init() {
        NativeStartupTimings.beginLaunch()
        defer { NativeStartupTimings.mark(.appInitFinished) }
        #if os(iOS)
        WebShellLaunchTimes.mark(.appInit)
        #endif
        #if DEBUG
        if NativeStartupBenchmark.isEnabled {
            _ = NativeStartupBenchmark.appEntryUptimeMS
            _ = NativeStartupBenchmark.processStartUptimeMS
        }
        // Seeded UI performance runs sample the main thread too (synthetic data,
        // symbol-only stacks); CI keeps the files beside the run's results.
        if NativeStartupBenchmark.isEnabled || ProcessInfo.processInfo.arguments.contains("--ui-test-main-thread-samples") {
            #if os(iOS) || os(macOS)
            #if arch(arm64)
            NativeMainThreadSampler.start(appEntryMS: NativeStartupBenchmark.appEntryUptimeMS)
            #endif
            #endif
        }
        defer { NativeStartupBenchmark.mark(.appInitFinished) }
        #endif
        FontRegistration.registerFonts()
        #if DEBUG
        // Isolated component fixtures must not start account telemetry.
        if DevPreviewLaunchConfiguration.current != nil || NativeUnitTestHostPolicy.isUnitTestHost { return }
        #endif
        // The client core, its cache and its listener exist from app start,
        // and so do its chat list, which holds the cached list before the network,
        // and its chat window, the message source of the open chat, and its chat
        // actions (send, edit, stop, delete, fork), which stream into that window,
        // and its composer drafts (save, clear).
        // The web interface (TASK-4146) runs the web app's own client; the native
        // client core starts only for the native interface or a switch back to it.
        if AppInterfaceSettings.launchMode() == .native {
            NativeInterfaceRuntime.launchIfNeeded()
        }
        // Hang reports stay on in both interfaces so they can be compared.
        NativeMetricKitReporter.shared.start()
    }

    @SceneBuilder
    var body: some Scene {
        mainWindowScene

        #if os(macOS)
        quickCaptureMenuBarScene
        #endif
    }

    /// Administrators forward all-level metadata diagnostics by default (web
    /// admin mode); everyone else stays on warn/error default telemetry.
    private static func syncAdminLogForwarding(isAdmin: Bool) {
        if isAdmin {
            NativeLogForwarder.shared.startAdminForwarding()
        } else {
            NativeLogForwarder.shared.stopAdminForwarding()
        }
    }

    private var windowColorScheme: ColorScheme? {
        #if DEBUG
        // The isolated fixture owns its theme, including URL-driven changes.
        // The saved account preference must not override that comparison state.
        if DevPreviewLaunchConfiguration.current != nil { return nil }
        #endif
        // The web page owns its theme in the web interface; the shell follows it.
        if interfaceSettings.mode == .web { return nil }
        return themeManager.resolvedScheme
    }

    @SceneBuilder
    private var mainWindowScene: some Scene {
        WindowGroup(id: Self.mainWindowID, for: AppWindowLaunchCommand.self) { launchCommand in
            RootView(launchCommand: launchCommand.wrappedValue)
                .environmentObject(authManager)
                .environmentObject(themeManager)
                .environmentObject(pushManager)
                .environmentObject(locManager)
                .environmentObject(offlineStore)
                .preferredColorScheme(windowColorScheme)
                .environment(\.layoutDirection, locManager.currentLanguage.layoutDirection)
                .task {
                    #if DEBUG
                    // Includes invalid preview configuration: show its error instead
                    // of accidentally restoring the real account behind the fixture.
                    guard DevPreviewLaunchConfiguration.current == nil,
                          !NativeUnitTestHostPolicy.isUnitTestHost else { return }
                    #endif
                    #if DEBUG
                    NativeStartupBenchmark.mark(.rootTaskStarted)
                    #endif
                    NativeStartupTimings.mark(.rootTaskStarted)
                    NativeDiagnostics.info("Apple app runtime starting", category: "app_lifecycle")
                    NativePerformanceMonitor.shared.startSampling()
                    #if DEBUG
                    if ProcessInfo.processInfo.arguments.contains("--openmates-keychain-self-test") {
                        KeychainHelper.debugSelfTest()
                    }
                    #endif
                    guard interfaceSettings.mode == .native else {
                        await locManager.restoreSavedLanguage()
                        return
                    }
                    await NativeAppStartup.run(
                        restoreSession: { [authManager] in await authManager.checkSession() },
                        refreshTranslations: { [locManager] in await locManager.restoreSavedLanguage() })
                }
                .onChange(of: interfaceSettings.mode) { _, mode in
                    // Switching back to native mid-session starts its runtime and restores its session.
                    guard mode == .native, !NativeInterfaceRuntime.isLaunched else { return }
                    NativeInterfaceRuntime.launchIfNeeded()
                    Task { await authManager.checkSession() }
                }
                .onChange(of: authManager.state) { _, newState in
                    #if DEBUG
                    guard DevPreviewLaunchConfiguration.current == nil,
                          !NativeUnitTestHostPolicy.isUnitTestHost else { return }
                    #endif
                    if case .authenticated = newState {
                        NativeLogForwarder.shared.startDefaultTelemetry()
                        Self.syncAdminLogForwarding(isAdmin: authManager.currentUser?.isAdmin == true)
                        Task {
                            await NativeLogForwarder.shared.syncActiveDebugSession()
                        }
                        Task {
                            let _ = await pushManager.requestPermission()
                        }
                        // Sync language from user profile
                        if let lang = authManager.currentUser?.language,
                           let supported = SupportedLanguage.from(code: lang),
                           supported != locManager.currentLanguage {
                            Task { await locManager.setLanguage(supported) }
                        }
                    } else {
                        NativeLogForwarder.shared.stopDefaultTelemetry()
                        NativeLogForwarder.shared.stopDebugSession()
                        NativeLogForwarder.shared.stopAdminForwarding()
                    }
                }
                .onChange(of: authManager.currentUser?.isAdmin == true) { _, isAdmin in
                    #if DEBUG
                    guard DevPreviewLaunchConfiguration.current == nil,
                          !NativeUnitTestHostPolicy.isUnitTestHost else { return }
                    #endif
                    guard case .authenticated = authManager.state else { return }
                    Self.syncAdminLogForwarding(isAdmin: isAdmin)
                }
                #if os(macOS)
                .modifier(AppWindowCommandInstaller {
                    openWindow(id: Self.mainWindowID, value: $0)
                })
                #endif
        }
        #if os(macOS)
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentMinSize)
        .defaultSize(width: 1200, height: 800)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button(AppStrings.newWindow) {
                    AppWindowCommandCenter.shared.openNewWindow()
                }
                .keyboardShortcut("n", modifiers: .command)

                Button(AppStrings.newChat) {
                    AppWindowCommandCenter.shared.openNewChatWindow()
                }
                .keyboardShortcut("n", modifiers: [.command, .shift])

                Button(AppStrings.tasksNew) {
                    AppWindowCommandCenter.shared.openNewTask()
                }
                .keyboardShortcut("t", modifiers: [.command, .shift])
            }
            CommandGroup(after: .appVisibility) {
                Button(AppStrings.settingsIncognito) {
                    NotificationCenter.default.post(name: .toggleIncognito, object: nil)
                }
                .keyboardShortcut("i", modifiers: [.command, .shift])
            }
        }
        #endif
    }

    #if os(macOS)
    private var quickCaptureMenuBarScene: some Scene {
        MenuBarExtra {
            MacMenuBarQuickCaptureView()
                .environmentObject(authManager)
                .environmentObject(locManager)
                .frame(width: 430)
                .modifier(AppWindowCommandInstaller {
                    openWindow(id: Self.mainWindowID, value: $0)
                })
        } label: {
            OpenMatesMenuBarGlyph()
                .frame(width: 18, height: 18)
                .accessibilityLabel(AppStrings.openMatesName)
        }
        .menuBarExtraStyle(.window)
    }
    #endif
}

// Pure window-selection policy is shared so the iOS unit target also verifies it.
enum MacMainWindowPolicy {
    static let identifier = "openmates.main-window"
    // iPhone 4's logical viewport, shared by scene sizing and AppKit chrome.
    static let minimumContentWidth: CGFloat = 320
    static let minimumContentHeight: CGFloat = 320
    static func canRestore(identifier: String?, visible: Bool, miniaturized: Bool) -> Bool {
        identifier == Self.identifier && (visible || miniaturized)
    }
}

#if os(macOS)
@MainActor
final class AppWindowCommandCenter {
    static let shared = AppWindowCommandCenter()

    var openMainWindow: ((AppWindowLaunchCommand) -> Void)?

    func restoreMainWindow() -> Bool {
        guard let window = NSApp.windows.first(where: { MacMainWindowPolicy.canRestore(identifier: $0.identifier?.rawValue, visible: $0.isVisible, miniaturized: $0.isMiniaturized) }) else {
            return false
        }
        if window.isMiniaturized {
            window.deminiaturize(nil)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        return true
    }

    func openNewWindow() {
        if let openMainWindow {
            openMainWindow(.newWindow())
        } else {
            NSApp.sendAction(#selector(NSResponder.newWindowForTab(_:)), to: nil, from: nil)
        }
        NSApp.activate(ignoringOtherApps: true)
    }

    func openNewTask() {
        AppQuickActionCenter.shared.perform(.newTask)
        if !restoreMainWindow() { openNewWindow() }
        NSApp.activate(ignoringOtherApps: true)
    }

    func openNewChatWindow() {
        if let openMainWindow {
            openMainWindow(.newChat())
        } else {
            NotificationCenter.default.post(name: .newChat, object: nil)
        }
        NSApp.activate(ignoringOtherApps: true)
    }
}

private struct AppWindowCommandInstaller: ViewModifier {
    let openMainWindow: (AppWindowLaunchCommand) -> Void

    func body(content: Content) -> some View {
        content.onAppear {
            AppWindowCommandCenter.shared.openMainWindow = openMainWindow
        }
    }
}

@MainActor
final class MacMenuBarQuickCaptureViewModel: ObservableObject {
    enum Tab: String, CaseIterable, Identifiable {
        case chats
        case projects
        case plans
        case tasks
        case workflows

        var id: String { rawValue }

        @MainActor var title: String {
            switch self {
            case .chats: return AppStrings.chats
            case .projects: return AppStrings.projects
            case .plans: return AppStrings.plans
            case .tasks: return AppStrings.tasks
            case .workflows: return AppStrings.workflows
            }
        }
    }

    struct CaptureJob: Identifiable, Equatable {
        enum Status: Equatable {
            case uploading
            case transcribing
            case sending
            case sent
            case failed(String)

            var blocksSend: Bool {
                switch self {
                case .uploading, .transcribing:
                    return true
                case .sending, .sent, .failed:
                    return false
                }
            }

            @MainActor var label: String {
                switch self {
                case .uploading:
                    return AppStrings.uploadProgressUploading(percent: "")
                case .transcribing:
                    return AppStrings.uploadProgressTranscribing
                case .sending:
                    return AppStrings.loading
                case .sent:
                    return AppStrings.success
                case .failed:
                    return AppStrings.error
                }
            }
        }

        let id: UUID
        let title: String
        var status: Status
    }

    @Published var selectedTab: Tab = .chats
    let composerSession = NativeComposerSession()
    @Published var recentChats: [BackgroundChatSender.DestinationChat] = []
    @Published var selectedChat: BackgroundChatSender.DestinationChat?
    @Published var draftDestination: BackgroundChatSender.DestinationChat?
    @Published var pendingEmbeds: [BackgroundPreparedEmbed] = []
    @Published var jobs: [CaptureJob] = []
    @Published var isLoadingRecentChats = false
    @Published var isSending = false
    @Published var error: String?

    var message: String {
        get { composerSession.canonicalMarkdown }
        set { composerSession.replaceMarkdown(newValue) }
    }

    private let sender: BackgroundChatSender
    private let sendMessage: (BackgroundChatSender.SendRequest) async throws -> Void

    init(sendMessage: ((BackgroundChatSender.SendRequest) async throws -> Void)? = nil) {
        let sender = BackgroundChatSender()
        self.sender = sender
        #if DEBUG
        if DevPreviewLaunchConfiguration.current?.surface == .quickCapture,
           ProcessInfo.processInfo.arguments.contains("--ui-test-quick-capture-send-success") {
            self.sendMessage = { _ in }
            return
        }
        if DevPreviewLaunchConfiguration.current?.surface == .quickCapture,
           ProcessInfo.processInfo.arguments.contains("--ui-test-quick-capture-send-failure") {
            self.sendMessage = { _ in throw BackgroundChatSendError.notAuthenticated }
            return
        }
        #endif
        self.sendMessage = sendMessage ?? { request in _ = try await sender.send(request) }
    }

    var hasActiveAttachmentWork: Bool {
        jobs.contains { $0.status.blocksSend }
    }

    var isDestinationLocked: Bool {
        hasActiveAttachmentWork || !pendingEmbeds.isEmpty
    }

    var canSend: Bool {
        !isSending && !hasActiveAttachmentWork
    }

    func loadRecentChats() {
        guard !isLoadingRecentChats else { return }
        isLoadingRecentChats = true
        Task {
            do {
                recentChats = try await sender.loadRecentChats(limit: 10)
            } catch {
                NativeDiagnostics.warning("Quick capture recent chat load failed: \(type(of: error))", category: "quick_capture")
            }
            isLoadingRecentChats = false
        }
    }

    func selectNewChat() {
        guard !isDestinationLocked else { return }
        selectedChat = nil
        draftDestination = nil
    }

    func selectChat(_ chat: BackgroundChatSender.DestinationChat) {
        guard !isDestinationLocked else { return }
        selectedChat = chat
        draftDestination = nil
    }

    @discardableResult
    func sendCurrentMessage(onSuccess: @escaping @MainActor () -> Void = {}) -> Task<Void, Never>? {
        guard canSend else { return nil }
        let text = message
        let embeds = pendingEmbeds
        do {
            _ = try BackgroundChatSendContract.contentForSend(text: text, embeds: embeds)
        } catch {
            self.error = error.localizedDescription
            return nil
        }
        isSending = true
        let jobId = UUID()
        jobs.insert(CaptureJob(id: jobId, title: text.isEmpty ? AppStrings.attachFiles : text, status: .sending), at: 0)
        message = ""
        pendingEmbeds = []
        let destination = selectedChat ?? draftDestination
        draftDestination = nil
        return Task {
            do {
                try await sendMessage(.init(content: text, destination: destination, embeds: embeds))
                updateJob(jobId, status: .sent)
                onSuccess()
            } catch {
                message = text
                pendingEmbeds = embeds
                if selectedChat == nil {
                    draftDestination = destination
                }
                updateJob(jobId, status: .failed(error.localizedDescription))
                self.error = error.localizedDescription
            }
            isSending = false
        }
    }

    func handleDroppedURLs(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        let destination = ensureAttachmentDestination()
        for url in urls {
            let jobId = UUID()
            jobs.insert(CaptureJob(id: jobId, title: url.lastPathComponent, status: .uploading), at: 0)
            Task {
                do {
                    try validateAttachmentSize(url)
                    let data = try Data(contentsOf: url)
                    let type = contentType(for: url)
                    if BackgroundAttachmentClassifier.classification(filename: url.lastPathComponent, contentType: type) == nil {
                        throw BackgroundChatSendError.unsupportedAttachment
                    }
                    updateJob(jobId, status: type.hasPrefix("audio/") ? .transcribing : .uploading)
                    let embed = try await sender.prepareAttachment(
                        data: data,
                        filename: url.lastPathComponent,
                        contentType: type,
                        chatId: destination.id
                    )
                    pendingEmbeds.append(embed)
                    updateJob(jobId, status: .sent)
                } catch {
                    updateJob(jobId, status: .failed(error.localizedDescription))
                    self.error = error.localizedDescription
                }
            }
        }
    }

    func handleAttachmentData(data: Data, filename: String, contentType: String) {
        let destination = ensureAttachmentDestination()
        let jobId = UUID()
        jobs.insert(CaptureJob(id: jobId, title: filename, status: .uploading), at: 0)
        Task {
            do {
                guard data.count <= BackgroundAttachmentClassifier.maxFileSizeBytes else {
                    throw BackgroundChatSendError.unsupportedAttachment
                }
                if BackgroundAttachmentClassifier.classification(filename: filename, contentType: contentType) == nil {
                    throw BackgroundChatSendError.unsupportedAttachment
                }
                updateJob(jobId, status: contentType.hasPrefix("audio/") ? .transcribing : .uploading)
                let embed = try await sender.prepareAttachment(
                    data: data,
                    filename: filename,
                    contentType: contentType,
                    chatId: destination.id
                )
                pendingEmbeds.append(embed)
                updateJob(jobId, status: .sent)
            } catch {
                updateJob(jobId, status: .failed(error.localizedDescription))
                self.error = error.localizedDescription
            }
        }
    }

    func handleRecording(url: URL, duration: TimeInterval, onSuccess: @escaping @MainActor () -> Void) {
        let destination = ensureAttachmentDestination()
        let text = message
        message = ""
        let jobId = UUID()
        jobs.insert(CaptureJob(id: jobId, title: AppStrings.recordAudio, status: .uploading), at: 0)
        Task {
            do {
                let data = try Data(contentsOf: url)
                guard data.count <= BackgroundAttachmentClassifier.maxFileSizeBytes else {
                    throw BackgroundChatSendError.unsupportedAttachment
                }
                updateJob(jobId, status: .transcribing)
                let embed = try await sender.prepareAttachment(
                    data: data,
                    filename: url.lastPathComponent,
                    contentType: "audio/mp4",
                    chatId: destination.id,
                    durationSeconds: duration
                )
                updateJob(jobId, status: .sending)
                try await sendMessage(.init(content: text, destination: destination, embeds: [embed]))
                updateJob(jobId, status: .sent)
                onSuccess()
            } catch {
                message = text
                updateJob(jobId, status: .failed(error.localizedDescription))
                self.error = error.localizedDescription
            }
        }
    }

    func deleteJob(_ id: UUID) {
        jobs.removeAll { $0.id == id }
    }

    private func ensureAttachmentDestination() -> BackgroundChatSender.DestinationChat {
        if let selectedChat { return selectedChat }
        if let draftDestination { return draftDestination }
        let destination = BackgroundChatSender.DestinationChat(
            id: UUID().uuidString.lowercased(),
            title: AppStrings.newChat,
            lastMessageAt: nil,
            createdAt: ISO8601DateFormatter().string(from: Date()),
            updatedAt: nil,
            appId: nil,
            encryptedTitle: nil,
            encryptedCategory: nil,
            encryptedIcon: nil,
            encryptedChatKey: nil,
            messagesV: 0,
            titleV: 0
        )
        draftDestination = destination
        return destination
    }

    private func updateJob(_ id: UUID, status: CaptureJob.Status) {
        if let index = jobs.firstIndex(where: { $0.id == id }) {
            jobs[index].status = status
        }
    }

    private func contentType(for url: URL) -> String {
        if let type = UTType(filenameExtension: url.pathExtension), let mime = type.preferredMIMEType {
            return mime
        }
        let ext = url.pathExtension.lowercased()
        switch ext {
        case "m4a", "mp4": return "audio/mp4"
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "webm": return "audio/webm"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "pdf": return "application/pdf"
        default: return "application/octet-stream"
        }
    }

    private func validateAttachmentSize(_ url: URL) throws {
        let values = try url.resourceValues(forKeys: [.fileSizeKey])
        if let size = values.fileSize, size > BackgroundAttachmentClassifier.maxFileSizeBytes {
            throw BackgroundChatSendError.unsupportedAttachment
        }
    }

    #if DEBUG
    func seedUITestStateIfRequested() {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--ui-test-seed-quick-capture-recent-chat"), recentChats.isEmpty {
            recentChats = [
                BackgroundChatSender.DestinationChat(
                    id: "quick-capture-ui-test-chat",
                    title: "UI Test Chat",
                    lastMessageAt: nil,
                    createdAt: ISO8601DateFormatter().string(from: Date()),
                    updatedAt: nil,
                    appId: nil,
                    encryptedTitle: nil,
                    encryptedCategory: nil,
                    encryptedIcon: nil,
                    encryptedChatKey: nil,
                    messagesV: 1,
                    titleV: 0
                )
            ]
        }

        if arguments.contains("--ui-test-seed-quick-capture-attachment"), pendingEmbeds.isEmpty {
            pendingEmbeds = [
                BackgroundPreparedEmbed(
                    id: "quick-capture-ui-test-embed",
                    type: "application/pdf",
                    referenceType: "application",
                    status: "processing",
                    content: [
                        "app_id": "pdf",
                        "type": "application",
                        "status": "processing",
                        "filename": "Shared fixture.pdf"
                    ],
                    textPreview: "Shared fixture.pdf"
                )
            ]
            jobs.insert(CaptureJob(id: UUID(), title: "Shared fixture.pdf", status: .sent), at: 0)
        }
    }
    #endif
}

@MainActor
private final class MacQuickCaptureWindowReference: ObservableObject {
    weak var window: NSWindow?
}

private struct MacQuickCaptureWindowReader: NSViewRepresentable {
    let reference: MacQuickCaptureWindowReference
    final class WindowReader: NSView {
        var reference: MacQuickCaptureWindowReference?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            reference?.window = window
        }
    }
    func makeNSView(context: Context) -> WindowReader {
        let view = WindowReader(frame: .zero)
        view.reference = reference
        return view
    }
    func updateNSView(_ view: WindowReader, context: Context) { reference.window = view.window }
}

struct MacMenuBarQuickCaptureView: View {
    @EnvironmentObject private var authManager: AuthManager
    @StateObject private var viewModel = MacMenuBarQuickCaptureViewModel()
    @StateObject private var captureWindow = MacQuickCaptureWindowReference()
    @StateObject private var recorder = VoiceRecorder()
    @State private var inputFocused = false
    @State private var isRecordingGestureActive = false

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing6) {
            headerTabs
            Divider().opacity(0.35)
            if viewModel.selectedTab == .chats {
                chatsContent
            } else {
                placeholderContent(for: viewModel.selectedTab)
            }
        }
        .padding(.spacing8)
        .background(Color.grey0)
        .background(MacQuickCaptureWindowReader(reference: captureWindow))
        .onAppear {
            inputFocused = true
            #if DEBUG
            viewModel.seedUITestStateIfRequested()
            #endif
            loadRecentChatsAfterAuthRefresh()
        }
    }

    private var headerTabs: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: .spacing4) {
                ForEach(MacMenuBarQuickCaptureViewModel.Tab.allCases) { tab in
                    Button {
                        viewModel.selectedTab = tab
                    } label: {
                        Text(tab.title)
                            .font(.omSmall.weight(.semibold))
                            .foregroundStyle(viewModel.selectedTab == tab ? Color.fontButton : Color.fontPrimary)
                            .padding(.horizontal, .spacing6)
                            .padding(.vertical, .spacing3)
                            .background(viewModel.selectedTab == tab ? AnyShapeStyle(LinearGradient.primary) : AnyShapeStyle(Color.grey10))
                            .clipShape(RoundedRectangle(cornerRadius: .radiusFull))
                    }
                    .buttonStyle(.plain)
                    .help(Text(tab.title))
                    .accessibilityIdentifier("quick-capture-tab-\(tab.rawValue)")
                }
            }
        }
    }

    private var chatsContent: some View {
        VStack(alignment: .leading, spacing: .spacing6) {
            destinationStrip
            composer
            if !viewModel.pendingEmbeds.isEmpty {
                pendingAttachments
            }
            statusList
            if let error = viewModel.error {
                Text(error)
                    .font(.omXs)
                    .foregroundStyle(Color.error)
                    .accessibilityIdentifier("quick-capture-error")
            }
        }
    }

    private var destinationStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: .spacing4) {
                destinationButton(title: AppStrings.newChat, selected: viewModel.selectedChat == nil) {
                    viewModel.selectNewChat()
                }
                ForEach(viewModel.recentChats) { chat in
                    destinationButton(title: chat.displayTitle, selected: viewModel.selectedChat?.id == chat.id) {
                        viewModel.selectChat(chat)
                    }
                }
            }
        }
        .accessibilityIdentifier("quick-capture-recent-chats")
    }

    private func destinationButton(title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.omXs.weight(.semibold))
                .foregroundStyle(selected ? Color.fontButton : Color.fontPrimary)
                .lineLimit(1)
                .padding(.horizontal, .spacing5)
                .padding(.vertical, .spacing3)
                .background(selected ? AnyShapeStyle(LinearGradient.primary) : AnyShapeStyle(Color.grey10))
                .clipShape(RoundedRectangle(cornerRadius: .radiusFull))
        }
        .buttonStyle(.plain)
        .disabled(viewModel.isDestinationLocked)
        .opacity(viewModel.isDestinationLocked ? 0.55 : 1)
        .help(Text(title))
    }

    private var composer: some View {
        VStack(spacing: 0) {
            MessageComposerView(
                session: viewModel.composerSession,
                isFocused: $inputFocused,
                compact: false,
                placeholder: AppStrings.whatDoYouNeedHelpWith,
                expandedMinHeight: MessageComposerMetric.expandedMinHeight,
                maxWidth: nil,
                accessibilityHint: AppStrings.whatDoYouNeedHelpWith,
                onSubmit: sendQuickCaptureMessage
            ) {
                HStack(spacing: .spacing6) {
                    recordButton
                    Spacer()
                    MessageComposerSendButton(title: AppStrings.sendAction, disabled: !viewModel.canSend) {
                        sendQuickCaptureMessage()
                    }
                    .accessibilityIdentifier("quick-capture-send-button")
                }
                .padding(.horizontal, .spacing5)
                .padding(.bottom, .spacing6)
            }
        }
        .onDrop(of: [UTType.fileURL.identifier], isTargeted: nil) { providers in
            loadDroppedURLs(from: providers)
        }
        .onPasteCommand(of: [UTType.fileURL, UTType.image, UTType.png, UTType.jpeg]) { providers in
            loadPastedItems(from: providers)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("quick-capture-composer")
    }

    private func sendQuickCaptureMessage() {
        let dismiss = successfulSendDismissal()
        Task {
            guard await refreshAuthenticatedSessionForQuickCapture() else { return }
            viewModel.sendCurrentMessage(onSuccess: dismiss)
        }
    }

    private var recordButton: some View {
        Button {} label: {
            Icon("recordaudio", size: 22)
                .foregroundStyle(recorder.isRecording ? AnyShapeStyle(Color.error) : AnyShapeStyle(LinearGradient.primary))
                .frame(width: 25, height: 25)
        }
        .buttonStyle(.plain)
        .simultaneousGesture(
            DragGesture(minimumDistance: 0)
                .onChanged { _ in
                    guard !isRecordingGestureActive else { return }
                    isRecordingGestureActive = true
                    recorder.startRecording()
                }
                .onEnded { _ in
                    isRecordingGestureActive = false
                    if let url = recorder.stopRecording() {
                        let dismiss = successfulSendDismissal()
                        Task {
                            guard await refreshAuthenticatedSessionForQuickCapture() else { return }
                            viewModel.handleRecording(url: url, duration: recorder.duration, onSuccess: dismiss)
                        }
                    }
                }
        )
        .help(Text(AppStrings.recordAudio))
        .accessibilityLabel(AppStrings.recordAudio)
        .accessibilityIdentifier("quick-capture-record-audio-button")
    }

    private var pendingAttachments: some View {
        VStack(alignment: .leading, spacing: .spacing3) {
            ForEach(viewModel.pendingEmbeds) { embed in
                HStack(spacing: .spacing3) {
                    Icon("files", size: 14)
                    Text(embed.textPreview ?? embed.id)
                        .font(.omXs)
                        .lineLimit(1)
                }
                .foregroundStyle(Color.fontSecondary)
            }
        }
        .accessibilityIdentifier("quick-capture-pending-attachments")
    }

    private var statusList: some View {
        VStack(alignment: .leading, spacing: .spacing3) {
            ForEach(viewModel.jobs.prefix(5)) { job in
                HStack(spacing: .spacing3) {
                    Text(job.title)
                        .font(.omXs)
                        .foregroundStyle(Color.fontPrimary)
                        .lineLimit(1)
                    Spacer()
                    Text(job.status.label)
                        .font(.omMicro.weight(.semibold))
                        .foregroundStyle(statusColor(job.status))
                    Button {
                        viewModel.deleteJob(job.id)
                    } label: {
                        Icon("close", size: 12)
                            .foregroundStyle(Color.fontTertiary)
                    }
                    .buttonStyle(.plain)
                    .help(Text(AppStrings.delete))
                    .accessibilityLabel(AppStrings.delete)
                }
            }
        }
        .accessibilityIdentifier("quick-capture-status-list")
    }

    private func placeholderContent(for tab: MacMenuBarQuickCaptureViewModel.Tab) -> some View {
        VStack(alignment: .leading, spacing: .spacing5) {
            Text(AppStrings.workspacePreviewTitle(tab.title))
                .font(.omH3)
                .foregroundStyle(Color.fontPrimary)
            Text(AppStrings.workspacePreviewBody(tab.title))
                .font(.omSmall)
                .foregroundStyle(Color.fontSecondary)
        }
        .padding(.spacing8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.grey10)
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .accessibilityIdentifier("quick-capture-placeholder-\(tab.rawValue)")
    }

    private func statusColor(_ status: MacMenuBarQuickCaptureViewModel.CaptureJob.Status) -> Color {
        switch status {
        case .sent:
            return Color.buttonPrimary
        case .failed:
            return Color.error
        default:
            return Color.fontSecondary
        }
    }

    private func loadDroppedURLs(from providers: [NSItemProvider]) -> Bool {
        var handled = false
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            handled = true
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                let url: URL?
                if let data = item as? Data {
                    url = URL(dataRepresentation: data, relativeTo: nil)
                } else {
                    url = item as? URL
                }
                guard let url else { return }
                Task { @MainActor in
                    guard await refreshAuthenticatedSessionForQuickCapture() else { return }
                    viewModel.handleDroppedURLs([url])
                }
            }
        }
        return handled
    }

    private func loadPastedItems(from providers: [NSItemProvider]) {
        if loadDroppedURLs(from: providers) { return }
        for provider in providers {
            let typeIdentifier = provider.registeredTypeIdentifiers.first { identifier in
                UTType(identifier)?.conforms(to: .image) == true
            }
            guard let typeIdentifier else { continue }
            let filename = pastedFilename(from: provider, typeIdentifier: typeIdentifier)
            let contentType = UTType(typeIdentifier)?.preferredMIMEType ?? "image/png"
            provider.loadDataRepresentation(forTypeIdentifier: typeIdentifier) { data, _ in
                guard let data else { return }
                Task { @MainActor in
                    guard await refreshAuthenticatedSessionForQuickCapture() else { return }
                    viewModel.handleAttachmentData(data: data, filename: filename, contentType: contentType)
                }
            }
        }
    }

    private func pastedFilename(from provider: NSItemProvider, typeIdentifier: String) -> String {
        if let suggestedName = provider.suggestedName, !suggestedName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if URL(fileURLWithPath: suggestedName).pathExtension.isEmpty,
               let ext = UTType(typeIdentifier)?.preferredFilenameExtension {
                return "\(suggestedName).\(ext)"
            }
            return suggestedName
        }
        return "Pasted Image.\(UTType(typeIdentifier)?.preferredFilenameExtension ?? "png")"
    }

    private func loadRecentChatsAfterAuthRefresh() {
        Task {
            guard await refreshAuthenticatedSessionForQuickCapture() else { return }
            viewModel.loadRecentChats()
        }
    }

    private func successfulSendDismissal() -> @MainActor () -> Void {
        // Capture this popup now; another window may become key during the send.
        let window = captureWindow.window
        return { [weak window] in window?.orderOut(nil) }
    }

    private func refreshAuthenticatedSessionForQuickCapture() async -> Bool {
        #if DEBUG
        if DevPreviewLaunchConfiguration.current?.surface == .quickCapture,
           ["--ui-test-quick-capture-send-success", "--ui-test-quick-capture-send-failure"].contains(where: ProcessInfo.processInfo.arguments.contains) { return true }
        #endif
        if authManager.state == .initializing || authManager.currentUser == nil {
            await authManager.checkSession()
        }
        if MacMenuBarQuickCaptureAuthPolicy.shouldRefreshSession(
            state: authManager.state,
            hasCurrentUser: authManager.currentUser != nil,
            // Admitted by the core = a socket grant is available.
            hasWebSocketToken: authManager.hasNetworkAuthority
        ) {
            await authManager.ensureAdmitted()
        }
        guard MacMenuBarQuickCaptureAuthPolicy.canUseQuickCapture(state: authManager.state) else {
            viewModel.error = BackgroundChatSendError.notAuthenticated.localizedDescription
            return false
        }
        return true
    }
}

enum MacMenuBarQuickCaptureAuthPolicy {
    static func shouldRefreshSession(
        state: AuthManager.AuthState,
        hasCurrentUser: Bool,
        hasWebSocketToken: Bool
    ) -> Bool {
        state == .authenticated && hasCurrentUser && !hasWebSocketToken
    }

    static func canUseQuickCapture(state: AuthManager.AuthState) -> Bool {
        state == .authenticated
    }
}

struct OpenMatesMenuBarGlyph: View {
    static let includesAppIconContainerForTests = false

    var body: some View {
        Image("openmates-menu-bar")
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
    }
}
#endif

// MARK: - App delegate for push notification token delivery

#if os(iOS)
@MainActor
class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        PushNotificationManager.shared.configureForLaunch()
        ChatLiveActivityCoordinator.shared.launch()
        application.shortcutItems = AppQuickAction.shortcutItems
        WebShellLaunchTimes.mark(.launchFinished)
        // Web interface (TASK-6546): create the web view and request the start
        // page now, while SwiftUI builds its first frame, instead of when the
        // view first appears. A background launch (push, refresh) does not.
        if AppInterfaceSettings.launchMode() == .web, application.applicationState != .background {
            WebShellController.shared.startIfNeeded()
        }
        Task {
            await LocalModelStore.shared.waitUntilRestored()
            await LocalModelLiveActivityCoordinator.shared.reconcileRestoredDownloads()
        }
        return true
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        ChatLiveActivityCoordinator.shared.foreground()
        application.shortcutItems = AppQuickAction.shortcutItems
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        Task { @MainActor in
            PushNotificationManager.shared.handleDeviceToken(deviceToken)
        }
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        Task { @MainActor in
            PushNotificationManager.shared.handleRegistrationError(error)
        }
    }

    func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        LocalModelBackgroundTransfers.shared.handleEvents(identifier: identifier,
                                                          completionHandler: completionHandler)
        Task { await LocalModelStore.shared.waitUntilRestored() }
    }

    // iPad multitasking: register SceneDelegate for Split View / Slide Over / Stage Manager
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
#elseif os(macOS)
@MainActor
class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        PushNotificationManager.shared.configureForLaunch()
    }

    func applicationDidResignActive(_ notification: Notification) {
        // Application activation belongs to AppKit, not an individual SwiftUI
        // window. Report it through the shared socket even if no chat view is
        // receiving scene-phase changes while the app is behind another app.
        Task { @MainActor in
            await AppSessionCoordinator.shared.webSocketManager.announceMacBackgroundStateIfConnected()
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !AppWindowCommandCenter.shared.restoreMainWindow() {
            AppWindowCommandCenter.shared.openNewWindow()
        }
        return false
    }

    func application(
        _ application: NSApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        Task { @MainActor in
            PushNotificationManager.shared.handleDeviceToken(deviceToken)
        }
    }

    func application(
        _ application: NSApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        Task { @MainActor in
            PushNotificationManager.shared.handleRegistrationError(error)
        }
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()

        let newWindowItem = NSMenuItem(
            title: AppStrings.newWindow,
            action: #selector(openNewWindowFromDockMenu),
            keyEquivalent: ""
        )
        newWindowItem.target = self
        menu.addItem(newWindowItem)

        let newChatItem = NSMenuItem(
            title: AppStrings.newChat,
            action: #selector(openNewChatFromDockMenu),
            keyEquivalent: ""
        )
        newChatItem.target = self
        menu.addItem(newChatItem)

        let newTaskItem = NSMenuItem(title: AppStrings.tasksNew,
            action: #selector(openNewTaskFromDockMenu), keyEquivalent: "")
        newTaskItem.target = self
        menu.addItem(newTaskItem)

        return menu
    }

    @objc private func openNewWindowFromDockMenu() {
        AppWindowCommandCenter.shared.openNewWindow()
    }

    @objc private func openNewTaskFromDockMenu() {
        AppWindowCommandCenter.shared.openNewTask()
    }

    @objc private func openNewChatFromDockMenu() {
        AppWindowCommandCenter.shared.openNewChatWindow()
    }
}
#endif

extension Notification.Name {
    static let newChat = Notification.Name("openmates.newChat")
    static let quickActionReceived = Notification.Name("openmates.quickActionReceived")
    static let toggleIncognito = Notification.Name("openmates.toggleIncognito")
    static let embedRefreshNeeded = Notification.Name("openmates.embedRefreshNeeded")
    static let openAuth = Notification.Name("openmates.openAuth")
}
