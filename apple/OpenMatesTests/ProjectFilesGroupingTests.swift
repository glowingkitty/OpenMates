import XCTest
@testable import OpenMates

/// Mirrors frontend/packages/ui/src/message_parsing/__tests__/projectFilesGrouping.test.ts.
final class ProjectFilesGroupingTests: XCTestCase {
    private func file(_ n: Int, change: String? = "new") -> MarkdownBlock {
        .embedGroup([MarkdownEmbedReference(value: "e\(n)", isRef: false, isLargePreview: false, type: "code",
            projectPath: "src/f\(n).ts", projectChange: change)])
    }

    private func message(_ count: Int) -> [MarkdownBlock] {
        [.paragraph("Here")] + (0..<count).map { file($0) } + [.paragraph("Done")]
    }

    private func folders(_ items: [ProjectFilesPresentationItem]) -> [ProjectFilesFolder] {
        items.compactMap { if case .folder(let folder) = $0 { return folder } else { return nil } }
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.folder-card
    func testThresholdIsFiveStrictlyGreater() {
        XCTAssertEqual(ProjectFilesGrouping.threshold, 5)
        XCTAssertFalse(ProjectFilesGrouping.shouldGroup(5))
        XCTAssertTrue(ProjectFilesGrouping.shouldGroup(6))
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.folder-card
    func testFiveFilesStayNormalCards() {
        let items = ProjectFilesGrouping.present(message(5))
        XCTAssertTrue(folders(items).isEmpty)
        XCTAssertEqual(items.count, 7)
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.folder-card
    func testSixFilesGroupAtFirstPositionInOrder() {
        let items = ProjectFilesGrouping.present(message(7))
        XCTAssertEqual(items.count, 3)
        guard case .folder(let folder) = items[1] else { return XCTFail("folder expected at the first file position") }
        XCTAssertEqual(folder.files.map(\.path), (0..<7).map { "src/f\($0).ts" })
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.folder-card
    func testOrdinaryCodeEmbedsAreIgnored() {
        let plain = (0..<8).map { MarkdownBlock.embedGroup([MarkdownEmbedReference(
            value: "c\($0)", isRef: false, isLargePreview: false, type: "code")]) }
        XCTAssertTrue(folders(ProjectFilesGrouping.present(plain)).isEmpty)
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.folder-card
    func testNewAndChangedMarkers() {
        var blocks = message(5)
        blocks.insert(file(9, change: "changed"), at: 1)
        let folder = folders(ProjectFilesGrouping.present(blocks))[0]
        XCTAssertFalse(folder.files[0].isNew)
        XCTAssertTrue(folder.files[1].isNew)
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.folder-card
    func testProcessingChildStaysLiveAndKeepsOrder() {
        let folder = folders(ProjectFilesGrouping.present(message(7)))[0]
        let parts = folder.partition { $0 == "e3" }
        XCTAssertEqual(parts.live.map(\.embedId), ["e3"])
        XCTAssertEqual(parts.done.map(\.embedId), ["e0", "e1", "e2", "e4", "e5", "e6"])
    }

    // contract-test: supporting surface=gui.apple assertions=projects.agentic.folder-card
    func testStableRenderDocumentKeepsProjectFieldsAndGroups() throws {
        let blocks = message(7).enumerated().map { index, block in
            ChatHistoryRenderBlock(messageId: "m1", index: index, markdownBlock: block, embedRefsById: [:])
        }
        XCTAssertEqual(blocks[1].embedReferences.first?.projectPath, "src/f0.ts")
        XCTAssertEqual(blocks[1].embedReferences.first?.projectChange, "new")
        let restored = try JSONDecoder().decode([ChatHistoryRenderBlock].self, from: JSONEncoder().encode(blocks))
        XCTAssertEqual(restored, blocks, "The stored render document round-trips the Project fields")
        let items = ProjectFilesGrouping.present(document: restored)
        XCTAssertEqual(items.count, 3)
        guard case .folder(let folder) = items[1] else { return XCTFail("folder expected at the first file position") }
        XCTAssertEqual(folder.files.map(\.embedId), (0..<7).map { "e\($0)" })
        XCTAssertEqual(ProjectFilesGrouping.present(document: Array(restored.prefix(6))).count, 6,
                       "Five files stay normal cards")
    }
}
