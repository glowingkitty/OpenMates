<!--
  frontend/packages/ui/src/components/embeds/UnifiedEmbedFullscreen.svelte
  
  Unified base component for all embed fullscreen views (app skills, websites, etc.)
  
  Structure:
  - EmbedTopBar — action buttons (share, copy, download, close …) in normal flow
  - EmbedHeader — gradient banner (scrolls with content, same as ChatHeader)
  - Scrollable content area
  
  The top bar is in normal document flow (not absolutely positioned) so the
  gradient banner always starts below it, keeping the header fully visible on
  every screen size — mirroring how ChatHeader sits above chat messages.
  
  Animations:
  - Opening: Slides up from the bottom of the container at full size (translateY 100% → 0)
  - Closing: Slides back down off-screen (translateY 0 → 100%)
  - No scale change — the card appears at its final size throughout the animation
  
  Child Embed Loading:
  - For fullscreens that display multiple child embeds (e.g., search results)
  - Pass embedIds prop (pipe-separated string or array) to auto-load children
  - Child embeds are fetched from embedStore and TOON content is decoded
  - Optional childEmbedTransformer function to transform raw embed data
  - Children are passed to content snippet as { children, isLoadingChildren }
  
  Similar to UnifiedEmbedPreview but for fullscreen views.
-->

<script lang="ts">
  import { APPS_RESULTS_SAVE_CONTEXT, type AppsResultsSaveContext } from '../../services/appsWorkspaceContext';
  import { text } from '../../i18n/translations';
  const appsSave = getContext<AppsResultsSaveContext | undefined>(APPS_RESULTS_SAVE_CONTEXT);
  import { EMBED_SOURCE_CHAT_CONTEXT, type EmbedSourceChatContext } from '../../types/embedFullscreen';
  const sourceChatContext = getContext<EmbedSourceChatContext | undefined>(EMBED_SOURCE_CHAT_CONTEXT);
  const sourceChatId = sourceChatContext?.exampleChatId ?? sourceChatContext?.lookupChatId ?? sourceChatContext?.chatId ?? null;
  import { get } from 'svelte/store';
  import { activeChatStore } from '../../stores/activeChatStore';
  import { chatSelectionClosesFullscreen, fullscreenOwnerChatId } from './fullscreenChatOwner';
  // A same-chat announcement (e.g. after a page load) must not close this view.
  const activeChatIdAtOpen = get(activeChatStore);
  import { onMount, onDestroy, tick, getContext } from 'svelte';
  import { EMBED_CHAT_CONTEXT, EMBED_FULLSCREEN_LIFETIME_CONTEXT, type EmbedChatContext, type EmbedFullscreenLifetimeContext } from '../../types/embedFullscreen';
  import { panelState } from '../../stores/panelStateStore';
  import { settingsDeepLink } from '../../stores/settingsDeepLinkStore';
  import { settingsMenuVisible } from '../Settings.svelte';
  import { resolveEmbed, decodeToonContent } from '../../services/embedResolver';
  import { chatSyncService } from '../../services/chatSyncService';
  import { searchTextHighlightStore } from '../../stores/messageHighlightStore';
  import { chatDebugStore } from '../../stores/chatDebugStore';
  import { userProfile } from '../../stores/userProfile';
  import EmbedTopBar from './EmbedTopBar.svelte';
  import EmbedIconButton from './shared/EmbedIconButton.svelte';
  import EmbedHeader from './EmbedHeader.svelte';
  import EmbedFollowupComposer from './EmbedFollowupComposer.svelte';
  import CompactEmbedIdentity from './CompactEmbedIdentity.svelte';
  import { EMBED_PREVIEW_PRESENTATION_CONTEXT, type EmbedPreviewPresentationContext } from '../../types/embedPreviewPresentation';
  const embedPresentation = getContext<EmbedPreviewPresentationContext | undefined>(EMBED_PREVIEW_PRESENTATION_CONTEXT);
  import { loadChildrenWithRetry } from './childEmbedRetry';
  import { authStore } from '../../stores/authState';
  
  // Animation state: controls both open and close animations via CSS classes
  // - false: collapsed state (initial + closing)
  // - true: expanded state (after mount animation completes)
  let isAnimatingIn = $state(false);
  
  // Track if we're in the process of closing (for animation timing)
  let isClosing = $state(false);
  let lastDebugEmbedInspectionId = $state<string | null>(null);
  const CHILD_EMBED_LOAD_CONCURRENCY = 4;
  const CHILD_EMBED_RETRY_LIMIT = 8;
  const CHILD_EMBED_RETRY_DELAY_MS = 400;
  const CLOSE_FALLBACK_MS = 1000;
  const workspace = getContext<EmbedChatContext | undefined>(EMBED_CHAT_CONTEXT);
  const fullscreenLifetime = getContext<EmbedFullscreenLifetimeContext | undefined>(EMBED_FULLSCREEN_LIFETIME_CONTEXT);
  let closeFallback: ReturnType<typeof setTimeout> | undefined;
  let closeCompleted = false;
  
  /**
   * Context passed to the content snippet when child embeds are used
   * Provides loaded children and loading state
   * 
   * Note: children is typed as unknown[] because Svelte props don't support
   * TypeScript generics properly. Each fullscreen component should cast
   * children to their specific result type.
   */
  export interface ChildEmbedContext {
    /** Array of loaded child embeds (transformed if transformer provided) */
    children: unknown[];
    /** Whether child embeds are still loading */
    isLoadingChildren: boolean;
    /** Legacy results prop for backwards compatibility */
    legacyResults?: unknown[];
  }
  
  /**
   * Props interface for unified embed fullscreen
   * 
   * Child Embed Loading:
   * - Pass embedIds to automatically load child embeds from embedStore
   * - Optionally provide childEmbedTransformer to transform raw embed data
   * - Children are available in content snippet via context parameter
   */
  interface Props {
    /** Optional root data-testid override for app-specific fullscreen assertions. */
    testId?: string;
    /** Optional top-bar close button data-testid override. */
    closeTestId?: string;
    /** App identifier (e.g., 'web', 'videos', 'code') - used for gradient background */
    appId: string;
    /** Skill identifier (e.g., 'search', 'get_transcript') */
    skillId?: string;
    /** Close handler */
    onClose: () => void;
    /** Optional primary edit action in the top-right chrome. */
    onEdit?: () => void;
    /** Image Enhance round button (see EmbedTopBar). */
    onEnhance?: () => void;
    enhanceState?: 'idle' | 'running' | 'failed' | 'unavailable';
    enhanceError?: string;
    enhanceUnavailableReason?: string;
    editActive?: boolean;
    /** Saving after the check mark was pressed (see EmbedTopBar). */
    editBusy?: boolean;
    /** Edit is a plain on/off mode, not a saved edit (see EmbedTopBar). */
    editToggleOnly?: boolean;
    /** Opt-in Edit placement/labels and Report-in-More layout (see EmbedTopBar). */
    editPlacement?: 'close' | 'share';
    /** Round "Open in Project" header button (see EmbedTopBar). */
    onOpenInProject?: () => void;
    openInProjectLabel?: string;
    editTestId?: string;
    editLabel?: string;
    reportInMore?: boolean;
    /** Hide issue reporting and debug actions for transient content without a saved embed. */
    showEmbedUtilities?: boolean;
    /** Optional artboard surround color for embeds with their own page background. */
    contentBackgroundColor?: string;
    /** Chat embeds close on chat selection; independent workspace details do not. */
    closeOnChatSelection?: boolean;
    /** When supplied, selecting this embed's own chat keeps its fullscreen view open. */
    owningChatId?: string;
    /** Optional copy handler (for copy button) - copies text version of embed */
    onCopy?: () => void;
    /** Optional download handler (for download button) - downloads the embed */
    onDownload?: () => void;
    /** Optional connected-file import action, shown in the fullscreen More menu. */
    onImport?: () => Promise<void>;
    isImporting?: boolean;
    /** Optional prepared download URL. When set, the top-bar download action is a native anchor. */
    downloadHref?: string | null;
    /** Suggested filename for prepared native-anchor downloads. */
    downloadFilename?: string;
    /** Label of the main download action; defaults to the generic "Download". */
    downloadLabel?: string;
    /** Optional second download in PDF format, shown next to the main download. */
    onDownloadPdf?: () => void;
    /** Optional calendar handler - downloads an .ics calendar file for scheduled embeds */
    onCalendar?: () => void;
    /** Optional run handler - starts sandbox execution for executable code embeds */
    onRun?: () => void;
    /** Optional share handler - opens share menu for the embed */
    onShare?: () => void;
    /**
     * Whether to show the share button (default: true).
     * Set to false to hide it for embeds that cannot be shared (e.g. non-uploaded images).
     */
    showShare?: boolean;
    /** 
     * Snippet for main content
     * When embedIds is provided, receives ChildEmbedContext with loaded children
     * Otherwise receives empty context for backwards compatibility
     */
    content?: import('svelte').Snippet<[ChildEmbedContext]>;
    /** Optional embed-specific actions in the standard header menu. */
    fixedBottom?: import('svelte').Snippet;
    headerKind?: 'content' | 'execution';
    followupSubmit?: (value: string, attachments: File[]) => Promise<boolean>;
    followupSubmitting?: boolean;
    /** Result embeds float their composer over the content, as in the design references. */
    floatingBottom?: boolean;
    /** App landing pages fit one screen; result collections retain scrolling. */
    contentLayout?: 'default' | 'app-home';
    embedHeaderContent?: import('svelte').Snippet;
    /** Primary embed action stays visible alongside privacy controls at all widths. */
    headerPrimaryAction?: import('svelte').Snippet;
    /** An open child panel may consume Escape before this fullscreen closes. */
    escapeScope?: { consume: () => boolean };
    headerActions?: import('svelte').Snippet;
    headerActionCount?: number;

    /**
     * Optional snippet rendered at the bottom of the gradient header banner.
     * Use this for CTA buttons (e.g. "Book on Condor", "Open on zapier.com")
     * and badges (CO2, trip type) that belong visually inside the banner.
     * The snippet receives no arguments.
     */
    embedHeaderCta?: import('svelte').Snippet;
    
    /* ============================================
       Embed Header Props (gradient banner at top)
       ============================================ */
    
    /**
     * Main title displayed in the gradient header banner.
     * Shown bold and white, centered below the icon.
     */
    embedHeaderTitle?: string;
    embedHeaderTitleTestId?: string;
    /** Article titles live in the scrollport and appear in the fixed bar on scroll. */
    readingTitleVisible?: boolean;
    
    /**
     * Subtitle displayed below the title in the header banner.
     * Shown smaller and at 0.85 opacity (e.g. "via Brave Search", "Data from 2025/03/27").
     */
    embedHeaderSubtitle?: string;
    /** Opt-in taller Apps workspace hero; regular embeds keep their existing banner. */
    embedHeaderPresentation?: 'embed' | 'apps';
    embedHeaderCompact?: boolean;
    /** Keep regular embed icon navigation; Apps heroes can render the icon as decoration. */
    embedHeaderIconInteractive?: boolean;
    embedHeaderEyebrow?: string;
    embedHeaderFooter?: string;
    embedHeaderProviders?: string[];

    /** Optional provenance row displayed above the header subtitle. */
    embedHeaderProvenance?: string;
    
    /**
     * Favicon/logo URL shown as a small image next to the title text.
     * Used for website/news embeds where the source favicon is meaningful.
     */
    embedHeaderFaviconUrl?: string;
    
    /**
     * Whether the favicon should be circular (for channel thumbnails, profile pics).
     * Default: false (rounded square).
     */
    embedHeaderFaviconIsCircular?: boolean;
    
    /**
     * Icon name for the skill icon shown in the header.
     * When set, shows a CSS mask-image icon (same as BasicInfosBar).
     * When empty/undefined, shows the app icon (icon_rounded class).
     */
    skillIconName?: string;
    decorationIconName?: string;

    /** Optional app icon override when appId has no icon_rounded CSS mapping. */
    appIconName?: string;
    
    /**
     * Whether to show the skill icon (true) or app icon (false) in the header.
     * When false, always uses app icon regardless of skillIconName.
     * Default: true.
     */
    showSkillIcon?: boolean;
    
    /* ============================================
       Child Embed Loading Props
       ============================================ */
    
    /** 
     * Pipe-separated embed IDs or array of child embed IDs to load
     * When provided, child embeds are automatically fetched from embedStore
     */
    embedIds?: string | string[];
    
    /**
     * Optional transformer function to convert raw embed data to desired format
     * Receives embed_id and decoded content, returns transformed object
     * If not provided, returns raw { embed_id, content, embed_type } objects
     */
    childEmbedTransformer?: (embedId: string, content: Record<string, unknown>) => unknown;
    
    /**
     * Legacy results prop for backwards compatibility
     * If embedIds not provided, these are passed through to content snippet
     */
    legacyResults?: unknown[];

    /**
     * Optional callback fired when child embeds finish loading.
     * Use this to trigger side effects (e.g. map initialization) that depend on
     * loaded children, avoiding the anti-pattern of mutating state inside the template.
     * The snippet receives no arguments.
     */
    onChildrenLoaded?: (children: unknown[]) => void;
    
    /**
     * Child embed ID to auto-open on mount (set when arriving from an inline badge click).
     * When provided together with onAutoOpenChild, the fullscreen will automatically
     * open the child overlay for this embed_id once children finish loading.
     * 
     * This eliminates the need for each consumer to duplicate the _autoOpenFired +
     * $effect + findIndex boilerplate — the logic lives here in the base component.
     */
    initialChildEmbedId?: string;
    
    /**
     * Callback invoked when initialChildEmbedId matches a loaded child embed.
     * The consumer should open the appropriate child overlay at the given index.
     * 
     * @param index - The index of the matching child in the loaded children array
     * @param children - The full array of loaded children (for navigation context)
     * 
     * Fired at most once per mount. If the child is not found, a console warning
     * is logged but no callback is invoked.
     */
    onAutoOpenChild?: (index: number, children: unknown[]) => void;
    
    /* ============================================
       Embed Navigation Props
       ============================================ */
    
    /** Whether there is a previous embed to navigate to */
    hasPreviousEmbed?: boolean;
    /** Whether there is a next embed to navigate to */
    hasNextEmbed?: boolean;
    /** Handler to navigate to the previous embed */
    onNavigatePrevious?: () => void;
    /** Handler to navigate to the next embed */
    onNavigateNext?: () => void;
    /** Direction of the navigation that triggered this fullscreen mount (unused for animation, kept for API compat). */
    navigateDirection?: 'next' | 'previous' | null;
    
    /* ============================================
       Embed Data Update Props (for reactive updates during streaming)
       ============================================ */
    
    /**
     * Current embed ID being displayed (for subscription to updates)
     * When provided, subscribes to embedUpdated events for this embed
     * and calls onEmbedDataUpdated when data changes
     */
    currentEmbedId?: string;
    
    /**
     * Callback when embed data is updated (e.g., during streaming)
     * Called with decoded content when the embed is updated
     * Similar to UnifiedEmbedPreview's onEmbedDataUpdated
     */
    onEmbedDataUpdated?: (data: { status: string; decodedContent: Record<string, unknown>; results?: unknown[] }) => void;
    
    /* ============================================
       Chat Toggle Props (for side-by-side mode)
       ============================================ */
    
    /**
     * Whether to show the "chat" button to restore chat visibility
     * Only shown when chat is hidden (forceOverlayMode is true on ultra-wide screens)
     */
    showChatButton?: boolean;
    
    /**
     * Callback when user clicks the "chat" button to restore chat visibility
     * This toggles forceOverlayMode back to false in ActiveChat
     */
    onShowChat?: () => void;

    /**
     * Skip the defensive initial scroll reset when a deep link target is going
     * to scroll itself into view after mount.
     */
    skipInitialScrollReset?: boolean;

    /* ============================================
       PII Toggle Props (for sensitive data masking)
       ============================================ */

    /**
     * Whether to show the PII hide/show toggle button in the top bar.
     * Only shown when the embed content contains sensitive PII data.
     */
    showPIIToggle?: boolean;

    /**
     * Whether PII originals are currently revealed (true = sensitive data visible).
     * Controls the active/inactive visual state of the toggle button.
     */
    piiRevealed?: boolean;

    /**
     * Callback when user clicks the PII toggle button.
     * The parent component is responsible for updating piiRevealed state.
     */
    onTogglePII?: () => void;

    /** Show a pre-send action that restores original PII into the draft embed. */
    showPIIIncludeOriginal?: boolean;

    /** Callback when user chooses to include original PII in this draft embed. */
    onIncludeOriginalPII?: () => void;

    /* ============================================
       Preview Toggle Props (for markdown/HTML render)
       ============================================ */

    /** Whether to show the preview/render toggle button in the top bar. */
    showPreview?: boolean;

    /** Whether to show the code run button in the top bar. */
    showRun?: boolean;

    /** Whether code execution is currently active (highlights the run button). */
    runActive?: boolean;

    /** Whether preview mode is currently active (highlights the button). */
    previewActive?: boolean;

    /** Callback when user clicks the preview toggle button. */
    onTogglePreview?: () => void;
  }
  
  let {
    testId = 'embed-fullscreen-overlay',
    closeTestId = 'embed-minimize',
    appId,
    skillId,
    onClose,
    onEdit,
    onEnhance,
    enhanceState,
    enhanceError,
    enhanceUnavailableReason,
    editActive = false,
    editBusy = false,
    editToggleOnly = false,
    editPlacement = 'share',
    onOpenInProject,
    openInProjectLabel,
    editTestId = 'embed-edit-button',
    editLabel,
    reportInMore = false,
    showEmbedUtilities = true,
    contentBackgroundColor,
    closeOnChatSelection = fullscreenLifetime?.closeOnChatSelection ?? true,
    owningChatId,
    onCopy,
    onDownload,
    onImport,
    isImporting = false,
    downloadHref = null,
    downloadFilename = 'download',
    downloadLabel,
    onDownloadPdf,
    onCalendar,
    onRun,
    onShare,
    showShare = true,
    content,
    fixedBottom,
    headerKind,
    followupSubmit,
    followupSubmitting,
    floatingBottom = false,
    contentLayout = 'default',
    embedHeaderContent,
    headerPrimaryAction,
    escapeScope,
    headerActions,
    headerActionCount = 1,
    embedHeaderCta,
    // Embed header props
    embedHeaderTitle = '',
    embedHeaderTitleTestId,
    readingTitleVisible,
    embedHeaderSubtitle = '',
    embedHeaderPresentation = 'embed',
    embedHeaderCompact = false,
    embedHeaderIconInteractive = true,
    embedHeaderEyebrow = '',
    embedHeaderFooter = '',
    embedHeaderProviders = [],
    embedHeaderProvenance = '',
    embedHeaderFaviconUrl,
    embedHeaderFaviconIsCircular = false,
    skillIconName = '',
    decorationIconName,
    appIconName = '',
    showSkillIcon = true,
    // Child embed loading props
    embedIds,
    childEmbedTransformer,
    legacyResults,
    // Embed navigation props
    hasPreviousEmbed = false,
    hasNextEmbed = false,
    onNavigatePrevious,
    onNavigateNext,
    // Child embed loading callback
    onChildrenLoaded,
    // Auto-open child embed props (inline badge click → child overlay)
    initialChildEmbedId,
    onAutoOpenChild,
    // Embed data update props
    currentEmbedId,
    onEmbedDataUpdated,
    // Chat toggle props (for side-by-side mode)
    showChatButton = false,
    onShowChat,
    skipInitialScrollReset = false,
    // PII toggle props (for sensitive data masking)
    showPIIToggle = false,
    piiRevealed = false,
    onTogglePII,
    showPIIIncludeOriginal = false,
    onIncludeOriginalPII,
    // Preview toggle props (for markdown/HTML render)
    showPreview = false,
    showRun = false,
    runActive = false,
    previewActive = false,
    onTogglePreview
  }: Props = $props();
  
  // ============================================
  // Child Embed Loading State
  // ============================================
  
  /** Loaded child embeds (transformed if transformer provided) */
  let loadedChildren = $state<unknown[]>([]);
  
  /** Guard: prevent auto-open from firing more than once per mount */
  let _autoOpenChildFired = $state(false);
  
  /** Whether child embeds are currently being loaded */
  let isLoadingChildren = $state(false);
  let childLoadGeneration = 0;
  let lastChildLoadKey = '';
  let isDestroyed = false;
  let childRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let finishChildRetry: (() => void) | undefined;

  function cancelChildRetry() {
    clearTimeout(childRetryTimer);
    finishChildRetry?.();
    finishChildRetry = undefined;
    childRetryTimer = undefined;
  }

  function parseChildEmbedIds(): string[] {
    if (typeof embedIds === 'string' && embedIds.trim()) {
      return embedIds.split('|').map((id) => id.trim()).filter(Boolean);
    }
    if (Array.isArray(embedIds)) {
      return embedIds.map((id) => id.trim()).filter(Boolean);
    }
    return [];
  }

  function getChildLoadKey(): string {
    return parseChildEmbedIds().join('|');
  }

  function isCurrentChildLoad(generation: number): boolean {
    return !isDestroyed && !isClosing && generation === childLoadGeneration;
  }
  
  /**
   * Load child embeds from embedStore
   * Parses embedIds, fetches each embed, decodes TOON content, and optionally transforms
   */
  async function loadChildEmbeds() {
    const generation = ++childLoadGeneration;
    cancelChildRetry();
    const embedIdList = parseChildEmbedIds();
    const loadKey = embedIdList.join('|');
    lastChildLoadKey = loadKey;
    
    // If no embed IDs, skip loading (use legacyResults if provided)
    if (embedIdList.length === 0) {
      console.debug('[UnifiedEmbedFullscreen] ⚠️ No embedIds to load - checking why:', {
        appId,
        skillId,
        embedIdsProp: embedIds,
        embedIdsPropType: typeof embedIds,
        embedIdsPropLength: Array.isArray(embedIds) ? embedIds.length : (typeof embedIds === 'string' ? embedIds.length : 0),
        legacyResultsCount: legacyResults?.length || 0
      });
      if (isCurrentChildLoad(generation)) {
        loadedChildren = [];
        isLoadingChildren = false;
        onChildrenLoaded?.([]);
      }
      return;
    }
    
    isLoadingChildren = true;
    console.debug('[UnifiedEmbedFullscreen] Loading child embeds:', {
      appId,
      skillId,
      embedIdCount: embedIdList.length
    });
    
    async function loadOneChildEmbed(childEmbedId: string): Promise<unknown | null> {
      try {
        if (!isCurrentChildLoad(generation)) return null;
        // Fetch embed using resolveEmbed which checks BOTH:
        // - Regular embedStore (for encrypted user embeds)
        // - exampleChatStore (for cleartext demo chat embeds)
        // This is critical for demo chats where embeds are stored separately.
        const embedData = await resolveEmbed(childEmbedId, { chatId: sourceChatId });
        if (!isCurrentChildLoad(generation)) return null;
        if (!embedData) {
          console.warn('[UnifiedEmbedFullscreen] Child embed not found:', childEmbedId);
          return null;
        }
        
        // Decode TOON content if needed
        // decodedContent starts as string (TOON-encoded) and gets decoded to object
        let decodedContent: Record<string, unknown> | null = null;
        
        if (typeof embedData.content === 'string') {
          decodedContent = await decodeToonContent(embedData.content);
        } else if (typeof embedData.content === 'object' && embedData.content !== null) {
          // Content might already be decoded (e.g., from demo embeds)
          decodedContent = embedData.content as Record<string, unknown>;
        }
        if (!isCurrentChildLoad(generation)) return null;
        
        if (!decodedContent) {
          console.warn('[UnifiedEmbedFullscreen] Failed to decode child embed content:', childEmbedId);
          return null;
        }
        
        // Transform or create raw ChildEmbed
        if (childEmbedTransformer) {
          // Use custom transformer
          return childEmbedTransformer(childEmbedId, decodedContent);
        } else {
          // Return raw embed data object
          return {
            embed_id: childEmbedId,
            content: decodedContent,
            embed_type: embedData.type // Use 'type' from EmbedData (not 'embed_type')
          };
        }
      } catch (error) {
        console.error('[UnifiedEmbedFullscreen] Error loading child embed:', childEmbedId, error);
        return null;
      }
    }

    // One bounded loader owns search hydration. Publish available cards without
    // repeating successful work; missing streamed children retry inside the pane.
    // Keep completion callbacks final-only: consumers can backfill stored metadata.
    // A visitor's link opens while the app still settles its sign-in state. Reads refused meanwhile are repeated.
    const retryLimit = !get(authStore).isAuthenticated
      || (appId === 'web' && skillId === 'search') || (appId === 'hosting' && skillId === 'search_domains')
      ? CHILD_EMBED_RETRY_LIMIT : 0;
    const children = await loadChildrenWithRetry({
      ids: embedIdList,
      concurrency: CHILD_EMBED_LOAD_CONCURRENCY,
      retryLimit,
      load: loadOneChildEmbed,
      isCurrent: () => isCurrentChildLoad(generation),
      onProgress: (loaded) => { loadedChildren = loaded; },
      wait: () => new Promise<void>((resolve) => {
        finishChildRetry = resolve;
        childRetryTimer = setTimeout(() => {
          finishChildRetry = undefined;
          childRetryTimer = undefined;
          resolve();
        }, CHILD_EMBED_RETRY_DELAY_MS);
      }),
    });
    
    if (!isCurrentChildLoad(generation) || children === null) return;
    loadedChildren = children;
    isLoadingChildren = false;
    console.debug('[UnifiedEmbedFullscreen] Finished loading', children.length, 'child embeds');

    // Notify parent component that children finished loading (e.g. for map initialization)
    onChildrenLoaded?.(children);
    
    // Auto-open a specific child embed if initialChildEmbedId was set (inline badge click).
    // Fires at most once (guarded by _autoOpenChildFired) to prevent re-opening after close.
    if (initialChildEmbedId && onAutoOpenChild && !_autoOpenChildFired && children.length > 0) {
      const idx = children.findIndex((child: unknown) => {
        if (child && typeof child === 'object' && 'embed_id' in child) {
          return (child as { embed_id: string }).embed_id === initialChildEmbedId;
        }
        return false;
      });
      if (idx >= 0) {
        _autoOpenChildFired = true;
        console.debug('[UnifiedEmbedFullscreen] Auto-opening child overlay for initialChildEmbedId:', initialChildEmbedId, 'at index', idx);
        onAutoOpenChild(idx, children);
      } else {
        console.warn(
          '[UnifiedEmbedFullscreen] initialChildEmbedId not found in loaded children:',
          initialChildEmbedId,
          'available embed_ids:',
          children
            .filter((c: unknown): c is { embed_id: string } => !!c && typeof c === 'object' && 'embed_id' in c)
            .map((c) => c.embed_id)
        );
      }
    }
  }
  
  // ============================================
  // Embed Data Update Subscription (for reactive updates during streaming)
  // ============================================
  
  /** Event listener for embed updates - stored for cleanup */
  let embedUpdateListener: ((e: CustomEvent) => void) | null = null;
  
  /**
   * Handle embed updates from chatSyncService
   * When an embedUpdated event fires for the current embed ID, refetch data from store
   * and notify the parent component via onEmbedDataUpdated callback
   */
  function handleEmbedUpdate(event: CustomEvent) {
    // Check if this update is for our embed
    const { embed_id, contentRef, status: newStatus } = event.detail;
    const matchesEmbedId = embed_id === currentEmbedId;
    const matchesContentRef = contentRef === `embed:${currentEmbedId}`;
    
    if (!matchesEmbedId && !matchesContentRef) {
      return;
    }
    
    console.debug(`[UnifiedEmbedFullscreen] 🔄 Received embedUpdated for ${currentEmbedId}:`, {
      newStatus,
      embed_id,
      contentRef
    });
    
    // Refetch from store to get full data and notify parent component
    refetchCurrentEmbed();
  }
  
  /**
   * Refetch current embed data from the store and notify parent via callback
   * This ensures we have the latest data after an update during streaming
   * 
   * NOTE: Uses resolveEmbed() which checks BOTH:
   * - Regular embedStore (for encrypted user embeds)
   * - exampleChatStore (for cleartext demo chat embeds)
   * This is critical for demo chats where embeds are stored separately.
   */
  async function refetchCurrentEmbed() {
    if (!currentEmbedId || !onEmbedDataUpdated) {
      return;
    }
    
    try {
      const embedData = await resolveEmbed(currentEmbedId, { chatId: sourceChatId });
      if (isDestroyed || isClosing) return;
      if (!embedData) {
        console.warn(`[UnifiedEmbedFullscreen] Embed not found in store: ${currentEmbedId}`);
        return;
      }
      
      console.debug(`[UnifiedEmbedFullscreen] Refetched data from store for ${currentEmbedId}:`, {
        status: embedData.status,
        hasContent: !!embedData.content
      });
      
      // Decode TOON content if needed
      // decodedContent starts as string (TOON-encoded) and gets decoded to object
      let decodedContent: Record<string, unknown> | null = null;
      if (typeof embedData.content === 'string') {
        decodedContent = await decodeToonContent(embedData.content);
      } else if (typeof embedData.content === 'object' && embedData.content !== null) {
        // Content might already be decoded (e.g., from demo embeds)
        decodedContent = embedData.content as Record<string, unknown>;
      }
      
      // Notify parent component with decoded content and results
      // Results are extracted from the decoded content (embed_ids field)
      if (decodedContent && !isDestroyed && !isClosing) {
        onEmbedDataUpdated({
          status: embedData.status || 'processing',
          decodedContent: decodedContent,
          results: (decodedContent?.results as unknown[]) || undefined
        });
      }
    } catch (error) {
      console.error(`[UnifiedEmbedFullscreen] Error refetching from store for ${currentEmbedId}:`, error);
    }
  }
  
  /**
   * Context object passed to content snippet
   * Contains loaded children and loading state
   */
  let childEmbedContext = $derived<ChildEmbedContext>({
    children: loadedChildren,
    isLoadingChildren,
    legacyResults
  });
  
  // DEBUG: Log when content snippet is missing - this helps identify which embed is broken
  $effect(() => {
    if (!content) {
      console.error('[UnifiedEmbedFullscreen] MISSING content snippet! This will cause rendering issues.', {
        appId,
        skillId,
        embedHeaderTitle
      });
    }
  });
  
  function finishClose() {
    if (closeCompleted || isDestroyed) return;
    closeCompleted = true;
    clearTimeout(closeFallback);
    onClose();
  }

  function handleCloseTransitionEnd(event: TransitionEvent) {
    if (event.target === event.currentTarget && event.propertyName === 'transform' && isClosing) {
      finishClose();
    }
  }

  // Split movement is owned by ActiveChat. Overlay movement completes on its
  // actual transition end, with a cleanup-only fallback for interrupted CSS.
  function handleClose() {
    // Prevent double-close
    if (isClosing) return;
    const wasVisible = isAnimatingIn;
    isClosing = true;
    cancelChildRetry();
    
    // Toggle animation state to trigger CSS transition (scale down + fade out)
    isAnimatingIn = false;
    
    if (!wasVisible || workspace?.isSplitPane || (!!currentEmbedId && workspace?.presentedEmbedId === currentEmbedId) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishClose();
    } else {
      closeFallback = setTimeout(finishClose, CLOSE_FALLBACK_MS);
    }
  }
  
  /**
   * Built-in share handler: opens the share settings panel for this embed.
   * If a custom onShare handler is provided by the parent, it delegates to that.
   * Otherwise, it uses appId, skillId, and currentEmbedId to construct the
   * embed share context automatically. This avoids duplicating the same share
   * boilerplate in every fullscreen component.
   */
  async function handleShare() {
    // Delegate to custom handler if provided
    if (onShare) {
      onShare();
      return;
    }
    
    // Built-in share: requires currentEmbedId to generate an encrypted share link
    if (!currentEmbedId) {
      console.debug('[UnifiedEmbedFullscreen] Share action skipped - no currentEmbedId available');
      return;
    }
    
    try {
      console.debug('[UnifiedEmbedFullscreen] Opening share settings for embed:', {
        embedId: currentEmbedId,
        appId,
        skillId
      });
      
      // Import navigateToSettings dynamically (only needed on share click)
      const { navigateToSettings } = await import('../../stores/settingsNavigationStore');
      
      // Build embed context with available metadata
      const embedContext: Record<string, unknown> = {
        type: `${appId}_${skillId || 'embed'}`,
        embed_id: currentEmbedId
      };
      
      // Store embed context on window for SettingsShare to pick up
      (window as unknown as { __embedShareContext?: unknown }).__embedShareContext = embedContext;
      
      // Build a translation key for the share title (e.g., 'settings.share.share_images_generate')
      const shareTranslationKey = `settings.share.share_${appId}_${skillId || 'embed'}`;
      const shareTitle = `Share ${appId} ${skillId || 'embed'}`;
      
      // Navigate to share settings
      navigateToSettings('shared/share', shareTitle, 'share', shareTranslationKey);
      
      // CRITICAL: Set settingsMenuVisible FIRST so the Settings component syncs
      // its local isMenuVisible state and sets the grace period for the
      // click-outside handler. Without this, on mobile the tap event that
      // triggered this share handler will bubble to the document click-outside
      // handler, which sees the click originated outside the settings DOM and
      // immediately closes the panel.
      settingsMenuVisible.set(true);
      
      // Also open via panelState for consistency
      panelState.openSettings();
      
      // Wait for store update to propagate and DOM to update before setting
      // the deep link. This ensures the Settings component's effect has time
      // to sync isMenuVisible and the menu is actually visible in the DOM.
      await tick();
      await new Promise(resolve => setTimeout(resolve, 100));
      
      // Set deep link AFTER the menu is open to ensure proper navigation
      settingsDeepLink.set('shared/share');
      
      console.debug('[UnifiedEmbedFullscreen] Opened share settings for embed');
    } catch (error) {
      console.error('[UnifiedEmbedFullscreen] Error opening share settings:', error);
    }
  }
  
  // Handle copy action - copies text version of embed to clipboard
  function handleCopy() {
    if (onCopy) {
      onCopy();
    } else {
      console.debug('[UnifiedEmbedFullscreen] Copy action (no handler provided)');
    }
  }
  
  // Handle download action - downloads the embed
  function handleDownload() {
    if (onDownload) {
      onDownload();
    } else {
      console.debug('[UnifiedEmbedFullscreen] Download action (no handler provided)');
    }
  }

    function handleCalendar() {
      if (onCalendar) {
        onCalendar();
      } else {
        console.debug('[UnifiedEmbedFullscreen] Calendar action (no handler provided)');
      }
    }

    function handleRun() {
      if (onRun) {
        onRun();
      } else {
        console.debug('[UnifiedEmbedFullscreen] Run action (no handler provided)');
      }
    }

  /**
   * Deep-link from the embed header icon to the app-store skill settings page.
   * Falls back to the app page when skillId is unavailable.
   *
   * Virtual embed types (e.g. "sheets", "docs" as direct embed) have an appId
   * that does NOT correspond to a real app in appsMetadata. For those, we link
   * to the app_store root instead of a non-existent app page.
   */
  async function handleEmbedHeaderIconClick() {
    try {
      const { navigateToSettings } = await import('../../stores/settingsNavigationStore');
      const { appsMetadata } = await import('../../data/appsMetadata');

      // Check if the appId corresponds to a real registered app.
      // Virtual embed types (sheets, docs-as-embed, etc.) won't have an entry.
      const isRealApp = appId in appsMetadata;

      let targetPath: string;
      if (isRealApp && skillId) {
        // Real app with a specific skill → deep-link to the skill settings page
        targetPath = `apps/${appId}/skill/${skillId}`;
      } else if (isRealApp) {
        // Real app, no specific skill → app details page
        targetPath = `apps/${appId}`;
      } else {
        // Virtual/direct embed type (e.g. "sheets") -> Apps root
        targetPath = 'app_store';
      }

      navigateToSettings(targetPath, 'Apps', appId || 'app_store');
      settingsMenuVisible.set(true);
      panelState.openSettings();

      await tick();
      await new Promise(resolve => setTimeout(resolve, 100));

      settingsDeepLink.set(targetPath);
      console.debug('[UnifiedEmbedFullscreen] Opened settings deep-link from header icon:', targetPath);
    } catch (error) {
      console.error('[UnifiedEmbedFullscreen] Failed to open settings from header icon:', error);
    }
  }
  
  // Handle navigate to previous embed
  function handleNavigatePrevious() {
    if (onNavigatePrevious && hasPreviousEmbed) {
      console.debug('[UnifiedEmbedFullscreen] Navigating to previous embed');
      onNavigatePrevious();
    }
  }
  
  // Handle navigate to next embed
  function handleNavigateNext() {
    if (onNavigateNext && hasNextEmbed) {
      console.debug('[UnifiedEmbedFullscreen] Navigating to next embed');
      onNavigateNext();
    }
  }
  
  // Handle show chat action - restores chat visibility in side-by-side mode
  // Called when user clicks the "chat" button to toggle back to side-by-side layout
  function handleShowChatClick() {
    if (onShowChat) {
      console.debug('[UnifiedEmbedFullscreen] Show chat button clicked - restoring chat visibility');
      onShowChat();
    } else {
      console.debug('[UnifiedEmbedFullscreen] Show chat action (no handler provided)');
    }
  }
  
  const compactHeader = $derived(embedHeaderPresentation !== 'apps' &&
    (headerKind ?? (typeof embedPresentation === 'string' ? embedPresentation : embedPresentation?.presentation) ?? 'content') === 'content');

  // Handle report issue action - opens settings with report issue page
  // The SettingsReportIssue component will auto-generate the embed share URL
  async function handleReportIssue() {
    console.debug('[UnifiedEmbedFullscreen] Opening report issue settings');
    
    // Open settings menu
    panelState.openSettings();
    
    // Wait for settings to open, then navigate to report issue page
    await new Promise(resolve => setTimeout(resolve, 100));
    
    // Set deep link to report issue page
    // SettingsReportIssue will auto-generate the embed share URL from activeEmbedStore
    settingsDeepLink.set('report_issue');
    
    console.debug('[UnifiedEmbedFullscreen] Report issue settings opened');
  }
  
  // Close fullscreen when user switches to a different chat
  function handleChatSelected(event: Event) {
    if (!closeOnChatSelection || isDestroyed) return;
    const detail = (event as CustomEvent<{ chatId?: unknown; chat?: { chat_id?: unknown } }>).detail;
    const selectedId = detail?.chatId ?? detail?.chat?.chat_id;
    if (!chatSelectionClosesFullscreen(selectedId, fullscreenOwnerChatId(owningChatId, activeChatIdAtOpen, sourceChatId))) return;
    console.debug('[UnifiedEmbedFullscreen] Chat selected, closing fullscreen');
    onClose(); // Close immediately without animation for smoother UX
  }
  
  onMount(() => {
    // Listen for chat selection events to close fullscreen
    window.addEventListener('globalChatSelected', handleChatSelected);

    // Warn loudly if share is visible but no embed ID was provided — share will silently no-op.
    // Every fullscreen component MUST pass currentEmbedId. If this fires, trace the call stack
    // back to the *EmbedFullscreen component and add currentEmbedId={embedId} to its
    // UnifiedEmbedFullscreen (or EntryWithMapTemplate) call.
    if (showShare && !currentEmbedId && !onShare) {
      console.warn(
        `[UnifiedEmbedFullscreen] Missing currentEmbedId for appId="${appId}" skillId="${skillId}". ` +
        'Share button will not work. Pass currentEmbedId={embedId} to this component.'
      );
    }
    
    // Subscribe to embed updates if currentEmbedId is provided
    // This enables reactive updates during streaming
    if (currentEmbedId && onEmbedDataUpdated) {
      console.debug(`[UnifiedEmbedFullscreen] Subscribing to embedUpdated for ${currentEmbedId}`);
      embedUpdateListener = handleEmbedUpdate;
      // Type-safe event listener subscription
      const service = chatSyncService as unknown as { 
        addEventListener: (type: string, listener: (e: CustomEvent) => void) => void 
      };
      service.addEventListener('embedUpdated', embedUpdateListener);
      
      // Initial fetch to ensure we have the latest data
      if (workspace?.resolvedEmbedId !== currentEmbedId) refetchCurrentEmbed();
    }
    
    // Load child embeds if embedIds is provided
    if (embedIds) {
      loadChildEmbeds();
    }

    // Trigger opening animation.
    // Also reset scroll to top: on mobile, browsers can initialise a scrollable
    // container at a non-zero offset (e.g. after keyboard events), which would
    // hide the gradient header banner that is now part of the scrollable flow.
    //
    // Scale-up from the preview card origin.
    if (workspace?.isSplitPane || (!!currentEmbedId && workspace?.presentedEmbedId === currentEmbedId) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      isAnimatingIn = true;
    } else requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (isDestroyed || isClosing) return;
        isAnimatingIn = true;
        if (contentAreaElement && !skipInitialScrollReset) {
          contentAreaElement.scrollTop = 0;
        }
      });
    });
  });

  // Defensive: re-trigger loadChildEmbeds when embedIds changes from undefined to a value.
  // This guards against Svelte 5 timing issues where a parent component routes embedIds
  // through $state(undefined) → $effect → $derived, making it undefined at mount time.
  $effect(() => {
    const loadKey = getChildLoadKey();
    if (loadKey && loadKey !== lastChildLoadKey && !isLoadingChildren) {
      loadChildEmbeds();
    }
  });

  onDestroy(() => {
    isDestroyed = true;
    clearTimeout(closeFallback);
    cancelChildRetry();
    childLoadGeneration += 1;
    window.removeEventListener('globalChatSelected', handleChatSelected);
    
    // Clean up embed update listener
    if (embedUpdateListener) {
      const service = chatSyncService as unknown as { 
        removeEventListener: (type: string, listener: (e: CustomEvent) => void) => void 
      };
      service.removeEventListener('embedUpdated', embedUpdateListener);
      embedUpdateListener = null;
    }
  });

  // ============================================
  // Search Text Highlighting (in embed fullscreen)
  // ============================================

  let isAdminUser = $derived($userProfile.is_admin === true);

  async function handleToggleEmbedDebug(): Promise<void> {
    await chatDebugStore.toggle();
  }

  let debugEmbedCopied = $state(false);
  let debugEmbedCopyTimer: ReturnType<typeof setTimeout> | null = null;

  function copyDebugEmbedText(): void {
    const text = $chatDebugStore.embedReport;
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      debugEmbedCopied = true;
      if (debugEmbedCopyTimer) clearTimeout(debugEmbedCopyTimer);
      debugEmbedCopyTimer = setTimeout(() => { debugEmbedCopied = false; }, 2000);
    });
  }

  // Debug mode for embeds: run window.debug.embed and show its output in fullscreen.
  $effect(() => {
    const debugActive = $chatDebugStore.rawTextMode;
    const isAdmin = $userProfile.is_admin === true;

    if (!showEmbedUtilities || !debugActive || !isAdmin) {
      lastDebugEmbedInspectionId = null;
      return;
    }

    if (!currentEmbedId) return;
    if (lastDebugEmbedInspectionId === currentEmbedId) return;

    lastDebugEmbedInspectionId = currentEmbedId;
    void chatDebugStore.runEmbedDebug(currentEmbedId);
  });

  /** Reference to the scrollable content area — TreeWalker is rooted here */
  let contentAreaElement = $state<HTMLElement | undefined>(undefined);

  /**
   * Search text highlighting for embed fullscreen.
   * When search is open and has a query, walks all text nodes inside the .content-area
   * and wraps matches in <mark class="search-match"> elements (same as ChatMessage).
   *
   * Embed content often loads asynchronously (markdown-it, highlight.js, etc.), so we
   * use a MutationObserver to re-apply highlights whenever child nodes change. The observer
   * is debounced with requestAnimationFrame to avoid excessive re-runs on rapid DOM mutations.
   */
  $effect(() => {
    const query = $searchTextHighlightStore;
    const container = contentAreaElement;
    let observer: MutationObserver | null = null;
    let hasScrolledToFirstMatch = false;
    const observerOptions = { childList: true, subtree: true, characterData: true };

    function removeExistingMarks(el: HTMLElement) {
      const marks = Array.from(el.querySelectorAll('mark.search-match'));
      for (const mark of marks) {
        const parent = mark.parentNode;
        if (parent) {
          parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
          parent.normalize();
        }
      }
    }

    // Normalize text for highlight matching — mirrors backend _normalize_for_quote_comparison.
    // Converts typographic variants (ellipsis, smart quotes, dashes) to ASCII equivalents
    // so quotes that passed backend verification also match the rendered snippet text.
    function normalizeForSearch(text: string): string {
      return normalizeTextWithOffsets(text).normalizedText.trim();
    }

    function normalizeTextWithOffsets(text: string): { normalizedText: string; startOffsets: number[]; endOffsets: number[] } {
      const translated: Array<{ char: string; startOffset: number; endOffset: number }> = [];
      let normalizedText = '';
      const startOffsets: number[] = [];
      const endOffsets: number[] = [];

      for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        const replacement = char === '…'
          ? '...'
          : /[‘’‚‛]/.test(char)
            ? "'"
            : /[“”„‟]/.test(char)
              ? '"'
              : /[–—―]/.test(char)
                ? '-'
                : /[\u00A0\u2007\u202F\u2009\s]/.test(char)
                  ? ' '
                  : char.toLowerCase();

        for (const replacementChar of replacement) {
          translated.push({ char: replacementChar, startOffset: i, endOffset: i + 1 });
        }
      }

      let previousWasWhitespace = false;

      for (let i = 0; i < translated.length; i += 1) {
        const { char, startOffset, endOffset } = translated[i];
        if (char === '-' && translated[i + 1]?.char === '-') {
          normalizedText += '-';
          startOffsets.push(startOffset);
          endOffsets.push(translated[i + 1].endOffset);
          previousWasWhitespace = false;
          i += 1;
          continue;
        }

        if (char === ' ') {
          if (previousWasWhitespace) continue;
          previousWasWhitespace = true;
        } else {
          previousWasWhitespace = false;
        }

        normalizedText += char;
        startOffsets.push(startOffset);
        endOffsets.push(endOffset);
      }

      return { normalizedText, startOffsets, endOffsets };
    }

    function getTextBoundaryElement(textNode: Text): Element | null {
      return textNode.parentElement?.closest(
        'address,article,aside,blockquote,dd,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,tbody,td,tfoot,th,thead,tr,ul',
      ) ?? null;
    }

    function applyHighlights(el: HTMLElement, q: string) {
      if (!el.isConnected) return;
      observer?.disconnect();

      try {
        removeExistingMarks(el);
        if (!q || !q.trim()) return;

        const lowerQuery = normalizeForSearch(q);
        if (!lowerQuery) return;

        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null);
        const textNodes: Text[] = [];
        const textNodesAfterLineBreak = new WeakSet<Text>();
        let node: Node | null;
        let pendingLineBreak = false;
        while ((node = walker.nextNode())) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if ((node as Element).tagName === 'BR') pendingLineBreak = true;
            continue;
          }

          // Skip aria-hidden elements (e.g. doc page-break spacers, line number columns)
          let ancestor = node.parentElement;
          let skip = false;
          while (ancestor && ancestor !== el) {
            if (ancestor.getAttribute('aria-hidden') === 'true') { skip = true; break; }
            ancestor = ancestor.parentElement;
          }
          if (!skip) {
            const textNode = node as Text;
            if (pendingLineBreak) textNodesAfterLineBreak.add(textNode);
            textNodes.push(textNode);
            pendingLineBreak = false;
          }
        }

        const segments: Array<{
          textNode: Text;
          normalizedStart: number;
          normalizedEnd: number;
          startOffsets: number[];
          endOffsets: number[];
        }> = [];
        let normalizedContent = '';

        let previousTextNode: Text | null = null;
        for (const textNode of textNodes) {
          const textContent = textNode.textContent || '';
          let { normalizedText, startOffsets, endOffsets } = normalizeTextWithOffsets(textContent);
          if (!normalizedText) continue;

          if (
            previousTextNode
            && (
              getTextBoundaryElement(previousTextNode) !== getTextBoundaryElement(textNode)
              || textNodesAfterLineBreak.has(textNode)
            )
            && !normalizedContent.endsWith(' ')
            && !normalizedText.startsWith(' ')
          ) {
            normalizedContent += ' ';
          }

          if (normalizedContent.endsWith(' ') && normalizedText.startsWith(' ')) {
            const firstNonSpaceIndex = normalizedText.search(/[^ ]/);
            if (firstNonSpaceIndex === -1) {
              previousTextNode = textNode;
              continue;
            }
            normalizedText = normalizedText.slice(firstNonSpaceIndex);
            startOffsets = startOffsets.slice(firstNonSpaceIndex);
            endOffsets = endOffsets.slice(firstNonSpaceIndex);
          }

          const normalizedStart = normalizedContent.length;
          normalizedContent += normalizedText;
          segments.push({
            textNode,
            normalizedStart,
            normalizedEnd: normalizedContent.length,
            startOffsets,
            endOffsets,
          });
          previousTextNode = textNode;
        }

        if (normalizedContent.indexOf(lowerQuery) === -1) return;

        const rangesByNode = new Map<Text, Array<{ start: number; end: number }>>();
        const findSegmentIndex = (normalizedIndex: number) => {
          let low = 0;
          let high = segments.length - 1;
          while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            const segment = segments[mid];
            if (normalizedIndex < segment.normalizedStart) {
              high = mid - 1;
            } else if (normalizedIndex >= segment.normalizedEnd) {
              low = mid + 1;
            } else {
              return mid;
            }
          }
          return -1;
        };

        let searchFrom = 0;
        while (searchFrom < normalizedContent.length) {
          const idx = normalizedContent.indexOf(lowerQuery, searchFrom);
          if (idx === -1) break;
          const endIdx = idx + lowerQuery.length - 1;
          const startSegmentIndex = findSegmentIndex(idx);
          const endSegmentIndex = findSegmentIndex(endIdx);
          if (startSegmentIndex === -1 || endSegmentIndex === -1) break;
          const startSegment = segments[startSegmentIndex];
          const endSegment = segments[endSegmentIndex];
          for (let segmentIndex = startSegmentIndex; segmentIndex <= endSegmentIndex; segmentIndex += 1) {
            const segment = segments[segmentIndex];
            const textLength = segment.textNode.textContent?.length ?? 0;
            const rangeStart = segment === startSegment
              ? segment.startOffsets[idx - segment.normalizedStart]
              : 0;
            const rangeEnd = segment === endSegment
              ? segment.endOffsets[endIdx - segment.normalizedStart]
              : textLength;
            if (rangeEnd <= rangeStart) continue;
            const ranges = rangesByNode.get(segment.textNode) ?? [];
            ranges.push({ start: rangeStart, end: rangeEnd });
            rangesByNode.set(segment.textNode, ranges);
          }

          searchFrom = idx + lowerQuery.length;
        }

        for (const textNode of [...textNodes].reverse()) {
          const ranges = rangesByNode.get(textNode);
          if (!ranges?.length) continue;
          const textContent = textNode.textContent || '';
          const sortedRanges = [...ranges].sort((a, b) => a.start - b.start);

          const fragment = document.createDocumentFragment();
          let lastIdx = 0;
          for (const range of sortedRanges) {
            if (range.start < lastIdx) continue;
            if (range.start > lastIdx) {
              fragment.appendChild(document.createTextNode(textContent.slice(lastIdx, range.start)));
            }
            const mark = document.createElement('mark');
            mark.className = 'search-match';
            mark.textContent = textContent.slice(range.start, range.end);
            fragment.appendChild(mark);
            lastIdx = range.end;
          }

          if (lastIdx < textContent.length) {
            fragment.appendChild(document.createTextNode(textContent.slice(lastIdx)));
          }

          textNode.parentNode?.replaceChild(fragment, textNode);
        }

        const firstMatch = el.querySelector('mark.search-match') as HTMLElement | null;
        if (firstMatch && !hasScrolledToFirstMatch) {
          hasScrolledToFirstMatch = true;
          firstMatch.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        }
      } finally {
        if (observer && el.isConnected) observer.observe(el, observerOptions);
      }
    }

    if (!container) return;

    if (!query || !query.trim()) {
      removeExistingMarks(container);
      return;
    }

    // Apply highlights immediately (covers content already in DOM)
    let rafHandle: number | null = null;
    rafHandle = requestAnimationFrame(() => {
      applyHighlights(container, query);
    });

    // MutationObserver: re-apply highlights when embed content loads/changes asynchronously
    // (e.g. markdown-it, highlight.js, or async embed child loading updating the DOM).
    // Debounce via rAF to avoid excessive re-runs on rapid DOM mutations.
    let mutationRafHandle: number | null = null;
    observer = new MutationObserver(() => {
      if (mutationRafHandle !== null) return; // already pending
      mutationRafHandle = requestAnimationFrame(() => {
        mutationRafHandle = null;
        applyHighlights(container, query);
      });
    });
    observer.observe(container, observerOptions);

    return () => {
      if (rafHandle !== null) cancelAnimationFrame(rafHandle);
      if (mutationRafHandle !== null) cancelAnimationFrame(mutationRafHandle);
      observer?.disconnect();
      if (container.isConnected) removeExistingMarks(container);
    };
  });

</script>

<svelte:window onkeydown={(event) => {
  if (event.key !== 'Escape' || !isAnimatingIn || event.defaultPrevented) return;
  if (escapeScope?.consume()) { event.preventDefault(); return; }
  handleClose();
}} />

<div
  class="unified-embed-fullscreen-overlay"
  style:--embed-content-background={contentBackgroundColor ?? 'var(--color-grey-20)'}
  class:animating-in={isAnimatingIn}
  class:host-presented={(!!currentEmbedId && workspace?.presentedEmbedId === currentEmbedId)}
  data-testid={testId}
  class:compact-header={compactHeader}
  data-embed-shell="shared"
  data-header-kind={compactHeader ? 'content' : 'execution'}
  ontransitionend={handleCloseTransitionEnd}
>
  <div class="fullscreen-container">
    {#snippet compactIdentity()}
      <CompactEmbedIdentity {appId} {appIconName} title={embedHeaderTitle} subtitle={embedHeaderSubtitle}
        titleTestId={embedHeaderTitleTestId} titleVisible={readingTitleVisible ?? true}
        readingTitle={readingTitleVisible !== undefined} />
    {/snippet}
    {#snippet compactHeaderActions()}
      {@render headerActions?.()}
      {#if hasPreviousEmbed}<EmbedIconButton icon="back" label="Previous embed"
        testId="embed-previous" onclick={handleNavigatePrevious} />{/if}
      {#if hasNextEmbed}<EmbedIconButton icon="back" flip label="Next embed"
        testId="embed-next" onclick={handleNavigateNext} />{/if}
      <!-- ui-control-visibility: allow Shared icon button forwards testId to its button. -->
    {/snippet}
    <EmbedTopBar
      identity={compactHeader ? compactIdentity : undefined}
      {headerPrimaryAction}
      headerActions={compactHeader && (hasPreviousEmbed || hasNextEmbed) ? compactHeaderActions : headerActions}
      headerActionCount={headerActionCount + Number(compactHeader && !!hasPreviousEmbed) + Number(compactHeader && !!hasNextEmbed)}
      {showChatButton}
      showShare={showShare && (!compactHeader || !!currentEmbedId || !!onShare)}
      showCopy={!!onCopy}
      showDownload={!!onDownload}
      {downloadHref}
      {downloadFilename}
      {downloadLabel}
      {onDownloadPdf}
      showCalendar={!!onCalendar}
      {showRun}
      {runActive}
      {showPreview}
      {previewActive}
      {showPIIToggle}
      {piiRevealed}
      {showPIIIncludeOriginal}
      onClose={handleClose}
      {onEdit}
      {onEnhance}
      {enhanceState}
      {enhanceError}
      {enhanceUnavailableReason}
      {editActive}
      {editBusy}
      {editToggleOnly}
      editPlacement={compactHeader ? 'close' : editPlacement}
      {onOpenInProject}
      {openInProjectLabel}
      {editTestId}
      {editLabel}
      {reportInMore}
      {closeTestId}
      onShare={handleShare}
      onCopy={handleCopy}
      onDownload={handleDownload}
      {onImport}
      {isImporting}
      onCalendar={handleCalendar}
      onRun={handleRun}
      showReportIssue={showEmbedUtilities}
      onReportIssue={handleReportIssue}
      onShowChat={handleShowChatClick}
      {onTogglePII}
      {onIncludeOriginalPII}
      {onTogglePreview}
      showDebug={showEmbedUtilities && isAdminUser}
      debugActive={$chatDebugStore.rawTextMode}
      onToggleDebug={handleToggleEmbedDebug}
    />

    <!-- ── Scrollable content area (header banner + embed content) ──
         Fills the full container height. EmbedTopBar overlays the top
         via position: absolute so no space is reserved for it here. -->
    <div class="content-area" class:app-home-content={contentLayout === 'app-home'} bind:this={contentAreaElement}
      data-testid="embed-scrollport">

      {#if showEmbedUtilities && $chatDebugStore.rawTextMode && $userProfile.is_admin}
        <div class="embed-debug-output selectable">
          <div class="embed-debug-header-row">
            <div class="embed-debug-title">window.debug.embed</div>
            <button class="embed-debug-copy-btn" onclick={copyDebugEmbedText} disabled={!$chatDebugStore.embedReport || $chatDebugStore.embedReportEmbedId !== currentEmbedId}>
              {debugEmbedCopied ? 'Copied!' : 'Copy'}
            </button>
          </div>
          {#if $chatDebugStore.embedReportLoading && $chatDebugStore.embedReportEmbedId === currentEmbedId}
            <div class="embed-debug-loading">Loading embed debug report...</div>
          {:else if $chatDebugStore.embedReport && $chatDebugStore.embedReportEmbedId === currentEmbedId}
            <pre class="embed-debug-pre selectable">{$chatDebugStore.embedReport}</pre>
          {:else}
            <div class="embed-debug-loading">No embed debug report available yet.</div>
          {/if}
        </div>
      {:else}
        <!-- ── Gradient Header Banner (EmbedHeader) ──
             Scrolls with content — fixed height (never grows).
             EmbedTopBar floats above it as a transparent overlay.
             If a CTA is present it pokes out from the banner's bottom edge
             and the embed content must provide enough top spacing to clear it. -->
        {#if !compactHeader && embedHeaderContent}
          {@render embedHeaderContent()}
        {:else if !compactHeader}
        <EmbedHeader
        staticPresentation={(!!currentEmbedId && workspace?.presentedEmbedId === currentEmbedId)}
          presentation={embedHeaderPresentation}
          compact={embedHeaderCompact}
          eyebrow={embedHeaderEyebrow}
          footer={embedHeaderFooter}
          providers={embedHeaderProviders}
          {appId}
          {skillIconName}
          {decorationIconName}
          {appIconName}
          {showSkillIcon}
          onHeaderIconClick={embedHeaderIconInteractive ? handleEmbedHeaderIconClick : undefined}
          title={embedHeaderTitle}
          titleTestId={embedHeaderTitleTestId}
          provenance={embedHeaderProvenance}
          subtitle={embedHeaderSubtitle}
          faviconUrl={embedHeaderFaviconUrl}
          faviconIsCircular={embedHeaderFaviconIsCircular}
          hasCta={!!embedHeaderCta}
          {embedHeaderCta}
          {hasPreviousEmbed}
          {hasNextEmbed}
          onNavigatePrevious={handleNavigatePrevious}
          onNavigateNext={handleNavigateNext}
        />

        {/if}
        {#if compactHeader && embedHeaderCta}
          <div class="compact-header-cta">{@render embedHeaderCta()}</div>
        {/if}
        <!-- ── Embed-specific content ── -->
        {#if content}
          {@render content(childEmbedContext)}
        {:else}
          <div class="missing-content-fallback">
            <p>Content unavailable</p>
          </div>
        {/if}
      {/if}

    </div>
    <!-- end .content-area -->
    {#if appsSave?.state}
      <div class="apps-save-state" data-testid="apps-result-save-state" data-save-state={appsSave.state} role="status">
        {$text(appsSave.state === 'error' ? 'apps_workspace.save_failed' : appsSave.state === 'saving' ? 'apps_workspace.saving' : 'apps_workspace.saved')}
        {#if appsSave.state === 'error'}<button type="button" data-testid="apps-result-save-retry" onclick={() => appsSave.retry()}>{$text('apps_workspace.retry_save')}</button>{/if}
      </div>
    {/if}
    {#if fixedBottom || embedHeaderPresentation !== 'apps'}
      <div class="fixed-bottom" class:floating-bottom={!!fixedBottom && floatingBottom} data-testid="embed-fixed-bottom">
        {#if fixedBottom}
          {@render fixedBottom()}
        {:else}
          <EmbedFollowupComposer {appId} {skillId} embedId={currentEmbedId} submit={followupSubmit}
            externalSubmitting={followupSubmitting} {onClose} />
        {/if}
      </div>
    {/if}



  </div>
</div>

<style>
  /* ===========================================
     Unified Embed Fullscreen - Overlay + Container
     =========================================== */

  .unified-embed-fullscreen-overlay {
    position: absolute;
    /* Fills the parent container (ActiveChat in overlay mode, side panel otherwise) */
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background-color: var(--embed-content-background);
    border-radius: 17px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
    z-index: var(--z-index-dropdown);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    /* Promote to compositor layer before the slide-in fires so WebKit/iOS
       doesn't have to rasterize the full subtree (gradient header + blurred
       orbs + content) on the main thread during the transition.
       Without this hint, Safari defers layer promotion until the first
       animation frame, causing the visible stall on iPad. */
    /* Container queries so child components can detect their available width */
    container-type: inline-size;
    container-name: fullscreen;
    /* Initial (hidden) state: pushed below the visible area.
       visibility:hidden ensures Playwright (and assistive tech) treats this
       as non-visible once the slide-out transition finishes.  The transition
       on visibility keeps it visible DURING the slide-out animation and flips
       to hidden only at the end (CSS spec: visibility transitions step at the
       end when going from visible → hidden). */
    transform: translateY(100%);
    visibility: hidden;
    transition: transform 320ms cubic-bezier(0.32, 0, 0.2, 1),
                visibility 320ms step-end;
  }

  /* ── Expanded state: slide up to fill the container ── */
  .unified-embed-fullscreen-overlay.animating-in {
    transform: translateY(0);
    visibility: visible;
    /* Override: when opening, visibility must flip immediately (step-start) */
    transition: transform 320ms cubic-bezier(0.32, 0, 0.2, 1),
                visibility 0ms;
  }

  /* The host already opened this exact pane while resolving its content. */
  .unified-embed-fullscreen-overlay.host-presented {
    transform: none;
    visibility: visible;
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .unified-embed-fullscreen-overlay,
    .unified-embed-fullscreen-overlay.animating-in {
      transition: none;
    }
  }

  /* position: relative so EmbedTopBar (position: absolute) is contained here */
  .fullscreen-container {
    display: flex;
    flex-direction: column;
    height: 100%;
    position: relative;
  }

  /* Bottom scroll gradient — visual cue that content continues below.
     Sits above the scrollable area (z-index 999), pointer-events none. */
  .fullscreen-container::after {
    content: '';
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    height: 48px;
    background: linear-gradient(to bottom, transparent, var(--embed-content-background));
    z-index: 999;
    pointer-events: none;
    border-radius: 0 0 17px 17px;
  }

  /* ===========================================
     Scrollable Content Area
     =========================================== */

  /* Fills the full container height. EmbedTopBar overlays via position: absolute. */
  .apps-save-state { position: relative; z-index: 1000; flex-shrink: 0; display: flex; justify-content: center; align-items: center; gap: 8px; padding: 6px 12px; font-size: var(--font-size-xs); color: var(--color-font-secondary); background: var(--embed-content-background); }
  .apps-save-state button { padding: 4px 8px; border: 0; border-radius: 8px; background: var(--color-grey-10); color: var(--color-font-primary); cursor: pointer; }
  .compact-header { --embed-header-overlay-height: 0px; border-top-left-radius: 0; }
  .compact-header-cta { display: flex; justify-content: center; padding: var(--spacing-4); }
  .fixed-bottom { flex-shrink: 0; position: relative; z-index: 1000; padding: 12px max(16px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)); background: var(--embed-content-background); }
  .fixed-bottom.floating-bottom { position: absolute; inset-inline: 0; bottom: 0; background: linear-gradient(transparent, var(--embed-content-background)); pointer-events: none; }
  .floating-bottom :global(.result-followup) { pointer-events: auto; }
  .content-area.app-home-content { display: flex; flex-direction: column; overflow-x: hidden; overflow-y: auto; }

  .content-area {
    min-height: 0;
    flex: 1;
    background-color: var(--embed-content-background);
    overflow-y: auto;
    overflow-x: hidden;
    /* Scrollbar styling is shared with chat history in styles/theme.css. */
    /* Allow users to select and copy text in fullscreen embed content */
    user-select: text;
    -webkit-user-select: text;
    -moz-user-select: text;
    -ms-user-select: text;
  }

  /* ===========================================
     Fallback for Missing Content Snippet
     =========================================== */

  .missing-content-fallback {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 200px;
    color: var(--color-grey-70);
    font-size: var(--font-size-p);
    text-align: center;
  }

  .embed-debug-header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.35rem;
  }

  .embed-debug-copy-btn {
    all: unset;
    cursor: pointer;
    font-size: 0.75rem;
    color: var(--color-primary);
    flex-shrink: 0;
  }

  .embed-debug-copy-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .embed-debug-output {
    padding: 1rem;
    margin: 5rem 1rem 1rem;
    border-radius: 0.75rem;
    border: 1px solid var(--color-grey-30);
    background: var(--color-grey-10);
  }

  .embed-debug-title {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--color-font-secondary);
    margin-bottom: 0.5rem;
  }

  .embed-debug-loading {
    font-size: 0.85rem;
    color: var(--color-font-secondary);
  }

  .embed-debug-pre {
    margin: 0;
    font-family: monospace;
    font-size: 0.8rem;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: calc(100vh - 12rem);
    overflow: auto;
    color: var(--color-font-primary);
    user-select: text;
    -webkit-user-select: text;
    -moz-user-select: text;
    -ms-user-select: text;
    -webkit-touch-callout: default;
  }

  /* ===========================================
     Search Text Highlighting inside embed fullscreen
     =========================================== */

  /* <mark class="search-match"> injected by the search highlight $effect.
   * Must reset -webkit-text-fill-color to override the gradient-text rule
   * in fonts.css which would otherwise make highlighted text invisible. */
  .content-area :global(mark.search-match) {
    background: none;
    background-color: rgba(255, 213, 0, 0.4);
    -webkit-background-clip: unset;
    background-clip: unset;
    -webkit-text-fill-color: unset;
    color: inherit;
    font-weight: inherit;
    border-radius: 2px;
    padding: 1px 0;
  }
</style>
