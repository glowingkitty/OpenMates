// Realistic chat fixtures for performance runs (owner rule, 30 Nov: Apple and
// web performance tests never use plain-text-only chats). Three chats of 100,
// 1,000 and 10,000 messages are written into the core's encrypted cache by the
// test-only Rust seed (CoreUITestSeed): user questions, long assistant answers
// with headings, lists, tables and code, system lines (voice call, app skill
// status), focus-mode activations, and embed previews of many types (web and
// news search with website children, image search with image results,
// generated and uploaded images, code, sheets, design icons) whose preview
// images are real JPEG bytes in data URLs, so they decode in the app without
// any network. Ids are fixed lowercase UUIDs because the core's cached window
// opens only UUID chat ids. Synthetic content only; nothing personal.
// Fixture: --ui-test-realistic-chat-bench (RealisticChatOpenBenchUITests).
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.open.local-first-coherent

#if (os(iOS) || os(macOS)) && !OPENMATES_SHARE_EXTENSION && OPENMATES_CORE_TEST_SUPPORT
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

@MainActor
enum CoreUITestRealisticChats {
    struct Size {
        let messages: Int
        let id: String
        let title: String
    }

    /// Chat ids are also read by RealisticChatOpenBenchUITests.
    static let sizes = [
        Size(messages: 100, id: "7c1e0000-0000-4000-8000-000000000100", title: "Kitchen renovation plan"),
        Size(messages: 1_000, id: "7c1e0000-0000-4000-8000-000000001000", title: "Trip to Japan research"),
        Size(messages: 10_000, id: "7c1e0000-0000-4000-8000-000000010000", title: "Startup launch notebook"),
    ]

    private static var cachedChats: [[String: Any]]?

    /// The seed rows of all three chats (built once per launch).
    static func chats(now: Int64) -> [[String: Any]] {
        if let cachedChats { return cachedChats }
        let built = buildChats(now: now)
        cachedChats = built
        return built
    }

    /// The same embeds as decoded local records, keyed by chat id. Apple
    /// keeps synced embeds in its own store (`ChatStore`), not in the core
    /// cache, so the bench puts them there exactly as a synced chat has them.
    static func embedRecords(now: Int64) -> [String: [EmbedRecord]] {
        var result: [String: [EmbedRecord]] = [:]
        for chat in chats(now: now) {
            guard let chatId = chat["id"] as? String, let embeds = chat["embeds"] as? [[String: Any]] else { continue }
            let createdAt = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(now)))
            result[chatId] = embeds.compactMap { embed in
                guard let id = embed["id"] as? String, let type = embed["type"] as? String,
                      let content = embed["content"] as? [String: Any] else { return nil }
                return EmbedRecord(
                    id: id, type: type, status: .finished,
                    data: .raw(content.mapValues { AnyCodable($0) }),
                    parentEmbedId: embed["parent_embed_id"] as? String,
                    appId: content["app_id"] as? String, skillId: content["skill_id"] as? String,
                    embedIds: content["embed_ids"] as? String, createdAt: createdAt)
            }
        }
        return result
    }

    private static func buildChats(now: Int64) -> [[String: Any]] {
        let images = (0..<4).map { jpegDataURL(variant: $0, width: 480, height: 300) }
        let thumbs = (0..<4).map { jpegDataURL(variant: $0 + 4, width: 240, height: 150) }
        return sizes.enumerated().map { index, size in
            chat(size, number: index, now: now - Int64(index * 600), images: images, thumbs: thumbs)
        }
    }

    // MARK: Chat

    private static func chat(_ size: Size, number: Int, now: Int64,
                             images: [String], thumbs: [String]) -> [String: Any] {
        let start = now - Int64(size.messages * 40)
        var messages: [[String: Any]] = []
        var embeds: [[String: Any]] = []
        var embedCounter = 0
        func nextEmbedID() -> String {
            embedCounter += 1
            return String(format: "eb%06x-0000-4000-8000-%012x", number, embedCounter)
        }
        // Embeds are dense near the newest messages (what opens first) and
        // every sixth answer further back, to keep the 10,000 chat seedable.
        let denseFrom = max(0, size.messages - 300)
        for index in 0..<size.messages {
            let time = start + Int64(index * 40)
            let kind = index % 10
            var message: [String: Any] = ["created_at": time]
            switch kind {
            case 0, 4, 8:
                message["role"] = "user"
                message["content"] = question(index)
            case 3 where index % 30 == 3:
                message["role"] = "system"
                message["content"] = "Voice call ended after \(3 + index % 9) minutes"
            case 7 where index % 20 == 7:
                message["role"] = "system"
                message["content"] = "Web search finished: 6 results"
            default:
                message["role"] = "assistant"
                message["category"] = "general_knowledge"
                message["model_name"] = "Synthetic Model"
                message["content"] = answer(index)
            }
            messages.append(message)
            guard message["role"] as? String == "assistant",
                  index >= denseFrom || index % 6 == 1 else { continue }
            embeds.append(contentsOf: embedGroup(variant: index / 2, messageIndex: index, nextID: nextEmbedID,
                                                 images: images, thumbs: thumbs))
        }
        // A focus mode was activated near the end, as in real research chats.
        let focusIndex = size.messages - 6
        if messages.indices.contains(focusIndex), messages[focusIndex]["role"] as? String == "assistant" {
            embeds.append(["id": nextEmbedID(), "type": "focus_mode_activation", "message_index": focusIndex,
                           "content": ["focus_id": "web-research", "app_id": "web",
                                       "focus_mode_name": "Research"]])
        }
        // The newest message is an assistant answer, so the open ends on it.
        if messages.last?["role"] as? String != "assistant" {
            messages[messages.count - 1]["role"] = "assistant"
            messages[messages.count - 1]["content"] = answer(size.messages)
        }
        return ["id": size.id, "title": size.title, "summary": "Realistic performance fixture",
                "category": "general_knowledge", "icon": "message-square", "app_id": "general_knowledge",
                "created_at": start, "updated_at": now, "last_message_at": now,
                "active_focus_id": "web-research", "messages": messages, "embeds": embeds]
    }

    private static func question(_ index: Int) -> String {
        let topics = ["the budget for the next phase", "which supplier to pick", "a realistic timeline",
                      "the risks we have not covered", "how to compare the three offers"]
        return "Can you help me with \(topics[index % topics.count])? Please keep it practical (\(index))."
    }

    /// A long assistant answer: heading, paragraphs with an inline link,
    /// a list, a table and, every other time, a code block (about 2 KB).
    private static func answer(_ index: Int) -> String {
        var text = "## Step \(index): what to do next\n\n"
            + "Here is a **practical plan** for this part. The main trade-off is time against cost, and the "
            + "safest order is to measure first, then compare offers, then commit. You can read the "
            + "[planning guide](https://example.org/guide/\(index)) for a longer explanation of each step.\n\n"
            + "1. Collect the exact measurements and photos\n2. Ask three suppliers for a written quote\n"
            + "3. Keep a buffer of ten to fifteen percent\n4. Book the work only after the samples arrive\n\n"
            + "| Option | Cost | Time | Risk |\n| --- | --- | --- | --- |\n"
            + "| Basic | 4,200 | 3 weeks | Low |\n| Standard | 6,900 | 4 weeks | Medium |\n"
            + "| Premium | 11,500 | 6 weeks | Medium |\n\n"
        if index.isMultiple(of: 2) {
            text += "```python\ndef total(quotes):\n    best = min(quotes, key=lambda q: q.price)\n"
                + "    return best.price * 1.15  # with buffer\n```\n\n"
        }
        text += "> Tip: write every decision down with its date, so later changes stay easy to explain.\n\n"
            + "Tell me if you want a checklist for the next meeting."
        return text
    }

    // MARK: Embeds

    private static func embedGroup(variant: Int, messageIndex: Int, nextID: @escaping () -> String,
                                   images: [String], thumbs: [String]) -> [[String: Any]] {
        func row(_ type: String, _ content: [String: Any], parent: String? = nil) -> [String: Any] {
            var row: [String: Any] = ["id": nextID(), "type": type, "message_index": messageIndex, "content": content]
            if let parent { row["parent_embed_id"] = parent }
            return row
        }
        func search(app: String, query: String, childType: String,
                    child: (Int) -> [String: Any]) -> [[String: Any]] {
            let parent = row("app_skill_use", ["app_id": app, "skill_id": "search", "query": query,
                                               "provider": "Synthetic", "status": "finished"])
            let parentID = parent["id"] as? String ?? ""
            let children = (0..<3).map { row(childType, child($0), parent: parentID) }
            var linked = parent
            var content = parent["content"] as? [String: Any] ?? [:]
            content["embed_ids"] = children.compactMap { $0["id"] as? String }.joined(separator: "|")
            linked["content"] = content
            return [linked] + children
        }
        let image = images[variant % images.count]
        switch variant % 8 {
        case 0:
            return search(app: "web", query: "best practices step \(messageIndex)", childType: "website") { child in
                ["url": "https://example.org/article/\(messageIndex)/\(child)",
                 "title": "Practical guide part \(child + 1)",
                 "description": "A clear walk-through of the options, costs and common mistakes to avoid.",
                 "image_url": thumbs[(messageIndex + child) % thumbs.count]]
            }
        case 1:
            return search(app: "news", query: "market news \(messageIndex)", childType: "website") { child in
                ["url": "https://example.org/news/\(messageIndex)/\(child)",
                 "title": "Prices settle after a busy quarter (\(child + 1))",
                 "description": "Analysts expect steady demand and shorter delivery times next season.",
                 "image_url": thumbs[(messageIndex + child + 1) % thumbs.count]]
            }
        case 2:
            return search(app: "images", query: "modern kitchen \(messageIndex)", childType: "image_result") { child in
                ["title": "Reference photo \(child + 1)", "thumbnail_url": thumbs[child % thumbs.count],
                 "image_url": images[child % images.count], "source_page_url": "https://example.org/photo/\(child)"]
            }
        case 3:
            return [row("app_skill_use", ["app_id": "images", "skill_id": "generate",
                                          "prompt": "A bright, calm workspace with plants", "model": "synthetic",
                                          "status": "finished", "image_url": image, "preview_url": image])]
        case 4:
            return [row("code-code", ["language": "python", "filename": "budget.py",
                                      "code": "def total(quotes):\n    return min(q.price for q in quotes) * 1.15\n",
                                      "line_count": 2])]
        case 5:
            let rows = (1...12).map { "| Item \($0) | \($0 * 120) | Week \($0 % 6 + 1) |" }.joined(separator: "\n")
            return [row("sheets-sheet", ["title": "Cost overview",
                                         "table": "| Item | Cost | When |\n| --- | --- | --- |\n" + rows])]
        case 6:
            return [row("image", ["filename": "site-photo-\(messageIndex).jpg", "image_url": image,
                                  "content_type": "image/jpeg", "width": 480, "height": 300])]
        default:
            return search(app: "design", query: "calendar icon", childType: "icon_result") { child in
                ["name": "calendar-\(child)", "title": "Calendar \(child + 1)", "provider": "Synthetic",
                 "svg_url": "", "image_url": thumbs[child % thumbs.count]]
            }
        }
    }

    // MARK: Images

    /// A small gradient JPEG with a few shapes, as a data URL (decoded by the
    /// app's image pipeline exactly like a downloaded preview image).
    private static func lighten(_ value: CGFloat) -> CGFloat {
        let scaled: CGFloat = value * 0.4
        return scaled + 0.5
    }

    private static func jpegDataURL(variant: Int, width: Int, height: Int) -> String {
        let colors: [(CGFloat, CGFloat, CGFloat)] = [
            (0.20, 0.45, 0.85), (0.85, 0.40, 0.25), (0.25, 0.65, 0.45), (0.55, 0.30, 0.75),
        ]
        let (r, g, b) = colors[variant % colors.count]
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return "" }
        let start: [CGFloat] = [r, g, b, 1]
        let end: [CGFloat] = [lighten(r), lighten(g), lighten(b), 1]
        let locations: [CGFloat] = [0, 1]
        let gradient = CGGradient(colorSpace: CGColorSpaceCreateDeviceRGB(), colorComponents: start + end,
                                  locations: locations, count: 2)
        if let gradient {
            context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: width, y: height), options: [])
        }
        for shape in 0..<6 {
            let sizeStep: Int = (shape * 37 + variant * 11) % 70
            let xStep: Int = (shape * 97 + variant * 31) % width
            let yStep: Int = (shape * 53 + variant * 17) % height
            let size = CGFloat(20 + sizeStep)
            let origin = CGPoint(x: CGFloat(xStep), y: CGFloat(yStep))
            context.setFillColor(gray: 1, alpha: 0.25)  // synthetic test-image pixels, not UI
            context.fillEllipse(in: CGRect(origin: origin, size: CGSize(width: size, height: size)))
        }
        guard let image = context.makeImage() else { return "" }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil)
        else { return "" }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.7] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return "" }
        return "data:image/jpeg;base64," + (data as Data).base64EncodedString()
    }
}
#endif
