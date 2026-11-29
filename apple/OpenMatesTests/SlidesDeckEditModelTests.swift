// Tests of `SlidesDeckEditModel` (Features/Embeds/Views/SlidesDeckEditModel.swift) on the
// real core deck replica (`DeckEditSession`) and the core's HTML-to-inline-markup step:
// typing in place keeps bold and italic, drags and resizes send one geometry change,
// toolbar style and z-order operations change the deck, undo restores it, and the
// check mark saves the core's markup as the next version through a fake
// `EmbedVersionsCoreClient`; an unchanged deck is not saved. Also the web `dragBox` port.
import Foundation
import XCTest
@testable import OpenMates

@MainActor
private final class FakeDeckCommitClient: EmbedVersionsCoreClient {
    var result: Result<EmbedRevisionOutcomeRecord, EmbedEditError> = .failure(.Internal(reason: "unscripted"))
    private(set) var commits: [(embedId: String, baseVersion: Int64, content: String)] = []

    func commitEdit(embedId: String, scope: EmbedScopeRecord, baseVersion: Int64, content: String) async throws -> EmbedRevisionOutcomeRecord {
        commits.append((embedId, baseVersion, content))
        return try result.get()
    }
    func versionHistory(embedId: String, scope: EmbedScopeRecord?) async throws -> EmbedVersionHistoryRecord { throw EmbedEditError.Internal(reason: "unused") }
    func restoreVersion(embedId: String, scope: EmbedScopeRecord, fromVersion: Int64) async throws -> EmbedRevisionOutcomeRecord { throw EmbedEditError.Internal(reason: "unused") }
    func startEnhance(embedId: String, scope: EmbedScopeRecord, operationId: String) async throws -> ImageEnhanceJobRecord { throw EmbedEditError.Internal(reason: "unused") }
    func enhanceStatus(operationId: String) async throws -> ImageEnhanceJobRecord { throw EmbedEditError.Internal(reason: "unused") }
    func waitEnhance(operationId: String, deadlineMs: UInt64) async throws -> ImageEnhanceJobRecord { throw EmbedEditError.Internal(reason: "unused") }
    func saveEnhance(embedId: String, scope: EmbedScopeRecord, operationId: String) async throws -> ImageEnhanceSavedRecord { throw EmbedEditError.Internal(reason: "unused") }
    func pendingEnhanceOperation(embedId: String) -> String? { nil }
    func rememberEnhanceOperation(_ operationId: String?, embedId: String) {}
}

final class SlidesDeckEditModelTests: XCTestCase {
    private let scope = EmbedScopeRecord.project(projectId: "project-1", teamId: nil)
    private let markup = "<deck title=\"Plan\" aspect=\"16:9\" template=\"builtin:plain\">\n  <slide id=\"s1\">\n"
        + "    <text id=\"e1\" x=\"80\" y=\"60\" w=\"1200\" h=\"120\">Hello <b>bold</b> and <i>italic</i></text>\n"
        + "    <text id=\"e2\" x=\"80\" y=\"400\" w=\"600\" h=\"120\">Second</text>\n  </slide>\n</deck>\n"

    private func outcome(_ version: Int64) -> EmbedRevisionOutcomeRecord {
        EmbedRevisionOutcomeRecord(embedId: "deck-1", operationId: "op", version: version, baseVersion: version - 1,
                                   action: .edit, restoredFrom: nil, surface: .project, idempotent: false,
                                   cacheSynchronized: true, event: .written)
    }

    @MainActor
    private func element(_ model: SlidesDeckEditModel, _ id: String) -> SlideElementRecord? {
        model.currentPlacedSlide?.elements.first { $0.id == id }
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.edit.next-version
    @MainActor
    func testTypingInPlaceKeepsFormattingAndSavesAsTheNextVersion() async throws {
        let client = FakeDeckCommitClient()
        client.result = .success(outcome(3))
        var built: (markup: String, version: Int64)?
        let model = SlidesDeckEditModel(client: client, buildContent: { _, markup, version in
            built = (markup, version)
            return "stored"
        })
        model.begin(embedId: "deck-1", scope: scope, markup: markup, content: ["title": "Plan"], version: 2)
        XCTAssertTrue(model.isEditing)
        let first = try XCTUnwrap(model.currentSlide?.elements.first)
        XCTAssertEqual(first.markup, "Hello <b>bold</b> and <i>italic</i>", "The typed box opens with the inline markup")

        model.select("e1")
        model.startTyping("e1")
        XCTAssertEqual(model.typingId, "e1")
        // What the contenteditable box reports after the user typed at the end.
        model.typingChanged(elementId: "e1", html: "Hello <b>bold</b> and <i>italic</i> on <strong>Apple</strong><div>Next</div>")
        model.select(nil)
        XCTAssertNil(model.typingId, "Leaving the box ends typing")
        let typed = try XCTUnwrap(model.currentSlide?.elements.first?.markup)
        XCTAssertTrue(typed.contains("<b>bold</b>") && typed.contains("<i>italic</i>"), typed)
        XCTAssertTrue(typed.contains("<b>Apple</b>"), "strong is stored as b: \(typed)")
        XCTAssertTrue(typed.contains("<br/>Next"), "A new line is a line break: \(typed)")
        let runs = try XCTUnwrap(element(model, "e1")?.runs)
        XCTAssertTrue(runs.contains { $0.bold && $0.text.contains("bold") })
        XCTAssertTrue(runs.contains { $0.italic && $0.text.contains("italic") })

        model.addSlide()
        XCTAssertEqual(model.view?.slides.count, 2)
        XCTAssertEqual(model.slideIndex, 1, "The new slide is opened")
        model.undo()
        XCTAssertEqual(model.view?.slides.count, 1, "Undo removes the added slide")
        model.setNotes("Speak slowly")
        XCTAssertEqual(model.currentSlide?.notes, "Speak slowly")
        XCTAssertFalse(model.changeFailed)

        await model.save()
        XCTAssertEqual(client.commits.map(\.baseVersion), [2])
        XCTAssertEqual(built?.version, 3)
        XCTAssertTrue(built?.markup.contains("<b>Apple</b>") == true, built?.markup ?? "")
        XCTAssertTrue(built?.markup.contains("<i>italic</i>") == true, built?.markup ?? "")
        XCTAssertFalse(model.isEditing)
        XCTAssertEqual(model.savedMarkup(for: "deck-1"), built?.markup)
    }

    // contract-test: supporting surface=gui.apple assertions=embed-user-edits.edit.next-version
    @MainActor
    func testGeometryStyleOrderAndNewTextBoxRunInTheCore() throws {
        let model = SlidesDeckEditModel(client: FakeDeckCommitClient(), buildContent: { _, _, _ in "stored" })
        model.begin(embedId: "deck-1", scope: scope, markup: markup, content: [:], version: 2)

        model.select("e2")
        model.setGeometry(elementId: "e2", box: DeckCanvasBox(x: 300, y: 500, w: 700, h: 200))
        let moved = try XCTUnwrap(element(model, "e2"))
        XCTAssertEqual([moved.x, moved.y, moved.w, moved.h], [300, 500, 700, 200])
        model.nudge(dx: 10, dy: 0, resize: false)
        XCTAssertEqual(element(model, "e2")?.x, 310)

        let size = Int(try XCTUnwrap(element(model, "e2")?.fontSize))
        model.setSize(size + SlidesDeckEditModel.sizeStep)
        XCTAssertEqual(Int(element(model, "e2")?.fontSize ?? 0), size + SlidesDeckEditModel.sizeStep)
        let wasBold = try XCTUnwrap(element(model, "e2")?.bold)
        model.toggleBold()
        XCTAssertEqual(element(model, "e2")?.bold, !wasBold)
        let cycle = ["left", "center", "right"]
        let alignBefore = try XCTUnwrap(element(model, "e2")?.align)
        model.cycleAlign()
        XCTAssertEqual(element(model, "e2")?.align, cycle[((cycle.firstIndex(of: alignBefore) ?? -1) + 1) % 3])
        model.setStyle(["color": "accent"])
        XCTAssertEqual(model.selectedColor, "accent")

        XCTAssertEqual(model.selectedOrder, 1)
        model.reorder(-1)
        XCTAssertEqual(model.currentSlide?.elements.map(\.id), ["e2", "e1"], "Send backward")
        model.reorder(1)
        XCTAssertEqual(model.currentSlide?.elements.map(\.id), ["e1", "e2"], "Bring forward")

        model.addText(placeholder: "New text")
        let created = try XCTUnwrap(model.typingId, "A new text box starts typing")
        let box = try XCTUnwrap(element(model, created))
        XCTAssertEqual([box.x, box.y, box.w, box.h], [160, 160, 800, 160])
        model.deleteSelected()
        XCTAssertNil(element(model, created))
        XCTAssertFalse(model.changeFailed)
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.header.edit-save-button
    @MainActor
    func testUnchangedDeckIsNotSavedAndTheLastSlideCannotBeDeleted() async {
        let client = FakeDeckCommitClient()
        client.result = .failure(.VersionConflict(currentVersion: 9))
        let model = SlidesDeckEditModel(client: client, buildContent: { _, _, _ in "stored" })
        model.begin(embedId: "deck-1", scope: scope, markup: markup, content: [:], version: 2)
        model.deleteSlide()
        XCTAssertTrue(model.changeFailed, "The core refuses deleting the last slide")
        XCTAssertEqual(model.view?.slides.count, 1)
        model.startTyping("e1")
        model.typingChanged(elementId: "e1", html: "Hello <b>bold</b> and <i>italic</i>")
        await model.save()
        XCTAssertTrue(client.commits.isEmpty, "Typing the same text changes nothing, so nothing is saved")
        XCTAssertFalse(model.isEditing)

        model.begin(embedId: "deck-1", scope: scope, markup: markup, content: [:], version: 2)
        model.addSlide()
        await model.save()
        XCTAssertEqual(model.saveState, .failed)
        XCTAssertTrue(model.isEditing, "A rejected save keeps the editor and its edits")
        XCTAssertEqual(model.view?.slides.count, 2)
    }

    // contract-test: supporting surface=gui.apple assertions=embed-user-edits.edit.next-version
    func testDragBoxMovesInsideTheCanvasAndResizeKeepsTheMinimumBox() {
        let start = DeckCanvasBox(x: 100, y: 100, w: 400, h: 200)
        let canvas = (width: 1920, height: 1080)
        XCTAssertEqual(DeckDragHandle.move.box(from: start, dx: 50, dy: -20, canvas: canvas),
                       DeckCanvasBox(x: 150, y: 80, w: 400, h: 200))
        XCTAssertEqual(DeckDragHandle.move.box(from: start, dx: 5000, dy: 5000, canvas: canvas),
                       DeckCanvasBox(x: 1520, y: 880, w: 400, h: 200), "A move stays inside the canvas")
        XCTAssertEqual(DeckDragHandle.se.box(from: start, dx: 100, dy: 50, canvas: canvas),
                       DeckCanvasBox(x: 100, y: 100, w: 500, h: 250))
        XCTAssertEqual(DeckDragHandle.nw.box(from: start, dx: 1000, dy: 1000, canvas: canvas),
                       DeckCanvasBox(x: 480, y: 280, w: 20, h: 20), "A resize keeps MIN_BOX")
        XCTAssertEqual(DeckDragHandle.w.box(from: start, dx: -500, dy: 0, canvas: canvas),
                       DeckCanvasBox(x: 0, y: 100, w: 500, h: 200), "The left edge stops at the canvas")
    }
}
