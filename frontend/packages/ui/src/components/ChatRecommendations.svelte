<!-- frontend/packages/ui/src/components/ChatRecommendations.svelte
     Container of the Recommendations card for one owned chat: hydrates the chat's
     encrypted recommendations and opens Memory drafts in Settings > Memories.
     Workflow recommendations stay in the stored data but are never shown in the chat. Project focus suggestions of the active
     Project (project_authoring_recommendation events, passed in by ChatHistory) are
     shown in the same card; their action starts the existing Project authoring job,
     with progress in the card and explicit Save in the shared embed detail view.
     Rendered only in Rust core builds (VITE_OPENMATES_RUST_CORE=1).
     Plan: docs/plans/chat-recommendations/plan.yml (D-7..D-10)
     Spec: app-memories.suggestions.post-processor, app-memories.suggestions.billing
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { text } from '../i18n/translations';
  import RecommendationsCard from './RecommendationsCard.svelte';
  import { settingsMenuVisible } from './Settings.svelte';
  import { chatRecommendations } from '../stores/chatRecommendationsStore';
  import { memoryDraftSuggestion, type MemoryDraftPayload } from '../stores/memoryDraftSuggestionStore';
  import { settingsDeepLink } from '../stores/settingsDeepLinkStore';
  import { panelState } from '../stores/panelStateStore';
  import { notificationStore } from '../stores/notificationStore';
  import { chatKeyManager } from '../services/encryption/ChatKeyManager';
  import { chatDB } from '../services/db';
  import { chatSyncService } from '../services/chatSyncService';
  import { hydrateChatRecommendations } from '../services/chatRecommendationsPersistence';
  import { listenForWorkflowRecommendationSaves } from '../services/contextEntryEvents';
  import {
    RecommendationDraftError,
    requestCreateMemoryDraft, requestUpdatePreview, updateMemoryDraft,
  } from '../services/recommendationDrafts';
  import type { ChatRecommendation, RecommendationCardItem } from '../types/recommendations';
  import { projectAuthoringJobs, saveProjectAuthoring, type ProjectAuthoringJob } from '../services/projectAuthoringClientService';
  import type { ProjectAuthoringRecommendation } from '../utils/agentContextEvents';

  interface Props {
    chatId: string;
    /** Chat category; selects the card gradient. */
    category: string | null;
    /** Project Focus suggestions and started jobs of this chat. */
    projectFocus: readonly ProjectAuthoringRecommendation[];
    /** Starts the Project authoring job of a focus suggestion. */
    onProjectAuthoring: (recommendation: ProjectAuthoringRecommendation) => Promise<void>;
  }
  let { chatId, category, projectFocus, onProjectAuthoring }: Props = $props();

  const FOCUS_ID_PREFIX = 'project-focus-';
  let busyId = $state<string | null>(null);
  let upToDateId = $state<string | null>(null);
  let saveErrorId = $state<string | null>(null);
  let focusJobs = $derived.by(() => {
    const byItem: Record<string, ProjectAuthoringJob> = {};
    for (const job of Object.values($projectAuthoringJobs)) {
      if (job.kind === 'focus' && job.chat_id === chatId) byItem[FOCUS_ID_PREFIX + job.recommendation_id] = job;
    }
    return byItem;
  });
  let focusItems = $derived(projectFocus
    .filter((entry) => entry.chat_id === chatId)
    .map((entry): RecommendationCardItem => ({
      id: FOCUS_ID_PREFIX + entry.recommendation_id, kind: 'focus', action: entry.action,
      target_id: entry.target_id ?? null,
      title: entry.title || $text(entry.action === 'update' ? 'recommendations.focus_update_title' : 'recommendations.focus_create_title'),
      summary: $text(entry.action === 'update' ? 'recommendations.focus_update_summary' : 'recommendations.focus_create_summary'),
    })));
  // Workflow suggestions never appear in the open chat view (same rule as linked Tasks).
  let memoryItems = $derived(($chatRecommendations[chatId]?.items ?? [])
    .filter((entry): entry is ChatRecommendation & { kind: 'memory' } => entry.kind === 'memory'));
  let items = $derived<RecommendationCardItem[]>([...memoryItems, ...focusItems]);
  let statusText = $derived(
    upToDateId && items.some((item) => item.id === upToDateId) ? $text('memories.suggestion_up_to_date') : null,
  );

  let hydratedCiphertext: string | null | undefined;

  async function refresh(targetChatId: string): Promise<void> {
    const chat = await chatDB.getChat(targetChatId);
    const ciphertext = chat?.encrypted_recommendations ?? null;
    if (targetChatId !== chatId || ciphertext === hydratedCiphertext) return;
    hydratedCiphertext = ciphertext;
    await hydrateChatRecommendations(targetChatId);
  }

  function refreshQuietly(targetChatId: string): void {
    refresh(targetChatId).catch((error) =>
      console.error(`[Recommendations] Could not load recommendations for chat ${targetChatId}`, error));
  }

  $effect(() => {
    const target = chatId;
    hydratedCiphertext = undefined;
    busyId = null;
    upToDateId = null;
    saveErrorId = null;
    refreshQuietly(target);
  });

  onMount(() => {
    const stopKeys = chatKeyManager.onKeyReady((readyChatId) => {
      if (readyChatId === chatId) { hydratedCiphertext = undefined; refreshQuietly(readyChatId); }
    });
    // Another device or a sync pass may replace the stored ciphertext.
    const onChatUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ chat_id?: string }>).detail;
      if (detail?.chat_id === chatId) refreshQuietly(chatId);
    };
    chatSyncService.addEventListener('chatUpdated', onChatUpdated);
    const stopSaves = listenForWorkflowRecommendationSaves();
    return () => {
      stopKeys();
      stopSaves();
      chatSyncService.removeEventListener('chatUpdated', onChatUpdated);
    };
  });

  function openMemoryDraft(draft: MemoryDraftPayload, recommendationId: string): void {
    memoryDraftSuggestion.set({ ...draft, origin: { chatId, recommendationId } });
    settingsMenuVisible.set(true);
    panelState.openSettings();
    settingsDeepLink.set(`memories/${encodeURIComponent(draft.id)}`);
  }

  function failureMessage(error: unknown): string {
    const code = error instanceof RecommendationDraftError ? error.code : 'request_failed';
    if (code === 'insufficient_credits') return $text('memories.suggestion_insufficient_credits');
    if (code === 'memory_not_found') return $text('memories.suggestion_not_found');
    if (code === 'network_unavailable') return $text('memories.suggestion_connection_problem');
    return $text('memories.suggestion_failed');
  }

  async function openMemory(item: ChatRecommendation): Promise<void> {
    if (item.action === 'update' && item.target_id) {
      const { document, result } = await requestUpdatePreview(chatId, item.target_id);
      if (result.status === 'unchanged') { upToDateId = item.id; return; }
      openMemoryDraft(updateMemoryDraft(document, result.body), item.id);
      return;
    }
    openMemoryDraft(await requestCreateMemoryDraft(chatId, item), item.id);
  }

  async function startFocus(item: RecommendationCardItem): Promise<void> {
    const recommendationId = item.id.slice(FOCUS_ID_PREFIX.length);
    const recommendation = projectFocus.find((entry) => entry.recommendation_id === recommendationId);
    if (!recommendation || focusJobs[item.id]) return;
    await onProjectAuthoring(recommendation);
  }

  async function saveFocus(item: RecommendationCardItem, jobId: string): Promise<void> {
    if (busyId || focusJobs[item.id]?.job_id !== jobId) return;
    busyId = item.id;
    saveErrorId = null;
    try {
      await saveProjectAuthoring(jobId);
    } catch (error) {
      console.error('[ProjectAuthoring] Could not save the reviewed Focus', error);
      saveErrorId = item.id;
    } finally {
      busyId = null;
    }
  }

  async function handleAction(item: RecommendationCardItem): Promise<void> {
    if (busyId) return;
    busyId = item.id;
    upToDateId = null;
    try {
      if (item.kind === 'focus') await startFocus(item);
      else await openMemory(item as ChatRecommendation);
    } catch (error) {
      console.error('[Recommendations] Could not open the recommendation draft', error);
      notificationStore.error(item.kind === 'focus' ? $text('rules.authoring_failed') : failureMessage(error), 5000);
    } finally {
      busyId = null;
    }
  }

</script>

<RecommendationsCard {items} {category} {busyId} {statusText} {focusJobs} {saveErrorId}
  onAction={(item) => void handleAction(item)} onFocusSave={(item, jobId) => void saveFocus(item, jobId)} />
