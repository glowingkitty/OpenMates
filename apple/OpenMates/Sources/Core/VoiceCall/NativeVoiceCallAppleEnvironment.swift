// Web source: frontend/packages/ui/src/services/voiceCallPrivacy.ts, voiceCall.ts
// Specification: specifications/features/video-call/specification.yml
// Assertions: video-call.privacy.first-call-warning, video-call.chat.fixed-binding,
// video-call.provider.boundary, video-call.privacy

#if !os(watchOS)
import Foundation

/// Uses the existing authenticated Apple APIClient and token refresh. The UI
/// injects one explicit disclosure decision; returning false aborts before audio.
@MainActor
enum NativeVoiceCallAppleEnvironment {
    static func make(authManager: AuthManager, profile: ServerProfile,
        consentDecision: @escaping @MainActor @Sendable () async -> Bool,
        context: @escaping @Sendable (NativeVoiceCallScope) async throws -> NativeVoiceCallContext
    ) -> NativeVoiceCallEnvironment {
        let current: @Sendable (NativeVoiceCallScope) async -> Bool = { @MainActor [weak authManager] scope in
            guard let authManager else { return false }
            return authManager.currentUser?.id == scope.accountID && scope.profileID == profile.id &&
                OfflineStore.shared.scopeGeneration == scope.workspaceGeneration &&
                ServerProfile.current() == profile && authManager.state == .authenticated
        }
        return NativeVoiceCallEnvironment(isCurrent: current, ensureConsent: { scope in
            guard await current(scope) else { throw NativeVoiceCallError.scopeChanged }
            let data: Data
            do {
                data = try await APIClient.shared.request(.get, path: NativeVoiceCallConsentAcknowledgment.path,
                    serverProfile: profile, expectedAccountID: scope.accountID,
                    expectedScope: scope.workspaceGeneration)
            } catch { throw NativeVoiceCallError.consentUnavailable }
            guard await current(scope) else { throw NativeVoiceCallError.scopeChanged }
            if try NativeVoiceCallConsentAcknowledgment.read(data).acknowledged { return }
            guard await consentDecision() else { throw NativeVoiceCallError.consentRequired }
            guard await current(scope) else { throw NativeVoiceCallError.scopeChanged }
            let response: Data
            do {
                response = try await APIClient.shared.request(.post, path: NativeVoiceCallConsentAcknowledgment.path,
                    serverProfile: profile, body: NativeVoiceCallConsentAcknowledgment.Submission(), expectedAccountID: scope.accountID,
                    expectedScope: scope.workspaceGeneration)
            } catch { throw NativeVoiceCallError.consentUnavailable }
            guard await current(scope) else { throw NativeVoiceCallError.scopeChanged }
            guard try NativeVoiceCallConsentAcknowledgment.read(response).acknowledged
            else { throw NativeVoiceCallError.consentUnavailable }
        }, authentication: { @MainActor [weak authManager] scope in
            guard let authManager, await current(scope) else { throw NativeVoiceCallError.scopeChanged }
            let grant: LegacySocketGrantRecord
            do {
                grant = try await authManager.socketGrant(
                    needsRefresh: { AudioRealtimeTranscriptionClient.tokenNeedsRefresh($0) })
            } catch { throw NativeVoiceCallError.callUnavailable }
            guard await current(scope), authManager.sessionValidationState == .onlineAuthenticated,
                  let token = grant.wsToken,
                  !AudioRealtimeTranscriptionClient.tokenNeedsRefresh(token)
            else { throw NativeVoiceCallError.callUnavailable }
            return NativeVoiceCallAuthentication(apiBaseURL: profile.apiBaseURL,
                webOrigin: profile.webBaseURL.absoluteString, sessionID: grant.sessionId,
                webSocketToken: token, nativeHeaders: APIClient.nativeClientHeaders)
        }, context: context)
    }
}

#endif
