// Shared compact chrome for every content embed fullscreen (Docs, Sheets, Code,
// Design, websites, news, events, media, ...): the flush app tile, the fixed
// 56pt top bar with title, More, Edit and Close, and the sticky follow-up
// composer. App skill and search embeds keep the large EmbedFullscreenHeader.
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/UnifiedEmbedFullscreen.svelte (compactHeader)
//          frontend/packages/ui/src/components/embeds/EmbedTopBar.svelte (.inline, close/edit row)
//          frontend/packages/ui/src/components/embeds/CompactEmbedIdentity.svelte
//          frontend/packages/ui/src/components/HeaderActionMenu.svelte (compactMoreOnly, reportInMenu)
//          frontend/packages/ui/src/components/embeds/EmbedFollowupComposer.svelte
//          frontend/packages/public-site/src/components/results/EmbedPreviewCorner.svelte
// CSS:     EmbedTopBar.svelte <style>: .embed-top-bar.inline (min-height 56px, padding 0 spacing-6 0 0,
//          grey-0 background, 1px grey-25 bottom border); CompactEmbedIdentity: gap spacing-4,
//          title font-size-small 700 ellipsis, subtitle font-size-xs font-tertiary, opacity 160ms;
//          EmbedPreviewCorner: 44px tile, border-bottom-right-radius 22px, 21px icon in font-button
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift, TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/shared-embed-fullscreen/specification.yml
// Assertions: shared-embed-fullscreen.content, shared-embed-fullscreen.article, shared-embed-fullscreen.menu, shared-embed-fullscreen.followup
// Specification: specifications/features/projects/specification.yml
// Assertions: projects.agentic.card-opens-project-file

import SwiftUI

// MARK: - Strings (existing web keys)

extension AppStrings {
    static var embedFollowupPlaceholder: String { LocalizationManager.shared.text("apps_workspace.followup_placeholder") }
}

// MARK: - Renderer contributions

/// One header action a fullscreen renderer adds to the shared chrome (web
/// `headerActions` snippet, `onEdit`). Equality ignores the closure; renderers
/// bump `revision` when the closure's captured target changes.
struct EmbedChromeAction: Identifiable, Equatable {
    let id: String
    let icon: String
    let label: String
    var active = false
    var disabled = false
    var busy = false
    var flipsIcon = false
    var revision = 0
    let perform: () -> Void

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.icon == rhs.icon && lhs.flipsIcon == rhs.flipsIcon && lhs.label == rhs.label && lhs.active == rhs.active
            && lhs.disabled == rhs.disabled && lhs.busy == rhs.busy && lhs.revision == rhs.revision
    }
}

/// What a renderer publishes to the chrome: Edit beside Close, extra More
/// actions (exports), and whether Share is hidden (web `showShare={!editing}`).
struct EmbedChromeContribution: Equatable {
    var edit: EmbedChromeAction?
    var menuActions: [EmbedChromeAction] = []
    var hidesShare = false
}

struct EmbedChromeContributionKey: PreferenceKey {
    static var defaultValue: EmbedChromeContribution { EmbedChromeContribution() }
    static func reduce(value: inout EmbedChromeContribution, nextValue: () -> EmbedChromeContribution) {
        let next = nextValue()
        value.edit = next.edit ?? value.edit
        value.menuActions += next.menuActions
        value.hidesShare = value.hidesShare || next.hidesShare
    }
}

/// Article renderers (news, website) publish the large heading's bottom edge in
/// the fullscreen coordinate space; the bar shows its compact title only after
/// that heading scrolled under the bar (web `readingTitleVisible`).
struct EmbedArticleHeadingBottomKey: PreferenceKey {
    static let defaultValue: CGFloat? = nil
    static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) { value = nextValue() ?? value }
}

extension View {
    func embedChrome(_ contribution: EmbedChromeContribution) -> some View {
        preference(key: EmbedChromeContributionKey.self, value: contribution)
    }

    /// Marks this view as the article's large heading for the compact title fade.
    func embedArticleHeading() -> some View {
        background {
                GeometryReader { proxy in
                    Color.clear.preference(key: EmbedArticleHeadingBottomKey.self,
                                           value: proxy.frame(in: .named("embed-fullscreen-coordinate")).maxY)
                }
            }
    }
}

// MARK: - Classification

enum EmbedChromeKind {
    /// Web `compactHeader`: content embeds get the compact bar; app skill use,
    /// search results and catalog (apps) presentations keep the large banner.
    static func usesCompactHeader(_ embed: EmbedRecord, hasCustomPresentation: Bool) -> Bool {
        if hasCustomPresentation || embed.isAppSkillUse { return false }
        if HostingEmbedKind.isSearch(embed) || MapsSearchEmbedKind.isSearch(embed)
            || TravelSearchPresentation.isSearch(embed) || ProjectReferenceEmbedModel.isReference(embed) { return false }
        switch EmbedType.normalized(rawValue: embed.type) {
        case .webSearch, .imagesSearch, .newsSearch, .videosSearch, .codeRepoSearch, .electronicsSearch, .healthSearch:
            return false
        default:
            return true
        }
    }

    /// Web passes `article` to ResultEmbedFullscreen for news and websites.
    static func isArticle(_ embed: EmbedRecord) -> Bool {
        switch EmbedType.normalized(rawValue: embed.type) {
        case .webWebsite: return true
        default: return false
        }
    }
}

// MARK: - Preview corner

/// EmbedPreviewCorner: app colored tile with only its bottom trailing corner
/// rounded. Previews place it absolutely top-left; the fullscreen bar places
/// it flush in its top-left corner.
struct EmbedPreviewCorner: View {
    /// `.embed-preview-corner` width and height (44px).
    static let defaultSize: CGFloat = 44
    let appId: String
    let icon: String
    var size: CGFloat = Self.defaultSize

    var body: some View {
        AppGradientBackground(appId: appId)
            .frame(width: size, height: size)
            .overlay {
                Icon(icon, size: size * 21 / 44)
                    .foregroundStyle(Color.fontButton)
            }
            .clipShape(.rect(bottomTrailingRadius: size / 2))
            .accessibilityHidden(true)
            .accessibilityIdentifier("embed-preview-corner")
    }
}

// MARK: - Compact top bar

struct EmbedCompactTopBar: View {
    let appId: String
    let icon: String
    let title: String
    let subtitle: String?
    let titleVisible: Bool
    /// Ordered More entries (web compact More: report, share, PII, Enhance, type actions).
    let menuActions: [EmbedChromeAction]
    let edit: EmbedChromeAction?
    /// Web `EmbedTopBar` round "Open in Project" button beside Close (bars of 560pt and wider; More entry below).
    var project: EmbedChromeAction? = nil
    @Binding var moreOpen: Bool
    let onClose: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let height: CGFloat = 56

    var body: some View {
        HStack(alignment: .center, spacing: .spacing4) {
            EmbedPreviewCorner(appId: appId, icon: icon)
                .frame(maxHeight: .infinity, alignment: .top)
            VStack(alignment: .leading, spacing: 0) {
                Text(title)
                    .font(.omSmall).fontWeight(.bold)
                    .foregroundStyle(Color.fontPrimary)
                    .lineLimit(1).truncationMode(.tail)
                    .accessibilityIdentifier("embed-header-title")
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.omXs)
                        .foregroundStyle(Color.fontTertiary)
                        .lineLimit(1).truncationMode(.tail)
                        .accessibilityIdentifier("embed-header-subtitle")
                }
            }
            .opacity(titleVisible ? 1 : 0)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.16), value: titleVisible)
            .accessibilityHidden(!titleVisible)
            .layoutPriority(-1)
            .frame(maxWidth: .infinity, alignment: .leading)

            HStack(spacing: .spacing4) {
                if !menuActions.isEmpty { moreButton }
                if let edit { editButton(edit) }
                if let project {
                    EmbedHeaderActionPill(icon: project.icon, label: project.label, showsLabel: false, headerFrame: .zero,
                                          active: false, inMenu: false) {
                        moreOpen = false
                        project.perform()
                    }
                    .accessibilityIdentifier(EmbedCompactMoreMenu.identifier(for: project.id))
                }
                EmbedHeaderActionPill(icon: "close", label: AppStrings.close, showsLabel: false, headerFrame: .zero,
                                      active: false, inMenu: false) {
                    moreOpen = false
                    onClose()
                }
                .accessibilityIdentifier("embed-minimize")
            }
            .fixedSize()
        }
        .padding(.trailing, .spacing6)
        .frame(height: Self.height)
        .frame(maxWidth: .infinity)
        .background(Color.grey0)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.grey25).frame(height: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("embed-compact-top-bar")
        .onKeyPress(.escape) {
            guard moreOpen else { return .ignored }
            moreOpen = false
            return .handled
        }
    }

    private var moreButton: some View {
        EmbedHeaderActionPill(icon: "more", label: LocalizationManager.shared.text("common.more_actions"),
                              showsLabel: false, headerFrame: .zero, active: moreOpen, inMenu: false) {
            moreOpen.toggle()
        }
        .accessibilityIdentifier("embed-more-button")
        .accessibilityValue(moreOpen ? "expanded" : "collapsed")
    }

    private func editButton(_ edit: EmbedChromeAction) -> some View {
        Button(action: { moreOpen = false; edit.perform() }) {
            Group {
                if edit.busy {
                    ProgressView().controlSize(.small).frame(width: 25, height: 25)
                } else {
                    Icon(edit.icon, size: 25)
                        .foregroundStyle(edit.active ? AnyShapeStyle(Color.fontButton) : AnyShapeStyle(LinearGradient.primary))
                }
            }
            .padding(.spacing4)
            .background(edit.active ? AnyShapeStyle(LinearGradient.primary) : AnyShapeStyle(Color.grey10))
            .clipShape(Capsule())
            .contentShape(Capsule())
            .shadow(color: .black.opacity(0.15), radius: 8, x: 0, y: 2)
        }
        .buttonStyle(.plain)
        .disabled(edit.disabled || edit.busy)
        .help(Text(edit.label))
        .accessibilityLabel(edit.label)
        .accessibilityAddTraits(edit.active ? .isSelected : [])
        .accessibilityIdentifier("embed-\(edit.id)-button")
    }
}

/// The More dropdown, anchored under the bar's trailing edge (HeaderActionMenu
/// compact page: min-width min(190px), max-width min(260px)).
struct EmbedCompactMoreMenu: View {
    let actions: [EmbedChromeAction]
    @Binding var moreOpen: Bool

    /// Keeps the existing automation ids (web test ids `embed-next`, `embed-previous`).
    static func identifier(for id: String) -> String {
        switch id {
        case "next", "previous": return "embed-\(id)"
        case "open-in-project": return "embed-open-in-project"
        default: return id.hasPrefix("hosting-view-") ? id : "embed-\(id)-button"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing4) {
            ForEach(actions) { action in
                EmbedHeaderActionPill(icon: action.icon, label: action.label, showsLabel: true, headerFrame: .zero,
                                      active: action.active, inMenu: true, busy: action.busy,
                                      flipsIcon: action.flipsIcon) {
                    moreOpen = false
                    action.perform()
                }
                .disabled(action.disabled)
                .accessibilityIdentifier(Self.identifier(for: action.id))
            }
        }
        .frame(minWidth: 190, maxWidth: 260, alignment: .leading)
        .padding(.spacing4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("embed-more-actions")
    }
}

// MARK: - Follow-up composer

/// Set by embed content while its own text input has focus (Design text layer),
/// so the fullscreen hides the follow-up composer for that time.
struct EmbedContentTextEditingKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// EmbedFollowupComposer: the sticky "Ask a follow-up" input at the bottom of
/// every content fullscreen. The host submits the selected embed with the question.
struct EmbedFollowupComposer: View {
    let embedID: String
    let onSubmit: (String) async -> Bool
    @State private var text = ""
    @State private var submitting = false

    var body: some View {
        WorkspacePromptComposerView(
            text: $text,
            placeholder: AppStrings.embedFollowupPlaceholder,
            submitLabel: AppStrings.send,
            submittingLabel: AppStrings.sendingMessage,
            disabled: submitting, submitting: submitting,
            identifier: "embed-followup-composer",
            inputIdentifier: "embed-followup-input",
            submitIdentifier: "embed-followup-submit",
            micIdentifier: "embed-followup-mic",
            onSubmit: { value in
                let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty, !submitting else { return }
                submitting = true
                Task { @MainActor in
                    defer { submitting = false }
                    if await onSubmit(trimmed) { text = "" }
                }
            },
            onMic: {}
        )
        .padding(.spacing6)
        .background(Color.grey20)
        .onChange(of: embedID) { _, _ in text = "" }
    }

}

extension EmbedRecord {
    /// An existing stored reference carries no plaintext or duplicate embed bundle.
    @MainActor var fullscreenFollowupReference: ComposerPendingEmbed? {
        guard status == .finished, UUID(uuidString: id) != nil,
              !isAppSkillUse, !type.hasPrefix("app:") else { return nil }
        let kind = EmbedType.normalized(rawValue: type)?.rawValue ?? type
        return ComposerPendingEmbed(id: id, type: kind, referenceType: kind, status: status.rawValue,
            content: nil, textPreview: nil, record: self, localData: nil, filename: "",
            size: 0, piiMappings: [], storageDisposition: .existingStoredReference(.current))
    }
}

extension AppStrings {
    static var embedAddToCalendar: String { LocalizationManager.shared.text("calendar_event.add") }
    /// Web `embeds.open_in_project` (CodeEmbedFullscreen header CTA).
    static var embedOpenInProject: String { LocalizationManager.shared.text("embeds.open_in_project") }
}

/// Source action shown under the compact bar for non-article content
/// (web passes `embedHeaderCta` to UnifiedEmbedFullscreen; primary button).
struct EmbedCompactCTAButton: View {
    let cta: EmbedHeaderCTA

    var body: some View {
        Button(action: cta.action) {
            Text(cta.title)
                .font(.omP).fontWeight(.medium)
                .foregroundStyle(Color.fontButton)
                .lineLimit(1).minimumScaleFactor(0.78)
                .padding(.horizontal, .spacing12)
                .padding(.vertical, .spacing6)
                .background(Color.buttonPrimary)
                .clipShape(RoundedRectangle(cornerRadius: .radius7))
                .shadow(color: .black.opacity(0.25), radius: 4, x: 0, y: 4)
        }
        .buttonStyle(.plain)
        .help(Text(cta.title))
        .accessibilityLabel(cta.title)
        .accessibilityIdentifier(cta.accessibilityIdentifier ?? "embed-header-cta")
    }
}

enum EmbedHeaderActionPolicy {
    static func usesMore(width: CGFloat, actionCount: Int, hasShare: Bool = true) -> Bool {
        actionCount + (hasShare && width < 460 ? 1 : 0) >= 2
    }
    static func reportShowsLabel(width: CGFloat) -> Bool { width >= 640 }
    /// Web `EmbedTopBar` `PROJECT_ACTION_MIN_WIDTH`: below 560 Open in Project is an entry in More.
    static func projectActionBesideClose(width: CGFloat) -> Bool { width >= 560 }
    static func menuWidth(toolbar: CGRect, anchor: CGRect) -> CGFloat {
        guard !toolbar.isEmpty, !anchor.isEmpty else { return 0 }
        // The toolbar includes its16pt outer padding; HeaderActionMenu's root
        // starts inside that padding. Reserve its8pt shadow clearance before
        // compensating for the left-anchored1.08 hover transform.
        return max(0, (toolbar.maxX - 16 - anchor.minX - 8) / 1.08)
    }
    static func overlaps(control: CGRect, header: CGRect) -> Bool {
        !header.isEmpty && control.intersects(header) && control.intersection(header).width > 0 && control.intersection(header).height > 0
    }
}
