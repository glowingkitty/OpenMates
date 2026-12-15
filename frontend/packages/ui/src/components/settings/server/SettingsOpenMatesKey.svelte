<!--
    Loads the state of this self-hosted server's OpenMates API key from the admin-only
    route GET /v1/admin/openmates-key and renders SettingsOpenMatesKeyView. Shown under
    Settings > Server only on self-hosted servers, for admins.
-->
<script lang="ts">
    import { onMount } from 'svelte';
    import { getApiEndpoint, text } from '@repo/ui';
    import { SettingsButton, SettingsInfoBox } from '../elements';
    import SettingsOpenMatesKeyView, { type OpenMatesKeyState } from './SettingsOpenMatesKeyView.svelte';

    type StatusResponse = {
        state: string;
        credits: number | null;
        key_hint: string | null;
        checked_at: string;
    };

    // The cloud reports a few more failure kinds than the page shows; each maps to the state with the same fix.
    const VIEW_STATE: Record<string, OpenMatesKeyState> = {
        ok: 'ok',
        not_configured: 'not_configured',
        device_not_approved: 'device_not_approved',
        invalid_key: 'invalid_key',
        missing_scope: 'invalid_key',
        insufficient_credits: 'ok',
        rate_limited: 'unavailable',
        unavailable: 'unavailable',
    };

    let status = $state<StatusResponse | null>(null);
    let loadError = $state('');
    let isLoading = $state(true);

    function formatCheckedAt(iso: string): string {
        const date = new Date(iso);
        return Number.isNaN(date.getTime())
            ? ''
            : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    }

    async function load() {
        isLoading = true;
        loadError = '';
        try {
            const response = await fetch(getApiEndpoint('/v1/admin/openmates-key'), {
                method: 'GET',
                credentials: 'include',
                cache: 'no-store',
            });
            if (!response.ok) {
                const data = await response.json().catch(() => null);
                throw new Error(data?.detail || `HTTP ${response.status}`);
            }
            status = await response.json();
        } catch (error) {
            loadError = error instanceof Error ? error.message : $text('settings.server.openmates_key.load_error');
        } finally {
            isLoading = false;
        }
    }

    onMount(load);

    let viewState = $derived<OpenMatesKeyState>(status ? (VIEW_STATE[status.state] ?? 'unavailable') : 'unavailable');
    let credits = $derived(status?.state === 'insufficient_credits' ? 0 : (status?.credits ?? null));
</script>

{#if isLoading}
    <SettingsInfoBox type="info">
        <p>{$text('settings.server.openmates_key.loading')}</p>
    </SettingsInfoBox>
{:else if loadError}
    <SettingsInfoBox type="error">
        <p>{loadError}</p>
    </SettingsInfoBox>
    <SettingsButton variant="secondary" onClick={load}>{$text('common.retry')}</SettingsButton>
{:else if status}
    <SettingsOpenMatesKeyView
        state={viewState}
        {credits}
        keyHint={status.key_hint ?? ''}
        checkedAt={formatCheckedAt(status.checked_at)}
    />
{/if}
