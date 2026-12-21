// Hides the form accessory bar (up/down arrows and a check mark) that WKWebView
// puts above the keyboard for every focused field (owner, TestFlight 122: it
// does not belong in a native-feeling app). The keyboard, its suggestions and
// dictation stay: only the extra bar goes.
//
// WebKit has no public switch for it. The web view's content view (the view
// that becomes first responder for page inputs) gets a subclass, made once at
// runtime, whose `inputAccessoryView` is nil; the same approach other hybrid
// app shells use. Nothing else of the content view changes.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.no-accessory-bar

#if os(iOS)
import ObjectiveC
import UIKit
import WebKit

@MainActor
enum WebShellAccessoryBar {
    private static let subclassSuffix = "_OpenMatesNoAccessory"

    /// The view inside `webView` that takes the keyboard focus for page inputs.
    static func contentView(of webView: WKWebView) -> UIView? {
        webView.scrollView.subviews.first { NSStringFromClass(type(of: $0)).hasPrefix("WKContent") }
    }

    /// Returns whether the bar is hidden for this web view.
    @discardableResult
    static func hide(in webView: WKWebView) -> Bool {
        guard let content = contentView(of: webView) else {
            NativeDiagnostics.warning("Web shell accessory bar not hidden: no content view", category: "app_interface")
            return false
        }
        let original: AnyClass = type(of: content)
        let name = NSStringFromClass(original)
        if name.hasSuffix(subclassSuffix) { return true }
        let subclassName = name + subclassSuffix
        var subclass: AnyClass? = NSClassFromString(subclassName)
        if subclass == nil, let made = objc_allocateClassPair(original, subclassName, 0) {
            let block: @convention(block) (AnyObject) -> UIView? = { _ in nil }
            let selector = #selector(getter: UIResponder.inputAccessoryView)
            guard let method = class_getInstanceMethod(UIView.self, selector) else { return false }
            class_addMethod(made, selector, imp_implementationWithBlock(block), method_getTypeEncoding(method))
            objc_registerClassPair(made)
            subclass = made
        }
        guard let subclass else { return false }
        object_setClass(content, subclass)
        return true
    }
}
#endif
