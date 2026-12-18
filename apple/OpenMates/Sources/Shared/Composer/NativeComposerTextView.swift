// Long-lived TextKit 2 platform adapter for the native composer controller.
// The adapter projects attributed content, UTF-16 selection, and accessibility.
// Localized labels and action names are injected by the product host.
// Ordered embed descriptors follow the canonical ComposerDocument node order.
// Platform view and controller identities remain stable during synchronization.
// Specification: specifications/features/message-input/specification.yml
// Assertions: message-input.recording.lifecycle, message-input.embeds.gated-send

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/enter_message/MessageInput.svelte
// CSS:     frontend/packages/ui/src/styles/fields.css
// ────────────────────────────────────────────────────────────────────

import Foundation
import OSLog
import SwiftUI

#if canImport(UIKit)
import UIKit
import UIKit.UIGestureRecognizerSubclass
#elseif canImport(AppKit)
import AppKit
#endif

enum NativeComposerAccessibilityStrategy {
    case syntheticDescriptors
    case hostedAttachments
}

struct NativeComposerEmbedAccessibilityDescriptor: Equatable {
    let nodeID: String
    let label: String
    let actionNames: [String]
}

struct NativeComposerPIIDecoration: Equatable {
    let id: String
    let range: NSRange
}

@MainActor
final class NativeComposerTextView: NSObject {
    typealias AccessibilityAction = (name: String, handler: @MainActor @Sendable () -> Bool)

    let controller: NativeComposerController
    private(set) var embedAccessibilityElements: [NativeComposerEmbedAccessibilityDescriptor] = []
    private(set) var lastControllerError: NativeComposerControllerError?

    private let editorAccessibilityLabel: String
    private let editorAccessibilityHint: String
    private let editorAccessibilityIdentifier: String
    private let accessibilityStrategy: NativeComposerAccessibilityStrategy
    private let embedAccessibilityLabel: (ComposerNodeV1) -> String
    private let embedAccessibilityActions: (ComposerNodeV1) -> [AccessibilityAction]
    var onCanonicalMarkdownChange: @MainActor (String) -> Void
    var onFocusChange: @MainActor (Bool) -> Void
    var onSubmit: @MainActor () -> Void
    var onTabKey: @MainActor () -> Bool = { false }
    /// The host's focus binding, mirrored before each UIKit reconciliation.
    var focusRequested = false
    private var actionsByEmbedID: [String: [AccessibilityAction]] = [:]
    private var isSynchronizing = false
    #if canImport(UIKit)
    var onScroll: @MainActor (UIScrollView) -> Void = { _ in }
    private var isAwaitingUIKitEdit = false
    private weak var piiTapRecognizer: UITapGestureRecognizer?
    private weak var lastPIIDecorationStorage: NSTextStorage?
    private var lastAppliedPIIDecorations: [NativeComposerPIIDecoration]?
    private var lastPIIDecorationText: String?
    #endif
    private var lastSynchronizedRevision: Int?
    var synchronizedRevision: Int? { lastSynchronizedRevision }
    private var lastProjectedEmbedNodes: [ComposerNodeV1] = []
    private var lastAccessibilityNodes: [ComposerNodeV1] = []
    private var piiDecorations: [NativeComposerPIIDecoration] = []
    private var onExcludePII: (String) -> Void = { _ in }

    init(
        controller: NativeComposerController,
        accessibilityLabel: String,
        accessibilityHint: String,
        embedAccessibilityLabel: @escaping (ComposerNodeV1) -> String,
        embedAccessibilityActions: @escaping (ComposerNodeV1) -> [AccessibilityAction],
        onCanonicalMarkdownChange: @escaping @MainActor (String) -> Void,
        onFocusChange: @escaping @MainActor (Bool) -> Void,
        onSubmit: @escaping @MainActor () -> Void,
        accessibilityIdentifier: String = "message-editor",
        accessibilityStrategy: NativeComposerAccessibilityStrategy = .syntheticDescriptors
    ) {
        self.controller = controller
        self.editorAccessibilityLabel = accessibilityLabel
        self.editorAccessibilityHint = accessibilityHint
        self.editorAccessibilityIdentifier = accessibilityIdentifier
        self.accessibilityStrategy = accessibilityStrategy
        self.embedAccessibilityLabel = embedAccessibilityLabel
        self.embedAccessibilityActions = embedAccessibilityActions
        self.onCanonicalMarkdownChange = onCanonicalMarkdownChange
        self.onFocusChange = onFocusChange
        self.onSubmit = onSubmit
        super.init()
        rebuildEmbedAccessibilityElements()
    }

    #if canImport(UIKit)
    func makePlatformView() -> UITextView {
        let textView: UITextView
        #if DEBUG && !OPENMATES_SHARE_EXTENSION
        if ProcessInfo.processInfo.arguments.contains("--ui-test-composer-focus-trace") {
            textView = NativeComposerFocusProbeTextView(usingTextLayoutManager: true)
        } else { textView = NativeComposerEditorTextView(usingTextLayoutManager: true) }
        #else
        textView = NativeComposerEditorTextView(usingTextLayoutManager: true)
        #endif
        textView.delegate = self
        textView.autocapitalizationType = .none
        let piiTapRecognizer = UITapGestureRecognizer(target: self, action: #selector(handlePIITap(_:)))
        piiTapRecognizer.cancelsTouchesInView = false
        piiTapRecognizer.delegate = self
        piiTapRecognizer.isEnabled = !piiDecorations.isEmpty
        textView.addGestureRecognizer(piiTapRecognizer)
        self.piiTapRecognizer = piiTapRecognizer
        synchronize(textView)
        return textView
    }

    func synchronize(_ textView: UITextView) {
        guard !isAwaitingUIKitEdit else { return }
        isSynchronizing = true
        defer { isSynchronizing = false }
        let embedNodes = controller.document.nodes.filter { $0.kind == "embed" }
        let embedPresentationChanged = embedNodes != lastProjectedEmbedNodes
        var didReprojectText = false
        // TextKit can retain an old attachment view when only its semantic
        // payload changes. Re-project that atom even though its replacement
        // character leaves the plain string unchanged. Ordinary equal-text
        // edits still keep UIKit's live text storage and input attributes.
        if lastSynchronizedRevision != controller.revision,
           (textView.attributedText.string != controller.attributedString.string
            || embedPresentationChanged) {
            textView.attributedText = styledAttributedString(controller.attributedString)
            didReprojectText = true
            if embedPresentationChanged {
                #if !OPENMATES_SHARE_EXTENSION
                NativeDiagnostics.event(
                    "composer_embed_reprojected",
                    category: "apple_composer",
                    counts: ["embed_count": embedNodes.count]
                )
                #endif
            }
        }
        lastSynchronizedRevision = controller.revision
        lastProjectedEmbedNodes = embedNodes
        applyPIIDecorations(to: textView.textStorage, force: didReprojectText)
        if textView.selectedRange != controller.selection {
            textView.selectedRange = controller.selection
        }
        // Writing typing attributes or accessibility text while the keyboard
        // runs its task queue blocks the main thread in
        // UIKeyboardTaskQueue.waitUntilAllTasksAreFinished (0.36.0 hang
        // reports); SwiftUI synchronizes on every update, so write changes only.
        if !NSDictionary(dictionary: textView.typingAttributes).isEqual(to: textAttributes) {
            textView.typingAttributes = textAttributes
        }
        if textView.accessibilityIdentifier != editorAccessibilityIdentifier {
            textView.accessibilityIdentifier = editorAccessibilityIdentifier
        }
        if textView.accessibilityLabel != editorAccessibilityLabel { textView.accessibilityLabel = editorAccessibilityLabel }
        if textView.accessibilityHint != editorAccessibilityHint { textView.accessibilityHint = editorAccessibilityHint }
        // UITextView exposes its current text to accessibility; do not freeze a snapshot.
        if rebuildEmbedAccessibilityElementsIfNeeded() {
            switch accessibilityStrategy {
            case .hostedAttachments:
                // Keep UIKit's traversal of the real hosted preview controls.
                // A synthetic list replaces those children when an atom changes
                // status, hiding playback/retry/removal after re-projection.
                textView.accessibilityElements = nil
            case .syntheticDescriptors:
                textView.accessibilityElements = embedAccessibilityElements.map { descriptor in
                    let element = UIAccessibilityElement(accessibilityContainer: textView)
                    element.accessibilityIdentifier = descriptor.nodeID
                    element.accessibilityLabel = descriptor.label
                    element.accessibilityTraits = .button
                    element.accessibilityCustomActions = (actionsByEmbedID[descriptor.nodeID] ?? []).map { action in
                        UIAccessibilityCustomAction(name: action.name) { _ in action.handler() }
                    }
                    return element
                }
            }
        }
    }
    #elseif canImport(AppKit)
    func makePlatformView() -> NSTextView {
        let textView = NSTextView(usingTextLayoutManager: true)
        textView.delegate = self
        synchronize(textView)
        return textView
    }

    func synchronize(_ textView: NSTextView) {
        isSynchronizing = true
        defer { isSynchronizing = false }
        if lastSynchronizedRevision != controller.revision {
            textView.textStorage?.setAttributedString(styledAttributedString(controller.attributedString))
            lastSynchronizedRevision = controller.revision
        }
        textView.setSelectedRange(controller.selection)
        textView.typingAttributes = textAttributes
        textView.setAccessibilityIdentifier(editorAccessibilityIdentifier)
        textView.setAccessibilityLabel(editorAccessibilityLabel)
        textView.setAccessibilityHelp(editorAccessibilityHint)
        rebuildEmbedAccessibilityElementsIfNeeded()
    }
    #endif

    func performAccessibilityAction(named name: String, forEmbedID nodeID: String) -> Bool {
        guard let action = actionsByEmbedID[nodeID]?.first(where: { $0.name == name }) else {
            return false
        }
        return action.handler()
    }

    func updatePIIDecorations(_ decorations: [NativeComposerPIIDecoration], onExclude: @escaping (String) -> Void) {
        piiDecorations = decorations
        onExcludePII = onExclude
        #if canImport(UIKit)
        piiTapRecognizer?.isEnabled = !decorations.isEmpty
        #endif
    }

    @discardableResult
    func excludePII(atUTF16Offset offset: Int) -> Bool {
        guard let decoration = piiDecorations.first(where: { NSLocationInRange(offset, $0.range) }) else { return false }
        onExcludePII(decoration.id)
        return true
    }

    private func rebuildEmbedAccessibilityElements() {
        let embeds = controller.document.nodes.filter { $0.kind == "embed" }
        actionsByEmbedID = Dictionary(uniqueKeysWithValues: embeds.map { node in
            (node.id, embedAccessibilityActions(node))
        })
        embedAccessibilityElements = embeds.map { node in
            NativeComposerEmbedAccessibilityDescriptor(
                nodeID: node.id,
                label: embedAccessibilityLabel(node),
                actionNames: actionsByEmbedID[node.id]?.map { $0.name } ?? []
            )
        }
    }

    @discardableResult
    private func rebuildEmbedAccessibilityElementsIfNeeded() -> Bool {
        let embeds = controller.document.nodes.filter { $0.kind == "embed" }
        guard embeds != lastAccessibilityNodes else { return false }
        lastAccessibilityNodes = embeds
        rebuildEmbedAccessibilityElements()
        return true
    }

    private var textAttributes: [NSAttributedString.Key: Any] {
        let paragraphStyle = NSMutableParagraphStyle()
        paragraphStyle.minimumLineHeight = 25.6
        paragraphStyle.maximumLineHeight = 25.6
        // Web body typography supplies --font-weight-p: 500 to ProseMirror.
        #if OPENMATES_SHARE_EXTENSION && canImport(UIKit)
        let font = UIFont.preferredFont(forTextStyle: .body)
        return [
            .font: font,
            .foregroundColor: UIColor.label,
            .paragraphStyle: paragraphStyle,
        ]
        #elseif OPENMATES_SHARE_EXTENSION && canImport(AppKit)
        let font = NSFont.preferredFont(forTextStyle: .body)
        return [
            .font: font,
            .foregroundColor: NSColor.labelColor,
            .paragraphStyle: paragraphStyle,
        ]
        #elseif canImport(UIKit)
        let font = UIFont(name: FontRegistration.mediumPostScriptName, size: 16)
            ?? UIFont.systemFont(ofSize: 16, weight: .medium)
        return [
            .font: font,
            .foregroundColor: UIColor(Color.fontPrimary),
            .paragraphStyle: paragraphStyle,
        ]
        #elseif canImport(AppKit)
        let font = NSFont(name: FontRegistration.mediumPostScriptName, size: 16)
            ?? NSFont.systemFont(ofSize: 16, weight: .medium)
        return [
            .font: font,
            .foregroundColor: NSColor(Color.fontPrimary),
            .paragraphStyle: paragraphStyle,
        ]
        #endif
    }

    private func styledAttributedString(_ source: NSAttributedString) -> NSAttributedString {
        let styled = NSMutableAttributedString(attributedString: source)
        styled.addAttributes(textAttributes, range: NSRange(location: 0, length: styled.length))
        return styled
    }

    #if canImport(UIKit)
    private func applyPIIDecorations(to storage: NSTextStorage, force: Bool) {
        // A focus redraw must not invalidate TextKit attachment views by editing
        // identical highlight attributes. Text changes and re-projection still
        // restore highlights; a changed decoration set still clears old ranges.
        guard force || lastPIIDecorationStorage !== storage
            || lastAppliedPIIDecorations != piiDecorations
            || lastPIIDecorationText != storage.string else { return }
        defer {
            lastPIIDecorationStorage = storage
            lastAppliedPIIDecorations = piiDecorations
            lastPIIDecorationText = storage.string
        }
        let fullRange = NSRange(location: 0, length: storage.length)
        storage.removeAttribute(.backgroundColor, range: fullRange)
        #if OPENMATES_SHARE_EXTENSION
        let highlightColor = UIColor.systemYellow.withAlphaComponent(0.35)
        #else
        let highlightColor = UIColor(Color.warning).withAlphaComponent(0.35)
        #endif
        for decoration in piiDecorations where NSMaxRange(decoration.range) <= storage.length {
            storage.addAttribute(
                .backgroundColor,
                value: highlightColor,
                range: decoration.range
            )
        }
    }

    @objc private func handlePIITap(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended, let textView = recognizer.view as? UITextView,
              let position = textView.closestPosition(to: recognizer.location(in: textView)) else { return }
        let offset = textView.offset(from: textView.beginningOfDocument, to: position)
        _ = excludePII(atUTF16Offset: offset)
    }
    #endif

    private func applyPlatformEdit(
        range: NSRange,
        replacement: String
    ) -> Bool {
        do {
            try controller.setSelection(range)
            try controller.replaceSelection(with: replacement)
            lastControllerError = nil
        } catch let error as NativeComposerControllerError {
            lastControllerError = error
        } catch {
            lastControllerError = .platformSynchronizationFailed
        }
        return false
    }

    private func notifyCanonicalMarkdownChange() {
        do {
            onCanonicalMarkdownChange(try controller.canonicalMarkdown())
        } catch {
            #if OPENMATES_SHARE_EXTENSION
            Logger(subsystem: "org.openmates.app.share", category: "native_composer")
                .warning("Native composer serialization failed: \(String(describing: type(of: error)), privacy: .public)")
            #else
            NativeDiagnostics.warning(
                "Native composer serialization failed: \(type(of: error))",
                category: "apple_composer"
            )
            #endif
        }
    }

    private func applyPlatformSelection(_ range: NSRange) {
        do {
            try controller.setSelection(range)
            lastControllerError = nil
        } catch let error as NativeComposerControllerError {
            lastControllerError = error
        } catch {
            lastControllerError = .platformSynchronizationFailed
        }
    }

    #if canImport(AppKit)
    private func applyIncrementalEdit(
        to textView: NSTextView,
        range: NSRange,
        replacement: String
    ) {
        isSynchronizing = true
        defer { isSynchronizing = false }
        textView.textStorage?.beginEditing()
        textView.textStorage?.replaceCharacters(
            in: range,
            with: NSAttributedString(string: replacement, attributes: textAttributes)
        )
        textView.textStorage?.endEditing()
        if textView.textStorage?.string != controller.attributedString.string {
            textView.textStorage?.setAttributedString(styledAttributedString(controller.attributedString))
        }
        lastSynchronizedRevision = controller.revision
        textView.setSelectedRange(controller.selection)
        textView.typingAttributes = textAttributes
        rebuildEmbedAccessibilityElementsIfNeeded()
    }
    #endif
}
#if canImport(UIKit)
extension NativeComposerTextView: UIGestureRecognizerDelegate {
    // Highlight exclusion augments editing. It must never win recognition over
    // UITextView's own first-tap focus, caret placement, or selection gestures.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        gestureRecognizer === piiTapRecognizer || otherGestureRecognizer === piiTapRecognizer
    }
}
#endif

#if canImport(UIKit)
extension NativeComposerTextView: UITextViewDelegate {
    /// Web parity: the editor focuses on a direct tap or an explicit focus
    /// request, never because a tapped control (follow-up, microphone) left the
    /// screen. Assistive technologies keep their own activation paths.
    func textViewShouldBeginEditing(_ textView: UITextView) -> Bool {
        let allowed = shouldBeginEditing(textView)
        #if DEBUG && !OPENMATES_SHARE_EXTENSION
        (textView as? NativeComposerFocusProbeTextView)?.recordFocusProbe(phase: 13, outcome: allowed)
        #endif
        return allowed
    }

    private func shouldBeginEditing(_ textView: UITextView) -> Bool {
        if focusRequested || UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning {
            return true
        }
        if UIFocusSystem.focusSystem(for: textView)?.focusedItem === textView { return true }
        guard let editor = textView as? NativeComposerEditorTextView else { return true }
        return editor.latestTouchDownWasOnEditor
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) { onScroll(scrollView) }

    static func shouldUseTextViewInteraction(for attachment: NSTextAttachment) -> Bool {
        !(attachment is ComposerTextAttachment)
    }

    func textView(
        _ textView: UITextView,
        primaryActionFor textItem: UITextItem,
        defaultAction: UIAction
    ) -> UIAction? {
        if case .textAttachment(let attachment) = textItem.content,
           !Self.shouldUseTextViewInteraction(for: attachment) {
            return nil
        }
        return defaultAction
    }

    func textView(
        _ textView: UITextView,
        menuConfigurationFor textItem: UITextItem,
        defaultMenu: UIMenu
    ) -> UITextItem.MenuConfiguration? {
        // Composer attachment views own their open, retry, remove, and playback
        // controls. Letting UITextView also invoke its attachment interaction on
        // a long press asks UIKit to build a system preview around the embedded
        // SwiftUI hierarchy, which is not a valid TextKit attachment operation.
        // Returning nil leaves the hosted controls active and keeps the atom
        // editable through the controller without presenting UIKit's menu.
        if case .textAttachment(let attachment) = textItem.content,
           !Self.shouldUseTextViewInteraction(for: attachment) {
            return nil
        }
        return UITextItem.MenuConfiguration(menu: defaultMenu)
    }

    func textView(
        _ textView: UITextView,
        shouldChangeTextIn range: NSRange,
        replacementText text: String
    ) -> Bool {
        if text == "\t", onTabKey() { return false }
        // UIKit owns the edit transaction, including autocorrection and its cursor.
        // Mutating textStorage here and returning false cancels that transaction
        // while the keyboard still has an outstanding replacement range.
        #if DEBUG && os(iOS) && !OPENMATES_SHARE_EXTENSION
        let reaction = NativeComposerReactionMetrics.shared.begin(editorID: textView.accessibilityIdentifier)
        #endif
        _ = applyPlatformEdit(range: range, replacement: text)
        isAwaitingUIKitEdit = lastControllerError == nil
        #if DEBUG && os(iOS) && !OPENMATES_SHARE_EXTENSION
        if !isAwaitingUIKitEdit { NativeComposerReactionMetrics.shared.reject(reaction) }
        #endif
        return isAwaitingUIKitEdit
    }

    func textViewDidChange(_ textView: UITextView) {
        guard !isSynchronizing else { return }
        isAwaitingUIKitEdit = false
        applyPlatformSelection(textView.selectedRange)
        synchronize(textView)
        notifyCanonicalMarkdownChange()
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        guard !isSynchronizing, !isAwaitingUIKitEdit else { return }
        applyPlatformSelection(textView.selectedRange)
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
        #if DEBUG && !OPENMATES_SHARE_EXTENSION
        (textView as? NativeComposerFocusProbeTextView)?.recordFocusProbe(phase: 7)
        #endif
        onFocusChange(true)
    }

    func textViewDidEndEditing(_ textView: UITextView) {
        #if DEBUG && !OPENMATES_SHARE_EXTENSION
        (textView as? NativeComposerFocusProbeTextView)?.recordFocusProbe(phase: 8)
        #endif
        onFocusChange(false)
    }
}
#elseif canImport(AppKit)
extension NativeComposerTextView: NSTextViewDelegate {
    func textView(
        _ textView: NSTextView,
        shouldChangeTextIn affectedCharRange: NSRange,
        replacementString: String?
    ) -> Bool {
        if replacementString == "\t", onTabKey() { return false }
        if replacementString == "\n",
           NSApp.currentEvent?.modifierFlags.contains(.shift) != true,
           controller.canSubmit {
            onSubmit()
            return false
        }
        let shouldApplyPlatformEdit = applyPlatformEdit(
            range: affectedCharRange,
            replacement: replacementString ?? ""
        )
        if lastControllerError == nil {
            applyIncrementalEdit(
                to: textView,
                range: affectedCharRange,
                replacement: replacementString ?? ""
            )
            notifyCanonicalMarkdownChange()
        }
        return shouldApplyPlatformEdit
    }

    func textViewDidChangeSelection(_ notification: Notification) {
        guard !isSynchronizing else { return }
        guard let textView = notification.object as? NSTextView else { return }
        applyPlatformSelection(textView.selectedRange())
    }

    func textDidBeginEditing(_ notification: Notification) {
        onFocusChange(true)
    }

    func textDidEndEditing(_ notification: Notification) {
        onFocusChange(false)
    }
}
#endif

#if canImport(UIKit)
/// Composer text view that knows whether the latest touch-down in its window
/// landed on it, so editing can be limited to a user tap or the host's explicit
/// focus request. No clock: a busy main thread can delay UIKit's tap-to-edit by
/// seconds, and a tap on any other control is a newer touch-down that revokes it.
class NativeComposerEditorTextView: UITextView {
    private var touchObserver: NativeComposerTouchObserver?
    private(set) var latestWindowTouchDownWasInside = false
    var latestTouchDownWasOnEditor: Bool { latestWindowTouchDownWasInside }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let observer = touchObserver, observer.view !== window {
            observer.view?.removeGestureRecognizer(observer)
            touchObserver = nil
            latestWindowTouchDownWasInside = false
        }
        guard touchObserver == nil, let window else { return }
        // UITextView's own text interaction consumes the touch before the
        // view's touchesBegan; a window recognizer sees every touch-down first,
        // including those on other controls.
        let observer = NativeComposerTouchObserver { [weak self] touchedViews in
            guard let self else { return }
            self.didObserveTouchDown(inside: touchedViews.contains { $0 === self || $0.isDescendant(of: self) })
        }
        window.addGestureRecognizer(observer)
        touchObserver = observer
    }
    func didObserveTouchDown(inside: Bool) {
        latestWindowTouchDownWasInside = inside
    }
}

/// Records a touch-down and fails at once: never claims, delays or cancels it.
private final class NativeComposerTouchObserver: UIGestureRecognizer {
    private let onTouchDown: ([UIView]) -> Void
    init(onTouchDown: @escaping ([UIView]) -> Void) {
        self.onTouchDown = onTouchDown
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        onTouchDown(touches.compactMap(\.view))
        state = .failed
    }
}
#endif

#if DEBUG && canImport(UIKit) && !OPENMATES_SHARE_EXTENSION
/// Opt-in observation only. Preserve TextKit 2 and UIKit's responder/gesture
/// decisions; never force focus or inject a replacement gesture recognizer.
@MainActor
final class NativeComposerFocusProbeTextView: NativeComposerEditorTextView {
    private static var nextProbeID = 0
    private lazy var probeID: Int = {
        Self.nextProbeID += 1
        return Self.nextProbeID
    }()
    private var probeSequence = 0

    // Phases: 1 hitTest, 2 touchesBegan, 3 touchesEnded, 4 touchesCancelled,
    // 5 become result, 6 resign result, 7 delegate began, 8 delegate ended,
    // 9 reconcile become, 10 reconcile resign, 11 window change, 12 dismantle,
    // 13 should-begin-editing decision, 14 window touch-down (ok = on this editor).
    func recordFocusProbe(phase: Int, point: CGPoint? = nil, hit: UIView? = nil,
                          outcome: Bool? = nil) {
        guard probeSequence < 256 else { return }
        probeSequence += 1
        func scaled(_ value: CGFloat) -> Int {
            guard value.isFinite else { return 0 }
            return Int(min(999_999_999, max(-999_999_999, value * 1000)).rounded())
        }
        let windowFrame = window.map { convert(bounds, to: $0) } ?? .zero
        // Three compact scalar records retain every observation below the
        // 320-character sanitation limit. Shared id/seq/p/ms bind each group.
        let common: [String: Int] = ["id": probeID, "seq": probeSequence, "p": phase,
            "ms": Int(min(9_999_999_999_999, ProcessInfo.processInfo.systemUptime * 1000))]
        var state: [String: Bool] = ["r": isFirstResponder, "cb": canBecomeFirstResponder,
            "ed": isEditable, "sl": isSelectable, "ui": isUserInteractionEnabled,
            "hi": isHidden, "wa": window != nil, "tr": isTracking,
            "dr": isDragging, "dc": isDecelerating, "he": hit != nil,
            "hs": hit === self, "hd": hit?.isDescendant(of: self) == true]
        if let outcome { state["ok"] = outcome }
        var stateCounts = common
        stateCounts["part"] = 0
        NativeDiagnostics.event("composer_focus_probe", category: "apple_composer", flags: state, counts: stateCounts)
        var geometry: [String: Int] = ["fx": scaled(windowFrame.minX), "fy": scaled(windowFrame.minY),
            "fw": scaled(windowFrame.width), "fh": scaled(windowFrame.height),
            "bx": scaled(bounds.minX), "by": scaled(bounds.minY),
            "bw": scaled(bounds.width), "bh": scaled(bounds.height),
            "ox": scaled(contentOffset.x), "oy": scaled(contentOffset.y), "a": scaled(alpha)]
        if let point { geometry["x"] = scaled(point.x); geometry["y"] = scaled(point.y) }
        geometry.merge(common) { _, new in new }
        geometry["part"] = 1
        NativeDiagnostics.event("composer_focus_probe", category: "apple_composer", counts: geometry)
        let recognizers = gestureRecognizers ?? []
        func boundedCount(_ count: Int) -> Int { min(9999, count) }
        var gestures: [String: Int] = ["n": boundedCount(recognizers.count),
            "po": boundedCount(recognizers.filter { $0.state == .possible }.count),
            "be": boundedCount(recognizers.filter { $0.state == .began }.count),
            "ch": boundedCount(recognizers.filter { $0.state == .changed }.count),
            "fa": boundedCount(recognizers.filter { $0.state == .failed }.count),
            "ca": boundedCount(recognizers.filter { $0.state == .cancelled }.count)]
        gestures.merge(common) { _, new in new }
        gestures["part"] = 2
        NativeDiagnostics.event("composer_focus_probe", category: "apple_composer", counts: gestures)
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        if event?.type == .touches { recordFocusProbe(phase: 1, point: point, hit: hit) }
        return hit
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        recordFocusProbe(phase: 2, point: touches.first?.location(in: self))
        super.touchesBegan(touches, with: event)
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        recordFocusProbe(phase: 3, point: touches.first?.location(in: self))
        super.touchesEnded(touches, with: event)
    }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        recordFocusProbe(phase: 4, point: touches.first?.location(in: self))
        super.touchesCancelled(touches, with: event)
    }
    override func didObserveTouchDown(inside: Bool) {
        super.didObserveTouchDown(inside: inside)
        recordFocusProbe(phase: 14, outcome: inside)
    }
    override func becomeFirstResponder() -> Bool {
        let result = super.becomeFirstResponder()
        recordFocusProbe(phase: 5, outcome: result)
        return result
    }
    override func resignFirstResponder() -> Bool {
        let result = super.resignFirstResponder()
        recordFocusProbe(phase: 6, outcome: result)
        return result
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        recordFocusProbe(phase: 11)
    }
}
#endif
