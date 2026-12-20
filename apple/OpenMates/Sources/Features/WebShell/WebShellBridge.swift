// The small native bridge of the web interface. The web side lives in
// frontend/packages/ui/src/services/nativeAppShell.ts.
//
// The page calls `window.webkit.messageHandlers.openmatesNative.postMessage(
// {type, ...})` and gets a promise back. Only the main frame of the app's own
// https origin is answered. Nothing here carries keys, chat content or session
// credentials: the bridge hands out the APNs token, this installation's id and
// the notification preview public key, reports page readiness and theme,
// plays named haptic cues (the web view has no vibration API) and opens https
// links in the system browser. `speech.*` messages go to the on-device
// transcription bridge (WebShellSpeechBridge.swift).
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.bridge.app-origin-only, apple-web-interface.push.web-registers-device,
//   apple-web-interface.bridge.haptics

#if os(iOS)
import UIKit
import WebKit

@MainActor
final class WebShellBridge: NSObject {
    static let handlerName = "openmatesNative"

    /// Runs before any page script, so the web app knows it is in the shell at boot.
    static let documentStartScript = """
    Object.defineProperty(window, '__openmatesNativeShell', {
      value: Object.freeze({ platform: 'ios', bridgeVersion: 1 }), writable: false, configurable: false
    });
    """

    weak var controller: WebShellController?
    private var speechBridge: WebShellSpeechBridge?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let controller, controller.isTrusted(message.frameInfo) else {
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
            replyHandler(["elapsedMS": controller.pageDidBecomeReady()], nil)
        case "chatVisible":
            replyHandler(["elapsedMS": controller.chatDidBecomeVisible()], nil)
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
        case "push.registration":
            let prompt = body["prompt"] as? Bool ?? false
            Task { @MainActor in
                let registration = await PushNotificationManager.shared.webShellRegistration(prompt: prompt)
                replyHandler(Self.reply(registration), nil)
            }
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
        default:
            replyHandler(nil, "unknown-type")
        }
    }

    private func helloReply() -> [String: Any] {
        [
            "platform": "ios",
            "bridgeVersion": 1,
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
            "platform": "apns"
        ]
        if let token = registration.token { reply["token"] = token }
        if let key = registration.publicKey { reply["notification_public_key"] = key }
        return reply
    }
}
#endif
