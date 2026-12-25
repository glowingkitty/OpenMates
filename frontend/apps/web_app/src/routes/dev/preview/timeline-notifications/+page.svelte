<!--
  Preview of the timeline interface's notices (/dev/timeline, lib/notifications) with invented
  content. `?show=upd,done,ask` raises samples in that order (the last lies in front),
  `&theme=dark`, `&device=laptop`, `&part=evening`; the buttons raise one more. `&card=<chat id>`
  puts that chat's card on the page, as when the timeline shows it; `&call=<chat id>` runs a call in
  that chat, `&drawer=<chat id>` pulls it up as the conversation.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import '../../timeline/lib/core/tokens.css';
	import '../../timeline/lib/shell/shell.css';
	import '../../timeline/lib/timeline/timeline.css';
	import { nav } from '../../timeline/lib/core/nav.svelte';
	import { timeline } from '../../timeline/lib/data/cards.svelte';
	import CardPic from '../../timeline/lib/timeline/CardPic.svelte';
	import NoticeDeck from '../../timeline/lib/notifications/NoticeDeck.svelte';
	import { CARDS, SAMPLES } from './samples';

	const query = page.url.searchParams;
	nav.dark = query.get('theme') === 'dark';
	nav.device = query.get('device') === 'laptop' ? 'laptop' : 'phone';
	nav.dayPart = query.get('part') === 'evening' ? 'evening' : 'day';
	timeline.all = CARDS;
	nav.inCall = query.has('call');
	nav.drawer = query.has('drawer');

	const onPage = CARDS.find((c) => c.id === query.get('card'));
	let held = $state(false);

	onMount(() => {
		const wanted = (query.get('show') ?? '').split(',').filter((k) => k in SAMPLES);
		for (const k of wanted) SAMPLES[k]();
	});
</script>

<div class="tl-root page" class:dark={nav.dark} class:eve={nav.dayPart === 'evening'} class:lap={nav.device === 'laptop'} data-testid="component-preview-canvas" data-preview-ready="true">
	{#if onPage}
		<div class="card" data-testid="tl-card" data-card-id={onPage.id}><CardPic card={onPage} />{onPage.title}</div>
	{/if}
	<p data-testid="where">{nav.open?.kind === 'card' ? `${nav.open.mode} ${nav.open.id}${nav.typing ? ' typing' : ''}` : ''}</p>
	<div class="keys">
		{#each Object.entries(SAMPLES) as [name, raise] (name)}
			<button onclick={raise} data-testid="raise-{name}">{name}</button>
		{/each}
		<button onclick={() => (held = !held)} data-testid="hold">{held ? 'release' : 'hold'}</button>
	</div>
</div>
<NoticeDeck {held} conversationChat={query.get('call') ?? query.get('drawer')} />

<style>
	.page {
		position: fixed;
		inset: 0;
	}
	.card {
		position: absolute;
		top: 260px;
		left: 24px;
		width: 200px;
	}
	.keys {
		position: absolute;
		inset: auto 12px 24px;
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 8px;
	}
	.keys button {
		height: 44px;
		padding: 0 16px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
	}
</style>
