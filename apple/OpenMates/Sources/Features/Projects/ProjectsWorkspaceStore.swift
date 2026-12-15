// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.projects.nested-readable, chat-navigation.activity.global-running, chat-navigation.projects.organize
// Specification: specifications/features/apple-offline-workspaces/specification.yml
// Assertions: apple-workspaces.offline-complete, apple-workspaces.local-first, apple-workspaces.isolation, apple-workspaces.maintenance
// Web source: frontend/packages/ui/src/services/projectReadme.ts, projectService.ts
// Specification: specifications/features/projects/specification.yml
// Assertions: projects.access.explicit-context, projects.files.search-scoped, projects.files.connected-embed-previews, projects.surface.semantic-parity
// Specification: specifications/architecture/storage-lifecycle/specification.yml
// Assertions: storage.versions.metadata-and-payload, storage.versions.bounded-reconstruction, storage.cold.shared-team-authorized
import CryptoKit
import Combine
import Foundation

enum ProjectWorkspaceSearchEntry: Identifiable {
    case folder(ProjectWorkspaceFolder)
    case item(ProjectWorkspaceItem)
    case virtualFolder(path: String, name: String)
    case remote(sourceID: String, entry: ProjectRemoteEntry)

    var id: String {
        switch self {
        case .folder(let folder): "folder:\(folder.id)"
        case .item(let item): "item:\(item.id)"
        case .virtualFolder(let path, _): "virtual:\(path)"
        case .remote(let sourceID, let entry): "remote:\(sourceID):\(entry.path)"
        }
    }

    var name: String {
        switch self {
        case .folder(let folder): folder.name
        case .item(let item): item.name
        case .virtualFolder(_, let name): name
        case .remote(_, let entry): entry.name
        }
    }
}

/// Presentation identity follows private document/key/authority changes, never
/// ordinary image cache writes or unrelated store operation generations.
struct ProjectReadmePresentationIdentity: Hashable {
    let document: ProjectWorkspaceReadme
    let projectID: String?
    let projectKeyDigest: String
    let projectTeamID: String?
    let accountID: String?
    let scope: UUID
    let server: String
    let selectedTeamID: String?
    let activeTeamID: String?
    let teamEpoch: UInt64
    let sourceSessionID: String?
    let sourceKeyEpoch: Int?
}

@MainActor
final class ProjectsWorkspaceStore: ObservableObject {
    enum ReadmeState {
        case loading
        case ready(ProjectWorkspaceReadme)
        case empty
        case unavailable
        case failed
    }

    @Published private(set) var chatNavigationProjects: [ChatSidebarProject] = []
    @Published private(set) var isOrganizingChats = false
    @Published private(set) var chatOrganizationErrorMessage: String?
    @Published private(set) var projects: [ProjectWorkspaceProject] = [] {
        didSet { ProjectFocusNames.shared.update(projects) }
    }
    @Published private(set) var selectedProjectID: String?
    @Published private(set) var folders: [ProjectWorkspaceFolder] = []
    @Published private(set) var items: [ProjectWorkspaceItem] = []
    @Published private(set) var sources: [ProjectWorkspaceSource] = []
    @Published private(set) var settings: ProjectWorkspaceSettings?
    @Published private(set) var readme: ReadmeState = .loading
    #if DEBUG
    @Published private(set) var readOnlyReadmeCategory = "pending"
    @Published private(set) var readOnlyFilesCategory = "pending"

    static func readOnlyErrorCategory(_ error: Error) -> String {
        if error is DecodingError { return "decoding" }
        if error is CryptoKitError { return "crypto" }
        if let error = error as? ProjectsWorkspaceError {
            switch error {
            case .accountChanged: return "account_changed"
            case .missingMasterKey: return "master_key_unavailable"
            case .missingProjectKey: return "project_key_unavailable"
            case .invalidResponse: return "invalid_response"
            case .invalidContext: return "invalid_context"
            case .unsupportedSource: return "unsupported_source"
            case .sourceOffline: return "source_offline"
            case .sourceTimedOut: return "source_timeout"
            }
        }
        if case APIError.httpError(let status, let message) = error {
            let allowed = ["source_offline", "source_capability_denied", "key_epoch_mismatch",
                "source_session_changed", "request_not_found", "request_scope_mismatch", "source_queue_full"]
            return "http_\(status)_\(allowed.contains(message) ? message : "other")"
        }
        if error is CancellationError { return "cancelled" }
        if error is ProjectRemoteResultError { return "remote_operation_failed" }
        return "other"
    }
    #endif
    @Published private(set) var remoteMetadataOnly = false
    @Published private(set) var activeRemoteSourceID: String?
    @Published private(set) var remotePath = "."
    @Published private(set) var remoteEntries: [ProjectRemoteEntry] = []
    @Published private(set) var remotePagination = ProjectRemotePagination()
    @Published private(set) var remoteText: ProjectRemoteText?
    @Published private(set) var remoteEmbed: EmbedRecord?
    @Published private(set) var remoteImage: ProjectRemoteFileImage?
    @Published private(set) var remoteSVG: StaticSVGImageSource?
    @Published private(set) var remoteFilePreviews: [String: EmbedRecord] = [:]
    @Published private(set) var remoteDownloadURL: URL?
    @Published private(set) var remoteDownloadProgress: (Int, Int)?
    @Published private(set) var remoteError: String?
    @Published private(set) var isLoadingRemote = false
    @Published private(set) var sourceRootPreviews: [String: [ProjectRemoteEntry]] = [:]
    @Published private(set) var itemEmbedPreviews: [String: EmbedRecord] = [:]
    @Published private(set) var searchResults: [ProjectWorkspaceSearchEntry] = []
    @Published private(set) var searchActive = false
    @Published private(set) var isSearching = false
    @Published private(set) var searchOmitted = 0
    @Published private(set) var searchError: String?
    @Published private(set) var isLoading = false
    @Published private(set) var isLoadingDetail = false
    @Published private(set) var isSaving = false
    @Published private(set) var errorMessage: String?

    private let service: any ProjectsWorkspaceServing
    private let remoteClient: ProjectRemoteSourceClient
    private let listSourceRoot: @MainActor (ProjectWorkspaceProject, ProjectWorkspaceSource, ProjectsWorkspaceFence) async throws -> ProjectRemoteDirectory
    private let uploadService: ProjectUploadService
    private let projectFiles: any ProjectFileCreating
    private let validateFence: @MainActor (ProjectsWorkspaceFence) async throws -> Void
    private var accountID: String?
    private var teamID: String?
    private var generation = UUID()
    private var searchGeneration = UUID()
    private var remoteGeneration = UUID()
    private var downloadGeneration = UUID()
    private var sourceGeneration = UUID()
    private var sourceRefreshRequest: UUID?
    private var loadingEmbedPreviewIDs: [String: UUID] = [:]
    #if DEBUG
    private var previewVariant: String?
    /// Account-free fixture transport; nil always uses the encrypted source client.
    var debugBeforeRemoteRead: (@MainActor () async -> Void)?
    var debugOriginalDownload: (@MainActor (String, @escaping (Int, Int) -> Void) async throws -> URL)?
    #endif

    init(service: any ProjectsWorkspaceServing = ProjectsWorkspaceService(),
         remoteClient: ProjectRemoteSourceClient = ProjectRemoteSourceClient(),
         uploadService: ProjectUploadService = ProjectUploadService(),
         projectFiles: any ProjectFileCreating = CoreProjectFiles(),
         listSourceRoot: (@MainActor (ProjectWorkspaceProject, ProjectWorkspaceSource, ProjectsWorkspaceFence) async throws -> ProjectRemoteDirectory)? = nil,
         validateFence: @escaping @MainActor (ProjectsWorkspaceFence) async throws -> Void = { try await $0.check() }) {
        self.service = service
        self.remoteClient = remoteClient
        self.listSourceRoot = listSourceRoot ?? { project, source, fence in
            try await remoteClient.list(project: project, source: source, path: ".", maxEntries: 12, fence: fence)
        }
        self.uploadService = uploadService
        self.projectFiles = projectFiles
        self.validateFence = validateFence
    }

    var selectedProject: ProjectWorkspaceProject? {
        projects.first { $0.id == selectedProjectID }
    }

    var loadedAccountID: String? { accountID }

    func load(accountId: String) async {
        await load(accountId: accountId, teamId: nil)
    }

    func load(accountId: String, teamId: String?) async {
        if accountID != accountId || teamID != teamId {
            reset(accountId: accountId)
            teamID = teamId
        }
        guard !isLoading else { return }
        let requestGeneration = generation
        isLoading = true
        errorMessage = nil
        var hasCachedList = false
        if let cached = try? await service.cachedProjects(accountID: accountId, teamID: teamId),
           requestGeneration == generation, accountID == accountId {
            projects = cached.sorted { $0.updatedAt > $1.updatedAt }
            hasCachedList = true
        }
        do {
            let values = try await service.listProjects(accountID: accountId, teamID: teamId)
            guard requestGeneration == generation, accountID == accountId else { return }
            projects = values.sorted { $0.updatedAt > $1.updatedAt }
            if let selectedProjectID, !projects.contains(where: { $0.id == selectedProjectID }) {
                self.selectedProjectID = nil
                clearDetail()
            }
        } catch {
            guard requestGeneration == generation else { return }
            if !NativeWorkspaceReadFailure.isCancellation(error),
               !(hasCachedList && NativeWorkspaceReadFailure.isTransient(error)) {
                errorMessage = AppStrings.projectError(error)
            }
        }
        if requestGeneration == generation { isLoading = false }
    }

    /// Explicit Controls action validates current authorization independently of a cached or in-flight workspace load.
    func refreshForControl(projectID: String, accountID: String, teamID: String?) async -> Bool {
        if self.accountID != accountID || self.teamID != teamID {
            reset(accountId: accountID); self.teamID = teamID
        }
        let request = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        do {
            try await validateFence(fence)
            let values = try await service.listProjects(accountID: accountID, teamID: teamID)
            try await validateFence(fence)
            guard !Task.isCancelled, generation == request, self.accountID == accountID, self.teamID == teamID else { return false }
            projects = values.sorted { $0.updatedAt > $1.updatedAt }
            return values.contains { $0.id == projectID && $0.teamId == teamID }
        } catch { return false }
    }

    func reset(accountId: String?) {
        generation = UUID()
        cancelSearch()
        #if DEBUG
        previewVariant = nil
        debugOriginalDownload = nil
        #endif
        accountID = accountId
        teamID = nil
        projects = []
        chatNavigationProjects = []
        isOrganizingChats = false
        chatOrganizationErrorMessage = nil
        selectedProjectID = nil
        clearDetail()
        clearRemoteDownload()
        isLoading = false
        isSaving = false
        errorMessage = nil
    }

    func selectProject(_ id: String?) async {
        cancelSearch()
        #if DEBUG
        if let previewVariant {
            generation = UUID()
            selectedProjectID = id
            if id == nil { clearDetail() }
            else { installPreviewDetail(variant: previewVariant) }
            return
        }
        #endif
        generation = UUID()
        selectedProjectID = id
        clearDetail()
        guard id != nil else { return }
        await reloadSelected()
    }

    func reloadSelected() async {
        #if DEBUG
        if let previewVariant {
            installPreviewDetail(variant: previewVariant)
            return
        }
        #endif
        guard let project = selectedProject, let accountID else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isLoadingDetail = true
        readme = .loading
        sourceGeneration = UUID()
        let sourceRequest = sourceGeneration
        errorMessage = nil
        var hasCachedContents = false
        var hasCachedSettings = false
        if let cachedContents = try? await service.cachedContents(project: project, fence: fence),
           !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration, selectedProjectID == project.id,
           (try? await validateFence(fence)) != nil {
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            folders = cachedContents.folders
            items = cachedContents.items
            sources = cachedContents.sources
            hasCachedContents = true
            isLoadingDetail = false
            await restoreCachedReadme(project: project, contents: cachedContents, fence: fence,
                                     generation: requestGeneration, sourceGeneration: sourceRequest)
            await restoreCachedSourceRoots(project: project, sources: cachedContents.sources, fence: fence,
                generation: requestGeneration, sourceGeneration: sourceRequest)
        }
        if let cachedSettings = try? await service.cachedSettings(project: project, fence: fence),
           !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration, selectedProjectID == project.id,
           (try? await validateFence(fence)) != nil {
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            self.settings = cachedSettings
            hasCachedSettings = true
        }
        guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
              selectedProjectID == project.id else { return }
        // These reads have independent cache and publication authority. A settings
        // failure must not discard fresh connected-source sessions from contents.
        async let contentsRequest = service.contents(project: project, fence: fence)
        async let settingsRequest = service.settings(project: project, fence: fence)
        do {
            let contents = try await contentsRequest
            try Task.checkCancellation()
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            try await validateFence(fence)
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            folders = contents.folders
            items = contents.items
            itemEmbedPreviews = [:]
            loadingEmbedPreviewIDs = [:]
            sources = contents.sources
            // README discovery may wait for a remote host. Its independent
            // overview state must not hold Files or Tasks behind that read.
            isLoadingDetail = false
            // Revalidate the README against fresh metadata before keeping any
            // cached bytes; an old source epoch or deleted stored file cannot match.
            readme = .loading
            await restoreCachedReadme(project: project, contents: contents, fence: fence,
                                     generation: requestGeneration, sourceGeneration: sourceRequest)
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            Task { [weak self] in
                guard let self else { return }
                let loadedReadme = await self.loadReadme(project: project, contents: contents, fence: fence)
                guard requestGeneration == self.generation, sourceRequest == self.sourceGeneration,
                      self.selectedProjectID == project.id else { return }
                guard (try? await self.validateFence(fence)) != nil,
                      requestGeneration == self.generation, sourceRequest == self.sourceGeneration,
                      self.selectedProjectID == project.id else { return }
                await self.applyReadmeRefresh(loadedReadme, project: project, contents: contents, fence: fence,
                    generation: requestGeneration, sourceGeneration: sourceRequest)
            }
            Task { [weak self] in
                await self?.prefetchSourceRoots(project: project, sources: contents.sources,
                    fence: fence, generation: requestGeneration, sourceGeneration: sourceRequest)
            }
        } catch {
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            guard (try? await validateFence(fence)) != nil,
                  requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            if !Task.isCancelled, !NativeWorkspaceReadFailure.isCancellation(error),
               !(hasCachedContents && NativeWorkspaceReadFailure.isTransient(error)) {
                errorMessage = AppStrings.projectError(error)
            }
            #if DEBUG
            readOnlyReadmeCategory = Self.readOnlyErrorCategory(error)
            #endif
            if case .ready = readme {
                // Keep the compatible encrypted overview while reporting real refresh errors above.
            } else if !Task.isCancelled, !NativeWorkspaceReadFailure.isCancellation(error) { readme = .failed }
        }
        do {
            let settings = try await settingsRequest
            try Task.checkCancellation()
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            try await validateFence(fence)
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            self.settings = settings
        } catch {
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            guard (try? await validateFence(fence)) != nil,
                  requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            if !Task.isCancelled, !NativeWorkspaceReadFailure.isCancellation(error),
               !(hasCachedSettings && NativeWorkspaceReadFailure.isTransient(error)) {
                errorMessage = AppStrings.projectError(error)
            }
        }
        if requestGeneration == generation, sourceRequest == sourceGeneration,
           selectedProjectID == project.id { isLoadingDetail = false }
    }

    private func applyReadmeRefresh(_ loaded: ReadmeState, project: ProjectWorkspaceProject,
                                     contents: ProjectWorkspaceContents, fence: ProjectsWorkspaceFence,
                                     generation request: UUID, sourceGeneration sourceRequest: UUID) async {
        guard !Task.isCancelled, request == generation, sourceRequest == sourceGeneration,
              selectedProjectID == project.id, (try? await validateFence(fence)) != nil else { return }
        guard request == generation, sourceRequest == sourceGeneration else { return }
        switch loaded {
        case .ready(let document):
            try? await service.retainReadme(document, project: project, contents: contents, fence: fence)
        case .empty:
            // Only a successful complete source check may erase retained bytes.
            try? await service.clearReadme(project: project, fence: fence)
        default: break
        }
        guard !Task.isCancelled, request == generation, sourceRequest == sourceGeneration,
              (try? await validateFence(fence)) != nil else { return }
        guard request == generation, sourceRequest == sourceGeneration else { return }
        if case .ready = readme {
            switch loaded {
            case .unavailable, .loading: return
            case .failed:
                errorMessage = AppStrings.projectError(ProjectsWorkspaceError.invalidResponse)
                NativeDiagnostics.warning("readme_refresh_failed", category: "projects")
                return
            default: break
            }
        }
        readme = loaded
    }

    private func restoreCachedReadme(project: ProjectWorkspaceProject, contents: ProjectWorkspaceContents,
                                     fence: ProjectsWorkspaceFence, generation request: UUID,
                                     sourceGeneration sourceRequest: UUID) async {
        guard let retained = try? await service.cachedReadme(project: project, contents: contents, fence: fence),
              request == generation, sourceRequest == sourceGeneration, selectedProjectID == project.id,
              (try? await validateFence(fence)) != nil else { return }
        guard request == generation, sourceRequest == sourceGeneration, selectedProjectID == project.id else { return }
        let document = retained.document
        readme = .ready(document)
    }

    /// Web refreshes source presence every 15 seconds. A retained workspace
    /// must recover when its encrypted source host reconnects, and discard
    /// previews from a disconnected or replaced source session.
    func refreshSourceStatus() async {
        guard !isLoadingDetail, sourceRefreshRequest == nil,
              let project = selectedProject, let accountID else { return }
        let request = UUID()
        sourceRefreshRequest = request
        defer { if sourceRefreshRequest == request { sourceRefreshRequest = nil } }
        let requestGeneration = generation
        let previousSourceGeneration = sourceGeneration
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        do {
            let refreshed = try await service.listSources(project: project, fence: fence)
            try Task.checkCancellation()
            try await validateFence(fence)
            guard requestGeneration == generation, previousSourceGeneration == sourceGeneration,
                  selectedProjectID == project.id,
                  sources != refreshed else { return }
            sourceGeneration = UUID()
            let sourceRequest = sourceGeneration
            let changedIDs = Set(sources.filter { old in
                !refreshed.contains(old)
            }.map(\.id))
            sourceRootPreviews = sourceRootPreviews.filter { !changedIDs.contains($0.key) }
            if let activeRemoteSourceID, changedIDs.contains(activeRemoteSourceID) {
                closeRemoteSource()
            }
            cancelSearch()
            sources = refreshed
            await restoreCachedSourceRoots(project: project, sources: refreshed, fence: fence,
                generation: requestGeneration, sourceGeneration: sourceRequest)
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            let contents = ProjectWorkspaceContents(folders: folders, items: items, sources: refreshed)
            readme = .loading
            await restoreCachedReadme(project: project, contents: contents, fence: fence,
                                     generation: requestGeneration, sourceGeneration: sourceRequest)
            Task { [weak self] in
                guard let self else { return }
                let loaded = await self.loadReadme(project: project, contents: contents, fence: fence)
                guard (try? await self.validateFence(fence)) != nil,
                      requestGeneration == self.generation, sourceRequest == self.sourceGeneration,
                      self.selectedProjectID == project.id else { return }
                await self.applyReadmeRefresh(loaded, project: project, contents: contents, fence: fence,
                    generation: requestGeneration, sourceGeneration: sourceRequest)
            }
            Task { [weak self] in
                await self?.prefetchSourceRoots(project: project, sources: refreshed, fence: fence,
                    generation: requestGeneration, sourceGeneration: sourceRequest)
            }
        } catch {
            // A transient status failure preserves the last confirmed source
            // state. It cannot establish that the source device is offline.
        }
    }

    func cancelSearch() {
        searchGeneration = UUID()
        searchResults = []
        searchActive = false
        isSearching = false
        searchOmitted = 0
        searchError = nil
    }

    func searchFiles(_ query: String, prioritySourceID: String?, priorityPath: String?) async {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        cancelSearch()
        guard !needle.isEmpty, needle.utf8.count <= 200,
              let project = selectedProject else { return }
        let requestGeneration = generation
        let searchRequest = searchGeneration
        searchActive = true
        isSearching = true
        var found: [String: ProjectWorkspaceSearchEntry] = [:]
        for folder in folders where folder.name.localizedCaseInsensitiveContains(needle) {
            let entry = ProjectWorkspaceSearchEntry.folder(folder)
            found[entry.id] = entry
        }
        for item in items {
            if item.name.localizedCaseInsensitiveContains(needle) {
                let entry = ProjectWorkspaceSearchEntry.item(item)
                found[entry.id] = entry
            }
            guard item.metadata["source"] == "hosted_project_file",
                  let path = item.filePath else { continue }
            let parts = path.split(separator: "/").map(String.init)
            guard parts.count > 1, parts.count <= 64 else { continue }
            for end in 1..<parts.count where parts[end - 1].localizedCaseInsensitiveContains(needle) {
                let entry = ProjectWorkspaceSearchEntry.virtualFolder(
                    path: parts.prefix(end).joined(separator: "/"), name: parts[end - 1])
                found[entry.id] = entry
            }
        }
        searchResults = found.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        #if DEBUG
        if let previewVariant {
            let entries = ProjectsWorkspacePreviewFixture.state(for: previewVariant).remoteEntries
            for source in sources where source.status == "connected" {
                for entry in entries where entry.name.localizedCaseInsensitiveContains(needle) {
                    let result = ProjectWorkspaceSearchEntry.remote(sourceID: source.id, entry: entry)
                    found[result.id] = result
                }
            }
            searchResults = found.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            isSearching = false
            return
        }
        #endif
        guard let accountID else { isSearching = false; return }
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        for source in sources where source.status == "connected" {
            guard searchRequest == searchGeneration,
                  requestGeneration == generation, selectedProjectID == project.id,
                  !Task.isCancelled else { return }
            do {
                let result = try await remoteClient.searchFiles(project: project, source: source,
                    query: needle, priorityPath: source.id == prioritySourceID ? priorityPath : nil,
                    fence: fence)
                guard searchRequest == searchGeneration,
                      requestGeneration == generation, selectedProjectID == project.id,
                      !Task.isCancelled else { return }
                try await validateFence(fence)
                guard searchRequest == searchGeneration,
                      requestGeneration == generation, selectedProjectID == project.id,
                      !Task.isCancelled else { return }
                searchOmitted += result.omitted
                for match in result.matches {
                    let entry = ProjectWorkspaceSearchEntry.remote(sourceID: source.id, entry: match)
                    found[entry.id] = entry
                }
                searchResults = found.values.sorted {
                    $0.name.localizedStandardCompare($1.name) == .orderedAscending
                }
            } catch {
                guard searchRequest == searchGeneration,
                      requestGeneration == generation, selectedProjectID == project.id else { return }
                guard (try? await fence.check()) != nil else { cancelSearch(); return }
                guard searchRequest == searchGeneration,
                      requestGeneration == generation, selectedProjectID == project.id else { return }
                searchError = AppStrings.projectSearchPartialFailure
            }
        }
        if searchRequest == searchGeneration { isSearching = false }
    }

    /// Independent of selection: opening a folder in the chat rail never changes the Project workspace.
    func refreshChatNavigation(accountID: String, teamID: String?) async {
        if self.accountID != accountID || self.teamID != teamID {
            reset(accountId: accountID); self.teamID = teamID
        }
        let request = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        do {
            try await validateFence(fence)
            let projects = try await service.listProjects(accountID: accountID, teamID: teamID)
            var result: [ChatSidebarProject] = []
            var failedProjectCount = 0
            for project in projects {
                guard generation == request, !Task.isCancelled else { return }
                do {
                    let contents = try await service.chatNavigationContents(project: project, fence: fence)
                    try await validateFence(fence)
                    guard generation == request else { return }
                    result.append(.init(project: project, contents: contents))
                } catch {
                    // Cancellation or an account/team change must never publish
                    // a partial response into the next workspace.
                    try Task.checkCancellation()
                    try await validateFence(fence)
                    guard generation == request else { return }
                    failedProjectCount += 1
                    if let previous = chatNavigationProjects.first(where: { $0.id == project.id }) {
                        result.append(.init(project: project, contents: previous.contents))
                    }
                }
            }
            if failedProjectCount > 0 {
                NativeDiagnostics.warning("Chat navigation membership unavailable for \(failedProjectCount) projects", category: "projects.navigation")
            }
            guard generation == request else { return }
            self.projects = projects.sorted { $0.updatedAt > $1.updatedAt }
            chatNavigationProjects = result
        } catch {
            if generation == request, !NativeWorkspaceReadFailure.isCancellation(error) {
                NativeDiagnostics.warning("Chat navigation inventory unavailable", category: "projects.navigation")
            }
        }
    }

    func createChatOrganization(chats: [Chat]) async -> String? {
        guard let accountID, !isOrganizingChats, !chats.isEmpty,
              chats.allSatisfy({ ChatProjectEligibility.canOrganize($0, teamID: teamID) }) else { return nil }
        let request = generation, contextTeam = teamID
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isOrganizingChats = true; chatOrganizationErrorMessage = nil
        defer { if generation == request { isOrganizingChats = false } }
        do {
            try await validateFence(fence)
            let project = try await service.createChatOrganization(chats: chats, fence: fence, teamID: contextTeam)
            guard generation == request else { return nil }
            try await placeChats(chats, destination: project, folderID: nil, fence: fence, request: request)
            guard generation == request else { return nil }
            await refreshChatNavigation(accountID: accountID, teamID: contextTeam)
            return generation == request ? project.id : nil
        } catch {
            if generation == request {
                chatOrganizationErrorMessage = AppStrings.projectError(error)
                await refreshChatNavigation(accountID: accountID, teamID: contextTeam)
            }
            return nil
        }
    }

    func moveChats(_ chats: [Chat], to location: ChatProjectLocation, removeOtherLinks: Bool = true) async {
        guard let accountID, !isOrganizingChats, !chats.isEmpty,
              chats.allSatisfy({ ChatProjectEligibility.canOrganize($0, teamID: teamID) }) else { return }
        let request = generation, contextTeam = teamID
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isOrganizingChats = true; chatOrganizationErrorMessage = nil
        do {
            try await validateFence(fence)
            guard let destination = chatNavigationProjects.first(where: { $0.id == location.projectID }),
                  location.folderID == nil || destination.contents.folders.contains(where: { $0.id == location.folderID }) else {
                throw ProjectsWorkspaceError.invalidContext
            }
            try await placeChats(chats, destination: destination.project, folderID: location.folderID, fence: fence, request: request, removeOtherLinks: removeOtherLinks)
        } catch {
            if generation == request { chatOrganizationErrorMessage = AppStrings.projectError(error) }
        }
        guard generation == request else { return }
        isOrganizingChats = false
        await refreshChatNavigation(accountID: accountID, teamID: contextTeam)
    }

    private func placeChats(_ chats: [Chat], destination: ProjectWorkspaceProject, folderID: String?,
                            fence: ProjectsWorkspaceFence, request: UUID, removeOtherLinks: Bool = true) async throws {
        let existing = chatNavigationProjects.first { $0.id == destination.id }
        // Destination writes all finish before any source association is removed.
        for chat in chats {
            try await validateFence(fence)
            guard request == generation else { throw ProjectsWorkspaceError.accountChanged }
            if existing?.chatIDs(in: folderID).contains(chat.id) == true { continue }
            if let link = existing?.contents.items.first(where: { $0.kind == "chat" && $0.targetID == chat.id }) {
                try await service.moveItem(link.id, project: destination, folderID: folderID, fence: fence)
            } else {
                let item = ProjectWorkspaceItem(id: UUID().uuidString.lowercased(), kind: "chat", targetID: chat.id,
                    name: chat.displayTitle, metadata: [:], folderHash: nil, position: 0, createdAt: 0)
                try await service.copyItem(item, project: destination, folderID: folderID, fence: fence)
            }
        }
        for source in chatNavigationProjects where removeOtherLinks && source.id != destination.id {
            for chat in chats where source.contents.items.contains(where: { $0.kind == "chat" && $0.targetID == chat.id }) {
                try await validateFence(fence)
                guard request == generation else { throw ProjectsWorkspaceError.accountChanged }
                try await service.removeChatLink(chatID: chat.id, project: source.project, fence: fence)
            }
        }
        try await validateFence(fence)
        guard request == generation else { throw ProjectsWorkspaceError.accountChanged }
    }

    func createChatFolder(at location: ChatProjectLocation, name: String) async {
        guard let accountID, let project = chatNavigationProjects.first(where: { $0.id == location.projectID }),
              location.folderID == nil || project.contents.folders.contains(where: { $0.id == location.folderID }) else { return }
        let request = generation, contextTeam = teamID
        chatOrganizationErrorMessage = nil
        do {
            let fence = ProjectsWorkspaceFence(accountID: accountID)
            try await validateFence(fence)
            try await service.createFolder(name, project: project.project, parentID: location.folderID, fence: fence)
            guard generation == request else { return }
            await refreshChatNavigation(accountID: accountID, teamID: contextTeam)
        } catch { if generation == request { chatOrganizationErrorMessage = AppStrings.projectError(error) } }
    }

    func createProject(name: String, writeMode: ProjectWorkspaceWriteMode) async {
        guard let accountID, !isSaving else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        errorMessage = nil
        do {
            let project = try await service.createProject(name: name, writeMode: writeMode, fence: fence, teamID: teamID)
            guard requestGeneration == generation else { return }
            try await validateFence(fence)
            projects.insert(project, at: 0)
            chatNavigationProjects.insert(.init(project: project, contents: .init(folders: [], items: [], sources: [])), at: 0)
            isSaving = false
            await selectProject(project.id)
            return
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation { isSaving = false }
    }

    func updateSelectedProject(name: String? = nil, description: String? = nil) async {
        guard let project = selectedProject, let accountID, !isSaving else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        do {
            let updated = try await service.updateProject(project, name: name, description: description, fence: fence)
            guard requestGeneration == generation else { return }
            try await validateFence(fence)
            if let index = projects.firstIndex(where: { $0.id == project.id }) { projects[index] = updated }
            if let index = chatNavigationProjects.firstIndex(where: { $0.id == project.id }) {
                chatNavigationProjects[index] = .init(project: updated, contents: chatNavigationProjects[index].contents)
            }
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation { isSaving = false }
    }

    func createFolder(name: String, parentID: String? = nil) async {
        guard let project = selectedProject, let accountID, !isSaving else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        do {
            try await service.createFolder(name, project: project, parentID: parentID, fence: fence)
            guard requestGeneration == generation else { return }
            try await reloadSelected()
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation { isSaving = false }
    }

    func moveItem(_ itemID: String, to folderID: String?) async {
        guard let project = selectedProject, let accountID, !isSaving else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        do {
            try await service.moveItem(itemID, project: project, folderID: folderID, fence: fence)
            guard requestGeneration == generation else { return }
            try await reloadSelected()
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation { isSaving = false }
    }

    func updateWriteMode(_ mode: ProjectWorkspaceWriteMode) async {
        guard let project = selectedProject, let accountID, !isSaving else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        do {
            let updated = try await service.updateWriteMode(mode, project: project, fence: fence)
            guard requestGeneration == generation else { return }
            try await fence.check()
            settings = updated
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation { isSaving = false }
    }

    func activateDefaultFocus(for chatID: String) async throws {
        guard let project = selectedProject, let settings, let accountID,
              let focusID = settings.focusID, let instruction = settings.focusInstruction else {
            throw ProjectsWorkspaceError.invalidContext
        }
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        try await service.activateFocus(project: project, chatID: chatID, focusID: focusID,
            instruction: instruction, fence: fence)
    }

    func deleteSelectedProject() async {
        guard let project = selectedProject, let accountID, !isSaving else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        do {
            try await service.deleteProject(project, fence: fence)
            guard requestGeneration == generation else { return }
            try await validateFence(fence)
            projects.removeAll { $0.id == project.id }
            chatNavigationProjects.removeAll { $0.id == project.id }
            isSaving = false
            await selectProject(nil)
            return
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation { isSaving = false }
    }

    func readStoredFile(_ item: ProjectWorkspaceItem) async throws -> [String: Any] {
        guard let project = selectedProject, let accountID else { throw ProjectsWorkspaceError.invalidContext }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        let content = try await service.readStoredFile(item, project: project, fence: fence)
        guard requestGeneration == generation, selectedProjectID == project.id else {
            throw ProjectsWorkspaceError.accountChanged
        }
        try await fence.check()
        return content
    }

    /// Resolve a linked hosted file only for the currently selected Project.
    /// The returned record is transient; its decrypted data stays out of disk
    /// persistence and can be passed to EmbedFullscreenContainer(chatId: nil).
    func openLinkedEmbed(item: ProjectWorkspaceItem) async throws -> EmbedRecord {
        guard let project = selectedProject, let accountID,
              item.kind == "embed", items.contains(where: { $0.id == item.id && $0.targetID == item.targetID }) else {
            throw ProjectsWorkspaceError.invalidContext
        }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        let record = try await service.openLinkedEmbed(item, project: project, fence: fence)
        guard requestGeneration == generation, selectedProjectID == project.id,
              items.contains(where: { $0.id == item.id && $0.targetID == item.targetID }) else {
            throw ProjectsWorkspaceError.accountChanged
        }
        try await validateFence(fence)
        guard !Task.isCancelled, requestGeneration == generation, selectedProjectID == project.id,
              items.contains(where: { $0.id == item.id && $0.targetID == item.targetID }) else {
            throw ProjectsWorkspaceError.accountChanged
        }
        itemEmbedPreviews[item.id] = record
        return record
    }

    func artifactHistorySession(embedID: String) async -> EmbedVersionHistorySession? {
        guard let project = selectedProject, let accountID,
              let item = items.first(where: { $0.kind == "embed" && $0.targetID == embedID }) else { return nil }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        do {
            let session = try await service.artifactHistorySession(item, project: project, fence: fence)
            let validate: () async throws -> Void = { [weak self] in
                try await session.validate(); try Task.checkCancellation()
                guard let self, self.generation == requestGeneration, self.selectedProjectID == project.id,
                      self.items.contains(where: { $0.id == item.id && $0.targetID == embedID }) else { throw CancellationError() }
            }
            try await validate()
            return EmbedVersionHistorySession(fetch: { path in
                try await validate(); let data = try await session.fetch(path); try await validate(); return data
            }, decrypt: { ciphertext in
                try await validate(); let text = try await session.decrypt(ciphertext); try await validate(); return text
            }, validate: validate, context: session.context)
        } catch { return nil }
    }

    /// Thin item metadata is enough to display every entry without downloading
    /// full bodies. Only explicit open hydrates a rich preview in selected memory.
    func loadItemEmbedPreview(_ item: ProjectWorkspaceItem) async {
        #if DEBUG
        guard previewVariant != "offlineCachedSource" else { return }
        if previewVariant != nil, item.kind == "embed", itemEmbedPreviews[item.id] == nil,
           selectedProjectID != nil, let type = item.metadata["embed_type"],
           let skill = DevEmbedPreviewFixtures.skill(forRegistryKey: type) {
            itemEmbedPreviews[item.id] = skill.primaryEmbed
        }
        #endif
    }

    /// Creates an empty document, sheet, slide deck or code file named `name` in
    /// `folderID` through the core, reloads the Project and returns the new item
    /// so the caller opens it like any Project file. Nil on refusal or failure
    /// (`errorMessage` is set). Web: ProjectsPage `createProjectFile`.
    func createFile(kind: ProjectDocumentKind, name: String, folderID: String?) async -> ProjectWorkspaceItem? {
        guard let project = selectedProject, accountID != nil, !isSaving,
              project.permissions.manageOwnItems || project.permissions.manageAnyItems else { return nil }
        let requestGeneration = generation
        isSaving = true
        errorMessage = nil
        defer { if requestGeneration == generation { isSaving = false } }
        do {
            let created = try await projectFiles.createProjectFile(projectId: project.id,
                teamId: project.teamId, kind: kind, name: name, folderId: folderID)
            guard requestGeneration == generation, selectedProjectID == project.id else { return nil }
            await reloadSelected()
            return items.first { $0.targetID == created.embedId }
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectCreateFileFailed }
            return nil
        }
    }

    func uploadFile(url: URL, folderID: String?) async {
        guard let project = selectedProject, let accountID, !isSaving,
              project.permissions.manageOwnItems || project.permissions.manageAnyItems else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        errorMessage = nil
        do {
            try await uploadService.upload(url: url, project: project,
                folderID: folderID, fence: fence)
            guard requestGeneration == generation, selectedProjectID == project.id else { return }
            try await fence.check()
            await reloadSelected()
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation { isSaving = false }
    }

    func transferStored(_ selected: [ProjectWorkspaceItem], move: Bool,
                        destinationFolderID: String?) async {
        guard let project = selectedProject, let accountID, !isSaving,
              !selected.isEmpty, selected.count <= 100,
              project.permissions.manageOwnItems || project.permissions.manageAnyItems else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        errorMessage = nil
        do {
            for item in selected {
                try await fence.check()
                guard generation == requestGeneration,
                      selectedProjectID == project.id else { throw ProjectsWorkspaceError.accountChanged }
                if move {
                    try await service.moveItem(item.id, project: project,
                        folderID: destinationFolderID, fence: fence)
                } else {
                    try await service.copyItem(item, project: project,
                        folderID: destinationFolderID, fence: fence)
                }
            }
        } catch {
            if requestGeneration == generation { errorMessage = AppStrings.projectError(error) }
        }
        if requestGeneration == generation {
            isSaving = false
            await reloadSelected()
        }
    }

    func transferRemote(_ paths: [String], move: Bool,
                        destinationPath: String) async {
        guard !remoteMetadataOnly else { return }
        guard let project = selectedProject, let accountID, !isSaving,
              let sourceID = activeRemoteSourceID,
              let source = sources.first(where: { $0.id == sourceID }),
              !paths.isEmpty else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isSaving = true
        remoteError = nil
        do {
            for offset in stride(from: 0, to: paths.count, by: 20) {
                try await fence.check()
                guard generation == requestGeneration, activeRemoteSourceID == sourceID,
                      selectedProjectID == project.id else { throw ProjectsWorkspaceError.accountChanged }
                let batch = Array(paths[offset..<min(offset + 20, paths.count)])
                let result = try await remoteClient.transfer(project: project,
                    source: source, paths: batch, destinationPath: destinationPath,
                    move: move, fence: fence)
                if result.failedCount > 0 { throw ProjectsWorkspaceError.invalidResponse }
            }
        } catch {
            if requestGeneration == generation { remoteError = AppStrings.projectError(error) }
        }
        if requestGeneration == generation {
            isSaving = false
            await browseRemote(path: destinationPath)
        }
    }

    func openRemoteSource(_ sourceID: String) async {
        guard let source = sources.first(where: { $0.id == sourceID }),
              source.capabilities.contains("read"),
              ["connected", "offline", "disconnected"].contains(source.status) else { return }
        remoteMetadataOnly = source.status != "connected"
        clearRemoteDownload()
        remoteGeneration = UUID()
        activeRemoteSourceID = sourceID
        remoteFilePreviews = [:]
        remotePath = "."
        remotePagination = ProjectRemotePagination()
        remoteEntries = []
        remoteText = nil
        remoteEmbed = nil
        await browseRemote(path: ".")
    }

    func closeRemoteSource() {
        remoteMetadataOnly = false
        remoteGeneration = UUID()
        clearRemoteDownload()
        activeRemoteSourceID = nil
        remoteFilePreviews = [:]
        remotePath = "."
        remotePagination = ProjectRemotePagination()
        remoteEntries = []
        remoteText = nil
        remoteEmbed = nil
        remoteError = nil
        isLoadingRemote = false
    }

    func showRemotePage(_ index: Int) async {
        guard !isLoadingRemote, remotePagination.canShow(index) else { return }
        await browseRemote(path: remotePath, pageIndex: index)
    }

    func downloadRemoteFile(_ path: String, maximumBytes: Int? = nil) async {
        guard !remoteMetadataOnly else {
            remoteError = AppStrings.projectError(ProjectsWorkspaceError.sourceOffline); return
        }
        guard !isLoadingRemote, let project = selectedProject,
              let sourceID = activeRemoteSourceID,
              let source = sources.first(where: { $0.id == sourceID }) else { return }
        let fence = accountID.map { ProjectsWorkspaceFence(accountID: $0) }
        #if DEBUG
        guard fence != nil || (previewVariant != nil && debugOriginalDownload != nil) else { return }
        #else
        guard fence != nil else { return }
        #endif
        let requestGeneration = generation
        clearRemoteDownload()
        let downloadRequest = downloadGeneration
        isLoadingRemote = true
        remoteError = nil
        var downloadedURL: URL?
        do {
            if let fence { try await validateFence(fence) }
            guard requestGeneration == generation, downloadRequest == downloadGeneration,
                  selectedProjectID == project.id, activeRemoteSourceID == sourceID else { return }
            let progress: (Int, Int) -> Void = { [weak self] downloaded, total in
                    Task { @MainActor in
                        guard self?.generation == requestGeneration,
                              self?.downloadGeneration == downloadRequest,
                              self?.activeRemoteSourceID == sourceID else { return }
                        self?.remoteDownloadProgress = (downloaded, total)
                    }
                }
            let url: URL
            #if DEBUG
            if let debugOriginalDownload {
                url = try await debugOriginalDownload(path, progress)
            } else {
                guard let requestFence = fence else { throw ProjectsWorkspaceError.invalidContext }
                url = try await remoteClient.downloadOriginal(project: project, source: source,
                    path: path, fence: requestFence, maximumBytes: maximumBytes, progress: progress)
            }
            #else
            guard let requestFence = fence else { throw ProjectsWorkspaceError.invalidContext }
            url = try await remoteClient.downloadOriginal(project: project, source: source,
                path: path, fence: requestFence, maximumBytes: maximumBytes, progress: progress)
            #endif
            downloadedURL = url
            guard requestGeneration == generation, downloadRequest == downloadGeneration,
                  selectedProjectID == project.id, activeRemoteSourceID == sourceID else {
                try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
                return
            }
            if let fence { try await validateFence(fence) }
            guard requestGeneration == generation, downloadRequest == downloadGeneration,
                  selectedProjectID == project.id, activeRemoteSourceID == sourceID else {
                try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
                return
            }
            remoteDownloadURL = url
        } catch {
            if let downloadedURL { try? FileManager.default.removeItem(at: downloadedURL.deletingLastPathComponent()) }
            if requestGeneration == generation && downloadRequest == downloadGeneration { remoteError = AppStrings.projectError(error) }
        }
        if requestGeneration == generation && downloadRequest == downloadGeneration { isLoadingRemote = false }
    }

    func clearRemoteDownload() {
        downloadGeneration = UUID()
        if let url = remoteDownloadURL {
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
        }
        remoteDownloadURL = nil
        remoteImage = nil
        remoteSVG = nil
        remoteDownloadProgress = nil
    }

    func clearRemoteText() {
        clearRemoteDownload()
        remoteGeneration = UUID()
        isLoadingRemote = false
        remoteText = nil
        remoteEmbed = nil
        remoteError = nil
    }

    func browseRemote(path: String, pageIndex: Int = 0) async {
        let sameDirectory = path == remotePath
        if !sameDirectory || pageIndex == 0 { remotePagination = ProjectRemotePagination() }
        guard pageIndex == 0 || (sameDirectory && remotePagination.canShow(pageIndex)) else { return }
        remoteGeneration = UUID()
        let remoteRequest = remoteGeneration
        remoteError = nil
        remoteText = nil
        remoteEmbed = nil
        if remotePagination.showLegacyPage(pageIndex) {
            remoteEntries = remotePagination.entries
            return
        }
        #if DEBUG
        if let previewVariant {
            remoteMetadataOnly = previewVariant == "offlineCachedSource"
            let entries = ProjectsWorkspacePreviewFixture.state(for: previewVariant).remoteEntries
                .filter { entry in
                    let parts = entry.path.split(separator: "/")
                    return (parts.count > 1 ? parts.dropLast().joined(separator: "/") : ".") == path
                }.sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
            // Replay a complete legacy response through production pagination.
            remotePagination.install(ProjectRemoteDirectory(entries: entries, omitted: 0,
                excluded: 0, nextCursor: nil), page: pageIndex)
            remotePath = path
            remoteEntries = remotePagination.entries
            return
        }
        #endif
        guard let project = selectedProject, let accountID,
              let source = sources.first(where: { $0.id == activeRemoteSourceID }) else { return }
        let requestGeneration = generation
        let sourceRequest = sourceGeneration
        let liveCursor = remotePagination.cursor(for: pageIndex)
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        var hasCachedDirectory = false
        if pageIndex == 0, let cached = try? await service.cachedRemoteDirectory(path: path, project: project, source: source, fence: fence) {
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  remoteRequest == remoteGeneration, activeRemoteSourceID == source.id,
                  (try? await validateFence(fence)) != nil else { return }
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  remoteRequest == remoteGeneration, activeRemoteSourceID == source.id else { return }
            remotePath = path
            remotePagination = ProjectRemotePagination()
            remotePagination.install(cached.directory, page: 0)
            remoteEntries = remotePagination.entries
            hasCachedDirectory = true
            if !cached.complete { remoteError = AppStrings.projectRemoteLimited }
        }
        guard source.status == "connected", !remoteMetadataOnly else {
            remoteMetadataOnly = true
            isLoadingRemote = false
            if !hasCachedDirectory { remoteError = AppStrings.projectError(ProjectsWorkspaceError.sourceOffline) }
            return
        }
        guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
              remoteRequest == remoteGeneration, activeRemoteSourceID == source.id else { return }
        isLoadingRemote = !hasCachedDirectory
        #if DEBUG
        readOnlyFilesCategory = "pending"
        #endif
        do {
            let metadataRequest = try? await service.beginRemoteDirectory(path: path, project: project, source: source, fence: fence)
            let directory = try await remoteClient.list(project: project, source: source,
                path: path, cursor: liveCursor, fence: fence)
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  remoteRequest == remoteGeneration, activeRemoteSourceID == source.id else { return }
            try await validateFence(fence)
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  remoteRequest == remoteGeneration, activeRemoteSourceID == source.id else { return }
            try? await service.retainRemoteDirectory(directory, path: path, cursor: liveCursor, request: metadataRequest,
                project: project, source: source, fence: fence)
            try await validateFence(fence)
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  remoteRequest == remoteGeneration, activeRemoteSourceID == source.id else { return }
            remoteMetadataOnly = false
            remoteError = nil
            remotePath = path
            if pageIndex == 0 { remotePagination = ProjectRemotePagination() }
            remotePagination.install(directory, page: pageIndex)
            remoteEntries = remotePagination.entries
            #if DEBUG
            readOnlyFilesCategory = "ready"
            #endif
            if remotePagination.omitted > 0 && remotePagination.nextCursor == nil {
                remoteError = AppStrings.projectRemoteLimited
            }
        } catch {
            if requestGeneration == generation && sourceRequest == sourceGeneration && remoteRequest == remoteGeneration {
                if hasCachedDirectory && NativeWorkspaceReadFailure.isTransient(error) { remoteMetadataOnly = true }
                if !NativeWorkspaceReadFailure.isCancellation(error),
                   !(hasCachedDirectory && NativeWorkspaceReadFailure.isTransient(error)) {
                    remoteError = AppStrings.projectError(error)
                }
                #if DEBUG
                readOnlyFilesCategory = Self.readOnlyErrorCategory(error)
                #endif
            }
        }
        if requestGeneration == generation && remoteRequest == remoteGeneration { isLoadingRemote = false }
    }

    /// Opening is the only authorization needed to fetch image bytes. All file types
    /// share the metadata-first fullscreen; binary originals retain explicit download.
    func openRemoteFile(_ entry: ProjectRemoteEntry) async {
        guard !remoteMetadataOnly else {
            remoteError = AppStrings.projectError(ProjectsWorkspaceError.sourceOffline); return
        }
        clearRemoteText()
        if ProjectRemoteFilePresentation.isImage(entry.path) {
            let request = remoteGeneration
            let source = activeRemoteSourceID
            let maximumBytes = ProjectRemoteFilePreview.maximumBytes(path: entry.path)
            if let size = entry.sizeBytes, size > maximumBytes {
                remoteError = AppStrings.projectError(ProjectsWorkspaceError.invalidResponse)
                return
            }
            await downloadRemoteFile(entry.path, maximumBytes: maximumBytes)
            guard request == remoteGeneration, source == activeRemoteSourceID,
                  let url = remoteDownloadURL, remoteError == nil else { return }
            isLoadingRemote = true
            do {
                let image = try await Task.detached(priority: .userInitiated) {
                    try ProjectRemoteFilePreview.decode(url: url, path: entry.path)
                }.value
                guard request == remoteGeneration, source == activeRemoteSourceID,
                      remoteDownloadURL == url else { return }
                switch image {
                case .raster(let pixels): remoteImage = pixels
                case .svg(let source): remoteSVG = source
                }
            } catch {
                if request == remoteGeneration, source == activeRemoteSourceID {
                    remoteError = AppStrings.projectError(error)
                }
            }
            if request == remoteGeneration, source == activeRemoteSourceID { isLoadingRemote = false }
        } else if ProjectRemotePreviewPolicy.canReadText(entry.path) {
            await openRemoteText(entry.path)
        }
    }

    func reportRemoteSVGFailure(_ source: StaticSVGImageSource) {
        guard remoteSVG?.data == source.data else { return }
        remoteSVG = nil
        remoteError = AppStrings.projectError(ProjectsWorkspaceError.invalidResponse)
    }

    func openRemoteText(_ path: String) async {
        guard !remoteMetadataOnly else {
            remoteError = AppStrings.projectError(ProjectsWorkspaceError.sourceOffline); return
        }
        remoteGeneration = UUID()
        let remoteRequest = remoteGeneration
        remoteText = nil
        remoteEmbed = nil
        remoteError = nil
        #if DEBUG
        if let previewVariant {
            isLoadingRemote = true
            await debugBeforeRemoteRead?()
            guard remoteRequest == remoteGeneration else { return }
            remoteText = previewVariant == "truncatedConnectedSource"
                ? ProjectsWorkspacePreviewFixture.truncatedText
                : ProjectRemoteText(content: path == "README.md"
                ? "# OpenMates\n\nA private workspace for planning and research.\n"
                : "// Preview of \(path)\n", truncated: false,
                sizeBytes: 64, lineCount: 3, expectedBase: nil)
            if let text = remoteText, let source = sources.first(where: { $0.id == activeRemoteSourceID }) {
                remoteEmbed = ProjectRemotePreviewPolicy.embed(sourceID: source.id, sourceLabel: source.name, path: path, text: text)
                cacheRemotePreview(path: path, source: source, text: text)
            }
            isLoadingRemote = false
            return
        }
        #endif
        guard let project = selectedProject, let accountID,
              let source = sources.first(where: { $0.id == activeRemoteSourceID }) else { return }
        let requestGeneration = generation
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        isLoadingRemote = true
        remoteError = nil
        do {
            let result = try await remoteClient.readText(project: project, source: source,
                                                         path: path, fence: fence)
            guard requestGeneration == generation, remoteRequest == remoteGeneration,
                  activeRemoteSourceID == source.id else { return }
            try await validateFence(fence)
            guard requestGeneration == generation, remoteRequest == remoteGeneration,
                  activeRemoteSourceID == source.id else { return }
            remoteText = result
            remoteEmbed = ProjectRemotePreviewPolicy.embed(sourceID: source.id, sourceLabel: source.name, path: path, text: result)
            cacheRemotePreview(path: path, source: source, text: result)
        } catch {
            if requestGeneration == generation && remoteRequest == remoteGeneration { remoteError = AppStrings.projectError(error) }
        }
        if requestGeneration == generation && remoteRequest == remoteGeneration { isLoadingRemote = false }
    }

    private func cacheRemotePreview(path: String, source: ProjectWorkspaceSource, text: ProjectRemoteText) {
        // Web virtual preview snippets are bounded to 20,000 characters. Retain
        // at most one page of opened cards; only the active fullscreen has the
        // complete bounded read, and neither value is written to disk.
        let snippet = String(text.content.prefix(20_000))
        let preview = ProjectRemoteText(content: snippet,
            truncated: text.truncated || snippet.count < text.content.count,
            sizeBytes: text.sizeBytes, lineCount: text.lineCount, expectedBase: nil)
        if remoteFilePreviews[path] == nil && remoteFilePreviews.count >= ProjectRemotePagination.pageSize,
           let evicted = remoteFilePreviews.keys.first { remoteFilePreviews.removeValue(forKey: evicted) }
        remoteFilePreviews[path] = ProjectRemotePreviewPolicy.embed(sourceID: source.id,
            sourceLabel: source.name, path: path, text: preview)
    }

    func folderHash(_ folderID: String) -> String {
        SHA256.hash(data: Data(folderID.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func childFolders(parentID: String?) -> [ProjectWorkspaceFolder] {
        let parentHash = parentID.map(folderHash)
        return folders.filter { $0.parentHash == parentHash }
            .sorted { $0.position == $1.position ? $0.name < $1.name : $0.position < $1.position }
    }

    func childItems(parentID: String?) -> [ProjectWorkspaceItem] {
        let parentHash = parentID.map(folderHash)
        return items.filter { $0.folderHash == parentHash }
            .sorted { $0.position == $1.position ? $0.name < $1.name : $0.position < $1.position }
    }

    private func clearDetail() {
        sourceGeneration = UUID()
        sourceRefreshRequest = nil
        folders = []
        items = []
        itemEmbedPreviews = [:]
        loadingEmbedPreviewIDs = [:]
        sources = []
        settings = nil
        readme = .loading
        isLoadingDetail = false
        closeRemoteSource()
        sourceRootPreviews = [:]
        remoteFilePreviews = [:]
    }

    func readmePresentationIdentity(_ document: ProjectWorkspaceReadme) -> ProjectReadmePresentationIdentity {
        let project = selectedProject
        let keyDigest = project?.key.withUnsafeBytes {
            SHA256.hash(data: Data($0)).map { String(format: "%02x", $0) }.joined()
        } ?? ""
        let team = TeamWorkspaceContext.shared.snapshot
        let source = sources.first { $0.id == document.sourceID }
        return .init(document: document, projectID: project?.id, projectKeyDigest: keyDigest,
            projectTeamID: project?.teamId, accountID: accountID, scope: OfflineStore.shared.scopeGeneration,
            server: ServerProfile.current().apiBaseURL.absoluteString, selectedTeamID: teamID, activeTeamID: team.teamID,
            teamEpoch: team.epoch, sourceSessionID: source?.sessionID, sourceKeyEpoch: source?.keyEpoch)
    }

    func validateReadmePresentation(_ document: ProjectWorkspaceReadme, identity: ProjectReadmePresentationIdentity) async throws {
        try Task.checkCancellation()
        guard readmePresentationIdentity(document) == identity,
              case .ready(let current) = readme, current == document else { throw ProjectsWorkspaceError.accountChanged }
        #if DEBUG
        if previewVariant != nil { return }
        #endif
        guard let accountID else { throw ProjectsWorkspaceError.invalidContext }
        let requestGeneration = generation
        let sourceRequest = sourceGeneration
        try await validateFence(ProjectsWorkspaceFence(accountID: accountID))
        try Task.checkCancellation()
        guard requestGeneration == generation, sourceRequest == sourceGeneration,
              readmePresentationIdentity(document) == identity,
              case .ready(let current) = readme, current == document else { throw ProjectsWorkspaceError.accountChanged }
    }

    /// Private and proxy README media use the same bounded encrypted Project cache.
    func readReadmeImage(_ sourceURL: String, readme: ProjectWorkspaceReadme) async throws -> Data {
        let publicURL = ProjectReadmeDocument.publicImageURL(sourceURL)
        let relativePath = ProjectReadmeDocument.relativePath(sourceURL)
        guard publicURL != nil || relativePath != nil else { throw ProjectsWorkspaceError.invalidContext }
        let path = relativePath ?? sourceURL
        #if DEBUG
        if previewVariant == "readme", path == "assets/readme-preview.png" ||
            (ProcessInfo.processInfo.arguments.contains("--ui-test-project-readme-many-images") && ProjectsWorkspacePreviewFixture.readmeImagePaths.contains(path)) {
            return ProjectsWorkspacePreviewFixture.readmeImageData
        }
        #endif
        guard let project = selectedProject, let accountID,
              case .ready(let current) = self.readme, current == readme else { throw ProjectsWorkspaceError.invalidContext }
        let requestGeneration = generation
        let sourceRequest = sourceGeneration
        let fence = ProjectsWorkspaceFence(accountID: accountID)
        let contents = ProjectWorkspaceContents(folders: folders, items: items, sources: sources)
        let cached = try? await service.cachedReadmeImage(source: sourceURL, document: readme,
            project: project, contents: contents, fence: fence)
        try Task.checkCancellation()
        try await validateFence(fence)
        guard requestGeneration == generation, sourceRequest == sourceGeneration,
              case .ready(let current) = self.readme, current == readme else { throw ProjectsWorkspaceError.accountChanged }
        if let cached { return cached }
        let bytes: Data
        if let publicURL {
            let session = URLSession(configuration: .ephemeral)
            defer { session.invalidateAndCancel() }
            let (stream, response) = try await session.bytes(from: publicURL)
            bytes = try await S3MediaClient.boundedResponseData(stream, response: response, maximumBytes: 2 * 1_024 * 1_024)
        } else if readme.origin == "connected" {
            guard let sourceID = readme.sourceID,
                  let source = sources.first(where: { $0.id == sourceID && $0.status == "connected"
                      && $0.sessionID == readme.sourceSessionID && $0.keyEpoch == readme.sourceKeyEpoch }) else {
                throw ProjectsWorkspaceError.invalidContext
            }
            bytes = try await remoteClient.readReadmeImage(project: project, source: source, path: path, fence: fence)
            guard sources.contains(where: { $0.id == source.id && $0.sessionID == source.sessionID && $0.keyEpoch == source.keyEpoch }) else {
                throw ProjectsWorkspaceError.accountChanged
            }
        } else {
            guard let item = items.first(where: { $0.kind == "embed" && $0.folderHash == nil && $0.filePath == path }) else {
                throw ProjectsWorkspaceError.invalidContext
            }
            let content = try await service.readStoredFile(item, project: project, fence: fence)
            if let raw = content["data_url"] as? String, raw.utf8.count <= 2_800_000,
               raw.range(of: #"^data:image/(png|jpeg|gif|webp|avif);base64,"#, options: [.regularExpression, .caseInsensitive]) != nil,
               let encoded = raw.split(separator: ",", maxSplits: 1).last,
               let data = Data(base64Encoded: String(encoded)) {
                bytes = data
            } else {
                let files = content["files"] as? [String: Any] ?? [:]
                guard let variant = ["preview", "full", "original"].compactMap({ files[$0] as? [String: Any] }).first,
                      let key = variant["s3_key"] as? String, let aes = content["aes_key"] as? String else {
                    throw ProjectsWorkspaceError.invalidResponse
                }
                bytes = try await S3MediaClient.shared.fetchAndDecryptBounded(s3Url: content["s3_base_url"] as? String ?? "",
                    aesKeyHex: aes, aesNonceHex: variant["aes_nonce"] as? String ?? content["aes_nonce"] as? String,
                    encryption: variant["encryption"] as? String, s3Key: key, maximumPlaintextBytes: 2 * 1024 * 1024)
            }
        }
        guard !bytes.isEmpty, bytes.count <= 2 * 1024 * 1024, requestGeneration == generation,
              sourceRequest == sourceGeneration,
              selectedProjectID == project.id else { throw ProjectsWorkspaceError.accountChanged }
        try await validateFence(fence)
        guard requestGeneration == generation, sourceRequest == sourceGeneration, selectedProjectID == project.id,
              case .ready(let current) = self.readme, current == readme else { throw ProjectsWorkspaceError.accountChanged }
        try Task.checkCancellation()
        try? await service.retainReadmeImage(bytes, source: sourceURL, document: readme,
            project: project, contents: contents, fence: fence)
        try await validateFence(fence)
        guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
              selectedProjectID == project.id, case .ready(let current) = self.readme, current == readme else {
            throw ProjectsWorkspaceError.accountChanged
        }
        return bytes
    }

    private func loadReadme(project: ProjectWorkspaceProject, contents: ProjectWorkspaceContents,
                            fence: ProjectsWorkspaceFence) async -> ReadmeState {
        let readmes = contents.items.filter { item in
            item.kind == "embed" && item.folderHash == nil && item.filePath?.lowercased() == "readme.md"
        }.sorted { $0.createdAt > $1.createdAt }
        if let item = readmes.first {
            do {
                let content = try await service.readStoredFile(item, project: project, fence: fence)
                let markdown = ["code", "content", "markdown", "text"]
                    .compactMap { content[$0] as? String }.first
                guard let markdown else { return .failed }
                return .ready(ProjectWorkspaceReadme(markdown: markdown, truncated: false, origin: "stored"))
            } catch {
                if NativeWorkspaceReadFailure.isCancellation(error) || NativeWorkspaceReadFailure.isTransient(error) {
                    return .unavailable
                }
                return .failed
            }
        }
        #if DEBUG
        readOnlyReadmeCategory = "pending"
        #endif
        return await Self.loadConnectedReadme(sources: contents.sources, list: { source in
            try await self.remoteClient.list(project: project, source: source,
                                              path: ".", maxEntries: 500, fence: fence)
        }, read: { source, path in
            try await self.remoteClient.readText(project: project, source: source,
                                                 path: path, fence: fence)
        }, onFailure: { error in
            #if DEBUG
            if self.selectedProjectID == project.id {
                self.readOnlyReadmeCategory = Self.readOnlyErrorCategory(error)
            }
            #endif
        })
    }

    /// A failed or incomplete source must not hide a README from another source.
    /// Only a complete check of every readable source can prove an empty overview.
    static func loadConnectedReadme(sources: [ProjectWorkspaceSource],
        list: (ProjectWorkspaceSource) async throws -> ProjectRemoteDirectory,
        read: (ProjectWorkspaceSource, String) async throws -> ProjectRemoteText,
        onFailure: (Error) -> Void = { _ in }) async -> ReadmeState {
        let readable = sources.filter { $0.capabilities.contains("read") }
        var unavailable = readable.contains { $0.status == "offline" }
        var failed = readable.contains { $0.status != "connected" && $0.status != "offline" }
        for source in readable where source.status == "connected" {
            do {
                let directory = try await list(source)
                guard let entry = directory.entries.first(where: {
                    $0.kind == "file" && $0.path.lowercased() == "readme.md"
                }) else {
                    failed = failed || directory.omitted > 0 || directory.nextCursor != nil
                    continue
                }
                let text = try await read(source, entry.path)
                return .ready(ProjectWorkspaceReadme(markdown: text.content,
                    truncated: text.truncated, origin: "connected", sourceID: source.id,
                    sourceSessionID: source.sessionID, sourceKeyEpoch: source.keyEpoch))
            } catch {
                onFailure(error)
                if case ProjectsWorkspaceError.sourceOffline = ProjectRemoteSourceClient.classifySourceError(error) {
                    unavailable = true
                } else {
                    failed = true
                }
            }
        }
        return failed ? .failed : unavailable ? .unavailable : .empty
    }

    private func restoreCachedSourceRoots(project: ProjectWorkspaceProject, sources: [ProjectWorkspaceSource],
                                          fence: ProjectsWorkspaceFence, generation request: UUID,
                                          sourceGeneration sourceRequest: UUID) async {
        for source in sources where source.capabilities.contains("read") {
            guard !Task.isCancelled, request == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            guard let cached = try? await service.cachedRemoteDirectory(path: ".", project: project, source: source, fence: fence),
                  (try? await validateFence(fence)) != nil else { continue }
            guard !Task.isCancelled, request == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id, self.sources.contains(source) else { return }
            sourceRootPreviews[source.id] = Array(cached.directory.entries.prefix(3))
        }
    }

    private func prefetchSourceRoots(project: ProjectWorkspaceProject,
                                     sources: [ProjectWorkspaceSource],
                                     fence: ProjectsWorkspaceFence, generation requestGeneration: UUID,
                                     sourceGeneration sourceRequest: UUID) async {
        for source in sources.filter({ $0.status == "connected" && $0.capabilities.contains("read") }).prefix(3) {
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            let metadataRequest = try? await service.beginRemoteDirectory(path: ".", project: project, source: source, fence: fence)
            guard let directory = try? await listSourceRoot(project, source, fence),
                  (try? await validateFence(fence)) != nil else { continue }
            // The account check can suspend. Source presence or selection may
            // change during it, so this is the final check before publication.
            guard requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            try? await service.retainRemoteDirectory(directory, path: ".", cursor: nil, request: metadataRequest,
                project: project, source: source, fence: fence)
            guard (try? await validateFence(fence)) != nil else { continue }
            guard !Task.isCancelled, requestGeneration == generation, sourceRequest == sourceGeneration,
                  selectedProjectID == project.id else { return }
            sourceRootPreviews[source.id] = Array(directory.entries.prefix(3))
        }
    }

    #if DEBUG
    /// Isolated renderer fixture. It never installs an account ID or writes to
    /// a service, so production actions cannot mutate live Project data.
    func installPreview(variant: String) {
        previewVariant = variant
        debugOriginalDownload = nil
        debugBeforeRemoteRead = nil
        if variant == "rootFiles" {
            debugBeforeRemoteRead = { try? await Task.sleep(for: .seconds(2)) }
            var failedImageOnce = false
            debugOriginalDownload = { path, progress in
                try await Task.sleep(for: .milliseconds(500))
                if path == "retry-image.png", !failedImageOnce {
                    failedImageOnce = true
                    throw ProjectsWorkspaceError.invalidResponse
                }
                return try await ProjectsWorkspacePreviewFixture.downloadOriginal(path: path, progress: progress)
            }
        }
        if variant == "truncatedConnectedSource" {
            debugOriginalDownload = ProjectsWorkspacePreviewFixture.downloadOriginal(path:progress:)
        }
        generation = UUID()
        accountID = nil
        let state = ProjectsWorkspacePreviewFixture.state(for: variant)
        projects = [state.project]
        selectedProjectID = variant == "landing" ? nil : state.project.id
        installPreviewDetail(variant: variant)
        isLoading = false
        isSaving = false
        errorMessage = nil
    }

    private func installPreviewDetail(variant: String) {
        let state = ProjectsWorkspacePreviewFixture.state(for: variant)
        remoteMetadataOnly = variant == "offlineCachedSource"
        folders = state.folders
        items = state.items
        itemEmbedPreviews = [:]
        sources = state.sources
        settings = ProjectWorkspaceSettings(writeMode: .applyAndShow,
            selectionRequired: false, focusID: nil, focusInstruction: nil)
        readme = state.readme
        sourceRootPreviews = state.rootPreviews
        activeRemoteSourceID = nil
        remoteFilePreviews = [:]
        remotePath = "."
        remoteEntries = []
        remoteText = nil
        remoteEmbed = nil
        remoteError = nil
        isLoadingDetail = false
        isLoadingRemote = false
    }
    #endif
}
