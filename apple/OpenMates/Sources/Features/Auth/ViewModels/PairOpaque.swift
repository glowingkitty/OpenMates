// Password-v2 key derivation and pairing wire encoding helpers. The receiver
// side of pair login (OPAQUE, X-Wing offer, bundle decryption) is the core's
// PairReceiverSession; Swift only relays wire values. Password-v2 runs in the shared Rust client core (UniFFI bindings in
// apple/OpenMatesCore, crate packages/openmates-apple-bindings); Swift only
// passes values through. No setup, record, PIN, or session key is persisted or
// sent to the relay.
// Specification: specifications/features/auth/specification.yml
// Assertions: auth.pair-login.single-use-zk, auth.keys.client-wrapped

import CryptoKit
import Foundation

enum PairOpaqueError: Error {
    case invalidExchange
}

/// Typed pass-through to the core's OPAQUE steps. Every core failure
/// (`CoreError`: malformed input, wrong PIN, wrong identifiers) surfaces as
/// `PairOpaqueError.invalidExchange`, the one error the pair-login flows and
/// their UI already handle; the core error is never shown or logged with values.
/// All calls are synchronous and CPU-bound; call them off the main actor.
enum PairOpaque {
    static func passwordV2Keys(password: String, salt: Data) throws -> PasswordV2KeysRecord {
        try mapped { try derivePasswordV2(password: password, salt: salt) }
    }

    private static func mapped<T>(_ body: () throws -> T) throws -> T {
        do {
            return try body()
        } catch is CoreError {
            throw PairOpaqueError.invalidExchange
        }
    }
}

/// Version 2 account-password keys. The Rust core runs Argon2id and HKDF; Swift
/// never substitutes a weaker or platform-specific KDF.
struct PasswordV2Keys {
    let authenticationKey: Data
    let wrappingKey: SymmetricKey

    init(password: String, emailSalt: Data) throws {
        guard emailSalt.count == 16 else { throw PairOpaqueError.invalidExchange }
        let keys = try PairOpaque.passwordV2Keys(password: password, salt: emailSalt)
        guard keys.authKey.count == 32, keys.wrapKey.count == 32 else {
            throw PairOpaqueError.invalidExchange
        }
        authenticationKey = keys.authKey
        wrappingKey = SymmetricKey(data: keys.wrapKey)
    }
    func proof(purpose: String, nonce: Data) throws -> String {
        guard !purpose.isEmpty, purpose.utf8.count <= 64, nonce.count == 32,
              purpose.utf8.allSatisfy({ $0 >= 0x21 && $0 <= 0x7e }) else {
            throw PairOpaqueError.invalidExchange
        }
        var message = Data("openmates/password-v2/proof\0".utf8)
        message.append(contentsOf: purpose.utf8)
        message.append(0)
        message.append(nonce)
        let mac = HMAC<SHA256>.authenticationCode(for: message, using: SymmetricKey(data: authenticationKey))
        return Data(mac).base64URLEncodedString()
    }
}

enum PairV2Crypto {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func decode(_ value: String) throws -> Data {
        guard !value.isEmpty, value.utf8.count <= 87_384,
              value.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else {
            throw PairOpaqueError.invalidExchange
        }
        let base64 = value.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padded = base64 + String(repeating: "=", count: (4 - base64.count % 4) % 4)
        guard let data = Data(base64Encoded: padded), encode(data) == value else {
            throw PairOpaqueError.invalidExchange
        }
        return data
    }

    static func hash(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
