// i18n exports
// Keep this before component exports: several Svelte components import `text`
// from the package barrel while the barrel is still evaluating.
export * from "./src/i18n/setup";
export * from "./src/i18n/types";
export * from "./src/i18n/translations";
export {
  SUPPORTED_LANGUAGES,
  LANGUAGE_CODES,
  SUPPORTED_LOCALES,
  getLanguageByCode,
  isLanguageSupported,
  isRtlLanguage,
} from "./src/i18n/languages";

// Components
export { default as ChatHeader } from "./src/components/ChatHeader.svelte";
export { default as ReadOnlyMessage } from "./src/components/ReadOnlyMessage.svelte";
export {
  getCategoryGradientColors,
  getValidIconName,
  getFallbackIconForCategory,
  getLucideIcon,
  CATEGORY_GRADIENTS,
} from "./src/utils/categoryUtils";
export * from "./src/utils/settingsHashUtils";
export { focusTrap } from "./src/actions/focusTrap";
export { parse_message } from "./src/message_parsing/parse_message";
export { default as DevConsole } from "./src/components/DevConsole.svelte";
export { default as HeroHeader } from "./src/components/HeroHeader.svelte";
export { default as ActiveChat } from "./src/components/ActiveChat.svelte";
export { default as Not404Screen } from "./src/components/Not404Screen.svelte";
export { default as Notification } from "./src/components/Notification.svelte";
export { default as ChatMessageNotification } from "./src/components/ChatMessageNotification.svelte";
export { default as NotificationStack } from "./src/components/NotificationStack.svelte";
export { default as DemoChat } from "./src/components/DemoChat.svelte";
export { default as Header } from "./src/components/Header.svelte";
export { default as Footer } from "./src/components/Footer.svelte";
export { default as Settings } from "./src/components/Settings.svelte";
export { default as ProjectsPage } from "./src/components/projects/ProjectsPage.svelte";
export { default as WorkspaceHomeShell } from "./src/components/workspace/WorkspaceHomeShell.svelte";
export { default as WorkflowSidebar } from "./src/components/workspace/WorkflowSidebar.svelte";
export { default as WorkspaceDetailHeader } from "./src/components/workspace/WorkspaceDetailHeader.svelte";
export { default as WorkspaceReportIssueButton } from "./src/components/workspace/WorkspaceReportIssueButton.svelte";
export { default as ProjectDetailPage } from "./src/components/projects/ProjectDetailPage.svelte";
export { default as WorkflowDetailPage } from "./src/components/workflows/WorkflowDetailPage.svelte";
export { default as WorkflowGraphRenderer } from "./src/components/workflows/WorkflowGraphRenderer.svelte";
export { default as WorkflowTemplateShare } from "./src/components/workflows/WorkflowTemplateShare.svelte";
export { default as TaskDetailPage } from "./src/components/tasks/TaskDetailPage.svelte";
export { default as PlanDetailPage } from "./src/components/plans/PlanDetailPage.svelte";
export * from "./src/components/workspace/detailMetadataAdapters";
export { default as Login } from "./src/components/Login.svelte";
export { default as Chats } from "./src/components/chats/Chats.svelte";
export { default as SearchBar } from "./src/components/chats/search/SearchBar.svelte";
export { default as MetaTags } from "./src/components/MetaTags.svelte";
export { default as Icon } from "./src/components/Icon.svelte";
export { default as AppSettingsMemoriesPermissionDialog } from "./src/components/AppSettingsMemoriesPermissionDialog.svelte";
export { default as AnimatedChatExamples } from "./src/components/AnimatedChatExamples.svelte";
export { default as WaitingList } from "./src/components/WaitingList.svelte";
export { default as Highlights } from "./src/components/Highlights.svelte";
export { default as DesignGuidelines } from "./src/components/DesignGuidelines.svelte";
export { default as Community } from "./src/components/Community.svelte";
export { default as AppIconGrid } from "./src/components/AppIconGrid.svelte";
export { default as LargeSeparator } from "./src/components/LargeSeparator.svelte";
export { default as APIexample } from "./src/components/APIexample.svelte";
export { default as ProcessingDetails } from "./src/components/ProcessingDetails.svelte";
export { default as ChatMessage } from "./src/components/ChatMessage.svelte";
export { default as Field } from "./src/components/Field.svelte";
export { default as Button } from "./src/components/Button.svelte";
export { default as HealthAppCard } from "./src/components/cards/HealthAppCard.svelte";
export { default as EventAppCard } from "./src/components/cards/EventAppCard.svelte";
export { default as PushNotificationBanner } from "./src/components/PushNotificationBanner.svelte";
export { default as ConnectionStatusIndicator } from "./src/components/ConnectionStatusIndicator.svelte";
export { default as ConnectionStatusSlot } from "./src/components/ConnectionStatusSlot.svelte";
export { default as NewsroomSurface } from "./src/components/newsroom/NewsroomSurface.svelte";
export type {
  NewsroomAction,
  NewsroomArticleContent,
  NewsroomHero,
  NewsroomItem,
  NewsroomMediaSource,
  NewsroomSurfaceData,
  NewsroomView,
  SocialPostLink,
} from "./src/components/newsroom/types";
// Legal documents are served exclusively by the standalone public website.
// Removed export * from Settings.svelte as default export on line 6 is sufficient
// Types
export * from "./src/types/chat";
export type { EmbedType } from "./src/message_parsing/types";

// Stores
export * from "./src/stores/theme";
export * from "./src/stores/uiFont";
// Furry Mode exports are disabled until any furry art is made by human artists.
export * from "./src/stores/authStore"; // Export everything from authStore
export * from "./src/stores/menuState";
export * from "./src/stores/signupState";
export * from "./src/stores/panelStateStore"; // Export the new panel state store
export * from "./src/stores/uiStateStore"; // Also export the ui state store
export * from "./src/stores/settingsDeepLinkStore"; // Export the settings deep link store
export * from "./src/stores/activeChatStore"; // Export the active chat store for URL-based navigation
export * from "./src/stores/activeEmbedStore"; // Export the active embed store for URL-based embed navigation
export * from "./src/stores/phasedSyncStateStore"; // Export the phased sync state store
export * from "./src/stores/messageHighlightStore"; // Export the message highlight store for deep linking
export * from "./src/stores/websocketStatusStore"; // Export the WebSocket status store
export * from "./src/stores/userProfile"; // Export the user profile store for accessing last_opened chat
export * from "./src/stores/i18n"; // Export i18n stores (i18nLoaded, waitForTranslations)
export * from "./src/stores/notificationStore"; // Export notification store for displaying notifications
export * from "./src/stores/unreadMessagesStore"; // Export unread messages store for tracking unread chat messages
export * from "./src/stores/pendingNotificationReplyStore"; // Export pending notification reply store for notification-to-chat reply flow
export * from "./src/stores/mostUsedAppsStore"; // Export most used apps store for Apps
export * from "./src/stores/newsletterActionStore"; // Export newsletter action store for email link actions
export * from "./src/stores/serverStatusStore"; // Export server status store for self-hosted detection
export * from "./src/stores/appHealthStore"; // Export app health store for filtering apps by health status
export * from "./src/stores/appSkillsStore"; // Export app and feature availability stores
export * from "./src/stores/pushNotificationStore"; // Export push notification store for managing push notification state
export * from "./src/stores/networkStatusStore"; // Export network status store for offline/online detection
export * from "./src/stores/pairSessionStore"; // Export pair session store for magic pair login
export * from "./src/stores/workflowWorkspaceStore"; // Export workflows workspace cache/store
export * from "./src/stores/workflowTemplateProjectionStore"; // Export encrypted Workflow template projection index
export * from "./src/stores/teamStore"; // Export active team context for Teams workspace surfaces
export { personalDataStore } from "./src/stores/personalDataStore"; // Export privacy demo/store controls
export { openSearch, setSearchQuery } from "./src/stores/searchStore"; // Export openSearch and setSearchQuery for global keyboard shortcuts + 404 screen
export { notFoundPathStore } from "./src/stores/notFoundPathStore"; // Export 404 not-found path store
// loginOverlayStore removed - not needed

// Demo Chats
export * from "./src/demo_chats/store"; // Export demo chat stores
export * from "./src/demo_chats"; // Export demo chat data and helpers

// Services
export { chatDB, cryptoReady } from "./src/services/db"; // Export chat database + crypto init promise
export { chatListCache } from "./src/services/chatListCache"; // Export chat list cache for route-level draft recovery
export { anonymousChatStorage } from "./src/services/anonymousChatStorage"; // Export anonymous chat storage for route-level deep-link restore
export { isAnonymousChatId } from "./src/services/anonymousChatIds"; // Export anonymous chat ID helper for route guards
export { userDB } from "./src/services/userDB"; // Export user database
export { chatSyncService } from "./src/services/chatSyncService"; // Export chat sync service
export { webSocketService } from "./src/services/websocketService"; // Export WebSocket service for auth error handling
export { installE2ETestHooks } from "./src/services/e2eTestHooks"; // Export dev-only E2E hooks for app startup
export * from "./src/services/chatUrlService"; // Export chat URL service for deep linking
export * from "./src/services/deepLinkHandler"; // Export unified deep link handler
export * from "./src/services/workspacePrefetchService"; // Export workspace prefetch helpers
export {
  getKeyFromStorage,
  clearKeyFromStorage,
  checkAndClearMasterKeyOnLoad,
  // Embed key management functions for wrapped key architecture
  generateEmbedKey,
  deriveEmbedKeyFromChatKey,
  decryptWithChatKey,
  wrapEmbedKeyWithMasterKey,
  wrapEmbedKeyWithChatKey,
  unwrapEmbedKeyWithMasterKey,
  unwrapEmbedKeyWithChatKey,
  unwrapEmbedKeyWithEmbedKey,
  encryptWithEmbedKey,
  decryptWithEmbedKey,
} from "./src/services/cryptoService"; // Export cryptographic utilities
export { wasStayLoggedIn } from "./src/services/cryptoKeyStorage"; // Export stayLoggedIn detection for forced-logout notifications
export { decryptShareKeyBlob } from "./src/services/shareEncryption"; // Export share encryption utilities
export {
  generateEmbedShareKeyBlob,
  decryptEmbedShareKeyBlob,
  getEmbedKeyForSharing,
  type ShareDuration,
} from "./src/services/embedShareEncryption"; // Export embed share encryption utilities
export { embedStore } from "./src/services/embedStore"; // Export embed store
export { decodeToonContent } from "./src/services/embedResolver";
export type { EmbedKeyEntry } from "./src/services/embedStore";
export * from "./src/services/embedFullscreenController";
export * from "./src/services/projectService";
export { cleanupStaleConnectedProjectDownloads } from "./src/services/projectRemoteDownload";
export * from "./src/services/projectCreationNavigation";
export * from "./src/services/teamService";
export * from "./src/services/userTaskService";
export * from "./src/services/workflowTemplateService";
export { default as TasksPage } from "./src/components/tasks/TasksPage.svelte";
export { default as TaskProposalReview } from "./src/components/tasks/TaskProposalReview.svelte";
export { handleCodeRunOutputSyncedImpl } from "./src/services/handlersCodeRunOutputs";
export { handleNotebookRunOutputSyncedImpl } from "./src/services/handlersNotebookRunOutputs";
export { handleMessageHighlightAddedImpl } from "./src/services/handlersMessageHighlights";
export { shareMetadataQueue } from "./src/services/shareMetadataQueue"; // Export share metadata queue service
export { pushNotificationService } from "./src/services/pushNotificationService"; // Export push notification service
export { startNativeAppShell, isNativeAppShell, nativeHaptic, reportNativeAppShellKept, consumeNativeRoutes } from "./src/services/nativeAppShell"; // Apple app web interface bridge (TASK-4146)
export type { NativeHapticCue } from "./src/services/nativeAppShell";
export {
  saveSharedChatKey,
  getSharedChatKey,
  getAllSharedChatKeys,
  deleteSharedChatKey,
  clearAllSharedChatKeys,
  getStoredSharedChatIds,
  hasSharedChatKeys,
  deleteSharedKeysDatabase,
} from "./src/services/sharedChatKeyStorage"; // Export shared chat key storage for unauthenticated users

// Draft service - export constants and functions
export { LOCAL_CHAT_LIST_CHANGED_EVENT } from "./src/services/drafts/draftConstants"; // Export event constant for chat list updates
export {
  loadSessionStorageDraft,
  getAllDraftChatIdsWithDrafts,
} from "./src/services/drafts/sessionStorageDraftService"; // Export sessionStorage draft functions for deep linking

// Utils - export computeSHA256 for hashing
export { computeSHA256 } from "./src/message_parsing/utils";
// Utils - export chunk error handler for graceful handling of stale cache errors
export {
  isChunkLoadError,
  logChunkLoadError,
  forcePageReload,
  CHUNK_ERROR_MESSAGE,
  CHUNK_ERROR_NOTIFICATION_DURATION,
} from "./src/utils/chunkErrorHandler";
// Styles — design tokens (single source of truth)
export * from "./src/tokens/generated/tokens.generated";
import "./src/tokens/generated/theme.generated.css";
import "./src/tokens/generated/component-classes.generated.css";
import "./src/styles/buttons.css";
import "./src/styles/fields.css";
import "./src/styles/cards.css";
import "./src/styles/chat.css";
import "./src/styles/mates.css";
import "./src/styles/theme.css";
import "./src/styles/fonts.css";
import "./src/styles/icons.css";
import "./src/styles/icon-urls.generated.css";

// Actions
export { tooltip } from "./src/actions/tooltip";

// Config
export * from "./src/config/links";
export * from "./src/config/meta";
export * from "./src/config/api"; // Export API config helpers
export * from "./src/data/openmatesEvents";
