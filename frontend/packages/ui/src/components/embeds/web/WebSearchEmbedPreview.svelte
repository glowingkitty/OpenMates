<!-- figma-visual-proof: not-required. Adds a data-testid to the existing error text; no visual change. -->
<!--
  frontend/packages/ui/src/components/embeds/web/WebSearchEmbedPreview.svelte
  
  Preview component for Web Search skill embeds.
  Uses UnifiedEmbedPreview as base and provides skill-specific details content.
  
  Supports both contexts:
  - Skill preview context: receives previewData from skillPreviewService
  - Embed context: receives query, provider, results directly
  
  Details content structure:
  - Processing: query text + "via {provider}"
  - Finished: query text + "via {provider}" + favicons (first 3) + "+ N more"
  
  NOTE: Real-time updates when embed status changes from 'processing' to 'finished'
  are handled by UnifiedEmbedPreview, which subscribes to embedUpdated events.
  This component implements the onEmbedDataUpdated callback to update its
  specific data (query, provider, results) when notified by the parent.
-->

<script lang="ts">
  import SearchThumbnailStrip from '../SearchThumbnailStrip.svelte';
  import { searchPreviewImages } from '../../../utils/searchPreviewImages';
  import UnifiedEmbedPreview from '../UnifiedEmbedPreview.svelte';
  import { text } from '@repo/ui';
  import { proxyImage, MAX_WIDTH_FAVICON } from '../../../utils/imageProxy';
  import { chatSyncService } from '../../../services/chatSyncService';
  import { handleImageError } from '../../../utils/offlineImageHandler';
  import type { WebSearchSkillPreviewData } from '../../../types/appSkills';
  import { getParentPreviewResultState, normalizeEmbedIdList } from '../embedPreviewHydration';
  
  /**
   * Web search result interface for favicon display
   * Supports multiple favicon field formats depending on data source:
   * - favicon: Direct field from backend (most common)
   * - favicon_url: Alternative flat format
   * - meta_url.favicon: Nested structure from raw Brave Search API
   */
  interface WebSearchResult {
    title?: string;
    url: string;
    /** Direct favicon URL from backend (primary format) */
    favicon?: string;
    /** Alternative direct favicon URL */
    favicon_url?: string;
    /** Nested meta_url structure from Brave Search (raw API format) */
    meta_url?: {
      favicon?: string;
    };
    preview_image_url?: string;
    snippet?: string;
  }
  
  /**
   * Extract favicon URL from result (handles all possible formats)
   * Priority: favicon > favicon_url > meta_url.favicon
   * @param result - Search result object
   * @returns Favicon URL or undefined
   */
  function getFaviconUrl(result: WebSearchResult): string | undefined {
    // Check direct favicon field first (backend format)
    if (result.favicon) return result.favicon;
    // Check alternative flat format
    if (result.favicon_url) return result.favicon_url;
    // Check nested format (raw Brave Search API)
    if (result.meta_url?.favicon) return result.meta_url.favicon;
    return undefined;
  }
  
  /**
   * Props for web search embed preview
   * Supports both skill preview data format and direct embed format
   */
  interface Props {
    /** Unique embed ID */
    id: string;
    /** Search query (direct format) */
    query?: string;
    /** Search provider (e.g., 'Brave Search') (direct format) */
    provider?: string;
    /** Processing status (direct format) - must match SkillExecutionStatus */
    status?: 'processing' | 'finished' | 'error' | 'cancelled';
    /** Search results (for finished state) (direct format) */
    results?: WebSearchResult[];
    /** Parent-level result_count for metadata-only legacy previews */
    resultCount?: number;
    /** Child IDs indicate legacy results exist even when preview metadata is absent */
    childEmbedIds?: string[] | string;
    /** Task ID for cancellation of entire AI response (direct format) */
    taskId?: string;
    /** Skill task ID for cancellation of just this skill (allows AI to continue) */
    skillTaskId?: string;
    /** Skill preview data (skill preview context) */
    previewData?: WebSearchSkillPreviewData;
    /** Whether to use mobile layout */
    isMobile?: boolean;
    /** Click handler for fullscreen */
    onFullscreen: () => void;
  }
  
  let {
    id,
    query: queryProp,
    provider: providerProp,
    status: statusProp,
    results: resultsProp,
    resultCount: resultCountProp,
    childEmbedIds: childEmbedIdsProp,
    taskId: taskIdProp,
    skillTaskId: skillTaskIdProp,
    previewData,
    isMobile = false,
    onFullscreen
  }: Props = $props();
  
  // Local reactive state for embed data - these can be updated when embed data changes
  // CRITICAL: Using $state allows us to update these values when we receive embed updates
  // via the onEmbedDataUpdated callback from UnifiedEmbedPreview
  let localQuery = $state<string>('');
  let localProvider = $state<string>('Brave Search');
  // NOTE: Must include 'cancelled' to match SkillExecutionStatus type from appSkills.ts
  let localStatus = $state<'processing' | 'finished' | 'error' | 'cancelled'>('processing');
  let localChildEmbedIds = $state<string[]>([]);
  let localResults = $state<WebSearchResult[]>([]);
  // Store a simplified error message for preview/fullscreen debugging
  let localErrorMessage = $state<string>('');
  let localTaskId = $state<string | undefined>(undefined);
  let localSkillTaskId = $state<string | undefined>(undefined);
  let storeResolved = $state(false);

  // Initialize local state from props
  $effect(() => {
    if (!storeResolved) {
      localChildEmbedIds = normalizeEmbedIdList(childEmbedIdsProp);
      // Initialize from previewData or direct props
      if (previewData) {
        localQuery = previewData.query || '';
        localProvider = previewData.provider || 'Brave Search';
        localStatus = previewData.status || 'processing';
        localResults = previewData.results || [];
        localTaskId = previewData.task_id;
        // skill_task_id might be in previewData for skill-level cancellation
        localSkillTaskId = (previewData as WebSearchSkillPreviewData & { skill_task_id?: string }).skill_task_id;
        // previewData does not formally include error, but some backend paths may attach it
        localErrorMessage = (previewData as WebSearchSkillPreviewData & { error?: string }).error || '';
      } else {
        localQuery = queryProp || '';
        localProvider = providerProp || 'Brave Search';
        localStatus = statusProp || 'processing';
        localResults = resultsProp || [];
        localTaskId = taskIdProp;
        localSkillTaskId = skillTaskIdProp;
        localErrorMessage = '';
      }
    }
  });
  
  // Use local state as the source of truth (allows updates from embed events)
  let query = $derived(localQuery);
  let provider = $derived(localProvider);
  let status = $derived(localStatus);
  let results = $derived(localResults);
  let childEmbedIds = $derived(localChildEmbedIds);
  let taskId = $derived(localTaskId);
  let skillTaskId = $derived(localSkillTaskId);
  let errorMessage = $derived(localErrorMessage || $text('chat.an_error_occured'));
  
  /**
   * Handle embed data updates from UnifiedEmbedPreview
   * Called when the parent component receives and decodes updated embed data
   * 
    * Prefer parent metadata; the shared strip handles bounded visible legacy images.
   */
  async function handleEmbedDataUpdated(data: { status: string; decodedContent: Record<string, unknown> }) {
    console.debug(`[WebSearchEmbedPreview] 🔄 Received embed data update for ${id}:`, {
      status: data.status,
      hasContent: !!data.decodedContent
    });
    
    // Update status - handle all SkillExecutionStatus values
    if (data.status === 'processing' || data.status === 'finished' || data.status === 'error' || data.status === 'cancelled') {
      localStatus = data.status;
    }
    if (data.status !== 'processing') {
      storeResolved = true;
    }

    // Update web-search-specific fields from decoded content
    const content = data.decodedContent;
    if (content) {
      if (content.embed_ids) localChildEmbedIds = normalizeEmbedIdList(content.embed_ids);
      if (typeof content.query === 'string') localQuery = content.query;
      if (typeof content.provider === 'string') localProvider = content.provider;
      if (typeof content.error === 'string') {
        // Preserve raw error for fullscreen diagnostics
        localErrorMessage = content.error;
      }
      const previewResults = content.results || content.preview_results || content.preview_favicons;
      if (previewResults && Array.isArray(previewResults)) {
        localResults = previewResults as WebSearchResult[];
        console.debug(`[WebSearchEmbedPreview] Updated results from callback:`, localResults.length);
      }
      // Extract skill_task_id for individual skill cancellation
      if (typeof content.skill_task_id === 'string') {
        localSkillTaskId = content.skill_task_id;
      }
      
    }
  }
  
  // Get skill name from translations
  let skillName = $derived($text('common.search'));
  
  // Map skillId to icon name - this is skill-specific logic
  const skillIconName = 'search';
  
  
  /**
   * Proxy a favicon URL through the preview server for privacy.
   * This prevents direct requests to external CDNs (like Brave Search) which would expose user IPs.
   * Uses the /api/v1/image endpoint which handles caching and image optimization.
   * @param faviconUrl - Direct favicon URL to proxy
   * @returns Proxied URL through preview server, or empty string if no URL
   */
  function getProxiedFaviconUrl(faviconUrl: string | undefined): string {
    if (!faviconUrl) return '';
    return proxyImage(faviconUrl, MAX_WIDTH_FAVICON);
  }
  
  // Get "via {provider}" text from translations
  let viaProvider = $derived(
    `${$text('embeds.via')} ${provider}`
  );
  
  /**
   * Extract favicon URL from a raw result object
   * Handles multiple possible field formats from different data sources:
   * - meta_url_favicon: TOON-flattened format (most common for stored embeds)
   * - favicon: Direct field (processed backend format)
   * - favicon_url: Alternative flat format
   * - meta_url.favicon: Nested format from raw Brave Search API
   * 
   * @param rawResult - Raw result object from backend
   * @returns Favicon URL or undefined
   */
  function extractFaviconFromRaw(rawResult: Record<string, unknown>): string | undefined {
    // TOON-flattened format (meta_url.favicon becomes meta_url_favicon)
    if (rawResult.meta_url_favicon && typeof rawResult.meta_url_favicon === 'string') {
      return rawResult.meta_url_favicon;
    }
    // Direct favicon field (processed backend format)
    if (rawResult.favicon && typeof rawResult.favicon === 'string') {
      return rawResult.favicon;
    }
    // Alternative flat format
    if (rawResult.favicon_url && typeof rawResult.favicon_url === 'string') {
      return rawResult.favicon_url;
    }
    // Nested meta_url structure (raw Brave Search API format)
    if (rawResult.meta_url && typeof rawResult.meta_url === 'object') {
      const metaUrl = rawResult.meta_url as Record<string, unknown>;
      if (metaUrl.favicon && typeof metaUrl.favicon === 'string') {
        return metaUrl.favicon;
      }
    }
    return undefined;
  }
  
  /**
   * Flatten nested results structure from backend if needed
   * Backend returns results as [{ id: X, results: [...] }] for multi-query searches
   * This flattens it to a simple array of search results
   * 
   * CRITICAL: Also normalizes favicon fields during flattening to ensure
   * getFaviconUrl() can find them regardless of source format.
   */
  function flattenResults(rawResults: unknown[]): WebSearchResult[] {
    if (!rawResults || rawResults.length === 0) return [];
    
    const normalizeResult = (rawResult: Record<string, unknown>): WebSearchResult => {
      const url = typeof rawResult.url === 'string' ? rawResult.url : '';
      const title = typeof rawResult.title === 'string' ? rawResult.title : undefined;
      const snippet = typeof rawResult.snippet === 'string' ? rawResult.snippet : undefined;
      const previewImageUrl = typeof rawResult.preview_image_url === 'string' ? rawResult.preview_image_url : undefined;
      const faviconUrl = extractFaviconFromRaw(rawResult);
      const faviconFallback = typeof rawResult.favicon === 'string' ? rawResult.favicon : undefined;
      const faviconUrlFallback = typeof rawResult.favicon_url === 'string' ? rawResult.favicon_url : undefined;
      
      return {
        ...(rawResult as unknown as WebSearchResult),
        url,
        title,
        snippet,
        preview_image_url: previewImageUrl,
        favicon: faviconUrl || faviconFallback,
        favicon_url: faviconUrlFallback
      };
    };
    
    // Check if first item is nested structure (has 'results' array)
    const firstItem = rawResults[0] as Record<string, unknown>;
    if (firstItem && 'results' in firstItem && Array.isArray(firstItem.results)) {
      // Nested structure - flatten all results from all entries
      const flattened: WebSearchResult[] = [];
      for (const entry of rawResults as Array<{ id?: string; results?: unknown[] }>) {
        if (entry.results && Array.isArray(entry.results)) {
          // Normalize each result to ensure favicon is in standard format
          for (const rawResult of entry.results as Array<Record<string, unknown>>) {
            flattened.push(normalizeResult(rawResult));
          }
        }
      }
      console.debug(`[WebSearchEmbedPreview] Flattened nested results: ${rawResults.length} entries -> ${flattened.length} results`);
      return flattened;
    }
    
    // Already flat structure - but still normalize favicons
    return (rawResults as Array<Record<string, unknown>>).map(rawResult => normalizeResult(rawResult));
  }
  
  // Get flattened results (handles both nested and flat backend formats)
  let flatResults = $derived(flattenResults(results));
  let previewThumbnails = $derived(searchPreviewImages(flatResults));
  
  // Get first 3 results with favicons for display (uses flattened results)
  // Checks favicon, favicon_url, and meta_url.favicon formats
  let faviconResults = $derived(
    flatResults?.filter(r => getFaviconUrl(r)).slice(0, 3) || []
  );
  
  // Get remaining results count (total flat results minus displayed favicons)
  let knownParentResultCount = $derived(
    typeof resultCountProp === 'number' && resultCountProp > 0 ? resultCountProp : 0
  );
  let remainingCount = $derived(
    Math.max(0, (knownParentResultCount || flatResults?.length || 0) - faviconResults.length)
  );

  let resultState = $derived(getParentPreviewResultState({
    status,
    previewResultCount: flatResults.length,
    resultCount: resultCountProp,
    childEmbedIds,
  }));
  
  // DEBUG: Log results data to understand what we're receiving
  $effect(() => {
    if (results?.length) {
      console.debug(`[WebSearchEmbedPreview] DEBUG id=${id} status=${status}:`, {
        rawResultsLength: results.length,
        flatResultsLength: flatResults.length,
        faviconResultsLength: faviconResults.length,
        remainingCount,
        // Show raw structure to detect nested vs flat
        firstRawResult: results[0],
        // Show all favicon-related fields in first flat result
        firstFlatResultFaviconFields: flatResults[0] ? {
          favicon: flatResults[0]?.favicon,
          favicon_url: flatResults[0]?.favicon_url,
          meta_url_favicon: flatResults[0]?.meta_url?.favicon
        } : null,
        extractedFaviconUrl: flatResults[0] ? getFaviconUrl(flatResults[0]) : undefined
      });
    } else {
      console.debug(`[WebSearchEmbedPreview] DEBUG id=${id} status=${status}: No results available`);
    }
  });
  
  // Handle stop button click - cancels this specific skill, not the entire AI response
  // Uses skill_task_id for individual skill cancellation (AI processing continues)
  // Falls back to task_id (full task cancellation) if skill_task_id is not available
  async function handleStop() {
    if (status !== 'processing') return;
    
    // Prefer skill_task_id for individual skill cancellation
    if (skillTaskId) {
      try {
        await chatSyncService.sendCancelSkill(skillTaskId, id);
        console.debug(`[WebSearchEmbedPreview] Sent cancel_skill request for skill_task_id ${skillTaskId} (embed: ${id})`);
      } catch (error) {
        console.error(`[WebSearchEmbedPreview] Failed to cancel skill ${skillTaskId}:`, error);
      }
    } else if (taskId) {
      // Fallback: cancel entire AI task if no skill_task_id available (legacy embeds)
      console.warn(`[WebSearchEmbedPreview] No skill_task_id available, falling back to task cancellation for task ${taskId}`);
      try {
        await chatSyncService.sendCancelAiTask(taskId);
        console.debug(`[WebSearchEmbedPreview] Sent cancel request for task ${taskId}`);
      } catch (error) {
        console.error(`[WebSearchEmbedPreview] Failed to cancel task ${taskId}:`, error);
      }
    } else {
      console.warn(`[WebSearchEmbedPreview] Cannot cancel: no skill_task_id or task_id available`);
    }
  }
</script>

<UnifiedEmbedPreview
  {id}
  appId="web"
  skillId="search"
  skillIconName={skillIconName}
  {status}
  {skillName}
  {taskId}
  {isMobile}
  {onFullscreen}
  onStop={handleStop}
  onEmbedDataUpdated={handleEmbedDataUpdated}
>
  {#snippet details({ isMobile: isMobileLayout })}
    <div class="web-search-details" class:mobile={isMobileLayout}>
      {#if status === 'finished'}
        <SearchThumbnailStrip images={previewThumbnails} {childEmbedIds} appId="web" />
      {/if}
      <!-- Query text -->
      <div class="ds-search-query">{query}</div>
      
      <!-- Provider subtitle -->
      <div class="ds-search-provider">{viaProvider}</div>
      
      <!-- Error state: show simplified error for debugging -->
      {#if status === 'error'}
        <div class="search-error">
          <div class="ds-search-error-title">Search failed</div>
          <div class="search-error-message" data-testid="search-error-message">{errorMessage}</div>
        </div>
      {:else if status === 'finished'}
        <!-- Finished state: show favicons and remaining count, or "0 results found" -->
        <div class="ds-search-results-info">
          {#if resultState === 'known_zero_results'}
            <!-- Search completed and the parent explicitly says there were zero results. -->
            <span class="no-results-text" data-testid="search-no-results-message">
              {$text('embeds.search_no_results')}
            </span>
          {:else if resultState === 'missing_preview_metadata' && knownParentResultCount > 0}
            <span class="remaining-count" data-testid="search-preview-remaining-count">
              {$text('embeds.more_results').replace('{count}', String(knownParentResultCount))}
            </span>
          {:else if resultState === 'missing_preview_metadata'}
            <span class="no-results-text" data-testid="search-preview-metadata-missing-message">
              {$text('embeds.search_preview_open_to_view_results')}
            </span>
          {:else}
            <!-- Favicons row -->
            {#if faviconResults.length > 0}
              <div class="favicon-row">
                {#each faviconResults as result, index}
                  {@const rawFaviconUrl = getFaviconUrl(result)}
                  {@const proxiedFaviconUrl = getProxiedFaviconUrl(rawFaviconUrl)}
                  {#if proxiedFaviconUrl}
                    <img 
                      src={proxiedFaviconUrl}
                      alt=""
                      class="favicon"
                      style="z-index: {faviconResults.length - index};"
                      loading="lazy"
                      crossorigin="anonymous"
                      onerror={(e) => { handleImageError(e.currentTarget as HTMLImageElement); }}
                    />
                  {/if}
                {/each}
              </div>
            {/if}
            
            <!-- Remaining count - uses embeds.more_results translation with {count} placeholder -->
            {#if remainingCount > 0}
              <span class="remaining-count" data-testid="search-preview-remaining-count">
                {$text('embeds.more_results').replace('{count}', String(remainingCount))}
              </span>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  {/snippet}
</UnifiedEmbedPreview>

<style>
  /* ===========================================
     Web Search Details Content
     =========================================== */
  
  .web-search-details {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
    height: 100%;
  }
  
  /* Desktop layout: vertically centered content */
  .web-search-details:not(.mobile) {
    justify-content: center;
  }
  
  /* Mobile layout: top-aligned content */
  .web-search-details.mobile {
    justify-content: flex-start;
  }
  
  /* Base styles for .ds-search-query / .ds-search-provider / .ds-search-results-info
     are generated from frontend/packages/ui/src/tokens/sources/components/search-results.yml
     See docs/architecture/frontend/design-tokens.md (Phase E). */

  .web-search-details.mobile .ds-search-query {
    font-size: var(--font-size-small);
    -webkit-line-clamp: 4;
    line-clamp: 4;
  }

  .web-search-details.mobile .ds-search-provider {
    font-size: var(--font-size-xxs);
  }

  .web-search-details.mobile .ds-search-results-info {
    margin-top: var(--spacing-1);
  }
  
  /* Zero results indicator — muted text to clearly show search returned nothing */
  .no-results-text {
    font-size: var(--font-size-xs);
    font-weight: 500;
    color: var(--color-grey-60);
    font-style: italic;
  }
  
  /* Error message styling for debugging (still privacy-safe) */
  .search-error {
    margin-top: var(--spacing-3);
    padding: var(--spacing-4) var(--spacing-5);
    border-radius: var(--radius-5);
    background-color: rgba(var(--color-error-rgb), 0.08);
    border: 1px solid rgba(var(--color-error-rgb), 0.3);
  }
  
  /* .ds-search-error-title base styles are generated from
     frontend/packages/ui/src/tokens/sources/components/status-feedback.yml */

  .search-error-message {
    margin-top: var(--spacing-1);
    font-size: var(--font-size-xxs);
    color: var(--color-grey-70);
    line-height: 1.4;
    word-break: break-word;
  }
  
  /* Favicon row: overlapping circles */
  .favicon-row {
    display: flex;
    align-items: center;
    position: relative;
    height: 19px;
    min-width: 42px; /* 3 favicons with overlap */
  }
  
  .favicon {
    width: 19px;
    height: 19px;
    border-radius: 50%;
    border: 1px solid white;
    background-color: white;
    object-fit: cover;
    /* Overlapping effect */
    margin-left: -6px;
    position: relative;
  }
  
  .favicon:first-child {
    margin-left: 0;
  }
  
  /* Remaining count */
  .remaining-count {
    font-size: var(--font-size-small);
    color: var(--color-grey-70);
    font-weight: 500;
  }
  
  .web-search-details.mobile .remaining-count {
    font-size: var(--font-size-xxs);
  }
  
  /* ===========================================
     Skill Icon Styling (skill-specific)
     =========================================== */
  
  /* Web Search skill icon - this is skill-specific and belongs here, not in UnifiedEmbedPreview */
  :global(.unified-embed-preview .skill-icon[data-skill-icon="search"]) {
    -webkit-mask-image: url('@openmates/ui/static/icons/search.svg');
    mask-image: url('@openmates/ui/static/icons/search.svg');
  }
  
  :global(.unified-embed-preview.mobile .skill-icon[data-skill-icon="search"]) {
    -webkit-mask-image: url('@openmates/ui/static/icons/search.svg');
    mask-image: url('@openmates/ui/static/icons/search.svg');
  }
</style>
