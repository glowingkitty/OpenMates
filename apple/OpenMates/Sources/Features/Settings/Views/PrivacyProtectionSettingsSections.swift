// Specification: specifications/features/pii-protection/specification.yml
// Assertions: pii.surface.semantic-parity
// Privacy protection settings pieces: info boxes and the "Never flagged" word list.
// Web twin: frontend/packages/ui/src/components/settings/ privacy settings (same categories and `neverFlag` JSON).

import SwiftUI

extension PrivacyProtectionCopy {
    private static func privacy(_ key: String, _ fallback: String) -> String { text("settings.privacy.\(key)", fallback) }
    static var whatCountsAsPersonal: String { privacy("what_counts_as_personal", "What counts as personal") }
    static var forDevelopers: String { privacy("for_developers", "For developers") }
    static var neverFlagged: String { privacy("never_flagged", "Never flagged") }
    static var names: String { privacy("names", "Names") }
    static var streetAddresses: String { privacy("street_addresses", "Street addresses") }
    static var streetWithNumber: String { privacy("street_addresses_subtitle", "Street with house number") }
    static var passportAndId: String { privacy("passport_and_id_numbers", "Passport and ID numbers") }
    static var cityNames: String { privacy("city_names", "City names") }
    static var cityOffHint: String { privacy("city_names_subtitle", "Off: \u{201C}Berlin\u{201D} is not personal on its own") }
    static var organisations: String { privacy("companies_and_organisations", "Companies and organisations") }
    static var apiKeysAndSecrets: String { privacy("api_keys_and_secrets", "API keys and other secrets") }
    static var addWord: String { privacy("add_word", "Add word") }
    static var addWordPlaceholder: String { privacy("add_word_placeholder", "Type a word and press Enter") }
    static var removeWord: String { privacy("remove_word", "Remove word") }
    static var onDeviceInfo: String {
        privacy("privacy_protection_info", "Everything is checked on this device. Nothing you type is sent anywhere to be checked.")
    }
    static var slowDeviceInfo: String {
        privacy("privacy_protection_slow_device", "This device is a bit slow for the on-device check, so only the quick check runs (emails, phone numbers, card and bank numbers, secrets). Typing stays fast.")
    }
}

enum PrivacyProtectionSettingsModel {
    /// The on-device model is used once it is installed and ready.
    static func isOnDeviceModelInUse(_ status: EnhancedPIIModelStatus) -> Bool {
        if case .ready = status { return true }
        return false
    }
}

/// Info box plus, when the on-device model is not used, the slow-device note.
struct PrivacyProtectionInfoBoxes: View {
    let modelInUse: Bool

    var body: some View {
        OMSettingsInfoBox(kind: modelInUse ? .info : .warning,
                          message: modelInUse ? PrivacyProtectionCopy.onDeviceInfo : PrivacyProtectionCopy.slowDeviceInfo,
                          identifier: modelInUse ? "privacy-protection-info" : "privacy-protection-slow-device-note")
    }
}

/// Words that are never flagged, each with a switch, plus an "Add word" field.
struct PrivacyNeverFlagSection: View {
    @ObservedObject var service: ApplePrivacySettingsService
    @State private var newWord = ""

    var body: some View {
        OMSettingsSection(PrivacyProtectionCopy.neverFlagged, icon: "check") {
            ForEach(service.state.detectionSettings.neverFlag) { word in
                HStack(spacing: .spacing4) {
                    OMSettingsToggleRow(
                        title: word.word,
                        icon: "check",
                        isOn: Binding(get: { word.enabled },
                                      set: { on in Task { await service.setNeverFlagWord(word, enabled: on) } }),
                        toggleIdentifier: "privacy-never-flag-toggle-\(word.id)")
                    Button { Task { await service.removeNeverFlagWord(word) } } label: {
                        Icon("delete", size: 18).foregroundStyle(Color.fontSecondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(PrivacyProtectionCopy.removeWord)
                    .accessibilityIdentifier("privacy-never-flag-remove-\(word.id)")
                }
            }
            HStack(spacing: .spacing4) {
                TextField(PrivacyProtectionCopy.addWordPlaceholder, text: $newWord)
                    .font(.omP)
                    .onSubmit(add)
                    .accessibilityIdentifier("privacy-never-flag-input")
                Button(action: add) {
                    Text(PrivacyProtectionCopy.addWord).font(.omSmall.weight(.semibold))
                }
                .buttonStyle(.plain)
                .disabled(newWord.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("privacy-never-flag-add")
            }
            .padding(.horizontal, .spacing8)
            .padding(.vertical, .spacing5)
        }
        // A container, so the add field, button and word rows keep their own identifiers.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("privacy-never-flag-section")
    }

    private func add() {
        let word = newWord
        newWord = ""
        Task { await service.addNeverFlagWord(word) }
    }
}
