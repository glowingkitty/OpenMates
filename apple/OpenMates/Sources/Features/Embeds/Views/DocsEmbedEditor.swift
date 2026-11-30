// Edit a stored document embed in its fullscreen and save it as the next version
// (web DocsEditor.svelte, manual non-live path). The header Edit button opens an
// editable page with the web toolbar (bold, italic, underline, H1-H3, paragraph,
// bullets, numbers; wrapping like web) and a cancel button, Cmd+S saves and a
// version conflict offers Reload; while editing the button is the check
// mark that saves. The page is a WKWebView with an editable element; formatting
// uses the web view's own editing commands, so undo is the system one. Page
// scripts stay off: only the app's commands run. The Rust core cleans and
// sanitizes the edited HTML (`docEmbedCleanHtml`) and builds the stored content
// (`docEmbedEditContent`); the commit is version-checked and encrypted by the core
// (`EmbedVersionsCoreClient.commitEdit`). Saving unchanged text only leaves edit
// mode. A moved head shows `embed_user_edits.edit_conflict`, other failures
// `embed_user_edits.edit_failed`, and the editor stays open.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/docs/DocsEditor.svelte
//          frontend/packages/ui/src/components/embeds/docs/DocsEmbedFullscreen.svelte
//          (canEdit, toggleDocsEdit, saveEditedDocument)
//          frontend/packages/ui/src/components/embeds/docs/docsEditorHtml.ts
// CSS:     DocsEditor.svelte <style>: .docs-editor, .toolbar, .tools, .tool, .error, .paper, .page
//          Page CSS uses the web `.page` values (font-size-small, h1/h2 -mobile sizes, margins).
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/embed-user-edits/specification.yml
// Assertions: embed-user-edits.edit.next-version, embed-user-edits.header.edit-save-button

import Combine
import Foundation
import SwiftUI
import WebKit

/// Cleans and sanitizes edited document HTML (the core's `docEmbedCleanHtml`).
typealias DocsHTMLCleaner = (_ html: String) -> String
/// Stored TOON content of a document edit (the core's `docEmbedEditContent`).
typealias DocsEmbedContentBuilder = (_ currentJson: String, _ html: String, _ version: Int64) throws -> String

/// The editing commands of the web toolbar (`document.execCommand`).
enum DocsEditorTool: String, CaseIterable, Identifiable {
    case bold, italic, underline, h1, h2, h3, paragraph, bullets, numbers

    var id: String { rawValue }

    var glyph: String {
        switch self {
        case .bold: return "B"
        case .italic: return "I"
        case .underline: return "U"
        case .h1: return "H1"
        case .h2: return "H2"
        case .h3: return "H3"
        case .paragraph: return "¶"
        case .bullets: return "•"
        case .numbers: return "1."
        }
    }

    /// The command run in the page.
    var script: String {
        switch self {
        case .bold, .italic, .underline: return "document.execCommand('\(rawValue)', false, null)"
        case .h1, .h2, .h3: return "document.execCommand('formatBlock', false, '\(rawValue)')"
        case .paragraph: return "document.execCommand('formatBlock', false, 'p')"
        case .bullets: return "document.execCommand('insertUnorderedList', false, null)"
        case .numbers: return "document.execCommand('insertOrderedList', false, null)"
        }
    }
}

/// Talks to the editable page; the view attaches its web view.
@MainActor
final class DocsEditorPageBridge {
    weak var webView: WKWebView?

    func run(_ tool: DocsEditorTool) {
        webView?.evaluateJavaScript("document.getElementById('page').focus();" + tool.script,
                                    in: nil, in: .defaultClient) { _ in }
    }

    /// The page's current HTML; nil when the page is gone.
    func html() async -> String? {
        guard let webView else { return nil }
        return try? await webView.evaluateJavaScript("document.getElementById('page').innerHTML",
                                                     in: nil, contentWorld: .defaultClient) as? String
    }
}

@MainActor
final class DocsEmbedEditModel: ObservableObject {
    @Published private(set) var isEditing = false
    @Published private(set) var isSaving = false
    @Published private(set) var failure: CodeEmbedEditModel.Failure?
    /// The cleaned HTML loaded into the page.
    @Published private(set) var initialHtml = ""

    let bridge = DocsEditorPageBridge()
    private var embedId: String?
    private var savedHtml: String?
    private var savedVersion: Int64?
    private var content: [String: Any] = [:]
    private let client: EmbedVersionsCoreClient?
    private let clean: DocsHTMLCleaner
    private let buildContent: DocsEmbedContentBuilder

    init(client: EmbedVersionsCoreClient?,
         clean: @escaping DocsHTMLCleaner = { docEmbedCleanHtml(html: $0) },
         buildContent: @escaping DocsEmbedContentBuilder = { current, html, version in
             try docEmbedEditContent(currentContent: current, html: html, versionNumber: version)
         }) {
        self.client = client
        self.clean = clean
        self.buildContent = buildContent
    }

    /// Web docs `canEdit`: a Project file, or a sent chat embed; no PII masking; not
    /// showing an older version.
    static func canEdit(availability: EmbedEditAvailability, finished: Bool, isRemotePreview: Bool,
                        hasPII: Bool, viewingHistory: Bool) -> Bool {
        guard case .available = availability else { return false }
        return finished && !isRemotePreview && !hasPII && !viewingHistory
    }

    /// The saved edited HTML of `id`, shown after saving until the embed reloads.
    func savedHtml(for id: String) -> String? { embedId == id ? savedHtml : nil }

    func begin(embedId id: String, html: String, content current: [String: Any], version: Int64) {
        if embedId != id || savedHtml == nil || (savedVersion ?? 0) < version {
            embedId = id
            savedHtml = nil
            savedVersion = version
            content = current
            initialHtml = clean(html)
        } else if let savedHtml {
            initialHtml = savedHtml
        }
        failure = nil
        isSaving = false
        isEditing = true
    }

    func cancel() {
        isEditing = false
        isSaving = false
        failure = nil
    }

    /// Web conflict "Reload" (a page reload): leaves edit mode and reloads the embed at its new head.
    func reload() {
        let id = embedId
        savedHtml = nil
        cancel()
        if let id { NotificationCenter.default.post(name: .embedVersionHeadChanged, object: nil, userInfo: ["embedId": id]) }
    }

    /// Saves the page as the next version; unchanged text only leaves edit mode.
    func save(embedId id: String, scope: EmbedScopeRecord, pageHtml: String?) async {
        guard isEditing, !isSaving, id == embedId, let pageHtml, let base = savedVersion else {
            if pageHtml == nil, isEditing { failure = .failed }
            return
        }
        let edited = clean(pageHtml)
        guard edited != initialHtml else { cancel(); return }
        guard let client else { failure = .failed; return }
        isSaving = true
        failure = nil
        defer { isSaving = false }
        do {
            let json = try JSONSerialization.data(withJSONObject: content)
            let stored = try buildContent(String(decoding: json, as: UTF8.self), edited, base + 1)
            let outcome = try await client.commitEdit(embedId: id, scope: scope, baseVersion: base, content: stored)
            savedHtml = edited
            savedVersion = outcome.version
            initialHtml = edited
            content["html"] = edited
            content["version_number"] = outcome.version
            for field in ["screenshot_s3_keys", "preview_page_urls", "docx_s3_key", "pdf_s3_key", "aes_key",
                          "docx_model", "page_count"] { content[field] = nil }
            isEditing = false
            NotificationCenter.default.post(name: .embedVersionHeadChanged, object: nil, userInfo: ["embedId": id])
        } catch {
            failure = EmbedEditFailure.classify(error) == .versionConflict ? .conflict : .failed
            NativeDiagnostics.warning("docs_embed_edit_failed class=\(EmbedEditFailure.classify(error).code)",
                                      category: "core_bridge")
        }
    }
}

extension AppStrings {
    private static func docsEditor(_ suffix: String) -> String {
        LocalizationManager.shared.text("embed_user_edits.docs_editor_\(suffix)")
    }
    static var docsEditorToolbar: String { docsEditor("toolbar") }
    static var docsEditorLabel: String { docsEditor("label") }
    static var docsEditorCancel: String { docsEditor("cancel") }
    static var docsEditorReload: String { docsEditor("reload") }
    static func docsEditorTool(_ tool: DocsEditorTool) -> String { docsEditor(tool.rawValue) }
}

/// The editor shown in place of the document while editing (web `.docs-editor`).
struct DocsEmbedEditor: View {
    @ObservedObject var model: DocsEmbedEditModel
    /// The header check mark's save (web `save`), also bound to Cmd+S like web.
    let onSave: () -> Void

    var body: some View {
        VStack(spacing: .spacing5) {
            HStack(alignment: .center, spacing: .spacing4) {
                DocsToolbarWrap(spacing: .spacing3) {
                    ForEach(DocsEditorTool.allCases) { tool in
                        Button { model.bridge.run(tool) } label: {
                            Text(tool.glyph)
                                .font(.omSmall).fontWeight(.semibold)
                                .italic(tool == .italic).underline(tool == .underline)
                                .foregroundStyle(Color.fontPrimary)
                                .frame(width: 36, height: 36)
                        }
                        .buttonStyle(DocsToolButtonStyle())
                        .accessibilityLabel(AppStrings.docsEditorTool(tool))
                        .accessibilityIdentifier("docs-editor-\(tool.rawValue)")
                    }
                }
                Spacer(minLength: 0)
                EmbedIconButton(icon: "close", label: AppStrings.docsEditorCancel) { model.cancel() }
                    .disabled(model.isSaving)
                    .accessibilityIdentifier("docs-editor-cancel")
            }
            .padding(.horizontal, .spacing5).padding(.vertical, .spacing3)
            .frame(maxWidth: 794)
            .background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius5))
            .overlay(RoundedRectangle(cornerRadius: .radius5).stroke(Color.grey30, lineWidth: 1))
            .accessibilityElement(children: .contain)
            .accessibilityLabel(AppStrings.docsEditorToolbar)

            if let failure = model.failure {
                HStack(spacing: .spacing5) {
                    Text(failure.message).font(.omSmall).foregroundStyle(Color.fontPrimary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if failure == .conflict {
                        Button { model.reload() } label: {
                            Text(AppStrings.docsEditorReload).font(.omSmall).foregroundStyle(Color.fontPrimary)
                                .padding(.vertical, .spacing3).padding(.horizontal, .spacing8)
                                .background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius5))
                                .overlay(RoundedRectangle(cornerRadius: .radius5).stroke(Color.grey30, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("docs-editor-reload")
                    }
                }
                .padding(.vertical, .spacing4).padding(.horizontal, .spacing5)
                .frame(maxWidth: 794)
                .background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius5))
                .overlay(RoundedRectangle(cornerRadius: .radius5).stroke(Color.error, lineWidth: 1))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("docs-editor-error")
            }

            // Web `.paper`: white sheet, 2px radius, two drop shadows (literal values from DocsEditor.svelte).
            DocsEditorPage(html: model.initialHtml, bridge: model.bridge, label: AppStrings.docsEditorLabel)
                .frame(maxWidth: 794, minHeight: 480)
                .background(Color.white)
                .clipShape(RoundedRectangle(cornerRadius: 2))
                .background(RoundedRectangle(cornerRadius: 2).fill(Color.white)
                    .shadow(color: .black.opacity(0.35), radius: 3, x: 0, y: 2)
                    .shadow(color: .black.opacity(0.25), radius: 12, x: 0, y: 8))
        }
        .padding(.vertical, .spacing8).padding(.horizontal, .spacing5)
        .frame(maxWidth: .infinity)
        .background {
            // Web onKeydown: Ctrl/Cmd+S saves.
            Button(action: onSave) { EmptyView() }
                .keyboardShortcut("s", modifiers: .command)
                .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("docs-editor")
    }
}

/// Web `.tool`: grey-10 circle, grey-20 on hover, primary focus ring.
private struct DocsToolButtonStyle: ButtonStyle {
    @State private var hovered = false
    @Environment(\.isFocused) private var focused

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(hovered || configuration.isPressed ? Color.grey20 : Color.grey10, in: Circle())
            // Global web button shadow on `.tool` (rendered: soft shadow under each circle).
            .shadow(color: .black.opacity(0.15), radius: 4, x: 0, y: 2)
            .overlay(Circle().inset(by: -4).stroke(LinearGradient.primary, lineWidth: focused ? 2 : 0))
            .onHover { hovered = $0 }
    }
}

/// Web `.tools { flex-wrap: wrap }`: the tools wrap to more rows on narrow screens.
private struct DocsToolbarWrap: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = place(width: proposal.width ?? .infinity, subviews: subviews)
        let width = frames.map(\.maxX).max() ?? 0
        return CGSize(width: proposal.width.map { min($0, width) } ?? width, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (frame, subview) in zip(place(width: bounds.width, subviews: subviews), subviews) {
            subview.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                          proposal: ProposedViewSize(frame.size))
        }
    }

    private func place(width: CGFloat, subviews: Subviews) -> [CGRect] {
        var frames: [CGRect] = []
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { x = 0; y += rowHeight + spacing; rowHeight = 0 }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        return frames
    }
}

/// The editable page: sanitized HTML in one editable element, no page scripts, no navigation.
@MainActor private struct DocsEditorPage {
    let html: String
    let bridge: DocsEditorPageBridge
    let label: String

    final class Coordinator: NSObject, WKNavigationDelegate {
        var loaded: String?
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            let isInitial = action.navigationType == .other && action.request.url?.scheme == "about"
            decisionHandler(isInitial ? .allow : .cancel)
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.evaluateJavaScript("document.execCommand('defaultParagraphSeparator', false, 'p');"
                                       + "document.getElementById('page').focus()",
                                       in: nil, in: .defaultClient) { _ in }
        }
    }

    /// The page document. `html` is already sanitized by the core.
    static func document(_ html: String, label: String) -> String {
        let escapedLabel = label.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "<", with: "&lt;")
        return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
        <style>
        *{box-sizing:border-box}html,body{margin:0;background:#fff}
        #page{min-height:480px;padding:96px 72px;outline:none;font-family:Calibri,Cambria,Georgia,'Times New Roman',serif;
          font-size:14px;line-height:1.65;color:#202020;word-break:break-word}
        #page:focus-visible{box-shadow:inset 0 0 0 2px #4867cd}
        #page h1{font-size:24px;font-weight:700;margin:0 0 20px;padding-bottom:10px;border-bottom:2px solid #e8e8e8;color:#1a1a1a;line-height:1.25}
        #page h2{font-size:18px;font-weight:600;margin:32px 0 10px;color:#1a1a1a;line-height:1.3}
        #page h3{font-weight:600;margin:24px 0 8px;color:#2c2c2c;line-height:1.35}
        #page p{margin:0 0 10px}#page ul,#page ol{margin:0 0 12px;padding-left:28px}
        @media (max-width:600px){#page{padding:40px 24px}}
        </style></head><body>
        <div id="page" contenteditable="true" role="textbox" aria-multiline="true" aria-label="\(escapedLabel)">\(html)</div>
        </body></html>
        """
    }

    func makeView(coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = coordinator
        #if os(iOS)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.accessibilityIdentifier = "docs-editor-content"
        #elseif os(macOS)
        view.setValue(false, forKey: "drawsBackground")
        view.setAccessibilityIdentifier("docs-editor-content")
        #endif
        bridge.webView = view
        load(into: view, coordinator: coordinator)
        return view
    }

    func load(into view: WKWebView, coordinator: Coordinator) {
        guard coordinator.loaded != html else { return }
        coordinator.loaded = html
        view.loadHTMLString(Self.document(html, label: label), baseURL: nil)
    }
}

#if os(iOS)
extension DocsEditorPage: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView { makeView(coordinator: context.coordinator) }
    func updateUIView(_ view: WKWebView, context: Context) {
        bridge.webView = view
        load(into: view, coordinator: context.coordinator)
    }
}
#elseif os(macOS)
extension DocsEditorPage: NSViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context: Context) -> WKWebView { makeView(coordinator: context.coordinator) }
    func updateNSView(_ view: WKWebView, context: Context) {
        bridge.webView = view
        load(into: view, coordinator: context.coordinator)
    }
}
#endif
