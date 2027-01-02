<!--
  LeafHost: a page of Settings that the current app already has, drawn in the new frame (its title,
  back and look come from the new interface). The page itself keeps its own logic and checks
  (password, passkey, payment, export, deletion); only the look around and under it is new. What a
  page asks for ("open this address", "back", "close") is turned into the new interface's own moves.
-->
<script lang="ts">
	import { authStore } from '@openmates/ui/src/stores/authStore';
	import { isRestrictedSession } from '@openmates/ui/src/stores/pairSessionStore';
	import { serverStatusStore } from '@openmates/ui/src/stores/serverStatusStore';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import type { SvelteComponent } from 'svelte';
	import { PAGES } from '../pages/list';
	import { closePage, openPage } from '../place.svelte';
	import { S } from '../strings';
	import { appAddress, leafAllowed } from './leafRoutes';
	import { leafView } from './leafViews';
	import { rememberTitle } from './leafTitles';

	let { route }: { route: string } = $props();

	type Loaded = typeof SvelteComponent;
	let View = $state<Loaded>();
	let phase = $state<'loading' | 'ready' | 'none' | 'closed'>('loading');

	const person = $derived({
		signedIn: $authStore.isAuthenticated,
		restricted: $isRestrictedSession,
		selfHosted: $serverStatusStore.status?.is_self_hosted ?? false,
		admin: $userProfile.is_admin === true
	});

	/** Only the answer counts: the profile changes often (credits, sync), and the page must not be built anew then. */
	const may = $derived(leafAllowed(route, person));

	$effect(() => {
		const wanted = route;
		if (!may) {
			phase = 'closed';
			return;
		}
		phase = 'loading';
		leafView(wanted).then(
			(found) => {
				if (wanted !== route) return;
				View = found;
				phase = found ? 'ready' : 'none';
			},
			(error) => {
				console.error('[timeline/settings] A page could not be loaded:', error);
				phase = 'none';
			}
		);
	});

	const teamId = $derived(/^teams\/[^/]+\/billing(\/|$)/.test(route) ? route.split('/')[1] : undefined);

	function opens(event: CustomEvent<{ settingsPath?: string; title?: string }>): void {
		const next = event.detail?.settingsPath;
		if (!next) return;
		// The current app's name for the start page of Settings.
		if (next === 'main') return openPage('');
		if (event.detail.title) rememberTitle(next, event.detail.title);
		openPage(next);
	}
</script>

<div class="tl-leaf" data-testid="tl-settings-leaf" data-route={route}>
	{#if phase === 'ready' && View}
		<View
			activeSettingsView={appAddress(route)}
			accountId={undefined}
			{teamId}
			isSelfHosted={person.selfHosted}
			on:openSettings={opens}
			on:navigateBack={() => closePage(PAGES)}
			on:closeSettings={() => closePage(PAGES)}
		/>
	{:else if phase === 'closed' || phase === 'none'}
		<p class="say" data-testid="tl-settings-leaf-none">{S.pageNotHere}</p>
	{/if}
</div>
