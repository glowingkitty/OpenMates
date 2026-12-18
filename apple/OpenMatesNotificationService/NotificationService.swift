// Specification: specifications/features/apple-notifications/specification.yml
// Assertions: apple-notifications.payload.privacy-safe, apple-notifications.action.direct-reply
// Notification Service Extension for private APNs previews.
// APNs receives only safe fallback alert text from the backend.
// This extension decrypts optional device-targeted preview ciphertext from the
// payload and replaces the visible body locally before the notification is shown.
// If decryption fails, the safe fallback body remains unchanged. A Reply target
// that cannot be stored disables only inline Reply, never the decrypted preview.

import UserNotifications
import Foundation
import OSLog

@available(macOS 10.14, iOS 10.0, *)
final class NotificationService: UNNotificationServiceExtension {
    private static let logger = Logger(subsystem: "org.openmates.app", category: "notification_service")
    private let deliveryLock = NSLock()
    private var delivery: (handler: (UNNotificationContent) -> Void, fallback: UNNotificationContent)?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        deliveryLock.withLock { delivery = (contentHandler, request.content) }
        let started = ProcessInfo.processInfo.systemUptime

        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            Self.logger.warning("Notification preview fallback reason=content_copy_failed")
            finish(with: nil)
            return
        }

        do {
            let preview = try NotificationPreviewCrypto.previewForDelivery(
                userInfo: request.content.userInfo, category: request.content.categoryIdentifier, requestID: request.identifier,
                onReplyUnavailable: { failure in
                    Self.logger.warning("Notification reply unavailable reason=\(failure.reason, privacy: .public)")
                })
            if let title = preview.title { content.title = title }
            content.body = preview.body
            if finish(with: content) {
                let elapsed = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
                Self.logger.notice("Notification preview applied duration_ms=\(elapsed, privacy: .public)")
            }
        } catch {
            let reason = (error as? NotificationPreviewCrypto.Failure)?.reason ?? "unexpected_failure"
            if finish(with: nil) {
                Self.logger.warning("Notification preview fallback reason=\(reason, privacy: .public)")
            }
        }
    }

    override func serviceExtensionTimeWillExpire() {
        if finish(with: nil) { Self.logger.warning("Notification preview fallback reason=service_extension_timeout") }
    }

    @discardableResult
    private func finish(with content: UNNotificationContent?) -> Bool {
        let pending = deliveryLock.withLock {
            defer { delivery = nil }
            return delivery
        }
        guard let pending else { return false }
        pending.handler(content ?? pending.fallback)
        return true
    }
}
