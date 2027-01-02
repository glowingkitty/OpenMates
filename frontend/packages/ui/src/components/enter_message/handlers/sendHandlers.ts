// figma-visual-proof: not-required. This changes when Send prepares existing Project metadata.
import { initialChatHistoryGate } from '../../../services/initialChatHistoryGate';
import { noteChatMetadataTurn } from "../../../services/lateChatMetadataGuard";
import { registerPersonalPrivacyExclusions } from "../../../services/preparedPrivacyForSend";
import type { Editor, JSONContent } from "@tiptap/core";
import { get } from "svelte/store"; // Import get
import { getTracer } from '../../../services/tracing/setup';
import { voiceCallController } from '../../../services/voiceCall';
import { isDesktop } from "../../../utils/platform";
import { hasActualContent, vibrateMessageField } from "../utils";
import { holdMessageInPreparation, releaseAllMessagesInPreparation, releaseMessageInPreparation } from "../../../services/messagesInPreparation";
import { createPrivacySettingsWait, privacySettingsReads } from "./privacySettingsReading";
import { Extension } from "@tiptap/core";
import { chatDB } from "../../../services/db";
import { chatKeyManager } from "../../../services/encryption/ChatKeyManager";
import { forgetPreparedChatForSend } from "../../../services/preparedChatForSend";
import { beginFreshProjectRoutingForSend, forgetFreshProjectRoutingForSend } from "../../../services/earlyProjectRoutingForSend";
import { createSendClaimSet, createSendStepTrail, discardEmptyClaimedChatsAfterFailedSend } from "../../../services/drafts/draftSendClaims";
import { incognitoMode } from "../../../stores/incognitoModeStore";
import { peekPrewarmedScan, registerPrewarmedScan, takePrewarmedScan } from "../../../services/sendPrivacyPrewarm";
import { chatSyncService, recordSendPreparationPhase } from "../../../services/chatSyncService"; // Import chatSyncService
import { failPersonalChatTurn, reservePersonalChatTurn, type PersonalChatTurn } from "../../../services/personalChatTurnBarrier";
import type { Chat, Message, PIIMapping } from "../../../types/chat"; // Import Message type
import { draftEditorUIState } from "../../../services/drafts/draftState";
import {
  clearCurrentDraft,
  saveDraftDebounced,
} from "../../../services/drafts/draftSave"; // Import clearCurrentDraft + debounced save (for cancellation)
import { tipTapToCanonicalMarkdown } from "../../../message_parsing/serializers"; // Import TipTap to markdown converter
import { isPublicChat } from "../../../demo_chats/convertToChat";
import { materializePendingInspirationChat } from "../../../services/pendingInspirationChat";
import { websocketStatus } from "../../../stores/websocketStatusStore"; // Import WebSocket status store
import { chatListCache } from "../../../services/chatListCache";
import { AnonymousFreeUsageExhaustedError, anonymousChatStorage } from "../../../services/anonymousChatStorage";
import { markAnonymousFreeUsageExhausted, refreshAnonymousFreeUsageStatus } from "../../../stores/serverStatusStore";
import {
  createGuestSendDeadline,
  GUEST_FAILED_SEND_CLEANUP_MS,
  GuestSendPreparationTimeoutError,
  settleWithin,
} from "../guestComposerState";
import { text } from "../../../i18n/translations";
import { createEmbedFromUrl } from "../services/urlMetadataService"; // Import URL-to-embed creation
import { authStore } from "../../../stores/authStore"; // Import authStore for authentication check
import { userProfile } from "../../../stores/userProfile";
import { teamChatTitleFromMessage } from "../../../utils/teamChatTitle";
import { computeSHA256 } from "../../../message_parsing/utils";
import type { TipTapDoc } from "../../../message_parsing/types";
import { appSettingsMemoriesPermissionStore } from "../../../stores/appSettingsMemoriesPermissionStore"; // For auto-dismissing permission dialog
import { forcedLogoutInProgress } from "../../../stores/signupState";
import { editMessageStore, cancelEdit } from "../../../stores/editMessageStore";
import { notificationStore } from "../../../stores/notificationStore";
import {
  replacePIIWithPlaceholders,
  createPIIMappingsForStorage,
  type PIIDetectionOptions,
  type PIIMatch,
  type PersonalDataForDetection,
} from "../services/piiDetectionService"; // PII anonymization
import { WEB_PII_MAX_ENHANCED_CHARS, createWebPIIScanContext, detectPIIForWeb, isWebPIIModelEnabled, isWebPIIModelSupported, resetWebPIIDetector, type WebPIIScanContext } from "../services/webPIIDetectionService";
import { modelPIIMatchId } from "../services/webPIIMatches";
import { rewriteKnownPIIPlaceholders } from "../services/placeholderRewriteService";
import { getActivePIIMappingsForRewrite } from "../../../stores/embedPIIStore";
import {
  personalDataStore,
  type PersonalDataEntry,
  type PIIDetectionSettings,
} from "../../../stores/personalDataStore"; // Privacy settings store
import { activeNeverFlagWords, disabledPIICategories } from "../../../services/privacyChoices";
import {
  isDraftOnlyChatMissingDurableKey,
  isUnsupportedTeamIncognitoContext,
  shouldDispatchDraftChatAsNewChat,
} from "./sendClassification";
import { isPreflightAcknowledgementTimeout } from "../../../services/sendersChatMessages";
import { isChatGoneRejection } from "../../../services/preflightAcknowledgement";
import { PendingAdmissionCompatibilityError } from "../../../services/serverCapabilityGate";
import { selectAudioTranscriptUseCorrected } from "../../embeds/audio/audioTranscriptSelection";
import { notifyDeferredMessageFinalized } from "./deferredSendMessageEvents";
import { applyChatModelSendRouting } from "./chatModelSendRouting";
import { getActiveTeamContextSnapshot, isActiveTeamContext } from "../../../stores/teamStore";
import { isTeamAIInvocation, wrapTeamChatKey } from "../../../services/teamService";
import { encryptWithChatKey } from "../../../services/cryptoService";
import {
  extractProjectFocusSendIntent,
  ProjectFocusSendPreflightError,
  type ProjectFocusSendIntent,
} from "../../../services/projectFocusSendPreflight";
import { nativeHaptic } from "../../../services/nativeAppShell";

const ANONYMOUS_DAILY_CREDITS_EXHAUSTED_KEY = "chat.anonymous_free_usage.daily_credits_exhausted";
const ANONYMOUS_DAILY_CREDITS_EXHAUSTED_DEDUPE_KEY = "anonymous-daily-credits-exhausted";

function showAnonymousDailyCreditsExhaustedNotification() {
  notificationStore.addNotificationWithOptions("warning", {
    message: get(text)(ANONYMOUS_DAILY_CREDITS_EXHAUSTED_KEY),
    actionLabel: get(text)("signup.sign_up"),
    duration: 10000,
    dedupeKey: ANONYMOUS_DAILY_CREDITS_EXHAUSTED_DEDUPE_KEY,
    onAction: () => {
      window.dispatchEvent(new CustomEvent("openSignupInterface"));
    },
  });
}

// Removed sendMessageToAPI as it will be handled by chatSyncService

// =============================================================================
// URL Detection and Processing
// =============================================================================

/**
 * Regular expression to detect URLs in text content.
 * Matches URLs with protocol AND common video platform URLs without protocol.
 * This is more targeted than matching all URLs without protocol to avoid false positives.
 * Matches:
 * - URLs with protocol: https://example.com/path, http://site.com
 * - YouTube URLs without protocol: youtube.com/watch?v=..., youtu.be/VIDEO_ID, www.youtube.com/...
 */
const URL_REGEX =
  /(?:https?:\/\/[^\s\])"'<>]+|(?<![/\w@])(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?v=|embed\/|shorts\/|v\/)[^\s\])"'<>]+|youtu\.be\/[^\s\])"'<>]+))/g;

/**
 * Detects all URLs in the given text content.
 * Returns array of URL matches with their positions.
 * Excludes URLs that are already inside JSON code blocks (embed references).
 *
 * @param text The text content to search
 * @returns Array of {url, startPos, endPos} objects
 */
export function detectUrlsInText(
  text: string,
): Array<{ url: string; startPos: number; endPos: number }> {
  const urls: Array<{ url: string; startPos: number; endPos: number }> = [];

  // Find all code block ranges to exclude URLs within them
  const codeBlockRanges: Array<{ start: number; end: number }> = [];
  const codeBlockPattern = /```[\s\S]*?```/g;
  let blockMatch;
  while ((blockMatch = codeBlockPattern.exec(text)) !== null) {
    codeBlockRanges.push({
      start: blockMatch.index,
      end: blockMatch.index + blockMatch[0].length,
    });
  }

  // Find all URLs
  let match;
  URL_REGEX.lastIndex = 0; // Reset regex state

  while ((match = URL_REGEX.exec(text)) !== null) {
    let url = match[0];
    const startPos = match.index;
    const endPos = startPos + url.length;

    // Check if URL is inside a code block - skip if so
    const isInsideCodeBlock = codeBlockRanges.some(
      (range) => startPos >= range.start && endPos <= range.end,
    );

    if (!isInsideCodeBlock) {
      // Normalize URL by adding https:// if protocol is missing
      if (!/^https?:\/\//i.test(url)) {
        url = `https://${url}`;
      }
      urls.push({ url, startPos, endPos });
    }
  }

  return urls;
}

// =============================================================================
// Embed Reference Protection for PII Detection
// =============================================================================

/**
 * Temporarily replaces embed reference JSON blocks with opaque placeholders so
 * that the PII anonymizer cannot corrupt embed IDs embedded in them.
 *
 * UUID segments can accidentally match PII patterns (e.g. "051-4369" matches the
 * local phone-number regex). Since embed IDs are machine-generated and not
 * sensitive data, they must be preserved verbatim across the PII pass.
 *
 * Usage pattern:
 *   const { safeMarkdown, restore } = protectEmbedRefsFromPII(markdown);
 *   // run PII detection/replacement on safeMarkdown …
 *   markdown = restore(safeMarkdown); // put embed blocks back
 *
 * @param markdown The markdown string that may contain embed reference blocks.
 * @returns An object with the protected markdown and a restore function.
 */
function protectEmbedRefsFromPII(markdown: string): {
  safeMarkdown: string;
  restore: (processed: string) => string;
} {
  // Map from placeholder token → original embed reference block.
  const placeholders = new Map<string, string>();

  // Replace every ```json … ``` block that is an embed reference (has embed_id
  // or embed_ids) with a unique opaque token that cannot trigger PII patterns.
  const safeMarkdown = markdown.replace(
    /```json\n([\s\S]*?)\n```/g,
    (block, content) => {
      try {
        const parsed = JSON.parse(content.trim());
        if ("embed_id" in parsed || "embed_ids" in parsed) {
          // Use a token that contains no digits or PII-like separators so the
          // PII detector cannot match anything inside it.
          const token = `__EMBED_REF_PROTECTED_${placeholders.size}__`;
          placeholders.set(token, block);
          return token;
        }
      } catch {
        // Not valid JSON — leave block as-is for normal PII detection.
      }
      return block;
    },
  );

  const restore = (processed: string): string => {
    let result = processed;
    // Use forEach instead of for...of to avoid requiring downlevelIteration on Maps.
    placeholders.forEach((original, token) => {
      // Use split+join to avoid regex special-character issues in token names.
      result = result.split(token).join(original);
    });
    return result;
  };

  return { safeMarkdown, restore };
}

/**
 * Process all URLs in the message content and convert them to embeds.
 * This is called BEFORE sending a message to ensure URL metadata is fetched
 * and embeds are created with proper embed_ids.
 *
 * @param markdown The markdown content to process
 * @returns Updated markdown with URLs replaced by embed references
 */
async function processUrlsBeforeSend(markdown: string, ignoredEmbedUrls?: ReadonlySet<string>): Promise<string> {
  const urls = detectUrlsInText(markdown).filter(({ url }) => !ignoredEmbedUrls?.has(url));

  if (urls.length === 0) {
    console.debug("[sendHandlers] No URLs to process in message");
    return markdown;
  }

  console.info("[sendHandlers] Processing", urls.length, "URL(s) before send");

  // Process URLs in parallel for better performance
  const embedPromises = urls.map(async (urlInfo) => {
    try {
      console.debug("[sendHandlers] Creating embed for URL", {
        urlLength: urlInfo.url.length,
      });
      const embedResult = await createEmbedFromUrl(urlInfo.url);
      return { urlInfo, embedResult };
    } catch (error) {
      console.error(
        "[sendHandlers] Error creating embed for URL:",
        { urlLength: urlInfo.url.length },
        error,
      );
      return { urlInfo, embedResult: null };
    }
  });

  const embedResults = await Promise.all(embedPromises);

  // Replace URLs with embed references from end to beginning to maintain positions
  const sortedResults = [...embedResults].sort(
    (a, b) => b.urlInfo.startPos - a.urlInfo.startPos,
  );
  let processedMarkdown = markdown;

  for (const { urlInfo, embedResult } of sortedResults) {
    if (!embedResult) {
      console.warn(
        "[sendHandlers] Skipping URL - embed creation failed:",
        { urlLength: urlInfo.url.length },
      );
      continue;
    }

    console.info("[sendHandlers] Replacing URL with embed reference:", {
      urlLength: urlInfo.url.length,
      embed_id: embedResult.embed_id,
      type: embedResult.type,
    });

    // Replace URL with embed reference block
    const beforeUrl = processedMarkdown.substring(0, urlInfo.startPos);
    const afterUrl = processedMarkdown.substring(urlInfo.endPos);

    // Ensure proper spacing around the embed reference block
    let processedBeforeUrl = beforeUrl;
    let processedAfterUrl = afterUrl;

    // Add newline before if there's content and it doesn't end with newline
    if (processedBeforeUrl.length > 0 && !processedBeforeUrl.endsWith("\n")) {
      processedBeforeUrl += "\n";
    }

    // Add newline after if there's content
    if (processedAfterUrl.length > 0 && !processedAfterUrl.startsWith("\n")) {
      processedAfterUrl = "\n" + processedAfterUrl;
    }

    processedMarkdown =
      processedBeforeUrl + embedResult.embedReference + processedAfterUrl;
  }

  console.debug(
    "[sendHandlers] URL processing complete. Processed",
    embedResults.filter((r) => r.embedResult).length,
    "URL(s)",
  );

  return processedMarkdown;
}

// =============================================================================
// Message Creation
// =============================================================================

/**
 * Creates a message payload from markdown content
 * @param markdown The processed markdown content (with URLs already converted to embeds)
 * @param chatId The ID of the current chat
 * @param piiMappings Optional PII mappings for restoration (stored encrypted with message)
 * @returns Message payload object with markdown content
 */
function createMessagePayload(
  markdown: string,
  chatId: string,
  piiMappings?: PIIMapping[],
  senderName = "user",
  existingMessageId?: string,
): Message {
  // Validate markdown content
  if (!markdown || typeof markdown !== "string") {
    console.error("Invalid markdown content:", typeof markdown);
    throw new Error("Invalid markdown content");
  }

  const message_id = existingMessageId ?? `${chatId.slice(-10)}-${crypto.randomUUID()}`;

  // Check WebSocket connection status to determine initial message status
  // If offline, set status to 'waiting_for_internet' instead of 'sending'
  const wsStatus = get(websocketStatus);
  const isConnected = wsStatus.status === "connected";
  const initialStatus: Message["status"] = isConnected
    ? "sending"
    : "waiting_for_internet";

  const message: Message = {
    message_id,
    chat_id: chatId,
    role: "user", // Changed from sender to role
    content: markdown, // Send markdown string directly to server (never Tiptap JSON!)
    status: initialStatus, // Initial status based on connection state
    created_at: Math.floor(Date.now() / 1000), // Unix timestamp in seconds
    sender_name: senderName, // Team member identity is encrypted with the chat key before transport.
    encrypted_content: null, // Will be set during Phase 2 encryption
    // category will be set by server during preprocessing and sent back via chat_metadata_for_encryption
    // PII mappings for client-side restoration (will be encrypted during Phase 2)
    pii_mappings:
      piiMappings && piiMappings.length > 0 ? piiMappings : undefined,
  };

  // current_chat_title removed - not needed for dual-phase architecture

  return message;
}

type E2ESendServerContentOverride = {
  testMockMarker: string;
};

/**
 * Resets the editor content
 * @param editor The TipTap editor instance
 * @param shouldKeepFocus Whether to maintain focus after clearing (default: true on desktop, false on touch)
 */
function resetEditorContent(editor: Editor, shouldKeepFocus?: boolean) {
  // Clear the content. The `false` argument prevents triggering an 'update' event from this specific command.
  // Tiptap's Placeholder extension should handle showing placeholder text if the editor is empty.
  editor.commands.clearContent(false);

  // Determine if we should keep focus based on device type
  // On desktop: keep focus so user can continue typing
  // On touch devices: blur to make input compact and show assistant response better
  const keepFocus =
    shouldKeepFocus !== undefined ? shouldKeepFocus : isDesktop();

  if (keepFocus) {
    editor.commands.focus("end");
    console.debug(
      "[resetEditorContent] Keeping focus on editor (desktop behavior)",
    );
  } else {
    // TipTap schedules commands.blur() for the next animation frame. A failed
    // send may restore this editor's focus before that frame, only to lose it
    // again. Blur now and clear Safari's retained caret only while its anchor
    // still belongs to this editor.
    editor.view.dom.blur();
    const selection = window.getSelection();
    if (selection?.anchorNode && editor.view.dom.contains(selection.anchorNode)) {
      selection.removeAllRanges();
    }
    console.debug(
      "[resetEditorContent] Blurring editor (touch device behavior)",
    );
  }
}

function submittedEmbedNodes(document: JSONContent): JSONContent[] {
  return [
    ...(document.type === "embed" ? [document] : []),
    ...(document.content?.flatMap(submittedEmbedNodes) ?? []),
  ];
}

function setSubmittedEmbedContentRef(
  document: JSONContent, uploadEmbedId: string, localEmbedId: unknown,
): void {
  for (const node of submittedEmbedNodes(document)) {
    if (node.attrs && (node.attrs.uploadEmbedId === uploadEmbedId ||
      (localEmbedId && node.attrs.id === localEmbedId))) {
      node.attrs.contentRef = `embed:${uploadEmbedId}`;
    }
  }
}

/**
 * Guard flag to prevent double-sends on mobile.
 * Mobile browsers (especially Firefox iOS) can fire click/touchend events in rapid succession,
 * causing handleSend to be entered twice before the first invocation completes its async work.
 * This flag blocks re-entry until the first send finishes its critical section
 * (chat creation + dispatch + WebSocket send).
 */
let sendInProgress = false;
// Keep only the current owner's fixed phase name and start time. A duplicate
// invocation replaces the last-step snapshot, so retain its owner's phase
// separately to identify a stalled await without retaining message content.
let activeSendDebugPhase: { step: string; timestamp: string } | null = null;

const DRAFT_SAVE_IDLE_TIMEOUT_MS = 5000;

class PrivacyScanFailedError extends Error {
  constructor(readonly notificationId?: string) {
    super("On-device privacy scan failed");
    this.name = "PrivacyScanFailedError";
  }
}

class PrivacySendContextChangedError extends Error {
  constructor() {
    super("Send context changed during privacy preparation");
    this.name = "PrivacySendContextChangedError";
  }
}

/** Capture settings and authority before an asynchronous scan can yield. */
function captureSendPrivacy(exclusions: ReadonlySet<string>, mappings = getActivePIIMappingsForRewrite(), knownPeopleStayVisible = false) {
  const settings: PIIDetectionSettings = structuredClone(get(personalDataStore.settings));
  const entries = structuredClone(get(personalDataStore.enabledEntries));
  const settingsFingerprint = JSON.stringify([settings, entries]);
  const team = getActiveTeamContextSnapshot();
  const userId = get(userProfile).user_id;
  const authenticated = get(authStore).isAuthenticated;
  const enhanced = isWebPIIModelEnabled();
  const supported = isWebPIIModelSupported();
  const enhancementReady = get(personalDataStore.enhancementReady);
  // ActiveChat's Svelte state exposes mapping objects through reactive proxies.
  // Copy the primitive fields into an owner-local snapshot: structuredClone
  // rejects proxies even when their contents are plain serializable strings.
  const mappingSnapshot = mappings.map(({ placeholder, original, type }) => ({ placeholder, original, type }));
  const placeholderOwners = new Map(mappingSnapshot.map((mapping) => [mapping.placeholder, mapping.original]));
  let placeholderSequence = 0;
  const options: PIIDetectionOptions = {
    excludedIds: new Set(exclusions),
    disabledCategories: disabledPIICategories(settings.categories, settings.masterEnabled),
    neverFlag: activeNeverFlagWords(settings.neverFlag),
    ...(knownPeopleStayVisible ? { knownPeopleStayVisible } : {}),
    personalDataEntries: (settings.masterEnabled ? entries : []).map((entry: PersonalDataEntry): PersonalDataForDetection => ({
      id: entry.id, textToHide: entry.textToHide, replaceWith: entry.replaceWith,
      type: entry.type === "address" ? "ADDRESS" : undefined,
      additionalTexts: entry.type === "address" && entry.addressLines
        ? [entry.addressLines.street, entry.addressLines.city].filter((value): value is string => !!value)
        : undefined,
    })),
  };
  const authorityIsCurrent = () => isActiveTeamContext(team.teamId, team.epoch) && get(userProfile).user_id === userId &&
    get(authStore).isAuthenticated === authenticated && !get(forcedLogoutInProgress);
  const assertAuthorityCurrent = () => {
    if (!authorityIsCurrent()) throw new PrivacySendContextChangedError();
  };
  const settingsWait = createPrivacySettingsWait(authorityIsCurrent);
  return {
    enabled: settings.masterEnabled,
    enhanced,
    supported,
    // One lazy budget covers exclusions, recording fields and message text.
    scanContext: createWebPIIScanContext(),
    options,
    mappings: mappingSnapshot,
    failureNotificationId: undefined as string | undefined,
    /** Everything the scan result depends on besides the text (compared by Rust). */
    policy: JSON.stringify([settingsFingerprint, [...options.excludedIds ?? []].sort(), mappingSnapshot,
      enhanced, supported, enhancementReady, team.teamId, team.epoch, userId, ...(knownPeopleStayVisible ? ["known-people"] : [])]),
    uniqueMatches(matches: PIIMatch[]): PIIMatch[] {
      return matches.map((match) => {
        let placeholder = match.placeholder;
        if (supported && placeholderOwners.has(placeholder) && placeholderOwners.get(placeholder) !== match.match) {
          do {
            placeholder = `${match.placeholder.slice(0, -1)}_${++placeholderSequence}_${crypto.randomUUID().replace(/-/g, "")}]`;
          } while (placeholderOwners.has(placeholder) && placeholderOwners.get(placeholder) !== match.match);
        }
        placeholderOwners.set(placeholder, match.match);
        return placeholder === match.placeholder ? match : { ...match, placeholder };
      });
    },
    assertAuthorityCurrent,
    /** Settings that are only being read again are not changed settings: wait, then assertCurrent() decides. */
    settingsBeingRead: () => supported && enhancementReady && settingsWait.needed(),
    untilSettingsRead: settingsWait.untilRead,
    assertCurrent() {
      assertAuthorityCurrent();
      if (supported && (!enhancementReady || get(personalDataStore.enhancementReady) !== enhancementReady)) {
        throw new PrivacySendContextChangedError();
      }
      if (supported && settingsFingerprint !== JSON.stringify([
        get(personalDataStore.settings), get(personalDataStore.enabledEntries),
      ])) {
        throw new PrivacySendContextChangedError();
      }
    },
  };
}

type SendPrivacySnapshot = ReturnType<typeof captureSendPrivacy>;
// Pending contexts are memory-only; retain click authority without persisting private state.
const deferredSendPrivacy = new WeakMap<object, SendPrivacySnapshot>();
const pendingPrivacyNotificationIds = new WeakMap<object, string>();
const deferredSubmittedDrafts = new WeakMap<object, {
  editor: Editor;
  document: Editor["state"]["doc"];
  chatId: string;
}>();

function failEnhancedPrivacyScan(privacy: SendPrivacySnapshot): never {
  // SDK failures can contain input text. Only a fixed local message leaves this boundary.
  const notificationId = privacy.failureNotificationId ?? notificationStore.error(get(text)("enter_message.pii.enhanced_scan_failed"));
  throw new PrivacyScanFailedError(notificationId);
}

/** Newer text or a settings reload dropped the scan before it had a verdict; the detector did not fail. */
function scanNeverFinished(error: unknown): boolean {
  const name = (error as Error | undefined)?.name;
  // A scan from typing time that the settings reload stopped says nothing about this text either:
  // the new scan makes the complete check again and stops if the settings really changed.
  return name === "WebPIISupersededError" || name === "WebPIIResetError" || error instanceof PrivacySendContextChangedError;
}

/** Scan the composer text while the user types, under the policy a click would capture. */
export function prewarmEnhancedPrivacyScan(editorJson: Parameters<typeof tipTapToCanonicalMarkdown>[0], exclusions: ReadonlySet<string>, modelSelection = "auto", knownPeopleStayVisible = false): void {
  if (!get(personalDataStore.enhancementReady) || !get(authStore).isAuthenticated) return;
  // Scan the text a click would scan: the same model routing is applied at Send.
  const markdown = applyChatModelSendRouting(tipTapToCanonicalMarkdown(editorJson).replace(/^\n+/, ""), modelSelection);
  if (!markdown || markdown.length > WEB_PII_MAX_ENHANCED_CHARS) return;
  const snapshot = captureSendPrivacy(exclusions, undefined, knownPeopleStayVisible);
  snapshot.scanContext.supersedable = true;
  if (!snapshot.supported || !snapshot.enhanced || !snapshot.enabled) return;
  const result = redactTextForSend(markdown, snapshot, false)
    .then(value => ({ result: value }), error => ({ error }));
  registerPrewarmedScan({ text: markdown, policy: snapshot.policy, result });
}

/**
 * Nothing is replaced unseen (spec pii.composer.nothing-replaced-unseen): runs the
 * exact scan the send will use on the routed markdown, registers it so the send
 * reuses this very result, and returns the values it would replace. Returns null
 * when the send does not use the on-device model (the pattern check is
 * deterministic, so the composer preview already shows the same values).
 */
export async function scanComposerTextForSend(
  editorJson: Parameters<typeof tipTapToCanonicalMarkdown>[0],
  exclusions: ReadonlySet<string>,
  modelSelection = "auto",
  knownPeopleStayVisible = false,
): Promise<{ type: PIIMatch["type"]; original: string; id: string }[] | null> {
  if (!get(personalDataStore.enhancementReady) || !get(authStore).isAuthenticated) return null;
  const markdown = applyChatModelSendRouting(tipTapToCanonicalMarkdown(editorJson).replace(/^\n+/, ""), modelSelection);
  if (!markdown || markdown.length > WEB_PII_MAX_ENHANCED_CHARS) return null;
  const snapshot = captureSendPrivacy(exclusions, undefined, knownPeopleStayVisible);
  if (!snapshot.supported || !snapshot.enhanced || !snapshot.enabled) return null;
  type Scan = { result: Awaited<ReturnType<typeof redactTextForSend>> } | { error: unknown };
  const fresh = (): Promise<Scan> => {
    const result = redactTextForSend(markdown, snapshot, false)
      .then(value => ({ result: value }), error => ({ error }));
    registerPrewarmedScan({ text: markdown, policy: snapshot.policy, result });
    return result;
  };
  // The typing-time scan of this exact text under this policy is the same scan: reuse it
  // (the send then takes it too). A typing-time scan dropped for newer text never ran.
  const prewarmed = await peekPrewarmedScan<Scan>(markdown, snapshot.policy);
  let scan = prewarmed ? await prewarmed : await fresh();
  if (prewarmed && "error" in scan && scanNeverFinished(scan.error)) scan = await fresh();
  if ("error" in scan) throw scan.error;
  return scan.result.detected;
}

/**
 * The words as a send would let them leave the device now, for a question about them that is asked
 * before the message is sent. Null while the privacy settings are still loading.
 */
export async function redactTextForRouting(markdown: string): Promise<string | null> {
  return (await redactForRouting(markdown))?.markdown ?? null;
}

/** The same, with what was replaced. The originals stay on the device. */
export async function redactForRouting(markdown: string): Promise<{ markdown: string; mappings: PIIMapping[] } | null> {
  if (!get(personalDataStore.enhancementReady) || !get(authStore).isAuthenticated) return null;
  const { markdown: safe, mappings } = await redactTextForSend(markdown, captureSendPrivacy(new Set()), false);
  return { markdown: safe, mappings };
}

/** A sync that keeps reading the settings again must not keep a send waiting for ever. */
const MOST_SCANS_FOR_SETTINGS = 5;

/**
 * The text as it may leave the device. When the settings are read again during a scan, that scan is
 * thrown away, whatever it says, and a complete one is made with the settings that were captured.
 */
async function redactTextForSend(markdown: string, privacy: SendPrivacySnapshot, reportFailure = true) {
  try {
    for (let scans = 1; ; scans += 1) {
      while (privacy.settingsBeingRead()) await privacy.untilSettingsRead();
      // A context is made with the settings of that moment: a new one only once they are read.
      if (scans > 1) privacy.scanContext = createWebPIIScanContext();
      const reads = privacySettingsReads();
      const readAgain = () => privacy.supported && privacySettingsReads() !== reads;
      const mayScanAgain = scans < MOST_SCANS_FOR_SETTINGS && !privacy.scanContext.supersedable;
      try {
        const result = await scanTextForSend(markdown, privacy);
        if (!readAgain()) return { ...result, reads };
        if (!mayScanAgain) throw new PrivacySendContextChangedError();
      } catch (error) {
        if (!readAgain() || !mayScanAgain) throw error;
      }
    }
  } catch (error) {
    if (error instanceof PrivacySendContextChangedError) throw error;
    if (privacy.enhanced && reportFailure) failEnhancedPrivacyScan(privacy);
    throw error;
  }
}

type CheckedText = Awaited<ReturnType<typeof redactTextForSend>>;

/** Whether this check was made with the settings as last read; one from before that is not used. */
function checkIsFromLastReading(checked: CheckedText, privacy: SendPrivacySnapshot): boolean {
  return !privacy.supported || checked.reads === privacySettingsReads();
}

/**
 * Before a checked text leaves: when the settings were read again since its check, the complete check
 * is made again. It must find the same values, otherwise the send stops and the draft stays.
 */
async function checkAgainAfterReading(text: string, checked: CheckedText, privacy: SendPrivacySnapshot): Promise<CheckedText> {
  while (privacy.settingsBeingRead()) await privacy.untilSettingsRead();
  privacy.assertCurrent();
  if (checkIsFromLastReading(checked, privacy)) return checked;
  const again = await redactTextForSend(text, privacy);
  const found = (check: CheckedText) => JSON.stringify([check.detected, [...check.excludedOriginals].sort()]);
  if (found(again) !== found(checked)) throw new PrivacySendContextChangedError();
  return { ...checked, reads: again.reads };
}

async function scanTextForSend(markdown: string, privacy: SendPrivacySnapshot) {
  privacy.assertCurrent();
  // With protection off the options leave only secrets to find; those are always hidden.
  const { safeMarkdown, restore } = protectEmbedRefsFromPII(markdown);
  const excludedOriginals = await getExcludedOriginalsForCurrentSend(safeMarkdown, privacy.options, privacy.scanContext);
  // A basic-only fallback cannot rediscover an excluded semantic span. Known
  // mappings still have its exact original, so preserve that explicit choice
  // before the history rewrite without depending on another model scan.
  for (const mapping of privacy.mappings) {
    if (privacy.options.excludedIds?.has(modelPIIMatchId(mapping.type as PIIMatch["type"], mapping.original))) {
      excludedOriginals.add(mapping.original);
    }
  }
  privacy.assertCurrent();
  const rewrite = rewriteKnownPIIPlaceholders(safeMarkdown, {
    mappings: privacy.mappings,
    excludedOriginals,
  });
  const detected = await detectPIIForWeb(rewrite.markdown, privacy.options, privacy.scanContext);
  privacy.assertCurrent();
  const matches = privacy.uniqueMatches(detected);
  return {
    markdown: restore(matches.length ? replacePIIWithPlaceholders(rewrite.markdown, matches) : rewrite.markdown),
    mappings: mergePIIMappingsForStorage(rewrite.appliedMappings, createPIIMappingsForStorage(matches)),
    excludedOriginals,
    /** Values this scan found in the draft itself (not earlier-message rewrites), with the
     *  detector's own id: the id the send excludes when the user keeps the value. */
    detected: matches.map(({ type, match, id }) => ({ type, original: match, id })),
  };
}

/** Recording references include human text inside the protected embed JSON. */
async function redactRecordingFieldsForSend(document: JSONContent, privacy: SendPrivacySnapshot): Promise<PIIMapping[]> {
  // Runs with protection off and without the on-device model too: secrets are always hidden.
  try {
    let mappings: PIIMapping[] = [];
    let recordingMappings: PIIMapping[] = [];
    const scanned = new Map<string, Awaited<ReturnType<typeof redactTextForSend>>>();
    const redact = async (value: string): Promise<string> => {
      let result = scanned.get(value);
      if (!result) {
        result = await redactTextForSend(value, privacy);
        scanned.set(value, result);
      }
      mappings = mergePIIMappingsForStorage(mappings, result.mappings);
      recordingMappings = mergePIIMappingsForStorage(recordingMappings, result.mappings);
      return result.markdown;
    };
    for (const node of submittedEmbedNodes(document)) {
      if (node.attrs?.type !== "recording") continue;
      recordingMappings = [];
      for (const field of ["title", "filename", "transcript", "transcriptOriginal", "transcriptCorrected"]) {
        const value = node.attrs[field];
        if (typeof value === "string" && value) node.attrs[field] = await redact(value);
      }
      // Deferred uploads have already registered their TOON. Sanitize only human
      // text in that cache too; opaque upload IDs and encryption material stay intact.
      if (typeof node.attrs.contentRef === "string") {
        const { embedStore } = await import("../../../services/embedStore");
        const piiKey = `embed_pii:${node.attrs.contentRef.replace(/^embed:/, "")}`;
        const previousPII = await embedStore.get(piiKey);
        privacy.assertCurrent();
        if (previousPII && typeof previousPII === "object" && Array.isArray(previousPII.pii_mappings)) {
          recordingMappings = mergePIIMappingsForStorage(previousPII.pii_mappings as PIIMapping[], recordingMappings);
          mappings = mergePIIMappingsForStorage(mappings, recordingMappings);
        }
        const persistMappings = async () => {
          if (!recordingMappings.length) return;
          privacy.assertCurrent();
          // Existing owner-only master-key mapping format; never put originals in TOON.
          await embedStore.put(piiKey, {
            embed_id: node.attrs!.contentRef.replace(/^embed:/, ""),
            pii_mappings: recordingMappings,
            created_at: Date.now(),
          }, "audio-recording");
          privacy.assertCurrent();
        };
        const rawStored = await embedStore.get(node.attrs.contentRef);
        privacy.assertCurrent();
        const stored: Record<string, unknown> | undefined = typeof rawStored === "string" ? { content: rawStored } : rawStored;
        if (stored && typeof stored.content !== "string") failEnhancedPrivacyScan(privacy);
        // Without a stored copy there is no text to check; only the full scan insists on one.
        if (!stored && !node.attrs.uploadEmbedId && privacy.enabled && privacy.supported) failEnhancedPrivacyScan(privacy);
        if (stored && typeof stored.content === "string") {
          const { decode, encode } = await import("@toon-format/toon");
          let content: unknown;
          try { content = JSON.parse(stored.content); }
          catch { content = decode(stored.content); }
          if (!content || typeof content !== "object" || Array.isArray(content)) failEnhancedPrivacyScan(privacy);
          const fields = content as Record<string, unknown>;
          for (const field of ["title", "filename", "transcript", "transcript_original", "transcript_corrected"]) {
            const value = fields[field];
            if (typeof value === "string" && value) fields[field] = await redact(value);
          }
          const textPreview = typeof stored.text_preview === "string" ? await redact(stored.text_preview) : stored.text_preview;
          privacy.assertCurrent();
          await persistMappings();
          await embedStore.put(node.attrs.contentRef, { ...stored, content: encode(fields), text_preview: textPreview }, "audio-recording");
          privacy.assertCurrent();
        } else {
          await persistMappings();
        }
      }
    }
    return mappings;
  } catch (error) {
    if (error instanceof PrivacyScanFailedError || error instanceof PrivacySendContextChangedError) throw error;
    if (privacy.enhanced) failEnhancedPrivacyScan(privacy);
    throw error;
  }
}

async function getExcludedOriginalsForCurrentSend(
  markdown: string,
  detectionOptions: PIIDetectionOptions,
  scanContext: WebPIIScanContext,
): Promise<Set<string>> {
  const excludedIds = detectionOptions.excludedIds;
  if (!excludedIds || excludedIds.size === 0) return new Set<string>();

  const matchesWithoutExclusions = await detectPIIForWeb(markdown, {
    ...detectionOptions,
    excludedIds: new Set<string>(),
  }, scanContext);

  return new Set(
    matchesWithoutExclusions
      .filter((match) => excludedIds.has(match.id))
      .map((match) => match.match),
  );
}

function mergePIIMappingsForStorage(
  appliedMappings: PIIMapping[],
  detectedMappings: PIIMapping[],
): PIIMapping[] {
  const merged: PIIMapping[] = [];
  const seen = new Set<string>();

  for (const mapping of [...appliedMappings, ...detectedMappings]) {
    const key = `${mapping.placeholder}\u0000${mapping.original}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(mapping);
  }

  return merged;
}

/** Prepare a queued-message revision with the same privacy settings as a new send. */
export async function prepareQueuedMessageRevision(
  editorContent: Record<string, unknown>,
  piiExclusions: Set<string>,
  ignoredEmbedUrls?: ReadonlySet<string>,
): Promise<{ content: string; piiMappings: PIIMapping[] }> {
  const privacy = captureSendPrivacy(piiExclusions);
  const ignoredEmbedUrlsAtClick = new Set(ignoredEmbedUrls);
  const document = structuredClone(editorContent) as JSONContent;
  const recordingMappings = await redactRecordingFieldsForSend(document, privacy);
  // The same editor JSON the other call sites pass; JSONContent's optional node type is wider than TipTapNode's.
  let markdown = tipTapToCanonicalMarkdown(document as TipTapDoc).replace(/^\n+/, "");
  if (!markdown.trim()) throw new Error("Queued message cannot be empty");
  markdown = await processUrlsBeforeSend(markdown, ignoredEmbedUrlsAtClick);
  privacy.assertCurrent();
  const scanPrivacy = privacy.supported ? privacy : captureSendPrivacy(privacy.options.excludedIds ?? new Set());
  const redacted = await redactTextForSend(markdown, scanPrivacy);
  return { content: redacted.markdown, piiMappings: mergePIIMappingsForStorage(recordingMappings, redacted.mappings) };
}

// Ordered step names of the send that holds the guard; reset per send and
// reported on release so an early exit can be located from debug state alone.
const sendDebugTrail = createSendStepTrail();

function recordSendDebugStep(
  step: string,
  details: Record<string, unknown> = {},
): void {
  const timestamp = new Date().toISOString();
  if (step === "send_guard_acquired") sendDebugTrail.reset();
  if (sendInProgress && step !== "send_invoked" && step !== "send_guard_rejected") sendDebugTrail.record(step);
  if (sendInProgress && step !== "send_invoked" && step !== "send_guard_rejected" &&
      step !== "send_set_active_chat_complete") {
    activeSendDebugPhase = { step, timestamp };
  }
  const debugWindow = window as Window & {
    __openmatesLastSendDebug?: Record<string, unknown>;
  };
  debugWindow.__openmatesLastSendDebug = {
    step,
    details,
    timestamp,
  };
}

function serializeSendDebugError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack?.slice(0, 1000) ?? null,
    };
  }

  return { message: String(error) };
}

async function waitForDraftSaveIdle(): Promise<void> {
  if (!get(draftEditorUIState).isSaveInProgress) return;

  console.info(
    "[handleSend] Draft save already in progress; waiting before sending message",
  );

  const deadline = Date.now() + DRAFT_SAVE_IDLE_TIMEOUT_MS;
  while (get(draftEditorUIState).isSaveInProgress && Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }

  if (get(draftEditorUIState).isSaveInProgress) {
    console.warn(
      "[handleSend] Timed out waiting for draft save to finish; continuing send",
    );
  }
}

async function getRawChatForSendClassification(chatId: string): Promise<Chat | null> {
  const transaction = await chatDB.getTransaction(chatDB.CHATS_STORE_NAME, "readonly");
  const store = transaction.objectStore(chatDB.CHATS_STORE_NAME);

  return new Promise((resolve, reject) => {
    const request = store.get(chatId);
    request.onsuccess = () => {
      const rawChat = request.result as Chat | undefined;
      if (rawChat) delete rawChat.messages;
      resolve(rawChat ? { ...rawChat } : null);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Handles sending a message via the message input
 *
 * @param editor TipTap editor instance
 * @param dispatch Event dispatcher function
 * @param setHasContent Function to update hasContent state
 * @param currentChatId Optional current chat ID
 * @param activePIIExclusions Set of PII match IDs that user has clicked to exclude from replacement
 */
export async function handleSend(
  editor: Editor | null,
  dispatch: (type: string, detail?: Record<string, unknown>) => void,
  setHasContent: (value: boolean) => void,
  currentChatId?: string,
  activePIIExclusions: Set<string> = new Set(),
  broadcastToSiblings: boolean = false,
  isSendCancelled: (chatId: string) => boolean = () => false,
  e2eServerContentOverride?: E2ESendServerContentOverride,
  projectFocusDocumentAtSendRequest?: unknown,
  options: { preserveDraft?: boolean; knownPeopleStayVisible?: boolean; resolveModelSelection?: () => Promise<string>; firstTurnContextAtClick?: boolean; focusedProjectChatAtClick?: string | null; ignoredEmbedUrls?: ReadonlySet<string> } = {},
) {
  const ignoredEmbedUrlsAtClick = new Set(options.ignoredEmbedUrls);
  // Direct callers must not start a second text inference for the chat owned by
  // a live call. MessageInput routes supported plain text through the call.
  const voiceCall = get(voiceCallController);
  if ((voiceCall.status === 'connecting' || voiceCall.status === 'live') &&
      voiceCall.chatId === currentChatId) return false;
  nativeHaptic("accepted"); // Apple app web interface (TASK-6155)
  // An opened daily inspiration is an unsaved preview until its first message (TASK-3406).
  const pendingInspiration = materializePendingInspirationChat(currentChatId);
  if (pendingInspiration) await pendingInspiration;
  // Bind this click to its workspace before URL, PII, and draft work can yield.
  const sendContext = getActiveTeamContextSnapshot();
  const senderProfile = get(userProfile);
  const authenticatedAtClick = get(authStore).isAuthenticated;
  // Signed out, every wait before the request leaves is bounded: a slow core,
  // model or storage load fails the send visibly instead of greying Send forever.
  const guestDeadline = createGuestSendDeadline(authenticatedAtClick);
  const contextChangeReason = (): string | null => {
    if (!isActiveTeamContext(sendContext.teamId, sendContext.epoch)) return "workspace";
    if (get(userProfile).user_id !== senderProfile.user_id) return "account";
    if (get(authStore).isAuthenticated !== authenticatedAtClick) return "auth";
    return null;
  };
  let contextChangeRecorded = false;
  const contextIsCurrent = () => {
    const reason = contextChangeReason();
    if (reason && !contextChangeRecorded && sendInProgress) {
      contextChangeRecorded = true;
      recordSendDebugStep("send_context_changed", {
        reason,
        teamIdAtClick: sendContext.teamId,
        epochAtClick: sendContext.epoch,
        epochNow: getActiveTeamContextSnapshot().epoch,
        hadUserIdAtClick: Boolean(senderProfile.user_id),
        hasUserIdNow: Boolean(get(userProfile).user_id),
      });
    }
    return reason === null;
  };
  const teamSenderName = sendContext.teamId ? senderProfile.username.trim() || "Team member" : "user";
  const editorTextLength = editor && !editor.isDestroyed ? editor.getText().length : 0;
  console.info("[handleSend] Send invoked", {
    currentChatId,
    hasEditor: !!editor,
    editorDestroyed: editor?.isDestroyed ?? null,
    editorIsEmpty: editor?.isEmpty ?? null,
    textLength: editorTextLength,
  });
  recordSendDebugStep("send_invoked", {
    currentChatId,
    hasEditor: !!editor,
    editorDestroyed: editor?.isDestroyed ?? null,
    editorIsEmpty: editor?.isEmpty ?? null,
    textLength: editorTextLength,
  });

  if (!editor || !hasActualContent(editor)) {
    console.warn("[handleSend] Aborting send because editor has no actual content", {
      currentChatId,
      hasEditor: !!editor,
      editorDestroyed: editor?.isDestroyed ?? null,
      editorIsEmpty: editor?.isEmpty ?? null,
      textLength: editorTextLength,
    });
    vibrateMessageField();
    return;
  }
  let projectFocusIntent: ProjectFocusSendIntent | null = null;
  try {
    // The visible composer can be rebound while the click path awaits local DB
    // readiness. Resolve Project authority from the immutable document captured
    // at the user's click, rather than a later editor instance/state.
    projectFocusIntent = extractProjectFocusSendIntent(
      projectFocusDocumentAtSendRequest ?? editor.getJSON(),
    );
  } catch (error) {
    if (error instanceof ProjectFocusSendPreflightError && error.code === "MULTIPLE_PROJECTS") {
      notificationStore.error("A message can activate one Project at a time.");
      vibrateMessageField();
      return;
    }
    throw error;
  }

  // CRITICAL: Prevent double-sends. On mobile, rapid taps or touch+click can
  // fire this function twice before the first async call reaches setHasContent(false).
  // A double-send during new-chat creation can cause two different chat IDs to be
  // created, leading to messages being routed to the wrong chat (e.g., the user sees
  // their message in the "for everyone" intro chat instead of the new chat).
  if (sendInProgress) {
    recordSendDebugStep("send_guard_rejected", {
      activeSendPhase: activeSendDebugPhase?.step ?? null,
      activeSendPhaseStartedAt: activeSendDebugPhase?.timestamp ?? null,
    });
    console.warn(
      "[handleSend] Send already in progress, ignoring duplicate call",
      { currentChatId, textLength: editorTextLength },
    );
    return;
  }
  sendInProgress = true;
  const sendChatClaims = createSendClaimSet();
  try {
  recordSendDebugStep("send_guard_acquired", { currentChatId });
  recordSendPreparationPhase('send_accepted');
  // The accepted click owns the composer content. A debounced draft save still
  // pending here would fire during the privacy wait below, reload the new chat and
  // change the composer's owner, so the model restore aborts the send after its row
  // shows "sending" (TASK-1843: first send right after login never left).
  if (!options.preserveDraft) saveDraftDebounced.cancel();
  const submittedEditorDoc = editor.state.doc;
  const submittedEditorText = editor.getText();
  const submittedEditorJSON = structuredClone(editor.getJSON());
  const submittedEditorContent = structuredClone(submittedEditorJSON);
  // Privacy preferences hydrate asynchronously after a reload: a cold cache is
  // only authoritative once the encrypted account sync lands. Capturing earlier
  // makes assertCurrent() abort the send silently, so wait for that signal first
  // (the click's editor snapshot is already immutable).
  // A privacy choice made just before Send ("Keep this", "Never flag this word", a category)
  // is still being saved; its save reloads the preferences. Capturing now would see that
  // reload as a changed context and stop the send after it shows "sending", so let it land.
  const privacyChoicesSaved = !personalDataStore.hasPendingPrivacyMutations() || await personalDataStore.waitForPrivacyMutations().catch((error: unknown) => {
    console.error("[handleSend] Privacy choice did not finish saving:", error);
    return false;
  });
  if (!privacyChoicesSaved) {
    // The draft stays in the composer; the user sees why and can send again.
    notificationStore.error(get(text)("common.try_again"));
    return false;
  }
  if (!get(personalDataStore.enhancementReady)) await guestDeadline.bound(personalDataStore.waitForEnhancementReady(), "privacy_ready");
  const privacyAtClick = captureSendPrivacy(activePIIExclusions, undefined, options.knownPeopleStayVisible);
  const submittedEmbeds = submittedEmbedNodes(submittedEditorContent);
  for (const node of submittedEmbeds) {
    const attrs = node.attrs;
    if (attrs?.status === "finished" && attrs.uploadEmbedId &&
      (attrs.type === "image" || attrs.type === "recording")) {
      setSubmittedEmbedContentRef(submittedEditorContent, attrs.uploadEmbedId as string, attrs.id);
    }
  }
  // The fields of a recording are checked and stored one by one; such a send stops as before when
  // the settings are read again after that, instead of waiting and using those checks.
  const hasRecording = submittedEmbeds.some((node) => node.attrs?.type === "recording");
  let clearedEditorDoc: typeof submittedEditorDoc | null = null;
  let optimisticMessageDispatched = false;
  let optimisticMessage: Message | null = null;
  let originalMarkdownForEarlyScan: string | null = null;
  let dispatchedMessage: Message | null = null;
  let sendAccepted = false;
  let queuedDeferredSend = false;
  let persistedMessageId: string | null = null;
  let createdLocalChatId: string | null = null;
  let messageStoredIncognito = false;
  let chatBeforeSend: import("../../../types/chat").Chat | null = null;
  const clearSubmittedEditor = () => {
    if (options.preserveDraft || editor.isDestroyed || editor.state.doc !== submittedEditorDoc) return;
    resetEditorContent(editor, false);
    // The callback also reads attachment/preview state. Publish only after the
    // silent clear so it observes the empty document rather than sent embeds.
    setHasContent(false);
    clearedEditorDoc = editor.state.doc;
  };
  const restoreRejectedDraft = () => {
    if (!contextIsCurrent() || !clearedEditorDoc || editor.isDestroyed || editor.state.doc !== clearedEditorDoc) return;
    editor.commands.setContent(submittedEditorJSON);
    setHasContent(true);
    clearedEditorDoc = null;
  };
  const draftChatIdAtClick = get(draftEditorUIState).currentChatId;
  const sourceDemoIdAtClick = currentChatId && isPublicChat(currentChatId) ? currentChatId : null;
  const chatIdAtClick = sourceDemoIdAtClick
    ? crypto.randomUUID()
    : currentChatId ?? draftChatIdAtClick ?? crypto.randomUUID();
  // The composer's draft-only chat now belongs to this send: a racing
  // empty-draft cleanup must not delete it before the message is stored.
  sendChatClaims.claim(chatIdAtClick);
  sendChatClaims.claim(draftChatIdAtClick);
  const embedsReadyAtClick = submittedEmbeds.every((node) =>
    Boolean(node.attrs?.contentRef) &&
    !["uploading", "transcribing", "correcting"].includes(String(node.attrs?.status)));
  const earlyEmptyConnectedAccounts = embedsReadyAtClick
    ? chatSyncService.beginEmptyConnectedAccountLookup() : undefined;
  // A submission with ready embed references can leave the composer before any URL metadata,
  // draft-save, IndexedDB, or transport await. Its raw content stays in local
  // UI memory until the final PII-processed payload replaces the same row.
  const earlyRowSkip = options.preserveDraft ? 'preserved_draft'
    : !embedsReadyAtClick ? 'embed_not_ready'
    : !get(authStore).isAuthenticated ? 'anonymous'
    : get(forcedLogoutInProgress) ? 'logging_out'
    : get(editMessageStore) ? 'editing' : null;
  if (earlyRowSkip) recordSendPreparationPhase(`project_read_gate_${earlyRowSkip}`);
  if (!earlyRowSkip) {
    try {
      const rawMarkdown = tipTapToCanonicalMarkdown(submittedEditorContent).replace(/^\n+/, "");
      if (privacyAtClick.supported && privacyAtClick.enhanced && privacyAtClick.enabled
          && submittedEmbeds.length === 0 && rawMarkdown.length <= WEB_PII_MAX_ENHANCED_CHARS) {
        originalMarkdownForEarlyScan = rawMarkdown;
      }
      optimisticMessage = createMessagePayload(rawMarkdown, chatIdAtClick, [], teamSenderName);
      // ActiveChat supplies first-turn context for an unsent shell or a persisted
      // draft-only chat. Both have no messages; the immutable draft ID must match.
      const firstTurnAtClick = !currentChatId || (options.firstTurnContextAtClick === true
        && currentChatId === draftChatIdAtClick);
      const focusedSavedChat = !!currentChatId && options.focusedProjectChatAtClick === currentChatId;
      // Start the existing read during local send preparation. The focus pill
      // is only a scheduling hint. The sender still checks owner and freshness.
      const inlineUnfocused = !focusedSavedChat && chatSyncService.supportsUnfocusedInlineAdmitContext();
      const projectReadSkip = !firstTurnAtClick && !focusedSavedChat && !inlineUnfocused ? 'not_first_turn'
        : sourceDemoIdAtClick ? 'public_source'
        : sendContext.teamId ? 'team'
        : optimisticMessage.status !== 'sending' ? 'not_sending'
        : incognitoMode.get() ? 'incognito'
        : projectFocusIntent ? 'explicit_project'
        : broadcastToSiblings ? 'broadcast'
        : rawMarkdown.includes('```') ? 'code_block'
        : rawMarkdown.includes('embed_id') ? 'embed_reference'
        : rawMarkdown.includes('@memory') ? 'memory_reference'
        : rawMarkdown.includes('| ') ? 'table'
        : submittedEmbeds.length !== 0 ? 'attachments' : null;
      recordSendPreparationPhase(`project_read_gate_${projectReadSkip ?? 'eligible'}`);
      if (!projectReadSkip) {
        beginFreshProjectRoutingForSend({
          chatId: chatIdAtClick, messageId: optimisticMessage.message_id,
          draftChatId: draftChatIdAtClick, recordPhase: recordSendPreparationPhase, inlineUnfocused,
          ...(focusedSavedChat ? { focused: true as const } : {}),
        });
      }
      const provisionalChat = !currentChatId || sourceDemoIdAtClick
        ? ({ chat_id: chatIdAtClick, team_id: sendContext.teamId,
            source_demo_id: sourceDemoIdAtClick, messages_v: 1, title_v: 0, draft_v: 0,
            created_at: optimisticMessage.created_at, updated_at: optimisticMessage.created_at,
            last_edited_overall_timestamp: optimisticMessage.created_at,
          } as import("../../../types/chat").Chat)
        : undefined;
      saveDraftDebounced.cancel();
      noteChatMetadataTurn(chatIdAtClick, "", optimisticMessage.message_id);
      if (firstTurnAtClick && !sendContext.teamId && !sourceDemoIdAtClick && !incognitoMode.get()) {
        initialChatHistoryGate.register(chatIdAtClick, optimisticMessage.message_id);
      }
      recordSendPreparationPhase('optimistic_row_dispatch_begin');
      dispatch("sendMessage", { message: optimisticMessage, newChat: provisionalChat });
      recordSendPreparationPhase('optimistic_row_dispatched');
      dispatchedMessage = optimisticMessage;
      optimisticMessageDispatched = true;
      clearSubmittedEditor();
    } catch (error) {
      console.warn("[handleSend] Could not prepare immediate history row:", error);
    }
  }
  // OTel instrumentation: root span covering the entire send pipeline
  const tracer = getTracer();
  const rootSpan = tracer.startSpan('message.send.pipeline', {
    attributes: { 'message.chat_id': currentChatId || 'new' }
  });

  try {

  // The submitted row and editor clear above belong to the click. A saved chat's
  // encrypted model preference may still be restoring; resolve it for that same
  // click before building any durable payload or inference request.
  let selectedChatModel = 'auto';
  if (options.resolveModelSelection) {
    recordSendPreparationPhase('model_selection_begin');
    selectedChatModel = await guestDeadline.bound(options.resolveModelSelection(), "model_selection");
    recordSendPreparationPhase('model_selection_ready');
    recordSendDebugStep("model_selection_resolved");
    if (!contextIsCurrent()) return false;
  }

  const earlyScanInput = originalMarkdownForEarlyScan === null
    ? null : applyChatModelSendRouting(originalMarkdownForEarlyScan, selectedChatModel);
  while (earlyScanInput !== null && privacyAtClick.settingsBeingRead()) await privacyAtClick.untilSettingsRead();
  const earlyScan = earlyScanInput === null ? null : (() => {
    // Use a separate scan budget and placeholder allocator. Only reuse the
    // result if the actual serialized/routed text is byte-for-byte identical.
    privacyAtClick.assertCurrent();
    const snapshot = captureSendPrivacy(privacyAtClick.options.excludedIds ?? new Set(), privacyAtClick.mappings, options.knownPeopleStayVisible);
    recordSendPreparationPhase('message_privacy_early_begin');
    const fresh = () => redactTextForSend(earlyScanInput, snapshot, false)
      .then(result => ({ result }), error => ({ error }));
    type EarlyScan = Awaited<ReturnType<typeof fresh>>;
    return takePrewarmedScan<EarlyScan>(earlyScanInput, snapshot.policy)
      .then(prewarmed => {
        recordSendPreparationPhase(prewarmed ? 'privacy_scan_prewarm_reused' : 'privacy_scan_prewarm_missed');
        return prewarmed ?? fresh();
      })
      // A scan dropped from the queue or by a settings reload has no verdict: scan now, as strictly.
      .then(scan => 'error' in scan && scanNeverFinished(scan.error) ? fresh() : scan)
      .finally(() => recordSendPreparationPhase('message_privacy_early_settled'));
  })();

  // This author marker stays in the local Message. The transport builds its own
  // encrypted envelope and the server assigns the authoritative author hash.
  let teamAuthorHash: string | undefined;
  try {
    teamAuthorHash = sendContext.teamId && senderProfile.user_id
      ? await computeSHA256(senderProfile.user_id)
      : undefined;
    await guestDeadline.bound(chatDB.ensureReadyForSend(), "local_db_ready");
    recordSendDebugStep("local_db_ready_for_send");
  } catch (error) {
    if (error instanceof GuestSendPreparationTimeoutError) throw error;
    console.error("[handleSend] Local send preparation failed:", error);
    return false;
  }
  if (!contextIsCurrent()) return;

  // CRITICAL: Cancel any pending debounced draft save immediately.
  // Without this, fast typing + send within the 1200ms debounce window causes the
  // debounced save to fire AFTER the message is sent, re-saving the already-sent
  // content as a draft. The server also clears drafts on message receipt, but
  // the client's debounced save fires afterwards and re-creates the draft.
  console.debug("[handleSend] Preparing draft/deferred checks", { currentChatId });
  if (!options.preserveDraft && !optimisticMessageDispatched) saveDraftDebounced.cancel();
  const draftStateBeforeSend = get(draftEditorUIState);
  recordSendDebugStep("draft_state_read", {
    currentChatId,
    draftChatId: draftStateBeforeSend.currentChatId,
    isSaveInProgress: draftStateBeforeSend.isSaveInProgress,
  });
  console.debug("[handleSend] Draft state before send", {
    currentChatId,
    draftChatId: draftStateBeforeSend.currentChatId,
    isSaveInProgress: draftStateBeforeSend.isSaveInProgress,
  });
  if (
    draftStateBeforeSend.isSaveInProgress &&
    (!currentChatId ||
      !draftStateBeforeSend.currentChatId ||
      currentChatId === draftStateBeforeSend.currentChatId)
  ) {
    await waitForDraftSaveIdle();
  }

  // OTel: deferred send check span
  console.debug("[handleSend] Starting deferred embed scan", { currentChatId });
  const deferredCheckSpan = tracer.startSpan('message.send.deferred_check');
  recordSendDebugStep("deferred_scan_started", { currentChatId });
  // DEFERRED SEND: Detect embeds that are still in-flight.
  // Instead of blocking with a warning toast, we:
  //  1. Snapshot the editor state into a PendingSendContext (this function).
  //  2. Save the message to IndexedDB with status: "waiting_for_upload".
  //  3. Display it immediately in the chat history for instant visual feedback.
  //  4. When all blocking embeds finish (notified via window 'embedUploadFinished'),
  //     MessageInput.svelte re-runs the actual send path automatically.
  //
  // Blocking statuses:
  //  'uploading'   — file upload to S3 in flight; S3 keys not yet returned.
  //  'transcribing' — audio upload done but transcription pending.
  // NOT blocking:
  //  'processing'  — PDF OCR in flight; we send now and backend fills in OCR later via WebSocket.
  //
  // We collect blocking embed info (id, label) for progress tracking in the UI.
  interface BlockingEmbedInfo {
    id: string;
    label: string;
  }
  const blockingEmbeds: BlockingEmbedInfo[] = [];
  for (const node of submittedEmbeds) {
    if (node.attrs) {
      const st = node.attrs.status as string | undefined;
      if (st === "uploading" || st === "transcribing" || st === "correcting") {
        const label = (node.attrs.filename as string) ||
          (node.attrs.type === "recording" ? "Recording" : "Attachment");
        blockingEmbeds.push({ id: node.attrs.id as string, label });
      }
    }
  }

  deferredCheckSpan.end();
  console.debug("[handleSend] Deferred embed scan complete", {
    currentChatId,
    blockingEmbedCount: blockingEmbeds.length,
  });
  recordSendDebugStep("deferred_scan_complete", {
    currentChatId,
    blockingEmbedCount: blockingEmbeds.length,
  });

  if (blockingEmbeds.length > 0) {
    // -----------------------------------------------------------------------
    // DEFERRED SEND PATH
    // We cannot send right now — one or more embeds are still uploading.
    // Save the message optimistically with status:"waiting_for_upload" and
    // create a PendingSendContext so MessageInput can fire the actual send
    // once all embeds report finished via the embedUploadFinished window event.
    // -----------------------------------------------------------------------

    const deferredTeamId = sendContext.teamId;
    const deferredIncognitoMode = (
      await import("../../../stores/incognitoModeStore")
    ).incognitoMode.get();
    const isOrdinaryDeferredTeamChat =
      Boolean(deferredTeamId) && !isTeamAIInvocation(submittedEditorText);
    if (!contextIsCurrent()) {
      return;
    }
    if (
      isUnsupportedTeamIncognitoContext(
        deferredTeamId,
        deferredIncognitoMode,
      )
    ) {
      console.error(
        "[handleSend] Team chats cannot be queued in incognito mode",
      );
      vibrateMessageField();
      return;
    }

    // Determine / create the chatId exactly as the normal path would.
    // We must replicate just enough of the chat-id resolution logic here so
    // the message lands in the right chat.
    let deferredChatId = currentChatId;
    const draftStateDeferred = get(draftEditorUIState);
    if (!deferredChatId && draftStateDeferred.currentChatId) {
      deferredChatId = draftStateDeferred.currentChatId;
    } else if (!deferredChatId) {
      deferredChatId = crypto.randomUUID();
    }

    // If it's a demo/public chat, allocate a real UUID so the message stores correctly.
    if (deferredChatId && isPublicChat(deferredChatId)) {
      deferredChatId = crypto.randomUUID();
    }

    // Build a stub message payload with status "waiting_for_upload".
    // Content is empty string for now — the real markdown is serialized at dispatch time.
    const deferredMessageId = `${deferredChatId.slice(-10)}-${crypto.randomUUID()}`;
    let deferredNewLocalChat = false;
    const deferredMessage: Message = {
      message_id: deferredMessageId,
      chat_id: deferredChatId,
      role: "user",
      content: "", // Placeholder — overwritten when deferred send fires
      status: "waiting_for_upload",
      created_at: Math.floor(Date.now() / 1000),
      sender_name: teamSenderName,
      hashed_user_id: teamAuthorHash,
      encrypted_content: null,
    };

    // Save stub message to IndexedDB / incognito store so ChatHistory can show it.
    try {
      const { incognitoChatService } =
        await import("../../../services/incognitoChatService");
      const incognitoChat = await incognitoChatService
        .getChat(deferredChatId)
        .catch(() => null);
      if (!contextIsCurrent()) {
        return;
      }
      if (incognitoChat) {
        await incognitoChatService.addMessage(deferredChatId, deferredMessage);
      } else {
        // Create chat in IndexedDB if it doesn't exist yet
        const existingDeferred = await chatDB.getChat(deferredChatId);
        if (!contextIsCurrent()) {
          return;
        }
        if (existingDeferred && (existingDeferred.team_id ?? null) !== deferredTeamId) {
          console.warn("[handleSend] Deferred chat belongs to a different workspace", { deferredChatId });
          return;
        }
        if (!existingDeferred) {
          const nowDeferred = Math.floor(Date.now() / 1000);
          const newChatForDeferred: import("../../../types/chat").Chat = {
            chat_id: deferredChatId,
            team_id: deferredTeamId,
            encrypted_title: null,
            messages_v: 1,
            title_v: isOrdinaryDeferredTeamChat ? 1 : 0,
            draft_v: 0,
            encrypted_draft_md: null,
            encrypted_draft_preview: null,
            last_edited_overall_timestamp: deferredMessage.created_at,
            unread_count: 0,
            created_at: nowDeferred,
            updated_at: nowDeferred,
            processing_metadata: false,
            waiting_for_metadata:
              !deferredIncognitoMode && !isOrdinaryDeferredTeamChat,
            is_incognito: deferredIncognitoMode,
            source_demo_id: null,
          };
          if (deferredIncognitoMode) {
            await incognitoChatService.storeChat(newChatForDeferred);
            await incognitoChatService.addMessage(
              deferredChatId,
              deferredMessage,
            );
          } else {
            if (newChatForDeferred.team_id) {
              const chatKey = chatKeyManager.createKeyForNewChat(deferredChatId);
              newChatForDeferred.encrypted_chat_key = await wrapTeamChatKey(
                newChatForDeferred.team_id,
                chatKey,
              );
              if (isOrdinaryDeferredTeamChat) {
                newChatForDeferred.encrypted_title = await encryptWithChatKey(
                  teamChatTitleFromMessage(submittedEditorText),
                  chatKey,
                );
              }
            }
            if (!contextIsCurrent()) {
              return;
            }
            await chatDB.addChat(newChatForDeferred);
            await chatDB.saveMessage(deferredMessage);
            deferredNewLocalChat = true;
          }
          window.dispatchEvent(
            new CustomEvent("localChatListChanged", {
              detail: { chat_id: deferredChatId },
            }),
          );
        } else {
          await chatDB.saveMessage(deferredMessage);
          if (draftStateDeferred.currentChatId === deferredChatId && existingDeferred.messages_v === 0) {
            await chatDB.updateChat({ ...existingDeferred, messages_v: 1,
              last_edited_overall_timestamp: deferredMessage.created_at,
              updated_at: Math.floor(Date.now() / 1000) });
            deferredNewLocalChat = true;
          }
        }
      }
    } catch (deferredSaveErr) {
      console.error(
        "[handleSend] Failed to save deferred message to IndexedDB:",
        deferredSaveErr,
      );
      // Fall through — show in UI optimistically even if IDB write failed
    }

    // Snapshot ALL embed nodes in the editor (blocking and non-blocking) so we can
    // reconstruct the final markdown later without needing the live editor.
    // The upload callbacks in embedHandlers.ts will store finished embed data in
    // EmbedStore (with contentRef). The deferred sender reads EmbedStore when it fires.
    const { addPendingSend } =
      await import("../../../stores/pendingUploadStore");
    if (!contextIsCurrent()) {
      return;
    }
    const embedSnapshots = new Map<
      string,
      import("../../../stores/pendingUploadStore").DeferredEmbedSnapshot
    >();
    for (const node of submittedEmbeds) {
      if (node.attrs) {
        const id = node.attrs.id as string;
        embedSnapshots.set(id, {
          embedId: id,
          embedType: (node.attrs.type as string) || "file",
          filename: (node.attrs.filename as string) || "Attachment",
          uploadEmbedId: (node.attrs.uploadEmbedId as string) || null,
          contentRef: (node.attrs.contentRef as string) || null,
          title: (node.attrs.title as string) || null,
          transcript: (node.attrs.transcript as string) || null,
          transcriptOriginal: (node.attrs.transcriptOriginal as string) || null,
          transcriptCorrected: (node.attrs.transcriptCorrected as string) || null,
          useCorrected: (node.attrs.useCorrected as boolean) ?? null,
          correctionModel: (node.attrs.correctionModel as string) || null,
          duration: (node.attrs.duration as string) || null,
          waveform: node.attrs.waveform ?? null,
          model: (node.attrs.model as string) || null,
        });
      }
    }

    // The upload can finish between the initial blocking scan and pending-send
    // registration, which would otherwise miss the only embedUploadFinished event.
    const stillBlockingEmbedIds = new Set(blockingEmbeds.map((e) => e.id));
    for (const { id } of blockingEmbeds) {
      const snapshot = embedSnapshots.get(id);
      if (snapshot?.contentRef) {
        stillBlockingEmbedIds.delete(id);
      }
    }

    // Build per-embed progress map for the store.
    const embedProgressMap = new Map(
      blockingEmbeds.map((e) => {
        const isStillBlocking = stillBlockingEmbedIds.has(e.id);
        return [
          e.id,
          {
            embedId: e.id,
            status: isStillBlocking ? "uploading" : "finished",
            uploadPercent: isStillBlocking ? 0 : 100,
            label: e.label,
          },
        ];
      }),
    );

    const pendingContext = {
      pendingId: `${deferredMessageId}-pending`,
      chatId: deferredChatId,
      messageId: deferredMessageId,
      newLocalChat: deferredNewLocalChat,
      editorSnapshot: submittedEditorContent,
      embedSnapshots,
      blockingEmbedIds: stillBlockingEmbedIds,
      embedProgress: embedProgressMap,
      createdAt: Date.now(),
      piiExclusions: new Set(privacyAtClick.options.excludedIds),
      ignoredEmbedUrls: [...ignoredEmbedUrlsAtClick],
      piiRewriteMappings: structuredClone(privacyAtClick.mappings),
      modelSelection: selectedChatModel,
      partialMarkdown: "",
    };

    // Register in pendingUploadStore.
    // The editor will be CLEARED after this — the user is free to navigate away.
    // When all blocking embeds finish (notified via embedUploadFinished), the
    // deferred sender reconstructs the final markdown from editorSnapshot +
    // EmbedStore data and sends the message without needing the live editor.
    if (!contextIsCurrent()) {
      return;
    }
    if (privacyAtClick.supported) deferredSendPrivacy.set(pendingContext, privacyAtClick);
    addPendingSend(pendingContext);

    // Optimistically show the stub message in the chat UI immediately.
    // The message stays at status "waiting_for_upload" until the deferred send fires.
    dispatch("sendMessage", { message: deferredMessage });

    // CLEAR the editor so the user can navigate to other chats, type new messages,
    // and interact freely. Upload callbacks in embedHandlers.ts will try to update
    // TipTap nodes but the nodes won't exist anymore — that's fine, the callbacks
    // already store embed data in EmbedStore independently.
    editor.commands.clearContent(false);
    setHasContent(false);
    if (privacyAtClick.supported) {
      deferredSubmittedDrafts.set(pendingContext, { editor, document: editor.state.doc, chatId: deferredChatId });
    }
    editor.commands.blur();

    console.info(
      `[handleSend] Deferred send queued for chat ${deferredChatId.slice(-6)}: blocking on ${stillBlockingEmbedIds.size} embed(s), editor cleared`,
    );
    if (stillBlockingEmbedIds.size === 0) {
      void dispatchPendingSendWithPrivacyRetry(pendingContext);
    }
    rootSpan.setAttribute('message.send.deferred', true);
    queuedDeferredSend = true;
    return true; // Durable deferred queue accepted the message; upload completion sends it.
  }

  recordSendPreparationPhase('recording_privacy_begin');
  const recordingPIIMappings = await guestDeadline.bound(redactRecordingFieldsForSend(submittedEditorContent, privacyAtClick), "recording_privacy_scan");
  recordSendPreparationPhase('recording_privacy_ready');
  while (!hasRecording && privacyAtClick.settingsBeingRead()) await privacyAtClick.untilSettingsRead();
  privacyAtClick.assertCurrent();

  // OTel: embed registration span (image + audio embeds, includes dynamic imports)
  const embedRegSpan = tracer.startSpan('message.send.embed_registration');
  // =========================================================================
  // UPLOADED IMAGE EMBED REGISTRATION
  // For each 'image' embed that has been successfully uploaded (status: 'finished',
  // uploadEmbedId present), build a TOON content object and store it in EmbedStore.
  // This sets contentRef on the node so serializeEmbedToMarkdown can emit a proper
  // embed reference: ```json\n{"type":"image","embed_id":"..."}\n```
  // =========================================================================
  try {
    // Collect nodes that need contentRef set
    interface UploadedImageNode {
      attrs: Record<string, unknown>;
    }
    const uploadedImageNodes: UploadedImageNode[] = [];
    for (const node of submittedEmbeds) {
      if (node.attrs?.type === "image" && node.attrs.status === "finished" && node.attrs.uploadEmbedId) {
        uploadedImageNodes.push({ attrs: { ...node.attrs } });
      }
    }

    if (uploadedImageNodes.length > 0) {
      const { encode: toonEncode } = await import("@toon-format/toon");
      const { embedStore } = await import("../../../services/embedStore");

      for (const { attrs } of uploadedImageNodes) {
      const uploadEmbedId = attrs.uploadEmbedId as string;

      // Build TOON content mirroring the images/generate embed structure so that
      // existing image crypto utilities (fetchAndDecryptImage) can decrypt and
      // display the image. The images.view skill also expects this shape.
      //
      // embed_ref is set to the filename so that inline embed links like
      // [camera_1772448256162.jpg](embed:camera_1772448256162.jpg) can be
      // resolved via embedStore.resolveByRef() — both in the current session
      // (via the in-memory registerEmbedRef call below) and after reload
      // (via the cold-load path which reads embed_ref from TOON content).
      const embedContent = {
        app_id: "images",
        skill_id: "upload",
        type: "image",
        status: "finished",
        filename: attrs.filename || null,
        embed_ref: attrs.filename || null,
        content_hash: attrs.contentHash || null,
        s3_base_url: attrs.s3BaseUrl || null,
        files: attrs.s3Files || null,
        aes_key: attrs.aesKey || null,
        aes_nonce: attrs.aesNonce || null,
        vault_wrapped_aes_key: attrs.vaultWrappedAesKey || null,
        ai_detection: attrs.aiDetection || null,
      };

      let toonContent: string;
      try {
        toonContent = toonEncode(embedContent);
      } catch {
        toonContent = JSON.stringify(embedContent);
      }

      const now = Date.now();
      const textPreview = (attrs.filename as string) || "Uploaded image";

      // Store in EmbedStore — will be encrypted and sent with the message payload
      await embedStore.put(
        `embed:${uploadEmbedId}`,
        {
          embed_id: uploadEmbedId,
          type: "images-image", // Frontend type for uploaded user images
          status: "finished",
          content: toonContent,
          text_preview: textPreview,
          createdAt: now,
          updatedAt: now,
        },
        "images-image",
      );

      // Register the embed_ref → embed_id mapping in the in-memory index so
      // that inline embed links (e.g. [filename](embed:filename)) resolve
      // immediately in this session without waiting for a cold-load path.
      if (attrs.filename) {
        embedStore.registerEmbedRef(
          attrs.filename as string,
          uploadEmbedId,
          "images",
        );
      }

      console.debug(
        `[handleSend] Registered uploaded image embed ${uploadEmbedId} in EmbedStore`,
      );

      // The click snapshot already contains this canonical reference. The
      // composer may now contain a different draft, so leave its nodes alone.
      setSubmittedEmbedContentRef(submittedEditorContent, uploadEmbedId, attrs.id);
      }
    }
  } catch (embedRegError) {
    console.error(
      "[handleSend] Error registering uploaded image embeds:",
      embedRegError,
    );
    // Non-fatal: message will still send but image embeds may not be stored correctly.
    // Surface the error so it's visible (no silent failures).
    throw embedRegError;
  }

  // =========================================================================
  // AUDIO RECORDING EMBED REGISTRATION
  // For each 'recording' embed that has been successfully uploaded and
  // transcribed (status: 'finished', uploadEmbedId present), build a TOON
  // content object and store it in EmbedStore so the serializer can emit a
  // proper embed reference: ```json\n{"type":"audio-recording","embed_id":"..."}\n```
  // The TOON content stores all S3/AES metadata plus the transcript text so
  // the backend can inject it as context for the LLM.
  // =========================================================================
  try {
    interface UploadedRecordingNode {
      attrs: Record<string, unknown>;
    }
    const uploadedRecordingNodes: UploadedRecordingNode[] = [];
    for (const node of submittedEmbeds) {
      if (node.attrs?.type === "recording" && node.attrs.status === "finished" && node.attrs.uploadEmbedId) {
        uploadedRecordingNodes.push({ attrs: { ...node.attrs } });
      }
    }

    if (uploadedRecordingNodes.length > 0) {
      const { encode: toonEncodeAudio } = await import("@toon-format/toon");
      const { embedStore: audioEmbedStore } =
        await import("../../../services/embedStore");

      for (const { attrs } of uploadedRecordingNodes) {
      const uploadEmbedId = attrs.uploadEmbedId as string;

      // Build TOON content for the audio recording embed.
      // The backend audio skill (transcribe) expects this shape.
      // model is included so RecordingRenderer.ts can display "0:42 · voxtral-mini-2602"
      // in the read-only subtitle when loading from EmbedStore.
      const selectedTranscript = selectAudioTranscriptUseCorrected({
        transcript: attrs.transcript as string | null | undefined,
        transcriptOriginal: attrs.transcriptOriginal as string | null | undefined,
        transcriptCorrected: attrs.transcriptCorrected as string | null | undefined,
        useCorrected: attrs.useCorrected as boolean | null | undefined,
      });
      const embedContent = {
        app_id: "audio",
        skill_id: "transcribe",
        type: "audio-recording",
        status: "finished",
        title: attrs.title || null,
        filename: attrs.filename || null,
        duration: attrs.duration || null,
        waveform: attrs.waveform || null,
        mime_type: attrs.mimeType || null,
        transcript: selectedTranscript.transcript || null,
        transcript_original: attrs.transcriptOriginal || null,
        transcript_corrected: attrs.transcriptCorrected || null,
        use_corrected: typeof attrs.useCorrected === "boolean" ? selectedTranscript.useCorrected : null,
        correction_model: attrs.correctionModel || null,
        model: (attrs.model as string) || null,
        s3_base_url: attrs.s3BaseUrl || null,
        files: attrs.s3Files || null,
        aes_key: attrs.aesKey || null,
        aes_nonce: attrs.aesNonce || null,
        vault_wrapped_aes_key: attrs.vaultWrappedAesKey || null,
      };

      let toonContent: string;
      try {
        toonContent = toonEncodeAudio(embedContent);
      } catch {
        toonContent = JSON.stringify(embedContent);
      }

      const now = Date.now();
      const textPreview =
        (attrs.title as string) ||
        (attrs.transcript as string) ||
        (attrs.filename as string) ||
        "Voice note";

      privacyAtClick.assertCurrent();
      await audioEmbedStore.put(
        `embed:${uploadEmbedId}`,
        {
          embed_id: uploadEmbedId,
          type: "audio-recording",
          status: "finished",
          content: toonContent,
          text_preview: textPreview,
          createdAt: now,
          updatedAt: now,
        },
        "audio-recording",
      );

      console.debug(
        `[handleSend] Registered audio recording embed ${uploadEmbedId} in EmbedStore`,
      );

      setSubmittedEmbedContentRef(submittedEditorContent, uploadEmbedId, attrs.id);
      }
    }
  } catch (recEmbedRegError) {
    console.error(
      "[handleSend] Error registering audio recording embeds:",
      recEmbedRegError,
    );
    throw recEmbedRegError;
  }

  while (!hasRecording && privacyAtClick.settingsBeingRead()) await privacyAtClick.untilSettingsRead();
  privacyAtClick.assertCurrent();

  // NOTE: PDF embed registration is intentionally NOT done here.
  // PDF dedup is disabled (see internal_api.py). Every PDF upload triggers
  // fresh OCR which delivers the full TOON via send_embed_data. Registering
  // a minimal TOON here would overwrite the full OCR cache on the server.
  embedRegSpan.end();

  // Serialize the submitted click snapshot, including upload references,
  // without incorporating a newer draft typed during registration.
  const editorContent = submittedEditorContent;
  if (
    !editorContent ||
    !editorContent.content ||
    editorContent.content.length === 0
  ) {
    console.warn("[handleSend] No editor content available", {
      currentChatId,
      textLength: editorTextLength,
      editorContent,
    });
    vibrateMessageField();
    return;
  }

  // Convert to markdown
  let markdown = tipTapToCanonicalMarkdown(editorContent);
  recordSendDebugStep("markdown_converted", {
    currentChatId,
    markdownLength: markdown.length,
  });
  console.info("[handleSend] Editor content converted to markdown", {
    currentChatId,
    markdownLength: markdown.length,
  });

  // Strip leading empty lines that were auto-prepended to allow cursor placement
  // before the first embed node (see ensureLeadingParagraph in embedHandlers.ts).
  // Leading newlines are meaningless to the LLM and produce an ugly blank first line.
  markdown = applyChatModelSendRouting(markdown.replace(/^\n+/, ""), selectedChatModel);

  // CRITICAL: Process URLs before sending to convert them to proper embeds
  // This ensures that when user types "summarize https://example.com" and presses Enter,
  // the URL is converted to an embed with metadata fetched from the preview server.
  // The embed will be:
  // 1. Stored in EmbedStore for client-side access
  // 2. Sent with the message to the server
  // 3. Cached server-side for LLM inference (so LLM gets the URL metadata)
  recordSendPreparationPhase('message_urls_begin');
  const urlSpan = tracer.startSpan('message.send.url_processing');
  recordSendDebugStep("url_processing_started", { currentChatId });
  try {
    if (get(authStore).isAuthenticated) {
      markdown = await processUrlsBeforeSend(markdown, ignoredEmbedUrlsAtClick);
      recordSendDebugStep("url_processing_complete", {
        currentChatId,
        markdownLength: markdown.length,
      });
    } else {
      // Anonymous free usage is text-only: do not create URL/file embeds or upload metadata.
      recordSendDebugStep("url_processing_skipped_anonymous", { currentChatId });
    }
  } catch (error) {
    console.error("[handleSend] Error processing URLs before send:", error);
    // Continue with original markdown if URL processing fails
    recordSendDebugStep("url_processing_failed", {
      currentChatId,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    urlSpan.end();
    recordSendPreparationPhase('message_urls_settled');
  }

  while (!hasRecording && privacyAtClick.settingsBeingRead()) await privacyAtClick.untilSettingsRead();
  privacyAtClick.assertCurrent();

  // OTel: PII detection span
  recordSendPreparationPhase('message_privacy_begin');
  const piiSpan = tracer.startSpan('message.send.pii_detection');
  // PII ANONYMIZATION: Detect and replace sensitive data with placeholders
  // This protects user privacy by ensuring emails, API keys, credit cards, etc.
  // are not sent to the server in plain text.
  // Users can click on highlighted PII in the editor to exclude specific matches.
  // The PII mappings are stored encrypted with the message for later restoration.
  //
  // Respects personalDataStore settings:
  // - If masterEnabled is false, only secrets are detected (they are always hidden)
  // - Disabled categories are skipped (user can toggle individual PII types)
  // - User-defined personal data entries (names, addresses, etc.) are also detected
  let piiMappingsForStorage: PIIMapping[] = recordingPIIMappings;
  let privacyExcludedOriginals = new Set<string>();
  let checkedText: { text: string; result: CheckedText } | null = null;
  recordSendDebugStep("pii_detection_started", { currentChatId });
  try {
    // Supported web hosts retain one immutable policy through the send.
    const scanPrivacy = privacyAtClick.supported ? privacyAtClick : captureSendPrivacy(privacyAtClick.options.excludedIds ?? new Set(), undefined, options.knownPeopleStayVisible);
    const prepared = earlyScan && markdown === earlyScanInput
      ? await guestDeadline.bound(earlyScan, "privacy_scan") : undefined;
    while (!hasRecording && scanPrivacy.settingsBeingRead()) await scanPrivacy.untilSettingsRead();
    scanPrivacy.assertCurrent();
    if (prepared && 'error' in prepared) {
      if (prepared.error instanceof PrivacySendContextChangedError) throw prepared.error;
      failEnhancedPrivacyScan(scanPrivacy);
    }
    const usable = prepared && 'result' in prepared && checkIsFromLastReading(prepared.result, scanPrivacy) ? prepared.result : null;
    const redacted = usable ?? await guestDeadline.bound(redactTextForSend(markdown, scanPrivacy), "privacy_scan");
    if (scanPrivacy === privacyAtClick) checkedText = { text: markdown, result: redacted };
    if (usable) recordSendPreparationPhase('message_privacy_early_reused');
    markdown = redacted.markdown;
    piiMappingsForStorage = mergePIIMappingsForStorage(recordingPIIMappings, redacted.mappings);
    privacyExcludedOriginals = redacted.excludedOriginals;
  } catch (error) {
    if (privacyAtClick.supported || error instanceof PrivacySendContextChangedError ||
        error instanceof GuestSendPreparationTimeoutError) throw error;
    console.error("[handleSend] Error in PII anonymization:", error);
    recordSendDebugStep("pii_detection_failed", { currentChatId });
  } finally {
    piiSpan.end();
    recordSendPreparationPhase('message_privacy_settled');
  }
  /** Asked with no pause before the message leaves: is its check still from the last reading? */
  const mustCheckAgain = () => !!checkedText && !hasRecording &&
    (privacyAtClick.settingsBeingRead() || (get(personalDataStore.enhancementReady) && !checkIsFromLastReading(checkedText.result, privacyAtClick)));
  const checkAgain = async () => {
    if (checkedText) checkedText.result = await checkAgainAfterReading(checkedText.text, checkedText.result, privacyAtClick);
  };
  recordSendDebugStep("pii_detection_complete", {
    currentChatId,
    piiMappingCount: piiMappingsForStorage.length,
  });

  // Check if a new chat suggestion was clicked - if so, track it for deletion
  recordSendDebugStep("suggestion_tracker_import_started", { currentChatId });
  const { consumeClickedSuggestion } =
    await guestDeadline.bound(import("../../../stores/suggestionTracker"), "suggestion_tracker_import");
  recordSendDebugStep("suggestion_tracker_import_complete", { currentChatId });
  const encryptedSuggestionToDelete = consumeClickedSuggestion();
  recordSendDebugStep("suggestion_consumed", {
    currentChatId,
    hasSuggestionToDelete: !!encryptedSuggestionToDelete,
  });

  if (encryptedSuggestionToDelete) {
    // Delete from local IndexedDB immediately
    try {
      const { chatDB } = await import("../../../services/db");

      const allSuggestions = await guestDeadline.bound(chatDB.getAllNewChatSuggestions(), "suggestion_cleanup");

      const suggestionToDelete = allSuggestions.find(
        (s) => s.encrypted_suggestion === encryptedSuggestionToDelete,
      );

      if (suggestionToDelete) {
        // Delete directly by ID instead of re-encrypting text
        // This avoids encryption mismatch issues
        await chatDB.deleteNewChatSuggestionById(suggestionToDelete.id);
      } else {
        console.warn("[handleSend] New chat suggestion not found in DB, skipping deletion");
      }
    } catch (error) {
      console.error("[handleSend] Failed to delete new chat suggestion from local IndexedDB:", error);
      // Continue with message send even if deletion fails
    }
  }

  const isForcedLogoutInProgress = get(forcedLogoutInProgress);
  const isAuthenticatedForSend = get(authStore).isAuthenticated;
  recordSendDebugStep("session_state_checked", {
    currentChatId,
    forcedLogoutInProgress: isForcedLogoutInProgress,
    isAuthenticated: isAuthenticatedForSend,
  });

  if (isForcedLogoutInProgress) {
    console.error(
      "[handleSend] Cannot send message - forced logout in progress",
    );
    notificationStore.error("Session expired. Please log in again.");
    return;
  }

  let chatIdToUse = optimisticMessage ? chatIdAtClick : currentChatId;
  let chatToUpdate: import("../../../types/chat").Chat | null = null;
  let isNewChatCreation = false;
  let didCreateMessagePayload = false;
  let messagePayload: Message; // Defined here to be accessible for sendNewMessage
  let reservedPersonalTurn: PersonalChatTurn | null = null;

  try {
    if (!isAuthenticatedForSend) {
      recordSendDebugStep("anonymous_send_path_started", { currentChatId });
      const anonymousStatus = await guestDeadline.bound(refreshAnonymousFreeUsageStatus(), "guest_access_status");
      if (!anonymousStatus) {
        // Unknown access is not an exhausted allowance: say what happened, keep the draft.
        notificationStore.error(get(text)("enter_message.guest_access_status_unavailable"));
        vibrateMessageField();
        return false;
      }
      if (anonymousStatus.active !== true || anonymousStatus.can_send_text === false) {
        showAnonymousDailyCreditsExhaustedNotification();
        vibrateMessageField();
        return;
      }
      while (mustCheckAgain()) await checkAgain();
      privacyAtClick.assertCurrent();
      const anonymousResult = await anonymousChatStorage.sendTextMessage({
        markdown,
        currentChatId,
        sourceDemoId: currentChatId && isPublicChat(currentChatId) ? currentChatId : null,
        onPending: async (pending) => {
          dispatch("sendMessage", {
            message: pending.userMessage,
            newChat: pending.isNewChat ? pending.chat : undefined,
          });
          clearSubmittedEditor();
        },
      });
      sendAccepted = true;
      if (anonymousResult?.rejectionReason === "anonymous_usage_limit") {
        markAnonymousFreeUsageExhausted();
        showAnonymousDailyCreditsExhaustedNotification();
      }
      if (!options.preserveDraft && clearedEditorDoc && editor.state.doc === clearedEditorDoc) {
        const anonymousDraftChatId = get(draftEditorUIState).currentChatId;
        await clearCurrentDraft(anonymousDraftChatId
          ? { editor, document: clearedEditorDoc, chatId: anonymousDraftChatId }
          : undefined);
      }
      if (anonymousResult?.rejectionReason !== "anonymous_usage_limit") {
        void refreshAnonymousFreeUsageStatus();
      }
      return true;
    }

    recordSendDebugStep("authenticated_send_path_started", { currentChatId });
    if (!contextIsCurrent()) return;

    // Check if there's already a chat with a draft (created during typing)
    const draftState = get(draftEditorUIState);
    if (!chatIdToUse && draftState.currentChatId) {
      // Use the existing chat that was created for the draft
      chatIdToUse = draftState.currentChatId;
      console.info(
        `[handleSend] Using existing draft chat ${chatIdToUse} for message`,
      );
    } else if (!chatIdToUse) {
      // Only create a new chat if there's no current chat and no draft chat
      chatIdToUse = crypto.randomUUID();
      isNewChatCreation = true;
      console.info(`[handleSend] Creating new chat ${chatIdToUse} for message`);
    }

    // CRITICAL: Check if we're sending a message to a demo/legal chat (public chat)
    // If so, we MUST generate a new UUID for the chat so it becomes a regular chat
    // This ensures:
    // 1. The chat can't be identified as demo/legal later
    // 2. Message IDs use proper format {last_10_chars_of_UUID}-{uuid_v4} instead of deriving from a static public-chat ID.
    let sourceDemoId: string | null = sourceDemoIdAtClick;
    if (chatIdToUse && isPublicChat(chatIdToUse)) {
      sourceDemoId = chatIdToUse;
      const oldChatId = chatIdToUse;
      chatIdToUse = crypto.randomUUID();
      isNewChatCreation = true;
      console.info(
        `[handleSend] 🔄 Converting public chat ${oldChatId} to regular chat ${chatIdToUse} - user sent message to demo/legal chat`,
      );
    }

    // Check whether this ID already has a local chat record. ActiveChat stores a
    // temporary new-chat ID in draft state before the chat/key exists; that must
    // not be treated as an existing draft chat.
    sendChatClaims.claim(chatIdToUse);
    recordSendDebugStep("send_chat_classification_started", {
      currentChatId,
      chatIdToUse,
      draftChatId: draftState.currentChatId,
      isNewChatCreation,
    });
    let existingChatCheck: import("../../../types/chat").Chat | null =
      await getRawChatForSendClassification(chatIdToUse);
    if (!existingChatCheck) {
      try {
        const { incognitoChatService } =
          await import("../../../services/incognitoChatService");
        existingChatCheck = await incognitoChatService.getChat(chatIdToUse);
      } catch (incognitoLookupError) {
        console.debug(
          "[handleSend] Incognito chat lookup failed while checking draft chat existence:",
          incognitoLookupError,
        );
      }
    }

    if (!contextIsCurrent()) return;
    if (existingChatCheck && (existingChatCheck.team_id ?? null) !== sendContext.teamId) {
      console.warn("[handleSend] Chat belongs to a different workspace", { chatIdToUse });
      return;
    }

    let existingChatHasUsableKey = false;
    if (existingChatCheck) {
      if (existingChatCheck.is_incognito || isPublicChat(chatIdToUse)) {
        existingChatHasUsableKey = true;
      } else if (chatKeyManager.getKeySync(chatIdToUse)) {
        existingChatHasUsableKey = true;
      }

      const isDraftOnlyChatMissingKey = isDraftOnlyChatMissingDurableKey({
        draftChatId: draftState.currentChatId,
        chatIdToUse,
        existingChat: existingChatCheck,
      });
      if (isDraftOnlyChatMissingKey) {
        console.warn(
          `[handleSend] Draft chat ${chatIdToUse} exists without a usable key; treating it as new chat creation`,
        );
        existingChatCheck = null;
      }
    }

    const isUsingDraftChat = shouldDispatchDraftChatAsNewChat({
      currentChatId,
      draftChatId: draftState.currentChatId,
      chatIdToUse,
      existingChat: existingChatCheck,
      existingChatHasUsableKey,
    });
    chatBeforeSend = existingChatCheck ? { ...existingChatCheck } : null;

    recordSendDebugStep("send_chat_classification_complete", {
      currentChatId,
      chatIdToUse,
      draftChatId: draftState.currentChatId,
      hasExistingChat: !!existingChatCheck,
      existingChatHasUsableKey,
      isUsingDraftChat,
      messagesV: existingChatCheck?.messages_v ?? null,
    });

    // Check if we're dealing with a temporary chat ID (not a real chat in local storage)
    // This happens when ActiveChat pre-allocates a temporaryChatId for the new-chat UI.
    const isTemporaryChat = !existingChatCheck && !isNewChatCreation;
    if (isTemporaryChat) {
      // For temporary chats, we need to create a new chat
      isNewChatCreation = true;
      console.info(
        `[handleSend] Detected temporary chat ID ${chatIdToUse} (not in DB), treating as new chat creation`,
      );
    }

    // No need to fetch current title - server will send metadata after preprocessing

    // =============================================================================
    // AUTO-DISMISS PENDING PERMISSION DIALOG (LOCAL ONLY)
    // =============================================================================
    // If user sends a new message while a permission dialog is visible for this chat,
    // we dismiss it locally WITHOUT sending a WebSocket rejection to the server.
    //
    // WHY LOCAL-ONLY: Sending an explicit rejection via WebSocket triggers the server's
    // _trigger_continuation() which creates a new Celery task for the OLD message.
    // Then the new message ALSO creates a Celery task, resulting in TWO AI responses.
    //
    // Instead, we only create the "rejected" system message locally for UI display.
    // The server's main_processor.py already auto-rejects the pending context when it
    // receives the new message (deletes from Redis + sends dismiss event to other devices).
    const currentPermissionRequestId =
      appSettingsMemoriesPermissionStore.getCurrentRequestId();
    const currentPermissionChatId =
      appSettingsMemoriesPermissionStore.getCurrentChatId();

    if (currentPermissionRequestId && currentPermissionChatId === chatIdToUse) {
      console.info(
        `[handleSend] Auto-dismissing permission dialog locally for request ${currentPermissionRequestId} ` +
          `(user sent new message to chat ${chatIdToUse})`,
      );

      // LOCAL-ONLY dismiss: create "rejected" system message + clear dialog UI
      // Does NOT send WebSocket rejection (avoids duplicate AI response)
      try {
        const { handlePermissionDialogLocalDismiss } =
          await import("../../../services/chatSyncServiceHandlersAppSettings");
        await handlePermissionDialogLocalDismiss(
          chatSyncService,
          currentPermissionRequestId,
        );
        console.info(
          "[handleSend] Permission dialog locally dismissed and rejected response recorded",
        );
      } catch (dismissError) {
        console.error(
          "[handleSend] Error auto-dismissing permission dialog:",
          dismissError,
        );
        // Continue with sending the message even if dismiss fails
        // At minimum, clear the dialog UI
        appSettingsMemoriesPermissionStore.clear();
      }
    }

    // Create new message payload using the processed markdown and determined chatIdToUse
    // The markdown has already been processed to convert URLs to embed references
    // Include PII mappings so they can be encrypted and stored with the message
    const payloadSpan = tracer.startSpan('message.send.payload_creation');
    messagePayload = createMessagePayload(
      markdown,
      chatIdToUse,
      piiMappingsForStorage,
      teamSenderName,
      optimisticMessage?.message_id,
    );
    holdMessageInPreparation(messagePayload.message_id);
    noteChatMetadataTurn(chatIdToUse, "", messagePayload.message_id);
    registerPersonalPrivacyExclusions(messagePayload, privacyExcludedOriginals);
    messagePayload.hashed_user_id = teamAuthorHash;
    didCreateMessagePayload = true;
    // Reserve before the optimistic IndexedDB write. A second click can start
    // while this one is still doing local work, but may not preflight first.
    if (!existingChatCheck?.team_id && !existingChatCheck?.is_incognito
      && !existingChatCheck?.is_sub_chat && !existingChatCheck?.parent_id) {
      reservedPersonalTurn = reservePersonalChatTurn(chatIdToUse, messagePayload.message_id);
    }
    if (options.preserveDraft) messagePayload.preserve_draft = true;
    ((messagePayload as unknown) as Record<string, unknown>).broadcast = broadcastToSiblings;

    if (!contextIsCurrent()) return;

    // Optimistically cache the last message so the chat list can show "Sending..." immediately
    // (prevents a brief empty chat row while active chat selection/metadata settles)
    chatListCache.setLastMessage(chatIdToUse, messagePayload);
    payloadSpan.end();

    // Show the submitted snapshot as soon as its payload exists. Local chat
    // creation, encryption, and transport can all take time; the composer is
    // available for the next draft while those operations continue.
    const provisionalChat = isNewChatCreation || isUsingDraftChat
      ? (existingChatCheck ?? {
          chat_id: chatIdToUse,
          team_id: sendContext.teamId,
          source_demo_id: sourceDemoId,
          messages_v: 1,
          title_v: 0,
          draft_v: 0,
          created_at: messagePayload.created_at,
          updated_at: messagePayload.created_at,
          last_edited_overall_timestamp: messagePayload.created_at,
        } as import("../../../types/chat").Chat)
      : undefined;
    if (optimisticMessageDispatched) {
      dispatch("sendMessagePrepared", { message: messagePayload });
      dispatchedMessage = messagePayload;
    } else if (!(sendContext.teamId && isNewChatCreation)) {
      if ((isNewChatCreation || isUsingDraftChat) && !sendContext.teamId && !incognitoMode.get()) {
        initialChatHistoryGate.register(chatIdToUse, messagePayload.message_id);
      }
      const edited = options.preserveDraft ? null : get(editMessageStore);
      const isEditSend = !!edited && edited.chatId === chatIdToUse;
      dispatch("sendMessage", {
        message: messagePayload, newChat: provisionalChat,
        // The view removes the old question and what follows it with the same event.
        ...(isEditSend ? { isEditSend, editCreatedAt: edited.createdAt } : {}),
      });
      dispatchedMessage = messagePayload;
      optimisticMessageDispatched = true;
      clearSubmittedEditor();
    }

    // Debug logging to understand the flow
    console.debug(`[handleSend] Chat creation logic:`, {
      currentChatId,
      draftChatId: draftState.currentChatId,
      chatIdToUse,
      isNewChatCreation,
      isUsingDraftChat,
      isTemporaryChat,
    });

    // OTel: IndexedDB write span (chat creation/update + message save)
    recordSendPreparationPhase('message_local_store_begin');
    const idbSpan = tracer.startSpan('message.send.idb_write');
    // Check if incognito mode is enabled
    const isIncognitoEnabled = incognitoMode.get();

    if (isNewChatCreation) {
      const now = Math.floor(Date.now() / 1000);
      const teamId = sendContext.teamId;
      const isOrdinaryTeamChat = Boolean(teamId) && !isTeamAIInvocation(markdown);
      const newChatData: import("../../../types/chat").Chat = {
        chat_id: chatIdToUse,
        team_id: teamId,
        team_chat_pending_commit: !!teamId,
        encrypted_title: null,
        messages_v: 1, // A new chat with its first message starts at version 1
        title_v: isOrdinaryTeamChat ? 1 : 0,
        draft_v: 0,
        encrypted_draft_md: null,
        encrypted_draft_preview: null,
        last_edited_overall_timestamp: messagePayload.created_at, // Use message timestamp
        unread_count: 0,
        created_at: now,
        updated_at: now,
        processing_metadata: false, // Show chat immediately in sidebar (no longer hidden)
        waiting_for_metadata: !isIncognitoEnabled && !isOrdinaryTeamChat,
        is_incognito: isIncognitoEnabled,
        source_demo_id: sourceDemoId, // Track source for duplication flow
      };

      // Focus/microphone preparation may have generated this key already. Its
      // invisible shell never entered the chat list; the first message remains
      // the sole visible chat creation and does not await preparation.

      if (newChatData.team_id) {
        if (isUnsupportedTeamIncognitoContext(teamId, isIncognitoEnabled)) {
          throw new Error("Team chats cannot be created in incognito mode");
        }
        const chatKey = chatKeyManager.createKeyForNewChat(chatIdToUse);
        newChatData.encrypted_chat_key = await wrapTeamChatKey(
          newChatData.team_id,
          chatKey,
        );
        if (isOrdinaryTeamChat) {
          newChatData.encrypted_title = await encryptWithChatKey(
            teamChatTitleFromMessage(markdown),
            chatKey,
          );
        }
      }

      if (!contextIsCurrent()) return;

      // Duplication Flow: If this chat is from a demo, copy history messages
      if (sourceDemoId) {
        try {
          const { DEMO_CHATS, getDemoMessages } =
            await import("../../../demo_chats");
          const demoMessages = getDemoMessages(
            sourceDemoId,
            DEMO_CHATS,
                    );

          if (demoMessages && demoMessages.length > 0) {
            console.info(
              `[handleSend] Duplicating ${demoMessages.length} demo messages to new chat ${chatIdToUse}`,
            );

            // Ensure we have a chat key for encryption (this device is creating the chat)
            chatKeyManager.createKeyForNewChat(chatIdToUse);

            const { isExampleChat: isExampleChatCheck } =
              await import("../../../demo_chats");
            if (isExampleChatCheck(sourceDemoId)) {
              // Example chat messages contain embed references needed to render
              // embed previews in the cloned chat. Save them to IndexedDB so that
              // the cloned chat displays messages with embeds and the data survives
              // page reloads and cross-device sync.
              for (const demoMsg of demoMessages) {
                await chatDB.saveMessage({
                  ...demoMsg,
                  chat_id: chatIdToUse,
                  message_id: `${chatIdToUse}-${demoMsg.message_id}`,
                });
              }
              console.info(
                `[handleSend] Saved ${demoMessages.length} example messages to IndexedDB for cloned chat ${chatIdToUse}`,
              );
              newChatData.messages_v = demoMessages.length + 1;
            } else {
              // NOTE: Demo messages are NOT saved to IndexedDB. They were previously
              // copied as AI "context", but the backend receives full conversation context
              // via the API call — storing them in IDB caused demo messages to bleed into
              // the real chat view when IDB was reloaded after streaming completed.
              // The demo greeting ("Digital team mates for everyone...") is not meaningful
              // context for the AI response to the user's actual question.

              // Update messages_v count (only the new user message being sent)
              newChatData.messages_v = 1;
            }
          }

          // Clone example chat embeds into the embedStore (IndexedDB)
          // Without this, embeds only render from the in-memory exampleChatStore
          // fallback — they won't survive cross-device sync or backend AI context.
          const { isExampleChat: isExampleChatCheck, getExampleChatEmbeds } =
            await import("../../../demo_chats");
          if (isExampleChatCheck(sourceDemoId)) {
            const exampleEmbeds = getExampleChatEmbeds(sourceDemoId);
            if (exampleEmbeds.length > 0) {
              const { embedStore: embedStoreForClone } =
                await import("../../../services/embedStore");
              console.info(
                `[handleSend] Cloning ${exampleEmbeds.length} embeds from example chat ${sourceDemoId} to new chat ${chatIdToUse}`,
              );
              for (const embed of exampleEmbeds) {
                const contentRef = `embed:${embed.embed_id}`;
                try {
                  await embedStoreForClone.put(
                    contentRef,
                    {
                      content: embed.content,
                      type: embed.type,
                      status: "finished",
                      embed_id: embed.embed_id,
                      parent_embed_id: embed.parent_embed_id,
                      embed_ids: embed.embed_ids,
                    },
                    embed.type as import("../../../message_parsing/types").EmbedType,
                  );
                } catch (embedError) {
                  console.warn(
                    `[handleSend] Failed to clone embed ${embed.embed_id}:`,
                    embedError,
                  );
                }
              }
            }
          }
        } catch (dupError) {
          console.error(
            "[handleSend] Error duplicating demo history:",
            dupError,
          );
        }
      }

      console.debug(
        `[handleSend] Creating new ${isIncognitoEnabled ? "incognito" : "regular"} chat with waiting_for_metadata=${newChatData.waiting_for_metadata}:`,
        {
          chatId: chatIdToUse,
          waiting_for_metadata: newChatData.waiting_for_metadata,
        },
      );

      if (isIncognitoEnabled) {
        // Create incognito chat in sessionStorage
        const { incognitoChatService } =
          await import("../../../services/incognitoChatService");
        await incognitoChatService.storeChat(newChatData);
        createdLocalChatId = chatIdToUse;
        await incognitoChatService.addMessage(chatIdToUse, messagePayload);
        persistedMessageId = messagePayload.message_id;
        messageStoredIncognito = true;
        chatToUpdate = newChatData;
        console.info(
          `[handleSend] Created new incognito chat ${chatIdToUse} and saved its first message.`,
        );
      } else {
        // Create regular chat in IndexedDB
        if (!contextIsCurrent()) return;
        await chatDB.addChat(newChatData); // Save new chat metadata
        forgetPreparedChatForSend(chatIdToUse);
        createdLocalChatId = chatIdToUse;
        // The chat has committed. Its canonical row can be read while the
        // first message is encrypted and saved to the separate message store.
        const newChatRead = chatDB.getChat(chatIdToUse);
        newChatRead.catch(() => undefined); // surfaced below, after recording the message commit
        await chatDB.saveMessage(messagePayload);
        persistedMessageId = messagePayload.message_id;
        chatToUpdate = await newChatRead;
        if (!chatToUpdate) {
          recordSendDebugStep("send_aborted_created_chat_missing", {
            currentChatId,
            chatIdToUse,
          });
          console.error(
            `[handleSend] CRITICAL: Newly created chat ${chatIdToUse} not found in DB immediately after addChat and saveMessage.`,
          );
          // The turn is rolled back below; never fail silently.
          notificationStore.error(get(text)("enter_message.send_failed"));
          vibrateMessageField();
          return;
        }
        console.info(
          `[handleSend] Created new local chat ${chatIdToUse} and saved its first message (messages_v should be 1).`,
        );
      }

      // Dispatch event to update chat list immediately
      window.dispatchEvent(
        new CustomEvent("localChatListChanged", {
          detail: { chat_id: chatIdToUse },
        }),
      );
    } else {
      // Existing chat: Save the new message and update chat metadata
      if (!contextIsCurrent()) return;
      // Check if it's an incognito chat
      const { incognitoChatService } =
        await import("../../../services/incognitoChatService");
      let isIncognitoChat = false;
      let existingChat: import("../../../types/chat").Chat | null = null;

      try {
        existingChat = await incognitoChatService.getChat(chatIdToUse);
        if (existingChat) {
          isIncognitoChat = true;
        }
      } catch {
        // Not an incognito chat, continue to check IndexedDB
      }

      if (isIncognitoChat && existingChat) {
        // Update incognito chat
        await incognitoChatService.addMessage(chatIdToUse, messagePayload);
        persistedMessageId = messagePayload.message_id;
        messageStoredIncognito = true;
        existingChat.messages_v = (existingChat.messages_v || 0) + 1;
        existingChat.last_edited_overall_timestamp = messagePayload.created_at;
        existingChat.updated_at = Math.floor(Date.now() / 1000);
        await incognitoChatService.updateChat(chatIdToUse, {
          messages_v: existingChat.messages_v,
          last_edited_overall_timestamp:
            existingChat.last_edited_overall_timestamp,
          updated_at: existingChat.updated_at,
        });
        chatToUpdate = existingChat;
        console.info(
          `[handleSend] Updated incognito chat ${chatIdToUse} with new message.`,
        );
      } else {
        // Update regular chat in IndexedDB
        if (!contextIsCurrent()) return;
        // The chat row read does not depend on the message write (saveMessage
        // never touches the chat store), so it overlaps the encrypt + duplicate
        // scan + put. The chat update still waits for the saved message.
        const existingChatRead = chatDB.getChat(chatIdToUse);
        existingChatRead.catch(() => undefined); // surfaced below when awaited
        await chatDB.saveMessage(messagePayload);
        recordSendPreparationPhase('message_local_saved');
        persistedMessageId = messagePayload.message_id;

        // Sub-chat sibling broadcast logic
        if (broadcastToSiblings) {
          try {
            const { getAllChats } = await import("../../../services/db/chatCrudOperations");
            const allChats = await getAllChats(chatDB);
            const currentChatRecord = await chatDB.getChat(chatIdToUse);
            if (currentChatRecord && currentChatRecord.parent_id) {
              const siblings = allChats.filter(c => c.parent_id === currentChatRecord.parent_id && c.chat_id !== chatIdToUse);
              const { generateUUID } = await import("../../../message_parsing/utils");
              for (const sib of siblings) {
                const sibMsgId = `${sib.chat_id.slice(-10)}-${generateUUID()}`;
                const sibMsgPayload = {
                  ...messagePayload,
                  message_id: sibMsgId,
                  chat_id: sib.chat_id,
                };
                holdMessageInPreparation(sibMsgId);
                await chatDB.saveMessage(sibMsgPayload);
                console.debug(`[handleSend:Broadcast] Saved message copy to sibling sub-chat: ${sib.chat_id}`);
                while (mustCheckAgain()) await checkAgain();
                privacyAtClick.assertCurrent();
                releaseMessageInPreparation(sibMsgId);
                await chatSyncService.sendNewMessage(sibMsgPayload);
              }
            }
          } catch (err) {
            console.error('[handleSend:Broadcast] Error broadcasting to siblings:', err);
          }
        }
        existingChat = await existingChatRead;
        recordSendPreparationPhase('message_local_chat_read');
        if (existingChat) {
          existingChat.messages_v = (existingChat.messages_v || 0) + 1;
          existingChat.last_edited_overall_timestamp =
            messagePayload.created_at;
          existingChat.updated_at = Math.floor(Date.now() / 1000);

          // A wiki question is a separate submission, so the composer's draft stays intact.
          if (!options.preserveDraft) {
            existingChat.cleared_draft_v = Math.max(existingChat.cleared_draft_v ?? 0, existingChat.draft_v ?? 0);
            existingChat.encrypted_draft_md = null;
            existingChat.encrypted_draft_preview = null;
            existingChat.draft_v = 0;
          }

          await chatDB.updateChat(existingChat);
          chatToUpdate = existingChat;

          if (isUsingDraftChat) {
            console.info(
              `[handleSend] Updated existing draft chat ${chatIdToUse} with first message and cleared draft fields`,
            );
          } else {
            console.info(
              `[handleSend] Updated existing chat ${chatIdToUse} with new message and cleared draft fields`,
            );
          }
        } else {
          recordSendDebugStep("send_aborted_existing_chat_missing", {
            currentChatId,
            chatIdToUse,
            isUsingDraftChat,
          });
          console.error(
            `[handleSend] Existing chat ${chatIdToUse} not found when trying to add a message.`,
          );
          // The turn is rolled back below; never fail silently.
          notificationStore.error(get(text)("enter_message.send_failed"));
          vibrateMessageField();
          return; // Early exit if chat doesn't exist
        }
      }
    }

    idbSpan.end();
    recordSendPreparationPhase('message_local_store_ready');

    // A context switch during IndexedDB work must not select the old chat in
    // the new workspace or send an active-chat update for it.
    if (!contextIsCurrent()) return;

    // If chatToUpdate is null at this point, the local DB operation failed.
    if (!chatToUpdate) {
      recordSendDebugStep("send_aborted_chat_update_missing", {
        currentChatId,
        chatIdToUse,
      });
      console.error(
        `[handleSend] Failed to update local chat ${chatIdToUse} with new message. Aborting send.`,
      );
      // The turn is rolled back below; never fail silently.
      notificationStore.error(get(text)("enter_message.send_failed"));
      vibrateMessageField();
      return;
    }

    // Check if there's an active AI task for this chat
    // If so, the new message will be queued on the server
    // We don't cancel the existing task - it will complete and then process the queued message
    if (chatIdToUse && chatSyncService) {
      const existingTaskId =
        chatSyncService.getActiveAITaskIdForChat(chatIdToUse);
      if (existingTaskId) {
        console.info(
          `[handleSend] Active AI task ${existingTaskId} exists for chat ${chatIdToUse}. New message will be queued.`,
        );
        // TODO: Show UI message "Press enter again to stop previous response" or similar
        // This will be handled by the frontend when it receives a queue notification
      }
    }


    // ─── Edit mode: delete messages from edit point before re-sending ───
    // When the user edits a previous message, we need to delete all messages
    // from that point onward (inclusive) so the backend sees a clean history.
    const editState = get(editMessageStore);
    const isEditSend = !options.preserveDraft && !!(editState && editState.chatId === chatIdToUse);
    let editCreatedAt: number | undefined;
    if (isEditSend && editState) {
      editCreatedAt = editState.createdAt;
      try {
        const allMessages = await chatDB.getMessagesForChat(chatIdToUse);
        allMessages.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
        // Find the index of the edited message by ID for precision
        const editIdx = allMessages.findIndex(m => m.message_id === editState.messageId);
        const startIdx = editIdx >= 0 ? editIdx : allMessages.findIndex(m => (m.created_at ?? 0) >= editState.createdAt);
        if (startIdx >= 0) {
          // The new question is already saved here and must stay.
          const messagesToDelete = allMessages.slice(startIdx).filter((m) => m.message_id !== messagePayload.message_id);
          console.debug(`[handleSend] Edit mode: deleting ${messagesToDelete.length} messages from index ${startIdx}`);
          for (const msg of messagesToDelete) {
            await chatDB.deleteMessage(msg.message_id);
            chatSyncService.sendDeleteMessage(chatIdToUse, msg.message_id).catch(err => {
              console.warn('[handleSend] Edit mode: failed to delete message from server:', msg.message_id, err);
            });
          }
          // Without older messages on the server either, the chat starts over with this question.
          if (startIdx === 0 && !(await chatDB.getChat(chatIdToUse))?.message_window_has_more_before) {
            messagePayload.starts_chat_over = true;
            await chatDB.saveMessage(messagePayload);
          }
        }
      } catch (err) {
        console.error('[handleSend] Edit mode: failed to delete messages:', err);
      }
      cancelEdit();
    }

    if (isSendCancelled(chatIdToUse)) {
      await chatDB.deleteMessage(messagePayload.message_id);
      recordSendDebugStep("send_cancelled_before_dispatch", {
        chatIdToUse,
        messageId: messagePayload.message_id,
      });
      return;
    }

    // OTel: UI dispatch span — the moment message becomes visible
    if (!contextIsCurrent()) return;
    const uiSpan = tracer.startSpan('message.send.ui_dispatch');
    // Dispatch for UI update (ActiveChat will pick this up)
    // The messagePayload is already defined and includes the correct chat_id
    // If it's a new chat (isNewChatCreation is true) OR we're using an existing draft chat,
    // chatToUpdate will hold the Chat object.
    recordSendDebugStep("local_message_dispatch_started", {
      currentChatId,
      chatIdToUse,
      messageId: messagePayload.message_id,
      isNewChatCreation,
      isUsingDraftChat,
    });
    // The same message_id was inserted before the IndexedDB write. Avoid a
    // second history event, which can reinitialize a newly created chat.
    if (!optimisticMessageDispatched) {
      dispatch("sendMessage", {
        message: messagePayload,
        newChat: isNewChatCreation || isUsingDraftChat ? chatToUpdate : undefined,
        isEditSend,
        editCreatedAt,
      });
      dispatchedMessage = messagePayload;
      optimisticMessageDispatched = true;
      clearSubmittedEditor();
    }
    console.info("[handleSend] Dispatched local user message", {
      chatId: messagePayload.chat_id,
      messageId: messagePayload.message_id,
      isNewChatCreation,
      isUsingDraftChat,
      contentLength: messagePayload.content.length,
    });
    recordSendDebugStep("local_message_dispatched", {
      currentChatId,
      chatIdToUse,
      messageId: messagePayload.message_id,
      isNewChatCreation,
      isUsingDraftChat,
    });

    // chatToUpdate should be the definitive version of the chat from the DB
    // The 'chatUpdated' event is still useful for other components like the chat list.
    if (chatToUpdate) {
      // Dispatch chatUpdated so other parts of the UI (like chat list) can update if needed
      // This local dispatch is for MessageInput's parent (ActiveChat)
      dispatch("chatUpdated", { chat: chatToUpdate });

      // If a new chat was created, signal it through draftEditorUIState
      // This is what Chats.svelte listens to for selecting new chats.
      if (isNewChatCreation && !options.preserveDraft) {
        draftEditorUIState.update((state) => ({
          ...state,
          newlyCreatedChatIdToSelect: chatIdToUse,
        }));
        console.info(
          `[handleSend] Signaled new chat ${chatIdToUse} for selection via draftEditorUIState.`,
        );
      } else {
        // For existing chats, ensure chatSyncService knows about the local update
        // so it can propagate to Chats.svelte if necessary, or handle consistency.
        // A more direct way for Chats.svelte to react to local DB changes might be needed
        // if chatSyncService events are strictly for server-originated changes.
        // For now, we rely on draftEditorUIState for new chats, and existing chat updates
        // should be picked up by Chats.svelte if it re-queries DB on 'chatUpdated' from ActiveChat.
        window.dispatchEvent(
          new CustomEvent("chatUpdated", {
            // This helps Chats.svelte if it listens globally or via ActiveChat relay
            detail: { chat_id: chatToUpdate.chat_id, chat: chatToUpdate }, // Ensure chat_id is at top level for some handlers
            bubbles: true,
            composed: true,
          }),
        );
      }
    }

    uiSpan.end();

    if (isSendCancelled(chatIdToUse)) {
      await chatDB.deleteMessage(messagePayload.message_id);
      recordSendDebugStep("send_cancelled_after_dispatch", {
        chatIdToUse,
        messageId: messagePayload.message_id,
      });
      return;
    }

    recordSendPreparationPhase('local_message_ready');
    // OTel: WebSocket send span (encryption + WS dispatch happens inside sendNewMessage)
    const wsSpan = tracer.startSpan('message.send.ws_send');
    // CRITICAL: Notify backend about the active chat BEFORE sending the message
    // This prevents race conditions where the backend starts processing the message
    // and tries to stream chunks before knowing which chat is active, causing chunks to be dropped
    // This is especially important for new chats where the active_chat might be null or the old chat ID
		recordSendDebugStep("send_set_active_chat_started", {
			chatIdToUse,
			messageId: messagePayload.message_id,
		});
		if (!contextIsCurrent()) return;
		recordSendPreparationPhase('set_active_chat_begin');
		void chatSyncService.sendSetActiveChat(chatIdToUse).then(() => {
			recordSendPreparationPhase('set_active_chat_ready');
			recordSendDebugStep("send_set_active_chat_complete", {
				chatIdToUse, messageId: messagePayload.message_id,
			});
		}).catch((error) => {
			console.warn("[handleSend] Active chat notification failed", error);
		});
    console.debug(
      "[handleSend] Notified backend about active chat before sending message:",
      chatIdToUse,
    );

    if (isSendCancelled(chatIdToUse)) {
      await chatDB.deleteMessage(messagePayload.message_id);
      recordSendDebugStep("send_cancelled_before_websocket", {
        chatIdToUse,
        messageId: messagePayload.message_id,
      });
      wsSpan.end();
      return;
    }

    if (!contextIsCurrent()) return;

    // Send message to backend via chatSyncService
    // Include encrypted suggestion for deletion if one was clicked
    const serverMessagePayload = e2eServerContentOverride
      ? ({ ...messagePayload, testMockMarker: e2eServerContentOverride.testMockMarker } as Message & { testMockMarker: string })
      : messagePayload;
		recordSendDebugStep("send_new_message_started", {
			chatIdToUse,
			messageId: messagePayload.message_id,
		});
		recordSendPreparationPhase('send_new_message_begin');
		while (mustCheckAgain()) await checkAgain();
		privacyAtClick.assertCurrent();
		releaseMessageInPreparation(messagePayload.message_id);
		await chatSyncService.sendNewMessage(
			serverMessagePayload,
			encryptedSuggestionToDelete,
			undefined,
			projectFocusIntent ?? undefined,
			isNewChatCreation || isUsingDraftChat,
			earlyEmptyConnectedAccounts,
		);
    recordSendDebugStep("send_transport_resolved");
    // A local admission guard can resolve after marking the message failed.
    // Every composer must retain its draft on rejection; cleanup requires acceptance.
    recordSendDebugStep("send_admission_read_started");
    const submittedMessage = await chatDB.getMessage(messagePayload.message_id);
    recordSendDebugStep("send_admission_read_complete", { status: submittedMessage?.status ?? null });
    if (submittedMessage?.status === 'failed') {
      wsSpan.end();
      return false;
    }
    sendAccepted = true;
		recordSendDebugStep("send_new_message_complete", {
			chatIdToUse,
			messageId: messagePayload.message_id,
		});
    console.debug(
      "[handleSend] Message sent to chatSyncService:",
      {
        chatId: messagePayload.chat_id,
        messageId: messagePayload.message_id,
        contentLength: messagePayload.content?.length ?? 0,
        hasSuggestionToDelete: !!encryptedSuggestionToDelete,
      },
    );

    const wasCancelledAfterSend = isSendCancelled(chatIdToUse);
    if (wasCancelledAfterSend) {
      recordSendDebugStep("send_cancelled_message_delete_started");
      await chatDB.deleteMessage(messagePayload.message_id);
      recordSendDebugStep("send_cancelled_message_delete_complete");
      recordSendDebugStep("send_cancelled_remote_delete_started");
      await chatSyncService.sendDeleteMessage(chatIdToUse, messagePayload.message_id);
      recordSendDebugStep("sent_message_deleted_after_cancellation", {
        chatIdToUse,
        messageId: messagePayload.message_id,
      });
    }

    wsSpan.end();

    if (!contextIsCurrent()) return true;

    const composerStillContainsSentDocument = editor.state.doc === submittedEditorDoc;
    const composerStillContainsClearedDocument = !!clearedEditorDoc && editor.state.doc === clearedEditorDoc;
    if (!options.preserveDraft && !wasCancelledAfterSend && composerStillContainsSentDocument) {
      resetEditorContent(editor, false);
      setHasContent(false);
    }

    // OTel: cleanup span (draft clearing)
    const cleanupSpan = tracer.startSpan('message.send.cleanup');
    // After successfully sending the message, clear the draft for this chat
    // Ensure we only clear if the message was for the chat currently in the draft editor's context
    const currentDraftState = get(draftEditorUIState);
    if (!options.preserveDraft && !isSendCancelled(chatIdToUse) && (composerStillContainsSentDocument || composerStillContainsClearedDocument) && chatIdToUse && currentDraftState.currentChatId === chatIdToUse) {
      console.info(
        `[handleSend] Message sent for chat ${chatIdToUse}, clearing its draft.`,
      );
      recordSendDebugStep("send_draft_cleanup_started");
      await clearCurrentDraft({ editor, document: composerStillContainsClearedDocument ? clearedEditorDoc! : submittedEditorDoc, chatId: chatIdToUse });
      recordSendDebugStep("send_draft_cleanup_complete");
    } else {
      // This case might happen if a message is sent for a chat that isn't the one
      // currently active in the MessageInput's draft context (e.g., programmatic send).
      // Or if a new chat was just created, the draft context might not be set yet,
      // but clearCurrentDraft relies on draftEditorUIState.currentChatId.
      // If it's a new chat, there shouldn't be a draft to clear anyway.
      // If it's an existing chat but not the one in draft context, we might not want to clear its draft.
      // The current logic of clearCurrentDraft uses draftEditorUIState.currentChatId,
      // so if chatIdToUse is different, it won't clear the draft of chatIdToUse unless
      // draftEditorUIState.currentChatId happens to be chatIdToUse.
      // This seems fine for now, as sending a message typically implies the chat is active.
      console.debug(
        `[handleSend] Message sent for chat ${chatIdToUse}, but draft context is ${currentDraftState.currentChatId}. Draft clear skipped or handled by clearCurrentDraft's internal logic.`,
      );
    }
    cleanupSpan.end();
    return !wasCancelledAfterSend;
  } catch (error) {
    if ((isPreflightAcknowledgementTimeout(error) || error instanceof PendingAdmissionCompatibilityError) && persistedMessageId) {
      // The sender retained this exact ID for reconnect as waiting_for_internet.
      sendAccepted = true;
      return true;
    }
    if (options.preserveDraft && persistedMessageId && isChatGoneRejection(error)) {
      // Another device deleted the chat. The question stays in it, marked as not sent, and a tap
      // asks it in a new chat; put back into the field it would go to the same missing chat.
      sendAccepted = true;
      return true;
    }
    if (sendAccepted) {
      console.error('[handleSend] Message accepted but draft cleanup failed:', error);
      return true;
    }
    // Reported once by the outer handler, after this turn's rollback.
    if (error instanceof GuestSendPreparationTimeoutError) throw error;
    const failedAfterStep = (window as Window & {
      __openmatesLastSendDebug?: { step?: unknown };
    }).__openmatesLastSendDebug?.step;
    recordSendDebugStep("send_failed", {
      currentChatId,
      chatIdToUse,
      hasMessagePayload: didCreateMessagePayload,
      failedAfterStep,
      error: serializeSendDebugError(error),
    });
    if (error instanceof AnonymousFreeUsageExhaustedError) {
      markAnonymousFreeUsageExhausted(error.reason);
      restoreRejectedDraft();
      showAnonymousDailyCreditsExhaustedNotification();
      if (editor && !editor.isDestroyed) setHasContent(true);
      vibrateMessageField();
      return;
    }
    if (isPreflightAcknowledgementTimeout(error)) {
      console.warn("Failed to handle message send; retrying after reconnect:", error);
    } else {
      console.error("Failed to handle message send:", error);
      // The turn was rolled back and the draft restored; never fail silently.
      notificationStore.error(get(text)("enter_message.send_failed"));
    }
    vibrateMessageField();
  } finally {
    if (!sendAccepted && reservedPersonalTurn) {
      failPersonalChatTurn(reservedPersonalTurn, new Error('Local chat send did not dispatch.'));
    }
    // CRITICAL: Always release the send guard, even on error,
    // so the user can retry sending after a failure.
  }
  } catch (error) {
    if (error instanceof PrivacyScanFailedError || error instanceof PrivacySendContextChangedError) {
      console.warn("[handleSend] Send stopped before dispatch:", error.name);
      // Privacy settings changed while sending: say so instead of stopping silently.
      if (error instanceof PrivacySendContextChangedError) notificationStore.error(get(text)("common.try_again"));
      return false;
    }
    if (error instanceof GuestSendPreparationTimeoutError) {
      recordSendDebugStep("guest_send_preparation_timeout", { currentChatId, step: error.step });
      console.warn("[handleSend] Guest send did not start in time:", error.step);
      notificationStore.error(get(text)("enter_message.guest_send_timeout"));
      vibrateMessageField();
      return false;
    }
    throw error;
  } finally {
    if (!sendAccepted && !queuedDeferredSend) {
      if (createdLocalChatId || persistedMessageId) {
        recordSendDebugStep("send_rollback_started");
        try {
          if (messageStoredIncognito) {
            const { incognitoChatService } = await import("../../../services/incognitoChatService");
            if (createdLocalChatId) {
              await incognitoChatService.deleteChat(createdLocalChatId);
            } else if (persistedMessageId && dispatchedMessage) {
              const keptMessages = (await incognitoChatService.getMessagesForChat(dispatchedMessage.chat_id))
                .filter(message => message.message_id !== persistedMessageId);
              await incognitoChatService.storeMessages(dispatchedMessage.chat_id, keptMessages);
              if (chatBeforeSend) await incognitoChatService.updateChat(dispatchedMessage.chat_id, chatBeforeSend);
            }
          } else if (createdLocalChatId) {
            await chatDB.deleteChat(createdLocalChatId);
            chatListCache.removeChat(createdLocalChatId);
            window.dispatchEvent(new CustomEvent("localChatListChanged", {
              detail: { chat_id: createdLocalChatId },
            }));
          } else if (persistedMessageId && dispatchedMessage) {
            await chatDB.deleteMessage(persistedMessageId);
            const currentChat = await chatDB.getChat(dispatchedMessage.chat_id);
            if (chatBeforeSend && currentChat?.messages_v === (chatBeforeSend.messages_v ?? 0) + 1) {
              await chatDB.updateChat({ ...currentChat,
                messages_v: chatBeforeSend.messages_v,
                last_edited_overall_timestamp: chatBeforeSend.last_edited_overall_timestamp,
                encrypted_draft_md: chatBeforeSend.encrypted_draft_md,
                encrypted_draft_preview: chatBeforeSend.encrypted_draft_preview,
                draft_v: chatBeforeSend.draft_v,
                cleared_draft_v: chatBeforeSend.cleared_draft_v,
              });
            }
          }
        } catch (rollbackError) {
          console.error("[handleSend] Failed to roll back rejected local message:", rollbackError);
        }
        recordSendDebugStep("send_rollback_complete");
      }
      restoreRejectedDraft();
      if (optimisticMessageDispatched && dispatchedMessage) {
        dispatch("sendMessageRejected", {
          chatId: dispatchedMessage.chat_id,
          messageId: dispatchedMessage.message_id,
        });
      }
      // Cleanup skipped while this send held its claim is retried now that it failed.
      const failedSendCleanup = discardEmptyClaimedChatsAfterFailedSend(sendChatClaims.claimedChatIds(),
        (id) => get(draftEditorUIState).currentChatId === id && !editor.isDestroyed && !editor.isEmpty,
        { getChat: (id) => chatDB.getChat(id), getMessagesForChat: (id) => chatDB.getMessagesForChat(id),
          deleteDraftOnlyChat: (id) => chatDB.deleteDraftOnlyChat(id),
          onDeleted: async (id, embedIds) => {
            chatSyncService.dispatchEvent(new CustomEvent("chatDeleted", { detail: { chat_id: id } }));
            await chatSyncService.sendDeleteChat(id, embedIds);
          } });
      if (authenticatedAtClick) {
        await failedSendCleanup;
      } else if (!(await settleWithin(failedSendCleanup, GUEST_FAILED_SEND_CLEANUP_MS))) {
        // Signed out, Send stays hidden until this returns; a hung local store must not keep it hidden.
        console.warn("[handleSend] Guest failed-send cleanup still pending; returning Send to the composer first.");
        recordSendDebugStep("guest_failed_send_cleanup_pending", { currentChatId });
        failedSendCleanup.catch((cleanupError) => console.error("[handleSend] Guest failed-send cleanup failed:", cleanupError));
      }
    }
    // The sender reserves the read on dispatch; any read still pending here is
    // unowned (failure, cancellation or a non-sending exit) and must be dropped.
    if (optimisticMessage) forgetFreshProjectRoutingForSend(optimisticMessage.message_id);
    rootSpan.end();
  }
  } finally {
    // Synchronous snapshot/tracing preparation above can throw before the
    // pipeline's rollback block exists. Every acquired guard must be released.
    sendInProgress = false;
    releaseAllMessagesInPreparation();
    sendChatClaims.releaseAll();
    activeSendDebugPhase = null;
    // Name the last step the pipeline reached so a send that ends without a
    // dispatch or a visible failure can be located from the debug state alone.
    const lastStepBeforeRelease = (window as Window & {
      __openmatesLastSendDebug?: { step?: unknown };
    }).__openmatesLastSendDebug?.step;
    recordSendDebugStep("send_guard_released", {
      lastStepBeforeRelease,
      stepsBeforeRelease: sendDebugTrail.snapshot(),
    });
  }
}

// =============================================================================
// Deferred Send Execution
// =============================================================================

/** Dispatch a retained web queue head, preserving one actionable failure toast. */
export async function dispatchPendingSendWithPrivacyRetry(
  context: import("../../../stores/pendingUploadStore").PendingSendContext,
  options: { retryPrivacy?: boolean } = {},
): Promise<void> {
  const { claimPendingSendPrivacy, markPendingSendPrivacyFailure, removePendingSend, getReadyPendingSend } =
    await import("../../../stores/pendingUploadStore");
  const supported = deferredSendPrivacy.get(context)?.supported ?? isWebPIIModelSupported();
  if (!supported) {
    // Other hosts keep their established deferred dispatch behavior.
    removePendingSend(context.chatId, context.pendingId);
    try {
      await executeDeferredSend(context);
    } catch (error) {
      console.error("[dispatchPendingSendWithPrivacyRetry] Deferred send failed:", error);
    }
    return;
  }
  let ready: import("../../../stores/pendingUploadStore").PendingSendContext | undefined = context;
  let retry = options.retryPrivacy === true;
  while (ready && claimPendingSendPrivacy(ready, retry)) {
    const existingId = pendingPrivacyNotificationIds.get(ready);
    if (existingId) notificationStore.updateNotification(existingId, { actionsDisabled: true });
    try {
      await executeDeferredSend(ready, { retryPrivacy: retry });
      removePendingSend(ready.chatId, ready.pendingId);
      if (existingId) {
        notificationStore.removeNotification(existingId);
        pendingPrivacyNotificationIds.delete(ready);
      }
      ready = getReadyPendingSend(ready.chatId);
      retry = false;
    } catch (error) {
      const failedContext = ready;
      markPendingSendPrivacyFailure(failedContext);
      const notificationOptions = {
        message: get(text)("enter_message.pii.model_pending_error"),
        actionLabel: get(text)("enter_message.pii.model_retry_message"),
        duration: 0,
        dismissible: false,
        keepOnAction: true,
        actionsDisabled: false,
        dedupeKey: `pending-message-privacy:${failedContext.pendingId}`,
        onAction: () => {
          resetWebPIIDetector();
          void dispatchPendingSendWithPrivacyRetry(failedContext, { retryPrivacy: true });
        },
      };
      const notificationId = existingId ?? (error instanceof PrivacyScanFailedError ? error.notificationId : undefined);
      if (notificationId) {
        notificationStore.cancelAutoDismiss(notificationId);
        notificationStore.updateNotification(notificationId, notificationOptions);
        pendingPrivacyNotificationIds.set(failedContext, notificationId);
      } else {
        const addedId = notificationStore.addNotificationWithOptions("error", notificationOptions);
        pendingPrivacyNotificationIds.set(failedContext, addedId);
      }
      return;
    }
  }
}

/**
 * Execute a deferred send by reconstructing final markdown from the snapshotted
 * editor JSON + EmbedStore data. This runs WITHOUT a live TipTap editor —
 * the user may have navigated to a different chat.
 *
 * Steps:
 *  1. Deep-clone the editorSnapshot from the PendingSendContext.
 *  2. Walk all embed nodes in the snapshot and patch their attrs with the final
 *     contentRef from EmbedStore (looked up via uploadEmbedId).
 *  3. Serialize the patched snapshot to markdown via tipTapToCanonicalMarkdown().
 *  4. Run PII anonymization using the captured piiExclusions.
 *  5. Run URL processing via processUrlsBeforeSend().
 *  6. Create message payload and send via chatSyncService.sendNewMessage().
 *  7. Update the stub message in IndexedDB from "waiting_for_upload" → "sending".
 *
 * @param readyCtx The PendingSendContext whose blocking embeds are all finished
 */
export async function executeDeferredSend(
  readyCtx: import("../../../stores/pendingUploadStore").PendingSendContext,
  options: { retryPrivacy?: boolean } = {},
): Promise<void> {
  const originalPrivacy = deferredSendPrivacy.get(readyCtx) ?? captureSendPrivacy(readyCtx.piiExclusions, readyCtx.piiRewriteMappings ?? []);
  if (originalPrivacy.supported && !deferredSendPrivacy.has(readyCtx)) deferredSendPrivacy.set(readyCtx, originalPrivacy);
  originalPrivacy.assertAuthorityCurrent();
  if (readyCtx.privacyScanState === "failed" && !options.retryPrivacy) throw new PrivacySendContextChangedError();
  // Only a fresh user action may adopt changed settings, retaining click authority.
  const privacy = options.retryPrivacy
    ? captureSendPrivacy(originalPrivacy.options.excludedIds ?? new Set(), originalPrivacy.mappings, originalPrivacy.options.knownPeopleStayVisible)
    : originalPrivacy;
  privacy.failureNotificationId = pendingPrivacyNotificationIds.get(readyCtx);
  privacy.assertCurrent();
  const reservedTurn = reservePersonalChatTurn(readyCtx.chatId, readyCtx.messageId);
  try {
  console.info(
    `[executeDeferredSend] Starting for pending ${readyCtx.pendingId} in chat ${readyCtx.chatId.slice(-6)}`,
  );

  // -------------------------------------------------------------------------
  // 1. Deep-clone the snapshot so we can mutate it safely
  // -------------------------------------------------------------------------
  const snapshot = JSON.parse(
    JSON.stringify(readyCtx.editorSnapshot),
  ) as Record<string, unknown>;
  const projectFocusIntent = extractProjectFocusSendIntent(snapshot);

  // -------------------------------------------------------------------------
  // 2. Walk embed nodes and patch contentRef from EmbedStore
  // -------------------------------------------------------------------------
  // The snapshot is a TipTap JSON tree: { type: "doc", content: [...] }
  // Embed nodes are at any depth: { type: "embed", attrs: { id, type, ... } }
  interface TipTapNode {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: TipTapNode[];
  }

  function patchEmbedNodes(nodes: TipTapNode[] | undefined): void {
    if (!nodes) return;
    for (const node of nodes) {
      if (node.type === "embed" && node.attrs) {
        const embedId = node.attrs.id as string;
        // Look up the snapshot we captured at send time
        const snap = readyCtx.embedSnapshots.get(embedId);
        if (snap) {
          // The upload handler (embedHandlers.ts) stores finished embed data in
          // EmbedStore with key `embed:${uploadEmbedId}`. The uploadEmbedId on
          // the snapshot may have been null at capture time (still uploading), but
          // by now the upload is done and the TipTap node attrs were updated by
          // the upload callback. However, the TipTap editor was cleared — so we
          // need to read uploadEmbedId from the snapshot (if set at capture time)
          // or from the EmbedStore's embed_id field.
          //
          // Strategy: if snap.uploadEmbedId is set, use it directly. Otherwise,
          // we have a problem because we don't know the server-assigned embed_id.
          // In practice, for deferred sends the embed was always in "uploading"
          // status, meaning uploadEmbedId was NOT yet set. But by the time the
          // upload finishes, _performUpload / _performRecordingUpload stores the
          // embed in EmbedStore with key `embed:${uploadEmbedId}`. We need a way
          // to map localEmbedId → uploadEmbedId.
          //
          // The embedUploadFinished event only carries localEmbedId. But
          // _performUpload() also updates the TipTap node with uploadEmbedId.
          // Since the editor is cleared, that update is a no-op. However, the
          // embedHandlers code ALSO stores in EmbedStore using the server's
          // embed_id as key. We need to search EmbedStore for an entry whose
          // embed_id was created from this localEmbedId.
          //
          // BETTER APPROACH: Store the mapping localEmbedId → uploadEmbedId
          // in the DeferredEmbedSnapshot when the upload finishes. We can update
          // the snapshot in the pendingUploadStore when markEmbedFinished is called.
          //
          // FOR NOW: The uploadEmbedId may already be on the snapshot if the
          // embed was in "transcribing" (not "uploading") status when the user
          // pressed Send. For "uploading" embeds, we need the mapping.
          //
          // SIMPLEST FIX: embedHandlers.ts already dispatches the
          // embedUploadFinished event. Before dispatching, we should also update
          // the DeferredEmbedSnapshot in pendingUploadStore with the
          // uploadEmbedId. Let's handle this by having the upload callbacks
          // update the snapshot. But for now, let's try using the snapshot's
          // uploadEmbedId if available, and fall back to checking contentRef.
          let contentRef = snap.contentRef;

          if (!contentRef && snap.uploadEmbedId) {
            contentRef = `embed:${snap.uploadEmbedId}`;
          }

          if (contentRef) {
            node.attrs.contentRef = contentRef;
          }
          if (snap.embedType === "recording") {
            node.attrs.title = snap.title;
            node.attrs.transcript = snap.transcript;
            node.attrs.transcriptOriginal = snap.transcriptOriginal;
            node.attrs.transcriptCorrected = snap.transcriptCorrected;
            node.attrs.useCorrected = snap.useCorrected;
            node.attrs.correctionModel = snap.correctionModel;
            node.attrs.duration = snap.duration;
            node.attrs.waveform = snap.waveform;
            node.attrs.model = snap.model;
          }
        }
      }
      // Recurse into children
      if (node.content) {
        patchEmbedNodes(node.content);
      }
    }
  }

  patchEmbedNodes((snapshot as TipTapNode).content);
  const recordingPIIMappings = await redactRecordingFieldsForSend(snapshot as JSONContent, privacy);

  // -------------------------------------------------------------------------
  // 3. Serialize to markdown
  // -------------------------------------------------------------------------
  let markdown = tipTapToCanonicalMarkdown(snapshot);
  // Strip leading empty lines (same as normal send path)
  markdown = applyChatModelSendRouting(markdown.replace(/^\n+/, ""), readyCtx.modelSelection ?? 'auto');

  // -------------------------------------------------------------------------
  // 4. Process URLs → embed references
  // -------------------------------------------------------------------------
  try {
    markdown = await processUrlsBeforeSend(markdown, new Set(readyCtx.ignoredEmbedUrls));
  } catch (error) {
    console.error(
      "[executeDeferredSend] Error processing URLs before send:",
      error,
    );
  }

  // -------------------------------------------------------------------------
  // 5. PII anonymization
  // -------------------------------------------------------------------------
  let piiMappingsForStorage: PIIMapping[] = recordingPIIMappings;
  try {
    privacy.assertCurrent();
    const scanPrivacy = privacy.supported ? privacy : captureSendPrivacy(privacy.options.excludedIds ?? new Set(), privacy.mappings, privacy.options.knownPeopleStayVisible);
    const redacted = await redactTextForSend(markdown, scanPrivacy);
    markdown = redacted.markdown;
    piiMappingsForStorage = mergePIIMappingsForStorage(recordingPIIMappings, redacted.mappings);
  } catch (error) {
    if (privacy.supported || error instanceof PrivacySendContextChangedError) throw error;
    console.error("[executeDeferredSend] PII anonymization error:", error);
  }
  privacy.assertCurrent();

  // -------------------------------------------------------------------------
  // 6. Build message payload and update IndexedDB
  // -------------------------------------------------------------------------
  const wsStatus = get(websocketStatus);
  const isConnected = wsStatus.status === "connected";
  const newStatus: Message["status"] = isConnected
    ? "sending"
    : "waiting_for_internet";
  let deferredSenderName = "user";
  let deferredAuthorHash: string | undefined;

  // Update the existing stub message in IndexedDB with real content + new status
  try {
    const { incognitoChatService } =
      await import("../../../services/incognitoChatService");
    const incognitoChat = await incognitoChatService
      .getChat(readyCtx.chatId)
      .catch(() => null);

    const updatedMessage: Partial<Message> & {
      message_id: string;
      chat_id: string;
    } = {
      message_id: readyCtx.messageId,
      chat_id: readyCtx.chatId,
      content: markdown,
      status: newStatus,
      pii_mappings:
        piiMappingsForStorage.length > 0 ? piiMappingsForStorage : undefined,
    };

    if (incognitoChat) {
      // For incognito chats, we need to update the message in the incognito store
      // incognitoChatService doesn't have an updateMessage, so we re-add
      const existingMessages = await incognitoChatService.getMessagesForChat(
        readyCtx.chatId,
      );
      const existingMsg = existingMessages.find(
        (m) => m.message_id === readyCtx.messageId,
      );
      if (existingMsg) {
        deferredSenderName = existingMsg.sender_name ?? "user";
        deferredAuthorHash = existingMsg.hashed_user_id;
        Object.assign(existingMsg, updatedMessage);
        await incognitoChatService.addMessage(readyCtx.chatId, existingMsg);
      }
    } else {
      // Regular chat: update the message in IndexedDB
      const existingMsg = await chatDB.getMessage(readyCtx.messageId);
      if (existingMsg) {
        deferredSenderName = existingMsg.sender_name ?? "user";
        deferredAuthorHash = existingMsg.hashed_user_id;
        existingMsg.content = markdown;
        existingMsg.status = newStatus;
        existingMsg.pii_mappings =
          piiMappingsForStorage.length > 0 ? piiMappingsForStorage : undefined;
        await chatDB.saveMessage(existingMsg);
      }
    }
  } catch (dbError) {
    console.error(
      "[executeDeferredSend] Failed to update stub message in DB:",
      dbError,
    );
  }

  privacy.assertCurrent();

  // Build a full message payload for chatSyncService (it needs all fields)
  const messagePayload: Message = {
    message_id: readyCtx.messageId,
    chat_id: readyCtx.chatId,
    role: "user",
    content: markdown,
    status: newStatus,
    created_at: Math.floor(readyCtx.createdAt / 1000),
    sender_name: deferredSenderName,
    hashed_user_id: deferredAuthorHash,
    encrypted_content: null,
    pii_mappings:
      piiMappingsForStorage.length > 0 ? piiMappingsForStorage : undefined,
  };

  notifyDeferredMessageFinalized(messagePayload);

  // -------------------------------------------------------------------------
  // 7. Send to backend
  // -------------------------------------------------------------------------
  try {
    // Notify backend about the active chat (it may be a different chat now)
    await chatSyncService.sendSetActiveChat(readyCtx.chatId);
    privacy.assertCurrent();
    await chatSyncService.sendNewMessage(
      messagePayload,
      undefined,
      undefined,
      projectFocusIntent ?? undefined,
      readyCtx.newLocalChat === true,
    );
    console.info(
      `[executeDeferredSend] Deferred message sent for chat ${readyCtx.chatId.slice(-6)}`,
    );
  } catch (sendError) {
    if (privacy.supported || sendError instanceof PrivacySendContextChangedError) throw sendError;
    console.error(
      "[executeDeferredSend] Failed to send deferred message:",
      sendError,
    );
  }

  // -------------------------------------------------------------------------
  // 8. Clear the draft for this chat on all devices
  // -------------------------------------------------------------------------
  // The deferred-send path skips clearCurrentDraft() in the normal handleSend()
  // flow because it returns early (line ~578). We must call it here after the
  // send completes so that:
  //   a) The local IndexedDB draft is nulled out.
  //   b) The 'delete_draft' WebSocket message is sent to the server, which then
  //      broadcasts 'draft_deleted' to all other logged-in devices.
  // Without this call, Device B (and any other device) would continue showing
  // the draft in the chat list even after the message was sent.
  try {
    const submittedDraft = deferredSubmittedDrafts.get(readyCtx);
    // A retry may complete after navigation or after typing another draft in
    // the same chat. Only the exact cleared document still belongs to this send.
    if (!privacy.supported || (submittedDraft && !submittedDraft.editor.isDestroyed &&
        submittedDraft.editor.state.doc === submittedDraft.document &&
        get(draftEditorUIState).currentChatId === readyCtx.chatId)) {
      privacy.assertAuthorityCurrent();
      await clearCurrentDraft(submittedDraft);
      console.info(
        `[executeDeferredSend] Draft cleared for chat ${readyCtx.chatId.slice(-6)}`,
      );
    }
  } catch (clearError) {
    console.error(
      "[executeDeferredSend] Failed to clear draft after deferred send:",
      clearError,
    );
  }
  } finally {
    if (!reservedTurn.turnId) failPersonalChatTurn(reservedTurn, new Error('Deferred encrypted chat turn did not dispatch.'));
  }
}

/**
 * Clears the message field and resets it to initial state
 * @param editor The TipTap editor instance
 * @param shouldKeepFocus Whether to maintain focus after clearing (default: true on desktop, false on touch)
 */
export function clearMessageField(
  editor: Editor | null,
  shouldKeepFocus?: boolean,
) {
  if (!editor) return;
  resetEditorContent(editor, shouldKeepFocus);
}

/**
 * Creates a custom keyboard extension for handling Enter key events in the editor
 * @returns TipTap extension for custom keyboard handling
 */
export function createKeyboardHandlingExtension() {
  return Extension.create({
    name: "customKeyboardHandling",
    priority: 1000,

    addKeyboardShortcuts() {
      return {
        // Plain Enter inserts a line break. Sending is owned by the explicit send button.
        Enter: () => false,

        // Handle Shift+Enter for line breaks
        "Shift-Enter": () => {
          // Return false to let TipTap handle the default line break behavior
          return false;
        },
      };
    },
  });
}
