// State of the slides editor (web SlidesEditor.svelte script, manual single-user
// path). The deck lives in the Rust core as a replica (`DeckEditSession`): every
// change is one typed operation the core validates; ids, clamping, undo/redo and
// the markup output are the core's. This model keeps view state only: the open
// slide, the selection, the text box being typed in, the notes panel and the save
// state. The header check mark saves the core's markup through
// `deckEmbedEditContent` and the version-checked, encrypted
// `EmbedVersionsCoreClient.commitEdit`; an unchanged deck only leaves edit mode. A
// failed save keeps the editor open with the edits and offers a retry.
// Specification: specifications/features/embed-user-edits/specification.yml
// Assertions: embed-user-edits.edit.next-version, embed-user-edits.header.edit-save-button
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/slides/SlidesEditor.svelte (script)
//          frontend/packages/ui/src/components/embeds/slides/slidesEditorView.ts (dragBox, MIN_BOX)
//          frontend/packages/ui/src/components/embeds/slides/slidesDeckVersion.ts
// ────────────────────────────────────────────────────────────────────

import Combine
import Foundation

/// The core deck replica table (`DeckEditSession`); a protocol so tests can drive the model.
protocol DeckEditing: AnyObject {
    func open(markup: String) throws -> UInt32
    func apply(handle: UInt32, operationJson: String) throws -> String
    func undo(handle: UInt32) throws -> String
    func redo(handle: UInt32) throws -> String
    func viewJson(handle: UInt32) throws -> String
    func markup(handle: UInt32) throws -> String
    func close(handle: UInt32) -> Bool
}

extension DeckEditSession: DeckEditing {}

/// Stored TOON content of a deck edit (the core's `deckEmbedEditContent`).
typealias DeckEmbedContentBuilder = (_ currentJson: String, _ markup: String, _ version: Int64) throws -> String

/// The parts of the core `DeckView` the editor needs (ids, order, notes, text markup, colour).
struct DeckEditView: Decodable, Equatable {
    struct Element: Decodable, Equatable, Identifiable {
        let id: String
        let kind: String
        /// Inline markup of a rich-text element; nil for other content.
        let markup: String?
        /// The element's own `color` attribute.
        let color: String?

        private enum Keys: String, CodingKey { case id, kind, content, attributes }
        private enum ContentKeys: String, CodingKey { case type, value }
        private enum AttributeKeys: String, CodingKey { case color }

        init(id: String, kind: String, markup: String?, color: String? = nil) {
            self.id = id; self.kind = kind; self.markup = markup; self.color = color
        }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: Keys.self)
            id = try container.decode(String.self, forKey: .id)
            kind = try container.decode(String.self, forKey: .kind)
            let content = try? container.nestedContainer(keyedBy: ContentKeys.self, forKey: .content)
            let type = try? content?.decode(String.self, forKey: .type)
            markup = type == "rich_text" ? try? content?.decode(String.self, forKey: .value) : nil
            let attributes = try? container.nestedContainer(keyedBy: AttributeKeys.self, forKey: .attributes)
            color = (try? attributes?.decodeIfPresent(String.self, forKey: .color)) ?? nil
        }
    }

    struct Slide: Decodable, Equatable, Identifiable {
        let id: String
        let notes: String
        let elements: [Element]
    }

    let slides: [Slide]
    let canUndo: Bool
    let canRedo: Bool
    let canvasWidth: Int
    let canvasHeight: Int

    private enum Keys: String, CodingKey {
        case slides, canUndo = "can_undo", canRedo = "can_redo"
        case canvasWidth = "canvas_width", canvasHeight = "canvas_height"
    }

    init(slides: [Slide], canUndo: Bool, canRedo: Bool, canvasWidth: Int = 1920, canvasHeight: Int = 1080) {
        self.slides = slides; self.canUndo = canUndo; self.canRedo = canRedo
        self.canvasWidth = canvasWidth; self.canvasHeight = canvasHeight
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        slides = try container.decode([Slide].self, forKey: .slides)
        canUndo = try container.decode(Bool.self, forKey: .canUndo)
        canRedo = try container.decode(Bool.self, forKey: .canRedo)
        canvasWidth = (try? container.decode(Int.self, forKey: .canvasWidth)) ?? 1920
        canvasHeight = (try? container.decode(Int.self, forKey: .canvasHeight)) ?? 1080
    }
}

/// One answer of the core: the new view plus, for an add, the created id.
struct DeckEditAnswer: Decodable {
    struct Outcome: Decodable {
        let outcome: String
        let slideId: String?
        let elementId: String?
        private enum Keys: String, CodingKey { case outcome, slideId = "slide_id", elementId = "element_id" }
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: Keys.self)
            outcome = try container.decode(String.self, forKey: .outcome)
            slideId = try? container.decode(String.self, forKey: .slideId)
            elementId = try? container.decode(String.self, forKey: .elementId)
        }
    }
    let view: DeckEditView
    let outcome: Outcome?

    static func decode(_ answer: String) throws -> DeckEditAnswer {
        try JSONDecoder().decode(DeckEditAnswer.self, from: Data(answer.utf8))
    }
}

/// A rectangle in canvas units (web `CanvasBox`).
struct DeckCanvasBox: Equatable {
    var x: Int, y: Int, w: Int, h: Int
}

/// Move or resize handle (web `ResizeHandle` | 'move').
enum DeckDragHandle: String, CaseIterable {
    case nw, n, ne, e, se, s, sw, w, move

    static let resizeHandles: [DeckDragHandle] = [.nw, .n, .ne, .e, .se, .s, .sw, .w]
    /// Smallest box a resize drag shows (web `MIN_BOX`).
    static let minBox = 20

    /// Web `dragBox`: the in-progress rectangle, kept inside the canvas.
    func box(from start: DeckCanvasBox, dx: Double, dy: Double, canvas: (width: Int, height: Int)) -> DeckCanvasBox {
        func clamp(_ value: Double, _ low: Double, _ high: Double) -> Double { max(low, min(high, value)) }
        let width = Double(canvas.width), height = Double(canvas.height)
        if self == .move {
            return DeckCanvasBox(x: Int(clamp(Double(start.x) + dx, 0, max(width - Double(start.w), 0)).rounded()),
                                 y: Int(clamp(Double(start.y) + dy, 0, max(height - Double(start.h), 0)).rounded()),
                                 w: start.w, h: start.h)
        }
        var left = Double(start.x), top = Double(start.y)
        var right = Double(start.x + start.w), bottom = Double(start.y + start.h)
        let minBox = Double(Self.minBox)
        if rawValue.contains("w") { left = clamp(Double(start.x) + dx, 0, right - minBox) }
        if rawValue.contains("e") { right = clamp(Double(start.x + start.w) + dx, left + minBox, width) }
        if rawValue.contains("n") { top = clamp(Double(start.y) + dy, 0, bottom - minBox) }
        if rawValue.contains("s") { bottom = clamp(Double(start.y + start.h) + dy, top + minBox, height) }
        return DeckCanvasBox(x: Int(left.rounded()), y: Int(top.rounded()),
                             w: Int((right - left).rounded()), h: Int((bottom - top).rounded()))
    }
}

@MainActor
final class SlidesDeckEditModel: ObservableObject {
    enum SaveState: Equatable { case idle, saving, failed }

    /// Web `NEW_TEXT_BOX`.
    static let newTextBox = DeckCanvasBox(x: 160, y: 160, w: 800, h: 160)
    /// Web toolbar font size bounds and step.
    static let minSize = 8, maxSize = 400, sizeStep = 4

    @Published private(set) var isEditing = false
    @Published private(set) var view: DeckEditView?
    /// The deck drawn on the canvas and strip (placed by the core from its current markup).
    @Published private(set) var deck: SlideDeckRecord?
    @Published private(set) var slideIndex = 0
    @Published private(set) var selectedId: String?
    @Published private(set) var typingId: String?
    @Published var notesOpen = false
    @Published private(set) var changeFailed = false
    @Published private(set) var saveState: SaveState = .idle

    private var handle: UInt32?
    private var embedId: String?
    private var scope: EmbedScopeRecord?
    private var openedMarkup = ""
    private var savedMarkup: String?
    private var savedVersion: Int64?
    private var content: [String: Any] = [:]
    private let session: DeckEditing?
    private let client: EmbedVersionsCoreClient?
    private let buildContent: DeckEmbedContentBuilder
    private let parse: (String) -> SlideDeckRecord?
    private let inlineMarkup: (String) -> String
    /// Latest innerHTML of the box being typed in (sent by the editable page on every input).
    private(set) var typingHTML: String?
    private var flushing = false

    init(client: EmbedVersionsCoreClient?, session: DeckEditing? = DeckEditSession(),
         buildContent: @escaping DeckEmbedContentBuilder = { current, markup, version in
             try deckEmbedEditContent(currentContent: current, markup: markup, versionNumber: version)
         },
         parse: @escaping (String) -> SlideDeckRecord? = { try? slideDeckFromMarkup(markup: $0) },
         inlineMarkup: @escaping (String) -> String = { deckInlineMarkupFromHtml(html: $0) }) {
        self.inlineMarkup = inlineMarkup
        self.client = client
        self.session = session
        self.buildContent = buildContent
        self.parse = parse
    }

    /// Web `canEdit` (an embed with a saved head) plus the shared edit gates.
    static func canEdit(availability: EmbedEditAvailability, finished: Bool, isRemotePreview: Bool,
                        hasPII: Bool, viewingHistory: Bool) -> Bool {
        guard case .available = availability else { return false }
        return finished && !isRemotePreview && !hasPII && !viewingHistory
    }

    var isSaving: Bool { saveState == .saving }

    var currentSlide: DeckEditView.Slide? {
        guard let view, view.slides.indices.contains(slideIndex) else { return nil }
        return view.slides[slideIndex]
    }

    /// The placed (drawn) slide matching the open slide.
    var currentPlacedSlide: SlideRecord? {
        guard let slide = currentSlide else { return nil }
        return deck?.slides.first { $0.id == slide.id }
    }

    var selectedPlaced: SlideElementRecord? {
        guard let selectedId else { return nil }
        return currentPlacedSlide?.elements.first { $0.id == selectedId }
    }

    /// Paint-order position of the selection in the core's element order (-1: none).
    var selectedOrder: Int {
        guard let selectedId, let slide = currentSlide else { return -1 }
        return slide.elements.firstIndex { $0.id == selectedId } ?? -1
    }

    var selectedColor: String? {
        guard let selectedId else { return nil }
        return currentSlide?.elements.first { $0.id == selectedId }?.color
    }

    /// The saved markup of `id`, shown after saving until the embed reloads.
    func savedMarkup(for id: String) -> String? { embedId == id ? savedMarkup : nil }

    func begin(embedId id: String, scope editScope: EmbedScopeRecord, markup: String, content current: [String: Any],
               version: Int64) {
        let start: String
        if embedId == id, let savedMarkup, (savedVersion ?? 0) >= version {
            start = savedMarkup
        } else {
            embedId = id
            savedMarkup = nil
            savedVersion = version
            content = current
            start = markup
        }
        scope = editScope
        closeReplica()
        changeFailed = false
        saveState = .idle
        selectedId = nil
        typingId = nil
        notesOpen = false
        do {
            guard let session else { throw DeckEditError.Failed(code: "deck_session_closed") }
            let opened = try session.open(markup: start)
            handle = opened
            openedMarkup = try session.markup(handle: opened)
            view = try DeckEditAnswer.decode(session.viewJson(handle: opened)).view
            deck = parse(openedMarkup)
            slideIndex = 0
            isEditing = true
        } catch {
            view = nil
            deck = nil
            isEditing = true
            NativeDiagnostics.warning("slides_editor_open_failed class=\(Self.code(error))", category: "core_bridge")
        }
    }

    func cancel() {
        closeReplica()
        isEditing = false
        changeFailed = false
        saveState = .idle
        selectedId = nil
        typingId = nil
    }

    // MARK: Selection and typing (web select / startTyping / commitText)

    func select(_ elementId: String?) {
        if let typingId, typingId != elementId { flushTyping() }
        selectedId = elementId
    }

    /// The editable page reports its content after every input.
    func typingChanged(elementId: String, html: String) {
        guard typingId == elementId else { return }
        typingHTML = html
    }

    /// Ends typing: the typed content (the core turns the HTML into inline markup) is committed.
    func flushTyping() {
        guard let elementId = typingId else { return }
        let html = typingHTML
        typingHTML = nil
        typingId = nil
        guard let html else { return }
        flushing = true
        defer { flushing = false }
        commitText(elementId: elementId, markup: inlineMarkup(html))
    }

    func startTyping(_ elementId: String) {
        if typingId != elementId { flushTyping() }
        guard currentSlide?.elements.contains(where: { $0.id == elementId && $0.kind == "text" }) == true else { return }
        selectedId = elementId
        typingHTML = nil
        typingId = elementId
    }

    /// Ends typing with the box's content as inline markup (unchanged text sends nothing).
    func commitText(elementId: String, markup: String) {
        if typingId == elementId { typingId = nil }
        guard let slide = currentSlide, let element = slide.elements.first(where: { $0.id == elementId }),
              element.kind == "text", element.markup != markup else { return }
        apply(["op": "set_text_content", "slide_id": slide.id, "element_id": elementId, "markup": markup])
    }

    func openSlide(_ index: Int) {
        guard let view, view.slides.indices.contains(index) else { return }
        flushTyping()
        selectedId = nil
        slideIndex = index
    }

    // MARK: Operations (one typed core operation each)

    func setGeometry(elementId: String, box: DeckCanvasBox) {
        guard let slide = currentSlide else { return }
        apply(["op": "set_geometry", "slide_id": slide.id, "element_id": elementId,
               "x": box.x, "y": box.y, "w": box.w, "h": box.h])
    }

    /// Web `nudge`: arrow keys move the selection; with Option they resize it.
    func nudge(dx: Int, dy: Int, resize: Bool) {
        guard let element = selectedPlaced else { return }
        let x = Int(element.x), y = Int(element.y), w = Int(element.w), h = Int(element.h)
        let box = resize
            ? DeckCanvasBox(x: x, y: y, w: max(1, w + dx), h: max(1, h + dy))
            : DeckCanvasBox(x: max(0, x + dx), y: max(0, y + dy), w: w, h: h)
        setGeometry(elementId: element.id, box: box)
    }

    /// Web `setStyle`: `size`, `weight`, `align` or `color` of the selected text box.
    func setStyle(_ style: [String: Any]) {
        guard let slide = currentSlide, let selectedId else { return }
        apply(["op": "set_text_style", "slide_id": slide.id, "element_id": selectedId, "style": style])
    }

    func setSize(_ value: Int) {
        guard let current = selectedPlaced, current.kind == .text else { return }
        let size = max(Self.minSize, min(Self.maxSize, value))
        if size != Int(current.fontSize) { setStyle(["size": size]) }
    }

    func toggleBold() {
        guard let current = selectedPlaced, current.kind == .text else { return }
        setStyle(["weight": current.bold ? "normal" : "bold"])
    }

    /// Web `cycleAlign`: left → center → right.
    func cycleAlign() {
        guard let current = selectedPlaced, current.kind == .text else { return }
        let cycle = ["left", "center", "right"]
        let position = cycle.firstIndex(of: current.align) ?? -1
        setStyle(["align": cycle[(position + 1) % cycle.count]])
    }

    func addText(placeholder: String) {
        guard let slide = currentSlide else { return }
        let box = Self.newTextBox
        let answer = apply(["op": "add_element", "slide_id": slide.id, "index": NSNull(),
                            "element": ["kind": "text", "x": box.x, "y": box.y, "w": box.w, "h": box.h,
                                        "attributes": ["role": "body"],
                                        "content": ["type": "rich_text", "value": Self.escapeInline(placeholder)]]])
        if answer?.outcome?.outcome == "element_created", let created = answer?.outcome?.elementId,
           currentSlide?.id == slide.id {
            startTyping(created)
        }
    }

    func deleteSelected() {
        guard let slide = currentSlide, let elementId = selectedId else { return }
        selectedId = nil
        typingId = nil
        apply(["op": "delete_element", "slide_id": slide.id, "element_id": elementId])
    }

    /// Z-order: one step to the front (+1) or the back (-1) of the slide's paint order.
    func reorder(_ delta: Int) {
        guard let slide = currentSlide, let selectedId, selectedOrder >= 0 else { return }
        let target = selectedOrder + delta
        guard slide.elements.indices.contains(target) else { return }
        apply(["op": "move_element", "slide_id": slide.id, "element_id": selectedId, "to_index": target])
    }

    func addSlide() {
        let answer = apply(["op": "add_slide", "index": slideIndex + 1, "layout": NSNull()])
        if let created = answer?.outcome?.slideId, let index = view?.slides.firstIndex(where: { $0.id == created }) {
            openSlide(index)
        }
    }

    func duplicateSlide() {
        guard let slide = currentSlide else { return }
        let before = Set(view?.slides.map(\.id) ?? [])
        apply(["op": "duplicate_slide", "slide_id": slide.id])
        if let index = view?.slides.firstIndex(where: { !before.contains($0.id) }) { openSlide(index) }
    }

    func deleteSlide() {
        guard let slide = currentSlide else { return }
        let target = max(0, slideIndex - 1)
        apply(["op": "delete_slide", "slide_id": slide.id])
        openSlide(min(target, max(0, (view?.slides.count ?? 1) - 1)))
    }

    func moveSlide(_ delta: Int) {
        guard let slide = currentSlide, let view else { return }
        let target = slideIndex + delta
        guard view.slides.indices.contains(target) else { return }
        apply(["op": "move_slide", "slide_id": slide.id, "to_index": target])
        slideIndex = self.view?.slides.firstIndex { $0.id == slide.id } ?? target
    }

    func setNotes(_ notes: String) {
        guard let slide = currentSlide, slide.notes != notes else { return }
        apply(["op": "set_speaker_notes", "slide_id": slide.id, "notes": notes])
    }

    func undo() { run { try $0.undo(handle: $1) } }
    func redo() { run { try $0.redo(handle: $1) } }

    @discardableResult
    private func apply(_ operation: [String: Any]) -> DeckEditAnswer? {
        run { session, handle in
            let json = try JSONSerialization.data(withJSONObject: operation)
            return try session.apply(handle: handle, operationJson: String(decoding: json, as: UTF8.self))
        }
    }

    @discardableResult
    private func run(_ call: (DeckEditing, UInt32) throws -> String) -> DeckEditAnswer? {
        guard isEditing, !isSaving, let session, let handle else { return nil }
        if !flushing { flushTyping() }
        do {
            let answer = try DeckEditAnswer.decode(call(session, handle))
            let openId = currentSlide?.id
            view = answer.view
            deck = parse(try session.markup(handle: handle))
            // Selection and the open slide follow the core: an undo can remove either.
            if let index = answer.view.slides.firstIndex(where: { $0.id == openId }) {
                slideIndex = index
            } else {
                slideIndex = min(slideIndex, max(0, answer.view.slides.count - 1))
            }
            let ids = Set(currentSlide?.elements.map(\.id) ?? [])
            if let selectedId, !ids.contains(selectedId) { self.selectedId = nil }
            if let typingId, !ids.contains(typingId) { self.typingId = nil }
            changeFailed = false
            return answer
        } catch {
            changeFailed = true
            NativeDiagnostics.warning("slides_editor_change_failed class=\(Self.code(error))", category: "core_bridge")
            return nil
        }
    }

    // MARK: Save (web done → onSave → saveEditedDeck)

    /// The check mark and Retry: saves the core's markup as the next version; an unchanged deck only leaves edit mode.
    func save() async {
        guard isEditing, !isSaving, let id = embedId, let scope else { return }
        flushTyping()
        guard let session, let handle, let base = savedVersion else { cancel(); return }
        let markup: String
        do { markup = try session.markup(handle: handle) } catch { saveState = .failed; return }
        guard markup != openedMarkup else { cancel(); return }
        guard let client else { saveState = .failed; return }
        saveState = .saving
        do {
            let json = try JSONSerialization.data(withJSONObject: content)
            let stored = try buildContent(String(decoding: json, as: UTF8.self), markup, base + 1)
            let outcome = try await client.commitEdit(embedId: id, scope: scope, baseVersion: base, content: stored)
            savedMarkup = markup
            savedVersion = outcome.version
            content["slides_markup"] = markup
            content["version_number"] = outcome.version
            closeReplica()
            saveState = .idle
            isEditing = false
            selectedId = nil
            typingId = nil
            NotificationCenter.default.post(name: .embedVersionHeadChanged, object: nil, userInfo: ["embedId": id])
        } catch {
            saveState = .failed
            NativeDiagnostics.warning("slides_editor_save_failed class=\(EmbedEditFailure.classify(error).code)",
                                      category: "core_bridge")
        }
    }

    private func closeReplica() {
        if let handle { _ = session?.close(handle: handle) }
        handle = nil
    }

    /// Web `escapeInlineText`.
    static func escapeInline(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    private static func code(_ error: Error) -> String {
        if case DeckEditError.Failed(let code) = error { return code }
        return "decode"
    }
}
