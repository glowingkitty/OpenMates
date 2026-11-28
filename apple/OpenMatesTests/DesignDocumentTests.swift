import XCTest
@testable import OpenMates

@MainActor
final class DesignDocumentTests: XCTestCase {
    private func document() throws -> DesignDocument {
        try XCTUnwrap(DesignDocument(scene: DevDesignDocumentFixture.scene))
    }

    // contract-test: direct surface=gui.apple assertions=design-editor.view.validated-scene
    func testSceneParsesThreePagesAndRoundTripsThroughCanonicalJSON() throws {
        let parsed = try document()
        XCTAssertEqual(parsed.pages.count, 3)
        XCTAssertEqual(parsed.pages[0].name, "Home")
        let json = try parsed.serialized()
        XCTAssertEqual(DesignDocument(json: json), parsed)
    }

    // contract-test: direct surface=gui.apple assertions=design-editor.view.validated-scene
    func testUnsupportedSchemaAndOversizedScenesAreRejected() throws {
        var scene = DevDesignDocumentFixture.scene
        scene["schemaVersion"] = 12
        XCTAssertNil(DesignDocument(scene: scene))
        var many = DevDesignDocumentFixture.scene
        many["pages"] = (0..<17).map { ["id": "p\($0)", "name": "P", "width": 100, "height": 100, "background": "#fff", "layers": []] as [String: Any] }
        XCTAssertNil(DesignDocument(scene: many))
    }

    // contract-test: direct surface=gui.apple assertions=design-editor.edit.typed-layers
    func testLayerAndPageCapsAndMinimumSize() throws {
        let state = DesignEditorState(document: try document())
        for _ in 0..<(DesignDocument.layerCap + 5) { state.addRectangle() }
        XCTAssertEqual(state.page.layers.count, DesignDocument.layerCap)
        XCTAssertFalse(state.canAddLayer)
        for _ in 0..<30 { state.addPage() }
        XCTAssertEqual(state.document.pages.count, DesignDocument.pageCap)
        let layer = DesignLayer(id: "l", name: "l", x: 0, y: 0, width: 20, height: 20, rotation: 0,
                                kind: .shape(ellipse: false, color: "#000", radius: nil))
        let resized = layer.resized(delta: CGPoint(x: -100, y: -100), corner: CGPoint(x: 1, y: 1))
        XCTAssertEqual(resized.width, DesignDocument.minLayerSize)
        XCTAssertEqual(resized.height, DesignDocument.minLayerSize)
    }

    // contract-test: direct surface=gui.apple assertions=design-editor.edit.typed-layers,design-editor.edit.revision
    func testUndoRedoRestoresEditsAndDirtyStateClearsOnSave() throws {
        let state = DesignEditorState(document: try document())
        XCTAssertFalse(state.isDirty)
        state.addText()
        let id = try XCTUnwrap(state.selectedLayerId)
        state.setText("Changed", layerId: id)
        XCTAssertTrue(state.isDirty)
        state.undo()
        XCTAssertNil(state.selectedLayer)
        XCTAssertFalse(state.isDirty)
        state.redo()
        XCTAssertNotNil(state.page.layers.first { $0.id == id })
        state.markSaved()
        XCTAssertFalse(state.isDirty)
        state.selectedLayerId = id
        state.deleteSelectedLayer()
        XCTAssertTrue(state.isDirty)
        state.deletePage()
        XCTAssertEqual(state.document.pages.count, 2)
    }

    // contract-test: direct surface=gui.apple assertions=design-editor.export.artboard,design-editor.export.local
    func testSVGExportEncodesTheArtboardAndItsLayers() throws {
        let page = try document().pages[0]
        let svg = DesignDocumentExport.svg(page: page) { text, _, size in Double(text.count) * size * 0.3 } // narrow enough that the 260pt headline stays on one line
        XCTAssertTrue(svg.hasPrefix("<svg"))
        XCTAssertTrue(svg.contains("viewBox=\"0 0 390 720\""))
        XCTAssertTrue(svg.contains("<ellipse"))
        XCTAssertTrue(svg.contains("Explore the coast"))
        XCTAssertTrue(svg.hasSuffix("</svg>"))
    }

    // contract-test: direct surface=gui.apple assertions=design-editor.export.pdf
    func testPDFExportHasOnePagePerArtboard() throws {
        let data = try DesignDocumentExport.pdf(document: try document())
        XCTAssertEqual(String(decoding: data.prefix(4), as: UTF8.self), "%PDF")
        let provider = try XCTUnwrap(CGDataProvider(data: data as CFData))
        XCTAssertEqual(CGPDFDocument(provider)?.numberOfPages, 3)
    }
}
