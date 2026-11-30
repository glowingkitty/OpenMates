// DevDesignDocumentFixture — a three-page "Explore" design scene for the dev embed preview gallery,
// mirroring the web examples (shapes, text and a path layer on three artboards).
//
// ─── Web source ─────────────────────────────────────────────────────
// TS:      frontend/packages/ui/src/components/embeds/design/DesignDocumentEmbedFullscreen.preview.ts
//          frontend/packages/ui/src/components/embeds/design/editor/designExamples.ts
// Tokens:  none (fixture data)
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/design-editor/specification.yml
// Assertions: design-editor.view.validated-scene

import Foundation

enum DevDesignDocumentFixture {
    private static func box(_ id: String, _ name: String, _ x: Double, _ y: Double, _ w: Double, _ h: Double) -> [String: Any] {
        ["id": id, "name": name, "x": x, "y": y, "width": w, "height": h, "rotation": 0.0]
    }

    private static func rect(_ id: String, _ name: String, _ x: Double, _ y: Double, _ w: Double, _ h: Double,
                             _ color: String, radius: Double = 0) -> [String: Any] {
        box(id, name, x, y, w, h).merging(["kind": "shape", "shape": "rectangle", "color": color, "radius": radius]) { $1 }
    }

    private static func circle(_ id: String, _ name: String, _ x: Double, _ y: Double, _ d: Double,
                               _ color: String) -> [String: Any] {
        box(id, name, x, y, d, d).merging(["kind": "shape", "shape": "ellipse", "color": color]) { $1 }
    }

    private static func words(_ id: String, _ name: String, _ text: String, _ x: Double, _ y: Double, _ w: Double,
                              _ h: Double, _ size: Double, _ color: String, font: String = "Sans",
                              weight: Int = 700) -> [String: Any] {
        box(id, name, x, y, w, h).merging(["kind": "text", "text": text, "font": font, "fontSize": size,
                                           "weight": weight, "color": color]) { $1 }
    }

    private static func page(_ id: String, _ name: String, _ w: Double, _ h: Double, _ background: String,
                             _ layers: [[String: Any]]) -> [String: Any] {
        ["id": id, "name": name, "width": w, "height": h, "background": background, "layers": layers]
    }

    static var scene: [String: Any] {
        let wave = "M0 67 C17 67 20 18 40 18 S64 75 80 75 Q91 75 100 35 L100 100 L0 100 Z"
        return [
            "schemaVersion": 1,
            "title": "Explore · mobile mockup",
            "pages": [
                page("home", "Home", 390, 720, "#fff0ce", [
                    rect("hero", "Hero card", 24, 40, 342, 260, "#17294b", radius: 24),
                    circle("sun", "Setting sun", 230, 90, 96, "#ff775c"),
                    box("ridge", "Blue ridge", 24, 190, 342, 110).merging(
                        ["kind": "path", "path": wave, "viewWidth": 100.0, "viewHeight": 100.0, "color": "#385cb5"]) { $1 },
                    words("headline", "Headline", "Explore the coast", 44, 64, 260, 80, 34, "#fff0ce", font: "Serif", weight: 400),
                    words("intro", "Intro", "Find quiet places near you", 24, 330, 342, 60, 22, "#17294b", weight: 500)
                ]),
                page("places", "Places", 390, 720, "#eee6d5", [
                    rect("card-a", "Place card", 24, 40, 342, 150, "#ffffff", radius: 16),
                    words("place-a", "Place name", "Glass Garden", 44, 60, 300, 40, 26, "#17294b"),
                    rect("card-b", "Place card", 24, 210, 342, 150, "#ffffff", radius: 16),
                    words("place-b", "Place name", "Harbour Walk", 44, 230, 300, 40, 26, "#17294b")
                ]),
                page("saved", "Saved", 390, 720, "#17294b", [
                    circle("badge", "Badge", 145, 220, 100, "#ff775c"),
                    words("saved-title", "Title", "Nothing saved yet", 45, 360, 300, 50, 28, "#fff0ce")
                ])
            ]
        ]
    }
}
