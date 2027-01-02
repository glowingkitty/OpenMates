// figma-visual-proof: not-required (stores account data, nothing visual)
import type { User } from "../types/user";
// Import UserProfile type which will include the new consent fields
import type { UserProfile } from "../stores/userProfile";

// Import logout state to prevent database re-initialization during logout
import { get } from "svelte/store";
import {
  forcedLogoutInProgress,
  isLoggingOut,
  setForcedLogoutInProgress,
} from "../stores/signupState";
import { registerWorkspaceCacheClear } from "./workspaceCacheLifecycle";

/** Only the server's master-encrypted identity backup may be persisted here. */
export type AccountChatKeyCacheRecord = {
  accountId: string;
  apiEndpoint: string;
  /** The server's `key` record as returned (identity backup plus, once enrolled, the X-Wing fields); opened only by the Rust core. */
  key: { version: 1; key_id: string; [field: string]: unknown };
};

const ACCOUNT_CHAT_KEY_CACHE_KEY = "account_chat_key_backup_v1";

class UserDatabaseService {
  public db: IDBDatabase | null = null;
  public readonly DB_NAME = "user_db";
  public readonly STORE_NAME = "user_data";

  // Flag to prevent new operations during database deletion
  // This ensures that no new transactions are started while we're trying to delete the database
  private isDeleting: boolean = false;
  // Promise that resolves when an in-progress deleteDatabase() finishes.
  // Used by init() to wait for deletion instead of throwing permanently.
  private deletionPromise: Promise<void> | null = null;
  private initializationPromise: Promise<void> | null = null;
  // Tracks which resume timestamp was already logged for the grace period skip.
  // Prevents log spam from repeated init() calls within the same grace window.
  private _lastGraceLogTimestamp = 0;
  private pendingChatKeyWrites = new Set<IDBTransaction>();

  constructor() {
    registerWorkspaceCacheClear(() => {
      for (const transaction of this.pendingChatKeyWrites) {
        try { transaction.abort(); } catch { /* Already committed or aborted. */ }
      }
      this.pendingChatKeyWrites.clear();
    });
  }

  async getAccountChatKeyCache(guard: () => void): Promise<AccountChatKeyCacheRecord | null> {
    guard();
    await this.init();
    guard();
    if (this.isDeleting || !this.db) return null;
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = this.db!.transaction([this.STORE_NAME], "readonly");
        const request = transaction.objectStore(this.STORE_NAME).get(ACCOUNT_CHAT_KEY_CACHE_KEY);
        request.onsuccess = () => {
          try { guard(); resolve(request.result ?? null); } catch (error) { reject(error); }
        };
        request.onerror = () => reject(request.error);
      } catch (error) { reject(error); }
    });
  }

  async setAccountChatKeyCache(record: AccountChatKeyCacheRecord, guard: () => void): Promise<void> {
    guard();
    await this.init();
    guard();
    if (this.isDeleting || !this.db) throw new Error("User database is unavailable");
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction | undefined;
      try {
        transaction = this.db!.transaction([this.STORE_NAME], "readwrite");
        this.pendingChatKeyWrites.add(transaction);
        guard();
        transaction.objectStore(this.STORE_NAME).put(record, ACCOUNT_CHAT_KEY_CACHE_KEY);
        transaction.oncomplete = () => {
          this.pendingChatKeyWrites.delete(transaction);
          try { guard(); resolve(); } catch (error) { reject(error); }
        };
        transaction.onabort = transaction.onerror = () => {
          this.pendingChatKeyWrites.delete(transaction);
          reject(transaction.error ?? new Error("Account chat key cache write aborted"));
        };
      } catch (error) {
        if (transaction) {
          this.pendingChatKeyWrites.delete(transaction);
          try { transaction.abort(); } catch { /* Transaction has already ended. */ }
        }
        reject(error);
      }
    });
  }

  async deleteAccountChatKeyCache(guard: () => void): Promise<void> {
    guard();
    await this.init();
    guard();
    if (this.isDeleting || !this.db) return;
    return new Promise((resolve, reject) => {
      try {
        const transaction = this.db!.transaction([this.STORE_NAME], "readwrite");
        guard();
        transaction.objectStore(this.STORE_NAME).delete(ACCOUNT_CHAT_KEY_CACHE_KEY);
        transaction.oncomplete = () => {
          try { guard(); resolve(); } catch (error) { reject(error); }
        };
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      } catch (error) { reject(error); }
    });
  }

  /**
   * Initialize the database.
   *
   * CRITICAL: This method prevents initialization during logout to avoid race conditions
   * where the database is re-opened after deletion has started but before it completes.
   *
   * ORPHANED DATABASE DETECTION: On page reload, components may call database operations
   * BEFORE +page.svelte's onMount sets the forcedLogoutInProgress flag. This method now
   * detects the "orphaned database" scenario (profile exists but no master key) and sets
   * the flag itself, ensuring cleanup happens even if this is the first database operation.
   */
  init(): Promise<void> {
    if (!this.initializationPromise) {
      const initialization = this.initialize();
      this.initializationPromise = initialization;
      void initialization.finally(() => {
        if (this.initializationPromise === initialization) {
          this.initializationPromise = null;
        }
      }).catch(() => undefined);
    }
    return this.initializationPromise;
  }

  private async initialize(): Promise<void> {
    // FAST PATH: If the database is already open and no deletion/logout is pending,
    // skip orphan detection entirely. Eliminates log spam from repeated init() calls
    // triggered by getChat, getAllChats, etc. after tab resume.
    if (this.db && !this.db.objectStoreNames.contains(this.STORE_NAME)) {
      this.db.close();
      this.db = null;
    }
    if (this.db && !this.isDeleting && !get(forcedLogoutInProgress) && !get(isLoggingOut)) {
      return;
    }

    // If a deletion was in progress, complete it before re-opening the database.
    // Never issue a competing delete/open while the browser still has a pending
    // delete request. An onblocked event does not cancel that request.
    if (this.isDeleting) {
      const pendingDeletion = this.deletionPromise;
      if (!pendingDeletion) throw new Error("User database deletion is pending");
      let waitTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pendingDeletion,
          new Promise<never>((_, reject) => {
            waitTimeout = setTimeout(
              () => reject(new Error("User database deletion is still blocked")),
              3000,
            );
          }),
        ]);
      } finally {
        if (waitTimeout) clearTimeout(waitTimeout);
      }
    }

    // CRITICAL: Detect "orphaned database" scenario BEFORE checking flags or opening DB
    // This handles the race condition where components call database operations BEFORE
    // +page.svelte's onMount can set the forcedLogoutInProgress flag.
    //
    // We check for the cleanup marker set by chatDB.init() or +page.svelte, which indicates
    // that the databases need to be deleted due to missing master key.
    if (!get(forcedLogoutInProgress) && !get(isLoggingOut)) {
      // Check if cleanup marker was already set by chatDB or +page.svelte
      const needsCleanup =
        typeof localStorage !== "undefined" &&
        localStorage.getItem("openmates_needs_cleanup") === "true";

      if (needsCleanup) {
        console.warn(
          "[UserDatabase] CLEANUP MARKER FOUND - setting forcedLogoutInProgress",
        );
        setForcedLogoutInProgress();
      } else {
        // FIX 2 (ported from ChatDB): Skip orphan detection for a short window
        // after a page resume event (visibilitychange / pageshow). On mobile,
        // init() can be called before memory key stores have re-initialized.
        const {
          lastResumeTimestamp,
          RESUME_ORPHAN_GRACE_MS,
        } = await import("../stores/signupState");
        const timeSinceResume =
          lastResumeTimestamp > 0
            ? Date.now() - lastResumeTimestamp
            : Infinity;

        if (timeSinceResume < RESUME_ORPHAN_GRACE_MS) {
          // Log once per resume window to avoid spam from repeated init() calls
          if (this._lastGraceLogTimestamp !== lastResumeTimestamp) {
            this._lastGraceLogTimestamp = lastResumeTimestamp;
            console.debug(
              `[UserDatabase] Skipping orphan detection: within ${RESUME_ORPHAN_GRACE_MS}ms resume grace period`,
            );
          }
        } else {
          // Check if master key is missing but database was previously initialized
          const { getKeyFromStorage } = await import("./cryptoService");
          const hasMasterKey = await getKeyFromStorage();

          if (!hasMasterKey) {
            const dbInitialized =
              typeof localStorage !== "undefined" &&
              localStorage.getItem("openmates_user_db_initialized") === "true";

            if (dbInitialized) {
              // Try to open database and check if it contains MEANINGFUL user data.
              // Only trigger cleanup if a real user ID exists — not just
              // default/empty profile records written before authentication.
              // Default records (username="", user_id=null) are written by
              // updateProfile() during initial page load and do NOT indicate
              // orphaned data from a previous authenticated session.
              try {
                const checkRequest = indexedDB.open(this.DB_NAME);

                checkRequest.onsuccess = (event) => {
                  const db = (event.target as IDBOpenDBRequest).result;
                  try {
                    const transaction = db.transaction(
                      [this.STORE_NAME],
                      "readonly",
                    );
                    const store = transaction.objectStore(this.STORE_NAME);
                    const idRequest = store.get("id");

                    idRequest.onsuccess = () => {
                      if (idRequest.result) {
                        console.warn(
                          "[UserDatabase] ORPHANED DATABASE DETECTED: No master key but found user ID:",
                          idRequest.result,
                        );
                        console.warn(
                          "[UserDatabase] Setting cleanup marker and forcedLogoutInProgress=true",
                        );
                        if (typeof localStorage !== "undefined") {
                          localStorage.setItem(
                            "openmates_needs_cleanup",
                            "true",
                          );
                        }
                        setForcedLogoutInProgress();
                      } else {
                        console.debug(
                          "[UserDatabase] Orphan check: no user ID found — skipping (default/empty records only)",
                        );
                      }
                      db.close();
                    };

                    idRequest.onerror = () => {
                      db.close();
                    };
                  } catch (e) {
                    // NotFoundError: object store doesn't exist yet (DB needs migration).
                    // Close and let normal init() handle the upgrade — not an orphan scenario.
                    console.warn(
                      "[UserDatabase] Orphan check skipped: object store not found (DB needs migration)",
                      e,
                    );
                    db.close();
                  }
                };

                checkRequest.onerror = () => {
                  // Database doesn't exist or can't be opened, no cleanup needed
                };
              } catch {
                // Error checking database, assume no cleanup needed
              }
            }
          }
        }
      }
    }

    // CRITICAL: Prevent initialization during logout to avoid race conditions
    // If forced logout is in progress (missing master key scenario), or if user is actively
    // logging out, we should NOT re-initialize the database. This prevents a race condition
    // where the database is re-opened after it was closed for deletion but before the
    // actual deleteDatabase() call completes.
    //
    // EXCEPTION: Allow initialization during login/auth attempts to prevent blocking
    // legitimate authentication flows (e.g., after server restart WebSocket auth errors)
    const { isCheckingAuth } = await import("../stores/authState");
    const isAuthInProgress = get(isCheckingAuth);
    if (
      (get(forcedLogoutInProgress) || get(isLoggingOut)) &&
      !isAuthInProgress
    ) {
      console.warn(
        "[UserDatabase] Skipping init() - logout in progress (forcedLogout:",
        get(forcedLogoutInProgress),
        ", isLoggingOut:",
        get(isLoggingOut),
        ", isCheckingAuth:",
        isAuthInProgress,
        ")",
      );
      throw new Error(
        "Database initialization blocked during logout - data will be deleted",
      );
    }

    console.warn("[UserDatabase] Initializing user database");
    return new Promise((resolve, reject) => {
      // Open the latest version: a previous repair may already have advanced
      // beyond the original schema version in another tab.
      const request = indexedDB.open(this.DB_NAME);
      let abandoned = false;

      request.onerror = () => {
        console.error("[UserDatabase] Error opening database:", request.error);
        reject(request.error);
      };

      // CRITICAL: Handle the blocked event to prevent an infinite hang.
      // This fires when a pending deleteDatabase() request (from the orphaned-DB
      // cleanup flow) holds a lock on the database, or when another tab has an
      // open connection that blocks the version change. Without this handler the
      // Promise never settles, leaving isPasskeyLoading=true and the login screen
      // permanently frozen. Rejecting here propagates to saveUserData(), which
      // catches the error and continues gracefully (login still succeeds because
      // the session cookies and authStore state are already set by this point).
      request.onblocked = (event) => {
        console.error(
          "[UserDatabase] CRITICAL: Database open request blocked — " +
            "a pending delete or another tab is holding the connection. " +
            "Rejecting to unblock the login flow.",
          event,
        );
        abandoned = true;
        reject(new Error("Database open request is blocked"));
      };

      request.onsuccess = () => {
        if (abandoned || this.isDeleting) {
          request.result.close();
          reject(new Error("Database opened during pending deletion"));
          return;
        }
        if (!request.result.objectStoreNames.contains(this.STORE_NAME)) {
          const nextVersion = Math.max(request.result.version + 1, 2);
          request.result.close();
          const repair = indexedDB.open(this.DB_NAME, nextVersion);
          repair.onupgradeneeded = () => {
            if (!repair.result.objectStoreNames.contains(this.STORE_NAME)) {
              repair.result.createObjectStore(this.STORE_NAME);
            }
          };
          repair.onblocked = () => {
            abandoned = true;
            reject(new Error("User database schema repair is blocked"));
          };
          repair.onerror = () => reject(repair.error);
          repair.onsuccess = () => {
            if (abandoned || this.isDeleting) {
              repair.result.close();
              reject(new Error("Database repaired during pending deletion"));
              return;
            }
            this.acceptConnection(repair.result);
            resolve();
          };
          return;
        }
        console.warn("[UserDatabase] Database opened successfully");
        this.acceptConnection(request.result);
        resolve();
      };

      request.onupgradeneeded = (event) => {
        console.warn("[UserDatabase] Database upgrade needed");
        const db = (event.target as IDBOpenDBRequest).result;

        if (!db.objectStoreNames.contains(this.STORE_NAME)) {
          db.createObjectStore(this.STORE_NAME);
        }
      };
    });
  }

  private acceptConnection(db: IDBDatabase): void {
    this.db = db;
    db.onversionchange = () => {
      db.close();
      if (this.db === db) this.db = null;
    };
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("openmates_user_db_initialized", "true");
    }
  }

  /**
   * Save user data to IndexedDB
   */
  async saveUserData(userData: User): Promise<void> {
    // Prevent operations during deletion
    if (this.isDeleting) {
      throw new Error("User database deletion is pending");
    }

    await this.init();
    const db = this.db;
    if (this.isDeleting || !db) {
      throw new Error("User database is unavailable during deletion");
    }

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([this.STORE_NAME], "readwrite");
      const store = transaction.objectStore(this.STORE_NAME);

      // console.warn(userData);

      // CRITICAL: Preserve local last_opened if server value is empty/null/undefined
      // This prevents server sync from overwriting the user's current chat selection on tab reload
      // Only update last_opened from server if it has a meaningful value
      const lastOpenedRequest = store.get("last_opened");
      let localLastOpened: string = "";

      lastOpenedRequest.onsuccess = () => {
        localLastOpened = lastOpenedRequest.result || "";

        // Only store essential fields
        // Store user ID (required for hidden chat salt generation and other features)
        if (userData.id) {
          store.put(userData.id, "id");
        }
        store.put(userData.username || "", "username");
        store.put(!!userData.is_admin, "is_admin"); // Convert to boolean
        store.put(userData.profile_image_url || null, "profile_image_url");
        store.put(userData.credits || 0, "credits");
        store.put(userData.tfa_app_name || null, "tfa_app_name");
        store.put(!!userData.tfa_enabled, "tfa_enabled"); // Store 2FA enabled status
        // Use boolean flags from backend
        store.put(
          !!userData.consent_privacy_and_apps_default_settings,
          "consent_privacy_and_apps_default_settings",
        );
        store.put(
          !!userData.consent_mates_default_settings,
          "consent_mates_default_settings",
        );
        // Add language and darkmode
        store.put(userData.language || "en", "language");
        store.put(!!userData.darkmode, "darkmode");
        store.put(userData.currency || "", "currency"); // Save currency
        store.put(userData.last_sync_timestamp || 0, "last_sync_timestamp");

        // CRITICAL: Preserve local last_opened if server value is empty/null/undefined
        // Only update from server if server has a meaningful value (not null, undefined, or empty string)
        // This ensures tab reload uses the user's current chat selection, not stale server data
        const serverLastOpened = userData.last_opened;
        if (serverLastOpened && serverLastOpened.trim() !== "") {
          // Server has a meaningful value, use it (for cross-device sync)
          store.put(serverLastOpened, "last_opened");
          console.warn(
            `[UserDatabase] Updated last_opened from server: ${serverLastOpened}`,
          );
        } else if (localLastOpened) {
          // Server value is empty/null, preserve local value
          store.put(localLastOpened, "last_opened");
          console.warn(
            `[UserDatabase] Preserved local last_opened (server value was empty): ${localLastOpened}`,
          );
        } else {
          // Both are empty, store empty string
          store.put("", "last_opened");
        }

        // Save top recommended apps (encrypted)
        if (userData.encrypted_top_recommended_apps !== undefined) {
          store.put(
            userData.encrypted_top_recommended_apps,
            "encrypted_top_recommended_apps",
          );
        }
        // Save top recommended apps (decrypted, for local use)
        if (userData.top_recommended_apps !== undefined) {
          store.put(
            JSON.stringify(userData.top_recommended_apps || []),
            "top_recommended_apps",
          );
        }
        if (userData.encrypted_settings !== undefined) {
          store.put(userData.encrypted_settings, "encrypted_settings");
        }
        if (userData.topic_preferences !== undefined) {
          store.put(
            JSON.stringify(userData.topic_preferences || null),
            "topic_preferences",
          );
        }
        // Save random explore apps and timestamp
        if (userData.random_explore_apps !== undefined) {
          store.put(
            JSON.stringify(userData.random_explore_apps || []),
            "random_explore_apps",
          );
        }
        if (userData.random_explore_apps_timestamp !== undefined) {
          store.put(
            userData.random_explore_apps_timestamp || 0,
            "random_explore_apps_timestamp",
          );
        }
        // Save auto top-up fields - log error if missing from backend response
        if ("auto_topup_low_balance_enabled" in userData) {
          store.put(
            !!userData.auto_topup_low_balance_enabled,
            "auto_topup_low_balance_enabled",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_enabled missing from backend response! Available keys:",
            Object.keys(userData),
          );
        }
        if ("auto_topup_low_balance_threshold" in userData) {
          store.put(
            userData.auto_topup_low_balance_threshold ?? null,
            "auto_topup_low_balance_threshold",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_threshold missing from backend response!",
          );
        }
        if ("auto_topup_low_balance_amount" in userData) {
          store.put(
            userData.auto_topup_low_balance_amount ?? null,
            "auto_topup_low_balance_amount",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_amount missing from backend response!",
          );
        }
        if ("auto_topup_low_balance_currency" in userData) {
          store.put(
            userData.auto_topup_low_balance_currency ?? null,
            "auto_topup_low_balance_currency",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_currency missing from backend response!",
          );
        }
        // Save email notification fields
        if ("email_notifications_enabled" in userData) {
          store.put(
            !!userData.email_notifications_enabled,
            "email_notifications_enabled",
          );
        }
        if ("email_notification_preferences" in userData) {
          // Serialize to plain JSON string — Svelte proxy objects cannot be cloned by IDB.
          store.put(
            JSON.stringify(userData.email_notification_preferences ?? {}),
            "email_notification_preferences",
          );
        }
        // Save push notification fields
        if ("push_notification_enabled" in userData) {
          store.put(
            !!userData.push_notification_enabled,
            "push_notification_enabled",
          );
        }
        if ("push_notification_subscription" in userData) {
          store.put(
            userData.push_notification_subscription ?? null,
            "push_notification_subscription",
          );
        }
        if ("push_notification_preferences" in userData) {
          store.put(
            JSON.stringify(userData.push_notification_preferences ?? {}),
            "push_notification_preferences",
          );
        }
        if ("push_notification_banner_shown" in userData) {
          store.put(
            !!userData.push_notification_banner_shown,
            "push_notification_banner_shown",
          );
        }
        if ("default_ai_model_simple" in userData) {
          store.put(userData.default_ai_model_simple ?? null, "default_ai_model_simple");
        }
        if ("default_ai_model_voice_call" in userData) {
          store.put(userData.default_ai_model_voice_call ?? null, "default_ai_model_voice_call");
        }
        if ("default_ai_model_complex" in userData) {
          store.put(userData.default_ai_model_complex ?? null, "default_ai_model_complex");
        }
        if ("default_ai_model_most_demanding" in userData) {
          store.put(userData.default_ai_model_most_demanding ?? null, "default_ai_model_most_demanding");
        }
        if ("default_app_skill_models" in userData) {
          store.put(
            JSON.stringify(userData.default_app_skill_models ?? {}),
            "default_app_skill_models",
          );
        }
        if ("follow_up_suggestions_enabled" in userData) {
          store.put(
            userData.follow_up_suggestions_enabled !== false,
            "follow_up_suggestions_enabled",
          );
        }
        if ("recommendations_enabled" in userData) {
          store.put(userData.recommendations_enabled !== false, "recommendations_enabled");
        }
        // Furry Mode persistence is disabled until any furry art is made by human artists.
      };

      lastOpenedRequest.onerror = () => {
        // If we can't read local last_opened, fall back to server value or empty string
        console.warn(
          "[UserDatabase] Could not read local last_opened, using server value",
        );
        const serverLastOpened = userData.last_opened;
        store.put(serverLastOpened || "", "last_opened");

        // Still save other fields
        store.put(userData.username || "", "username");
        store.put(!!userData.is_admin, "is_admin");
        store.put(userData.profile_image_url || null, "profile_image_url");
        store.put(userData.credits || 0, "credits");
        store.put(userData.tfa_app_name || null, "tfa_app_name");
        store.put(!!userData.tfa_enabled, "tfa_enabled");
        store.put(
          !!userData.consent_privacy_and_apps_default_settings,
          "consent_privacy_and_apps_default_settings",
        );
        store.put(
          !!userData.consent_mates_default_settings,
          "consent_mates_default_settings",
        );
        store.put(userData.language || "en", "language");
        store.put(!!userData.darkmode, "darkmode");
        store.put(userData.currency || "", "currency");
        store.put(userData.last_sync_timestamp || 0, "last_sync_timestamp");

        if (userData.encrypted_top_recommended_apps !== undefined) {
          store.put(
            userData.encrypted_top_recommended_apps,
            "encrypted_top_recommended_apps",
          );
        }
        if (userData.top_recommended_apps !== undefined) {
          store.put(
            JSON.stringify(userData.top_recommended_apps || []),
            "top_recommended_apps",
          );
        }
        if (userData.encrypted_settings !== undefined) {
          store.put(userData.encrypted_settings, "encrypted_settings");
        }
        if (userData.topic_preferences !== undefined) {
          store.put(
            JSON.stringify(userData.topic_preferences || null),
            "topic_preferences",
          );
        }
        if (userData.random_explore_apps !== undefined) {
          store.put(
            JSON.stringify(userData.random_explore_apps || []),
            "random_explore_apps",
          );
        }
        if (userData.random_explore_apps_timestamp !== undefined) {
          store.put(
            userData.random_explore_apps_timestamp || 0,
            "random_explore_apps_timestamp",
          );
        }
        // Save auto top-up fields - log error if missing from backend response
        if ("auto_topup_low_balance_enabled" in userData) {
          store.put(
            !!userData.auto_topup_low_balance_enabled,
            "auto_topup_low_balance_enabled",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_enabled missing from backend response (error path)! Available keys:",
            Object.keys(userData),
          );
        }
        if ("auto_topup_low_balance_threshold" in userData) {
          store.put(
            userData.auto_topup_low_balance_threshold ?? null,
            "auto_topup_low_balance_threshold",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_threshold missing from backend response (error path)!",
          );
        }
        if ("auto_topup_low_balance_amount" in userData) {
          store.put(
            userData.auto_topup_low_balance_amount ?? null,
            "auto_topup_low_balance_amount",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_amount missing from backend response (error path)!",
          );
        }
        if ("auto_topup_low_balance_currency" in userData) {
          store.put(
            userData.auto_topup_low_balance_currency ?? null,
            "auto_topup_low_balance_currency",
          );
        } else {
          console.error(
            "[UserDatabase] ERROR: auto_topup_low_balance_currency missing from backend response (error path)!",
          );
        }
        // Save email notification fields
        if ("email_notifications_enabled" in userData) {
          store.put(
            !!userData.email_notifications_enabled,
            "email_notifications_enabled",
          );
        }
        if ("email_notification_preferences" in userData) {
          // Serialize to plain JSON string — Svelte proxy objects cannot be cloned by IDB.
          store.put(
            JSON.stringify(userData.email_notification_preferences ?? {}),
            "email_notification_preferences",
          );
        }
        // Save push notification fields
        if ("push_notification_enabled" in userData) {
          store.put(
            !!userData.push_notification_enabled,
            "push_notification_enabled",
          );
        }
        if ("push_notification_subscription" in userData) {
          store.put(
            userData.push_notification_subscription ?? null,
            "push_notification_subscription",
          );
        }
        if ("push_notification_preferences" in userData) {
          store.put(
            JSON.stringify(userData.push_notification_preferences ?? {}),
            "push_notification_preferences",
          );
        }
        if ("push_notification_banner_shown" in userData) {
          store.put(
            !!userData.push_notification_banner_shown,
            "push_notification_banner_shown",
          );
        }
        if ("default_ai_model_simple" in userData) {
          store.put(userData.default_ai_model_simple ?? null, "default_ai_model_simple");
        }
        if ("default_ai_model_voice_call" in userData) {
          store.put(userData.default_ai_model_voice_call ?? null, "default_ai_model_voice_call");
        }
        if ("default_ai_model_complex" in userData) {
          store.put(userData.default_ai_model_complex ?? null, "default_ai_model_complex");
        }
        if ("default_ai_model_most_demanding" in userData) {
          store.put(userData.default_ai_model_most_demanding ?? null, "default_ai_model_most_demanding");
        }
        if ("default_app_skill_models" in userData) {
          store.put(
            JSON.stringify(userData.default_app_skill_models ?? {}),
            "default_app_skill_models",
          );
        }
        if ("follow_up_suggestions_enabled" in userData) {
          store.put(
            userData.follow_up_suggestions_enabled !== false,
            "follow_up_suggestions_enabled",
          );
        }
        // Furry Mode persistence is disabled until any furry art is made by human artists.
      };

      transaction.oncomplete = () => {
        console.warn("[UserDatabase] User data saved successfully");
        resolve();
      };

      transaction.onerror = () => {
        console.error(
          "[UserDatabase] Error saving user data:",
          transaction.error,
        );
        reject(transaction.error);
      };
    });
  }

  /**
   * Get user profile data from IndexedDB
   */
  async getUserProfile(): Promise<UserProfile | null> {
    // Prevent operations during deletion
    if (this.isDeleting) {
      console.warn(
        "[UserDatabase] Skipping getUserProfile - database is being deleted",
      );
      return null;
    }

    await this.init();
    const db = this.db;
    if (this.isDeleting || !db) return null;

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([this.STORE_NAME], "readonly");
      const store = transaction.objectStore(this.STORE_NAME);

      // Get username
      const idRequest = store.get("id");
      const usernameRequest = store.get("username");
      const profileImageRequest = store.get("profile_image_url");
      const creditsRequest = store.get("credits");
      const is_adminRequest = store.get("is_admin");
      const tfa_app_nameRequest = store.get("tfa_app_name");
      const tfaEnabledRequest = store.get("tfa_enabled"); // Get tfa_enabled
      const lastOpenedRequest = store.get("last_opened"); // Get last_opened
      const lastSyncTimestampRequest = store.get("last_sync_timestamp");
      // Add requests for boolean consent flags
      const consentPrivacyRequest = store.get(
        "consent_privacy_and_apps_default_settings",
      );
      const consentMatesRequest = store.get("consent_mates_default_settings");
      // Add requests for language and darkmode
      const languageRequest = store.get("language");
      const darkmodeRequest = store.get("darkmode");

      const profile: UserProfile = {
        user_id: null,
        username: "",
        profile_image_url: null,
        credits: 0,
        is_admin: false,
        last_opened: "", // Initialize last_opened
        last_sync_timestamp: 0,
        tfa_app_name: null,
        tfa_enabled: false, // Initialize tfa_enabled
        // Initialize boolean flags
        consent_privacy_and_apps_default_settings: false,
        consent_mates_default_settings: false,
        language: "en", // Initialize language
        darkmode: false, // Initialize darkmode
        ui_font: "lexend", // Initialize UI font
        currency: "", // Initialize currency
        timezone: null, // Required by UserProfile interface
      };

      const currencyRequest = store.get("currency"); // Add request for currency
      const topRecommendedAppsRequest = store.get("top_recommended_apps"); // Get top recommended apps (decrypted)
      const encryptedTopRecommendedAppsRequest = store.get(
        "encrypted_top_recommended_apps",
      ); // Get encrypted version
      const encryptedSettingsRequest = store.get("encrypted_settings");
      const topicPreferencesRequest = store.get("topic_preferences");
      const randomExploreAppsRequest = store.get("random_explore_apps"); // Get random explore apps
      const randomExploreAppsTimestampRequest = store.get(
        "random_explore_apps_timestamp",
      ); // Get timestamp
      // Add requests for auto top-up fields
      const autoTopupLowBalanceEnabledRequest = store.get(
        "auto_topup_low_balance_enabled",
      );
      const autoTopupLowBalanceThresholdRequest = store.get(
        "auto_topup_low_balance_threshold",
      );
      const autoTopupLowBalanceAmountRequest = store.get(
        "auto_topup_low_balance_amount",
      );
      const autoTopupLowBalanceCurrencyRequest = store.get(
        "auto_topup_low_balance_currency",
      );
      // Email notification fields
      const emailNotificationsEnabledRequest = store.get(
        "email_notifications_enabled",
      );
      const emailNotificationPreferencesRequest = store.get(
        "email_notification_preferences",
      );
      // Push notification fields
      const pushNotificationEnabledRequest = store.get(
        "push_notification_enabled",
      );
      const pushNotificationSubscriptionRequest = store.get(
        "push_notification_subscription",
      );
      const pushNotificationPreferencesRequest = store.get(
        "push_notification_preferences",
      );
      const pushNotificationBannerShownRequest = store.get(
        "push_notification_banner_shown",
      );
      const disabledAiModelsRequest = store.get("disabled_ai_models");
      const disabledAiServersRequest = store.get("disabled_ai_servers");
      const serverRegionPreferenceRequest = store.get("server_region_preference");
      const defaultAppSkillModelsRequest = store.get("default_app_skill_models");
      const followUpSuggestionsEnabledRequest = store.get("follow_up_suggestions_enabled");
      const recommendationsEnabledRequest = store.get("recommendations_enabled");
      const totalChatCountRequest = store.get("total_chat_count");

      idRequest.onsuccess = () => {
        profile.user_id = idRequest.result || null;
        console.debug(
          "[UserDatabase] idRequest success, result:",
          idRequest.result,
          "profile.user_id:",
          profile.user_id,
        );
      };

      usernameRequest.onsuccess = () => {
        profile.username = usernameRequest.result || "";
      };

      profileImageRequest.onsuccess = () => {
        profile.profile_image_url = profileImageRequest.result || null;
      };

      creditsRequest.onsuccess = () => {
        profile.credits = creditsRequest.result || 0;
      };

      is_adminRequest.onsuccess = () => {
        profile.is_admin = !!is_adminRequest.result;
      };

      tfa_app_nameRequest.onsuccess = () => {
        profile.tfa_app_name = tfa_app_nameRequest.result || null;
      };

      tfaEnabledRequest.onsuccess = () => {
        // Handle tfa_enabled retrieval
        profile.tfa_enabled = !!tfaEnabledRequest.result;
      };

      lastOpenedRequest.onsuccess = () => {
        // Handle last_opened retrieval
        profile.last_opened = lastOpenedRequest.result || "";
      };

      lastSyncTimestampRequest.onsuccess = () => {
        profile.last_sync_timestamp = lastSyncTimestampRequest.result || 0;
      };

      // Handle boolean flag retrieval
      consentPrivacyRequest.onsuccess = () => {
        profile.consent_privacy_and_apps_default_settings =
          !!consentPrivacyRequest.result;
      };
      consentMatesRequest.onsuccess = () => {
        profile.consent_mates_default_settings = !!consentMatesRequest.result;
      };

      // Handle language and darkmode retrieval
      languageRequest.onsuccess = () => {
        profile.language = languageRequest.result || "en";
      };
      darkmodeRequest.onsuccess = () => {
        profile.darkmode = !!darkmodeRequest.result;
      };

      currencyRequest.onsuccess = () => {
        // Handle currency retrieval
        profile.currency = currencyRequest.result || "";
      };

      topRecommendedAppsRequest.onsuccess = () => {
        // Handle top recommended apps retrieval
        try {
          profile.top_recommended_apps = topRecommendedAppsRequest.result
            ? JSON.parse(topRecommendedAppsRequest.result)
            : undefined;
        } catch (e) {
          console.warn(
            "[UserDatabase] Failed to parse top_recommended_apps:",
            e,
          );
          profile.top_recommended_apps = undefined;
        }
      };

      encryptedTopRecommendedAppsRequest.onsuccess = () => {
        // Handle encrypted top recommended apps retrieval
        profile.encrypted_top_recommended_apps =
          encryptedTopRecommendedAppsRequest.result || null;
      };

      encryptedSettingsRequest.onsuccess = () => {
        profile.encrypted_settings = encryptedSettingsRequest.result || null;
      };

      topicPreferencesRequest.onsuccess = () => {
        try {
          profile.topic_preferences = topicPreferencesRequest.result
            ? JSON.parse(topicPreferencesRequest.result)
            : undefined;
        } catch (e) {
          console.warn(
            "[UserDatabase] Failed to parse topic_preferences:",
            e,
          );
          profile.topic_preferences = undefined;
        }
      };

      randomExploreAppsRequest.onsuccess = () => {
        // Handle random explore apps retrieval
        try {
          profile.random_explore_apps = randomExploreAppsRequest.result
            ? JSON.parse(randomExploreAppsRequest.result)
            : undefined;
        } catch (e) {
          console.warn(
            "[UserDatabase] Failed to parse random_explore_apps:",
            e,
          );
          profile.random_explore_apps = undefined;
        }
      };

      randomExploreAppsTimestampRequest.onsuccess = () => {
        // Handle random explore apps timestamp retrieval
        profile.random_explore_apps_timestamp =
          randomExploreAppsTimestampRequest.result || undefined;
      };

      // Handle auto top-up fields retrieval
      autoTopupLowBalanceEnabledRequest.onsuccess = () => {
        profile.auto_topup_low_balance_enabled =
          autoTopupLowBalanceEnabledRequest.result !== undefined
            ? !!autoTopupLowBalanceEnabledRequest.result
            : undefined;
      };
      autoTopupLowBalanceThresholdRequest.onsuccess = () => {
        profile.auto_topup_low_balance_threshold =
          autoTopupLowBalanceThresholdRequest.result !== undefined
            ? autoTopupLowBalanceThresholdRequest.result
            : undefined;
      };
      autoTopupLowBalanceAmountRequest.onsuccess = () => {
        profile.auto_topup_low_balance_amount =
          autoTopupLowBalanceAmountRequest.result !== undefined
            ? autoTopupLowBalanceAmountRequest.result
            : undefined;
      };
      autoTopupLowBalanceCurrencyRequest.onsuccess = () => {
        profile.auto_topup_low_balance_currency =
          autoTopupLowBalanceCurrencyRequest.result || undefined;
      };

      // Handle email notification fields retrieval
      emailNotificationsEnabledRequest.onsuccess = () => {
        profile.email_notifications_enabled =
          emailNotificationsEnabledRequest.result !== undefined
            ? !!emailNotificationsEnabledRequest.result
            : undefined;
      };
      emailNotificationPreferencesRequest.onsuccess = () => {
        if (emailNotificationPreferencesRequest.result) {
          try {
            profile.email_notification_preferences =
              typeof emailNotificationPreferencesRequest.result === "string"
                ? JSON.parse(emailNotificationPreferencesRequest.result)
                : emailNotificationPreferencesRequest.result;
          } catch (e) {
            console.warn(
              "[UserDatabase] Failed to parse email_notification_preferences:",
              e,
            );
            profile.email_notification_preferences = undefined;
          }
        }
      };

      // Handle push notification fields retrieval
      pushNotificationEnabledRequest.onsuccess = () => {
        profile.push_notification_enabled =
          pushNotificationEnabledRequest.result !== undefined
            ? !!pushNotificationEnabledRequest.result
            : undefined;
      };
      pushNotificationSubscriptionRequest.onsuccess = () => {
        profile.push_notification_subscription =
          pushNotificationSubscriptionRequest.result ?? undefined;
      };
      pushNotificationPreferencesRequest.onsuccess = () => {
        if (pushNotificationPreferencesRequest.result) {
          try {
            profile.push_notification_preferences =
              typeof pushNotificationPreferencesRequest.result === "string"
                ? JSON.parse(pushNotificationPreferencesRequest.result)
                : pushNotificationPreferencesRequest.result;
          } catch (e) {
            console.warn(
              "[UserDatabase] Failed to parse push_notification_preferences:",
              e,
            );
            profile.push_notification_preferences = undefined;
          }
        }
      };
      pushNotificationBannerShownRequest.onsuccess = () => {
        profile.push_notification_banner_shown =
          pushNotificationBannerShownRequest.result !== undefined
            ? !!pushNotificationBannerShownRequest.result
            : undefined;
      };

      // Handle AI model enable/disable preferences retrieval
      disabledAiModelsRequest.onsuccess = () => {
        if (disabledAiModelsRequest.result) {
          try {
            profile.disabled_ai_models =
              typeof disabledAiModelsRequest.result === "string"
                ? JSON.parse(disabledAiModelsRequest.result)
                : disabledAiModelsRequest.result;
          } catch (e) {
            console.warn(
              "[UserDatabase] Failed to parse disabled_ai_models:",
              e,
            );
            profile.disabled_ai_models = undefined;
          }
        }
      };
      disabledAiServersRequest.onsuccess = () => {
        if (disabledAiServersRequest.result) {
          try {
            profile.disabled_ai_servers =
              typeof disabledAiServersRequest.result === "string"
                ? JSON.parse(disabledAiServersRequest.result)
                : disabledAiServersRequest.result;
          } catch (e) {
            console.warn(
              "[UserDatabase] Failed to parse disabled_ai_servers:",
              e,
            );
            profile.disabled_ai_servers = undefined;
          }
        }
      };

      serverRegionPreferenceRequest.onsuccess = () => {
        profile.server_region_preference =
          serverRegionPreferenceRequest.result === "global" ? "global" : "eu";
      };

      defaultAppSkillModelsRequest.onsuccess = () => {
        if (defaultAppSkillModelsRequest.result) {
          try {
            profile.default_app_skill_models =
              typeof defaultAppSkillModelsRequest.result === "string"
                ? JSON.parse(defaultAppSkillModelsRequest.result)
                : defaultAppSkillModelsRequest.result;
          } catch (e) {
            console.warn(
              "[UserDatabase] Failed to parse default_app_skill_models:",
              e,
            );
            profile.default_app_skill_models = undefined;
          }
        }
      };

      followUpSuggestionsEnabledRequest.onsuccess = () => {
        profile.follow_up_suggestions_enabled =
          followUpSuggestionsEnabledRequest.result !== undefined
            ? !!followUpSuggestionsEnabledRequest.result
            : true;
      };

      recommendationsEnabledRequest.onsuccess = () => {
        profile.recommendations_enabled =
          recommendationsEnabledRequest.result !== undefined
            ? !!recommendationsEnabledRequest.result
            : true;
      };

      totalChatCountRequest.onsuccess = () => {
        profile.total_chat_count =
          totalChatCountRequest.result !== undefined
            ? (totalChatCountRequest.result as number)
            : undefined;
      };

      transaction.oncomplete = () => {
        console.warn("[UserDatabase] User profile retrieved:", profile);
        resolve(profile);
      };

      transaction.onerror = () => {
        console.error(
          "[UserDatabase] Error retrieving user profile:",
          transaction.error,
        );
        reject(transaction.error);
      };
    });
  }

  /**
   * Get user credits from IndexedDB
   */
  async getUserCredits(): Promise<number> {
    // Prevent operations during deletion
    if (this.isDeleting) {
      console.warn(
        "[UserDatabase] Skipping getUserCredits - database is being deleted",
      );
      return 0;
    }

    if (!this.db) {
      await this.init();
    }

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([this.STORE_NAME], "readonly");
      const store = transaction.objectStore(this.STORE_NAME);

      const request = store.get("credits");

      request.onsuccess = () => {
        resolve(request.result || 0);
      };

      request.onerror = () => {
        console.error(
          "[UserDatabase] Error retrieving user credits:",
          request.error,
        );
        reject(request.error);
      };
    });
  }

  /**
   * Clear all user data from IndexedDB
   */
  async clearUserData(): Promise<void> {
    // Prevent operations during deletion
    if (this.isDeleting) {
      console.warn(
        "[UserDatabase] Skipping clearUserData - database is being deleted",
      );
      return;
    }

    if (!this.db) {
      await this.init();
    }

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([this.STORE_NAME], "readwrite");
      const store = transaction.objectStore(this.STORE_NAME);

      const clearRequest = store.clear();

      clearRequest.onsuccess = () => {
        console.warn("[UserDatabase] User data cleared successfully");
        resolve();
      };

      clearRequest.onerror = () => {
        // Correct placement
        console.error(
          "[UserDatabase] Error clearing user data:",
          clearRequest.error,
        );
        reject(clearRequest.error);
      };
    });
  }
  // Removed duplicated closing brackets and incorrect onerror block from here

  /**
   * Compare stored user data with new data and return if there are differences
   * @param newUserData User data to compare with stored data
   */
  async hasUserDataChanged(newUserData: Partial<User>): Promise<boolean> {
    // Prevent operations during deletion
    if (this.isDeleting) {
      console.warn(
        "[UserDatabase] Skipping hasUserDataChanged - database is being deleted",
      );
      return false;
    }

    if (!this.db) {
      await this.init();
    }

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([this.STORE_NAME], "readonly");
      const store = transaction.objectStore(this.STORE_NAME);

      const userRequest = store.get("userData");

      userRequest.onsuccess = () => {
        const storedData = userRequest.result || {};

        const hasChanges =
          (newUserData.username !== undefined &&
            storedData.username !== newUserData.username) ||
          (newUserData.profile_image_url !== undefined &&
            storedData.profile_image_url !== newUserData.profile_image_url) ||
          (newUserData.credits !== undefined &&
            storedData.credits !== newUserData.credits) ||
          (newUserData.is_admin !== undefined &&
            storedData.is_admin !== newUserData.is_admin) ||
          (newUserData.tfa_app_name !== undefined &&
            storedData.tfa_app_name !== newUserData.tfa_app_name) || // Check tfa_app_name
          (newUserData.currency !== undefined &&
            storedData.currency !== newUserData.currency); // Check currency

        resolve(hasChanges);
      };

      userRequest.onerror = () => {
        console.error(
          "[UserDatabase] Error checking user data changes:",
          userRequest.error,
        );
        reject(userRequest.error);
      };
    });
  }

  /**
   * Get complete user data from IndexedDB
   */
  async getUserData(): Promise<User | null> {
    // Prevent operations during deletion
    if (this.isDeleting) {
      console.warn(
        "[UserDatabase] Skipping getUserData - database is being deleted",
      );
      return null;
    }

    if (!this.db) {
      await this.init();
    }

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([this.STORE_NAME], "readonly");
      const store = transaction.objectStore(this.STORE_NAME);

      const id = store.get("id");
      const username = store.get("username");
      const is_admin = store.get("is_admin");
      const profile_image_url = store.get("profile_image_url");
      const credits = store.get("credits");
      const tfa_app_name = store.get("tfa_app_name"); // Get tfa_app_name
      const currency = store.get("currency"); // Get currency
      const last_sync_timestamp = store.get("last_sync_timestamp");

      const userData: User = {
        username: "",
        is_admin: false,
        profile_image_url: null,
        credits: 0,
        tfa_app_name: null, // Initialize tfa_app_name
        currency: "", // Initialize currency
        last_sync_timestamp: 0,
      };

      id.onsuccess = () => (userData.id = id.result || undefined);
      username.onsuccess = () => (userData.username = username.result || "");
      is_admin.onsuccess = () => (userData.is_admin = !!is_admin.result);
      profile_image_url.onsuccess = () =>
        (userData.profile_image_url = profile_image_url.result);
      credits.onsuccess = () => (userData.credits = credits.result || 0);
      tfa_app_name.onsuccess = () =>
        (userData.tfa_app_name = tfa_app_name.result); // Assign tfa_app_name
      currency.onsuccess = () => (userData.currency = currency.result || ""); // Assign currency
      last_sync_timestamp.onsuccess = () =>
        (userData.last_sync_timestamp = last_sync_timestamp.result || 0);

      transaction.oncomplete = () => {
        console.warn("[UserDatabase] User data retrieved:", userData);
        resolve(userData);
      };

      transaction.onerror = () => {
        console.error(
          "[UserDatabase] Error retrieving user data:",
          transaction.error,
        );
        reject(transaction.error);
      };
    });
  }

  /**
   * Update specific fields of the user data
   */
  async updateUserData(partialData: Partial<User>): Promise<void> {
    // Prevent operations during deletion
    if (this.isDeleting) {
      console.warn(
        "[UserDatabase] Skipping updateUserData - database is being deleted",
      );
      return;
    }

    if (!this.db) {
      await this.init();
    }

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([this.STORE_NAME], "readwrite");
      const store = transaction.objectStore(this.STORE_NAME);

      if (partialData.username !== undefined) {
        store.put(partialData.username, "username");
      }

      if (partialData.profile_image_url !== undefined) {
        store.put(partialData.profile_image_url, "profile_image_url");
      }

      if (partialData.credits !== undefined) {
        store.put(partialData.credits, "credits");
      }

      if (partialData.is_admin !== undefined) {
        store.put(partialData.is_admin, "is_admin");
      }

      if (partialData.tfa_app_name !== undefined) {
        store.put(partialData.tfa_app_name, "tfa_app_name");
      }

      if (partialData.tfa_enabled !== undefined) {
        // Handle tfa_enabled update
        store.put(!!partialData.tfa_enabled, "tfa_enabled");
      }

      // Handle boolean flag updates
      if (partialData.consent_privacy_and_apps_default_settings !== undefined) {
        store.put(
          !!partialData.consent_privacy_and_apps_default_settings,
          "consent_privacy_and_apps_default_settings",
        );
      }
      if (partialData.consent_mates_default_settings !== undefined) {
        store.put(
          !!partialData.consent_mates_default_settings,
          "consent_mates_default_settings",
        );
      }
      // Add explicit handling for language and darkmode
      if (partialData.language !== undefined) {
        store.put(partialData.language, "language");
      }
      if (partialData.darkmode !== undefined) {
        store.put(!!partialData.darkmode, "darkmode");
      }
      if (partialData.currency !== undefined) {
        // Handle currency update
        store.put(partialData.currency, "currency");
      }
      if (partialData.last_sync_timestamp !== undefined) {
        store.put(partialData.last_sync_timestamp, "last_sync_timestamp");
      }

      if (partialData.last_opened !== undefined) {
        store.put(partialData.last_opened, "last_opened");
      }

      // Handle auto top-up fields updates
      if (partialData.auto_topup_low_balance_enabled !== undefined) {
        store.put(
          !!partialData.auto_topup_low_balance_enabled,
          "auto_topup_low_balance_enabled",
        );
      }
      if (partialData.auto_topup_low_balance_threshold !== undefined) {
        store.put(
          partialData.auto_topup_low_balance_threshold,
          "auto_topup_low_balance_threshold",
        );
      }
      if (partialData.auto_topup_low_balance_amount !== undefined) {
        store.put(
          partialData.auto_topup_low_balance_amount,
          "auto_topup_low_balance_amount",
        );
      }
      if (partialData.auto_topup_low_balance_currency !== undefined) {
        store.put(
          partialData.auto_topup_low_balance_currency,
          "auto_topup_low_balance_currency",
        );
      }

      // Handle email notification fields
      if (partialData.email_notifications_enabled !== undefined) {
        store.put(
          !!partialData.email_notifications_enabled,
          "email_notifications_enabled",
        );
      }
      if (partialData.email_notification_preferences !== undefined) {
        // Serialize to plain JSON string — Svelte $state() proxy objects cannot be
        // cloned by the IndexedDB structured clone algorithm (throws DataCloneError).
        store.put(
          JSON.stringify(partialData.email_notification_preferences),
          "email_notification_preferences",
        );
      }

      // Handle push notification fields
      if (partialData.push_notification_enabled !== undefined) {
        store.put(
          !!partialData.push_notification_enabled,
          "push_notification_enabled",
        );
      }
      if (partialData.push_notification_subscription !== undefined) {
        store.put(
          partialData.push_notification_subscription ?? null,
          "push_notification_subscription",
        );
      }
      if (partialData.push_notification_preferences !== undefined) {
        store.put(
          JSON.stringify(partialData.push_notification_preferences),
          "push_notification_preferences",
        );
      }
      if (partialData.push_notification_banner_shown !== undefined) {
        store.put(
          !!partialData.push_notification_banner_shown,
          "push_notification_banner_shown",
        );
      }

      // Handle default AI model preferences (cross-device synced via Directus + Redis cache)
      if (partialData.default_ai_model_simple !== undefined) {
        store.put(
          partialData.default_ai_model_simple,
          "default_ai_model_simple",
        );
      }
      if (partialData.default_ai_model_voice_call !== undefined) {
        store.put(
          partialData.default_ai_model_voice_call,
          "default_ai_model_voice_call",
        );
      }
      if (partialData.default_ai_model_complex !== undefined) {
        store.put(
          partialData.default_ai_model_complex,
          "default_ai_model_complex",
        );
      }
      if (partialData.default_ai_model_most_demanding !== undefined) {
        store.put(
          partialData.default_ai_model_most_demanding,
          "default_ai_model_most_demanding",
        );
      }
      if (partialData.default_app_skill_models !== undefined) {
        store.put(
          JSON.stringify(partialData.default_app_skill_models),
          "default_app_skill_models",
        );
      }
      if (partialData.follow_up_suggestions_enabled !== undefined) {
        store.put(
          !!partialData.follow_up_suggestions_enabled,
          "follow_up_suggestions_enabled",
        );
      }
      if (partialData.recommendations_enabled !== undefined) {
        store.put(!!partialData.recommendations_enabled, "recommendations_enabled");
      }
      if (partialData.encrypted_settings !== undefined) {
        store.put(partialData.encrypted_settings, "encrypted_settings");
      }
      if (partialData.topic_preferences !== undefined) {
        store.put(
          JSON.stringify(partialData.topic_preferences ?? null),
          "topic_preferences",
        );
      }
      // Furry Mode persistence is disabled until any furry art is made by human artists.

      // Handle AI model enable/disable preferences (device-local, persisted to IndexedDB)
      if (partialData.disabled_ai_models !== undefined) {
        // Serialize to JSON — Svelte $state() proxy arrays cannot be cloned by IndexedDB
        store.put(
          JSON.stringify(partialData.disabled_ai_models),
          "disabled_ai_models",
        );
      }
      if (partialData.disabled_ai_servers !== undefined) {
        // Serialize to JSON — Svelte $state() proxy objects cannot be cloned by IndexedDB
        store.put(
          JSON.stringify(partialData.disabled_ai_servers),
          "disabled_ai_servers",
        );
      }

      if (partialData.server_region_preference !== undefined) {
        store.put(
          partialData.server_region_preference === "global" ? "global" : "eu",
          "server_region_preference",
        );
      }

      // Total chat count — updated on Phase 3 sync and chat deletion
      if (partialData.total_chat_count !== undefined) {
        store.put(partialData.total_chat_count, "total_chat_count");
      }

      transaction.oncomplete = () => {
        console.warn("[UserDatabase] User data updated successfully");
        resolve();
      };

      transaction.onerror = () => {
        console.error(
          "[UserDatabase] Error updating user data:",
          transaction.error,
        );
        reject(transaction.error);
      };
    });
  }

  /**
   * Deletes the entire user database.
   *
   * A blocked IndexedDB delete request remains pending in the browser. Keep
   * operations fenced until that original request actually succeeds or fails.
   * The caller is notified promptly when another tab blocks deletion so the
   * remaining logout cleanup can proceed and retain its retry marker.
   */
  async deleteDatabase(): Promise<void> {
    if (this.deletionPromise) return this.deletionPromise;
    console.warn(
      `[UserDatabase] Attempting to delete database: ${this.DB_NAME}`,
    );

    // Set flag to prevent new operations during deletion
    this.isDeleting = true;

    let completeDeletion!: () => void;
    let failDeletion!: (error: unknown) => void;
    this.deletionPromise = new Promise<void>((resolve, reject) => {
      completeDeletion = resolve;
      failDeletion = reject;
    });
    // The caller may have already received the onblocked error before the
    // browser later reports a terminal failure.
    void this.deletionPromise.catch(() => undefined);

    const caller = new Promise<void>((resolve, reject) => {
      if (this.db) {
        this.db.close(); // Close the connection before deleting
        this.db = null;
        console.warn(
          `[UserDatabase] Database connection closed for ${this.DB_NAME}.`,
        );
      }

      setTimeout(() => {
        let request: IDBOpenDBRequest;
        try {
          request = indexedDB.deleteDatabase(this.DB_NAME);
        } catch (error) {
          this.isDeleting = false;
          this.deletionPromise = null;
          failDeletion(error);
          reject(error);
          return;
        }

        request.onsuccess = () => {
          console.warn(
            `[UserDatabase] Database ${this.DB_NAME} deleted successfully.`,
          );
          this.isDeleting = false;
          this.deletionPromise = null;

          // Clear localStorage marker used for orphaned database detection
          if (typeof localStorage !== "undefined") {
            localStorage.removeItem("openmates_user_db_initialized");
            // Also clear the cleanup marker if this is the last database being deleted
            // (chatDB will also try to clear it, but clearing twice is harmless)
            localStorage.removeItem("openmates_needs_cleanup");
            console.warn(
              "[UserDatabase] Cleared localStorage markers after database deletion",
            );
          }

          completeDeletion();
          resolve();
        };

        request.onerror = (event) => {
          console.error(
            `[UserDatabase] Error deleting database ${this.DB_NAME}:`,
            (event.target as IDBOpenDBRequest).error,
          );
          this.isDeleting = false;
          this.deletionPromise = null;
          const error = (event.target as IDBOpenDBRequest).error;
          failDeletion(error);
          reject(error);
        };

        request.onblocked = (event) => {
          console.warn(
            `[UserDatabase] Deletion of database ${this.DB_NAME} is waiting for other connections to close.`,
            event,
          );
          // The request can still succeed when the other tab closes. Do not
          // clear isDeleting or launch a competing open/delete request here.
          reject(new Error(`Deletion of database ${this.DB_NAME} is blocked`));
        };
      }, 100); // Small delay to allow pending transactions to complete
    });

    return caller;
  }
}

export const userDB = new UserDatabaseService();
