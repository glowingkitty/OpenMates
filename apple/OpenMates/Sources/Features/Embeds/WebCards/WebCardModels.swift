// Data passed between the native app and the shared web card renderer.
//
// The native app decrypts messages and embeds; these types carry only the
// decrypted display data the cards need (reply markdown, decoded embed
// content, status, child ids) into the renderer, and its measurements and
// events back. Design: docs/architecture/apple/web-card-renderer.md
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/apple-renderer/src/message.ts (layout, render)
//          frontend/packages/ui/apple-renderer/src/interaction.ts (tap, events)
//          frontend/packages/ui/apple-renderer/src/embedSource.ts (SeedEmbed)
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.rendering.apple-shared-web-cards, chats.rendering.embed-references-never-raw

import CoreGraphics
import Foundation

/// The flag for rendering message cards with the shared web components.
/// On for dev-server builds and Debug, off in production until the iPad
/// measurements are green. `--web-cards on|off` overrides it (tests).
enum WebCardFeature {
    static var isEnabled: Bool {
        let arguments = ProcessInfo.processInfo.arguments
        if let index = arguments.firstIndex(of: "--web-cards"), arguments.indices.contains(index + 1) {
            return arguments[index + 1] == "on"
        }
        #if DEBUG
        return true
        #else
        return ServerProfile.current() == .development
        #endif
    }

    /// The web fullscreen hides actions that need the account, so it looks
    /// different from web: off until the owner approves it on /dev/preview
    /// (docs/architecture/apple/web-card-renderer.md). Tests turn it on.
    static var isFullscreenEnabled: Bool {
        guard isEnabled else { return false }
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "--web-card-fullscreen"), arguments.indices.contains(index + 1) else {
            return false
        }
        return arguments[index + 1] == "on"
    }
}

/// One decrypted embed as the web embed store expects it.
/// Immutable decoded values only, built on the main actor.
struct WebCardSeed: @unchecked Sendable {
    let embedID: String
    let type: String
    let status: String
    let content: [String: Any]
    let childIDs: [String]
    let appID: String?
    let skillID: String?

    init(record: EmbedRecord) {
        embedID = record.id
        type = record.type
        status = record.status.rawValue
        content = record.rawData?.mapValues(\.value) ?? [:]
        childIDs = record.childEmbedIds
        appID = record.appId
        skillID = record.skillId
    }

    var jsValue: [String: Any] {
        var value: [String: Any] = ["embed_id": embedID, "type": type, "status": status, "content": content]
        if !childIDs.isEmpty { value["embed_ids"] = childIDs }
        if let appID { value["app_id"] = appID }
        if let skillID { value["skill_id"] = skillID }
        if let path = content["file_path"] as? String { value["file_path"] = path }
        return value
    }

    /// Changes whenever the card would draw differently.
    var renderVersion: String {
        let hash = (content["content_hash"] as? String) ?? String(content.count)
        return "\(embedID):\(status):\(hash):\(childIDs.count)"
    }
}

/// Seeds for a reply: its own embeds plus their child results (search rows,
/// folder files), which group cards read.
enum WebCardSeedSet {
    static func make(messageEmbeds: [String: EmbedRecord], allEmbedRecords: [String: EmbedRecord]) -> [WebCardSeed] {
        var records: [String: EmbedRecord] = messageEmbeds
        for record in messageEmbeds.values {
            for child in record.childEmbedIds where records[child] == nil {
                if let childRecord = allEmbedRecords[child] { records[child] = childRecord }
            }
        }
        return records.keys.sorted().compactMap { records[$0].map(WebCardSeed.init(record:)) }
    }
}

/// A card row the web parser laid out for one reply.
struct WebCardSlot: Equatable, Sendable {
    let slotID: String
    let embedType: String
    let embedIDs: [String]
}

/// The cards of one reply, as the web parser laid them out.
struct WebCardMessageLayout: Equatable, Sendable {
    let messageID: String
    let layoutKey: String
    let slots: [WebCardSlot]

    /// Slots a native embed block draws. A slot belongs to the block holding
    /// its first embed, so a slot that spans several native blocks is drawn
    /// once.
    func slots(forBlockEmbedIDs ids: Set<String>) -> [WebCardSlot] {
        slots.filter { slot in slot.embedIDs.first.map(ids.contains) == true }
    }

    /// True when every embed of the block is drawn by some slot.
    func covers(_ ids: Set<String>) -> Bool {
        let drawn = Set(slots.flatMap(\.embedIDs))
        return !ids.isEmpty && ids.isSubset(of: drawn)
    }
}

struct WebCardMeasure: Sendable {
    let height: CGFloat
    let contentWidth: CGFloat
    let empty: Bool
    let text: String
}

/// Something the web card asked the app to do after a tap.
enum WebCardEvent: Equatable, Sendable {
    case openFullscreen(embedID: String?, embedType: String?, focusChildEmbedID: String?)
    case copy(text: String)
    case navigate(url: URL)
    case openProject(projectID: String)
}

struct WebCardTapOutcome: Sendable {
    let changed: Bool
    let measure: WebCardMeasure
    let events: [WebCardEvent]
}

enum WebCardRendererError: Error, Equatable {
    case bundleMissing
    case noHostWindow
    case bootTimedOut
    case unexpectedReply(String)
    case snapshotFailed
}

/// Error text for logs: error kind and code only, never page text that could
/// carry decrypted content from a JavaScript exception.
enum WebCardLog {
    static func describe(_ error: Error) -> String {
        if let rendererError = error as? WebCardRendererError { return "\(rendererError)" }
        let nsError = error as NSError
        return "\(nsError.domain)#\(nsError.code)"
    }
}

/// The chat's active Project, handed to the web renderer so a reply with more
/// than five files shows the web's Projects folder tile.
struct WebCardProjectFocus: Equatable, Sendable {
    let projectID: String
    /// Empty when the name is not decrypted yet; the renderer shows the web fallback.
    let name: String

    /// The Project id of a `project-<uuid>` chat focus, else nil.
    static func projectID(activeFocusID: String?) -> String? {
        guard let focus = activeFocusID, focus.hasPrefix("project-") else { return nil }
        let id = String(focus.dropFirst("project-".count))
        return UUID(uuidString: id) == nil ? nil : id
    }
}

/// Decrypted Project names by id, fed by ProjectsWorkspaceStore; never decoded in a view body.
@MainActor
final class ProjectFocusNames: ObservableObject {
    static let shared = ProjectFocusNames()
    @Published private var names: [String: String] = [:]

    func update(_ projects: [ProjectWorkspaceProject]) {
        let next = Dictionary(projects.map { ($0.id.lowercased(), $0.name) }, uniquingKeysWith: { first, _ in first })
        if next != names { names.merge(next) { _, new in new } }
    }

    func name(for projectID: String) -> String { names[projectID.lowercased()] ?? "" }
}

#if DEBUG
import SwiftUI

private struct WebCardProjectFocusOverrideKey: EnvironmentKey {
    static let defaultValue: WebCardProjectFocus? = nil
}

extension EnvironmentValues {
    /// Dev preview only: a Project focus for chats that are not in the offline store.
    var webCardProjectFocusOverride: WebCardProjectFocus? {
        get { self[WebCardProjectFocusOverrideKey.self] }
        set { self[WebCardProjectFocusOverrideKey.self] = newValue }
    }
}
#endif
