// The web interface: the web app full screen in one WKWebView, with a few
// native bridges (owner decision 19 Dec, TASK-4146, report
// docs/reports/apple-app-speed-and-parity.md option c).
//
// The page is the real web app at the selected server's https origin
// (`ServerConfiguration.current.webAppURL`). It must be: login cookies are
// HttpOnly, SameSite=Lax on the server's domain, and passkeys are bound to that
// domain (associated domains `webcredentials:`), so a page served from a custom
// scheme could neither log in nor use passkeys. The app shell's hashed assets
// stay in the persistent WebKit cache, so a normal launch fetches only the
// small HTML document plus data. That document is sent `no-store`, so the app
// keeps its own copy (`WebShellDocumentSnapshot`) and shows it at once, online
// or offline, then refreshes it in the background (TASK-6155).
// App shell on the device (TASK-6546, owner report on TestFlight 118): on the
// app-bound hosts (Info.plist `WKAppBoundDomains`) the web app's service worker
// keeps the start document and its files; once the page reports it is in place,
// launches load the real URL and the worker answers from the device, online,
// offline or with the server down. A server error page (5xx) is never shown:
// the kept page stays and the load is retried quietly.
// Cold start (TASK-6546, owner report on TestFlight 120): the app creates the
// web view and requests the start page while it finishes launching
// (`AppDelegate`), not when SwiftUI first shows it, and records each start step
// for the page's timing timeline (`WebShellLaunchTimes`). A return from the
// background tells the page when the tap happened, so warm starts are timed too.
// Never blank (owner crash report after an in-app photo): when iOS ends the web
// content process, or the page stops answering or shows nothing, the app
// reloads the web app from the device and reopens the chat that was open
// (`WebShellRecovery`).
//
// Security: encryption, keys, sync and permission checks are the web app's own,
// unchanged. The data store is WebKit's persistent default store for this app
// only. The bridge answers only the main frame of the app's own https origin;
// other hosts open in the system browser, never inside the shell. Camera and
// microphone are granted to the app origin only, after the system permission.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.real-origin, apple-web-interface.shell.foreign-hosts-external,
//   apple-web-interface.shell.offline-cached-start, apple-web-interface.bridge.app-origin-only,
//   apple-web-interface.shell.instant-start, apple-web-interface.bridge.native-media-grant,
//   apple-web-interface.shell.device-app-shell, apple-web-interface.shell.never-raw-server-error,
//   apple-web-interface.shell.cold-start-timeline, apple-web-interface.shell.content-process-recovery,
//   apple-web-interface.shell.never-blank-start

#if os(iOS)
import Combine
import UIKit
import WebKit

@MainActor
final class WebShellController: NSObject, ObservableObject {
    static let shared = WebShellController()

    /// Light or dark, as the web page reports it, for the status bar.
    @Published private(set) var pageIsDark: Bool?

    private(set) var webView: WKWebView
    private(set) var appOrigin: URL
    private var bridge: WebShellBridge
    private var signedInOnPage = false
    private var checkingServer = false
    private var hasStartedLoading = false
    private var pageReady = false
    /// The web app hash route to open once the page can take it (a notification
    /// tap or link that arrived before or during the start).
    private var pendingFragment: String?
    private var startURLFragment: String?
    private var retriedFromCache = false
    private var loadedFromSnapshot = false
    private var snapshotWatchdog: Task<Void, Never>?
    private let snapshot = WebShellDocumentSnapshot.standard
    /// A start from the kept document that never reports ready falls back to the network.
    static let snapshotReadyTimeout: Duration = .seconds(12)
    private var cancellables: Set<AnyCancellable> = []
    private var downloads: [ObjectIdentifier: URL] = [:]
    private var serverRetry: Task<Void, Never>?
    private var serverRetryAttempt = 0
    private var chatVisible = false
    private var startSource = "network"
    private let launchUptime = ProcessInfo.processInfo.systemUptime
    private var recovery = WebShellRecovery()
    private var recoveryTask: Task<Void, Never>?
    private var livenessTask: Task<Void, Never>?
    private var urlObservation: NSKeyValueObservation?
    /// Keeps the root page at its place (see `pinRootScrollView`).
    private var rootOffsetObservation: NSKeyValueObservation?
    /// The picture of the last start screen shown while the page boots.
    private(set) var launchCover: WebShellLaunchCover
    /// Watches every start until the page draws; never a blank screen (WebShellStartGuard.swift).
    let startGuard = WebShellStartGuard()
    var isPageReady: Bool { pageReady }
    private var coverKeptThisLaunch = false
    /// How often the page was restored this launch, and the last start URL requested (tests).
    var recoveryCount: Int { recovery.recoveries }
    private(set) var lastStartURL: URL?

    override init() {
        let origin = ServerConfiguration.current.webAppURL
        appOrigin = origin
        bridge = WebShellBridge()
        webView = Self.makeWebView(for: origin)
        launchCover = Self.makeLaunchCover(for: origin)
        super.init()
        configureWebView()
        observeNativeRoutes()
        observeForeground()
        observeLiveness()
        WebShellLaunchTimes.mark(.webViewCreated)
    }

    private static func makeWebView(for origin: URL) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WebShellWebsiteDataStores().store(for: origin)
        configuration.allowsInlineMediaPlayback = true
        // Voice replies and call audio start from the web app's own controls.
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.preferences.isElementFullscreenEnabled = true
        configuration.applicationNameForUserAgent = Self.userAgentSuffix
        // The service worker runs inside the app only for app-bound hosts.
        configuration.limitsNavigationsToAppBoundDomains = WebShellRoutes.isAppBoundHost(
            origin.host() ?? "", boundDomains: WebShellRoutes.bundleAppBoundDomains)
        let content = WKUserContentController()
        if configuration.limitsNavigationsToAppBoundDomains {
            content.addUserScript(WKUserScript(source: WebShellBridge.documentStartScript,
                                              injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        configuration.userContentController = content
        // Screen size from the start: the page lays out once, before it is on screen.
        return WKWebView(frame: UIScreen.main.bounds, configuration: configuration)
    }

    private static func makeLaunchCover(for origin: URL) -> WebShellLaunchCover {
        let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let folder = cache.appendingPathComponent("web-shell-cover", isDirectory: true)
            .appendingPathComponent(origin.host() ?? "unknown", isDirectory: true)
        return WebShellLaunchCover(folder: folder)
    }

    private func configureWebView() {
        if webView.configuration.limitsNavigationsToAppBoundDomains {
            webView.configuration.userContentController.addScriptMessageHandler(
                WeakScriptHandler(target: bridge), contentWorld: .page, name: WebShellBridge.handlerName)
        }
        bridge.controller = self
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        webView.backgroundColor = UIColor(named: "grey-0") ?? .systemBackground
        webView.scrollView.backgroundColor = webView.backgroundColor
        // Phone and iPad only: the iOS app running on a Mac keeps WebKit's own
        // mouse, trackpad and scroll-wheel handling untouched.
        if Self.isTouchDevice, webView.configuration.limitsNavigationsToAppBoundDomains {
            Self.pinRootScrollView(webView.scrollView)
            rootOffsetObservation = Self.keepRootInPlace(webView.scrollView)
            WebShellAccessoryBar.hide(in: webView)
        }
        // Safari Web Inspector over a cable, for diagnosing the shell on the test iPhone.
        webView.isInspectable = true
    }

    func validatedServer(selection: String?, url: String?, from source: WKWebView) async throws -> ServerProfile {
        guard source === webView, !signedInOnPage, !checkingServer
        else { throw WebShellServerSelectionError.unavailable }
        #if DEBUG
        // The isolated test host is deliberately pinned by the test runner.
        guard ProcessInfo.processInfo.environment[ServerConfiguration.backendDomainOverrideKey]?.isEmpty != false
        else { throw WebShellServerSelectionError.unavailable }
        #endif
        checkingServer = true
        defer { checkingServer = false }
        let profile = try WebShellServerSelection.profile(selection: selection, url: url)
        if profile.webBaseURL != appOrigin { try await WebShellServerSelection.verify(profile) }
        guard !Task.isCancelled, source === webView, !signedInOnPage
        else { throw WebShellServerSelectionError.unavailable }
        return profile
    }

    func switchServer(to profile: ServerProfile) {
        guard profile.webBaseURL != appOrigin, !signedInOnPage else { return }
        let previous = webView
        let container = previous.superview
        let frame = previous.frame
        previous.navigationDelegate = nil
        previous.uiDelegate = nil
        previous.configuration.userContentController.removeScriptMessageHandler(
            forName: WebShellBridge.handlerName, contentWorld: .page)
        previous.stopLoading()
        previous.removeFromSuperview()

        snapshotWatchdog?.cancel()
        recoveryTask?.cancel()
        recoveryTask = nil
        livenessTask?.cancel()
        urlObservation?.invalidate()
        rootOffsetObservation?.invalidate()
        serverRetry?.cancel()
        serverRetryAttempt = 0
        launchCover.hide()
        launchCover.forget()
        startGuard.pageRendered()
        coverKeptThisLaunch = false
        pendingFragment = nil
        startURLFragment = nil
        lastStartURL = nil
        retriedFromCache = false
        loadedFromSnapshot = false
        pageReady = false
        pageIsDark = nil
        chatVisible = false
        hasStartedLoading = false
        startSource = "network"
        recovery = WebShellRecovery()
        let notifications = PushNotificationManager.shared
        notifications.pendingChatId = nil
        notifications.pendingEmbedId = nil
        notifications.pendingWebShellFragment = nil

        appOrigin = profile.webBaseURL
        let configuration = ServerConfiguration.current
        ServerConfiguration.current = ServerEndpointConfiguration(
            selectedDomain: profile.displayDomain, customDomains: configuration.customDomains + [profile.displayDomain])
        bridge = WebShellBridge()
        webView = Self.makeWebView(for: appOrigin)
        launchCover = Self.makeLaunchCover(for: appOrigin)
        configureWebView()
        observeWebViewURL()

        webView.frame = frame
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.accessibilityIdentifier = "web-interface-shell"
        container?.addSubview(webView)
        startIfNeeded()
    }

    static var userAgentSuffix: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        return "Mobile/15E148 Safari/604.1 OpenMatesApp/\(version) (\(build)) OpenMatesServerPicker/1"
    }

    /// Loads the web app once; later calls keep the running page.
    func startIfNeeded() {
        guard !hasStartedLoading else { return }
        hasStartedLoading = true
        PhoneWatchLoginBridge.shared.publishWebServerProfile(ServerProfile.current())
        loadStartPage()
        let origin = appOrigin
        let snapshot = snapshot
        Task.detached(priority: .utility) { await snapshot.refresh(origin: origin) }
    }

    /// The start page from the device first: app shell, then the kept document, then the network.
    private func loadStartPage() {
        watchStart()
        if appShellKept {
            // The service worker answers from the device; no network wait.
            startSource = "device_app_shell"
            load(cachePolicy: .useProtocolCachePolicy)
        } else if webView.configuration.limitsNavigationsToAppBoundDomains, loadFromSnapshot() {
            startSource = "kept_start_page"
        } else {
            load(cachePolicy: .useProtocolCachePolicy)
        }
    }

    private func startURL() -> URL {
        var url = appOrigin
        // Keep the tap until a page reaches ready so a cached or failed load can retry it.
        startURLFragment = nil
        if let pendingFragment, var components = URLComponents(url: appOrigin, resolvingAgainstBaseURL: false) {
            components.fragment = pendingFragment
            if let routedURL = components.url {
                url = routedURL
                startURLFragment = pendingFragment
            }
        } else if recovery.pendingReport != nil {
            url = recovery.restoreURL(appOrigin: appOrigin)
        }
        lastStartURL = url
        return url
    }

    // MARK: Recovery (never a blank screen)

    /// Reloads the web app from the device and reopens the last open chat.
    func recoverPage(_ reason: WebShellRecovery.Reason) {
        guard hasStartedLoading, recoveryTask == nil else { return }
        let delay = recovery.begin(reason)
        NativeDiagnostics.event("web_shell_recover", category: "app_interface", level: .warning,
                                flags: ["process_ended": reason == .processEnded, "unresponsive": reason == .unresponsive,
                                        "blank": reason == .blank],
                                counts: ["recoveries": recovery.recoveries])
        pageReady = false
        chatVisible = false
        recoveryTask = Task { @MainActor [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard let self else { return }
            self.recoveryTask = nil
            self.loadStartPage()
        }
    }

    /// Checks the page when the app becomes active and every few seconds while it stays active.
    private func observeWebViewURL() {
        urlObservation = webView.observe(\.url, options: [.new]) { [weak self] webView, _ in
            MainActor.assumeIsolated {
                guard let self, self.webView === webView else { return }
                self.recovery.noteURL(webView.url, appOrigin: self.appOrigin)
            }
        }
    }

    private func observeLiveness() {
        observeWebViewURL()
        NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.startLivenessChecks() }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                self?.livenessTask?.cancel()
                self?.livenessTask = nil
            }
            .store(in: &cancellables)
    }

    private func startLivenessChecks() {
        livenessTask?.cancel()
        livenessTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                await self.checkLiveness()
                try? await Task.sleep(for: WebShellRecovery.probeInterval)
            }
        }
    }

    /// Only a page that was ready is judged: a page still starting has its own watchdogs.
    func checkLiveness() async {
        guard hasStartedLoading, pageReady, recoveryTask == nil else { return }
        let probe = WebShellLivenessProbe()
        let answer: Bool? = await withCheckedContinuation { continuation in
            probe.continuation = continuation
            webView.callAsyncJavaScript(WebShellRecovery.probeScript, arguments: [:], in: nil, in: .page) { result in
                if case .success(let value) = result { probe.finish((value as? Bool) ?? false) } else { probe.finish(nil) }
            }
            Task { @MainActor in
                try? await Task.sleep(for: WebShellRecovery.probeTimeout)
                probe.finish(nil)
            }
        }
        guard pageReady, recoveryTask == nil, !Task.isCancelled else { return }
        switch answer {
        case .some(true): return
        case .some(false): recoverPage(.blank)
        case .none: recoverPage(.unresponsive)
        }
    }

    /// Test hook: what a terminated content process triggers.
    func simulateContentProcessEndForTesting() {
        webViewWebContentProcessDidTerminate(webView)
    }

    /// Tells the reloaded page why it was reloaded, for the opt-in diagnostics.
    private func reportRecovery() {
        guard let report = recovery.takeReport() else { return }
        webView.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('openmates-native-recovered', { detail: { reason, count } }));",
            arguments: ["reason": report.reason.rawValue, "count": report.count], in: nil, in: .page) { result in
            if case .failure(let error) = result {
                NativeDiagnostics.warning("Web shell recovery report failed: \(type(of: error))", category: "app_interface")
            }
        }
    }

    private func load(cachePolicy: URLRequest.CachePolicy) {
        loadedFromSnapshot = false
        snapshotWatchdog?.cancel()
        NativeDiagnostics.event("web_shell_load", category: "app_interface",
                                flags: ["from_cache_only": cachePolicy == .returnCacheDataDontLoad])
        WebShellLaunchTimes.mark(.loadStarted)
        webView.load(URLRequest(url: startURL(), cachePolicy: cachePolicy))
    }

    /// Shows the kept start document at the real origin without waiting for the network.
    @discardableResult
    private func loadFromSnapshot() -> Bool {
        guard let html = snapshot.load(for: appOrigin) else { return false }
        loadedFromSnapshot = true
        NativeDiagnostics.event("web_shell_load_snapshot", category: "app_interface", flags: [:])
        WebShellLaunchTimes.mark(.loadStarted)
        webView.loadSimulatedRequest(URLRequest(url: startURL()), responseHTML: html)
        snapshotWatchdog?.cancel()
        snapshotWatchdog = Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.snapshotReadyTimeout)
            guard let self, !Task.isCancelled, self.loadedFromSnapshot, !self.pageReady else { return }
            // The page script never ran (its files are gone from the cache or
            // outdated): load from the network; the background refresh replaces
            // the kept document. "ready" comes from the device store, before any
            // network check, so a slow or absent network never triggers this.
            NativeDiagnostics.warning("Web shell kept document did not start; loading from the network",
                                      category: "app_interface")
            self.retriedFromCache = true
            self.load(cachePolicy: .useProtocolCachePolicy)
        }
        return true
    }

    private var appShellKeptKey: String { "webShell.appShellKept." + (appOrigin.host()?.lowercased() ?? "") }

    /// True once the page reported that its service worker keeps the app's files.
    private var appShellKept: Bool {
        webView.configuration.limitsNavigationsToAppBoundDomains
            && UserDefaults.standard.bool(forKey: appShellKeptKey)
    }

    func appShellKeptDidChange(_ kept: Bool) {
        NativeDiagnostics.event("web_shell_app_shell_kept", category: "app_interface", flags: ["kept": kept])
        UserDefaults.standard.set(kept, forKey: appShellKeptKey)
    }

    /// The server answered the start with an error page: keep or show the kept
    /// page and try again quietly; the error page itself never shows.
    private func serverDidFail(statusCode: Int) {
        NativeDiagnostics.warning("Web shell start answered \(statusCode); showing the kept page and retrying",
                                  category: "app_interface")
        if !pageReady && !loadedFromSnapshot && loadFromSnapshot() { return }
        guard !pageReady else { return }
        serverRetry?.cancel()
        let delay = WebShellRoutes.serverRetryDelay(attempt: serverRetryAttempt)
        serverRetryAttempt += 1
        serverRetry = Task { @MainActor [weak self] in
            try? await Task.sleep(for: delay)
            guard let self, !Task.isCancelled, !self.pageReady else { return }
            self.load(cachePolicy: .useProtocolCachePolicy)
        }
    }

    /// A return from the background: the page times how long until it is painted again.
    private func observeForeground() {
        NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                guard let self, self.hasStartedLoading else { return }
                let startedAt = WebShellLaunchTimes.nowEpochMS()
                self.webView.callAsyncJavaScript(
                    "window.dispatchEvent(new CustomEvent('openmates-native-resume', { detail: { startedAt } }));",
                    arguments: ["startedAt": startedAt], in: nil, in: .page) { result in
                    if case .failure(let error) = result {
                        NativeDiagnostics.warning("Web shell resume signal failed: \(type(of: error))",
                                                  category: "app_interface")
                    }
                }
            }
            .store(in: &cancellables)
    }

    // MARK: Routing from native (notification taps, links)

    private func observeNativeRoutes() {
        PushNotificationManager.shared.$pendingChatId
            .compactMap { $0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] chatID in
                guard let self, AppInterfaceSettings.shared.mode == .web,
                      PushNotificationManager.shared.pendingChatId == chatID else { return }
                let embedID = PushNotificationManager.shared.pendingEmbedId
                PushNotificationManager.shared.pendingChatId = nil
                PushNotificationManager.shared.pendingEmbedId = nil
                self.openChat(chatID: chatID, embedID: embedID)
            }
            .store(in: &cancellables)
        // Notification taps in the web interface (cold start, background or front).
        PushNotificationManager.shared.$pendingWebShellFragment
            .compactMap { $0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] fragment in
                guard let self, PushNotificationManager.shared.pendingWebShellFragment == fragment else { return }
                PushNotificationManager.shared.pendingWebShellFragment = nil
                self.openFragment(fragment)
            }
            .store(in: &cancellables)
        ExternalLinkDeliveryCenter.shared.didReceiveURL
            .receive(on: RunLoop.main)
            .sink { [weak self] in self?.consumeExternalURL() }
            .store(in: &cancellables)
    }

    /// Takes a pending link when the web interface is showing.
    func consumeExternalURL() {
        guard AppInterfaceSettings.shared.mode == .web,
              let url = ExternalLinkDeliveryCenter.shared.takePendingURL() else { return }
        switch WebShellRoutes.route(for: url, appOrigin: appOrigin) {
        case .chat(let chatID, let embedID):
            openChat(chatID: chatID, embedID: embedID)
        case .runningChats:
            openFragment("running-chats")
        case .page(let pageURL):
            hasStartedLoading = true
            webView.load(URLRequest(url: pageURL))
        case .unsupported:
            NativeDiagnostics.event("web_shell_link_ignored", category: "app_interface",
                                    flags: ["custom_scheme": url.scheme == "openmates"])
        }
    }

    func liveChatDetails(chatIDs: [String], accountID: String) async -> [String: [String: String]] {
        guard pageReady, !chatIDs.isEmpty, let url = webView.url, isAppHost(url) else { return [:] }
        let origin = appOrigin
        do {
            let result = try await webView.callAsyncJavaScript(
                "return window.__openmatesLiveActivityDetails?.(chatIDs, accountID) ?? {}",
                arguments: ["chatIDs": chatIDs, "accountID": accountID], in: nil, contentWorld: .page
            )
            guard origin == appOrigin, let current = webView.url, isAppHost(current) else { return [:] }
            return result as? [String: [String: String]] ?? [:]
        } catch {
            return [:]
        }
    }

    func notifyLiveActivityRegistrationChanged() {
        guard pageReady, let url = webView.url, isAppHost(url) else { return }
        webView.evaluateJavaScript("window.__openmatesLiveActivityRegistrationChanged?.()")
    }

    func openChat(chatID: String, embedID: String?) {
        openFragment(WebShellRoutes.chatFragment(chatID: chatID, embedID: embedID))
    }

    /// Opens a web app hash route. Before the page reported ready the route waits
    /// (in the start URL if loading has not begun); after that the page's own
    /// route queue takes it, which holds it until the app can navigate and does
    /// not depend on a `hashchange` (the same hash again fires none).
    func openFragment(_ fragment: String) {
        NativeDiagnostics.event("web_shell_open_chat", category: "app_interface",
                                flags: ["page_ready": pageReady, "started": hasStartedLoading,
                                        "with_message": fragment.contains("message-id="),
                                        "workflow": fragment.contains("delivery-id=")])
        switch WebShellRoutes.routeDelivery(started: hasStartedLoading, pageReady: pageReady) {
        case .startURL:
            pendingFragment = fragment
            startIfNeeded()
            return
        case .afterReady:
            pendingFragment = fragment
            return
        case .now:
            break
        }
        webView.callAsyncJavaScript(WebShellRoutes.openRouteScript, arguments: ["fragment": fragment],
                                    in: nil, in: .page) { result in
            if case .failure(let error) = result {
                NativeDiagnostics.warning("Web shell chat routing failed: \(type(of: error))", category: "app_interface")
            }
        }
    }

    /// The page itself never scrolls or bounces (owner, TestFlight 122: a swipe on
    /// the start screen pulled the whole app down). Only the page's own inner
    /// areas (chat list, chat history, settings) scroll. WebKit still moves the
    /// page for the keyboard: that is programmatic and not affected.
    nonisolated static var isTouchDevice: Bool {
        !ProcessInfo.processInfo.isiOSAppOnMac && !ProcessInfo.processInfo.isMacCatalystApp
    }

    static func pinRootScrollView(_ scrollView: UIScrollView) {
        scrollView.isScrollEnabled = false
        scrollView.bounces = false
        scrollView.alwaysBounceVertical = false
        scrollView.alwaysBounceHorizontal = false
        scrollView.contentInsetAdjustmentBehavior = .never
    }

    /// The root page never moves, not even when WebKit reveals a focused field:
    /// the web view already ends at the keyboard (`WebShellKeyboardFrame`), so the
    /// field is visible, while a moved page carried the fixed panels off screen
    /// (owner, iPad build 124: blank screen with the keyboard in landscape).
    static func keepRootInPlace(_ scrollView: UIScrollView) -> NSKeyValueObservation {
        scrollView.observe(\.contentOffset, options: [.new]) { scrollView, _ in
            MainActor.assumeIsolated {
                if scrollView.contentOffset != .zero { scrollView.contentOffset = .zero }
            }
        }
    }

    // MARK: Start guard (never a blank start)

    private func watchStart() {
        startGuard.begin(probe: { [weak self] in await self?.pageShowsContent() ?? false },
                         onFailure: { [weak self] elapsed in self?.startDidFail(elapsedMS: elapsed) })
    }

    /// The page drew its start screen or a chat: only now does the start screen picture go.
    private func startDidDraw() {
        if startGuard.isFailed {
            NativeDiagnostics.event("web_shell_start_drawn_late", category: "app_interface", flags: [:])
        }
        startGuard.pageRendered()
        launchCover.hide()
    }

    private func pageShowsContent() async -> Bool {
        let probe = WebShellLivenessProbe()
        let answer: Bool? = await withCheckedContinuation { continuation in
            probe.continuation = continuation
            webView.callAsyncJavaScript(WebShellStartGuard.contentProbeScript, arguments: [:], in: nil, in: .page) { result in
                if case .success(let value) = result { probe.finish((value as? Bool) ?? false) } else { probe.finish(nil) }
            }
            Task { @MainActor in
                try? await Task.sleep(for: WebShellRecovery.probeTimeout)
                probe.finish(nil)
            }
        }
        if answer == true { launchCover.hide() }
        return answer == true
    }

    /// What the start did, for the automatic report: flags, counts and the server host only.
    func startFailureState(elapsedMS: Int) -> [String: Any] {
        [
            "web_shell_start_failed": true,
            "elapsed_ms": elapsedMS,
            "start_source": startSource,
            "server_host": appOrigin.host() ?? "",
            "app_shell_kept": appShellKept,
            "loaded_from_kept_document": loadedFromSnapshot,
            "retried_from_network": retriedFromCache,
            "page_ready": pageReady,
            "recoveries": recovery.recoveries,
            "web_view_loading": webView.isLoading,
            "web_view_progress": Int(webView.estimatedProgress * 100),
            "web_view_on_app_host": webView.url.map { isAppHost($0) } ?? false,
            "launch_cover_shown": launchCover.isShown,
            "opening_notification": pendingFragment != nil || startURLFragment != nil,
        ]
    }

    private func startDidFail(elapsedMS: Int) {
        let state = startFailureState(elapsedMS: elapsedMS)
        NativeDiagnostics.event("web_shell_start_failed", category: "app_interface", level: .error,
                                flags: ["app_shell_kept": appShellKept, "page_ready": pageReady,
                                        "kept_start_page": loadedFromSnapshot],
                                counts: ["elapsed_ms": elapsedMS])
        if startGuard.shouldSendAutomaticReport() { WebShellStartGuard.sendReport(state: state) }
    }

    /// "Reload" on the start failure screen: the same start again, from the network.
    func reloadAfterFailedStart() {
        NativeDiagnostics.event("web_shell_start_failed_reload", category: "app_interface", flags: [:])
        pageReady = false
        chatVisible = false
        watchStart()
        load(cachePolicy: .reloadIgnoringLocalCacheData)
    }

    /// "Reset cached app files": the web app's program files go, its storage
    /// (login, keys, unsent messages) stays; then a fresh start from the network.
    func resetCachedAppFilesAfterFailedStart() async {
        NativeDiagnostics.event("web_shell_start_failed_reset", category: "app_interface", flags: [:])
        UserDefaults.standard.removeObject(forKey: appShellKeptKey)
        snapshot.remove(for: appOrigin)
        await WebShellStartGuard.resetCachedAppFiles(in: webView.configuration.websiteDataStore)
        reloadAfterFailedStart()
    }

    // MARK: Bridge callbacks

    /// The page drew its start screen: the launch cover goes, and a signed-in
    /// start screen with chats is kept as the next launch's cover.
    func startScreenDidShow(signedIn: Bool, hasChats: Bool) {
        signedInOnPage = signedIn
        startDidDraw()
        guard signedIn, hasChats, !coverKeptThisLaunch else { return }
        coverKeptThisLaunch = true
        launchCover.keep(from: webView)
    }

    /// Signed out: the kept start screen shows chat titles, so it goes now.
    func signedOut() {
        signedInOnPage = false
        launchCover.forget()
    }

    /// The first chat's messages are on screen: the launch time Marco judges.
    func chatDidBecomeVisible() -> Int {
        let elapsed = Int((ProcessInfo.processInfo.systemUptime - launchUptime) * 1000)
        startDidDraw()
        if !chatVisible {
            chatVisible = true
            NativeDiagnostics.event("web_shell_chat_visible", category: "app_interface",
                                    flags: ["device_app_shell": startSource == "device_app_shell",
                                            "kept_start_page": startSource == "kept_start_page"],
                                    counts: ["elapsed_ms": elapsed])
            NativeDiagnostics.info("Web shell chat visible after \(elapsed) ms (\(startSource))",
                                   category: "app_interface")
        }
        return elapsed
    }

    func pageDidBecomeReady() -> Int {
        let elapsed = Int((ProcessInfo.processInfo.systemUptime - launchUptime) * 1000)
        if !pageReady {
            NativeDiagnostics.event("web_shell_page_ready", category: "app_interface", flags: [:])
            NativeDiagnostics.info("Web shell page ready after \(elapsed) ms", category: "app_interface")
        }
        pageReady = true
        reportRecovery()
        snapshotWatchdog?.cancel()
        serverRetry?.cancel()
        serverRetryAttempt = 0
        if let pendingFragment {
            self.pendingFragment = nil
            if startURLFragment != pendingFragment {
                openFragment(pendingFragment)
            }
        }
        startURLFragment = nil
        return elapsed
    }

    /// Status bar and system sheets follow the page's light or dark theme.
    func pageThemeDidChange(isDark: Bool) {
        guard pageIsDark != isDark else { return }
        pageIsDark = isDark
        applyPageTheme()
    }

    /// Also called when the web view joins its window: the page started at
    /// launch, so its theme can arrive before there is a window.
    func applyPageTheme() {
        guard let pageIsDark else { return }
        webView.window?.overrideUserInterfaceStyle = pageIsDark ? .dark : .light
    }

    /// The bridge answers only the app's own origin, in the main frame.
    func isTrusted(_ frame: WKFrameInfo) -> Bool {
        guard frame.isMainFrame else { return false }
        let origin = frame.securityOrigin
        return origin.protocol == "https" && origin.host.lowercased() == (appOrigin.host() ?? "").lowercased()
            && origin.port == 0
    }

    fileprivate func isAppHost(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" && url.host()?.lowercased() == appOrigin.host()?.lowercased()
            && url.port == nil && url.user == nil && url.password == nil
    }

    fileprivate func openExternally(_ url: URL) {
        NativeDiagnostics.event("web_shell_open_external", category: "app_interface",
                                flags: ["https": url.scheme == "https"])
        UIApplication.shared.open(url)
    }

    fileprivate func presentingController() -> UIViewController? {
        var top = webView.window?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}

// MARK: Navigation

extension WebShellController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 preferences: WKWebpagePreferences) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
        guard webView === self.webView else { return (.cancel, preferences) }
        if navigationAction.shouldPerformDownload { return (.download, preferences) }
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else {
            return (.cancel, preferences)
        }
        if scheme == "openmates", url.host() == "server" {
            if !webView.configuration.limitsNavigationsToAppBoundDomains,
               navigationAction.targetFrame?.isMainFrame == true,
               isTrusted(navigationAction.sourceFrame),
               let request = WebShellServerSelection.navigationRequest(url) {
                Task { @MainActor [weak self, weak webView] in
                    guard let self, let webView else { return }
                    do {
                        let profile = try await self.validatedServer(selection: request.selection, url: request.url, from: webView)
                        self.switchServer(to: profile)
                    } catch let error as WebShellServerSelectionError {
                        if self.webView === webView { _ = await self.presentPanel(message: error.alertMessage, cancellable: false) }
                    } catch {
                        if self.webView === webView {
                            _ = await self.presentPanel(message: WebShellServerSelectionError.unavailable.alertMessage, cancellable: false)
                        }
                    }
                }
            }
            return (.cancel, preferences)
        }
        switch scheme {
        case "about", "blob", "data":
            return (.allow, preferences)
        case "https", "http":
            // Embedded frames (videos, maps, payment fields) stay inside the page.
            if navigationAction.targetFrame?.isMainFrame == false { return (.allow, preferences) }
            if isAppHost(url) { return (.allow, preferences) }
            openExternally(url)
            return (.cancel, preferences)
        default:
            // mailto:, tel:, openmates: and other app links go to the system.
            if navigationAction.targetFrame?.isMainFrame != false { openExternally(url) }
            return (.cancel, preferences)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async
        -> WKNavigationResponsePolicy {
        guard webView === self.webView else { return .cancel }
        if let http = navigationResponse.response as? HTTPURLResponse,
           WebShellRoutes.isServerErrorPage(statusCode: http.statusCode,
                                            isMainFrame: navigationResponse.isForMainFrame) {
            serverDidFail(statusCode: http.statusCode)
            return .cancel
        }
        return navigationResponse.canShowMIMEType ? .allow : .download
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let failure = error as NSError
        NativeDiagnostics.warning("Web shell load failed: domain=\(failure.domain) code=\(failure.code)",
                                  category: "app_interface")
        // Offline start: open the kept start document; chats come from the device store.
        guard !retriedFromCache, failure.domain == NSURLErrorDomain,
              WebShellRoutes.offlineErrorCodes.contains(failure.code) else { return }
        retriedFromCache = true
        if !loadFromSnapshot() { load(cachePolicy: .returnCacheDataDontLoad) }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        WebShellLaunchTimes.mark(.pageCommitted)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        retriedFromCache = false
    }

    /// iOS ended the page's process (memory, for example while the camera is
    /// open): reload from the device, never `reload()`, which repeats a
    /// simulated (kept) load or waits on the network and can stay blank.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NativeDiagnostics.warning("Web shell content process ended; restoring the page", category: "app_interface")
        recoverPage(.processEnded)
    }
}

// MARK: Web page UI requests

extension WebShellController: WKUIDelegate {
    /// `target=_blank` and `window.open`: the app's own pages load here, others open outside.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if isAppHost(url) { webView.load(navigationAction.request) } else { openExternally(url) }
        }
        return nil
    }

    /// Camera and microphone for the app's own origin without WebKit's extra
    /// "allow this site?" prompt; the one-time iOS permission still applies.
    /// The Swift async name of `webView:requestMediaCapturePermissionForOrigin:
    /// initiatedByFrame:type:decisionHandler:` is `decideMediaCapturePermissionsFor`;
    /// any other name is never called and WebKit shows its own prompt.
    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        let decision = WebShellRoutes.mediaCaptureDecision(
            originProtocol: origin.protocol, originHost: origin.host, originPort: origin.port,
            isMainFrame: frame.isMainFrame, appHost: appOrigin.host() ?? "")
        NativeDiagnostics.event("web_shell_media_capture", category: "app_interface",
                                flags: ["granted": decision == .grant])
        return decision
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async {
        await presentPanel(message: message, cancellable: false)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await presentPanel(message: message, cancellable: true)
    }

    private func presentPanel(message: String, cancellable: Bool) async -> Bool {
        guard let presenter = presentingController() else { return false }
        return await withCheckedContinuation { continuation in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            if cancellable {
                alert.addAction(UIAlertAction(title: AppStrings.cancel, style: .cancel) { _ in
                    continuation.resume(returning: false)
                })
            }
            alert.addAction(UIAlertAction(title: AppStrings.ok, style: .default) { _ in
                continuation.resume(returning: true)
            })
            presenter.present(alert, animated: true)
        }
    }
}

// MARK: Downloads (exports, generated files)

extension WebShellController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("web-shell-downloads", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            NativeDiagnostics.warning("Web shell download folder failed: \(type(of: error))", category: "app_interface")
            return nil
        }
        let name = (suggestedFilename as NSString).lastPathComponent
        let destination = folder.appendingPathComponent(name.isEmpty ? "download" : name)
        downloads[ObjectIdentifier(download)] = destination
        return destination
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)),
              let presenter = presentingController() else { return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        sheet.popoverPresentationController?.sourceView = webView
        sheet.popoverPresentationController?.sourceRect = CGRect(x: webView.bounds.midX, y: webView.bounds.midY,
                                                                 width: 1, height: 1)
        presenter.present(sheet, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        NativeDiagnostics.warning("Web shell download failed: \(type(of: error))", category: "app_interface")
    }
}

/// Breaks the retain cycle between the content controller and the bridge.
@MainActor
private final class WeakScriptHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: WebShellBridge?

    init(target: WebShellBridge) { self.target = target }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let target else {
            replyHandler(nil, "unavailable")
            return
        }
        target.userContentController(userContentController, didReceive: message, replyHandler: replyHandler)
    }
}
/// One answer per liveness check: the page's reply or the timeout, whichever comes first.
@MainActor
private final class WebShellLivenessProbe {
    var continuation: CheckedContinuation<Bool?, Never>?

    func finish(_ answer: Bool?) {
        continuation?.resume(returning: answer)
        continuation = nil
    }
}
#endif
