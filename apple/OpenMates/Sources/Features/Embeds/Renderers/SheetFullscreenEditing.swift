// ────────────────────────────────────────────────────────────────────
// Sheet fullscreen: edit in place (web SheetEmbedFullscreen.svelte)
// ────────────────────────────────────────────────────────────────────
// Web:     frontend/packages/ui/src/components/embeds/sheets/SheetEmbedFullscreen.svelte
//          (plain-grid edit path: startEdit, commitEdit, cancelEdit)
// CSS:     SheetEmbedFullscreen.svelte <style>: .sheet-cell-input (2px primary
//          border, padding spacing-2 / spacing-4; the td has no padding)
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift,
//          TypographyTokens.generated.swift
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/embed-user-edits/specification.yml
// Assertions: embed-user-edits.edit.next-version
//
// The regular fullscreen sheet (letter row, sort, filter, sticky header) edits
// in place: a tapped cell turns into an input holding the raw text, Enter
// commits, Escape cancels, blur commits. Rows keep their ORIGINAL index so a
// sorted or filtered view edits the right data row. The core writes the cell.

import SwiftUI
#if os(iOS)
import UIKit
#endif

extension SheetCellAddress {
    /// The cell name shown in `data-cell` on web ("A1").
    var name: String { "\(SheetCellAddress.columnLetter(col))\(row + 1)" }

    static func columnLetter(_ index: Int) -> String {
        var n = index + 1
        var letters = ""
        while n > 0 {
            let rem = (n - 1) % 26
            letters = String(UnicodeScalar(65 + rem)!) + letters
            n = (n - 1) / 26
        }
        return letters
    }
}

/// Edit hooks the viewer calls. Addresses use ORIGINAL data row indices.
struct SheetEditSession {
    var active: SheetCellAddress?
    var begin: (SheetCellAddress, String) -> Void
    var setDraft: (String) -> Void
    var commit: (SheetCellAddress, String) -> Void
    var cancel: () -> Void
}

/// A cell shown in the SwiftUI grid while editing is on.
struct SheetEditableCell: View {
    let address: SheetCellAddress
    /// Typed text (the formula of a formula cell), shown in the input.
    let raw: String
    /// Shown text (the evaluated value of a formula cell).
    let value: String
    let isFormula: Bool
    let width: CGFloat
    let isAlternate: Bool
    let isActive: Bool
    @Binding var text: String
    let onBegin: () -> Void
    let onSetDraft: (String) -> Void
    let onCommit: () -> Void
    let onCancel: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        if isActive {
            TextField("", text: $text)
                .font(.omXs).fontWeight(.semibold)
                .foregroundStyle(Color.fontPrimary)
                .textFieldStyle(.plain)
                .focused($focused)
                .onSubmit(onCommit)
                .onChange(of: text) { _, value in onSetDraft(value) }
                .onChange(of: focused) { _, isFocused in if !isFocused { onCommit() } }
                .onKeyPress(.escape) { onCancel(); return .handled }
                .onAppear { focused = true }
                .padding(.horizontal, .spacing4).padding(.vertical, .spacing2)
                .frame(width: width, alignment: .leading)
                .background(Color.grey0)
                .overlay(Rectangle().stroke(Color.buttonPrimary, lineWidth: 2))
                .accessibilityIdentifier("sheet-cell-input")
        } else {
            Text(value)
                .font(.omXs).fontWeight(.semibold).italic(isFormula)
                .foregroundStyle(isFormula ? Color.sheetFormula : Color.fontPrimary)
                .frame(width: width, alignment: .leading)
                .padding(.horizontal, .spacing6).padding(.vertical, .spacing3)
                .background(isAlternate ? Color.grey20 : Color.grey10)
                .overlay(Rectangle().stroke(Color.grey30, lineWidth: 0.7))
                .contentShape(Rectangle())
                .onTapGesture(perform: onBegin)
                .accessibilityElement(children: .ignore)
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("sheet-cell")
                .accessibilityLabel(address.name)
                .accessibilityValue(value)
        }
    }
}

#if os(iOS)
/// What the collection view cell needs to show the input.
struct SheetInlineEditorState {
    let address: SheetCellAddress
    let text: String
    let onChange: (String) -> Void
    let onCommit: (String) -> Void
    let onCancel: () -> Void
}

/// The one `sheet-cell-input` of the collection view grid. It sits on the
/// collection view over the active cell, not inside a reusable cell: every
/// SwiftUI update reloads the cells, and a reload that pulled the input out of
/// the window would blur it, and blur commits and closes it (as on web).
@MainActor
final class SheetInlineEditorOverlay {
    let editor = SheetInlineCellEditor()

    /// Shows the input over the active cell, or hides it when no cell is open.
    /// `columnCount` counts data columns; the grid adds the row-number column and two header rows.
    func update(in collectionView: UICollectionView, edit: SheetEditSession?, rowIndices: [Int], columnCount: Int,
                raw: (Int, Int) -> String, isFormula: (Int, Int) -> Bool, font: UIFont) {
        guard let edit, let address = edit.active, (0..<columnCount).contains(address.col),
              let displayRow = rowIndices.firstIndex(of: address.row) else {
            editor.dismiss()
            return
        }
        let item = (displayRow + 2) * (columnCount + 1) + address.col + 1
        collectionView.layoutIfNeeded()
        guard let frame = collectionView.layoutAttributesForItem(at: IndexPath(item: item, section: 0))?.frame else {
            editor.dismiss()
            return
        }
        if editor.superview !== collectionView { collectionView.addSubview(editor) }
        editor.layer.zPosition = 10
        collectionView.bringSubviewToFront(editor)
        editor.frame = frame
        let state = SheetInlineEditorState(address: address, text: raw(displayRow, address.col),
                                           onChange: edit.setDraft, onCommit: { edit.commit(address, $0) },
                                           onCancel: edit.cancel)
        editor.show(state, font: font, italic: isFormula(displayRow, address.col))
    }
}

/// One tap handler on the whole grid. The grid sits inside a SwiftUI scroll
/// view, whose pan handling can swallow the collection view's own selection
/// (`didSelectItemAt` never ran and the input never opened). A tap recognizer
/// on the grid gets every tap, like the web `td` click; it skips taps on the
/// open input so a tap there keeps typing instead of reopening the cell.
@MainActor
final class SheetGridTapRouter: NSObject, UIGestureRecognizerDelegate {
    private let onTap: (Int) -> Void
    private weak var editor: UIView?

    init(editor: UIView, onTap: @escaping (Int) -> Void) {
        self.editor = editor
        self.onTap = onTap
    }

    func attach(to collectionView: UICollectionView) {
        // Selection off: every tap goes through this one handler, never twice.
        collectionView.allowsSelection = false
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        collectionView.addGestureRecognizer(tap)
    }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
        guard let collectionView = recognizer.view as? UICollectionView,
              let indexPath = collectionView.indexPathForItem(at: recognizer.location(in: collectionView)) else {
            NativeDiagnostics.record(level: .info, category: "sheet_edit", message: "grid_tap_outside_cells")
            return
        }
        onTap(indexPath.item)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let editor, !editor.isHidden, let view = touch.view else { return true }
        return !view.isDescendant(of: editor)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

/// The `sheet-cell-input` field of the collection view path.
@MainActor
final class SheetInlineCellEditor: UITextField {
    var onChange: ((String) -> Void)?
    var onCommit: ((String) -> Void)?
    var onCancel: (() -> Void)?
    private var finished = false
    private let insets = UIEdgeInsets(top: .spacing2, left: .spacing4, bottom: .spacing2, right: .spacing4)

    override init(frame: CGRect) {
        super.init(frame: frame)
        autocorrectionType = .no
        autocapitalizationType = .none
        returnKeyType = .done
        layer.borderWidth = 2
        accessibilityIdentifier = "sheet-cell-input"
        addTarget(self, action: #selector(changed), for: .editingChanged)
        addTarget(self, action: #selector(commitFromReturn), for: .editingDidEndOnExit)
        addTarget(self, action: #selector(commitFromBlur), for: .editingDidEnd)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func textRect(forBounds bounds: CGRect) -> CGRect { bounds.inset(by: insets) }
    override func editingRect(forBounds bounds: CGRect) -> CGRect { bounds.inset(by: insets) }

    func show(_ state: SheetInlineEditorState, font: UIFont, italic: Bool) {
        isHidden = false
        finished = false
        let descriptor = italic ? (font.fontDescriptor.withSymbolicTraits(.traitItalic) ?? font.fontDescriptor)
                                : font.fontDescriptor
        self.font = UIFont(descriptor: descriptor, size: font.pointSize)
        textColor = UIColor(Color.fontPrimary)
        backgroundColor = UIColor(Color.grey0)
        layer.borderColor = UIColor(Color.buttonPrimary).cgColor
        onChange = state.onChange
        onCommit = state.onCommit
        onCancel = state.onCancel
        if text != state.text && !isFirstResponder { text = state.text }
        if !isFirstResponder {
            DispatchQueue.main.async { [weak self] in self?.becomeFirstResponder() }
        }
    }

    /// Hides the field without committing (cell reuse or reload).
    func dismiss() {
        finished = true
        if isFirstResponder { resignFirstResponder() }
        isHidden = true
    }

    @objc private func changed() { onChange?(text ?? "") }

    @objc private func commitFromReturn() { finish(commit: true) }

    @objc private func commitFromBlur() { finish(commit: true) }

    private func finish(commit: Bool) {
        guard !finished else { return }
        finished = true
        if commit { onCommit?(text ?? "") } else { onCancel?() }
        if isFirstResponder { resignFirstResponder() }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.key?.keyCode == .keyboardEscape }) {
            finish(commit: false)
            return
        }
        super.pressesBegan(presses, with: event)
    }
}
#endif
