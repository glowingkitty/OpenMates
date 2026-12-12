/**
 * Settings route definitions — maps settings path strings to their corresponding
 * Svelte components. Extracted from Settings.svelte to reduce file size and improve
 * maintainability.
 *
 * These are the "base" (static) routes. Dynamic routes for app details and
 * entry detail pages are built at runtime in Settings.svelte via buildSettingsViews().
 */

import type { Component } from "svelte";

// ---------------------------------------------------------------------------
// Component imports — grouped by settings section
// ---------------------------------------------------------------------------

// Interface
import SettingsInterface from "./SettingsInterface.svelte";
import SettingsLanguage from "./interface/SettingsLanguage.svelte";
import SettingsDarkMode from "./interface/SettingsDarkMode.svelte";
import SettingsFont from "./interface/SettingsFont.svelte";

// AI (replaces the old Chat settings entry — model selection, pricing, memories)
import SettingsAI from "./SettingsAI.svelte";

// Notifications (top-level hub + sub-pages)
import SettingsNotifications from "./SettingsNotifications.svelte";
import SettingsNotificationsChatNotifications from "./notifications/SettingsChatNotifications.svelte";
import SettingsBackupReminders from "./notifications/SettingsBackupReminders.svelte";

// Privacy
import SettingsPrivacy from "./SettingsPrivacy.svelte";
import SettingsHidePersonalData from "./privacy/SettingsHidePersonalData.svelte";
import SettingsConnectedAccounts from "./account/SettingsConnectedAccounts.svelte";
import SettingsAddName from "./privacy/SettingsAddName.svelte";
import SettingsAddAddress from "./privacy/SettingsAddAddress.svelte";
import SettingsAddBirthday from "./privacy/SettingsAddBirthday.svelte";
import SettingsAddCustomEntry from "./privacy/SettingsAddCustomEntry.svelte";
import EditPersonalDataEntryWrapper from "./privacy/EditPersonalDataEntryWrapper.svelte";
import SettingsAutoDeletion from "./privacy/SettingsAutoDeletion.svelte";
import SettingsShareDebugLogs from "./SettingsShareDebugLogs.svelte";

// Account & Security
import SettingsAccount from "./SettingsAccount.svelte";
import SettingsTimezone from "./account/SettingsTimezone.svelte";
import SettingsInterests from "./account/SettingsInterests.svelte";
import SettingsUsername from "./account/SettingsUsername.svelte";
import SettingsEmail from "./account/SettingsEmail.svelte";
import SettingsDeleteAccount from "./account/SettingsDeleteAccount.svelte";
import SettingsAccountChats from "./account/SettingsAccountChats.svelte";
import SettingsExportAccount from "./account/SettingsExportAccount.svelte";
import SettingsImportAccount from "./account/SettingsImportAccount.svelte";
import SettingsStorage from "./account/SettingsStorage.svelte";
import SettingsStorageFiles from "./account/SettingsStorageFiles.svelte";
import SettingsProfilePicture from "./account/SettingsProfilePicture.svelte";
import SettingsSecurity from "./SettingsSecurity.svelte";
import SettingsPasskeys from "./SettingsPasskeys.svelte";
import SettingsPassword from "./security/SettingsPassword.svelte";
import SettingsTwoFactorAuth from "./security/SettingsTwoFactorAuth.svelte";
import SettingsRecoveryKey from "./security/SettingsRecoveryKey.svelte";
import SettingsSessions from "./security/SettingsSessions.svelte";
import SettingsSessionsPairInitiate from "./security/SettingsSessionsPairInitiate.svelte";
import SettingsSessionsConfirmPair from "./security/SettingsSessionsConfirmPair.svelte";

// Pricing (unauthenticated users only)
import SettingsPricing from "./SettingsPricing.svelte";

// Billing
import SettingsBilling from "./SettingsBilling.svelte";
import SettingsBillingAddress from "./billing/SettingsBillingAddress.svelte";
import SettingsBuyCredits from "./billing/SettingsBuyCredits.svelte";
import SettingsBuyCreditsPayment from "./billing/SettingsBuyCreditsPayment.svelte";
import SettingsBuyCreditsConfirmation from "./billing/SettingsBuyCreditsConfirmation.svelte";
import SettingsRedeemGiftCard from "./billing/SettingsRedeemGiftCard.svelte";
import SettingsAutoTopUp from "./billing/SettingsAutoTopUp.svelte";
import SettingsLowBalanceAutotopup from "./billing/autotopup/SettingsLowBalanceAutotopup.svelte";
import SettingsMonthlyAutotopup from "./billing/autotopup/SettingsMonthlyAutotopup.svelte";
import SettingsInvoices from "./billing/SettingsInvoices.svelte";
import SettingsReferralCode from "./billing/SettingsReferralCode.svelte";

// Gift Cards
import SettingsGiftCards from "./giftcards/SettingsGiftCards.svelte";
import SettingsGiftCardsRedeem from "./giftcards/SettingsGiftCardsRedeem.svelte";
import SettingsGiftCardsRedeemed from "./giftcards/SettingsGiftCardsRedeemed.svelte";
import SettingsGiftCardsBuy from "./giftcards/SettingsGiftCardsBuy.svelte";
import SettingsGiftCardsBuyPayment from "./giftcards/SettingsGiftCardsBuyPayment.svelte";
import SettingsGiftCardsPurchaseConfirmation from "./giftcards/SettingsGiftCardsPurchaseConfirmation.svelte";

// Apps
import SettingsAllApps from "./SettingsAllApps.svelte";
import SettingsAppStore from "./SettingsAppStore.svelte";
import AppDetailsWrapper from "./AppDetailsWrapper.svelte";
import SettingsMemoriesHub from "./SettingsMemoriesHub.svelte";

// Projects
import SettingsProjects from "./SettingsProjects.svelte";

// Teams
import SettingsTeams from "./SettingsTeams.svelte";

// Shared / Social
import SettingsShared from "./SettingsShared.svelte";
import SettingsShare from "./share/SettingsShare.svelte";
import SettingsTip from "./tip/SettingsTip.svelte";

// Fork Conversation
import SettingsFork from "./fork/SettingsFork.svelte";

// Support & Community
import SettingsSupport from "./SettingsSupport.svelte";
import SettingsSupportOneTime from "./support/SettingsSupportOneTime.svelte";
import SettingsSupportMonthly from "./support/SettingsSupportMonthly.svelte";
import SettingsNewsletter from "./SettingsNewsletter.svelte";
import SettingsReportIssue from "./SettingsReportIssue.svelte";
import SettingsReportIssueConfirmation from "./SettingsReportIssueConfirmation.svelte";

// Developers
import SettingsDevelopers from "./SettingsDevelopers.svelte";
import SettingsApiKeys from "./developers/SettingsApiKeys.svelte";
import SettingsDevices from "./developers/SettingsDevices.svelte";
import SettingsWebhooks from "./developers/SettingsWebhooks.svelte";

// Server (admin only)
import SettingsServer from "./SettingsServer.svelte";
import SettingsSoftwareUpdate from "./server/SettingsSoftwareUpdate.svelte";
import SettingsStats from "./server/SettingsStats.svelte";
import SettingsGiftCardGenerator from "./server/SettingsGiftCardGenerator.svelte";
import SettingsFreeTestingCreditsBudget from "./server/SettingsFreeTestingCreditsBudget.svelte";
import SettingsAnonymousFreeUsageBudget from "./server/SettingsAnonymousFreeUsageBudget.svelte";
import SettingsTests from "./server/SettingsTests.svelte";
import SettingsOpenMatesKey from "./server/SettingsOpenMatesKey.svelte";
import SettingsLogs from "./SettingsLogs.svelte";
import SettingsSafetyReviews from "./server/SettingsSafetyReviews.svelte";

// Mates
import SettingsMates from "./SettingsMates.svelte";

// Incognito
import SettingsIncognitoInfo from "./incognito/SettingsIncognitoInfo.svelte";

// Learning Mode
import SettingsLearningModeSetup from "./learning-mode/SettingsLearningModeSetup.svelte";

// ---------------------------------------------------------------------------
// Base settings views map — static routes known at build time
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const baseSettingsViews: Record<string, Component<any>> = {
  // ── Menu order: top-level keys determine sidebar display order ──
  // Pricing — visible only to non-authenticated users (see Settings.svelte auth filter)
  pricing: SettingsPricing,
  // AI (model selection, pricing, providers, memories)
  ai: SettingsAI,
  // Apps — canonical settings catalogue and nested app configuration.
  apps: SettingsAppStore,
  "apps/all": SettingsAllApps,
  // Memories hub — lists all user-created memories across apps
  settings_memories: SettingsMemoriesHub,
  // Privacy settings — anonymization, device permissions, auto deletion
  privacy: SettingsPrivacy,
  "account/connected-accounts": SettingsConnectedAccounts,
  // Alias: old links and OAuth return paths still open the central page.
  "privacy/connected-accounts": SettingsConnectedAccounts,
  "privacy/hide-personal-data": SettingsHidePersonalData,
  "privacy/hide-personal-data/add-name": SettingsAddName,
  "privacy/hide-personal-data/add-address": SettingsAddAddress,
  "privacy/hide-personal-data/add-birthday": SettingsAddBirthday,
  "privacy/hide-personal-data/add-custom": SettingsAddCustomEntry,
  "privacy/auto-deletion/chats": SettingsAutoDeletion,
  "privacy/auto-deletion/files": SettingsAutoDeletion,
  "privacy/share-debug-logs": SettingsShareDebugLogs,
  // Projects — Project-specific remote source permissions and status
  projects: SettingsProjects,
  // Teams — settings-only team management; no top-level Teams workspace route.
  teams: SettingsTeams,
  // Mates
  mates: SettingsMates,
  // Billing & Usage
  billing: SettingsBilling,
  "billing/address": SettingsBillingAddress,
  "billing/buy-credits": SettingsBuyCredits,
  "billing/buy-credits/payment": SettingsBuyCreditsPayment,
  "billing/buy-credits/confirmation": SettingsBuyCreditsConfirmation,
  "billing/redeem-giftcard": SettingsRedeemGiftCard,
  "billing/auto-topup": SettingsAutoTopUp,
  "billing/auto-topup/low-balance": SettingsLowBalanceAutotopup,
  "billing/auto-topup/monthly": SettingsMonthlyAutotopup,
  "billing/invoices": SettingsInvoices,
  "billing/referral-code": SettingsReferralCode,
  "billing/gift-cards": SettingsGiftCards,
  "billing/gift-cards/redeem": SettingsGiftCardsRedeem,
  "billing/gift-cards/redeemed": SettingsGiftCardsRedeemed,
  "billing/gift-cards/buy": SettingsGiftCardsBuy,
  "billing/gift-cards/buy/payment": SettingsGiftCardsBuyPayment,
  "billing/gift-cards/buy/confirmation": SettingsGiftCardsPurchaseConfirmation,
  // Notifications — top-level hub consolidating all notification preferences
  notifications: SettingsNotifications,
  "notifications/chat": SettingsNotificationsChatNotifications,
  "notifications/backup": SettingsBackupReminders,
  // Shared
  shared: SettingsShared,
  "shared/share": SettingsShare,
  "shared/tip": SettingsTip,
  // Fork Conversation — opened from message context menu via settingsDeepLink.set('fork')
  fork: SettingsFork,
  // Interface
  interface: SettingsInterface,
  "interface/language": SettingsLanguage,
  "interface/dark_mode": SettingsDarkMode,
  "interface/font": SettingsFont,
  // Furry Mode customization is disabled until any furry art is made by human artists.
  // Account
  account: SettingsAccount,
  "account/timezone": SettingsTimezone,
  "account/interests": SettingsInterests,
  "account/username": SettingsUsername,
  "account/email": SettingsEmail,
  "account/security": SettingsSecurity,
  "account/security/passkeys": SettingsPasskeys,
  "account/security/password": SettingsPassword,
  "account/security/2fa": SettingsTwoFactorAuth,
  "account/security/recovery-key": SettingsRecoveryKey,
  "account/security/sessions": SettingsSessions,
  "account/security/sessions/pair-initiate": SettingsSessionsPairInitiate,
  "account/security/sessions/confirm-pair": SettingsSessionsConfirmPair,
  "account/export": SettingsExportAccount,
  "account/import": SettingsImportAccount,
  "account/chats": SettingsAccountChats,
  "account/storage": SettingsStorage,
  // Per-category file list sub-pages — all use the same component.
  // The category is derived from the last path segment inside the component.
  "account/storage/images": SettingsStorageFiles,
  "account/storage/videos": SettingsStorageFiles,
  "account/storage/audio": SettingsStorageFiles,
  "account/storage/pdf": SettingsStorageFiles,
  "account/storage/code": SettingsStorageFiles,
  "account/storage/docs": SettingsStorageFiles,
  "account/storage/sheets": SettingsStorageFiles,
  "account/storage/archives": SettingsStorageFiles,
  "account/storage/other": SettingsStorageFiles,
  "account/profile-picture": SettingsProfilePicture,
  "account/delete": SettingsDeleteAccount,
  // Developers
  developers: SettingsDevelopers,
  "developers/api-keys": SettingsApiKeys,
  "developers/api-keys/create": SettingsApiKeys,
  "developers/devices": SettingsDevices,
  "developers/webhooks": SettingsWebhooks,
  // Newsletter
  newsletter: SettingsNewsletter,
  // Support
  support: SettingsSupport,
  "support/one-time": SettingsSupportOneTime,
  "support/monthly": SettingsSupportMonthly,
  // Report Issue
  report_issue: SettingsReportIssue,
  "report_issue/confirmation": SettingsReportIssueConfirmation,
  // Incognito
  "incognito/info": SettingsIncognitoInfo,
  // Learning Mode
  "learning-mode/setup": SettingsLearningModeSetup,
  // Server (admin only)
  server: SettingsServer,
  "server/software-update": SettingsSoftwareUpdate,
  "server/stats": SettingsStats,
  "server/gift-cards": SettingsGiftCardGenerator,
  "server/free-testing-credits": SettingsFreeTestingCreditsBudget,
  "server/anonymous-free-usage": SettingsAnonymousFreeUsageBudget,
  "server/tests": SettingsTests,
  "server/openmates-key": SettingsOpenMatesKey,
  "server/safety-reviews": SettingsSafetyReviews,
  // Admin logs viewer
  logs: SettingsLogs,
};

/**
 * Re-export AppDetailsWrapper for use in the dynamic route builder
 * (apps/{app_id} and nested skill/focus/memory routes).
 */
export { AppDetailsWrapper };

/** Re-export Projects settings for dynamic projects/{projectId} routes. */
export { SettingsProjects };

/** Re-export Teams settings for dynamic teams/{teamId} routes. */
export { SettingsTeams };

/**
 * Re-export MateDetailsWrapper for use in the dynamic route builder
 * (mates/{mate_id} routes).
 */
import MateDetailsWrapper from "./MateDetailsWrapper.svelte";
export { MateDetailsWrapper };

/**
 * Re-export EditPersonalDataEntryWrapper for use in the dynamic route builder
 * (privacy/hide-personal-data/edit-{type}/{entryId} routes).
 */
export { EditPersonalDataEntryWrapper };
