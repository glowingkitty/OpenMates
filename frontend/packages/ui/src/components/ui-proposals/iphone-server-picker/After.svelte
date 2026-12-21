<script lang="ts">
    import { onMount } from 'svelte';
    import EmailLookup from '@repo/ui/components/EmailLookup.svelte';
    import SettingsButton from '@repo/ui/components/settings/elements/SettingsButton.svelte';
    import SettingsButtonGroup from '@repo/ui/components/settings/elements/SettingsButtonGroup.svelte';
    import SettingsInput from '@repo/ui/components/settings/elements/SettingsInput.svelte';

    type Server = 'production' | 'development' | 'custom';

    interface Props {
        showPicker?: boolean;
        server?: Server;
        customDomain?: string;
        initialChoice?: Server;
    }

    // Preview only. The iPhone shell will own server validation and switching.
    let { showPicker = true, server = 'production', customDomain = '', initialChoice }: Props = $props();

    const servers: { value: Server; label: string; domain?: string }[] = [
        { value: 'production', label: 'Production', domain: 'openmates.org' },
        { value: 'development', label: 'Development', domain: 'app.dev.openmates.org' },
        { value: 'custom', label: 'Custom URL' }
    ];

    let dialog = $state<HTMLDialogElement>();
    let choice = $state<Server>('production');
    let customURL = $state('');
    let error = $state('');
    const activeDomain = $derived(server === 'custom' ? customDomain : 'app.dev.openmates.org');

    function openPicker(selected: Server = server) {
        choice = selected;
        customURL = customDomain ? `https://${customDomain}` : '';
        error = '';
        dialog?.showModal();
    }

    function previewConnect() {
        if (choice === 'custom') {
            const input = customURL.trim();
            if (!input || /^(?!https:\/\/)[a-z]+:\/\//i.test(input)) {
                error = 'Enter an HTTPS server address.';
                return;
            }
            if (input === 'https://example.org') {
                error = 'This address doesn’t appear to run OpenMates.';
                return;
            }
            if (input !== 'https://mates.example.org') {
                error = 'Couldn’t reach this server. Check the address and try again.';
                return;
            }
            customDomain = 'mates.example.org';
        }
        server = choice;
        dialog?.close();
    }

    onMount(() => {
        if (initialChoice) openPicker(initialChoice);
    });
</script>

<section class="sign-in" data-testid="iphone-server-picker-proposal">
    <header>
        <h1><mark>Log in</mark></h1>
        <h2>To chat to your<br /><mark>digital team mates</mark></h2>
    </header>

    <EmailLookup onPairLoginClick={() => {}} />

    {#if showPicker}
        <footer class="server-footer">
            <button type="button" class="server-link" aria-haspopup="dialog" onclick={() => openPicker()}
                data-testid="iphone-server-picker-link">
                {#if server === 'production'}
                    Connect to a self-hosted server
                {:else}
                    Server: {activeDomain} · Change
                {/if}
            </button>
        </footer>

        <dialog bind:this={dialog} aria-labelledby="iphone-server-picker-title" data-testid="iphone-server-picker-dialog">
            <h2 id="iphone-server-picker-title">Choose a server</h2>
            <form onsubmit={(event) => { event.preventDefault(); previewConnect(); }}
                data-testid="iphone-server-picker-form">
                <fieldset aria-label="Server">
                    {#each servers as option (option.value)}
                        <label class="server-option">
                            <input type="radio" name="server" value={option.value} bind:group={choice}
                                data-testid={`iphone-server-option-${option.value}`} />
                            <span>
                                {option.label}
                                {#if option.domain}<small>{option.domain}</small>{/if}
                            </span>
                        </label>
                    {/each}
                </fieldset>

                {#if choice === 'custom'}
                    <SettingsInput
                        bind:value={customURL}
                        ariaLabel="Server URL"
                        placeholder="https://mates.example.org"
                        inputmode="url"
                        spellcheck={false}
                        hasError={Boolean(error)}
                        onInput={() => { error = ''; }}
                        onKeydown={(event) => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                previewConnect();
                            }
                        }}
                    />
                    {#if error}<p class="server-error" role="alert">{error}</p>{/if}
                {/if}

                <SettingsButtonGroup>
                    <SettingsButton variant="secondary" size="sm" onClick={() => dialog?.close()}>Cancel</SettingsButton>
                    <SettingsButton size="sm" onClick={previewConnect}>Connect</SettingsButton>
                </SettingsButtonGroup>
            </form>
        </dialog>
    {/if}
</section>

<style>
    .sign-in {
        box-sizing: border-box;
        width: 100%;
        max-width: 24rem;
        margin-inline: auto;
        padding: var(--spacing-12) var(--spacing-8);
        display: flex;
        flex-direction: column;
        gap: var(--spacing-8);
        color: var(--color-font-primary);
    }

    header,
    .server-footer {
        text-align: center;
    }

    header h1,
    header h2 {
        margin: 0;
    }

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
