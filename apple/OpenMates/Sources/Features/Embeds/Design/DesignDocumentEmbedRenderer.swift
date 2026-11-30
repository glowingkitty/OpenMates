// DesignDocumentEmbedRenderer — preview card and fullscreen entry of the `design-document` embed.
// Preview: first-page thumbnail and title. Fullscreen: `DesignDocumentFullscreen` (view and edit).
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/design/DesignDocumentEmbedPreview.svelte
//          frontend/packages/ui/src/components/embeds/design/DesignDocumentEmbedFullscreen.svelte
// CSS:     the <style> block of DesignDocumentEmbedPreview.svelte (.thumbnail)
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/design-editor/specification.yml
// Assertions: design-editor.view.validated-scene

import SwiftUI

extension AppStrings {
    // Labels of the web Design editor (DesignEditorFullscreen.svelte).
    static var designEditLabel: String { LocalizationManager.shared.text("embeds.design_document.editor.edit") }
    static var designSaveLabel: String { LocalizationManager.shared.text("embeds.design_document.editor.save") }
    static var designViewLabel: String { LocalizationManager.shared.text("embeds.design_document.editor.view") }
    static var designAddPage: String { LocalizationManager.shared.text("embeds.design_document.editor.add_page") }
    static var designRemovePage: String { LocalizationManager.shared.text("embeds.design_document.editor.remove_page") }
    static var designAddText: String { LocalizationManager.shared.text("embeds.design_document.editor.add_text") }
    static var designAddRectangle: String { LocalizationManager.shared.text("embeds.design_document.editor.add_rectangle") }
    static var designRemoveLayer: String { LocalizationManager.shared.text("embeds.design_document.editor.remove_layer") }
    static var designUndo: String { LocalizationManager.shared.text("embeds.design_document.editor.undo") }
    static var designRedo: String { LocalizationManager.shared.text("embeds.design_document.editor.redo") }
    static var designTextField: String { LocalizationManager.shared.text("embeds.design_document.editor.text_field") }
    static var designExportSVG: String { "SVG" }
    static var designExportPNG: String { "PNG" }
    static var designExportPDF: String { "PDF" }
    static var designExportLabel: String { LocalizationManager.shared.text("embeds.design_document.export.label") }
    static var designSaveFailed: String { LocalizationManager.shared.text("embeds.design_document.editor.save_failed") }
    static var designUnsupported: String { LocalizationManager.shared.text("embeds.design_document.editor.unsupported") }
}

extension DesignDocument {
    /// The scene of a decrypted embed record; nil when it is not a supported design scene.
    init?(data: [String: AnyCodable]?) {
        guard let data else { return nil }
        self.init(scene: data.mapValues(\.value))
    }
}

struct DesignDocumentEmbedRenderer: View {
    let data: [String: AnyCodable]?
    let mode: EmbedDisplayMode
    let embedID: String
    let chatId: String?
    /// The record's head version, the base a save must still match.
    var headVersion: Int64 = 1

    var body: some View {
        switch mode {
        case .preview: DesignDocumentPreview(document: DesignDocument(data: data))
        case .fullscreen: DesignDocumentFullscreen(document: DesignDocument(data: data), embedID: embedID, chatId: chatId,
                                                     headVersion: headVersion)
        }
    }
}

struct DesignDocumentPreview: View {
    let document: DesignDocument?

    var body: some View {
        VStack(alignment: .leading, spacing: .spacing3) {
            if let document {
                // The result shell's caption names the design under the thumbnail.
                DesignPageThumbnail(page: document.pages[0])
                    .padding(.top, .spacing2)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Text(AppStrings.designUnsupported).font(.omXs).foregroundStyle(Color.fontSecondary)
                    .padding(.horizontal, .spacing6).padding(.top, .spacing6)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("design-document-preview")
    }
}
