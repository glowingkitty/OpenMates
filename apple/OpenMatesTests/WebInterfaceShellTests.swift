// Unit tests for the web interface switch and its routing rules (TASK-4146).
// The live page, bridge and permissions are proven by the XCUITest
// `WebInterfaceShellUITests` and on the owner's iPhone.

import XCTest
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
}
