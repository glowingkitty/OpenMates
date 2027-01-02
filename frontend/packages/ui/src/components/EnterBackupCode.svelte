<script lang="ts">
    import { clearLocalStorageForSignIn } from '../services/pendingChatDeletions';
    /**
     * EnterBackupCode.svelte - Component for backup code authentication
     * Handles backup code input and submission to /login endpoint
     */
    import { createEventDispatcher } from 'svelte';
    import { fade } from 'svelte/transition';
    import { text } from '@repo/ui';
    import InputWarning from './common/InputWarning.svelte';
    import * as cryptoService from '../services/cryptoService';
    import { loginWithPasswordVersions, requirePasswordCredentialVersion, derivePasswordV2, migrateUnlockedLegacyPassword } from '../services/passwordV2';
    import { updateProfile } from '../stores/userProfile';
    import { getSessionId } from '../utils/sessionId';

    const dispatch = createEventDispatcher();

    // Props using Svelte 5 runes
    let { 
        email = '',
        password = '',
        stayLoggedIn = false,
        isLoading = $bindable(false),
        errorMessage = null
    }: {
        email?: string;
        password?: string;
        stayLoggedIn?: boolean;
        isLoading?: boolean;
        errorMessage?: string | null;
    } = $props();

    type BackupCodeLoginUser = {
        id?: string;
        encrypted_key?: string;
        salt?: string;
        key_iv?: string;
        credential_version?: number;
        username?: string;
        profile_image_url?: string | null;
        credits?: number;
        is_admin?: boolean;
        last_opened?: string;
        tfa_app_name?: string | null;
        tfa_enabled?: boolean;
        consent_privacy_and_apps_default_settings?: boolean;
        consent_mates_default_settings?: boolean;
        language?: string;
        darkmode?: boolean;
    };

    type BackupCodeLoginResponse = {
        user?: BackupCodeLoginUser;
        ws_token?: string;
    };

    // Form data
    let backupCode = $state('');
    let backupCodeInput: HTMLInputElement = $state();

    // Validation using Svelte 5 runes
    let isBackupCodeValid = $derived(backupCode.length === 14 && backupCode.includes('-')); // Format: XXXX-XXXX-XXXX

    // Dispatch activity when backup code changes using Svelte 5 runes
    $effect(() => {
        if (backupCode) {
            dispatch('userActivity');
        }
    });

    // Handle backup code input formatting
    function handleBackupCodeInput(event: Event) {
        const input = event.target as HTMLInputElement;
        let value = input.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase(); // Remove non-alphanumeric and convert to uppercase
        
        // Add dashes at positions 4 and 9
        if (value.length > 4) {
            value = value.slice(0, 4) + '-' + value.slice(4);
        }
        if (value.length > 9) {
            value = value.slice(0, 9) + '-' + value.slice(9);
        }
        
        // Limit to 14 characters (XXXX-XXXX-XXXX)
        value = value.slice(0, 14);
        
        backupCode = value;
        input.value = value;
        
        // Dispatch activity events whenever input changes
        dispatch('tfaActivity');
        dispatch('userActivity');
    }

    // Handle form submission
    async function handleSubmit(event) {
        // Prevent default form submission behavior
        event.preventDefault();
        if (!isBackupCodeValid || isLoading) return;

        isLoading = true;
        errorMessage = null;

        try {
            // Generate hashed email and lookup hash
            const hashed_email = await cryptoService.hashEmail(email);
            
            const userEmailSalt = cryptoService.getEmailSalt();
            if (!userEmailSalt) throw new Error('Authentication data not found');
            const emailEncryptionKey = cryptoService.getEmailEncryptionKeyForApi();
            const { response, data } = await loginWithPasswordVersions({
                password, hashedEmail: hashed_email, userEmailSalt,
                sessionId: getSessionId(),
                fields: {
                    tfa_code: backupCode,
                    code_type: 'backup',
                    email_encryption_key: emailEncryptionKey,
                    stay_logged_in: stayLoggedIn,
                },
            });

            if (response.ok && data.success) {
                // Login successful with backup code
                await handleSuccessfulLogin(data);
            } else {
                if (data.message === 'login.code_wrong') {
                    errorMessage = $text('login.code_wrong');
                } else {
                    errorMessage = data.message || $text('login.code_wrong');
                }
            }
        } catch (error) {
            console.error('Backup code login error:', error);
            errorMessage = 'An error occurred during backup code verification';
        } finally {
            isLoading = false;
        }
    }

    // Handle successful login
    async function handleSuccessfulLogin(data: BackupCodeLoginResponse) {
        console.debug('[EnterBackupCode] handleSuccessfulLogin called with data:', {
            hasUser: !!data.user,
            hasEncryptedKey: !!data.user?.encrypted_key,
            hasSalt: !!data.user?.salt,
            hasKeyIv: !!data.user?.key_iv,
            hasWsToken: !!data.ws_token
        });
        
        // CRITICAL: Store WebSocket token FIRST before any auth state changes
        // This must happen before calling setAuthenticatedState to prevent race conditions
        if (data.ws_token) {
            const { setWebSocketToken } = await import('../utils/cookies');
            setWebSocketToken(data.ws_token);
            console.debug('[EnterBackupCode] WebSocket token stored from login response');
        } else {
            console.warn('[EnterBackupCode] No ws_token in login response - WebSocket connection may fail on Safari/iPad');
        }
        
        // CRITICAL: Validate required data for master key decryption
        // If any required field is missing, show error instead of silently failing
        if (!data.user) {
            console.error('[EnterBackupCode] CRITICAL: Login response missing user object!');
            errorMessage = $text('login.login_failed');
            return;
        }
        
        if (!data.user.encrypted_key) {
            console.error('[EnterBackupCode] CRITICAL: Login response missing encrypted_key! User object keys:', Object.keys(data.user));
            errorMessage = $text('login.login_failed');
            return;
        }
        
        if (!data.user.salt) {
            console.error('[EnterBackupCode] CRITICAL: Login response missing salt! User object keys:', Object.keys(data.user));
            errorMessage = $text('login.login_failed');
            return;
        }
        
        let unlockedMasterKey: CryptoKey | null = null;
        let legacyEmailSalt: Uint8Array | null = null;
        // Decrypt and save master key (Web Crypto API)
        try {
            // Decode salt from base64
            console.debug('[EnterBackupCode] Decoding salt from base64...');
            const saltString = atob(data.user.salt);
            const salt = new Uint8Array(saltString.length);
            for (let i = 0; i < saltString.length; i++) {
                salt[i] = saltString.charCodeAt(i);
            }

            // Derive wrapping key from password
            console.debug('[EnterBackupCode] Deriving wrapping key from password...');
            const credentialVersion = requirePasswordCredentialVersion(data.user.credential_version);
            const emailSalt = cryptoService.getEmailSalt();
            if (credentialVersion === 2 && (!emailSalt || cryptoService.uint8ArrayToBase64(emailSalt) !== data.user.salt)) {
                throw new Error('Password wrapper salt does not match this account');
            }
            const wrappingKey = credentialVersion === 2
                ? (await derivePasswordV2(password, salt)).wrapKey
                : await cryptoService.deriveKeyFromPassword(password, salt);

            // Unwrap master key with IV (Web Crypto API)
            const keyIv = data.user.key_iv || ''; // IV for key unwrapping
            console.debug('[EnterBackupCode] Decrypting master key...');
            const masterKey = await cryptoService.decryptKey(data.user.encrypted_key, keyIv, wrappingKey);

            if (!masterKey) {
                console.error('[EnterBackupCode] Master key decryption returned null/undefined');
                errorMessage = 'Failed to decrypt master key. Please try again.';
                return;
            }
            
            if (credentialVersion === 1) {
                unlockedMasterKey = masterKey;
                legacyEmailSalt = cryptoService.getEmailSalt();
            }

            // Save extractable master key to IndexedDB
            // Extractable keys allow wrapping for recovery keys while still using Web Crypto API
            // Pass stayLoggedIn to ensure key is cleared on tab/browser close if user didn't check "Stay logged in"
            // CRITICAL: Wrap in try-catch to handle IndexedDB failures (e.g., blocked by other tabs)
            console.debug('[EnterBackupCode] Saving master key to IndexedDB...');
            try {
                await cryptoService.saveKeyToSession(masterKey, stayLoggedIn);
                console.debug('[EnterBackupCode] Master key unwrapped and saved to IndexedDB (extractable).');
            } catch (saveError) {
                // IndexedDB can fail for various reasons:
                // - Browser in private/incognito mode with IndexedDB disabled
                // - Storage quota exceeded
                // - Database corruption
                // - Firefox-specific bugs with IndexedDB
                console.error('[EnterBackupCode] CRITICAL: Failed to save master key to IndexedDB!', saveError);
                errorMessage = 'Failed to save login data. Please try refreshing the page or using a different browser.';
                return;
            }

            // Save email encrypted with master key for payment processing
            const emailStoredSuccessfully = await cryptoService.saveEmailEncryptedWithMasterKey(email, false);
            if (!emailStoredSuccessfully) {
                console.error('[EnterBackupCode] Failed to encrypt and store email with master key during backup code login');
                // Don't block login for this - it's not critical
            } else {
                console.debug('[EnterBackupCode] Email encrypted and stored with master key for payment processing');
            }
            
            // Update user profile with received data
            if (data.user) {
                const userProfileData = {
                    user_id: data.user.id || null,
                    username: data.user.username || '',
                    profile_image_url: data.user.profile_image_url || null,
                    credits: data.user.credits || 0,
                    is_admin: data.user.is_admin || false,
                    last_opened: data.user.last_opened || '',
                    tfa_app_name: data.user.tfa_app_name || null,
                    tfa_enabled: data.user.tfa_enabled || false,
                    consent_privacy_and_apps_default_settings: data.user.consent_privacy_and_apps_default_settings || false,
                    consent_mates_default_settings: data.user.consent_mates_default_settings || false,
                    language: data.user.language || 'en',
                    darkmode: data.user.darkmode || false
                };
                
                // Update the user profile store
                updateProfile(userProfileData);
                console.debug('[EnterBackupCode] User profile updated with login data:', userProfileData);
            }
            
            // Check if user is in signup flow based on last_opened path
            // Import isSignupPath helper for checking signup paths
            const { isSignupPath, primeSignupLocation } = await import('../stores/signupState');
            await primeSignupLocation(data.user?.last_opened);
            const inSignupFlow = isSignupPath(data.user?.last_opened) || false;
            console.debug('[EnterBackupCode] Login success (backup code), in signup flow:', inSignupFlow);
            
            const passwordForMigration = unlockedMasterKey && legacyEmailSalt ? password : null;
            // Clear sensitive data
            password = '';
            backupCode = '';
            
            // Dispatch success event
            console.debug('[EnterBackupCode] Dispatching loginSuccess event');
            dispatch('loginSuccess', {
                user: data.user,
                inSignupFlow: inSignupFlow,
                backupCodeUsed: true
            });
            if (passwordForMigration && legacyEmailSalt && unlockedMasterKey) {
                void migrateUnlockedLegacyPassword(passwordForMigration, legacyEmailSalt, unlockedMasterKey)
                    .catch((error) => console.warn('[BackupLogin] Safe legacy migration deferred:', error));
            }
        } catch (e) {
            console.error('[EnterBackupCode] Error during key decryption:', e);
            errorMessage = 'Error during key decryption. Please try again.';
        }
    }

    // Handle back to email
    function handleBackToEmail() {
        // Clear all local and session storage to remove email encryption key and salt
        clearLocalStorageForSignIn();
        sessionStorage.clear();
        dispatch('backToEmail');
    }

    // Handle switch back to OTP
    function handleSwitchToOtp() {
        dispatch('switchToOtp', { email, password, stayLoggedIn });
    }

    // Focus input when component mounts
    import { onMount } from 'svelte';
    let isTouchDevice = false;

    onMount(() => {
        isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
        if (backupCodeInput && !isTouchDevice) {
            backupCodeInput.focus();
        }
    });
</script>

<div class="backup-code-login" in:fade={{ duration: 300 }}>
    <div class="backup-code-section">
        <p class="backup-code-text">
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- trusted internal translation copy uses inline markup -->
            {@html $text('login.enter_backup_code_description')}
        </p>

        <form onsubmit={handleSubmit}>
            <div class="input-group">
                <div class="input-wrapper">
                    <span class="clickable-icon icon_2fa"></span>
                    <input
                        bind:this={backupCodeInput}
                        type="text"
                        bind:value={backupCode}
                        oninput={handleBackupCodeInput}
                        placeholder="XXXX-XXXX-XXXX"
                        maxlength="14"
                        autocomplete="one-time-code"
                        data-testid="login-backup-code-input"
                        class:error={!!errorMessage}
                        style="font-family: monospace; letter-spacing: 0.1em;"
                    />
                    {#if errorMessage}
                        <InputWarning 
                            message={errorMessage} 
                        />
                    {/if}
                </div>
            </div>

            <button 
                type="submit" 
                class="login-button" 
                data-testid="login-backup-code-submit-button"
                disabled={isLoading || !isBackupCodeValid} 
            >
                {#if isLoading}
                    <span class="loading-spinner"></span>
                {:else}
                    {$text('login.login_button')}
                {/if}
            </button>
        </form>

        <div class="backup-code-options">
            <button class="text-button" onclick={handleSwitchToOtp}>
                {$text('login.use_authenticator_app')}
            </button>
        </div>
    </div>

    <!-- Back to email button -->
    <div class="back-to-email">
        <button class="text-button" onclick={handleBackToEmail}>
            {$text('login.login_with_another_account')}
        </button>
    </div>
</div>

<style>
    .backup-code-login {
        display: flex;
        flex-direction: column;
        width: 100%;
    }

    .backup-code-section {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
    }

    .backup-code-text {
        margin: 0 0 20px 0;
        color: var(--color-grey-60);
        line-height: 1.5;
    }

    .backup-code-options {
        margin-top: var(--spacing-10);
    }

    .back-to-email {
        margin-top: var(--spacing-10);
        text-align: center;
    }

    .loading-spinner {
        border: 3px solid rgba(255, 255, 255, 0.3);
        border-radius: 50%;
        border-top: 3px solid white;
        width: 18px;
        height: 18px;
        animation: spin 1s linear infinite;
    }

    @keyframes spin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
    }
</style>
