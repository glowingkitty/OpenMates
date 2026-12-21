<!--
    The signed-out Apple web shell's server footer.
    Specification: specifications/features/apple-web-interface/specification.yml
    Assertions: apple-web-interface.server.signed-out-choice
-->
<script lang="ts">
    import { text } from '@repo/ui';
    import SettingsButton from '../settings/elements/SettingsButton.svelte';
    import SettingsButtonGroup from '../settings/elements/SettingsButtonGroup.svelte';
    import SettingsInput from '../settings/elements/SettingsInput.svelte';
    import type { AppleServerChoice, AppleServerSelectionError } from '../../services/nativeAppShell';

    let { domain, activeChoice, dismissAuthentication, onSelect }: {
        domain: string;
        activeChoice: AppleServerChoice;
        dismissAuthentication: () => void;
        onSelect: (selection: AppleServerChoice, customURL: string) => Promise<AppleServerSelectionError | null>;
    } = $props();

    const servers = [
        { value: 'production', label: 'login.server_production', domain: 'openmates.org' },
        { value: 'development', label: 'login.server_development', domain: 'app.dev.openmates.org' },
        { value: 'custom', label: 'login.server_custom' }
    ] as const;

    let dialog = $state<HTMLDialogElement>();
    let choice = $state<AppleServerChoice>('production');
    let customURL = $state('');
    let error = $state<AppleServerSelectionError | null>(null);
    let connecting = $state(false);
    const errorKeys = {
        invalid_url: 'login.server_invalid_url',
        unreachable: 'login.server_unreachable',
        not_openmates: 'login.server_not_openmates',
        unavailable: 'login.server_switch_unavailable'
    } as const;

    function openPicker() {
        dismissAuthentication();
        choice = activeChoice;
        customURL = activeChoice === 'custom' ? `https://${domain}` : '';
        error = null;
        dialog?.showModal();
    }

    async function connect() {
        if (connecting) return;
        error = null;
        connecting = true;
        try {
            error = await onSelect(choice, customURL);
            if (!error) dialog?.close();
        } catch {
            error = 'unavailable';
        } finally {
            connecting = false;
        }
    }
</script>

<footer class="server-footer">
    <button type="button" class="server-link" aria-haspopup="dialog" onclick={openPicker}
        data-testid="iphone-server-picker-link">
        {activeChoice === 'production' ? $text('login.server_connect_self_hosted') : $text('login.server_change', { values: { domain } })}
    </button>
</footer>

<dialog bind:this={dialog} aria-labelledby="iphone-server-picker-title" data-testid="iphone-server-picker-dialog"
    oncancel={(event) => { if (connecting) event.preventDefault(); }}>
    <h2 id="iphone-server-picker-title">{$text('login.server_choose')}</h2>
    <form onsubmit={(event) => { event.preventDefault(); void connect(); }} data-testid="iphone-server-picker-form">
        <fieldset aria-label={$text('login.server_choose')} disabled={connecting}>
            {#each servers as option (option.value)}
                <label class="server-option">
                    <input type="radio" name="server" value={option.value} bind:group={choice}
                        data-testid={`iphone-server-option-${option.value}`} />
                    <span>
                        {$text(option.label)}
                        {#if 'domain' in option}<small>{option.domain}</small>{/if}
                    </span>
                </label>
            {/each}
        </fieldset>

        {#if choice === 'custom'}
            <SettingsInput bind:value={customURL} ariaLabel={$text('login.server_url')}
                placeholder="https://mates.example.org" inputmode="url" spellcheck={false}
                disabled={connecting} hasError={Boolean(error)}
                onInput={() => { error = null; }}
                onKeydown={(event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        void connect();
                    }
                }}
            />
        {/if}
        {#if error}<p class="server-error" role="alert">{$text(errorKeys[error])}</p>{/if}

        <SettingsButtonGroup>
            <SettingsButton variant="secondary" size="sm" disabled={connecting} onClick={() => dialog?.close()}>
                {$text('common.cancel')}
            </SettingsButton>
            <SettingsButton size="sm" loading={connecting} onClick={() => { void connect(); }}>
                {$text('login.server_connect')}
            </SettingsButton>
        </SettingsButtonGroup>
    </form>
</dialog>

<style>
    .server-footer { text-align: center; }

    .server-link {
        appearance: none;
        border: 0;
        background: none;
        box-shadow: none;
        filter: none;
        scale: 1;
        margin: 0;
        padding: var(--spacing-2) var(--spacing-4);
        height: auto;
        min-width: 0;
        min-height: 2.75rem;
        color: var(--color-font-tertiary);
        font: inherit;
        font-size: var(--processing-details-font-size);
        font-weight: 400;
        text-decoration: underline;
        text-underline-offset: 0.18em;
        overflow-wrap: anywhere;
    }

    .server-link:hover,
    .server-link:focus-visible {
        color: var(--color-font-primary);
    }

    dialog {
        box-sizing: border-box;
        inset: auto 0 0;
        margin: 0 auto max(var(--spacing-4), env(safe-area-inset-bottom));
        width: min(24rem, calc(100% - 2 * var(--spacing-4)));
        max-height: calc(100dvh - 2 * var(--spacing-4));
        overflow-y: auto;
        padding: var(--spacing-8);
        border: 1px solid var(--color-grey-25);
        border-radius: var(--radius-7);
        background: var(--color-grey-0);
        color: var(--color-font-primary);
        box-shadow: var(--shadow-md);
    }

    dialog::backdrop {
        background: var(--color-overlay, rgb(0 0 0 / 40%));
    }

    dialog h2 {
        margin: 0 0 var(--spacing-4);
        font-size: var(--font-size-h4);
    }

    form {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--spacing-4);
    }

    fieldset {
        display: grid;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
    }

    .server-option {
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: var(--spacing-4);
        min-height: 2.75rem;
        padding: var(--spacing-3) var(--spacing-4);
        cursor: pointer;
    }

    .server-option input {
        width: 1rem;
        height: 1rem;
        margin: 0;
        flex: 0 0 auto;
        accent-color: var(--color-primary-start);
    }

    .server-option small {
        display: block;
        color: var(--color-font-tertiary);
        overflow-wrap: anywhere;
    }

    .server-error {
        margin: 0 var(--spacing-4);
        font-size: var(--processing-details-font-size);
        color: var(--color-error);
    }
</style>
