// Unit tests for the web interface switch and its routing rules (TASK-4146).
// The live page, bridge and permissions are proven by the XCUITest
// `WebInterfaceShellUITests` and on the owner's iPhone.

import XCTest
#if os(iOS)
import WebKit
#endif
@testable import OpenMates

@MainActor
final class WebInterfaceShellTests: XCTestCase {
    #if os(iOS)
    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.server.signed-out-choice
    func testServerSelectionValidatesCustomAddressesAndResolvesHostedProfiles() throws {
        XCTAssertEqual(try WebShellServerSelection.profile(selection: "production", url: nil), .production)
        XCTAssertEqual(try WebShellServerSelection.profile(selection: "development", url: nil), .development)
        XCTAssertEqual(try WebShellServerSelection.profile(selection: "custom", url: "https://mates.example.org"),
                       .custom(domain: "mates.example.org"))
        for invalid in ["http://mates.example.org", "https://mates.example.org/login", "https://user@mates.example.org"] {
            XCTAssertThrowsError(try WebShellServerSelection.profile(selection: "custom", url: invalid))
        }
        let external = try XCTUnwrap(URL(string: "https://example.org/server/select?selection=production"))
        XCTAssertNil(WebShellServerSelection.navigationRequest(external))
        let duplicate = try XCTUnwrap(URL(string: "openmates://server/select?selection=production&selection=development"))
        XCTAssertNil(WebShellServerSelection.navigationRequest(duplicate))
        #if !DEBUG
        XCTAssertEqual(ServerEndpointConfiguration.defaultSelectedDomain, "openmates.org")
        #endif
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.server.isolated-state
    func testWebsiteStoresPersistIndependentlyAcrossServerSwitches() throws {
        let suite = "web-shell-server-choice-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let stores = WebShellWebsiteDataStores(defaults: defaults)
        let dev = stores.store(for: ServerProfile.development.webBaseURL)
        let prod = stores.store(for: ServerProfile.production.webBaseURL)
        let custom = stores.store(for: ServerProfile.custom(domain: "mates.example.org").webBaseURL)
        XCTAssertNil(dev.identifier, "Keep the store from before the app was upgraded")
        XCTAssertNotNil(prod.identifier)
        XCTAssertNotNil(custom.identifier)
        XCTAssertNotEqual(prod.identifier, custom.identifier)
        XCTAssertTrue(prod.isPersistent)
        XCTAssertEqual(WebShellWebsiteDataStores(defaults: defaults).store(for: ServerProfile.production.webBaseURL).identifier,
                       prod.identifier)
    }

    // contract-test: supporting surface=gui.apple assertions=apple-watch.pairing.phone-server
    func testPairedWatchReceivesOnlyAValidatedPhoneServerHint() {
        let key = WatchPairLoginConnectivityPayload.phoneServerDomainKey
        XCTAssertEqual(WatchPairLoginConnectivityPayload.phoneServerProfile(from: [key: "app.dev.openmates.org"]), .development)
        XCTAssertEqual(WatchPairLoginConnectivityPayload.phoneServerProfile(from: [key: "mates.example.org"]),
                       .custom(domain: "mates.example.org"))
        XCTAssertNil(WatchPairLoginConnectivityPayload.phoneServerProfile(from: [key: "http://mates.example.org"]))
        XCTAssertNil(WatchPairLoginConnectivityPayload.phoneServerProfile(from: [:]))
    }
    #endif

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.switch.persisted-choice
    func testLaunchArgumentWinsThenStoredChoiceThenDefault() {
        #if os(iOS)
        XCTAssertEqual(AppInterfaceMode.resolve(arguments: ["app", "--app-interface", "web"], stored: "native"), .web)
        XCTAssertEqual(AppInterfaceMode.resolve(arguments: ["app", "--app-interface", "native"], stored: "web"), .native)
        XCTAssertEqual(AppInterfaceMode.resolve(arguments: ["app"], stored: "web"), .web)
        XCTAssertEqual(AppInterfaceMode.resolve(arguments: ["app"], stored: "bogus"), AppInterfaceMode.defaultMode)
        XCTAssertEqual(AppInterfaceMode.resolve(arguments: ["app"], stored: nil), AppInterfaceMode.defaultMode)
        #else
        XCTAssertEqual(AppInterfaceMode.resolve(arguments: ["app", "--app-interface", "web"], stored: "web"), .native)
        #endif
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.switch.persisted-choice
    func testSwitchLinkIsStoredAndOtherLinksAreNotSwitches() throws {
        let suite = "web-interface-shell-tests"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let settings = AppInterfaceSettings(defaults: defaults, arguments: ["app"])
        XCTAssertFalse(settings.handle(url: try XCTUnwrap(URL(string: "openmates://chat/abc"))))
        XCTAssertFalse(settings.handle(url: try XCTUnwrap(URL(string: "https://example.org/app-interface/web"))))
        XCTAssertTrue(settings.handle(url: try XCTUnwrap(URL(string: "openmates://app-interface/web"))))
        #if os(iOS)
        XCTAssertEqual(settings.mode, .web)
        XCTAssertEqual(defaults.string(forKey: AppInterfaceMode.storageKey), "web")
        #else
        XCTAssertEqual(settings.mode, .native)
        #endif
        XCTAssertTrue(settings.handle(url: try XCTUnwrap(URL(string: "openmates://app-interface/native"))))
        XCTAssertEqual(settings.mode, .native)
        defaults.removePersistentDomain(forName: suite)
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.push.tap-opens-chat
    func testChatLinksBecomeTheWebChatRoute() throws {
        let origin = try XCTUnwrap(URL(string: "https://app.example.org"))
        XCTAssertEqual(WebShellRoutes.route(for: try XCTUnwrap(URL(string: "openmates://chat/chat-1?embed-id=e-2")),
                                            appOrigin: origin),
                       .chat(chatID: "chat-1", embedID: "e-2"))
        XCTAssertEqual(WebShellRoutes.chatFragment(chatID: "chat-1", embedID: "e-2"), "chat-id=chat-1&embed-id=e-2")
        XCTAssertEqual(WebShellRoutes.chatFragment(chatID: "a b&c", embedID: nil), "chat-id=a%20b%26c")
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.push.tap-opens-chat
    func testNotificationTapRouteCarriesTheMessageAndTheWorkflowRun() throws {
        XCTAssertEqual(WebShellRoutes.notificationFragment(chatID: "chat-1", embedID: nil, messageID: "m-1", workflow: nil),
                       "chat-id=chat-1&message-id=m-1")
        let ids = (0..<5).map { _ in UUID().uuidString.lowercased() }
        let route = try XCTUnwrap(WorkflowCompletionRoute.parse([
            "workflow_id": ids[0], "run_id": ids[1], "chat_id": ids[2], "message_id": ids[3], "delivery_id": ids[4]]))
        // Same keys and order as the server's own Workflow message link.
        XCTAssertEqual(WebShellRoutes.notificationFragment(chatID: ids[2], embedID: nil, messageID: nil, workflow: route),
                       "chat-id=\(ids[2])&message-id=\(ids[3])&delivery-id=\(ids[4])&workflow-id=\(ids[0])"
                       + "&run-id=\(ids[1])&workflow-tab=runs")
        // The page queue takes the route; an older page falls back to the hash.
        XCTAssertTrue(WebShellRoutes.openRouteScript.contains("__openmatesOpenNativeRoute"))
        XCTAssertTrue(WebShellRoutes.openRouteScript.contains("window.location.hash = fragment"))
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.push.tap-opens-chat
    func testNotificationTapReachesThePageInEveryAppState() {
        // Closed app (cold start): the route is the start document's hash.
        XCTAssertEqual(WebShellRoutes.routeDelivery(started: false, pageReady: false), .startURL)
        // Started but not yet ready (cache-first start, or a discarded page reloading
        // after the background): it waits for the page's "ready".
        XCTAssertEqual(WebShellRoutes.routeDelivery(started: true, pageReady: false), .afterReady)
        // In front, or back from the background with the page alive: handed over now.
        XCTAssertEqual(WebShellRoutes.routeDelivery(started: true, pageReady: true), .now)
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.foreign-hosts-external
    func testOnlyTheAppOriginLoadsInsideTheShell() throws {
        let origin = try XCTUnwrap(URL(string: "https://app.example.org"))
        let own = try XCTUnwrap(URL(string: "https://app.example.org/#chat-id=x"))
        XCTAssertEqual(WebShellRoutes.route(for: own, appOrigin: origin), .page(own))
        XCTAssertEqual(WebShellRoutes.route(for: try XCTUnwrap(URL(string: "https://evil.example.net/")), appOrigin: origin),
                       .unsupported)
        XCTAssertEqual(WebShellRoutes.route(for: try XCTUnwrap(URL(string: "https://app.example.org:8443/")), appOrigin: origin),
                       .unsupported)
        XCTAssertEqual(WebShellRoutes.route(for: try XCTUnwrap(URL(string: "openmates://settings/x")), appOrigin: origin),
                       .unsupported)
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.shell.offline-cached-start
    func testOfflineErrorsOpenTheCachedApp() {
        XCTAssertTrue(WebShellRoutes.offlineErrorCodes.contains(NSURLErrorNotConnectedToInternet))
        XCTAssertFalse(WebShellRoutes.offlineErrorCodes.contains(NSURLErrorBadServerResponse))
    }

    #if os(iOS)
    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.push.tap-opens-chat
    func testColdNotificationRouteSurvivesAnOfflineStartRetry() throws {
        let controller = WebShellController()
        let fragment = WebShellRoutes.notificationFragment(
            chatID: "test-chat", embedID: nil, messageID: "test-message", workflow: nil)
        controller.openFragment(fragment)
        let first = try XCTUnwrap(controller.lastStartURL)
        XCTAssertEqual(first.fragment, fragment)

        controller.webView(controller.webView, didFailProvisionalNavigation: nil,
                           withError: URLError(.notConnectedToInternet))
        XCTAssertEqual(controller.lastStartURL, first, "A fresh load carries the original notification tap.")
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.bridge.native-media-grant
    func testMediaCaptureIsGrantedNativelyOnlyToTheAppOrigin() {
        // WebKit calls only the exact Objective-C selector; a misnamed Swift method
        // is never called and WebKit shows its own "allow microphone?" prompt.
        let selector = #selector(WKUIDelegate.webView(_:requestMediaCapturePermissionFor:initiatedByFrame:type:decisionHandler:))
        XCTAssertTrue(WebShellController.shared.responds(to: selector))
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "App.Example.org",
                                                           originPort: 0, isMainFrame: true, appHost: "app.example.org"), .grant)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "evil.example.net",
                                                           originPort: 0, isMainFrame: true, appHost: "app.example.org"), .deny)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "http", originHost: "app.example.org",
                                                           originPort: 0, isMainFrame: true, appHost: "app.example.org"), .deny)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "app.example.org",
                                                           originPort: 8443, isMainFrame: true, appHost: "app.example.org"), .deny)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "",
                                                           originPort: 0, isMainFrame: true, appHost: ""), .deny)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "app.example.org",
                                                           originPort: 0, isMainFrame: false,
                                                           appHost: "app.example.org"), .deny)
    }

    #if targetEnvironment(simulator)
    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.bridge.native-media-grant
    func testSimulatorMicrophoneProducesRecordingAndCallSamples() async throws {
        let controller = WebShellController()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previousWindow = scene.windows.first(where: { $0.isKeyWindow })
        let window = UIWindow(windowScene: scene)
        let root = UIViewController()
        window.rootViewController = root
        controller.webView.frame = root.view.bounds
        controller.webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        root.view.addSubview(controller.webView)
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previousWindow?.makeKey()
        }
        let url = controller.appOrigin.appendingPathComponent("simulator-microphone")
        controller.webView.loadSimulatedRequest(URLRequest(url: url), responseHTML: "<p>Simulator microphone</p>")
        try await waitUntil("test page loaded") { controller.webView.url == url && !controller.webView.isLoading }

        // iOS Simulator WebKit supplies a synthetic microphone. Exercise actual
        // getUserMedia, MediaRecorder and Web Audio in the app's WKWebView.
        for call in [false, true] {
            let result = try await controller.webView.callAsyncJavaScript("""
                const context = new AudioContext();
                let stream;
                try {
                    const audio = { echoCancellation: true, noiseSuppression: true };
                    if (call) audio.autoGainControl = true;
                    stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
                    const source = context.createMediaStreamSource(stream);
                    const analyser = context.createAnalyser();
                    source.connect(analyser);
                    await context.resume();
                    const recorder = new MediaRecorder(stream);
                    let recordedBytes = 0;
                    recorder.ondataavailable = event => { recordedBytes += event.data.size; };
                    if (!call) recorder.start();
                    const samples = new Float32Array(analyser.fftSize);
                    let peak = 0;
                    const deadline = performance.now() + 4000;
                    while (performance.now() < deadline && peak < 0.001) {
                        await new Promise(resolve => setTimeout(resolve, 40));
                        analyser.getFloatTimeDomainData(samples);
                        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
                    }
                    if (!call) await new Promise(resolve => {
                        recorder.onstop = resolve;
                        recorder.stop();
                    });
                    return { peak, recordedBytes };
                } finally {
                    stream?.getTracks().forEach(track => track.stop());
                    await context.close();
                }
                """, arguments: ["call": call], in: nil, contentWorld: .page)
            let sample = try XCTUnwrap(result as? [String: NSNumber])
            XCTAssertGreaterThan(sample["peak"]?.doubleValue ?? 0, 0.001, "Microphone samples must contain a signal.")
            if !call {
                XCTAssertGreaterThan(sample["recordedBytes"]?.intValue ?? 0, 0, "MediaRecorder must produce audio.")
            }
        }
    }
    #endif

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.instant-start,apple-web-interface.shell.offline-cached-start
    func testStartDocumentIsKeptPerHostAndOnlyWhenItIsTheWebApp() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("web-shell-snapshot-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = WebShellDocumentSnapshot(directory: directory)
        let origin = try XCTUnwrap(URL(string: "https://app.example.org"))
        let other = try XCTUnwrap(URL(string: "https://app.dev.example.org"))
        let page = Data("<!doctype html><html><head><link href=\"/_app/immutable/entry/start.js\"></head></html>".utf8)

        XCTAssertNil(store.load(for: origin))
        XCTAssertFalse(store.save(page, statusCode: 503, mimeType: "text/html", for: origin))
        XCTAssertFalse(store.save(page, statusCode: 200, mimeType: "application/json", for: origin))
        XCTAssertFalse(store.save(Data("<html>maintenance</html>".utf8), statusCode: 200, mimeType: "text/html", for: origin))
        XCTAssertFalse(store.save(page, statusCode: 200, mimeType: "text/html",
                                  for: try XCTUnwrap(URL(string: "http://app.example.org"))))
        XCTAssertNil(store.load(for: origin))

        XCTAssertTrue(store.save(page, statusCode: 200, mimeType: "text/html", for: origin))
        XCTAssertEqual(store.load(for: origin), String(decoding: page, as: UTF8.self))
        XCTAssertNil(store.load(for: other), "another server never shows this server's page")
        store.remove(for: origin)
        XCTAssertNil(store.load(for: origin))
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.bridge.haptics
    func testWebHapticsUseTheNativeCuesSilentModeAndASmallGap() {
        XCTAssertEqual(NativeHaptics.webCue(named: "tap"), .lightTap)
        XCTAssertEqual(NativeHaptics.webCue(named: "accepted"), .accepted)
        XCTAssertEqual(NativeHaptics.webCue(named: "error"), .error)
        XCTAssertNil(NativeHaptics.webCue(named: "vibrate-forever"))

        var played: [NativeHaptics.Cue] = []
        var now: TimeInterval = 100
        var silent = false
        let haptics = NativeHaptics(enabled: { true }, render: { played.append($0) },
                                    silent: { silent }, clock: { now })
        haptics.webRequested(.lightTap)
        now += 0.05
        haptics.webRequested(.lightTap)
        now += NativeHaptics.webMinimumGap
        haptics.webRequested(.accepted)
        silent = true
        now += 1
        haptics.webRequested(.accepted)
        XCTAssertEqual(played, [.lightTap, .accepted])
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.device-app-shell
    func testServiceWorkerHostsAreTheAppBoundDomainsOnly() {
        let bound = WebShellRoutes.bundleAppBoundDomains
        XCTAssertEqual(Set(bound), ["openmates.org", "app.openmates.org", "app.dev.openmates.org"])
        XCTAssertTrue(WebShellRoutes.isAppBoundHost("openmates.org", boundDomains: bound))
        XCTAssertTrue(WebShellRoutes.isAppBoundHost("app.openmates.org", boundDomains: bound),
                      "Release builds open the production web app here (openmates.org is the website).")
        XCTAssertEqual(ServerEndpointConfiguration.webAppURL(forDomain: "openmates.org").host(), "app.openmates.org",
                       "The app never loads the public website as its interface.")
        XCTAssertEqual(ServerProfile.production.displayDomain, "openmates.org", "The saved choice stays production.")
        XCTAssertTrue(WebShellRoutes.isAppBoundHost("App.Dev.OpenMates.org", boundDomains: bound))
        XCTAssertFalse(WebShellRoutes.isAppBoundHost("openmates.example.org", boundDomains: bound))
        XCTAssertFalse(WebShellRoutes.isAppBoundHost("", boundDomains: bound))
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.never-raw-server-error
    func testServerErrorPagesAreNeverShownAndRetriedQuietly() {
        XCTAssertTrue(WebShellRoutes.isServerErrorPage(statusCode: 500, isMainFrame: true))
        XCTAssertTrue(WebShellRoutes.isServerErrorPage(statusCode: 503, isMainFrame: true))
        XCTAssertFalse(WebShellRoutes.isServerErrorPage(statusCode: 500, isMainFrame: false))
        XCTAssertFalse(WebShellRoutes.isServerErrorPage(statusCode: 404, isMainFrame: true))
        XCTAssertFalse(WebShellRoutes.isServerErrorPage(statusCode: 200, isMainFrame: true))
        XCTAssertEqual((0...5).map { WebShellRoutes.serverRetryDelay(attempt: $0) },
                       [.seconds(2), .seconds(5), .seconds(15), .seconds(30), .seconds(30), .seconds(30)])
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.shell.cold-start-timeline
    func testLaunchTimesCountFromTheTapUnlessIOSPrewarmedTheProcess() {
        let marks: [WebShellLaunchTimes.Step: Double] = [.appInit: 1_000_400, .webViewCreated: 1_000_450]
        let cold = WebShellLaunchTimes.launchSnapshot(marks: marks, processStartEpochMS: 1_000_000, prewarmed: false)
        XCTAssertEqual(cold["zeroEpochMS"] as? Double, 1_000_000)
        XCTAssertEqual(cold["steps"] as? [String: Double],
                       ["shell-app-init": 1_000_400, "shell-webview-created": 1_000_450])
        // A pre-warmed process started long before the tap: count from the app's entry.
        let prewarmed = WebShellLaunchTimes.launchSnapshot(marks: marks, processStartEpochMS: 990_000, prewarmed: true)
        XCTAssertEqual(prewarmed["zeroEpochMS"] as? Double, 1_000_400)
        XCTAssertEqual(prewarmed["prewarmed"] as? Bool, true)
        let unread = WebShellLaunchTimes.launchSnapshot(marks: [.appInit: 5], processStartEpochMS: nil, prewarmed: false)
        XCTAssertEqual(unread["zeroEpochMS"] as? Double, 5)
    }
    #endif

    #if os(iOS)
    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.shell.content-process-recovery
    func testRecoveryRestoresTheOpenChatAndBacksOffWithoutGivingUp() throws {
        let origin = try XCTUnwrap(URL(string: "https://app.example.org/"))
        var recovery = WebShellRecovery()
        recovery.noteURL(URL(string: "https://app.example.org/#chat-id=abc"), appOrigin: origin)
        recovery.noteURL(URL(string: "https://elsewhere.example.org/#chat-id=other"), appOrigin: origin)
        XCTAssertEqual(recovery.restoreURL(appOrigin: origin).absoluteString, "https://app.example.org/#chat-id=abc")
        XCTAssertEqual(recovery.begin(.processEnded), .zero)
        XCTAssertEqual(recovery.begin(.blank), .zero)
        XCTAssertEqual(recovery.begin(.unresponsive), .seconds(2))
        for _ in 0..<10 { _ = recovery.begin(.processEnded) }
        XCTAssertEqual(recovery.begin(.processEnded), .seconds(10), "Later restores wait at most 10 s and never stop.")
        let report = try XCTUnwrap(recovery.takeReport())
        XCTAssertEqual(report.reason, .processEnded)
        XCTAssertEqual(report.count, 14)
        XCTAssertNil(recovery.takeReport(), "The page hears about a restore once.")
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.shell.content-process-recovery
    func testCameraPhotosAreDownscaledToTheLongestEdgeLimit() {
        XCTAssertEqual(WebShellCameraBridge.targetSize(for: CGSize(width: 1512, height: 2016), scale: 2),
                       CGSize(width: 1920, height: 2560))
        XCTAssertEqual(WebShellCameraBridge.targetSize(for: CGSize(width: 800, height: 600), scale: 1),
                       CGSize(width: 800, height: 600))
        XCTAssertFalse(WebShellCameraBridge.isPhotoID("../secret"), "Only photo ids name kept files.")
        XCTAssertTrue(WebShellCameraBridge.isPhotoID(UUID().uuidString.lowercased()))
    }

    /// Kills the real web content process (WebKit's test hook) and checks the
    /// shell reloads the app at the chat that was open instead of staying blank.
    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.content-process-recovery
    func testKilledWebContentProcessReloadsTheAppAtTheOpenChat() async throws {
        let controller = WebShellController()
        controller.startIfNeeded()
        var components = try XCTUnwrap(URLComponents(url: controller.appOrigin, resolvingAgainstBaseURL: false))
        components.fragment = "chat-id=recovery-test"
        let chatURL = try XCTUnwrap(components.url)
        controller.webView.loadHTMLString("<html><body><p>chat</p></body></html>", baseURL: chatURL)
        try await waitUntil("the test page is shown") { controller.webView.url?.fragment == "chat-id=recovery-test" && !controller.webView.isLoading }

        let kill = NSSelectorFromString("_killWebContentProcess")
        if controller.webView.responds(to: kill) {
            controller.webView.perform(kill)
        } else {
            controller.simulateContentProcessEndForTesting()
        }
        try await waitUntil("the shell restores the page") { controller.recoveryCount == 1 }
        try await waitUntil("the reload targets the open chat") {
            controller.lastStartURL?.fragment == "chat-id=recovery-test"
        }
        XCTAssertEqual(controller.recoveryCount, 1, "One process end, one restore.")
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.fixed-root
    func testTheWebViewsOwnScrollViewNeverScrollsOrBounces() {
        let controller = WebShellController()
        let scrollView = controller.webView.scrollView
        XCTAssertFalse(scrollView.isScrollEnabled, "The page itself never scrolls; its inner areas do.")
        XCTAssertFalse(scrollView.bounces, "No rubber band that pulls the whole app down.")
        XCTAssertFalse(scrollView.alwaysBounceVertical)
        XCTAssertFalse(scrollView.alwaysBounceHorizontal)
        XCTAssertEqual(scrollView.contentInsetAdjustmentBehavior, .never)
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.no-accessory-bar
    func testFocusedPageInputsGetNoFormAccessoryBar() throws {
        let controller = WebShellController()
        let content = try XCTUnwrap(WebShellAccessoryBar.contentView(of: controller.webView),
                                    "WebKit's content view takes the keyboard focus.")
        XCTAssertNil(content.inputAccessoryView, "No arrows-and-check bar above the keyboard.")
        XCTAssertTrue(WebShellAccessoryBar.hide(in: controller.webView), "Hiding twice is harmless.")
        // Only the bar changes: the content view is a subclass of WebKit's own and takes
        // focus exactly as a plain web view's does (outside a window both may decline it).
        let plain = try XCTUnwrap(WebShellAccessoryBar.contentView(of: WKWebView()))
        XCTAssertTrue(content.isKind(of: type(of: plain)), "The keyboard view keeps WebKit's behaviour.")
        XCTAssertEqual(content.canBecomeFirstResponder, plain.canBecomeFirstResponder,
                       "The keyboard itself comes up as it does without the change.")
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.launch-cover
    func testLaunchCoverShowsTheKeptStartScreenUntilThePageDrawsItsOwn() throws {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("cover-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let cover = WebShellLaunchCover(folder: folder)
        let screen = UIScreen.main
        let (window, container) = Self.containerInWindow(screen.bounds)
        defer { window.isHidden = true }
        XCTAssertFalse(cover.show(over: UIView(frame: screen.bounds)), "Not laid out in a window yet: no cover.")
        XCTAssertFalse(cover.show(over: container), "No kept picture, no cover.")

        let format = UIGraphicsImageRendererFormat.default()
        format.scale = screen.scale
        let picture = UIGraphicsImageRenderer(size: screen.bounds.size, format: format).image { context in
            UIColor.gray.setFill()
            context.fill(CGRect(origin: .zero, size: screen.bounds.size))
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try XCTUnwrap(picture.jpegData(compressionQuality: 0.8))
            .write(to: folder.appendingPathComponent(WebShellLaunchCover.fileName))

        XCTAssertTrue(cover.show(over: container), "The kept start screen is on screen at once.")
        XCTAssertTrue(cover.isShown)
        let shown = try XCTUnwrap(container.subviews.last)
        XCTAssertEqual(shown.accessibilityIdentifier, "web-interface-launch-cover")
        XCTAssertTrue(shown.isUserInteractionEnabled, "Taps never reach the page behind a picture.")
        XCTAssertEqual(shown.frame, container.bounds, "The picture fills the laid-out view, never shifted.")
        container.frame = CGRect(x: 0, y: 0, width: screen.bounds.width / 2, height: screen.bounds.height)
        cover.layout(in: container)
        XCTAssertFalse(cover.isShown, "A picture of another size goes instead of showing shifted or squeezed.")
        cover.hide()
        XCTAssertFalse(cover.isShown)

        container.frame = screen.bounds
        cover.forget()
        XCTAssertFalse(cover.show(over: container), "Signed out: the picture is gone.")
    }

    /// A view laid out in a window, as the web shell's container is at launch.
    private static func containerInWindow(_ frame: CGRect) -> (UIWindow, UIView) {
        let window = UIWindow(frame: frame)
        let container = UIView(frame: frame)
        window.addSubview(container)
        window.isHidden = false
        return (window, container)
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.never-blank-start
    func testLaunchCoverStaysUntilThePageReallyDrawsAndIsNeverKeptMoved() async throws {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("cover-stays-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let screen = UIScreen.main
        let picture = UIGraphicsImageRenderer(size: screen.bounds.size).image { context in
            UIColor.gray.setFill()
            context.fill(CGRect(origin: .zero, size: screen.bounds.size))
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try XCTUnwrap(picture.jpegData(compressionQuality: 0.8))
            .write(to: folder.appendingPathComponent(WebShellLaunchCover.fileName))
        let cover = WebShellLaunchCover(folder: folder)
        let (window, container) = Self.containerInWindow(screen.bounds)
        defer { window.isHidden = true }
        XCTAssertTrue(cover.show(over: container))
        try await Task.sleep(for: .seconds(5))
        XCTAssertTrue(cover.isShown, "No timer uncovers a page that has not drawn (builds 126, 127: blank grey).")
        cover.hide()

        XCTAssertTrue(WebShellLaunchCover.isKeepable(contentOffset: .zero, zoomScale: 1, minimumZoomScale: 1))
        XCTAssertFalse(WebShellLaunchCover.isKeepable(contentOffset: CGPoint(x: 195, y: 0), zoomScale: 1, minimumZoomScale: 1),
                       "A page moved sideways is never kept as the next launch's picture.")
        XCTAssertFalse(WebShellLaunchCover.isKeepable(contentOffset: .zero, zoomScale: 1.5, minimumZoomScale: 1))
        XCTAssertTrue(WebShellLaunchCover.fileName.hasPrefix("start-screen-"),
                      "Each build keeps its own picture; an older build's picture is never shown.")

        try XCTUnwrap(picture.jpegData(compressionQuality: 0.8))
            .write(to: folder.appendingPathComponent("start-screen.jpg"))
        cover.forget()
        let left = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        XCTAssertEqual(left, [], "Sign-out deletes the pictures of every build.")
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.never-blank-start
    func testStartThatNeverDrawsShowsTheFailureScreenOnce() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "start-guard-\(UUID().uuidString)"))
        let guardian = WebShellStartGuard(defaults: defaults)
        var failures: [Int] = []
        guardian.begin(timeout: .milliseconds(50), probe: { false }, onFailure: { failures.append($0) })
        XCTAssertEqual(guardian.state, .starting)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(guardian.state, .failed, "Nothing drawn: the native failure screen, never a blank screen.")
        XCTAssertEqual(failures.count, 1)
        XCTAssertTrue(guardian.shouldSendAutomaticReport(), "The first failure sends a diagnostic report.")
        XCTAssertFalse(guardian.shouldSendAutomaticReport(), "Repeated failures do not flood reports.")

        XCTAssertTrue(guardian.pageRendered(), "A late draw ends the failure screen.")
        XCTAssertEqual(guardian.state, .rendered)

        guardian.begin(timeout: .milliseconds(50), probe: { true }, onFailure: { failures.append($0) })
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(guardian.state, .rendered, "A page that shows content without reporting counts as drawn.")

        guardian.begin(timeout: .milliseconds(200), probe: { false }, onFailure: { failures.append($0) })
        guardian.pageRendered()
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(failures.count, 1, "A start that drew in time never fails.")

        var drawn = false
        guardian.begin(timeout: .milliseconds(50), lateCheck: .milliseconds(50),
                       probe: { drawn }, onFailure: { failures.append($0) })
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(guardian.state, .failed)
        drawn = true
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(guardian.state, .rendered,
                       "A page that draws after the failure screen appeared removes it without reporting.")
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.never-blank-start,apple-web-interface.shell.content-process-recovery
    func testOnlyContentAPersonCanSeeCountsAsDrawn() async throws {
        let offScreen = "<div style='position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden'>"
            + "<h1>Your AI team for getting things done</h1><p>Plan trips, discuss news, build projects</p></div>"
        let shown = "<h1>Hey there! Explore some example chats</h1>"
        let cases: [(name: String, body: String, start: Bool, alive: Bool)] = [
            ("only search engine text", offScreen, false, false),
            ("empty", "", false, false),
            ("not displayed", "<div style='display:none'>\(shown)</div>", false, false),
            ("invisible", "<div style='visibility:hidden'>\(shown)</div>", false, false),
            ("still transparent", "<div style='opacity:0'>\(shown)</div>", false, true),
            ("start screen", offScreen + shown, true, true),
            ("large picture", offScreen + "<svg width='300' height='300'></svg>", true, true),
            ("small spinner", offScreen + "<svg width='40' height='40'></svg>", false, true),
        ]
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        for page in cases {
            webView.loadHTMLString("<!doctype html><html><head><meta name='viewport' content='width=device-width'></head>"
                + "<body>\(page.body)</body></html>", baseURL: nil)
            try await Task.sleep(for: .milliseconds(100))
            let deadline = Date().addingTimeInterval(20)
            while webView.isLoading, Date() < deadline { try await Task.sleep(for: .milliseconds(50)) }
            XCTAssertFalse(webView.isLoading, "\(page.name): the test page loads.")
            let start = try await webView.callAsyncJavaScript(WebShellStartGuard.contentProbeScript, contentWorld: .page) as? Bool
            let alive = try await webView.callAsyncJavaScript(WebShellRecovery.probeScript, contentWorld: .page) as? Bool
            XCTAssertEqual(start, page.start, "\(page.name): counts as a drawn start.")
            XCTAssertEqual(alive, page.alive, "\(page.name): counts as a page that is not blank.")
        }
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.never-blank-start
    func testResetCachedAppFilesKeepsLoginKeysAndUnsentMessages() {
        let types = WebShellStartGuard.cachedAppFileTypes
        XCTAssertTrue(types.contains(WKWebsiteDataTypeServiceWorkerRegistrations))
        XCTAssertTrue(types.contains(WKWebsiteDataTypeFetchCache), "The service worker's kept files go.")
        for kept in [WKWebsiteDataTypeIndexedDBDatabases, WKWebsiteDataTypeLocalStorage, WKWebsiteDataTypeCookies,
                     WKWebsiteDataTypeSessionStorage, WKWebsiteDataTypeWebSQLDatabases, WKWebsiteDataTypeFileSystem] {
            XCTAssertFalse(types.contains(kept), "\(kept) holds the login, keys or unsent messages and stays.")
        }
        let payload = WebShellStartGuard.reportPayload(state: ["server_host": "app.example.org", "elapsed_ms": 8000])
        XCTAssertEqual(payload["issue_type"] as? String, "bug_report")
        XCTAssertEqual(payload["send_email_notification"] as? Bool, false)
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.shell.launch-cover
    func testLaunchCoverIsOnlyUsedFreshAndAtTheSameScreenSize() {
        let size = CGSize(width: 390, height: 844)
        XCTAssertTrue(WebShellLaunchCover.isUsable(pictureSize: size, screenSize: size, age: 60))
        XCTAssertFalse(WebShellLaunchCover.isUsable(pictureSize: size, screenSize: CGSize(width: 844, height: 390), age: 60),
                       "Rotated or another device: no cover.")
        XCTAssertFalse(WebShellLaunchCover.isUsable(pictureSize: size, screenSize: size, age: 8 * 24 * 3600),
                       "Older than 7 days: no cover.")
    }

    // contract-test: direct surface=gui.apple assertions=apple-web-interface.shell.ipad-layout
    func testWebViewEndsAtADockedKeyboardOnly() {
        let screen = CGRect(x: 0, y: 0, width: 1180, height: 820)
        let docked = CGRect(x: 0, y: 422, width: 1180, height: 398)
        XCTAssertEqual(WebShellKeyboardFrame.overlap(keyboard: docked, in: screen), 398,
                       "Landscape iPad: the web view ends at the keyboard's top edge.")
        XCTAssertEqual(WebShellKeyboardFrame.webViewFrame(in: screen, keyboardOverlap: 398),
                       CGRect(x: 0, y: 0, width: 1180, height: 422))
        let floating = CGRect(x: 400, y: 300, width: 320, height: 260)
        XCTAssertEqual(WebShellKeyboardFrame.overlap(keyboard: floating, in: screen), 0,
                       "A floating keyboard leaves the page full size.")
        XCTAssertEqual(WebShellKeyboardFrame.overlap(keyboard: .null, in: screen), 0, "Hidden keyboard.")
        let hidden = CGRect(x: 0, y: 820, width: 1180, height: 398)
        XCTAssertEqual(WebShellKeyboardFrame.overlap(keyboard: hidden, in: screen), 0, "Keyboard moved off screen.")
        // Stage Manager: a window that ends above the keyboard is not covered by it.
        let window = CGRect(x: 100, y: 40, width: 900, height: 360)
        XCTAssertEqual(WebShellKeyboardFrame.overlap(keyboard: docked, in: window), 0)
        // A window reaching into the keyboard ends where it starts.
        let tall = CGRect(x: 100, y: 40, width: 900, height: 780)
        XCTAssertEqual(WebShellKeyboardFrame.overlap(keyboard: docked, in: tall), 398)
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.shell.ipad-layout
    func testRootPageCannotBeMoved() {
        let scrollView = UIScrollView(frame: CGRect(x: 0, y: 0, width: 400, height: 400))
        scrollView.contentSize = CGSize(width: 400, height: 1200)
        let observation = WebShellController.keepRootInPlace(scrollView)
        scrollView.contentOffset = CGPoint(x: 0, y: 300)
        XCTAssertEqual(scrollView.contentOffset, .zero, "The keyboard cannot scroll the root page away.")
        observation.invalidate()
    }

    private func waitUntil(_ what: String, timeout: TimeInterval = 15,
                           _ condition: @MainActor () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { XCTFail("Timed out waiting until \(what)"); return }
            try await Task.sleep(for: .milliseconds(100))
        }
    }
    #endif
}
