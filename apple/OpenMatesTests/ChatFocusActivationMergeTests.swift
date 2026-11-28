// Synthetic display-merge contract for focus-mode activation rows (TASK-5052).
import XCTest
@testable import OpenMates

final class ChatFocusActivationMergeTests: XCTestCase {
    private let activation = "```json\n{\"type\": \"focus_mode_activation\", \"embed_id\": \"e1\"}\n```"

    private func row(_ id: String, _ content: String, at created: String = "2026-01-01T10:00:00Z",
                     role: MessageRole = .assistant, user: String? = "u1") -> Message {
        Message(id: id, chatId: "c1", role: role, content: content, encryptedContent: nil, createdAt: created,
                updatedAt: nil, appId: nil, isStreaming: nil, embedRefs: nil, userMessageId: user)
    }

    // contract-test: supporting surface=gui.apple assertions=focus-modes.activation
    func testContinuationMergesIntoActivationBubble() {
        let out = ChatFocusActivationMerge.merged([row("u1", "hi", role: .user), row("a1", activation),
                                                   row("a2", "Answer", at: "2026-01-01T10:00:01Z")])
        XCTAssertEqual(out.map(\.id), ["u1", "a1"])
        XCTAssertEqual(out[1].content, activation + "\n\nAnswer")
    }

    // contract-test: supporting surface=gui.apple assertions=focus-modes.activation
    func testSameSecondActivationAfterAnswerGoesFirst() {
        let out = ChatFocusActivationMerge.merged([row("a2", "Answer"), row("a1", activation)])
        XCTAssertEqual(out.count, 1)
        XCTAssertEqual(out[0].content, activation + "\n\nAnswer")
    }

    // contract-test: supporting surface=gui.apple assertions=focus-modes.activation
    func testDifferentTurnOrErrorIsNotMerged() {
        XCTAssertEqual(ChatFocusActivationMerge.merged([row("a2", "Answer"), row("a1", activation, user: "u2")]).count, 2)
        XCTAssertEqual(ChatFocusActivationMerge.merged([row("a1", activation), row("a2", "chat.an_error_occured")]).count, 2)
        XCTAssertEqual(ChatFocusActivationMerge.merged([row("a1", "plain"), row("a2", "plain 2")]).count, 2)
    }
}
