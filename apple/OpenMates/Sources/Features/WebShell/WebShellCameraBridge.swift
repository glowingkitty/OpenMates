// The web interface's camera (owner crash report, TASK-6546 follow-up): the
// composer's camera button opens the system camera natively instead of the web
// page's file input.
//
// Why: with the page's own camera input, iOS ended the web content process
// while the camera was open (memory), the photo had no page left to go to, and
// the page reloaded hidden behind the camera. Here the app keeps the photo,
// already downscaled (longest edge 2560 px, JPEG), in its caches folder until
// the page confirms it has added it to the composer, so a page that is
// reloaded meanwhile receives it on its next start (`camera.pending`).
// The photo only goes to this app's own page; nothing is uploaded here.
//
// Bridge messages (WebShellBridge.swift):
//   camera.capture  -> opens the camera; replies {photo} or {cancelled: true}
//   camera.pending  -> {photo} kept from an earlier capture, or {}
//   camera.consumed {id} -> deletes the kept photo
// photo = {id, mime, name, data (base64)}
//
// Web side: frontend/packages/ui/src/services/nativeAppShell.ts (nativeCameraCapture)
// Design: docs/architecture/apple/web-interface-shell.md
// Specification: specifications/features/apple-web-interface/specification.yml
// Assertions: apple-web-interface.shell.content-process-recovery

#if os(iOS)
import UIKit
import UniformTypeIdentifiers

@MainActor
final class WebShellCameraBridge: NSObject {
    nonisolated static let maxPixelEdge: CGFloat = 2560
    nonisolated static let jpegQuality: CGFloat = 0.85

    private let folder: URL
    private var pendingReply: ((Any?, String?) -> Void)?

    init(folder: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("web-shell-camera", isDirectory: true)) {
        self.folder = folder
    }

    func handle(_ type: String, body: [String: Any], presenter: UIViewController?,
                reply: @escaping (Any?, String?) -> Void) {
        switch type {
        case "camera.capture":
            capture(presenter: presenter, reply: reply)
        case "camera.pending":
            reply(keptPhoto().map { ["photo": $0] } ?? [:], nil)
        case "camera.consumed":
            guard let id = body["id"] as? String, Self.isPhotoID(id) else {
                reply(nil, "invalid-message")
                return
            }
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(id + ".jpg"))
            reply(["ok": true], nil)
        default:
            reply(nil, "unknown-type")
        }
    }

    private func capture(presenter: UIViewController?, reply: @escaping (Any?, String?) -> Void) {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            reply(nil, "camera-unavailable")
            return
        }
        guard let presenter else {
            reply(nil, "unavailable")
            return
        }
        pendingReply?(["cancelled": true], nil)
        pendingReply = reply
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier]
        picker.delegate = self
        NativeDiagnostics.event("web_shell_camera_open", category: "app_interface", flags: [:])
        presenter.present(picker, animated: true)
    }

    private func finish(with image: UIImage?) {
        let reply = pendingReply
        pendingReply = nil
        guard let image else {
            reply?(["cancelled": true], nil)
            return
        }
        guard let data = Self.downscaledJPEG(image) else {
            NativeDiagnostics.warning("Web shell camera photo could not be encoded", category: "app_interface")
            reply?(nil, "encode-failed")
            return
        }
        let id = UUID().uuidString.lowercased()
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            // Only the newest photo is kept: one capture at a time.
            for old in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] {
                try? FileManager.default.removeItem(at: old)
            }
            try data.write(to: folder.appendingPathComponent(id + ".jpg"), options: [.atomic, .completeFileProtection])
        } catch {
            NativeDiagnostics.warning("Web shell camera photo not kept: \(type(of: error))", category: "app_interface")
        }
        NativeDiagnostics.event("web_shell_camera_photo", category: "app_interface", flags: [:],
                                counts: ["kilobytes": data.count / 1024])
        reply?(["photo": Self.photo(id: id, data: data)], nil)
    }

    /// The photo kept from a capture the page has not confirmed yet.
    private func keptPhoto() -> [String: Any]? {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        guard let file = files.first(where: { $0.pathExtension == "jpg" }),
              let data = try? Data(contentsOf: file) else { return nil }
        let id = file.deletingPathExtension().lastPathComponent
        guard Self.isPhotoID(id) else { return nil }
        return Self.photo(id: id, data: data)
    }

    nonisolated static func photo(id: String, data: Data) -> [String: Any] {
        ["id": id, "mime": "image/jpeg", "name": "camera_\(id.prefix(8)).jpg", "data": data.base64EncodedString()]
    }

    nonisolated static func isPhotoID(_ id: String) -> Bool {
        UUID(uuidString: id) != nil
    }

    /// The longest edge at most `maxPixelEdge`, orientation applied, as JPEG.
    nonisolated static func downscaledJPEG(_ image: UIImage) -> Data? {
        let size = targetSize(for: image.size, scale: image.scale)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let rendered = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        return rendered.jpegData(compressionQuality: jpegQuality)
    }

    nonisolated static func targetSize(for pointSize: CGSize, scale: CGFloat) -> CGSize {
        let pixels = CGSize(width: pointSize.width * scale, height: pointSize.height * scale)
        let longest = max(pixels.width, pixels.height)
        guard longest > maxPixelEdge, longest > 0 else { return pixels }
        let factor = maxPixelEdge / longest
        return CGSize(width: (pixels.width * factor).rounded(), height: (pixels.height * factor).rounded())
    }
}

extension WebShellCameraBridge: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        let image = info[.originalImage] as? UIImage
        picker.dismiss(animated: true)
        finish(with: image)
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        finish(with: nil)
    }
}
#endif
