<!--
Hide Personal Data Settings - Sub-page for managing PII detection and custom personal data entries.

Users can:
- Toggle the master PII detection on/off
- Manage contacts (names, addresses, birthdays) in a unified section
  - Clicking a contact entry verifies identity (passkey / 2FA), then opens it in edit mode
  - Identity verification is remembered for 2 minutes so consecutive edits don't re-prompt
- Toggle individual auto-detection categories (email, phone, credit card, etc.)
- Add custom entries for any text they want to hide
  - Clicking a custom entry verifies identity then opens it in edit mode

All user-defined entries (names, addresses, birthdays, custom values) are
client-side encrypted — the server never sees the actual data.

Architecture context: docs/architecture/pii-protection.md, docs/architecture/security.md
Based on Figma design: settings/privacy/hide_personal_data (node 4660:42313)
-->

<script lang="ts">
    import { createEventDispatcher, onMount } from 'svelte';
    import { text } from '@repo/ui';
    import { notificationStore } from '../../../stores/notificationStore';
    import { getApiEndpoint, apiEndpoints } from '../../../config/api';
    import { SettingsItem, SettingsSectionHeading } from '../../settings/elements';
    import SecurityAuth from '../security/SecurityAuth.svelte';
    import { personalDataStore, isPIICategoryOn, type PersonalDataEntry, type NeverFlagWord } from '../../../stores/personalDataStore';
    import { webPIIDetectorState } from '../../enter_message/services/webPIIDetectionService';
    import SettingsInfoBox from './../elements/SettingsInfoBox.svelte';
    import SettingsInput from './../elements/SettingsInput.svelte';
    import { isSensitiveAuthValid, recordSensitiveAuthSuccess } from '../../../stores/sensitiveAuthStore';

    const dispatch = createEventDispatcher();

    // ─── Load from encrypted storage on mount ────────────────────────────────

    onMount(() => {
        personalDataStore.loadFromStorage();
        fetchAuthMethods();
    });

    // ─── Auth Methods (for SecurityAuth component) ───────────────────────────

    let hasPasskey = $state(false);
    let hasPassword = $state(false);
    let has2FA = $state(false);
    let authMethodsLoaded = $state(false);
    let authMethodsError = $state<string | null>(null);

    async function fetchAuthMethods() {
        authMethodsLoaded = false;
        authMethodsError = null;
        try {
            const response = await fetch(getApiEndpoint(apiEndpoints.auth.methods), {
                method: 'GET',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include'
            });
            if (!response.ok) {
                throw new Error('Failed to load authentication methods');
            }
            const data = await response.json();
            hasPasskey = data.has_passkey || false;
            hasPassword = data.has_password || false;
            has2FA = data.has_2fa || false;
            authMethodsLoaded = true;
        } catch (error) {
            console.error('[SettingsHidePersonalData] Failed to fetch auth methods:', error);
            authMethodsError = error instanceof Error ? error.message : 'Failed to load authentication methods';
        }
    }

    // ─── Auth Modal State ────────────────────────────────────────────────────

    /** Whether the SecurityAuth modal is visible */
    let showAuthModal = $state(false);

    /** Entry pending navigation after successful auth */
    let pendingEditEntry = $state<PersonalDataEntry | null>(null);

    function handleAuthSuccess() {
        recordSensitiveAuthSuccess();
        showAuthModal = false;

        if (pendingEditEntry) {
            navigateToEditEntry(pendingEditEntry);
            pendingEditEntry = null;
        }
    }

    function handleAuthFailed(message: string) {
        console.error('[SettingsHidePersonalData] Auth failed:', message);
        showAuthModal = false;
        pendingEditEntry = null;
    }

    function handleAuthCancel() {
        showAuthModal = false;
        pendingEditEntry = null;
    }

    // ─── Store Subscriptions ─────────────────────────────────────────────────

    let piiSettings = $state({ masterEnabled: true, enhancedEnabled: true, neverFlag: [] as NeverFlagWord[], categories: {} as Record<string, boolean> });
    personalDataStore.settings.subscribe((s) => { piiSettings = s; });

    let enhancementReady = $state(false);
    const unsubscribeEnhancementReady = personalDataStore.enhancementReady.subscribe(value => { enhancementReady = value; });
    onMount(() => unsubscribeEnhancementReady);

    /** The on-device check fell back to the quick check (slow device). */
    let slowDevice = $state(false);
    const unsubscribeDetector = webPIIDetectorState.subscribe((state) => {
        slowDevice = state.fallbackReason !== undefined;
    });
    onMount(() => unsubscribeDetector);

    let allEntries: PersonalDataEntry[] = $state([]);
    personalDataStore.subscribe((entries) => { allEntries = entries; });

    // ─── Derived Entry Lists ─────────────────────────────────────────────────
    // All contact-type entries (names, addresses, birthdays) in a unified "Contacts" section
    let contactEntries = $derived(allEntries.filter(e => e.type === 'name' || e.type === 'address' || e.type === 'birthday'));
    let customEntries = $derived(allEntries.filter(e => e.type === 'custom'));

    // ─── Master Toggle ───────────────────────────────────────────────────────

    let masterEnabled = $derived(piiSettings.masterEnabled);

    function handleMasterToggle() {
        personalDataStore.toggleMaster();
    }

    // ─── Category Toggles ────────────────────────────────────────────────────

    function isCategoryOn(category: string): boolean {
        return isPIICategoryOn(piiSettings.categories, category);
    }

    /** A privacy choice that could not be saved stays visible as an error; nothing fails silently. */
    function savePrivacyChoice(saving: Promise<void>): void {
        saving.catch(() => notificationStore.error($text('common.try_again')));
    }

    /** One row can cover several detector keys (e.g. passports, ID cards and driving licences). */
    function handleCategoryToggle(...categories: string[]) {
        savePrivacyChoice(personalDataStore.setCategoriesEnabled(categories, !isCategoryOn(categories[0])));
    }

    let addingWord = $state(false);
    let newWord = $state('');

    function submitNewWord() {
        const word = newWord.trim();
        if (word) savePrivacyChoice(personalDataStore.addNeverFlagWord(word));
        newWord = '';
        addingWord = false;
    }

    // ─── Icon Helpers ─────────────────────────────────────────────────────────

    /** Get the appropriate icon for a contact entry based on its type */
    function getContactEntryIcon(entry: PersonalDataEntry): string {
        switch (entry.type) {
            case 'name': return 'user';
            case 'address': return 'maps';
            case 'birthday': return 'gift';
            default: return 'contact';
        }
    }

    function getEditSegmentForEntry(entry: PersonalDataEntry): string {
        switch (entry.type) {
            case 'name': return 'edit-name';
            case 'address': return 'edit-address';
            case 'birthday': return 'edit-birthday';
            case 'custom': return 'edit-custom';
            default: return 'edit-name';
        }
    }

    // ─── Entry Click → Auth Gate → Edit ─────────────────────────────────────

    /**
     * Clicking a contact or custom entry opens it in edit mode.
     * If the user verified their identity within the last 2 minutes, skip auth.
     * Otherwise, show SecurityAuth — on success, navigate to the edit page.
     */
    function handleEntryClick(entry: PersonalDataEntry) {
        if (isSensitiveAuthValid()) {
            // Grace period still valid — navigate directly without re-auth
            navigateToEditEntry(entry);
        } else {
            if (!authMethodsLoaded) return;
            // Need fresh verification
            pendingEditEntry = entry;
            showAuthModal = true;
        }
    }

    function navigateToEditEntry(entry: PersonalDataEntry) {
        const editSegment = getEditSegmentForEntry(entry);
        dispatch('openSettings', {
            settingsPath: `privacy/hide-personal-data/${editSegment}/${entry.id}`,
            direction: 'forward',
            icon: getContactEntryIcon(entry),
            title: entry.title
        });
    }

    // ─── Navigation ──────────────────────────────────────────────────────────

    function navigateToAddName() {
        dispatch('openSettings', {
            settingsPath: 'privacy/hide-personal-data/add-name',
            direction: 'forward',
            icon: 'user',
            title: $text('settings.privacy.add_name')
        });
    }

    function navigateToAddAddress() {
        dispatch('openSettings', {
            settingsPath: 'privacy/hide-personal-data/add-address',
            direction: 'forward',
            icon: 'maps',
            title: $text('settings.privacy.add_address')
        });
    }

    function navigateToAddBirthday() {
        dispatch('openSettings', {
            settingsPath: 'privacy/hide-personal-data/add-birthday',
            direction: 'forward',
            icon: 'gift',
            title: $text('settings.privacy.add_birthday')
        });
    }

    function navigateToAddCustomEntry() {
        dispatch('openSettings', {
            settingsPath: 'privacy/hide-personal-data/add-custom',
            direction: 'forward',
            icon: 'create',
            title: $text('settings.privacy.add_custom_entry')
        });
    }
</script>

{#if authMethodsError}
    <div data-testid="personal-data-auth-methods-error" role="alert">
        <p>{authMethodsError}</p>
        <button data-testid="personal-data-auth-methods-retry" onclick={fetchAuthMethods}>
            {$text('common.retry')}
        </button>
    </div>
{/if}

<!-- SecurityAuth modal — shown when user clicks a contact/custom entry without recent verification -->
{#if showAuthModal}
    <SecurityAuth
        {hasPasskey}
        {hasPassword}
        {has2FA}
        autoStart={hasPasskey}
        onSuccess={handleAuthSuccess}
        onFailed={handleAuthFailed}
        onCancel={handleAuthCancel}
        title={$text('settings.privacy.auth.title')}
        description={$text('settings.privacy.auth.description')}
    />
{/if}

<!-- Master toggle: Privacy protection on/off -->
<div class="master-toggle-row">
    <SettingsItem
        type="heading"
        icon="subsetting_icon anonym"
        title={$text('settings.privacy.privacy_protection')}
        hasToggle={true}
        checked={masterEnabled}
        disabled={!enhancementReady}
        onClick={handleMasterToggle}
        data-testid="personal-data-master-protection"
    />
</div>

<div data-testid="personal-data-protection-note">
    <SettingsInfoBox type="info" plain={false}>
        <p>{slowDevice ? $text('settings.privacy.privacy_protection_slow_device') : $text('settings.privacy.privacy_protection_info')}</p>
    </SettingsInfoBox>
</div>

<!-- ─── Contacts Section (unified Names, Addresses, Birthdays) ─────────────── -->
<SettingsSectionHeading title={$text('settings.privacy.contacts')} icon="contact" />

{#each contactEntries as entry (entry.id)}
    <SettingsItem
        type="subsubmenu"
        icon={getContactEntryIcon(entry)}
        title={entry.title}
        hasToggle={true}
        checked={entry.enabled}
        onClick={() => handleEntryClick(entry)}
    />
{/each}

<!-- Add name -->
<div class="add-entry-row" role="button" tabindex="0" onclick={navigateToAddName} onkeydown={(e) => e.key === 'Enter' && navigateToAddName()}>
    <SettingsItem
        type="subsubmenu"
        icon="create"
        title={$text('settings.privacy.add_name')}
        onClick={navigateToAddName}
    />
</div>

<!-- Add address -->
<div class="add-entry-row" role="button" tabindex="0" onclick={navigateToAddAddress} onkeydown={(e) => e.key === 'Enter' && navigateToAddAddress()}>
    <SettingsItem
        type="subsubmenu"
        icon="create"
        title={$text('settings.privacy.add_address')}
        onClick={navigateToAddAddress}
    />
</div>

<!-- Add birthday -->
<div class="add-entry-row" role="button" tabindex="0" onclick={navigateToAddBirthday} onkeydown={(e) => e.key === 'Enter' && navigateToAddBirthday()}>
    <SettingsItem
        type="subsubmenu"
        icon="create"
        title={$text('settings.privacy.add_birthday')}
        onClick={navigateToAddBirthday}
    />
</div>

<!-- ─── What counts as personal ───────────────────────────────────────────── -->
<SettingsSectionHeading title={$text('settings.privacy.what_counts_as_personal')} icon="user" />

<SettingsItem
    type="subsubmenu"
    icon="user"
    title={$text('settings.privacy.names')}
    hasToggle={true}
    checked={isCategoryOn('names')}
    onClick={() => handleCategoryToggle('names')}
    data-testid="personal-data-category-names"
/>

<SettingsItem
    type="subsubmenu"
    icon="mail"
    title={$text('settings.privacy.email_addresses')}
    hasToggle={true}
    checked={isCategoryOn('email_addresses')}
    onClick={() => handleCategoryToggle('email_addresses')}
    data-testid="personal-data-category-email_addresses"
/>

<SettingsItem
    type="subsubmenu"
    icon="phone"
    title={$text('settings.privacy.phone_numbers')}
    hasToggle={true}
    checked={isCategoryOn('phone_numbers')}
    onClick={() => handleCategoryToggle('phone_numbers')}
    data-testid="personal-data-category-phone_numbers"
/>

<SettingsItem
    type="subsubmenu"
    icon="maps"
    title={$text('settings.privacy.street_addresses')}
    subtitleBottom={$text('settings.privacy.street_addresses_subtitle')}
    hasToggle={true}
    checked={isCategoryOn('addresses')}
    onClick={() => handleCategoryToggle('addresses')}
    data-testid="personal-data-category-addresses"
/>

<SettingsItem
    type="subsubmenu"
    icon="billing"
    title={$text('settings.privacy.credit_card_numbers')}
    hasToggle={true}
    checked={isCategoryOn('credit_card_numbers')}
    onClick={() => handleCategoryToggle('credit_card_numbers')}
    data-testid="personal-data-category-credit_card_numbers"
/>

<SettingsItem
    type="subsubmenu"
    icon="money"
    title={$text('settings.privacy.iban_bank_account')}
    hasToggle={true}
    checked={isCategoryOn('iban_bank_account')}
    onClick={() => handleCategoryToggle('iban_bank_account')}
    data-testid="personal-data-category-iban_bank_account"
/>

<SettingsItem
    type="subsubmenu"
    icon="billing"
    title={$text('settings.privacy.tax_id_vat')}
    hasToggle={true}
    checked={isCategoryOn('tax_id_vat')}
    onClick={() => handleCategoryToggle('tax_id_vat')}
    data-testid="personal-data-category-tax_id_vat"
/>

<SettingsItem
    type="subsubmenu"
    icon="lock"
    title={$text('settings.privacy.passport_and_id_numbers')}
    hasToggle={true}
    checked={isCategoryOn('passport_numbers')}
    onClick={() => handleCategoryToggle('passport_numbers', 'government_ids', 'drivers_licenses')}
    data-testid="personal-data-category-passport_numbers"
/>

<SettingsItem
    type="subsubmenu"
    icon="maps"
    title={$text('settings.privacy.city_names')}
    subtitleBottom={$text('settings.privacy.city_names_subtitle')}
    hasToggle={true}
    checked={isCategoryOn('cities')}
    onClick={() => handleCategoryToggle('cities')}
    data-testid="personal-data-category-cities"
/>

<SettingsItem
    type="subsubmenu"
    icon="business"
    title={$text('settings.privacy.companies_and_organisations')}
    hasToggle={true}
    checked={isCategoryOn('organisations')}
    onClick={() => handleCategoryToggle('organisations')}
    data-testid="personal-data-category-organisations"
/>

<!-- ─── For Developers Section ────────────────────────────────────────────── -->
<SettingsSectionHeading title={$text('settings.privacy.for_developers')} icon="coding" />

<SettingsItem
    type="subsubmenu"
    icon="secret"
    title={$text('settings.privacy.api_keys_and_secrets')}
    hasToggle={true}
    checked={isCategoryOn('api_keys')}
    onClick={() => handleCategoryToggle('api_keys', 'jwt_tokens', 'private_keys', 'generic_secrets')}
    data-testid="personal-data-category-api_keys"
/>

<SettingsItem
    type="subsubmenu"
    icon="server"
    title={$text('settings.privacy.ip_addresses')}
    hasToggle={true}
    checked={isCategoryOn('ip_addresses')}
    onClick={() => handleCategoryToggle('ip_addresses')}
    data-testid="personal-data-category-ip_addresses"
/>

<!-- ─── Never flagged ─────────────────────────────────────────────────────── -->
<SettingsSectionHeading title={$text('settings.privacy.never_flagged')} icon="anonym" />

{#each piiSettings.neverFlag as entry (entry.word)}
    <SettingsItem
        type="subsubmenu"
        icon="text"
        title={entry.word}
        hasToggle={true}
        checked={entry.enabled}
        onClick={() => savePrivacyChoice(personalDataStore.setNeverFlagWordEnabled(entry.word, !entry.enabled))}
        data-testid="personal-data-never-flag-word"
    />
{/each}

{#if addingWord}
    <div class="never-flag-input" data-testid="personal-data-never-flag-input">
        <SettingsInput
            bind:value={newWord}
            placeholder={$text('settings.privacy.add_word_placeholder')}
            ariaLabel={$text('settings.privacy.add_word')}
            onKeydown={(event) => { if (event.key === 'Enter') submitNewWord(); }}
            onBlur={submitNewWord}
            dataTestid="personal-data-never-flag-field"
        />
    </div>
{:else}
    <div class="add-entry-row">
        <SettingsItem
            type="subsubmenu"
            icon="create"
            title={$text('settings.privacy.add_word')}
            onClick={() => { addingWord = true; }}
            data-testid="personal-data-add-never-flag-word"
        />
    </div>
{/if}

<!-- ─── Custom Section ────────────────────────────────────────────────────── -->
<SettingsSectionHeading title={$text('common.custom')} icon="create" />

{#each customEntries as entry (entry.id)}
    <SettingsItem
        type="subsubmenu"
        icon="create"
        title={entry.title}
        hasToggle={true}
        checked={entry.enabled}
        onClick={() => handleEntryClick(entry)}
    />
{/each}

<div class="add-entry-row" role="button" tabindex="0" onclick={navigateToAddCustomEntry} onkeydown={(e) => e.key === 'Enter' && navigateToAddCustomEntry()}>
    <SettingsItem
        type="subsubmenu"
        icon="create"
        title={$text('settings.privacy.add_custom_entry')}
        onClick={navigateToAddCustomEntry}
    />
</div>

<!-- Encryption note -->
<div class="encryption-note">
    <p>{$text('settings.privacy.encryption_note')}</p>
</div>

<style>
    .master-toggle-row {
        margin-bottom: var(--spacing-2);
    }

    .add-entry-row :global(.menu-title) {
        background: var(--gradient-primary);
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        background-clip: text;
        font-weight: 700;
    }

    .never-flag-input {
        padding: var(--spacing-3) var(--spacing-8);
    }

    .encryption-note {
        padding: var(--spacing-5) var(--spacing-8);
    }

    .encryption-note p {
        font-size: var(--font-size-small);
        font-weight: 500;
        color: var(--color-grey-60);
        line-height: 1.5;
        margin: 0;
    }
</style>
