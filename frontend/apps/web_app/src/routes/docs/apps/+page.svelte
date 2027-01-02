<!-- /docs/apps: every app this server offers, with a search and one filter. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import AppDot from '$lib/docs/AppDot.svelte';
	import { commit, repository } from '$lib/docs/data';
	import Icon from '$lib/docs/Icon.svelte';
	import InCode from '$lib/docs/InCode.svelte';
	import { askServer, offered } from '$lib/docs/live.svelte';
	import Seo from '$lib/docs/Seo.svelte';

	let words = $state('');
	let free = $state(false);
	onMount(askServer);

	const shown = $derived.by(() => {
		const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
		return offered().filter((app) => {
			if (free && !app.skills.some((skill) => skill.free)) return false;
			const text = [app.name, app.what, ...app.skills.flatMap((skill) => [skill.name, skill.what, ...skill.questions])].join(' ').toLowerCase();
			return wanted.every((word) => text.includes(word));
		});
	});
</script>

<Seo title="Apps and prices" description="Everything OpenMates can do, and what it costs." path="/docs/apps" />
<h1>Apps and prices</h1>
<p class="intro">Everything OpenMates can do, and what it costs.</p>
<label class="search"><Icon name="search" size={20} /><input type="search" placeholder="What do you want to do?" aria-label="What do you want to do?" bind:value={words} data-testid="docs-apps-search" /></label>
<div class="chips">
	<button class="chip" type="button" aria-pressed={!free} onclick={() => (free = false)}>All</button>
	<button class="chip" type="button" aria-pressed={free} onclick={() => (free = true)} data-testid="docs-apps-free">Without an account</button>
</div>
<a class="models" href="/docs/models" data-testid="docs-models"><span><Icon name="ai" size={28} /></span><b>AI models<small>Every answer needs one. Compare their prices</small></b><i class="go"><Icon name="back" size={19} /></i></a>
<h2 id="apps"><Icon name="app" size={22} />Apps</h2>
<ul>
	{#each shown as app (app.id)}
		<li><a href="/docs/apps/{app.id}" data-testid="docs-app" data-app={app.id}><AppDot app={app.id} icon={app.icon} /><span>{app.name}<small>{app.what.replace(/\.$/, '')}</small></span><i class="go"><Icon name="back" size={18} /></i></a></li>
	{:else}<li class="none">Nothing found.</li>{/each}
</ul>
<InCode links={[{ title: 'Every app and its prices', href: `${repository}/tree/${commit}/backend/apps`, path: 'backend/apps' }]} />

<style>
	.intro {
		margin-top: -8px;
	}
	.search {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 13px 18px;
		border-radius: 99px;
		background: var(--card);
		color: var(--mut);
		box-shadow: var(--sh);
	}
	.search:focus-within {
		outline: 3px solid #4867cd;
	}
	/* The app's own look of a field, also on hover and focus, would draw a second one inside the search. */
	.search input {
		all: unset;
		flex: 1;
		min-width: 0;
		border: 0 !important;
		background: none !important;
		box-shadow: none !important;
		color: var(--ink);
		font-size: 16.5px;
		line-height: 1.4;
	}
	.chips {
		display: flex;
		gap: 9px;
	}
	.models {
		display: flex;
		align-items: center;
		gap: 15px;
		padding: 17px;
		border-radius: 24px;
		background: var(--p1);
	}
	.models > span {
		display: grid;
		place-items: center;
		flex: none;
		width: 52px;
		height: 52px;
		border-radius: 50%;
		background: linear-gradient(150deg, #4867cd, #6f95f5);
		color: #fff;
		line-height: 0;
	}
	.models b {
		flex: 1;
		color: var(--ink);
		font-size: 19px;
		line-height: 1.3;
	}
	ul {
		margin-top: -6px;
	}
	li a {
		display: flex;
		align-items: center;
		gap: 15px;
		padding: 13px 0;
		border-bottom: 1px solid var(--line);
	}
	li span {
		flex: 1;
		color: var(--ink);
		font-weight: 600;
		font-size: 17px;
		line-height: 1.3;
	}
	small {
		display: block;
		color: var(--mut);
		font-weight: 400;
		font-size: 15px;
	}
	.go {
		color: var(--mut);
		line-height: 0;
		transform: scaleX(-1);
	}
	.none {
		padding: 13px 0;
		color: var(--mut);
	}
</style>
