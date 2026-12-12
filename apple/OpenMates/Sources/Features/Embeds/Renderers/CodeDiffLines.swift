// Unified-diff rendering for `code` embeds whose language is `diff`.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/embeds/code/CodeEmbedPreview.svelte
//          frontend/packages/ui/src/components/embeds/code/CodeEmbedFullscreen.svelte
// TS:      frontend/packages/ui/src/components/embeds/code/codeHighlighting.ts
//          (highlight.js `diff` grammar: addition, deletion, section, meta, comment)
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/projects/specification.yml
// Assertions: projects.agentic.files-as-code-embeds
//
// The web renders a diff embed through highlight.js: each line keeps its raw
// text (including the +/-/space marker) and is coloured by line class. This
// file mirrors that classification as a small pure helper plus a line view.

import SwiftUI

enum CodeDiffLineKind: String, Equatable {
    case fileHeader = "header"
    case hunk
    case added
    case removed
    case context
    case noNewline = "no-newline"

    var accessibilityIdentifier: String { "code-diff-line-\(rawValue)" }
}

struct CodeDiffLine: Equatable, Identifiable {
    let id: Int
    let kind: CodeDiffLineKind
    let text: String
}

/// Remaining old/new line counts of the open hunk; lets `--- x` inside a hunk
/// stay a removed line instead of a file header.
struct CodeDiffParseState: Equatable {
    var remainingOld = 0
    var remainingNew = 0
    var inHunk: Bool { remainingOld > 0 || remainingNew > 0 }
}

enum CodeDiffLines {
    static func isDiffLanguage(_ language: String) -> Bool {
        language.trimmingCharacters(in: .whitespaces).lowercased() == "diff"
    }

    /// Classifies one complete line and advances the hunk state.
    static func classify(_ line: String, state: inout CodeDiffParseState) -> CodeDiffLineKind {
        if line.hasPrefix("\\") { return .noNewline }
        if state.inHunk {
            if line.hasPrefix("+") { state.remainingNew -= 1; return .added }
            if line.hasPrefix("-") { state.remainingOld -= 1; return .removed }
            if line.hasPrefix(" ") || line.isEmpty {
                state.remainingOld -= 1
                state.remainingNew -= 1
                return .context
            }
            state = CodeDiffParseState()
        }
        if line.hasPrefix("@@") {
            state = hunkCounts(line)
            return .hunk
        }
        if ["--- ", "+++ ", "diff ", "index ", "new file mode", "deleted file mode"].contains(where: { line.hasPrefix($0) }) {
            return .fileHeader
        }
        if line.hasPrefix("+") { return .added }
        if line.hasPrefix("-") { return .removed }
        return .context
    }

    /// Parses `@@ -a,b +c,d @@`; a missing count means one line.
    static func hunkCounts(_ header: String) -> CodeDiffParseState {
        let parts = header.split(separator: " ")
        guard parts.count >= 3, parts[1].hasPrefix("-"), parts[2].hasPrefix("+") else { return CodeDiffParseState() }
        func count(_ token: Substring) -> Int {
            let pieces = token.dropFirst().split(separator: ",", omittingEmptySubsequences: false)
            if pieces.count > 1 { return Int(pieces[1]) ?? 0 }
            return pieces.first == nil ? 0 : 1
        }
        return CodeDiffParseState(remainingOld: count(parts[1]), remainingNew: count(parts[2]))
    }

    /// Index of the middle row of the first run of added/removed lines, the row
    /// the fullscreen centres on open (web DiffFileView scrollToChange).
    static func firstChangeBlockCenter(_ lines: [CodeDiffLine]) -> Int? {
        func isChange(_ kind: CodeDiffLineKind) -> Bool { kind == .added || kind == .removed }
        guard let first = lines.firstIndex(where: { isChange($0.kind) }) else { return nil }
        var last = first
        while last + 1 < lines.count, isChange(lines[last + 1].kind) { last += 1 }
        return (first + last) / 2
    }

    /// One-shot parse (tests and non-incremental callers).
    static func parse(_ code: String, isStreaming: Bool) -> [CodeDiffLine] {
        CodeDiffLineCache().lines(for: code, isStreaming: isStreaming)
    }
}

/// Per-view memo: completed lines are classified once and a progressively
/// growing diff only parses the newly arrived lines. The unterminated last
/// line is never memoised; while streaming it renders as context.
final class CodeDiffLineCache {
    private var consumed = ""
    private var consumedUTF8 = 0
    private var state = CodeDiffParseState()
    private var lines: [CodeDiffLine] = []

    func lines(for code: String, isStreaming: Bool) -> [CodeDiffLine] {
        let completeEnd = code.lastIndex(of: "\n").map { code.index(after: $0) } ?? code.startIndex
        let complete = code[..<completeEnd]
        if !complete.utf8.starts(with: consumed.utf8) {
            consumed = ""
            consumedUTF8 = 0
            state = CodeDiffParseState()
            lines = []
        }
        let start = complete.utf8.index(complete.startIndex, offsetBy: consumedUTF8)
        for raw in complete[start...].split(separator: "\n", omittingEmptySubsequences: false).dropLast() {
            let text = String(raw)
            lines.append(CodeDiffLine(id: lines.count, kind: CodeDiffLines.classify(text, state: &state), text: text))
        }
        consumed = String(complete)
        consumedUTF8 = consumed.utf8.count

        let tail = code[completeEnd...]
        guard !tail.isEmpty else { return lines }
        var tailState = state
        let text = String(tail)
        let kind = isStreaming ? CodeDiffLineKind.context : CodeDiffLines.classify(text, state: &tailState)
        return lines + [CodeDiffLine(id: lines.count, kind: kind, text: text)]
    }
}

/// highlight.js github palette, as in `CodeEmbedPreview.svelte` (light) and
/// the dark hljs theme; syntax colours are intentionally literal like `SyntaxColor`.
private struct CodeDiffPalette {
    let colorScheme: ColorScheme

    private var isLight: Bool { colorScheme == .light }

    func text(_ kind: CodeDiffLineKind) -> Color {
        switch kind {
        case .added: Color(hex: isLight ? 0x22863A : 0xAFF5B4)
        case .removed: Color(hex: isLight ? 0xB31D28 : 0xFFDCD7)
        case .hunk: Color(hex: isLight ? 0x0366D6 : 0x79C0FF)
        case .fileHeader: Color(hex: isLight ? 0x005CC5 : 0x79C0FF)
        case .noNewline: Color(hex: isLight ? 0x6A737D : 0x8B949E)
        case .context: isLight ? Color(hex: 0x24292E) : Color.grey100
        }
    }

    func background(_ kind: CodeDiffLineKind) -> Color {
        switch kind {
        case .added: Color(hex: isLight ? 0xF0FFF4 : 0x033A16)
        case .removed: Color(hex: isLight ? 0xFFEEF0 : 0x67060C)
        default: Color.clear
        }
    }
}

/// Diff lines with a line-number gutter, shared by the preview card and fullscreen.
struct CodeDiffView: View {
    let code: String
    var isStreaming = false
    let showsLineNumbers: Bool
    let fontSize: CGFloat
    let clipsLongLines: Bool
    var gutterWidth: CGFloat = 34
    @Environment(\.colorScheme) private var colorScheme
    @State private var cache = CodeDiffLineCache()

    /// Scroll anchor of one row (fullscreen centring).
    static func rowID(_ index: Int) -> String { "code-diff-row-\(index)" }

    var body: some View {
        let palette = CodeDiffPalette(colorScheme: colorScheme)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(cache.lines(for: code, isStreaming: isStreaming)) { line in
                HStack(alignment: .top, spacing: .spacing4) {
                    if showsLineNumbers {
                        Text("\(line.id + 1)")
                            .font(.system(size: fontSize, design: .monospaced))
                            .foregroundStyle(Color.grey60)
                            .frame(width: gutterWidth, alignment: .trailing)
                    }
                    Text(line.text.isEmpty ? " " : line.text)
                        .font(.system(size: fontSize, design: .monospaced).weight(line.kind == .hunk ? .semibold : .regular))
                        .foregroundStyle(palette.text(line.kind))
                        .lineLimit(1)
                        .fixedSize(horizontal: !clipsLongLines, vertical: false)
                        .accessibilityIdentifier(line.kind.accessibilityIdentifier)
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: .infinity, minHeight: fontSize * 1.6, alignment: .leading)
                .background(palette.background(line.kind))
                .clipped()
                .id(Self.rowID(line.id))
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .clipped()
        // A container element, so each row keeps its added/removed/hunk identifier.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("code-diff-view")
    }
}
