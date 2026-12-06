// Fullscreen previews drawn by the shared web renderer.
//
// Read-only result fullscreens (search results, websites, events, app-skill
// results) open through the web app's own fullscreen components in a live,
// interactive web view that loads the same bundled renderer as the cards.
// The app passes the decrypted record and its children; follow-up, sharing,
// editing and anything needing keys or the account stay native, so the web
// follow-up composer is hidden by the renderer and Code, Docs, Sheets and other
// editable types keep the native fullscreen. A type the web registry cannot
// mount falls back to the native fullscreen.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/UnifiedEmbedFullscreen.svelte
//          frontend/packages/ui/src/services/embedFullscreenResolver.ts
//          frontend/packages/ui/apple-renderer/src/fullscreen.ts
// Tokens:  ColorTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.rendering.apple-shared-web-cards

import SwiftUI
import WebKit

@MainActor
enum WebCardFullscreenSupport {
    /// Read-only result types whose fullscreen the web components draw.
    static func usesWebFullscreen(_ record: EmbedRecord) -> Bool {
        guard WebCardFeature.isFullscreenEnabled, WebCardSchemeHandler.bundledRoot() != nil else { return false }
        let type = record.type
        return type == "app-skill-use" || type == "web-website" || type == "events-event"
            || type.hasSuffix("-result") || type.hasSuffix("-website")
    }
}

/// Shows the web fullscreen for supported records, else (or after it could
/// not mount) the native fullscreen the host passes in.
struct WebCardFullscreenSwitch<Native: View>: View {
    let record: EmbedRecord
    let allEmbedRecords: [String: EmbedRecord]
    let chatID: String?
    let onClose: () -> Void
    let onOpenEmbed: (EmbedRecord) -> Void
    @ViewBuilder let native: () -> Native
    @State private var unavailable: Set<String> = []

    var body: some View {
        if WebCardFullscreenSupport.usesWebFullscreen(record), !unavailable.contains(record.id) {
            WebCardFullscreenView(record: record, allEmbedRecords: allEmbedRecords, chatID: chatID,
                                  onClose: onClose, onOpenEmbed: onOpenEmbed,
                                  onUnavailable: { unavailable.insert(record.id) })
                .id(record.id)
        } else {
            native()
        }
    }
}

/// The web fullscreen for one record; `onUnavailable` switches to native.
struct WebCardFullscreenView: View {
    let record: EmbedRecord
    let allEmbedRecords: [String: EmbedRecord]
    let chatID: String?
    let onClose: () -> Void
    let onOpenEmbed: (EmbedRecord) -> Void
    let onUnavailable: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL

    var body: some View {
        WebCardFullscreenSurface(request: request, theme: colorScheme == .dark ? "dark" : "light",
                                 locale: LocalizationManager.shared.currentLanguage.code, onEvent: handle)
            .background(Color.grey0)
            .ignoresSafeArea(edges: .bottom)
            .accessibilityIdentifier("web-card-fullscreen")
    }

    /// Only the opened record and its own children reach the renderer.
    private var request: [String: Any] {
        let children = record.childEmbedIds.compactMap { allEmbedRecords[$0] }
        var payload: [String: Any] = [
            "embed": WebCardSeed(record: record).jsValue,
            "related": children.map { WebCardSeed(record: $0).jsValue },
            "chatEmbedIds": children.map(\.id),
        ]
        if let chatID { payload["chatId"] = chatID }
        return payload
    }

    private func handle(_ event: WebCardFullscreenEvent) {
        switch event {
        case .unavailable: onUnavailable()
        case .close: onClose()
        case .open(let id):
            if let child = allEmbedRecords[id] { onOpenEmbed(child) }
        case .copy(let text):
            #if canImport(UIKit)
            UIPasteboard.general.string = text
            #else
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            #endif
        case .navigate(let url):
            if url.scheme == "https" || url.scheme == "http" || url.scheme == "mailto" { openURL(url) }
        }
    }
}

enum WebCardFullscreenEvent {
    case unavailable
    case close
    case open(embedID: String)
    case copy(String)
    case navigate(URL)
}

/// Owns the live web view; one per open fullscreen, released on close.
@MainActor
final class WebCardFullscreenCoordinator: NSObject, WKNavigationDelegate {
    var request: [String: Any] = [:]
    var theme = "light"
    var locale = "en"
    var onEvent: (WebCardFullscreenEvent) -> Void = { _ in }
    private var opened = false

    func makeWebView() -> WKWebView? {
        guard let root = WebCardSchemeHandler.bundledRoot() else { return nil }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(
            WebCardSchemeHandler(rendererRoot: root, localeRoot: WebCardSchemeHandler.bundledLocales()),
            forURLScheme: WebCardSchemeHandler.scheme)
        configuration.userContentController.add(WebCardFullscreenScriptHandler(self), name: "omCards")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        #if canImport(UIKit)
        view.isOpaque = false
        view.backgroundColor = .clear
        #else
        view.setValue(false, forKey: "drawsBackground")
        #endif
        view.load(URLRequest(url: WebCardSchemeHandler.entryURL))
        return view
    }

    fileprivate func receive(_ body: Any, in webView: WKWebView?) {
        guard let event = body as? [String: Any], let type = event["type"] as? String else { return }
        switch type {
        case "ready":
            guard !opened, let webView else { return }
            opened = true
            Task { await open(in: webView) }
        case "closeFullscreen":
            onEvent(.close)
        case "openFullscreen":
            if let id = (event["focusChildEmbedId"] as? String) ?? (event["embedId"] as? String) { onEvent(.open(embedID: id)) }
        case "copy":
            if let text = event["text"] as? String { onEvent(.copy(text)) }
        case "navigate":
            if let raw = event["url"] as? String, let url = URL(string: raw) { onEvent(.navigate(url)) }
        default:
            break
        }
    }

    private func open(in webView: WKWebView) async {
        let start = NativeSyncPerfLog.now()
        do {
            _ = try await webView.callAsyncJavaScript("return await window.OMCards.configure(request)",
                arguments: ["request": ["theme": theme, "locale": locale]], in: nil, contentWorld: .page)
            let reply = try await webView.callAsyncJavaScript("return await window.OMCards.openFullscreen(request)",
                arguments: ["request": request], in: nil, contentWorld: .page) as? [String: Any]
            guard reply?["mounted"] as? Bool == true else {
                NativeSyncPerfLog.warning("[WebCards] fullscreen not available in web registry; using native")
                onEvent(.unavailable)
                return
            }
            NativeSyncPerfLog.info("[WebCards] fullscreen mounted ms=\(NativeSyncPerfLog.ms(since: start))")
        } catch {
            NativeSyncPerfLog.warning("[WebCards] fullscreen failed: \(WebCardLog.describe(error))")
            onEvent(.unavailable)
        }
    }

    /// Only the bundled page loads; links open natively.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }
        if url.scheme == WebCardSchemeHandler.scheme { return .allow }
        onEvent(.navigate(url))
        return .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NativeSyncPerfLog.warning("[WebCards] fullscreen process terminated; using native")
        onEvent(.unavailable)
    }
}

/// Breaks the retain cycle between the content controller and the coordinator.
private final class WebCardFullscreenScriptHandler: NSObject, WKScriptMessageHandler {
    private weak var target: WebCardFullscreenCoordinator?

    init(_ target: WebCardFullscreenCoordinator) { self.target = target }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { target?.receive(message.body, in: message.webView) }
    }
}

#if canImport(UIKit)
private struct WebCardFullscreenSurface: UIViewRepresentable {
    let request: [String: Any]
    let theme: String
    let locale: String
    let onEvent: (WebCardFullscreenEvent) -> Void

    func makeCoordinator() -> WebCardFullscreenCoordinator { WebCardFullscreenCoordinator() }

    func makeUIView(context: Context) -> UIView {
        configure(context.coordinator)
        return context.coordinator.makeWebView() ?? UIView()
    }

    func updateUIView(_ view: UIView, context: Context) { context.coordinator.onEvent = onEvent }

    private func configure(_ coordinator: WebCardFullscreenCoordinator) {
        coordinator.request = request
        coordinator.theme = theme
        coordinator.locale = locale
        coordinator.onEvent = onEvent
    }
}
#else
private struct WebCardFullscreenSurface: NSViewRepresentable {
    let request: [String: Any]
    let theme: String
    let locale: String
    let onEvent: (WebCardFullscreenEvent) -> Void

    func makeCoordinator() -> WebCardFullscreenCoordinator { WebCardFullscreenCoordinator() }

    func makeNSView(context: Context) -> NSView {
        configure(context.coordinator)
        return context.coordinator.makeWebView() ?? NSView()
    }

    func updateNSView(_ view: NSView, context: Context) { context.coordinator.onEvent = onEvent }

    private func configure(_ coordinator: WebCardFullscreenCoordinator) {
        coordinator.request = request
        coordinator.theme = theme
        coordinator.locale = locale
        coordinator.onEvent = onEvent
    }
}
#endif
