<!--
  frontend/packages/ui/src/components/embeds/EmbedTopBar.svelte
  Native Swift counterparts: apple/OpenMates/Sources/Features/Embeds/Grouping/EmbedFullscreenContainer.swift
    (EmbedFullscreenTopBar; Enhance state: Features/Embeds/Views/EmbedVersionEditControls.swift)

  Action button row rendered at the top of every embed fullscreen view.
  Overlays the scrollable header and content. Shared overlap detection switches
  controls to translucent backgrounds and white icons while over the banner.

  Layout:
  - Left side: Report issue, responsive Share, and More with secondary actions
  - Right side: Close button

  All buttons use the same pill-wrapper + circular-icon design as the new-chat
  button in ActiveChat.svelte.
-->

<script lang="ts">
  import { getContext } from 'svelte';
  import { EMBED_CHAT_CONTEXT, type EmbedChatContext } from '../../types/embedFullscreen';
  import { tooltip } from '../../actions/tooltip';
  import HeaderActionMenu from '../HeaderActionMenu.svelte';
  import WorkspaceReportIssueButton from '../workspace/WorkspaceReportIssueButton.svelte';
  import { text } from '@repo/ui';
  import { headerOverlayControls } from '../../actions/headerOverlayControls';

  interface Props {
    /** Embed-specific secondary actions; omitted for existing embeds. */
    headerPrimaryAction?: import('svelte').Snippet;
    headerActions?: import('svelte').Snippet;
    headerActionCount?: number;
    /** Whether to show the "restore chat" button (ultra-wide side-by-side mode). */
    showChatButton?: boolean;
    /** Whether to show the share button (default true). */
    showShare?: boolean;
    /** Whether to show the copy button (truthy = show). */
    showCopy?: boolean;
    /** Whether to show the download button (truthy = show). */
    showDownload?: boolean;
    /** Optional prepared download URL. When set, the download action renders as a native anchor. */
    downloadHref?: string | null;
    /** Suggested filename for native anchor downloads. */
    downloadFilename?: string;
    /** Label of the main download action; defaults to the generic "Download". */
    downloadLabel?: string;
    /** Optional second download in PDF format, shown next to the main download. */
    onDownloadPdf?: () => void;
    /** Whether to show the add-to-calendar button (truthy = show). */
    showCalendar?: boolean;
    /** Whether to show the preview/render button (for markdown/HTML code embeds). */
    showPreview?: boolean;
    /** Whether to show the code run button. */
    showRun?: boolean;
    /** Whether a code run is currently active (highlights the button). */
    runActive?: boolean;
    /** Whether preview mode is currently active (highlights the button). */
    previewActive?: boolean;
    /** Whether to show the PII hide/show toggle. */
    showPIIToggle?: boolean;
    /** Whether PII is currently revealed (controls toggle visual state). */
    piiRevealed?: boolean;
    /** Whether to show the pre-send action that keeps original PII in this embed. */
    showPIIIncludeOriginal?: boolean;

    onClose: () => void;
    /** Optional primary edit action beside Close for editable embeds. */
    onEdit?: () => void;
    /** Image Enhance round button; omitted when not supplied. */
    onEnhance?: () => void;
    /** idle: usable; running: progress, not pressable; failed: usable again; unavailable: disabled with a reason. */
    enhanceState?: 'idle' | 'running' | 'failed' | 'unavailable';
    /** Message shown as tooltip/accessible name while failed. */
    enhanceError?: string;
    /** Reason shown as tooltip/accessible name while unavailable. */
    enhanceUnavailableReason?: string;
    /**
     * Edit mode is on: the round Edit button shows a check mark and `onEdit`
     * must save the changes and leave edit mode (one button for every editable
     * embed type; spec embed-user-edits.header.edit-save-button).
     */
    editActive?: boolean;
    /** While true the check-mark button is disabled and announces that it is saving. */
    editBusy?: boolean;
    /**
     * A plain on/off mode instead of an edit that is saved (the video timeline,
     * whose changes are sent as an AI request with its own Apply): while active
     * the button stays a filled pencil and turns the mode off.
     */
    editToggleOnly?: boolean;
    /** 'share' (default, every editable embed type) shows Edit at the start of the header row; 'close' keeps it beside Close. */
    editPlacement?: 'close' | 'share';
    editTestId?: string;
    editLabel?: string;
    /** Opt-in: Report Issue is listed in More instead of the primary row. */
    reportInMore?: boolean;
    /**
     * Round "Open in Project" button beside More and Close (Projects icon, the shared
     * header button style); on bars narrower than PROJECT_ACTION_MIN_WIDTH it is a
     * labeled entry in More instead.
     */
    onOpenInProject?: () => void;
    openInProjectLabel?: string;
    showReportIssue?: boolean;
    identity?: import('svelte').Snippet;
    closeTestId?: string;
    onShare?: () => void;
    onCopy?: () => void;
    onDownload?: () => void;
    onImport?: () => Promise<void>;
    isImporting?: boolean;
    onCalendar?: () => void;
    onRun?: () => void;
    onTogglePreview?: () => void;
    onReportIssue?: () => void;
    /** Whether to show the admin debug toggle button. */
    showDebug?: boolean;
    /** Whether debug mode is currently active (highlights the button). */
    debugActive?: boolean;
    onToggleDebug?: () => void;
    onShowChat?: () => void;
    onTogglePII?: () => void;
    onIncludeOriginalPII?: () => void;
  }

  let {
    headerPrimaryAction,
    headerActions,
    headerActionCount = 1,
    showChatButton = false,
    showShare = true,
    showCopy = false,
    showDownload = false,
    downloadHref = null,
    downloadFilename = 'download',
    downloadLabel,
    onDownloadPdf,
    showCalendar = false,
    showPreview = false,
    showRun = false,
    runActive = false,
    previewActive = false,
    showPIIToggle = false,
    piiRevealed = false,
    showPIIIncludeOriginal = false,
    onClose,
    onEdit,
    onEnhance,
    enhanceState = 'idle',
    enhanceError,
    enhanceUnavailableReason,
    editActive = false,
    editBusy = false,
    editToggleOnly = false,
    editPlacement = 'share',
    onOpenInProject,
    openInProjectLabel = '',
    editTestId = 'embed-edit-button',
    editLabel,
    reportInMore = false,
    showReportIssue = true,
    identity,
    closeTestId = 'embed-minimize',
    onShare,
    onCopy,
    onDownload,
    onImport,
    isImporting = false,
    onCalendar,
    onRun,
    onTogglePreview,
    onReportIssue,
    showDebug = false,
    debugActive = false,
    onToggleDebug,
    onShowChat,
    onTogglePII,
    onIncludeOriginalPII,
  }: Props = $props();
  const chatContext = getContext<EmbedChatContext | undefined>(EMBED_CHAT_CONTEXT);
  const canRestoreChat = $derived(!identity && (chatContext?.showChatButton ?? showChatButton));
  const restoreChatHandler = $derived(chatContext?.onShowChat ?? onShowChat);
  let importPending = $state(false);
  async function handleImport(): Promise<void> {
    if (!onImport || isImporting || importPending) return;
    importPending = true;
    try {
      await onImport();
    } finally {
      importPending = false;
    }
  }
  /** Below this bar width the Open in Project button moves into More (HeaderActionMenu's inline-action width). */
  const PROJECT_ACTION_MIN_WIDTH = 560;
  let barWidth = $state(0);
  const projectActionInMenu = $derived(Boolean(onOpenInProject) && barWidth > 0 && barWidth < PROJECT_ACTION_MIN_WIDTH);
  const secondaryActionCount = $derived(Number(projectActionInMenu) + [
    (showCopy && onCopy),
    (showDownload && onDownload),
    (showDownload && onDownloadPdf),
    onImport,
    (showCalendar && onCalendar),
    (showRun && onRun),
    (showPreview && onTogglePreview),
    (showDebug && onToggleDebug),
    (showPIIIncludeOriginal && onIncludeOriginalPII)
  ].filter(Boolean).length + (headerActions ? Math.max(1, headerActionCount) : 0));
</script>

{#snippet editButton()}
  {@const saveState = editActive && !editToggleOnly}
  {@const label = !saveState ? (editLabel ?? $text('embed_user_edits.header_edit'))
    : editBusy ? $text('embed_user_edits.header_saving') : $text('embed_user_edits.header_save')}
  <div class="button-wrapper" class:edit-active={editActive}>
    <button class="header-action" type="button" use:tooltip data-testid={editTestId}
      data-edit-state={saveState ? 'save' : 'edit'}
      onclick={onEdit} aria-label={label} aria-pressed={editActive} aria-busy={editBusy}
      disabled={saveState && editBusy}>
      <span class="clickable-icon top-button" class:edit-icon={!saveState} class:save-icon={saveState}
        data-testid={saveState ? 'embed-edit-save-icon' : 'embed-edit-icon'} aria-hidden="true"></span>
      <span class="action-label">{label}</span>
    </button>
  </div>
{/snippet}

{#snippet enhanceButton()}
  {@const running = enhanceState === 'running'}
  {@const label = running ? $text('embed_user_edits.enhance_running')
    : enhanceState === 'failed' && enhanceError ? enhanceError
    : enhanceState === 'unavailable' && enhanceUnavailableReason ? enhanceUnavailableReason
    : $text('embed_user_edits.enhance')}
  <div class="button-wrapper" class:enhance-running={running}>
    <button class="header-action" type="button" use:tooltip data-testid="embed-enhance-button"
      data-enhance-state={enhanceState} onclick={() => { if (enhanceState === 'idle' || enhanceState === 'failed') onEnhance?.(); }}
      disabled={running || enhanceState === 'unavailable'} aria-busy={running} aria-label={label}>
      {#if running}
        <span class="enhance-spinner top-button" data-testid="embed-enhance-progress" aria-hidden="true"></span>
      {:else}
        <span class="clickable-icon icon_enhance top-button" aria-hidden="true"></span>
      {/if}
      <span class="action-label">{running ? $text('embed_user_edits.enhance_running') : $text('embed_user_edits.enhance')}</span>
    </button>
  </div>
{/snippet}

{#snippet openInProjectButton()}
  <div class="button-wrapper">
    <button class="header-action" type="button" use:tooltip aria-label={openInProjectLabel}
      data-testid="embed-open-in-project" onclick={onOpenInProject}>
      <span class="clickable-icon icon_project top-button" aria-hidden="true"></span>
      <span class="action-label">{openInProjectLabel}</span>
    </button>
  </div>
{/snippet}

{#snippet reportIssue()}
  <WorkspaceReportIssueButton testId="embed-report-issue-button" onOpen={onReportIssue} />
{/snippet}

<div class="embed-top-bar" class:inline={!!identity} data-testid="embed-top-bar" bind:clientWidth={barWidth} use:headerOverlayControls>
  {@render identity?.()}
  <HeaderActionMenu compactMoreOnly={!!identity} keepClose={!!identity} report={showReportIssue ? reportIssue : undefined} reportInMenu={showReportIssue && (reportInMore || !!identity)} leadingAction={onEdit && editPlacement === 'share' ? editButton : undefined} hasShare={showShare} responsiveAction={onEnhance ? enhanceButton : undefined} hasPriorityAction={Boolean((showPIIToggle && onTogglePII) || headerPrimaryAction)} actionCount={secondaryActionCount} forceOverflow={!!onImport} menuTestId="embed-more-menu">
    {#snippet share()}
      <!-- Share -->
      {#if showShare}
        <div class="button-wrapper">
          <button
            class="header-action"
            use:tooltip
            data-testid="embed-share-button"
            onclick={onShare}
            aria-label={$text('settings.share.share_embed')}
            ><span
              class="clickable-icon icon_share top-button"
              aria-hidden="true"
            ></span><span class="action-label">{$text('settings.share.share_embed')}</span
            ></button
          >
        </div>
      {/if}
    {/snippet}
    {#snippet priorityAction()}
      <div class="primary-action-group">
      <!-- PII toggle -->
      {#if showPIIToggle && onTogglePII}
        <div class="button-wrapper">
          <button
            data-testid="embed-pii-toggle"
            data-pii-revealed={piiRevealed ? 'true' : 'false'}
            class="header-action"
            use:tooltip
            onclick={onTogglePII}
            aria-label={piiRevealed
              ? $text('embeds.pii_hide')
              : $text('embeds.pii_show')}
            ><span
              class="clickable-icon {piiRevealed
                ? 'icon_visible'
                : 'icon_hidden'} top-button"
              aria-hidden="true"
            ></span><span class="action-label"
              >{piiRevealed
                ? $text('embeds.pii_hide')
                : $text('embeds.pii_show')}</span
            ></button
          >
        </div>
      {/if}

      {#if headerPrimaryAction}{@render headerPrimaryAction()}{/if}
      </div>
    {/snippet}
    {#snippet restoreChat()}
      <!-- Restore chat (ultra-wide side-by-side mode) -->
      {#if canRestoreChat && restoreChatHandler}
        <div class="button-wrapper">
          <button
            class="header-action"
            use:tooltip
            data-testid="embed-show-chat-button"
            onclick={restoreChatHandler}
            aria-label={$text('chat.show_chat')}
            ><span
              class="clickable-icon icon_chat top-button"
              aria-hidden="true"
            ></span><span class="action-label">{$text('chat.show_chat')}</span
            ></button
          >
        </div>
      {/if}

    {/snippet}
    {#snippet actions()}
      {#if headerActions}{@render headerActions()}{/if}
      {#if projectActionInMenu}{@render openInProjectButton()}{/if}
      {#if onImport}
        <div class="button-wrapper">
          <button
            class="header-action"
            type="button"
            use:tooltip
            data-testid="project-remote-fullscreen-import"
            onclick={() => void handleImport()}
            disabled={isImporting || importPending}
            aria-label={$text('projects.import_to_openmates')}
          ><span class="clickable-icon import-icon top-button" aria-hidden="true"></span><span class="action-label">{$text('projects.import_to_openmates')}</span></button>
        </div>
      {/if}
      <!-- Copy -->
      {#if showCopy && onCopy}
        <div class="button-wrapper">
          <button
            class="header-action"
            use:tooltip
            onclick={onCopy}
            aria-label={$text('common.copy')}
            ><span
              class="clickable-icon icon_copy top-button"
              aria-hidden="true"
            ></span><span class="action-label">{$text('common.copy')}</span
            ></button
          >
        </div>
      {/if}

      <!-- Download -->
      {#if showDownload && onDownload}
        <div class="button-wrapper">
          {#if downloadHref}
            <a
              class="header-action"
              use:tooltip
              data-testid="embed-download-button"
              href={downloadHref}
              download={downloadFilename}
              aria-label={downloadLabel ?? $text('common.download')}
              ><span
                class="clickable-icon icon_download top-button"
                aria-hidden="true"
              ></span><span class="action-label"
                >{downloadLabel ?? $text('common.download')}</span
              ></a
            >
          {:else}
            <button
              class="header-action"
              use:tooltip
              data-testid="embed-download-button"
              onclick={onDownload}
              aria-label={downloadLabel ?? $text('common.download')}
              ><span
                class="clickable-icon icon_download top-button"
                aria-hidden="true"
              ></span><span class="action-label"
                >{downloadLabel ?? $text('common.download')}</span
              ></button
            >
          {/if}
        </div>
        {#if onDownloadPdf}
          <div class="button-wrapper">
            <button
              class="header-action"
              type="button"
              use:tooltip
              data-testid="embed-download-pdf-button"
              onclick={onDownloadPdf}
              aria-label={$text('common.download_pdf')}
              ><span
                class="clickable-icon icon_download top-button"
                aria-hidden="true"
              ></span><span class="action-label"
                >{$text('common.download_pdf')}</span
              ></button
            >
          </div>
        {/if}
      {/if}

      <!-- Add to calendar -->
      {#if showCalendar && onCalendar}
        <div class="button-wrapper">
          <button
            class="header-action"
            use:tooltip
            data-testid="embed-calendar-button"
            onclick={onCalendar}
            aria-label="Add to calendar"
            ><span
              class="clickable-icon icon_calendar top-button"
              aria-hidden="true"
            ></span><span class="action-label">Add to calendar</span></button
          >
        </div>
      {/if}

      <!-- Run code in sandbox -->
      {#if showRun && onRun}
        <div class="button-wrapper" class:run-active={runActive}>
          <button
            class="header-action"
            use:tooltip
            data-testid="embed-run-button"
            onclick={onRun}
            aria-label={$text('app_skills.code.run')}
            ><span
              class="clickable-icon icon_play top-button"
              aria-hidden="true"
            ></span><span class="action-label"
              >{$text('app_skills.code.run')}</span
            ></button
          >
        </div>
      {/if}

      <!-- Preview / Render (for markdown/HTML code embeds) -->
      {#if showPreview && onTogglePreview}
        <div class="button-wrapper" class:preview-active={previewActive}>
          <button
            class="header-action"
            use:tooltip
            data-testid="embed-preview-button"
            onclick={onTogglePreview}
            aria-label={previewActive ? 'Hide preview' : 'Show preview'}
            ><span
              class="clickable-icon icon_preview top-button"
              aria-hidden="true"
            ></span><span class="action-label"
              >{previewActive ? 'Hide preview' : 'Show preview'}</span
            ></button
          >
        </div>
      {/if}

      <!-- Debug toggle (admin-only, controlled by parent) -->
      {#if showDebug && onToggleDebug}
        <div class="button-wrapper">
          <button
            data-testid="embed-toggle-debug"
            class="header-action"
            use:tooltip
            class:debug-mode-active={debugActive}
            onclick={onToggleDebug}
            aria-label={debugActive ? 'End debugging' : 'Start debugging'}
            ><span
              class="clickable-icon icon_task top-button"
              aria-hidden="true"
            ></span><span class="action-label"
              >{debugActive ? 'End debugging' : 'Start debugging'}</span
            ></button
          >
        </div>
      {/if}

      {#if showPIIIncludeOriginal && onIncludeOriginalPII}
        <div class="button-wrapper pii-include-original">
          <button
            data-testid="embed-pii-include-original"
            class="header-action"
            use:tooltip
            onclick={onIncludeOriginalPII}
            aria-label={$text('embeds.pii_include_original')}
            ><span
              class="clickable-icon icon_lock top-button"
              aria-hidden="true"
            ></span><span class="action-label"
              >{$text('embeds.pii_include_original')}</span
            ></button
          >
        </div>
      {/if}{/snippet}
    {#snippet close()}
      <div class="close-action-row">
        {#if onOpenInProject && !projectActionInMenu}{@render openInProjectButton()}{/if}
        {#if onEdit && editPlacement === 'close'}{@render editButton()}{/if}
        <div class="button-wrapper">
        <button
          class="header-action"
          use:tooltip
          data-testid={closeTestId}
          onclick={onClose}
          aria-label={$text('common.close')}
          ><span class="clickable-icon icon_close top-button" aria-hidden="true"
          ></span><span class="action-label">{$text('common.close')}</span
          ></button
        >
        </div>
      </div>{/snippet}
  </HeaderActionMenu>
</div>

<style>
  .primary-action-group { display: flex; align-items: center; gap: var(--spacing-4); }
  .edit-icon { -webkit-mask-image: url('@openmates/ui/static/icons/edit.svg'); mask-image: url('@openmates/ui/static/icons/edit.svg'); }
  .save-icon { -webkit-mask-image: url('@openmates/ui/static/icons/check.svg'); mask-image: url('@openmates/ui/static/icons/check.svg'); }
  .button-wrapper.edit-active button:disabled { opacity: 0.6; cursor: progress; }
  /* Pressed edit toggle: filled primary pill with a white pen; over the banner
     a stronger translucent fill plus a white ring keeps the state legible. */
  .button-wrapper.edit-active { background-color: var(--color-primary-start); }
  .button-wrapper.edit-active .clickable-icon.top-button { filter: brightness(0) invert(1); }
  .button-wrapper.edit-active:global([data-header-overlay]) {
    background-color: color-mix(in srgb, var(--color-font-button) 45%, transparent) !important;
    box-shadow: inset 0 0 0 2px var(--color-font-button), var(--shadow-md);
  }
  .enhance-spinner {
    display: block; width: 25px; height: 25px; box-sizing: border-box; border-radius: 50%;
    /* White on the dark header pill; the More menu rows have a light background. */
    color: var(--color-font-button); border: 3px solid color-mix(in srgb, currentColor 30%, transparent);
    border-top-color: currentColor; animation: enhance-spin 0.9s linear infinite;
  }
  :global(.direct-action) .enhance-spinner, :global(.more-page) .enhance-spinner { color: var(--color-grey-60, #666); }
  @keyframes enhance-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .enhance-spinner { animation-duration: 3s; } }
  .button-wrapper:has(button:disabled) { cursor: default; }
  .close-action-row { display: flex; align-items: center; gap: var(--spacing-4); }
  .import-icon { -webkit-mask-image: var(--icon-url-upload); mask-image: var(--icon-url-upload); }
  /* Top bar overlays the gradient header — position absolute so the header
     remains fully visible beneath it. No background on the row itself.
     Buttons use the same pill-wrapper + circular-icon design as the
     new-chat button and action buttons in ActiveChat.svelte. */
  .embed-top-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    padding: var(--spacing-6) var(--spacing-8);
    display: flex;
    justify-content: space-between;
    align-items: center;
    /* Pointer-events disabled on the row itself; re-enabled per button group */
    pointer-events: none;
    /* Sits above EmbedHeader (z-index 2) and Leaflet panes (z-index 400+) */
    z-index: var(--z-index-modal);
  }

  .embed-top-bar.inline { position: relative; flex: none; min-height: 56px; gap: var(--spacing-4); padding: 0 var(--spacing-6) 0 0; direction: ltr;
    color: var(--color-font-primary); background: var(--color-grey-0); border-bottom: 1px solid var(--color-grey-25); }
  .inline :global(.header-action-menu) { margin-inline-start: auto; }

  .debug-mode-active {
    color: var(--color-primary) !important;
  }

  .run-active {
    color: var(--color-primary) !important;
  }

  /* Pill wrapper — matches .new-chat-button-wrapper in ActiveChat.svelte */
  .button-wrapper {
    position: relative;
    z-index: 1;
    background-color: var(--color-grey-10);
    border-radius: var(--radius-full);
    padding: var(--spacing-4);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
    display: flex;
    align-items: center;
    justify-content: center;
    transition:
      background-color var(--duration-normal) var(--easing-in-out),
      transform var(--duration-fast) var(--easing-in-out),
      box-shadow var(--duration-fast) var(--easing-in-out);
    cursor: pointer;
    pointer-events: auto;
  }

  .top-button {
    pointer-events: auto;
  }

  .button-wrapper:hover {
    transform: scale(1.08);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
  }

  .button-wrapper:active {
    transform: scale(0.95);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.1);
  }

  :global(a.clickable-icon.top-button) {
    display: block;
    width: 25px;
    height: 25px;
    cursor: pointer;
    background: var(--color-primary);
    -webkit-mask-position: center;
    -webkit-mask-repeat: no-repeat;
    -webkit-mask-size: contain;
    mask-position: center;
    mask-repeat: no-repeat;
    mask-size: contain;
  }

  /* Preview toggle: primary tint when preview mode is active */
  .preview-active {
    background-color: color-mix(in srgb, var(--color-primary-start) 25%, transparent) !important;
  }

  :global(.clickable-icon.icon_calendar) {
    -webkit-mask-image: url('@openmates/ui/static/icons/calendar.svg');
    mask-image: url('@openmates/ui/static/icons/calendar.svg');
  }
</style>
