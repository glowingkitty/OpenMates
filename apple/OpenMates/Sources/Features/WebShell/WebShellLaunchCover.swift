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
// Assertions: apple-web-interface.shell.launch-cover, apple-web-interface.shell.never-blank-start

#if os(iOS)
import UIKit
import WebKit

@MainActor
final class WebShellLaunchCover {
    nonisolated static let maximumAge: TimeInterval = 7 * 24 * 3600
    /// The picture is of this app build's page only: an older build's picture may
    /// show a layout that build got wrong (iPhone builds 126 and 127 showed the
    /// start screen shifted sideways).
    nonisolated static var fileName: String {
        let build = (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0")
            .filter { $0.isLetter || $0.isNumber || $0 == "." }
        return "start-screen-\(build).jpg"
    }

    private let folder: URL
    private weak var shown: UIImageView?

    init(folder: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("web-shell-cover", isDirectory: true)) {
        self.folder = folder
    }

    private var file: URL { folder.appendingPathComponent(Self.fileName) }

    /// Only a page at its place is kept: never one moved sideways or zoomed.
    nonisolated static func isKeepable(contentOffset: CGPoint, zoomScale: CGFloat, minimumZoomScale: CGFloat) -> Bool {
        abs(contentOffset.x) < 1 && abs(zoomScale - max(minimumZoomScale, 1)) < 0.01
    }

    /// The kept picture, if it is fresh and taken at this screen size.
    nonisolated static func isUsable(pictureSize: CGSize, screenSize: CGSize, age: TimeInterval) -> Bool {
        guard age >= 0, age < maximumAge else { return false }
        return abs(pictureSize.width - screenSize.width) < 1 && abs(pictureSize.height - screenSize.height) < 1
    }

    func keptPicture(for screenSize: CGSize, scale: CGFloat) -> UIImage? {
        #if DEBUG
        // UI test only: a red-left, blue-right picture shows a shifted cover at once.
        if ProcessInfo.processInfo.environment["OPENMATES_UI_TEST_LAUNCH_COVER"] == "1" {
            return UIGraphicsImageRenderer(size: screenSize).image { context in
                let halfWidth = screenSize.width / 2
                context.cgContext.setFillColor(UIColor.red.cgColor)
                context.fill(CGRect(x: 0, y: 0, width: halfWidth, height: screenSize.height))
                context.cgContext.setFillColor(UIColor.blue.cgColor)
                context.fill(CGRect(x: halfWidth, y: 0, width: halfWidth, height: screenSize.height))
            }
        }
        #endif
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
        // Only at the container's real size: sized from the screen before layout
        // the picture sat shifted sideways (owner, iPhone, 22 Dec).
        guard let screen = container.window?.screen, !container.bounds.isEmpty, shown == nil,
              let image = keptPicture(for: container.bounds.size, scale: screen.scale)
        else { return false }
        let view = UIImageView(image: image)
        view.frame = container.bounds
        view.contentMode = .scaleToFill
        view.clipsToBounds = true
        view.isUserInteractionEnabled = true
        view.accessibilityIdentifier = "web-interface-launch-cover"
        container.addSubview(view)
        shown = view
        // It stays until the page really drew (WebShellStartGuard.swift), never on a
        // timer: a timer uncovered a blank page on iPhone builds 126 and 127.
        NativeDiagnostics.event("web_shell_cover_shown", category: "app_interface", flags: [:])
        return true
    }

    var isShown: Bool { shown != nil }

    /// Follows the container's size; a picture that no longer fits it goes.
    func layout(in container: UIView) {
        guard let view = shown, view.superview === container, let image = view.image else { return }
        guard Self.isUsable(pictureSize: image.size, screenSize: container.bounds.size, age: 0) else {
            shown = nil
            view.removeFromSuperview()
            return
        }
        view.frame = container.bounds
    }

    func hide() {
        guard let view = shown else { return }
        shown = nil
        UIView.animate(withDuration: 0.12, animations: { view.alpha = 0 }, completion: { _ in view.removeFromSuperview() })
    }

    /// Keeps a picture of what the web view shows now (a signed-in start screen).
    func keep(from webView: WKWebView) {
        guard WebShellController.isTouchDevice, webView.window != nil, webView.bounds.width > 0 else { return }
        let scroll = webView.scrollView
        guard Self.isKeepable(contentOffset: scroll.contentOffset, zoomScale: scroll.zoomScale,
                              minimumZoomScale: scroll.minimumZoomScale) else {
            NativeDiagnostics.event("web_shell_cover_not_kept_moved", category: "app_interface", flags: [:])
            return
        }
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

    /// Deletes every kept picture of this server, of any build.
    func forget() {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for name in names where name.hasPrefix("start-screen") {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
    }
}
#endif
