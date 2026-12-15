// Post-quantum cost on Apple: the Rust core through the UniFFI bindings on the
// simulator, 20 iterations per step, median against the 50 ms owner limit.
// Read the `PQ_APPLE` lines in the test log. Direct-chat and Team key steps are
// not exposed over UniFFI (no Swift caller exists), so the pairing receiver and
// approver (X-Wing offer, protocol v3, against the classical v2) are the
// callable post-quantum steps; the Direct and Team numbers come from the native
// Rust bench and the wasm bench.
import XCTest
@testable import OpenMates

final class PostQuantumFlowTimingTests: XCTestCase {
    private let iterations = 20
    private let budgetMilliseconds = 50.0

    private func fields(_ n: Int) -> PairContextFieldsRecord {
        PairContextFieldsRecord(
            token: "ABC123", sessionId: "bench-session-\(n)",
            receiverTokenHash: String(repeating: "a", count: 64),
            authorizerUserId: "bench-user", autoLogoutMinutes: 30)
    }

    private let bundle = PairApproverBundleRecord(
        masterKeyExported: "bWFzdGVyLWtleS1mb3ItYmVuY2g=", userEmailSalt: "salt",
        hashedEmail: "hash", userId: "bench-user", encryptedEmailWithMasterKey: "envelope")

    private func milliseconds(_ d: Duration) -> Double {
        Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15
    }

    private func median(_ values: [Double]) -> Double { values.sorted()[values.count / 2] }

    private struct Steps { var keygen = [Double](), start = [Double](), seal = [Double](), open = [Double]() }

    /// One whole pairing exchange; times the steps the post-quantum change touches.
    private func run(pq: Bool, n: Int, into steps: inout Steps) throws {
        let clock = ContinuousClock()
        let receiver = PairReceiverSession()
        if !pq { receiver.dropOffer() }
        let offer = receiver.offerPublicKey()
        XCTAssertEqual(offer != nil, pq)
        let f = fields(n)
        var approver: PairApprover!
        let keygen = try clock.measure { approver = try PairApprover(fields: f, receiverPqPublicKey: offer) }
        XCTAssertEqual(approver.protocolVersion(), pq ? 3 : 2)
        let version = approver.protocolVersion()
        let ke1 = try receiver.start(fields: f, pin: try approver.pin())
        let ke2 = try approver.receiveRequest(ke1: ke1)
        let ke3 = try receiver.receiveResponse(ke2: ke2, version: version)
        try approver.verifyFinish(ke3: ke3)
        var sealed: PairApproverSealRecord!
        let seal = try clock.measure { sealed = try approver.seal(bundle: bundle) }
        let open = try clock.measure {
            _ = try receiver.decryptBundle(
                encryptedBundle: sealed.encryptedBundle, iv: sealed.iv, pqCt: sealed.pqCt,
                version: sealed.protocolVersion)
        }
        steps.keygen.append(milliseconds(keygen))
        steps.seal.append(milliseconds(seal))
        steps.open.append(milliseconds(open))
    }

    // contract-test: supporting surface=gui.apple assertions=apple-watch.pairing.private-session
    func testPairingPostQuantumStepsStayUnderBudget() throws {
        var v3 = Steps(), v2 = Steps()
        for n in 0..<iterations {
            try run(pq: true, n: n, into: &v3)
            try run(pq: false, n: n, into: &v2)
        }
        let clock = ContinuousClock()
        var offerTimes = [Double]()
        for _ in 0..<iterations {
            offerTimes.append(milliseconds(clock.measure { _ = PairReceiverSession() }))
        }
        let rows: [(String, [Double], [Double])] = [
            ("approver_init_with_offer", v3.keygen, v2.keygen),
            ("approver_seal", v3.seal, v2.seal),
            ("receiver_decrypt_bundle", v3.open, v2.open),
        ]
        for (name, pq, classic) in rows {
            let a = median(pq), b = median(classic)
            print("PQ_APPLE step=\(name) v3_median_ms=\(a) v2_median_ms=\(b) added_ms=\(a - b) n=\(iterations)")
            XCTAssertLessThan(a - b, budgetMilliseconds, name)
        }
        let keygen = median(offerTimes)
        print("PQ_APPLE step=receiver_session_with_xwing_offer median_ms=\(keygen) n=\(iterations)")
        XCTAssertLessThan(keygen, budgetMilliseconds)
        let total = median(v3.keygen) + median(v3.seal) + median(v3.open) + keygen
        print("PQ_APPLE flow=pairing_pq_total median_sum_ms=\(total)")
        XCTAssertLessThan(total, budgetMilliseconds)
    }
}
