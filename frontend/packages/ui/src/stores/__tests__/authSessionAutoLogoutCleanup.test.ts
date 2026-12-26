// frontend/packages/ui/src/stores/__tests__/authSessionAutoLogoutCleanup.test.ts
// Regression coverage for session-expiry logout cleanup.
//
// Bug history this test guards against:
//  - X6EPA: /auth/session returned unauthenticated after token refresh failure,
//    but the old private chat stayed rendered because auto logout did not reset
//    the same in-memory chat/phased-sync state as manual logout.
//
// Architecture: frontend/packages/ui/src/stores/authSessionActions.ts

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { DailyInspiration } from "../dailyInspirationStore";
import { beginAuthBootstrapReadiness, settleAuthBootstrapReadiness, failAuthBootstrapReadiness,
  isAuthBootstrapSettled } from "../authBootstrapReadiness";

// Session cleanup/refresh checks must not enroll a fixture messaging identity
// through an unrelated API request while counting the session POSTs.
// The Rust auth path needs a Worker; these suites pin the page-side lifecycle on a fake Rust auth client.
import { setRustAuthClientForTesting } from "../../services/rustCore/authOperation";
import { createFakeRustAuthClient, fetchReply } from "./fakeRustAuthClient";
setRustAuthClientForTesting(createFakeRustAuthClient());

vi.mock("../../services/directChatService", () => ({ startDirectChatIdentityEnrollment: vi.fn() }));

const cleanupCalls: string[] = [];
let autoLogoutAction: (() => void) | undefined;
let lastAutoLogoutNotificationId = "";

vi.mock("../../config/api", () => ({
  getApiEndpoint: vi.fn(() => "http://test/v1/auth/session"),
  getApiUrl: vi.fn(() => "http://test"),
  isDevEnvironment: vi.fn(() => false),
  apiEndpoints: {
    auth: {
      login: "/v1/auth/login",
      logout: "/v1/auth/logout",
      session: "/v1/auth/session",
      policyViolationLogout: "/v1/auth/policy-violation-logout",
    },
    settings: { user: { timezone: "/v1/settings/user/timezone" } },
  },
}));

vi.mock("../signupRequirements", async () => {
  const { writable } = await import("svelte/store");
  return { requireInviteCode: writable(false) };
});

vi.mock("../../services/userDB", () => ({
  userDB: {
    deleteDatabase: vi.fn(async () => cleanupCalls.push("userDB.deleteDatabase")),
  },
}));

vi.mock("../../services/db", () => ({
  chatDB: {
    clearAllChatKeys: vi.fn(() => cleanupCalls.push("chatDB.clearAllChatKeys")),
    deleteDatabase: vi.fn(async () => cleanupCalls.push("chatDB.deleteDatabase")),
  },
}));

vi.mock("../userProfile", async () => {
  const { writable } = await import("svelte/store");
  const defaultProfile = {
    username: null,
    profile_image_url: null,
    tfa_app_name: null,
    tfa_enabled: false,
    credits: 0,
    is_admin: false,
    last_opened: null,
    language: "en",
    darkmode: false,
  };
  const userProfile = writable({
    ...defaultProfile,
    username: "previous-user",
    user_id: "user-1",
  });
  return {
    userProfile,
    defaultProfile,
    updateProfile: vi.fn((profile) => {
      cleanupCalls.push("updateProfile");
      userProfile.update((current) => ({ ...current, ...profile }));
    }),
    loadUserProfileFromDB: vi.fn(),
  };
});

vi.mock("svelte-i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("svelte-i18n")>();
  const { writable } = await import("svelte/store");
  return { ...actual, locale: writable("en") };
});

vi.mock("../../services/cryptoService", () => ({
  getKeyFromStorage: vi.fn(async () => "stored-master-key"),
  clearKeyFromStorage: vi.fn(() => cleanupCalls.push("clearKeyFromStorage")),
  clearAllEmailData: vi.fn(() => cleanupCalls.push("clearAllEmailData")),
}));

vi.mock("../../utils/sessionId", () => ({
  getSessionId: vi.fn(() => "session-1"),
  deleteSessionId: vi.fn(() => cleanupCalls.push("deleteSessionId")),
}));

vi.mock("../../utils/cookies", () => ({
  setWebSocketToken: vi.fn(),
  clearWebSocketToken: vi.fn(() => cleanupCalls.push("clearWebSocketToken")),
}));

vi.mock("../notificationStore", () => ({
  SECURITY_REMINDER_NOTIFICATION_DEDUPE_KEY: "security-reminder",
  notificationStore: {
    autoLogout: vi.fn((_message, _secondary, _duration, _title, options) => {
      autoLogoutAction = options?.onAction;
      lastAutoLogoutNotificationId = "auto-logout-notification-1";
      cleanupCalls.push("notificationStore.autoLogout");
      return lastAutoLogoutNotificationId;
    }),
    removeNotification: vi.fn((id: string) =>
      cleanupCalls.push(`notificationStore.removeNotification:${id}`),
    ),
    removeNotificationsByDedupeKey: vi.fn((dedupeKey: string) =>
      cleanupCalls.push(`notificationStore.removeNotificationsByDedupeKey:${dedupeKey}`),
    ),
    error: vi.fn(),
  },
}));

vi.mock("../uiStateStore", async () => {
  const { writable } = await import("svelte/store");
  return {
    loginInterfaceOpen: writable(false),
    loginStayLoggedInRequested: writable(false),
  };
});

vi.mock("../activeChatStore", () => ({
  activeChatStore: {
    clearActiveChat: vi.fn(() => cleanupCalls.push("activeChatStore.clearActiveChat")),
    get: vi.fn(() => null),
    getChatIdFromHash: vi.fn(() => null),
  },
}));

vi.mock("../../demo_chats/exampleChatStore", () => ({
  isExampleChat: vi.fn((chatId: string) => chatId.startsWith("example-")),
}));

vi.mock("../../services/drafts/sessionStorageDraftService", () => ({
  clearAllSessionStorageDrafts: vi.fn(() =>
    cleanupCalls.push("clearAllSessionStorageDrafts"),
  ),
}));

vi.mock("../signupState", async () => {
  const { writable } = await import("svelte/store");
  return {
    currentSignupStep: { set: vi.fn(() => cleanupCalls.push("currentSignupStep.set")) },
    isInSignupProcess: writable(false),
    getStepFromPath: vi.fn(),
    primeSignupLocation: vi.fn(async () => undefined),
    STEP_BASICS: "basics",
    isSignupPath: vi.fn(() => false),
    isResettingTFA: { set: vi.fn(() => cleanupCalls.push("isResettingTFA.set")) },
    isLoggingOut: writable(false),
    forcedLogoutInProgress: writable(false),
    setForcedLogoutInProgress: vi.fn(),
    resetForcedLogoutInProgress: vi.fn(),
  };
});

vi.mock("../phasedSyncStateStore", async () => {
  const { writable } = await import("svelte/store");
  const store = writable({
    initialSyncCompleted: true,
    phase1ChatId: null,
    currentActiveChatId: "old-private-chat",
    lastSyncTimestamp: null,
    initialChatLoaded: true,
    userMadeExplicitChoice: true,
    resumeChatData: null,
    resumeChatTitle: null,
    resumeChatCategory: null,
    resumeChatIcon: null,
    resumeChatSummary: null,
    recentChats: [],
  });
  return {
    NEW_CHAT_SENTINEL: "__new_chat__",
    phasedSyncState: {
      subscribe: store.subscribe,
      reset: vi.fn(() => cleanupCalls.push("phasedSyncState.reset")),
      resetForLogin: vi.fn(),
      markSyncCompleted: vi.fn(() => cleanupCalls.push("phasedSyncState.markSyncCompleted")),
      setCurrentActiveChatId: vi.fn((chatId) =>
        cleanupCalls.push(`phasedSyncState.setCurrentActiveChatId:${chatId}`),
      ),
      markUserMadeExplicitChoice: vi.fn(() =>
        cleanupCalls.push("phasedSyncState.markUserMadeExplicitChoice"),
      ),
    },
  };
});

vi.mock("../../i18n/translations", async () => {
  const { writable } = await import("svelte/store");
  return { text: writable((key: string) => key) };
});

vi.mock("../../services/chatListCache", () => ({
  chatListCache: {
    clear: vi.fn(() => cleanupCalls.push("chatListCache.clear")),
  },
}));

vi.mock("../../services/chatMetadataCache", () => ({
  chatMetadataCache: {
    clearAll: vi.fn(() => cleanupCalls.push("chatMetadataCache.clearAll")),
  },
}));

vi.mock("../../services/sharedChatKeyStorage", () => ({
  clearAllSharedChatKeys: vi.fn(async () => cleanupCalls.push("clearAllSharedChatKeys")),
}));

vi.mock("../../services/clientLogForwarder", () => ({
  clientLogForwarder: {
    start: vi.fn(),
    startEphemeral: vi.fn(),
    stop: vi.fn(() => cleanupCalls.push("clientLogForwarder.stop")),
    stopEphemeral: vi.fn(() => cleanupCalls.push("clientLogForwarder.stopEphemeral")),
  },
}));


vi.mock("../theme", () => ({
  applyServerDarkMode: vi.fn(),
}));

vi.mock("../uiFont", () => ({
  applyServerUiFont: vi.fn(),
}));

vi.mock("../../services/topicPreferencesSync", () => ({
  promoteGuestTopicPreferencesIfNeeded: vi.fn(async () => undefined),
}));

vi.mock("../../services/referralService", () => ({
  captureReferralCodeFromUrl: vi.fn(),
  submitPendingReferralCode: vi.fn(async () => undefined),
}));

vi.mock("../serverStatusStore", () => ({
  markDeviceReceivedFreeTestingCredits: vi.fn(),
}));

vi.mock("../twoFAState", () => ({
  resetTwoFAData: vi.fn(() => cleanupCalls.push("resetTwoFAData")),
}));

vi.mock("../profileImage", () => ({
  processedImageUrl: { set: vi.fn(() => cleanupCalls.push("processedImageUrl.set")) },
}));

vi.mock("../aiTypingStore", () => ({
  aiTypingStore: {
    reset: vi.fn(() => cleanupCalls.push("aiTypingStore.reset")),
  },
}));

vi.mock("../dailyInspirationStore", async () => {
  const { writable } = await import("svelte/store");
  const store = writable({ inspirations: [] as Array<{ inspiration_id: string }>, source: "none" });
  return {
    dailyInspirationStore: {
      subscribe: store.subscribe,
      setInspirations: vi.fn((inspirations, options) =>
        store.set({ inspirations, source: options?.source ?? "public-daily" }),
      ),
      reset: vi.fn(() => {
        cleanupCalls.push("dailyInspirationStore.reset");
        store.set({ inspirations: [], source: "none" });
      }),
    },
  };
});

vi.mock("../workflowWorkspaceStore", () => ({
  workflowWorkspaceStore: {
    reset: vi.fn(() => cleanupCalls.push("workflowWorkspaceStore.reset")),
  },
}));

vi.mock("../appSkillsStore", () => ({
  resetUserAvailableSkills: vi.fn(() => cleanupCalls.push("resetUserAvailableSkills")),
}));

vi.mock("../chatNavigationStore", () => ({
  resetChatNavigationList: vi.fn(() => cleanupCalls.push("resetChatNavigationList")),
}));

vi.mock("../../services/websocketService", () => ({
  webSocketService: {
    disconnectAndClearHandlers: vi.fn(() =>
      cleanupCalls.push("disconnectAndClearHandlers"),
    ),
  },
}));

vi.mock("../../demo_chats/loadDefaultInspirations", () => ({
  loadDefaultInspirations: vi.fn(async () => cleanupCalls.push("loadDefaultInspirations")),
  loadGuestOnboardingInspirations: vi.fn(async () => cleanupCalls.push("loadGuestOnboardingInspirations")),
}));

vi.mock("../../services/pendingChatDeletions", () => ({
  hasPendingDeletions: () => false,
  clearAllPendingChatDeletions: vi.fn(() => cleanupCalls.push("clearAllPendingChatDeletions")),
}));

vi.mock("../../services/pendingAIResponses", () => ({
  clearAllPendingAIResponses: vi.fn(() => cleanupCalls.push("clearAllPendingAIResponses")),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const mockWindowDispatchEvent = vi.fn((event: { type: string }) => {
  cleanupCalls.push(`window.${event.type}`);
  return true;
});

class TestCustomEvent {
  readonly type: string;
  readonly detail: unknown;

  constructor(type: string, init?: CustomEventInit) {
    this.type = type;
    this.detail = init?.detail;
  }
}

vi.stubGlobal("CustomEvent", TestCustomEvent);
Object.assign(window, {
  location: {
    hash: "",
    origin: "http://test",
    search: "",
  },
  addEventListener: vi.fn(),
  dispatchEvent: mockWindowDispatchEvent,
  removeEventListener: vi.fn(),
});

function createStorageMock(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: vi.fn(() => values.clear()),
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    key: vi.fn((index: number) => Array.from(values.keys())[index] ?? null),
    removeItem: vi.fn((key: string) => values.delete(key)),
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
  };
}

vi.stubGlobal("localStorage", createStorageMock());
vi.stubGlobal("sessionStorage", createStorageMock());

import { checkAuth, serializeAuthSessionRead } from "../authSessionActions";
import { authStore, isCheckingAuth } from "../authState";
import { bumpLoginSessionGeneration, logout } from "../authLoginLogoutActions";
import { setWebSocketToken } from "../../utils/cookies";
import { loginInterfaceOpen, loginStayLoggedInRequested } from "../uiStateStore";
import { dailyInspirationStore } from "../dailyInspirationStore";
import { loadDefaultInspirations } from "../../demo_chats/loadDefaultInspirations";
import { clientLogForwarder } from "../../services/clientLogForwarder";
import { userProfile, defaultProfile } from "../userProfile";

describe("checkAuth auto logout cleanup", () => {
  beforeEach(() => {
    settleAuthBootstrapReadiness(beginAuthBootstrapReadiness());
    bumpLoginSessionGeneration();
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {});
    cleanupCalls.length = 0;
    autoLogoutAction = undefined;
    lastAutoLogoutNotificationId = "";
    vi.clearAllMocks();
    userProfile.set({ ...defaultProfile, username: "previous-user", user_id: "user-1" });
    localStorage.clear();
    sessionStorage.clear();
    dailyInspirationStore.reset();
    cleanupCalls.length = 0;
    window.location.hash = "#chat-id=old-private-chat";
    authStore.set({ isAuthenticated: true, isInitialized: false });
    loginInterfaceOpen.set(false);
    loginStayLoggedInRequested.set(false);
    mockFetch.mockResolvedValue(fetchReply(200, { success: false, message: "not authenticated" }));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle,chats.sync.key-gated-recovery
  it("releases failed Personal read scheduling only after an actual successful session check", async () => {
    const token = beginAuthBootstrapReadiness(); failAuthBootstrapReadiness(token);
    mockFetch.mockResolvedValue(fetchReply(200, { success: true, user: {
      id: "user-1", username: "fixture-owner", language: "en", console_log_forwarding_opted_out: true,
    } }));
    expect(await checkAuth(undefined, true)).toBe(true);
    expect(isAuthBootstrapSettled()).toBe(true);
  });
  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle,chats.sync.key-gated-recovery
  it.each([401, 503])("does not release failed Personal read scheduling after session HTTP %s", async status => {
    const token = beginAuthBootstrapReadiness(); failAuthBootstrapReadiness(token);
    mockFetch.mockResolvedValue(fetchReply(status));
    expect(await checkAuth(undefined, true)).toBe(status !== 401);
    expect(isAuthBootstrapSettled()).toBe(false);
  });
  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle,chats.sync.key-gated-recovery
  it("does not let a successful session check bypass a newer page's pending auth and crypto bootstrap", async () => {
    const token = beginAuthBootstrapReadiness();
    mockFetch.mockResolvedValue(fetchReply(200, { success: true, user: {
      id: "user-1", username: "fixture-owner", language: "en", console_log_forwarding_opted_out: true,
    } }));
    expect(await checkAuth(undefined, true)).toBe(true);
    expect(isAuthBootstrapSettled()).toBe(false);
    settleAuthBootstrapReadiness(token); expect(isAuthBootstrapSettled()).toBe(true);
  });
  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("treats a session 401 as expiry and stops diagnostics without a final upload", async () => {
    authStore.set({ isAuthenticated: true, isInitialized: true });
    mockFetch.mockResolvedValue(fetchReply(401));

    expect(await checkAuth(undefined, true)).toBe(false);
    expect(get(authStore).isAuthenticated).toBe(false);
    expect(clientLogForwarder.stopEphemeral).toHaveBeenCalledWith(false);
    expect(clientLogForwarder.stop).toHaveBeenCalledWith(false);
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("treats a session 401 as expiry and stops diagnostics without a final upload", async () => {
    authStore.set({ isAuthenticated: true, isInitialized: true });
    mockFetch.mockResolvedValue(fetchReply(401));

    expect(await checkAuth(undefined, true)).toBe(false);
    expect(get(authStore).isAuthenticated).toBe(false);
    expect(clientLogForwarder.stopEphemeral).toHaveBeenCalledWith(false);
    expect(clientLogForwarder.stop).toHaveBeenCalledWith(false);
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("keeps displayed inspirations stable across repeated session 503 retries", async () => {
    dailyInspirationStore.setInspirations(
      [{ inspiration_id: "server-default-1" } as DailyInspiration],
      { source: "public-daily" },
    );
    authStore.set({ isAuthenticated: true, isInitialized: true });
    mockFetch.mockResolvedValue(fetchReply(503));

    expect(await checkAuth(undefined, true)).toBe(true);
    expect(await checkAuth(undefined, true)).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(get(authStore).isAuthenticated).toBe(true);
    expect(get(dailyInspirationStore).source).toBe("public-daily");
    expect(loadDefaultInspirations).not.toHaveBeenCalled();
    expect(cleanupCalls).not.toContain("dailyInspirationStore.reset");
    expect(cleanupCalls).not.toContain("chatDB.deleteDatabase");
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("restores inspirations once when offline auth has an empty store", async () => {
    authStore.set({ isAuthenticated: true, isInitialized: true });
    mockFetch.mockResolvedValue(fetchReply(503));

    expect(await checkAuth(undefined, true)).toBe(true);
    await vi.waitFor(() => expect(loadDefaultInspirations).toHaveBeenCalledTimes(1));
    dailyInspirationStore.setInspirations(
      [{ inspiration_id: "restored-1" } as DailyInspiration],
      { source: "authenticated-fallback" },
    );
    expect(await checkAuth(undefined, true)).toBe(true);
    expect(loadDefaultInspirations).toHaveBeenCalledTimes(1);
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle,ai-model-routing.preprocessing.prepared-privacy
  it("serializes fresh privacy reads with the canonical cross-tab cookie refresh lock", async () => {
    let release!: (value: string) => void;
    const request = vi.fn((_name, _options, callback) => callback());
    vi.stubGlobal("navigator", { locks: { request } });
    const first = serializeAuthSessionRead(() => new Promise<string>(resolve => { release = resolve; }));
    const freshRead = vi.fn(async () => "fresh-encrypted-snapshot");
    const second = serializeAuthSessionRead(freshRead);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(freshRead).not.toHaveBeenCalled();
    release("first-session-read");
    expect(await first).toBe("first-session-read");
    expect(await second).toBe("fresh-encrypted-snapshot");
    expect(request.mock.calls.map(([name]) => name)).toEqual([
      "openmates:auth-session-refresh", "openmates:auth-session-refresh",
    ]);
    expect(freshRead).toHaveBeenCalledOnce();
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle,ai-model-routing.preprocessing.prepared-privacy
  it("cancels a queued privacy session read without fetching or blocking the next read", async () => {
    let release!: () => void;
    const first = serializeAuthSessionRead(() => new Promise<void>(resolve => { release = resolve; }));
    const abortedRead = vi.fn(async () => "must-not-fetch");
    const controller = new AbortController();
    const second = serializeAuthSessionRead(abortedRead, controller.signal);
    controller.abort();
    await expect(second).rejects.toBeDefined();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await first;
    expect(await serializeAuthSessionRead(async () => "next-fresh-read")).toBe("next-fresh-read");
    expect(abortedRead).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("shares forced session checks and waits for the actual result", async () => {
    let respond!: (value: unknown) => void;
    mockFetch.mockImplementation(() => new Promise((resolve) => { respond = resolve; }));
    const first = checkAuth(undefined, true);
    const second = checkAuth(undefined, true);
    expect(second).toBe(first);
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    expect(get(isCheckingAuth)).toBe(true);
    respond(fetchReply(200, { success: false, message: "Session expired" }));
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(get(isCheckingAuth)).toBe(false);
    expect(get(authStore).isAuthenticated).toBe(false);
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("ignores an expired response from before a new login", async () => {
    let respond!: (value: unknown) => void;
    mockFetch.mockImplementation(() => new Promise((resolve) => { respond = resolve; }));
    const pending = checkAuth(undefined, true);
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    bumpLoginSessionGeneration();
    authStore.set({ isAuthenticated: true, isInitialized: true });
    respond(fetchReply(200, { success: false, message: "Session expired" }));
    expect(await pending).toBe(true);
    expect(cleanupCalls).not.toContain("clearKeyFromStorage");
    expect(cleanupCalls).not.toContain("phasedSyncState.reset");
    expect(get(authStore).isAuthenticated).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("does not resurrect authentication when a session response arrives after explicit logout", async () => {
    let respond!: (value: unknown) => void;
    mockFetch.mockImplementation(() => new Promise((resolve) => { respond = resolve; }));
    const pending = checkAuth(undefined, true);
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    await logout({ skipServerLogout: true });
    respond(fetchReply(200, { success: true, user: { id: "user-1" }, ws_token: "old-session-token" }));
    expect(await pending).toBe(false);
    expect(get(authStore).isAuthenticated).toBe(false);
    expect(setWebSocketToken).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("waits for the cross-tab refresh lock and rechecks the session generation before fetching", async () => {
    let runLocked!: () => Promise<unknown>;
    let finishLock!: (value: unknown) => void;
    const request = vi.fn((_name, _options, callback) => {
      runLocked = callback;
      return new Promise((resolve) => { finishLock = resolve; });
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const pending = checkAuth(undefined, true);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(mockFetch).not.toHaveBeenCalled();
    bumpLoginSessionGeneration();
    authStore.set({ isAuthenticated: true, isInitialized: true });
    finishLock(await runLocked());
    expect(await pending).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("rechecks the returning-page fallback inside its physical refresh lock", async () => {
    let runLocked!: () => Promise<unknown>;
    let finishLock!: (value: unknown) => void;
    const request = vi.fn((_name, _options, callback) => {
      runLocked = callback;
      return new Promise((resolve) => { finishLock = resolve; });
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const pending = checkAuth(undefined, true, true);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(mockFetch).not.toHaveBeenCalled();
    bumpLoginSessionGeneration();
    authStore.set({ isAuthenticated: true, isInitialized: true });
    await expect(runLocked()).rejects.toThrow("cancelled");
    finishLock(null);
    expect(await pending).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("skips delayed session-expiry cleanup after a new login", async () => {
    await checkAuth(undefined, true);
    bumpLoginSessionGeneration();
    authStore.set({ isAuthenticated: true, isInitialized: true });
    cleanupCalls.length = 0;
    await vi.runAllTimersAsync();
    expect(cleanupCalls).not.toContain("userDB.deleteDatabase");
    expect(cleanupCalls).not.toContain("chatDB.deleteDatabase");
    expect(get(authStore).isAuthenticated).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("clears the same in-memory chat state on session expiry as manual logout", async () => {
    const result = await checkAuth(undefined, true);

    expect(result).toBe(false);
    expect(mockWindowDispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "userLoggingOut" }),
    );
    expect(cleanupCalls).toContain("window.userLoggingOut");
    expect(cleanupCalls).toContain("phasedSyncState.reset");
    expect(cleanupCalls).toContain("activeChatStore.clearActiveChat");
    expect(cleanupCalls).toContain("chatListCache.clear");
    expect(cleanupCalls).toContain("chatMetadataCache.clearAll");
    expect(cleanupCalls).toContain("chatDB.clearAllChatKeys");
    expect(cleanupCalls).toContain("clearAllSessionStorageDrafts");
    expect(cleanupCalls).toContain("resetChatNavigationList");
    expect(cleanupCalls).toContain("aiTypingStore.reset");
    expect(cleanupCalls).toContain("workflowWorkspaceStore.reset");
    expect(window.location.hash).toBe("");
    expect(cleanupCalls).toContain(
      "notificationStore.removeNotificationsByDedupeKey:security-reminder",
    );

    const authState = get(authStore);
    expect(authState.isAuthenticated).toBe(false);
    expect(authState.isInitialized).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=auth.session.lifecycle
  it("dismisses the auto-logout notification when the login CTA is used", async () => {
    await checkAuth(undefined, true);

    expect(autoLogoutAction).toBeTypeOf("function");
    autoLogoutAction?.();

    expect(cleanupCalls).toContain(
      `notificationStore.removeNotification:${lastAutoLogoutNotificationId}`,
    );
    expect(get(loginStayLoggedInRequested)).toBe(true);
    expect(get(loginInterfaceOpen)).toBe(true);
  });
});
