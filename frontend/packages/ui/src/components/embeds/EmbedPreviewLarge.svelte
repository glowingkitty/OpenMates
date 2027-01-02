<script module lang="ts">
  // Module-level state shared across ALL instances of EmbedPreviewLarge.
  // Each carousel "run" (consecutive large embeds) shares a single writable
  // store keyed by the first card's embedRef (runRef). This MUST be module-level
  // so that all instances in the same run read/write the same store.
  import { writable } from 'svelte/store';

  const carouselStateMap = new Map<string, ReturnType<typeof writable<number>>>();
  const shellHeightMap = new Map<string, ReturnType<typeof writable<number>>>();
  type CardBounds = { left: number; top: number; width: number; height: number };
  const cardBoundsMap = new Map<string, ReturnType<typeof writable<CardBounds | undefined>>>();

  function getCardBoundsStore(key: string) {
    if (!cardBoundsMap.has(key)) cardBoundsMap.set(key, writable<CardBounds | undefined>(undefined));
    return cardBoundsMap.get(key)!;
  }

  function getCarouselStore(key: string) {
    if (!carouselStateMap.has(key)) {
      carouselStateMap.set(key, writable(0));
    }
    return carouselStateMap.get(key)!;
  }

  /** Shared shell height per carousel run — first card writes, others read. */
  function getShellHeightStore(key: string) {
    if (!shellHeightMap.has(key)) {
      shellHeightMap.set(key, writable(215));
    }
    return shellHeightMap.get(key)!;
  }
</script>

<script lang="ts">
  // frontend/packages/ui/src/components/embeds/EmbedPreviewLarge.svelte
  //
  // Purpose: Render [!](embed:ref) and [](embed:ref) as visually highlighted
  // embed preview blocks. Uses EmbedReferencePreview to delegate to the standard
  // renderer pipeline — the same components used for inline skill embeds.
  //
  // Responsive behavior:
  //   - When container width ≤ 400px: compact card (300×200px standard layout)
  //   - When container width > 400px: expanded card (full-width × 400px)
  //   CSS container queries handle the switch automatically via the
  //   .embed-preview-large-container wrapper which sets container-type.
  //
  // Carousel layout (for consecutive runs of highlighted embeds):
  //   - The FIRST card (carouselIndex === 0) is always rendered as the "shell"
  //     and holds the left/right navigation arrows.
  //   - Non-first cards overlay on top via position:absolute + translateY.
  //   - All cards stay mounted; visibility crossfades via opacity for smooth transitions.
  //
  // Architecture: See docs/architecture/embeds.md for rendering pipeline.
  // Tests: frontend/packages/ui/src/message_parsing/__tests__/parse_message.test.ts

  import { getContext, onMount } from 'svelte';
  import { EMBED_SOURCE_CHAT_CONTEXT, type EmbedSourceChatContext } from '../../types/embedFullscreen';
  import { isExampleChat, resolveExampleChatEmbedRef } from '../../demo_chats/exampleChatStore';
  const sourceChatId = getContext<EmbedSourceChatContext | undefined>(EMBED_SOURCE_CHAT_CONTEXT)?.chatId ?? null;
  import EmbedChevron from './EmbedChevron.svelte';
  import EmbedReferencePreview from './EmbedReferencePreview.svelte';
  import {
    embedStore,
    embedRefIndexVersion,
  } from '../../services/embedStore';
  import { shouldHydrateCarouselSlide } from './embedPreviewHydration';
  import { rememberLargePreviewHeight, rememberedLargePreviewHeight } from './largePreviewHeights';
  import { bodyMayShowEmbed } from '../../message_parsing/bodyEmbedPolicy';


  const SWIPE_MIN_DISTANCE_PX = 48;
  const SWIPE_MAX_VERTICAL_DRIFT_PX = 60;
  const SWIPE_DIRECTION_RATIO = 1.5;

  interface Props {
    embedRef: string;
    embedId?: string | null;
    appId?: string | null;
    receiver?: string | null;
    subject?: string | null;
    content?: string | null;
    footer?: string | null;
    carouselIndex: number;
    carouselTotal: number;
    /** embedRef of the first card in the run — shared carousel store key */
    runRef?: string;
    /** Hidden app skill invocation reference (bodyEmbedPolicy.ts): renders nothing. */
    bodyHidden?: boolean;
  }

  let {
    embedRef,
    embedId = null,
    appId: _appId = null,
    receiver = null,
    subject = null,
    content = null,
    footer = null,
    carouselIndex,
    carouselTotal,
    runRef = '',
    carouselScope,
    bodyHidden = false,
  }: Props = $props();

  export function updatePresentation(next: Props): void {
    embedRef = next.embedRef;
    embedId = next.embedId ?? null;
    _appId = next.appId ?? null;
    receiver = next.receiver ?? null;
    subject = next.subject ?? null;
    content = next.content ?? null;
    footer = next.footer ?? null;
    carouselIndex = next.carouselIndex;
    carouselTotal = next.carouselTotal;
    runRef = next.runRef ?? '';
    carouselScope = next.carouselScope;
    bodyHidden = next.bodyHidden ?? false;
  }

  // ── Carousel state ──────────────────────────────────────────────────────
  // Slides share state only within one rendering surface: the same run can be
  // rendered by several message views at different widths.
  let runKey = $derived(
    `${carouselScope}:${runRef && runRef.length > 0 ? runRef : embedRef}`,
  );
  let carouselStore = $derived(getCarouselStore(runKey));
  let shellHeightStore = $derived(getShellHeightStore(runKey));
  let cardBoundsStore = $derived(getCardBoundsStore(runKey));

  let currentIndex = $state(0);
  $effect(() => {
    const unsub = carouselStore.subscribe((value) => {
      currentIndex = value;
    });
    return unsub;
  });

  /** Shell height written by the first card, read by overlay cards for translateY. */
  let sharedShellHeight = $state(215);
  $effect(() => {
    const unsub = shellHeightStore.subscribe((value) => {
      sharedShellHeight = value;
    });
    return unsub;
  });

  let isVisible = $derived(currentIndex === carouselIndex);
  let isFirstCard = $derived(carouselIndex === 0);
  let hasMultiple = $derived(carouselTotal > 1);
  let shouldHydrateSlide = $derived.by(() => {
    return shouldHydrateCarouselSlide(currentIndex, carouselIndex, carouselTotal);
  });

  function handlePrevious(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    carouselStore.update((i) => (i - 1 + carouselTotal) % carouselTotal);
  }

  function handleNext(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    carouselStore.update((i) => (i + 1) % carouselTotal);
  }

  function handleDotClick(e: MouseEvent, index: number) {
    e.preventDefault();
    e.stopPropagation();
    carouselStore.set(index);
  }

  // Touch swipes use capture listeners because child embed previews stop touch
  // propagation for long-press context-menu support.
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeTracking = false;

  function handleSwipeTouchStart(e: TouchEvent) {
    if (!hasMultiple || e.touches.length !== 1) {
      swipeTracking = false;
      return;
    }

    const touch = e.touches[0];
    swipeStartX = touch.clientX;
    swipeStartY = touch.clientY;
    swipeTracking = true;
  }

  function handleSwipeTouchMove(e: TouchEvent) {
    if (!swipeTracking || e.touches.length !== 1) return;

    const touch = e.touches[0];
    const deltaX = touch.clientX - swipeStartX;
    const deltaY = touch.clientY - swipeStartY;

    if (Math.abs(deltaX) > Math.abs(deltaY) * SWIPE_DIRECTION_RATIO) {
      e.preventDefault();
    }
  }

  function handleSwipeTouchEnd(e: TouchEvent) {
    if (!swipeTracking || e.changedTouches.length !== 1) return;

    swipeTracking = false;

    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - swipeStartX;
    const deltaY = touch.clientY - swipeStartY;
    const isHorizontalSwipe =
      Math.abs(deltaX) >= SWIPE_MIN_DISTANCE_PX &&
      Math.abs(deltaY) <= SWIPE_MAX_VERTICAL_DRIFT_PX &&
      Math.abs(deltaX) > Math.abs(deltaY) * SWIPE_DIRECTION_RATIO;

    if (!isHorizontalSwipe) return;

    e.preventDefault();
    e.stopPropagation();

    if (deltaX < 0) {
      carouselStore.update((i) => (i + 1) % carouselTotal);
    } else {
      carouselStore.update((i) => (i - 1 + carouselTotal) % carouselTotal);
    }
  }

  function registerSwipeSurface(node: HTMLElement) {
    node.addEventListener('touchstart', handleSwipeTouchStart, { capture: true, passive: true });
    node.addEventListener('touchmove', handleSwipeTouchMove, { capture: true, passive: false });
    node.addEventListener('touchend', handleSwipeTouchEnd, { capture: true, passive: false });

    return {
      destroy() {
        node.removeEventListener('touchstart', handleSwipeTouchStart, { capture: true });
        node.removeEventListener('touchmove', handleSwipeTouchMove, { capture: true });
        node.removeEventListener('touchend', handleSwipeTouchEnd, { capture: true });
      },
    };
  }

  // ── Embed ID resolution ─────────────────────────────────────────────────
  let deepResolvedEmbedId = $state<string | null>(null);

  let resolvedEmbedId = $derived.by(() => {
    void $embedRefIndexVersion;
    if (!shouldHydrateSlide) return null;
    return isExampleChat(sourceChatId ?? '')
      ? (resolveExampleChatEmbedRef(embedRef, sourceChatId)?.embedId ?? null)
      : (embedId || embedStore.resolveByRef(embedRef) || deepResolvedEmbedId || null);
  });

  // App skill invocations never render in the answer body
  // (app-skills.answer.only-result-embeds-in-body). The document pass replaces
  // them by their results; a ref whose type resolves only after this card
  // mounted renders nothing until that pass removes it.
  let hiddenFromBody = $derived.by(() => {
    if (bodyHidden) return true;
    void $embedRefIndexVersion;
    const refType = isExampleChat(sourceChatId ?? '')
      ? resolveExampleChatEmbedRef(embedRef, sourceChatId)?.type
      : embedStore.resolveTypeByRef(embedRef);
    return !bodyMayShowEmbed(embedRef, refType);
  });

  $effect(() => {
    if (!shouldHydrateSlide) return;
    if (isExampleChat(sourceChatId ?? '')) return;
    void $embedRefIndexVersion;
    const syncResolved = embedId || embedStore.resolveByRef(embedRef);
    if (syncResolved) {
      deepResolvedEmbedId = syncResolved;
      return;
    }

    let cancelled = false;
    embedStore.resolveByRefDeep(embedRef).then((repairedEmbedId) => {
      if (!cancelled && repairedEmbedId) {
        deepResolvedEmbedId = repairedEmbedId;
      }
    });

    return () => {
      cancelled = true;
    };
  });

  // ── Responsive layout detection via ResizeObserver ──────────────────────
  // Container queries drive the CSS, but we also need the JS-side shell
  // min-height to match. Instead of nesting container queries (which don't
  // work for self-sizing), we use a ResizeObserver to detect the actual
  // container width and set the shell min-height accordingly.
  let wrapperEl = $state<HTMLElement | null>(null);
  let isExpanded = $state(false);
  let containerWidth = $state(0);

  // First card's measured rendered height — published to overlays so their
  // translateY matches the actual rendered shell precisely.
  let measuredShellHeight = $state(0);

  let navigationBounds = $state<CardBounds>();
  $effect(() => cardBoundsStore.subscribe(value => { navigationBounds = value; }));
  let measureActiveSurface = $state<(() => void)>();
  $effect(() => { if (isVisible) measureActiveSurface?.(); });

  // The card can tilt, scale on press, or render inside a transformed chat.
  // Reserve space in layout pixels so a transient visual rectangle cannot
  // shorten the shell and leave the card painted over the next paragraph.
  function layoutOffset(element: HTMLElement) {
    let left = element.offsetLeft;
    let top = element.offsetTop;
    let parent = element.offsetParent;
    while (parent instanceof HTMLElement) {
      left += parent.offsetLeft + parent.clientLeft;
      top += parent.offsetTop + parent.clientTop;
      parent = parent.offsetParent;
    }
    return { left, top };
  }

  // Renderer-owned wrappers can include line boxes below the card. Observe the
  // rendered card itself rather than treating the whole shell as its surface.
  function trackNavigationSurface(stage: HTMLElement) {
    let card: HTMLElement | null = null;
    const measure = () => {
      // A preview that failed to resolve renders only its error bar; that bar is
      // then the card surface, so the shell does not keep the large placeholder
      // height. The loading state is not a surface and keeps the reserved height.
      const next = stage.querySelector<HTMLElement>('[data-testid="embed-preview"]')
        ?? stage.querySelector<HTMLElement>('.embed-reference-preview-error');
      if (next !== card) {
        if (card) resize.unobserve(card);
        card = next;
        if (card) resize.observe(card);
      }
      if (!isVisible) return;
      if (!card) { cardBoundsStore.set(undefined); return; }
      if (card.offsetHeight > 0) {
        const origin = layoutOffset(stage);
        const offset = layoutOffset(card);
        cardBoundsStore.set({
          left: offset.left - origin.left,
          top: offset.top - origin.top,
          width: card.offsetWidth,
          height: card.offsetHeight,
        });
      }
    };
    const resize = new ResizeObserver(measure);
    resize.observe(stage);
    const mutations = new MutationObserver(measure);
    mutations.observe(stage, { childList: true, subtree: true });
    measureActiveSurface = measure;
    measure();
    return { destroy() { resize.disconnect(); mutations.disconnect(); measureActiveSurface = undefined; } };
  }

  onMount(() => {
    if (!wrapperEl) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        isExpanded = entry.contentRect.width > 400;
        containerWidth = Math.round(entry.contentRect.width);
        const el = entry.target as HTMLElement;
        // Include margin-bottom in the measurement so overlay translateY
        // accounts for the flow gap created by the dots spacing margin
        // (which collapses through the TipTap node-view wrapper div).
        const mb = parseFloat(getComputedStyle(el).marginBottom) || 0;
        measuredShellHeight = el.offsetHeight + mb;
      }
    });
    ro.observe(wrapperEl);
    return () => ro.disconnect();
  });

  // Before hydration reserve a placeholder; afterwards the active card owns
  // flow height, including when carousel siblings have different content sizes.
  let measuredSurfaceHeight = $derived(navigationBounds ? navigationBounds.top + navigationBounds.height : undefined);
  // A preview shown before (a reopened chat) reserves its last rendered height at this width,
  // so the card arriving a few frames after the text does not move it (TASK-3650).
  let heightKey = $derived(runRef && runRef.length > 0 ? `run:${runRef}` : `ref:${embedRef}`);
  let rememberedHeight = $derived(rememberedLargePreviewHeight(heightKey, containerWidth));
  let cardSurfaceHeight = $derived(measuredSurfaceHeight ?? rememberedHeight ?? undefined);
  let shellMinHeight = $derived(navigationBounds || rememberedHeight !== null ? 0 : isExpanded ? 365 : 215);
  $effect(() => {
    if (measuredSurfaceHeight !== undefined && containerWidth > 0) {
      rememberLargePreviewHeight(heightKey, containerWidth, measuredSurfaceHeight);
    }
  });

  // First card publishes its actual rendered height so overlay cards can match
  // the translateY precisely. Falls back to shellMinHeight before measurement.
  $effect(() => {
    if (isFirstCard) {
      shellHeightStore.set(measuredShellHeight || shellMinHeight);
    }
  });

</script>

{#if hiddenFromBody}
  <!-- Invocation reference: shown only in the "Used the app" container. -->
{:else if isFirstCard}
  <!-- First card: always-visible carousel shell -->
  <div
    bind:this={wrapperEl}
    use:registerSwipeSurface
    data-testid="embed-preview-large"
    class="embed-preview-large-wrapper"
    class:embed-preview-large-wrapper--has-dots={hasMultiple}
    style="min-height: {shellMinHeight}px;"
    style:height={cardSurfaceHeight === undefined ? undefined : `${cardSurfaceHeight}px`}
  >
    <div class="embed-preview-large-stage" class:has-navigation={hasMultiple} use:trackNavigationSurface>
    <div class="embed-preview-large-container">
      <div
        class="embed-preview-large-content"
        class:embed-preview-large-content--hidden={!isVisible}
      >
        {#if shouldHydrateSlide}
          <EmbedReferencePreview {embedRef} embedId={resolvedEmbedId} {receiver} {subject} {content} {footer} variant="large" />
        {:else}
          <div class="embed-preview-large-placeholder" aria-hidden="true"></div>
        {/if}
      </div>
    </div>
      {#if hasMultiple}
      <div class="navigation-surface"
        style:left={navigationBounds ? `${navigationBounds.left}px` : '0'}
        style:top={navigationBounds ? `${navigationBounds.top}px` : '0'}
        style:width={navigationBounds ? `${navigationBounds.width}px` : '100%'}
        style:height={navigationBounds ? `${navigationBounds.height}px` : '100%'}>
      <button
        class="nav-arrow nav-arrow-left"
        type="button"
        onclick={handlePrevious}
        aria-label="Previous"
      >
        <EmbedChevron direction="previous" />
      </button>

      <button
        class="nav-arrow nav-arrow-right"
        type="button"
        onclick={handleNext}
        aria-label="Next"
      >
        <EmbedChevron direction="next" />
      </button>
      </div>
      {/if}
    </div>

    {#if hasMultiple}
      <div class="carousel-dots" role="tablist" aria-label="Carousel position">
        {#each Array(carouselTotal) as _, i}
          <button
            class="carousel-dot"
            class:carousel-dot--active={currentIndex === i}
            type="button"
            role="tab"
            aria-selected={currentIndex === i}
            aria-label={`Go to slide ${i + 1} of ${carouselTotal}`}
            onclick={(e) => handleDotClick(e, i)}
          ></button>
        {/each}
      </div>
    {/if}
  </div>
{:else if hasMultiple}
  <!-- Non-first cards: zero-height anchor keeps overlays out of document flow.
       The overlay is position:absolute inside, painted over the shell via
       transform, so it contributes 0px to the carousel's flow height. -->
  <div class="embed-preview-large-overlay-anchor">
    <div
      use:registerSwipeSurface
      class="embed-preview-large-overlay"
      class:has-navigation={hasMultiple}
      class:embed-preview-large-overlay--hidden={!isVisible}
      style="transform: translateY(-{sharedShellHeight}px);"
    >
      <div class="embed-preview-large-container" use:trackNavigationSurface>
        {#if shouldHydrateSlide}
          <EmbedReferencePreview {embedRef} embedId={resolvedEmbedId} {receiver} {subject} {content} {footer} variant="large" />
        {:else}
          <div class="embed-preview-large-placeholder" aria-hidden="true"></div>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  /* ── Shared wrapper ──────────────────────────────────────────────────────── */
  .embed-preview-large-wrapper {
    position: relative;
    width: 100%;
    margin-top: var(--spacing-4);
    touch-action: pan-y;
  }

  /* Reserve space below the carousel for the floating pagination dots.
     This MUST be on the shell (not on an overlay), because the shell
     contains the absolutely-positioned dots and its min-height can exceed
     the overlay heights — if so, the overlay's margin-bottom would sit
     *inside* the shell's height and never create actual spacing. */
  .embed-preview-large-wrapper--has-dots {
    margin-bottom: 24px;
  }

  /* ── Container query context ─────────────────────────────────────────────
     Establishes a CSS container named "embed-preview" so that child components
     (UnifiedEmbedPreview) can use @container queries to switch between
     compact (≤400px) and expanded (>400px) layouts. */
  /* Keep navigation outside the named container's stacking context, so its
     controls remain above a later slide's overlay while anchoring to the card. */
  .embed-preview-large-stage {
    position: relative;
    width: 100%;
  }

  .embed-preview-large-container {
    container-type: inline-size;
    container-name: embed-preview;
    width: 100%;
  }

  .embed-preview-large-container :global(.unified-embed-preview.desktop) {
    width: 100%;
    min-width: 0;
    max-width: none;
  }

  /* Natural-height text/table cards keep their body between corner controls. */
  .has-navigation :global(.intrinsic-preview .details-section) {
    box-sizing: border-box;
    padding-inline: 48px;
  }


  .embed-preview-large-content {
    width: 100%;
    opacity: 1;
    transition: opacity var(--duration-normal) var(--easing-default);
  }

  .embed-preview-large-content--hidden {
    opacity: 0;
    pointer-events: none;
  }

  .embed-preview-large-placeholder {
    min-height: 215px;
    border-radius: var(--radius-8);
    background: var(--color-grey-10, rgba(255,255,255,0.04));
  }

  /* ── Non-first cards: out-of-flow overlay ─────────────────────────────────
     The anchor is 0px tall in flow so overlays never affect the carousel's
     flow height — only the shell does. The overlay is position:absolute
     inside the anchor and uses transform to slide over the shell. */
  .embed-preview-large-overlay-anchor {
    height: 0;
    overflow: visible;
    position: relative;
  }

  .embed-preview-large-overlay {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    z-index: var(--z-index-raised-2);
    opacity: 1;
    transition: opacity var(--duration-normal) var(--easing-default);
    touch-action: pan-y;
  }

  .embed-preview-large-overlay--hidden {
    opacity: 0;
    pointer-events: none;
  }

  /* ── Pagination dots ─────────────────────────────────────────────────────── */
  .carousel-dots {
    position: absolute;
    top: 100%;
    margin-top: var(--spacing-1);
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 999px;
    background-color: rgba(0, 0, 0, 0.35);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    z-index: var(--z-index-dropdown-2);
    pointer-events: auto;
  }

  .carousel-dot {
    width: 7px;
    height: 7px;
    padding: 0 !important;
    min-width: unset !important;
    border: none;
    border-radius: 50% !important;
    background-color: rgba(255, 255, 255, 0.45) !important;
    cursor: pointer;
    transition: background-color var(--duration-fast) var(--easing-default),
                width var(--duration-fast) var(--easing-default);
    margin: 0 !important;
    filter: none !important;
  }

  .carousel-dot:hover {
    background-color: rgba(255, 255, 255, 0.7) !important;
    scale: none !important;
  }

  .carousel-dot--active {
    width: 18px;
    border-radius: 999px !important;
    background-color: rgba(255, 255, 255, 0.95) !important;
  }

  /* ── Navigation arrows (matches ChatHeader .nav-arrow style) ────────────── */
  .navigation-surface { position: absolute; pointer-events: none; }

  .nav-arrow {
    position: absolute;
    bottom: 10px;
    padding: 0 !important;
    min-width: unset !important;
    width: 36px !important;
    height: 36px !important;
    border-radius: 50% !important;
    background: var(--color-grey-0) !important;
    color: var(--color-font-secondary);
    box-shadow: var(--shadow-md);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    filter: none !important;
    margin: 0 !important;
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transform: none;
    transition: background-color var(--duration-fast) var(--easing-default);
    z-index: var(--z-index-dropdown-2);
    pointer-events: auto;
    flex-shrink: 0;
  }

  .nav-arrow:hover {
    background: var(--color-grey-10) !important;
    scale: none !important;
  }

  .nav-arrow:active {
    background: var(--color-grey-20) !important;
    scale: none !important;
    filter: none !important;
  }

  .nav-arrow-left {
    left: 10px;
  }

  .nav-arrow-right {
    right: 10px;
  }
</style>
