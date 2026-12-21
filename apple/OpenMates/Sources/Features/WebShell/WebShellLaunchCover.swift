// Launch cover: a picture of the last start screen, shown the moment the app
// opens while the web view boots behind it (owner, TestFlight 122: "still
// ~3 s until I see any chats").
//
// WKWebView needs its own web content process, the page's scripts and the
// local chat database before the first chat row is drawn; that cannot get
// below about a second on an iPhone. The cover hides that wait: after a
// start screen with chats was drawn, the app keeps one picture of it; at the
// next cold start that picture is on screen with the first frame and is
// faded out as soon as the page reports its own start screen. Touches are
// held by the cover, so nothing is tapped on a picture.
//
// Privacy: the picture shows chat titles, as iOS's own app switcher picture
// does. It is kept only in the app's caches folder with complete file
// protection (unreadable while the phone is locked), never uploaded or
// logged, and deleted on sign-out, when a page reports no signed-in start
// screen, and after 7 days.
//
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.launch-cover

#if os(iOS)
import UIKit
import WebKit

@MainActor
final class WebShellLaunchCover {
    nonisolated static let maximumAge: TimeInterval = 7 * 24 * 3600
    /// The cover never stays longer than this, even if the page never reports.
    nonisolated static let longestShown: Duration = .seconds(4)

    private let folder: URL
    private weak var shown: UIView?

    init(folder: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("web-shell-cover", isDirectory: true)) {
        self.folder = folder
    }

    private var file: URL { folder.appendingPathComponent("start-screen.jpg") }

    /// The kept picture, if it is fresh and taken at this screen size.
    nonisolated static func isUsable(pictureSize: CGSize, screenSize: CGSize, age: TimeInterval) -> Bool {
        guard age >= 0, age < maximumAge else { return false }
        return abs(pictureSize.width - screenSize.width) < 1 && abs(pictureSize.height - screenSize.height) < 1
    }

    func keptPicture(for screenSize: CGSize, scale: CGFloat) -> UIImage? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: file.path),
              let modified = attributes[.modificationDate] as? Date,
              let data = try? Data(contentsOf: file),
              let image = UIImage(data: data, scale: scale) else { return nil }
        guard Self.isUsable(pictureSize: image.size, screenSize: screenSize,
                            age: Date().timeIntervalSince(modified)) else {
            forget()
            return nil
        }
        return image
    }

    /// Puts the kept picture over `container` until `hide()`; returns whether it did.
    @discardableResult
    func show(over container: UIView) -> Bool {
        // Not in a window yet at launch: the web view itself is sized to the screen.
        let screen = container.window?.screen ?? UIScreen.main
        guard shown == nil, let image = keptPicture(for: screen.bounds.size, scale: screen.scale)
        else { return false }
        let view = UIImageView(image: image)
        view.frame = container.bounds.isEmpty ? screen.bounds : container.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.contentMode = .top
        view.isUserInteractionEnabled = true
        view.accessibilityIdentifier = "web-interface-launch-cover"
        container.addSubview(view)
        shown = view
        NativeDiagnostics.event("web_shell_cover_shown", category: "app_interface", flags: [:])
        Task { @MainActor [weak self, weak view] in
            try? await Task.sleep(for: Self.longestShown)
            guard let self, let view, self.shown === view else { return }
            NativeDiagnostics.event("web_shell_cover_timeout", category: "app_interface", flags: [:])
            self.hide()
        }
        return true
    }

    var isShown: Bool { shown != nil }

    func hide() {
        guard let view = shown else { return }
        shown = nil
        UIView.animate(withDuration: 0.12, animations: { view.alpha = 0 }, completion: { _ in view.removeFromSuperview() })
    }

    /// Keeps a picture of what the web view shows now (a signed-in start screen).
    func keep(from webView: WKWebView) {
        guard WebShellController.isTouchDevice, webView.window != nil, webView.bounds.width > 0 else { return }
        let configuration = WKSnapshotConfiguration()
        configuration.afterScreenUpdates = true
        webView.takeSnapshot(with: configuration) { [folder, file] image, _ in
            guard let data = image?.jpegData(compressionQuality: 0.8) else { return }
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try data.write(to: file, options: [.atomic, .completeFileProtection])
            } catch {
                NativeDiagnostics.warning("Web shell cover not kept: \(type(of: error))", category: "app_interface")
            }
        }
    }

    func forget() {
        try? FileManager.default.removeItem(at: file)
    }
}
#endif
