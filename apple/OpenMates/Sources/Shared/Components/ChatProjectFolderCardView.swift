// Chat folder card for the Project files an assistant message wrote (more than
// five code embeds with a project path). Finished files are tree rows; a file
// still processing keeps its normal live code card below the tree.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/projects/ChatProjectFolderCard.svelte
// Types:   frontend/packages/ui/src/components/embeds/projects/chatProjectFolderCardTypes.ts
// ────────────────────────────────────────────────────────────────────

import SwiftUI

struct ChatProjectFolderCardView: View {
    let folder: ProjectFilesFolder
    let embedLookup: [String: EmbedRecord]
    let allEmbedRecords: [String: EmbedRecord]
    let onEmbedTap: ((EmbedRecord) -> Void)?

    private func record(_ id: String) -> EmbedRecord? { embedLookup[id] ?? allEmbedRecords[id] }

    var body: some View {
        let parts = folder.partition { record($0)?.status == .processing }
        VStack(alignment: .leading, spacing: .spacing3) {
            if !parts.done.isEmpty {
                ProjectFolderPreviewCard(
                    name: AppStrings.projectFolderCardFiles(count: parts.done.count),
                    subtitle: ProjectFolderPreviewPolicy.fileCount(parts.done.count),
                    rows: parts.done.map {
                        ProjectFolderPreviewRow(name: $0.path, isFolder: false, detail: nil,
                            state: $0.isNew ? AppStrings.projectFolderCardStateNew : AppStrings.projectFolderCardStateChanged)
                    },
                    chatMode: ProjectFolderPreviewChatMode(
                        cardIdentifier: ProjectFilesGrouping.cardIdentifier,
                        rowIdentifier: ProjectFilesGrouping.fileIdentifier,
                        stateIdentifier: ProjectFilesGrouping.fileStateIdentifier,
                        onRowTap: { open(parts.done[$0]) },
                        onCardTap: { if let first = parts.done.first { open(first) } }))
            }
            ForEach(parts.live, id: \.embedId) { file in
                if let embed = record(file.embedId) {
                    ForEach(EmbedGrouper.groupForInlineDisplay([embed])) { group in
                        GroupedEmbedView(group: group, allEmbedRecords: allEmbedRecords) { onEmbedTap?($0) }
                            .accessibilityIdentifier(ProjectFilesGrouping.liveIdentifier)
                    }
                }
            }
        }
    }

    private func open(_ file: ProjectFileRef) {
        if let embed = record(file.embedId) { onEmbedTap?(embed) }
    }
}
