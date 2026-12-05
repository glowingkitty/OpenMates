<!-- figma-visual-proof: not-required — project-file hash opens an existing file fullscreen; no new visuals, verified in the component preview and the real agentic coding recording. -->
<!--
  Native Swift counterparts:
  - apple/OpenMates/Sources/Features/Projects/ProjectsWorkspaceView.swift
  ProjectsPage.svelte
  Projects V1 workspace UI for manually organizing chats, embeds, and uploads.
  Files uploaded here are converted into embeds first and then linked through
  project_items, so project storage follows the same encryption/rendering model
  as the rest of OpenMates.
-->

<script lang="ts">
  import { onMount, setContext, tick } from 'svelte';
  import { pushState, replaceState } from '$app/navigation';
  import { text } from '@repo/ui';
  import { SettingsTabs } from '../settings/elements';
  import UnifiedEmbedPreview from '../embeds/UnifiedEmbedPreview.svelte';
  import EmbedContextMenu from '../embeds/EmbedContextMenu.svelte';
  import CodeEmbedFullscreen from '../embeds/code/CodeEmbedFullscreen.svelte';
  import FileEmbedFullscreen from '../embeds/file/FileEmbedFullscreen.svelte';
  import ImageEmbedFullscreen from '../embeds/images/ImageEmbedFullscreen.svelte';
  import ProjectBrowserItem from './ProjectBrowserItem.svelte';
  import ProjectChatsSection from './ProjectChatsSection.svelte';
  import type { ProjectChatPresentation } from '../../services/projectChatPreviewService';
  import ProjectReadme from './ProjectReadme.svelte';
  import ProjectSpecificationReader from './ProjectSpecificationReader.svelte';
  import SpecificationEmbedPreview from '../embeds/specifications/SpecificationEmbedPreview.svelte';
  import type { SpecificationListItem } from '../embeds/specifications/SpecificationRevision';
  import { projectSpecificationFiles } from './projectSpecificationFiles.svelte';
  import { creationMachineName } from './projectLocationDisplay';
  import ProjectChecksPanel from './ProjectChecksPanel.svelte';
  import ProjectTimelinePanel from './ProjectTimelinePanel.svelte';
  import ProjectCreateFileEntries from './ProjectCreateFileEntries.svelte';
  import { rememberRecentProject } from './projectQuickCreateNavigation';
  import ProjectQuickCreate from './ProjectQuickCreate.svelte';
  import type { TeamViewModel } from '../../services/teamService';
  import ProjectWorkspaceHeader from './ProjectWorkspaceHeader.svelte';
  import ProjectRemotePreviewCard from './ProjectRemotePreviewCard.svelte';
  import TasksPage from '../tasks/TasksPage.svelte';
  import TaskDetailFullscreen from '../tasks/TaskDetailFullscreen.svelte';
  import type { TasksBoardItem, UserTaskViewModel } from '../../services/userTaskService';
  import WorkspaceHomeShell from '../workspace/WorkspaceHomeShell.svelte';
  import WorkspacePromptComposer from '../workspace/WorkspacePromptComposer.svelte';
  import { notificationStore } from '../../stores/notificationStore';
  import { workflowWorkspaceStore } from '../../stores/workflowWorkspaceStore';
  import { readWorkflowFile } from '../../services/workflowFileService';
  import { saveWorkflowToProjectTarget, WorkflowRemoteFilePendingError } from '../../services/projectCreationNavigation';
  import { authStore } from '../../stores/authStore';
  import { panelState } from '../../stores/panelStateStore';
  import { settingsDeepLink } from '../../stores/settingsDeepLinkStore';
  import { userProfile } from '../../stores/userProfile';
  import { getActiveTeamContextSnapshot, isActiveTeamContext, setActiveTeamContext, TEAM_CONTEXT_CHANGED_EVENT } from '../../stores/teamStore';
  import { computeSHA256 } from '../../message_parsing/utils';
  import { normalizeEmbedType as registryNormalizeEmbedType } from '../../data/embedRegistry.generated';
  import { hasFullscreenComponent, loadFullscreenComponent, resolveRegistryKey } from '../../services/embedFullscreenResolver';
  import type { EmbedFullscreenDispatchDetail } from '../../services/embedFullscreenController';
  import { EMBED_CHAT_CONTEXT, EMBED_SOURCE_CHAT_CONTEXT, type EmbedChatContext, type EmbedSourceChatContext } from '../../types/embedFullscreen';
  import {
    createProject,
    deleteProject,
    getProject,
    getProjectContents,
    addExistingTargetToProject,
    listProjectSources,
    ProjectRemoteAccessError,
    readEncryptedProjectFile,
    listProjects,
    peekProjects,
    subscribeProjects,
    getProjectsRefreshError,
    moveProjectItemToFolder,
    requestProjectRemoteAccess,
    transferProjectRemoteEntries,
    updateProjectMetadata,
    uploadFileToProject,
  createProjectDocument,
  createFolder as createProjectFolderRecord,
  type ProjectDocumentKind,
    type ProjectFolderViewModel,
    type ProjectItemViewModel,
    type ProjectSourceViewModel,
    type ProjectViewModel,
    type ProjectRemoteDirectoryEntry,
    type ProjectRemoteDirectoryResult,
    type ProjectRemoteSearchResult,
    type ProjectRemoteTextResult,
  } from '../../services/projectService';
  import {
    PROJECT_PRESENTATION_AVAILABLE, backfillProjectPresentations, saveProjectPresentationByUser,
  } from '../../services/projectPresentationService';
  import { PROJECT_RUST_CORE, decideProject } from '../../services/projectState/decide';
  import {
    buildRemoteFileUploadCandidate,
    buildVirtualRemoteFullscreenDetail,
    classifyRemotePreviewPath,
    normalizeRemoteFilePreview,
    type VirtualRemoteFullscreenDetail,
    type VirtualRemoteFilePreview,
    type ProjectWriteMode,
  } from '../../services/projectRemoteSources';
  import { broadcastProjectFilesChanged, PROJECTS_CHANGED_EVENT } from '../../services/projectBrowserEvents';
  import {
    projectApplicationFolder,
    projectBrowserItemName,
    projectVirtualBreadcrumbs,
    projectVirtualBrowserView,
    type ProjectVirtualFolder,
  } from '../../services/projectBrowserTree';
  import { compareProjectNames, projectChatFolderPath, projectRemoteBrowserRows, projectRemotePageReady } from '../../services/projectChatBrowser';
  import { loadProjectReadme, readConnectedProjectImage, releaseProjectReadmeImages, type ProjectReadmeState } from '../../services/projectReadme';
  import { cleanupStaleConnectedProjectDownloads, downloadConnectedProjectFile } from '../../services/projectRemoteDownload';

  type ProjectTab = 'overview' | 'folders' | 'timeline' | 'tasks';
  // Keep expensive embed previews bounded even when a folder contains thousands of files.
  const FILES_PAGE_SIZE = 48;

  export interface ProjectCreationTarget {
    projectId: string;
    projectName: string;
    folderId?: string | null;
    folderPath?: string | null;
    sourceId?: string | null;
    teamId?: string | null;
  }

  interface PreviewState {
    project: ProjectViewModel;
    /** Several Projects for the home tiles; defaults to `[project]`. */
    projects?: ProjectViewModel[];
    startAtHome?: boolean;
    folders?: ProjectFolderViewModel[];
    items?: ProjectItemViewModel[];
    specifications?: SpecificationListItem[];
    sources?: ProjectSourceViewModel[];
    readme?: ProjectReadmeState;
    tasks?: TasksBoardItem[];
    chatPresentations?: Record<string, ProjectChatPresentation | null>;
    embeds?: Record<string, {
      embedData: Record<string, unknown>;
      decodedContent: Record<string, unknown>;
    }>;
    folderCardContents?: Record<string, Array<{ name: string; kind: 'folder' | 'file'; detail?: string }>>;
    remoteEntries?: ProjectRemoteDirectoryEntry[];
    legacyRemoteEntries?: ProjectRemoteDirectoryEntry[];
  }

  interface Props {
    variant?: 'main' | 'sidebar';
    onNewChat: (target: ProjectCreationTarget) => void;
    onNewPlan: (target: ProjectCreationTarget) => void;
    onNewWorkflow: (target: ProjectCreationTarget) => void;
    previewState?: PreviewState | null;
    initialTab?: ProjectTab;
    quickCreate?: { kind: ProjectDocumentKind | null; onClose: (projectId?: string) => void } | null;
  }

  interface RemotePreviewEntry {
    preview: VirtualRemoteFilePreview;
    readResult: ProjectRemoteTextResult | null;
    canImport: boolean;
    sourceLabel: string;
  }

  type ProjectFileSearchEntry =
    | { kind: 'remote'; sourceId: string; path: string; entryKind: 'file' | 'directory' }
    | { kind: 'item'; item: ProjectItemViewModel }
    | { kind: 'specification'; item: SpecificationListItem }
    | { kind: 'folder'; folder: ProjectFolderViewModel }
    | { kind: 'virtual-folder'; folder: ProjectVirtualFolder };

  interface ProjectContinueItem {
    id: string;
    title: string;
    summary?: string | null;
    badge?: string | null;
    category?: string | null;
    appId?: string | null;
    icon?: string | null;
    source?: 'recent' | 'example';
  }

  interface ProjectInspiration {
    phrase: string;
    title?: string;
  }

  const PROJECTS_ROUTE = '/';
  const PROJECT_ID_HASH_PARAM = 'project-id';
  const PROJECT_FILE_HASH_PARAM = 'project-file';

  let { variant = 'main', onNewChat, onNewPlan, onNewWorkflow, previewState = null, initialTab = 'overview', quickCreate = null }: Props = $props();

  let projects = $state<ProjectViewModel[]>(peekProjects() ?? []);
  let selectedProject = $state<ProjectViewModel | null>(null);
  let projectTaskOverlay = $state<{
    task: UserTaskViewModel;
    canAssignCodex: boolean;
    onTaskChange: (task: UserTaskViewModel) => void;
  } | null>(null);
  let folders = $state<ProjectFolderViewModel[]>([]);
  let items = $state<ProjectItemViewModel[]>([]);
  let sources = $state<ProjectSourceViewModel[]>([]);
  let isLoading = $state(peekProjects() === undefined);
  let isSaving = $state(false);
  let newProjectName = $state('');
  let newProjectWriteMode = $state<ProjectWriteMode | null>(null);
  let pendingProjectName = $state<string | null>(null);
  let uploadInput = $state<HTMLInputElement>();
  let hasLoadError = $state(false);
  let viewMode = $state<'tile' | 'list'>('tile');
  type RemoteTransferMode = 'copy' | 'move';
  type RemoteSelection = { sourceId: string; path: string; kind: 'file' | 'directory' };
  let selectingRemoteEntries = $state(false);
  let selectedRemoteEntries = $state<RemoteSelection[]>([]);
  let stagedRemoteTransfer = $state<{ projectId: string; sourceId: string; paths: string[]; mode: RemoteTransferMode } | null>(null);
  let selectedStoredItems = $state<ProjectItemViewModel[]>([]);
  let stagedStoredTransfer = $state<{ projectId: string; items: ProjectItemViewModel[]; mode: RemoteTransferMode } | null>(null);
  let storedContextMenu = $state<{ x: number; y: number; item: ProjectItemViewModel } | null>(null);
  let remoteTransferBusy = $state(false);
  let remoteContextMenu = $state<{ x: number; y: number; entry: RemoteSelection } | null>(null);
  let currentFolder = $state<ProjectFolderViewModel | null>(null);
  let currentFolderTrail = $state<ProjectFolderViewModel[]>([]);
  let currentFolderHash = $state<string | null>(null);
  let currentVirtualPath = $state<string | null>(null);
  let folderHashes = $state(new Map<string, string>());
  let activeRemoteFullscreen = $state<VirtualRemoteFullscreenDetail | null>(null);
  let activeRemoteGenericFile = $state<{ sourceId: string; path: string; filename: string; sizeBytes?: number } | null>(null);
  let activeRemoteImage = $state<{ sourceId: string; path: string; filename: string; sizeBytes?: number; src: string } | null>(null);
  let remoteDownloadProgress = $state<{ sourceId: string; path: string; downloadedBytes: number; totalBytes: number } | null>(null);
  let remoteDownloadController: AbortController | null = null;
  let remoteImageUrls = $state<Record<string, string>>({});
  let activeStoredFullscreen = $state<EmbedFullscreenDispatchDetail | null>(null);
  let projectHashId = $state<string | null>(null);
  /** File path from the `project-file` hash param, kept until the file has been opened. */
  let pendingProjectFilePath = $state<string | null>(null);
  let activeRemoteSourceId = $state<string | null>(null);
  let remotePath = $state('.');
  let remotePathParts = $derived(remotePath.split('/').filter((part) => part && part !== '.'));
  type RemoteListApp = 'files' | 'code' | 'docs' | 'sheets' | 'images' | 'pdf';
  function remoteListApp(path: string, isDirectory = false): RemoteListApp {
    if (isDirectory) return 'files';
    const name = path.split('/').pop()?.toLowerCase() ?? '';
    if (/\.(png|jpe?g|gif|webp|avif|svg)$/.test(name)) return 'images';
    if (name.endsWith('.pdf')) return 'pdf';
    if (/\.(xlsx?|csv|ods)$/.test(name)) return 'sheets';
    if (/\.(md|mdx|txt|rst|docx?|odt)$/.test(name)) return 'docs';
    if (/\.(py|tsx?|jsx?|mjs|cjs|java|go|rs|rb|sh|css|html|json|ya?ml|toml|sql|swift|kt|xml|plist|entitlements|gradle|php|c|h|cpp|hpp)$/.test(name)
      || /^(dockerfile|makefile|gemfile|rakefile|justfile)$/.test(name)) return 'code';
    return 'files';
  }
  let remoteEntries = $state<ProjectRemoteDirectoryEntry[]>([]);
  let remotePageIndex = $state(0);
  let remotePrefixLoaded = $state(false);
  let remoteLinkOnlyFolder = $state(false);
  let remoteLinkOnlyRoot = $state<string | null>(null);
  let remoteNextCursor = $state<string | null>(null);
  let remoteRootEntries = $state<Record<string, ProjectRemoteDirectoryEntry[]>>({});
  let remoteRootOmitted = $state<Record<string, number>>({});
  let remoteRootPreviewStatus = $state<Record<string, 'loading' | 'unavailable'>>({});
  let rootPrefetchVersion = $state(0);
  let rootPrefetchController: AbortController | null = null;
  let rootPrefetchInFlight = false;
  let rootPrefetchCount = 0;
  let rootPrefetchEpoch = 0;
  const rootPrefetchKeys = new Set<string>();
  let projectSearchResults = $state<ProjectFileSearchEntry[]>([]);
  let projectSearchActive = $state(false);
  let projectSearchLoading = $state(false);
  let projectSearchError = $state('');
  let projectSearchOmitted = $state(0);
  let searchPageIndex = $state(0);
  let projectSearchController: AbortController | null = null;
  let projectSearchTimer: ReturnType<typeof setTimeout> | null = null;
  let projectSearchGeneration = 0;
  let remoteOmittedCount = $state(0);
  let remotePreviewEntries = $state<RemotePreviewEntry[]>([]);
  let remoteError = $state('');
  let remoteNeedsSignIn = $state(false);
  let isRemoteLoading = $state(false);
  let remoteRequestController: AbortController | null = null;
  let remoteRequestGeneration = 0;
  let activeTab = $state<ProjectTab>('overview');
  let readmeState = $state<ProjectReadmeState>({ status: 'loading' });
  let pageDisposed = false;

  function replaceReadmeState(next: ProjectReadmeState): void {
    if (readmeState.status === 'ready' && readmeState.document !== (next.status === 'ready' ? next.document : null)) {
      releaseProjectReadmeImages(readmeState.document);
    }
    readmeState = next;
  }

  function defaultConnectedSource(sourceList: ProjectSourceViewModel[]): ProjectSourceViewModel | null {
    const connected = sourceList.filter((source) => source.status === 'connected');
    return connected.find((source) => source.source_type === 'local_git_repository')
      ?? (connected.length === 1 ? connected[0] : null);
  }
  let folderSearchQuery = $state('');
  let storedPageIndex = $state(0);
  let sortNewestFirst = $state(true);
  let showCreateMenu = $state(false);
  let workspaceWidth = $state(0);
  let projectMainElement = $state<HTMLElement>();
  let autoBrowsedProjectId: string | null = null;
  let viewerSplitOpen = $derived(!activeStoredFullscreen?.openInEditMode && workspaceWidth >= 1024 && (!!activeRemoteFullscreen || !!activeRemoteGenericFile || !!activeRemoteImage || !!activeStoredFullscreen));

  $effect(() => {
    if (activeTab !== 'tasks') projectTaskOverlay = null;
  });

  // Open the connected repository directly; its directory is the Files view.
  $effect(() => {
    if (activeTab !== 'folders' || !selectedProject || activeRemoteSourceId || currentFolder || currentVirtualPath) return;
    if (!previewState && !$userProfile.user_id) return;
    if (autoBrowsedProjectId === selectedProject.project_id) return;
    const source = defaultConnectedSource(sources) ?? (sources.length === 1 && sources[0].status === 'offline' ? sources[0] : null);
    if (source) {
      autoBrowsedProjectId = selectedProject.project_id;
      void browseRemoteSource(source);
    }
  });

  $effect(() => {
    void rootPrefetchVersion;
    const project = selectedProject;
    const ownerId = $userProfile.user_id;
    if (activeTab !== 'folders' || !project || (!previewState?.remoteEntries && !previewState?.legacyRemoteEntries && !ownerId) || rootPrefetchInFlight) return;
    const autoSource = defaultConnectedSource(sources);
    const remaining = Math.max(0, 12 - rootPrefetchCount);
    const candidates = sources.filter((source) => source.status === 'connected'
      && (activeRemoteSourceId === null || source.source_id !== autoSource?.source_id)
      && !rootPrefetchKeys.has(`${project.project_id}:${source.source_id}`)).slice(0, remaining);
    if (candidates.length === 0) return;
    for (const source of candidates) rootPrefetchKeys.add(`${project.project_id}:${source.source_id}`);
    rootPrefetchCount += candidates.length;
    void prefetchRemoteRoots(project, ownerId, candidates);
  });

  $effect(() => {
    if (!viewerSplitOpen || activeTab !== 'folders') return;
    const frame = requestAnimationFrame(() => {
      const actions = projectMainElement?.querySelector<HTMLElement>('[data-testid="project-folder-actions"]');
      if (!actions || !projectMainElement) return;
      projectMainElement.scrollTop += actions.getBoundingClientRect().top
        - projectMainElement.getBoundingClientRect().top - 12;
    });
    return () => cancelAnimationFrame(frame);
  });

  setContext<EmbedChatContext>(EMBED_CHAT_CONTEXT, {
    get showChatButton() { return false; },
    get isSplitPane() { return viewerSplitOpen; },
    get presentedEmbedId() { return activeRemoteFullscreen?.embedId ?? activeStoredFullscreen?.embedId ?? null; },
    get resolvedEmbedId() { return activeRemoteFullscreen?.embedId ?? activeStoredFullscreen?.embedId ?? null; },
    onShowChat: () => undefined,
  });

  setContext<EmbedSourceChatContext>(EMBED_SOURCE_CHAT_CONTEXT, {
    chatId: null,
    get canStartFollowup() { return activeStoredFullscreen ? $authStore.isAuthenticated : undefined; },
    get followupEmbedId() { return activeStoredFullscreen?.embedId; },
    get followupEmbedType() { return activeStoredFullscreen?.embedType; },
    get followupProject() {
      const project = selectedProject;
      return project && activeStoredFullscreen?.projectId === project.project_id
        ? { projectId: project.project_id, projectName: project.name }
        : undefined;
    },
  });

  let sortedProjects = $derived([...projects].sort((a, b) => (b.encrypted.created_at || 0) - (a.encrypted.created_at || 0)));
  let recentProjects = $derived(sortedProjects.slice(0, 8));
  let greetingName = $derived($userProfile.username || 'there');
  let virtualBrowserView = $derived(projectVirtualBrowserView(items, currentVirtualPath));
  let virtualFolderTrail = $derived(projectVirtualBreadcrumbs(currentVirtualPath));
  let browserFolders = $derived(!activeRemoteSourceId && currentVirtualPath === null
    ? folders.filter((folder) => (folder.parentHash ?? null) === currentFolderHash)
    : []);
  let browserVirtualFolders = $derived(!activeRemoteSourceId && currentFolderHash === null ? virtualBrowserView.folders : []);
  let browserItems = $derived(activeRemoteSourceId ? [] : currentFolderHash === null
    ? virtualBrowserView.items
    : items.filter((item) => (item.encrypted.hashed_folder_id ?? null) === currentFolderHash));
  const specificationFiles = projectSpecificationFiles(
    () => activeTab === 'folders' ? selectedProject : null,
    () => previewState ? previewState.specifications ?? [] : null,
  );
  let openSpecificationId = $state<string | null>(null);
  $effect(() => {
    if (activeTab !== 'folders') openSpecificationId = null;
  });

  let atFilesRoot = $derived(!activeRemoteSourceId && currentFolderHash === null && currentVirtualPath === null);
  let browserSpecifications = $derived(atFilesRoot ? specificationFiles.items : []);
  let browserSources = $derived(!activeRemoteSourceId && currentFolderHash === null && currentVirtualPath === null ? sources : []);
  // A categorised Project uses its category's chat gradient (empty appId skips the
  // Projects app gradient); without a category the tile keeps the Projects look.
  function projectTile(project: ProjectViewModel): ProjectContinueItem {
    const category = project.category || '';
    const icon = project.icon && project.icon !== 'folder' ? project.icon : (category ? '' : 'folder');
    return {
      id: project.project_id,
      title: project.name || 'Untitled project',
      summary: project.description || null,
      category: category || 'productivity',
      appId: category ? '' : 'projects',
      icon,
      source: 'recent',
    };
  }
  let projectLandingItems = $derived<ProjectContinueItem[]>(recentProjects.map(projectTile));
  // Start-screen end-of-row actions (same pattern as Apps and Workflows, TASK-1321):
  // "Show all projects" opens the shell's all-items grid; "Search" opens it with a filter.
  let showAllProjects = $state(false);
  let projectSearchOpen = $state(false);
  let projectSearchQuery = $state('');
  let projectSearchInput = $state<HTMLInputElement | null>(null);
  let normalizedProjectSearch = $derived(projectSearchQuery.trim().toLocaleLowerCase());
  let allProjectItems = $derived<ProjectContinueItem[]>(sortedProjects
    .filter((project) => !normalizedProjectSearch || (project.name || 'Untitled project').toLocaleLowerCase().includes(normalizedProjectSearch))
    .map(projectTile));
  let projectTabs = $derived([
    { id: 'overview', icon: 'project', label: 'Overview' },
    { id: 'folders', icon: 'files', label: 'Files' },
    { id: 'timeline', icon: 'time', label: $text('projects.timeline_tab') },
    { id: 'tasks', icon: 'projectmanagement', label: 'Tasks' },
  ]);
  let normalizedFolderSearch = $derived(folderSearchQuery.trim().toLocaleLowerCase());
  let visibleBrowserFolders = $derived(sortEntries(
    browserFolders.filter((folder) => !normalizedFolderSearch || (folder.name || 'Untitled folder').toLocaleLowerCase().includes(normalizedFolderSearch)),
    (folder) => folder.encrypted.updated_at || folder.encrypted.created_at,
    (folder) => folder.name || 'Untitled folder',
  ));
  let visibleVirtualFolders = $derived(sortEntries(
    browserVirtualFolders.filter((folder) => !normalizedFolderSearch || folder.name.toLocaleLowerCase().includes(normalizedFolderSearch)),
    (folder) => virtualFolderTimestamp(folder),
    (folder) => folder.name,
  ));
  let visibleBrowserItems = $derived(sortEntries(
    browserItems.filter((item) => !normalizedFolderSearch || projectBrowserItemName(item).toLocaleLowerCase().includes(normalizedFolderSearch)),
    (item) => item.encrypted.updated_at || item.encrypted.created_at,
    projectBrowserItemName,
  ));
  let visibleBrowserSources = $derived(sortEntries(
    browserSources.filter((source) => !normalizedFolderSearch || (source.displayName || source.source_id).toLocaleLowerCase().includes(normalizedFolderSearch)),
    (source) => source.encrypted.updated_at || source.encrypted.created_at,
    (source) => source.displayName || source.source_id,
  ));
  let visibleBrowserSpecifications = $derived(sortEntries(
    browserSpecifications.filter((item) => !normalizedFolderSearch || item.title.toLocaleLowerCase().includes(normalizedFolderSearch)),
    (item) => Date.parse(item.updatedAt) / 1000 || 0,
    (item) => item.title,
  ));
  let matchingSpecifications = $derived<ProjectFileSearchEntry[]>(specificationFiles.items
    .filter((item) => item.title.toLocaleLowerCase().includes(normalizedFolderSearch))
    .map((item) => ({ kind: 'specification', item })));
  let searchResultsWithSpecifications = $derived([...projectSearchResults, ...matchingSpecifications]);
  let currentSearchResults = $derived(searchResultsWithSpecifications.filter(isCurrentFolderSearchResult));
  let acrossSearchResults = $derived(searchResultsWithSpecifications.filter((entry) => !isCurrentFolderSearchResult(entry)));
  let orderedSearchResults = $derived([...currentSearchResults, ...acrossSearchResults]);
  let searchPageResults = $derived(orderedSearchResults.slice(searchPageIndex * FILES_PAGE_SIZE, (searchPageIndex + 1) * FILES_PAGE_SIZE));
  let searchPageCurrent = $derived(searchPageResults.filter(isCurrentFolderSearchResult));
  let searchPageAcross = $derived(searchPageResults.filter((entry) => !isCurrentFolderSearchResult(entry)));
  let storedEntryCount = $derived(visibleBrowserFolders.length + visibleVirtualFolders.length + visibleBrowserItems.length + visibleBrowserSources.length + visibleBrowserSpecifications.length);
  $effect(() => {
    if (storedPageIndex > 0 && storedPageIndex * FILES_PAGE_SIZE >= storedEntryCount) {
      storedPageIndex = Math.max(0, Math.ceil(storedEntryCount / FILES_PAGE_SIZE) - 1);
    }
  });
  let storedPageStart = $derived(storedPageIndex * FILES_PAGE_SIZE);
  let pageBrowserFolders = $derived(pageEntries(visibleBrowserFolders, storedPageStart, 0));
  let pageVirtualFolders = $derived(pageEntries(visibleVirtualFolders, storedPageStart, visibleBrowserFolders.length));
  let pageBrowserItems = $derived(pageEntries(visibleBrowserItems, storedPageStart, visibleBrowserFolders.length + visibleVirtualFolders.length));
  let pageBrowserSources = $derived(pageEntries(visibleBrowserSources, storedPageStart, visibleBrowserFolders.length + visibleVirtualFolders.length + visibleBrowserItems.length));
  let pageSpecifications = $derived(pageEntries(visibleBrowserSpecifications, storedPageStart,
    visibleBrowserFolders.length + visibleVirtualFolders.length + visibleBrowserItems.length + visibleBrowserSources.length));
  let activeRemoteSource = $derived(sources.find((source) => source.source_id === activeRemoteSourceId) ?? null);
  let projectMachineName = $derived(creationMachineName(sources));
  let remoteBrowserRows = $derived(activeRemoteSourceId ? projectRemoteBrowserRows(items, folders, folderHashes, activeRemoteSourceId, remotePath, remoteEntries, specificationFiles.items) : []);
  // Before the cursor is exhausted, a chat-derived folder may coincide with an
  // unfetched remote directory. Report the known prefix rather than double-count it.
  let remoteEntryCount = $derived(remoteBrowserRows.length);
  let remoteEntryCountLabel = $derived(`${remoteEntryCount}${remoteNextCursor || remoteOmittedCount ? '+' : ''}`);
  let remoteHasNextPage = $derived(!!remoteNextCursor || (remotePageIndex + 1) * FILES_PAGE_SIZE < remoteBrowserRows.length);
  let activeRemoteImportEntry = $derived(remotePreviewEntries.find((entry) =>
    entry.preview.embed.embed_id === activeRemoteFullscreen?.embedId && entry.canImport
    && entry.readResult && !entry.preview.embed.content.safety_flags.includes('truncated')
    && entry.preview.embed.content.preview_policy !== 'unsupported_binary') ?? null);

  async function importActiveRemotePreview(): Promise<void> {
    if (!activeRemoteImportEntry || isSaving) return;
    await handleUploadRemotePreview(activeRemoteImportEntry);
  }
  let visibleRemoteRows = $derived(remoteBrowserRows.slice(remotePageIndex * FILES_PAGE_SIZE, (remotePageIndex + 1) * FILES_PAGE_SIZE)
    .filter((row) => (!remoteNextCursor || compareProjectNames(row.name, remoteNextCursor) <= 0)
      && (!normalizedFolderSearch || row.name.toLocaleLowerCase().includes(normalizedFolderSearch))));

  function pageEntries<T>(entries: T[], start: number, preceding: number): T[] {
    return entries.slice(Math.max(0, start - preceding), Math.max(0, start + FILES_PAGE_SIZE - preceding));
  }

  function directParentPath(path: string): string {
    const parts = path.split('/').filter(Boolean);
    return parts.length > 1 ? parts.slice(0, -1).join('/') : '.';
  }

  function isCurrentFolderSearchResult(entry: ProjectFileSearchEntry): boolean {
    if (entry.kind === 'remote') {
      return entry.sourceId === activeRemoteSourceId && directParentPath(entry.path) === remotePath;
    }
    if (entry.kind === 'specification') return atFilesRoot || !!activeRemoteSourceId && remotePath === '.';
    if (activeRemoteSourceId) return entry.kind === 'item' && projectChatFolderPath(entry.item, activeRemoteSourceId, folders, folderHashes) === remotePath;
    if (entry.kind === 'folder') return currentVirtualPath === null && (entry.folder.parentHash ?? null) === currentFolderHash;
    if (entry.kind === 'virtual-folder') return currentFolderHash === null && directParentPath(entry.folder.path) === (currentVirtualPath ?? '.');
    if (currentFolderHash !== null) return (entry.item.encrypted.hashed_folder_id ?? null) === currentFolderHash;
    if (entry.item.encrypted.hashed_folder_id) return false;
    const applicationFolder = projectApplicationFolder(entry.item);
    if (applicationFolder) return applicationFolder === currentVirtualPath;
    const path = entry.item.metadata.source === 'hosted_project_file' && typeof entry.item.metadata.path === 'string'
      ? entry.item.metadata.path : null;
    return path ? directParentPath(path) === (currentVirtualPath ?? '.') : currentVirtualPath === null;
  }

  function searchResultName(entry: ProjectFileSearchEntry): string {
    if (entry.kind === 'remote') return entry.path.split('/').at(-1) || entry.path;
    if (entry.kind === 'folder') return entry.folder.name || 'Untitled folder';
    if (entry.kind === 'virtual-folder') return entry.folder.name;
    if (entry.kind === 'specification') return entry.item.title;
    return projectBrowserItemName(entry.item);
  }

  function searchResultKey(entry: ProjectFileSearchEntry): string {
    if (entry.kind === 'remote') return `remote:${entry.sourceId}:${entry.path}`;
    if (entry.kind === 'folder') return `folder:${entry.folder.folder_id}`;
    if (entry.kind === 'virtual-folder') return `virtual:${entry.folder.path}`;
    if (entry.kind === 'specification') return `specification:${entry.item.id}`;
    return `item:${entry.item.project_item_id}`;
  }

  function cancelProjectSearch(clear = true): void {
    if (projectSearchTimer !== null) clearTimeout(projectSearchTimer);
    projectSearchTimer = null;
    projectSearchController?.abort();
    projectSearchController = null;
    projectSearchGeneration += 1;
    projectSearchLoading = false;
    if (!clear) return;
    projectSearchActive = false;
    projectSearchResults = [];
    projectSearchError = '';
    projectSearchOmitted = 0;
    searchPageIndex = 0;
  }

  function handleFolderSearchInput(): void {
    cancelProjectSearch();
    storedPageIndex = 0;
    if (!folderSearchQuery.trim()) return;
    // One search after typing pauses avoids a remote request for every keystroke.
    projectSearchTimer = setTimeout(() => void searchProjectFiles(), 600);
  }

  function localProjectSearchResults(query: string): ProjectFileSearchEntry[] {
    const found: ProjectFileSearchEntry[] = [];
    for (const folder of folders) {
      if ((folder.name || 'Untitled folder').toLocaleLowerCase().includes(query)) found.push({ kind: 'folder', folder });
    }
    const virtualFolders = new Map<string, ProjectVirtualFolder>();
    for (const item of items) {
      if (projectBrowserItemName(item).toLocaleLowerCase().includes(query)) found.push({ kind: 'item', item });
      if (item.metadata.source !== 'hosted_project_file' || typeof item.metadata.path !== 'string') continue;
      const parts = item.metadata.path.split('/');
      if (parts.some((part) => !part || part === '.' || part === '..') || parts.length > 64) continue;
      for (let index = 0; index < parts.length - 1; index += 1) {
        const name = parts[index];
        if (!name?.toLocaleLowerCase().includes(query)) continue;
        const path = parts.slice(0, index + 1).join('/');
        virtualFolders.set(path, { name, path });
      }
    }
    for (const folder of virtualFolders.values()) found.push({ kind: 'virtual-folder', folder });
    return found;
  }

  async function searchProjectFiles(): Promise<void> {
    const project = selectedProject;
    const query = folderSearchQuery.trim();
    if (!project || !query) { cancelProjectSearch(); return; }
    cancelProjectSearch();
    const generation = projectSearchGeneration;
    const controller = new AbortController();
    projectSearchController = controller;
    projectSearchActive = true;
    projectSearchLoading = true;
    remoteNeedsSignIn = false;
    projectSearchResults = localProjectSearchResults(query.toLocaleLowerCase());
    storedPageIndex = 0;
    const remoteSources = sources.filter((source) => source.status === 'connected');
    try {
      for (let offset = 0; offset < remoteSources.length; offset += 2) {
        if (controller.signal.aborted) return;
        const batch = await Promise.allSettled(remoteSources.slice(offset, offset + 2).map(async (source) => {
          if (previewState?.remoteEntries || previewState?.legacyRemoteEntries) {
            const matches = (previewState.remoteEntries ?? previewState.legacyRemoteEntries ?? [])
              .filter((entry) => entry.path.split('/').at(-1)?.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
              .sort((left, right) => {
                const leftCurrent = source.source_id === activeRemoteSourceId && directParentPath(left.path) === remotePath;
                const rightCurrent = source.source_id === activeRemoteSourceId && directParentPath(right.path) === remotePath;
                return Number(rightCurrent) - Number(leftCurrent) || left.path.localeCompare(right.path);
              });
            return { source, result: { matches: matches.slice(0, 100).map((entry) => ({ path: entry.path, kind: entry.kind })), omitted: Math.max(0, matches.length - 100), excluded: 0 } as ProjectRemoteSearchResult };
          }
          return { source, result: await requestProjectRemoteAccess<ProjectRemoteSearchResult>(
            project, source,
            { ownerId: $userProfile.user_id || '', teamId: getActiveTeamContextSnapshot().teamId },
            'search', { query, target: 'files', mode: 'literal', path: '.', max_results: 100,
              ...(source.source_id === activeRemoteSourceId && remotePath !== '.' ? { priority_path: remotePath } : {}) }, controller.signal,
          ) };
        }));
        if (controller.signal.aborted || generation !== projectSearchGeneration || selectedProject?.project_id !== project.project_id) return;
        const found = new Map(projectSearchResults.map((entry) => [searchResultKey(entry), entry]));
        for (const settled of batch) {
          if (settled.status === 'rejected') {
            if (!(settled.reason instanceof DOMException && settled.reason.name === 'AbortError')) {
              projectSearchError = 'Some connected sources could not be searched.';
              if (settled.reason instanceof ProjectRemoteAccessError && settled.reason.code === 'requester_device_identity_unavailable') remoteNeedsSignIn = true;
            }
            continue;
          }
          projectSearchOmitted += settled.value.result.omitted;
          for (const match of settled.value.result.matches) {
            const entry: ProjectFileSearchEntry = { kind: 'remote', sourceId: settled.value.source.source_id,
              path: match.path, entryKind: match.kind ?? 'file' };
            found.set(searchResultKey(entry), entry);
          }
        }
        projectSearchResults = [...found.values()].sort((left, right) => searchResultName(left).localeCompare(searchResultName(right)));
      }
    } finally {
      if (generation === projectSearchGeneration) {
        projectSearchLoading = false;
        projectSearchController = null;
      }
    }
  }

  async function scrollToFilesStart(): Promise<void> {
    await tick();
    projectMainElement?.querySelector<HTMLElement>('[data-testid="project-browser-list"]')?.scrollIntoView({ block: 'start' });
  }

  function showStoredPage(index: number): void {
    if (index < 0 || index * FILES_PAGE_SIZE >= storedEntryCount) return;
    storedPageIndex = index;
    void scrollToFilesStart();
  }

  async function showRemotePage(index: number): Promise<void> {
    if (!activeRemoteSource || isRemoteLoading || index < 0 || (index > remotePageIndex && !remoteHasNextPage)) return;
    await browseRemoteSource(activeRemoteSource, remotePath, index, true);
    await scrollToFilesStart();
  }

  function virtualFolderTimestamp(folder: ProjectVirtualFolder): number {
    const prefix = `${folder.path}/`;
    return items.reduce((latest, item) => {
      const path = typeof item.metadata.path === 'string' ? item.metadata.path : '';
      if (!path.startsWith(prefix)) return latest;
      return Math.max(latest, item.encrypted.updated_at || item.encrypted.created_at || 0);
    }, 0);
  }

  function sortEntries<T>(entries: T[], timestamp: (entry: T) => number, label: (entry: T) => string): T[] {
    return [...entries].sort((a, b) => {
      const byTime = timestamp(b) - timestamp(a);
      if (byTime !== 0) return sortNewestFirst ? byTime : -byTime;
      return label(a).localeCompare(label(b));
    });
  }

  function remoteFileSizeLabel(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }

  function remoteFolderStatus(entry: Pick<ProjectRemoteDirectoryEntry,
    'childFileCount' | 'childFolderCount' | 'childFileSizeBytes' | 'childSummaryTruncated'>): string {
    if (entry.childFileCount === undefined) return 'Contents unavailable';
    const approximate = entry.childSummaryTruncated ? 'At least ' : '';
    const files = `${approximate}${entry.childFileCount} ${entry.childFileCount === 1 ? 'file' : 'files'}`;
    const folders = entry.childFolderCount ? `, ${entry.childFolderCount} ${entry.childFolderCount === 1 ? 'folder' : 'folders'}` : '';
    const size = entry.childFileSizeBytes === undefined ? '' : ` · ${entry.childSummaryTruncated ? 'at least ' : ''}${remoteFileSizeLabel(entry.childFileSizeBytes)} in files`;
    return `${files}${folders}${size}`;
  }

  function remoteRootStatus(sourceId: string): string {
    const entries = remoteRootEntries[sourceId];
    if (!entries) return remoteRootPreviewStatus[sourceId] === 'loading' ? 'Loading folder preview…'
      : remoteRootPreviewStatus[sourceId] === 'unavailable' ? 'Contents unavailable' : 'Open to view contents';
    const files = entries.filter((entry) => entry.kind === 'file');
    return remoteFolderStatus({
      childFileCount: files.length,
      childFolderCount: entries.filter((entry) => entry.kind === 'directory').length,
      childFileSizeBytes: files.every((entry) => entry.sizeBytes !== undefined)
        ? files.reduce((total, entry) => total + (entry.sizeBytes ?? 0), 0) : undefined,
      childSummaryTruncated: (remoteRootOmitted[sourceId] ?? 0) > 0,
    });
  }

  function remoteRootChildren(sourceId: string): ProjectRemoteDirectoryEntry[] {
    return [...(remoteRootEntries[sourceId] ?? [])]
      .sort((a, b) => a.kind === b.kind ? a.path.localeCompare(b.path) : a.kind === 'directory' ? -1 : 1)
      .slice(0, 3);
  }

  function folderCardEntries(folder: ProjectFolderViewModel): Array<{ name: string; kind: 'folder' | 'file'; detail: string }> {
    const previewEntries = previewState?.folderCardContents?.[folder.folder_id];
    if (previewEntries) return previewEntries.map((entry) => ({ ...entry, detail: entry.detail || (entry.kind === 'folder' ? 'Folder' : 'File') }));
    const folderHash = folderHashes.get(folder.folder_id);
    if (!folderHash) return [];
    const childFolders = folders
      .filter((candidate) => candidate.parentHash === folderHash)
      .map((candidate) => ({ name: candidate.name || 'Untitled folder', kind: 'folder' as const, detail: 'Folder' }));
    const childItems = items
      .filter((item) => (item.encrypted.hashed_folder_id ?? null) === folderHash)
      .map((item) => ({
        name: projectBrowserItemName(item),
        kind: 'file' as const,
        detail: typeof item.metadata.size_label === 'string' ? item.metadata.size_label : item.item_type,
      }));
    return [...childFolders, ...childItems];
  }

  const PROJECT_SELECTED_EVENT = 'openmates-project-selected';

  function stripHashPrefix(hash: string): string {
    if (!hash) return '';
    return hash.startsWith('#/') ? hash.slice(2) : hash.replace(/^#/, '');
  }

  function parseHashParams(hash: string): URLSearchParams {
    const fragment = stripHashPrefix(hash);
    if (!fragment || fragment === 'settings' || fragment.startsWith('settings/')) {
      return new URLSearchParams();
    }
    return new URLSearchParams(fragment);
  }

  function serializeHashParams(params: URLSearchParams): string {
    const pairs: string[] = [];
    params.forEach((value, key) => {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value).replace(/%2F/g, '/').replace(/%3A/g, ':')}`);
    });
    return pairs.length > 0 ? `#${pairs.join('&')}` : '';
  }

  function readProjectHashId(hash: string): string | null {
    return parseHashParams(hash).get(PROJECT_ID_HASH_PARAM)?.trim() || null;
  }

  function readProjectHashFile(hash: string): string | null {
    return parseHashParams(hash).get(PROJECT_FILE_HASH_PARAM)?.trim() || null;
  }

  function syncProjectHashFromLocation(): void {
    projectHashId = readProjectHashId(window.location.hash);
    pendingProjectFilePath = readProjectHashFile(window.location.hash);
  }

  /** Opens the file named by the `project-file` hash once its Project is loaded, then drops the param. */
  async function consumePendingProjectFile(): Promise<void> {
    const path = pendingProjectFilePath;
    const project = selectedProject;
    if (!path || !project || project.project_id !== projectHashId) return;
    const item = items.find((candidate) => candidate.metadata.source === 'hosted_project_file' && candidate.metadata.path === path);
    if (!item) return;
    pendingProjectFilePath = null;
    const params = parseHashParams(window.location.hash);
    params.delete(PROJECT_FILE_HASH_PARAM);
    replaceState(`${PROJECTS_ROUTE}${serializeHashParams(params)}`, {});
    const parent = directParentPath(path);
    activeRemoteSourceId = null;
    currentFolder = null;
    currentFolderTrail = [];
    currentFolderHash = null;
    currentVirtualPath = parent === '.' ? null : parent;
    activeTab = 'folders';
    const resolved = await loadProjectEmbed(item);
    if (!resolved || selectedProject?.project_id !== project.project_id) return;
    const type = String(resolved.decodedContent.type || item.metadata.embed_type || 'code');
    openStoredFullscreen({
      embedId: item.target_id,
      projectId: project.project_id,
      teamId: project.teamId,
      embedData: resolved.embedData,
      decodedContent: resolved.decodedContent,
      embedType: type,
      attrs: { type, contentRef: `embed:${item.target_id}`, status: 'finished' },
      hasChatContext: false,
    });
  }

  function projectStateHash(projectId: string | null, baseHash = ''): string {
    const params = parseHashParams(baseHash);
    params.delete('workflows');
    params.delete('projects');
    params.delete('tasks');
    params.delete('workflow-id');
    params.delete('workflow-tab');
    params.delete('run-id');
    params.delete('task-id');
    params.delete(PROJECT_ID_HASH_PARAM);
    if (projectId) {
      const routeParams = new URLSearchParams();
      routeParams.set(PROJECT_ID_HASH_PARAM, projectId);
      params.forEach((value, key) => routeParams.append(key, value));
      return serializeHashParams(routeParams);
    }
    const preservedHash = serializeHashParams(params);
    return `#projects${preservedHash ? `&${preservedHash.slice(1)}` : ''}`;
  }

  function projectStateHref(projectId: string): string {
    return `${PROJECTS_ROUTE}${projectStateHash(projectId)}`;
  }

  function setProjectUrlState(projectId: string | null, replaceHistory = false): void {
    const nextHash = projectStateHash(projectId, window.location.hash);
    projectHashId = readProjectHashId(nextHash);
    if (window.location.pathname === PROJECTS_ROUTE && window.location.hash === nextHash) return;
    if (replaceHistory) {
      replaceState(`${PROJECTS_ROUTE}${nextHash}`, {});
    } else {
      pushState(`${PROJECTS_ROUTE}${nextHash}`, {});
    }
  }

  function broadcastProjectSelected(project: ProjectViewModel): void {
    rememberRecentProject($userProfile.user_id, project.project_id);
    window.dispatchEvent(new CustomEvent<ProjectViewModel>(PROJECT_SELECTED_EVENT, { detail: project }));
  }

  async function refreshProjects(): Promise<void> {
    const context = getActiveTeamContextSnapshot();
    isLoading = peekProjects() === undefined;
    try {
      hasLoadError = false;
      const loaded = await listProjects({ teamId: context.teamId });
      if (pageDisposed || !isActiveTeamContext(context.teamId, context.epoch)) return;
      projects = loaded;
      if (selectedProject) {
        const current = projects.find((project) => project.project_id === selectedProject?.project_id);
        if (current) selectedProject = current;
        else clearSelectedProject();
      }
      void backfillProjectPresentations(loaded, (updated) => {
        if (pageDisposed || !isActiveTeamContext(context.teamId, context.epoch)) return;
        updateProjectInList(updated);
        if (selectedProject?.project_id === updated.project_id) selectedProject = updated;
      }).catch((error) => console.error('[ProjectsPage] Project presentation backfill failed:', error));
    } catch (error) {
      if (pageDisposed || !isActiveTeamContext(context.teamId, context.epoch)) return;
      hasLoadError = true;
      console.error('[ProjectsPage] Failed to load projects:', error);
      notificationStore.error('Failed to load projects');
    } finally {
      if (isActiveTeamContext(context.teamId, context.epoch)) isLoading = false;
    }
  }

  async function refreshSelectedProject(): Promise<void> {
    if (!selectedProject) {
      folders = [];
      items = [];
      sources = [];
      currentFolder = null;
      currentFolderTrail = [];
      currentFolderHash = null;
      currentVirtualPath = null;
      folderHashes = new Map();
      replaceReadmeState({ status: 'loading' });
      resetRemoteBrowser();
      return;
    }
    const project = selectedProject;
    const context = getActiveTeamContextSnapshot();
    replaceReadmeState({ status: 'loading' });
    const [contents, projectSources] = await Promise.all([
      getProjectContents(project),
      listProjectSources(project),
    ]);
    if (selectedProject?.project_id !== project.project_id || !isActiveTeamContext(context.teamId, context.epoch)) return;
    folders = contents.folders;
    items = contents.items;
    sources = projectSources;
    folderHashes = new Map(await Promise.all(contents.folders.map(async (folder) => [folder.folder_id, await computeSHA256(folder.folder_id)] as const)));
    if (currentFolder && !contents.folders.some((folder) => folder.folder_id === currentFolder?.folder_id)) {
      currentFolder = null;
      currentFolderTrail = [];
      currentFolderHash = null;
    }
    const loadedReadme = await loadProjectReadme({
      project,
      items: contents.items,
      sources: projectSources,
      remoteContext: {
        ownerId: $userProfile.user_id || '',
        teamId: project.teamId,
      },
    });
    if (pageDisposed || selectedProject?.project_id !== project.project_id || !isActiveTeamContext(context.teamId, context.epoch)) {
      if (loadedReadme.status === 'ready') releaseProjectReadmeImages(loadedReadme.document);
      return;
    }
    replaceReadmeState(loadedReadme);
  }

  async function retryProjectReadme(): Promise<void> {
    try {
      await refreshSelectedProject();
    } catch (error) {
      console.error('[ProjectsPage] Failed to retry the project overview:', error);
      replaceReadmeState({ status: 'error', message: 'Could not load the project overview. Please try again.' });
    }
  }

  function clearSelectedProject(): void {
    selectedProject = null;
    projectTaskOverlay = null;
    folders = [];
    items = [];
    sources = [];
    currentFolder = null;
    currentFolderTrail = [];
    currentFolderHash = null;
    currentVirtualPath = null;
    folderHashes = new Map();
    activeTab = 'overview';
    replaceReadmeState({ status: 'loading' });
    resetRemoteBrowser();
  }

  async function selectProject(project: ProjectViewModel, updateHash = true): Promise<void> {
    if (project.teamId !== getActiveTeamContextSnapshot().teamId) return;
    selectedProject = project;
    openSpecificationId = null;
    projectTaskOverlay = null;
    activeTab = 'overview';
    currentFolder = null;
    currentFolderTrail = [];
    currentFolderHash = null;
    currentVirtualPath = null;
    resetRemoteBrowser();
    broadcastProjectSelected(project);
    if (updateHash) setProjectUrlState(project.project_id);
    if (variant === 'sidebar') panelState.closeChats();
    await refreshSelectedProject();
  }

  async function selectProjectById(projectId: string, updateHash = true): Promise<void> {
    const context = getActiveTeamContextSnapshot();
    const project = projects.find((candidate) => candidate.project_id === projectId);
    if (project) {
      await selectProject(project, updateHash);
      return;
    }

    try {
      const loadedProject = await getProject(projectId);
      if (!isActiveTeamContext(context.teamId, context.epoch)) return;
      projects = [loadedProject, ...projects.filter((candidate) => candidate.project_id !== projectId)];
      await selectProject(loadedProject, updateHash);
    } catch (error) {
      if (!isActiveTeamContext(context.teamId, context.epoch)) return;
      console.error('[ProjectsPage] Failed to open project from hash:', error);
      notificationStore.error('Failed to open project');
      if (!updateHash) {
        clearSelectedProject();
        setProjectUrlState(null, true);
      }
    }
  }

  function openProjectsHome(): void {
    closeAllProjects();
    clearSelectedProject();
    setProjectUrlState(null);
  }

  function openAllProjects(): void {
    showAllProjects = true;
  }

  function openProjectSearch(): void {
    showAllProjects = true;
    projectSearchOpen = true;
    void tick().then(() => projectSearchInput?.focus());
  }

  function closeAllProjects(): void {
    showAllProjects = false;
    projectSearchOpen = false;
    projectSearchQuery = '';
  }

  async function openProjectFromCard(item: ProjectContinueItem): Promise<void> {
    await selectProjectById(item.id);
  }

  function requestProjectCreation(): void {
    const name = newProjectName.trim();
    if (!name || isSaving) return;
    pendingProjectName = name;
    newProjectWriteMode = null;
  }

  function cancelProjectCreation(): void {
    pendingProjectName = null;
    newProjectWriteMode = null;
  }

  async function handleCreateProject(): Promise<void> {
    const name = pendingProjectName?.trim() ?? '';
    if (!name || !newProjectWriteMode || isSaving) return;
    const context = getActiveTeamContextSnapshot();
    isSaving = true;
    try {
      const project = await createProject(name, newProjectWriteMode, { teamId: context.teamId });
      if (!isActiveTeamContext(context.teamId, context.epoch)) return;
      projects = [project, ...projects.filter((candidate) => candidate.project_id !== project.project_id)];
      selectedProject = project;
      currentFolder = null;
      currentFolderTrail = [];
      currentFolderHash = null;
      currentVirtualPath = null;
      folders = [];
      items = [];
      sources = [];
      newProjectName = '';
      newProjectWriteMode = null;
      pendingProjectName = null;
      setProjectUrlState(project.project_id);
      broadcastProjectFilesChanged(project.project_id);
      broadcastProjectSelected(project);
      notificationStore.success($text('projects.created_in_cloud'));
    } catch (error) {
      if (!isActiveTeamContext(context.teamId, context.epoch)) return;
      console.error('[ProjectsPage] Failed to create project:', error);
      notificationStore.error('Failed to create project');
    } finally {
      if (isActiveTeamContext(context.teamId, context.epoch)) isSaving = false;
    }
  }

  async function handleDeleteProject(project: ProjectViewModel): Promise<void> {
    if (!confirm(`Delete project "${project.name}"? This removes the project organization, not the original chats or embeds.`)) return;
    const context = getActiveTeamContextSnapshot();
    try {
      await deleteProject(project.project_id, { teamId: project.teamId });
      if (!isActiveTeamContext(context.teamId, context.epoch)) return;
      projects = projects.filter((candidate) => candidate.project_id !== project.project_id);
      if (selectedProject?.project_id === project.project_id) {
        clearSelectedProject();
        setProjectUrlState(null);
      }
      broadcastProjectFilesChanged(project.project_id);
      notificationStore.success('Project deleted');
    } catch (error) {
      if (!isActiveTeamContext(context.teamId, context.epoch)) return;
      console.error('[ProjectsPage] Failed to delete project:', error);
      notificationStore.error('Failed to delete project');
    }
  }

  function updateProjectInList(project: ProjectViewModel): void {
    projects = projects.map((candidate) => candidate.project_id === project.project_id ? project : candidate);
  }

  async function saveSelectedProjectTitle(title: string): Promise<void> {
    if (!selectedProject) return;
    const updatedProject = await updateProjectMetadata(selectedProject, { name: title });
    selectedProject = updatedProject;
    updateProjectInList(updatedProject);
    broadcastProjectFilesChanged(updatedProject.project_id);
  }

  async function saveSelectedProjectDescription(description: string): Promise<void> {
    if (!selectedProject) return;
    // Flag-on: the core records the description as the user's, so automatic steps never overwrite it.
    const updatedProject = PROJECT_PRESENTATION_AVAILABLE
      ? await saveProjectPresentationByUser(selectedProject, { description })
      : await updateProjectMetadata(selectedProject, { description });
    selectedProject = updatedProject;
    updateProjectInList(updatedProject);
    broadcastProjectFilesChanged(updatedProject.project_id);
  }

  async function handleUploadSelected(event: Event): Promise<void> {
    if (!selectedProject) return;
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    isSaving = true;
    try {
      const workflowDocument = await readWorkflowFile(file);
      if (workflowDocument) {
        if (getActiveTeamContextSnapshot().teamId) {
          throw new Error($text('workflows.builder.file_import_personal_only'));
        }
        const imported = await workflowWorkspaceStore.importWorkflowFile(workflowDocument);
        try {
          await saveWorkflowToProjectTarget({
            projectId: selectedProject.project_id,
            projectName: selectedProject.name,
            folderId: currentFolder?.folder_id ?? null,
            folderPath: currentVirtualPath,
            sourceId: activeRemoteSourceId,
            teamId: getActiveTeamContextSnapshot().teamId,
          }, imported.id, imported.title);
        } catch (linkError) {
          console.error('[ProjectsPage] Workflow imported but project link failed:', linkError);
          notificationStore.addNotificationWithOptions('error', {
            message: linkError instanceof WorkflowRemoteFilePendingError ? linkError.message : $text('workflows.builder.file_project_link_failed'),
            messageSecondary: imported.title,
            duration: 0,
            onAction: () => window.location.assign(`/#workflow-id=${encodeURIComponent(imported.id)}&workflow-tab=details`),
            actionLabel: $text('workflows.builder.file_open_workflow'),
          });
          return;
        }
        await refreshSelectedProject();
        notificationStore.addNotificationWithOptions('success', {
          message: $text('workflows.builder.file_project_import_success'),
          onAction: () => window.location.assign(`/#workflow-id=${encodeURIComponent(imported.id)}&workflow-tab=details`),
          actionLabel: $text('workflows.builder.file_open_workflow'),
        });
        return;
      }
      await uploadFileToProject(selectedProject, file, {}, { folderId: currentFolder?.folder_id ?? null });
      await refreshSelectedProject();
      notificationStore.success('File uploaded to project');
    } catch (error) {
      console.error('[ProjectsPage] Failed to upload file to project:', error);
      notificationStore.error(error instanceof Error ? error.message : 'Failed to upload file to project');
    } finally {
      isSaving = false;
      input.value = '';
    }
  }

  async function handleUploadRemotePreview(entry: RemotePreviewEntry): Promise<void> {
    const project = selectedProject;
    if (!project || !entry.canImport || isSaving) return;
    isSaving = true;
    try {
      let readResult = entry.readResult;
      if (!readResult) {
        const source = sources.find((candidate) => candidate.source_id === entry.preview.embed.content.source_id);
        if (!source || !$userProfile.user_id) throw new Error('Connected source is unavailable');
        const request = beginRemoteRequest();
        let result: ProjectRemoteTextResult;
        try {
          result = await requestProjectRemoteAccess<ProjectRemoteTextResult>(
            project,
            source,
            { ownerId: $userProfile.user_id, teamId: getActiveTeamContextSnapshot().teamId },
            'read_text',
            { path: entry.preview.embed.content.path },
            request.controller.signal,
          );
        } finally {
          finishRemoteRequest(request);
        }
        const currentSource = sources.find((candidate) => candidate.source_id === source.source_id);
        if (!isCurrentRemoteRequest(request, source.source_id) || currentSource?.status !== 'connected') {
          throw new DOMException('Remote file read was superseded', 'AbortError');
        }
        if (selectedProject?.project_id !== project.project_id) throw new Error('Project changed before import completed');
        if (result.truncated) throw new Error('Import requires a complete, non-truncated file read');
        readResult = result;
      }
      const candidate = buildRemoteFileUploadCandidate({
        preview: entry.preview,
        readResult,
      }, PROJECT_RUST_CORE
        ? await decideProject('projectRemoteUploadPlan', {
            preview: entry.preview, readResult: { truncated: readResult.truncated, expectedBase: readResult.expectedBase },
          })
        : undefined);
      await uploadFileToProject(project, candidate.file, candidate.metadata, { folderId: currentFolder?.folder_id ?? null });
      await refreshSelectedProject();
      notificationStore.success('Remote file uploaded to OpenMates');
    } catch (error) {
      console.error('[ProjectsPage] Failed to upload remote preview to project:', error);
      notificationStore.error('Failed to upload remote file');
    } finally {
      isSaving = false;
    }
  }

  function remoteFullscreenDetail(
    preview: VirtualRemoteFilePreview,
    content: string,
    sourceLabel: string,
  ): VirtualRemoteFullscreenDetail {
    const detail = buildVirtualRemoteFullscreenDetail(preview, content);
    const remoteSourceLabel = sourceLabel.trim().slice(0, 256);
    return {
      ...detail,
      embedData: {
        ...detail.embedData,
        content: { ...detail.embedData.content, remote_source_label: remoteSourceLabel },
      },
      decodedContent: { ...detail.decodedContent, remote_source_label: remoteSourceLabel },
    };
  }

  async function openRemotePreview(preview: VirtualRemoteFilePreview): Promise<void> {
    const entry = remotePreviewEntries.find((candidate) => candidate.preview.embed.embed_id === preview.embed.embed_id);
    if (entry?.readResult) {
      activeRemoteFullscreen = remoteFullscreenDetail(preview, entry.readResult.content, entry.sourceLabel);
      return;
    }
    const source = sources.find((candidate) => candidate.source_id === preview.embed.content.source_id);
    if (!source) {
      remoteError = 'Connected source is unavailable';
      return;
    }
    await openRemoteFile(source, preview.embed.content.path);
  }

  function openRemoteGenericFile(source: ProjectSourceViewModel, path: string, sizeBytes?: number): void {
    activeRemoteFullscreen = null;
    activeRemoteGenericFile = null;
    activeRemoteImage = null;
    activeRemoteGenericFile = {
      sourceId: source.source_id,
      path,
      filename: path.split('/').filter(Boolean).pop() || path,
      sizeBytes,
    };
  }

  async function openRemoteFileDetails(source: ProjectSourceViewModel, path: string, sizeBytes?: number): Promise<void> {
    if (!/\.(png|jpe?g|gif|webp|avif)$/i.test(path) || (sizeBytes !== undefined && sizeBytes > 2 * 1024 * 1024)) {
      openRemoteGenericFile(source, path, sizeBytes);
      return;
    }
    const key = `${source.source_id}:${path}`;
    let src = remoteImageUrls[key];
    if (!src) {
      const project = selectedProject;
      if (!project || !$userProfile.user_id) return;
      const request = beginRemoteRequest();
      isRemoteLoading = true;
      try {
        src = await readConnectedProjectImage(project, source,
          { ownerId: $userProfile.user_id, teamId: getActiveTeamContextSnapshot().teamId }, path, request.controller.signal) ?? '';
        if (!isCurrentRemoteRequest(request, source.source_id)) {
          if (src) URL.revokeObjectURL(src);
          return;
        }
        if (src) {
          const next = { ...remoteImageUrls };
          if (Object.keys(next).length >= 8) {
            const oldest = Object.keys(next)[0];
            if (oldest) {
              URL.revokeObjectURL(next[oldest]);
              delete next[oldest];
            }
          }
          remoteImageUrls = { ...next, [key]: src };
        }
      } catch {
        if (!isCurrentRemoteRequest(request, source.source_id)) return;
      } finally {
        finishRemoteRequest(request);
      }
    }
    if (!src) {
      openRemoteGenericFile(source, path, sizeBytes);
      return;
    }
    activeRemoteFullscreen = null;
    activeRemoteGenericFile = null;
    activeRemoteImage = { sourceId: source.source_id, path, filename: path.split('/').pop() || path, sizeBytes, src };
  }

  async function downloadRemoteFile(sourceId: string, path: string): Promise<void> {
    if (remoteDownloadController) throw new Error('A connected file download is already in progress');
    const project = selectedProject;
    const source = sources.find((candidate) => candidate.source_id === sourceId);
    if (!project || !source || !$userProfile.user_id) {
      throw new Error('Connected source is unavailable');
    }
    const controller = new AbortController();
    remoteDownloadController = controller;
    remoteDownloadProgress = { sourceId, path, downloadedBytes: 0, totalBytes: 0 };
    try {
      await downloadConnectedProjectFile(project, source,
        { ownerId: $userProfile.user_id, teamId: getActiveTeamContextSnapshot().teamId }, path,
        controller.signal, (downloadedBytes, totalBytes) => {
          if (remoteDownloadController === controller) {
            remoteDownloadProgress = { sourceId, path, downloadedBytes, totalBytes };
          }
        });
    } finally {
      if (remoteDownloadController === controller) {
        remoteDownloadController = null;
        remoteDownloadProgress = null;
      }
    }
  }

  async function downloadRemoteFileOrNotify(sourceId: string, path: string): Promise<void> {
    try {
      await downloadRemoteFile(sourceId, path);
      notificationStore.success('Connected file downloaded');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      notificationStore.error(error instanceof Error ? error.message : 'Could not download the connected file');
    }
  }

  function remoteEntrySelected(sourceId: string, path: string): boolean {
    return selectedRemoteEntries.some((entry) => entry.sourceId === sourceId && entry.path === path);
  }

  function toggleRemoteSelection(entry: RemoteSelection): void {
    selectedRemoteEntries = remoteEntrySelected(entry.sourceId, entry.path)
      ? selectedRemoteEntries.filter((candidate) => candidate.sourceId !== entry.sourceId || candidate.path !== entry.path)
      : [...selectedRemoteEntries, entry];
  }

  function handleRemoteSelectionClick(event: MouseEvent, entry: RemoteSelection): void {
    if (!selectingRemoteEntries) return;
    event.preventDefault();
    event.stopPropagation();
    toggleRemoteSelection(entry);
  }

  function openRemoteContextMenu(event: MouseEvent, entry: RemoteSelection): void {
    event.preventDefault();
    event.stopPropagation();
    remoteContextMenu = { x: event.clientX, y: event.clientY, entry };
  }

  function stageRemoteTransfer(mode: RemoteTransferMode, entries: RemoteSelection[]): void {
    if (!selectedProject || entries.length === 0) return;
    const sourceId = entries[0].sourceId;
    if (entries.some((entry) => entry.sourceId !== sourceId)) {
      notificationStore.error('Select files from one connected source at a time');
      return;
    }
    stagedRemoteTransfer = {
      projectId: selectedProject.project_id,
      sourceId,
      paths: entries.map((entry) => entry.path),
      mode,
    };
    selectingRemoteEntries = false;
    selectedRemoteEntries = [];
    notificationStore.success(`${entries.length} ${entries.length === 1 ? 'item' : 'items'} ${mode === 'copy' ? 'copied' : 'selected to move'}. Open a destination folder and choose ${mode === 'copy' ? 'Paste' : 'Move here'}.`);
  }

  function storedItemSelected(itemId: string): boolean {
    return selectedStoredItems.some((item) => item.project_item_id === itemId);
  }

  function handleStoredSelectionClick(event: MouseEvent, item: ProjectItemViewModel): void {
    if (!selectingRemoteEntries) return;
    event.preventDefault();
    event.stopPropagation();
    selectedStoredItems = storedItemSelected(item.project_item_id)
      ? selectedStoredItems.filter((candidate) => candidate.project_item_id !== item.project_item_id)
      : [...selectedStoredItems, item];
  }

  function openStoredContextMenu(event: MouseEvent, item: ProjectItemViewModel): void {
    event.preventDefault();
    event.stopPropagation();
    storedContextMenu = { x: event.clientX, y: event.clientY, item };
  }

  function stageStoredTransfer(mode: RemoteTransferMode, itemsToTransfer: ProjectItemViewModel[]): void {
    if (!selectedProject || itemsToTransfer.length === 0) return;
    stagedStoredTransfer = { projectId: selectedProject.project_id, items: [...itemsToTransfer], mode };
    selectingRemoteEntries = false;
    selectedStoredItems = [];
    notificationStore.success(`${itemsToTransfer.length} ${itemsToTransfer.length === 1 ? 'item' : 'items'} ${mode === 'copy' ? 'copied' : 'selected to move'}. Open a destination folder and choose ${mode === 'copy' ? 'Paste' : 'Move here'}.`);
  }

  function stageSelectedFiles(mode: RemoteTransferMode): void {
    if (selectedRemoteEntries.length && selectedStoredItems.length) {
      notificationStore.error('Select connected files or OpenMates items separately');
      return;
    }
    if (selectedRemoteEntries.length) stageRemoteTransfer(mode, selectedRemoteEntries);
    else stageStoredTransfer(mode, selectedStoredItems);
  }

  async function commitStoredTransfer(): Promise<void> {
    const staged = stagedStoredTransfer;
    const project = selectedProject;
    if (!staged || !project || staged.projectId !== project.project_id || activeRemoteSource || currentVirtualPath !== null || remoteTransferBusy) return;
    remoteTransferBusy = true;
    let completed = 0;
    let remaining = [...staged.items];
    try {
      const teamId = getActiveTeamContextSnapshot().teamId;
      for (const item of staged.items) {
        if (staged.mode === 'copy') {
          await addExistingTargetToProject(project, item.target_id, item.item_type,
            projectBrowserItemName(item), currentFolder?.folder_id ?? undefined, item.metadata, { teamId });
        } else {
          await moveProjectItemToFolder(project, item.project_item_id, currentFolder?.folder_id ?? null, { teamId });
        }
        completed += 1;
        remaining = remaining.filter((candidate) => candidate.project_item_id !== item.project_item_id);
        stagedStoredTransfer = remaining.length ? { ...staged, items: remaining } : null;
      }
      notificationStore.success(`${completed} ${completed === 1 ? 'item' : 'items'} ${staged.mode === 'copy' ? 'pasted' : 'moved'}`);
      await refreshSelectedProject();
      broadcastProjectFilesChanged(project.project_id);
    } catch (error) {
      notificationStore.error(`${completed ? `${completed} completed; ` : ''}${error instanceof Error ? error.message : 'Could not transfer Project items'}`);
      if (completed) await refreshSelectedProject();
    } finally {
      remoteTransferBusy = false;
    }
  }

  async function commitRemoteTransfer(): Promise<void> {
    const staged = stagedRemoteTransfer;
    const project = selectedProject;
    const source = sources.find((candidate) => candidate.source_id === staged?.sourceId);
    if (!staged || !project || !source || !activeRemoteSource || !$userProfile.user_id || remoteTransferBusy
      || staged.projectId !== project.project_id || staged.sourceId !== activeRemoteSource.source_id) return;
    remoteTransferBusy = true;
    let completed = 0;
    let remaining = [...staged.paths];
    let failed = 0;
    try {
      // Each encrypted request is bounded; retain uncommitted paths if a later batch fails.
      for (let offset = 0; offset < staged.paths.length; offset += 20) {
        const paths = staged.paths.slice(offset, offset + 20);
        const result = await transferProjectRemoteEntries(project, source,
          { ownerId: $userProfile.user_id, teamId: getActiveTeamContextSnapshot().teamId },
          { operation: staged.mode === 'copy' ? 'copy_entries' : 'move_entries', paths, destinationPath: remotePath });
        completed += result.completed.length;
        failed += result.failed.length;
        const done = new Set(result.completed);
        remaining = remaining.filter((path) => !done.has(path));
        stagedRemoteTransfer = remaining.length ? { ...staged, paths: remaining } : null;
      }
      if (completed) notificationStore.success(`${completed} ${completed === 1 ? 'item' : 'items'} ${staged.mode === 'copy' ? 'pasted' : 'moved'}`);
      if (failed) notificationStore.error(`${failed} ${failed === 1 ? 'item' : 'items'} could not be ${staged.mode === 'copy' ? 'copied' : 'moved'}. The remaining selection is still available.`);
      await browseRemoteSource(source, remotePath);
    } catch (error) {
      notificationStore.error(`${completed ? `${completed} completed; ` : ''}${error instanceof Error ? error.message : 'Could not transfer files'}`);
      if (completed) await browseRemoteSource(source, remotePath);
    } finally {
      remoteTransferBusy = false;
    }
  }

  function cancelRemoteDownload(): void {
    remoteDownloadController?.abort();
  }

  function closeRemotePreview(): void {
    cancelRemoteDownload();
    const closingEmbedId = activeRemoteFullscreen?.embedId;
    activeRemoteFullscreen = null;
    activeRemoteGenericFile = null;
    activeRemoteImage = null;
    if (closingEmbedId) {
      remotePreviewEntries = remotePreviewEntries.map((entry) => entry.preview.embed.embed_id === closingEmbedId
        ? { ...entry, readResult: null }
        : entry);
    }
  }

  // New files and folders are stored OpenMates folder records, so they can only be
  // created in the root or a stored folder; path-based folders (hosted app files)
  // and connected sources keep the chat/workflow/plan entries only.
  const canCreateFiles = $derived(!!selectedProject && !activeRemoteSource && currentVirtualPath === null);

  async function createProjectSubfolder(name: string): Promise<boolean> {
    if (!selectedProject) return false;
    try {
      await createProjectFolderRecord(selectedProject, name, currentFolder?.folder_id ?? undefined, { teamId: selectedProject.teamId });
      showCreateMenu = false;
      await refreshSelectedProject();
      return true;
    } catch (error) {
      console.error('[ProjectsPage] Failed to create Project folder:', error);
      notificationStore.error(error instanceof Error && error.message ? error.message : $text('projects.create_folder_failed'));
      return false;
    }
  }

  function openCreatedFile(created: Awaited<ReturnType<typeof createProjectDocument>>, project: ProjectViewModel, openInEditMode = false): void {
    openStoredFullscreen({
      embedId: created.embedId,
      projectId: project.project_id,
      teamId: project.teamId,
      embedData: { embed_id: created.embedId, type: created.embedType, status: 'finished' },
      decodedContent: created.content,
      embedType: created.embedType,
      attrs: { type: created.embedType, contentRef: `embed:${created.embedId}`, status: 'finished' },
      hasChatContext: false,
      openInEditMode,
    });
  }

  function openQuickCreatedFile(
    created: Awaited<ReturnType<typeof createProjectDocument>>, project: ProjectViewModel, team: TeamViewModel | null,
  ): void {
    const intent = quickCreate;
    if (!intent) return;
    if (getActiveTeamContextSnapshot().teamId !== project.teamId) setActiveTeamContext(team);
    projectHashId = project.project_id;
    void selectProject(project, false);
    activeTab = 'folders';
    intent.onClose(project.project_id);
    openCreatedFile(created, project, true);
    broadcastProjectFilesChanged(project.project_id);
  }

  async function createProjectFile(kind: ProjectDocumentKind, name: string): Promise<boolean> {
    const project = selectedProject;
    if (!project) return false;
    try {
      const created = await createProjectDocument(project, kind, name, { folderId: currentFolder?.folder_id ?? null });
      if (project.project_id !== selectedProject?.project_id) return true;
      showCreateMenu = false;
      openCreatedFile(created, project);
      broadcastProjectFilesChanged(project.project_id);
      return true;
    } catch (error) {
      console.error('[ProjectsPage] Failed to create Project file:', error);
      notificationStore.error(error instanceof Error && error.message ? error.message : $text('projects.create_file_failed'));
      return false;
    }
  }

  function openStoredFullscreen(detail: EmbedFullscreenDispatchDetail): void {
    activeStoredFullscreen = detail;
  }

  // Timeline file rows open the file's folder in the Files tab (the file card is shown there).
  function openTimelineFile(path: string): void {
    const parent = directParentPath(path);
    activeRemoteSourceId = null;
    currentFolderHash = null;
    currentVirtualPath = parent === '.' ? null : parent;
    activeTab = 'folders';
  }

  function closeStoredFullscreen(): void {
    activeStoredFullscreen = null;
  }

  function storedFullscreenContent(detail: EmbedFullscreenDispatchDetail): Record<string, unknown> {
    return detail.decodedContent && typeof detail.decodedContent === 'object'
      ? detail.decodedContent as Record<string, unknown>
      : {};
  }

  function handleRemoteFullscreenClick(event: MouseEvent): void {
    if (!activeRemoteFullscreen && !activeRemoteGenericFile && !activeRemoteImage) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-testid="embed-minimize"]')) {
      closeRemotePreview();
    }
  }

  function handleRemoteFullscreenKeydown(event: KeyboardEvent): void {
    if ((!activeRemoteFullscreen && !activeRemoteGenericFile && !activeRemoteImage) || event.key !== 'Escape') return;
    closeRemotePreview();
  }

  function resetRemoteBrowser(): void {
    cancelProjectSearch();
    selectingRemoteEntries = false;
    selectedRemoteEntries = [];
    stagedRemoteTransfer = null;
    remoteContextMenu = null;
    selectedStoredItems = [];
    stagedStoredTransfer = null;
    storedContextMenu = null;
    folderSearchQuery = '';
    cancelRemoteDownload();
    autoBrowsedProjectId = null;
    resetRootPrefetch();
    remoteRequestController?.abort();
    remoteRequestController = null;
    remoteRequestGeneration += 1;
    activeRemoteFullscreen = null;
    activeRemoteGenericFile = null;
    activeRemoteImage = null;
    for (const url of Object.values(remoteImageUrls)) URL.revokeObjectURL(url);
    remoteImageUrls = {};
    activeStoredFullscreen = null;
    activeRemoteSourceId = null;
    remotePath = '.';
    remoteEntries = [];
    remotePageIndex = 0;
    remotePrefixLoaded = false;
    remoteLinkOnlyFolder = false;
    remoteLinkOnlyRoot = null;
    remoteNextCursor = null;
    storedPageIndex = 0;
    remoteRootEntries = {};
    remoteRootOmitted = {};
    remoteOmittedCount = 0;
    remotePreviewEntries = [];
    remoteError = '';
    remoteNeedsSignIn = false;
    isRemoteLoading = false;
  }

  function clearRemoteNavigation(): void {
    cancelProjectSearch();
    selectingRemoteEntries = false;
    selectedRemoteEntries = [];
    selectedStoredItems = [];
    remoteContextMenu = null;
    storedContextMenu = null;
    folderSearchQuery = '';
    autoBrowsedProjectId = null;
    resetRootPrefetch();
    remoteRequestController?.abort();
    remoteRequestController = null;
    remoteRequestGeneration += 1;
    activeRemoteFullscreen = null;
    activeRemoteGenericFile = null;
    activeRemoteSourceId = null;
    remotePath = '.';
    remoteEntries = [];
    remotePageIndex = 0;
    remotePrefixLoaded = false;
    remoteLinkOnlyFolder = false;
    remoteLinkOnlyRoot = null;
    remoteNextCursor = null;
    storedPageIndex = 0;
    remoteRootEntries = {};
    remoteRootOmitted = {};
    remoteOmittedCount = 0;
    remotePreviewEntries = [];
    remoteError = '';
    remoteNeedsSignIn = false;
    isRemoteLoading = false;
  }

  function resetRootPrefetch(): void {
    rootPrefetchController?.abort();
    rootPrefetchController = null;
    rootPrefetchEpoch += 1;
    rootPrefetchInFlight = false;
    rootPrefetchCount = 0;
    rootPrefetchKeys.clear();
    remoteRootPreviewStatus = {};
    rootPrefetchVersion += 1;
  }

  function beginRemoteRequest(): { controller: AbortController; generation: number; projectId: string | null } {
    remoteRequestController?.abort();
    remoteNeedsSignIn = false;
    const controller = new AbortController();
    remoteRequestController = controller;
    remoteRequestGeneration += 1;
    return {
      controller,
      generation: remoteRequestGeneration,
      projectId: selectedProject?.project_id ?? null,
    };
  }

  function isCurrentRemoteRequest(request: { generation: number; projectId: string | null }, sourceId: string): boolean {
    return request.generation === remoteRequestGeneration
      && request.projectId === selectedProject?.project_id
      && sourceId === activeRemoteSourceId;
  }

  function finishRemoteRequest(request: { controller: AbortController; generation: number }): void {
    if (request.generation !== remoteRequestGeneration) return;
    if (remoteRequestController === request.controller) remoteRequestController = null;
    isRemoteLoading = false;
  }

  function remoteRequestError(error: unknown, fallback: string): string | null {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    remoteNeedsSignIn = error instanceof ProjectRemoteAccessError
      && error.code === 'requester_device_identity_unavailable';
    if (remoteNeedsSignIn) return $text('projects.source_session_reconnect');
    return error instanceof Error ? error.message : fallback;
  }

  async function signOutToReconnectSource(): Promise<void> {
    const returnUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    await authStore.logout({
      // Standard logout clears the hash; restore this Project route before login.
      afterLocalLogout: () => replaceState(returnUrl, {}),
      afterServerCleanup: () => window.dispatchEvent(new Event('openLoginInterface')),
    });
  }

  async function refreshRemoteSourceStatus(): Promise<void> {
    const project = selectedProject;
    if (!project) return;
    try {
      const refreshed = await listProjectSources(project);
      if (selectedProject?.project_id !== project.project_id) return;
      const previousActiveStatus = sources.find((source) => source.source_id === activeRemoteSourceId)?.status;
      const disconnectedSourceIds = new Set(sources.filter((source) => source.status === 'connected'
        && !refreshed.some((candidate) => candidate.source_id === source.source_id && candidate.status === 'connected'))
        .map((source) => source.source_id));
      sources = refreshed;
      if (disconnectedSourceIds.size > 0) {
        if (remoteDownloadProgress && disconnectedSourceIds.has(remoteDownloadProgress.sourceId)) cancelRemoteDownload();
        const retainedUrls: Record<string, string> = {};
        for (const [key, url] of Object.entries(remoteImageUrls)) {
          if ([...disconnectedSourceIds].some((sourceId) => key.startsWith(`${sourceId}:`))) URL.revokeObjectURL(url);
          else retainedUrls[key] = url;
        }
        remoteImageUrls = retainedUrls;
        if (activeRemoteImage && disconnectedSourceIds.has(activeRemoteImage.sourceId)) activeRemoteImage = null;
        remoteRootEntries = Object.fromEntries(Object.entries(remoteRootEntries)
          .filter(([sourceId]) => !disconnectedSourceIds.has(sourceId)));
        remoteRootOmitted = Object.fromEntries(Object.entries(remoteRootOmitted)
          .filter(([sourceId]) => !disconnectedSourceIds.has(sourceId)));
      }
      const active = refreshed.find((source) => source.source_id === activeRemoteSourceId);
      if (activeRemoteSourceId && (!active || active.status !== 'connected')
        && !(active?.status === 'offline' && previousActiveStatus === 'offline')) {
        autoBrowsedProjectId = null;
        remoteRequestController?.abort();
        remoteRequestController = null;
        remoteRequestGeneration += 1;
        activeRemoteFullscreen = null;
        activeRemoteGenericFile = null;
        activeRemoteImage = null;
        remoteEntries = [];
        remoteRootEntries = {};
        remoteRootOmitted = {};
        remotePreviewEntries = [];
        remoteOmittedCount = 0;
        isRemoteLoading = false;
        remoteError = active ? 'This Project source is offline' : 'This Project source is no longer available';
        remoteNeedsSignIn = false;
        remotePageIndex = 0;
        remoteNextCursor = null;
        remotePrefixLoaded = false;
        // Keep encrypted chat-folder navigation when the source merely goes offline.
        if (!active || active.status !== 'offline') activeRemoteSourceId = null;
      } else if (active?.status === 'connected' && previousActiveStatus === 'offline') {
        void browseRemoteSource(active, remotePath);
      }
    } catch (error) {
      console.error('[ProjectsPage] Failed to refresh remote source status:', error);
    }
  }

  async function prefetchRemoteRoots(
    project: ProjectViewModel,
    ownerId: string | null | undefined,
    candidates: ProjectSourceViewModel[],
  ): Promise<void> {
    if (!previewState?.remoteEntries && !previewState?.legacyRemoteEntries && !ownerId) return;
    rootPrefetchInFlight = true;
    const epoch = rootPrefetchEpoch;
    const controller = new AbortController();
    rootPrefetchController = controller;
    remoteRootPreviewStatus = { ...remoteRootPreviewStatus,
      ...Object.fromEntries(candidates.map((source) => [source.source_id, 'loading' as const])) };
    try {
      for (let offset = 0; offset < candidates.length; offset += 2) {
        if (controller.signal.aborted) return;
        await Promise.all(candidates.slice(offset, offset + 2).map(async (source) => {
          try {
            const previewEntries = previewState?.remoteEntries ?? previewState?.legacyRemoteEntries;
            const result = previewEntries
              ? { entries: previewEntries.slice(0, 12), omitted: Math.max(0, previewEntries.length - 12) }
              : await requestProjectRemoteAccess<ProjectRemoteDirectoryResult>(
                project, source, { ownerId: ownerId ?? '', teamId: getActiveTeamContextSnapshot().teamId },
                'list', { path: '.', maxEntries: 12 }, controller.signal,
              );
            if (controller.signal.aborted || epoch !== rootPrefetchEpoch || selectedProject?.project_id !== project.project_id
              || !sources.some((candidate) => candidate.source_id === source.source_id && candidate.status === 'connected')) return;
            remoteRootEntries = { ...remoteRootEntries, [source.source_id]: result.entries };
            remoteRootOmitted = { ...remoteRootOmitted, [source.source_id]: result.omitted };
            const status = { ...remoteRootPreviewStatus };
            delete status[source.source_id];
            remoteRootPreviewStatus = status;
          } catch (error) {
            if (controller.signal.aborted || epoch !== rootPrefetchEpoch) return;
            remoteRootPreviewStatus = { ...remoteRootPreviewStatus, [source.source_id]: 'unavailable' };
            console.warn('[ProjectsPage] Could not load connected source folder summary:', error);
          }
        }));
      }
    } finally {
      if (rootPrefetchController === controller) rootPrefetchController = null;
      if (epoch === rootPrefetchEpoch) {
        rootPrefetchInFlight = false;
        rootPrefetchVersion += 1;
      }
    }
  }

  async function browseRemoteSource(source: ProjectSourceViewModel, path = '.', pageIndex = 0, reusePrefix = false, linkOnlyFolder = false): Promise<void> {
    if (!selectedProject || (source.status !== 'connected' && source.status !== 'offline')) return;
    const sameFolder = source.source_id === activeRemoteSourceId && path === remotePath;
    if (!sameFolder || !reusePrefix || source.status === 'offline') {
      remoteLinkOnlyFolder = linkOnlyFolder && source.status === 'connected';
      const withinLinkedRoot = source.source_id === activeRemoteSourceId && remoteLinkOnlyRoot
        && (path === remoteLinkOnlyRoot || path.startsWith(`${remoteLinkOnlyRoot}/`));
      remoteLinkOnlyRoot = remoteLinkOnlyFolder ? withinLinkedRoot ? remoteLinkOnlyRoot : path : null;
    }
    selectingRemoteEntries = false;
    selectedRemoteEntries = [];
    selectedStoredItems = [];
    remoteContextMenu = null;
    cancelProjectSearch();
    folderSearchQuery = '';
    currentFolder = null;
    currentFolderTrail = [];
    currentFolderHash = null;
    currentVirtualPath = null;
    activeRemoteSourceId = source.source_id;
    remotePath = path;
    remotePageIndex = pageIndex;
    activeRemoteFullscreen = null;
    activeRemoteGenericFile = null;
    activeRemoteImage = null;
    remotePreviewEntries = [];
    if (!sameFolder || !reusePrefix || source.status !== 'connected') {
      remoteEntries = [];
      remoteNextCursor = null;
      remoteOmittedCount = 0;
      remotePrefixLoaded = false;
    }
    const request = beginRemoteRequest();
    remoteError = '';
    if (source.status === 'offline' || remoteLinkOnlyFolder) {
      // No filesystem requests or retained file contents; only Project link metadata.
      remoteError = source.status === 'offline' ? 'This Project source is offline' : '';
      finishRemoteRequest(request);
      return;
    }
    if (!previewState && !$userProfile.user_id) { finishRemoteRequest(request); return; }
    isRemoteLoading = true;
    try {
      // Retain the fetched prefix. A chat with a late name cannot jump ahead of
      // files on a later server page. Previous pages reuse the same prefix.
      while (!remotePrefixLoaded || !projectRemotePageReady(remoteBrowserRows, pageIndex, FILES_PAGE_SIZE, remoteNextCursor)) {
        const cursor = remoteNextCursor;
        const previewEntries = previewState?.remoteEntries ?? previewState?.legacyRemoteEntries;
        let result: ProjectRemoteDirectoryResult;
        if (previewEntries) {
          if (path !== '.' && !previewEntries.some((entry) => entry.path === path && entry.kind === 'directory')) throw new Error('This connected directory does not exist');
          const sorted = previewEntries.filter((entry) => directParentPath(entry.path) === path)
            .sort((a, b) => compareProjectNames(a.path.split('/').at(-1) || a.path, b.path.split('/').at(-1) || b.path));
          const remaining = sorted.filter((entry) => !cursor || compareProjectNames(entry.path.split('/').at(-1) || entry.path, cursor) > 0);
          const entries = previewState?.legacyRemoteEntries ? remaining : remaining.slice(0, FILES_PAGE_SIZE);
          result = { entries, omitted: remaining.length - entries.length, excluded: 0,
            ...(remaining.length > entries.length ? { nextCursor: entries.at(-1)?.path.split('/').at(-1) } : {}) };
        } else {
          result = await requestProjectRemoteAccess<ProjectRemoteDirectoryResult>(
            selectedProject, source, { ownerId: $userProfile.user_id ?? '', teamId: getActiveTeamContextSnapshot().teamId },
            'list', { path, maxEntries: FILES_PAGE_SIZE, ...(cursor ? { cursor } : {}) }, request.controller.signal,
          );
        }
        if (!isCurrentRemoteRequest(request, source.source_id)) return;
        if (result.nextCursor && cursor && compareProjectNames(result.nextCursor, cursor) <= 0) throw new Error('Could not advance this source listing');
        const unique = new Map(remoteEntries.map((entry) => [entry.path, entry]));
        for (const entry of result.entries) unique.set(entry.path, entry);
        remoteEntries = [...unique.values()];
        remotePrefixLoaded = true;
        remoteNextCursor = result.nextCursor ?? null;
        remoteOmittedCount = result.omitted;
        if (path === '.') {
          remoteRootEntries = { ...remoteRootEntries, [source.source_id]: remoteEntries.slice(0, FILES_PAGE_SIZE) };
          remoteRootOmitted = { ...remoteRootOmitted, [source.source_id]: result.omitted + Math.max(0, remoteEntries.length - FILES_PAGE_SIZE) };
        }
      }
    } catch (error) {
      const message = remoteRequestError(error, 'Could not browse this source');
      if (!message || !isCurrentRemoteRequest(request, source.source_id)) return;
      remoteError = message;
      console.error('[ProjectsPage] Failed to browse remote source:', error);
    } finally {
      finishRemoteRequest(request);
    }
  }

  async function openRemoteEntry(source: ProjectSourceViewModel, entry: ProjectRemoteDirectoryEntry): Promise<void> {
    if (entry.kind === 'directory') {
      await browseRemoteSource(source, entry.path);
      return;
    }
    await openRemoteFile(source, entry.path);
  }

  async function openRemoteFile(source: ProjectSourceViewModel, path: string): Promise<void> {
    if (!selectedProject) return;
    const classification = classifyRemotePreviewPath(path);
    if (classification.kind === 'unsupported') {
      const listed = remoteEntries.find((candidate) => candidate.path === path);
      openRemoteGenericFile(source, path, listed?.sizeBytes);
      return;
    }
    activeRemoteSourceId = source.source_id;
    if (previewState?.remoteEntries) {
      const content = path.endsWith('.md')
        ? '# Connected project file\n\nThis preview is loaded from the connected source.'
        : 'export const connectedProjectFile = true;';
      const preview = normalizeRemoteFilePreview({
        sourceId: source.source_id,
        path,
        displayName: path.split('/').filter(Boolean).pop() || path,
        language: classification.language,
        snippet: content,
        sizeBytes: new TextEncoder().encode(content).byteLength,
        lineCount: content.split('\n').length,
        previewPolicy: 'component_preview',
      });
      remotePreviewEntries = [{ preview, readResult: null, canImport: false, sourceLabel: source.displayName || source.source_id }];
      activeRemoteFullscreen = remoteFullscreenDetail(preview, content, source.displayName || source.source_id);
      return;
    }
    if (!$userProfile.user_id) return;
    const request = beginRemoteRequest();
    isRemoteLoading = true;
    remoteError = '';
    try {
      const result = await requestProjectRemoteAccess<ProjectRemoteTextResult>(
        selectedProject,
        source,
        { ownerId: $userProfile.user_id, teamId: getActiveTeamContextSnapshot().teamId },
        'read_text',
        { path },
        request.controller.signal,
      );
      if (!isCurrentRemoteRequest(request, source.source_id)) return;
      const preview = normalizeRemoteFilePreview({
        sourceId: source.source_id,
        path,
        displayName: path.split('/').filter(Boolean).pop() || path,
        language: classification.language,
        snippet: result.content.slice(0, 20_000),
        snippetTruncated: result.content.length > 20_000 || result.truncated,
        baseHash: result.expectedBase ?? undefined,
        sizeBytes: result.sizeBytes,
        lineCount: result.lineCount,
        previewPolicy: result.truncated ? 'bounded_truncated_text' : 'bounded_full_text',
        safetyFlags: result.truncated ? ['truncated'] : [],
      });
      const entry = {
        preview,
        readResult: result.truncated ? null : result,
        canImport: !result.truncated && /^[a-f0-9]{64}$/i.test(result.expectedBase ?? ''),
        sourceLabel: source.displayName || source.source_id,
      };
      remotePreviewEntries = [entry, ...remotePreviewEntries.filter((candidate) => candidate.preview.embed.embed_id !== preview.embed.embed_id)];
      activeRemoteFullscreen = remoteFullscreenDetail(preview, result.content, source.displayName || source.source_id);
    } catch (error) {
      if (error instanceof ProjectRemoteAccessError && error.code === 'unsupported_file'
        && isCurrentRemoteRequest(request, source.source_id)) {
        const listed = remoteEntries.find((candidate) => candidate.path === path);
        const preview = normalizeRemoteFilePreview({
          sourceId: source.source_id,
          path,
          displayName: path.split('/').filter(Boolean).pop() || path,
          language: classification.language,
          snippet: '',
          sizeBytes: listed?.sizeBytes,
          previewPolicy: 'unsupported_binary',
          safetyFlags: [],
        });
        remotePreviewEntries = [{ preview, readResult: null, canImport: false,
          sourceLabel: source.displayName || source.source_id },
          ...remotePreviewEntries.filter((candidate) => candidate.preview.embed.embed_id !== preview.embed.embed_id)];
        remoteError = '';
        openRemoteGenericFile(source, path, listed?.sizeBytes);
        return;
      }
      const message = remoteRequestError(error, 'Could not read this file');
      if (!message || !isCurrentRemoteRequest(request, source.source_id)) return;
      remoteError = message;
      console.error('[ProjectsPage] Failed to read remote file:', error);
    } finally {
      finishRemoteRequest(request);
    }
  }

  function remoteEntryPreview(source: ProjectSourceViewModel, entry: ProjectRemoteDirectoryEntry): RemotePreviewEntry {
    const loaded = remotePreviewEntries.find((candidate) => candidate.preview.embed.content.source_id === source.source_id
      && candidate.preview.embed.content.path === entry.path);
    if (loaded) return loaded;
    const classification = classifyRemotePreviewPath(entry.path);
    const isUnsupported = entry.previewable === false || classification.kind === 'unsupported';
    return {
      preview: normalizeRemoteFilePreview({
        sourceId: source.source_id,
        path: entry.path,
        displayName: entry.path.split('/').filter(Boolean).pop() || entry.path,
        language: classification.kind === 'unsupported' ? 'text' : classification.language,
        snippet: '',
        snippetTruncated: false,
        sizeBytes: entry.sizeBytes,
        previewPolicy: isUnsupported ? 'unsupported_binary' : 'bounded_full_text',
        safetyFlags: [],
      }),
      readResult: null,
      canImport: false,
      sourceLabel: source.displayName || source.source_id,
    };
  }

  async function openFolder(folder: ProjectFolderViewModel): Promise<void> {
    clearRemoteNavigation();
    storedPageIndex = 0;
    currentVirtualPath = null;
    currentFolder = folder;
    currentFolderHash = folderHashes.get(folder.folder_id) ?? await computeSHA256(folder.folder_id);
    const trail: ProjectFolderViewModel[] = [];
    let cursor: ProjectFolderViewModel | undefined = folder;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor.folder_id)) {
      visited.add(cursor.folder_id);
      trail.unshift(cursor);
      const parentHash: string | null = cursor.parentHash;
      cursor = parentHash
        ? folders.find((candidate) => folderHashes.get(candidate.folder_id) === parentHash)
        : undefined;
    }
    currentFolderTrail = trail;
  }

  function openVirtualFolder(folder: ProjectVirtualFolder): void {
    clearRemoteNavigation();
    storedPageIndex = 0;
    currentFolder = null;
    currentFolderTrail = [];
    currentFolderHash = null;
    currentVirtualPath = folder.path;
  }

  function openRoot(): void {
    clearRemoteNavigation();
    storedPageIndex = 0;
    // A deliberate breadcrumb return must stay at the project root instead of
    // immediately triggering the connected-source auto-open effect again.
    autoBrowsedProjectId = selectedProject?.project_id ?? null;
    currentFolder = null;
    currentFolderTrail = [];
    currentFolderHash = null;
    currentVirtualPath = null;
  }

  async function loadProjectEmbed(item: ProjectItemViewModel): Promise<{
    embedData: Record<string, unknown>;
    decodedContent: Record<string, unknown>;
  } | null> {
    const previewEmbed = previewState?.embeds?.[item.target_id];
    if (previewEmbed) return previewEmbed;
    const project = selectedProject;
    if (!project || item.item_type !== 'embed') return null;
    try {
      const head = await readEncryptedProjectFile(project, item.target_id, {
        teamId: project.teamId,
      });
      if (selectedProject?.project_id !== project.project_id) return null;
      // An adopted application link carries no embed_type; never fall back to a code snippet.
      const type = String(head.content.type || item.metadata.embed_type
        || (projectApplicationFolder(item) ? 'application' : 'code'));
      return {
        embedData: {
          embed_id: item.target_id,
          type,
          status: 'finished',
          content: JSON.stringify(head.content),
          version_number: head.revision,
        },
        decodedContent: { ...head.content, type },
      };
    } catch {
      // Older linked embeds may only have a chat/master wrapper. The card's
      // generic resolver remains the compatibility fallback.
      return null;
    }
  }

  function handleStartProjectInspiration(inspiration: ProjectInspiration): void {
    newProjectName = inspiration.phrase || inspiration.title || '';
  }

  function showProjectVoiceInputUnavailable(): void {
    notificationStore.info('Voice input for projects is coming soon.', 4000, true, 'projects-voice-input');
  }

  function openSelectedProjectSettings(): void {
    if (!selectedProject) return;
    panelState.openSettings();
    settingsDeepLink.set(`projects/${selectedProject.project_id}`);
  }

  function currentCreationTarget(): ProjectCreationTarget | null {
    if (!selectedProject) return null;
    const localFolderPath = currentFolderTrail.length > 0
      ? currentFolderTrail.map((folder) => folder.name || 'Untitled folder').join('/')
      : null;
    const isRemoteTarget = Boolean(activeRemoteSourceId && !currentFolder && currentVirtualPath === null);
    const remoteFolderPath = isRemoteTarget && remotePath !== '.' ? remotePath.replace(/^\.\//, '').replace(/\/$/, '') : null;
    return {
      projectId: selectedProject.project_id,
      projectName: selectedProject.name || 'Untitled project',
      folderId: currentFolder?.folder_id ?? null,
      folderPath: currentFolder ? localFolderPath : (remoteFolderPath ?? currentVirtualPath),
      sourceId: isRemoteTarget ? activeRemoteSourceId : null,
      teamId: selectedProject.teamId,
    };
  }

  function startProjectChat(): void {
    const target = currentCreationTarget();
    if (!target) return;
    showCreateMenu = false;
    onNewChat(target);
  }

  function startProjectWorkflow(): void {
    const target = currentCreationTarget();
    if (!target) return;
    showCreateMenu = false;
    onNewWorkflow(target);
  }

  function startProjectPlan(): void {
    const target = currentCreationTarget();
    if (!target) return;
    showCreateMenu = false;
    onNewPlan(target);
  }

  onMount(() => {
    // Recover temporary browser files left by a closed or crashed download tab.
    void cleanupStaleConnectedProjectDownloads().catch(() => {});
    if (previewState) {
      projects = previewState.projects ?? [previewState.project];
      selectedProject = previewState.startAtHome ? null : previewState.project;
      folders = previewState.folders ?? [];
      void Promise.all(folders.map(async (folder) => [folder.folder_id, await computeSHA256(folder.folder_id)] as const)).then((pairs) => { if (!pageDisposed) folderHashes = new Map(pairs); });
      items = previewState.items ?? [];
      sources = previewState.sources ?? [];
      replaceReadmeState(previewState.readme ?? { status: 'empty' });
      activeTab = initialTab;
      isLoading = false;
      return () => { pageDisposed = true; cancelProjectSearch(); replaceReadmeState({ status: 'empty' }); };
    }
    syncProjectHashFromLocation();
    let lastRefreshError: unknown;
    const unsubscribeProjects = subscribeProjects(() => {
      if (pageDisposed) return;
      const cached = peekProjects();
      if (cached !== undefined) {
        projects = cached;
        isLoading = false;
        const refreshError = getProjectsRefreshError();
        if (refreshError && refreshError !== lastRefreshError) notificationStore.error('Failed to load projects');
        lastRefreshError = refreshError;
        if (selectedProject) {
          const current = cached.find((project) => project.project_id === selectedProject?.project_id);
          if (current) selectedProject = current;
          else clearSelectedProject();
        }
      } else {
        projects = [];
        clearSelectedProject();
        isLoading = true;
      }
    });
    void refreshProjects();
    const handleTeamContextChanged = () => {
      clearSelectedProject();
      newProjectName = '';
      pendingProjectName = null;
      newProjectWriteMode = null;
      isSaving = false;
      if (variant === 'main') setProjectUrlState(null, true);
      void refreshProjects();
    };
    const refreshVisibleProjects = () => {
      if (document.visibilityState === 'visible') void refreshProjects();
    };
    const handleProjectSelected = (event: Event) => {
      const project = (event as CustomEvent<ProjectViewModel>).detail;
      if (project?.teamId !== getActiveTeamContextSnapshot().teamId) return;
      if (!project || selectedProject?.project_id === project.project_id) return;
      selectedProject = project;
      currentFolder = null;
      currentFolderTrail = [];
      currentFolderHash = null;
      currentVirtualPath = null;
      if (variant === 'main') setProjectUrlState(project.project_id);
      void refreshSelectedProject();
    };
    const handleProjectsChanged = (event: Event) => {
      void refreshProjects();
      const projectId = (event as CustomEvent<{ projectId?: string }>).detail?.projectId;
      if (selectedProject && (!projectId || projectId === selectedProject.project_id)) {
        void refreshSelectedProject();
      }
    };
    const sourceStatusTimer = window.setInterval(() => void refreshRemoteSourceStatus(), 15_000);
    const summaryRefreshTimer = window.setInterval(refreshVisibleProjects, 15_000);
    window.addEventListener('focus', refreshVisibleProjects);
    window.addEventListener('online', refreshVisibleProjects);
    window.addEventListener('hashchange', syncProjectHashFromLocation);
    window.addEventListener('popstate', syncProjectHashFromLocation);
    window.addEventListener(PROJECT_SELECTED_EVENT, handleProjectSelected);
    window.addEventListener(PROJECTS_CHANGED_EVENT, handleProjectsChanged);
    window.addEventListener(TEAM_CONTEXT_CHANGED_EVENT, handleTeamContextChanged);
    return () => {
      pageDisposed = true;
      unsubscribeProjects();
      cancelProjectSearch();
      replaceReadmeState({ status: 'empty' });
      cancelRemoteDownload();
      remoteRequestController?.abort();
      rootPrefetchController?.abort();
      for (const url of Object.values(remoteImageUrls)) URL.revokeObjectURL(url);
      window.removeEventListener('hashchange', syncProjectHashFromLocation);
      window.removeEventListener('popstate', syncProjectHashFromLocation);
      window.removeEventListener(PROJECT_SELECTED_EVENT, handleProjectSelected);
      window.removeEventListener(PROJECTS_CHANGED_EVENT, handleProjectsChanged);
      window.removeEventListener(TEAM_CONTEXT_CHANGED_EVENT, handleTeamContextChanged);
      window.clearInterval(sourceStatusTimer);
      window.clearInterval(summaryRefreshTimer);
      window.removeEventListener('focus', refreshVisibleProjects);
      window.removeEventListener('online', refreshVisibleProjects);
    };
  });

  $effect(() => {
    if (previewState || variant !== 'main' || isLoading) return;
    if (!projectHashId) {
      if (selectedProject) clearSelectedProject();
      return;
    }
    if (selectedProject?.project_id === projectHashId) return;
    void selectProjectById(projectHashId, false);
  });

  $effect(() => {
    if (previewState || variant !== 'main' || !pendingProjectFilePath || items.length === 0) return;
    void consumePendingProjectFile();
  });
</script>

{#snippet specificationFile(item: SpecificationListItem)}
  {#if viewMode === 'tile'}
    <div class="folder-preview" data-testid={`project-specification-${item.id}`}>
      <SpecificationEmbedPreview id={`project-spec-${item.id}`} {item} onFullscreen={() => { openSpecificationId = item.id; }} />
    </div>
  {:else}
    <button class="remote-list-entry specification-file" data-testid={`project-specification-${item.id}`} type="button" onclick={() => { openSpecificationId = item.id; }}>
      <span class="remote-list-icon" data-app="files" aria-hidden="true"></span>
      <span class="specification-file-label">
        <strong>{item.title}</strong>
        <small>{$text('specifications.preview.revision', { values: { number: item.revisionNumber } })}</small>
      </span>
    </button>
  {/if}
{/snippet}

{#snippet projectSearchCard(entry: ProjectFileSearchEntry)}
  {#if entry.kind === 'remote'}
    {@const source = sources.find((candidate) => candidate.source_id === entry.sourceId)}
    {@const listedFolder = remoteEntries.find((candidate) => candidate.path === entry.path && candidate.kind === 'directory')}
    {#if source}
      {#if viewMode === 'list'}
        <button class="remote-list-entry" class:selected={remoteEntrySelected(entry.sourceId, entry.path)} data-testid="project-search-result" type="button"
          onclick={(event) => selectingRemoteEntries ? handleRemoteSelectionClick(event, { sourceId: entry.sourceId, path: entry.path, kind: entry.entryKind }) : void openRemoteEntry(source, { path: entry.path, kind: entry.entryKind })}
          oncontextmenu={(event) => openRemoteContextMenu(event, { sourceId: entry.sourceId, path: entry.path, kind: entry.entryKind })}>
          <span class="remote-list-icon" data-app={remoteListApp(entry.path, entry.entryKind === 'directory')} aria-hidden="true"></span>
          <strong>{searchResultName(entry)}</strong>
          <small>{source.displayName || source.source_id} / {entry.path}</small>
        </button>
      {:else if entry.entryKind === 'directory'}
        <div class="folder-preview remote-preview-badged search-result-card" class:selected={remoteEntrySelected(entry.sourceId, entry.path)} data-testid="project-search-result"
          onclickcapture={(event) => handleRemoteSelectionClick(event, { sourceId: entry.sourceId, path: entry.path, kind: 'directory' })}
          oncontextmenucapture={(event) => openRemoteContextMenu(event, { sourceId: entry.sourceId, path: entry.path, kind: 'directory' })}>
          <span class="remote-cloud-badge" role="img" aria-label="Stored remotely"></span>
          <UnifiedEmbedPreview id={`${entry.sourceId}:${entry.path}`} presentationOnly appId="files" skillId="file"
            skillIconName="files" appIconName="files" status="finished" showSkillIcon={false}
            skillName={searchResultName(entry)} customStatusText={listedFolder ? remoteFolderStatus(listedFolder) : 'Folder'}
            onFullscreen={() => void browseRemoteSource(source, entry.path)}>
            {#snippet details()}
              <span class="folder-card-contents">
                {#each listedFolder?.children?.slice(0, 3) ?? [] as child (child.path)}
                  <span class="folder-child-row"><span class:child-folder={child.kind === 'directory'} class="folder-child-icon" aria-hidden="true"></span><span>{child.path.split('/').at(-1) || child.path}</span></span>
                {:else}
                  <span class="folder-empty-row">Open to view contents</span>
                {/each}
              </span>
            {/snippet}
          </UnifiedEmbedPreview>
          <small class="search-result-location">{source.displayName || source.source_id} / {entry.path}</small>
        </div>
      {:else}
        {@const preview = normalizeRemoteFilePreview({ sourceId: entry.sourceId, path: entry.path,
          displayName: searchResultName(entry), language: classifyRemotePreviewPath(entry.path).language,
          snippet: '', previewPolicy: 'metadata_only', safetyFlags: [] })}
        <div class="search-result-card" class:selected={remoteEntrySelected(entry.sourceId, entry.path)} data-testid="project-search-result"
          onclickcapture={(event) => handleRemoteSelectionClick(event, { sourceId: entry.sourceId, path: entry.path, kind: 'file' })}
          oncontextmenucapture={(event) => openRemoteContextMenu(event, { sourceId: entry.sourceId, path: entry.path, kind: 'file' })}>
          <ProjectRemotePreviewCard {preview} sourceLabel={source.displayName || source.source_id}
            onOpenFullscreen={() => void openRemoteFile(source, entry.path)}
            onOpenFile={() => void openRemoteFileDetails(source, entry.path)} />
          <small class="search-result-location">{source.displayName || source.source_id} / {entry.path}</small>
        </div>
      {/if}
    {/if}
  {:else if entry.kind === 'specification'}
    <div class="search-result-card" data-testid="project-search-result">
      {@render specificationFile(entry.item)}
    </div>
  {:else if entry.kind === 'item'}
    <div class="search-result-card stored-item-entry" class:selected={storedItemSelected(entry.item.project_item_id)} data-testid="project-search-result"
      onclickcapture={(event) => handleStoredSelectionClick(event, entry.item)}
      oncontextmenucapture={(event) => openStoredContextMenu(event, entry.item)}>
      <ProjectBrowserItem projectId={selectedProject.project_id} teamId={selectedProject.teamId} item={entry.item} {viewMode} displayName={projectBrowserItemName(entry.item)}
        chatPresentation={previewState?.chatPresentations?.[entry.item.target_id]}
        loadProjectEmbed={loadProjectEmbed} onOpenFullscreen={openStoredFullscreen} />
    </div>
  {:else}
    <div class="folder-preview search-result-card" data-testid="project-search-result">
      <UnifiedEmbedPreview id={entry.kind === 'folder' ? entry.folder.folder_id : entry.folder.path}
        presentationOnly appId="files" skillId="file" skillIconName="files" appIconName="files"
        status="finished" showSkillIcon={false} skillName={searchResultName(entry)}
        customStatusText="Folder"
        onFullscreen={entry.kind === 'folder' ? () => void openFolder(entry.folder) : () => openVirtualFolder(entry.folder)}>
        {#snippet details()}
          <span class="folder-card-contents"><span class="folder-empty-row">Open to view contents</span></span>
        {/snippet}
      </UnifiedEmbedPreview>
    </div>
  {/if}
{/snippet}

{#snippet createProjectForm(compact = false)}
  <form class="create-row" class:compact onsubmit={(event) => { event.preventDefault(); requestProjectCreation(); }}>
    <input
      data-testid="project-name-input"
      bind:value={newProjectName}
      placeholder="New project name"
      aria-label="New project name"
    />
    <button data-testid="project-create-button" type="submit" disabled={isSaving || !newProjectName.trim()}>
      Create project
    </button>
  </form>
{/snippet}

{#snippet writePolicyChoice()}
  <fieldset class="write-policy-choice" data-testid="project-write-policy-choice">
    <legend>{$text('settings.projects.write_policy_prompt')}</legend>
    <label>
      <input data-testid="project-write-policy-apply-and-show" type="radio" name="project-write-policy" value="apply_and_show" bind:group={newProjectWriteMode} />
      <span><strong>{$text('settings.projects.write_mode_apply_and_show')}</strong><small>{$text('settings.projects.write_mode_apply_and_show_description')}</small></span>
    </label>
    <label>
      <input data-testid="project-write-policy-always-ask" type="radio" name="project-write-policy" value="always_ask" bind:group={newProjectWriteMode} />
      <span><strong>{$text('settings.projects.write_mode_always_ask')}</strong><small>{$text('settings.projects.write_mode_always_ask_description')}</small></span>
    </label>
  </fieldset>
{/snippet}

{#snippet projectList(showEmpty = true)}
  {#if isLoading}
    <p class="muted">Loading projects...</p>
  {:else if hasLoadError}
    <div class="load-error" data-testid="projects-load-error">
      <p>Failed to load projects.</p>
      <button type="button" onclick={() => void refreshProjects()}>Retry</button>
    </div>
  {:else if sortedProjects.length === 0 && showEmpty}
    <p class="muted">No projects yet. Create one to start organizing saved work.</p>
  {:else}
    <div class="project-list" data-testid="project-list">
      {#each sortedProjects as project (project.project_id)}
        <article
          class:active={selectedProject?.project_id === project.project_id}
          class="project-card"
          data-testid="project-card"
        >
          <button type="button" onclick={() => void selectProject(project)}>
            <span class="sidebar-project-icon" aria-hidden="true">{project.icon || 'folder'}</span>
            <span class="sidebar-project-copy">
              <strong>{project.name || 'Untitled project'}</strong>
              <small>{project.encrypted.item_count ?? 0} items</small>
            </span>
          </button>
          <a href={projectStateHref(project.project_id)} aria-label={`Open ${project.name || 'Untitled project'}`} data-testid="project-detail-link" onclick={(event) => { event.preventDefault(); void selectProject(project); }}>›</a>
        </article>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet selectedProjectDetails()}
  {#if selectedProject}
      <ProjectWorkspaceHeader
        title={selectedProject.name || 'Untitled project'}
        description={selectedProject.description || 'Add chats, embeds, PDFs, sheets, images, audio, video, code, mail, and files.'}
        icon={selectedProject.icon || 'folder'}
        startedAt={selectedProject.encrypted.created_at}
        onSaveTitle={saveSelectedProjectTitle}
        onSaveDescription={saveSelectedProjectDescription}
        onSettings={openSelectedProjectSettings}
        onDelete={() => void handleDeleteProject(selectedProject as ProjectViewModel)}
        onClose={openProjectsHome}
      />
      <input bind:this={uploadInput} type="file" onchange={handleUploadSelected} hidden />

      <div class="project-tabs" data-testid="project-tabs">
        <SettingsTabs
          tabs={projectTabs}
          bind:activeTab
          maxVisibleTabs={4}
          testIdPrefix="project-tab"
        />
      </div>

      {#if activeTab === 'overview'}
        <section class="project-panel overview-panel" role="tabpanel" id="tabpanel-overview" data-testid="project-overview-panel">
          <ProjectChatsSection {items} presentations={previewState?.chatPresentations} />
          {#if selectedProject && !previewState}<ProjectChecksPanel project={selectedProject} />{/if}
          <ProjectReadme
            state={readmeState}
            onUpload={() => uploadInput?.click()}
            onCreate={() => (showCreateMenu = !showCreateMenu)}
            onRetry={() => void retryProjectReadme()}
          />
          {#if showCreateMenu}
            <div class="create-menu" data-testid="project-create-menu">
              <button type="button" data-testid="project-create-chat" onclick={startProjectChat}>
                <span class="menu-icon chat-icon" aria-hidden="true"></span>
                <span><strong>New chat</strong><small>Start a chat inside this project</small></span>
              </button>
              <button type="button" data-testid="project-create-workflow" onclick={startProjectWorkflow}>
                <span class="menu-icon workflow-icon" aria-hidden="true"></span>
                <span><strong>New workflow</strong><small>Build a workflow for this project</small></span>
              </button>
              <button type="button" data-testid="project-create-plan" onclick={startProjectPlan}>
                <span class="menu-icon plan-icon" aria-hidden="true"></span>
                <span><strong>New plan</strong><small>Plan work for this project</small></span>
              </button>
              {#if canCreateFiles}<ProjectCreateFileEntries variant="root" onCreate={createProjectFile} onCreateFolder={createProjectSubfolder} />{/if}
            </div>
          {/if}
          {#if readmeState.status === 'empty'}
            <div class="legacy-empty-contract" data-testid="project-empty-items" aria-hidden="true"></div>
          {/if}
        </section>
      {:else if activeTab === 'timeline'}
        <section class="project-panel" role="tabpanel" id="tabpanel-timeline" data-testid="project-timeline-panel">{#if selectedProject}<ProjectTimelinePanel projectId={selectedProject.project_id} teamId={selectedProject.teamId ?? null} onOpenFile={openTimelineFile} />{/if}</section>
      {:else if activeTab === 'folders'}
      <section class="project-panel folders-panel" class:viewer-split-open={viewerSplitOpen} role="tabpanel" id="tabpanel-folders" data-testid="project-folders-panel">
        <div class="folder-summary-row">
          <strong>{projectSearchActive ? `${orderedSearchResults.length} search ${orderedSearchResults.length === 1 ? 'result' : 'results'}` : activeRemoteSource ? `${remoteEntryCountLabel} entries` : `${browserFolders.length + browserVirtualFolders.length} folders, ${browserItems.length + browserSpecifications.length} files and embeds`}</strong>
          <label class="folder-search">
            <span class="search-icon" aria-hidden="true"></span>
            <span class="sr-only">Search project files</span>
            <input bind:value={folderSearchQuery} type="search" placeholder="Search" data-testid="project-folder-search" oninput={handleFolderSearchInput} onkeydown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void searchProjectFiles(); } }} />
          </label>
          <button class="sort-button" type="button" data-testid="project-folder-sort" disabled={!!activeRemoteSource || projectSearchActive} aria-label={activeRemoteSource ? 'Files sorted by name' : sortNewestFirst ? 'Show oldest first' : 'Show most recent first'} onclick={() => (sortNewestFirst = !sortNewestFirst)}>
            <span>{activeRemoteSource || projectSearchActive ? 'Name A–Z' : sortNewestFirst ? 'Most recent first' : 'Oldest first'}</span>
            <span class="sort-icon" aria-hidden="true"></span>
          </button>
        </div>

      <section class="project-section">
        {#if currentFolder || currentVirtualPath !== null || activeRemoteSource}
          {#if !activeRemoteSource || remotePathParts.length > 0}
          <div class="section-title">
            <div>
              {#if !activeRemoteSource}<h3>{currentVirtualPath?.split('/').at(-1) || currentFolder?.name || 'Untitled folder'}</h3>{/if}
            <nav class="project-breadcrumbs" aria-label="Project folder path">
              <button class="breadcrumb-button" type="button" onclick={openRoot} aria-label="Project root">/</button>
              {#each currentFolderTrail as folder, index (folder.folder_id)}
                {#if index > 0}<span class="breadcrumb-separator">/</span>{/if}
                {#if index === currentFolderTrail.length - 1}
                  <span class="breadcrumb-current" aria-current="page">{folder.name || 'Untitled folder'}</span>
                {:else}
                  <button class="breadcrumb-button" type="button" onclick={() => void openFolder(folder)}>{folder.name || 'Untitled folder'}</button>
                {/if}
              {/each}
              {#each virtualFolderTrail as folder, index (folder.path)}
                {#if index > 0}<span class="breadcrumb-separator">/</span>{/if}
                {#if index === virtualFolderTrail.length - 1}
                  <span class="breadcrumb-current" aria-current="page">{folder.name}</span>
                {:else}
                  <button class="breadcrumb-button" type="button" onclick={() => openVirtualFolder(folder)}>{folder.name}</button>
                {/if}
              {/each}
              {#if activeRemoteSource}
                <button class="breadcrumb-button" type="button" data-testid="project-source-root"
                  onclick={() => void browseRemoteSource(activeRemoteSource)}>{activeRemoteSource.displayName || activeRemoteSource.source_id}</button>
                {#if remotePathParts.length > 0}<span class="breadcrumb-separator">/</span>{/if}
                {#each remotePathParts as part, index}
                  {#if index === remotePathParts.length - 1}
                    <span class="breadcrumb-current" aria-current="page">{part}</span>
                  {:else}
                    <button class="breadcrumb-button" type="button" onclick={() => void browseRemoteSource(activeRemoteSource, remotePathParts.slice(0, index + 1).join('/'), 0, false,
                      !!remoteLinkOnlyRoot && (remotePathParts.slice(0, index + 1).join('/') === remoteLinkOnlyRoot
                        || remotePathParts.slice(0, index + 1).join('/').startsWith(`${remoteLinkOnlyRoot}/`)))}>{part}</button>
                  {/if}
                  {#if index < remotePathParts.length - 1}<span class="breadcrumb-separator">/</span>{/if}
                {/each}
              {/if}
              </nav>
            </div>
          </div>
          {/if}
        {/if}

          <p class="muted" data-testid="project-files-location">
            {projectMachineName ?? (activeRemoteSource
              ? activeRemoteSource.displayName || $text('projects.location_machine')
              : $text('projects.location_cloud'))}
          </p>
          {#if specificationFiles.failed && (atFilesRoot || !!activeRemoteSourceId && remotePath === '.' || projectSearchActive)}
            <p class="remote-error" role="alert" data-testid="project-specifications-error">
              {$text('specifications.project.load_error')}
              <button type="button" data-testid="project-specification-list-retry" onclick={() => { specificationFiles.refresh(); }}>{$text('specifications.project.retry')}</button>
            </p>
          {/if}
          {#if openSpecificationId && !previewState}
            {#key `${selectedProject.project_id}:${openSpecificationId}`}
              <ProjectSpecificationReader
                project={selectedProject}
                specificationId={openSpecificationId}
                onClose={() => { openSpecificationId = null; }}
                onApproved={() => { specificationFiles.refresh(); }}
                onProjectUpdated={(updated) => {
                  updateProjectInList(updated);
                  if (selectedProject?.project_id === updated.project_id) selectedProject = updated;
                }}
              />
            {/key}
          {/if}

          <div class="browser-toolbar">
            <span class="muted">{projectSearchActive ? `${orderedSearchResults.length} ${orderedSearchResults.length === 1 ? 'match' : 'matches'}` : activeRemoteSource ? `${remotePageIndex * FILES_PAGE_SIZE + (visibleRemoteRows.length ? 1 : 0)}–${remotePageIndex * FILES_PAGE_SIZE + visibleRemoteRows.length} of ${remoteEntryCountLabel} entries` : `${storedEntryCount} entries`}</span>
            <div class="file-selection-actions" data-testid="project-file-selection-actions">
              {#if selectingRemoteEntries}
                <span class="selected-count">{selectedRemoteEntries.length + selectedStoredItems.length} selected</span>
                <button type="button" data-testid="project-file-copy-selected" disabled={selectedRemoteEntries.length + selectedStoredItems.length === 0 || remoteTransferBusy} onclick={() => stageSelectedFiles('copy')}>Copy</button>
                <button type="button" data-testid="project-file-move-selected" disabled={selectedRemoteEntries.length + selectedStoredItems.length === 0 || remoteTransferBusy} onclick={() => stageSelectedFiles('move')}>Move</button>
                <button type="button" data-testid="project-file-cancel-selection" onclick={() => { selectingRemoteEntries = false; selectedRemoteEntries = []; selectedStoredItems = []; }}>Cancel</button>
              {:else}
                {#if stagedRemoteTransfer?.projectId === selectedProject.project_id && stagedRemoteTransfer.sourceId === activeRemoteSource?.source_id}
                  <button type="button" data-testid="project-file-commit-transfer" disabled={remoteTransferBusy} onclick={() => void commitRemoteTransfer()}>{stagedRemoteTransfer.mode === 'copy' ? 'Paste' : 'Move here'}</button>
                  <button type="button" data-testid="project-file-cancel-transfer" disabled={remoteTransferBusy} onclick={() => (stagedRemoteTransfer = null)}>Cancel</button>
                {/if}
                {#if stagedStoredTransfer?.projectId === selectedProject.project_id && (activeRemoteSource || currentVirtualPath !== null)}
                  <button type="button" data-testid="project-link-transfer-destination" onclick={openRoot}>Choose destination folder</button>
                  <span class="muted">Linked items are pasted into OpenMates folders.</span>
                {/if}
                {#if stagedStoredTransfer?.projectId === selectedProject.project_id && !activeRemoteSource && currentVirtualPath === null}
                  <button type="button" data-testid="project-file-commit-transfer" disabled={remoteTransferBusy} onclick={() => void commitStoredTransfer()}>{stagedStoredTransfer.mode === 'copy' ? 'Paste' : 'Move here'}</button>
                  <button type="button" data-testid="project-file-cancel-transfer" disabled={remoteTransferBusy} onclick={() => (stagedStoredTransfer = null)}>Cancel</button>
                {/if}
                <button type="button" data-testid="project-file-select" onclick={() => { selectingRemoteEntries = true; selectedRemoteEntries = []; selectedStoredItems = []; }}>Select</button>
              {/if}
            </div>
            <div class="view-toggle" aria-label="Project view mode">
              <button type="button" class:active={viewMode === 'tile'} onclick={() => (viewMode = 'tile')}>Tile</button>
              <button type="button" class:active={viewMode === 'list'} onclick={() => (viewMode = 'list')}>List</button>
            </div>
          </div>

        <div class:browser-grid={viewMode === 'tile'} class:browser-list={viewMode === 'list'} data-testid="project-browser-list">
            <div class="project-action-expander" class:expanded={showCreateMenu} data-testid="project-action-expander">
            <div class="project-actions" data-testid="project-folder-actions">
              <button type="button" onclick={() => { specificationFiles.refresh(); void refreshSelectedProject(); }} disabled={isSaving}>
                <span class="tray-icon sync-icon" aria-hidden="true"></span><span>Sync</span>
              </button>
              <button type="button" onclick={() => uploadInput?.click()} disabled={isSaving} data-testid="project-upload-button">
                <span class="tray-icon upload-icon" aria-hidden="true"></span><span>Upload</span>
              </button>
              <button type="button" onclick={() => (showCreateMenu = !showCreateMenu)} aria-expanded={showCreateMenu} aria-controls="project-folder-create-menu" data-testid="project-folder-create-menu-button">
                <span class="clickable-icon icon_create project-create-action-icon" aria-hidden="true"></span><span>Create</span>
              </button>
            </div>
            {#if showCreateMenu}
              <div class="create-menu folder-create-menu" id="project-folder-create-menu" data-testid="project-create-menu">
                <button type="button" data-testid="project-create-chat" onclick={startProjectChat}><span class="menu-icon chat-icon" aria-hidden="true"></span><span><strong>New chat</strong></span></button>
                <button type="button" data-testid="project-create-workflow" onclick={startProjectWorkflow}><span class="menu-icon workflow-icon" aria-hidden="true"></span><span><strong>New workflow</strong></span></button>
                <button type="button" data-testid="project-create-plan" onclick={startProjectPlan}><span class="menu-icon plan-icon" aria-hidden="true"></span><span><strong>New plan</strong></span></button>
                {#if canCreateFiles}<ProjectCreateFileEntries variant="folder" onCreate={createProjectFile} onCreateFolder={createProjectSubfolder} />{/if}
              </div>
            {/if}
            </div>
            {#if projectSearchActive}
              <div class="project-search-results" data-testid="project-remote-search-results">
                {#if projectSearchLoading}
                  <p class="search-section-heading" data-testid="project-search-loading">Searching Project files and folders...</p>
                {/if}
                {#if projectSearchError}
                  <p class="remote-error search-section-heading">{projectSearchError}</p>
                  {#if remoteNeedsSignIn}
                    <button class="search-section-heading" type="button" data-testid="project-source-relogin" onclick={() => void signOutToReconnectSource()}>{$text('projects.source_session_relogin')}</button>
                  {/if}
                {/if}
                {#if searchPageIndex === 0 || searchPageCurrent.length > 0}
                  <h3 class="search-section-heading" data-testid="project-search-current-heading">{$text('projects.search_current_folder')}</h3>
                  {#each searchPageCurrent as result (searchResultKey(result))}
                    {@render projectSearchCard(result)}
                  {/each}
                  {#if searchPageIndex === 0 && searchPageCurrent.length === 0 && !projectSearchLoading}
                    <p class="search-section-heading muted">No matches in this folder.</p>
                  {/if}
                {/if}
                {#if searchPageAcross.length > 0 || searchPageIndex === 0}
                  <h3 class="search-section-heading" data-testid="project-search-across-heading">{$text('projects.search_across_project', { values: { project: selectedProject.name || 'Project' } })}</h3>
                  {#each searchPageAcross as result (searchResultKey(result))}
                    {@render projectSearchCard(result)}
                  {/each}
                  {#if searchPageIndex === 0 && searchPageAcross.length === 0 && !projectSearchLoading}
                    <p class="search-section-heading muted">No other matches in this Project.</p>
                  {/if}
                {/if}
                {#if projectSearchOmitted > 0}
                  <p class="remote-limit-notice search-section-heading" data-testid="project-remote-results-truncated">{$text('projects.remote_results_limited')}</p>
                {/if}
                {#if orderedSearchResults.length > FILES_PAGE_SIZE}
                  <nav class="files-page-controls" data-testid="project-search-page-controls" aria-label="Project search result pages">
                    <button type="button" disabled={searchPageIndex === 0} onclick={() => { searchPageIndex -= 1; void scrollToFilesStart(); }}>Previous</button>
                    <span>Page {searchPageIndex + 1} of {Math.ceil(orderedSearchResults.length / FILES_PAGE_SIZE)}</span>
                    <button type="button" disabled={(searchPageIndex + 1) * FILES_PAGE_SIZE >= orderedSearchResults.length} onclick={() => { searchPageIndex += 1; void scrollToFilesStart(); }}>Next</button>
                  </nav>
                {/if}
              </div>
            {:else}
            {#if storedEntryCount === 0 && !activeRemoteSource && !specificationFiles.loading && !specificationFiles.failed}
              <div class="empty-state" data-testid="project-empty-items">
                <h3>{normalizedFolderSearch ? 'No matching project items' : 'No project items yet'}</h3>
                <p>{normalizedFolderSearch ? 'Try a different search.' : 'Upload a file or use “Add to project” from chats and embed fullscreen views.'}</p>
              </div>
            {/if}
            {#snippet storedItemEntry(item: (typeof pageBrowserItems)[number])}
              <div class="stored-item-entry" class:selected={storedItemSelected(item.project_item_id)}
                onclickcapture={(event) => handleStoredSelectionClick(event, item)}
                oncontextmenucapture={(event) => openStoredContextMenu(event, item)}>
              <ProjectBrowserItem
                projectId={selectedProject.project_id}
                teamId={selectedProject.teamId}
                {item}
                {viewMode}
                displayName={projectBrowserItemName(item)}
                chatPresentation={previewState?.chatPresentations?.[item.target_id]}
                loadProjectEmbed={loadProjectEmbed}
                onOpenFullscreen={openStoredFullscreen}
              />
              </div>
            {/snippet}
            <!-- The application card leads its folder, ahead of subfolders and files. -->
            {#each pageBrowserItems.filter((item) => !!projectApplicationFolder(item)) as item (item.project_item_id)}
              {@render storedItemEntry(item)}
            {/each}
            {#each pageBrowserFolders as folder (folder.folder_id)}
              {@const cardEntries = folderCardEntries(folder)}
              {#if viewMode === 'tile'}
                <div class="folder-preview" data-testid="project-folder-card">
                  <UnifiedEmbedPreview
                    id={folder.folder_id}
                    presentationOnly
                    appId="files"
                    skillId="file"
                    skillIconName="files"
                    appIconName="files"
                    status="finished"
                    skillName={folder.name || 'Untitled folder'}
                    customStatusText={`${cardEntries.length} ${cardEntries.length === 1 ? 'file' : 'files'}`}
                    showSkillIcon={false}
                    onFullscreen={() => void openFolder(folder)}
                  >
                    {#snippet details()}
                      <span class="folder-card-contents">
                        {#each cardEntries.slice(0, 3) as entry (`${entry.kind}:${entry.name}`)}
                          <span class="folder-child-row" data-testid="project-folder-child"><span class:child-folder={entry.kind === 'folder'} class="folder-child-icon" aria-hidden="true"></span><span>{entry.name}</span><small>{entry.detail}</small></span>
                        {:else}
                          <span class="folder-empty-row">Empty folder</span>
                        {/each}
                        {#if cardEntries.length > 3}
                          <span class="folder-more-row">+ {cardEntries.length - 3} more files &amp; folders</span>
                        {/if}
                      </span>
                    {/snippet}
                  </UnifiedEmbedPreview>
                </div>
              {:else}
                <button class="folder-entry list" data-testid="project-folder-card" type="button" onclick={() => void openFolder(folder)}>
                  <span class="remote-list-icon" data-app="files" aria-hidden="true"></span>
                  <strong>{folder.name || 'Untitled folder'}</strong>
                  <small>{cardEntries.length} {cardEntries.length === 1 ? 'file' : 'files'}</small>
                </button>
              {/if}
            {/each}
            {#each pageVirtualFolders as folder (folder.path)}
              {#if viewMode === 'tile'}
                <div class="folder-preview remote-preview-badged" data-testid="project-virtual-folder-card">
                  <span class="remote-cloud-badge" data-testid="project-remote-cloud-badge" role="img" aria-label="Stored remotely" title="Stored remotely"></span>
                  <UnifiedEmbedPreview
                    id={folder.path}
                    presentationOnly
                    appId="files"
                    skillId="file"
                    skillIconName="files"
                    appIconName="files"
                    status="finished"
                    skillName={folder.name}
                    customStatusText={`${folder.children?.length ?? 0} ${(folder.children?.length ?? 0) === 1 ? 'entry' : 'entries'}`}
                    showSkillIcon={false}
                    onFullscreen={() => openVirtualFolder(folder)}
                  >
                    {#snippet details()}
                      <span class="folder-card-contents">
                        {#each (folder.children ?? []).slice(0, 3) as entry (`${entry.kind}:${entry.name}`)}
                          <span class="folder-child-row" data-testid="project-folder-child"><span class:child-folder={entry.kind === 'folder'} class="folder-child-icon" aria-hidden="true"></span><span>{entry.name}</span><small>{entry.kind === 'folder' ? 'Folder' : 'File'}</small></span>
                        {:else}
                          <span class="folder-empty-row">Empty folder</span>
                        {/each}
                        {#if (folder.children?.length ?? 0) > 3}
                          <span class="folder-more-row">+ {(folder.children?.length ?? 0) - 3} more files &amp; folders</span>
                        {/if}
                      </span>
                    {/snippet}
                  </UnifiedEmbedPreview>
                </div>
              {:else}
                <button class="folder-entry list remote-preview-badged" data-testid="project-virtual-folder-card" type="button" onclick={() => openVirtualFolder(folder)}>
                  <span class="remote-cloud-badge" data-testid="project-remote-cloud-badge" role="img" aria-label="Stored remotely" title="Stored remotely"></span>
                  <span class="remote-list-icon" data-app="files" aria-hidden="true"></span>
                  <strong>{folder.name}</strong>
                  <small>{folder.children?.length ?? 0} {(folder.children?.length ?? 0) === 1 ? 'entry' : 'entries'}</small>
                </button>
              {/if}
            {/each}
            {#each pageBrowserItems.filter((item) => !projectApplicationFolder(item)) as item (item.project_item_id)}
              {@render storedItemEntry(item)}
            {/each}
            {#each pageBrowserSources as source (source.source_id)}
              {#if viewMode === 'tile'}
                <div class="folder-preview remote-preview-badged" data-testid="project-connected-source-root" data-status={source.status}>
                  <span class="remote-cloud-badge" data-testid="project-remote-cloud-badge" role="img" aria-label="Stored remotely" title="Stored remotely"></span>
                  <UnifiedEmbedPreview
                    id={source.source_id}
                    presentationOnly
                    appId="files"
                    skillId="file"
                    skillIconName="files"
                    appIconName="files"
                    status={source.status === 'connected' || source.status === 'offline' ? 'finished' : 'failed'}
                    skillName={source.displayName || source.source_id}
                    customStatusText={source.status === 'connected' ? remoteRootStatus(source.source_id) : source.status.replaceAll('_', ' ')}
                    showSkillIcon={false}
                    onFullscreen={source.status === 'connected' || source.status === 'offline' ? () => void browseRemoteSource(source) : undefined}
                  >
                    {#snippet details()}
                      <span class="folder-card-contents">
                        {#each remoteRootChildren(source.source_id) as child (child.path)}
                          <span class="folder-child-row"><span class:child-folder={child.kind === 'directory'} class="folder-child-icon" aria-hidden="true"></span><span>{child.path.split('/').at(-1) || child.path}</span></span>
                        {:else}
                          <span class="folder-empty-row">{source.status === 'connected' ? remoteRootEntries[source.source_id] ? 'Empty folder' : remoteRootStatus(source.source_id) : source.status.replaceAll('_', ' ')}</span>
                        {/each}
                        {#if (remoteRootOmitted[source.source_id] ?? 0) > 0}
                          <span class="folder-more-row">More files &amp; folders</span>
                        {:else if (remoteRootEntries[source.source_id]?.length ?? 0) > 3}
                          <span class="folder-more-row">+ {(remoteRootEntries[source.source_id]?.length ?? 0) - 3} more files &amp; folders</span>
                        {/if}
                      </span>
                    {/snippet}
                  </UnifiedEmbedPreview>
                </div>
              {:else}
                <button
                  class="source-root-entry list remote-preview-badged"
                  data-testid="project-connected-source-root"
                  data-status={source.status}
                  type="button"
                  disabled={source.status !== 'connected' && source.status !== 'offline'}
                  onclick={() => void browseRemoteSource(source)}
                >
                  <span class="remote-cloud-badge" data-testid="project-remote-cloud-badge" role="img" aria-label="Stored remotely" title="Stored remotely"></span>
                  <span class="remote-list-icon" data-app="files" aria-hidden="true"></span>
                  <strong>{source.displayName || source.source_id}</strong>
                  <small>{source.status === 'connected' ? remoteRootStatus(source.source_id) : source.status.replaceAll('_', ' ')}</small>
                </button>
              {/if}
            {/each}
            {#each pageSpecifications as item (item.id)}
              {@render specificationFile(item)}
            {/each}
            {#if !activeRemoteSource && storedEntryCount > FILES_PAGE_SIZE}
              <nav class="files-page-controls" data-testid="project-files-page-controls" aria-label="Project file pages">
                <button type="button" disabled={storedPageIndex === 0} onclick={() => showStoredPage(storedPageIndex - 1)}>Previous</button>
                <span>Page {storedPageIndex + 1} of {Math.ceil(storedEntryCount / FILES_PAGE_SIZE)}</span>
                <button type="button" disabled={(storedPageIndex + 1) * FILES_PAGE_SIZE >= storedEntryCount} onclick={() => showStoredPage(storedPageIndex + 1)}>Next</button>
              </nav>
            {/if}
        {#if activeRemoteSource}
          <div class="remote-browser" data-testid="project-remote-browser">
            {#if remoteError}
              <p class="remote-error" data-testid="project-remote-error">{remoteError}</p>
              {#if remoteNeedsSignIn}
                <button type="button" data-testid="project-source-relogin" onclick={() => void signOutToReconnectSource()}>
                  {$text('projects.source_session_relogin')}
                </button>
              {/if}
            {/if}
            {#if remoteOmittedCount > 0 && !remoteNextCursor}
              <p class="remote-limit-notice" data-testid="project-remote-results-truncated">{$text('projects.remote_results_limited')}</p>
            {/if}
            {#if isRemoteLoading}
              <p class="muted" data-testid="project-remote-loading">Loading from your device...</p>
            {:else}
              <div class="remote-results" data-testid="project-remote-directory-results">
                {#each visibleRemoteRows as row (row.key)}
                  {#if row.kind === 'specification'}
                    {@render specificationFile(row.item)}
                  {:else if row.kind === 'chat'}
                    <div class="stored-item-entry" data-project-entry={row.key} class:selected={storedItemSelected(row.item.project_item_id)}
                      onclickcapture={(event) => handleStoredSelectionClick(event, row.item)}
                      oncontextmenucapture={(event) => openStoredContextMenu(event, row.item)}>
                      <ProjectBrowserItem projectId={selectedProject.project_id} teamId={selectedProject.teamId} item={row.item} {viewMode} chatPresentation={previewState?.chatPresentations?.[row.item.target_id]} onOpenFullscreen={openStoredFullscreen} />
                    </div>
                  {:else if row.kind === 'chat-folder'}
                    {#if viewMode === 'list'}
                      <button class="remote-list-entry" data-testid="project-chat-folder" data-path={row.path} data-project-entry={row.key} type="button" onclick={() => void browseRemoteSource(activeRemoteSource, row.path, 0, false, true)}>
                        <span class="remote-list-icon" data-app="files" aria-hidden="true"></span><strong>{row.name}</strong><small>Chats</small>
                      </button>
                    {:else}
                      <div class="folder-preview" data-testid="project-chat-folder" data-path={row.path} data-project-entry={row.key}>
                        <UnifiedEmbedPreview id={row.key} presentationOnly appId="files" skillId="file" skillIconName="files" appIconName="files"
                          status="finished" skillName={row.name} customStatusText="Chats" showSkillIcon={false}
                          onFullscreen={() => void browseRemoteSource(activeRemoteSource, row.path, 0, false, true)} />
                      </div>
                    {/if}
                  {:else}
                  {@const entry = row.entry}
                  {#if entry.kind === 'directory'}
                    {#if viewMode === 'list'}
                      <button class="remote-list-entry" class:selected={remoteEntrySelected(activeRemoteSource.source_id, entry.path)} data-testid="project-remote-entry" data-project-entry={row.key} data-kind="directory" type="button"
                        onclick={(event) => selectingRemoteEntries ? handleRemoteSelectionClick(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'directory' }) : void openRemoteEntry(activeRemoteSource, entry)}
                        oncontextmenu={(event) => openRemoteContextMenu(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'directory' })}>
                        <span class="remote-list-icon" data-app="files" aria-hidden="true"></span>
                        <strong>{entry.path.split('/').at(-1) || entry.path}</strong>
                        <small>{remoteFolderStatus(entry)}</small>
                      </button>
                    {:else}
                    <div class="folder-preview remote-preview-badged" class:selected={remoteEntrySelected(activeRemoteSource.source_id, entry.path)} data-testid="project-remote-entry" data-project-entry={row.key} data-kind="directory"
                      onclickcapture={(event) => handleRemoteSelectionClick(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'directory' })}
                      oncontextmenucapture={(event) => openRemoteContextMenu(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'directory' })}>
                      <span class="remote-cloud-badge" data-testid="project-remote-cloud-badge" role="img" aria-label="Stored remotely" title="Stored remotely"></span>
                      <UnifiedEmbedPreview
                        id={`${activeRemoteSource.source_id}:${entry.path}`}
                        presentationOnly
                        appId="files"
                        skillId="file"
                        skillIconName="files"
                        appIconName="files"
                        status="finished"
                        skillName={entry.path.split('/').filter(Boolean).pop() || entry.path}
                        customStatusText={remoteFolderStatus(entry)}
                        showSkillIcon={false}
                        onFullscreen={() => void openRemoteEntry(activeRemoteSource, entry)}
                      >
                        {#snippet details()}
                          <span class="folder-card-contents">
                            {#each entry.children ?? [] as child (child.path)}
                              <span class="folder-child-row" data-testid="project-remote-folder-child"><span class:child-folder={child.kind === 'directory'} class="folder-child-icon" aria-hidden="true"></span><span>{child.path.split('/').at(-1) || child.path}</span></span>
                            {:else}
                              <span class="folder-empty-row">{entry.childSummaryTruncated ? 'Preview limited' : entry.childFileCount === 0 && entry.childFolderCount === 0 ? 'Empty folder' : 'Open to view contents'}</span>
                            {/each}
                            {#if entry.childSummaryTruncated}
                              <span class="folder-more-row">More files &amp; folders</span>
                            {:else if (entry.childFileCount ?? 0) + (entry.childFolderCount ?? 0) > (entry.children?.length ?? 0)}
                              <span class="folder-more-row">+ {(entry.childFileCount ?? 0) + (entry.childFolderCount ?? 0) - (entry.children?.length ?? 0)} more files &amp; folders</span>
                            {/if}
                          </span>
                        {/snippet}
                      </UnifiedEmbedPreview>
                    </div>
                    {/if}
                  {:else}
                    {@const previewEntry = remoteEntryPreview(activeRemoteSource, entry)}
                    {#if viewMode === 'list'}
                      <button class="remote-list-entry" class:selected={remoteEntrySelected(activeRemoteSource.source_id, entry.path)} data-testid="project-remote-entry" data-project-entry={row.key} data-kind="file" type="button"
                        onclick={(event) => selectingRemoteEntries ? handleRemoteSelectionClick(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'file' }) : void openRemoteFile(activeRemoteSource, entry.path)}
                        oncontextmenu={(event) => openRemoteContextMenu(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'file' })}>
                        <span class="remote-list-icon" data-app={remoteListApp(entry.path)} aria-hidden="true"></span>
                        <strong>{entry.path.split('/').at(-1) || entry.path}</strong>
                        <small>{entry.sizeBytes === undefined ? 'File' : remoteFileSizeLabel(entry.sizeBytes)}</small>
                      </button>
                    {:else}
                    <div class="remote-file-entry" class:selected={remoteEntrySelected(activeRemoteSource.source_id, entry.path)} data-testid="project-remote-entry" data-project-entry={row.key} data-kind="file"
                      onclickcapture={(event) => handleRemoteSelectionClick(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'file' })}
                      oncontextmenucapture={(event) => openRemoteContextMenu(event, { sourceId: activeRemoteSource.source_id, path: entry.path, kind: 'file' })}>
                      <ProjectRemotePreviewCard
                        preview={previewEntry.preview}
                        sourceLabel={previewEntry.sourceLabel}
                        previewOnly={viewerSplitOpen}
                        imageSrc={remoteImageUrls[`${activeRemoteSource.source_id}:${entry.path}`]}
                        onOpenFullscreen={() => void openRemoteFile(activeRemoteSource, entry.path)}
                        onOpenFile={() => void openRemoteFileDetails(activeRemoteSource, entry.path, entry.sizeBytes)}
                      />
                    </div>
                    {/if}
                  {/if}
                  {/if}
                {/each}
                {#if visibleRemoteRows.length === 0}
                  <p class="muted">No readable entries in this folder.</p>
                {/if}
              </div>
            {/if}
            {#if !isRemoteLoading && (remotePageIndex > 0 || remoteHasNextPage)}
              <nav class="files-page-controls" data-testid="project-remote-page-controls" aria-label="Connected folder pages">
                <button type="button" disabled={remotePageIndex === 0} onclick={() => void showRemotePage(remotePageIndex - 1)}>Previous</button>
                <span>Page {remotePageIndex + 1}</span>
                <button type="button" disabled={!remoteHasNextPage} onclick={() => void showRemotePage(remotePageIndex + 1)}>Next</button>
              </nav>
            {/if}
            <div class="source-previews">
              {#each remotePreviewEntries.filter((entry) => entry.preview.embed.content.source_id === activeRemoteSource.source_id
                && !remoteEntries.some((remoteEntry) => remoteEntry.path === entry.preview.embed.content.path)) as previewEntry (previewEntry.preview.embed.embed_id)}
                {#if viewMode === 'list'}
                  <button class="remote-list-entry" class:selected={remoteEntrySelected(activeRemoteSource.source_id, previewEntry.preview.embed.content.path)} type="button"
                    onclick={(event) => selectingRemoteEntries ? handleRemoteSelectionClick(event, { sourceId: activeRemoteSource.source_id, path: previewEntry.preview.embed.content.path, kind: 'file' }) : void openRemotePreview(previewEntry.preview)}
                    oncontextmenu={(event) => openRemoteContextMenu(event, { sourceId: activeRemoteSource.source_id, path: previewEntry.preview.embed.content.path, kind: 'file' })}>
                    <span class="remote-list-icon" data-app={remoteListApp(previewEntry.preview.embed.content.path)} aria-hidden="true"></span>
                    <strong>{previewEntry.preview.embed.content.display_name}</strong>
                    <small>File</small>
                  </button>
                {:else}
                <div class="remote-file-entry" class:selected={remoteEntrySelected(activeRemoteSource.source_id, previewEntry.preview.embed.content.path)}
                  onclickcapture={(event) => handleRemoteSelectionClick(event, { sourceId: activeRemoteSource.source_id, path: previewEntry.preview.embed.content.path, kind: 'file' })}
                  oncontextmenucapture={(event) => openRemoteContextMenu(event, { sourceId: activeRemoteSource.source_id, path: previewEntry.preview.embed.content.path, kind: 'file' })}>
                <ProjectRemotePreviewCard
                  preview={previewEntry.preview}
                  sourceLabel={previewEntry.sourceLabel}
                  previewOnly={viewerSplitOpen}
                  imageSrc={remoteImageUrls[`${activeRemoteSource.source_id}:${previewEntry.preview.embed.content.path}`]}
                  onOpenFullscreen={() => void openRemotePreview(previewEntry.preview)}
                  onOpenFile={() => void openRemoteFileDetails(activeRemoteSource, previewEntry.preview.embed.content.path, previewEntry.preview.embed.content.size_bytes)}
                />
                </div>
                {/if}
              {/each}
            </div>
          </div>
        {/if}
        {/if}
        </div>
      </section>


      </section>
      {:else}
      <section class="project-panel tasks-panel" role="tabpanel" id="tabpanel-tasks" data-testid="project-tasks-panel">
        {#key selectedProject.project_id}
          <TasksPage
            projectId={selectedProject.project_id}
            compact
            previewTasks={previewState?.tasks ?? null}
            previewProjectNames={previewState ? { [selectedProject.project_id]: selectedProject.name || 'Untitled project' } : {}}
            onOpenTask={(task, canAssignCodex, onTaskChange) => {
              projectTaskOverlay = { task, canAssignCodex, onTaskChange };
            }}
          />
        {/key}
      </section>
      {/if}
    {:else}
      <div class="empty-state large">
        <h2>Continue where you left off</h2>
        <p>Create your first project to organize chats, embeds, and uploads around a goal.</p>
      </div>
    {/if}
{/snippet}

{#if variant === 'sidebar'}
  <aside class="projects-sidebar-panel" aria-label="Projects" data-testid="projects-sidebar">
    <div class="top-buttons-container">
      <div class="top-buttons">
        <button
          class="clickable-icon icon_close top-button right"
          aria-label="Close projects"
          onclick={() => panelState.closeChats()}
          type="button"
        ></button>
      </div>
    </div>
    <div class="projects-sidebar-scroll">
      <h2 class="group-title">Projects</h2>
      {@render createProjectForm(true)}
      {@render projectList()}
    </div>
  </aside>
{:else}
  {#if quickCreate}
    <ProjectQuickCreate initialKind={quickCreate.kind} onClose={() => quickCreate?.onClose()} onCreated={openQuickCreatedFile} />
  {/if}
  <div class="projects-workspace-layout" class:full-editor={activeStoredFullscreen?.openInEditMode} class:viewer-open={!!activeRemoteFullscreen || !!activeRemoteGenericFile || !!activeRemoteImage || !!activeStoredFullscreen} bind:clientWidth={workspaceWidth}>
    <section class="projects-page" data-testid="projects-page">
      {#if selectedProject}
        <main class="project-main" data-testid="project-management" bind:this={projectMainElement}>
          {@render selectedProjectDetails()}
        </main>
      {:else}
        <WorkspaceHomeShell
          surface="projects"
          testId="projects-start-screen"
          heading={`Hey ${greetingName}!`}
          subtitle="What do you want to organize next?"
          actionItems={projectLandingItems}
          actionItemsTestId="project-mixed-row"
          itemTestId="project-landing-card"
          showReportIssue
          onActionItem={openProjectFromCard}
          onContinueItem={openProjectFromCard}
          onStartInspiration={handleStartProjectInspiration}
          showAllMode={showAllProjects}
          showAllLabel="Show all projects"
          showAllTestId="projects-show-all"
          allItemsHeading="All projects"
          allItemsEmptyLabel={normalizedProjectSearch ? 'No projects match your search.' : 'No projects yet.'}
          allItems={allProjectItems}
          allItemsViewTestId="all-projects-view"
          allItemsGridTestId="all-projects-grid"
          allItemsToolbarTestId="projects-all-toolbar"
          allItemTestId="project-landing-card"
          backLabel="Back to recent"
          backTestId="projects-back-to-recent"
          searchLabel="Search"
          searchTestId="projects-search"
          onShowAll={openAllProjects}
          onBackToRecent={closeAllProjects}
          onSearchAll={openProjectSearch}
          onAllItem={openProjectFromCard}
          startSuggestions={{ items: [1, 2, 3].map((index) => $text(`projects.home.suggestion_${index}`)), onClick: (suggestion) => { newProjectName = suggestion; } }}
        >
          <svelte:fragment slot="all-items-controls">
            {#if projectSearchOpen}
              <label class="projects-all-search" for="projects-all-search-input">
                <span class="visually-hidden">Search projects</span>
                <input id="projects-all-search-input" type="search" placeholder="Search projects" bind:value={projectSearchQuery} bind:this={projectSearchInput} data-testid="projects-search-input" />
              </label>
            {/if}
          </svelte:fragment>
          <svelte:fragment slot="composer">
            <WorkspacePromptComposer
              surface="projects"
              bind:value={newProjectName}
              placeholder="Name a new project"
              submitLabel="Create project"
              submittingLabel="Creating..."
              disabled={isSaving}
              submitting={isSaving}
              testId="project-input-composer"
              inputTestId="project-input-textarea"
              submitTestId="project-input-submit"
              micTestId="project-input-mic"
              onSubmit={requestProjectCreation}
              onMicClick={showProjectVoiceInputUnavailable}
            />
          </svelte:fragment>
        </WorkspaceHomeShell>
      {/if}
      {#if projectTaskOverlay && activeTab === 'tasks' && selectedProject}
        <TaskDetailFullscreen
          task={projectTaskOverlay.task}
          canAssignCodex={projectTaskOverlay.canAssignCodex}
          onTaskChange={(task) => {
            projectTaskOverlay?.onTaskChange(task);
            if (projectTaskOverlay) projectTaskOverlay = { ...projectTaskOverlay, task };
          }}
          onClose={() => { projectTaskOverlay = null; }}
        />
      {/if}
    </section>

    {#if activeRemoteFullscreen || activeRemoteGenericFile || activeRemoteImage || activeStoredFullscreen}
      <aside class="project-embed-viewer" data-testid="project-embed-viewer" aria-label="Project embed viewer">
        {#if activeRemoteFullscreen}
          <div
            class="projects-remote-fullscreen"
            data-testid="project-remote-fullscreen-overlay"
            onclickcapture={handleRemoteFullscreenClick}
          >
            <CodeEmbedFullscreen
              data={{
                decodedContent: activeRemoteFullscreen.decodedContent,
                attrs: activeRemoteFullscreen.attrs,
                embedData: activeRemoteFullscreen.embedData,
              }}
              embedId={activeRemoteFullscreen.embedId}
              projectFileLink={null}
              onClose={closeRemotePreview}
              onImport={activeRemoteImportEntry ? importActiveRemotePreview : undefined}
              isImporting={isSaving}
              onDownloadOverride={() => downloadRemoteFile(
                String(activeRemoteFullscreen.decodedContent.source_id || activeRemoteSourceId || ''),
                String(activeRemoteFullscreen.decodedContent.path || ''),
              )}
            />
          </div>
        {:else if activeRemoteImage}
          <div class="projects-remote-fullscreen" data-testid="project-remote-fullscreen-overlay" onclickcapture={handleRemoteFullscreenClick}>
            <ImageEmbedFullscreen
              data={{ decodedContent: {
                src: activeRemoteImage.src,
                filename: activeRemoteImage.filename,
                fileSize: activeRemoteImage.sizeBytes,
              }, attrs: {}, embedData: {} }}
              onClose={closeRemotePreview}
            />
          </div>
        {:else if activeRemoteGenericFile}
          <div class="projects-remote-fullscreen" data-testid="project-remote-fullscreen-overlay" onclickcapture={handleRemoteFullscreenClick}>
            <FileEmbedFullscreen
              data={{ decodedContent: {
                filename: activeRemoteGenericFile.filename,
                normalized_path: activeRemoteGenericFile.path,
                size_bytes: activeRemoteGenericFile.sizeBytes,
                mime_type: 'application/octet-stream',
              }, attrs: {}, embedData: {} }}
              onClose={closeRemotePreview}
              onDownload={remoteDownloadProgress
                ? undefined
                : () => void downloadRemoteFileOrNotify(activeRemoteGenericFile.sourceId, activeRemoteGenericFile.path)}
              downloadUnavailableMessage="Download in progress."
            />
          </div>
        {:else if activeStoredFullscreen}
          {@const decodedContent = storedFullscreenContent(activeStoredFullscreen)}
          {@const registryKey = resolveRegistryKey(
            registryNormalizeEmbedType(activeStoredFullscreen.embedType || ''),
            decodedContent,
          )}
          {#if registryKey && hasFullscreenComponent(registryKey)}
            {#await loadFullscreenComponent(registryKey) then FullscreenComponent}
              {#if FullscreenComponent}
                <FullscreenComponent
                  data={{
                    decodedContent,
                    openInEditMode: activeStoredFullscreen.openInEditMode,
                    attrs: activeStoredFullscreen.attrs,
                    embedData: activeStoredFullscreen.embedData,
                  }}
                  embedId={activeStoredFullscreen.embedId || ''}
                  projectId={activeStoredFullscreen.projectId}
                  teamId={activeStoredFullscreen.teamId}
                  onClose={closeStoredFullscreen}
                  showChatButton={false}
                />
              {/if}
            {/await}
          {/if}
        {/if}
        {#if remoteDownloadProgress}
          <div class="remote-download-status" data-testid="project-remote-download-status" role="status" aria-live="polite">
            <span>
              Downloading {remoteDownloadProgress.path.split('/').pop() || 'file'}:
              {remoteFileSizeLabel(remoteDownloadProgress.downloadedBytes)}
              {#if remoteDownloadProgress.totalBytes > 0}
                of {remoteFileSizeLabel(remoteDownloadProgress.totalBytes)}
              {/if}
            </span>
            <button type="button" onclick={cancelRemoteDownload} data-testid="project-remote-download-cancel">Cancel</button>
          </div>
        {/if}
      </aside>
    {/if}
  </div>
{/if}

{#if remoteContextMenu}
  <EmbedContextMenu
    x={remoteContextMenu.x}
    y={remoteContextMenu.y}
    show
    showView={false}
    showShare={false}
    showCopy
    showMove
    showDownload={remoteContextMenu.entry.kind === 'file'}
    onClose={() => (remoteContextMenu = null)}
    onCopy={() => remoteContextMenu && stageRemoteTransfer('copy', [remoteContextMenu.entry])}
    onMove={() => remoteContextMenu && stageRemoteTransfer('move', [remoteContextMenu.entry])}
    onDownload={() => { if (remoteContextMenu?.entry.kind === 'file') void downloadRemoteFileOrNotify(remoteContextMenu.entry.sourceId, remoteContextMenu.entry.path); }}
  />
{/if}

{#if storedContextMenu}
  <EmbedContextMenu
    x={storedContextMenu.x}
    y={storedContextMenu.y}
    show
    showView={false}
    showShare={false}
    showCopy
    showMove
    onClose={() => (storedContextMenu = null)}
    onCopy={() => storedContextMenu && stageStoredTransfer('copy', [storedContextMenu.item])}
    onMove={() => storedContextMenu && stageStoredTransfer('move', [storedContextMenu.item])}
  />
{/if}

{#if pendingProjectName}
  <div class="project-policy-overlay" data-testid="project-write-policy-dialog">
    <div
      class="project-policy-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-policy-title"
    >
      <h2 id="project-policy-title">Choose write permissions</h2>
      <p>How may OpenMates change files in <strong>{pendingProjectName}</strong>?</p>
      {@render writePolicyChoice()}
      <div class="project-policy-actions">
        <button class="secondary-action" data-testid="project-write-policy-cancel" type="button" onclick={cancelProjectCreation}>Cancel</button>
        <button data-testid="project-write-policy-confirm" type="button" disabled={isSaving || !newProjectWriteMode} onclick={() => void handleCreateProject()}>
          {isSaving ? $text('projects.creating_in_cloud') : 'Create project'}
        </button>
      </div>
    </div>
  </div>
{/if}

<svelte:window onkeydown={handleRemoteFullscreenKeydown} />

<style>
  .projects-all-search {
    display: flex;
    width: min(420px, 100%);
    margin: 0 auto 16px;
  }

  .projects-all-search input {
    width: 100%;
    /* The global search-input style caps the width; the label sets it here. */
    max-width: none;
    padding: 10px 16px;
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-full);
    background: var(--color-grey-0);
    color: var(--color-font-primary);
    font-size: var(--font-size-p);
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  .projects-workspace-layout {
    position: relative;
    display: flex;
    container: project-workspace / inline-size;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    gap: var(--spacing-5);
  }

  .projects-page {
    position: relative;
    container: project-page / inline-size;
    flex: 1;
    min-width: 0;
    height: 100%;
    overflow: hidden;
    border-radius: var(--radius-7);
    background: var(--color-grey-20);
    box-shadow: 0 0 12px rgba(0, 0, 0, 0.25);
    color: var(--color-font-primary);
    font-family: var(--font-primary, 'Lexend Deca Variable'), sans-serif;
  }

  .project-embed-viewer {
    position: absolute;
    inset: 0;
    z-index: var(--z-index-modal);
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border-radius: var(--radius-5);
    background: var(--color-grey-0);
    box-shadow: var(--shadow-lg);
  }

  .remote-download-status {
    position: absolute;
    z-index: 2;
    inset-inline: var(--spacing-12);
    bottom: var(--spacing-12);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-8);
    padding: var(--spacing-8) var(--spacing-12);
    border-radius: var(--radius-8);
    background: var(--color-grey-10);
    box-shadow: var(--shadow-lg);
    color: var(--color-font-primary);
  }

  .remote-download-status button {
    border: 0;
    border-radius: var(--radius-8);
    padding: var(--spacing-4) var(--spacing-8);
    background: var(--color-grey-25);
    color: var(--color-font-primary);
    cursor: pointer;
  }

  @container project-workspace (min-width: 1024px) {
    .projects-workspace-layout.viewer-open:not(.full-editor) .projects-page {
      flex: 0 0 25rem;
      width: 25rem;
      max-width: 25rem;
    }

    .projects-workspace-layout:not(.full-editor) .project-embed-viewer {
      position: relative;
      inset: auto;
      z-index: auto;
      flex: 1 1 auto;
    }
  }

  .projects-sidebar-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    overflow: hidden;
    background: var(--color-grey-20);
  }

  .projects-sidebar-scroll {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding-bottom: var(--spacing-10);
  }

  .top-buttons-container {
    flex-shrink: 0;
    z-index: var(--z-index-dropdown-1);
    background-color: var(--color-grey-20);
    padding: var(--spacing-8) var(--spacing-10);
    border-bottom: 1px solid var(--color-grey-30);
  }

  .top-buttons {
    position: relative;
    height: 32px;
    display: flex;
    justify-content: flex-end;
  }

  .top-button.right {
    margin-inline-start: auto;
  }

  .group-title {
    font-size: var(--font-size-small);
    color: var(--color-grey-60);
    margin: 0 0 var(--spacing-3);
    padding: 15px 15px 0;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .project-section h2,
  .project-section h3 {
    margin: 0;
  }

  .muted {
    color: var(--color-font-secondary);
  }

  .create-row {
    display: flex;
    gap: 8px;
    margin: 20px 15px;
  }

  .create-row.compact {
    margin: 10px 15px 20px;
    flex-direction: column;
  }

  .write-policy-choice {
    display: grid;
    gap: var(--spacing-3);
    min-width: 0;
    margin: 0;
    padding: var(--spacing-4);
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-4);
    background: var(--color-grey-10);
  }

  .write-policy-choice legend {
    padding: 0 var(--spacing-2);
    color: var(--color-font-secondary);
    font-size: var(--processing-details-font-size);
  }

  .write-policy-choice label {
    display: flex;
    align-items: flex-start;
    gap: var(--spacing-3);
    cursor: pointer;
  }

  .write-policy-choice label input {
    flex: 0 0 auto;
    width: 1rem;
    min-width: 1rem;
    padding: 0;
    border: 0;
    margin-top: var(--spacing-1);
    accent-color: var(--color-button-primary);
  }

  .write-policy-choice label span {
    display: grid;
    gap: var(--spacing-1);
  }

  .write-policy-choice small {
    color: var(--color-font-secondary);
  }

  .project-policy-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-index-popover);
    display: grid;
    place-items: center;
    padding: var(--spacing-5);
    background: color-mix(in srgb, var(--color-grey-0) 70%, transparent);
  }

  .project-policy-dialog {
    display: grid;
    gap: var(--spacing-4);
    width: min(100%, 560px);
    padding: var(--spacing-6);
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-5);
    background: var(--color-grey-20);
    box-shadow: var(--shadow-lg);
  }

  .project-policy-dialog h2,
  .project-policy-dialog p {
    margin: 0;
  }

  .project-policy-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--spacing-3);
  }

  .project-policy-actions .secondary-action {
    background: var(--color-grey-30);
    color: var(--color-font-primary);
  }

  input {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-3);
    padding: 10px 12px;
    font: inherit;
  }

  button {
    border: 0;
    border-radius: var(--radius-3);
    padding: 10px 14px;
    background: var(--color-button-primary);
    color: var(--color-font-button);
    font: inherit;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .project-list {
    display: grid;
    gap: var(--spacing-2);
    padding: 0 10px;
  }

  .project-card {
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: 100%;
    background: transparent;
    color: inherit;
    border: 0;
    border-radius: var(--radius-3);
    text-align: left;
    padding: 0;
  }

  .project-card > button {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--spacing-3);
    background: transparent;
    color: inherit;
    text-align: left;
  }

  .sidebar-project-icon {
    display: grid;
    width: 2.25rem;
    height: 2.25rem;
    flex: 0 0 auto;
    place-items: center;
    overflow: hidden;
    border-radius: var(--radius-full);
    background: linear-gradient(135deg, var(--color-app-weather-start), var(--color-app-weather-end));
    color: transparent;
  }

  .sidebar-project-icon::before {
    width: 1.125rem;
    height: 1.125rem;
    background: var(--color-font-button);
    content: '';
    -webkit-mask: var(--icon-url-files) center / contain no-repeat;
    mask: var(--icon-url-files) center / contain no-repeat;
  }

  .sidebar-project-copy {
    display: grid;
    min-width: 0;
    gap: var(--spacing-1);
  }

  .sidebar-project-copy strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .project-card > a {
    min-width: 44px;
    min-height: 44px;
    display: grid;
    place-items: center;
    color: var(--color-font-primary);
  }

  .project-card.active {
    background: color-mix(in srgb, var(--color-grey-60) 30%, transparent);
  }

  .project-main {
    width: 100%;
    height: 100%;
    overflow: auto;
    padding: 0;
    box-sizing: border-box;
  }

  .project-tabs {
    position: relative;
    z-index: var(--z-index-raised-3);
    width: min(13.75rem, calc(100% - var(--spacing-12)));
    margin: var(--spacing-10) auto 0;
    transform: translateY(0.9rem);
  }

  .project-tabs :global(.settings-tabs-wrapper) { padding: 0; }
  .project-tabs :global(.settings-tab.active .tab-icon) { background-color: var(--color-white-fixed, #fff); }
  .project-tabs :global(.settings-tab:hover .tab-icon) { background-color: var(--color-white-fixed, #fff); }

  .project-panel {
    position: relative;
    box-sizing: border-box;
    width: min(64rem, calc(100% - clamp(var(--spacing-8), 5vw, var(--spacing-20))));
    min-height: 20rem;
    margin: calc(var(--spacing-4) * -1) auto var(--spacing-8);
    padding: clamp(var(--spacing-12), 4vw, var(--spacing-24));
    border-radius: var(--radius-5);
    background: var(--color-grey-0);
    box-shadow: var(--shadow-sm);
  }

  .overview-panel {
    display: grid;
    min-height: 19.5rem;
    place-items: center;
  }

  .overview-panel :global(.project-readme) { border: 0; }

  .tasks-panel { max-width: 64rem; padding: var(--spacing-8); overflow-x: auto; }

  .folder-summary-row {
    display: grid;
    grid-template-columns: 1fr minmax(12rem, 20rem) 1fr;
    align-items: center;
    gap: var(--spacing-8);
    margin-bottom: var(--spacing-8);
    color: var(--color-font-secondary);
    font-size: var(--font-size-xs);
  }

  .folder-search {
    display: flex;
    align-items: center;
    justify-self: center;
    gap: var(--spacing-3);
    width: min(100%, 16rem);
  }

  .folder-search input {
    width: 100%;
    min-width: 0;
    flex: 1 1 auto;
    border: 0;
    border-radius: var(--radius-0);
    padding: var(--spacing-3) 0;
    background: transparent;
    box-shadow: none;
    text-align: start;
  }

  .sort-button {
    justify-self: end;
    display: flex;
    align-items: center;
    gap: var(--spacing-4);
    padding: 0;
    background: transparent;
    box-shadow: none;
    color: var(--color-font-secondary);
    font-size: var(--font-size-xs);
  }

  .search-icon,
  .sort-icon,
  .tray-icon,
  .menu-icon {
    display: inline-block;
    flex: 0 0 auto;
    width: 1.25rem;
    height: 1.25rem;
    background: currentColor;
    -webkit-mask: var(--project-action-icon) center / contain no-repeat;
    mask: var(--project-action-icon) center / contain no-repeat;
  }

  .search-icon { --project-action-icon: var(--icon-url-search); }
  .sort-icon { --project-action-icon: var(--icon-url-sort); color: var(--color-primary); }
  .sort-button .sort-icon {
    position: relative;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: var(--radius-full);
    background: var(--color-grey-10);
    box-shadow: var(--shadow-sm);
    -webkit-mask: none;
    mask: none;
  }
  .sort-button .sort-icon::after {
    position: absolute;
    inset: var(--spacing-4);
    background: var(--color-primary);
    content: '';
    -webkit-mask: var(--icon-url-sort) center / contain no-repeat;
    mask: var(--icon-url-sort) center / contain no-repeat;
  }
  .sync-icon { --project-action-icon: var(--icon-url-reload); }
  .upload-icon { --project-action-icon: var(--icon-url-upload); }
  .chat-icon { --project-action-icon: var(--icon-url-chat); }
  .workflow-icon { --project-action-icon: var(--icon-url-workflow); }
  .plan-icon { --project-action-icon: var(--icon-url-planning); }

  .project-actions {
    display: inline-flex;
    min-height: 10rem;
    align-items: center;
    margin: 0;
    border-radius: var(--radius-5);
    background: var(--color-grey-10);
  }

  .project-action-expander {
    display: grid;
    min-width: 0;
    width: min(18.75rem, 100%);
    justify-self: center;
  }

  .browser-grid > .project-action-expander.expanded {
    grid-column: 1 / -1;
    width: 100%;
    grid-template-columns: minmax(16rem, 1fr) minmax(0, 2fr);
    border-radius: var(--radius-5);
    background: var(--color-grey-10);
    overflow: hidden;
  }

  .browser-list > .project-action-expander.expanded {
    width: 100%;
    grid-template-columns: minmax(16rem, 1fr) minmax(0, 2fr);
    border-radius: var(--radius-5);
    background: var(--color-grey-10);
  }

  .project-actions button {
    display: grid;
    min-width: 0;
    min-height: 7rem;
    flex: 1;
    place-items: center;
    align-content: center;
    gap: var(--spacing-4);
    border-inline-end: 1px solid var(--color-grey-30);
    border-radius: var(--radius-0);
    background: transparent;
    box-shadow: none;
    color: var(--color-font-secondary);
    font-size: var(--font-size-xs);
    font-weight: 700;
  }

  .project-actions button:last-child { border-inline-end: 0; }
  .project-actions .tray-icon { width: 1.75rem; height: 1.75rem; }
  .project-actions button > .tray-icon,
  .project-actions button > .project-create-action-icon {
    justify-self: center;
    margin-inline: auto;
  }
  .project-actions button,
  .project-actions button > .tray-icon,
  .project-actions button > .project-create-action-icon {
    filter: none;
    text-shadow: none;
  }
  .project-actions .project-create-action-icon {
    width: 1.75rem;
    height: 1.75rem;
    flex: 0 0 auto;
    background: currentColor;
  }

  .create-menu {
    position: absolute;
    z-index: var(--z-index-dropdown-1);
    inset-inline-start: 50%;
    inset-block-end: var(--spacing-8);
    display: grid;
    width: min(24rem, calc(100% - var(--spacing-12)));
    transform: translateX(-50%);
    overflow: hidden;
    border: 1px solid var(--color-grey-25);
    border-radius: var(--radius-5);
    background: var(--color-grey-0);
    box-shadow: var(--shadow-lg);
  }

  .create-menu.folder-create-menu {
    position: static;
    inset: auto;
    width: 100%;
    margin: 0;
    transform: none;
    /* Wraps instead of squeezing when the folder panel is narrow (e.g. beside an open file). */
    grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
    min-height: 10rem;
    border: 0;
    border-inline-start: 1px solid var(--color-grey-30);
    border-radius: var(--radius-0);
    background: transparent;
    box-shadow: none;
  }

  .create-menu.folder-create-menu button {
    display: grid;
    place-content: center;
    justify-items: center;
    align-content: center;
    gap: var(--spacing-4);
    min-width: 0;
    min-height: 10rem;
    color: var(--color-font-secondary);
    text-align: center;
    /* Flat tiles like Sync/Upload/Create, without the global button drop shadow. */
    filter: none;
    text-shadow: none;
  }

  .create-menu.folder-create-menu .menu-icon { width: 1.75rem; height: 1.75rem; }

  .create-menu button {
    display: flex;
    align-items: center;
    gap: var(--spacing-6);
    padding: var(--spacing-6);
    border-radius: var(--radius-0);
    background: transparent;
    color: var(--color-font-primary);
    text-align: start;
  }

  .create-menu button + button { border-top: 1px solid var(--color-grey-25); }
  .create-menu.folder-create-menu button + button { border-top: 0; border-inline-start: 1px solid var(--color-grey-25); }
  .create-menu button:hover { background: var(--color-grey-10); }
  .create-menu button > span:last-child { display: grid; gap: var(--spacing-2); }
  .create-menu small { color: var(--color-font-secondary); }
  .legacy-empty-contract { position: absolute; width: 1px; height: 1px; overflow: hidden; }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .section-title {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--spacing-8);
    margin-bottom: 24px;
  }

  .project-section {
    margin-top: 32px;
  }

  .browser-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 16px;
    flex-wrap: wrap;
  }

  .file-selection-actions {
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-3);
    margin-inline-start: auto;
  }

  .file-selection-actions button {
    min-height: 2.5rem;
    padding: var(--spacing-2) var(--spacing-5);
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-5);
    background: var(--color-grey-10);
    color: var(--color-font-primary);
    transition: background-color var(--duration-normal) var(--easing-default);
  }

  .file-selection-actions button:hover:not(:disabled) { background: var(--color-grey-20); }
  .file-selection-actions button:disabled { opacity: 0.5; cursor: not-allowed; }
  .selected-count { color: var(--color-font-secondary); }

  .view-toggle {
    display: inline-flex;
    gap: 4px;
    padding: 4px;
    border-radius: var(--radius-4);
    background: var(--color-grey-10);
  }

  .view-toggle button {
    background: transparent;
    color: var(--color-font-secondary);
    padding: 7px 10px;
  }

  .view-toggle button.active {
    background: var(--color-grey-0);
    color: var(--color-font-primary);
  }

  .browser-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 16px;
  }

  .browser-list {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .files-page-controls {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-5);
    padding: var(--spacing-5) 0;
    color: var(--color-font-secondary);
  }

  .files-page-controls button {
    min-height: 2.75rem;
    padding: 0 var(--spacing-5);
    border: 1px solid var(--color-grey-20);
    border-radius: var(--radius-5);
    background: var(--color-grey-10);
    color: var(--color-font-primary);
  }

  .files-page-controls button:disabled { opacity: 0.45; cursor: default; }
  .files-page-controls button:focus-visible { outline: 2px solid var(--color-focus, var(--color-font-primary)); }

  .project-search-results { display: contents; }
  .search-section-heading { grid-column: 1 / -1; margin: var(--spacing-5) 0 0; }
  .search-result-card { width: min(18.75rem, 100%); min-width: 0; justify-self: center; }
  .search-result-location {
    display: block;
    overflow: hidden;
    padding: var(--spacing-2) var(--spacing-3);
    color: var(--color-font-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .remote-list-entry {
    display: grid;
    grid-template-columns: 2.5rem minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--spacing-5);
    width: 100%;
    min-height: 4rem;
    padding: var(--spacing-4) var(--spacing-7);
    border: 1px solid var(--color-grey-20);
    border-radius: var(--radius-5);
    background: var(--color-grey-0);
    box-shadow: none;
    color: var(--color-font-primary);
    text-align: start;
    scale: 1;
    transition: background-color 0.2s ease;
  }

  .remote-list-entry:hover { background: var(--color-grey-20); scale: 1; transform: none; }
  .remote-list-entry.selected { background: var(--color-grey-20); outline: 2px solid var(--color-primary); }
  .remote-list-entry strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .remote-list-entry small { color: var(--color-font-secondary); }
  .specification-file { grid-template-columns: 2.5rem minmax(0, 1fr); }
  .specification-file-label { display: grid; min-width: 0; gap: var(--spacing-1); }
  .specification-file .specification-file-label small { display: block; }
  .specification-file .specification-file-label strong { white-space: normal; overflow-wrap: anywhere; }
  .remote-list-entry:focus-visible { outline: 2px solid var(--color-focus, var(--color-font-primary)); }
  .remote-list-icon { position: relative; width: 2.5rem; height: 2.5rem; border-radius: 50%; background: var(--color-app-files); }
  .remote-list-icon::after { position: absolute; inset: 0.65rem; content: ''; background: var(--color-white-fixed, #fff); -webkit-mask: var(--icon-url-files) center / contain no-repeat; mask: var(--icon-url-files) center / contain no-repeat; }
  .remote-list-icon[data-app='code'] { background: var(--color-app-code); }
  .remote-list-icon[data-app='code']::after { -webkit-mask-image: var(--icon-url-coding); mask-image: var(--icon-url-coding); }
  .remote-list-icon[data-app='docs'] { background: var(--color-app-docs); }
  .remote-list-icon[data-app='docs']::after { -webkit-mask-image: var(--icon-url-docs); mask-image: var(--icon-url-docs); }
  .remote-list-icon[data-app='sheets'] { background: var(--color-app-sheets); }
  .remote-list-icon[data-app='sheets']::after { -webkit-mask-image: var(--icon-url-sheets); mask-image: var(--icon-url-sheets); }
  .remote-list-icon[data-app='images'] { background: var(--color-app-images); }
  .remote-list-icon[data-app='images']::after { -webkit-mask-image: var(--icon-url-image); mask-image: var(--icon-url-image); }
  .remote-list-icon[data-app='pdf'] { background: var(--color-app-pdfeditor); }
  .remote-list-icon[data-app='pdf']::after { -webkit-mask-image: var(--icon-url-pdf); mask-image: var(--icon-url-pdf); }

  .folder-entry,
  .source-root-entry {
    color: inherit;
    text-align: left;
    border: 0;
    border-radius: var(--radius-5);
    background: var(--color-grey-20);
    box-shadow: var(--shadow-md);
  }

  .folder-entry.list,
  .source-root-entry.list {
    display: grid;
    grid-template-columns: 2.5rem minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--spacing-5);
    min-height: 4rem;
    padding: var(--spacing-4) var(--spacing-7);
    border: 1px solid var(--color-grey-20);
    background: var(--color-grey-0);
    box-shadow: none;
    scale: 1;
    transition: background-color 0.2s ease;
  }

  .folder-entry.list:hover,
  .source-root-entry.list:hover:not(:disabled) { background: var(--color-grey-20); scale: 1; transform: none; }

  .folder-preview {
    display: flex;
    min-width: 0;
    justify-content: center;
  }

  .folder-preview.remote-preview-badged,
  .folder-entry.remote-preview-badged,
  .source-root-entry.remote-preview-badged {
    position: relative;
  }

  .folder-preview.remote-preview-badged {
    width: min(18.75rem, 100%);
    justify-self: center;
  }

  .remote-cloud-badge {
    position: absolute;
    inset-block-start: var(--spacing-3);
    inset-inline-end: var(--spacing-3);
    z-index: 2;
    width: 1.25rem;
    height: 1.25rem;
    border-radius: var(--radius-full);
    background: var(--color-grey-0);
    box-shadow: var(--shadow-sm);
    pointer-events: none;
  }

  .remote-cloud-badge::after {
    position: absolute;
    inset: 0.2rem;
    background: var(--color-font-secondary);
    content: '';
    -webkit-mask: var(--icon-url-cloud) center / contain no-repeat;
    mask: var(--icon-url-cloud) center / contain no-repeat;
  }

  .folder-preview :global(.unified-embed-preview) {
    width: 100%;
    min-width: 0;
    flex: 0 1 auto;
  }

  .folder-child-row > span:nth-child(2) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .folder-child-icon {
    display: inline-block;
    flex: 0 0 auto;
    background: currentColor;
    -webkit-mask: var(--icon-url-files) center / contain no-repeat;
    mask: var(--icon-url-files) center / contain no-repeat;
  }

  .folder-child-icon { width: 0.9rem; height: 0.9rem; color: var(--color-font-secondary); }
  .folder-child-icon:not(.child-folder) { -webkit-mask: var(--icon-url-docs, var(--icon-url-files)) center / contain no-repeat; mask: var(--icon-url-docs, var(--icon-url-files)) center / contain no-repeat; }

  .folder-card-contents {
    display: grid;
    align-content: center;
    gap: var(--spacing-2);
    min-width: 0;
    padding: var(--spacing-8) var(--spacing-12);
  }

  .folder-child-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--spacing-2);
    color: var(--color-font-secondary);
    font-size: var(--font-size-xs);
  }

  .folder-child-row small { color: inherit; font-size: var(--font-size-xxs); }
  .folder-empty-row { color: var(--color-font-secondary); font-size: var(--font-size-xs); }
  .folder-more-row { color: var(--color-font-secondary); font-size: var(--font-size-xs); font-weight: 700; }

  .source-root-entry {
    text-align: left;
    background: var(--color-grey-0);
  }

  .source-root-entry:disabled {
    cursor: not-allowed;
    opacity: 0.68;
  }

  .project-breadcrumbs {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: var(--spacing-2);
    overflow: hidden;
  }

  .breadcrumb-button {
    width: auto;
    min-width: 0;
    height: auto;
    min-height: 0;
    padding: 0;
    background: transparent;
    color: var(--color-font-secondary);
  }

  .breadcrumb-separator,
  .breadcrumb-current {
    color: var(--color-font-secondary);
    font-size: var(--font-size-small);
  }

  .empty-state {
    border: 1px solid var(--color-grey-20);
    border-radius: var(--radius-5);
    background: var(--color-grey-0);
    padding: 18px;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);
  }

  .empty-state.large {
    max-width: 520px;
    margin: 12vh auto;
    text-align: center;
  }

  .source-previews {
    display: contents;
  }

  .remote-browser {
    display: contents;
  }

  .remote-results {
    display: contents;
  }

  .remote-file-entry {
    width: min(18.75rem, 100%);
    min-width: 0;
    justify-self: center;
  }

  .stored-item-entry { min-width: 0; width: 100%; }

  .stored-item-entry.selected :global([data-testid="project-chat-card"]) {
    outline: 2px solid var(--color-button-primary);
    outline-offset: 2px;
  }

  .remote-file-entry :global(.remote-preview-card) {
    width: 100%;
  }

  .remote-file-entry.selected :global(.remote-preview-card),
  .folder-preview.selected :global(.unified-embed-preview),
  .search-result-card.selected :global(.remote-preview-card),
  .stored-item-entry.selected :global(.unified-embed-preview),
  .stored-item-entry.selected :global(.browser-item.list) {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: var(--radius-5);
  }


  .remote-error {
    margin: 0;
    color: var(--color-error);
  }

  .projects-remote-fullscreen {
    position: relative;
    inset: 0;
    width: 100%;
    height: 100%;
    background: var(--color-grey-0);
  }

  @container project-page (max-width: 1199px) {
    .browser-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }

  @container project-page (max-width: 700px) {
    .browser-grid { grid-template-columns: minmax(0, 1fr); }
  }

  /* A narrow folder panel (small window or a file open beside it) stacks the
     Create menu under Sync/Upload/Create so every entry stays readable and clickable. */
  @container project-page (max-width: 899px) {
    .browser-grid > .project-action-expander.expanded,
    .browser-list > .project-action-expander.expanded { grid-template-columns: minmax(0, 1fr); }
    .project-action-expander.expanded .project-actions { width: 100%; }
    .project-action-expander.expanded .project-actions button { flex: 1; min-width: 0; }
    .create-menu.folder-create-menu { min-height: 0; border-inline-start: 0; border-top: 1px solid var(--color-grey-30); }
    .create-menu.folder-create-menu button { min-height: 6rem; }
  }

  @container project-page (max-width: 500px) {
    .project-panel {
      width: calc(100% - var(--spacing-4));
      padding-inline: var(--spacing-5);
    }

    .remote-list-entry { grid-template-columns: 2.5rem minmax(0, 1fr); }
    .remote-list-entry small { display: none; }

    .folder-summary-row {
      grid-template-columns: 1fr auto;
      gap: var(--spacing-4);
    }

    .folder-search {
      grid-column: 1 / -1;
      grid-row: 2;
    }

    .browser-grid {
      grid-template-columns: minmax(0, 1fr);
    }

    .remote-file-entry,
    .source-previews :global(.remote-preview-card) {
      width: 100%;
    }
  }

  .folders-panel.viewer-split-open .folder-summary-row,
  .folders-panel.viewer-split-open .browser-grid > .folder-preview,
  .folders-panel.viewer-split-open .browser-grid > .source-root-entry,
  .folders-panel.viewer-split-open .browser-grid > .empty-state,
  .folders-panel.viewer-split-open .remote-browser > :not(.remote-results):not(.source-previews) {
    display: none;
  }

  .folders-panel.viewer-split-open .browser-grid,
  .folders-panel.viewer-split-open .remote-results,
  .folders-panel.viewer-split-open .source-previews {
    grid-template-columns: minmax(0, 1fr);
  }

  .folders-panel.viewer-split-open .remote-browser {
    margin-top: var(--spacing-4);
    padding: 0;
    gap: var(--spacing-4);
    background: transparent;
  }

  .folders-panel.viewer-split-open .remote-file-entry,
  .folders-panel.viewer-split-open .source-previews :global(.remote-preview-card) {
    width: min(18.75rem, 100%);
    justify-self: center;
  }

  .load-error {
    margin: 0 15px;
    color: var(--color-font-secondary);
  }

  @media (max-width: 800px) {
    .section-title {
      flex-direction: column;
      align-items: stretch;
    }

    .browser-grid {
      grid-template-columns: 1fr;
    }

    .project-main { padding: 0; }
    .project-panel { width: calc(100% - var(--spacing-4)); min-height: 18rem; padding: var(--spacing-8) var(--spacing-5); }
    .folder-summary-row { grid-template-columns: 1fr auto; }
    .folder-search { grid-column: 1 / -1; grid-row: 2; }
    .folder-search input { text-align: start; }
    .project-actions { width: 100%; min-height: 8rem; }
    .project-actions button { min-width: 0; min-height: 6rem; flex: 1; }
    .browser-grid > .project-action-expander.expanded,
    .browser-list > .project-action-expander.expanded { grid-template-columns: 1fr; }
    .create-menu.folder-create-menu { min-height: 7rem; border-inline-start: 0; border-top: 1px solid var(--color-grey-30); }
    .create-menu.folder-create-menu button { min-height: 7rem; }

  }
</style>
