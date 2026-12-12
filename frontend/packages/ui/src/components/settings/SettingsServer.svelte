<!-- yaml_details
# YAML file explains structure of the UI.
The yaml structure is used as a base for auto generating & auto updating the documentations
and to help LLMs to answer questions regarding how the UI is used.
Instruction to AI: Only update the yaml structure if the UI structure is updated enough to justify
changes to the documentation (to keep the documentation up to date).
-->
<!-- yaml

-->

<script lang="ts">
    import { text } from '@repo/ui';
    import { createEventDispatcher } from 'svelte';
    import { SettingsItem } from './elements';
    import SettingsSoftwareUpdate from './server/SettingsSoftwareUpdate.svelte';
    import SettingsStats from './server/SettingsStats.svelte';
    import SettingsGiftCardGenerator from './server/SettingsGiftCardGenerator.svelte';
    import SettingsFreeTestingCreditsBudget from './server/SettingsFreeTestingCreditsBudget.svelte';
    import SettingsSafetyReviews from './server/SettingsSafetyReviews.svelte';
    import SettingsAnonymousFreeUsageBudget from './server/SettingsAnonymousFreeUsageBudget.svelte';
    import SettingsTests from './server/SettingsTests.svelte';
    import SettingsOpenMatesKey from './server/SettingsOpenMatesKey.svelte';

    let { isSelfHosted = false }: { isSelfHosted?: boolean } = $props();

    const dispatch = createEventDispatcher();
    
    // Track current view within this component
    let currentView = $state('main');
    let childComponent = $state(null);

    function showSoftwareUpdateSettings(event = null) {
        // Stop propagation to prevent the event from bubbling up
        if (event) event.stopPropagation();

        currentView = 'softwareUpdate';
        childComponent = SettingsSoftwareUpdate;

        dispatch('openSettings', {
            settingsPath: 'server/software-update',
            direction: 'forward',
            icon: 'download',
            title: $text('settings.software_updates'),
            translationKey: 'settings.software_updates'
        });

        scrollToTop();
    }


    function showStatsSettings(event = null) {
        if (event) event.stopPropagation();

        currentView = 'stats';
        childComponent = SettingsStats;

        dispatch('openSettings', {
            settingsPath: 'server/stats',
            direction: 'forward',
            icon: 'usage',
            title: $text('settings.server.stats'),
            translationKey: 'settings.server.stats'
        });

        scrollToTop();
    }

    function showGiftCardGenerator(event = null) {
        if (event) event.stopPropagation();

        currentView = 'giftCards';
        childComponent = SettingsGiftCardGenerator;

        dispatch('openSettings', {
            settingsPath: 'server/gift-cards',
            direction: 'forward',
            icon: 'gift_cards',
            title: $text('common.gift_cards'),
            translationKey: 'settings.server.gift_cards'
        });

        scrollToTop();
    }

    function showFreeTestingCreditsBudget(event = null) {
        if (event) event.stopPropagation();

        currentView = 'freeTestingCredits';
        childComponent = SettingsFreeTestingCreditsBudget;

        dispatch('openSettings', {
            settingsPath: 'server/free-testing-credits',
            direction: 'forward',
            icon: 'gift_cards',
            title: $text('settings.server.free_testing_budget.title'),
            translationKey: 'settings.server.free_testing_budget.title'
        });

        scrollToTop();
    }

    function showAnonymousFreeUsageBudget(event = null) {
        if (event) event.stopPropagation();

        currentView = 'anonymousFreeUsage';
        childComponent = SettingsAnonymousFreeUsageBudget;

        dispatch('openSettings', {
            settingsPath: 'server/anonymous-free-usage',
            direction: 'forward',
            icon: 'ai',
            title: $text('settings.server.anonymous_free_usage_budget.title'),
            translationKey: 'settings.server.anonymous_free_usage_budget.title'
        });

        scrollToTop();
    }


    function showSafetyReviews(event = null) {
        if (event) event.stopPropagation();

        currentView = 'safetyReviews';
        childComponent = SettingsSafetyReviews;

        dispatch('openSettings', {
            settingsPath: 'server/safety-reviews',
            direction: 'forward',
            icon: 'check',
            title: $text('safety_appeal.admin_title'),
            translationKey: 'safety_appeal.admin_title'
        });

        scrollToTop();
    }

    function showTestsSettings(event = null) {
        if (event) event.stopPropagation();

        currentView = 'tests';
        childComponent = SettingsTests;

        dispatch('openSettings', {
            settingsPath: 'server/tests',
            direction: 'forward',
            icon: 'check',
            title: $text('settings.server.tests'),
            translationKey: 'settings.server.tests'
        });

        scrollToTop();
    }

    function showOpenMatesKey(event = null) {
        if (event) event.stopPropagation();

        currentView = 'openmatesKey';
        childComponent = SettingsOpenMatesKey;

        dispatch('openSettings', {
            settingsPath: 'server/openmates-key',
            direction: 'forward',
            icon: 'coins',
            title: $text('settings.server.openmates_key.title'),
            translationKey: 'settings.server.openmates_key.title'
        });

        scrollToTop();
    }

    function scrollToTop() {
        // Find settings content element and scroll to top
        const settingsContent = document.querySelector('.settings-content-wrapper');
        if (settingsContent) {
            settingsContent.scrollTo({
                top: 0,
                behavior: 'smooth'
            });
        }
    }

    // Handle navigation back event
    function handleBack() {
        currentView = 'main';
        childComponent = null;
        
        // Let parent Settings component know we want to go back to server main view
        dispatch('navigateBack');
    }
</script>

{#if currentView === 'main'}
    <SettingsItem
        icon="download"
        title={$text('settings.software_updates')}
        onClick={() => showSoftwareUpdateSettings()}
        data-testid="software-update-settings-item"
    />
    <SettingsItem
        icon="usage"
        title={$text('settings.server.stats')}
        subtitleTop={$text('settings.server.stats.subtitle')}
        onClick={() => showStatsSettings()}
        data-testid="server-stats-settings-item"
    />
    {#if isSelfHosted}
        <SettingsItem
            icon="coins"
            title={$text('settings.server.openmates_key.title')}
            subtitleTop={$text('settings.server.openmates_key.subtitle')}
            onClick={() => showOpenMatesKey()}
            data-testid="openmates-key-settings-item"
        />
    {/if}
    {#if !isSelfHosted}
        <SettingsItem
            icon="gift_cards"
            title={$text('common.gift_cards')}
            subtitleTop={$text('settings.server.gift_cards.subtitle')}
            onClick={() => showGiftCardGenerator()}
            data-testid="gift-cards-settings-item"
        />
        <SettingsItem
            icon="gift_cards"
            title={$text('settings.server.free_testing_budget.title')}
            subtitleTop={$text('settings.server.free_testing_budget.subtitle')}
            onClick={() => showFreeTestingCreditsBudget()}
            data-testid="free-testing-budget-settings-item"
        />
        <SettingsItem
            icon="ai"
            title={$text('settings.server.anonymous_free_usage_budget.title')}
            subtitleTop={$text('settings.server.anonymous_free_usage_budget.subtitle')}
            onClick={() => showAnonymousFreeUsageBudget()}
            data-testid="anonymous-free-usage-settings-item"
        />
    {/if}
    <SettingsItem
        icon="check"
        title={$text('safety_appeal.admin_title')}
        onClick={() => showSafetyReviews()}
        data-testid="safety-reviews-settings-item"
    />
    <SettingsItem
        icon="check"
        title={$text('settings.server.tests')}
        subtitleTop={$text('settings.server.tests.subtitle')}
        onClick={() => showTestsSettings()}
        data-testid="server-tests-settings-item"
    />
{:else if currentView === 'softwareUpdate' && childComponent}
    {@const Component = childComponent}
    <Component
        on:back={handleBack}
    />
{:else if currentView === 'stats' && childComponent}
    {@const Component = childComponent}
    <Component
        on:back={handleBack}
    />
{:else if currentView === 'giftCards' && childComponent}
    {@const Component = childComponent}
    <Component
        on:back={handleBack}
    />
{:else if currentView === 'freeTestingCredits' && childComponent}
    {@const Component = childComponent}
    <Component
        on:back={handleBack}
    />
{:else if currentView === 'anonymousFreeUsage' && childComponent}
    {@const Component = childComponent}
    <Component
        on:back={handleBack}
    />
{:else if currentView === 'openmatesKey' && childComponent}
    {@const Component = childComponent}
    <Component
        on:back={handleBack}
    />
{:else if currentView === 'tests' && childComponent}
    {@const Component = childComponent}
    <Component
        on:back={handleBack}
    />
{/if}
