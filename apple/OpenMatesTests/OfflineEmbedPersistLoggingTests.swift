// Embed batch persistence must not make SwiftData/Core Data log once per embed.
// An earlier iOS profile attributed most persistEmbedsBatch time to os_log; a
// macOS chat-open sample put it at under a tenth. This test persists synthetic
// embeds into a per-test temporary store, captures this process's unified log
// entries from the persistence frameworks during the batch, prints them as
// APPLE_PERF lines so CI shows the exact message, and bounds their count.
// Synthetic data only; no shared app container is opened.

import Foundation
import OSLog
import XCTest
@testable import OpenMates

@MainActor
final class OfflineEmbedPersistLoggingTests: XCTestCase {
    private let server = URL(string: "https://fixture.invalid")!

    // contract-test: tooling
    func testEmbedBatchWritesDoNotLogPerEmbed() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("OfflineEmbedPersistLogging-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try OfflineStore(directory: root, userId: "owner-a", apiBaseURL: server)

        let embedCount = 40
        func batch(_ revision: Int) -> [String: [EmbedRecord]] {
            let embeds = (0..<embedCount).map { index in
                EmbedRecord(
                    id: "embed-\(index)", type: "code", status: .finished, data: nil,
                    parentEmbedId: nil, appId: nil, skillId: nil,
                    embedIds: index == 0 ? "embed-1|embed-2" : nil, createdAt: "r\(revision)"
                )
            }
            return ["chat-a": Array(embeds[0..<20]), "chat-b": Array(embeds[20...])]
        }

        // Warm-up: first insert creates the store files and schema.
        store.persistEmbedsBatch(batch(0))
        store.waitForPendingEmbedWrites()

        let logStore = try OSLogStore(scope: .currentProcessIdentifier)
        let since = logStore.position(date: Date())
        let start = Date()
        store.persistEmbedsBatch(batch(1)) // update path
        store.persistEmbedsBatch(batch(2)) // second update path
        store.waitForPendingEmbedWrites()
        let elapsedMs = Date().timeIntervalSince(start) * 1000

        let entries = try logStore.getEntries(at: since).compactMap { $0 as? OSLogEntryLog }.filter {
            let subsystem = $0.subsystem.lowercased()
            return subsystem.contains("coredata") || subsystem.contains("swiftdata")
                || $0.sender.lowercased().contains("coredata") || $0.sender.lowercased().contains("swiftdata")
        }
        var distinct: [String: Int] = [:]
        for entry in entries {
            distinct["\(entry.subsystem)|\(entry.category)|\(entry.level.rawValue)|\(entry.composedMessage.prefix(240))", default: 0] += 1
        }
        print("APPLE_PERF phase=embedPersistLogging embeds=\(embedCount * 2) elapsedMs=\(Int(elapsedMs)) frameworkLogLines=\(entries.count) distinct=\(distinct.count)")
        for (message, count) in distinct.sorted(by: { $0.value > $1.value }).prefix(20) {
            print("APPLE_PERF embedPersistLog count=\(count) \(message)")
        }

        // Two batches of 40 writes each: framework logging must not scale with embeds.
        XCTAssertLessThan(entries.count, embedCount, "SwiftData/Core Data logged per embed write: \(distinct.keys.sorted().prefix(5))")
        XCTAssertEqual(store.loadEmbeds(chatId: "chat-a").count, 20)
    }

    /// Sync-shaped writes: saved chat rows (receipt invalidation), raw embed data,
    /// and an embed id that moves to another chat (unique-id conflict). Core Data
    /// logs UIKit background tasks around every save, so the bound is on scaling:
    /// the same two batch calls with 8x the embeds may not log materially more.
    // contract-test: tooling
    func testSyncShapedEmbedBatchWritesDoNotLogPerEmbed() throws {
        let small = try measureSyncShapedBatches(embedsPerChat: 5)
        let large = try measureSyncShapedBatches(embedsPerChat: 40)
        print("APPLE_PERF phase=embedPersistLoggingSyncScaling smallEmbeds=\(small.embeds) smallLines=\(small.lines) smallMs=\(small.elapsedMs) largeEmbeds=\(large.embeds) largeLines=\(large.lines) largeMs=\(large.elapsedMs)")
        // Per-embed logging would add at least one line per extra embed (140 here).
        // The process-wide log also holds the first store's connection teardown,
        // so the bound is one line per extra embed, not zero.
        XCTAssertLessThan(large.lines - small.lines, large.embeds - small.embeds,
                          "Persistence logging grows with embed count: \(small.lines) -> \(large.lines)")
        // 160 sync-shaped embed writes in two batches took about 45 ms on CI; 400 ms flags a regression.
        XCTAssertLessThan(large.elapsedMs, 400, "Embed batch persistence took \(large.elapsedMs) ms for \(large.embeds) embeds")
    }

    /// Synced embed batches are written off the main thread, yet a read, a chat
    /// deletion and a wipe on the main thread still see writes queued before them.
    // contract-test: tooling
    func testSyncedEmbedBatchWritesLeaveTheMainThreadAndKeepOrder() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("OfflineEmbedPersistOffMain-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try OfflineStore(directory: root, userId: "owner-a", apiBaseURL: server)
        func embeds(_ prefix: String, _ count: Int) -> [EmbedRecord] {
            (0..<count).map {
                EmbedRecord(id: "\(prefix)-\($0)", type: "web-website", status: .finished,
                            data: .raw(["url": AnyCodable("https://example.org/\($0)")]),
                            parentEmbedId: nil, appId: "web", skillId: "search", embedIds: nil, createdAt: "r1")
            }
        }
        store.persistEmbedsBatch(["chat-a": embeds("warm", 1)])
        store.waitForPendingEmbedWrites()

        let start = Date()
        store.persistEmbedsBatch(["chat-a": embeds("a", 300), "chat-b": embeds("b", 300)])
        let enqueueMs = Date().timeIntervalSince(start) * 1000
        let waitStart = Date()
        store.waitForPendingEmbedWrites()
        let writeMs = Date().timeIntervalSince(waitStart) * 1000
        print("APPLE_PERF phase=embedPersistOffMain embeds=600 mainThreadMs=\(Int(enqueueMs)) backgroundWriteMs=\(Int(writeMs))")
        // The main thread only enqueues; the write itself happens elsewhere.
        XCTAssertLessThan(enqueueMs, 20, "Embed batch persistence still blocks the main thread")

        // A read right after a queued write sees it.
        store.persistEmbedsBatch(["chat-c": embeds("c", 5)])
        XCTAssertEqual(store.loadEmbeds(chatId: "chat-c").count, 5)
        XCTAssertEqual(store.loadEmbeds(chatId: "chat-a").count, 301)

        // A deletion right after a queued write removes that write too.
        store.persistEmbedsBatch(["chat-b": embeds("b-late", 3)])
        store.deleteChat("chat-b")
        XCTAssertEqual(store.loadEmbeds(chatId: "chat-b").count, 0)

        // A wipe right after a queued write leaves nothing behind.
        store.persistEmbedsBatch(["chat-d": embeds("d", 4)])
        store.clearAll()
        XCTAssertEqual(store.loadEmbeds(chatId: "chat-d").count, 0)
        XCTAssertEqual(store.loadEmbeds(chatId: "chat-a").count, 0)
    }

    private func measureSyncShapedBatches(embedsPerChat: Int) throws -> (embeds: Int, lines: Int, elapsedMs: Int) {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("OfflineEmbedPersistLoggingSync-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try OfflineStore(directory: root, userId: "owner-a", apiBaseURL: server)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let chats = try ["chat-a", "chat-b"].map { id in
            try decoder.decode(Chat.self, from: Data("""
            {"id":"\(id)","title":"Synthetic \(id)","created_at":1770000000}
            """.utf8))
        }
        store.persistChats(chats)

        func embeds(_ chatIndex: Int, _ revision: Int) -> [EmbedRecord] {
            (0..<embedsPerChat).map { index in
                EmbedRecord(
                    id: "sync-embed-\(chatIndex == 1 && index == 0 ? 0 : chatIndex * 100 + index)", type: "web-website",
                    status: .finished,
                    data: .raw(["url": AnyCodable("https://example.org/\(index)"), "revision": AnyCodable(revision),
                                "results": AnyCodable([["title": "Result \(index)"]])]),
                    parentEmbedId: nil, appId: "web", skillId: "search", embedIds: nil, createdAt: "r\(revision)"
                )
            }
        }
        store.persistEmbedsBatch(["chat-a": embeds(0, 0)])
        store.waitForPendingEmbedWrites()

        let logStore = try OSLogStore(scope: .currentProcessIdentifier)
        let since = logStore.position(date: Date())
        let pipe = Pipe()
        let savedStderr = dup(STDERR_FILENO)
        dup2(pipe.fileHandleForWriting.fileDescriptor, STDERR_FILENO)
        let start = Date()
        store.persistEmbedsBatch(["chat-a": embeds(0, 1), "chat-b": embeds(1, 1)])
        store.persistEmbedsBatch(["chat-a": embeds(0, 2), "chat-b": embeds(1, 2)])
        store.waitForPendingEmbedWrites()
        let elapsedMs = Int(Date().timeIntervalSince(start) * 1000)
        fflush(stderr)
        dup2(savedStderr, STDERR_FILENO)
        close(savedStderr)
        try pipe.fileHandleForWriting.close()
        let stderrText = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)

        // Only entries the persistence frameworks cause: their own subsystems and
        // the UIKit background tasks Core Data opens around writes.
        let entries = try logStore.getEntries(at: since).compactMap { $0 as? OSLogEntryLog }.filter {
            let subsystem = $0.subsystem.lowercased()
            return subsystem.contains("coredata") || subsystem.contains("swiftdata")
                || $0.composedMessage.contains("CoreData:")
        }
        let persistenceStderr = stderrText.split(separator: "\n").filter { $0.contains("CoreData") || $0.contains("SwiftData") }
        var kinds: [String: Int] = [:]
        for entry in entries {
            let message = entry.composedMessage
            let task = message.range(of: "taskName").map { String(message[$0.lowerBound...].prefix(48)) } ?? String(message.prefix(48))
            kinds["\(entry.category)|\(task)", default: 0] += 1
        }
        for (kind, count) in kinds.sorted(by: { $0.value > $1.value }).prefix(12) {
            print("APPLE_PERF embedPersistLogSync embedsPerChat=\(embedsPerChat) count=\(count) \(kind)")
        }
        return (embedsPerChat * 4, entries.count + persistenceStderr.count, elapsedMs)
    }
}
