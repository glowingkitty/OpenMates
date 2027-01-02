<!-- Apps: the apps this account can use (drawing `PG.apps`); one opens its page in the current app. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { text } from '@repo/ui';
	import { discoverableApps, initializeFeatureAvailability, initializeUserAvailableSkills } from '@openmates/ui/src/stores/appSkillsStore';
	import type { AppMetadata } from '@openmates/ui/src/types/apps';
	import AppIcon from '../AppIcon.svelte';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { openAppPage } from '../appPage';
	import { A } from '../stringsAccount';

	const name = (app: AppMetadata): string => (app.name_translation_key ? $text(app.name_translation_key) : (app.name ?? app.id));
	/** AI has its own page, as in the current app. */
	const apps = $derived(
		Object.values($discoverableApps)
			.filter((app) => app.id !== 'ai')
			.map((app) => ({ app, name: name(app) }))
			.sort((a, b) => a.name.localeCompare(b.name))
	);

	onMount(() => {
		void initializeFeatureAvailability();
		void initializeUserAvailableSkills();
	});
</script>

<h1 class="hx">{A.apps.title}</h1>
<div class="apg">
	{#each apps as { app, name } (app.id)}
		<button data-testid="tl-set-app" data-app={app.id} onclick={() => openAppPage(`apps/${app.id}`)}><AppIcon {app} />{name}</button>
	{/each}
</div>
<SettingGroup>
	<SettingRow glyph="lk" title={A.apps.accounts} testId="tl-set-accounts" onOpen={() => openAppPage('account/connected-accounts')} />
	<SettingRow glyph="gr4" title={A.apps.all} testId="tl-set-apps-all" onOpen={() => openAppPage('apps/all')} />
</SettingGroup>

<style>
	.apg {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 16px 10px;
		margin-bottom: 22px;
	}
	.apg button {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 7px;
		min-width: 0;
		font-size: 14px;
		text-align: center;
		overflow-wrap: anywhere;
	}
	@media (min-width: 700px) {
		.apg {
			grid-template-columns: repeat(5, minmax(0, 1fr));
		}
	}
</style>
