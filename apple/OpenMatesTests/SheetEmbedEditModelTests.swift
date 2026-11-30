// Tests of `SheetEmbedEditModel` (Features/Embeds/Views/SheetEmbedEditor.swift):
// a cell edit shows the new table at once and is saved as the next version
// through a fake `EmbedVersionsCoreClient`; queued edits chain their versions;
// a conflict restores the saved table. The core's table rewrite and content
// building are covered by the crate tests (stubbed here).
import Foundation
import XCTest
@testable import OpenMates

@MainActor
private final class FakeSheetCommitClient: EmbedVersionsCoreClient {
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

final class SheetEmbedEditModelTests: XCTestCase {
    private let scope = EmbedScopeRecord.chat(chatId: "chat-1", teamId: nil)
    private let table = "| Item | Cost |\n| --- | --- |\n| Tiles | 40 |"

    @MainActor
    private func makeModel(_ client: FakeSheetCommitClient) -> SheetEmbedEditModel {
        SheetEmbedEditModel(client: client,
                            setCell: { table, row, col, value in "\(table)|set:\(row),\(col)=\(value)" },
                            buildContent: { _, row, col, value, version in "built:\(row),\(col)=\(value):\(version)" })
    }

    private func outcome(_ version: Int64) -> EmbedRevisionOutcomeRecord {
        EmbedRevisionOutcomeRecord(embedId: "embed-1", operationId: "op", version: version, baseVersion: version - 1,
                                   action: .edit, restoredFrom: nil, surface: .chat, idempotent: false,
                                   cacheSynchronized: true, event: .written)
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.edit.next-version
    @MainActor
    func testCellEditShowsTheNewTableAndSavesTheNextVersion() async {
        let client = FakeSheetCommitClient()
        client.result = .success(outcome(3))
        let model = makeModel(client)
        model.begin(embedId: "embed-1", table: table, content: ["table": table, "version_number": 2], version: 2)
        model.startCell(SheetCellAddress(row: 0, col: 1), raw: "40")
        model.draft = "=20*2"
        model.commitCell(embedId: "embed-1", scope: scope, raw: "40")
        XCTAssertEqual(model.table, table + "|set:0,1==20*2", "The edited table shows before the save finishes")
        await model.finish(embedId: "embed-1", scope: scope, raw: nil)
        XCTAssertEqual(client.commits.map(\.baseVersion), [2])
        XCTAssertEqual(client.commits.first?.content, "built:0,1==20*2:3")
        XCTAssertEqual(model.savedVersion, 3)
        XCTAssertFalse(model.isEditing)
        XCTAssertEqual(model.savedTable(for: "embed-1"), table + "|set:0,1==20*2")
        XCTAssertNil(model.savedTable(for: "embed-2"))
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.edit.next-version
    @MainActor
    func testUnchangedCellIsNotSavedAndConflictRestoresTheSavedTable() async {
        let client = FakeSheetCommitClient()
        client.result = .failure(.VersionConflict(currentVersion: 5))
        let model = makeModel(client)
        model.begin(embedId: "embed-1", table: table, content: ["table": table], version: 2)
        model.startCell(SheetCellAddress(row: 0, col: 0), raw: "Tiles")
        model.commitCell(embedId: "embed-1", scope: scope, raw: "Tiles")
        XCTAssertTrue(client.commits.isEmpty, "An unchanged cell is not saved")
        model.startCell(SheetCellAddress(row: 0, col: 0), raw: "Tiles")
        model.draft = "Paint"
        await model.finish(embedId: "embed-1", scope: scope, raw: "Tiles")
        XCTAssertEqual(client.commits.count, 1)
        XCTAssertEqual(model.failure, .conflict)
        XCTAssertEqual(model.failure?.message, AppStrings.embedEditConflict)
        XCTAssertEqual(model.table, table, "A rejected save falls back to the saved table")
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.header.edit-save-button
    @MainActor
    func testSheetsAreEditableInChatsAndProjectsButNotInHistoryOrWithPII() {
        XCTAssertTrue(SheetEmbedEditModel.canEdit(availability: .available(scope), finished: true, isRemotePreview: false, hasPII: false, viewingHistory: false))
        XCTAssertTrue(SheetEmbedEditModel.canEdit(availability: .available(.project(projectId: "p", teamId: nil)), finished: true, isRemotePreview: false, hasPII: false, viewingHistory: false))
        XCTAssertFalse(SheetEmbedEditModel.canEdit(availability: .unavailable(.readOnly), finished: true, isRemotePreview: false, hasPII: false, viewingHistory: false))
        XCTAssertFalse(SheetEmbedEditModel.canEdit(availability: .available(scope), finished: true, isRemotePreview: false, hasPII: true, viewingHistory: false))
        XCTAssertFalse(SheetEmbedEditModel.canEdit(availability: .available(scope), finished: true, isRemotePreview: false, hasPII: false, viewingHistory: true))
        XCTAssertEqual(SheetCellAddress.columnLetter(0), "A")
        XCTAssertEqual(SheetCellAddress.columnLetter(27), "AB")
    }

    // contract-test: supporting surface=gui.apple assertions=embed-user-edits.edit.next-version
    func testFormulaCellsShowTheCoreEvaluatedValueAndEditTheFormula() {
        let table = ParsedSheetTable(data: ["table": AnyCodable("""
        | Item | Value |
        |---|---|
        | Material | 12 |
        | Labour | 120 |
        | Total | =B1+B2 |
        """)])
        XCTAssertEqual(table.rows[2][1], "132", "The cell shows the value, like web")
        XCTAssertEqual(table.rawRows[2][1], "=B1+B2", "The typed formula is kept for the input")
        XCTAssertTrue(table.isFormula(2, 1))
        XCTAssertFalse(table.isFormula(0, 1))
        XCTAssertEqual(table.cell(SheetCellAddress(row: 2, col: 1)), "=B1+B2", "Editing opens the formula")
    }
}
