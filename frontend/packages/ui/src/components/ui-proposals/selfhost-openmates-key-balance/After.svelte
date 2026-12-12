<!--
    Proposal: "OpenMates API key" page in a self-hosted server's settings
    (Settings > Server, admins only, self-hosted only). Shows the credits left on
    the OpenMates API key this server uses for AI, decisions and app skills, the
    key's status and what to do when it needs attention. Built only from existing
    settings elements. Data comes from the server's cloud-key status check (the
    same one `openmates server ai status` prints).
-->
<script lang="ts">
    import {
        SettingsBalanceDisplay,
        SettingsButton,
        SettingsCard,
        SettingsDetailRow,
        SettingsInfoBox,
        SettingsSectionHeading,
    } from '../../settings/elements';

    type KeyState = 'ok' | 'not_configured' | 'device_not_approved' | 'invalid_key' | 'unavailable';

    let {
        state = 'ok' as KeyState,
        credits = null as number | null,
        keyHint = '',
        checkedAt = '',
        lowBalanceCredits = 500,
    }: {
        state?: KeyState;
        credits?: number | null;
        keyHint?: string;
        checkedAt?: string;
        lowBalanceCredits?: number;
    } = $props();

    const statusText: Record<KeyState, string> = {
        ok: 'Connected',
        not_configured: 'Not set up',
        device_not_approved: 'Waiting for approval',
        invalid_key: 'Key rejected',
        unavailable: 'Cloud not reachable',
    };

    let low = $derived(state === 'ok' && credits !== null && credits < lowBalanceCredits);
</script>

<div class="openmates-key-page" data-testid="openmates-key-page">
    <SettingsSectionHeading title="OpenMates API key" icon="coins" />

    {#if state === 'ok' && credits !== null}
        <SettingsBalanceDisplay amount={credits.toLocaleString('en-US')} label="Credits left on this key" icon="icon_coins" />
    {/if}

    <SettingsCard>
        <SettingsDetailRow label="Status" value={statusText[state]} highlight={state === 'ok'} />
        {#if keyHint && state !== 'not_configured'}
            <SettingsDetailRow label="Key" value={keyHint} />
        {/if}
        {#if checkedAt}
            <SettingsDetailRow label="Checked" value={checkedAt} muted />
        {/if}
    </SettingsCard>

    {#if low}
        <SettingsInfoBox type="warning">
            <p>Credits are running low. When they run out, AI answers without their own provider key stop until you add credits on openmates.org.</p>
        </SettingsInfoBox>
    {:else if state === 'device_not_approved'}
        <SettingsInfoBox type="warning">
            <p>Approve this server in openmates.org &gt; Settings &gt; Developers &gt; Devices, then check again.</p>
        </SettingsInfoBox>
    {:else if state === 'invalid_key'}
        <SettingsInfoBox type="error">
            <p>The OpenMates API key was rejected (revoked, expired or invalid). Replace it with <span class="command" data-testid="openmates-key-command">openmates server ai key openmates</span>.</p>
        </SettingsInfoBox>
    {:else if state === 'not_configured'}
        <SettingsInfoBox type="info">
            <p>No OpenMates API key is set. Create one in openmates.org &gt; Settings &gt; Developers &gt; API keys and add it with <span class="command" data-testid="openmates-key-command">openmates server ai key openmates</span>. Your own provider keys and local models keep working without it.</p>
        </SettingsInfoBox>
    {:else if state === 'unavailable'}
        <SettingsInfoBox type="warning">
            <p>The OpenMates cloud could not be reached. AI requests that need the key fail until it is reachable again.</p>
        </SettingsInfoBox>
    {/if}

    <SettingsInfoBox type="info" plain>
        <p>AI requests, decisions and app skills without their own provider key go to the OpenMates cloud and are charged to this key's owner. Chats, files, memories, accounts and keys stay on this server; each request is processed by OpenMates and not stored.</p>
    </SettingsInfoBox>

    {#if state === 'ok' || state === 'not_configured'}
        <div class="actions">
            <SettingsButton variant="secondary" fullWidth>
                {state === 'ok' ? 'Buy credits on openmates.org' : 'Create a key on openmates.org'}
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
