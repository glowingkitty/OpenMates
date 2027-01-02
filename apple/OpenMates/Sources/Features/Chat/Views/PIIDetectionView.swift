// Specification: specifications/features/message-input/specification.yml
// Assertions: message-input.privacy-context, message-input.send.ownership
// PII detection UI — warns user about personal data in messages.
// Shows detected PII count with option to exclude individual entries.
// Replaces PII with placeholders like [EMAIL_1], [PHONE_1] on send.
//
// Web sources:
// - frontend/packages/ui/src/components/enter_message/services/piiDetectionService.ts
// - frontend/packages/ui/src/components/enter_message/services/placeholderRewriteService.ts
// Specification: specifications/features/pii-protection/specification.yml
// Assertions: pii.composer.detect-redact-exclude, pii.outbound.known-original-rewrite,
//             pii.surface.semantic-parity

import SwiftUI
import CryptoKit
import Combine

struct PIIMatch: Identifiable, Equatable, Sendable {
    let id: String
    let type: PIIType
    let value: String
    let range: NSRange
    let placeholder: String
}

struct PersonalDataForDetection: Equatable, Sendable {
    let id: String
    let textToHide: String
    let replaceWith: String
    let additionalTexts: [String]
    let type: PIIType?

    init(id: String, textToHide: String, replaceWith: String, additionalTexts: [String] = [], type: PIIType? = nil) {
        self.id = id
        self.textToHide = textToHide
        self.replaceWith = replaceWith
        self.additionalTexts = additionalTexts
        self.type = type
    }
}

struct PIIDetectionOptions: Equatable, Sendable {
    let excludedIds: Set<String>
    let disabledCategories: Set<String>
    let personalDataEntries: [PersonalDataForDetection]
    /// Active "never flagged" words, trimmed and lowercased. Mandatory secrets ignore them.
    let neverFlag: Set<String>

    init(
        excludedIds: Set<String> = [],
        disabledCategories: Set<String> = [],
        personalDataEntries: [PersonalDataForDetection] = [],
        neverFlag: Set<String> = []
    ) {
        self.excludedIds = excludedIds
        // Secrets are always hidden: a stored "off" for them has no effect.
        self.disabledCategories = disabledCategories.subtracting(PIIPrivacyCategory.secretCategoryKeys)
        self.personalDataEntries = personalDataEntries
        self.neverFlag = neverFlag
    }

    /// True when protection is off, so that nothing but secrets is hidden.
    var hidesOnlySecrets: Bool {
        disabledCategories.isSuperset(of: Set(PIIPrivacyCategory.allCategoryKeys).subtracting(PIIPrivacyCategory.secretCategoryKeys))
    }
}

struct PIIRedactionResult: Equatable, Sendable {
    let originalText: String
    let redactedText: String
    let matches: [PIIMatch]
    let mappings: [PIIMapping]
}

struct PIIPlaceholderRewriteResult: Equatable, Sendable {
    let text: String
    let appliedMappings: [PIIMapping]
}

struct PIIPrivacySettings: Equatable, Sendable {
    let masterEnabled: Bool
    let disabledCategories: Set<String>
    let personalDataEntries: [PersonalDataForDetection]
    /// Active never-flag words (see `PIIDetectionOptions.neverFlag`).
    var neverFlagWords: Set<String> = []

    /// Categories that are off until the user turns them on (same defaults as web).
    static let defaultDisabledCategories: Set<String> = ["cities", "organisations"]

    static let enabled = PIIPrivacySettings(
        masterEnabled: true,
        disabledCategories: defaultDisabledCategories,
        personalDataEntries: []
    )

    var detectionOptions: PIIDetectionOptions {
        guard masterEnabled else {
            // With protection off only secrets are still hidden.
            return PIIDetectionOptions(disabledCategories: Set(PIIPrivacyCategory.allCategoryKeys))
        }
        return PIIDetectionOptions(
            disabledCategories: disabledCategories,
            personalDataEntries: personalDataEntries,
            neverFlag: neverFlagWords
        )
    }
}

enum PIIPrivacyCategory {
    /// Categories that can never be switched off, per category or by the master switch.
    static let secretCategoryKeys: Set<String> = ["api_keys", "jwt_tokens", "private_keys", "generic_secrets"]

    static let allCategoryKeys: [String] = [
        "names",
        "cities",
        "organisations",
        "email_addresses",
        "addresses",
        "phone_numbers",
        "credit_card_numbers",
        "iban_bank_account",
        "tax_id_vat",
        "crypto_wallets",
        "social_security_numbers",
        "passport_numbers",
        "api_keys",
        "jwt_tokens",
        "private_keys",
        "generic_secrets",
        "ip_addresses",
        "mac_addresses",
        "user_at_hostname",
        "home_folder",
        "vehicle_plate"
    ]
}

@MainActor
final class PIIPrivacySettingsStore: ObservableObject {
    static let shared = PIIPrivacySettingsStore()

    @Published private(set) var settings: PIIPrivacySettings = .enabled

    init(settings: PIIPrivacySettings = .enabled) {
        self.settings = settings
    }

    func update(_ settings: PIIPrivacySettings) {
        adoptPrivacyScope()
        guard self.settings != settings else { return }
        self.settings = settings
        privacyMutationRevision &+= 1
        NativePersonalPrivacyRuntime.shared.invalidate()
    }

    struct PrivacyMutationToken { let id: UUID; let scope: UUID }
    private var mutationScope: UUID?
    private var pendingPrivacyMutations = Set<UUID>()
    private var intendedPrivacy: PIIPrivacySettings?
    private var privacySaveFailed = false
    private(set) var privacyMutationRevision: UInt64 = 0

    private func adoptPrivacyScope() {
        let scope = OfflineStore.shared.scopeGeneration
        guard mutationScope != scope else { return }
        mutationScope = scope; pendingPrivacyMutations.removeAll(); intendedPrivacy = nil; privacySaveFailed = false
        privacyMutationRevision &+= 1
    }
    func beginPrivacyMutation(intended: PIIPrivacySettings) -> PrivacyMutationToken {
        adoptPrivacyScope()
        privacyMutationRevision &+= 1
        intendedPrivacy = intended
        let token = PrivacyMutationToken(id: UUID(), scope: OfflineStore.shared.scopeGeneration)
        pendingPrivacyMutations.insert(token.id)
        NativePersonalPrivacyRuntime.shared.invalidate()
        return token
    }
    func endPrivacyMutation(_ token: PrivacyMutationToken, succeeded: Bool) {
        adoptPrivacyScope()
        guard token.scope == mutationScope, pendingPrivacyMutations.remove(token.id) != nil else { return }
        privacySaveFailed = privacySaveFailed || !succeeded
        // Every later Send still reconciles the intended policy with a fresh
        // complete server snapshot, including uncertain/lost write responses.
        privacyMutationRevision &+= 1
        NativePersonalPrivacyRuntime.shared.invalidate()
    }
    func waitForPrivacyMutations() async throws {
        adoptPrivacyScope()
        let scope = mutationScope
        for _ in 0..<120 {
            guard scope == OfflineStore.shared.scopeGeneration else { throw NativePersonalPrivacyError.staleScope }
            if pendingPrivacyMutations.isEmpty { return }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw NativePersonalPrivacyError.policyNotPersisted
    }
    func reconcilePrivacyPersistence(with fresh: PIIPrivacySettings, expectedRevision: UInt64) throws {
        adoptPrivacyScope()
        guard privacyMutationRevision == expectedRevision, pendingPrivacyMutations.isEmpty else { throw NativePersonalPrivacyError.staleScope }
        if let intendedPrivacy {
            func normalized(_ value: PIIPrivacySettings) -> PIIPrivacySettings {
                PIIPrivacySettings(masterEnabled: value.masterEnabled, disabledCategories: value.disabledCategories,
                    personalDataEntries: value.personalDataEntries.map { entry in
                        PersonalDataForDetection(id: entry.id, textToHide: entry.textToHide, replaceWith: entry.replaceWith,
                            additionalTexts: entry.additionalTexts.filter { !$0.isEmpty }.sorted())
                    }.sorted { $0.id < $1.id }, neverFlagWords: value.neverFlagWords)
            }
            guard normalized(intendedPrivacy) == normalized(fresh) else { throw NativePersonalPrivacyError.policyNotPersisted }
            self.intendedPrivacy = nil; privacySaveFailed = false
        } else if privacySaveFailed { throw NativePersonalPrivacyError.policyNotPersisted }
    }

    func detectionOptions() -> PIIDetectionOptions {
        settings.detectionOptions
    }
}

enum PIIType: String, CaseIterable, Sendable {
    case email = "EMAIL"
    case address = "ADDRESS"
    case phone = "PHONE"
    case awsAccessKey = "AWS_ACCESS_KEY"
    case awsSecretKey = "AWS_SECRET_KEY"
    case openAIKey = "OPENAI_KEY"
    case anthropicKey = "ANTHROPIC_KEY"
    case githubToken = "GITHUB_PAT"
    case stripeKey = "STRIPE_KEY"
    case googleAPIKey = "GOOGLE_API_KEY"
    case slackToken = "SLACK_TOKEN"
    case twilioKey = "TWILIO_KEY"
    case sendgridKey = "SENDGRID_KEY"
    case azureKey = "AZURE_KEY"
    case huggingFaceKey = "HUGGINGFACE_KEY"
    case databricksToken = "DATABRICKS_TOKEN"
    case firebaseKey = "FIREBASE_KEY"
    case genericSecret = "GENERIC_SECRET"
    case creditCard = "CREDIT_CARD"
    case ssn = "SSN"
    case ipv4 = "IPV4"
    case ipv6 = "IPV6"
    case privateKey = "PRIVATE_KEY"
    case jwt = "JWT"
    case iban = "IBAN"
    case homeFolder = "HOME_FOLDER"
    case userAtHostname = "USER_AT_HOSTNAME"
    case macAddress = "MAC_ADDRESS"
    case passport = "PASSPORT"
    case taxId = "TAX_ID"
    case vehiclePlate = "VEHICLE_PLATE"
    case cryptoWallet = "CRYPTO_WALLET"
    case name = "NAME"
    case city = "CITY"
    case organisation = "ORGANISATION"

    /// Secrets are always hidden, even when the word is on the never-flag list.
    var isMandatorySecret: Bool {
        switch self {
        case .awsAccessKey, .awsSecretKey, .openAIKey, .anthropicKey, .githubToken, .stripeKey, .googleAPIKey,
             .slackToken, .twilioKey, .sendgridKey, .azureKey, .huggingFaceKey, .databricksToken, .firebaseKey,
             .genericSecret, .privateKey, .jwt:
            return true
        default:
            return false
        }
    }
}

enum PIIDetector {
    private struct Pattern: Sendable {
        let type: PIIType
        let expression: NSRegularExpression
        let validator: (@Sendable (String) -> Bool)?

        init(_ type: PIIType, _ pattern: String, options: NSRegularExpression.Options = [], validator: (@Sendable (String) -> Bool)? = nil) throws {
            self.type = type
            self.expression = try NSRegularExpression(pattern: pattern, options: options)
            self.validator = validator
        }
    }

    private static let patterns: [Pattern] = {
        do {
            return [
                try Pattern(.awsAccessKey, #"\bAKIA[0-9A-Z]{16}\b"#),
                try Pattern(.openAIKey, #"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,200}\b"#),
                try Pattern(.anthropicKey, #"\bsk-ant-api03-[A-Za-z0-9_-]{90,110}\b"#),
                try Pattern(.githubToken, #"\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}|gho_[A-Za-z0-9]{36})\b"#),
                try Pattern(.stripeKey, #"\b[sr]k_(?:live|test)_[0-9a-zA-Z]{24,99}\b"#),
                try Pattern(.googleAPIKey, #"\bAIza[0-9A-Za-z\-_]{35}\b"#),
                try Pattern(.slackToken, #"\bxox[bpras]-[0-9a-zA-Z-]{10,250}\b"#),
                try Pattern(.awsSecretKey, #"(?:aws_secret|secret_key|secretkey|secret_access_key)['\":\s=]+([0-9a-zA-Z/+=]{40})\b"#, options: [.caseInsensitive]),
                try Pattern(.twilioKey, #"\b(?:AC[a-f0-9]{32}|SK[a-f0-9]{32})\b"#),
                try Pattern(.sendgridKey, #"\bSG\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9_-]{43}\b"#),
                try Pattern(.azureKey, #"(?:azure|subscription|ocp-apim)[_-]?(?:key|secret|token)['\":\s=]+([0-9a-f]{32})\b"#, options: [.caseInsensitive]),
                try Pattern(.huggingFaceKey, #"\bhf_[a-zA-Z0-9]{34,}\b"#),
                try Pattern(.databricksToken, #"\bdapi[a-f0-9]{32,40}\b"#),
                try Pattern(.firebaseKey, #"\bAAAA[A-Za-z0-9_-]{100,200}\b"#),
                try Pattern(.genericSecret, #"(?:api[_-]?key|api[_-]?secret|secret[_-]?key|auth[_-]?token|access[_-]?token|bearer[_-]?token|private[_-]?key|password|passwd|credential|client[_-]?secret|app[_-]?secret|signing[_-]?key|encryption[_-]?key)['\":\s=]+['\"]?([A-Za-z0-9_\-/.+=]{8,200})['\"]?"#, options: [.caseInsensitive]),
                try Pattern(.privateKey, #"-----BEGIN (?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----"#),
                try Pattern(.jwt, #"\beyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+"#),
                try Pattern(.email, #"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"#, options: [.caseInsensitive]),
                try Pattern(.creditCard, #"\b(?:4[0-9]{3}[-\s]?[0-9]{4}[-\s]?[0-9]{4}[-\s]?[0-9]{4}|5[1-5][0-9]{2}[-\s]?[0-9]{4}[-\s]?[0-9]{4}[-\s]?[0-9]{4}|3[47][0-9]{2}[-\s]?[0-9]{6}[-\s]?[0-9]{5}|6(?:011|5[0-9]{2})[-\s]?[0-9]{4}[-\s]?[0-9]{4}[-\s]?[0-9]{4})\b"#, validator: luhnCheck),
                try Pattern(.ssn, #"\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b"#, validator: ssnCheck),
                try Pattern(.phone, #"(?:(?:\+|00)[1-9]\d{0,2}[-.\s/]?(?:\(?\d{1,5}\)?[-.\s/]?){1,4}\d{2,4})|(?:\+?1[-.\s]?)?\(?[2-9]\d{2}\)?[-.\s]?\d{3}[-.\s]?\d{4}|(?:0\d[-.\s/]?(?:\(?\d{1,5}\)?[-.\s/]?){1,4}\d{2,4})"#, validator: phoneCheck),
                try Pattern(.ipv4, #"\b(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\b"#, validator: publicIPv4Check),
                try Pattern(.ipv6, #"\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b"#),
                try Pattern(.iban, #"\b[A-Z]{2}\d{2}[\s]?[\dA-Z]{4}[\s]?(?:[\dA-Z]{4}[\s]?){1,7}[\dA-Z]{1,4}\b"#, validator: ibanCheck),
                try Pattern(.homeFolder, #"(?:/home/|/Users/|[A-Z]:\\Users\\)[a-zA-Z0-9_.-]{1,64}(?=[/\\]|\b)|PS [A-Z]:\\Users\\[a-zA-Z0-9_.-]{1,64}(?=[\\>]|\b)|PS /(?:home|Users)/[a-zA-Z0-9_.-]{1,64}(?=[/>]|\b)"#, validator: homeFolderCheck),
                try Pattern(.userAtHostname, #"\b[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,31}@[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}(?=[\s:~])"#, validator: userAtHostnameCheck),
                try Pattern(.macAddress, #"\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b"#, validator: macAddressCheck),
                try Pattern(.passport, #"(?:passport|reisepass|passeport|pass(?:port)?[\s._-]?(?:no|nr|num(?:ber)?|#))[:\s#=]*([A-Z0-9]{6,9})\b"#, options: [.caseInsensitive]),
                try Pattern(.taxId, #"\b(?:AT ?U\d{8}|BE ?0?\d{9,10}|BG ?\d{9,10}|HR ?\d{11}|CY ?\d{8}[A-Z]|CZ ?\d{8,10}|DK ?\d{8}|EE ?\d{9}|FI ?\d{8}|FR ?[0-9A-Z]{2}\d{9}|DE ?\d{9}|EL ?\d{9}|HU ?\d{8}|IE ?\d{7}[A-Z]{1,2}|IT ?\d{11}|LV ?\d{11}|LT ?\d{9,12}|LU ?\d{8}|MT ?\d{8}|NL ?\d{9}B\d{2}|PL ?\d{10}|PT ?\d{9}|RO ?\d{2,10}|SK ?\d{10}|SI ?\d{8}|ES ?[A-Z0-9]\d{7}[A-Z0-9]|SE ?\d{12}|GB ?\d{9}(?:\d{3})?)\b|(?:tax[\s_-]?(?:id|number|no|nr)|steuer(?:nummer|identifikationsnummer|nr|ident(?:nummer)?)|tin[\s_-]?(?:number|no|nr)|vat[\s_-]?(?:id|number|no|nr)|tax[\s_-]?identification(?:[\s_-]?number)?)[:\s#=]+([A-Z0-9\s/-]{5,20})"#, options: [.caseInsensitive]),
                try Pattern(.vehiclePlate, #"(?:license[\s_-]?plate|plate[\s_-]?(?:number|no|nr)|kennzeichen|nummernschild|kfz[\s_-]?kennzeichen|immatriculation|registration[\s_-]?(?:number|no|nr|plate)|vrm|numberplate)[:\s#=]*([A-Z0-9]{1,4}[\s-]?[A-Z0-9]{1,4}[\s-]?[A-Z0-9]{1,6})\b"#, options: [.caseInsensitive]),
                try Pattern(.cryptoWallet, #"\b(?:bc1[a-z0-9]{25,87}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|0x[0-9a-fA-F]{40})\b"#)
            ]
        } catch {
            fatalError("Invalid PII detector regex: \(error)")
        }
    }()

    private static let typeToCategory: [PIIType: String] = [
        .email: "email_addresses",
        .address: "addresses",
        .name: "names",
        .city: "cities",
        .organisation: "organisations",
        .phone: "phone_numbers",
        .creditCard: "credit_card_numbers",
        .ssn: "social_security_numbers",
        .iban: "iban_bank_account",
        .taxId: "tax_id_vat",
        .passport: "passport_numbers",
        .cryptoWallet: "crypto_wallets",
        .vehiclePlate: "vehicle_plate",
        .awsAccessKey: "api_keys",
        .awsSecretKey: "api_keys",
        .openAIKey: "api_keys",
        .anthropicKey: "api_keys",
        .githubToken: "api_keys",
        .stripeKey: "api_keys",
        .googleAPIKey: "api_keys",
        .slackToken: "api_keys",
        .twilioKey: "api_keys",
        .sendgridKey: "api_keys",
        .azureKey: "api_keys",
        .huggingFaceKey: "api_keys",
        .databricksToken: "api_keys",
        .firebaseKey: "api_keys",
        .genericSecret: "generic_secrets",
        .privateKey: "private_keys",
        .jwt: "jwt_tokens",
        .ipv4: "ip_addresses",
        .ipv6: "ip_addresses",
        .homeFolder: "home_folder",
        .userAtHostname: "user_at_hostname",
        .macAddress: "mac_addresses"
    ]

    static func detect(in text: String, options: PIIDetectionOptions = PIIDetectionOptions()) -> [PIIMatch] {
        let nsText = text as NSString
        let fullRange = NSRange(location: 0, length: nsText.length)
        let urlExclusionRanges = regexMatches(#"https?://[^\s]+"#, in: text).map(\.range)
        var occupied: [NSRange] = []
        var counters: [PIIType: Int] = [:]
        var matches: [PIIMatch] = []

        for pattern in patterns {
            if let category = typeToCategory[pattern.type], options.disabledCategories.contains(category) {
                continue
            }
            pattern.expression.enumerateMatches(in: text, options: [], range: fullRange) { result, _, _ in
                guard let result else { return }
                // Match the browser detector's `regexMatch[0]` contract. Several
                // context-dependent patterns contain a capture group for the
                // secret or identifier, but web highlights and replaces the full
                // phrase (for example `password=...`), not only that capture.
                let range = result.range(at: 0)
                guard range.location != NSNotFound, range.length > 0 else { return }
                guard !urlExclusionRanges.contains(where: { NSIntersectionRange($0, range).length == range.length }) else { return }
                guard !occupied.contains(where: { NSIntersectionRange($0, range).length > 0 }) else { return }

                let value = nsText.substring(with: range)
                if let validator = pattern.validator, !validator(value) { return }
                let id = "pii-\(pattern.type.rawValue)-\(range.location)"
                guard !options.excludedIds.contains(id) else { return }

                let count = (counters[pattern.type] ?? 0) + 1
                counters[pattern.type] = count
                occupied.append(range)
                matches.append(
                    PIIMatch(
                        id: id,
                        type: pattern.type,
                        value: value,
                        range: range,
                        placeholder: placeholder(for: pattern.type, count: count, value: value)
                    )
                )
            }
        }

        appendPersonalDataMatches(
            text: text,
            nsText: nsText,
            entries: options.personalDataEntries,
            excludedIds: options.excludedIds,
            occupied: &occupied,
            matches: &matches
        )

        return applyNeverFlag(matches.sorted { $0.range.location < $1.range.location }, neverFlag: options.neverFlag)
    }

    /// Drops matches whose text is an active never-flag word. Mandatory secrets stay.
    static func applyNeverFlag(_ matches: [PIIMatch], neverFlag: Set<String>) -> [PIIMatch] {
        guard !neverFlag.isEmpty else { return matches }
        let trim = CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters)
        return matches.filter { match in
            if match.type.isMandatorySecret { return true }
            let word = match.value.trimmingCharacters(in: trim).lowercased()
            return !neverFlag.contains(word)
        }
    }

    /// An address counts only with a street and a house number ("Kastanienallee 41", "12 Baker Street").
    static func looksLikeStreetAddress(_ value: String) -> Bool {
        let range = NSRange(location: 0, length: (value as NSString).length)
        let patterns = [#"\p{L}{3,}\.?\s*\d{1,4}\s?[A-Za-z]?\b"#, #"\b\d{1,4}[A-Za-z]?\s+\p{L}{3,}"#]
        return patterns.contains { pattern in
            (try? NSRegularExpression(pattern: pattern))?.firstMatch(in: value, range: range) != nil
        }
    }

    static func redactionResult(
        in text: String,
        matches: [PIIMatch]? = nil,
        excludedIds: Set<String> = [],
        options: PIIDetectionOptions = PIIDetectionOptions()
    ) -> PIIRedactionResult {
        let effectiveOptions = PIIDetectionOptions(
            excludedIds: options.excludedIds.union(excludedIds),
            disabledCategories: options.disabledCategories,
            personalDataEntries: options.personalDataEntries
        )
        let allMatches = matches ?? detect(in: text, options: effectiveOptions)
        let redacted = redactedText(text, matches: allMatches, excludedIds: effectiveOptions.excludedIds)
        let mappingList = mappings(for: allMatches, excludedIds: effectiveOptions.excludedIds)
        return PIIRedactionResult(
            originalText: text,
            redactedText: redacted,
            matches: allMatches,
            mappings: mappingList
        )
    }

    static func rewriteKnownPIIPlaceholders(
        in text: String,
        mappings: [PIIMapping],
        excludedOriginals: Set<String> = [],
        excludedPlaceholders: Set<String> = []
    ) -> PIIPlaceholderRewriteResult {
        guard !text.isEmpty, !mappings.isEmpty else {
            return PIIPlaceholderRewriteResult(text: text, appliedMappings: [])
        }

        let protected = protectEmbedReferenceBlocks(in: text)
        var rewritten = protected.text
        var appliedMappings: [PIIMapping] = []
        var appliedKeys = Set<String>()

        for mapping in rewriteMappings(
            mappings,
            excludedOriginals: excludedOriginals,
            excludedPlaceholders: excludedPlaceholders
        ) {
            guard rewritten.contains(mapping.original) else { continue }
            rewritten = rewritten.replacingOccurrences(of: mapping.original, with: mapping.placeholder)
            let key = mappingKey(mapping)
            if !appliedKeys.contains(key) {
                appliedKeys.insert(key)
                appliedMappings.append(mapping)
            }
        }

        return PIIPlaceholderRewriteResult(
            text: restoreProtectedBlocks(in: rewritten, blocks: protected.blocks),
            appliedMappings: appliedMappings
        )
    }

    static func mergePIIMappings(_ mappings: [PIIMapping]) -> [PIIMapping] {
        var merged: [PIIMapping] = []
        var seen = Set<String>()
        for mapping in mappings {
            let key = mappingKey(mapping)
            guard !seen.contains(key) else { continue }
            seen.insert(key)
            merged.append(mapping)
        }
        return merged
    }

    static func redactedText(_ text: String, matches: [PIIMatch], excludedIds: Set<String>) -> String {
        let mutable = NSMutableString(string: text)
        for match in matches.sorted(by: { $0.range.location > $1.range.location }) where !excludedIds.contains(match.id) {
            mutable.replaceCharacters(in: match.range, with: match.placeholder)
        }
        return mutable as String
    }

    static func mappings(for matches: [PIIMatch], excludedIds: Set<String>) -> [PIIMapping] {
        matches
            .filter { !excludedIds.contains($0.id) }
            .map { PIIMapping(placeholder: $0.placeholder, original: $0.value, type: $0.type.rawValue) }
    }

    private static func rewriteMappings(
        _ mappings: [PIIMapping],
        excludedOriginals: Set<String>,
        excludedPlaceholders: Set<String>
    ) -> [PIIMapping] {
        var seenOriginals = Set<String>()
        return mappings
            .filter { mapping in
                guard !mapping.original.isEmpty, !mapping.placeholder.isEmpty else { return false }
                guard mapping.original != mapping.placeholder else { return false }
                guard !excludedOriginals.contains(mapping.original) else { return false }
                guard !excludedPlaceholders.contains(mapping.placeholder) else { return false }
                guard !seenOriginals.contains(mapping.original) else { return false }
                seenOriginals.insert(mapping.original)
                return true
            }
            .sorted { $0.original.count > $1.original.count }
    }

    private static func mappingKey(_ mapping: PIIMapping) -> String {
        "\(mapping.placeholder)\u{0}\(mapping.original)"
    }

    private struct ProtectedBlock {
        let token: String
        let value: String
    }

    private static func protectEmbedReferenceBlocks(in text: String) -> (text: String, blocks: [ProtectedBlock]) {
        guard let expression = try? NSRegularExpression(pattern: #"```json\n([\s\S]*?)\n```"#) else {
            return (text, [])
        }
        let source = text as NSString
        let matches = expression.matches(in: text, range: NSRange(location: 0, length: source.length))
        guard !matches.isEmpty else { return (text, []) }

        let mutable = NSMutableString(string: text)
        var blocks: [ProtectedBlock] = []
        for match in matches.reversed() {
            guard match.numberOfRanges > 1 else { continue }
            let block = source.substring(with: match.range(at: 0))
            let content = source.substring(with: match.range(at: 1))
            guard isEmbedReferenceJSON(content) else { continue }
            let token = "__OPENMATES_EMBED_REF_REWRITE_PROTECTED_\(blocks.count)__"
            blocks.append(ProtectedBlock(token: token, value: block))
            mutable.replaceCharacters(in: match.range(at: 0), with: token)
        }
        return (mutable as String, blocks)
    }

    private static func restoreProtectedBlocks(in text: String, blocks: [ProtectedBlock]) -> String {
        var restored = text
        for block in blocks {
            restored = restored.replacingOccurrences(of: block.token, with: block.value)
        }
        return restored
    }

    private static func isEmbedReferenceJSON(_ content: String) -> Bool {
        guard let data = content.trimmingCharacters(in: .whitespacesAndNewlines).data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return false
        }
        return object["embed_id"] != nil || object["embed_ids"] != nil
    }

    static func restorePII(in text: String, mappings: [PIIMapping]) -> String {
        guard !mappings.isEmpty else { return text }
        var restored = text
        for mapping in mappings.sorted(by: { $0.placeholder.count > $1.placeholder.count }) {
            restored = restored.replacingOccurrences(of: mapping.placeholder, with: mapping.original)
        }
        return restored
    }

    static func restorePII(in embed: EmbedRecord, mappings: [PIIMapping]) -> EmbedRecord {
        guard !mappings.isEmpty, var rawData = embed.rawData else { return embed }
        let restorableFields = ["content", "html", "code", "transcript", "summary", "title"]
        var changed = false

        for field in restorableFields {
            guard let current = rawData[field]?.value as? String else { continue }
            let restored = restorePII(in: current, mappings: mappings)
            guard restored != current else { continue }
            rawData[field] = AnyCodable(restored)
            changed = true
        }

        guard changed else { return embed }
        return EmbedRecord(
            id: embed.id,
            type: embed.type,
            status: embed.status,
            data: .raw(rawData),
            encryptedContent: embed.encryptedContent,
            encryptedType: embed.encryptedType,
            encryptedTextPreview: embed.encryptedTextPreview,
            parentEmbedId: embed.parentEmbedId,
            appId: embed.appId,
            skillId: embed.skillId,
            embedIds: embed.embedIds,
            hashedChatId: embed.hashedChatId,
            hashedUserId: embed.hashedUserId,
            versionNumber: embed.versionNumber,
            contentHash: embed.contentHash,
            versionHistory: embed.versionHistory,
            versionHistoryReadonly: embed.versionHistoryReadonly,
            createdAt: embed.createdAt
        )
    }

    static func summary(for matches: [PIIMatch]) -> String {
        let counts = Dictionary(grouping: matches, by: \.type).mapValues(\.count)
        return counts.keys.sorted { $0.rawValue < $1.rawValue }
            .map { "\(counts[$0] ?? 0) \($0.rawValue.lowercased().replacingOccurrences(of: "_", with: " "))" }
            .joined(separator: ", ")
    }

    static func placeholder(for type: PIIType, count: Int, value: String) -> String {
        switch type {
        case .awsAccessKey: return "[AWS_KEY_\(count)_\(suffix(value))]"
        case .awsSecretKey: return "[AWS_SECRET_\(count)_\(suffix(value))]"
        case .openAIKey: return "[OPENAI_KEY_\(count)_\(suffix(value))]"
        case .anthropicKey: return "[ANTHROPIC_KEY_\(count)_\(suffix(value))]"
        case .githubToken: return "[GITHUB_TOKEN_\(count)_\(suffix(value))]"
        case .stripeKey: return "[STRIPE_KEY_\(count)_\(suffix(value))]"
        case .googleAPIKey: return "[GOOGLE_KEY_\(count)_\(suffix(value))]"
        case .slackToken: return "[SLACK_TOKEN_\(count)_\(suffix(value))]"
        case .twilioKey: return "[TWILIO_KEY_\(count)_\(suffix(value))]"
        case .sendgridKey: return "[SENDGRID_KEY_\(count)_\(suffix(value))]"
        case .azureKey: return "[AZURE_KEY_\(count)_\(suffix(value))]"
        case .huggingFaceKey: return "[HF_TOKEN_\(count)_\(suffix(value))]"
        case .databricksToken: return "[DATABRICKS_TOKEN_\(count)_\(suffix(value))]"
        case .firebaseKey: return "[FIREBASE_KEY_\(count)_\(suffix(value))]"
        case .genericSecret: return "[SECRET_\(count)_\(suffix(value))]"
        case .privateKey: return "[PRIVATE_KEY_\(count)_\(suffix(value))]"
        case .jwt: return "[JWT_TOKEN_\(count)_\(suffix(value))]"
        case .email: return "[EMAIL_\(count)_\(suffix(value))]"
        case .creditCard: return "[CARD_\(count)_\(suffix(value))]"
        case .ssn: return "[SSN_\(count)_\(suffix(value))]"
        case .phone: return "[PHONE_\(count)_\(suffix(value))]"
        case .ipv4: return "[IP_\(count)_\(suffix(value))]"
        case .ipv6: return "[IPV6_\(count)_\(suffix(value))]"
        case .iban: return "[IBAN_\(count)_\(suffix(value))]"
        case .homeFolder: return "[HOME_PATH_\(count)_\(suffix(value))]"
        case .userAtHostname: return "[USER_HOST_\(count)_\(suffix(value))]"
        case .macAddress: return "[MAC_\(count)_\(suffix(value))]"
        case .passport: return "[PASSPORT_\(count)_\(suffix(value))]"
        case .taxId: return "[TAX_ID_\(count)_\(suffix(value))]"
        case .vehiclePlate: return "[PLATE_\(count)_\(suffix(value))]"
        case .cryptoWallet: return "[WALLET_\(count)_\(suffix(value))]"
        case .address: return "[ADDRESS_\(count)_\(suffix(value))]"
        case .name: return "[NAME_\(count)_\(suffix(value))]"
        case .city: return "[CITY_\(count)_\(suffix(value))]"
        case .organisation: return "[ORG_\(count)_\(suffix(value))]"
        }
    }

    private static func suffix(_ value: String) -> String {
        let cleaned = value.trimmingCharacters(in: CharacterSet(charactersIn: "'\"; \n\t"))
        return String(cleaned.suffix(3))
    }

    private static func appendPersonalDataMatches(
        text: String,
        nsText: NSString,
        entries: [PersonalDataForDetection],
        excludedIds: Set<String>,
        occupied: inout [NSRange],
        matches: inout [PIIMatch]
    ) {
        for entry in entries {
            let searchTexts = ([entry.textToHide] + entry.additionalTexts)
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
            for searchText in searchTexts {
                var start = text.startIndex
                while start < text.endIndex {
                    guard let stringRange = text.range(of: searchText, options: [.caseInsensitive], range: start..<text.endIndex) else { break }
                    let range = NSRange(stringRange, in: text)
                    let id = "pii-PERSONAL_DATA-\(entry.id)-\(range.location)"
                    if !excludedIds.contains(id), !occupied.contains(where: { NSIntersectionRange($0, range).length > 0 }) {
                        let placeholder = entry.replaceWith.hasPrefix("[") ? entry.replaceWith : "[\(entry.replaceWith)]"
                        matches.append(
                            PIIMatch(
                                id: id,
                                type: entry.type ?? .email,
                                value: nsText.substring(with: range),
                                range: range,
                                placeholder: placeholder
                            )
                        )
                        occupied.append(range)
                    }
                    start = stringRange.upperBound
                }
            }
        }
    }

    private static func luhnCheck(_ value: String) -> Bool {
        let digits = value.compactMap(\.wholeNumberValue)
        guard (13...19).contains(digits.count) else { return false }
        var sum = 0
        var doubleDigit = false
        for digit in digits.reversed() {
            var value = digit
            if doubleDigit {
                value *= 2
                if value > 9 { value -= 9 }
            }
            sum += value
            doubleDigit.toggle()
        }
        return sum % 10 == 0
    }

    private static func ssnCheck(_ value: String) -> Bool {
        let digits = value.compactMap(\.wholeNumberValue)
        guard digits.count == 9 else { return false }
        let area = digits[0] * 100 + digits[1] * 10 + digits[2]
        let group = digits[3] * 10 + digits[4]
        let serial = digits[5] * 1000 + digits[6] * 100 + digits[7] * 10 + digits[8]
        return area != 0 && area != 666 && area < 900 && group != 0 && serial != 0
    }

    private static func phoneCheck(_ value: String) -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let digits = trimmed.compactMap(\.wholeNumberValue)
        guard (7...15).contains(digits.count) else { return false }
        if matches(#"^\d{4}$"#, trimmed) { return false }
        if matches(#"^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$"#, trimmed) { return false }
        if matches(#"^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$"#, trimmed) { return false }
        if matches(#"^(?:19|20)\d{6}$"#, trimmed) { return false }
        if matches(#"^0\d{1,2}[-/.]\d{1,2}[-/.]\d{1,2}$"#, trimmed) { return false }
        return true
    }

    private static func publicIPv4Check(_ value: String) -> Bool {
        if value == "127.0.0.1" || value == "0.0.0.0" { return false }
        if value.hasPrefix("192.168.") || value.hasPrefix("10.") || value.hasPrefix("172.") { return false }
        return true
    }

    private static func ibanCheck(_ value: String) -> Bool {
        let cleaned = value.replacingOccurrences(of: " ", with: "").uppercased()
        guard (15...34).contains(cleaned.count) else { return false }
        let rearranged = String(cleaned.dropFirst(4)) + String(cleaned.prefix(4))
        var remainder = 0
        for scalar in rearranged.unicodeScalars {
            let digits: String
            if CharacterSet.uppercaseLetters.contains(scalar) {
                digits = String(Int(scalar.value) - 55)
            } else {
                digits = String(scalar)
            }
            for digit in digits.compactMap(\.wholeNumberValue) {
                remainder = (remainder * 10 + digit) % 97
            }
        }
        return remainder == 1
    }

    private static func homeFolderCheck(_ value: String) -> Bool {
        let cleaned = value.replacingOccurrences(of: #"^(?:PS\s+)?(?:/home/|/Users/|[A-Z]:\\Users\\)"#, with: "", options: .regularExpression).lowercased()
        let username = cleaned.split(whereSeparator: { $0 == "/" || $0 == "\\" || $0 == ">" }).first.map(String.init) ?? cleaned
        return !["root", "admin", "shared", "public", "default", "guest", "nobody", "daemon", "www-data", "ubuntu"].contains(username)
    }

    private static func userAtHostnameCheck(_ value: String) -> Bool {
        let parts = value.lowercased().split(separator: "@", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return false }
        if ["github.com", "gitlab.com", "bitbucket.org", "ssh.dev.azure.com"].contains(parts[1]) { return false }
        return !["root", "admin", "guest", "nobody", "daemon", "www-data", "noreply", "no-reply", "git", "svn", "user", "test", "ubuntu"].contains(parts[0])
    }

    private static func macAddressCheck(_ value: String) -> Bool {
        let normalized = value.replacingOccurrences(of: ":", with: "").replacingOccurrences(of: "-", with: "").uppercased()
        return normalized != "000000000000" && normalized != "FFFFFFFFFFFF"
    }

    private static func regexMatches(_ pattern: String, in text: String) -> [NSTextCheckingResult] {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        return regex.matches(in: text, range: NSRange(text.startIndex..., in: text))
    }

    private static func matches(_ pattern: String, _ text: String) -> Bool {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
        return regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }
}

enum PrivacyFilterSpanSource: String, Sendable {
    case regex
    case model
}

enum PrivacyFilterModelLabel: String, CaseIterable, Sendable {
    case accountNumber = "account_number"
    case privateAddress = "private_address"
    case privateDate = "private_date"
    case privateEmail = "private_email"
    case privatePerson = "private_person"
    case privatePhone = "private_phone"
    case privateURL = "private_url"
    case secret
    /// Never emitted by the model: a private_address span without a street and house number.
    case placeName = "place_name"

    var categoryKeys: Set<String> {
        switch self {
        case .privateEmail:
            return ["email_addresses"]
        case .privatePhone:
            return ["phone_numbers"]
        case .privateAddress:
            return ["addresses"]
        case .accountNumber:
            return ["credit_card_numbers", "iban_bank_account"]
        case .privatePerson:
            return ["names"]
        case .placeName:
            return ["cities"]
        case .secret, .privateDate, .privateURL:
            return ["generic_secrets"]
        }
    }

    var piiType: PIIType {
        switch self {
        case .privateEmail:
            return .email
        case .privatePhone:
            return .phone
        case .privateAddress:
            return .address
        case .privatePerson:
            return .name
        case .placeName:
            return .city
        case .accountNumber, .secret, .privateDate, .privateURL:
            return .genericSecret
        }
    }
}

struct PrivacyFilterModelSpan: Equatable, Sendable {
    let label: PrivacyFilterModelLabel
    let range: NSRange
    let score: Double
}

struct PrivacyFilterTokenPrediction: Equatable, Sendable {
    let label: String
    let range: NSRange
    let score: Double
}

enum PrivacyFilterTokenSpanDecoder {
    static func decode(_ predictions: [PrivacyFilterTokenPrediction], in text: String) -> [PrivacyFilterModelSpan] {
        let nsText = text as NSString
        var spans: [PrivacyFilterModelSpan] = []
        var currentLabel: PrivacyFilterModelLabel?
        var currentRange: NSRange?
        var currentScores: [Double] = []

        func flushCurrent() {
            guard let label = currentLabel, let range = currentRange, !currentScores.isEmpty else { return }
            let score = currentScores.reduce(0, +) / Double(currentScores.count)
            spans.append(PrivacyFilterModelSpan(label: label, range: range, score: score))
            currentLabel = nil
            currentRange = nil
            currentScores = []
        }

        func appendCurrent(label: PrivacyFilterModelLabel, range: NSRange, score: Double) {
            if currentLabel == label, let existing = currentRange {
                currentRange = NSUnionRange(existing, range)
                currentScores.append(score)
            } else {
                flushCurrent()
                currentLabel = label
                currentRange = range
                currentScores = [score]
            }
        }

        for prediction in predictions.sorted(by: { $0.range.location < $1.range.location }) {
            guard prediction.range.location >= 0,
                  prediction.range.length > 0,
                  NSMaxRange(prediction.range) <= nsText.length else {
                continue
            }
            guard let decoded = decodeLabel(prediction.label) else {
                flushCurrent()
                continue
            }

            switch decoded.prefix {
            case "S":
                flushCurrent()
                spans.append(PrivacyFilterModelSpan(label: decoded.label, range: prediction.range, score: prediction.score))
            case "B":
                flushCurrent()
                currentLabel = decoded.label
                currentRange = prediction.range
                currentScores = [prediction.score]
            case "I":
                appendCurrent(label: decoded.label, range: prediction.range, score: prediction.score)
            case "E":
                appendCurrent(label: decoded.label, range: prediction.range, score: prediction.score)
                flushCurrent()
            default:
                flushCurrent()
                spans.append(PrivacyFilterModelSpan(label: decoded.label, range: prediction.range, score: prediction.score))
            }
        }
        flushCurrent()
        return spans.sorted { $0.range.location < $1.range.location }
    }

    private static func decodeLabel(_ rawLabel: String) -> (prefix: String?, label: PrivacyFilterModelLabel)? {
        guard rawLabel != "O" else { return nil }
        let parts = rawLabel.split(separator: "-", maxSplits: 1).map(String.init)
        if parts.count == 2, ["B", "I", "E", "S"].contains(parts[0]) {
            guard let label = PrivacyFilterModelLabel(rawValue: parts[1]) else { return nil }
            return (prefix: parts[0], label: label)
        }
        guard let label = PrivacyFilterModelLabel(rawValue: rawLabel) else { return nil }
        return (prefix: nil, label: label)
    }
}

struct PrivacyFilterMergedSpan: Equatable, Sendable {
    let source: PrivacyFilterSpanSource
    let label: String
    let range: NSRange
    let score: Double?
}

protocol PrivacyFilterModelRunning: Sendable {
    func detectedSpans(in text: String) async throws -> [PrivacyFilterModelSpan]
}

struct PrivacyFilterNativeDetector: Sendable {
    static let defaultMinimumScore = 0.5

    let runner: any PrivacyFilterModelRunning
    let minimumScore: Double

    init(runner: any PrivacyFilterModelRunning, minimumScore: Double = defaultMinimumScore) {
        self.runner = runner
        self.minimumScore = minimumScore
    }

    func detectModelSpans(
        in text: String,
        options: PIIDetectionOptions = PIIDetectionOptions()
    ) async throws -> [PrivacyFilterModelSpan] {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        let nsText = text as NSString
        return try await runner.detectedSpans(in: text)
            .filter { span in
                span.score >= minimumScore
                    && span.range.location >= 0
                    && span.range.length > 0
                    && NSMaxRange(span.range) <= nsText.length
                    && options.disabledCategories.isDisjoint(with: span.label.categoryKeys)
            }
            .compactMap { Self.trimmingWhitespaceBoundaries(of: $0, in: text) }
            .compactMap { Self.applyingAddressRule(to: $0, in: text, options: options) }
            .sorted { $0.range.location < $1.range.location }
    }

    /// A private_address span counts as an address only with street and house number.
    /// Otherwise it is a lone place name, which is only flagged when City names is on.
    private static func applyingAddressRule(to span: PrivacyFilterModelSpan, in text: String,
                                            options: PIIDetectionOptions) -> PrivacyFilterModelSpan? {
        guard span.label == .privateAddress, let range = Range(span.range, in: text),
              !PIIDetector.looksLikeStreetAddress(String(text[range])) else { return span }
        guard !options.disabledCategories.contains("cities") else { return nil }
        return PrivacyFilterModelSpan(label: .placeName, range: span.range, score: span.score)
    }

    /// BPE token offsets can include separator spaces. Keep raw engine output
    /// intact, but UI/merge/exclusion values must describe the sensitive value
    /// itself so its replacement cannot consume surrounding whitespace.
    private static func trimmingWhitespaceBoundaries(of span: PrivacyFilterModelSpan,
                                                     in text: String) -> PrivacyFilterModelSpan? {
        guard let range = Range(span.range, in: text) else { return nil }
        let scalars = text.unicodeScalars
        var start = range.lowerBound, end = range.upperBound
        while start < end, CharacterSet.whitespacesAndNewlines.contains(scalars[start]) {
            start = scalars.index(after: start)
        }
        while start < end {
            let previous = scalars.index(before: end)
            guard CharacterSet.whitespacesAndNewlines.contains(scalars[previous]) else { break }
            end = previous
        }
        guard start < end else { return nil }
        return PrivacyFilterModelSpan(label: span.label, range: NSRange(start..<end, in: text), score: span.score)
    }

    func mergedSpans(
        in text: String,
        regexMatches: [PIIMatch],
        options: PIIDetectionOptions = PIIDetectionOptions()
    ) async throws -> [PrivacyFilterMergedSpan] {
        let modelSpans = try await detectModelSpans(in: text, options: options)
        return PrivacyFilterSpanMerger.merge(regexMatches: regexMatches, modelSpans: modelSpans)
    }

    func detectedMatches(
        in text: String,
        options: PIIDetectionOptions = PIIDetectionOptions()
    ) async throws -> [PIIMatch] {
        let regexMatches = PIIDetector.detect(in: text, options: options)
        let modelSpans = try await detectModelSpans(in: text, options: options)
        return PrivacyFilterSpanMerger.mergeMatches(
            text: text,
            regexMatches: regexMatches,
            modelSpans: modelSpans,
            excludedIds: options.excludedIds,
            neverFlag: options.neverFlag
        )
    }
}

enum PrivacyFilterSpanMerger {
    static func merge(regexMatches: [PIIMatch], modelSpans: [PrivacyFilterModelSpan]) -> [PrivacyFilterMergedSpan] {
        var merged = regexMatches.map { match in
            PrivacyFilterMergedSpan(
                source: .regex,
                label: match.type.rawValue,
                range: match.range,
                score: nil
            )
        }
        for span in selectedModelSpans(regexMatches: regexMatches, modelSpans: modelSpans) {
            merged.append(
                PrivacyFilterMergedSpan(
                    source: .model,
                    label: span.label.rawValue,
                    range: span.range,
                    score: span.score
                )
            )
        }
        return merged.sorted { $0.range.location < $1.range.location }
    }

    static func mergeMatches(
        text: String,
        regexMatches: [PIIMatch],
        modelSpans: [PrivacyFilterModelSpan],
        excludedIds: Set<String>,
        neverFlag: Set<String> = []
    ) -> [PIIMatch] {
        let nsText = text as NSString
        var counters = Dictionary(grouping: regexMatches, by: \.type).mapValues(\.count)
        var matches = regexMatches

        for span in selectedModelSpans(regexMatches: regexMatches, modelSpans: modelSpans) {
            let type = span.label.piiType
            let id = "pii-model-\(span.label.rawValue)-\(span.range.location)"
            guard !excludedIds.contains(id) else { continue }
            let value = nsText.substring(with: span.range)
            let count = (counters[type] ?? 0) + 1
            counters[type] = count
            matches.append(
                PIIMatch(
                    id: id,
                    type: type,
                    value: value,
                    range: span.range,
                    placeholder: PIIDetector.placeholder(for: type, count: count, value: value)
                )
            )
        }

        return PIIDetector.applyNeverFlag(matches.sorted { $0.range.location < $1.range.location }, neverFlag: neverFlag)
    }

    private static func selectedModelSpans(
        regexMatches: [PIIMatch],
        modelSpans: [PrivacyFilterModelSpan]
    ) -> [PrivacyFilterModelSpan] {
        var occupied = regexMatches.map(\.range)
        var selected: [PrivacyFilterModelSpan] = []
        let ranked = modelSpans.sorted {
            if $0.score != $1.score { return $0.score > $1.score }
            if $0.range.length != $1.range.length { return $0.range.length > $1.range.length }
            return $0.range.location < $1.range.location
        }

        for span in ranked where !occupied.contains(where: { NSIntersectionRange($0, span.range).length > 0 }) {
            selected.append(span)
            occupied.append(span.range)
        }
        return selected.sorted { $0.range.location < $1.range.location }
    }
}

enum EnhancedPIIModelFailureReason: String, Equatable, Sendable {
    case modelNotConfigured = "model_not_configured"
    case downloadFailed = "download_failed"
    case removalFailed = "removal_failed"
    case timeout
    case runtimeFailed = "runtime_failed"
    case modelLoading = "model_loading"
    case memoryPressure = "memory_pressure"
}

enum EnhancedPIIModelStatus: Equatable, Sendable {
    case notDownloaded
    case downloading(progress: Double)
    case ready(version: String, sizeBytes: Int)
    case failed(reason: EnhancedPIIModelFailureReason)
    case updateAvailable(currentVersion: String, newVersion: String, sizeBytes: Int)
    case removing

    var isReady: Bool {
        if case .ready = self { return true }
        return false
    }

    var canRecommendDownload: Bool {
        switch self {
        case .notDownloaded, .failed, .updateAvailable:
            return true
        case .downloading, .ready, .removing:
            return false
        }
    }
}

/// Privacy controls use the same pinned, checksum-verified installation as diagnostics.
@MainActor
final class EnhancedPIIModelDownloadController: ObservableObject {
    static let shared: EnhancedPIIModelDownloadController = EnhancedPIIModelDownloadController(store: .shared, beforeRemoval: {
        await EnhancedPIIDetectionService.shared.invalidateModel()
    })
    @Published private(set) var status: EnhancedPIIModelStatus = .notDownloaded
    let store: LocalModelStore
    private var observation: AnyCancellable?
    private var removing = false
    private let beforeRemoval: @MainActor () async -> Void
    init(store: LocalModelStore, beforeRemoval: @escaping @MainActor () async -> Void = {}) {
        self.store = store; self.beforeRemoval = beforeRemoval
        synchronizeState()
        observation = store.$states.map { $0[.privacyFilter] }.removeDuplicates()
            .sink { [weak self] state in self?.synchronizeState(state) }
    }
    var isDownloadConfigured: Bool { store.manifest(for: .privacyFilter) != nil }
    var installedDirectory: URL? { try? store.installedDirectory(.privacyFilter) }
    var sizeCopy: String { store.manifest(for: .privacyFilter).map { Self.sizeCopy(for: Int($0.estimatedSizeBytes)) } ?? "" }
    static func sizeCopy(for sizeBytes: Int) -> String { String(format: "%.2f MB", Double(sizeBytes) / 1_048_576) }
    var statusCopy: String {
        switch status {
        case .notDownloaded: return "\(AppStrings.enhancedPIIModelStatusNotDownloaded) \(AppStrings.enhancedPIIModelDescription)"
        case .downloading: return AppStrings.enhancedPIIModelDownloading
        case .ready: return AppStrings.enhancedPIIModelStatusLocalReady
        case .failed: return AppStrings.enhancedPIIModelFailed
        case .updateAvailable: return AppStrings.enhancedPIIModelUpdateAvailable
        case .removing: return AppStrings.enhancedPIIModelRemove
        }
    }
    var actionTitle: String {
        switch status {
        case .ready, .removing: return AppStrings.enhancedPIIModelRemove
        case .failed: return AppStrings.retry
        case .downloading: return AppStrings.enhancedPIIModelDownloading
        case .notDownloaded, .updateAvailable: return AppStrings.enhancedPIIModelDownload
        }
    }
    var isActionDisabled: Bool {
        switch status {
        case .downloading, .removing: return true
        case .notDownloaded, .failed, .updateAvailable: return !isDownloadConfigured
        case .ready: return false
        }
    }
    func refresh() async { await store.prepareForLab(); synchronizeState() }
    func performPrimaryAction() async {
        switch status {
        case .ready: await remove()
        case .notDownloaded, .failed, .updateAvailable: await download()
        case .downloading, .removing: break
        }
    }
    func download() async {
        guard isDownloadConfigured else { status = .failed(reason: .modelNotConfigured); return }
        await store.download(.privacyFilter)
        synchronizeState()
    }
    func cancelDownload() { store.cancel(.privacyFilter) }
    func remove() async {
        removing = true; status = .removing
        await beforeRemoval()
        await store.remove(.privacyFilter)
        removing = false
        synchronizeState()
    }
    private func synchronizeState(_ state: LocalModelInstallState? = nil) {
        guard !removing else { return }
        let next: EnhancedPIIModelStatus
        switch state ?? store.state(for: .privacyFilter) {
        case .notDownloaded: next = .notDownloaded
        case .downloading(let progress), .verifying(let progress), .waitingForConnection(let progress), .retrying(let progress):
            next = .downloading(progress: progress)
        case .ready:
            if let manifest = store.manifest(for: .privacyFilter) {
                next = .ready(version: manifest.revision, sizeBytes: Int(manifest.estimatedSizeBytes))
            } else {
                next = .failed(reason: .modelNotConfigured)
            }
        case .failed: next = .failed(reason: .downloadFailed)
        }
        guard next != status else { return }
        status = next
    }
}

struct EnhancedPIIRecommendationPolicy: Equatable, Sendable {
    static let defaultDismissalBackoff: TimeInterval = 30 * 24 * 60 * 60

    var dismissedAt: Date?
    var dismissalBackoff: TimeInterval = defaultDismissalBackoff

    func shouldRecommend(regexMatches: [PIIMatch], modelStatus: EnhancedPIIModelStatus, now: Date = Date()) -> Bool {
        guard !regexMatches.isEmpty, modelStatus.canRecommendDownload else { return false }
        guard let dismissedAt else { return true }
        return now.timeIntervalSince(dismissedAt) >= dismissalBackoff
    }

    mutating func dismiss(now: Date = Date()) {
        dismissedAt = now
    }
}

@MainActor
final class EnhancedPIIRecommendationStore: ObservableObject {
    static let shared = EnhancedPIIRecommendationStore(defaults: .standard)

    @Published private(set) var policy: EnhancedPIIRecommendationPolicy

    private let defaults: UserDefaults
    private static let dismissedAtKey = "enhanced_pii_model.recommendation_dismissed_at"

    init(defaults: UserDefaults) {
        self.defaults = defaults
        let timestamp = defaults.double(forKey: Self.dismissedAtKey)
        self.policy = EnhancedPIIRecommendationPolicy(
            dismissedAt: timestamp > 0 ? Date(timeIntervalSince1970: timestamp) : nil
        )
    }

    func shouldRecommend(regexMatches: [PIIMatch], modelStatus: EnhancedPIIModelStatus, now: Date = Date()) -> Bool {
        policy.shouldRecommend(regexMatches: regexMatches, modelStatus: modelStatus, now: now)
    }

    func dismiss(now: Date = Date()) {
        policy.dismiss(now: now)
        defaults.set(now.timeIntervalSince1970, forKey: Self.dismissedAtKey)
    }
}

enum EnhancedPIIDetectionMode: Equatable, Sendable {
    case regexOnly
    case enhanced
    case regexFallback(reason: EnhancedPIIModelFailureReason)
}

struct EnhancedPIIDetectionResult: Equatable, Sendable {
    let matches: [PIIMatch]
    let mode: EnhancedPIIDetectionMode

    var sanitizedStatus: String {
        switch mode {
        case .regexOnly:
            return "mode=regex_only matches=\(matches.count)"
        case .enhanced:
            return "mode=enhanced matches=\(matches.count)"
        case .regexFallback(let reason):
            return "mode=regex_fallback reason=\(reason.rawValue) matches=\(matches.count)"
        }
    }
}

struct EnhancedPIIDetector: Sendable {
    static let defaultModelTimeoutNanoseconds: UInt64 = 250_000_000

    let modelDetector: PrivacyFilterNativeDetector?
    let modelTimeoutNanoseconds: UInt64?

    init(
        modelDetector: PrivacyFilterNativeDetector?,
        modelTimeoutNanoseconds: UInt64? = defaultModelTimeoutNanoseconds
    ) {
        self.modelDetector = modelDetector
        self.modelTimeoutNanoseconds = modelTimeoutNanoseconds
    }

    func detect(in text: String, options: PIIDetectionOptions = PIIDetectionOptions()) async -> EnhancedPIIDetectionResult {
        let regexMatches = PIIDetector.detect(in: text, options: options)
        guard let modelDetector else {
            return EnhancedPIIDetectionResult(matches: regexMatches, mode: .regexOnly)
        }

        do {
            guard let matches = try await withModelTimeout({
                try await modelDetector.detectedMatches(in: text, options: options)
            }) else {
                return EnhancedPIIDetectionResult(matches: regexMatches, mode: .regexFallback(reason: .timeout))
            }
            return EnhancedPIIDetectionResult(matches: matches, mode: .enhanced)
        } catch {
            return EnhancedPIIDetectionResult(matches: regexMatches, mode: .regexFallback(reason: .runtimeFailed))
        }
    }

    private func withModelTimeout(_ operation: @escaping @Sendable () async throws -> [PIIMatch]) async throws -> [PIIMatch]? {
        guard let modelTimeoutNanoseconds else { return try await operation() }
        return try await withThrowingTaskGroup(of: [PIIMatch]?.self) { group in
            group.addTask { try await operation() }
            group.addTask {
                try await Task.sleep(nanoseconds: modelTimeoutNanoseconds)
                return nil
            }
            let result = try await group.next() ?? nil
            group.cancelAll()
            return result
        }
    }
}

private extension EnhancedPIIModelStatus {
    var sizeBytes: Int? {
        switch self {
        case .ready(_, let sizeBytes), .updateAvailable(_, _, let sizeBytes):
            return sizeBytes
        case .notDownloaded, .downloading, .failed, .removing:
            return nil
        }
    }
}

struct PIIWarningBanner: View {
    let matches: [PIIMatch]
    /// Items the send-time check found that were not highlighted before; when above zero the
    /// message was not sent and the banner asks the user to check the new highlight.
    var notSentCount = 0
    let onUndoAll: () -> Void

    var body: some View {
        if !matches.isEmpty {
            HStack(spacing: .spacing5) {
                Icon("shield", size: 20)
                    .foregroundStyle(Color.warning)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: .spacing1) {
                    Text(notSentCount > 0 ? PrivacyProtectionCopy.notSentYet(notSentCount) : AppStrings.piiBannerTitle.replacingOccurrences(of: "{count}", with: "\(matches.count)"))
                        .font(.omXs.weight(.semibold))
                        .foregroundStyle(Color.fontPrimary)
                        .accessibilityIdentifier("pii-banner-title")
                    Text(notSentCount > 0 ? PrivacyProtectionCopy.checkNewHighlight
                         : AppStrings.piiBannerDescription(summary: PIIDetector.summary(for: matches)))
                        .font(.omTiny)
                        .foregroundStyle(Color.grey60)
                }

                Spacer()

                Button(action: onUndoAll) {
                    Text(AppStrings.piiUndoAllShort)
                        .font(.omTiny.weight(.semibold))
                        .foregroundStyle(Color.fontPrimary)
                        .padding(.horizontal, .spacing6)
                        .padding(.vertical, .spacing3)
                        .background(Color.grey10)
                        .clipShape(RoundedRectangle(cornerRadius: .radius2))
                        .overlay(
                            RoundedRectangle(cornerRadius: .radius2)
                                .stroke(Color.grey30, lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)
                .help(Text(AppStrings.piiUndoAll))
                .accessibilityLabel(AppStrings.piiUndoAll)
                .accessibilityIdentifier("pii-undo-all")
            }
            .padding(.vertical, .spacing4)
            .padding(.horizontal, .spacing6)
            .background(Color.warning.opacity(0.1))
            .overlay(
                RoundedRectangle(cornerRadius: .radius3)
                    .stroke(Color.warning.opacity(0.3), lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: .radius3))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("pii-warning-banner")
        }
    }
}

struct EnhancedPIIModelSuggestionBanner: View {
    let onDownload: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: .spacing5) {
            Icon("shield", size: 20)
                .foregroundStyle(Color.buttonPrimary)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: .spacing1) {
                Text(AppStrings.enhancedPIIModelComposerSuggestionTitle)
                    .font(.omXs.weight(.semibold))
                    .foregroundStyle(Color.fontPrimary)
                Text(AppStrings.enhancedPIIModelComposerSuggestionDescription)
                    .font(.omTiny)
                    .foregroundStyle(Color.grey60)
            }

            Spacer(minLength: .spacing4)

            Button(action: onDownload) {
                Text(AppStrings.enhancedPIIModelDownload)
                    .font(.omTiny.weight(.semibold))
                    .foregroundStyle(Color.fontButton)
                    .padding(.horizontal, .spacing6)
                    .padding(.vertical, .spacing3)
                    .background(Color.buttonPrimary)
                    .clipShape(RoundedRectangle(cornerRadius: .radius2))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("enhanced-pii-model-download")

            OMIconButton(icon: "close", label: AppStrings.close, size: 28, iconSize: 14, action: onDismiss)
                .accessibilityIdentifier("enhanced-pii-model-dismiss")
        }
        .padding(.vertical, .spacing4)
        .padding(.horizontal, .spacing6)
        .background(Color.grey10)
        .overlay(
            RoundedRectangle(cornerRadius: .radius3)
                .stroke(Color.grey30, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: .radius3))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("enhanced-pii-model-suggestion")
    }
}

/// Visible copy for privacy protection. Reads the same web locale keys (`enter_message.pii.*`,
/// `settings.privacy.*`); the English default only shows while a locale file predates the key.
@MainActor
enum PrivacyProtectionCopy {
    static func text(_ key: String, _ fallback: String, _ replacements: [String: String] = [:]) -> String {
        let value = LocalizationManager.shared.text(key, replacements: replacements)
        guard value != key else {
            return replacements.reduce(fallback) { $0.replacingOccurrences(of: "{\($1.key)}", with: $1.value) }
        }
        return value
    }
    static var title: String { text("settings.privacy.privacy_protection", "Privacy protection") }
    static var keepThis: String { text("enter_message.pii.menu_keep_this", "Keep this") }
    static var neverFlagThis: String { text("enter_message.pii.menu_never_flag", "Never flag this word") }
    static func notSentYet(_ count: Int) -> String {
        count == 1
            ? text("enter_message.pii.banner_title_not_sent_one", "Not sent yet: {count} more item found", ["count": "\(count)"])
            : text("enter_message.pii.banner_title_not_sent_other", "Not sent yet: {count} more items found", ["count": "\(count)"])
    }
    static var checkNewHighlight: String {
        text("enter_message.pii.banner_description_not_sent",
             "Check the new highlight. Tap it to keep it, or press send again to hide it.")
    }
}

struct PIIHighlightStrip: View {
    let matches: [PIIMatch]
    /// Items found only by the send-time check; drawn with an outline.
    var newMatchIds: Set<String> = []
    var onNeverFlag: ((PIIMatch) -> Void)?
    let onExclude: (PIIMatch) -> Void

    init(matches: [PIIMatch], newMatchIds: Set<String> = [], onNeverFlag: ((PIIMatch) -> Void)? = nil,
         onExclude: @escaping (PIIMatch) -> Void) {
        self.matches = matches
        self.newMatchIds = newMatchIds
        self.onNeverFlag = onNeverFlag
        self.onExclude = onExclude
    }

    private func chip(_ match: PIIMatch) -> some View {
        let isNew = newMatchIds.contains(match.id)
        return Text(match.value)
            .font(.omTiny.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(Color.fontPrimary)
            .padding(.horizontal, .spacing5)
            .padding(.vertical, .spacing3)
            .background(Color.warning.opacity(isNew ? 0.1 : 0.22))
            .clipShape(RoundedRectangle(cornerRadius: .radiusFull))
            .overlay(
                RoundedRectangle(cornerRadius: .radiusFull)
                    .stroke(Color.warning.opacity(isNew ? 0.95 : 0.45), lineWidth: isNew ? 2 : 1)
            )
    }

    var body: some View {
        if !matches.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: .spacing3) {
                    ForEach(matches) { match in
                        Group {
                            if let onNeverFlag {
                                Menu {
                                    Button { onExclude(match) } label: {
                                        Label(PrivacyProtectionCopy.keepThis, systemImage: "checkmark.circle")
                                    }
                                    .accessibilityIdentifier("pii-keep-this")
                                    Button { onNeverFlag(match) } label: {
                                        Label(PrivacyProtectionCopy.neverFlagThis, systemImage: "eye.slash")
                                    }
                                    .accessibilityIdentifier("pii-never-flag")
                                } label: { chip(match) }
                            } else {
                                Button { onExclude(match) } label: { chip(match) }
                                    .buttonStyle(.plain)
                            }
                        }
                        .help(Text(match.value))
                        .accessibilityLabel(match.value)
                        .accessibilityValue(match.type.rawValue)
                        .accessibilityHint(AppStrings.piiUndoAllShort)
                        .accessibilityIdentifier("pii-highlight-\(match.type.rawValue)")
                    }
                }
                .padding(.horizontal, .spacing2)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("pii-highlights")
        }
    }
}

/// State of the send-time check in the composer: values that were not highlighted before send.
struct PIISendCheck: Equatable {
    var newIds = Set<String>()
    var acknowledged = Set<String>()
    var count = 0

    /// The send-time check never swaps the message silently: anything found that was not
    /// highlighted is added to `matches` as a new highlight and the send is blocked once.
    /// Shared by the chat composer and the welcome composer.
    mutating func blocksSend(mappings: [PIIMapping], highlighted matches: inout [PIIMatch]) -> Bool {
        let highlighted = Set(matches.map(\.value))
        var seen = Set<String>()
        let unseen = mappings.filter {
            !highlighted.contains($0.original) && !acknowledged.contains($0.original) && seen.insert($0.original).inserted
        }
        guard !unseen.isEmpty else { return false }
        for mapping in unseen {
            let id = "pii-new-\(mapping.placeholder)"
            matches.append(PIIMatch(id: id, type: PIIType(rawValue: mapping.type) ?? .genericSecret,
                value: mapping.original, range: NSRange(location: 0, length: 0), placeholder: mapping.placeholder))
            newIds.insert(id)
            acknowledged.insert(mapping.original)
        }
        count = unseen.count
        return true
    }
}
