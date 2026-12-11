// Message cards drawn by the shared web renderer inside native bubbles.
//
// `webCardHost` lays a finished reply out once with the web parser and puts
// the layout into the environment. Each native embed block then asks
// `WebCardBlock` what to draw: the web card slots it owns (the slot's first
// embed is in the block), nothing when another block owns its embeds, or the
// native cards when the web renderer is off, failed, or did not cover them.
// A slot shows the renderer's snapshot; taps are replayed on the live card.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/ReadOnlyMessage.svelte
//          frontend/packages/ui/src/components/embeds/UnifiedEmbedPreview.svelte
//          frontend/packages/ui/apple-renderer/src/message.ts
// CSS:     frontend/packages/ui/src/components/enter_message/EmbeddPreview.styles.css
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.rendering.apple-shared-web-cards, chats.rendering.embed-references-never-raw
// Specification: specifications/features/projects/specification.yml
// Assertions: projects.agentic.folder-card

import SwiftUI

/// What the reply's card layout currently is.
enum WebCardLayoutState: Equatable {
    case pending
    case ready(WebCardMessageLayout)
    case failed
}

/// Read only by views on the main actor; the tap callback is the host's UI closure.
struct WebCardContext: @unchecked Sendable {
    let state: WebCardLayoutState
    let records: [String: EmbedRecord]
    let onEmbedTap: ((EmbedRecord) -> Void)?
}

private struct WebCardContextKey: EnvironmentKey {
    static let defaultValue: WebCardContext? = nil
}

extension EnvironmentValues {
    var webCardContext: WebCardContext? {
        get { self[WebCardContextKey.self] }
        set { self[WebCardContextKey.self] = newValue }
    }
}

/// Inputs for laying out one finished reply with the web parser.
struct WebCardMessageInput: Equatable {
    let messageID: String
    let chatID: String?
    let markdown: String
    let isUserMessage: Bool
    let embedLookup: [String: EmbedRecord]
    let allEmbedRecords: [String: EmbedRecord]

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.layoutKey == rhs.layoutKey }

    /// Changes when the text or any card's data would change the layout.
    var layoutKey: String {
        // Cheap: ids, statuses and content hashes only; no payload decoding in body.
        var hasher = Hasher()
        hasher.combine(markdown)
        for record in referencedEmbeds.values.sorted(by: { $0.id < $1.id }) {
            hasher.combine(record.id)
            hasher.combine(record.status.rawValue)
            hasher.combine(record.contentHash)
            hasher.combine(record.childEmbedIds.count)
        }
        return "\(messageID):\(hasher.finalize())"
    }

    /// The message's own embeds; replies that only reference embeds by id
    /// (no per-message lookup) seed from the chat's records they mention.
    var referencedEmbeds: [String: EmbedRecord] {
        if !embedLookup.isEmpty { return embedLookup }
        return allEmbedRecords.filter { markdown.contains($0.key) }
    }
}

private struct WebCardHostModifier: ViewModifier {
    let input: WebCardMessageInput?
    let onEmbedTap: ((EmbedRecord) -> Void)?
    @Environment(\.colorScheme) private var colorScheme
    @State private var state: WebCardLayoutState = .pending
    @State private var stateKey = ""
    @State private var focusProjectID: String?
    @ObservedObject private var projectNames = ProjectFocusNames.shared
    #if DEBUG
    @Environment(\.webCardProjectFocusOverride) private var focusOverride
    #endif

    func body(content: Content) -> some View {
        guard let input else { return AnyView(content) }
        var projectFocus = focusProjectID.map { WebCardProjectFocus(projectID: $0, name: projectNames.name(for: $0)) }
        #if DEBUG
        if let focusOverride { projectFocus = focusOverride }
        #endif
        let key = input.layoutKey + (projectFocus.map { "|\($0.projectID)|\($0.name)" } ?? "")
        let visible: WebCardLayoutState = stateKey == key ? state : .pending
        let records = input.allEmbedRecords.merging(input.embedLookup) { _, own in own }
        return AnyView(content
            .environment(\.webCardContext, WebCardContext(state: visible, records: records, onEmbedTap: onEmbedTap))
            .task(id: input.chatID) {
                focusProjectID = WebCardProjectFocus.projectID(
                    activeFocusID: input.chatID.flatMap { OfflineStore.shared.loadChat(id: $0)?.activeFocusId })
            }
            .task(id: "\(key):\(colorScheme == .dark)") {
                let seeds = WebCardSeedSet.make(messageEmbeds: input.referencedEmbeds, allEmbedRecords: input.allEmbedRecords)
                do {
                    let layout = try await WebCardRenderer.shared.layout(
                        messageID: input.messageID, layoutKey: key, markdown: input.markdown,
                        isUserMessage: input.isUserMessage, chatID: input.chatID, projectFocus: projectFocus, seeds: seeds, theme: colorScheme)
                    state = .ready(layout)
                } catch is CancellationError {
                    return
                } catch {
                    NativeSyncPerfLog.warning("[WebCards] layout failed: \(WebCardLog.describe(error))")
                    state = .failed
                }
                stateKey = key
            })
    }
}

extension View {
    /// Lays the reply out with the web renderer when the feature is on.
    func webCardHost(_ input: WebCardMessageInput?, onEmbedTap: ((EmbedRecord) -> Void)?) -> some View {
        modifier(WebCardHostModifier(input: WebCardFeature.isEnabled ? input : nil, onEmbedTap: onEmbedTap))
    }
}

/// One native embed block: draws the web slots it owns, or the native cards.
struct WebCardBlock<Fallback: View>: View {
    let embedIDs: Set<String>
    @ViewBuilder let fallback: () -> Fallback
    @Environment(\.webCardContext) private var context

    var body: some View {
        switch context?.state {
        case .ready(let layout) where layout.covers(embedIDs):
            let owned = layout.slots(forBlockEmbedIDs: embedIDs)
            if !owned.isEmpty, let context {
                VStack(alignment: .leading, spacing: .spacing3) {
                    ForEach(owned, id: \.slotID) { slot in
                        WebCardSlotView(layout: layout, slot: slot, context: context, fallback: fallback)
                    }
                }
            }
        case .pending where !embedIDs.isEmpty:
            WebCardPlaceholder(height: WebCardHeightMemory.shared.height(forEmbedIDs: embedIDs))
        default:
            fallback()
        }
    }
}

private struct WebCardPlaceholder: View {
    let height: CGFloat?

    var body: some View {
        RoundedRectangle(cornerRadius: .radius5)
            .fill(Color.grey10)
            .frame(maxWidth: .infinity)
            .frame(height: height ?? 200)
            .accessibilityIdentifier("web-card-placeholder")
    }
}

/// One card row: the renderer's snapshot at the bubble width.
struct WebCardSlotView<Fallback: View>: View {
    let layout: WebCardMessageLayout
    let slot: WebCardSlot
    let context: WebCardContext
    let fallback: () -> Fallback

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL
    @State private var width: CGFloat = 0
    @State private var rendering: WebCardRendering?
    @State private var failed = false

    private var cacheKey: String {
        "\(layout.layoutKey)|\(slot.slotID)|\(Int(width))|\(colorScheme == .dark)|\(LocalizationManager.shared.currentLanguage.code)"
    }

    var body: some View {
        Group {
            if failed {
                fallback()
            } else if let rendering {
                card(rendering)
            } else {
                WebCardPlaceholder(height: WebCardHeightMemory.shared.height(forEmbedIDs: Set(slot.embedIDs)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0.rounded() }
        .task(id: width > 0 ? cacheKey : "") {
            guard width > 0 else { return }
            if let cached = WebCardImageCache.shared.rendering(for: cacheKey) {
                rendering = cached
                return
            }
            await render()
        }
    }

    @ViewBuilder
    private func card(_ rendering: WebCardRendering) -> some View {
        let measure = rendering.measure
        // Resizable: the snapshot has device pixels, the frame is in points.
        let image = cardImage(rendering.image).resizable()
            .frame(width: measure.contentWidth, height: measure.height)
            .contentShape(Rectangle())
            .gesture(SpatialTapGesture().onEnded { value in Task { await tap(at: value.location) } })
        Group {
            if measure.contentWidth > width + 1 {
                ScrollView(.horizontal, showsIndicators: false) { image }
                    .frame(height: measure.height)
            } else {
                image
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(measure.text)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("web-card-slot")
        .accessibilityValue(slot.embedType)
    }

    private func cardImage(_ image: WebCardImage) -> Image {
        #if canImport(UIKit)
        Image(uiImage: image)
        #else
        Image(nsImage: image)
        #endif
    }

    private func render() async {
        do {
            let result = try await WebCardRenderer.shared.render(layout: layout, slot: slot, width: width, theme: colorScheme)
            guard !result.measure.empty else {
                NativeSyncPerfLog.warning("[WebCards] empty card type=\(slot.embedType); using native cards")
                failed = true
                return
            }
            WebCardImageCache.shared.store(result, for: cacheKey)
            WebCardHeightMemory.shared.remember(result.measure.height, forEmbedIDs: Set(slot.embedIDs))
            rendering = result
        } catch is CancellationError {
            return
        } catch {
            NativeSyncPerfLog.warning("[WebCards] render failed type=\(slot.embedType): \(WebCardLog.describe(error))")
            failed = true
        }
    }

    private func tap(at point: CGPoint) async {
        do {
            let (outcome, image) = try await WebCardRenderer.shared.tap(
                layout: layout, slot: slot, width: width, point: point, theme: colorScheme)
            if let updated = image {
                WebCardImageCache.shared.store(updated, for: cacheKey)
                rendering = updated
            }
            outcome.events.forEach(handle)
        } catch {
            NativeSyncPerfLog.warning("[WebCards] tap failed type=\(slot.embedType): \(WebCardLog.describe(error))")
        }
    }

    private func handle(_ event: WebCardEvent) {
        switch event {
        case .openFullscreen(let embedID, _, let childID):
            let id = childID ?? embedID
            if let id, let record = context.records[id] ?? embedID.flatMap({ context.records[$0] }) {
                context.onEmbedTap?(record)
            }
        case .copy(let text):
            #if canImport(UIKit)
            UIPasteboard.general.string = text
            #else
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            #endif
        case .navigate(let url):
            if url.scheme == "https" || url.scheme == "http" || url.scheme == "mailto" { openURL(url) }
        case .openProject(let projectID):
            if let url = URL(string: "https://\(ServerConfiguration.current.selectedDomain)/#project-id=\(projectID)") {
                NotificationCenter.default.post(name: .deepLinkReceived, object: nil, userInfo: ["url": url])
            }
        }
    }
}

/// Snapshots of rendered cards, in memory only: they show decrypted content.
@MainActor
final class WebCardImageCache {
    static let shared = WebCardImageCache()
    private final class Box { let value: WebCardRendering; init(_ value: WebCardRendering) { self.value = value } }
    private let cache: NSCache<NSString, Box> = {
        let cache = NSCache<NSString, Box>()
        cache.totalCostLimit = 96 * 1024 * 1024
        return cache
    }()

    func rendering(for key: String) -> WebCardRendering? { cache.object(forKey: key as NSString)?.value }

    func store(_ rendering: WebCardRendering, for key: String) {
        let cost = Int(rendering.measure.contentWidth * rendering.measure.height * 4 * 4)
        cache.setObject(Box(rendering), forKey: key as NSString, cost: cost)
    }
}

/// Last measured card heights, so placeholders keep the list from jumping.
@MainActor
final class WebCardHeightMemory {
    static let shared = WebCardHeightMemory()
    private var heights: [String: CGFloat] = [:]

    func height(forEmbedIDs ids: Set<String>) -> CGFloat? {
        ids.sorted().first.flatMap { heights[$0] }
    }

    func remember(_ height: CGFloat, forEmbedIDs ids: Set<String>) {
        ids.forEach { heights[$0] = height }
    }
}
