// Edit state of a stored sheet embed in its fullscreen, each change saved as
// the embed's next version (web SheetEmbedFullscreen edit mode, non-live path).
// The header Edit button turns edit mode on; the regular fullscreen sheet then
// opens a tapped cell's raw text (formula or value) in an input in place
// (Renderers/SheetFullscreenEditing.swift); Return or leaving the cell commits it. While
// editing the button is the check mark that waits for queued saves and leaves
// edit mode. The Rust core rewrites the markdown table (`sheetTableSetCell`) and
// builds the stored content (`sheetEmbedEditContent`); the commit is
// version-checked and encrypted by the core (`EmbedVersionsCoreClient.commitEdit`).
// A moved head shows `embed_user_edits.edit_conflict`, other failures
// `embed_user_edits.edit_failed`, and the table falls back to the last saved one.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/sheets/SheetEmbedFullscreen.svelte
//          (editMode, canEdit, startCellEdit, commitCellEdit, persistEdit, saveRevision)
//          frontend/packages/ui/src/components/embeds/sheets/sheetEmbedContent.ts (setMarkdownTableCell)
// CSS:     SheetEmbedFullscreen.svelte <style>: .spreadsheet td, .row-num, .sheet-cell-editable,
//          .sheet-cell-editing, .sheet-cell-input, .sheet-cell-formula, .sheet-edit-status
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/embed-user-edits/specification.yml
// Assertions: embed-user-edits.edit.next-version, embed-user-edits.header.edit-save-button

import Combine
import Foundation
import SwiftUI

/// Rewrites one data cell of a markdown table (the core's `sheetTableSetCell`).
typealias SheetTableCellSetter = (_ table: String, _ row: Int, _ col: Int, _ value: String) throws -> String
/// Stored TOON content of a cell edit (the core's `sheetEmbedEditContent`).
typealias SheetEmbedContentBuilder = (_ currentJson: String, _ row: Int, _ col: Int, _ value: String,
                                      _ version: Int64) throws -> String

struct SheetCellAddress: Equatable, Hashable {
    let row: Int
    let col: Int
}

@MainActor
final class SheetEmbedEditModel: ObservableObject {
    @Published private(set) var isEditing = false
    @Published private(set) var active: SheetCellAddress?
    @Published private(set) var pendingSaves = 0
    @Published private(set) var failure: CodeEmbedEditModel.Failure?
    /// The edited table shown while editing and after saving; nil until the first edit.
    @Published private(set) var table: String?
    /// The open input's live text (not published: typing must not rebuild the grid).
    var draft = ""

    /// The embed the edited table belongs to.
    private(set) var embedId: String?
    private(set) var savedVersion: Int64?
    private var savedTable: String?
    private var savedContent: [String: Any] = [:]
    private var saveChain: Task<Void, Never>?
    private let client: EmbedVersionsCoreClient?
    private let setCell: SheetTableCellSetter
    private let buildContent: SheetEmbedContentBuilder

    init(client: EmbedVersionsCoreClient?,
         setCell: @escaping SheetTableCellSetter = { table, row, col, value in
             try sheetTableSetCell(table: table, dataRow: UInt32(row), col: UInt32(col), value: value)
         },
         buildContent: @escaping SheetEmbedContentBuilder = { current, row, col, value, version in
             try sheetEmbedEditContent(currentContent: current, dataRow: UInt32(row), col: UInt32(col),
                                       value: value, versionNumber: version)
         }) {
        self.client = client
        self.setCell = setCell
        self.buildContent = buildContent
    }

    /// Web `canEdit`: saved in its chat or Project (availability), finished, not a remote
    /// preview, no PII masking, not viewing an older version.
    static func canEdit(availability: EmbedEditAvailability, finished: Bool, isRemotePreview: Bool,
                        hasPII: Bool, viewingHistory: Bool) -> Bool {
        guard case .available = availability else { return false }
        return finished && !isRemotePreview && !hasPII && !viewingHistory
    }

    var isSaving: Bool { pendingSaves > 0 }

    /// The saved edited table of `embedId`, shown after leaving edit mode until the embed reloads.
    func savedTable(for id: String) -> String? { embedId == id ? table : nil }

    /// Starts edit mode on the stored table and content of `version`.
    func begin(embedId id: String, table current: String, content: [String: Any], version: Int64) {
        if embedId != id || savedTable == nil || (savedVersion ?? 0) < version {
            embedId = id
            savedTable = current
            savedContent = content
            savedVersion = version
            table = current
        }
        active = nil
        failure = nil
        isEditing = true
    }

    func startCell(_ address: SheetCellAddress, raw: String) {
        guard isEditing else { return }
        active = address
        draft = raw
    }

    func cancelCell() { active = nil }

    /// Commits the open cell: shows the new table at once and queues its save as the next version.
    func commitCell(embedId: String, scope: EmbedScopeRecord, raw: String) {
        guard let address = active else { return }
        active = nil
        guard draft != raw, let current = table else { return }
        let value = draft
        let next: String
        do {
            next = try setCell(current, address.row, address.col, value)
        } catch {
            failure = .failed
            NativeDiagnostics.warning("sheet_embed_cell_rejected class=\(EmbedEditFailure.classify(error).code)",
                                      category: "core_bridge")
            return
        }
        table = next
        failure = nil
        pendingSaves += 1
        let previous = saveChain
        saveChain = Task { [weak self] in
            await previous?.value
            await self?.persist(embedId: embedId, scope: scope, address: address, value: value, table: next)
        }
    }

    /// The check mark: commits the open cell, waits for queued saves, leaves edit mode.
    func finish(embedId: String, scope: EmbedScopeRecord, raw: String?) async {
        if let raw { commitCell(embedId: embedId, scope: scope, raw: raw) }
        await saveChain?.value
        isEditing = false
        active = nil
    }

    private func persist(embedId: String, scope: EmbedScopeRecord, address: SheetCellAddress,
                         value: String, table next: String) async {
        defer { pendingSaves -= 1 }
        guard let client, let base = savedVersion else { failure = .failed; table = savedTable; return }
        do {
            let json = try JSONSerialization.data(withJSONObject: savedContent)
            let content = try buildContent(String(decoding: json, as: UTF8.self), address.row, address.col,
                                           value, base + 1)
            let outcome = try await client.commitEdit(embedId: embedId, scope: scope, baseVersion: base,
                                                      content: content)
            savedVersion = outcome.version
            savedTable = next
            savedContent["table"] = next
            if savedContent["code"] is String { savedContent["code"] = next }
            savedContent["version_number"] = outcome.version
            NotificationCenter.default.post(name: .embedVersionHeadChanged, object: nil,
                                            userInfo: ["embedId": embedId])
        } catch {
            failure = EmbedEditFailure.classify(error) == .versionConflict ? .conflict : .failed
            NativeDiagnostics.warning("sheet_embed_edit_failed class=\(EmbedEditFailure.classify(error).code)",
                                      category: "core_bridge")
            table = savedTable
        }
    }
}

extension ParsedSheetTable {
    /// The stored markdown table of a sheet's content (`table`, else `code`), unparsed.
    static func rawTable(_ data: [String: AnyCodable]) -> String {
        (data["table"]?.value as? String) ?? (data["code"]?.value as? String) ?? ""
    }

    /// Raw text of one data cell, nil outside the table.
    func cell(_ address: SheetCellAddress) -> String? {
        guard rawRows.indices.contains(address.row), rawRows[address.row].indices.contains(address.col) else { return nil }
        return rawRows[address.row][address.col]
    }
}

/// The editable grid shown in place of the sheet while editing (web plain grid in edit mode).
