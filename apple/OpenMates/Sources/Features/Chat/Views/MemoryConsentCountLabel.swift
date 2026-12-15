// Count line of the in-chat Memory approval ("Ask first") prompt: "2/3 entries".
// Mirrors the web category row; the pure formatter is unit-tested.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/AppSettingsMemoriesPermissionDialog.svelte
//          (.category-count, data-testid memory-category-count)
// Tokens:  ColorTokens.generated.swift, TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/app-memories/specification.yml
// Assertions: app-memories.selection.source-scoped, app-memories.surface.semantic-parity

import SwiftUI

enum MemoryConsentCountFormat {
    /// "selected/total entry|entries" using the shared chat.permissions.entry_* strings.
    static func text(selected: Int, total: Int, singular: String, plural: String) -> String {
        "\(selected)/\(total) \(total == 1 ? singular : plural)"
    }
}

struct MemoryConsentCountLabel: View {
    let selected: Int
    let total: Int

    var body: some View {
        Text(MemoryConsentCountFormat.text(
            selected: selected, total: total,
            singular: AppStrings.localized("chat.permissions.entry_singular"),
            plural: AppStrings.localized("chat.permissions.entry_plural")))
            .font(.omXs)
            .foregroundStyle(Color.fontSecondary)
            .accessibilityIdentifier("memory-category-count")
    }
}

/// Transcript presentation of the core's encrypted private-memory response.
struct IncludedMemoryNotice {
    let count: Int

    static func parse(_ content: String) -> Self? {
        guard content.contains("app_settings_memories_response"),
              let data = content.data(using: .utf8),
              let row = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              row["type"] as? String == "app_settings_memories_response",
              row["action"] as? String == "included",
              let categories = row["categories"] as? [[String: Any]] else { return nil }
        let count = categories.prefix(64).reduce(0) { count, category in
            guard category["appId"] as? String == "memory",
                  let entries = category["entryCount"] as? Int, (1...64).contains(entries)
            else { return count }
            return count + entries
        }
        return count == 0 ? nil : Self(count: count)
    }

    @MainActor var label: String {
        "\(AppStrings.localized("chat.permissions.included_summary")) (\(count))"
    }
}
