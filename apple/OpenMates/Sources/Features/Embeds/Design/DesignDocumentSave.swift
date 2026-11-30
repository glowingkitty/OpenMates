// DesignDocumentSave — saves a design as the next client-side encrypted revision through the Rust core
// (`commitEmbedEdit`). The core encrypts, versions and sends; this shell never sends plaintext itself.
// Each save names its base version; the core refuses it with `VersionConflict` when the head moved.
//
// ─── Web source ─────────────────────────────────────────────────────
// TS:      frontend/packages/ui/src/components/embeds/design/editor/designSave.ts
//          frontend/packages/ui/src/services/rustCore/embeds/embedEditSession.ts
// Tokens:  none (bridge)
// ────────────────────────────────────────────────────────────────────
// Specification: specifications/features/design-editor-edit/specification.yml
// Assertions: design-editor.edit.revision
// Specification: specifications/features/design-editor/specification.yml
// Assertions: design-editor.view.client-side-encrypted

import Foundation

enum DesignSaveError: Error, Equatable {
    case unavailable
    case invalid
}

@MainActor
enum DesignDocumentSave {
    /// The record's head version (`version_number`, else `current_source_version`, else 1).
    static func headVersion(_ recordVersion: Int?, data: [String: AnyCodable]?) -> Int64 {
        if let recordVersion { return Int64(recordVersion) }
        for key in ["version_number", "current_source_version"] {
            if let value = data?[key]?.value as? Int { return Int64(value) }
        }
        return 1
    }

    /// Commits `document` as the revision after `baseVersion`; returns the new head version.
    static func save(_ document: DesignDocument, embedId: String, place: EmbedEditPlace,
                     baseVersion: Int64) async throws -> Int64 {
        guard case .available(let scope) = place.availability else { throw DesignSaveError.unavailable }
        guard DesignDocumentValidation.isValid(document) else { throw DesignSaveError.invalid }
        let content = try document.serialized()
        #if DEBUG
        // `--ui-test-code-edit-versions` commits to the in-memory preview client, never the server.
        if DevPreviewEmbedVersions.enabled {
            return try await DevPreviewEmbedVersions.shared.commitEdit(embedId: embedId, scope: scope,
                                                                       baseVersion: baseVersion, content: content).version
        }
        #endif
        guard let session = CoreSession.shared else { throw DesignSaveError.unavailable }
        let operationId = UUID().uuidString
        let outcome = try await session.perform { core, cancellation in
            try await core.commitEmbedEdit(embedId: embedId, scope: scope, content: content, textPreview: nil,
                                           operationId: operationId, baseVersion: baseVersion, cancellation: cancellation)
        }
        NotificationCenter.default.post(name: .embedVersionHeadChanged, object: nil, userInfo: ["embedId": embedId])
        return outcome.version
    }
}

/// Local checks before a save; the core validates the scene again (`design_scene.rs`).
enum DesignDocumentValidation {
    static func isValid(_ document: DesignDocument) -> Bool {
        guard !document.pages.isEmpty, document.pages.count <= DesignDocument.pageCap else { return false }
        return document.pages.allSatisfy { page in
            page.width > 0 && page.height > 0 && page.layers.count <= DesignDocument.layerCap
                && page.layers.allSatisfy { $0.width >= DesignDocument.minLayerSize && $0.height >= DesignDocument.minLayerSize }
        }
    }
}
