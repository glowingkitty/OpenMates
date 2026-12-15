// Shared ISO 8601 date parsing for views, renderers and view models.
//
// Creating an ISO8601DateFormatter loads ICU date-format symbols on first use.
// iPhone hang reports (0.35.0 build 102) showed view bodies doing exactly that
// on every re-render during layout and animation. Every non-test parse goes
// through this one shared, cached codec instead; never construct an ISO 8601
// formatter in a view body, computed view property or render helper.

import Foundation

enum ISODate {
    /// Parses ISO 8601 internet date-times with or without fractional seconds.
    static func parse(_ value: String) -> Date? {
        ISODateCodec.shared.parse(value)
    }

    /// Formats a date as an ISO 8601 internet date-time without fractional seconds.
    static func string(from date: Date) -> String {
        ISODateCodec.shared.string(from: date)
    }
}

private final class ISODateCodec: @unchecked Sendable {
    static let shared = ISODateCodec()
    private let lock = NSLock()
    private let plain = ISO8601DateFormatter()
    private let fractional = ISO8601DateFormatter()
    private let dates = NSCache<NSString, NSDate>()

    private init() {
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        dates.countLimit = 4096
    }

    func parse(_ value: String) -> Date? {
        guard !value.isEmpty else { return nil }
        if let cached = dates.object(forKey: value as NSString) { return cached as Date }
        lock.lock()
        defer { lock.unlock() }
        guard let parsed = fractional.date(from: value) ?? plain.date(from: value) else { return nil }
        dates.setObject(parsed as NSDate, forKey: value as NSString)
        return parsed
    }

    func string(from date: Date) -> String {
        lock.lock()
        defer { lock.unlock() }
        return plain.string(from: date)
    }
}

/// Strict en_US_POSIX civil-date parsing with one cached formatter per format
/// and memoized results; welcome and reminder policies run inside view bodies.
final class CivilDateCodec: @unchecked Sendable {
    /// Civil times interpreted in UTC.
    static let utc = CivilDateCodec(timeZone: TimeZone(secondsFromGMT: 0))
    /// Civil times interpreted in the device's current time zone.
    static let local = CivilDateCodec(timeZone: nil)

    private let timeZone: TimeZone?
    private let lock = NSLock()
    private var formatters: [String: DateFormatter] = [:]
    private var results: [String: Date?] = [:]

    private init(timeZone: TimeZone?) { self.timeZone = timeZone }

    func parse(_ value: String, format: String) -> Date? {
        lock.lock(); defer { lock.unlock() }
        let key = format + "\u{1F}" + value + "\u{1F}" + (timeZone?.identifier ?? TimeZone.current.identifier)
        if let cached = results[key] { return cached }
        let date = formatter(format).date(from: value)
        if results.count >= 2048 { results.removeAll(keepingCapacity: true) }
        results[key] = date
        return date
    }

    func string(from date: Date, format: String) -> String {
        lock.lock(); defer { lock.unlock() }
        return formatter(format).string(from: date)
    }

    /// Caller holds `lock`.
    private func formatter(_ format: String) -> DateFormatter {
        if let existing = formatters[format] {
            existing.timeZone = timeZone ?? .current
            return existing
        }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone ?? .current
        formatter.dateFormat = format
        formatter.isLenient = false
        formatters[format] = formatter
        return formatter
    }
}

