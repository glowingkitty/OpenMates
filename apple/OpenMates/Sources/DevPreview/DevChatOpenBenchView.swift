// Debug-only chat-open benchmark. Seeds a small, a 1,000-message and a
// 10,000-message chat into one in-memory store before any open, then opens
// each chat several times through the regular ChatView and records the
// tap-to-readable time with `ChatOpenTiming` (from the open action until the
// transcript has laid out its newest rows). Medians per size are exposed in
// the `chat-open-bench-results` accessibility label for XCUITest.
// This file is compiled in Debug builds only and is never exposed in production.
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.open.local-first-coherent

// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/ChatHistory.svelte
// CSS:     frontend/packages/ui/src/styles/chat.css
// Tokens:  ColorTokens.generated.swift, SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

#if DEBUG
import SwiftUI

struct DevChatOpenBenchView: View {
    struct Size: Identifiable {
        let id: String
        let messageCount: Int
        var chatId: String { "dev-chat-open-bench-\(id)" }
    }

    static let sizes = [
        Size(id: "small", messageCount: 12),
        Size(id: "large", messageCount: 1_000),
        Size(id: "huge", messageCount: 10_000)
    ]

    @StateObject private var chatStore = ChatStore()
    @State private var chats: [String: Chat] = [:]
    @State private var initialWindows: [String: [Message]] = [:]
    @State private var openChatID: String?
    @State private var summary = "pending"
    @State private var isDone = false

    private var runsPerSize: Int {
        ProcessInfo.processInfo.environment["UI_TEST_CHAT_OPEN_BENCH_RUNS"].flatMap(Int.init).map { min(max($0, 1), 25) } ?? 7
    }

    var body: some View {
        VStack(spacing: 0) {
            Text(summary)
                .font(.omXs)
                .foregroundStyle(Color.fontSecondary)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, .spacing4)
                .accessibilityIdentifier(isDone ? "chat-open-bench-done" : "chat-open-bench-running")
                .accessibilityLabel(summary)

            if let openChatID, let chat = chats[openChatID] {
                ChatView(
                    chatId: chat.id,
                    initialChat: chat,
                    initialMessages: initialWindows[openChatID] ?? [],
                    initialEmbeds: [],
                    chatStore: chatStore,
                    onShareChat: {},
                    onOpenChatSettings: {},
                    onCloseChat: { self.openChatID = nil }
                )
            } else {
                Color.grey20.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Color.grey0.ignoresSafeArea())
        .task { await run() }
    }

    /// Seeds every size, then opens each chat `runsPerSize` times.
    private func run() async {
        chatStore.performWithoutPersistence {
            for size in Self.sizes {
                let fixture = Self.fixture(size)
                chatStore.upsertChat(fixture.chat)
                chatStore.setMessages(for: fixture.chat.id, messages: fixture.messages)
                chats[fixture.chat.id] = fixture.chat
                // The sidebar hands ChatView the cached newest page, as the core does.
                initialWindows[fixture.chat.id] = Array(fixture.messages.suffix(30))
            }
        }
        // One untimed warm-up open, so fonts and view types are loaded once.
        _ = await open(Self.sizes[0], label: "warmup")
        var results: [String] = []
        for size in Self.sizes {
            var values: [Int] = []
            for _ in 0..<runsPerSize {
                if let ms = await open(size, label: size.id) { values.append(ms) }
                summary = "running \(size.id) \(values.count)/\(runsPerSize)"
            }
            let median = ChatOpenTiming.shared.median(label: size.id) ?? -1
            results.append("\(size.id)=\(median)")
            results.append("\(size.id)Runs=\(values.map(String.init).joined(separator: ","))")
        }
        summary = results.joined(separator: " ")
        NativeSyncPerfLog.info("phase=chatOpenBench.result \(summary)")
        isDone = true
    }

    /// Opens `size` from a closed state and waits for its readable mark.
    private func open(_ size: Size, label: String) async -> Int? {
        openChatID = nil
        try? await Task.sleep(nanoseconds: 400_000_000)
        let revision = ChatOpenTiming.shared.revision
        ChatOpenTiming.shared.begin(chatId: size.chatId, label: label)
        openChatID = size.chatId
        for _ in 0..<600 where ChatOpenTiming.shared.revision == revision {
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        guard ChatOpenTiming.shared.revision != revision else { return nil }
        // Let the opened chat settle before closing it again.
        try? await Task.sleep(nanoseconds: 600_000_000)
        return ChatOpenTiming.shared.samples.last?.milliseconds
    }

    private static func fixture(_ size: Size) -> (chat: Chat, messages: [Message]) {
        let chatId = size.chatId
        let messages = (1...size.messageCount).map { index -> Message in
            let role: MessageRole = index.isMultiple(of: 2) ? .assistant : .user
            return Message(
                id: "\(chatId)-message-\(index)",
                chatId: chatId,
                role: role,
                content: content(index: index, role: role, last: index == size.messageCount),
                encryptedContent: nil,
                createdAt: timestamp(index),
                updatedAt: nil,
                appId: nil,
                isStreaming: false,
                embedRefs: nil
            )
        }
        let chat = Chat(
            id: chatId,
            title: "Open benchmark \(size.id)",
            lastMessageAt: timestamp(size.messageCount),
            createdAt: timestamp(1),
            updatedAt: timestamp(size.messageCount),
            isArchived: false,
            isPinned: false,
            appId: nil,
            category: "ai",
            icon: "ai",
            chatSummary: "Deterministic chat for tap-to-readable timing.",
            encryptedTitle: nil,
            encryptedChatKey: nil,
            messagesV: size.messageCount,
            lastVisibleMessageId: messages.last?.id
        )
        return (chat, messages)
    }

    /// Realistic mixed markdown so rows cost what real answers cost to lay out.
    private static func content(index: Int, role: MessageRole, last: Bool) -> String {
        if last { return "Latest assistant response visible after bounded open" }
        guard role == .assistant else {
            return "Question \(index): how should I plan the next step of the kitchen renovation?"
        }
        var text = "## Step \(index)\n\nHere is a **plan** for this part, with the trade-offs that matter most. "
            + "Start with measurements, then order materials, then book the installers.\n\n"
            + "- Measure the walls and note every socket\n- Compare three quotes\n- Keep a buffer of ten percent\n\n"
        if index.isMultiple(of: 3) {
            text += "```swift\nlet budget = quotes.map(\\.total).min() ?? 0\n```\n\n"
        }
        text += "Ask me if you want a checklist for the installer visit."
        return text
    }

    private static func timestamp(_ index: Int) -> String {
        let seconds = index
        return String(format: "2026-01-%02dT%02d:%02d:%02dZ",
                      1 + seconds / 86_400, (seconds / 3_600) % 24, (seconds / 60) % 60, seconds % 60)
    }
}
#endif
