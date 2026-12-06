<!--
  frontend/packages/ui/src/components/embeds/CodeEmbedFullscreen.svelte
  
  Fullscreen view for Code embeds.
  Uses UnifiedEmbedFullscreen as base and provides code-specific content.
  figma-visual-proof: not-required. Project revision refresh uses the existing code viewer.
  
  Shows:
  - Code filename, language, and line count in header
  - Full syntax-highlighted code (scrollable)
  - Copy button to copy code to clipboard
  - Basic infos bar at the bottom
-->

<script lang="ts">
  import { EMBED_SOURCE_CHAT_CONTEXT, type EmbedSourceChatContext } from '../../../types/embedFullscreen';
  const sourceChatContext = getContext<EmbedSourceChatContext | undefined>(EMBED_SOURCE_CHAT_CONTEXT);
  const sourceChatId = sourceChatContext?.exampleChatId ?? sourceChatContext?.lookupChatId ?? sourceChatContext?.chatId ?? null;
  import { onMount, tick, getContext} from 'svelte';
  // Import highlight.js theme - using github-dark for dark mode compatibility
  import 'highlight.js/styles/github-dark.css';
  // Import shared highlighting utilities (includes all language support + Svelte)
  import { highlightToLines } from './codeHighlighting';
  import DiffFileView from './DiffFileView.svelte';
  import { diffFileLines, diffStats, fullFileWithChanges, languageFromPath } from './diffFileView';
  import { loadProjectFileText } from './diffProjectFile';
  import UnifiedEmbedFullscreen from '../UnifiedEmbedFullscreen.svelte';
  import { text } from '@repo/ui';
  import { downloadCodeFile } from '../../../services/zipExportService';
  import E2bConsentRunHost from '../../E2bConsentRunHost.svelte';
  import { notificationStore } from '../../../stores/notificationStore';
  import { projectFileRevisionFromMessage } from '../../../services/projectBrowserEvents';
  import { webSocketService } from '../../../services/websocketService';
  import { getProject, readEncryptedProjectFile } from '../../../services/projectService';
  import { getWorkspaceCacheIdentity } from '../../../services/workspaceQueryCache';
  import { countCodeLines, formatLanguageName, parseCodeEmbedContent } from './codeEmbedContent';
  import { restorePIIInText, replacePIIOriginalsWithPlaceholders } from '../../enter_message/services/piiDetectionService';
  import { includeOriginalPIIInDraftEmbed, loadEmbedPIIMappings } from '../../enter_message/services/codeEmbedService';
  import { getExampleChatEmbedPiiMappings, isExampleChat } from '../../../demo_chats/exampleChatStore';
  import { piiVisibilityStore } from '../../../stores/piiVisibilityStore';
  import { authStore } from '../../../stores/authStore';
  import { loginInterfaceOpen } from '../../../stores/uiStateStore';
  import type { PIIMapping } from '../../../types/chat';
  import type { EmbedFullscreenRawData } from '../../../types/embedFullscreen';
  import { copyToClipboard } from '../../../utils/clipboardUtils';
  import { codeLineHighlightStore } from '../../../stores/messageHighlightStore';
  import { embedStore } from '../../../services/embedStore';
  import { decodeToonContent, resolveEmbed } from '../../../services/embedResolver';
  import { hasFullscreenComponent, loadFullscreenComponent, resolveRegistryKey } from '../../../services/embedFullscreenResolver';
  import {
    restorePreviousFullscreenRoute,
    setChildFullscreenRouteFromParent,
  } from '../../../services/embedFullscreenController';
  import { fetchWithPresignedUrl } from '../../../services/presignedUrlService';
  import { getCodeRunOutputForEmbed } from '../../../services/db/codeRunOutputs';
  import { sendRequestCodeRunOutputImpl, sendUpsertCodeRunOutputImpl } from '../../../services/sendersCodeRunOutputs';
  import { chatDB } from '../../../services/db';
  import { AUTOMATIC_DEPENDENCY_VERSION, defaultDependencyVersion, dependencyPackageSpec, isCodeRunSupported } from './codeRunSupport';
  import CodePreviewPane from './CodePreviewPane.svelte';
  import InteractiveHtmlFrame from './InteractiveHtmlFrame.svelte';
  import ProgressiveHtmlFrame from './ProgressiveHtmlFrame.svelte';
  import SvgEmbedImage from './SvgEmbedImage.svelte';
  import { resolveCodePreviewKind } from './interactiveHtmlSandbox';
  import EmbedVersionTimeline from '../shared/EmbedVersionTimeline.svelte';
  import CodeEditor from './CodeEditor.svelte';
  import CodeLiveEditor from './CodeLiveEditor.svelte';
  import { isLiveCollaborationEnabled } from '../../../config/liveCollaborationFlag';
  import { userProfile } from '../../../stores/userProfile';
  import LiveHeaderStatus from '../shared/LiveHeaderStatus.svelte';
  import type { LivePeer, LiveStatus } from '../../../services/live/liveItemTypes';
  import { EMBED_EDITS_ENABLED } from '../../../services/rustCore/embeds/embedEditSession';
  import { chatTeamOf, contentEditScope, saveContentEdit } from '../../../services/rustCore/embeds/embedContentEdit';
  import type { EmbedEditScope } from '../../../services/rustCore/embeds/embedEditProtocol';
  import { computeSHA256 } from '../../../message_parsing/utils';
  import EmbedHeaderCtaButton from '../EmbedHeaderCtaButton.svelte';
  import ChildEmbedOverlay from '../ChildEmbedOverlay.svelte';
  import Toggle from '../../Toggle.svelte';
  import { SettingsSectionHeading } from '../../settings/elements';
  import {
    formatCodeRunArtifactSize,
    codeRunArtifactChildId,
    isCodeRunArtifactDownloadAvailable,
    mergeCodeRunArtifactHistory,
    sanitizeCodeRunArtifacts,
    sanitizeCodeRunSkippedArtifacts,
  } from '../../../services/codeRunArtifacts';
  import { materializeCodeRunArtifactChildren } from '../../../services/codeRunArtifactEmbeds';
  import {
    CodeRunStartError,
    cancelCodeRun,
    getCodeRunStatus,
    getCodeRunStreamUrl,
    prepareCodeRun,
    startCodeRun,
    type CodeRunEvent,
    type CodeRunClientAttachment,
    type CodeRunClientFile,
    type CodeRunDependencyInstall,
    type CodeRunDependencySuggestion,
    type CodeRunDependencyVersionOption,
    type CodeRunStatus,
    type CodeRunStreamMessage,
  } from '../../../services/codeRunService';
  import type { CodeRunArtifact, CodeRunOutput, CodeRunSkippedArtifact } from '../../../types/chat';

  /**
   * Props for code embed fullscreen
   */
  interface Props {
    /** Standardized raw embed data (decodedContent, attrs, embedData) */
    data: EmbedFullscreenRawData;
    /** Close handler */
    onClose: () => void;
    /** Exact source download for virtual connected files. */
    onDownloadOverride?: () => Promise<void>;
    /** Import a complete virtual connected file into the current Project. */
    onImport?: () => Promise<void>;
    /** Whether that import is already running in the parent. */
    isImporting?: boolean;
    /** Optional: Embed ID for sharing (from embed:{embed_id} contentRef) */
    embedId?: string;
    /** Whether there is a previous embed to navigate to */
    hasPreviousEmbed?: boolean;
    /** Whether there is a next embed to navigate to */
    hasNextEmbed?: boolean;
    /** Handler to navigate to the previous embed */
    onNavigatePrevious?: () => void;
    /** Handler to navigate to the next embed */
    onNavigateNext?: () => void;
    /** Direction of navigation ('previous' | 'next') — set transiently during prev/next transitions */
    navigateDirection?: 'previous' | 'next';
    /** Whether to show the "chat" button to restore chat visibility (ultra-wide forceOverlayMode) */
    showChatButton?: boolean;
    /** Callback when user clicks the "chat" button to restore chat visibility */
    onShowChat?: () => void;
    /**
     * PII mappings from the parent chat — maps placeholder strings (e.g. "[EMAIL_com]")
     * to original values. When provided and piiRevealed is true, placeholder strings
     * in the code content are replaced with originals for display.
     */
    piiMappings?: PIIMapping[];
    /**
     * Whether PII originals are currently visible.
     * When false (default), placeholder strings like [EMAIL_com] are shown as-is.
     * When true, placeholders are replaced with original values.
     * This is the initial value — the user can toggle locally in fullscreen.
     */
    piiRevealed?: boolean;
    /** Current chat ID — required for piiVisibilityStore.toggle(chatId). See OPE-400. */
    chatId?: string;
    projectId?: string;
    teamId?: string | null;
    /**
     * Chat embeds in a chat with an active Project focus: shows "Open in Project".
     * Separate from `projectId`, which turns on Project-scope editing.
     */
    projectFileLink: { projectId: string; path: string } | null;
    /** Full file text for a diff embed when the host already has it (example chats, fixtures). */
    diffFileText?: string | null;
    /** Where "Open in Project" sits: the CTA row under the header, or a round header button (owner review proposal). */
    openInProjectPlacement?: 'cta' | 'header';
  }

  let {
    data,
    onClose,
    onDownloadOverride,
    onImport,
    isImporting = false,
    embedId,
    hasPreviousEmbed = false,
    hasNextEmbed = false,
    onNavigatePrevious,
    onNavigateNext,
    navigateDirection,
    showChatButton = false,
    onShowChat,
    piiMappings = [],
    piiRevealed = false,
    chatId,
    projectId,
    teamId,
    projectFileLink = null,
    diffFileText = null,
    openInProjectPlacement = 'cta'
  }: Props = $props();

  // ── Extract fields from data.decodedContent (with attrs fallback) ───────────

  let dc = $derived(data.decodedContent);
  let attrs = $derived(data.attrs);
  let includedOriginalCodeContent = $state<string | null>(null);
  /** Saved edit shown until the embed data catches up with the new head. */
  let localCode = $state<string | null>(null);
  let localVersion = $state<number | null>(null);
  let latestCodeContent = $derived(
      localCode !== null ? localCode
      : typeof dc.code === 'string' ? dc.code
      : typeof attrs?.code === 'string' ? attrs.code as string
      : ''
    );
  let codeContent = $derived(
      includedOriginalCodeContent !== null ? includedOriginalCodeContent
      : latestCodeContent
    );
  let language = $derived(
      typeof dc.language === 'string' ? dc.language
      : typeof attrs?.language === 'string' ? attrs.language as string
      : ''
    );
  let filename = $derived(
      typeof dc.filename === 'string' ? dc.filename
      : typeof attrs?.filename === 'string' ? attrs.filename as string
      : undefined
    );
  let lineCount = $derived(
      typeof dc.line_count === 'number' ? dc.line_count
      : typeof dc.lineCount === 'number' ? dc.lineCount
      : typeof attrs?.lineCount === 'number' ? attrs.lineCount as number
      : 0
    );
  let remoteSourceLabel = $derived.by(() => {
    if (dc.type !== 'remote_file_preview') return '';
    const label = typeof dc.remote_source_label === 'string'
      ? dc.remote_source_label.trim()
      : typeof attrs?.remoteSourceLabel === 'string'
        ? attrs.remoteSourceLabel.trim()
        : '';
    return label;
  });
  let remoteSourceProvenance = $derived(
    remoteSourceLabel ? `Streamed from ${remoteSourceLabel}` : ''
  );
  let dataVersionNumber = $derived(
      typeof dc.version_number === 'number' ? dc.version_number
      : typeof data.embedData?.version_number === 'number' ? data.embedData.version_number
      : 1
    );
  let versionNumber = $derived(Math.max(dataVersionNumber, localVersion ?? 0));
  $effect(() => {
    if (localVersion !== null && dataVersionNumber >= localVersion) {
      localCode = null;
      localVersion = null;
    }
  });

  // Single source of truth: piiRevealed flows down from piiVisibilityStore via
  // the parent (ActiveChat); togglePII() writes back to the same store so the
  // chat header and embed fullscreen stay in sync. See OPE-400.
  /** Whether there are any PII mappings to apply (controls button visibility) */
  let embedPIIMappings = $state<PIIMapping[]>([]);
  let originalPIIIncluded = $state(false);
  let allPIIMappings = $derived(sourceChatId && isExampleChat(sourceChatId)
    ? embedPIIMappings
    : [...piiMappings, ...embedPIIMappings]);
  let hasPII = $derived(allPIIMappings.length > 0);
  let isDraftEmbed = $derived(!data.embedData?.encrypted_content && !data.embedData?.hashed_message_id);
  let canIncludeOriginalPII = $derived(!!embedId && isDraftEmbed && embedPIIMappings.length > 0 && !originalPIIIncluded
    && !(sourceChatId && isExampleChat(sourceChatId)));

  $effect(() => {
    if (!embedId) return;
    if (sourceChatId && isExampleChat(sourceChatId)) {
      embedPIIMappings = getExampleChatEmbedPiiMappings(embedId, sourceChatId) ?? [];
      return;
    }
    let cancelled = false;
    loadEmbedPIIMappings(embedId).then((mappings) => {
      if (!cancelled) embedPIIMappings = mappings;
    });
    return () => { cancelled = true; };
  });

  // ── Editing a stored code file as the next version ─────────────────────────
  let editing = $state(false);
  // Live collaboration (flag live_collaboration): the core saves every change, so there is no Save step.
  const liveMode = isLiveCollaborationEnabled();
  let liveStatus = $state<LiveStatus>('saving');
  let livePeers = $state<LivePeer[]>([]);
  let liveSelf = $derived({ display_name: $userProfile.username || 'You', color: '#6364FF' });
  let editError = $state('');
  let editConflict = $state(false);
  let editScope = $state<EmbedEditScope | null>(null);
  $effect(() => {
    const place = { chatId, projectId, projectTeamId: teamId };
    let cancelled = false;
    editScope = null;
    if (!EMBED_EDITS_ENABLED) return;
    (async () => {
      const scope = contentEditScope({ ...place, chatTeamId: place.projectId ? null : (teamId ?? await chatTeamOf(place.chatId)) });
      if (!cancelled) editScope = scope;
    })();
    return () => { cancelled = true; };
  });
  /**
   * Stored Project files only (the server accepts code edits in Project scope
   * only; in live mode also Team Project files, whose access the live session checks): not streaming, not a remote preview, no PII masking in the shown text.
   */
  let canEdit = $derived(!!embedId && (editScope?.kind === 'project' || liveMode && !!projectId) && data.embedData?.status !== 'processing' && dc.type !== 'remote_file_preview' && !onImport && !hasPII);

  let openedInEditMode = false;
  $effect(() => {
    if (!data.openInEditMode || !canEdit || openedInEditMode) return;
    openedInEditMode = true;
    editing = true;
  });

  let codeEditor = $state<ReturnType<typeof CodeEditor> | undefined>(undefined);
  let codeSaving = $state(false);

  /** The header Edit button: opens the editor; while editing it is the check mark that saves and closes it. */
  function toggleCodeEdit(): void {
    // A save closes the editor before its saving flag is reset, so start each edit clean.
    if (liveMode) { editing = !editing; return; }
    if (!editing) { editError = ''; editConflict = false; codeSaving = false; editing = true; return; }
    void codeEditor?.save();
  }

  async function saveEdit(next: string) {
    const scope = editScope;
    if (!embedId || !scope) return;
    editError = '';
    editConflict = false;
    const baseVersion = versionNumber;
    const contentHash = await computeSHA256(next);
    try {
      const saved = await saveContentEdit(embedId, scope, baseVersion, (newVersion) => ({
        ...dc,
        code: next,
        line_count: countCodeLines(next),
        content_hash: contentHash,
        version_number: newVersion,
      }));
      localCode = next;
      localVersion = saved.version;
      includedOriginalCodeContent = null;
      editing = false;
    } catch (error) {
      console.error('[CodeEmbedFullscreen] Failed to save code edit:', error);
      const code = (error as { code?: unknown } | null)?.code;
      editConflict = code === 'embed_version_conflict';
      editError = editConflict ? $text('embed_user_edits.edit_conflict')
        : typeof code === 'string' ? $text('embed_user_edits.edit_failed')
        : error instanceof Error ? error.message : String(error);
      notificationStore.error(editError);
      throw new Error(editError);
    }
  }

  $effect(() => {
    const item = embedId;
    const project = projectId;
    const team = teamId ?? null;
    if (!item || !project || !$authStore.isAuthenticated || sourceChatId && isExampleChat(sourceChatId)) return;
    let active = true;
    const revisionCommitted = (event: Event) => {
      const revision = projectFileRevisionFromMessage(event);
      // An open editor must save against the version it opened.
      if (revision?.embedId !== item || revision.projectId !== project || editing || revision.revision <= versionNumber) return;
      const workspace = getWorkspaceCacheIdentity();
      void getProject(project, { teamId: team })
        .then((projectView) => readEncryptedProjectFile(projectView, item, { teamId: team }))
        .then((head) => {
          if (!active || editing || !$authStore.isAuthenticated || workspace !== getWorkspaceCacheIdentity()
              || embedId !== item || projectId !== project
              || (teamId ?? null) !== team || head.revision < revision.revision || head.revision <= versionNumber
              || typeof head.content.code !== 'string') return;
          localCode = head.content.code;
          localVersion = head.revision;
          includedOriginalCodeContent = null;
        })
        .catch(() => console.warn("[CodeEmbedFullscreen] Project revision refresh failed"));
    };
    // The viewer may be open in a separate tab without the chat change-card relay.
    webSocketService.addEventListener('message', revisionCommitted);
    return () => {
      active = false;
      webSocketService.removeEventListener('message', revisionCommitted);
    };
  });

  function reloadAfterConflict() {
    window.location.reload();
  }

  function togglePII() {
    if (!chatId) return;
    piiVisibilityStore.toggle(chatId);
  }

  async function includeOriginalPII() {
    if (!embedId) return;
    try {
      const count = await includeOriginalPIIInDraftEmbed(embedId);
      includedOriginalCodeContent = restorePIIInText(codeContent, embedPIIMappings);
      embedPIIMappings = [];
      originalPIIIncluded = true;
      notificationStore.success($text('embeds.pii_include_original_success', { values: { count: String(count) } }));
    } catch (error) {
      console.error('[CodeEmbedFullscreen] Failed to include original PII:', error);
      notificationStore.error($text('embeds.pii_include_original_failed'));
    }
  }

  /**
   * Apply PII masking to the raw code string before parsing/displaying.
   * When piiRevealed is true, restore originals; otherwise keep placeholders.
   */
  let piiProcessedCodeContent = $derived.by(() => {
    if (!hasPII || !codeContent) return codeContent;
    if (piiRevealed) {
      return restorePIIInText(codeContent, allPIIMappings);
    } else {
      return replacePIIOriginalsWithPlaceholders(codeContent, allPIIMappings);
    }
  });

  // Parse code content to extract language, filename, and actual code
  let parsedContent = $derived.by(() => parseCodeEmbedContent(piiProcessedCodeContent, { language, filename }));
  let renderCodeContent = $derived(parsedContent.code);
  let renderLanguage = $derived(parsedContent.language || '');
  let renderFilename = $derived(parsedContent.filename);
  let displayLanguage = $derived.by(() => formatLanguageName(renderLanguage));
  
  // Calculate actual line count from content if not provided
  let actualLineCount = $derived.by(() => {
    if (lineCount > 0) return lineCount;
    return countCodeLines(renderCodeContent);
  });

  /**
   * Per-line highlighted HTML fragments.
   * Re-computed whenever the code content or language changes.
   * Each element is a sanitized HTML string for one source line.
   */
  let highlightedLines = $derived(highlightToLines(renderCodeContent, renderLanguage));

  // A Project file edit (```diff:<path>```) shows as the real file with its changes marked, never as raw diff text.
  let isDiffEmbed = $derived(renderLanguage === 'diff' && !!renderFilename);
  let diffFullText = $state<string | null>(null);
  let diffLanguage = $derived(languageFromPath(renderFilename));
  let diffViewLines = $derived(
    isDiffEmbed ? ((diffFullText ?? diffFileText) !== null ? fullFileWithChanges((diffFullText ?? diffFileText) as string, renderCodeContent) : null) ?? diffFileLines(renderCodeContent) : []
  );
  $effect(() => {
    const path = renderFilename;
    const owner = chatId ?? sourceChatId;
    diffFullText = null;
    if (!isDiffEmbed || !path || !owner || data.embedData?.status === 'processing' || isExampleChat(owner)) return;
    let active = true;
    loadProjectFileText(owner, path)
      .then((text) => { if (active) diffFullText = text; })
      .catch(() => console.warn('[CodeEmbedFullscreen] Project file unavailable for the diff view'));
    return () => { active = false; };
  });

  /**
   * The line range to highlight, sourced from the global codeLineHighlightStore.
   * Set when the user clicks an embed: link with a #L42 / #L10-L20 suffix.
   * Null when no line highlighting is requested.
   * $codeLineHighlightStore uses Svelte's auto-subscribe rune syntax — it
   * reactively re-evaluates anywhere it is referenced in this component.
   */
  let focusLineRange = $derived(data.focusLineRange ?? null);
  let highlightRange = $derived($codeLineHighlightStore ?? focusLineRange);

  /**
   * Reference to the code lines container — used to query-select the first
   * highlighted line element for auto-scrolling.
   */
  let codeLinesContainer: HTMLElement | null = $state(null);

  /**
   * Scroll the first highlighted line into view (centered).
   * Safe to call before the DOM is rendered — does nothing if container is null.
   */
  async function scrollToHighlightedLine() {
    if (!codeLinesContainer || !highlightRange) return;
    await tick();
    const startLine = codeLinesContainer.querySelector(
      `.code-line[data-line="${highlightRange.start}"]`
    ) as HTMLElement | null;
    if (startLine) {
      requestAnimationFrame(() => {
        startLine.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      });
    }
  }

  // Auto-scroll to the first highlighted line after mount.
  onMount(() => {
    scrollToHighlightedLine();
  });

  // Also scroll whenever the highlight range changes while the fullscreen is open.
  $effect(() => {
    // Reactive dependency on highlightRange — re-runs when the store value changes.
    void highlightRange;
    scrollToHighlightedLine();
  });
  
  // Build skill name for BasicInfosBar: filename (or "Code snippet")
  let skillName = $derived.by(() => {
    // If filename is provided, extract just the filename from path if needed
    const effectiveFilename = renderFilename;
    if (effectiveFilename) {
      // Extract filename from filepath (handle both forward and backslash paths)
      const pathParts = effectiveFilename.split(/[/\\]/);
      return pathParts[pathParts.length - 1];
    }
    // If no filename provided, use translation for "Code snippet"
    return $text('embeds.code_snippet');
  });
  
  // Build status text: line count + language (always use code_info.text format)
  let statusText = $derived.by(() => {
    const lineCount = actualLineCount;
    if (lineCount === 0) return '';
    
    // Build line count text with proper singular/plural handling
    const lineCountText = lineCount === 1 
      ? $text('embeds.code_line_singular')
      : $text('embeds.code_line_plural');
    
    if (isDiffEmbed) {
      const { added, removed } = diffStats(renderCodeContent);
      return `+${added} −${removed}`;
    }
    const languageToShow = displayLanguage;
    return languageToShow ? `${lineCount} ${lineCountText}, ${languageToShow}` : `${lineCount} ${lineCountText}`;
  });
  
  // Map skillId to icon name
  const skillIconName = 'coding';
  
  // Handle copy code to clipboard.
  // Copies the PII-processed content (original values if revealed, placeholders if hidden).
  /** Opens the Projects page at this file; ProjectsPage reads `project-file` from the hash. */
  function openInProject(): void {
    if (!projectFileLink) return;
    window.location.hash = `project-id=${encodeURIComponent(projectFileLink.projectId)}&project-file=${encodeURIComponent(projectFileLink.path)}`;
  }

  async function handleCopy() {
    try {
      const result = await copyToClipboard(renderCodeContent);
      if (!result.success) throw new Error(result.error || 'Copy failed');
      console.debug('[CodeEmbedFullscreen] Copied code to clipboard');
      notificationStore.success($text('embeds.copied_to_clipboard'));
    } catch (error) {
      console.error('[CodeEmbedFullscreen] Failed to copy code:', error);
      notificationStore.error($text('embeds.copy_failed'));
    }
  }

  // Handle download code file
  async function handleDownload() {
    try {
      console.debug('[CodeEmbedFullscreen] Starting code file download');
      if (onDownloadOverride) await onDownloadOverride();
      else await downloadCodeFile(renderCodeContent, renderLanguage, renderFilename);
      notificationStore.success($text('embeds.code_file_downloaded'));
    } catch (error) {
      console.error('[CodeEmbedFullscreen] Failed to download code file:', error);
      notificationStore.error($text('embeds.code_file_download_failed'));
    }
  }

  // ── Preview/Render mode ─────────────────────────────────────────────

  let previewKind = $derived(resolveCodePreviewKind(renderLanguage, renderFilename, renderCodeContent));
  let isPreviewable = $derived(previewKind !== null);
  /** Visual kinds (live HTML, SVG image) open on the visual with a one-click switch to code. */
  let isInteractiveHtml = $derived(previewKind === 'interactive-html' || previewKind === 'svg');
  /** True while the embed is still being generated (partial source). */
  let isStreamingEmbed = $derived(data.embedData?.status === 'processing');
  let previewType = $derived(previewKind === 'markdown' ? ('markdown' as const) : ('html' as const));

  /** Preview toggle state. HTML visuals open live by default; code is one click away. */
  let previewActive = $state(false);
  let interactivePreviewDefaulted = false;
  $effect(() => {
    if (isInteractiveHtml && !interactivePreviewDefaulted) { interactivePreviewDefaulted = true; previewActive = true; }
  });

  const INSTALL_SNIPPET_LANGUAGES = new Set(['bash', 'sh', 'shell', 'terminal', 'console']);
  const PYTHON_PACKAGE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9_,.-]+\])?(?:(?:==|~=|!=|<=|>=|<|>)[A-Za-z0-9.*+!_-]+)?$/;
  const NPM_PACKAGE_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*)(?:@[A-Za-z0-9._~^*-]+)?$/;

  let runPanelOpen = $state(false);
  let runStatus = $state<CodeRunStatus['status'] | 'idle'>('idle');
  let runExecutionId = $state<string | null>(null);
  let runEvents = $state<CodeRunEvent[]>([]);
  let runFiles = $state<string[]>([]);
  let runArtifacts = $state<CodeRunArtifact[]>([]);
  let runSkippedArtifacts = $state<CodeRunSkippedArtifact[]>([]);
  let runArtifactChildIds = $state<string[]>([]);
  let loadedRunArtifactChildren = $state<CodeRunArtifactEmbedChild[]>([]);
  let selectedRunArtifactChildId = $state<string | null>(null);
  let runError = $state<string | null>(null);
  let runCancelRequested = $state(false);
  let runStarting = false;
  let runPollTimer: ReturnType<typeof setTimeout> | null = null;
  let runSocket: WebSocket | null = null;
  let persistedRunExecutionId = $state<string | null>(null);
  let runOutputPersistence: { executionId: string; promise: Promise<void> } | null = null;
  let runStatusReconciliation: { executionId: string; promise: Promise<void> } | null = null;

  interface CodeRunArtifactEmbedChild {
    embed_id: string;
    embed_type: string;
    content: Record<string, unknown>;
  }

  interface SavedCodeRunOutput {
    id?: string;
    text: string;
    status?: CodeRunStatus['status'];
    files?: string[];
    savedAt?: number;
    events?: CodeRunEvent[];
    artifacts?: CodeRunArtifact[];
    skippedArtifacts?: CodeRunSkippedArtifact[];
  }

  // An edit (diff) is not a program: run the file from the Project instead.
  let isRunnable = $derived.by(() => !isDiffEmbed && isCodeRunSupported(renderLanguage, renderFilename));

  const TERMINAL_RUN_STATUSES = new Set(['finished', 'failed', 'timeout', 'cancelled']);
  const CLIENT_CONTENT_REQUIRED_CODE = 'client_content_required';
  const RUN_OUTPUT_HYDRATION_TIMEOUT_MS = 3_000;
  const RUN_STATUS_POLL_INTERVAL_MS = 1_000;

  interface CodeRunAttachmentSource {
    s3Key: string;
    path: string;
    aesKey: string;
    aesNonce: string;
    mimeType: string;
  }

  interface CodeRunFileCandidate {
    id: string;
    embedId: string;
    kind: 'code' | 'attachment' | 'dependency';
    title: string;
    subtitle: string;
    selected: boolean;
    required: boolean;
    clientFile?: CodeRunClientFile;
    attachmentSources?: CodeRunAttachmentSource[];
    dependencyInstall?: CodeRunDependencyInstall;
    dependencyPackage?: string;
    dependencyImportName?: string;
    dependencyVersionOptions?: CodeRunDependencyVersionOption[];
    selectedVersion?: string;
  }

  let runActive = $derived(runStatus !== 'idle' && !TERMINAL_RUN_STATUSES.has(runStatus));
  let runSelectionOpen = $state(false);
  let runSelectionLoading = $state(false);
  let runSelectionError = $state<string | null>(null);
  let runCandidates = $state<CodeRunFileCandidate[]>([]);
  let requestedRunOutputKey = $state<string | null>(null);
  let runOutputHydrating = $state(false);
  let runOutputActionPending = $state(false);
  let codeRunOverlayActive = $derived(runPanelOpen || runSelectionOpen);
  let outputPaneActive = $derived(previewActive);
  let splitPaneActive = $derived(outputPaneActive || codeRunOverlayActive);
  let projectLinkInHeader = $derived(!!projectFileLink && openInProjectPlacement === 'header');
  let hasCodeHeaderCta = $derived(((isRunnable && !!embedId && !codeRunOverlayActive) || isPreviewable || (!!projectFileLink && !projectLinkInHeader)));
  let savedRunOutput = $state<SavedCodeRunOutput | null>(null);
  let runDisplayEvents = $derived(buildCompactRunEvents(runEvents));
  let orderedRunArtifacts = $derived(
    [...runArtifacts].sort((left, right) => artifactTitle(left).localeCompare(artifactTitle(right)))
  );
  let selectedRunArtifactChild = $derived(
    selectedRunArtifactChildId
      ? loadedRunArtifactChildren.find((child) => child.embed_id === selectedRunArtifactChildId) ?? null
      : null
  );
  let selectedRunArtifactChildIndex = $derived(
    selectedRunArtifactChildId ? runArtifactChildIds.indexOf(selectedRunArtifactChildId) : -1
  );
  let selectableRunCandidates = $derived(runCandidates.filter((candidate) => !candidate.required));
  let allOptionalCandidatesSelected = $derived(selectableRunCandidates.length > 0 && selectableRunCandidates.every((candidate) => candidate.selected));
  let selectedRunCandidates = $derived(runCandidates.filter((candidate) => candidate.selected || candidate.required));
  let runCtaLabel = $derived.by(() => {
    if (runActive || runEvents.length > 0) return $text('app_skills.code.run.show_output');
    if (savedRunOutput) return $text('app_skills.code.run.show_output');
    return $text('app_skills.code.run_code');
  });

  function readSavedRunOutput(content: Record<string, unknown>): SavedCodeRunOutput | null {
    const text = content.code_run_output;
    if (typeof text !== 'string' || !text.trim()) return null;
    const status = typeof content.code_run_status === 'string'
      ? content.code_run_status as CodeRunStatus['status']
      : undefined;
    const files = Array.isArray(content.code_run_files)
      ? content.code_run_files.filter((file): file is string => typeof file === 'string')
      : undefined;
    const events = Array.isArray(content.code_run_events)
      ? content.code_run_events.filter((event): event is CodeRunEvent => {
        if (!event || typeof event !== 'object') return false;
        const candidate = event as Record<string, unknown>;
        return (
          (candidate.kind === 'status' || candidate.kind === 'stdout' || candidate.kind === 'stderr')
          && typeof candidate.text === 'string'
          && typeof candidate.timestamp === 'number'
        );
      })
      : undefined;
    const savedAt = typeof content.code_run_saved_at === 'number' ? content.code_run_saved_at : undefined;
    return {
      text,
      status,
      files,
      savedAt,
      events,
      artifacts: sanitizeCodeRunArtifacts(content.code_run_artifacts, {
        includeDownloadUrl: true,
        includeNativeRenderPayload: true,
      }),
      skippedArtifacts: sanitizeCodeRunSkippedArtifacts(content.code_run_skipped_artifacts),
    };
  }

  function savedRunOutputFromRow(row: CodeRunOutput): SavedCodeRunOutput {
    return {
      id: row.id,
      text: row.output,
      status: row.status as CodeRunStatus['status'] | undefined,
      files: row.files,
      savedAt: row.saved_at,
      events: row.events as CodeRunEvent[] | undefined,
      artifacts: sanitizeCodeRunArtifacts(row.artifacts, {
        includeDownloadUrl: true,
        includeNativeRenderPayload: true,
      }),
      skippedArtifacts: sanitizeCodeRunSkippedArtifacts(row.skipped_artifacts),
    };
  }

  function artifactTitle(artifact: CodeRunArtifact): string {
    return artifact.normalized_path || artifact.path;
  }

  function artifactMeta(artifact: CodeRunArtifact): string {
    return [artifact.mime_type, formatCodeRunArtifactSize(artifact.size_bytes), artifact.status]
      .filter(Boolean)
      .join(' · ');
  }

  function artifactVersionMeta(version: NonNullable<CodeRunArtifact['versions']>[number]): string {
    const captured = version.captured_at
      ? new Date(version.captured_at * 1000).toLocaleString()
      : '';
    return [captured, formatCodeRunArtifactSize(version.size_bytes), version.status]
      .filter(Boolean)
      .join(' · ');
  }

  function artifactChildIds(artifacts: CodeRunArtifact[] | undefined): string[] {
    if (!embedId) return [];
    return [...(artifacts ?? [])]
      .sort((left, right) => artifactTitle(left).localeCompare(artifactTitle(right)))
      .map((artifact) => codeRunArtifactChildId(embedId, artifactTitle(artifact)));
  }

  function transformArtifactChild(embedIdValue: string, content: Record<string, unknown>): CodeRunArtifactEmbedChild {
    return {
      embed_id: embedIdValue,
      embed_type: typeof content.type === 'string' ? content.type : 'file-file',
      content,
    };
  }

  function updateLoadedArtifactChildren(children: unknown[]): void {
    loadedRunArtifactChildren = children.filter((child): child is CodeRunArtifactEmbedChild => (
      !!child
      && typeof child === 'object'
      && typeof (child as CodeRunArtifactEmbedChild).embed_id === 'string'
      && typeof (child as CodeRunArtifactEmbedChild).embed_type === 'string'
    ));
  }

  async function openArtifactChild(artifact: CodeRunArtifact): Promise<void> {
    try {
      if (!embedId) return;
      const childEmbedId = codeRunArtifactChildId(embedId, artifactTitle(artifact));
      let child = loadedRunArtifactChildren.find((candidate) => candidate.embed_id === childEmbedId);
      if (!child) {
        const stored = await resolveEmbed(childEmbedId, { chatId: sourceChatId });
        if (!stored) throw new Error(`Code Run artifact child ${childEmbedId} is unavailable`);
        const content = typeof stored.content === 'string'
          ? await decodeToonContent(stored.content)
          : stored.content as Record<string, unknown>;
        if (!content) throw new Error(`Code Run artifact child ${childEmbedId} could not be decoded`);
        child = transformArtifactChild(childEmbedId, content);
        loadedRunArtifactChildren = [...loadedRunArtifactChildren, child];
      }
      selectedRunArtifactChildId = childEmbedId;
      setChildFullscreenRouteFromParent(childEmbedId, embedId, chatId ?? null);
    } catch (error) {
      console.error('[CodeEmbedFullscreen] Failed to open Code Run artifact child:', error);
      notificationStore.error($text('chat.an_error_occured'));
    }
  }

  function closeArtifactChild(): void {
    selectedRunArtifactChildId = null;
    restorePreviousFullscreenRoute(embedId ?? null, chatId ?? null);
  }

  function navigateArtifactChild(offset: -1 | 1): void {
    const nextId = runArtifactChildIds[selectedRunArtifactChildIndex + offset];
    if (!nextId || !embedId) return;
    selectedRunArtifactChildId = nextId;
    setChildFullscreenRouteFromParent(nextId, embedId, chatId ?? null);
  }

  function artifactChildRegistryKey(child: CodeRunArtifactEmbedChild): string | null {
    return resolveRegistryKey(child.embed_type, child.content);
  }

  function codeRunOutputRef(embedIdValue: string): string {
    return `code-run-output:${embedIdValue}`;
  }

  function completeRunOutputHydration(): void {
    runOutputHydrating = false;
    if (!runOutputActionPending) return;
    runOutputActionPending = false;
    toggleRunOutput();
  }

  async function loadSavedRunOutput() {
    if (!embedId) return;
    if (sourceChatId && isExampleChat(sourceChatId)) {
      const fixtureOutput = readSavedRunOutput(dc);
      savedRunOutput = fixtureOutput;
      runArtifactChildIds = artifactChildIds(fixtureOutput?.artifacts);
      return;
    }
    try {
      const syncedOutput = await getCodeRunOutputForEmbed(chatDB, embedId);
      if (syncedOutput) {
          const output = savedRunOutputFromRow(syncedOutput);
        if (savedRunOutput?.text !== output.text || savedRunOutput?.id !== output.id) {
            savedRunOutput = output;
            runArtifactChildIds = artifactChildIds(output.artifacts);
        }
      }

      const sidecar = syncedOutput ? null : await embedStore.get(codeRunOutputRef(embedId));
      if (!sidecar || typeof sidecar !== 'object') return;
      const output = readSavedRunOutput(sidecar as Record<string, unknown>);
      if (output && savedRunOutput?.text !== output.text) {
        savedRunOutput = output;
        runArtifactChildIds = artifactChildIds(output.artifacts);
        if (chatId) {
          const now = Math.floor(Date.now() / 1000);
          await sendUpsertCodeRunOutputImpl({
            id: crypto.randomUUID(),
            chat_id: chatId,
            embed_id: embedId,
            output: output.text,
            status: output.status,
            files: output.files,
            events: output.events,
            artifacts: output.artifacts,
            skipped_artifacts: output.skippedArtifacts,
            saved_at: output.savedAt ?? Date.now(),
            created_at: now,
            updated_at: now,
          });
        }
      }
    } catch (error) {
      console.warn('[CodeEmbedFullscreen] Failed to load saved code run output:', error);
    }
  }

  $effect(() => {
    if (sourceChatId && isExampleChat(sourceChatId)) {
      void loadSavedRunOutput();
      return;
    }
    const requestKey = chatId && embedId ? `${chatId}:${embedId}` : null;
    if (chatId && embedId && requestedRunOutputKey !== requestKey) {
      requestedRunOutputKey = requestKey;
      runOutputHydrating = true;
      void loadSavedRunOutput().then(() => {
        if (requestedRunOutputKey === requestKey && savedRunOutput) {
          completeRunOutputHydration();
        }
      });
      void sendRequestCodeRunOutputImpl(chatId, embedId);
      window.setTimeout(() => {
        if (requestedRunOutputKey === requestKey) completeRunOutputHydration();
      }, RUN_OUTPUT_HYDRATION_TIMEOUT_MS);
    }
  });

  onMount(() => {
    const handleSyncedOutput = (event: Event) => {
      if (sourceChatId && isExampleChat(sourceChatId)) return;
      const output = (event as CustomEvent<CodeRunOutput>).detail;
      if (!embedId || output.embed_id !== embedId) return;
      savedRunOutput = savedRunOutputFromRow(output);
      completeRunOutputHydration();
      runArtifactChildIds = artifactChildIds(savedRunOutput.artifacts);
      if (!runActive && !runPanelOpen) {
        runEvents = savedOutputToEvents(savedRunOutput);
        runStatus = savedRunOutput.status ?? 'finished';
        runFiles = savedRunOutput.files ?? [];
        runArtifacts = savedRunOutput.artifacts ?? [];
        runSkippedArtifacts = savedRunOutput.skippedArtifacts ?? [];
      }
    };
    window.addEventListener('codeRunOutputSynced', handleSyncedOutput);
    return () => window.removeEventListener('codeRunOutputSynced', handleSyncedOutput);
  });

  function savedOutputToEvents(output: SavedCodeRunOutput): CodeRunEvent[] {
    if (output.events?.length) return output.events;
    const lines = output.text.endsWith('\n') ? output.text : `${output.text}\n`;
    return lines.split(/(?<=\n)/).filter(Boolean).map((line) => ({
      kind: 'status',
      text: line,
      timestamp: output.savedAt ? output.savedAt / 1000 : Date.now() / 1000,
    }));
  }

  function cloneRunEvents(events: CodeRunEvent[]): CodeRunEvent[] {
    return events.map(({ kind, text, timestamp }) => ({ kind, text, timestamp }));
  }

  function isDependencyInstallEvent(event: CodeRunEvent): boolean {
    const text = event.text.trimStart();
    return (
      event.kind === 'status' && text.startsWith('Installing selected ')
      || text.startsWith('Collecting ')
      || text.startsWith('Obtaining dependency information for ')
      || text.startsWith('Downloading ')
      || text.startsWith('Installing collected packages:')
      || text.startsWith('Successfully installed ')
      || text.startsWith('Requirement already satisfied:')
    );
  }

  function hasFailedFinalStatus(events: CodeRunEvent[]): boolean {
    return events.some((event) => {
      const text = event.text.trimStart();
      return event.kind === 'status' && (text.startsWith('Exited ') && !text.includes('code 0'));
    });
  }

  function hasSuccessfulFinalStatus(events: CodeRunEvent[]): boolean {
    return events.some((event) => {
      const text = event.text.trimStart();
      return event.kind === 'status' && text.startsWith('Exited ') && text.includes('code 0');
    });
  }

  function omitSuccessfulDependencyInstallEvents(events: CodeRunEvent[]): CodeRunEvent[] {
    const filtered: CodeRunEvent[] = [];
    let inInstallBlock = false;
    for (const event of events) {
      const text = event.text.trimStart();
      if (event.kind === 'status' && text.startsWith('Installing selected ')) {
        inInstallBlock = true;
        continue;
      }
      if (inInstallBlock && event.kind === 'status' && text.startsWith('Running ')) {
        inInstallBlock = false;
        filtered.push(event);
        continue;
      }
      if (inInstallBlock && isDependencyInstallEvent(event)) continue;
      if (!inInstallBlock) filtered.push(event);
    }
    return filtered;
  }

  function buildCompactRunEvents(events: CodeRunEvent[]): CodeRunEvent[] {
    const compactEvents = events.filter((event) => !event.text.startsWith('Queued code run for'));
    if (!hasSuccessfulFinalStatus(compactEvents) || hasFailedFinalStatus(compactEvents)) return compactEvents;
    return omitSuccessfulDependencyInstallEvents(compactEvents);
  }

  function compactRunOutputText(): string {
    return runDisplayEvents.map((event) => event.text).join('').trimEnd();
  }

  function programRunOutputText(): string {
    return runDisplayEvents
      .filter((event) => event.kind === 'stdout' || event.kind === 'stderr')
      .map((event) => event.text)
      .join('')
      .trimEnd();
  }

  let hasProgramRunOutput = $derived(Boolean(programRunOutputText()));

  async function handleCopyRunOutput() {
    try {
      const output = programRunOutputText();
      if (!output) return;
      const result = await copyToClipboard(output);
      if (!result.success) throw new Error(result.error || 'Copy failed');
      notificationStore.success($text('app_skills.code.run.output_copied'));
    } catch (error) {
      console.error('[CodeEmbedFullscreen] Failed to copy code run output:', error);
      notificationStore.error($text('app_skills.code.run.output_copy_failed'));
    }
  }

  async function handleAskRunOutputFollowup() {
    try {
      const output = programRunOutputText();
      if (!output) return;
      const result = await copyToClipboard(output);
      if (!result.success) throw new Error(result.error || 'Copy failed');
      window.dispatchEvent(new CustomEvent('codeRunOutputFollowup', { detail: { output } }));
      onShowChat?.();
      onClose();
      notificationStore.success($text('app_skills.code.run.followup_inserted'));
    } catch (error) {
      console.error('[CodeEmbedFullscreen] Failed to prepare code run output follow-up:', error);
      notificationStore.error($text('app_skills.code.run.followup_failed'));
    }
  }

  function compactRunOutputHasFinalLine(): boolean {
    return runDisplayEvents.some((event) => event.kind === 'status' && (event.text.startsWith('Exited ') || event.text.startsWith('Cancelled ')));
  }

  async function persistRunOutput(): Promise<boolean> {
    if (!embedId || !runExecutionId) return false;
    const executionId = runExecutionId;
    if (persistedRunExecutionId === executionId) return true;
    if (runOutputPersistence?.executionId === executionId) {
      try {
        await runOutputPersistence.promise;
        return persistedRunExecutionId === executionId;
      } catch {
        return false;
      }
    }
    if (!chatId) {
      console.warn('[CodeEmbedFullscreen] Cannot sync Code Run output without chatId');
      return false;
    }
    const outputText = compactRunOutputText();
    if (!outputText || !compactRunOutputHasFinalLine()) return false;

    const savedAt = Date.now();
    const now = Math.floor(savedAt / 1000);
    const outputId = savedRunOutput?.id ?? crypto.randomUUID();
    const plainFiles = runFiles.filter((file) => typeof file === 'string');
    const plainEvents = cloneRunEvents(runDisplayEvents);
    const plainArtifacts = mergeCodeRunArtifactHistory(savedRunOutput?.artifacts, runArtifacts, Math.floor(savedAt / 1000));
    const plainSkippedArtifacts = sanitizeCodeRunSkippedArtifacts(runSkippedArtifacts);
    let persistedChildren: Awaited<ReturnType<typeof materializeCodeRunArtifactChildren>> = [];
    const persistence = (async () => {
      persistedChildren = await materializeCodeRunArtifactChildren({
        artifacts: plainArtifacts,
        parentEmbedId: embedId,
        chatId,
        sourceExecutionId: executionId,
      });
      await sendUpsertCodeRunOutputImpl({
        id: outputId,
        chat_id: chatId,
        embed_id: embedId,
        output: outputText,
        status: runStatus as CodeRunStatus['status'],
        files: plainFiles,
        events: plainEvents,
        artifacts: plainArtifacts,
        skipped_artifacts: plainSkippedArtifacts,
        saved_at: savedAt,
        created_at: now,
        updated_at: now,
      });
    })();
    runOutputPersistence = { executionId, promise: persistence };
    try {
      await persistence;
      if (runExecutionId !== executionId) return true;
      persistedRunExecutionId = executionId;
      runArtifactChildIds = persistedChildren.map((child) => child.embedId);
      savedRunOutput = {
        id: outputId,
        text: outputText,
        status: runStatus as CodeRunStatus['status'],
        files: plainFiles,
        savedAt,
        events: plainEvents,
        artifacts: plainArtifacts,
        skippedArtifacts: plainSkippedArtifacts,
      };
      runArtifacts = plainArtifacts;
      runSkippedArtifacts = plainSkippedArtifacts;
      return true;
    } catch (error) {
      console.warn('[CodeEmbedFullscreen] Failed to persist code run output:', error);
      return false;
    } finally {
      if (runOutputPersistence?.executionId === executionId) runOutputPersistence = null;
    }
  }

  function togglePreview() {
    previewActive = !previewActive;
  }

  function toggleRunOutput() {
    if (codeRunOverlayActive) return;
    if (runOutputHydrating) {
      runOutputActionPending = true;
      return;
    }
    if (runExecutionId || runEvents.length > 0) {
      previewActive = false;
      runSelectionOpen = false;
      runPanelOpen = true;
      return;
    }
    if (savedRunOutput) {
      previewActive = false;
      runPanelOpen = true;
      runStatus = savedRunOutput.status || 'finished';
      runFiles = savedRunOutput.files || [];
      runArtifacts = savedRunOutput.artifacts || [];
      runSkippedArtifacts = savedRunOutput.skippedArtifacts || [];
      runEvents = savedOutputToEvents(savedRunOutput);
      runError = null;
      return;
    }
    if (!$authStore.isAuthenticated) {
      loginInterfaceOpen.set(true);
      return;
    }
    openRunSelectionOrRun();
  }

  function closeCodeRunOverlay() {
    runSelectionOpen = false;
    runPanelOpen = false;
  }

  function normalizeEmbedType(value: unknown): string {
    return typeof value === 'string' ? value.toLowerCase() : '';
  }

  function pickFileVariant(files: unknown): Record<string, unknown> | null {
    if (!files || typeof files !== 'object') return null;
    const record = files as Record<string, unknown>;
    for (const name of ['original', 'full', 'audio', 'source', 'preview']) {
      const variant = record[name];
      if (variant && typeof variant === 'object' && typeof (variant as Record<string, unknown>).s3_key === 'string') {
        return variant as Record<string, unknown>;
      }
    }
    for (const variant of Object.values(record)) {
      if (variant && typeof variant === 'object' && typeof (variant as Record<string, unknown>).s3_key === 'string') {
        return variant as Record<string, unknown>;
      }
    }
    return null;
  }

  function fileExtension(decoded: Record<string, unknown>, variant: Record<string, unknown>): string {
    const format = variant.format;
    if (typeof format === 'string' && format) return `.${format.replace(/^\./, '').toLowerCase()}`;
    const mimeType = decoded.content_type || decoded.mime_type;
    if (typeof mimeType === 'string' && mimeType.includes('/')) return `.${mimeType.split('/').pop()?.toLowerCase() || 'bin'}`;
    return '.bin';
  }

  function attachmentTitle(decoded: Record<string, unknown>, embedIdValue: string, variant: Record<string, unknown>): string {
    const title = decoded.filename || decoded.original_filename;
    if (typeof title === 'string' && title.trim()) return title;
    return `attachment-${embedIdValue.slice(0, 8)}${fileExtension(decoded, variant)}`;
  }

  function attachmentMimeType(decoded: Record<string, unknown>): string {
    const mimeType = decoded.content_type || decoded.mime_type;
    return typeof mimeType === 'string' && mimeType ? mimeType : 'application/octet-stream';
  }

  function safeInstallPackagesFromLine(line: string): CodeRunDependencyInstall | null {
    if (/[;&|<>`$\\]/.test(line)) return null;
    const trimmed = line.trim();
    const pythonMatch = trimmed.match(/^(?:pip3?\s+install|python3?\s+-m\s+pip\s+install)\s+(.+)$/);
    const npmMatch = trimmed.match(/^npm\s+(?:install|i)\s+(.+)$/);
    const ecosystem = pythonMatch ? 'python' : npmMatch ? 'npm' : null;
    const rawPackages = pythonMatch?.[1] ?? npmMatch?.[1] ?? '';
    if (!ecosystem || !rawPackages.trim()) return null;

    const packages = rawPackages.split(/\s+/).filter(Boolean);
    if (packages.length === 0 || packages.some((pkg) => pkg.startsWith('-'))) return null;
    const pattern = ecosystem === 'python' ? PYTHON_PACKAGE_PATTERN : NPM_PACKAGE_PATTERN;
    if (!packages.every((pkg) => pattern.test(pkg))) return null;
    return { ecosystem, packages };
  }

  function detectInstallSnippets(code: string, language: string): CodeRunDependencyInstall[] {
    const normalizedLanguage = language.toLowerCase();
    if (normalizedLanguage && !INSTALL_SNIPPET_LANGUAGES.has(normalizedLanguage)) return [];
    const installs = new Map<string, Set<string>>();
    let sawInstall = false;

    for (const rawLine of code.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const install = safeInstallPackagesFromLine(line);
      if (!install) return [];
      sawInstall = true;
      const packages = installs.get(install.ecosystem) ?? new Set<string>();
      for (const pkg of install.packages) packages.add(pkg);
      installs.set(install.ecosystem, packages);
    }

    if (!sawInstall) return [];
    return Array.from(installs.entries()).map(([ecosystem, packages]) => ({
      ecosystem: ecosystem as CodeRunDependencyInstall['ecosystem'],
      packages: Array.from(packages),
    }));
  }

  function dependencyCandidate(embedIdValue: string, install: CodeRunDependencyInstall): CodeRunFileCandidate {
    const packageList = install.packages.join(', ');
    return {
      id: `dependency:${install.ecosystem}:${embedIdValue}:${install.packages.join('|')}`,
      embedId: embedIdValue,
      kind: 'dependency',
      title: packageList,
      subtitle: $text('app_skills.code.run.detected_install_command'),
      selected: true,
      required: false,
      dependencyInstall: install,
    };
  }

  function formatDependencyReleaseDate(value?: string | null): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function dependencySuggestionCandidate(suggestion: CodeRunDependencySuggestion): CodeRunFileCandidate {
    const version = defaultDependencyVersion(suggestion.ecosystem, suggestion.latest_version);
    const packageSpec = dependencyPackageSpec(suggestion.ecosystem, suggestion.package, version);
    const released = formatDependencyReleaseDate(suggestion.latest_released_at);
    return {
      id: `dependency:${suggestion.ecosystem}:${suggestion.package}`,
      embedId: `dependency:${suggestion.package}`,
      kind: 'dependency',
      title: suggestion.package,
      subtitle: released
        ? $text('app_skills.code.run.detected_import_latest_release', { values: { importName: suggestion.import_name, version: suggestion.latest_version, releaseDate: released } })
        : $text('app_skills.code.run.detected_import_latest', { values: { importName: suggestion.import_name, version: suggestion.latest_version } }),
      selected: true,
      required: false,
      dependencyPackage: suggestion.package,
      dependencyImportName: suggestion.import_name,
      dependencyVersionOptions: suggestion.versions,
      selectedVersion: version,
      dependencyInstall: {
        ecosystem: suggestion.ecosystem,
        packages: [packageSpec],
      },
    };
  }

  function updateDependencyVersion(candidateId: string, version: string) {
    runCandidates = runCandidates.map((candidate) => {
      if (candidate.id !== candidateId || !candidate.dependencyInstall || !candidate.dependencyPackage) return candidate;
      return {
        ...candidate,
        selectedVersion: version,
        dependencyInstall: {
          ecosystem: candidate.dependencyInstall.ecosystem,
          packages: [dependencyPackageSpec(candidate.dependencyInstall.ecosystem, candidate.dependencyPackage, version)],
        },
      };
    });
  }

  function arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  function base64ToArrayBuffer(base64: string): ArrayBuffer {
    const normalized = base64.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  async function decryptAttachmentSource(source: CodeRunAttachmentSource): Promise<CodeRunClientAttachment> {
    const encryptedData = await fetchWithPresignedUrl(source.s3Key);
    const nonceBytes = source.aesNonce === '' ? encryptedData.slice(0, 12) : base64ToArrayBuffer(source.aesNonce);
    const ciphertext = source.aesNonce === '' ? encryptedData.slice(12) : encryptedData;
    const cryptoKey = await crypto.subtle.importKey('raw', base64ToArrayBuffer(source.aesKey), { name: 'AES-GCM' }, false, ['decrypt']);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonceBytes }, cryptoKey, ciphertext);
    return {
      embed_id: '',
      path: source.path,
      content_base64: arrayBufferToBase64(decrypted),
      mime_type: source.mimeType,
    };
  }

  async function buildRunCandidates(): Promise<CodeRunFileCandidate[]> {
    const ids = Array.from(new Set([embedId, ...(data.chatEmbedIds || [])].filter((id): id is string => typeof id === 'string' && !!id)));
    const candidates: CodeRunFileCandidate[] = [{
      id: embedId || '',
      embedId: embedId || '',
      kind: 'code',
      title: renderFilename || $text('embeds.code_snippet'),
      subtitle: $text('app_skills.code.run.required_file'),
      selected: true,
      required: true,
      clientFile: {
        embed_id: embedId || '',
        code: renderCodeContent,
        language: renderLanguage,
        ...(renderFilename ? { filename: renderFilename } : {}),
        is_target: true,
      },
    }];

    for (const id of ids) {
      if (!id || id === embedId) continue;
      const resolved = await resolveEmbed(id, { chatId: sourceChatId });
      const decoded = resolved?.content ? await decodeToonContent(resolved.content) : null;
      if (!decoded) continue;
      const type = normalizeEmbedType(decoded.type || resolved?.type);
      if (type === 'code' || type === 'code-code') {
        const parsed = parseCodeEmbedContent(String(decoded.code || decoded.content || ''), {
          language: typeof decoded.language === 'string' ? decoded.language : '',
          filename: typeof decoded.filename === 'string' ? decoded.filename : undefined,
        });
        if (!parsed.code) continue;
        const dependencyInstalls = detectInstallSnippets(parsed.code, parsed.language || '');
        if (dependencyInstalls.length > 0) {
          candidates.push(...dependencyInstalls.map((install) => dependencyCandidate(id, install)));
          continue;
        }
        candidates.push({
          id,
          embedId: id,
          kind: 'code',
          title: parsed.filename || $text('embeds.code_snippet'),
          subtitle: parsed.language || 'code',
          selected: true,
          required: false,
          clientFile: {
            embed_id: id,
            code: parsed.code,
            language: parsed.language || '',
            ...(parsed.filename ? { filename: parsed.filename } : {}),
          },
        });
        continue;
      }

      const variant = pickFileVariant(decoded.files || decoded.s3_files);
      const aesKey = typeof decoded.aes_key === 'string' ? decoded.aes_key : undefined;
      const aesNonce = typeof decoded.aes_nonce === 'string' ? decoded.aes_nonce : undefined;
      if (!variant || typeof variant.s3_key !== 'string') continue;
      const title = attachmentTitle(decoded, id, variant);
      candidates.push({
        id,
        embedId: id,
        kind: 'attachment',
        title,
        subtitle: attachmentMimeType(decoded),
        selected: true,
        required: false,
        attachmentSources: aesKey && aesNonce !== undefined ? [{
          s3Key: variant.s3_key,
          path: title,
          aesKey,
          aesNonce,
          mimeType: attachmentMimeType(decoded),
        }] : [],
      });
    }

    const codeClientFiles = candidates
      .filter((candidate): candidate is CodeRunFileCandidate & { clientFile: CodeRunClientFile } => candidate.kind === 'code' && !!candidate.clientFile)
      .map((candidate) => candidate.clientFile);
    const hasExplicitDependencyCandidates = candidates.some((candidate) => candidate.kind === 'dependency');
    if (chatId && embedId && codeClientFiles.length > 0 && !hasExplicitDependencyCandidates) {
      try {
        const prepared = await prepareCodeRun(chatId, embedId, codeClientFiles, codeClientFiles.map((file) => file.embed_id));
        const existingDependencyKeys = new Set(
          candidates
            .filter((candidate) => candidate.kind === 'dependency' && candidate.dependencyInstall)
            .flatMap((candidate) => candidate.dependencyInstall?.packages || [])
            .map((packageSpec) => packageSpec.toLowerCase())
        );
        for (const suggestion of prepared.dependency_suggestions) {
          if (!existingDependencyKeys.has(suggestion.package.toLowerCase())) {
            candidates.push(dependencySuggestionCandidate(suggestion));
          }
        }
      } catch (error) {
        console.warn('[CodeEmbedFullscreen] Failed to prepare dependency suggestions:', error);
      }
    }

    return candidates;
  }

  async function openRunSelectionOrRun() {
    if (!chatId || !embedId || runActive) return;
    runSelectionLoading = true;
    runSelectionError = null;
    try {
      const candidates = await buildRunCandidates();
      runCandidates = candidates;
      if (candidates.length <= 1) {
        await handleRun(candidates);
        return;
      }
      previewActive = false;
      runPanelOpen = false;
      runSelectionOpen = true;
    } catch (error) {
      runSelectionError = error instanceof Error ? error.message : 'Could not load chat files';
      runSelectionOpen = true;
    } finally {
      runSelectionLoading = false;
    }
  }

  function toggleRunCandidate(candidateId: string) {
    runCandidates = runCandidates.map((candidate) => (
      candidate.id === candidateId && !candidate.required
        ? { ...candidate, selected: !candidate.selected }
        : candidate
    ));
  }

  function toggleAllOptionalCandidates() {
    const nextSelected = !allOptionalCandidatesSelected;
    runCandidates = runCandidates.map((candidate) => candidate.required ? candidate : { ...candidate, selected: nextSelected });
  }

  async function selectedClientAttachments(candidates: CodeRunFileCandidate[]): Promise<CodeRunClientAttachment[]> {
    const attachments: CodeRunClientAttachment[] = [];
    for (const candidate of candidates) {
      if (candidate.kind !== 'attachment' || !candidate.attachmentSources?.length) continue;
      for (const source of candidate.attachmentSources) {
        const attachment = await decryptAttachmentSource(source);
        attachments.push({ ...attachment, embed_id: candidate.embedId });
      }
    }
    return attachments;
  }

  function clearRunPollTimer() {
    if (runPollTimer) {
      clearTimeout(runPollTimer);
      runPollTimer = null;
    }
  }

  function closeRunSocket() {
    if (runSocket) {
      runSocket.onclose = null;
      runSocket.onerror = null;
      runSocket.onmessage = null;
      runSocket.close();
      runSocket = null;
    }
  }

  function syncRunStatus(status: CodeRunStatus) {
    runStatus = status.status;
    runCancelRequested = status.status === 'cancelling';
    runEvents = status.events || [];
    runFiles = status.files || runFiles;
    runArtifacts = sanitizeCodeRunArtifacts(status.artifacts, {
      includeDownloadUrl: true,
      includeNativeRenderPayload: true,
    });
    runSkippedArtifacts = sanitizeCodeRunSkippedArtifacts(status.skipped_artifacts);
    runError = status.error || null;
  }

  async function syncAuthoritativeRunStatus(status: CodeRunStatus, executionId: string) {
    if (runExecutionId !== executionId) return;
    syncRunStatus(status);
    if (!TERMINAL_RUN_STATUSES.has(status.status)) return;
    await tick();
    if (runExecutionId !== executionId) return;
    if (!await persistRunOutput()) await persistRunOutput();
  }

  async function reconcileTerminalRunUpdate(executionId: string, retry = true) {
    try {
      const status = await getCodeRunStatus(executionId);
      await syncAuthoritativeRunStatus(status, executionId);
    } catch (error) {
      console.warn('[CodeEmbedFullscreen] Failed to reconcile terminal Code Run status:', error);
      if (!retry || runExecutionId !== executionId) return;
      await new Promise((resolve) => setTimeout(resolve, RUN_STATUS_POLL_INTERVAL_MS));
      if (runExecutionId !== executionId) return;
      await reconcileTerminalRunUpdate(executionId, false);
    }
  }

  function beginTerminalRunReconciliation(executionId: string) {
    if (runStatusReconciliation?.executionId === executionId) return;
    const promise = reconcileTerminalRunUpdate(executionId);
    runStatusReconciliation = { executionId, promise };
    void promise.finally(() => {
      if (runStatusReconciliation?.executionId === executionId) runStatusReconciliation = null;
    });
  }

  function applyRunUpdate(update: Partial<CodeRunStatus>) {
    if (update.status) runStatus = update.status;
    if (update.status === 'cancelling') runCancelRequested = true;
    if (update.status && TERMINAL_RUN_STATUSES.has(update.status)) runCancelRequested = false;
    if (update.files) runFiles = update.files;
    if (update.artifacts) runArtifacts = sanitizeCodeRunArtifacts(update.artifacts, {
      includeDownloadUrl: true,
      includeNativeRenderPayload: true,
    });
    if (update.skipped_artifacts) runSkippedArtifacts = sanitizeCodeRunSkippedArtifacts(update.skipped_artifacts);
    if (update.error !== undefined) runError = update.error || null;
  }

  function appendRunEvent(event: CodeRunEvent) {
    runEvents = [...runEvents, event];
  }

  function openRunStream(executionId: string) {
    closeRunSocket();

    const socket = new WebSocket(getCodeRunStreamUrl(executionId));
    runSocket = socket;

    socket.onmessage = (event) => {
      const message = JSON.parse(event.data) as CodeRunStreamMessage;
      if (message.type === 'code_run_snapshot') {
        void syncAuthoritativeRunStatus(message.payload, executionId);
        return;
      }
      if (message.type === 'code_run_update') {
        applyRunUpdate(message.payload);
        if (message.payload.status && TERMINAL_RUN_STATUSES.has(message.payload.status)) {
          beginTerminalRunReconciliation(executionId);
        }
        return;
      }
      if (message.type === 'code_run_event') {
        appendRunEvent(message.payload);
      }
    };

    socket.onerror = () => {
      socket.close();
    };

    socket.onclose = () => {
      if (runSocket === socket) {
        runSocket = null;
      }
      if (runExecutionId === executionId && !TERMINAL_RUN_STATUSES.has(runStatus)) {
        pollRunStatus(executionId);
      }
    };
  }

  async function pollRunStatus(executionId: string) {
    try {
      const status = await getCodeRunStatus(executionId);
      await syncAuthoritativeRunStatus(status, executionId);
      if (!TERMINAL_RUN_STATUSES.has(status.status)) {
        runPollTimer = setTimeout(() => pollRunStatus(executionId), RUN_STATUS_POLL_INTERVAL_MS);
      }
    } catch (error) {
      runStatus = 'failed';
      runError = error instanceof Error ? error.message : 'Code run status unavailable';
      runEvents = [...runEvents, { kind: 'stderr', text: `${runError}\n`, timestamp: Date.now() / 1000 }];
    }
  }

  async function handleRun(candidatesOverride?: CodeRunFileCandidate[]) {
    if (!$authStore.isAuthenticated) {
      loginInterfaceOpen.set(true);
      return;
    }
    if (!chatId || !embedId || runActive || runStarting) return;
    runStarting = true;
    try {
    const candidates = candidatesOverride || selectedRunCandidates;
    const selectedEmbedIds = candidates
      .filter((candidate) => candidate.kind !== 'dependency')
      .map((candidate) => candidate.embedId);
    const selectedCodeFiles = candidates
      .filter((candidate): candidate is CodeRunFileCandidate & { clientFile: CodeRunClientFile } => candidate.kind === 'code' && !!candidate.clientFile)
      .map((candidate) => candidate.clientFile);
    const selectedDependencyInstalls = candidates
      .filter((candidate): candidate is CodeRunFileCandidate & { dependencyInstall: CodeRunDependencyInstall } => candidate.kind === 'dependency' && !!candidate.dependencyInstall)
      .map((candidate) => candidate.dependencyInstall);
    const previousReconciliation = runStatusReconciliation?.promise;
    if (previousReconciliation) await previousReconciliation;
    const previousPersistence = runOutputPersistence?.promise;
    if (previousPersistence) {
      try {
        await previousPersistence;
      } catch {
        // The completed run already surfaced its persistence failure.
      }
    }
    runExecutionId = null;
    closeRunSocket();
    const selectedAttachments = await selectedClientAttachments(candidates);
    clearRunPollTimer();
    previewActive = false;
    runSelectionOpen = false;
    runPanelOpen = true;
    runStatus = 'queued';
    runError = null;
    runCancelRequested = false;
    runEvents = [{ kind: 'status', text: 'Queued code run...\n', timestamp: Date.now() / 1000 }];
    runFiles = [];
    runArtifacts = [];
    runArtifactChildIds = [];
    loadedRunArtifactChildren = [];
    selectedRunArtifactChildId = null;
    runSkippedArtifacts = [];
      let started;
      try {
        started = await startCodeRun(chatId, embedId, selectedCodeFiles, selectedAttachments, selectedEmbedIds, selectedDependencyInstalls);
      } catch (error) {
        if (!(error instanceof CodeRunStartError) || error.code !== CLIENT_CONTENT_REQUIRED_CODE) {
          throw error;
        }
        runEvents = [
          ...runEvents,
          { kind: 'status', text: 'Recent server cache missed; resending decrypted code from this device...\n', timestamp: Date.now() / 1000 }
        ];
        started = await startCodeRun(chatId, embedId, selectedCodeFiles, selectedAttachments, selectedEmbedIds, selectedDependencyInstalls);
      }
      runExecutionId = started.execution_id;
      persistedRunExecutionId = null;
      runStatus = started.status as CodeRunStatus['status'];
      runFiles = started.files;
      runEvents = [
        { kind: 'status', text: `Queued code run for ${started.target_filename}. Pricing: ${started.credits_per_minute} credits per started minute.\n`, timestamp: Date.now() / 1000 }
      ];
      openRunStream(started.execution_id);
    } catch (error) {
      runStatus = 'failed';
      runError = error instanceof Error ? error.message : 'Code run failed to start';
      runEvents = [{ kind: 'stderr', text: `${runError}\n`, timestamp: Date.now() / 1000 }];
    } finally {
      runStarting = false;
    }
  }

  async function handleCancelRun() {
    if (!runExecutionId || !runActive || runCancelRequested) return;
    runCancelRequested = true;
    try {
      const result = await cancelCodeRun(runExecutionId);
      runStatus = result.status;
      runEvents = [
        ...runEvents,
        { kind: 'status', text: `${$text('app_skills.code.run.cancelling')}\n`, timestamp: Date.now() / 1000 }
      ];
    } catch (error) {
      runCancelRequested = false;
      runError = error instanceof Error ? error.message : 'Code run cancellation failed';
      runEvents = [...runEvents, { kind: 'stderr', text: `${runError}\n`, timestamp: Date.now() / 1000 }];
    }
  }

  $effect(() => {
    return () => {
      clearRunPollTimer();
      closeRunSocket();
    };
  });

  // Share is handled by UnifiedEmbedFullscreen's built-in share handler
  // which uses currentEmbedId, appId, and skillId to construct the embed
  // share context and properly opens the settings panel (including on mobile).
  
</script>

{#snippet codeHeaderCta()}
  {#if hasCodeHeaderCta}
    <div class="embed-header-cta-group">
      {#if projectFileLink && !projectLinkInHeader}
        <EmbedHeaderCtaButton label={$text('embeds.open_in_project')} onclick={openInProject} variant="secondary" testId="code-fullscreen-open-in-project" />
        <!-- ui-control-visibility: allow shared header CTA buttons expose their testId. -->
      {/if}
      {#if isRunnable && embedId}
        <!-- ui-control-visibility: allow shared header CTA buttons expose their testId. -->
        <EmbedHeaderCtaButton label={runCtaLabel} onclick={toggleRunOutput} testId="embed-run-button" />
      {/if}
      {#if isPreviewable}
        <!-- ui-control-visibility: allow shared header CTA buttons expose their testId. -->
        <EmbedHeaderCtaButton onclick={togglePreview /* ui-control-visibility: allow (testId below) */}
          label={isInteractiveHtml ? $text(previewActive ? 'app_skills.code.view_code' : 'app_skills.code.view_visual') : $text(previewActive ? 'app_skills.code.preview_hide' : 'app_skills.code.preview_show')}
          variant="secondary"
          testId="embed-preview-button"
        />
      {/if}
    </div>
  {/if}
{/snippet}

<!-- 
  Pass BasicInfosBar props to UnifiedEmbedFullscreen for consistent bottom bar
  Code embeds show: filename + line count/language info
-->
<UnifiedEmbedFullscreen
  appId="code"
  skillId="code"
  embedHeaderTitle={skillName}
  embedHeaderProvenance={remoteSourceProvenance || undefined}
  embedHeaderSubtitle={statusText || undefined}
  skillIconName={skillIconName}
  {onClose}
  onCopy={handleCopy}
  onDownload={handleDownload}
  {onImport}
  {isImporting}
  currentEmbedId={embedId}
  embedIds={runArtifactChildIds}
  childEmbedTransformer={transformArtifactChild}
  onChildrenLoaded={updateLoadedArtifactChildren}
  {hasPreviousEmbed}
  {hasNextEmbed}
  {onNavigatePrevious}
  {onNavigateNext}
  {navigateDirection}
  {showChatButton}
  {onShowChat}
  showPIIIncludeOriginal={canIncludeOriginalPII}
  onIncludeOriginalPII={includeOriginalPII}
  skipInitialScrollReset={!!highlightRange || isDiffEmbed}
  onEdit={canEdit ? toggleCodeEdit : undefined}
  embedHeaderCta={projectLinkInHeader && !hasCodeHeaderCta ? undefined : codeHeaderCta}
  onOpenInProject={projectLinkInHeader ? openInProject : undefined}
  openInProjectLabel={$text('embeds.open_in_project')}
  editActive={editing}
  editBusy={codeSaving}
  editTestId="code-edit-button"
>

  {#snippet content()}
    {#if editing && liveMode && embedId}
      <LiveHeaderStatus status={liveStatus} peers={livePeers} />
      <CodeLiveEditor itemId={embedId} {projectId} teamId={teamId ?? undefined} filename={language} self={liveSelf} bind:status={liveStatus} bind:peers={livePeers} onCancel={() => { editing = false; }} />
    {:else if editing}
      <CodeEditor
        bind:this={codeEditor}
        bind:saving={codeSaving}
        code={renderCodeContent}
        onSave={saveEdit}
        onCancel={() => { editing = false; }}
        error={editError}
        onReload={editConflict ? reloadAfterConflict : undefined}
      />
    {:else if renderCodeContent}
      <!-- Split-pane layout when preview or terminal output is active, full code otherwise -->
      <div
        class="code-fullscreen-container"
        class:output-pane-active={splitPaneActive}
        class:with-header-cta={hasCodeHeaderCta}
      >
        {#if hasPII}
          <!-- PII reveal toggle bar -->
          <div class="code-pii-bar">
            <button
              data-testid="embed-pii-toggle"
              data-pii-revealed={piiRevealed ? 'true' : 'false'}
              class="pii-toggle-btn"
              class:pii-toggle-active={piiRevealed}
              onclick={togglePII}
              aria-label={piiRevealed ? $text('embeds.pii_hide') : $text('embeds.pii_show')}
              title={piiRevealed ? $text('embeds.pii_hide') : $text('embeds.pii_show')}
            >
              {#if piiRevealed}
                <!-- Eye-off icon: click to hide -->
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                  <line x1="1" y1="1" x2="23" y2="23"/>
                </svg>
              {:else}
                <!-- Eye icon: click to reveal -->
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                  <circle cx="12" cy="12" r="3"/>
                </svg>
              {/if}
              <span class="pii-toggle-label">
                {piiRevealed ? $text('embeds.pii_hide') : $text('embeds.pii_show')}
              </span>
            </button>
          </div>
        {/if}

        <div
          class="code-split-wrapper"
          class:split-active={splitPaneActive}
          class:preview-split-active={outputPaneActive}
          class:code-run-pane-active={codeRunOverlayActive}
          class:visual-only={isInteractiveHtml && previewActive && !codeRunOverlayActive}
        >
          <div
            class="code-panel"
            class:code-panel-split={splitPaneActive}
            class:code-panel-preview-split={outputPaneActive}
            class:code-panel-code-run-split={codeRunOverlayActive}
            data-testid="code-source-panel"
          >
            {#if isDiffEmbed}
              <DiffFileView lines={diffViewLines} language={diffLanguage} scrollToChange={true} testId="code-fullscreen-diff" />
            {:else}
            <div class="code-lines-container" role="presentation" data-testid="code-fullscreen-code" bind:this={codeLinesContainer}>
              {#each highlightedLines as lineHtml, i}
                {@const lineNum = i + 1}
                {@const isHighlighted = highlightRange != null && lineNum >= highlightRange.start && lineNum <= highlightRange.end}
                <div
                  class="code-line"
                  class:code-line--highlighted={isHighlighted}
                  data-line={lineNum}
                >
                  <span class="code-line-gutter" aria-hidden="true">{lineNum}</span>
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                  <code class="code-line-text">{@html lineHtml}</code>
                </div>
              {/each}
            </div>
            {/if}
          </div>

          <!-- Preview panel keeps the existing side-by-side rendering behavior. -->
          {#if previewActive}
            <div class="preview-panel">
              {#if previewKind === 'svg'}<SvgEmbedImage code={renderCodeContent} title={renderFilename || displayLanguage} streaming={isStreamingEmbed} />{:else if isInteractiveHtml && isStreamingEmbed}<ProgressiveHtmlFrame code={renderCodeContent} title={renderFilename || displayLanguage} />{:else if isInteractiveHtml}<InteractiveHtmlFrame code={renderCodeContent} title={renderFilename || displayLanguage} interactive={true} />{:else}<CodePreviewPane code={renderCodeContent} {previewType} />{/if}
            </div>
          {/if}

          {#if codeRunOverlayActive}
            <div
              class="code-run-overlay-layer"
              data-testid="code-run-overlay-layer"
              role="presentation"
            >
              <section
                class="code-run-overlay"
                class:code-run-overlay-terminal={runPanelOpen}
                data-testid="code-run-overlay"
                aria-live={runPanelOpen ? 'polite' : undefined}
              >
                <button class="code-run-breadcrumb" data-testid="code-run-view-code" onclick={closeCodeRunOverlay}>
                  <span class="code-run-breadcrumb-chevron" aria-hidden="true"></span>
                  <span>{$text('app_skills.code.run.view_code')}</span>
                </button>

                {#if runSelectionOpen}
                  <section class="code-run-selection" data-testid="code-run-file-selection">
                    <div class="code-run-execute-summary">
                      <div class="code-run-execute-title">{$text('app_skills.code.run.upload_execute')}</div>
                      <div class="code-run-execute-cost">{$text('app_skills.code.run.cost_per_minute')}</div>
                      <button
                        class="code-run-continue"
                        data-testid="code-run-continue"
                        onclick={() => handleRun(selectedRunCandidates)}
                        disabled={runActive || selectedRunCandidates.length === 0}
                      >
                        <span class="code-run-continue-icon" aria-hidden="true"></span>
                        <span>{$text('app_skills.code.run.continue')}</span>
                      </button>
                    </div>

                    {#if runSelectionLoading}
                      <div class="code-run-selection-message">{$text('app_skills.code.run.loading_files')}</div>
                    {:else if runSelectionError}
                      <div class="code-run-selection-message code-run-selection-error">{runSelectionError}</div>
                    {/if}

                    <div class="code-run-selection-groups">
                      <div class="code-run-selection-group">
                        <SettingsSectionHeading title={$text('app_skills.code.run.files')} icon="code" />
                        <div class="code-run-file-list">
                          {#each runCandidates.filter((candidate) => candidate.kind !== 'dependency') as candidate}
                            <button
                              class="code-run-file-option"
                              class:required={candidate.required}
                              data-testid={candidate.required ? 'code-run-required-file-toggle' : 'code-run-optional-file-toggle'}
                              type="button"
                              role="switch"
                              aria-checked={candidate.selected || candidate.required}
                              aria-disabled={candidate.required}
                              disabled={candidate.required}
                              onclick={() => toggleRunCandidate(candidate.id)}
                            >
                              <span class="code-run-file-icon subsetting_icon code" aria-hidden="true"></span>
                              <span class="code-run-file-title">{candidate.title}</span>
                              <span class="code-run-row-spacer"></span>
                              <span class="code-run-row-toggle" aria-hidden="true">
                                <Toggle checked={candidate.selected || candidate.required} disabled={candidate.required} ariaLabel={candidate.title} presentationOnly />
                              </span>
                            </button>
                          {/each}
                        </div>
                      </div>

                      <div class="code-run-selection-group">
                        <SettingsSectionHeading title={$text('app_skills.code.run.packages')} icon="download" />
                        <div class="code-run-file-list">
                          {#each runCandidates.filter((candidate) => candidate.kind === 'dependency') as candidate}
                            <button
                              class="code-run-file-option"
                              data-testid="code-run-optional-file-toggle"
                              type="button"
                              role="switch"
                              aria-checked={candidate.selected}
                              aria-disabled="false"
                              onclick={() => toggleRunCandidate(candidate.id)}
                            >
                              <span class="code-run-file-icon subsetting_icon download" aria-hidden="true"></span>
                              <span class="code-run-file-meta">
                                <span class="code-run-file-title">{candidate.title}</span>
                                {#if candidate.kind === 'dependency' && candidate.dependencyVersionOptions?.length && candidate.selectedVersion}
                                  <span class="code-run-dependency-version-row">
                                    <span>{$text('app_skills.code.run.version')}</span>
                                    <select
                                      aria-label={`${candidate.title} · ${$text('app_skills.code.run.version')}`}
                                      value={candidate.selectedVersion}
                                      onclick={(event) => event.stopPropagation()}
                                      onchange={(event) => updateDependencyVersion(candidate.id, (event.currentTarget as HTMLSelectElement).value)}
                                    >
                                      {#if candidate.dependencyInstall?.ecosystem === 'python'}
                                        <option value={AUTOMATIC_DEPENDENCY_VERSION}>{$text('app_skills.code.run.automatic_compatible')}</option>
                                      {/if}
                                      {#each candidate.dependencyVersionOptions as option}
                                        {@const released = formatDependencyReleaseDate(option.released_at)}
                                        <option value={option.version}>{option.version}{released ? ` · ${released}` : ''}</option>
                                      {/each}
                                    </select>
                                  </span>
                                {/if}
                              </span>
                              <span class="code-run-row-spacer"></span>
                              <span class="code-run-row-toggle" aria-hidden="true">
                                <Toggle checked={candidate.selected} ariaLabel={candidate.title} presentationOnly />
                              </span>
                            </button>
                          {:else}
                            <div class="code-run-selection-message">{$text('app_skills.code.run.no_packages')}</div>
                          {/each}
                        </div>
                      </div>
                    </div>

                    {#if selectableRunCandidates.length > 0}
                      <div class="code-run-selection-footer">
                        <button class="code-run-selection-link" type="button" onclick={toggleAllOptionalCandidates}>
                          {allOptionalCandidatesSelected ? $text('app_skills.code.run.unselect_all') : $text('app_skills.code.run.select_all')}
                        </button>
                      </div>
                    {/if}
                  </section>
                {:else if runPanelOpen}
                  <section class="code-run-terminal" data-testid="code-run-terminal" aria-live="polite">
                    <pre class="code-run-output" data-testid="code-run-output">{#each runDisplayEvents as event}<span class={`code-run-line code-run-${event.kind}`}>{event.text}</span>{/each}</pre>
                    {#if runArtifacts.length > 0 || runSkippedArtifacts.length > 0}
                      <div class="code-run-artifacts" data-testid="code-run-artifacts">
                        {#if runArtifacts.length > 0}
                          <div class="code-run-artifact-group">
                            <h3 class="code-run-artifact-heading">{$text('app_skills.code.run.artifacts')}</h3>
                            {#each orderedRunArtifacts as artifact}
                              <article class="code-run-artifact-card" data-testid="code-run-artifact">
                                <div class="code-run-artifact-main">
                                  <span class="code-run-artifact-path">{artifactTitle(artifact)}</span>
                                  {#if artifactMeta(artifact)}
                                    <span class="code-run-artifact-meta">{artifactMeta(artifact)}</span>
                                  {/if}
                                </div>
                                {#if embedId && runArtifactChildIds.includes(codeRunArtifactChildId(embedId, artifactTitle(artifact)))}
                                  <button
                                    class="code-run-artifact-open"
                                    data-testid="code-run-artifact-child-open"
                                    type="button"
                                    aria-label={`Open ${artifactTitle(artifact)}`}
                                    onclick={() => void openArtifactChild(artifact)}
                                  >
                                    <span class="icon fullscreen" aria-hidden="true"></span>
                                  </button>
                                {/if}
                                {#if isCodeRunArtifactDownloadAvailable(artifact)}
                                  <a
                                    class="code-run-artifact-download"
                                    data-testid="code-run-artifact-download"
                                    href={artifact.download_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    download
                                  >{$text('app_skills.code.run.download_artifact')}</a>
                                {:else}
                                  <span class="code-run-artifact-download unavailable" data-testid="code-run-artifact-download-unavailable">
                                    {$text('app_skills.code.run.download_unavailable')}
                                  </span>
                                {/if}
                                {#if artifact.versions?.length}
                                  <details class="code-run-artifact-history" data-testid="code-run-artifact-history">
                                    <summary>{$text('app_skills.code.run.previous_versions')}</summary>
                                    <div class="code-run-artifact-version-list">
                                      {#each artifact.versions as version}
                                        <div class="code-run-artifact-version">
                                          <span>{version.normalized_path || version.path}</span>
                                          {#if artifactVersionMeta(version)}
                                            <span>{artifactVersionMeta(version)}</span>
                                          {/if}
                                        </div>
                                      {/each}
                                    </div>
                                  </details>
                                {/if}
                              </article>
                            {/each}
                          </div>
                        {/if}
                        {#if runSkippedArtifacts.length > 0}
                          <div class="code-run-artifact-group" data-testid="code-run-skipped-artifacts">
                            <h3 class="code-run-artifact-heading">{$text('app_skills.code.run.skipped_artifacts')}</h3>
                            {#each runSkippedArtifacts as skipped}
                              <div class="code-run-skipped-artifact">
                                <span>{skipped.path}</span>
                                <span>{skipped.reason}</span>
                              </div>
                            {/each}
                          </div>
                        {/if}
                      </div>
                    {/if}
                    <div class="code-run-terminal-divider"></div>
                    <div class="code-run-terminal-actions" data-testid="code-run-terminal-actions">
                      {#if runActive}
                        <button
                          class="code-run-terminal-action"
                          type="button"
                          aria-label={runCancelRequested ? $text('app_skills.code.run.cancelling_button') : $text('app_skills.code.run.stop')}
                          onclick={handleCancelRun}
                          disabled={!runActive || runCancelRequested}
                        >
                          &gt; {runCancelRequested ? $text('app_skills.code.run.cancelling_button') : $text('app_skills.code.run.stop')}
                        </button>
                      {/if}
                      <button
                        class="code-run-terminal-action"
                        data-testid="code-run-action-ask-followup"
                        type="button"
                        aria-label={$text('app_skills.code.run.ask_followup')}
                        onclick={handleAskRunOutputFollowup}
                        disabled={!hasProgramRunOutput}
                      >
                        &gt; {$text('app_skills.code.run.ask_followup')}
                      </button>
                      <button
                        class="code-run-terminal-action"
                        data-testid="code-run-action-copy-output"
                        type="button"
                        aria-label={$text('app_skills.code.run.copy_output')}
                        onclick={handleCopyRunOutput}
                        disabled={!hasProgramRunOutput}
                      >
                        &gt; {$text('app_skills.code.run.copy_output')}
                      </button>
                      <button
                        class="code-run-terminal-action"
                        data-testid="code-run-action-run-again"
                        type="button"
                        aria-label={$text('app_skills.code.run.again')}
                        onclick={() => handleRun()}
                        disabled={runActive}
                      >
                        &gt; {$text('app_skills.code.run.again')}
                      </button>
                    </div>
                  </section>
                {/if}
              </section>
            </div>
          {/if}
        </div>
      </div>
    {:else}
      <!-- Empty state -->
      <div class="empty-state">
        <p>No code content available.</p>
      </div>
    {/if}

    <!-- Version timeline (shown when embed has been edited via diff) -->
    {#if embedId && versionNumber > 1}
      <EmbedVersionTimeline
        {embedId}
        {chatId}
        {projectId}
        {teamId}
        currentVersion={versionNumber}
        currentContent={latestCodeContent}
        buildRestoredContent={(content, newVersion) => ({ ...dc, code: content, version_number: newVersion })}
        onVersionSelect={(version, content) => {
          includedOriginalCodeContent = content;
          console.log('[CodeEmbedFullscreen] Version selected:', version);
        }}
      />
    {/if}
  {/snippet}
</UnifiedEmbedFullscreen>

{#if selectedRunArtifactChild}
  {@const registryKey = artifactChildRegistryKey(selectedRunArtifactChild)}
  <ChildEmbedOverlay>
    {#if registryKey && hasFullscreenComponent(registryKey)}
      {#await loadFullscreenComponent(registryKey)}
        <div class="code-run-child-loading" aria-busy="true"></div>
      {:then ArtifactFullscreen}
        {#if ArtifactFullscreen}
          <ArtifactFullscreen
            data={{ decodedContent: selectedRunArtifactChild.content }}
            embedId={selectedRunArtifactChild.embed_id}
            onClose={closeArtifactChild}
            hasPreviousEmbed={selectedRunArtifactChildIndex > 0}
            hasNextEmbed={selectedRunArtifactChildIndex >= 0 && selectedRunArtifactChildIndex < runArtifactChildIds.length - 1}
            onNavigatePrevious={() => navigateArtifactChild(-1)}
            onNavigateNext={() => navigateArtifactChild(1)}
          />
        {/if}
      {/await}
    {/if}
  </ChildEmbedOverlay>
{/if}

<E2bConsentRunHost />

<style>
  /* Code fullscreen container */
  .code-fullscreen-container {
    width: calc(100% - 10px);
    background-color: var(--color-grey-10);
    margin-top: 15px;
    padding-bottom: var(--spacing-8);
    margin-left: var(--spacing-5);
    margin-right: var(--spacing-5);
  }

  .code-fullscreen-container.with-header-cta {
    margin-top: 42px;
  }

  /* When preview or terminal output is active, container fills available height.
     Uses flex: 1 instead of height: calc() because the parent .content-area
     is itself a flex child (flex: 1) — percentage heights don't resolve
     against flex-sized parents. */
  .code-fullscreen-container.output-pane-active {
    display: flex;
    flex-direction: column;
    height: calc(100vh - 358px);
    min-height: 0;
    overflow: hidden;
    padding-bottom: 0;
  }

  /* ── Split wrapper — holds code panel + output panel side by side ── */
  .code-split-wrapper {
    width: 100%;
    flex: 1;
    min-height: 0;
  }

  .code-split-wrapper.split-active {
    display: flex;
    gap: 1px;
    background-color: var(--color-grey-20);
    overflow: hidden;
  }

  /* Desktop: 30/70 horizontal split — code narrow, preview wide */
  .code-panel {
    width: 100%;
    overflow: auto;
  }

  .code-panel.code-panel-split {
    min-width: 0;
    overflow: auto;
    background-color: var(--color-grey-10);
  }

  .code-panel.code-panel-preview-split {
    width: 30%;
    flex: 0 0 30%;
  }

  .code-panel.code-panel-code-run-split {
    display: none;
  }

  .code-split-wrapper.visual-only .code-panel { display: none; }
  .code-split-wrapper.visual-only .preview-panel { width: 100%; flex: 1 1 100%; }

  .preview-panel {
    width: 70%;
    flex: 0 0 70%;
    overflow: hidden;
    background-color: var(--color-grey-10);
    /* position: relative so child can use absolute positioning to fill the panel
       without expanding it to the iframe's content height */
    position: relative;
  }

  .code-run-overlay-layer {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: stretch;
    justify-content: center;
    padding: var(--spacing-8) var(--spacing-8) var(--spacing-10);
    overflow: hidden;
  }

  .code-run-overlay {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    box-sizing: border-box;
    border-radius: 2rem;
    background: var(--color-grey-0);
    color: var(--color-grey-100);
    box-shadow: 0 8px 10px rgba(0, 0, 0, 0.22), 0 24px 44px rgba(0, 0, 0, 0.28);
    padding: var(--spacing-6) var(--spacing-8) var(--spacing-8);
  }

  .code-run-overlay-terminal {
    background: var(--color-grey-0);
    color: var(--color-grey-100);
  }

  .code-run-breadcrumb {
    display: inline-flex;
    flex: 0 0 auto;
    align-self: flex-start;
    align-items: center;
    gap: var(--spacing-3);
    min-width: 0;
    height: auto;
    margin: 0 0 var(--spacing-8);
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    filter: none;
    color: var(--color-grey-70);
    font-family: 'Lexend Deca Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: var(--font-size-small);
    font-weight: 700;
  }

  .code-run-breadcrumb:hover,
  .code-run-breadcrumb:focus-visible {
    background: transparent;
    color: var(--color-grey-100);
    scale: 1;
  }

  .code-run-breadcrumb-chevron {
    width: 1rem;
    height: 1rem;
    border-left: 0.2rem solid currentColor;
    border-bottom: 0.2rem solid currentColor;
    transform: rotate(45deg);
  }

  .code-run-selection {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-8);
    min-height: 0;
    overflow: auto;
  }

  .code-run-execute-summary {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--spacing-2);
    text-align: center;
  }

  .code-run-execute-title {
    color: var(--color-grey-100);
    font-size: var(--font-size-p);
    font-weight: 800;
  }

  .code-run-execute-cost {
    color: var(--color-grey-70);
    font-size: var(--font-size-small);
    font-weight: 700;
  }

  .code-run-continue {
    gap: var(--spacing-5);
    margin: var(--spacing-4) 0 0;
    min-width: 18rem;
    color: var(--color-font-button);
    font-weight: 800;
  }

  .code-run-continue-icon {
    width: 1.4rem;
    height: 1.4rem;
    flex: 0 0 auto;
    background: currentColor;
    mask: url('/icons/play.svg') center / contain no-repeat;
    -webkit-mask: url('/icons/play.svg') center / contain no-repeat;
  }

  .code-run-selection-groups {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-8);
  }

  .code-run-selection-group :global(.settings-section-heading) {
    padding: 0;
    margin: 0 0 var(--spacing-4);
  }

  .code-run-selection-group :global(.heading-text) {
    color: var(--color-grey-100);
  }

  .code-run-file-list {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-4);
  }

  .code-run-file-option {
    display: flex;
    align-items: center;
    width: 100%;
    min-width: 0;
    height: auto;
    min-height: 3.5rem;
    margin: 0;
    padding: var(--spacing-2) 0;
    border: 0;
    border-radius: var(--radius-3);
    background: transparent;
    box-shadow: none;
    filter: none;
    color: var(--color-grey-100);
    text-align: left;
  }

  .code-run-file-option:hover,
  .code-run-file-option:focus-visible {
    background: rgba(255, 255, 255, 0.08);
    scale: 1;
  }

  .code-run-file-option:disabled {
    opacity: 1;
    cursor: default;
  }

  .code-run-file-icon {
    width: 2.75rem;
    height: 2.75rem;
    min-width: 2.75rem;
    margin-right: var(--spacing-6);
  }

  .code-run-file-meta {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
    min-width: 0;
  }

  .code-run-file-title {
    min-width: 0;
    overflow: hidden;
    color: #9eb2ff;
    font-family: 'Lexend Deca Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: var(--font-size-p);
    font-weight: 800;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .code-run-row-spacer {
    flex: 1 1 auto;
    min-width: var(--spacing-4);
  }

  .code-run-row-toggle {
    display: inline-flex;
    pointer-events: none;
  }

  .code-run-dependency-version-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    color: var(--color-grey-70);
    font-size: var(--font-size-xxs);
  }

  .code-run-dependency-version-row select {
    max-width: 240px;
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-1);
    background: var(--color-grey-10);
    color: var(--color-font-primary);
    padding: var(--spacing-1) var(--spacing-2);
    font: inherit;
  }

  .code-run-selection-message {
    color: var(--color-grey-70);
    font-size: var(--font-size-small);
  }

  .code-run-selection-error {
    color: var(--color-error, #dc2626);
  }

  .code-run-selection-footer {
    display: flex;
    justify-content: center;
  }

  .code-run-selection-link {
    height: auto;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    filter: none;
    color: var(--color-grey-70);
    font-size: var(--font-size-small);
    font-weight: 700;
  }

  .code-run-selection-link:hover,
  .code-run-selection-link:focus-visible {
    background: transparent;
    color: var(--color-grey-100);
    scale: 1;
  }

  .code-run-terminal {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    height: auto;
    min-height: 0;
  }

  .code-run-output {
    flex: 1;
    margin: 0;
    padding: var(--spacing-4) 0 var(--spacing-8);
    min-height: 0;
    overflow: auto;
    white-space: pre-wrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.95rem;
    font-weight: 700;
    line-height: 1.55;
    background: transparent;
    color: var(--color-grey-100);
  }

  .code-run-artifacts {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-4);
    flex: 0 0 auto;
    max-height: 14rem;
    margin: 0 0 var(--spacing-5);
    padding: var(--spacing-4);
    overflow: auto;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 1rem;
    background: rgba(255, 255, 255, 0.04);
  }

  .code-run-artifact-group {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
  }

  .code-run-artifact-heading {
    margin: 0;
    color: var(--color-grey-100);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.8rem;
    font-weight: 900;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .code-run-artifact-card,
  .code-run-skipped-artifact {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--spacing-3);
    align-items: center;
    padding: var(--spacing-3);
    border-radius: 0.75rem;
    background: rgba(0, 0, 0, 0.18);
  }

  .code-run-artifact-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 0.15rem;
  }

  .code-run-artifact-open {
    display: inline-grid;
    width: 2.25rem;
    height: 2.25rem;
    flex: 0 0 auto;
    place-items: center;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: var(--radius-full);
    background: var(--color-grey-20);
    color: var(--color-font-primary);
  }

  .code-run-artifact-open .icon {
    width: 1rem;
    height: 1rem;
  }

  .code-run-child-loading {
    width: 100%;
    height: 100%;
    background: var(--color-grey-0);
  }

  .code-run-artifact-path,
  .code-run-skipped-artifact span:first-child {
    overflow: hidden;
    color: var(--color-grey-100);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.9rem;
    font-weight: 800;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .code-run-artifact-meta,
  .code-run-skipped-artifact span:last-child,
  .code-run-artifact-version {
    color: var(--color-grey-70);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.78rem;
    font-weight: 700;
  }

  .code-run-artifact-download {
    color: #7dd3fc;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.82rem;
    font-weight: 900;
    text-decoration: none;
  }

  .code-run-artifact-download:hover,
  .code-run-artifact-download:focus-visible {
    color: var(--color-grey-100);
    text-decoration: underline;
  }

  .code-run-artifact-download.unavailable {
    color: #707070;
  }

  .code-run-artifact-history {
    grid-column: 1 / -1;
    color: var(--color-grey-70);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.78rem;
    font-weight: 800;
  }

  .code-run-artifact-history summary {
    cursor: pointer;
  }

  .code-run-artifact-version-list {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
    margin-top: var(--spacing-2);
  }

  .code-run-artifact-version {
    display: flex;
    justify-content: space-between;
    gap: var(--spacing-3);
  }

  .code-run-terminal-divider {
    height: 1px;
    margin: 0 0 var(--spacing-5);
    background: #8d8d8d;
  }

  .code-run-terminal-actions {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--spacing-2);
  }

  .code-run-terminal-action {
    height: auto;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    filter: none;
    color: var(--color-grey-70);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.95rem;
    font-weight: 800;
    line-height: 1.2;
  }

  .code-run-terminal-action:hover,
  .code-run-terminal-action:focus-visible,
  .code-run-terminal-action:active {
    background: transparent;
    color: var(--color-grey-100);
    scale: 1;
  }

  .code-run-terminal-action:disabled {
    color: #707070;
    opacity: 1;
    cursor: not-allowed;
  }

  .code-run-line {
    display: inline;
  }

  .code-run-status {
    color: #7dd3fc;
  }

  .code-run-stderr {
    color: #fca5a5;
  }

  @container fullscreen (min-width: 1400px) {
    .code-split-wrapper.code-run-pane-active {
      gap: var(--spacing-8);
      background-color: transparent;
    }

    .code-panel.code-panel-code-run-split {
      display: block;
      width: 50%;
      flex: 1 1 50%;
    }

    .code-run-pane-active .code-run-overlay-layer {
      flex: 1 1 50%;
      padding: 0 var(--spacing-8) var(--spacing-8) 0;
    }
  }

  /* Mobile: preview only — hide code panel, show full-width preview.
     The user can toggle the preview button off to see code again. */
  @media (max-width: 768px) {
    .code-panel.code-panel-split {
      display: none;
    }

    .preview-panel {
      width: 100%;
      flex: 1 1 auto;
      min-height: 0;
    }

    .code-run-overlay-layer {
      align-items: flex-start;
      padding: var(--spacing-6) var(--spacing-3) var(--spacing-8);
    }

    .code-run-overlay {
      width: 100%;
      max-height: min(32rem, calc(100vh - 16rem));
      border-radius: 1.75rem;
      padding: var(--spacing-5) var(--spacing-5) var(--spacing-6);
    }

    .code-run-terminal {
      flex: 1 1 0;
      overflow: hidden;
    }

    .code-run-output {
      flex: 1 1 0;
      min-height: 0;
    }

    .code-run-artifact-card,
    .code-run-skipped-artifact {
      grid-template-columns: 1fr;
    }

    .code-run-artifact-version {
      flex-direction: column;
      gap: 0.15rem;
    }

    .code-run-continue {
      min-width: min(16rem, 100%);
    }

    .code-run-file-title {
      font-size: var(--font-size-small);
    }
  }

  /* PII toggle bar — shown above the code when PII mappings exist */
  .code-pii-bar {
    display: flex;
    align-items: center;
    padding: 6px 0 8px;
  }

  .pii-toggle-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-3);
    padding: 5px 12px;
    border-radius: var(--radius-2);
    border: none;
    background: var(--color-grey-25);
    color: var(--color-font-secondary);
    cursor: pointer;
    font-size: var(--font-size-xxs);
    font-weight: 500;
    transition: background-color var(--duration-fast), color var(--duration-fast);
  }

  .pii-toggle-btn:hover {
    background: var(--color-grey-30);
    color: var(--color-font-primary);
  }

  .pii-toggle-btn.pii-toggle-active {
    background: var(--color-warning-subtle, rgba(255, 165, 0, 0.15));
    color: var(--color-warning, #e07b00);
  }

  .pii-toggle-btn.pii-toggle-active:hover {
    background: var(--color-warning-subtle-hover, rgba(255, 165, 0, 0.25));
  }

  .pii-toggle-label {
    font-size: var(--font-size-xxs);
  }

  /* Per-line container — vertical stack of .code-line rows.
     overflow-x on the container allows horizontal scrolling for long lines
     while keeping line highlighting at the full container width. */
  .code-lines-container {
    width: 100%;
    overflow-x: auto;
    font-size: var(--font-size-small);
    line-height: 1.6;
    font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', 'Consolas', monospace;
    -webkit-text-size-adjust: 100%;
    text-size-adjust: 100%;
  }

  /* Each line row: gutter number on the left, code text on the right. */
  .code-line {
    display: flex;
    align-items: baseline;
    min-width: max-content; /* prevents line from wrapping when container scrolls */
    position: relative;
    -webkit-text-size-adjust: 100%;
    text-size-adjust: 100%;
  }

  /* GitHub-style line highlight — full-width yellow background bar.
     Applied to every line inside the requested range. */
  .code-line--highlighted {
    background-color: rgba(255, 200, 50, 0.18);
    border-left: 2px solid rgba(255, 200, 50, 0.7);
  }

  /* Gutter: right-aligned line numbers, not selectable. */
  .code-line-gutter {
    flex: 0 0 auto;
    min-width: 40px;
    padding-right: var(--spacing-6);
    text-align: right;
    color: var(--color-font-tertiary);
    user-select: none;
    -webkit-user-select: none;
    font-size: inherit;
    line-height: inherit;
    font-family: inherit;
  }

  /* Code text: allows text selection, no wrapping (container scrolls instead). */
  .code-line-text {
    flex: 1 1 auto;
    display: block;
    white-space: pre;
    color: var(--color-font-primary);
    background: transparent;
    padding: 0;
    margin: 0;
    font-size: inherit;
    line-height: inherit;
    font-family: inherit;
    user-select: text;
    -webkit-user-select: text;
    -webkit-text-size-adjust: 100%;
    text-size-adjust: 100%;
  }

  .code-line-text :global(span) {
    font-family: inherit;
    font-size: inherit;
    line-height: inherit;
  }

  /* Syntax highlighting colors — delegated to highlight.js github-dark theme spans */
  .code-line-text :global(.keyword) {
    color: var(--color-syntax-keyword, #c678dd);
  }

  .code-line-text :global(.string) {
    color: var(--color-syntax-string, #98c379);
  }

  .code-line-text :global(.comment) {
    color: var(--color-syntax-comment, #5c6370);
  }

  .code-line-text :global(.function) {
    color: var(--color-syntax-function, #61afef);
  }

  .code-line-text :global(.number) {
    color: var(--color-syntax-number, #d19a66);
  }
  
  /* Empty state */
  .empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 200px;
    color: var(--color-font-secondary);
  }
</style>
