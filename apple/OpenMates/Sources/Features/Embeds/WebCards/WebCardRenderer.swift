// The shared, pre-warmed web view that renders message cards with the web
// app's own Svelte components.
//
// One hidden WKWebView sits behind the app's root view. Requests run one at a
// time: lay out a reply, render one card slot, measure it and snapshot it.
// The transcript shows the snapshot, so scrolling never runs web content.
// Taps on a snapshot are replayed on the live card (`tap`). The renderer gets
// decrypted display data only; keys, tokens and account network stay native,
// its data store is non-persistent and its CSP allows no network except the
// image proxy cards already use.
//
// Design: docs/architecture/apple/web-card-renderer.md
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/apple-renderer/src/main.ts (window.OMCards)
//          frontend/packages/ui/src/components/ReadOnlyMessage.svelte
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.rendering.apple-shared-web-cards, chats.rendering.embed-references-never-raw

import SwiftUI
import WebKit
#if canImport(UIKit)
import UIKit
typealias WebCardImage = UIImage
#else
import AppKit
typealias WebCardImage = NSImage
#endif

/// The snapshot is never mutated after it is taken.
struct WebCardRendering: @unchecked Sendable {
    let image: WebCardImage
    let measure: WebCardMeasure
}

@MainActor
final class WebCardRenderer: NSObject {
    static let shared = WebCardRenderer()

    private static let bootTimeout: Duration = .seconds(20)
    private static let messageHandler = "omCards"

    private var webView: WKWebView?
    private var isReady = false
    private var configured: (theme: String, locale: String)?
    private var tail: Task<Void, Never>?
    private var tapEvents: [WebCardEvent]?
    private var layoutKeys: [String: String] = [:]
    private var bootStart: CFAbsoluteTime = 0

    /// Creates the web view and loads the bundle; safe to call repeatedly.
    func warmUp() {
        guard webView == nil, let host = Self.hostView() else { return }
        guard let root = WebCardSchemeHandler.bundledRoot() else {
            NativeSyncPerfLog.warning("[WebCards] renderer bundle missing")
            return
        }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(
            WebCardSchemeHandler(rendererRoot: root, localeRoot: WebCardSchemeHandler.bundledLocales()),
            forURLScheme: WebCardSchemeHandler.scheme)
        configuration.userContentController.add(WeakScriptHandler(self), name: Self.messageHandler)
        configuration.suppressesIncrementalRendering = false
        let view = WKWebView(frame: CGRect(origin: .zero, size: Self.viewport(for: host)), configuration: configuration)
        view.navigationDelegate = self
        #if canImport(UIKit)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.isUserInteractionEnabled = false
        // Behind the opaque root view: rendered and snapshotted, never seen.
        host.insertSubview(view, at: 0)
        #else
        view.setValue(false, forKey: "drawsBackground")
        host.addSubview(view, positioned: .below, relativeTo: nil)
        #endif
        webView = view
        bootStart = NativeSyncPerfLog.now()
        view.load(URLRequest(url: WebCardSchemeHandler.entryURL))
    }

    /// Lays out a reply's cards with the web parser. Cached per layout key.
    func layout(messageID: String, layoutKey: String, markdown: String, isUserMessage: Bool, chatID: String?, projectFocus: WebCardProjectFocus? = nil,
                seeds: [WebCardSeed], theme: ColorScheme) async throws -> WebCardMessageLayout {
        try await serialized { [self] in
            try await prepare(theme: theme)
            let request: [String: Any] = [
                "messageId": messageID, "markdown": markdown,
                "role": isUserMessage ? "user" : "assistant",
                "chatId": chatID ?? NSNull(), "embeds": seeds.map(\.jsValue),
                "projectFocus": projectFocus.map { ["projectId": $0.projectID, "name": $0.name] } ?? NSNull(),
            ]
            let reply = try await call("layout", request)
            guard let slots = reply["slots"] as? [[String: Any]] else { throw WebCardRendererError.unexpectedReply("layout") }
            layoutKeys[messageID] = layoutKey
            return WebCardMessageLayout(messageID: messageID, layoutKey: layoutKey, slots: slots.compactMap { slot in
                guard let id = slot["slotId"] as? String else { return nil }
                return WebCardSlot(slotID: id, embedType: slot["embedType"] as? String ?? "",
                                   embedIDs: slot["embedIds"] as? [String] ?? [])
            })
        }
    }

    /// Renders one card slot at `width` points and snapshots it.
    func render(layout: WebCardMessageLayout, slot: WebCardSlot, width: CGFloat,
                theme: ColorScheme) async throws -> WebCardRendering {
        try await serialized { [self] in
            try await prepare(theme: theme)
            try requireLayout(layout)
            let start = NativeSyncPerfLog.now()
            let reply = try await call("render", slotRequest(layout, slot, width))
            let measure = try Self.measure(reply)
            let image = try await snapshot(measure)
            NativeSyncPerfLog.info("[WebCards] rendered type=\(slot.embedType) ms=\(NativeSyncPerfLog.ms(since: start))")
            return WebCardRendering(image: image, measure: measure)
        }
    }

    /// Replays a tap at `point` (card coordinates) on the live card.
    func tap(layout: WebCardMessageLayout, slot: WebCardSlot, width: CGFloat, point: CGPoint,
             theme: ColorScheme) async throws -> (WebCardTapOutcome, WebCardRendering?) {
        try await serialized { [self] in
            try await prepare(theme: theme)
            try requireLayout(layout)
            tapEvents = []
            defer { tapEvents = nil }
            var request = slotRequest(layout, slot, width)
            request["x"] = Double(point.x)
            request["y"] = Double(point.y)
            let reply = try await call("tap", request)
            guard let result = reply["result"] as? [String: Any] else { throw WebCardRendererError.unexpectedReply("tap") }
            let measure = try Self.measure(result)
            let changed = reply["changed"] as? Bool ?? false
            let rendering = changed ? WebCardRendering(image: try await snapshot(measure), measure: measure) : nil
            return (WebCardTapOutcome(changed: changed, measure: measure, events: tapEvents ?? []), rendering)
        }
    }

    func forget(messageID: String) {
        layoutKeys[messageID] = nil
        guard let webView, isReady else { return }
        webView.callAsyncJavaScript("window.OMCards.forget(id)", arguments: ["id": messageID], in: nil, in: .page) { _ in }
    }

    // MARK: - Internals

    private func slotRequest(_ layout: WebCardMessageLayout, _ slot: WebCardSlot, _ width: CGFloat) -> [String: Any] {
        ["requestId": UUID().uuidString, "messageId": layout.messageID, "slotId": slot.slotID, "width": Double(width.rounded())]
    }

    /// The page keeps one parsed layout per message; a newer layout replaces it.
    private func requireLayout(_ layout: WebCardMessageLayout) throws {
        guard layoutKeys[layout.messageID] == layout.layoutKey else {
            throw WebCardRendererError.unexpectedReply("stale layout")
        }
    }

    /// Runs operations strictly one after another: the page has one card stage.
    private func serialized<T: Sendable>(_ operation: @escaping @MainActor () async throws -> T) async throws -> T {
        let previous = tail
        let task = Task { @MainActor () throws -> T in
            await previous?.value
            return try await operation()
        }
        tail = Task { @MainActor in _ = await task.result }
        return try await task.value
    }

    private func prepare(theme: ColorScheme) async throws {
        warmUp()
        guard webView != nil else {
            throw WebCardSchemeHandler.bundledRoot() == nil ? WebCardRendererError.bundleMissing : WebCardRendererError.noHostWindow
        }
        try await waitUntilReady()
        let wanted = (theme: theme == .dark ? "dark" : "light", locale: LocalizationManager.shared.currentLanguage.code)
        if configured?.theme != wanted.theme || configured?.locale != wanted.locale {
            _ = try await call("configure", ["theme": wanted.theme, "locale": wanted.locale])
            configured = wanted
        }
    }

    /// Waits for the page's `ready` event; polls so a timeout never strands a waiter.
    private func waitUntilReady() async throws {
        let deadline = ContinuousClock.now + Self.bootTimeout
        while !isReady {
            guard ContinuousClock.now < deadline else { throw WebCardRendererError.bootTimedOut }
            try await Task.sleep(for: .milliseconds(30))
        }
    }

    private func call(_ function: String, _ argument: [String: Any]) async throws -> [String: Any] {
        guard let webView else { throw WebCardRendererError.noHostWindow }
        let value = try await webView.callAsyncJavaScript(
            "return await window.OMCards.\(function)(request)", arguments: ["request": argument],
            in: nil, contentWorld: .page)
        if value == nil || value is NSNull { return [:] }
        guard let reply = value as? [String: Any] else { throw WebCardRendererError.unexpectedReply(function) }
        return reply
    }

    private static func measure(_ reply: [String: Any]) throws -> WebCardMeasure {
        guard let height = reply["height"] as? Double else { throw WebCardRendererError.unexpectedReply("measure") }
        return WebCardMeasure(height: CGFloat(height),
                              contentWidth: CGFloat(reply["contentWidth"] as? Double ?? reply["width"] as? Double ?? 0),
                              empty: reply["empty"] as? Bool ?? true,
                              text: reply["text"] as? String ?? "")
    }

    private func snapshot(_ measure: WebCardMeasure) async throws -> WebCardImage {
        guard let webView, measure.height > 0, measure.contentWidth > 0 else { throw WebCardRendererError.snapshotFailed }
        let base = webView.superview.map(Self.viewport(for:)) ?? webView.frame.size
        let size = CGSize(width: max(base.width, measure.contentWidth), height: max(base.height, measure.height))
        if webView.frame.size != size {
            webView.frame = CGRect(origin: .zero, size: size)
            // Let the page lay out at the new viewport before capturing.
            _ = try await webView.callAsyncJavaScript(
                "await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
                arguments: [:], in: nil, contentWorld: .page)
        }
        let configuration = WKSnapshotConfiguration()
        configuration.rect = CGRect(x: 0, y: 0, width: measure.contentWidth, height: measure.height)
        configuration.afterScreenUpdates = true
        return try await webView.takeSnapshot(configuration: configuration)
    }

    fileprivate func receive(_ body: Any) {
        guard let event = body as? [String: Any], let type = event["type"] as? String else { return }
        switch type {
        case "ready":
            isReady = true
            NativeSyncPerfLog.info("[WebCards] renderer ready ms=\(NativeSyncPerfLog.ms(since: bootStart))")
        case "openFullscreen":
            tapEvents?.append(.openFullscreen(embedID: event["embedId"] as? String, embedType: event["embedType"] as? String,
                                              focusChildEmbedID: event["focusChildEmbedId"] as? String))
        case "copy":
            if let text = event["text"] as? String { tapEvents?.append(.copy(text: text)) }
        case "navigate":
            if let raw = event["url"] as? String, let url = URL(string: raw) { tapEvents?.append(.navigate(url: url)) }
        case "openProject":
            if let id = event["projectId"] as? String, !id.isEmpty { tapEvents?.append(.openProject(projectID: id)) }
        default:
            break
        }
    }

    #if canImport(UIKit)
    private static func hostView() -> UIView? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.flatMap(\.windows).first
        return window
    }

    private static func viewport(for host: UIView) -> CGSize { host.bounds.size }
    #else
    private static func hostView() -> NSView? {
        (NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first)?.contentView
    }

    private static func viewport(for host: NSView) -> CGSize { host.bounds.size }
    #endif
}

extension WebCardRenderer: WKNavigationDelegate {
    /// Only the bundled page loads in the renderer; links open natively.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }
        if url.scheme == WebCardSchemeHandler.scheme { return .allow }
        tapEvents?.append(.navigate(url: url))
        return .cancel
    }

    /// The web content process can be killed under memory pressure: reload it.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NativeSyncPerfLog.warning("[WebCards] renderer process terminated; reloading")
        isReady = false
        configured = nil
        layoutKeys.removeAll()
        webView.load(URLRequest(url: WebCardSchemeHandler.entryURL))
    }
}

/// Breaks the retain cycle between the content controller and the renderer.
private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    private weak var target: WebCardRenderer?

    init(_ target: WebCardRenderer) { self.target = target }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let body = message.body
        MainActor.assumeIsolated { target?.receive(body) }
    }
}
