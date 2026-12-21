<script lang="ts">
    import EmailLookup from '@repo/ui/components/EmailLookup.svelte';
    import SettingsButton from '@repo/ui/components/settings/elements/SettingsButton.svelte';
    import SettingsDropdown from '@repo/ui/components/settings/elements/SettingsDropdown.svelte';
    import SettingsInput from '@repo/ui/components/settings/elements/SettingsInput.svelte';

    // Preview only. The iPhone shell will own server validation and switching.
    let { showPicker = true, server = 'production', customURL = '', error = '' } = $props();

    const servers = [
        { value: 'production', label: 'Production · openmates.org' },
        { value: 'development', label: 'Development · app.dev.openmates.org' },
        { value: 'custom', label: 'Custom URL' }
    ];

    function selectServer(value: string) {
        server = value;
        error = '';
    }

    function previewConnect() {
        const input = customURL.trim();
        if (!input || /^(?!https:\/\/)[a-z]+:\/\//i.test(input)) {
            error = 'Enter an HTTPS server address.';
        } else if (input === 'https://example.org') {
            error = 'This address doesn’t appear to run OpenMates.';
        } else {
            error = 'Couldn’t reach this server. Check the address and try again.';
        }
    }
</script>

<section class="sign-in" data-testid="iphone-server-picker-proposal">
    <header>
        <h1><mark>Log in</mark></h1>
        <h2>To chat to your<br /><mark>digital team mates</mark></h2>
    </header>

    {#if showPicker}
        <section class="server" aria-label="OpenMates server">
            <span class="server-label">Server</span>
            <SettingsDropdown
                rich
                value={server}
                options={servers}
                ariaLabel="Server"
                onChange={selectServer}
            />
            {#if server === 'custom'}
                <form data-testid="iphone-server-picker-custom-form" onsubmit={(event) => { event.preventDefault(); previewConnect(); }}>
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
                    {#if error}
                        <p role="alert">{error}</p>
                    {/if}
                    <SettingsButton variant="secondary" size="sm" onClick={previewConnect}>Connect</SettingsButton>
                </form>
            {/if}
        </section>
    {/if}

    <EmailLookup onPairLoginClick={() => {}} />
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

    header {
        text-align: center;
    }

    header h1,
    header h2 {
        margin: 0;
    }

    .server,
    form {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--spacing-3);
        min-width: 0;
    }

    .server :global(.rich-label) {
        white-space: normal;
        overflow-wrap: anywhere;
    }

    .server-label,
    .server p {
        margin: 0 var(--spacing-8);
        font-size: var(--processing-details-font-size);
    }

    .server-label {
        color: var(--color-font-tertiary);
    }

    .server p {
        color: var(--color-error);
    }
</style>
