<script lang="ts">
  import { openGuestAccountEntry } from '../utils/guestAccountEntry';
    import { vibrateDevice } from '../services/eventSounds';
  import type { SvelteComponent } from 'svelte';
  import { onMount, untrack } from 'svelte';
  // Removed afterUpdate import for runes mode compatibility
  import ReadOnlyMessage from './ReadOnlyMessage.svelte';
  import MessageBookmarkButton from './MessageBookmarkButton.svelte';
  import { tooltip } from '../actions/tooltip';
  import { loadExpandedMessageMarkdown } from '../utils/chatMessageExpansion';
  import { appsResultContextDisplayText } from '../utils/appsResultContextDisplay';
  import DemoMessageContent from './DemoMessageContent.svelte';
  import AssistantActivityGroup from './AssistantActivityGroup.svelte';
  import type { AppliedMemory } from '../utils/loadedMemoryReceipt';
  import { assistantActivityItems, splitAssistantActivityRuns } from '../message_parsing/assistantActivityRuns';
  import { lostImageParents } from '../message_parsing/generatedImageRecovery';
  import { embedRefIndexVersion } from '../services/embedRefIndex';
  import { resolveBodySkillChildren, type BodySkillChildren } from '../message_parsing/bodyEmbedLateResolution';
  import { bodyEmbedRefResolver, bodyEmbedSyncChildLookup, enforceBodyEmbedPolicy, pendingBodySkillParents } from '../message_parsing/bodyEmbedPolicy';
  import { recoverGeneratedImages } from '../services/rustCore/parse/imageRecoveryBranch';
  import type { AssistantDocument } from '../message_parsing/assistantActivityRuns';
  import { shouldShowEmbedErrorBanner } from '../utils/embedErrorBanner';
  import { activeTeamId } from '../stores/teamStore';
  import { classifyAssistantSkillPhase } from '../message_parsing/assistantActivityStatus';
  import EmbedContextMenu from './embeds/EmbedContextMenu.svelte';
  import ChatContextMenu from './chats/ChatContextMenu.svelte';
  import MessageContextMenu from './chats/MessageContextMenu.svelte';
  import MessageHighlightOverlay from './MessageHighlightOverlay.svelte';
  import HighlightCommentPopover from './HighlightCommentPopover.svelte';
  import MessageSelectionToolbar from './MessageSelectionToolbar.svelte';
  import { captureHighlightAnchor, isNodeSelectionRange } from '../utils/messageHighlights';
  import { selectHighlightsForMessage, myHighlightIdsStore } from '../stores/messageHighlightsStore';
  import {
    sendAddMessageHighlightImpl,
    sendUpdateMessageHighlightImpl,
    sendRemoveMessageHighlightImpl,
  } from '../services/sendersMessageHighlights';
  import { userProfile } from '../stores/userProfile';
  import { authStore } from '../stores/authStore';
  import type { HighlightAnchor, MessageHighlight, Chat } from '../types/chat';
  // Legacy embed nodes import removed - now using unified embed system
  import CodeFullscreen from './fullscreen_previews/CodeFullscreen.svelte';
  import Icon from './Icon.svelte';
  import type { MessageStatus, MessageRole, Message } from '../types/chat';
  import FocusPhaseNotice from './FocusPhaseNotice.svelte';
  import VoiceCallEventNotice from './VoiceCallEventNotice.svelte';
  import ChatOrchestrationEventNotice from './ChatOrchestrationEventNotice.svelte';
  import { localChatTitle, openLinkedChat } from '../services/chatOrchestrationNavigation';
  import type { OrchestrationEvent } from '../services/rustCore/crypto/orchestrationOps';
  import { parseVoiceCallHistoryEvent } from '../services/voiceCallLifecycleEvent';
  import { parseMemoryRequestTimedOutEvent } from '../services/memoryRequestTimedOutEvent';
  import SystemMessageNotice from './SystemMessageNotice.svelte';
  import { parseFocusPhaseEvent } from '../types/focusPhases';
  import { text, settingsDeepLink, panelState } from '@repo/ui'; // For translations
  import { getModelDisplayName, getModelByNameOrId } from '../utils/modelDisplayName';
  import { getMatesById } from '../data/matesMetadata';
  import { knownMateCategory, mateDisplayName, OPENMATES_DISPLAY_NAME } from '../utils/mateDisplayName';
  import { reportIssueStore } from '../stores/reportIssueStore';
  import { startEdit } from '../stores/editMessageStore';
  import QueuedFollowupControls from './chats/QueuedFollowupControls.svelte';
  import { messageHighlightStore, searchTextHighlightStore } from '../stores/messageHighlightStore';
  import { buildPendingSendPreviewContent, pendingUploadStore, type EmbedProgress } from '../stores/pendingUploadStore';
  import { pendingRememberMessageStore } from '../stores/pendingRememberMessageStore';
  import { formatRememberMessageDraft } from '../utils/rememberMessage';
  import { chatDB } from '../services/db';
  import { chatKeyManager } from '../services/encryption/ChatKeyManager';
  import { chatSyncService } from '../services/chatSyncService';
  import { clearSubChatsForParentCache, loadSubChatPreviews } from '../services/subChatPreviewService';
  import type { AppSettingsMemoriesResponseContent, AppSettingsMemoriesResponseCategory } from '../services/chatSyncServiceHandlersAppSettings';
  import { MEMORY_RESPONSE_APP_ID, loadLocalMemoryDocuments } from '../services/memoryDocumentRequest';
  import IncludedMemoryPills from './IncludedMemoryPills.svelte';
  import { resolveIncludedMemories, type IncludedMemoryBadge } from '../utils/includedMemoryBadges';
  import { appSkillsStore } from '../stores/appSkillsStore';
      import { savedEmbedIds, toggleEmbedSaved, loadEmbedSaved } from '../services/savedEmbedService';
  import { tipTapToCanonicalMarkdown, writeEmbedToClipboard, writeMessageWithEmbedsToClipboard } from '../message_parsing/serializers';
  import { copyImageEmbed, downloadImageEmbed } from './embeds/images/imageEmbedActions';
  import type { TipTapDoc, TipTapNode } from '../message_parsing/types';
  import { copyToClipboard } from '../utils/clipboardUtils';
  import { chatDebugStore } from '../stores/chatDebugStore';
  import { getCategoryGradientColors, getImportedAssistantProvider, getLucideIcon, getValidIconName } from '../utils/categoryUtils';
  import { copyChatToClipboard } from '../services/chatExportService';
  import { downloadChatAsZip } from '../services/zipExportService';
  import { chatSettingsRouteFor } from '../stores/chatSettingsStore';
  import { buildChatMessageLink } from '../services/deepLinkHandler';
  import { dispatchEmbedFullscreen } from '../services/embedFullscreenController';
  import WorkflowRunActivity from './embeds/workflows/WorkflowRunActivity.svelte';
  import { workflowRunProvenance } from './embeds/workflows/workflowRunProvenance';
  import { assistantSpeechController } from '../services/assistantSpeechController';
  import { voiceCallSpokenProgress } from '../services/voiceCallSpokenProgressStore';
  import { setSpokenWords } from '../utils/spokenWordHighlight';
  import { LOCAL_CHAT_LIST_CHANGED_EVENT } from '../services/drafts/draftConstants';
  
  // Define types for message content parts
  type AppCardData = {
    component: new (...args: unknown[]) => SvelteComponent;
    props: Record<string, unknown>;
  };

  /** Minimal ProseMirror node shape used for embed context menus */
  interface ProseMirrorNodeLike {
    type: { name: string };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ProseMirror node attrs are dynamically keyed with mixed value types
    attrs: Record<string, any>;
    content?: ProseMirrorNodeLike[];
  }

  /** Embed share context passed to share settings */
  interface EmbedShareContext {
    type: string;
    embed_id: string;
    url?: string;
    title?: string;
    filename?: string;
    language?: string;
    lineCount?: number;
  }

  interface ConnectedAccountActionReceiptContent {
    type: 'connected_account_action_receipt';
    action_id: string;
    user_message_id?: string;
    receipt?: {
      action?: string;
      decision?: string;
      cancel_expires_at?: number;
      undo_type?: string;
      undo_available?: boolean;
    };
  }
  
  // Use a discriminated union so that "text" parts only have a string and "app-cards" parts only have AppCardData[]
  type TextMessagePart = {
    type: 'text';
    content: string;
  };

  type AppCardsMessagePart = {
    type: 'app-cards';
    content: AppCardData[];
  };

  type MessagePart = TextMessagePart | AppCardsMessagePart;

  // All props using Svelte 5 runes mode (single $props() call)
  let { 
    role = 'user',
    category = undefined,
    sender_name = undefined,
    isOwnUserMessage = true,
    remoteHumanAvatarUrl = undefined,
    teamId = undefined,
    senderUserId = undefined,
    model_name = undefined,
    server_region = undefined,
    isTransientResponse = false,
    deferVoiceCallIdentity = false,
    assistantTurnActive = undefined,
    onStopIndependentReply = undefined,
    status = undefined,
    messageParts = [],
    appCards = undefined,
    defaultHidden = false,
    content,
    animated = false,
    is_truncated = false,
    original_message = null,
    containerWidth = 0,
    _embedUpdateTimestamp = 0,
    hasEmbedErrors = false,
    appSettingsMemoriesResponse = undefined,
    loadedMemories = [],
    // Thinking/Reasoning props for thinking models (Gemini, Anthropic Claude, etc.)
    thinkingContent = undefined,
    isThinkingStreaming = false,
    piiMappings = undefined,
    piiRevealed = false,
    // Message identification props (for usage/cost lookup in message context menu)
    messageId = undefined,
    userMessageId = undefined,
    onDeleteMessage = undefined,
    isFirstMessage = false,
    isCreditsRestored = false,
    onResend = undefined,
    onChatNavigate = undefined,
    canAnnotate = true,
    isForgottenMessage = false,
    onSpeak = undefined,
    queueActions = undefined,
    bookmarkAction = undefined,
  }: {
    role?: MessageRole;
    category?: string;
    sender_name?: string;
    isOwnUserMessage?: boolean;
    remoteHumanAvatarUrl?: string;
    teamId?: string;
    senderUserId?: string;
    model_name?: string;
    server_region?: string | null;
    isTransientResponse?: boolean;
    deferVoiceCallIdentity?: boolean;
    assistantTurnActive?: boolean;
    onStopIndependentReply?: () => void;
    status?: MessageStatus;
    messageParts?: MessagePart[];
    appCards?: AppCardData[];
    defaultHidden?: boolean;
    content: string | Record<string, unknown> | null;
    animated?: boolean;
    is_truncated?: boolean;
    original_message?: (Partial<Message> & { is_incognito?: boolean }) | null;
    containerWidth?: number;
    _embedUpdateTimestamp?: number; // Used to force re-render when embed data becomes available
    hasEmbedErrors?: boolean; // Whether any embeds in this message failed (shows error banner)
    appSettingsMemoriesResponse?: AppSettingsMemoriesResponseContent; // Response to user's app settings/memories request (passed from ChatHistory)
    loadedMemories?: AppliedMemory[];
    // Thinking/Reasoning props for thinking models (Gemini, Anthropic Claude, etc.)
    thinkingContent?: string; // Decrypted thinking content
    isThinkingStreaming?: boolean; // Whether thinking is currently streaming
    piiMappings?: import('../types/chat').PIIMapping[]; // Cumulative PII mappings for decoration highlighting
    piiRevealed?: boolean; // Whether PII original values are visible (false = placeholders shown, true = originals shown)
    // Message identification props (for usage/cost lookup in message context menu)
    messageId?: string; // Message ID for cost lookup
    userMessageId?: string; // User message ID that triggered this response (usage records are stored with this ID)
    onDeleteMessage?: () => void; // Callback when user confirms message deletion
    isFirstMessage?: boolean; // Whether this is the first message in the chat (delete is disabled for first messages)
    /** True when this message has status 'waiting_for_user' (credits rejection) AND
     *  the user now has credits again. Replaces the "Buy Credits" UI with a
     *  "Credits restored" banner and a "Resend message" button. */
    isCreditsRestored?: boolean;
    /** Callback to resend the original message after credits are restored.
     *  Called when the user clicks "Resend message" in the credits-restored banner. */
    onResend?: () => void;
    onChatNavigate?: (chatId: string) => Promise<void> | void;
    /** False when the viewer is reading a shared chat they don't own. Hides
     *  the Highlight entry points (context menu + selection toolbar) so the
     *  UI mirrors the backend's owner-only enforcement. Defaults to true. */
    canAnnotate?: boolean;
    /** True when this message is readable history outside the active compressed context. */
    isForgottenMessage?: boolean;
    onSpeak?: () => void;
    bookmarkAction?: { active: boolean; onToggle: () => Promise<void> };
    /** Present only while this user message is waiting for assistant work. */
    queueActions?: {
      mode: 'follow_up' | 'steer';
      busy: boolean;
      error: string | null;
      onEdit: () => void;
      onSteer: () => void | Promise<void>;
    };
  } = $props();

  const assistantSpeechPlayer = assistantSpeechController.player;
  let activeSpeechSegment = $derived.by(() => {
    if ($assistantSpeechPlayer.messageId !== messageId || $assistantSpeechPlayer.status !== 'playing') return null;
    return $assistantSpeechPlayer.regions.find((region) => region.active)?.sequence ?? null;
  });
  // Live call replies dim word by word instead of per block (see voiceCallSpokenProgress).
  // Without an active call the progress is null; a message lacking messageId
  // must not match that null progress and read `.words` from it.
  let spokenWords = $derived.by(() => {
    const progress = $voiceCallSpokenProgress;
    return role === 'assistant' && progress !== null && progress.messageId === messageId ? progress.words : null;
  });
  let blockSpeechSegment = $derived(spokenWords === null ? activeSpeechSegment : null);
  
  // State for thinking section expansion
  // Keep source identity intact when props contain a plain saved document.
  let recoveredImageSource = $state.raw<unknown>(null);
  let recoveredImageDocument = $state<AssistantDocument | null>(null);
  // Late half of the answer-body rule (bodyEmbedPolicy.ts): re-applied when
  // the ref index learns a type or an invocation's result children were read.
  let bodySkillChildren = $state.raw<BodySkillChildren>({});
  function bodyPolicyContext(chatId: string) {
    const known = bodyEmbedSyncChildLookup(chatId);
    const read = bodySkillChildren;
    return { resolve: bodyEmbedRefResolver(chatId), childIds: (id: string) => known(id) ?? read[id] ?? null };
  }
  const assistantBodyContent = $derived.by(() => {
    const source = recoveredImageSource === content ? recoveredImageDocument ?? content : content;
    if (role !== 'assistant') return source;
    void $embedRefIndexVersion;
    return enforceBodyEmbedPolicy(source, bodyPolicyContext(currentChatId));
  });
  const activityRuns = $derived(role === 'assistant' ? splitAssistantActivityRuns(assistantBodyContent) : null);

  $effect(() => {
    const chatId = currentChatId;
    void _embedUpdateTimestamp;
    if (role !== 'assistant' || !chatId) return;
    const pending = pendingBodySkillParents(assistantBodyContent, bodyPolicyContext(chatId));
    if (!pending.length) return;
    let cancelled = false;
    resolveBodySkillChildren(pending, chatId)
      .then((found) => {
        if (!cancelled && Object.keys(found).length) bodySkillChildren = { ...bodySkillChildren, ...found };
      })
      .catch((error) => console.warn('[ChatMessage] App skill results unavailable for the answer body:', error));
    return () => { cancelled = true; };
  });

  $effect(() => {
    const source = content;
    const chatId = original_message?.chat_id;
    // Discard abandoned reads when the account, Team, message, or source changes.
    void $userProfile.user_id;
    void $activeTeamId;
    void _embedUpdateTimestamp;
    recoveredImageSource = null;
    recoveredImageDocument = null;
    if (role !== 'assistant' || responseActive || !chatId || !lostImageParents(source).length) return;
    let cancelled = false;
    async function recover() {
      const { resolveEmbed, decodeToonContent } = await import('../services/embedResolver');
      if (cancelled) return;
      const recovered = await recoverGeneratedImages(source as AssistantDocument, async (id) => {
        if (cancelled) return null;
        const parent = await resolveEmbed(id, { chatId });
        return parent ? decodeToonContent(parent.content) : null;
      });
      if (!cancelled) {
        recoveredImageSource = source;
        recoveredImageDocument = recovered;
      }
    }
    void recover().catch((error) => console.warn('[ChatMessage] Generated image recovery unavailable:', error));
    return () => { cancelled = true; };
  });
  const hasSkillActivity = $derived(activityRuns?.some((run) => run.kind === 'skills') ?? false);
  const firstSkillActivityId = $derived(activityRuns?.find((run) => run.kind === 'skills')?.id);
  const legacySubChatActivityId = $derived(activityRuns?.find((run) => assistantActivityItems(run.document).some((item) => item.type === 'focus-mode-activation'))?.id ?? firstSkillActivityId);
  let subChatsOfThisMessage = $state<SubChatPreview[]>([]);
  const legacySubChatsActive = $derived(subChatsOfThisMessage.some((chat) => ['thinking', 'waiting', 'queued'].includes(getSubChatCardStatus(chat).state)));
  const responseActive = $derived(role === 'assistant' && (assistantTurnActive ?? (status === 'processing' || status === 'streaming')));
  // A failed skill shows on its own card; the message banner is only for a finished turn without an answer.
  const showEmbedErrorBanner = $derived(shouldShowEmbedErrorBanner({
    role, hasEmbedErrors, responseActive, status,
    content: typeof original_message?.content === 'string' ? original_message.content : content,
  }));
  // Typed call text is shown as Sending only until the live model accepts it.
  // Spoken transcript rows carry the same local outbox, without typed_pending.
  const callMessageOrigin = $derived((original_message as (Partial<Message> & {
    call_persistence_v1?: { call_id?: string; typed_pending?: boolean };
  }) | null)?.call_persistence_v1);
  const isVoiceCallTranscript = $derived(!!callMessageOrigin?.call_id && callMessageOrigin.typed_pending !== true);
  const responseStatus = $derived.by(() => {
    const lastRun = activityRuns?.[activityRuns.length - 1];
    if (lastRun?.kind === 'skills') {
      return $text(classifyAssistantSkillPhase(lastRun.skillIds) === 'working'
        ? 'chat.response_activity.working' : 'chat.response_activity.researching');
    }
    return $text(status === 'processing' || isThinkingStreaming
      ? 'chat.thinking.header_streaming' : 'chat.response_activity.working');
  });
  const regionFlag = $derived(((): string => {
    switch (server_region) {
      case 'EU': return '🇪🇺';
      case 'US': return '🇺🇸';
      case 'APAC': return '🌏';
      case 'global': return '🌐';
      case 'Local': return '🏠';
      default: return '';
    }
  })());

  function formatCredits(credits: number): string {
    return credits.toLocaleString('de-DE');
  }

  let exampleResponseCredits = $derived(
    typeof original_message?.example_response_credits === 'number' && Number.isFinite(original_message.example_response_credits)
      ? original_message.example_response_credits
      : null,
  );

  // --- Sub-chats tracking for assistant message turn ---

  type SubChatPreview = Chat & {
    previewSummary?: string | null;
    previewCategory?: string | null;
    previewIcon?: string | null;
  };

  type SubChatConfirmationRequest = {
    chat_id: string;
    task_id: string;
    message_id: string;
    sub_chats: Array<{
      id: string;
      user_message_id: string;
      prompt: string;
      wait_for_completion?: boolean;
    }>;
    max_auto_sub_chats?: number;
    max_direct_sub_chats?: number;
    existing_sub_chats?: number;
    remaining_sub_chats?: number;
    execution_mode?: 'parallel' | 'sequential';
    context_policy?: 'none' | 'previous_summary' | 'cumulative_summaries';
  };

  type SubChatProgress = {
    chat_id: string;
    task_id?: string;
    message_id?: string;
    execution_mode?: 'parallel' | 'sequential';
    status?: 'running' | 'stopping' | 'stopped' | 'completed';
    total?: number;
    completed?: number;
    active_sub_chat_id?: string | null;
  };

  type SubChatCardStatus = {
    label: string;
    testId: string;
    state: 'completed' | 'thinking' | 'waiting' | 'stopped' | 'attention' | 'queued';
  };

  let subChatConfirmationRequest = $state<SubChatConfirmationRequest | null>(null);
  let subChatConfirmationSubmitting = $state(false);
  let subChatProgress = $state<SubChatProgress | null>(null);
  let subChatStopSubmitting = $state(false);
  let subChatContextMenuChat = $state<SubChatPreview | null>(null);
  let subChatContextMenuX = $state(0);
  let subChatContextMenuY = $state(0);
  let subChatContextMenuVisible = $state(false);
  let subChatDownloading = $state(false);
  const SUB_CHAT_STATUS_MATE_NAME_MAX_LENGTH = 22;

  function getSubChatPreviewStyle(category?: string | null): string {
    const colors = getCategoryGradientColors(category || 'general_knowledge') ?? {
      start: '#4867cd',
      end: '#a0beff',
    };

    return [
      `background: linear-gradient(135deg, ${colors.start}, ${colors.end})`,
      `--orb-color-a: ${colors.start}`,
      `--orb-color-b: ${colors.end}`,
    ].join('; ');
  }

  function subChatStatusMateName(subChat: SubChatPreview): string {
    const rawName = (subChat.title || 'Mate').trim();
    if (rawName.length <= SUB_CHAT_STATUS_MATE_NAME_MAX_LENGTH) return rawName;
    return `${rawName.slice(0, SUB_CHAT_STATUS_MATE_NAME_MAX_LENGTH).trimEnd()}...`;
  }

  function getSubChatCardStatus(subChat: SubChatPreview): SubChatCardStatus {
    const progressStatus = subChatProgress?.status || '';
    if (subChat.previewSummary || subChat.updated_at > subChat.created_at || progressStatus === 'completed') {
      return { label: 'Completed', testId: 'sub-chat-status-completed', state: 'completed' };
    }
    if (progressStatus === 'stopped') {
      return { label: 'Stopped', testId: 'sub-chat-status-stopped', state: 'stopped' };
    }
    if (status === 'failed') {
      return { label: 'Needs attention', testId: 'sub-chat-status-attention', state: 'attention' };
    }
    if (subChatProgress?.active_sub_chat_id === subChat.chat_id) {
      return { label: `${subChatStatusMateName(subChat)} is thinking...`, testId: 'sub-chat-status-thinking', state: 'thinking' };
    }
    if (subChatProgress?.execution_mode === 'sequential') {
      return { label: 'Waiting its turn', testId: 'sub-chat-status-waiting', state: 'waiting' };
    }
    if (status === 'streaming' || status === 'processing' || progressStatus === 'running' || progressStatus === 'stopping') {
      return { label: `${subChatStatusMateName(subChat)} is thinking...`, testId: 'sub-chat-status-thinking', state: 'thinking' };
    }
    return { label: 'Queued', testId: 'sub-chat-status-queued', state: 'queued' };
  }

  const SUB_CHAT_BATCH_PROTOCOL_PATTERN = /"type"\s*:\s*"sub[-_]chat[-_]batch"/;

  function containsSubChatBatch(value: unknown): boolean {
    if (typeof value === 'string') return SUB_CHAT_BATCH_PROTOCOL_PATTERN.test(value);
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(containsSubChatBatch);

    const node = value as {
      type?: unknown;
      contentRef?: unknown;
      attrs?: unknown;
      content?: unknown;
      groupedItems?: unknown;
    };
    const type = typeof node.type === 'string' ? node.type.replace(/_/g, '-') : '';
    if (type === 'sub-chat-batch') return true;
    if (typeof node.contentRef === 'string' && node.contentRef.startsWith('sub-chat-batch:')) return true;

    return (
      containsSubChatBatch(node.attrs) ||
      containsSubChatBatch(node.content) ||
      containsSubChatBatch(node.groupedItems)
    );
  }

  async function chatHasInlineSubChatBatch(chatId: string): Promise<boolean> {
    const messages = await chatDB.getMessagesForChat(chatId);
    return messages.some((message) => message.role === 'assistant' && containsSubChatBatch(message.content));
  }

  async function loadSubChats() {
    if (role !== 'assistant' || !currentChatId) return;
    if (hasInlineSubChatBatch || await chatHasInlineSubChatBatch(currentChatId)) {
      subChatsOfThisMessage = [];
      return;
    }
    try {
      subChatsOfThisMessage = await loadSubChatPreviews(currentChatId, {
        messageCreatedAt: original_message?.created_at || 0,
      });
    } catch (e) {
      console.error('Error loading sub-chats for message:', e);
    }
  }

  function isForThisAssistantMessage(detail: { chat_id?: string; message_id?: string; task_id?: string }): boolean {
    const thisMessageId = messageId || original_message?.message_id;
    return role === 'assistant' && detail.chat_id === currentChatId && (detail.message_id === thisMessageId || detail.task_id === thisMessageId);
  }

  async function sendSubChatConfirmation(action: 'approve' | 'cancel', approveCount?: number) {
    if (!subChatConfirmationRequest) return;
    subChatConfirmationSubmitting = true;
    try {
      await chatSyncService.sendSubChatConfirmation(
        subChatConfirmationRequest.chat_id,
        subChatConfirmationRequest.task_id,
        action,
        approveCount,
      );
      if (action === 'cancel') {
        subChatConfirmationRequest = null;
      }
    } catch (error) {
      console.error('[ChatMessage] Failed to send sub-chat confirmation:', error);
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.error($text('chat.sub_chats.confirmation_failed'));
    } finally {
      subChatConfirmationSubmitting = false;
    }
  }

  async function stopSequentialSubChats() {
    if (!currentChatId || !subChatProgress) return;
    subChatStopSubmitting = true;
    try {
      await chatSyncService.sendSubChatStop(currentChatId, subChatProgress.task_id || subChatProgress.message_id);
      subChatProgress = { ...subChatProgress, status: 'stopping' };
    } catch (error) {
      console.error('[ChatMessage] Failed to stop sub-chat queue:', error);
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.error($text('chat.sub_chats.confirmation_failed'));
    } finally {
      subChatStopSubmitting = false;
    }
  }

  function handleSubChatContextMenu(event: MouseEvent, subChat: SubChatPreview) {
    event.preventDefault();
    event.stopPropagation();
    subChatContextMenuChat = subChat;
    subChatContextMenuX = event.clientX;
    subChatContextMenuY = event.clientY;
    subChatContextMenuVisible = true;
  }

  async function handleSubChatMenuAction(event: CustomEvent<string>) {
    const action = event.detail;
    const subChat = subChatContextMenuChat;
    if (action === 'close') {
      subChatContextMenuVisible = false;
      return;
    }
    if (!subChat) return;

    try {
      if (action === 'download' || action === 'copy') {
        const messages = await chatDB.getMessagesForChat(subChat.chat_id);
        if (action === 'download') {
          subChatDownloading = true;
          await downloadChatAsZip(subChat, messages);
        } else {
          await copyChatToClipboard(subChat, messages);
          const { notificationStore } = await import('../stores/notificationStore');
          notificationStore.success('Chat copied to clipboard');
        }
      } else if (action === 'delete') {
        await chatDB.deleteChat(subChat.chat_id);
        chatSyncService.dispatchEvent(new CustomEvent('chatDeleted', { detail: { chat_id: subChat.chat_id } }));
        await chatSyncService.sendDeleteChat(subChat.chat_id);
      } else if (action === 'share') {
        const { activeChatStore } = await import('../stores/activeChatStore');
        activeChatStore.setActiveChat(subChat.chat_id);
        settingsDeepLink.set('shared/share');
        panelState.openSettings();
      }
    } catch (error) {
      console.error('[ChatMessage] Sub-chat context menu action failed:', action, error);
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.error('Failed to perform action');
    } finally {
      subChatDownloading = false;
      subChatContextMenuVisible = false;
    }
  }

  onMount(() => {
    loadSubChats();
    const handleListChange = (event: Event) => {
      const changedChatId = (event as CustomEvent<{ chat_id?: string }>).detail?.chat_id;
      if (changedChatId && changedChatId !== currentChatId) return;
      if (currentChatId) clearSubChatsForParentCache(currentChatId);
      loadSubChats();
    };
    const handleConfirmationRequired = (event: Event) => {
      const detail = (event as CustomEvent<SubChatConfirmationRequest>).detail;
      if (!isForThisAssistantMessage(detail)) return;
      subChatConfirmationRequest = detail;
    };
    const handleConfirmationResolved = (event: Event) => {
      const detail = (event as CustomEvent<{ chat_id?: string; task_id?: string; status?: string; message?: string }>).detail;
      if (!isForThisAssistantMessage(detail)) return;
      subChatConfirmationRequest = null;
      if (detail.status === 'limit_exceeded' && detail.message) {
        import('../stores/notificationStore').then(({ notificationStore }) => {
          notificationStore.error(detail.message || $text('chat.sub_chats.limit_exceeded'));
        });
      }
    };
    const handleSubChatProgress = (event: Event) => {
      const detail = (event as CustomEvent<SubChatProgress>).detail;
      if (!isForThisAssistantMessage(detail)) return;
      subChatProgress = detail;
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(LOCAL_CHAT_LIST_CHANGED_EVENT, handleListChange);
      window.addEventListener('subChatConfirmationRequired', handleConfirmationRequired);
      window.addEventListener('subChatConfirmationResolved', handleConfirmationResolved);
      window.addEventListener('subChatProgress', handleSubChatProgress);
      return () => {
        window.removeEventListener(LOCAL_CHAT_LIST_CHANGED_EVENT, handleListChange);
        window.removeEventListener('subChatConfirmationRequired', handleConfirmationRequired);
        window.removeEventListener('subChatConfirmationResolved', handleConfirmationResolved);
        window.removeEventListener('subChatProgress', handleSubChatProgress);
      };
    }
  });

  // ─── Highlights ────────────────────────────────────────────────────────────
  // Reactive list of highlights for THIS message, from the shared store.
  let highlightsStore = $derived(
    messageId && original_message?.chat_id
      ? selectHighlightsForMessage(original_message.chat_id, messageId)
      : null,
  );
  let messageHighlights = $state<MessageHighlight[]>([]);
  $effect(() => {
    if (!highlightsStore) { messageHighlights = []; return; }
    const unsub = highlightsStore.subscribe((v) => { messageHighlights = v; });
    return unsub;
  });

  /** Bump to force MessageHighlightOverlay to recompute rects (after TipTap
   *  content lands, window resize, etc.). */
  let highlightRecomputeKey = $state(0);

  /** Popover state — open when user clicks an existing highlight or uses
   *  "Highlight & comment". */
  let activeHighlightId = $state<string | null>(null);
  let activeHighlightRect = $state<DOMRect | null>(null);
  let popoverInEditMode = $state(false);
  /** Text-quote anchor captured when the user opens the context menu. Read
   *  by handleHighlightAction / handleHighlightAndCommentAction because the
   *  live DOM selection may be cleared by the menu's focus change. */
  let cachedSelectionAnchor = $state<HighlightAnchor | null>(null);

  // `canAnnotate` is wired from the parent (ChatHistory) based on the chat's
  // is_shared_by_others flag. Mirrors the backend's owner-only enforcement
  // in message_highlight_handlers._verify_chat_accessible.
  let isSharedReadOnly = $derived(!(canAnnotate ?? true));

  /** The highlight the popover is bound to (or null). */
  let activeHighlight = $derived(
    activeHighlightId
      ? messageHighlights.find((h) => h.id === activeHighlightId) ?? null
      : null,
  );

  function makeUuid(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
      return crypto.randomUUID();
    }
    // RFC4122 v4 fallback (rare)
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  /** True when there's a non-empty user selection inside this message. */
  function hasValidSelectionInMessage(): boolean {
    if (!messageBodyElement) return false;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    return messageBodyElement.contains(range.commonAncestorContainer);
  }

  /** Capture a text-quote anchor from the current live selection. Returns
   *  null when the selection is empty, collapsed, or outside this message. */
  function captureAnchorNow(): HighlightAnchor | null {
    if (!messageBodyElement) return null;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    return captureHighlightAnchor(messageBodyElement, range);
  }

  async function createHighlightFromAnchor(anchor: HighlightAnchor, openPopover: boolean) {
    if (!messageId || !original_message?.chat_id) return;
    const chatId = original_message.chat_id;
    const now = Math.floor(Date.now() / 1000);
    const uid = $userProfile.user_id ?? '';
    const displayName = $userProfile.username || undefined;
    const highlight: MessageHighlight = {
      id: makeUuid(),
      kind: 'text',
      chat_id: chatId,
      message_id: messageId,
      anchor,
      author_user_id: uid,
      author_display_name: displayName,
      created_at: now,
    };
    try {
      await sendAddMessageHighlightImpl(highlight);
      window.getSelection()?.removeAllRanges();
      cachedSelectionAnchor = null;
      committedToolbarAnchor = null;
      if (openPopover) {
        setTimeout(() => {
          activeHighlightId = highlight.id;
          popoverInEditMode = true;
          activeHighlightRect = overlayRef?.getHighlightRect(highlight.id) ?? null;
        }, 30);
      }
      highlightRecomputeKey += 1;
    } catch (err) {
      console.error('[ChatMessage] Failed to add highlight', err);
    }
  }

  /** Context-menu handlers: use whatever anchor was cached when the menu was
   *  opened (focus may have since cleared the selection). */
  function handleHighlightAction() {
    const anchor = cachedSelectionAnchor ?? captureAnchorNow();
    if (anchor) void createHighlightFromAnchor(anchor, false);
  }
  function handleHighlightAndCommentAction() {
    const anchor = cachedSelectionAnchor ?? captureAnchorNow();
    if (anchor) void createHighlightFromAnchor(anchor, true);
  }

  /** Open popover on click of an existing highlight. */
  function handleHighlightBoxClick(id: string, rect: DOMRect) {
    activeHighlightId = id;
    activeHighlightRect = rect;
    popoverInEditMode = false;
  }

  async function handlePopoverSave(newComment: string | undefined) {
    if (!activeHighlight) return;
    const updated: MessageHighlight = { ...activeHighlight, comment: newComment };
    try {
      await sendUpdateMessageHighlightImpl(updated);
    } catch (err) {
      console.error('[ChatMessage] Failed to update highlight', err);
    }
  }

  async function handlePopoverDelete() {
    if (!activeHighlight) return;
    try {
      await sendRemoveMessageHighlightImpl(
        activeHighlight.chat_id,
        activeHighlight.message_id,
        activeHighlight.id,
      );
    } finally {
      activeHighlightId = null;
      activeHighlightRect = null;
    }
  }

  function handlePopoverClose() {
    activeHighlightId = null;
    activeHighlightRect = null;
    popoverInEditMode = false;
  }

  /** Reference to the overlay so we can ask it for a highlight's DOMRect. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let overlayRef = $state<any>(null);

  // ─── Selection toolbar (touch-first entry point for Highlight) ───────────
  // iOS/iPadOS suppresses `contextmenu` on long-press and shows the native
  // OS menu instead — so on touch devices the MessageContextMenu path is
  // unreachable. We listen to the cross-platform `selectionchange` event and
  // surface a small floating toolbar (Highlight / Highlight & comment) just
  // above the current selection whenever it lives inside this message. The
  // toolbar also shows on desktop as a convenience — both entry points coexist.
  //
  // The toolbar is a "committed affordance" — the range it anchors to is
  // snapshotted on the LEADING edge (first selectionchange with a valid
  // range) and ALSO refreshed whenever the user drags the selection handle
  // to a new position. Crucially, when the user then taps a toolbar button
  // we commit the last-known non-collapsed range — iOS can otherwise fire
  // spurious selectionchange events during the tap that shrink/move the
  // selection and would cause us to highlight the wrong text.
  let selectionToolbarRect = $state<DOMRect | null>(null);
  let selectionToolbarVisible = $state(false);
  /** Text-quote anchor committed for the current toolbar instance. Updated
   *  via the debounced handler below so spurious iOS selectionchange events
   *  during a toolbar tap can be cancelled before they overwrite. */
  let committedToolbarAnchor = $state<HighlightAnchor | null>(null);
  /** Pending debounce timer for committedToolbarAnchor updates. */
  let _toolbarCommitTimer: ReturnType<typeof setTimeout> | null = null;
  /** Pending debounce timer for hiding the toolbar on collapsed selection. */
  let _toolbarHideTimer: ReturnType<typeof setTimeout> | null = null;
  /** Commit window — selectionchange events batch within this window.
   *  80ms is short enough to feel instantaneous while being wide enough
   *  to swallow the stray event iOS fires when the user lifts their finger
   *  from a selection handle and during a tap on the toolbar button. */
  const TOOLBAR_COMMIT_DEBOUNCE_MS = 80;

  function updateSelectionToolbarFromSelection() {
    if (!messageBodyElement || !messageId) {
      selectionToolbarVisible = false;
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      // On mobile/touch contexts a stray collapsed selectionchange can fire
      // immediately after a valid programmatic selection (selection-handle
      // init). Defer the hide so a re-selection in the same tick cancels it.
      if (selectionToolbarVisible) {
        if (_toolbarHideTimer === null) {
          _toolbarHideTimer = setTimeout(() => {
            // Re-check the actual selection state — the selection may still be
            // valid even after a spurious collapsed event (common on iOS/touch
            // where selection-handle init fires a stray selectionchange).
            const recheck = window.getSelection();
            if (!recheck || recheck.rangeCount === 0 || recheck.isCollapsed) {
              selectionToolbarVisible = false;
            }
            _toolbarHideTimer = null;
          }, TOOLBAR_COMMIT_DEBOUNCE_MS);
        }
      } else {
        selectionToolbarVisible = false;
      }
      return;
    }
    // Clear any pending hide timer — the user made a valid selection.
    if (_toolbarHideTimer !== null) {
      clearTimeout(_toolbarHideTimer);
      _toolbarHideTimer = null;
    }
    const range = sel.getRangeAt(0);
    // A clicked embed card is a node selection, not selected text.
    if (!messageBodyElement.contains(range.commonAncestorContainer) || isNodeSelectionRange(range)) {
      selectionToolbarVisible = false;
      return;
    }
    const anchor = captureHighlightAnchor(messageBodyElement, range);
    if (!anchor) {
      selectionToolbarVisible = false;
      return;
    }
    // Anchor the toolbar to the FIRST line of the selection, not the full
    // bounding rect. Inline embeds render as full-width block cards inside
    // the paragraph flow — a selection that starts or ends adjacent to one
    // produces a getBoundingClientRect() whose `top` sits above the embed
    // card, far from the user's pointer. Using the first client rect keeps
    // the toolbar pinned to the visible first line of the selection.
    const rects = range.getClientRects();
    const rect = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      selectionToolbarVisible = false;
      return;
    }
    selectionToolbarRect = rect;
    selectionToolbarVisible = true;
    if (_toolbarCommitTimer !== null) clearTimeout(_toolbarCommitTimer);
    _toolbarCommitTimer = setTimeout(() => {
      committedToolbarAnchor = anchor;
      cachedSelectionAnchor = anchor;
      _toolbarCommitTimer = null;
    }, TOOLBAR_COMMIT_DEBOUNCE_MS);
  }

  $effect(() => {
    if (typeof document === 'undefined') return;
    const onSelChange = () => updateSelectionToolbarFromSelection();
    document.addEventListener('selectionchange', onSelChange);
    return () => document.removeEventListener('selectionchange', onSelChange);
  });

  /**
   * Tap-handler for the floating toolbar buttons. Called on touchstart/
   * mousedown — i.e. the instant the user's finger or mouse lands on the
   * button, BEFORE iOS has any chance to fire a spurious selectionchange
   * or collapse the selection.
   *
   * Resolution order for the anchor (first non-null wins):
   *   1. The live DOM selection, captured SYNCHRONOUSLY right now. This is
   *      the most reliable snapshot — the selection is guaranteed alive at
   *      this exact instant.
   *   2. committedToolbarAnchor — the debounced anchor from the last stable
   *      selectionchange. Used if the live selection has already collapsed
   *      (can happen on some Android browsers between mousedown and the
   *      handler running).
   *   3. cachedSelectionAnchor — the older context-menu path's cache.
   */
  function commitToolbarAction(openPopover: boolean) {
    // Cancel any pending debounced commit so it doesn't land stale.
    if (_toolbarCommitTimer !== null) {
      clearTimeout(_toolbarCommitTimer);
      _toolbarCommitTimer = null;
    }
    const liveAnchor = captureAnchorNow();
    const anchor =
      liveAnchor ?? committedToolbarAnchor ?? cachedSelectionAnchor;
    selectionToolbarVisible = false;
    committedToolbarAnchor = null;
    if (!anchor) return;
    void createHighlightFromAnchor(anchor, openPopover);
  }

  function handleToolbarHighlight() {
    commitToolbarAction(false);
  }
  function handleToolbarHighlightAndComment() {
    commitToolbarAction(true);
  }

  async function handleExplainInNewChatFromSelection() {
    if (_toolbarCommitTimer !== null) {
      clearTimeout(_toolbarCommitTimer);
      _toolbarCommitTimer = null;
    }

    const liveAnchor = captureAnchorNow();
    const anchor = liveAnchor ?? committedToolbarAnchor ?? cachedSelectionAnchor;
    selectionToolbarVisible = false;
    committedToolbarAnchor = null;
    cachedSelectionAnchor = null;
    window.getSelection()?.removeAllRanges();

    if (!anchor?.exact || role !== 'assistant' || !messageId || !currentChatId || isForkDisabled || isSharedReadOnly) {
      return;
    }

    try {
      const { startExplainInNewChat } = await import('../services/forkChatService');
      await startExplainInNewChat({
        sourceChatId: currentChatId,
        upToMessageId: messageId,
        selectedText: anchor.exact,
      });
    } catch (error) {
      console.error('[ChatMessage] Failed to start explain-in-new-chat flow:', error);
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.error($text('chats.explain_in_new_chat.failed'));
    }
  }
  // ─── End highlights ────────────────────────────────────────────────────────
  
  /**
   * Get display name for an app settings/memories category.
   * Returns a readable name formatted from the category's itemType (typed app memories no longer exist).
   */
  // Included personal memories are synced by id only; their title and app come from the
  // memory documents on this device (as in the permission dialog).
  const includedMemoryIds = $derived(role === 'user' && appSettingsMemoriesResponse?.action === 'included'
    ? (appSettingsMemoriesResponse.categories ?? []).filter((cat) => cat.appId === MEMORY_RESPONSE_APP_ID).map((cat) => cat.itemType)
    : []);
  // A string, so a re-parsed response with the same ids (every streamed update of a spoken
  // reply) neither reruns the effect nor drops titles already shown.
  const includedMemoryKey = $derived(includedMemoryIds.join('\n'));
  let includedMemories = $state<IncludedMemoryBadge[]>([]);
  $effect(() => {
    const ids = includedMemoryKey ? includedMemoryKey.split('\n') : [];
    const chatId = currentChatId;
    if (ids.length === 0) { includedMemories = []; return; }
    const isKnownApp = (appId: string) => !!appSkillsStore.getState().apps[appId];
    // Shown once the local documents are read, so a pill never flashes the generic label before
    // its title; ids already shown keep their pill meanwhile. Unreadable documents: untitled pills.
    const known = new Map(untrack(() => includedMemories).map((memory) => [memory.id, memory]));
    includedMemories = ids.flatMap((id) => known.get(id) ?? []);
    let cancelled = false;
    loadLocalMemoryDocuments(chatId || undefined)
      .then((documents) => { if (!cancelled) includedMemories = resolveIncludedMemories(ids, documents, isKnownApp); })
      .catch((error: unknown) => {
        console.warn('[ChatMessage] Included memory titles unavailable', error);
        if (!cancelled) includedMemories = resolveIncludedMemories(ids, [], isKnownApp);
      });
    return () => { cancelled = true; };
  });

  function openIncludedMemory(memory: IncludedMemoryBadge): void {
    settingsDeepLink.set(`settings_memories/${encodeURIComponent(memory.id)}`);
    panelState.openSettings();
  }

  function getCategoryDisplayName(cat: AppSettingsMemoriesResponseCategory): string {
    // Fallback: format itemType as readable string (e.g., "preferred_technologies" -> "Preferred Technologies")
    return cat.itemType.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  }

  // State for truncated message handling
  let showFullMessage = $state(false);
  let fullContent = $state(null);
  let isLoadingFullContent = $state(false);

  // Determine if we should use mobile-stacked layout based on container width
  // Breakpoint is 500px to match the original media query
  let shouldStackMobile = $derived(containerWidth > 0 && containerWidth <= 500);

  // Effective role: forces assistant messages with 'waiting_for_user' status to render
  // as system notices. This handles messages persisted in the DB before the role fix was
  // deployed (they have role='assistant' + status='waiting_for_user' + category set).
  // Normal assistant messages never have 'waiting_for_user' status, so this is safe.
  let effectiveRole = $derived(
    role === 'assistant' && status === 'waiting_for_user' ? 'system' as const : role
  );

  // Check if original_message content contains special placeholders (used in demo chats)
  // When present, we use DemoMessageContent for special placeholder handling
  // We check original_message.content because at this point `content` is already TipTap JSON
  // NOTE: Uses [[...]] instead of {...} to avoid ICU MessageFormat variable interpolation in svelte-i18n
  const DEMO_PLACEHOLDERS = [
    '[[example_chats_group]]',
    '[[dev_example_chats_group]]',
    '[[app_store_group]]',
    '[[skills_group]]',
    '[[focus_modes_group]]',
    '[[dev_app_store_group]]',
    '[[dev_skills_group]]',
    '[[dev_focus_modes_group]]',
    '[[for_developers_embed]]',
  ];
  let hasExampleChatsPlaceholder = $derived((() => {
    const originalContent = original_message?.content;
    if (typeof originalContent === 'string') {
      return DEMO_PLACEHOLDERS.some(p => originalContent.includes(p));
    }
    return false;
  })());
  
  // Get the original markdown content (for DemoMessageContent which needs the raw markdown)
  let originalMarkdownContent = $derived(
    typeof original_message?.content === 'string' ? original_message.content : ''
  );
  let workflowRun = $derived(role === 'assistant'
    ? workflowRunProvenance(originalMarkdownContent || (typeof content === 'string' ? content : ''))
    : null);
  function openWorkflowRun() {
    if (!workflowRun) return;
    dispatchEmbedFullscreen({
      embedId: workflowRun.runId,
      embedType: 'workflow-run',
      decodedContent: { workflow_id: workflowRun.workflowId, run_id: workflowRun.runId },
      hasChatContext: true,
    });
  }

  // Raw content displayed in debug mode — shows the original stored text (JSON/markdown)
  // without any rendering, so embed placeholders and raw structure are visible.
  let debugRawContent = $derived(
    typeof original_message?.content === 'string'
      ? original_message.content
      : (content !== null && content !== undefined ? JSON.stringify(content, null, 2) : '')
  );
  
  // Get the chat ID from the original message (needed for ExampleChatsGroup exclusion)
  let currentChatId = $derived(original_message?.chat_id || '');
  let hasInlineSubChatBatch = $derived.by(() => {
    return [original_message?.content, content, fullContent].some(containsSubChatBatch);
  });
  let isInteractiveResponseMessage = $derived.by(() => {
    const rawContent = typeof original_message?.content === 'string'
      ? original_message.content
      : (typeof content === 'string' ? content : '');
    return role === 'user' && rawContent.includes('```interactive_response');
  });

  /**
   * Whether the fork action is disabled for this message.
   * Fork is disabled for incognito chats and when no messageId is available.
   * We check original_message.is_incognito (if available) as a fast path.
   * The authoritative check is done in the service layer.
   */
  let isForkDisabled = $derived(
    !messageId ||
    !original_message?.chat_id ||
    !!original_message?.is_incognito
  );

  // If appCards is provided, add it to messageParts using $effect (Svelte 5 runes mode)
  $effect(() => {
    if (appCards && (!messageParts || messageParts.length === 0)) {
      messageParts = [
        { type: 'text', content: '' },
        { type: 'app-cards', content: appCards }
      ];
    }
  });

  // Determine display name for assistant messages using $derived (Svelte 5 runes mode)
  // Compression summary expand/collapse state
  let compressionExpanded = $state(false);

  // Whether this is a compression summary system message
  let isCompressionSummary = $derived(
    category === 'compression_summary' || original_message?.category === 'compression_summary'
  );

  // Get the plaintext content for compression summary display
  let compressionSummaryText = $derived.by(() => {
    if (!isCompressionSummary) return '';
    if (typeof original_message?.content === 'string') return original_message.content;
    if (typeof content === 'string') return content;
    return '';
  });

  // Show first 3 lines of compression summary by default, full text when expanded
  let compressionPreviewLines = $derived.by(() => {
    if (!compressionSummaryText) return '';
    const lines = compressionSummaryText.split('\n');
    if (lines.length <= 4 || compressionExpanded) return compressionSummaryText;
    return lines.slice(0, 4).join('\n') + '...';
  });

  function normalizeCompressionSummaryEmbedRefs(summary: string): string {
    return summary
      .replace(/`embed_ref:\s*([^`\s)]+)`/g, (_match, embedRef: string) => `[${embedRef}](embed:${embedRef})`)
      .replace(/\(embed_ref:\s*([A-Za-z0-9._-]+)\)/g, (_match, embedRef: string) => `([${embedRef}](embed:${embedRef}))`);
  }

  let compressionPreviewMarkdown = $derived(
    normalizeCompressionSummaryEmbedRefs(compressionPreviewLines)
  );

  let compressionNeedsExpand = $derived.by(() => {
    if (!compressionSummaryText) return false;
    return compressionSummaryText.split('\n').length > 4;
  });

  function parseConnectedAccountReceipt(contentValue: unknown): ConnectedAccountActionReceiptContent | null {
    if (typeof contentValue !== 'string' || !contentValue.trimStart().startsWith('{')) return null;
    try {
      const parsed = JSON.parse(contentValue);
      return parsed?.type === 'connected_account_action_receipt'
        ? parsed as ConnectedAccountActionReceiptContent
        : null;
    } catch {
      return null;
    }
  }

  function connectedAccountActionLabel(action: string | undefined): string {
    if (action === 'read') return $text('chat.connected_account_receipts.action_read');
    if (action === 'write') return $text('chat.connected_account_receipts.action_write');
    if (action === 'update') return $text('chat.connected_account_receipts.action_update');
    if (action === 'delete') return $text('chat.connected_account_receipts.action_delete');
    if (action === 'undo') return $text('chat.connected_account_receipts.action_undo');
    return action || $text('chat.connected_account_receipts.action_unknown');
  }

  function connectedAccountReceiptText(receipt: ConnectedAccountActionReceiptContent): string {
    const action = connectedAccountActionLabel(receipt.receipt?.action);
    if (receipt.receipt?.decision === 'undo_success') {
      return $text('chat.connected_account_receipts.undone');
    }
    if (receipt.receipt?.decision === 'explicit_rejection') {
      return $text('chat.connected_account_receipts.rejected', { values: { action } });
    }
    if (receipt.receipt?.decision === 'user_cancelled') {
      return $text('chat.connected_account_receipts.cancelled', { values: { action } });
    }
    if (receipt.receipt?.decision === 'pending_cancel_window') {
      return $text('chat.connected_account_receipts.pending_cancel', { values: { action } });
    }
    if (receipt.receipt?.decision === 'undo_failed' || receipt.receipt?.decision === 'technical_block' || receipt.receipt?.decision === 'failed') {
      return $text('chat.connected_account_receipts.failed', { values: { action } });
    }
    const base = $text('chat.connected_account_receipts.completed', { values: { action } });
    return receipt.receipt?.undo_available
      ? `${base} ${$text('chat.connected_account_receipts.undo_available')}`
      : base;
  }

  function systemRawContent(): string {
    return typeof content === 'string'
      ? content
      : (typeof original_message?.content === 'string' ? original_message.content : '');
  }

  function isAnonymousFeatureNotice(rawContent: string): boolean {
    if (!rawContent.startsWith('{')) return false;
    try {
      const parsed = JSON.parse(rawContent);
      return parsed?.type === 'anonymous_feature_notice';
    } catch {
      return false;
    }
  }

  function openAnonymousSignup(event: MouseEvent): void {
    event.preventDefault();
    openGuestAccountEntry();
  }

  let anonymousFeatureNotice = $derived(role === 'system' && isAnonymousFeatureNotice(systemRawContent()));

  let connectedAccountReceipt = $derived.by(() => parseConnectedAccountReceipt(systemRawContent()));
  let connectedAccountUndoLoading = $state(false);
  let connectedAccountUndoError = $state('');
  let connectedAccountCancelLoading = $state(false);
  let connectedAccountCancelError = $state('');
  let canCancelConnectedAccountReceipt = $derived(
    !!connectedAccountReceipt?.action_id &&
    connectedAccountReceipt.receipt?.decision === 'pending_cancel_window' &&
    typeof connectedAccountReceipt.receipt?.cancel_expires_at === 'number' &&
    connectedAccountReceipt.receipt.cancel_expires_at > Math.floor(Date.now() / 1000)
  );
  let canUndoConnectedAccountReceipt = $derived(
    !!connectedAccountReceipt?.action_id &&
    connectedAccountReceipt.receipt?.undo_available === true &&
    connectedAccountReceipt.receipt?.decision !== 'undo_success'
  );

  async function handleConnectedAccountUndo(): Promise<void> {
    const receipt = connectedAccountReceipt;
    const chatId = original_message?.chat_id;
    const sourceMessageId = receipt?.user_message_id || userMessageId || original_message?.user_message_id || messageId || original_message?.message_id;
    if (!receipt?.action_id || !chatId || !sourceMessageId || connectedAccountUndoLoading) return;

    connectedAccountUndoLoading = true;
    connectedAccountUndoError = '';
    try {
      const { undoConnectedAccountAction } = await import('../services/connectedAccountActionService');
      await undoConnectedAccountAction({
        actionId: receipt.action_id,
        chatId,
        messageId: sourceMessageId,
        undoType: receipt.receipt?.undo_type
      });
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.success($text('chat.connected_account_receipts.undo_started'));
    } catch (error) {
      console.error('[ChatMessage] Connected-account undo failed:', error);
      connectedAccountUndoError = $text('chat.connected_account_receipts.undo_failed');
    } finally {
      connectedAccountUndoLoading = false;
    }
  }

  async function handleConnectedAccountCancel(): Promise<void> {
    const receipt = connectedAccountReceipt;
    const chatId = original_message?.chat_id;
    const sourceMessageId = receipt?.user_message_id || userMessageId || original_message?.user_message_id || messageId || original_message?.message_id;
    if (!receipt?.action_id || !chatId || !sourceMessageId || connectedAccountCancelLoading) return;

    connectedAccountCancelLoading = true;
    connectedAccountCancelError = '';
    try {
      const { cancelConnectedAccountAction } = await import('../services/connectedAccountActionService');
      await cancelConnectedAccountAction({
        actionId: receipt.action_id,
        chatId,
        messageId: sourceMessageId
      });
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.success($text('chat.connected_account_receipts.cancel_started'));
    } catch (error) {
      console.error('[ChatMessage] Connected-account cancel failed:', error);
      connectedAccountCancelError = $text('chat.connected_account_receipts.cancel_failed');
    } finally {
      connectedAccountCancelLoading = false;
    }
  }

  let phaseEvent = $derived(parseFocusPhaseEvent(systemRawContent()));
  let voiceCallEvent = $derived(parseVoiceCallHistoryEvent(systemRawContent()));
  let memoryRequestTimedOut = $derived(role === 'system' && !!parseMemoryRequestTimedOutEvent(systemRawContent()));
  // Chat orchestration events are parsed by the Rust core (async); the notice renders once parsed.
  let orchestrationEvent = $state<OrchestrationEvent | null>(null);
  let orchestrationTitle = $state<string | null>(null);
  $effect(() => {
    const raw = role === 'system' ? systemRawContent() : '';
    let cancelled = false;
    if (!raw.startsWith('{') || import.meta.env.VITE_OPENMATES_RUST_CORE !== '1') { orchestrationEvent = null; return; }
    void import('../services/rustCore/crypto/orchestrationOps')
      .then(({ orchestrationParseEvent }) => orchestrationParseEvent(raw))
      .then(async (event) => {
        if (cancelled) return;
        orchestrationEvent = event;
        const title = event ? await localChatTitle(event.chat_id) : null;
        if (!cancelled) orchestrationTitle = title;
      })
      .catch(() => { if (!cancelled) orchestrationEvent = null; });
    return () => { cancelled = true; };
  });
  // User messages sent by another chat carry the sender name `chat:<creator_chat_id>`.
  let creatorSenderId = $state<string | null>(null);
  let creatorSenderTitle = $state<string | null>(null);
  $effect(() => {
    const name = role === 'user' ? sender_name : undefined;
    let cancelled = false;
    if (!name?.startsWith('chat:') || import.meta.env.VITE_OPENMATES_RUST_CORE !== '1') { creatorSenderId = null; return; }
    void import('../services/rustCore/crypto/orchestrationOps')
      .then(({ orchestrationCreatorFromSenderName }) => orchestrationCreatorFromSenderName(name))
      .then(async (creatorId) => {
        if (cancelled) return;
        creatorSenderId = creatorId;
        const title = creatorId ? await localChatTitle(creatorId) : null;
        if (!cancelled) creatorSenderTitle = title;
      })
      .catch(() => { if (!cancelled) creatorSenderId = null; });
    return () => { cancelled = true; };
  });
  let systemMessageText = $derived.by(() => {
    const rawContent = systemRawContent();
    return connectedAccountReceipt ? connectedAccountReceiptText(connectedAccountReceipt) : rawContent;
  });

  // Special handling for openmates_official category
  let displayName = $derived(role === 'user' ? '' : 
                    sender_name ? (sender_name.charAt(0).toUpperCase() + sender_name.slice(1)) : 
                    category === 'openmates_official' ? OPENMATES_DISPLAY_NAME :
                    mateDisplayName(category, $text));
  let importedProvider = $derived(role === 'assistant' ? getImportedAssistantProvider(category) : null);
  let assistantDisplayName = $derived(importedProvider?.displayName ?? displayName);
  // A category that names no mate (missing, retired or unknown) is shown with the OpenMates identity.
  let isOpenMatesIdentity = $derived(role === 'assistant' && !knownMateCategory(category));
  const awaitingCallMate = $derived(deferVoiceCallIdentity && isOpenMatesIdentity && !category && !sender_name);
  let remoteHumanName = $derived(sender_name?.trim() || $text('settings.teams_ui.team_member'));
  let isRemoteHuman = $derived(role === 'user' && !isOwnUserMessage);
  let hasRemoteHumanIdentity = $derived(isRemoteHuman && !!teamId && !!senderUserId);

  function openRemoteHumanSettings() {
      if (!hasRemoteHumanIdentity || !teamId || !senderUserId) return;
      settingsDeepLink.set(`teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(senderUserId)}`);
      panelState.openSettings();
  }

  // animated prop is now included in the main $props() call above

  /**
   * Whether the current category corresponds to a real AI mate whose detail
   * page can be opened in settings. Excludes 'openmates_official' and any
   * category not found in matesMetadata.
   */
  const _matesById = getMatesById();
  let isMateClickable = $derived(
      !!category && category !== 'openmates_official' && !!_matesById[category]
  );

  /**
   * Open the settings panel deep-linked to this mate's detail page.
   */
  function openMateSettings() {
      if (!category || !isMateClickable) return;
      settingsDeepLink.set(`mates/${category}`);
      panelState.openSettings();
  }

  // Add menu state using $state (Svelte 5 runes mode)
  let showMenu = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuType = $state<'default' | 'pdf' | 'web' | 'video-transcript' | 'video' | 'code' | 'focusMode'>('default');
  let selectedNode = $state<ProseMirrorNodeLike | null>(null);
  let embedType = $state<'code' | 'video' | 'website' | 'pdf' | 'focusMode' | 'default'>('default');
  let selectedAppId = $state<string | null>(null);
  let selectedSkillId = $state<string | null>(null);
  let selectedFocusId = $state<string | null>(null);
  let selectedFocusModeName = $state<string | null>(null);
  // Embed ID extracted from the DOM element's data-embed-id attribute.
  // This is more reliable than extracting from the ProseMirror node attrs because
  // for grouped embeds the ProseMirror node is the group (not the individual embed),
  // while the DOM element always refers to the specific embed that was right-clicked.
  let selectedDomEmbedId = $state<string | null>(null);

  // Message context menu state
  let showMessageMenu = $state(false);
  let messageMenuX = $state(0);
  let messageMenuY = $state(0);
  let selectable = $state(false);
  let readOnlyMessageComponent = $state<ReturnType<typeof ReadOnlyMessage>>();
  let messageContentElement = $state<HTMLElement>();
  /** Narrower ref than messageContentElement — wraps ONLY the rendered
   *  message body (ReadOnlyMessage / DemoMessageContent / raw debug pre).
   *  Excludes the selection toolbar, highlight overlay, comment popover,
   *  thinking section, and truncation controls so their text nodes don't
   *  pollute highlight-anchor capture/resolution. */
  let messageBodyElement = $state<HTMLElement>();

  // Re-measure while dimmed: streamed text extends the unspoken range.
  $effect(() => {
    const root = messageBodyElement;
    const words = spokenWords;
    if (!root) return;
    setSpokenWords(root, words);
    if (words === null) return;
    const observer = new MutationObserver(() => setSpokenWords(root, words));
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); setSpokenWords(root, null); };
  });

  /**
   * Counter incremented each time ReadOnlyMessage signals that its TipTap editor has
   * finished creating and text nodes are now in the DOM. This acts as an extra reactive
   * dependency for the search-highlight $effect so that it re-runs even when the query
   * and the container element have not changed (e.g. lazy IntersectionObserver init fires
   * AFTER the highlight $effect already ran and found no text nodes to highlight).
   */
  let contentReadyCounter = $state(0);

  /**
   * Listener effect: attaches a 'contentready' event handler to messageContentElement.
   * ReadOnlyMessage dispatches this event (bubbling) after createEditor() completes,
   * which triggers the highlight $effect below to re-run via contentReadyCounter.
   */
  $effect(() => {
    const container = messageContentElement;
    if (!container) return;

    function onContentReady() {
      contentReadyCounter++;
    }

    container.addEventListener('contentready', onContentReady);
    return () => {
      container.removeEventListener('contentready', onContentReady);
    };
  });

  /**
   * In-chat search text highlighting.
   * When search is open and has a query, walks the DOM text nodes inside the message
   * content and wraps matching substrings in <mark class="search-match"> elements.
   * Cleans up (removes marks) when the query changes or search closes.
   *
   * IMPORTANT: The DOM walk is deferred to a requestAnimationFrame callback so it runs
   * AFTER Svelte and the markdown renderer have finished painting the message content.
   * Without this deferral the TreeWalker finds no text nodes because child components
   * (e.g. ReadOnlyMessage / markdown renderer) have not yet rendered their content into
   * messageContentElement when the $effect first fires.
   *
   * contentReadyCounter is also tracked as a dependency so this effect re-runs when
   * ReadOnlyMessage's lazy IntersectionObserver finally creates the TipTap editor and
   * text nodes become available (which can happen AFTER the initial rAF already fired).
   */
  $effect(() => {
    const query = $searchTextHighlightStore;
    const container = messageContentElement;
    // Track contentReadyCounter so the effect re-runs when ReadOnlyMessage content lands
    const _contentReady = contentReadyCounter;
    if (!container) return;

    // Cancel any previously queued (but not-yet-fired) highlight update.
    let rafHandle: number | null = null;

    function removeExistingMarks(el: HTMLElement) {
      // Clean up any <mark class="search-match"> nodes left by a previous run.
      // We collect them first because replacing nodes while iterating is unsafe.
      const marks = Array.from(el.querySelectorAll('mark.search-match'));
      for (const mark of marks) {
        const parent = mark.parentNode;
        if (parent) {
          parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
          parent.normalize();
        }
      }
    }

    function applyHighlights() {
      // Guard: container may have been removed from DOM since the RAF was queued
      if (!container.isConnected) return;

      // Always clean up previous highlights first
      removeExistingMarks(container);

      if (!query || query.trim().length === 0) return;

      const lowerQuery = query.toLowerCase().trim();
      if (!lowerQuery) return;

      // Walk all text nodes in the message content.
      // Runs in rAF so the markdown renderer has already painted its content.
      const walker = document.createTreeWalker(
        container,
        NodeFilter.SHOW_TEXT,
        null,
      );

      const textNodes: Text[] = [];
      let node: Node | null;
      while ((node = walker.nextNode())) {
        textNodes.push(node as Text);
      }

      // Process each text node — wrap matches in <mark class="search-match">
      for (const textNode of textNodes) {
        const textContent = textNode.textContent || '';
        const lowerContent = textContent.toLowerCase();
        const firstIdx = lowerContent.indexOf(lowerQuery);
        if (firstIdx === -1) continue;

        // Build a document fragment with highlighted runs
        const fragment = document.createDocumentFragment();
        let lastIdx = 0;
        let searchFrom = 0;

        while (searchFrom < lowerContent.length) {
          const idx = lowerContent.indexOf(lowerQuery, searchFrom);
          if (idx === -1) break;

          // Text before the match
          if (idx > lastIdx) {
            fragment.appendChild(document.createTextNode(textContent.slice(lastIdx, idx)));
          }

          // The match — wrapped in <mark>
          const mark = document.createElement('mark');
          mark.className = 'search-match';
          mark.textContent = textContent.slice(idx, idx + lowerQuery.length);
          fragment.appendChild(mark);

          lastIdx = idx + lowerQuery.length;
          searchFrom = lastIdx;
        }

        // Remaining text after the last match
        if (lastIdx < textContent.length) {
          fragment.appendChild(document.createTextNode(textContent.slice(lastIdx)));
        }

        // Replace the original text node with the fragment
        textNode.parentNode?.replaceChild(fragment, textNode);
      }
    }

    // If there's no query, remove existing marks synchronously (no need to defer cleanup).
    if (!query || query.trim().length === 0) {
      removeExistingMarks(container);
      return;
    }

    // Defer DOM walk to the next animation frame so that all child components
    // (markdown renderer, etc.) have had a chance to render their content first.
    rafHandle = requestAnimationFrame(applyHighlights);

    // Cleanup: cancel the pending frame if the effect re-runs before it fires
    // (e.g. query changed again, or the component is destroyed).
    return () => {
      if (rafHandle !== null) {
        cancelAnimationFrame(rafHandle);
      }
      // Also clean up any marks when the effect is torn down (e.g. search closed)
      if (container.isConnected) {
        removeExistingMarks(container);
      }
    };
  });

  /**
   * Handle search result click highlighting — pulse the matched text marks.
   * When the user clicks a search result snippet, messageHighlightStore is set to
   * this message's ID. Instead of blinking the whole message bubble, we add
   * class 'search-match-active' to all <mark class="search-match"> elements in the
   * message, which triggers a CSS opacity pulse animation.
   * The class is cleared after the animation completes (~1.2s).
   */
  $effect(() => {
    if (original_message?.message_id && $messageHighlightStore === original_message.message_id) {
      const container = messageContentElement;
      if (!container) return;

      // Apply pulse to all match marks currently in the message.
      // They may not yet exist if the highlight $effect hasn't run yet (lazy init).
      // We queue the pulse in a rAF so that the highlight $effect has a chance to
      // run first (it also uses rAF internally).
      let rafHandle: number | null = null;
      let timerHandle: ReturnType<typeof setTimeout> | null = null;
      rafHandle = requestAnimationFrame(() => {
        if (!container.isConnected) return;

        const marks = Array.from(container.querySelectorAll('mark.search-match'));
        for (const mark of marks) {
          mark.classList.add('search-match-active');
        }
        // Remove the active class after animation completes
        timerHandle = setTimeout(() => {
          if (!container.isConnected) return;

          const activeMarks = Array.from(container.querySelectorAll('mark.search-match-active'));
          for (const mark of activeMarks) {
            mark.classList.remove('search-match-active');
          }
          const hashStillTargetsMessage = typeof window !== 'undefined'
            && original_message?.message_id
            && new URLSearchParams(window.location.hash.replace(/^#/, '')).get('message-id') === original_message.message_id;
          if (!hashStillTargetsMessage) {
            messageHighlightStore.set(null);
          }
        }, 1200);
      });
      return () => {
        if (rafHandle !== null) cancelAnimationFrame(rafHandle);
        if (timerHandle !== null) clearTimeout(timerHandle);
      };
    }
  });

  /**
   * Handle reporting a bad answer.
   * Pre-fills the report issue form with context and enables the "share chat" toggle
   * so the admin can access the full chat for investigation.
   */
  function handleReportBadAnswer() {
    if (!original_message) return;

    const title = $text('chat.report_bad_answer.title');

    reportIssueStore.set({
      title: title,
      shareChat: true
    });

    settingsDeepLink.set('report_issue');
    panelState.openSettings();
    
    // Paste a translated retry prompt into the message input so the user can
    // immediately ask the assistant to try again with web search / app skills.
    const retryText = $text('chat.report_bad_answer.retry_message');
    if (retryText) {
      window.dispatchEvent(new CustomEvent('setRetryMessage', { detail: { text: retryText } }));
    }
  }

  /**
   * Opens the report issue settings page pre-filled with context about a failed embed/skill.
   * Enables the "share chat" toggle so the admin can investigate.
   */
  function handleReportEmbedError() {
    if (!original_message) return;

    reportIssueStore.set({
      title: 'App skill processing error',
      shareChat: true
    });

    settingsDeepLink.set('report_issue');
    panelState.openSettings();
  }

  function handleRememberMessage(event?: Event) {
    event?.stopPropagation();
    event?.preventDefault();
    const markdown = typeof original_message?.content === 'string'
      ? original_message.content
      : (typeof content === 'string' ? content : '');
    if (!markdown.trim()) return;
    pendingRememberMessageStore.set(formatRememberMessageDraft(markdown));
  }

  /**
   * Handle deleting this message from chat history.
   * Deletes from IndexedDB locally, then sends server request to remove from cache and Directus.
   * Each message is deleted independently — no paired deletion.
   */
  async function handleDeleteMessage() {
    if (!messageId || !original_message?.chat_id) {
      console.error('[ChatMessage] Cannot delete: missing messageId or chat_id');
      return;
    }

    const chatId = original_message.chat_id;
    console.debug(`[ChatMessage] Deleting message ${messageId} from chat ${chatId}`);

    try {
      // Extract embed references from message content and clean them up from IndexedDB
      const embedIdsToDelete: string[] = [];
      const messageContent = typeof original_message?.content === 'string' ? original_message.content : '';
      
      if (messageContent) {
        try {
          const { extractEmbedReferences } = await import('../services/embedResolver');
          const { embedStore } = await import('../services/embedStore');
          const { computeSHA256 } = await import('../message_parsing/utils');
          
          const embedRefs = extractEmbedReferences(messageContent);
          
          if (embedRefs.length > 0) {
            const hashedChatId = await computeSHA256(chatId);
            
            for (const ref of embedRefs) {
              try {
                const hashedEmbedId = await computeSHA256(ref.embed_id);
                const isShared = await embedStore.isEmbedUsedByOtherChats(hashedEmbedId, hashedChatId);
                
                if (isShared) {
                  console.debug(`[ChatMessage] Embed ${ref.embed_id} is shared, skipping deletion`);
                } else {
                  await embedStore.deleteEmbed(ref.embed_id, hashedEmbedId);
                  embedIdsToDelete.push(ref.embed_id);
                  console.debug(`[ChatMessage] Deleted embed ${ref.embed_id} from IndexedDB`);
                }
              } catch (embedErr) {
                console.warn(`[ChatMessage] Error processing embed ${ref.embed_id} for deletion:`, embedErr);
              }
            }
            
            if (embedIdsToDelete.length > 0) {
              console.debug(`[ChatMessage] Deleted ${embedIdsToDelete.length} embeds from IndexedDB`);
            }
          }
        } catch (embedErr) {
          console.warn('[ChatMessage] Error extracting/deleting embeds:', embedErr);
        }
      }

      // Noted first: a page that is closed before the request went out sends it next time.
      const { addPendingMessageDeletion } = await import('../services/pendingChatDeletions');
      addPendingMessageDeletion(chatId, messageId, embedIdsToDelete);
      // Delete the message from local IndexedDB
      await chatDB.deleteMessage(messageId);

      // Send server request to delete from cache and Directus (including embed IDs for server cleanup)
      try {
        await chatSyncService.sendDeleteMessage(
          chatId, messageId,
          embedIdsToDelete.length > 0 ? embedIdsToDelete : undefined
        );
      } catch (err) {
        console.error('[ChatMessage] Error sending delete_message to server (local deletion succeeded):', err);
      }

      // Notify parent component via callback (if provided by ChatHistory)
      onDeleteMessage?.();

      // Also dispatch a global event so ChatHistory/ActiveChat can react
      chatSyncService.dispatchEvent(
        new CustomEvent('messageDeleted', {
          detail: { chatId, messageId },
        }),
      );
    } catch (err) {
      console.error('[ChatMessage] Error deleting message:', err);
    }
  }

  /**
   * Open the Fork Conversation settings panel for this message.
   * Sets window.__forkContext with the necessary data, then navigates to the
   * fork settings panel via settingsDeepLink + panelState.openSettings().
   *
   * The fork includes all messages up to and including this one (inclusive).
   * Disabled for incognito chats.
   */
  async function handleFork() {
    if (!messageId || !currentChatId) return;

    const chatId = currentChatId;

    // Load chat title and message count for the fork context
    let defaultTitle = '';
    let messageCount = 0;
    try {
      const { decryptWithChatKey } = await import('../services/cryptoService');
      const chat = await chatDB.getChat(chatId);
      if (chat?.encrypted_title) {
        const key = await chatKeyManager.getKey(chatId);
        if (key) {
          defaultTitle = await decryptWithChatKey(chat.encrypted_title, key) ?? '';
        }
      }
      // Count messages up to and including this one
      const allMsgs = await chatDB.getMessagesForChat(chatId);
      allMsgs.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
      const idx = allMsgs.findIndex(m => m.message_id === messageId);
      messageCount = idx >= 0 ? idx + 1 : allMsgs.length;
    } catch (err) {
      console.warn('[ChatMessage] handleFork: could not load chat metadata:', err);
    }

    // Pass context via window global (same pattern as __embedShareContext)
    (window as Window & { __forkContext?: unknown }).__forkContext = {
      sourceChatId: chatId,
      upToMessageId: messageId,
      defaultTitle,
      messageCount,
    };

    settingsDeepLink.set('fork');
    panelState.openSettings();
    showMessageMenu = false;

    console.debug('[ChatMessage] Fork context set, opening fork settings:', { chatId, messageId, messageCount });
  }

  /**
   * Navigate to the AI Ask model details page in Apps settings.
   * Resolves the model_name (display name or ID) to its model ID for deep linking.
   */
  function handleGeneratedByClick() {
    if (!model_name) return;
    const modelMeta = getModelByNameOrId(model_name);
    if (modelMeta) {
      // Deep link to the model details page in AI settings
      settingsDeepLink.set(`ai/model/${modelMeta.id}`);
      panelState.openSettings();
    }
  }

  function handleGeneratedByCostClick() {
    if (!currentChatId || exampleResponseCredits === null) return;

    const detailsEvent = new CustomEvent('openmates-open-chat-details', {
      cancelable: true,
      detail: { chatId: currentChatId, tab: 'usage' },
    });
    window.dispatchEvent(detailsEvent);
    if (detailsEvent.defaultPrevented) return;

    settingsDeepLink.set(chatSettingsRouteFor(currentChatId, 'usage'));
    panelState.openSettings();
  }

  /**
   * Enter edit mode for this user message.
   * Populates the message input with the original content and dims all
   * messages from this point onward via editMessageStore.
   */
  function handleEdit() {
    if (!messageId || !currentChatId || role !== 'user' || !isOwnUserMessage) return;
    if (queueActions) {
      queueActions.onEdit();
      showMessageMenu = false;
      return;
    }
    const content = typeof original_message?.content === 'string'
      ? original_message.content : '';
    const createdAt = original_message?.created_at ?? 0;
    startEdit(currentChatId, messageId, content, createdAt);
    showMessageMenu = false;
    console.debug('[ChatMessage] Edit started for message:', messageId);
  }

  /**
   * Deactivates selection mode and clears browser selection
   */
  function deactivateSelection() {
    if (!selectable) return;
    
    selectable = false;
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
    }
    console.debug('[ChatMessage] Selection mode deactivated');
  }

  /**
   * Global click handler to detect clicks outside the selectable message
   */
  function handleGlobalClick(event: MouseEvent | TouchEvent) {
    if (!selectable || !messageContentElement) return;

    const target = event.target as Node;
    if (!messageContentElement.contains(target)) {
      deactivateSelection();
    }
  }

  /**
   * Handle context menu (right-click) for the entire message bubble
   */
  function handleMessageContextMenu(event: MouseEvent) {
    // Only show if not clicking on an embed (embeds have their own menu)
    const target = event.target as HTMLElement;
    const interactiveTarget = target.closest('[data-embed-id], [data-code-embed], .preview-container, a, .mate-mention');
    if (interactiveTarget && messageContentElement?.contains(interactiveTarget)) {
      return;
    }

    // If a selection exists inside THIS message, capture a text-quote anchor
    // up front so the Highlight button has somewhere to commit — the menu
    // opens above the selection and the native selection is cleared by
    // focus changes.
    const hasSelection = hasValidSelectionInMessage();
    if (hasSelection) cachedSelectionAnchor = captureAnchorNow();

    event.preventDefault();
    event.stopPropagation();

    messageMenuX = event.clientX;
    messageMenuY = event.clientY;
    showMessageMenu = true;
    console.debug('[ChatMessage] Message context menu triggered (right-click)', {
      hasSelection,
      cachedAnchor: cachedSelectionAnchor,
    });
  }

  /**
   * Handle keyboard interaction for the message bubble
   */
  function handleMessageKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      // Don't trigger if already focusing an interactive element
      const target = event.target as HTMLElement;
      if (target.closest('[data-embed-id], [data-code-embed], .preview-container, a, .mate-mention, button')) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      // Show menu at the center of the element for keyboard users
      if (messageContentElement) {
        const rect = messageContentElement.getBoundingClientRect();
        messageMenuX = rect.left + rect.width / 2;
        messageMenuY = rect.top + rect.height / 2;
        showMessageMenu = true;
      }
    }
  }

  // Touch handling for long-press on message bubble
  const LONG_PRESS_DURATION = 500;
  const TOUCH_MOVE_THRESHOLD = 10;
  let messageTouchTimer: ReturnType<typeof setTimeout> | null = null;
  let messageTouchStartX = 0;
  let messageTouchStartY = 0;

  function handleMessageTouchStart(event: TouchEvent) {
    // Only handle single touch
    if (event.touches.length !== 1) {
      clearMessageTouchTimer();
      return;
    }

    // Don't trigger if touching an embed
    const target = event.target as HTMLElement;
    if (target.closest('[data-embed-id], [data-code-embed], .preview-container, a, .mate-mention')) {
      return;
    }

    // CRITICAL: If selection mode is active, don't trigger our custom long-press context menu.
    // This allows the native mobile selection handles and context menu to work normally.
    if (selectable) {
      return;
    }

    const touch = event.touches[0];
    messageTouchStartX = touch.clientX;
    messageTouchStartY = touch.clientY;

    messageTouchTimer = setTimeout(() => {
      messageMenuX = messageTouchStartX;
      messageMenuY = messageTouchStartY;
      showMessageMenu = true;
      
      console.debug('[ChatMessage] Message long-pressed');
      
      vibrateDevice(50);
      messageTouchTimer = null;
    }, LONG_PRESS_DURATION);
  }

  function handleMessageTouchMove(event: TouchEvent) {
    if (!messageTouchTimer) return;
    
    const touch = event.touches[0];
    const deltaX = Math.abs(touch.clientX - messageTouchStartX);
    const deltaY = Math.abs(touch.clientY - messageTouchStartY);

    if (deltaX > TOUCH_MOVE_THRESHOLD || deltaY > TOUCH_MOVE_THRESHOLD) {
      clearMessageTouchTimer();
    }
  }

  function handleMessageTouchEnd() {
    clearMessageTouchTimer();
  }

  function clearMessageTouchTimer() {
    if (messageTouchTimer) {
      clearTimeout(messageTouchTimer);
      messageTouchTimer = null;
    }
  }

  // Removed handleMessageClick to avoid intrusive menu on tap

  /**
   * Copies the full message content to clipboard, or selected text if available.
   * Respects PII visibility state: when PII is hidden, placeholders are used
   * instead of original values in the copied content.
   *
   * When copying a full message (not a text selection), if the message contains embeds,
   * the clipboard also carries structured embed reference data
   * ("application/x-openmates-embed" MIME type) alongside the text.
   * This allows pasting the message into MessageInput and having the embeds rendered
   * as live embed cards rather than plain markdown text.
   */
  async function handleCopyMessage(copySelection = true) {
    try {
      let contentToCopy: string;
      const selection = window.getSelection();
      const isCopyingSelection = copySelection && selectable && selection && selection.toString().length > 0;
      
      // If there's a selection and it's within this message, copy only the selection
      if (isCopyingSelection) {
        contentToCopy = selection!.toString();
        console.debug('[ChatMessage] Copying selected text');
      } else {
        // original_message.content has PLACEHOLDERS (raw from DB).
        // When PII is revealed, we need to restore originals for the user.
        // When PII is hidden, the raw content already has placeholders — use as-is.
        contentToCopy = typeof original_message?.content === 'string' 
          ? original_message.content 
          : typeof content === 'string'
            ? content
            : tipTapToCanonicalMarkdown(content as TipTapDoc);
        
        if (piiRevealed && piiMappings && piiMappings.length > 0) {
          // Revealed mode: user wants originals — restore placeholders → originals
          const { restorePIIInText } = await import('./enter_message/services/piiDetectionService');
          contentToCopy = restorePIIInText(contentToCopy, piiMappings);
          console.debug('[ChatMessage] Restored PII originals for copy (revealed mode)');
        } else {
          console.debug('[ChatMessage] Copying message with placeholders (hidden mode)');
        }
      }
      
      if (isCopyingSelection) {
        // Plain text copy for selections — no embed reference needed.
        // Uses the unified ClipboardService (writeText → execCommand fallback).
        const clipResult = await copyToClipboard(contentToCopy);
        if (!clipResult.success) throw new Error(clipResult.error || 'Copy failed');
      } else {
        // Full message copy: extract embed node attributes from the TipTap document
        // so the clipboard carries structured embed references alongside the text.
        // The ReadOnlyMessage component renders the TipTap doc; we parse the markdown
        // to extract embed nodes without depending on the DOM.
        let embedAttrs: import('../message_parsing/types').EmbedNodeAttributes[] = [];
        try {
          const { parse_message } = await import('../message_parsing/parse_message');
          const rawMarkdown = typeof original_message?.content === 'string'
            ? original_message.content
            : contentToCopy;
          if (rawMarkdown) {
            const tiptapDoc = parse_message(rawMarkdown, 'read', {
              unifiedParsingEnabled: true,
              role,
            });
            // Walk the TipTap document to collect embed nodes for structured MIME
            const collectEmbeds = (nodes: TipTapNode[]): void => {
              for (const node of nodes ?? []) {
                if (node.type === 'embed' && node.attrs?.contentRef?.startsWith('embed:')) {
                  embedAttrs.push(node.attrs as unknown as import('../message_parsing/types').EmbedNodeAttributes);
                }
                if (node.content) collectEmbeds(node.content);
              }
            };
            collectEmbeds(tiptapDoc?.content ?? []);
          }
        } catch (parseErr) {
          // Non-critical: if parsing fails, fall back to plain text copy
          console.warn('[ChatMessage] Failed to extract embed nodes for clipboard:', parseErr);
          embedAttrs = [];
        }

        // Generate human-readable text with embed previews (instead of JSON blocks).
        // Works on the raw markdown string directly — regex-replaces JSON embed blocks
        // with resolved text previews from the EMBED_TEXT_RENDERERS registry.
        //
        // Always call tipTapToReadableMarkdown unconditionally — the embedAttrs guard
        // was wrong here. embedAttrs only captures TipTap 'embed' nodes with a
        // contentRef, but AI-returned message embeds (web search, events search, etc.)
        // are parsed as 'embedPreviewLarge' nodes, so embedAttrs is always empty for
        // AI messages. tipTapToReadableMarkdown operates on the raw markdown string
        // directly via regex, independent of node type — it is safe and cheap to call
        // when there are no embed blocks (returns the markdown unchanged).
        const { tipTapToReadableMarkdown } = await import('../message_parsing/serializers');
        const readableTextPromise: Promise<string> = tipTapToReadableMarkdown(contentToCopy);

        // Write embed references + readable text to clipboard using dual-MIME ClipboardItem.
        // When pasted inside OpenMates MessageInput, the paste handler reads the embed
        // JSON and re-inserts the embed nodes. When pasted externally, text/plain is used.
        await writeMessageWithEmbedsToClipboard(embedAttrs, readableTextPromise);
      }
      
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.success(
        isCopyingSelection
          ? 'Selected text copied to clipboard'
          : 'Message copied to clipboard'
      );
    } catch (error) {
      console.error('[ChatMessage] Failed to copy message:', error);
    }
  }

  async function handleCopyMessageLink() {
    if (!original_message?.chat_id || !messageId) return;
    try {
      const link = buildChatMessageLink(original_message.chat_id, messageId);
      const clipResult = await copyToClipboard(link);
      if (!clipResult.success) throw new Error(clipResult.error || 'Copy link failed');
      const { notificationStore } = await import('../stores/notificationStore');
      notificationStore.success('Message link copied to clipboard');
    } catch (error) {
      console.error('[ChatMessage] Failed to copy message link:', error);
    }
  }

  function handleSelectMessage() {
    selectable = true;
    // Call selectAt on the ReadOnlyMessage component with the menu coordinates
    if (readOnlyMessageComponent) {
      readOnlyMessageComponent.selectAt(messageMenuX, messageMenuY);
    }
  }

  // Final cleanup of any pre-existing handlers in template to avoid double calls
  // The logic is now correctly attached programmatically in onMount

  onMount(() => {
    document.addEventListener('mousedown', handleGlobalClick);
    document.addEventListener('touchstart', handleGlobalClick);
    
    const el = messageContentElement;
    if (el) {
      // ONLY attach keydown, remove click to avoid intrusive menu on tap
      el.addEventListener('keydown', handleMessageKeyDown as EventListener);
    }

    return () => {
      document.removeEventListener('mousedown', handleGlobalClick);
      document.removeEventListener('touchstart', handleGlobalClick);
      if (el) {
        el.removeEventListener('keydown', handleMessageKeyDown as EventListener);
      }
    };
  });

  // Add state for fullscreen using $state (Svelte 5 runes mode)
  let showFullscreen = $state(false);
  let fullscreenData = $state({
    code: '',
    filename: '',
    language: '',
    lineCount: 0
  });

  // Handle embed menu events (right-click context menu)
  function handleEmbedClick(event: CustomEvent) {
    const { view, node, dom, rect, x, y } = event.detail;
    console.debug('[ChatMessage] Embed right-clicked:', { view, node, dom, rect, x, y });

    if (!dom) return;

    // Use the actual click coordinates (x, y) for menu positioning
    // This positions the menu at the actual clicked point, not the center of the embed
    // Fallback to center if coordinates not provided (for backwards compatibility)
    menuX = x !== undefined ? x : (rect.left + (rect.width / 2));
    menuY = y !== undefined ? y : (rect.top + (rect.height / 2));

    selectedNode = node;
    
    // Detect embed type from node attributes and DOM data attributes
    // Check DOM element for data attributes first (more reliable for app-skill-use embeds)
    const appId = dom.getAttribute('data-app-id');
    const skillId = dom.getAttribute('data-skill-id');
    const focusIdAttr = dom.getAttribute('data-focus-id');
    const focusModeNameAttr = dom.getAttribute('data-focus-mode-name');
    const embedTypeAttr = dom.getAttribute('data-embed-type');
    selectedAppId = appId;
    selectedSkillId = skillId;
    selectedFocusId = focusIdAttr;
    selectedFocusModeName = focusModeNameAttr;
    // Store the embed ID from the DOM (reliable for both individual and grouped embeds)
    selectedDomEmbedId = dom.getAttribute('data-embed-id');
    
    // Determine menu type and embed type based on embed type
    if (node.type.name === 'embed') {
      // Focus mode activation embed
      if (node.attrs.type === 'focus-mode-activation' || embedTypeAttr === 'focus-mode-activation') {
        menuType = 'focusMode';
        embedType = 'focusMode';
      // Code embeds can have different type values: 'code', 'code-code', 'code-block', 'code-code-group'
      } else if (node.attrs.type === 'code' || 
                          node.attrs.type === 'code-code' || 
                          node.attrs.type === 'code-block' || 
                          node.attrs.type?.startsWith('code-code')) {
        menuType = 'code';
        embedType = 'code';
      } else if (node.attrs.type === 'pdf') {
        menuType = 'pdf';
        embedType = 'pdf';
      } else if (node.attrs.type === 'website' || node.attrs.type === 'website-group') {
        menuType = 'web';
        embedType = 'website';
      } else if (node.attrs.type === 'videos-video') {
        // Video embed (YouTube, etc.)
        menuType = 'video';
        embedType = 'video';
      } else if (node.attrs.type === 'app-skill-use' || node.attrs.type === 'app-skill-use-group') {
        // App skill embeds (individual or grouped) - determine menu type based on appId/skillId
        // For grouped embeds, the DOM element still refers to the specific embed that was right-clicked
        // so appId/skillId from the DOM are correct even when the ProseMirror node is the group
        if (appId === 'videos' && skillId === 'get_transcript') {
          menuType = 'video-transcript';
          embedType = 'video';
        } else if (appId === 'web' && skillId === 'search') {
          menuType = 'web';
          embedType = 'default';
        } else {
          // All other app-skill-use embeds: use appId-skillId as menuType
          // This enables context-menu actions based on the specific app/skill combination
          menuType = 'default';
          embedType = 'default';
        }
      } else {
        menuType = 'default';
        embedType = 'default';
      }
    } else if (node.type.name === 'embedPreviewLarge') {
      // Embed ref preview card ([!](embed:ref) / [](embed:ref))
      // These nodes have embedRef/embedId/appId attrs, not the standard embed attrs.
      const refEmbedId = node.attrs.embedId || node.attrs.embedRef;
      selectedDomEmbedId = refEmbedId;
      const refAppId = node.attrs.appId || dom?.getAttribute('data-app-id');
      selectedAppId = refAppId;

      // Determine menu type from appId hint
      if (refAppId === 'code' || refAppId?.startsWith('code')) {
        menuType = 'code';
        embedType = 'code';
      } else if (refAppId === 'docs') {
        menuType = 'default';
        embedType = 'default';
      } else if (refAppId === 'sheets') {
        menuType = 'default';
        embedType = 'default';
      } else {
        menuType = 'default';
        embedType = 'default';
      }
    } else {
      menuType = 'default';
      embedType = 'default';
    }

    if (selectedDomEmbedId) void loadEmbedSaved(selectedDomEmbedId);
    showMenu = true;
  }

  function getEmbedIdFromNode(node: ProseMirrorNodeLike | null): string | null {
    // CRITICAL: Prioritize contentRef over attrs.id because attrs.id is a TipTap-generated UUID
    // (from generateUUID() in embedParsing.ts) and NOT the actual embed ID stored in EmbedStore.
    // The real embed ID lives in contentRef as "embed:<embed_id>".
    const contentRef = node?.attrs?.contentRef;
    if (typeof contentRef === 'string' && contentRef.startsWith('embed:')) {
      return contentRef.replace('embed:', '');
    }
    // Fallback to other attributes (for non-standard embed types and embedPreviewLarge nodes)
    const raw = node?.attrs?.embed_id || node?.attrs?.embedId || node?.attrs?.embedRef || node?.attrs?.id;
    if (!raw) return null;
    if (typeof raw === 'string' && raw.startsWith('embed:')) return raw.replace('embed:', '');
    if (typeof raw === 'string') return raw;
    return null;
  }

  function isSelectedEmbedMemorySupported(): boolean {
    if (!selectedAppId || !selectedSkillId || !selectedDomEmbedId) return false;
    return (
      (selectedAppId === 'events' && selectedSkillId === 'event') ||
      (selectedAppId === 'home' && selectedSkillId === 'listing') ||
      (selectedAppId === 'travel' && (selectedSkillId === 'connection' || selectedSkillId === 'search_stays' || selectedSkillId === 'stay')) ||
      (selectedAppId === 'health' && selectedSkillId === 'appointment') ||
      (selectedAppId === 'slides' && selectedSkillId === 'template')
    );
  }

  function isSelectedEmbedSaved(): boolean {
    if (!selectedDomEmbedId) return false;
    return $savedEmbedIds.has(selectedDomEmbedId);
  }

  async function handleToggleSelectedEmbedSaved() {
    const embedId = selectedDomEmbedId;
    if (!embedId) return;
    try {
      await toggleEmbedSaved(embedId);
    } finally {
      showMenu = false;
      selectedNode = null;
      selectedDomEmbedId = null;
    }
  }

  function inferEmbedShareType(): string {
    // Prefer app/skill detection for app-skill-use embeds
    if (selectedAppId === 'videos' && selectedSkillId === 'get_transcript') return 'video-transcript';
    if (selectedAppId === 'web' && selectedSkillId === 'search') return 'web_search';

    const type = selectedNode?.attrs?.type;
    if (type === 'website' || type === 'website-group') return 'website';
    if (type === 'videos-video') return 'video';
    // Code embeds can have different type values
    if (type === 'code' || type === 'code-code' || type === 'code-block' || type?.startsWith('code-code')) return 'code';
    if (type === 'pdf') return 'pdf';
    return type || 'embed';
  }

  async function openEmbedShareSettings(embedContext: EmbedShareContext) {
    const { navigateToSettings } = await import('../stores/settingsNavigationStore');
    const { settingsDeepLink } = await import('../stores/settingsDeepLinkStore');
    const { panelState } = await import('../stores/panelStateStore');

    (window as unknown as { __embedShareContext?: unknown }).__embedShareContext = embedContext;

    const shareTitle =
      embedContext.type === 'web_search' ? 'Share Web Search' :
      embedContext.type === 'website' ? 'Share Website' :
      embedContext.type === 'video-transcript' ? 'Share Video Transcript' :
      embedContext.type === 'video' ? 'Share Video' :
      embedContext.type === 'code' ? 'Share Code' :
      'Share Embed';

    navigateToSettings('shared/share', shareTitle, 'share', 'settings.share.share_embed');
    settingsDeepLink.set('shared/share');
    panelState.openSettings();
  }

  // Update handleMenuAction to support video transcript and video embed actions
  async function handleMenuAction(action: string) {
    if (!selectedNode) return;

    // Snapshot node attrs immediately. The EmbedContextMenu onClose callback fires as soon
    // as a menu button is clicked (before this async function resolves), which sets
    // selectedNode = null. All async paths below must use this snapshot instead of
    // accessing selectedNode.attrs after any await to avoid "Cannot read properties of null".
    // Cast via unknown so TypeScript accepts it as EmbedNodeAttributes across all call sites.
    const snapshotAttrs = selectedNode.attrs as unknown as import('../message_parsing/types').EmbedNodeAttributes;
    // Snapshot DOM embed ID too — selectedDomEmbedId is nulled by onClose alongside selectedNode.
    const snapshotDomEmbedId = selectedDomEmbedId;

    // Image-file actions apply to direct, grouped, small-reference and highlighted
    // nodes alike. Resolve the clicked child before the menu clears selection.
    if (selectedAppId === 'images' && selectedSkillId !== 'search' && (action === 'copy' || action === 'download')) {
      const embedId = (snapshotDomEmbedId || getEmbedIdFromNode(selectedNode))?.replace(/^embed:/, '');
      if (!embedId) return;
      const imageAttrs = {
        ...snapshotAttrs, id: embedId, contentRef: `embed:${embedId}`,
        type: selectedSkillId === 'image_result' ? 'images-image-result'
          : selectedSkillId === 'view' || selectedSkillId === 'upload' ? 'image' : 'app-skill-use',
        app_id: 'images', skill_id: selectedSkillId || undefined,
      };
      try {
        // No await precedes copyImageEmbed: Safari needs the active click gesture.
        if (action === 'copy') await copyImageEmbed(embedId, imageAttrs);
        else await downloadImageEmbed(embedId);
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.success(action === 'copy' ? $text('embeds.copied_to_clipboard') : 'Image downloaded');
      } catch (error) {
        console.error('[ChatMessage] Image action failed:', error);
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.error($text(action === 'copy' ? 'embeds.copy_failed' : 'embeds.action_failed'));
      } finally {
        showMenu = false;
        selectedNode = null;
        selectedDomEmbedId = null;
      }
      return;
    }

    // Legacy node handlers removed - now using unified embed system
    // Actions are handled directly below

    // Handle fullscreen for supported node types
    // Dispatch embedfullscreen event to open fullscreen (same as clicking the embed)
    if (action === 'view') {
        // Get embed ID - prefer DOM-extracted ID (works for both individual and grouped embeds),
        // then try contentRef (real embed ID), and finally attrs.id as last resort
        const embedId = selectedDomEmbedId || selectedNode.attrs?.contentRef?.replace('embed:', '') || selectedNode.attrs?.id;
        
        if (!embedId) {
            console.warn('[ChatMessage] No embed ID found for view action');
            showMenu = false;
            selectedNode = null;
            return;
        }
        
        // Map embed type to the format expected by ActiveChat
        // ActiveChat expects: 'code-code', 'videos-video', 'website', 'app-skill-use', etc.
        // For embedPreviewLarge nodes: attrs.type is absent and type.name is 'embedPreviewLarge',
        // so fall back to 'app-skill-use' which ActiveChat resolves from the embed store data.
        let fullscreenEmbedType = selectedNode.attrs?.type
          || (selectedNode.type.name === 'embedPreviewLarge' ? 'app-skill-use' : selectedNode.type.name);
        
        // Normalize embed type names to match what ActiveChat expects
        if (fullscreenEmbedType === 'code') {
            fullscreenEmbedType = 'code-code';
        } else if (fullscreenEmbedType === 'videos-video') {
            fullscreenEmbedType = 'videos-video'; // Already correct
        } else if (fullscreenEmbedType === 'website' || fullscreenEmbedType === 'website-group') {
            fullscreenEmbedType = 'website';
        } else if (fullscreenEmbedType === 'app-skill-use' || fullscreenEmbedType === 'app-skill-use-group') {
            fullscreenEmbedType = 'app-skill-use'; // Normalize group type to individual for fullscreen
        }
        
        dispatchEmbedFullscreen({
            embedId,
            embedType: fullscreenEmbedType,
            attrs: {
              ...(selectedNode.attrs ?? {}),
              app_id: selectedAppId || selectedNode.attrs?.app_id,
              skill_id: selectedSkillId || selectedNode.attrs?.skill_id,
            },
            embedData: null, // Will be loaded by ActiveChat if needed
            decodedContent: null // Will be loaded by ActiveChat if needed
        });
        
        console.debug('[ChatMessage] Dispatched embedfullscreen event for view action:', {
            embedId,
            embedType: fullscreenEmbedType,
            nodeType: selectedNode.type.name,
            nodeAttrs: selectedNode.attrs
        });
        
        showMenu = false;
        selectedNode = null;
        return;
    }

    if (action === 'share') {
      const embedId = selectedDomEmbedId || getEmbedIdFromNode(selectedNode);
      if (!embedId) {
        console.warn('[ChatMessage] No embed ID found for share action');
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.error('Unable to share this embed. Missing embed ID.');
        showMenu = false;
        selectedNode = null;
        return;
      }

      try {
        const shareType = inferEmbedShareType();
        const embedContext: EmbedShareContext = { type: shareType, embed_id: embedId };

        // Best-effort metadata for nicer header display in SettingsShare
        if (shareType === 'website' || shareType === 'video') {
          embedContext.url = selectedNode.attrs?.url;
          embedContext.title = selectedNode.attrs?.title;
        } else if (shareType === 'code') {
          embedContext.filename = selectedNode.attrs?.filename;
          embedContext.language = selectedNode.attrs?.language;
          embedContext.lineCount = selectedNode.attrs?.lineCount;
          embedContext.title = selectedNode.attrs?.filename;
        }

        await openEmbedShareSettings(embedContext);
      } catch (error) {
        console.error('[ChatMessage] Error opening share settings:', error);
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.error('Failed to open share menu. Please try again.');
      } finally {
        showMenu = false;
        selectedNode = null;
      }

      return;
    }

    // Handle actions for focus mode embeds
    if (menuType === 'focusMode') {
      if (action === 'deactivate') {
        console.debug('[ChatMessage] Focus mode deactivation requested via context menu:', selectedFocusId);
        // Dispatch deactivation event (handled by ActiveChat or a global listener)
        document.dispatchEvent(
          new CustomEvent('focusModeDeactivated', {
            bubbles: true,
            detail: {
              focusId: selectedFocusId,
              appId: selectedAppId,
              focusModeName: selectedFocusModeName,
            },
          }),
        );
      } else if (action === 'details') {
        console.debug('[ChatMessage] Focus mode details requested via context menu:', selectedFocusId);
        // Navigate to the focus mode details page in Settings / Apps
        document.dispatchEvent(
          new CustomEvent('focusModeDetailsRequested', {
            bubbles: true,
            detail: {
              focusId: selectedFocusId,
              appId: selectedAppId,
            },
          }),
        );
      }

      showMenu = false;
      selectedNode = null;
      return;
    }

    // Handle actions for code embeds
    // Code embeds can have different type values: 'code', 'code-code', 'code-block', etc.
    const isCodeEmbed = selectedNode.attrs.type === 'code' || 
                        selectedNode.attrs.type === 'code-code' || 
                        selectedNode.attrs.type === 'code-block' || 
                        selectedNode.attrs.type?.startsWith('code-code');
    if (menuType === 'code' && selectedNode.type.name === 'embed' && isCodeEmbed) {
      const embedId = getEmbedIdFromNode(selectedNode);
      // Snapshot inline attrs for fallback (used when no embedId or resolve fails)
      const inlineCode = selectedNode.attrs?.code || '';
      const inlineLanguage = selectedNode.attrs?.language || 'text';
      const inlineFilename = selectedNode.attrs?.filename;

      try {
        if (action === 'copy') {
          // Build content promise that resolves the embed if possible, falling back to inline attrs.
          // The promise is constructed WITHOUT await so writeEmbedToClipboard can call
          // navigator.clipboard.write() synchronously (Safari gesture-token compatibility).
          const codePromise: Promise<string> = embedId
            ? import('../services/embedResolver').then(({ resolveEmbed, decodeToonContent }) =>
                resolveEmbed(embedId).then(async (embedData) => {
                  if (embedData?.content) {
                    const decoded = await decodeToonContent(embedData.content);
                    return decoded?.code || inlineCode;
                  }
                  return inlineCode;
                })
              )
            : Promise.resolve(inlineCode);

          // Initiate clipboard write immediately (synchronous within the gesture context).
          const copyDone = writeEmbedToClipboard(snapshotAttrs, codePromise);

          // Await resolution to show notification; rethrow errors to the outer catch.
          const code = await codePromise;
          await copyDone;
          if (code) {
            const { notificationStore } = await import('../stores/notificationStore');
            notificationStore.success($text('embeds.copied_to_clipboard'));
          }
        } else if (action === 'download') {
          // Download does not need the gesture-token trick — just resolve normally.
          let code = inlineCode;
          let language = inlineLanguage;
          let filename = inlineFilename;
          if (embedId) {
            const { resolveEmbed, decodeToonContent } = await import('../services/embedResolver');
            const embedData = await resolveEmbed(embedId);
            if (embedData?.content) {
              const decoded = await decodeToonContent(embedData.content);
              code = decoded?.code || code;
              language = decoded?.language || language;
              filename = decoded?.filename || filename;
            }
          }
          if (code) {
            const { downloadCodeFile } = await import('../services/zipExportService');
            await downloadCodeFile(code, language, filename);
            const { notificationStore } = await import('../stores/notificationStore');
            notificationStore.success($text('embeds.code_file_downloaded'));
          }
        }
      } catch (error) {
        console.error('[ChatMessage] Error handling code action:', error);
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.error($text('embeds.action_failed'));
      } finally {
        showMenu = false;
        selectedNode = null;
      }

      return;
    }

    // Handle actions for web search embeds
    if (menuType === 'web' && selectedNode.type.name === 'embed' && selectedNode.attrs.type === 'app-skill-use') {
      const embedId = getEmbedIdFromNode(selectedNode);
      if (!embedId) {
        console.warn('[ChatMessage] No embed ID found for web search embed');
        showMenu = false;
        selectedNode = null;
        return;
      }

      try {
        if (action === 'copy') {
          // Build the markdown text promise without awaiting — enables synchronous
          // navigator.clipboard.write() call for Safari gesture-token compatibility.
          // Format: bold labels + bullet-point URLs so it reads well in any text editor.
          const mdPromise: Promise<string> = import('../services/embedResolver').then(
            ({ resolveEmbed, decodeToonContent }) =>
              resolveEmbed(embedId).then(async (embedData) => {
                if (!embedData?.content) {
                  console.warn('[ChatMessage] No embed data found for web search embed, cannot copy');
                  return '';
                }
                const decodedContent = await decodeToonContent(embedData.content);
                const query = decodedContent?.query || '';
                const provider = decodedContent?.provider || 'Brave Search';
                const results = (decodedContent?.results as Array<{ url?: string }>) || [];

                let md = `*Query:*\n"${query}"\n\n`;
                md += `*Provider:*\n${provider}\n\n`;
                md += `*Results:*\n`;
                results.forEach((result: { url?: string }) => {
                  if (result.url) md += `- ${result.url}\n`;
                });
                return md.trimEnd();
              })
          );

          // Initiate clipboard write immediately (synchronous within the gesture context).
          const copyDone = writeEmbedToClipboard(snapshotAttrs, mdPromise);

          // Await both to surface errors and show notification.
          const md = await mdPromise;
          await copyDone;
          if (md) {
            const { notificationStore } = await import('../stores/notificationStore');
            notificationStore.success('Copied to clipboard');
          }
        }
      } catch (error) {
        console.error('[ChatMessage] Error handling web search action:', error);
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.error('Failed to perform action');
      } finally {
        showMenu = false;
        selectedNode = null;
      }

      return;
    }

    // Handle actions for video transcript embeds
    if (menuType === 'video-transcript' && selectedNode.type.name === 'embed' && selectedNode.attrs.type === 'app-skill-use') {
      const embedId = selectedNode.attrs.contentRef?.replace('embed:', '');
      if (!embedId) {
        console.warn('[ChatMessage] No embed ID found for video transcript embed');
        showMenu = false;
        selectedNode = null;
        return;
      }

      try {
        if (action === 'copy') {
          // Build transcript text promise without awaiting — Safari gesture-token fix.
          const transcriptPromise: Promise<string> = import('../services/embedResolver').then(
            ({ resolveEmbed, decodeToonContent }) =>
              resolveEmbed(embedId).then(async (embedData) => {
                if (!embedData?.content) {
                  console.warn('[ChatMessage] No embed data found for video transcript');
                  return '';
                }
                const decodedContent = await decodeToonContent(embedData.content);
                const results = (decodedContent.results as Array<{ transcript?: string; url?: string; word_count?: number; metadata?: { title?: string } }>) || [];
                return results
                  .filter((r: { transcript?: string; url?: string; word_count?: number; metadata?: { title?: string } }) => r.transcript)
                  .map((r: { transcript?: string; url?: string; word_count?: number; metadata?: { title?: string } }) => {
                    let content = '';
                    if (r.metadata?.title) content += `# ${r.metadata.title}\n\n`;
                    if (r.url) content += `Source: ${r.url}\n\n`;
                    if (r.word_count) content += `Word count: ${r.word_count.toLocaleString()}\n\n`;
                    content += r.transcript || '';
                    return content;
                  })
                  .join('\n\n---\n\n');
              })
          );

          // Initiate clipboard write immediately (synchronous within the gesture context).
          const copyDone = writeEmbedToClipboard(snapshotAttrs, transcriptPromise);

          const transcriptText = await transcriptPromise;
          await copyDone;
          if (transcriptText) {
            const { notificationStore } = await import('../stores/notificationStore');
            notificationStore.success('Transcript copied to clipboard');
          }
        } else if (action === 'download') {
          // Download does not need the gesture-token trick — resolve normally.
          const { resolveEmbed, decodeToonContent } = await import('../services/embedResolver');
          const embedData = await resolveEmbed(embedId);
          if (!embedData?.content) {
            console.warn('[ChatMessage] No embed data found for video transcript');
            showMenu = false;
            selectedNode = null;
            return;
          }
          const decodedContent = await decodeToonContent(embedData.content);
          const results = (decodedContent.results as Array<{ transcript?: string; url?: string; word_count?: number; metadata?: { title?: string } }>) || [];
          const firstResult = results[0] || {};
          const videoTitle = firstResult.metadata?.title || firstResult.url || 'Video Transcript';
          const downloadText = results
            .filter((r: { transcript?: string; url?: string; word_count?: number; metadata?: { title?: string } }) => r.transcript)
            .map((r: { transcript?: string; url?: string; word_count?: number; metadata?: { title?: string } }) => {
              let content = '';
              if (r.metadata?.title) content += `# ${r.metadata.title}\n\n`;
              if (r.url) content += `Source: ${r.url}\n\n`;
              if (r.word_count) content += `Word count: ${r.word_count.toLocaleString()}\n\n`;
              content += r.transcript || '';
              return content;
            })
            .join('\n\n---\n\n');
          if (downloadText) {
            const blob = new Blob([downloadText], { type: 'text/markdown' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${videoTitle.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_transcript.md`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }
        } else if (action === 'share') {
          // Handled by generic share handler above
        }
      } catch (error) {
        console.error('[ChatMessage] Error handling video transcript action:', error);
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.error('Failed to perform action');
      }
    }
    // Handle actions for video embeds
    else if (menuType === 'video' && selectedNode.type.name === 'embed' && selectedNode.attrs.type === 'videos-video') {
      const videoUrl = selectedNode.attrs.url || '';
      
      switch (action) {
        case 'copy':
          // Copy video URL to clipboard.
          // videoUrl is already known — no async resolution needed.
          // writeEmbedToClipboard accepts a plain string; it wraps it in a resolved
          // promise internally, so the ClipboardItem is still constructed synchronously.
          if (videoUrl) {
            try {
              await writeEmbedToClipboard(snapshotAttrs, videoUrl);
              const { notificationStore } = await import('../stores/notificationStore');
              notificationStore.success('Video URL copied to clipboard');
            } catch (error) {
              console.error('[ChatMessage] Failed to copy video URL:', error);
              const { notificationStore } = await import('../stores/notificationStore');
              notificationStore.error('Failed to copy URL to clipboard');
            }
          }
          break;

        case 'share':
          // Handled by generic share handler above
          break;
      }
    }
    // Handle actions for app-skill-use embeds based on appId/skillId
    // These handlers cover all app skills that support copy/download from the context menu.
    // Also handles app-skill-use-group nodes: when the user right-clicks an individual embed
    // inside a group, ProseMirror resolves to the group node, but the DOM element still refers
    // to the specific embed (via data-embed-id). We use selectedDomEmbedId for reliable ID lookup.
    else if (selectedNode.type.name === 'embed' && (selectedNode.attrs.type === 'app-skill-use' || selectedNode.attrs.type === 'app-skill-use-group') && selectedAppId) {
      // Prefer the embed ID from the DOM element (reliable for both individual and grouped embeds)
      // Fall back to ProseMirror node attrs for non-grouped embeds
      const embedId = selectedDomEmbedId || getEmbedIdFromNode(selectedNode);
      if (!embedId) {
        console.warn('[ChatMessage] No embed ID found for app-skill-use embed action');
        showMenu = false;
        selectedNode = null;
        return;
      }

      try {
        if (action === 'copy') {
          // --- Safari gesture-token-safe copy path ---
          //
          // For ALL copy actions in this block we follow the same pattern:
          //   1. Build a Promise<string> that resolves the embed content WITHOUT awaiting it.
          //   2. Call writeEmbedToClipboard(attrs, promise) SYNCHRONOUSLY — this calls
          //      navigator.clipboard.write() before any await, preserving Safari's gesture token.
          //   3. Await the content promise and the copy promise to surface errors + show notification.
          //
          // The content-extraction logic is identical to the old await-based code — it is just
          // wrapped in a .then() chain instead of being awaited inline.

          // Snapshot appId/skillId for use inside the promise (these may change after await)
          const appId = selectedAppId;
          const skillId = selectedSkillId;

          const contentPromise: Promise<string> = import('../services/embedResolver').then(
            ({ resolveEmbed, decodeToonContent }) =>
              resolveEmbed(embedId).then(async (embedData): Promise<string> => {
                if (!embedData?.content) {
                  console.warn('[ChatMessage] No embed data found for app-skill-use embed (copy):', embedId);
                  return '';
                }
                const decodedContent: Record<string, unknown> = typeof embedData.content === 'string'
                  ? await decodeToonContent(embedData.content)
                  : embedData.content as Record<string, unknown>;
                if (!decodedContent) {
                  console.warn('[ChatMessage] Failed to decode content for embed (copy):', embedId);
                  return '';
                }

                // --- Docs: strip HTML to plain text ---
                if (appId === 'docs') {
                  const htmlContent = (decodedContent.html as string) || '';
                  const tempDiv = document.createElement('div');
                  tempDiv.innerHTML = htmlContent;
                  return tempDiv.textContent || tempDiv.innerText || '';
                }

                // --- Sheets: convert markdown table to TSV (tab-separated values) ---
                // TSV pastes directly into Excel/Google Sheets as individual cells
                // (comma-separated CSV would require the "Import" dialog on most apps).
                if (appId === 'sheets') {
                  const tableContent = (decodedContent.code as string) || (decodedContent.table as string) || '';
                  if (!tableContent) return '';
                  // Filter out separator rows (---|---|---) and empty lines
                  const lines = tableContent.split('\n').filter((l: string) => l.trim() && !l.trim().match(/^[\s|:-]+$/));
                  return lines.map((line: string) =>
                    line.split('|')
                      .map((cell: string) => cell.trim())
                      .filter((cell: string) => cell !== '')
                      .join('\t')
                  ).join('\n');
                }

                // --- Web Read / News Read: article markdown with source URLs ---
                if ((appId === 'web' || appId === 'news') && skillId === 'read') {
                  const results = (decodedContent.results as Array<{ markdown?: string; title?: string; url?: string }>) || [];
                  const textParts = results.map(r => {
                    let part = '';
                    if (r.title) part += `# ${r.title}\n\n`;
                    if (r.url) part += `*Source:* ${r.url}\n\n`;
                    if (r.markdown) part += r.markdown;
                    return part;
                  }).filter(Boolean);
                  return textParts.join('\n\n---\n\n');
                }

                // --- Videos/News Search: query + provider + bullet-point URLs ---
                // Same format as web search (handled in the separate menuType='web' block above,
                // but videos/news search reach this block via selectedAppId/selectedSkillId).
                if ((appId === 'videos' || appId === 'news') && skillId === 'search') {
                  const query = (decodedContent.query as string) || '';
                  const provider = (decodedContent.provider as string) || '';
                  const results = (decodedContent.results as Array<{ url?: string; title?: string }>) || [];
                  let md = `*Query:*\n"${query}"\n\n`;
                  if (provider) md += `*Provider:*\n${provider}\n\n`;
                  md += `*Results:*\n`;
                  results.forEach((r: { url?: string }) => {
                    if (r.url) md += `- ${r.url}\n`;
                  });
                  return md.trimEnd();
                }

                // --- Math Calculate ---
                if (appId === 'math' && skillId === 'calculate') {
                  interface CalculateResult { title?: string; expression?: string; result?: string; result_type?: string; mode?: string; steps?: string[]; error?: string; }
                  const title = (decodedContent.title as string) || '';
                  const query = (decodedContent.query as string) || '';
                  const results = (decodedContent.results as CalculateResult[]) || [];
                  const lines: string[] = [];
                  if (title) lines.push(`Title: ${title}`);
                  if (query) lines.push(`Expression: ${query}`);
                  for (const r of results) {
                    if (r.title && r.title !== title) lines.push(`Title: ${r.title}`);
                    if (r.expression && r.expression !== query) lines.push(`  ${r.expression}`);
                    if (r.result) lines.push(`= ${r.result}${r.result_type ? ` (${r.result_type})` : ''}`);
                    if (r.error) lines.push(`Error: ${r.error}`);
                    if (r.steps && r.steps.length > 0) lines.push(...r.steps.map((s, i) => `  Step ${i + 1}: ${s}`));
                  }
                  return lines.join('\n') || query;
                }

                // --- Math Plot ---
                if (appId === 'math' && skillId === 'plot') {
                  // plot_spec is the canonical field; expression is the legacy name before rename
                  const plotSpec = (decodedContent.plot_spec as string) || (decodedContent.expression as string) || '';
                  const title = (decodedContent.title as string) || '';
                  const lines: string[] = [];
                  if (title) lines.push(`Plot: ${title}`);
                  if (plotSpec) lines.push(plotSpec);
                  return lines.join('\n') || plotSpec;
                }

                // --- Generic fallback: build readable text from scalar fields ---
                // Produces a readable plain-text representation of decodedContent so every
                // embed type gets a working Copy button automatically.
                const SKIP_KEYS = new Set([
                  'aes_key', 'aes_nonce', 's3_key', 's3_base_url', 'iv',
                  'thumbnail_s3_key', 'screenshot_s3_keys', 'thumbnail_url',
                ]);
                const TITLE_KEYS = ['title', 'query', 'name', 'prompt', 'expression', 'plot_spec'];

                const titleLines: string[] = [];
                for (const key of TITLE_KEYS) {
                  const v = decodedContent[key];
                  if (typeof v === 'string' && v.trim()) {
                    titleLines.push(`${key}: ${v.trim()}`);
                  }
                }
                const bodyLines: string[] = [];
                for (const [key, val] of Object.entries(decodedContent)) {
                  if (SKIP_KEYS.has(key)) continue;
                  if (TITLE_KEYS.includes(key)) continue;
                  if (typeof val === 'string' && val.trim()) {
                    bodyLines.push(`${key}: ${val.trim()}`);
                  } else if (typeof val === 'number') {
                    bodyLines.push(`${key}: ${val}`);
                  }
                }
                const allLines = [...titleLines, ...bodyLines];
                return allLines.join('\n') || JSON.stringify(decodedContent, null, 2);
              })
          );

          // Initiate clipboard write SYNCHRONOUSLY (preserves Safari gesture token).
          const copyDone = writeEmbedToClipboard(snapshotAttrs, contentPromise);

          // Now await content + copy completion to surface errors and show notification.
          const plainText = await contentPromise;
          await copyDone;

          const { notificationStore } = await import('../stores/notificationStore');
          if (plainText) {
            notificationStore.success('Copied to clipboard');
          }
        } else {
          // --- Non-copy actions: download etc. (no gesture-token requirement) ---
          // Resolve embed data sequentially — these actions don't touch the clipboard.
          const { resolveEmbed, decodeToonContent } = await import('../services/embedResolver');
          const embedData = await resolveEmbed(embedId);
          if (!embedData?.content) {
            console.warn('[ChatMessage] No embed data found for app-skill-use embed:', embedId);
            showMenu = false;
            selectedNode = null;
            return;
          }
          const decodedContent = typeof embedData.content === 'string'
            ? await decodeToonContent(embedData.content)
            : embedData.content as Record<string, unknown>;
          if (!decodedContent) {
            console.warn('[ChatMessage] Failed to decode content for embed:', embedId);
            showMenu = false;
            selectedNode = null;
            return;
          }

          // --- Images: download original image with prompt-based filename and metadata ---
          if (selectedAppId === 'images' && action === 'download') {
            const files = decodedContent.files as { original?: { s3_key: string; format?: string; aes_nonce?: string; encryption?: string } } | undefined;
            const s3BaseUrl = decodedContent.s3_base_url as string | undefined;
            const aesKey = decodedContent.aes_key as string | undefined;
            const aesNonce = decodedContent.aes_nonce as string | undefined;
            const imagePrompt = decodedContent.prompt as string | undefined;
            const imageModel = decodedContent.model as string | undefined;
            const imageGeneratedAt = decodedContent.generated_at as string | undefined;

            const { hasMediaEncryptionMetadata } = await import('../services/encryption/mediaEncryption');
            if (files?.original?.s3_key && s3BaseUrl && aesKey && hasMediaEncryptionMetadata(files.original, aesNonce)) {
              try {
                const { fetchAndDecryptImage } = await import('./embeds/images/imageEmbedCrypto');
                const { generateImageFilename, embedPngMetadata } = await import('./embeds/images/imageDownloadUtils');
                const blob = await fetchAndDecryptImage(
                  s3BaseUrl,
                  files.original.s3_key,
                  aesKey,
                  aesNonce ?? '',
                  files.original
                );
                const ext = files.original.format || 'png';
                
                // Embed PNG tEXt metadata (prompt, model, software) for file manager visibility
                let downloadBlob: Blob = blob;
                if (ext === 'png') {
                  const arrayBuffer = await blob.arrayBuffer();
                  const metadataBytes = embedPngMetadata(arrayBuffer, {
                    prompt: imagePrompt,
                    model: imageModel,
                    software: 'OpenMates',
                    generatedAt: imageGeneratedAt
                  });
                  // Copy into a plain ArrayBuffer to satisfy BlobPart typing
                  const ab = new ArrayBuffer(metadataBytes.byteLength);
                  new Uint8Array(ab).set(metadataBytes);
                  downloadBlob = new Blob([ab], { type: 'image/png' });
                }
                
                const filename = generateImageFilename(imagePrompt, ext);
                
                const url = URL.createObjectURL(downloadBlob);
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                const { notificationStore } = await import('../stores/notificationStore');
                notificationStore.success('Image downloaded');
              } catch (err) {
                console.error('[ChatMessage] Error downloading image:', err);
                const { notificationStore } = await import('../stores/notificationStore');
                notificationStore.error('Failed to download image');
              }
            } else {
              const { notificationStore } = await import('../stores/notificationStore');
              notificationStore.error('Original image not available');
            }
          }

          // --- Docs: download (docx) ---
          else if (selectedAppId === 'docs' && action === 'download') {
            const htmlContent = (decodedContent.html as string) || '';
            const docTitle = (decodedContent.title as string) || '';
            const docFilename = (decodedContent.filename as string) || docTitle || 'document';
            try {
              const { asBlob } = await import('html-docx-js-typescript');
              const fullHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${docTitle}</title></head><body>${htmlContent}</body></html>`;
              const blob = await asBlob(fullHtml) as Blob;
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = docFilename.endsWith('.docx') ? docFilename : `${docFilename}.docx`;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              URL.revokeObjectURL(url);
              const { notificationStore } = await import('../stores/notificationStore');
              notificationStore.success('Document downloaded');
            } catch (err) {
              console.error('[ChatMessage] Error downloading document:', err);
              const { notificationStore } = await import('../stores/notificationStore');
              notificationStore.error('Failed to download document');
            }
          }

          // --- Sheets: download (TSV) ---
          // Tab-separated format: pastes directly as separate cells in Excel / Google Sheets.
          // File extension is .tsv; most spreadsheet apps recognise it without an import dialog.
          else if (selectedAppId === 'sheets' && action === 'download') {
            const tableContent = (decodedContent.code as string) || (decodedContent.table as string) || '';
            const sheetTitle = (decodedContent.title as string) || 'table';
            if (tableContent) {
              const lines = tableContent.split('\n').filter((l: string) => l.trim() && !l.trim().match(/^[\s|:-]+$/));
              const tsv = lines.map((line: string) =>
                line.split('|')
                  .map((cell: string) => cell.trim())
                  .filter((cell: string) => cell !== '')
                  .join('\t')
              ).join('\n');
              const blob = new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8;' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${sheetTitle.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.tsv`;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              URL.revokeObjectURL(url);
              const { notificationStore } = await import('../stores/notificationStore');
              notificationStore.success('Table downloaded');
            }
          }
        }
      } catch (error) {
        console.error('[ChatMessage] Error handling app-skill-use action:', error);
        const { notificationStore } = await import('../stores/notificationStore');
        notificationStore.error('Failed to perform action');
      } finally {
        showMenu = false;
        selectedNode = null;
      }

      return;
    }
    // Handle other actions for direct-type embeds (sheets-sheet, docs-doc, code-code, etc.)
    // and legacy embed types that are not app-skill-use.
    else {
      switch (action) {
        case 'download':
          if (selectedNode.attrs?.src) {
            const a = document.createElement('a');
            a.href = selectedNode.attrs.src;
            a.download = selectedNode.attrs.filename || '';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          }
          break;

        case 'copy': {
          // Use snapshotAttrs (captured at function start) — selectedNode is nulled
          // by the EmbedContextMenu onClose before this async path completes.
          //
          // Safari gesture-token pattern: build a Promise<string> for the content,
          // call writeEmbedToClipboard IMMEDIATELY (no await before it), then await
          // to surface errors and show a notification.
          let embedType = snapshotAttrs?.type as string | undefined;
          const contentRef = snapshotAttrs?.contentRef as string | undefined;
          // For standard embed nodes, extract ID from contentRef ("embed:<id>").
          // For embedPreviewLarge nodes (from [!](embed:ref)), use embedId or embedRef attrs instead.
          const embedId = contentRef?.startsWith('embed:')
            ? contentRef.replace('embed:', '')
            : ((snapshotAttrs as unknown as Record<string, unknown>)?.embedId as string || (snapshotAttrs as unknown as Record<string, unknown>)?.embedRef as string || snapshotDomEmbedId || null);

          // For embedPreviewLarge nodes: embedType is undefined since they don't carry a type attr.
          // Derive the type from the appId hint (set during handleEmbedClick) to ensure
          // type-specific copy handlers (code, sheets, docs) still work correctly.
          if (!embedType && selectedAppId) {
            if (selectedAppId === 'code' || selectedAppId.startsWith('code')) embedType = 'code-code';
            else if (selectedAppId === 'sheets') embedType = 'sheets-sheet';
            else if (selectedAppId === 'docs') embedType = 'docs-doc';
          }

          if (embedId) {
            // Build content promise without awaiting.
            const contentPromise: Promise<string> = import('../services/embedResolver').then(
              ({ resolveEmbed, decodeToonContent }) =>
                resolveEmbed(embedId).then(async (embedData): Promise<string> => {
                  const decodedContent = embedData?.content
                    ? (typeof embedData.content === 'string'
                        ? await decodeToonContent(embedData.content)
                        : embedData.content as Record<string, unknown>)
                    : null;

                  if (!decodedContent) return '';

                  if (embedType === 'sheets-sheet' || embedType === 'sheets-sheet-group') {
                    const tableContent = (decodedContent.code as string) || (decodedContent.table as string) || '';
                    if (!tableContent) return '';
                    const lines = tableContent.split('\n').filter((l: string) => l.trim() && !l.trim().match(/^[\s|:-]+$/));
                    return lines.map((line: string) =>
                      line.split('|')
                        .map((cell: string) => cell.trim())
                        .filter((cell: string) => cell !== '')
                        .map((cell: string) => `"${cell.replace(/"/g, '""')}"`)
                        .join(',')
                    ).join('\n');
                  }
                  if (embedType === 'docs-doc') {
                    const htmlContent = (decodedContent.html as string) || '';
                    if (!htmlContent) return '';
                    const tempDiv = document.createElement('div');
                    tempDiv.innerHTML = htmlContent;
                    return tempDiv.textContent || tempDiv.innerText || '';
                  }
                  if (embedType === 'code-code' || embedType?.startsWith('code-')) {
                    return (decodedContent.code as string) || (decodedContent.content as string) || '';
                  }
                  // Generic: extract readable scalar fields, skip internal keys
                  const SKIP_KEYS = new Set(['aes_key', 'aes_nonce', 's3_key', 's3_base_url', 'iv', 'thumbnail_s3_key', 'screenshot_s3_keys', 'thumbnail_url']);
                  return Object.entries(decodedContent)
                    .filter(([k, v]) => !SKIP_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number'))
                    .map(([k, v]) => `${k}: ${v}`)
                    .join('\n');
                })
            );

            try {
              // Initiate clipboard write SYNCHRONOUSLY (preserves Safari gesture token).
              const copyDone = writeEmbedToClipboard(snapshotAttrs, contentPromise);

              const plainText = await contentPromise;
              await copyDone;

              if (plainText) {
                const { notificationStore } = await import('../stores/notificationStore');
                notificationStore.success('Copied to clipboard');
              } else {
                // Fallback: legacy embeds may have url or src
                const legacyUrl = (snapshotAttrs as unknown as Record<string, unknown>).url as string | undefined;
                if (legacyUrl) {
                  await writeEmbedToClipboard(snapshotAttrs, legacyUrl);
                  const { notificationStore } = await import('../stores/notificationStore');
                  notificationStore.success('Copied to clipboard');
                }
              }
            } catch (err) {
              console.error('[ChatMessage] Error copying direct-type embed:', err);
              const { notificationStore } = await import('../stores/notificationStore');
              notificationStore.error('Failed to copy');
            }
          } else {
            // Legacy embeds with no contentRef: copy url if available.
            // Already known synchronously — no gesture-token issue.
            const legacyUrl = (snapshotAttrs as unknown as Record<string, unknown>).url as string | undefined;
            if (legacyUrl) {
              await writeEmbedToClipboard(snapshotAttrs, legacyUrl);
            }
          }
          break;
        }
      }
    }

    showMenu = false;
    selectedNode = null;
  }

  // Add handler for closing fullscreen
  function handleCloseFullscreen() {
    showFullscreen = false;
  }

  // Add reactive statement to handle status changes using $derived (Svelte 5 runes mode)
  // Note: 'processing' status is NOT shown under the message - it's shown in the typing indicator area instead
  let messageStatusText = $derived(role !== 'user' || isVoiceCallTranscript ? '' :
                      status === 'sending' ? $text('enter_message.sending') :
                      status === 'waiting_for_internet' ? $text('enter_message.waiting_for_internet') :
                      status === 'waiting_for_upload' ? $text('enter_message.waiting_for_upload') : '');

  // Reactive embed upload progress for messages with status 'waiting_for_upload'.
  // Reads from the global pendingUploadStore and derives the list of per-embed
  // progress entries that belong to THIS message (matched by messageId).
  let uploadEmbedProgressList = $derived((() => {
    if (status !== 'waiting_for_upload' || !original_message?.message_id) return [] as EmbedProgress[];
    const allPending = $pendingUploadStore;
    const chatId = original_message.chat_id as string | undefined;
    if (!chatId) return [] as EmbedProgress[];
    const queue = allPending.get(chatId);
    if (!queue) return [] as EmbedProgress[];
    // Find the pending send whose messageId matches this message
    const ctx = queue.find(c => c.messageId === original_message.message_id);
    if (!ctx) return [] as EmbedProgress[];
    return Array.from(ctx.embedProgress.values()) as EmbedProgress[];
  })());

  let pendingUploadPreviewContent = $derived((() => {
    if (status !== 'waiting_for_upload' || !original_message?.message_id) return null;
    const chatId = original_message.chat_id as string | undefined;
    if (!chatId) return null;
    const queue = $pendingUploadStore.get(chatId);
    const ctx = queue?.find(c => c.messageId === original_message.message_id);
    return ctx ? buildPendingSendPreviewContent(ctx) : null;
  })());

  // Functions for handling truncated message display
  async function handleShowFullMessage() {
    if (showFullMessage || !original_message) return;
    
    isLoadingFullContent = true;
    try {
      // The live row owns full decoded content even before its optimistic save.
      // Re-reading disk here can miss the row and silently leave it collapsed.
      const source = original_message;
      const sourceContent = source.content;
      const markdown = await loadExpandedMessageMarkdown(source, async (id) => {
        const { chatDB } = await import('../services/db');
        return chatDB.getMessage(id);
      });
      if (markdown === null) return;
      const { parse_message } = await import('../message_parsing/parse_message');
      const { preprocessTiptapJsonForEmbeds } = await import('./enter_message/utils/tiptapContentProcessor');
      const tiptapJson = parse_message(appsResultContextDisplayText(markdown, role), 'read', { unifiedParsingEnabled: true, role });
      // Status publications may replace the row object; a different message or
      // edited document must not receive an older asynchronous expansion.
      if (original_message?.message_id !== source.message_id || original_message?.chat_id !== source.chat_id
          || original_message?.content !== sourceContent) return;
      fullContent = preprocessTiptapJsonForEmbeds(tiptapJson);
      showFullMessage = true;
    } catch (error) {
      console.error('Error loading full message:', error);
    } finally {
      isLoadingFullContent = false;
    }
  }
  
  function handleHideFullMessage() {
    showFullMessage = false;
    fullContent = null;
  }
</script>
{#snippet legacySubChatCards()}
          <div class="sub-chats-carousel" data-testid="sub-chats-carousel">
            {#each subChatsOfThisMessage as sc (sc.chat_id)}
              {@const subChatCategory = sc.previewCategory || 'general_knowledge'}
              {@const SubChatIcon = getLucideIcon(sc.previewIcon || getValidIconName('', subChatCategory))}
              {@const subChatStatus = getSubChatCardStatus(sc)}
              <button
                type="button"
                class="sub-chat-card sub-chat-large-card"
                data-testid="sub-chat-card"
                data-chat-id={sc.chat_id}
                style={getSubChatPreviewStyle(subChatCategory)}
                oncontextmenu={(event) => handleSubChatContextMenu(event, sc)}
                onclick={async () => {
                  if (onChatNavigate) {
                    await onChatNavigate(sc.chat_id);
                    return;
                  }
                  const { activeChatStore } = await import('../stores/activeChatStore');
                  activeChatStore.setActiveChat(sc.chat_id);
                }}
              >
                <div
                  class="sub-chat-status-pill"
                  data-testid={subChatStatus.testId}
                  data-status-state={subChatStatus.state}
                >
                  {subChatStatus.label}
                </div>
                <div class="sub-chat-large-orbs" aria-hidden="true">
                  <div class="sub-chat-orb sub-chat-orb-1"></div>
                  <div class="sub-chat-orb sub-chat-orb-2"></div>
                  <div class="sub-chat-orb sub-chat-orb-3"></div>
                </div>
                <div class="sub-chat-large-deco sub-chat-large-deco-left" aria-hidden="true">
                  <SubChatIcon size={80} color="white" />
                </div>
                <div class="sub-chat-large-deco sub-chat-large-deco-right" aria-hidden="true">
                  <SubChatIcon size={80} color="white" />
                </div>
                <div class="sub-chat-large-content">
                  <div class="sub-chat-large-icon" aria-hidden="true">
                    <SubChatIcon size={32} color="white" />
                  </div>
                  <span class="sub-chat-large-title" data-testid="sub-chat-title">
                    {sc.title || "Autonomous Task"}
                  </span>
                  {#if sc.previewSummary}
                    <p class="sub-chat-large-summary">{sc.previewSummary}</p>
                  {/if}
                </div>
              </button>
            {/each}
          </div>
{/snippet}


{#if effectiveRole === 'system'}
  <!-- System message: rendered as a smaller centered notice (e.g., reminders, insufficient credits) -->
  <!-- NOTE: content may be TipTap JSON (converted by G_mapToInternalMessage), so we prefer
       the original plaintext from original_message.content for display.
       Uses effectiveRole instead of role so that legacy assistant messages with
       waiting_for_user status (persisted before role fix) also render as system notices. -->
  <div class="chat-message system" class:compression-summary={isCompressionSummary}>
    {#if isCompressionSummary}
      <!-- Compression summary: wider card with expand/collapse.
           Rendered as a styled card instead of the small centered notice. -->
      <div class="compression-summary-card">
        <div class="compression-summary-header">
          <span class="compression-summary-icon">&#x1F4DD;</span>
          <span class="compression-summary-title">{$text('chat.compression.summary_title')}</span>
        </div>
        <div class="compression-summary-body" class:expanded={compressionExpanded}>
          <ReadOnlyMessage
            content={compressionPreviewMarkdown}
            selectable={true}
            role="system"
            _embedUpdateTimestamp={_embedUpdateTimestamp}
          />
        </div>
        {#if compressionNeedsExpand}
          <button
            class="compression-summary-toggle"
            type="button"
            data-testid="compression-summary-toggle"
            onclick={() => { compressionExpanded = !compressionExpanded; }}
          >
            {compressionExpanded ? $text('common.show_less') : $text('chat.compression.show_more')}
          </button>
        {/if}
      </div>
    {:else}
    <SystemMessageNotice>
      {#if status === 'waiting_for_user' && isCreditsRestored}
        <!-- Credits restored: show positive message + Resend button.
             The original rejection text is replaced so the chat looks clean after recovery. -->
        <span class="system-message-text credits-restored-text">
          {$text('chat.credits_restored_message')}
        </span>
        <button
          class="system-message-action-btn credits-restored-btn"
          onclick={onResend}
        >
          {$text('chat.credits_restored_resend')}
        </button>
      {:else}
        <!-- Normal system message (e.g., credit rejection notice) -->
        {#if voiceCallEvent}<VoiceCallEventNotice event={voiceCallEvent} />
        {:else if memoryRequestTimedOut}<span class="system-message-text" data-testid="memory-request-timed-out">{$text('voice_call_events.memory_request_timed_out')}</span>
        {:else if orchestrationEvent}<ChatOrchestrationEventNotice event={orchestrationEvent} title={orchestrationTitle} onOpen={(id) => void openLinkedChat(id)} />
        {:else if phaseEvent}<FocusPhaseNotice event={phaseEvent} />
        {:else if anonymousFeatureNotice}
          <span class="system-message-text" data-testid="anonymous-feature-notice">
            <a href="/#signup/basics" class="anonymous-signup-link" data-testid="anonymous-signup-link" onclick={openAnonymousSignup}>{$text('chat.anonymous_free_usage.signup_now')}</a>{' '}{$text('chat.anonymous_free_usage.signup_benefits')}
          </span>
        {:else}<span class="system-message-text" data-testid="system-message-text">{systemMessageText}</span>{/if}
        {#if canCancelConnectedAccountReceipt}
          <button
            class="system-message-action-btn"
            data-testid="connected-account-cancel-button"
            disabled={connectedAccountCancelLoading}
            onclick={handleConnectedAccountCancel}
          >
            {connectedAccountCancelLoading ? $text('chat.connected_account_receipts.cancelling') : $text('chat.connected_account_receipts.press_to_cancel')}
          </button>
        {/if}
        {#if canUndoConnectedAccountReceipt}
          <button
            class="system-message-action-btn"
            data-testid="connected-account-undo-button"
            disabled={connectedAccountUndoLoading}
            onclick={handleConnectedAccountUndo}
          >
            {connectedAccountUndoLoading ? $text('chat.connected_account_receipts.undoing') : $text('chat.connected_account_receipts.undo')}
          </button>
        {/if}
        {#if connectedAccountUndoError}
          <span class="system-message-text system-message-error">{connectedAccountUndoError}</span>
        {/if}
        {#if connectedAccountCancelError}
          <span class="system-message-text system-message-error">{connectedAccountCancelError}</span>
        {/if}
        {#if status === 'waiting_for_user'}
          <!-- Credit rejection: show a button to navigate to billing/buy-credits -->
          <button
            class="system-message-action-btn"
            onclick={() => {
              settingsDeepLink.set('billing/buy-credits');
              panelState.openSettings();
            }}
          >
            {$text('common.buy_credits')}
          </button>
        {/if}
      {/if}
    </SystemMessageNotice>
    {/if}
  </div>
{:else}
<div class="chat-message {effectiveRole}" class:pending={status === 'sending' || status === 'waiting_for_internet'} class:assistant={effectiveRole === 'assistant'} class:user={effectiveRole === 'user'} class:remote-human={isRemoteHuman} class:mobile-stacked={(effectiveRole === 'assistant' || isRemoteHuman) && shouldStackMobile} data-testid={isRemoteHuman ? 'remote-human-message' : undefined}>
  {#if effectiveRole === 'assistant' && !awaitingCallMate}
    <!-- Mate profile image: clickable for real mates (opens mate detail in settings) -->
    {#if importedProvider}
      <div
        class="imported-provider-profile"
        class:imported-provider-profile-small-mobile={shouldStackMobile}
        data-testid="imported-provider-profile"
        data-provider-category={category}
        role="img"
        aria-label={assistantDisplayName}
      >
        <Icon name={importedProvider.iconName} type="provider" size={shouldStackMobile ? '25px' : '60px'} noMargin={true} noAnimation={true} ariaHidden={true} />
      </div>
    {:else if isOpenMatesIdentity}
      <img
        class="imported-provider-profile"
        class:imported-provider-profile-small-mobile={shouldStackMobile}
        data-testid="openmates-profile"
        src="/favicon.svg"
        alt="OpenMates"
      />
    {:else if isMateClickable}
      <button
        type="button"
        class="mate-profile-link"
        onclick={openMateSettings}
        aria-label={displayName}
        title={displayName}
      >
        <div class="mate-profile {category || 'default'}" data-testid="mate-profile" class:mate-profile-small-mobile={shouldStackMobile}></div>
      </button>
    {:else}
      <div class="mate-profile {category || 'default'}" data-testid="mate-profile" class:mate-profile-small-mobile={shouldStackMobile}></div>
    {/if}
  {/if}
  {#if isRemoteHuman}
    {#if hasRemoteHumanIdentity}
      <button type="button" class="remote-human-profile remote-human-profile-link" class:remote-human-profile-small-mobile={shouldStackMobile} data-testid="remote-human-profile" aria-label={remoteHumanName} onclick={openRemoteHumanSettings}>
        {#if remoteHumanAvatarUrl}<img src={remoteHumanAvatarUrl} alt="" data-testid="remote-human-avatar-image" />{:else}{remoteHumanName.slice(0, 1).toLocaleUpperCase()}{/if}
      </button>
    {:else}
      <div class="remote-human-profile" class:remote-human-profile-small-mobile={shouldStackMobile} data-testid="remote-human-profile" role="img" aria-label={remoteHumanName}>
        {#if remoteHumanAvatarUrl}<img src={remoteHumanAvatarUrl} alt="" data-testid="remote-human-avatar-image" />{:else}{remoteHumanName.slice(0, 1).toLocaleUpperCase()}{/if}
      </div>
    {/if}
  {/if}

  {#if role === 'user' && creatorSenderId}
    <button type="button" class="creator-sent-label" data-testid="creator-sent-label"
      onclick={() => void openLinkedChat(creatorSenderId!)}>{$text('chat_orchestration_events.creator_sent_label', { values: { title: creatorSenderTitle ?? '' } })}</button>
  {/if}

  <div class="message-align-{role === 'user' && !isRemoteHuman ? 'right' : 'left'}" class:mobile-full-width={(role === 'assistant' || isRemoteHuman) && shouldStackMobile} class:mobile-compact={role === 'user' && !isRemoteHuman && shouldStackMobile} class:transient-assistant-lane={isTransientResponse}>
    <div 
      bind:this={messageContentElement}
      class="{role === 'user' && !isRemoteHuman ? 'user' : 'mate'}-message-content {animated ? 'message-animated' : ''}"
      class:interactive-response-bubble={isInteractiveResponseMessage}
      class:assistant-response-active={responseActive}
      class:assistant-response-transient={isTransientResponse}
      class:assistant-response-bubble={role === 'assistant'}
      data-testid="{role === 'user' && !isRemoteHuman ? 'user' : 'mate'}-message-content"
      style="opacity: {defaultHidden ? '0' : '1'};"
      role="article"
      oncontextmenu={handleMessageContextMenu}
      ontouchstart={handleMessageTouchStart}
      ontouchmove={handleMessageTouchMove}
      ontouchend={handleMessageTouchEnd}
      ontouchcancel={handleMessageTouchEnd}
    >
      {#if isForgottenMessage}
        <button
          type="button"
          class="remember-forgotten-message-pill"
          data-testid="remember-forgotten-message"
          onclick={handleRememberMessage}
        >
          <span class="remember-forgotten-message-icon" aria-hidden="true"></span>
          <span>{$text('chat.compression.remember_this_message')}</span>
        </button>
      {/if}

      {#if role === 'assistant' && (!awaitingCallMate || isTransientResponse)}
        <div class="assistant-identity-row" class:transient={isTransientResponse} data-testid="assistant-identity-row">
          {#if isMateClickable}
            <button
              type="button"
              class="chat-mate-name chat-mate-name-link"
              data-testid="chat-mate-name"
              onclick={openMateSettings}
            >{assistantDisplayName}</button>
          {:else if !awaitingCallMate}
            <div class="chat-mate-name" data-testid="chat-mate-name">{assistantDisplayName}</div>
          {/if}
          {#if isTransientResponse}
            <span class="assistant-transient-thinking" data-testid="assistant-transient-thinking" role="status">
              <span class="assistant-status-ai-glyph" data-testid="assistant-status-ai-glyph" aria-hidden="true"></span>
              {$text('chat.thinking.header_streaming')}
            </span>
          {/if}
          {#if onSpeak && status !== 'streaming' && status !== 'processing'}
            <button
              type="button"
              class="assistant-speech-action"
              data-testid="assistant-message-speak"
              onclick={onSpeak}
              aria-label={$text('chat.assistant_speech.speak_response')}
            >
              <Icon name="audio" size="16px" noMargin={true} />
              <span data-testid="assistant-message-speak-label">{$text('chat.assistant_speech.speak_response')}</span>
            </button>
          {/if}
        </div>
      {:else if isRemoteHuman}
        {#if hasRemoteHumanIdentity}
          <button type="button" class="chat-mate-name chat-mate-name-link" data-testid="remote-human-name" onclick={openRemoteHumanSettings}>{remoteHumanName}</button>
        {:else}
          <div class="chat-mate-name" data-testid="remote-human-name">{remoteHumanName}</div>
        {/if}
      {/if}

      <div class="chat-message-text" class:has-loaded-memories={loadedMemories.length > 0}>
        {#if activeHighlight && activeHighlightRect}
          <HighlightCommentPopover
            highlight={activeHighlight}
            anchorRect={activeHighlightRect}
            isAuthor={$myHighlightIdsStore.has(activeHighlight.id) || $userProfile.user_id === activeHighlight.author_user_id}
            initialEditMode={popoverInEditMode}
            onSaveComment={handlePopoverSave}
            onDelete={handlePopoverDelete}
            onClose={handlePopoverClose}
          />
        {/if}
        <!-- Floating selection toolbar — appears whenever this message owns
             a non-collapsed text selection. Primary entry point for touch
             devices (iOS/iPadOS suppress our contextmenu path). -->
        <MessageSelectionToolbar
          show={selectionToolbarVisible && !!messageId && $authStore.isAuthenticated && !isSharedReadOnly}
          anchorRect={selectionToolbarRect}
          onHighlight={handleToolbarHighlight}
          onHighlightAndComment={handleToolbarHighlightAndComment}
          showExplainInNewChat={role === 'assistant' && !isForkDisabled && !isSharedReadOnly}
          onExplainInNewChat={handleExplainInNewChatFromSelection}
        />

        <!-- Keep approval/progress controls visible while the assistant turn is pending. -->
        {#if subChatConfirmationRequest && subChatsOfThisMessage.length === 0 && role === 'assistant'}
          <div class="sub-chat-confirmation-card" data-testid="sub-chat-confirmation-card">
            <div class="sub-chat-confirmation-header">
              <div class="sub-chat-confirmation-icon" aria-hidden="true">
                <Icon name="sparkles" size="22px" />
              </div>
              <div>
                <h3 data-testid="sub-chat-confirmation-title">
                  {$text('chat.sub_chats.confirmation_title', { values: { count: subChatConfirmationRequest.sub_chats.length } })}
                </h3>
                <p>
                  {$text('chat.sub_chats.confirmation_description', { values: { auto: subChatConfirmationRequest.max_auto_sub_chats ?? 3, max: subChatConfirmationRequest.max_direct_sub_chats ?? 20 } })}
                </p>
              </div>
            </div>

            <div class="sub-chat-confirmation-list" data-testid="sub-chat-confirmation-list">
              {#each subChatConfirmationRequest.sub_chats.slice(0, 5) as sc, index (sc.id)}
                <div class="sub-chat-confirmation-item" data-testid="sub-chat-confirmation-item">
                  <span>{index + 1}</span>
                  <p>{sc.prompt}</p>
                </div>
              {/each}
              {#if subChatConfirmationRequest.sub_chats.length > 5}
                <div class="sub-chat-confirmation-more">
                  {$text('chat.sub_chats.confirmation_more', { values: { count: subChatConfirmationRequest.sub_chats.length - 5 } })}
                </div>
              {/if}
            </div>

            <div class="sub-chat-confirmation-actions">
              <button
                type="button"
                class="sub-chat-confirmation-primary"
                data-testid="sub-chat-confirm-start-all"
                disabled={subChatConfirmationSubmitting}
                onclick={() => sendSubChatConfirmation('approve')}
              >
                {$text('chat.sub_chats.start_all', { values: { count: subChatConfirmationRequest.sub_chats.length } })}
              </button>
              <button
                type="button"
                class="sub-chat-confirmation-secondary"
                data-testid="sub-chat-confirm-start-first"
                disabled={subChatConfirmationSubmitting}
                onclick={() => sendSubChatConfirmation('approve', subChatConfirmationRequest?.max_auto_sub_chats ?? 3)}
              >
                {$text('chat.sub_chats.start_first', { values: { count: subChatConfirmationRequest.max_auto_sub_chats ?? 3 } })}
              </button>
              <button
                type="button"
                class="sub-chat-confirmation-ghost"
                data-testid="sub-chat-confirm-cancel"
                disabled={subChatConfirmationSubmitting}
                onclick={() => sendSubChatConfirmation('cancel')}
              >
                {$text('common.cancel')}
              </button>
            </div>
          </div>
        {/if}

        {#if subChatProgress?.execution_mode === 'sequential' && role === 'assistant'}
          {@const progressTotal = Math.max(subChatProgress.total ?? subChatsOfThisMessage.length, 1)}
          {@const progressCompleted = Math.min(subChatProgress.completed ?? 0, progressTotal)}
          <div class="sub-chat-progress" data-testid="sub-chat-progress">
            <div class="sub-chat-progress-row">
              <span data-testid="sub-chat-progress-label">
                {subChatProgress.status === 'stopping'
                  ? $text('chat.sub_chats.progress_stopping')
                  : $text('chat.sub_chats.progress_label', { values: { completed: progressCompleted, total: progressTotal } })}
              </span>
              {#if subChatProgress.status !== 'stopped' && subChatProgress.status !== 'completed'}
                <button
                  type="button"
                  class="sub-chat-stop-button"
                  data-testid="sub-chat-stop-button"
                  disabled={subChatStopSubmitting || subChatProgress.status === 'stopping'}
                  onclick={stopSequentialSubChats}
                >
                  {$text('chat.sub_chats.stop_queue')}
                </button>
              {/if}
            </div>
            <div class="sub-chat-progress-track" aria-hidden="true">
              <div class="sub-chat-progress-fill" style={`width: ${(progressCompleted / progressTotal) * 100}%`}></div>
            </div>
          </div>
        {/if}

        {#if subChatContextMenuVisible && subChatContextMenuChat}
          <ChatContextMenu
            x={subChatContextMenuX}
            y={subChatContextMenuY}
            show={subChatContextMenuVisible}
            chat={subChatContextMenuChat}
            hideSelect={true}
            hideVisibility={true}
            hidePin={true}
            hideReadStatus={true}
            selectMode={false}
            selectedChatIds={new Set<string>()}
            downloading={subChatDownloading}
            on:close={handleSubChatMenuAction}
            on:download={handleSubChatMenuAction}
            on:copy={handleSubChatMenuAction}
            on:delete={handleSubChatMenuAction}
            on:share={handleSubChatMenuAction}
          />
        {/if}

        <!-- Scoped wrapper for the rendered message body. Highlight capture
             and resolution use this narrow element so overlay/toolbar/popover
             text, thinking content, and truncation controls never leak into
             the TreeWalker that computes text-quote anchors. -->
        {#if workflowRun && !$chatDebugStore.rawTextMode}
          <div class="workflow-run-provenance" data-testid="workflow-run-provenance">
            <WorkflowRunActivity workflowId={workflowRun.workflowId} runId={workflowRun.runId}
              title={workflowRun.title} description={workflowRun.description} startedAt={workflowRun.startedAt}
              allowLookup={$authStore.isAuthenticated && !isSharedReadOnly} onFullscreen={openWorkflowRun} />
          </div>
        {/if}
        <div class="chat-message-body" class:has-workflow-run={!!workflowRun} bind:this={messageBodyElement}>
          {#if role === 'assistant' && !hasSkillActivity && (thinkingContent || isThinkingStreaming || (loadedMemories.length > 0 && subChatsOfThisMessage.length === 0))}
            <AssistantActivityGroup thinkingContent={thinkingContent || ''} thinkingStreaming={isThinkingStreaming}
              active={responseActive && (isThinkingStreaming || loadedMemories.length > 0)} chatId={currentChatId}
              {loadedMemories}
              {piiMappings} {piiRevealed} />
          {/if}
          <!-- Highlight overlay: yellow boxes drawn over rendered text. Nested
               inside messageBodyElement so the overlay's inset:0 layer and the
               per-box coordinates share the same origin. -->
          {#if messageId && messageHighlights.length > 0}
            <MessageHighlightOverlay
              bind:this={overlayRef}
              contentRoot={messageBodyElement ?? null}
              highlights={messageHighlights}
              recomputeKey={highlightRecomputeKey + contentReadyCounter}
              focusedId={activeHighlightId}
              onHighlightClick={handleHighlightBoxClick}
            />
          {/if}

          {#if $chatDebugStore.rawTextMode}
            <!-- Debug mode: render raw stored content without any processing -->
            <pre class="debug-raw-content selectable">{debugRawContent}</pre>
          {:else if showFullMessage && fullContent}
            <ReadOnlyMessage
                bind:this={readOnlyMessageComponent}
                content={fullContent}
                chatId={currentChatId}
                isStreaming={status === 'streaming'}
                {_embedUpdateTimestamp}
                {selectable}
                {piiMappings}
                {piiRevealed}
                {role}
                speechActiveSegment={blockSpeechSegment}
                speechPlaying={blockSpeechSegment !== null}
                on:message-embed-click={handleEmbedClick}
            />
          {:else if hasExampleChatsPlaceholder}
            <!-- Demo chat with {example_chats_group} placeholder - use special component -->
            <DemoMessageContent
                content={originalMarkdownContent}
                chatId={currentChatId}
                isStreaming={status === 'streaming'}
                {selectable}
            />
          {:else if role === 'assistant' && hasSkillActivity && activityRuns}
            {#each activityRuns as run (run.id)}
              {#if run.kind === 'skills'}
                <AssistantActivityGroup
                  document={run.document} appIds={run.appIds}
                  trackPendingSkills={isVoiceCallTranscript}
                  thinkingContent={run.id === firstSkillActivityId ? (thinkingContent || '') : ''}
                  thinkingStreaming={run.id === firstSkillActivityId && isThinkingStreaming}
                  loadedMemories={run.id === firstSkillActivityId ? loadedMemories : []}
                  active={responseActive && activityRuns[activityRuns.length - 1]?.id === run.id}
                  chatId={currentChatId}
                  embedUpdateTimestamp={_embedUpdateTimestamp} {piiMappings} {piiRevealed}
                  onEmbedClick={handleEmbedClick}
                  workedInSubChats={!hasInlineSubChatBatch && subChatsOfThisMessage.length > 0 && run.id === legacySubChatActivityId}
                  subChatsActive={!hasInlineSubChatBatch && run.id === legacySubChatActivityId && legacySubChatsActive}
                >
                  {#if !hasInlineSubChatBatch && subChatsOfThisMessage.length > 0 && run.id === legacySubChatActivityId}
                    {@render legacySubChatCards()}
                  {/if}
                </AssistantActivityGroup>
              {:else}
                <ReadOnlyMessage
                  bind:this={readOnlyMessageComponent}
                  content={run.document} chatId={currentChatId}
                  isStreaming={status === 'streaming'} {_embedUpdateTimestamp}
                  {selectable} {piiMappings} {piiRevealed} {role}
                  speechActiveSegment={blockSpeechSegment}
                  speechPlaying={blockSpeechSegment !== null}
                  on:message-embed-click={handleEmbedClick}
                />
              {/if}
            {/each}
          {:else}
            <ReadOnlyMessage
                bind:this={readOnlyMessageComponent}
                content={pendingUploadPreviewContent ?? assistantBodyContent}
                chatId={currentChatId}
                isStreaming={status === 'streaming'}
                {_embedUpdateTimestamp}
                {selectable}
                {piiMappings}
                {piiRevealed}
                {role}
                speechActiveSegment={blockSpeechSegment}
                speechPlaying={blockSpeechSegment !== null}
                on:message-embed-click={handleEmbedClick}
            />
          {/if}

        </div>

        {#if !hasInlineSubChatBatch && subChatsOfThisMessage.length > 0 && role === 'assistant' && !hasSkillActivity}
          <AssistantActivityGroup workedInSubChats chatId={currentChatId} subChatsActive={legacySubChatsActive}
            loadedMemories={thinkingContent || isThinkingStreaming ? [] : loadedMemories}>
            {@render legacySubChatCards()}
          </AssistantActivityGroup>
        {/if}

        {#if is_truncated && role === 'user'}
          <div class="message-truncation-controls">
            {#if !showFullMessage}
              <button 
                class="show-full-message-btn"
                onclick={handleShowFullMessage}
                disabled={isLoadingFullContent}
              >
                {#if isLoadingFullContent}
                  {$text('common.loading')}
                {:else}
                  {$text('chat.show_full_message')}
                {/if}
              </button>
            {:else}
              <button 
                class="hide-full-message-btn"
                onclick={handleHideFullMessage}
              >
                {$text('common.show_less')}
              </button>
            {/if}
          </div>
        {/if}
        {#if role === 'assistant' && responseActive && !isTransientResponse && !isVoiceCallTranscript}
          <div class="assistant-response-status" data-testid="assistant-response-status" role="status">
            <span class="assistant-status-ai-glyph" data-testid="assistant-status-ai-glyph" aria-hidden="true"></span>
            {responseStatus}
            {#if onStopIndependentReply}
              <button type="button" class="assistant-stop-button"
                onclick={onStopIndependentReply} data-testid="independent-reply-stop">{$text('common.stop')}</button>
            {/if}
          </div>
        {/if}
      </div>

      {#if showMenu}
        {@const isFocusMode = menuType === 'focusMode'}
        <!-- Copy is available for all finished embeds outside focus mode.
             Each embed type has a specific handler in handleMenuAction; unknown types
             fall back to a generic decodedContent serializer so every future embed
             automatically gets a working Copy button without any extra wiring. -->
        {@const showCopyAction = !isFocusMode}
        {@const showDownloadAction = !isFocusMode && (
          menuType === 'code' || menuType === 'video-transcript' || menuType === 'pdf' ||
          /* App-skill-use embeds that support download (matching fullscreen onDownload capability) */
          (selectedAppId === 'images') ||
          (selectedAppId === 'docs') ||
          (selectedAppId === 'sheets')
        )}
        {@const showAddMemoryAction = !isFocusMode && $authStore.isAuthenticated && isSelectedEmbedMemorySupported()}
        {@const addMemoryActionLabel = isSelectedEmbedSaved() ? 'Saved' : 'Save'}
        <!-- 
          EmbedContextMenu uses callback props instead of Svelte events because
          the menu element is moved to document.body to escape stacking contexts,
          which breaks Svelte's event dispatching system.
        -->
        <EmbedContextMenu
          x={menuX}
          y={menuY}
          show={showMenu}
          embedType={embedType}
          showView={!isFocusMode}
          showShare={!isFocusMode}
          showCopy={showCopyAction}
          showDownload={showDownloadAction}
          showAddMemory={showAddMemoryAction}
          addMemoryLabel={addMemoryActionLabel}
          showDeactivate={isFocusMode}
          showDetails={isFocusMode}
          messageId={messageId}
          onClose={() => {
            showMenu = false;
            selectedNode = null;
            selectedDomEmbedId = null;
          }}
          onView={() => handleMenuAction('view')}
          onShare={() => handleMenuAction('share')}
          onCopy={() => handleMenuAction('copy')}
          onDownload={() => handleMenuAction('download')}
          onAddMemory={handleToggleSelectedEmbedSaved}
          onDeactivate={() => handleMenuAction('deactivate')}
          onDetails={() => handleMenuAction('details')}
        />
      {/if}

       {#if showMessageMenu}
         <MessageContextMenu
           x={messageMenuX}
           y={messageMenuY}
           show={showMessageMenu}
            onClose={() => showMessageMenu = false}
            onCopy={handleCopyMessage}
            onCopyLink={messageId && original_message?.chat_id && !isSharedReadOnly ? handleCopyMessageLink : undefined}
            onSelect={handleSelectMessage}
           onDelete={messageId && !isFirstMessage ? handleDeleteMessage : undefined}
           disableDelete={isFirstMessage}
           onEdit={role === 'user' && isOwnUserMessage && messageId && original_message?.queue_dispatch_status !== 'paused' ? handleEdit : undefined}
           onFork={handleFork}
           disableFork={isForkDisabled}
           onHighlight={messageId && !isSharedReadOnly ? handleHighlightAction : undefined}
            onHighlightAndComment={messageId && !isSharedReadOnly ? handleHighlightAndCommentAction : undefined}
            onExplainInNewChat={messageId && !isSharedReadOnly && !isForkDisabled ? handleExplainInNewChatFromSelection : undefined}
            onRemember={isForgottenMessage ? handleRememberMessage : undefined}
            hideHighlight={!cachedSelectionAnchor || isSharedReadOnly}
           {messageId}
           {userMessageId}
           {role}
         />
       {/if}
    </div>
    {#if role === 'user' && !isRemoteHuman && queueActions}
      <QueuedFollowupControls
        mode={queueActions.mode}
        busy={queueActions.busy}
        error={queueActions.error}
        onEdit={queueActions.onEdit}
        onSteer={queueActions.onSteer}
      />
    {/if}
    {#if role === 'user' && original_message?.queue_dispatch_status === 'paused'}
      <p class="queued-followup-paused" class:remote={isRemoteHuman} data-testid="queued-followup-paused" role="status">
        {$text('chats.queued_followup.paused')}
      </p>
    {/if}
    {#if role === 'assistant' && responseActive && model_name}
      <div class="generated-by-container active-attribution" data-testid="generated-by-container"><span class="generated-by" data-testid="using-model">{$text('chat.using_model', { values: { model: getModelDisplayName(model_name) } })}{regionFlag ? ` ${regionFlag}` : ''}</span></div>
    {/if}
    {#if role === 'assistant' && !responseActive && !isTransientResponse && (model_name || onSpeak || bookmarkAction)}
      <div class="generated-by-container" data-testid="generated-by-container">
        {#if model_name}
          <button class="generated-by" data-testid="generated-by" style="all: unset; cursor: pointer; font-size: 14px; color: var(--color-grey-60); flex-basis: {shouldStackMobile ? '100%' : 'auto'};" onclick={handleGeneratedByClick}>{$text('chat.generated_by', { values: { model: getModelDisplayName(model_name) } })}{regionFlag ? ` ${regionFlag}` : ''}</button>
        {/if}
        <button
          type="button"
          class="message-action-btn copy-message-btn"
          data-testid="copy-message-button"
          onclick={() => handleCopyMessage(false)}
          aria-label={$text('chat.copy_message')}
          use:tooltip
        >
          <span class="clickable-icon icon_copy" aria-hidden="true"></span>
        </button>
        {#if bookmarkAction}
          <MessageBookmarkButton active={bookmarkAction.active} onToggle={bookmarkAction.onToggle} />
        {/if}
        {#if exampleResponseCredits !== null}
          <button class="generated-by-cost" data-testid="generated-by-cost" onclick={handleGeneratedByCostClick}>
            {$text('chat.generated_by_cost', { values: { credits: formatCredits(exampleResponseCredits) } })}
          </button>
        {/if}
        <button
          type="button"
          class="message-action-btn report-bad-answer-btn"
          onclick={handleReportBadAnswer}
          aria-label={$text('chat.report_bad_answer.button_text')}
          use:tooltip
        >
          <span class="clickable-icon icon_thumbsdown" aria-hidden="true"></span>
        </button>
      </div>
    {/if}
    {#if showEmbedErrorBanner}
      <div class="embed-error-banner" data-testid="embed-error-banner">
        <span class="embed-error-text">
          {$text('chat.embed_error.message')}
          <span class="embed-error-link" onclick={handleReportEmbedError} onkeydown={(e) => { if (e.key === 'Enter') handleReportEmbedError(); }} role="button" tabindex="0">
            {$text('chat.embed_error.report_link')}
          </span>
        </span>
      </div>
    {/if}
    {#if messageStatusText}
      <div class="message-status">
        {messageStatusText}
      </div>
    {/if}
    {#if status === 'waiting_for_upload' && uploadEmbedProgressList.length > 0}
      <!-- Per-embed upload progress bars shown under queued messages -->
      <div class="upload-progress-list">
        {#each uploadEmbedProgressList as embedProg (embedProg.embedId)}
          <div class="upload-progress-item">
            <span class="upload-progress-label">{embedProg.label}</span>
            {#if embedProg.status === 'uploading'}
              <span class="upload-progress-text">
                {$text('enter_message.upload_progress.uploading', { values: { percent: embedProg.uploadPercent } })}
              </span>
              <div class="upload-progress-bar-track">
                <div class="upload-progress-bar-fill" style="width: {embedProg.uploadPercent}%"></div>
              </div>
            {:else if embedProg.status === 'transcribing'}
              <span class="upload-progress-text">{$text('enter_message.upload_progress.transcribing')}</span>
            {:else if embedProg.status === 'correcting'}
              <span class="upload-progress-text">{$text('app_skills.audio.transcribe.auto_correcting')}</span>
            {:else if embedProg.status === 'processing'}
              <span class="upload-progress-text">{$text('common.processing')}</span>
            {:else if embedProg.status === 'error'}
              <span class="upload-progress-text upload-progress-error">{$text('common.upload_failed')}</span>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
    
    <!-- Memories action summary (only for user messages) -->
    <!-- This data comes from system messages stored in chat history and synced across devices -->
    <!-- Display name and icon are loaded client-side from app metadata (not stored in message) -->
    {#if role === 'user' && appSettingsMemoriesResponse}
      <div class="app-settings-memories-summary" data-testid="app-settings-memories-summary">
        {#if appSettingsMemoriesResponse.action === 'included' && appSettingsMemoriesResponse.categories}
          <span class="summary-label">{$text('chat.permissions.included_summary')}:</span>
          <div class="summary-categories">
            {#if includedMemories.length > 0}
              <IncludedMemoryPills memories={includedMemories} onOpen={openIncludedMemory} />
            {/if}
            {#each appSettingsMemoriesResponse.categories.filter((cat) => cat.appId !== MEMORY_RESPONSE_APP_ID) as cat}
              <button 
                type="button"
                class="category-badge"
                data-testid="app-settings-memory-category-badge"
                onclick={() => {
                  // Account memories open the Memories hub; other categories open their app.
                  const path = cat.appId === 'openmates' ? 'settings_memories' : `apps/${cat.appId}`;
                  settingsDeepLink.set(path);
                  panelState.openSettings();
                }}
              >
                <Icon 
                  name={cat.appId} 
                  type="app" 
                  size="18px"
                  noAnimation={true}
                />
                <span class="badge-text">{getCategoryDisplayName(cat)} ({cat.entryCount})</span>
              </button>
            {/each}
          </div>
        {:else if appSettingsMemoriesResponse.action === 'rejected'}
          <span class="summary-rejected">{$text('chat.permissions.rejected_summary')}</span>
        {/if}
      </div>
    {/if}
  </div>
</div>
{/if}

{#if showFullscreen}
    <CodeFullscreen 
        code={fullscreenData.code}
        filename={fullscreenData.filename}
        language={fullscreenData.language}
        lineCount={fullscreenData.lineCount}
        onClose={handleCloseFullscreen}
    />
{/if}

<style>
  .creator-sent-label {
    display: block; margin: 0 var(--spacing-4, 16px) var(--spacing-1, 4px) auto; padding: 0; width: fit-content;
    background: none; border: 0; font: inherit; font-size: var(--font-size-xs, 12px);
    color: var(--color-grey-60); cursor: pointer;
  }
  .creator-sent-label:hover { text-decoration: underline; }

  .assistant-response-active {
    position: relative;
    padding-bottom: var(--spacing-5);
  }
  /* Overlap the opaque tail with the bubble so the two paint as one shape.
     The parent bubble's drop shadow then covers both surfaces together. */
  .mate-message-content.assistant-response-bubble::before {
    inset-inline-start: -10px;
    top: 10px;
    width: 13px;
    height: 20px;
    background: var(--color-grey-0);
    -webkit-mask: none;
    mask: none;
    clip-path: polygon(100% 0, 100% 100%, 0 50%);
  }
  /* Stacked (mobile) layout: the avatar sits above the bubble, so the tail is an
     upward triangle on the bubble's top edge, overlapping it by 3px to stay attached. */
  .chat-message.assistant.mobile-stacked .mate-message-content.assistant-response-bubble::before {
    transform: none;
    inset-inline-start: 5.5px; /* centred under the 25px avatar: 12.5px - width / 2 */
    top: -7px;
    width: 14px;
    height: 10px;
    clip-path: polygon(0 100%, 100% 100%, 50% 0);
  }
  .assistant-response-active::after {
    content: '';
    position: absolute;
    inset-inline: var(--spacing-5);
    bottom: 3px;
    height: 16px;
    border-radius: 0 0 var(--radius-4) var(--radius-4);
    background: linear-gradient(90deg, #ff6882, #ffcc73, #76dca2, #80c8f5, #c7a3ee, #ff6882);
    background-size: 200% 100%;
    opacity: .7;
    filter: blur(5px);
    -webkit-mask-image: linear-gradient(to bottom, transparent, #000);
    mask-image: linear-gradient(to bottom, transparent, #000);
    animation: response-rainbow-flow 3s linear infinite;
    pointer-events: none;
  }
  /* The background image is wider than the bubble: 200% -> 0% moves it right. */
  @keyframes response-rainbow-flow {
    from { background-position: 200% 0; }
    to { background-position: 0% 0; }
  }
  @media (prefers-reduced-motion: reduce) { .assistant-response-active::after { animation: none; } }
  .transient-assistant-lane { width: 100%; }
  .assistant-response-transient { padding-block: var(--spacing-2) var(--spacing-3); }
  .assistant-response-transient .chat-message-text:not(.has-loaded-memories) { display: none; }
  .assistant-identity-row.transient { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); width: 100%; }
  .assistant-transient-thinking { display: inline-flex; align-items: center; gap: var(--spacing-2); grid-column: 2; color: var(--color-primary-start); white-space: nowrap; font-size: var(--font-size-small); }
  .assistant-response-status { display: flex; justify-content: center; align-items: center; gap: var(--spacing-2); color: var(--color-primary-start); font-size: var(--font-size-small); padding-top: var(--spacing-2); text-align: center; }
  .assistant-status-ai-glyph { display: inline-block; flex: 0 0 14px; width: 14px; height: 14px; background: var(--color-primary-start); -webkit-mask: var(--icon-url-ai) center / contain no-repeat; mask: var(--icon-url-ai) center / contain no-repeat; }

  .remote-human-profile {
    width: 60px;
    height: 60px;
    margin: var(--mate-profile-margin);
    border-radius: var(--radius-full);
    background: var(--color-grey-blue);
    color: var(--color-grey-100);
    box-shadow: 0px 4px 4px 0px rgba(0, 0, 0, 0.25);
    display: grid;
    place-items: center;
    font-weight: 700;
    flex-shrink: 0;
    overflow: hidden;
    padding: 0;
  }
  .remote-human-profile-link { border: 0; cursor: pointer; min-width: 0; filter: none; }
  .remote-human-profile-link:hover { opacity: 0.8; scale: 1; background: var(--color-grey-blue); }
  .remote-human-profile-link:active { scale: 1; background: var(--color-grey-blue); filter: none; }
  .remote-human-profile-link:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
  .remote-human-profile-small-mobile { width: 25px; height: 25px; margin-block: 0 8px; margin-inline: 0; }
  .chat-message.remote-human.mobile-stacked { flex-direction: column; align-items: flex-start; }
  .chat-message.remote-human.mobile-stacked .message-align-left.mobile-full-width { max-width: 100%; padding-inline-end: 0; margin-inline-start: 0; }
  .chat-message.remote-human.mobile-stacked .mate-message-content { margin-right: 0; margin-top: 0; }
  .chat-message.remote-human.mobile-stacked .mate-message-content::before { transform: rotate(90deg); left: 20px; top: -12px; right: auto; bottom: auto; }
  .remote-human-profile img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .imported-provider-profile {
    width: 3.75rem;
    height: 3.75rem;
    margin: var(--mate-profile-margin);
    border-radius: var(--radius-full);
    background: var(--color-grey-0);
    box-shadow: var(--shadow-xs);
    display: grid;
    place-items: center;
    flex-shrink: 0;
    overflow: hidden;
  }

  .imported-provider-profile-small-mobile {
    width: 1.5625rem;
    height: 1.5625rem;
    margin-block: 0 0.5rem;
    margin-inline: 0;
  }

  /* System message notice: smaller text, centered, used for credit errors etc. */
  .chat-message.system {
    display: flex;
    justify-content: center;
    padding: 8px 0;
  }

  .system-message-text {
    font-size: var(--font-size-xs);
    line-height: 1.4;
    color: var(--color-grey-60, #888);
  }

  .anonymous-signup-link {
    color: var(--color-button-primary);
    text-decoration: underline;
    text-underline-offset: 0.15em;
  }

  .anonymous-signup-link:hover {
    color: var(--color-button-primary-hover);
  }

  .anonymous-signup-link:focus-visible {
    outline: 2px solid var(--color-button-primary);
    outline-offset: 2px;
    border-radius: var(--radius-2);
  }

  /* Action button inside system message notices (e.g., "Buy Credits" for insufficient credits).
     display:block ensures it appears on its own line below the notice text. */
  .system-message-action-btn {
    display: block;
    margin: 8px auto 0;
    padding: var(--spacing-3) var(--spacing-8);
    font-size: var(--font-size-xs);
    font-weight: 500;
    color: var(--color-text-on-primary, #fff);
    background: var(--color-button-primary, #e65c3a);
    border: none;
    border-radius: var(--radius-3);
    cursor: pointer;
    transition: opacity var(--duration-fast) var(--easing-default);
  }

  .system-message-action-btn:hover {
    opacity: 0.85;
  }

  .system-message-action-btn:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .system-message-error {
    display: block;
    margin-top: var(--spacing-3);
    color: var(--color-error);
  }

  /* Credits-restored variant: positive green tone to signal good news. */
  .credits-restored-text {
    color: var(--color-grey-80, #ccc);
  }

  .credits-restored-btn {
    background: var(--color-success, #28a745);
  }

  .sub-chats-carousel {
    display: flex;
    gap: var(--spacing-8);
    overflow-x: auto;
    overflow-y: hidden;
    padding: var(--spacing-6) var(--spacing-2) var(--spacing-8);
    margin-bottom: var(--spacing-6);
    scrollbar-width: none;
    -ms-overflow-style: none;
  }

  .sub-chats-carousel::-webkit-scrollbar {
    display: none;
  }

  .sub-chat-progress {
    width: min(100%, 640px);
    margin: 0 0 var(--spacing-6) 0;
    padding: var(--spacing-8) var(--spacing-10);
    border: 1px solid var(--color-grey-20);
    border-radius: var(--radius-7);
    background: var(--color-grey-0);
  }

  .sub-chat-progress-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-8);
    margin-bottom: var(--spacing-6);
    color: var(--color-font-primary);
    font-size: 0.85rem;
    font-weight: 600;
  }

  .sub-chat-stop-button,
  .assistant-stop-button {
    border: 0;
    border-radius: var(--radius-full);
    padding: var(--spacing-4) var(--spacing-8);
    color: var(--color-font-button);
    background: var(--color-button-primary);
    cursor: pointer;
    font: inherit;
    font-size: 0.8rem;
  }

  .sub-chat-stop-button:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .sub-chat-progress-track {
    height: 6px;
    overflow: hidden;
    border-radius: var(--radius-full);
    background: var(--color-grey-20);
  }

  .sub-chat-progress-fill {
    height: 100%;
    border-radius: inherit;
    background: var(--color-button-primary);
    transition: width 0.25s ease;
  }

  .sub-chat-confirmation-card {
    width: min(100%, 640px);
    margin: 0 0 14px 0;
    padding: 16px;
    border: 1px solid var(--color-grey-20);
    border-radius: 22px;
    background: var(--color-grey-0);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.12);
  }

  .sub-chat-confirmation-header {
    display: flex;
    gap: 12px;
    align-items: flex-start;
  }

  .sub-chat-confirmation-icon {
    width: 42px;
    height: 42px;
    flex: 0 0 42px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    color: var(--color-font-button);
    background: var(--color-button-primary);
  }

  .sub-chat-confirmation-header h3 {
    margin: 0 0 4px 0;
    font-size: 1rem;
    line-height: 1.25;
    color: var(--color-font-primary);
  }

  .sub-chat-confirmation-header p {
    margin: 0;
    color: var(--color-grey-70);
    font-size: 0.9rem;
    line-height: 1.35;
  }

  .sub-chat-confirmation-list {
    display: grid;
    gap: 8px;
    margin: 14px 0;
  }

  .sub-chat-confirmation-item {
    display: grid;
    grid-template-columns: 24px 1fr;
    gap: 8px;
    align-items: start;
    padding: 8px 10px;
    border-radius: 14px;
    background: var(--color-grey-10);
  }

  .sub-chat-confirmation-item span {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 999px;
    background: var(--color-grey-20);
    color: var(--color-font-primary);
    font-size: 0.75rem;
    font-weight: 700;
  }

  .sub-chat-confirmation-item p {
    margin: 0;
    color: var(--color-font-primary);
    font-size: 0.88rem;
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .sub-chat-confirmation-more {
    color: var(--color-grey-60);
    font-size: 0.84rem;
    padding: 0 10px;
  }

  .sub-chat-confirmation-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .sub-chat-confirmation-actions button {
    border: 0;
    border-radius: 999px;
    padding: 9px 13px;
    font-weight: 700;
    cursor: pointer;
  }

  .sub-chat-confirmation-actions button:disabled {
    opacity: 0.6;
    cursor: progress;
  }

  .sub-chat-confirmation-primary {
    background: var(--color-button-primary);
    color: var(--color-font-button);
  }

  .sub-chat-confirmation-secondary {
    background: var(--color-grey-10);
    color: var(--color-font-primary);
  }

  .sub-chat-confirmation-ghost {
    background: transparent;
    color: var(--color-grey-70);
  }

  .sub-chat-card {
    position: relative;
    flex: 0 0 300px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 300px;
    min-width: 300px;
    max-width: 300px;
    height: 200px;
    min-height: 200px;
    max-height: 200px;
    padding: 0;
    border: none;
    border-radius: 30px;
    background-color: transparent;
    cursor: pointer;
    overflow: hidden;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    box-shadow:
      0 8px 24px rgba(0, 0, 0, 0.16),
      0 2px 6px rgba(0, 0, 0, 0.1);
    transition:
      transform 0.15s ease-out,
      box-shadow 0.2s ease-out;
  }

  .sub-chat-card:hover,
  .sub-chat-card:active {
    background-color: transparent;
    filter: none;
    scale: 1;
  }

  .sub-chat-card:hover {
    transform: scale(0.98);
    box-shadow:
      0 4px 12px rgba(0, 0, 0, 0.12),
      0 1px 3px rgba(0, 0, 0, 0.08);
  }

  .sub-chat-card:active {
    transform: scale(0.96) !important;
    transition: transform 0.05s ease-out;
  }

  .sub-chat-card:focus {
    outline: 2px solid rgba(255, 255, 255, 0.5);
    outline-offset: 2px;
  }

  .sub-chat-status-pill {
    position: absolute;
    top: var(--spacing-8);
    left: var(--spacing-8);
    z-index: var(--z-index-raised-4);
    padding: 4px 9px;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.28);
    border: 1px solid rgba(255, 255, 255, 0.22);
    color: rgba(255, 255, 255, 0.92);
    font-size: var(--font-size-xxs);
    font-weight: 800;
    line-height: 1;
    max-width: calc(100% - var(--spacing-16));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub-chat-large-content {
    position: relative;
    z-index: var(--z-index-raised-3);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-2);
    width: 100%;
    max-width: 260px;
    padding: var(--spacing-8) var(--spacing-12);
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
  }

  .sub-chat-large-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
  }

  .sub-chat-large-title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    max-width: 100%;
    color: var(--color-font-button);
    font-size: var(--font-size-p);
    font-weight: 700;
    line-height: 1.3;
    text-align: center;
  }

  .sub-chat-large-summary {
    margin: 2px 0 0;
    color: rgba(255, 255, 255, 0.85);
    font-size: var(--font-size-xxs);
    font-weight: 500;
    line-height: 1.4;
    text-align: center;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .sub-chat-large-orbs {
    position: absolute;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
    border-radius: 30px;
  }

  .sub-chat-orb {
    position: absolute;
    width: 280px;
    height: 240px;
    background: radial-gradient(
      ellipse at center,
      var(--orb-color-b) 0%,
      var(--orb-color-b) 40%,
      transparent 85%
    );
    filter: blur(22px);
    opacity: 0.35;
    will-change: transform, border-radius;
  }

  .sub-chat-orb-1 {
    top: -60px;
    left: -70px;
    animation:
      orbMorph1 11s ease-in-out infinite,
      resumeOrbDrift1 19s ease-in-out infinite;
  }

  .sub-chat-orb-2 {
    right: -80px;
    bottom: -80px;
    width: 260px;
    height: 220px;
    animation:
      orbMorph2 13s ease-in-out infinite,
      resumeOrbDrift2 23s ease-in-out infinite;
  }

  .sub-chat-orb-3 {
    top: -10px;
    left: 25%;
    width: 200px;
    height: 180px;
    opacity: 0.38;
    animation:
      orbMorph3 17s ease-in-out infinite,
      resumeOrbDrift3 29s ease-in-out infinite;
  }

  .sub-chat-large-deco {
    position: absolute;
    z-index: var(--z-index-raised);
    display: flex;
    align-items: center;
    justify-content: center;
    width: 80px;
    height: 80px;
    pointer-events: none;
    --float-rx: 7px;
    --float-ry: 8px;
    --deco-target-opacity: 0.3;
    animation:
      decoEnter 0.6s ease-out 0.1s both,
      decoFloat 16s linear 0.7s infinite;
  }

  .sub-chat-large-deco-left {
    left: -10px;
    bottom: -8px;
    --deco-rotate: -15deg;
  }

  .sub-chat-large-deco-right {
    right: -10px;
    bottom: -8px;
    --deco-rotate: 15deg;
    animation-delay: 0.1s, -8s;
  }

  .sub-chat-large-deco :global(svg) {
    width: 80px !important;
    height: 80px !important;
  }

  @media (prefers-reduced-motion: reduce) {
    .sub-chat-orb,
    .sub-chat-large-deco {
      animation: none !important;
    }
  }

  /* Compression summary card: wider card with expand/collapse for AI-generated chat summaries.
     Replaces the small centered notice with a readable card showing the summary content. */
  .chat-message.compression-summary {
    justify-content: center;
    padding: var(--spacing-6) var(--spacing-8);
  }

  .compression-summary-card {
    max-width: 90%;
    width: 600px;
    background: var(--color-grey-10, rgba(255, 255, 255, 0.05));
    border: 1px solid var(--color-grey-20, rgba(255, 255, 255, 0.08));
    border-radius: var(--radius-7);
    padding: var(--spacing-8) var(--spacing-10);
    text-align: left;
  }

  .compression-summary-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-4);
    margin-bottom: var(--spacing-6);
  }

  .compression-summary-icon {
    font-size: var(--font-size-p);
    line-height: 1;
  }

  .compression-summary-title {
    font-size: var(--font-size-small);
    font-weight: 600;
    color: var(--color-grey-80, #ccc);
  }

  .compression-summary-body {
    overflow: hidden;
  }

  .compression-summary-text {
    font-family: inherit;
    font-size: var(--font-size-xs);
    line-height: 1.5;
    color: var(--color-grey-60, #888);
    white-space: pre-wrap;
    word-wrap: break-word;
    margin: 0;
    padding: 0;
    background: none;
    border: none;
  }

  .compression-summary-toggle {
    display: block;
    margin-top: var(--spacing-4);
    padding: 4px 0;
    font-size: var(--font-size-xxs);
    font-weight: 500;
    color: var(--color-button-primary, #e65c3a);
    background: none;
    border: none;
    cursor: pointer;
    transition: opacity var(--duration-fast) var(--easing-default);
  }

  .compression-summary-toggle:hover {
    opacity: 0.7;
  }

  .remember-forgotten-message-pill {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-2);
    align-self: flex-start;
    width: fit-content;
    margin-bottom: var(--spacing-4);
    padding: var(--spacing-2) var(--spacing-5);
    border: 1px solid var(--color-grey-20, rgba(255, 255, 255, 0.08));
    border-radius: var(--radius-full);
    background: var(--color-grey-10, rgba(255, 255, 255, 0.05));
    color: var(--color-grey-80, #ccc);
    cursor: pointer;
    font-size: var(--font-size-xxs);
    font-weight: 600;
    line-height: 1.2;
    transition: background-color var(--duration-fast) var(--easing-default), color var(--duration-fast) var(--easing-default);
  }

  .remember-forgotten-message-pill:hover {
    background: var(--color-grey-20, rgba(255, 255, 255, 0.08));
    color: var(--color-font-primary);
  }

  .remember-forgotten-message-icon {
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    background: currentColor;
    -webkit-mask: var(--icon-url-reasoning) center / contain no-repeat;
    mask: var(--icon-url-reasoning) center / contain no-repeat;
  }

  .chat-app-cards-container {
    display: flex;
    gap: var(--spacing-10);
    margin-top: 15px;
  }

  .generated-by {
    font-size: var(--font-size-small);
    color: var(--color-grey-60);
  }

  .generated-by-cost {
    all: unset;
    color: var(--color-grey-60);
    cursor: pointer;
    font-size: var(--font-size-small);
    white-space: nowrap;
  }

  .generated-by-cost:hover,
  .generated-by-cost:focus-visible {
    color: var(--color-primary-start);
    text-decoration: underline;
  }

  .assistant-speech-action {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-2);
    width: auto;
    max-width: 20px;
    min-height: 28px;
    box-sizing: border-box;
    overflow: hidden;
    color: var(--color-grey-60);
    cursor: pointer;
    font-size: var(--font-size-small);
    padding: var(--spacing-1);
    border-radius: var(--radius-4);
    white-space: nowrap;
    transition: max-width var(--duration-normal) var(--easing-default), color var(--duration-fast) var(--easing-default);
  }

  .assistant-identity-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .assistant-identity-row :global(.chat-mate-name) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .assistant-identity-row .assistant-speech-action {
    flex: 0 0 auto;
  }

  .assistant-speech-action:hover,
  .assistant-speech-action:focus-visible {
    max-width: 180px;
    color: var(--color-primary-start);
  }

  .assistant-speech-action:focus-visible {
    outline: 2px solid var(--color-button-primary);
    outline-offset: 2px;
  }

  .assistant-speech-action span {
    opacity: 0;
    transition: opacity var(--duration-fast) var(--easing-default);
  }

  .assistant-speech-action:hover span,
  .assistant-speech-action:focus-visible span {
    opacity: 1;
  }

  .generated-by-container {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--spacing-4);
    margin-top: var(--spacing-3);
    margin-left: var(--spacing-6);
    margin-bottom: var(--spacing-5);
  }
  .generated-by-container.active-attribution {
    justify-content: center;
    margin-inline-start: 0;
    text-align: center;
  }

  .message-action-btn {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-2);
    justify-content: center;
    box-sizing: border-box;
    width: 28px;
    height: 28px;
    flex: 0 0 auto;
    padding: var(--spacing-1);
    scale: 1;
    transform: none;
    border-radius: var(--radius-2);
    cursor: pointer;
    font-size: var(--font-size-small);
    color: var(--color-grey-60);
    white-space: nowrap;
    text-decoration: none;
  }

  .message-action-btn:focus-visible {
    outline: 2px solid var(--color-button-primary);
    outline-offset: 2px;
  }

  .message-action-btn:hover,
  .message-action-btn:focus-visible {
    background-color: var(--color-grey-20);
    color: var(--color-primary-start);
  }

  .message-action-btn .clickable-icon {
    scale: 1;
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    background: var(--color-grey-60);
  }

  .message-action-btn:hover .clickable-icon,
  .message-action-btn:focus-visible .clickable-icon {
    background: var(--gradient-primary);
  }

  .message-action-btn:is(:hover, :active, :focus) { scale: 1; transform: none; }
  @media (pointer: coarse) { .message-action-btn { width: 44px; height: 44px; } }

  /* Note: .mate-message-content.highlighted and @keyframes highlight-animation have been
   * removed. Clicking a search result now highlights the matched text (mark.search-match-active)
   * instead of blinking the entire message bubble. See match-pulse keyframes near search-match CSS. */

  /* In-chat search text highlighting — <mark class="search-match"> injected via DOM.
   * Uses a yellow background highlight instead of color change.
   * Must override the global `mark` rule in fonts.css which uses -webkit-text-fill-color:transparent
   * (gradient text effect). That property takes priority over `color` in WebKit/Blink, making the
   * text invisible unless we explicitly reset it here. */
  :global(mark.search-match) {
    background: none;
    background-color: rgba(255, 213, 0, 0.4);
    /* Reset WebKit gradient-text trick from global mark rule in fonts.css */
    -webkit-background-clip: unset;
    background-clip: unset;
    -webkit-text-fill-color: unset;
    color: inherit;
    font-weight: inherit;
    border-radius: 2px;
    padding: 1px 0;
  }

  /* When a search result is clicked, pulse the matched text to higher opacity and back */
  :global(mark.search-match.search-match-active) {
    animation: match-pulse 1.2s ease-out forwards;
  }

  @keyframes match-pulse {
    0%   { background-color: rgba(255, 213, 0, 0.9); }
    60%  { background-color: rgba(255, 213, 0, 0.9); }
    100% { background-color: rgba(255, 213, 0, 0.4); }
  }

  .chat-app-cards-container.scrollable {
    overflow-x: auto;
    padding-bottom: 15px;
    /* Enable smooth scrolling */
    scroll-behavior: smooth;
    /* Hide scrollbar but keep functionality */
    scrollbar-width: none;
    -ms-overflow-style: none;
  }

  .chat-app-cards-container.scrollable::-webkit-scrollbar {
    display: none;
  }

  .text-content {
    margin-bottom: 15px;
    white-space: pre-line;
  }

  /* Remove margin from last text content */
  .text-content:last-child {
    margin-bottom: 0;
  }

  /* Adjust line breaks to have a more natural spacing */
  :global(.text-content br) {
    display: block;
    content: "";
    margin-top: 0.25em;
  }

  .chat-message-text {
    position: relative; /* Add this to properly position the menu */
  }

  /* Scoped body wrapper — origin for MessageHighlightOverlay's absolute layer
     and the DOM root passed to the text-quote anchor walk. Must stay
     `position: relative` so the overlay's inset:0 matches this element's box. */
  .chat-message-body {
    position: relative;
  }

  /* Debug mode: raw text view of stored message content */
  .debug-raw-content {
    font-family: monospace;
    font-size: 0.8rem;
    white-space: pre-wrap;
    word-break: break-all;
    background-color: var(--color-grey-10);
    color: var(--color-font-primary);
    border: 1px solid var(--color-grey-30);
    border-radius: var(--radius-2);
    padding: var(--spacing-5) var(--spacing-6);
    margin: 0;
    line-height: 1.5;
    overflow-x: auto;
    user-select: text;
    -webkit-user-select: text;
    -moz-user-select: text;
    -ms-user-select: text;
    -webkit-touch-callout: default;
  }

  .pending {
    opacity: 0.7;
  }

  /* Error banner shown below assistant messages when an app skill embed fails */
  .embed-error-banner {
    margin-top: var(--spacing-4);
    margin-left: var(--spacing-6);
    padding: var(--spacing-3) var(--spacing-5);
    border-radius: var(--radius-3);
    background: var(--color-grey-10, rgba(255, 255, 255, 0.05));
  }

  .embed-error-text {
    font-size: var(--font-size-xs);
    color: var(--color-grey-60, #888);
    line-height: 1.4;
  }

  .embed-error-link {
    color: var(--color-primary-start);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-style: dotted;
    text-underline-offset: 2px;
  }

  .embed-error-link:hover {
    text-decoration-style: solid;
  }

  .message-status {
    font-size: var(--font-size-xxs);
    color: var(--color-font-tertiary);
    margin-top: var(--spacing-2);
    text-align: right;
  }

  /* Upload progress list shown under waiting_for_upload messages */
  .upload-progress-list {
    margin-top: var(--spacing-3);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
  }

  .upload-progress-item {
    display: flex;
    align-items: center;
    gap: var(--spacing-3);
    flex-wrap: wrap;
  }

  .upload-progress-label {
    font-size: var(--font-size-tiny);
    color: var(--color-font-secondary);
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .upload-progress-text {
    font-size: var(--font-size-tiny);
    color: var(--color-font-tertiary);
    flex-shrink: 0;
  }

  .upload-progress-error {
    color: var(--color-error, #e53935);
  }

  .upload-progress-bar-track {
    flex: 1;
    min-width: 40px;
    height: 3px;
    background: var(--color-grey-20, rgba(255, 255, 255, 0.12));
    border-radius: 2px;
    overflow: hidden;
  }

  .upload-progress-bar-fill {
    height: 100%;
    background: var(--color-primary);
    border-radius: 2px;
    transition: width var(--duration-normal) var(--easing-default);
  }

  .message-truncation-controls {
    margin-top: var(--spacing-4);
    text-align: center;
  }
  
  .show-full-message-btn,
  .hide-full-message-btn {
    background: none;
    border: none;
    color: var(--color-primary-start);
    cursor: pointer;
    font-size: 0.9em;
    text-decoration: underline;
    padding: var(--spacing-2) var(--spacing-4);
    border-radius: var(--radius-1);
    transition: background-color var(--duration-normal) var(--easing-default);
  }
  
  .show-full-message-btn:hover,
  .hide-full-message-btn:hover {
    background-color: var(--color-background-secondary);
  }
  
  .show-full-message-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  
  /* Memories Summary Styles */
  .app-settings-memories-summary {
    margin-top: var(--spacing-3);
    padding: 0;
    text-align: right;
    font-size: var(--font-size-xxs);
    color: var(--color-grey-60);
  }
  
  .summary-label {
    display: block;
    margin-bottom: var(--spacing-2);
    font-weight: 500;
  }
  
  .summary-categories {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--spacing-2);
  }
  
  .category-badge {
    /* Reset global button styles */
    all: unset;
    /* Re-apply only what we need */
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: var(--color-grey-10, #f5f5f5);
    border-radius: var(--radius-3);
    padding: var(--spacing-1) var(--spacing-4) var(--spacing-1) var(--spacing-2);
    cursor: pointer;
    transition: background-color var(--duration-fast) var(--easing-default);
  }
  
  .category-badge:hover {
    background: var(--color-grey-20, #e8e8e8);
  }
  
  .badge-text {
    font-size: var(--font-size-tiny);
    font-weight: 500;
    color: var(--color-font-primary, #000);
  }
  
  .summary-rejected {
    color: var(--color-grey-50);
    font-style: italic;
  }
  
  /* Dark mode support for app settings summary */
  @media (prefers-color-scheme: dark) {
    .category-badge {
      background: var(--color-grey-25, #2a2a2a);
    }
    
    .category-badge:hover {
      background: var(--color-grey-30, #3a3a3a);
    }
    
    .badge-text {
      color: var(--color-font-primary, #fff);
    }
  }

  /* Interactive Question User Response bubble styling */
  .interactive-response-bubble {
    border-left: 3px solid var(--color-primary, #ff553b) !important;
    border-top-left-radius: var(--radius-8, 8px) !important;
    border-bottom-left-radius: var(--radius-8, 8px) !important;
    background: var(--color-grey-10, #f8f9fa) !important;
    color: var(--color-font-primary) !important;
    padding-left: var(--spacing-12, 12px) !important;
  }
  .workflow-run-provenance { display:flex; margin:var(--spacing-4) 0; }
  .queued-followup-paused {
    margin: var(--spacing-2, 8px) 0 0;
    color: var(--color-error);
    font-size: var(--font-size-xs, 12px);
    text-align: end;
  }
  .queued-followup-paused.remote { text-align: start; }
  .chat-message-body.has-workflow-run :global(a[href^="/workflows#workflow-id="][href*="workflow-tab=runs"][href*="run-id="]) { display:none; }
</style>
