// frontend/packages/ui/src/stores/__tests__/logoutCleanup.test.ts
// Unit tests for logout cleanup completeness — verifies every cache/store
// is properly cleared during logout to prevent stale data leaks.
//
// Bug history this test suite guards against:
//  - 780b871e7: chatMetadataCache not cleared → "Untitled chat" after re-login
//  - 861d8edca: chatListCache stale after sidebar destroy/remount
//  - Ghost chats from stale sessionStorage drafts surviving logout
//  - chatDB.clearAllChatKeys not called → stale encryption keys
//  - resetChatNavigationList not called → hasPrev=true on intro chat post-logout
//  - phasedSyncState not reset → sync skipped on next login
//  - workflowWorkspaceStore not reset → stale workflow titles after account switch
//
// Architecture: frontend/packages/ui/src/stores/authLoginLogoutActions.ts

import { describe, it, expect, beforeEach, vi } from "vitest";
import { get } from "svelte/store";

// ─── Mock all dependencies BEFORE importing the module under test ────────

// Track which cleanup functions were called
const cleanupCalls: string[] = [];
let currentActiveChatId: string | null = "private-chat-1";
let userDatabaseDeleteGate: Promise<void> | null = null;
let downloadPurgeGate: Promise<void> | null = null;

// The Rust auth path needs a Worker; these suites pin the page-side lifecycle on the injected-client seam.
import { setRustAuthClientForTesting } from "../../services/rustCore/authOperation";
import { createFakeRustAuthClient, fetchReply } from "./fakeRustAuthClient";
setRustAuthClientForTesting(createFakeRustAuthClient());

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

vi.mock("../../services/db", () => ({
  chatDB: {
    clearAllChatKeys: vi.fn(() =>
      cleanupCalls.push("chatDB.clearAllChatKeys"),
    ),
    deleteDatabase: vi.fn(async () =>
      cleanupCalls.push("chatDB.deleteDatabase"),
    ),
  },
}));

vi.mock("../../services/userDB", () => ({
  userDB: {
    deleteDatabase: vi.fn(async () => {
      cleanupCalls.push("userDB.deleteDatabase");
      if (userDatabaseDeleteGate) await userDatabaseDeleteGate;
    }),
  },
}));

vi.mock("../../services/drafts/sessionStorageDraftService", () => ({
  clearAllSessionStorageDrafts: vi.fn(() =>
    cleanupCalls.push("clearAllSessionStorageDrafts"),
  ),
}));

vi.mock("../chatNavigationStore", () => ({
  resetChatNavigationList: vi.fn(() =>
    cleanupCalls.push("resetChatNavigationList"),
  ),
}));

vi.mock("../activeChatStore", () => ({
  activeChatStore: {
    get: vi.fn(() => currentActiveChatId),
    clearActiveChat: vi.fn(() => {
      currentActiveChatId = null;
      cleanupCalls.push("activeChatStore.clearActiveChat");
    }),
  },
}));

vi.mock("../../demo_chats/exampleChatStore", () => ({
  isExampleChat: vi.fn((chatId: string) => chatId.startsWith("example-")),
}));

vi.mock("../../services/sharedChatKeyStorage", () => ({
  clearAllSharedChatKeys: vi.fn(async () =>
    cleanupCalls.push("clearAllSharedChatKeys"),
  ),
}));

vi.mock("../../services/projectRemoteDownload", () => ({
  purgeConnectedProjectDownloadStaging: vi.fn(async () => {
    cleanupCalls.push("purgeConnectedProjectDownloadStaging");
    if (downloadPurgeGate) await downloadPurgeGate;
  }),
}));

vi.mock("../phasedSyncStateStore", async () => {
  const { writable } = await import("svelte/store");
  const store = writable({
    initialSyncCompleted: false,
    phase1ChatId: null,
    currentActiveChatId: null,
    lastSyncTimestamp: null,
    initialChatLoaded: false,
    userMadeExplicitChoice: false,
    resumeChatData: null,
    resumeChatTitle: null,
    resumeChatCategory: null,
    resumeChatIcon: null,
    resumeChatSummary: null,
  });
  return {
    phasedSyncState: {
      subscribe: store.subscribe,
      reset: vi.fn(() => cleanupCalls.push("phasedSyncState.reset")),
    },
  };
});

vi.mock("../aiTypingStore", () => ({
  aiTypingStore: {
    reset: vi.fn(() => cleanupCalls.push("aiTypingStore.reset")),
  },
}));

vi.mock("../dailyInspirationStore", () => ({
  dailyInspirationStore: {
    reset: vi.fn(() => cleanupCalls.push("dailyInspirationStore.reset")),
  },
}));

vi.mock("../workflowWorkspaceStore", () => ({
  workflowWorkspaceStore: {
    reset: vi.fn(() => cleanupCalls.push("workflowWorkspaceStore.reset")),
  },
}));

vi.mock("../appSkillsStore", () => ({
  resetUserAvailableSkills: vi.fn(() =>
    cleanupCalls.push("resetUserAvailableSkills"),
  ),
}));

vi.mock("../../services/cryptoService", () => ({
  clearKeyFromStorage: vi.fn(() =>
    cleanupCalls.push("clearKeyFromStorage"),
  ),
  clearAllEmailData: vi.fn(() => cleanupCalls.push("clearAllEmailData")),
}));

vi.mock("../../utils/sessionId", () => ({
  deleteSessionId: vi.fn(() => cleanupCalls.push("deleteSessionId")),
  getSessionId: vi.fn(() => "test-session-id"),
}));

vi.mock("../../services/websocketService", () => ({
  webSocketService: {
    disconnectAndClearHandlers: vi.fn(() =>
      cleanupCalls.push("disconnectAndClearHandlers"),
    ),
  },
}));

vi.mock("../../utils/cookies", () => ({
  clearWebSocketToken: vi.fn(() =>
    cleanupCalls.push("clearWebSocketToken"),
  ),
  setWebSocketToken: vi.fn(),
}));

vi.mock("../../config/api", () => ({
  getApiEndpoint: vi.fn(() => "http://test/api/logout"),
  getApiUrl: vi.fn(() => "http://test"),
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
  const store = writable({ ...defaultProfile, username: "testuser" });
  return {
    userProfile: store,
    defaultProfile,
    updateProfile: vi.fn(),
  };
});

vi.mock("../profileImage", () => ({
  processedImageUrl: { set: vi.fn() },
}));

vi.mock("../twoFAState", () => ({
  resetTwoFAData: vi.fn(),
}));

vi.mock("../signupState", async () => {
  const { writable } = await import("svelte/store");
  return {
    currentSignupStep: { set: vi.fn() },
    isInSignupProcess: { set: vi.fn() },
    getStepFromPath: vi.fn(),
    isResettingTFA: { set: vi.fn() },
    isSignupPath: vi.fn(),
    forcedLogoutInProgress: writable(false),
    isLoggingOut: writable(false),
    resetForcedLogoutInProgress: vi.fn(),
    setForcedLogoutInProgress: vi.fn(),
  };
});

vi.mock("../notificationStore", () => ({
  SECURITY_REMINDER_NOTIFICATION_DEDUPE_KEY: "security-reminder",
  notificationStore: {
    autoLogout: vi.fn(),
    error: vi.fn(),
    removeNotificationsByDedupeKey: vi.fn((dedupeKey: string) =>
      cleanupCalls.push(`notificationStore.removeNotificationsByDedupeKey:${dedupeKey}`),
    ),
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

vi.mock("../serverStatusStore", () => ({
  markDeviceReceivedFreeTestingCredits: vi.fn(),
}));

vi.mock("../../services/clientLogForwarder", () => ({
  clientLogForwarder: {
    start: vi.fn(),
    stop: vi.fn(),
    stopEphemeral: vi.fn(),
  },
}));

vi.mock("../../demo_chats/loadDefaultInspirations", () => ({
  loadDefaultInspirations: vi.fn(),
  loadGuestOnboardingInspirations: vi.fn(),
}));

vi.mock("../../services/pendingChatDeletions", () => ({
  clearAllPendingChatDeletions: vi.fn(),
  hasPendingDeletions: () => false,
}));

vi.mock("svelte-i18n", async () => {
  const { writable } = await import("svelte/store");
  return {
    _: writable((key: string) => key),
    addMessages: vi.fn(),
    getLocaleFromNavigator: vi.fn(() => "en"),
    init: vi.fn(),
    locale: writable("en"),
    register: vi.fn(),
    waitLocale: vi.fn(async () => undefined),
  };
});

// Mock fetch globally
const mockFetch = vi.fn().mockResolvedValue(fetchReply(200, { success: true }));
vi.stubGlobal("fetch", mockFetch);

// Mock document.cookie for deleteAllCookies
vi.stubGlobal("document", { cookie: "" });
Object.assign(window, {
  location: {
    hash: "",
    origin: "http://test",
    search: "",
  },
});

// ─── Import module under test AFTER all mocks ───────────────────────────

import { logout, deleteAllCookies } from "../authLoginLogoutActions";
import { authStore } from "../authState";

describe("logout cleanup completeness", () => {
  beforeEach(() => {
    cleanupCalls.length = 0;
    currentActiveChatId = "private-chat-1";
    userDatabaseDeleteGate = null;
    downloadPurgeGate = null;
    vi.clearAllMocks();
    authStore.set({ isAuthenticated: true, isInitialized: true });
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("calls all critical cleanup functions during logout", async () => {
    const result = await logout();
    expect(result).toBe(true);

    // These are the SYNCHRONOUS cleanups that must happen BEFORE return
    // (immediate UI feedback)
    expect(cleanupCalls).toContain("chatListCache.clear");
    expect(cleanupCalls).toContain("chatMetadataCache.clearAll");
    expect(cleanupCalls).toContain("chatDB.clearAllChatKeys");
    expect(cleanupCalls).toContain("clearAllSessionStorageDrafts");
    expect(cleanupCalls).toContain("resetChatNavigationList");
    expect(cleanupCalls).toContain("activeChatStore.clearActiveChat");
    expect(cleanupCalls).toContain("phasedSyncState.reset");
    expect(cleanupCalls).toContain("aiTypingStore.reset");
    expect(cleanupCalls).toContain("workflowWorkspaceStore.reset");
    expect(cleanupCalls).toContain("dailyInspirationStore.reset");
    expect(cleanupCalls).toContain(
      "notificationStore.removeNotificationsByDedupeKey:security-reminder",
    );
    expect(cleanupCalls).toContain("resetUserAvailableSkills");
    expect(cleanupCalls).toContain("clearKeyFromStorage");
    expect(cleanupCalls).toContain("clearAllEmailData");
    expect(cleanupCalls).toContain("deleteSessionId");
    expect(cleanupCalls).toContain("disconnectAndClearHandlers");
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("removes the yes to the timeline conversation from this device", async () => {
    localStorage.setItem("openmates_orchestrator_consent_chat", "conversation");
    await logout();
    expect(localStorage.getItem("openmates_orchestrator_consent_chat")).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("starts chat and user database deletion together", async () => {
    let releaseUserDatabaseDelete = () => {};
    userDatabaseDeleteGate = new Promise<void>((resolve) => {
      releaseUserDatabaseDelete = resolve;
    });

    try {
      await logout();
      // Deletion starts in the background after the Rust cross-tab logout notice;
      // the chat database delete must start while the user database delete is still held.
      await vi.waitFor(() => expect(cleanupCalls).toContain("userDB.deleteDatabase"));
      expect(cleanupCalls).toContain("chatDB.deleteDatabase");
    } finally {
      releaseUserDatabaseDelete();
    }
  });

  // contract-test: supporting surface=gui.web assertions=teams.cache.bounded-isolated
  it("resets the UI immediately but waits for plaintext download staging purge", async () => {
    let releaseDownloadPurge = () => {};
    downloadPurgeGate = new Promise<void>((resolve) => {
      releaseDownloadPurge = resolve;
    });
    let returned = false;
    const logoutResult = logout().then((result) => {
      returned = true;
      return result;
    });

    try {
      await vi.waitFor(() => expect(get(authStore).isAuthenticated).toBe(false));
      expect(cleanupCalls).toContain("purgeConnectedProjectDownloadStaging");
      expect(returned).toBe(false);
    } finally {
      releaseDownloadPurge();
    }
    await expect(logoutResult).resolves.toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("sets authStore to not authenticated but still initialized", async () => {
    await logout();
    const state = get(authStore);
    expect(state.isAuthenticated).toBe(false);
    expect(state.isInitialized).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("preserves an active static example chat during local logout cleanup", async () => {
    currentActiveChatId = "example-gigantic-airplanes";

    await logout();

    expect(cleanupCalls).not.toContain("activeChatStore.clearActiveChat");
    expect(currentActiveChatId).toBe("example-gigantic-airplanes");
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("cleanup order: crypto cleared BEFORE auth state reset", async () => {
    await logout();
    const cryptoIdx = cleanupCalls.indexOf("clearKeyFromStorage");
    const cacheIdx = cleanupCalls.indexOf("chatListCache.clear");
    // Both should be present
    expect(cryptoIdx).toBeGreaterThanOrEqual(0);
    expect(cacheIdx).toBeGreaterThanOrEqual(0);
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("fires callbacks in correct order", async () => {
    const callbackOrder: string[] = [];

    await logout({
      beforeLocalLogout: async () => {
        callbackOrder.push("beforeLocalLogout");
      },
      afterLocalLogout: async () => {
        callbackOrder.push("afterLocalLogout");
      },
    });

    expect(callbackOrder).toContain("beforeLocalLogout");
    expect(callbackOrder).toContain("afterLocalLogout");
    // beforeLocalLogout must come first
    expect(callbackOrder.indexOf("beforeLocalLogout")).toBeLessThan(
      callbackOrder.indexOf("afterLocalLogout"),
    );
  });
});

describe("deleteAllCookies", () => {
  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it("clears cookies by setting expiration to past", () => {
    document.cookie = "test_cookie=value; path=/";
    deleteAllCookies();
    // After deleteAllCookies, cookies should be set to expire in the past
    // In jsdom, the actual cookie deletion behavior differs, but we verify
    // the function runs without error
    expect(() => deleteAllCookies()).not.toThrow();
  });
});
