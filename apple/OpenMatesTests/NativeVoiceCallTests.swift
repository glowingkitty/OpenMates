// Specification: specifications/features/video-call/specification.yml
// Deterministic protocol evidence only: these tests do not prove microphone,
// speaker, physical Watch networking, provider inference or foreground eligibility.
import AVFoundation
import Foundation
import CryptoKit
import UIKit
import XCTest
@testable import OpenMates

@MainActor
final class NativeVoiceCallTests: XCTestCase {
    private let scope = NativeVoiceCallScope(accountID: "fixture-owner", profileID: "development",
        workspaceGeneration: UUID(), chatID: "00000000-0000-4000-8000-000000000001", mateCategory: "general")

    // contract-test: supporting surface=gui.apple assertions=video-call.provider.boundary
    func testCallSocketUsesOnlyTheCoreGrantEvenWithASharedCookieJar() throws {
        let grant = UUID().uuidString
        let auth = NativeVoiceCallAuthentication(apiBaseURL: URL(string: "https://api.example.test")!,
            webOrigin: "https://example.test", sessionID: "fixture-session",
            webSocketToken: grant, nativeHeaders: [:])
        let request = try auth.request()
        XCTAssertFalse(request.httpShouldHandleCookies)
        let url = try XCTUnwrap(request.url)
        XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
            [.init(name: "sessionId", value: "fixture-session"), .init(name: "token", value: grant)])
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.startup-buffer
    func testClosingWriterDuringScopeValidationPreventsThePendingWireWrite() async throws {
        let transport = VoiceCallTransportFixture()
        let checking = expectation(description: "Writer entered the live scope check")
        let release = VoiceCallDeadlineFixture()
        let writer = NativeVoiceCallOrderedWriter(transport: transport, isCurrent: {
            checking.fulfill()
            await release.wait()
            return true
        })
        let pending = Task { try await writer.send(["type": .string("audio_stream_end")]) }
        await fulfillment(of: [checking], timeout: 2)
        await writer.close()
        await release.release()
        do {
            try await pending.value
            XCTFail("Closing the call must stop an in-flight scope check from writing")
        } catch {
            XCTAssertEqual(error as? NativeVoiceCallError, .connectionLost)
        }
        let frames = try await transport.frames()
        XCTAssertTrue(frames.isEmpty)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.privacy.first-call-warning,video-call.audio.single-owner
    func testDeclinedConsentNeverReservesAudioOrOpensSocket() async throws {
        let transport = VoiceCallTransportFixture()
        let audio = VoiceCallAudioFixture()
        let controller = makeController(transport: transport, audio: audio, consent: {
            throw NativeVoiceCallError.consentRequired
        })
        do { try await controller.start(scope: scope); XCTFail("Consent must abort startup") }
        catch { XCTAssertEqual(error as? NativeVoiceCallError, .consentRequired) }
        let opened = await transport.connections
        let reserved = await audio.reservations
        let state = await controller.snapshot()
        XCTAssertEqual(opened, 0)
        XCTAssertEqual(reserved, 0)
        XCTAssertEqual(state.status, .failed)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.fixed-binding
    func testCallAsksForPlaybackOnlyBargeInSoTalkingOverNeverCancelsTheAnswer() async throws {
        let transport = VoiceCallTransportFixture()
        let controller = makeController(transport: transport, audio: VoiceCallAudioFixture())
        try await controller.start(scope: scope)
        let start = try await transport.frames().first
        XCTAssertEqual(start?["type"]?.string, "start")
        XCTAssertEqual(start?["playback_only_barge_in"]?.bool, true)
        await controller.hangup()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.authenticated-playback-socket
    func testAuthenticatedCallSocketOnlyForwardsItsOwnSpeechFrames() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let delivered = expectation(description: "Bound audio is delivered once")
        delivered.assertForOverFulfill = true
        let controller = try await startLiveCall(transport: transport, audio: audio)
        await audio.observeSpeech(delivered)
        let frames = try await transport.frames()
        XCTAssertEqual(frames.first?["playback_on_call_socket"]?.bool, true)
        try await transport.push(["type": .string("assistant_speech_audio"), "call_id": .string("old-call")])
        try await transport.push(["type": .string("assistant_speech_audio"), "call_id": .string("fixture-call")])
        await fulfillment(of: [delivered], timeout: 2)
        await controller.hangup()
        let received = await audio.speechFrames
        XCTAssertEqual(received, 1)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.startup-buffer,video-call.audio.automatic-idle
    func testStartupAudioAndMuteEndMarkerRemainOrderedWithoutRenewingAllowance() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let live = expectation(description: "Ready admits audio")
        let controller = makeController(transport: transport, audio: audio, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
        })
        try await controller.start(scope: scope)
        await audio.emit(Data([1, 0, 2, 0]))
        await controller.setMuted(true)
        let before = try await transport.frames()
        XCTAssertEqual(before.map { $0["type"]?.string }, ["start"])
        try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        let frames = try await transport.frames()
        XCTAssertEqual(frames.map { $0["type"]?.string }, ["start", "mic_audio", "audio_stream_end"])
        await controller.hangup()
        let stops = await audio.stops
        XCTAssertEqual(stops, 1)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.startup-buffer,video-call.audio.single-owner
    func testMuteDoesNotRenewTenSecondStartupAllowance() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let controller = makeController(transport: transport, audio: audio)
        try await controller.start(scope: scope)
        for _ in 0..<10 { await audio.emit(Data(repeating: 0, count: 32_000)) }
        await controller.setMuted(true)
        await controller.setMuted(false)
        await audio.emit(Data([1, 0]))
        let state = await controller.snapshot()
        XCTAssertEqual(state.status, .failed)
        XCTAssertEqual(state.error, .audioQueueFull)
        let frames = try await transport.frames()
        XCTAssertEqual(frames.count, 1)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.startup-buffer,video-call.lifecycle.recovery-and-billing
    func testStartupDeadlineTerminatesWithoutReadyAndWithoutPaidReconnect() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let deadline = VoiceCallDeadlineFixture()
        let ended = expectation(description: "Startup timeout")
        let controller = makeController(transport: transport, audio: audio, sleep: { duration in
            if duration == .seconds(10) { await deadline.wait() }
            else { try await Task.sleep(for: duration) }
        }, event: { event in
            if case .state(let state) = event, state.error == .startupTimedOut { ended.fulfill() }
        })
        try await controller.start(scope: scope)
        await deadline.release()
        await fulfillment(of: [ended], timeout: 2)
        let opened = await transport.connections
        XCTAssertEqual(opened, 1)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.typed-input,video-call.chat.transcripts
    func testTypedInputIsEncryptedBeforeSocketAndUsesUUIDv7ForCanonicalSend() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let persistence = VoiceCallPersistenceFixture()
        let live = expectation(description: "Live")
        let controller = makeController(transport: transport, audio: audio, persistence: persistence, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
        })
        try await controller.start(scope: scope)
        try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        let id = try await controller.sendText("Fixture text")
        XCTAssertEqual(id.split(separator: "-")[2].first, "7")
        let staged = await persistence.typedIDs
        let frames = try await transport.frames()
        XCTAssertEqual(staged, [id])
        XCTAssertEqual(frames.last?["type"]?.string, "text_input")
        XCTAssertEqual(frames.last?["message_id"]?.string, id)
        XCTAssertEqual(frames.last?["created_at"]?.number, 100)
        await controller.hangup()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.lifecycle.recovery-and-billing,video-call.chat.fixed-binding
    func testTerminalSocketLossStopsAudioAndNeverReconnects() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let ended = expectation(description: "Disconnect is terminal")
        let controller = makeController(transport: transport, audio: audio, event: { event in
            if case .state(let state) = event, state.status == .failed { ended.fulfill() }
        })
        try await controller.start(scope: scope)
        await transport.fail()
        await fulfillment(of: [ended], timeout: 2)
        let opened = await transport.connections, stopped = await audio.stops
        XCTAssertEqual(opened, 1)
        XCTAssertEqual(stopped, 1)
        await audio.emit(Data([9, 0])) // retained hardware callback is fenced
        let frames = try await transport.frames()
        XCTAssertEqual(frames.map { $0["type"]?.string }, ["start"])
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.transcripts,video-call.privacy,video-call.chat.typed-input
    func testOutboxKeepsExactCiphertextAcrossRetriesAndRequiresRevisionBoundACK() async throws {
        let key = SymmetricKey(size: .bits256)
        let storage = VoiceCallOutboxStorageFixture()
        let crypto = NativeVoiceCallChatCryptography(key: { _ in key }, isCurrent: { _ in true })
        let outbox = NativeVoiceCallOutbox(crypto: crypto, storage: storage, isCurrent: { _ in true },
            checkpoint: { _, _, _ in throw NativeVoiceCallError.persistenceFailed })
        let value = transcript(text: "Private fixture", final: true)
        try await outbox.transcript(scope: scope, value: value)
        let first = try await outbox.pendingFrames(scope: scope)
        let retry = try await outbox.pendingFrames(scope: scope)
        XCTAssertEqual(first, retry)
        XCTAssertEqual(first.first?["user_message_id"]?.string, value.userMessageID)
        let encrypted = try XCTUnwrap(first.first?["encrypted_content"]?.string)
        XCTAssertNotEqual(encrypted, value.text)
        let decrypted = try await crypto.decrypt(encrypted, scope: scope)
        XCTAssertEqual(decrypted, value.text)
        let raw = try JSONEncoder().encode(await storage.rows)
        XCTAssertFalse(String(decoding: raw, as: UTF8.self).contains(value.text))
        let request = try XCTUnwrap(first.first?["request_id"]?.string)
        let wrong = try await outbox.acknowledge(scope: scope, frame: ["type": .string("call_message_confirmed"),
            "request_id": .string(request), "revision": .number(2), "outcome": .string("created")])
        XCTAssertFalse(wrong)
        let right = try await outbox.acknowledge(scope: scope, frame: ["type": .string("call_message_confirmed"),
            "request_id": .string(request), "revision": .number(1), "outcome": .string("created")])
        XCTAssertTrue(right)
        let remaining = try await outbox.pendingFrames(scope: scope)
        XCTAssertTrue(remaining.isEmpty)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.typed-input,video-call.chat.transcripts
    func testTypedFinalEchoKeepsSelfUserParentAndClearsOnlyAcceptancePending() async throws {
        let key = SymmetricKey(size: .bits256), storage = VoiceCallOutboxStorageFixture()
        let outbox = NativeVoiceCallOutbox(crypto: NativeVoiceCallChatCryptography(key: { _ in key }, isCurrent: { _ in true }),
            storage: storage, isCurrent: { _ in true }, checkpoint: { _, _, _ in throw NativeVoiceCallError.persistenceFailed })
        let id = NativeVoiceCallMessageID.make(now: Date(timeIntervalSince1970: 100))
        try await outbox.stageTyped(scope: scope, callID: "fixture-call", messageID: id, text: "Typed fixture", createdAt: 100)
        let before = try await outbox.pendingFrames(scope: scope)
        XCTAssertTrue(before.isEmpty)
        try await outbox.transcript(scope: scope, value: .init(callID: "fixture-call", messageID: id,
            role: .user, text: "Typed fixture", final: true, interrupted: false, userMessageID: id,
            createdAt: 100, modelName: nil, mateCategory: nil, mateName: nil))
        let rows = await storage.rows
        XCTAssertEqual(rows.first?.typedPending, false)
        XCTAssertEqual(rows.first?.userMessageID, id)
        let after = try await outbox.pendingFrames(scope: scope)
        XCTAssertEqual(after.count, 1)
        // call_message_completed_handler rejects user_message_id on user rows;
        // the broker-shaped echo above still retains its self ID in local storage.
        XCTAssertNil(after.first?["user_message_id"])
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.transcripts,video-call.chat.compressed-context
    func testFinalCorrectionIncrementsRevisionAndLateInterimCannotDowngradeIt() async throws {
        let key = SymmetricKey(size: .bits256), storage = VoiceCallOutboxStorageFixture()
        let outbox = NativeVoiceCallOutbox(crypto: NativeVoiceCallChatCryptography(key: { _ in key }, isCurrent: { _ in true }),
            storage: storage, isCurrent: { _ in true }, checkpoint: { _, _, _ in throw NativeVoiceCallError.persistenceFailed })
        try await outbox.transcript(scope: scope, value: transcript(text: "First", final: true))
        try await outbox.transcript(scope: scope, value: transcript(text: "Correction", final: true))
        try await outbox.transcript(scope: scope, value: transcript(text: "Old interim", final: false))
        let frames = try await outbox.pendingFrames(scope: scope)
        XCTAssertEqual(frames.map { $0["revision"]?.number }, [1, 2])
        let rows = await storage.rows
        XCTAssertEqual(rows.first?.revision, 2)
        XCTAssertEqual(rows.first?.final, true)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.compressed-context,video-call.audio.background-detection,video-call.audio.automatic-idle
    func testOversizedContextIsRefusedAndUnverifiedDetectorNeverClaimsIdle() throws {
        XCTAssertThrowsError(try NativeVoiceCallContext(messages: [], summary: String(repeating: "a", count: 48_001),
            mateCategory: "general", canonicalRangeComplete: true))
        XCTAssertThrowsError(try NativeVoiceCallContext(messages: [], mateCategory: "general", canonicalRangeComplete: false))
        var gate = NativeVoiceCallInputGate()
        XCTAssertFalse(gate.observe(speech: false, at: 0))
        XCTAssertFalse(gate.observe(speech: false, at: 8))
        gate.setDetector(.ready)
        XCTAssertFalse(gate.observe(speech: false, at: 10))
        XCTAssertTrue(gate.observe(speech: false, at: 15))
        gate.setDetector(.failed)
        XCTAssertFalse(gate.idle)
        XCTAssertFalse(gate.observe(speech: false, at: 30))
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.startup-buffer,video-call.provider.boundary
    func testPCMIsLittleEndianAndRoundTripsAtDeclaredWireRates() throws {
        let data = NativeVoiceCallPCM.encode([-1, 0, 0.5, 1, .nan])
        XCTAssertEqual(Array(data), [0, 128, 0, 0, 0, 64, 255, 127, 0, 0])
        let samples = try NativeVoiceCallPCM.decode(data)
        XCTAssertEqual(samples[2], 0.5)
        XCTAssertEqual(NativeVoiceCallWire.inputSampleRate, 16_000)
        XCTAssertEqual(NativeVoiceCallWire.outputSampleRate, 24_000)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.single-owner,video-call.lifecycle.recovery-and-billing
    func testSharedSpeechLeaseRejectsRecordingAndResetRevokesOnlyThatLease() async throws {
        let runtime = AssistantSpeechAppRuntime()
        let recording = runtime.beginRecording()
        do {
            _ = try await runtime.reserveLiveCall(onInvalidated: {})
            XCTFail("A recorder must retain exclusive ownership through final decode")
        } catch { XCTAssertEqual(error as? NativeVoiceCallError, .audioUnavailable) }
        runtime.endRecording(recording)
        let invalidated = expectation(description: "Account reset invalidates call")
        let call = try await runtime.reserveLiveCall { invalidated.fulfill() }
        XCTAssertNil(runtime.tryBeginRecording())
        XCTAssertTrue(runtime.isLiveCallReservationCurrent(call))
        runtime.reset()
        await fulfillment(of: [invalidated], timeout: 2)
        XCTAssertFalse(runtime.isLiveCallReservationCurrent(call))
        runtime.releaseLiveCall(call) // an old release cannot affect a future lease
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.transcripts,video-call.audio.spoken-rich-response,video-call.audio.complete-turn-admission
    func testOnlyFinalUserTranscriptEntersCanonicalSenderOnce() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let submitted = VoiceCallSubmittedFixture()
        let live = expectation(description: "Voxtral ready"), drained = expectation(description: "All frames consumed")
        live.assertForOverFulfill = false  // the live state is republished when turn state changes
        let accepted = expectation(description: "Canonical user send accepted")
        let controller = makeController(transport: transport, audio: audio, submit: { _, value in
            await submitted.append(value)
        }, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
            if case .transcript = event { accepted.fulfill() }
            if case .usage = event { drained.fulfill() }
        })
        try await controller.start(scope: scope); try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        var frame: NativeVoiceCallFrame = ["type": .string("transcript"), "call_id": .string("fixture-call"),
            "message_id": .string("user-turn"), "role": .string("user"), "text": .string("Find a useful article"),
            "created_at": .number(100), "final": .bool(false)]
        try await transport.push(frame)
        frame["final"] = .bool(true); try await transport.push(frame); try await transport.push(frame)
        frame["role"] = .string("assistant"); frame["message_id"] = .string("canonical-assistant")
        frame["text"] = .string("Spoken summary must not overwrite markdown")
        try await transport.push(frame)
        try await transport.push(["type": .string("text_input.accepted")])
        try await transport.push(["type": .string("transcript.discarded")])
        try await transport.push(["type": .string("usage")])
        await fulfillment(of: [accepted, drained], timeout: 2)
        let values = await submitted.values
        XCTAssertEqual(values.count, 1); XCTAssertEqual(values.first?.messageID, "user-turn")
        XCTAssertEqual(values.first?.role, .user)
        await controller.hangup()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.provider.boundary,video-call.audio.startup-buffer
    func testStartAndReadyPinSpeechOutputTransportWithoutMateEcho() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let live = expectation(description: "STT-only ready without mate echo goes live")
        let controller = makeController(transport: transport, audio: audio, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
        })
        live.assertForOverFulfill = false
        try await controller.start(scope: scope)
        let start = try await transport.frames().first
        XCTAssertEqual(start?["speech_output_transport"]?.string, "mp3_turn_stream_v2")
        XCTAssertEqual(start?["voice_state_cues"]?.bool, true)
        var frame = ready(); frame["mate_category"] = nil; frame["mate_name"] = nil
        frame["camera_available"] = .bool(true)
        try await transport.push(frame)
        await fulfillment(of: [live], timeout: 2)
        let state = await controller.snapshot()
        XCTAssertTrue(state.cameraAvailable)
        await controller.hangup()

        let staleTransport = VoiceCallTransportFixture()
        let failed = expectation(description: "Ready without the pinned transport is refused")
        let stale = makeController(transport: staleTransport, audio: VoiceCallAudioFixture(), event: { event in
            if case .state(let state) = event, state.status == .failed { failed.fulfill() }
        })
        try await stale.start(scope: scope)
        var old = ready(); old["speech_output_transport"] = nil
        try await staleTransport.push(old)
        await fulfillment(of: [failed], timeout: 2)
        let refused = await stale.snapshot()
        XCTAssertEqual(refused.error, .invalidResponse)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.fixed-binding
    func testUnknownWellFormedFrameTypeIsIgnoredButTypelessFrameFails() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let live = expectation(description: "Ready")
        let controller = makeController(transport: transport, audio: audio, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
        })
        live.assertForOverFulfill = false
        try await controller.start(scope: scope)
        try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        try await transport.push(["type": .string("turn.likely_end")])
        try await Task.sleep(for: .milliseconds(200))
        let afterUnknown = await controller.snapshot()
        XCTAssertEqual(afterUnknown.status, .live)
        XCTAssertNil(afterUnknown.error)
        try await transport.push(["call_id": .string("x")])
        try await Task.sleep(for: .milliseconds(200))
        let afterMalformed = await controller.snapshot()
        XCTAssertEqual(afterMalformed.status, .failed)
        XCTAssertEqual(afterMalformed.error, .invalidResponse)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.transcripts,video-call.audio.complete-turn-admission
    func testPartialTranscriptShowsLiveLineHeldByPendingAndClearedAfterAdmission() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let live = expectation(description: "Ready")
        let held = expectation(description: "Held frames consumed"), settled = expectation(description: "Later frames consumed")
        let controller = makeController(transport: transport, audio: audio, event: { event in
            if case .state(let state) = event, state.status == .live, state.liveTranscript == nil { live.fulfill() }
            if case .usage(let frame) = event {
                if frame["marker"]?.string == "held" { held.fulfill() } else { settled.fulfill() }
            }
        })
        live.assertForOverFulfill = false
        try await controller.start(scope: scope); try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        var frame: NativeVoiceCallFrame = ["type": .string("transcript"), "call_id": .string("fixture-call"),
            "message_id": .string("held-turn"), "role": .string("user"), "text": .string("I was thinking about"),
            "created_at": .number(100), "final": .bool(false)]
        try await transport.push(frame)
        try await transport.push(["type": .string("transcript.pending"), "call_id": .string("fixture-call"),
            "message_id": .string("held-turn"), "reason": .string("incomplete")])
        try await transport.push(["type": .string("usage"), "marker": .string("held")])
        await fulfillment(of: [held], timeout: 2)
        var state = await controller.snapshot()
        XCTAssertEqual(state.status, .live, "transcript.pending must never end the call")
        XCTAssertEqual(state.liveTranscript, .init(messageID: "held-turn", text: "I was thinking about", submitted: false, held: true))
        frame["final"] = .bool(true); frame["text"] = .string("I was thinking about a trip")
        try await transport.push(frame)
        frame["message_id"] = .string("echo-turn"); frame["final"] = .bool(false); frame["text"] = .string("echo")
        try await transport.push(frame)
        try await transport.push(["type": .string("transcript.discarded"), "call_id": .string("fixture-call"),
            "message_id": .string("echo-turn"), "reason": .string("echo")])
        try await transport.push(["type": .string("usage"), "marker": .string("settled")])
        await fulfillment(of: [settled], timeout: 2)
        state = await controller.snapshot()
        XCTAssertNil(state.liveTranscript, "Admitted and discarded turns leave no live line")
        await controller.hangup()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.provider.boundary
    func testCameraFramesUpdateStateAndSourceFrameIsRefusedWithoutEndingCall() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let live = expectation(description: "Ready"), drained = expectation(description: "Frames consumed")
        let controller = makeController(transport: transport, audio: audio, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
            if case .usage = event { drained.fulfill() }
        })
        live.assertForOverFulfill = false
        try await controller.start(scope: scope); try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        try await transport.push(["type": .string("camera_state"), "call_id": .string("fixture-call"), "enabled": .bool(true)])
        try await transport.push(["type": .string("camera_error"), "call_id": .string("fixture-call"),
            "code": .string("camera_input_rejected"), "enabled": .bool(false)])
        try await transport.push(["type": .string("voice_source_frame"), "call_id": .string("fixture-call"),
            "user_message_id": .string("user-turn"), "frame_id": .string("frame-1"), "data": .string("AAAA"),
            "captured_at": .number(99), "created_at": .number(100), "source": .string("camera")])
        try await transport.push(["type": .string("usage")])
        await fulfillment(of: [drained], timeout: 2)
        let state = await controller.snapshot()
        XCTAssertEqual(state.status, .live)
        XCTAssertFalse(state.cameraEnabled)
        XCTAssertEqual(state.cameraNotice, .sourceFrameFailed)
        let refusal = try await transport.frames().last
        XCTAssertEqual(refusal?["type"]?.string, "source_frame_failed")
        XCTAssertEqual(refusal?["user_message_id"]?.string, "user-turn")
        XCTAssertEqual(refusal?["frame_id"]?.string, "frame-1")
        await controller.hangup()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.background-resume
    func testInterruptionPolicyEndsOnlyWhenSystemKeepsMicrophone() {
        XCTAssertEqual(NativeVoiceCallInterruptionPolicy.action(for: .interruptionBegan), .suspend)
        XCTAssertEqual(NativeVoiceCallInterruptionPolicy.action(for: .interruptionEnded(shouldResume: true)), .resume)
        XCTAssertEqual(NativeVoiceCallInterruptionPolicy.action(for: .interruptionEnded(shouldResume: false)), .end(.endedInBackground))
        XCTAssertEqual(NativeVoiceCallInterruptionPolicy.action(for: .mediaServicesReset), .end(.endedInBackground))
        XCTAssertEqual(NativeVoiceCallInterruptionPolicy.action(for: .inputDeviceLost(otherInputAvailable: false)), .end(.endedInBackground))
        XCTAssertEqual(NativeVoiceCallInterruptionPolicy.action(for: .inputDeviceLost(otherInputAvailable: true)), .end(.audioUnavailable))
    }

    // contract-test: direct surface=gui.apple assertions=video-call.audio.background-resume
    func testEnteringBackgroundKeepsLiveCallRunningWithoutHangup() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let controller = try await startLiveCall(transport: transport, audio: audio)
        let center = NotificationCenter(), session = VoiceCallAudioSessionFixture(), recorder = VoiceCallSessionRecorder()
        let lifecycle = try activateSessionLifecycle(session: session, center: center, recorder: recorder, audio: audio)
        center.post(name: UIApplication.willResignActiveNotification, object: nil)
        center.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        center.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        await Task.yield()
        let state = await controller.snapshot()
        XCTAssertEqual(state.status, .live)
        XCTAssertNil(state.error)
        let frames = try await transport.frames()
        XCTAssertFalse(frames.contains { $0["type"]?.string == "hangup" })
        let stops = await audio.stops
        XCTAssertEqual(stops, 0)
        XCTAssertTrue(lifecycle.isActive)
        XCTAssertFalse(lifecycle.isSuspended)
        XCTAssertEqual(session.deactivations, 0)
        XCTAssertEqual(recorder.ends, [])
        XCTAssertEqual(recorder.resumes, 0)
        await controller.hangup()
        lifecycle.deactivate()
    }

    // contract-test: direct surface=gui.apple assertions=video-call.audio.background-resume
    func testInterruptionThatEndsWithResumeContinuesCall() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let controller = try await startLiveCall(transport: transport, audio: audio)
        let center = NotificationCenter(), session = VoiceCallAudioSessionFixture(), recorder = VoiceCallSessionRecorder()
        let lifecycle = try activateSessionLifecycle(session: session, center: center, recorder: recorder, audio: audio)
        postInterruption(center, began: true)
        XCTAssertTrue(lifecycle.isSuspended)
        postInterruption(center, began: false, shouldResume: true)
        XCTAssertFalse(lifecycle.isSuspended)
        XCTAssertEqual(recorder.resumes, 1)
        XCTAssertEqual(session.activations, 2) // call start + reactivation after the interruption
        XCTAssertEqual(recorder.ends, [])
        await Task.yield()
        let state = await controller.snapshot()
        XCTAssertEqual(state.status, .live)
        let stops = await audio.stops
        XCTAssertEqual(stops, 0)
        await controller.hangup()
        lifecycle.deactivate()
    }

    // contract-test: direct surface=gui.apple assertions=video-call.audio.background-resume,video-call.lifecycle.recovery-and-billing
    func testInterruptionWithoutResumeEndsCallWithEndedInBackgroundNotice() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let ended = expectation(description: "Ended cleanly")
        let controller = try await startLiveCall(transport: transport, audio: audio, ended: ended)
        let center = NotificationCenter(), session = VoiceCallAudioSessionFixture(), recorder = VoiceCallSessionRecorder()
        let lifecycle = try activateSessionLifecycle(session: session, center: center, recorder: recorder, audio: audio)
        postInterruption(center, began: true)
        postInterruption(center, began: false, shouldResume: false)
        await fulfillment(of: [ended], timeout: 2)
        XCTAssertEqual(recorder.ends, [.endedInBackground])
        XCTAssertEqual(recorder.resumes, 0)
        let state = await controller.snapshot()
        XCTAssertEqual(state.status, .ended)
        XCTAssertEqual(state.error, .endedInBackground)
        let frames = try await transport.frames()
        XCTAssertEqual(frames.last?["type"]?.string, "hangup")
        let stops = await audio.stops
        XCTAssertEqual(stops, 1)
        XCTAssertEqual(AppStrings.nativeCallError(.endedInBackground), AppStrings.nativeCall("ended_in_background"))
        lifecycle.deactivate()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.background-resume
    func testMediaResetLostInputAndFailedReactivationEndOnce() throws {
        let center = NotificationCenter(), session = VoiceCallAudioSessionFixture(), recorder = VoiceCallSessionRecorder()
        let reset = try activateSessionLifecycle(session: session, center: center, recorder: recorder)
        center.post(name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        center.post(name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        XCTAssertEqual(recorder.ends, [.endedInBackground]) // one terminal report
        reset.deactivate()

        session.isInputAvailable = false
        let noInput = VoiceCallSessionRecorder()
        let lost = try activateSessionLifecycle(session: session, center: center, recorder: noInput)
        center.post(name: AVAudioSession.routeChangeNotification, object: nil,
                    userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue])
        XCTAssertEqual(noInput.ends, [.endedInBackground])
        lost.deactivate()

        let refused = VoiceCallSessionRecorder()
        let interrupted = try activateSessionLifecycle(session: session, center: center, recorder: refused)
        postInterruption(center, began: true)
        session.failActivation = true
        postInterruption(center, began: false, shouldResume: true)
        XCTAssertEqual(refused.ends, [.endedInBackground]) // the system did not give the audio back
        XCTAssertEqual(refused.resumes, 0)
        interrupted.deactivate()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.background-resume
    func testHangupDeactivatesAudioSessionAndStopsObserving() throws {
        let center = NotificationCenter(), session = VoiceCallAudioSessionFixture(), recorder = VoiceCallSessionRecorder()
        let lifecycle = try activateSessionLifecycle(session: session, center: center, recorder: recorder)
        XCTAssertTrue(lifecycle.isActive)
        XCTAssertEqual(session.activations, 1)
        lifecycle.deactivate()
        lifecycle.deactivate()
        XCTAssertFalse(lifecycle.isActive)
        XCTAssertEqual(session.deactivations, 1)
        center.post(name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        postInterruption(center, began: false, shouldResume: true)
        XCTAssertEqual(recorder.ends, [])
        XCTAssertEqual(recorder.resumes, 0)
        XCTAssertEqual(session.activations, 1)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.background-resume
    func testBackgroundAnnouncementWaitsForRunningCall() {
        let presence = NativeVoiceCallBackgroundPresence(), recorder = VoiceCallSessionRecorder()
        XCTAssertFalse(presence.deferWhileCallRuns(callRunning: false) { recorder.resumes += 1 })
        XCTAssertTrue(presence.deferWhileCallRuns(callRunning: true) { recorder.resumes += 1 })
        XCTAssertEqual(recorder.resumes, 0)
        presence.callEnded(appIsActive: false)
        XCTAssertEqual(recorder.resumes, 1)
        presence.callEnded(appIsActive: false)
        XCTAssertEqual(recorder.resumes, 1)
        XCTAssertTrue(presence.deferWhileCallRuns(callRunning: true) { recorder.resumes += 1 })
        presence.callEnded(appIsActive: true) // back on screen: the foreground path owns the state
        XCTAssertEqual(recorder.resumes, 1)
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.intentional-interruption
    func testBackchannelDoesNotCancelButConfirmedInterruptionDoes() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let live = expectation(description: "Ready"), interrupted = expectation(description: "Normal task cancellation")
        let controller = makeController(transport: transport, audio: audio, interrupt: { _, id, _ in
            XCTAssertEqual(id, "assistant-id"); interrupted.fulfill()
        }, event: { event in if case .state(let state) = event, state.status == .live, !state.processing { live.fulfill() } })
        try await controller.start(scope: scope); try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        await controller.updateAssistantState(speaking: true, messageID: "assistant-id", text: "Canonical response")
        try await transport.push(["type": .string("transcript.discarded"), "reason": .string("backchannel")])
        try await transport.push(["type": .string("audio.interrupted"), "assistant_message_id": .string("stale-assistant-id")])
        try await transport.push(["type": .string("audio.interrupted"), "assistant_message_id": .string("assistant-id")])
        await fulfillment(of: [interrupted], timeout: 2)
        await controller.hangup()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.transcripts,video-call.audio.complete-turn-admission
    func testCallTurnFieldsUseOrdinaryMessageWithoutModelOverride() {
        let fields = NativeVoiceCallTurn(callID: "bound-call", turnID: "bound-turn").messageFields
        XCTAssertEqual(fields["voice_call_id"] as? String, "bound-call")
        XCTAssertEqual(fields["voice_turn_id"] as? String, "bound-turn")
        XCTAssertEqual(fields["auto_speak_response"] as? Bool, true)
        XCTAssertEqual(fields["assistant_speech_lazy_dispatch"] as? Bool, false)
        XCTAssertEqual(fields["voice_mode"] as? Bool, true)
        XCTAssertNil(fields["model"]); XCTAssertNil(fields["provider"])
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.intentional-interruption
    func testEarlyReasoningInterruptionRequiresExactCanonicalTaskBeforeAssistantIdentity() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let live = expectation(description: "Ready"), cancelled = expectation(description: "Exact reasoning task cancelled")
        let controller = makeController(transport: transport, audio: audio, interrupt: { _, messageID, taskID in
            XCTAssertNil(messageID); XCTAssertEqual(taskID, "active-task"); cancelled.fulfill()
        }, event: { event in if case .state(let state) = event, state.status == .live, !state.processing { live.fulfill() } })
        try await controller.start(scope: scope); try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        await controller.updateAssistantState(speaking: false, generating: true, messageID: nil, taskID: "active-task", text: "")
        try await transport.push(["type": .string("audio.interrupted"), "assistant_task_id": .string("stale-task")])
        try await transport.push(["type": .string("audio.interrupted"), "assistant_task_id": .string("active-task")])
        await fulfillment(of: [cancelled], timeout: 2)
        let frames = try await transport.frames()
        XCTAssertEqual(frames.last?["assistant_task_id"]?.string, "active-task")
        await controller.hangup()
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.audio.single-owner,video-call.lifecycle.recovery-and-billing
    func testTaggedSpeechCannotPlayAfterHangupOrInReplacementCallButManualReplayRemainsEligible() {
        XCTAssertTrue(NativeVoiceCallSpeechAdmission.permits(taggedCallID: "call-a", activeCallID: "call-a"))
        XCTAssertFalse(NativeVoiceCallSpeechAdmission.permits(taggedCallID: "call-a", activeCallID: nil))
        XCTAssertFalse(NativeVoiceCallSpeechAdmission.permits(taggedCallID: "call-a", activeCallID: "call-b"))
        XCTAssertTrue(NativeVoiceCallSpeechAdmission.permits(taggedCallID: nil, activeCallID: nil))
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.chat.transcripts,video-call.audio.intentional-interruption
    func testPureStopHeardBoundaryPersistsUntilAcceptedNextTurnWithoutClearingNewerInterrupt() {
        let heard = NativeVoiceCallHeardBoundary(assistantMessageID: "rich-assistant", completedSequences: [-1, 0, 2, 256],
            activeSequence: 3, activeOffsetMilliseconds: 725)
        var stage = NativeVoiceCallHeardBoundaryStage()
        stage.stage(heard)
        stage.stage(nil) // A pure stop or failed next send does not erase actual evidence.
        XCTAssertEqual(stage.pending, heard)
        let fields = NativeVoiceCallTurn(callID: "call", turnID: "later-user", heardBoundary: stage.pending).messageFields
        let boundary = fields["voice_heard_boundary"] as? [String: Any]
        XCTAssertEqual(boundary?["assistant_message_id"] as? String, "rich-assistant")
        XCTAssertEqual(boundary?["completed_sequences"] as? [Int], [0, 2])
        XCTAssertEqual(boundary?["active_sequence"] as? Int, 3)
        XCTAssertEqual(boundary?["active_offset_ms"] as? Int, 725)
        XCTAssertNil(fields["message_history"])
        let newer = NativeVoiceCallHeardBoundary(assistantMessageID: "newer-assistant", completedSequences: [],
            activeSequence: nil, activeOffsetMilliseconds: 12)
        stage.stage(newer); stage.accepted(heard)
        XCTAssertEqual(stage.pending, newer)
        stage.accepted(newer); XCTAssertNil(stage.pending)
        XCTAssertEqual(newer.activeOffsetMilliseconds, 0)
    }

    // contract-test: direct surface=gui.apple assertions=video-call.chat.activity-status
    func testCallClockCountsBeforeFirstActivityAndIgnoresAssistantPlayback() async throws {
        let transport = VoiceCallTransportFixture(), audio = VoiceCallAudioFixture()
        let time = VoiceCallTestClock(100)
        let live = expectation(description: "Ready")
        live.assertForOverFulfill = false
        let controller = makeController(transport: transport, audio: audio, now: { time.now }, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
        })
        try await controller.start(scope: scope); try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        time.set(103)
        var state = await controller.snapshot()
        XCTAssertEqual(state.activeSeconds, 3, "Unknown activity counts like web before the first report")
        XCTAssertFalse(state.activityDimmed)
        try await transport.push(["type": .string("billing_activity"), "call_id": .string("fixture-call"),
            "input_listening": .bool(false), "processing": .bool(false)])
        state = try await waitForSnapshot(controller) { $0.activityDimmed }
        time.set(110)
        await controller.updateAssistantState(speaking: true, messageID: "fixture-message", text: "Hello")
        time.set(115)
        state = await controller.snapshot()
        XCTAssertEqual(state.activeSeconds, 3, "Assistant playback alone does not advance the clock")
        XCTAssertTrue(state.activityDimmed, "Playback does not undim a server-confirmed idle call")
        try await transport.push(["type": .string("billing_activity"), "call_id": .string("fixture-call"),
            "input_listening": .bool(true), "processing": .bool(false)])
        state = try await waitForSnapshot(controller) { !$0.activityDimmed }
        time.set(117)
        state = await controller.snapshot()
        XCTAssertEqual(state.activeSeconds, 5)
        await controller.hangup()
    }

    private func waitForSnapshot(_ controller: NativeVoiceCallController,
                                 _ condition: (NativeVoiceCallSnapshot) -> Bool) async throws -> NativeVoiceCallSnapshot {
        for _ in 0..<100 {
            let state = await controller.snapshot()
            if condition(state) { return state }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("Snapshot condition not reached")
        return await controller.snapshot()
    }

    private func ready() -> NativeVoiceCallFrame {
        ["type": .string("ready"), "call_id": .string("fixture-call"),
         "provider": .string("mistral"), "model": .string("voxtral-mini-transcribe-realtime-3-0"), "mate_category": .string("general"),
         "mate_name": .string("Fixture"), "input_sample_rate": .number(16_000),
         "output_sample_rate": .number(24_000), "billing_basis": .string("speech_duration_and_chat_usage"),
         "speech_output_transport": .string(NativeVoiceCallWire.speechOutputTransport),
         "rates": .object(["stt_credits_per_started_minute": .number(10)])]
    }
    private func transcript(text: String, final: Bool) -> NativeVoiceCallTranscript {
        .init(callID: "fixture-call", messageID: "fixture-message", role: .assistant, text: text,
            final: final, interrupted: false, userMessageID: "fixture-user", createdAt: 100,
            modelName: "fixture-model", mateCategory: "general", mateName: "Fixture")
    }
    private func startLiveCall(transport: VoiceCallTransportFixture, audio: VoiceCallAudioFixture,
                               ended: XCTestExpectation? = nil) async throws -> NativeVoiceCallController {
        let live = expectation(description: "Ready")
        live.assertForOverFulfill = false
        let controller = makeController(transport: transport, audio: audio, event: { event in
            if case .state(let state) = event, state.status == .live { live.fulfill() }
            if case .state(let state) = event, state.status == .ended { ended?.fulfill() }
        })
        try await controller.start(scope: scope); try await transport.push(ready())
        await fulfillment(of: [live], timeout: 2)
        return controller
    }

    /// The real notification parsing on a private center; `audio` receives the
    /// terminal report exactly like the iOS call audio adapter forwards it.
    private func activateSessionLifecycle(session: VoiceCallAudioSessionFixture, center: NotificationCenter,
                                          recorder: VoiceCallSessionRecorder,
                                          audio: VoiceCallAudioFixture? = nil) throws -> NativeVoiceCallAudioSessionLifecycle {
        let lifecycle = NativeVoiceCallAudioSessionLifecycle(session: session, center: center, queue: nil)
        try lifecycle.activate(.init(resume: { recorder.resumes += 1 }, end: { error in
            recorder.ends.append(error)
            if let audio { Task { await audio.report(error) } }
        }, isRunning: { true }))
        return lifecycle
    }

    private func postInterruption(_ center: NotificationCenter, began: Bool, shouldResume: Bool = false) {
        var info: [AnyHashable: Any] = [AVAudioSessionInterruptionTypeKey:
            (began ? AVAudioSession.InterruptionType.began : .ended).rawValue]
        if !began, shouldResume { info[AVAudioSessionInterruptionOptionKey] = AVAudioSession.InterruptionOptions.shouldResume.rawValue }
        center.post(name: AVAudioSession.interruptionNotification, object: nil, userInfo: info)
    }

    private func makeController(transport: VoiceCallTransportFixture, audio: VoiceCallAudioFixture,
        persistence: VoiceCallPersistenceFixture = .init(),
        consent: @escaping @Sendable () async throws -> Void = {},
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        submit: @escaping @Sendable (NativeVoiceCallScope, NativeVoiceCallTranscript) async throws -> Void = { _, _ in },
        interrupt: @escaping @Sendable (NativeVoiceCallScope, String?, String?) async throws -> Void = { _, _, _ in },
        now: @escaping @Sendable () -> Date = { Date(timeIntervalSince1970: 100) },
        event: @escaping NativeVoiceCallController.Handler = { _ in }
    ) -> NativeVoiceCallController {
        NativeVoiceCallController(environment: .init(isCurrent: { _ in true }, ensureConsent: { _ in try await consent() },
            authentication: { _ in .init(apiBaseURL: URL(string: "https://api.example.invalid")!,
                webOrigin: "https://example.invalid", sessionID: "fixture-session", webSocketToken: "fixture-token", nativeHeaders: [:]) },
            context: { _ in try .init(messages: [], mateCategory: "general", canonicalRangeComplete: true) },
            submitTurn: submit, interruptAssistant: interrupt,
            now: now, sleep: sleep),
            audio: audio, persistence: persistence, transportFactory: { transport }, eventHandler: event)
    }
}

private actor VoiceCallTransportFixture: NativeVoiceCallTransport {
    private var pending: [String] = []
    private var waiter: CheckedContinuation<String, any Error>?
    private var closed = false
    private var sent: [String] = []
    private(set) var connections = 0
    func connect(_ request: URLRequest) { connections += 1 }
    func send(_ text: String) { sent.append(text) }
    func receive() async throws -> String {
        if !pending.isEmpty { return pending.removeFirst() }
        guard !closed else { throw NativeVoiceCallError.connectionLost }
        return try await withCheckedThrowingContinuation { waiter = $0 }
    }
    func close() {
        closed = true
        let waiter = waiter; self.waiter = nil
        waiter?.resume(throwing: NativeVoiceCallError.connectionLost)
    }
    func push(_ frame: NativeVoiceCallFrame) throws {
        let text = try NativeVoiceCallWire.encode(frame)
        if let waiter { self.waiter = nil; waiter.resume(returning: text) }
        else { pending.append(text) }
    }
    func fail() { close() }
    func frames() throws -> [NativeVoiceCallFrame] { try sent.map(NativeVoiceCallWire.decode) }
}

private actor VoiceCallAudioFixture: NativeVoiceCallAudio {
    private var input: (@Sendable (Data) async -> Void)?
    private var failure: (@Sendable (NativeVoiceCallError) async -> Void)?
    private(set) var reservations = 0
    private(set) var stops = 0
    private(set) var speechFrames = 0
    private var speechDelivered: XCTestExpectation?
    func reserve(scope: NativeVoiceCallScope) { reservations += 1 }
    func start(input: @escaping @Sendable (Data) async -> Void,
               failure: @escaping @Sendable (NativeVoiceCallError) async -> Void) { self.input = input; self.failure = failure }
    func report(_ error: NativeVoiceCallError) async { await failure?(error) }
    func setMicrophoneEnabled(_ enabled: Bool) {}
    func play(_ pcm16: Data, sampleRate: Int) {}
    func observeSpeech(_ event: XCTestExpectation) { speechDelivered = event }
    func receiveSpeechFrame(_ text: String) {
        speechFrames += 1
        speechDelivered?.fulfill()
    }
    func interruptPlayback() {}
    func stop() { stops += 1 }
    func emit(_ data: Data) async { await input?(data) }
}

@MainActor
private final class VoiceCallAudioSessionFixture: NativeVoiceCallAudioSessionControlling {
    private(set) var activations = 0
    private(set) var deactivations = 0
    var isInputAvailable = true
    var failActivation = false
    func activate() throws {
        if failActivation { throw NativeVoiceCallError.audioUnavailable }
        activations += 1
    }
    func deactivate() { deactivations += 1 }
}

@MainActor
private final class VoiceCallSessionRecorder {
    var resumes = 0
    var ends: [NativeVoiceCallError] = []
}

private actor VoiceCallPersistenceFixture: NativeVoiceCallPersistence {
    private(set) var typedIDs: [String] = []
    func stageTyped(scope: NativeVoiceCallScope, callID: String, messageID: String, text: String, createdAt: Int) { typedIDs.append(messageID) }
    func transcript(scope: NativeVoiceCallScope, value: NativeVoiceCallTranscript) {}
    func lifecycle(scope: NativeVoiceCallScope, callID: String, started: Bool, createdAt: Int, activeSeconds: TimeInterval) {}
    func compression(scope: NativeVoiceCallScope, callID: String, frame: NativeVoiceCallFrame) throws -> NativeVoiceCallFrame {
        throw NativeVoiceCallError.persistenceFailed
    }
}

private actor VoiceCallOutboxStorageFixture: NativeVoiceCallOutboxStorage {
    private(set) var rows: [NativeVoiceCallStoredRow] = []
    func load(scope: NativeVoiceCallScope) -> [NativeVoiceCallStoredRow] { rows }
    func save(_ rows: [NativeVoiceCallStoredRow], scope: NativeVoiceCallScope) { self.rows = rows }
}

private actor VoiceCallDeadlineFixture {
    private var waiter: CheckedContinuation<Void, Never>?
    private var released = false
    func wait() async {
        if released { return }
        await withCheckedContinuation { waiter = $0 }
    }
    func release() { released = true; waiter?.resume(); waiter = nil }
}

private actor VoiceCallSubmittedFixture {
    private(set) var values: [NativeVoiceCallTranscript] = []
    func append(_ value: NativeVoiceCallTranscript) { values.append(value) }
}

/// Settable wall clock for the core call-clock tests.
private final class VoiceCallTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var seconds: TimeInterval
    init(_ seconds: TimeInterval) { self.seconds = seconds }
    var now: Date { lock.lock(); defer { lock.unlock() }; return Date(timeIntervalSince1970: seconds) }
    func set(_ value: TimeInterval) { lock.lock(); seconds = value; lock.unlock() }
}

/// The call media stage runs real EmbedRecords through the core policy; only the encrypted fetch is faked.
@MainActor
final class NativeVoiceCallMediaStageTests: XCTestCase {
    private func record(_ id: String, raw: [String: Any]) -> EmbedRecord {
        EmbedRecord(id: id, type: "app:images:generate", status: .finished,
                    data: .raw(raw.mapValues(AnyCodable.init)), parentEmbedId: nil,
                    appId: "images", skillId: "generate", embedIds: nil, createdAt: nil)
    }
    private func child(_ id: String, status: String = "finished") -> EmbedRecord {
        record(id, raw: ["type": "generated_image", "app_id": "images", "skill_id": "generate", "status": status,
                         "s3_base_url": "https://example.org/media", "aes_key": "00", "aes_nonce": "00",
                         "files": ["original": ["s3_key": "fixture/\(id).png"]]])
    }
    private func group(_ id: String, _ children: [String]) -> EmbedRecord {
        record(id, raw: ["app_id": "images", "skill_id": "generate", "status": "finished", "embed_ids": children])
    }
    private func pixel() -> CGImage {
        let context = CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        return context.makeImage()!
    }
    private func settle(_ model: NativeVoiceCallMediaModel, until: () -> Bool) async {
        for _ in 0..<100 where !until() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    // contract-test: supporting surface=gui.apple assertions=video-call.video.generated-media-stage
    func testFinishedGenerationExpandsStageAndNewResultReplacesTheShownOne() async {
        let fetched = MediaFetchRecorder()
        let image = pixel()
        let model = NativeVoiceCallMediaModel(loader: { media, _ in
            fetched.ids.append(media.embedID)
            return .init(id: media.embedID, kind: .image, image: image, videoURL: nil)
        })
        var expansions = 0
        model.expand = { expansions += 1 }
        var embeds = ["gen-1": group("gen-1", ["img-1", "img-2"]),
                      "img-1": child("img-1"), "img-2": child("img-2", status: "processing")]
        model.update(candidates: ["gen-1"], embeds: embeds)
        await settle(model) { model.displayed != nil }
        XCTAssertEqual(model.items.map(\.id), ["img-1"], "Only finished outputs reach the stage")
        XCTAssertEqual(model.displayed?.id, "img-1")
        XCTAssertEqual(expansions, 1, "A completed result expands the call stage")

        // The second output finishes: it is fresh, so it becomes the displayed one; img-1 is not fetched again.
        embeds["img-2"] = child("img-2")
        model.update(candidates: ["gen-1"], embeds: embeds)
        await settle(model) { model.items.count == 2 }
        XCTAssertEqual(model.items.map(\.id), ["img-1", "img-2"])
        XCTAssertEqual(model.displayed?.id, "img-2")
        XCTAssertEqual(fetched.ids, ["img-1", "img-2"])

        model.select(0)
        XCTAssertEqual(model.displayed?.id, "img-1", "Previous/next paging selects other outputs")
        model.showCamera()
        XCTAssertNil(model.displayed, "Returning to the camera hides the generated result")

        // Re-reporting the same results does not re-open the stage over the camera.
        model.update(candidates: ["gen-1"], embeds: embeds)
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertNil(model.displayed)
        XCTAssertEqual(expansions, 3)

        model.reset()
        XCTAssertTrue(model.items.isEmpty)
        XCTAssertNil(model.displayed)
    }
}

@MainActor private final class MediaFetchRecorder { var ids: [String] = [] }
