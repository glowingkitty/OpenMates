// Display-only merge of a focus-mode activation row and its continuation.
// Mirrors frontend/packages/ui/src/components/chatHistoryFocusMerge.ts: the
// backend answers a focus-activating turn with two assistant rows (activation
// embed reference, then the answer); chat history shows them as one bubble.
import Foundation

enum ChatFocusActivationMerge {
    private static let rawErrorKeys: Set<String> = ["chat.an_error_occured", "chat.an_error_occurred"]

    static func isRawChatError(_ content: String?) -> Bool {
        guard let content else { return false }
        return rawErrorKeys.contains(content.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    static func hasActivationEmbed(_ content: String?) -> Bool {
        guard let content else { return false }
        return content.contains("\"type\":\"focus_mode_activation\"")
            || content.contains("\"type\": \"focus_mode_activation\"")
    }

    private static func isActivationOnly(_ content: String?) -> Bool {
        guard hasActivationEmbed(content), let content else { return false }
        let stripped = content.replacingOccurrences(
            of: "```json[\\s\\S]*?```", with: "", options: .regularExpression)
        return stripped.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private static func joined(_ first: String?, _ second: String?) -> String {
        let a = first ?? "", b = second ?? ""
        return a + (!a.isEmpty && !b.isEmpty ? "\n\n" : "") + b
    }

    /// Returns the rows to display; the merged bubble keeps the first row's id.
    static func merged(_ incoming: [Message]) -> [Message] {
        var result: [Message] = []
        result.reserveCapacity(incoming.count)
        for curr in incoming {
            if let prev = result.last, prev.role == .assistant, curr.role == .assistant {
                if !isRawChatError(curr.content), hasActivationEmbed(prev.content) {
                    var merged = prev
                    merged.content = joined(prev.content, curr.content)
                    merged.modelName = curr.modelName ?? prev.modelName
                    merged.category = curr.category ?? prev.category
                    merged.thinkingContent = curr.thinkingContent ?? prev.thinkingContent
                    result[result.count - 1] = merged
                    continue
                }
                if !isRawChatError(prev.content), isActivationOnly(curr.content),
                   prev.createdAt == curr.createdAt, prev.userMessageId == curr.userMessageId {
                    var merged = prev
                    merged.content = joined(curr.content, prev.content)
                    result[result.count - 1] = merged
                    continue
                }
            }
            result.append(curr)
        }
        return result
    }
}
