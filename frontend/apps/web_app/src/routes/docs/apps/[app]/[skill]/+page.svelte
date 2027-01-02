<!-- /docs/apps/<app>/<skill>: what one skill does, how to ask for it, what it costs and one line of code. -->
<script lang="ts">
	import AppHero from '$lib/docs/AppHero.svelte';
	import Bubble from '$lib/docs/Bubble.svelte';
	import CodeBlock from '$lib/docs/CodeBlock.svelte';
	import { commit, repository } from '$lib/docs/data';
	import Icon from '$lib/docs/Icon.svelte';
	import InCode from '$lib/docs/InCode.svelte';
	import Rows from '$lib/docs/Rows.svelte';
	import Seo from '$lib/docs/Seo.svelte';
	import type { App, Item, Skill } from '$lib/docs/types';

	let { data }: { data: { app: App; skill: Skill } } = $props();
	const { app, skill } = $derived(data);
	const camel = (name: string) => name.replace(/[-_](\w)/g, (_, letter) => letter.toUpperCase());
	const code = $derived(`await om.apps.${camel(app.id)}.${camel(skill.id)}(${skill.example && Object.keys(skill.example).length ? JSON.stringify(skill.example, null, 2).replace(/"(\w+)":/g, '$1:') : '{ … }'});`);
	const prices = $derived<Item[]>(skill.models.length > 1 ? skill.models.map((model) => ({ title: model.name, text: '', value: model.price, icon: 'ai' })) : [{ title: skill.models[0]?.name ?? 'Price', text: '', value: skill.models[0]?.price ?? skill.price, icon: 'coins' }]);
	const tokens = $derived(skill.models.some((model) => model.price.includes(' words')));
	const links = $derived([
		{ title: 'The skill and its fields', href: `${repository}/blob/${commit}/backend/apps/${app.id}/app.yml`, path: `backend/apps/${app.id}/app.yml` },
		...(skill.source ? [{ title: 'How it is made', href: `${repository}/blob/${commit}/${skill.source}`, path: skill.source }] : []),
		...(skill.models.length ? [{ title: 'Prices of the models', href: `${repository}/tree/${commit}/backend/providers`, path: 'backend/providers' }] : [])
	]);
</script>

<Seo title="{app.name}: {skill.name}" description={skill.what || app.what} path="/docs/apps/{app.id}/{skill.id}" />
<AppHero app={app.id} icon={app.icon} />
<h1>{skill.name}</h1>
{#if skill.what}<p>{skill.what}</p>{/if}
<!-- The text stands behind the # and never reaches a server; #new-message only fills the field and never sends. The space at the end marks a sentence to finish. -->
<a class="big" href="/#new-message={encodeURIComponent(`${skill.start} `)}" data-testid="docs-try"><Icon name="chat" size={21} />Try it in OpenMates</a>
{#if skill.questions.length}
	<h2 id="ask"><Icon name="chat" size={22} />Ask for it like this</h2>
	<div class="asks">{#each skill.questions as question (question)}<Bubble mine>{question}</Bubble>{/each}</div>
{/if}
{#if skill.price}
	<h2 id="price"><Icon name="coins" size={22} />What it costs</h2>
	{#if app.id === 'ai' && skill.id === 'ask'}
		<p>It depends on the model. <a href="/docs/models">Compare all models</a></p>
	{:else if skill.price === 'by use'}
		<p>It depends on how much there is to do. The usage page shows the credits.</p>
	{:else}
		<Rows items={prices} />
		{#if tokens}<p class="small">About how many words it writes.</p>{/if}
		{#if skill.models.length > 1}<p class="small">OpenMates picks a model that fits. You can also choose one.</p>{/if}
	{/if}
{/if}
<h2 id="code"><Icon name="coding" size={22} />In your own code</h2>
<CodeBlock parts={[code]} shell={false} />
<p class="small"><a href="/docs/dev/js">JavaScript</a>, <a href="/docs/dev/python">Python</a>, <a href="/docs/dev/rest">REST</a>. {skill.free ? 'It works without an account.' : 'You need an account and a key.'}</p>
<InCode {links} />

<style>
	.asks {
		display: grid;
		justify-items: end;
		gap: 11px;
		padding-right: 10px;
	}
	.small {
		color: var(--mut);
		font-size: 15px;
		line-height: 1.45;
	}
</style>
