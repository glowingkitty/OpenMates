<!--
    Proposal (TASK-3289, owner design 16 Dec): privacy protection with fewer false alarms
    and nothing replaced unseen. One component, four views selected by the fixture variant:
    - settings / settingsSlowDevice: Privacy settings with one "Privacy protection" switch,
      the "What counts as personal" list (cities and companies off by default) and the
      editable "Never flagged" words (stored encrypted on the device).
    - highlightMenu: tapping a highlight in the message input offers "Keep this" and
      "Never flag this word" (same menu look as the embed press-and-hold menu).
    - foundAtSend: the final check at send found something new; the message is not sent,
      the new item is highlighted and the banner says so (same banner look as today).
    Built only from existing settings elements and copies of the existing banner,
    highlight and menu styles. Never imported by product code.
-->
<script lang="ts">
    import { SettingsInfoBox, SettingsItem, SettingsPageContainer, SettingsSectionHeading } from '../../settings/elements';

    type View = 'settings' | 'highlightMenu' | 'foundAtSend';

    let {
        view = 'settings' as View,
        slowDevice = false,
        neverFlagged = [] as string[],
    }: {
        view?: View;
        slowDevice?: boolean;
        neverFlagged?: string[];
    } = $props();

    /** Defaults from the owner design: names, contact and money details and secrets on; cities and companies off. */
    let categories = $state<Record<string, boolean>>({
        names: true, emails: true, phones: true, streets: true, cards: true, banks: true,
        taxIds: true, passports: true, cities: false, companies: false,
    });
    const toggle = (key: string) => { categories[key] = !categories[key]; };
    let words = $state<Record<string, boolean>>({});
    $effect(() => { words = Object.fromEntries(neverFlagged.map(word => [word, true])); });
</script>

{#if view === 'settings'}
    <div data-testid="proposal-privacy-settings">
    <SettingsPageContainer maxWidth="wide">
        <SettingsItem type="heading" icon="subsetting_icon anonym" title="Privacy protection" hasToggle={true} checked={true} />

        <SettingsInfoBox type="info" plain={false}>
            {#if slowDevice}
                <p>This device is a bit slow for the on-device check, so only the quick check runs (emails, phone numbers, card and bank numbers, secrets). Typing stays fast.</p>
            {:else}
                <p>Everything is checked on this device. Nothing you type is sent anywhere to be checked.</p>
            {/if}
        </SettingsInfoBox>

        <SettingsSectionHeading title="What counts as personal" icon="user" />
        <SettingsItem type="subsubmenu" icon="user" title="Names" hasToggle={true} checked={categories.names} onClick={() => toggle('names')} />
        <SettingsItem type="subsubmenu" icon="mail" title="Email addresses" hasToggle={true} checked={categories.emails} onClick={() => toggle('emails')} />
        <SettingsItem type="subsubmenu" icon="phone" data-testid="proposal-category-phone" title="Phone numbers" hasToggle={true} checked={categories.phones} onClick={() => toggle('phones')} />
        <SettingsItem type="subsubmenu" icon="maps" data-testid="proposal-category-maps" title="Street addresses" subtitleBottom="Street with house number" hasToggle={true} checked={categories.streets} onClick={() => toggle('streets')} />
        <SettingsItem type="subsubmenu" icon="billing" title="Credit card numbers" hasToggle={true} checked={categories.cards} onClick={() => toggle('cards')} />
        <SettingsItem type="subsubmenu" icon="money" data-testid="proposal-category-money" title="IBAN / bank account" hasToggle={true} checked={categories.banks} onClick={() => toggle('banks')} />
        <SettingsItem type="subsubmenu" icon="billing" title="Tax ID / VAT" hasToggle={true} checked={categories.taxIds} onClick={() => toggle('taxIds')} />
        <SettingsItem type="subsubmenu" icon="lock" data-testid="proposal-category-lock" title="Passport and ID numbers" hasToggle={true} checked={categories.passports} onClick={() => toggle('passports')} />
        <SettingsItem type="subsubmenu" icon="maps" title="City names" subtitleBottom="Off: “Berlin” is not personal on its own" hasToggle={true} checked={categories.cities} onClick={() => toggle('cities')} />
        <SettingsItem type="subsubmenu" icon="business" title="Companies and organisations" hasToggle={true} checked={categories.companies} onClick={() => toggle('companies')} />

        <SettingsSectionHeading title="For developers" icon="coding" />
        <SettingsItem type="subsubmenu" icon="secret" title="API keys and other secrets" hasToggle={true} checked={true} />
        <SettingsItem type="subsubmenu" icon="server" title="IP addresses" hasToggle={true} checked={true} />

        <SettingsSectionHeading title="Never flagged" icon="anonym" />
        {#each Object.keys(words) as word (word)}
            <SettingsItem type="subsubmenu" icon="text" title={word} hasToggle={true} checked={words[word]} onClick={() => { words[word] = !words[word]; }} />
        {/each}
        <SettingsItem type="subsubmenu" icon="create" title="Add word" />
    </SettingsPageContainer>
    </div>
{:else}
    <div class="composer-stage" data-testid="proposal-composer">
        {#if view === 'foundAtSend'}
            <div class="pii-warning-banner" role="alert" data-testid="proposal-banner">
                <span class="clickable-icon icon_lock banner-icon" aria-hidden="true"></span>
                <div class="banner-text">
                    <span class="banner-title">Not sent yet: 1 more item found</span>
                    <span class="banner-description">Check the new highlight. Tap it to keep it, or press send again to hide it.</span>
                </div>
            </div>
        {:else}
            <div class="pii-warning-banner" role="alert" data-testid="proposal-banner">
                <span class="clickable-icon icon_lock banner-icon" aria-hidden="true"></span>
                <div class="banner-text">
                    <span class="banner-title">2× personal data found</span>
                    <span class="banner-description">Highlighted text is hidden before sending. Tap it to choose.</span>
                    <span class="undo-all-link">Keep all</span>
                </div>
            </div>
        {/if}

        <div class="composer" class:menu-space={view === 'highlightMenu'}>
            {#if view === 'highlightMenu'}
                <div class="menu-container" data-testid="proposal-highlight-menu">
                    <button type="button" class="menu-item" data-testid="proposal-keep-this"><span class="clickable-icon icon_visible"></span>Keep this</button>
                    <button type="button" class="menu-item" data-testid="proposal-never-flag"><span class="clickable-icon icon_check"></span>Never flag this word</button>
                </div>
            {/if}
            <p>
                Hi, can you write a short email to
                <span class="pii-highlight" class:selected={view === 'highlightMenu'} data-testid="proposal-tapped-highlight">Jana Wolff</span>
                inviting her to dinner at Café Einstein near the Brandenburger Tor on Friday? Her email is
                <span class="pii-highlight">jana.wolff@posteo.de</span>
                and she lives at
                {#if view === 'foundAtSend'}<span class="pii-highlight new">Kastanienallee 41</span>{:else}Kastanienallee 41{/if}.
            </p>
        </div>
    </div>
{/if}

<style>
    /* Missing settings icon rules (the live Privacy page shows these four blank today). */
    :global([data-testid="proposal-privacy-settings"] .icon.phone) { background: var(--color-primary); }
    :global([data-testid="proposal-privacy-settings"] .icon.phone::before) { background-image: url("@openmates/ui/static/icons/phone.svg"); }
    :global([data-testid="proposal-privacy-settings"] .icon.maps) { background: var(--color-primary); }
    :global([data-testid="proposal-privacy-settings"] .icon.maps::before) { background-image: url("@openmates/ui/static/icons/maps.svg"); }
    :global([data-testid="proposal-privacy-settings"] .icon.money) { background: var(--color-primary); }
    :global([data-testid="proposal-privacy-settings"] .icon.money::before) { background-image: url("@openmates/ui/static/icons/money.svg"); }
    :global([data-testid="proposal-privacy-settings"] .icon.lock) { background: var(--color-primary); }
    :global([data-testid="proposal-privacy-settings"] .icon.lock::before) { background-image: url("@openmates/ui/static/icons/lock.svg"); }
    .composer-stage { padding: var(--spacing-8); max-width: 560px; }
    .composer {
        position: relative;
        background: var(--color-grey-blue);
        border-radius: var(--radius-5);
        padding: var(--spacing-6) var(--spacing-8);
        color: var(--color-font-primary);
        line-height: 1.5;
    }
    .composer.menu-space { margin-top: 148px; }
    .composer:not(.menu-space) { margin-top: var(--spacing-6); }
    .composer p { margin: 0; }
    .pii-highlight {
        background-color: var(--color-highlight-yellow);
        font-weight: 600;
        border-radius: var(--radius-1);
        padding: 0 2px;
        cursor: pointer;
    }
    .pii-highlight.selected { outline: 2px solid var(--color-highlight-yellow-solid); }
    .pii-highlight.new { outline: 2px solid var(--color-warning); }

    /* Same look as PIIWarningBanner. */
    .pii-warning-banner {
        display: flex; align-items: flex-start; gap: var(--spacing-4);
        padding: var(--spacing-3) var(--spacing-5);
        background-color: var(--color-warning-bg);
        border: 1px solid color-mix(in srgb, var(--color-warning) 35%, transparent);
        border-radius: var(--radius-3);
    }
    .banner-icon { width: 16px; height: 16px; margin-top: 1px; flex-shrink: 0; background: var(--color-warning); cursor: default; }
    .banner-text { display: flex; flex-direction: column; gap: var(--spacing-1); }
    .banner-title { font-size: var(--font-size-xs); font-weight: 600; color: var(--color-font-primary); }
    .banner-description { font-size: var(--font-size-xxs); font-weight: 500; color: var(--color-font-primary); opacity: 0.85; }
    .undo-all-link { font-size: var(--font-size-xxs); font-weight: 600; color: var(--color-warning); text-decoration: underline; }

    /* Same look as PressAndHoldMenu. */
    .menu-container {
        position: absolute; left: 230px; top: 4px; transform: translateY(-100%);
        background: var(--color-grey-blue); border-radius: var(--radius-5);
        padding: var(--spacing-4); box-shadow: var(--shadow-md);
    }
    .menu-container::after {
        content: ''; position: absolute; bottom: -8px; left: 108px;
        border-left: 8px solid transparent; border-right: 8px solid transparent;
        border-top: 8px solid var(--color-grey-blue);
    }
    .menu-item {
        all: unset; display: flex; align-items: center; gap: var(--spacing-4);
        padding: var(--spacing-6) var(--spacing-8); border-radius: 25px; cursor: pointer;
        width: 100%; box-sizing: border-box; color: var(--color-font-primary);
    }
    .menu-item:hover { background-color: var(--color-grey-20); }
</style>
