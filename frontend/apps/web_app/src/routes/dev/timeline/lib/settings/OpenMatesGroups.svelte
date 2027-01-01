<!--
  OpenMatesGroups: the rows about OpenMates itself and the rows of an admin (drawing `more()`).
  A row shows only when this person may open its page.
-->
<script lang="ts">
	import SettingGroup from './SettingGroup.svelte';
	import SettingRow from './SettingRow.svelte';
	import { leafAllowed, type LeafPerson } from './leaf/leafRoutes';
	import { openPage } from './place.svelte';
	import { S } from './strings';

	interface Row {
		id: string;
		glyph: string;
		title: string;
		note?: string;
	}
	let { person }: { person: LeafPerson } = $props();

	const R = S.rows;
	const may = (rows: Row[]): Row[] => rows.filter(({ id }) => leafAllowed(id, person));
	const about = $derived(
		may([
			{ id: 'notifications', glyph: 'be', title: R.notifications },
			{ id: 'pricing', glyph: 'tg2', title: R.prices },
			{ id: 'newsletter', glyph: 'zml', title: R.newsletter },
			{ id: 'support', glyph: 'he', title: R.support },
			{ id: 'developers', glyph: 'cd', title: R.developers, note: R.developersNote },
			{ id: 'report_issue', glyph: 'bg', title: R.report }
		])
	);
	const admins = $derived(
		person.admin
			? may([
					{ id: 'server', glyph: 'sr', title: S.admins.server },
					{ id: 'logs', glyph: 'lg2', title: S.admins.logs }
				])
			: []
	);
</script>

{#snippet group(heading: string, glyph: string, rows: Row[])}
	{#if rows.length}
		<SettingGroup {heading} {glyph}>
			{#each rows as row (row.id)}
				<SettingRow glyph={row.glyph} title={row.title} note={row.note} testId="tl-set-row-{row.id}" onOpen={() => openPage(row.id)} />
			{/each}
		</SettingGroup>
	{/if}
{/snippet}

{@render group(S.openMates, 'sp', about)}
{@render group(S.admins.title, 'sr', admins)}
