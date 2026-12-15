// Shared Project folder tile: the Projects panel (stored folders, hosted paths,
// connected directories) and the chat folder card for Project files written in
// one assistant reply. Extracted from ProjectsWorkspaceView.swift unchanged;
// chat mode only adds tappable rows, a new/changed marker and full listing.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/projects/ChatProjectFolderCard.svelte
//          frontend/packages/ui/src/components/ProjectsPage.svelte (.folder-card-contents)
//          frontend/packages/ui/src/components/embeds/UnifiedEmbedPreview.svelte
//          frontend/packages/ui/src/components/embeds/BasicInfosBar.svelte
// Tokens:  SpacingTokens.generated.swift, ColorTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI

// Folder presentation shared by stored folders, hosted paths and connected
// directories. Web: ProjectsPage.svelte .folder-card-contents plus
// UnifiedEmbedPreview.svelte desktop-layout and BasicInfosBar.svelte.
// Rendered reference: .runtime/web-workspace-deployed-visual/projects-files-wide.png.
// Specification: specifications/features/projects/specification.yml
// Assertions: projects.files.connected-embed-previews, projects.surface.semantic-parity
struct ProjectFolderPreviewRow {
    let name: String
    let isFolder: Bool
    let detail: String?
    /// Optional new/changed marker (chat folder card); nil in the Projects panel.
    var state: String? = nil
}

/// Chat-card variant of the tile: every file is listed (scrolling inside the
/// fixed card), rows are tappable and carry their own accessibility ids.
struct ProjectFolderPreviewChatMode {
    let cardIdentifier: String
    let rowIdentifier: String
    let stateIdentifier: String
    let onRowTap: (Int) -> Void
    let onCardTap: () -> Void
}

enum ProjectFolderPreviewPolicy {
    // Exact regular UnifiedEmbedPreview desktop dimensions, including on phones.
    static let width: CGFloat = 300
    static let height: CGFloat = 200
    static let cornerRadius: CGFloat = 30
    static let visibleRowLimit = 3

    static func fileCount(_ count: Int) -> String {
        "\(count) \(count == 1 ? "file" : "files")"
    }

    static func remoteStatus(_ entry: ProjectRemoteEntry) -> String {
        guard let files = entry.childFileCount else { return "Contents unavailable" }
        let prefix = entry.childSummaryTruncated ? "At least " : ""
        let folders = entry.childFolderCount ?? 0
        let size = entry.childFileSizeBytes.map {
            " · \(entry.childSummaryTruncated ? "at least " : "")\(fileSize($0)) in files"
        } ?? ""
        return prefix + fileCount(files) + (folders > 0 ? ", \(folders) \(folders == 1 ? "folder" : "folders")" : "") + size
    }

    static func fileSize(_ bytes: Int) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return String(format: "%.1f KiB", locale: Locale(identifier: "en_US_POSIX"), Double(bytes) / 1024) }
        return String(format: "%.1f MiB", locale: Locale(identifier: "en_US_POSIX"), Double(bytes) / (1024 * 1024))
    }

    static func remoteMoreText(_ entry: ProjectRemoteEntry) -> String? {
        if entry.childSummaryTruncated { return "More files & folders" }
        let count = (entry.childFileCount ?? 0) + (entry.childFolderCount ?? 0) - entry.children.count
        return count > 0 ? "+ \(count) more files & folders" : nil
    }

    static func remoteEmptyText(_ entry: ProjectRemoteEntry) -> String {
        if entry.childSummaryTruncated { return "Preview limited" }
        if entry.childFileCount == 0 && entry.childFolderCount == 0 { return "Empty folder" }
        return "Open to view contents"
    }
}

struct ProjectFolderPreviewCard: View {
    let name: String
    let subtitle: String
    let rows: [ProjectFolderPreviewRow]
    var emptyText = "Empty folder"
    var moreText: String? = nil
    var chatMode: ProjectFolderPreviewChatMode? = nil

    private var listLimit: Int { chatMode == nil ? ProjectFolderPreviewPolicy.visibleRowLimit : rows.count }

    @ViewBuilder
    private func rowView(_ index: Int, _ row: ProjectFolderPreviewRow) -> some View {
        let content = HStack(spacing: .spacing2) {
            Icon(row.isFolder ? "files" : "code", size: 14.4)
            Text(row.name).lineLimit(1)
            Spacer(minLength: 0)
            if let detail = row.detail { Text(detail).font(.omMicro).lineLimit(1) }
            if let state = row.state {
                Text(state).font(.omMicro).lineLimit(1)
                    .accessibilityIdentifier(chatMode?.stateIdentifier ?? "project-folder-child-state")
            }
        }
        if let chatMode {
            Button { chatMode.onRowTap(index) } label: { content.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .accessibilityIdentifier(chatMode.rowIdentifier)
        } else {
            content.accessibilityIdentifier("project-folder-child")
        }
    }

    @ViewBuilder
    private var rowList: some View {
        VStack(alignment: .leading, spacing: .spacing2) {
            ForEach(Array(rows.prefix(listLimit).enumerated()), id: \.offset) { index, row in
                rowView(index, row)
            }
            if rows.isEmpty { Text(emptyText).accessibilityIdentifier("project-folder-empty-summary") }
            if let moreText {
                Text(moreText).fontWeight(.bold)
            } else if rows.count > listLimit {
                Text("+ \(rows.count - listLimit) more files & folders").fontWeight(.bold)
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Group {
                if chatMode != nil { ScrollView { rowList } } else { rowList }
            }
            .font(.omXs)
            .foregroundStyle(Color.fontSecondary)
            // .folder-card-contents is a grid within the details flex area:
            // its natural rows sit at the top with spacing-8/12 padding.
            .padding(.horizontal, .spacing12)
            .padding(.vertical, .spacing8)
            .padding(.horizontal, .spacing10)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            EmbedBasicInfoBar(appId: "files", appIconName: "files", skillIconName: "files",
                title: name, subtitle: subtitle, faviconURL: nil, showSkillIcon: false)
        }
        .frame(maxWidth: ProjectFolderPreviewPolicy.width)
        .frame(height: ProjectFolderPreviewPolicy.height)
        .background(Color.grey25)
        .clipShape(RoundedRectangle(cornerRadius: ProjectFolderPreviewPolicy.cornerRadius))
        .shadow(color: .black.opacity(0.16), radius: 12, x: 0, y: 8)
        .shadow(color: .black.opacity(0.1), radius: 3, x: 0, y: 2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(chatMode?.cardIdentifier ?? "project-folder-embed-preview")
        .modifier(ProjectFolderCardTap(onTap: chatMode?.onCardTap))
    }
}


/// Adds the card-body tap only in chat mode; the Projects panel tile stays untouched.
private struct ProjectFolderCardTap: ViewModifier {
    let onTap: (() -> Void)?

    func body(content: Content) -> some View {
        if let onTap {
            content.onTapGesture(perform: onTap) // ui-control-visibility: allow (the card sets its identifier just above)
        } else {
            content
        }
    }
}
