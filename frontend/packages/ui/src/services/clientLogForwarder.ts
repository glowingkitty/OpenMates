/**
 * Client Log Forwarder — Admin Live Streaming, User Debug Sessions & E2E Test Mode
 *
 * Forwards browser console logs in real-time to OpenObserve via the backend.
 *
 * Three modes:
 * 1. **Admin mode**: POST /v1/admin/client-logs — for admin users only,
 *    started automatically on admin login/session-restore.
 * 2. **Debug session mode**: POST /v1/settings/debug-logs — for any authenticated
 *    user with an active debug log sharing session. Started when the user
 *    activates "Share Debug Logs" in settings. Logs are tagged with a
 *    debugging_id for support to query via `debug.py logs --debug-id <ID>`.
 * 3. **Default diagnostic mode**: POST /v1/client-logs — privacy-safe warn/error
 *    telemetry for authenticated users unless they opt out in Privacy settings.
 * 4. **E2E test mode**: POST /e2e/client-logs — started when the app is loaded
 *    with the `#e2e-debug={runId}&e2e-token={scopedToken}` hash param injected
 *    by the Playwright test runner. Uses a scoped HMAC token (NOT the internal
 *    service token). Works pre-login so login flow itself is captured.
 *
 * Architecture context: docs/architecture/admin-console-log-forwarding.md
 *
 * Flow:
 *   login/session-restore (admin) -> start() -> hooks logCollector.onNewLog
 *   -> batches every FLUSH_INTERVAL_MS -> POST /v1/admin/client-logs
 *
 *   user activates debug session -> startDebugSession(id) -> same hook/batch flow
 *   -> POST /v1/settings/debug-logs (with debugging_id in body)
 *
 *   E2E test load -> startE2E(runId, token) -> same hook/batch flow
 *   -> POST /e2e/client-logs (X-E2E-Debug-Token header, no session cookie)
 *
 *   logout / deactivate -> stop() -> unhooks listener, drains buffer
 *   NOTE: stop() does NOT stop E2E mode — E2E forwarding persists across
 *   login/logout cycles within the same page load so the full test flow
 *   (including the login step itself) is captured.
 */

import { logCollector } from "./logCollector";
import type { ConsoleLogEntry } from "./logCollector";
import { getApiEndpoint, apiEndpoints } from "../config/api";

// ----- Configuration -------------------------------------------------------

/** How often (ms) to flush the pending batch to the backend (admin/debug modes). */
const FLUSH_INTERVAL_MS = 5_000;

/** Flush interval for ephemeral mode — slower to reduce request volume. */
const EPHEMERAL_FLUSH_INTERVAL_MS = 10_000;

/** Maximum entries per batch (matches backend validation limit). */
const MAX_BATCH_SIZE = 200;

/** Maximum batches sent in one flush cycle to avoid request spikes. */
const MAX_BATCHES_PER_FLUSH = 25;

/** IndexedDB database name for durable admin log queue. */
const QUEUE_DB_NAME = "openmates_admin_client_log_queue";

/** IndexedDB object store holding unsent admin log entries. */
const QUEUE_STORE_NAME = "pending_entries";

/** Schema version for the durable admin log queue DB. */
/** Bumped 1→2: force onupgradeneeded on clients with broken schema-less v1 DB */
const QUEUE_DB_VERSION = 2;

/** SessionStorage key for preserving E2E log forwarding across page reloads. */
const E2E_SESSION_KEY = "openmates_e2e_log_forwarding";

// ---------------------------------------------------------------------------

/** Unique tab ID generated once per page load — disambiguates multiple open tabs. */
const TAB_ID = Math.random().toString(36).slice(2, 8);

function getPagePath(): string {
  try {
    return window.location.pathname;
  } catch {
    return "";
  }
}

type QueuedLogEntry = {
  id?: number;
  timestamp: number;
  level: ConsoleLogEntry["level"];
  message: string;
};

type EphemeralMode = {
  sessionPseudonym: string;
  flushTimer: ReturnType<typeof setInterval> | null;
  buffer: QueuedLogEntry[];
  flushInProgress: boolean;
};

function openQueueDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }

    const request = indexedDB.open(QUEUE_DB_NAME, QUEUE_DB_VERSION);

    request.onerror = () =>
      reject(request.error ?? new Error("Failed to open queue DB"));

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE_NAME)) {
        db.createObjectStore(QUEUE_STORE_NAME, {
          keyPath: "id",
          autoIncrement: true,
        });
      }
    };

    request.onsuccess = () => resolve(request.result);
  });
}

class ClientLogForwarderService {
  private running = false;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private flushInProgress = false;
  private authenticatedGeneration = 0;

  /**
   * When set, the forwarder runs in debug session mode:
   * - Uses POST /v1/settings/debug-logs instead of /v1/admin/client-logs
   * - Includes the debugging_id in the request body
   * - Available to any authenticated user (not just admins)
   */
  private debugSessionId: string | null = null;

  /**
   * When set, the forwarder runs in default diagnostic mode for all authenticated users:
   * - Uses POST /v1/client-logs with a random session_pseudonym
   * - No user_email or user_id sent — only the per-session UUID
   * - Sends warning/error logs only and deduplicates repeated messages
   * - Content-level sanitization strips PII (emails, UUIDs, base64, long strings)
   */
  private ephemeralMode: EphemeralMode | null = null;

  /**
   * When set, the forwarder runs in E2E test mode:
   * - Uses POST /e2e/client-logs with X-E2E-Debug-Token header
   * - No session cookie required (credentials: "omit")
   * - Started pre-login from the #e2e-debug= hash param
   * - Survives login/logout cycles within the same page load
   */
  private e2eMode: { runId: string; token: string } | null = null;

  // Fallback queue if IndexedDB is unavailable in the runtime.
  private volatileQueue: QueuedLogEntry[] = [];
  private durableQueueNeedsReset = false;
  private durableQueueReset: Promise<void> | null = null;

  private readonly logListener = (entry: ConsoleLogEntry): void => {
    // Feed main queue (admin/debug/e2e modes)
    if (this.running || this.e2eMode) void this.enqueue(entry);
    // Feed privacy-safe diagnostic buffer if active (with content sanitization + level filter)
    if (this.ephemeralMode) {
      // Default telemetry only sends warnings/errors. Raw info/debug/log entries are
      // too noisy and more likely to contain accidental content-bearing context.
      if (entry.level !== 'warn' && entry.level !== 'error') return;
      // Apply content-level sanitization to strip PII
      const sanitizedMessage = logCollector.sanitizeContent(entry.message);
      this.ephemeralMode.buffer.push({
        timestamp: entry.timestamp,
        level: entry.level,
        message: sanitizedMessage,
      });
      // Cap buffer at 500 entries to prevent memory issues
      if (this.ephemeralMode.buffer.length > 500) {
        this.ephemeralMode.buffer = this.ephemeralMode.buffer.slice(-500);
      }
    }
  };

  /**
   * Start forwarding in admin mode. Call for admin users after auth,
   * or for ALL authenticated users on dev (backend allows all users on dev).
   * Safe to call multiple times — idempotent.
   */
  start(): void {
    if (this.e2eMode || this.restoreE2EFromSession()) return;
    if (this.running) return;
    this.authenticatedGeneration += 1;
    this.debugSessionId = null;
    this.running = true;
    logCollector.onNewLog(this.logListener);
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    void this.flush();
  }

  /**
   * Start forwarding in debug session mode. Call for any authenticated user
   * who has activated a debug log sharing session.
   *
   * @param debuggingId — The debug session ID (e.g. 'dbg-a3f2c8')
   */
  startDebugSession(debuggingId: string): void {
    if (this.e2eMode || this.restoreE2EFromSession()) return;
    if (this.running) return;
    this.authenticatedGeneration += 1;
    this.debugSessionId = debuggingId;
    this.running = true;
    logCollector.onNewLog(this.logListener);
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    void this.flush();
  }

  /**
   * Start forwarding in E2E test mode. Called when the page detects the
   * `#e2e-debug={runId}&e2e-token={token}` hash param injected by the
   * Playwright test runner.
   *
   * - Works pre-login: uses X-E2E-Debug-Token header, no session cookie.
   * - Survives login/logout: stop() does NOT stop E2E mode.
   * - Runs in parallel with admin/debug-session mode if those start later.
   * - Idempotent: safe to call multiple times with the same runId.
   *
   * @param runId  — The E2E run correlation ID (e.g. '2026-03-17T03:00:00Z-background-chat-notification')
   * @param token  — The scoped HMAC token (derived from INTERNAL_API_SHARED_TOKEN, NOT the token itself)
   */
  startE2E(runId: string, token: string): void {
    if (this.e2eMode?.runId === runId) return; // idempotent
    this.e2eMode = { runId, token };
    this.persistE2EToSession(runId, token);
    // Start the flush loop if not already running for another mode.
    // If already running for admin/debug mode, the E2E mode piggybacks on the
    // existing flush loop — flush() checks e2eMode independently.
    if (!this.running) {
      logCollector.onNewLog(this.logListener);
      this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    }
    void this.flush();
    console.debug(`[ClientLogForwarder] E2E mode started, run_id=${runId}`);
  }

  /**
   * Start forwarding privacy-safe warning/error diagnostics for authenticated users.
   * Logs are anonymized (content sanitization + random session UUID) and sent
   * to the /v1/client-logs endpoint. No user identity is included.
   *
   * Runs in parallel with admin/debug modes if the user is also an admin.
   * Safe to call multiple times — idempotent.
   */
  startEphemeral(): void {
    if (this.e2eMode || this.restoreE2EFromSession()) return;
    if (this.ephemeralMode) return; // idempotent

    // Generate a per-session UUID. Use sessionStorage so it dies on tab close.
    let pseudonym = sessionStorage.getItem('ephemeral_session_id');
    if (!pseudonym) {
      pseudonym = crypto.randomUUID();
      sessionStorage.setItem('ephemeral_session_id', pseudonym);
    }

    this.ephemeralMode = {
      sessionPseudonym: pseudonym,
      flushTimer: null,
      buffer: [],
      flushInProgress: false,
    };

    // If we're not already listening for logs (admin mode not running), start.
    if (!this.running && !this.e2eMode) {
      logCollector.onNewLog(this.logListener);
    }

    this.ephemeralMode.flushTimer = setInterval(
      () => void this.flushEphemeral(),
      EPHEMERAL_FLUSH_INTERVAL_MS,
    );
    console.debug('[ClientLogForwarder] Default diagnostics started');
  }

  /**
   * Stop ephemeral mode forwarding and drain any remaining buffer.
   */
  async stopEphemeral(drain: boolean = true): Promise<void> {
    const mode = this.ephemeralMode;
    if (!mode) return;
    if (mode.flushTimer !== null) clearInterval(mode.flushTimer);
    // Detach synchronously so expiry cleanup cannot collect more logs or stop a
    // new session while a final upload from the old session is in flight.
    this.ephemeralMode = null;
    // Only remove listener if no other mode is active
    if (!this.running && !this.e2eMode) {
      logCollector.offNewLog(this.logListener);
    }
    if (drain) await this.flushEphemeral(mode);
  }

  /** Whether the forwarder is currently running (any mode). */
  get isRunning(): boolean {
    return this.running || this.e2eMode !== null || this.ephemeralMode !== null;
  }

  /** The active debug session ID, or null if in admin mode or stopped. */
  get activeDebugSessionId(): string | null {
    return this.debugSessionId;
  }

  /** The active E2E run ID, or null if not in E2E mode. */
  get activeE2ERunId(): string | null {
    return this.e2eMode?.runId ?? null;
  }

  /**
   * Stop admin/debug-session forwarding and drain any buffered entries.
   * Call on logout or when admin status is lost.
   *
   * NOTE: This does NOT stop E2E mode. E2E mode runs for the entire page
   * lifetime so login/logout transitions are fully captured.
   */
  async stop(drain: boolean = true): Promise<void> {
    if (!this.running) return;
    this.authenticatedGeneration += 1;
    this.running = false;
    this.debugSessionId = null;
    if (!drain && !this.e2eMode) {
      // A definitively rejected session must not carry raw logs into the next
      // account/debug session. Serialize the durable clear before new writes.
      this.volatileQueue = [];
      this.durableQueueNeedsReset = true;
      void this.resetDurableQueue();
    }
    // Ephemeral mode runs independently — do NOT stop it here.
    // It has its own lifecycle (startEphemeral/stopEphemeral) and should
    // survive admin/debug stop calls. It is only stopped explicitly on
    // logout via stopEphemeral() or when the user opts out.
    // Only remove the log listener if no other mode needs it.
    if (!this.e2eMode && !this.ephemeralMode) {
      logCollector.offNewLog(this.logListener);
    }
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    // Best-effort final drain before teardown.
    if (drain) await this.flush(true);
  }

  private async enqueue(entry: ConsoleLogEntry): Promise<void> {
    const generation = this.authenticatedGeneration;
    const queued: QueuedLogEntry = {
      timestamp: entry.timestamp,
      level: entry.level,
      message: entry.message,
    };

    try {
      await this.resetDurableQueue();
      if (!this.e2eMode && generation !== this.authenticatedGeneration) return;
      if (this.durableQueueNeedsReset) throw new Error("Queue reset pending");
      const db = await openQueueDb();
      if (!this.e2eMode && generation !== this.authenticatedGeneration) {
        db.close();
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([QUEUE_STORE_NAME], "readwrite");
        const store = tx.objectStore(QUEUE_STORE_NAME);
        const request = store.add(queued);
        request.onerror = () =>
          reject(request.error ?? new Error("Failed to enqueue log entry"));
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error("Queue write transaction failed"));
      });
      db.close();
    } catch {
      if (this.e2eMode || generation === this.authenticatedGeneration) this.volatileQueue.push(queued);
    }

    // The admin/debug uploader sends on its FLUSH_INTERVAL_MS timer: every request pays a
    // full session check on the server, so a send per log line loaded the API and the CMS
    // during chat turns. The token-scoped E2E-only uploader still sends at once.
    if (this.e2eMode && !this.running) {
      void this.flush();
    }
  }

  private async resetDurableQueue(): Promise<void> {
    if (!this.durableQueueNeedsReset) return;
    if (!this.durableQueueReset) {
      this.durableQueueReset = (async () => {
        const db = await openQueueDb();
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction([QUEUE_STORE_NAME], "readwrite");
            tx.objectStore(QUEUE_STORE_NAME).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error("Queue reset failed"));
            tx.onabort = () => reject(tx.error ?? new Error("Queue reset aborted"));
          });
          this.durableQueueNeedsReset = false;
        } finally {
          db.close();
        }
      })().catch(() => {
        // New logs can use the empty volatile queue. Keep durable reads blocked
        // until a later successful clear so previous-account entries stay local.
      }).finally(() => { this.durableQueueReset = null; });
    }
    await this.durableQueueReset;
  }

  private persistE2EToSession(runId: string, token: string): void {
    try {
      sessionStorage.setItem(E2E_SESSION_KEY, JSON.stringify({ runId, token }));
    } catch {
      // Session persistence is best-effort; the current page still forwards logs.
    }
  }

  private restoreE2EFromSession(): boolean {
    if (this.e2eMode) return true;
    try {
      const raw = sessionStorage.getItem(E2E_SESSION_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as { runId?: unknown; token?: unknown };
      if (typeof parsed.runId !== "string" || typeof parsed.token !== "string") {
        sessionStorage.removeItem(E2E_SESSION_KEY);
        return false;
      }
      this.startE2E(parsed.runId, parsed.token);
      return true;
    } catch {
      return false;
    }
  }

  private async readQueuedBatch(limit: number): Promise<QueuedLogEntry[]> {
    try {
      await this.resetDurableQueue();
      if (this.durableQueueNeedsReset) return [];
      const db = await openQueueDb();
      const rows = await new Promise<QueuedLogEntry[]>((resolve, reject) => {
        const tx = db.transaction([QUEUE_STORE_NAME], "readonly");
        const store = tx.objectStore(QUEUE_STORE_NAME);
        const request = store.openCursor();
        const acc: QueuedLogEntry[] = [];

        request.onerror = () =>
          reject(request.error ?? new Error("Failed to read queued logs"));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || acc.length >= limit) {
            resolve(acc);
            return;
          }
          acc.push(cursor.value as QueuedLogEntry);
          cursor.continue();
        };

        tx.onerror = () =>
          reject(tx.error ?? new Error("Queue read transaction failed"));
      });
      db.close();
      return rows;
    } catch {
      return [];
    }
  }

  private async deleteQueuedBatch(ids: number[]): Promise<void> {
    if (ids.length === 0) return;

    try {
      const db = await openQueueDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([QUEUE_STORE_NAME], "readwrite");
        const store = tx.objectStore(QUEUE_STORE_NAME);
        for (const id of ids) {
          store.delete(id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error("Queue delete transaction failed"));
      });
      db.close();
    } catch {
      // Keep entries in persistent queue when deletion fails; retry on next flush.
    }
  }

  /**
   * Flush the ephemeral buffer to /v1/client-logs.
   * Runs on its own timer (every 10s). Never throws.
   */
  private async flushEphemeral(mode = this.ephemeralMode): Promise<void> {
    if (!mode || mode.flushInProgress || mode.buffer.length === 0) return;
    mode.flushInProgress = true;

    // Take up to MAX_BATCH_SIZE entries from the buffer
    const batch = mode.buffer.splice(0, MAX_BATCH_SIZE);

    // Deduplicate: if the same message appears >3 times, collapse
    const deduped: QueuedLogEntry[] = [];
    const counts = new Map<string, number>();
    for (const entry of batch) {
      const key = `${entry.level}:${entry.message.slice(0, 80)}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count <= 3) {
        deduped.push(entry);
      } else if (count === 4) {
        // Add a single "repeated N times" entry
        deduped.push({
          timestamp: entry.timestamp,
          level: entry.level,
          message: `[repeated] ${entry.message.slice(0, 200)}`,
        });
      }
      // count > 4: silently drop
    }

    const entries = deduped.map((e) => ({
      timestamp: e.timestamp,
      level: e.level,
      message: e.message,
    }));

    const metadata = {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      pageUrl: getPagePath(),
      tabId: TAB_ID,
    };

    try {
      const endpoint = getApiEndpoint(apiEndpoints.settings.clientLogsEphemeral);
      const body = {
        logs: entries,
        metadata,
        session_pseudonym: mode.sessionPseudonym,
      };
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'include', // needed for auth + rate limiting only
        keepalive: true,
      });
      if (response.status === 401 || response.status === 403) {
        if (this.ephemeralMode === mode) {
          void this.stopEphemeral(false);
          void this.stop(false);
        }
        return;
      }
      if (!response.ok) throw new Error(`Diagnostic upload returned ${response.status}`);
    } catch (err) {
      // Push entries back to buffer on failure (retry next interval)
      console.warn('[ClientLogForwarder] Ephemeral flush failed, will retry:', err);
      if (this.ephemeralMode === mode) {
        mode.buffer.unshift(...deduped);
        // Re-cap after re-insert
        if (mode.buffer.length > 500) {
          mode.buffer = mode.buffer.slice(-500);
        }
      }
    } finally {
      mode.flushInProgress = false;
    }
  }

  /**
   * Flush the current buffer to the backend.
   * Never throws — log forwarding must never break the app.
   *
   * When E2E mode is active, the main queue is sent only to the E2E endpoint.
   * Admin/debug forwarding uses cookies and can fail CORS during Playwright
   * runs; `/e2e/client-logs` is the authenticated test-only capture path.
   */
  private async flush(force: boolean = false): Promise<void> {
    if (this.flushInProgress) return;
    const shouldFlushNormal = (this.running || force) && !this.e2eMode;
    const shouldFlushE2E = this.e2eMode !== null;
    const generation = this.authenticatedGeneration;
    if (!shouldFlushNormal && !shouldFlushE2E) return;

    this.flushInProgress = true;
    try {
      let processedBatches = 0;
      while (this.running || force || this.e2eMode) {
        if (shouldFlushNormal && generation !== this.authenticatedGeneration) break;
        if (processedBatches >= MAX_BATCHES_PER_FLUSH) {
          break;
        }

        const volatileBatch = this.volatileQueue.slice(0, MAX_BATCH_SIZE);
        const durableBatch =
          volatileBatch.length > 0
            ? []
            : await this.readQueuedBatch(MAX_BATCH_SIZE);
        const batch = volatileBatch.length > 0 ? volatileBatch : durableBatch;

        if (batch.length === 0) {
          break;
        }
        if (shouldFlushNormal && generation !== this.authenticatedGeneration) break;

        const entries = batch.map((e) => ({
          timestamp: e.timestamp,
          level: e.level,
          message: e.message,
        }));

        const metadata = {
          userAgent:
            typeof navigator !== "undefined" ? navigator.userAgent : "",
          pageUrl: getPagePath(),
          tabId: TAB_ID,
        };

        // --- Send to admin/debug-session endpoint (if in normal running mode) ---
        let normalOk = !shouldFlushNormal; // skip if not in normal mode
        if (shouldFlushNormal) {
          const isDebugSession = this.debugSessionId !== null;
          const endpoint = isDebugSession
            ? getApiEndpoint(apiEndpoints.settings.debugLogs)
            : getApiEndpoint(apiEndpoints.admin.clientLogs);
          const body = isDebugSession
            ? { logs: entries, metadata, debugging_id: this.debugSessionId }
            : { logs: entries, metadata };
          try {
            const response = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
              credentials: "include",
              keepalive: true,
            });
            normalOk = response.ok;
            // A response from before logout/re-login cannot stop the new
            // authenticated uploader or acknowledge its queued entries.
            if (generation !== this.authenticatedGeneration) break;
            if (response.status === 401 || response.status === 403) {
              void this.stopEphemeral(false);
              void this.stop(false);
              break;
            }
          } catch {
            normalOk = false;
          }
        }

        // --- Send to E2E endpoint (if in E2E mode) ---
        let e2eOk = !shouldFlushE2E; // skip if not in E2E mode
        if (shouldFlushE2E && this.e2eMode) {
          const endpoint = getApiEndpoint(apiEndpoints.e2e.clientLogs);
          const body = {
            run_id: this.e2eMode.runId,
            logs: entries,
            metadata,
          };
          try {
            const response = await fetch(endpoint, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-E2E-Debug-Token": this.e2eMode.token,
              },
              body: JSON.stringify(body),
              credentials: "omit", // no session cookie needed
              keepalive: true,
            });
            e2eOk = response.ok;
          } catch {
            e2eOk = false;
          }
        }

        // Only advance the queue if at least one send succeeded.
        // If both failed, stop flushing (network down, retry next interval).
        const anyOk = normalOk || e2eOk;
        if (!anyOk) {
          break;
        }

        processedBatches += 1;

        if (volatileBatch.length > 0) {
          this.volatileQueue.splice(0, volatileBatch.length);
        } else {
          const ids = durableBatch
            .map((row) => row.id)
            .filter((id): id is number => typeof id === "number");
          await this.deleteQueuedBatch(ids);
        }

        if (batch.length < MAX_BATCH_SIZE) {
          break;
        }

        // After first batch, only continue if in a running mode (not just E2E)
        // to avoid looping purely for E2E draining on stop().
        if (!this.running && !force) {
          break;
        }
      }
    } finally {
      this.flushInProgress = false;
    }
  }
}

export const clientLogForwarder = new ClientLogForwarderService();
