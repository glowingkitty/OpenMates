<!--
  frontend/packages/ui/src/components/embeds/docs/DocsEmbedFullscreen.svelte

  Fullscreen view for Document embeds.
  Uses UnifiedEmbedFullscreen as base and provides document-specific content.

  Architecture: See docs/contributing/guides/add-embed-type.md for the unified embed pattern.

  Designed to look like reading a document in Microsoft Word / Google Docs:
  - Dark grey background canvas (the area around and between pages)
  - White A4-sized pages centered with shadow (like printed pages)
  - Content flows naturally; grey gaps appear between pages
  - Floating zoom controls at the bottom (−, %, +) with pinch-to-zoom
  - Filename shown in header (e.g., "Report.docx")
  - Copy (plain text), Download (as .docx), Share actions

  Page rendering approach:
  We render content once in a fixed-width container matching A4 dimensions.
  After measuring, we insert invisible "spacer" elements into the DOM at
  page-break Y positions. Each spacer pushes subsequent content past the
  grey gap area. The background gradient draws the page/gap pattern, and
  the spacers keep text aligned to page content areas.

  Mobile rendering:
  Instead of breaking the A4 layout on narrow screens, we keep the exact
  same page structure and auto-calculate a zoom level that fits the
  container width. This ensures the document always looks like an actual
  A4 page, regardless of viewport size. Pinch-to-zoom is supported.
-->

<script lang="ts">
  import { contentZoomSurface } from '../../../actions/contentZoomSurface';
  import { onDestroy, onMount, untrack } from 'svelte';
  import UnifiedEmbedFullscreen from '../UnifiedEmbedFullscreen.svelte';
  import { text } from '@repo/ui';
  import { notificationStore } from '../../../stores/notificationStore';
  import {
    sanitizeDocumentHtml,
    docxModelToHtml,
    stripHtmlTags,
    countDocWords,
    extractDocumentTitle,
    extractDocumentFilename,
    generateFilenameFromTitle
  } from './docsEmbedContent';
  import { displayPIIEmbedText, embedTextHasPIIDisplay } from '../../../services/piiEmbedDisplay';
  import { restorePIIInText, replacePIIOriginalsWithPlaceholders } from '../../enter_message/services/piiDetectionService';
  import { includeOriginalPIIInDraftEmbed, loadEmbedPIIMappings } from '../../enter_message/services/codeEmbedService';
  import { piiVisibilityStore } from '../../../stores/piiVisibilityStore';
  import type { PIIMapping } from '../../../types/chat';
  import type { EmbedFullscreenRawData } from '../../../types/embedFullscreen';
  import { copyToClipboard } from '../../../utils/clipboardUtils';
  import { hydrateEmbedLinks, hydrateWikiLinks, replaceEmbedRefsWithUrls } from '../../../utils/embedLinkUtils';
  import EmbedVersionTimeline from '../shared/EmbedVersionTimeline.svelte';
  import DocsEditor from './DocsEditor.svelte';
  import DocsLiveEditor from './DocsLiveEditor.svelte';
  import { isLiveCollaborationEnabled } from '../../../config/liveCollaborationFlag';
  import { userProfile } from '../../../stores/userProfile';
  import LiveHeaderStatus from '../shared/LiveHeaderStatus.svelte';
  import type { LivePeer, LiveStatus } from '../../../services/live/liveItemTypes';
  import { buildEditedContent } from './docsEditorHtml';
  import { liveItemClient } from '../../../services/live/liveItemClient';
  import { EMBED_EDITS_ENABLED } from '../../../services/rustCore/embeds/embedEditSession';
  import { chatTeamOf, contentEditScope, saveContentEdit } from '../../../services/rustCore/embeds/embedContentEdit';
  import type { EmbedEditScope } from '../../../services/rustCore/embeds/embedEditProtocol';
  import EmbedZoomControls from '../shared/EmbedZoomControls.svelte';
  import { fetchAndDecryptDocArtifact } from './docsArtifactCrypto';
  import { docsDownloadFilename, fetchDocxDownloadArtifact, prepareDocsDownload, prepareDocsPdfDownload, triggerDocsDownload } from './docsDownload';

  /**
   * Props for document embed fullscreen
   */
  interface Props {
    /** Standardized raw embed data (decodedContent, attrs, embedData) */
    data: EmbedFullscreenRawData;
    /** Close handler */
    onClose: () => void;
    /** Optional: Embed ID for sharing */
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
     * in the document content are replaced with the originals for display.
     */
    piiMappings?: PIIMapping[];
    /**
     * Whether PII originals are currently visible. Derived from the shared
     * piiVisibilityStore by the parent; toggling goes back through the store
     * via togglePII() so chat header and embed fullscreen stay in sync.
     */
    piiRevealed?: boolean;
    /** Current chat ID — required for piiVisibilityStore.toggle(chatId). See OPE-400. */
    chatId?: string;
    projectId?: string;
    teamId?: string | null;
  }

  let {
    data,
    onClose,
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
    teamId
  }: Props = $props();

  // ── Extract fields from data.decodedContent (with attrs fallback) ───────────

  /** Content object saved from the editor; shown until the embed data itself catches up. */
  let savedContent = $state<Record<string, unknown> | null>(null);
  let dc = $derived(savedContent ?? data.decodedContent);
  let attrs = $derived(data.attrs);
  let includedOriginalHtmlContent = $state<string | null>(null);
  let latestHtmlContent = $derived(
      typeof dc.html === 'string' && dc.html.trim() ? dc.html
      : typeof attrs?.code === 'string' && attrs.code.trim() ? attrs.code as string
      : docxModelToHtml(dc.docx_model)
    );
  let htmlContent = $derived(
      includedOriginalHtmlContent !== null ? includedOriginalHtmlContent
      : latestHtmlContent
    );
  let title = $derived(
      typeof dc.title === 'string' ? dc.title
      : typeof attrs?.title === 'string' ? attrs.title as string
      : undefined
    );
  let filename = $derived(
      typeof dc.filename === 'string' ? dc.filename
      : typeof attrs?.filename === 'string' ? attrs.filename as string
      : undefined
    );
  let wordCount = $derived(
      typeof dc.word_count === 'number' ? dc.word_count
      : typeof attrs?.wordCount === 'number' ? attrs.wordCount as number
      : 0
    );
  let screenshotS3Keys = $derived(
      dc.screenshot_s3_keys && typeof dc.screenshot_s3_keys === 'object'
        ? dc.screenshot_s3_keys as Record<string, string>
        : undefined
    );
  let pdfS3Key = $derived(typeof dc.pdf_s3_key === 'string' && dc.pdf_s3_key ? dc.pdf_s3_key : undefined);
  let docxS3Key = $derived(typeof dc.docx_s3_key === 'string' ? dc.docx_s3_key : undefined);
  let aesKey = $derived(typeof dc.aes_key === 'string' ? dc.aes_key : undefined);
  let highlightQuoteText = $derived(data.highlightQuoteText ?? null);
  let previewPageUrls = $derived(
      dc.preview_page_urls && typeof dc.preview_page_urls === 'object'
        ? dc.preview_page_urls as Record<string, string>
        : undefined
    );
  let versionNumber = $derived(
      typeof dc.version_number === 'number' ? dc.version_number
      : data.embedData?.version_number ?? 1
    );

  // Single source of truth: piiRevealed flows down from piiVisibilityStore
  // via the parent (ActiveChat); togglePII() writes back to the same store.
  /** Whether there are any PII mappings to apply (controls button visibility) */
  let embedPIIMappings = $state<PIIMapping[]>([]);
  let originalPIIIncluded = $state(false);
  let allPIIMappings = $derived([...piiMappings, ...embedPIIMappings]);
  let hasPII = $derived(allPIIMappings.length > 0);
  let isDraftEmbed = $derived(!data.embedData?.encrypted_content && !data.embedData?.hashed_message_id);

  // ── Manual editing (saved as the next version through the client core) ─────
  let editing = $state(false);
  // Live collaboration (flag live_collaboration): the core saves every change, so there is no Save step.
  const liveMode = isLiveCollaborationEnabled();
  let liveStatus = $state<LiveStatus>('saving');
  let livePeers = $state<LivePeer[]>([]);
  let liveSelf = $derived({ display_name: $userProfile.username || 'You', color: '#6364FF' });
  let docsSaving = $state(false);
  let docsEditor = $state<ReturnType<typeof DocsEditor> | undefined>(undefined);
  let editScope = $state<EmbedEditScope | null>(null);
  let canEdit = $derived(
    // Editable where it is saved: as a Project file opened from its Project (stored at
    // creation, so editable at once), or in its own chat once the message is sent.
    // Live mode edits through the server-checked live session, so Team Project files are editable too.
    EMBED_EDITS_ENABLED && !!embedId && (liveMode && !!projectId || !!editScope && (editScope.kind === 'project' || !isDraftEmbed))
      && !hasPII && includedOriginalHtmlContent === null
  );

  let openedInEditMode = false;
  $effect(() => {
    if (!data.openInEditMode || !canEdit || openedInEditMode) return;
    openedInEditMode = true;
    editing = true;
  });

  /** The header Edit button: opens the editor; while editing it is the check mark that saves and closes it. */
  function toggleDocsEdit(): void {
    // A save closes the editor before its saving flag is reset, so start each edit clean.
    if (liveMode) { editing = !editing; return; }
    if (!editing) { docsSaving = false; editing = true; return; }
    void docsEditor?.save();
  }

  $effect(() => {
    if (!EMBED_EDITS_ENABLED || !embedId) { editScope = null; return; }
    let cancelled = false;
    (async () => {
      const scope = contentEditScope({
        chatId, chatTeamId: projectId ? null : (teamId ?? await chatTeamOf(chatId)), projectId, projectTeamId: teamId,
      });
      if (!cancelled) editScope = scope;
    })();
    return () => { cancelled = true; };
  });

  /** Live mode: a version the core just stored (e.g. on leaving the editor) shows at once in the
   *  read view and the version timeline, before the embed data catches up. */
  $effect(() => {
    if (!liveMode || !embedId) return;
    const id = embedId;
    return liveItemClient().on('liveVersion', ({ itemId, version, text }) => {
      if (itemId !== id) return;
      savedContent = buildEditedContent(savedContent ?? data.decodedContent ?? {}, text, version);
      artifactPageUrls = {};
    });
  });

  async function restoreLiveDocument(_content: string, source: number): Promise<{ version: number; content: string }> {
    if (!embedId) throw new Error('live_restore_unavailable');
    const id = embedId;
    const head = versionNumber;
    const client = liveItemClient();
    if (editing) return client.liveRestoreDocument(id, source, head);

    // Version history can be open while the document has no typing mirror.
    // Subscribe before opening the replica so an immediate state is never missed.
    let stop = () => {};
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = new Promise<void>((resolve, reject) => {
        stop = client.on('liveStatus', ({ itemId, status }) => {
          if (itemId !== id) return;
          if (status === 'saved') resolve();
          if (status === 'offline' || status === 'read_only' || status === 'access_revoked') {
            reject(new Error('live_restore_unavailable'));
          }
        });
        timeout = setTimeout(() => reject(new Error('live_restore_unavailable')), 10_000);
        void client.liveOpen(id, 'doc', projectId, teamId ?? undefined).catch(reject);
      });
      await ready;
      return await client.liveRestoreDocument(id, source, head);
    } finally {
      clearTimeout(timeout);
      stop();
      await client.liveClose(id);
    }
  }

  /** Clear the optimistic saved content once the embed data carries that version. */
  $effect(() => {
    const fromData = data.decodedContent?.version_number;
    if (savedContent && typeof fromData === 'number' && fromData >= (savedContent.version_number as number)) savedContent = null;
  });

  /** Persists the edit as version + 1; rejects with a user-facing error (code kept) so the editor stays open. */
  async function saveEditedDocument(html: string): Promise<void> {
    if (!embedId || !editScope) throw new Error($text('embed_user_edits.edit_failed'));
    const base = dc;
    try {
      const result = await saveContentEdit(embedId, editScope, versionNumber, (newVersion) => buildEditedContent(base, html, newVersion));
      savedContent = buildEditedContent(base, html, result.version);
      artifactPageUrls = {};
      editing = false;
    } catch (error) {
      console.error('[DocsEmbedFullscreen] Failed to save document edit:', error);
      const code = (error as { code?: unknown } | null)?.code;
      const message = code === 'embed_version_conflict' ? $text('embed_user_edits.edit_conflict')
        : typeof code === 'string' ? $text('embed_user_edits.edit_failed')
        : error instanceof Error ? error.message : String(error);
      if (code !== 'embed_version_conflict') notificationStore.error(message);
      throw Object.assign(new Error(message), { code });
    }
  }
  let canIncludeOriginalPII = $derived(!!embedId && isDraftEmbed && embedPIIMappings.length > 0 && !originalPIIIncluded);

  $effect(() => {
    if (!embedId) return;
    let cancelled = false;
    loadEmbedPIIMappings(embedId).then((mappings) => {
      if (!cancelled) embedPIIMappings = mappings;
    });
    return () => { cancelled = true; };
  });

  function togglePII() {
    if (!chatId) return;
    piiVisibilityStore.toggle(chatId);
  }

  async function includeOriginalPII() {
    if (!embedId) return;
    try {
      const count = await includeOriginalPIIInDraftEmbed(embedId);
      includedOriginalHtmlContent = restorePIIInText(htmlContent, embedPIIMappings);
      embedPIIMappings = [];
      originalPIIIncluded = true;
      notificationStore.success($text('embeds.pii_include_original_success', { values: { count: String(count) } }));
    } catch (error) {
      console.error('[DocsEmbedFullscreen] Failed to include original PII:', error);
      notificationStore.error($text('embeds.pii_include_original_failed'));
    }
  }

  /**
   * Apply PII masking to the raw HTML string before sanitizing.
   */
  let piiProcessedHtml = $derived.by(() => {
    return displayPIIEmbedText(htmlContent, allPIIMappings, piiRevealed);
  });

  // Sanitize HTML content for safe rendering (DOMPurify)
  let sanitizedHtml = $derived(sanitizeDocumentHtml(piiProcessedHtml));
  // Server page images show privacy placeholders verbatim; such documents render from HTML.
  let htmlHasPII = $derived(embedTextHasPIIDisplay(htmlContent, allPIIMappings));

  // Extract title from content if not provided
  let displayTitle = $derived.by(() => {
    if (title) return title;
    return extractDocumentTitle(htmlContent) || $text('embeds.document_snippet');
  });

  // Extract or generate filename for display
  let displayFilename = $derived.by(() => {
    if (filename) return filename;
    const extracted = extractDocumentFilename(htmlContent);
    if (extracted) return extracted;
    return generateFilenameFromTitle(displayTitle);
  });
  let downloadFilename = $derived(docsDownloadFilename(displayFilename));

  // Calculate word count from content if not provided
  let actualWordCount = $derived.by(() => {
    if (wordCount > 0) return wordCount;
    return countDocWords(htmlContent);
  });

  // Build status text: word count
  let statusText = $derived.by(() => {
    const wc = actualWordCount;
    if (wc === 0) return '';

    const wordText = wc === 1
      ? $text('embeds.document_word_singular')
      : $text('embeds.document_word_plural');

    return `${wc} ${wordText}`;
  });

  const skillIconName = 'docs';

  // =============================================
  // A4 Page Dimensions (at 96 DPI)
  // =============================================
  // A4: 210mm x 297mm = 794 x 1123 px at 96 DPI
  // Page margin: 96px top/bottom (1 inch), 72px left/right (~0.75 inch)
  // Usable content height per page: 1123 - 96 - 96 = 931px
  // Gap between pages: 32px (grey canvas visible)
  // Spacer height = bottom margin + gap + top margin = 96 + 32 + 96 = 224px
  const PAGE_WIDTH = 794;
  const PAGE_CONTENT_HEIGHT = 931;
  const PAGE_GAP = 32;
  const PAGE_MARGIN_Y = 96;
  const SPACER_HEIGHT = PAGE_MARGIN_Y + PAGE_GAP + PAGE_MARGIN_Y; // 224px

  // =============================================
  // Zoom State
  // =============================================
  const ZOOM_MIN = 20;
  const ZOOM_MAX = 250;
  const ZOOM_STEP_LEVELS = [25, 50, 75, 100, 125, 150, 200];
  const DEFAULT_DESKTOP_ZOOM_INDEX = 2; // 75%
  /** Continuous zoom percentage — not limited to step levels (for pinch-to-zoom) */
  let zoomPercent = $state(75);
  /** Whether the initial auto-fit zoom has been calculated */
  let zoomInitialized = $state(false);

  function zoomIn() {
    // Jump to the next step level above current zoom
    for (const level of ZOOM_STEP_LEVELS) {
      if (level > zoomPercent + 1) {
        zoomPercent = Math.min(level, ZOOM_MAX);
        return;
      }
    }
    zoomPercent = ZOOM_MAX;
  }

  function zoomOut() {
    // Jump to the next step level below current zoom
    for (let i = ZOOM_STEP_LEVELS.length - 1; i >= 0; i--) {
      if (ZOOM_STEP_LEVELS[i] < zoomPercent - 1) {
        zoomPercent = Math.max(ZOOM_STEP_LEVELS[i], ZOOM_MIN);
        return;
      }
    }
    zoomPercent = ZOOM_MIN;
  }

  /** Reset zoom to the auto-fit level for the current container width */
  function resetZoom() {
    zoomPercent = calculateFitZoomPercent();
  }

  function toggleGestureZoom() {
    const fit = calculateFitZoomPercent();
    zoomPercent = zoomPercent > fit + 1 ? fit : Math.min(ZOOM_MAX, fit * 2);
  }

  /** Display text for zoom — round to nearest integer */
  let zoomDisplayText = $derived(`${Math.round(zoomPercent)}%`);

  /**
   * Calculate the zoom percentage that fits the page width to the container.
   * Returns a continuous percentage capped at 100% — the document should
   * never be larger than actual A4 size by default (user can zoom in manually).
   */
  function calculateFitZoomPercent(): number {
    if (!canvasScrollEl) return ZOOM_STEP_LEVELS[DEFAULT_DESKTOP_ZOOM_INDEX];

    const CANVAS_HORIZONTAL_PADDING = 48;
    const availableWidth = canvasScrollEl.clientWidth - CANVAS_HORIZONTAL_PADDING;

    // Container not laid out yet (e.g. during slide-in animation) — return default
    if (availableWidth <= 0) return ZOOM_STEP_LEVELS[DEFAULT_DESKTOP_ZOOM_INDEX];

    const fitPercent = Math.floor((availableWidth / PAGE_WIDTH) * 100);

    // Cap at 100%: A4 pages shouldn't render larger than real size by default.
    // Users can zoom past 100% manually via +/pinch if they want.
    const MAX_FIT_ZOOM = 100;
    return Math.max(ZOOM_MIN, Math.min(fitPercent, MAX_FIT_ZOOM));
  }

  // =============================================
  // Pinch-to-Zoom (Touch Gesture Support)
  // =============================================
  let initialPinchDistance = 0;
  let initialPinchZoom = 0;

  function handleTouchStart(e: TouchEvent) {
    if (e.touches.length === 2) {
      // Two-finger pinch start — calculate initial distance
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      initialPinchDistance = Math.hypot(dx, dy);
      initialPinchZoom = zoomPercent;
      // Prevent browser's native pinch zoom on the document canvas
      e.preventDefault();
    }
  }

  function handleTouchMove(e: TouchEvent) {
    if (e.touches.length === 2 && initialPinchDistance > 0) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const currentDistance = Math.hypot(dx, dy);
      const scale = currentDistance / initialPinchDistance;
      const newZoom = initialPinchZoom * scale;
      zoomPercent = Math.max(ZOOM_MIN, Math.min(Math.round(newZoom), ZOOM_MAX));
      e.preventDefault();
    }
  }

  function handleTouchEnd(e: TouchEvent) {
    if (e.touches.length < 2) {
      initialPinchDistance = 0;
    }
  }

  // =============================================
  // DOM References
  // =============================================
  let contentEl: HTMLDivElement | undefined = $state(undefined);
  let canvasScrollEl: HTMLDivElement | undefined = $state(undefined);
  let pageCount = $state(1);
  let artifactPageUrls = $state<Record<string, string>>({});
  let preparedDocxDownloadUrl = $state<string | null>(null);
  let preparedDocxDownloadKey = $state<string | null>(null);
  let preparedDocxDownloadPromise = $state<Promise<Blob> | null>(null);
  let displayedArtifactPageUrls = $derived(
      Object.keys(artifactPageUrls).length > 0 ? artifactPageUrls : (previewPageUrls ?? {})
    );
  const SPACER_CLASS = 'doc-page-break-spacer';

  $effect(() => {
    if (!screenshotS3Keys || !aesKey) return;
    const entries = Object.entries(screenshotS3Keys).sort(([a], [b]) => Number(a) - Number(b));
    Promise.all(entries.map(async ([page, s3Key]) => {
      const blob = await fetchAndDecryptDocArtifact(s3Key, aesKey, 'image/png');
      return [page, URL.createObjectURL(blob)] as const;
    }))
      .then((loadedPages) => {
        artifactPageUrls = Object.fromEntries(loadedPages);
      })
      .catch((error) => {
        console.error('[DocsEmbedFullscreen] Failed to load DOCX preview pages:', error);
      });
  });

  $effect(() => {
    const downloadKey = docxS3Key && aesKey ? `${docxS3Key}:${aesKey}` : null;
    if (downloadKey === untrack(() => preparedDocxDownloadKey)) return;

    const previousUrl = untrack(() => preparedDocxDownloadUrl);
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    preparedDocxDownloadUrl = null;
    preparedDocxDownloadKey = downloadKey;
    preparedDocxDownloadPromise = null;
    if (!docxS3Key || !aesKey) return;

    let cancelled = false;
    const promise = fetchDocxDownloadArtifact(docxS3Key, aesKey);
    preparedDocxDownloadPromise = promise;
    promise
      .then((docxBlob) => {
        if (cancelled) return;
        preparedDocxDownloadUrl = URL.createObjectURL(docxBlob);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('[DocsEmbedFullscreen] Failed to prepare DOCX download:', error);
      });

    return () => {
      cancelled = true;
    };
  });

  onDestroy(() => {
    if (preparedDocxDownloadUrl) URL.revokeObjectURL(preparedDocxDownloadUrl);
  });

  // =============================================
  // Auto-fit zoom on mount
  // =============================================
  onMount(() => {
    // Auto-fit zoom: try immediately, then observe resize events.
    // During the slide-in animation the container may have 0 width,
    // so we keep re-trying until we get a valid measurement.
    function tryAutoFit() {
      if (!canvasScrollEl) return false;
      const CANVAS_HORIZONTAL_PADDING = 48;
      const w = canvasScrollEl.clientWidth - CANVAS_HORIZONTAL_PADDING;
      if (w <= 0) return false; // not laid out yet
      zoomPercent = calculateFitZoomPercent();
      zoomInitialized = true;
      return true;
    }

    // First attempt via rAF
    const raf = requestAnimationFrame(() => tryAutoFit());

    // ResizeObserver for when the container finishes animating in
    let resizeObserver: ResizeObserver | undefined;
    if (canvasScrollEl) {
      resizeObserver = new ResizeObserver(() => {
        if (!zoomInitialized) tryAutoFit();
      });
      resizeObserver.observe(canvasScrollEl);
    }

    return () => {
      cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
    };
  });

  // =============================================
  // Embed/Wiki Inline Link Hydration
  // =============================================
  $effect(() => {
    void sanitizedHtml;
    if (!contentEl) return;
    const raf = requestAnimationFrame(() => {
      if (!contentEl) return;
      embedLinkCleanup = hydrateEmbedLinks(contentEl);
      wikiLinkCleanup = hydrateWikiLinks(contentEl);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (embedLinkCleanup) {
        embedLinkCleanup();
        embedLinkCleanup = undefined;
      }
      if (wikiLinkCleanup) {
        wikiLinkCleanup();
        wikiLinkCleanup = undefined;
      }
    };
  });
  let embedLinkCleanup: (() => void) | undefined;
  let wikiLinkCleanup: (() => void) | undefined;

  // Highlight and scroll to text fragments opened from embed:ref#text=... links.
  $effect(() => {
    void sanitizedHtml;
    const quote = highlightQuoteText?.trim();
    if (!contentEl) return;
    if (!quote) {
      clearDocumentHighlights();
      return;
    }
    const raf = requestAnimationFrame(() => highlightDocumentText(quote));
    return () => cancelAnimationFrame(raf);
  });

  function clearDocumentHighlights() {
    if (!contentEl) return;
    contentEl.querySelectorAll('span.embed-doc-text-highlight').forEach((el) => {
      const parent = el.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(el.textContent || ''), el);
      parent.normalize();
    });
  }

  function highlightDocumentText(quote: string) {
    if (!contentEl) return;
    clearDocumentHighlights();
    const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    const lowerQuote = quote.toLowerCase();
    while (node) {
      const textValue = node.nodeValue || '';
      const index = textValue.toLowerCase().indexOf(lowerQuote);
      if (index !== -1) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + quote.length);
        const marker = document.createElement('span');
        marker.className = 'embed-doc-text-highlight';
        range.surroundContents(marker);
        marker.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      node = walker.nextNode() as Text | null;
    }
  }

  // =============================================
  // Page Break Spacer Injection
  // =============================================
  $effect(() => {
    if (!contentEl || !sanitizedHtml) {
      pageCount = 1;
      return;
    }

    const raf = requestAnimationFrame(() => {
      if (!contentEl) return;
      injectPageBreakSpacers();
    });

    return () => cancelAnimationFrame(raf);
  });

  /**
   * Measure the content and inject spacer divs at page boundaries.
   * Runs up to 3 passes to handle cascading shifts.
   */
  function injectPageBreakSpacers() {
    if (!contentEl) return;

    const MAX_STABILIZATION_PASSES = 3;

    for (let pass = 0; pass < MAX_STABILIZATION_PASSES; pass++) {
      contentEl.querySelectorAll(`.${SPACER_CLASS}`).forEach(el => el.remove());

      const naturalHeight = contentEl.scrollHeight;
      const numPages = Math.max(1, Math.ceil(naturalHeight / PAGE_CONTENT_HEIGHT));

      if (numPages <= 1) {
        pageCount = numPages;
        return;
      }

      let insertedSpacers = 0;

      for (let breakIdx = numPages - 1; breakIdx >= 1; breakIdx--) {
        const breakY = breakIdx * PAGE_CONTENT_HEIGHT + insertedSpacers * SPACER_HEIGHT;
        const children = contentEl.children;
        let targetChild: Element | null = null;

        for (let c = 0; c < children.length; c++) {
          const child = children[c] as HTMLElement;
          if (child.classList.contains(SPACER_CLASS)) continue;

          // Use offsetTop/offsetHeight instead of getBoundingClientRect:
          // getBoundingClientRect returns post-CSS-transform (scaled) values,
          // but breakY is in logical (unscaled) pixels. offsetTop/offsetHeight
          // are not affected by ancestor transforms.
          const childTop = child.offsetTop;
          const childBottom = childTop + child.offsetHeight;

          if (childBottom > breakY) {
            targetChild = child;
            break;
          }
        }

        if (targetChild) {
          const spacer = document.createElement('div');
          spacer.className = SPACER_CLASS;
          spacer.style.height = `${SPACER_HEIGHT}px`;
          spacer.style.flexShrink = '0';
          spacer.setAttribute('aria-hidden', 'true');
          contentEl.insertBefore(spacer, targetChild);
          insertedSpacers++;
        }
      }

      const newHeight = contentEl.scrollHeight;
      const newPages = Math.max(1, Math.ceil((newHeight - insertedSpacers * SPACER_HEIGHT) / PAGE_CONTENT_HEIGHT));

      if (newPages === numPages) {
        pageCount = numPages;
        return;
      }

      console.debug(`[DocsEmbedFullscreen] Spacer pass ${pass + 1}: pages ${numPages} -> ${newPages}`);
    }

    const finalSpacerCount = contentEl.querySelectorAll(`.${SPACER_CLASS}`).length;
    const finalHeight = contentEl.scrollHeight;
    pageCount = Math.max(1, Math.ceil((finalHeight - finalSpacerCount * SPACER_HEIGHT) / PAGE_CONTENT_HEIGHT));
  }

  // =============================================
  // Derived Layout Values
  // =============================================

  let totalPaperHeight = $derived(
    pageCount * (PAGE_CONTENT_HEIGHT + 2 * PAGE_MARGIN_Y) + (pageCount - 1) * PAGE_GAP
  );

  let paperBgStyle = $derived.by(() => {
    if (pageCount <= 1) return '';

    const pageHeight = PAGE_CONTENT_HEIGHT + 2 * PAGE_MARGIN_Y;
    const stops: string[] = [];

    for (let i = 0; i < pageCount; i++) {
      const pageStart = i * (pageHeight + PAGE_GAP);
      const pageEnd = pageStart + pageHeight;
      stops.push(`white ${pageStart}px, white ${pageEnd}px`);
      if (i < pageCount - 1) {
        stops.push(`transparent ${pageEnd}px, transparent ${pageEnd + PAGE_GAP}px`);
      }
    }

    return `background: linear-gradient(to bottom, ${stops.join(', ')});`;
  });

  // Zoom as a ratio for CSS transform
  let zoomRatio = $derived(zoomPercent / 100);
  // The visible (scaled) dimensions for the scroll container wrapper
  let scaledWidth = $derived(Math.ceil(PAGE_WIDTH * zoomRatio));
  let scaledHeight = $derived(Math.ceil(totalPaperHeight * zoomRatio));

  // =============================================
  // Action Handlers
  // =============================================

  async function handleCopy() {
    try {
      const contentToCopy = piiRevealed && hasPII
        ? restorePIIInText(htmlContent, piiMappings)
        : replacePIIOriginalsWithPlaceholders(htmlContent, piiMappings);
      let plainText = stripHtmlTags(contentToCopy);
      plainText = await replaceEmbedRefsWithUrls(plainText);
      const clipResult = await copyToClipboard(plainText);
      if (!clipResult.success) throw new Error(clipResult.error || 'Copy failed');
      console.debug('[DocsEmbedFullscreen] Copied document text to clipboard');
      notificationStore.success('Document copied to clipboard');
    } catch (error) {
      console.error('[DocsEmbedFullscreen] Failed to copy document:', error);
      notificationStore.error('Failed to copy document to clipboard');
    }
  }

  async function handlePdfDownload() {
    if (!pdfS3Key || !aesKey) return;
    try {
      triggerDocsDownload(await prepareDocsPdfDownload({ filename: displayFilename, pdfS3Key, aesKey }));
      notificationStore.success('Document downloaded successfully');
    } catch (error) {
      console.error('[DocsEmbedFullscreen] Failed to download PDF:', error);
      notificationStore.error('Failed to download document');
    }
  }

  async function handleDownload() {
    try {
      const download = await prepareDocsDownload({
        filename: displayFilename,
        title: displayTitle,
        htmlContent,
        piiMappings: allPIIMappings,
        piiRevealed,
        docxS3Key,
        aesKey,
        preparedUrl: preparedDocxDownloadUrl,
        preparedPromise: preparedDocxDownloadPromise,
      });
      triggerDocsDownload(download);
      notificationStore.success('Document downloaded successfully');
    } catch (error) {
      console.error('[DocsEmbedFullscreen] Failed to download document:', error);
      notificationStore.error('Failed to download document');
    }
  }

</script>

<UnifiedEmbedFullscreen
  appId="docs"
  skillId="doc"
  {onClose}
  onCopy={handleCopy}
  onDownload={handleDownload}
  downloadHref={preparedDocxDownloadUrl}
  {downloadFilename}
  currentEmbedId={embedId}
  skillIconName={skillIconName}
  embedHeaderTitle={displayFilename}
  embedHeaderSubtitle={statusText}
  {hasPreviousEmbed}
  {hasNextEmbed}
  {onNavigatePrevious}
  {onNavigateNext}
  {navigateDirection}
  {showChatButton}
  {onShowChat}
  showPIIToggle={hasPII}
  piiRevealed={piiRevealed}
  onTogglePII={togglePII}
  onEdit={canEdit ? toggleDocsEdit : undefined}
  editActive={editing}
  editBusy={docsSaving}
  editTestId="docs-edit-button"
  showPIIIncludeOriginal={canIncludeOriginalPII}
  onIncludeOriginalPII={includeOriginalPII}
  skipInitialScrollReset={!!highlightQuoteText}
  downloadLabel={pdfS3Key && aesKey ? $text('common.download_word') : undefined}
  onDownloadPdf={pdfS3Key && aesKey ? handlePdfDownload : undefined}
>
  {#snippet content()}
    {#if editing && liveMode && embedId}
      <LiveHeaderStatus status={liveStatus} peers={livePeers} />
      <DocsLiveEditor itemId={embedId} {projectId} teamId={teamId ?? undefined} self={liveSelf} bind:status={liveStatus} bind:peers={livePeers} onCancel={() => { editing = false; }} />
    {:else if editing}
      <DocsEditor bind:this={docsEditor} bind:saving={docsSaving} html={latestHtmlContent} onSave={saveEditedDocument} onCancel={() => { editing = false; }} />
    {:else if Object.keys(displayedArtifactPageUrls).length > 0 && !htmlHasPII}
      <div class="doc-viewer-canvas" data-testid="doc-artifact-pages" data-download-ready={preparedDocxDownloadUrl ? 'true' : 'false'}>
        <div
          class="doc-canvas-scroll"
          bind:this={canvasScrollEl}
          use:contentZoomSurface={{ toggle: toggleGestureZoom, includesImages: true }}
          ontouchstart={handleTouchStart}
          ontouchmove={handleTouchMove}
          ontouchend={handleTouchEnd}
          role="region"
          aria-label="Document viewer"
        >
          <div class="doc-artifact-pages" style="transform: scale({zoomRatio}); transform-origin: top center;">
            {#each Object.entries(displayedArtifactPageUrls).sort(([a], [b]) => Number(a) - Number(b)) as [page, url]}
              <img
                class="doc-artifact-page"
                data-testid="doc-artifact-page"
                src={url}
                alt={`${displayTitle} page ${page}`}
              />
            {/each}
          </div>
        </div>
      </div>

      <EmbedZoomControls
        zoomOut={zoomOut}
        zoomIn={zoomIn}
        resetZoom={resetZoom}
        zoomLabel={zoomDisplayText}
        zoomOutDisabled={zoomPercent <= ZOOM_MIN}
        zoomInDisabled={zoomPercent >= ZOOM_MAX}
      />
    {:else if sanitizedHtml}
      <!--
        Grey canvas area containing the document pages. The zoom bar is
        placed AFTER this element (not inside it) with position: sticky
        so it always floats at the bottom of the scroll viewport.
      -->
      <div class="doc-viewer-canvas">
        <!--
          Scrollable grey canvas area. The document pages float centered
          inside this area. touch-action: pan-x pan-y allows us to intercept
          pinch gestures while keeping normal scroll.
        -->
        <div
          class="doc-canvas-scroll"
          bind:this={canvasScrollEl}
          use:contentZoomSurface={{ toggle: toggleGestureZoom }}
          ontouchstart={handleTouchStart}
          ontouchmove={handleTouchMove}
          ontouchend={handleTouchEnd}
          role="region"
          aria-label="Document viewer"
        >
          <!--
            Scroll-size wrapper: explicit dimensions matching the visual (scaled)
            size. CSS transform: scale() doesn't affect layout flow, so this
            wrapper ensures the scrollable area matches what the user sees.
            margin: 0 auto centers the page horizontally.
          -->
          <div
            class="doc-scroll-sizer"
            style="width: {scaledWidth}px; min-height: {scaledHeight}px;"
          >
            <div
              class="doc-page-scaler"
              style="transform: scale({zoomRatio}); transform-origin: top left;"
            >
              <div
                class="doc-paper-stack"
                style="min-height: {totalPaperHeight}px; {paperBgStyle}"
              >
                {#each Array.from({ length: pageCount }, (__, idx) => idx) as i}
                  <div
                    class="doc-page-shadow"
                    style="top: {i * (PAGE_CONTENT_HEIGHT + 2 * PAGE_MARGIN_Y + PAGE_GAP)}px; height: {PAGE_CONTENT_HEIGHT + 2 * PAGE_MARGIN_Y}px;"
                    aria-hidden="true"
                  ></div>
                {/each}

                <div class="doc-content-wrapper">
                  <div class="doc-page-content" bind:this={contentEl}>
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -- Content is sanitized via DOMPurify -->
                    {@html sanitizedHtml}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

      </div>

      <!-- Floating zoom controls — sticky to bottom of scroll viewport.
           Placed AFTER .doc-viewer-canvas in the .content-area scroll flow
           so position: sticky keeps it at the bottom of the visible area. -->
      <EmbedZoomControls
        zoomOut={zoomOut}
        zoomIn={zoomIn}
        resetZoom={resetZoom}
        zoomLabel={zoomDisplayText}
        zoomOutDisabled={zoomPercent <= ZOOM_MIN}
        zoomInDisabled={zoomPercent >= ZOOM_MAX}
      />
    {:else}
      <div class="empty-state">
        <p>{$text('embeds.document_no_content')}</p>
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
        currentContent={latestHtmlContent}
        onRestoreVersion={liveMode ? restoreLiveDocument : undefined}
        buildRestoredContent={(content, newVersion) => ({ ...dc, html: content, version_number: newVersion })}
        onVersionSelect={(version, content) => {
          includedOriginalHtmlContent = liveMode && savedContent?.version_number === version ? null : content;
          console.log('[DocsEmbedFullscreen] Version selected:', version);
        }}
      />
    {/if}
  {/snippet}
</UnifiedEmbedFullscreen>

<style>
  /* ===========================================
     Document Viewer Canvas
     Grey background area containing the document pages.
     No position: relative needed — zoom bar is outside this element.
     =========================================== */

  .doc-viewer-canvas {
    width: 100%;
    min-height: 400px;
    display: flex;
    flex-direction: column;
    background: #3c3c3c;
    box-sizing: border-box;
  }

  /* ===========================================
     Scrollable Canvas Area
     The grey area where pages float.
     Constrained max-height so the zoom bar is always reachable
     without scrolling past the entire document first.
     =========================================== */

  .doc-canvas-scroll {
    flex: 1;
    overflow: auto;
    /* Padding: small top gap, side padding, bottom for zoom bar overlap */
    padding: var(--spacing-8) var(--spacing-6) var(--spacing-32);
    box-sizing: border-box;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.15) transparent;
    /* Allow scroll but intercept pinch via JS touch handlers */
    touch-action: pan-x pan-y;
  }

  .doc-artifact-pages {
    width: min(100%, 900px);
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: var(--spacing-8);
    align-items: center;
  }

  .doc-artifact-page {
    width: 794px;
    max-width: 100%;
    display: block;
    background: white;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
  }

  .doc-canvas-scroll::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }

  .doc-canvas-scroll::-webkit-scrollbar-track {
    background: transparent;
  }

  .doc-canvas-scroll::-webkit-scrollbar-thumb {
    background-color: rgba(255, 255, 255, 0.15);
    border-radius: var(--radius-1);
  }

  .doc-canvas-scroll::-webkit-scrollbar-thumb:hover {
    background-color: rgba(255, 255, 255, 0.28);
  }

  /* ===========================================
     Scroll-Size Wrapper
     Explicit dimensions matching the visual (scaled) size.
     margin: 0 auto centers the page horizontally within
     the scrollable canvas area.
     =========================================== */

  .doc-scroll-sizer {
    flex-shrink: 0;
    position: relative;
    margin: 0 auto;
  }

  /* ===========================================
     Page Scaler
     A fixed-width container (A4: 794px at 96 DPI).
     transform-origin: top left so the scroll-sizer
     wrapper dimensions align with the scaled output.
     =========================================== */

  .doc-page-scaler {
    width: 794px; /* A4 width at 96 DPI */
    flex-shrink: 0;
    transition: transform var(--duration-fast) var(--easing-default);
    transform-origin: top left;
  }

  /* ===========================================
     Paper Stack
     =========================================== */

  .doc-paper-stack {
    width: 100%;
    position: relative;
    background: white;
    border-radius: 2px;
  }

  /* ===========================================
     Per-Page Drop Shadow
     =========================================== */

  .doc-page-shadow {
    position: absolute;
    left: 0;
    right: 0;
    border-radius: 2px;
    pointer-events: none;
    box-shadow:
      0 2px 6px rgba(0, 0, 0, 0.35),
      0 8px 24px rgba(0, 0, 0, 0.25);
    z-index: var(--z-index-base);
  }

  /* ===========================================
     Content Wrapper
     Inset from the paper edges by A4 standard margins:
     96px top/bottom (1 inch), 72px left/right (0.75 inch).
     =========================================== */

  .doc-content-wrapper {
    position: relative;
    padding: 96px 72px;
    z-index: var(--z-index-raised);
  }

  /* ===========================================
     Document Content Typography
     =========================================== */

  .doc-page-content {
    font-family: 'Calibri', 'Cambria', Georgia, 'Times New Roman', serif;
    font-size: var(--font-size-small);
    font-weight: 400;
    line-height: 1.65;
    color: #202020;
    word-break: break-word;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }

  .doc-page-content :global(h1) {
    font-size: var(--font-size-h2-mobile);
    font-weight: 700;
    margin: 0 0 20px;
    padding-bottom: var(--spacing-5);
    border-bottom: 2px solid #e8e8e8;
    color: #1a1a1a;
    line-height: 1.25;
    letter-spacing: -0.3px;
  }

  .doc-page-content :global(h2) {
    font-size: var(--font-size-h3-mobile);
    font-weight: 600;
    margin: 32px 0 10px;
    color: #1a1a1a;
    line-height: 1.3;
    letter-spacing: -0.2px;
  }

  .doc-page-content :global(h3) {
    font-size: null;
    font-weight: 600;
    margin: 24px 0 8px;
    color: #2c2c2c;
    line-height: 1.35;
  }

  .doc-page-content :global(h4),
  .doc-page-content :global(h5),
  .doc-page-content :global(h6) {
    font-size: var(--font-size-small);
    font-weight: 600;
    margin: 18px 0 6px;
    color: #333;
    line-height: 1.4;
  }

  .doc-page-content :global(p) {
    margin: 0 0 10px;
  }

  .doc-page-content :global(ul),
  .doc-page-content :global(ol) {
    padding-left: var(--spacing-12);
    margin: 0 0 10px;
  }

  .doc-page-content :global(li) {
    margin: 3px 0;
    line-height: 1.6;
  }

  .doc-page-content :global(li > ul),
  .doc-page-content :global(li > ol) {
    margin: 3px 0;
  }

  .doc-page-content :global(blockquote) {
    border-left: 3px solid #c0c0c0;
    margin: 16px 0 16px 8px;
    padding: var(--spacing-2) var(--spacing-8);
    color: #555;
    font-style: italic;
  }

  .doc-page-content :global(blockquote p) {
    margin: 4px 0;
  }

  .doc-page-content :global(table) {
    border-collapse: collapse;
    width: 100%;
    margin: 16px 0;
    font-size: var(--font-size-xs);
  }

  .doc-page-content :global(th),
  .doc-page-content :global(td) {
    border: 1px solid #d0d0d0;
    padding: 7px 12px;
    text-align: left;
    vertical-align: top;
  }

  .doc-page-content :global(th) {
    background: #f2f2f2;
    font-weight: 600;
    color: #1a1a1a;
    font-size: var(--font-size-xxs);
    text-transform: none;
    letter-spacing: 0;
  }

  .doc-page-content :global(tr:nth-child(even) td) {
    background: #fafafa;
  }

  .doc-page-content :global(code) {
    background: #f5f5f5;
    border: 1px solid #e0e0e0;
    padding: 1px 5px;
    border-radius: 3px;
    font-size: 0.78125rem;
    font-family: 'Consolas', 'SF Mono', 'Fira Mono', 'Courier New', monospace;
    color: #c7254e;
    font-style: normal;
  }

  .doc-page-content :global(pre) {
    background: #f8f8f8;
    padding: 14px 18px;
    border-radius: var(--radius-1);
    overflow-x: auto;
    margin: 14px 0;
    border: 1px solid #e4e4e4;
    font-size: 0.78125rem;
  }

  .doc-page-content :global(pre code) {
    background: none;
    border: none;
    padding: 0;
    border-radius: 0;
    font-size: inherit;
    line-height: 1.55;
    color: #333;
  }

  .doc-page-content :global(a) {
    color: #1155cc;
    text-decoration: underline;
    text-underline-offset: 2px;
    text-decoration-thickness: 1px;
  }

  .doc-page-content :global(a:hover) {
    color: #0b3a8a;
  }

  .doc-page-content :global(.embed-doc-text-highlight) {
    background: color-mix(in srgb, var(--color-button-primary) 30%, transparent);
    border-radius: 4px;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-button-primary) 18%, transparent);
  }

  .doc-page-content :global(hr) {
    border: none;
    border-top: 1px solid #d8d8d8;
    margin: 24px 0;
  }

  .doc-page-content :global(img) {
    max-width: 100%;
    height: auto;
    border-radius: 2px;
    margin: 12px 0;
  }

  .doc-page-content :global(strong) {
    font-weight: 700;
    color: #111;
  }

  .doc-page-content :global(em) {
    font-style: italic;
  }

  .doc-page-content :global(dl) {
    margin: 12px 0;
  }

  .doc-page-content :global(dt) {
    font-weight: 600;
    margin-top: var(--spacing-4);
    color: #1a1a1a;
  }

  .doc-page-content :global(dd) {
    margin-left: var(--spacing-12);
    margin-bottom: var(--spacing-3);
    color: var(--color-grey-80);
  }

  /* ===========================================
     Empty State
     =========================================== */

  .empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 200px;
    color: rgba(255, 255, 255, 0.5);
  }

  /* ===========================================
     Responsive: Narrow containers
     =========================================== */

  @container fullscreen (max-width: 500px) {
    .doc-canvas-scroll {
      padding: var(--spacing-6) var(--spacing-2) var(--spacing-12);
    }

  }
</style>
