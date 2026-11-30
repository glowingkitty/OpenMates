// WebsiteEmbedRenderer — native counterpart for website embeds.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/web/WebsiteEmbedPreview.svelte
//          frontend/packages/ui/src/components/embeds/web/WebsiteEmbedFullscreen.svelte
//          frontend/packages/ui/src/components/embeds/UnifiedEmbedPreview.svelte
//          frontend/packages/ui/src/components/embeds/BasicInfosBar.svelte
//          frontend/packages/ui/src/components/embeds/ResultEmbedFullscreen.svelte (article order)
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.surface.semantic-parity, chats.rendering.image-gestures
// Specification: specifications/features/shared-embed-fullscreen/specification.yml
// Assertions: shared-embed-fullscreen.article

import SwiftUI

struct WebsiteEmbedRenderer: View {
    let data: [String: AnyCodable]?
    let mode: EmbedDisplayMode
    @Environment(\.openURL) private var openURL
    @State private var containerWidth: CGFloat = 390
    @State private var previewImageFailed = false
    @State private var previewImageLoaded = false
    private var metrics: WebsiteFullscreenMetrics { .init(width: containerWidth) }

    private var title: String { firstString(keys: ["title", "site_name"]) ?? hostFrom(url) }
    private var url: String { data?["url"]?.value as? String ?? "" }
    private var description: String? { stripHTML(firstString(keys: ["description", "meta_description", "summary"])) }
    private var imageURL: String? {
        EmbedFieldReader.string(data ?? [:], keys: [
            "thumbnail_original", "thumbnail.original", "image", "image_url", "thumbnail_url", "meta_image", "og_image"
        ])
    }
    private var previewImageURL: URL? {
        guard !previewImageFailed else { return nil }
        return EmbedFieldReader.proxiedImageURL(imageURL, maxWidth: 520).flatMap(URL.init(string:))
    }
    private var snippets: [String] { snippetValues.compactMap(stripHTML) }

    var body: some View {
        switch mode {
        case .preview:
            // ResultEmbedCard compact (<=400pt): with media only the image shows
            // (`.has-media p { display: none }`); without it the description
            // takes the media area, clamped to three lines.
            Group {
                if let previewImageURL {
                    // The clear box takes the media area; the aspect-fill image
                    // is an overlay, so it can never widen the card's insets.
                    Color.clear
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .overlay {
                            CachedRemoteImage(url: previewImageURL, onFailure: {
                                previewImageLoaded = false
                                previewImageFailed = true
                            }, onSuccess: { previewImageLoaded = true }) { image in
                                image
                                    .resizable()
                                    .aspectRatio(contentMode: .fill)
                            } placeholder: { Color.grey20 }
                        }
                        .clipped()
                        .contentShape(Rectangle())
                        // One element with the clipped viewport's frame.
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(title)
                        .accessibilityIdentifier("website-preview-image")
                        .accessibilityValue(previewImageLoaded ? "loaded" : "loading")
                } else if let description {
                    Text(description)
                        .font(.omXs)
                        .foregroundStyle(Color.fontSecondary)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .padding(.top, .spacing2)
                        .accessibilityIdentifier("website-preview-description")
                } else {
                    Text(hostFrom(url))
                        .font(.omSmall)
                        .foregroundStyle(Color.grey70)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
            .task(id: imageURL) {
                previewImageLoaded = false
                previewImageFailed = false
            }

        case .fullscreen:
            VStack(alignment: .center, spacing: 0) {
                // ResultEmbedFullscreen `article`: large heading, image, source
                // action, then text. The compact bar fades its title in once
                // this heading scrolled under it.
                Text(title)
                    .font(.custom("Lexend Deca", size: metrics.articleHeadingSize).weight(.bold))
                    .lineSpacing(metrics.articleHeadingSize * 0.18)
                    .foregroundStyle(Color.fontPrimary)
                    .frame(maxWidth: 544, alignment: .leading)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.bottom, .spacing10)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("embed-article-heading")
                    .embedArticleHeading()

                if let fullscreenImageURL {
                    WebsiteRemoteImage(
                        primaryURLString: fullscreenImageURL,
                        fallbackURLString: proxyImage(imageURL, maxWidth: 520)
                    )
                    .frame(maxWidth: 511)
                    .frame(minHeight: metrics.imageMinHeight, maxHeight: metrics.imageMaxHeight)
                    .imageZoom()
                    .clipShape(RoundedRectangle(cornerRadius: metrics.imageRadius))
                    .accessibilityLabel(title)
                    .accessibilityIdentifier("website-fullscreen-image")
                    .padding(.bottom, .spacing10)
                }

                if URL(string: url) != nil, !url.isEmpty {
                    EmbedCompactCTAButton(cta: EmbedHeaderCTA(title: fullscreenHeaderButtonTitle,
                                                              accessibilityIdentifier: "embed-article-source-action") { openWebsite() })
                        .padding(.bottom, .spacing10)
                }

                if let description {
                    SourceQuoteHighlightedText(text: description, locationID: "website-description")
                        .font(.omP)
                        .fontWeight(.medium)
                        .foregroundStyle(Color.fontPrimary)
                        .lineSpacing(4)
                        .frame(maxWidth: 500, alignment: .leading)
                        .padding(.bottom, 32)

                }

                if !snippets.isEmpty {
                    VStack(alignment: .leading, spacing: .spacing8) {
                        VStack(alignment: .leading, spacing: .spacing1) {
                            Text(AppStrings.snippets)
                                .font(.custom("Lexend Deca", size: metrics.titleSize))
                                .fontWeight(.bold)
                                .foregroundStyle(Color.grey100)

                            Text(AppStrings.viaBraveSearch)
                                .font(.omP)
                                .fontWeight(.bold)
                                .foregroundStyle(Color.grey60)
                        }

                        VStack(spacing: .spacing6) {
                            ForEach(Array(snippets.enumerated()), id: \.offset) { index, snippet in
                                WebsiteSnippetCard(text: snippet, metrics: metrics, locationID: "website-snippet-\(index)")
                            }
                        }
                    }
                    .frame(maxWidth: 500, alignment: .leading)
                }
            }
            .padding(.horizontal, metrics.horizontalPadding)
            .padding(.top, metrics.topPadding)
            .padding(.bottom, metrics.bottomPadding)
            .frame(maxWidth: 600, alignment: .center)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { containerWidth = $0 }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("website-fullscreen-body")
        }
    }

    var fullscreenHeaderTitle: String {
        title
    }

    var fullscreenHeaderSubtitle: String? {
        guard let formatted = formattedDataDate else { return nil }
        return AppStrings.dataFrom(formatted)
    }

    var fullscreenHeaderFaviconURL: String? {
        proxiedFaviconURL
    }

    var fullscreenHeaderButtonTitle: String {
        AppStrings.openOnProvider(hostFrom(url))
    }

    func openWebsite() {
        guard let url = URL(string: url) else { return }
        openURL(url)
    }

    private var fullscreenImageURL: String? {
        proxyImage(imageURL, maxWidth: 1024)
    }

    private var proxiedFaviconURL: String? {
        if let favicon = firstString(keys: ["meta_url_favicon", "favicon_url", "favicon"]) {
            return proxyImage(favicon, maxWidth: 38)
        }
        return proxyFavicon(url)
    }

    private var snippetValues: [String] {
        if let values = data?["extra_snippets"]?.value as? [String] {
            return values
        }
        if let value = data?["extra_snippets"]?.value as? String {
            return value.split(separator: "|").map(String.init)
        }
        if let value = data?["snippet"]?.value as? String {
            return [value]
        }
        return []
    }

    private var formattedDataDate: String? {
        guard let raw = firstString(keys: ["page_age", "data_date", "date", "published_date"]) else { return nil }
        if let date = parseRelativeDate(raw) {
            let formatter = DateFormatter()
            formatter.dateFormat = "yyyy/MM/dd"
            return formatter.string(from: date)
        }
        return raw.replacingOccurrences(of: "-", with: "/")
    }

    private func hostFrom(_ urlString: String) -> String {
        guard let host = URL(string: urlString)?.host else { return urlString }
        let parts = host.replacingOccurrences(of: "www.", with: "").split(separator: ".")
        guard parts.count > 2 else { return parts.joined(separator: ".") }
        let lastTwo = parts.suffix(2).joined(separator: ".")
        let twoPartTLDs = ["co.uk", "com.au", "co.nz", "org.uk", "com.br", "co.jp", "co.kr", "co.in", "com.mx", "com.cn"]
        if twoPartTLDs.contains(lastTwo), parts.count >= 3 {
            return parts.suffix(3).joined(separator: ".")
        }
        return lastTwo
    }

    private func firstString(keys: [String]) -> String? {
        for key in keys {
            if let value = data?[key]?.value as? String, !value.isEmpty {
                return value
            }
            if key == "meta_url_favicon",
               let metaURL = data?["meta_url"]?.value as? [String: Any],
               let favicon = metaURL["favicon"] as? String,
               !favicon.isEmpty {
                return favicon
            }
        }
        return nil
    }

    private func stripHTML(_ text: String?) -> String? {
        guard let text, !text.isEmpty else { return nil }
        let withoutTags = text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        let decoded = withoutTags
            .replacingOccurrences(of: "\\\"", with: "\"")
            .replacingOccurrences(of: "\\'", with: "'")
            .replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&apos;", with: "'")
        let cleaned = decoded.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? nil : cleaned
    }

    private func proxyImage(_ rawURL: String?, maxWidth: Int) -> String? {
        EmbedFieldReader.proxiedImageURL(rawURL, maxWidth: maxWidth)
    }

    private func proxyFavicon(_ pageURL: String) -> String? {
        guard !pageURL.isEmpty else { return nil }
        var components = URLComponents(string: "https://preview.openmates.org/api/v1/favicon")
        components?.queryItems = [URLQueryItem(name: "url", value: pageURL)]
        return components?.url?.absoluteString
    }

    private func parseRelativeDate(_ value: String) -> Date? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let date = ISO8601DateFormatter().date(from: value) {
            return date
        }
        if trimmed == "today" || trimmed == "just now" {
            return Date()
        }
        if trimmed == "yesterday" {
            return Calendar.current.date(byAdding: .day, value: -1, to: Date())
        }
        let pattern = #"^(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago$"#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
              let amountRange = Range(match.range(at: 1), in: trimmed),
              let unitRange = Range(match.range(at: 2), in: trimmed),
              let amount = Int(trimmed[amountRange]) else {
            return nil
        }
        let unit = String(trimmed[unitRange])
        switch unit {
        case "second": return Calendar.current.date(byAdding: .second, value: -amount, to: Date())
        case "minute": return Calendar.current.date(byAdding: .minute, value: -amount, to: Date())
        case "hour": return Calendar.current.date(byAdding: .hour, value: -amount, to: Date())
        case "day": return Calendar.current.date(byAdding: .day, value: -amount, to: Date())
        case "week": return Calendar.current.date(byAdding: .day, value: -(amount * 7), to: Date())
        case "month": return Calendar.current.date(byAdding: .month, value: -amount, to: Date())
        case "year": return Calendar.current.date(byAdding: .year, value: -amount, to: Date())
        default: return nil
        }
    }
}

private struct WebsiteRemoteImage: View {
    let primaryURLString: String
    let fallbackURLString: String?
    @State private var shouldUseFallback = false

    private var activeURL: URL? {
        let activeString = shouldUseFallback ? fallbackURLString : primaryURLString
        guard let activeString else { return nil }
        return URL(string: activeString)
    }

    var body: some View {
        if let activeURL {
            CachedRemoteImage(url: activeURL, onFailure: {
                if fallbackURLString != nil, fallbackURLString != primaryURLString {
                    shouldUseFallback = true
                }
            }) { image in
                image
                    .resizable()
                    .aspectRatio(contentMode: .fill)
            } placeholder: { fallbackView }
        } else {
            fallbackView
        }
    }

    private var fallbackView: some View {
        Color.grey30
            .overlay(ProgressView())
    }
}

private struct WebsiteSnippetCard: View {
    let text: String
    let metrics: WebsiteFullscreenMetrics
    let locationID: String

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: metrics.snippetRadius)
                .fill(DS.SnippetCard.backgroundColor)

            Icon("quote", size: metrics.quoteSize)
                .foregroundStyle(Color.grey100)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                .padding(12)

            Icon("quote", size: metrics.quoteSize)
                .foregroundStyle(Color.grey100)
                .rotationEffect(.degrees(180))
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                .padding(12)

            SourceQuoteHighlightedText(text: text, locationID: "\(locationID)-text", textColor: .grey100)
                .font(.omP)
                .fontWeight(.medium)
                .foregroundStyle(Color.grey100)
                .lineSpacing(4)
                .padding(.vertical, metrics.snippetPaddingY)
                .padding(.horizontal, metrics.snippetPaddingX)
        }
        .frame(minHeight: DS.SnippetCard.minHeight)
    }
}


// Web: WebsiteEmbedFullscreen.svelte container queries. Width is the fullscreen
// viewport, before the body max-width cap; do not use device class or screen size.
struct WebsiteFullscreenMetrics {
    let width: CGFloat
    var horizontalPadding: CGFloat { width <= 400 ? .spacing8 : width <= 600 ? 20 : .spacing20 }
    var topPadding: CGFloat { width <= 400 ? .spacing8 : width <= 600 ? 20 : .spacing12 }
    var bottomPadding: CGFloat { width <= 400 ? .spacing12 : width <= 600 ? 30 : .spacing20 }
    var imageMinHeight: CGFloat { width <= 400 ? 120 : 168 }
    var imageMaxHeight: CGFloat { width <= 400 ? 180 : 250 }
    var imageRadius: CGFloat { width <= 600 ? 24 : 30 }
    var titleSize: CGFloat { width <= 600 ? 18 : 22 }
    /// `.article-heading`: font-size-h2 (30), h2-mobile (24) at <=520px.
    var articleHeadingSize: CGFloat { width <= 520 ? 24 : 30 }
    var snippetRadius: CGFloat { width <= 600 ? 24 : DS.SnippetCard.radius }
    var snippetPaddingY: CGFloat { width <= 400 ? .spacing8 : width <= 600 ? 20 : DS.SnippetCard.paddingY }
    var snippetPaddingX: CGFloat { width <= 400 ? .spacing20 : width <= 600 ? 50 : DS.SnippetCard.paddingX }
    var quoteSize: CGFloat { width <= 400 ? 16 : 20 }
}
