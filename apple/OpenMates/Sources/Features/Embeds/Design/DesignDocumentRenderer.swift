// DesignDocumentRenderer — SwiftUI rendering of one design page at its natural artboard size: shape,
// text, path and image layers with rotation, plus the shared text line layout and SVG path parser.
// Image layers show the neutral placeholder: their assets are decrypted by the core, not drawn here.
//
// ─── Web source ─────────────────────────────────────────────────────
// TS:      frontend/packages/ui/src/components/embeds/design/editor/designRenderer.ts
//          frontend/packages/ui/src/components/embeds/design/editor/designText.ts
// Svelte:  frontend/packages/ui/src/components/embeds/design/editor/DesignPageThumbnail.svelte
// Tokens:  ColorTokens.generated.swift (placeholder fill only; layer colours are document data)
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/design-editor/specification.yml
// Assertions: design-editor.view.validated-scene

import CoreText
import SwiftUI

// MARK: - Colour

enum DesignColor {
    /// Layer and page colours are content: `#rgb`, `#rrggbb` or `#rrggbbaa`.
    static func rgba(_ hex: String) -> (r: Double, g: Double, b: Double, a: Double)? {
        guard hex.hasPrefix("#") else { return nil }
        var digits = String(hex.dropFirst())
        if digits.count == 3 { digits = digits.map { "\($0)\($0)" }.joined() }
        guard digits.count == 6 || digits.count == 8, let value = UInt64(digits, radix: 16) else { return nil }
        let hasAlpha = digits.count == 8
        let rgb = hasAlpha ? value >> 8 : value
        return (Double((rgb >> 16) & 0xFF) / 255, Double((rgb >> 8) & 0xFF) / 255, Double(rgb & 0xFF) / 255,
                hasAlpha ? Double(value & 0xFF) / 255 : 1)
    }

    static func color(_ hex: String) -> Color {
        guard let c = rgba(hex) else { return Color.grey20 }
        return Color(.sRGB, red: c.r, green: c.g, blue: c.b, opacity: c.a)
    }
}

// MARK: - Text layout (designText.ts)

struct DesignTextLine: Equatable {
    let text: String
    let baseline: Double
}

enum DesignTextLayout {
    static let lineStep = 1.13

    /// Word-wrapped lines of a text layer, clipped to its height; `measure` returns the width of a string.
    static func lines(text: String, width: Double, height: Double, fontSize: Double,
                      measure: (String) -> Double) -> [DesignTextLine] {
        var out: [DesignTextLine] = []
        let step = fontSize * lineStep
        var baseline = fontSize
        for paragraph in text.components(separatedBy: "\n") {
            var line = ""
            for word in paragraph.components(separatedBy: " ") {
                let combined = line.isEmpty ? word : "\(line) \(word)"
                if !line.isEmpty && measure(combined) > width {
                    out.append(DesignTextLine(text: line, baseline: baseline))
                    baseline += step
                    if baseline - fontSize >= height { return out }
                    line = word
                } else {
                    line = combined
                }
            }
            out.append(DesignTextLine(text: line, baseline: baseline))
            baseline += step
            if baseline - fontSize >= height { return out }
        }
        return out
    }

    static func familyName(_ font: DesignFont) -> String {
        switch font {
        case .sans: return "Helvetica"
        case .serif: return "Georgia"
        case .mono: return "Menlo"
        }
    }

    /// Text width with CoreText, the same on iOS and macOS.
    static func measure(_ value: String, font: DesignFont, size: Double) -> Double {
        let ctFont = CTFontCreateWithName(familyName(font) as CFString, size, nil)
        let attributed = NSAttributedString(string: value, attributes: [.font: ctFont])
        return CTLineGetTypographicBounds(CTLineCreateWithAttributedString(attributed), nil, nil, nil)
    }

    static func lines(for layer: DesignLayer) -> [DesignTextLine] {
        guard case .text(let text, let font, let size, _, _) = layer.kind else { return [] }
        return lines(text: text, width: layer.width, height: layer.height, fontSize: size) {
            measure($0, font: font, size: size)
        }
    }
}

extension Font.Weight {
    init(cssWeight: Int) {
        switch cssWeight {
        case ..<150: self = .ultraLight
        case ..<250: self = .thin
        case ..<350: self = .light
        case ..<450: self = .regular
        case ..<550: self = .medium
        case ..<650: self = .semibold
        case ..<750: self = .bold
        case ..<850: self = .heavy
        default: self = .black
        }
    }
}

// MARK: - SVG path parser (M L H V C S Q T Z, absolute and relative)

enum DesignPathParser {
    static func path(_ data: String) -> Path {
        var tokens = tokenize(data)[...]
        var path = Path()
        var current = CGPoint.zero, start = CGPoint.zero
        var lastControl: CGPoint?, lastQuad: CGPoint?
        var command: Character = "M"

        func next() -> Double? {
            guard let token = tokens.first, case .number(let value) = token else { return nil }
            tokens = tokens.dropFirst()
            return value
        }
        func point(_ relative: Bool) -> CGPoint? {
            guard let x = next(), let y = next() else { return nil }
            return relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
        }

        while let token = tokens.first {
            if case .command(let c) = token { command = c; tokens = tokens.dropFirst() }
            let relative = command.isLowercase
            switch command.uppercased() {
            case "M":
                guard let p = point(relative) else { return path }
                path.move(to: p); current = p; start = p; lastControl = nil; lastQuad = nil
                command = relative ? "l" : "L"
            case "L":
                guard let p = point(relative) else { return path }
                path.addLine(to: p); current = p; lastControl = nil; lastQuad = nil
            case "H":
                guard let x = next() else { return path }
                current = CGPoint(x: relative ? current.x + x : x, y: current.y)
                path.addLine(to: current); lastControl = nil; lastQuad = nil
            case "V":
                guard let y = next() else { return path }
                current = CGPoint(x: current.x, y: relative ? current.y + y : y)
                path.addLine(to: current); lastControl = nil; lastQuad = nil
            case "C":
                guard let c1 = point(relative), let c2 = point(relative), let p = point(relative) else { return path }
                path.addCurve(to: p, control1: c1, control2: c2); current = p; lastControl = c2; lastQuad = nil
            case "S":
                let c1 = lastControl.map { CGPoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
                guard let c2 = point(relative), let p = point(relative) else { return path }
                path.addCurve(to: p, control1: c1, control2: c2); current = p; lastControl = c2; lastQuad = nil
            case "Q":
                guard let c = point(relative), let p = point(relative) else { return path }
                path.addQuadCurve(to: p, control: c); current = p; lastQuad = c; lastControl = nil
            case "T":
                let c = lastQuad.map { CGPoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
                guard let p = point(relative) else { return path }
                path.addQuadCurve(to: p, control: c); current = p; lastQuad = c; lastControl = nil
            case "Z":
                path.closeSubpath(); current = start; lastControl = nil; lastQuad = nil
            default:
                return path
            }
        }
        return path
    }

    private enum Token { case command(Character), number(Double) }

    private static func tokenize(_ data: String) -> [Token] {
        var out: [Token] = []
        var buffer = ""
        func flush() {
            if !buffer.isEmpty, let value = Double(buffer) { out.append(.number(value)) }
            buffer = ""
        }
        for char in data {
            if char.isLetter && char != "e" && char != "E" {
                flush(); out.append(.command(char))
            } else if char == "," || char == " " || char == "\n" || char == "\t" {
                flush()
            } else if char == "-" && !buffer.isEmpty && !(buffer.last == "e" || buffer.last == "E") {
                flush(); buffer = "-"
            } else if char == "." && buffer.contains(".") {
                flush(); buffer = "."
            } else {
                buffer.append(char)
            }
        }
        flush()
        return out
    }
}

// MARK: - Views

/// One layer at its natural size, positioned and rotated like `drawLayer` in the web renderer.
struct DesignLayerView: View {
    let layer: DesignLayer

    var body: some View {
        content
            .frame(width: layer.width, height: layer.height, alignment: .topLeading)
            .rotationEffect(.degrees(layer.rotation))
            .offset(x: layer.x, y: layer.y)
    }

    @ViewBuilder
    private var content: some View {
        switch layer.kind {
        case .shape(let ellipse, let color, let radius):
            if ellipse {
                Ellipse().fill(DesignColor.color(color))
            } else {
                RoundedRectangle(cornerRadius: min(radius ?? 0, layer.width / 2, layer.height / 2))
                    .fill(DesignColor.color(color))
            }
        case .text(_, let font, let size, let weight, let color):
            let lines = DesignTextLayout.lines(for: layer)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line.text.isEmpty ? " " : line.text)
                        .font(.system(size: size, weight: Font.Weight(cssWeight: weight), design: design(font)))
                        .foregroundStyle(DesignColor.color(color))
                        .lineLimit(1).fixedSize()
                        .frame(height: size * DesignTextLayout.lineStep, alignment: .top)
                }
            }
            .frame(width: layer.width, height: layer.height, alignment: .topLeading)
            .clipped()
        case .path(let data, let viewWidth, let viewHeight, let color):
            DesignPathParser.path(data)
                .applying(CGAffineTransform(scaleX: layer.width / viewWidth, y: layer.height / viewHeight))
                .fill(DesignColor.color(color))
        case .image:
            Rectangle().fill(Color.grey20)
        }
    }

    private func design(_ font: DesignFont) -> Font.Design {
        switch font {
        case .sans: return .default
        case .serif: return .serif
        case .mono: return .monospaced
        }
    }
}

/// A whole artboard at natural size (`width` x `height` points), clipped to the page.
struct DesignPageView: View {
    let page: DesignPage

    var body: some View {
        ZStack(alignment: .topLeading) {
            DesignColor.color(page.background)
            ForEach(page.layers.filter { !$0.hidden }) { layer in
                DesignLayerView(layer: layer)
            }
        }
        .frame(width: page.width, height: page.height, alignment: .topLeading)
        .clipped()
        .accessibilityIdentifier("design-page-canvas")
    }
}

/// The artboard scaled to fit `size` (preview card thumbnail, page picker).
struct DesignPageThumbnail: View {
    let page: DesignPage

    var body: some View {
        GeometryReader { proxy in
            let scale = min(proxy.size.width / page.width, proxy.size.height / page.height)
            DesignPageView(page: page)
                .scaleEffect(scale, anchor: .topLeading)
                .frame(width: page.width * scale, height: page.height * scale, alignment: .topLeading)
                .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("design-embed-thumbnail")
    }
}
