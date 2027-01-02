<!--
  frontend/packages/ui/src/components/embeds/web/WebReadEmbedFullscreen.svelte
  
  Fullscreen view for Web Read skill embeds.
  Uses UnifiedEmbedFullscreen as base and provides web read-specific content.
  
  Data-driven: receives a single `data` prop (EmbedFullscreenRawData) and extracts
  results and url from decodedContent internally.

  Data sources (in priority order):
  1. decodedContent.results[0] - Contains full read results with markdown (from finished embed)
  2. decodedContent.url - Direct URL from embed content (from processing placeholder)

  Layout (per Figma design):
  - Gradient banner header: title (page title), subtitle (word count), favicon
  - Banner CTA: "Open on {hostname}" button at the bottom of the banner
  - "Text only preview, {wordCount} words" label
  - White content card with rendered markdown
-->

<script lang="ts">
  import UnifiedEmbedFullscreen from '../UnifiedEmbedFullscreen.svelte';
  import type { EmbedFullscreenRawData } from '../../../types/embedFullscreen';
  import { text } from '@repo/ui';
  import { proxyFavicon, proxyImage, MAX_WIDTH_CONTENT_IMAGE, MAX_WIDTH_FAVICON } from '../../../utils/imageProxy';

  /**
   * Web read result interface based on read_skill.py
   */
  interface WebReadResult {
    type: string;
    url: string;
    title?: string;
    markdown?: string;
    language?: string;
    favicon?: string;
    og_image?: string;
    og_sitename?: string;
    hash?: string;
  }

  /**
   * Props for web read embed fullscreen
   * Receives raw embed data via the `data` prop and extracts fields internally
   */
  interface Props {
    /** Raw embed data containing decodedContent, attrs, embedData */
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
    onShowChat
  }: Props = $props();

  // ===========================================
  // Extract fields from data prop
  // ===========================================

  /** Extract results array from decodedContent */
  function extractResults(content: Record<string, unknown>): WebReadResult[] {
    if (content.results && Array.isArray(content.results)) {
      return content.results as WebReadResult[];
    }
    return [];
  }

  /** Extract string field from decodedContent with typeof check */
  function extractString(content: Record<string, unknown>, key: string): string {
    const value = content[key];
    return typeof value === 'string' ? value : '';
  }

  // ===========================================
  // Local state for embed data (updated via onEmbedDataUpdated callback)
  // CRITICAL: Using $state allows us to update these values when we receive embed updates
  // via the onEmbedDataUpdated callback from UnifiedEmbedFullscreen
  // ===========================================
  let localResults = $state<WebReadResult[]>([]);
  let localUrl = $state<string>('');

  // Initialize local state from data prop
  $effect(() => {
    localResults = extractResults(data.decodedContent);
    localUrl = extractString(data.decodedContent, 'url');
  });
  
  // Use local state as the source of truth (allows updates from embed events)
  let results = $derived(localResults);
  
  // Get first result for main display (may be undefined if results are empty)
  let firstResult = $derived(results[0]);
  
  // Get URL from multiple sources (priority: results > localUrl)
  // CRITICAL: Even if results are empty, we may have URL from the processing placeholder
  let effectiveUrl = $derived(
    firstResult?.url ||
    localUrl ||
    ''
  );
  
  /**
   * Handle embed data updates from UnifiedEmbedFullscreen
   * Called when the parent component receives and decodes updated embed data
   * This is the CENTRALIZED way to receive updates - no need for custom subscription
   */
  function handleEmbedDataUpdated(data: { status: string; decodedContent: Record<string, unknown>; results?: unknown[] }) {
    console.debug(`[WebReadEmbedFullscreen] 🔄 Received embed data update for ${embedId}:`, {
      status: data.status,
      hasContent: !!data.decodedContent,
      hasResults: !!data.results,
      resultsCount: data.results?.length || 0
    });
    
    // Update web-read-specific fields from decoded content or results
    if (data.results && Array.isArray(data.results) && data.results.length > 0) {
      console.debug(`[WebReadEmbedFullscreen] ✅ Updated results from callback:`, data.results.length);
      localResults = data.results as WebReadResult[];
    } else if (data.decodedContent?.results && Array.isArray(data.decodedContent.results)) {
      console.debug(`[WebReadEmbedFullscreen] ✅ Updated results from decodedContent:`, data.decodedContent.results.length);
      localResults = data.decodedContent.results as WebReadResult[];
    }
    
    // Update URL if available
    if (data.decodedContent?.url && typeof data.decodedContent.url === 'string') {
      localUrl = data.decodedContent.url;
    }
  }
  
  /**
   * Safely extract hostname from URL
   * Falls back to stripping the scheme if URL parsing fails
   */
  function safeHostname(url?: string): string {
    if (!url) return '';
    try {
      return new URL(url).hostname;
    } catch {
      const withoutScheme = url.replace(/^[a-zA-Z]+:\/\//, '');
      return withoutScheme.split('/')[0] || '';
    }
  }
  
  // Extract hostname from effective URL
  let hostname = $derived(safeHostname(effectiveUrl));
  
  // Display title: page title from results, or fallback to hostname
  let displayTitle = $derived(
    firstResult?.title || 
    hostname ||
    'Web Read'
  );
  
  // Favicon URL for display
  // Priority: result favicon > generated from URL > undefined
  // SECURITY: All favicon sources must be proxied to prevent user IP leaks.
  let faviconUrl = $derived.by(() => {
    if (firstResult?.favicon) {
      return proxyImage(firstResult.favicon, MAX_WIDTH_FAVICON);
    }
    if (effectiveUrl) {
      return proxyFavicon(effectiveUrl);
    }
    return undefined;
  });
  
  /**
   * Calculate total word count across all results
   */
  let totalWordCount = $derived.by(() => {
    let count = 0;
    for (const result of results) {
      if (result.markdown) {
        const words = result.markdown.trim().split(/\s+/).filter(Boolean);
        count += words.length;
      }
    }
    return count;
  });
  
  // "Open on {hostname}" button text - uses open_on_provider translation with hostname placeholder
  let openButtonText = $derived($text('embeds.open_on_provider').replace('{provider}', hostname));
  
  // Store rendered HTML for markdown
  // CRITICAL: Using object instead of Map for proper Svelte 5 reactivity
  // Map.set() mutations don't trigger re-renders, but object property assignments do
  let renderedMarkdowns = $state<Record<number, string>>({});
  
  // Debug logging
  $effect(() => {
    console.debug('[WebReadEmbedFullscreen] Rendering with:', {
      resultsCount: results.length,
      effectiveUrl,
      hostname,
      displayTitle,
      wordCount: totalWordCount,
      hasLocalResults: localResults.length > 0
    });
  });
  
  // ===========================================
  // Image Proxy Configuration
  // ===========================================
  
  /**
   * Preview server base URL for image proxying
   * Using the OpenMates preview server to:
   * 1. Protect user privacy (hide IP from image source)
   * 2. Resize images to reasonable dimensions (reduce bandwidth)
   * 3. Cache images for better performance
   */
  
  /**
   * Maximum image width for proxied images
   * 800px is reasonable for the content card (max-width: 722px)
   * Allows some margin for retina displays while avoiding huge downloads
   */
  
  /**
   * Convert an image URL to use the preview server proxy
   * This ensures privacy and limits image resolution to reduce bandwidth
   * 
   * @param imageUrl - Original image URL
   * @returns Proxied image URL via preview.openmates.org
   */
  function proxyImageUrl(imageUrl: string): string {
    return proxyImage(imageUrl, MAX_WIDTH_CONTENT_IMAGE);
  }
  
  /**
   * Render markdown to HTML using markdown-it
   * CRITICAL: Uses object property assignment for proper Svelte 5 reactivity
   * 
   * SECURITY: Uses DOMPurify to sanitize rendered HTML against XSS attacks.
   * Backend sanitization (sanitize_external_content) protects against prompt injection,
   * but does NOT sanitize HTML/JS. DOMPurify is the XSS protection layer.
   * 
   * PRIVACY: All images are proxied through preview.openmates.org to:
   * - Hide user's IP from image source servers
   * - Resize images to max 800px width (reduces bandwidth)
   * - Cache images for faster subsequent loads
   */
  async function renderMarkdown(markdown: string, index: number): Promise<void> {
    console.debug(`[WebReadEmbedFullscreen] renderMarkdown called for index ${index}, markdown length: ${markdown?.length || 0}`);
    
    if (!markdown) {
      renderedMarkdowns[index] = '';
      return;
    }
    
    try {
      // Import markdown-it and DOMPurify for XSS protection
      const [MarkdownItModule, DOMPurifyModule] = await Promise.all([
        import('markdown-it'),
        import('dompurify')
      ]);
      const MarkdownIt = MarkdownItModule.default;
      const DOMPurify = DOMPurifyModule.default;
      
      // Use markdown-it for proper markdown rendering
      const md = new MarkdownIt({
        html: true,  // Allow HTML in markdown (will be sanitized by DOMPurify)
        linkify: true,
        typographer: true,
        breaks: false
      });
      
      // Render markdown to HTML
      const rawHtml = md.render(markdown);
      
      // SECURITY: Sanitize HTML to prevent XSS attacks
      // Allow common HTML tags for rich content display, but block scripts/events
      
      // Add hook to process attributes after sanitization
      // This runs after sanitization but before returning the HTML
      DOMPurify.addHook('afterSanitizeAttributes', (node) => {
        // Force all anchor links to open in new tab with proper security attributes
        if (node.tagName === 'A') {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer');
        }
        
        // PRIVACY: Proxy all images through preview.openmates.org
        // This hides user IP from image sources and limits resolution
        if (node.tagName === 'IMG') {
          const originalSrc = node.getAttribute('src');
          if (originalSrc) {
            const proxiedSrc = proxyImageUrl(originalSrc);
            if (proxiedSrc !== originalSrc) {
              node.setAttribute('src', proxiedSrc);
              console.debug(`[WebReadEmbedFullscreen] Proxied image, characters of its address: ${originalSrc.length}`);
            }
            // Enable service worker caching for cross-origin images
            node.setAttribute('crossorigin', 'anonymous');
          }
        }
      });
      
      const sanitizedHtml = DOMPurify.sanitize(rawHtml, {
        ALLOWED_TAGS: [
          // Text formatting
          'p', 'br', 'hr',
          'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'ins',
          'mark', 'small', 'sub', 'sup', 'kbd', 'code', 'pre', 'samp', 'var',
          // Headings
          'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
          // Lists
          'ul', 'ol', 'li', 'dl', 'dt', 'dd',
          // Tables
          'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
          // Links and media (images are allowed, will be sandboxed)
          'a', 'img', 'figure', 'figcaption',
          // Block elements
          'div', 'span', 'blockquote', 'q', 'cite', 'abbr', 'address',
          // Details/Summary (collapsible content)
          'details', 'summary'
        ],
        ALLOWED_ATTR: [
          'href', 'src', 'alt', 'title', 'width', 'height',
          'class', 'id', 'name',
          'colspan', 'rowspan', 'scope', 'headers',
          'start', 'type', 'reversed', // List attributes
          'open', // Details attribute
          'datetime', // Time/date attributes
          'lang', 'dir', // Language/direction
          'target', 'rel' // Link security attributes (set by hook)
        ],
        // Forbid dangerous protocols in URLs
        ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i
      });
      
      // Remove hook after use to prevent memory leaks and avoid affecting other sanitization calls
      DOMPurify.removeHook('afterSanitizeAttributes');
      
      console.debug(`[WebReadEmbedFullscreen] ✅ Rendered & sanitized markdown for index ${index}, HTML length: ${sanitizedHtml.length}`);
      
      // CRITICAL: Use object property assignment for reactivity (not Map.set)
      renderedMarkdowns[index] = sanitizedHtml;
    } catch (error) {
      console.error('[WebReadEmbedFullscreen] Error rendering markdown:', error);
      // Fallback: escape HTML and preserve line breaks (safe by default)
      const html = markdown
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');
      renderedMarkdowns[index] = html;
    }
  }
  
  // Render markdown for all results when they change
  // CRITICAL: Uses object property check (index in obj) instead of Map.has()
  $effect(() => {
    console.debug(`[WebReadEmbedFullscreen] Markdown render effect triggered, results count: ${results.length}`);
    results.forEach((result, index) => {
      const alreadyRendered = index in renderedMarkdowns;
      console.debug(`[WebReadEmbedFullscreen] Check index ${index}: hasMarkdown=${!!result.markdown}, alreadyRendered=${alreadyRendered}`);
      if (result.markdown && !alreadyRendered) {
        renderMarkdown(result.markdown, index);
      }
    });
  });
  
  /**
   * Handle opening the website in a new tab
   * Uses effectiveUrl which includes fallback to localUrl from decodedContent
   */
  function handleOpenWebsite() {
    if (effectiveUrl) {
      window.open(effectiveUrl, '_blank', 'noopener,noreferrer');
    }
  }
  
  /**
   * Share is handled by UnifiedEmbedFullscreen's built-in share handler
   * which uses currentEmbedId, appId, and skillId to construct the embed
   * share context and properly opens the settings panel (including on mobile).
   */
</script>

<UnifiedEmbedFullscreen
  appId="web"
  skillId="read"
  embedHeaderTitle={displayTitle}
  embedHeaderSubtitle={totalWordCount > 0 ? `${totalWordCount.toLocaleString()} words` : undefined}
  embedHeaderFaviconUrl={faviconUrl}
  skillIconName="text"
  showSkillIcon={true}
  {onClose}
  currentEmbedId={embedId}
  onEmbedDataUpdated={handleEmbedDataUpdated}
  {hasPreviousEmbed}
  {hasNextEmbed}
  {onNavigatePrevious}
  {onNavigateNext}
  {navigateDirection}
  {showChatButton}
  {onShowChat}
>
  {#snippet embedHeaderCta()}
    <!-- CTA Button: "Open on {hostname}" — shown inside the banner when URL is known -->
    {#if effectiveUrl}
      <button
        class="web-read-cta-button"
        onclick={handleOpenWebsite}
        type="button"
      >
        {openButtonText}
      </button>
    {/if}
  {/snippet}

  {#snippet content()}
    <div class="web-read-fullscreen-content">
      <!-- "Text only preview, X words" label - only show if we have content -->
      {#if totalWordCount > 0}
        <div class="text-preview-label">
          <span>{$text('embeds.web_read_text_preview')}</span>
          <span>{totalWordCount.toLocaleString()} words</span>
        </div>
      {/if}
      
      <!-- Content card with rendered markdown -->
      {#if results.length === 0}
        <!-- No results yet - show URL info if available, otherwise placeholder -->
        <div class="no-results">
          {#if effectiveUrl}
            <div class="pending-content">
              <p class="pending-url">{effectiveUrl}</p>
              <p class="pending-message">{$text('embeds.web_read_loading_content')}</p>
            </div>
          {:else}
            <p>{$text('embeds.web_read_no_content')}</p>
          {/if}
        </div>
      {:else}
        <div class="content-card">
          {#each results as result, index}
            <div class="result-content">
              {#if index in renderedMarkdowns && renderedMarkdowns[index]}
                <div class="markdown-content">
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown stores only DOMPurify allowlist output or an HTML-escaped text fallback -->
                  {@html renderedMarkdowns[index]}
                </div>
              {:else if result.markdown}
                <div class="markdown-loading">
                  <p>{$text('embeds.web_read_loading_content')}</p>
                </div>
              {:else}
                <div class="no-content">
                  <p>{$text('embeds.web_read_no_content')}</p>
                </div>
              {/if}
            </div>
            
            {#if index < results.length - 1}
              <hr class="result-divider" />
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/snippet}
  
</UnifiedEmbedFullscreen>

<style>
  /* ===========================================
     Web Read Fullscreen Content
     =========================================== */
  
  .web-read-fullscreen-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: var(--spacing-12);
    padding-bottom: var(--spacing-20);
  }
  
  /* ===========================================
     Banner CTA Button ("Open on {hostname}")
     =========================================== */

  .web-read-cta-button {
    background-color: var(--color-button-primary);
    color: white;
    border: none;
    border-radius: var(--radius-8);
    padding: 12px 30px;
    font-family: 'Lexend Deca', sans-serif;
    font-size: null;
    font-weight: 500;
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-in-out);
    filter: drop-shadow(0px 4px 4px rgba(0, 0, 0, 0.25));
    min-width: 200px;
    height: 46px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .web-read-cta-button:hover {
    background-color: var(--color-button-primary-hover);
    scale: 1.02;
  }

  .web-read-cta-button:active {
    background-color: var(--color-button-primary-pressed);
    scale: 0.98;
    filter: none;
  }
  /* ===========================================
     Text Preview Label
     =========================================== */
  
  .text-preview-label {
    font-size: var(--font-size-small);
    font-weight: 700;
    color: var(--color-grey-70);
    text-align: center;
    margin-bottom: var(--spacing-8);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
    margin-top: 15px;
  }
  
  /* ===========================================
     Content Card (white background with markdown)
     =========================================== */
  
  .no-results {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 200px;
    color: var(--color-grey-70);
    font-size: var(--font-size-p);
    text-align: center;
  }
  
  /* Pending content display when URL is available but results haven't loaded */
  .pending-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--spacing-6);
  }
  
  .pending-url {
    font-size: var(--font-size-small);
    color: var(--color-grey-80);
    word-break: break-all;
    max-width: 400px;
  }
  
  .pending-message {
    font-size: var(--font-size-small);
    color: var(--color-grey-60);
    font-style: italic;
  }
  
  .content-card {
    background-color: var(--color-grey-0);
    border-radius: 30px;
    padding: var(--spacing-12);
    width: calc(100% - 40px);
    max-width: 722px;
    margin: 0 auto;
    box-shadow: 0 -4px 8px rgba(0, 0, 0, 0.1);
    min-height: 300px;
  }
  
  .result-content {
    margin-bottom: var(--spacing-12);
  }
  
  .result-content:last-child {
    margin-bottom: 0;
  }
  
  .markdown-loading,
  .no-content {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100px;
    color: var(--color-grey-70);
    font-size: var(--font-size-small);
  }
  
  /* ===========================================
     Markdown Content Styling
     =========================================== */
  
  .markdown-content {
    font-size: var(--font-size-p);
    line-height: 1.7;
    color: var(--color-grey-100);
    word-wrap: break-word;
  }
  
  .markdown-content :global(h1) {
    font-size: var(--font-size-xl);
    font-weight: 700;
    margin: 20px 0 12px 0;
    color: var(--color-grey-100);
  }
  
  .markdown-content :global(h2) {
    font-size: var(--font-size-h3-mobile);
    font-weight: 700;
    margin: 16px 0 10px 0;
    color: var(--color-grey-100);
  }
  
  .markdown-content :global(h3) {
    font-size: var(--font-size-p);
    font-weight: 700;
    margin: 14px 0 8px 0;
    color: var(--color-grey-100);
  }
  
  .markdown-content :global(p) {
    margin: 12px 0;
  }
  
  .markdown-content :global(strong) {
    font-weight: 700;
    color: var(--color-grey-100);
  }
  
  .markdown-content :global(em) {
    font-style: italic;
  }
  
  /* Links styled with purple gradient (matches Figma design) */
  .markdown-content :global(a) {
    background: linear-gradient(133.68deg, rgba(89, 81, 208, 1) 9.04%, rgba(125, 116, 255, 1) 90.06%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
    text-decoration: none;
    font-weight: 700;
  }
  
  .markdown-content :global(a:hover) {
    text-decoration: underline;
  }
  
  .markdown-content :global(ul),
  .markdown-content :global(ol) {
    margin: 12px 0;
    padding-left: var(--spacing-12);
  }
  
  .markdown-content :global(li) {
    margin: 6px 0;
  }
  
  .markdown-content :global(code) {
    background-color: var(--color-grey-20);
    padding: var(--spacing-1) var(--spacing-3);
    border-radius: var(--radius-1);
    font-family: 'Courier New', monospace;
    font-size: var(--font-size-small);
  }
  
  .markdown-content :global(pre) {
    background-color: var(--color-grey-20);
    padding: var(--spacing-8);
    border-radius: var(--radius-3);
    overflow-x: auto;
    margin: 16px 0;
  }
  
  .markdown-content :global(pre code) {
    background-color: transparent;
    padding: 0;
  }
  
  .markdown-content :global(blockquote) {
    border-left: 3px solid var(--color-grey-40);
    padding-left: var(--spacing-8);
    margin: 16px 0;
    color: var(--color-grey-80);
    font-style: italic;
  }
  
  /* Images - constrain large images, keep small ones at natural size */
  .markdown-content :global(img) {
    max-width: 100%;
    border-radius: var(--radius-4);
    height: auto;
    display: block;
    margin: 16px 0;
  }
  
  /* Result divider */
  .result-divider {
    border: none;
    border-top: 1px solid var(--color-grey-30);
    margin: 24px 0;
  }
  
  /* ===========================================
     Container Query Responsive Adjustments
     =========================================== */
  
  @container fullscreen (max-width: 500px) {
    .web-read-fullscreen-content {
      padding-top: var(--spacing-8);
    }
    
    .content-card {
      width: calc(100% - 20px);
      padding: var(--spacing-8);
    }
    
    .markdown-content {
      font-size: null;
    }
  }
</style>
