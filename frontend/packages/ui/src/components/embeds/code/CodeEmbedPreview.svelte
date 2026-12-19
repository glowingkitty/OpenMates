<!--
  frontend/packages/ui/src/components/embeds/CodeEmbedPreview.svelte
  
  Preview component for Code embeds.
  figma-visual-proof: not-required. The diff card follows the owner's written code-card requirements (5 Dec), checked by the code-diff-file-view component spec screenshots.
  Uses UnifiedEmbedPreview as base and provides code-specific details content.
  
  Details content structure:
  - Processing: "Generating..." placeholder
  - Finished: Syntax-highlighted code preview (max 8 lines)
  - Error: Empty placeholder with code icon
  
  Sizes:
  - Desktop: 300x200px
  - Mobile: 150x290px
-->

<script lang="ts">
  import { onMount } from 'svelte';
  // Import highlight.js themes - github theme for light mode (good contrast), github-dark for dark mode
  // We import github-dark as base (used for dark mode) and override for light mode via CSS below
  import 'highlight.js/styles/github-dark.css';
  // Import shared highlighting utilities (includes all language support + Svelte)
  import { highlightToElement, highlightToLines } from './codeHighlighting';
  import DiffFileView from './DiffFileView.svelte';
  import { diffFileLines, diffPreviewWindow, diffStats, languageFromPath } from './diffFileView';
  import { copyToClipboard } from '../../../utils/clipboardUtils';
  import { notificationStore } from '../../../stores/notificationStore';
  import UnifiedEmbedPreview from '../UnifiedEmbedPreview.svelte';
  import { text } from '@repo/ui';
  import { countCodeLines, formatLanguageName, parseCodeEmbedContent } from './codeEmbedContent';
  import InteractiveHtmlFrame from './InteractiveHtmlFrame.svelte';
  import ProgressiveHtmlFrame from './ProgressiveHtmlFrame.svelte';
  import SvgEmbedImage from './SvgEmbedImage.svelte';
  import { isInteractiveHtmlCode, resolveCodePreviewKind } from './interactiveHtmlSandbox';
  import { restorePIIInText, replacePIIOriginalsWithPlaceholders } from '../../enter_message/services/piiDetectionService';
  import { embedPIIStore, addEmbedPIIMappings, removeEmbedPIIMappings } from '../../../stores/embedPIIStore';
  import { loadEmbedPIIMappings } from '../../enter_message/services/codeEmbedService';
  import { getExampleChatEmbedPiiMappings, isExampleChat } from '../../../demo_chats/exampleChatStore';
  import type { PIIMapping } from '../../../types/chat';
  import { chatDB } from '../../../services/db';
  import { getCodeRunOutputForEmbed } from '../../../services/db/codeRunOutputs';
  import type { CodeRunOutput } from '../../../types/chat';
  
  /**
   * Props for code embed preview
   */
  interface Props {
    /** Unique embed ID */
    id: string;
    /** Captured source chat for public example embed and PII lookup. */
    chatId?: string;
    /** Programming language */
    language?: string;
    /** Filename */
    filename?: string;
    /** Number of lines in the code */
    lineCount?: number;
    /** Processing status */
    status: 'processing' | 'finished' | 'error';
    /** Task ID for cancellation */
    taskId?: string;
    /** Whether to use mobile layout */
    isMobile?: boolean;
    /** Click handler for fullscreen */
    onFullscreen: () => void;
    /** Code content (full code for preview extraction) */
    codeContent?: string;
    /** Reviewed public fixture output, when present. */
    codeRunOutput?: string;
    /** App metadata override for source-like embeds that reuse code rendering */
    appId?: string;
    skillId?: string;
    skillIconName?: string;
    /** Local-only anonymous file preview that cannot upload until signup. */
    needsSignup?: boolean;
    /** Inline editor preview with no persisted embed record yet. */
    presentationOnly?: boolean;
  }
  
  let {
    id,
    chatId,
    language: languageProp = '',
    filename: filenameProp,
    lineCount: lineCountProp = 0,
    status: statusProp,
    taskId: taskIdProp,
    isMobile = false,
    onFullscreen,
    codeContent: codeContentProp = '',
    codeRunOutput = '',
    appId = 'code',
    skillId = 'code',
    skillIconName = 'coding',
    needsSignup = false,
    presentationOnly = false
  }: Props = $props();
  
  // Local reactive state for embed data - these can be updated when embed data changes
  // CRITICAL: Using $state allows us to update these values when we receive embed updates
  // via the onEmbedDataUpdated callback from UnifiedEmbedPreview
  // This enables real-time updates during streaming without requiring page reload
  let localCodeContent = $state<string>('');
  let localLanguage = $state<string>('');
  let localFilename = $state<string | undefined>(undefined);
  let localLineCount = $state<number>(0);
  let localStatus = $state<'processing' | 'finished' | 'error'>('processing');
  let localTaskId = $state<string | undefined>(undefined);
  let storeResolved = $state(false);

  // Initialize local state from props
  $effect(() => {
    if (!storeResolved) {
      localCodeContent = codeContentProp || '';
      localLanguage = languageProp || '';
      localFilename = filenameProp;
      localLineCount = lineCountProp || 0;
      localStatus = statusProp || 'processing';
      localTaskId = taskIdProp;
    }
  });
  
  // Use local state as the source of truth (allows updates from embed events)
  let codeContent = $derived(localCodeContent);
  let language = $derived(localLanguage);
  let filename = $derived(localFilename);
  let lineCount = $derived(localLineCount);
  let status = $derived(localStatus);
  let taskId = $derived(localTaskId);
  
  // Maximum lines to show in preview
  // Large variant (400px container): user-visible lines. The per-line gutter rendering
  // (0.8rem/19.2px per line) would fit ~16 lines in 323px usable height; we show 21
  // so the last partial line is visible, confirming there is more content below.
  const MAX_PREVIEW_LINES_STANDARD = 8;
  const MAX_PREVIEW_LINES_LARGE = 21;
  
  // Reference to the code element for syntax highlighting
  let codeElement: HTMLElement | null = $state(null);
  // isLargePreview is set reactively from the snippet param (isLarge).
  // This drives previewLines and syntax highlighting to use more lines
  // when the embed is rendered in the expanded (400px) large container.
  let isLargePreview = $state(false);
  let savedRunOutputText = $state('');
  let savedRunOutputId = $state<string | null>(null);

  const MAX_OUTPUT_PREVIEW_LINES_STANDARD = 8;
  const MAX_OUTPUT_PREVIEW_LINES_LARGE = 18;

  async function loadSavedRunOutput() {
    if (!id || presentationOnly) return;
    if (chatId && isExampleChat(chatId)) {
      savedRunOutputText = codeRunOutput;
      savedRunOutputId = codeRunOutput ? `example:${chatId}:${id}` : null;
      return;
    }
    try {
      const output = await getCodeRunOutputForEmbed(chatDB, id);
      if (!output) return;
      applySavedRunOutput(output);
    } catch (error) {
      console.warn('[CodeEmbedPreview] Failed to load saved code run output:', error);
    }
  }

  function applySavedRunOutput(output: CodeRunOutput | null | undefined) {
    if (!output) return;
    if (output.embed_id !== id || !output.output.trim()) return;
    if (savedRunOutputId === output.id && savedRunOutputText === output.output) return;
    savedRunOutputId = output.id;
    savedRunOutputText = output.output;
  }

  let savedRunOutputPreviewText = $derived.by(() => {
    if (!savedRunOutputText) return '';
    const maxLines = isLargePreview ? MAX_OUTPUT_PREVIEW_LINES_LARGE : MAX_OUTPUT_PREVIEW_LINES_STANDARD;
    const lines = savedRunOutputText.split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(-maxLines).join('\n');
  });

  onMount(() => {
    void loadSavedRunOutput();
    const handleSyncedOutput = (event: Event) => {
      if (chatId && isExampleChat(chatId)) return;
      applySavedRunOutput((event as CustomEvent<CodeRunOutput>).detail);
    };
    window.addEventListener('codeRunOutputSynced', handleSyncedOutput);
    return () => window.removeEventListener('codeRunOutputSynced', handleSyncedOutput);
  });

  // Subscribe to the global embed PII store to get the current chat's PII state.
  // This allows the preview to reactively apply PII masking without needing
  // to receive props from the parent (previews are mounted imperatively via mount()).
  let embedPIIState = $state({ mappings: [] as import('../../../types/chat').PIIMapping[], revealed: false });
  let exampleEmbedPIIMappings = $state<PIIMapping[]>([]);
  $effect(() => {
    const unsub = embedPIIStore.subscribe((state) => { embedPIIState = state; });
    return unsub;
  });

  // Load embed-level PII mappings from EmbedStore and register them in the global store.
  // These cover PII that was redacted when the code embed was created (file drop or paste).
  // They are stored separately from the embed content (under embed_pii:{embed_id}, master-key
  // encrypted) so they are never exposed via share links.
  // We clean up on unmount to avoid stale mappings if the embed is removed from view.
  $effect(() => {
    if (!id) return;
    if (chatId && isExampleChat(chatId)) {
      exampleEmbedPIIMappings = getExampleChatEmbedPiiMappings(id, chatId) ?? [];
      return;
    }
    let cancelled = false;
    loadEmbedPIIMappings(id).then((mappings) => {
      if (cancelled) return;
      if (mappings.length > 0) {
        addEmbedPIIMappings(id, mappings);
      }
    });
    return () => {
      cancelled = true;
      removeEmbedPIIMappings(id);
    };
  });

  /**
   * Apply PII masking to the raw code string before parsing/displaying in preview.
   * Mirrors the same logic in CodeEmbedFullscreen.
   */
  let piiProcessedCodeContent = $derived.by(() => {
    const mappings = chatId && isExampleChat(chatId) ? exampleEmbedPIIMappings : embedPIIState.mappings;
    const { revealed } = embedPIIState;
    if (!mappings.length || !codeContent) return codeContent;
    if (revealed) {
      return restorePIIInText(codeContent, mappings);
    } else {
      return replacePIIOriginalsWithPlaceholders(codeContent, mappings);
    }
  });

  // Parse code content to extract language, filename, and actual code
  let parsedContent = $derived.by(() => parseCodeEmbedContent(piiProcessedCodeContent, { language, filename }));
  let renderCodeContent = $derived(parsedContent.code);
  let renderLanguage = $derived(parsedContent.language || '');
  let renderFilename = $derived(parsedContent.filename);
  let displayLanguage = $derived.by(() => formatLanguageName(renderLanguage));
  let visualKind = $derived(resolveCodePreviewKind(renderLanguage, renderFilename, renderCodeContent));
  // SVG embeds render as an image, progressively while streaming.
  let showSvgImage = $derived(visualKind === 'svg' && (!!renderCodeContent || status === 'processing'));
  // Finished HTML embeds render as a live sandboxed visual instead of source.
  let showInteractiveHtml = $derived(
    status === 'finished' && !!renderCodeContent && isInteractiveHtmlCode(renderLanguage, renderFilename)
  );
  // Streaming HTML shows the script-free partial document until generation ends.
  let showProgressiveHtml = $derived(
    status === 'processing' && !!renderCodeContent && isInteractiveHtmlCode(renderLanguage, renderFilename)
  );

  let previewLines = $derived.by(() => {
    const c = renderCodeContent;
    if (!c) return [];
    const lines = c.split('\n');
    const maxLines = isLargePreview ? MAX_PREVIEW_LINES_LARGE : MAX_PREVIEW_LINES_STANDARD;
    return lines.slice(0, maxLines);
  });
  
  let previewText = $derived(previewLines.join('\n'));

  // A Project file edit shows the real file around the change, never raw diff text.
  let isDiffEmbed = $derived(renderLanguage === 'diff' && !!renderFilename);
  let diffWindow = $derived(
    isDiffEmbed ? diffPreviewWindow(diffFileLines(renderCodeContent)) : []
  );

  // Per-line highlighted HTML for the large variant (mirrors CodeEmbedFullscreen structure).
  // Only computed when isLargePreview to avoid unnecessary work in the small variant.
  let largeHighlightedLines = $derived.by(() => {
    if (!isLargePreview || !renderCodeContent) return [];
    return highlightToLines(previewText, renderLanguage);
  });
  
  // Calculate actual line count from content if not provided
  let actualLineCount = $derived.by(() => {
    if (lineCount > 0) return lineCount;
    return countCodeLines(renderCodeContent);
  });
  
  // Build skill name for BasicInfosBar: filename (or "Code snippet") on first line
  // Second line will be handled by showStatus (line count + language)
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
  
  // Build status text: line count + language (always use code_info.text format).
  // When line count is not yet available (embed data still loading from EmbedStore),
  // fall back to just the display language so "Completed" is never shown.
  let statusText = $derived.by(() => {
    if (needsSignup && status === 'finished') return $text('app_skills.pdf.view.signup_to_upload');

    const lineCount = actualLineCount;
    if (isDiffEmbed) {
      const { added, removed } = diffStats(renderCodeContent);
      return `${$text('embeds.projects.folder_card.state_changed')}, +${added} −${removed}`;
    }
    const languageToShow = displayLanguage;

    if (lineCount > 0) {
      // Full info: "42 lines, Python"
      const lineCountText = lineCount === 1
        ? $text('embeds.code_line_singular')
        : $text('embeds.code_line_plural');
      return languageToShow
        ? `${lineCount} ${lineCountText}, ${languageToShow}`
        : `${lineCount} ${lineCountText}`;
    }

    // Line count not available yet — show language only so we never fall back to "Completed"
    if (languageToShow) return languageToShow;

    // Last resort: return a single space so BasicInfosBar uses customStatusText
    // (a non-empty customStatusText suppresses the default "Completed" fallback)
    return ' ';
  });
  
  // Apply syntax highlighting for the small variant (uses highlightToElement on a <code> element).
  // Large variant uses highlightToLines (reactive derived) — no manual DOM update needed.
  onMount(() => {
    if (!isLargePreview) highlightToElement(codeElement, previewText, renderLanguage);
  });
  
  // Re-highlight small variant when code content changes
  $effect(() => {
    if (!isLargePreview) highlightToElement(codeElement, previewText, renderLanguage);
  });
  
  /**
   * Decoded content structure from embed data updates
   * Contains the parsed code embed data from the server
   */
  interface DecodedCodeContent {
    code?: string;
    language?: string;
    filename?: string;
    line_count?: number;
    lineCount?: number;
    task_id?: string;
  }

  /**
   * Handle embed data updates from UnifiedEmbedPreview
   * Called when the parent component receives and decodes updated embed data
   * This enables real-time updates during streaming without requiring page reload
   */
  function handleEmbedDataUpdated(data: { status: string; decodedContent: DecodedCodeContent | null }) {
    // Update local state from decoded content
    if (data.decodedContent) {
      // Update code content if available
      if (data.decodedContent.code !== undefined) {
        localCodeContent = data.decodedContent.code || '';
      }
      
      // Update language if available
      if (data.decodedContent.language !== undefined) {
        localLanguage = data.decodedContent.language || '';
      }
      
      // Update filename if available
      if (data.decodedContent.filename !== undefined) {
        localFilename = data.decodedContent.filename;
      }
      
      // Update line count if available
      const updatedLineCount = data.decodedContent.lineCount ?? data.decodedContent.line_count;
      if (updatedLineCount !== undefined) {
        localLineCount = updatedLineCount || 0;
      }
      
      // Update task ID if available
      if (data.decodedContent.task_id !== undefined) {
        localTaskId = data.decodedContent.task_id;
      }
    }
    
    // Update status
    if (data.status) {
      localStatus = data.status as 'processing' | 'finished' | 'error';
    }
    if (data.status !== 'processing') {
      storeResolved = true;
    }
  }
  
  // Handle stop button click (not applicable for code, but included for consistency)
  async function handleStop() {
    // Code embeds don't have cancellable tasks, but we include this for API consistency
  }
  async function copyPreviewContent() {
    try {
      const result = await copyToClipboard(renderCodeContent);
      if (!result.success) throw new Error(result.error || 'Copy failed');
      notificationStore.success($text('embeds.copied_to_clipboard'));
    } catch {
      notificationStore.error($text('embeds.copy_failed'));
    }
  }
</script>

<UnifiedEmbedPreview
  previewTools={true}
  {id}
  {presentationOnly}
  {appId}
  {skillId}
  {skillIconName}
  {status}
  {skillName}
  {taskId}
  {isMobile}
  {onFullscreen}
  onStop={handleStop}
  showStatus={true}
  customStatusText={statusText}
  showSkillIcon={false}
  onEmbedDataUpdated={handleEmbedDataUpdated}
>
  {#snippet resultPrimaryAction()}
    {#if status === 'finished' && !!renderCodeContent}<button type="button" aria-label={$text('common.copy')} title={$text('common.copy')} data-testid="preview-copy" onclick={(event) => { event.stopPropagation(); void copyPreviewContent(); }}><span class="clickable-icon icon_copy" aria-hidden="true"></span></button>{/if}
  {/snippet}

	  {#snippet details({ isMobile: isMobileLayout, isLarge: isLargeLayout })}
	    {(isLargePreview = isLargeLayout, undefined)}
	    <div class="code-details" class:mobile={isMobileLayout}>
	      {#if savedRunOutputPreviewText}
	        <div class="code-run-output-preview" data-testid="code-run-output-preview">
	          <pre>{savedRunOutputPreviewText}</pre>
	        </div>
	      {:else if showSvgImage}
        <div class="interactive-html-preview" class:large={isLargePreview} data-testid="svg-embed-preview">
          <SvgEmbedImage code={renderCodeContent} title={renderFilename || displayLanguage} streaming={status === 'processing'} />
        </div>
      {:else if showProgressiveHtml}
        <div class="interactive-html-preview" class:large={isLargePreview}>
          <ProgressiveHtmlFrame code={renderCodeContent} title={renderFilename || displayLanguage} />
        </div>
      {:else if showInteractiveHtml}
	        <div class="interactive-html-preview" class:large={isLargePreview}>
	          <InteractiveHtmlFrame code={renderCodeContent} title={renderFilename || displayLanguage} interactive={false} />
	        </div>
	      {:else if isDiffEmbed && diffWindow.length > 0}
	        <div class="code-preview-container diff-preview-container">
	          <DiffFileView lines={diffWindow} language={languageFromPath(renderFilename)} clip={true} testId="code-preview-diff" />
	        </div>
	      {:else if renderCodeContent}
	        <!-- Code preview with syntax highlighting -->
	        <div class="code-preview-container">
	          {#if isLargePreview}
	            <!-- Large variant: per-line gutter rendering matching CodeEmbedFullscreen -->
	            <div class="preview-lines-container">
	              {#each largeHighlightedLines as lineHtml, i}
	                <div class="preview-line">
	                  <span class="preview-line-gutter" aria-hidden="true">{i + 1}</span>
	                  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
	                  <code class="preview-line-text">{@html lineHtml}</code>
	                </div>
	              {/each}
	            </div>
	          {:else}
	            <!-- Small variant: single highlighted block -->
	            <pre class="code-preview"><code bind:this={codeElement}>{previewText}</code></pre>
	          {/if}
	        </div>
	      {:else if status === 'processing'}
	        <!-- Processing state -->
	        <div class="processing-placeholder">
          <span class="processing-dot"></span>
          <span class="processing-text">{$text('common.processing')}</span>
        </div>
      {:else}
        <!-- Error/empty state -->
        <div class="empty-placeholder">
          <div class="code-icon" data-skill-icon="coding"></div>
        </div>
      {/if}
    </div>
  {/snippet}
</UnifiedEmbedPreview>

<style>
  /* ===========================================
     Code Details Content
     =========================================== */
  
  .code-details {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
    min-height: 0;
    /* Ensure no background shows through during 3D transforms */
    background: transparent;
  }
  
  /* Code starts right under the header and fills the card; longer code fades out at
     the bottom instead of being cut mid-line (owner-approved, TASK-3650). */
  .code-details:not(.mobile) {
    justify-content: flex-start;
    flex: 1;
  }

  .code-details:not(.mobile) .code-preview-container {
    flex: 1 1 auto;
  }

  :global(.details-section:has(> .code-details:not(.mobile))) {
    position: relative;
    padding-bottom: 0;
  }

  :global(.details-section:has(> .code-details:not(.mobile)))::after {
    content: '';
    position: absolute;
    z-index: 1;
    pointer-events: none;
    inset: auto 0 0;
    height: 16px;
    background: linear-gradient(transparent, var(--color-grey-0));
  }
  
  /* Mobile layout: top-aligned content */
  .code-details.mobile {
    justify-content: flex-start;
  }
  
  /* Live HTML visual (sandboxed iframe) */
  .interactive-html-preview {
    width: 100%;
    height: 160px;
    border-radius: var(--radius-3);
    overflow: hidden;
  }

  .interactive-html-preview.large {
    height: 320px;
  }

  /* Code preview container */
  .code-preview-container {
    position: relative;
    flex: 0 1 auto;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    /* Ensure no background shows through during 3D transforms */
    background: transparent;
  }
  
  /* Owner, 6 Dec: edit cards use the card's width; lines run nearly to its edges and are cut off there. */
  .diff-preview-container {
    margin: 0 calc(var(--spacing-2) - 20px);
  }

  .code-preview {
    margin: 0;
    /* Short snippets must clear the rounded bottom corners as well as the header. */
    padding: 0.75rem 0;
    font-size: 0.75rem;
    line-height: 1.5;
    overflow: hidden;
    white-space: pre;
    font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', 'Consolas', monospace;
    /* Force transparent background - override any inherited styles */
    background: transparent !important;
    color: var(--color-font-primary);
    width: 100%;
    height: auto;
    display: block;
    flex: 0 1 auto;
    min-height: 0;
  }
  
  .code-details.mobile .code-preview {
    font-size: var(--font-size-tiny);
    line-height: 1.4;
  }
  
  .code-preview code {
    display: block;
    color: var(--color-font-primary);
    background: transparent !important;
    padding: 0;
    margin: 0;
    font-size: inherit;
    line-height: inherit;
    font-family: inherit;
  }

  .code-run-output-preview {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    border: 1px solid #2d3748;
    border-radius: var(--radius-3);
    background: #050b12;
    color: #d1d5db;
    color-scheme: dark;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
  }

  .code-run-output-preview pre {
    margin: 0;
    width: 100%;
    padding: var(--spacing-4);
    overflow: hidden;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', 'Consolas', monospace;
    font-size: 0.75rem;
    line-height: 1.5;
    background: transparent;
    color: inherit;
  }

  .code-details.mobile .code-run-output-preview pre {
    font-size: var(--font-size-tiny);
    line-height: 1.4;
  }
  
  /* Override highlight.js theme backgrounds - embeds use parent background */
  .code-preview code:global(.hljs) {
    background: transparent !important;
  }
  
  /* Syntax highlighting colors - basic support */
  .code-preview code :global(.keyword) {
    color: var(--color-syntax-keyword, #c678dd);
  }
  
  .code-preview code :global(.string) {
    color: var(--color-syntax-string, #98c379);
  }
  
  .code-preview code :global(.comment) {
    color: var(--color-syntax-comment, #5c6370);
  }
  
  .code-preview code :global(.function) {
    color: var(--color-syntax-function, #61afef);
  }
  
  .code-preview code :global(.number) {
    color: var(--color-syntax-number, #d19a66);
  }
  
  .processing-placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    gap: var(--spacing-4);
    color: var(--color-font-secondary);
  }
  
  .processing-dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background-color: var(--color-primary);
    animation: pulse 1.5s ease-in-out infinite;
  }
  
  .processing-text {
    font-size: var(--font-size-xxs);
  }
  
  @keyframes pulse {
    0%, 100% {
      opacity: 0.5;
      transform: scale(0.9);
    }
    50% {
      opacity: 1;
      transform: scale(1);
    }
  }
  
  .empty-placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    color: var(--color-font-tertiary);
  }
  
  .empty-placeholder .code-icon {
    width: 48px;
    height: 48px;
    opacity: 0.3;
    background-color: var(--color-font-tertiary);
    -webkit-mask-image: url('@openmates/ui/static/icons/coding.svg');
    mask-image: url('@openmates/ui/static/icons/coding.svg');
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
  }
  
  /* ===========================================
     Skill Icon Styling (skill-specific)
     =========================================== */
  
  /* Code skill icon - this is skill-specific and belongs here, not in UnifiedEmbedPreview */
  :global(.unified-embed-preview .skill-icon[data-skill-icon="coding"]) {
    -webkit-mask-image: url('@openmates/ui/static/icons/coding.svg');
    mask-image: url('@openmates/ui/static/icons/coding.svg');
  }
  
  :global(.unified-embed-preview.mobile .skill-icon[data-skill-icon="coding"]) {
    -webkit-mask-image: url('@openmates/ui/static/icons/coding.svg');
    mask-image: url('@openmates/ui/static/icons/coding.svg');
  }

  /* ===========================================
     Light Mode Contrast Fix for Syntax Highlighting
     highlight.js github-dark theme has hardcoded dark background colors
     which show poor contrast in light mode (light card background + dark theme colors).
     We override the hljs token colors for light mode using github light theme colors.
     =========================================== */

  /* Light mode: use github light theme colors for good contrast on light backgrounds */
  :global([data-theme="light"] .unified-embed-preview .hljs-doctag),
  :global([data-theme="light"] .unified-embed-preview .hljs-keyword),
  :global([data-theme="light"] .unified-embed-preview .hljs-meta .hljs-keyword),
  :global([data-theme="light"] .unified-embed-preview .hljs-template-tag),
  :global([data-theme="light"] .unified-embed-preview .hljs-template-variable),
  :global([data-theme="light"] .unified-embed-preview .hljs-type),
  :global([data-theme="light"] .unified-embed-preview .hljs-variable\.language_) {
    /* github light: prettylights-syntax-keyword */
    color: #d73a49; /* intentional: syntax highlight color, must be hardcoded */
  }

  :global([data-theme="light"] .unified-embed-preview .hljs-title),
  :global([data-theme="light"] .unified-embed-preview .hljs-title\.class_),
  :global([data-theme="light"] .unified-embed-preview .hljs-title\.function_) {
    /* github light: prettylights-syntax-entity */
    color: #6f42c1; /* intentional: syntax highlight color, must be hardcoded */
  }

  :global([data-theme="light"] .unified-embed-preview .hljs-attr),
  :global([data-theme="light"] .unified-embed-preview .hljs-attribute),
  :global([data-theme="light"] .unified-embed-preview .hljs-literal),
  :global([data-theme="light"] .unified-embed-preview .hljs-number),
  :global([data-theme="light"] .unified-embed-preview .hljs-operator),
  :global([data-theme="light"] .unified-embed-preview .hljs-variable),
  :global([data-theme="light"] .unified-embed-preview .hljs-selector-attr),
  :global([data-theme="light"] .unified-embed-preview .hljs-selector-class),
  :global([data-theme="light"] .unified-embed-preview .hljs-selector-id) {
    /* github light: prettylights-syntax-constant */
    color: #005cc5; /* intentional: syntax highlight color, must be hardcoded */
  }

  :global([data-theme="light"] .unified-embed-preview .hljs-regexp),
  :global([data-theme="light"] .unified-embed-preview .hljs-string),
  :global([data-theme="light"] .unified-embed-preview .hljs-meta .hljs-string) {
    /* github light: prettylights-syntax-string */
    color: #032f62; /* intentional: syntax highlight color, must be hardcoded */
  }

  :global([data-theme="light"] .unified-embed-preview .hljs-built_in),
  :global([data-theme="light"] .unified-embed-preview .hljs-symbol) {
    /* github light: prettylights-syntax-variable */
    color: #e36209; /* intentional: syntax highlight color, must be hardcoded */
  }

  :global([data-theme="light"] .unified-embed-preview .hljs-comment),
  :global([data-theme="light"] .unified-embed-preview .hljs-code),
  :global([data-theme="light"] .unified-embed-preview .hljs-formula) {
    /* github light: prettylights-syntax-comment */
    color: #6a737d; /* intentional: syntax highlight color, must be hardcoded */
  }

  :global([data-theme="light"] .unified-embed-preview .hljs-name),
  :global([data-theme="light"] .unified-embed-preview .hljs-bullet),
  :global([data-theme="light"] .unified-embed-preview .hljs-deletion) {
    /* github light: prettylights-syntax-markup */
    color: #b31d28; /* intentional: syntax highlight color, must be hardcoded */
  }

  :global([data-theme="light"] .unified-embed-preview .hljs-section),
  :global([data-theme="light"] .unified-embed-preview .hljs-link) {
    color: #0366d6; /* intentional: syntax highlight color, must be hardcoded */
  }

  /* In light mode the base hljs text should be dark for readability */
  :global([data-theme="light"] .unified-embed-preview code.hljs) {
    color: #24292e; /* intentional: github light base text color, must be hardcoded */
  }

  /* Large preview: use 0.8rem (≈12.8px) so more lines fit in the 400px container. */
  @container embed-preview (min-width: 401px) {
    .code-preview {
      font-size: 0.8rem;
      padding-top: 1rem;
    }
  }

  /* ===========================================
     Large preview: per-line gutter rendering
     Mirrors CodeEmbedFullscreen .code-lines-container structure.
     =========================================== */

  /* Container for all preview lines — overflow hidden to clip at card edge */
  .preview-lines-container {
    width: 100%;
    overflow: hidden;
    font-size: 0.8rem;
    line-height: 1.5;
    font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Fira Mono', 'Consolas', monospace;
    padding-block: 1rem 0.75rem;
  }

  /* Each line: gutter number on left, code text on right */
  .preview-line {
    display: flex;
    align-items: baseline;
    white-space: pre;
  }

  /* Gutter: right-aligned line numbers, not selectable, dimmed */
  .preview-line-gutter {
    flex: 0 0 auto;
    min-width: 32px;
    padding-right: var(--spacing-5);
    text-align: right;
    color: var(--color-font-tertiary);
    user-select: none;
    -webkit-user-select: none;
    font-size: inherit;
    line-height: inherit;
    font-family: inherit;
  }

  /* Code text: no wrapping, inherits font */
  .preview-line-text {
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
  }
</style>
