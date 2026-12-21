<script lang="ts">
    import AppleServerPicker from './AppleServerPicker.svelte';
    import EmailLookup from '../EmailLookup.svelte';
    import type { AppleServerChoice, AppleServerSelectionError } from '../../services/nativeAppShell';

    let activeChoice = $state<AppleServerChoice>('production');
    let domain = $state('openmates.org');

    async function selectServer(selection: AppleServerChoice, url: string): Promise<AppleServerSelectionError | null> {
        if (selection === 'custom') {
            if (!url.startsWith('https://')) return 'invalid_url';
            if (url === 'https://example.org') return 'not_openmates';
            if (url !== 'https://mates.example.org') return 'unreachable';
        }

        activeChoice = selection;
        domain = { production: 'openmates.org', development: 'app.dev.openmates.org', custom: 'mates.example.org' }[selection];
        return null;
    }
</script>

<section data-testid="iphone-server-picker-proposal">
    <header>
        <h1><mark>Log in</mark></h1>
        <h2>To chat to your<br /><mark>digital team mates</mark></h2>
    </header>
    <EmailLookup onPairLoginClick={() => {}} />
    <AppleServerPicker {domain} {activeChoice} dismissAuthentication={() => {}} onSelect={selectServer} />
</section>

<style>
    section {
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

    header { text-align: center; }
    header h1,
    header h2 { margin: 0; }
</style>
