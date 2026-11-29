// Tests of `DocsEmbedEditModel` (Features/Embeds/Views/DocsEmbedEditor.swift):
// the edited page HTML is cleaned and saved as the next version through a fake
// `EmbedVersionsCoreClient`; unchanged text only leaves edit mode; a conflict keeps
// the editor open. The core's HTML cleaning and content building are covered by the
// crate tests (stubbed here).
import Foundation
import XCTest
@testable import OpenMates

@MainActor
private final class FakeDocsCommitClient: EmbedVersionsCoreClient {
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

final class DocsEmbedEditModelTests: XCTestCase {
    private let scope = EmbedScopeRecord.project(projectId: "project-1", teamId: nil)

    @MainActor
    private func makeModel(_ client: FakeDocsCommitClient) -> DocsEmbedEditModel {
        DocsEmbedEditModel(client: client,
                           clean: { $0.replacingOccurrences(of: " style=\"x\"", with: "") },
                           buildContent: { _, html, version in "built:\(html):\(version)" })
    }

    private func outcome(_ version: Int64) -> EmbedRevisionOutcomeRecord {
        EmbedRevisionOutcomeRecord(embedId: "doc-1", operationId: "op", version: version, baseVersion: version - 1,
                                   action: .edit, restoredFrom: nil, surface: .project, idempotent: false,
                                   cacheSynchronized: true, event: .written)
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.edit.next-version
    @MainActor
    func testEditedPageIsCleanedAndSavedAsTheNextVersion() async {
        let client = FakeDocsCommitClient()
        client.result = .success(outcome(4))
        let model = makeModel(client)
        model.begin(embedId: "doc-1", html: "<p style=\"x\">Hi</p>", content: ["html": "<p>Hi</p>"], version: 3)
        XCTAssertEqual(model.initialHtml, "<p>Hi</p>", "The page loads the cleaned HTML")
        await model.save(embedId: "doc-1", scope: scope, pageHtml: "<h1 style=\"x\">Plan</h1><p>Hi</p>")
        XCTAssertEqual(client.commits.map(\.baseVersion), [3])
        XCTAssertEqual(client.commits.first?.content, "built:<h1>Plan</h1><p>Hi</p>:4")
        XCTAssertFalse(model.isEditing)
        XCTAssertEqual(model.savedHtml(for: "doc-1"), "<h1>Plan</h1><p>Hi</p>")
        XCTAssertNil(model.savedHtml(for: "doc-2"))
    }

    // contract-test: direct surface=gui.apple assertions=embed-user-edits.header.edit-save-button
    @MainActor
    func testUnchangedTextLeavesEditModeAndConflictKeepsTheEditor() async {
        let client = FakeDocsCommitClient()
        client.result = .failure(.VersionConflict(currentVersion: 9))
        let model = makeModel(client)
        model.begin(embedId: "doc-1", html: "<p>Hi</p>", content: [:], version: 3)
        await model.save(embedId: "doc-1", scope: scope, pageHtml: "<p style=\"x\">Hi</p>")
        XCTAssertTrue(client.commits.isEmpty, "Unchanged text is not saved")
        XCTAssertFalse(model.isEditing)
        model.begin(embedId: "doc-1", html: "<p>Hi</p>", content: [:], version: 3)
        await model.save(embedId: "doc-1", scope: scope, pageHtml: "<p>Hello</p>")
        XCTAssertEqual(model.failure, .conflict)
        XCTAssertEqual(model.failure?.message, AppStrings.embedEditConflict)
        XCTAssertTrue(model.isEditing, "A rejected save keeps the editor open")
        XCTAssertFalse(DocsEmbedEditModel.canEdit(availability: .available(scope), finished: true, isRemotePreview: false,
                                                 hasPII: true, viewingHistory: false))
        XCTAssertTrue(DocsEmbedEditModel.canEdit(availability: .available(scope), finished: true, isRemotePreview: false,
                                                hasPII: false, viewingHistory: false))
    }
}
