// Smoke test for the web interface switch (TASK-4146): launching with
// `--app-interface web` replaces the native interface with the full-screen web
// shell. The server domain points at a reserved, never-resolving name, so the
// test needs no credentials and reaches no OpenMates server; the live page,
// passkeys and push are proven on the owner's iPhone.

import UIKit
import XCTest

@MainActor
final class WebInterfaceShellUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.switch.persisted-choice,apple-web-interface.shell.real-origin
    func testWebModeShowsTheWebShellInsteadOfTheNativeInterface() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--app-interface", "web"]
        app.launchEnvironment["OPENMATES_SERVER_DOMAIN"] = "web-shell-test.invalid"
        app.launch()

        let shell = app.descendants(matching: .any)["web-interface-shell"]
        XCTAssertTrue(shell.waitForExistence(timeout: 20), "The web shell must replace the native interface in web mode.")
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 10), "The shell must host a web view.")

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Web interface shell (offline test domain)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // contract-test: supporting surface=gui.apple assertions=apple-web-interface.shell.launch-cover
    func testColdStartCoverFillsTheFirstFrame() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--app-interface", "web"]
        app.launchEnvironment["OPENMATES_SERVER_DOMAIN"] = "web-shell-test.invalid"
        app.launchEnvironment["OPENMATES_UI_TEST_LAUNCH_COVER"] = "1"
        app.launch()

        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = "Cold start launch cover"
        attachment.lifetime = .keepAlways
        add(attachment)

        let image = try XCTUnwrap(screenshot.image.cgImage)
        let left = try color(at: image.width / 4, in: image)
        let right = try color(at: image.width * 3 / 4, in: image)
        XCTAssertGreaterThan(left[0], 200, "The cover must paint the left half on the first frame.")
        XCTAssertLessThan(left[2], 50)
        XCTAssertGreaterThan(right[2], 200, "The cover must paint the right half on the first frame.")
        XCTAssertLessThan(right[0], 50)
    }

    private func color(at x: Int, in image: CGImage) throws -> [UInt8] {
        let point = CGRect(x: x, y: image.height / 2, width: 1, height: 1)
        let pixel = try XCTUnwrap(image.cropping(to: point))
        var rgba = [UInt8](repeating: 0, count: 4)
        try rgba.withUnsafeMutableBytes { bytes in
            let context = try XCTUnwrap(CGContext(
                data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            context.draw(pixel, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        }
        return rgba
    }
}
