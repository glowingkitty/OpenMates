// DesignDocumentFullscreen — fullscreen view and editor of a `design-document` embed: page picker
// ("<page> 1 / 3 ▾"), dotted canvas, zoom (−, 100%, +) and pinch zoom, and in edit mode select / move /
// resize layers, edit text, add and remove shape / text layers and pages, undo / redo. The header (Edit /
// Save beside Close, Export in the More menu) is drawn by the fullscreen container from the chrome
// contribution published here. Save is one client-side encrypted revision through the Rust core.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/design/DesignDocumentEmbedFullscreen.svelte
//          frontend/packages/ui/src/components/embeds/design/editor/DesignEditorFullscreen.svelte
//          frontend/packages/ui/src/components/embeds/design/editor/DesignCanvas.svelte
// CSS:     the <style> blocks of those files (.workspace, .canvas-area, .pages, .page-toggle, .clipboard)
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/design-editor/specification.yml
// Assertions: design-editor.view.validated-scene, design-editor.view.client-side-encrypted
// Specification: specifications/features/design-editor-edit/specification.yml
// Assertions: design-editor.edit.typed-layers, design-editor.edit.revision
// Specification: specifications/features/design-editor-export/specification.yml
// Assertions: design-editor.export.artboard, design-editor.export.pdf, design-editor.export.local

import SwiftUI

struct DesignDocumentFullscreen: View {
    let document: DesignDocument?
    let embedID: String
    let chatId: String?
    var headVersion: Int64 = 1

    var body: some View {
        if let document {
            DesignEditorBody(document: document, embedID: embedID, chatId: chatId, headVersion: headVersion)
        } else {
            Text(AppStrings.designUnsupported).font(.omSmall).foregroundStyle(Color.fontSecondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityIdentifier("design-document-unsupported")
        }
    }
}

private struct DesignEditorBody: View {
    let embedID: String
    let chatId: String?
    @StateObject private var state: DesignEditorState
    @StateObject private var exporter = NativeEmbedActionController()
    @State private var editing = false
    @State private var saving = false
    @State private var saveError: String?
    /// The version this editor's document is based on; each save advances it.
    @State private var baseVersion: Int64
    @State private var zoom = 1.0
    @State private var pinchStart: Double?
    @State private var pagesOpen = false
    @State private var dragOrigin: DesignLayer?
    @State private var dragMoved = false
    @State private var textCheckpointed = false
    @FocusState private var textFocused: Bool

    init(document: DesignDocument, embedID: String, chatId: String?, headVersion: Int64) {
        self.embedID = embedID
        self.chatId = chatId
        _baseVersion = State(initialValue: headVersion)
        _state = StateObject(wrappedValue: DesignEditorState(document: document))
    }

    private var place: EmbedEditPlace {
        #if DEBUG
        // UI-test runs with the local fake version client edit a stored personal Project design.
        if DevPreviewEmbedVersions.enabled { return EmbedEditPlace(projectId: DevPreviewEmbedVersions.projectId) }
        if chatId == "dev-embed-preview-chat" { return EmbedEditPlace(readOnly: true) }
        #endif
        guard let chatId, !chatId.isEmpty else { return EmbedEditPlace(readOnly: true) }
        return EmbedEditPlace(chatId: chatId, chatTeamId: OfflineStore.shared.loadChat(id: chatId)?.teamId)
    }

    private var canEdit: Bool {
        if case .available = place.availability { return true }
        return false
    }

    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .topLeading) {
                canvas
                if state.document.pages.count > 1 || editing { pageChooser.padding(.spacing4) }
                VStack { Spacer(); zoomControls.padding(.spacing4) }
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            if let saveError {
                Text(saveError).font(.omXs).foregroundStyle(Color.error).padding(.horizontal, .spacing6)
                    .accessibilityIdentifier("design-save-error")
            }
            if editing { editTools }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.grey10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("design-workspace")
        .accessibilityValue(editing ? "edit" : "view")
        .preference(key: EmbedContentTextEditingKey.self, value: editing && textFocused)
        .embedChrome(chrome)
        .onDisappear { exporter.cancel() }
    }

    // MARK: Chrome

    private var chrome: EmbedChromeContribution {
        let page = state.page, document = state.document
        let exports = editing ? [] : DesignExportFormat.allCases.map { format in
            EmbedChromeAction(id: "design-export-\(format.rawValue)", icon: "download",
                              label: "\(AppStrings.designExportLabel) \(format.rawValue.uppercased())") {
                exporter.download(load: { try await DesignDocumentExport.file(format, document: document, page: page) })
            }
        }
        let edit = EmbedChromeAction(id: "design-mode", icon: editing ? "check" : "edit",
                                     label: editing ? AppStrings.designSaveLabel : AppStrings.designEditLabel,
                                     active: editing, disabled: !canEdit, busy: saving,
                                     revision: state.undoStack.count) { toggleMode() }
        return EmbedChromeContribution(edit: edit, menuActions: exports, hidesShare: editing)
    }

    private func toggleMode() {
        guard !saving else { return }
        saveError = nil
        guard editing else { editing = true; return }
        guard state.isDirty else { leaveEditing(); return }
        saving = true
        let document = state.document, embedId = embedID, place = place, base = baseVersion
        Task {
            defer { saving = false }
            do {
                baseVersion = try await DesignDocumentSave.save(document, embedId: embedId, place: place, baseVersion: base)
                state.markSaved()
                leaveEditing()
            } catch {
                saveError = AppStrings.designSaveFailed
            }
        }
    }

    private func leaveEditing() {
        editing = false
        state.selectedLayerId = nil
        textFocused = false
    }

    // MARK: Page chooser and zoom

    private var pageChooser: some View {
        VStack(alignment: .leading, spacing: .spacing2) {
            Button { pagesOpen.toggle() } label: {
                Text("\(state.page.name) \(state.pageIndex + 1) / \(state.document.pages.count) ▾")
                    .font(.omXs).fontWeight(.semibold).foregroundStyle(Color.fontPrimary)
                    .padding(.horizontal, .spacing4).padding(.vertical, .spacing3)
                    .background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius4))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("design-page-chooser")
            if pagesOpen {
                VStack(alignment: .leading, spacing: .spacing1) {
                    ForEach(Array(state.document.pages.enumerated()), id: \.element.id) { index, page in
                        Button { state.pageIndex = index; state.selectedLayerId = nil; pagesOpen = false } label: {
                            Text(page.name).font(.omXs).foregroundStyle(Color.fontPrimary)
                                .fontWeight(index == state.pageIndex ? .bold : .regular)
                                .padding(.horizontal, .spacing4).padding(.vertical, .spacing2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("design-page-\(page.id)")
                    }
                }
                .padding(.spacing2).frame(minWidth: 160)
                .background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius4))
            }
        }
    }

    private var zoomControls: some View {
        HStack(spacing: .spacing2) {
            zoomButton("−", id: "design-zoom-out") { zoom = max(0.25, zoom - 0.25) }
            zoomButton("\(Int((zoom * 100).rounded()))%", id: "design-zoom-reset") { zoom = 1 }
            zoomButton("+", id: "design-zoom-in") { zoom = min(4, zoom + 0.25) }
        }
    }

    private func zoomButton(_ label: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label).font(.omXs).fontWeight(.semibold).foregroundStyle(Color.fontPrimary)
                .frame(minWidth: 44, minHeight: 44)
                .background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius4))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }

    // MARK: Canvas

    private var canvas: some View {
        GeometryReader { proxy in
            let page = state.page, pad = 32.0
            let fit = max(0.01, min((proxy.size.width - pad * 2) / page.width, (proxy.size.height - pad * 2) / page.height))
            let scale = fit * zoom
            ScrollView([.horizontal, .vertical]) {
                ZStack(alignment: .topLeading) {
                    DesignPageView(page: page)
                        .scaleEffect(scale, anchor: .topLeading)
                        .frame(width: page.width * scale, height: page.height * scale, alignment: .topLeading)
                    if editing {
                        ForEach(page.layers.filter { !$0.hidden }) { layer in layerOverlay(layer, scale: scale) }
                    }
                }
                .coordinateSpace(name: "design-canvas")
                .frame(width: page.width * scale, height: page.height * scale, alignment: .topLeading)
                .padding(pad)
                .frame(minWidth: proxy.size.width, minHeight: proxy.size.height)
            }
            .background(dotGrid)
            .gesture(MagnifyGesture().onChanged { value in
                let start = pinchStart ?? zoom
                pinchStart = start
                zoom = min(4, max(0.25, start * value.magnification))
            }.onEnded { _ in pinchStart = nil })
        }
        .id(state.page.id)
    }

    private var dotGrid: some View {
        Canvas { context, size in
            let step = 16.0
            for x in stride(from: step / 2, to: size.width, by: step) {
                for y in stride(from: step / 2, to: size.height, by: step) {
                    context.fill(Path(ellipseIn: CGRect(x: x - 1, y: y - 1, width: 2, height: 2)), with: .color(Color.grey20))
                }
            }
        }
        .background(Color.grey10)
        .accessibilityHidden(true)
    }

    private func layerOverlay(_ layer: DesignLayer, scale: Double) -> some View {
        let selected = state.selectedLayerId == layer.id
        let width = layer.width * scale, height = layer.height * scale
        return ZStack(alignment: .topLeading) {
            Rectangle().fill(Color.white.opacity(0.001)).frame(width: width, height: height)
                .overlay { if selected { Rectangle().stroke(Color.fontPrimary, lineWidth: 2) } }
                .gesture(moveGesture(layer, scale: scale))
            if selected && !layer.locked {
                ForEach(0..<4, id: \.self) { index in
                    let corner = CGPoint(x: index % 2 == 0 ? -1 : 1, y: index < 2 ? -1 : 1)
                    Circle().fill(Color.grey0).overlay(Circle().stroke(Color.fontPrimary, lineWidth: 2))
                        .frame(width: 22, height: 22)
                        .offset(x: (corner.x > 0 ? width : 0) - 11, y: (corner.y > 0 ? height : 0) - 11)
                        .gesture(resizeGesture(layer, corner: corner, scale: scale))
                        .accessibilityIdentifier("design-resize-\(index)")
                }
            }
        }
        .frame(width: width, height: height, alignment: .topLeading)
        .rotationEffect(.degrees(layer.rotation))
        .offset(x: layer.x * scale, y: layer.y * scale)
        .accessibilityIdentifier("design-layer-\(layer.id)")
    }

    private func moveGesture(_ layer: DesignLayer, scale: Double) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .named("design-canvas"))
            .onChanged { value in
                if dragOrigin == nil { dragOrigin = state.page.layers.first { $0.id == layer.id }; state.selectedLayerId = layer.id }
                guard let origin = dragOrigin, !origin.locked else { return }
                if !dragMoved, hypot(value.translation.width, value.translation.height) > 3 { dragMoved = true; state.checkpoint() }
                guard dragMoved else { return }
                var next = origin
                next.x += value.translation.width / scale
                next.y += value.translation.height / scale
                state.update(layer: next)
            }
            .onEnded { _ in dragOrigin = nil; dragMoved = false }
    }

    private func resizeGesture(_ layer: DesignLayer, corner: CGPoint, scale: Double) -> some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .named("design-canvas"))
            .onChanged { value in
                if dragOrigin == nil { dragOrigin = state.page.layers.first { $0.id == layer.id }; state.checkpoint() }
                guard let origin = dragOrigin else { return }
                let delta = CGPoint(x: value.translation.width / scale, y: value.translation.height / scale)
                state.update(layer: origin.resized(delta: delta, corner: corner))
            }
            .onEnded { _ in dragOrigin = nil }
    }

    // MARK: Edit tools

    private var editTools: some View {
        VStack(alignment: .leading, spacing: .spacing3) {
            if let layer = state.selectedLayer, case .text(let value, _, _, _, _) = layer.kind {
                TextField(AppStrings.designTextField, text: Binding(
                    get: { value },
                    set: { next in
                        if !textCheckpointed { state.checkpoint(); textCheckpointed = true }
                        state.setText(next, layerId: layer.id)
                    }))
                    .focused($textFocused)
                    .font(.omSmall).foregroundStyle(Color.fontPrimary)
                    .padding(.spacing3).background(Color.grey0, in: RoundedRectangle(cornerRadius: .radius4))
                    .onChange(of: textFocused) { _, focused in if !focused { textCheckpointed = false } }
                    .accessibilityIdentifier("design-text-field")
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: .spacing2) {
                    tool(AppStrings.designUndo, id: "design-undo", enabled: state.canUndo) { state.undo() }
                    tool(AppStrings.designRedo, id: "design-redo", enabled: state.canRedo) { state.redo() }
                    tool(AppStrings.designAddText, id: "design-add-text", enabled: state.canAddLayer) { state.addText() }
                    tool(AppStrings.designAddRectangle, id: "design-add-rectangle", enabled: state.canAddLayer) { state.addRectangle() }
                    tool(AppStrings.designRemoveLayer, id: "design-delete-layer",
                         enabled: state.selectedLayer.map { !$0.locked } ?? false) { state.deleteSelectedLayer() }
                    tool(AppStrings.designAddPage, id: "design-add-page", enabled: state.canAddPage) { state.addPage() }
                    tool(AppStrings.designRemovePage, id: "design-delete-page", enabled: state.canDeletePage) { state.deletePage() }
                }
            }
        }
        .padding(.horizontal, .spacing4).padding(.vertical, .spacing3)
        .background(Color.grey0)
        // Container, so the text field and tools keep their own identifiers.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("design-clipboard-controls")
    }

    private func tool(_ label: String, id: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label).font(.omXs).fontWeight(.semibold).foregroundStyle(Color.fontPrimary)
                .padding(.horizontal, .spacing4).frame(minHeight: 44)
                .background(Color.grey10, in: RoundedRectangle(cornerRadius: .radius4))
        }
        .buttonStyle(.plain)
        .disabled(!enabled).opacity(enabled ? 1 : 0.4)
        .accessibilityIdentifier(id)
    }
}
