// Hosts the web interface's single WKWebView in the SwiftUI root, edge to
// edge. The web app draws everything, including safe-area padding. While a
// docked keyboard is up, the web view ends at the keyboard's top edge, so the
// page lays out in the visible area (iPhone, iPad portrait and landscape, Split
// View, Stage Manager); SwiftUI itself never resizes it.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.real-origin, apple-web-interface.shell.ipad-layout

#if os(iOS)
import SwiftUI
import UIKit
import WebKit

struct WebShellHostView: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
        let controller = WebShellController.shared
        let container = WebShellContainerView()
        container.backgroundColor = controller.webView.backgroundColor
        controller.webView.removeFromSuperview()
        controller.webView.frame = container.bounds
        controller.webView.autoresizingMask = []
        controller.webView.accessibilityIdentifier = "web-interface-shell"
        container.addSubview(controller.webView)
        container.webView = controller.webView
        if WebShellController.isTouchDevice { container.followKeyboard() }
        // The cold-start cover goes on at the container's first real layout
        // (layoutSubviews), never at the screen size before it: placed early it
        // showed shifted sideways (owner, iPhone, 22 Dec; first found in session 42a5).
        controller.startIfNeeded()
        controller.consumeExternalURL()
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}

/// Applies the page's theme once the already running web view is in a window,
/// and keeps the web view above a docked keyboard.
final class WebShellContainerView: UIView {
    weak var webView: WKWebView?
    /// How much of the bottom the keyboard covers, in this view's points.
    private(set) var keyboardOverlap: CGFloat = 0
    /// The container lives as long as the app; the observers hold it weakly.
    private var keyboardObservers: [NSObjectProtocol] = []
    private var didLayoutFirstFrame = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            setNeedsLayout()
            WebShellController.shared.applyPageTheme()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        webView?.frame = WebShellKeyboardFrame.webViewFrame(in: bounds, keyboardOverlap: keyboardOverlap)
        guard !bounds.isEmpty, window != nil else { return }
        let controller = WebShellController.shared
        controller.launchCover.layout(in: self)
        if !didLayoutFirstFrame {
            didLayoutFirstFrame = true
            // Cold start: the last start screen is on screen at once, until the page draws its own.
            if !controller.isPageReady, WebShellController.isTouchDevice {
                controller.launchCover.show(over: self)
            }
        }
    }

    func followKeyboard() {
        let center = NotificationCenter.default
        for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillHideNotification] {
            keyboardObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let info = note.userInfo ?? [:]
                let hiding = note.name == UIResponder.keyboardWillHideNotification
                let screenFrame = (info[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .null
                let duration = (info[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
                let curve = (info[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.uintValue
                    ?? UInt(UIView.AnimationCurve.easeInOut.rawValue)
                MainActor.assumeIsolated {
                    self?.keyboardDidMove(to: hiding ? .null : screenFrame, duration: duration, curve: curve)
                }
            })
        }
    }

    /// `screenFrame` is in the screen's coordinates, as the keyboard notifications give it.
    func keyboardDidMove(to screenFrame: CGRect, duration: TimeInterval, curve: UInt) {
        let space = window?.screen.coordinateSpace ?? UIScreen.main.coordinateSpace
        let frame = screenFrame.isNull ? CGRect.null : convert(screenFrame, from: space)
        let overlap = WebShellKeyboardFrame.overlap(keyboard: frame, in: bounds)
        guard abs(overlap - keyboardOverlap) > 0.5 else { return }
        keyboardOverlap = overlap
        setNeedsLayout()
        UIView.animate(withDuration: duration, delay: 0,
                       options: [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState]) {
            self.layoutIfNeeded()
        }
    }

}

/// The web view's frame next to the keyboard (pure, for the unit tests).
enum WebShellKeyboardFrame {
    /// The part of `bounds` a docked keyboard covers from the bottom. A floating
    /// or split iPad keyboard, which ends above the bottom edge, covers nothing:
    /// the page stays full size under it.
    nonisolated static func overlap(keyboard: CGRect, in bounds: CGRect) -> CGFloat {
        guard !keyboard.isNull, !keyboard.isEmpty, keyboard.maxY >= bounds.maxY - 1 else { return 0 }
        return min(max(bounds.maxY - keyboard.minY, 0), bounds.height)
    }

    nonisolated static func webViewFrame(in bounds: CGRect, keyboardOverlap: CGFloat) -> CGRect {
        CGRect(x: bounds.minX, y: bounds.minY, width: bounds.width,
               height: max(bounds.height - keyboardOverlap, 0))
    }
}
#endif
