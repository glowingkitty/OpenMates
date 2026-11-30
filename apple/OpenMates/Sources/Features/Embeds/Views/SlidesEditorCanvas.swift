// Editable slide of the slides editor (web SlidesEditorCanvas.svelte). Draws the
// core's placed slide with the read-only SlideCanvasView and lays an interaction
// layer over it in canvas units scaled like the slide: one hit box per drawn
// element, the selection frame with eight resize handles and, while typing, an
// editable box over the text element. A press selects; a drag moves or resizes
// (the rectangle is view state, release sends one `set_geometry`); a second tap
// on a selected text box, or a double tap, starts typing in place. The editable
// box is a WKWebView page with one contenteditable element filled with the
// element's inline markup, so bold, italic, underline, strike and lists stay as
// they are; page scripts are off and only the app's own script reports input.
// Specification: specifications/features/embed-user-edits/specification.yml
// Assertions: embed-user-edits.edit.next-version
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/slides/SlidesEditorCanvas.svelte
//          frontend/packages/ui/src/components/embeds/slides/slidesEditorText.ts (fillEditable)
// CSS:     SlidesEditorCanvas.svelte <style>: .slides-editor-hit, .slides-editor-frame,
//          .slides-editor-handle(-*), .slides-editor-typing
// Tokens:  ColorTokens.generated.swift, GradientTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI
import WebKit

struct SlidesEditorCanvas: View {
    @ObservedObject var model: SlidesDeckEditModel
    let slide: SlideRecord
    let width: CGFloat
    let height: CGFloat

    /// Pointer travel (screen points) below which a press is a tap, not a drag (web `CLICK_SLOP`).
    private static let clickSlop: CGFloat = 3

    @State private var drag: (elementId: String, box: DeckCanvasBox)?
    @State private var gesture: DragState?

    private struct DragState {
        let elementId: String
        let handle: DeckDragHandle
        let start: DeckCanvasBox
        let wasSelected: Bool
        var moved = false
    }

    var body: some View {
        GeometryReader { proxy in
            let scale = width > 0 ? proxy.size.width / width : 0
            ZStack(alignment: .topLeading) {
                SlideCanvasView(slide: renderSlide, width: width, height: height)
                    .clipShape(RoundedRectangle(cornerRadius: .radius3))
                    .allowsHitTesting(false)
                // Empty canvas area: a press deselects.
                Color.clear.contentShape(Rectangle())
                    .onTapGesture { model.select(nil) }
                if scale > 0 {
                    ForEach(Array(hits.enumerated()), id: \.element.id) { position, element in
                        hitBox(element, position: position, scale: scale)
                    }
                    if let selected = hits.first(where: { $0.id == model.selectedId }), selected.id != model.typingId {
                        selectionFrame(box(of: selected), elementId: selected.id, scale: scale)
                    }
                    if let typingId = model.typingId, let typing = slide.elements.first(where: { $0.id == typingId }) {
                        typingBox(typing, scale: scale)
                    }
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
        }
        .aspectRatio(width / max(height, 1), contentMode: .fit)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("slides-editor-canvas")
    }

    // MARK: Render overrides (web toRenderSlide: drag rectangle, typed element drawn empty)

    private var renderSlide: SlideRecord {
        var copy = slide
        copy.elements = slide.elements.map { element in
            var element = element
            if let drag, drag.elementId == element.id {
                element.x = UInt32(drag.box.x); element.y = UInt32(drag.box.y)
                element.w = UInt32(drag.box.w); element.h = UInt32(drag.box.h)
            }
            if element.id == model.typingId { element.runs = [] }
            return element
        }
        return copy
    }

    /// Elements the editor can select: everything drawn (web `selectable`).
    private var hits: [SlideElementRecord] {
        renderSlide.elements.filter { !(($0.kind == .notepad || $0.kind == .todo) && $0.hidden) }
    }

    private func box(of element: SlideElementRecord) -> DeckCanvasBox {
        DeckCanvasBox(x: Int(element.x), y: Int(element.y), w: Int(element.w), h: Int(element.h))
    }

    private func rect(_ box: DeckCanvasBox, scale: CGFloat) -> CGRect {
        CGRect(x: CGFloat(box.x) * scale, y: CGFloat(box.y) * scale, width: CGFloat(box.w) * scale,
               height: CGFloat(box.h) * scale)
    }

    // MARK: Hit boxes and gestures

    private func hitBox(_ element: SlideElementRecord, position: Int, scale: CGFloat) -> some View {
        let frame = rect(box(of: element), scale: scale)
        let isText = element.kind == .text
        return Rectangle().fill(Color.clear)
            .frame(width: frame.width, height: frame.height)
            .contentShape(Rectangle())
            .gesture(dragGesture(elementId: element.id, handle: .move, start: box(of: element), scale: scale))
            .simultaneousGesture(TapGesture(count: 2).onEnded { if isText { model.startTyping(element.id) } })
            .offset(x: frame.minX, y: frame.minY)
            .accessibilityElement()
            .accessibilityLabel("\(AppStrings.slidesEditorElement) \(position + 1)")
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(element.id == model.selectedId ? .isSelected : [])
            .accessibilityAction {
                if model.selectedId == element.id, isText { model.startTyping(element.id) } else { model.select(element.id) }
            }
            .accessibilityIdentifier("slides-editor-element")
            // Verbatim: a literal would be a localized key and group 1065 as "1,065".
            .accessibilityValue(Text(verbatim: "\(element.id) \(Self.kindName(element.kind)) \(element.x) \(element.y) \(element.w) \(element.h)"))
    }

    private func dragGesture(elementId: String, handle: DeckDragHandle, start: DeckCanvasBox, scale: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { value in
                if gesture == nil {
                    gesture = DragState(elementId: elementId, handle: handle, start: start,
                                      wasSelected: model.selectedId == elementId)
                    if model.selectedId != elementId { model.select(elementId) }
                }
                guard var current = gesture else { return }
                let dx = value.translation.width, dy = value.translation.height
                if !current.moved && hypot(dx, dy) < Self.clickSlop { return }
                current.moved = true
                gesture = current
                let unitsPerPoint = scale > 0 ? 1 / scale : 1
                drag = (elementId, handle.box(from: start, dx: dx * unitsPerPoint, dy: dy * unitsPerPoint,
                                              canvas: (Int(width), Int(height))))
            }
            .onEnded { _ in
                guard let finished = gesture else { return }
                gesture = nil
                let current = drag
                drag = nil
                guard finished.moved, let current, current.box != finished.start else {
                    // A second tap on a selected text box starts typing (touch has no reliable double click).
                    if !finished.moved, finished.wasSelected, finished.handle == .move,
                       slide.elements.first(where: { $0.id == finished.elementId })?.kind == .text {
                        model.startTyping(finished.elementId)
                    }
                    return
                }
                model.setGeometry(elementId: current.elementId, box: current.box)
            }
    }

    // MARK: Selection frame and handles (web .slides-editor-frame / -handle)

    private func selectionFrame(_ box: DeckCanvasBox, elementId: String, scale: CGFloat) -> some View {
        let frame = rect(box, scale: scale)
        let handle: CGFloat = 14
        return ZStack(alignment: .topLeading) {
            Rectangle().strokeBorder(LinearGradient.primary, lineWidth: 2)
                .frame(width: frame.width, height: frame.height)
                .allowsHitTesting(false)
                .accessibilityIdentifier("slides-editor-selection")
            ForEach(DeckDragHandle.resizeHandles, id: \.self) { position in
                let point = Self.handlePoint(position, width: frame.width, height: frame.height, size: handle)
                // Larger invisible touch area, pushed outward so it never covers the box
                // itself: on a short text box the inward halves would swallow the tap
                // that starts typing. The circle stays where web draws it.
                let touch = handle * 2.6, shift = (touch - handle) / 2
                let out = Self.outward(position)
                Circle().fill(Color.grey0)
                    .overlay(Circle().strokeBorder(LinearGradient.primary, lineWidth: handle / 7))
                    .frame(width: handle, height: handle)
                    .offset(x: -out.dx * shift, y: -out.dy * shift)
                    .frame(width: touch, height: touch)
                    .contentShape(Rectangle())
                    .gesture(dragGesture(elementId: elementId, handle: position, start: box, scale: scale))
                    // `offset`, not `position`: the handle's own frame (and accessibility
                    // frame) stays the touch area instead of filling the selection frame.
                    .offset(x: point.x + out.dx * shift - touch / 2, y: point.y + out.dy * shift - touch / 2)
                    .accessibilityIdentifier("slides-editor-handle")
                    .accessibilityValue(position.rawValue)
            }
        }
        .frame(width: frame.width, height: frame.height, alignment: .topLeading)
        .offset(x: frame.minX, y: frame.minY)
    }

    /// The direction a handle points away from the box (its touch area grows that way).
    static func outward(_ handle: DeckDragHandle) -> CGVector {
        switch handle {
        case .nw: return CGVector(dx: -1, dy: -1)
        case .n: return CGVector(dx: 0, dy: -1)
        case .ne: return CGVector(dx: 1, dy: -1)
        case .e: return CGVector(dx: 1, dy: 0)
        case .se: return CGVector(dx: 1, dy: 1)
        case .s: return CGVector(dx: 0, dy: 1)
        case .sw: return CGVector(dx: -1, dy: 1)
        case .w: return CGVector(dx: -1, dy: 0)
        case .move: return CGVector(dx: 0, dy: 0)
        }
    }

    /// Handles sit just outside the frame so they never cover a small element's content.
    static func handlePoint(_ handle: DeckDragHandle, width: CGFloat, height: CGFloat, size: CGFloat) -> CGPoint {
        let left = -size / 2, right = width + size / 2, top = -size / 2, bottom = height + size / 2
        switch handle {
        case .nw: return CGPoint(x: left, y: top)
        case .n: return CGPoint(x: width / 2, y: top)
        case .ne: return CGPoint(x: right, y: top)
        case .e: return CGPoint(x: right, y: height / 2)
        case .se: return CGPoint(x: right, y: bottom)
        case .s: return CGPoint(x: width / 2, y: bottom)
        case .sw: return CGPoint(x: left, y: bottom)
        case .w, .move: return CGPoint(x: left, y: height / 2)
        }
    }

    // MARK: Typing box (web .slides-editor-typing)

    private func typingBox(_ element: SlideElementRecord, scale: CGFloat) -> some View {
        let frame = rect(box(of: element), scale: scale)
        // A rebuilt page (layout change while the keyboard opens) starts from what was
        // already typed, like the web box that keeps its DOM; otherwise from the element.
        let markup = model.typingHTML ?? model.currentSlide?.elements.first { $0.id == element.id }?.markup ?? ""
        return SlidesTypingPage(elementId: element.id, markup: markup, style: .init(element: element, scale: scale),
                                onChange: { model.typingChanged(elementId: element.id, html: $0) })
            .frame(width: frame.width, height: frame.height)
            .overlay(Rectangle().stroke(LinearGradient.primary, lineWidth: max(4 * scale, 1)).allowsHitTesting(false))
            .offset(x: frame.minX, y: frame.minY)
            .accessibilityLabel(AppStrings.slidesEditorTextBox)
            .accessibilityIdentifier("slides-editor-text-input")
    }

    static func kindName(_ kind: SlideElementKindRecord) -> String {
        switch kind {
        case .text: return "text"
        case .image: return "image"
        case .video: return "video"
        case .shape: return "shape"
        case .notepad: return "notepad"
        case .todo: return "todo"
        case .link: return "link"
        case .block: return "block"
        }
    }
}

/// Typography of the typed box in screen points (web `textStyleCss` from `effectiveTextStyle`).
struct SlidesTypingStyle: Equatable {
    let size: CGFloat
    let bold: Bool
    let italic: Bool
    let align: String
    let color: String?
    let family: String?

    init(element: SlideElementRecord, scale: CGFloat) {
        size = CGFloat(element.fontSize) * scale
        bold = element.bold
        italic = element.italic
        align = element.align
        color = element.color
        family = element.fontFamily
    }
}

/// The contenteditable page over the typed element.
@MainActor private struct SlidesTypingPage {
    let elementId: String
    let markup: String
    let style: SlidesTypingStyle
    let onChange: (String) -> Void
    @Environment(\.self) private var environment

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var onChange: (String) -> Void = { _ in }
        var loadedElement: String?
        var markup = ""

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.navigationType == .other && action.request.url?.scheme == "about" ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            // Web `fillEditable` + caret at the end; input is reported to the editor.
            let script = """
            const box = document.getElementById('box');
            box.innerHTML = markup;
            box.focus();
            const range = document.createRange();
            range.selectNodeContents(box);
            range.collapse(false);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            box.addEventListener('input', () => window.webkit.messageHandlers.typing.postMessage(box.innerHTML));
            window.webkit.messageHandlers.typing.postMessage(box.innerHTML);
            """
            webView.callAsyncJavaScript(script, arguments: ["markup": markup], in: nil, in: .defaultClient) { _ in }
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if let html = message.body as? String { onChange(html) }
        }
    }

    func makeView(coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.userContentController.add(coordinator, contentWorld: .defaultClient, name: "typing")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = coordinator
        #if os(iOS)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        #elseif os(macOS)
        view.setValue(false, forKey: "drawsBackground")
        #endif
        update(view, coordinator: coordinator)
        return view
    }

    func update(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.onChange = onChange
        guard coordinator.loadedElement != elementId else { return }
        coordinator.loadedElement = elementId
        coordinator.markup = markup
        view.loadHTMLString(document(), baseURL: nil)
    }

    private func css(_ color: Color) -> String {
        let resolved = color.resolve(in: environment)
        func channel(_ value: Float) -> Int { Int((max(0, min(1, value)) * 255).rounded()) }
        return "rgb(\(channel(resolved.red)),\(channel(resolved.green)),\(channel(resolved.blue)))"
    }

    private func document() -> String {
        let foreground = css(SlideTemplateColors.color(style.color) ?? Color.fontPrimary)
        let background = css(Color.grey0)
        let family = style.family.map { "'\($0)', " } ?? ""
        return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
        <style>
        \(SlidesTypingFonts.faces)
        html,body{margin:0;height:100%;background:transparent}
        #box{box-sizing:border-box;height:100%;outline:none;overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap;
          line-height:1.25;font-family:\(family)'Lexend Deca',sans-serif;font-size:\(style.size)px;
          font-weight:\(style.bold ? 700 : 400);font-style:\(style.italic ? "italic" : "normal");
          text-align:\(style.align);color:\(foreground);
          background:color-mix(in srgb, \(background) 92%, transparent);cursor:text}
        #box ul,#box ol{margin:0;padding-inline-start:1.2em}
        </style></head><body>
        <div id="box" contenteditable="true" role="textbox" aria-multiline="true"></div>
        </body></html>
        """
    }
}

#if os(iOS)
extension SlidesTypingPage: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView { makeView(coordinator: context.coordinator) }
    func updateUIView(_ view: WKWebView, context: Context) { update(view, coordinator: context.coordinator) }
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeAllScriptMessageHandlers()
    }
}
#elseif os(macOS)
extension SlidesTypingPage: NSViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context: Context) -> WKWebView { makeView(coordinator: context.coordinator) }
    func updateNSView(_ view: WKWebView, context: Context) { update(view, coordinator: context.coordinator) }
    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeAllScriptMessageHandlers()
    }
}
#endif

/// The app's Lexend Deca faces for the typing page (it cannot see app-registered fonts).
enum SlidesTypingFonts {
    static let faces: String = {
        [("LexendDeca-Regular", 400), ("LexendDeca-SemiBold", 600), ("LexendDeca-ExtraBold", 800)]
            .compactMap { name, weight -> String? in
                let url = Bundle.main.url(forResource: name, withExtension: "ttf")
                    ?? Bundle.main.url(forResource: name, withExtension: "ttf", subdirectory: "Fonts")
                guard let url, let data = try? Data(contentsOf: url) else { return nil }
                return "@font-face{font-family:'Lexend Deca';font-weight:\(weight);"
                    + "src:url(data:font/ttf;base64,\(data.base64EncodedString())) format('truetype')}"
            }
            .joined()
    }()
}
