<!--
  Shared responsive chat and fullscreen-embed action layout.
  Measures its own available width, including side-by-side panes.
  Existing action snippets retain their permissions, handlers and identifiers.
  Secondary actions appear as individually labeled pills beneath More.
  Header overlap colors remain owned by headerOverlayControls and icons.css.
-->
<script lang="ts">
  import { text } from '@repo/ui';
  import { tooltip } from '../actions/tooltip';
  import type { Snippet } from 'svelte';
  import { tick, onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import { REPORT_LABEL_MIN_WIDTH } from './reportIssueLabel';

  let {
    report,
    share,
    priorityAction,
    hasPriorityAction = false,
    actions,
    restoreChat,
    navigationAction,
    close,
    resetKey,
    hasShare,
    actionCount,
    forceOverflow = false,
    triggerTestId,
    menuTestId,
    compactMoreOnly = false,
    keepClose = false,
    reportInMenu = false,
    leadingAction,
    responsiveAction,
    responsiveActionMinWidth = 560,
  }: {
    report?: Snippet;
    share: Snippet;
    priorityAction?: Snippet;
    hasPriorityAction?: boolean;
    actions: Snippet;
    restoreChat?: Snippet;
    navigationAction?: Snippet;
    close?: Snippet;
    resetKey?: string;
    hasShare: boolean;
    actionCount: number;
    forceOverflow?: boolean;
    triggerTestId?: string;
    menuTestId?: string;
    compactMoreOnly?: boolean;
    keepClose?: boolean;
    /** Opt-in: list Report Issue inside More instead of the primary row. */
    reportInMenu?: boolean;
    /** Opt-in: an always-visible action rendered directly before Share/More. */
    leadingAction?: Snippet;
    /** Opt-in action shown as a round button when the container is wide enough
     *  (like Share) and listed under More otherwise. */
    responsiveAction?: Snippet;
    responsiveActionMinWidth?: number;
  } = $props();
  const SHARE_MIN_WIDTH = 460;
  const MENU_GAP = 12;
  const MENU_DURATION = 180;
  const MENU_HOVER_SCALE = 1.08;
  const MENU_SHADOW_CLEARANCE = 8;
  let width = $state(0);
  let containerWidth = $state(0);
  let open = $state(false);
  let root: HTMLDivElement;
  let trigger = $state<HTMLButtonElement>();
  let anchor = $state<HTMLDivElement>();
  let menu = $state<HTMLDivElement>();
  let menuWidth = $state(240);
  let compactMenuLeft = $state(0);
  let compactMenuPositioned = $state(false);
  const menuId = $props.id();
  const responsiveInline = $derived(Boolean(responsiveAction) && !compactMoreOnly && containerWidth >= responsiveActionMinWidth);
  const responsiveInMenu = $derived(Boolean(responsiveAction) && !responsiveInline);
  const overflowCount = $derived(actionCount + Number(hasShare && (hasPriorityAction || containerWidth < SHARE_MIN_WIDTH)) + Number(responsiveInMenu));
  // Keep Share in More whenever sensitive-data controls occupy the primary slot.
  const hasOverflowActions = $derived(
    (compactMoreOnly && (!!report || hasShare || overflowCount > 0)) || forceOverflow ||
    (!!report && reportInMenu) || overflowCount >= 2 || (hasPriorityAction && overflowCount > 0),
  );

  $effect(() => {
    if (!hasOverflowActions) open = false;
  });

  onMount(() => {
    const container = root.closest<HTMLElement>('.chat-side, .fullscreen-container') ?? root;
    const updateWidth = () => { containerWidth = container.clientWidth; };
    const observer = new ResizeObserver(updateWidth);
    observer.observe(container);
    updateWidth();
    return () => observer.disconnect();
  });

  $effect(() => {
    void resetKey;
    open = false;
  });
  $effect(() => {
    void width;
    if (open && root && anchor && !compactMoreOnly) {
      menuWidth = Math.max(
        0,
        (root.getBoundingClientRect().right -
          anchor.getBoundingClientRect().left -
          MENU_SHADOW_CLEARANCE) /
          MENU_HOVER_SCALE,
      );
    }
  });
  $effect(() => {
    void containerWidth;
    if (!open || !compactMoreOnly || !root || !anchor || !menu) return;
    const updatePosition = () => {
      const pane = root.closest<HTMLElement>('.chat-history-container, .chat-side, .fullscreen-container') ?? root;
      const paneBounds = pane.getBoundingClientRect();
      const anchorBounds = anchor.getBoundingClientRect();
      const menuBounds = menu.getBoundingClientRect();
      const minLeft = paneBounds.left + MENU_SHADOW_CLEARANCE;
      const maxLeft = Math.max(minLeft, paneBounds.right - MENU_SHADOW_CLEARANCE - menuBounds.width);
      compactMenuLeft = Math.min(Math.max(anchorBounds.left, minLeft), maxLeft) - anchorBounds.left;
      compactMenuPositioned = true;
    };
    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    observer.observe(menu);
    return () => observer.disconnect();
  });

  // Long action lists (chat More menu) are paged instead of scrolled: at most
  // PAGE_SIZE entries show at once, with arrows that switch to the next or
  // previous set. Entries come from snippets, so pages are applied to the DOM.
  const PAGE_SIZE = 5;
  let pageHost = $state<HTMLDivElement>();
  let page = $state(0);
  let entryCount = $state(0);
  const pageCount = $derived(Math.max(1, Math.ceil(entryCount / PAGE_SIZE)));
  $effect(() => {
    if (!open) page = 0;
  });
  $effect(() => {
    const host = pageHost;
    const current = page;
    if (!open || !host) return;
    const apply = () => {
      const entries = Array.from(host.children) as HTMLElement[];
      entryCount = entries.length;
      const lastPage = Math.max(0, Math.ceil(entries.length / PAGE_SIZE) - 1);
      const visiblePage = Math.min(current, lastPage);
      entries.forEach((entry, index) => {
        entry.style.display = Math.floor(index / PAGE_SIZE) === visiblePage ? '' : 'none';
      });
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(host, { childList: true });
    return () => observer.disconnect();
  });
  async function changePage(delta: number) {
    page = Math.min(pageCount - 1, Math.max(0, page + delta));
    await tick();
    const entries = Array.from(pageHost?.children ?? []) as HTMLElement[];
    entries[page * PAGE_SIZE]?.querySelector<HTMLElement>('button, a')?.focus({ preventScroll: true });
  }

  function outside(event: PointerEvent) {
    if (open && event.target instanceof Node && !root.contains(event.target))
      open = false;
  }
  function actionClicked(event: MouseEvent) {
    const action =
      event.target instanceof Element
        ? event.target.closest('button, a')
        : null;
    // data-keep-menu-open: two-step actions (delete confirmation) stay in the menu.
    if (action && action !== trigger && !action.matches(':disabled, [data-keep-menu-open]')) {
      open = false;
    }
  }

  async function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      open = false;
      trigger?.focus();
    } else if (event.key === 'ArrowDown' && event.target === trigger) {
      event.preventDefault();
      open = true;
      await tick();
      root
        .querySelector<HTMLElement>('.more-actions button, .more-actions a')
        ?.focus();
    }
  }
</script>

<svelte:window onpointerdown={outside} />
<div
  class="header-action-menu"
  class:compact-more-only={compactMoreOnly}
  class:keep-close={keepClose}
  bind:this={root}
  bind:clientWidth={width}
  onkeydown={keydown}
  onclick={actionClicked}
  role="toolbar"
  tabindex="-1"
  aria-label={$text('common.more_actions')}
>
  <div class="primary-actions">
    {#if !compactMoreOnly}
    {#if report && !reportInMenu}
    <div
      class="report-action"
      class:show-label={containerWidth >= REPORT_LABEL_MIN_WIDTH}
    >
      {@render report()}
    </div>
    {/if}
    {#if leadingAction}<div class="leading-action">{@render leadingAction()}</div>{/if}
    {#if responsiveInline && responsiveAction}<div class="responsive-action">{@render responsiveAction()}</div>{/if}
    {#if hasPriorityAction && priorityAction}
      <div class="priority-action">{@render priorityAction()}</div>
    {:else if hasShare && containerWidth >= SHARE_MIN_WIDTH}<div class="share-action">
        {@render share()}
      </div>{/if}
    {@render restoreChat?.()}
    {/if}
    {#if !compactMoreOnly && overflowCount === 1 && !hasPriorityAction && !forceOverflow && !reportInMenu}
      <div class="direct-action">
        {#if hasShare && containerWidth < SHARE_MIN_WIDTH}{@render share()}{/if}
        {#if responsiveInMenu && responsiveAction}{@render responsiveAction()}{/if}
        {#if actionCount === 1}{@render actions()}{/if}
      </div>
    {:else if hasOverflowActions}
    <div class="more-anchor" bind:this={anchor}>
      <div class="button-wrapper more-wrapper">
        <button
          bind:this={trigger}
          use:tooltip
          class="header-action more-trigger"
          data-testid={triggerTestId}
          aria-label={$text('common.more_actions')}
          aria-expanded={open}
          aria-controls={menuId}
          onclick={() => {
            if (!open) compactMenuPositioned = false;
            open = !open;
          }}
        >
          <span class="clickable-icon icon_more top-button" aria-hidden="true"
          ></span>
        </button>
      </div>
      {#if open}
        <div
          id={menuId}
          class="more-actions"
          bind:this={menu}
          data-testid={menuTestId}
          data-header-overlay-disabled
          data-tooltip-disabled
          style:max-width={compactMoreOnly ? undefined : `${menuWidth}px`}
          style:left={compactMoreOnly ? `${compactMenuLeft}px` : undefined}
          style:visibility={compactMoreOnly && !compactMenuPositioned ? 'hidden' : undefined}
          style:--menu-hover-scale={MENU_HOVER_SCALE}
          style:top={`calc(100% + ${MENU_GAP}px)`}
          data-page={page}
          transition:fly={{
            y: -8,
            duration: window.matchMedia('(prefers-reduced-motion: reduce)')
              .matches
              ? 0
              : MENU_DURATION,
          }}
        >
          {#if page > 0}
            <button
              class="page-arrow page-up"
              data-testid="more-actions-page-up"
              data-keep-menu-open
              aria-label={$text('chats.context_menu.previous_options')}
              onclick={() => changePage(-1)}
            ><span class="page-triangle" aria-hidden="true"></span></button>
          {/if}
          <div class="more-page" bind:this={pageHost}>
            {#if compactMoreOnly || reportInMenu}{@render report?.()}{/if}
            {#if hasShare && (compactMoreOnly || hasPriorityAction || containerWidth < SHARE_MIN_WIDTH)}{@render share()}{/if}
            {#if compactMoreOnly && hasPriorityAction && priorityAction}{@render priorityAction()}{/if}
            {#if compactMoreOnly && keepClose}{@render restoreChat?.()}{/if}
            {#if responsiveInMenu && responsiveAction}{@render responsiveAction()}{/if}
            {@render actions()}
          </div>
          {#if page < pageCount - 1}
            <button
              class="page-arrow page-down"
              data-testid="more-actions-page-down"
              data-keep-menu-open
              aria-label={$text('chats.context_menu.more_options')}
              onclick={() => changePage(1)}
            ><span class="page-triangle" aria-hidden="true"></span></button>
          {/if}
        </div>
      {/if}
    </div>
    {/if}
    {@render navigationAction?.()}
  </div>
  {#if !compactMoreOnly || keepClose}<div class="close-action">{@render close?.()}</div>{/if}
</div>

<style>
  .header-action-menu {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    width: 100%;
    min-width: 0;
    gap: var(--spacing-4);
    pointer-events: none;
  }
  .header-action-menu.compact-more-only { width:auto; flex:none; }
  .compact-more-only:not(.keep-close) .more-wrapper { padding:0; border-radius:var(--radius-full); background:color-mix(in srgb,var(--color-font-button) 20%,transparent); }
  .compact-more-only .more-actions {
    min-width: min(190px, calc(100cqw - var(--spacing-8) - var(--spacing-8)));
    max-width: min(260px, calc(100cqw - var(--spacing-8) - var(--spacing-8)));
  }
  .primary-actions {
    display: flex;
    align-items: center;
    gap: var(--spacing-4);
    min-width: 0;
  }
  .more-anchor {
    position: relative;
  }
  .more-wrapper {
    border-radius: 40px;
    padding: var(--spacing-4);
    background-color: var(--color-grey-10);
    box-shadow: var(--shadow-md);
    pointer-events: auto;
    transition:
      opacity var(--duration-normal),
      background-color var(--duration-normal);
  }
  /* One interaction treatment for every toolbar pill, including More. */
  .header-action-menu :global(.button-wrapper),
  .header-action-menu :global(.new-chat-button-wrapper:not(.report-issue-button-shell)) {
    transition: background-color var(--duration-normal), transform var(--duration-normal), box-shadow var(--duration-normal);
  }
  .header-action-menu :global(.button-wrapper:hover),
  .header-action-menu :global(.new-chat-button-wrapper:not(.report-issue-button-shell):hover) {
    transform: scale(1.08);
    box-shadow: var(--shadow-lg);
  }
  .header-action-menu :global(.button-wrapper:active),
  .header-action-menu :global(.new-chat-button-wrapper:not(.report-issue-button-shell):active) {
    transform: scale(0.95);
    box-shadow: var(--shadow-xs);
  }
  .more-actions {
    position: absolute;
    left: 0;
    width: max-content;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--spacing-4);
    z-index: 2;
    /* Allow pill hover transforms and shadows to extend beyond the menu bounds. */
    overflow: visible;
    pointer-events: auto;
  }
  /* Snippet entries stay direct flex items of the menu column. */
  .more-page {
    display: contents;
  }
  .page-arrow {
    all: unset;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 28px;
    border-radius: var(--radius-full);
    background-color: var(--color-grey-10);
    box-shadow: var(--shadow-md);
    cursor: pointer;
    pointer-events: auto;
    -webkit-tap-highlight-color: transparent;
  }
  .page-arrow:hover,
  .page-arrow:focus-visible {
    background-color: var(--color-grey-20);
  }
  .page-triangle {
    width: 0;
    height: 0;
    border-left: 7px solid transparent;
    border-right: 7px solid transparent;
    border-top: 8px solid var(--color-primary-start);
  }
  .page-up .page-triangle {
    transform: rotate(180deg);
  }
  .header-action-menu :global(.header-action) {
    all: unset;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-4);
    box-sizing: border-box;
    cursor: pointer;
    pointer-events: auto;
    color: var(--color-font-primary);
    font-weight: 600;
    min-width: 25px;
    min-height: 25px;
  }
  .header-action-menu.compact-more-only:not(.keep-close) .more-trigger { width:2.75rem; height:2.75rem; color:var(--color-font-button); }
  .header-action-menu.compact-more-only:not(.keep-close) .more-trigger .icon_more { background:var(--color-font-button); filter:none; }
  .header-action-menu :global(.header-action:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 4px;
    border-radius: 24px;
  }
  .header-action-menu :global(.header-action.danger),
  .header-action-menu :global(.header-action.danger .action-label) {
    color: #E80000;
  }
  .header-action-menu :global(.header-action.danger .clickable-icon) {
    background: #E80000;
  }
  .header-action-menu :global(.header-action:disabled) {
    opacity: 0.5;
    cursor: default;
  }
  .header-action-menu :global(.clickable-icon) {
    flex-shrink: 0;
    display: block;
    width: 25px;
    height: 25px;
    margin: 0;
  }
  .header-action-menu :global(.action-label) {
    display: none;
    transition: color var(--duration-normal);
  }
  .report-action.show-label :global(.action-label),
  .more-actions :global(.action-label) {
    display: block;
    padding-inline-end: var(--spacing-4);
  }
  .more-actions :global(.action-label) {
    overflow-wrap: anywhere;
  }
  .more-actions :global(.button-wrapper),
  .more-actions :global(.new-chat-button-wrapper:not(.report-issue-button-shell)) {
    max-width: 100%;
    box-sizing: border-box;
    transform-origin: left center;
  }
  .more-actions :global(.button-wrapper:hover),
  .more-actions :global(.new-chat-button-wrapper:not(.report-issue-button-shell):hover) {
    transform: scale(var(--menu-hover-scale));
  }
  .header-action-menu :global([data-header-overlay] .action-label) {
    color: #fff;
  }
  .header-action-menu :global(.icon_more) {
    mask-image: url('@openmates/ui/static/icons/more.svg');
    -webkit-mask-image: url('@openmates/ui/static/icons/more.svg');
  }
  @media(max-width:700px) { .header-action-menu.compact-more-only:not(.keep-close) .more-trigger { width:2.25rem; height:2.25rem; } }
  @media (prefers-reduced-motion: reduce) {
    .more-wrapper,
    .header-action-menu :global(.action-label) {
      transition: none;
    }
  }
</style>
