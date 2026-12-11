// figma-visual-proof: not-required (cards come from the shared web components; parity is measured against web).
// Debug-only fixture for the web card renderer parity test. Renders the same
// replies the web reference run rendered (DevWebCardsFixtureData.generated.swift)
// through the real transcript renderer, at the width web measured. Launch with
//   --dev-preview embeds --dev-chat-cards-fixture web-cards
// Each case exposes what web showed (slot types, visible text, heights) so the
// UI test can fail on any visible difference, empty card or native fallback.
// With --web-cards-step one case shows at a time and the hidden
// "web-card-next" control moves on, so screenshots need no scrolling.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/ReadOnlyMessage.svelte
//          frontend/apps/web_app/tests/components/apple-card-renderer.spec.ts (reference run)
// Tokens:  SpacingTokens.generated.swift, ColorTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.rendering.apple-shared-web-cards, chats.rendering.embed-references-never-raw
// Specification: specifications/features/projects/specification.yml
// Assertions: projects.agentic.folder-card

#if DEBUG
import SwiftUI

struct DevWebCardsFixture: View {
    struct Expected {
        let embedType: String
        let text: String
        let height: Double
    }

    struct Case: Identifiable {
        let id: String
        let markdown: String
        let records: [String: EmbedRecord]
        let expected: [Expected]
        var projectFocus: WebCardProjectFocus?
    }

    static let fixture: (width: CGFloat, cases: [Case]) = {
        guard let data = Data(base64Encoded: DevWebCardsFixtureData.base64),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let cases = root["cases"] as? [[String: Any]] else { return (600, []) }
        let width = CGFloat(root["width"] as? Double ?? 600)
        return (width, cases.compactMap { item -> Case? in
            guard let name = item["name"] as? String, let markdown = item["markdown"] as? String else { return nil }
            let embeds = item["embeds"] as? [[String: Any]] ?? []
            var records: [String: EmbedRecord] = [:]
            for embed in embeds {
                guard let id = embed["embed_id"] as? String, let type = embed["type"] as? String else { continue }
                let content = (embed["content"] as? [String: Any] ?? [:]).mapValues(AnyCodable.init)
                let children = embed["embed_ids"] as? [String]
                records[id] = EmbedRecord(id: id, type: type,
                    status: EmbedStatus(rawValue: embed["status"] as? String ?? "") ?? .finished,
                    data: .raw(content), parentEmbedId: nil, appId: embed["app_id"] as? String,
                    skillId: embed["skill_id"] as? String, embedIds: children?.joined(separator: "|"),
                    contentHash: "fixture-\(id)", createdAt: "2026-12-05T08:00:00Z")
            }
            let expected = (item["expected"] as? [[String: Any]] ?? []).map {
                Expected(embedType: $0["embedType"] as? String ?? "", text: $0["text"] as? String ?? "",
                         height: $0["height"] as? Double ?? 0)
            }
            return Case(id: name, markdown: markdown, records: records, expected: expected)
        }.withProjectFolderTile())
    }()

    /// One case at a time, for screenshots taken without scrolling.
    private static let stepping = ProcessInfo.processInfo.arguments.contains("--web-cards-step")

    @State private var opened: EmbedRecord?
    @State private var step = 0
    /// A read-only result opened from a card, shown by the web fullscreen.
    @State private var fullscreen: EmbedRecord?

    private static let allRecords: [String: EmbedRecord] = fixture.cases.reduce(into: [:]) { all, item in
        all.merge(item.records) { first, _ in first }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing8) {
            ForEach(visibleCases) { item in
                VStack(alignment: .leading, spacing: .spacing2) {
                    // What web showed, read by WebCardRendererParityUITests.
                    Color.clear.frame(height: 1)
                        .accessibilityElement()
                        .accessibilityIdentifier("web-card-expected-\(item.id)")
                        .accessibilityLabel(Self.expectedSummary(item.expected))
                    RichMarkdownView(content: item.markdown,
                        progressiveRequest: ProgressiveMarkdownRequest(
                            identity: ProgressiveMarkdownIdentity(scopeID: "dev-web-cards", chatID: "example-chat", messageID: item.id),
                            content: item.markdown, isStreaming: false),
                        isUserMessage: false, parentChatID: "example-chat", embedLookup: item.records,
                        allEmbedRecords: item.records, onEmbedTap: { record in
                            opened = record
                            if WebCardFullscreenSupport.usesWebFullscreen(record) { fullscreen = record }
                        })
                        .environment(\.webCardProjectFocusOverride, item.projectFocus)
                        .frame(width: Self.fixture.width, alignment: .leading)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("web-card-case-\(item.id)")
                }
            }
            Color.clear.frame(height: 1)
                .accessibilityElement()
                .accessibilityIdentifier("web-card-opened")
                .accessibilityLabel(opened?.id ?? "")
        }
        .overlay(alignment: .topTrailing) {
            if Self.stepping {
                Button { step = (step + 1) % max(1, Self.fixture.cases.count) } label: {
                    Color.clear.frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("web-card-next")
                .accessibilityValue(visibleCases.first?.id ?? "")
            }
        }
        #if os(iOS)
        .fullScreenCover(item: $fullscreen) { record in
            WebCardFullscreenSwitch(record: record, allEmbedRecords: Self.allRecords, chatID: "example-chat",
                                    onClose: { fullscreen = nil }, onOpenEmbed: { fullscreen = $0 }) {
                // The web registry could not mount it: the test fails on this marker.
                Color.grey0.accessibilityElement().accessibilityIdentifier("web-card-native-fullscreen")
            }
        }
        #endif
    }

    private var visibleCases: [Case] {
        guard Self.stepping, !Self.fixture.cases.isEmpty else { return Self.fixture.cases }
        return [Self.fixture.cases[step % Self.fixture.cases.count]]
    }

    /// `type|height|text` per slot, slots joined by a record separator.
    static func expectedSummary(_ expected: [Expected]) -> String {
        expected.map { "\($0.embedType)|\(Int($0.height.rounded()))|\($0.text)" }.joined(separator: "\u{1E}")
    }
}
/// The seven-file `project-folder` reply again, in a Project chat: the web shows
/// the Projects folder tile. Appended last so the step-through order of the
/// existing cases stays the same.
private extension Array where Element == DevWebCardsFixture.Case {
    func withProjectFolderTile() -> [Element] {
        guard let folder = first(where: { $0.id == "project-folder" }) else { return self }
        return self + [.init(id: "project-folder-tile", markdown: folder.markdown, records: folder.records, expected: [],
                             projectFocus: WebCardProjectFocus(projectID: "6f1c2f8e-3b1a-4d0e-9a52-0c7d3a1b2e45",
                                                               name: "Workout log"))]
    }
}

#endif
