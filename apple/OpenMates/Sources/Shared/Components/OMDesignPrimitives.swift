// Specification: specifications/features/settings-ui/specification.yml
// Assertions: settings-ui.composition.canonical-and-accessible
// OpenMates custom design primitives — replacements for native iOS controls.
// These match the web app's Svelte components and CSS custom properties exactly.
// Never use Form, List, Toggle, Picker, NavigationStack, etc. in product UI — use these instead.
// Specification: specifications/features/message-input/specification.yml
// Assertion: message-input.layout.responsive-parity
// Specification: specifications/features/projects/specification.yml
// Assertions: projects.surface.semantic-parity
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.surface.semantic-parity
// Specification: specifications/features/workflows-ui/specification.yml
// Assertions: workflows-ui.detail.stable-visual-header
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/settings/elements/SettingsItem.svelte
//          frontend/packages/ui/src/components/settings/elements/SettingsSectionHeading.svelte
//          frontend/packages/ui/src/components/settings/elements/SettingsConsentToggle.svelte
//          frontend/packages/ui/src/components/settings/elements/SettingsDropdown.svelte
//          frontend/packages/ui/src/components/settings/elements/SettingsConfirmBlock.svelte
//          frontend/packages/ui/src/components/settings/elements/SettingsPageContainer.svelte
//          frontend/packages/ui/src/components/Toggle.svelte
//          frontend/packages/ui/src/components/enter_message/MessageInput.svelte
//          frontend/packages/ui/src/components/HeaderActionMenu.svelte
//          frontend/packages/ui/src/components/projects/ProjectWorkspaceHeader.svelte
// CSS:     frontend/packages/ui/src/components/enter_message/MessageInput.styles.css
// CSS:     Toggle: 52x32 track, 24px thumb, grey-30 off / primary gradient on
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI

/// Active-chat floating control, shared by fixed Project and Workflow actions.
/// Its host determines whether the control currently intersects the banner.
struct NativeHeaderActionPill: View {
    let icon: String
    let label: String
    var showsLabel = false
    let overlapsHeader: Bool
    let accessibilityIdentifier: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: .spacing2) {
                ZStack {
                    Icon(icon, size: 22).foregroundStyle(LinearGradient.primary)
                        .opacity(overlapsHeader ? 0 : 1)
                    Icon(icon, size: 22).foregroundStyle(.white)
                        .opacity(overlapsHeader ? 1 : 0)
                }
                if showsLabel {
                    Text(label).font(.omSmall.weight(.semibold))
                        .foregroundStyle(overlapsHeader ? Color.white : Color.grey100)
                }
            }
            .padding(.horizontal, showsLabel ? .spacing4 : 0)
            .frame(minWidth: 44, minHeight: 44)
            .background(overlapsHeader ? Color.white.opacity(0.2) : Color.grey10)
            .clipShape(Capsule())
            .shadow(color: .black.opacity(0.18), radius: 12, x: 0, y: 4)
            .accessibilityHidden(true)
        }
        .buttonStyle(.plain)
        .omClickablePointer()
        .help(Text(label))
        .accessibilityLabel(label)
        .accessibilityIdentifier(accessibilityIdentifier)
    }
}

/// Active-chat overflow action; banner overlap is optional for existing hosts.
struct NativeHeaderMenuActionPill: View {
    let icon: String
    let label: String
    var overlapsHeader = false
    let accessibilityIdentifier: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: .spacing3) {
                ZStack {
                    Icon(icon, size: 20).foregroundStyle(LinearGradient.primary)
                        .opacity(overlapsHeader ? 0 : 1)
                    Icon(icon, size: 20).foregroundStyle(.white)
                        .opacity(overlapsHeader ? 1 : 0)
                }
                Text(label)
                    .font(.omSmall.weight(.semibold))
                    .foregroundStyle(overlapsHeader ? Color.white : Color.grey100)
                    .multilineTextAlignment(.leading)
            }
            .padding(.horizontal, .spacing4)
            .frame(minHeight: 40, alignment: .leading)
            .contentShape(Rectangle())
            .background(overlapsHeader ? Color.white.opacity(0.2) : Color.grey10)
            .clipShape(Capsule())
            .shadow(color: .black.opacity(0.18), radius: 8, x: 0, y: 4)
            .fixedSize(horizontal: true, vertical: false)
        }
        .buttonStyle(.plain)
        .omClickablePointer()
        .accessibilityIdentifier(accessibilityIdentifier)
    }
}


struct OMSettingsScrollOffsetHandler: @unchecked Sendable {
    var callback: (@MainActor @Sendable (CGFloat) -> Void)?

    init(_ callback: (@MainActor @Sendable (CGFloat) -> Void)? = nil) {
        self.callback = callback
    }
}

private struct OMSettingsScrollOffsetHandlerKey: EnvironmentKey {
    static var defaultValue: OMSettingsScrollOffsetHandler { OMSettingsScrollOffsetHandler() }
}

extension EnvironmentValues {
    var omSettingsScrollOffsetHandler: OMSettingsScrollOffsetHandler {
        get { self[OMSettingsScrollOffsetHandlerKey.self] }
        set { self[OMSettingsScrollOffsetHandlerKey.self] = newValue }
    }
}

// MARK: - OMMessageInputField
// Web source: MessageInput.svelte / MessageInput.styles.css —
// `.message-field`, `.message-field.inline-compact`, and ActionButtons slot.

private struct ComposerFieldMaximumHeightKey: EnvironmentKey {
    static var defaultValue: CGFloat? { nil }
}

extension EnvironmentValues {
    /// Host's remaining keyboard-adjusted field budget, excluding Cancel/outside gutter.
    var composerFieldMaximumHeight: CGFloat? {
        get { self[ComposerFieldMaximumHeightKey.self] }
        set { self[ComposerFieldMaximumHeightKey.self] = newValue }
    }
}

private struct ComposerRowActionsInsetKey: EnvironmentKey {
    static var defaultValue: CGFloat { 0 }
}

extension EnvironmentValues {
    /// Trailing space the editor leaves for inline actions (mic, submit) in a
    /// single-row composer so typed text never runs under them.
    var composerRowActionsInset: CGFloat {
        get { self[ComposerRowActionsInsetKey.self] }
        set { self[ComposerRowActionsInsetKey.self] = newValue }
    }
}

/// Hosts supply expansion and focus actions; the field owns the sticky control
/// and native editor lane from its single measured overflow state.
struct ComposerFullscreenControlHandler: @unchecked Sendable {
    var isEnabled = true
    var action: (@MainActor () -> Void)? = nil

    func isVisible(compact: Bool, fullscreen: Bool, contentOverflows: Bool) -> Bool {
        isEnabled && !compact && (fullscreen || contentOverflows)
    }
}

private struct ComposerFullscreenControlHandlerKey: EnvironmentKey {
    static var defaultValue: ComposerFullscreenControlHandler { ComposerFullscreenControlHandler() }
}

extension EnvironmentValues {
    var composerFullscreenControlHandler: ComposerFullscreenControlHandler {
        get { self[ComposerFullscreenControlHandlerKey.self] }
        set { self[ComposerFullscreenControlHandlerKey.self] = newValue }
    }
}

struct OMMessageInputField<ActionButtons: View>: View {
    @Environment(\.composerFieldMaximumHeight) private var maximumFieldHeight
    @Environment(\.composerFullscreen) private var fullscreen
    @Environment(\.composerRowActionsInset) private var rowActionsInset
    @Environment(\.composerFullscreenControlHandler) private var fullscreenControl
    @Environment(\.workspacePromptEditorIdentifier) private var editorIdentifier
    @Environment(\.workspacePromptEditorEditable) private var workspaceEditorEditable
    @ObservedObject var session: NativeComposerSession
    @State private var measuredEditorHeight: CGFloat = 0
    @State private var measuredInlineHeight: CGFloat = 0
    @State private var topFadeActive = false
    @State private var nativeContentOverflows = false
    @State private var nativeLayoutDiagnostic = ""
    @State private var fieldWidth: CGFloat = 0
    let isFocused: Binding<Bool>
    let compact: Bool
    let placeholder: String
    var compactHeight: CGFloat = 48
    var compactCornerRadius: CGFloat = .radiusFull
    var showActionButtonsWhenCompact = false
    var expandedMinHeight: CGFloat = 100
    var fieldAccessibilityIdentifier = "message-field"
    var accessibilityHint: String
    var isComposerEditable = true
    var piiDecorations: [NativeComposerPIIDecoration] = []
    var onExcludePII: (String) -> Void = { _ in }
    var inlineFieldContent: AnyView? = nil
    var idleFieldContent: AnyView? = nil
    var overlayContent: AnyView? = nil
    var overlayAtBottom = false
    /// Follow-up proposal shown in the empty, focused editor (MessageInput.svelte ghost suggestion).
    var ghostSuggestion: String? = nil
    var onAcceptGhost: () -> Void = { }
    var onSubmit: () -> Void
    @ViewBuilder var actionButtons: () -> ActionButtons

    private var ghostVisible: Bool {
        MessageComposerPresentation.showsGhostSuggestion(
            markdown: session.canonicalMarkdown, isFocused: isFocused.wrappedValue, suggestion: ghostSuggestion)
    }

    private let expandedHorizontalPadding: CGFloat = 16
    // Text and media share the trailing control lane. Narrow media previews
    // fit that lane instead of introducing a blank row above the document.
    private var topReservedHeight: CGFloat { 0 }
    private var controlVisible: Bool {
        // A short landscape viewport can be shorter than the control's top
        // inset plus size; the topTrailing overlay would then cover the
        // Send/mic action row, so the control only shows when it fits above it.
        fullscreenControl.isVisible(compact: compact, fullscreen: fullscreen,
            contentOverflows: nativeContentOverflows && controlFitsAboveActionRow)
    }
    // Uses the host's height cap, not the measured editor, so the control's
    // own lane reservation can never feed back into its visibility.
    private var controlFitsAboveActionRow: Bool {
        maximumUnscrolledEditorHeight >= MessageComposerMetric.expandControlTopInset
            + MessageComposerMetric.expandControlSize
    }
    private var reservesControlLane: Bool { controlVisible }
    private var maximumUnscrolledEditorHeight: CGFloat {
        if fullscreen { return editorViewportHeight }
        let limit = containsEmbed ? MessageComposerMetric.embedTextEditorMaxHeight
            : MessageComposerMetric.collapsedTextEditorMaxHeight
        let inlineReserve: CGFloat = inlineFieldContent == nil ? 0 : measuredInlineHeight + (.spacing2 * 2)
        let hostLimit = maximumFieldHeight.map { max(0, $0 - expandedBottomPadding - inlineReserve) } ?? limit
        return min(limit, hostLimit)
    }
    private var scrollFadeDiagnostic: String {
        #if DEBUG
        return "native-top-fade=\(topFadeActive ? "active" : "inactive");native-layout=\(nativeLayoutDiagnostic)"
        #else
        return ""
        #endif
    }
    private let expandedBottomPadding = MessageComposerMetric.expandedBottomReservedHeight

    private var fieldHeight: CGFloat {
        compact ? compactHeight : expandedMinHeight
    }

    private var fieldMaxHeight: CGFloat {
        guard !compact else { return compactHeight }
        let contentMaximum = containsEmbed
            ? MessageComposerMetric.embedTextFieldMaxHeight + topReservedHeight
            : MessageComposerMetric.expandedMaxHeight + topReservedHeight
        return max(expandedMinHeight, contentMaximum)
    }

    private var containsEmbed: Bool {
        session.controller.document.nodes.contains(where: { $0.kind == "embed" })
    }

    private var intrinsicFieldHeight: CGFloat {
        if compact { return compactHeight }
        if expandedMinHeight > MessageComposerMetric.focusedEmptyHeight {
            return expandedMinHeight
        }
        if containsEmbed {
            return fieldMaxHeight
        }
        return min(
            MessageComposerMetric.collapsedTextFieldMaxHeight + topReservedHeight,
            max(
                MessageComposerMetric.focusedEmptyHeight + topReservedHeight,
                measuredEditorHeight + expandedBottomPadding + topReservedHeight
            )
        )
    }

    private var cornerRadius: CGFloat {
        compact ? compactCornerRadius : 24
    }

    private var shouldShowActionButtons: Bool {
        !compact || showActionButtonsWhenCompact
    }

    private var resolvedFieldHeight: CGFloat {
        MessageComposerMetric.boundedFieldHeight(intrinsicHeight: intrinsicFieldHeight,
            maximumHeight: maximumFieldHeight, compact: compact, fullscreen: fullscreen,
            containsEmbed: containsEmbed, topReservedHeight: topReservedHeight,
            hasInlineContent: inlineFieldContent != nil)
    }

    private var editorViewportHeight: CGFloat {
        let inlineReserve: CGFloat = inlineFieldContent == nil ? 0 : measuredInlineHeight + (.spacing2 * 2)
        return max(0, resolvedFieldHeight - topReservedHeight
            - (compact ? 0 : expandedBottomPadding) - inlineReserve)
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            RoundedRectangle(cornerRadius: cornerRadius)
                .fill(Color.clear)
                .contentShape(RoundedRectangle(cornerRadius: cornerRadius))
                // Recognize empty-field taps behind the editor/action controls.
                // An ancestor recognizer also competes with their real taps.
                .onTapGesture { isFocused.wrappedValue = true }
                .accessibilityElement()
                .accessibilityLabel(AppStrings.chatMessageInput)
                .accessibilityHint(accessibilityHint)
                .accessibilityIdentifier(fieldAccessibilityIdentifier)
                .accessibilityValue(scrollFadeDiagnostic)
                .preference(key: ComposerNativeOverflowPreferenceKey.self, value: nativeContentOverflows)

            VStack(alignment: .leading, spacing: .spacing2) {
                if let inlineFieldContent {
                    inlineFieldContent
                        .padding(.horizontal, compact ? .spacing4 : .spacing4)
                        .padding(.top, compact ? .spacing2 : .spacing4)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                            if abs(measuredInlineHeight - height) > 0.5 { measuredInlineHeight = height }
                        }
                }

                NativeComposerEditorView(
                    session: session,
                    isFocused: isFocused,
                    isEditable: isComposerEditable && workspaceEditorEditable,
                    accessibilityHint: accessibilityHint,
                    measuredHeight: $measuredEditorHeight,
                    topFadeActive: $topFadeActive,
                    reservesControlLane: reservesControlLane,
                    layoutDiagnostic: $nativeLayoutDiagnostic,
                    maximumUnscrolledHeight: maximumUnscrolledEditorHeight,
                    contentOverflows: $nativeContentOverflows,
                    piiDecorations: piiDecorations,
                    onExcludePII: onExcludePII,
                    onSubmit: onSubmit
                )
                .frame(height: editorViewportHeight)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
                .padding(.trailing, rowActionsInset)
                .accessibilityIdentifier(editorIdentifier)
                .onChange(of: ghostVisible, initial: true) { _, visible in
                    session.onTabKey = visible ? { onAcceptGhost(); return true } : nil
                }
                .overlay(alignment: .topLeading) {
                    if ghostVisible, let ghostSuggestion {
                        VStack(alignment: .leading, spacing: .spacing2) {
                            Text(ghostSuggestion)
                                .font(.omP)
                                .foregroundStyle(Color.fontSecondary)
                                .lineLimit(3)
                                .allowsHitTesting(false)
                                .accessibilityIdentifier("composer-ghost-suggestion")
                            HStack(spacing: .spacing3) {
                                Text(AppStrings.composerGhostPressTab)
                                    .font(.omXs)
                                    .foregroundStyle(Color.fontSecondary)
                                    .allowsHitTesting(false)
                                Button(action: onAcceptGhost) {
                                    Text(AppStrings.composerGhostUseSuggestion)
                                        .font(.omXs.weight(.semibold))
                                        .foregroundStyle(Color.buttonPrimary)
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("composer-ghost-use")
                            }
                        }
                        .padding(.horizontal, .spacing4)
                        .padding(.vertical, compact ? .spacing2 : .spacing6)
                        .padding(.trailing, reservesControlLane ? MessageComposerMetric.plaintextControlRightInset : 0)
                        .transition(.opacity)
                    }
                }
                .overlay(alignment: compact ? .center : .topLeading) {
                    if MessageComposerPresentation.showsPlaceholder(
                        markdown: session.canonicalMarkdown,
                        isFocused: isFocused.wrappedValue
                    ) {
                        Text(placeholder)
                            .font(.omP)
                            .foregroundStyle(Color.fontSecondary)
                            .lineLimit(1)
                            .padding(.horizontal, compact && idleFieldContent != nil ? 56 : .spacing4)
                            .padding(.vertical, compact ? 0 : .spacing6)
                            .padding(.trailing, reservesControlLane ? MessageComposerMetric.plaintextControlRightInset : 0)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.top, inlineFieldContent == nil ? 0 : .spacing2)
                .padding(.bottom, compact ? 0 : expandedBottomPadding)
                .frame(maxWidth: .infinity, alignment: compact ? .center : .topLeading)
            }
            // Plaintext shares the top-left row with the icon; only media too
            // wide for that lane needs a separate control-height clearance.
            .padding(.top, topReservedHeight)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                if abs(fieldWidth - width) > 0.5 { fieldWidth = width }
            }
            .frame(maxWidth: .infinity, minHeight: resolvedFieldHeight, alignment: compact ? .center : .topLeading)
            .zIndex(1)

            if shouldShowActionButtons {
                actionButtons()
                    .zIndex(2)
            } else if compact, let idleFieldContent {
                idleFieldContent
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .zIndex(2)
            }

            if let overlayContent {
                ZStack(alignment: .topTrailing) {
                    overlayContent
                }
                    .frame(maxWidth: .infinity, maxHeight: .infinity,
                           alignment: overlayAtBottom ? .bottomTrailing : .topTrailing)
                    .zIndex(3)
            }

        }
        .frame(
            maxWidth: .infinity,
            minHeight: resolvedFieldHeight,
            maxHeight: resolvedFieldHeight
        )
        .background(Color.greyBlue, in: RoundedRectangle(cornerRadius: cornerRadius))
        .shadow(color: .black.opacity(0.08), radius: 12, x: 0, y: 4)
        .overlay(alignment: .topTrailing) {
            if controlVisible, let action = fullscreenControl.action {
                #if canImport(UIKit)
                // A UIKit button has one concrete 44pt AX/hit rectangle, like
                // the UIKit editor. Keep this overlay on the bounded field so
                // inline attachments do not shift the control's top inset.
                NativeComposerFullscreenButton(fullscreen: fullscreen, action: action)
                    .frame(width: MessageComposerMetric.expandControlSize,
                        height: MessageComposerMetric.expandControlSize)
                    .padding(.top, MessageComposerMetric.expandControlTopInset)
                    .padding(.trailing, MessageComposerMetric.expandControlTrailingInset)
                #else
                Button(action: action) {
                    Icon(fullscreen ? "minimize" : "fullscreen", size: 20)
                        .foregroundStyle(LinearGradient.primary)
                        .frame(width: 30, height: 30)
                        .frame(width: MessageComposerMetric.expandControlSize,
                            height: MessageComposerMetric.expandControlSize)
                        .contentShape(.interaction, Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.top, MessageComposerMetric.expandControlTopInset)
                .padding(.trailing, MessageComposerMetric.expandControlTrailingInset)
                .help(Text(fullscreen ? AppStrings.exitFullscreen : AppStrings.enterFullscreen))
                .accessibilityLabel(fullscreen ? AppStrings.exitFullscreen : AppStrings.enterFullscreen)
                .accessibilityIdentifier("message-input-fullscreen-button")
                #endif
            }
        }
        .animation(.easeInOut(duration: 0.25), value: compact)
    }
}

// MARK: - OMToggle
// Web source: Toggle.svelte — 52x32 pill track, 24px white circle thumb
// OFF = grey-30 track, ON = primary gradient (#4867cd->#5a85eb), 0.3s animation
// Track: inset shadow (inset 0 2px 4px rgba(0,0,0,0.2)), simulated via inner stroke overlay
// Thumb: outer shadow (0 2px 4px rgba(0,0,0,0.2))

struct OMToggle: View {
    @Binding var isOn: Bool
    var disabled = false
    var accessibilityIdentifier = ""

    private let trackWidth: CGFloat = 52
    private let trackHeight: CGFloat = 32
    private let thumbSize: CGFloat = 24
    private let thumbPadding: CGFloat = 4

    var body: some View {
        Button {
            guard !disabled else { return }
            withAnimation(.easeInOut(duration: 0.3)) {
                isOn.toggle()
            }
        } label: {
            ZStack(alignment: isOn ? .trailing : .leading) {
                // Track — OFF: grey30 solid, ON: primary gradient
                RoundedRectangle(cornerRadius: trackHeight / 2)
                    .fill(Color.grey30)
                    .overlay(
                        Group {
                            if isOn {
                                RoundedRectangle(cornerRadius: trackHeight / 2)
                                    .fill(LinearGradient.primary)
                            }
                        }
                    )
                    .frame(width: trackWidth, height: trackHeight)
                    // Inset shadow simulation — web CSS: inset 0 2px 4px rgba(0,0,0,0.2)
                    // SwiftUI has no native inset shadow; approximate with inner stroke + blur
                    .overlay(
                        RoundedRectangle(cornerRadius: trackHeight / 2)
                            .stroke(Color.black.opacity(0.15), lineWidth: 1)
                            .blur(radius: 2)
                            .offset(y: 1)
                            .mask(RoundedRectangle(cornerRadius: trackHeight / 2))
                    )

                // Thumb — white circle, outer shadow (0 2px 4px rgba(0,0,0,0.2))
                Circle()
                    .fill(Color.white)
                    .frame(width: thumbSize, height: thumbSize)
                    .shadow(color: .black.opacity(0.2), radius: 2, x: 0, y: 2)
                    .padding(thumbPadding)
            }
        }
        .buttonStyle(.plain)
        .omClickablePointer(enabled: !disabled)
        .opacity(disabled ? 0.5 : 1)
        .allowsHitTesting(!disabled)
        .accessibilityAddTraits(.isToggle)
        .accessibilityValue(isOn ? "On" : "Off")
        .accessibilityIdentifier(accessibilityIdentifier)
    }
}

// MARK: - OMSettingsToggleRow
// Convenience: OMSettingsRow + OMToggle combined in a single row
// Web source: SettingsItem.svelte — padding: 0.75rem 0.625rem = 12pt vert / 10pt horiz, gap: 0.75rem = 12pt

struct OMSettingsToggleRow: View {
    let title: String
    var subtitle: String?
    var subtitleTop: String?
    var icon: String?
    @Binding var isOn: Bool
    var disabled = false
    /// Identifier of the switch itself, so UI tests can read its On/Off value.
    var toggleIdentifier = ""

    var body: some View {
        HStack(spacing: 0) {
            if let icon {
                // 44x44 icon with grey gradient bg (Mode A), colored icon at 50% (22pt)
                Icon(icon, size: 22)
                    .foregroundStyle(Color.fontSecondary)
                    .frame(width: 44, height: 44)
                    .background(
                        LinearGradient(
                            colors: [Color.grey20, Color.grey30],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .clipShape(RoundedRectangle(cornerRadius: .radius4))
                    .padding(.trailing, .spacing6)
            }

            VStack(alignment: .leading, spacing: .spacing1) {
                if let subtitleTop {
                    Text(subtitleTop)
                        .font(.omSmall)
                        .foregroundStyle(Color.grey60)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(title)
                    .font(.omP.weight(.medium))
                    .foregroundStyle(Color.fontPrimary)
                if let subtitle {
                    Text(subtitle)
                        .font(.omXs)
                        .foregroundStyle(Color.fontSecondary)
                        .lineLimit(2)
                }
            }

            Spacer(minLength: .spacing4)

            OMToggle(isOn: $isOn, disabled: disabled, accessibilityIdentifier: toggleIdentifier)
        }
        .padding(.horizontal, .spacing5)
        .padding(.vertical, .spacing2)
        .frame(minHeight: 40)
        .contentShape(Rectangle())
        .clipShape(RoundedRectangle(cornerRadius: .radius3))
        .accessibilityLabel(title)
    }
}

// MARK: - OMDropdown
// Web source: SettingsDropdown.svelte — grey-0 bg, border-radius: 1.5rem=24pt, shadow, chevron
// Padding: 1.0625rem top/bottom (17pt), 1.4375rem left (23pt), 3rem right (48pt) for chevron
// Shadow: 0 4px 4px rgba(0,0,0,0.1) — matches web box-shadow
// Opens a custom overlay list instead of native Picker wheel

struct OMDropdownOption: Identifiable, Equatable {
    let id: String
    let label: String
    var iconName: String?
    var iconText: String?
    var iconAppId: String?

    init(_ id: String, label: String, iconName: String? = nil, iconText: String? = nil, iconAppId: String? = nil) {
        self.id = id
        self.label = label
        self.iconName = iconName
        self.iconText = iconText
        self.iconAppId = iconAppId
    }
}

struct OMDropdown: View {
    let title: String
    let options: [OMDropdownOption]
    @Binding var selection: String
    var disabled = false
    var controlSurface: LinearGradient?
    var controlHeight: CGFloat?

    @State private var isExpanded = false

    private var selectedLabel: String {
        options.first(where: { $0.id == selection })?.label ?? title
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Closed row — shows current selection
            Button {
                guard !disabled else { return }
                withAnimation(.easeInOut(duration: 0.2)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: .spacing4) {
                    if let option = options.first(where: { $0.id == selection }) {
                        optionIcon(option)
                    }
                    Text(selectedLabel)
                        .font(.omP)
                        .fontWeight(.medium)
                        .foregroundStyle(selection.isEmpty ? Color.fontTertiary : Color.fontPrimary)

                    Spacer(minLength: .spacing4)

                    Icon("chevron-down", size: 16)
                        .foregroundStyle(Color.fontTertiary)
                        .rotationEffect(.degrees(isExpanded ? 180 : 0))
                }
                // Padding from SettingsDropdown.svelte: 1.0625rem top/bottom, 1.4375rem left, 3rem right
                // No exact tokens: 17pt ≈ spacing8(16pt), 23pt between spacing12(24) and spacing10(20)
                // Using spacing24=48pt for trailing (exact match for 3rem chevron space)
                .padding(.leading, .spacing12)  // 1.4375rem=23px — closest: spacing12=24pt
                .padding(.trailing, .spacing24) // 3rem=48px — exact: spacing24=48pt
                .padding(.vertical, .spacing8)  // 1.0625rem=17px — closest: spacing8=16pt
                .frame(minHeight: controlHeight)
                .background {
                    if let controlSurface { controlSurface } else { Color.grey0 }
                }
                // border-radius: 1.5rem = 24px — no matching radius token exists (radius7=16, radius8=20)
                .clipShape(RoundedRectangle(cornerRadius: 24)) // 1.5rem from SettingsDropdown.svelte
                .shadow(color: .black.opacity(0.1), radius: 4, x: 0, y: 4)
            }
            // A Button already owns a combined accessibility element. Adding
            // accessibilityElement here creates an Other wrapper on iOS and
            // leaves the actual Button announcing only its selected text.
            .accessibilityLabel(title)
            .accessibilityValue(selectedLabel)
            .buttonStyle(.plain)
            .omClickablePointer()
            .disabled(disabled)
            .opacity(disabled ? 0.5 : 1)

            // Expanded dropdown list
            if isExpanded {
                VStack(spacing: 0) {
                    ForEach(options) { option in
                        Button {
                            selection = option.id
                            withAnimation(.easeInOut(duration: 0.2)) {
                                isExpanded = false
                            }
                        } label: {
                            HStack(spacing: .spacing4) {
                                optionIcon(option)
                                Text(option.label)
                                    .font(.omP)
                                    .foregroundStyle(Color.fontPrimary)

                                Spacer(minLength: .spacing4)

                                if option.id == selection {
                                    Icon("check", size: 16)
                                        .foregroundStyle(Color.buttonPrimary)
                                }
                            }
                            .padding(.horizontal, .spacing6)
                            .padding(.vertical, .spacing4)
                            .contentShape(Rectangle())
                        }
                        .accessibilityLabel(option.label)
                        .accessibilityAddTraits(option.id == selection ? .isSelected : [])
                        .buttonStyle(.plain)
                        .omClickablePointer()
                    }
                }
                .background(Color.grey0)
                // Same 1.5rem = 24pt radius as closed row — matches SettingsDropdown.svelte
                .clipShape(RoundedRectangle(cornerRadius: 24)) // 1.5rem from SettingsDropdown.svelte
                .overlay(
                    RoundedRectangle(cornerRadius: 24) // 1.5rem from SettingsDropdown.svelte
                        .stroke(Color.grey20, lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.1), radius: 4, x: 0, y: 4)
                .padding(.top, .spacing2)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        // Own the group so caller identifiers remain on this container rather
        // than propagating the same label/identifier to every option button.
        .accessibilityElement(children: .contain)
        .help(Text(title))
    }

    @ViewBuilder private func optionIcon(_ option: OMDropdownOption) -> some View {
        if option.iconName != nil || option.iconText != nil {
            Group {
                if let name = option.iconName { Icon(name, size: 16) }
                else if let text = option.iconText { Text(text).font(.omP.weight(.bold)) }
            }
            .foregroundStyle(Color.fontButton)
            .frame(width: 28, height: 28)
            .background(AppIconView.gradient(forAppId: option.iconAppId ?? "workflows"), in: RoundedRectangle(cornerRadius: 4))
            .accessibilityHidden(true)
        }
    }
}

// MARK: - OMSettingsPickerRow
// Convenience: OMSettingsRow label + OMDropdown combined

struct OMSettingsPickerRow: View {
    let title: String
    var subtitle: String?
    var icon: String?
    let options: [OMDropdownOption]
    @Binding var selection: String

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing3) {
            HStack(spacing: 0) {
                if let icon {
                    Icon(icon, size: 22)
                        .foregroundStyle(Color.fontSecondary)
                        .frame(width: 44, height: 44)
                        .background(
                            LinearGradient(
                                colors: [Color.grey20, Color.grey30],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .clipShape(RoundedRectangle(cornerRadius: .radius4))
                        .padding(.trailing, .spacing6)
                }

                VStack(alignment: .leading, spacing: .spacing1) {
                    Text(title)
                        .font(.omP)
                        .fontWeight(.medium)
                        .foregroundStyle(Color.fontPrimary)
                    if let subtitle {
                        Text(subtitle)
                            .font(.omXs)
                            .foregroundStyle(Color.fontSecondary)
                            .lineLimit(2)
                    }
                }
            }

            OMDropdown(title: title, options: options, selection: $selection)
        }
        .padding(.horizontal, .spacing5)
        .padding(.vertical, .spacing2)
        .accessibilityLabel(title)
        .help(Text(title))
    }
}

// MARK: - OMConfirmDialog
// Web source: SettingsConfirmBlock.svelte — overlay card with warning + action buttons
// ZStack overlay, dimming, card with title/message/buttons

struct OMConfirmDialog: View {
    let title: String
    let message: String
    var confirmTitle: String = "Confirm"
    var isDestructive: Bool = false
    let onConfirm: () -> Void
    let onCancel: () -> Void

    var body: some View {
        ZStack {
            Color.black.opacity(0.35)
                .ignoresSafeArea()
                .onTapGesture { onCancel() }

            VStack(spacing: .spacing6) {
                VStack(spacing: .spacing3) {
                    Text(title)
                        .font(.omH3)
                        .fontWeight(.semibold)
                        .foregroundStyle(Color.fontPrimary)
                        .multilineTextAlignment(.center)

                    Text(message)
                        .font(.omSmall)
                        .foregroundStyle(Color.fontSecondary)
                        .multilineTextAlignment(.center)
                }

                HStack(spacing: .spacing4) {
                    Button(action: onCancel) {
                        Text(AppStrings.cancel)
                            .font(.omP)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.fontPrimary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, .spacing4)
                            .background(Color.grey10)
                            .clipShape(RoundedRectangle(cornerRadius: .radius8))
                            .overlay(
                                RoundedRectangle(cornerRadius: .radius8)
                                    .stroke(Color.grey20, lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                    .omClickablePointer()

                    Button(action: onConfirm) {
                        Text(confirmTitle)
                            .font(.omP)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.fontButton)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, .spacing4)
                            .background(isDestructive ? Color.error : Color.buttonPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: .radius8))
                    }
                    .buttonStyle(.plain)
                    .omClickablePointer()
                }
            }
            .padding(.spacing8)
            .background(Color.grey0)
            .clipShape(RoundedRectangle(cornerRadius: .radius8))
            .shadow(color: .black.opacity(0.25), radius: 12, x: 0, y: 4)
            .padding(.horizontal, .spacing12)
        }
    }
}

// MARK: - OMSheet
// Custom bottom sheet — slides up with spring, grey-0 bg, drag handle, close button
// Replaces native .sheet() which renders detent/drag handle chrome

struct OMSheet<Content: View>: View {
    @Binding var isPresented: Bool
    var title: String?
    @ViewBuilder let content: Content

    @State private var dragOffset: CGFloat = 0

    var body: some View {
        if isPresented {
            ZStack(alignment: .bottom) {
                Color.black.opacity(0.35)
                    .ignoresSafeArea()
                    .onTapGesture { dismiss() }

                VStack(spacing: 0) {
                    // Drag handle
                    Capsule()
                        .fill(Color.grey30)
                        .frame(width: 36, height: 5)
                        .padding(.top, .spacing4)
                        .padding(.bottom, .spacing3)

                    // Header with optional title and close button
                    if title != nil {
                        HStack {
                            if let title {
                                Text(title)
                                    .font(.omH3)
                                    .fontWeight(.semibold)
                                    .foregroundStyle(Color.fontPrimary)
                            }

                            Spacer()

                            OMIconButton(icon: "close", label: AppStrings.close) {
                                dismiss()
                            }
                            .accessibilityIdentifier("om-sheet-close")
                        }
                        .padding(.horizontal, .spacing8)
                        .padding(.bottom, .spacing4)
                    }

                    // Content
                    content
                        .padding(.horizontal, .spacing8)
                        .padding(.bottom, .spacing8)
                }
                .background(Color.grey0)
                .clipShape(
                    UnevenRoundedRectangle(
                        topLeadingRadius: .radius8,
                        topTrailingRadius: .radius8
                    )
                )
                .offset(y: dragOffset)
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            if value.translation.height > 0 {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            if value.translation.height > 100 {
                                dismiss()
                            } else {
                                withAnimation(.spring(response: 0.3)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            .animation(.spring(response: 0.35, dampingFraction: 0.85), value: isPresented)
        }
    }

    private func dismiss() {
        withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
            isPresented = false
            dragOffset = 0
        }
    }
}

// MARK: - Original Primitives

struct OMIconButton: View {
    let icon: String
    var label: String
    var size: CGFloat = 36
    var iconSize: CGFloat = 18
    var isProminent = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Icon(icon, size: iconSize)
                .foregroundStyle(isProminent ? Color.fontButton : Color.fontPrimary)
                .frame(width: size, height: size)
                .background(isProminent ? Color.buttonPrimary : Color.grey10)
                .clipShape(RoundedRectangle(cornerRadius: .radius7))
                .overlay(
                    RoundedRectangle(cornerRadius: .radius7)
                        .stroke(isProminent ? Color.clear : Color.grey20, lineWidth: 1)
                )
                .contentShape(RoundedRectangle(cornerRadius: .radius7))
        }
        .buttonStyle(.plain)
        .omClickablePointer()
        .help(Text(label))
        .accessibilityLabel(label)
    }
}

struct OMSettingsPage<Content: View>: View {
    @Environment(\.omSettingsScrollOffsetHandler) private var scrollOffsetHandler
    let title: String
    var subtitle: String?
    var trailing: AnyView?
    var showsHeader = true
    var showsFooter = true
    var contentHorizontalPadding: CGFloat = .spacing5
    var contentVerticalSpacing: CGFloat = .spacing8
    var scrollAccessibilityIdentifier: String?
    /// Short text-entry forms pass false. When the keyboard leaves a compact
    /// (landscape) panel no visible rows, a lazy stack unloads the focused
    /// field, which drops focus and dismisses the keyboard mid-entry.
    var lazyContent = true
    @ViewBuilder let content: Content

    init(
        title: String,
        subtitle: String? = nil,
        trailing: AnyView? = nil,
        showsHeader: Bool = true,
        showsFooter: Bool = true,
        contentHorizontalPadding: CGFloat = .spacing5,
        contentVerticalSpacing: CGFloat = .spacing8,
        scrollAccessibilityIdentifier: String? = nil,
        lazyContent: Bool = true,
        @ViewBuilder content: () -> Content
    ) {
        self.title = title
        self.subtitle = subtitle
        self.trailing = trailing
        self.showsHeader = showsHeader
        self.showsFooter = showsFooter
        self.contentHorizontalPadding = contentHorizontalPadding
        self.contentVerticalSpacing = contentVerticalSpacing
        self.scrollAccessibilityIdentifier = scrollAccessibilityIdentifier
        self.lazyContent = lazyContent
        self.content = content()
    }

    var body: some View {
        GeometryReader { pageFrame in
            // In short panels, the page title belongs to the scrollable content.
            // Fixed shell/parent headers must never consume the entire body height.
            let scrollsHeader = pageFrame.size.height < 240
            VStack(spacing: 0) {
                if showsHeader && !scrollsHeader {
                    pageHeader
                }

                ScrollView {
                    pageStack {
                        if showsHeader && scrollsHeader {
                            pageHeader.padding(.horizontal, -contentHorizontalPadding)
                        }

                        content

                        if showsFooter {
                            OMSettingsFooter()
                        }
                    }
                    .padding(.horizontal, contentHorizontalPadding)
                    .padding(.bottom, .spacing16)
                }
                .onScrollGeometryChange(for: CGFloat.self) { geometry in
                    min(80, max(0, geometry.contentOffset.y + geometry.contentInsets.top))
                } action: { _, offset in
                    scrollOffsetHandler.callback?(offset)
                }
                .modifier(OMSettingsScrollIdentity(identifier: scrollAccessibilityIdentifier))
                .scrollContentBackground(.hidden)
                .background(Color.grey20)
            }
            .background(Color.grey20)
        }
    }

    @ViewBuilder
    private func pageStack<Rows: View>(@ViewBuilder rows: () -> Rows) -> some View {
        if lazyContent {
            LazyVStack(alignment: .leading, spacing: contentVerticalSpacing, content: rows)
        } else {
            VStack(alignment: .leading, spacing: contentVerticalSpacing, content: rows)
        }
    }

    private var pageHeader: some View {
        HStack(alignment: .center, spacing: .spacing4) {
            VStack(alignment: .leading, spacing: .spacing1) {
                Text(title)
                    .font(.omH2)
                    .fontWeight(.semibold)
                    .foregroundStyle(Color.fontPrimary)
                if let subtitle {
                    Text(subtitle)
                        .font(.omSmall)
                        .foregroundStyle(Color.fontSecondary)
                }
            }
            Spacer(minLength: .spacing4)
            if let trailing {
                trailing
            }
        }
        .padding(.horizontal, .spacing8)
        .padding(.top, .spacing8)
        .padding(.bottom, .spacing6)
        .background(Color.grey20)
    }
}

// Attach an identity to the actual scrolling control without renaming its
// surrounding page or inheriting an ancestor container's identifier.
private struct OMSettingsScrollIdentity: ViewModifier {
    let identifier: String?

    func body(content: Content) -> some View {
        if let identifier {
            content.accessibilityIdentifier(identifier)
        } else {
            content
        }
    }
}

struct OMSettingsFooter: View {
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing8) {
            footerSection(LocalizationManager.shared.text("footer.sections.events")) {
                footerLink(LocalizationManager.shared.text("settings.luma"), url: "https://luma.com/openmates")
                footerLink(LocalizationManager.shared.text("settings.eventbrite"), url: "https://www.eventbrite.com/o/121655417243")
                footerLink(LocalizationManager.shared.text("settings.meetup"), url: "https://www.meetup.com/openmates-meetup-group/")
            }

            footerSection(LocalizationManager.shared.text("footer.sections.for_everyone")) {
                footerLink(LocalizationManager.shared.text("settings.instagram"), url: "https://instagram.com/openmates")
                footerLink(LocalizationManager.shared.text("common.discord"), url: "https://discord.gg/openmates")
                footerLink(LocalizationManager.shared.text("settings.bluesky"), url: "https://bsky.app/profile/openmates.org")
                footerLink(LocalizationManager.shared.text("settings.mastodon"), url: "https://mastodon.social/@openmates")
                footerLink(LocalizationManager.shared.text("settings.pixelfed"), url: "https://pixelfed.social/openmates")
            }

            footerSection(LocalizationManager.shared.text("footer.sections.for_developers")) {
                footerLink(LocalizationManager.shared.text("settings.api_docs"), url: "\(ServerProfile.current().apiBaseURL.absoluteString)/docs")
                footerLink(LocalizationManager.shared.text("common.github"), url: "https://github.com/OpenMates/OpenMates")
                footerLink(LocalizationManager.shared.text("settings.signal"), url: "https://signal.me/#eu/openmates")
            }

            footerSection(LocalizationManager.shared.text("common.contact")) {
                footerLink(LocalizationManager.shared.text("common.email"), url: "mailto:hello@openmates.org")
            }

            footerSection(LocalizationManager.shared.text("common.legal")) {
                footerLink(AppStrings.imprint, url: "https://openmates.org/imprint")
                footerLink(AppStrings.privacyPolicy, url: "https://openmates.org/privacy")
                footerLink(AppStrings.termsOfService, url: "https://openmates.org/terms")
            }

            footerSection("App version") {
                Text("v\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0")")
                    .font(.omSmall)
                    .foregroundStyle(Color.grey50)
                    .padding(.vertical, .spacing3)
            }
        }
        .padding(.top, .spacing32 + .spacing20)
        .padding(.horizontal, .spacing5)
        .padding(.bottom, .spacing8)
    }

    private func footerSection<Content: View>(
        _ title: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .font(.omSmall.weight(.semibold))
                .foregroundStyle(Color.fontSecondary)
                .padding(.vertical, .spacing3)
            content()
        }
    }

    private func footerLink(_ title: String, url: String) -> some View {
        Button {
            if let target = URL(string: url) {
                openURL(target)
            }
        } label: {
            Text(title)
                .font(.omSmall)
                .foregroundStyle(Color.grey50)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, .spacing3)
        }
        .buttonStyle(.plain)
        .omClickablePointer()
    }
}

struct OMSettingsSection<Content: View>: View {
    let title: String?
    let icon: String
    @ViewBuilder let content: Content

    init(_ title: String? = nil, icon: String = "settings", @ViewBuilder content: () -> Content) {
        self.title = title
        self.icon = icon
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing3) {
            if let title {
                OMSettingsSectionHeading(title: title, icon: icon)
            }

            VStack(spacing: 0) {
                content
            }
        }
    }
}

struct OMSettingsSectionHeading: View {
    let title: String
    var icon: String = "settings"

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing4) {
            HStack(spacing: .spacing6) {
                Icon(icon, size: 22)
                    .foregroundStyle(LinearGradient.primary)
                    .frame(width: 44, height: 44)

                Text(title)
                    .font(.omP.weight(.bold))
                    .foregroundStyle(Color.fontPrimary)
            }

            RoundedRectangle(cornerRadius: 11)
                .fill(LinearGradient.primary)
                .frame(height: 4)
        }
        .padding(.horizontal, .spacing5)
        .padding(.top, .spacing12)
        .padding(.bottom, .spacing8)
    }
}

// Web source: SettingsItem.svelte (top-level) — .menu-item with .settings-icon
// Icon container: 44x44, radius-4 (10pt), icon at 50% (22pt), margin-end 12px
// Mode B (.has-bg): gradient bg + white icon. Mode A (no .has-bg): grey gradient bg + colored icon
// Row: padding 5px 10px, min-height 40px, border-radius radius-3 (8pt)
// Hover: background-color grey-10

struct OMSettingsRow: View {
    let title: String
    var subtitle: String?
    var subtitleTop: String?
    var subtitleBottom: String?
    var icon: String?
    var iconGradient: LinearGradient?
    var plainIcon = false
    // Optional SettingsItem Lucide renderer. Existing rows retain Icon(assetName).
    var iconContent: AnyView? = nil
    var iconAccessibilityIdentifier: String?
    var titleLineLimit: Int?
    var value: String?
    var creditsDisplay: String? = nil
    // Opt-in for SettingsItem's unweighted bottom subtitle; existing callers retain their style.
    var subtitleBottomWeight: Font.Weight = .medium
    var isDestructive = false
    var showsChevron = true
    var accessibilityIdentifier: String?
    var action: () -> Void

    var body: some View {
        Group {
            if let accessibilityIdentifier {
                rowButton.accessibilityIdentifier(accessibilityIdentifier)
            } else {
                rowButton
            }
        }
    }

    private var rowButton: some View {
        Button(action: action) {
            rowContent
        }
        .buttonStyle(.plain)
        .omClickablePointer()
        .clipShape(RoundedRectangle(cornerRadius: .radius3)) // border-radius: var(--radius-3)
        .accessibilityLabel([subtitleTop, title, subtitleBottom].compactMap { $0 }.joined(separator: "\n"))
        .help(Text(title))
    }

    private var rowContent: some View {
        HStack(spacing: 0) {
            if let icon {
                // .icon-container: 44x44, margin-inline-end 12px, flex-shrink 0
                // .settings-icon: 44x44, radius-4 (10pt)
                // Mode B (.has-bg): gradient bg, white icon at 50% (22pt)
                // Mode A (no .has-bg): grey-20→grey-30 gradient bg, colored icon at 50% (22pt)
                Group {
                    if let iconContent { iconContent }
                    else { Icon(icon, size: 22) }
                }
                    .foregroundStyle(plainIcon ? AnyShapeStyle(iconGradient ?? LinearGradient.primary) : AnyShapeStyle(Color.white))
                    .frame(width: 44, height: 44)
                    .background(plainIcon ? LinearGradient(colors: [Color.grey20, Color.grey30], startPoint: .topLeading, endPoint: .bottomTrailing) : isDestructive ? LinearGradient.appNews : iconGradient ?? LinearGradient.primary)
                    .clipShape(RoundedRectangle(cornerRadius: .radius4))
                    .accessibilityLabel(icon)
                    .accessibilityIdentifier(iconAccessibilityIdentifier ?? "settings-row-icon-\(icon)")
                    .padding(.trailing, .spacing6) // margin-inline-end: 12px
            }

            VStack(alignment: .leading, spacing: .spacing1) {
                if let subtitleTop {
                    Text(subtitleTop).font(.omSmall.weight(.medium)).foregroundStyle(Color.grey60)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(title)
                    .font(.omP.weight(.medium))
                    .foregroundStyle(isDestructive ? AnyShapeStyle(Color.error) : AnyShapeStyle(LinearGradient.primary))
                    .lineLimit(titleLineLimit)
                    .truncationMode(.tail)
                if let subtitleBottom {
                    Text(subtitleBottom).font(.omSmall.weight(subtitleBottomWeight)).foregroundStyle(Color.grey60)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let subtitle {
                    Text(subtitle)
                        .font(.omXs)
                        .foregroundStyle(Color.fontSecondary)
                        .lineLimit(2)
                }
            }

            Spacer(minLength: .spacing4)

            if let creditsDisplay {
                OMSettingsCreditsDisplay(value: creditsDisplay)
            } else if let value {
                Text(value)
                    .font(.omSmall)
                    .foregroundStyle(Color.fontSecondary)
                    .lineLimit(1)
            }

            if showsChevron {
                Icon("chevron-right", size: 16)
                    .foregroundStyle(Color.fontTertiary)
            }
        }
        // padding: 5px 10px (top/bottom 5pt, left/right 10pt)
        .padding(.horizontal, .spacing5) // 10px
        .padding(.vertical, .spacing2)   // web: 5px, closest token: spacing2 (4pt)
        .frame(minHeight: 40)            // min-height: 40px
        .contentShape(Rectangle())
    }
}

// Explicit SettingsItem roles preserve existing static-row callers by default.
enum OMSettingsStaticRowAppearance: Equatable { case heading, information }

struct OMSettingsStaticRow: View {
    let title: String
    let value: String
    var subtitleTop: String?
    var subtitleBottom: String? = nil
    var icon: String?
    var creditsDisplay: String? = nil
    var appearance: OMSettingsStaticRowAppearance? = nil

    var body: some View {
        HStack(spacing: 0) {
            if let icon {
                Icon(icon, size: 22)
                    .foregroundStyle(appearance == .heading ? AnyShapeStyle(Color.white)
                        : appearance == .information ? AnyShapeStyle(LinearGradient.primary) : AnyShapeStyle(Color.fontSecondary))
                    .frame(width: 44, height: 44)
                    .background(appearance == .heading ? LinearGradient.primary :
                        LinearGradient(
                            colors: [Color.grey20, Color.grey30],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .clipShape(RoundedRectangle(cornerRadius: .radius4))
                    .padding(.trailing, .spacing6)
            }
            VStack(alignment: .leading, spacing: .spacing1) {
                if let subtitleTop {
                    Text(subtitleTop)
                        .font(.omSmall)
                        .foregroundStyle(Color.grey60)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(title)
                    .font(.omP.weight(appearance == .heading ? .semibold : appearance == .information ? .medium : .regular))
                    .foregroundStyle(Color.fontPrimary)
                if let subtitleBottom {
                    Text(subtitleBottom).font(.omSmall.weight(appearance == nil ? .medium : .regular)).foregroundStyle(Color.grey60)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer()
            if let creditsDisplay {
                OMSettingsCreditsDisplay(value: creditsDisplay)
            } else if !value.isEmpty {
                Text(value)
                    .font(.omSmall)
                    .foregroundStyle(Color.fontSecondary)
            }
        }
        .padding(.horizontal, .spacing5)
        .padding(.vertical, .spacing2)
        .frame(minHeight: 40)
    }
}

struct OMSegmentedControl<Option: Hashable>: View {
    struct Item: Identifiable {
        let id: Option
        let title: String
    }

    let items: [Item]
    @Binding var selection: Option

    var body: some View {
        HStack(spacing: .spacing2) {
            ForEach(items) { item in
                Button {
                    selection = item.id
                } label: {
                    Text(item.title)
                        .font(.omSmall)
                        .fontWeight(selection == item.id ? .semibold : .regular)
                        .foregroundStyle(selection == item.id ? Color.fontButton : Color.fontPrimary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, .spacing4)
                        .background(selection == item.id ? Color.buttonPrimary : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: .radius5))
                }
                .buttonStyle(.plain)
                .omClickablePointer()
            }
        }
        .padding(.spacing2)
        .background(Color.grey10)
        .clipShape(RoundedRectangle(cornerRadius: .radius7))
        .overlay(
            RoundedRectangle(cornerRadius: .radius7)
                .stroke(Color.grey20, lineWidth: 1)
        )
    }
}

// Shared full-width Save/Cancel surface below the editor; host actions keep
// ownership of flush, draft retention and focus dismissal.
struct ComposerDismissLabel: View {
    let title: String
    var body: some View {
        Text(title)
            .font(.omSmall).fontWeight(.medium)
            .foregroundStyle(Color.fontSecondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, .spacing3)
            .background(Color.grey10, in: RoundedRectangle(cornerRadius: .radiusFull))
            .overlay(RoundedRectangle(cornerRadius: .radiusFull).stroke(Color.grey30, lineWidth: 1))
            .contentShape(Rectangle())
    }
}
