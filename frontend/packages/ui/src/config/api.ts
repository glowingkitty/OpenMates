// API base URLs from environment
// VITE_API_URL: Single URL for self-hosted deployments (takes precedence over all other settings)
// VITE_API_URL_DEV/PROD: Environment-specific URLs for cloud deployments
//
// Upload server URLs from environment
// VITE_UPLOAD_URL: Single URL for self-hosted deployments (takes precedence)
// VITE_UPLOAD_URL_DEV/PROD: Environment-specific upload server URLs for cloud deployments
// The upload server (app-uploads microservice) is a separate VM — NOT proxied through the web app.
// Both dev and prod deployments use the same upload server: https://upload.openmates.org
// The upload server distinguishes dev vs prod requests via the Origin header (set by Caddy).
export const uploadUrls = {
  development:
    import.meta.env.VITE_UPLOAD_URL_DEV || "https://upload.openmates.org",
  production:
    import.meta.env.VITE_UPLOAD_URL_PROD || "https://upload.openmates.org",
} as const;

// Helper to get the upload server base URL
export function getUploadUrl(): string {
  // VITE_UPLOAD_URL takes precedence — used for self-hosted deployments
  if (import.meta.env.VITE_UPLOAD_URL) {
    return import.meta.env.VITE_UPLOAD_URL;
  }

  switch (import.meta.env.VITE_ENV) {
    case "production":
      return uploadUrls.production;
    case "preview":
      return uploadUrls.development;
    default:
      return uploadUrls.development;
  }
}

export const apiUrls = {
  development: import.meta.env.VITE_API_URL_DEV || "http://localhost:8000",
  production: import.meta.env.VITE_API_URL_PROD || "https://api.openmates.org",
} as const;

// This capability is process-local and may only be enabled after the browser
// has installed a real Project file executor. The WebSocket is reconnected by
// ChatSynchronizationService when the value changes.
let projectFileJobsCapabilityEnabled = false;
let chatMetadataRecoveryCapabilityEnabled = false;

/** Enable only after the sealed metadata handler has been installed. */
export function setChatMetadataRecoveryCapabilityEnabled(enabled: boolean): void {
  chatMetadataRecoveryCapabilityEnabled = enabled;
}
let remoteCommandJobsCapabilityEnabled = false;

export function setProjectFileJobsCapabilityEnabled(enabled: boolean): void {
  projectFileJobsCapabilityEnabled = enabled;
}

export function setRemoteCommandJobsCapabilityEnabled(enabled: boolean): void {
  remoteCommandJobsCapabilityEnabled = enabled;
}

// Assistant Project creation: enabled only while the Rust-core creation relay
// is installed (projectCreateRelay.ts); the server sends creation requests only
// to a socket that advertises it together with `project_file_jobs`.
let projectCreateRequestsCapabilityEnabled = false;

export function setProjectCreateRequestsCapabilityEnabled(enabled: boolean): void {
  projectCreateRequestsCapabilityEnabled = enabled;
}

// Assistant Plan creation: enabled only while the plan creation relay is installed
// (planCreateRelay.ts); the server sends `plan_create_requested` only to sockets
// advertising it.
let planCreateRequestsCapabilityEnabled = false;

export function setPlanCreateRequestsCapabilityEnabled(enabled: boolean): void {
  planCreateRequestsCapabilityEnabled = enabled;
}

// Assistant Memory writes (save_memory): enabled only while the Rust core job
// runner is installed (assistantMemoryWrites.ts, flag-on builds).
let taskUpdateJobsCapabilityEnabled = false;

/** Advertise only while the browser's encrypted Task executor is installed. */
export function setTaskUpdateJobsCapabilityEnabled(enabled: boolean): void {
  taskUpdateJobsCapabilityEnabled = enabled;
}

let memoryWriteJobsCapabilityEnabled = false;

export function setMemoryWriteJobsCapabilityEnabled(enabled: boolean): void {
  memoryWriteJobsCapabilityEnabled = enabled;
}

// Chat orchestration (any chat starts and coordinates other main chats): enabled
// only while the Rust-core job runner is installed (flag-on builds).
let chatOrchestrationJobsCapabilityEnabled = false;

export function setChatOrchestrationJobsCapabilityEnabled(enabled: boolean): void {
  chatOrchestrationJobsCapabilityEnabled = enabled;
}

function getBrowserDerivedApiUrl(): string | null {
  if (typeof window === "undefined") {
    return null;
  }

  const host = window.location.hostname;
  if (
    host.includes(".dev.") ||
    host.startsWith("dev.") ||
    host === "localhost" ||
    host === "127.0.0.1"
  ) {
    return "https://api.dev.openmates.org";
  }

  if (host === "openmates.org" || host === "app.openmates.org") {
    return "https://api.openmates.org";
  }

  return null;
}

// Helper to get API URL
export function getApiUrl(): string {
  // VITE_API_URL takes precedence - used for self-hosted deployments
  // This allows setting a single API URL at build time without needing VITE_ENV
  // Example: VITE_API_URL=http://192.168.1.100:8000 pnpm build
  if (import.meta.env.VITE_API_URL) {
    return import.meta.env.VITE_API_URL;
  }

  const browserDerivedApiUrl = getBrowserDerivedApiUrl();
  if (browserDerivedApiUrl) {
    return browserDerivedApiUrl;
  }

  // Use VITE_ENV to distinguish between environments.
  // This variable should be set in your deployment environment (e.g., Vercel).
  switch (import.meta.env.VITE_ENV) {
    case "production":
      return apiUrls.production;
    case "preview":
      return apiUrls.development; // Use development URL for previews
    default:
      // Fallback for local development where VITE_ENV is not set.
      return apiUrls.development;
  }
}

/**
 * Check if the app is running against a development server.
 * Returns true for preview deployments (VITE_ENV=preview), local dev,
 * and any non-production environment. Used to enable dev-only features
 * like all-user console log forwarding to OpenObserve.
 */
export function isDevEnvironment(): boolean {
  return import.meta.env.VITE_ENV !== "production";
}

export const RUST_HISTORY_OPT_OUT_KEY = 'openmates_rust_core_history';

/** Negotiate at socket creation, including sockets opened before the Worker is ready. */
export function usesOpenedChatStartup(): boolean {
  if (import.meta.env.VITE_OPENMATES_RUST_CORE !== '1' || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(RUST_HISTORY_OPT_OUT_KEY) !== 'ts';
  } catch {
    return false;
  }
}

// Helper to get WebSocket URL
export function getWebSocketUrl(sessionId?: string, token?: string): string {
  const apiUrl = getApiUrl();
  // Replace http with ws and https with wss
  let wsUrl = apiUrl.replace(/^http/, "ws") + "/v1/ws";

  const params: string[] = [];
  if (sessionId) {
    params.push(`sessionId=${sessionId}`);
  }
  if (token) {
    params.push(`token=${encodeURIComponent(token)}`);
  }
  const clientCapabilities = [
    ...(usesOpenedChatStartup() ? ["chat_startup_opened_v1"] : []),
    "canonical_embed_receipts_v1",
    "typed_recovery_outputs_v2",
    ...(chatMetadataRecoveryCapabilityEnabled ? ["chat_metadata_recovery"] : []),
    ...(projectFileJobsCapabilityEnabled ? ["project_file_jobs"] : []),
    ...(remoteCommandJobsCapabilityEnabled ? ["remote_command_jobs"] : []),
    ...(projectCreateRequestsCapabilityEnabled ? ["project_create_requests", "project_create_location_picker"] : []),
    ...(planCreateRequestsCapabilityEnabled ? ["plan_create_requests"] : []),
    ...(taskUpdateJobsCapabilityEnabled ? ["task_update_jobs"] : []),
    ...(memoryWriteJobsCapabilityEnabled ? ["memory_write_jobs"] : []),
    ...(chatOrchestrationJobsCapabilityEnabled ? ["chat_orchestration_jobs"] : []),
    "agentic-storage-v2",
    ...(import.meta.env.VITE_OPENMATES_RUST_CORE === "1" ? ["parallel_chat_turns_v1"] : []),
  ];
  if (clientCapabilities.length > 0) {
    params.push(`client_capabilities=${clientCapabilities.join(",")}`);
  }

  if (params.length > 0) {
    wsUrl += `?${params.join("&")}`;
  }

  return wsUrl;
}

// Upload server endpoints (separate base URL — use getUploadUrl() + these paths)
export const uploadEndpoints = {
  // Upload a profile image (JPEG, already processed by browser canvas to 340x340).
  // Returns { status: "ok", url: "https://..." } on success.
  // Returns { status: "rejected", reject_count: N, detail: "..." } on content safety violation.
  // Returns { status: "account_deleted" } when the 4th violation threshold is reached.
  profile_image: "/v1/upload/profile-image",
} as const;

// Helper to get a full upload server endpoint URL
export function getUploadEndpoint(path: string = ""): string {
  return `${getUploadUrl()}${path}`;
}

// API endpoints
export const apiEndpoints = {
  auth: {
    methods: "/v1/auth/methods", // Current user's available authentication methods
    // Session management
    lookup: "/v1/auth/lookup", // Email-only first step to get available login methods
    login: "/v1/auth/login", // Login with username/email and password
    logout: "/v1/auth/logout", // Logout and invalidate token
    logoutAll: "/v1/auth/logout/all", // Logout all sessions
    policyViolationLogout: "/v1/auth/policy-violation-logout", // Logout due to policy violation
    session: "/v1/auth/session", // New session endpoint

    // Registration and verification
    check_invite_token_valid: "/v1/auth/check_invite_token_valid", // Check if invite token is valid
    check_username_valid: "/v1/auth/check_username_valid", // Check if username is valid and available
    request_confirm_email_code: "/v1/auth/request_confirm_email_code", // Request confirmation email code
    check_confirm_email_code: "/v1/auth/check_confirm_email_code", // Verify email confirmation code
    setup_password: "/v1/auth/setup_password", // Setup password and create user account

    // Passkey endpoints
    passkey_registration_initiate: "/v1/auth/passkey/registration/initiate", // Initiate passkey registration
    passkey_registration_complete: "/v1/auth/passkey/registration/complete", // Complete passkey registration
    passkey_assertion_initiate: "/v1/auth/passkey/assertion/initiate", // Initiate passkey login
    passkey_assertion_verify: "/v1/auth/passkey/assertion/verify", // Verify passkey login
    passkey_list: "/v1/auth/passkeys", // List all user passkeys
    passkey_rename: "/v1/auth/passkeys/rename", // Rename a passkey
    passkey_delete: "/v1/auth/passkeys/delete", // Delete a passkey
    passkey_verify_device: "/v1/auth/passkey/verify/device", // Verify passkey for new device verification

    // Legacy signup endpoints
    signup: "/v1/auth/signup", // Sign up with username, email, password
    verify_email_code: "/v1/auth/verify_email_code", // Verify email code for older signup flow

    // 2FA management
    setup_2fa: "/v1/auth/2fa/setup/initiate", // Setup 2FA, returns QR code to scan
    request_backup_codes: "/v1/auth/2fa/setup/request-backup-codes", // Get backup codes after verifying 2FA
    confirm_codes_stored: "/v1/auth/2fa/setup/confirm-codes-stored", // Confirm backup codes are stored by user
    confirm_recoverykey_stored: "/v1/auth/recovery-key/confirm-stored", // Confirm recovery key is stored by user
    regenerate_recovery_key: "/v1/auth/recovery-key/regenerate", // Regenerate recovery key (requires auth)
    reset_backup_codes: "/v1/auth/2fa/setup/reset-backup-codes", // Regenerate backup codes (requires auth, 2FA must be enabled)
    setup_2fa_provider: "/v1/auth/2fa/setup/provider", // Save which 2FA provider was used
    verify_2fa_code: "/v1/auth/2fa/setup/verify-signup", // Verify 2FA OTP code during login
    verifyDevice2FA: "/v1/auth/2fa/verify/device", // Verify 2FA OTP code for new device

    // Gifted credits endpoints
    checkGift: "/v1/auth/check-gift", // Check if user has gifted signup credits
    acceptGift: "/v1/auth/accept-gift", // Accept gifted signup credits

    // Account recovery endpoints (for users who lost all login methods including recovery key)
    recovery_request: "/v1/auth/recovery/request-code", // Request account recovery code via email
    recovery_verify: "/v1/auth/recovery/verify-code", // Verify recovery code and get verification token
    recovery_setup_2fa: "/v1/auth/recovery/setup-2fa", // Generate 2FA setup data during recovery
    recovery_full_reset: "/v1/auth/recovery/reset-account", // Full account reset (deletes all data)
    recovery_cancel_reset: "/v1/auth/recovery/cancel-reset",
  },
  chat: {
    sendMessage: "/v1/chat/message", // Send a message to a chat (or create a new chat if it doesn't exist)
    cancelProcessing: "/v1/chat/cancel", // Cancel processing of a message
    deleteMessage: "/v1/chat/delete_message", // Delete a message from a chat
    deleteChat: "/v1/chat/delete", // Delete a chat
  },
  settings: {
    serverStatus: "/v1/settings/server-status", // Get server status (payment enabled, server edition, etc.)
    reminders: "/v1/settings/reminders", // Get active (pending) reminders for app settings
    user: {
      consent_privacy_apps: "/v1/settings/user/consent/privacy-apps", // Record consent for privacy/apps settings
      consent_mates: "/v1/settings/user/consent/mates", // Record consent for mates settings
      language: "/v1/settings/user/language", // Update user language
      darkmode: "/v1/settings/user/darkmode", // Update user dark mode preference
      ui_font: "/v1/settings/user/ui-font", // Update user interface font preference
      // Furry Mode interface preferences are disabled until any furry art is made by human artists.
      timezone: "/v1/settings/user/timezone", // Update user timezone (auto-detected or manual)
      username: "/v1/settings/user/username", // Update username (validated + encrypted server-side)
      requestEmailChangeCode: "/v1/settings/user/email/request-change-code", // Send code to a new login email
      verifyEmailChangeCode: "/v1/settings/user/email/verify-change-code", // Verify new login email code
      reauthEmailChange: "/v1/settings/user/email/reauth", // Verify recent auth server-side for email changes
      confirmEmailChange: "/v1/settings/user/email/confirm-change", // Commit verified login email change
      disable2FA: "/v1/settings/user/disable-2fa", // Disable OTP 2FA after re-auth and user confirmation
    },
    autoTopUp: {
      lowBalance: "/v1/settings/auto-topup/low-balance", // Update low balance auto top-up settings (requires 2FA)
    },
    autoDeleteChats: "/v1/settings/auto-delete-chats", // Persist chat auto-deletion period
    chatStats: "/v1/settings/chats", // GET: total chat count for Settings > Account > Chats
    previewOldChats: "/v1/settings/chats/preview", // GET: count of chats older than N days (preview before delete)
    deleteOldChats: "/v1/settings/chats/delete-old", // POST: permanently delete chats older than N days
    aiModelDefaults: "/v1/settings/ai-model-defaults", // Persist default AI model preferences and interaction toggles
    topicPreferences: "/v1/settings/topic-preferences", // Persist client-encrypted topic preferences blob
    software_update: {
      check: "/v1/settings/software_update/check", // Check for software updates
      install: "/v1/settings/software_update/install", // Install software update
      install_status: "/v1/settings/software_update/install_status", // Get status of software update installation
      versions: "/v1/settings/software_update/versions", // Get version info for all services
      config: "/v1/settings/software_update/config", // Get/update auto-update configuration
    },
    deleteAccountPreview: "/v1/settings/delete-account-preview", // Get preview of account deletion consequences
    deleteAccount: "/v1/settings/delete-account", // Delete user account
    requestActionVerification: "/v1/settings/request-action-verification", // Send email OTP for sensitive actions
    verifyActionCode: "/v1/settings/verify-action-code", // Verify email OTP for sensitive actions
    exportAccountManifest: "/v1/settings/export-account-manifest", // Get export manifest (list of all data IDs)
    exportAccountData: "/v1/settings/export-account-data", // Get export data (usage, invoices, profile)
    updatePassword: "/v1/settings/update-password", // Add or change user password
    issueLogs: "/v1/settings/issue-logs", // Push console logs to OpenObserve when any auth user submits an issue report
    importChat: "/v1/settings/import-chat", // Legacy plaintext import endpoint; server keeps it disabled/fail-closed
    debugSession: "/v1/settings/debug-session", // Create/get/delete user debug log sharing session
    debugLogs: "/v1/settings/debug-logs", // Push console logs during active debug session (tagged with debugging_id)
    clientLogsEphemeral: "/v1/client-logs", // Ephemeral anonymized console log forwarding for all authenticated users (48h retention)
  },
  accountImports: {
    preview: "/v1/account-imports/preview", // Account Import V1 preview/limits/cost estimate
    confirm: (importId: string) =>
      `/v1/account-imports/${encodeURIComponent(importId)}/confirm`, // Explicitly confirm selected fingerprints
    scan: (importId: string) =>
      `/v1/account-imports/${encodeURIComponent(importId)}/scan`, // Transient plaintext safety scan
    status: (importId: string) =>
      `/v1/account-imports/${encodeURIComponent(importId)}/status`, // Metadata-only resumable cursors
    compress: (importId: string) =>
      `/v1/account-imports/${encodeURIComponent(importId)}/compress`, // Transient sanitized compression
    persistEncrypted: (importId: string) =>
      `/v1/account-imports/${encodeURIComponent(importId)}/persist-encrypted`, // Persist client-encrypted imported records
    complete: (importId: string) =>
      `/v1/account-imports/${encodeURIComponent(importId)}/complete`, // Finalize import audit/billing state
  },
  referrals: {
    status: "/v1/referrals/status", // Current user's referral code and campaign availability
    capture: "/v1/referrals/capture", // Persist a captured URL fragment referral code for this user
  },
  payments: {
    config: "/v1/payments/config", // Get public config for payment provider
    createOrder: "/v1/payments/create-order", // Create a payment order
    createSupportOrder: "/v1/payments/create-support-order", // Create a supporter contribution order
    orderStatus: "/v1/payments/order-status", // Get the status of a specific order (POST request)
    savePaymentMethod: "/v1/payments/save-payment-method", // Save payment method from successful payment
    hasPaymentMethod: "/v1/payments/has-payment-method", // Check if user has a saved payment method
    listPaymentMethods: "/v1/payments/payment-methods", // List all saved payment methods for user
    processPaymentWithSavedMethod:
      "/v1/payments/process-payment-with-saved-method", // Process payment with saved payment method
    createSubscription: "/v1/payments/create-subscription", // Create monthly auto top-up subscription
    getSubscription: "/v1/payments/subscription", // Get user's subscription details
    cancelSubscription: "/v1/payments/cancel-subscription", // Cancel monthly subscription
    updateBillingDayPreference: "/v1/payments/update-billing-day-preference", // Update billing day preference
    redeemGiftCard: "/v1/payments/redeem-gift-card", // Redeem a gift card code
    buyGiftCard: "/v1/payments/buy-gift-card", // Purchase a gift card for someone else
    getRedeemedGiftCards: "/v1/payments/redeemed-gift-cards", // Get user's redeemed gift cards
    getPurchasedGiftCards: "/v1/payments/purchased-gift-cards", // Get user's purchased gift cards
    getInvoices: "/v1/payments/invoices", // Get user's invoices
    downloadInvoice: "/v1/payments/invoices/{id}/download", // Download specific invoice PDF
    downloadCreditNote: "/v1/payments/invoices/{id}/credit-note/download", // Download credit note PDF for refunded invoice
    requestRefund: "/v1/payments/refund", // Request refund for unused credits
    // SEPA bank transfer endpoints
    createBankTransferOrder: "/v1/payments/create-bank-transfer-order", // Create a pending bank transfer order
    createSupportBankTransferOrder: "/v1/payments/create-support-bank-transfer-order", // Create a support contribution bank transfer
    bankTransferStatus: "/v1/payments/bank-transfer-status", // Get status of a bank transfer order (append /{order_id})
    bankTransferPending: "/v1/payments/bank-transfer-pending", // Get all pending bank transfers for current user
    // Webhook endpoint is only called by payment providers, not the frontend
  },
  apps: {
    metadata: "/v1/apps/metadata", // Get metadata for all discovered apps
    mostUsed: "/v1/apps/most-used", // Get most used apps in last 30 days (public endpoint)
  },
  features: {
    availability: "/v1/features/availability", // Sparse disabled feature IDs for apps, skills, embeds, and platform sections
  },
  admin: {
    generateGiftCards: "/v1/admin/generate-gift-cards", // Admin-only: generate gift card codes
    listGiftCards: "/v1/admin/gift-cards", // Admin-only: list all active (unredeemed) gift cards
    clientLogs: "/v1/admin/client-logs", // Admin-only: live-stream browser console logs to OpenObserve (active for admin users)
  },
  e2e: {
    clientLogs: "/e2e/client-logs", // E2E test-only: forward browser console logs during Playwright runs (scoped HMAC auth, no session required)
  },
  server: {
    info: "/v1/server", // Get server information (domain and self_hosted flag based on request validation)
  },
  usage: {
    getUsage: "/v1/settings/usage", // Get user usage data (legacy)
    getSummaries: "/v1/settings/usage/summaries", // Get usage summaries (fast)
    getDetails: "/v1/settings/usage/details", // Get usage details (lazy loading)
    getDailyOverview: "/v1/settings/usage/daily-overview", // Get daily usage overview (all types combined, grouped by day)
    getChatEntries: "/v1/settings/usage/chat-entries", // Get all usage entries for a specific chat (no month filter)
    chatTotal: "/v1/settings/usage/chat-total", // Get total credits for a specific chat
    messageCost: "/v1/settings/usage/message-cost", // Get credits for a specific message
    export: "/v1/settings/usage/export", // Export usage data as CSV
  },
  creators: {
    tip: "/v1/creators/tip", // Tip a creator with credits
  },
  newsletter: {
    subscribe: "/v1/newsletter/subscribe", // Subscribe to newsletter (sends confirmation email)
    confirm: "/v1/newsletter/confirm", // Confirm newsletter subscription (via token)
    unsubscribe: "/v1/newsletter/unsubscribe", // Unsubscribe from newsletter (via persistent token stored in Directus)
    categories: "/v1/newsletter/categories", // GET+PATCH per-category opt-in preferences for the authenticated user
  },
  emailBlock: {
    blockEmail: "/v1/block-email", // Block email address from all emails (signup, newsletter, etc.)
  },
  push: {
    vapidPublicKey: "/v1/push/vapid-public-key", // GET: fetch VAPID public key for Web Push subscription
    subscribe: "/v1/push/subscribe", // POST: register a browser PushSubscription
    unsubscribe: "/v1/push/subscribe", // DELETE: remove a browser PushSubscription
    preferences: "/v1/push/preferences", // PATCH: save the chat-title switch (first-party only)
  },
} as const;

// Helper to get full API endpoint URL
export function getApiEndpoint(path: string = ""): string {
  // Get the base API URL using the helper function
  const apiBase = getApiUrl();
  return `${apiBase}${path}`;
}

// Preview server URLs from environment
// VITE_PREVIEW_URL: Single URL for self-hosted deployments (takes precedence)
// VITE_PREVIEW_URL_DEV/PROD: Environment-specific preview server URLs for cloud deployments
// The preview server proxies external images for privacy, resizing, and caching.
export const previewUrls = {
  development:
    import.meta.env.VITE_PREVIEW_URL_DEV || "https://preview.openmates.org",
  production:
    import.meta.env.VITE_PREVIEW_URL_PROD || "https://preview.openmates.org",
} as const;

// Helper to get the preview server base URL
export function getPreviewUrl(): string {
  // VITE_PREVIEW_URL takes precedence — used for self-hosted deployments
  if (import.meta.env.VITE_PREVIEW_URL) {
    return import.meta.env.VITE_PREVIEW_URL;
  }

  switch (import.meta.env.VITE_ENV) {
    case "production":
      return previewUrls.production;
    case "preview":
      return previewUrls.development;
    default:
      return previewUrls.development;
  }
}

/** Fetch an archive-aware API response without changing external downloads. */
export function storageArchiveFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const apiUrl = new URL(getApiUrl());
  const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, apiUrl);
  if (requestUrl.origin !== apiUrl.origin) return globalThis.fetch(input, init);
  const requestHeaders = typeof input === "object" && "headers" in input ? input.headers : undefined;
  const headers = new Headers(init?.headers ?? requestHeaders);
  headers.set("X-OpenMates-Client-Capabilities", "agentic-storage-v2");
  return globalThis.fetch(input, { ...init, headers });
}
