// Round icon button of the embed editors (web EmbedIconButton.svelte: the
// EmbedTopBar button look as one element). 25pt gradient icon on a grey-10
// circle with the md shadow; hover scales to 1.08, press to 0.95; disabled is
// half transparent. `pressed` marks a toggle that is on, `badge` a small dot.
// Specification: specifications/features/embed-user-edits/specification.yml
// Assertions: embed-user-edits.header.edit-save-button
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/shared/EmbedIconButton.svelte
// CSS:     EmbedIconButton.svelte <style>: .embed-icon-button, .pressed, .primary, .embed-icon-button-badge
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift, GradientTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI

struct EmbedIconButton<Content: View>: View {
    var icon: String?
    var flip = false
    let label: String
    var pressed: Bool?
    var primary = false
    var badge = false
    var badgeIdentifier: String?
    let action: () -> Void
    @ViewBuilder var content: () -> Content
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        // Shared button: each caller sets its own accessibilityIdentifier.
        Button(action: action) { // ui-control-visibility: allow
            ZStack(alignment: .topTrailing) {
                Group {
                    if let icon {
                        Icon(icon, size: 25)
                            .foregroundStyle(on ? AnyShapeStyle(Color.fontButton) : AnyShapeStyle(LinearGradient.primary))
                            .scaleEffect(x: flip ? -1 : 1, y: 1)
                    } else {
                        content().foregroundStyle(on ? Color.fontButton : Color.fontPrimary)
                    }
                }
                .frame(width: 25, height: 25)
                .padding(.spacing4)
                .background(background, in: Circle())
                if badge {
                    Circle().fill(Color.buttonPrimary).frame(width: 10, height: 10)
                        .overlay(Circle().stroke(Color.grey10, lineWidth: 2))
                        .offset(x: -3, y: 3)
                        .accessibilityIdentifier(badgeIdentifier ?? "embed-icon-button-badge")
                }
            }
            .contentShape(Circle())
        }
        .buttonStyle(EmbedIconButtonStyle())
        .opacity(isEnabled ? 1 : 0.5)
        .help(Text(label))
        .accessibilityLabel(label)
        .accessibilityAddTraits(pressed == true ? .isSelected : [])
    }

    /// `.pressed` and `.primary` fill with the primary colour (the primary gradient token).
    private var on: Bool { primary || pressed == true }

    private var background: AnyShapeStyle {
        on ? AnyShapeStyle(LinearGradient.primary) : AnyShapeStyle(Color.grey10)
    }
}

extension EmbedIconButton where Content == EmptyView {
    init(icon: String, flip: Bool = false, label: String, pressed: Bool? = nil, primary: Bool = false,
         badge: Bool = false, badgeIdentifier: String? = nil, action: @escaping () -> Void) {
        self.init(icon: icon, flip: flip, label: label, pressed: pressed, primary: primary, badge: badge,
                  badgeIdentifier: badgeIdentifier, action: action, content: { EmptyView() })
    }
}

extension EmbedIconButton {
    /// A button drawing its own content (web `content` snippet), e.g. the bold glyph or a colour dot.
    init(label: String, pressed: Bool? = nil, action: @escaping () -> Void, @ViewBuilder content: @escaping () -> Content) {
        self.init(icon: nil, label: label, pressed: pressed, action: action, content: content)
    }
}

/// Web hover/active transforms and shadow-md / lg / xs.
private struct EmbedIconButtonStyle: ButtonStyle {
    @State private var hovered = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        let active = isEnabled && configuration.isPressed
        let hover = isEnabled && hovered
        return configuration.label
            .scaleEffect(active ? 0.95 : hover ? 1.08 : 1)
            .shadow(color: .black.opacity(0.15), radius: active ? 2 : hover ? 12 : 8, x: 0, y: 2)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: configuration.isPressed)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: hovered)
            .onHover { hovered = $0 }
    }
}
