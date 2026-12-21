<script lang="ts">
  import { EMBED_SOURCE_CHAT_CONTEXT, type EmbedSourceChatContext } from '../../types/embedFullscreen';
  const sourceChatContext = getContext<EmbedSourceChatContext | undefined>(EMBED_SOURCE_CHAT_CONTEXT);
  const sourceChatId = sourceChatContext?.chatId ?? null;
  // frontend/packages/ui/src/components/embeds/EmbedReferencePreview.svelte
  //
  // Purpose: Render an embed preview from an embed_ref by reusing the existing
  // embed renderer pipeline (CodeEmbedPreview, VideoEmbedPreview, WebsiteEmbedPreview, etc.).
  //
  // Architecture: delegates to getEmbedRenderer() used by TipTap Embed node views.
  // See docs/architecture/embeds.md for renderer routing.
  // Tests: frontend/packages/ui/src/message_parsing/__tests__/parse_message.test.ts

  import { mount, onDestroy, onMount, unmount, getContext} from 'svelte';
  import { embedStore, embedRefIndexVersion } from '../../services/embedStore';
  import { isExampleChat, resolveExampleChatEmbedRef } from '../../demo_chats/exampleChatStore';
  import { resolveEmbed, decodeToonContent } from '../../services/embedResolver';
  import { chatSyncService } from '../../services/chatSyncService';
  import { getEmbedRenderer } from '../enter_message/extensions/embed_renderers';
  import { disposeEmbedTree } from '../enter_message/extensions/embed_renderers/mountedEmbedLifecycle';
  import { normalizeEmbedType } from '../../data/embedRegistry.generated';
  import { attachEmbedLoadingPlaceholder } from './embedLoadingPlaceholder';
  import InteractiveQuestionContainer from '../interactive_questions/InteractiveQuestionContainer.svelte';
  import type { InteractiveQuestionPayload } from '../interactive_questions/types';
  import { parseInteractiveQuestionPayloadCandidate } from '../interactive_questions/utils/questionState';
  import type { EmbedNodeAttributes } from '../../message_parsing/types';

  interface Props {
    embedRef: string;
    embedId?: string | null;
    receiver?: string | null;
    subject?: string | null;
    content?: string | null;
    footer?: string | null;
    variant?: 'small' | 'large';
  }

  let { embedRef, embedId = null, receiver = null, subject = null, content = null, footer = null, variant = 'small' }: Props = $props();

  let containerEl = $state<HTMLElement | null>(null);
  let errorText = $state<string | null>(null);

  // Small previews hold the result card's size with the embed loading placeholder until
  // the preview mounts (TASK-3650); an error replaces it. Large previews keep their own
  // placeholder in EmbedPreviewLarge.
  let detachLoadingPlaceholder: (() => void) | null = null;
  $effect(() => {
    const holding = loading && !errorText && variant !== 'large' && !!containerEl;
    if (holding && !detachLoadingPlaceholder && containerEl) {
      detachLoadingPlaceholder = attachEmbedLoadingPlaceholder(containerEl);
    } else if (!holding && detachLoadingPlaceholder) {
      detachLoadingPlaceholder();
      detachLoadingPlaceholder = null;
    }
  });
  onDestroy(() => detachLoadingPlaceholder?.());
  let loading = $state(true);
  let mountedPreviewComponent: ReturnType<typeof mount> | null = null;

  /**
   * Monotonically increasing render version to prevent stale async callbacks
   * from overwriting newer renders. Each call to renderResolvedPreview()
   * captures the current version and aborts if it has been superseded
   * by a later invocation before the async work completes.
   */
  let renderVersion = 0;

  // Retry state for when embed ref cannot be resolved to a UUID yet
  // (e.g. cross-device sync hasn't finished decrypting/registering refs).
  let retryCount = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let deepResolvedEmbedId = $state<string | null>(null);
  let embedUpdateListener: ((event: Event) => void) | null = null;

  let resolvedEmbedId = $derived.by(() => {
    void $embedRefIndexVersion;
    return isExampleChat(sourceChatId ?? '')
      ? (resolveExampleChatEmbedRef(embedRef, sourceChatId)?.embedId ?? null)
      : (embedId || embedStore.resolveByRef(embedRef) || deepResolvedEmbedId || null);
  });

  $effect(() => {
    void $embedRefIndexVersion;
    if (isExampleChat(sourceChatId ?? '')) return;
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

  /**
   * Child embed types that should override the parent's skill_id for routing.
   * E.g. an images/search child has type "image_result" in its TOON content
   * but app_id "web" and skill_id "website" at the top level.
   */
  const CHILD_TYPE_OVERRIDES = new Set([
    'image_result', 'web_result', 'news_result', 'video_result',
    'location', 'flight', 'stay', 'event', 'event_result', 'product', 'job',
    'health_result', 'recipe', 'price_calendar_result', 'listing',
    'calendar_event', 'calendar-event', 'task', 'tasks-task',
  ]);
  const INTERACTIVE_QUESTION_LANGUAGE = 'interactive_question';
  const EMBED_DATA_RETRY_DELAYS_MS = [1_000, 2_000, 3_000];
  const EMBED_DATA_BACKGROUND_RETRY_MS = 10_000;
  let embedDataRetryCount = 0;
  let embedDataRetryTimer: ReturnType<typeof setTimeout> | null = null;

  function clearEmbedDataRetry(): void {
    if (embedDataRetryTimer) clearTimeout(embedDataRetryTimer);
    embedDataRetryTimer = null;
  }

  function scheduleEmbedDataRetry(): void {
    if (embedDataRetryTimer) return;
    const delay = EMBED_DATA_RETRY_DELAYS_MS[embedDataRetryCount] ?? EMBED_DATA_BACKGROUND_RETRY_MS;
    if (EMBED_DATA_RETRY_DELAYS_MS[embedDataRetryCount] === undefined) {
      // Keep retrying quietly: a stalled Worker or late key heals on its own,
      // and the preview renders as soon as the embed decrypts.
      loading = false;
      errorText = 'Preview unavailable';
    } else {
      embedDataRetryCount += 1;
    }
    embedDataRetryTimer = setTimeout(() => {
      embedDataRetryTimer = null;
      void renderResolvedPreview();
    }, delay);
  }

  function normalizedLanguage(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
  }

  function cleanupMountedPreviewComponent(): void {
    if (!mountedPreviewComponent) return;
    try {
      unmount(mountedPreviewComponent);
    } catch (error) {
      console.warn('[EmbedReferencePreview] Failed to unmount previous preview component:', error);
    }
    mountedPreviewComponent = null;
  }

  function resolveInteractiveQuestionPayload(
    attrs: EmbedNodeAttributes,
    decodedContent: Record<string, unknown> | null,
  ): InteractiveQuestionPayload | null {
    if (normalizedLanguage(attrs.language) !== INTERACTIVE_QUESTION_LANGUAGE) return null;

    return parseInteractiveQuestionPayloadCandidate(attrs.code)
      || parseInteractiveQuestionPayloadCandidate(decodedContent?.code)
      || parseInteractiveQuestionPayloadCandidate(decodedContent?.content)
      || parseInteractiveQuestionPayloadCandidate(decodedContent?.payload)
      || parseInteractiveQuestionPayloadCandidate(decodedContent);
  }

  function renderInteractiveQuestionPayload(payload: InteractiveQuestionPayload): void {
    if (!containerEl) return;
    cleanupMountedPreviewComponent();
    disposeEmbedTree(containerEl, false);
    containerEl.innerHTML = '';
    mountedPreviewComponent = mount(InteractiveQuestionContainer, {
      target: containerEl,
      props: {
        payload,
        chatId: sourceChatId ?? '',
      },
    });
    loading = false;
  }

  function buildAttrs(
    id: string,
    embedData: unknown,
    decodedContent?: Record<string, unknown> | null,
  ): EmbedNodeAttributes {
    const data = embedData as Record<string, unknown>;

    // Start with top-level fields
    let appId = (data.app_id as string | null) || null;
    let skillId = (data.skill_id as string | null) || null;

    // Override from decoded TOON content — child embeds store the real
    // app_id/skill_id inside the encrypted content, not at the top level.
    if (decodedContent) {
      if (decodedContent.app_id) appId = decodedContent.app_id as string;
      if (decodedContent.skill_id) skillId = decodedContent.skill_id as string;

      // CRITICAL: For child embeds (e.g. image_result from images/search),
      // the TOON content's `type` field holds the actual child type.
      // Use it as skill_id to route to the correct renderer.
      const childType = decodedContent.type as string | undefined;
      if (childType && CHILD_TYPE_OVERRIDES.has(childType)) {
        skillId = childType;
      }
    }

    // Also check the embed store's type field — for child embeds the WebSocket
    // payload includes `type: "image_result"` which is stored directly.
    // TOON content may NOT contain a `type` field, so this is the reliable fallback.
    if (!skillId || !CHILD_TYPE_OVERRIDES.has(skillId)) {
      const storeType = data.type as string | undefined;
      if (storeType && CHILD_TYPE_OVERRIDES.has(storeType)) {
        skillId = storeType;
      }
    }

    // Heuristic for stored child embeds: if app_id="images", skill_id="search",
    // but there are no embed_ids (parent images/search always has them), and TOON
    // has image_url or thumbnail_url → this is actually an image_result child embed.
    if (appId === 'images' && skillId === 'search' && decodedContent && !decodedContent.embed_ids) {
      if (decodedContent.image_url || decodedContent.thumbnail_url) {
        skillId = 'image_result';
      }
    }

    // Determine type — prefer the child type override for renderer routing.
    // This ensures child embeds (e.g. product, image_result) use their specific
    // renderer instead of falling through to the parent's type (e.g. "web-website").
    // Only override if the normalized child type has a registered renderer — prevents
    // breaking types like "web_result" or "news_result" that intentionally fall through
    // to "web-website" rendering.
    let resolvedType = normalizeEmbedType(String(data.type || 'app-skill-use'));
    if (skillId && CHILD_TYPE_OVERRIDES.has(skillId)) {
      const childNormalized = normalizeEmbedType(skillId);
      if (childNormalized !== resolvedType && getEmbedRenderer(childNormalized)) {
        resolvedType = childNormalized;
      }
    }

    return {
      ...(decodedContent ?? {}),
      id,
      sourceChatId: sourceChatId ?? undefined,
      type: resolvedType,
      status: String(data.status || 'finished') as EmbedNodeAttributes['status'],
      contentRef: `embed:${id}`,
      app_id: appId,
      skill_id: skillId,
      query: (data.query as string | null) || (decodedContent?.query as string | null) || null,
      url: (data.url as string | null) || (decodedContent?.url as string | null) || null,
      title: (data.title as string | null) || (decodedContent?.title as string | null) || null,
      receiver: (decodedContent?.receiver as string | null) || (data.receiver as string | null) || undefined,
      subject: (decodedContent?.subject as string | null) || (data.subject as string | null) || undefined,
      content: (decodedContent?.content as string | null) || (data.content as string | null) || undefined,
      footer: (decodedContent?.footer as string | null) || (data.footer as string | null) || undefined,
      filename: (decodedContent?.filename as string | null) || (data.filename as string | null) || null,
      language: (decodedContent?.language as string | null) || (data.language as string | null) || null,
      code: typeof decodedContent?.code === 'string' ? decodedContent.code : undefined,
      aiDetection: decodedContent?.aiDetection ?? decodedContent?.ai_detection ?? null,
      previewVariant: variant,
    } as EmbedNodeAttributes;
  }

  async function renderResolvedPreview(): Promise<void> {
    if (!containerEl) return;
    if (sourceChatId) containerEl.dataset.embedChatId = sourceChatId;

    // Bump version so any in-flight async render from a previous call
    // will detect it has been superseded and skip its DOM update.
    const thisVersion = ++renderVersion;

    cleanupMountedPreviewComponent();
    disposeEmbedTree(containerEl, false);
    containerEl.innerHTML = '';
    errorText = null;

    const renderInlineMailPreview = async () => {
      if (!containerEl || (!receiver && !subject && !content)) return false;
      const renderer = getEmbedRenderer('mail-email');
      if (!renderer) return false;
      const attrs = {
        id: embedRef,
        type: 'mail-email',
        status: 'finished',
        contentRef: null,
        app_id: 'mail',
        skill_id: 'email',
        receiver: receiver || undefined,
        subject: subject || undefined,
        content: content || undefined,
        footer: footer || undefined,
      } as EmbedNodeAttributes;
      const maybePromise = renderer.render({ attrs, container: containerEl, content: containerEl });
      if (maybePromise instanceof Promise) await maybePromise;
      loading = false;
      return true;
    };

    if (!resolvedEmbedId) {
      if (await renderInlineMailPreview()) return;
      // Retry ref resolution: during cross-device sync, the ref→ID index may
      // not be populated yet. Bump embedRefIndexVersion after a delay to
      // trigger $derived re-evaluation once eager decryption has registered refs.
      if (embedRef && retryCount < 3) {
        loading = true;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          retryCount++;
          embedRefIndexVersion.update((n) => n + 1);
          // A still-unresolved derived ID remains null, so Svelte will not
          // rerun the render effect merely because the index version changed.
          void renderResolvedPreview();
        }, 1000 * (retryCount + 1)); // 1s, 2s, 3s
      } else {
        loading = false;
        errorText = 'Preview unavailable';
      }
      return;
    }
    // Ref resolved — clear any pending retry
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    retryCount = 0;

    loading = true;
    try {
      const embedData = await resolveEmbed(resolvedEmbedId, { chatId: sourceChatId });

      // Abort if a newer render has been started while we were awaiting
      if (thisVersion !== renderVersion) return;

      if (!embedData) {
        if (await renderInlineMailPreview()) return;
        scheduleEmbedDataRetry();
        return;
      }

      clearEmbedDataRetry();
      embedDataRetryCount = 0;

      // Guard: container must still be attached to the DOM.
      // During streaming, TipTap may destroy and recreate node views,
      // leaving containerEl detached before the async resolve completes.
      if (!containerEl || !containerEl.isConnected) {
        console.warn('[EmbedReferencePreview] containerEl detached/null after resolve, aborting render');
        return;
      }

      // Decode TOON content to extract child type overrides (e.g. image_result)
      let decodedContent: Record<string, unknown> | null = null;
      if (embedData.content) {
        try {
          decodedContent = await decodeToonContent(embedData.content) as Record<string, unknown> | null;
        } catch {
          // Ignore decode errors — will fall through to top-level fields
        }
      }

      // Abort if a newer render started while decoding
      if (thisVersion !== renderVersion) return;

      if (thisVersion !== renderVersion || !containerEl?.isConnected) return;
      const attrs = buildAttrs(resolvedEmbedId, embedData, decodedContent);
      const interactivePayload = resolveInteractiveQuestionPayload(attrs, decodedContent);
      if (interactivePayload) {
        renderInteractiveQuestionPayload(interactivePayload);
        return;
      }

      if (normalizedLanguage(attrs.language) === INTERACTIVE_QUESTION_LANGUAGE) {
        console.warn(
          '[EmbedReferencePreview] interactive_question code embed did not contain a valid question payload; falling back to code preview',
          { embedRef, resolvedEmbedId },
        );
      }

      const renderer = getEmbedRenderer(attrs.type || '');
      if (!renderer) {
        errorText = 'Preview unavailable';
        loading = false;
        return;
      }

      const maybePromise = renderer.render({
        attrs,
        container: containerEl,
        content: containerEl,
        embedData,
        decodedContent,
      });

      if (maybePromise instanceof Promise) {
        await maybePromise;
      }

      // Final staleness check after render completes
      if (thisVersion !== renderVersion) return;

      loading = false;
    } catch (error) {
      // Only update UI if this render is still the latest
      if (thisVersion !== renderVersion) return;

      console.error('[EmbedReferencePreview] Failed to render embed_ref preview:', {
        embedRef,
        resolvedEmbedId,
        error,
      });
      errorText = 'Preview unavailable';
      loading = false;
      // A thrown read (e.g. a stalled Worker) is transient: keep retrying.
      scheduleEmbedDataRetry();
    }
  }

  // Use $effect for reactive re-rendering when dependencies change.
  // onMount is NOT needed separately because $effect runs on mount too.
  $effect(() => {
    void variant;
    void resolvedEmbedId;
    renderResolvedPreview();
  });

  onMount(() => {
    embedUpdateListener = ((event: CustomEvent) => {
      const { embed_id: updatedEmbedId, status } = event.detail || {};
      if (updatedEmbedId !== resolvedEmbedId) return;
      if (status === 'error' || status === 'cancelled') {
        renderVersion += 1;
        clearEmbedDataRetry();
        cleanupMountedPreviewComponent();
        if (containerEl) disposeEmbedTree(containerEl, false);
    containerEl.innerHTML = '';
        loading = false;
        errorText = 'Preview unavailable';
        return;
      }
      clearEmbedDataRetry();
      void renderResolvedPreview();
    }) as (event: Event) => void;
    chatSyncService.addEventListener('embedUpdated', embedUpdateListener);
  });

  onDestroy(() => {
    renderVersion += 1;
    if (containerEl) disposeEmbedTree(containerEl);
    if (retryTimer) clearTimeout(retryTimer);
    clearEmbedDataRetry();
    if (embedUpdateListener) {
      chatSyncService.removeEventListener('embedUpdated', embedUpdateListener);
      embedUpdateListener = null;
    }
    if (containerEl) {
      cleanupMountedPreviewComponent();
      disposeEmbedTree(containerEl, false);
    containerEl.innerHTML = '';
    }
  });
</script>

<div class="embed-reference-preview embed-reference-preview--{variant}">
  {#if loading && variant === 'large'}
    <div class="embed-reference-preview-placeholder">Loading preview...</div>
  {/if}

  {#if errorText}
    <div class="embed-reference-preview-error">{errorText}</div>
  {/if}

  <div bind:this={containerEl} class="embed-reference-preview-container"></div>
</div>

<style>
  .embed-reference-preview {
    width: 100%;
  }

  .embed-reference-preview-container {
    width: 100%;
  }

  .embed-reference-preview-placeholder,
  .embed-reference-preview-error {
    margin: 6px 0;
    padding: var(--spacing-5) var(--spacing-6);
    border-radius: var(--radius-4);
    background: var(--color-grey-25);
    color: var(--color-font-secondary);
    font-size: var(--font-size-xs);
  }

  .embed-reference-preview-error {
    color: var(--color-error);
    background: color-mix(in srgb, var(--color-error) 10%, var(--color-grey-25));
  }
</style>
