<!--
  SettingsHome: the start page of Settings (drawing `home`): search, the person, the quick
  switches and the picture cards (`cards/list.ts`). A search shows the pages that fit.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { initializeFeatureAvailability, featureAvailabilityStore } from '@openmates/ui/src/stores/appSkillsStore';
	import { text } from '@openmates/ui/src/i18n/translations';
	import { silentMode, setSilentMode } from '@openmates/ui/src/services/eventSounds';
	import { authStore, logout } from '@openmates/ui/src/stores/authStore';
	import { isRestrictedSession } from '@openmates/ui/src/stores/pairSessionStore';
	import { phasedSyncState } from '@openmates/ui/src/stores/phasedSyncStateStore';
	import { serverStatusStore } from '@openmates/ui/src/stores/serverStatusStore';
	import { isInSignupProcess, isLoggingOut } from '@openmates/ui/src/stores/signupState';
	import { getSettingsSearchCatalog } from '@openmates/ui/src/services/searchSettingsCatalog';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import Glyph from '../core/Glyph.svelte';
	import { agentsOn } from '../input/localAgents.svelte';
	import OwnRow from '../own/OwnRow.svelte';
	import HomeFooter from './HomeFooter.svelte';
	import IncognitoSwitch from './IncognitoSwitch.svelte';
	import LearningSwitch from './LearningSwitch.svelte';
	import OpenMatesGroups from './OpenMatesGroups.svelte';
	import ProfilePicture from './ProfilePicture.svelte';
	import SettingGroup from './SettingGroup.svelte';
	import SettingRow from './SettingRow.svelte';
	import TogetherGroup from './TogetherGroup.svelte';
	import { callChoice, loadCallChoice } from './callChoice.svelte';
	import { CARDS } from './cards/list';
	import { findOwnPage, findPage, type SettingsPage } from './pageList';
	import { leafAllowed } from './leaf/leafRoutes';
	import { PAGES } from './pages/list';
	import { openPage } from './place.svelte';
	import { searchPages } from './searchPages';
	import { S } from './strings';

	/** A card without its page is not even started: it would read data that nobody sees. */
	const cards = $derived(CARDS.filter(({ id }) => findOwnPage(PAGES, id) && leafAllowed(id, person)));
	let query = $state('');
	const catalog = $derived(
		getSettingsSearchCatalog()
			.filter((entry) => entry.access !== 'admin' || $userProfile.is_admin === true)
			.map((entry) => ({ path: entry.path, keywords: entry.keywords, title: $text(entry.translationKey) }))
	);
	const agents = $derived(agentsOn($featureAvailabilityStore));
	const here = (page: SettingsPage): boolean => !page.needs || (agents && (page.needs === 'agents' || callChoice.counts));
	$effect(() => {
		if (agents && query && !untrack(() => callChoice.known)) void loadCallChoice();
	});
	const hits = $derived(
		searchPages(PAGES.filter(here), query, catalog, (path) => (leafAllowed(path, person) ? findPage(PAGES, path) : undefined))
	);
	const person = $derived({
		signedIn: $authStore.isAuthenticated,
		restricted: $isRestrictedSession,
		selfHosted: $serverStatusStore.status?.is_self_hosted ?? false,
		admin: $userProfile.is_admin === true
	});
	const credits = $derived($userProfile.credits ?? 0);
	const showCredits = $derived(leafAllowed('billing', person));

	/** Same steps as the current app's log out; afterwards the visitor's own start screen shows. */
	async function leave(): Promise<void> {
		isLoggingOut.set(true);
		isInSignupProcess.set(false);
		try {
			await logout({ afterLocalLogout: () => phasedSyncState.markSyncCompleted() });
		} finally {
			isLoggingOut.set(false);
		}
	}
	onMount(() => void initializeFeatureAvailability());
	const username = $derived(($userProfile.username ?? '').trim());
</script>

<label class="sbx">
	<Glyph name="se" size={20} />
	<input type="search" placeholder={S.search} aria-label={S.search} bind:value={query} data-testid="tl-set-search" />
	{#if query}
		<button aria-label={S.clear} data-testid="tl-set-search-clear" onclick={() => (query = '')}><Glyph name="x" size={18} width={2.2} /></button>
	{/if}
</label>

{#if query.trim()}
	{#if hits.length}
		<SettingGroup>
			{#each hits as page (page.id)}
				<SettingRow glyph={page.glyph} title={page.title} testId="tl-set-hit" onOpen={() => openPage(page.id)} />
			{/each}
		</SettingGroup>
	{:else}
		<p class="none" data-testid="tl-set-search-none">{S.nothingFound}</p>
	{/if}
{:else}
	{#if username || showCredits}
		<div class="me3">
			{#if username}<div class="who" data-testid="tl-set-person"><ProfilePicture /><b>{username}</b></div>{/if}
			{#if showCredits}
				<button class="crb" data-testid="tl-set-credits" onclick={() => openPage('billing')}><Glyph name="ca2" size={19} />{S.credits(credits)}</button>
			{/if}
		</div>
	{/if}
	<div class="qk">
		<!-- Incognito answers need an account, as in the current app. -->
		{#if person.signedIn}<IncognitoSwitch />{/if}
		<LearningSwitch />
		<button aria-pressed={$silentMode} data-testid="tl-set-silent" onclick={() => setSilentMode(!$silentMode)}>
			<Glyph name={$silentMode ? 'bo' : 'be'} size={24} width={1.9} />{S.silent}
		</button>
	</div>
	<div class="sg">
		{#each cards as { id, card: Card } (id)}<Card />{/each}
	</div>
	<OwnRow />
	{#if person.signedIn}<TogetherGroup />{/if}
	<OpenMatesGroups {person} />
	{#if person.signedIn}
		<button class="del out" data-testid="tl-set-logout" onclick={leave}><Glyph name="ou" size={20} />{$text('settings.logout')}</button>
	{/if}
	<HomeFooter selfHosted={person.selfHosted} />
{/if}

<style>
	.sbx {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 48px;
		margin: 8px 0 18px;
		padding: 0 16px;
		border-radius: 24px;
		background: var(--btn);
		color: var(--mut);
	}
	.sbx input {
		flex: 1;
		min-width: 0;
		max-width: none;
		height: 100%;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		outline: 0;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 16px;
		appearance: none;
	}
	/* The app's own field styles draw a box, a ring and a shadow; here the pill around it does. */
	.sbx input,
	.sbx input:is(:hover, :focus, :active):not(:disabled) {
		border: 0;
		background: none;
		box-shadow: none;
	}
	.sbx input::-webkit-search-cancel-button {
		display: none;
	}
	.sbx:focus-within {
		box-shadow: 0 0 0 2px #4867cd;
	}
	.sbx button {
		color: var(--bi);
	}
	.none {
		padding: 22px 2px;
		color: var(--mut);
	}
	.me3 {
		--av-size: 52px;
		display: flex;
		align-items: center;
		gap: 13px;
	}
	.who {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 13px;
		min-width: 0;
	}
	.crb {
		display: flex;
		flex: none;
		align-items: center;
		gap: 7px;
		height: 44px;
		padding: 0 14px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		font-size: 15px;
		font-weight: 600;
		white-space: nowrap;
	}
	.me3 b {
		flex: 1;
		min-width: 0;
		font-size: 19px;
		overflow-wrap: anywhere;
	}
	.qk {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		gap: 10px;
		margin: 18px 0 22px;
	}
	.qk :global(button) {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: 78px;
		border-radius: 20px;
		background: var(--card);
		box-shadow: inset 0 0 0 1px var(--line);
		font-size: 14px;
		font-weight: 500;
	}
	.qk :global([aria-pressed='true']) {
		background: #4867cd;
		box-shadow: none;
		color: white;
	}
	.sg {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 20px 14px;
		margin-bottom: 22px;
	}
	/* An upright iPad has one column with three cards in a row. */
	@media (min-width: 700px) and (max-width: 999px) {
		.sg {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
</style>
