// EmbedContentPreviewShell — the result-card frame of content embed previews.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/UnifiedEmbedPreview.svelte
//          (usesResultShell: EmbedPreviewCorner + .content-result-layout)
//          frontend/packages/ui/src/components/embeds/BasicInfosBar.svelte
//          (presentation="content": .result-identity-header)
//          frontend/packages/public-site/src/components/results/EmbedPreviewCorner.svelte
// CSS:     .result-identity-header { min-height: 52px; padding: spacing-3 spacing-3 spacing-3 54px }
//          .result-identity-title { font-size-small; 700 } .result-identity-status { font-size-xs }
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/shared-embed-fullscreen/specification.yml
// Assertions: shared-embed-fullscreen.content

import SwiftUI

/// How a content preview names its embed (web result cards).
enum EmbedContentPreviewIdentity {
    /// Documents, code, sheets, mail: title and status in a header next to the
    /// corner tile, the content below it.
    case header
    /// Websites, news, videos, events, designs: media first, the source line
    /// and a bold two-line title under it.
    case caption(sourceFirst: Bool)
    /// Images: the media alone.
    case none

    static func of(_ type: EmbedType?) -> EmbedContentPreviewIdentity {
        switch type {
        case .webWebsite, .videosVideo, .designDocument: return .caption(sourceFirst: true)
        case .eventsEvent: return .caption(sourceFirst: false)
        case .image, .imagesImageResult: return .none
        default: return .header
        }
    }
}

/// Content embed preview: the colored corner tile at the top-left and the
/// type's identity layout, replacing the execution footer of skill cards.
struct EmbedContentPreviewShell<Content: View>: View {
    let appId: String
    let identity: EmbedContentPreviewIdentity
    let title: String
    let subtitle: String?
    let faviconURL: String?
    @ViewBuilder let content: () -> Content

    var body: some View {
        // The card fixes the height: identity rows keep their size and the
        // content takes what is left, so tall content never pushes the
        // title, tile or caption outside the card (web flex column).
        GeometryReader { card in
            ZStack(alignment: .topLeading) {
                VStack(alignment: .leading, spacing: 0) {
                    if case .header = identity {
                        header.fixedSize(horizontal: false, vertical: true).layoutPriority(1)
                    }
                    content()
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                        .padding(.horizontal, mediaInset)
                        .clipped()
                    if case .caption(let sourceFirst) = identity {
                        caption(sourceFirst: sourceFirst)
                            .fixedSize(horizontal: false, vertical: true).layoutPriority(1)
                    }
                }
                .frame(width: card.size.width, height: card.size.height, alignment: .top)
                EmbedPreviewCorner(appId: appId, icon: AppIconView.iconName(forAppId: appId))
                    .accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("embed-result-preview")
    }

    /// Web result media sits between the corner tile and an equal right margin.
    private var mediaInset: CGFloat {
        if case .caption = identity { return EmbedPreviewCorner.defaultSize + .spacing2 }
        return 0
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: .spacing1) {
            titleText(font: .omSmall, lines: 1)
            if let subtitle, !subtitle.isEmpty { subtitleText(subtitle) }
        }
        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
        .padding(.vertical, .spacing3)
        // 54px = the 44px corner tile plus spacing-5.
        .padding(.leading, EmbedPreviewCorner.defaultSize + .spacing5)
        .padding(.trailing, .spacing3)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("embed-result-identity")
    }

    private func caption(sourceFirst: Bool) -> some View {
        VStack(alignment: .leading, spacing: .spacing1) {
            if sourceFirst { source }
            titleText(font: .omP, lines: 2)
            if !sourceFirst { source }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .spacing8)
        .padding(.vertical, .spacing4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("embed-result-identity")
    }

    @ViewBuilder
    private var source: some View {
        if let subtitle, !subtitle.isEmpty {
            HStack(spacing: .spacing2) {
                if let faviconURL, let url = URL(string: faviconURL) {
                    AsyncImage(url: url) { image in image.resizable().scaledToFit() } placeholder: { Color.clear }
                        .frame(width: 18, height: 18)
                        .accessibilityHidden(true)
                }
                subtitleText(subtitle)
            }
        }
    }

    private func titleText(font: Font, lines: Int) -> some View {
        Text(title)
            .font(font.weight(.bold))
            .foregroundStyle(Color.fontPrimary)
            .lineLimit(lines)
            .truncationMode(.tail)
            .accessibilityIdentifier("embed-basic-info-title")
    }

    private func subtitleText(_ text: String) -> some View {
        Text(text)
            .font(.omXs)
            .foregroundStyle(Color.fontSecondary)
            .lineLimit(1)
            .truncationMode(.tail)
            .accessibilityIdentifier("embed-basic-info-status")
    }
}
