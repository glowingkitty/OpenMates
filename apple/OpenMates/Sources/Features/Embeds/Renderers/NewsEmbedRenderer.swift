// Native news article preview; the shared website detail retains source navigation.
// ─── Web source ─────────────────────────────────────────────────────
// Svelte: frontend/packages/ui/src/components/embeds/news/NewsEmbedPreview.svelte
//         frontend/packages/ui/src/components/embeds/news/NewsEmbedFullscreen.svelte
// Tokens: ColorTokens.generated.swift, SpacingTokens.generated.swift, TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.surface.semantic-parity

import SwiftUI

struct NewsEmbedRenderer: View {
    let data: [String: AnyCodable]?
    let mode: EmbedDisplayMode
    @State private var imageFailed = false
    @State private var imageLoaded = false

    private var description: String? {
        EmbedFieldReader.strippedHTML(EmbedFieldReader.string(data ?? [:], keys: ["description", "snippet", "summary"]))
    }
    private var imageURL: URL? {
        guard !imageFailed else { return nil }
        return EmbedFieldReader.proxiedImageURL(EmbedFieldReader.string(data ?? [:], keys: [
            "thumbnail_original", "thumbnail.original", "thumbnail_url", "preview_image_url", "image", "image_url", "og_image"
        ]), maxWidth: 520).flatMap(URL.init(string:))
    }

    var body: some View {
        if mode == .fullscreen {
            WebsiteEmbedRenderer(data: data, mode: mode)
        } else {
            // ResultEmbedCard compact (<=400pt): media alone; the description
            // only fills the media area when there is no image.
            Group {
                if let imageURL {
                    Color.clear
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .overlay {
                            CachedRemoteImage(url: imageURL, onFailure: {
                                imageLoaded = false
                                imageFailed = true
                            }, onSuccess: { imageLoaded = true }) { image in
                                image.resizable().aspectRatio(contentMode: .fill)
                            } placeholder: { Color.grey20 }
                        }
                        .clipped()
                    .contentShape(Rectangle())
                    // Publish the clipped viewport, not the aspect-fill
                    // image's larger underlying accessibility bounds.
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(EmbedFieldReader.string(data ?? [:], keys: ["title"]) ?? AppStrings.search)
                    .accessibilityIdentifier("news-preview-image")
                    .accessibilityValue(imageLoaded ? "loaded" : "loading")
                } else if let description {
                    Text(description).font(.omXs).foregroundStyle(Color.fontSecondary).lineLimit(3)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .padding(.top, .spacing2)
                        .accessibilityIdentifier("news-preview-description")
                }
            }
            .task(id: data?["url"]?.value as? String) { imageLoaded = false; imageFailed = false }
        }
    }
}
