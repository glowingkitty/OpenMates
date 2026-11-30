// DesignDocumentModel — typed scene model of a `design-document` embed: parse from the decrypted
// scene, canonical serialization, caps, layer/page editing and undo/redo. The Rust core validates the
// scene on its read path and on commit; this model only mirrors the web editor's local rules.
//
// ─── Web source ─────────────────────────────────────────────────────
// TS:      frontend/packages/ui/src/components/embeds/design/editor/designDocument.ts
//          frontend/packages/ui/src/components/embeds/design/editor/designView.ts
//          frontend/packages/ui/src/components/embeds/design/editor/DesignEditorFullscreen.svelte
// Tokens:  none (data model)
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/design-editor/specification.yml
// Assertions: design-editor.view.validated-scene, design-editor.view.client-side-encrypted
// Specification: specifications/features/design-editor-edit/specification.yml
// Assertions: design-editor.edit.typed-layers, design-editor.edit.revision

import CoreGraphics
import Foundation

enum DesignFont: String, CaseIterable {
    case sans = "Sans", serif = "Serif", mono = "Mono"
}

struct DesignLayer: Identifiable, Equatable {
    enum Kind: Equatable {
        case shape(ellipse: Bool, color: String, radius: Double?)
        case text(text: String, font: DesignFont, fontSize: Double, weight: Int, color: String)
        case image(assetId: String?)
        case path(path: String, viewWidth: Double, viewHeight: Double, color: String)
    }

    var id: String
    var name: String
    var x: Double
    var y: Double
    var width: Double
    var height: Double
    var rotation: Double
    var hidden = false
    var locked = false
    var kind: Kind

    var isText: Bool { if case .text = kind { return true } else { return false } }
}

struct DesignPage: Identifiable, Equatable {
    var id: String
    var name: String
    var width: Double
    var height: Double
    var background: String
    var layers: [DesignLayer]
}

struct DesignDocument: Equatable {
    static let layerCap = 250
    static let pageCap = 16
    static let minLayerSize = 8.0
    static let defaultLayerColor = "#17294b"

    var title: String
    var pages: [DesignPage]
    var proposalEmbedId: String?
    var proposalBaseVersion: Int?
}

// MARK: - Parse and serialize

extension DesignDocument {
    /// Reads the decrypted scene. Returns nil for an unsupported schema, no pages or a scene over the caps.
    init?(scene: [String: Any]) {
        if let version = (scene["schemaVersion"] as? NSNumber)?.intValue, version != 1 { return nil }
        guard let rawPages = scene["pages"] as? [[String: Any]], !rawPages.isEmpty,
              rawPages.count <= Self.pageCap else { return nil }
        var pages: [DesignPage] = []
        for raw in rawPages {
            guard let page = DesignPage(raw: raw) else { return nil }
            pages.append(page)
        }
        self.title = scene["title"] as? String ?? ""
        self.pages = pages
        if let proposal = scene["proposal"] as? [String: Any] {
            proposalEmbedId = proposal["embedId"] as? String
            proposalBaseVersion = (proposal["baseVersion"] as? NSNumber)?.intValue
        }
    }

    init?(json: String) {
        guard let data = json.data(using: .utf8),
              let scene = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        self.init(scene: scene)
    }

    /// Canonical scene JSON saved as the next revision (`designView.ts` `serializeDesign`).
    func serialized() throws -> String {
        var scene: [String: Any] = ["schemaVersion": 1, "title": title, "pages": pages.map(\.json)]
        if let id = proposalEmbedId, let base = proposalBaseVersion {
            scene["proposal"] = ["embedId": id, "baseVersion": base]
        }
        let data = try JSONSerialization.data(withJSONObject: scene, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }
}

private func number(_ raw: [String: Any], _ key: String, default fallback: Double? = nil) -> Double? {
    (raw[key] as? NSNumber)?.doubleValue ?? fallback
}

extension DesignPage {
    init?(raw: [String: Any]) {
        guard let id = raw["id"] as? String, let width = number(raw, "width"), let height = number(raw, "height"),
              width > 0, height > 0, let rawLayers = raw["layers"] as? [[String: Any]],
              rawLayers.count <= DesignDocument.layerCap else { return nil }
        var layers: [DesignLayer] = []
        for item in rawLayers {
            guard let layer = DesignLayer(raw: item) else { return nil }
            layers.append(layer)
        }
        self.init(id: id, name: raw["name"] as? String ?? "", width: width, height: height,
                  background: raw["background"] as? String ?? "#ffffff", layers: layers)
    }

    var json: [String: Any] {
        ["id": id, "name": name, "width": width, "height": height, "background": background, "layers": layers.map(\.json)]
    }
}

extension DesignLayer {
    init?(raw: [String: Any]) {
        guard let id = raw["id"] as? String, let kind = raw["kind"] as? String,
              let x = number(raw, "x"), let y = number(raw, "y"),
              let width = number(raw, "width"), let height = number(raw, "height") else { return nil }
        let color = raw["color"] as? String ?? DesignDocument.defaultLayerColor
        let parsed: Kind
        switch kind {
        case "shape":
            parsed = .shape(ellipse: raw["shape"] as? String == "ellipse", color: color, radius: number(raw, "radius"))
        case "text":
            guard let text = raw["text"] as? String else { return nil }
            parsed = .text(text: text, font: DesignFont(rawValue: raw["font"] as? String ?? "") ?? .sans,
                           fontSize: number(raw, "fontSize", default: 16) ?? 16,
                           weight: Int(number(raw, "weight", default: 400) ?? 400), color: color)
        case "image":
            parsed = .image(assetId: raw["assetId"] as? String)
        case "path":
            guard let path = raw["path"] as? String, let vw = number(raw, "viewWidth"), let vh = number(raw, "viewHeight"),
                  vw > 0, vh > 0 else { return nil }
            parsed = .path(path: path, viewWidth: vw, viewHeight: vh, color: color)
        default:
            return nil
        }
        self.init(id: id, name: raw["name"] as? String ?? "", x: x, y: y, width: width, height: height,
                  rotation: number(raw, "rotation", default: 0) ?? 0, hidden: raw["hidden"] as? Bool ?? false,
                  locked: raw["locked"] as? Bool ?? false, kind: parsed)
    }

    var json: [String: Any] {
        var out: [String: Any] = ["id": id, "name": name, "x": x, "y": y, "width": width, "height": height,
                                  "rotation": rotation]
        if hidden { out["hidden"] = true }
        if locked { out["locked"] = true }
        switch kind {
        case .shape(let ellipse, let color, let radius):
            out["kind"] = "shape"; out["shape"] = ellipse ? "ellipse" : "rectangle"; out["color"] = color
            if let radius { out["radius"] = radius }
        case .text(let text, let font, let fontSize, let weight, let color):
            out["kind"] = "text"; out["text"] = text; out["font"] = font.rawValue; out["fontSize"] = fontSize
            out["weight"] = weight; out["color"] = color
        case .image(let assetId):
            out["kind"] = "image"
            if let assetId { out["assetId"] = assetId }
        case .path(let path, let vw, let vh, let color):
            out["kind"] = "path"; out["path"] = path; out["viewWidth"] = vw; out["viewHeight"] = vh; out["color"] = color
        }
        return out
    }
}

// MARK: - Geometry

extension DesignLayer {
    var center: CGPoint { CGPoint(x: x + width / 2, y: y + height / 2) }

    private static func rotate(_ point: CGPoint, _ degrees: Double) -> CGPoint {
        let angle = degrees * .pi / 180
        return CGPoint(x: point.x * cos(angle) - point.y * sin(angle), y: point.x * sin(angle) + point.y * cos(angle))
    }

    /// `resizeFromCorner`: drag a corner by `delta` (page units); `corner` components are -1 or 1.
    func resized(delta: CGPoint, corner: CGPoint) -> DesignLayer {
        let local = Self.rotate(delta, -rotation)
        let newWidth = max(DesignDocument.minLayerSize, width + local.x * corner.x)
        let newHeight = max(DesignDocument.minLayerSize, height + local.y * corner.y)
        let shift = Self.rotate(CGPoint(x: (newWidth - width) * corner.x / 2, y: (newHeight - height) * corner.y / 2), rotation)
        let origin = center
        var next = self
        next.width = newWidth
        next.height = newHeight
        next.x = origin.x + shift.x - newWidth / 2
        next.y = origin.y + shift.y - newHeight / 2
        return next
    }
}

// MARK: - Editing with undo/redo

/// The editable document with snapshot undo/redo (`DesignEditorFullscreen.svelte` history).
@MainActor
final class DesignEditorState: ObservableObject {
    @Published private(set) var document: DesignDocument
    @Published var pageIndex = 0
    @Published var selectedLayerId: String?
    @Published private(set) var undoStack: [DesignDocument] = []
    @Published private(set) var redoStack: [DesignDocument] = []
    private(set) var savedDocument: DesignDocument
    private var counter = 0

    init(document: DesignDocument) {
        self.document = document
        self.savedDocument = document
    }

    var isDirty: Bool { document != savedDocument }
    var canUndo: Bool { !undoStack.isEmpty }
    var canRedo: Bool { !redoStack.isEmpty }
    var page: DesignPage { document.pages[min(max(pageIndex, 0), document.pages.count - 1)] }
    var selectedLayer: DesignLayer? { page.layers.first { $0.id == selectedLayerId } }
    var canAddLayer: Bool { page.layers.count < DesignDocument.layerCap }
    var canAddPage: Bool { document.pages.count < DesignDocument.pageCap }
    var canDeletePage: Bool { document.pages.count > 1 }

    func markSaved() { savedDocument = document }

    func replace(with next: DesignDocument) {
        document = next
        savedDocument = next
        undoStack = []
        redoStack = []
        pageIndex = min(pageIndex, next.pages.count - 1)
        selectedLayerId = nil
    }

    /// Call once before a gesture or edit that changes the document.
    func checkpoint() {
        undoStack.append(document)
        if undoStack.count > 100 { undoStack.removeFirst() }
        redoStack = []
    }

    func undo() {
        guard let previous = undoStack.popLast() else { return }
        redoStack.append(document)
        document = previous
        clampSelection()
    }

    func redo() {
        guard let next = redoStack.popLast() else { return }
        undoStack.append(document)
        document = next
        clampSelection()
    }

    private func clampSelection() {
        pageIndex = min(pageIndex, document.pages.count - 1)
        if selectedLayer == nil { selectedLayerId = nil }
    }

    /// Updates a layer without recording history (a drag records once through `checkpoint`).
    func update(layer: DesignLayer) {
        guard let index = document.pages[pageIndex].layers.firstIndex(where: { $0.id == layer.id }) else { return }
        document.pages[pageIndex].layers[index] = layer
    }

    func setText(_ value: String, layerId: String) {
        guard var layer = page.layers.first(where: { $0.id == layerId }),
              case .text(_, let font, let size, let weight, let color) = layer.kind else { return }
        layer.kind = .text(text: value, font: font, fontSize: size, weight: weight, color: color)
        update(layer: layer)
    }

    private func nextId(_ prefix: String) -> String {
        counter += 1
        return "\(prefix)-\(UUID().uuidString.prefix(8).lowercased())-\(counter)"
    }

    func addText() {
        guard canAddLayer else { return }
        checkpoint()
        let layer = DesignLayer(id: nextId("text"), name: "Text", x: page.width / 2 - 120, y: page.height / 2 - 30,
                                width: 240, height: 60, rotation: 0,
                                kind: .text(text: "Text", font: .sans, fontSize: 32, weight: 600,
                                            color: DesignDocument.defaultLayerColor))
        document.pages[pageIndex].layers.append(layer)
        selectedLayerId = layer.id
    }

    func addRectangle() {
        guard canAddLayer else { return }
        checkpoint()
        let layer = DesignLayer(id: nextId("shape"), name: "Rectangle", x: page.width / 2 - 80, y: page.height / 2 - 60,
                                width: 160, height: 120, rotation: 0,
                                kind: .shape(ellipse: false, color: DesignDocument.defaultLayerColor, radius: nil))
        document.pages[pageIndex].layers.append(layer)
        selectedLayerId = layer.id
    }

    func deleteSelectedLayer() {
        guard let layer = selectedLayer, !layer.locked else { return }
        checkpoint()
        document.pages[pageIndex].layers.removeAll { $0.id == layer.id }
        selectedLayerId = nil
    }

    func addPage() {
        guard canAddPage else { return }
        checkpoint()
        let current = page
        let created = DesignPage(id: nextId("page"), name: "Page \(document.pages.count + 1)", width: current.width,
                                 height: current.height, background: current.background, layers: [])
        document.pages.insert(created, at: pageIndex + 1)
        pageIndex += 1
        selectedLayerId = nil
    }

    func deletePage() {
        guard canDeletePage else { return }
        checkpoint()
        document.pages.remove(at: pageIndex)
        pageIndex = min(pageIndex, document.pages.count - 1)
        selectedLayerId = nil
    }
}
