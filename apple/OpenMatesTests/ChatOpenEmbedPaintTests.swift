// Tests that an opened chat paints with its embeds: the core window waits for the
// decryption of the locally stored embeds its rows reference, and an embed
// reference without a record keeps a slot of the final card size.
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.open.local-first-coherent
import XCTest
@testable import OpenMates

@MainActor
final class ChatOpenEmbedPaintTests: XCTestCase {
    private func row(_ id: String, embed: String) -> Message {
        Message(id: id, chatId: "synthetic-chat", role: .assistant, content: "Synthetic answer",
            encryptedContent: nil, createdAt: "2026-01-01T00:00:00Z", updatedAt: nil, appId: nil,
            isStreaming: false, embedRefs: [EmbedRef(id: embed, type: "web-website", status: nil, data: nil)])
    }

    // contract-test: supporting surface=gui.apple assertions=chat-navigation.open.local-first-coherent
    func testFirstWindowSelectsStoredEncryptedEmbedsForDecryptionBeforePaint() {
        let store = ChatStore()
        let encrypted = EmbedRecord(id: "embed-encrypted", type: "web-website", status: .finished, data: nil,
            encryptedContent: "synthetic-ciphertext", parentEmbedId: nil, appId: nil, skillId: nil,
            embedIds: nil, createdAt: nil)
        store.performWithoutPersistence { store.upsertEmbeds([encrypted], for: "synthetic-chat") }
        let model = ChatViewModel()
        model.configure(wsManager: nil, chatStore: store)
        let pending = model.embedRecordsNeedingDecryption(
            for: [row("m1", embed: "embed-encrypted"), row("m2", embed: "embed-unknown")], chatId: "synthetic-chat")
        XCTAssertEqual(pending.map(\.id), ["embed-encrypted"])
    }

    // contract-test: supporting surface=gui.apple assertions=chat-navigation.open.local-first-coherent
    func testUnresolvedEmbedReferenceKeepsFixedSizeSlot() {
        let references = [MarkdownEmbedReference(value: "a", isRef: true, isLargePreview: false),
                          MarkdownEmbedReference(value: "b", isRef: true, isLargePreview: false)]
        XCTAssertEqual(EmbedSlotPlaceholder.count(references: references, resolved: 1), 1)
        XCTAssertEqual(EmbedSlotPlaceholder.count(references: references, resolved: 2), 0)
        XCTAssertEqual(EmbedSlotPlaceholder.height(isLargePreview: false), 200)
        XCTAssertEqual(EmbedSlotPlaceholder.height(isLargePreview: true), 400)
        XCTAssertEqual(EmbedSlotPlaceholder.compactWidth, 300)
        XCTAssertEqual(EmbedSlotPlaceholder.cornerRadius, 30)
    }
}
