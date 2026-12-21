// Specification: specifications/features/pii-protection/specification.yml
// Assertions: pii.surface.semantic-parity
// Dev preview of the real privacy protection components (settings page and composer highlights).
// Static data only: no model, network or account.
#if DEBUG
import SwiftUI

struct DevPrivacyProtectionPreviewFixture: View {
    let variant: String

    var body: some View {
        Group {
            switch variant {
            case "highlightMenu": DevPrivacyComposerPreview(foundAtSend: false)
            case "foundAtSend": DevPrivacyComposerPreview(foundAtSend: true)
            default: DevPrivacySettingsPreview()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("privacy-protection-preview-\(variant)")
    }
}

private struct DevPrivacySettingsPreview: View {
    var body: some View {
        SettingsHidePersonalDataView()
            .onAppear {
                ApplePrivacySettingsService.shared.seedPreviewState(ApplePrivacySettingsState(
                    detectionSettings: ApplePIIDetectionSettings(neverFlag: [
                        ApplePrivacyNeverFlagWord(word: "Brandenburger Tor"),
                        ApplePrivacyNeverFlagWord(word: "Kubernetes"),
                        ApplePrivacyNeverFlagWord(word: "Caf\u{00E9} Einstein"),
                    ])))
            }
    }
}

private struct DevPrivacyComposerPreview: View {
    let foundAtSend: Bool
    @State private var matches: [PIIMatch] = []
    @State private var neverFlagged: [String] = []
    @State private var newIds: Set<String> = []

    private func match(_ type: PIIType, _ value: String, _ n: Int) -> PIIMatch {
        PIIMatch(id: "preview-\(n)", type: type, value: value, range: NSRange(location: n, length: value.count),
                 placeholder: PIIDetector.placeholder(for: type, count: 1, value: value))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing6) {
            Spacer()
            PIIWarningBanner(matches: matches, notSentCount: foundAtSend ? newIds.count : 0) { matches = [] }
            PIIHighlightStrip(matches: matches, newMatchIds: newIds,
                              onNeverFlag: { item in
                                  neverFlagged.append(item.value); matches.removeAll { $0.id == item.id }
                              }, onExclude: { item in matches.removeAll { $0.id == item.id } })
            Text("Hi, can you write a short email to Jana Wolff inviting her to dinner? Her email is jana.wolff@posteo.de and she lives at Kastanienallee 41.")
                .font(.omP).foregroundStyle(Color.fontPrimary)
                .padding(.spacing6).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.grey10).clipShape(RoundedRectangle(cornerRadius: .radius4))
            Text(neverFlagged.joined(separator: ", "))
                .font(.omTiny).accessibilityIdentifier("privacy-preview-never-flagged")
        }
        .padding(.spacing6)
        .onAppear {
            guard matches.isEmpty else { return }
            if foundAtSend {
                let street = match(.address, "Kastanienallee 41", 3)
                matches = [match(.name, "Jana Wolff", 1), match(.email, "jana.wolff@posteo.de", 2), street]
                newIds = [street.id]
            } else {
                matches = [match(.name, "Jana Wolff", 1), match(.email, "jana.wolff@posteo.de", 2)]
            }
        }
    }
}
#endif
