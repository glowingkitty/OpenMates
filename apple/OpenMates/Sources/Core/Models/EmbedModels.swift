// Embed data models and shared backend/frontend wire-type normalization.
// Each type has a content struct matching the backend schema.
// Status machine: processing → finished | error | cancelled.
// Specification: specifications/features/chats/specification.yml
// Assertions: chats.persistence.client-encrypted, chats.rendering.assistant-document-convergence, chats.rendering.inline-entity-interaction, chats.surface.semantic-parity

import Foundation

// MARK: - Embed status

enum EmbedStatus: String, Codable, Sendable {
    case processing
    case finished
    case error
    case cancelled
}

// Specification: specifications/architecture/storage-lifecycle/specification.yml
// Assertions: storage.versions.metadata-and-payload, storage.versions.bounded-reconstruction

// MARK: - Embed record

struct EmbedVersionMetadata: Identifiable, Codable, Equatable, Sendable {
    let versionNumber: Int
    let createdAt: Int
    let hasSnapshot: Bool
    let hasPatch: Bool
    let contentHash: String?

    var id: Int { versionNumber }

    private enum CodingKeys: String, CodingKey {
        case versionNumber = "version_number"
        case createdAt = "created_at"
        case hasSnapshot = "has_snapshot"
        case hasPatch = "has_patch"
        case contentHash = "content_hash"
    }
}

extension EmbedVersionMetadata {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        versionNumber = try c.decode(Int.self, forKey: .versionNumber)
        createdAt = try c.decodeIfPresent(Int.self, forKey: .createdAt) ?? 0
        hasSnapshot = try c.decode(Bool.self, forKey: .hasSnapshot)
        hasPatch = try c.decode(Bool.self, forKey: .hasPatch)
        contentHash = try c.decodeIfPresent(String.self, forKey: .contentHash)
    }
}

struct EmbedVersionRestoreRequest: Codable, Equatable, Sendable {
    let embedId: String
    let versionNumber: Int

    private enum CodingKeys: String, CodingKey {
        case embedId = "embed_id"
        case versionNumber = "version_number"
    }
}

struct EmbedRecord: Identifiable, Decodable, @unchecked Sendable {
    let id: String
    let type: String
    let status: EmbedStatus
    let data: EmbedData?
    let encryptedContent: String?
    let encryptedType: String?
    let encryptedTextPreview: String?
    let parentEmbedId: String?
    let appId: String?
    let skillId: String?
    let embedIds: String?
    let hashedChatId: String?
    let hashedMessageId: String?
    let hashedUserId: String?
    let versionNumber: Int?
    let contentHash: String?
    let versionHistory: [EmbedVersionMetadata]
    let versionHistoryReadonly: Bool
    let createdAt: String?

    var childEmbedIds: [String] {
        Self.normalizeEmbedIds(embedIds)
    }

    var rawData: [String: AnyCodable]? {
        guard let data, case .raw(let dict) = data else { return nil }
        return dict
    }

    var hasInlineSearchResults: Bool {
        guard let rawData else { return false }
        for key in ["results", "preview_results"] {
            if let values = rawData[key]?.value as? [Any], !values.isEmpty {
                return true
            }
        }
        guard let encoded = rawData["results_toon"]?.value as? String else { return false }
        let decoded = Self.parseContent(encoded)
        if let results = decoded["results"] as? [Any] { return !results.isEmpty }
        return decoded["url"] != nil
    }

    var isAppSkillUse: Bool {
        let rawType = rawData?["type"]?.value as? String
        return rawType == "app_skill_use"
            || rawType == "app-skill-use"
            || type == "app_skill_use"
            || type == "app-skill-use"
    }

    static func dictionaryById(
        _ embeds: [EmbedRecord],
        context: String,
        duplicateReporter: (([String: Int]) -> Void)? = nil
    ) -> [String: EmbedRecord] {
        var records: [String: EmbedRecord] = [:]
        var duplicateIds: [String: Int] = [:]
        for embed in embeds {
            if records[embed.id] != nil {
                duplicateIds[embed.id, default: 1] += 1
            }
            records[embed.id] = embed
        }
        if let duplicateReporter {
            duplicateReporter(duplicateIds)
        } else {
            logDuplicateIds(duplicateIds, context: context)
        }
        return records
    }

    static func deduplicatedById(
        _ embeds: [EmbedRecord],
        context: String,
        duplicateReporter: (([String: Int]) -> Void)? = nil
    ) -> [EmbedRecord] {
        var orderedIds: [String] = []
        var records: [String: EmbedRecord] = [:]
        var duplicateIds: [String: Int] = [:]
        for embed in embeds {
            if records[embed.id] == nil {
                orderedIds.append(embed.id)
            } else {
                duplicateIds[embed.id, default: 1] += 1
            }
            records[embed.id] = embed
        }
        if let duplicateReporter {
            duplicateReporter(duplicateIds)
        } else {
            logDuplicateIds(duplicateIds, context: context)
        }
        return orderedIds.compactMap { records[$0] }
    }

    static func relatedRecords(
        referencedIds: Set<String>,
        from embeds: [EmbedRecord],
        context: String
    ) -> [EmbedRecord] {
        guard !referencedIds.isEmpty, !embeds.isEmpty else { return [] }
        let records = deduplicatedById(embeds, context: context)
        var includedIds = referencedIds
        var changed = true
        while changed {
            changed = false
            for embed in records {
                if includedIds.contains(embed.id) {
                    if let parentEmbedId = embed.parentEmbedId,
                       includedIds.insert(parentEmbedId).inserted {
                        changed = true
                    }
                    for childEmbedId in embed.childEmbedIds where includedIds.insert(childEmbedId).inserted {
                        changed = true
                    }
                }
                let referencesIncludedParent = embed.parentEmbedId.map { includedIds.contains($0) } ?? false
                let referencesIncludedChild = !Set(embed.childEmbedIds).isDisjoint(with: includedIds)
                if (referencesIncludedParent || referencesIncludedChild), includedIds.insert(embed.id).inserted {
                    changed = true
                }
            }
        }
        return records.filter { includedIds.contains($0.id) }
    }

    static func unresolvedCompositeParentIds(
        referencedIds: Set<String>,
        from embeds: [EmbedRecord],
        context: String
    ) -> Set<String> {
        let related = relatedRecords(referencedIds: referencedIds, from: embeds, context: context)
        let availableIds = Set(related.map(\.id))
        let childIdsByParent: [String: Set<String>] = Dictionary(grouping: related.compactMap { child in
            child.parentEmbedId.map { ($0, child.id) }
        }, by: \.0).mapValues { Set($0.map(\.1)) }
        return Set(related.compactMap { parent in
            guard parent.isAppSkillUse else { return nil }
            let declaredChildren = Set(parent.childEmbedIds)
            let linkedChildren = childIdsByParent[parent.id] ?? []
            let appId = parent.appId ?? parent.rawData?["app_id"]?.value as? String
            let skillId = parent.skillId ?? parent.rawData?["skill_id"]?.value as? String
            let semanticType = appId.flatMap { appId in
                skillId.flatMap { EmbedType.normalized(rawValue: "app:\(appId):\($0)") }
            }
            let hasInlinePreviewResults = parent.hasInlineSearchResults
            let requiresExternalChildren = !declaredChildren.isEmpty ||
                (semanticType?.isComposite == true && !hasInlinePreviewResults)
            guard requiresExternalChildren else { return nil }
            if declaredChildren.isEmpty {
                return linkedChildren.isEmpty ? parent.id : nil
            }
            return declaredChildren.isSubset(of: availableIds) ? nil : parent.id
        })
    }

    init(
        id: String,
        type: String,
        status: EmbedStatus,
        data: EmbedData?,
        encryptedContent: String? = nil,
        encryptedType: String? = nil,
        encryptedTextPreview: String? = nil,
        parentEmbedId: String?,
        appId: String?,
        skillId: String?,
        embedIds: String?,
        hashedChatId: String? = nil,
        hashedMessageId: String? = nil,
        hashedUserId: String? = nil,
        versionNumber: Int? = nil,
        contentHash: String? = nil,
        versionHistory: [EmbedVersionMetadata] = [],
        versionHistoryReadonly: Bool = false,
        createdAt: String?
    ) {
        self.id = id
        self.type = Self.normalizedType(
            type,
            appId: appId ?? data?.rawAppId,
            skillId: skillId
        )
        self.status = status
        self.data = data
        self.encryptedContent = encryptedContent
        self.encryptedType = encryptedType
        self.encryptedTextPreview = encryptedTextPreview
        self.parentEmbedId = parentEmbedId
        self.appId = appId
        self.skillId = skillId
        self.embedIds = embedIds
        self.hashedChatId = hashedChatId
        self.hashedMessageId = hashedMessageId
        self.hashedUserId = hashedUserId
        self.versionNumber = versionNumber
        self.contentHash = contentHash
        self.versionHistory = versionHistory
        self.versionHistoryReadonly = versionHistoryReadonly
        self.createdAt = createdAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let legacyContainer = try decoder.container(keyedBy: LegacyCodingKeys.self)
        // Directus has its own row UUID. Message references and key wrappers
        // address the canonical embed_id, which can differ from that row ID.
        let decodedId = try container.decodeIfPresent(String.self, forKey: .embedId)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .embedId))
            ?? (try container.decode(String.self, forKey: .id))
        let decodedParentEmbedId = try container.decodeIfPresent(String.self, forKey: .parentEmbedId)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .parentEmbedId))
        let decodedAppId = try container.decodeIfPresent(String.self, forKey: .appId)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .appId))
        let decodedSkillId = try container.decodeIfPresent(String.self, forKey: .skillId)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .skillId))
        let decodedStatus = (try? container.decodeIfPresent(EmbedStatus.self, forKey: .status)) ?? .finished
        let decodedType = try container.decodeIfPresent(String.self, forKey: .type)
            ?? (try container.decodeIfPresent(String.self, forKey: .embedType))
        encryptedContent = try container.decodeIfPresent(String.self, forKey: .encryptedContent)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .encryptedContent))
        encryptedType = try container.decodeIfPresent(String.self, forKey: .encryptedType)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .encryptedType))
        encryptedTextPreview = try container.decodeIfPresent(String.self, forKey: .encryptedTextPreview)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .encryptedTextPreview))
        hashedChatId = try container.decodeIfPresent(String.self, forKey: .hashedChatId)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .hashedChatId))
        hashedMessageId = try container.decodeIfPresent(String.self, forKey: .hashedMessageId)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .hashedMessageId))
        hashedUserId = try container.decodeIfPresent(String.self, forKey: .hashedUserId)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .hashedUserId))
        versionNumber = try container.decodeIfPresent(Int.self, forKey: .versionNumber)
            ?? (try legacyContainer.decodeIfPresent(Int.self, forKey: .versionNumber))
        contentHash = try container.decodeIfPresent(String.self, forKey: .contentHash)
            ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .contentHash))
        let decodedVersionHistory = try container.decodeIfPresent([EmbedVersionMetadata].self, forKey: .versionHistory)
        versionHistory = try decodedVersionHistory
            ?? legacyContainer.decodeIfPresent([EmbedVersionMetadata].self, forKey: .versionHistory)
            ?? []
        let decodedVersionHistoryReadonly = try container.decodeIfPresent(Bool.self, forKey: .versionHistoryReadonly)
        versionHistoryReadonly = try decodedVersionHistoryReadonly
            ?? legacyContainer.decodeIfPresent(Bool.self, forKey: .versionHistoryReadonly)
            ?? false
        var decodedEmbedIds: String?
        if let ids = try container.decodeIfPresent([String].self, forKey: .embedIds) {
            decodedEmbedIds = ids.joined(separator: "|")
        } else if let ids = try legacyContainer.decodeIfPresent([String].self, forKey: .embedIds) {
            decodedEmbedIds = ids.joined(separator: "|")
        } else {
            decodedEmbedIds = try container.decodeIfPresent(String.self, forKey: .embedIds)
                ?? (try legacyContainer.decodeIfPresent(String.self, forKey: .embedIds))
        }
        createdAt = Self.decodeStringOrNumber(container, forKey: .createdAt)
            ?? Self.decodeStringOrNumber(legacyContainer, forKey: .createdAt)
        id = decodedId
        status = decodedStatus
        parentEmbedId = decodedParentEmbedId
        appId = decodedAppId
        skillId = decodedSkillId

        if let decodedData = try container.decodeIfPresent(EmbedData.self, forKey: .data) {
            data = decodedData
            type = Self.normalizedType(
                decodedType ?? decodedData.rawType ?? Self.inferredType(appId: decodedAppId, skillId: decodedSkillId),
                appId: decodedAppId ?? decodedData.rawAppId,
                skillId: decodedSkillId
            )
            if decodedEmbedIds == nil, case .raw(let raw) = decodedData {
                decodedEmbedIds = Self.embedIdsString(from: raw["embed_ids"]?.value)
                    ?? Self.embedIdsString(from: raw["embedIds"]?.value)
            }
        } else if let content = try container.decodeIfPresent(String.self, forKey: .content) {
            var raw = Self.parseToonContent(content)
            let contentType = raw["type"] as? String
            type = Self.normalizedType(
                decodedType ?? contentType ?? Self.inferredType(appId: decodedAppId, skillId: decodedSkillId),
                appId: decodedAppId ?? raw["app_id"] as? String,
                skillId: decodedSkillId ?? raw["skill_id"] as? String
            )
            decodedEmbedIds = decodedEmbedIds
                ?? Self.embedIdsString(from: raw["embed_ids"])
                ?? Self.embedIdsString(from: raw["embedIds"])
            raw["embed_id"] = raw["embed_id"] ?? id
            raw["type"] = raw["type"] ?? type
            raw["app_id"] = raw["app_id"] ?? appId
            raw["skill_id"] = raw["skill_id"] ?? skillId
            raw["parent_embed_id"] = raw["parent_embed_id"] ?? parentEmbedId
            raw["embed_ids"] = raw["embed_ids"] ?? Self.normalizeEmbedIds(decodedEmbedIds)
            data = .raw(raw.mapValues { AnyCodable($0) })
        } else {
            type = Self.normalizedType(
                decodedType ?? Self.inferredType(appId: decodedAppId, skillId: decodedSkillId),
                appId: decodedAppId,
                skillId: decodedSkillId
            )
            data = nil
        }
        embedIds = decodedEmbedIds
    }

    func decryptedCopy(content: String?, type decryptedType: String?) -> EmbedRecord {
        var raw: [String: Any]?
        if let content {
            raw = Self.parseContent(content)
        }

        let resolvedType = Self.normalizedType(
            decryptedType
            ?? raw?["type"] as? String
            ?? type,
            appId: appId ?? raw?["app_id"] as? String,
            skillId: skillId ?? raw?["skill_id"] as? String
        )
        let resolvedEmbedIds = embedIds
            ?? Self.embedIdsString(from: raw?["embed_ids"])
            ?? Self.embedIdsString(from: raw?["embedIds"])
        var resolvedRaw = raw ?? [:]
        if !resolvedRaw.isEmpty {
            resolvedRaw["embed_id"] = resolvedRaw["embed_id"] ?? id
            resolvedRaw["type"] = resolvedRaw["type"] ?? resolvedType
            resolvedRaw["app_id"] = resolvedRaw["app_id"] ?? appId
            resolvedRaw["skill_id"] = resolvedRaw["skill_id"] ?? skillId
            resolvedRaw["parent_embed_id"] = resolvedRaw["parent_embed_id"] ?? parentEmbedId
            resolvedRaw["embed_ids"] = resolvedRaw["embed_ids"] ?? Self.normalizeEmbedIds(resolvedEmbedIds)
        }

        return EmbedRecord(
            id: id,
            type: resolvedType,
            status: status,
            data: resolvedRaw.isEmpty ? data : .raw(resolvedRaw.mapValues { AnyCodable($0) }),
            encryptedContent: encryptedContent,
            encryptedType: encryptedType,
            encryptedTextPreview: encryptedTextPreview,
            parentEmbedId: parentEmbedId,
            appId: appId ?? resolvedRaw["app_id"] as? String,
            skillId: skillId ?? resolvedRaw["skill_id"] as? String,
            embedIds: resolvedEmbedIds,
            hashedChatId: hashedChatId,
            hashedMessageId: hashedMessageId,
            hashedUserId: hashedUserId,
            versionNumber: versionNumber,
            contentHash: contentHash,
            versionHistory: versionHistory,
            versionHistoryReadonly: versionHistoryReadonly,
            createdAt: createdAt
        )
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case embedId = "embed_id"
        case type
        case embedType = "embed_type"
        case status
        case data
        case content
        case encryptedContent = "encrypted_content"
        case encryptedType = "encrypted_type"
        case encryptedTextPreview = "encrypted_text_preview"
        case parentEmbedId = "parent_embed_id"
        case appId = "app_id"
        case skillId = "skill_id"
        case embedIds = "embed_ids"
        case hashedChatId = "hashed_chat_id"
        case hashedMessageId = "hashed_message_id"
        case hashedUserId = "hashed_user_id"
        case versionNumber = "version_number"
        case contentHash = "content_hash"
        case versionHistory = "version_history"
        case versionHistoryReadonly = "version_history_readonly"
        case createdAt = "created_at"
    }

    private enum LegacyCodingKeys: String, CodingKey {
        case embedId
        case encryptedContent
        case encryptedType
        case encryptedTextPreview
        case parentEmbedId
        case appId
        case skillId
        case embedIds
        case hashedChatId
        case hashedMessageId
        case hashedUserId
        case versionNumber
        case contentHash
        case versionHistory
        case versionHistoryReadonly
        case createdAt
    }

    /// Decode a JSON or TOON object stored inside an already-decoded embed field.
    /// Search skills use this for the legacy `results_toon` payload that can be
    /// present without separately persisted child records.
    static func parseContent(_ content: String) -> [String: Any] {
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if let data = trimmed.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data),
           let object = json as? [String: Any] {
            return object
        }
        return parseToonContent(content)
    }

    private static func normalizedType(_ rawType: String, appId: String?, skillId: String?) -> String {
        // Composer references and encrypted draft snapshots use these public
        // record identities. Preserve them across hydration and persistence;
        // EmbedType.normalized resolves their renderer aliases separately.
        if rawType == "audio-recording" || rawType == "images-image" { return rawType }
        if let type = EmbedType.normalized(rawValue: rawType, appId: appId) {
            return type.rawValue
        }
        if rawType == "code" { return EmbedType.codeCode.rawValue }
        if rawType == "sheet" { return EmbedType.sheetsSheet.rawValue }
        if rawType == "appointment" { return EmbedType.healthAppointment.rawValue }
        switch rawType {
        case "app_skill_use":
            return "app-skill-use"
        case "image_result":
            return EmbedType.imagesImageResult.rawValue
        case "company_financial_result":
            return EmbedType.businessCompanyFinancialResult.rawValue
        case "website", "web_result", "search_result":
            return EmbedType.webWebsite.rawValue
        case "event":
            // Event search child records are persisted with the backend child
            // type (`event`). The web registry maps that contract to its
            // frontend renderer (`events-event`) before rendering.
            return EmbedType.eventsEvent.rawValue
        default:
            break
        }

        if appId == "images", skillId == "image_result" {
            return EmbedType.imagesImageResult.rawValue
        }
        if (appId == "web" || appId == "news"), skillId == "website" || skillId == "web_result" {
            return EmbedType.webWebsite.rawValue
        }
        if appId == "business", skillId == "company_financial_result" {
            return EmbedType.businessCompanyFinancialResult.rawValue
        }
        return rawType
    }

    private static func decodeStringOrNumber<Key: CodingKey>(
        _ container: KeyedDecodingContainer<Key>,
        forKey key: Key
    ) -> String? {
        if let string = try? container.decodeIfPresent(String.self, forKey: key) {
            return string
        }
        if let int = try? container.decodeIfPresent(Int.self, forKey: key) {
            return String(int)
        }
        if let double = try? container.decodeIfPresent(Double.self, forKey: key) {
            return String(double)
        }
        return nil
    }

    private static func parseToonContent(_ content: String) -> [String: Any] {
        var result: [String: Any] = [:]
        let lines = content.components(separatedBy: .newlines)
        var index = 0

        while index < lines.count {
            let rawLine = lines[index]
            let indentation = rawLine.prefix { $0 == " " || $0 == "\t" }.count
            let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if let table = parseTabularHeader(trimmed) {
                let parsed = parseTabularRows(
                    lines: lines,
                    start: index + 1,
                    parentIndentation: indentation,
                    columns: table.columns,
                    expectedCount: table.count
                )
                result[table.key] = parsed.rows
                index = parsed.nextIndex
                continue
            }
            guard !trimmed.isEmpty, let separator = trimmed.firstIndex(of: ":") else {
                index += 1
                continue
            }
            let key = String(trimmed[..<separator]).trimmingCharacters(in: .whitespacesAndNewlines)
            let value = String(trimmed[trimmed.index(after: separator)...]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !key.isEmpty {
                if value.isEmpty, index + 1 < lines.count {
                    let nested = parseNestedObject(lines: lines, start: index + 1, parentIndentation: indentation)
                    if !nested.values.isEmpty {
                        result[key] = nested.values
                        index = nested.nextIndex
                        continue
                    }
                }
                result[key] = parseScalarOrArray(value)
            }
            index += 1
        }
        return result
    }

    /// TOON encodes arrays of uniform objects as compact CSV-like tables, for
    /// example `results[1]{type,url,transcript}:`. Persisted web chats use this
    /// representation for app-skill results. Keep this decoder local and
    /// deterministic so encrypted content has the same shape as the web TOON
    /// decoder after decryption.
    private static func parseTabularHeader(_ line: String) -> (key: String, count: Int, columns: [String])? {
        guard line.hasSuffix(":"),
              let openCount = line.firstIndex(of: "["),
              let closeCount = line[openCount...].firstIndex(of: "]"),
              line.index(after: closeCount) < line.endIndex,
              line[line.index(after: closeCount)] == "{",
              let closeColumns = line[closeCount...].lastIndex(of: "}") else {
            return nil
        }

        let key = String(line[..<openCount]).trimmingCharacters(in: .whitespacesAndNewlines)
        let countStart = line.index(after: openCount)
        let columnsStart = line.index(closeCount, offsetBy: 2)
        guard !key.isEmpty,
              let count = Int(line[countStart..<closeCount]),
              columnsStart <= closeColumns else {
            return nil
        }
        let columns = line[columnsStart..<closeColumns]
            .split(separator: ",", omittingEmptySubsequences: false)
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !columns.isEmpty, columns.allSatisfy({ !$0.isEmpty }) else { return nil }
        return (key, count, columns)
    }

    private static func parseTabularRows(
        lines: [String],
        start: Int,
        parentIndentation: Int,
        columns: [String],
        expectedCount: Int
    ) -> (rows: [[String: Any]], nextIndex: Int) {
        guard expectedCount > 0 else { return ([], start) }
        var rows: [[String: Any]] = []
        var index = start
        var record = ""

        while index < lines.count, rows.count < expectedCount {
            let rawLine = lines[index]
            let indentation = rawLine.prefix { $0 == " " || $0 == "\t" }.count
            let beginsRecord = record.isEmpty
            // A compact table row is always indented below its header. Stop at
            // the next sibling key even when the preceding row is malformed,
            // otherwise one unterminated quote can consume all later metadata.
            if indentation <= parentIndentation { break }

            let fragment = beginsRecord
                ? rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
                : rawLine
            record += record.isEmpty ? fragment : "\n\(fragment)"
            index += 1

            guard tabularRecordIsComplete(record),
                  let fields = parseTabularFields(record),
                  fields.count == columns.count else {
                continue
            }
            rows.append(Dictionary(uniqueKeysWithValues: zip(columns, fields.map(parseTabularScalar))))
            record = ""
        }

        return (rows, index)
    }

    private static func tabularRecordIsComplete(_ record: String) -> Bool {
        var insideQuotes = false
        var index = record.startIndex
        while index < record.endIndex {
            let character = record[index]
            if character == "\\" {
                let next = record.index(after: index)
                if insideQuotes, next < record.endIndex {
                    index = record.index(after: next)
                    continue
                }
            }
            if character == "\"" {
                let next = record.index(after: index)
                if insideQuotes, next < record.endIndex, record[next] == "\"" {
                    index = record.index(after: next)
                    continue
                }
                insideQuotes.toggle()
            }
            index = record.index(after: index)
        }
        return !insideQuotes
    }

    private struct TabularField {
        let value: String
        let wasQuoted: Bool
    }

    private static func parseTabularFields(_ record: String) -> [TabularField]? {
        var fields: [TabularField] = []
        var field = ""
        var insideQuotes = false
        var wasQuoted = false
        var index = record.startIndex

        while index < record.endIndex {
            let character = record[index]
            if character == "\\", insideQuotes {
                let next = record.index(after: index)
                if next < record.endIndex {
                    // Keep the canonical JSON-compatible escape intact. It is
                    // decoded after field boundaries and quote state are known.
                    field.append(character)
                    field.append(record[next])
                    index = record.index(after: next)
                    continue
                }
            }
            if character == "\"" {
                let next = record.index(after: index)
                if insideQuotes, next < record.endIndex, record[next] == "\"" {
                    field.append("\\\"")
                    index = record.index(after: next)
                    continue
                }
                if !insideQuotes {
                    guard field.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
                    field = ""
                    wasQuoted = true
                }
                insideQuotes.toggle()
            } else if character == ",", !insideQuotes {
                fields.append(TabularField(value: field, wasQuoted: wasQuoted))
                field = ""
                wasQuoted = false
            } else {
                field.append(character)
            }
            index = record.index(after: index)
        }
        guard !insideQuotes else { return nil }
        fields.append(TabularField(value: field, wasQuoted: wasQuoted))
        return fields
    }

    private static func parseTabularScalar(_ field: TabularField) -> Any {
        if field.wasQuoted {
            let encoded = Data("\"\(field.value)\"".utf8)
            return (try? JSONDecoder().decode(String.self, from: encoded)) ?? field.value
        }
        let value = field.value.trimmingCharacters(in: .whitespacesAndNewlines)
        if value == "null" { return NSNull() }
        if value == "true" { return true }
        if value == "false" { return false }
        if let integer = Int(value) { return integer }
        if let double = Double(value) { return double }
        return value
    }

    private static func logDuplicateIds(_ duplicateIds: [String: Int], context: String) {
        guard !duplicateIds.isEmpty else { return }
        #if os(watchOS)
        _ = context
        #else
        let sample = duplicateIds.keys.sorted().prefix(6).joined(separator: ",")
        let duplicateEntries = duplicateIds.values.reduce(0) { $0 + $1 - 1 }
        NativeSyncPerfLog.warning(
            "phase=embedDedup context=\(context) duplicateIds=\(duplicateIds.count) duplicateEntries=\(duplicateEntries) sample=\(sample)"
        )
        #endif
    }

    private static func parseNestedObject(
        lines: [String],
        start: Int,
        parentIndentation: Int
    ) -> (values: [String: Any], nextIndex: Int) {
        var values: [String: Any] = [:]
        var index = start

        while index < lines.count {
            let rawLine = lines[index]
            let indentation = rawLine.prefix { $0 == " " || $0 == "\t" }.count
            let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                index += 1
                continue
            }
            guard indentation > parentIndentation else { break }
            if trimmed.hasPrefix("- ") {
                let value = String(trimmed.dropFirst(2)).trimmingCharacters(in: .whitespacesAndNewlines)
                let key = String(values.count)
                values[key] = parseScalarOrArray(value)
                index += 1
                continue
            }
            guard let separator = trimmed.firstIndex(of: ":") else { break }
            let key = String(trimmed[..<separator]).trimmingCharacters(in: .whitespacesAndNewlines)
            let value = String(trimmed[trimmed.index(after: separator)...]).trimmingCharacters(in: .whitespacesAndNewlines)
            values[key] = parseScalarOrArray(value)
            index += 1
        }

        return (values, index)
    }

    private static func parseScalarOrArray(_ rawValue: String) -> Any {
        let value = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.hasPrefix("\""), value.hasSuffix("\""), value.count >= 2 {
            return cleanScalar(value)
        }
        if value.hasPrefix("["), value.hasSuffix("]") {
            let inner = value.dropFirst().dropLast()
            return inner
                .split(separator: ",")
                .map { cleanScalar(String($0)) }
                .filter { !$0.isEmpty }
        }
        if value.contains("|"), value.range(of: #"\s"#, options: .regularExpression) == nil {
            return value
                .split(separator: "|")
                .map { cleanScalar(String($0)) }
                .filter { !$0.isEmpty }
        }
        return cleanScalar(value)
    }

    private static func cleanScalar(_ value: String) -> String {
        var cleaned = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.hasPrefix("\""), cleaned.hasSuffix("\""), cleaned.count >= 2 {
            // TOON quoted scalars use JSON string escaping. Stripping quotes
            // alone leaves literal \\n in markdown tables and source excerpts.
            if let decoded = try? JSONDecoder().decode(String.self, from: Data(cleaned.utf8)) {
                return decoded
            }
            cleaned.removeFirst()
            cleaned.removeLast()
        }
        return cleaned
    }

    private static func embedIdsString(from value: Any?) -> String? {
        let normalized = normalizeEmbedIds(value)
        return normalized.isEmpty ? nil : normalized.joined(separator: "|")
    }

    private static func normalizeEmbedIds(_ value: Any?) -> [String] {
        switch value {
        case let ids as [String]:
            return ids.map(cleanScalar).filter { !$0.isEmpty }
        case let ids as [Any]:
            return ids.compactMap { $0 as? String }.map(cleanScalar).filter { !$0.isEmpty }
        case let ids as String:
            return ids
                .split { $0 == "|" || $0 == "," }
                .map { cleanScalar(String($0)) }
                .filter { !$0.isEmpty }
        default:
            return []
        }
    }

    private static func inferredType(appId: String?, skillId: String?) -> String {
        guard let appId, !appId.isEmpty else { return "unknown" }
        guard let skillId, !skillId.isEmpty else { return appId }
        return "app:\(appId):\(skillId)"
    }
}

struct EmbedKeyRecord: Decodable, Sendable {
    let hashedEmbedId: String
    let keyType: String
    let hashedChatId: String?
    let encryptedEmbedKey: String

    init(
        hashedEmbedId: String,
        keyType: String,
        hashedChatId: String?,
        encryptedEmbedKey: String
    ) {
        self.hashedEmbedId = hashedEmbedId
        self.keyType = keyType
        self.hashedChatId = hashedChatId
        self.encryptedEmbedKey = encryptedEmbedKey
    }

    private enum CodingKeys: String, CodingKey {
        case hashedEmbedId
        case keyType
        case hashedChatId
        case encryptedEmbedKey
    }
}

private extension EmbedData {
    var rawAppId: String? {
        guard case .raw(let dict) = self else { return nil }
        return dict["app_id"]?.value as? String ?? dict["appId"]?.value as? String
    }

    var rawType: String? {
        guard case .raw(let dict) = self else { return nil }
        return dict["type"]?.value as? String
    }
}

// MARK: - Embed type enum

enum EmbedType: String, CaseIterable {
    // Direct embeds
    case recording
    case codeRepo = "code-repo"
    case codeCode = "code-code"
    case codeNotebook = "code-notebook"
    case codeApplication = "code-application"
    case codeTestResult = "code-test-result"
    case designIconResult = "design-icon-result"
    case designEmbroidery = "design-embroidery"
    case designDocument = "design-document"
    case slidesDeck = "slides-deck"
    case docsDoc = "docs-doc"
    case diagramsMermaid = "diagrams-mermaid"
    case mindmapsMindmap = "mindmaps-mindmap"
    case electronicsPcbSchematic = "electronics-pcb-schematic"
    case electronicsComponent = "electronics-component"
    case fitnessLocation = "fitness-location"
    case fitnessClass = "fitness-class"
    case image
    case mailEmail = "mail-email"
    case maps
    case mathPlot = "math-plot"
    case pdf
    case fileFile = "file-file"
    case models3dModelResult = "models3d-model-result"
    case sheetsSheet = "sheets-sheet"
    case focusModeActivation = "focus-mode-activation"
    case helplines = "helplines"
    case socialMediaPost = "social-media-post"
    case tasksTask = "tasks-task"
    case weatherDay = "weather-day"
    case workflowsWorkflow = "workflows-workflow"
    case businessCompanyFinancialResult = "business-company-financial-result"

    // Composite search embeds
    case codeRepoSearch = "app:code:search_repos"
    case calendarGetEvents = "app:calendar:get-events"
    case calendarCreateEvent = "app:calendar:create-event"
    case calendarUpdateEvent = "app:calendar:update-event"
    case calendarDeleteEvent = "app:calendar:delete-event"
    case designSearchIcons = "app:design:search_icons"
    case electronicsSearch = "app:electronics:search_components"
    case eventsSearch = "app:events:search"
    case eventsEvent = "events-event"
    case fitnessSearchLocations = "app:fitness:search_locations"
    case fitnessSearchClasses = "app:fitness:search_classes"
    case healthSearch = "app:health:search_appointments"
    case healthAppointment = "health-appointment"
    case homeSearch = "app:home:search"
    case homeListing = "home-listing"
    case jobsSearch = "app:jobs:search"
    case jobsResult = "jobs-job-result"
    case hostingSearch = "app:hosting:search_domains"
    case hostingDomain = "hosting-domain"
    case imagesSearch = "app:images:search"
    case imagesImageResult = "images-image-result"
    case mailSearch = "app:mail:search"
    case mapsSearch = "app:maps:search"
    case mapsPlace = "maps-place"
    case musicGenerate = "app:music:generate"
    case models3dSearch = "app:models3d:search"
    case models3dGenerate = "app:models3d:generate"
    case newsSearch = "app:news:search"
    case nutritionSearch = "app:nutrition:search_recipes"
    case nutritionRecipe = "nutrition-recipe"
    case shoppingSearch = "app:shopping:search_products"
    case shoppingProduct = "shopping-product"
    case travelConnections = "app:travel:search_connections"
    case travelConnection = "travel-connection"
    case travelStays = "app:travel:search_stays"
    case travelStay = "travel-stay"
    case travelPriceCalendar = "app:travel:price_calendar"
    case travelFlight = "app:travel:get_flight"
    case videosSearch = "app:videos:search"
    case videosVideo = "videos-video"
    case videosTranscript = "app:videos:get_transcript"
    case videosGenerate = "app:videos:generate"
    case videosCreate = "app:videos:create"
    case webSearch = "app:web:search"
    case webWebsite = "web-website"
    case webRead = "app:web:read"
    case businessCompanyFinancials = "app:business:company_financials"
    case wiki
    case weatherForecast = "app:weather:forecast"
    case weatherRainRadar = "app:weather:rain_radar"

    // App skill use embeds
    case codeGetDocs = "app:code:get_docs"
    case audioGenerate = "app:audio:generate"
    case audioSpeak = "app:audio:speak"
    case calendarListCalendars = "app:calendar:list-calendars"
    case imagesGenerate = "app:images:generate"
    case imagesGenerateDraft = "app:images:generate_draft"
    case financeCheckAccounts = "app:finance:check_accounts"
    case mathCalculate = "app:math:calculate"
    case reminderSet = "app:reminder:set-reminder"
    case reminderList = "app:reminder:list-reminders"
    case reminderCancel = "app:reminder:cancel-reminder"
    case socialMediaGetPosts = "app:social_media:get-posts"
    case socialMediaSearch = "app:social_media:search"
    case tasksCreate = "app:tasks:create"
    case tasksSearch = "app:tasks:search"
    case workflowsCreateOrModify = "app:workflows:create-or-modify"
    case workflowsSearch = "app:workflows:search"
    case projectsSearch = "app:projects:search"
    case projectsRead = "app:projects:read"

    static func normalized(rawValue: String, appId: String? = nil) -> EmbedType? {
        if rawValue == "code" { return .codeCode }
        if rawValue == "sheet" { return .sheetsSheet }
        if rawValue == "appointment" { return .healthAppointment }
        switch rawValue {
        case "audio-recording": return .recording
        case "images-image": return .image
        case "company_financial_result": return .businessCompanyFinancialResult
        case "event": return .eventsEvent
        case "hosting_domain": return .hostingDomain
        case "repo": return .codeRepo
        case "notebook": return .codeNotebook
        case "application": return .codeApplication
        case "test_result": return .codeTestResult
        case "code-block", "code_embed": return .codeCode
        case "icon_result": return .designIconResult
        case "app:design:embroidery", "embroidery": return .designEmbroidery
        case "app:design:document", "design_document": return .designDocument
        case "deck": return .slidesDeck
        case "document": return .docsDoc
        case "pcb_schematic": return .electronicsPcbSchematic
        case "component": return .electronicsComponent
        case "location": return appId == "fitness" ? .fitnessLocation : .maps
        case "class": return .fitnessClass
        case "listing": return .homeListing
        case "image_result": return .imagesImageResult
        case "email", "mail": return .mailEmail
        case "place", "map-location": return .mapsPlace
        case "mindmap": return .mindmapsMindmap
        case "model_result": return .models3dModelResult
        case "recipe": return .nutritionRecipe
        case "product": return .shoppingProduct
        case "social_post": return .socialMediaPost
        case "task": return .tasksTask
        case "connection", "travel-route": return .travelConnection
        case "stay", "travel-hotel": return .travelStay
        case "video": return .videosVideo
        case "weather_day": return .weatherDay
        case "website", "web_result", "search_result": return .webWebsite
        case "workflow": return .workflowsWorkflow
        case "file": return .fileFile
        case "focus_mode_activation": return .focusModeActivation
        case "projects-search": return .projectsSearch
        case "projects-read": return .projectsRead
        // Composer references also use app-qualified direct/child identities.
        case "app:maps:place", "app:maps:location": return .mapsPlace
        case "app:fitness:location": return .fitnessLocation
        case "app:fitness:class": return .fitnessClass
        case "app:design:icon_result": return .designIconResult
        case "app:health:appointment": return .healthAppointment
        case "app:events:event": return .eventsEvent
        case "app:travel:stay": return .travelStay
        case "app:sheets:sheet": return .sheetsSheet
        case "app:math:plot": return .mathPlot
        case "app:docs:doc": return .docsDoc
        case "app:code:get-docs": return .codeGetDocs
        case "app:videos:get-transcript": return .videosTranscript
        case "app:travel:search-connections": return .travelConnections
        case "app:travel:price-calendar": return .travelPriceCalendar
        case "app:finance:check-accounts": return .financeCheckAccounts
        case "app:reminder:set_reminder": return .reminderSet
        default: return EmbedType(rawValue: rawValue)
        }
    }

    var isComposite: Bool {
        switch self {
        case .codeRepoSearch, .designSearchIcons, .electronicsSearch,
              .businessCompanyFinancials, .eventsSearch, .healthSearch, .homeSearch, .hostingSearch, .imagesSearch, .jobsSearch,
              .fitnessSearchLocations, .fitnessSearchClasses,
              .models3dSearch,
              .mailSearch, .mapsSearch, .newsSearch, .nutritionSearch,
              .shoppingSearch, .socialMediaGetPosts, .socialMediaSearch,
              .tasksCreate, .tasksSearch,
              .travelConnections, .travelStays, .videosSearch, .weatherForecast,
              .webSearch, .workflowsCreateOrModify, .workflowsSearch:
            return true
        default:
            return false
        }
    }

    var childType: EmbedType? {
        switch self {
        case .codeRepoSearch: return .codeRepo
        case .businessCompanyFinancials: return .businessCompanyFinancialResult
        case .designSearchIcons: return .designIconResult
        case .electronicsSearch: return .electronicsComponent
        case .eventsSearch: return .eventsEvent
        case .fitnessSearchLocations: return .fitnessLocation
        case .fitnessSearchClasses: return .fitnessClass
        case .healthSearch: return .healthAppointment
        case .homeSearch: return .homeListing
        case .jobsSearch: return .jobsResult
        case .hostingSearch: return .hostingDomain
        case .imagesSearch: return .imagesImageResult
        case .mapsSearch: return .mapsPlace
        case .models3dSearch: return .models3dModelResult
        case .newsSearch: return .webWebsite
        case .nutritionSearch: return .nutritionRecipe
        case .shoppingSearch: return .shoppingProduct
        case .socialMediaGetPosts, .socialMediaSearch: return .socialMediaPost
        case .tasksCreate, .tasksSearch: return .tasksTask
        case .travelConnections: return .travelConnection
        case .travelStays: return .travelStay
        case .videosSearch: return .videosVideo
        case .weatherForecast: return .weatherDay
        case .webSearch: return .webWebsite
        case .workflowsCreateOrModify, .workflowsSearch: return .workflowsWorkflow
        default: return nil
        }
    }

    var appId: String? {
        let raw = rawValue
        guard raw.hasPrefix("app:") else {
            switch self {
            case .codeRepo, .codeCode, .codeNotebook, .codeApplication, .codeTestResult: return "code"
            case .designIconResult, .designEmbroidery, .designDocument: return "design"
            case .slidesDeck: return "slides"
            case .docsDoc: return "docs"
            case .diagramsMermaid: return "diagrams"
            case .mindmapsMindmap: return "mindmaps"
            case .electronicsPcbSchematic, .electronicsComponent: return "electronics"
            case .fitnessLocation, .fitnessClass: return "fitness"
            case .recording: return "audio"
            case .image, .imagesImageResult: return "images"
            case .maps, .mapsPlace: return "maps"
            case .mailEmail: return "mail"
            case .mathPlot: return "math"
            case .models3dModelResult: return "models3d"
            case .pdf: return "pdf"
            case .fileFile: return "file"
            case .sheetsSheet: return "sheets"
            case .webWebsite: return "web"
            case .businessCompanyFinancialResult: return "business"
            case .wiki: return "study"
            case .videosVideo: return "videos"
            case .eventsEvent: return "events"
            case .healthAppointment: return "health"
            case .homeListing: return "home"
            case .jobsResult: return "jobs"
            case .hostingDomain: return "hosting"
            case .nutritionRecipe: return "nutrition"
            case .shoppingProduct: return "shopping"
            case .socialMediaPost: return "social_media"
            case .tasksTask: return "tasks"
            case .travelConnection, .travelStay: return "travel"
            case .weatherDay: return "weather"
            case .workflowsWorkflow: return "workflows"
            default: return nil
            }
        }
        let parts = raw.split(separator: ":")
        return parts.count >= 2 ? String(parts[1]) : nil
    }

    var displayName: String {
        switch self {
        case .webSearch, .newsSearch: return "Search"
        case .businessCompanyFinancials: return "Get company financials"
        case .businessCompanyFinancialResult: return "Company financial result"
        case .webRead: return "Read"
        case .webWebsite: return "Website"
        case .wiki: return "Wikipedia"
        case .codeRepoSearch: return "Repository Search"
        case .codeRepo: return "Repository"
        case .codeCode: return "Code"
        case .codeNotebook: return "Notebook"
        case .codeApplication: return "Application"
        case .codeTestResult: return "Test result"
        case .codeGetDocs: return "Docs"
        case .designSearchIcons: return "Icon Search"
        case .designIconResult: return "Icon"
        case .designEmbroidery: return "Embroidery"
        case .designDocument: return "Design"
        case .slidesDeck: return "Slides"
        case .docsDoc: return "Document"
        case .diagramsMermaid: return "Diagram"
        case .mindmapsMindmap: return "Mind Map"
        case .electronicsPcbSchematic: return "PCB Schematic"
        case .electronicsSearch: return "Component Search"
        case .electronicsComponent: return "Component"
        case .calendarListCalendars, .calendarGetEvents, .calendarCreateEvent, .calendarUpdateEvent, .calendarDeleteEvent: return "Calendar"
        case .audioGenerate: return "Generate audio"
        case .audioSpeak: return "Speak"
        case .fitnessSearchLocations: return "Fitness Locations"
        case .fitnessSearchClasses: return "Fitness Classes"
        case .fitnessLocation: return "Fitness Location"
        case .fitnessClass: return "Fitness Class"
        case .image: return "Image"
        case .imagesSearch: return "Image Search"
        case .imagesGenerate, .imagesGenerateDraft: return "Generated Image"
        case .imagesImageResult: return "Image"
        case .financeCheckAccounts: return "Check accounts"
        case .maps, .mapsSearch: return "Map"
        case .mapsPlace: return "Place"
        case .mailEmail, .mailSearch: return "Email"
        case .mathPlot: return "Plot"
        case .mathCalculate: return "Calculate"
        case .models3dSearch: return "3D Model Search"
        case .models3dGenerate: return "Generated 3D Model"
        case .models3dModelResult: return "3D Model"
        case .musicGenerate: return "Music"
        case .pdf: return "PDF"
        case .fileFile: return "File"
        case .sheetsSheet: return "Sheet"
        case .recording: return "Recording"
        case .videosSearch: return "Video Search"
        case .videosVideo: return "Video"
        case .videosTranscript: return "Transcript"
        case .videosGenerate: return "Generated Video"
        case .videosCreate: return "Created Video"
        case .eventsSearch: return "Events"
        case .eventsEvent: return "Event"
        case .healthSearch: return "Appointments"
        case .healthAppointment: return "Appointment"
        case .homeSearch: return "Listings"
        case .homeListing: return "Listing"
        case .jobsSearch: return "Search jobs"
        case .jobsResult: return "Job listing"
        case .hostingSearch: return "Search domains"
        case .hostingDomain: return "Domain"
        case .nutritionSearch: return "Recipes"
        case .nutritionRecipe: return "Recipe"
        case .shoppingSearch: return "Products"
        case .shoppingProduct: return "Product"
        case .socialMediaGetPosts: return "Posts"
        case .socialMediaSearch: return "Social Search"
        case .socialMediaPost: return "Post"
        case .tasksCreate: return "Created Tasks"
        case .tasksSearch: return "Task Search"
        case .tasksTask: return "Task"
        case .travelConnections: return "Connections"
        case .travelConnection: return "Connection"
        case .travelStays: return "Stays"
        case .travelStay: return "Stay"
        case .travelPriceCalendar: return "Price Calendar"
        case .travelFlight: return "Flight"
        case .focusModeActivation: return "Focus Mode"
        case .helplines: return "Helplines"
        case .reminderSet, .reminderList, .reminderCancel: return "Reminder"
        case .weatherForecast: return "Forecast"
        case .weatherRainRadar: return "Rain Radar"
        case .weatherDay: return "Weather"
        case .workflowsCreateOrModify: return "Created Workflow"
        case .workflowsSearch: return "Workflow Search"
        case .workflowsWorkflow: return "Workflow"
        case .projectsSearch: return "Search files"
        case .projectsRead: return "Read files"
        }
    }
}

// MARK: - Decoded embed content types

enum EmbedData: Decodable, @unchecked Sendable {
    case webSearch(WebSearchContent)
    case website(WebsiteContent)
    case webRead(WebReadContent)
    case code(CodeContent)
    case docs(DocsContent)
    case video(VideoContent)
    case videoSearch(VideoSearchContent)
    case transcript(TranscriptContent)
    case imageResult(ImageResultContent)
    case imageGenerate(ImageGenerateContent)
    case mapsPlace(MapsPlaceContent)
    case mapsSearch(MapsSearchContent)
    case travelConnection(TravelConnectionContent)
    case travelStay(TravelStayContent)
    case travelPriceCalendar(TravelPriceCalendarContent)
    case travelFlight(TravelFlightContent)
    case event(EventContent)
    case appointment(AppointmentContent)
    case listing(HomeListingContent)
    case recipe(RecipeContent)
    case product(ShoppingProductContent)
    case mailEmail(MailEmailContent)
    case sheet(SheetContent)
    case mathPlot(MathPlotContent)
    case mathCalculate(MathCalculateContent)
    case recording(RecordingContent)
    case pdf(PDFContent)
    case image(ImageContent)
    case reminder(ReminderContent)
    case focusMode(FocusModeContent)
    case codeGetDocs(CodeGetDocsContent)
    case raw([String: AnyCodable])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        self = .raw(try container.decode([String: AnyCodable].self))
    }
}

// MARK: - Content structs for each embed type

struct WebSearchContent: Codable {
    let query: String
    let provider: String?
    let resultCount: Int?
    let embedIds: String?
}

struct WebsiteContent: Codable {
    let url: String
    let title: String?
    let description: String?
    let pageAge: String?
    let metaUrlFavicon: String?
    let thumbnailOriginal: String?
    let extraSnippets: String?
}

struct WebReadContent: Codable {
    let url: String
    let title: String?
    let content: String?
    let wordCount: Int?
}

struct CodeContent: Codable {
    let language: String?
    let code: String
    let filename: String?
    let lineCount: Int?
}

struct DocsContent: Codable {
    let html: String?
    let title: String?
    let wordCount: Int?
}

struct VideoContent: Codable {
    let title: String?
    let url: String?
    let thumbnailUrl: String?
    let duration: String?
    let channel: String?
}

struct VideoSearchContent: Codable {
    let query: String?
    let resultCount: Int?
    let embedIds: String?
}

struct TranscriptContent: Codable {
    let videoUrl: String?
    let title: String?
    let transcript: String?
    let language: String?
}

struct ImageResultContent: Codable {
    let url: String?
    let title: String?
    let sourceUrl: String?
    let thumbnailUrl: String?
    let width: Int?
    let height: Int?
}

struct ImageGenerateContent: Codable {
    let prompt: String?
    let model: String?
    let s3BaseUrl: String?
    let aesKey: String?
    let aesNonce: String?
}

struct MapsPlaceContent: Codable {
    let name: String?
    let address: String?
    let latitude: Double?
    let longitude: Double?
    let rating: Double?
    let phoneNumber: String?
    let website: String?
    let openingHours: String?
    let category: String?
}

struct MapsSearchContent: Codable {
    let query: String?
    let resultCount: Int?
    let embedIds: String?
}

struct TravelConnectionContent: Codable {
    let departure: String?
    let arrival: String?
    let departureTime: String?
    let arrivalTime: String?
    let price: Double?
    let currency: String?
    let duration: String?
    let transfers: Int?
    let carrier: String?
    let transportType: String?
}

struct TravelStayContent: Codable {
    let name: String?
    let location: String?
    let pricePerNight: Double?
    let currency: String?
    let rating: Double?
    let imageUrl: String?
    let checkIn: String?
    let checkOut: String?
    let amenities: String?
    let bookingUrl: String?
}

struct TravelPriceCalendarContent: Codable {
    let origin: String?
    let destination: String?
    let prices: [String: Double]?
}

struct TravelFlightContent: Codable {
    let airline: String?
    let flightNumber: String?
    let departure: String?
    let arrival: String?
    let departureTime: String?
    let arrivalTime: String?
    let duration: String?
    let price: Double?
    let currency: String?
    let cabin: String?
}

struct EventContent: Codable {
    let title: String?
    let date: String?
    let time: String?
    let location: String?
    let description: String?
    let url: String?
    let price: String?
    let imageUrl: String?
}

struct AppointmentContent: Codable {
    let doctorName: String?
    let specialty: String?
    let date: String?
    let time: String?
    let location: String?
    let bookingUrl: String?
}

struct HomeListingContent: Codable {
    let title: String?
    let price: Double?
    let currency: String?
    let address: String?
    let rooms: Int?
    let area: Double?
    let imageUrl: String?
    let url: String?
}

struct RecipeContent: Codable {
    let title: String?
    let description: String?
    let imageUrl: String?
    let prepTime: String?
    let cookTime: String?
    let servings: Int?
    let calories: Int?
    let url: String?
    let ingredients: String?
}

struct ShoppingProductContent: Codable {
    let title: String?
    let price: Double?
    let currency: String?
    let imageUrl: String?
    let url: String?
    let rating: Double?
    let reviewCount: Int?
    let seller: String?
    let description: String?
}

struct MailEmailContent: Codable {
    let subject: String?
    let to: String?
    let body: String?
}

struct SheetContent: Codable {
    let markdown: String?
    let title: String?
}

struct MathPlotContent: Codable {
    let svgData: String?
    let title: String?
}

struct MathCalculateContent: Codable {
    let expression: String?
    let result: String?
    let steps: String?
}

struct RecordingContent: Codable {
    let duration: Double?
    let s3Url: String?
    let aesKey: String?
    let aesNonce: String?
    let transcription: String?
}

struct PDFContent: Codable {
    let filename: String?
    let pageCount: Int?
    let s3Url: String?
    let aesKey: String?
    let aesNonce: String?
}

struct ImageContent: Codable {
    let filename: String?
    let width: Int?
    let height: Int?
    let s3Url: String?
    let aesKey: String?
    let aesNonce: String?
    let mimeType: String?
}

struct ReminderContent: Codable {
    let title: String?
    let datetime: String?
    let recurring: String?
}

struct FocusModeContent: Codable {
    let focusId: String?
    let appId: String?
}

struct CodeGetDocsContent: Codable {
    let query: String?
    let library: String?
    let content: String?
}
