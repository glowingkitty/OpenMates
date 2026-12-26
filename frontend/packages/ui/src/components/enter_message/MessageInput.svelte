<!-- frontend/packages/ui/src/components/enter_message/MessageInput.svelte -->
<script lang="ts">
    import { queuedEditFlushDisposition } from './queuedEditDraftFlush';
    import { appsWorkspaceComposerHandoff, takeAppsWorkspaceComposerHandoff,
      isAppsWorkspaceHandoffCurrent, appsRequestContextDocument, recordAppsWorkspaceHandoffPhase, submitAppsWorkspaceHandoffDraft, appsWorkspaceContextOnlyUrls,
      placeAcceptedProjectHandoff,
      rememberAppsWorkspaceDraftUrls, restoredAppsWorkspaceDraftUrls, forgetAppsWorkspaceDraftUrls, captureAppsWorkspaceDraftUrlCleanup } from '../../services/appsWorkspaceChatHandoffService';
    import { onMount, onDestroy, tick, untrack, flushSync } from 'svelte';
    import { Editor } from '@tiptap/core';
    import type { WikipediaArticleIdentity } from '../../utils/wikipediaLearning';
    import { createEventDispatcher } from 'svelte';
    import { tooltip } from '../../actions/tooltip';
    import { sanitizeText } from '../../utils/textSanitizer';
    import { canonicalizeAiModelSelection, isAiModelSelectionUsable } from '../../utils/aiModelSelection';
    import { fade } from 'svelte/transition';
    import { text } from '@repo/ui'; // Use text store
    import { chatSyncService } from '../../services/chatSyncService'; // Import chatSyncService
    import { prepareChatForSend } from '../../services/preparedChatForSend';
    import {
        chatModelSelectionService,
        registerChatModelSelectionSync,
        type ChatModelSelection
    } from '../../services/chatModelSelection';
    import { isTeamAIInvocation } from '../../services/teamService';
    import { activeTeamContext, activeTeamId, getActiveTeamContextSnapshot, isActiveTeamContext } from '../../stores/teamStore';

    // Services & Stores
    import {
        initializeDraftService,
        cleanupDraftService,
        getEditorInstance,
        setCurrentChatContext as setDraftServiceCurrentChatContext,
        clearEditorAndResetDraftState,
        reconcilePreservedDraftVersion,
        shouldPreserveSameChatDraftRestore,
        shouldPreserveFocusedSameChatDraftRestore,
        clearCurrentDraft,
        triggerSaveDraft,
        flushSaveDraft,
        flushSaveDraftAndWaitForIdle,
        protectEmptyRecordingDraft,
        generateDraftPreview
    } from '../../services/draftService';
    import { recordingState, updateRecordingState } from './recordingStore';
    import { pendingNotificationReplyStore } from '../../stores/pendingNotificationReplyStore';
    import { editMessageStore, cancelEdit } from '../../stores/editMessageStore';
    import { pendingMentionStore } from '../../stores/pendingMentionStore';
    import { pendingRememberMessageStore } from '../../stores/pendingRememberMessageStore';
    import { getMatesById } from '../../data/matesMetadata';
    import { appSkillsStore } from '../../stores/appSkillsStore';
    import { currentPersonalDocumentMemories } from '../../stores/personalDocumentMemories';
    import { isProviderHealthy } from '../../stores/appHealthStore';
    import { aiTypingStore, type AITypingStatus } from '../../stores/aiTypingStore';
    import { authStore } from '../../stores/authStore'; // Import auth store to check authentication status
    import { userProfile } from '../../stores/userProfile'; // Import user profile to check credit balance
    import { settingsDeepLink } from '../../stores/settingsDeepLinkStore'; // For billing deeplink
    import { panelState } from '../../stores/panelStateStore'; // For opening settings panel
    import { notificationStore } from '../../stores/notificationStore';
    import { demoMode } from '../../stores/demoModeStore';
    import { anonymousFreeUsageStatus, refreshAnonymousFreeUsageStatus, markAnonymousFreeUsageExhausted, isSelfHosted } from '../../stores/serverStatusStore';
    import { externalLinks } from '../../config/links';
    import { composerFocusRequested, composerDismissRequested } from '../../stores/composerFocusStore';
    import { projectFocusChatForSendPreparation } from '../../services/projectFocusSendPreflight';

    // Config & Extensions
    import { getEditorExtensions } from './editorConfig';
    import { messageInputPlaceholderOverride, messageInputPlaceholderVariant } from './extensions/Placeholder';
    import { waitForCodeDocPreviewUpgrades } from './extensions/Embed';

    // Components
    import CameraView from './CameraView.svelte';
    import RecordAudio from './RecordAudio.svelte'; // Import type for ref
    import CompactSendButton from './CompactSendButton.svelte';
    import ComposerIconButton from '../workspace/ComposerIconButton.svelte';
    import GuestAccessReason from './GuestAccessReason.svelte';
    import { loadGuestAccessPhase, resolveGuestComposerState, type GuestAccessPhase } from './guestComposerState';
    import MapsView from './MapsView.svelte';
    import SketchView from './SketchView.svelte';
    import PressAndHoldMenu from './in_message_previews/PressAndHoldMenu.svelte';
    import ActionButtons from './ActionButtons.svelte';
    import { isComposerSendBusy, resolveSavedModelForAcceptedSend, shouldDismissComposerAfterSend, waitForSendOwner } from './sendReadiness';
    import KeyboardShortcuts from '../KeyboardShortcuts.svelte';
    import Toggle from '../Toggle.svelte';
    import { Decoration, DecorationSet } from 'prosemirror-view';
    import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
    import { TextSelection, type Transaction } from '@tiptap/pm/state';
    import type { Content, JSONContent } from '@tiptap/core';
    import type { FocusModeMetadata } from '../../types/apps';

    // Utils
    import {
        isContentEmptyExceptMention,
        getInitialContent,
        vibrateMessageField
    } from './utils';

    // Unified parser imports
    import { parse_message } from '../../message_parsing/parse_message';
    import { tipTapToCanonicalMarkdown, parseEmbedClipboardData } from '../../message_parsing/serializers';
    
    // URL metadata service - creates proper embeds with embed_id for LLM context
    import { createEmbedFromUrl } from './services/urlMetadataService';
    // Code embed service - creates proper embeds for pasted code/text
    import { createCodeEmbed, createCodeEmbedFromPastedText, createDocEmbed, createSheetEmbed } from './services/codeEmbedService';
    import type { PastedContentKind } from './services/rustComposerCode';
    import { generateUUID } from '../../message_parsing/utils';
    import { extractEmbedReferences } from '../../services/embedResolver';
    import { getLastAuthMethod, type LastAuthMethod } from '../../utils/lastAuthMethod';
    import { openGuestAccountEntry } from '../../utils/guestAccountEntry';
    import { AnonymousTranscriptionUsageError, type AudioRealtimeTranscriptionHandle } from '../../services/audioRealtimeTranscription';
    import { createLiveTranscriptController, LIVE_TRANSCRIPT_META, type LiveTranscriptController } from './services/liveTranscriptInsertion';
    import { transactionInsertedTriggerCharacter } from './services/composerParsingSchedule';
    import { assistantSpeechController } from '../../services/assistantSpeechController';
    import { voiceCallController } from '../../services/voiceCall';
    import VoiceCallLiveTranscript from './VoiceCallLiveTranscript.svelte';

    // Handlers
    import { handleSend, prepareQueuedMessageRevision, detectUrlsInText, prewarmEnhancedPrivacyScan, scanComposerTextForSend } from './handlers/sendHandlers';
    import { composerTextPresence } from '../../services/sendPrivacyPrewarm';
    import { composerProjectFocusTyping } from '../../services/projectInventoryPrewarm';
    import type { Message } from '../../types/chat';
    import { shouldAwaitAITaskStart } from './handlers/sendClassification';
    import MentionDropdown from './MentionDropdown.svelte';
    import { buildProjectMentionSyntax } from './services/projectMentionSyntax';
    import {
        extractMentionQuery,
        MEMORY_MENTION_GRADIENT,
        resolveModelMentionSelection,
        type AnyMentionResult,
        type MateMentionResult,
        type ProjectMentionResult
    } from './services/mentionSearchService';
    import type { GenericMentionType, ProjectMentionAccessMode } from './extensions/GenericMentionNode';
    import {
        handleDrop as handleFileDrop,
        handleDragOver as handleFileDragOver,
        handleDragLeave as handleFileDragLeave,
        handlePaste as handleFilePaste,
        processFiles as processPastedFiles,
        onFileSelected as handleFileSelectedEvent,
        extractChatLinkFromYAML,
        processFiles
    } from './fileHandlers';
    import {
        // insertVideo, // Disabled: video upload not yet supported — re-enable with handleVideoRecorded
        insertImage,
        insertMap,
        retryTranscription,
        insertRecording
    } from './embedHandlers';
    import {
        handleEmbedInteraction as handleMenuEmbedInteraction,
        handleMenuAction as handleMenuActionTrigger
    } from './menuHandlers';
    import {
        // Import the handlers that expect DOM events
        handleRecordMouseDown as handleRecordMouseDownLogic,
        handleRecordMouseUp as handleRecordMouseUpLogic,
        handleRecordMouseLeave as handleRecordMouseLeaveLogic,
        handleRecordTouchStart as handleRecordTouchStartLogic,
        handleRecordTouchEnd as handleRecordTouchEndLogic,
        handleStopRecordingCleanup as cleanupRecordingState
    } from './handlers/recordingHandlers';
    
    // PII Detection
    import { detectPII, restorePIIInText, type PIIMatch, type PIIDetectionOptions, type PersonalDataForDetection } from './services/piiDetectionService';
    import { WebPIIResetError, createWebPIIScanContext, detectPIIForWeb, preloadWebPIIDetector, resetWebPIIDetector, isWebPIIModelEnabled, isWebPIIModelSupported, webPIIDetectorState, type WebPIIScanContext } from './services/webPIIDetectionService';
    import { mergeWebPIIMatches } from './services/webPIIMatches';
    import { piiScanText } from './services/piiScanText';
    import { claimWebPIIFallbackNotice } from './services/webPIIFallbackNotice';
    import PIIWarningBanner from './PIIWarningBanner.svelte';
    import PIIHighlightMenu from './PIIHighlightMenu.svelte';
    import { carryOverModelMatches } from './services/piiModelCarryOver';
    import { createComposerInteractionFocusHold } from './services/composerInteractionFocusHold';
    // Privacy settings store — controls master toggle, per-category toggles, and personal data entries
    import { personalDataStore, type PersonalDataEntry, type PIIDetectionSettings } from '../../stores/personalDataStore';
    import { activeNeverFlagWords, disabledPIICategories } from '../../services/privacyChoices';
    import { get } from 'svelte/store';
    import { isDesktop, isMacPlatform } from '../../utils/platform';
    // Draft audio chat tracking — links usage entries to pre-allocated UUIDs for unsent recordings
    import { markChatIdAsDraftAudio, unmarkChatIdAsDraftAudio } from '../../stores/draftAudioChatStore';
    import { draftEditorUIState } from '../../services/drafts/draftState';
    import { loadSessionStorageDraft, getAllDraftChatIdsWithDrafts } from '../../services/drafts/sessionStorageDraftService';
    import type { TipTapDoc } from '../../message_parsing/types';
    import { incomingDraftOmitsLocalEmbed, inspectDraftContent } from '../../services/drafts/draftContent';
    // Deferred send while uploading — tracks messages queued waiting for embed uploads to complete
    import {
        markEmbedFinished,
        markEmbedError,
        getReadyPendingSend,
        removePendingSend,
        findPendingSendByEmbedId,
        type PendingSendContext,
    } from '../../stores/pendingUploadStore';
    import { embedStore, type UploadedFileSearchResult } from '../../services/embedStore';
    import {
        nativeCameraAvailable,
        nativeCameraCapture,
        nativeCameraPhotoConsumed,
        nativeCameraPhotoFile,
        nativePendingCameraPhoto,
        type NativeCameraPhoto
    } from '../../services/nativeAppShell';
    import { recoverUnavailableModelSelection, type UnavailableModelRecoveryPhase } from '../../services/unavailableModelRecovery';

    /** Unclosed block from streaming semantics analysis (code blocks, tables, URLs, etc.) */
    interface UnclosedBlock {
        type: string;
        startLine: number;
        content: string;
        tokenStartCol?: number;
        tokenEndCol?: number;
    }

    /** Minimal TipTap document structure returned by parse_message() */
    interface ParsedTipTapDoc {
        type: string;
        content?: { type: string; attrs?: Record<string, unknown>; content?: { type: string; attrs?: Record<string, unknown> }[] }[];
        _streamingData?: { unclosedBlocks: UnclosedBlock[] };
    }

    const dispatch = createEventDispatcher();

    // --- Props using Svelte 5 $props() ---
    interface Props {
        currentChatId?: string | undefined;
        isFullscreen?: boolean;
        hasContent?: boolean;
        showActionButtons?: boolean;
        isFocused?: boolean;
        /** Whether the map location selector is currently open.
         *  Bindable so the parent (ActiveChat) can hide NewChatSuggestions
         *  while the map overlay is active. */
        isMapsOpen?: boolean;
        /**
         * Focus pill props — passed from ActiveChat when a focus mode is active.
         * The pill is rendered absolutely inside the message-field, and the field
         * increases padding-top to prevent text collision.
         */
        activeFocusId?: string | null;
        activeFocusAppId?: string | null;
        activeFocusModeMetadata?: FocusModeMetadata | null;
        activeProjectFocusName?: string | null;
        activeSpecialistFocusName?: string | null;
        /**
         * Bounding rect of the parent ActiveChat container (the full-width card),
         * passed from ActiveChat so that when MessageInput is in fullscreen mode
         * it can use `position: fixed` anchored to the container card.
         * Updated by ActiveChat on every container resize.
         */
        containerRect?: DOMRect | null;
        /** Called when user clicks the non-toggle area of the pill (deep-links to focus settings). */
        onFocusPillDeepLink?: () => void;
        /** Called after the 1-second deactivation timer elapses (no undo). */
        onFocusPillDeactivate?: () => void;
        /**
         * Incognito pill props — passed from ActiveChat when an incognito chat is active.
         * The pill is rendered inside the message-field alongside the focus pill.
         * isIncognitoMode=true shows the pill; toggle calls onIncognitoPillDeactivate.
         */
        isIncognitoMode?: boolean;
        /** True when the active chat is an IdeaBucket draft or processed IdeaBucket chat. */
        isIdeaBucketChat?: boolean;
        /** Called when user clicks the toggle on the incognito pill to disable incognito mode. */
        onIncognitoPillDeactivate?: () => void;
        /** Replaces the normal compose placeholder text when set. */
        placeholderText?: string;
        /** Treat the field as a CTA that starts a fresh chat instead of composing a reply. */
        startNewChatOnClick?: boolean;
        /** True when this composer is attached to the empty new-chat screen. */
        isNewChatContext?: boolean;
        /** Data proof that the current saved draft shell has no submitted turn yet. */
        firstTurnSendContext?: boolean;
        /** Keep an already-persisted draft shell ID when new-chat creation is stopped. */
        preserveChatIdOnNewChatCancellation?: boolean;
        /** Compact single-line mode to match adjacent button height (~48px). Expands on focus/content. */
        inlineCompact?: boolean;
        /** True after an unauthenticated user tried to attach a file and must sign up first. */
        anonymousFileAttachmentPending?: boolean;
        /** Logged-out welcome CTA treatment with icon, centered copy, and direct mic affordance. */
        guestCtaMode?: boolean;
        autoSpeakResponse?: boolean;
        onAssistantSpeechPreferenceChange: (enabled: boolean, chatId?: string) => Promise<void> | void;
        ghostSuggestion?: string | null;
        ghostSuggestionKey?: string | null;
    }
    let { 
        currentChatId = undefined,
        isFullscreen = $bindable(false),
        hasContent = $bindable(false),
        showActionButtons = true,
        isFocused = $bindable(false),
        isMapsOpen = $bindable(false),
        containerRect = null,
        activeFocusId = null,
        activeFocusAppId = null,
        activeFocusModeMetadata = null,
        activeProjectFocusName = null,
        activeSpecialistFocusName = null,
        onFocusPillDeepLink = undefined,
        onFocusPillDeactivate = undefined,
        isIncognitoMode = false,
        isIdeaBucketChat = false,
        onIncognitoPillDeactivate = undefined,
        placeholderText = undefined,
        startNewChatOnClick = false,
        isNewChatContext = false,
        firstTurnSendContext = false,
        preserveChatIdOnNewChatCancellation = false,
        inlineCompact = false,
        anonymousFileAttachmentPending = $bindable(false),
        guestCtaMode = false,
        autoSpeakResponse = false,
        onAssistantSpeechPreferenceChange,
        ghostSuggestion = null,
        ghostSuggestionKey = null,
    }: Props = $props();

    const callOwnsAudio = $derived($voiceCallController.status === 'connecting' || $voiceCallController.status === 'live');
    const callOwnsComposer = $derived(callOwnsAudio &&
        (($voiceCallController.chatId !== null && $voiceCallController.chatId === currentChatId) ||
            ($voiceCallController.status === 'connecting' && !currentChatId && !$voiceCallController.chatId)));

    const callLiveTranscript = $derived(callOwnsComposer ? $voiceCallController.liveTranscript ?? null : null);

    // Text of the latest clipboard paste; a call text submit that still contains it
    // is flagged `pasted` so the assistant summarises it instead of reading it aloud.
    let lastPastedCallText = '';
    const rememberPastedCallText = (event: ClipboardEvent) => {
        // The editor and the composer both see one paste; the second sees no clipboard
        // data and must not erase what the first remembered.
        if (!event.clipboardData) return;
        lastPastedCallText = event.clipboardData.getData('text/plain')?.trim() ?? '';
        // Lengths only, never the pasted text.
        console.info('[VoiceCall] Paste remembered', { length: lastPastedCallText.length, hasData: !!event.clipboardData });
    };

    function plainCallTextOnly(): boolean {
        if (!editor || editor.isDestroyed) return false;
        const allowed = new Set(['doc', 'paragraph', 'text', 'hardBreak']);
        const visit = (node: JSONContent): boolean =>
            allowed.has(node.type ?? '') && (node.content ?? []).every(child => visit(child));
        return visit(editor.getJSON());
    }

    // --- Refs ---
    let fileInput: HTMLInputElement;
    let cameraInput: HTMLInputElement;
    let quickAttachmentUsesCamera = $state(false);
    let nativeAttachmentPickerOpen = false;

    onMount(() => {
        quickAttachmentUsesCamera = !isDesktop();
        const finishPicker = () => { nativeAttachmentPickerOpen = false; };
        window.addEventListener('focus', finishPicker);
        return () => window.removeEventListener('focus', finishPicker);
    });
    let videoElement = $state<HTMLVideoElement>();
    let editor: Editor;
    let appsHandoffEditorReady = $state(false);
    let applyingAppsHandoff = false;
    async function applyAppsComposerHandoff(): Promise<void> {
      if (!appsHandoffEditorReady || !editor || editor.isDestroyed || applyingAppsHandoff || startNewChatOnClick) return;
      const request = takeAppsWorkspaceComposerHandoff(currentChatId, isNewChatContext);
      if (!request) return;
      applyingAppsHandoff = true;
      const targetEditor = editor;
      const targetChat = currentChatId;
      const valid = () => editor === targetEditor && !targetEditor.isDestroyed && currentChatId === targetChat && isAppsWorkspaceHandoffCurrent(request);
      try {
        if (!valid()) return;
        const contextUrls = appsWorkspaceContextOnlyUrls(request, detectUrlsInText);
        targetEditor.commands.setContent(appsRequestContextDocument(request));
        if (targetChat) rememberAppsWorkspaceDraftUrls(request, targetChat,
          tipTapToCanonicalMarkdown(targetEditor.getJSON()), contextUrls);
        recordAppsWorkspaceHandoffPhase('document-set');
        const attachments = request.attachments ?? [];
        const files = attachments.filter(file => !file.type.startsWith('audio/'));
        if (files.length) {
          if (!$authStore.isAuthenticated) setPendingAnonymousFileAttachment(true);
          await processFiles(files, targetEditor, $authStore.isAuthenticated);
        }
        for (const audio of attachments.filter(file => file.type.startsWith('audio/'))) {
          if (!valid()) return;
          await insertRecording(targetEditor, audio, audio.type, '0:00', $authStore.isAuthenticated, targetChat);
        }
        if (!valid()) return;
        if (targetChat) rememberAppsWorkspaceDraftUrls(request, targetChat,
          tipTapToCanonicalMarkdown(targetEditor.getJSON()), contextUrls);
        hasContent = editorHasSendableText(targetEditor);
        refreshDraftPreviewState(targetEditor);
        updateEmbedGroupLayouts(); observeEmbedGroupContainers();
        await tick();
        if (valid()) {
          recordAppsWorkspaceHandoffPhase('send-started');
          await submitAppsWorkspaceHandoffDraft({
            submit: async () => {
              const accepted = await handleSendMessage();
              if (accepted === true) {
                forgetAppsWorkspaceDraftUrls(request);
                if (targetChat && request.project) void placeAcceptedProjectHandoff(request, targetChat).catch(() => {
                  if (isAppsWorkspaceHandoffCurrent(request)) notificationStore.error(get(text)('chats.projects.error'));
                });
              }
              return accepted;
            },
            isCurrent: valid,
            focusRejectedDraft: focus,
          });
          recordAppsWorkspaceHandoffPhase('send-finished');
        } else recordAppsWorkspaceHandoffPhase('editor-owner-changed');
      } catch { recordAppsWorkspaceHandoffPhase('editor-error'); if (valid()) notificationStore.error(get(text)('apps_workspace.request_error')); }
      finally { applyingAppsHandoff = false; }
    }
    $effect(() => {
      void currentChatId; void isNewChatContext;
      if (appsHandoffEditorReady) untrack(() => { void applyAppsComposerHandoff(); });
    });

    let lastDirectEditOwner: { editor: Editor; chatId: string; userId: string | null; teamId: string | null } | null = null;
    let trustedDraftInput: { editor: Editor; chatId: string; userId: string | null; team: ReturnType<typeof getActiveTeamContextSnapshot> } | null = null;
    let deferredContextDraftEdit: { cancel: () => void } | null = null;
    let observedEditorChatId: string | undefined;

    $effect(() => {
        if (observedEditorChatId !== currentChatId) {
            observedEditorChatId = currentChatId;
            lastDirectEditOwner = null;
            deferredContextDraftEdit?.cancel();
        }
    });
    let queuedEdit = $state<{
        chatId: string;
        messageId: string;
        revision: number;
        originalEditorJson: string;
        draftSnapshot: Content;
        draftVersion: number;
        busy: boolean;
        error: string | null;
    } | null>(null);
    let queuedEditEntryGeneration = 0;
    let editorElement = $state<HTMLElement | undefined>(undefined);
    let scrollableContent: HTMLElement;
    let messageInputWrapper: HTMLElement;
    let recordAudioComponent = $state<RecordAudio>();
    let keyboardRecordingStartCheckTimer: ReturnType<typeof setTimeout> | null = null;
    let recordingDraftGeneration = $state(0);
    let recordingCorrectionPending = $state(false);
    let recordingLayoutPending = $state(false);
    let recordingLayoutActive = $derived(recordingLayoutPending || $recordingState.showRecordAudioUI || $recordingState.isRecordingActive);
    let recordingStartedWithDraft = $state(false);
    // Live dictation streams into the editor, so the draft view opens as soon
    // as the first words arrive, even for a recording started on an empty field.
    let recordingHasLiveText = $state(false);
    let recordingShowsDraft = $derived(recordingLayoutActive && (recordingStartedWithDraft || recordingHasLiveText));
    let livePIIDetectionTimer: ReturnType<typeof setTimeout> | null = null;
    // Continuous dictation would keep resetting the regular PII debounce, so
    // live text is scanned on a fixed cadence instead.
    const LIVE_PII_DETECTION_INTERVAL_MS = 600;
    let recordingContext = $state.raw<{
        owner: string;
        generation: number;
        editor: Editor;
        chatId: string | undefined;
        draftChatId: string | null;
        textAtCapture: string;
        live: LiveTranscriptController;
        realtime: AudioRealtimeTranscriptionHandle | null;
        sendRequested: boolean;
        editorReturned: boolean;
        overlayRemoved: Promise<void>;
        resolveOverlayRemoved: () => void;
        releaseEmptyDraftProtection: () => void;
    } | null>(null);

    // --- Local UI State ---
    let showCamera = $state(false);
    let showMaps = $state(false);
    let showSketch = $state(false);
    let modelSelection = $state<ChatModelSelection>('auto');
    let modelSelectionReady = $state(true);
    let modelSelectionPersistenceRevision = $state(0);
    let modelSelectionChatId = $state<string | undefined>(undefined);
    let modelSelectionUserId = $state<string | null>(null);
    let pendingNewChatModelSelection = $state<{ selection: ChatModelSelection; draftChatId: string | null } | null>(null);
    let modelSelectionRestoreGeneration = 0;
    let modelSelectionSettled: Promise<boolean> = Promise.resolve(true);

    function isModelSelectionUsable(selection: string): boolean {
        const profile = get(userProfile);
        return isAiModelSelectionUsable(
            selection,
            {
                disabledModels: profile.disabled_ai_models,
                disabledServers: profile.disabled_ai_servers,
            },
            get(isProviderHealthy),
        );
    }

    async function recoverModelSelection(
        phase: UnavailableModelRecoveryPhase,
        selection: ChatModelSelection,
        userId: string,
        chatId: string
    ): Promise<ChatModelSelection> {
        const canonicalSelection = canonicalizeAiModelSelection(selection) ?? selection;
        const recoveredSelection = await recoverUnavailableModelSelection({
            phase,
            selection: canonicalSelection,
            isUsable: isModelSelectionUsable,
            notify: () => notificationStore.error($text('enter_message.model_selector.unavailable_reset')),
            persistSelection: async () => {
                await chatModelSelectionService.select({ userId, chatId, selection: 'auto' });
            }
        });
        if (canonicalSelection !== selection && recoveredSelection === canonicalSelection) {
            await chatModelSelectionService.select({ userId, chatId, selection: canonicalSelection });
        }
        return recoveredSelection;
    }

    $effect(() => {
        const userId = $userProfile.user_id;
        const isAuthenticated = $authStore.isAuthenticated;
        const chatId = currentChatId;
        const pendingSelection = pendingNewChatModelSelection;
        const previousContext = untrack(() => ({
            userId: modelSelectionUserId,
            chatId: modelSelectionChatId
        }));

        if (!userId || !isAuthenticated) {
            modelSelectionRestoreGeneration += 1;
            modelSelection = 'auto';
            modelSelectionUserId = null;
            modelSelectionChatId = chatId;
            modelSelectionReady = true;
            modelSelectionSettled = Promise.resolve(true);
            pendingNewChatModelSelection = null;
            return;
        }
        if (isIncognitoMode) {
            modelSelectionRestoreGeneration += 1;
            const contextChanged = previousContext.userId !== userId || previousContext.chatId !== chatId;
            modelSelectionUserId = userId;
            modelSelectionChatId = chatId;
            if (contextChanged) modelSelection = 'auto';
            modelSelectionReady = true;
            modelSelectionSettled = Promise.resolve(true);
            return;
        }
        if (!chatId) {
            modelSelectionRestoreGeneration += 1;
            modelSelectionUserId = userId;
            modelSelectionChatId = chatId;
            modelSelectionReady = true;
            modelSelectionSettled = Promise.resolve(true);
            if (!chatId && !pendingSelection) modelSelection = 'auto';
            return;
        }
        if (chatId === previousContext.chatId && userId === previousContext.userId) return;

        const restoreGeneration = ++modelSelectionRestoreGeneration;
        modelSelectionUserId = userId;
        modelSelectionChatId = chatId;
        modelSelectionReady = false;
        if (pendingSelection && (!pendingSelection.draftChatId || pendingSelection.draftChatId === chatId)) {
            modelSelection = pendingSelection.selection;
            pendingNewChatModelSelection = null;
            modelSelectionSettled = chatModelSelectionService
                .select({ userId, chatId, selection: pendingSelection.selection })
                .then((persistedSelection) => {
                    if (restoreGeneration !== modelSelectionRestoreGeneration) return;
                    modelSelection = persistedSelection;
                })
                .catch((error) => {
                    if (restoreGeneration !== modelSelectionRestoreGeneration) return;
                    console.error('[MessageInput] Failed to persist new-chat model selection:', error);
                    notificationStore.error($text('enter_message.model_selector.save_failed'));
                })
                .finally(() => {
                    if (restoreGeneration === modelSelectionRestoreGeneration) modelSelectionReady = true;
                }).then(() => true);
        } else {
            modelSelection = 'auto';
            modelSelectionSettled = chatModelSelectionService
                .restore({ userId, chatId })
                .then((selection) => recoverModelSelection('load', selection, userId, chatId))
                .then((selection) => {
                    if (restoreGeneration === modelSelectionRestoreGeneration) modelSelection = selection;
                    return true;
                })
                .catch((error) => {
                    if (restoreGeneration !== modelSelectionRestoreGeneration) return false;
                    console.error('[MessageInput] Failed to restore chat model selection:', error);
                    notificationStore.error($text('enter_message.model_selector.load_failed'));
                    return false;
                })
                .finally(() => {
                    if (restoreGeneration === modelSelectionRestoreGeneration) modelSelectionReady = true;
                });
        }
    });
    $effect(() => {
        const userId = $userProfile.user_id;
        if (!userId || !$authStore.isAuthenticated || isIncognitoMode) return;
        return registerChatModelSelectionSync(userId, (chatId, selection, persistenceRevision) => {
            if ($userProfile.user_id === userId && chatId === currentChatId) {
                modelSelection = selection;
                modelSelectionPersistenceRevision = persistenceRevision;
            }
        });
    });
    // Keep the bindable isMapsOpen prop in sync with the local showMaps state so
    // the parent (ActiveChat) can react to the map overlay opening/closing.
    $effect(() => { isMapsOpen = showMaps; });
    // Tracks whether files are being dragged over the message field.
    // When true, the drop overlay ("Drop files to upload") is shown.
    let isDragging = $state(false);

    // --- Pending paste → code-embed creation ---
    // When the user pastes multi-line text we fire an async
    // createCodeEmbedFromPastedText() call that only resolves after the
    // embed is registered with the EmbedStore. If the user hits Enter
    // before that promise resolves, handleSendMessage would read a stale
    // originalMarkdown (missing the embed reference) and either drop the
    // send or transmit a broken message — the root cause of OPE-377.
    // We track in-flight paste embeds and defer the send until they all
    // resolve.
    let pendingPasteEmbedCount = $state(0);
    let sendRequestedWhilePending = false;

    // --- Focus Pill State ---
    // Whether the toggle has been clicked and we are waiting 1 second before deactivating.
    // If user clicks toggle again within that second, we cancel (undo).
    let focusPillDeactivating = $state(false);
    let focusPillDeactivateTimer: ReturnType<typeof setTimeout> | null = null;

    // Derived: pill is visible when focus is active AND we are not in the middle of fading away.
    // Once deactivation fires (timer elapses), activeFocusId becomes null upstream, hiding the pill.
    let showFocusPill = $derived(!!activeFocusId);
    let specialistName = $derived(activeSpecialistFocusName || (activeFocusModeMetadata ? $text(activeFocusModeMetadata.name_translation_key) : null));
    let focusPillLabel = $derived(activeProjectFocusName
        ? (specialistName ? `${activeProjectFocusName} | ${specialistName}` : $text('projects.focus_active', { values: { project: activeProjectFocusName } }))
        : specialistName || $text('embeds.focus_mode.active_banner'));

    // --- Incognito Pill State ---
    // Visible when the current chat is an incognito chat. Toggle calls onIncognitoPillDeactivate.
    let showIncognitoPill = $derived(!!isIncognitoMode);

    // Read-only provenance marker for IdeaBucket drafts/chats.
    let showIdeaBucketPill = $derived(!!isIdeaBucketChat && !showFocusPill && !showIncognitoPill);

    // Icon name derived from the focus mode metadata (strip ".svg" suffix).
    let focusPillIconName = $derived(
        activeFocusModeMetadata?.icon_image
            ? activeFocusModeMetadata.icon_image.replace(/\.svg$/i, '')
            : null
    );

    /**
     * Handle toggle click: start a 1-second deactivation timer.
     * If toggle is clicked again while timer is running, cancel it (undo).
     */
    function handleFocusPillToggle() {
        if (focusPillDeactivating) {
            // Undo: cancel the pending deactivation
            if (focusPillDeactivateTimer !== null) {
                clearTimeout(focusPillDeactivateTimer);
                focusPillDeactivateTimer = null;
            }
            focusPillDeactivating = false;
        } else {
            // Start deactivation countdown
            focusPillDeactivating = true;
            focusPillDeactivateTimer = setTimeout(() => {
                focusPillDeactivateTimer = null;
                focusPillDeactivating = false;
                onFocusPillDeactivate?.();
            }, 1000);
        }
    }

    /**
     * Handle click on the pill body (non-toggle area): open focus mode settings.
     */
    function handleFocusPillClick() {
        onFocusPillDeepLink?.();
    }

    /**
     * Handle click on the incognito pill toggle: immediately disable incognito mode.
     * Unlike the focus pill, there is no countdown — the toggle is a direct on/off switch.
     */
    function handleIncognitoPillToggle() {
        onIncognitoPillDeactivate?.();
    }

    // Location precision setting — read from personalDataStore (persisted, encrypted).
    // When impreciseByDefault=true, MapsView opens in area mode (privacy-first default).
    let locationSettingsState = $state({ impreciseByDefault: true });
    // Performance: Cache PII store reads to avoid calling get() on every detection run.
    // Updated via store subscriptions; detection reads from cache instead of stores.
    let cachedPIISettings = $state<PIIDetectionSettings | null>(null);
    let cachedPIIEnabledEntries: PersonalDataEntry[] | null = null;
    let piiSettingsVersion = 0;
    personalDataStore.locationSettings.subscribe((s) => { locationSettingsState = s; });
    // Performance: Subscribe to PII-related stores so runPIIDetectionImmediate() reads
    // from cache instead of calling get() on every invocation.
    const unsubscribePIISettings = personalDataStore.settings.subscribe((s) => {
        cachedPIISettings = s;
        piiSettingsVersion += 1;
        if (editor && !editor.isDestroyed) {
            lastPIIText = '';
            void runPIIDetectionImmediate(editor);
        }
    });
    const unsubscribePIIEntries = personalDataStore.enabledEntries.subscribe((entries) => {
        cachedPIIEnabledEntries = entries;
        piiSettingsVersion += 1;
        if (editor && !editor.isDestroyed) {
            lastPIIText = '';
            void runPIIDetectionImmediate(editor);
        }
    });
    const unsubscribePIIReadiness = personalDataStore.enhancementReady.subscribe((ready) => {
        if (!editor || editor.isDestroyed) return;
        piiSettingsVersion += 1;
        lastPIIText = '';
        if (!ready) resetWebPIIDetector();
        else if (isWebPIIModelEnabled()) void preloadWebPIIDetector().catch(() => {});
        void runPIIDetectionImmediate(editor);
    });
    let defaultImprecise = $derived(locationSettingsState.impreciseByDefault);
    let isMessageFieldFocused = $state(false);

    // --- Mention Dropdown State ---
    let showMentionDropdown = $state(false);
    let mentionQuery = $state('');

    let mentionDropdownY = $state(0);
    let isScrollable = $state(false);
    let showMenu = $state(false);
    let menuOpenedAt = $state(0);
    let menuX = $state(0);
    let menuY = $state(0);
    let selectedEmbedId: string | null = null;
    let menuType = $state<'default' | 'pdf' | 'web'>('default');
    let selectedNode = $state<{ node: ProseMirrorNode; pos: number } | null>(null);
    let isMenuInteraction = false;
    let previousHeight = 0;
    let forceDraftActionsVisible = $state(false);

    const MESSAGE_FIELD_MAX_HEIGHT = 350;
    const MESSAGE_FIELD_MAPS_HEIGHT = 400;
    const MESSAGE_FIELD_FULLSCREEN_FALLBACK_VH = 0.65;
    const MESSAGE_FIELD_TRANSITION_DURATION_MS = 300;
    const FULLSCREEN_TOP_GUTTER_PX = 20;
    let panelTransitionOverride = $state<string | null>(null);
    let suppressHeightChangeDispatch = $state(false);
    
    type DraftEmbedKind = 'audio' | 'image' | 'pdf' | 'website' | 'video' | 'map' | 'code' | 'document' | 'sheet' | 'file' | 'app' | 'embed';

    interface DraftPreviewParts {
        embeds: Array<{ kind: DraftEmbedKind; count: number }>;
        /** One-line preview in document order; embeds appear as tokens such as "[Image]" (same as the chat list). */
        summary: string;
    }

    const EMPTY_DRAFT_PREVIEW_PARTS: DraftPreviewParts = { embeds: [], summary: '' };
    // Long enough to fill the widest composer line; CSS ellipsis shortens the rest.
    const DRAFT_PREVIEW_MAX_CHARS = 400;

    let hasEmbedContent = $state(false);
    let draftPreviewParts = $state<DraftPreviewParts>(EMPTY_DRAFT_PREVIEW_PARTS);
    // Signed out, only two composer states exist: an active Send, or Sign up /
    // Log in with a reason. 'pending' shows a short loading state (guestComposerState.ts).
    let guestAccessPhase = $state<GuestAccessPhase>('pending');
    let lastAuthMethod = $state<LastAuthMethod | null>(null);
    let guestComposerState = $derived($authStore.isAuthenticated ? null : resolveGuestComposerState({
        phase: guestAccessPhase,
        status: $anonymousFreeUsageStatus,
        lastAuthMethod,
        fileAttachmentPending: anonymousFileAttachmentPending,
    }));
    let anonymousUsageExhausted = $derived(guestComposerState?.kind === 'account' && guestComposerState.reason === 'usage_limit');
    let anonymousTextSendEnabled = $derived(guestComposerState?.kind === 'send');
    let guestAccessRequest = 0;
    let lastGuestAccessRetryAt = 0;
    let guestMediaCheckPending = false;
    /** A retry keeps showing Sign up with its reason until it succeeds; only the first check shows loading. */
    async function checkGuestAccess(retry = false): Promise<void> {
        const request = ++guestAccessRequest;
        lastGuestAccessRetryAt = Date.now();
        if (!retry) guestAccessPhase = 'pending';
        const phase = await loadGuestAccessPhase();
        if (request === guestAccessRequest && !composerDestroyed && (!retry || phase === 'loaded')) guestAccessPhase = phase;
    }

    /**
     * Guest voice calls follow the allowance, not the browser's sign-in history:
     * a visitor who logged out on this browser can still call (owner, 30 Nov).
     * Dictation keeps the blocked-send decision.
     */
    let guestCallState = $derived($authStore.isAuthenticated ? null : resolveGuestComposerState({
        phase: guestAccessPhase,
        status: $anonymousFreeUsageStatus,
        lastAuthMethod: null,
        fileAttachmentPending: false,
    }));

    /** Use the guest access decision before any guest microphone or call setup. */
    export async function allowGuestMediaStart(action: 'call' | 'dictation'): Promise<boolean> {
        if (guestMediaCheckPending) return false;
        guestMediaCheckPending = true;
        const chatId = currentChatId;
        const access = () => action === 'call' ? guestCallState : guestComposerState;
        try {
            if (access()?.kind !== 'account') {
                // Recheck advertised access before starting. Another tab or
                // visitor can use up the shared allowance after this page loads.
                const request = ++guestAccessRequest;
                const phase = await loadGuestAccessPhase();
                if (request !== guestAccessRequest || composerDestroyed ||
                    currentChatId !== chatId || $authStore.isAuthenticated) return false;
                guestAccessPhase = phase;
            }
            if (access()?.kind === 'send') return true;
            if (access()?.kind === 'account') await handleSignUpClick();
            return false;
        } finally {
            guestMediaCheckPending = false;
        }
    }
    // A failed check retries when the visitor comes back to the field (on focus, not
    // while focused) or the network returns.
    let guestRetryFocusHandled = false;
    $effect(() => {
        if (!isMessageFieldFocused) { guestRetryFocusHandled = false; return; }
        if (guestRetryFocusHandled) return;
        guestRetryFocusHandled = true;
        untrack(() => {
            if (guestAccessPhase !== 'failed' || $authStore.isAuthenticated) return;
            if (Date.now() - lastGuestAccessRetryAt > 5_000) void checkGuestAccess(true);
        });
    });
    let showAnonymousTermsReminder = $derived(anonymousTextSendEnabled && hasContent && isMessageFieldFocused);

    function editorHasEmbedContent(editor: Editor): boolean {
        let found = false;
        editor.state.doc.descendants((node) => {
            if (node.type.name === 'embed') {
                found = true;
                return false;
            }
            return !found;
        });
        return found;
    }

    function embedAttrsNeedSignup(attrs: Record<string, unknown> | null | undefined): boolean {
        if (!attrs) return false;
        if (attrs.needsSignup === true) return true;
        const groupedItems = attrs.groupedItems;
        return Array.isArray(groupedItems) && groupedItems.some((item) => {
            return !!item && typeof item === 'object' && embedAttrsNeedSignup(item as Record<string, unknown>);
        });
    }

    function editorHasSendableText(editor: Editor | null | undefined): boolean {
        if (!editor || editor.isDestroyed || editor.isEmpty) return false;
        // Legacy name: embeds are also sendable composer content.
        return !isContentEmptyExceptMention(editor);
    }

    function syncTextOnlyDomToEditorBeforeDraftSave(editor: Editor): boolean {
        if (editor.isDestroyed || isDraftPreview || editorHasEmbedContent(editor)) return false;
        // Mention chips include labels/buttons absent from getText(). Treating
        // that intentional difference as DOM drift destroys structured consent.
        let hasStructuredInline = false;
        editor.state.doc.descendants((node) => {
            if (node.isInline && node.isAtom && !node.isText && node.type.name !== 'hardBreak') {
                hasStructuredInline = true;
                return false;
            }
            return !hasStructuredInline;
        });
        if (hasStructuredInline) return false;
        const dom: Element = editor.view.dom;
        const domText = ((dom instanceof HTMLElement ? dom.innerText : dom.textContent) ?? '').replace(/\u00a0/g, ' ');
        const editorText = editor.getText().replace(/\u00a0/g, ' ');
        if (domText.trim() === editorText.trim()) return false;

        if (domText.trim().length === 0) {
            editor.commands.setContent(getInitialContent(), { emitUpdate: false });
            originalMarkdown = '';
            hasContent = false;
            hasEmbedContent = false;
            draftPreviewParts = EMPTY_DRAFT_PREVIEW_PARTS;
            lastEditorUpdateText = editor.getText();
            return true;
        }

        const parsedDoc = parse_message(domText, 'write', { unifiedParsingEnabled: true });
        if (!parsedDoc?.content) return false;

        editor.commands.setContent(parsedDoc, { emitUpdate: false });
        originalMarkdown = domText;
        hasContent = !isContentEmptyExceptMention(editor);
        refreshDraftPreviewState(editor);
        lastEditorUpdateText = editor.getText();
        return true;
    }

    function getDraftEmbedKind(type: unknown): DraftEmbedKind {
        const value = typeof type === 'string' ? type.toLowerCase() : '';
        if (value.includes('audio') || value.includes('recording')) return 'audio';
        if (value.includes('image')) return 'image';
        if (value.includes('pdf')) return 'pdf';
        if (value.includes('web') || value.includes('website')) return 'website';
        if (value.includes('video')) return 'video';
        if (value.includes('map')) return 'map';
        if (value.includes('code')) return 'code';
        if (value.includes('doc')) return 'document';
        if (value.includes('sheet')) return 'sheet';
        if (value.includes('file')) return 'file';
        if (value.includes('app-skill')) return 'app';
        return 'embed';
    }

    function buildDraftPreviewState(editor: Editor | null | undefined): {
        parts: DraftPreviewParts;
        hasEmbedContent: boolean;
        hasSignupRequiredEmbed: boolean;
    } {
        if (!editor || editor.isDestroyed) {
            return {
                parts: EMPTY_DRAFT_PREVIEW_PARTS,
                hasEmbedContent: false,
                hasSignupRequiredEmbed: false,
            };
        }

        const textContent = editor.getText().replace(/\s+/g, ' ').trim();
        const embedCounts = new Map<DraftEmbedKind, number>();
        const embedOrder: DraftEmbedKind[] = [];
        let hasEmbedContent = false;
        let hasSignupRequiredEmbed = false;
        const addEmbedCount = (kind: DraftEmbedKind, count = 1) => {
            if (!embedCounts.has(kind)) embedOrder.push(kind);
            embedCounts.set(kind, (embedCounts.get(kind) ?? 0) + count);
        };

        editor.state.doc.descendants((node) => {
            if (node.type.name !== 'embed') return true;

            hasEmbedContent = true;
            const attrs = node.attrs ?? {};
            if (!hasSignupRequiredEmbed && embedAttrsNeedSignup(attrs)) {
                hasSignupRequiredEmbed = true;
            }
            const groupedItems = Array.isArray(attrs.groupedItems) ? attrs.groupedItems : [];
            if (groupedItems.length > 0) {
                for (const item of groupedItems) {
                    addEmbedCount(getDraftEmbedKind((item as { type?: unknown }).type));
                }
            } else {
                const groupCount = typeof attrs.groupCount === 'number' && Number.isFinite(attrs.groupCount)
                    ? Math.max(1, attrs.groupCount)
                    : 1;
                addEmbedCount(getDraftEmbedKind(attrs.type), groupCount);
            }

            return true;
        });

        const embeds = embedOrder.map((kind) => ({ kind, count: embedCounts.get(kind) ?? 0 }));
        // Embed drafts reuse the chat-list preview walk so "[Image] describe it"
        // keeps the composed order; text-only drafts keep their plain text.
        const summary = hasEmbedContent
            ? generateDraftPreview('', DRAFT_PREVIEW_MAX_CHARS, editor.getJSON())
            : textContent;
        return {
            parts: { embeds, summary },
            hasEmbedContent,
            hasSignupRequiredEmbed,
        };
    }

    function refreshDraftPreviewState(editor: Editor | null | undefined): void {
        if (!editor || editor.isDestroyed) {
            hasEmbedContent = false;
            draftPreviewParts = EMPTY_DRAFT_PREVIEW_PARTS;
            return;
        }
        const previewState = buildDraftPreviewState(editor);
        hasEmbedContent = previewState.hasEmbedContent;
        draftPreviewParts = previewState.parts;
        setPendingAnonymousFileAttachment(previewState.hasSignupRequiredEmbed);
    }

    let draftPreviewSummary = $derived(draftPreviewParts.summary);
    let hasDraftPreviewEmbeds = $derived(draftPreviewParts.embeds.some(({ count }) => count > 0));
    let hasSendableDraft = $derived(hasContent || hasEmbedContent || hasDraftPreviewEmbeds);
    let locallyDismissedGhostKey = $state<string | null>(null);
    function dismissGhostSuggestion() {
        locallyDismissedGhostKey = ghostSuggestionKey ?? ghostSuggestion;
        dispatch('dismissGhostSuggestion');
    }
    let visibleGhostSuggestion = $derived(
        isMessageFieldFocused && !!ghostSuggestion?.trim() && locallyDismissedGhostKey !== (ghostSuggestionKey ?? ghostSuggestion) &&
        !hasSendableDraft && !callLiveTranscript && !queuedEdit && !$editMessageStore &&
        !$recordingState.isRecordingActive && !$recordingState.showRecordAudioUI &&
        !recordingCorrectionPending && !showCamera && !showSketch && !showMaps &&
        !startNewChatOnClick && !anonymousFileAttachmentPending
    );

    let hasDesktopPointer = $state(false);
    let hasUsedHardwareTab = $state(false);
    let showGhostTabHint = $derived(hasDesktopPointer || hasUsedHardwareTab);

    onMount(() => {
        // The primary pointer is an initial desktop signal. Touch browsers can
        // report the same pointer capabilities with or without a keyboard.
        const desktopPointer = window.matchMedia('(hover: hover) and (pointer: fine)');
        const updateDesktopPointer = () => { hasDesktopPointer = desktopPointer.matches; };
        updateDesktopPointer();
        desktopPointer.addEventListener('change', updateDesktopPointer);

        // Observe Tab before the editor can consume it. Text input, Enter and
        // Backspace can also come from the software keyboard.
        const detectHardwareTab = (event: KeyboardEvent) => {
            if (!event.isTrusted || event.isComposing || event.key !== 'Tab') return;
            hasUsedHardwareTab = true;
            window.removeEventListener('keydown', detectHardwareTab, true);
        };
        window.addEventListener('keydown', detectHardwareTab, true);
        return () => {
            desktopPointer.removeEventListener('change', updateDesktopPointer);
            window.removeEventListener('keydown', detectHardwareTab, true);
        };
    });

    function acceptGhostSuggestion() {
        if (!visibleGhostSuggestion || !ghostSuggestion || !editor || editor.isDestroyed || !editor.isEmpty) return;
        const acceptedText = ghostSuggestion.trim();
        locallyDismissedGhostKey = ghostSuggestionKey ?? ghostSuggestion;
        dispatch('acceptGhostSuggestion');
        setSuggestionText(acceptedText);
    }

    // Every inactive draft, with or without embeds, collapses into the one-line
    // summary (4L9S5); focusing restores the rendered embeds and their controls.
    let isDraftPreview = $derived(!!draftPreviewSummary && hasSendableDraft && !isMessageFieldFocused && !isFullscreen && !recordingLayoutActive && !forceDraftActionsVisible && !anonymousUsageExhausted);

    // Computed state for showing action buttons
    // In extended/fullscreen mode: always visible (no tap required).
    // In minimized mode: shows when prop is true OR when field is focused OR when recording is in progress.
    // CRITICAL: Keep action buttons visible while record button is pressed or recording
    // is active — otherwise the onmouseup/touchend handlers on the record button are
    // removed from the DOM before they can fire (because the editor blur clears
    // isMessageFieldFocused after 150ms, hiding ActionButtons mid-interaction).
    // A live call transcript shows only the expanded field with the spoken
    // words; the call bar owns the controls, so no attach/Send row appears.
    let shouldShowActionButtons = $derived(
        !startNewChatOnClick && !isDraftPreview && !recordingLayoutActive && !callLiveTranscript && (
            isFullscreen ||
            showActionButtons ||
            anonymousUsageExhausted ||
            hasEmbedContent ||
            hasDraftPreviewEmbeds ||
            isMessageFieldFocused ||
            $recordingState.isRecordButtonPressed ||
            $recordingState.showRecordAudioUI
        )
    );
    // A live call transcript always opens the full composer so it stays readable (3RZXL).
    let isInlineCompact = $derived(inlineCompact && !isFullscreen && !recordingShowsDraft && !callLiveTranscript && (recordingLayoutActive || (!shouldShowActionButtons && !isMessageFieldFocused && (!hasSendableDraft || isDraftPreview) && !$recordingState.showRecordAudioUI)));
    let showBaseEmptyInputAffordances = $derived(
        !startNewChatOnClick && !recordingLayoutActive && !shouldShowActionButtons && !isFullscreen && !isMessageFieldFocused && !hasSendableDraft && !isDraftPreview && !showMaps && !showCamera && !showSketch && !callLiveTranscript
    );

    // Single-tap feedback: briefly highlight the inline "Press & hold to record" label
    // in ActionButtons (and force it visible even when there's text in the editor).
    // Set to true when showRecordHint fires AND mic is granted; auto-resets after 1.5s.
    let highlightPressHold = $state(false);
    let highlightTimeout: ReturnType<typeof setTimeout> | null = null;
    $effect(() => {
        // React to showRecordHint changing to true while mic is already granted
        if ($recordingState.showRecordHint && $recordingState.micPermissionState === 'granted') {
            highlightPressHold = true;
            clearTimeout(highlightTimeout ?? undefined);
            highlightTimeout = setTimeout(() => { highlightPressHold = false; }, 1500);
        }
    });

    const PLACEHOLDER_CYCLE_MS = 8000;
    const PLACEHOLDER_FADE_MS = 220;
    const RECORDING_PLACEHOLDER_MIN_WIDTH_PX = 768;
    const E2E_LOG_FORWARDING_SESSION_KEY = 'openmates_e2e_log_forwarding';
    let placeholderCycleTimer: ReturnType<typeof setInterval> | null = null;
    let placeholderCycleFadeTimer: ReturnType<typeof setTimeout> | null = null;
    let showRecordingPlaceholderHint = $state(false);
    let isPlaceholderFading = $state(false);

    function isE2ELogForwardingActive(): boolean {
        if (typeof sessionStorage === 'undefined') return false;
        try {
            return sessionStorage.getItem(E2E_LOG_FORWARDING_SESSION_KEY) !== null;
        } catch {
            return false;
        }
    }

    function isTouchInputDevice(): boolean {
        if (typeof window === 'undefined') return false;
        return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    }

    function hasKeyboardShortcutSupport(): boolean {
        return isDesktop() && window.innerWidth >= RECORDING_PLACEHOLDER_MIN_WIDTH_PX;
    }

    function canShowRecordingPlaceholderHint(): boolean {
        if (typeof window === 'undefined') return false;
        return window.innerWidth >= RECORDING_PLACEHOLDER_MIN_WIDTH_PX;
    }

    function getBasePlaceholderText(): string {
        if (guestCtaMode && !$authStore.isAuthenticated) {
            const keySuffix = anonymousTextSendEnabled ? 'try_free' : 'ask_anything';
            const deviceType = isTouchInputDevice() ? 'touch' : 'desktop';
            return $text(`enter_message.placeholder.guest_${keySuffix}_${deviceType}`);
        }
        if (placeholderText) return placeholderText;
        const variant = get(messageInputPlaceholderVariant);
        const suffix = variant === 'followup' ? 'followup_' : '';
        const deviceType = isTouchInputDevice() ? 'touch' : 'desktop';
        return $text(`enter_message.placeholder.${suffix}${deviceType}`);
    }

    function updateCyclingPlaceholderText() {
        if (isE2ELogForwardingActive()) {
            messageInputPlaceholderOverride.set(getBasePlaceholderText());
            return;
        }

        if (showRecordingPlaceholderHint && canShowRecordingPlaceholderHint()) {
            if (hasKeyboardShortcutSupport()) {
                const shortcutKey = isMacPlatform()
                    ? 'enter_message.placeholder.record_shortcut_mac_desktop'
                    : 'enter_message.placeholder.record_shortcut_control_desktop';
                messageInputPlaceholderOverride.set($text(shortcutKey));
            } else {
                messageInputPlaceholderOverride.set($text('enter_message.placeholder.record_tap_mic_touch'));
            }
        } else {
            messageInputPlaceholderOverride.set(getBasePlaceholderText());
        }
    }

    function refreshPlaceholderOverrideForTranslations() {
        if (guestCtaMode && !$authStore.isAuthenticated) {
            messageInputPlaceholderOverride.set(getBasePlaceholderText());
            return;
        }

        if (placeholderText) {
            messageInputPlaceholderOverride.set(placeholderText);
            return;
        }

        if (placeholderCycleTimer) {
            updateCyclingPlaceholderText();
        }
    }

    function startPlaceholderCycle() {
        if (placeholderCycleTimer) return;
        updateCyclingPlaceholderText();
        placeholderCycleTimer = setInterval(() => {
            isPlaceholderFading = true;
            clearTimeout(placeholderCycleFadeTimer ?? undefined);
            placeholderCycleFadeTimer = setTimeout(() => {
                showRecordingPlaceholderHint = !showRecordingPlaceholderHint;
                updateCyclingPlaceholderText();
                isPlaceholderFading = false;
            }, PLACEHOLDER_FADE_MS);
        }, PLACEHOLDER_CYCLE_MS);
    }

    function stopPlaceholderCycle() {
        clearInterval(placeholderCycleTimer ?? undefined);
        clearTimeout(placeholderCycleFadeTimer ?? undefined);
        placeholderCycleTimer = null;
        placeholderCycleFadeTimer = null;
        showRecordingPlaceholderHint = false;
        isPlaceholderFading = false;
        messageInputPlaceholderOverride.set(null);
    }

    $effect(() => {
        const guestCtaPlaceholderActive = guestCtaMode && !$authStore.isAuthenticated;
        if (!editor || editor.isDestroyed || startNewChatOnClick || placeholderText || guestCtaPlaceholderActive || hasSendableDraft || isMessageFieldFocused) {
            stopPlaceholderCycle();
            if (guestCtaPlaceholderActive) {
                messageInputPlaceholderOverride.set(getBasePlaceholderText());
            }
            return;
        }
        startPlaceholderCycle();
        updateCyclingPlaceholderText();
    });

    // --- Original Markdown Tracking ---
    let originalMarkdown = '';
    // The field holds the beginning of a sentence from the documentation of a skill.
    let starterHint = $state(false);
    $effect(() => {
        if (!hasContent) starterHint = false;
    });
    let isUpdatingFromMarkdown = false;
    let isConvertingEmbeds = false;
    let urlConversionPending = false;

    interface AutoConvertedPasteCandidate {
        embedId: string;
        text: string;
        dismissOnTextEdit: boolean;
        dismissBaselineText: string | null;
    }

    let autoConvertedPasteCandidate = $state<AutoConvertedPasteCandidate | null>(null);
    let pendingDefaultPasteTextForRecovery: string | null = null;

    function waitForNextFrame(): Promise<void> {
        return new Promise((resolve) => {
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => resolve());
                return;
            }
            setTimeout(resolve, 0);
        });
    }

    function setAutoConvertedPasteCandidate(embedId: string, text: string) {
        autoConvertedPasteCandidate = { embedId, text, dismissOnTextEdit: false, dismissBaselineText: null };
        tick().then(waitForNextFrame).then(() => {
            if (autoConvertedPasteCandidate?.embedId === embedId) {
                autoConvertedPasteCandidate = {
                    ...autoConvertedPasteCandidate,
                    dismissBaselineText: editor && !editor.isDestroyed ? editor.getText() : null,
                    dismissOnTextEdit: true,
                };
            }
        });
    }

    // --- Credits State ---
    // True when the user is authenticated but has zero or negative credits.
    // Checked client-side against the synced userProfile store — no server request needed.
    // Self-hosted instances have no payments: the backend never charges there, so
    // a zero balance must not replace Send with "Buy credits".
    let hasNoCredits = $derived($authStore.isAuthenticated && $userProfile.credits <= 0 && !$demoMode && !$isSelfHosted);

    // --- AI Task State ---
    let activeAITaskId = $state<string | null>(null);
    // CRITICAL: Must use $state() for Svelte 5 reactivity - otherwise store subscription updates
    // won't trigger re-evaluation of reactive statements that depend on this variable
    let currentTypingStatus = $state<AITypingStatus>({ isTyping: false, category: null, chatId: null, userMessageId: null, aiMessageId: null });
    let queuedMessageText = $state<string | null>(null); // Message text when a message is queued
    let awaitingAITaskStart = $state(false); // Optimistic stop button immediately after send
    let cancelRequestedWhileAwaiting = $state(false); // If user clicks stop before task_id exists
    let cancelRequestedChatId = $state<string | null>(null);
    let awaitingAITaskTimeoutId: NodeJS.Timeout | null = null;
    let sendClickInProgress = $state(false);
    let pendingNewChatDraftRestore = $state<{
        chatId: string | null;
        text: string;
        preserveChatId: boolean;
    } | null>(null);
    const cancelledNewChatSendIds = new Set<string>();
    let showStopProcessingButton = $derived(!!activeAITaskId || awaitingAITaskStart);
    let showEmptyInputAffordances = $derived(showBaseEmptyInputAffordances && !showStopProcessingButton);
    
    // --- Backspace State ---
    let isBackspaceOperation = false; // Flag to prevent immediate re-grouping after backspace
    
    // --- URL ignore list for embed re-conversion guard ---
    // When the user right-clicks a web/video embed and selects "Paste as text", we add
    // the original URL to this set so detectClosedUrls will not auto-convert it back to
    // an embed on the next editor update.  The set is cleared when the user sends the
    // message or completely clears the message input field.
    let ignoredEmbedUrls = $state<Set<string>>(new Set());
    
    // --- Text-change guard for handleEditorUpdate ---
    // Tracks the last text content processed by handleEditorUpdate.
    // On iOS Firefox, double-tap to select text fires spurious `input` events that
    // ProseMirror interprets as content changes, triggering TipTap's onUpdate even
    // though only the selection changed. Without this guard, each false onUpdate runs
    // heavy operations (markdown serialization, unified parsing, PII detection) and
    // dispatches empty transactions (editor.view.dispatch(state.tr)) which cause
    // further DOM mutations → more input events → an infinite feedback loop that
    // crashes performance.
    let lastEditorUpdateText = '';
    let editorDomInputSyncTimer: ReturnType<typeof setTimeout> | null = null;
    
    // --- Blur timeout tracking ---
    let blurTimeoutId: NodeJS.Timeout | null = null; // Track blur timeout to cancel it if focus is regained
    let restoreEditorFocusTimer: ReturnType<typeof setTimeout> | null = null;
    let editorFocusGeneration = 0;
    let composerDestroyed = false;
    const pendingVoiceCallDraftWaits = new Set<() => void>();
    let preserveComposerFocusOnNextBlur = false;
    let preserveComposerFocusResetTimer: ReturnType<typeof setTimeout> | null = null;
    
    // --- Initial mount tracking ---
    let isInitialMount = $state(true); // Flag to prevent auto-focus during initial mount
    let mountCompleteTimeout: NodeJS.Timeout | null = null; // Track when mount is complete
    
    // --- PII Detection State ---
    // Tracks detected PII matches for highlighting and the warning banner
    let detectedPII = $state<PIIMatch[]>([]);
    // Set of PII match IDs that user has clicked to exclude from replacement
    // These won't be replaced when sending and won't be highlighted
    let piiExclusions = $state<Set<string>>(new Set());
    /** Matches the user chose to keep in this message; the send-time check never counts them as unseen. */
    let piiKeptMatches: PIIMatch[] = [];
    // Ids of highlights the send-time check found that the user had not seen yet.
    // They are outlined and the message is not sent until the user has seen them.
    let newPIIIds = $state<Set<string>>(new Set());
    // Menu opened by tapping a highlight (anchored above that highlight).
    let piiMenu = $state<{ matchId: string; text: string; anchor: { left: number; top: number; width: number } } | null>(null);
    // The running preview scan; the send waits for it before the final check.
    let piiPreviewInFlight: Promise<void> | null = null;
    // Cache of current PII Decoration objects to merge with unclosed-block decorations.
    // Stored separately so they survive when applyHighlightingColors rebuilds the decoration set.
    let currentPIIDecorations: Decoration[] = [];
    // Cache the last text we ran PII detection on to skip redundant work
    let lastPIIText = '';
    let lastPIISettingsVersion = -1;
    let piiPreviewGeneration = 0;
    let piiModelOwner: string | null = null;
    let unsubscribePIIModelState = () => {};
    $effect(() => {
        const owner = `${$authStore.isAuthenticated}:${$userProfile.user_id ?? ''}:${$activeTeamContext.epoch}`;
        untrack(() => {
            if (piiModelOwner !== null && piiModelOwner !== owner) {
                piiPreviewGeneration += 1;
                resetWebPIIDetector();
                detectedPII = [];
                currentPIIDecorations = [];
                lastPIIText = '';
                // The reset dropped the running scan and its highlights: scan the
                // current draft again now, not only after the next keystroke.
                if (editor && !editor.isDestroyed) void runPIIDetectionImmediate(editor);
            }
            piiModelOwner = owner;
        });
    });
    // Debounce timer for PII detection - safety net fallback for edge cases
    let piiDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    /** Drops the banner and highlights of sent text and cancels any scan still running for it. */
    function clearPIIPreviewState() {
        piiPreviewGeneration += 1;
        if (piiDebounceTimer) { clearTimeout(piiDebounceTimer); piiDebounceTimer = null; }
        detectedPII = [];
        currentPIIDecorations = [];
        lastPIIText = '';
        newPIIIds = new Set();
        piiMenu = null;
    }
    // Fallback debounce: if no delimiter is typed for this long, run detection anyway.
    // This catches edge cases like slow typing followed by an immediate send.
    const PII_DEBOUNCE_MS = isWebPIIModelEnabled() ? 400 : 800;
    // Characters that trigger immediate PII detection (natural word/token boundaries).
    // PII patterns like emails, phone numbers, and API keys are only fully formed
    // after the user types a delimiter, so we detect at these boundaries instead of
    // running 16+ regex patterns on every single keystroke.
    const PII_TRIGGER_CHARS = new Set([' ', ',', '.', '\n', '/', ')', ']', '}', ';', ':', '\t']);
    // Flag set by paste handlers to force immediate PII detection on next editor update.
    // Paste events inject complete content (possibly containing PII) so detection should
    // not wait for a delimiter character.
    let piiPasteDetectionPending = false;
    
    // --- Heavy Parsing Debounce ---
    // handleUnifiedParsing and updateOriginalMarkdown are expensive:
    //   - updateOriginalMarkdown serializes the full TipTap document tree to markdown
    //   - handleUnifiedParsing runs the full message parser + regex URL detection + decorations
    // Running these on every keystroke is wasteful — most characters don't change
    // the parsing result. Instead, we use the same boundary-trigger pattern as PII
    // detection: run immediately on delimiter chars and paste, debounce fallback otherwise.
    let heavyParsingDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    const HEAVY_PARSING_DEBOUNCE_MS = 400; // Safety-net fallback (shorter than PII since it affects UX)
    // Re-use PII_TRIGGER_CHARS for consistency — these mark natural word/token boundaries
    // where parsing results are most likely to change (e.g. URL closed by space, code fence closed)
    
    /**
     * Schedule or immediately run the heavy parsing operations.
     * Paste stays immediate. Delimiter-triggered parsing runs in the next task so
     * the browser can paint the keystroke first; regular typing uses the debounce.
     */
    function scheduleHeavyParsing(editor: Editor, transaction: Transaction, forcedByPaste: boolean) {
        const insertedDelimiter = transactionInsertedTriggerCharacter(transaction, PII_TRIGGER_CHARS);
        
        if (forcedByPaste) {
            // Paste content arrives complete and may need immediate embed conversion.
            if (heavyParsingDebounceTimer) { clearTimeout(heavyParsingDebounceTimer); heavyParsingDebounceTimer = null; }
            runHeavyParsing(editor);
        } else {
            // Parse delimiters promptly, but outside TipTap's input transaction so
            // the browser can commit the typed character before parsing the draft.
            if (heavyParsingDebounceTimer) { clearTimeout(heavyParsingDebounceTimer); }
            heavyParsingDebounceTimer = setTimeout(() => {
                heavyParsingDebounceTimer = null;
                if (editor && !editor.isDestroyed) {
                    runHeavyParsing(editor);
                }
            }, insertedDelimiter ? 0 : HEAVY_PARSING_DEBOUNCE_MS);
        }
    }
    
    /**
     * Run the heavy parsing operations immediately.
     * Called at word boundaries and when the debounce timer fires.
     */
    function runHeavyParsing(editor: Editor) {
        // Update original markdown tracking (serializes editor → markdown)
        updateOriginalMarkdown(editor);
        // Run unified parser for write mode (handles unclosed-block decorations)
        handleUnifiedParsing(editor);
    }
    
    /**
     * Flush any pending heavy parsing immediately.
     * Called before sending a message to ensure decorations and markdown are up-to-date.
     */
    function flushHeavyParsing(editor: Editor) {
        if (heavyParsingDebounceTimer) {
            clearTimeout(heavyParsingDebounceTimer);
            heavyParsingDebounceTimer = null;
        }
        if (editor && !editor.isDestroyed) {
            runHeavyParsing(editor);
        }
    }

    function findEmbedNodeById(editor: Editor, embedId: string): { node: ProseMirrorNode; pos: number } | null {
        let result: { node: ProseMirrorNode; pos: number } | null = null;
        editor.state.doc.descendants((node, pos) => {
            const attrs = node.attrs ?? {};
            const contentRef = typeof attrs.contentRef === 'string' ? attrs.contentRef : '';
            if (attrs.id === embedId || contentRef.endsWith(embedId)) {
                result = { node, pos };
                return false;
            }
            return true;
        });
        return result;
    }

    function isDefaultPasteRecoveryEmbedType(embedType: string): boolean {
        return (
            embedType.startsWith('code') ||
            embedType.startsWith('docs') ||
            embedType.startsWith('sheets')
        );
    }

    function collectDefaultPasteRecoveryEmbedIds(editor: Editor): Set<string> {
        const embedIds = new Set<string>();
        editor.state.doc.descendants((node) => {
            const attrs = node.attrs ?? {};
            const embedId = typeof attrs.id === 'string' ? attrs.id : '';
            const embedType = typeof attrs.type === 'string' ? attrs.type : '';
            if (embedId && isDefaultPasteRecoveryEmbedType(embedType)) {
                embedIds.add(embedId);
            }
            return true;
        });
        return embedIds;
    }

    function updateAutoConvertedPasteCandidateVisibility(editor: Editor) {
        if (!autoConvertedPasteCandidate) return;
        const match = findEmbedNodeById(editor, autoConvertedPasteCandidate.embedId);
        if (!match) {
            autoConvertedPasteCandidate = null;
            return;
        }
    }

    function updateDefaultPasteRecoveryCandidate(
        editor: Editor,
        pastedText: string | null,
        existingEmbedIds: Set<string> = new Set()
    ): boolean {
        if (!pastedText || autoConvertedPasteCandidate) return false;

        let embedId: string | null = null;
        editor.state.doc.descendants((node) => {
            const attrs = node.attrs ?? {};
            const embedType = typeof attrs.type === 'string' ? attrs.type : '';
            const candidateId = typeof attrs.id === 'string' ? attrs.id : null;
            if (candidateId && isDefaultPasteRecoveryEmbedType(embedType) && !existingEmbedIds.has(candidateId)) {
                embedId = candidateId;
                return false;
            }
            return true;
        });

        if (embedId) {
            setAutoConvertedPasteCandidate(embedId, pastedText);
            return true;
        }
        return false;
    }

    async function captureDefaultPasteRecoveryCandidate(
        editor: Editor,
        pastedText: string | null,
        existingEmbedIds: Set<string> | null
    ) {
        await tick();
        if (!editor || editor.isDestroyed) return;
        if (updateDefaultPasteRecoveryCandidate(editor, pastedText, existingEmbedIds ?? new Set())) return;

        await waitForNextFrame();
        if (!editor || editor.isDestroyed) return;
        updateDefaultPasteRecoveryCandidate(editor, pastedText, existingEmbedIds ?? new Set());
    }

    async function replaceAutoConvertedPasteWithText() {
        if (!autoConvertedPasteCandidate || !editor || editor.isDestroyed) return;
        const candidate = autoConvertedPasteCandidate;
        const match = findEmbedNodeById(editor, candidate.embedId);
        if (!match) {
            autoConvertedPasteCandidate = null;
            return;
        }

        editor
            .chain()
            .focus()
            .deleteRange({ from: match.pos, to: match.pos + match.node.nodeSize })
            .run();
        editor.commands.insertContentAt(match.pos, candidate.text);
        autoConvertedPasteCandidate = null;

        await tick();
        hasContent = !isContentEmptyExceptMention(editor);
        refreshDraftPreviewState(editor);
        updateOriginalMarkdown(editor);
        lastEditorUpdateText = editor.getText();
        if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
    }

    function appendPasteEmbedReference(embedReference: string, embedId: string, originalText: string) {
        if (!editor || editor.isDestroyed) return;
        updateOriginalMarkdown(editor);

        if (originalMarkdown.includes(embedId)) {
            console.debug('[MessageInput] Paste embed already in originalMarkdown, skipping duplicate insertion:', embedId);
            return;
        }

        const currentMarkdown = originalMarkdown || '';
        originalMarkdown = currentMarkdown + (currentMarkdown ? '\n' : '') + embedReference;

        const parsedDoc = parse_message(originalMarkdown, 'write', {
            unifiedParsingEnabled: true
        });

        if (parsedDoc && parsedDoc.content) {
            isConvertingEmbeds = true;
            try {
                editor.chain().setContent(parsedDoc, { emitUpdate: false }).run();
                editor.commands.focus('end');
                setAutoConvertedPasteCandidate(embedId, originalText);
            } finally {
                isConvertingEmbeds = false;
            }
        }

        hasContent = !isContentEmptyExceptMention(editor);
        refreshDraftPreviewState(editor);
    }

    function insertPreviewPasteEmbed(kind: PastedContentKind, text: string, content: string, language?: string | null) {
        if (!editor || editor.isDestroyed) return;
        const embedId = generateUUID();

        if (kind === 'document') {
            editor.commands.insertContent({
                type: 'embed',
                attrs: {
                    id: embedId,
                    type: 'docs-doc',
                    status: 'finished',
                    contentRef: `preview:docs-doc:${embedId}`,
                    code: content,
                    wordCount: text.split(/\s+/).filter(Boolean).length,
                }
            });
        } else if (kind === 'sheet') {
            const rows = content.split('\n').filter((line) => line.trim().startsWith('|'));
            const cols = Math.max(0, (rows[0]?.match(/\|/g) || []).length - 1);
            editor.commands.insertContent({
                type: 'embed',
                attrs: {
                    id: embedId,
                    type: 'sheets-sheet',
                    status: 'finished',
                    contentRef: `preview:sheets-sheet:${embedId}`,
                    code: content,
                    rows: Math.max(0, rows.length - 2),
                    cols,
                }
            });
        } else {
            editor.commands.insertContent({
                type: 'embed',
                attrs: {
                    id: embedId,
                    type: 'code-code',
                    status: 'finished',
                    contentRef: `preview:code:${embedId}`,
                    code: content,
                    language: language || 'text',
                    lineCount: content.split('\n').length,
                }
            });
        }

        editor.commands.insertContent(' ');
        editor.commands.focus('end');
        setAutoConvertedPasteCandidate(embedId, text);
        hasContent = !isContentEmptyExceptMention(editor);
        refreshDraftPreviewState(editor);
    }

    // --- Unified Parsing Handler ---
    function handleUnifiedParsing(editor: Editor) {
        try {
            // Skip unified parsing if we just performed a backspace operation to prevent immediate re-grouping
            if (isBackspaceOperation) {
                console.debug('[MessageInput] Skipping unified parsing due to recent backspace operation');
                isBackspaceOperation = false; // Reset the flag
                return;
            }
            
            // Use the serialized markdown that preserves json_embed blocks, not plain text
            // This ensures previously converted embeds are maintained when parsing new content
            const markdown = originalMarkdown || editor.getText();
            
            // console.debug('[MessageInput] Using unified parser for write mode:', { 
            //     markdown: markdown.substring(0, 100),
            //     length: markdown.length,
            //     hasNewlines: markdown.includes('\n'),
            //     usingOriginalMarkdown: !!originalMarkdown
            // });
            
            // Check for closed URLs that should be processed for metadata first
            // This should be done before parsing to avoid losing existing embeds
            const closedUrls = detectClosedUrls(editor);
            if (closedUrls.length > 0) {
                console.info('[MessageInput] Found closed URLs to process:', closedUrls);
                processClosedUrls(editor, closedUrls);
                return; // Exit early as editor content will change and trigger another update
            }
            
            // Parse with unified parser in write mode using the preserved markdown
            const parsedDoc = parse_message(markdown, 'write', { 
                unifiedParsingEnabled: true 
            });
            
            // Check if there are streaming data for highlighting
            if (parsedDoc._streamingData && parsedDoc._streamingData.unclosedBlocks.length > 0) {
                console.info('[MessageInput] Found unclosed blocks for highlighting:',
                    parsedDoc._streamingData.unclosedBlocks);
                
                // Apply highlighting colors for unclosed blocks
                applyHighlightingColors(editor, parsedDoc._streamingData.unclosedBlocks);
            } else {
                // No unclosed blocks. PII decorations are managed by rebuildDecorationSet()
                // (called from runPIIDetectionImmediate). Only rebuild the decoration set here
                // when PII decorations match the current editor text — otherwise the cached
                // Decoration positions are stale and ProseMirror silently drops or mispositions
                // them, causing highlights to vanish between PII debounce runs.
                const currentText = editor.getText();
                const piiDecosAreStale = currentPIIDecorations.length > 0 && currentText !== lastPIIText;
                if (!piiDecosAreStale) {
                    const prevDecorationSet = currentDecorationSet;
                    if (currentPIIDecorations.length > 0) {
                        const { state: st } = editor;
                        currentDecorationSet = DecorationSet.create(st.doc, currentPIIDecorations);
                    } else {
                        currentDecorationSet = DecorationSet.empty;
                    }
                    const decorationsChanged = prevDecorationSet !== currentDecorationSet;
                    if (decorationsChanged && decorationPropsSet && editor?.view) {
                        editor.view.dispatch(editor.state.tr);
                    }
                }
                // When PII positions are stale, keep the existing currentDecorationSet
                // unchanged — the PII debounce timer will rebuild with correct positions.
                
                // Check if the parsed document contains preview embeds (closed code blocks)
                // If so, update the editor content to show the rendered embed preview
                if (parsedDoc && parsedDoc.content && hasPreviewEmbeds(parsedDoc)) {
                    console.debug('[MessageInput] Found preview embeds, updating editor with parsed document');
                    // Set flag to prevent originalMarkdown update during this content change
                    isConvertingEmbeds = true;
                    try {
                        editor.chain().setContent(parsedDoc, { emitUpdate: false }).run();
                        console.debug('[MessageInput] Updated editor with preview embeds');
                    } finally {
                        isConvertingEmbeds = false;
                    }
                }
            }
            
        } catch (error) {
            console.error('[MessageInput] Error in unified parsing:', error);
            // Log the error but don't fall back to legacy - we need to fix the unified parser
        }
    }
    
    /**
     * Check if a parsed document contains preview embeds (closed code blocks, tables, etc.)
     * Preview embeds have contentRef starting with 'preview:'
     */
    function hasPreviewEmbeds(doc: ParsedTipTapDoc): boolean {
        if (!doc || !doc.content) return false;
        
        for (const node of doc.content) {
            // Check if this node is a paragraph containing an embed
            if (node.type === 'paragraph' && node.content) {
                for (const child of node.content) {
                    if (child.type === 'embed' && String(child.attrs?.contentRef ?? '').startsWith('preview:')) {
                        return true;
                    }
                }
            }
            // Check for direct embed nodes (shouldn't happen but be safe)
            if (node.type === 'embed' && String(node.attrs?.contentRef ?? '').startsWith('preview:')) {
                return true;
            }
        }
        return false;
    }
    
    /**
     * Detect URLs that have become "closed" and should be processed for metadata
     * A URL is considered closed when it has whitespace (space or newline) after it
     * This function properly handles multiple URLs pasted together by detecting all URLs
     * that are followed by whitespace in the recent content
     */
    function detectClosedUrls(editor: Editor): Array<{url: string, startPos: number, endPos: number}> {
        const closedUrls: Array<{url: string, startPos: number, endPos: number}> = [];
        
        // Use originalMarkdown to preserve existing json_embed blocks when detecting new URLs
        // Fall back to editor text if originalMarkdown is not available yet
        const sourceText = originalMarkdown || editor.getText();
        const ignoredUrls = new Set([...ignoredEmbedUrls,
          ...restoredAppsWorkspaceDraftUrls(currentChatId, tipTapToCanonicalMarkdown(editor.getJSON()))]);
        const lastChar = sourceText.slice(-1);
        
        // Only check for closed URLs if the user just typed a space or newline
        // This ensures we only process URLs when they're actually "closed" (followed by whitespace)
        if (lastChar !== ' ' && lastChar !== '\n') {
            return closedUrls;
        }
        
        // Find all code block ranges to exclude URLs within them in source text
        const codeBlockRanges: Array<{start: number, end: number}> = [];
        
        // Find all types of code blocks: regular code, json_embed, and document_html
        const codeBlockPatterns = [
            /```json_embed\n[\s\S]*?\n```/g,           // json_embed blocks
            /```document_html\n[\s\S]*?\n```/g,        // document_html blocks
            /```[\w]*[:\w/.]*\n[\s\S]*?\n```/g       // regular code blocks (with optional language and path)
        ];
        
        for (const pattern of codeBlockPatterns) {
            pattern.lastIndex = 0; // Reset regex
            let blockMatch;
            while ((blockMatch = pattern.exec(sourceText)) !== null) {
                codeBlockRanges.push({
                    start: blockMatch.index,
                    end: blockMatch.index + blockMatch[0].length
                });
            }
        }
        
        // Find all URLs in the source text
        // We'll check each one to see if it's closed (followed by whitespace) and recently added
        // Track all URLs and their positions
        const allUrls: Array<{url: string, startPos: number, endPos: number}> = [];
        
        for (const match of detectUrlsInText(sourceText)) {
            const url = match.url;
            const urlStart = match.startPos;
            const urlEnd = match.endPos;
            
            // Check if this URL is inside any code block - skip if it is
            const isInsideCodeBlock = codeBlockRanges.some(range => 
                urlStart >= range.start && urlEnd <= range.end
            );
            
            if (!isInsideCodeBlock && !ignoredUrls.has(url)) {
                allUrls.push({
                    url,
                    startPos: urlStart,
                    endPos: urlEnd
                });
            }
        }
        
        // Now check which URLs are "closed" (followed by whitespace)
        // For multiple URLs pasted together, we need to detect all that are followed by space/newline
        // and are in the recent content (within a reasonable distance from the end)
        // Use a more generous threshold to handle multiple long URLs pasted together
        const recentContentThreshold = Math.max(500, sourceText.length * 0.3); // At least 500 chars or 30% of content
        
        for (const urlInfo of allUrls) {
            const { url, startPos, endPos } = urlInfo;
            
            // Check if URL is followed by whitespace (space or newline)
            // This indicates the URL is "closed" and ready for processing
            const charAfterUrl = sourceText[endPos];
            const isFollowedByWhitespace = charAfterUrl === ' ' || charAfterUrl === '\n';
            
            // Check if this URL is in the recent content area
            // This helps us focus on URLs that were just pasted/typed, not old ones
            const distanceFromEnd = sourceText.length - endPos;
            const isInRecentContent = distanceFromEnd <= recentContentThreshold;
            
            // Check if URL is part of a sentence (has non-whitespace text before it)
            // URLs that are part of sentences like "summarize {url}" should NOT be converted to embeds
            // Only standalone URLs (at start of text, after newline, after only whitespace, or after another URL) should be converted
            const textBeforeUrl = sourceText.substring(0, startPos);
            const trimmedBeforeUrl = textBeforeUrl.trim();
            
            // Check if the text before the URL is just another URL (for handling multiple URLs pasted together)
            // This allows "url1 url2 " to convert both URLs
            const urlRegexBefore = /https?:\/\/[^\s]+$/;
            const textBeforeTrimmed = textBeforeUrl.trimEnd();
            const isAfterAnotherUrl = urlRegexBefore.test(textBeforeTrimmed);
            
            // A URL is standalone if:
            // 1. There's no non-whitespace content before it (at start or after only whitespace)
            // 2. It's after a newline
            // 3. It's after another URL (for multiple URLs pasted together)
            const isStandaloneUrl = trimmedBeforeUrl.length === 0 || textBeforeUrl.endsWith('\n') || isAfterAnotherUrl;
            
            // A URL is considered "recently closed" and ready for conversion if:
            // 1. It's followed by whitespace (closed)
            // 2. It's in the recent content area (likely just pasted/typed)
            // 3. The last character of the text is whitespace (user just closed something)
            // 4. It's a standalone URL (not part of a sentence)
            const isRecentlyClosed = isFollowedByWhitespace && isInRecentContent && (lastChar === ' ' || lastChar === '\n') && isStandaloneUrl;
            
            if (isRecentlyClosed) {
                closedUrls.push({
                    url,
                    startPos,
                    endPos
                });
            }
        }
        
        return closedUrls;
    }
    
    // NOTE: Code block detection and embed creation is handled SERVER-SIDE
    // When user sends a message with code blocks:
    // 1. Client sends raw markdown (with code blocks as-is)
    // 2. Server extracts code blocks and creates embeds
    // 3. Server sends embed data back to client for encrypted storage
    // 4. Server replaces code blocks with embed references in stored message
    // This avoids client-side complexity and draft serialization issues
    
    /**
     * Process closed URLs by creating proper embeds with embed_id.
     * 
     * This function:
     * 1. Fetches metadata from preview server (website or YouTube)
     * 2. Creates proper embeds with embed_id stored in EmbedStore
     * 3. Replaces URLs with embed references: {"type": "...", "embed_id": "..."}
     * 
     * The embeds will be:
     * - Extracted by extractEmbedReferences() when message is sent
     * - Loaded from EmbedStore and sent to server
     * - Cached server-side for LLM inference
     * - Resolved for AI context building
     */
    async function processClosedUrls(editor: Editor, closedUrls: Array<{url: string, startPos: number, endPos: number}>) {
        console.debug('[MessageInput] Processing closed URLs:', closedUrls);
        
        if (closedUrls.length === 0 || urlConversionPending) return;

        // URL offsets belong to this exact draft. Keep edits/serialization live
        // while metadata loads, and never apply the offsets to a newer document.
        const sourceMarkdown = originalMarkdown || editor.getText();
        const sourceDocument = editor.state.doc;
        const sourceChatId = currentChatId;
        urlConversionPending = true;
        
        try {
            // Create embeds for all URLs in parallel to improve performance
            // This fetches metadata and stores embeds in EmbedStore
            const embedPromises = closedUrls.map(async (urlInfo) => {
                try {
                    console.info('[MessageInput] Creating embed for URL:', urlInfo.url);
                    const embedResult = await createEmbedFromUrl(urlInfo.url);
                    return { urlInfo, embedResult };
                } catch (error) {
                    console.error('[MessageInput] Error creating embed for URL:', urlInfo.url, error);
                    return { urlInfo, embedResult: null };
                }
            });
            
            const embedResults = await Promise.all(embedPromises);

            if (editor.isDestroyed || currentChatId !== sourceChatId ||
                editor.state.doc !== sourceDocument ||
                (originalMarkdown || editor.getText()) !== sourceMarkdown) {
                console.debug('[MessageInput] Discarding stale URL conversion');
                return;
            }
            
            // Replace URLs with embed reference blocks in the preserved markdown content
            // Process URLs from end to beginning to maintain position integrity when replacing
            const sortedResults = [...embedResults].sort((a, b) => b.urlInfo.startPos - a.urlInfo.startPos);
            let currentText = sourceMarkdown;
            
            for (const { urlInfo, embedResult } of sortedResults) {
                if (!embedResult) {
                    console.warn('[MessageInput] Skipping URL - embed creation failed:', urlInfo.url);
                    continue;
                }
                
                try {
                    console.info('[MessageInput] Successfully created embed for URL:', {
                        url: urlInfo.url,
                        embed_id: embedResult.embed_id,
                        type: embedResult.type
                    });
                    
                    // Replace URL with embed reference block in text content
                    const beforeUrl = currentText.substring(0, urlInfo.startPos);
                    const afterUrl = currentText.substring(urlInfo.endPos);
                    
                    // Ensure proper newline spacing around the embed reference block
                    let processedBeforeUrl = beforeUrl;
                    let processedAfterUrl = afterUrl;
                    
                    // Ensure single newline before the block (if there's content before and it doesn't end with newline)
                    if (processedBeforeUrl.length > 0 && !processedBeforeUrl.endsWith('\n')) {
                        processedBeforeUrl += '\n';
                    }
                    
                    // ALWAYS ensure single newline after the block if there's content after
                    // This prevents the text from being on the same line as the closing fence
                    if (processedAfterUrl.length > 0) {
                        // Only trim if there's actual content (not just whitespace)
                        // Don't remove the space the user just typed!
                        const hasNonWhitespaceContent = processedAfterUrl.trim().length > 0;
                        if (hasNonWhitespaceContent) {
                            // Remove leading whitespace and ensure proper newline separation
                            processedAfterUrl = processedAfterUrl.trimStart();
                            processedAfterUrl = '\n' + processedAfterUrl;
                        }
                        // If it's just whitespace (like a single space), keep it as-is
                    }
                    
                    currentText = processedBeforeUrl + embedResult.embedReference + processedAfterUrl;
                    
                    console.debug('[MessageInput] Replaced URL with embed reference:', {
                        url: urlInfo.url,
                        embed_id: embedResult.embed_id,
                        type: embedResult.type
                    });
                    
                } catch (error) {
                    console.error('[MessageInput] Error processing URL:', urlInfo.url, error);
                }
            }
            
            // Update the original markdown and then re-parse with unified parser
            console.debug('[MessageInput] Updated originalMarkdown with embed references:', {
                previousLength: originalMarkdown?.length || 0,
                newLength: currentText.length,
                hasEmbedRef: currentText.includes('"embed_id"'),
                preview: currentText.substring(0, 100) + (currentText.length > 100 ? '...' : '')
            });
            isConvertingEmbeds = true;
            originalMarkdown = currentText;
            
            // Re-parse the updated markdown with unified parser to create embed nodes
            const parsedDoc = parse_message(originalMarkdown, 'write', { unifiedParsingEnabled: true });
            
            if (parsedDoc && parsedDoc.content) {
                // Update editor with the parsed content that includes embed nodes
                // Use chain().setContent(content, { emitUpdate: false }).run() to match the working draft loading pattern
                editor.chain().setContent(parsedDoc, { emitUpdate: false }).run();
                console.debug('[MessageInput] Updated editor with unified parser result');
                
                // After embed conversion, the URL text that may have triggered a PII
                // false positive is gone from the editor. Invalidate the PII text cache
                // and re-run detection so the stale banner (e.g. "Found 1 phone number"
                // from a URL path segment) is cleared.
                lastPIIText = '';
                runPIIDetectionImmediate(editor);
            }
            
        } finally {
            isConvertingEmbeds = false;
            urlConversionPending = false;
        }
    }
    
    /**
     * Update the editor content from markdown
     * Used when we modify the markdown (e.g., URL replacements) and need to sync the editor
     */
    function updateEditorFromMarkdown(editor: Editor, markdown: string) {
        isUpdatingFromMarkdown = true;
        
        try {
            // Parse the markdown and update the editor
            // For now, we'll use a simple approach - in future iterations we can enhance this
            const parsedDoc = parse_message(markdown, 'write', { unifiedParsingEnabled: true });
            
            if (parsedDoc && parsedDoc.content) {
                editor.chain().setContent(parsedDoc, { emitUpdate: false }).run();
            }
            
            console.debug('[MessageInput] Updated editor from markdown:', {
                length: markdown.length
            });
            
        } catch (error) {
            console.error('[MessageInput] Error updating editor from markdown:', error);
        } finally {
            isUpdatingFromMarkdown = false;
        }
    }

    function escapeHtml(value: string): string {
        return value
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function rememberDraftMarkdownToHtml(markdown: string): string {
        const [prefixLine = '', ...rest] = markdown.split(/\r?\n/);
        const quoteLines = rest
            .filter((line) => line.trim().length > 0)
            .map((line) => line.replace(/^> ?/, ''));
        const quoteHtml = quoteLines.length > 0
            ? `<blockquote>${quoteLines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</blockquote>`
            : '';
        return `<p>${escapeHtml(prefixLine)}</p>${quoteHtml}`;
    }
    
    /**
     * Update the original markdown based on editor changes
     * This preserves the user's original intent while allowing rich editing
     * IMPORTANT: This function should preserve existing json_embed blocks by using TipTap serialization
     */
    function updateOriginalMarkdown(editor: Editor) {
        if (isUpdatingFromMarkdown || isConvertingEmbeds) {
            return; // Prevent infinite loops and preserve markdown during embed conversions
        }
        
        // If the editor content is just the default mention, treat as empty
        if (isContentEmptyExceptMention(editor)) {
            originalMarkdown = '';
        } else {
            try {
                // Use TipTap's built-in serialization to convert the editor content back to markdown
                // This should preserve embed nodes as json_embed blocks
                const serializedMarkdown = tipTapToCanonicalMarkdown(editor.getJSON());
                originalMarkdown = serializedMarkdown;
            } catch (error) {
                console.warn('[MessageInput] Error serializing TipTap content, falling back to plain text:', error);
                // Fallback to plain text if serialization fails
                originalMarkdown = editor.getText();
            }
        }
    }
    
    /**
     * Get the original markdown for sending to server
     * This returns the user's actual typed content without TipTap conversion artifacts
     */
    function getOriginalMarkdownForSending(): string {
        return originalMarkdown;
    }

    /**
     * Apply TipTap decorations to highlight unclosed blocks in write mode
     * Uses TipTap's native decoration system to avoid DOM conflicts
     */
    function applyHighlightingColors(editor: Editor, unclosedBlocks: UnclosedBlock[]) {
        // Debug: unclosed blocks for decoration (logged only at info level to reduce keystroke overhead)

        const { state, view } = editor;
        const { doc } = state;
        const text = editor.getText();
        // console.debug('[MessageInput] applyHighlightingColors called with unclosedBlocks:', unclosedBlocks, 'editor text:', text);

        // console.debug('[MessageInput] Editor state:', {
        //     docSize: doc.content.size,
        //     textLength: text.length,
        //     text: text.substring(0, 100) + (text.length > 100 ? '...' : '')
        // });

        try {
            // Map each line to its start offset for precise range mapping
            const lines = text.split('\n');
            const lineStartOffsets: number[] = [];
            let acc = 0;
            for (let i = 0; i < lines.length; i++) {
                lineStartOffsets.push(acc);
                acc += lines[i].length + 1; // +1 for the newline
            }

            // Build decorations for all unclosed blocks (support multiple ranges)
            const decorations: Array<{ from: number; to: number; className: string; type: string; }> = [];
            // Track last table decoration end to avoid creating multiple overlapping table decorations
            let lastTableDecorationTo = -1;

            const clampToDoc = (pos: number) => Math.max(1, Math.min(pos, doc.content.size));

            for (const block of unclosedBlocks) {
                let className = 'unclosed-block-default';
                switch (block.type) {
                    case 'code': className = 'unclosed-block-code'; break;
                    case 'table': className = 'unclosed-block-table'; break;
                    case 'document_html': className = 'unclosed-block-html'; break;
                    case 'url': {
                        // Check if this is a YouTube URL from the block content
                        // Use the same pattern as EMBED_PATTERNS.YOUTUBE_URL for consistency
                        // Note: This is a fallback - YouTube URLs should be detected as 'video' type in streamingSemantics
                        // Matches: youtube.com, www.youtube.com, m.youtube.com (mobile), youtu.be
                        // Supports: /watch?v=, /embed/, /shorts/, /v/ (legacy) formats
                        const youtubePattern = /(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/;
                        if (block.content && youtubePattern.test(block.content)) {
                            className = 'unclosed-block-video';
                            console.debug('[MessageInput] Detected YouTube URL in url block, using video highlight color (red)');
                        } else {
                            className = 'unclosed-block-url';
                        }
                        break;
                    }
                    case 'video':
                        // YouTube videos use the video highlight color.
                        className = 'unclosed-block-video';
                        console.debug('[MessageInput] Video block detected, using video highlight color (red):', block.content?.substring(0, 50));
                        break;
                    case 'markdown':
                        className = 'unclosed-block-markdown';
                        break;
                    default:
                        className = 'unclosed-block-default';
                        break;
                }

                const startLine: number = typeof block.startLine === 'number' ? block.startLine : 0;
                const startLineOffset = lineStartOffsets[Math.max(0, Math.min(startLine, lineStartOffsets.length - 1))] ?? 0;

                if (block.type === 'code') {
                    // Find the opening fence on or after startLine
                    let openIndex = -1;
                    for (let ln = startLine; ln < lines.length && openIndex === -1; ln++) {
                        const lineText = lines[ln];
                        const idx = lineText.indexOf('```');
                        if (idx !== -1) openIndex = lineStartOffsets[ln] + idx;
                    }
                    if (openIndex === -1) openIndex = startLineOffset; // fallback

                    // Find the closing fence after opening; if absent, highlight to end
                    const closeIndex = text.indexOf('```', openIndex + 3);
                    
                    // Highlight from opening fence to end of text if no closing fence
                    const from = clampToDoc(openIndex + 1);
                    const to = clampToDoc((closeIndex !== -1 ? closeIndex + 3 : text.length) + 1);
                    if (from < to) decorations.push({ from, to, className, type: 'code' });
                    continue;
                }

                if (block.type === 'url' || block.type === 'video') {
                    // Check if URL is part of a sentence - if so, skip highlighting
                    // URLs that are part of sentences like "summarize {url}" should NOT be highlighted
                    // Only standalone URLs should be highlighted
                    const url = block.content;
                    let urlStartPos: number;
                    
                    if (typeof block.tokenStartCol === 'number') {
                        urlStartPos = startLineOffset + block.tokenStartCol;
                    } else {
                        const startIndex = text.indexOf(url, startLineOffset);
                        if (startIndex === -1) continue; // URL not found, skip
                        urlStartPos = startIndex;
                    }
                    
                    // Check if URL is standalone (not part of a sentence)
                    const textBeforeUrl = text.substring(0, urlStartPos);
                    const trimmedBeforeUrl = textBeforeUrl.trim();
                    
                    // Check if the text before the URL is just another URL (for handling multiple URLs pasted together)
                    const urlRegexBefore = /https?:\/\/[^\s]+$/;
                    const textBeforeTrimmed = textBeforeUrl.trimEnd();
                    const isAfterAnotherUrl = urlRegexBefore.test(textBeforeTrimmed);
                    
                    // A URL is standalone if:
                    // 1. There's no non-whitespace content before it (at start or after only whitespace)
                    // 2. It's after a newline
                    // 3. It's after another URL (for multiple URLs pasted together)
                    const isStandaloneUrl = trimmedBeforeUrl.length === 0 || textBeforeUrl.endsWith('\n') || isAfterAnotherUrl;
                    
                    // Only highlight standalone URLs - skip URLs that are part of sentences
                    if (!isStandaloneUrl) {
                        continue;
                    }
                    
                    // Use precise character positions when available (preferred)
                    if (typeof block.tokenStartCol === 'number' && typeof block.tokenEndCol === 'number') {
                        const tokenStartCol = block.tokenStartCol as number;
                        const tokenEndCol = block.tokenEndCol as number;
                        const from = clampToDoc(startLineOffset + tokenStartCol + 1);
                        const to = clampToDoc(startLineOffset + tokenEndCol + 1);
                        if (from < to) {
                            decorations.push({ from, to, className, type: block.type });
                        }
                    } else {
                        // Fallback to indexOf method for backwards compatibility
                        const startIndex = text.indexOf(url, startLineOffset);
                        if (startIndex !== -1) {
                            const endIndex = startIndex + url.length;
                            const from = clampToDoc(startIndex + 1);
                            const to = clampToDoc(endIndex + 1);
                            if (from < to) {
                                decorations.push({ from, to, className, type: block.type });
                            }
                        }
                    }
                    continue;
                }

                if (block.type === 'table') {
                    // Highlight contiguous table lines until an empty line appears
                    let firstLine = startLine;
                    // If startLine doesn't include a pipe, search downwards for the next pipe row
                    while (firstLine < lines.length && !lines[firstLine].includes('|')) firstLine++;
                    if (firstLine >= lines.length) continue;

                    let lastLine = firstLine;
                    for (let ln = firstLine; ln < lines.length; ln++) {
                        const lt = lines[ln];
                        const trimmedLt = lt.trim();
                        if (trimmedLt === '') {
                            // Allow blank lines within a table if the following non-blank line is still a table row
                            let k = ln + 1;
                            while (k < lines.length && lines[k].trim() === '') k++;
                            if (k < lines.length && lines[k].includes('|')) {
                                // skip over blanks and continue
                                ln = k - 1; // loop will ++ to k
                                continue;
                            }
                            break; // end of table block
                        }
                        if (!trimmedLt.includes('|')) break; // no longer a table row
                        lastLine = ln;
                    }
                    const from = clampToDoc(lineStartOffsets[firstLine] + 1);
                    // end at end of lastLine text
                    const endOffset = lineStartOffsets[lastLine] + lines[lastLine].length;
                    const to = clampToDoc(endOffset + 1);
                    // Avoid pushing multiple overlapping/adjacent table decorations for the same block
                    if (from < to && from > lastTableDecorationTo) {
                        decorations.push({ from, to, className, type: 'table' });
                        lastTableDecorationTo = to;
                    }
                    continue;
                }

                // Markdown token highlighting: use tokenStartCol/tokenEndCol when present
                if (block.type === 'markdown' && typeof block.tokenStartCol === 'number' && typeof block.tokenEndCol === 'number') {
                    const tokenStartCol = block.tokenStartCol as number;
                    const tokenEndCol = block.tokenEndCol as number;
                    const from = clampToDoc(startLineOffset + tokenStartCol + 1);
                    const to = clampToDoc(startLineOffset + tokenEndCol + 1);
                    if (from < to) decorations.push({ from, to, className, type: block.type });
                    continue;
                }

                // Default: highlight current line
                const lineEnd = text.indexOf('\n', startLineOffset);
                const from = clampToDoc(startLineOffset + 1);
                const to = clampToDoc((lineEnd === -1 ? text.length : lineEnd) + 1);
                if (from < to) decorations.push({ from, to, className, type: block.type });
            }

            // Decorations created from unclosed blocks (omit per-keystroke logging for performance)

            const tipTapDecorations = decorations.map(dec => {
                // For URLs/videos, use inclusiveEnd: false to prevent highlighting beyond the URL
                // For other block types, use inclusiveEnd: true to include the end position
                const isUrlOrVideo = dec.type === 'url' || dec.type === 'video';
                return Decoration.inline(dec.from, dec.to, {
                    class: dec.className,
                    'data-block-type': dec.type
                }, {
                    inclusiveStart: false,
                    inclusiveEnd: !isUrlOrVideo // URLs/videos: false, others: true
                });
            });

            // Merge unclosed-block decorations with PII decorations so both are visible.
            // Only include PII decorations when they match the current editor text —
            // stale PII positions cause misplaced or missing highlights.
            const piiDecosForMerge = (editor.getText() === lastPIIText) ? currentPIIDecorations : [];
            const allDecorations = [...tipTapDecorations, ...piiDecosForMerge];
            currentDecorationSet = DecorationSet.create(doc, allDecorations);
            if (!decorationPropsSet) {
                view.setProps({
                    decorations: () => currentDecorationSet ?? DecorationSet.empty,
                });
                decorationPropsSet = true;
            }
            // Always dispatch to refresh (also clears when empty)
            view.dispatch(state.tr);

        } catch (error) {
            console.error('[MessageInput] Error in TipTap decoration highlighting:', error);
        }
    }

    /**
     * Update embed group layouts based on container width
     * Applies container-mobile class to web-website-preview-group elements when narrow
     * (< 450px = mobile override, >= 450px = default desktop layout)
     */
    function updateEmbedGroupLayouts() {
        if (!editorElement) return;
        
        try {
            const websiteGroups = editorElement.querySelectorAll('.web-website-preview-group');
            
            websiteGroups.forEach((group: Element) => {
                const scrollContainer = group.querySelector('.group-scroll-container') as HTMLElement;
                if (!scrollContainer) return;
                
                const containerWidth = scrollContainer.offsetWidth;
                const isMobile = containerWidth < 450;
                
                // Apply mobile class only when container is narrow
                // Desktop is the default layout (no class needed)
                if (isMobile) {
                    group.classList.add('container-mobile');
                    } else {
                    group.classList.remove('container-mobile');
                }
            });
        } catch (error) {
            console.error('[MessageInput] Error updating embed group layouts:', error);
        }
    }

    /**
     * Setup ResizeObserver for embed groups to handle dynamic width changes
     */
    function setupEmbedGroupResizeObserver() {
        if (embedGroupResizeObserver) {
            embedGroupResizeObserver.disconnect();
        }
        
        embedGroupResizeObserver = new ResizeObserver((_entries) => {
            // Debounce the layout updates to avoid excessive recalculations
            clearTimeout(layoutUpdateTimeout);
            layoutUpdateTimeout = setTimeout(() => {
                updateEmbedGroupLayouts();
            }, 50);
        });
        
        // Observe all existing group scroll containers
        observeEmbedGroupContainers();
    }
    
    /**
     * Observe embed group containers for resize changes
     */
    function observeEmbedGroupContainers() {
        if (!editorElement || !embedGroupResizeObserver) return;
        
        try {
            const scrollContainers = editorElement.querySelectorAll('.web-website-preview-group .group-scroll-container');
            
            scrollContainers.forEach((container) => {
                embedGroupResizeObserver.observe(container as HTMLElement);
            });
            
            // Performance: removed per-keystroke console.debug for embed group observer count
        } catch (error) {
            console.error('[MessageInput] Error setting up embed group observers:', error);
        }
    }
    
    // Debounce timeout for layout updates
    let layoutUpdateTimeout: NodeJS.Timeout;
 
    /**
     * Inline style for the message-field div.
     * In narrow fullscreen (<1024px, containerRect available): position:fixed covering the chat card,
     *   leaving 20px visible at top so the user can tap outside to dismiss.
     * In fullscreen (fallback, no containerRect yet): height 65dvh.
     * In maps/camera overlay open (non-fullscreen only): fixed height 400px.
     * Default: auto height, max 350px.
     *
     * IMPORTANT: In fullscreen mode, we always use an explicit pixel height (never `height: auto`)
     * so that Svelte transitions on absolutely-positioned children (e.g. MapsView's slide transition)
     * can correctly measure the container height via getComputedStyle. With `height: auto` on a
     * `position: fixed` element, getComputedStyle may return `0px` synchronously before the browser
     * has performed a layout pass, causing the slide animation to animate to 0 height and Leaflet
     * to initialise in a zero-height container (making the map invisible).
     */
    let messagePanelStyle = $derived((() => {
        if (recordingLayoutActive && !recordingShowsDraft) {
            const height = inlineCompact ? '48px' : 'var(--composer-compact-height, 60px)';
            return `height: ${height}; max-height: ${height};`;
        }
        // Fullscreen checks run first so that opening maps/camera while the field
        // is expanded does NOT collapse it back to 400px. The map/camera overlays
        // use `position:absolute; inset:0` and fill whatever height the field has,
        // so they work correctly inside a fullscreen container too.
        if (isFullscreen && containerRect && typeof window !== 'undefined') {
            // Cover the chat card, leaving 20px visible at top so the user can still tap
            // outside to dismiss. Uses position:fixed anchored to containerRect so it works
            // correctly even when sidebars are open.
            // max-width:none overrides .message-input-container > * { max-width: 629px }.
            // Use an explicit pixel height (containerRect.height - 20) instead of `height:auto`
            // so that Svelte transitions on child overlays (MapsView, CameraView) can measure
            // the container height correctly via getComputedStyle before the browser layout pass.
            const top    = containerRect.top + FULLSCREEN_TOP_GUTTER_PX;
            const bottom = window.innerHeight - containerRect.bottom;
            const left   = containerRect.left;
            const right  = window.innerWidth - containerRect.right;
            const height = containerRect.height - FULLSCREEN_TOP_GUTTER_PX;
            return [
                'position: fixed',
                `left: ${left}px`,
                `top: ${top}px`,
                `right: ${right}px`,
                `bottom: ${bottom}px`,
                'width: auto',
                `height: ${height}px`,
                'max-height: none',
                'max-width: none',
                'z-index: 200',
                'border-radius: var(--radius-8)',
            ].join('; ') + ';';
        }
        if (isFullscreen) {
            // Fallback when containerRect is not yet available (initial render edge case).
            return `height: ${MESSAGE_FIELD_FULLSCREEN_FALLBACK_VH * 100}dvh; max-height: ${MESSAGE_FIELD_FULLSCREEN_FALLBACK_VH * 100}dvh;`;
        }
        // Maps/camera/sketch overlay open (non-fullscreen only): grow to fixed height so the
        // overlay fills edge-to-edge. When closing, we fall through to the default below
        // which correctly restores `height: auto` without affecting fullscreen state.
        if (showMaps || showCamera || showSketch) {
            return `height: ${MESSAGE_FIELD_MAPS_HEIGHT}px; max-height: ${MESSAGE_FIELD_MAPS_HEIGHT}px;`;
        }
        if (isInlineCompact) {
            return 'height: 48px; max-height: 48px;';
        }
        // An unaccepted suggestion is a preview, so let it determine the
        // panel height even when the keyboard reduces the visible viewport.
        if (visibleGhostSuggestion) {
            return 'height: auto; max-height: none;';
        }
        // Capped by the visible viewport too, so a long draft scrolls inside the field
        // instead of pushing the send button below a phone keyboard.
        return `height: auto; max-height: var(--composer-max-height, ${MESSAGE_FIELD_MAX_HEIGHT}px);`;
    })());

    // In fullscreen the scrollable content area fills the panel height minus the action buttons row (~120px).
    let messagePanelScrollableStyle = $derived(
        visibleGhostSuggestion
            ? 'flex: none; max-height: none; overflow: visible; padding-bottom: var(--spacing-2);'
            : isFullscreen && recordingShowsDraft
            ? 'max-height: 100%;'
            : isFullscreen
            ? 'max-height: calc(100% - 120px);'
            : 'max-height: 250px;'
    );

    let unauthenticatedCtaLabel = $derived(
        guestComposerState?.kind === 'account' && guestComposerState.action === 'login'
            ? $text('login.login') : $text('signup.sign_up')
    );

    $effect(() => {
        if (!$authStore.isAuthenticated) {
            lastAuthMethod = getLastAuthMethod();
        }
    });

    // --- Lifecycle ---
    let languageChangeHandler: () => void;
    // Handles embedUpdated events from chatSyncService for in-editor (draft) embeds
    // whose background processing fails (e.g. PDF OCR error) before the message is sent.
    let embedUpdatedFromServerHandler: ((event: Event) => void) | null = null;
    const currentDraftPdfUploadEmbedIds = new Set<string>();
    let resizeObserver: ResizeObserver;
    let embedGroupResizeObserver: ResizeObserver;
    // ProseMirror decorations plumbing
    let decorationPropsSet = false;
    let currentDecorationSet: DecorationSet | null = null;

    // onMount, onDestroy, editor handlers, setupEventListeners, cleanup remain the same

    onMount(() => {
        let previousModelStatus: string | undefined;
        let previousEnhancedRevision: number | undefined;
        const stopModelState = webPIIDetectorState.subscribe((state) => {
            const finishedBackgroundLoad = previousModelStatus === 'loading' && state.status === 'ready';
            previousModelStatus = state.status;
            // A partial preview kept scanning its remaining windows in the background.
            const revisionChanged = state.enhancedRevision !== undefined && state.enhancedRevision !== previousEnhancedRevision;
            previousEnhancedRevision = state.enhancedRevision;
            if (revisionChanged && cachedPIISettings?.masterEnabled && editor && !editor.isDestroyed) {
                lastPIIText = '';
                void runPIIDetectionImmediate(editor);
            }
            if (finishedBackgroundLoad && cachedPIISettings?.masterEnabled && editor && !editor.isDestroyed) {
                // A bounded preview can finish with basic checks while assets
                // keep downloading. Recheck the current draft once they arrive.
                lastPIIText = '';
                void runPIIDetectionImmediate(editor);
            }
            // A preview that outran its budget while the model is still downloading
            // is not "unavailable": the download continues, the draft is rechecked when
            // it finishes and a send waits for the model. Only a failed or stalled
            // model gets the notice. A 'partial' preview is a working but slow model
            // whose remaining scan finishes in the background, so it gets none either.
            const stalled = state.fallbackReason === 'timeout' || state.fallbackReason === 'size';
            const unavailable = state.status === 'error' || (stalled && state.status !== 'loading');
            if (!unavailable || !cachedPIISettings?.masterEnabled
                || !isWebPIIModelEnabled() || !claimWebPIIFallbackNotice()) return;
            notificationStore.addNotificationWithOptions('info', {
                message: get(text)('enter_message.pii.basic_detection_notice'),
                duration: 8000,
                dedupeKey: 'web-pii-basic-mode',
                actionLabel: get(text)('enter_message.pii.model_retry'),
                onAction: () => { if (!composerDestroyed) retryPIIModel(); },
            });
        });
        const retryAfterReconnect = () => {
            if (cachedPIISettings?.masterEnabled && get(webPIIDetectorState).status === 'error') retryPIIModel();
        };
        window.addEventListener('online', retryAfterReconnect);
        unsubscribePIIModelState = () => {
            stopModelState();
            window.removeEventListener('online', retryAfterReconnect);
        };
        // Stored account opt-outs must be decrypted before any model/license request.
        void personalDataStore.ensureEnhancementReady().then(() => {
            if (!composerDestroyed && isWebPIIModelEnabled()) return preloadWebPIIDetector();
        }).catch(() => {});
        lastAuthMethod = getLastAuthMethod();
        if (!$authStore.isAuthenticated) void checkGuestAccess();
        const retryGuestAccessOnline = () => {
            if (!get(authStore).isAuthenticated && guestAccessPhase === 'failed') void checkGuestAccess(true);
        };
        window.addEventListener('online', retryGuestAccessOnline);
        const stopGuestAccessRetry = () => window.removeEventListener('online', retryGuestAccessOnline);
        const previousUnsubscribePIIModelState = unsubscribePIIModelState;
        unsubscribePIIModelState = () => { previousUnsubscribePIIModelState?.(); stopGuestAccessRetry(); };

        if (!editorElement) {
            console.error("Editor element not found on mount.");
            return;
        }

        editor = new Editor({
            element: editorElement,
            extensions: getEditorExtensions(),
            content: getInitialContent(),
            editable: !startNewChatOnClick,
            onFocus: handleEditorFocus,
            onBlur: handleEditorBlur,
            onUpdate: handleEditorUpdate,
            editorProps: {
                // Handle paste events at the ProseMirror level to intercept before default handling
                handlePaste: (view, event, _slice) => {
                    rememberPastedCallText(event);
                    // ── Embed paste detection (highest priority) ───────────────────────
                    // Two detection paths:
                    //
                    // Path A (Chromium / Firefox): "application/x-openmates-embed" MIME
                    //   type written by writeEmbedToClipboard(). Contains the full embed
                    //   JSON directly.
                    //
                    // Path B (Safari): Safari silently drops non-allowlisted MIME types,
                    //   so "application/x-openmates-embed" is never written. Instead we
                    //   embed the JSON in a hidden <meta name="x-openmates-embed"> tag
                    //   inside the "text/html" clipboard entry (which Safari does allow).
                    //   We decode the base64 content attribute to recover the JSON.
                    //
                    // Single embed copy: JSON is an EmbedClipboardData object.
                    // Message copy (with embeds): JSON is an EmbedClipboardData array.
                    // In both cases we insert embed node(s) into the editor and prevent
                    // default paste. For message copy we also let the text flow through
                    // by re-triggering a plain-text paste after the embeds.

                    // Try Path A first (Chromium/Firefox).
                    let embedJson = event.clipboardData?.getData('application/x-openmates-embed') || '';

                    // Try Path B (Safari) if Path A gave nothing.
                    if (!embedJson) {
                        const htmlContent = event.clipboardData?.getData('text/html') || '';
                        if (htmlContent) {
                            // Look for <meta name="x-openmates-embed" content="...">
                            const metaMatch = htmlContent.match(/<meta\s[^>]*name="x-openmates-embed"[^>]*content="([^"]*)"[^>]*>/i)
                                          || htmlContent.match(/<meta\s[^>]*content="([^"]*)"[^>]*name="x-openmates-embed"[^>]*>/i);
                            if (metaMatch) {
                                try {
                                    // Decode base64 → UTF-8 JSON
                                    embedJson = decodeURIComponent(escape(atob(metaMatch[1])));
                                    console.debug('[MessageInput] Extracted embed JSON from text/html meta tag (Safari path)');
                                } catch (decodeErr) {
                                    console.warn('[MessageInput] Failed to decode embed JSON from meta tag:', decodeErr);
                                }
                            }
                        }
                    }

                    if (embedJson) {
                        event.preventDefault();
                        event.stopPropagation();
                        try {
                            const parsed = JSON.parse(embedJson);
                            // Normalise: single object → wrap in array
                            const embedDataList = Array.isArray(parsed) ? parsed : [parsed];

                            for (const embedData of embedDataList) {
                                const attrs = parseEmbedClipboardData(embedData);
                                editor.commands.insertContent([
                                    { type: 'embed', attrs },
                                    { type: 'text', text: ' ' },
                                ]);
                            }

                            // For message-copy (array), also paste the accompanying text so
                            // any prose around the embeds is preserved. We deliberately skip
                            // this for single-embed copy (the user only wanted the card).
                            if (Array.isArray(parsed)) {
                                const msgText = event.clipboardData?.getData('text/plain');
                                if (msgText) {
                                    // Strip embed markdown blocks from the text to avoid
                                    // double-representation — the live cards already carry the content.
                                    const strippedText = msgText
                                        .replace(/```json[\s\S]*?```/g, '')
                                        .trim();
                                    if (strippedText) {
                                        editor.commands.insertContent(strippedText + ' ');
                                    }
                                }
                            }

                            editor.commands.focus('end');
                            hasContent = !isContentEmptyExceptMention(editor);
                            refreshDraftPreviewState(editor);
                            console.debug('[MessageInput] Pasted embed(s) from clipboard:', embedDataList.length);
                        } catch (err) {
                            console.warn('[MessageInput] Failed to parse embed clipboard data, falling through to default paste:', err);
                            // Fall through — allow the default paste to handle it
                        }
                        return true;
                    }

                    const rawPasteText = event.clipboardData?.getData('text/plain');
                    const text = rawPasteText ? sanitizeText(rawPasteText) : rawPasteText;

                    if (text) {
                        // Check for chat YAML with embedded link (highest priority)
                        const chatLink = extractChatLinkFromYAML(text);
                        if (chatLink) {
                            // We found a chat link in YAML format
                            // Insert just the link and return true to prevent default handling
                            event.preventDefault();
                            event.stopPropagation();
                            editor.commands.insertContent(chatLink + ' ');
                            console.debug('[MessageInput] Pasted chat link from YAML (via editorProps):', chatLink);
                            return true; // Prevent default paste handling
                        }

                        // Detect OpenMates message markdown copied from the chat UI.
                        // When the custom clipboard MIME payload is unavailable (for example,
                        // browser/OS clipboard fallbacks), copied messages with embeds can
                        // arrive as plain text containing ```json embed reference blocks.
                        // In this case we must preserve message semantics (text + embeds)
                        // instead of converting the entire paste into a code embed.
                        const normalizedPasteText = text.replace(/\r\n?/g, '\n');
                        const embedRefsFromPlainText = extractEmbedReferences(normalizedPasteText);
                        if (embedRefsFromPlainText.length > 0) {
                            event.preventDefault();
                            event.stopPropagation();

                            // Keep the exact copied markdown shape so subsequent parsing,
                            // draft persistence, and send payload generation stay canonical.
                            originalMarkdown = normalizedPasteText;
                            const parsedDoc = parse_message(originalMarkdown, 'write', {
                                unifiedParsingEnabled: true,
                            });

                            if (parsedDoc && parsedDoc.content) {
                                isConvertingEmbeds = true;
                                try {
                                    editor.chain().setContent(parsedDoc, { emitUpdate: false }).run();
                                } finally {
                                    isConvertingEmbeds = false;
                                }
                            } else {
                                editor.commands.insertContent(normalizedPasteText);
                            }

                            editor.commands.focus('end');
                            hasContent = !isContentEmptyExceptMention(editor);
                            refreshDraftPreviewState(editor);
                            console.debug('[MessageInput] Pasted OpenMates message from text/plain fallback:', {
                                embedCount: embedRefsFromPlainText.length,
                            });
                            return true;
                        }
                        
                        const vsCodeEditorData = event.clipboardData?.getData('vscode-editor-data') || null;
                        const htmlPasteText = event.clipboardData?.getData('text/html') || null;
                        {
                            // Files (e.g. the image Excel/Sheets add next to copied cells) are
                            // snapshotted now; the clipboard is unreadable after the event.
                            const pastedFiles: File[] = [];
                            const clipboardItems = event.clipboardData?.items;
                            for (let i = 0; clipboardItems && i < clipboardItems.length; i += 1) {
                                const item = clipboardItems[i];
                                if (item.type.startsWith('image/') || item.kind === 'file') {
                                    const file = item.getAsFile();
                                    if (file) pastedFiles.push(file);
                                }
                            }
                            // Clipboard reads and preventDefault must happen inside the paste
                            // event; the Rust composer classifies afterwards and the
                            // result is inserted (embed, or the default paste replayed).
                            event.preventDefault();
                            event.stopPropagation();
                            void completeClassifiedPaste(text, rawPasteText ?? null, normalizedPasteText, htmlPasteText, vsCodeEditorData, pastedFiles);
                            return true;
                        }
                    }
                    
                    // Check for files (images, etc.) - let the DOM event listener handle it
                    const items = event.clipboardData?.items;
                    if (items) {
                        for (let i = 0; i < items.length; i++) {
                            const item = items[i];
                            if (item.type.startsWith('image/') || item.kind === 'file') {
                                // Files present - let the DOM event listener handle it
                                return false;
                            }
                        }
                    }
                    
                    // Check for a standalone URL paste (single URL with optional surrounding
                    // whitespace).  When detected we immediately trigger embed conversion —
                    // no need for the user to type a trailing space.
                    // We only do this when:
                    //   1. The pasted text is (after trimming) a single URL.
                    //   2. The URL is not in the ignore list (user previously chose "paste as text").
                    //   3. The user is authenticated (unauthenticated path has no EmbedStore).
                    if (!text) return false;
                    if (prepareDefaultTextPaste(text, rawPasteText ?? null) === 'inserted') {
                        event.preventDefault();
                        return true;
                    }
                    return false;
                },
                // Handle clicks on PII highlight decorations via handleDOMEvents.
                // This fires directly from the DOM click event BEFORE ProseMirror's
                // deferred handleClick (which uses setTimeout and may run after a
                // re-render that destroyed the original <span>).
                handleDOMEvents: {
                    keydown: (_view, event) => {
                        // Skip ProseMirror's built-in Enter/Escape capture so
                        // the open viewer can receive the original event.
                        if ((event.key === 'Enter' || event.key === 'Escape') &&
                            document.querySelector('.unified-embed-fullscreen-overlay')) return true;
                        // While dictating into the editor, Enter finishes and Escape
                        // cancels the recording (handled by RecordAudio's document
                        // listener) instead of sending or inserting a paragraph.
                        if ($recordingState.showRecordAudioUI &&
                            ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Escape')) return true;
                        if ((event.key === 'Enter' || event.key === ' ') && (event.target as HTMLElement).closest('[data-testid="project-access-chip"]')) {
                            handleMessageWrapperKeyDown(event);
                            return true;
                        }
                        if (autoConvertedPasteCandidate && event.key.length === 1 && event.key.trim().length > 0) {
                            autoConvertedPasteCandidate = null;
                        }
                        noteTrustedDraftInput(event);
                        return false;
                    },
                    beforeinput: (_view, event) => { noteTrustedDraftInput(event); return false; },
                    input: (_view, event) => { noteTrustedDraftInput(event); return false; },
                    paste: (_view, event) => { noteTrustedDraftInput(event); return false; },
                    drop: (_view, event) => { noteTrustedDraftInput(event); return false; },
                    click: (view, event) => {
                        const target = event.target as HTMLElement;
                        if (target.closest('[data-mention-type="openmates"]')) {
                            event.preventDefault();
                            settingsDeepLink.set('mates');
                            panelState.openSettings();
                            return true;
                        }
                        if (target.closest('[data-testid="project-access-chip"]')) {
                            handleMessageWrapperClick(event);
                            return true;
                        }
                        const piiEl = target.classList.contains('pii-highlight')
                            ? target
                            : target.closest('.pii-highlight') as HTMLElement | null;
                        if (piiEl) {
                            const piiId = piiEl.getAttribute('data-pii-id');
                            console.info('[MessageInput] PII click detected via handleDOMEvents:', piiId, 'target:', target.tagName, target.className);
                            if (piiId) {
                                handlePIIClick(piiId, piiEl);
                                return true; // handled — stop further click processing
                            }
                        }
                        return false;
                    }
                }
            }
        });

        // Explicitly blur the editor on mount to prevent auto-focus on page load
        // This ensures the editor doesn't automatically get focus when the page loads
        editor.commands.blur();
        console.debug('[MessageInput] Blurred editor on mount to prevent auto-focus');

        initializeDraftService(editor);
        // A blank workspace already reserves its shell ID. Bind the editor
        // before typing so an immediate dismissal can drain its own save.
        if (isNewChatContext && currentChatId && !get(draftEditorUIState).currentChatId) {
            void setDraftServiceCurrentChatContext(currentChatId, null, 0);
        }
        hasContent = !isContentEmptyExceptMention(editor);
        refreshDraftPreviewState(editor);
        if (!hasSendableDraft && !isMessageFieldFocused) {
            startPlaceholderCycle();
        }

        setupEventListeners();
        // After the chat's own draft has loaded, so opening it does not clear the photo.
        if (nativeCameraAvailable()) {
            setTimeout(() => {
                restoreAppCameraPhoto().catch((error) => {
                    console.warn('[MessageInput] Kept app camera photo not restored:', error instanceof Error ? error.message : 'unknown');
                });
            }, 2000);
        }

        resizeObserver = new ResizeObserver(handleResize);
        if (scrollableContent) resizeObserver.observe(scrollableContent);

        // Setup embed group layout observers
        setupEmbedGroupResizeObserver();

        // Initial height calculation (immediate)
        updateHeight();
        
        // Aggressively prevent auto-focus during initial mount phase
        // TipTap or the browser might try to focus the editor multiple times
        const preventAutoFocus = () => {
            if (editor && !editor.isDestroyed && editor.isFocused && isInitialMount) {
                editor.commands.blur();
                console.debug('[MessageInput] Prevented auto-focus during initial mount');
            }
        };
        
        // Try to blur immediately
        preventAutoFocus();
        
        tick().then(() => {
            updateHeight(); // Update again after tick
            updateEmbedGroupLayouts(); // Initial layout check
            preventAutoFocus(); // Blur again after tick
        });
        
        // Force height update after a short delay to ensure proper rendering
        setTimeout(() => {
            updateHeight();
            preventAutoFocus(); // Blur again after short delay
        }, 100);
        
        // Mark mount as complete after a longer delay to allow all async operations to finish
        // This ensures we don't prevent legitimate user-initiated focus after page load
        mountCompleteTimeout = setTimeout(() => {
            isInitialMount = false;
            console.debug('[MessageInput] Initial mount phase complete - focus prevention disabled');
        }, 500);

        // AI Task related updates
        updateActiveAITaskStatus(); // Initial check
        chatSyncService.addEventListener('aiTaskInitiated', handleAiTaskOrChatChange);
        // A resumed turn or another device's turn is only learned from typing-started.
        chatSyncService.addEventListener('aiTypingStarted', handleAiTaskOrChatChange);
        chatSyncService.addEventListener('aiTaskEnded', handleAiTaskEnded as EventListener);
        chatSyncService.addEventListener('messageQueued', handleMessageQueued as EventListener);
        // Consider 'aiTaskCancellationAcknowledged' for more granular UI if needed

        const unsubscribeAiTyping = aiTypingStore.subscribe(value => {
            currentTypingStatus = value;
            // Once the AI is producing output for the pending new chat, Stop must only cancel
            // the AI task. Deleting the chat and restoring the draft applies solely before output.
            if (
                value.isTyping &&
                pendingNewChatDraftRestore &&
                value.chatId &&
                value.chatId === (pendingNewChatDraftRestore.chatId ?? currentChatId)
            ) {
                pendingNewChatDraftRestore = null;
            }
        });

        // Subscribe to the text store so that when the locale JSON finishes loading
        // (which is async — svelte-i18n fetches it after editor mount), we force TipTap
        // to re-evaluate its placeholder() callback with the now-resolved translation.
        // Without this, the placeholder keeps showing "[T:enter_message.placeholder.touch]"
        // for several seconds on page load because CustomPlaceholder calls get(text) at
        // TipTap init time, before the locale fetch completes.
        const unsubscribeText = text.subscribe(() => {
            refreshPlaceholderOverrideForTranslations();
            if (editor && !editor.isDestroyed) {
                editor.view.dispatch(editor.state.tr);
            }
        });

        // A landing deep link may arrive before this editor mounts. Subscribe
        // after editor creation so the pending request is consumed without a timer.
        const unsubscribeComposerFocus = composerFocusRequested.subscribe((requested) => {
            if (!requested || startNewChatOnClick) return;
            focus();
            composerFocusRequested.set(false);
        });
        const unsubscribeComposerDismiss = composerDismissRequested.subscribe((requested) => {
            if (!requested) return;
            composerDismissRequested.set(false);
            if (isFocused) dismissFocus();
        });

        // Listen for docs page deep link prefill events (/#message= handler in +page.svelte)
        function handleDocsPrefill(event: Event) {
            const { text: rawMsgText, autoSend, starter = false } = (event as CustomEvent).detail;
            const msgText = sanitizeText(rawMsgText);
            if (!editor || editor.isDestroyed || !msgText) return;
            if (starter) {
                // As plain text, so the space the person writes on from is kept. Never sent from here.
                editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: msgText }] }] });
                hasContent = true;
                starterHint = true;
                refreshDraftPreviewState(editor);
                focus();
                editor.commands.focus('end');
                return;
            }
            editor.commands.setContent(`<p>${msgText.replace(/\n/g, '<br>')}</p>`);
            hasContent = true;
            refreshDraftPreviewState(editor);
            // Expand the draft preview before focusing its otherwise hidden editor.
            focus();
            if (autoSend) {
                // Short delay to let the editor render the content
                setTimeout(() => handleSendMessage(), 100);
            }
        }
        window.addEventListener('docsMessagePrefill', handleDocsPrefill);
        appsHandoffEditorReady = true;
        const unsubscribeAppsHandoff = appsWorkspaceComposerHandoff.subscribe(() => { void applyAppsComposerHandoff(); });
        function dismissOnOutsidePointer(event: PointerEvent) {
            if (!isFocused || $recordingState.showRecordAudioUI || isMenuInteraction || isComposerInteractionFocusHeld()) return;
            const target = event.target;
            if (!(target instanceof HTMLElement) || messageInputWrapper?.contains(target)) return;
            if (target.closest('[data-preserve-composer-focus="true"]')) {
                // Suggestion rails outside the wrapper (e.g. "OpenMates can help
                // you with") must not collapse the draft when a mobile blur
                // lands between pointerdown and click.
                holdComposerFocusForInteraction();
                return;
            }
            if (target.closest('[data-composer-focus-control]')) return;
            dismissFocus();
        }
        document.addEventListener('pointerdown', dismissOnOutsidePointer, true);

        function handleCodeRunOutputFollowup(event: Event) {
            const { output } = (event as CustomEvent<{ output?: string }>).detail ?? {};
            void insertCodeRunOutputFollowup(output);
        }
        window.addEventListener('codeRunOutputFollowup', handleCodeRunOutputFollowup);

        return () => {
            cleanup();
            unsubscribeAiTyping();
            unsubscribeText();
            unsubscribeComposerFocus();
            unsubscribeComposerDismiss();
            appsHandoffEditorReady = false;
            unsubscribeAppsHandoff();
            window.removeEventListener('docsMessagePrefill', handleDocsPrefill);
            document.removeEventListener('pointerdown', dismissOnOutsidePointer, true);
            window.removeEventListener('codeRunOutputFollowup', handleCodeRunOutputFollowup);
        };
    });
 
    onDestroy(() => {
        composerDestroyed = true;
        if (livePIIDetectionTimer) clearTimeout(livePIIDetectionTimer);
        piiPreviewGeneration += 1;
        unsubscribePIISettings();
        unsubscribePIIReadiness();
        unsubscribePIIEntries();
        unsubscribePIIModelState();
        for (const cancel of pendingVoiceCallDraftWaits) cancel();
        deferredContextDraftEdit?.cancel();
        invalidateRecordingContext('component-destroy');
        if (preserveComposerFocusResetTimer) {
            clearTimeout(preserveComposerFocusResetTimer);
            preserveComposerFocusResetTimer = null;
        }
        // cleanup() is now called from the onMount return function.
        // Ensure event listeners specific to this component that were added outside onMount's return
        // (if any) are cleaned up here or in the onMount return.
        // For chatSyncService listeners, they are added in onMount and should be cleaned up in its return.
        // The unsubscribeAiTyping is also handled there.
        
        // Clean up PII detection state
        if (piiDebounceTimer) { clearTimeout(piiDebounceTimer); piiDebounceTimer = null; }
        currentPIIDecorations = [];
        lastPIIText = '';
        
        // Clean up heavy parsing debounce timer
        if (heavyParsingDebounceTimer) { clearTimeout(heavyParsingDebounceTimer); heavyParsingDebounceTimer = null; }

        if (keyboardRecordingStartCheckTimer) {
            clearTimeout(keyboardRecordingStartCheckTimer);
            keyboardRecordingStartCheckTimer = null;
        }
    });

    // --- Editor Lifecycle Handlers ---
    function handleEditorFocus({ editor }: { editor: Editor }) {
        if (startNewChatOnClick) {
            editor.commands.blur();
            dispatch('startNewChat');
            return;
        }

        // Prevent auto-focus during initial mount phase
        // Only allow focus if it's user-initiated (not during initial mount)
        if (isInitialMount) {
            console.debug('[MessageInput] Blocking auto-focus during initial mount phase');
            editor.commands.blur();
            return; // Exit early to prevent focus during mount
        }

        editorFocusGeneration += 1;
        
        // Cancel any pending blur timeout - focus was regained
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
            console.debug('[MessageInput] Cancelled pending blur timeout - focus regained');
        }
        preserveComposerFocusOnNextBlur = false;
        if (preserveComposerFocusResetTimer) {
            clearTimeout(preserveComposerFocusResetTimer);
            preserveComposerFocusResetTimer = null;
        }
        
        isMessageFieldFocused = true;
        isFocused = true; // Update bindable prop for parent components
        prepareChatForSend({ currentChatId, draftChatId: get(draftEditorUIState).currentChatId });
        chatSyncService.warmChatMetadata(currentChatId);
        if (editor.isEmpty) {
            editor.commands.setContent(getInitialContent(), { emitUpdate: false });
            editor.commands.focus('end');
        }
        
        // Re-check mention trigger when focus is regained
        // This ensures the dropdown reappears if cursor is right after '@'
        checkMentionTrigger(editor);
    }

    function handleEditorBlur({ editor }: { editor: Editor }) {
        const chatIdAtBlur = currentChatId;
        const preserveComposerFocusForThisBlur = preserveComposerFocusOnNextBlur || isComposerInteractionFocusHeld();
        preserveComposerFocusOnNextBlur = false;
        if (preserveComposerFocusResetTimer) {
            clearTimeout(preserveComposerFocusResetTimer);
            preserveComposerFocusResetTimer = null;
        }
        // Cancel any existing blur timeout before creating a new one
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        
        // Use a small delay before updating focus state to avoid false blurs
        // This prevents suggestions from disappearing when clicking on the editor
        // or when clicking on UI elements that should maintain focus
        blurTimeoutId = setTimeout(() => {
            blurTimeoutId = null; // Clear the timeout ID
            // Recording owns the compact panel while the user browses the chat.
            // Keep its width expanded without stealing DOM focus back.
            if (recordingLayoutActive || nativeAttachmentPickerOpen) return;
            if (preserveComposerFocusForThisBlur || isComposerInteractionFocusHeld()) {
                isMessageFieldFocused = true;
                isFocused = true;
                return;
            }
            // Check if editor is still actually blurred (not refocused)
            // This prevents race conditions where focus is regained quickly
            const editorDom = editor?.view.dom;
            const activeElement = document.activeElement;
            const editorDomIsFocused = !!editorDom &&
                (activeElement === editorDom || (activeElement instanceof Node && editorDom.contains(activeElement)));
            // External composer controls retain the same focus session when
            // reached by keyboard as when reached by pointerdown.
            const composerControlIsFocused = activeElement instanceof Element &&
                !!activeElement.closest('[data-composer-focus-control]');
            if (editor && !editor.isDestroyed && !editorDomIsFocused && !composerControlIsFocused &&
                !(activeElement instanceof Node && messageInputWrapper?.contains(activeElement)) && !isMenuInteraction) {
                isMessageFieldFocused = false;
                isFocused = false; // Update bindable prop for parent components
                
                // Close the mention dropdown when editor loses focus
                // It will reopen when focus is regained if cursor is after '@'
                showMentionDropdown = false;
                mentionQuery = '';

                // The delayed blur can outlive a composer context switch. Never
                // persist the old editor into a newly selected chat.
                if (currentChatId !== chatIdAtBlur) return;
                
                syncTextOnlyDomToEditorBeforeDraftSave(editor);
                // Opening the recorder blurs an empty editor before speech can
                // become draft text. Flushing that transient empty document
                // would create and then delete the originating draft shell,
                // clearing its ID while the correction is still in flight.
                if (!queuedEdit && !recordingDefersDraftSave(editor)) flushSaveDraft(editor, chatIdAtBlur);
                // Only reset to initial content if the editor is TRULY empty (no content at all)
                // Do NOT reset if it contains mentions - those are valid draft content
                // that should be preserved even though they can't be sent alone
                if (editor.isEmpty) {
                    editor.commands.setContent(getInitialContent());
                    hasContent = false;
                    refreshDraftPreviewState(editor);
                }
            } else if (isMenuInteraction) {
                // If it's a menu interaction, don't update focus state
                return;
            }
        }, 150); // Slightly longer delay to allow for quick focus regains
    }

    /**
     * Check for @ mention trigger and update the dropdown state.
     * Shows the mention dropdown when user types @ at start of word.
     */
    function checkMentionTrigger(editor: Editor) {
        const { from } = editor.state.selection;

        // Performance: Short-circuit when we know the dropdown isn't showing and
        // the user hasn't typed '@'. The full textBetween + extractMentionQuery
        // path is only needed when an '@' character is nearby or the dropdown is
        // already visible (user may be backspacing out of a mention).
        if (!showMentionDropdown) {
            // Quick check: look at a small window around the cursor for '@'
            const quickText = editor.state.doc.textBetween(
                Math.max(0, from - 50), from, '\n'
            );
            if (!quickText.includes('@')) {
                return;
            }
        }

        // Get text from document start to cursor position using ProseMirror's textBetween
        // This properly handles the document structure and gives us the actual character position
        const textBeforeCursor = editor.state.doc.textBetween(0, from, '\n');

        // Extract the query after @ if we're in mention mode
        // Pass full length as cursor position since we only have text up to cursor
        const query = extractMentionQuery(textBeforeCursor, textBeforeCursor.length);

        if (query !== null) {
            // We're in mention mode - show dropdown
            mentionQuery = query;

            // Calculate dropdown position based on cursor/caret
            // The dropdown is OUTSIDE .message-field but INSIDE .message-input-wrapper
            // Position it at the top of the wrapper (above the entire message field)
            // The dropdown is horizontally centered via CSS transform
            if (messageInputWrapper) {
                const wrapperRect = messageInputWrapper.getBoundingClientRect();
                // Position dropdown at the top of the wrapper + small gap
                // Since we use bottom positioning and the dropdown is in the wrapper,
                // bottom: wrapperHeight + gap positions it above the wrapper
                mentionDropdownY = wrapperRect.height + 8;
            }

            showMentionDropdown = true;
        } else {
            // Not in mention mode - hide dropdown
            showMentionDropdown = false;
            mentionQuery = '';
        }
    }

    function isProjectMentionType(type: string): type is ProjectMentionResult['type'] {
        return type === 'project' || type === 'project_folder' || type === 'project_file';
    }

    /**
     * Handle selection of a mention result from the dropdown.
     * Replaces the @query with a styled mention node (for models) or mention syntax (for others).
     */
    function handleMentionSelectCallback(result: AnyMentionResult) {
        if (!editor) return;

        const { from } = editor.state.selection;

        // Calculate the range to replace (from @ to cursor)
        // IMPORTANT: textBetween gives us a string, but deleteRange expects document positions.
        // We need to get text ONLY up to cursor position, then find @ in that substring.
        // The string length will match the character offset from start of content.
        const textBeforeCursor = editor.state.doc.textBetween(0, from, '\n');
        const atIndexInText = textBeforeCursor.lastIndexOf('@');

        console.info('[MentionSelect] DEBUG: Starting mention selection', {
            resultType: result.type,
            resultId: result.id,
            from,
            textBeforeCursor,
            atIndexInText
        });

        if (atIndexInText === -1) {
            console.warn('[MentionSelect] DEBUG: @ not found in text before cursor!');
            return;
        }

        // Calculate the actual document position of the @ character
        // The cursor is at 'from', and we typed (textBeforeCursor.length - atIndexInText) chars including @
        // So @ is at: from - (textBeforeCursor.length - atIndexInText)
        const charsAfterAt = textBeforeCursor.length - atIndexInText;
        const atDocPosition = from - charsAfterAt;

        console.info('[MentionSelect] DEBUG: Calculated positions', {
            charsAfterAt,
            atDocPosition,
            deleteRange: { from: atDocPosition, to: from }
        });

        // Insert the appropriate content based on result type
        // CRITICAL: Combine deleteRange and insert into a SINGLE chain to preserve cursor position
        if (result.type === 'wikipedia_source') {
            const wikipediaSearchSyntax = '@wiki:';
            const wikipediaSearchEndPosition = atDocPosition + wikipediaSearchSyntax.length;
            editor
                .chain()
                .deleteRange({ from: atDocPosition, to: from })
                .insertContent(wikipediaSearchSyntax)
                .run();
            requestAnimationFrame(() => {
                if (!editor || editor.isDestroyed) return;
                editor.view.focus();
                editor.view.dispatch(
                    editor.state.tr
                        .setSelection(TextSelection.create(editor.state.doc, wikipediaSearchEndPosition))
                        .scrollIntoView()
                );
                mentionQuery = 'wiki:';
                showMentionDropdown = true;
            });
            return;
        }

        if (result.type === 'wikipedia') {
            let wikipediaReferenceCount = 0;
            editor.state.doc.descendants((node) => {
                if (node.type.name === 'genericMention' && node.attrs.mentionType === 'wikipedia') {
                    wikipediaReferenceCount += 1;
                }
            });
            if (wikipediaReferenceCount >= 3) {
                notificationStore.error($text('enter_message.mention_dropdown.wikipedia_limit'));
                return;
            }
        }

        if (result.type === 'model_alias' || result.type === 'model') {
            editor
                .chain()
                .focus()
                .deleteRange({ from: atDocPosition, to: from })
                .run();
            const selection = resolveModelMentionSelection(result);
            if (selection) void persistModelSelection(selection);
            else {
                modelSelection = 'auto';
                notificationStore.error($text('enter_message.model_selector.unavailable_reset'));
            }
        } else if (result.type === 'mate') {
            // Use the mate node which shows @Name with gradient color
            // Shows @Sophia but serializes to @mate:id
            const mateResult = result as MateMentionResult;
            editor
                .chain()
                .focus()
                .deleteRange({ from: atDocPosition, to: from })
                .setMate({
                    name: mateResult.id, // mate id like "software_development"
                    displayName: mateResult.mentionDisplayName, // e.g., "Sophia"
                    id: crypto.randomUUID(),
                    colorStart: mateResult.colorStart,
                    colorEnd: mateResult.colorEnd
                })
                .insertContent(' ')
                .run();
        } else {
            // Use generic mention node for skills, focus modes, settings/memories, projects, and Wikipedia.
            // Shows @Code-Get-Docs, @Web-Research, @Code-Projects but serializes to backend syntax
            // Extract color gradient for the app-specific styling
            const genericResult = result as import('./services/mentionSearchService').SkillMentionResult | import('./services/mentionSearchService').FocusModeMentionResult | import('./services/mentionSearchService').SettingsMemoryMentionResult | import('./services/mentionSearchService').SettingsMemoryEntryMentionResult | import('./services/mentionSearchService').WikipediaMentionResult | ProjectMentionResult;
            const projectResult = isProjectMentionType(result.type) ? result as ProjectMentionResult : null;
            editor
                .chain()
                .focus()
                .deleteRange({ from: atDocPosition, to: from })
                .setGenericMention({
                    mentionType: result.type as GenericMentionType,
                    displayName: result.mentionDisplayName,
                    mentionSyntax: result.mentionSyntax,
                    mentionId: crypto.randomUUID(),
                    projectId: projectResult?.projectId,
                    projectSourceId: projectResult?.projectSourceId,
                    projectPath: projectResult?.projectPath,
                    projectAccessMode: projectResult?.projectAccessMode,
                    colorStart: 'colorStart' in genericResult ? genericResult.colorStart : undefined,
                    colorEnd: 'colorEnd' in genericResult ? genericResult.colorEnd : undefined
                })
                .insertContent(' ')
                .run();
        }

        // Close dropdown
        showMentionDropdown = false;
        mentionQuery = '';
    }

    /**
     * Handle closing the mention dropdown.
     */
    function handleMentionClose() {
        showMentionDropdown = false;
        mentionQuery = '';
    }
    
    // =============================================================================
    // PII Detection and Highlighting
    // =============================================================================
    
    /**
     * Hybrid PII detection trigger: runs detection at natural word/token boundaries
     * (delimiter characters) instead of on every keystroke. This avoids running 16+
     * regex patterns per character while still catching PII at the exact moment it
     * becomes complete (e.g. after the space following an email address).
     *
     * Three trigger modes:
     * 1. **Delimiter**: Immediate detection when user types a delimiter char (space,
     *    comma, dot, newline, slash, etc.) — these mark the end of a token/word.
     * 2. **Paste**: Immediate detection after paste events (content arrives complete).
     * 3. **Debounce fallback**: If no delimiter is typed for PII_DEBOUNCE_MS, run
     *    detection anyway as a safety net (e.g. slow typing then clicking Send).
     *
     * For immediate needs (e.g. exclusion changes), use runPIIDetectionImmediate().
     */
    function runPIIDetection(editor: Editor, forcedByPaste = false, currentText?: string) {
        if (!editor || editor.isDestroyed) return;
        
        const text = currentText ?? editor.getText();
        
        // Skip if text hasn't changed and matching decorations are already present.
        // Context resets can clear decorations while keeping lastPIIText unchanged;
        // in that state we must re-run detection so highlights become visible again.
        if (text === lastPIIText && lastPIISettingsVersion === piiSettingsVersion && currentPIIDecorations.length > 0) return;
        
        // If text was cleared, update immediately (no need to debounce cleanup)
        if (!text || text.trim().length === 0) {
            piiPreviewGeneration += 1;
            if (piiDebounceTimer) { clearTimeout(piiDebounceTimer); piiDebounceTimer = null; }
            lastPIIText = text;
            detectedPII = [];
            currentPIIDecorations = [];
            return;
        }
        
        // Performance optimization: Only run PII detection immediately on paste.
        // On delimiter keystrokes (space, comma, etc.), heavy parsing already runs
        // immediately — stacking PII detection on top causes input lag. The debounce
        // timer still fires after PII_DEBOUNCE_MS as a safety net.
        if (forcedByPaste) {
            // Paste: content arrives complete, detect immediately
            if (piiDebounceTimer) { clearTimeout(piiDebounceTimer); piiDebounceTimer = null; }
            runPIIDetectionImmediate(editor);
        } else {
            // Regular typing and delimiters: debounce to avoid stacking with heavy parsing.
            // PII_DEBOUNCE_MS (800ms) ensures detection runs shortly after the user pauses.
            if (piiDebounceTimer) { clearTimeout(piiDebounceTimer); }
            piiDebounceTimer = setTimeout(() => {
                piiDebounceTimer = null;
                runPIIDetectionImmediate(editor);
            }, PII_DEBOUNCE_MS);
        }
    }
    
    /**
     * Run PII detection immediately (no debounce).
     * Used when the debounce timer fires and when the user interacts with PII
     * UI (exclusions, undo-all).
     * 
     * After building PII decorations, calls rebuildDecorationSet() to merge
     * them into the visible decoration set alongside any unclosed-block
     * decorations that applyHighlightingColors previously created.
     * 
     * Optimization: skips re-detection if text hasn't changed since last run.
     */
    function runPIIDetectionImmediate(editor: Editor): Promise<void> {
        const run = runPIIDetectionImmediateInner(editor);
        piiPreviewInFlight = run;
        void run.finally(() => { if (piiPreviewInFlight === run) piiPreviewInFlight = null; });
        return run;
    }

    /** Detection options for the composer text under the current privacy settings. */
    function buildPIIDetectionOptions(): PIIDetectionOptions {
        const piiSettings: PIIDetectionSettings = cachedPIISettings ?? get(personalDataStore.settings);
        const disabledCategories = disabledPIICategories(piiSettings.categories);
        const enabledEntries: PersonalDataEntry[] = cachedPIIEnabledEntries ?? get(personalDataStore.enabledEntries);
        const personalDataEntries: PersonalDataForDetection[] = enabledEntries.map((entry) => {
            const result: PersonalDataForDetection = {
                id: entry.id,
                textToHide: entry.textToHide,
                replaceWith: entry.replaceWith,
                type: entry.type === 'address' ? 'ADDRESS' : undefined,
            };
            if (entry.type === 'address' && entry.addressLines) {
                const additionalTexts: string[] = [];
                if (entry.addressLines.street) additionalTexts.push(entry.addressLines.street);
                if (entry.addressLines.city) additionalTexts.push(entry.addressLines.city);
                result.additionalTexts = additionalTexts;
            }
            return result;
        });
        return { excludedIds: new Set(piiExclusions), disabledCategories, neverFlag: activeNeverFlagWords(piiSettings.neverFlag), personalDataEntries };
    }

    /**
     * Final check at send: nothing is replaced unseen. Waits for the running preview
     * scan, scans the text again for sending and, when it finds a match that is not
     * highlighted right now, shows it as a new highlight and returns true so the
     * caller keeps the draft unsent. A second send then proceeds.
     */
    /** Content-free description of where two texts first differ (for diagnosis only). */
    function describeTextChange(before: string, after: string): string {
        let index = 0;
        while (index < before.length && index < after.length && before[index] === after[index]) index++;
        const kind = (value: string | undefined) => value === undefined ? 'end' : /[\p{L}\p{N}]/u.test(value) ? 'alnum' : `U+${value.codePointAt(0)!.toString(16)}`;
        return `${before.length}->${after.length} at ${index}: ${kind(before[index])}->${kind(after[index])}`;
    }

    async function blockSendForUnseenPII(editor: Editor): Promise<boolean> {
        if (!get(personalDataStore.settings).masterEnabled) return false;
        // What the user could see when pressing Send. A scan still running at that moment may add
        // highlights while we wait, but those were not seen before the click, so they still block.
        const shown = [...detectedPII];
        let scanText = piiScanText(editor);
        // Wait for the running scan (spec: wait, never send past it), then scan exactly the text
        // the send will use. The text can change meanwhile (typing, or a draft restore rewriting
        // it): then check the current text again. The send replaces what this scan finds, so the
        // send never decides on a text this check did not see; if the text will not settle, the
        // draft stays with a notice (never silently, never replaced unseen).
        let sendFound: Awaited<ReturnType<typeof scanComposerTextForSend>> = null;
        let atSend: PIIMatch[] = [];
        for (let attempt = 0; ; attempt++) {
            if (piiPreviewInFlight) await piiPreviewInFlight.catch(() => undefined);
            if (editor.isDestroyed) return false;
            const beforeScan = piiScanText(editor);
            if (beforeScan !== scanText) {
                console.info('[webPII] Send check: text changed while waiting', describeTextChange(scanText, beforeScan));
                scanText = beforeScan;
            }
            if (!scanText.trim()) return false;
            // A typing-time scan still waiting to start would replace the check's scan as the one the
            // send reuses and make the send scan the same text again: the check's scan covers it.
            if (prewarmScanTimer) { clearTimeout(prewarmScanTimer); prewarmScanTimer = null; }
            // The exact send-time scan, reused by the send itself: what it finds is what the send
            // replaces, so it alone decides. Only when it does not run (guest, model off, long text)
            // does the composer scan the text itself; never both, each is a full model pass.
            sendFound = await scanComposerTextForSend(editor.getJSON(), new Set(piiExclusions), modelSelection);
            atSend = sendFound === null ? await detectPIIForWeb(scanText, buildPIIDetectionOptions(), createWebPIIScanContext()) : [];
            if (editor.isDestroyed) return false;
            const afterScan = piiScanText(editor);
            if (afterScan === scanText) break;
            console.info('[webPII] Send check: text changed during the send scan', describeTextChange(scanText, afterScan));
            scanText = afterScan;
            if (attempt >= 2) {
                notificationStore.error($text('common.try_again'));
                return true;
            }
        }
        const shownIds = new Set(shown.map((match) => match.id));
        const shownTexts = new Set(shown.map((match) => match.match));
        const norm = (value: string) => value.trim().toLowerCase();
        // Everything the user has seen (highlighted) or deliberately kept counts as seen, by id,
        // by normalised text, or by overlapping span (a model span may be longer or shorter).
        const seenRanges = [...shown, ...piiKeptMatches];
        const seenTexts = new Set(seenRanges.map((match) => norm(match.match)));
        const overlapsSeen = (start: number, end: number) => seenRanges.some((seen) => start < seen.endIndex && seen.startIndex < end);
        const isUnseen = (match: PIIMatch) => !shownIds.has(match.id) && !shownTexts.has(match.match) && !piiExclusions.has(match.id)
            && !seenTexts.has(norm(match.match)) && !overlapsSeen(match.startIndex, match.endIndex);
        const unseen = atSend.filter(isUnseen);
        const located = new Set([...shownTexts, ...unseen.map((match) => match.match)]);
        // A value only the send scan found still blocks: locate it in the composer text to highlight it.
        for (const found of sendFound ?? []) {
            if (located.has(found.original) || seenTexts.has(norm(found.original))) continue;
            const start = scanText.indexOf(found.original);
            if (start < 0 || overlapsSeen(start, start + found.original.length)) continue;
            unseen.push({ type: found.type, match: found.original, startIndex: start, endIndex: start + found.original.length,
                // The send scan's own id: "Keep this" / "Keep all" on this highlight must match what the send excludes.
                placeholder: `[${found.type}]`, id: found.id } as PIIMatch);
            located.add(found.original);
        }
        console.info('[webPII] Send check: shown', shown.length, 'send scan', sendFound?.length ?? 'none', 'unseen', unseen.length);
        if (unseen.length === 0) return false;
        piiPreviewGeneration += 1;
        // Keep what the preview shows now; an unseen value it already highlighted while we waited
        // is marked new instead of being added twice.
        const current = detectedPII;
        const newIds = new Set<string>();
        const added: PIIMatch[] = [];
        for (const match of unseen) {
            const same = current.find((other) => other.id === match.id
                || (match.startIndex < other.endIndex && other.startIndex < match.endIndex));
            if (same) newIds.add(same.id);
            else { added.push(match); newIds.add(match.id); }
        }
        detectedPII = [...current, ...added].sort((a, b) => a.startIndex - b.startIndex);
        newPIIIds = newIds;
        // This text was just scanned in full: a pending typing-time rescan of the same text would
        // only clear the "Not sent yet" marks, so cancel it and record the text as scanned.
        if (piiDebounceTimer) { clearTimeout(piiDebounceTimer); piiDebounceTimer = null; }
        lastPIIText = editor.getText();
        lastPIISettingsVersion = piiSettingsVersion;
        buildPIIDecorations(editor, detectedPII);
        rebuildDecorationSet(editor);
        // Diagnostic without content: the held send's highlights must stay visible.
        setTimeout(() => {
            if (!editor.isDestroyed) console.info('[webPII] Send held; highlights visible:', editor.view.dom.querySelectorAll('[data-testid="pii-highlight"]').length, 'new:', newPIIIds.size);
        }, 500);
        return true;
    }

    async function runPIIDetectionImmediateInner(editor: Editor) {
        if (!editor || editor.isDestroyed) return;
        
        const text = editor.getText();
        
        // Skip if text hasn't changed and matching decorations are already present.
        // If decorations were cleared by a chat/draft context reset, re-run detection.
        if (text === lastPIIText && lastPIISettingsVersion === piiSettingsVersion && currentPIIDecorations.length > 0) return;
        const generation = ++piiPreviewGeneration;
        lastPIIText = text;
        lastPIISettingsVersion = piiSettingsVersion;
        newPIIIds = new Set();
        
        if (!text || text.trim().length === 0) {
            detectedPII = [];
            currentPIIDecorations = [];
            return;
        }
        
        // Performance: Read from cached store values (updated via subscription)
        // instead of calling get() on every detection run.
        const piiSettings: PIIDetectionSettings = cachedPIISettings ?? get(personalDataStore.settings);
        
        // If master toggle is off, skip all PII detection
        if (!piiSettings.masterEnabled) {
            detectedPII = [];
            currentPIIDecorations = [];
            return;
        }
        
        const detectionOptions: PIIDetectionOptions = buildPIIDetectionOptions();
        
        const document = editor.state.doc;
        const chatId = currentChatId;
        const userId = get(userProfile).user_id;
        const authenticated = get(authStore).isAuthenticated;
        const team = getActiveTeamContextSnapshot();
        const settingsVersion = piiSettingsVersion;
        const stillCurrent = () => !composerDestroyed && !editor.isDestroyed
            && generation === piiPreviewGeneration && editor.state.doc === document
            && editor.getText() === text && currentChatId === chatId
            && get(userProfile).user_id === userId
            && get(authStore).isAuthenticated === authenticated
            && isActiveTeamContext(team.teamId, team.epoch)
            && settingsVersion === piiSettingsVersion;
        const publish = (matches: PIIMatch[]) => {
            if (!stillCurrent()) return;
            detectedPII = matches;
            if (matches.length > 0) buildPIIDecorations(editor, matches);
            else currentPIIDecorations = [];
            rebuildDecorationSet(editor);
        };

        // Mention chips are app-provided references sent as ids, so the preview
        // scans only what the user typed; offsets stay aligned with doc positions.
        const scanText = piiScanText(editor);

        // Keep known secrets responsive while the on-device model starts.
        // Full basic protection stays immediate during download and on failure.
        // The same hybrid adapter reserves exclusions before adding model spans.
        const previousMatches = detectedPII;
        const withModelCarryOver = (basic: PIIMatch[]) => carryOverModelMatches(
            previousMatches, scanText, basic, detectionOptions.excludedIds ?? new Set());
        publish(isWebPIIModelEnabled()
            ? withModelCarryOver(mergeWebPIIMatches(scanText, [], detectionOptions))
            : detectPII(scanText, detectionOptions));
        try {
            const previewContext: WebPIIScanContext = { purpose: 'preview' };
            const previewMatches = await detectPIIForWeb(scanText, detectionOptions, previewContext);
            publish(previewContext.budgetExceeded ? withModelCarryOver(previewMatches) : previewMatches);
            if (previewContext.budgetExceeded && stillCurrent()) {
                // The bounded preview ran out of time. The send waits for the
                // model and replaces its spans, so finish the check in the
                // background and show those spans once they are known.
                publish(await detectPIIForWeb(scanText, detectionOptions, { purpose: 'document' }));
            }
        } catch (error) {
            // Final send independently verifies this snapshot and blocks on model
            // failure. A preview must never log the SDK exception or private text:
            // only the error kind, so a stopped preview is visible in logs.
            console.info('[webPII] Preview scan stopped:', (error as Error)?.name ?? 'unknown', stillCurrent());
            if (stillCurrent()) {
                lastPIIText = '';
                // A reset (settings, account or retry) dropped this scan. Other store
                // subscribers may still be resetting in this tick, so scan the
                // unchanged draft again once they have settled.
                if (error instanceof WebPIIResetError) setTimeout(() => {
                    if (stillCurrent() && lastPIIText === '') void runPIIDetectionImmediate(editor);
                }, 0);
            }
        }
    }

    function retryPIIModel() {
        resetWebPIIDetector();
        lastPIIText = '';
        if (editor && !editor.isDestroyed) void runPIIDetectionImmediate(editor);
        else void preloadWebPIIDetector().catch(() => {});
    }

    async function executePendingSendWithPrivacyRetry(context: PendingSendContext, retry = false) {
        const { dispatchPendingSendWithPrivacyRetry } = await import('./handlers/sendHandlers');
        await dispatchPendingSendWithPrivacyRetry(context, { retryPrivacy: retry });
    }
    
    /**
     * Build PII Decoration objects and store them in currentPIIDecorations.
     * These are merged into the main decoration set by applyHighlightingColors
     * or directly when no unclosed blocks exist.
     */
    function buildPIIDecorations(editor: Editor, matches: PIIMatch[]) {
        const { doc } = editor.state;
        
        try {
            currentPIIDecorations = matches.map(match => {
                // TipTap positions are 1-indexed, text positions are 0-indexed
                const from = Math.max(1, Math.min(match.startIndex + 1, doc.content.size));
                const to = Math.max(1, Math.min(match.endIndex + 1, doc.content.size));
                
                // All PII types use the same orange/amber bold text style (matches ReadOnlyMessage .pii-revealed).
                // The data-pii-type attribute is kept for tooltip display and click handling.
                return Decoration.inline(from, to, {
                    class: newPIIIds.has(match.id) ? 'pii-highlight new' : 'pii-highlight',
                    // data-testid is required for Playwright selection in
                    // pii-detection-flow.spec.ts — the project rule forbids
                    // class-based selectors in tests. See commit 1af045f61.
                    'data-testid': 'pii-highlight',
                    'data-pii-id': match.id,
                    'data-pii-type': match.type,
                    ...(newPIIIds.has(match.id) ? { 'data-pii-new': 'true' } : {}),
                    title: `Tap to choose (${match.type.toLowerCase().replace(/_/g, ' ')})`
                });
            });
        } catch (error) {
            console.error('[MessageInput] Error building PII decorations:', error);
            currentPIIDecorations = [];
        }
    }
    
    // PII highlight/banner and suggestion-rail taps must not collapse the draft.
    const composerInteractionFocusHold = createComposerInteractionFocusHold();
    const isComposerInteractionFocusHeld = () => composerInteractionFocusHold.isHeld();
    function holdComposerFocusForInteraction() {
        composerInteractionFocusHold.start();
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        isMessageFieldFocused = true;
        isFocused = true;
    }
    function handleMessageWrapperPointerDown(event: PointerEvent) {
        const target = event.target;
        if (target instanceof Element && target.closest('.pii-highlight, [data-testid="pii-warning-banner"]')) {
            holdComposerFocusForInteraction();
        }
    }

    /**
     * Handle click on a PII decoration to exclude it from replacement.
     * Called when user clicks on highlighted sensitive data.
     */
    function handlePIIClick(matchId: string, element: HTMLElement) {
        holdComposerFocusForInteraction();
        const rect = element.getBoundingClientRect();
        piiMenu = {
            matchId,
            text: element.textContent ?? '',
            anchor: { left: rect.left, top: rect.top, width: rect.width },
        };
    }

    /** "Keep this": send the original for this one match in this message only. */
    function excludePIIMatch(matchId: string) {
        holdComposerFocusForInteraction();
        // Add to exclusions set
        piiExclusions = new Set([...piiExclusions, matchId]);
        const keptMatch = detectedPII.find((match) => match.id === matchId);
        if (keptMatch) piiKeptMatches = [...piiKeptMatches, keptMatch];
        // Invalidate last text cache so detection re-runs immediately
        lastPIIText = '';
        
        // Re-run detection immediately (no debounce) and rebuild decorations
        if (editor && !editor.isDestroyed) {
            runPIIDetectionImmediate(editor);
            // Rebuild the full decoration set with updated PII decorations
            rebuildDecorationSet(editor);
        }
        
        console.debug('[MessageInput] PII exclusion added');
    }

    function handlePIIMenuKeep() {
        const menu = piiMenu;
        piiMenu = null;
        if (menu) excludePIIMatch(menu.matchId);
    }

    /** "Never flag this word": remembered on this device, and kept in this message now. */
    function handlePIIMenuNeverFlag() {
        const menu = piiMenu;
        piiMenu = null;
        if (!menu) return;
        // The tracked store action, so a send right after this waits for the save to land.
        personalDataStore.addNeverFlagWord(menu.text.trim()).catch(() => notificationStore.error($text('common.try_again')));
        excludePIIMatch(menu.matchId);
    }
    
    /**
     * Handle "Undo All" from the PII warning banner.
     * Excludes all detected PII so nothing gets replaced on send.
     */
    function handlePIIUndoAll() {
        holdComposerFocusForInteraction();
        piiPreviewGeneration += 1;
        // Mark all current detections as excluded
        const newExclusions = new Set(piiExclusions);
        for (const match of detectedPII) {
            newExclusions.add(match.id);
        }
        piiExclusions = newExclusions;
        // Kept values count as seen at the next send check, as with "Keep this", so they are not held again.
        piiKeptMatches = [...piiKeptMatches, ...detectedPII];
        newPIIIds = new Set();
        piiMenu = null;
        
        // Clear detected PII and decorations
        detectedPII = [];
        currentPIIDecorations = [];
        lastPIIText = '';
        
        // Rebuild decoration set without PII decorations
        if (editor && !editor.isDestroyed) {
            rebuildDecorationSet(editor);
        }
        
        console.debug('[MessageInput] All PII exclusions applied, user chose to keep original text');
    }
    
    /**
     * Rebuild the currentDecorationSet from scratch using the current PII decorations.
     * Called after PII exclusions change to immediately update the view.
     */
    function rebuildDecorationSet(editor: Editor) {
        const { state, view } = editor;
        if (currentPIIDecorations.length > 0) {
            // Re-run the unified parser to get unclosed-block decorations, then merge
            // For simplicity, just rebuild with PII only - the next editor update
            // will call handleUnifiedParsing which merges both
            currentDecorationSet = DecorationSet.create(state.doc, currentPIIDecorations);
        } else {
            currentDecorationSet = DecorationSet.empty;
        }
        if (!decorationPropsSet) {
            view.setProps({
                decorations: () => currentDecorationSet ?? DecorationSet.empty,
            });
            decorationPropsSet = true;
        }
        view.dispatch(state.tr);
    }

    function scheduleEditorDomInputSync(event?: Event) {
        if ((event as InputEvent | undefined)?.isComposing) return;
        if (editorDomInputSyncTimer) clearTimeout(editorDomInputSyncTimer);
        editorDomInputSyncTimer = setTimeout(() => {
            editorDomInputSyncTimer = null;
            if (!editor || editor.isDestroyed) return;

            const repairedDomDrift = syncTextOnlyDomToEditorBeforeDraftSave(editor);
            if (repairedDomDrift) {
                hasContent = editorHasSendableText(editor);
                if (!queuedEdit && !recordingDefersDraftSave(editor)) {
                    triggerSaveDraft(currentChatId, editor);
                }
            }
        }, 0);
    }

    function noteDirectEditorInput(event: InputEvent) {
        if (!event.isTrusted || !currentChatId || !editor || editor.isDestroyed ||
            !editor.view.dom.contains(event.target as Node)) return;
        lastDirectEditOwner = {
            editor,
            chatId: currentChatId,
            userId: $userProfile.user_id ?? null,
            teamId: get(activeTeamId),
        };
    }

    function noteTrustedDraftInput(event: Event) {
        if (!event.isTrusted || !currentChatId || !editor || editor.isDestroyed ||
            !editor.view.dom.contains(event.target as Node)) return;
        const input = { editor, chatId: currentChatId, userId: $userProfile.user_id ?? null,
            team: getActiveTeamContextSnapshot() };
        trustedDraftInput = input;
        // Native input can pass through microtask checkpoints before its edit.
        // Expire at the end of this event task, after ProseMirror processes it.
        setTimeout(() => { if (trustedDraftInput === input) trustedDraftInput = null; }, 0);
    }

    function deferUserDraftEditDuringRestore(changedEditor: Editor) {
        const input = trustedDraftInput;
        if (!input || input.editor !== changedEditor || queuedEdit || sendClickInProgress ||
            (recordingContext?.editor === changedEditor && changedEditor.isEmpty) ||
            !get(draftEditorUIState).isSwitchingContext) return;
        const editedDocument = changedEditor.state.doc;
        const stillOwned = () => editor === changedEditor && !changedEditor.isDestroyed && !composerDestroyed &&
            currentChatId === input.chatId && get(draftEditorUIState).currentChatId === input.chatId &&
            ($userProfile.user_id ?? null) === input.userId && isActiveTeamContext(input.team.teamId, input.team.epoch) &&
            !queuedEdit && !sendClickInProgress;
        if (!stillOwned()) return;
        deferredContextDraftEdit?.cancel();
        let unsubscribe = () => {};
        const pending = { cancel: () => {
            unsubscribe();
            if (deferredContextDraftEdit === pending) deferredContextDraftEdit = null;
        } };
        deferredContextDraftEdit = pending;
        unsubscribe = draftEditorUIState.subscribe(state => {
            if (stillOwned() && state.isSwitchingContext) return;
            queueMicrotask(() => {
                if (deferredContextDraftEdit !== pending) return;
                pending.cancel();
                // Programmatic restores and navigation must not replay a transient clear.
                if (stillOwned() && !get(draftEditorUIState).isSwitchingContext &&
                    changedEditor.state.doc.eq(editedDocument)) triggerSaveDraft(input.chatId, changedEditor);
            });
        });
        draftEditorUIState.update(state => state.currentChatId === input.chatId
            ? { ...state, hasUnsavedChanges: true } : state);
    }

    export function hasLiveUserEditForChat(chatId: string): boolean {
        return !!editor && !editor.isDestroyed && editor.view.dom.isConnected &&
            currentChatId === chatId && editor.getText().trim().length > 0 &&
            lastDirectEditOwner?.editor === editor && lastDirectEditOwner.chatId === chatId &&
            lastDirectEditOwner.userId === ($userProfile.user_id ?? null) &&
            lastDirectEditOwner.teamId === get(activeTeamId);
    }

    // Ready the privacy receipt and local PII scan before Send (decisions live in Rust).
    let prewarmScanTimer: ReturnType<typeof setTimeout> | null = null;
    function prewarmSendPrivacy(editor: Editor, hasText: boolean) {
        composerTextPresence(hasText);
        composerProjectFocusTyping(projectFocusChatForSendPreparation({
            chatId: currentChatId, focusId: activeFocusId, projectName: activeProjectFocusName,
            deactivating: focusPillDeactivating,
        }), hasText);
        if (prewarmScanTimer) clearTimeout(prewarmScanTimer);
        prewarmScanTimer = hasText ? setTimeout(() => {
            prewarmScanTimer = null;
            // figma-visual-proof: not-required (scan timing only, nothing visible changes)
            prewarmEnhancedPrivacyScan(editor.getJSON(), new Set(piiExclusions), modelSelection);
        }, 200) : null;
    }

    function handleEditorUpdate({ editor, transaction }: { editor: Editor; transaction: Transaction }) {
        if (transaction.docChanged) deferUserDraftEditDuringRestore(editor);
        // --- Text-change guard ---
        // On iOS Firefox, double-tap to select text fires spurious `input` events
        // that ProseMirror treats as content changes, triggering onUpdate even though
        // only the selection changed. The heavy operations below (markdown serialization,
        // unified parsing, PII detection) plus the empty transaction dispatches they
        // perform would create an infinite feedback loop crashing performance.
        // Guard: compare current plain text to last processed text and bail early
        // for selection-only changes. checkMentionTrigger still runs because it
        // depends on cursor position, not content.
        const currentText = editor.getText();
        const textActuallyChanged = currentText !== lastEditorUpdateText;
        // Typing only hides the ghost (hasSendableDraft); it is not dismissed, so it returns when the field is empty again.
        if (textActuallyChanged) prewarmSendPrivacy(editor, currentText.trim().length > 0);

        updateAutoConvertedPasteCandidateVisibility(editor);
        
        if (
            textActuallyChanged &&
            autoConvertedPasteCandidate &&
            autoConvertedPasteCandidate.dismissOnTextEdit &&
            (
                autoConvertedPasteCandidate.dismissBaselineText === null ||
                currentText !== autoConvertedPasteCandidate.dismissBaselineText
            )
        ) {
            autoConvertedPasteCandidate = null;
        }

        if (textActuallyChanged) {
            lastEditorUpdateText = currentText;
        }
        
        // Skip all heavy processing if only the selection changed (no content change).
        // This prevents the infinite loop on iOS Firefox where empty transaction
        // dispatches cause further spurious input events.
        if (!textActuallyChanged) {
            // Embed attributes can change without changing plain text. Refresh their
            // preview state, but avoid a document scan for selection-only updates.
            if (transaction.docChanged) {
                refreshDraftPreviewState(editor);
                updateOriginalMarkdown(editor);
                if (!queuedEdit && !recordingDefersDraftSave(editor)) {
                    triggerSaveDraft(currentChatId, editor);
                }
            }
            // Still check mention trigger (depends on cursor position, not content)
            checkMentionTrigger(editor);
            return;
        }

        const newHasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
        if (hasContent !== newHasContent) {
            hasContent = newHasContent;
            if (!newHasContent) {
                console.debug("[MessageInput] Content cleared, triggering draft deletion.");
                // Clear PII detections and exclusions when content is cleared
                detectedPII = [];
                piiExclusions = new Set(); piiKeptMatches = [];
                currentPIIDecorations = [];
                lastPIIText = '';
                // Clear the URL ignore list — field is empty so start fresh
                ignoredEmbedUrls = new Set();
                autoConvertedPasteCandidate = null;
            }
        }
        
        // Always trigger save/delete operation - the draft service handles both scenarios.
        // Dictation's own writes (streaming, correction, cancel cleanup) persist
        // explicitly once the recording settles instead.
        if (!queuedEdit && !recordingDefersDraftSave(editor) && !transaction.getMeta(LIVE_TRANSCRIPT_META)) {
            triggerSaveDraft(currentChatId, editor);
        }

        // Performance: Stagger PII detection and heavy parsing on delimiter keystrokes.
        // Both are expensive — running them simultaneously on every space/comma causes
        // noticeable input lag. Strategy:
        //   - Heavy parsing runs in the next task on delimiters (needed for URL detection/embeds)
        //   - PII detection runs immediately ONLY on paste (content arrives complete)
        //   - On delimiters, PII detection stays on its 800ms debounce timer
        // This halves synchronous work on delimiter keystrokes while keeping paste instant.
        const wasPaste = piiPasteDetectionPending;
        piiPasteDetectionPending = false;
        const recoveryText = wasPaste ? pendingDefaultPasteTextForRecovery : null;
        const existingPasteRecoveryEmbedIds = recoveryText ? collectDefaultPasteRecoveryEmbedIds(editor) : null;
        if (wasPaste) {
            pendingDefaultPasteTextForRecovery = null;
        }
        
        // Heavy parsing (markdown serialization + unified parser + decorations):
        // Runs in the next task on delimiter characters and immediately on paste, with
        // a 400ms fallback for regular characters. It must run before PII detection on paste so
        // any content modifications (URL → embed conversion) complete first.
        scheduleHeavyParsing(editor, transaction, wasPaste);
        if (wasPaste) {
            void captureDefaultPasteRecoveryCandidate(editor, recoveryText, existingPasteRecoveryEmbedIds);
        }

        // PII Detection: immediate only on paste events; delimiter-triggered detection
        // uses the debounce fallback to avoid stacking with heavy parsing.
        // On paste, use editor.getText() instead of cached currentText since heavy
        // parsing above may have modified the editor content.
        runPIIDetection(editor, wasPaste, wasPaste ? editor.getText() : currentText);

        // Dispatch live text change event so parent components can react on each keystroke
        // This enables precise, character-by-character search in new chat suggestions
        try {
            dispatch('textchange', { text: currentText });
        } catch (err) {
            console.error('[MessageInput] Failed to dispatch textchange event:', err);
        }

        // Check for @ mention trigger and update dropdown state
        checkMentionTrigger(editor);

        tick().then(() => {
            checkScrollable();
            updateHeight();
            // Performance: Only run embed group DOM queries if embeds might exist.
            // These call querySelectorAll('.web-website-preview-group') on every keystroke,
            // which is wasted work when the editor has no embed nodes.
            if (editorElement?.querySelector('[data-embed-id]')) {
                updateEmbedGroupLayouts();
                observeEmbedGroupContainers();
            }
        });
    }

    // --- Event Listener Setup & Cleanup ---
    function setupEventListeners() {
        document.addEventListener('embedclick', handleEmbedClick as EventListener);
        document.addEventListener('mateclick', handleMateClick as EventListener);
        // Listen for right-click / long-press context menu events from UnifiedEmbedPreview
        // inside group embeds rendered in the compose editor. The event bubbles up from the
        // embed component and we catch it here to open PressAndHoldMenu.
        editorElement?.addEventListener('embed-context-menu', handleEmbedContextMenu as EventListener);
        editorElement?.addEventListener('paste', handlePaste);
        editorElement?.addEventListener('input', scheduleEditorDomInputSync);
        editorElement?.addEventListener('beforeinput', noteDirectEditorInput);
        editorElement?.addEventListener('custom-send-message', handleSendMessage as EventListener);
        editorElement?.addEventListener('custom-sign-up-click', handleSignUpClick as EventListener); // Handle Enter key for unauthenticated users
        editorElement?.addEventListener('keydown', handleKeyDown);
        editorElement?.addEventListener('codefullscreen', handleCodeFullscreen as EventListener);
        editorElement?.addEventListener('imagefullscreen', handleImageFullscreen as EventListener);
        editorElement?.addEventListener('pdffullscreen', handlePdfFullscreen as EventListener);
        editorElement?.addEventListener('recordingfullscreen', handleRecordingFullscreen as EventListener);
        editorElement?.addEventListener('retryrecordingtranscription', handleRetryRecordingTranscription as EventListener);
        document.addEventListener('updaterecordingtranscript', handleUpdateRecordingTranscript as EventListener);
        document.addEventListener('updaterecordingattrs', handleUpdateRecordingAttrs as EventListener);
        // PII click handling: attach to ProseMirror's root element in capture phase
        // so we see the click BEFORE ProseMirror can re-render decorations.
        const proseMirrorEl = editorElement?.querySelector('.ProseMirror');
        if (proseMirrorEl) {
            proseMirrorEl.addEventListener('click', ((event: MouseEvent) => {
                const target = event.target as HTMLElement;
                const piiEl = target.classList.contains('pii-highlight')
                    ? target
                    : target.closest('.pii-highlight') as HTMLElement | null;
                if (piiEl) {
                    const piiId = piiEl.getAttribute('data-pii-id');
                    console.info('[MessageInput] PII click (capture on .ProseMirror):', piiId);
                    if (piiId) {
                        handlePIIClick(piiId, piiEl);
                    }
                }
            }) as EventListener, true); // capture phase
        }
        // Listen for stop-button upload cancellations from image embeds.
        // This event is dispatched by Embed.ts after the embed node is deleted so
        // we can update the draft and originalMarkdown even when getText() is
        // unchanged (e.g. the editor contained only the uploading image with no text).
        editorElement?.addEventListener('embed-upload-cancelled', handleEmbedUploadCancelled as EventListener);
        window.addEventListener('saveDraftBeforeSwitch', handleSaveDraftBeforeSwitch);
        window.addEventListener('beforeunload', handleBeforeUnload);
        window.addEventListener('focusInput', handleFocusInput as EventListener);
        window.addEventListener('recordingShortcut', handleRecordingShortcut as EventListener);
        // Deferred send: fires when an upload/transcription finishes so we can auto-dispatch
        // pending sends that were queued while embeds were in-flight.
        window.addEventListener('embedUploadFinished', handleEmbedUploadFinished as EventListener);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        document.addEventListener('embed-group-backspace', handleEmbedGroupBackspace as EventListener);
        // Handler for language change - updates placeholder text when language switches
        languageChangeHandler = () => {
            if (editor && !editor.isDestroyed) {
                // Use a small delay to ensure translations are fully loaded
                // The language-changed event is dispatched after waitLocale() completes,
                // but we add a small delay to ensure the text store has the new translations
                setTimeout(() => {
                    if (editor && !editor.isDestroyed) {
                        // Force the placeholder to update by triggering a view update
                        // The placeholder extension uses the reactive text store which will have the new language
                        const { state, view } = editor;
                        
                        // Create a transaction that doesn't change content but forces a view update
                        // This will cause the placeholder extension to re-evaluate its placeholder function
                        const tr = state.tr;
                        view.dispatch(tr);
                        
                        // Also update the placeholder attribute directly if the editor is empty
                        // This ensures the placeholder text is immediately visible in the new language
                        if (isContentEmptyExceptMention(editor)) {
                            refreshPlaceholderOverrideForTranslations();
                            // Get the current placeholder text using the text store
                            const key = (typeof window !== 'undefined' && 
                                        (('ontouchstart' in window) || navigator.maxTouchPoints > 0)) ?
                                'enter_message.placeholder.touch' :
                                'enter_message.placeholder.desktop';
                            const newPlaceholderText = guestCtaMode && !$authStore.isAuthenticated
                                ? getBasePlaceholderText()
                                : placeholderText || $text(key);
                            
                            // Update the placeholder data attribute on the editor element
                            // TipTap's placeholder extension uses this attribute for display
                            const editorDom = editor.view.dom;
                            if (editorDom) {
                                const placeholderElement = editorDom.querySelector('p.is-editor-empty');
                                if (placeholderElement) {
                                    placeholderElement.setAttribute('data-placeholder', newPlaceholderText);
                                }
                            }
                            
                            console.debug('[MessageInput] Updated placeholder text after language change:', newPlaceholderText);
                        }
                    }
                }, 50); // Small delay to ensure translations are loaded
            }
        };
        
        // Listen to both language-changed and language-changed-complete events
        // language-changed-complete is dispatched after a short delay to ensure all components have updated
        window.addEventListener('language-changed', languageChangeHandler);
        window.addEventListener('language-changed-complete', languageChangeHandler);

        // Listen for embedUpdated events from chatSyncService to catch in-editor embed
        // status changes (e.g. PDF OCR failure). ActiveChat.svelte handles embeds that
        // belong to already-sent messages; this handler updates matching draft nodes
        // still present in the compose area.
        // We match by uploadEmbedId (server-assigned UUID) stored on the TipTap embed node.
        embedUpdatedFromServerHandler = async (event: Event) => {
            const detail = (event as CustomEvent).detail as {
                embed_id: string;
                chat_id: string | null;
                type?: string;
                status: string;
                isWaitingForContent?: boolean;
                filename?: string;
                pageCount?: number;
            };
            const { embed_id, status } = detail;

            if (!editor || editor.isDestroyed) return;

            // Walk the TipTap document looking for an embed node matching the
            // server-assigned embed_id we just received. Prefer uploadEmbedId,
            // but also match contentRef/id because restored draft nodes can lose
            // ephemeral upload attrs while keeping the persisted server ref.
            // Use descendants() instead of forEach() — forEach only walks top-level nodes,
            // but embed nodes can be nested inside paragraphs or other container nodes.
            let targetPos: number | null = null;
            let fallbackProcessingPdfPos: number | null = null;
            let fallbackProcessingPdfCount = 0;
            editor.state.doc.descendants((node, pos) => {
                if (targetPos !== null) return false; // stop traversal once found
                if (node.type.name === 'embed') {
                    if (
                        node.attrs.uploadEmbedId === embed_id ||
                        node.attrs.contentRef === `embed:${embed_id}` ||
                        node.attrs.id === embed_id
                    ) {
                        targetPos = pos;
                        return false; // stop traversal
                    }
                    if (node.attrs.type === 'pdf' && node.attrs.status === 'processing') {
                        fallbackProcessingPdfPos = pos;
                        fallbackProcessingPdfCount += 1;
                    }
                }
                return true;
            });

            if (
                targetPos === null &&
                (detail.chat_id === null || detail.chat_id === '') &&
                detail.type === 'pdf' &&
                fallbackProcessingPdfCount === 1
            ) {
                targetPos = fallbackProcessingPdfPos;
                console.info(
                    `[MessageInput] PDF embed ${embed_id} matched the only processing draft PDF after exact attrs were unavailable`
                );
            }

            const isFinishedPdf =
                (status === 'finished' || status === 'completed') &&
                !detail.isWaitingForContent &&
                (detail.chat_id === null || detail.chat_id === '') &&
                detail.type === 'pdf';

            if (targetPos === null) {
                if (!isFinishedPdf || !currentDraftPdfUploadEmbedIds.has(embed_id)) return; // No matching current draft embed — nothing to do.

                // A stale draft restore can remove the composer PDF before OCR finishes.
                // The no-chat completion event is still authoritative for this draft, so
                // restore the finished node with the server embed id rather than leaving
                // the user with prompt-only content.
                editor
                    .chain()
                    .focus('end')
                    .insertContent({
                        type: 'embed',
                        attrs: {
                            id: embed_id,
                            type: 'pdf',
                            status: 'finished',
                            contentRef: `embed:${embed_id}`,
                            uploadEmbedId: embed_id,
                            filename: detail.filename ?? 'document.pdf',
                            pageCount: detail.pageCount ?? null,
                            uploadError: null,
                        }
                    })
                    .insertContent(' ')
                    .run();
                console.info(
                    `[MessageInput] PDF embed ${embed_id} OCR finished after draft node was missing — restored finished composer node`
                );
                if (currentChatId) {
                    updateOriginalMarkdown(editor);
                    if (!queuedEdit) await flushSaveDraft(editor, currentChatId);
                }
                currentDraftPdfUploadEmbedIds.delete(embed_id);
                return;
            }

            let shouldFlushDraft = false;

            if (status === 'error') {
                // Update the TipTap node attrs so PDFEmbedPreview shows the error state.
                const tr = editor.state.tr.setNodeMarkup(targetPos, undefined, {
                    ...editor.state.doc.nodeAt(targetPos)?.attrs,
                    status: 'error',
                });
                editor.view.dispatch(tr);
                console.info(
                    `[MessageInput] PDF embed ${embed_id} OCR failed — updated in-editor node to error state`
                );
                shouldFlushDraft = true;
            } else if (isFinishedPdf) {
                // OCR completed successfully — update the in-editor node so
                // PDFEmbedPreview transitions from "Reading PDF…" to the page count.
                // Preserve all existing attrs (filename, pageCount, etc.) and only
                // update the status field.
                const tr = editor.state.tr.setNodeMarkup(targetPos, undefined, {
                    ...editor.state.doc.nodeAt(targetPos)?.attrs,
                    status: 'finished',
                });
                editor.view.dispatch(tr);
                console.info(
                    `[MessageInput] PDF embed ${embed_id} OCR finished — updated in-editor node to finished state`
                );
                shouldFlushDraft = true;
            }

            // Server PDF processing changes only embed attrs, so normal editor update
            // handlers can skip it as text-identical. Persist immediately or stale
            // draft echoes can restore an older composer without the PDF card.
            if (shouldFlushDraft && currentChatId) {
                updateOriginalMarkdown(editor);
                if (!queuedEdit) await flushSaveDraft(editor, currentChatId);
            }
            if (shouldFlushDraft) {
                currentDraftPdfUploadEmbedIds.delete(embed_id);
            }
        };
        chatSyncService.addEventListener('embedUpdated', embedUpdatedFromServerHandler);
    }

    function cleanup() {
        if (restoreEditorFocusTimer) clearTimeout(restoreEditorFocusTimer);
        stopPlaceholderCycle();
        resizeObserver?.disconnect();
        embedGroupResizeObserver?.disconnect();
        clearTimeout(layoutUpdateTimeout);
        // Clear any pending blur timeout
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        // Clear mount complete timeout
        if (mountCompleteTimeout) {
            clearTimeout(mountCompleteTimeout);
            mountCompleteTimeout = null;
        }
        if (editorDomInputSyncTimer) {
            clearTimeout(editorDomInputSyncTimer);
            editorDomInputSyncTimer = null;
        }
        document.removeEventListener('embedclick', handleEmbedClick as EventListener);
        document.removeEventListener('mateclick', handleMateClick as EventListener);
        editorElement?.removeEventListener('embed-context-menu', handleEmbedContextMenu as EventListener);
        editorElement?.removeEventListener('paste', handlePaste);
        editorElement?.removeEventListener('input', scheduleEditorDomInputSync);
        editorElement?.removeEventListener('beforeinput', noteDirectEditorInput);
        editorElement?.removeEventListener('custom-send-message', handleSendMessage as EventListener);
        editorElement?.removeEventListener('custom-sign-up-click', handleSignUpClick as EventListener);
        editorElement?.removeEventListener('keydown', handleKeyDown);
        editorElement?.removeEventListener('codefullscreen', handleCodeFullscreen as EventListener);
        editorElement?.removeEventListener('imagefullscreen', handleImageFullscreen as EventListener);
        editorElement?.removeEventListener('pdffullscreen', handlePdfFullscreen as EventListener);
        editorElement?.removeEventListener('recordingfullscreen', handleRecordingFullscreen as EventListener);
        editorElement?.removeEventListener('retryrecordingtranscription', handleRetryRecordingTranscription as EventListener);
        document.removeEventListener('updaterecordingtranscript', handleUpdateRecordingTranscript as EventListener);
        document.removeEventListener('updaterecordingattrs', handleUpdateRecordingAttrs as EventListener);
        // PII click handling is via editorProps.handleClick, no cleanup needed
        editorElement?.removeEventListener('embed-upload-cancelled', handleEmbedUploadCancelled as EventListener);
        window.removeEventListener('saveDraftBeforeSwitch', handleSaveDraftBeforeSwitch);
        window.removeEventListener('beforeunload', handleBeforeUnload);
        window.removeEventListener('focusInput', handleFocusInput as EventListener);
        window.removeEventListener('recordingShortcut', handleRecordingShortcut as EventListener);
        window.removeEventListener('embedUploadFinished', handleEmbedUploadFinished as EventListener);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        document.removeEventListener('embed-group-backspace', handleEmbedGroupBackspace as EventListener);
        window.removeEventListener('language-changed', languageChangeHandler);
        window.removeEventListener('language-changed-complete', languageChangeHandler);
        chatSyncService.removeEventListener('aiTaskInitiated', handleAiTaskOrChatChange);
        chatSyncService.removeEventListener('aiTypingStarted', handleAiTaskOrChatChange);
        chatSyncService.removeEventListener('aiTaskEnded', handleAiTaskEnded as EventListener);
        chatSyncService.removeEventListener('messageQueued', handleMessageQueued as EventListener);
        if (embedUpdatedFromServerHandler) {
            chatSyncService.removeEventListener('embedUpdated', embedUpdatedFromServerHandler);
            embedUpdatedFromServerHandler = null;
        }
        cleanupDraftService(editor ?? undefined);
        if (editor && !editor.isDestroyed) editor.destroy();
        handleStopRecordingCleanup();
    }

    // --- AI Task Status Update ---
    function updateActiveAITaskStatus() {
        if (currentChatId && chatSyncService) {
            const taskId = chatSyncService.getActiveAITaskIdForChat(currentChatId);
            console.debug('[MessageInput] updateActiveAITaskStatus:', {
                currentChatId,
                taskId,
                previousTaskId: activeAITaskId,
                allActiveTasks: Array.from(chatSyncService.activeAITasks.entries())
            });
            activeAITaskId = taskId;

            // If we now have a task id, clear optimistic pending state
            if (taskId) {
                awaitingAITaskStart = false;
                cancelRequestedWhileAwaiting = false;
                if (awaitingAITaskTimeoutId) {
                    clearTimeout(awaitingAITaskTimeoutId);
                    awaitingAITaskTimeoutId = null;
                }
            }
        } else {
            console.debug('[MessageInput] updateActiveAITaskStatus: No chatId or chatSyncService', {
                currentChatId,
                hasChatSyncService: !!chatSyncService
            });
            activeAITaskId = null;
            awaitingAITaskStart = false;
            cancelRequestedWhileAwaiting = false;
            cancelRequestedChatId = null;
            if (awaitingAITaskTimeoutId) {
                clearTimeout(awaitingAITaskTimeoutId);
                awaitingAITaskTimeoutId = null;
            }
        }
    }

    function handleAiTaskOrChatChange(event?: Event) {
        const detail = (event as CustomEvent<{ chat_id?: string; independent_reply?: boolean }> | undefined)?.detail;
        if (detail?.independent_reply === true) {
            if (detail.chat_id === currentChatId && awaitingAITaskStart) {
                // The admitted response has its own transcript row and Stop control.
                awaitingAITaskStart = false;
                if (awaitingAITaskTimeoutId) clearTimeout(awaitingAITaskTimeoutId);
                awaitingAITaskTimeoutId = null;
            }
            return;
        }
        console.debug('[MessageInput] handleAiTaskOrChatChange called');
        updateActiveAITaskStatus();

        const requestedChatTaskId = cancelRequestedChatId && chatSyncService
            ? chatSyncService.getActiveAITaskIdForChat(cancelRequestedChatId)
            : null;

        // If the user clicked stop before we had a task id, cancel as soon as it's known.
        // The current composer may already be back on a fresh temporary chat, so keep
        // checking the original chat id captured at stop time.
        const taskIdToCancel = activeAITaskId || requestedChatTaskId;
        if (cancelRequestedWhileAwaiting && taskIdToCancel) {
            const chatIdForCancel = activeAITaskId ? currentChatId : cancelRequestedChatId;
            console.info('[MessageInput] Cancelling AI task that started after user requested stop:', taskIdToCancel);
            // Clear UI immediately
            cancelRequestedWhileAwaiting = false;
            cancelRequestedChatId = null;
            awaitingAITaskStart = false;
            activeAITaskId = null;
            void chatSyncService.sendCancelAiTask(taskIdToCancel, chatIdForCancel ?? undefined);
        }

    }

    function dispatchPendingNewChatCancellation() {
        if (!pendingNewChatDraftRestore) return;

        if (pendingNewChatDraftRestore.chatId) {
            cancelledNewChatSendIds.add(pendingNewChatDraftRestore.chatId);
        }
        dispatch('newChatCreationCancelled', pendingNewChatDraftRestore);
        pendingNewChatDraftRestore = null;
    }

    /**
     * Handle AI task ended event - fade out stop button when task completes
     */
    function handleAiTaskEnded(event: CustomEvent) {
        const { chatId, taskId, status, independentReply } = event.detail;
        if (independentReply === true) return;
        console.debug('[MessageInput] handleAiTaskEnded received:', {
            chatId,
            taskId,
            currentChatId,
            matches: chatId === currentChatId
        });
        // Only update if this is for the current chat
        if (chatId === currentChatId) {
            console.debug('[MessageInput] AI task ended for current chat, updating UI');
            updateActiveAITaskStatus();
            // A late completion for an older turn must leave the replacement task
            // cancellable and preserve its queued draft/restore state.
            if (taskId && activeAITaskId && taskId !== activeAITaskId) return;
            // Clear queued message text when task ends
            queuedMessageText = null;
            if (status !== 'cancelled') {
                pendingNewChatDraftRestore = null;
            }
        }
    }

    /**
     * Handle AI task cancellation with optimistic UI updates.
     * Immediately hides the stop button and clears typing indicator for instant feedback,
     * then sends the cancellation request to the backend.
     */
    async function handleCancelAITask() {
        // If the task isn't known yet, still allow immediate UX: hide button and cancel as soon as task starts
        if (!activeAITaskId && awaitingAITaskStart) {
            console.info('[MessageInput] Stop clicked before task id is known; will cancel as soon as task starts');
            cancelRequestedWhileAwaiting = true;
            cancelRequestedChatId = currentChatId ?? get(draftEditorUIState).currentChatId ?? null;
            awaitingAITaskStart = false; // Hide button immediately
            if (awaitingAITaskTimeoutId) {
                clearTimeout(awaitingAITaskTimeoutId);
                awaitingAITaskTimeoutId = null;
            }
            dispatchPendingNewChatCancellation();
            return;
        }

        if (activeAITaskId && currentChatId) {
            const taskId = activeAITaskId;
            const chatId = currentChatId;
            console.info(`[MessageInput] Requesting cancellation for AI task: ${taskId}`);
            
            // Optimistic UI update: immediately hide the stop button
            // This provides instant feedback before backend confirmation
            activeAITaskId = null;
            
            // Optimistic state update: clear activeAITasks Map to prevent new messages from being queued
            // This ensures the frontend state matches what we're trying to do (cancel the task)
            if (chatSyncService && chatId) {
                const taskInfo = chatSyncService.activeAITasks.get(chatId);
                if (taskInfo && taskInfo.taskId === taskId) {
                    chatSyncService.activeAITasks.delete(chatId);
                    console.debug('[MessageInput] Optimistically cleared activeAITasks entry on cancel');
                }
            }
            
            // Optimistic UI update: immediately clear typing indicator
            // Use clearTypingForChat since we only have taskId, not message_id
            // (aiMessageId in the store is set to message_id, not task_id)
            if (currentTypingStatus?.isTyping && 
                currentTypingStatus.chatId === chatId) {
                console.debug('[MessageInput] Optimistically clearing typing indicator on cancel for chat', chatId);
                aiTypingStore.clearTypingForChat(chatId);
            }
            
            // Clear any queued message text
            queuedMessageText = null;
            dispatchPendingNewChatCancellation();
            
            // OPTIMISTIC: Immediately cancel all processing embed cards for this chat.
            // Without this, embed cards stay stuck on "Processing..." until the server
            // confirms the cancellation (which can take several seconds). By cancelling them
            // in the embedStore immediately, UnifiedEmbedPreview gets "cancelled" status
            // right away so the user sees "Canceled" instantly instead of waiting.
            try {
                const { embedStore } = await import('../../services/embedStore');
                const cancelledEmbedIds = embedStore.cancelProcessingEmbeds(chatId);
                // Dispatch embedUpdated events for each cancelled embed so UnifiedEmbedPreview re-renders
                for (const embedId of cancelledEmbedIds) {
                    chatSyncService.dispatchEvent(
                        new CustomEvent('embedUpdated', {
                            detail: {
                                embed_id: embedId,
                                chat_id: chatId,
                                status: 'cancelled',
                            },
                        }),
                    );
                }
                if (cancelledEmbedIds.length > 0) {
                    console.info(`[MessageInput] Optimistically cancelled ${cancelledEmbedIds.length} processing embed(s) for chat ${chatId}`);
                }
            } catch (err) {
                console.warn('[MessageInput] Failed to optimistically cancel processing embeds:', err);
            }

            // OPTIMISTIC: Immediately fire aiTaskEnded so ActiveChat stops the thinking animation
            // and clears the progressive processing phase. Without this, the thinking animation
            // keeps spinning until the backend confirms cancellation. The backend will also fire
            // aiTaskEnded when it confirms, but that second fire is harmless (idempotent).
            const activeTask = chatSyncService.activeAITasks.get(chatId);
            chatSyncService.dispatchEvent(
                new CustomEvent('aiTaskEnded', {
                    detail: {
                        chatId,
                        taskId: taskId,
                        // Only pair the optimistic cancel with a user turn when the
                        // currently tracked task is the task being cancelled.
                        userMessageId: activeTask?.taskId === taskId
                            ? activeTask.userMessageId
                            : undefined,
                        status: 'cancelled',
                    },
                }),
            );
            console.debug('[MessageInput] Optimistically dispatched aiTaskEnded (cancelled) for immediate thinking/phase cleanup');
            
            // Send cancellation request to backend
            // The backend will confirm via 'aiTaskEnded' event, which will trigger final cleanup
            // Pass chatId so server can clear active task marker immediately
            await chatSyncService.sendCancelAiTask(taskId, chatId);
        }
    }
    
    /**
     * Handle message queued event - shows message in MessageInput instead of notification
     */
    function handleMessageQueued(event: CustomEvent) {
        const { chat_id, message, active_task_id } = event.detail;
        
        // Only show if this is for the current chat
        if (chat_id === currentChatId) {
            console.debug('[MessageInput] Message queued for current chat:', {
                chatId: chat_id,
                activeTaskId: active_task_id,
                message
            });
            
            // Show the queued message text in the UI
            queuedMessageText = message || $text('enter_message.message_queued');
            
            // Auto-hide after 7 seconds
            setTimeout(() => {
                queuedMessageText = null;
            }, 7000);
        }
    }
 
    // --- Specific Event Handlers ---
    
    // PII click handling lives in editorProps.handleClick (ProseMirror prop)
    // to avoid DOM re-render timing issues between mousedown and click.

    function handleEmbedClick(event: CustomEvent) { // Use built-in CustomEvent
        const result = handleMenuEmbedInteraction(event, editor, event.detail.id);
        if (result) {
            isMenuInteraction = true;
            menuX = result.menuX; menuY = result.menuY;
            selectedEmbedId = result.selectedEmbedId; menuType = result.menuType;
            selectedNode = result.selectedNode as { node: ProseMirrorNode; pos: number };
            menuOpenedAt = Date.now();
            showMenu = true;
        } else {
            isMenuInteraction = false; showMenu = false; selectedNode = null; selectedEmbedId = null;
        }
    }

    /**
     * Handle right-click / long-press context menu events from UnifiedEmbedPreview
     * inside the compose editor (write mode). UnifiedEmbedPreview dispatches
     * 'embed-context-menu' with bubbles:true but MessageInput has no listener for it,
     * causing the native browser menu to be suppressed with nothing shown instead.
     *
     * This handler finds the matching TipTap node by embed ID, then opens the
     * PressAndHoldMenu at the pointer position (relative to .message-field).
     */
    function handleEmbedContextMenu(event: Event) {
        const customEvent = event as CustomEvent;
        const { embedId, rect, x, y } = customEvent.detail ?? {};

        if (!embedId || !editor || editor.isDestroyed) return;

        // Stop propagation so the event doesn't re-trigger anything else
        customEvent.stopPropagation?.();

        // Find the matching TipTap node by embed ID
        let foundNode: { node: ProseMirrorNode; pos: number } | null = null;
        editor.state.doc.descendants((node: ProseMirrorNode, pos: number) => {
            if (foundNode) return false;
            // Match by id attr (used by inline embeds) or by contentRef containing embed ID
            if (node.attrs?.id === embedId ||
                (node.attrs?.contentRef && node.attrs.contentRef.includes(embedId))) {
                foundNode = { node, pos };
                return false;
            }
            return true;
        });

        if (!foundNode) {
            console.warn('[MessageInput] embed-context-menu: no TipTap node found for embedId:', embedId);
            return;
        }

        // Calculate menu position relative to .message-field container
        const messageField = editorElement?.closest('.message-field') as HTMLElement | null;
        if (!messageField) return;

        const containerRect = messageField.getBoundingClientRect();

        let calcMenuX: number;
        let calcMenuY: number;

        if (typeof x === 'number' && typeof y === 'number') {
            // Use the actual pointer position (right-click coords) relative to the container
            calcMenuX = x - containerRect.left;
            calcMenuY = y - containerRect.top;
        } else if (rect) {
            // Fall back to the embed element rect centre if no pointer coords (e.g. long-press)
            calcMenuX = rect.left - containerRect.left + rect.width / 2;
            calcMenuY = rect.top - containerRect.top;
        } else {
            return; // Cannot position menu without coordinates
        }

        // Determine menu type from the node attrs
        const nodeAttrs = (foundNode as { node: ProseMirrorNode; pos: number }).node.attrs ?? {};
        let resolvedMenuType: 'default' | 'pdf' | 'web' = 'default';
        if (nodeAttrs.type === 'website' || nodeAttrs.type === 'web') {
            resolvedMenuType = 'web';
        } else if (nodeAttrs.type === 'pdf') {
            resolvedMenuType = 'pdf';
        }

        isMenuInteraction = true;
        menuX = calcMenuX;
        menuY = calcMenuY;
        selectedEmbedId = embedId;
        menuType = resolvedMenuType;
        selectedNode = foundNode as { node: ProseMirrorNode; pos: number };
        menuOpenedAt = Date.now();
        showMenu = true;

        console.debug('[MessageInput] Opened embed context menu via embed-context-menu event:', {
            embedId, calcMenuX, calcMenuY, menuType: resolvedMenuType
        });
    }
    function handleMateClick(event: CustomEvent) { dispatch('mateclick', { id: event.detail.id }); }
    function setPendingAnonymousFileAttachment(value: boolean) {
        if (anonymousFileAttachmentPending === value) return;
        anonymousFileAttachmentPending = value;
        dispatch('anonymousFileAttachmentState', { pending: value });
    }

    function hasClipboardFiles(event: ClipboardEvent): boolean {
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            if (item.type.startsWith('image/') || item.kind === 'file') return true;
        }
        return false;
    }

    /**
     * Pre-insert bookkeeping for a plain text paste that follows the default
     * path (standalone URL conversion, PII flag, sanitized-text insertion).
     * Returns 'inserted' when the cleaned text was already inserted manually.
     */
    function prepareDefaultTextPaste(text: string, rawPasteText: string | null): 'default' | 'inserted' {
        if (!editor) return 'default';
        const trimmedText = text.trim();
        const standaloneUrlRegex = /^https?:\/\/[^\s]+$/;
        if (
                        trimmedText &&
                        standaloneUrlRegex.test(trimmedText) &&
                        !ignoredEmbedUrls.has(trimmedText) &&
                        $authStore.isAuthenticated
                    ) {
                        // Let TipTap insert the text first (return false = default paste),
                        // then immediately schedule embed processing on the next tick so
                        // the editor content is already updated when we read it.
                        // We use a flag so scheduleHeavyParsing in handleEditorUpdate
                        // triggers processClosedUrls immediately (same as typing a space).
                        piiPasteDetectionPending = true;
                        // Schedule immediate URL conversion after the paste is committed.
                        // We insert a trailing space after the URL to trigger detectClosedUrls
                        // (which looks for whitespace after the URL), then remove it once
                        // processClosedUrls has replaced the URL with an embed block.
                        // The whole operation happens in a single tick so the user never
                        // sees the trailing space in the editor.
                        tick().then(() => {
                            if (!editor || editor.isDestroyed) return;
                            // Insert a trailing space to satisfy the "closed URL" detection
                            editor.commands.insertContent(' ');
                            // The space triggers handleEditorUpdate → scheduleHeavyParsing
                            // → runHeavyParsing → handleUnifiedParsing → detectClosedUrls
                            // → processClosedUrls, which replaces the URL+space with the embed.
                        });
                        return 'default';
                    }
        piiPasteDetectionPending = true;
        pendingDefaultPasteTextForRecovery = text.replace(/\r\n?/g, '\n');
        // If sanitization removed invisible characters, insert the cleaned text
        // manually so the editor does not re-read the raw clipboard data.
        if (rawPasteText && text !== rawPasteText) {
            pendingDefaultPasteTextForRecovery = null;
            editor.commands.insertContent(text);
            return 'inserted';
        }
        return 'default';
    }

    /** Classify one paste in the Rust composer and insert the result. */
    async function completeClassifiedPaste(
        text: string,
        rawPasteText: string | null,
        normalizedPasteText: string,
        htmlPasteText: string | null,
        vsCodeEditorData: string | null,
        pastedFiles: File[],
    ) {
        const replayDefaultPaste = () => {
            if (!editor || editor.isDestroyed) return;
            if (pastedFiles.length > 0) {
                // Text did not classify as an embed: the files are the paste, as
                // the file paste listener treats them.
                if (!$authStore.isAuthenticated) setPendingAnonymousFileAttachment(true);
                void processPastedFiles(pastedFiles, editor, $authStore.isAuthenticated);
                return;
            }
            if (prepareDefaultTextPaste(text, rawPasteText) === 'inserted') return;
            // Replays the browser default (HTML-aware) paste through ProseMirror.
            if (htmlPasteText) editor.view.pasteHTML(htmlPasteText);
            else editor.view.pasteText(text);
        };
        let pasteClassification: Awaited<ReturnType<typeof import('./services/rustComposerPII').rustClassifyPastedContent>>;
        let vsCodeLanguage: string | null;
        let detectedLanguage: string | null;
        try {
            const detected = await (await import('./services/rustComposerCode')).rustDetectLanguages(normalizedPasteText, vsCodeEditorData);
            vsCodeLanguage = detected.vsCode;
            detectedLanguage = detected.content;
            pasteClassification = await (await import('./services/rustComposerPII')).rustClassifyPastedContent({
                text: normalizedPasteText, html: htmlPasteText, vsCodeLanguage, detectedLanguage,
            });
        } catch (error) {
            console.error('[MessageInput] Paste classification failed, pasting as text:', error);
            replayDefaultPaste();
            return;
        }
        if (!editor || editor.isDestroyed) return;
        if (pasteClassification.kind === 'text') {
            replayDefaultPaste();
            return;
        }

        const embedKind = pasteClassification.kind;
        const embedContent =
            embedKind === 'document'
                ? (pasteClassification.documentHtml || await (await import('./services/rustComposerCode')).rustPlainTextToHtml(normalizedPasteText))
                : embedKind === 'sheet'
                    ? (pasteClassification.sheetMarkdown || normalizedPasteText)
                    : normalizedPasteText;
        const language = vsCodeLanguage || detectedLanguage || 'text';

        if (!$authStore.isAuthenticated) {
            // Unauthenticated / demo mode: EmbedStore is unavailable (no encryption keys).
            // Insert a preview embed node with content stored inline in node attrs.
            insertPreviewPasteEmbed(embedKind, normalizedPasteText, embedContent, language);
            return;
        }

        // Authenticated path: create a proper embed in EmbedStore (async).
        // Mark hasContent immediately so the send button appears and the
        // user understands their paste was accepted; also track the in-flight
        // embed so handleSendMessage can defer sends until it resolves.
        pendingPasteEmbedCount += 1;
        hasContent = true;
        const createPasteEmbedPromise =
            embedKind === 'document'
                ? createDocEmbed(embedContent)
                : embedKind === 'sheet'
                    ? createSheetEmbed(embedContent)
                    : createCodeEmbedFromPastedText({ text: normalizedPasteText, vsCodeEditorData });

        createPasteEmbedPromise.then(async (embedResult) => {
            console.info('[MessageInput] Created embed for pasted content:', {
                embed_id: embedResult.embed_id,
                kind: embedKind,
                reason: pasteClassification.reason,
                charCount: normalizedPasteText.length,
            });

            appendPasteEmbedReference(embedResult.embedReference, embedResult.embed_id, normalizedPasteText);
        }).catch((error) => {
            console.error('[MessageInput] Failed to create paste embed, falling back to inline embed:', error);
            // EmbedStore write failed (e.g. encryption keys not ready).
            // Fall back to the demo-mode inline embed so the user still sees
            // their pasted content in a preview instead of getting an empty field.
            insertPreviewPasteEmbed(embedKind, normalizedPasteText, embedContent, language);
        }).finally(() => {
            pendingPasteEmbedCount = Math.max(0, pendingPasteEmbedCount - 1);
            // If the user pressed Enter while the embed was being created,
            // execute the deferred send now that originalMarkdown is up-to-date.
            if (pendingPasteEmbedCount === 0 && sendRequestedWhilePending) {
                sendRequestedWhilePending = false;
                // Re-check content before firing — editor may have been cleared.
                if (!isContentEmptyExceptMention(editor)) {
                    hasContent = true;
                    handleSendMessage();
                }
            }
        });
        

    }

    async function handlePaste(event: ClipboardEvent) {
        rememberPastedCallText(event);
        if (!$authStore.isAuthenticated && hasClipboardFiles(event)) {
            setPendingAnonymousFileAttachment(true);
        }
        await handleFilePaste(event, editor, $authStore.isAuthenticated);
        if (!event.defaultPrevented && editor && !editor.isDestroyed) {
            const rawPasteText = event.clipboardData?.getData('text/plain');
            const text = rawPasteText ? sanitizeText(rawPasteText) : rawPasteText;
            if (text) {
                const normalizedPasteText = text.replace(/\r\n?/g, '\n');
                const vsCodeEditorData = event.clipboardData?.getData('vscode-editor-data') || null;
                const htmlPasteText = event.clipboardData?.getData('text/html') || null;
                const detectedLanguages = await (await import('./services/rustComposerCode')).rustDetectLanguages(normalizedPasteText, vsCodeEditorData);
                const vsCodeLanguage = detectedLanguages.vsCode;
                const detectedLanguage = detectedLanguages.content;
                const pasteInput = {
                    text: normalizedPasteText,
                    html: htmlPasteText,
                    vsCodeLanguage,
                    detectedLanguage,
                };
                const pasteClassification = await (await import('./services/rustComposerPII')).rustClassifyPastedContent(pasteInput);

                if (pasteClassification.kind !== 'text') {
                    event.preventDefault();
                    event.stopPropagation();
                    const embedKind = pasteClassification.kind;
                    const embedContent =
                        embedKind === 'document'
                            ? (pasteClassification.documentHtml || await (await import('./services/rustComposerCode')).rustPlainTextToHtml(normalizedPasteText))
                            : embedKind === 'sheet'
                                ? (pasteClassification.sheetMarkdown || normalizedPasteText)
                                : normalizedPasteText;
                    const language = vsCodeLanguage || detectedLanguage || 'text';
                    insertPreviewPasteEmbed(embedKind, normalizedPasteText, embedContent, language);
                }
            }
        }
        tick().then(() => {
            hasContent = editorHasSendableText(editor);
            refreshDraftPreviewState(editor);
            updateEmbedGroupLayouts();
            observeEmbedGroupContainers();
        });
    }
    function handleKeyDown(event: KeyboardEvent) {
        if (event.key === 'Escape' && document.querySelector('.unified-embed-fullscreen-overlay')) return;
        // The 'Enter' key logic is now handled by the custom Tiptap extension
        // in createKeyboardHandlingExtension() in sendHandlers.ts.

        if (visibleGhostSuggestion && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            dismissGhostSuggestion();
            return;
        }
        if (visibleGhostSuggestion && event.key === 'Tab' && !event.shiftKey &&
            !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            event.stopPropagation();
            acceptGhostSuggestion();
            return;
        }

        if (event.key === 'Backspace') {
            // Check if we're trying to delete a JSON code block (website preview)
            handleJsonCodeBlockBackspace(event);
        } else if (event.key === 'Escape') {
            // While the recording bar is open, Escape cancels the recording or its
            // pending correction (RecordAudio's document listener), even with the
            // dictated draft focused; blurring here would consume the key first.
            if ($recordingState.showRecordAudioUI) return;
            if (showCamera) { event.preventDefault(); showCamera = false; }
            else if (showMaps) { event.preventDefault(); showMaps = false; }
            else if (showMenu) { event.preventDefault(); showMenu = false; isMenuInteraction = false; selectedNode = null; }
            else if (isMessageFieldFocused) { event.preventDefault(); editor?.commands.blur(); }
        }
    }
    
    /**
     * Handle backspace when trying to delete json_embed code blocks (website previews)
     * Should revert the json_embed code block back to the original URL
     */
    function handleJsonCodeBlockBackspace(event: KeyboardEvent) {
        if (!editor) return;
        
        const { from } = editor.state.selection;
        
        // Check for json_embed blocks first (new format)
        const textBeforeCursor = editor.state.doc.textBetween(Math.max(0, from - 300), from);
        let jsonEmbedBlockMatch = textBeforeCursor.match(/```json_embed\n([\s\S]*?)\n```$/);
        
        if (jsonEmbedBlockMatch) {
            try {
                const jsonContent = jsonEmbedBlockMatch[1];
                const parsed = JSON.parse(jsonContent);
                
                if (parsed.type === 'website' && parsed.url) {
                    event.preventDefault();
                    
                    // Find the position of the json_embed code block in the original markdown
                    // Use a more robust approach that handles multiple occurrences
                    const fullJsonEmbedBlock = jsonEmbedBlockMatch[0];
                    
                    // Find all occurrences of this json_embed block
                    const allMatches = [];
                    const regex = new RegExp(fullJsonEmbedBlock.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
                    let match;
                    while ((match = regex.exec(originalMarkdown)) !== null) {
                        allMatches.push({
                            index: match.index,
                            length: match[0].length
                        });
                    }
                    
                    // For multiple matches, we need to identify which one we're editing
                    // Use the cursor position to find the closest match
                    const editorText = editor.getText();
                    const cursorTextPos = editorText.substring(0, from).length;
                    
                    let closestMatch = null;
                    let closestDistance = Infinity;
                    
                    for (const match of allMatches) {
                        const distance = Math.abs(match.index - cursorTextPos);
                        if (distance < closestDistance) {
                            closestDistance = distance;
                            closestMatch = match;
                        }
                    }
                    
                    if (closestMatch) {
                        // Replace the closest json_embed code block with original URL in markdown
                        const beforeJson = originalMarkdown.substring(0, closestMatch.index);
                        const afterJson = originalMarkdown.substring(closestMatch.index + closestMatch.length);
                        originalMarkdown = beforeJson + parsed.url + afterJson;
                        
                        // Update editor to reflect the change
                        updateEditorFromMarkdown(editor, originalMarkdown);
                        
                        console.info('[MessageInput] Reverted json_embed code block to URL:', parsed.url);
                    }
                    return;
                }
            } catch (_error) {
                console.debug('[MessageInput] Not a valid json_embed block, using default backspace');
            }
        }
    }
    function handleCodeFullscreen(event: CustomEvent) { dispatch('codefullscreen', event.detail); }
    function handleImageFullscreen(event: CustomEvent) { dispatch('imagefullscreen', event.detail); }
    function handlePdfFullscreen(event: CustomEvent) { dispatch('pdffullscreen', event.detail); }
    function handleRecordingFullscreen(event: CustomEvent) { dispatch('recordingfullscreen', event.detail); }

    /**
     * Handle retry transcription events bubbled up from RecordingEmbedPreview via
     * RecordingRenderer.ts. The event carries the embedId; we pass it along with
     * the live editor reference to retryTranscription() which re-runs only the
     * transcription step using the already-uploaded S3 data.
     */
    function handleRetryRecordingTranscription(event: CustomEvent) {
        const { embedId } = event.detail as { embedId: string };
        if (!editor || editor.isDestroyed || !embedId) return;
        retryTranscription(editor, embedId).catch((err) => {
            console.error('[MessageInput] retryTranscription failed:', err);
        });
    }

    /**
     * Handle transcript edit events from RecordingEmbedFullscreen (pre-send context).
     * Fired on document by ActiveChat.svelte.handleRecordingTranscriptChange() when the
     * user edits the AI-generated transcript in the fullscreen view.
     * Updates the embed node's transcript attr so the edited text is saved on send.
     */
    function handleUpdateRecordingTranscript(event: CustomEvent) {
        const { embedId, transcript } = event.detail as { embedId: string; transcript: string };
        if (!editor || editor.isDestroyed || !embedId) return;

        const { state, dispatch } = editor.view;
        const tr = state.tr;
        let found = false;
        state.doc.descendants((node, pos) => {
            if (node.type.name === 'embed' && node.attrs.id === embedId) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, transcript });
                found = true;
                return false;
            }
            return true;
        });
        if (found) {
            dispatch(tr);
            console.debug('[MessageInput] Updated recording embed transcript for:', embedId);
        }
    }

    /**
     * Handle attribute updates from RecordingEmbedFullscreen/Preview (pre-send context).
     * Updates the embed node's attributes so they are saved on send.
     */
    function handleUpdateRecordingAttrs(event: CustomEvent) {
        const { embedId, attrs } = event.detail as { embedId: string; attrs: Record<string, unknown> };
        if (!editor || editor.isDestroyed || !embedId) return;

        const { state, dispatch } = editor.view;
        const tr = state.tr;
        let found = false;
        state.doc.descendants((node, pos) => {
            if (node.type.name === 'embed' && node.attrs.id === embedId) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs });
                found = true;
                return false;
            }
            return true;
        });
        if (found) {
            dispatch(tr);
            console.debug('[MessageInput] Updated recording embed attrs for:', embedId, attrs);
        }
    }
    function flushCurrentEditorDraft(chatId: string | undefined | null): Promise<void> | undefined {
        if (!editor || editor.isDestroyed || queuedEdit) return;
        syncTextOnlyDomToEditorBeforeDraftSave(editor);
        return flushSaveDraft(editor, chatId);
    }

    /** Draft ownership includes atomic mentions and embeds without exposing their content. */
    export function hasMeaningfulDraftForChat(chatId: string): boolean {
        return !!editor && !editor.isDestroyed && editor.view.dom.isConnected && !queuedEdit &&
            !!chatId && currentChatId === chatId &&
            inspectDraftContent(editor.getJSON()).hasMeaningfulContent;
    }

    export async function prepareVoiceCallDraft(capturedChatId: string): Promise<boolean> {
        const capturedEditor = editor;
        const authAtStart = get(authStore).isAuthenticated;
        const userAtStart = get(userProfile).user_id;
        const teamAtStart = getActiveTeamContextSnapshot();
        const initialDraftId = get(draftEditorUIState).currentChatId;
        const stillOwned = () => !!capturedEditor && !composerDestroyed &&
            editor === capturedEditor && !capturedEditor.isDestroyed &&
            getEditorInstance() === capturedEditor && !queuedEdit &&
            !!capturedChatId && currentChatId === capturedChatId &&
            get(authStore).isAuthenticated === authAtStart &&
            get(userProfile).user_id === userAtStart &&
            isActiveTeamContext(teamAtStart.teamId, teamAtStart.epoch);
        if (!stillOwned()) return false;
        // A remounted Project composer can expose its reserved prop before the
        // existing draft service finishes adopting it. Wait for that handoff;
        // never assign a context or follow a different navigation destination.
        const ready = await new Promise<boolean>(resolve => {
            let settled = false;
            let matchedCapturedId = false;
            const unsubscribers: Array<() => void> = [];
            const finish = (result: boolean) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                unsubscribers.forEach(unsubscribe => unsubscribe());
                pendingVoiceCallDraftWaits.delete(cancel);
                resolve(result);
            };
            const cancel = () => finish(false);
            const timer = setTimeout(cancel, 2000);
            pendingVoiceCallDraftWaits.add(cancel);
            const check = () => {
                const state = get(draftEditorUIState);
                if (!stillOwned()) { finish(false); return; }
                if (state.currentChatId === capturedChatId) matchedCapturedId = true;
                else if (matchedCapturedId || state.currentChatId !== initialDraftId) { finish(false); return; }
                if (matchedCapturedId && !state.isSwitchingContext) finish(true);
            };
            const watch = (subscribe: (run: () => void) => () => void) => {
                const unsubscribe = subscribe(check);
                if (settled) unsubscribe();
                else unsubscribers.push(unsubscribe);
            };
            watch(run => draftEditorUIState.subscribe(run));
            if (!settled) watch(run => authStore.subscribe(run));
            if (!settled) watch(run => userProfile.subscribe(run));
            if (!settled) watch(run => activeTeamContext.subscribe(run));
        });
        if (!ready || !stillOwned() || !capturedEditor) {
            // Category only: why a call could not bind to this draft.
            console.info('[VoiceCall] Draft handoff not ready', { ready, owned: stillOwned(), switching: get(draftEditorUIState).isSwitchingContext, sameDraft: get(draftEditorUIState).currentChatId === capturedChatId });
            return false;
        }
        syncTextOnlyDomToEditorBeforeDraftSave(capturedEditor);
        // The call binds to this draft chat, so an untouched Project prefill
        // mention is persisted here even though autosave skips it.
        const saved = await flushSaveDraftAndWaitForIdle(capturedEditor, capturedChatId, {
            suppressQueuedEditResaves: false,
            persistAutoInserted: true,
        });
        const bound = saved && stillOwned() && get(draftEditorUIState).currentChatId === capturedChatId &&
            !get(draftEditorUIState).isSwitchingContext;
        if (!bound) console.info('[VoiceCall] Draft save before call failed', { saved, owned: stillOwned() });
        return bound;
    }

    function handleSaveDraftBeforeSwitch() { flushCurrentEditorDraft(currentChatId); }
    function handleBeforeUnload() { if (hasContent || hasEmbedContent) flushCurrentEditorDraft(currentChatId); }
    function handleVisibilityChange() { if (document.visibilityState === 'hidden' && (hasContent || hasEmbedContent)) flushCurrentEditorDraft(currentChatId); }
    function handleResize() { checkScrollable(); updateHeight(); }
    
    /**
     * Handle embed group backspace events to prevent immediate re-grouping
     */
    function handleEmbedGroupBackspace(event: CustomEvent) {
        console.debug('[MessageInput] Embed group backspace event received:', event.detail);
        isBackspaceOperation = true;
    }

    /**
     * Handle the embed-upload-cancelled event dispatched by Embed.ts when the user
     * presses Stop on an uploading image.
     *
     * WHY THIS IS NEEDED:
     * The normal draft-save path (handleEditorUpdate → triggerSaveDraft) is guarded
     * by a text-change check:
     *   if (!textActuallyChanged) return; // skip heavy work
     * When the editor contains only an uploading image (no text), removing the embed
     * node does NOT change editor.getText() — it was empty before and stays empty
     * after. The guard therefore skips triggerSaveDraft, leaving the draft preview
     * in Chat.svelte stale (it still shows "[Image]" after the stop button was pressed).
     *
     * This handler is called AFTER deleteRange has already run (the embed is gone),
     * so we:
     *  1. Rebuild originalMarkdown from the current (updated) editor state.
     *  2. Force-save the draft (or delete it if the editor is now empty), bypassing
     *     the text-change guard.
     *  3. Update hasContent so the UI (send button, fullscreen button) reflects the
     *     new empty state.
     */
    function handleEmbedUploadCancelled(event: CustomEvent) {
        const { embedId } = event.detail ?? {};
        console.debug('[MessageInput] Embed upload cancelled, forcing draft update:', embedId);

        if (!editor || editor.isDestroyed) return;

        // Rebuild originalMarkdown from the now-updated editor state.
        // isConvertingEmbeds is deliberately NOT set — we are reading the document
        // after deletion, not mid-conversion, so the guard must NOT block the update.
        updateOriginalMarkdown(editor);

        // Update content tracking so the send button and fullscreen button hide/show correctly.
        hasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
        // Keep the text-change guard in sync so the next legitimate editor update
        // doesn't incorrectly think text hasn't changed.
        lastEditorUpdateText = editor.getText();

        // Force a draft save (or deletion) even though getText() may not have changed.
        // triggerSaveDraft is debounced — it will read the editor state at fire time.
        if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
    }

    function findProjectMentionById(mentionId: string): { node: ProseMirrorNode; pos: number } | null {
        if (!editor || editor.isDestroyed) return null;
        let found: { node: ProseMirrorNode; pos: number } | null = null;
        editor.state.doc.descendants((node: ProseMirrorNode, pos: number) => {
            if (found) return false;
            if (node.type.name !== 'genericMention') return true;
            if (node.attrs?.mentionId === mentionId && isProjectMentionType(node.attrs?.mentionType)) {
                found = { node, pos };
                return false;
            }
            return true;
        });
        return found;
    }

    function toggleProjectMentionAccess(chip: HTMLElement) {
        if (!editor || editor.isDestroyed) return;
        const mentionElement = chip.closest('[data-type="generic-mention"]') as HTMLElement | null;
        const mentionId = mentionElement?.getAttribute('data-mention-id');
        if (!mentionId) return;

        const found = findProjectMentionById(mentionId);
        if (!found) return;

        const currentMode: ProjectMentionAccessMode = found.node.attrs.projectAccessMode === 'read_write' ? 'read_write' : 'read';
        const nextMode: ProjectMentionAccessMode = currentMode === 'read_write' ? 'read' : 'read_write';
        const mentionType = found.node.attrs.mentionType as ProjectMentionResult['type'];
        const mentionSyntax = buildProjectMentionSyntax(
            mentionType,
            String(found.node.attrs.projectId),
            nextMode,
            typeof found.node.attrs.projectPath === 'string' ? found.node.attrs.projectPath : undefined,
            typeof found.node.attrs.projectSourceId === 'string' ? found.node.attrs.projectSourceId : undefined,
        );

        editor.view.dispatch(
            editor.state.tr.setNodeMarkup(found.pos, undefined, {
                ...found.node.attrs,
                projectAccessMode: nextMode,
                mentionSyntax,
            }),
        );
        updateOriginalMarkdown(editor);
        hasContent = !isContentEmptyExceptMention(editor);
        refreshDraftPreviewState(editor);
        lastEditorUpdateText = editor.getText();
        if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
        editor.commands.focus('end');
    }

    function handleMessageWrapperClick(event: MouseEvent) {
        const target = event.target as HTMLElement;
        const preservesComposerFocus = target.closest('[data-preserve-composer-focus="true"]');
        const opensSeparateSurface = showMaps || showSketch || target.closest('[data-testid="composer-model-name"]');
        // Send owns its focus lifecycle: rejected sends explicitly restore the
        // editor, while accepted empty sends collapse it. A queued refocus from
        // this generic control handler would run after the send's focus snapshot
        // and look like a newer user focus during an asynchronous submission.
        const sendsMessage = target.closest('[data-action="send-message"], .minimized-send-button');
        const attachmentControl = target.closest('[data-testid="composer-attachment-menu-button"], [data-testid="composer-attachment-menu"]');
        // Attachment controls own the keyboard handoff. Refocusing from their
        // bubbling click can reopen the keyboard over the native picker.
        if (preservesComposerFocus && !opensSeparateSurface && !sendsMessage && !attachmentControl && !nativeAttachmentPickerOpen) {
            if (restoreEditorFocusTimer) clearTimeout(restoreEditorFocusTimer);
            const editorAtClick = editor;
            const chatIdAtClick = currentChatId;
            restoreEditorFocusTimer = setTimeout(() => {
                restoreEditorFocusTimer = null;
                if (!nativeAttachmentPickerOpen && editor === editorAtClick && currentChatId === chatIdAtClick && editorAtClick && !editorAtClick.isDestroyed) {
                    // TipTap commands.focus queues another animation-frame focus;
                    // synchronous DOM focus cannot escape a later picker handoff.
                    editorAtClick.view.focus();
                }
            }, 0);
        }

        const chip = target.closest('[data-testid="project-access-chip"]') as HTMLElement | null;
        if (!chip) return;
        event.preventDefault();
        event.stopPropagation();
        toggleProjectMentionAccess(chip);
    }

    function handleMessageWrapperKeyDown(event: KeyboardEvent) {
        if (event.key === 'Escape' && document.querySelector('.unified-embed-fullscreen-overlay')) return;
        if (event.target === editor?.view.dom || editor?.view.dom.contains(event.target as Node)) {
            if (event.key === 'Escape' && visibleGhostSuggestion) {
                event.preventDefault();
                dismissGhostSuggestion();
                return;
            }
            if (event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && visibleGhostSuggestion) {
                event.preventDefault();
                acceptGhostSuggestion();
                return;
            }
        }
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const chip = (event.target as HTMLElement).closest('[data-testid="project-access-chip"]') as HTMLElement | null;
        if (!chip) return;
        event.preventDefault();
        event.stopPropagation();
        toggleProjectMentionAccess(chip);
    }

    function handleMessageWrapperFocusIn(event: FocusEvent) {
        const target = event.target as HTMLElement;
        if (!target.closest('[data-preserve-composer-focus="true"]')) return;
        // Keep the compact Send button mounted through its click. Promoting it to
        // ActionButtons on focus replaces the target between pointerdown and click.
        if (target.closest('.minimized-send-button')) return;
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        isMessageFieldFocused = true;
        isFocused = true;
    }

    /**
     * Prevent blur when clicking on UI elements within the message input wrapper
     * This allows users to click on action buttons and other controls without losing focus
     * Also ensures clicks on the editor itself maintain focus properly
     */
    function handleMessageWrapperMouseDown(event: MouseEvent) {
        const target = event.target as HTMLElement;

        if (startNewChatOnClick) {
            event.preventDefault();
            return;
        }
        
        // When MapsView is open, its overlay sits inside .message-field and contains
        // its own interactive elements (search input, buttons, map).
        // Do NOT steal focus from them — let clicks inside the maps overlay pass through
        // naturally so the search input and other controls are reachable.
        if (showMaps && target.closest('.maps-overlay')) {
            console.debug('[MessageInput] Click inside MapsView overlay, skipping editor focus logic');
            return;
        }
        
        // Recording keeps a compact height and the full composer width while
        // the overlay owns text entry.
        if (target.closest('[data-record-audio-trigger="true"], [data-testid="record-audio-button"]')) {
            event.preventDefault();
            prepareEditorForRecording();
            return;
        }

        // Allow blur for interactive elements like buttons (outside suggestions)
        // But check if it's a suggestion button - those should maintain editor focus
        const isSuggestionButton = target.closest('.suggestion-item');
        const preservesComposerFocus = target.closest('[data-preserve-composer-focus="true"]');
        if (preservesComposerFocus) {
            if (target.closest('[data-testid="composer-model-name"]')) return;
            preserveComposerFocusOnNextBlur = true;
            if (preserveComposerFocusResetTimer) clearTimeout(preserveComposerFocusResetTimer);
            preserveComposerFocusResetTimer = setTimeout(() => {
                preserveComposerFocusOnNextBlur = false;
                preserveComposerFocusResetTimer = null;
            }, 0);
            return;
        }
        if ((target.closest('button') || target.closest('[role="button"]')) && !isSuggestionButton) {
            console.debug('[MessageInput] Click on button detected, allowing default behavior');
            return;
        }
        // A tap is explicit focus intent, even before mount settling finishes.
        isInitialMount = false;
        
        // If clicking on the editor itself, ensure it gets focus
        if (editor?.view.dom.contains(target)) {
            if (blurTimeoutId) {
                clearTimeout(blurTimeoutId);
                blurTimeoutId = null;
            }
            // While dictation is visible, a tap places the caret where the next
            // words go; forcing focus('end') would overwrite the native caret.
            if (editor && !editor.isDestroyed && !editor.isFocused && !recordingShowsDraft) {
                editor.commands.focus('end');
                console.debug('[MessageInput] Ensuring editor focus on editor mousedown');
            }
            isMessageFieldFocused = true;
            isFocused = true;
            return;
        }
        
        // Check if click is within the message-input-wrapper but outside editor
        if (messageInputWrapper?.contains(target) && !editor?.view.dom.contains(target)) {
            // This is a click on the wrapper UI (action buttons area, etc.)
            // Keep the editor focused by preventing default blur
            event.preventDefault();
            console.debug('[MessageInput] Click on wrapper UI detected, keeping editor focused');
            // A restored draft hides TipTap while the field is collapsed. Make
            // the focused state visible before asking the browser to focus it.
            flushSync(() => {
                isMessageFieldFocused = true;
                isFocused = true;
            });
            
            // Re-focus the editor
            if (editor && !editor.isDestroyed) {
                editor.commands.focus('end');
                // TipTap schedules DOM focus for the next animation frame. The
                // pointer default was prevented above, so focus the visible
                // view now or immediate typing goes to the page.
                editor.view.focus();
            }
        }
    }

    function handleStartNewChatPlaceholderClick(event: MouseEvent) {
        if (!startNewChatOnClick) return;
        event.preventDefault();
        event.stopPropagation();
        dispatch('startNewChat');
    }

    // --- UI Update Functions ---
    function updateHeight() {
        if (!messageInputWrapper) return;
        if (suppressHeightChangeDispatch || isFullscreen) return;
        const currentHeight = messageInputWrapper.offsetHeight;
        if (currentHeight !== previousHeight) {
            previousHeight = currentHeight;
            dispatch('heightchange', { height: currentHeight });
        }
    }
    function checkScrollable() {
        // The compact empty editor can overflow its minimum-height wrapper.
        // Only real draft content, beyond rounding noise, warrants expansion.
        isScrollable = hasSendableDraft && !!scrollableContent
            && scrollableContent.scrollHeight > scrollableContent.clientHeight + 1;
    }

    async function toggleFullscreen() {
        // Serialize toggles so a second click cannot measure an intermediate frame.
        if (suppressHeightChangeDispatch) return;
        const messageField = messageInputWrapper?.querySelector('.message-field') as HTMLElement | null;

        // Keep the existing TipTap selection; focus('end') would move the caret.
        // Overlay controls must retain their own focus instead of opening the keyboard.
        if (!showMaps && !showCamera && !showSketch && !$recordingState.showRecordAudioUI) {
            if (blurTimeoutId) {
                clearTimeout(blurTimeoutId);
                blurTimeoutId = null;
            }
            isMessageFieldFocused = true;
            isFocused = true;
            editor?.commands.focus(undefined, { scrollIntoView: false });
        }
        if (!messageField) {
            isFullscreen = !isFullscreen;
            dispatch('fullscreenToggle', isFullscreen);
            await tick();
            checkScrollable();
            return;
        }

        suppressHeightChangeDispatch = true;
        let animation: Animation | undefined;
        try {
            const firstRect = messageField.getBoundingClientRect();
            const firstRadius = getComputedStyle(messageField).borderRadius;
            // Measure the actual destination, including natural draft height, with
            // CSS transitions disabled. Both directions animate the same geometry;
            // scaling the editor distorts text, controls, and rounded corners.
            panelTransitionOverride = 'transition: none;';
            await tick();
            isFullscreen = !isFullscreen;
            dispatch('fullscreenToggle', isFullscreen);
            await tick();
            const lastRect = messageField.getBoundingClientRect();
            const lastRadius = getComputedStyle(messageField).borderRadius;
            const frame = (rect: DOMRect, borderRadius: string) => ({
                position: 'fixed',
                top: `${rect.top}px`,
                left: `${rect.left}px`,
                right: 'auto',
                bottom: 'auto',
                width: `${rect.width}px`,
                height: `${rect.height}px`,
                minHeight: '0px',
                maxHeight: 'none',
                maxWidth: 'none',
                borderRadius,
                zIndex: '200',
            });
            animation = messageField.animate(
                [frame(firstRect, firstRadius), frame(lastRect, lastRadius)],
                {
                    duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches
                        ? 0 : MESSAGE_FIELD_TRANSITION_DURATION_MS,
                    easing: 'ease-in-out',
                },
            );
            await animation.finished;
            checkScrollable();
        } finally {
            animation?.cancel();
            panelTransitionOverride = null;
            suppressHeightChangeDispatch = false;
            await tick();
            updateHeight();
        }
    }

    // --- Action Handlers (delegating to imported handlers) ---
    // File/Camera/Location handlers remain the same as previous step

    async function handleDrop(event: DragEvent) {
        isDragging = false; // Hide drop overlay when files are dropped
        if (!$authStore.isAuthenticated && event.dataTransfer?.files?.length) {
            setPendingAnonymousFileAttachment(true);
        }
        await handleFileDrop(event, editorElement, editor, $authStore.isAuthenticated);
        tick().then(() => {
            hasContent = editorHasSendableText(editor);
            refreshDraftPreviewState(editor);
            updateEmbedGroupLayouts();
            observeEmbedGroupContainers();
        });
    }
    function handleDragOver(event: DragEvent) {
        isDragging = true; // Show drop overlay when files are dragged over
        handleFileDragOver(event, editorElement);
    }
    function handleDragLeave(event: DragEvent) {
        isDragging = false; // Hide drop overlay when drag leaves
        handleFileDragLeave(event, editorElement);
    }
    async function onFileSelected(event: Event) {
        nativeAttachmentPickerOpen = false;
        const input = event.target as HTMLInputElement;
        if (!$authStore.isAuthenticated && input.files?.length) {
            setPendingAnonymousFileAttachment(true);
        }
        await handleFileSelectedEvent(event, editor, $authStore.isAuthenticated);
        tick().then(() => {
            hasContent = editorHasSendableText(editor);
            refreshDraftPreviewState(editor);
            updateEmbedGroupLayouts();
            observeEmbedGroupContainers();
        });
    }
    function handleCameraClick() {
        // Apple app: its own camera hands over a downscaled photo and keeps it
        // until it is in the composer, so a page iOS reloads meanwhile still gets it.
        if (nativeCameraAvailable()) { void captureWithAppCamera(); return; }
        if (!isDesktop()) openNativeAttachmentPicker(cameraInput); else showCamera = true;
    }

    async function captureWithAppCamera() {
        nativeAttachmentPickerOpen = true;
        editor?.view.dom.blur();
        let photo: NativeCameraPhoto | null = null;
        try {
            photo = await nativeCameraCapture();
        } catch (error) {
            console.warn('[MessageInput] App camera unavailable:', error instanceof Error ? error.message : 'unknown');
        } finally {
            nativeAttachmentPickerOpen = false;
        }
        if (photo) await addAppCameraPhoto(photo);
    }

    const appCameraPhotoIdsAdded = new Set<string>();
    async function addAppCameraPhoto(photo: NativeCameraPhoto) {
        if (!editor || appCameraPhotoIdsAdded.has(photo.id)) return;
        appCameraPhotoIdsAdded.add(photo.id);
        const file = nativeCameraPhotoFile(photo);
        console.info('[MessageInput] App camera photo added:', { kilobytes: Math.round(file.size / 1024) });
        await insertImage(editor, file, false, undefined, undefined, $authStore.isAuthenticated);
        hasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
        tick().then(() => {
            updateEmbedGroupLayouts();
            observeEmbedGroupContainers();
        });
        await nativeCameraPhotoConsumed(photo.id);
    }

    /** A photo taken before the page was reloaded (the app kept it). */
    async function restoreAppCameraPhoto() {
        const photo = await nativePendingCameraPhoto();
        if (photo) await addAppCameraPhoto(photo);
    }

    function openNativeAttachmentPicker(input: HTMLInputElement) {
        if (!input) return;
        if (restoreEditorFocusTimer) clearTimeout(restoreEditorFocusTimer);
        restoreEditorFocusTimer = null;
        nativeAttachmentPickerOpen = true;
        // Dismiss text entry before handing control to the OS without collapsing
        // the composer or scheduling focus that reopens the keyboard on return.
        editor?.view.dom.blur();
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && messageInputWrapper?.contains(activeElement)) {
            activeElement.blur();
        }
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        // Stay within this user gesture: deferring click loses iOS picker access.
        input.click();
    }

    function handleQuickAttachment() {
        if (!isDesktop()) handleCameraClick(); else handleFileSelect();
    }
    /**
     * Handle a photo captured from the CameraView (desktop webcam overlay).
     * Routes through insertImage — same embed pipeline as file picker uploads.
     * The previewUrl is an object URL for the resized preview blob; insertImage
     * will call resizeImage internally when only previewUrl (no originalUrl) is given,
     * so we skip the redundant blob URL and let it generate fresh URLs from the file.
     */
    async function handlePhotoCaptured(event: CustomEvent<{ blob: Blob, previewUrl?: string }>) {
        const { blob } = event.detail;
        // Use the blob's MIME type to preserve PNG/JPEG/HEIC from native camera
        const mimeType = blob.type || 'image/jpeg';
        const ext = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : 'jpg';
        const file = new File([blob], `camera_${Date.now()}.${ext}`, { type: mimeType });
        showCamera = false;
        await tick();
        // isRecording=false: camera photos are not recordings; isAuthenticated controls upload path
        await insertImage(editor, file, false, undefined, undefined, $authStore.isAuthenticated);
        hasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
        tick().then(() => {
            updateEmbedGroupLayouts();
            observeEmbedGroupContainers();
        });
    }
    /* VIDEO RECORDING DISABLED — re-enable when video upload support is added.
     * To re-enable:
     *   1. Uncomment this function.
     *   2. Re-add `on:videorecorded={handleVideoRecorded}` to <CameraView> in the template.
     *   3. Restore `video/*` in the cameraInput accept attribute.
     *
     * async function handleVideoRecorded(event: CustomEvent<{ blob: Blob, duration: string }>) {
     *     const { blob, duration } = event.detail;
     *     const mimeType = blob.type || 'video/webm';
     *     const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
     *     const file = new File([blob], `camera_${Date.now()}.${ext}`, { type: mimeType });
     *     showCamera = false;
     *     await tick();
     *     await insertVideo(editor, file, duration, false);
     *     hasContent = true;
     *     tick().then(() => {
     *         updateEmbedGroupLayouts();
     *         observeEmbedGroupContainers();
     *     });
     * }
     */
    type RecordingDiagnosticContext = NonNullable<typeof recordingContext> | null;

    function recordRecordingDiagnostic(event: string, context: RecordingDiagnosticContext, reason?: string) {
        if (typeof window === 'undefined') return;
        try {
            if (!sessionStorage.getItem(E2E_LOG_FORWARDING_SESSION_KEY)) return;
            const draftId = get(draftEditorUIState).currentChatId ?? null;
            const diagnosticsWindow = window as typeof window & {
                __openmatesAudioRecordingDiagnostics?: Array<Record<string, unknown>>;
            };
            diagnosticsWindow.__openmatesAudioRecordingDiagnostics = [
                ...(diagnosticsWindow.__openmatesAudioRecordingDiagnostics ?? []),
                {
                    event,
                    reason,
                    contextPresent: !!context,
                    sameContext: recordingContext === context,
                    generationMatch: context?.generation === recordingDraftGeneration,
                    editorSame: context?.editor === editor,
                    editorAlive: !!context?.editor && !context.editor.isDestroyed,
                    chatIdEqual: !!context && currentChatId === context.chatId,
                    chatIdEqualsDraftId: !!context && currentChatId === context.draftChatId,
                    draftStateIdEqualsContext: !!context && draftId === context.draftChatId,
                    contextChatIdPresent: !!context?.chatId,
                    contextDraftIdPresent: !!context?.draftChatId,
                    currentChatIdPresent: !!currentChatId,
                    draftStateIdPresent: !!draftId,
                    correctionPending: recordingCorrectionPending,
                    realtimeAssigned: !!context?.realtime,
                    editorFocused: !!context?.editor && document.activeElement === context.editor.view.dom,
                    authenticated: $authStore.isAuthenticated,
                },
            ].slice(-80);
        } catch {
            // Diagnostics must never affect recording or correction.
        }
    }

    function invalidateRecordingContext(reason: string = 'unspecified') {
        recordRecordingDiagnostic('invalidate', recordingContext, reason);
        recordingDraftGeneration += 1;
        recordingCorrectionPending = false;
        recordingLayoutPending = false;
        recordingStartedWithDraft = false;
        const context = recordingContext;
        recordingContext = null;
        context?.releaseEmptyDraftProtection();
        context?.resolveOverlayRemoved();
        context?.live.destroy();
        context?.realtime?.cancel();
    }

    function captureRecordingContext() {
        invalidateRecordingContext('new-recording');
        cancelKeepsDraftOpenEditor = null;
        if (!editor || editor.isDestroyed) return;
        const activeEditor = editor;
        recordingHasLiveText = false;
        let resolveOverlayRemoved = () => {};
        const overlayRemoved = new Promise<void>((resolve) => { resolveOverlayRemoved = resolve; });
        const context = {
            owner: `${$authStore.isAuthenticated}:${$userProfile.user_id ?? ''}:${$activeTeamContext.epoch}`,
            generation: recordingDraftGeneration,
            editor: activeEditor,
            chatId: currentChatId,
            draftChatId: get(draftEditorUIState).currentChatId ?? null,
            // Dictation lands at the editor selection captured here and then
            // follows the caret wherever the user moves it while speaking.
            live: createLiveTranscriptController(activeEditor),
            textAtCapture: activeEditor.getText(),
            realtime: null as AudioRealtimeTranscriptionHandle | null,
            sendRequested: false,
            editorReturned: false,
            overlayRemoved,
            resolveOverlayRemoved,
            releaseEmptyDraftProtection: () => {},
        };
        recordingContext = context;
        context.releaseEmptyDraftProtection = protectEmptyRecordingDraft(activeEditor, context.chatId, () =>
            recordingContext === context && context.generation === recordingDraftGeneration &&
            editor === activeEditor && !activeEditor.isDestroyed && currentChatId === context.chatId,
        );
        recordRecordingDiagnostic('capture', context);
    }

    // Saving the first text draft may assign its local chat ID after the mic is
    // pressed. It is still the same editor and draft, so keep the recorded caret.
    // The draft service marks this exact ID only when it creates that local chat.
    onMount(() => draftEditorUIState.subscribe((state) => {
        const context = recordingContext;
        if (!context || context.draftChatId || context.editor !== editor || editor.isDestroyed) return;
        if (context.chatId && state.currentChatId === context.chatId && currentChatId === context.chatId) {
            context.draftChatId = context.chatId;
            recordRecordingDiagnostic('adopt-same-chat-draft-id', context);
            return;
        }
        const createdId = state.newlyCreatedChatIdToSelect;
        if (!createdId || context.chatId ||
            (currentChatId && currentChatId !== createdId)) return;
        context.draftChatId = createdId;
        recordRecordingDiagnostic('adopt-created-draft-id', context);
    }));

    function isCurrentRecordingContext(context: NonNullable<typeof recordingContext>) {
        const current = recordingContext === context &&
            context.owner === `${$authStore.isAuthenticated}:${$userProfile.user_id ?? ''}:${$activeTeamContext.epoch}` &&
            context.generation === recordingDraftGeneration &&
            editor === context.editor && !editor.isDestroyed &&
            (currentChatId === context.chatId ||
                (context.chatId === undefined && currentChatId === context.draftChatId)) &&
            (get(draftEditorUIState).currentChatId ?? null) === context.draftChatId;
        recordRecordingDiagnostic(current ? 'context-current' : 'context-stale', context);
        return current;
    }

    function returnEditorAfterRecording(context: NonNullable<typeof recordingContext>) {
        if (context.editorReturned || !context.realtime || context.sendRequested ||
            !$authStore.isAuthenticated || !context.live.hasText()) return;
        // Once there is a draft to edit, keep trailing words at their original
        // dictated range and return control of the caret to the user.
        context.editorReturned = true;
        isMessageFieldFocused = true;
        isFocused = true;
        void tick().then(() => {
            if (isCurrentRecordingContext(context) && !context.sendRequested) context.editor.view.focus();
        });
    }

    // contract-test: direct surface=gui.web assertions=message-input.audio.live-editor-transcript
    function handleLiveTranscript(event: CustomEvent<{ transcript: string }>) {
        const context = recordingContext;
        if (!context || !isCurrentRecordingContext(context)) return;
        if (!context.live.apply(event.detail.transcript, !context.editorReturned)) return;
        recordingHasLiveText = true;
        returnEditorAfterRecording(context);
        scheduleLivePIIDetection(context.editor);
    }

    function scheduleLivePIIDetection(targetEditor: Editor) {
        if (livePIIDetectionTimer) return;
        livePIIDetectionTimer = setTimeout(() => {
            livePIIDetectionTimer = null;
            if (editor === targetEditor && !targetEditor.isDestroyed) void runPIIDetectionImmediate(targetEditor);
        }, LIVE_PII_DETECTION_INTERVAL_MS);
    }

    /** Recording drafts persist once dictation is reconciled, not on every streamed word. */
    function recordingDefersDraftSave(targetEditor: Editor): boolean {
        const context = recordingContext;
        return !!context && context.editor === targetEditor &&
            (targetEditor.isEmpty || context.live.hasText());
    }

    // Set by a cancel that keeps the existing draft open; read by the close
    // cleanups that follow so they do not dismiss (and park) the draft.
    let cancelKeepsDraftOpenEditor: Editor | null = null;

    function handleRecordingCancelled() {
        const context = recordingContext;
        let keepDraftOpen = false;
        if (context && isCurrentRecordingContext(context)) {
            context.live.discard();
            // Cancelling a pending correction (after Finish) removes only the
            // dictated words; the user's existing draft stays open for editing,
            // as on a correction failure, instead of collapsing the composer.
            keepDraftOpen = !!context.realtime && !context.sendRequested && !context.editor.isEmpty;
            invalidateRecordingContext('recording-cancelled');
            // Only text typed during the recording needs persisting; an unchanged
            // draft is already saved and must not be re-saved as a new draft.
            if (!queuedEdit && !context.editor.isEmpty && context.editor.getText() !== context.textAtCapture) {
                triggerSaveDraft(currentChatId, context.editor);
            }
        } else {
            invalidateRecordingContext('recording-cancelled');
        }
        // RecordAudio follows 'cancel' with 'close'; both run the cleanup, and
        // the second one no longer sees the (invalidated) context.
        cancelKeepsDraftOpenEditor = keepDraftOpen && context ? context.editor : null;
        handleStopRecordingCleanup();
    }

    function handleRecordingSendRequested() {
        const context = recordingContext;
        if (!context || !isCurrentRecordingContext(context)) return;
        context.sendRequested = true;
        isMessageFieldFocused = false;
        isFocused = true;
    }

    // contract-test: direct surface=gui.web assertions=message-input.audio.editable-transcript
    async function handleAudioRecorded(event: CustomEvent<{ realtime?: AudioRealtimeTranscriptionHandle }>) {
        const overlayAtRecording = recordAudioComponent;
        const context = recordingContext;
        const realtime = event.detail.realtime;
        recordRecordingDiagnostic('audio-recorded', context, realtime ? 'realtime-present' : 'realtime-absent');
        if (!context || !isCurrentRecordingContext(context) || !realtime) {
            realtime?.cancel();
            if (context && isCurrentRecordingContext(context)) notificationStore.error($text('common.try_again'));
            invalidateRecordingContext('audio-recorded-guard');
            void overlayAtRecording?.completeSend();
            return;
        }
        context.realtime = realtime;
        recordingCorrectionPending = true;
        context.live.setProcessing(true);
        recordRecordingDiagnostic('correction-pending', context);

        // Associate billing with the draft without creating an audio file or embed.
        if ($authStore.isAuthenticated) {
            let chatIdForRecording = currentChatId ?? context.draftChatId;
            if (!chatIdForRecording) {
                chatIdForRecording = crypto.randomUUID();
                draftEditorUIState.update((state) => ({ ...state, currentChatId: chatIdForRecording }));
                context.draftChatId = chatIdForRecording;
                recordRecordingDiagnostic('assign-recording-draft-id', context);
            }
            if (!currentChatId) markChatIdAsDraftAudio(chatIdForRecording);
            realtime.setChatId(chatIdForRecording);
        }

        try {
            returnEditorAfterRecording(context);
            const result = await realtime.correction;
            recordRecordingDiagnostic('correction-arrived', context);
            if (!isCurrentRecordingContext(context)) return;
            const transcript = result.transcript.trim();
            if (!transcript && !context.live.hasText()) throw new Error('Empty recording transcript');
            context.live.setProcessing(false);
            // One untouched dictation segment becomes the corrected text. Text
            // the user redirected or edited while speaking stays as arranged.
            const outcome = transcript ? context.live.applyCorrection(transcript, context.editorReturned) : 'kept';
            recordRecordingDiagnostic('transcript-inserted', context, outcome);
            hasContent = editorHasSendableText(context.editor);
            refreshDraftPreviewState(context.editor);
            lastEditorUpdateText = context.editor.getText();
            if (context.sendRequested) {
                // Keep the compact overlay and full width through normal send
                // preparation; it closes only after the submission is admitted.
                const chatAtSend = currentChatId;
                context.realtime = null;
                recordingCorrectionPending = false;
                let accepted: boolean | void;
                try {
                    accepted = await handleSendMessage();
                } finally {
                    await overlayAtRecording?.completeSend();
                }
                if (!accepted && editor === context.editor && !editor.isDestroyed && currentChatId === chatAtSend) {
                    isMessageFieldFocused = true;
                    isFocused = true;
                    await tick();
                    if (editor === context.editor && !editor.isDestroyed && currentChatId === chatAtSend) editor.view.focus();
                }
                return;
            }
            await context.overlayRemoved;
            recordRecordingDiagnostic('post-frame', context);
            if (!isCurrentRecordingContext(context)) return;
            if (!context.editorReturned) context.editor.view.focus();
            recordRecordingDiagnostic('focus-restored', context);
            if (!queuedEdit) triggerSaveDraft(currentChatId, context.editor);
        } catch (error) {
            if (isCurrentRecordingContext(context)) {
                if (!(error instanceof AnonymousTranscriptionUsageError)) console.error('[MessageInput] Recording transcription failed:', error);
                void showTranscriptionError(error);
                context.live.setProcessing(false);
                if (error instanceof AnonymousTranscriptionUsageError && error.signupRequired) {
                    context.live.discard();
                } else if (context.live.hasText()) {
                    // A failed completion cannot send, but already streamed
                    // words from this recording stay editable in the draft.
                    await context.overlayRemoved;
                    if (isCurrentRecordingContext(context) && !queuedEdit) {
                        triggerSaveDraft(currentChatId, context.editor);
                    }
                }
            }
        } finally {
            if (!$authStore.isAuthenticated) void refreshAnonymousFreeUsageStatus();
            // Context switches and failed admission must also release this
            // recording's retained overlay, never a newer component instance.
            if (context.sendRequested) await overlayAtRecording?.completeSend();
            if (recordingContext === context) {
                context.realtime = null;
                invalidateRecordingContext('correction-finished');
            }
        }
    }

    async function showTranscriptionError(error: unknown) {
        if (!$authStore.isAuthenticated && error instanceof AnonymousTranscriptionUsageError && error.signupRequired) {
            const availability = await refreshAnonymousFreeUsageStatus();
            if (availability?.can_send_text === false) markAnonymousFreeUsageExhausted(availability.reason ?? error.code);
            notificationStore.addNotificationWithOptions('warning', {
                message: $text('chat.anonymous_free_usage.daily_credits_exhausted'),
                actionLabel: $text('signup.sign_up'),
                duration: 10000,
                dedupeKey: 'anonymous-daily-credits-exhausted',
                onAction: openGuestAccountEntry,
            });
        } else {
            notificationStore.error($text('common.try_again'));
        }
    }

    $effect(() => {
        const owner = `${$authStore.isAuthenticated}:${$userProfile.user_id ?? ''}:${$activeTeamContext.epoch}`;
        if (recordingContext && recordingContext.owner !== owner) {
            untrack(() => {
                invalidateRecordingContext('recording-owner-changed');
                stopRecordingForVoiceCall();
            });
        }
    });
    function handleLocationClick() { showMaps = true; }

    /** Open the sketch canvas overlay. */
    function handleSketchClick() {
        showSketch = true;
    }

    /**
     * Handle sketch captured from SketchView.
     * Converts the canvas PNG Blob to a File and passes it to insertImage(),
     * same pipeline as camera photo capture.
     *
     * Future: when sketch embed type is implemented, also save the raw canvas
     * ImageData / SVG path data as a "sketch" embed so the user can re-open
     * and edit the drawing later.
     */
    async function handleSketchCaptured(event: CustomEvent<{ blob: Blob }>) {
        const { blob } = event.detail;
        const file = new File([blob], `sketch_${Date.now()}.jpg`, { type: 'image/jpeg' });
        showSketch = false;
        await tick();
        await insertImage(editor, file, false, undefined, undefined, $authStore.isAuthenticated);
        hasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
        tick().then(() => {
            updateEmbedGroupLayouts();
            observeEmbedGroupContainers();
        });
    }

    async function handleLocationSelected(event: CustomEvent<{ type: string; attrs: Record<string, unknown> }>) {
        showMaps = false;
        await tick();
        if (editor.isEmpty) { editor.commands.setContent(getInitialContent()); await tick(); }

        const previewData = event.detail;
        if (!previewData?.attrs) return;

        // insertMap() stores the location data in EmbedStore and inserts the embed node.
        // The embed node is serialized on send as {"type":"location","embed_id":"..."}
        // which the backend uses to inject location context into the LLM prompt.
        await insertMap(editor, previewData);
        hasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
    }
    /**
     * Determines whether the currently selected embed supports "Paste as text".
     *
     * Returns true for text-based embeds only:
     * - Website embeds (menuType === 'web' or node.type === 'website'/'web')
     * - Video URL embeds (isYouTube or node.attrs.type === 'video')
     * - Code/text embeds (node.attrs.type starts with 'code')
     * - Recording embeds that have a completed transcript
     *
     * Never shows for image, PDF, location, or other binary embeds.
     */
    let showPasteAsText = $derived((() => {
        if (!selectedNode) return false;
        const attrs = selectedNode.node?.attrs ?? {};
        const nodeTypeName: string = selectedNode.node?.type?.name ?? '';

        // Website or YouTube video URL embeds: menuType === 'web' or isYouTube flag
        if (menuType === 'web' || attrs.isYouTube) return true;

        // Any embed with a type attribute of 'video' (non-YouTube video URLs)
        if (attrs.type === 'video') return true;

        // Code or text embeds (pasted text or code files)
        // type is 'code-code' for pasted code, or nodeTypeName may reflect other types
        if (typeof attrs.type === 'string' && attrs.type.startsWith('code')) return true;

        // Recording embeds: only show when transcript is available (status === 'finished')
        if (attrs.type === 'recording' && attrs.status === 'finished' && attrs.transcript) return true;

        // Suppress linting warning about unused variable
        void nodeTypeName;

        return false;
    })());

    /**
     * Extracts plain text from a text-based embed node.
     *
     * - Website/video URL: returns the URL string
     * - Code embed with preview: returns inline code from node.attrs.code
     * - Code embed with embed: fetches from EmbedStore and returns the code content
     * - Recording: returns the transcript text
     *
     * Returns null if the text cannot be determined.
     */
    async function getEmbedTextContent(node: ProseMirrorNode): Promise<string | null> {
        const attrs = node.attrs ?? {};

        // Recording embed: use the transcript directly
        if (attrs.type === 'recording') {
            return (attrs.transcript as string) || null;
        }

        // Website or video URL embed: return the URL
        if (menuType === 'web' || attrs.isYouTube || attrs.type === 'video' || attrs.type === 'website') {
            if (attrs.isYouTube && attrs.videoId) {
                return `https://www.youtube.com/watch?v=${attrs.videoId}`;
            }
            return (attrs.url as string) || (attrs.src as string) || null;
        }

        // Code embed: return inline code (preview mode) or fetch from EmbedStore
        if (typeof attrs.type === 'string' && attrs.type.startsWith('code')) {
            // Preview mode: code is stored inline in the node attributes
            const contentRef = attrs.contentRef as string | null;
            if (contentRef?.startsWith('preview:code:') && attrs.code) {
                return attrs.code as string;
            }
            // Authenticated mode: fetch from EmbedStore by contentRef
            if (contentRef?.startsWith('embed:')) {
                try {
                    const embedData = await embedStore.get(contentRef);
                    if (typeof embedData === 'string') return null;
                    if (embedData) {
                        // TOON-decoded data has a 'code' or 'content' field
                        return (embedData.code as string) || (embedData.content as string) || null;
                    }
                } catch (err) {
                    console.error('[MessageInput] Failed to fetch embed text content from EmbedStore:', err);
                }
            }
        }

        return null;
    }

    /**
     * Handle "Paste as text" action from the PressAndHoldMenu.
     *
     * Extracts the text content from the selected embed, deletes the embed node
     * (including its server/IndexedDB records), and inserts the plain text at
     * the same position in the message input.
     */
    async function handlePasteAsText() {
        if (!selectedNode || !editor || editor.isDestroyed) {
            showMenu = false;
            isMenuInteraction = false;
            selectedNode = null;
            selectedEmbedId = null;
            return;
        }

        const { node, pos } = selectedNode;
        const attrs = node.attrs ?? {};

        try {
            // Extract text content before deleting the embed
            const textContent = await getEmbedTextContent(node);

            if (!textContent) {
                console.warn('[MessageInput] Paste as text: no text content found for embed', attrs);
                showMenu = false;
                isMenuInteraction = false;
                selectedNode = null;
                selectedEmbedId = null;
                return;
            }

            console.info('[MessageInput] Paste as text: replacing embed with text', {
                type: attrs.type,
                textLength: textContent.length
            });

            // For web / video URL embeds: add the URL to the ignore list so that
            // detectClosedUrls does not immediately re-convert it back to an embed on
            // the next editor update cycle (e.g. when the user presses Space or types
            // another character after the restored URL).
            if (menuType === 'web' || attrs.isYouTube || attrs.type === 'video' || attrs.type === 'website') {
                const urlToIgnore = textContent.trim();
                if (urlToIgnore) {
                    ignoredEmbedUrls = new Set([...ignoredEmbedUrls, urlToIgnore]);
                    console.debug('[MessageInput] Added URL to ignoredEmbedUrls:', urlToIgnore);
                }
            }

            // For recording embeds, delete the server-side audio file (same as delete action)
            if (attrs.type === 'recording') {
                if (attrs.id) {
                    const { cancelUpload: cancelUp } = await import('./embedHandlers');
                    cancelUp(attrs.id);
                }
                if (attrs.id && (attrs.uploadEmbedId || attrs.id)) {
                    const { deleteDraftEmbed } = await import('./embedHandlers');
                    deleteDraftEmbed(attrs.uploadEmbedId ?? attrs.id);
                }
            }

            // For code embeds in EmbedStore, we don't need to explicitly delete —
            // they will be garbage collected as draft embeds are not tied to sent messages.
            // However for consistency, if there's an uploadEmbedId, delete from server.
            if (typeof attrs.type === 'string' && attrs.type.startsWith('code')) {
                if (attrs.id) {
                    const { cancelUpload: cancelUp } = await import('./embedHandlers');
                    cancelUp(attrs.id);
                }
            }

            // Delete the embed node from the editor
            editor
                .chain()
                .focus()
                .deleteRange({ from: pos, to: pos + node.nodeSize })
                .run();

            // Insert the text at the same position (the deletion shifted content,
            // so we use the same pos which now points to where the embed was)
            // Use insertContentAt to place the text exactly where the embed was
            editor.commands.insertContentAt(pos, textContent);

            await tick();
            hasContent = !isContentEmptyExceptMention(editor);
            refreshDraftPreviewState(editor);

            // Rebuild originalMarkdown so the draft reflects the text replacement
            updateOriginalMarkdown(editor);
            lastEditorUpdateText = editor.getText();
            if (!queuedEdit) triggerSaveDraft(currentChatId, editor);

            console.debug('[MessageInput] Paste as text: embed replaced with text successfully');
        } catch (err) {
            console.error('[MessageInput] Paste as text failed:', err);
        } finally {
            showMenu = false;
            isMenuInteraction = false;
            selectedNode = null;
            selectedEmbedId = null;
        }
    }

    async function handleMenuAction(action: string) {
        if (action === 'pasteastext') {
            await handlePasteAsText();
            return;
        }
        await handleMenuActionTrigger(action, selectedNode, editor, dispatch, selectedEmbedId);
        showMenu = false; isMenuInteraction = false; selectedNode = null; selectedEmbedId = null;
        if (action === 'delete') {
            await tick();
            hasContent = editorHasSendableText(editor);
            refreshDraftPreviewState(editor);
            // Rebuild originalMarkdown from the updated editor state and force a draft save.
            // The textActuallyChanged guard in handleEditorUpdate skips triggerSaveDraft when
            // getText() doesn't change (e.g. editor had only an embed with no text). Without
            // this, the draft preview in the sidebar still shows "[Image]" / "[PDF]" after
            // the embed is removed via the context menu.
            updateOriginalMarkdown(editor);
            lastEditorUpdateText = editor.getText();
            if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
        }
    }
    function handleFileSelect() {
        if (!$authStore.isAuthenticated) {
            void handleSignUpClick();
            return;
        }
        openNativeAttachmentPicker(fileInput);
    }
    /**
     * Handle the global embedUploadFinished event dispatched by embedHandlers.ts
     * when an upload/transcription/processing step completes or errors out.
     *
     * This is the trigger for the deferred-send path:
     *   1. Find the pending send that was waiting for this embed (across ALL chats).
     *   2. Mark the embed as finished in pendingUploadStore.
     *   3. If all blocking embeds are done, execute the deferred send using
     *      executeDeferredSend() — which reconstructs markdown from the snapshotted
     *      editor JSON + EmbedStore data. No live TipTap editor is needed.
     *
     * IMPORTANT: This handler works globally — the user may have navigated to a
     * different chat. The deferred send fires regardless of which chat is active.
     */
    async function handleEmbedUploadFinished(event: CustomEvent) {
        const { embedId, uploadEmbedId, status } = event.detail as {
            embedId: string;
            uploadEmbedId?: string;
            status: string;
        };
        if (!embedId) return;
        if (status === 'processing' && uploadEmbedId) {
            currentDraftPdfUploadEmbedIds.add(uploadEmbedId);
        }
        if (editor && !editor.isDestroyed) {
            editor.state.doc.descendants((node) => {
                if (node.type.name !== 'embed' || node.attrs.id !== embedId) return true;
                if (node.attrs.type === 'pdf' && typeof node.attrs.uploadEmbedId === 'string') {
                    currentDraftPdfUploadEmbedIds.add(node.attrs.uploadEmbedId);
                }
                return false;
            });
        }

        // PDF upload completion changes only embed node attrs, not plain text.
        // handleEditorUpdate intentionally ignores selection/attrs-only updates, so
        // force-save the draft here or a later server echo can restore prompt-only
        // content and drop the newly attached PDF card. New-chat composers can keep
        // their generated draft UUID only in draftEditorUIState until first send.
        const draftChatIdForSave = currentChatId ?? get(draftEditorUIState).currentChatId ?? null;
        if (editor && !editor.isDestroyed && draftChatIdForSave && !queuedEdit) {
            refreshDraftPreviewState(editor);
            updateOriginalMarkdown(editor);
            await flushSaveDraft(editor, draftChatIdForSave);
        }

        // Find which chat this embed belongs to (searches ALL pending sends across all chats)
        const found = findPendingSendByEmbedId(embedId);
        if (!found) return; // Not waiting on any deferred send

        const { chatId, context } = found;

        if (status === 'error') {
            markEmbedError(chatId, embedId);
            console.warn(`[MessageInput] Embed ${embedId.slice(-6)} errored — deferred send for chat ${chatId.slice(-6)} blocked`);
            return;
        }

        // Mark finished and check if the pending send is now ready
        const updatedCtx = markEmbedFinished(chatId, embedId);
        if (!updatedCtx) return;

        // Only auto-dispatch if all blocking embeds are done
        const readyCtx = getReadyPendingSend(chatId);
        if (!readyCtx || readyCtx.pendingId !== context.pendingId) return;

        console.info(
            `[MessageInput] All uploads finished for deferred send ${readyCtx.pendingId} in chat ${chatId.slice(-6)} — executing deferred send`
        );

        if (isWebPIIModelSupported()) {
            await executePendingSendWithPrivacyRetry(readyCtx);
            return;
        }

        // Remove from store before firing to prevent double-dispatch
        removePendingSend(chatId, readyCtx.pendingId);

        // Execute the deferred send. This does NOT need the live editor — it
        // reconstructs markdown from the snapshotted editor JSON + EmbedStore data.
        try {
            const { executeDeferredSend } = await import('./handlers/sendHandlers');
            await executeDeferredSend(readyCtx);
        } catch (err) {
            console.error(
                `[MessageInput] executeDeferredSend failed for chat ${chatId.slice(-6)}:`,
                err
            );
        }
    }

    type CustomSendMessageEvent = CustomEvent<{ testMockMarker?: string }>;
    type E2ESendServerContentOverride = { testMockMarker: string };

    function getE2EServerContentOverride(event?: Event): E2ESendServerContentOverride | undefined {
        if (!(event instanceof CustomEvent)) return undefined;
        const testMockMarker = (event as CustomSendMessageEvent).detail?.testMockMarker;
        if (typeof testMockMarker !== 'string' || testMockMarker.trim().length === 0) return undefined;

        try {
            const rawE2EState = sessionStorage.getItem(E2E_LOG_FORWARDING_SESSION_KEY);
            if (!rawE2EState) return undefined;
            const parsedState = JSON.parse(rawE2EState) as { runId?: unknown; token?: unknown };
            if (typeof parsedState.runId !== 'string' || typeof parsedState.token !== 'string') {
                return undefined;
            }
        } catch {
            return undefined;
        }

        return { testMockMarker };
    }

    function finishQueuedEdit(): void {
        const edit = queuedEdit;
        if (!edit) return;
        queuedEditEntryGeneration += 1;
        invalidateRecordingContext('queued-edit-finished');
        queuedEdit = null;
        if (!editor || editor.isDestroyed || currentChatId !== edit.chatId) return;
        editor.setEditable(true);
        editor.commands.setContent(edit.draftSnapshot, { emitUpdate: false });
        lastEditorUpdateText = editor.getText();
        hasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
        updateOriginalMarkdown(editor);
        if (hasContent) editor.commands.focus('end');
    }

    export async function beginQueuedEdit(message: Message): Promise<void> {
        if (!editor || editor.isDestroyed || message.chat_id !== currentChatId ||
            message.role !== 'user' || message.status !== 'queued' || !message.queue_revision || !message.queue_mode ||
            typeof message.content !== 'string' || queuedEdit?.busy) return;
        invalidateRecordingContext('queued-edit-started');
        const entryEditor = editor;
        const entryGeneration = ++queuedEditEntryGeneration;
        // Start the ordinary draft flush while the editor still holds that draft.
        // Installing the busy edit below must happen before the first await so a
        // fast Send cannot take the ordinary new-message path.
        let draftFlush: Promise<boolean> | undefined;
        try {
            if (!queuedEdit) {
                syncTextOnlyDomToEditorBeforeDraftSave(entryEditor);
                draftFlush = flushSaveDraftAndWaitForIdle(entryEditor, message.chat_id);
            }
        } catch {
            notificationStore.error($text('chats.queued_followup.unavailable'));
            return;
        }
        // A later cross-device draft revision may replace this snapshot below.
        const draftSnapshot = queuedEdit?.draftSnapshot ?? entryEditor.getJSON();
        const draftVersion = queuedEdit?.draftVersion ?? get(draftEditorUIState).currentUserDraftVersion;
        invalidateRecordingContext('queued-edit-replaced');
        queuedEdit = {
            chatId: message.chat_id,
            messageId: message.message_id,
            revision: message.queue_revision,
            originalEditorJson: '',
            draftSnapshot,
            draftVersion,
            busy: true,
            error: null,
        };
        entryEditor.setEditable(false);
        let flushed = true;
        try {
            if (draftFlush) flushed = await draftFlush;
        } catch (error) {
            console.warn('[MessageInput] Queued edit draft flush threw; continuing with the in-memory draft snapshot', { reason: 'draft_flush_threw', error });
            flushed = false;
        }
        const flushDisposition = queuedEditFlushDisposition({
            flushed,
            editorStillCurrent: editor === entryEditor && !entryEditor.isDestroyed,
            chatStillCurrent: currentChatId === message.chat_id,
        });
        if (flushDisposition.action === 'abort') {
            if (entryGeneration === queuedEditEntryGeneration && queuedEdit?.messageId === message.message_id) {
                finishQueuedEdit();
                notificationStore.error($text('chats.queued_followup.unavailable'));
            }
            return;
        }
        if (flushDisposition.action === 'continue-unpersisted') {
            console.warn('[MessageInput] Queued edit entered without persisting the composer draft; Cancel restores the in-memory snapshot', { reason: flushDisposition.reason });
        }
        if (entryGeneration !== queuedEditEntryGeneration || editor !== entryEditor || entryEditor.isDestroyed ||
            currentChatId !== message.chat_id || queuedEdit?.messageId !== message.message_id) return;
        const visibleContent = restorePIIInText(message.content, message.pii_mappings ?? []);
        entryEditor.commands.setContent(parse_message(visibleContent, 'write', { unifiedParsingEnabled: true }), { emitUpdate: false });
        lastEditorUpdateText = entryEditor.getText();
        hasContent = editorHasSendableText(entryEditor);
        refreshDraftPreviewState(entryEditor);
        // Expand the composer while Edit is still busy/read-only. TipTap's
        // commands.focus('end') schedules a later animation-frame DOM focus;
        // it can reset a selection made by an immediate replacement and append
        // the new text to the old queued text. Focus the rendered editor view
        // synchronously before allowing input instead.
        isInitialMount = false;
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        isMessageFieldFocused = true;
        isFocused = true;
        await tick();
        if (entryGeneration !== queuedEditEntryGeneration || editor !== entryEditor || entryEditor.isDestroyed ||
            currentChatId !== message.chat_id || queuedEdit?.messageId !== message.message_id) return;
        entryEditor.commands.setTextSelection(entryEditor.state.doc.content.size);
        entryEditor.setEditable(true);
        entryEditor.view.focus();
        queuedEdit = { ...queuedEdit, originalEditorJson: JSON.stringify(entryEditor.getJSON()), busy: false };
    }

    async function sendQueuedEdit(): Promise<void> {
        const edit = queuedEdit;
        if (!edit || edit.busy || !editor || editor.isDestroyed) return;
        if (!editorHasSendableText(editor) && !editorHasEmbedContent(editor)) {
            queuedEdit = { ...edit, error: $text('chats.queued_followup.unavailable') };
            return;
        }
        if (JSON.stringify(editor.getJSON()) === edit.originalEditorJson) {
            finishQueuedEdit();
            return;
        }
        const contentSnapshot = editor.getJSON();
        queuedEdit = { ...edit, busy: true, error: null };
        editor.setEditable(false);
        try {
            const revision = await prepareQueuedMessageRevision(contentSnapshot, new Set(piiExclusions),
              new Set([...ignoredEmbedUrls,
                ...restoredAppsWorkspaceDraftUrls(edit.chatId, tipTapToCanonicalMarkdown(contentSnapshot))]));
            await chatSyncService.reviseQueuedMessage({
                chatId: edit.chatId,
                messageId: edit.messageId,
                expectedRevision: edit.revision,
                content: revision.content,
                piiMappings: revision.piiMappings,
            });
            finishQueuedEdit();
        } catch (error) {
            const reason = error instanceof Error ? error.message : '';
            const isConflict = /revision|changed|started|missing|not.queued|conflict/i.test(reason);
            if (queuedEdit?.messageId === edit.messageId) {
                queuedEdit = { ...queuedEdit, busy: false, error: $text(isConflict
                    ? 'chats.queued_followup.conflict'
                    : 'chats.queued_followup.unavailable') };
            }
            if (editor && !editor.isDestroyed) editor.setEditable(true);
        }
    }

    onMount(() => {
        const markQueuedEditStale = (event: Event) => {
            const detail = (event as CustomEvent<{ chat_id?: string; message_id?: string; queue_revision?: number }>).detail;
            const edit = queuedEdit;
            if (!edit || edit.busy || detail.chat_id !== edit.chatId || detail.message_id !== edit.messageId) return;
            if (detail.queue_revision !== undefined && detail.queue_revision <= edit.revision) return;
            queuedEdit = { ...edit, error: $text('chats.queued_followup.conflict') };
        };
        chatSyncService.addEventListener('queuedMessageUpdated', markQueuedEditStale);
        chatSyncService.addEventListener('queuedMessageStarted', markQueuedEditStale);
        return () => {
            chatSyncService.removeEventListener('queuedMessageUpdated', markQueuedEditStale);
            chatSyncService.removeEventListener('queuedMessageStarted', markQueuedEditStale);
        };
    });

    async function handleSendMessage(event?: Event) {
        const documentAtClick = editor && !editor.isDestroyed ? tipTapToCanonicalMarkdown(editor.getJSON()) : '';
        const releaseDraftUrlsAtClick = captureAppsWorkspaceDraftUrlCleanup(currentChatId, documentAtClick);
        const ignoredUrlsAtClick = new Set([...ignoredEmbedUrls,
          ...restoredAppsWorkspaceDraftUrls(currentChatId, documentAtClick)]);
        if (recordingCorrectionPending) return;
        if (callOwnsComposer) {
            if (!plainCallTextOnly() || queuedEdit) {
                notificationStore.error($text('voicecall.unsupported_content'));
                return;
            }
            if ($voiceCallController.status !== 'live') {
                notificationStore.error($text('voicecall.connecting'));
                return;
            }
            const chatId = currentChatId;
            const submittedEditor = editor;
            const submittedText = submittedEditor?.getText().trim() ?? '';
            const submittedDocument = submittedEditor?.state.doc;
            if (!chatId || !submittedText || sendClickInProgress) return;
            if (submittedText.length > 8_000) {
                notificationStore.error($text('voicecall.text_too_long'));
                return;
            }
            sendClickInProgress = true;
            try {
                const pasted = lastPastedCallText.length > 0 && submittedText.includes(lastPastedCallText);
                console.info('[VoiceCall] Call text submit', { length: submittedText.length, pastedLength: lastPastedCallText.length, pasted });
                const accepted = await voiceCallController.submitText(chatId, submittedText, { pasted });
                if (!accepted) throw new Error('Call transport unavailable');
                if (editor === submittedEditor && currentChatId === chatId && submittedEditor.getText().trim() === submittedText) {
                    // Like an ordinary send, the sent text's saved draft goes too; otherwise
                    // it comes back in the composer when the chat is reopened during the call.
                    if (submittedEditor && submittedDocument && submittedEditor.state.doc === submittedDocument) {
                        await clearCurrentDraft({ editor: submittedEditor, document: submittedDocument, chatId });
                    }
                    await clearMessageField(false, false);
                }
            } catch {
                notificationStore.error($text('voicecall.connection_lost'));
            } finally {
                sendClickInProgress = false;
            }
            return;
        }
        if (queuedEdit) {
            await sendQueuedEdit();
            return;
        }
        // Guard: if there's no content, do nothing (handles edge cases where button
        // is visible but editor is actually empty).
        const editorHasContent = editorHasSendableText(editor);
        const editorHasEmbed = editor && !editor.isDestroyed ? editorHasEmbedContent(editor) : false;
        if (!hasSendableDraft && !editorHasContent && !editorHasEmbed) return;

        if (buildDraftPreviewState(editor).hasSignupRequiredEmbed) {
            setPendingAnonymousFileAttachment(true);
            console.warn('[MessageInput] Blocked send for local-only file preview that still requires signup/upload');
            return;
        }

        // Signed out without guest access the composer shows Sign up / Log in, never
        // a Send; a send arriving here anyway (Enter key) opens that same path.
        if (!$authStore.isAuthenticated && guestComposerState?.kind === 'account') {
            handleSignUpClick();
            return;
        }

        // Defer the send while paste→code-embed creation is in flight. Firing
        // now would read originalMarkdown before the embed reference is appended,
        // producing a broken or empty message (OPE-377). The .finally() handler
        // in the paste path will re-invoke handleSendMessage() once the last
        // pending embed resolves.
        if (pendingPasteEmbedCount > 0) {
            sendRequestedWhilePending = true;
            return;
        }
        if (sendClickInProgress) return;
        sendClickInProgress = true;
        if (get(authStore).isAuthenticated && !get(userProfile).user_id) await waitForSendOwner(authStore, userProfile);
        const focusGenerationAtSend = editorFocusGeneration;
        const modelOwner = {
            generation: modelSelectionRestoreGeneration,
            userId: $userProfile.user_id,
            chatId: currentChatId,
            draftChatId: get(draftEditorUIState).currentChatId,
            teamId: get(activeTeamId),
            editor,
            settled: modelSelectionSettled,
            selection: modelSelection,
            wasReady: modelSelectionReady,
        };
        const firstTurnContextAtClick = firstTurnSendContext;
        const focusedProjectChatAtClick = projectFocusChatForSendPreparation({
            chatId: currentChatId, focusId: activeFocusId, projectName: activeProjectFocusName,
            deactivating: focusPillDeactivating,
        });
        invalidateRecordingContext('send');
        // Project mention authority belongs to the exact document the user saw
        // when pressing Send. Later awaits can rebind or restore the composer.
        const projectFocusDocumentAtSendRequest = editor && !editor.isDestroyed
            ? editor.getJSON()
            : undefined;

        // Parsing can create local code/document previews synchronously. Wait for
        // their EmbedStore entries and node refs before handleSend snapshots the
        // editor; a failed upgrade must leave the draft available for retry.
        const editorAtPreviewWait = editor;
        const chatIdAtPreviewWait = currentChatId;
        let previewsReady = false;
        try {
            if (editorAtPreviewWait && !editorAtPreviewWait.isDestroyed) {
                flushHeavyParsing(editorAtPreviewWait);
                previewsReady = editorHasEmbedContent(editorAtPreviewWait)
                    ? await waitForCodeDocPreviewUpgrades(editorAtPreviewWait)
                    : true;
            }
        } catch (error) {
            console.error('[MessageInput] Failed to prepare code/document preview for send:', error);
        }
        if (editor !== editorAtPreviewWait || currentChatId !== chatIdAtPreviewWait) {
            sendClickInProgress = false;
            return;
        }
        if (!previewsReady || !editorAtPreviewWait || editorAtPreviewWait.isDestroyed) {
            console.error('[MessageInput] Code/document preview is not stored; keeping draft unsent');
            notificationStore.error($text('common.try_again'));
            sendClickInProgress = false;
            hasContent = !isContentEmptyExceptMention(editor);
            refreshDraftPreviewState(editor);
            if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
            vibrateMessageField();
            return;
        }

        // Nothing is replaced unseen: a match the user has not seen highlighted
        // stops this send, becomes a visible highlight, and the draft stays intact.
        try {
            if (await blockSendForUnseenPII(editorAtPreviewWait)) {
                sendClickInProgress = false;
                hasContent = !isContentEmptyExceptMention(editor);
                refreshDraftPreviewState(editor);
                vibrateMessageField();
                return false;
            }
        } catch (error) {
            // The send path below runs its own privacy scan and blocks on failure.
            console.warn('[MessageInput] Send-time privacy check failed; the send scan decides', (error as Error)?.name);
        }

        // Hide the send button immediately on first press — this is the primary
        // mechanism preventing double-sends. The button disappears before any async
        // work begins, so subsequent taps have no button to press. Keep the
        // editor document intact until the send is accepted.
        hasContent = false;
        draftPreviewParts = EMPTY_DRAFT_PREVIEW_PARTS;
        // The composer collapses and drops focus (and the iOS keyboard) right
        // at Send, not after the send pipeline: a rejected send restores it.
        const composerStateAtSend = collapseComposerForSend();

        // Heavy parsing was flushed before waiting for preview persistence.
        const draftStateBeforeSend = get(draftEditorUIState);
        const pendingNewChatId = currentChatId ?? draftStateBeforeSend.currentChatId ?? null;
        if (pendingNewChatId) {
            cancelledNewChatSendIds.delete(pendingNewChatId);
        }
        pendingNewChatDraftRestore = isNewChatContext && editor && !editor.isDestroyed
            ? {
                chatId: pendingNewChatId,
                text: editor.getText(),
                preserveChatId: preserveChatIdOnNewChatCancellation,
            }
            : null;
        // Anonymous sends use a direct local request, not the cancellable WebSocket AI task lifecycle.
        // Do not show the optimistic stop button because no aiTaskStarted/aiTaskEnded events will arrive.
        const awaitsAITask = shouldAwaitAITaskStart({
            authenticated: $authStore.isAuthenticated,
            teamId: get(activeTeamId),
            invokesTeamAI: isTeamAIInvocation(editor?.getText() ?? ''),
        });
        if (awaitsAITask) {
            awaitingAITaskStart = true;
            cancelRequestedWhileAwaiting = false;
            if (awaitingAITaskTimeoutId) {
                clearTimeout(awaitingAITaskTimeoutId);
            }
            // If the backend never starts a task (e.g., network issues), don't leave stop button stuck
            awaitingAITaskTimeoutId = setTimeout(() => {
                if (awaitingAITaskStart && !activeAITaskId) {
                    console.warn('[MessageInput] Timed out waiting for AI task to start; hiding stop button');
                    awaitingAITaskStart = false;
                    cancelRequestedWhileAwaiting = false;
                    cancelRequestedChatId = null;
                }
                awaitingAITaskTimeoutId = null;
            }, 15000);
        } else {
            awaitingAITaskStart = false;
            cancelRequestedWhileAwaiting = false;
            cancelRequestedChatId = null;
            if (awaitingAITaskTimeoutId) {
                clearTimeout(awaitingAITaskTimeoutId);
                awaitingAITaskTimeoutId = null;
            }
        }

        // If a draft audio UUID was pre-allocated for this new chat, clear the "unsent draft"
        // marker now that the user is sending. The chat UUID is about to become a real chat,
        // so the usage entry should display under the chat title, not as "Unsent draft".
        if (!currentChatId) {
            if (draftStateBeforeSend.currentChatId) {
                unmarkChatIdAsDraftAudio(draftStateBeforeSend.currentChatId);
            }
        }

        const accepted = await handleSend(
            editor,
            dispatch,
            (value) => {
                hasContent = value;
                refreshDraftPreviewState(editor);
                // The send empties the editor without an update event, so the PII scan
                // never sees the empty text: drop the banner and highlights right here
                // instead of when the server accepts the send. A rejected send restores
                // the draft and rescans it (lastPIIText is reset).
                if (!value && !editor.isDestroyed && editor.isEmpty) clearPIIPreviewState();
            },
            currentChatId,
            piiExclusions, // Pass PII exclusions so excluded matches are not replaced
            false, // sub-chat broadcast is no longer a user option; the old default
            (chatId) => cancelledNewChatSendIds.has(chatId),
            getE2EServerContentOverride(event),
            projectFocusDocumentAtSendRequest,
            {
                // Preserve the first-turn data proof from before preview awaits.
                firstTurnContextAtClick,
                focusedProjectChatAtClick,
                ignoredEmbedUrls: ignoredUrlsAtClick,
                resolveModelSelection: async () => {
                    // A new chat has no saved preference to restore. Keep the
                    // selection visible at this click, including a chosen model.
                    if (!modelOwner.chatId) return modelOwner.selection;
                    const stillOwned = () => {
                        const draftChatIdNow = get(draftEditorUIState).currentChatId;
                        const draftBindingMovedToOtherChat = modelOwner.draftChatId !== draftChatIdNow &&
                            !!draftChatIdNow && draftChatIdNow !== modelOwner.chatId;
                        const changed = [
                            modelOwner.generation !== modelSelectionRestoreGeneration && 'restoreGeneration',
                            modelOwner.userId !== $userProfile.user_id && 'userId',
                            modelOwner.chatId !== currentChatId && 'chatId',
                            // After a reload the draft binding settles onto the send's own chat
                            // (or is released) while this send is in flight; only a binding to
                            // another chat is an owner change.
                            draftBindingMovedToOtherChat && 'draftChatId',
                            modelOwner.teamId !== get(activeTeamId) && 'teamId',
                            modelOwner.editor !== editor && 'editor',
                        ].filter(Boolean);
                        if (changed.length) console.warn('[MessageInput] Send model owner changed:', changed.join(','), { draftAtClick: modelOwner.draftChatId, draftNow: draftChatIdNow, readyAtClick: modelOwner.wasReady });
                        return changed.length === 0;
                    };
                    return resolveSavedModelForAcceptedSend({
                        settled: modelOwner.settled,
                        readyAtClick: modelOwner.wasReady,
                        selectionAtClick: modelOwner.selection,
                        readRestoredSelection: () => modelSelection,
                        stillOwned,
                        recover: (selection) => recoverModelSelection('send', selection, modelOwner.userId!, modelOwner.chatId!),
                    });
                },
            }
        ).catch((error) => {
            console.error('[MessageInput] Send preparation failed:', error);
            vibrateMessageField();
            notificationStore.error($text('enter_message.send_failed'));
            return false;
        });
        sendClickInProgress = false;
        if (!accepted) {
            hasContent = !isContentEmptyExceptMention(editor);
            refreshDraftPreviewState(editor);
            awaitingAITaskStart = false;
            if (awaitingAITaskTimeoutId) clearTimeout(awaitingAITaskTimeoutId);
            awaitingAITaskTimeoutId = null;
            if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
            // The pending editor clear blurs synchronously. After a rejected
            // send restores the draft and controls, restore this editor's DOM
            // focus without a later blur frame stealing it.
            await tick();
            if (editor === editorAtPreviewWait && currentChatId === chatIdAtPreviewWait && !editor.isDestroyed) {
                restoreComposerAfterRejectedSend(composerStateAtSend);
            }
            return false;
        }
        releaseDraftUrlsAtClick();
        // The composer may already contain the next message. Keep its focus and
        // detection state when the previous send finishes in the background.
        if (!shouldDismissComposerAfterSend({
            focusGenerationAtSend,
            currentFocusGeneration: editorFocusGeneration,
            sameOwner: !composerDestroyed && editor === editorAtPreviewWait && !editor.isDestroyed &&
                currentChatId === chatIdAtPreviewWait && $userProfile.user_id === modelOwner.userId &&
                get(activeTeamId) === modelOwner.teamId,
            hasNewDraft: !editor.isDestroyed && inspectDraftContent(editor.getJSON()).hasMeaningfulContent,
        })) return true;
        dismissFocus();
        
        // Clear PII state after sending; a preview still running for the sent
        // text must not bring the banner back.
        clearPIIPreviewState();
        piiExclusions = new Set(); piiKeptMatches = [];
        // Clear the URL ignore list — a new message starts with a clean slate
        ignoredEmbedUrls = new Set();
        return true;
    }

    /**
     * Handle auth CTA button click for non-authenticated users.
     * Saves the current draft message to sessionStorage so it can be restored after signup/login.
     * Clears the editor content after saving to prevent search in new chat suggestions
     */
    /**
     * Open the billing / buy-credits settings panel when a zero-credit authenticated
     * user clicks the "Buy credits" button in the action bar.
     */
    function handleBuyCreditsClick() {
        console.info('[MessageInput] User clicked Buy credits — opening billing/buy-credits settings');
        settingsDeepLink.set('billing/buy-credits');
        panelState.openSettings();
    }

    async function persistModelSelection(selection: ChatModelSelection): Promise<void> {
        modelSelection = selection;
        if (isIncognitoMode) return;
        if (!$authStore.isAuthenticated) return;
        const userId = $userProfile.user_id;
        if (!userId || !currentChatId) {
            pendingNewChatModelSelection = currentChatId
                ? null
                : { selection, draftChatId: get(draftEditorUIState).currentChatId };
            return;
        }
        const selectionChatId = currentChatId;
        const selectionGeneration = modelSelectionRestoreGeneration;
        // The user's choice is known now and is already the composer selection, so
        // a send may use it while the encrypted preference saves. Only a restore
        // (value unknown until read) holds the send, through modelSelectionSettled.
        try {
            const persistedSelection = await chatModelSelectionService.select({
                userId,
                chatId: selectionChatId,
                selection
            });
            if (
                selectionGeneration === modelSelectionRestoreGeneration &&
                $userProfile.user_id === userId &&
                currentChatId === selectionChatId
            ) {
                modelSelection = persistedSelection;
            }
        } catch (error) {
            if (
                selectionGeneration !== modelSelectionRestoreGeneration ||
                $userProfile.user_id !== userId ||
                currentChatId !== selectionChatId
            ) return;
            console.error('[MessageInput] Failed to persist chat model selection:', error);
            notificationStore.error($text('enter_message.model_selector.save_failed'));
        }
    }

    function handleModelSelect(event: CustomEvent<{ selection: string }>): void {
        void persistModelSelection(event.detail.selection);
    }

    function handleModelDetails(event: CustomEvent<{ modelId: string }>): void {
        settingsDeepLink.set(`ai/model/${event.detail.modelId}`);
        panelState.openSettings();
    }

    async function handleSignUpClick() {
        if (!editor || editor.isDestroyed) {
            console.warn('[MessageInput] Cannot save draft for sign-up - editor not available');
            // Still open the auth interface even if draft can't be saved.
            setPendingAnonymousFileAttachment(false);
            openGuestAccountEntry();
            return;
        }

        // Get the current markdown content from the editor
        const editorContent = editor.getJSON();
        const markdown = tipTapToCanonicalMarkdown(editorContent);
        
        // Only save if there's actual content (not just empty or mention)
        if (markdown && markdown.trim().length > 0 && !isContentEmptyExceptMention(editor)) {
            // Save draft to sessionStorage with chat ID and markdown content
            const draftData = {
                chatId: currentChatId || 'new-chat', // Use 'new-chat' if no chat ID
                markdown: markdown,
                timestamp: Date.now()
            };
            
            try {
                sessionStorage.setItem('pendingDraftAfterSignup', JSON.stringify(draftData));
                console.debug('[MessageInput] Saved draft to sessionStorage for restoration after signup:', {
                    chatId: draftData.chatId,
                    markdownLength: markdown.length
                });
            } catch (error) {
                console.error('[MessageInput] Failed to save draft to sessionStorage:', error);
            }
        }

        // Clear the editor content after saving to prevent search in new chat suggestions
        // This ensures that if the user interrupts the signup process, the field is empty
        await clearMessageField(false); // Don't focus after clearing
        originalMarkdown = ''; // Clear markdown tracking
        lastEditorUpdateText = ''; // Reset text-change guard
        hasContent = false; // Update content state
        refreshDraftPreviewState(editor);
        setPendingAnonymousFileAttachment(false);
        
        // Manually dispatch textchange event with empty text to clear liveInputText in ActiveChat
        // This ensures follow-up suggestions show properly when user returns from signup flow
        // The clearMessageField function uses clearContent(false) which doesn't trigger update events
        try {
            dispatch('textchange', { text: '' });
            console.debug('[MessageInput] Dispatched textchange event with empty text to clear liveInputText');
        } catch (err) {
            console.error('[MessageInput] Failed to dispatch textchange event after clearing:', err);
        }
        
        console.debug('[MessageInput] Cleared editor content after saving draft for sign-up');

        openGuestAccountEntry();
    }

    function _handleInsertSpace() {
        if (editor && !editor.isDestroyed) {
            editor.commands.insertContent(' ');
        }
    }

    /**
     * Handle Shift+Enter keyboard shortcut to focus the message input field
     * This is called from the KeyboardShortcuts component when Shift+Enter is pressed
     */
    function handleFocusInput() {
        console.debug('[MessageInput] handleFocusInput called from KeyboardShortcuts');
        
        if (!editor || editor.isDestroyed) {
            console.warn('[MessageInput] handleFocusInput: editor is not available or destroyed');
            return;
        }
        
        try {
            console.info('[MessageInput] Focusing editor due to Shift+Enter shortcut');
            editor.commands.focus('end');
            isMessageFieldFocused = true; // Update UI state
            console.debug('[MessageInput] Editor focused successfully');
        } catch (error) {
            console.error('[MessageInput] Error focusing editor:', error);
        }
    }

    type RecordingShortcutEvent = CustomEvent<{ action: 'start' | 'stop' | 'cancel'; source?: 'keyboard' }>;

    function getKeyboardRecordStartPosition(): { x: number; y: number } {
        const recordButton = messageInputWrapper?.querySelector('[data-testid="record-audio-button"]') as HTMLElement | null;
        const rect = recordButton?.getBoundingClientRect() ?? messageInputWrapper?.getBoundingClientRect();
        if (rect) {
            return {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
            };
        }
        return {
            x: typeof window !== 'undefined' ? window.innerWidth / 2 : 0,
            y: typeof window !== 'undefined' ? window.innerHeight / 2 : 0,
        };
    }

    async function handleRecordingShortcut(event: RecordingShortcutEvent) {
        if (callOwnsAudio) return;
        if (startNewChatOnClick || !editor || editor.isDestroyed) return;

        const action = event.detail.action;
        if (action === 'start') {
            if ($recordingState.isRecordButtonPressed || $recordingState.showRecordAudioUI) return;
            if (!$authStore.isAuthenticated && !await allowGuestMediaStart('dictation')) {
                window.dispatchEvent(new Event('recordingShortcutFinished'));
                return;
            }
            prepareChatForSend({ currentChatId, draftChatId: get(draftEditorUIState).currentChatId });
            prepareEditorForRecording();
            await tick();
            const position = getKeyboardRecordStartPosition();
            const syntheticMouseDown = new MouseEvent('mousedown', {
                button: 0,
                clientX: position.x,
                clientY: position.y,
            });
            await handleRecordMouseDownLogic(syntheticMouseDown);
            if (!$recordingState.showRecordAudioUI) {
                invalidateRecordingContext('keyboard-start-failed');
                focus();
            }
            clearTimeout(keyboardRecordingStartCheckTimer ?? undefined);
            keyboardRecordingStartCheckTimer = setTimeout(() => {
                keyboardRecordingStartCheckTimer = null;
                if (!get(recordingState).showRecordAudioUI) {
                    window.dispatchEvent(new Event('recordingShortcutFinished'));
                }
            }, 250);
            return;
        }

		await tick();
		if (action === 'stop') {
			recordAudioComponent?.stop();
		} else {
			recordAudioComponent?.cancel();
		}
	}

    async function insertCodeRunOutputFollowup(rawOutput: string | undefined) {
        const output = sanitizeText(rawOutput || '').trimEnd();
        if (!editor || editor.isDestroyed || !output.trim()) return;

        try {
            if (!$authStore.isAuthenticated) {
                const embedId = generateUUID();
                editor.commands.insertContent({
                    type: 'embed',
                    attrs: {
                        id: embedId,
                        type: 'code-code',
                        status: 'finished',
                        contentRef: `preview:code:${embedId}`,
                        code: output,
                        language: 'text',
                        filename: 'run-output.txt',
                        lineCount: output.split('\n').length,
                    }
                });
                editor.commands.insertContent(' ');
            } else {
                const embedResult = await createCodeEmbed(output, 'text', 'run-output.txt');
                updateOriginalMarkdown(editor);
                const currentMarkdown = originalMarkdown || '';
                originalMarkdown = currentMarkdown + (currentMarkdown ? '\n' : '') + embedResult.embedReference;
                updateEditorFromMarkdown(editor, originalMarkdown);
            }

            editor.commands.focus('end');
            hasContent = !isContentEmptyExceptMention(editor);
            refreshDraftPreviewState(editor);
            updateOriginalMarkdown(editor);
            lastEditorUpdateText = editor.getText();
            if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
        } catch (error) {
            console.error('[MessageInput] Failed to insert code run output follow-up embed:', error);
        }
    }

    function handleRecordingLayoutChange(event: CustomEvent<{ active: boolean }>) {
        updateRecordingState({ isRecordingActive: event.detail.active });
        tick().then(updateHeight);
    }

    function handleStopRecordingCleanup() {
        recordRecordingDiagnostic('recording-close', recordingContext);
        const context = recordingContext;
        const revealCorrectedDraft = !!context && !context.sendRequested &&
            !!context.realtime && isCurrentRecordingContext(context);
        if (recordingContext && !recordingContext.realtime) invalidateRecordingContext('recording-close-without-realtime');
        clearTimeout(keyboardRecordingStartCheckTimer ?? undefined);
        keyboardRecordingStartCheckTimer = null;
        window.dispatchEvent(new Event('recordingShortcutFinished'));
        recordingLayoutPending = false;
        cleanupRecordingState();
        const keptOpenEditor = cancelKeepsDraftOpenEditor;
        if (keptOpenEditor && editor === keptOpenEditor && !keptOpenEditor.isDestroyed) {
            isMessageFieldFocused = true;
            isFocused = true;
            void tick().then(() => {
                if (cancelKeepsDraftOpenEditor === keptOpenEditor && editor === keptOpenEditor && !keptOpenEditor.isDestroyed) {
                    keptOpenEditor.view.focus();
                }
                cancelKeepsDraftOpenEditor = null;
            });
        } else if (!revealCorrectedDraft || !context?.editorReturned) {
            cancelKeepsDraftOpenEditor = null;
            isMessageFieldFocused = revealCorrectedDraft;
            isFocused = revealCorrectedDraft;
        }
    }

    export function stopRecordingForVoiceCall(): void {
        recordAudioComponent?.cancel();
        handleStopRecordingCleanup();
    }

    async function handleRecordingOverlayRemoved(event: CustomEvent<{ recordingGeneration: number }>) {
        const context = recordingContext;
        if (!context || context.generation !== event.detail.recordingGeneration) return;
        try {
            if (!isCurrentRecordingContext(context)) return;
            // Direct Send keeps the composer collapsed through the overlay outro.
            // Finish still restores the editor for review and editing.
            if (context.sendRequested || context.editorReturned) return;
            // The collapsed composer hides TipTap, so view.focus() cannot work
            // until its expanded DOM has rendered after the overlay outro.
            isMessageFieldFocused = true;
            isFocused = true;
            await tick();
            if (!isCurrentRecordingContext(context)) return;
            context.editor.view.focus();
        } finally {
            // Correction may have arrived before the fade finished. Always
            // release that waiter; its context guard decides whether to apply it.
            context.resolveOverlayRemoved();
        }
    }

    // --- Handlers to bridge ActionButtons events to recordingHandlers ---
    // These now extract the original event from the detail payload
    function prepareEditorForRecording() {
        captureRecordingContext();
        // A recording that begins with a draft shows it immediately; an empty
        // editor expands once the first dictated words stream in.
        recordingStartedWithDraft = !!editor && !editor.isDestroyed &&
            inspectDraftContent(editor.getJSON()).hasMeaningfulContent;
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        if (editor && !editor.isDestroyed) {
            editor.commands.blur();
        }
        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        recordingLayoutPending = true;
        isMessageFieldFocused = false;
        isFocused = true;
        if (isFullscreen && !recordingStartedWithDraft) {
            isFullscreen = false;
            dispatch('fullscreenToggle', false);
        }
    }

    async function onRecordMouseDown(event: CustomEvent<{ originalEvent: MouseEvent }>) {
        if (callOwnsAudio || event.detail.originalEvent.button !== 0) return;
        if (!$authStore.isAuthenticated && !await allowGuestMediaStart('dictation')) return;
        if (callOwnsAudio) return;
        prepareChatForSend({ currentChatId, draftChatId: get(draftEditorUIState).currentChatId });
        prepareEditorForRecording();
        await tick();
        await handleRecordMouseDownLogic(event.detail.originalEvent);
        if (!$recordingState.showRecordAudioUI) {
            invalidateRecordingContext('mouse-start-failed');
            focus();
        }
    }
    async function onRecordMouseUp(_event: CustomEvent<{ originalEvent: MouseEvent }>) {
        // Wait for Svelte to render RecordAudio (bind:this is set after the #if block mounts).
        // If the user releases exactly when the 200ms hold timer fires, showRecordAudioUI
        // becomes true but the DOM update hasn't committed yet, so recordAudioComponent is
        // still undefined. tick() ensures the component ref is available before we call stop().
        await tick();
        handleRecordMouseUpLogic(recordAudioComponent);
    }
    async function onRecordMouseLeave(_event: CustomEvent<{ originalEvent: MouseEvent }>) {
        // When the recording overlay is active, the overlay covers the mic button and
        // the browser fires a synthetic mouseleave. Ignore it — RecordAudio's own
        // document-level listeners handle all stop/cancel logic from this point.
        if ($recordingState.showRecordAudioUI) return;

        // Same tick() reasoning as onRecordMouseUp — component ref may not be set yet.
        await tick();
        handleRecordMouseLeaveLogic(recordAudioComponent);
    }
    async function onRecordTouchStart(event: CustomEvent<{ originalEvent: TouchEvent }>) {
        if (callOwnsAudio) return;
        if (!$authStore.isAuthenticated && !await allowGuestMediaStart('dictation')) return;
        if (callOwnsAudio) return;
        prepareChatForSend({ currentChatId, draftChatId: get(draftEditorUIState).currentChatId });
        prepareEditorForRecording();
        await tick();
        await handleRecordTouchStartLogic(event.detail.originalEvent);
        if (!$recordingState.showRecordAudioUI) {
            invalidateRecordingContext('touch-start-failed');
            focus();
        }
    }
    async function onRecordTouchEnd(_event: CustomEvent<{ originalEvent: TouchEvent }>) {
        // Same tick() reasoning as onRecordMouseUp.
        await tick();
        handleRecordTouchEndLogic(recordAudioComponent);
    }


    // --- Public API ---
    export function focus() {
        if (!editor || editor.isDestroyed) return;
        // Deep links and parent focus actions must bypass mount autofocus suppression.
        isInitialMount = false;

        if (blurTimeoutId) {
            clearTimeout(blurTimeoutId);
            blurTimeoutId = null;
        }
        isMessageFieldFocused = true;
        isFocused = true;
        editor.commands.focus('end');
    }
    type ComposerStateAtSend = { focused: boolean; fullscreen: boolean };

    /** Collapse and blur at Send without saving the outgoing text as a draft. */
    function collapseComposerForSend(): ComposerStateAtSend {
        const state = { focused: isMessageFieldFocused || isFocused, fullscreen: isFullscreen };
        if (restoreEditorFocusTimer) clearTimeout(restoreEditorFocusTimer);
        restoreEditorFocusTimer = null;
        preserveComposerFocusOnNextBlur = false;
        if (preserveComposerFocusResetTimer) clearTimeout(preserveComposerFocusResetTimer);
        preserveComposerFocusResetTimer = null;
        forceDraftActionsVisible = false;
        isFullscreen = false;
        panelTransitionOverride = '';
        isMessageFieldFocused = false;
        isFocused = false;
        showMentionDropdown = false;
        if (editor && !editor.isDestroyed) {
            // view.dom.blur() is synchronous (commands.blur() waits a frame);
            // Safari keeps the keyboard up while a caret range remains.
            editor.view.dom.blur();
            const selection = window.getSelection();
            if (selection?.anchorNode && editor.view.dom.contains(selection.anchorNode)) selection.removeAllRanges();
        }
        const active = document.activeElement;
        if (active instanceof HTMLElement && messageInputWrapper?.contains(active)) active.blur();
        if (blurTimeoutId) clearTimeout(blurTimeoutId);
        blurTimeoutId = null;
        return state;
    }

    /** A rejected send gives the draft back in the layout it was sent from. */
    function restoreComposerAfterRejectedSend(state: ComposerStateAtSend) {
        if (state.fullscreen) isFullscreen = true;
        if (!state.focused || !editor || editor.isDestroyed) return;
        isMessageFieldFocused = true;
        isFocused = true;
        editor.view.focus();
    }

    export function dismissFocus() {
        if (restoreEditorFocusTimer) clearTimeout(restoreEditorFocusTimer);
        restoreEditorFocusTimer = null;
        nativeAttachmentPickerOpen = false;
        if (blurTimeoutId) clearTimeout(blurTimeoutId);
        blurTimeoutId = null;
        preserveComposerFocusOnNextBlur = false;
        if (preserveComposerFocusResetTimer) clearTimeout(preserveComposerFocusResetTimer);
        preserveComposerFocusResetTimer = null;
        forceDraftActionsVisible = false;
        isFullscreen = false;
        panelTransitionOverride = '';
        isMessageFieldFocused = false;
        isFocused = false;
        showMentionDropdown = false;
        editor?.commands.blur();
        if (blurTimeoutId) clearTimeout(blurTimeoutId);
        blurTimeoutId = null;
        const active = document.activeElement;
        if (active instanceof HTMLElement && messageInputWrapper?.contains(active)) active.blur();
        void flushCurrentDraft();
    }
    export function revealDraftActions() {
        forceDraftActionsVisible = true;
        focus();
    }
    export function flushCurrentDraft(): Promise<void> | undefined {
        return flushCurrentEditorDraft(currentChatId);
    }
    /** Commit the live document before its editor is reused by the workspace. */
    export async function flushCurrentDraftLocally(): Promise<boolean> {
        if (!editor || editor.isDestroyed || queuedEdit || sendClickInProgress || !currentChatId) return false;
        if (inspectDraftContent(editor.getJSON()).hasPendingEmbed || recordingContext) return false;
        const chatId = currentChatId;
        if (get(draftEditorUIState).isSwitchingContext) {
            await new Promise<void>((resolve) => {
                let unsubscribe = () => {};
                unsubscribe = draftEditorUIState.subscribe((state) => {
                    if (state.currentChatId !== chatId || !state.isSwitchingContext) {
                        resolve();
                        queueMicrotask(() => unsubscribe());
                    }
                });
            });
        }
        if (!editor || editor.isDestroyed || sendClickInProgress || currentChatId !== chatId) return false;
        syncTextOnlyDomToEditorBeforeDraftSave(editor);
        await flushSaveDraftAndWaitForIdle(editor, chatId);
        if (!editor || editor.isDestroyed || sendClickInProgress || currentChatId !== chatId) return false;
        const state = get(draftEditorUIState);
        // Guest storage can reject writes (for example when its quota is full).
        // An older saved draft is insufficient proof that these edits are safe.
        if (!get(authStore).isAuthenticated) {
            const content = editor.getJSON();
            const saved = loadSessionStorageDraft(chatId);
            const persistenceFailed = inspectDraftContent(content).hasMeaningfulContent
                ? !getAllDraftChatIdsWithDrafts().includes(chatId) || JSON.stringify(saved) !== JSON.stringify(content)
                : saved !== null;
            if (persistenceFailed) {
                draftEditorUIState.update(s => s.currentChatId === chatId
                    ? { ...s, hasUnsavedChanges: true, lastSavedContentMarkdown: null }
                    : s);
                return false;
            }
        }
        return currentChatId === chatId && state.currentChatId === chatId &&
            !state.isSaveInProgress && !state.hasUnsavedChanges && !state.isSwitchingContext;
    }
    /** Submit a public wiki question through the normal encrypted send path without editing the composer. */
    export async function sendPublicQuestion(question: string, article: WikipediaArticleIdentity, targetChatId: string | null): Promise<boolean> {
        if (!$authStore.isAuthenticated || sendClickInProgress || !editor || editor.isDestroyed) return false;
        if (targetChatId && currentChatId !== targetChatId) return false;
        const owner = $userProfile.user_id;
        if (!owner) return false;
        sendClickInProgress = true;
        let questionEditor: Editor | null = null;
        try {
            await flushCurrentEditorDraft(currentChatId);
            let selection = modelSelection;
            const userId = $userProfile.user_id;
            if (userId && targetChatId) selection = await recoverModelSelection('send', selection, userId, targetChatId);
            if (!$authStore.isAuthenticated || $userProfile.user_id !== owner) return false;
            if (targetChatId && currentChatId !== targetChatId) return false;
            let text = `@wikipedia:${article.language}:${article.canonical_title.replace(/ /g, '_')} ${question}`;
            if (selection !== 'auto') {
                const separator = selection.indexOf('/');
                if (separator > 0) text = `@ai-model:${selection.slice(separator + 1)}:${selection.slice(0, separator)} ${text}`;
            }
            questionEditor = new Editor({
                extensions: getEditorExtensions(),
                content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
            });
            // A new chat is selected only after this separate submission is accepted.
            const pendingEvents: Array<{ type: string; detail?: Record<string, unknown> }> = [];
            const questionDispatch = targetChatId ? dispatch : (type: string, detail?: Record<string, unknown>) => {
                pendingEvents.push({ type, detail });
            };
            const accepted = await handleSend(questionEditor, questionDispatch, () => {}, targetChatId || crypto.randomUUID(),
                new Set(), false, () => false, undefined, undefined, { preserveDraft: true });
            if (accepted === true) for (const event of pendingEvents) dispatch(event.type, event.detail);
            return accepted === true;
        } catch { return false; }
        finally { questionEditor?.destroy(); sendClickInProgress = false; }
    }

    export async function sendCurrentMessage(testMockMarker?: string): Promise<void> {
        // The marker only takes effect behind the E2E gate (getE2EServerContentOverride).
        await handleSendMessage(testMockMarker ? new CustomEvent('custom-send-message', { detail: { testMockMarker } }) : undefined);
    }
    export function setSuggestionText(text: string) {
        console.debug('[MessageInput] setSuggestionText called with:', text);
        console.debug('[MessageInput] editor available:', !!editor);
        console.debug('[MessageInput] editor destroyed:', editor?.isDestroyed);
        
        if (editor && !editor.isDestroyed) {
            console.debug('[MessageInput] Inserting suggestion text at cursor position');
            // Insert at cursor position rather than replacing the entire content.
            // This preserves embeds and other content already in the editor.
            // If the editor is empty, focus to the end first so the text lands in
            // the right paragraph; if there's existing content the cursor is already
            // where the user last clicked.
            if (editor.isEmpty) {
                editor.commands.focus('end');
            }
            editor.commands.insertContent(text);
            hasContent = true;
            refreshDraftPreviewState(editor);
            lastEditorUpdateText = editor.getText(); // Sync text-change guard after external content set
            updateOriginalMarkdown(editor);
            if (!queuedEdit) triggerSaveDraft(currentChatId, editor);
            editor.commands.focus('end');
            console.debug('[MessageInput] Suggestion text inserted at cursor successfully');
        } else {
            console.warn('[MessageInput] setSuggestionText: editor not available or destroyed');
        }
    }

    export async function replaceDraftWithPlainText(chatId: string | null, text: string, version: number, shouldPersist = false): Promise<void> {
        if (!editor || editor.isDestroyed) {
            console.warn('[MessageInput] replaceDraftWithPlainText: editor not available or destroyed');
            return;
        }

        if (text.trim().length > 0) {
            editor.commands.setContent({
                type: 'doc',
                content: text.split(/\r?\n/).map((line) => ({
                    type: 'paragraph',
                    content: line.length > 0 ? [{ type: 'text', text: line }] : [],
                })),
            }, { emitUpdate: false });
        } else {
            editor.commands.setContent(getInitialContent(), { emitUpdate: false });
        }
        originalMarkdown = text;
        hasContent = !isContentEmptyExceptMention(editor);
        refreshDraftPreviewState(editor);
        lastEditorUpdateText = editor.getText();
        piiPreviewGeneration += 1;
        detectedPII = [];
        currentPIIDecorations = [];
        lastPIIText = '';
        rebuildDecorationSet(editor);
        draftEditorUIState.update((state) => ({
            ...state,
            currentChatId: chatId,
            currentUserDraftVersion: version,
            hasUnsavedChanges: shouldPersist,
            lastSavedContentMarkdown: shouldPersist ? null : text,
        }));

        if (shouldPersist) {
            if (!queuedEdit) triggerSaveDraft(chatId ?? currentChatId, editor);
        }
    }

    /**
     * Append suggestion text to the editor, adding a newline separator if the
     * editor already has content. Used by NewChatSuggestions for multi-select:
     * clicking multiple suggestion cards combines them into a single prompt.
     */
    export function appendSuggestionText(text: string) {
        if (editor && !editor.isDestroyed) {
            if (!editor.isEmpty) {
                // Existing content — move to end and add a newline before the new text
                editor.commands.focus('end');
                editor.commands.enter();
            } else {
                editor.commands.focus('end');
            }
            editor.commands.insertContent(text);
            hasContent = true;
            refreshDraftPreviewState(editor);
            lastEditorUpdateText = editor.getText();
            updateOriginalMarkdown(editor);
            editor.commands.focus('end');
        } else {
            console.warn('[MessageInput] appendSuggestionText: editor not available or destroyed');
        }
    }

    export function insertUploadedFileReference(file: UploadedFileSearchResult) {
        if (!editor || editor.isDestroyed) {
            console.warn('[MessageInput] insertUploadedFileReference: editor not available or destroyed');
            return;
        }

        editor
            .chain()
            .focus('end')
            .insertContent({
                type: 'embed',
                attrs: {
                    id: file.embedId,
                    type: file.nodeType,
                    status: 'finished',
                    contentRef: file.contentRef,
                    filename: file.title,
                    title: file.title,
                    referenceOnly: true,
                }
            })
            .insertContent(' ')
            .run();

        hasContent = editorHasSendableText(editor);
        refreshDraftPreviewState(editor);
        lastEditorUpdateText = editor.getText();
        updateOriginalMarkdown(editor);
        editor.commands.focus('end');
    }

    export function getTextContent(): string {
        if (editor && !editor.isDestroyed) {
            return editor.getText();
        }
        return '';
    }
    export async function setDraftContent(chatId: string | null, draftContent: Content | null, version: number, shouldFocus: boolean = false) {
        if (recordingContext && chatId !== (recordingContext.chatId ?? recordingContext.draftChatId)) {
            invalidateRecordingContext('draft-chat-changed');
        }
        if (queuedEdit && chatId === queuedEdit.chatId) {
            if (version > queuedEdit.draftVersion) {
                queuedEdit = {
                    ...queuedEdit,
                    draftSnapshot: draftContent ?? getInitialContent(),
                    draftVersion: version,
                };
                draftEditorUIState.update((state) => reconcilePreservedDraftVersion(state, chatId, version));
            }
            return;
        }
        const diagnosticsWindow = window as typeof window & { __openmatesMessageInputDraftDiagnostics?: Array<Record<string, unknown>> };
        const appendMessageInputDiagnostic = (event: string, data: Record<string, unknown> = {}) => {
            diagnosticsWindow.__openmatesMessageInputDraftDiagnostics = [
                ...(diagnosticsWindow.__openmatesMessageInputDraftDiagnostics ?? []),
                { t: Math.round(performance.now()), event, chatId, hasEditor: !!editor && !editor.isDestroyed, version, hasDraftContent: draftContent !== null, ...data },
            ].slice(-20);
        };

        appendMessageInputDiagnostic('setDraftContent-before', {
            textLength: editor && !editor.isDestroyed ? editor.getText().length : 0,
        });

        const draftState = get(draftEditorUIState);
        const draftStateChatId = draftState.currentChatId;
        const isSameOrPendingDraftContext = !draftStateChatId || draftStateChatId === chatId;
        const isActiveComposerContext = !chatId || !currentChatId || currentChatId === chatId;
        const shouldPreserveInFlightEmbed = !!editor && !editor.isDestroyed &&
            incomingDraftOmitsLocalEmbed(editor.getJSON(), draftContent) &&
            (inspectDraftContent(editor.getJSON()).hasPendingEmbed || draftState.hasUnsavedChanges || draftState.isSaveInProgress) &&
            isSameOrPendingDraftContext &&
            isActiveComposerContext;
        const currentEditorMarkdown = editor && !editor.isDestroyed
            ? tipTapToCanonicalMarkdown(editor.getJSON()) : '';
        const incomingMarkdown = draftContent !== null
            ? tipTapToCanonicalMarkdown(draftContent as TipTapDoc) : '';
        const shouldPreserveNewerLocalDraft = !!editor && !editor.isDestroyed && (
            (draftContent !== null && shouldPreserveSameChatDraftRestore(
                chatId, incomingMarkdown, currentEditorMarkdown, draftState,
            )) || shouldPreserveFocusedSameChatDraftRestore({
                activeChatId: currentChatId,
                incomingChatId: chatId,
                draftStateChatId,
                isFocused: editor.isFocused,
                currentMarkdown: currentEditorMarkdown,
                incomingMarkdown,
            })
        );

        if (shouldPreserveNewerLocalDraft) {
            appendMessageInputDiagnostic('setDraftContent-preserve-local-editor', {
                draftStateChatId,
                currentChatId,
                reason: 'newer-local-draft',
            });
            console.debug('[MessageInput] Preserving active editor during delayed draft restore', {
                chatId,
                currentChatId,
                draftStateChatId,
            });
            draftEditorUIState.update((state) => {
                if (state.currentChatId === null && chatId && chatId === currentChatId) {
                    return {
                        ...state,
                        currentChatId: chatId,
                        currentUserDraftVersion: Math.max(state.currentUserDraftVersion, version),
                        hasUnsavedChanges: true,
                    };
                }
                return reconcilePreservedDraftVersion(state, chatId, version);
            });
            if (chatId && editor && !queuedEdit) triggerSaveDraft(chatId, editor);
            return;
        }

        if (shouldPreserveInFlightEmbed) {
            appendMessageInputDiagnostic('setDraftContent-preserve-in-flight-embed', {
                draftStateChatId,
                currentChatId,
            });
            console.debug('[MessageInput] Preserving in-flight embed during delayed empty draft restore', {
                chatId,
                currentChatId,
                draftStateChatId,
            });
        }

        if (shouldPreserveInFlightEmbed) {
            draftEditorUIState.update((state) => ({
                ...state,
                currentChatId: chatId,
                currentUserDraftVersion: Math.max(state.currentUserDraftVersion, version),
                hasUnsavedChanges: true,
            }));
            updateOriginalMarkdown(editor);
            refreshDraftPreviewState(editor);
            if (!queuedEdit) triggerSaveDraft(chatId ?? undefined, editor);
            return;
        }
        if (recordingContext && draftContent !== null &&
            JSON.stringify(editor.getJSON()) !== JSON.stringify(draftContent)) {
            invalidateRecordingContext('draft-content-replaced');
        }
        const draftContentForContext = draftContent as Record<string, unknown> | string | null;

        // CRITICAL: setCurrentChatContext already sets the editor content (to draftContent or initial content)
        // So we don't need to clear it again if draftContent is null - that would trigger unnecessary update events
        // The setCurrentChatContext function handles setting the editor content with emitUpdate: false to prevent triggering saves
        await setDraftServiceCurrentChatContext(chatId, draftContentForContext, version);
        // A newer route selection may have replaced this context during the
        // previous draft flush. Never clean up or apply content to that editor.
        if (get(draftEditorUIState).currentChatId !== chatId) return;

        // Cold-boot chat restore can run while the draft service still points at a
        // stale editor instance. Apply non-empty restored content to this bound
        // MessageInput immediately so the visible editor reflects the active chat.
        if (editor && !editor.isDestroyed && draftContent !== null && !shouldPreserveInFlightEmbed &&
            JSON.stringify(editor.getJSON()) !== JSON.stringify(draftContent)) {
            editor.commands.setContent(draftContent, { emitUpdate: false });
        }
        appendMessageInputDiagnostic('setDraftContent-after-local-apply', {
            textLength: editor && !editor.isDestroyed ? editor.getText().length : 0,
        });
        
        // Reset text-change guard so next editor update processes fully after content swap
        lastEditorUpdateText = editor ? editor.getText() : '';
        
        // Update local state based on the editor content after setCurrentChatContext
        if (editor) {
            // Always update hasContent state based on current editor content
            hasContent = !isContentEmptyExceptMention(editor);
            refreshDraftPreviewState(editor);
            
            // Only update originalMarkdown if there's actual content
            // For demo chats with no draft, we don't want to set originalMarkdown
            if (draftContentForContext !== null) {
                updateOriginalMarkdown(editor); // Update markdown tracking
                draftEditorUIState.update((state) => {
                    if (state.currentChatId !== chatId) return state;
                    return {
                        ...state,
                        lastSavedContentMarkdown: tipTapToCanonicalMarkdown(editor.getJSON()),
                    };
                });
            } else {
                originalMarkdown = ''; // Clear markdown tracking for chats with no draft
            }

            detectedPII = [];
            currentPIIDecorations = [];
            lastPIIText = '';
            rebuildDecorationSet(editor);

            void tick().then(() => {
                if (!editor || editor.isDestroyed || editor.getText().trim().length === 0) return;
                runPIIDetectionImmediate(editor);
            });
            
            // Legacy empty/whitespace drafts are cleared after restoration. The
            // draft service defers this through context-switch protection.
            if (chatId && draftContent !== null && !inspectDraftContent(editor.getJSON()).hasMeaningfulContent) {
                void flushSaveDraft(editor, chatId);
            }

            // Only focus if explicitly requested - default is false to prevent unwanted auto-focus
            // Users should manually click on the input field when they want to type
            if (shouldFocus) {
                editor.commands.focus('end');
                console.debug('[MessageInput] Focused editor after setDraftContent (explicitly requested)');
            } else {
                console.debug('[MessageInput] Skipped focus after setDraftContent (user must click to focus)');
            }
        }
    }
    export function setCurrentChatContext(chatId: string | null, content: Content | null, version: number) {
        setDraftContent(chatId, content, version, false);
    }
    /**
     * Clears the message input field.
     * @param shouldFocus - Whether to focus the editor after clearing
     * @param preserveContext - If true, preserves the current chat context (doesn't delete drafts)
     *                          Used when switching to a chat that has no draft - we just clear the editor
     *                          without deleting the previous chat's draft.
     */
    export async function clearMessageField(shouldFocus: boolean = true, preserveContext: boolean = false) {
        forgetAppsWorkspaceDraftUrls(currentChatId);
        const inputTrace = (window as typeof window & { __savedComposerInputTrace?: Array<Record<string, unknown>> }).__savedComposerInputTrace;
        if (inputTrace) inputTrace.push({ t: Math.round(performance.now()), kind: 'clearMessageField',
            chat: currentChatId, boundChat: get(draftEditorUIState).currentChatId,
            length: editor && !editor.isDestroyed ? editor.getText().length : null,
            liveEdit: currentChatId ? hasLiveUserEditForChat(currentChatId) : false,
            preserveContext });
        invalidateRecordingContext('clear-message-field');
        lastDirectEditOwner = null;
        await clearEditorAndResetDraftState(shouldFocus, preserveContext);
        hasContent = false;
        refreshDraftPreviewState(editor);
        forceDraftActionsVisible = false;
        originalMarkdown = ''; // Clear markdown tracking
        lastEditorUpdateText = ''; // Reset text-change guard so next update processes fully
        ignoredEmbedUrls = new Set(); // Clear the URL ignore list when the field is fully cleared
    }
    export function getOriginalMarkdown(): string {
        // Flush any pending heavy parsing to ensure originalMarkdown is up-to-date
        // before the caller reads it (e.g. before sending a message)
        if (editor && !editor.isDestroyed) {
            flushHeavyParsing(editor);
        }
        return getOriginalMarkdownForSending();
    }
    export function setOriginalMarkdown(markdown: string) {
        originalMarkdown = markdown;
        console.debug('[MessageInput] Set original markdown from draft:', {
            length: markdown.length
        });
    }

    // --- Reactive Calculations using Svelte 5 runes ---
    // When the map overlay is open the field must be tall enough to show the map.
    // We use a fixed height so the editor sits below the map controls and the
    // message-field container grows, making the map fill edge-to-edge.
    // When the map overlay or camera overlay is open, grow the container to a fixed height
    // so the overlay fills edge-to-edge (same as maps). Without this the desktop camera
    // view renders at a tiny default height.
    // These aliases exist so the template references remain unchanged.
    let containerStyle = $derived(
        panelTransitionOverride
            ? `${messagePanelStyle} ${panelTransitionOverride}`
            : messagePanelStyle
    );
    let scrollableStyle = $derived(messagePanelScrollableStyle);
    
    // Convert reactive statement with side effects to $effect
    $effect(() => {
        if (isFullscreen !== undefined && messageInputWrapper) {
            tick().then(updateHeight);
        }
    });

	$effect(() => {
		messageInputPlaceholderOverride.set(
			guestCtaMode && !$authStore.isAuthenticated ? getBasePlaceholderText() : (placeholderText ?? null)
		);
		if (editor && !editor.isDestroyed) {
			editor.setEditable(!startNewChatOnClick);
			editor.view.dispatch(editor.state.tr);
        }

        return () => {
            messageInputPlaceholderOverride.set(null);
        };
    });
    
    // Track when action buttons visibility changes to update height
    $effect(() => {
        if (shouldShowActionButtons !== undefined && messageInputWrapper) {
            // Wait for CSS transition to complete (300ms) then update height
            setTimeout(() => {
                tick().then(updateHeight);
            }, 350); // Slightly longer than CSS transition
        }
    });
    
    // Track previous chat ID to detect changes
    let previousChatId: string | undefined = undefined;
    
    // Reset per-chat PII state when the active composer changes. Draft persistence
    // is owned by setCurrentChatContext(), which flushes before switching context.
    $effect(() => {
        if (currentChatId !== previousChatId && previousChatId !== undefined) {
            invalidateRecordingContext('chat-prop-changed');
            if (queuedEdit && queuedEdit.chatId !== currentChatId) {
                queuedEditEntryGeneration += 1;
                queuedEdit = null;
                if (editor && !editor.isDestroyed) editor.setEditable(!startNewChatOnClick);
            }
            // Reset PII detection state for the new chat.
            // Without this, stale PII matches from the previous chat persist
            // (the "Sensitive data detected" banner stays visible even when the
            // new chat's editor is empty or contains no PII).
            detectedPII = [];
            piiExclusions = new Set(); piiKeptMatches = [];
            currentPIIDecorations = [];
            lastPIIText = '';
            if (piiDebounceTimer) { clearTimeout(piiDebounceTimer); piiDebounceTimer = null; }
        }
        previousChatId = currentChatId;
    });
    
    // Update active AI task status when currentChatId changes using $effect.
    // IMPORTANT: Must call updateActiveAITaskStatus() even when currentChatId is undefined
    // (e.g. when navigating to a new chat) so that stale stop-button state is cleared.
    $effect(() => {
        // Access currentChatId so Svelte tracks it as a dependency
        const _chatId = currentChatId;
        if (chatSyncService) {
            updateActiveAITaskStatus();
        }
    });

    // Check for pending notification reply when chat ID changes.
    // If the user typed a reply in a notification and hit send, the text
    // was stored in pendingNotificationReplyStore. We pick it up here,
    // populate the editor, and focus it so the user can review and send.
    $effect(() => {
        if (currentChatId && editor && !editor.isDestroyed) {
            const rawPendingReply = pendingNotificationReplyStore.consume(currentChatId);
            if (rawPendingReply) {
                const pendingReply = sanitizeText(rawPendingReply);
                console.debug('[MessageInput] Populating editor with pending notification reply:', pendingReply);
                tick().then(() => {
                    if (editor && !editor.isDestroyed) {
                        editor.commands.setContent(`<p>${pendingReply}</p>`);
                        editor.commands.focus('end');
                        hasContent = true;
                        refreshDraftPreviewState(editor);
                    }
                });
            }
        }
    });

    // Watch for edit mode activation. When the user clicks "Edit" on a message,
    // editMessageStore is populated with the message content. We load it into the
    // TipTap editor so the user can modify and re-send.
    $effect(() => {
        const editState = $editMessageStore;
        if (editState && editState.chatId === currentChatId && editor && !editor.isDestroyed) {
            console.debug('[MessageInput] Populating editor with edit message content');
            tick().then(() => {
                if (!editor || editor.isDestroyed) return;
                // Set the markdown content as plain text in a paragraph.
                // The send flow will process it the same as any new message.
                const escapedContent = editState.messageContent
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/\n/g, '<br>');
                editor.commands.setContent(`<p>${escapedContent}</p>`);
                editor.commands.focus('end');
                hasContent = true;
                refreshDraftPreviewState(editor);
            });
        }
    });

    // Cancel edit mode when switching to a different chat
    $effect(() => {
        const _chatId = currentChatId; // track dependency
        const editState = $editMessageStore;
        if (editState && editState.chatId !== currentChatId) {
            cancelEdit();
        }
    });

    // Watch for a pending mention (from suggestion clicks or "Chat with this mate" panel).
    // When pendingMentionStore is set, we insert the mention chip at the START of the
    // editor so it appears before any body text. This is important for suggestion clicks
    // where the body text is already in the editor — placing the @mention first produces
    // "@Travel-Search Show me flights..." instead of "Show me flights...@Travel-Search",
    // which avoids false PII detection (an @mention at the end looks like an email).
    $effect(() => {
        const pendingMention = $pendingMentionStore;
        const mention = typeof pendingMention === 'string' ? pendingMention : pendingMention?.syntax;
        if (mention && editor && !editor.isDestroyed) {
            console.debug('[MessageInput] Inserting pending mention:', mention);
            pendingMentionStore.set(null);
            tick().then(() => {
                if (!editor || editor.isDestroyed) return;
                // Insert at the start so the mention precedes any existing body text.
                editor.commands.focus('start');

                if (typeof pendingMention !== 'string') {
                    editor
                        .chain()
                        .focus()
                        .setGenericMention({
                            mentionType: pendingMention.type,
                            displayName: pendingMention.displayName,
                            mentionSyntax: pendingMention.syntax,
                            mentionId: crypto.randomUUID(),
                            projectId: pendingMention.projectId,
                            projectSourceId: pendingMention.projectSourceId,
                            projectPath: pendingMention.projectPath,
                            projectAccessMode: pendingMention.projectAccessMode,
                            autoInserted: true,
                        })
                        .insertContent(' ')
                        .run();
                    hasContent = true;
                    refreshDraftPreviewState(editor);
                    lastEditorUpdateText = editor.getText();
                    updateOriginalMarkdown(editor);
                    editor.commands.focus('end');
                    return;
                }

                // Parse "@mate:{mateId}" to extract the id
                const mateMatch = mention.match(/^@mate:(.+)$/);
                if (mateMatch) {
                    const mateId = mateMatch[1];
                    const matesById = getMatesById();
                    const mate = matesById[mateId];
                    if (mate) {
                        // Use the same .setMate() path as the mention dropdown for consistent rendering
                        // Capitalise the English name (first search_names entry) as the display name,
                        // matching how mentionSearchService builds mentionDisplayName.
                        const displayName = mate.search_names[0]
                            ? mate.search_names[0].split(' ').map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
                            : mateId;
                        editor
                            .chain()
                            .focus()
                            .setMate({
                                name: mateId,
                                displayName,
                                id: crypto.randomUUID(),
                                colorStart: mate.color_start,
                                colorEnd: mate.color_end,
                                autoInserted: true,
                            })
                            .insertContent(' ')
                            .run();
                } else {
                        // Unknown mate id — fall back to plain text insertion
                        console.warn('[MessageInput] Unknown mate id from pendingMentionStore:', mateId);
                        editor.commands.insertContent(mention + ' ');
                    }
                } else {
                    // Skill, focus mode, or memory-category mention — render as a styled GenericMention chip.
                    // Syntax:
                    // - "@skill:{appId}:{skillId}"
                    // - "@focus:{appId}:{focusModeId}"
                    // - "@memory:{appId}:{memoryCategoryId}:{memoryType}"
                    const skillMatch = mention.match(/^@skill:([^:]+):(.+)$/);
                    const focusMatch = mention.match(/^@focus:([^:]+):(.+)$/);
                    const memoryMatch = mention.match(/^@memory:([^:]+):([^:]+):(.+)$/);
                    // @memory-entry:appId:categoryId:entryId — direct reference to a specific entry
                    const memoryEntryMatch = mention.match(/^@memory-entry:([^:]+):([^:]+):(.+)$/);

                    if (skillMatch || focusMatch || memoryMatch || memoryEntryMatch) {
                        const isSkill = !!skillMatch;
                        const isFocus = !!focusMatch;
                        const isMemoryEntry = !!memoryEntryMatch;
                        const matchGroups = (skillMatch || focusMatch || memoryMatch || memoryEntryMatch)!;
                        const targetAppId = matchGroups[1];
                        const targetItemId = matchGroups[2];
                        const apps = appSkillsStore.getState().apps;
                        const app = apps[targetAppId];

                        if (app) {
                            // Build mentionDisplayName matching mentionSearchService format:
                            // "AppName-ItemName" e.g. "Code-Get-Docs" or "Jobs-Career-Insights"
                            // For memory entries: "AppName-CategoryName-EntryTitle"
                            const capitalizeWords = (s: string) =>
                                s.split('-').map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join('-');
                            const appDisplay = capitalizeWords(targetAppId);
                            const itemDisplay = capitalizeWords(targetItemId.replace(/_/g, '-'));
                            let displayName = `${appDisplay}-${itemDisplay}`;

                            // For memory entries, try to include the entry title
                            if (isMemoryEntry) {
                                const entryId = matchGroups[3];
                                // Look up the personal Memory title by id
                                const found = currentPersonalDocumentMemories().find(
                                    (memory) => memory.id === entryId && memory.app_id === targetAppId && memory.settings_group === targetItemId,
                                );
                                const rawTitle = found?.item_value.title;
                                const entryTitle = typeof rawTitle === 'string' ? rawTitle.trim() : '';
                                if (entryTitle) {
                                    displayName = `${appDisplay}-${itemDisplay}-${capitalizeWords(entryTitle.replace(/\s+/g, '-'))}`;
                                }
                            }

                            // Memories mentions use the dedicated memory gradient,
                            // not the app's icon gradient, for visual consistency with the memory icon style.
                            const isMemory = !!memoryMatch || isMemoryEntry;

                            editor
                                .chain()
                                .focus()
                                .setGenericMention({
                                    mentionType: isSkill ? 'skill' : (isFocus ? 'focus_mode' : (isMemoryEntry ? 'settings_memory_entry' : 'settings_memory')),
                                    displayName,
                                    mentionSyntax: mention,
                                    colorStart: isMemory ? MEMORY_MENTION_GRADIENT.start : app.icon_colorgradient?.start,
                                    colorEnd: isMemory ? MEMORY_MENTION_GRADIENT.end : app.icon_colorgradient?.end,
                                    autoInserted: true,
                                })
                                .insertContent(' ')
                                .run();
                        } else {
                            // App not found in metadata — fall back to plain text
                            console.warn('[MessageInput] Unknown app in pendingMentionStore:', targetAppId);
                            editor.commands.insertContent(mention + ' ');
                        }
                    } else {
                        // Unknown mention format — insert as plain text
                        editor.commands.insertContent(mention + ' ');
                    }
                }

                hasContent = true;
                refreshDraftPreviewState(editor);
                lastEditorUpdateText = editor.getText();
                updateOriginalMarkdown(editor);
                editor.commands.focus('end');
            });
        }
    });

    $effect(() => {
        const rememberText = $pendingRememberMessageStore;
        if (rememberText && editor && !editor.isDestroyed) {
            pendingRememberMessageStore.set(null);
            tick().then(() => {
                if (!editor || editor.isDestroyed) return;
                const currentMarkdown = originalMarkdown || editor.getText().trim();
                originalMarkdown = currentMarkdown
                    ? `${currentMarkdown}\n\n${rememberText}`
                    : rememberText;
                editor.commands.focus('end');
                if (currentMarkdown) {
                    editor.commands.insertContent(`<p></p>${rememberDraftMarkdownToHtml(rememberText)}`);
                } else {
                    editor.commands.setContent(rememberDraftMarkdownToHtml(rememberText), { emitUpdate: false });
                }
                hasContent = true;
                refreshDraftPreviewState(editor);
                lastEditorUpdateText = editor.getText();
                editor.commands.focus('end');
            });
        }
    });
 
</script>
 
<!-- Template -->
<div
    bind:this={messageInputWrapper}
    class="message-input-wrapper"
    class:start-new-chat-only={startNewChatOnClick}
    class:guest-cta-mode={guestCtaMode && !$authStore.isAuthenticated}
    role="none"
    onmousedown={handleMessageWrapperMouseDown}
    onpointerdown={handleMessageWrapperPointerDown}
    onclick={handleMessageWrapperClick}
    onkeydown={handleMessageWrapperKeyDown}
    onfocusin={handleMessageWrapperFocusIn}
    data-action="message-input"
    data-current-chat-id={currentChatId ?? 'new-chat'}
>
    {#if queuedEdit && queuedEdit.chatId === currentChatId}
        <div class="edit-banner queued-edit-banner" data-testid="queued-edit-banner">
            <span class="edit-banner-text">{$text('chats.queued_followup.editing')}</span>
            <button type="button" class="queued-edit-cancel" data-testid="queued-edit-cancel" disabled={queuedEdit.busy} onclick={finishQueuedEdit}>
                {$text('chats.queued_followup.cancel_edit')}
            </button>
        </div>
        {#if queuedEdit.error}
            <p class="queued-edit-error" data-testid="queued-edit-error" role="alert">{queuedEdit.error}</p>
        {/if}
    {/if}
    {#if starterHint}
        <div class="edit-banner" data-testid="starter-hint" role="status">
            <span class="edit-banner-text" style="text-wrap: balance">{$text('enter_message.starter.finish_sentence')}</span>
        </div>
    {/if}
    <!-- Edit mode banner — shown when user is editing a previous message -->
    {#if $editMessageStore && $editMessageStore.chatId === currentChatId}
        <div class="edit-banner">
            <span class="edit-banner-text">
                <span class="clickable-icon icon_modify edit-banner-icon"></span>
                {$text('chats.edit_banner.editing')}
            </span>
            <button
                class="edit-banner-cancel"
                onclick={() => {
                    cancelEdit();
                    if (editor && !editor.isDestroyed) {
                        editor.commands.clearContent();
                        hasContent = false;
                        refreshDraftPreviewState(editor);
                    }
                }}
                aria-label={$text('chats.edit_banner.cancel')}
            >
                <span class="clickable-icon icon_close edit-banner-close-icon"></span>
            </button>
        </div>
    {/if}

    <!-- PII Warning Banner - shown when sensitive data is detected in the input -->
    <PIIWarningBanner
        matches={detectedPII}
        newMatchIds={newPIIIds}
        onUndoAll={handlePIIUndoAll}
    />
    {#if piiMenu}
        <PIIHighlightMenu
            anchor={piiMenu.anchor}
            onKeep={handlePIIMenuKeep}
            onNeverFlag={handlePIIMenuNeverFlag}
            onClose={() => { piiMenu = null; }}
        />
    {/if}
    
    {#if guestComposerState?.kind === 'account' && (shouldShowActionButtons || hasSendableDraft)}
        <GuestAccessReason reason={guestComposerState.reason} />
    {/if}

    {#if showAnonymousTermsReminder}
        <div class="anonymous-terms-reminder" data-testid="anonymous-terms-reminder" transition:fade={{ duration: 160 }}>
            {$text('enter_message.anonymous_terms_reminder_prefix')}
            <a href={externalLinks.legal.terms} target="_blank" rel="noopener noreferrer">
                {$text('signup.terms_of_service')}
            </a>
            {$text('enter_message.anonymous_terms_reminder_connector')}
            <a href={externalLinks.legal.privacyPolicy} target="_blank" rel="noopener noreferrer">
                {$text('signup.privacy_policy')}
            </a>
            {$text('enter_message.anonymous_terms_reminder_suffix')}
        </div>
    {/if}

    <div
        class="message-field canonical-composer {isMessageFieldFocused ? 'focused' : ''} {recordingLayoutActive ? 'recording-active' : ''} {!shouldShowActionButtons && !recordingShowsDraft && !callLiveTranscript ? 'compact' : ''} {callLiveTranscript ? 'call-transcript-active' : ''} {showMaps ? 'maps-open' : ''} {isFullscreen ? 'fullscreen-expanded' : ''} {isDraftPreview ? 'draft-preview' : ''}"
        data-testid="message-field"
        data-focused={isMessageFieldFocused}
        data-editor-ready={!isInitialMount}
        class:drag-over={isDragging}
        class:has-focus-pill={showFocusPill || showIncognitoPill || showIdeaBucketPill}
        class:inline-compact={isInlineCompact}
        class:recording-with-draft={recordingShowsDraft}
        class:placeholder-fading={isPlaceholderFading}
        class:empty-welcome-field={showEmptyInputAffordances}
        class:has-ghost-suggestion={visibleGhostSuggestion}
        style={containerStyle}
        style:--recording-controls-height={inlineCompact ? '48px' : 'var(--composer-compact-height, 60px)'}
        ondragover={handleDragOver}
        ondragleave={handleDragLeave}
        ondrop={handleDrop}
        role="textbox"
        aria-multiline="true"
        tabindex="0"
    >
        {#if startNewChatOnClick}
            <button
                class="start-new-chat-overlay"
                type="button"
                aria-label={placeholderText || 'Click to start a new chat'}
                onclick={handleStartNewChatPlaceholderClick}
            ></button>
        {/if}

        {#if showEmptyInputAffordances && !callOwnsAudio}
			<ComposerIconButton
                class="empty-input-attachment-button"
                testId="composer-attachment-shortcut"
                icon={quickAttachmentUsesCamera ? 'icon_camera' : 'icon_files'}
                insetIcon
                aria-label={$text(quickAttachmentUsesCamera ? 'enter_message.attachments.take_photo' : 'enter_message.attachments.attach_files')}
                onpointerdown={(event) => event.preventDefault()}
                onclick={handleQuickAttachment}
            />
			<ComposerIconButton
				class="empty-input-mic-button"
				icon="icon_recordaudio"
				testId="guest-cta-mic-button"
				data-record-audio-trigger="true"
				aria-label={$text('enter_message.attachments.record_audio')}
				onmousedown={(event) => onRecordMouseDown(new CustomEvent('recordMouseDown', { detail: { originalEvent: event } }))}
				ontouchstart={(event) => onRecordTouchStart(new CustomEvent('recordTouchStart', { detail: { originalEvent: event } }))}
			/>
		{/if}

        <!-- Focus mode pill: shown when a focus mode is active.
             Absolutely positioned at the top of the message-field; the field gets extra
             padding-top (via .has-focus-pill) so text input does not collide with the pill.
             Left side (button) deep-links to focus settings; right side (toggle) deactivates
             after a 1-second timer with undo if the toggle is clicked again within that second. -->
        {#if showFocusPill}
            <div
                class="focus-pill"
                data-testid="focus-pill"
                style="--focus-pill-gradient: var(--color-app-{activeFocusAppId}, linear-gradient(135deg, #5856d6, #a78bfa))"
                transition:fade={{ duration: 200 }}
            >
                <!-- Clickable left side: icon + label → opens focus settings -->
                <button
                    class="focus-pill-body"
                    onclick={handleFocusPillClick}
                    aria-label={$text('embeds.focus_mode.active_banner')}
                >
                    {#if focusPillIconName}
                        <span
                            class="focus-pill-icon"
                            style="--icon-url: var(--icon-url-{focusPillIconName})"
                            aria-hidden="true"
                        ></span>
                    {/if}
                    <!-- A layered focus keeps its own name readable; the Project name shrinks first
                         (focus-modes.project-layering). The title keeps the full identity. -->
                    <span class="focus-pill-label" class:layered={!!(activeProjectFocusName && specialistName)}
                        data-testid="focus-pill-label" title={focusPillLabel}>
                        {#if activeProjectFocusName && specialistName}<span class="focus-pill-base">{activeProjectFocusName}</span><span class="focus-pill-separator">{' | '}</span><span class="focus-pill-layer" data-testid="focus-pill-layer">{specialistName}</span>{:else}{focusPillLabel}{/if}
                    </span>
                    {#if !activeProjectFocusName}
                        <span class="focus-pill-on-text">{$text('embeds.focus_mode.focus_on')}</span>
                    {/if}
                </button>
                <!-- Toggle: click to start 1s deactivation countdown (click again to undo).
                     stopPropagation on the wrapper prevents clicks from reaching the pill-body button. -->
                <div
                    class="focus-pill-toggle"
                    role="button"
                    tabindex="0"
                    onclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); } }}
                >
                    <Toggle
                        checked={!focusPillDeactivating}
                        testId="focus-pill-toggle"
                        on:change={handleFocusPillToggle}
                    />
                </div>
            </div>
        {/if}

        {#if showIdeaBucketPill}
            <div
                class="focus-pill ideabucket-pill"
                data-testid="ideabucket-input-pill"
                transition:fade={{ duration: 200 }}
            >
                <div class="focus-pill-body ideabucket-pill-body" aria-label={$text('chat.ideabucket_input_pill')}>
                    <span class="ideabucket-pill-dot" aria-hidden="true"></span>
                    <span class="focus-pill-label">{$text('chat.ideabucket_input_pill')}</span>
                </div>
            </div>
        {/if}

        <!-- Incognito mode pill: shown when the active chat is an incognito chat.
             Same position and structure as the focus pill. The toggle immediately
             disables incognito mode (no countdown — toggle is a direct on/off switch).
             Uses a fixed dark privacy gradient distinct from category gradients. -->
        {#if showIncognitoPill}
            <div
                class="focus-pill incognito-pill"
                data-testid="incognito-pill"
                transition:fade={{ duration: 200 }}
            >
                <!-- Left side: anonym icon + "Incognito Mode" label (non-interactive display) -->
                <div class="focus-pill-body incognito-pill-body" aria-label={$text('settings.incognito_mode_active')}>
                    <span class="focus-pill-icon incognito-pill-icon" aria-hidden="true"></span>
                    <span class="focus-pill-label">{$text('settings.incognito_mode_active')}</span>
                </div>
                <!-- Toggle: immediately disables incognito mode -->
                <div
                    class="focus-pill-toggle"
                    role="button"
                    tabindex="0"
                    onclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); } }}
                >
                    <Toggle
                        checked={true}
                        on:change={handleIncognitoPillToggle}
                    />
                </div>
            </div>
        {/if}

        <!-- Drop overlay: shown when user drags files over the message field.
             Uses the existing icon_files icon and a localised label. -->
        {#if isDragging}
            <div class="drop-overlay" aria-hidden="true">
                <span class="drop-overlay-icon clickable-icon icon_files"></span>
                <span class="drop-overlay-text">{$text('enter_message.attachments.drop_files')}</span>
            </div>
        {/if}

        <!-- Fullscreen expand button: visible once the draft overflows its scrollable area.
             Keep the collapse button available throughout fullscreen mode.
             Shows icon_fullscreen to expand, icon_minimize to collapse.
             On wide screens (≥1024px), expand breaks the field into the embed panel area.
             On narrow screens, expand grows the field height to 65dvh.
             Hidden when overlays are open — each overlay renders its own maximize button
             in the top-right corner so the button stays visible above the overlay content. -->
        {#if !recordingLayoutActive && !startNewChatOnClick && (isFullscreen || (hasSendableDraft && isScrollable)) && !isDraftPreview && !showCamera && !showSketch && !showMaps}
            <button
                data-testid="message-expand-button"
                class="clickable-icon {isFullscreen ? 'icon_minimize' : 'icon_fullscreen'} fullscreen-button"
                type="button"
                onmousedown={(event) => event.preventDefault()}
                onclick={toggleFullscreen}
                aria-label={isFullscreen ? $text('enter_message.fullscreen.exit_fullscreen') : $text('enter_message.fullscreen.enter_fullscreen')}
                use:tooltip
            ></button>
        {/if}

        <!-- Supported: images, PDFs (authenticated only — server-side OCR pipeline), and code/text files. Extensions mirror isCodeOrTextFile() in utils/fileHelpers.ts. -->
        <input bind:this={fileInput} data-testid="message-file-input" type="file" oncancel={() => nativeAttachmentPickerOpen = false} onchange={onFileSelected} style="display: none" multiple accept="image/*,.pdf,application/pdf,.py,.js,.mjs,.cjs,.ts,.html,.css,.json,.jsonl,.svelte,.java,.cpp,.cc,.cxx,.c,.h,.hpp,.hh,.hxx,.rs,.go,.rb,.php,.swift,.kt,.kts,.cs,.scala,.r,.pl,.pm,.lua,.dart,.txt,.md,.mdx,.xml,.yaml,.yml,.toml,.ini,.cfg,.conf,.env,.log,.sh,.bash,.zsh,.fish,.ps1,.bat,.cmd,.sql,.vue,.jsx,.tsx,.scss,.less,.sass,.csv,.tsv,.eml,.docx,.xlsx,.pptx,Dockerfile,Makefile" />
        <!-- Video capture disabled: video upload not yet supported. Remove video/* when re-enabling. -->
        <input bind:this={cameraInput} data-testid="message-camera-input" oncancel={() => nativeAttachmentPickerOpen = false} type="file" accept="image/*" capture="environment" onchange={onFileSelected} style="display: none" />

        <div class="scrollable-content" bind:this={scrollableContent} style={scrollableStyle}>
            <div class="content-wrapper">
                <div bind:this={editorElement} class="editor-content prose" data-testid="message-editor"></div>
                {#if callLiveTranscript}
                    <VoiceCallLiveTranscript
                        text={callLiveTranscript.text}
                        submitted={callLiveTranscript.submitted}
                        overlay={!hasSendableDraft}
                    />
                {/if}
                {#if visibleGhostSuggestion}
                    <div class="composer-ghost-suggestion" data-testid="composer-ghost-suggestion" role="status" in:fade={{ duration: 250 }}>
                        <span class="composer-ghost-copy" data-testid="composer-ghost-copy">{ghostSuggestion}</span>
                    </div>
                {/if}
            </div>
        </div>

        {#if visibleGhostSuggestion && isMessageFieldFocused}
            <div class="composer-ghost-actions" data-testid="composer-ghost-actions">
                {#if showGhostTabHint}
                    <span class="composer-ghost-hint">{$text('enter_message.ghost_suggestion.press_tab')}</span>
                {/if}
                <button type="button" data-testid="composer-ghost-use" onclick={acceptGhostSuggestion}>{$text('enter_message.ghost_suggestion.use_suggestion')}</button>
            </div>
        {/if}

        {#if isDraftPreview && draftPreviewSummary}
            <div class="draft-preview-summary" data-testid="message-draft-summary" aria-hidden="true">
                <span class="draft-preview-summary-text" data-testid="message-draft-summary-text">{draftPreviewSummary}</span>
            </div>
        {/if}

        {#if autoConvertedPasteCandidate}
            <button
                class="paste-as-text-chip"
                type="button"
                data-testid="paste-as-text-chip"
                onclick={replaceAutoConvertedPasteWithText}
                transition:fade={{ duration: 160 }}
            >
                {$text('enter_message.press_and_hold_menu.paste_as_text')}
            </button>
        {/if}

        {#if showCamera}
            <!-- on:videorecorded removed — video recording disabled until upload support is added -->
            <CameraView
                bind:videoElement
                {isFullscreen}
                on:close={() => showCamera = false}
                on:focusEditor={focus}
                on:photocaptured={handlePhotoCaptured}
                on:toggleFullscreen={toggleFullscreen}
            />
        {/if}

        {#if showSketch}
            <SketchView
                {isFullscreen}
                on:close={() => { showSketch = false; focus(); }}
                on:sketchcaptured={handleSketchCaptured}
                on:toggleFullscreen={toggleFullscreen}
            />
        {/if}

        <!-- Action Buttons Component: fades in when input is focused, fades out when unfocused.
             The wrapper div has zero height and no layout impact; ActionButtons is absolutely
             positioned inside the parent .message-field, so the wrapper is transparent to layout. -->
        {#if shouldShowActionButtons}
            <div class="action-buttons-fade-wrapper" transition:fade={{ duration: 250 }}>
                <ActionButtons
                    showSendButton={hasSendableDraft}
                    sendInProgress={sendClickInProgress || recordingCorrectionPending || !!queuedEdit?.busy}
                    isAuthenticated={$authStore.isAuthenticated}
                    allowAnonymousTextSend={anonymousTextSendEnabled}
                    guestStatusLoading={guestComposerState?.kind === 'loading'}
                    {hasNoCredits}
                    {unauthenticatedCtaLabel}
                    forceUnauthenticatedCta={anonymousFileAttachmentPending || anonymousUsageExhausted}
                    reserveTrailingControlSpace={showStopProcessingButton && !hasSendableDraft}
                    disableRecording={callOwnsAudio}
                    disableSpeech={callOwnsAudio}
                    disableAttachments={callOwnsComposer}
                    isRecordButtonPressed={$recordingState.isRecordButtonPressed}
                    blockedMicAttempt={$recordingState.blockedMicAttempt}
                    {highlightPressHold}
                    isSketchOpen={showSketch}
                    {modelSelection}
                    showModelSelector={true}
                    {modelSelectionReady}
                    queuedEditActive={!!queuedEdit}
                    {modelSelectionPersistenceRevision}
                    autoSpeakResponse={autoSpeakResponse && !callOwnsAudio}
                    on:fileSelect={handleFileSelect}
                    on:locationClick={handleLocationClick}
                    on:cameraClick={handleCameraClick}
                    on:sketchClick={handleSketchClick}
                    on:modelSelect={handleModelSelect}
                    on:modelDetails={handleModelDetails}
                    on:sendMessage={handleSendMessage}
                    on:signUpClick={handleSignUpClick}
                    on:buyCreditsClick={handleBuyCreditsClick}
                    on:recordMouseDown={onRecordMouseDown}
                    on:recordMouseUp={onRecordMouseUp}
                    on:recordMouseLeave={onRecordMouseLeave}
                    on:recordTouchStart={onRecordTouchStart}
                    on:recordTouchEnd={onRecordTouchEnd}
                    on:assistantSpeechToggle={(event) => onAssistantSpeechPreferenceChange(event.detail.enabled)}
                />
            </div>
        {/if}

        {#if !recordingLayoutActive && hasSendableDraft && !shouldShowActionButtons && !isMessageFieldFocused && !isFullscreen && !startNewChatOnClick && !anonymousFileAttachmentPending && !hasNoCredits && ($authStore.isAuthenticated || anonymousTextSendEnabled)}
            <CompactSendButton
                floating={true}
                disabled={$authStore.isAuthenticated && isComposerSendBusy(sendClickInProgress || recordingCorrectionPending || !!queuedEdit?.busy, modelSelectionReady, !!queuedEdit)}
                busy={isComposerSendBusy(sendClickInProgress || recordingCorrectionPending || !!queuedEdit?.busy, modelSelectionReady, !!queuedEdit)}
                onclick={handleSendMessage}
            />
        {/if}

        <!-- Queued Message Indicator - shown when a message is queued due to active AI task -->
        {#if queuedMessageText}
            <div class="queued-message-indicator" transition:fade={{ duration: 200 }}>
                {queuedMessageText}
            </div>
        {/if}

        <!-- Stop Processing Icon - shown when AI task is active. A call bound to this
             chat owns the controls (speaking interrupts the answer), so the pulsing red
             stop icon never shows in its composer (TASK-5166). -->
        {#if showStopProcessingButton && !recordingLayoutActive && !callOwnsComposer}
            <button
                class="stop-processing-button {hasContent ? 'shifted-left' : ''}"
                data-testid="stop-processing-button"
                onclick={handleCancelAITask}
                use:tooltip
                title={$text('common.stop')}
                aria-label={$text('common.stop')}
            >
                <span class="clickable-icon icon_stop_processing"></span>
            </button>
        {/if}
 
        {#if showMenu}
            <PressAndHoldMenu x={menuX} y={menuY} show={showMenu} openedAt={menuOpenedAt} type={menuType} isYouTube={selectedNode?.node?.attrs?.isYouTube || false} showPasteAsText={showPasteAsText} on:close={() => { showMenu = false; isMenuInteraction = false; selectedNode = null; selectedEmbedId = null; }} on:delete={() => handleMenuAction('delete')} on:download={() => handleMenuAction('download')} on:view={() => handleMenuAction('view')} on:copy={() => handleMenuAction('copy')} on:pasteastext={() => handleMenuAction('pasteastext')} />
        {/if}

        {#if $recordingState.showRecordAudioUI}
            <div class="recording-controls-overlay">
            <!-- Pass the required initialPosition from the store -->
            <RecordAudio
                bind:this={recordAudioComponent}
                initialPosition={$recordingState.recordStartPosition}
                enableRealtime={true}
                anonymous={!$authStore.isAuthenticated}
                retainUntilCorrection={true}
                retainUntilSend={true}
                compact={true}
                allowSend={true}
                transcriptInEditor={true}
                sendHidden={detectedPII.length > 0}
                recordingGeneration={recordingContext?.generation ?? recordingDraftGeneration}
                on:livetranscript={handleLiveTranscript}
                on:sendrequested={handleRecordingSendRequested}
                on:audiorecorded={handleAudioRecorded}
                on:transcriptionerror={(event) => showTranscriptionError(event.detail)}
                on:close={handleStopRecordingCleanup}
                on:overlayremoved={handleRecordingOverlayRemoved}
                on:cancel={handleRecordingCancelled}
                on:recordingStateChange={handleRecordingLayoutChange}
                on:prepareassistantplayback={() => assistantSpeechController.primeForAutoplay()}
            />
            </div>
        {/if}

        {#if showMaps}
            <MapsView
                defaultImprecise={defaultImprecise}
                {isFullscreen}
                on:close={() => { showMaps = false; focus(); }}
                on:locationselected={handleLocationSelected}
                on:toggleFullscreen={toggleFullscreen}
            />
        {/if}
    </div>

    <!-- @ Mention Dropdown for AI model, mate, skill, focus mode, and settings/memories selection -->
    <!-- IMPORTANT: This must be OUTSIDE .message-field but INSIDE .message-input-wrapper -->
    <MentionDropdown
        bind:show={showMentionDropdown}
        query={mentionQuery}
        teamActive={!!$activeTeamId}
        positionY={mentionDropdownY}
        onselect={handleMentionSelectCallback}
        onclose={handleMentionClose}
    />
</div>

<!-- Keyboard Shortcuts Listener: Shift+Enter focuses input; Cmd/Ctrl+Shift+M starts/stops keyboard audio recording. -->
<KeyboardShortcuts on:focusInput={handleFocusInput} />

<style>
    @import './composerPresentation.css';
    @import './MessageInput.styles.css';
    @import './EmbeddPreview.styles.css';

    .ideabucket-pill {
        /* This gradient identifies the idea bucket in every theme. */
        --color-ideabucket-pill: linear-gradient(135deg, #7c3aed 0%, #db2777 55%, #f59e0b 100%);
        background: var(--color-ideabucket-pill) !important;
        --focus-pill-gradient: none;
    }

    .ideabucket-pill-body {
        cursor: default !important;
    }

    .ideabucket-pill-body:hover {
        background: color-mix(in srgb, white 6%, transparent) !important;
    }

    .ideabucket-pill-dot {
        width: 11px;
        height: 11px;
        border-radius: 50%;
        background: color-mix(in srgb, white 95%, transparent);
        box-shadow: 0 0 10px rgba(255, 255, 255, 0.7);
        flex-shrink: 0;
    }

    .message-field.placeholder-fading :global(.ProseMirror p.is-editor-empty:first-child::before) {
        opacity: 0;
    }

    .draft-preview-summary-text {
        display: block;
        flex: 1;
        width: 0;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

	.message-input-wrapper.guest-cta-mode {
		filter: none;
	}

    .message-input-wrapper.guest-cta-mode .message-field :global(.ProseMirror p.is-editor-empty:first-child::before) {
        color: var(--color-grey-60);
    }

	.message-field.empty-welcome-field {
		min-height: 64px;
		padding: 0 64px;
		border-radius: calc(2 * var(--radius-7));
	}

    .message-field.inline-compact.empty-welcome-field {
        height: 48px;
        min-height: 48px;
        max-height: 48px;
        padding: 0 56px;
        border-radius: calc(2 * var(--radius-5));
    }

    .message-field.empty-welcome-field .scrollable-content {
        padding-top: 0;
        overflow: hidden;
    }

    .message-field.empty-welcome-field .content-wrapper {
        min-height: 62px;
        padding: 0;
        display: flex;
        align-items: center;
    }

    .message-field.inline-compact.empty-welcome-field .content-wrapper {
        min-height: 48px;
    }

    .message-field.empty-welcome-field :global(.ProseMirror) {
        min-height: auto;
        padding: 0;
        line-height: 62px;
    }

    .message-field.inline-compact.empty-welcome-field :global(.ProseMirror) {
        line-height: 48px;
    }

    .message-field.empty-welcome-field :global(.ProseMirror p) {
        min-height: auto;
        margin: 0;
    }

    .message-field.empty-welcome-field :global(.ProseMirror p.is-editor-empty:first-child::before) {
        top: 0;
        height: 62px;
        color: var(--empty-input-placeholder-color, color-mix(in srgb, var(--color-font-primary) 72%, transparent));
        font-weight: 700;
        line-height: 62px;
    }

    .message-field.inline-compact.empty-welcome-field :global(.ProseMirror p.is-editor-empty:first-child::before) {
        height: 48px;
        line-height: 48px;
    }

    .message-field :global(.empty-input-attachment-button) {
        position: absolute;
        top: 50%;
        left: 14px;
        z-index: 31;
        display: grid;
        place-items: center;
        width: 40px;
        min-width: 40px;
        height: 40px;
        margin: 0;
        padding: 8px;
        box-sizing: border-box;
        border: none;
        border-radius: var(--radius-full);
        background: transparent;
        filter: none;
        scale: 1;
        transform: translateY(-50%);
        cursor: pointer;
    }

    .message-field :global(.empty-input-attachment-button:focus-visible) {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
    }

	.message-field :global(.empty-input-mic-button) {
		position: absolute;
		top: 50%;
		right: 24px;
		z-index: 32;
		transform: translateY(-50%);
		touch-action: none;
		background: var(--color-primary);
	}

    /* Edit message banner — shown above the editor when editing a previous message */
    .edit-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--spacing-3) var(--spacing-6);
        background: var(--color-grey-10, color-mix(in srgb, white 6%, transparent));
        border-radius: var(--radius-3) 8px 0 0;
        margin: 0 8px;
    }

    .edit-banner-text {
        display: flex;
        align-items: center;
        gap: var(--spacing-3);
        font-size: var(--font-size-xs);
        color: var(--color-font-secondary);
    }

    .queued-edit-cancel {
        all: unset;
        color: var(--color-button-primary);
        cursor: pointer;
        font-size: var(--font-size-xs);
        font-weight: 600;
        padding: var(--spacing-2);
    }

    .queued-edit-cancel:hover { text-decoration: underline; }
    .queued-edit-cancel:focus-visible { outline: 2px solid var(--color-button-primary); outline-offset: 2px; }
    .queued-edit-cancel:disabled { opacity: 0.5; cursor: default; }
    .queued-edit-error {
        margin: 0 8px var(--spacing-2);
        padding: 0 var(--spacing-6);
        color: var(--color-error);
        font-size: var(--font-size-xs);
    }

    .edit-banner-icon {
        width: 14px;
        height: 14px;
        background: var(--color-font-secondary);
    }

    .edit-banner-cancel {
        all: unset;
        cursor: pointer;
        display: flex;
        align-items: center;
        padding: var(--spacing-2);
        border-radius: var(--radius-1);
    }

    .edit-banner-cancel:hover {
        background: var(--color-grey-20, color-mix(in srgb, white 10%, transparent));
    }

    .anonymous-terms-reminder {
        margin: 0 8px var(--spacing-2, 6px);
        padding: var(--spacing-2, 6px) var(--spacing-4, 12px);
        border: 1px solid var(--color-grey-30);
        border-radius: var(--radius-4, 12px);
        background: var(--color-grey-0);
        color: var(--color-font-secondary);
        font-size: var(--font-size-xs);
        line-height: 1.35;
        text-align: center;
    }

    /* Phones: a compact plain line so the reminder never pushes the composer's
       action row below the keyboard. */
    @media (max-width: 480px) {
        .anonymous-terms-reminder {
            margin: 0 4px var(--spacing-1, 3px);
            padding: 0 var(--spacing-2, 6px);
            border: 0;
            background: transparent;
            font-size: var(--font-size-xxs);
            line-height: 1.25;
        }
    }

    .anonymous-terms-reminder a {
        color: inherit;
        font-weight: 600;
        text-decoration: underline;
        text-underline-offset: 2px;
    }

    .edit-banner-close-icon {
        width: 14px;
        height: 14px;
        background: var(--color-font-secondary);
    }
</style>
