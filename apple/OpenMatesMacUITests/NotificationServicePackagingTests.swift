import AppKit
import XCTest

@MainActor
final class NotificationServicePackagingTests: XCTestCase {
    // contract-test: supporting surface=gui.apple assertions=apple-notifications.payload.privacy-safe
    func testMacAppEmbedsNotificationService() throws {
        let bundleID = "org.openmates.app"
        let app = XCUIApplication()
        app.launch()
        defer { app.terminate() }

        let runningApps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        XCTAssertEqual(runningApps.count, 1)
        let appURL = try XCTUnwrap(runningApps.first?.bundleURL)
        let appBundle = try XCTUnwrap(Bundle(url: appURL))
        let plugins = try XCTUnwrap(appBundle.builtInPlugInsURL)
        let service = try XCTUnwrap(Bundle(url: plugins.appendingPathComponent("OpenMatesNotificationService_macOS.appex")))
        let configuration = try XCTUnwrap(service.object(forInfoDictionaryKey: "NSExtension") as? [String: String])

        XCTAssertEqual(service.bundleIdentifier, bundleID + ".notification-servicemacos")
        XCTAssertEqual(configuration["NSExtensionPointIdentifier"], "com.apple.usernotifications.service")
        let principalClass = try XCTUnwrap(configuration["NSExtensionPrincipalClass"])
        XCTAssertTrue(principalClass.hasSuffix(".NotificationService"))
        XCTAssertFalse(principalClass.contains("$("))
        XCTAssertNotNil(service.executableURL)
    }
}
