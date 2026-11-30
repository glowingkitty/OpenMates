// Tap-to-readable timing for opening a chat. A chat open starts where the user
// taps a chat (sidebar row, start card, bench fixture) and ends when the
// transcript has laid out its newest rows on screen. The marks use
// `systemUptime`, run on the main actor and only store numbers, so they are
// cheap enough to stay on in release builds; every finished open writes one
// `phase=chatOpen.tapToReadable` line through `NativeSyncPerfLog` with the
// elapsed milliseconds, the number of rows the list holds and the named
// in-between phases. No message content, title or full chat id is recorded.
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.open.local-first-coherent

import Foundation

@MainActor
final class ChatOpenTiming {
    static let shared = ChatOpenTiming()

    /// One finished open.
    struct Sample: Equatable {
        let label: String
        let milliseconds: Int
        let rows: Int
    }

    private struct Pending {
        let chatId: String
        let label: String
        let start: TimeInterval
        var phases: [(String, Int)] = []
    }

    private var pending: Pending?
    /// Finished opens, oldest first (bounded).
    private(set) var samples: [Sample] = []
    /// Bumped on every finished open, for observers that poll.
    private(set) var revision = 0
    var onSample: ((Sample) -> Void)?

    private init() {}

    /// The user tapped `chatId`. A newer tap replaces an unfinished one.
    func begin(chatId: String, label: String = "tap") {
        pending = Pending(chatId: chatId, label: label, start: ProcessInfo.processInfo.systemUptime)
    }

    /// Whether an open of `chatId` waits for its first readable layout.
    func isWaiting(for chatId: String) -> Bool { pending?.chatId == chatId }

    /// A named step of the pending open of `chatId` (first one wins per name).
    func mark(_ phase: String, chatId: String) {
        guard var open = pending, open.chatId == chatId,
              !open.phases.contains(where: { $0.0 == phase }) else { return }
        open.phases.append((phase, elapsedMS(since: open.start)))
        pending = open
    }

    /// The transcript of `chatId` laid out its newest rows (`rows` items).
    func finishReadable(chatId: String, rows: Int) {
        guard let open = pending, open.chatId == chatId, rows > 0 else { return }
        pending = nil
        let sample = Sample(label: open.label, milliseconds: elapsedMS(since: open.start), rows: rows)
        samples.append(sample)
        if samples.count > 64 { samples.removeFirst(samples.count - 64) }
        revision += 1
        let phases = open.phases.map { "\($0.0):\($0.1)" }.joined(separator: ",")
        NativeSyncPerfLog.info(
            "phase=chatOpen.tapToReadable chat=\(chatId.prefix(8)) label=\(open.label) rows=\(rows) "
                + "elapsedMs=\(sample.milliseconds) steps=\(phases)")
        onSample?(sample)
    }

    /// Median milliseconds of the finished opens labelled `label`.
    func median(label: String) -> Int? {
        let values = samples.filter { $0.label == label }.map(\.milliseconds).sorted()
        guard !values.isEmpty else { return nil }
        let middle = values.count / 2
        return values.count % 2 == 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2
    }

    private func elapsedMS(since start: TimeInterval) -> Int {
        Int(((ProcessInfo.processInfo.systemUptime - start) * 1000).rounded())
    }
}
