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
    // contract-test: direct surface=gui.apple assertions=apple-web-interface.bridge.native-media-grant
    func testMediaCaptureIsGrantedNativelyOnlyToTheAppOrigin() {
        // WebKit calls only the exact Objective-C selector; a misnamed Swift method
        // is never called and WebKit shows its own "allow microphone?" prompt.
        let selector = #selector(WKUIDelegate.webView(_:requestMediaCapturePermissionFor:initiatedByFrame:type:decisionHandler:))
        XCTAssertTrue(WebShellController.shared.responds(to: selector))
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "App.Example.org",
                                                           originPort: 0, appHost: "app.example.org"), .grant)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "evil.example.net",
                                                           originPort: 0, appHost: "app.example.org"), .deny)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "http", originHost: "app.example.org",
                                                           originPort: 0, appHost: "app.example.org"), .deny)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "app.example.org",
                                                           originPort: 8443, appHost: "app.example.org"), .deny)
        XCTAssertEqual(WebShellRoutes.mediaCaptureDecision(originProtocol: "https", originHost: "",
                                                           originPort: 0, appHost: ""), .deny)
    }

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
        XCTAssertEqual(Set(bound), ["openmates.org", "app.dev.openmates.org"])
        XCTAssertTrue(WebShellRoutes.isAppBoundHost("openmates.org", boundDomains: bound))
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
    #endif
}
