// The slides editor shown in place of the deck while editing (web SlidesEditor.svelte
// with SlidesEditorToolbar.svelte and SlidesEditorStrip.svelte). Same layout and
// controls as web: the toolbar (undo, redo, add text, notes toggle; for a
// selection delete, bring forward, send backward; for text the size stepper,
// bold, alignment cycle and colour popover; the save status at the end), the
// editable slide (SlidesEditorCanvas: select, drag, resize, type in place), the
// speaker notes panel and the slide strip with its add button and slide actions.
// The fullscreen header check mark is the Done action, so the editor shows none.
// Specification: specifications/features/embed-user-edits/specification.yml
// Assertions: embed-user-edits.edit.next-version, embed-user-edits.header.edit-save-button
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/slides/SlidesEditor.svelte
//          frontend/packages/ui/src/components/embeds/slides/SlidesEditorToolbar.svelte
//          frontend/packages/ui/src/components/embeds/slides/SlidesEditorStrip.svelte
// CSS:     SlidesEditor.svelte <style>: .slides-editor, .slides-editor-save, .slides-editor-retry,
//          .slides-editor-stage-wrap, .slides-editor-notes; SlidesEditorToolbar.svelte <style>:
//          .slides-editor-toolbar, .slides-editor-divider, .slides-editor-size-input, .slides-editor-popover,
//          .slides-editor-swatch; SlidesEditorStrip.svelte <style>: .slides-editor-thumb, .slides-editor-slide-actions
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift, TypographyTokens.generated.swift,
//          GradientTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI

extension AppStrings {
    private static func slidesEditor(_ suffix: String) -> String {
        LocalizationManager.shared.text("embeds.slides_editor_\(suffix)")
    }
    static var slidesEditorToolbar: String { slidesEditor("toolbar") }
    static var slidesEditorSelectionTools: String { slidesEditor("selection_tools") }
    static var slidesEditorUndo: String { slidesEditor("undo") }
    static var slidesEditorRedo: String { slidesEditor("redo") }
    static var slidesEditorAddText: String { slidesEditor("add_text") }
    static var slidesEditorBringForward: String { slidesEditor("bring_forward") }
    static var slidesEditorSendBackward: String { slidesEditor("send_backward") }
    static var slidesEditorNewText: String { slidesEditor("new_text") }
    static var slidesEditorElement: String { slidesEditor("element") }
    static var slidesEditorTextBox: String { slidesEditor("text_box") }
    static var slidesEditorFontSize: String { slidesEditor("font_size") }
    static var slidesEditorSmaller: String { slidesEditor("smaller") }
    static var slidesEditorLarger: String { slidesEditor("larger") }
    static var slidesEditorBold: String { slidesEditor("bold") }
    static var slidesEditorAlign: String { slidesEditor("align") }
    static func slidesEditorAlignValue(_ align: String) -> String { slidesEditor("align_\(align)") }
    static var slidesEditorColor: String { slidesEditor("color") }
    static func slidesEditorColorName(_ token: String) -> String {
        slidesEditor("color_\(token.replacingOccurrences(of: "-", with: "_"))")
    }
    static var slidesEditorCustomColor: String { slidesEditor("custom_color") }
    static var slidesEditorSlideActions: String { slidesEditor("slide_actions") }
    static var slidesEditorAddSlide: String { slidesEditor("add_slide") }
    static var slidesEditorDuplicateSlide: String { slidesEditor("duplicate_slide") }
    static var slidesEditorDeleteSlide: String { slidesEditor("delete_slide") }
    static var slidesEditorMoveLeft: String { slidesEditor("move_left") }
    static var slidesEditorMoveRight: String { slidesEditor("move_right") }
    static var slidesEditorNotesPlaceholder: String { slidesEditor("notes_placeholder") }
    static var slidesEditorChangeFailed: String { slidesEditor("change_failed") }
    static var slidesEditorSaving: String { slidesEditor("saving") }
    static var slidesEditorSaveFailed: String { slidesEditor("save_failed") }
    static var slidesEditorUnavailable: String { slidesEditor("unavailable") }
    static var slidesSpeakerNotes: String { LocalizationManager.shared.text("embeds.slides_speaker_notes") }
}

struct SlidesDeckEditor: View {
    @ObservedObject var model: SlidesDeckEditModel
    /// The header check mark's action (web `done`), reused by Retry.
    let onDone: () -> Void

    /// Web `@container slides-editor (max-width: 640px)`: the selection tools move to their own row.
    private static let phoneWidth: CGFloat = 640
    /// Web `.slides-editor-stage-wrap` padding: room for the handles at the slide edges.
    private static let stagePadding: CGFloat = 12
    /// Web NUDGE / NUDGE_LARGE (canvas units).
    private static let nudge = 10, nudgeLarge = 50
    /// Template swatches (web SWATCHES).
    static let swatches = ["foreground", "accent", "accent-2", "muted", "surface", "background"]

    @State private var width: CGFloat = 0
    @State private var colorOpen = false
    @State private var actionsOpen = false
    @State private var notesDraft = ""
    @State private var sizeDraft = ""
    @State private var customColor: Color = .fontPrimary
    @FocusState private var notesFocused: Bool
    @FocusState private var sizeFocused: Bool
    @FocusState private var canvasFocused: Bool
    @Environment(\.self) private var environment

    var body: some View {
        VStack(spacing: .spacing6) {
            if let view = model.view, let slide = model.currentPlacedSlide {
                toolbar(view: view)
                if model.changeFailed {
                    message(AppStrings.slidesEditorChangeFailed, error: true, id: "slides-editor-change-error")
                }
                stage(view: view, slide: slide)
                VStack(spacing: .spacing4) {
                    if model.notesOpen { notesPanel }
                    strip(view: view)
                }
            } else {
                HStack(spacing: .spacing4) {
                    message(AppStrings.slidesEditorUnavailable, error: false, id: "slides-editor-unavailable")
                    Spacer(minLength: 0)
                    saveStatus
                }
            }
        }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .onAppear { syncDrafts() }
        .onChange(of: model.currentSlide?.id) { _, _ in syncDrafts() }
        .onChange(of: model.selectedPlaced?.fontSize) { _, _ in syncSize() }
        .onChange(of: model.selectedId) { _, _ in colorOpen = false; syncSize() }
        .onChange(of: notesFocused) { _, focused in if !focused { model.setNotes(notesDraft) } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("slides-editor")
        .accessibilityValue(model.saveState == .failed ? "failed" : model.isSaving ? "saving" : "idle")
    }

    // MARK: Toolbar (web SlidesEditorToolbar)

    @ViewBuilder
    private func toolbar(view: DeckEditView) -> some View {
        let phone = width > 0 && width <= Self.phoneWidth
        Group {
            if phone {
                VStack(spacing: .spacing4) {
                    HStack(spacing: .spacing6) { mainGroup(view: view); Spacer(minLength: 0); saveStatus }
                    if model.selectedId != nil {
                        ScrollView(.horizontal, showsIndicators: false) { contextGroup.padding(.spacing4) }
                            .padding(-CGFloat.spacing4)
                    }
                }
            } else {
                HStack(spacing: .spacing6) {
                    mainGroup(view: view)
                    ScrollView(.horizontal, showsIndicators: false) {
                        contextGroup.padding(.spacing4)
                    }
                    .padding(-CGFloat.spacing4)
                    .frame(maxWidth: .infinity)
                    .opacity(model.selectedId == nil ? 0 : 1)
                    .allowsHitTesting(model.selectedId != nil)
                    saveStatus
                }
            }
        }
        .overlay(alignment: .topLeading) { colorPopover }
        .zIndex(10)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(AppStrings.slidesEditorToolbar)
        .accessibilityIdentifier("slides-editor-toolbar")
    }

    private func mainGroup(view: DeckEditView) -> some View {
        HStack(spacing: .spacing4) {
            EmbedIconButton(icon: "reload", flip: true, label: AppStrings.slidesEditorUndo) { model.undo() }
                .disabled(!view.canUndo)
                .keyboardShortcut("z", modifiers: .command)
                .accessibilityIdentifier("slides-editor-undo")
            EmbedIconButton(icon: "reload", label: AppStrings.slidesEditorRedo) { model.redo() }
                .disabled(!view.canRedo)
                .keyboardShortcut("z", modifiers: [.command, .shift])
                .accessibilityIdentifier("slides-editor-redo")
            EmbedIconButton(icon: "plus", label: AppStrings.slidesEditorAddText) {
                model.addText(placeholder: AppStrings.slidesEditorNewText)
            }
            .accessibilityIdentifier("slides-editor-add-text")
            EmbedIconButton(icon: "notes", label: AppStrings.slidesSpeakerNotes, pressed: model.notesOpen,
                            badge: !(model.currentSlide?.notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true),
                            badgeIdentifier: "slides-editor-notes-badge") {
                if model.notesOpen { model.setNotes(notesDraft) }
                model.notesOpen.toggle()
            }
            .accessibilityIdentifier("slides-editor-notes-toggle")
        }
    }

    @ViewBuilder
    private var contextGroup: some View {
        let order = model.selectedOrder
        let count = model.currentSlide?.elements.count ?? 0
        HStack(spacing: .spacing4) {
            EmbedIconButton(icon: "delete", label: AppStrings.delete) { model.deleteSelected() }
                .accessibilityIdentifier("slides-editor-delete-element")
            EmbedIconButton(icon: "up", label: AppStrings.slidesEditorBringForward) { model.reorder(1) }
                .disabled(!(order >= 0 && order < count - 1))
                .accessibilityIdentifier("slides-editor-bring-forward")
            EmbedIconButton(icon: "down", label: AppStrings.slidesEditorSendBackward) { model.reorder(-1) }
                .disabled(!(order > 0))
                .accessibilityIdentifier("slides-editor-send-backward")
            if let text = model.selectedPlaced, text.kind == .text {
                Rectangle().fill(Color.grey30).frame(width: 1, height: 24)
                textTools(text)
            }
        }
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(AppStrings.slidesEditorSelectionTools)
        .accessibilityIdentifier("slides-editor-context-bar")
    }

    private func textTools(_ text: SlideElementRecord) -> some View {
        let size = Int(text.fontSize)
        return HStack(spacing: .spacing4) {
            EmbedIconButton(icon: "minus", label: AppStrings.slidesEditorSmaller) {
                model.setSize(size - SlidesDeckEditModel.sizeStep)
            }
            .disabled(size <= SlidesDeckEditModel.minSize)
            .accessibilityIdentifier("slides-editor-size-down")
            TextField(AppStrings.slidesEditorFontSize, text: $sizeDraft)
                .textFieldStyle(.plain)
                .font(.omSmall.weight(.semibold))
                .multilineTextAlignment(.center)
                .foregroundStyle(Color.fontPrimary)
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
                .focused($sizeFocused)
                .onSubmit { commitSize() }
                .onChange(of: sizeFocused) { _, focused in if !focused { commitSize() } }
                .padding(.horizontal, .spacing2)
                .frame(width: 56, height: 25 + 2 * .spacing4)
                .background(Color.grey10, in: Capsule())
                .shadow(color: .black.opacity(0.15), radius: 8, x: 0, y: 2)
                .accessibilityLabel(AppStrings.slidesEditorFontSize)
                .accessibilityIdentifier("slides-editor-font-size")
            EmbedIconButton(icon: "plus", label: AppStrings.slidesEditorLarger) {
                model.setSize(size + SlidesDeckEditModel.sizeStep)
            }
            .disabled(size >= SlidesDeckEditModel.maxSize)
            .accessibilityIdentifier("slides-editor-size-up")
            EmbedIconButton(label: AppStrings.slidesEditorBold, pressed: text.bold) { model.toggleBold() } content: {
                Text(verbatim: "B").font(.custom("Lexend Deca", size: 20).weight(.heavy))
            }
            .keyboardShortcut("b", modifiers: .command)
            .accessibilityIdentifier("slides-editor-bold")
            EmbedIconButton(icon: text.align == "center" ? "menu" : "text", flip: text.align == "right",
                            label: "\(AppStrings.slidesEditorAlign): \(AppStrings.slidesEditorAlignValue(text.align))") {
                model.cycleAlign()
            }
            .accessibilityIdentifier("slides-editor-align")
            .accessibilityValue(text.align)
            EmbedIconButton(label: AppStrings.slidesEditorColor, pressed: nil) {
                colorOpen.toggle()
            } content: {
                Circle().fill(SlideTemplateColors.color(model.selectedColor ?? "foreground") ?? Color.fontPrimary)
                    .overlay(Circle().strokeBorder(Color.grey100.opacity(0.25), lineWidth: 1))
            }
            .accessibilityIdentifier("slides-editor-color")
        }
    }

    /// Web `.slides-editor-popover` below the toolbar: template swatches plus the custom colour.
    @ViewBuilder
    private var colorPopover: some View {
        if colorOpen, model.selectedPlaced?.kind == .text {
            HStack(spacing: .spacing4) {
                ForEach(Self.swatches, id: \.self) { token in
                    let active = (model.selectedColor ?? "") == token
                    Button { model.setStyle(["color": token]); colorOpen = false } label: {
                        Circle().fill(SlideTemplateColors.color(token) ?? Color.fontPrimary)
                            .overlay(Circle().strokeBorder(Color.grey100.opacity(0.25), lineWidth: 1))
                            .frame(width: 28, height: 28)
                            .overlay(Circle().inset(by: -4).strokeBorder(LinearGradient.primary, lineWidth: active ? 2 : 0))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(AppStrings.slidesEditorColorName(token))
                    .accessibilityAddTraits(active ? .isSelected : [])
                    .accessibilityIdentifier("slides-editor-swatch")
                    .accessibilityValue(token)
                }
                ColorPicker(selection: $customColor, supportsOpacity: false) { EmptyView() }
                    .labelsHidden()
                    .frame(width: 28, height: 28)
                    .onChange(of: customColor) { _, color in model.setStyle(["color": hex(color)]) }
                    .accessibilityLabel(AppStrings.slidesEditorCustomColor)
                    .accessibilityIdentifier("slides-editor-custom-color")
            }
            .padding(.spacing4)
            .background(Color.grey10, in: Capsule())
            .shadow(color: .black.opacity(0.15), radius: 12, x: 0, y: 4)
            .offset(y: 25 + 2 * .spacing4 + .spacing4)
            .frame(maxWidth: .infinity, alignment: .center)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("slides-editor-color-popover")
        }
    }

    /// Web `doneAction` without the Done button: progress, or the failure with Retry.
    @ViewBuilder
    private var saveStatus: some View {
        switch model.saveState {
        case .idle: EmptyView()
        case .saving:
            Text(AppStrings.slidesEditorSaving).font(.omXs.weight(.semibold)).foregroundStyle(Color.fontSecondary)
                .accessibilityIdentifier("slides-editor-save-status")
        case .failed:
            HStack(spacing: .spacing4) {
                Text(AppStrings.slidesEditorSaveFailed).font(.omXs.weight(.semibold)).foregroundStyle(Color.error)
                    .multilineTextAlignment(.trailing).frame(maxWidth: 180, alignment: .trailing)
                    .accessibilityIdentifier("slides-editor-save-failed")
                Button(action: onDone) {
                    HStack(spacing: .spacing3) {
                        Icon("reload", size: 25).foregroundStyle(LinearGradient.primary)
                        Text(AppStrings.retry).font(.omSmall.weight(.semibold)).foregroundStyle(Color.fontPrimary)
                    }
                    .padding(EdgeInsets(top: .spacing4, leading: .spacing4, bottom: .spacing4, trailing: .spacing6))
                    .background(Color.grey10, in: Capsule())
                    .shadow(color: .black.opacity(0.15), radius: 8, x: 0, y: 2)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("slides-editor-save-retry")
            }
        }
    }

    // MARK: Stage (web .slides-editor-stage-wrap + SlidesEditorCanvas)

    private func stage(view: DeckEditView, slide: SlideRecord) -> some View {
        SlidesEditorCanvas(model: model, slide: slide, width: CGFloat(view.canvasWidth), height: CGFloat(view.canvasHeight))
            .padding(Self.stagePadding)
            .focusable(model.typingId == nil)
            .focused($canvasFocused)
            .focusEffectDisabled()
            .onKeyPress(phases: .down) { press in handleKey(press) }
    }

    private func handleKey(_ press: KeyPress) -> KeyPress.Result {
        guard model.typingId == nil, model.selectedId != nil else { return .ignored }
        let step = press.modifiers.contains(.shift) ? Self.nudgeLarge : Self.nudge
        let resize = press.modifiers.contains(.option)
        switch press.key {
        case .delete, .deleteForward: model.deleteSelected()
        case .escape: model.select(nil)
        case .leftArrow: model.nudge(dx: -step, dy: 0, resize: resize)
        case .rightArrow: model.nudge(dx: step, dy: 0, resize: resize)
        case .upArrow: model.nudge(dx: 0, dy: -step, resize: resize)
        case .downArrow: model.nudge(dx: 0, dy: step, resize: resize)
        default: return .ignored
        }
        return .handled
    }

    // MARK: Notes and strip

    private var notesPanel: some View {
        VStack(alignment: .leading, spacing: .spacing2) {
            Text(AppStrings.slidesSpeakerNotes).font(.omXs.weight(.semibold)).foregroundStyle(Color.fontSecondary)
            TextField(AppStrings.slidesEditorNotesPlaceholder, text: $notesDraft, axis: .vertical)
                .textFieldStyle(.plain)
                .lineLimit(3...8)
                .font(.omSmall)
                .foregroundStyle(Color.fontPrimary)
                .focused($notesFocused)
                .onChange(of: notesDraft) { _, value in if value.count > 5000 { notesDraft = String(value.prefix(5000)) } }
                .padding(.vertical, .spacing4)
                .padding(.horizontal, .spacing6)
                .background(Color.grey10, in: RoundedRectangle(cornerRadius: .radius5))
                .shadow(color: .black.opacity(0.15), radius: 8, x: 0, y: 2)
                .accessibilityIdentifier("slides-editor-notes")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func strip(view: DeckEditView) -> some View {
        HStack(spacing: .spacing4) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: .spacing4) {
                    ForEach(Array(view.slides.enumerated()), id: \.element.id) { position, item in
                        thumbnail(view: view, slideId: item.id, position: position)
                    }
                    EmbedIconButton(icon: "plus", label: AppStrings.slidesEditorAddSlide) { model.addSlide() }
                        .padding(.horizontal, .spacing2)
                        .accessibilityIdentifier("slides-editor-add-slide")
                }
                .padding(.spacing4)
            }
            .accessibilityLabel(AppStrings.slidesStripLabel)
            slideActions(count: view.slides.count)
        }
        .zIndex(5)
    }

    @ViewBuilder
    private func thumbnail(view: DeckEditView, slideId: String, position: Int) -> some View {
        let active = position == model.slideIndex
        if let placed = model.deck?.slides.first(where: { $0.id == slideId }) {
            let ratio = CGFloat(view.canvasWidth) / CGFloat(max(view.canvasHeight, 1))
            let ring = active ? AnyShapeStyle(LinearGradient.primary) : AnyShapeStyle(Color.clear)
            // Web .slides-editor-thumb: 64pt tall incl. the 2pt border, plus the 2pt active ring outside.
            Button { model.openSlide(position) } label: {
                SlideCanvasView(slide: placed, width: CGFloat(view.canvasWidth), height: CGFloat(view.canvasHeight))
                    .allowsHitTesting(false)
                    .frame(width: 60 * ratio, height: 60)
                    .padding(2)
                    .clipShape(RoundedRectangle(cornerRadius: .radius2))
                    .overlay(RoundedRectangle(cornerRadius: .radius2).strokeBorder(ring, lineWidth: 2))
                    .overlay(RoundedRectangle(cornerRadius: .radius2).inset(by: -2).strokeBorder(ring, lineWidth: 2))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(AppStrings.slidesSlideLabel) \(position + 1)")
            .accessibilityAddTraits(active ? .isSelected : [])
            .accessibilityIdentifier("slides-editor-strip-item")
            .accessibilityValue(slideId)
        }
    }

    /// Web slide actions: the More button and its row of actions opening upwards, ending at the button.
    private func slideActions(count: Int) -> some View {
        EmbedIconButton(icon: "more", label: AppStrings.slidesEditorSlideActions, pressed: nil) { actionsOpen.toggle() }
            .accessibilityIdentifier("slides-editor-slide-actions")
            .overlay(alignment: .bottomTrailing) {
                if actionsOpen {
                    HStack(spacing: .spacing4) {
                        EmbedIconButton(icon: "copy", label: AppStrings.slidesEditorDuplicateSlide) {
                            model.duplicateSlide(); actionsOpen = false
                        }
                        .accessibilityIdentifier("slides-editor-duplicate-slide")
                        EmbedIconButton(icon: "back", label: AppStrings.slidesEditorMoveLeft) { model.moveSlide(-1) }
                            .disabled(model.slideIndex <= 0)
                            .accessibilityIdentifier("slides-editor-move-slide-left")
                        EmbedIconButton(icon: "back", flip: true, label: AppStrings.slidesEditorMoveRight) { model.moveSlide(1) }
                            .disabled(model.slideIndex >= count - 1)
                            .accessibilityIdentifier("slides-editor-move-slide-right")
                        EmbedIconButton(icon: "delete", label: AppStrings.slidesEditorDeleteSlide) {
                            model.deleteSlide(); actionsOpen = false
                        }
                        .disabled(count <= 1)
                        .accessibilityIdentifier("slides-editor-delete-slide")
                    }
                    .fixedSize()
                    .offset(y: -(25 + 2 * .spacing4 + .spacing6))
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(AppStrings.slidesEditorSlideActions)
                    .accessibilityIdentifier("slides-editor-slide-actions-menu")
                }
            }
    }

    // MARK: Helpers

    private func message(_ text: String, error: Bool, id: String) -> some View {
        Text(text).font(.omSmall).foregroundStyle(error ? Color.error : Color.fontSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(id)
    }

    private func syncDrafts() {
        notesDraft = model.currentSlide?.notes ?? ""
        actionsOpen = false
        syncSize()
    }

    private func syncSize() {
        if let size = model.selectedPlaced?.fontSize { sizeDraft = String(Int(size)) }
    }

    private func commitSize() {
        guard let value = Int(sizeDraft.trimmingCharacters(in: .whitespaces)) else { syncSize(); return }
        model.setSize(value)
        syncSize()
    }

    /// `#rrggbb` of a picked colour (web `<input type="color">` value).
    private func hex(_ color: Color) -> String {
        let resolved = color.resolve(in: environment)
        func channel(_ value: Float) -> Int { Int((max(0, min(1, value)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", channel(resolved.red), channel(resolved.green), channel(resolved.blue))
    }
}
