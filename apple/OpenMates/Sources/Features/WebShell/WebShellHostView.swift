// Hosts the web interface's single WKWebView in the SwiftUI root, edge to
// edge. The web app draws everything, including safe-area padding; WKWebView
// itself moves content above the keyboard, so SwiftUI must not resize it.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.real-origin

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
        controller.webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        controller.webView.accessibilityIdentifier = "web-interface-shell"
        container.addSubview(controller.webView)
        // Cold start: the last start screen is on screen at once, until the page draws its own.
        if !controller.isPageReady, WebShellController.isTouchDevice {
            controller.launchCover.show(over: container)
        }
        controller.startIfNeeded()
        controller.consumeExternalURL()
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}

/// Applies the page's theme once the already running web view is in a window.
private final class WebShellContainerView: UIView {
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { WebShellController.shared.applyPageTheme() }
    }
}
#endif
