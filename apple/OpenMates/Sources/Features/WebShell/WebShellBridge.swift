// The small native bridge of the web interface. The web side lives in
// frontend/packages/ui/src/services/nativeAppShell.ts.
//
// The page calls `window.webkit.messageHandlers.openmatesNative.postMessage(
// {type, ...})` and gets a promise back. Only the main frame of the app's own
// https origin is answered. Nothing here carries keys, chat content or session
// credentials: the bridge hands out the APNs token, this installation's id and
// the notification preview public key, reports page readiness and theme,
// plays named haptic cues (the web view has no vibration API) and opens https
// links in the system browser, and hands the page this launch's native start
// times (epoch milliseconds, timing only). `speech.*` messages go to the on-device
// transcription bridge (WebShellSpeechBridge.swift), `camera.*` to the native camera
// (WebShellCameraBridge.swift).
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.bridge.app-origin-only, apple-web-interface.push.web-registers-device,
//   apple-web-interface.bridge.haptics, apple-web-interface.shell.cold-start-timeline,
//   apple-web-interface.shell.content-process-recovery

#if os(iOS)
import UIKit
import WebKit

@MainActor
final class WebShellBridge: NSObject {
    static let handlerName = "openmatesNative"

    /// Runs before any page script, so the web app knows it is in the shell at boot.
    /// Bridge version 2: the app opens the composer's camera (`camera.*`).
    /// `touch` is false for the iOS app running on a Mac: the page then keeps its
    /// desktop scrolling and layout (no root lock, no safe-area frame).
    static var documentStartScript: String {
        """
        Object.defineProperty(window, '__openmatesNativeShell', {
          value: Object.freeze({ platform: 'ios', bridgeVersion: 2, touch: \(WebShellController.isTouchDevice) }),
          writable: false, configurable: false
        });
        """
    }

    weak var controller: WebShellController?
    private var speechBridge: WebShellSpeechBridge?
    private let cameraBridge = WebShellCameraBridge()

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let controller, message.webView === controller.webView, controller.isTrusted(message.frameInfo) else {
            NativeDiagnostics.event("web_shell_bridge_refused", category: "app_interface", flags: [:])
            replyHandler(nil, "untrusted-origin")
            return
        }
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else {
            replyHandler(nil, "invalid-message")
            return
        }
        switch type {
        case "hello":
            replyHandler(helloReply(), nil)
        case "ready":
            ChatLiveActivityCoordinator.shared.pageReady()
            replyHandler(["elapsedMS": controller.pageDidBecomeReady()], nil)
        case "launchTimes":
            replyHandler(WebShellLaunchTimes.snapshot(), nil)
        case "chatVisible":
            replyHandler(["elapsedMS": controller.chatDidBecomeVisible()], nil)
        case "startScreenShown":
            controller.startScreenDidShow(signedIn: body["signedIn"] as? Bool ?? false,
                                          hasChats: body["hasChats"] as? Bool ?? false)
            replyHandler(["ok": true], nil)
        case "signedOut":
            controller.signedOut()
            replyHandler(["ok": true], nil)
        case "appShell":
            guard let kept = body["kept"] as? Bool else {
                replyHandler(nil, "invalid-message")
                return
            }
            controller.appShellKeptDidChange(kept)
            replyHandler(["ok": true], nil)
        case "theme":
            if let dark = body["dark"] as? Bool { controller.pageThemeDidChange(isDark: dark) }
            replyHandler(["ok": true], nil)
        case "server.select":
            let selection = body["selection"] as? String
            let url = body["url"] as? String
            guard let source = message.webView else {
                replyHandler(nil, "untrusted-origin")
                return
            }
            Task { @MainActor in
                do {
                    let profile = try await controller.validatedServer(selection: selection, url: url, from: source)
                    replyHandler(["ok": true], nil)
                    controller.switchServer(to: profile)
                } catch let error as WebShellServerSelectionError {
                    replyHandler(["error": error.rawValue], nil)
                } catch {
                    replyHandler(["error": WebShellServerSelectionError.unavailable.rawValue], nil)
                }
            }
        case "push.registration":
            let source = message.webView
            let prompt = body["prompt"] as? Bool ?? false
            Task { @MainActor in
                let registration = await PushNotificationManager.shared.webShellRegistration(prompt: prompt)
                guard source === controller.webView else {
                    replyHandler(nil, "server-changed")
                    return
                }
                replyHandler(Self.reply(registration), nil)
            }
        case "liveActivity.bind":
            guard let deviceID = body["deviceID"] as? String,
                  let accountID = body["accountID"] as? String,
                  let capability = body["capability"] as? String else {
                replyHandler(nil, "invalid-message")
                return
            }
            do {
                try ChatLiveActivityCoordinator.shared.bind(
                    deviceID: deviceID, accountID: accountID, capability: capability)
                replyHandler(["ok": true], nil)
            } catch {
                replyHandler(nil, "live-activity-registration")
            }
        case "liveActivity.clear":
            Task { @MainActor in
                await ChatLiveActivityCoordinator.shared.revoke()
                replyHandler(["ok": true], nil)
            }
        case "liveActivity.chatStarted":
            ChatLiveActivityCoordinator.shared.chatStarted()
            replyHandler(["ok": true], nil)
        case "haptic":
            guard let name = body["cue"] as? String, let cue = NativeHaptics.webCue(named: name) else {
                replyHandler(nil, "invalid-cue")
                return
            }
            NativeHaptics.shared.webRequested(cue)
            replyHandler(["ok": true], nil)
        case "openExternal":
            guard let raw = body["url"] as? String, let url = URL(string: raw), url.scheme?.lowercased() == "https" else {
                replyHandler(nil, "invalid-url")
                return
            }
            UIApplication.shared.open(url)
            replyHandler(["ok": true], nil)
        case let speech where speech.hasPrefix("speech."):
            // On-device speech to text (WebShellSpeechBridge.swift).
            if speechBridge == nil { speechBridge = WebShellSpeechBridge(webView: controller.webView) }
            speechBridge?.handle(speech, body: body, reply: replyHandler)
        case let camera where camera.hasPrefix("camera."):
            // The composer's camera, downscaled natively (WebShellCameraBridge.swift).
            cameraBridge.handle(camera, body: body, presenter: Self.topPresenter(of: controller.webView),
                                reply: replyHandler)
        default:
            replyHandler(nil, "unknown-type")
        }
    }

    private static func topPresenter(of view: UIView) -> UIViewController? {
        var top = view.window?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }

    private func helloReply() -> [String: Any] {
        [
            "platform": "ios",
            "bridgeVersion": 2,
            "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
            "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        ]
    }

    static func reply(_ registration: WebShellPushRegistration) -> [String: Any] {
        var reply: [String: Any] = [
            "permission": registration.permission,
            "device_id": registration.deviceID,
            "environment": registration.environment,
            "encryption_version": registration.encryptionVersion,
            "platform": PushNotificationManager.apnsPlatform
        ]
        if let token = registration.token { reply["token"] = token }
        if let key = registration.publicKey { reply["notification_public_key"] = key }
        reply["live_activity_supported"] = true
        if let token = ChatLiveActivityCoordinator.shared.pushToStartToken {
            reply["live_activity_start_token"] = token
        }
        return reply
    }
}
#endif
