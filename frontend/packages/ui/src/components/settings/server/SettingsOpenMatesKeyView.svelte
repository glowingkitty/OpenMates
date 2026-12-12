<!--
    "OpenMates API key" page of a self-hosted server (Settings > Server, admins only,
    self-hosted only; approved on /dev/preview/compare/selfhost-openmates-key-balance).
    Shows the credits left on the OpenMates API key this server uses for AI, decisions
    and app skills, the key's status and the one fix each state needs. Pure view: the
    data comes from SettingsOpenMatesKey.svelte (GET /v1/admin/openmates-key).
-->
<script lang="ts" module>
    export type OpenMatesKeyState = 'ok' | 'not_configured' | 'device_not_approved' | 'invalid_key' | 'unavailable';
</script>

<script lang="ts">
    import { text } from '@repo/ui';
    import {
        SettingsBalanceDisplay,
        SettingsButton,
        SettingsCard,
        SettingsDetailRow,
        SettingsInfoBox,
        SettingsSectionHeading,
    } from '../elements';

    let {
        state = 'ok' as OpenMatesKeyState,
        credits = null as number | null,
        keyHint = '',
        checkedAt = '',
        lowBalanceCredits = 500,
    }: {
        state?: OpenMatesKeyState;
        credits?: number | null;
        keyHint?: string;
        checkedAt?: string;
        lowBalanceCredits?: number;
    } = $props();

    const COMMAND = 'openmates server ai key openmates';
    // Splits a translated sentence around its {command} placeholder so the command renders as code.
    const SPLIT = '\u0000';
    function aroundCommand(key: string): [string, string] {
        const [before, after = ''] = $text(key, { values: { command: SPLIT } }).split(SPLIT);
        return [before, after];
    }

    const statusKey: Record<OpenMatesKeyState, string> = {
        ok: 'settings.server.openmates_key.status_ok',
        not_configured: 'settings.server.openmates_key.status_not_configured',
        device_not_approved: 'settings.server.openmates_key.status_device_not_approved',
        invalid_key: 'settings.server.openmates_key.status_invalid_key',
        unavailable: 'settings.server.openmates_key.status_unavailable',
    };

    let low = $derived(state === 'ok' && credits !== null && credits < lowBalanceCredits);

    function openOfficialSettings(path: string) {
        window.open(`https://openmates.org/#settings/${path}`, '_blank', 'noopener');
    }
</script>

<div class="openmates-key-page" data-testid="openmates-key-page">
    <SettingsSectionHeading title={$text('settings.server.openmates_key.title')} icon="coins" />

    {#if state === 'ok' && credits !== null}
        <SettingsBalanceDisplay
            amount={credits.toLocaleString('en-US')}
            label={$text('settings.server.openmates_key.credits_left')}
            icon="icon_coins"
        />
    {/if}

    <SettingsCard>
        <SettingsDetailRow
            label={$text('settings.server.openmates_key.status')}
            value={$text(statusKey[state])}
            highlight={state === 'ok'}
        />
        {#if keyHint && state !== 'not_configured'}
            <SettingsDetailRow label={$text('settings.server.openmates_key.key')} value={keyHint} />
        {/if}
        {#if checkedAt}
            <SettingsDetailRow label={$text('settings.server.openmates_key.checked')} value={checkedAt} muted />
        {/if}
    </SettingsCard>

    {#if low}
        <SettingsInfoBox type="warning">
            <p>{$text('settings.server.openmates_key.low_balance')}</p>
        </SettingsInfoBox>
    {:else if state === 'device_not_approved'}
        <SettingsInfoBox type="warning">
            <p>{$text('settings.server.openmates_key.approve_device')}</p>
        </SettingsInfoBox>
    {:else if state === 'invalid_key'}
        {@const [before, after] = aroundCommand('settings.server.openmates_key.key_rejected')}
        <SettingsInfoBox type="error">
            <p>{before}<span class="command" data-testid="openmates-key-command">{COMMAND}</span>{after}</p>
        </SettingsInfoBox>
    {:else if state === 'not_configured'}
        {@const [before, after] = aroundCommand('settings.server.openmates_key.not_configured')}
        <SettingsInfoBox type="info">
            <p>{before}<span class="command" data-testid="openmates-key-command">{COMMAND}</span>{after}</p>
        </SettingsInfoBox>
    {:else if state === 'unavailable'}
        <SettingsInfoBox type="warning">
            <p>{$text('settings.server.openmates_key.unavailable')}</p>
        </SettingsInfoBox>
    {/if}

    <SettingsInfoBox type="info" plain>
        <p>{$text('settings.server.openmates_key.privacy')}</p>
    </SettingsInfoBox>

    {#if state === 'ok' || state === 'not_configured'}
        <div class="actions">
            <SettingsButton
                variant="secondary"
                fullWidth
                onClick={() => openOfficialSettings(state === 'ok' ? 'billing/buy-credits' : 'developers/api-keys')}
                dataTestid="openmates-key-action"
            >
                {state === 'ok'
                    ? $text('settings.server.openmates_key.buy_credits')
                    : $text('settings.server.openmates_key.create_key')}
            </SettingsButton>
        </div>
    {/if}
</div>

<style>
    .openmates-key-page {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-4);
    }
    .actions {
        padding: 0 var(--spacing-5);
    }
    .command {
        font-family: var(--font-mono, monospace);
        font-size: 0.9em;
        overflow-wrap: anywhere;
        padding: 0 4px;
        border-radius: 4px;
        background: var(--color-grey-20);
        color: var(--color-font-primary);
    }
</style>
