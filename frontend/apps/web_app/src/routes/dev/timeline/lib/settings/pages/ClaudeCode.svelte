<!--
  Claude Code: the person's computers on which it answers, with what is really known from them: the
  sign-in only when Claude Code itself reports it, never an account. Disconnecting ends the programs
  there and removes the connection. With no computer left the page with the steps to connect one opens.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { featureAvailabilityStore, initializeFeatureAvailability } from '@openmates/ui/src/stores/appSkillsStore';
	import { AGENTS, agentsOn, disconnectComputer, loadLocalAgents, localAgents } from '../../input/localAgents.svelte';
	import { setModelMode } from '../../input/modelChoice';
	import { openProject } from '../../shell/links';
	import { openPage } from '../place.svelte';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { S } from '../strings';
	import { G } from '../stringsAgents';

	const on = $derived(agentsOn($featureAvailabilityStore));
	const there = $derived(localAgents.choices.filter((choice) => choice.agent === 'claude'));
	const computers = $derived([...new Set(there.map((choice) => choice.computer))].map((name) => ({ name, folders: there.filter((choice) => choice.computer === name) })));
	let ending = $state('');
	let failed = $state('');
	let unread = $state(false);

	onMount(() => {
		void initializeFeatureAvailability();
		loadLocalAgents().catch((error: unknown) => {
			unread = true;
			console.warn('[timeline/settings] reading the connected computers failed', error);
		});
	});

	$effect(() => {
		if (on && localAgents.loaded && computers.length === 0 && ending === '') untrack(() => openPage('ai/own-subscription'));
	});

	async function disconnect(computer: string): Promise<void> {
		ending = computer;
		failed = '';
		try {
			await disconnectComputer(computer);
			if (localAgents.chosen?.computer === computer) await setModelMode('auto');
		} catch (error) {
			failed = computer;
			console.error('[timeline/settings] a computer could not be disconnected:', (error as { code?: unknown } | null)?.code ?? error);
		} finally {
			ending = '';
		}
	}
</script>

{#if !on}
	{#if $featureAvailabilityStore.initialized}<p class="tx">{S.pageNotHere}</p>{/if}
{:else if computers.length === 0}
	<p class="tx" role="status">{unread ? G.own.failed : G.own.looking}</p>
{:else}
	{#each computers as { name, folders } (name)}
		{@const signedIn = folders[0].signedIn}
		<section data-testid="tl-set-computer">
			<h1 class="hx">{G.computer.heading(name)}</h1>
			<SettingGroup>
				<SettingRow glyph="dv2" title={name} note={G.computer.connected} tone="ok" testId="tl-set-computer-connected" />
				{#if signedIn !== undefined}
					<SettingRow
						logo={AGENTS.claude.logo}
						title={signedIn ? G.computer.signedIn : G.computer.signedOut}
						note={signedIn ? G.computer.signedInNote : G.computer.signedOutNote}
						tone={signedIn ? undefined : 'warn'}
						testId="tl-set-computer-sign-in"
					/>
				{/if}
				{#each folders as { sourceId, projectId, folder } (sourceId)}
					<SettingRow glyph="fo" title={G.computer.folder} note={G.computer.folderNote} value={folder} testId="tl-set-computer-folder" onOpen={() => openProject(projectId)} />
				{/each}
			</SettingGroup>
			<SettingGroup heading={G.computer.how} glyph="sh2">
				<SettingRow glyph="sh2" title={G.computer.asks} note={G.computer.asksNote} testId="tl-set-computer-asks" />
				<SettingRow glyph="bolt" title={G.computer.plan} note={G.computer.planNote} testId="tl-set-computer-plan" />
			</SettingGroup>
			<button class="del" disabled={ending !== ''} onclick={() => void disconnect(name)} data-testid="tl-set-computer-disconnect">
				{ending === name ? G.computer.disconnecting : G.computer.disconnect}
			</button>
			{#if failed === name}<p class="tx bad" role="alert" data-testid="tl-set-computer-error">{G.computer.failed}</p>{/if}
		</section>
	{/each}
{/if}

<style>
	.del {
		margin-top: 14px;
	}
	.del:disabled {
		opacity: 0.6;
	}
</style>
