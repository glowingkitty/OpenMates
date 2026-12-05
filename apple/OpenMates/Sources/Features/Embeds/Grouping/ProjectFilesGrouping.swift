// Pure presentation rule for Project-file code embeds in one assistant message:
// more than five collapse into one folder card at the first file's position.
//
// ─── Web source ─────────────────────────────────────────────────────
// TS:      frontend/packages/ui/src/message_parsing/projectFilesGrouping.ts
// Svelte:  frontend/packages/ui/src/components/embeds/projects/ChatProjectFolderCard.svelte
//          frontend/packages/ui/src/message_parsing/enter_message/extensions/embed_renderers/ProjectFilesGroupRenderer.ts
// ────────────────────────────────────────────────────────────────────

import Foundation

/// One Project file referenced by a code embed fence (`project_path`, `project_change`).
struct ProjectFileRef: Equatable {
    let embedId: String
    let path: String
    /// "new" or "changed"; diff fences are always changed, a missing value counts as new.
    let change: String?

    var isNew: Bool { change != "changed" }
}

/// The folder card replacing the Project-file refs of one message.
struct ProjectFilesFolder: Equatable {
    let files: [ProjectFileRef]

    /// Splits entries into finished children (tree rows) and processing children
    /// (normal live code cards below the tree); order is kept in both.
    func partition(isProcessing: (String) -> Bool) -> (done: [ProjectFileRef], live: [ProjectFileRef]) {
        (files.filter { !isProcessing($0.embedId) }, files.filter { isProcessing($0.embedId) })
    }
}

enum ProjectFilesPresentationItem {
    case block(MarkdownBlock)
    case folder(ProjectFilesFolder)
}

/// Render-document counterpart of `ProjectFilesPresentationItem` (stable history).
enum ProjectFilesDocumentItem {
    case block(ChatHistoryRenderBlock)
    case folder(ProjectFilesFolder)
}

enum ProjectFilesGrouping {
    static let threshold = 5
    static let groupType = "project-files-group"
    static let cardIdentifier = "chat-project-folder-card"
    static let fileIdentifier = "chat-project-folder-card-file"
    static let fileStateIdentifier = "chat-project-folder-card-file-state"
    static let liveIdentifier = "chat-project-folder-card-live"

    /// Group only when the message has more than `threshold` Project files.
    static func shouldGroup(_ count: Int) -> Bool { count > threshold }

    static func projectFile(_ reference: MarkdownEmbedReference) -> ProjectFileRef? {
        guard reference.type == "code", let path = reference.projectPath, !path.isEmpty else { return nil }
        return ProjectFileRef(embedId: reference.value, path: path, change: reference.projectChange)
    }

    /// Replaces all Project-file refs by one folder at the first ref's position.
    /// Returns the blocks unchanged (as `.block`) when the count is at most the threshold.
    static func present(_ blocks: [MarkdownBlock]) -> [ProjectFilesPresentationItem] {
        var files: [ProjectFileRef] = []
        for case .embedGroup(let references) in blocks {
            files.append(contentsOf: references.compactMap(projectFile))
        }
        guard shouldGroup(files.count) else { return blocks.map { .block($0) } }
        var result: [ProjectFilesPresentationItem] = []
        var placed = false
        for block in blocks {
            guard case .embedGroup(let references) = block else {
                result.append(.block(block))
                continue
            }
            let rest = references.filter { projectFile($0) == nil }
            if rest.count != references.count, !placed {
                placed = true
                result.append(.folder(ProjectFilesFolder(files: files)))
            }
            if !rest.isEmpty { result.append(.block(.embedGroup(rest))) }
        }
        return result
    }

    /// Same rule over a stable render document; computed once per document.
    static func present(document blocks: [ChatHistoryRenderBlock]) -> [ProjectFilesDocumentItem] {
        let files = blocks.filter { $0.kind == .embedGroup }
            .flatMap { $0.embedReferences.compactMap { projectFile($0.markdownReference) } }
        guard shouldGroup(files.count) else { return blocks.map { .block($0) } }
        var result: [ProjectFilesDocumentItem] = []
        var placed = false
        for block in blocks {
            guard block.kind == .embedGroup else {
                result.append(.block(block))
                continue
            }
            let rest = block.embedReferences.filter { projectFile($0.markdownReference) == nil }
            if rest.count != block.embedReferences.count, !placed {
                placed = true
                result.append(.folder(ProjectFilesFolder(files: files)))
            }
            if !rest.isEmpty { result.append(.block(block.replacingEmbedReferences(rest))) }
        }
        return result
    }
}
