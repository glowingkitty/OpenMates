<!-- /docs/apps/<app>: what one app can do, what it costs and who provides the data. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import AppHero from '$lib/docs/AppHero.svelte';
	import Bubble from '$lib/docs/Bubble.svelte';
	import { commit, repository } from '$lib/docs/data';
	import Icon from '$lib/docs/Icon.svelte';
	import InCode from '$lib/docs/InCode.svelte';
	import { askServer, offered } from '$lib/docs/live.svelte';
	import Rows from '$lib/docs/Rows.svelte';
	import Seo from '$lib/docs/Seo.svelte';
	import type { App, Item } from '$lib/docs/types';

	let { data }: { data: { app: App } } = $props();
	const app = $derived(offered().find((entry) => entry.id === data.app.id));
	onMount(askServer);

	const skills = $derived<Item[]>((app?.skills ?? []).map((skill) => ({ title: skill.name, text: skill.what, value: skill.price, href: `/docs/apps/${data.app.id}/${skill.id}` })));
	const questions = $derived((app?.skills ?? []).flatMap((skill) => skill.questions.slice(0, 2)).slice(0, 4));
	const companies = $derived([...new Set((app?.skills ?? []).flatMap((skill) => skill.companies))]);
	const good = $derived.by<Item[]>(() => {
		const free = (app?.skills ?? []).filter((skill) => skill.free);
		const all = free.length === app?.skills.length;
		return [
			{ title: free.length ? (all ? 'Works without an account' : 'Partly without an account') : 'You need an account', text: free.length && !all ? free.map((skill) => skill.name).join(', ') : '', icon: 'user' },
			...(companies.length ? [{ title: 'Data and models from', text: companies.join(', '), icon: 'provider' }] : [])
		];
	});
</script>

<Seo title={data.app.name} description={data.app.what} path="/docs/apps/{data.app.id}" />
<AppHero app={data.app.id} icon={data.app.icon} />
<h1>{data.app.name}</h1>
<p>{data.app.what}</p>
{#if app}
	<h2 id="skills"><Icon name="skill" size={22} />What it can do</h2>
	<Rows items={skills} />
	{#if questions.length}
		<h2 id="ask"><Icon name="chat" size={22} />Just ask</h2>
		<div class="asks">{#each questions as question (question)}<Bubble mine>{question}</Bubble>{/each}</div>
	{/if}
	<h2 id="good"><Icon name="user" size={22} />Good to know</h2>
	<Rows items={good} />
{:else}
	<p>This server does not offer this app.</p>
{/if}
<InCode links={[{ title: 'The app and its skills', href: `${repository}/blob/${commit}/backend/apps/${data.app.id}/app.yml`, path: `backend/apps/${data.app.id}/app.yml` }]} />

<style>
	.asks {
		display: grid;
		justify-items: end;
		gap: 11px;
		padding-right: 10px;
	}
</style>
