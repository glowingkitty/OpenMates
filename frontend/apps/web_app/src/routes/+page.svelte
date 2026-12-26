<!-- figma-visual-proof: not-required. Quick-create navigation reuses the Projects route. -->
<script lang="ts">
  import { openGuestAccountEntry } from '@repo/ui/utils/guestAccountEntry';
  import { fitVisualViewport } from '$lib/actions/fitVisualViewport';
  import { routeConnectedAccountOAuthReturnToOpener } from '@repo/ui/services/connectedAccountOAuthReturn';
  import { recordRecentReplayDiagnostic } from '@repo/ui/services/recentChatWindowCache';
  import { APPS_WORKSPACE_CHAT_HANDOFF_EVENT, APPS_WORKSPACE_WORKFLOW_HANDOFF_EVENT,
    takeAppsWorkspaceChatHandoff, deliverAppsWorkspaceChatHandoff, isAppsWorkspaceHandoffCurrent, recordAppsWorkspaceHandoffPhase } from '@repo/ui/services/appsWorkspaceChatHandoffService';
  import { createAppsWorkspaceHandoffNavigation } from '@repo/ui/services/appsWorkspaceHandoffNavigation.svelte';
	import { getPublicLegalUrl } from '@repo/ui';
	import { composerFocusRequested } from '@repo/ui/stores/composerFocusStore';
	import { beginAuthBootstrapReadiness, settleAuthBootstrapReadiness, failAuthBootstrapReadiness,
		observeAuthBootstrapFailure } from '@repo/ui/stores/authBootstrapReadiness';
	import {
		// components
		Chats,
		ActiveChat,
		Header,
		Settings,
		NotificationStack,
		// stores
		isInSignupProcess,
		authStore,
		initialize, // Import initialize directly
		panelState, // Import the new central panel state store
		settingsDeepLink,
		activeChatStore, // Import for deep linking
		activeChatUrlRevision,
		dispatchEmbedFullscreen,
		setCanonicalFullscreenRoute, // Import for embed deep linking
		embedFullscreenRouteStore,
		getOpenMatesEventBySlug,
		phasedSyncState, // Import phased sync state store
		messageHighlightStore, // Import message highlight store for deep linking
		websocketStatus, // Import WebSocket status store
		userProfile, // Import user profile to access last_opened
		loadUserProfileFromDB, // Import loadUserProfileFromDB function
		loginInterfaceOpen, // Import loginInterfaceOpen to control login interface visibility
		currentSignupStep, // Import currentSignupStep to set signup step from hash
		getStepFromPath, // Import getStepFromPath to parse step from hash
		isSignupPath, // Import isSignupPath helper
		checkAuth,
		anonymousChatStorage,
		isAnonymousChatId,
		// types
		type Chat,
		// services
		chatDB,
		chatListCache,
		chatSyncService,
		cleanupStaleConnectedProjectDownloads,
		LOCAL_CHAT_LIST_CHANGED_EVENT,
		webSocketService, // Import WebSocket service to listen for auth errors
		mostUsedAppsStore, // Import most used apps store to fetch on app load
		// deep link handler
		processDeepLink,
		parseDeepLink,
		waitForDeepLinkedEmbed,
		getSharedChatKey,
		processSettingsDeepLink as processSettingsDeepLinkUnified,
		installE2ETestHooks,
		type DeepLinkHandlers
	} from '@repo/ui';
	import {
		notificationStore,
		getKeyFromStorage,
		text,
		LANGUAGE_CODES,
		forcedLogoutInProgress,
		setForcedLogoutInProgress,
		resetForcedLogoutInProgress,
		isPublicChat,
		isNewsletterChat,
		isExampleChat,
		getExampleChat,
		loadSessionStorageDraft,
		getAllDraftChatIdsWithDrafts,
		NEW_CHAT_SENTINEL,
		loadDefaultInspirations,
		DevConsole,
		openSearch,
		notFoundPathStore,
		decryptWithChatKey,
		getPublicChatById,
		translateDemoChat,
		getPendingGiftCardRedemptionCode,
		markPendingGiftCardRedemption,
		buildSettingsHash,
		getHashParam,
		getSettingsPathFromHash,
		getApiEndpoint
	} from '@repo/ui';
	import { activeTeamId, listTeams, getTeamKey, setActiveTeamContext } from '@repo/ui';
	import {
		checkAndClearMasterKeyOnLoad,
		isProgrammaticHashUpdate,
		isProgrammaticEmbedHashUpdate,
		cryptoReady
	} from '@repo/ui';
	import { consumeNativeRoutes, pushNotificationService, startNativeAppShell } from '@repo/ui';
	import { startAppShellCache } from '$lib/appShellCache';
	import { markShellStart, watchShellSync } from '$lib/shellStartTimes';
	import { settingsMenuVisible } from '@repo/ui/components/Settings.svelte';
	import { voiceCallController } from '@repo/ui/services/voiceCall';
	import { VOICE_CALL_PILL_CONTEXT } from '@repo/ui/components/voicecall/voiceCallHeaderContext';
	import { chatNavigationReader } from '@repo/ui/services/chatNavigationReader';
	import { rehydratePairSession, registerPairLogoutCallback, pendingPairToken } from '@repo/ui';
	import { onMount, onDestroy, setContext, tick, untrack } from 'svelte';
	import { waitLocale, _ as translationStore } from 'svelte-i18n';
	import { get } from 'svelte/store';
	import { browser } from '$app/environment';
	import { cancelOpenedChatStartup } from '@openmates/ui/src/services/rustCore/startupOpenedChats';
	import { declareRustChatHistorySource } from '@openmates/ui/src/services/rustCore/activeChatRustHistory';
	import { getWorkspaceCacheIdentity } from '@openmates/ui/src/services/workspaceQueryCache';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import WorkflowsRoute from './workflows/+page.svelte';
	import AppsRoute from './apps/AppsRoute.svelte';
	import ProjectsRoute from './projects/+page.svelte';
	import { readQuickCreateKind } from '$lib/projectQuickCreateRoute';
	import PlanDetailRoute from './plans/+page.svelte';
	import TasksRoute from './tasks/+page.svelte';
	import { isLegacyAppsWorkspaceHash, readWorkspaceHashRoute } from '$lib/workspaceHashRoute';
	import { readWorkflowChatHandoff } from '$lib/workflowCompletionRoute';
	import {
		getSidebarAnimationMs, getSidebarOpenWidthPx, isSidebarOverlayViewport, focusSidebarAfterOpen,
		readSidebarEscapeContext, restoreMenuButtonFocus, shouldCloseSidebarOnEscape, trackMenuButtonPress
	} from '$lib/sidebarOverlay';

	// --- State ---
	let isInitialLoad = $state(true);
	// Match Settings.svelte's overlay breakpoint, including the 1100px boundary.
	const SETTINGS_OVERLAY_MAX_WIDTH = 1100;
	let viewportWidth = $state(0);
	// Phone/small viewports: the chat sidebar is an overlay with a backdrop (TASK-4266).
	const sidebarOverlayLayout = $derived(isSidebarOverlayViewport(viewportWidth));
	let sidebarElement = $state<HTMLDivElement | undefined>();
	// The iPhone and iPad app (touch): the open settings panel, Report Issue included, always
	// dims the chat behind it and a tap there closes it, also in iPad landscape where the
	// panel sits beside the chat (owner, iPad build 124). Browsers keep the breakpoint.
	const nativeTouchShell =
		typeof document !== 'undefined' && document.documentElement.hasAttribute('data-native-shell');
	const settingsOverlayOpen = $derived(
		$panelState.isSettingsOpen &&
			viewportWidth > 0 &&
			(viewportWidth <= SETTINGS_OVERLAY_MAX_WIDTH || nativeTouchShell)
	);
	// Developer console — activated via /#console-on hash, toggled off via close button
	let devConsoleOpen = $state(false);
	// Height (px) reserved for the dev console at the bottom of the viewport
	const DEV_CONSOLE_HEIGHT = 280;
	let activeChat = $state<ActiveChat | null>(null); // Fixed: Use $state for Svelte 5
	// Deep links that arrive while the app is still starting (a cold start in the
	// iPhone app can take several seconds) wait for the chat surface instead of
	// giving up after a short poll and leaving an empty screen.
	const ACTIVE_CHAT_SURFACE_WAIT_MS = 30000;
	let activeChatSurfaceWaiters: Array<(surface: ActiveChat | null) => void> = [];
	$effect(() => {
		const surface = activeChat;
		if (!surface || activeChatSurfaceWaiters.length === 0) return;
		const waiters = activeChatSurfaceWaiters;
		activeChatSurfaceWaiters = [];
		for (const resolve of waiters) resolve(surface);
	});
	function waitForActiveChatSurface(timeoutMs = ACTIVE_CHAT_SURFACE_WAIT_MS): Promise<ActiveChat | null> {
		if (activeChat) return Promise.resolve(activeChat);
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				activeChatSurfaceWaiters = activeChatSurfaceWaiters.filter((waiter) => waiter !== settle);
				resolve(null);
			}, timeoutMs);
			const settle = (surface: ActiveChat | null) => { clearTimeout(timer); resolve(surface); };
			activeChatSurfaceWaiters.push(settle);
		});
	}
  const appsChatNavigation = createAppsWorkspaceHandoffNavigation();
  let appsHandoffGeneration = 0;
  function navigateAppsChatHandoff(): void {
    const request = takeAppsWorkspaceChatHandoff();
    if (!request) return;
    appsHandoffGeneration++;
    settingsMenuVisible.set(false); panelState.closeSettings(); notFoundPathStore.set(null);
    const chatId = request.context?.chat_id ?? null;
    const hash = chatId ? `#chat-id=${encodeURIComponent(chatId)}` : '#compose';
    activeChatStore.setWithoutHashUpdate(chatId);
    replaceState(`/${hash}`, {});
    workspaceHash = hash;
    appsChatNavigation.request = request;
  }
  // A provider sign-in popup hands its result to the opener tab and closes itself.
  onMount(() => { void routeConnectedAccountOAuthReturnToOpener(); });
  onMount(() => {
    const workflow = () => {
      // The workflow route consumes its own one-use request after account setup.
      replaceState('/#workflows', {}); workspaceHash = '#workflows';
    };
    window.addEventListener(APPS_WORKSPACE_CHAT_HANDOFF_EVENT, navigateAppsChatHandoff);
    window.addEventListener(APPS_WORKSPACE_WORKFLOW_HANDOFF_EVENT, workflow);
    navigateAppsChatHandoff();
    return () => {
      appsHandoffGeneration++;
      window.removeEventListener(APPS_WORKSPACE_CHAT_HANDOFF_EVENT, navigateAppsChatHandoff);
      window.removeEventListener(APPS_WORKSPACE_WORKFLOW_HANDOFF_EVENT, workflow);
    };
  });
  // A guest who chose "Describe new workflow" returns to Workflows after signing up.
  $effect(() => {
    if (!$authStore.isAuthenticated || $isInSignupProcess) return;
    if (sessionStorage.getItem('openmates.workflows.describeAfterSignup') !== '1') return;
    if (workspaceHash === '#workflows') return;
    replaceState('/#workflows', {}); workspaceHash = '#workflows';
  });
  $effect(() => {
    const request = appsChatNavigation.request;
    const surface = activeChat;
    if (!request || !surface) return;
    appsChatNavigation.request = null;
    const generation = appsHandoffGeneration;
    void (async () => {
      const chatId = request.context?.chat_id ?? null;
      const valid = () => (!chatId || getHashParam(window.location.hash, 'chat-id') === chatId) && generation === appsHandoffGeneration && activeChat === surface &&
        isAppsWorkspaceHandoffCurrent(request) && readWorkspaceHashRoute(window.location.hash).workspace === 'chats';
      if (!valid()) { recordAppsWorkspaceHandoffPhase('surface-stale'); return; }
      recordAppsWorkspaceHandoffPhase('surface-ready');
      try {
        if (chatId) {
          const chat = await chatNavigationReader.readChatForNavigation(chatId);
          if (!valid()) return;
          if (!chat) throw new Error('source_chat_unavailable');
          await surface.loadChat(chat);
        } else await surface.resetToNewChat();
        recordAppsWorkspaceHandoffPhase('surface-prepared');
        await tick();
        if (!valid() || surface.getCurrentChatId() !== chatId) { recordAppsWorkspaceHandoffPhase('prepared-surface-stale'); return; }
        deliverAppsWorkspaceChatHandoff(request, chatId);
      } catch { recordAppsWorkspaceHandoffPhase('surface-error'); if (valid()) notificationStore.error($text('apps_workspace.request_error')); }
    })();
  });

	let pendingExampleChatNavigation = $state<{
		chat: Chat;
		messageId?: string | null;
		scrollToLatestResponse?: boolean;
		embedId?: string | null;
		autoplayVideo?: boolean;
	} | null>(null);
	let visibleChatReadyId = $state<string | null>(null);
	let voiceCallReturnLookupPending = $state(false);
	let voiceCallReturnLookupGeneration = 0;
	let workflowHandoffReady = false;
	let workflowHandoffInFlight = false;

	let pendingWorkflowChatHandoff = $state<{
		hash: string; chatId: string; messageId: string; ownerId: string; teamId: string | null;
	} | null>(null);
	let chatDeepLinkInFlight: { hash: string; ownerId: string; teamId: string | null } | null = null;

	afterNavigate(({ from, to }) => {
		// A workflow can return to an already-mounted root page via SvelteKit goto,
		// which does not always produce a native hashchange event.
		if (workflowHandoffReady && window.location.pathname === '/') {
			void consumePendingWorkflowClarification();
		}
		const target = readWorkflowChatHandoff(from?.url ?? null, to?.url ?? null);
		const ownerId = get(userProfile).user_id;
		if (target && ownerId) {
			workspaceHash = target.hash;
			pendingWorkflowChatHandoff = { ...target, ownerId, teamId: get(activeTeamId) };
		}
	});
	$effect(() => {
		const pending = pendingWorkflowChatHandoff;
		const surface = activeChat;
		if (!pending || !surface) return;
		pendingWorkflowChatHandoff = null;
		untrack(() => {
			// Wait for the replacement chat component, preserving existing owner,
			// Team, auth and exact-navigation checks in the normal deep-link path.
			if (window.location.hash !== pending.hash || get(userProfile).user_id !== pending.ownerId ||
				get(activeTeamId) !== pending.teamId || !get(authStore).isAuthenticated || get(forcedLogoutInProgress) ||
				(surface.getCurrentChatId() === pending.chatId && lastLoadedChatId === pending.chatId &&
					get(messageHighlightStore) === pending.messageId)) return;
			void handleHashChange().catch(error => console.error('[+page.svelte] Workflow chat handoff failed:', error));
		});
	});
	let isProcessingInitialHash = $state(false); // Track if we're processing initial hash load
	let lastLoadedChatId = $state<string | null>(null);
	let anonymousHashRecoveryChatId = $state<string | null>(null);
	let authenticatedHashRecoveryChatId = $state<string | null>(null);
	let originalHashChatId: string | null = null; // Store original hash chat ID from URL (read before anything modifies it)
	// Preserve the entire navigation intent: sync/reload must not discard the
	// message, embed, scroll or Team context carried by reminder email links.
	let originalChatDeepLinkHash = '';
	let pendingTeamDeepLink: { chatId: string; teamId: string } | null = null;
	let authorizedTeamDeepLink: string | null = null;
	let deepLinkProcessed = $state(false); // Track if any deep link was processed during onMount to avoid loading welcome chat
	let pendingDeepLinkHandler: ((event: Event) => void) | null = null; // Store event handler for cleanup
	let pendingAuthenticatedDeepLinkCleanup: (() => void) | null = null;
	let isReplayingPendingDeepLink = false;
	let pendingDeepLinkLoginRequested = $state(false);
	let pendingBootstrapEmbedLink = $state<{ embedId: string; chatId: string; hash: string } | null>(null);
	let embedDeepLinkGeneration = 0;
	let fullscreenRouteChatId: string | null = null;
	onMount(() => {
		let initialSnapshot = true;
		return embedFullscreenRouteStore.subscribe((route) => {
			// Existing module state can outlive this page's fullscreen host.
			if (initialSnapshot) { initialSnapshot = false; return; }
			fullscreenRouteChatId = route.activeEmbedId ? getHashParam(window.location.hash, 'chat-id') : null;
		});
	});
	let bfcacheRestoreHandler: ((event: PageTransitionEvent) => void) | null = null; // Store BFCache restore handler for cleanup
	let globalOpenSearchShortcutHandler: ((event: KeyboardEvent) => void) | null = null; // Persistent Cmd/Ctrl+F handler
	let hasAutoOpenedGiftCardRedeemAfterAuth = $state(false);
	let authSessionValidated = $state(false);
	// Schedule Personal reads through the existing initial check, before optimistic auth restoration.
	const authBootstrapToken = browser ? beginAuthBootstrapReadiness() : null;
	// Native hash navigation can precede SvelteKit's page.url update. Keep the
	// selected workspace in sync before any asynchronous deep-link work starts.
	let workspaceHash = $state(browser ? window.location.hash : page.url.hash);
	let workspaceHashRoute = $derived(readWorkspaceHashRoute(workspaceHash));
	let accountReturnHash = $state<string | null>(null);
	let retainedWorkspaceRoute = $derived(readWorkspaceHashRoute(accountReturnHash ?? workspaceHash));
	let quickCreateKind = $derived(readQuickCreateKind(accountReturnHash ?? workspaceHash));

	function closeQuickCreate(projectId?: string): void {
		const hash = projectId ? `#project-id=${encodeURIComponent(projectId)}` : '#projects';
		replaceState(`/${hash}`, {});
		workspaceHash = hash;
	}


	onMount(() => {
		const openAccount = (event: Event) => {
			if (workspaceHashRoute.workspace === 'chats' || accountReturnHash) return;
			accountReturnHash = window.location.hash;
			const signingUp = event.type === 'openSignupInterface';
			if (signingUp) currentSignupStep.set(getStepFromPath('signup/basics'));
			isInSignupProcess.set(signingUp);
			loginInterfaceOpen.set(true);
			panelState.closeSettings();
			panelState.closeChats();
		};
		window.addEventListener('openLoginInterface', openAccount);
		window.addEventListener('openSignupInterface', openAccount);
		return () => {
			window.removeEventListener('openLoginInterface', openAccount);
			window.removeEventListener('openSignupInterface', openAccount);
		};
	});

	$effect(() => {
		if (!accountReturnHash || $loginInterfaceOpen || $isInSignupProcess) return;
		const returnHash = accountReturnHash;
		accountReturnHash = null;
		if (window.location.hash !== returnHash &&
			readWorkspaceHashRoute(window.location.hash).workspace === 'chats') {
			void goto(`/${returnHash}`, { replaceState: true, noScroll: true });
		}
	});
	$effect(() => {
		const navigation = pendingExampleChatNavigation;
		const chatSurface = activeChat;
		if (!navigation || !chatSurface) return;
		pendingExampleChatNavigation = null;
		void openExampleChatNavigation(navigation, chatSurface);
	});
	let showGlobalVoiceCall = $derived(
		($voiceCallController.status === 'connecting' || $voiceCallController.status === 'live') &&
		(workspaceHashRoute.workspace !== 'chats' || settingsOverlayOpen || voiceCallReturnLookupPending ||
			($voiceCallController.chatId !== null &&
				(($activeChatStore ?? visibleChatReadyId) !== $voiceCallController.chatId || visibleChatReadyId !== $voiceCallController.chatId)))
	);
	// Every workspace route mounts its own Header. Share the return action with
	// those descendants while the call remains bound to a different chat.
	setContext(VOICE_CALL_PILL_CONTEXT, () => {
		const chatId = $voiceCallController.chatId;
		return showGlobalVoiceCall && chatId
			? { onReturn: () => { void returnToVoiceCallChat(chatId); } }
			: undefined;
	});

	async function returnToVoiceCallChat(chatId: string): Promise<void> {
		settingsMenuVisible.set(false);
		panelState.closeSettings();
		notFoundPathStore.set(null);
		visibleChatReadyId = null;
		// A workspace marker such as #tasks survives activeChatStore.setActiveChat(),
		// leaving the Tasks route mounted even though a chat-id was added to the hash.
		const chatHash = `#chat-id=${encodeURIComponent(chatId)}`;
		replaceState(`${window.location.pathname}${window.location.search}${chatHash}`, {});
		activeChatStore.setWithoutHashUpdate(chatId);
		workspaceHash = chatHash;
		// A previously mounted chat can render while the canonical lookup is still
		// pending. Keep the global controls accessible until that lookup settles.
		voiceCallReturnLookupPending = true;
		const lookupGeneration = ++voiceCallReturnLookupGeneration;
		const stillReturningToBoundChat = () =>
			readWorkspaceHashRoute(window.location.hash).workspace === 'chats' &&
			getHashParam(window.location.hash, 'chat-id') === chatId &&
			activeChatStore.get() === chatId;
		try {
			await tick();
			const chat = await chatNavigationReader.readChatForNavigation(chatId);
			if (chat && stillReturningToBoundChat()) {
				await handleChatSelected(new CustomEvent('chatSelected', { detail: { chat } }), stillReturningToBoundChat);
			}
		} catch (error) {
			console.error('[+page.svelte] Could not load the voice call chat:', error);
		} finally {
			if (lookupGeneration === voiceCallReturnLookupGeneration) voiceCallReturnLookupPending = false;
		}
	}
	$effect(() => {
		if (voiceCallReturnLookupPending &&
			($voiceCallController.status === 'idle' || $voiceCallController.status === 'ended' ||
				workspaceHashRoute.workspace !== 'chats' ||
				getHashParam(workspaceHash, 'chat-id') !== $voiceCallController.chatId)) {
			voiceCallReturnLookupPending = false;
		}
	});
	$effect(() => {
		const kitHash = page.url.hash;
		untrack(() => { workspaceHash = browser ? window.location.hash : kitHash; });
	});
	$effect(() => {
		// Workspace navigation unmounts ActiveChat. Its replacement must load
		// the selected chat again, including the encrypted composer draft.
		if (workspaceHashRoute.workspace !== 'chats') lastLoadedChatId = null;
	});

	const SHORTCUT_OPEN_SEARCH_KEY = 'f';
	const SHORTCUT_TOGGLE_CHATS_CODE = 'Backslash';
	const SHORTCUT_TOGGLE_SETTINGS_KEY = '.';
	const EDGE_SWIPE_START_WIDTH_PX = 28;
	const EDGE_SWIPE_OPEN_DISTANCE_PX = 64;
	const EDGE_SWIPE_COMPLETE_PROGRESS = 0.35;
	const EDGE_SWIPE_VERTICAL_CANCEL_PX = 48;
	const AUTH_DEEP_LINK_LOCAL_FALLBACK_DELAY_MS = 12_000;
	const SAVED_CHAT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
	const PAIR_LOGIN_HASH_PATTERN = /^#pair=[A-Za-z0-9]{6}$/i;
	const EXAMPLE_CHAT_ID_PREFIX = 'example-';
	const ANONYMOUS_RELOAD_CATEGORY = 'general_knowledge';
	const ANONYMOUS_RELOAD_ICON = 'sparkles';

	function createAnonymousReloadChat(chatId: string): Chat {
		const now = Math.floor(Date.now() / 1000);
		return {
			chat_id: chatId,
			encrypted_title: null,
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
			is_anonymous: true,
			category: ANONYMOUS_RELOAD_CATEGORY,
			icon: ANONYMOUS_RELOAD_ICON
		};
	}

	function mergeCachedDraftFields(chat: Chat | null, chatId: string): Chat | null {
		const cachedChat = chatListCache.getPendingOrCachedChat(chatId);
		if (!cachedChat?.encrypted_draft_md && !cachedChat?.encrypted_draft_preview) return chat;
		if (!chat) return cachedChat;
		if (chat.encrypted_draft_md || chat.encrypted_draft_preview) return chat;

		return {
			...chat,
			encrypted_draft_md: cachedChat.encrypted_draft_md ?? chat.encrypted_draft_md,
			encrypted_draft_preview: cachedChat.encrypted_draft_preview ?? chat.encrypted_draft_preview,
			draft_v: cachedChat.draft_v ?? chat.draft_v,
			ideabucket: cachedChat.ideabucket ?? chat.ideabucket,
			ideabucket_processing_window_id:
				cachedChat.ideabucket_processing_window_id ?? chat.ideabucket_processing_window_id
		};
	}

	function isCurrentChatNavigationTarget(chatId: string): boolean {
		if (browser && readWorkspaceHashRoute(window.location.hash).workspace !== 'chats') return false;
		const currentStoreChatId = activeChatStore.get();
		const currentHashChatId = activeChatStore.getChatIdFromHash();
		return (currentHashChatId ?? currentStoreChatId) === chatId;
	}

	function hasDifferentCurrentChatNavigationTarget(chatId: string): boolean {
		if (browser && readWorkspaceHashRoute(window.location.hash).workspace !== 'chats') return true;
		const currentHashChatId = activeChatStore.getChatIdFromHash();
		const currentStoreChatId = activeChatStore.get();
		const currentChatTarget = currentHashChatId ?? currentStoreChatId;
		return !!currentChatTarget && currentChatTarget !== chatId;
	}

	function skipStaleChatNavigationTarget(chatId: string, source: string): boolean {
		if (!browser || isCurrentChatNavigationTarget(chatId)) return false;
		console.debug(`[+page.svelte] Skipping stale ${source} for chat ${chatId}`);
		return true;
	}

	function teamChatLinkNeedsValidation(chatId: string): boolean {
		const params = browser ? new URLSearchParams(window.location.hash.replace(/^#\/?/, '')) : null;
		const teamId = params?.get('chat-id') === chatId ? params.get('team-id') : null;
		const pendingTeamId = pendingTeamDeepLink?.chatId === chatId ? pendingTeamDeepLink.teamId : null;
		const scopedTeamId = teamId || pendingTeamId;
		return !!scopedTeamId && authorizedTeamDeepLink !== `${chatId}/${scopedTeamId}`;
	}

	type AuthenticatedDraftResponse = {
		draft?: {
			chat_id?: string;
			encrypted_draft_md?: string | null;
			encrypted_draft_preview?: string | null;
			draft_v?: number;
		} | null;
	};

	async function fetchAuthenticatedDraftChat(chatId: string, isCurrent: () => boolean): Promise<Chat | null> {
		try {
			const response = await fetch(getApiEndpoint(`/v1/drafts/${encodeURIComponent(chatId)}`), {
				method: 'GET',
				credentials: 'include'
			});

			if (!response.ok) {
				console.warn(`[+page.svelte] Draft fetch failed for deep-linked chat ${chatId}: ${response.status}`);
				return null;
			}

			const data = (await response.json().catch(() => null)) as AuthenticatedDraftResponse | null;
			const draft = data?.draft;
			if (!isCurrent() || (draft?.chat_id && draft.chat_id !== chatId) ||
				(!draft?.encrypted_draft_md && !draft?.encrypted_draft_preview)) return null;

			const now = Math.floor(Date.now() / 1000);
			const chat: Chat = {
				chat_id: draft.chat_id || chatId,
				encrypted_title: null,
				encrypted_draft_md: draft.encrypted_draft_md ?? null,
				encrypted_draft_preview: draft.encrypted_draft_preview ?? null,
				draft_v: draft.draft_v ?? 0,
				title_v: 0,
				messages_v: 0,
				last_edited_overall_timestamp: now,
				created_at: now,
				updated_at: now,
				unread_count: 0
			};

			const localChat = await chatDB.getRawChat(chatId);
			if (!isCurrent()) return null;
			if (localChat) return localChat;
			await chatDB.addChat(chat, undefined, { isFromSync: true, writeGuard: () => {
				if (!isCurrent()) throw new Error('Draft link scope changed');
			} });
			if (!isCurrent()) return null;
			chatListCache.upsertChat(chat);
			window.dispatchEvent(new CustomEvent(LOCAL_CHAT_LIST_CHANGED_EVENT, { detail: { chat_id: chat.chat_id } }));
			return chat;
		} catch (error) {
			console.warn(`[+page.svelte] Draft fetch recovery failed for deep-linked chat ${chatId}:`, error);
			return null;
		}
	}

	async function waitForLocaleTextStores(): Promise<void> {
		await waitLocale();
		await tick();
		await tick();
		get(translationStore);
	}

	type EdgeSwipeTarget = 'open-chats' | 'close-chats' | 'open-settings' | 'close-settings';

	let edgeSwipeTarget = $state<EdgeSwipeTarget | null>(null);
	let edgeSwipeStartX = 0;
	let edgeSwipeStartY = 0;
	let edgeSwipeProgress = $state(0);
	let edgeSwipeChatOffsetPx = $state(0);
	let edgeSwipeSettingsWidthPx = $state(0);
	let edgeSwipeSettingsOffsetPx = $state(0);
	let edgeSwipeDragging = $state(false);
	let edgeSwipeTouchStartHandler: ((event: TouchEvent) => void) | null = null;
	let edgeSwipeTouchMoveHandler: ((event: TouchEvent) => void) | null = null;
	let edgeSwipeTouchEndHandler: ((event: TouchEvent) => void) | null = null;

	function isPairLoginPending(): boolean {
		if (!browser) return false;

		try {
			return (
				PAIR_LOGIN_HASH_PATTERN.test(window.location.hash) ||
				PAIR_LOGIN_HASH_PATTERN.test(sessionStorage.getItem('pendingDeepLink') ?? '') ||
				get(pendingPairToken) !== null
			);
		} catch (error) {
			console.debug('[+page.svelte] Could not inspect pair login state:', error);
			return false;
		}
	}

	function clampEdgeSwipeProgress(value: number): number {
		return Math.min(1, Math.max(0, value));
	}

	function getSettingsClosedOffsetPx(): number {
		const isRtl = document.documentElement.dir === 'rtl';
		const mobileGapPx = window.innerWidth <= 730 ? 20 : 40;
		return (323 + mobileGapPx) * (isRtl ? -1 : 1);
	}

	function getChatOpenOffsetPx(): number {
		return getSidebarOpenWidthPx(window.innerWidth);
	}

	function openGiftCardRedeemSettings(): void {
		hasAutoOpenedGiftCardRedeemAfterAuth = true;
		settingsDeepLink.set('billing/gift-cards/redeem');
		setTimeout(() => panelState.openSettings(), 100);
	}

	function isTouchDevice(): boolean {
		return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
	}

	function isInsideScrollableHorizontalElement(target: EventTarget | null): boolean {
		let element = target instanceof Element ? target : null;

		while (element && element !== document.body && element !== document.documentElement) {
			const styles = window.getComputedStyle(element);
			const canScrollHorizontally =
				(styles.overflowX === 'auto' || styles.overflowX === 'scroll') &&
				element.scrollWidth > element.clientWidth;

			if (canScrollHorizontally) {
				return true;
			}

			element = element.parentElement;
		}

		return false;
	}

	function resetEdgeSwipe(): void {
		edgeSwipeTarget = null;
		edgeSwipeStartX = 0;
		edgeSwipeStartY = 0;
		edgeSwipeProgress = 0;
		edgeSwipeChatOffsetPx = 0;
		edgeSwipeSettingsWidthPx = 0;
		edgeSwipeSettingsOffsetPx = 0;
		edgeSwipeDragging = false;
	}

	function cancelEdgeSwipe(): void {
		if (edgeSwipeTarget === 'open-chats') {
			panelState.closeChats();
		} else if (edgeSwipeTarget === 'open-settings') {
			closeSettingsMenu();
		}

		resetEdgeSwipe();
	}

	function updateEdgeSwipeProgress(deltaX: number): void {
		const chatOpenOffsetPx = getChatOpenOffsetPx();
		const settingsClosedOffsetPx = getSettingsClosedOffsetPx();
		let progress = 0;

		if (edgeSwipeTarget === 'open-chats') {
			progress = clampEdgeSwipeProgress(deltaX / chatOpenOffsetPx);
		} else if (edgeSwipeTarget === 'close-chats') {
			progress = clampEdgeSwipeProgress(1 + deltaX / chatOpenOffsetPx);
		} else if (edgeSwipeTarget === 'open-settings') {
			progress = clampEdgeSwipeProgress(-deltaX / Math.abs(settingsClosedOffsetPx));
		} else if (edgeSwipeTarget === 'close-settings') {
			progress = clampEdgeSwipeProgress(1 - deltaX / Math.abs(settingsClosedOffsetPx));
		}

		edgeSwipeProgress = progress;
		edgeSwipeChatOffsetPx = chatOpenOffsetPx * progress;
		edgeSwipeSettingsWidthPx = 323 * progress;
		edgeSwipeSettingsOffsetPx = settingsClosedOffsetPx * (1 - progress);
	}

	function closeSettingsMenu(): void {
		settingsMenuVisible.set(false);
		panelState.closeSettings();
	}

	function handleEdgeSwipeStart(event: TouchEvent): void {
		if (!isTouchDevice() || event.touches.length !== 1) {
			resetEdgeSwipe();
			return;
		}

		const touch = event.touches[0];
		const viewportWidth = window.innerWidth;
		edgeSwipeStartX = touch.clientX;
		edgeSwipeStartY = touch.clientY;

		if (isInsideScrollableHorizontalElement(event.target)) {
			resetEdgeSwipe();
			return;
		}

		if (edgeSwipeStartX <= EDGE_SWIPE_START_WIDTH_PX && !$panelState.isActivityHistoryOpen) {
			edgeSwipeTarget = 'open-chats';
			edgeSwipeDragging = true;
			edgeSwipeProgress = 0;
			edgeSwipeChatOffsetPx = 0;
			panelState.closeSettings();
			panelState.openChats();
			return;
		}

		if (
			edgeSwipeStartX >= viewportWidth - EDGE_SWIPE_START_WIDTH_PX &&
			!$panelState.isSettingsOpen
		) {
			edgeSwipeTarget = 'open-settings';
			edgeSwipeDragging = true;
			edgeSwipeProgress = 0;
			edgeSwipeSettingsWidthPx = 0;
			edgeSwipeSettingsOffsetPx = getSettingsClosedOffsetPx();
			panelState.closeChats();
			panelState.openSettings();
			return;
		}

		if ($panelState.isSettingsOpen) {
			edgeSwipeTarget = 'close-settings';
			edgeSwipeDragging = true;
			edgeSwipeProgress = 1;
			edgeSwipeSettingsWidthPx = 323;
			edgeSwipeSettingsOffsetPx = 0;
			return;
		}

		if ($panelState.isActivityHistoryOpen) {
			edgeSwipeTarget = 'close-chats';
			edgeSwipeDragging = true;
			edgeSwipeProgress = 1;
			edgeSwipeChatOffsetPx = getChatOpenOffsetPx();
			return;
		}

		resetEdgeSwipe();
	}

	function handleEdgeSwipeMove(event: TouchEvent): void {
		if (!edgeSwipeTarget || event.touches.length !== 1) {
			return;
		}

		const touch = event.touches[0];
		const deltaX = touch.clientX - edgeSwipeStartX;
		const deltaY = touch.clientY - edgeSwipeStartY;
		const absDeltaY = Math.abs(deltaY);
		const isMostlyHorizontal = Math.abs(deltaX) > absDeltaY * 1.2;

		if (absDeltaY > EDGE_SWIPE_VERTICAL_CANCEL_PX && !isMostlyHorizontal) {
			cancelEdgeSwipe();
			return;
		}

		if (!isMostlyHorizontal && Math.abs(deltaX) < EDGE_SWIPE_OPEN_DISTANCE_PX) {
			return;
		}

		event.preventDefault();
		updateEdgeSwipeProgress(deltaX);
	}

	function handleEdgeSwipeEnd(): void {
		if (!edgeSwipeTarget) {
			resetEdgeSwipe();
			return;
		}

		const shouldComplete = edgeSwipeProgress >= EDGE_SWIPE_COMPLETE_PROGRESS;

		if (edgeSwipeTarget === 'open-chats') {
			if (shouldComplete) {
				panelState.openChats();
			} else {
				panelState.closeChats();
			}
		} else if (edgeSwipeTarget === 'close-chats') {
			if (shouldComplete) {
				panelState.openChats();
			} else {
				panelState.closeChats();
			}
		} else if (edgeSwipeTarget === 'open-settings') {
			if (shouldComplete) {
				panelState.openSettings();
			} else {
				closeSettingsMenu();
			}
		} else if (shouldComplete) {
			panelState.openSettings();
		} else {
			closeSettingsMenu();
		}

		resetEdgeSwipe();
	}

	$effect(() => {
		if (!browser) {
			return;
		}

		if (!$authStore.isAuthenticated) {
			hasAutoOpenedGiftCardRedeemAfterAuth = false;
			return;
		}

		if (hasAutoOpenedGiftCardRedeemAfterAuth || $isInSignupProcess) {
			return;
		}

		const pendingGiftCardCode = getPendingGiftCardRedemptionCode();
		if (!pendingGiftCardCode) {
			return;
		}

		console.debug(
			'[+page.svelte] Authenticated with pending gift-card code, opening redeem settings'
		);
		openGiftCardRedeemSettings();
	});

	// CRITICAL: Reactive effect to watch for signup state changes
	// This handles cases where user profile loads asynchronously after initialize() completes
	// or when user logs in and signup state needs to be detected
	// Must be at top level (not inside onMount) for Svelte 5
	// Use untrack to prevent infinite loops when setting loginInterfaceOpen
	$effect(() => {
		// Only check if user is authenticated and has a last_opened path
		// CRITICAL: Also check that forcedLogoutInProgress is NOT set
		// If forced logout is in progress (master key missing after page reload with stayLoggedIn=false),
		// we should NOT resume signup because the user's session is being cleared
		if (
			authSessionValidated &&
			$authStore.isAuthenticated &&
			$userProfile.last_opened &&
			isSignupPath($userProfile.last_opened) &&
			!$forcedLogoutInProgress
		) {
			// Use untrack to read current state without creating a dependency
			// This prevents infinite loops when we set loginInterfaceOpen or isInSignupProcess
			untrack(() => {
				const currentLoginOpen = $loginInterfaceOpen;
				const currentInSignup = $isInSignupProcess;

				// Ensure signup state is set
				if (!currentInSignup) {
					const step = getStepFromPath($userProfile.last_opened);
					currentSignupStep.set(step);
					isInSignupProcess.set(true);
					console.debug(
						`[+page.svelte] [$effect] Set signup step to: ${step} from last_opened: ${$userProfile.last_opened}`
					);
				}

				// Ensure login interface is open to show signup flow
				// Only set if not already open to prevent infinite loops
				if (!currentLoginOpen) {
					loginInterfaceOpen.set(true);
					console.debug('[+page.svelte] [$effect] Opened login interface to show signup flow');
				}
			});
		}
	});

	// SEO data from translations - use $text() for offline-first PWA compatibility
	// Uses metadata.webapp keys from translations (en.json, de.json, etc.)
	// $text() is reactive and will update when language changes
	// If translations aren't loaded, $text() returns the key itself as fallback
	let activeBrowserChatTitle = $state<string | null>(null);
	let seoTitle = $derived(
		$activeChatStore && activeBrowserChatTitle
			? `${activeBrowserChatTitle} | OpenMates`
			: $text('metadata.webapp.title')
	);
	let seoDescription = $derived($text('metadata.webapp.description'));
	let seoKeywords = $derived($text('metadata.default.keywords'));
	let browserTitleGeneration = 0;
	let chatTitleUpdateHandler: ((event: Event) => void) | null = null;

	function normalizeBrowserChatTitle(title: string | null | undefined): string | null {
		const normalized = title?.trim();
		return normalized ? normalized : null;
	}

	function isStaticPublicChatTarget(chatId: string | null | undefined): boolean {
		return Boolean(chatId && (isPublicChat(chatId) || isExampleChat(chatId)));
	}

	async function chatRequiresAuthentication(chatId: string): Promise<boolean> {
		if (isStaticPublicChatTarget(chatId) || isAnonymousChatId(chatId) ||
			getAllDraftChatIdsWithDrafts().includes(chatId)) return false;
		if (sessionStorage.getItem('openmates_shared_chat_redirect') === chatId) return false;
		// Never reopen IndexedDB while forced logout is deleting it.
		if (get(forcedLogoutInProgress)) return true;
		return !(await getSharedChatKey(chatId).catch(() => null));
	}

	async function replayChatDeepLink(chatId: string): Promise<void> {
		const intent = parseDeepLink(originalChatDeepLinkHash);
		if (intent?.type === 'chat' && intent.data.chatId === chatId) {
			const { messageId, scrollToLatestResponse, embedId, autoplayVideo, teamId } = intent.data;
			await handleChatDeepLink(chatId, messageId, scrollToLatestResponse, embedId, autoplayVideo, teamId);
		} else {
			await handleChatDeepLink(chatId);
		}
	}

	function showChatLinkUnavailable(chatId: string): void {
		if (!isCurrentChatNavigationTarget(chatId)) return;
		// Keep the requested hash/priority so sync cannot fall back to another chat.
		activeChatStore.setWithoutHashUpdate(null);
		notificationStore.error($text('chat.link_unavailable'));
	}

	async function resolveBrowserChatTitle(chatId: string | null): Promise<string | null> {
		if (!browser || !chatId || chatId === NEW_CHAT_SENTINEL) return null;

		if (isPublicChat(chatId)) {
			const publicChat = getPublicChatById(chatId);
			return normalizeBrowserChatTitle(publicChat ? translateDemoChat(publicChat).title : null);
		}

		if (isExampleChat(chatId)) {
			return normalizeBrowserChatTitle(getExampleChat(chatId)?.title);
		}

		const chat = await chatDB.getChat(chatId).catch(() => null);
		if (!chat) return null;

		const plaintextTitle = normalizeBrowserChatTitle(chat.title);
		if (plaintextTitle) return plaintextTitle;

		if (!chat.encrypted_title) return null;

		const chatKey = chatDB.getChatKeyOrNull(chatId);
		if (!chatKey) return null;

		try {
			return normalizeBrowserChatTitle(
				await decryptWithChatKey(chat.encrypted_title, chatKey, {
					chatId,
					fieldName: 'encrypted_title'
				})
			);
		} catch (error) {
			console.warn('[+page.svelte] Failed to decrypt chat title for browser tab:', error);
			return null;
		}
	}

	async function updateBrowserChatTitle(chatId: string | null = $activeChatStore): Promise<void> {
		const generation = ++browserTitleGeneration;
		const title = await resolveBrowserChatTitle(chatId);
		if (generation === browserTitleGeneration && chatId === $activeChatStore) {
			activeBrowserChatTitle = title;
		}
	}

	$effect(() => {
		void updateBrowserChatTitle($activeChatStore);
	});

	// --- Reactive Computations ---

	/**
	 * Handle chat deep linking from URL
	 * Supports both user chats (from IndexedDB) and demo/legal chats (from static data)
	 * After loading, immediately clears the URL to prevent sharing chat history
	 */
	async function prepareTeamChatDeepLink(chatId: string, teamId: string): Promise<boolean> {
		const request = { chatId, teamId };
		const hash = window.location.hash;
		const ownerId = get(userProfile).user_id;
		const currentIntent = () => pendingTeamDeepLink === request &&
			$authStore.isAuthenticated && !get(forcedLogoutInProgress) && ownerId === get(userProfile).user_id;
		pendingTeamDeepLink = request;
		authorizedTeamDeepLink = null;
		if (!$authStore.isAuthenticated) {
			sessionStorage.setItem('pendingDeepLink', window.location.hash);
			loginInterfaceOpen.set(true);
			return false;
		}
		try {
			const scope = getWorkspaceCacheIdentity();
			const currentBeforeSwitch = () => currentIntent() && window.location.hash === hash &&
				scope === getWorkspaceCacheIdentity();
			await cryptoReady;
			if (!currentBeforeSwitch()) return false;
			const team = (await listTeams()).find((candidate) => candidate.team_id === teamId && candidate.status === 'active');
			if (!currentBeforeSwitch()) return false;
			if (!team) throw new Error('Team membership unavailable');
			await getTeamKey(teamId);
			if (!currentBeforeSwitch()) return false;
			// A chat ID alone is not proof of Team scope. This endpoint checks the
			// authenticated membership and chat's hashed Team ID before returning.
			const response = await fetch(getApiEndpoint(
				`/v1/chats/${encodeURIComponent(chatId)}/messages/window?team_id=${encodeURIComponent(teamId)}&limit=1`
			), { credentials: 'include' });
			if (!currentBeforeSwitch()) return false;
			if (!response.ok) throw new Error('Team chat access unavailable');
			if (get(activeTeamId) !== teamId) {
				// ActiveChat clears the previous workspace selection asynchronously.
				// Wait for that reset before selecting a cached Team chat, otherwise
				// its final deselection can erase the deep-link selection.
				const previousChatReset = activeChat?.getCurrentChatId()
					? new Promise<void>((resolve, reject) => {
						const timeout = setTimeout(() => {
							window.removeEventListener('globalChatDeselected', onDeselected);
							reject(new Error('Previous chat did not finish closing'));
						}, 10_000);
						const onDeselected = () => {
							clearTimeout(timeout);
							resolve();
						};
						window.addEventListener('globalChatDeselected', onDeselected, { once: true });
					})
					: null;
				setActiveTeamContext(team);
				if (previousChatReset) await previousChatReset;
			}

			if (!currentIntent() || get(activeTeamId) !== teamId ||
				hasDifferentCurrentChatNavigationTarget(chatId)) return false;
			authorizedTeamDeepLink = `${chatId}/${teamId}`;
			return true;
		} catch (error) {
			if (!currentIntent() || hasDifferentCurrentChatNavigationTarget(chatId)) return false;
			console.warn('[+page.svelte] Team chat link could not be opened:', error);
			notificationStore.error('Team chat could not be opened');
			activeChatStore.setWithoutHashUpdate(null);
			return false;
		} finally {
			if (pendingTeamDeepLink === request) pendingTeamDeepLink = null;
		}
	}

	async function openExampleChatNavigation(
		navigation: NonNullable<typeof pendingExampleChatNavigation>,
		chatSurface: ActiveChat
	): Promise<void> {
		const { chat, messageId, scrollToLatestResponse, embedId, autoplayVideo } = navigation;
		if (!isCurrentChatNavigationTarget(chat.chat_id) ||
			getHashParam(window.location.hash, 'chat-id') !== chat.chat_id) return;
		// Example chats are static; their embed refs are registered during page startup.
		await chatSurface.loadChat(chat, { scrollToLatestResponse, autoplayVideo, messageId });
		if (!isCurrentChatNavigationTarget(chat.chat_id) ||
			getHashParam(window.location.hash, 'chat-id') !== chat.chat_id) return;
		lastLoadedChatId = chat.chat_id;
		window.dispatchEvent(new CustomEvent('globalChatSelected', {
			detail: { chat }, bubbles: true, composed: true
		}));
		if (embedId) await handleEmbedDeepLink(embedId, true, chat.chat_id);
	}

	async function handleChatDeepLink(
		chatId: string,
		messageId?: string | null,
		scrollToLatestResponse?: boolean,
		embedId?: string | null,
		autoplayVideo?: boolean,
		teamId?: string | null
	) {
		recordRecentReplayDiagnostic('route-enter');
		const legalSlug = /^legal-(privacy|terms|imprint)$/.exec(chatId)?.[1];
		if (browser && legalSlug) {
			recordRecentReplayDiagnostic('route-legal');
			const language = new URLSearchParams(window.location.search).get('lang');
			window.location.replace(getPublicLegalUrl(`/legal/${legalSlug}${language ? `?lang=${encodeURIComponent(language)}` : ''}`));
			return;
		}
		// Sync and reload also call this handler directly. Apply the same private
		// auth handoff as the unified router, without attempting a guest DB lookup.
		if (!$authStore.isAuthenticated && (teamId || await chatRequiresAuthentication(chatId))) {
			sessionStorage.setItem('pendingDeepLink', originalChatDeepLinkHash || window.location.hash);
			activeChatStore.setWithoutHashUpdate(null);
			pendingDeepLinkLoginRequested = true;
			return;
		}
		if (teamId && !(await prepareTeamChatDeepLink(chatId, teamId))) return;
		const authenticated = $authStore.isAuthenticated;
		const scope = authenticated ? getWorkspaceCacheIdentity() : null;
		const selectedTeam = get(activeTeamId);
		pendingAuthenticatedDeepLinkCleanup?.();
		pendingAuthenticatedDeepLinkCleanup = null;
		console.debug(
			`[+page.svelte] Handling chat deep link for: ${chatId}${messageId ? `, message: ${messageId}` : ''}${scrollToLatestResponse ? ' (scroll to latest response)' : ''}${embedId ? `, embed: ${embedId}` : ''}${autoplayVideo ? ' (autoplay-video)' : ''}`
		);

		if (browser && hasDifferentCurrentChatNavigationTarget(chatId)) {
			recordRecentReplayDiagnostic('route-stale-target');
			console.debug(`[+page.svelte] Skipping stale chat deep link for: ${chatId}`);
			return;
		}

		// If messageId is provided, set it in the highlight store
		if (messageId) {
			messageHighlightStore.set(messageId);
		}

		// CRITICAL: During initial hash load, always process (store might be initialized from hash but chat not loaded)
		// After initial load, skip if chat is already active in store (prevents unnecessary processing)
		if (
			!isProcessingInitialHash &&
			$activeChatStore === chatId &&
			lastLoadedChatId === chatId &&
			!messageId &&
			!scrollToLatestResponse &&
			!embedId &&
			!autoplayVideo
		) {
			console.debug(
				`[+page.svelte] Chat ${chatId} is already active (not initial load), skipping deep link processing`
			);
			recordRecentReplayDiagnostic('route-already-active');
			return;
		}

		// Update the activeChatStore so the Chats component highlights it when opened
		if (getHashParam(window.location.hash, 'chat-id') === chatId) {
			activeChatStore.setWithoutHashUpdate(chatId);
		} else {
			activeChatStore.setActiveChat(chatId);
		}
		// Publish a validated recent window before the public-chat module lookup and
		// IndexedDB metadata await. The normal route still loads the canonical chat.
		const pendingDraftChat = $authStore.isAuthenticated ? chatListCache.getPendingOrCachedChat(chatId) : null;
		let warmSelectionPending = false;
		if (!messageId && !embedId && !scrollToLatestResponse && !autoplayVideo
			&& !pendingDraftChat?.encrypted_draft_md && !pendingDraftChat?.encrypted_draft_preview) {
			warmSelectionPending = !!activeChat && (activeChat.canContinueRecentChatSelection(chatId)
				|| activeChat.showRecentChatSelection(chatId));
			recordRecentReplayDiagnostic(!activeChat ? 'route-component-absent'
				: warmSelectionPending ? 'route-replay-accepted' : 'route-replay-rejected');
		} else {
			recordRecentReplayDiagnostic(messageId || embedId || scrollToLatestResponse || autoplayVideo
				? 'route-target-options' : pendingDraftChat?.encrypted_draft_md ? 'route-draft-md' : 'route-draft-preview');
		}

		// Check if this is an example chat (hardcoded with embeds)
		if (isExampleChat(chatId)) {
			const exampleChatObj = getExampleChat(chatId);
			if (exampleChatObj) {
				const navigation = { chat: exampleChatObj, messageId, scrollToLatestResponse, embedId, autoplayVideo };
				if (activeChat) await openExampleChatNavigation(navigation, activeChat);
				else pendingExampleChatNavigation = navigation;
				return;
			}
		}

		// Check if this is a demo or legal chat (public chat)
		const { getPublicChatById, convertDemoChatToChat, translateDemoChat } =
			await import('@repo/ui');
		const publicChat = getPublicChatById(chatId);

		if (publicChat) {
			// CRITICAL: For non-authenticated users during initial page load, check if they have
			// existing sessionStorage drafts BEFORE loading the default public chat.
			// Without this, a stale public-chat hash would discard the user's draft on reload.
			// because loadDemoWelcomeChat (which handles draft restoration) is only called from onNoHash.
			if (!$authStore.isAuthenticated && isProcessingInitialHash) {
				const draftChatIds = getAllDraftChatIdsWithDrafts();
				if (draftChatIds.length > 0) {
					console.debug(
						`[+page.svelte] Non-auth user has sessionStorage drafts during initial hash load - redirecting to loadDemoWelcomeChat instead of loading public chat ${chatId}`
					);
					await loadDemoWelcomeChat();
					return;
				}
			}

			// This is a demo or legal chat - load it directly (no need to wait for sync)
			console.debug(`[+page.svelte] Found deep-linked public chat:`, chatId);

			const loadPublicChat = async (retries = 20): Promise<void> => {
				if (activeChat) {
					// Translate and convert to Chat format after the URL locale has reached derived text stores.
					await waitForLocaleTextStores();
					const translatedChat = translateDemoChat(publicChat);
					const chat = convertDemoChatToChat(translatedChat);

					await activeChat.loadChat(chat, { scrollToLatestResponse, autoplayVideo, messageId });
					lastLoadedChatId = chat.chat_id;

					// Dispatch globalChatSelected event so Chats.svelte highlights the chat
					const globalChatSelectedEvent = new CustomEvent('globalChatSelected', {
						detail: { chat },
						bubbles: true,
						composed: true
					});
					window.dispatchEvent(globalChatSelectedEvent);
					console.debug(
						`[+page.svelte] Dispatched globalChatSelected for deep-linked public chat:`,
						chatId
					);

					// Keep the URL hash so users can share/bookmark the chat
					// The activeChatStore.setActiveChat() call above already updated the hash

					// If a combined hash included an embed ID, open it in fullscreen after loading the chat
					if (embedId) {
						console.debug(
							`[+page.svelte] Opening embed ${embedId} after loading public chat ${chatId}`
						);
						await handleEmbedDeepLink(embedId, true);
					}
					return;
				} else if (retries > 0) {
					const delay = retries > 10 ? 50 : 100;
					await new Promise((resolve) => setTimeout(resolve, delay));
					return loadPublicChat(retries - 1);
				} else if (await waitForActiveChatSurface()) {
					if (hasDifferentCurrentChatNavigationTarget(chatId)) return;
					return loadPublicChat(0);
				} else {
					console.error(
						`[+page.svelte] activeChat component not ready for deep-linked public chat`
					);
				}
			};

			await loadPublicChat();
			return;
		}

		// CRITICAL: For non-authenticated users, check if this is a sessionStorage-only draft chat
		// These are new chats that exist only in sessionStorage (not IndexedDB) - created when user types in a new chat
		// Without this check, navigating to a draft chat would fail and fall back to the default chat
		if (!$authStore.isAuthenticated) {
			if (isAnonymousChatId(chatId)) {
				const loadAnonymousChat = async (retries = 20): Promise<void> => {
					const anonymousChat = await anonymousChatStorage.getChat(chatId);
					if (!anonymousChat) {
						if (retries > 0) {
							const delay = retries > 15 ? 50 : retries > 10 ? 100 : 200;
							console.debug(
								`[+page.svelte] Anonymous chat ${chatId} not found yet, retrying in ${delay}ms (${retries} retries left)`
							);
							await new Promise((resolve) => setTimeout(resolve, delay));
							return loadAnonymousChat(retries - 1);
						}

						console.warn(
							`[+page.svelte] Anonymous chat ${chatId} not found after retries; loading session shell`
						);
						const anonymousShellChat = createAnonymousReloadChat(chatId);
						if (activeChat) {
							await activeChat.loadChat(anonymousShellChat, { scrollToLatestResponse, messageId });
							lastLoadedChatId = anonymousShellChat.chat_id;

							const globalChatSelectedEvent = new CustomEvent('globalChatSelected', {
								detail: { chat: anonymousShellChat },
								bubbles: true,
								composed: true
							});
							window.dispatchEvent(globalChatSelectedEvent);

							if (embedId) {
								await handleEmbedDeepLink(embedId, true);
							}
							return;
						}

						console.error(`[+page.svelte] activeChat component not ready for anonymous shell`);
						return;
					}

					if (activeChat) {
						console.debug(`[+page.svelte] Found anonymous chat for non-auth deep link:`, chatId);
						await activeChat.loadChat(anonymousChat, { scrollToLatestResponse, messageId });
						lastLoadedChatId = anonymousChat.chat_id;

						const globalChatSelectedEvent = new CustomEvent('globalChatSelected', {
							detail: { chat: anonymousChat },
							bubbles: true,
							composed: true
						});
						window.dispatchEvent(globalChatSelectedEvent);

						if (embedId) {
							await handleEmbedDeepLink(embedId, true);
						}
						return;
					} else if (retries > 0) {
						const delay = retries > 10 ? 50 : 100;
						await new Promise((resolve) => setTimeout(resolve, delay));
						return loadAnonymousChat(retries - 1);
					} else if (await waitForActiveChatSurface()) {
						if (hasDifferentCurrentChatNavigationTarget(chatId)) return;
						return loadAnonymousChat(0);
					} else {
						console.error(`[+page.svelte] activeChat component not ready for anonymous chat`);
					}
				};

				await loadAnonymousChat();
				return;
			}

			const sessionDraft = loadSessionStorageDraft(chatId);
			if (sessionDraft) {
				console.debug(`[+page.svelte] Found sessionStorage draft for non-auth user:`, chatId);

				// Create a virtual chat object for this sessionStorage-only draft
				const now = Math.floor(Date.now() / 1000);
				const virtualChat: Chat = {
					chat_id: chatId,
					encrypted_title: null,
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

				const loadSessionStorageChat = async (retries = 20): Promise<void> => {
					if (activeChat) {
						await activeChat.loadChat(virtualChat, { scrollToLatestResponse, messageId });
						lastLoadedChatId = virtualChat.chat_id;

						// Dispatch globalChatSelected event so Chats.svelte highlights the chat
						const globalChatSelectedEvent = new CustomEvent('globalChatSelected', {
							detail: { chat: virtualChat },
							bubbles: true,
							composed: true
						});
						window.dispatchEvent(globalChatSelectedEvent);
						console.debug(
							`[+page.svelte] Dispatched globalChatSelected for sessionStorage draft chat:`,
							chatId
						);

						// If a combined hash included an embed ID, open it in fullscreen
						if (embedId) {
							console.debug(
								`[+page.svelte] Opening embed ${embedId} after loading sessionStorage chat ${chatId}`
							);
							await handleEmbedDeepLink(embedId, true);
						}
						return;
					} else if (retries > 0) {
						const delay = retries > 10 ? 50 : 100;
						await new Promise((resolve) => setTimeout(resolve, delay));
						return loadSessionStorageChat(retries - 1);
					} else if (await waitForActiveChatSurface()) {
						if (hasDifferentCurrentChatNavigationTarget(chatId)) return;
						return loadSessionStorageChat(0);
					} else {
						console.error(`[+page.svelte] activeChat component not ready for sessionStorage draft`);
					}
				};

				await loadSessionStorageChat();
				return;
			}
		}

		const resolveSavedHeader = authenticated && SAVED_CHAT_ID.test(chatId)
			&& sessionStorage.getItem('openmates_shared_chat_redirect') !== chatId;
		const isCurrent = () => isCurrentChatNavigationTarget(chatId) &&
			(!authenticated || ($authStore.isAuthenticated && !get(forcedLogoutInProgress) &&
				scope === getWorkspaceCacheIdentity()));
		let selectedHeaderRequested = false;
		let draftRequested = false;
		let serverClassifiedSaved = false;
		const loadChatFromIndexedDB = async (retries = 20): Promise<void> => {
			if (!isCurrent()) return;

			try {
				if (authenticated) await cryptoReady;
				if (!isCurrent()) return;
				const cachedDraftChat = $authStore.isAuthenticated
					? chatListCache.getPendingOrCachedChat(chatId)
					: null;
				if ((cachedDraftChat?.team_id ?? null) === selectedTeam &&
					(cachedDraftChat?.encrypted_draft_md || cachedDraftChat?.encrypted_draft_preview)) {
					console.debug(`[+page.svelte] Loading cached encrypted draft chat directly: ${chatId}`);
					if (activeChat) {
						if (skipStaleChatNavigationTarget(chatId, 'cached draft deep-link load')) return;
						if (warmSelectionPending && !activeChat.canContinueRecentChatSelection(chatId)) return;
						await activeChat.loadChat(cachedDraftChat, { scrollToLatestResponse, messageId });
						if (!isCurrent()) return;
						lastLoadedChatId = cachedDraftChat.chat_id;

						window.dispatchEvent(
							new CustomEvent('globalChatSelected', {
								detail: { chat: cachedDraftChat },
								bubbles: true,
								composed: true
							})
						);

						if (embedId) {
							await handleEmbedDeepLink(embedId, true);
						}
						return;
					}

					if (retries > 0) {
						const delay = retries > 10 ? 50 : 100;
						await new Promise((resolve) => setTimeout(resolve, delay));
						return loadChatFromIndexedDB(retries - 1);
					}
				}

				await chatDB.init(); // Ensure DB is initialized
				if (!isCurrent()) return;
				let chat = authenticated
					? await chatDB.getRawChat(chatId).catch(() => null)
					: await chatDB.getChat(chatId);
				if (!isCurrent()) return;
				if (authenticated) {
					chat = mergeCachedDraftFields(chat, chatId);
					if (chat && (chat.team_id ?? null) !== selectedTeam) chat = null;
					if (!chat && resolveSavedHeader && !selectedHeaderRequested) {
						selectedHeaderRequested = true;
						const classified = await chatSyncService.hydrateSidebarChats([chatId], {
							isCurrent, allowMissing: selectedTeam === null
						});
						if (!isCurrent()) return;
						serverClassifiedSaved = classified.has(chatId);
						chat = mergeCachedDraftFields(await chatDB.getRawChat(chatId), chatId);
						if (chat && (chat.team_id ?? null) !== selectedTeam) chat = null;
					}
					if (!isCurrent()) return;
					if (!chat && selectedTeam === null && !draftRequested) {
						draftRequested = true;
						chat = await fetchAuthenticatedDraftChat(chatId, isCurrent);
					}
				}
				if (!isCurrent()) return;

				if (chat) {
					console.debug(`[+page.svelte] Found deep-linked chat in IndexedDB:`, chat.chat_id);

					// Load the chat if activeChat component is ready
					if (activeChat) {
						if (skipStaleChatNavigationTarget(chatId, 'deep-linked IndexedDB chat load')) return;
						if (warmSelectionPending && !activeChat.canContinueRecentChatSelection(chatId)) return;
						await activeChat.loadChat(chat, { scrollToLatestResponse, messageId, serverClassifiedSaved });
						if (!isCurrent()) return;
						lastLoadedChatId = chat.chat_id;

						// Dispatch globalChatSelected event so Chats.svelte highlights the chat
						const globalChatSelectedEvent = new CustomEvent('globalChatSelected', {
							detail: { chat },
							bubbles: true,
							composed: true
						});
						window.dispatchEvent(globalChatSelectedEvent);
						console.debug(
							`[+page.svelte] Dispatched globalChatSelected for deep-linked chat:`,
							chat.chat_id
						);

						// Keep the URL hash so users can share/bookmark the chat
						// The activeChatStore.setActiveChat() call above already updated the hash

						// If a combined hash included an embed ID, open it in fullscreen after the chat loads
						if (embedId) {
							console.debug(
								`[+page.svelte] Opening embed ${embedId} after loading chat ${chatId} from IndexedDB`
							);
							await handleEmbedDeepLink(embedId, true);
						}
						return; // Success - exit
					} else if (retries > 0) {
						// If activeChat isn't ready yet, wait a bit and retry
						const delay = retries > 10 ? 50 : 100;
						await new Promise((resolve) => setTimeout(resolve, delay));
						return loadChatFromIndexedDB(retries - 1);
					} else if (await waitForActiveChatSurface()) {
						if (!isCurrent()) return;
						return loadChatFromIndexedDB(0);
					} else {
						console.warn(
							`[+page.svelte] activeChat component not ready for deep link after retries`
						);
					}
				} else {
					// Chat not found in IndexedDB
					if ($authStore.isAuthenticated) {
						// Sync can already be marked complete before a just-created cross-device
						// chat reaches this tab. Keep the hash target alive briefly instead of
						// leaving ActiveChat unloaded while later message events are ignored.
						if (retries > 0) {
							const delay = retries > 15 ? 50 : retries > 10 ? 100 : 200;
							console.debug(
								`[+page.svelte] Chat ${chatId} not found in IndexedDB (auth), retrying in ${delay}ms (${retries} retries left)`
							);
							await new Promise((resolve) => setTimeout(resolve, delay));
							return loadChatFromIndexedDB(retries - 1);
						}
						console.warn(
							`[+page.svelte] Chat ${chatId} not found in IndexedDB after retries (authenticated user)`
						);
						showChatLinkUnavailable(chatId);
					} else {
						// For non-auth users, retry a few times before giving up
						// CRITICAL: Shared chats are stored in IndexedDB by the share page, but there
						// may be a race condition where the transaction hasn't fully committed yet.
						// Retry with exponential backoff to handle this timing issue.
						if (retries > 0) {
							const delay = retries > 15 ? 50 : retries > 10 ? 100 : 200;
							console.debug(
								`[+page.svelte] Chat ${chatId} not found in IndexedDB (non-auth), retrying in ${delay}ms (${retries} retries left)`
							);
							await new Promise((resolve) => setTimeout(resolve, delay));
							return loadChatFromIndexedDB(retries - 1);
						} else {
							// After all retries, give up - chat truly doesn't exist
							console.warn(
								`[+page.svelte] Chat ${chatId} not found in IndexedDB after retries (non-auth user)`
							);
							showChatLinkUnavailable(chatId);
						}
					}
				}
			} catch (error) {
				if (!isCurrent()) return;
				console.error(`[+page.svelte] Error loading deep-linked chat:`, error);
				showChatLinkUnavailable(chatId);
			}
		};

		// For non-authenticated users, try loading immediately (shared chats are already in IndexedDB)
		if (!$authStore.isAuthenticated) {
			console.debug(
				`[+page.svelte] Non-auth user - loading shared chat immediately from IndexedDB: ${chatId}`
			);
			await loadChatFromIndexedDB();
		} else if (resolveSavedHeader) {
			// An authorized bounded lookup can open the selected saved chat
			// while the rest of the account is still synchronizing.
			await loadChatFromIndexedDB();
		} else {
			// Legacy authenticated link shapes still wait for phased sync to complete before loading
			// the chat. The phased sync (Phase 2+) is responsible for decrypting and caching
			// chat keys in IndexedDB. If we call loadChat() before that, ActiveChat.loadChat()
			// will call resetChatHeaderState() (clearing title/category) and then fail to
			// decrypt the title/category because the chat key isn't cached yet — leaving the
			// header blank and the title as '' indefinitely.
			//
			// IMPORTANT: Do NOT use a timeout fallback here. A premature load (even 1s after
			// page load) may still beat Phase 2, causing the exact race condition we're fixing.
			// Instead, check if sync has already completed (e.g., navigating from another page
			// within the same session) and either load immediately or wait for the event.
			const syncState = get(phasedSyncState);
			if (syncState.initialSyncCompleted) {
				// Sync already done in this session — load immediately
				console.debug(
					`[+page.svelte] Phased sync already complete, loading deep-linked chat immediately: ${chatId}`
				);
				await loadChatFromIndexedDB();
			} else {
				// Sync not yet complete — register event listener and wait
				// Prefer the sync-complete event. If backend cache rewarming stays unprimed,
				// a bounded fallback can safely load chats that already exist locally once
				// cryptoReady has loaded IndexedDB keys.
				let authDeepLinkFallbackTimeout: number | null = null;
				let authDeepLinkLoadStarted = false;
				let authDeepLinkCancelled = false;
				const clearDeepLinkWaiters = () => {
					authDeepLinkCancelled = true;
					chatSyncService.removeEventListener('phasedSyncComplete', handlePhasedSyncComplete);
					if (authDeepLinkFallbackTimeout !== null) {
						window.clearTimeout(authDeepLinkFallbackTimeout);
						authDeepLinkFallbackTimeout = null;
					}
					if (pendingAuthenticatedDeepLinkCleanup === clearDeepLinkWaiters) {
						pendingAuthenticatedDeepLinkCleanup = null;
					}
				};
				const loadAuthDeepLinkOnce = async (source: string) => {
					if (authDeepLinkCancelled || authDeepLinkLoadStarted) return;
					authDeepLinkLoadStarted = true;
					console.debug(`[+page.svelte] Loading authenticated deep-linked chat from ${source}: ${chatId}`);
					try {
						await loadChatFromIndexedDB();
					} finally {
						clearDeepLinkWaiters();
					}
				};
				pendingAuthenticatedDeepLinkCleanup = clearDeepLinkWaiters;
				const handlePhasedSyncComplete = async () => {
					if (skipStaleChatNavigationTarget(chatId, 'phased-sync deep-link load')) {
						clearDeepLinkWaiters();
						return;
					}

					// Guard: if the user switched to a different chat while waiting for sync,
					// don't force them back to the deep-linked chat. This prevents the bug where
					// reloading a tab with chat A open and quickly switching to chat B would
					// cause chat A to re-open a few seconds later when sync completes.
					if (!phasedSyncState.canAutoNavigate()) {
						console.debug(
							`[+page.svelte] Phased sync complete, but user made explicit choice — skipping deep link load for: ${chatId}`
						);
						clearDeepLinkWaiters();
						return;
					}
					await loadAuthDeepLinkOnce('completed phased sync');
				};
				chatSyncService.addEventListener('phasedSyncComplete', handlePhasedSyncComplete);

				void (async () => {
					try {
						await cryptoReady;
						if (authDeepLinkCancelled) return;
						if (activeChatStore.getChatIdFromHash() !== chatId) {
							clearDeepLinkWaiters();
							return;
						}
						await chatDB.init();
						const localChat =
							mergeCachedDraftFields(await chatDB.getRawChat(chatId).catch(() => null), chatId) ??
							(await chatDB.getChat(chatId));
						if (localChat) await loadAuthDeepLinkOnce('local encrypted cache');
					} catch (error) {
						console.warn(`[+page.svelte] Immediate local auth deep-link load failed for ${chatId}:`, error);
					}
				})();

				authDeepLinkFallbackTimeout = window.setTimeout(() => {
					void (async () => {
						try {
							await cryptoReady;
							if (activeChatStore.getChatIdFromHash() !== chatId) {
								console.debug(
									`[+page.svelte] Auth deep-link fallback skipped because hash changed for: ${chatId}`
								);
								clearDeepLinkWaiters();
								return;
							}

							await chatDB.init();
							const localChat =
								mergeCachedDraftFields(await chatDB.getRawChat(chatId).catch(() => null), chatId) ??
								(await chatDB.getChat(chatId));
							if (!localChat) {
								console.debug(
									`[+page.svelte] Auth deep-link fallback found no local chat for: ${chatId}`
								);
								// Keep listening: a slow initial sync can still deliver the target.
								showChatLinkUnavailable(chatId);
								return;
							}

							await loadAuthDeepLinkOnce('bounded sync-wait fallback');
						} catch (error) {
							console.warn(`[+page.svelte] Auth deep-link fallback failed for ${chatId}:`, error);
							clearDeepLinkWaiters();
						}
					})();
				}, AUTH_DEEP_LINK_LOCAL_FALLBACK_DELAY_MS);
			}
		}
	}

	$effect(() => {
		const activeChatComponent = activeChat;
		const storeChatId = $activeChatStore;
		const hashChatId = activeChatStore.getChatIdFromHash();
		const activeChatId = isAnonymousChatId(storeChatId) ? storeChatId : hashChatId;
		if (!activeChatComponent || !isAnonymousChatId(activeChatId) || anonymousHashRecoveryChatId === activeChatId) {
			return;
		}

		anonymousHashRecoveryChatId = activeChatId;
		void (async () => {
			for (let attempt = 0; attempt < 100; attempt += 1) {
				const anonymousChat = await anonymousChatStorage.getChat(activeChatId).catch(() => null);
				if (anonymousChat) {
					activeChatComponent.loadChat(anonymousChat);
					lastLoadedChatId = anonymousChat.chat_id;
					window.dispatchEvent(
						new CustomEvent('globalChatSelected', {
							detail: { chat: anonymousChat },
							bubbles: true,
							composed: true
						})
					);
					return;
				}

				await new Promise((resolve) => setTimeout(resolve, 100));
			}

			const anonymousShellChat = createAnonymousReloadChat(activeChatId);
			activeChatComponent.loadChat(anonymousShellChat);
			lastLoadedChatId = anonymousShellChat.chat_id;
		})();
	});

	$effect(() => {
		const activeChatComponent = activeChat;
		const storeChatId = $activeChatStore;
		// With the Rust core the address bar follows a selection asynchronously; look again once it
		// has settled, because a kept hash (Workflow handoff) is only readable then.
		void $activeChatUrlRevision;
		const hashChatId = activeChatStore.getChatIdFromHash();
		const activeChatId = storeChatId || hashChatId;
		if (
			!activeChatComponent ||
			!$authStore.isAuthenticated ||
			$forcedLogoutInProgress ||
			!activeChatId ||
			teamChatLinkNeedsValidation(activeChatId) ||
			(hashChatId === activeChatId && SAVED_CHAT_ID.test(activeChatId)) ||
			isStaticPublicChatTarget(activeChatId) ||
			isAnonymousChatId(activeChatId) ||
			lastLoadedChatId === activeChatId ||
			untrack(() => activeChatComponent.getCurrentChatId()) === activeChatId ||
			authenticatedHashRecoveryChatId === activeChatId
		) {
			return;
		}

		authenticatedHashRecoveryChatId = activeChatId;
		const scope = getWorkspaceCacheIdentity();
		const isCurrent = () => $authStore.isAuthenticated && !get(forcedLogoutInProgress) &&
			getWorkspaceCacheIdentity() === scope && isCurrentChatNavigationTarget(activeChatId);
		void (async () => {
			try {
				await cryptoReady;
				if (get(forcedLogoutInProgress) || !$authStore.isAuthenticated) return;
				await chatDB.init();
				const rawChat = await chatDB.getRawChat(activeChatId).catch(() => null);
				let chat = mergeCachedDraftFields(rawChat, activeChatId);
				if (!chat) {
					chat = await chatDB.getChat(activeChatId).catch(() => null);
					chat = mergeCachedDraftFields(chat, activeChatId);
				}
				if (!chat && isCurrent() && get(activeTeamId) === null) chat = await fetchAuthenticatedDraftChat(activeChatId, isCurrent);

				if (!isCurrent()) {
					console.debug(`[+page.svelte] Skipping stale authenticated hash/store recovery: ${activeChatId}`);
					return;
				}

				// A local draft may have been adopted while the IndexedDB read was
				// pending. Its live editor is already authoritative for this ID.
				if (!chat || lastLoadedChatId === activeChatId || activeChatComponent.getCurrentChatId() === activeChatId) return;
				console.debug(`[+page.svelte] Recovering authenticated active chat from hash/store: ${activeChatId}`);
				await replayChatDeepLink(activeChatId);
			} catch (error) {
				console.warn(`[+page.svelte] Authenticated hash/store chat recovery failed for ${activeChatId}:`, error);
			} finally {
				authenticatedHashRecoveryChatId = null;
			}
		})();
	});

	/**
	 * Handle embed deep linking from URL
	 * Opens the embed in fullscreen mode when #embed-id={embedId} is in the URL
	 */
	async function handleEmbedDeepLink(embedId: string, hasChatContext = false, owningChatId?: string) {
		console.debug(`[+page.svelte] Handling embed deep link for: ${embedId}`);
		const sourceChatId = hasChatContext ? (owningChatId ?? $activeChatStore) : null;
		const exampleChatId = sourceChatId && isExampleChat(sourceChatId) ? sourceChatId : null;
		const generation = ++embedDeepLinkGeneration;
		let expectedHash = window.location.hash;
		const isCurrent = () => generation === embedDeepLinkGeneration && window.location.hash === expectedHash &&
			(!sourceChatId || (isCurrentChatNavigationTarget(sourceChatId) && $activeChatStore === sourceChatId));
		if (sourceChatId && !isStaticPublicChatTarget(sourceChatId)) {
			// Startup calls this before it validates auth. Let onMount finish its
			// existing auth barrier before starting owner-scoped ciphertext reads.
			if (!authSessionValidated) {
				pendingBootstrapEmbedLink = { embedId, chatId: sourceChatId, hash: expectedHash };
				return;
			}
			await waitForDeepLinkedEmbed(embedId, sourceChatId, isCurrent);
			if (!isCurrent()) return;
		}

		let targetEmbedId = embedId;
		let focusChildEmbedId: string | undefined;
		try {
			const { resolveEmbedFullscreenTarget, resolveExampleFullscreenTarget } = await import('@repo/ui');
			if (!isCurrent()) return;
			const resolvedTarget = await resolveEmbedFullscreenTarget(embedId, {
				exampleResolver: exampleChatId ? (id) => resolveExampleFullscreenTarget(id, exampleChatId) : undefined,
				exampleOnly: !!exampleChatId,
			});
			targetEmbedId = resolvedTarget.targetEmbedId;
			focusChildEmbedId = resolvedTarget.focusChildEmbedId;
		} catch (error) {
			console.debug('[+page.svelte] Fullscreen target resolution skipped:', error);
		}
		if (!isCurrent()) return;

		// Mark that a deep link was processed
		deepLinkProcessed = true;

		// Update the canonical fullscreen route so the URL hash is set
		// NOTE: This is a programmatic change; hashchange handler must ignore embed hash updates.
		setCanonicalFullscreenRoute(targetEmbedId, {
			chatId: sourceChatId,
			origin: 'hash'
		});
		// Accept this request's own child-to-parent rewrite; later navigation
		// still invalidates it before the delayed fullscreen dispatch.
		expectedHash = window.location.hash;

		// Wait a bit for ActiveChat component to be ready and register event listeners
		// This ensures the embedfullscreen event listener is registered
		await new Promise((resolve) => setTimeout(resolve, 300));
		if (!isCurrent()) return;

		const openMatesEvent = getOpenMatesEventBySlug(embedId);
		if (openMatesEvent) {
			dispatchEmbedFullscreen({
				embedId: openMatesEvent.embed_id,
				embedType: 'events-event',
				hasChatContext,
				sourceChatId,
				embedData: {
					embed_id: openMatesEvent.embed_id,
					type: 'events-event',
					status: 'finished'
				},
				decodedContent: openMatesEvent,
				attrs: {}
			});
			return;
		}

		console.debug(
			'[+page.svelte] Dispatching embedfullscreen event for deep-linked embed:',
			targetEmbedId
		);
		dispatchEmbedFullscreen({
			embedId: targetEmbedId,
			hasChatContext,
			sourceChatId,
			focusChildEmbedId,
			// Let handleEmbedFullscreen load and decode the embed content
			embedData: null,
			decodedContent: null,
			// Use a placeholder type; ActiveChat will infer the real embed type from the stored embed.
			embedType: 'app-skill-use',
			attrs: null
		});
	}

	/**
	 * Handler for sync completion - loads chat based on priority:
	 * 1. URL hash chat (if present)
	 * 2. Last opened chat (if no hash)
	 * 3. New-chat welcome screen
	 *
	 * This implements the "Auto-Open Logic" from sync.md Phase 1 requirements
	 *
	 * IMPORTANT: This function is only called on login (when sync completes after authentication).
	 * On tab reload, we load from IndexedDB directly (see instant load logic below).
	 */
	async function handleSyncCompleteAndLoadChat() {
		console.debug('[+page.svelte] Sync event received, checking what chat to load...');
		// Interactive login publishes optimistic auth before its final UI cleanup.
		// The existing post-login event owns replay of its saved destination.
		if (pendingDeepLinkLoginRequested) return;

		// CRITICAL: Check if we can auto-navigate
		// If user has made an explicit choice (clicked on a chat or new chat), don't override
		// If initial chat was already loaded, don't override
		if (!phasedSyncState.canAutoNavigate()) {
			console.debug(
				'[+page.svelte] Skipping sync auto-load: user made explicit choice or initial chat already loaded'
			);
			return;
		}

		// PRIORITY 1: URL hash chat has absolute priority
		// Use originalHashChatId if available (stored at start of onMount), otherwise check current hash
		// This prevents issues where welcome chat loading overwrote the hash
		let hashChatIdToLoad: string | null = null;
		if (typeof originalHashChatId !== 'undefined' && originalHashChatId !== null) {
			// Use original hash (read before anything could modify it)
			hashChatIdToLoad = originalHashChatId;
			console.debug(
				'[+page.svelte] Using ORIGINAL hash chat ID from start of onMount:',
				hashChatIdToLoad
			);
		} else if (browser) {
			// Fallback: check current hash (might have been modified)
			hashChatIdToLoad = readWorkspaceHashRoute(window.location.hash).workspace === 'chats'
				? getHashParam(window.location.hash, 'chat-id')
				: null;
			console.debug('[+page.svelte] Using CURRENT hash chat ID (fallback):', hashChatIdToLoad);
		}

		// OPE-215: Skip public chats as hash overrides for
		// authenticated users. These get into the hash when: (a) forced logout sets it during
		// missing-master-key cleanup, or (b) non-auth welcome chat sets it before the user logs in.
		// After login, the user should land on their last-opened chat, not the demo.
		// EXCEPTION: Newsletter chats are always intentional deep links (from email CTAs) — never skip them.
		if (hashChatIdToLoad && isPublicChat(hashChatIdToLoad) && !isNewsletterChat(hashChatIdToLoad) && $authStore.isAuthenticated) {
			console.debug(
				'[+page.svelte] Skipping public/demo chat hash override for authenticated user:',
				hashChatIdToLoad
			);
			hashChatIdToLoad = null;
		}

		if (hashChatIdToLoad && teamChatLinkNeedsValidation(hashChatIdToLoad)) return;
		if (hashChatIdToLoad) {
			console.debug(
				'[+page.svelte] URL hash contains chat ID, loading hash chat (priority 1):',
				hashChatIdToLoad
			);
			await replayChatDeepLink(hashChatIdToLoad);
			return; // Don't load last opened chat or default
		}

		// PRIORITY 2: Last opened chat (only if no hash)
		await handleSyncCompleteAndLoadLastChat();
	}

	/**
	 * Handler for sync completion - automatically loads the last opened chat
	 * This implements the "Auto-Open Logic" from sync.md Phase 1 requirements
	 *
	 * IMPORTANT: This function is only called on login (when sync completes after authentication).
	 * On tab reload, we load from IndexedDB directly (see instant load logic below).
	 *
	 * PRIORITY SYSTEM:
	 * 1. Skip if last_opened is a signup step (priority 1 already handled)
	 * 2. Skip if hash is a chat (priority 2 - hash chat takes precedence)
	 * 3. Load last_opened chat if hash is settings (priority 3) or no hash
	 *
	 * OPTIMIZATION: Check if chat is already loaded to avoid duplicate loads
	 * Only loads if chat exists in IndexedDB but isn't currently displayed
	 */
	async function handleSyncCompleteAndLoadLastChat() {
		console.debug('[+page.svelte] Loading last opened chat (checking priority system)...');

		// PRIORITY 1: Skip if last_opened is a signup step (already handled with priority 1)
		const lastOpenedChatId = $userProfile.last_opened;
		if (lastOpenedChatId && isSignupPath(lastOpenedChatId)) {
			console.debug(
				'[+page.svelte] [PRIORITY 1] Skipping last_opened chat - it is a signup step (already handled)'
			);
			return;
		}

		// PRIORITY 2: Skip if hash is a chat (hash chat takes precedence)
		// OPE-215: Don't skip for public/demo chats when user is authenticated — those are
		// just defaults from the non-auth state, not intentional deep links.
		// Exception: newsletter chats are always intentional deep links (email CTAs) — never skip them.
		if (originalHashChatId && !(isPublicChat(originalHashChatId) && !isNewsletterChat(originalHashChatId) && $authStore.isAuthenticated)) {
			console.debug(
				'[+page.svelte] [PRIORITY 2] Skipping last_opened chat - hash chat has priority:',
				originalHashChatId
			);
			return;
		}

		// PRIORITY 3: Check if hash is settings - if so, we load last_opened chat after settings
		const currentHash = browser ? window.location.hash : '';
		const { parseDeepLink } = await import('@repo/ui');
		const parsed = currentHash ? parseDeepLink(currentHash) : null;
		const isSettingsHash = parsed?.type === 'settings';

		// Only load last_opened chat if:
		// - No hash in URL, OR
		// - Hash is settings (priority 3: settings first, then last_opened chat)
		if (currentHash && !isSettingsHash) {
			console.debug(
				'[+page.svelte] [PRIORITY 2] Skipping last_opened chat - hash is not settings:',
				currentHash
			);
			return;
		}

		if (!lastOpenedChatId) {
			console.debug(
				'[+page.svelte] No last opened chat in user profile (from server) - will load default chat'
			);
			// Don't return - continue to load default chat below
		}

		// Try to load last opened chat if it exists
		if (lastOpenedChatId) {
			// Handle "new chat window" case - this is not a real chat ID
			if (lastOpenedChatId === '/chat/new' || lastOpenedChatId === 'new') {
				console.debug('[+page.svelte] Last opened is new chat window, clearing active chat');
				// Clear active chat to show new chat window
				// The ActiveChat component will show the new chat interface when no chat is selected
				activeChatStore.clearActiveChat();
				return; // Don't load default chat
			}

			// Skip if this chat is already loaded (active chat store matches)
			if ($activeChatStore === lastOpenedChatId) {
				console.debug('[+page.svelte] Last opened chat already loaded, skipping');
				return; // Already loaded, don't load default
			}

			// DON'T directly load the last opened chat here.
			// Instead, show the new chat welcome screen and let ActiveChat.svelte's
			// $effect query IndexedDB for the most recent chat to show the
			// "Continue where you left off" resume card. This avoids timing issues
			// with Phase 1 sync and gives the user the choice to resume or start fresh.
			console.debug(
				'[+page.svelte] Last opened chat found, deferring to "Resume last chat?" UI:',
				lastOpenedChatId
			);
			// Keep the new chat welcome screen visible (don't set active chat)
			activeChatStore.clearActiveChat();
			return; // ActiveChat $effect will find and display the resume card
		}

		// PRIORITY 3: Default chat (only if no last opened chat was loaded).
		// Fresh no-hash sessions now stay on the new-chat welcome screen for both
		// authenticated and guest users; intro/demo chats remain explicit card links.
		if (!$activeChatStore && activeChat) {
			console.debug('[+page.svelte] No last opened chat, showing new chat welcome screen');
			activeChatStore.clearActiveChat();
		}
	}

	// Login state management happens through components now
	// Login overlay feature was removed as incomplete implementation

	// --- Lifecycle ---
	// Define handlers outside onMount so they're accessible for cleanup
	let handleWebSocketAuthError: (() => Promise<void>) | null = null;
	let handleAdminStatusUpdate: ((payload: { is_admin: boolean }) => void) | null = null;
	let handlePaymentCompleted:
		| ((payload: { order_id: string; credits_purchased: number; current_credits: number }) => void)
		| null = null;
	let handlePaymentFailed: ((payload: { order_id: string; message: string }) => void) | null = null;
	let wasInSignupProcessAtMount = false;

	/**
	 * Check if a settings deep link requires authentication
	 * Some settings (like app_store, interface) are public and don't require authentication
	 * Others (like billing, account, security) require authentication
	 * @param settingsPath The settings path (e.g., '/billing/invoices/.../refund' or '/app_store')
	 * @returns true if authentication is required, false otherwise
	 */
	function requiresAuthentication(settingsPath: string): boolean {
		// Public settings that don't require authentication
		const publicSettings = [
			'app_store',
			'appstore', // Alias
			'ai', // AI settings (models, pricing, providers — browse for non-auth users)
			'pricing', // Pricing overview (non-auth only, replaced by billing for auth users)
			'learning_mode', // Guest Learning Mode setup for anonymous chat
			'mates', // Mates browsing (read-only for unauthenticated users)
			'interface',
			'main', // Main settings page
			'newsletter', // Newsletter settings (for email link actions)
			'email', // Email blocking settings (for email link actions)
			'support', // Support settings (for sponsoring the project)
			'report_issue' // Report issue settings (for reporting bugs/issues)
		];

		// Check if path starts with any public setting
		const normalizedPath = settingsPath.startsWith('/') ? settingsPath.substring(1) : settingsPath;

		// Specific check for account deletion deep links from email
		// These allow uncompleted accounts to be deleted without login
		if (normalizedPath.startsWith('account/delete/')) {
			return false;
		}

		const firstSegment = normalizedPath.split('/')[0];

		// Normalize hyphens to underscores for consistency (e.g., report-issue -> report_issue)
		// This matches the normalization done in processSettingsDeepLink
		const normalizedSegment = firstSegment.replace(/-/g, '_');

		// Map aliases (must match normalization in processSettingsDeepLink)
		const aliasMap: Record<string, string> = {
			'appstore': 'app_store',
			'apps': 'app_store',
			'memories': 'settings_memories'
		};
		const mappedPath = aliasMap[normalizedSegment] ?? normalizedSegment;

		// If it's a public setting, no authentication required
		if (publicSettings.includes(mappedPath) || normalizedPath === '') {
			return false;
		}

		// All other settings require authentication (billing, account, security, etc.)
		return true;
	}

	/**
	 * Process settings deep link - uses unified deep link handler
	 * Handles navigation to settings pages based on hash
	 * @param hash The hash string (e.g., '#settings/billing/invoices/.../refund')
	 */
	function processSettingsDeepLink(hash: string, options: { preserveHash?: boolean; originHash?: string } = {}) {

		processSettingsDeepLinkUnified(hash, {
			openSettings: () => panelState.openSettings(),
			setSettingsDeepLink: (path: string) => settingsDeepLink.set(path)
		}, options);
	}

	function processWorkspaceSettingsPath(hash: string, originHash?: string) {
		if (!getSettingsPathFromHash(hash)) return;
		// Keep the workspace route while reusing Settings alias and special-link routing.
		processSettingsDeepLink(hash, { preserveHash: true, originHash });
	}

	function handleSignupDeepLink(step: string): void {
		const savedStage = $authStore.isAuthenticated && isSignupPath($userProfile.last_opened ?? '')
			? $userProfile.last_opened : null;
		if ($authStore.isAuthenticated && !savedStage) {
			isInSignupProcess.set(false);
			loginInterfaceOpen.set(false);
			if (browser) replaceState(window.location.pathname + window.location.search, {});
			return;
		}
		currentSignupStep.set(savedStage ? getStepFromPath(savedStage) : step);
		isInSignupProcess.set(true);
		loginInterfaceOpen.set(true);
	}

	/**
	 * Handle pending deep link processing after successful login
	 * This handles cases where user opened a deep link while not authenticated
	 */
	async function handlePendingDeepLink(event: CustomEvent<{ hash: string }>) {
		const hash = event.detail.hash;

		if (!$authStore.isAuthenticated || get(forcedLogoutInProgress)) {
			sessionStorage.setItem('pendingDeepLink', hash);
			pendingDeepLinkLoginRequested = true;
			return;
		}
		pendingDeepLinkLoginRequested = false;
		if (hash === '#running-chats') {
			revealRunningChats();
			return;
		}
		// Logout and login UI transitions may have replaced the fragment.
		// Restore the exact target before stale-navigation checks run.
		if (parseDeepLink(hash)?.type === 'chat') {
			replaceState(window.location.pathname + window.location.search + hash, {});
		}
		const handlers = createDeepLinkHandlers();

		await processDeepLink(hash, handlers);
	}

	async function replayPendingDeepLinkIfAuthenticated() {
		if (!browser || !authSessionValidated || get(forcedLogoutInProgress) || isReplayingPendingDeepLink || !$authStore.isAuthenticated) return;
		const pendingDeepLink = sessionStorage.getItem('pendingDeepLink');
		if (!pendingDeepLink) return;

		isReplayingPendingDeepLink = true;
		sessionStorage.removeItem('pendingDeepLink');
		try {
			await handlePendingDeepLink(
				new CustomEvent('processPendingDeepLink', {
					detail: { hash: pendingDeepLink }
				})
			);
		} finally {
			isReplayingPendingDeepLink = false;
		}
	}

	$effect(() => {
		if (!authSessionValidated || $forcedLogoutInProgress) return;
		if ($authStore.isAuthenticated) {
			if (!pendingDeepLinkLoginRequested) void replayPendingDeepLinkIfAuthenticated();
		} else if (pendingDeepLinkLoginRequested && !get(loginInterfaceOpen)) {
			const destination = parseDeepLink(sessionStorage.getItem('pendingDeepLink') ?? '');
			if (destination?.type === 'settings') {
				openGuestAccountEntry();
			} else {
				loginInterfaceOpen.set(true);
			}
		}
	});

	// Apple app notification taps: the shell hands over the tapped chat (and its
	// Workflow message) as a hash route at any point of the start. It opens through
	// the same pending-deep-link path as a link opened before login, once the
	// session is checked, so a cold or cache-first start never drops it.
	$effect(() => {
		if (!authSessionValidated || $forcedLogoutInProgress) return;
		return consumeNativeRoutes((hash) =>
			handlePendingDeepLink(new CustomEvent('processPendingDeepLink', { detail: { hash } }))
		);
	});

	$effect(() => {
		if (!authSessionValidated || $forcedLogoutInProgress || !pendingBootstrapEmbedLink) return;
		const pending = pendingBootstrapEmbedLink;
		pendingBootstrapEmbedLink = null;
		if (window.location.hash === pending.hash && isCurrentChatNavigationTarget(pending.chatId) && $activeChatStore === pending.chatId) {
			void handleEmbedDeepLink(pending.embedId, true);
		}
	});

	onMount(() => observeAuthBootstrapFailure(authBootstrapToken, async () => {
		console.debug('[+page.svelte] onMount started');
		// Sweep browser-local download staging left by a closed or crashed Projects tab.
		void cleanupStaleConnectedProjectDownloads().catch(() => {});
		window.addEventListener('hashchange', handleHashChange);
		window.addEventListener('popstate', handleHashChange);
		workspaceHash = window.location.hash;
		await installE2ETestHooks();
		workspaceHash = window.location.hash;
		// Example cards can render before slower onMount setup completes, so register this early.
		window.addEventListener('demoChatSelected', handleDemoChatSelected);
		document.documentElement.setAttribute('data-hash-router-ready', 'true');

		// Persistent Cmd/Ctrl+F interceptor at page level.
		// Chats.svelte is conditionally mounted, so its KeyboardShortcuts instance can be
		// unavailable while the sidebar is closed. Keeping this at page level guarantees we
		// always intercept browser find and open in-app sidebar search instead.
		const handleGlobalOpenSearchShortcut = (event: KeyboardEvent) => {
			const isMac = navigator.platform.toUpperCase().includes('MAC');
			const isCmdOrCtrlPressed = isMac ? event.metaKey : event.ctrlKey;
			if (!isCmdOrCtrlPressed) {
				return;
			}

			const closeChatsIfOpen = () => {
				if ($panelState.isActivityHistoryOpen) {
					panelState.toggleChats();
				}
			};

			const key = event.key.toLowerCase();

			if (key === SHORTCUT_OPEN_SEARCH_KEY) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();

				const wasChatsOpen = $panelState.isActivityHistoryOpen;
				// Open the chats panel (required so the search bar is visible)
				panelState.openChats();
				// Activate search via the global store — no window event needed.
				// The store state persists across the Chats component mount boundary,
				// so the SearchBar renders immediately when Chats mounts.
				openSearch({ closeChatsOnEscape: !wasChatsOpen });
				return;
			}

			if (!event.shiftKey && event.code === SHORTCUT_TOGGLE_CHATS_CODE) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();

				if ($panelState.isActivityHistoryOpen) {
					panelState.toggleChats();
				} else {
					panelState.closeSettings();
					panelState.openChats();
				}
				return;
			}

			if (!event.shiftKey && key === SHORTCUT_TOGGLE_SETTINGS_KEY) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();

				if ($panelState.isSettingsOpen) {
					panelState.closeSettings();
				} else {
					closeChatsIfOpen();
					panelState.openSettings();
				}
				return;
			}

			if (event.shiftKey && event.code === SHORTCUT_TOGGLE_CHATS_CODE) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();

				const areBothOpen = $panelState.isActivityHistoryOpen && $panelState.isSettingsOpen;
				if (areBothOpen) {
					closeChatsIfOpen();
					panelState.closeSettings();
				} else {
					panelState.openChats();
					panelState.openSettings();
				}
			}
		};
		globalOpenSearchShortcutHandler = handleGlobalOpenSearchShortcut;
		window.addEventListener('keydown', handleGlobalOpenSearchShortcut, true);

		edgeSwipeTouchStartHandler = handleEdgeSwipeStart;
		edgeSwipeTouchMoveHandler = handleEdgeSwipeMove;
		edgeSwipeTouchEndHandler = handleEdgeSwipeEnd;
		window.addEventListener('touchstart', edgeSwipeTouchStartHandler, { passive: true });
		window.addEventListener('touchmove', edgeSwipeTouchMoveHandler, { passive: false });
		window.addEventListener('touchend', edgeSwipeTouchEndHandler, { passive: true });
		window.addEventListener('touchcancel', edgeSwipeTouchEndHandler, { passive: true });

		// Register cleanup before rehydrating an expired pair from storage.
		registerPairLogoutCallback(async () => {
			const { clearKeyFromStorage, logout } = await import('@repo/ui');
			await clearKeyFromStorage();
			const cleared = await logout({ skipServerLogout: true, isSessionExpiredLogout: true });
			if (!cleared) throw new Error('Pair session local logout failed');
		});
		// Restore the restricted state and enforce its absolute deadline before auth checks.
		await rehydratePairSession();

		// --- Media mode (?media=1) / OG image mode (?og=1) ---
		// When loaded inside /dev/media iframes, add body classes so CSS can hide
		// non-essential UI (notifications, cookie banner, login overlay, footer, etc.).
		// ?media=1 is a superset of ?og=1; both preserve welcome and hide dev UI.
		const searchParams = new URLSearchParams(window.location.search);
		const isMediaMode = searchParams.get('media') === '1';
		if (browser && (isMediaMode || searchParams.get('og') === '1')) {
			document.body.classList.add('og-mode');
		}
		if (browser && isMediaMode) {
			document.body.classList.add('media-mode');
		}

		// --- Developer Console activation via /#console-on ---
		// Check for the special #console-on hash BEFORE any other hash processing.
		// The hash is stripped from the URL immediately so it never leaks into deep-link logic.
		if (browser && window.location.hash === '#console-on') {
			devConsoleOpen = true;
			// Remove the hash without triggering a hashchange event
			history.replaceState(null, '', window.location.pathname + window.location.search);
			console.debug('[+page.svelte] Developer console activated via #console-on');
		}

		// --- E2E test debug log forwarding via #e2e-debug= hash param ---
		// Activated by the Playwright test runner injecting:
		//   /#e2e-debug={runId}&e2e-token={scopedHmacToken}
		//
		// The e2e-debug and e2e-token params are extracted from the hash and the
		// remaining hash is preserved for normal deep-link processing.
		// Works pre-login so the login flow itself is captured in OpenObserve.
		// Query via: debug.py logs --debug-id {runId}
		//
		// Privacy: Only activates when the specific hash params are present.
		// Regular users never see these params — they are injected by Docker test runner.
		if (browser) {
			const rawHash = window.location.hash.replace(/^#/, '');
			const hashParams = new URLSearchParams(rawHash);
			const e2eRunId = hashParams.get('e2e-debug');
			const e2eToken = hashParams.get('e2e-token');
			if (e2eRunId && e2eToken) {
				// Strip e2e params, preserve the rest for downstream hash parsing
				hashParams.delete('e2e-debug');
				hashParams.delete('e2e-token');
				const remaining = hashParams.toString();
				history.replaceState(
					null,
					'',
					window.location.pathname + window.location.search + (remaining ? '#' + remaining : '')
				);
				// Start E2E log forwarding immediately (pre-login, no session cookie needed)
				const { clientLogForwarder } = await import('@repo/ui/services/clientLogForwarder');
				clientLogForwarder.startE2E(e2eRunId, e2eToken);
				console.debug(`[+page.svelte] E2E debug log forwarding started, run_id=${e2eRunId}`);
			}
		}

		// --- Gift-card deep link: /#gift-card=CODE ---
		// Process this before generic deep-link handling so unknown-hash cleanup cannot
		// erase the pending gift card before signup promotion gating reads it.
		const GIFT_CARD_HASH_PREFIX = '#gift-card=';
		const GIFT_CARD_CODE_REGEX = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/i;
		let hasGiftCardHash = false;

		if (browser && window.location.hash.startsWith(GIFT_CARD_HASH_PREFIX)) {
			const rawCode = decodeURIComponent(
				window.location.hash.substring(GIFT_CARD_HASH_PREFIX.length).split('&')[0]
			).toUpperCase();

			if (GIFT_CARD_CODE_REGEX.test(rawCode)) {
				hasGiftCardHash = true;
				// Store code so GiftCardRedeem and signup promotion gating can pick it up.
				markPendingGiftCardRedemption(rawCode);
				console.debug(`[+page.svelte] Gift-card deep link detected, code stored in sessionStorage`);

				// Clean the hash from the URL immediately (code is safely in sessionStorage).
				history.replaceState(null, '', window.location.pathname + window.location.search);

				// Branch based on auth state (isAuth is not yet set here — check optimistic local data).
				const hasLocalAuth =
					!!localStorage.getItem('stayLoggedIn') || !!sessionStorage.getItem('sessionToken');

				if (hasLocalAuth) {
					// Authenticated user: open the gift-card redeem settings page.
					// Settings panel opens after initialize() completes; set the deep link store now.
					openGiftCardRedeemSettings();
				} else {
					// Unauthenticated user: keep code in sessionStorage and prompt for signup/login.
					notificationStore.addNotificationWithOptions('info', {
						message: $text('signup.gift_card_waiting_notification').replace('{credits}', 'x'),
						actionLabel: $text('signup.gift_card_waiting_action'),
						onAction: openGuestAccountEntry,
						duration: 10000,
						dismissible: true
					});
				}
			} else {
				console.warn(`[+page.svelte] Invalid gift-card code in hash: ${rawCode}`);
			}
		}

		// Load default Daily Inspirations from server (published entries curated by admin).
		// Populates dailyInspirationStore only if it is still empty (personalized ones via
		// WebSocket have priority). Non-fatal — banner stays hidden if server is unreachable.
		loadDefaultInspirations().catch((error) => {
			console.error('[+page.svelte] Error loading default inspirations:', error);
		});

		if (browser && window.location.pathname.replace(/\/$/, '') === '/privacy/pii') {
			history.replaceState(null, '', `/${buildSettingsHash('privacy/pii')}`);
		}

		// CRITICAL: Read and store the ORIGINAL hash value BEFORE anything can modify it
		// This ensures we can check for hash chat even if welcome chat loading overwrites the hash
		const originalHash = browser ? window.location.hash : '';
		originalChatDeepLinkHash = parseDeepLink(originalHash)?.type === 'chat' ? originalHash : '';
		console.debug('[+page.svelte] [INIT] Original hash from URL:', originalHash);
		const originalWorkspaceHashRoute = readWorkspaceHashRoute(originalHash);
		const originalLegacyAppsHash = isLegacyAppsWorkspaceHash(originalHash);
		if (originalWorkspaceHashRoute.workspace !== 'chats' || originalLegacyAppsHash) {
			// Workspace fragments and legacy Apps links take precedence over chat
			// recovery, which could otherwise select a stale chat behind the shell.
			deepLinkProcessed = true;
		}

		// DEFENSE-IN-DEPTH: If there is no chat hash in the URL, ensure the active chat
		// store starts clean. This prevents stale hash values (e.g. browser restoring a
		// previous fragment) or module-level readChatIdFromHash() from pre-populating the
		// store with an old chat ID, which would cause it to auto-open without user intent.
		const hashChatId = originalWorkspaceHashRoute.workspace === 'chats'
			? getHashParam(originalHash, 'chat-id')
			: null;
		if (!hashChatId || teamChatLinkNeedsValidation(hashChatId)) {
			// Reset stale chat state while preserving the original deep-link hash.
			// Workspace routes and unverified Team links need it during startup.
			activeChatStore.setWithoutHashUpdate(null);
			console.debug(
				'[+page.svelte] [INIT] No authorized chat hash — cleared activeChatStore to prevent stale auto-open'
			);
		}

		// 404 NOT-FOUND DETECTION: Vercel serves index.html for all unknown paths (the SPA
		// catches everything at the CDN edge). When the SPA boots at a non-root path like
		// /iphone-review, window.location.pathname !== "/" — detect that here and show the
		// Not404Screen instead of the normal welcome screen.
		// Also handles the /#404=<path> hash emitted by the [...path]/+server.ts redirect
		// (belt-and-suspenders for environments where the server route fires before CDN).
		if (browser) {
			let notFoundPath: string | null = null;
			if (window.location.hash.startsWith('#404=')) {
				// Server-redirect path: /#404=<encodedPath>
				notFoundPath = decodeURIComponent(window.location.hash.slice('#404='.length));
				console.debug('[+page.svelte] [404] Unknown path detected via #404= hash:', notFoundPath);
				history.replaceState(null, '', '/');
			} else if (window.location.pathname !== '/') {
				// CDN-served SPA path: browser URL is still the original unknown path
				notFoundPath = window.location.pathname + window.location.search;
				console.debug('[+page.svelte] [404] Unknown path detected via pathname:', notFoundPath);
				history.replaceState(null, '', '/');
			}
			if (notFoundPath) {
				notFoundPathStore.set(notFoundPath);
				// Do not process as a deep link — Not404Screen handles the UX from here
			}
		}

		// SHARED-CHAT REDIRECT: Read and consume the sessionStorage flag set by the share
		// chat page (/share/chat/[chatId]/+page.svelte) before navigating here.
		// This flag prevents the forced-logout path from clearing the hash for shared chats
		// that can be decrypted via sharedChatKeyStorage (no master key needed).
		const sharedChatRedirectId = browser
			? sessionStorage.getItem('openmates_shared_chat_redirect')
			: null;
		if (sharedChatRedirectId && browser) {
			// NOTE: Do NOT remove the flag here — checkAuth() in authSessionActions.ts also
			// needs to read it to avoid overriding the shared chat with welcome state.
			// The flag is removed after initialize() / checkAuth() has completed (see below).
			console.debug(
				'[+page.svelte] [INIT] Shared chat redirect detected for:',
				sharedChatRedirectId
			);
		}

		// SHARE-REDIRECT: Detect #share-chat-id={chatId}&key={blob} hash produced by +server.ts
		// When a user opens /share/chat/{chatId}#key=... directly (fresh browser load),
		// +server.ts serves OG-tag HTML that redirects to /#share-chat-id={chatId}&key={blob}.
		// Here we detect that hash and use SvelteKit goto() for client-side navigation to
		// /share/chat/{chatId}#key={blob} which loads +page.svelte (decrypts + stores the chat).
		// The encryption key stays in the URL fragment and is never sent to the server.
		if (browser && originalHash.startsWith('#share-chat-id=')) {
			const shareChatParams = originalHash.substring('#share-chat-id='.length); // "chatId&key=blob"
			const ampIndex = shareChatParams.indexOf('&');
			if (ampIndex !== -1) {
				const shareChatId = shareChatParams.substring(0, ampIndex);
				const keyFragment = shareChatParams.substring(ampIndex + 1); // "key=blob" or "key=blob&messageid=..."
				const shareUrl = `/share/chat/${shareChatId}#${keyFragment}`;
				console.debug(
					'[+page.svelte] [SHARE-REDIRECT] Detected share-chat-id hash, navigating to share page:',
					shareUrl
				);
				const { goto } = await import('$app/navigation');
				await goto(shareUrl);
				// Navigation handed off to the share page — stop processing this page's onMount
				return;
			}
		}

		// PAIR LOGIN DEEP LINK: Detect /#pair=TOKEN early so the forced-logout path
		// can skip destructive cleanup. Pair login opens the login screen — the user will
		// authenticate fresh and derive a new master key. Firing forced-logout would:
		// 1. Send POST /auth/logout invalidating the existing session cookie
		// 2. Delete IndexedDB databases
		// 3. Delete all cookies
		// If the user then logs in via passkey, the background logout IIFE could race
		// and invalidate the brand-new session. Pattern matches deepLinkHandler.ts pair regex.
		const isPairDeepLink = browser && /^#pair=[A-Za-z0-9]{6}$/i.test(originalHash);
		if (isPairDeepLink) {
			console.debug(
				'[+page.svelte] [INIT] Pair login deep link detected — will skip forced logout'
			);
		}

		// SECURITY: Check if master key should be cleared (if stayLoggedIn was false)
		// This must happen BEFORE loading user data to ensure key is cleared if needed
		// This handles cases where user closed tab/browser with stayLoggedIn=false
		await checkAndClearMasterKeyOnLoad();

		// Load the local profile for optimistic navigation. Signup stages from this
		// cache are not authoritative until the session check below completes.
		await loadUserProfileFromDB();

		// Initialise push notification service (registers SW, refreshes permission state,
		// checks for existing PushSubscription). Non-blocking — runs in background.
		pushNotificationService.initialize().catch((err) => {
			console.error('[+page.svelte] Push notification service init failed:', err);
		});

		// Inside the Apple app's web interface: tell the app the page is ready
		// (cold start timing, queued notification taps), mirror the theme and ask
		// for persistent storage (TASK-4146). No-op in browsers.
		startNativeAppShell();
		// Keep the app's files on the device for instant and offline starts
		// (Apple app only, TASK-6546).
		startAppShellCache();
		// Apple app only: cold/warm start timeline (TASK-6546).
		markShellStart('shell-page-mounted');
		watchShellSync(chatSyncService);

		// CRITICAL: Set optimistic auth state BEFORE processing deep links
		// This ensures settings deep links that require auth (like account/delete) work correctly in new tabs
		// Without this, $authStore.isAuthenticated would be false during deep link processing,
		// causing authenticated settings pages to be blocked and redirect to login
		const masterKey = await getKeyFromStorage();
		const localProfile = $userProfile;
		const hasLocalAuthData = masterKey && localProfile && localProfile.username;

		if (hasLocalAuthData) {
			// User has local data - optimistically set as authenticated
			console.debug(
				'[+page.svelte] ✅ Local auth data found - setting optimistic auth state BEFORE deep link processing'
			);

			// CRITICAL FIX: Reset forcedLogoutInProgress if it was set but auth data is now valid
			// This handles race conditions where the flag was set during a previous load cycle
			// but the user has since logged in (e.g., in another tab)
			if (get(forcedLogoutInProgress)) {
				console.debug(
					'[+page.svelte] Resetting forcedLogoutInProgress to false - valid auth data found'
				);
				resetForcedLogoutInProgress();
			}

			authStore.update((state) => ({
				...state,
				isAuthenticated: true,
				isInitialized: true // Mark as initialized so UI updates immediately
			}));

			// checkAuth() below validates the restored session before starting log
			// forwarding. Its network/503 fallback retains offline access.
		} else {
			console.debug('[+page.svelte] No local auth data found - user will remain unauthenticated');

			// CRITICAL FIX: Detect "stayLoggedIn=false reload" scenario
			// If user profile exists with username but master key is missing, this means:
			// 1. User was logged in with stayLoggedIn=false (master key in memory only)
			// 2. Page was reloaded, clearing the memory-stored master key
			// 3. IndexedDB user profile still exists from the session
			// In this case, we must:
			// - Set forcedLogoutInProgress to prevent any encrypted chat loading attempts
			// - Clear the URL hash if it points to an encrypted chat
			// - Ensure the neutral welcome state loads instead of the previous chat
			if (localProfile && localProfile.username) {
				console.warn(
					'[+page.svelte] ⚠️ User profile exists but master key is missing (stayLoggedIn=false reload)'
				);

				// EXCEPTION: For shared chat sessions, skip forcedLogoutInProgress.
				// Shared chats use URL-embedded keys (not master key) — they're fully functional.
				// Setting the flag would interfere with chatDB.init() and trigger destructive cleanup
				// that wipes the shared chat data.
				//
				// EXCEPTION: For pair login deep links (/#pair=TOKEN), skip forcedLogoutInProgress.
				// The user is about to authenticate fresh via the login screen. Firing forced-logout
				// would trigger a background server logout that races with the new login and can
				// invalidate the freshly-established session (the background IIFE sends POST /auth/logout
				// with credentials: 'include', which sends the new session's cookies).
				if (sharedChatRedirectId) {
					console.debug(
						'[+page.svelte] Skipping forcedLogoutInProgress — shared chat redirect in progress, stale profile is harmless'
					);
				} else if (isPairDeepLink) {
					console.debug(
						'[+page.svelte] Skipping forcedLogoutInProgress — pair login deep link detected, user will authenticate fresh'
					);
				} else {
					console.debug(
						'[+page.svelte] Setting forcedLogoutInProgress=true IMMEDIATELY to prevent encrypted chat loading'
					);
					setForcedLogoutInProgress();
				}

				// Show auto-logout notification with context-appropriate message.
				// This must be triggered here because checkAuth() will skip its notification
				// when forcedLogoutInProgress is already true (to prevent duplicate triggers).
				// EXCEPTION: Skip for shared chat sessions and pair login deep links —
				// shared chat users shouldn't see logout alerts, and pair login users are
				// about to log in anyway.
				// Use setTimeout to ensure the notification container is rendered first.
				if (sharedChatRedirectId) {
					console.debug(
						'[+page.svelte] Suppressing auto-logout notification — shared chat redirect in progress'
					);
				} else if (isPairDeepLink) {
					console.debug(
						'[+page.svelte] Suppressing auto-logout notification — pair login in progress'
					);
				} else
					setTimeout(async () => {
						const t = get(text);
						const { wasStayLoggedIn } = await import('@repo/ui');
						const wasStorageEvicted = wasStayLoggedIn();

						if (wasStorageEvicted) {
							// User had stayLoggedIn=true but browser evicted IndexedDB
							// Show reassuring message that data is safe
							console.warn(
								'[+page.svelte] Storage eviction detected: user had stayLoggedIn=true but master key is missing'
							);
							notificationStore.autoLogout(
								t('login.auto_logout_notification.storage_evicted_message'),
								undefined,
								10000,
								t('login.auto_logout_notification.storage_evicted_title')
							);
						} else {
							// Normal case: stayLoggedIn=false, suggest enabling it
							notificationStore.autoLogout(
								t('login.auto_logout_notification.message'),
								undefined,
								7000,
								t('login.auto_logout_notification.title')
							);
						}
						console.debug(
							`[+page.svelte] Showed auto-logout notification (storageEvicted=${wasStorageEvicted})`
						);
					}, 500);

				// Check if URL hash points to an encrypted chat (not demo-/legal-)
				// If so, clear the hash and return to new chat to prevent loading broken chat
				if (originalHash) {
					const hashChatId = getHashParam(originalHash, 'chat-id');

					// SHARE-LINK GUARD: If the hash contains '&key=', this is a share link redirect
					// from the old +server.ts format (#chat-id={chatId}&key={blob}).
					// Do NOT clear this hash — it needs to be processed as a share link.
					// Note: The new +server.ts uses #share-chat-id=... which is handled above (early return).
					// This guard handles any lingering old-format redirects gracefully.
					const isShareLinkHash = originalHash.includes('&key=');

					// SHARED-CHAT GUARD: If this navigation came from the share chat page,
					// the chat ID is a shared chat whose key is stored in IndexedDB.
					// Do NOT clear the hash — the shared chat can be decrypted without master key.
					// sharedChatRedirectId was read from sessionStorage at the start of onMount.
					const isSharedChatRedirect = sharedChatRedirectId === hashChatId;

					if (
						hashChatId &&
						!isStaticPublicChatTarget(hashChatId) &&
						!isAnonymousChatId(hashChatId) &&
						!isShareLinkHash &&
						!isSharedChatRedirect
					) {
						console.debug(
							`[+page.svelte] URL hash points to encrypted chat ${hashChatId} - clearing hash and returning to new chat`
						);
						// Keep the full intent for authentication after server logout and DB cleanup.
						sessionStorage.setItem('pendingDeepLink', originalHash);
						pendingDeepLinkLoginRequested = true;
						window.location.hash = '';
						activeChatStore.clearActiveChat();
					}
				}
			}
		}

		// Now check auth state after optimistic loading (used throughout onMount)
		const isAuth = $authStore.isAuthenticated;
		let initialSavedChatLink: Promise<void> | null = null;

		// Process the requested hash now, but defer signup intent until checkAuth()
		// has reconciled the cached profile with the server's saved stage.
		{
			// UNIFIED APPROACH: Always process through deep link handler (including empty hash)
			// This ensures all chat loading goes through one consistent system
			console.debug(
				'[+page.svelte] Processing all hashes (including empty) through unified deep link handler:',
				originalHash || '(no hash)'
			);

			// Set global flag to prevent auto-loading during deep link processing
			const { deepLinkProcessing } = await import('@repo/ui');
			deepLinkProcessing.set(true);

			// CRITICAL: Check if forced logout is in progress (stayLoggedIn=false reload scenario)
			// If so, skip processing encrypted chat hashes - they can't be decrypted
			const isForcedLogout = get(forcedLogoutInProgress);
			let shouldSuppressForcedLogoutHash = false;

			// Extract originalHashChatId for chat hashes (needed for other logic)
			const chatIdFromHash = originalWorkspaceHashRoute.workspace === 'chats'
				? getHashParam(originalHash, 'chat-id')
				: null;
			if (chatIdFromHash) {
				// Hash parameters may retain Team context before the chat ID.
				originalHashChatId = chatIdFromHash;

				// CRITICAL: Don't set active chat to encrypted chat ID during forced logout
				// The encrypted chat can't be decrypted without master key
				// EXCEPTION: Shared chat redirects — the share page stores the decryption key
				// in IndexedDB (sharedChatKeyStorage), so the chat CAN be decrypted without master key.
				// sharedChatRedirectId was read from sessionStorage at the start of onMount.
				const isSharedRedirect = sharedChatRedirectId === originalHashChatId;
				if (
					isForcedLogout &&
					!isStaticPublicChatTarget(originalHashChatId) &&
					!isSharedRedirect &&
					!isAnonymousChatId(originalHashChatId)
				) {
					console.debug(
						`[+page.svelte] Forced logout in progress - skipping encrypted chat hash ${originalHashChatId}, returning to new chat`
					);
					sessionStorage.setItem('pendingDeepLink', originalHash);
					pendingDeepLinkLoginRequested = true;
					shouldSuppressForcedLogoutHash = true;
					activeChatStore.clearActiveChat();
				} else if (!teamChatLinkNeedsValidation(originalHashChatId)) {
					// Set active chat store immediately to prevent race conditions
					activeChatStore.setWithoutHashUpdate(originalHashChatId);
				}
			} else {
				originalHashChatId = null;
			}

			// Process through unified deep link handler
			// NOTE: Auth state is now set above, so isAuthenticated() will return correct value
			// During forced logout, the handler returns to new chat for empty/null hash.
			const handlers = createDeepLinkHandlers();
			const hashToProcess = shouldSuppressForcedLogoutHash ? '' : originalHash || '';
			// A workspace hash is handled by the shared shell. Processing an empty
			// chat hash here invokes onNoHash and can restore a draft or welcome chat,
			// which overwrites the workspace fragment during a reload.
			const processInitialHash = async () => {
				try {
					if (originalWorkspaceHashRoute.workspace === 'chats') {
						if (hashToProcess === '#running-chats') {
							await handlePendingDeepLink(new CustomEvent('processPendingDeepLink', { detail: { hash: hashToProcess } }));
						} else if (!hashToProcess.startsWith('#signup/')) {
							await processDeepLink(hashToProcess, handlers);
						}
					} else {
						processWorkspaceSettingsPath(originalHash);
					}
					const settingsPath = originalHashChatId ? getSettingsPathFromHash(hashToProcess) : null;
					if (settingsPath) processSettingsDeepLink(buildSettingsHash(settingsPath));
					deepLinkProcessed = true;
				} finally {
					deepLinkProcessing.set(false);
				}
			};
			if (import.meta.env.VITE_OPENMATES_RUST_CORE === '1' &&
				isAuth && hashToProcess && originalHashChatId && SAVED_CHAT_ID.test(originalHashChatId) &&
				sharedChatRedirectId !== originalHashChatId && !getHashParam(hashToProcess, 'team-id')) {
				// Let retained history render immediately. A cold Rust read may need
				// the auth bootstrap below, so join this task after that check settles.
				initialSavedChatLink = processInitialHash();
				void initialSavedChatLink.catch(() => undefined); // Observed below after auth.
			} else {
				await processInitialHash();
			}
		}

		// NOTE: Shared chat cleanup for unauthenticated users
		// Shared chats are now intentionally persisted in IndexedDB (with keys in sharedChatKeyStorage)
		// so that users can explore multiple shared chats across tab reloads and closures before signup.
		// Cleanup only happens when users explicitly delete a shared chat via the chat context menu.
		// The old session-based cleanup (using sessionStorage) has been removed to support this behavior.
		//
		// If we ever need to clean up orphaned chats (chats without keys), we could add logic here
		// that compares IndexedDB chats against sharedChatKeyStorage to find mismatches.
		console.debug(
			'[+page.svelte] Shared chat cleanup skipped - shared chats persist until explicitly deleted'
		);

		// Remember signup intent before initialize(), but resolve it only after
		// checkAuth() so a completed signed-in account never sees a signup flash.
		let hasSignupHash = false;
		if (!hasGiftCardHash && window.location.hash.startsWith('#signup/')) {
			hasSignupHash = true;
		}

		// CRITICAL: Mark sync completed IMMEDIATELY to prevent "Loading chats..." flash
		// Must happen before initialize() because it checks $phasedSyncState.initialSyncCompleted
		//
		// This applies to:
		// 1. Non-authenticated users - they have no chats to sync, show default suggestions
		// 2. Authenticated users WITH local data - they have cached data in IndexedDB,
		//    NewChatSuggestions can load from local DB while background sync runs
		//
		// The phasedSyncState store resets to initialSyncCompleted=false on page reload,
		// so without this early mark, users see "Loading chats..." when clicking "new chat"
		// before WebSocket sync events fire. This is a race condition that causes poor UX.
		//
		// Note: Sync events will still fire and update data in the background.
		// The event listeners are registered regardless of initialSyncCompleted status
		// because the condition checks `isAuth || !initialSyncCompleted`.
		if (!isAuth) {
			phasedSyncState.markSyncCompleted();
			console.debug(
				'[+page.svelte] [NON-AUTH] Pre-marked sync as completed to prevent loading flash'
			);
		} else if (hasLocalAuthData) {
			// CRITICAL: For authenticated users with local data (master key + profile),
			// mark sync completed immediately. The NewChatSuggestions component loads from
			// IndexedDB and has fallbacks to default suggestions. Showing "Loading chats..."
			// while waiting for WebSocket sync is poor UX when user has cached data.
			phasedSyncState.markSyncCompleted();
			console.debug(
				'[+page.svelte] [AUTH WITH LOCAL DATA] Pre-marked sync as completed to prevent loading flash'
			);
		}

		// PERF: Start IndexedDB + chat key decryption IMMEDIATELY in parallel.
		// cryptoReady = chatDB.init() → loadChatKeysFromDatabase() — resolves once
		// per page load. Running it alongside initialize() (auth check) means IDB is
		// warm and chat keys are decrypted by the time startPhasedSync() needs them.
		// Also collects a version map during the cursor pass, letting startPhasedSync()
		// skip a redundant getAllChats() IDB scan.
		let cryptoReadyPromise: Promise<void> | null = null;
		if (isAuth) {
			console.debug('[+page.svelte] Starting cryptoReady (IDB init + key loading) in parallel with auth...');
			cryptoReadyPromise = cryptoReady
				.then(() => {
					console.debug('[+page.svelte] ✅ cryptoReady resolved — IDB warm, chat keys loaded');
				})
				.catch((error) => {
					console.error('[+page.svelte] ❌ cryptoReady failed:', error);
				});
		}

		// Listen for WebSocket auth errors and trigger logout only after REST auth confirms expiry.
		// WebSocket 1006 can also come from sleep, proxy restarts, or transient network loss.
		handleWebSocketAuthError = async () => {
			console.info(
				'[+page.svelte] WebSocket auth error detected. Verifying REST session before logout.'
			);

			if (isPairLoginPending()) {
				console.debug(
					'[+page.svelte] Skipping WebSocket auth-error logout because pair login is pending'
				);
				return;
			}

			try {
				const isSessionStillValid = await checkAuth(undefined, true);
				if (isSessionStillValid) {
					console.info(
						'[+page.svelte] REST session is still valid after WebSocket auth error. Retrying WebSocket instead of logging out.'
					);
					webSocketService.connect().catch((error) => {
						console.warn('[+page.svelte] WebSocket retry after session verification failed:', error);
					});
					return;
				}
			} catch (error) {
				console.warn('[+page.svelte] REST session verification after WebSocket auth error failed:', error);
			}

			console.info('[+page.svelte] REST session invalid after WebSocket auth error. Logging out user.');
			const { logout } = await import('@repo/ui');
			await logout({ skipServerLogout: true, isSessionExpiredLogout: true });
		};

		// Register listener for WebSocket auth errors
		webSocketService.addEventListener('authError', handleWebSocketAuthError);
		console.debug('[+page.svelte] Registered WebSocket auth error listener');

		// Listen for payment completion notifications via WebSocket
		// This handles cases where payment completes after user has moved on from signup flow
		handlePaymentCompleted = (payload: {
			order_id: string;
			credits_purchased: number;
			current_credits: number;
		}) => {
			console.debug(
				'[+page.svelte] Received payment_completed notification via WebSocket:',
				payload
			);

			// CRITICAL: Suppress notifications during signup - Payment.svelte already handles them
			// Only show notification if user is not in signup process
			if (!get(isInSignupProcess)) {
				// Show success notification popup (using Notification.svelte component)
				notificationStore.success(
					`Payment completed! ${payload.credits_purchased.toLocaleString()} credits have been added to your account.`,
					5000,
					true,
					`payment-completed-${payload.order_id}`
				);
			} else {
				console.debug('[+page.svelte] Suppressing payment_completed notification during signup');
			}

			// Always update credits in user profile if available (even during signup)
			if (payload.current_credits !== undefined) {
				// Import updateProfile dynamically (non-blocking)
				import('@repo/ui')
					.then(({ updateProfile }) => {
						updateProfile({ credits: payload.current_credits });
					})
					.catch((error) => {
						console.warn('[+page.svelte] Failed to import updateProfile:', error);
					});
			}
		};

		// Listen for payment failure notifications via WebSocket
		// This handles cases where payment fails minutes after user has moved on from signup flow
		handlePaymentFailed = (payload: { order_id: string; message: string }) => {
			console.debug('[+page.svelte] Received payment_failed notification via WebSocket:', payload);
			// Show error notification popup (using Notification.svelte component)
			notificationStore.error(
				payload.message || 'Payment failed. Please try again or use a different payment method.',
				10000,
				true,
				`payment-failed-${payload.order_id}`
			);
		};

		// Listen for admin status updates via WebSocket
		// This handles cases where admin privileges are granted/revoked while user is logged in
		handleAdminStatusUpdate = async (payload: { is_admin: boolean }) => {
			console.debug(
				'[+page.svelte] Received user_admin_status_updated notification via WebSocket:',
				payload
			);

			// Update user profile with new admin status
			if (typeof payload.is_admin === 'boolean') {
				// Import updateProfile dynamically (non-blocking)
				import('@repo/ui')
					.then(({ updateProfile }) => {
						updateProfile({ is_admin: payload.is_admin });
						console.debug(`[+page.svelte] Updated user profile: is_admin = ${payload.is_admin}`);
					})
					.catch((error) => {
						console.warn('[+page.svelte] Failed to import updateProfile:', error);
					});
			}
		};

		// Register WebSocket listeners for payment notifications
		// NOTE: Only register payment handlers if NOT in signup mode, as Payment.svelte already handles them during signup
		// This prevents duplicate handler registrations during signup flow
		// Store the signup state at registration time for proper cleanup
		wasInSignupProcessAtMount = get(isInSignupProcess);

		// Register admin status update listener (always register, not dependent on signup state)
		webSocketService.on('user_admin_status_updated', handleAdminStatusUpdate);
		console.debug('[+page.svelte] Registered WebSocket admin status update listener');

		if (!wasInSignupProcessAtMount) {
			// CRITICAL FIX: Clean up any existing handlers before registering new ones
			// This prevents duplicate handler registrations if the effect runs multiple times
			if (handlePaymentCompleted) {
				webSocketService.off('payment_completed', handlePaymentCompleted);
			}
			if (handlePaymentFailed) {
				webSocketService.off('payment_failed', handlePaymentFailed);
			}

			// Register new handlers
			webSocketService.on('payment_completed', handlePaymentCompleted);
			webSocketService.on('payment_failed', handlePaymentFailed);
			console.debug('[+page.svelte] Registered WebSocket payment notification listeners');
		} else {
			console.debug('[+page.svelte] Skipping payment handler registration during signup');
		}

		// NOTE: Shared chat automatic cleanup has been removed.
		// Shared chats now persist in IndexedDB across browser sessions (with keys in sharedChatKeyStorage)
		// so that unauthenticated users can explore multiple shared chats before deciding to sign up.
		// Users can delete shared chats explicitly via the chat context menu.
		// See: sharedChatKeyStorage.ts for how shared chat keys are persisted.

		// CRITICAL: Register sync event listeners FIRST, before initialization
		// chatSyncService can auto-start sync when WebSocket connects during initialize()
		// If we register listeners after, we'll miss the syncComplete event
		if (isAuth || !$phasedSyncState.initialSyncCompleted) {
			console.debug('[+page.svelte] Registering sync event listeners...');

			// OPTIMIZATION: Only Phase 1 triggers chat loading (last opened chat)
			// Phase 2 and 3 only update the chat list in the sidebar (handled by Chats.svelte)
			// This prevents duplicate load attempts and improves performance
			const handlePhase1ChatLoad = async () => {
				console.debug('[+page.svelte] Phase 1 complete, loading last opened chat');
				await handleSyncCompleteAndLoadChat();

				// UX IMPROVEMENT: Mark sync as completed after Phase 1 so that
				// NewChatSuggestions and the "Resume last chat" card appear immediately.
				// Previously gated behind phasedSyncComplete (after ALL phases), which
				// caused a delay where users saw "Loading chats..." for several seconds.
				// Phase 2/3 data (more chats, updated suggestions) flows in silently.
				if (!$phasedSyncState.initialSyncCompleted) {
					phasedSyncState.markSyncCompleted();
					console.debug('[+page.svelte] Marked sync as completed after Phase 1 for faster UX');
				}
			};

			// SAFETY NET: Also listen for phasedSyncComplete as a fallback.
			// Phase 1 may not fire in certain scenarios:
			// - Non-authenticated users (no chats to sync)
			// - Authenticated users with no chats
			// - Sync errors (startPhasedSync throws before server responds)
			// - Synthetic completion events (timeout or error recovery)
			// Without this fallback, initialSyncCompleted would stay false forever,
			// leaving the UI stuck on "Loading chats..." indefinitely.
			const handleSyncCompleted = () => {
				if (!$phasedSyncState.initialSyncCompleted) {
					console.debug('[+page.svelte] Full sync complete (fallback), marking as completed');
					phasedSyncState.markSyncCompleted();
				}
			};

			// Only Phase 1 triggers chat loading - this is the "last opened chat" data
			chatSyncService.addEventListener('phase_1_last_chat_ready', handlePhase1ChatLoad);

			// phasedSyncComplete is the safety net for when Phase 1 doesn't fire
			chatSyncService.addEventListener('phasedSyncComplete', handleSyncCompleted);

			console.debug(
				'[+page.svelte] Sync event listeners registered (Phase 1 for chat load + phasedSyncComplete as fallback)'
			);
		}

		// Validate optimistic local auth on every reload. isInitialized keeps the
		// cached UI responsive, but must not bypass the server's expiry decision.
		const authInitialization = hasLocalAuthData ? checkAuth(undefined, true, true) : initialize();
		// Await auth and cryptoReady in parallel so IDB + key loading completes
		// alongside the session check instead of after it.
		if (cryptoReadyPromise) {
			await Promise.all([authInitialization, cryptoReadyPromise]);
		} else {
			await authInitialization;
		}
		authSessionValidated = true;
		settleAuthBootstrapReadiness(authBootstrapToken);
		await initialSavedChatLink;
		console.debug('[+page.svelte] initialize() finished (cryptoReady resolved in parallel)');
		// NOW safe to consume the shared chat redirect flag from sessionStorage.
		// checkAuth() (called inside initialize()) has already had a chance to read it.
		if (sharedChatRedirectId && browser) {
			sessionStorage.removeItem('openmates_shared_chat_redirect');
			console.debug('[+page.svelte] Consumed openmates_shared_chat_redirect after initialize()');
		}

		// Resolve signup intent after authoritative authentication. An account
		// still in signup keeps its saved stage; a completed account enters Chats.
		if (hasSignupHash && window.location.hash.startsWith('#signup/')) {
			const step = getStepFromPath(window.location.hash.substring(1));
			handleSignupDeepLink(step);
			if ($authStore.isAuthenticated && !isSignupPath($userProfile.last_opened ?? '')) {
				deepLinkProcessed = false;
			}
		}

		// CRITICAL: Chat deep links are already processed at the very start of onMount
		// This section only handles user chats that need to wait for sync
		// Public chats and shared chats are already loaded immediately above
		if (originalHashChatId && !isProcessingInitialHash) {
			// Check if it's a user chat that needs sync
			if (!isStaticPublicChatTarget(originalHashChatId) && isAuth) {
				// User chat for authenticated users - will be loaded after sync completes
				console.debug(
					`[+page.svelte] [DETECTED] Hash chat is user chat, will load after sync: ${originalHashChatId}`
				);
			}
		}

		// CRITICAL: Check if user is in signup flow AFTER initialize() completes
		// This ensures login interface opens on page reload or login for users who haven't completed signup
		// checkAuth() should have already set this, but we verify and ensure login interface is open
		// This handles both page reload and login scenarios
		// Note: The $effect at top level will also handle this reactively, but we check immediately here too
		// CRITICAL: Also check that forced logout is NOT in progress
		// If forced logout is happening (master key missing), don't resume signup
		if (
			$authStore.isAuthenticated &&
			$userProfile.last_opened &&
			isSignupPath($userProfile.last_opened) &&
			!get(forcedLogoutInProgress)
		) {
			console.debug(
				'[+page.svelte] User is in signup flow after initialize() - ensuring login interface is open',
				{
					last_opened: $userProfile.last_opened,
					isInSignupProcess: $isInSignupProcess,
					loginInterfaceOpen: $loginInterfaceOpen
				}
			);

			// Ensure signup state is set
			if (!$isInSignupProcess) {
				const step = getStepFromPath($userProfile.last_opened);
				currentSignupStep.set(step);
				isInSignupProcess.set(true);
				console.debug(
					`[+page.svelte] Set signup step to: ${step} from last_opened: ${$userProfile.last_opened}`
				);
			}

			// Ensure login interface is open to show signup flow
			if (!$loginInterfaceOpen) {
				loginInterfaceOpen.set(true);
				console.debug('[+page.svelte] Opened login interface to show signup flow');
			}
		}

		// Fetch most used apps on app load (non-blocking, cached for 1 hour)
		// Static example chats must not make app API requests before the user opens Apps.
		if (!originalHashChatId?.startsWith(EXAMPLE_CHAT_ID_PREFIX)) {
			mostUsedAppsStore.fetchMostUsedApps(0).catch((error) => {
				console.error('[+page.svelte] Error fetching most used apps:', error);
			});
		}

		// Initialize app health status to filter apps based on health (non-blocking)
		// This ensures only healthy apps are shown in Apps
		const { initializeAppHealth } = await import('@repo/ui');
		initializeAppHealth().catch((error) => {
			console.error('[+page.svelte] Error initializing app health:', error);
		});

		// INSTANT LOAD: Check if last opened chat is already in IndexedDB (non-blocking)
		// This provides instant load on page reload without waiting for sync
		// CRITICAL: On tab reload, load from IndexedDB (not server state) to prevent sudden chat switches
		// On login, server state will be used (via handleSyncCompleteAndLoadChat)
		// CRITICAL: URL hash chat has priority - skip last opened chat if hash is present or deep link processed
		// Use originalHashChatId and deepLinkProcessed flags (read before anything could modify it)
		if ($authStore.isAuthenticated && cryptoReadyPromise && !originalHashChatId && !deepLinkProcessed) {
			// Only load last opened chat if we don't have a chat hash
			cryptoReadyPromise.then(async () => {
				// Double-check original hash still applies (shouldn't change, but be safe)
				if (originalHashChatId || deepLinkProcessed) {
					console.debug(
						'[+page.svelte] [TAB RELOAD] Hash/deep link detected during instant load, aborting last opened chat load',
						{
							originalHashChatId,
							deepLinkProcessed
						}
					);
					return;
				}
				// Load last_opened from IndexedDB (local state) instead of server state
				// This prevents the sudden switch when server sync completes after tab reload
				const { userDB } = await import('@repo/ui');
				const localProfile = await userDB.getUserProfile();
				const lastOpenedChatId = localProfile?.last_opened;

				if (!lastOpenedChatId) {
					console.debug(
						'[+page.svelte] [TAB RELOAD] No last opened chat in IndexedDB, will wait for sync or use server state on login'
					);
					return;
				}

				// Handle "new chat window" case
				if (lastOpenedChatId === '/chat/new' || lastOpenedChatId === 'new') {
					console.debug(
						'[+page.svelte] [TAB RELOAD] Last opened was new chat window, clearing active chat'
					);
					// Clear active chat to show new chat window
					// The ActiveChat component will show the new chat interface when no chat is selected
					activeChatStore.clearActiveChat();
					phasedSyncState.markSyncCompleted();
					return;
				}

				// Don't auto-load last opened chat on tab reload.
				// Stay on the new chat welcome screen and let the "Continue where you left off"
				// resume card in ActiveChat.svelte handle it — user can click to open.
				console.debug(
					'[+page.svelte] [TAB RELOAD] Staying on new chat page, resume card will show last opened chat:',
					lastOpenedChatId
				);
				activeChatStore.clearActiveChat();
				phasedSyncState.markSyncCompleted();
			});
		}

		// Check if we need to start phased sync manually
		// (it might have already started automatically during initialize())
		if (!$phasedSyncState.initialSyncCompleted && $authStore.isAuthenticated) {
			if ($websocketStatus.status === 'connected') {
				console.debug(
					'[+page.svelte] WebSocket already connected, checking if sync needs to be started...'
				);
				// Sync might have already started automatically, so we don't force start it again
			} else {
				console.debug(
					'[+page.svelte] Waiting for WebSocket connection before starting phased sync...'
				);
				// Listen for WebSocket connection to start syncing
				const unsubscribeWS = websocketStatus.subscribe((wsState: { status: string }) => {
					if (
						wsState.status === 'connected' &&
						$authStore.isAuthenticated &&
						!$phasedSyncState.initialSyncCompleted
					) {
						console.debug('[+page.svelte] WebSocket connected, sync will start automatically');
						unsubscribeWS(); // Unsubscribe after detecting connection
					}
				});
			}
		} else if (!$authStore.isAuthenticated) {
			console.debug('[+page.svelte] Skipping phased sync - user not authenticated');
			// Note: Sync already marked as completed at the start of onMount() for non-auth users
			// Note: Welcome chat already loaded from SSR data (instant, no delay)
		} else {
			console.debug('[+page.svelte] Skipping phased sync - already completed in this session');

			// If sync already completed but we're just mounting (e.g., after page reload),
			// check if we should load the last opened chat from IndexedDB (not server state)
			// This prevents sudden chat switches when already logged in
			// PRIORITY: URL hash chat has priority over last opened chat
			// EXCEPTION: If hash is settings, we load settings first, then last_opened chat after
			if (activeChat) {
				// Check if original URL hash contains a chat ID (has priority)
				// Use originalHashChatId (read before anything could modify it)
				if (originalHashChatId) {
					console.debug(
						'[+page.svelte] [TAB RELOAD] Original URL hash contains chat ID, loading hash chat (hash has priority):',
						originalHashChatId
					);
					// Load the hash chat instead of last opened chat
					isProcessingInitialHash = true;
					if (!teamChatLinkNeedsValidation(originalHashChatId)) {
						await replayChatDeepLink(originalHashChatId);
					}
					isProcessingInitialHash = false;
				} else {
					// Check if hash is settings - if so, we already processed it, now load last_opened chat
					const currentHash = browser ? window.location.hash : '';
					const { parseDeepLink } = await import('@repo/ui');
					const parsed = currentHash ? parseDeepLink(currentHash) : null;
					const isSettingsHash = parsed?.type === 'settings';

					// If hash is settings, we already processed it above, now load last_opened chat
					// If no hash or hash is not settings, check if we should load last_opened chat
					if (!currentHash || isSettingsHash) {
						try {
							// Load from IndexedDB (local state) instead of server state
							const { userDB } = await import('@repo/ui');
							const localProfile = await userDB.getUserProfile();
							const lastOpenedChatId = localProfile?.last_opened;

							// Skip if last_opened is a signup step (already handled with priority 1)
							if (lastOpenedChatId && isSignupPath(lastOpenedChatId)) {
								console.debug(
									'[+page.svelte] [TAB RELOAD] Skipping last_opened chat - it is a signup step (already handled)'
								);
								return;
							}

							if (!lastOpenedChatId) {
								return;
							}

							// Handle "new chat window" case
							if (lastOpenedChatId === '/chat/new' || lastOpenedChatId === 'new') {
								console.debug(
									'[+page.svelte] [TAB RELOAD] Last opened was new chat window, clearing active chat'
								);
								// Clear active chat to show new chat window
								// The ActiveChat component will show the new chat interface when no chat is selected
								activeChatStore.clearActiveChat();
								return;
							}

							// Don't auto-load last opened chat — stay on new chat page.
							// The "Continue where you left off" resume card will show the link.
							console.debug(
								'[+page.svelte] [TAB RELOAD] Staying on new chat page, resume card will show last opened chat:',
								lastOpenedChatId
							);
							activeChatStore.clearActiveChat();
						} catch (error) {
							console.error('[+page.svelte] Error loading last opened chat from IndexedDB:', error);
						}
					}
				}
			}
		}

		// Clear signup hash after processing (if it was present) to keep URL clean
		// (similar to how chat deep links are cleared after loading)
		if (hasSignupHash) {
			replaceState(window.location.pathname + window.location.search, {});
		}

		// Handle other deep links using unified handler (settings, embed, signup)
		// Note: Chat deep links are already processed at the very start of onMount
		// Only process non-chat deep links here
		if (
			window.location.hash &&
			!originalHashChatId &&
			readWorkspaceHashRoute(window.location.hash).workspace === 'chats'
		) {
			const handlers = createDeepLinkHandlers();
			await processDeepLink(window.location.hash, handlers);
		}

		// Remove initial load state after a small delay
		setTimeout(() => {
			console.debug('[+page.svelte] setTimeout for isInitialLoad finished');
			isInitialLoad = false;
		}, 100);

		// Listen for ChatHeader arrow navigation events from chatNavigationStore.
		// These fire when the user clicks prev/next arrows in the chat header banner.
		// Works even when the sidebar is closed because the store holds the chat list.
		window.addEventListener('chatHeaderNavigation', handleChatHeaderNavigation);

		chatTitleUpdateHandler = (event: Event) => {
			const detail = event instanceof CustomEvent ? event.detail : null;
			const chatId = detail?.chat_id || detail?.chat?.chat_id;
			if (!chatId || chatId === $activeChatStore) {
				void updateBrowserChatTitle($activeChatStore);
			}
		};
		chatSyncService.addEventListener('chatUpdated', chatTitleUpdateHandler);

		// Listen for pending deep link processing after successful login
		// This handles cases where user opened a deep link while not authenticated
		const pendingDeepLinkHandlerWrapper = (event: Event) => {
			if (
				event instanceof CustomEvent &&
				event.detail &&
				typeof event.detail === 'object' &&
				'hash' in event.detail
			) {
				handlePendingDeepLink(event as CustomEvent<{ hash: string }>);
			}
		};
		pendingDeepLinkHandler = pendingDeepLinkHandlerWrapper;
		window.addEventListener('processPendingDeepLink', pendingDeepLinkHandlerWrapper);

		// BFCACHE / PAGE RESUME FIX: On Safari (especially iPad), pages can be restored
		// from BFCache (back-forward cache) with the entire Svelte app state frozen —
		// including activeChatStore holding a stale chat ID. Since onMount does NOT re-run
		// on BFCache restore, the defense-in-depth guard that clears activeChatStore on
		// init never fires. This causes the old "last opened" chat to remain visible
		// instead of showing the welcome screen with a "Continue where you left off"
		// resume card.
		//
		// The same problem occurs on visibilitychange after a long background period:
		// the WebSocket disconnects (clearing phasedSyncState guards), but the stale
		// activeChatStore value persists. When the fresh sync runs, the old chat stays
		// visible because nothing clears it.
		//
		// Fix: on pageshow (BFCache restore) and visibilitychange (tab/app resume),
		// clear the active chat so the sync-driven resume card flow takes over.
		const handleBfcacheRestore = (event: PageTransitionEvent) => {
			if (!event.persisted) return;

			const currentHash = window.location.hash;
			const hasHashChat = !!getHashParam(currentHash, 'chat-id');

			console.info(
				'[+page.svelte] [BFCACHE] Page restored from BFCache — clearing stale active chat',
				{ hasHashChat, currentHash }
			);

			// Don't interfere if there's a hash chat in the URL — that takes priority
			if (hasHashChat) {
				console.debug('[+page.svelte] [BFCACHE] Hash chat present, skipping active chat clear');
				return;
			}

			// Clear the stale active chat from the BFCache-restored state.
			// This ensures the user sees the welcome screen with the "Continue where you
			// left off" resume card instead of a potentially stale chat view.
			// The WebSocket reconnection (handled by websocketService.ts pageshow handler)
			// will trigger a fresh phased sync, which populates the resume card data.
			activeChatStore.clearActiveChat();
		};
		bfcacheRestoreHandler = handleBfcacheRestore;
		window.addEventListener('pageshow', handleBfcacheRestore);

		// Startup can replace the hash before the normal deep-link pass reaches it.
		// The same consumer also handles a workflow's client-side return to root.
		workflowHandoffReady = true;
		await consumePendingWorkflowClarification();
		console.debug('[+page.svelte] onMount finished');

		// --- Media mode ready signal ---
		// After all initialization, wait for fonts to load then signal that the app
		// is ready for screenshot capture. The parent iframe (DeviceIframe) watches
		// for this class via MutationObserver.
		if (browser && document.body.classList.contains('media-mode')) {
			// Wait for fonts + one animation frame for paint to settle
			await document.fonts.ready;
			requestAnimationFrame(() => {
				document.body.classList.add('media-app-ready');
				console.debug('[+page.svelte] media-app-ready signal emitted');
			});
		}
	}));

	// Cleanup function for onDestroy
	onDestroy(() => {
		failAuthBootstrapReadiness(authBootstrapToken);
		voiceCallController.hangup();
		pendingAuthenticatedDeepLinkCleanup?.();
		pendingAuthenticatedDeepLinkCleanup = null;
		window.removeEventListener('hashchange', handleHashChange);
		window.removeEventListener('popstate', handleHashChange);
		document.documentElement.removeAttribute('data-hash-router-ready');
		if (handleWebSocketAuthError) {
			webSocketService.removeEventListener('authError', handleWebSocketAuthError);
		}
		// Unregister admin status update handler
		if (handleAdminStatusUpdate) {
			webSocketService.off('user_admin_status_updated', handleAdminStatusUpdate);
		}
		// Only unregister payment handlers if they were registered
		if (!wasInSignupProcessAtMount && handlePaymentCompleted && handlePaymentFailed) {
			webSocketService.off('payment_completed', handlePaymentCompleted);
			webSocketService.off('payment_failed', handlePaymentFailed);
		}
		// Remove pending deep link event listener
		if (pendingDeepLinkHandler) {
			window.removeEventListener('processPendingDeepLink', pendingDeepLinkHandler);
		}
		// Remove demo chat selection event listener
		window.removeEventListener('demoChatSelected', handleDemoChatSelected);
		// Remove ChatHeader arrow navigation event listener
		window.removeEventListener('chatHeaderNavigation', handleChatHeaderNavigation);
		if (chatTitleUpdateHandler) {
			chatSyncService.removeEventListener('chatUpdated', chatTitleUpdateHandler);
		}
		// Remove BFCache restore handler
		if (bfcacheRestoreHandler) {
			window.removeEventListener('pageshow', bfcacheRestoreHandler);
		}
		if (globalOpenSearchShortcutHandler) {
			window.removeEventListener('keydown', globalOpenSearchShortcutHandler, true);
		}
		if (edgeSwipeTouchStartHandler) {
			window.removeEventListener('touchstart', edgeSwipeTouchStartHandler);
		}
		if (edgeSwipeTouchMoveHandler) {
			window.removeEventListener('touchmove', edgeSwipeTouchMoveHandler);
		}
		if (edgeSwipeTouchEndHandler) {
			window.removeEventListener('touchend', edgeSwipeTouchEndHandler);
			window.removeEventListener('touchcancel', edgeSwipeTouchEndHandler);
		}
		// Note: hashchange, visibilitychange, and beforeunload handlers are cleaned up automatically on page unload
	});

	/**
	 * Keep non-authenticated users on the welcome screen unless a local draft exists.
	 * CRITICAL: Check for existing sessionStorage drafts first - if user has unsaved work,
	 * we should restore their most recent draft instead of showing an empty new-chat screen.
	 */
	async function loadDemoWelcomeChat() {
		console.debug('[+page.svelte] loadDemoWelcomeChat called for non-authenticated user');

		// CRITICAL: Check if user has any sessionStorage drafts (new chat drafts)
		// If so, load the most recent one instead of the neutral welcome state.
		const draftChatIds = getAllDraftChatIdsWithDrafts();
		if (draftChatIds.length > 0) {
			// User has unsaved drafts - load the most recent one
			// The draft IDs are ordered by when they were added, so the last one is most recent
			const mostRecentDraftId = draftChatIds[draftChatIds.length - 1];
			const draftContent = loadSessionStorageDraft(mostRecentDraftId);

			if (draftContent) {
				console.debug(
					`[+page.svelte] Found sessionStorage draft for non-auth user, restoring draft chat: ${mostRecentDraftId}`
				);

				// Create a virtual chat object for the draft
				const now = Math.floor(Date.now() / 1000);
				const virtualChat: Chat = {
					chat_id: mostRecentDraftId,
					encrypted_title: null,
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

				// Wait for activeChat component to be ready
				const waitForActiveChatForDraft = async (retries = 20): Promise<void> => {
					if (activeChat) {
						// Set the phased sync state to NEW_CHAT_SENTINEL to indicate we're in draft mode
						phasedSyncState.setCurrentActiveChatId(NEW_CHAT_SENTINEL);
						activeChatStore.setActiveChat(mostRecentDraftId);
						activeChat.loadChat(virtualChat);
						console.debug(
							`[+page.svelte] ✅ SessionStorage draft chat loaded successfully: ${mostRecentDraftId}`
						);
						return;
					} else if (retries > 0) {
						await new Promise((resolve) => setTimeout(resolve, 50));
						return waitForActiveChatForDraft(retries - 1);
					} else if (await waitForActiveChatSurface()) {
						return waitForActiveChatForDraft(0);
					} else {
						console.error(
							'[+page.svelte] ⚠️ activeChat not ready after retries - draft may not load'
						);
					}
				};

				await waitForActiveChatForDraft();
				return; // Successfully loaded draft, don't show empty welcome screen
			}
		}

		console.debug('[+page.svelte] No sessionStorage drafts found, showing guest welcome screen');
		activeChatStore.clearActiveChat();
	}

	/**
	 * Stay on new chat page for authenticated users.
	 * The "Continue where you left off" resume card in ActiveChat.svelte will show
	 * a link to the last opened chat, letting the user decide whether to open it.
	 */
	async function loadLastOpenedChatOrCreateNew() {
		if (browser && readWorkspaceHashRoute(window.location.hash).workspace !== 'chats') return;
		console.debug(
			'[+page.svelte] Staying on new chat page for authenticated user (resume card will show last opened chat)'
		);
		activeChatStore.clearActiveChat();
	}

	async function consumePendingWorkflowClarification(): Promise<void> {
		if (workflowHandoffInFlight || sessionStorage.getItem('workflow_clarification_new_chat') !== 'true') return;
		const pending = sessionStorage.getItem('workflow_clarification_pending_message');
		if (!pending) return;
		workflowHandoffInFlight = true;
		try {
			await processDeepLink(`#message=${encodeURIComponent(pending)}`, createDeepLinkHandlers());
		} finally {
			workflowHandoffInFlight = false;
		}
	}

	/**
	 * Create deep link handlers for unified processing
	 */
	function createDeepLinkHandlers(): DeepLinkHandlers {
		return {
			onChat: async (
				chatId: string,
				messageId?: string | null,
				scrollToLatestResponse?: boolean,
				embedId?: string | null,
				autoplayVideo?: boolean,
				teamId?: string | null
			) => {
				const request = { hash: window.location.hash, ownerId: get(userProfile).user_id || '', teamId: get(activeTeamId) };
				if (chatDeepLinkInFlight?.hash === request.hash && chatDeepLinkInFlight.ownerId === request.ownerId &&
					chatDeepLinkInFlight.teamId === request.teamId) return;
				chatDeepLinkInFlight = request;
				// Update originalHashChatId to reflect the new hash (important for sync completion handler)
				originalHashChatId = chatId;
				originalChatDeepLinkHash = window.location.hash;

				// Mark as processing initial hash load (for hashchange handler)
				isProcessingInitialHash = true;
				deepLinkProcessed = true; // Mark that a deep link was processed

				try {
					await handleChatDeepLink(chatId, messageId, scrollToLatestResponse, embedId, autoplayVideo, teamId);
				} finally {
					if (chatDeepLinkInFlight === request) {
						chatDeepLinkInFlight = null;
						isProcessingInitialHash = false;
					}
				}
			},
			onSettings: (path: string, fullHash: string) => {
				deepLinkProcessed = true; // Mark that a deep link was processed
				processSettingsDeepLink(fullHash);
			},
			onSignup: (step: string) => {
				deepLinkProcessed = true; // Mark that a deep link was processed
				handleSignupDeepLink(step);
				// Clear the hash after processing to keep URL clean
				replaceState(window.location.pathname + window.location.search, {});
			},
			onEmbed: handleEmbedDeepLink,
			onNoHash: async () => {
				// Auth cleanup can clear the URL before the saved target is replayed.
				if (parseDeepLink(sessionStorage.getItem('pendingDeepLink') ?? '')?.type === 'chat') return;
				// A delayed chat startup callback must not reset a workspace detail.
				if (browser && readWorkspaceHashRoute(window.location.hash).workspace !== 'chats') return;
				// Handle the case where no hash is present - load appropriate default chat
				const isAuth = $authStore.isAuthenticated;
				console.debug('[+page.svelte] onNoHash: Determining default chat to load', { isAuth });

				// CRITICAL: Do NOT override a new-chat session with a default guest action.
				// When the user clicks "new chat", handleNewChatClick() in ActiveChat calls
				// activeChatStore.clearActiveChat() which sets hash to '' and fires a hashchange.
				// If the programmatic-guard 100ms window has expired (can happen on slow mobile
				// or when the async import below takes time), onNoHash fires and would call
				// loadDemoWelcomeChat, overwriting the new-chat state. Guard against this with
				// the phasedSyncState sentinel that handleNewChatClick sets before clearing the hash.
				if (get(phasedSyncState).currentActiveChatId === NEW_CHAT_SENTINEL) {
					console.debug(
						'[+page.svelte] onNoHash: user is in new-chat mode, skipping default chat load'
					);
					return;
				}

				if (isAuth) {
					// For authenticated users: try to load last_opened chat, otherwise create new chat
					await loadLastOpenedChatOrCreateNew();
				} else {
					// For non-authenticated users: restore draft if present, otherwise show welcome.
					await loadDemoWelcomeChat();
				}
			},
			onNotFound: (failedPath: string) => {
				// /#404=<path> fired from catch-all server route or back-navigation
				console.debug('[+page.svelte] onNotFound deep link:', failedPath);
				history.replaceState(null, '', '/');
				notFoundPathStore.set(failedPath);
			},
			onCompose: async () => {
				deepLinkProcessed = true;
				// Preserve the same guest draft recovery as an ordinary app visit.
				if (!$authStore.isAuthenticated && !$activeChatStore && getAllDraftChatIdsWithDrafts().length) {
					await loadDemoWelcomeChat();
					await tick();
				}
				composerFocusRequested.set(true);
			},
			onMessage: async (messageText: string, autoSend: boolean, newChat = false) => {
				deepLinkProcessed = true;
				console.debug('[+page.svelte] onMessage deep link:', { autoSend, length: messageText.length });
				const workflowClarification = sessionStorage.getItem('workflow_clarification_new_chat') === 'true';
				if (workflowClarification || newChat) {
					sessionStorage.removeItem('workflow_clarification_new_chat');
					sessionStorage.removeItem('workflow_clarification_pending_message');
					// Reset ActiveChat's current chat, draft context and temporary ID before
					// dispatching the prefill. Clearing only the store can reuse an open chat.
					if (activeChat?.resetToNewChat) await activeChat.resetToNewChat();
					else activeChatStore.setWithoutHashUpdate(null);
				}
				// Store message for MessageInput to pick up via custom event
				// Docs links open a new-chat draft when no chat is active. In-chat
				// fallback links keep the current chat and only prefill its composer.
				if (!$activeChatStore) {
					activeChatStore.clearActiveChat();
				}
				// Dispatch after a short delay to let ActiveChat mount and render MessageInput
				setTimeout(() => {
					window.dispatchEvent(new CustomEvent('docsMessagePrefill', {
						// A new message that ends with a space is a beginning to finish (documentation of a skill).
						detail: { text: messageText, autoSend, starter: newChat && messageText.endsWith(' ') }
					}));
				}, 500);
			},
			onPair: (token: string) => {
				// Set the token store BEFORE navigating so SettingsSessionsConfirmPair reads it on mount.
				pendingPairToken.set(token);
				panelState.openSettings();
				settingsDeepLink.set('account/security/sessions/confirm-pair');
			},
			requiresAuthentication,
			chatRequiresAuthentication,
			isAuthenticated: () => $authStore.isAuthenticated,
			openSettings: () => panelState.openSettings(),
			openLogin: () => {
				if (parseDeepLink(sessionStorage.getItem('pendingDeepLink') ?? '')?.type === 'chat') {
					activeChatStore.setWithoutHashUpdate(null);
				}
				pendingDeepLinkLoginRequested = true;
			},
			setSettingsDeepLink: (path: string) => settingsDeepLink.set(path)
		};
	}

	/**
	 * Handle hash changes after page load
	 * Uses unified deep link handler to avoid collisions
	 *
	 * CRITICAL: Ignores programmatic hash updates to prevent infinite loops
	 */
	async function handleHashChange(event?: HashChangeEvent | PopStateEvent) {
		// CRITICAL: Check programmatic-update guard SYNCHRONOUSLY before any await.
		// The previous pattern did `await import('@repo/ui')` first, which takes ~10-50ms
		// on mobile. By the time isProgrammaticHashUpdate() was called, the 100ms guard
		// window had already expired, causing programmatic hash clears (from clearActiveChat
		// in handleNewChatClick) to be treated as real user navigation — triggering
		// loadDemoWelcomeChat and overwriting the new-chat state just as the user sent a message.
		const newHash = window.location.hash;
		workspaceHash = newHash;
		if (readWorkspaceHashRoute(newHash).workspace !== 'chats') {
			console.debug('[+page.svelte] Workspace hash changed:', newHash);
			const oldUrl = event instanceof HashChangeEvent && event.oldURL ? new URL(event.oldURL) : null;
			processWorkspaceSettingsPath(newHash, oldUrl ? oldUrl.pathname + oldUrl.search + oldUrl.hash : undefined);
			return;
		}
		const hashChatId = getHashParam(newHash, 'chat-id');
		if (event && hashChatId && hashChatId !== $activeChatStore &&
			!isProgrammaticHashUpdate() && !isProgrammaticEmbedHashUpdate() &&
			import.meta.env.VITE_OPENMATES_RUST_CORE === '1') {
			cancelOpenedChatStartup(hashChatId);
		}
		const hashEmbedId = getHashParam(newHash, 'embed-id') ?? getHashParam(newHash, 'embed_id');
		const hashMessageId = getHashParam(newHash, 'message-id') ?? getHashParam(newHash, 'message_id') ?? getHashParam(newHash, 'messageid');
		// Canonical fullscreen writes publish their target before the host resolves.
		// A matching loaded chat alone cannot identify an echo: email/PWA activation
		// can request a different (including missing) embed in that same chat.
		const isEmbedRouteEcho = !!hashChatId && !!hashEmbedId &&
			$activeChatStore === hashChatId && activeChat?.getCurrentChatId() === hashChatId &&
			!teamChatLinkNeedsValidation(hashChatId) && fullscreenRouteChatId === hashChatId &&
			get(embedFullscreenRouteStore).activeEmbedId === hashEmbedId &&
			(!hashMessageId || get(messageHighlightStore) === hashMessageId);

		if (isProgrammaticHashUpdate() || isProgrammaticEmbedHashUpdate()) {
			if (!hashChatId || (lastLoadedChatId === hashChatId && (!hashEmbedId || isEmbedRouteEcho))) {
				console.debug('[+page.svelte] Ignoring programmatic hash update');
				return;
			}

			console.debug(
				'[+page.svelte] Processing programmatic hash update because chat is not loaded yet:',
				hashChatId
			);
		}

		// Suppress only an already-open/in-flight target, preserving its host instead
		// of loading the chat and reopening the same fullscreen a second time.
		if (isEmbedRouteEcho) {
			console.debug('[+page.svelte] Ignoring current fullscreen route echo:', hashEmbedId);
			return;
		}

		if (hashChatId && $activeChatStore !== hashChatId && !teamChatLinkNeedsValidation(hashChatId)) {
			activeChatStore.setWithoutHashUpdate(hashChatId);
		}

		console.debug('[+page.svelte] Hash changed:', newHash);
		if (parseDeepLink(newHash)?.type === 'chat') {
			originalHashChatId = hashChatId;
			originalChatDeepLinkHash = newHash;
		}

		const handlers = createDeepLinkHandlers();
		await processDeepLink(newHash, handlers);
		const settingsPathFromCombinedHash = hashChatId ? getSettingsPathFromHash(newHash) : null;
		if (settingsPathFromCombinedHash) {
			processSettingsDeepLink(buildSettingsHash(settingsPathFromCombinedHash));
		}

		const hashTeamId = getHashParam(newHash, 'team-id');
		if (
			hashChatId &&
			(!hashTeamId || authorizedTeamDeepLink === `${hashChatId}/${hashTeamId}`) &&
			activeChat &&
			$authStore.isAuthenticated &&
			lastLoadedChatId !== hashChatId &&
			!isStaticPublicChatTarget(hashChatId) &&
			!isAnonymousChatId(hashChatId)
		) {
			try {
				await chatDB.init();
				const localDraftChat = mergeCachedDraftFields(
					await chatDB.getRawChat(hashChatId).catch(() => null),
					hashChatId
				);
				if (localDraftChat?.encrypted_draft_md || localDraftChat?.encrypted_draft_preview) {
					console.debug(`[+page.svelte] Loading local draft chat after hash processing: ${hashChatId}`);
					activeChat.loadChat(localDraftChat);
					lastLoadedChatId = hashChatId;
				}
			} catch (error) {
				console.warn(`[+page.svelte] Local draft hash fallback failed for ${hashChatId}:`, error);
			}
		}
	}

	// Add handler for chatSelected event
	// FIXED: Improved retry mechanism with multiple attempts to ensure chat loads for SEO
	async function handleChatSelected(event: CustomEvent, shouldContinue: () => boolean = () => true) {
		if (!shouldContinue()) return;
		const selectedChat: Chat = event.detail.chat;
		const preserveActiveComposer = event.detail.preserveActiveComposer === true;
		console.debug('[+page.svelte] Received chatSelected event:', selectedChat.chat_id); // Use chat_id
		notFoundPathStore.set(null);

		// Retry mechanism with multiple attempts to ensure chat loads (critical for SEO)
		const loadChatWithRetry = async (retries = 20): Promise<void> => {
			if (!shouldContinue()) return;
			if (activeChat) {
				console.debug('[+page.svelte] activeChat ready, loading chat:', selectedChat.chat_id);
				activeChat.loadChat(selectedChat, { preserveActiveComposer });
				lastLoadedChatId = selectedChat.chat_id;
				console.debug('[+page.svelte] ✅ Successfully called loadChat for:', selectedChat.chat_id);
				return;
			} else if (retries > 0) {
				// Wait a bit longer on first few retries, then shorter waits
				const delay = retries > 10 ? 50 : 100;
				console.debug(
					`[+page.svelte] activeChat not ready yet, retrying in ${delay}ms (${retries} retries left)...`
				);
				await new Promise((resolve) => setTimeout(resolve, delay));
				return loadChatWithRetry(retries - 1);
			} else {
				console.error(
					'[+page.svelte] ⚠️ activeChat ref still not available after all retries - chat may not load for SEO'
				);
			}
		};

		await loadChatWithRetry();
		if (!shouldContinue()) return;

		// Explicit chat navigation moves focus into the selected chat. Persisting
		// the draft that is already open is only an identity/header transition;
		// moving focus then would interrupt the user's active composer.
		if (!preserveActiveComposer) {
			document.getElementById('main-chat')?.focus();
		}

		// Optionally close Activity History on mobile after selection
		// if ($panelState.isMobileView) { // Assuming isMobileView is exposed or checked
		//    panelState.toggleActivityHistory(); // Or a specific close action
		// }
	}

	/**
	 * Handle demo chat selected from embed preview cards (ExampleChatsGroup)
	 * These are community demo chats rendered inside message content that need
	 * to be loaded when clicked. Unlike sidebar clicks which use Svelte events,
	 * embed cards use window events because they're nested deep in the component tree.
	 */
	async function handleDemoChatSelected(event: Event) {
		console.log('[+page.svelte] === handleDemoChatSelected START ===');
		const customEvent = event as CustomEvent;
		const selectedChat: Chat = customEvent.detail?.chat;
		if (!selectedChat?.chat_id) {
			console.warn('[+page.svelte] demoChatSelected event missing chat data:', customEvent.detail);
			return;
		}

		console.log(
			'[+page.svelte] Received demoChatSelected event:',
			selectedChat.chat_id,
			'title:',
			selectedChat.title
		);
		console.log('[+page.svelte] activeChat ref available:', !!activeChat);

		const loadChatWithRetry = async (retries = 20): Promise<void> => {
			if (activeChat) {
				console.log('[+page.svelte] activeChat ready, loading demo chat:', selectedChat.chat_id);
				try {
					await activeChat.loadChat(selectedChat);
					lastLoadedChatId = selectedChat.chat_id;
					console.log(
						'[+page.svelte] Successfully called loadChat for demo chat:',
						selectedChat.chat_id
					);
				} catch (error) {
					console.error(
						'[+page.svelte] ERROR in loadChat for demo chat:',
						selectedChat.chat_id,
						error
					);
				}
				return;
			} else if (retries > 0) {
				console.log('[+page.svelte] activeChat not ready, retrying...', retries, 'retries left');
				const delay = retries > 10 ? 50 : 100;
				await new Promise((resolve) => setTimeout(resolve, delay));
				return loadChatWithRetry(retries - 1);
			} else {
				console.error(
					'[+page.svelte] activeChat not available for demo chat load after all retries'
				);
			}
		};

		await loadChatWithRetry();
		console.log('[+page.svelte] === handleDemoChatSelected END ===');
	}

	/**
	 * Handle chat navigation from ChatHeader prev/next arrows.
	 * Dispatched by chatNavigationStore.navigatePrev()/navigateNext() as a
	 * 'chatHeaderNavigation' window event. This works even when the sidebar
	 * (Chats.svelte) is closed because the store persists the chat list.
	 *
	 * The event detail contains { chat, scrollToTop } — we pass scrollToTop
	 * through to loadChat so the chat always starts scrolled to the top,
	 * showing the ChatHeader banner.
	 */
	async function handleChatHeaderNavigation(event: Event) {
		const customEvent = event as CustomEvent;
		const selectedChat: Chat = customEvent.detail?.chat;
		const scrollToTop: boolean = customEvent.detail?.scrollToTop ?? false;

		if (!selectedChat?.chat_id) {
			console.warn(
				'[+page.svelte] chatHeaderNavigation event missing chat data:',
				customEvent.detail
			);
			return;
		}

		console.debug(
			'[+page.svelte] ChatHeader arrow navigation to:',
			selectedChat.chat_id,
			'scrollToTop:',
			scrollToTop
		);

		const loadChatWithRetry = async (retries = 20): Promise<void> => {
			if (activeChat) {
				await activeChat.loadChat(selectedChat, { scrollToTop });
				lastLoadedChatId = selectedChat.chat_id;
				window.dispatchEvent(
					new CustomEvent('globalChatSelected', {
						detail: { chat: selectedChat },
						bubbles: true,
						composed: true
					})
				);
				return;
			} else if (retries > 0) {
				const delay = retries > 10 ? 50 : 100;
				await new Promise((resolve) => setTimeout(resolve, delay));
				return loadChatWithRetry(retries - 1);
			} else {
				console.error(
					'[+page.svelte] activeChat not available for ChatHeader navigation after all retries'
				);
			}
		};

		await loadChatWithRetry();
	}

	// Reset the active chat UI when the sidebar reports that a chat was deselected (e.g., after deletion)
	async function handleChatDeselected() {
		if (activeChat?.resetToNewChat) {
			console.debug(
				'[+page.svelte] chatDeselected event received - resetting ActiveChat to new chat state'
			);
			await activeChat.resetToNewChat();
		}
	}

	// Present the split layout before mounting the sidebar list. Cancel both
	// frames on close/reopen; the list stays mounted while the closing animation
	// plays so the sidebar never slides out empty, then it is unmounted.
	let sidebarContentReady = $state(false);
	let runningChatsRevealPending = false;
	function revealRunningChats(): void {
		panelState.openChats();
		if (sidebarContentReady) {
			window.dispatchEvent(new Event('openmates-reveal-running-chats'));
		} else {
			runningChatsRevealPending = true;
		}
	}
	$effect(() => {
		if (!$panelState.isActivityHistoryOpen) {
			const unmountTimer = setTimeout(() => { sidebarContentReady = false; }, getSidebarAnimationMs() + 50);
			return () => clearTimeout(unmountTimer);
		}
		let secondFrame = 0;
		const firstFrame = requestAnimationFrame(() => {
			secondFrame = requestAnimationFrame(() => {
				sidebarContentReady = true;
				// Focus the close button once the list is mounted (user-initiated opens only).
				tick().then(() => {
					if (runningChatsRevealPending) {
						runningChatsRevealPending = false;
						window.dispatchEvent(new Event('openmates-reveal-running-chats'));
					}
					focusSidebarAfterOpen(sidebarElement);
				});
			});
		});
		return () => { cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame); };
	});

	// Focus returns to the header menu button after the sidebar closes.
	let sidebarWasOpen = false;
	$effect(() => {
		const open = $panelState.isActivityHistoryOpen;
		if (open === sidebarWasOpen) return;
		sidebarWasOpen = open;
		if (open) return;
		return restoreMenuButtonFocus(sidebarElement);
	});

	onMount(() => trackMenuButtonPress());

	function handleSidebarEscape(event: KeyboardEvent): void {
		if (!$panelState.isActivityHistoryOpen) return;
		if (!shouldCloseSidebarOnEscape(event, sidebarOverlayLayout, readSidebarEscapeContext(sidebarElement))) return;
		event.preventDefault();
		panelState.closeChats();
	}


	// Opt-in shared Rust core (build-time VITE_OPENMATES_RUST_CORE === '1'). In default
	// builds the condition folds to false and this block and its imports are removed.
	// Rust feeds the normal ActiveChat history (rustChatHistoryBootstrap.ts).
	if (import.meta.env.VITE_OPENMATES_RUST_CORE === '1' && browser) {
		// Start at component setup (before children mount), not in onMount: the
		// deep-link chat open runs before this page's onMount and must wait for the
		// Rust history source instead of racing its dynamic import.
		let dispose = () => {};
		let disposed = false;
		const installing = import('$lib/rustCore/rustChatHistoryBootstrap')
			.then(({ installRustChatHistory }) => { if (!disposed) dispose = installRustChatHistory(); });
		declareRustChatHistorySource(installing);
		onDestroy(() => { disposed = true; dispose(); });
	}
</script>

<!-- SEO meta tags - client-side with translations -->
<svelte:head>
	<title>{seoTitle}</title>
	<meta name="description" content={seoDescription} />
	<meta name="keywords" content={seoKeywords} />

	<!-- hreflang tags for multi-language SEO - generated from single source of truth -->
	{#each LANGUAGE_CODES as lang}
		<link rel="alternate" hreflang={lang} href="https://openmates.org/?lang={lang}" />
	{/each}
	<link rel="alternate" hreflang="x-default" href="https://openmates.org/" />

	<meta property="og:title" content={seoTitle} />
	<meta property="og:description" content={seoDescription} />
	<meta property="og:type" content="website" />
	<meta property="og:url" content="https://openmates.org" />
	<meta property="og:image" content="https://openmates.org/images/og-image.jpg" />
	<meta property="og:site_name" content="OpenMates" />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={seoTitle} />
	<meta name="twitter:description" content={seoDescription} />
	<meta name="twitter:image" content="https://openmates.org/images/og-image.jpg" />
	<link rel="canonical" href="https://openmates.org" />
</svelte:head>

<svelte:window bind:innerWidth={viewportWidth} onkeydown={handleSidebarEscape} />

{#if retainedWorkspaceRoute.workspace !== 'chats'}
<div hidden={!!accountReturnHash} inert={!!accountReturnHash} style:display={accountReturnHash ? 'none' : 'contents'}>
{#if retainedWorkspaceRoute.workspace === 'apps'}
	<AppsRoute activeHash={accountReturnHash ?? page.url.hash} />
{:else if retainedWorkspaceRoute.workspace === 'workflows'}
	<WorkflowsRoute />
{:else if retainedWorkspaceRoute.workspace === 'projects'}
	<ProjectsRoute quickCreate={quickCreateKind ? {
		kind: quickCreateKind,
		ready: authSessionValidated && !$isInSignupProcess,
		onClose: closeQuickCreate,
	} : null} />
{:else if retainedWorkspaceRoute.workspace === 'plan-detail'}
	{#key retainedWorkspaceRoute.itemId}
		<PlanDetailRoute planId={retainedWorkspaceRoute.itemId} />
	{/key}
{:else if retainedWorkspaceRoute.workspace === 'tasks'}
	{#key retainedWorkspaceRoute.itemId}
		<TasksRoute taskId={retainedWorkspaceRoute.itemId} />
	{/key}
{/if}
</div>
{/if}
{#if workspaceHashRoute.workspace === 'chats' || accountReturnHash}
<!-- Accessibility: skip navigation link for keyboard users (WCAG 2.4.1) -->
<a href="#main-chat" class="skip-link">{$text('navigation.skip_to_content')}</a>

<!-- Notification overlay - positioned outside main-content to stay visible when chats menu is open on mobile -->
<NotificationStack />

<!-- Dim backdrop behind the overlay sidebar (small viewports only); tapping it closes the sidebar. -->
<button
	class="sidebar-backdrop"
	class:visible={$panelState.isActivityHistoryOpen}
	class:edge-dragging={edgeSwipeDragging && (edgeSwipeTarget === 'open-chats' || edgeSwipeTarget === 'close-chats')}
	data-testid="sidebar-backdrop"
	style={`--chat-drag-progress: ${edgeSwipeProgress};`}
	tabindex="-1"
	aria-hidden="true"
	onclick={() => panelState.closeChats()}
></button>

<div
	class="sidebar"
	class:closed={!$panelState.isActivityHistoryOpen}
	class:edge-dragging={edgeSwipeDragging && (edgeSwipeTarget === 'open-chats' || edgeSwipeTarget === 'close-chats')}
	data-testid="chat-sidebar"
	bind:this={sidebarElement}
	tabindex="-1"
	aria-label={$text('common.chats')}
	style={`--chat-drag-offset: ${edgeSwipeChatOffsetPx}px;`}
>
	{#if sidebarContentReady}
		<!-- Sidebar content stays mounted while the closing animation plays -->
		<div class="sidebar-content">
			<Chats on:chatSelected={handleChatSelected} on:chatDeselected={handleChatDeselected} />
		</div>
	{/if}
</div>

<div
	class="main-content"
	data-testid="main-content"
	use:fitVisualViewport
	inert={sidebarOverlayLayout && $panelState.isActivityHistoryOpen}
	class:menu-closed={!$panelState.isActivityHistoryOpen}
	class:edge-dragging={edgeSwipeDragging &&
		(edgeSwipeTarget === 'open-chats' || edgeSwipeTarget === 'close-chats')}
	class:settings-edge-dragging={edgeSwipeDragging &&
		(edgeSwipeTarget === 'open-settings' || edgeSwipeTarget === 'close-settings')}
	class:initial-load={isInitialLoad}
	style={`--dev-console-height: ${devConsoleOpen ? DEV_CONSOLE_HEIGHT : 0}px; --chat-drag-offset: ${edgeSwipeChatOffsetPx}px; --settings-drag-offset: ${edgeSwipeSettingsOffsetPx}px; --settings-drag-width: ${edgeSwipeSettingsWidthPx}px; --settings-drag-gap: ${edgeSwipeProgress * 20}px;`}
>
	<Header context="webapp" isLoggedIn={$authStore.isAuthenticated} />
	<div
		class="chat-container"
		class:menu-open={$panelState.isSettingsOpen}
		class:authenticated={$authStore.isAuthenticated}
		class:signup-process={$isInSignupProcess}
	>
		<div class="chat-wrapper" id="main-chat" tabindex="-1">
			<!-- ActiveChat component - loads welcome chat via JS for PWA -->
			<div class="chat-interaction-surface" inert={settingsOverlayOpen}>
				<ActiveChat
					bind:this={activeChat}
					globalVoiceCallControlsVisible={showGlobalVoiceCall}
					onVisibleChatReady={(chatId) => { visibleChatReadyId = chatId; }}
				/>
			</div>
		</div>
		<!-- Dim backdrop behind the settings overlay (small screens): tapping it closes the menu. -->
		<button
			class="settings-chat-backdrop"
			class:visible={settingsOverlayOpen}
			class:edge-dragging={edgeSwipeDragging &&
				(edgeSwipeTarget === 'open-settings' || edgeSwipeTarget === 'close-settings')}
			data-testid="settings-chat-backdrop"
			style={`--settings-drag-progress: ${edgeSwipeProgress};`}
			tabindex="-1"
			aria-hidden="true"
			onclick={() => window.dispatchEvent(new CustomEvent('closeSettingsMenu'))}
		></button>
		<div class="settings-wrapper">
			<Settings isLoggedIn={$authStore.isAuthenticated} on:chatSelected={handleChatSelected} />
		</div>
	</div>

	<!-- Developer console — only rendered when activated via /#console-on hash -->
	{#if devConsoleOpen}
		<div class="dev-console-wrapper">
			<DevConsole onClose={() => (devConsoleOpen = false)} />
		</div>
	{/if}
</div>

<!-- Login/Signup overlay removed - incomplete feature
     TODO: Implement proper login overlay if needed -->
{/if}

<style>
	:root {
		--sidebar-width: 325px;
		--sidebar-margin: 10px;
		/* Overlay width on phones; keep in sync with lib/sidebarOverlay.ts */
		--sidebar-overlay-width: min(88vw, 360px);
		/* Ease-in-out cubic: speeds up, then slows down. Shared by sidebar, chat area and backdrop. */
		--sidebar-duration: 300ms;
		--sidebar-ease: cubic-bezier(0.65, 0, 0.35, 1);
	}
	@media (prefers-reduced-motion: reduce) {
		:root { --sidebar-duration: 0ms; }
	}
	.sidebar {
		/* Fixed positioning relative to viewport */
		position: fixed;
		/* Logical property: sidebar anchored to the inline-start edge
		   (left in LTR, right in RTL — so it always sits beside the chat) */
		inset-inline-start: 0;
		top: 0;
		bottom: 0;

		/* Specified width */
		width: var(--sidebar-width);

		/* Background color */
		background-color: var(--color-grey-20);

		/* Ensure sidebar stays above other content */
		z-index: 10;

		/* Remove scrolling - let internal components handle it */
		overflow: hidden;

		/* LTR: inner shadow on the right edge of the sidebar */
		box-shadow: inset -6px 0 12px -4px rgba(0, 0, 0, 0.25);

		/* Large viewports: the sidebar grows in width (its content keeps the full
		   width and is clipped), while the chat area's inset moves in step. */
		transition:
			width var(--sidebar-duration) var(--sidebar-ease),
			visibility 0s linear 0s;
		visibility: visible;
	}

	@media (prefers-reduced-motion: reduce) {
		.sidebar, .main-content, .sidebar-backdrop { transition: none !important; }
	}

	.sidebar:focus {
		outline: none;
	}

	.sidebar.closed {
		width: 0;
		visibility: hidden;
		/* Hide after the width collapse has finished */
		transition:
			width var(--sidebar-duration) var(--sidebar-ease),
			visibility 0s linear var(--sidebar-duration);
	}

	/* Finger-following edge swipe on touch tablets: width tracks the drag. */
	.sidebar.edge-dragging {
		width: var(--chat-drag-offset);
		transition: none;
	}

	/* RTL: inner shadow flips to the left edge of the sidebar (its inline-end side) */
	:global([dir='rtl']) .sidebar {
		box-shadow: inset 6px 0 12px -4px rgba(0, 0, 0, 0.25);
	}

	.sidebar-content {
		height: 100%;
		/* Fixed width: the list is never reflowed while the sidebar width animates. */
		width: var(--sidebar-width);
		overflow: hidden;
	}

	.sidebar-backdrop {
		display: none;
	}

	.main-content {
		container: main-content / inline-size;
		display: flex;
		flex-direction: column;
		min-height: 0;
		/* Keep chat height bounded; settings scroll inside their own panel. */
		position: fixed;
		/* Logical property: offset from the sidebar on the inline-start side.
		   In LTR this pushes the main area right of the sidebar;
		   in RTL it pushes it left of the sidebar (which is on the right). */
		inset-inline-start: calc(var(--sidebar-width) + var(--sidebar-margin));
		inset-inline-end: 0;
		top: 0;
		bottom: 0;
		background-color: var(--color-grey-0);
		z-index: 11;
		/* The chat area narrows in step with the sidebar growing (same duration and easing). */
		transition: inset-inline-start var(--sidebar-duration) var(--sidebar-ease);
	}

	.main-content > :global(header.webapp) {
		flex: none;
	}

	.main-content:has(:global(.fullscreen-embed-container.overlay-mode)) {
		z-index: 10001;
	}

	.main-content.menu-closed {
		inset-inline-start: var(--sidebar-margin);
	}

	/* For Webkit browsers */
	.main-content::-webkit-scrollbar {
		width: 8px;
	}

	.main-content::-webkit-scrollbar-track {
		background: transparent;
	}

	.main-content::-webkit-scrollbar-thumb {
		background-color: var(--color-grey-40);
		border-radius: 4px;
		border: 2px solid transparent;
	}

	.main-content::-webkit-scrollbar-thumb:hover {
		background-color: var(--color-grey-50);
	}

	.chat-container {
		display: flex;
		flex-direction: row;
		flex: 1 1 auto;
		min-height: 0;
		container-name: chat-settings-layout;
		container-type: inline-size;
		box-sizing: border-box;
		/* The console is absolutely positioned below the chat row. */
		margin-bottom: var(--dev-console-height, 0px);
		gap: 0px;
		padding: 10px;
		padding-bottom: 20px;
		/* Logical property: extra breathing room on the inline-end side (right in LTR, left in RTL) */
		padding-inline-end: 20px;
		/* Only apply gap transition on larger screens */
		@media (min-width: 1100px) {
			transition: none;
		}
	}

	/* Only apply gap on larger screens */
	@media (min-width: 1100px) {
		.chat-container.menu-open {
			gap: 20px;
		}

		.main-content.settings-edge-dragging .chat-container.menu-open {
			gap: var(--settings-drag-gap);
			transition: none;
		}
	}

	/* Ensure no gap on mobile */
	@media (max-width: 1099px) {
		.chat-container.menu-open {
			gap: 0px;
		}
	}

	.settings-wrapper {
		display: flex;
		align-items: flex-start;
		min-width: fit-content;
	}

	/* Add mobile styles */
	@media (max-width: 600px) {
		.chat-container {
			padding-inline-end: 10px;
			padding-bottom: 10px;
		}

		/* The chat stays where it is; the sidebar is an overlay above it. */
		.main-content {
			inset-inline-start: 0;
			inset-inline-end: 0;
			z-index: 20;
			min-height: unset;
			transition: none;
		}

		.main-content:not(.menu-closed) {
			/* Repeat the zero offset at this specificity: the build lowers the
			   desktop logical inset to :lang() selectors that outrank the plain
			   mobile rule above. */
			inset-inline-start: 0;
		}

		.main-content.menu-closed {
			inset-inline-start: 0;
		}

		.sidebar {
			width: var(--sidebar-overlay-width);
			z-index: 31; /* above the backdrop (30) and the chat (20) */
			transform: translateX(0);
			/* Existing inner edge shadow plus an outer shadow that lifts the overlay. */
			box-shadow:
				inset -6px 0 12px -4px rgba(0, 0, 0, 0.25),
				6px 0 24px rgba(0, 0, 0, 0.3);
			transition:
				transform var(--sidebar-duration) var(--sidebar-ease),
				visibility 0s linear 0s;
		}

		:global([dir='rtl']) .sidebar {
			box-shadow:
				inset 6px 0 12px -4px rgba(0, 0, 0, 0.25),
				-6px 0 24px rgba(0, 0, 0, 0.3);
		}

		.sidebar-content {
			width: 100%;
		}

		/* Closed: slide off the inline-start edge, hide once the slide has finished. */
		.sidebar.closed {
			width: var(--sidebar-overlay-width);
			transform: translateX(-100%);
			box-shadow: none;
			transition:
				transform var(--sidebar-duration) var(--sidebar-ease),
				visibility 0s linear var(--sidebar-duration);
		}

		:global([dir='rtl']) .sidebar.closed {
			transform: translateX(100%);
		}

		/* Finger-following edge swipe: the sidebar tracks the drag. */
		.sidebar.edge-dragging {
			width: var(--sidebar-overlay-width);
			transform: translateX(calc(var(--chat-drag-offset) - 100%));
			transition: none;
		}

		:global([dir='rtl']) .sidebar.edge-dragging {
			transform: translateX(calc(100% - var(--chat-drag-offset)));
		}

		.sidebar-backdrop {
			/* Reset the global button look (fixed height, min-width, margin, shadow, hover scale). */
			display: block;
			position: fixed;
			inset: 0;
			width: 100%;
			height: 100%;
			min-width: 0;
			margin: 0;
			z-index: 30;
			border: 0;
			border-radius: 0;
			padding: 0;
			filter: none;
			scale: none;
			background: rgba(0, 0, 0, 0.45);
			opacity: 0;
			visibility: hidden;
			cursor: pointer;
			-webkit-tap-highlight-color: transparent;
			transition:
				opacity var(--sidebar-duration) var(--sidebar-ease),
				visibility 0s linear var(--sidebar-duration);
		}

		.sidebar-backdrop.visible {
			opacity: 1;
			visibility: visible;
			transition:
				opacity var(--sidebar-duration) var(--sidebar-ease),
				visibility 0s linear 0s;
		}

		.sidebar-backdrop.edge-dragging {
			opacity: var(--chat-drag-progress);
			visibility: visible;
			transition: none;
		}
	}

	.chat-wrapper,
	.settings-wrapper {
		transition: opacity 0.3s ease;
	}

	.chat-wrapper {
		position: relative;
		flex: 1;
		display: flex;
		min-width: 0;
	}

	.chat-interaction-surface {
		display: flex;
		flex: 1;
		min-width: 0;
	}

	/* Dim backdrop behind the settings overlay. It fades with the same duration and easing as the
	   panel slides, sits below the panel and the profile/close button, and catches pointer input
	   before it reaches the chat. Hidden (and not clickable) unless the overlay is open. */
	.settings-chat-backdrop {
		display: block;
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		min-width: 0;
		margin: 0;
		z-index: calc(var(--z-index-modal) - 1);
		border: 0;
		border-radius: 0;
		padding: 0;
		background: rgba(0, 0, 0, 0.45);
		opacity: 0;
		visibility: hidden;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
		transition:
			opacity var(--sidebar-duration) var(--sidebar-ease),
			visibility 0s linear var(--sidebar-duration);
	}

	.settings-chat-backdrop.visible {
		opacity: 1;
		visibility: visible;
		transition:
			opacity var(--sidebar-duration) var(--sidebar-ease),
			visibility 0s linear 0s;
	}

	.settings-chat-backdrop.edge-dragging {
		opacity: var(--settings-drag-progress);
		visibility: visible;
		transition: none;
	}

	/* The global button hover/active look (orange, scaled, shadow) must not show on a backdrop. */
	.settings-chat-backdrop:hover,
	.settings-chat-backdrop:active,
	.sidebar-backdrop:hover,
	.sidebar-backdrop:active {
		background: rgba(0, 0, 0, 0.45);
		scale: none;
		filter: none;
	}

	/* The overlay's backdrop is the dim; the chat itself is no longer washed out. ActiveChat still
	   sets its legacy `dimmed` class (opacity 0.3) on small screens; this wins until that code is removed. */
	.main-content :global(.active-chat-container.dimmed) {
		opacity: 1 !important;
	}

	.main-content.edge-dragging.menu-closed,
	.main-content.edge-dragging:not(.menu-closed) {
		inset-inline-start: calc(var(--sidebar-margin) + var(--chat-drag-offset));
		transition: none;
		transform: none;
	}

	@media (max-width: 600px) {
		/* The chat does not move while the overlay sidebar is dragged. */
		.main-content.edge-dragging.menu-closed,
		.main-content.edge-dragging:not(.menu-closed) {
			inset-inline-start: 0;
		}
	}

	/* Disable transitions during initial load */
	.main-content.initial-load {
		transition: none;
	}

	/* ------------------------------------------------------------------ */
	/* Developer console wrapper                                            */
	/* Sits at the bottom of .main-content (in normal flow), so it pushes  */
	/* .chat-container up rather than overlapping it.                       */
	/* ------------------------------------------------------------------ */
	.dev-console-wrapper {
		position: absolute;
		bottom: 0;
		inset-inline-start: 0;
		inset-inline-end: 0;
		height: var(--dev-console-height, 0px);
		/* Sit above chat content but below modals/notifications */
		z-index: 50;
		overflow: hidden;
	}

	/* ── OG image mode (?og=1) ─────────────────────────────────────────── */
	/* Hide dev-only UI when the page is rendered inside /dev/og-image iframes.
	   Uses :global() so rules reach into child components (Header, ActiveChat). */
	:global(body.og-mode .server-edition) {
		display: none;
	}
	/* Report issue button wrapper — icon_bug class is unique to that button */
	:global(body.og-mode .new-chat-button-wrapper:has(.icon_bug)) {
		display: none;
	}

	/* ── Media mode (?media=1) — superset of og-mode ──────────────────── */
	/* Hide all non-essential UI for pixel-perfect screenshot capture.
	   The real app renders inside iframes in /dev/media device mockups. */
	:global(body.media-mode .notification-stack) {
		display: none !important;
	}
	:global(body.media-mode .cookie-banner) {
		display: none !important;
	}
	:global(body.media-mode .keyboard-shortcuts-hint) {
		display: none !important;
	}
	:global(body.media-mode .footer) {
		display: none !important;
	}
	:global(body.media-mode .dev-console) {
		display: none !important;
	}
	:global(body.media-mode .login-interface) {
		display: none !important;
	}
</style>
