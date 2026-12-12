// Specification: specifications/features/apple-notifications/specification.yml
// Assertions: apple-notifications.payload.privacy-safe, apple-notifications.action.direct-reply
// Notification Service Extension for private APNs previews.
// APNs receives only safe fallback alert text from the backend.
// This extension decrypts optional device-targeted preview ciphertext from the
// payload and replaces the visible body locally before the notification is shown.
// If decryption fails, the safe fallback body remains unchanged.

import UserNotifications
import OSLog

@available(macOS 10.14, iOS 10.0, *)
final class NotificationService: UNNotificationServiceExtension {
    private static let logger = Logger(subsystem: "org.openmates.app", category: "notification_service")
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttemptContent: UNMutableNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        self.contentHandler = contentHandler

        guard let bestAttemptContent = request.content.mutableCopy() as? UNMutableNotificationContent else {
            Self.logger.warning("Notification preview content could not be copied")
            contentHandler(request.content)
            return
        }

        self.bestAttemptContent = bestAttemptContent
        if let envelope = NotificationPreviewCrypto.decryptEnvelope(userInfo: request.content.userInfo) {
            // Legacy preview-only envelopes retain display compatibility. An
            // explicitly new but malformed/mismatched context cannot expose a
            // different recipient's preview or authorize its reply editor.
            var mayDisplayPreview = !envelope.hasReplyContext
            if request.content.categoryIdentifier == "OPENMATES_CHAT_MESSAGE",
               request.content.userInfo["type"] as? String != "workflow.run_completed",
               let context = envelope.replyContext,
               let digest = NotificationReplyStore.payloadDigest(userInfo: request.content.userInfo) {
                do {
                    try NotificationReplyStore().saveValidatedTarget(context, requestID: request.identifier,
                        payloadDigest: digest, keyFingerprint: envelope.keyFingerprint)
                    mayDisplayPreview = true
                } catch { mayDisplayPreview = false }
            }
            if mayDisplayPreview, let preview = envelope.display {
                if let title = preview.title { bestAttemptContent.title = title }
                bestAttemptContent.body = preview.body
                Self.logger.notice("Notification preview applied")
            } else if !mayDisplayPreview {
                Self.logger.warning("Notification preview reply binding rejected")
            } else {
                Self.logger.notice("Notification preview has no display content")
            }
        } else if request.content.userInfo["encrypted_notification"] != nil {
            Self.logger.warning("Encrypted notification preview could not be decrypted; using safe fallback")
        } else {
            Self.logger.notice("Notification preview envelope absent")
        }
        contentHandler(bestAttemptContent)
    }

    override func serviceExtensionTimeWillExpire() {
        Self.logger.warning("Notification preview service extension expired")
        if let contentHandler, let bestAttemptContent {
            contentHandler(bestAttemptContent)
        }
    }
}
