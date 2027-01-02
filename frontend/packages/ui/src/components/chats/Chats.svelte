<script lang="ts">
	import { onMount, onDestroy, createEventDispatcher, tick } from 'svelte';
	import { text } from '@repo/ui'; // Import text store for translations
	import ChatComponent from './Chat.svelte'; // Renamed to avoid conflict with Chat type
	import ChatProjectNavigator from './ChatProjectNavigator.svelte';
	import ProcessingWheel from './ProcessingWheel.svelte';
	import { runningChatGroups, runningChatIds, processingChatIds } from '../../stores/chatActivityStore';
	import { loadChatProjectIndex, invalidateChatProjectIndex, placeChatsInProject, createChatProjectFolder, openChatProjectScreen } from '../../services/chatProjectService';
	import { PROJECTS_CHANGED_EVENT } from '../../services/projectBrowserEvents';
	import { projectFolderChatIds, type ChatProjectLocation, type SidebarProject } from '../../utils/chatProjectNavigation';
	import { panelState, isActivityHistoryOpen } from '../../stores/panelStateStore';
	import { authStore } from '../../stores/authStore';
	import { chatDB } from '../../services/db';
	import { chatKeyManager } from '../../services/encryption/ChatKeyManager';
	import { getSharedChatUrl, saveSharedChatKey } from '../../services/sharedChatKeyStorage';
	import { sharedSubChatForList, rustGlobalSelectedPlan, rustSkipDraftActivation } from './utils/chatViewForList';
	import { loadSharedSubChatPage, type SharedChatCursor } from '../../services/sharedChatDetailsService';
	import SharedAuxiliaryLoadButton from '../SharedAuxiliaryLoadButton.svelte';
	import { draftEditorUIState } from '../../services/drafts/draftState'; // Renamed import
	import { isPersistedDraftOnlyChat } from '../../utils/chatDraftState';
	import { recordE2EDraftSelectionDecision, waitForE2EDraftSelectionCommit } from '../../services/e2eTestHooks';
	import { LOCAL_CHAT_LIST_CHANGED_EVENT } from '../../services/drafts/draftConstants';
	import type { Chat as ChatType, Message } from '../../types/chat'; // Removed unused ChatComponentVersions, TiptapJSON
	import { tooltip } from '../../actions/tooltip';
	import KeyboardShortcuts from '../KeyboardShortcuts.svelte';
	import { chatSyncService } from '../../services/chatSyncService';
	import { webSocketService } from '../../services/websocketService';
	import { dispatchEmbedFullscreen } from '../../services/embedFullscreenController';
	import { getLocalizedGroupTitle } from './utils/chatGroupUtils'; // Refactored grouping logic
	import { buildGroupInput, buildSortInput } from './utils/chatListInput'; // Rust chat-list policy input
	import { locale as svelteLocaleStore } from 'svelte-i18n'; // For date formatting in getLocalizedGroupTitle and reactivity in visiblePublicChats
	import { chatMetadataCache } from '../../services/chatMetadataCache'; // For cache invalidation
	import { hasRecentChatWindow } from '../../services/recentChatWindowCache';
	import { chatListCache } from '../../services/chatListCache'; // Global cache for chat list
	import { getCachedPinnedChatIds } from '../../services/db/chatKeyManagement';
	import { phasedSyncState } from '../../stores/phasedSyncStateStore'; // For tracking sync state across component lifecycle
	import { activeChatStore } from '../../stores/activeChatStore'; // For persisting active chat across component lifecycle
	import { userProfile } from '../../stores/userProfile'; // For hidden_demo_chats
	import { INTRO_CHATS, translateDemoChat, isLegalChat, getDemoMessages, isPublicChat, isExampleChat, getRecentExampleChats, getAllExampleChats, getExampleSubChats, getActiveNewsletterChatsByKind } from '../../demo_chats'; // For demo/intro chats
	import { convertDemoChatToChat } from '../../demo_chats/convertToChat'; // For converting demo chats to Chat type
	import { getAllDraftChatIdsWithDrafts, clearAllSessionStorageDrafts } from '../../services/drafts/sessionStorageDraftService'; // Import sessionStorage draft service
	import { notificationStore } from '../../stores/notificationStore'; // For notifications
	import { incognitoChatService } from '../../services/incognitoChatService'; // Import incognito chat service
	import { anonymousChatStorage } from '../../services/anonymousChatStorage';
	import { incognitoMode } from '../../stores/incognitoModeStore'; // Import incognito mode store
	import { hiddenChatStore } from '../../stores/hiddenChatStore'; // Import hidden chat store
	import { cancelOpenedChatStartup } from '../../services/rustCore/startupOpenedChats';
	import { activeTeamId, getActiveTeamContextSnapshot } from '../../stores/teamStore';
	import HiddenChatUnlock from './HiddenChatUnlock.svelte'; // Import hidden chat unlock component
	import { isSelfHosted } from '../../stores/serverStatusStore'; // For self-hosted detection (initialized once at app load)
	// NOTE: Demo chats are now decrypted server-side, so decryptShareKeyBlob is no longer needed here

	// --- Search imports ---
	import SearchBar from './search/SearchBar.svelte';
	import SearchResults from './search/SearchResults.svelte';
	import { search as performSearch, prepareSearchBackend, warmUpSearchIndex, invalidateChatSearchIndex, type SearchResults as SearchResultsType } from '../../services/searchService';
	import { searchStore, openSearch, closeSearch, setSearchQuery, setSearching } from '../../stores/searchStore';
	import { navigateToSettings } from '../../stores/settingsNavigationStore';
	import { messageHighlightStore, searchTextHighlightStore } from '../../stores/messageHighlightStore';
	import { copyToClipboard } from '../../utils/clipboardUtils';
	import { OPENMATES_EVENTS, type OpenMatesEvent } from '../../data/openmatesEvents';

	// --- Category circle imports (used by the sticky active-chat pin) ---
	import { getCategoryGradientColors, getFallbackIconForCategory, getLucideIcon } from '../../utils/categoryUtils';

	// --- Chat navigation store (prev/next arrow state for ChatHeader) ---
	import { chatNavigationStore, setChatNavigationList, releaseChatNavigationOwnership } from '../../stores/chatNavigationStore';

	const dispatch = createEventDispatcher();

// --- Debounce timer for updateChatListFromDB calls ---
let updateChatListDebounceTimer: ReturnType<typeof setTimeout> | null = null;
// 300ms debounce prevents redundant DB reads during rapid sync events mid-session.
// On cold boot (initial mount) the skipDebounce flag bypasses this for instant display.
const UPDATE_DEBOUNCE_MS = 300;
let activeChatRecoveryInFlightForId: string | null = null;

// --- Microtask coalescing for chatUpdated fast-path ---
// When many chats receive their first WS message in a burst (e.g. opening the sidebar
// during phased sync), handleChatUpdatedEvent fires N times synchronously. Each call
// previously reassigned allChatsFromDB, triggering the full $derived sort/group/filter
// chain N times — locking up the iOS main thread.
// Fix: buffer upserts into chatListCache (cheap) and flush allChatsFromDB only once per
// microtask checkpoint via Promise.resolve().then(). All events in the same JS task are
// coalesced into a single Svelte reactive update.
let _chatUpdatedFlushPending = false;
let _chatUpsertsDuringDbRead = new Map<string, ChatType>();
const LAST_ACTIVE_CHAT_FOR_DISPLAY_GLOBAL_KEY = '__openmates_last_active_chat_for_display__';

function getLastActiveChatIdForDisplay(): string | null {
	const globalScope = globalThis as typeof globalThis & Record<string, string | undefined>;
	return globalScope[LAST_ACTIVE_CHAT_FOR_DISPLAY_GLOBAL_KEY] ?? null;
}

function setLastActiveChatIdForDisplay(chatId: string | null): void {
	const globalScope = globalThis as typeof globalThis & Record<string, string | undefined>;
	if (chatId) {
		globalScope[LAST_ACTIVE_CHAT_FOR_DISPLAY_GLOBAL_KEY] = chatId;
	} else {
		delete globalScope[LAST_ACTIVE_CHAT_FOR_DISPLAY_GLOBAL_KEY];
	}
	lastActiveChatIdForDisplay = chatId;
}

	// --- Component State ---
	let allChatsFromDB: ChatType[] = $state([]);
	let explicitlyUnlockedChats: ChatType[] = $state([]);
	let sidebarProjects = $state<SidebarProject[]>([]);
	let projectLocation = $state<ChatProjectLocation | null>(null);
	let projectLoadError = $state(false);
	let projectIndexGeneration = 0;
	const requestedFolderChats = new Map<string, number>();
	async function refreshSidebarProjects(force = false): Promise<void> {
		const generation = ++projectIndexGeneration;
		try {
			const projects = await loadChatProjectIndex(force);
			if (generation !== projectIndexGeneration) return;
			sidebarProjects = projects; projectLoadError = false;
			if (projectLocation && !projects.some(project => project.id === projectLocation!.projectId)) projectLocation = null;
		} catch (error) {
			console.error('[Chats] Could not load project navigation:', error);
			if (generation === projectIndexGeneration) projectLoadError = true;
		}
	}
	$effect(() => {
		const authenticated = $authStore.isAuthenticated;
		void $activeTeamId;
		projectIndexGeneration++; sidebarProjects = []; projectLocation = null; requestedFolderChats.clear();
		if (authenticated) void refreshSidebarProjects();
	});
	onMount(() => {
		const changed = () => { invalidateChatProjectIndex(); void refreshSidebarProjects(true); };
		const reveal = () => { closeSearch(); activityHistoryElement?.scrollTo({ top: 0, behavior: 'auto' }); };
		window.addEventListener(PROJECTS_CHANGED_EVENT, changed);
		window.addEventListener('openmates-reveal-running-chats', reveal);
		return () => { projectIndexGeneration++; window.removeEventListener(PROJECTS_CHANGED_EVENT, changed); window.removeEventListener('openmates-reveal-running-chats', reveal); };
	});
	async function dropChatInFolder(chatId: string, location: ChatProjectLocation): Promise<void> {
		try {
			const chat = await chatDB.getChat(chatId);
			if (!chat) throw new Error('Chat is unavailable');
            await placeChatsInProject([chat], location, 'move');
		} catch (error) { console.error('[Chats] Could not move chat into project:', error); notificationStore.error($text('chats.projects.error')); }
	}
	// Syncing indicator: true when authenticated AND sync has not completed yet
	// Using $derived ensures reactivity to both authStore and phasedSyncState changes
	let syncing = $derived($authStore.isAuthenticated && !$phasedSyncState.initialSyncCompleted);
	let syncComplete = $state(false); // Shows "Sync complete" message briefly
	let selectedChatId: string | null = $state(null); // ID of the currently selected chat (synced with activeChatStore)
	let lastActiveChatIdForDisplay: string | null = $state(getLastActiveChatIdForDisplay()); // Keeps the last active chat visible after returning to new-chat mode
	let _chatIdToSelectAfterUpdate: string | null = $state(null); // Helper to select a chat after list updates
	let _draftChatIdToSelectAfterUpdate: string | null = $state(null);
	let _draftSelectionExpectedActiveId: string | null | undefined = $state(undefined);
	let currentServerSortOrder: string[] = $state([]); // Server's preferred sort order for chats
	let sessionStorageDraftUpdateTrigger = $state(0); // Trigger for reactivity when sessionStorage drafts change

	function upsertLocalChatList(chat: ChatType): void {
		if (chatListCache.isUpdateInProgress()) {
			_chatUpsertsDuringDbRead.set(chat.chat_id, chat);
		}
		const chatIndex = allChatsFromDB.findIndex(c => c.chat_id === chat.chat_id);
		if (chatIndex !== -1) {
			allChatsFromDB[chatIndex] = chat;
			allChatsFromDB = [...allChatsFromDB];
			return;
		}
		allChatsFromDB = [...allChatsFromDB, chat];
	}

	function mergeDbSnapshotWithInFlightUpserts(chatsFromDb: ChatType[]): ChatType[] {
		if (_chatUpsertsDuringDbRead.size === 0) {
			return chatsFromDb;
		}

		const mergedById = new Map(chatsFromDb.map(chat => [chat.chat_id, chat]));
		for (const [chatId, chat] of Array.from(_chatUpsertsDuringDbRead.entries())) {
			mergedById.set(chatId, chat);
		}
		_chatUpsertsDuringDbRead = new Map();
		return Array.from(mergedById.values());
	}

	function applyPendingCacheUpsertsToLocalList(): void {
		const pendingChats = chatListCache.getPendingUpserts();
		if (pendingChats.length === 0) return;

		for (const chat of pendingChats) {
			upsertLocalChatList(chat);
		}
		console.debug(`[Chats] Applied ${pendingChats.length} pending chat-list upsert(s) to local state`);
	}

	async function recoverActiveChatForDisplay(chatId: string): Promise<void> {
		if (activeChatRecoveryInFlightForId === chatId) return;
		activeChatRecoveryInFlightForId = chatId;

		try {
			const recoveredChat = await chatDB.getChat(chatId) ?? chatListCache.getPendingOrCachedChat(chatId);
			if (!recoveredChat) {
				console.debug('[Chats] Active chat missing from limited list and not found in cache/IDB:', chatId);
				return;
			}
			if (!$authStore.isAuthenticated) return;

			upsertLocalChatList(recoveredChat);
			chatListCache.upsertChat(recoveredChat);
			console.debug('[Chats] Recovered active chat for sidebar display:', chatId);
		} catch (error) {
			console.warn('[Chats] Failed to recover active chat for sidebar display:', chatId, error);
		} finally {
			if (activeChatRecoveryInFlightForId === chatId) {
				activeChatRecoveryInFlightForId = null;
			}
		}
	}

	const RECENT_CHAT_LIMIT = 100;

	// Phased Loading State — progressive display with incremental pagination:
	// Display starts at 11 user chats, each "Show more" click reveals 20 more.
	// Show more uses cached history first and falls through to server pagination.
	// loadTier tracks server fetch state: 'initial'→'all_local'→'loading_server'
	let loadTier: 'initial' | 'all_local' | 'loading_server' = $state('initial');
	let olderChatsOnDemand: ChatType[] = $state([]);
	let localPaginationOffset = RECENT_CHAT_LIMIT;
	let localHistoryExhausted = $state(false);
	let cachedRecentWindowFull = $state(false);
	let hasMoreOnServer = $state(false); // Whether the server has more chats beyond what's been loaded
	let serverPaginationOffset = $state(RECENT_CHAT_LIMIT); // Next offset for fetching older chats from server
	let loadingMoreChats = $state(false); // True while a "load more" request is in-flight
	let totalServerChatCount = $state<number | undefined>(); // Total chat count reported by the server
	$effect(() => {
		void $activeTeamId;
		void $authStore.isAuthenticated;
		searchController?.abort();
		cachedSearchHistory = null;
		olderChatsOnDemand = [];
		explicitlyUnlockedChats = [];
		localPaginationOffset = RECENT_CHAT_LIMIT;
		localHistoryExhausted = false;
		cachedRecentWindowFull = false;
		serverPaginationOffset = RECENT_CHAT_LIMIT;
		totalServerChatCount = undefined;
		hasMoreOnServer = false;
		loadingMoreChats = false;
		loadTier = 'initial';
	});

	// Select Mode State
	let selectMode = $state(false); // Whether we're in multi-select mode
	let selectedChatIds = $state<Set<string>>(new Set()); // Set of selected chat IDs
	let lastSelectedChatId: string | null = $state(null); // Track last selected chat for range selection
	let expandedSubChatParentIds = $state<Set<string>>(new Set());
	type SharedSubChatLoadState = {
		initialized: boolean;
		loading: boolean;
		error: boolean;
		hasMoreBefore: boolean;
		cursor: SharedChatCursor | null;
	};
	let sharedSubChatLoads = $state<Record<string, SharedSubChatLoadState>>({});

	async function loadSharedSubChats(parent: ChatType): Promise<void> {
		const chatId = parent.chat_id;
		const current = sharedSubChatLoads[chatId];
		if (current?.loading || (current?.initialized && !current.hasMoreBefore && !current.error)) return;
		const cursor = current?.initialized ? current.cursor : null;
		sharedSubChatLoads = { ...sharedSubChatLoads, [chatId]: {
			initialized: current?.initialized ?? false, loading: true, error: false,
			hasMoreBefore: current?.hasMoreBefore ?? true, cursor
		} };
		try {
			const key = await chatKeyManager.getKey(chatId);
			if (!key) throw new Error('Shared chat key is unavailable');
			const originalShareUrl = await getSharedChatUrl(chatId);
			const page = await loadSharedSubChatPage(chatId, cursor);
			for (const row of page.items) {
				if (!chatDB.setChatKey(row.id, key, 'share_link')) throw new Error('Shared child key was rejected');
				if (allChatsFromDB.some(chat => chat.chat_id === row.id)) continue;
				const existing = await chatDB.getChat(row.id);
				if (existing) {
					upsertLocalChatList(existing);
					continue;
				}
				const child = await sharedSubChatForList(row, parent);
				await saveSharedChatKey(row.id, key, originalShareUrl);
				await chatDB.addChat(child);
				upsertLocalChatList(child);
			}
			sharedSubChatLoads = { ...sharedSubChatLoads, [chatId]: {
				initialized: true, loading: false, error: false,
				hasMoreBefore: page.hasMoreBefore, cursor: page.nextCursor
			} };
		} catch (error) {
			console.warn('[Chats] Shared subchat page failed:', error);
			sharedSubChatLoads = { ...sharedSubChatLoads, [chatId]: {
				initialized: current?.initialized ?? false, loading: false, error: true,
				hasMoreBefore: current?.hasMoreBefore ?? true, cursor
			} };
		}
	}

	// Hidden Chats State
	let showHiddenChatUnlock = $state(false); // Show unlock modal (for context menu hide action)

	function toggleSubChatsForParent(chatId: string, parent?: ChatType): void {
		const next = new Set(expandedSubChatParentIds);
		if (next.has(chatId)) {
			next.delete(chatId);
		} else {
			next.add(chatId);
		}
		expandedSubChatParentIds = next;
		if (next.has(chatId)) {
			const chat = parent ?? allChatsFromDB.find(item => item.chat_id === chatId);
			if (chat?.is_shared_by_others && !chat.parent_id && !sharedSubChatLoads[chatId]?.initialized) {
				void loadSharedSubChats(chat);
			}
		}
	}
	let isFirstTimeUnlock = $state(false); // True if setting code for first time
	let chatIdToHideAfterUnlock: string | null = $state(null); // Chat ID to hide after unlock
	let hiddenChatState = $derived($hiddenChatStore); // Reactive hidden chat state
	
	// Inline unlock form state (shown when "Show hidden chats" button is clicked or when hiding a chat)
	let showInlineUnlock = $state(false); // Show inline unlock form
	let inlineUnlockCode = $state(''); // Code input for inline unlock
	let inlineUnlockError = $state(''); // Error message for inline unlock
	let inlineUnlockLoading = $state(false); // Loading state for inline unlock
	let inlineUnlockInput: HTMLInputElement | null = $state(null); // Reference to input element
	let chatIdToHideAfterInlineUnlock: string | null = $state(null); // Chat ID to hide after inline unlock
	
	// Scroll state for ensuring scroll can reach 0 when hidden chats are unlocked
	let activityHistoryElement: HTMLDivElement | null = $state(null); // Reference to scrollable container
	
	// Active chat visibility tracking — used to show a sticky pin when the active chat scrolls out of view.
	// 'top'    → active chat is above the visible area (show pin at top)
	// 'bottom' → active chat is below the visible area (show pin at bottom)
	// null     → active chat is visible (no pin needed)
	let activeChatOutOfViewDirection: 'top' | 'bottom' | null = $state(null);
	// Reference to the currently active chat's DOM element so we can observe its visibility
	let activeChatElement: HTMLDivElement | null = $state(null);
	// activeChatData is declared later (after allChats) to avoid "used before declaration" error
	
	// --- Search State ---
	// Reactive subscription to search store for template rendering
	let searchState = $derived($searchStore);
	// Opening the search bar starts loading the search backend while the user types.
	let searchBarOpen = $derived($searchStore.isActive);
	$effect(() => {
		if (searchBarOpen) prepareSearchBackend();
	});
	// Search results from the last completed search
	let searchResults: SearchResultsType | null = $state(null);
	// Reference to the SearchResults component for keyboard navigation
	let searchResultsComponent: { focusNext: () => void; focusPrevious: () => void; activateFocused: () => void } | null = $state(null);
	
	// Self-hosted mode state is now managed by serverStatusStore
	// isSelfHosted is imported from the store (initialized once at app load to prevent UI flashing)
	// When true, legal chats (privacy, terms, imprint) are hidden from the sidebar.

	// --- Reactive Effects ---

	// SAFETY NET: Force-clear "Syncing..." after 60s to prevent infinite syncing indicator.
	// The service layer and timeout mechanism (30s) should handle this, but if both fail
	// (e.g., WebSocket flaps, component remount timing), this ensures the UI never gets stuck.
	const SYNC_SAFETY_TIMEOUT_MS = 60_000;
	$effect(() => {
		if (syncing) {
			const safetyTimeout = setTimeout(() => {
				console.warn('[Chats] Safety timeout: forced sync complete after 60s');
				phasedSyncState.markSyncCompleted();
			}, SYNC_SAFETY_TIMEOUT_MS);
			return () => clearTimeout(safetyTimeout);
		}
	});

	// Reactive sync: Update selectedChatId when activeChatStore changes (e.g., from deep links)
	// This ensures the chat gets highlighted when loaded via deep link after component mount
	// IMPORTANT: $effect must be at the top level, not inside onMount (Svelte 5 requirement)
	$effect(() => {
		const activeChat = $activeChatStore;
		console.debug('[Chats] $effect triggered - activeChat:', activeChat, 'selectedChatId:', selectedChatId);
		if (activeChat && activeChat !== selectedChatId) {
			console.debug('[Chats] Syncing selectedChatId with activeChatStore:', activeChat);
			selectedChatId = activeChat;
			setLastActiveChatIdForDisplay(activeChat);
		} else if (activeChat && activeChat === selectedChatId) {
			console.debug('[Chats] selectedChatId already matches activeChat:', activeChat);
			setLastActiveChatIdForDisplay(activeChat);
		} else if (!activeChat) {
			console.debug('[Chats] activeChat is null/empty');
		}
	});

	// --- Active chat out-of-view tracking ---
	// Uses IntersectionObserver to detect when the active chat item scrolls out of the visible
	// scroll container. When it leaves the top edge we show a sticky pin at the top; when it
	// leaves the bottom edge we show a sticky pin at the bottom. This lets users always spot the
	// active chat even after scrolling far away from it.
	//
	// Implementation: We use a Svelte action (`trackActiveChatElement`) on every chat item. The
	// action registers the element in `activeChatElement` when its chat_id matches `selectedChatId`.
	// A separate $effect then wires up an IntersectionObserver on `activeChatElement`.
	// Using an action (vs. bind:this with a conditional expression) is required because Svelte 5
	// only allows bind:this on simple identifiers.
	
	// Re-sync activeChatElement whenever selectedChatId changes.
	$effect(() => {
		// Access selectedChatId so this effect re-runs when it changes
		void selectedChatId;
		void activityHistoryElement;
		// After DOM updates, query for the active chat element
		// We use requestAnimationFrame to wait for Svelte's DOM patch to complete
		requestAnimationFrame(() => {
			if (!activityHistoryElement) {
				activeChatElement = null;
				return;
			}
			const el = activityHistoryElement.querySelector('.chat-item.active') as HTMLDivElement | null;
			activeChatElement = el;
		});
	});

	$effect(() => {
		const el = activeChatElement;
		const container = activityHistoryElement;
		if (!el || !container) {
			activeChatOutOfViewDirection = null;
			return;
		}

		// IntersectionObserver with the scroll container as the root.
		// A threshold of 0 means any pixel of the element being invisible triggers the callback.
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries[0];
				if (entry.isIntersecting) {
					// Active chat is visible — hide pin
					activeChatOutOfViewDirection = null;
				} else {
					// Determine which side the element disappeared to by comparing the element's
					// bounding rect with the container's bounding rect.
					const containerRect = container.getBoundingClientRect();
					const elementRect = el.getBoundingClientRect();
					if (elementRect.bottom <= containerRect.top) {
						// Element is above the container's visible area
						activeChatOutOfViewDirection = 'top';
					} else {
						// Element is below the container's visible area
						activeChatOutOfViewDirection = 'bottom';
					}
				}
			},
			{
				root: container,
				threshold: 0,
			}
		);

		observer.observe(el);
		return () => observer.disconnect();
	});

	// --- Reactive Computations for Display ---

	function hasEventEnded(event: OpenMatesEvent): boolean {
		const endDate = new Date(event.date_end || event.date_start);
		if (Number.isNaN(endDate.getTime())) {
			console.warn('[Chats] Event has invalid date and will be hidden from sidebar:', event.id);
			return true;
		}
		return endDate.getTime() < Date.now();
	}

	const DEFAULT_EVENT_LIMIT = 3;
	let visibleEventLimit = $state(DEFAULT_EVENT_LIMIT);
	// Keep the nearest upcoming events first, independent of their source order.
	let upcomingOpenMatesEvents = $derived(OPENMATES_EVENTS
		.filter(event => !hasEventEnded(event))
		.sort((a, b) => new Date(a.date_start).getTime() - new Date(b.date_start).getTime()));
	let visibleOpenMatesEvents = $derived(upcomingOpenMatesEvents.slice(0, visibleEventLimit));
	let remainingEventsCount = $derived(Math.max(0, upcomingOpenMatesEvents.length - visibleEventLimit));
	// Incremented by the language-changed event handler so visiblePublicChats
	// is guaranteed to re-derive after translations are confirmed loaded —
	// even when the locale change originates from a ?lang= URL param (which
	// doesn't rely solely on store-subscription timing).
	let _languageChangeTick = $state(0);
	let latestNewsItems = $derived((() => {
		if ($isSelfHosted) return [];
		// Re-resolve translated release titles whenever the app language changes.
		void $svelteLocaleStore;
		void $text;
		void _languageChangeTick;

		return getActiveNewsletterChatsByKind('announcements')
			.filter((chat) => chat.slug.startsWith('introducing-openmates-v') && Boolean(chat.metadata.publishedAt))
			.slice()
			.sort((a, b) => Date.parse(b.metadata.publishedAt || '') - Date.parse(a.metadata.publishedAt || ''))
			.slice(0, 3)
			.map((chat) => translateDemoChat(chat));
	})());

	function formatNewsDate(publishedAt: string | undefined): string {
		if (!publishedAt) return '';
		const date = new Date(publishedAt);
		if (Number.isNaN(date.getTime())) return '';
		return new Intl.DateTimeFormat($svelteLocaleStore || undefined, {
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		}).format(date);
	}

	const DEFAULT_EXAMPLE_CHAT_LIMIT = 10;
	let visibleExampleChatLimit = $state(DEFAULT_EXAMPLE_CHAT_LIMIT);

	function getHiddenPublicChatIds(): string[] {
		return $authStore.isAuthenticated ? ($userProfile.hidden_demo_chats || []) : [];
	}

	function uniqueChatsById(chats: ChatType[]): ChatType[] {
		const seenIds = new Set<string>();
		const uniqueChats: ChatType[] = [];
		for (const chat of chats) {
			if (seenIds.has(chat.chat_id)) continue;
			seenIds.add(chat.chat_id);
			uniqueChats.push(chat);
		}
		return uniqueChats;
	}

	function getSearchableChats(cachedHistory: ChatType[]): ChatType[] {
		const hiddenIds = getHiddenPublicChatIds();
		const allExampleChats = getAllExampleChats()
			.filter(chat => !hiddenIds.includes(chat.chat_id))
			.map(chat => ({
				...chat,
				group_key: 'examples'
			}));

		return uniqueChatsById([...allChats, ...cachedHistory, ...allExampleChats]);
	}

	// Public chat sections contain introductions, examples and tips.
	let visiblePublicChats = $derived((() => {
		// Reference the locale store to make the derived recalculate when language changes
		// This triggers reactivity whenever the user changes the language
		void $svelteLocaleStore;

		// Reference the text store to ensure reactivity when translations are loaded
		void $text;

		// Explicit dependency on language-changed events (bumped by languageChangeHandler).
		// This guarantees a re-derive after the ?lang= URL param flow completes — that path
		// dispatches language-changed only after waitLocale() resolves, so translations are
		// confirmed loaded when this runs.
		void _languageChangeTick;
		
		// Example chats are static — no store subscription needed
		
		// Get hidden IDs for authenticated users (shared between demo and legal chats)
		const hiddenIds = getHiddenPublicChatIds();
		
		// 1. Static intro chats (bundled with app)
		let introChats: ChatType[] = [];
		if (!$authStore.isAuthenticated) {
			introChats = INTRO_CHATS
				.map(demo => translateDemoChat(demo)) // Translate to user's locale
				.map(demo => {
					const chat = convertDemoChatToChat(demo);
					chat.group_key = 'intro';
					return chat;
				});
		} else {
			// For authenticated users, filter out hidden intro chats
			introChats = INTRO_CHATS
				.filter(demo => !hiddenIds.includes(demo.chat_id))
				.map(demo => translateDemoChat(demo)) // Translate to user's locale
				.map(demo => {
					const chat = convertDemoChatToChat(demo);
					chat.group_key = 'intro';
					return chat;
				});
		}
		
		// 2. Example chats (hardcoded static data)
		// These are shown for all users (authenticated and non-authenticated)
		const allVisibleExampleChats = getRecentExampleChats(Number.MAX_SAFE_INTEGER)
			.filter(chat => !hiddenIds.includes(chat.chat_id))
			.slice(0, visibleExampleChatLimit);
		const exampleChats: ChatType[] = allVisibleExampleChats
			.map(chat => ({
				...chat,
				group_key: 'examples' // Example chats go in "Examples" group
			}));
		
		// 3. Tips & Tricks chats — shown only when entries exist. Product
		// announcements now live on the public /news pages rather than in Chats.
		const tipsAndTricksChats: ChatType[] = getActiveNewsletterChatsByKind('tips')
			.filter(chat => !hiddenIds.includes(chat.chat_id))
			.slice()
			.sort((a, b) => {
				const at = Date.parse(a.metadata.lastUpdated || '') || 0;
				const bt = Date.parse(b.metadata.lastUpdated || '') || 0;
				return bt - at;
			})
			.slice(0, 3)
			.map(demo => translateDemoChat(demo))
			.map(demo => {
				const chat = convertDemoChatToChat(demo);
				chat.group_key = 'tips_and_tricks';
				return chat;
			});


		return [...introChats, ...exampleChats, ...tipsAndTricksChats];
	})());

	// Combine public chats (intro + example chats + legal) with real chats from IndexedDB
	// Also include sessionStorage-only chats for non-authenticated users (new chats with drafts)
	// Also include shared chats for non-authenticated users (loaded from IndexedDB but marked for cleanup)
	// Also include incognito chats (stored in sessionStorage, not IndexedDB)
	// Filter out any duplicates (legal chats might be in IndexedDB if previously opened)
	//
	// ARCHITECTURE:
	// - Intro chats: Static, bundled with app, stored in INTRO_CHATS array (in-memory)
	// - Example chats: Static hardcoded example chats from exampleChatStore
	// - Real chats: User's actual chats, stored in IndexedDB
	// - Shared chats: Chats shared with user, stored in IndexedDB (temporary for viewing)
	// - Incognito chats: Ephemeral chats, stored in sessionStorage
	let incognitoChatsTrigger = $state(0); // Trigger for reactivity when incognito chats change
	let incognitoChats: ChatType[] = $state([]); // Cache for incognito chats
	let anonymousChatsTrigger = $state(0);
	let anonymousChats: ChatType[] = $state([]);

	let allChats = $derived((() => {
		void visiblePublicChats;
		const contextTeamId = $activeTeamId;

		// 1. Process real chats from IndexedDB (exclude public chats - they come from visiblePublicChats, and sub-chats - they are rendered nested)
		const processedRealChats = uniqueChatsById(chatListCache.filterDeletedChats([
			...allChatsFromDB, ...explicitlyUnlockedChats, ...$runningChatGroups.map(group => group.chat)
		]))
			.filter(chat =>
				(chat.team_id ?? null) === contextTeamId &&
				!isLegalChat(chat.chat_id) &&
				!isPublicChat(chat.chat_id) &&
				(projectLocation !== null || (!chat.parent_id && !chat.is_sub_chat))
			);

		// 2. Identify which visiblePublicChats should be excluded (already in IndexedDB for some reason)
		// CRITICAL: We don't filter out public chats from visiblePublicChats even if they are in the DB,
		// because they are already filtered out of processedRealChats. This ensures they always show up.
		const filteredPublicChats = visiblePublicChats;
		
		// Reference incognitoChatsTrigger to make this reactive to incognito chat changes
		void incognitoChatsTrigger;
		void anonymousChatsTrigger;
		
		// Load incognito chats (only if incognito mode is enabled)
		// This is async, so we use the cached incognitoChats array which is updated via effect
		const _incognitoChats = incognitoChats;
		const _anonymousChats = anonymousChats;
		
		// CRITICAL: For non-authenticated users, include sessionStorage-only chats (new chats with drafts)
		// These are chats that have drafts in sessionStorage but don't exist in IndexedDB yet
		// Reference sessionStorageDraftUpdateTrigger to make this reactive to draft changes
		void sessionStorageDraftUpdateTrigger; // Reference to trigger reactivity
		let sessionStorageChats: ChatType[] = [];
		let sharedChats: ChatType[] = [];
		if (!$authStore.isAuthenticated) {
			const sessionDraftChatIds = getAllDraftChatIdsWithDrafts();
			// Filter out demo/legal chat IDs (they're already in visiblePublicChats)
			// and chat IDs that are already in IndexedDB
			const existingChatIds = new Set([
				...filteredPublicChats.map(c => c.chat_id),
				...processedRealChats.map(c => c.chat_id),
				..._incognitoChats.map(c => c.chat_id) // Also exclude incognito chats
			]);
			
			for (const chatId of sessionDraftChatIds) {
				if (!existingChatIds.has(chatId)) {
					// Create a virtual chat object for this sessionStorage-only chat
					const now = Math.floor(Date.now() / 1000);
					const virtualChat: ChatType = {
						chat_id: chatId,
						encrypted_title: null,
						title: null,
						messages_v: 0,
						title_v: 0,
						draft_v: 0,
						encrypted_draft_md: null,
						encrypted_draft_preview: null,
						last_edited_overall_timestamp: now,
						unread_count: 0,
						created_at: now,
						updated_at: now,
						processing_metadata: false,
						waiting_for_metadata: false,
						encrypted_category: null,
						encrypted_icon: null
					};
					sessionStorageChats.push(virtualChat);
					console.debug('[Chats] Added sessionStorage-only chat to list:', chatId);
				}
			}
			
			// Include shared chats from IndexedDB for non-authenticated users
			// These are chats that were loaded via share links and stored in IndexedDB
			// Shared chat keys are now stored in IndexedDB (sharedChatKeyStorage) instead of sessionStorage
			// The sharedChats array will be populated asynchronously via loadSharedChatsForNonAuth()
			// For now, include any chats that have keys in the memory cache (chatDB.chatKeys)
			for (const chat of processedRealChats) {
				if (!existingChatIds.has(chat.chat_id)) {
					// Check if we have a key for this chat (indicating it's a shared chat we can decrypt)
					const hasKey = chatKeyManager.getKeySync(chat.chat_id) !== null;
					if (hasKey) {
						sharedChats.push(chat);
						console.debug('[Chats] Added shared chat to list (has key in cache):', chat.chat_id);
					}
				}
			}
		}
		
		// CRITICAL SAFEGUARD: Deduplicate the final array by chat_id
		// ORDER MATTERS: We put processedRealChats first so that dynamic demo chats (which have group_key='examples')
		// are preferred over hardcoded visiblePublicChats (which might have group_key='intro')
		// Append older chats loaded on demand after the current DB snapshot.
		const contextOlderChats = chatListCache.filterDeletedChats(olderChatsOnDemand).filter(
			(chat) => (chat.team_id ?? null) === contextTeamId
		);
		const contextPublicChats = contextTeamId ? [] : filteredPublicChats;
		const combinedChats = [...processedRealChats, ...contextPublicChats, ...sessionStorageChats, ...sharedChats, ..._anonymousChats, ..._incognitoChats, ...contextOlderChats];
		const seenIds = new Set<string>();
		const deduplicatedChats: ChatType[] = [];
		for (const chat of combinedChats) {
			if (!seenIds.has(chat.chat_id)) {
				seenIds.add(chat.chat_id);
				deduplicatedChats.push(chat);
			} else {
				// Only log if it's not an expected overlap (like a public chat already in list)
				if (!isPublicChat(chat.chat_id)) {
					console.warn(`[Chats] DUPLICATE CHAT DETECTED AND FILTERED: ${chat.chat_id} - this indicates a bug in chat creation`);
				}
			}
		}
		
		// Final log for debugging example chat categorization
		const exampleChatCount = deduplicatedChats.filter(c => c.group_key === 'examples').length;
		if (exampleChatCount > 0) {
			console.debug(`[Chats] Found ${exampleChatCount} example chat(s) in 'examples' group`);
		}
		
		return deduplicatedChats;
	})());

	// The Chat object for the currently active chat (used to render the sticky pin label).
	// Declared here (after allChats) to avoid "block-scoped variable used before its declaration".
	let activeChatData: ChatType | null = $derived(
		selectedChatId ? (allChats.find(c => c.chat_id === selectedChatId) ?? null) : null
	);

	$effect(() => {
		const chatIdToKeepVisible = selectedChatId ?? lastActiveChatIdForDisplay;
		if (!$authStore.isAuthenticated || !chatIdToKeepVisible || isPublicChat(chatIdToKeepVisible)) return;
		if (allChatsFromDB.some(chat => chat.chat_id === chatIdToKeepVisible)) return;

		// The cold-boot/sidebar-remount path reads a limited IDB slice for fast first paint.
		// Draft-only chats can be active but outside that message-timestamp slice, so recover
		// just the active row instead of expanding the whole list.
		void recoverActiveChatForDisplay(chatIdToKeepVisible);
	});

	// Decrypted metadata for the sticky active-chat pin (title, category, icon).
	// Mirrors what Chat.svelte does via chatMetadataCache — async, so stored in $state.
	let activePinTitle: string | null = $state(null);
	let activePinCategory: string | null = $state(null);
	let activePinIcon: string | null = $state(null);

	$effect(() => {
		const chat = activeChatData;
		if (!chat) {
			activePinTitle = null;
			activePinCategory = null;
			activePinIcon = null;
			return;
		}
		// Public chats (demo/legal/newsletter) have plaintext titles and no encrypted metadata
		if (isPublicChat(chat.chat_id)) {
			activePinTitle = chat.title || null;
			activePinCategory = null;
			activePinIcon = null;
			return;
		}
		// Authenticated user chats — load from cache (non-blocking)
		chatMetadataCache.getDecryptedMetadata(chat).then((meta) => {
			if (!meta) return;
			activePinTitle = meta.title || chat.title || null;
			activePinCategory = meta.category || null;
			activePinIcon = meta.icon || null;
		});
	});

	// --- Offline-first guarantee: reload from IDB when sync restarts ---
	// When the server disconnects (e.g., server restart), phasedSyncState.reset() sets
	// initialSyncCompleted = false, which flips `syncing` from false → true. During this
	// window, nothing will repopulate allChatsFromDB until the server comes back and sync
	// completes — unless we proactively reload from IndexedDB here.
	//
	// CRITICAL: We reload unconditionally (not just when allChatsFromDB.length === 0).
	// Even if chats are currently displayed, the list may have been partially cleared or
	// stale due to a race between the disconnect and the auth double-check (now removed).
	// Always reloading from IDB on sync restart guarantees the user always sees their chats
	// regardless of server availability. The reload is a no-op if IDB has no data.
	let _prevSyncingForReload: boolean | undefined;
	$effect(() => {
		const currentSyncing = syncing;
		if (currentSyncing && _prevSyncingForReload === false && $authStore.isAuthenticated) {
			// Sync restarted (server disconnect/reconnect) — always reload from IndexedDB.
			// This is the primary offline-first guarantee: chats must be visible even when
			// the server is down, overloaded, or restarting.
			console.info('[Chats] Sync restarted — reloading from IndexedDB (offline-first guarantee)');
			chatListCache.markDirty();
			updateChatListFromDB(true, /* skipDebounce */ true).catch(err =>
				console.error('[Chats] Error reloading from IDB after sync restart:', err)
			);
		}
		_prevSyncingForReload = currentSyncing;
	});

	// Sort all chats (demo + real) using the utility function
	// The chatState unit
	// decides the order and grouping; the result arrives one render after its inputs change.
	let rustSortedAllChats = $state.raw<ChatType[]>([]);
	$effect(() => {
		const chats = allChats;
		const input = buildSortInput(chats, currentServerSortOrder);
		let stale = false;
		void import('../../services/rustCore/chatState/rustChatList')
			.then((rust) => rust.rustSortChats(chats, input))
			.then((sorted) => { if (!stale) rustSortedAllChats = sorted; })
			.catch((error) => console.error('[Chats] Rust chat-list sort failed', error));
		return () => { stale = true; };
	});
	let sortedAllChats = $derived(rustSortedAllChats);

	// CRITICAL CHANGE: Show all chats immediately, even those waiting for metadata
	// Chats with waiting_for_metadata will display with status indicators (Sending/Processing)
	// instead of being hidden from the sidebar
	// Filter out hidden chats from main list.
	// Hidden chats are identified by decryption failure (no DB flag). Locked hidden chats are marked as `is_hidden_candidate`.
	let sortedAllChatsFiltered = $derived((() => {
		const sorted = sortedAllChats;
		if (!$authStore.isAuthenticated) {
			return sorted;
		}
		return sorted.filter(chat => !chat.is_hidden && !chat.is_hidden_candidate);
	})());
	let runningGroupsForSidebar = $derived($runningChatGroups.filter(group => sortedAllChatsFiltered.some(chat => chat.chat_id === group.chat.chat_id)));
	let runningRootIds = $derived(new Set(runningGroupsForSidebar.map(group => group.chat.chat_id)));
	let folderRunningIds = $derived($processingChatIds);
	let locationChatIds = $derived.by(() => {
		if (!projectLocation) return null;
		const project = sidebarProjects.find(project => project.id === projectLocation!.projectId);
		return project ? projectFolderChatIds(project, projectLocation.folderId) : new Set<string>();
	});
	let organizedChatIds = $derived(new Set(sidebarProjects.flatMap(project => project.chats.map(chat => chat.chatId))));

	// Separate list for hidden chats (only shown when unlocked)
	let hiddenChats = $derived((() => {
		if (!hiddenChatState.isUnlocked) {
			return [];
		}
		return sortedAllChats.filter(chat => chat.is_hidden);
	})());

	// Group hidden chats for display
	let rustGroupedHiddenChats = $state.raw<Record<string, ChatType[]>>({});
	$effect(() => {
		const chats = hiddenChats;
		const input = buildGroupInput(chats);
		let stale = false;
		void import('../../services/rustCore/chatState/rustChatList')
			.then((rust) => rust.rustGroupChats(chats, input))
			.then((groups) => { if (!stale) rustGroupedHiddenChats = groups; })
			.catch((error) => console.error('[Chats] Rust chat-list grouping failed', error));
		return () => { stale = true; };
	});
	let groupedHiddenChats = $derived(rustGroupedHiddenChats);
	let orderedGroupedHiddenChats = $derived((() => {
		const groups = groupedHiddenChats;
		const orderedEntries: [string, ChatType[]][] = [];
		
		// 1. First, add standard time groups in the defined order (Today, Yesterday, etc.)
		const timeGroups = ['today', 'yesterday', 'previous_7_days', 'previous_30_days'];
		for (const groupKey of timeGroups) {
			if (groups[groupKey] && groups[groupKey].length > 0) {
				orderedEntries.push([groupKey, groups[groupKey]]);
			}
		}
		
		// 2. Then, add any remaining time groups (e.g., month groups) in their order
		// CRITICAL: Include 'shared_by_others' in static groups - these are chats shared with user by others
		const staticGroups = ['shared_by_others', 'intro', 'examples', 'tips_and_tricks'];
		for (const [groupKey, groupItems] of Object.entries(groups)) {
			if (!timeGroups.includes(groupKey) && !staticGroups.includes(groupKey) && groupItems.length > 0) {
				orderedEntries.push([groupKey, groupItems]);
			}
		}

		// 3. Finally, add the static sections in the specified order
		// shared_by_others comes first (before intro/examples/legal) since these are chats from real users
		for (const groupKey of staticGroups) {
			if (groups[groupKey] && groups[groupKey].length > 0) {
				orderedEntries.push([groupKey, groups[groupKey]]);
			}
		}
		
		return orderedEntries;
	})());

	// Static group keys — chats in these groups (intro, examples, legal, shared_by_others) are always shown,
	// regardless of the phased loading tier. Only user chats (time-based groups) are subject to the display limit.
	// STATIC_GROUP_KEYS are excluded from time-based grouping and from the phased-load limit.
	// 'incognito' is listed first so it renders at the top of the sidebar (above user time-groups).
	// 'shared_by_others' comes before intro/examples/legal since those are real user-shared chats.
	const STATIC_GROUP_KEYS = ['incognito', 'shared_by_others', 'intro', 'examples', 'tips_and_tricks'];

	// Initial display limit: matches Phase 1a (10 recent + 1 last-opened).
	// Only user chats count toward this limit — static chats (intro, examples, legal) are always shown.
	const INITIAL_USER_CHAT_LIMIT = 11;
	// Each "Show more" click adds this many chats to the visible limit
	const SHOW_MORE_INCREMENT = 20;

	// Progressive display limit for user chats. Starts at 11, increases by 20 per click.
	// Static chats (intro, examples, legal) are always shown regardless of this limit.
	let visibleUserChatLimit = $state(INITIAL_USER_CHAT_LIMIT);

	// Filter to the selected folder before pagination; running entries are global.
	let userChatsAtLocation = $derived(sortedAllChatsFiltered.filter(chat =>
		!$processingChatIds.has(chat.chat_id) && (!chat.group_key || !STATIC_GROUP_KEYS.includes(chat.group_key)) &&
		(locationChatIds ? locationChatIds.has(chat.chat_id) : !organizedChatIds.has(chat.chat_id))));
	let chatsForDisplay = $derived.by(() => {
		const visible = userChatsAtLocation.slice(0, visibleUserChatLimit);
		const selected = userChatsAtLocation.find(chat => chat.chat_id === (selectedChatId ?? lastActiveChatIdForDisplay));
		if (selected && !visible.some(chat => chat.chat_id === selected.chat_id)) {
			if (visible.length >= visibleUserChatLimit) visible[visible.length - 1] = selected;
			else visible.push(selected);
		}
		const staticChats = projectLocation ? [] : sortedAllChatsFiltered.filter(chat =>
			!runningRootIds.has(chat.chat_id) && chat.group_key && STATIC_GROUP_KEYS.includes(chat.group_key));
		return [...visible, ...staticChats];
	});
	let showMoreButtonVisible = $derived.by(() => userChatsAtLocation.length > visibleUserChatLimit ||
		(!projectLocation && (hasMoreOnServer || accountChatCount > serverPaginationOffset ||
			(!localHistoryExhausted && cachedRecentWindowFull && scopedServerCount === undefined) || loadTier === 'loading_server')));
	let remainingChatsCount = $derived(Math.max(0, userChatsAtLocation.length - visibleUserChatLimit));
	let scopedServerCount = $derived($activeTeamId
		? totalServerChatCount
		: ($userProfile.total_chat_count ?? totalServerChatCount));
	let accountChatCount = $derived(!projectLocation && !$activeTeamId && $authStore.isAuthenticated
		? (scopedServerCount ?? 0)
		: 0);
	$effect(() => {
		if (!$authStore.isAuthenticated || !locationChatIds) return;
		const available = new Set(allChatsFromDB.map(chat => chat.chat_id));
		const now = Date.now();
		const missing = [...locationChatIds].filter(id => !available.has(id) && now - (requestedFolderChats.get(id) ?? 0) > 5000);
		for (const id of missing) requestedFolderChats.set(id, now);
		for (let start = 0; start < missing.length; start += 50) {
			const batch = missing.slice(start, start + 50);
			const teamId = $activeTeamId;
			const readVersion = chatListCache.getContextVersion();
			void (async () => {
				const cachedChats = await Promise.all(batch.map(id => chatDB.getChat(id)));
				if (readVersion !== chatListCache.getContextVersion() || teamId !== $activeTeamId) return;
				const missingIds = batch.filter((id, index) => {
					const chat = cachedChats[index];
					if (!chat || (chat.team_id ?? null) !== teamId) return true;
					upsertLocalChatList(chat);
					return false;
				});
				if (missingIds.length) await chatSyncService.hydrateSidebarChats(missingIds);
			})().catch(error => {
				for (const id of batch) requestedFolderChats.delete(id);
				console.warn('[Chats] Could not load folder chats:', error);
			});
		}
	});

	let remainingExampleChatsCount = $derived((() => {
		const hiddenIds = getHiddenPublicChatIds();
		const totalExampleChats = getRecentExampleChats(Number.MAX_SAFE_INTEGER)
			.filter(chat => !hiddenIds.includes(chat.chat_id))
			.length;
		return Math.max(0, totalExampleChats - visibleExampleChatLimit);
	})());

	let showMoreExampleChatsVisible = $derived(remainingExampleChatsCount > 0);

	// Group the chats intended for display using Svelte 5 runes
	// The `$_` (translation function) is passed to `getLocalizedGroupTitle` when it's called in the template
	let rustGroupedChatsForDisplay = $state.raw<Record<string, ChatType[]>>({});
	$effect(() => {
		const chats = chatsForDisplay;
		const input = buildGroupInput(chats);
		let stale = false;
		void import('../../services/rustCore/chatState/rustChatList')
			.then((rust) => rust.rustGroupChats(chats, input))
			.then((groups) => { if (!stale) rustGroupedChatsForDisplay = groups; })
			.catch((error) => console.error('[Chats] Rust chat-list grouping failed', error));
		return () => { stale = true; };
	});
	let groupedChatsForDisplay = $derived(rustGroupedChatsForDisplay);
	
	// Get ordered group entries for display
	// Split grouped chats into user groups (time-based) and static groups (intro, examples, legal).
	// This allows the "Show more" button to be rendered between user chats and static sections,
	// so users don't have to scroll past intro/example/legal chats to find it.
	// NOTE: STATIC_GROUP_KEYS is declared earlier (before chatsForDisplay) since it's also used for phased loading.
	
	let orderedUserChatGroups = $derived((() => {
		const groups = groupedChatsForDisplay;
		const orderedEntries: [string, ChatType[]][] = [];
		
		// 1. First, add standard time groups in the defined order (Today, Yesterday, etc.)
		const timeGroups = ['today', 'yesterday', 'previous_7_days', 'previous_30_days'];
		for (const groupKey of timeGroups) {
			if (groups[groupKey] && groups[groupKey].length > 0) {
				orderedEntries.push([groupKey, groups[groupKey]]);
			}
		}
		
		// 2. Then, add any remaining time groups (e.g., month groups) in their order
		for (const [groupKey, groupItems] of Object.entries(groups)) {
			if (!timeGroups.includes(groupKey) && !STATIC_GROUP_KEYS.includes(groupKey) && groupItems.length > 0) {
				orderedEntries.push([groupKey, groupItems]);
			}
		}
		
		return orderedEntries;
	})());
	
	let orderedStaticChatGroups = $derived((() => {
		const groups = groupedChatsForDisplay;
		const orderedEntries: [string, ChatType[]][] = [];
		
		// Add static sections in the specified order
		// shared_by_others comes first (before intro/examples/legal) since these are chats from real users
		for (const groupKey of STATIC_GROUP_KEYS) {
			if (groups[groupKey] && groups[groupKey].length > 0) {
				orderedEntries.push([groupKey, groups[groupKey]]);
			}
		}
		
		return orderedEntries;
	})());
	


	// Flattened list of ALL sorted chats, used for keyboard navigation, ChatHeader arrow nav,
	// and selection logic.
	//
	// Problem: sortChats() orders entirely by timestamp, which mixes real user chats with
	// intro/examples/legal chats wherever their timestamps happen to land. This means a
	// example chat chat (server timestamp) or a legal chat (order 3-5 from 7-days-ago)
	// can interleave with — or appear before — user chats and intro chats.
	//
	let flattenedNavigableChats = $derived.by(() => {
		const staticGroups = orderedStaticChatGroups;
		return uniqueChatsById([
			...runningGroupsForSidebar.map(group => group.chat),
			...staticGroups.filter(([key]) => key === 'incognito').flatMap(([, chats]) => chats),
			...orderedUserChatGroups.flatMap(([, chats]) => chats),
			...staticGroups.filter(([key]) => key !== 'incognito').flatMap(([, chats]) => chats),
		]);
	});

	// Keep chatNavigationStore in sync so ChatHeader can show/hide the prev/next arrows
	// without threading props through ActiveChat and ChatHistory.
	// Also write the full chat list + active ID to the store so navigation works
	// even when this component is unmounted (sidebar closed).
	$effect(() => {
		const idx = selectedChatId
			? flattenedNavigableChats.findIndex(c => c.chat_id === selectedChatId)
			: -1;
		chatNavigationStore.set({
			hasPrev: idx > 0,
			hasNext: idx >= 0 && idx < flattenedNavigableChats.length - 1,
		});
		// Persist the chat list and active ID in the module-level store so
		// ChatHeader arrows can navigate even when this sidebar is closed.
		setChatNavigationList(flattenedNavigableChats, selectedChatId);
	});
	
	// --- Event Handlers & Lifecycle ---

	let languageChangeHandler: () => void; // For UI text updates on language change
	let unsubscribeDraftState: (() => void) | null = null; // To unsubscribe from draftState store
	let unsubscribeAuth: (() => void) | null = null; // To unsubscribe from authStore
	let handleGlobalChatSelectedEvent: (event: Event) => void; // Handler for global chat selection
	let handleGlobalChatDeselectedEvent: (event: Event) => void; // Handler for global chat deselection
	let handleLogoutEvent: () => void; // Handler for logout event to clear user chats
	let handleContextMenuEnterSelectMode: (event: Event) => void; // Handler for entering select mode from context menu
	let handleContextMenuUnselect: (event: Event) => void; // Handler for unselecting chat from context menu
	let handleContextMenuSelect: (event: Event) => void; // Handler for selecting chat from context menu
	let handleContextMenuBulkAction: (event: Event) => void; // Handler for bulk actions from context menu
	let handleIncognitoChatsDeleted: () => void; // Handler for incognito chats deletion event
	let handleIncognitoChatsUpdated: () => Promise<void>; // Handler for incognito chats updated event
	let handleAnonymousChatsUpdated: () => Promise<void>;
	let handleShowHiddenChatUnlock: (event: Event) => void; // Handler for show hidden chat unlock modal
	let handleShowOverscrollUnlockForHide: (event: Event) => void; // Handler for show overscroll unlock for hiding chat
	let handleHiddenChatsAutoLocked: () => void; // Handler for hidden chats auto-locked event
	let handleChatHidden: (event: Event) => void; // Handler for chat hidden event
	let handleChatUnhidden: (event: Event) => void; // Handler for chat unhidden event
	let handleOpenSearchEvent: () => void; // Handler for global 'openSearch' window event (Cmd+F)
	// NOTE: navigateChatPrevious/navigateChatNext window event listeners were removed.
	// Navigation is now handled directly by chatNavigationStore.navigatePrev()/navigateNext()
	// which works even when this sidebar component is unmounted.

	// --- chatSyncService Event Handlers ---

	/**
	 * Handles the 'syncComplete' event from chatSyncService.
	 * Updates server sort order, refreshes the chat list, and stops the loading indicator.
	 * Expands the display limit to show all chats.
	 */
	const handleSyncComplete = async (event: CustomEvent<{ serverChatOrder: string[] }>) => { // Added async
	 console.debug('[Chats] Sync complete event received.');
	 currentServerSortOrder = event.detail.serverChatOrder;
	 chatListCache.markDirty();
	 await updateChatListFromDB(true);
	 
	 // Note: syncing is now derived from phasedSyncState.initialSyncCompleted
	 // The phasedSyncState.markSyncCompleted() call happens in handlePhasedSyncCompleteEvent
	 syncComplete = true;
	 
	 // Hide the message after 1 second
	 setTimeout(() => {
	 	syncComplete = false;
	 }, 1000);
	 
	 // Sync complete — no auto-expansion needed. User stays at current tier.
		 // They can click "Show more" to see remaining chats.
		 console.debug('[Chats] Sync complete, loadTier remains:', loadTier);
	};

	/**
	 * Handles 'chatUpdated' events from chatSyncService.
	 * Refreshes the chat list from DB and re-dispatches selection if the updated chat was selected.
	 */
	const handleChatUpdatedEvent = async (event: CustomEvent<{ chat_id: string; newMessage?: Message; type?: string; chat?: ChatType; messagesUpdated?: boolean }>) => {
		const detail = event.detail;
		console.debug(`[Chats] Chat updated event received for chat_id: ${detail.chat_id}, type: ${detail.type}`);
		
		// Invalidate decrypted metadata cache only when metadata may have changed.
		// Invalidating on every message update causes visible flicker (e.g., reverting briefly to "Sending...").
		const shouldInvalidateMetadata =
			detail.type === 'title_updated' ||
			detail.type === 'post_processing_metadata' ||
			detail.messagesUpdated === true;
		if (shouldInvalidateMetadata) {
			chatMetadataCache.invalidateChat(detail.chat_id, 'metadata-chat-updated');
		} else if (detail.type === 'draft' || detail.type === 'draft_deleted') {
			// A draft change leaves a settled chat's messages and header as they are: refresh
			// only the draft preview, so its window stays ready for an instant reopen (each
			// open clears the composer draft, which used to drop that window). A chat without
			// a settled window (e.g. a draft-only chat just created on another device) keeps
			// the full invalidation, which re-reads it into an already open view.
			if (hasRecentChatWindow(detail.chat_id)) {
				chatMetadataCache.invalidateDraftProjection(detail.chat_id);
			} else {
				chatMetadataCache.invalidateChat(detail.chat_id, 'metadata-chat-updated');
			}
		}
		
		// Invalidate last message cache if a new message was added
		if (detail.newMessage || detail.type === 'message_added') {
			chatListCache.invalidateLastMessage(detail.chat_id);
			invalidateChatSearchIndex(detail.chat_id);
		}
		
	// If a draft was deleted and we have the updated chat object, patch directly
	if (detail.type === 'draft_deleted' && detail.chat) {
		const updatedChat = detail.chat;
		const chatIndex = allChatsFromDB.findIndex(c => c.chat_id === updatedChat.chat_id);
		if (chatIndex !== -1) {
			allChatsFromDB[chatIndex] = updatedChat;
			allChatsFromDB = [...allChatsFromDB];
		}
		chatListCache.upsertChat(updatedChat);
		// Update local state from cache
		const cached = chatListCache.getCache(false);
		if (cached) {
			allChatsFromDB = cached;
		}
	} else if (detail.chat) {
		// If we have the updated chat payload, patch cache and list without full reload.
		// Always patch the component-local list first. chatListCache may not be ready
		// during cold-boot or sidebar remount, but the event payload is already the
		// freshest chat shell written by the sync handler.
		upsertLocalChatList(detail.chat);
		// Use microtask coalescing: upsert into cache (cheap, synchronous) but defer the
		// allChatsFromDB reassignment to the next microtask so that N burst events in the
		// same JS task only trigger one Svelte reactive update instead of N re-renders.
		chatListCache.upsertChat(detail.chat);
		if (!_chatUpdatedFlushPending) {
			_chatUpdatedFlushPending = true;
			Promise.resolve().then(() => {
				_chatUpdatedFlushPending = false;
				const cached = chatListCache.getCache(false);
				if (cached) allChatsFromDB = cached;
			});
		}
	} else {
		// Fallback: mark cache dirty and refresh from DB
		chatListCache.markDirty();
		await updateChatListFromDB();
	}
	
	// NOTE: We intentionally do NOT dispatch 'chatSelected' here for the currently selected chat.
	// ActiveChat.svelte already listens directly to 'chatUpdated' events from chatSyncService
	// and handles updates to the current chat internally. Dispatching 'chatSelected' here would
	// cause page.svelte to call loadChat(), which reloads messages from IndexedDB and wipes out
	// any streaming state. This is especially problematic during AI message streaming where
	// chunks are being rendered in real-time - a loadChat() call would reset the display.
	// 
	// The chatSelected event should ONLY be dispatched when:
	// 1. User clicks on a chat (user-initiated selection in handleChatClick)
	// 2. A new chat is created and needs to be selected (handled separately)
	// NOT when the current chat is simply updated with new messages/metadata.
};

	const handleChatDeletedEvent = async (event: CustomEvent<{ chat_id: string }>) => {
		console.debug(`[Chats] Chat deleted event received for chat_id: ${event.detail.chat_id}`);
		const chatWasSelected = selectedChatId === event.detail.chat_id;
		// chatDeleted also covers draft-only shells that can later be promoted
		// under the same ID. Only a server chat_deleted tombstone is permanent.
		chatListCache.removeChat(event.detail.chat_id);
		_chatUpsertsDuringDbRead.delete(event.detail.chat_id);
		const cached = chatListCache.getCache(false);
		if (cached) {
			allChatsFromDB = chatListCache.filterDeletedChats(cached);
		} else {
			allChatsFromDB = allChatsFromDB.filter(c => c.chat_id !== event.detail.chat_id);
			chatListCache.markDirty();
			await updateChatListFromDB();
		}
		if (chatWasSelected) {
			selectedChatId = null; // Deselect if the deleted chat was active
			
			// Clear the persistent store when the active chat is deleted
			activeChatStore.clearActiveChat();
			
			dispatch('chatDeselected');
		}
		if (lastActiveChatIdForDisplay === event.detail.chat_id) {
			setLastActiveChatIdForDisplay(null);
		}
	};
	
	/**
		* Handles 'phase_1_last_chat_ready' events from the new phased sync system.
		* This means Phase 1 is complete and the last opened chat is ready.
		* Per sync.md: Phase 1 handler saves data to IndexedDB BEFORE dispatching this event,
		* so the chat should be available immediately.
		* 
		* NEW BEHAVIOR: Instead of auto-selecting the Phase 1 chat, we store it in the
		* resume state. The UI shows "Resume last chat?" above new chat suggestions,
		* and the user can click to resume or start fresh.
		*/
	const handlePhase1LastChatReadyEvent = async (event: CustomEvent<{chat_id: string | null}>) => {
		console.info(`[Chats] Phase 1 complete - Last chat ready: ${event.detail.chat_id}.`);
		const targetChatId = event.detail.chat_id;
		if (!targetChatId) {
			console.info('[Chats] Phase 1 resume UI skipped because no last chat was provided');
			await updateChatListFromDB();
			syncInspirationLoginFallback();
			return;
		}

		// DEFENSE-IN-DEPTH: If a chat is already active in the store, skip the entire
		// Phase 1 resume-card population. The user is viewing a chat (loaded via URL hash,
		// deep link, or user click) and sync must not interfere.
		const currentStoreChat = activeChatStore.get();
		if (currentStoreChat) {
			console.info(`[Chats] Skipping Phase 1 resume UI — activeChatStore already set to "${currentStoreChat}"`);
			await updateChatListFromDB();
			return;
		}
		
		// CRITICAL: Check if we should show the resume UI for this chat
		// Don't show if user is already in a different chat (e.g., a new chat they just created)
		if (!phasedSyncState.shouldAutoSelectPhase1Chat(targetChatId)) {
			console.info(`[Chats] Skipping Phase 1 resume UI - user is in a different chat`);
			// Still update the list to show the synced chat in the sidebar
			await updateChatListFromDB();
			return;
		}
		
		// NEW: Instead of auto-selecting, store the chat in resume state for the "Resume last chat?" UI
		// Get the chat from IndexedDB (Phase 1 handler already saved it)
		try {
			const chat = await chatDB.getChat(targetChatId);
			if (chat) {
				// Decrypt title, category, and icon for the resume card display
				let decryptedTitle: string | null = null;
				let decryptedCategory: string | null = null;
				let decryptedIcon: string | null = null;

				try {
					const { decryptWithChatKey, decryptChatKeyWithMasterKey } = await import('../../services/cryptoService');
					// First decrypt the chat key if we have it encrypted
					let chatKey = await chatKeyManager.getKey(targetChatId);
					if (!chatKey && chat.encrypted_chat_key) {
						chatKey = await decryptChatKeyWithMasterKey(chat.encrypted_chat_key);
						if (chatKey) {
							chatDB.setChatKey(targetChatId, chatKey);
						}
					}
					if (chatKey) {
						// Decrypt title
						if (chat.encrypted_title) {
							try {
								decryptedTitle = await decryptWithChatKey(chat.encrypted_title, chatKey);
							} catch { /* Title decryption failed – fall through to default */ }
						}
						// Decrypt category
						if (chat.encrypted_category) {
							try {
								decryptedCategory = await decryptWithChatKey(chat.encrypted_category, chatKey);
							} catch { /* Category decryption failed – will use fallback */ }
						}
						// Decrypt icon
						if (chat.encrypted_icon) {
							try {
								decryptedIcon = await decryptWithChatKey(chat.encrypted_icon, chatKey);
							} catch { /* Icon decryption failed – will use fallback */ }
						}
					}
			} catch (decryptError) {
				console.warn(`[Chats] Failed to decrypt Phase 1 chat fields: chat_id=${targetChatId}`, decryptError);
			}

				// Skip draft chats (no title and no messages) — only show resume card for real chats
				const hasTitle = !!(chat.title || decryptedTitle);
				if (!hasTitle) {
					const lastMessage = await chatDB.getLastMessageForChat(chat.chat_id);
					if (!lastMessage) {
						console.info(`[Chats] Skipping Phase 1 draft chat (no title, no messages): ${targetChatId}`);
						// Still update the chat list, but don't show resume card
						chatListCache.markDirty();
						await updateChatListFromDB(true);
						return;
					}
				}

				// CRITICAL: Only store resume data when we have a real title.
				// If decryption failed (chat key not yet cached at Phase 1 time), skip storing
				// a fallback 'Untitled Chat' in the resume state — ActiveChat's own
				// loadResumeChatFromDB() will populate the resume card correctly once the key
				// is available (Phase 2+). Storing wrong data here would overwrite the correct
				// data that ActiveChat already loaded, or set a wrong initial value before it loads.
				const displayTitle = chat.title || decryptedTitle;
				const displayCategory = chat.category || decryptedCategory || null;
				const displayIcon = chat.icon || decryptedIcon || null;

				if (!displayTitle) {
					console.info(`[Chats] Phase 1: skipping resume state update — title not yet decryptable (key not cached), ActiveChat will handle it`);
				} else {
					// Store in resume state for the UI (ActiveChat subscribes to this store)
					phasedSyncState.setResumeChatData(chat, displayTitle, displayCategory, displayIcon);
					console.info(`[Chats] Phase 1 chat stored in resume state: "${displayTitle}" (${targetChatId}), category: ${displayCategory}, icon: ${displayIcon}`);
				}
			} else {
				console.warn(`[Chats] Phase 1 chat ${targetChatId} not found in IndexedDB after sync`);
			}
		} catch (error) {
			console.error('[Chats] Error loading Phase 1 chat for resume state:', error);
		}
		
		// Update the chat list to show the synced chat in the sidebar
		chatListCache.markDirty();
		await updateChatListFromDB(true);

		// Trigger the inspiration fallback right after Phase 1 completes.
		// If Phase 1 already populated the store this is a no-op (the function exits
		// immediately when inspirations.length > 0). If Phase 1 failed to set the
		// store (decryption error, empty payload, etc.) we kick off the API fallback
		// now instead of waiting until phasedSyncComplete (Phase 3), which avoids
		// the user seeing the banner empty for the entire Phase 2 + Phase 3 window.
		syncInspirationLoginFallback();
	};

	/**
		* Handles 'phase_2_last_20_chats_ready' events from Phase 2 of the new phased sync system.
		* This means the last 20 updated chats are ready for quick access.
		*/
	const handlePhase2Last20ChatsReadyEvent = async (event: CustomEvent<{chat_count: number; total_chat_count?: number}>) => {
		console.debug(`[Chats] Phase 2 complete - chats ready: ${event.detail.chat_count} chats, total on server: ${event.detail.total_chat_count || 'unknown'}.`);

		// Set total chat count early so "Show more (N)" button shows the correct remaining
		// count immediately — don't wait for Phase 3 which can take several seconds.
		if (event.detail.total_chat_count !== undefined) {
			totalServerChatCount = event.detail.total_chat_count;
			hasMoreOnServer = event.detail.total_chat_count > serverPaginationOffset;
			console.info(`[Chats] Phase 2: totalServerChatCount=${totalServerChatCount}, hasMoreOnServer=${hasMoreOnServer}`);
		}

		// Phase 2 may store chats before the initial sidebar cache is ready, making
		// incremental cache upserts a no-op. Force an IDB read so draft-only chats
		// created from another client are visible immediately after sync.
		chatListCache.markDirty();
		await updateChatListFromDB(true);

		// Search warm-up moved to on-first-focus (Step 13 of sync perf overhaul)
	};

	/**
		* Handles 'phase_3_last_100_chats_ready' events from Phase 3 of the new phased sync system.
		* This means the last 100 chats are ready and full sync is complete.
		*/
	const handlePhase3Last100ChatsReadyEvent = async (event: CustomEvent<{chat_count: number; total_chat_count?: number}>) => {
		console.info(`[Chats] Phase 3 complete - Last 100 chats ready: ${event.detail.chat_count} chats, total on server: ${event.detail.total_chat_count || 'unknown'}.`);

		// Refresh the bounded snapshot so writes that raced the earlier phases are visible.
		chatListCache.markDirty();
		await updateChatListFromDB(true);
		
		// Phase 3 complete — stay on current tier (user clicks "Show more" to expand).
		// Only track server-side pagination metadata.
		if (event.detail.total_chat_count !== undefined) {
			totalServerChatCount = event.detail.total_chat_count;
			hasMoreOnServer = event.detail.total_chat_count > serverPaginationOffset;
			console.info(`[Chats] Phase 3: total_chat_count=${totalServerChatCount}, hasMoreOnServer=${hasMoreOnServer}`);
		}
		
		console.info(`[Chats] Phase 3 complete - loadTier=${loadTier}, allChatsFromDB has ${allChatsFromDB.length} chats`);
		
		// Show "Sync complete" message (syncing is derived from phasedSyncState)
		syncComplete = true;
		
		// Hide the message after 1 second
		setTimeout(() => {
			syncComplete = false;
		}, 1000);

		// Search warm-up moved to on-first-focus (Step 13 of sync perf overhaul)
	};

	/**
		* Handles 'phasedSyncComplete' events from the new phased sync system.
		* This indicates the entire 3-phase sync process is complete.
		*/
	const handlePhasedSyncCompleteEvent = async (event: CustomEvent<{ phase: string; timestamp: number }>) => {
		console.info(`[Chats] Phased sync complete:`, event.detail);

		try {
			// Update chat list FIRST, before showing sync complete
			// This ensures the syncing indicator stays visible until chats are actually displayed
			// PERF: Use non-forced read since Phase 2/3 handlers already upserted into cache
			await updateChatListFromDB(false);
		} catch (error) {
			console.error(`[Chats] Error updating chat list after sync complete:`, error);
		}

		// Sync complete — stay on current tier. User clicks "Show more" to expand.
		console.info(`[Chats] Phased sync complete - loadTier=${loadTier}, allChatsFromDB has ${allChatsFromDB.length} chats`);

		// Mark sync as completed (this hides the syncing indicator).
		// The service layer already called markSyncCompleted() before dispatching
		// this event, so this is a no-op safety net — markSyncCompleted is idempotent.
		phasedSyncState.markSyncCompleted();

		// Show "Sync complete" message briefly
		syncComplete = true;

		// Hide the message after 1 second
		setTimeout(() => {
			syncComplete = false;
		}, 1000);

		// ── Login-sync: restore inspirations from Directus when IndexedDB is empty ──
		// This handles the "re-login on a new device / cleared browser" scenario.
		// If IndexedDB already has inspirations, loadDefaultInspirations() loaded them
		// before this event. We only call the API if the store is still empty after sync.
		syncInspirationLoginFallback();
	};

	/**
	 * Attempt to load persisted inspirations from the API after phased sync completes.
	 *
	 * Called when the daily inspiration Svelte store is still empty after sync.
	 * This handles the "re-login on a fresh device / cleared browser data" scenario
	 * where IndexedDB has no inspirations but the user's Directus account has saved ones.
	 *
	 * WAIT STRATEGY — adaptive based on phase1Empty flag:
	 *
	 *   phase1Empty = true  (Phase 1 sync reported NO inspirations stored in Directus):
	 *     → Wait only 1 second. We still need a small window for the WS pending-delivery
	 *       path (Path C: asyncio.sleep(3) on the server), but since Phase 1 itself
	 *       completes around the 3 s mark, only truly brand-new WS deliveries
	 *       can arrive after this point. 1 s is sufficient headroom.
	 *
	 *   phase1Empty = false (Phase 1 delivered inspirations OR sync hasn't finished yet):
	 *     → Wait 3.5 seconds. This is the legacy guard for the WS pending-delivery
	 *       path when Phase 1 was populated, and also covers the case where Phase 1
	 *       completes very quickly and the 3 s WS timer hasn't expired yet.
	 *       (Previously 5 s — reduced to 3.5 s since the WS timer is exactly 3 s.)
	 *
	 * Non-fatal: errors are logged but do not affect chat sync or UI stability.
	 */
	async function syncInspirationLoginFallback(): Promise<void> {
		try {
			const { dailyInspirationStore: inspirationStore } = await import('../../stores/dailyInspirationStore');
			const { get: svGet } = await import('svelte/store');

			const initialState = svGet(inspirationStore);
			if (initialState.inspirations.length > 0 && initialState.isPersonalized) {
				// Already populated with personalized data (Phase 1 sync or WS delivery) — nothing to do
				console.debug('[Chats] syncInspirationLoginFallback: personalized inspirations already in store — skipping');
				return;
			}

			// Adaptive wait: use a short wait when Phase 1 confirmed Directus has nothing,
			// otherwise give the pending WS delivery (Path C) a bit more time to arrive.
			const waitMs = initialState.phase1Empty ? 1000 : 3500;
			console.debug(
				`[Chats] syncInspirationLoginFallback: waiting ${waitMs}ms (phase1Empty=${initialState.phase1Empty}) ` +
				'before API fallback'
			);
			await new Promise<void>((resolve) => setTimeout(resolve, waitMs));

			// Re-check: WS may have delivered inspirations during the wait
			const afterWaitState = svGet(inspirationStore);
			if (afterWaitState.isPersonalized) {
				console.debug('[Chats] Personalized inspirations arrived during wait — skipping API fallback');
				return;
			}

			console.info(
				`[Chats] Inspiration store empty after sync + ${waitMs}ms wait — checking API for saved inspirations`
			);

			const { loadInspirationsFromAPI } = await import('../../services/dailyInspirationDB');
			const inspirations = await loadInspirationsFromAPI();

			if (inspirations.length > 0) {
				// Re-check in case WS delivered them while we were loading from API.
				// API data is personalized (user-specific, includes is_opened / opened_chat_id).
				const nowState = svGet(inspirationStore);
				if (!nowState.isPersonalized) {
					inspirationStore.setInspirations(inspirations, { personalized: true });
					console.info(`[Chats] Loaded ${inspirations.length} inspiration(s) from API after login sync`);
				} else {
					console.debug('[Chats] WS delivered inspirations while loading from API — keeping WS data');
				}
			} else {
				console.info('[Chats] API returned 0 inspirations — banner will remain hidden or show server defaults');
			}
		} catch (error) {
			// Non-fatal: banner will show server defaults or remain hidden
			console.error('[Chats] syncInspirationLoginFallback failed:', error);
		}
	}

	/** Reveal already loaded recent rows, then request one authoritative archive page per click. */
	const handleShowMoreClick = async () => {
		if (visibleUserChatLimit < userChatsAtLocation.length) {
			visibleUserChatLimit += SHOW_MORE_INCREMENT;
			return;
		}
		if (loadingMoreChats || projectLocation) return;

		const teamId = $activeTeamId;
		const readVersion = chatListCache.getContextVersion();
		const isCurrent = () => teamId === $activeTeamId && readVersion === chatListCache.getContextVersion();
		loadingMoreChats = true;
		try {
			const online = webSocketService.isConnected();
			if (!online && !localHistoryExhausted) {
				const cached = await chatDB.getAllChats(undefined, {
					teamId, rootsOnly: true, offset: localPaginationOffset, limit: SHOW_MORE_INCREMENT
				});
				if (!isCurrent()) return;
				localPaginationOffset += cached.length;
				localHistoryExhausted = cached.length < SHOW_MORE_INCREMENT;
				const existingIds = new Set(allChats.map(chat => chat.chat_id));
				const olderChats = chatListCache.filterDeletedChats(cached).filter(chat => !existingIds.has(chat.chat_id));
				if (olderChats.length) {
					olderChatsOnDemand = [...olderChatsOnDemand, ...olderChats];
					visibleUserChatLimit += SHOW_MORE_INCREMENT;
					return;
				}
			}

			if (!online || !(hasMoreOnServer || accountChatCount > serverPaginationOffset ||
				(scopedServerCount === undefined && cachedRecentWindowFull))) return;
			loadTier = 'loading_server';
			const requestedOffset = serverPaginationOffset;
			await chatSyncService.sendLoadMoreChats(requestedOffset, SHOW_MORE_INCREMENT);
			setTimeout(() => {
				if (isCurrent() && serverPaginationOffset === requestedOffset && loadTier === 'loading_server') {
					console.warn('[Chats] Loading the next page timed out.');
					loadingMoreChats = false;
					loadTier = 'all_local';
				}
			}, 10000);
		} catch {
			console.error('[Chats] Failed to load the next chat page.');
			if (isCurrent()) loadTier = 'all_local';
		} finally {
			if (isCurrent() && loadTier !== 'loading_server') loadingMoreChats = false;
		}
	};

	function handleShowMoreExampleChatsClick() {
		visibleExampleChatLimit += DEFAULT_EXAMPLE_CHAT_LIMIT;
	}

	/**
	 * Handles 'load_more_chats_ready' events from chatSyncService.
	 * These are older chats fetched from the server on demand — stored in memory only (NOT IndexedDB).
	 */
	const handleLoadMoreChatsReadyEvent = (event: CustomEvent<{
		chats: ChatType[];
		has_more: boolean;
		total_count: number;
		offset: number;
		team_id: string | null;
		error?: string;
	}>) => {
		const { chats, has_more, total_count, offset, team_id, error } = event.detail;
		if (team_id !== $activeTeamId || !loadingMoreChats || offset !== serverPaginationOffset) return;
		if (error) {
			loadingMoreChats = false;
			loadTier = 'all_local';
			return;
		}
		console.info(`[Chats] Received ${chats.length} older chats from server (offset=${offset}, has_more=${has_more}, total=${total_count}).`);

		if (chats.length > 0) {
			// Deduplicate against existing chats before appending
			const existingIds = new Set(allChats.map(c => c.chat_id));
			const newChats = chats.filter(c => !existingIds.has(c.chat_id));

			if (newChats.length > 0) {
				olderChatsOnDemand = [...olderChatsOnDemand, ...newChats];
				console.debug(`[Chats] Added ${newChats.length} new older chats (${chats.length - newChats.length} duplicates filtered).`);
			}
		}

		// Update pagination state
		totalServerChatCount = total_count;
		// Advance offset — guard against stuck pagination when server returns 0 chats
		serverPaginationOffset = offset + Math.max(chats.length, SHOW_MORE_INCREMENT);
		loadingMoreChats = false;
		loadTier = 'all_local'; // Reset from 'loading_server' back to 'all_local'

		// Check how many user chats are now locally available (IDB + in-memory).
		// sortedAllChatsFiltered already includes chats added to olderChatsOnDemand above.
		const totalLocalUserChats = sortedAllChatsFiltered.filter(
			c => !c.group_key || !STATIC_GROUP_KEYS.includes(c.group_key)
		).length;

		// Local history may already cover the entire server list.
		if (totalLocalUserChats >= total_count) {
			hasMoreOnServer = false;
		} else {
			hasMoreOnServer = has_more;
		}

		// Increase visible limit by one page to reveal the newly loaded chats
		visibleUserChatLimit += SHOW_MORE_INCREMENT;
	};


	/**
		* Handles 'cachePrimed' event. Indicates server-side cache is generally ready.
		* This means the 3-phase sync is complete.
		*/
	const handleCachePrimedEvent = async () => {
		console.debug("[Chats] Cache primed event received.");
		
		// Update chat list first to ensure UI is current before hiding syncing indicator
		chatListCache.markDirty();
		await updateChatListFromDB(true);
		
		// NOW mark sync as complete (this hides the syncing indicator)
		phasedSyncState.markSyncCompleted();
		syncComplete = true;
		
		// Hide the message after 1 second
		setTimeout(() => {
			syncComplete = false;
		}, 1000);
	};

	/**
		* Handles 'syncStatusResponse' event. Indicates server-side cache status.
		* If cache is already primed, stop syncing.
		*/
	const handleSyncStatusResponse = async (event: CustomEvent<{cache_primed: boolean, chat_count: number, timestamp: number}>) => {
		console.debug("[Chats] Sync status response received:", event.detail);
		if (event.detail.cache_primed) {
			// Update chat list first to ensure UI is current before hiding syncing indicator
			chatListCache.markDirty();
			await updateChatListFromDB(true);
			
			// NOW mark sync as complete (this hides the syncing indicator)
			phasedSyncState.markSyncCompleted();
			syncComplete = true;
			
			// Hide the message after 1 second
			setTimeout(() => {
				syncComplete = false;
			}, 1000);
		}
	};

	// --- Local Draft Event Handlers ---

	/**
	 * Handles local draft updates for immediate UI refresh
	 * This ensures the chat list updates immediately when drafts are saved locally,
	 * without waiting for server round-trip
	 */
	const handleLocalChatListChanged = async (event: Event) => {
		const customEvent = event as CustomEvent<{ chat_id?: string; chat?: ChatType; draftDeleted?: boolean; sharedChatAdded?: boolean; autoOpen?: boolean }>;
		console.debug('[Chats] Local chat list changed event received:', customEvent.detail);
		
		// Invalidate caches for the specific chat if provided, to ensure fresh preview data
		// CRITICAL: Invalidate BOTH metadata cache AND last message cache
		// The last message cache may contain stale status (e.g., 'processing' instead of 'synced')
		// which causes isWaitingForTitle to remain true and show "Sending..." incorrectly
		if (customEvent.detail?.chat_id) {
			chatMetadataCache.invalidateChat(customEvent.detail.chat_id, 'metadata-local-list');
			chatListCache.invalidateLastMessage(customEvent.detail.chat_id);
		}
		
		// CRITICAL: For non-authenticated users, trigger reactivity by updating sessionStorageDraftUpdateTrigger
		// This ensures sessionStorage-only chats appear in the list and demo chat drafts update
		// For authenticated users, update from database as usual
		if (!$authStore.isAuthenticated) {
			// CRITICAL: If a shared chat was added, we need to reload from IndexedDB
			// Shared chats are stored in IndexedDB (not sessionStorage), so incrementing
			// sessionStorageDraftUpdateTrigger alone is not sufficient
			if (customEvent.detail?.sharedChatAdded) {
				const sharedChatId = customEvent.detail.chat_id;
				console.debug('[Chats] Shared chat added - reloading chat list from IndexedDB:', sharedChatId);
				
				// Queue the shared chat for selection after the list updates
				// This ensures the chat is highlighted in the sidebar
				if (sharedChatId) {
					_chatIdToSelectAfterUpdate = sharedChatId;
				}
				
				chatListCache.markDirty();
				await updateChatListFromDB(true);
				return;
			}
			
			// Increment trigger to force reactivity in $derived allChats
			// This will cause allChats to recalculate and include sessionStorage chats
			sessionStorageDraftUpdateTrigger++;
			console.debug('[Chats] Triggered reactivity update for sessionStorage drafts, trigger:', sessionStorageDraftUpdateTrigger);
		} else {
			// For authenticated users, prefer an incremental update to avoid a full DB read on every draft save.
			// This also fixes "new draft chat not shown" when the chat list is served from cache.
			const chatId = customEvent.detail?.chat_id;
			if (chatId) {
				try {
					const updatedChat = customEvent.detail?.chat ?? await chatDB.getChat(chatId);
					if (updatedChat) {
						upsertLocalChatList(updatedChat);
						// Keep global cache in sync so subsequent refreshes don't "miss" the new chat
						chatListCache.upsertChat(updatedChat);
						console.debug('[Chats] Updated chat list incrementally from local draft change:', { chatId });
						// Auto-open the chat if requested (e.g., onboarding chat after signup).
						// Sets _chatIdToSelectAfterUpdate so it fires after the derived list re-renders.
						if (customEvent.detail?.autoOpen) {
							_chatIdToSelectAfterUpdate = chatId;
						}
						return;
					}
				} catch (error) {
					console.error('[Chats] Error fetching updated chat after local draft change:', error);
				}
			}

			// Fallback: full refresh (force to bypass global cache)
			chatListCache.markDirty();
			await updateChatListFromDB(true);
		}
	};

	// --- Svelte Lifecycle Functions ---

	// Load incognito chats when incognito mode is enabled
	// Avoid using subscriptions or $effect to prevent infinite loops
	let incognitoChatsLoading = $state(false);
	
	// Function to load incognito chats
	async function loadIncognitoChats() {
		if (incognitoChatsLoading) return;
		
		const isIncognitoEnabled = incognitoMode.get();
		incognitoChatsLoading = true;
		
		try {
			if (isIncognitoEnabled) {
				await incognitoChatService.init();
				const chats = await incognitoChatService.getAllChats();
				incognitoChats = chats;
				incognitoChatsTrigger++; // Trigger reactivity
				console.debug('[Chats] Loaded incognito chats:', chats.length);
			} else {
				// Clear incognito chats when mode is disabled
				incognitoChats = [];
				incognitoChatsTrigger++;
			}
		} catch (error) {
			console.error('[Chats] Error loading incognito chats:', error);
			incognitoChats = [];
		} finally {
			incognitoChatsLoading = false;
		}
	}

	let anonymousChatsLoading = $state(false);
	let anonymousChatsRefreshPending = false;

	async function loadAnonymousChats() {
		if (anonymousChatsLoading) {
			anonymousChatsRefreshPending = true;
			return;
		}
		anonymousChatsLoading = true;
		try {
			do {
				anonymousChatsRefreshPending = false;
				try {
					if (!$authStore.isAuthenticated) {
						await anonymousChatStorage.init();
						anonymousChats = await anonymousChatStorage.getAllChats();
					} else {
						anonymousChats = [];
					}
					anonymousChatsTrigger++;
					console.debug('[Chats] Loaded anonymous chats:', anonymousChats.length);
				} catch (error) {
					console.error('[Chats] Error loading anonymous chats:', error);
					anonymousChats = [];
					anonymousChatsTrigger++;
				}
			} while (anonymousChatsRefreshPending);
		} finally {
			anonymousChatsLoading = false;
		}
	}

	onMount(async () => {
		// NOTE: Server status (isSelfHosted) is now managed by serverStatusStore
		// and initialized once at app load in +layout.svelte to prevent UI flashing
		
		// CRITICAL: Check auth state FIRST before loading chats
		// If user is not authenticated, clear any stale chat data immediately
		if (!$authStore.isAuthenticated) {
			console.debug('[Chats] User not authenticated on mount - clearing user chats');
			allChatsFromDB = []; // Clear user chats immediately
			selectedChatId = null;
			setLastActiveChatIdForDisplay(null);
			_chatIdToSelectAfterUpdate = null;
			currentServerSortOrder = [];
			// Note: syncing is now derived from authStore and phasedSyncState
			// For non-authenticated users, syncing will be false automatically
			syncComplete = false;

			// CRITICAL: Don't clear URL hash if one exists - deep links need to be processed first
			// Only clear the store state for non-chat hashes, let +page.svelte handle the hash
			const hasHash = typeof window !== 'undefined' && window.location.hash &&
				(window.location.hash.startsWith('#chat-id=') || window.location.hash.startsWith('#chat-id=') ||
				 window.location.hash.startsWith('#settings') || window.location.hash.startsWith('#embed') ||
				 window.location.hash.startsWith('#signup'));
			
			// Check if this is specifically a chat hash - if so, DON'T clear the store
			// The activeChatStore was already set by +page.svelte before Chats.svelte mounted
			// Clearing it here would break shared chat selection (timing issue)
			const hasChatHash = typeof window !== 'undefined' && window.location.hash &&
				window.location.hash.startsWith('#chat-id=');

			if (hasChatHash) {
				// CRITICAL: Don't clear the store for chat hashes - the active chat was already set
				// by +page.svelte's deep link processing. Clearing it here causes a timing issue
				// where the chat shows up in the list but isn't selected.
				console.debug('[Chats] Preserving activeChatStore for chat deep link:', window.location.hash);
			} else if (hasHash) {
				console.debug('[Chats] Preserving URL hash for deep link processing:', window.location.hash);
				// Only clear the store state without touching the URL hash
				activeChatStore.setWithoutHashUpdate(null);
			} else {
				// No hash present, safe to clear everything including URL
				activeChatStore.clearActiveChat();
			}
		} else {
			// EARLY IDB LOAD: Start loading chats from IndexedDB immediately (non-blocking) so
			// they appear as soon as possible, without waiting for all event listeners to be wired.
			// This fires the async IDB read in parallel with the synchronous setup below.
			// The call at the end of onMount() will hit the cache and return immediately.
			// This eliminates the "chats disappear on reload" flash caused by IDB init delay.
			initializeAndLoadDataFromDB().catch(err => {
				console.error('[Chats] Early IDB load failed (non-fatal, will retry at end of mount):', err);
			});
		}
		
		// Initialize selectedChatId from the persistent store on mount
		// This ensures the active chat remains highlighted when the panel is reopened
		const currentActiveChat = $activeChatStore;
		if (currentActiveChat) {
			selectedChatId = currentActiveChat;
			setLastActiveChatIdForDisplay(currentActiveChat);
			console.debug('[Chats] Restored active chat from store:', currentActiveChat);
		}

		// NOTE: Reactive sync of selectedChatId with activeChatStore is handled by
		// the $effect at the top level of the script (Svelte 5 requires $effect at top level)
		
		// CHANGED: For non-authenticated users, syncing is automatically false (derived state)
		// Demo chats are loaded synchronously, no sync needed
		if (!$authStore.isAuthenticated) {
			console.debug('[Chats] Non-authenticated user - syncing indicator disabled (derived state)');
			await loadAnonymousChats();

			// CRITICAL: For non-auth users, ensure the welcome demo chat is selected if no chat is active yet
			// This handles the case where the sidebar mounts before +page.svelte sets the active chat
			// FIXED: Dispatch chatSelected to ensure the chat actually loads (important for SEO and user experience)
			// CRITICAL: URL hash chat has priority - skip welcome chat if active chat is already set by deep link handler
			// Use activeChatStore instead of checking hash directly to avoid race conditions
			const _hasActiveChatSet = currentActiveChat !== null;

			// DISABLED: Auto-selection now handled by unified deep link system in +page.svelte
			// This prevents conflicts with deep link processing and ensures consistent behavior
			console.debug('[Chats] Skipping auto-selection - chat loading handled by unified deep link system');
		}
		
		// Subscribe to locale changes for date formatting (already handled by reactive currentLocale)
		// languageChangeHandler for UI text (e.g. static labels, not dynamic group titles)
		languageChangeHandler = () => {
			console.debug('[Chats] Language changed event detected.');
			// Bump the tick so visiblePublicChats re-derives with fresh translations.
			// This is the primary trigger for re-translating intro chat titles after
			// a language switch (both from Settings and from ?lang= URL param).
			_languageChangeTick++;
			// Also re-spread allChatsFromDB to refresh group headings / date labels.
			allChatsFromDB = [...allChatsFromDB];
		};
		window.addEventListener('language-changed', languageChangeHandler);

		// Example chats are static — no language-based reloading needed.
		// Intro chats use i18n keys that auto-update via the $text store reactivity.

		// Listen to local draft changes for immediate UI updates
		window.addEventListener(LOCAL_CHAT_LIST_CHANGED_EVENT, handleLocalChatListChanged);

		// Listen for logout event to clear user chats and reset state
		handleLogoutEvent = async () => {
			console.debug('[Chats] Logout event received - clearing user chats and resetting state immediately');
			
			// CRITICAL: Clear user chats from state IMMEDIATELY, but PRESERVE shared-by-others chats.
			// Shared chats use URL-embedded encryption keys (not the master key), so they remain
			// valid even when the master key is gone. Clearing them would force the user to re-open
			// the share link to see the chat again.
			allChatsFromDB = allChatsFromDB.filter(c => c.is_shared_by_others);
			// Preserve selection if the active chat is still valid for logged-out users.
			const activeChatId = selectedChatId ?? activeChatStore.get();
			const activeIsShared = activeChatId && allChatsFromDB.some(c => c.chat_id === activeChatId);
			const activeIsExample = activeChatId ? isExampleChat(activeChatId) : false;
			if (!activeIsShared && !activeIsExample) {
				selectedChatId = null;
				setLastActiveChatIdForDisplay(null);
			}
			_chatIdToSelectAfterUpdate = null;
			currentServerSortOrder = [];
			// Note: syncing is derived from authStore - will be false when not authenticated
			syncComplete = false;
			
			// Clear the persistent store — but only if the active chat isn't a shared chat
			if (!activeIsShared && !activeIsExample) {
				activeChatStore.clearActiveChat();
			}
			
			// Belt-and-suspenders: clear sessionStorage drafts here too in case this event
			// fires before authLoginLogoutActions.ts had a chance to (e.g. session expiry path)
			clearAllSessionStorageDrafts();
			// CRITICAL: Cancel any pending debounced updateChatListFromDB call to prevent
			// it from firing after logout and repopulating allChatsFromDB with stale data.
			if (updateChatListDebounceTimer) {
				clearTimeout(updateChatListDebounceTimer);
				updateChatListDebounceTimer = null;
			}
			
			// Belt-and-suspenders: clear in-memory caches here too in case authSessionActions
			// has not run yet or Chats.svelte was destroyed when logout happened.
			chatListCache.clear();
			// CRITICAL: Clear decrypted metadata cache to prevent stale entries (title: null)
			// from being served after re-login, causing "Untitled chat" in the sidebar.
			chatMetadataCache.clearAll();
			
			// Reset display state to show all demo chats
			loadTier = 'all_local';
			visibleUserChatLimit = INITIAL_USER_CHAT_LIMIT;
			olderChatsOnDemand = [];
			hasMoreOnServer = false;
			loadingMoreChats = false;
			totalServerChatCount = undefined;
			
			// Force a reactive update to ensure UI reflects the cleared state
			// This is especially important if chats were already loaded before logout
			console.debug('[Chats] User chats cleared immediately, demo chats will be shown');

			// CRITICAL: After clearing user chats, select the welcome demo chat
			// This ensures the welcome chat is highlighted in the sidebar after logout
			// Use tick() to ensure reactive updates have processed (visiblePublicChats should be updated)
			// CRITICAL: URL hash chat has priority - skip welcome chat if active chat already set
			await tick();

			// Check if active chat is already set by deep link handler (more reliable than checking hash)
			const _currentActiveChatAfterTick = $activeChatStore;

			// DISABLED: Chat selection after logout now handled by unified deep link system
			// This prevents conflicts and ensures consistent behavior across all entry points
			console.debug('[Chats] Skipping post-logout chat selection - handled by unified deep link system');
		};
		window.addEventListener('userLoggingOut', handleLogoutEvent);
		
		// CRITICAL: Listen to authStore changes to handle offline-first authentication
		// - Clear chats when auth becomes false (logout)
		// - Load chats when auth becomes true (offline-first: optimistic auth restored)
		// This handles the case where logout happens before Chats component mounts,
		// and also supports offline-first mode where optimistic auth is set after mount
		// Store the unsubscribe function so we can clean it up in onDestroy
		unsubscribeAuth = authStore.subscribe(async (authState) => {
			if (!authState.isAuthenticated && allChatsFromDB.length > 0) {
				console.debug('[Chats] Auth state changed to unauthenticated - clearing user chats immediately');
				allChatsFromDB = [];
				selectedChatId = null;
				setLastActiveChatIdForDisplay(null);
				_chatIdToSelectAfterUpdate = null;
				currentServerSortOrder = [];
				olderChatsOnDemand = [];
				activeChatStore.clearActiveChat();
				// Clear global cache on logout to prevent stale data
				chatListCache.clear();
				// Force UI update by triggering reactivity
				allChatsFromDB = [];

				// FALLBACK: Select welcome demo chat if not already selected
				// This ensures the welcome chat is highlighted even if 'userLoggingOut' event doesn't fire
				// Use tick() to ensure reactive updates have processed
				// CRITICAL: URL hash chat has priority - skip welcome chat if active chat already set
				await tick();
				const _currentActiveChatAfterAuthChange = $activeChatStore;

				// DISABLED: Chat selection after auth change now handled by unified deep link system
				// This prevents conflicts and ensures consistent behavior
				console.debug('[Chats] Skipping post-auth-change chat selection - handled by unified deep link system');
			} else if (authState.isAuthenticated && allChatsFromDB.length === 0) {
				// OFFLINE-FIRST FIX: When auth becomes true (e.g., optimistic auth restored),
				// load chats from IndexedDB if we haven't loaded them yet.
				if (!chatListCache.isUpdateInProgress()) {
					console.debug('[Chats] Auth state changed to authenticated - loading user chats from IndexedDB (offline-first mode)');
					await initializeAndLoadDataFromDB();
				} else {
					// A DB read is already in progress (e.g., the early IDB load fired at the
					// top of onMount races with this subscriber). Wait for it to finish, then
					// check if chats were actually populated. If not (e.g., the concurrent read
					// failed or hit an auth double-check that cleared the list), retry.
					console.debug('[Chats] Auth state changed to authenticated but DB read already in progress - waiting for completion');
					await chatListCache.waitForUpdate();
					if (allChatsFromDB.length === 0) {
						console.debug('[Chats] Concurrent DB read completed with empty result - retrying IDB load');
						await initializeAndLoadDataFromDB();
					} else {
						console.debug('[Chats] Concurrent DB read completed successfully with', allChatsFromDB.length, 'chats');
					}
				}
			}
		});

		// Register event listeners for chatSyncService
		chatSyncService.addEventListener('syncComplete', handleSyncComplete as EventListener);
		chatSyncService.addEventListener('chatUpdated', handleChatUpdatedEvent as EventListener);
		chatSyncService.addEventListener('chatDeleted', handleChatDeletedEvent as EventListener);
		chatSyncService.addEventListener('phase_1_last_chat_ready', handlePhase1LastChatReadyEvent as EventListener);
		chatSyncService.addEventListener('cachePrimed', handleCachePrimedEvent as EventListener);
		chatSyncService.addEventListener('syncStatusResponse', handleSyncStatusResponse as EventListener);
		
		// Register new phased sync event listeners
		chatSyncService.addEventListener('phase_2_last_20_chats_ready', handlePhase2Last20ChatsReadyEvent as EventListener);
		chatSyncService.addEventListener('phase_3_last_100_chats_ready', handlePhase3Last100ChatsReadyEvent as EventListener);
		chatSyncService.addEventListener('phasedSyncComplete', handlePhasedSyncCompleteEvent as EventListener);
		chatSyncService.addEventListener('load_more_chats_ready', handleLoadMoreChatsReadyEvent as EventListener);

		// Subscribe to draftEditorUIState to select newly created chats
		unsubscribeDraftState = draftEditorUIState.subscribe(async value => { // Use renamed store
			if (value.newlyCreatedChatIdToSelect) {
				const persistedChatId = value.newlyCreatedChatIdToSelect;
				console.debug(`[Chats] draftEditorUIState signals new chat to select: ${persistedChatId}`);
				draftEditorUIState.update(s => ({ ...s, newlyCreatedChatIdToSelect: null })); // Use renamed store; Reset trigger
				const selectedChatId = activeChatStore.get();
				const skipStaleDraft = await rustSkipDraftActivation(selectedChatId, persistedChatId);
				if (skipStaleDraft) {
					recordE2EDraftSelectionDecision({ chatId: persistedChatId, consumer: 'chat_list', result: 'skipped' });
					console.debug('[Chats] Skipping stale persisted draft activation because another chat is selected:', {
						persistedChatId,
						selectedChatId
					});
					return;
				}
				// The active composer adopts a newly persisted draft itself. The local
				// list-change event upserts its sidebar row; a full list read and a
				// second chat selection here would repeat both on the input's critical path.
				const persistedChat = await chatDB.getRawChat(persistedChatId).catch((error) => {
					console.error('[Chats] Failed to inspect persisted draft shell:', persistedChatId, error);
					return null;
				});
				if (isPersistedDraftOnlyChat(persistedChat)) return;
				_chatIdToSelectAfterUpdate = persistedChatId;
				_draftChatIdToSelectAfterUpdate = persistedChatId;
				_draftSelectionExpectedActiveId = selectedChatId;
				
				// Attempt selection after ensuring the list is updated
				await updateChatListFromDB();
			}
		});

		// Handle global selection events (e.g., from main chat view)
		handleGlobalChatSelectedEvent = (event: Event) => {
			const customEvent = event as CustomEvent<{ chat: ChatType }>;
			if (customEvent.detail?.chat?.chat_id) {
				const newChatId = customEvent.detail.chat.chat_id;
				const applyPlan = (plan: { setSelected: boolean; writeStore: boolean }) => {
					if (!plan.setSelected) return;
					console.debug(`[Chats] Global chat selected event received, updating selectedChatId to: ${newChatId}`);
					selectedChatId = newChatId;
					setLastActiveChatIdForDisplay(newChatId);

					// Update the persistent store so the selection survives component unmount/remount.
					// CRITICAL: Skip if activeChatStore is already null — that means the user
					// navigated to "new chat" mode AFTER the globalChatSelected event was dispatched
					// (async race). Writing the old chat ID back here would trigger hashchange →
					// handleChatDeepLink → loadChat, auto-reopening the previous chat.
					// This event mirrors an already committed selection. Rewriting
					// the same chat would erase its pending embed/message deep link.
					if (plan.writeStore) {
						activeChatStore.setActiveChat(newChatId);
					} else if (activeChatStore.get() === null) {
						console.debug(`[Chats] Skipping activeChatStore.setActiveChat — user is in new-chat mode (store is null)`);
					}
				};
				const facts = { selected: selectedChatId, newId: newChatId, active: activeChatStore.get() };
				void rustGlobalSelectedPlan(facts).then(applyPlan)
					.catch((error) => console.error('[Chats] Rust selection plan failed', error));
			}
		};
		window.addEventListener('globalChatSelected', handleGlobalChatSelectedEvent);

		handleGlobalChatDeselectedEvent = () => {
			selectedChatId = null;
			
			// Clear the persistent store when a chat is deselected
			activeChatStore.clearActiveChat();
			
			dispatch('chatDeselected');
		};
		window.addEventListener('globalChatDeselected', handleGlobalChatDeselectedEvent);

		// Listen to context menu events from Chat components
		handleContextMenuEnterSelectMode = () => {
			selectMode = true;
			selectedChatIds = new Set(); // Create new Set to trigger reactivity and clear selection
			console.debug('[Chats] Entered select mode from context menu');
		};
		window.addEventListener('chatContextMenuEnterSelectMode', handleContextMenuEnterSelectMode);

		handleContextMenuUnselect = (event: Event) => {
			const customEvent = event as CustomEvent<string>;
			if (customEvent.detail && selectedChatIds.has(customEvent.detail)) {
				selectedChatIds.delete(customEvent.detail);
				selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
			}
		};
		window.addEventListener('chatContextMenuUnselect', handleContextMenuUnselect);

		handleContextMenuSelect = (event: Event) => {
			const customEvent = event as CustomEvent<string>;
			if (customEvent.detail) {
				selectedChatIds.add(customEvent.detail);
				selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
			}
		};
		window.addEventListener('chatContextMenuSelect', handleContextMenuSelect);

		// Listen to bulk actions from Chat components (when in select mode)
		handleContextMenuBulkAction = (event: Event) => {
			const customEvent = event as CustomEvent<string>;
			const action = customEvent.detail;
			console.debug('[Chats] Bulk action received from context menu:', action);
			
			// Call the appropriate bulk handler (functions defined later in file)
			if (action === 'download') {
				handleBulkDownload().catch(err => console.error('[Chats] Error in bulk download:', err));
			} else if (action === 'copy') {
				handleBulkCopy().catch(err => console.error('[Chats] Error in bulk copy:', err));
			} else if (action === 'delete') {
				handleBulkDelete().catch(err => console.error('[Chats] Error in bulk delete:', err));
			}
		};
		window.addEventListener('chatContextMenuBulkAction', handleContextMenuBulkAction);

		// Listen for incognito chats deletion event (when incognito mode is disabled)
		handleIncognitoChatsDeleted = async () => {
			console.debug('[Chats] Incognito chats deleted event received');

			// IMPORTANT: Capture whether the active chat is incognito BEFORE clearing
			// the incognitoChats array, because allChats is a $derived value that
			// re-computes immediately when incognitoChats changes — after clearing,
			// the incognito chat won't appear in allChats anymore.
			const wasViewingIncognitoChat = selectedChatId
				? incognitoChats.some(c => c.chat_id === selectedChatId)
				: false;

			// Clear incognito chats from state (triggers allChats re-derivation)
			incognitoChats = [];
			incognitoChatsTrigger++;

			// If the currently selected chat was an incognito chat, deselect it
			if (wasViewingIncognitoChat) {
				console.debug('[Chats] Active chat was incognito — deselecting');
				selectedChatId = null;
				activeChatStore.clearActiveChat();
				dispatch('chatDeselected');
			}
		};
		window.addEventListener('incognitoChatsDeleted', handleIncognitoChatsDeleted);

		// Reload incognito chats whenever the service writes a new/updated chat to sessionStorage.
		// This fires from incognitoChatService.persistToSessionStorage() so the sidebar updates
		// in real time after a message is sent (without needing a page refresh).
		handleIncognitoChatsUpdated = async () => {
			await loadIncognitoChats();
		};
		window.addEventListener('incognitoChatsUpdated', handleIncognitoChatsUpdated);

		handleAnonymousChatsUpdated = async () => {
			await loadAnonymousChats();
		};
		window.addEventListener('anonymousChatsUpdated', handleAnonymousChatsUpdated);

		// Listen for show hidden chat unlock modal event
		handleShowHiddenChatUnlock = (event: Event) => {
			const customEvent = event as CustomEvent<{ chatId?: string }>;
			const chatId = customEvent.detail.chatId || null;
			chatIdToHideAfterUnlock = chatId;
			
			// Always show unlock interface (no need to check if code was set)
			// The unlock will try to decrypt and show what works
			isFirstTimeUnlock = false; // Not used anymore, but keep for backward compatibility
			showHiddenChatUnlock = true;
		};
		window.addEventListener('showHiddenChatUnlock', handleShowHiddenChatUnlock);

		// Listen for show inline unlock form for hiding a chat
		handleShowOverscrollUnlockForHide = (event: Event) => {
			const customEvent = event as CustomEvent<{ chatId: string }>;
			chatIdToHideAfterInlineUnlock = customEvent.detail.chatId;
			showInlineUnlock = true;
			// Scroll to top to show the inline unlock form
			if (activityHistoryElement) {
				activityHistoryElement.scrollTop = 0;
			}
			// Focus input after a brief delay
			setTimeout(() => {
				inlineUnlockInput?.focus();
			}, 100);
		};
		window.addEventListener('showOverscrollUnlockForHide', handleShowOverscrollUnlockForHide);

		// Listen for hidden chats auto-locked event
		handleHiddenChatsAutoLocked = () => {
			explicitlyUnlockedChats = [];
			// Refresh chat list so hidden chats re-lock and disappear from unlocked list
			chatListCache.markDirty();
			updateChatListFromDB(true);
		};
		window.addEventListener('hiddenChatsAutoLocked', handleHiddenChatsAutoLocked);

		// Listen for hidden chats manually locked event
		const handleHiddenChatsLocked = async () => {
			explicitlyUnlockedChats = [];
			// Refresh chat list so hidden chats disappear from unlocked list
			chatListCache.markDirty();
			await updateChatListFromDB(true);
		};
		window.addEventListener('hiddenChatsLocked', handleHiddenChatsLocked);

		// Listen for chat hidden event
		handleChatHidden = async (event: Event) => {
			const customEvent = event as CustomEvent<{ chat_id: string }>;
			console.debug('[Chats] Chat hidden event received:', customEvent.detail.chat_id);
			// Refresh chat list to update visibility
			chatListCache.markDirty();
			await updateChatListFromDB(true);
		};
		window.addEventListener('chatHidden', handleChatHidden);
		
		// Listen for chat unhidden event (when a hidden chat is unhidden)
		handleChatUnhidden = async (event: Event) => {
			const customEvent = event as CustomEvent<{ chat_id: string }>;
			const chatId = customEvent.detail.chat_id;
			console.debug('[Chats] Chat unhidden event received:', chatId);
			
			// Mark cache as dirty to force reload
			chatListCache.markDirty();
			
			// Also clear the specific chat from any in-memory caches to ensure fresh load
			// Find and remove the chat from allChatsFromDB if it exists (it will be reloaded)
			const chatIndex = allChatsFromDB.findIndex(c => c.chat_id === chatId);
			if (chatIndex >= 0) {
				// Remove the old chat object (it has stale is_hidden flags)
				allChatsFromDB = allChatsFromDB.filter(c => c.chat_id !== chatId);
			}
			
			// Force refresh from DB - this will reload the chat with correct flags
			await updateChatListFromDB(true);
			
			// Reset state after unhiding (no longer needed for overscroll, but kept for cleanup)
			
			// CRITICAL: Reset scroll position to top to allow user to scroll up to see hidden chats section
			// The hidden chats section is at the top of the scrollable area, so we need to ensure
			// the scroll position is reset after the chat list updates
			// Use setTimeout with multiple requestAnimationFrame calls to ensure DOM is fully updated
			// This is necessary because the chat list update might change the scroll container's content height
			setTimeout(() => {
				requestAnimationFrame(() => {
					requestAnimationFrame(() => {
						if (activityHistoryElement) {
							// Force scroll to top using multiple methods for maximum compatibility
							activityHistoryElement.scrollTop = 0;
							// Also try scrollTo for better compatibility
							activityHistoryElement.scrollTo({ top: 0, behavior: 'auto' });
							// Force a reflow to ensure scroll position is applied
							void activityHistoryElement.offsetHeight;
							
							// Double-check that scroll position is actually at 0
							// If not, try again after a brief delay
							if (activityHistoryElement.scrollTop !== 0) {
								setTimeout(() => {
									if (activityHistoryElement) {
										activityHistoryElement.scrollTop = 0;
									}
								}, 50);
							}
						}
					});
				});
			}, 150); // Delay to ensure chat list update and DOM reflow completes
		};
		window.addEventListener('chatUnhidden', handleChatUnhidden);

		// Handle global 'openSearch' event dispatched by KeyboardShortcuts (Cmd+F / Ctrl+F).
		// Ensures the Chats panel is open (on any viewport) and activates the search bar.
		handleOpenSearchEvent = () => {
			// Open the Chats panel if it is currently closed — on any screen size.
			// panelState.toggleChats() is a toggle, so we only call it when the panel is closed.
			if (!$isActivityHistoryOpen) {
				panelState.toggleChats();
			}
			// Activate the search bar (no-op if already active).
			openSearch();
		};
		window.addEventListener('openSearch', handleOpenSearchEvent);

		// NOTE: navigateChatPrevious/navigateChatNext window event listeners were removed.
		// Navigation is now handled directly by chatNavigationStore.navigatePrev()/navigateNext()
		// which works even when this sidebar component is unmounted.
		
		// Initial load of incognito chats (only if mode is enabled)
		// Don't use subscription to avoid reactive loops - just check on mount
		await loadIncognitoChats();

		// Example chats are static — no loading needed.

		// Perform initial database load - loads and displays chats from IndexedDB immediately
		await initializeAndLoadDataFromDB();
		
		// CRITICAL FIX: Phased sync is now started in +page.svelte to ensure it works on mobile
		// where the sidebar (Chats component) is closed by default and this component never mounts.
		// This component only handles UI updates (loading indicators, list updates) from sync events.
		// Note: syncing is now derived from phasedSyncState.initialSyncCompleted - no manual check needed
		// If sync already completed while the sidebar was closed, refresh the
		// recent window beyond the first 20 rows used for the initial paint.
		if ($phasedSyncState.initialSyncCompleted) {
			chatListCache.markDirty();
			await updateChatListFromDB(true);
			console.debug('[Chats] Sync was already complete on mount — refreshed recent IndexedDB rows:', allChatsFromDB.length, 'chats loaded');
		}

		// SEARCH RESTORE: If the search store has an active query when this component mounts
		// (e.g., the user had searched, clicked a chat result, the panel closed on mobile, and
		// then reopened it), the searchStore retains the query/isActive state (module-level store),
		// but searchResults is local $state(null) and resets on every mount.
		// Re-run the search here so the results are immediately visible on reopen.
		const currentSearchState = $searchStore;
		if (currentSearchState.isActive && currentSearchState.query.trim().length > 0) {
			console.debug('[Chats] Restoring search results on mount, characters:', currentSearchState.query.length);
			await handleSearchQuery(currentSearchState.query);
		}
	});

	/**
		* Initializes the local chatDB and loads the initial list of chats.
		* Called on component mount. Loads and displays chats immediately.
		* NON-BLOCKING: Does not wait for DB init if it's still in progress.
		* Handles database deletion gracefully (e.g., during logout).
		* CRITICAL: Only loads chats if user is authenticated.
		*/
	async function initializeAndLoadDataFromDB() {
		// CRITICAL: For non-authenticated users, NEVER use cached data from previous sessions
		// The chatListCache may contain stale chats from a previous authenticated session
		// if the component was destroyed (sidebar closed) when logout/session-expiry happened.
		// Always clear and skip the cache for unauthenticated users to prevent data leakage.
		if (!$authStore.isAuthenticated) {
			console.debug("[Chats] User not authenticated - clearing cache and loading shared chats only");
			chatListCache.clear(); // Defensive: ensure no stale data from previous session
			// Skip debounce on mount — no rapid sync events expected here
			await updateChatListFromDB(false, /* skipDebounce */ true);
			return;
		}

		// CRITICAL: Check global cache first to avoid unnecessary DB reads on remount.
		// Pass isComponentRemount=true so the cache returns null when the sidebar was
		// destroyed since the last full setCache(). While unmounted, event listeners
		// are inactive, so new chats (e.g. drafts created while sidebar was closed)
		// would be missing from the cache. Forcing a DB re-read ensures they appear.
		const cached = chatListCache.getCache(false, /* isComponentRemount */ true);
		if (cached) {
			console.debug("[Chats] Using cached chats on initialize, skipping DB read");
			allChatsFromDB = cached;
			return;
		}
		applyPendingCacheUpsertsToLocalList();
		
		try {
			console.debug("[Chats] Ensuring local database is initialized...");
			// chatDB.init() is idempotent - safe to call multiple times
			// If already initialized, this returns immediately
			try {
				await chatDB.init();
			} catch (initError) {
				const error = initError as Error;
				// If database is being deleted (e.g., during logout), skip database access
				if (error instanceof Error && (error.message?.includes('being deleted') || error.message?.includes('cannot be initialized'))) {
					console.debug("[Chats] Database is being deleted, skipping initialization - demo/legal chats will be shown");
					allChatsFromDB = []; // Clear user chats, keep only demo/legal chats
					return; // Exit early - demo/legal chats are already in visiblePublicChats
				}
				// Re-throw other errors
				throw initError;
			}
		// Paint the first 20 cached rows immediately. Later refreshes read the recent window.
		await updateChatListFromDB(false, /* skipDebounce */ true, /* limit */ 20);
		console.debug("[Chats] Loaded chats from IndexedDB:", allChatsFromDB.length);
		} catch (error) {
			console.error("[Chats] Error initializing/loading chats from DB:", error);
			allChatsFromDB = []; // Reset on error - demo/legal chats will still be shown
		}
	}

	onDestroy(() => {
		searchController?.abort();
		// Notify cache that sidebar was destroyed — event listeners are about to be
		// removed, so any chatUpdated / LOCAL_CHAT_LIST_CHANGED_EVENT that fires while
		// unmounted will not update the cache. The next getCache(_, isComponentRemount=true)
		// call on remount will force a fresh DB read to pick up missed changes (e.g. new
		// draft chats created while sidebar was closed).
		chatListCache.notifySidebarDestroyed();

		// Release our ownership of the chatNavigationStore list so the store resumes
		// self-healing from LOCAL_CHAT_LIST_CHANGED_EVENT and updateNavFromCache calls.
		// Without this, newly-created chats would be invisible to ChatHeader's prev/next
		// arrows on mobile (sidebar closed / unmounted) until the sidebar is reopened.
		releaseChatNavigationOwnership();

		window.removeEventListener('language-changed', languageChangeHandler);
		window.removeEventListener(LOCAL_CHAT_LIST_CHANGED_EVENT, handleLocalChatListChanged);
		window.removeEventListener('userLoggingOut', handleLogoutEvent);
		if (unsubscribeDraftState) unsubscribeDraftState();
		if (unsubscribeAuth) unsubscribeAuth();
		
		chatSyncService.removeEventListener('syncComplete', handleSyncComplete as EventListener);
		chatSyncService.removeEventListener('chatUpdated', handleChatUpdatedEvent as EventListener);
		chatSyncService.removeEventListener('chatDeleted', handleChatDeletedEvent as EventListener);
		chatSyncService.removeEventListener('phase_1_last_chat_ready', handlePhase1LastChatReadyEvent as EventListener);
		chatSyncService.removeEventListener('cachePrimed', handleCachePrimedEvent as EventListener);
		chatSyncService.removeEventListener('syncStatusResponse', handleSyncStatusResponse as EventListener);
		
		// Remove new phased sync event listeners
		chatSyncService.removeEventListener('phase_2_last_20_chats_ready', handlePhase2Last20ChatsReadyEvent as EventListener);
		chatSyncService.removeEventListener('phase_3_last_100_chats_ready', handlePhase3Last100ChatsReadyEvent as EventListener);
		chatSyncService.removeEventListener('phasedSyncComplete', handlePhasedSyncCompleteEvent as EventListener);
		chatSyncService.removeEventListener('load_more_chats_ready', handleLoadMoreChatsReadyEvent as EventListener);

		if (handleGlobalChatSelectedEvent) {
			window.removeEventListener('globalChatSelected', handleGlobalChatSelectedEvent);
		}
		if (handleGlobalChatDeselectedEvent) {
			window.removeEventListener('globalChatDeselected', handleGlobalChatDeselectedEvent);
		}

		// Remove context menu event listeners
		if (handleContextMenuEnterSelectMode) {
			window.removeEventListener('chatContextMenuEnterSelectMode', handleContextMenuEnterSelectMode);
		}
		if (handleContextMenuUnselect) {
			window.removeEventListener('chatContextMenuUnselect', handleContextMenuUnselect);
		}
		if (handleContextMenuSelect) {
			window.removeEventListener('chatContextMenuSelect', handleContextMenuSelect);
		}
		window.removeEventListener('chatContextMenuBulkAction', handleContextMenuBulkAction);
		if (handleIncognitoChatsDeleted) {
			window.removeEventListener('incognitoChatsDeleted', handleIncognitoChatsDeleted);
		}
		if (handleIncognitoChatsUpdated) {
			window.removeEventListener('incognitoChatsUpdated', handleIncognitoChatsUpdated);
		}
		if (handleAnonymousChatsUpdated) {
			window.removeEventListener('anonymousChatsUpdated', handleAnonymousChatsUpdated);
		}

		// Clean up hidden chats event listeners
        if (handleShowHiddenChatUnlock) {
			window.removeEventListener('showHiddenChatUnlock', handleShowHiddenChatUnlock);
		}
		if (handleShowOverscrollUnlockForHide) {
			window.removeEventListener('showOverscrollUnlockForHide', handleShowOverscrollUnlockForHide);
		}
		if (handleHiddenChatsAutoLocked) {
			window.removeEventListener('hiddenChatsAutoLocked', handleHiddenChatsAutoLocked);
		}
		if (handleChatHidden) {
			window.removeEventListener('chatHidden', handleChatHidden);
			if (handleChatUnhidden) {
				window.removeEventListener('chatUnhidden', handleChatUnhidden);
			}
		}
		if (handleOpenSearchEvent) {
			window.removeEventListener('openSearch', handleOpenSearchEvent);
		}
		// NOTE: navigateChatPrevious/navigateChatNext listeners no longer exist here.
		// Navigation is handled by chatNavigationStore module-level functions.
	});

	// --- User Interaction Handlers ---

	/**
	 * Navigates to the next chat in the flattened (full) list.
	 */
	async function navigateToNextChat() {
		console.debug("[Chats] Navigating to next chat."); // Message from my thought process
		if (flattenedNavigableChats.length === 0) return; // Corrected variable
		
		const currentIndex = selectedChatId ? flattenedNavigableChats.findIndex(c => c.chat_id === selectedChatId) : -1; // Corrected variable
		let nextIndex = currentIndex + 1;

		if (currentIndex === -1 && flattenedNavigableChats.length > 0) { // If no chat selected, select first // Corrected variable
			nextIndex = 0;
		} else if (nextIndex >= flattenedNavigableChats.length) { // If at end, stay at end (or loop: nextIndex = 0;) // Corrected variable
			nextIndex = flattenedNavigableChats.length - 1; // Corrected variable
		}
		// Ensure index is within bounds if list became shorter
		if (nextIndex < 0) nextIndex = 0;
		if (nextIndex >= flattenedNavigableChats.length && flattenedNavigableChats.length > 0) nextIndex = flattenedNavigableChats.length -1; // Corrected variable


		if (flattenedNavigableChats[nextIndex] && flattenedNavigableChats[nextIndex].chat_id !== selectedChatId) { // Corrected variable
			await handleChatClick(flattenedNavigableChats[nextIndex]); // Corrected variable
		}
	}

	/**
	 * Navigates to the previous chat in the flattened (full) list.
	 */
	async function navigateToPreviousChat() {
		console.debug("[Chats] Navigating to previous chat."); // Message from my thought process
		if (flattenedNavigableChats.length === 0) return; // Corrected variable

		const currentIndex = selectedChatId ? flattenedNavigableChats.findIndex(c => c.chat_id === selectedChatId) : -1; // Corrected variable
		let prevIndex = currentIndex - 1;

		if (currentIndex === -1 && flattenedNavigableChats.length > 0) { // If no chat selected, select first // Corrected variable
			prevIndex = 0;
		} else if (prevIndex < 0) { // If at start, stay at start (or loop: prevIndex = flattenedNavigableChats.length - 1;)
			prevIndex = 0;
		}
		
		if (flattenedNavigableChats[prevIndex] && flattenedNavigableChats[prevIndex].chat_id !== selectedChatId) { // Corrected variable
			await handleChatClick(flattenedNavigableChats[prevIndex]); // Corrected variable
		}
	}

	/**
	 * Handles a click on a chat item. Selects the chat and dispatches an event.
	 * Closes the panel on mobile only if user-initiated and closePanelOnMobile is true.
	 * @param chat - The chat to select
	 * @param userInitiated - Whether this was user-initiated (affects phasedSyncState)
	 * @param closePanelOnMobile - Whether to close the panel on mobile viewports (default: true)
	 */
	async function handleChatClick(
		chat: ChatType,
		userInitiated: boolean = true,
		closePanelOnMobile: boolean = true,
		preserveActiveComposer: boolean = false,
	) {
		const openedIn = userInitiated ? getActiveTeamContextSnapshot() : undefined;
		console.debug('[Chats] Chat clicked:', chat.chat_id, 'userInitiated:', userInitiated);
		selectedChatId = chat.chat_id;
		setLastActiveChatIdForDisplay(chat.chat_id);
		
		// CRITICAL: Mark that user made an explicit choice when they click on a chat
		// This ensures sync phases will NEVER override the user's choice
		if (userInitiated) {
			phasedSyncState.markUserMadeExplicitChoice();
			if (import.meta.env.VITE_OPENMATES_RUST_CORE === '1') cancelOpenedChatStartup(chat.chat_id);
		}

		// Update last selected for potential range selection (even when not in select mode)
		lastSelectedChatId = chat.chat_id;

		// Persist last_opened in the background so search/sidebar clicks load the chat immediately.
		// This still keeps tab reload state current without blocking the UI selection dispatch.
		// IndexedDB update happens for all users (authenticated and non-authenticated) for tab reload persistence
		// Server sync (via WebSocket) only happens for authenticated users (handled by sendSetActiveChatImpl)
		// SECURITY: Don't store hidden chats as last_opened - they require password after page reload
		if (!chat.is_hidden) {
			void (async () => {
				try {
					const { chatSyncService } = await import('../../services/chatSyncService');
					await chatSyncService.sendSetActiveChat(chat.chat_id, openedIn);
					console.debug('[Chats] ✅ Updated last_opened in IndexedDB for chat:', chat.chat_id);
				} catch (error) {
					console.error('[Chats] Error updating last_opened in IndexedDB:', error);
				}
			})();
		} else {
			console.debug('[Chats] Skipped storing hidden chat as last_opened:', chat.chat_id);
		}

		// Update the persistent store so the selection survives component unmount/remount
		// This happens AFTER IndexedDB is updated to ensure data consistency
		activeChatStore.setActiveChat(chat.chat_id);

		// Dispatch event to notify parent components like +page.svelte
		dispatch('chatSelected', { chat, preserveActiveComposer });

		// NOTE: A global 'globalChatSelected' event was previously dispatched here.
		// This was removed because it caused a duplicate 'set_active_chat' request,
		// as ActiveChat.svelte has its own listener for this global event.
		// The 'chatSelected' Svelte event, handled by the parent component, is the
		// correct and sufficient way to trigger the chat loading logic.

		// Only close panel on mobile if this was a user-initiated click, not a system auto-selection,
		// and the caller wants the panel to close (closePanelOnMobile defaults to true).
		if (userInitiated && closePanelOnMobile && window.innerWidth < 730) {
			// Assuming 730 is a breakpoint
			handleClose();
		}
	}

	/** Handles keyboard navigation events from KeyboardShortcuts component. */
    function _handleKeyboardNavigation(event: CustomEvent<{ type: 'nextChat' | 'previousChat' }>) { // Type from my thought process
        if (event.detail.type === 'nextChat') navigateToNextChat(); // Use event.detail.type
        else if (event.detail.type === 'previousChat') navigateToPreviousChat(); // Use event.detail.type
    }

	/** Handles next chat keyboard shortcut */
	function handleNextChatShortcut() {
		console.debug('[Chats] handleNextChatShortcut called');
		navigateToNextChat();
	}

	/** Handles previous chat keyboard shortcut */
	function handlePreviousChatShortcut() {
		console.debug('[Chats] handlePreviousChatShortcut called');
		navigateToPreviousChat();
	}

	// --- Search Handlers ---

	/**
	 * Handle search query changes from the SearchBar (debounced).
	 * Performs the search across all chats, messages, and settings.
	 * @param query - The debounced search query string
	 */
	/** Track whether search index warm-up has been triggered this session */
	let searchWarmUpTriggered = false;
	let searchController: AbortController | null = null;
	let cachedSearchHistory: Promise<ChatType[]> | null = null;

	function readCachedSearchHistory(): Promise<ChatType[]> {
		if (!$authStore.isAuthenticated) return Promise.resolve([]);
		const teamId = $activeTeamId;
		const readVersion = chatListCache.getContextVersion();
		cachedSearchHistory ??= chatDB.getAllChats(undefined, { teamId, rootsOnly: true })
			.then(chats => teamId === $activeTeamId && readVersion === chatListCache.getContextVersion()
				? chatListCache.filterDeletedChats(chats).filter(chat => !chat.is_hidden && !chat.is_hidden_candidate)
				: [])
			.catch(error => {
				cachedSearchHistory = null;
				throw error;
			});
		return cachedSearchHistory;
	}

	/**
	 * Trigger search index warm-up on first search interaction.
	 * Moved from auto-trigger after Phase 2/3 to on-demand — saves CPU for
	 * users who never search during a session.
	 */
	function triggerSearchWarmUpIfNeeded(): void {
		if (searchWarmUpTriggered) return;
		searchWarmUpTriggered = true;
		const chatIds = allChatsFromDB.map(c => c.chat_id);
		if (chatIds.length > 0) {
			warmUpSearchIndex(chatIds).then(() => {
				if (searchState.isActive && searchState.query.trim() && !searchController?.signal.aborted) {
					void handleSearchQuery(searchState.query);
				}
			}).catch(err =>
				console.error('[Chats] Search index warm-up error:', err),
			);
		}
	}

	async function handleSearchQuery(query: string): Promise<void> {
		searchController?.abort();
		const controller = new AbortController();
		searchController = controller;
		setSearchQuery(query);
		applyPendingCacheUpsertsToLocalList();
		await tick();
		if (controller.signal.aborted) return;

		if (!query || query.trim().length === 0) {
			searchResults = null;
			setSearching(false);
			// Clear in-chat text highlighting when query is empty
			searchTextHighlightStore.set(null);
			return;
		}

		triggerSearchWarmUpIfNeeded();

		// Update in-chat text highlighting with current query
		searchTextHighlightStore.set(query.trim());

		setSearching(true);
		try {
		// Include hidden chats in search if they are currently unlocked
		const unlocked = hiddenChatState.isUnlocked ? hiddenChats : [];
		// Pass auth context so settings search filters out entries the user cannot access.
		// The sidebar intentionally shows only the newest examples, but global search
		// must cover the complete public example catalog.
		// Search explicitly includes previously cached history, without admitting it
		// into the sidebar snapshot or requesting older headers from the server.
		const cachedHistory = await readCachedSearchHistory();
		if (controller.signal.aborted) return;
		const searchableChats = getSearchableChats(cachedHistory);
		const results = await performSearch(
			query,
			searchableChats,
			$text,
			unlocked,
			$authStore.isAuthenticated,
			$userProfile.is_admin,
			controller.signal,
		);
			if (!controller.signal.aborted) searchResults = results;
		} catch (error) {
			if (controller.signal.aborted) return;
			console.error('[Chats] Search error:', error);
			searchResults = null;
		} finally {
			if (!controller.signal.aborted) setSearching(false);
		}
	}

	/**
	 * Handle search close — clears query and hides search results.
	 */
	function handleSearchClose(): void {
		searchController?.abort();
		cachedSearchHistory = null;
		closeSearch();
		searchResults = null;
		// Clear in-chat text highlighting when search closes
		searchTextHighlightStore.set(null);
	}

	async function hydrateSearchChatDraftFields(chat: ChatType): Promise<ChatType> {
		if (!$authStore.isAuthenticated || isPublicChat(chat.chat_id)) return chat;
		if (chat.encrypted_draft_md || chat.encrypted_draft_preview) return chat;

		try {
			const rawChat = await chatDB.getRawChat(chat.chat_id);
			if (!rawChat?.encrypted_draft_md && !rawChat?.encrypted_draft_preview) return chat;

			return {
				...chat,
				encrypted_draft_md: rawChat.encrypted_draft_md ?? chat.encrypted_draft_md,
				encrypted_draft_preview: rawChat.encrypted_draft_preview ?? chat.encrypted_draft_preview,
				draft_v: rawChat.draft_v ?? chat.draft_v,
				ideabucket: rawChat.ideabucket ?? chat.ideabucket,
				ideabucket_processing_window_id: rawChat.ideabucket_processing_window_id ?? chat.ideabucket_processing_window_id,
			};
		} catch (error) {
			console.warn('[Chats] Failed to hydrate draft fields for search result chat:', chat.chat_id, error);
			return chat;
		}
	}

	/**
	 * Handle clicking a chat TITLE result from search.
	 * Keeps search OPEN so the user can continue browsing results.
	 * On small viewports: closes the Chats panel so the active chat is visible.
	 * Search state is preserved (not cleared) so it is still active when the panel reopens.
	 * @param chat - The matched chat
	 */
	async function handleSearchChatClick(chat: ChatType): Promise<void> {
		const chatToOpen = await hydrateSearchChatDraftFields(chat);
		// On mobile: close the panel so user can see the chat, but keep search state intact.
		// On desktop: just open the chat in place — search panel stays visible.
		const isMobile = window.innerWidth < 730;
		if (isMobile) {
			// Open the chat and close the panel, but DON'T clear search state.
			// We pass closePanelOnMobile=true so handleChatClick closes the panel.
			await handleChatClick(chatToOpen, true, true);
		} else {
			// Desktop: open chat without closing search panel
			await handleChatClick(chatToOpen, true, false);
		}
	}

	/**
	 * Handle clicking a MESSAGE SNIPPET result from search.
	 * Keeps search OPEN (so user can continue navigating results).
	 * Navigates to the chat and triggers messageHighlightStore to scroll to + blink the message.
	 * On small viewports: closes the Chats panel so the highlighted message is visible.
	 * Search state is preserved (not cleared) so it is still active when the panel reopens.
	 * @param chat - The chat containing the matched message
	 * @param messageId - The message ID to scroll to and highlight
	 * @param embedId - Optional embed ID (without "embed:" prefix) when the match is inside an embed.
	 *                  When provided, an embedfullscreen event is dispatched after scrolling so the
	 *                  embed opens and the matched text is visible inside it.
	 * @param embedType - Optional embed type (e.g., "web-website-group") for the fullscreen event.
	 *
	 * IMPORTANT: messageHighlightStore is set AFTER handleChatClick resolves.
	 * This ensures ChatHistory has already begun mounting/loading messages before
	 * the scroll-to-message effect fires. Setting it before causes a timing race where
	 * the $effect in ChatHistory fires before messages are rendered, resulting in the
	 * scroll target not being found and silently giving up.
	 */
	async function handleSearchMessageSnippetClick(chat: ChatType, messageId: string, embedId?: string, embedType?: string): Promise<void> {
		const isMobile = window.innerWidth < 730;
		if (isMobile) {
			// Mobile: open the chat and close the panel so user sees the highlighted message.
			// We pass closePanelOnMobile=true so handleChatClick closes the panel.
			// Search state is NOT cleared — it remains active when panel reopens.
			await handleChatClick(chat, true, true);
		} else {
			// Desktop: open chat without closing search or the panel
			await handleChatClick(chat, true, false);
		}

		// Set the highlight store AFTER the chat is selected so ChatHistory's $effect fires
		// when the component is already mounted and messages are loading/loaded.
		// This avoids the race where the store is set before container is available.
		messageHighlightStore.set(messageId);

		// If the matched text is inside an embed, open it in fullscreen after a short
		// delay so the message has time to render and scroll into view first.
		// ActiveChat listens on document for 'embedfullscreen' events and handles loading
		// fresh embed data from the EmbedStore, so we only need to provide the embed ID.
		if (embedId) {
			setTimeout(() => {
				dispatchEmbedFullscreen({
					embedId,
					embedType: embedType || '',
					sourceChatId: chat.chat_id,
					lookupChatId: chat.chat_id,
					followupFromSearch: true,
					attrs: {},
					embedData: null,    // ActiveChat will load fresh data from EmbedStore
					decodedContent: null,
				});
				console.debug('[Chats] Dispatched embedfullscreen for search result:', { embedId, embedType });
			}, 400); // 400 ms: enough time for the message scroll to complete before the embed opens
		}
	}

	/**
	 * Handle clicking a settings result from search.
	 * Closes search, opens the settings panel, and navigates to the matching sub-page.
	 * On small viewports: also closes the Chats panel so the settings panel is visible.
	 *
	 * IMPORTANT: navigateToSettings() only updates the breadcrumb/path store — it does NOT
	 * open the settings panel itself. panelState.openSettings() must be called explicitly
	 * to make the settings panel visible, especially on mobile viewports.
	 */
	function handleSearchSettingsClick(
		path: string,
		title: string,
		icon?: string,
		translationKey?: string,
	): void {
		handleSearchClose();
		navigateToSettings(path, title, icon, translationKey);
		// Open the settings panel (navigateToSettings only updates the navigation state,
		// it does NOT make the panel visible — openSettings() is required for that).
		panelState.openSettings();
		// On mobile: close the Chats panel so the settings panel is actually visible
		if (window.innerWidth < 730) {
			handleClose();
		}
	}

	/**
	 * Handle clicking an app catalog result from search (app, skill, focus mode, or memory).
	 * Opens the settings panel and navigates to the Apps sub-page.
	 * On small viewports: also closes the Chats panel so the settings panel is visible.
	 * @param path - The settings path (e.g., "apps/ai/skill/ask")
	 * @param title - The display title for the breadcrumb
	 *
	 * IMPORTANT: navigateToSettings() only updates the breadcrumb/path store — it does NOT
	 * open the settings panel itself. panelState.openSettings() must be called explicitly.
	 */
	function handleSearchAppCatalogClick(path: string, title: string): void {
		handleSearchClose();
		navigateToSettings(path, title);
		// Open the settings panel (navigateToSettings only updates the navigation state,
		// it does NOT make the panel visible — openSettings() is required for that).
		panelState.openSettings();
		// On mobile: close the Chats panel so the settings panel is actually visible
		if (window.innerWidth < 730) {
			handleClose();
		}
	}

 /** Closes the chats panel. */
    const handleClose = () => {
  panelState.toggleChats();
 };

 /**
  * Fetches the recent sidebar rows from IndexedDB and updates the component's state.
  * This function is the main source for populating `allChatsFromDB`.
  * It also handles re-selection logic after updates.
  *
  * @param force - If true, bypass the in-memory cache and always read from IDB.
  * @param skipDebounce - If true, call the internal function immediately without the 300ms
  *   debounce delay. Use on initial mount (cold-boot) for instant first render. The debounce
  *   is still applied for all mid-session sync events where rapid calls are expected.
  * @param limit - Number of recent chats to read. The first paint uses a smaller window.
  */
async function updateChatListFromDB(force = false, skipDebounce = false, limit = RECENT_CHAT_LIMIT) {
	// On initial cold-boot mount, skip the debounce so chats appear immediately.
	// For all other callers (sync events, chat updates) the debounce is still applied.
	if (skipDebounce) {
		await updateChatListFromDBInternal(force, limit);
		return;
	}

	// Debounce rapid calls to prevent multiple simultaneous DB reads
	if (updateChatListDebounceTimer) {
		clearTimeout(updateChatListDebounceTimer);
	}
	
	return new Promise<void>((resolve) => {
		updateChatListDebounceTimer = setTimeout(async () => {
			updateChatListDebounceTimer = null;
			await updateChatListFromDBInternal(force, limit);
			resolve();
		}, UPDATE_DEBOUNCE_MS);
	});
}

async function updateChatListFromDBInternal(force: boolean, limit: number) {
	const cacheStats = chatListCache.getStats();
	console.debug("[Chats] Updating chat list from DB...", { force, limit, cacheStats, inProgress: chatListCache.isUpdateInProgress() });

	// Prevent concurrent DB reads — but don't silently drop forced reloads.
	// Strategy:
	//   - Non-forced caller: wait for the in-progress read, then serve its result from cache.
	//   - Forced caller (force=true): wait for the in-progress read, then fall through to
	//     actually re-run the IDB read. This handles the race where phase 2 and phase 3 sync
	//     events arrive in quick succession — the phase 3 (forced) reload must not be dropped
	//     just because phase 2 was still writing to IDB.
	if (chatListCache.isUpdateInProgress()) {
		console.debug(`[Chats] DB read already in progress, waiting for completion... (will ${force ? 're-run IDB read (forced)' : 'serve from cache'})`);
		await chatListCache.waitForUpdate();
		if (!force) {
			// Non-forced: serve the result that the concurrent read produced
			const cached = chatListCache.getCache(false);
			if (cached) {
				console.debug("[Chats] Concurrent read completed — populating from cache:", cached.length, "chats");
				allChatsFromDB = cached;
				return;
			}
			console.debug("[Chats] Concurrent read completed without a usable cache — falling through to IDB read");
		}
		// Forced: fall through below to re-run the IDB read with fresh data
		console.debug("[Chats] Concurrent read completed — re-running forced IDB read");
	}

	// Serve from global cache when possible (unless forced or dirty)
	if (!force) {
		const cached = chatListCache.getCache(false);
		if (cached) {
			console.debug("[Chats] Using cached chats, skipping DB read");
			allChatsFromDB = cached;
			return;
		}
	}

	chatListCache.setUpdateInProgress(true);
	try {
		// CRITICAL: For non-authenticated users, only load shared chats (tracked in sessionStorage)
		// For authenticated users, load the recent rows in the active workspace
		if (!$authStore.isAuthenticated) {
			console.debug("[Chats] User not authenticated - loading only shared chats from IndexedDB");
			// NOTE: Community demo chats are now stored in-memory (exampleChatStore), not IndexedDB
			// They're included via visiblePublicChats derived, so we only need to load shared chats here
			
			try {
				// Check if database is being deleted (e.g., during logout)
				try {
					await chatDB.init();
				} catch (initError: unknown) {
					if (initError instanceof Error && (initError.message?.includes('being deleted') || initError.message?.includes('cannot be initialized') || initError.message?.includes('Database initialization blocked'))) {
						console.debug("[Chats] Database unavailable, skipping shared chat load");
						allChatsFromDB = [];
						return;
					}
					throw initError;
				}
				
				// Get shared chat IDs from IndexedDB (sharedChatKeyStorage)
				// Community demos are now in-memory, so we don't load them from here
				const { getStoredSharedChatIds } = await import('../../services/sharedChatKeyStorage');
				const sharedChatIds = await getStoredSharedChatIds();
				
				if (sharedChatIds.length > 0) {
					// Load shared chats from IndexedDB
					// CRITICAL: Mark these as shared by others since they came from share links
					const loadedChats: ChatType[] = [];
					
					for (const chatId of sharedChatIds) {
						try {
							const chat = await chatDB.getChat(chatId);
							if (chat) {
								// Mark as shared by others and assign to the shared_by_others group
								chat.is_shared_by_others = true;
								chat.group_key = 'shared_by_others';
								loadedChats.push(chat);
							}
						} catch (error) {
							console.warn(`[Chats] Error loading shared chat ${chatId}:`, error);
						}
					}
					
					allChatsFromDB = loadedChats;
					chatListCache.setCache(loadedChats);
					console.debug(`[Chats] Loaded ${loadedChats.length} shared chat(s) from IndexedDB (marked as shared_by_others)`);
					
					// CRITICAL: If activeChatStore points to a shared chat we just loaded,
					// ensure it is selected in the sidebar. This handles the case where the
					// share page navigated here via goto('/#chat-id={id}') — the event
					// LOCAL_CHAT_LIST_CHANGED_EVENT fired while Chats.svelte was unmounted
					// (on the share page), so the event-based selection was missed.
					const activeId = $activeChatStore;
					if (activeId && loadedChats.some(c => c.chat_id === activeId)) {
						selectedChatId = activeId;
						setLastActiveChatIdForDisplay(activeId);
						console.debug(`[Chats] Auto-selected shared chat from activeChatStore: ${activeId}`);
					}
				} else {
					allChatsFromDB = [];
					chatListCache.setCache([]);
				}
			} catch (error) {
				console.error("[Chats] Error loading shared chats from DB:", error);
				allChatsFromDB = [];
			}
			return; // Exit early - shared chats are now in allChatsFromDB, will be included in allChats derived
		}
		
		const previouslySelectedChatId = selectedChatId;
		// NOTE: chatDB.init() is intentionally NOT called here.
		// initializeAndLoadDataFromDB() (or the non-auth path above) already awaits chatDB.init()
		// before calling this function. Calling init() again is redundant — it deduplicates via
		// initializationPromise when already open, but adds an unnecessary async hop on cold boot.
		//
		// IMPORTANT: We intentionally do NOT double-check auth state here before the IDB read.
		// During a server restart/reconnect, the WebSocket disconnect can cause auth state to
		// briefly appear as "false" between async hops even though the user's session is valid.
		// A mid-function auth check that clears the IDB results was the primary cause of chats
		// disappearing during server restarts. The auth subscriber (in onMount) handles the
		// legitimate logout scenario by listening to authStore and clearing allChatsFromDB there.
		
		const teamId = $activeTeamId;
		const readVersion = chatListCache.getContextVersion();
		const dbSnapshot = await chatDB.getAllChats(undefined, { limit, teamId, rootsOnly: true });
		const presentIds = new Set(dbSnapshot.map(chat => chat.chat_id));
		const pinnedIds = new Set(getCachedPinnedChatIds(teamId));
		for (const chat of allChatsFromDB) {
			if (chat.pinned && (chat.team_id ?? null) === teamId) pinnedIds.add(chat.chat_id);
		}
		const olderPins = await Promise.all([...pinnedIds]
			.filter(chatId => !presentIds.has(chatId))
			.map(chatId => chatDB.getChat(chatId)));
		// A prior account/team context cannot commit its snapshot. Deletions in
		// this context are filtered at setCache so other chats from the read survive.
		if (readVersion !== chatListCache.getContextVersion() || teamId !== $activeTeamId) {
			console.debug('[Chats] Discarding chat-list read after context change');
			return;
		}
		const existingFolderIds = locationChatIds;
		const folderRows = existingFolderIds
			? allChatsFromDB.filter(chat => existingFolderIds.has(chat.chat_id) && (chat.team_id ?? null) === teamId)
			: [];
		const pinnedRows = olderPins.filter((chat): chat is ChatType =>
			!!chat?.pinned && (chat.team_id ?? null) === teamId && !chat.parent_id && !chat.is_sub_chat);
		const chatsFromDb = mergeDbSnapshotWithInFlightUpserts(uniqueChatsById([...dbSnapshot, ...pinnedRows, ...folderRows]));
		if (limit === RECENT_CHAT_LIMIT) cachedRecentWindowFull = dbSnapshot.length === limit;

		// CRITICAL: Post-read auth check. If auth flipped to false during the async IDB read
		// (e.g., session expiry fired while getAllChats was reading the cursor), the results
		// are stale encrypted chats that will show as "Untitled chat". Discard them.
		// NOTE: This is different from a pre-read check (which was removed to fix disappearing
		// chats during server restarts). A post-read check only discards results when auth
		// genuinely changed during the read. The offline-first $effect will re-trigger a
		// reload from IDB when syncing restarts, so worst case is a brief empty → populated.
		if (!$authStore.isAuthenticated) {
			console.debug('[Chats] Auth became false during IDB read — discarding stale results');
			allChatsFromDB = [];
			chatListCache.clear();
			return;
		}
		
		if (!chatListCache.setCacheIfUnchanged(chatsFromDb, readVersion)) return;
		allChatsFromDB = chatListCache.getCache(false) ?? chatListCache.filterDeletedChats(chatsFromDb);
		console.debug(`[Chats] Updated internal chat list. Count: ${allChatsFromDB.length}`); // Corrected variable
		
		// Debug: Log first few chat IDs if available
		if (allChatsFromDB.length > 0) {
				const chatIds = allChatsFromDB.slice(0, 3).map(c => c.chat_id).join(', ');
				console.debug(`[Chats] First chat IDs: ${chatIds}${allChatsFromDB.length > 3 ? '...' : ''}`);
		}
		
		await tick(); // Allow Svelte to process DOM updates from reactive changes

		// Attempt to re-select a chat if one was queued for selection
		if (_chatIdToSelectAfterUpdate) {
			const queuedChatId = _chatIdToSelectAfterUpdate;
			const isDraftActivation = _draftChatIdToSelectAfterUpdate === queuedChatId;
			const expectedActiveChatId = isDraftActivation ? _draftSelectionExpectedActiveId : undefined;
			_chatIdToSelectAfterUpdate = null;
			if (isDraftActivation) {
				_draftChatIdToSelectAfterUpdate = null;
				_draftSelectionExpectedActiveId = undefined;
				await waitForE2EDraftSelectionCommit(queuedChatId, 'chat_list');
				const latestSelectedChatId = activeChatStore.get();
				if (latestSelectedChatId !== expectedActiveChatId) {
					recordE2EDraftSelectionDecision({ chatId: queuedChatId, consumer: 'chat_list', result: 'skipped' });
					console.debug('[Chats] Skipping persisted draft activation because selection changed while refreshing:', {
						persistedChatId: queuedChatId,
						expectedActiveChatId,
						latestSelectedChatId
					});
					return;
				}
			}
			const chatToSelect = flattenedNavigableChats.find(c => c.chat_id === queuedChatId); // Corrected variable
			if (chatToSelect) {
				if (isDraftActivation) {
					recordE2EDraftSelectionDecision({ chatId: queuedChatId, consumer: 'chat_list', result: 'applied' });
				}
				console.debug(`[Chats] Selecting chat after list update: ${queuedChatId}`);
				await handleChatClick(chatToSelect, false, true, isDraftActivation); // System-initiated selection, don't replace the live draft composer
			} else {
				console.warn(`[Chats] Chat ID ${queuedChatId} not found for selection after list update.`);
			}
		}
		// A refresh may finish after a new selection. Folder filters and bounded
		// pages also omit valid active chats; only chatDeleted should deselect them.
		else if (previouslySelectedChatId && selectedChatId === previouslySelectedChatId
			&& activeChatStore.get() === previouslySelectedChatId) {
			const stillExists = flattenedNavigableChats.some(c => c.chat_id === previouslySelectedChatId); // Corrected variable
			if (stillExists) {
				selectedChatId = previouslySelectedChatId; // Reselect if it still exists
				setLastActiveChatIdForDisplay(previouslySelectedChatId);
			}
		}
		// Optional: Select the first chat if nothing is selected and the list is not empty
		// else if (!selectedChatId && flattenedNavigableChats.length > 0) { // Corrected variable
		// await handleChatClick(flattenedNavigableChats[0]);
		// }

	} catch (error) {
		// Extract explicit fields from DOMException/Error — plain `error` serializes as {} in console
		const err = error as DOMException | Error;
		console.error(
			`[Chats] Error updating chat list from DB: ${err?.name}: ${err?.message}` +
			(('code' in err && err.code) ? ` (code: ${(err as DOMException).code})` : '')
		);
		allChatsFromDB = []; // Reset chats on error - Corrected variable
		selectedChatId = null;
	} finally {
		chatListCache.setUpdateInProgress(false);
	}
}

	/** Handles keydown events on chat items for accessibility (Enter/Space to select). */
    function handleKeyDown(event: KeyboardEvent, chat: ChatType) {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleChatClick(chat);
        }
    }

	function formatEventListMeta(event: OpenMatesEvent): string {
		const start = new Date(event.date_start);
		const date = Number.isNaN(start.getTime())
			? ''
			: start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
		const time = Number.isNaN(start.getTime())
			? ''
			: start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		return [date, time, event.venue.city].filter(Boolean).join(' · ');
	}

	function openEventEmbed(event: OpenMatesEvent): void {
		phasedSyncState.markUserMadeExplicitChoice();
		dispatchEmbedFullscreen({
			embedId: event.embed_id,
			embedType: 'events-event',
			hasChatContext: false,
			attrs: {
				type: 'events-event',
				contentRef: `embed:${event.embed_id}`,
				status: 'finished',
			},
			embedData: {
				embed_id: event.embed_id,
				type: 'events-event',
				status: 'finished',
			},
			decodedContent: event,
		});

		if (window.innerWidth < 730) {
			handleClose();
		}
	}

	function handleEventKeyDown(keyboardEvent: KeyboardEvent, event: OpenMatesEvent): void {
		if (keyboardEvent.key === 'Enter' || keyboardEvent.key === ' ') {
			keyboardEvent.preventDefault();
			openEventEmbed(event);
		}
	}

    /**
     * Handle chat item click with keyboard modifier support
     * Supports:
     * - Shift+Click: Select range from last selected (or active chat) to clicked chat
     * - Cmd/Ctrl+Click: Toggle individual selection, enter select mode if needed
     * - Normal click: In select mode, toggle selection; otherwise open chat
     * 
     * Compatible with OS multi-select patterns:
     * - Windows/Linux: Ctrl+Click (toggle), Shift+Click (range)
     * - macOS: Cmd+Click (toggle), Shift+Click (range)
     * These are mouse events and don't interfere with keyboard shortcuts
     */
    function handleChatItemClick(chat: ChatType, event: MouseEvent) {
        const isShift = event.shiftKey;
        const isCmdOrCtrl = event.metaKey || event.ctrlKey; // metaKey for Mac, ctrlKey for Windows/Linux

        // Shift+Click: Select range from last selected (or active chat) to clicked chat
        if (isShift) {
            // Use lastSelectedChatId if available, otherwise fall back to currently active chat
            const rangeStartChatId = lastSelectedChatId || selectedChatId;
            
            if (rangeStartChatId) {
                const allChatsList = flattenedNavigableChats;
                const startIndex = allChatsList.findIndex(c => c.chat_id === rangeStartChatId);
                const currentIndex = allChatsList.findIndex(c => c.chat_id === chat.chat_id);

                if (startIndex !== -1 && currentIndex !== -1) {
                    // Enter select mode if not already in it
                    if (!selectMode) {
                        selectMode = true;
                        selectedChatIds.clear();
                    }

                    // Select all chats in the range
                    const rangeStart = Math.min(startIndex, currentIndex);
                    const rangeEnd = Math.max(startIndex, currentIndex);
                    
                    // Clear existing selection and select only the range
                    selectedChatIds.clear();
                    for (let i = rangeStart; i <= rangeEnd; i++) {
                        selectedChatIds.add(allChatsList[i].chat_id);
                    }
                    selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
                    
                    // Update last selected to the clicked chat
                    lastSelectedChatId = chat.chat_id;
                    
                    console.debug('[Chats] Shift+Click: Selected range from', startIndex, 'to', currentIndex, '(', rangeEnd - rangeStart + 1, 'chats)');
                    return;
                }
            }
        }

        // Cmd/Ctrl+Click: Toggle individual selection, enter select mode if needed
        if (isCmdOrCtrl) {
            // Enter select mode if not already in it
            if (!selectMode) {
                selectMode = true;
                // If we're starting with Cmd+Click, also select the currently active chat if any
                if (selectedChatId) {
                    selectedChatIds.add(selectedChatId);
                    lastSelectedChatId = selectedChatId;
                }
            }

            // Toggle the clicked chat
            if (selectedChatIds.has(chat.chat_id)) {
                selectedChatIds.delete(chat.chat_id);
                // Update lastSelectedChatId to another selected chat if available
                if (lastSelectedChatId === chat.chat_id) {
                    const remaining = Array.from(selectedChatIds);
                    lastSelectedChatId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
                }
            } else {
                selectedChatIds.add(chat.chat_id);
                lastSelectedChatId = chat.chat_id;
            }
            selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
            
            console.debug('[Chats] Cmd/Ctrl+Click: Toggled selection for', chat.chat_id);
            return;
        }

        // Normal click behavior
        if (selectMode) {
            // In select mode: toggle selection
            if (selectedChatIds.has(chat.chat_id)) {
                selectedChatIds.delete(chat.chat_id);
                if (lastSelectedChatId === chat.chat_id) {
                    const remaining = Array.from(selectedChatIds);
                    lastSelectedChatId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
                }
            } else {
                selectedChatIds.add(chat.chat_id);
                lastSelectedChatId = chat.chat_id;
            }
            selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
        } else {
            // Not in select mode: open chat
            handleChatClick(chat);
            // Update lastSelectedChatId for potential future range selection
            lastSelectedChatId = chat.chat_id;
        }
    }

    /**
     * Handle scroll event
     * Ensures scroll can reach 0 when hidden chats are unlocked
     */
    function handleScroll(_event: Event) {
        if (!activityHistoryElement) return;
        
        // Update scroll position
        const newScrollTop = activityHistoryElement.scrollTop;
        
        // CRITICAL: Ensure scroll can reach 0 when hidden chats are unlocked
        // Sometimes scroll position can get stuck slightly above 0, preventing access to hidden chats section
        // If user is trying to scroll to top and we're very close (within 2px), force it to 0
        if (newScrollTop > 0 && newScrollTop <= 2 && hiddenChatState.isUnlocked) {
            // User is trying to scroll to top - ensure we can reach exactly 0
            requestAnimationFrame(() => {
                if (activityHistoryElement && activityHistoryElement.scrollTop <= 2) {
                    activityHistoryElement.scrollTop = 0;
                }
            });
        }
    }
    
    /**
     * Handle wheel event
     * Ensures scroll can reach 0 when hidden chats are unlocked
     */
    function handleWheel(event: WheelEvent) {
        if (!activityHistoryElement) return;
        
        const scrollTop = activityHistoryElement.scrollTop;
        
        // CRITICAL: Also allow scrolling to top when hidden chats are already unlocked
        // This ensures users can scroll up to see the hidden chats section after unhiding
        // If user is trying to scroll up and we're near the top, ensure we can reach scrollTop = 0
        if (scrollTop <= 10 && event.deltaY < 0 && hiddenChatState.isUnlocked) {
            // Allow normal scrolling to top - don't prevent default
            // Just ensure scroll position can reach 0
            if (scrollTop > 0) {
                // Smoothly scroll to top
                activityHistoryElement.scrollTo({ top: 0, behavior: 'smooth' });
            }
        }
    }
    
    /**
     * Handle touch events for mobile overscroll detection
     */
    let touchStartY = 0;
    function handleTouchStart(event: TouchEvent) {
        touchStartY = event.touches[0].clientY;
    }
    
    function handleTouchMove(event: TouchEvent) {
        if (!activityHistoryElement) return;
        
        const scrollTop = activityHistoryElement.scrollTop;
        
        const touchY = event.touches[0].clientY;
        const deltaY = touchY - touchStartY;
        
        // CRITICAL: Also allow scrolling to top when hidden chats are already unlocked
        // This ensures users can scroll up to see the hidden chats section after unhiding
        // If user is trying to scroll up and we're near the top, ensure we can reach scrollTop = 0
        if (scrollTop <= 10 && deltaY > 0 && hiddenChatState.isUnlocked) {
            // Allow normal scrolling to top
            // Just ensure scroll position can reach 0
            if (scrollTop > 0) {
                // Smoothly scroll to top
                activityHistoryElement.scrollTo({ top: 0, behavior: 'smooth' });
            }
        }
    }
    

    /**
     * Handle inline unlock form submission
     */
    async function handleInlineUnlock(event: Event) {
        event.preventDefault();
        
        if (inlineUnlockLoading || inlineUnlockCode.length < 4 || inlineUnlockCode.length > 30) return;
        
        inlineUnlockLoading = true;
        inlineUnlockError = '';
        
        try {
            // If we're hiding a chat, encrypt it first, then unlock
            // This ensures unlock succeeds even if no existing chats are encrypted with this code
            let encryptedChatKeyForVerification: string | undefined = undefined;
            
            if (chatIdToHideAfterInlineUnlock) {
                // Import services
                const { hiddenChatService } = await import('../../services/hiddenChatService');
                const { chatDB } = await import('../../services/db');
                
                // Get the chat to hide
                const chatToHide = await chatDB.getChat(chatIdToHideAfterInlineUnlock);
                if (!chatToHide) {
                    inlineUnlockError = $text('chats.hidden_chats.unlock_error', {
                        default: 'Error: Chat not found'
                    });
                    inlineUnlockLoading = false;
                    return;
                }
                
                // Get the chat key (decrypt from encrypted_chat_key if needed)
                let chatKey = await chatKeyManager.getKey(chatIdToHideAfterInlineUnlock);
                if (!chatKey && chatToHide.encrypted_chat_key) {
                    const { decryptChatKeyWithMasterKey } = await import('../../services/cryptoService');
                    try {
                        chatKey = await decryptChatKeyWithMasterKey(chatToHide.encrypted_chat_key);
                    } catch (error) {
                        console.error(`[Chats] Error decrypting chat key for hiding: chat_id=${chatIdToHideAfterInlineUnlock} field=encrypted_chat_key`, error);
                        inlineUnlockError = $text('chats.hidden_chats.unlock_error', {
                            default: 'Error decrypting chat key'
                        });
                        inlineUnlockLoading = false;
                        return;
                    }
                }
                
                if (!chatKey) {
                    inlineUnlockError = $text('chats.hidden_chats.unlock_error', {
                        default: 'Error: Chat key not found'
                    });
                    inlineUnlockLoading = false;
                    return;
                }
                
                // Encrypt chat key with the password (this doesn't unlock, just encrypts)
                const encryptedChatKey = await hiddenChatService.encryptChatKeyWithCode(chatKey, inlineUnlockCode);
                if (!encryptedChatKey) {
                    inlineUnlockError = $text('chats.hidden_chats.unlock_error', {
                        default: 'Error encrypting chat'
                    });
                    inlineUnlockLoading = false;
                    return;
                }
                
                // Store for verification during unlock
                encryptedChatKeyForVerification = encryptedChatKey;
                
                // Update chat in database
                const updatedChat = {
                    ...chatToHide,
                    encrypted_chat_key: encryptedChatKey,
                    is_hidden: true
                };
                await chatDB.updateChat(updatedChat);
                
                // Sync to server
                const { chatSyncService } = await import('../../services/chatSyncService');
                await chatSyncService.sendUpdateEncryptedChatKey(chatIdToHideAfterInlineUnlock, encryptedChatKey);
            }
            
            // Attempt to unlock hidden chats (after encrypting chat if needed)
            // If we encrypted a chat, pass the encrypted chat key so unlock can verify it even if getAllChats() hasn't picked it up yet
            const result = await hiddenChatStore.unlock(inlineUnlockCode, encryptedChatKeyForVerification);
            
            if (result.success) {
                // Success - close the inline form and refresh chat list
                // This handles both cases: chats decrypted (decryptedCount > 0) 
                // and no chats decrypted (decryptedCount === 0, but code is valid)
                // When decryptedCount === 0, the hidden chats section will show "No hidden chats"
                showInlineUnlock = false;
                inlineUnlockCode = '';
                inlineUnlockError = '';
                chatIdToHideAfterInlineUnlock = null;
                
                // Refresh chat list to show hidden chats (or "No hidden chats" if decryptedCount === 0)
                await refreshExplicitlyUnlockedChats();
                chatListCache.markDirty();
                await updateChatListFromDB(true);
            } else {
                // Incorrect password (some chats decrypted but not all, or other error)
                inlineUnlockError = $text('chats.hidden_chats.incorrect_password', {
                    default: 'Incorrect password. Please try again.'
                });
                inlineUnlockCode = ''; // Clear password on error
                inlineUnlockInput?.focus();
            }
        } catch (error) {
            console.error('[Chats] Error unlocking hidden chats:', error);
            inlineUnlockError = $text('chats.hidden_chats.unlock_error', {
                default: 'An error occurred. Please try again.'
            });
            inlineUnlockCode = '';
        } finally {
            inlineUnlockLoading = false;
        }
    }

    /**
     * Handle unlock modal close
     */
    function handleUnlockModalClose() {
        showHiddenChatUnlock = false;
        isFirstTimeUnlock = false;
        chatIdToHideAfterUnlock = null;
    }

    /**
     * Handle unlock success
     * Note: The unlock result and chat hiding is handled in HiddenChatUnlock component,
     * this is called after successful unlock
     */
    async function refreshExplicitlyUnlockedChats(): Promise<void> {
        const teamId = $activeTeamId;
        const readVersion = chatListCache.getContextVersion();
        const cached = await chatDB.getAllChats(undefined, { teamId, rootsOnly: true });
        if (hiddenChatState.isUnlocked && teamId === $activeTeamId && readVersion === chatListCache.getContextVersion()) {
            explicitlyUnlockedChats = cached.filter(chat => chat.is_hidden);
        }
    }

    async function handleUnlockSuccess() {
        showHiddenChatUnlock = false;
        
        // Clear the chat ID to hide (it was already handled in HiddenChatUnlock component)
        chatIdToHideAfterUnlock = null;
        
        // Refresh chat list to show hidden chats
        await refreshExplicitlyUnlockedChats();
        chatListCache.markDirty();
        await updateChatListFromDB(true);
    }

    /**
     * Handle context menu actions from ChatContextMenu
     * Handles entering select mode and individual chat selection/unselection
     * Bulk actions (download/copy/delete) are handled via the 'chatContextMenuBulkAction' event
     */
    function _handleContextMenuAction(event: CustomEvent<string>) {
        const action = event.detail;
        console.debug('[Chats] Context menu action received:', action);

        if (action === 'enterSelectMode') {
            selectMode = true;
            selectedChatIds = new Set(); // Create new Set to trigger reactivity and clear selection
            lastSelectedChatId = null; // Clear last selected
            console.debug('[Chats] Entered select mode');
        } else if (action === 'unselect') {
            const chatId = event.detail;
            if (chatId && selectedChatIds.has(chatId)) {
                selectedChatIds.delete(chatId);
                selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
                // Update lastSelectedChatId if needed
                if (lastSelectedChatId === chatId) {
                    const remaining = Array.from(selectedChatIds);
                    lastSelectedChatId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
                }
            }
        } else if (action === 'selectChat') {
            const chatId = event.detail;
            if (chatId) {
                selectedChatIds.add(chatId);
                selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
                lastSelectedChatId = chatId; // Update last selected
            }
        }
    }

    /**
     * Get chat data and messages for a chat ID
     * Handles public chats (demo/legal), regular chats, and incognito chats
     */
    async function getChatDataAndMessages(chatId: string): Promise<{ chat: ChatType | null; messages: Message[] }> {
        // Check if this is a public chat (intro, example chat, or legal)
        if (isPublicChat(chatId)) {
            // Find the chat in visiblePublicChats
            const chat = visiblePublicChats.find(c => c.chat_id === chatId);
            if (chat) {
                // getDemoMessages checks INTRO_CHATS, and exampleChatStore
                const messages = getDemoMessages(chatId, INTRO_CHATS);
                return { chat, messages };
            }
            return { chat: null, messages: [] };
        }

        // Check if this is an incognito chat
        const incognitoChat = incognitoChats.find(c => c.chat_id === chatId);
        if (incognitoChat) {
            try {
                const messages = await incognitoChatService.getMessagesForChat(chatId);
                return { chat: incognitoChat, messages };
            } catch (error) {
                console.error(`[Chats] Error getting incognito chat data for ${chatId}:`, error);
                return { chat: null, messages: [] };
            }
        }

        // For regular chats, get from database
        try {
            const chat = await chatDB.getChat(chatId);
            if (!chat) {
                return { chat: null, messages: [] };
            }
            
            const messages = await chatDB.getMessagesForChat(chatId);
            return { chat, messages };
        } catch (error: unknown) {
            // If database is being deleted, return empty
            if (error instanceof Error && (error.message?.includes('being deleted') || error.message?.includes('cannot be initialized'))) {
                console.debug(`[Chats] Database unavailable for chat ${chatId}`);
                return { chat: null, messages: [] };
            }
            console.error(`[Chats] Error getting chat data for ${chatId}:`, error);
            return { chat: null, messages: [] };
        }
    }

    /**
     * Handle bulk copy - combine all selected chats into one code block
     * Creates a valid YAML structure with a 'chats' key containing a list of chat objects
     */
    async function handleBulkCopy() {
        if (selectedChatIds.size === 0) return;

        try {
            console.debug('[Chats] Starting bulk copy for', selectedChatIds.size, 'chats');
            const { convertChatToYaml } = await import('../../services/chatExportService');
            
            const chatObjects: Array<{ chat: { title: string | null; exported_at: string; message_count: number; draft: string | null; link: string }; messages: Array<{ role: string; completed_at: string; content: string; assistant_category?: string }> }> = [];
            
            // Process each selected chat
            for (const chatId of selectedChatIds) {
                const { chat, messages } = await getChatDataAndMessages(chatId);
                if (!chat) {
                    console.warn(`[Chats] Chat ${chatId} not found for bulk copy`);
                    continue;
                }

                // Convert to YAML with link (for clipboard) - this returns a string
                // We need to parse it back to an object to combine into a proper structure
                const _yamlContent = await convertChatToYaml(chat, messages, true);
                
                // Create chat object structure for the combined YAML
                const { generateChatLink } = await import('../../services/chatExportService');
                const chatData: { chat: { title: string | null; exported_at: string; message_count: number; draft: string | null; link: string }; messages: Array<{ role: string; completed_at: string; content: string; assistant_category?: string }> } = {
                    chat: {
                        title: null,
                        exported_at: new Date().toISOString(),
                        message_count: messages.length,
                        draft: null,
                        link: generateChatLink(chat.chat_id)
                    },
                    messages: []
                };
                
                // Get decrypted title
                const metadata = await chatMetadataCache.getDecryptedMetadata(chat);
                if (metadata?.title) {
                    chatData.chat.title = metadata.title;
                }
                
                // Add draft if present
                if (chat.encrypted_draft_md) {
                    try {
                        const isCleartextDraft = !chat.encrypted_draft_md.includes('encrypted:') && 
                                                 !chat.encrypted_draft_md.startsWith('v1:') &&
                                                 chat.encrypted_draft_md.length < 1000;
                        if (isCleartextDraft) {
                            chatData.chat.draft = chat.encrypted_draft_md;
                        } else {
                            const { decryptWithMasterKey } = await import('../../services/cryptoService');
                            const decryptedDraft = await decryptWithMasterKey(chat.encrypted_draft_md);
                            if (decryptedDraft) {
                                chatData.chat.draft = decryptedDraft;
                            }
                        }
                    } catch (error) {
                        console.error('[Chats] Error processing draft:', error);
                    }
                }
                
                // Add messages
                for (const message of messages) {
                    const messageData: { role: string; completed_at: string; content: string; assistant_category?: string } = {
                        role: message.role,
                        completed_at: new Date(message.created_at * 1000).toISOString(),
                        content: ''
                    };
                    
                    if (message.role === 'assistant' && message.category) {
                        messageData.assistant_category = message.category;
                    }
                    
                    if (typeof message.content === 'string') {
                        messageData.content = message.content;
                    } else if (message.content && typeof message.content === 'object') {
                        const { tipTapToCanonicalMarkdown } = await import('../../message_parsing/serializers');
                        const markdown = tipTapToCanonicalMarkdown(message.content);
                        messageData.content = markdown;
                    } else {
                        messageData.content = '';
                    }
                    
                    chatData.messages.push(messageData);
                }
                
                chatObjects.push(chatData);
            }

            if (chatObjects.length === 0) {
                notificationStore.error('No chats could be copied');
                return;
            }

            // Create proper YAML structure with chats list
            const yamlData = {
                chats: chatObjects
            };
            
            // Convert to YAML string using local converter
            const yamlString = convertObjectToYamlString(yamlData);
            const codeBlock = `\`\`\`yaml\n${yamlString}\n\`\`\``;

            // Copy via unified ClipboardService (writeText → execCommand fallback chain)
            const clipResult = await copyToClipboard(codeBlock);
            if (!clipResult.success) {
                throw new Error(clipResult.error || 'Failed to copy to clipboard');
            }

            console.debug('[Chats] Bulk copy completed:', chatObjects.length, 'chats');
            notificationStore.success(`Copied ${chatObjects.length} chat${chatObjects.length > 1 ? 's' : ''} to clipboard`);
        } catch (error) {
            console.error('[Chats] Error in bulk copy:', error);
            notificationStore.error('Failed to copy chats. Please try again.');
        }
    }

    /**
     * Convert JavaScript object to YAML string
     * Simple YAML conversion for chat export
     */
    function convertObjectToYamlString(data: Record<string, unknown>): string {
        const yamlLines: string[] = [];
        
        function convertValue(key: string, value: unknown, indent: number = 0): void {
            const spaces = '  '.repeat(indent);
            
            if (value === null || value === undefined) {
                yamlLines.push(`${spaces}${key}: null`);
            } else if (typeof value === 'string') {
                // Handle multiline strings
                if (value.includes('\n')) {
                    yamlLines.push(`${spaces}${key}: |`);
                    const lines = value.split('\n');
                    for (const line of lines) {
                        yamlLines.push(`${spaces}  ${line}`);
                    }
                } else {
                    // Escape quotes in strings
                    const escaped = value.replace(/"/g, '\\"');
                    yamlLines.push(`${spaces}${key}: "${escaped}"`);
                }
            } else if (typeof value === 'number' || typeof value === 'boolean') {
                yamlLines.push(`${spaces}${key}: ${value}`);
            } else if (Array.isArray(value)) {
                yamlLines.push(`${spaces}${key}:`);
                for (const item of value) {
                    if (typeof item === 'object') {
                        yamlLines.push(`${spaces}  -`);
                        for (const [itemKey, itemValue] of Object.entries(item)) {
                            convertValue(itemKey, itemValue, indent + 2);
                        }
                    } else {
                        yamlLines.push(`${spaces}  - ${item}`);
                    }
                }
            } else if (typeof value === 'object') {
                yamlLines.push(`${spaces}${key}:`);
                for (const [objKey, objValue] of Object.entries(value)) {
                    convertValue(objKey, objValue, indent + 1);
                }
            }
        }
        
        for (const [key, value] of Object.entries(data)) {
            convertValue(key, value);
        }
        
        return yamlLines.join('\n');
    }

    /**
     * Handle bulk download - create zip file with folders for each chat (YAML, Markdown, and code files)
     */
    async function handleBulkDownload() {
        if (selectedChatIds.size === 0) return;

        try {
            console.debug('[Chats] Starting bulk download for', selectedChatIds.size, 'chats');
            const { downloadChatsAsZip } = await import('../../services/zipExportService');

            const chats: (typeof allChats)[number][] = [];
            const messagesMap = new Map<string, Message[]>();

            // Collect all chat data
            for (const chatId of selectedChatIds) {
                const { chat, messages } = await getChatDataAndMessages(chatId);
                if (!chat) {
                    console.warn(`[Chats] Chat ${chatId} not found for bulk download`);
                    continue;
                }
                chats.push(chat);
                messagesMap.set(chatId, messages);
            }

            if (chats.length === 0) {
                notificationStore.error('No chats could be downloaded');
                return;
            }

            // Download all chats as zip
            await downloadChatsAsZip(chats, messagesMap);

            console.debug('[Chats] Bulk download completed:', chats.length, 'chats');
            notificationStore.success(`Downloaded ${chats.length} chat${chats.length > 1 ? 's' : ''} as ZIP`);
        } catch (error) {
            console.error('[Chats] Error in bulk download:', error);
            notificationStore.error('Failed to download chats. Please try again.');
        } finally {
            // Signal to Chat.svelte context menu that bulk download is complete
            window.dispatchEvent(new CustomEvent('chatBulkDownloadComplete'));
        }
    }

    /**
     * Handle bulk delete - delete all selected chats
     */
    async function handleBulkDelete() {
        if (selectedChatIds.size === 0) return;

        // Confirm deletion
        const chatCount = selectedChatIds.size;
        const confirmed = confirm(`Are you sure you want to delete ${chatCount} chat${chatCount > 1 ? 's' : ''}? This action cannot be undone.`);
        if (!confirmed) {
            return;
        }

        try {
            console.debug('[Chats] Starting bulk delete for', selectedChatIds.size, 'chats');
            
            const initialChatIdsToDelete = Array.from(selectedChatIds);
            const allIdsSet = new Set<string>();
            for (const id of initialChatIdsToDelete) {
                allIdsSet.add(id);
                const descendants = await chatDB.getChatDescendantIds(id);
                for (const descId of descendants) {
                    allIdsSet.add(descId);
                }
            }
            const chatIdsToDelete = Array.from(allIdsSet);
            let deletedCount = 0;
            const errors: string[] = [];

            // Delete each chat
            for (const chatId of chatIdsToDelete) {
                try {
                    // Check if this is an incognito chat
                    const isIncognitoChat = incognitoChats.find(c => c.chat_id === chatId);
                    if (isIncognitoChat) {
                        // Delete incognito chat from service
                        await incognitoChatService.deleteChat(chatId);
                        // Remove from local state
                        incognitoChats = incognitoChats.filter(c => c.chat_id !== chatId);
                        incognitoChatsTrigger++;
                        chatSyncService.dispatchEvent(new CustomEvent('chatDeleted', { detail: { chat_id: chatId } }));
                        deletedCount++;
                    }
                    // Check if this is a public chat (demo/legal/newsletter)
                    else if (isPublicChat(chatId)) {
                        if (!$authStore.isAuthenticated) {
                            errors.push(`${chatId}: Please sign up to customize your experience`);
                            continue;
                        }
                        
                        // Hide public chat instead of deleting
                        const currentHidden = $userProfile.hidden_demo_chats || [];
                        if (!currentHidden.includes(chatId)) {
                            const updatedHidden = [...currentHidden, chatId];
                            userProfile.update(profile => ({
                                ...profile,
                                hidden_demo_chats: updatedHidden
                            }));
                            
                            const { userDB } = await import('../../services/userDB');
                            await userDB.updateUserData({ hidden_demo_chats: updatedHidden });
                        }
                        deletedCount++;
                    } else if (!$authStore.isAuthenticated) {
                        // SessionStorage-only chat - delete draft
                        const { deleteSessionStorageDraft } = await import('../../services/drafts/sessionStorageDraftService');
                        deleteSessionStorageDraft(chatId);
                        
                        window.dispatchEvent(new CustomEvent(LOCAL_CHAT_LIST_CHANGED_EVENT, { 
                            detail: { chat_id: chatId, draftDeleted: true } 
                        }));
                        
                        chatSyncService.dispatchEvent(new CustomEvent('chatDeleted', { detail: { chat_id: chatId } }));
                        deletedCount++;
                    } else {
                        // Real chat - delete from IndexedDB and server
                        // Noted first: a page that is closed before the request went out sends it next time.
                        const { addPendingChatDeletion } = await import('../../services/pendingChatDeletions');
                        addPendingChatDeletion(chatId);
                        // Step 1: Optimistic local delete
                        await chatDB.deleteChat(chatId);
                        chatSyncService.dispatchEvent(new CustomEvent('chatDeleted', { detail: { chat_id: chatId } }));
                        // Step 2: Try server delete, queue if offline
                        try {
                            await chatSyncService.sendDeleteChat(chatId);
                        } catch (sendError) {
                            // Server delete failed (likely offline). Queue for reconnect.
                            console.warn(`[Chats] Failed to send delete to server for ${chatId}, kept for reconnect:`, sendError);
                        }
                        deletedCount++;
                    }
                } catch (error) {
                    console.error(`[Chats] Error deleting chat ${chatId}:`, error);
                    errors.push(`${chatId}: ${error instanceof Error ? error.message : 'Unknown error'}`);
                }
            }

            // Clear selection after deletion
            selectedChatIds = new Set();
            
            if (errors.length > 0) {
                notificationStore.error(`Deleted ${deletedCount} chat${deletedCount > 1 ? 's' : ''}, but ${errors.length} failed`);
            } else {
                notificationStore.success(`Deleted ${deletedCount} chat${deletedCount > 1 ? 's' : ''} successfully`);
            }

            console.debug('[Chats] Bulk delete completed:', deletedCount, 'chats deleted');
        } catch (error) {
            console.error('[Chats] Error in bulk delete:', error);
            notificationStore.error('Failed to delete chats. Please try again.');
        }
    }

</script>

<!--
  Chat List Template
  - Shows a loading indicator or "no chats" message.
  - Iterates through grouped chats (3-tier loading: initial 20, all local, then server pagination).
  - Renders each chat item using the ChatComponent.
  - Provides a "Show more" button if more chats are available (local or server).
  - Shows demo chats for both authenticated and non-authenticated users.
-->
			{#snippet chatGroupSnippet(groupKey: string, groupItems: ChatType[])}
				{#if groupItems.length > 0}
					<div class="chat-group" data-testid="chat-group" data-group-key={groupKey}>
						<!-- Pass the translation function `$_` to the utility -->
						<h2 class="group-title" data-testid="group-title">{groupKey === 'running' ? $text('chats.activity.heading') : getLocalizedGroupTitle(groupKey, $text)}</h2>
		{#each groupItems as chat (chat.chat_id)}
						{@const subChats = [...getExampleSubChats(chat.chat_id), ...allChatsFromDB.filter(c => c.parent_id === chat.chat_id)]}
						<div
							role="button"
							tabindex="0"
							class="chat-item"
							data-testid="chat-item"
							class:active={selectedChatId === chat.chat_id}
							class:incognito={chat.is_incognito}
							onclick={(event) => {
								handleChatItemClick(chat, event);
							}}
								onkeydown={(e) => {
									// Handle keyboard selection with modifiers
									const isShift = e.shiftKey;
									const isCmdOrCtrl = e.metaKey || e.ctrlKey;

									if ((selectMode || isShift || isCmdOrCtrl) && (e.key === 'Enter' || e.key === ' ')) {
										e.preventDefault();

										// Shift+Space/Enter: Select range
										if (isShift && lastSelectedChatId) {
											const allChatsList = flattenedNavigableChats;
											const lastIndex = allChatsList.findIndex(c => c.chat_id === lastSelectedChatId);
											const currentIndex = allChatsList.findIndex(c => c.chat_id === chat.chat_id);

											if (lastIndex !== -1 && currentIndex !== -1) {
												if (!selectMode) {
													selectMode = true;
													selectedChatIds.clear();
												}

												const startIndex = Math.min(lastIndex, currentIndex);
												const endIndex = Math.max(lastIndex, currentIndex);

												for (let i = startIndex; i <= endIndex; i++) {
													selectedChatIds.add(allChatsList[i].chat_id);
												}
												selectedChatIds = new Set(selectedChatIds);
												lastSelectedChatId = chat.chat_id;
												return;
											}
										}

										// Cmd/Ctrl+Space/Enter: Toggle selection
										if (isCmdOrCtrl) {
											if (!selectMode) {
												selectMode = true;
												if (selectedChatId) {
													selectedChatIds.add(selectedChatId);
													lastSelectedChatId = selectedChatId;
												}
											}

											if (selectedChatIds.has(chat.chat_id)) {
												selectedChatIds.delete(chat.chat_id);
												if (lastSelectedChatId === chat.chat_id) {
													const remaining = Array.from(selectedChatIds);
													lastSelectedChatId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
												}
											} else {
												selectedChatIds.add(chat.chat_id);
												lastSelectedChatId = chat.chat_id;
											}
											selectedChatIds = new Set(selectedChatIds);
											return;
										}

										// Normal Space/Enter in select mode: toggle selection
										if (selectMode) {
											if (selectedChatIds.has(chat.chat_id)) {
												selectedChatIds.delete(chat.chat_id);
												if (lastSelectedChatId === chat.chat_id) {
													const remaining = Array.from(selectedChatIds);
													lastSelectedChatId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
												}
											} else {
												selectedChatIds.add(chat.chat_id);
												lastSelectedChatId = chat.chat_id;
											}
											selectedChatIds = new Set(selectedChatIds);
											return;
										}
									}

									// Fallback to normal keyboard navigation
									handleKeyDown(e, chat);
								}}
								aria-current={selectedChatId === chat.chat_id ? 'page' : undefined}
								aria-label={chat.title || undefined}
							>
								<ChatComponent
									chat={chat}
									activeChatId={selectedChatId}
									selectMode={selectMode}
									selectedChatIds={selectedChatIds}
									hasSubChats={subChats.length > 0 || (chat.is_shared_by_others && !chat.parent_id)}
									subChatsExpanded={expandedSubChatParentIds.has(chat.chat_id)}
									onToggleSubChats={(chatId: string) => toggleSubChatsForParent(chatId, chat)}
									onToggleSelection={(chatId: string) => {
										if (selectedChatIds.has(chatId)) {
											selectedChatIds.delete(chatId);
											selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
										} else {
											selectedChatIds.add(chatId);
											selectedChatIds = new Set(selectedChatIds); // Trigger reactivity
										}
									}}
								/>
								{#if groupKey === 'running' && runningGroupsForSidebar.find(group => group.chat.chat_id === chat.chat_id)?.activeSubChatCount}
									{@const count = runningGroupsForSidebar.find(group => group.chat.chat_id === chat.chat_id)!.activeSubChatCount}
									<p class="running-subchat-count">{$text(count === 1 ? 'chats.activity.subchats_single' : 'chats.activity.subchats', { values: { count } })}</p>
								{/if}
							</div>
							<!-- Nested Sub-chats (Tier 1 & Tier 2) -->
							{#if expandedSubChatParentIds.has(chat.chat_id) && (subChats.length > 0 || (chat.is_shared_by_others && !chat.parent_id))}
								<div class="sub-chats-container" style="padding-left: 16px; margin-left: 12px; border-left: 1.5px solid var(--grey30); display: flex; flex-direction: column; gap: 4px; position: relative;">
									{#each subChats as subChat (subChat.chat_id)}
										<div
											role="button"
											tabindex="0"
											class="chat-item sub-chat-item"
											data-testid="sub-chat-item"
											class:active={selectedChatId === subChat.chat_id}
											onclick={(event) => {
												handleChatItemClick(subChat, event);
											}}
											onkeydown={(e) => {
												if (e.key === 'Enter' || e.key === ' ') {
													e.preventDefault();
													const syntheticEvent = new MouseEvent('click', {
														bubbles: true,
														cancelable: true
													});
													handleChatItemClick(subChat, syntheticEvent);
												}
											}}
										>
											<ChatComponent
												chat={subChat}
												activeChatId={selectedChatId}
												selectMode={selectMode}
												selectedChatIds={selectedChatIds}
											/>
										</div>
										<!-- Nested Grandchild Sub-chats (Tier 2) -->
										{@const grandChats = [...getExampleSubChats(subChat.chat_id), ...allChatsFromDB.filter(c => c.parent_id === subChat.chat_id)]}
										{#if grandChats.length > 0}
											<div class="sub-chats-container grandchild-chats-container" style="padding-left: 16px; margin-left: 12px; border-left: 1.5px solid var(--grey30); display: flex; flex-direction: column; gap: 4px; position: relative;">
												{#each grandChats as grandChat (grandChat.chat_id)}
													<div
														role="button"
														tabindex="0"
														class="chat-item sub-chat-item grandchild-chat-item"
														data-testid="grandchild-chat-item"
														class:active={selectedChatId === grandChat.chat_id}
														onclick={(event) => {
															handleChatItemClick(grandChat, event);
														}}
														onkeydown={(e) => {
															if (e.key === 'Enter' || e.key === ' ') {
																e.preventDefault();
																const syntheticEvent = new MouseEvent('click', {
																	bubbles: true,
																	cancelable: true
																});
																handleChatItemClick(grandChat, syntheticEvent);
															}
														}}
													>
														<ChatComponent
															chat={grandChat}
															activeChatId={selectedChatId}
															selectMode={selectMode}
															selectedChatIds={selectedChatIds}
														/>
													</div>
												{/each}
											</div>
										{/if}
									{/each}
									{#if chat.is_shared_by_others && !chat.parent_id}
										{#if sharedSubChatLoads[chat.chat_id]?.loading}
											<div data-testid="shared-subchats-loading" aria-live="polite">{$text('common.loading')}</div>
										{:else if sharedSubChatLoads[chat.chat_id]?.error}
											<div data-testid="shared-subchats-error" role="alert">{$text('common.detail_load_error', { values: { item: $text('common.chats') } })}</div>
										{/if}
										{#if sharedSubChatLoads[chat.chat_id]?.error || sharedSubChatLoads[chat.chat_id]?.hasMoreBefore}
											<SharedAuxiliaryLoadButton
												failed={!!sharedSubChatLoads[chat.chat_id]?.error}
												loading={!!sharedSubChatLoads[chat.chat_id]?.loading}
												onLoad={() => void loadSharedSubChats(chat)}
											/>
										{/if}
									{/if}
								</div>
							{/if}
						{/each}
					</div>
				{/if}
			{/snippet}
{#snippet searchButton()}
	<button
		class="clickable-icon icon_search top-button"
		data-testid="search-button"
		aria-label="Search"
		onclick={() => openSearch()}
		use:tooltip
	></button>
{/snippet}
{#snippet closeButton()}
	<button
		class="clickable-icon icon_close top-button right"
		data-testid="chats-close-button"
		aria-label={$text('common.close')}
		onclick={handleClose}
		use:tooltip
	></button>
{/snippet}
<div class="activity-history-wrapper" data-testid="activity-history-wrapper">
		<!-- Fixed top buttons container -->
		<div class="top-buttons-container">
			{#if searchState.isActive}
				<!-- Search bar replaces top buttons when active.
				     initialQuery restores the previous query when the panel reopens on mobile
				     after the user navigated to a chat result from search. -->
			<SearchBar
				onSearch={handleSearchQuery}
				onClose={handleSearchClose}
				onArrowDown={() => searchResultsComponent?.focusNext()}
				onArrowUp={() => searchResultsComponent?.focusPrevious()}
				onEnter={() => searchResultsComponent?.activateFocused()}
				initialQuery={searchState.query}
			/>
			{:else}
				<div class="top-buttons">
					{#if selectMode}
						<!-- Select mode controls -->
						<button
							class="select-mode-button"
							onclick={() => {
								// Select all visible chats
								const allVisibleChatIds = new Set(chatsForDisplay.map(c => c.chat_id));
								selectedChatIds = new Set(allVisibleChatIds);
								console.debug('[Chats] Selected all chats:', selectedChatIds.size);
							}}
						>
							{$text('common.select_all')}
						</button>
						<button
							class="select-mode-button"
							onclick={() => {
								selectedChatIds = new Set(); // Create new Set to trigger reactivity
								lastSelectedChatId = null; // Clear last selected to reset range selection
								console.debug('[Chats] Unselected all chats');
							}}
						>
							{$text('chats.unselect_all')}
						</button>
						<button
							class="select-mode-button cancel"
							onclick={() => {
								selectMode = false;
								selectedChatIds = new Set(); // Create new Set to trigger reactivity and clear selection
								lastSelectedChatId = null; // Clear last selected to reset range selection
								console.debug('[Chats] Exited select mode and cleared selection');
							}}
						>
							{$text('common.cancel')}
						</button>
					{:else}
						<!-- Close first (it takes the menu button's place), search at the end, on every screen size -->
						{@render closeButton()}
						{@render searchButton()}
					{/if}
				</div>
			{/if}
		</div>
		
		<!-- Scrollable content area — wrapped in a relative container so the sticky active-chat pin
		     can be absolutely positioned over the scroll area. -->
		<div class="activity-history-scroll-wrapper">
		<!-- Sticky active-chat pin — shown when the active chat scrolls out of the visible list.
		     Hidden during active search (the search results overlay replaces the chat list).
		     Overlays the scroll container at the top or bottom edge.
		     Clicking scrolls the active chat back into view. -->
		{#if activeChatOutOfViewDirection && selectedChatId && !(searchState.isActive && searchState.query.trim().length > 0)}
			<button
				class="active-chat-pin"
				class:pin-top={activeChatOutOfViewDirection === 'top'}
				class:pin-bottom={activeChatOutOfViewDirection === 'bottom'}
				onclick={() => {
					activeChatElement?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
				}}
				aria-label={$text('chats.scroll_to_active_chat', { default: 'Scroll to active chat' })}
			>
				<!-- Category circle + icon — matches Chat.svelte's rendering pattern exactly.
				     No arrow icon: the pin position (top/bottom) makes direction self-evident. -->
				{#if $runningChatIds.has(selectedChatId) || runningRootIds.has(selectedChatId)}
					<ProcessingWheel />
				{:else if activePinCategory}
					{@const pinIconName = activePinIcon || getFallbackIconForCategory(activePinCategory)}
					{@const PinIconComponent = getLucideIcon(pinIconName)}
					{@const pinGradient = getCategoryGradientColors(activePinCategory)}
					<div class="active-chat-pin-circle-wrapper">
						<div
							class="active-chat-pin-circle"
							style={pinGradient ? `background: linear-gradient(135deg, ${pinGradient.start}, ${pinGradient.end})` : 'background: #cccccc'}
						>
							<div class="active-chat-pin-icon">
								<PinIconComponent size={16} color="white" />
							</div>
						</div>
					</div>
				{:else}
					<!-- No category yet (new/legacy chat) — show grey placeholder circle -->
					{@const NoCategIcon = getLucideIcon('circle-help')}
					<div class="active-chat-pin-circle-wrapper">
						<div class="active-chat-pin-circle" style="background: #cccccc">
							<div class="active-chat-pin-icon">
								<NoCategIcon size={16} color="white" />
							</div>
						</div>
					</div>
				{/if}
				<!-- Chat title: decrypted via metadata cache, fallback to raw title -->
				<span class="active-chat-pin-label">
					{activePinTitle ?? activeChatData?.title ?? $text('chats.active_chat', { default: 'Active chat' })}
				</span>
			</button>
		{/if}

		<div
			class="activity-history"
			role="list"
			bind:this={activityHistoryElement}
			onscroll={handleScroll}
			onwheel={handleWheel}
			ontouchstart={handleTouchStart}
			ontouchmove={handleTouchMove}
		>
			<!-- Search results overlay — replaces normal chat list when search is active -->
		{#if searchState.isActive && searchState.query.trim().length > 0 && searchResults}
			<SearchResults
				bind:this={searchResultsComponent}
				results={searchResults}
				query={searchState.query}
				activeChatId={selectedChatId}
				onChatClick={handleSearchChatClick}
				onMessageSnippetClick={handleSearchMessageSnippetClick}
				onSettingsClick={handleSearchSettingsClick}
				onAppCatalogClick={handleSearchAppCatalogClick}
			/>
			{:else if searchState.isActive && searchState.query.trim().length > 0 && searchState.isSearching}
				<!-- Searching indicator while waiting for results -->
				<div class="search-loading-indicator">
					<span class="clickable-icon icon_reload syncing-icon"></span>
				</div>
			{/if}

			<!-- Normal chat list (hidden when search is active with a query) -->
			{#if !searchState.isActive || searchState.query.trim().length === 0}
				{#if runningGroupsForSidebar.length > 0}
					<div data-testid="running-chats-section">{@render chatGroupSnippet('running', runningGroupsForSidebar.map(group => group.chat))}</div>
				{/if}
			<!-- Sync status indicator - shows during sync regardless of hidden chat state -->
		{#if syncing}
			<div class="show-hidden-chats-container">
				<div class="syncing-inline-indicator" data-testid="syncing-indicator" aria-live="polite">
					<span class="clickable-icon icon_reload syncing-icon"></span>
					<span class="syncing-text">{$text('activity.syncing')}</span>
				</div>
			</div>
		{:else if !hiddenChatState.isUnlocked}
			<!-- Show hidden chats button/form (only when not syncing and hidden chats are locked) -->
			{#if !showInlineUnlock}
				<div class="show-hidden-chats-container">
					<button
						type="button"
						class="show-hidden-chats-button"
						class:fade-in={syncComplete || !syncing}
						onclick={() => {
							showInlineUnlock = true;
							// Focus input after a brief delay
							setTimeout(() => {
								inlineUnlockInput?.focus();
							}, 100);
						}}
					>
						<span class="clickable-icon icon_hidden"></span>
						<span>{$text('chats.hidden_chats.show_hidden_chats')}</span>
					</button>
				</div>
			{:else}
				<!-- Inline unlock form -->
				<div class="overscroll-unlock-container">
					<div class="overscroll-unlock-content">
						<p class="overscroll-unlock-label">
							<span class="clickable-icon icon_hidden"></span>
							<span>{$text('chats.hidden_chats.show_hidden_chats')}</span>
						</p>
						{#if $authStore.isAuthenticated}
							<!-- Authenticated users: show unlock form -->
							<p class="overscroll-unlock-info" style="font-size: 12px; color: var(--color-grey-60); margin-bottom: 8px;">
								{$text('chats.hidden_chats.password_info')}
							</p>
							<form onsubmit={handleInlineUnlock}>
								<div class="overscroll-unlock-input-wrapper">
									<input
										bind:this={inlineUnlockInput}
										type="password"
										autocomplete="off"
										class="overscroll-unlock-input"
							data-testid="vault-unlock-input"
										class:error={!!inlineUnlockError}
										bind:value={inlineUnlockCode}
										oninput={(e) => {
											const target = e.target as HTMLInputElement;
											let value = target.value;
											if (value.length > 30) {
												value = value.slice(0, 30); // Max 30 characters
											}
											inlineUnlockCode = value;
											inlineUnlockError = ''; // Clear error on input
										}}
										placeholder={$text('chats.hidden_chats.password_placeholder')}
										maxlength="30"
										disabled={inlineUnlockLoading}
									/>
									{#if inlineUnlockError}
										<div class="overscroll-unlock-error" data-testid="vault-unlock-error">{inlineUnlockError}</div>
									{/if}
								</div>
								<button
									type="submit"
									class="overscroll-unlock-button"
									data-testid="vault-unlock-button"
									disabled={inlineUnlockLoading || inlineUnlockCode.length < 4 || inlineUnlockCode.length > 30}
								>
									{#if inlineUnlockLoading}
										<span class="loading-spinner"></span>
									{:else}
										{$text('chats.hidden_chats.unlock_button')}
									{/if}
								</button>
							</form>
						{:else}
							<!-- Non-authenticated users: show placeholder message -->
							<p class="overscroll-unlock-info">
								<span>{$text('chats.hidden_chats.login_required')}</span>
							</p>
						{/if}
						<button
							type="button"
							class="clickable-icon icon_close_up overscroll-unlock-close"
							data-testid="vault-unlock-close"
							onclick={() => {
								showInlineUnlock = false;
								inlineUnlockCode = '';
								inlineUnlockError = '';
								chatIdToHideAfterInlineUnlock = null;
							}}
							aria-label={$text('common.close')}
						></button>
					</div>
				</div>
			{/if}
		{/if}
		
		{#if !allChats || allChats.length === 0}
			<div class="no-chats-indicator" data-testid="no-chats-indicator">{$text('activity.no_chats')}</div>
		{:else}
			<!-- Hidden chats section (shown when unlocked) - reusing overscroll-unlock-container styling -->
			{#if hiddenChatState.isUnlocked}
				<div class="overscroll-unlock-container" data-testid="hidden-chats-section">
					<div class="overscroll-unlock-content">
						<p class="overscroll-unlock-label">
							<span class="clickable-icon icon_hidden"></span>
							<span>{$text('chats.hidden_chats.title')}:</span>
						</p>
						{#if hiddenChats.length > 0}
							<div class="chat-groups">
								{#each orderedGroupedHiddenChats as [groupKey, groupItems] (groupKey)}
									{#if groupItems.length > 0}
										<div class="chat-group">
											<h2 class="group-title" data-testid="group-title">{getLocalizedGroupTitle(groupKey, $text)}</h2>
									{#each groupItems as chat (chat.chat_id)}
										<div
											role="button"
											tabindex="0"
											data-testid="hidden-chat-item"
											class="chat-item hidden-chat-item"
											class:active={selectedChatId === chat.chat_id}
											onclick={(event) => {
												handleChatItemClick(chat, event);
												hiddenChatStore.recordActivity();
											}}
											onkeydown={(e) => {
												if (e.key === 'Enter' || e.key === ' ') {
													e.preventDefault();
													// Create a synthetic mouse event for keyboard navigation
													const syntheticEvent = new MouseEvent('click', {
														bubbles: true,
														cancelable: true
													});
													handleChatItemClick(chat, syntheticEvent);
													hiddenChatStore.recordActivity();
												}
											}}
										>
													<ChatComponent
														{chat}
														activeChatId={selectedChatId}
														{selectMode}
														{selectedChatIds}
													/>
												</div>
											{/each}
										</div>
									{/if}
								{/each}
							</div>
						{:else}
							<!-- Show "No hidden chats" message when section is unlocked but empty -->
							<div class="no-hidden-chats-message">
								<p>{$text('chats.hidden_chats.no_hidden_chats')}</p>
							</div>
						{/if}
						<!-- Single lock button at the bottom -->
						<button
							type="button"
							class="overscroll-unlock-button"
							onclick={() => {
								hiddenChatStore.lock();
								chatListCache.markDirty();
								updateChatListFromDB(true);
							}}
						>
							<div class="clickable-icon icon_lock"></div>
							<span>{$text('chats.hidden_chats.lock')}</span>
						</button>
					</div>
				</div>
			{/if}
			
			<!-- DEBUG: Rendering {allChats.length} chats (demo + real), loadTier: {loadTier}, grouped chats: {Object.keys(groupedChatsForDisplay).length} groups -->
			
			<!-- Snippet for rendering a chat group (avoids duplicating the complex chat item template) -->

			
			<div class="chat-groups" data-testid="chat-history">
				{#if $authStore.isAuthenticated}
					<ChatProjectNavigator projects={sidebarProjects} location={projectLocation} runningIds={folderRunningIds}
						onNavigate={location => projectLocation = location} onDropChat={(id, location) => { void dropChatInFolder(id, location); }}
						onCreateFolder={async (location, name) => { await createChatProjectFolder(location, name); await refreshSidebarProjects(true); }}
						onOpenProject={openChatProjectScreen} />
					{#if projectLoadError}<p role="alert">{$text('chats.projects.error')}</p>{/if}
				{/if}
				<!-- 1. Incognito chat group — shown at the top so active session chats are immediately visible.
				     Only rendered when incognito mode is active and there are incognito chats. -->
				{#each orderedStaticChatGroups.filter(([k]) => k === 'incognito') as [groupKey, groupItems] (groupKey)}
					{@render chatGroupSnippet(groupKey, groupItems)}
				{/each}

				<!-- 2. User chat groups (time-based: today, yesterday, month groups, etc.) -->
				{#each orderedUserChatGroups as [groupKey, groupItems] (groupKey)}
					{@render chatGroupSnippet(groupKey, groupItems)}
				{/each}
				
				<!-- 3. "Show more" button — placed ABOVE static sections (intro, examples, legal)
				     so users don't have to scroll past non-user content to load more of their chats -->
				{#if showMoreButtonVisible}
					<div class="load-more-container">
						<button
							class="load-more-button"
							data-testid="show-more-chats"
							disabled={loadingMoreChats}
							onclick={handleShowMoreClick}
						>
							{#if loadingMoreChats}
								...
							{:else}
								{$text('chats.loadMore.button')}{#if remainingChatsCount > 0}&nbsp;({remainingChatsCount}){/if}
							{/if}
						</button>
					</div>
				{/if}
				
				{#if accountChatCount > 100}
					<p class="account-chat-count" data-testid="chat-account-total" data-chat-count={accountChatCount}>
						{$text('chats.loadMore.account_total', { values: { count: accountChatCount.toLocaleString() } })}
					</p>
				{/if}

				<!-- 4. Static chat groups that appear before Events -->
				{#each orderedStaticChatGroups.filter(([k]) => ['shared_by_others', 'intro'].includes(k)) as [groupKey, groupItems] (groupKey)}
					{@render chatGroupSnippet(groupKey, groupItems)}
				{/each}

				<!-- 5. Events are hardcoded embeds, not chats. They open the event fullscreen directly. -->
				{#if visibleOpenMatesEvents.length > 0}
					<div class="chat-group events-group" data-testid="events-group">
						<h2 class="group-title" data-testid="group-title">Events</h2>
						{#each visibleOpenMatesEvents as event (event.embed_id)}
							<button
								type="button"
								class="event-list-item"
								data-testid="event-list-item"
								onclick={() => openEventEmbed(event)}
								onkeydown={(keyboardEvent) => handleEventKeyDown(keyboardEvent, event)}
								aria-label={`Open event: ${event.title}`}
							>
								<span class="event-list-date" aria-hidden="true">
									<span>{new Date(event.date_start).toLocaleDateString(undefined, { month: 'short' })}</span>
									<strong>{new Date(event.date_start).getDate()}</strong>
								</span>
								<span class="event-list-body">
									<span class="event-list-title">{event.title}</span>
									<span class="event-list-meta">{formatEventListMeta(event)}</span>
								</span>
							</button>
						{/each}
						{#if remainingEventsCount > 0}
							<div class="load-more-container">
								<button
									type="button"
									class="load-more-button"
									data-testid="show-more-events"
									onclick={() => visibleEventLimit += DEFAULT_EVENT_LIMIT}
								>
									{$text('chats.loadMore.button')}&nbsp;({remainingEventsCount})
								</button>
							</div>
						{/if}
					</div>
				{/if}

				<!-- 6. The latest releases link to their canonical public news pages. -->
				{#if latestNewsItems.length > 0}
					<div class="chat-group latest-news-group" data-testid="latest-news-group">
						<h2 class="group-title" data-testid="latest-news-title">{$text('chats.latest_news')}</h2>
						{#each latestNewsItems as newsItem (newsItem.chat_id)}
							<a
								class="news-list-item"
								data-testid="latest-news-item"
								href={`/news/${newsItem.slug}`}
								aria-label={`Open news: ${newsItem.title}`}
							>
								<span class="news-list-icon" aria-hidden="true">
									<img src="/favicon.svg" alt="" />
								</span>
								<span class="news-list-body">
									<span class="news-list-title">{newsItem.title}</span>
									<time class="news-list-meta" datetime={newsItem.metadata.publishedAt}>
										{formatNewsDate(newsItem.metadata.publishedAt)}
									</time>
								</span>
							</a>
						{/each}
					</div>
				{/if}

				<!-- 7. Static chat groups that appear after Events and News -->
				{#each orderedStaticChatGroups.filter(([k]) => ['examples', 'tips_and_tricks'].includes(k)) as [groupKey, groupItems] (groupKey)}
					{@render chatGroupSnippet(groupKey, groupItems)}
					{#if groupKey === 'examples' && showMoreExampleChatsVisible}
						<div class="load-more-container">
							<button
								class="load-more-button"
								data-testid="show-more-example-chats"
								onclick={handleShowMoreExampleChatsClick}
							>
								{$text('chats.loadMore.button')}{#if remainingExampleChatsCount > 0}&nbsp;({remainingExampleChatsCount}){/if}
							</button>
						</div>
					{/if}
				{/each}
			</div>
		{/if}
		{/if}<!-- end search conditional -->

		<KeyboardShortcuts
			on:nextChat={handleNextChatShortcut}
			on:previousChat={handlePreviousChatShortcut}
		/>
	</div>
		</div><!-- end .activity-history-scroll-wrapper -->
</div>

<style>
    .running-subchat-count { margin: 0; padding-inline-start: 3rem; padding-block-end: var(--spacing-4); font-size: var(--font-size-small); color: var(--color-font-secondary); }
    .activity-history-wrapper {
        display: flex;
        flex-direction: column;
        height: 100%;
        width: 100%;
        overflow: hidden;
        position: relative;
    }

    /* Wraps the scrollable area and the sticky active-chat pin.
       position: relative lets the absolutely-positioned pin be anchored to this container. */
    .activity-history-scroll-wrapper {
        flex: 1;
        position: relative;
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
    }

    .activity-history {
        flex: 1;
        padding: 0;
        position: relative;
        overflow-y: auto;
        overflow-x: hidden;
        min-height: 0; /* Important for flex child to enable scrolling */
        scrollbar-width: thin;
        scrollbar-color: rgba(128, 128, 128, 0.2) transparent;
        transition: scrollbar-color var(--duration-normal) var(--easing-default);
    }

    .activity-history:hover {
        scrollbar-color: rgba(128, 128, 128, 0.5) transparent;
    }

    .activity-history::-webkit-scrollbar {
        width: 8px;
    }

    .activity-history::-webkit-scrollbar-track {
        background: transparent;
    }

    .activity-history::-webkit-scrollbar-thumb {
        background-color: rgba(128, 128, 128, 0.2);
        border-radius: var(--radius-1);
        border: 2px solid transparent;
        transition: background-color var(--duration-normal) var(--easing-default);
    }

    .activity-history:hover::-webkit-scrollbar-thumb {
        background-color: rgba(128, 128, 128, 0.5);
    }

    .activity-history::-webkit-scrollbar-thumb:hover {
        background-color: rgba(128, 128, 128, 0.7);
    }

    /* The bar uses the header's geometry on every screen size, so the close button lands
       exactly on the menu button that opened the sidebar: one tap spot opens and closes. */
    .top-buttons-container {
        flex-shrink: 0;
        z-index: var(--z-index-dropdown-1);
        background-color: var(--color-grey-20);
        padding: var(--spacing-4) var(--spacing-10);
        /* Side by side, the chat area (and its header) sits one sidebar margin from the screen edge
           while the sidebar is closed; the close button must land where the menu button was. */
        padding-inline-start: calc(var(--spacing-10) + var(--sidebar-margin, 0px));
        border-bottom: 1px solid var(--color-grey-30);
    }

    /* Overlay sidebar (phones): the header sits at the screen edge. */
    @media (max-width: 600px) {
        .top-buttons-container {
            padding-inline-start: var(--spacing-10);
        }
    }

    .top-buttons {
        position: relative;
        height: 2.75rem; /* same as the header's nav row */
        display: flex;
        align-items: center;
        justify-content: flex-start;
    }

    .top-button {
        display: flex;
        align-items: center;
    }

    /* Search sits at the inline-end (right in LTR, left in RTL). */
    .top-button.icon_search {
        margin-inline-start: auto;
    }

    .select-mode-button {
        padding: var(--spacing-4) var(--spacing-8);
        border: 1px solid var(--color-grey-40);
        background-color: var(--color-grey-20);
        color: var(--color-text);
        border-radius: var(--radius-2);
        cursor: pointer;
        font-size: 0.9em;
        transition: background-color var(--duration-normal) var(--easing-default);
        margin-inline-end: 8px;
    }

    .select-mode-button:hover {
        background-color: var(--color-grey-25);
    }

    .select-mode-button.cancel {
        margin-inline-start: auto;
        color: var(--color-grey-60);
    }

    .select-mode-button:focus-visible {
        outline: 2px solid var(--color-primary-focus);
        outline-offset: 1px;
    }

    .chat-groups {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-10); /* Slightly reduced gap */
        position: relative;
    }

    .chat-group {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-2); /* Reduced gap between title and items */
    }

    .group-title {
        font-size: 0.85em; /* Slightly smaller */
        color: var(--color-grey-60);
        margin: 0;
        padding: 0 15px; /* Match horizontal padding */
        font-weight: 500;
        margin-bottom: var(--spacing-3); /* Reduced margin */
        text-transform: uppercase; /* Optional: Make titles stand out */
        letter-spacing: 0.5px; /* Optional */
		padding-top: 15px;
    }

    /* Show hidden chats button - styled like group-title */
    .show-hidden-chats-container {
        padding: 10px 15px; 
    }

    .show-hidden-chats-button {
        all: unset; /* Reset all default button styles */
        display: flex;
        align-items: center;
        gap: var(--spacing-4);
        font-size: 0.85em; /* Match group-title font size */
        color: var(--color-grey-60); /* Match group-title color */
        font-weight: 500; /* Match group-title font weight */
        text-transform: uppercase; /* Match group-title text transform */
        letter-spacing: 0.5px; /* Match group-title letter spacing */
        cursor: pointer;
        transition: color var(--duration-normal) var(--easing-default);
    }

    .show-hidden-chats-button:hover {
        color: var(--color-text-primary); /* Slightly darker on hover */
    }

    .show-hidden-chats-button:focus-visible {
        outline: 2px solid var(--color-primary-focus);
        outline-offset: 2px;
        border-radius: var(--radius-1);
    }

    .show-hidden-chats-button .clickable-icon {
        color: var(--color-grey-60); /* Icon color matches text */
        flex-shrink: 0;
    }

    /* Fade-in animation for show hidden chats button after sync completes */
    .show-hidden-chats-button.fade-in {
        animation: fadeInQuick 0.15s ease-out;
    }

    @keyframes fadeInQuick {
        0% { opacity: 0; }
        100% { opacity: 1; }
    }

    /* Inline syncing indicator - replaces "Show hidden chats" button during sync */
    .syncing-inline-indicator {
        display: flex;
        align-items: center;
        gap: var(--spacing-4);
        font-size: 0.85em; /* Match group-title font size */
        font-weight: 500; /* Match group-title font weight */
        text-transform: uppercase; /* Match group-title text transform */
        letter-spacing: 0.5px; /* Match group-title letter spacing */
        animation: fadeInQuick 0.15s ease-out;
    }

    /* Syncing icon with rotation animation */
    .syncing-inline-indicator .syncing-icon {
        flex-shrink: 0;
        animation: syncIconSpin 1.2s linear infinite;
        /* Apply shimmer gradient to icon */
        background: linear-gradient(
            90deg,
            var(--color-grey-60) 0%,
            var(--color-grey-60) 40%,
            var(--color-grey-40) 50%,
            var(--color-grey-60) 60%,
            var(--color-grey-60) 100%
        );
        background-size: 200% 100%;
        -webkit-mask-image: url("@openmates/ui/static/icons/reload.svg");
        mask-image: url("@openmates/ui/static/icons/reload.svg");
    }

    @keyframes syncIconSpin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
    }

    /* Syncing text with shimmer gradient animation (same as ActiveChat "Processing...") */
    .syncing-inline-indicator .syncing-text {
        background: linear-gradient(
            90deg,
            var(--color-grey-60) 0%,
            var(--color-grey-60) 40%,
            var(--color-grey-40) 50%,
            var(--color-grey-60) 60%,
            var(--color-grey-60) 100%
        );
        background-size: 200% 100%;
        background-clip: text;
        -webkit-background-clip: text;
        color: transparent;
        animation: syncingShimmer 1.5s infinite linear;
    }

    @keyframes syncingShimmer {
        0% { background-position: 200% 0; }
        100% { background-position: -200% 0; }
    }

    .no-chats-indicator {
        text-align: center;
        padding: var(--spacing-6) var(--spacing-10);
        color: var(--color-grey-60);
        font-style: italic;
    }

    .chat-item {
        transition: background-color var(--duration-fast) var(--easing-default);
        border-radius: var(--radius-3); /* Apply border-radius directly */
        cursor: pointer;
    }

    /*
    Only apply hover styles on devices that support true hover (not touch devices).
    On touch devices, the :hover pseudo-class can be falsely triggered during scrolling,
    causing unwanted visual feedback. The (hover: hover) media query only matches devices
    that support true hover interactions (e.g., desktop with mouse), not touch devices.
    This prevents false highlights when scrolling on phones/tablets while preserving
    the hover effect on desktop where it's intentional user feedback.
    */
    @media (hover: hover) {
        .chat-item:hover:not(.active) {
            background-color: var(--color-grey-10);
        }
    }

    .chat-item.active {
        background-color: var(--color-grey-0);
    }

    /* Incognito chat styling */
    .chat-item.incognito {
        background-color: var(--color-grey-30); /* Darker background */
        border-left: 3px solid var(--color-grey-50);
    }

	.chat-item.incognito.active {
		background-color: var(--color-grey-40);
	}

    .events-group {
        gap: var(--spacing-2);
    }

    .event-list-item {
        all: unset;
        display: flex;
        align-items: center;
        gap: var(--spacing-6);
        box-sizing: border-box;
        width: 100%;
        padding: var(--spacing-5) 15px;
        border-radius: var(--radius-3);
        cursor: pointer;
        transition: background-color var(--duration-fast) var(--easing-default);
    }

    @media (hover: hover) {
        .event-list-item:hover {
            background-color: var(--color-grey-25);
        }
    }

    .event-list-item:focus-visible {
        outline: 2px solid var(--color-primary-focus);
        outline-offset: 2px;
        background-color: var(--color-grey-25);
    }

    .event-list-date {
        flex: 0 0 42px;
        height: 42px;
        border-radius: var(--radius-3);
        background: linear-gradient(135deg, var(--color-app-events-start, #a20000), var(--color-app-events-end, #ff6b3d));
		color: var(--color-white);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        line-height: 1;
		box-shadow: var(--shadow-xs);
    }

    .event-list-date span {
        font-size: 0.62rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.04em;
		color: var(--color-white);
    }

    .event-list-date strong {
        font-size: 1.15rem;
        font-weight: 800;
        margin-top: 2px;
		color: var(--color-white);
    }

    .event-list-body {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .event-list-title {
        color: var(--color-text-primary);
        font-size: 0.95rem;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .event-list-meta {
        color: var(--color-grey-60);
        font-size: 0.8rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

	.latest-news-group {
		gap: var(--spacing-2);
	}

	.news-list-item {
		display: flex;
		align-items: center;
		gap: var(--spacing-6);
		box-sizing: border-box;
		width: 100%;
		padding: var(--spacing-5) 15px;
		border-radius: var(--radius-3);
		color: inherit;
		text-decoration: none;
		transition: background-color var(--duration-fast) var(--easing-default);
	}

	@media (hover: hover) {
		.news-list-item:hover {
			background-color: var(--color-grey-25);
		}
	}

	.news-list-item:focus-visible {
		outline: 2px solid var(--color-primary-focus);
		outline-offset: 2px;
		background-color: var(--color-grey-25);
	}

	.news-list-icon {
		flex: 0 0 42px;
		height: 42px;
		border-radius: var(--radius-3);
		display: grid;
		place-items: center;
		overflow: hidden;
		box-shadow: var(--shadow-xs);
	}

	.news-list-icon img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.news-list-body {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.news-list-title {
		color: var(--color-text-primary);
		font-size: 0.95rem;
		font-weight: 600;
		line-height: 1.25;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}

	.news-list-meta {
		color: var(--color-grey-60);
		font-size: 0.8rem;
	}

    /* Improve focus visibility */
    .chat-item:focus-visible {
        outline: 2px solid var(--color-primary-focus); /* Use your focus color */
        outline-offset: 2px;
        background-color: var(--color-grey-25);
    }

    .load-more-container {
        display: flex;
        justify-content: flex-start;
        padding: var(--spacing-1) var(--spacing-4);
    }

    .load-more-button {
        padding: var(--spacing-1) 0;
        border: 0;
        background: transparent;
        color: var(--color-grey-70);
        cursor: pointer;
        font-size: 0.8rem;
        line-height: 1.4;
    }

    .load-more-button:hover:not(:disabled) {
        color: var(--color-text);
        text-decoration: underline;
    }

    .load-more-button:disabled {
        cursor: default;
    }

    .load-more-button:focus-visible {
        outline: 2px solid var(--color-primary-focus);
        outline-offset: 1px;
    }

    /* Hidden chat items */
    .hidden-chat-item {
        opacity: 0.9;
    }

    /* Overscroll unlock interface */
    .overscroll-unlock-container {
        padding: var(--spacing-10);
        background: var(--color-grey-10);
        border-bottom: 1px solid var(--color-grey-30);
        animation: slideDown 0.3s ease-out;
    }

    @keyframes slideDown {
        from {
            opacity: 0;
            transform: translateY(-10px);
        }
        to {
            opacity: 1;
            transform: translateY(0);
        }
    }

    .overscroll-unlock-content {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-6);
        max-width: 400px;
        margin: 0 auto;
    }
    
    .no-hidden-chats-message {
        padding: var(--spacing-12) var(--spacing-8);
        text-align: center;
        color: var(--color-grey-60);
    }
    
    .no-hidden-chats-message p {
        margin: 0;
        font-size: var(--font-size-small);
    }

    .overscroll-unlock-label,
    .overscroll-unlock-info {
        margin: 0;
        color: var(--color-grey-70);
        display: flex;
        align-items: center;
        gap: var(--spacing-4);
    }

    .overscroll-unlock-label .clickable-icon {
        flex-shrink: 0;
    }

    .overscroll-unlock-button {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: var(--spacing-4);
    }
    
    .overscroll-unlock-button .clickable-icon {
        flex-shrink: 0;
    }

    .overscroll-unlock-button:disabled {
        background-color: var(--color-grey-40);
        cursor: not-allowed;
        opacity: 0.6;
    }

    .overscroll-unlock-input-wrapper {
        display: flex;
        flex-direction: column;
        padding-bottom: var(--spacing-5);
    }

    .overscroll-unlock-input {
        all: unset;
        padding: var(--spacing-6) var(--spacing-8);
        background: var(--color-grey-20);
        border-radius: var(--radius-3);
        font-size: var(--font-size-p);
        color: var(--color-text-primary);
        border: 2px solid transparent;
        transition: border-color var(--duration-normal);
        width: 100%;
        box-sizing: border-box;
    }

    .overscroll-unlock-input:focus {
        border-color: var(--color-primary);
    }

	.overscroll-unlock-input.error {
		border-color: var(--color-error);
	}

    .overscroll-unlock-input:disabled {
        opacity: 0.5;
        cursor: not-allowed;
    }

	.overscroll-unlock-error {
		color: var(--color-error);
        font-size: 0.85em;
        margin-top: var(--spacing-2);
    }

    .loading-spinner {
        width: 16px;
        height: 16px;
        border: 2px solid var(--color-grey-30);
        border-top-color: var(--color-button-text, var(--color-text-primary));
        border-radius: 50%;
        animation: spin 0.6s linear infinite;
    }

    @keyframes spin {
        to {
            transform: rotate(360deg);
        }
    }

    .overscroll-unlock-close {
        margin: 8px auto 0;
        transition: transform var(--duration-normal) var(--easing-default), opacity var(--duration-normal) var(--easing-default);
    }

    .overscroll-unlock-close:hover {
        transform: scale(1.1) rotate(90deg);
        opacity: 0.8;
    }

    /* Search loading indicator (shown while search is in progress) */
    .search-loading-indicator {
        display: flex;
        justify-content: center;
        padding: var(--spacing-20) var(--spacing-10);
    }

    .search-loading-indicator .syncing-icon {
        animation: spin 1s linear infinite;
        width: 20px;
        height: 20px;
        opacity: 0.5;
    }

    /* --- Active-chat sticky pin --- */
    /* Shown when the active chat item scrolls out of the visible scroll area.
       Positioned absolutely over the scroll container so it doesn't disturb layout.
       Background is fully opaque to ensure readability regardless of scroll position —
       no opacity changes so the chat list behind is never visible through the pin. */
    .active-chat-pin {
        position: absolute;
        left: 0;
        right: 0;
        z-index: var(--z-index-dropdown-2);
        display: flex;
        align-items: center;
        gap: var(--spacing-5);
        padding: 6px 14px;
        /* Solid opaque background — never transparent, never changes opacity on scroll */
        background-color: var(--color-grey-30);
        opacity: 1 !important;
        border: none;
        border-radius: 0;
        cursor: pointer;
        font-size: 0.85em;
        font-weight: 500;
        color: var(--color-text-primary);
        text-align: start;
        transition: background-color var(--duration-fast) var(--easing-default);
        white-space: nowrap;
    }

	.active-chat-pin:hover {
		background-color: var(--color-grey-40);
	}

    /* Pin anchored just below the top buttons container */
    .active-chat-pin.pin-top {
        top: 0;
		box-shadow: var(--shadow-xs);
        border-bottom: 1px solid var(--color-grey-40);
    }

    /* Pin anchored at the very bottom of the scroll container */
    .active-chat-pin.pin-bottom {
        bottom: 0;
		box-shadow: var(--shadow-xs);
        border-top: 1px solid var(--color-grey-40);
    }

    .active-chat-pin-label {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        min-width: 0;
        flex: 1;
    }

    /* Category circle wrapper — mirrors .category-circle-wrapper in Chat.svelte */
    .active-chat-pin-circle-wrapper {
        flex: 0 0 28px;
        position: relative;
        height: 28px;
    }

    /* Category circle — mirrors .category-circle in Chat.svelte exactly (28px, same shadow/border) */
    .active-chat-pin-circle {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0px 2px 4px rgba(0, 0, 0, 0.1);
        border: 2px solid var(--color-background);
        transition: all var(--duration-normal) var(--easing-default);
    }

    /* Icon inside the circle — mirrors .category-icon in Chat.svelte */
    .active-chat-pin-icon {
        width: 16px;
        height: 16px;
        display: flex;
        align-items: center;
        justify-content: center;
        line-height: 0;
    }
</style>

<!-- Hidden chat unlock modal -->
<HiddenChatUnlock
    show={showHiddenChatUnlock}
    isFirstTime={isFirstTimeUnlock}
    chatIdToHide={chatIdToHideAfterUnlock}
    onClose={handleUnlockModalClose}
    onUnlock={handleUnlockSuccess}
/>
