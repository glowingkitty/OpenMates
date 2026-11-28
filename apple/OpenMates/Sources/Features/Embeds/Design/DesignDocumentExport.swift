// DesignDocumentExport — local artboard export: SVG text of one page, PNG of one page and one multipage
// PDF (page size = artboard x 0.75 pt). Nothing leaves the device; the caller hands the files to the
// share sheet / save panel through `NativeEmbedActionController`.
//
// ─── Web source ─────────────────────────────────────────────────────
// TS:      frontend/packages/ui/src/components/embeds/design/editor/designExport.ts
// Svelte:  frontend/packages/ui/src/components/embeds/design/editor/DesignEditorFullscreen.svelte (export menu)
// Tokens:  none (file encoders)
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/design-editor-export/specification.yml
// Assertions: design-editor.export.artboard, design-editor.export.pdf, design-editor.export.local

import CoreGraphics
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

enum DesignExportFormat: String, CaseIterable {
    case svg, png, pdf

    var mimeType: String {
        switch self {
        case .svg: return "image/svg+xml"
        case .png: return "image/png"
        case .pdf: return "application/pdf"
        }
    }
}

enum DesignExportError: Error { case renderFailed }

enum DesignDocumentExport {
    static func fileName(_ document: DesignDocument, page: DesignPage, format: DesignExportFormat) -> String {
        let base = document.title.isEmpty ? "design" : document.title
        let suffix = format == .pdf || document.pages.count == 1 ? "" : "-\(page.name)"
        return "\(base)\(suffix).\(format.rawValue)"
    }

    @MainActor
    static func file(_ format: DesignExportFormat, document: DesignDocument, page: DesignPage) throws -> NativeEmbedExportFile {
        let bytes: Data
        switch format {
        case .svg: bytes = Data(svg(page: page).utf8)
        case .png: bytes = try png(page: page)
        case .pdf: bytes = try pdf(document: document)
        }
        return NativeEmbedExportFile(filename: fileName(document, page: page, format: format), bytes: bytes,
                                     mimeType: format.mimeType)
    }

    // MARK: SVG

    private static func attr(_ value: Double) -> String {
        value == value.rounded() ? String(Int(value)) : String(format: "%.3f", value)
    }

    private static func escape(_ value: String) -> String {
        value.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    private static func fontFamily(_ font: DesignFont) -> String {
        switch font {
        case .sans: return "Arial, sans-serif"
        case .serif: return "Georgia, serif"
        case .mono: return "monospace"
        }
    }

    /// One artboard as SVG, structured like the web `svgPage` (clip to the artboard, one group per layer).
    static func svg(page: DesignPage, measure: ((String, DesignFont, Double) -> Double)? = nil) -> String {
        var out = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"\(attr(page.width))\" height=\"\(attr(page.height))\" "
            + "viewBox=\"0 0 \(attr(page.width)) \(attr(page.height))\">"
        out += "<defs><clipPath id=\"artboard\"><rect width=\"\(attr(page.width))\" height=\"\(attr(page.height))\"/></clipPath></defs>"
        out += "<g clip-path=\"url(#artboard)\"><rect width=\"\(attr(page.width))\" height=\"\(attr(page.height))\" fill=\"\(escape(page.background))\"/>"
        for (index, layer) in page.layers.enumerated() where !layer.hidden {
            let transform = "translate(\(attr(layer.x)) \(attr(layer.y))) rotate(\(attr(layer.rotation)) \(attr(layer.width / 2)) \(attr(layer.height / 2)))"
            out += "<g transform=\"\(transform)\">"
            switch layer.kind {
            case .shape(let ellipse, let color, let radius):
                if ellipse {
                    out += "<ellipse cx=\"\(attr(layer.width / 2))\" cy=\"\(attr(layer.height / 2))\" rx=\"\(attr(layer.width / 2))\" ry=\"\(attr(layer.height / 2))\" fill=\"\(escape(color))\"/>"
                } else {
                    let rx = min(radius ?? 0, layer.width / 2, layer.height / 2)
                    out += "<rect width=\"\(attr(layer.width))\" height=\"\(attr(layer.height))\" rx=\"\(attr(rx))\" fill=\"\(escape(color))\"/>"
                }
            case .path(let data, let vw, let vh, let color):
                out += "<path d=\"\(escape(data))\" fill=\"\(escape(color))\" transform=\"scale(\(attr(layer.width / vw)) \(attr(layer.height / vh)))\"/>"
            case .image:
                out += "<rect width=\"\(attr(layer.width))\" height=\"\(attr(layer.height))\" fill=\"#d6d3cc\"/>"
            case .text(let text, let font, let size, let weight, let color):
                let lines = DesignTextLayout.lines(text: text, width: layer.width, height: layer.height, fontSize: size) {
                    measure?($0, font, size) ?? DesignTextLayout.measure($0, font: font, size: size)
                }
                out += "<clipPath id=\"design-text-\(index)\"><rect width=\"\(attr(layer.width))\" height=\"\(attr(layer.height))\"/></clipPath>"
                out += "<text fill=\"\(escape(color))\" font-family=\"\(fontFamily(font))\" font-size=\"\(attr(size))\" font-weight=\"\(weight)\" clip-path=\"url(#design-text-\(index))\">"
                for line in lines {
                    out += "<tspan x=\"0\" y=\"\(attr(line.baseline))\" white-space=\"pre\">\(escape(line.text))</tspan>"
                }
                out += "</text>"
            }
            out += "</g>"
        }
        return out + "</g></svg>"
    }

    // MARK: PNG and PDF

    @MainActor
    static func png(page: DesignPage) throws -> Data {
        let renderer = ImageRenderer(content: DesignPageView(page: page))
        renderer.scale = 1
        guard let image = renderer.cgImage else { throw DesignExportError.renderFailed }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
            throw DesignExportError.renderFailed
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw DesignExportError.renderFailed }
        return data as Data
    }

    /// Every page in order, one PDF page per artboard at 0.75 pt per artboard unit.
    @MainActor
    static func pdf(document: DesignDocument) throws -> Data {
        let data = NSMutableData()
        guard let consumer = CGDataConsumer(data: data as CFMutableData) else { throw DesignExportError.renderFailed }
        var first = CGRect(x: 0, y: 0, width: document.pages[0].width * 0.75, height: document.pages[0].height * 0.75)
        let info = [kCGPDFContextTitle as String: document.title] as CFDictionary
        guard let context = CGContext(consumer: consumer, mediaBox: &first, info) else { throw DesignExportError.renderFailed }
        for page in document.pages {
            var box = CGRect(x: 0, y: 0, width: page.width * 0.75, height: page.height * 0.75)
            let pageInfo = [kCGPDFContextMediaBox as String: Data(bytes: &box, count: MemoryLayout<CGRect>.size)] as CFDictionary
            context.beginPDFPage(pageInfo)
            let renderer = ImageRenderer(content: DesignPageView(page: page))
            renderer.render { size, draw in
                context.saveGState()
                context.scaleBy(x: 0.75, y: 0.75)
                context.translateBy(x: 0, y: 0)
                draw(context)
                context.restoreGState()
                _ = size
            }
            context.endPDFPage()
        }
        context.closePDF()
        return data as Data
    }
}
