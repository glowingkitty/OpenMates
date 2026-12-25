<!--
  Frame: the first drawing of /dev/timeline. The top bar, the line on the left and the three
  buttons stand here before any code for chats, network or sign-in is loaded, at exactly the
  places the interface puts them, so nothing moves when it takes over. It may only import small
  files without data. A button that is pressed this early is handed to `onpress` and works as
  soon as the real one is there; the microphone is left out, because it never starts by itself.
  Somebody who was never here (stranger.ts) gets the first screen, so only what both have is drawn:
  the profile button and the three buttons, where the first screen has them.
-->
<script lang="ts">
	import { getLastAuthMethod } from '@openmates/ui/src/utils/lastAuthMethod';
	import Glyph from '../core/Glyph.svelte';
	import type { DayPart } from '../core/nav.svelte';
	import { usualDayPart } from '../data/usualHours';
	import { S as BAR } from '../input/strings';
	import { S as SETTINGS } from '../settings/strings';
	import { isStranger } from './stranger';
	import { ALL_PROJECTS, VIEW_ITEMS } from './views';
	import './shell.css';
	import '../timeline/timeline.css';
	import '../input/bar.css';

	let { onpress }: { onpress: (testid: string) => void } = $props();

	const T = SETTINGS.topBar;
	const query = new URLSearchParams(window.location.search);
	const view = query.get('view') ?? 'timeline';
	const part = (query.get('day') as DayPart | null) ?? usualDayPart(new Date());
	const wanted = query.get('theme') ?? document.documentElement.dataset.theme;
	const dark = wanted === 'dark' || part === 'evening' || part === 'night' || part === 'awake';
	const stranger = view === 'timeline' && isStranger();
	const item = VIEW_ITEMS.find((v) => v.view === view);
	/** An opened card or summary brings its own header; a field or a call replaces the buttons. */
	const header = !query.has('card') && !query.has('summary');
	const buttons = query.get('typing') !== '1' && query.get('call') !== '1';

	/** The handle opens the conversation, which needs an account. Who never signed in here never sees it. */
	const handle = getLastAuthMethod() !== null;

	let width = $state(window.innerWidth);
	const lap = $derived(width >= 700);
	let below = $state(0);
	let name = $state(0);
</script>

<svelte:window bind:innerWidth={width} />

<div
	class="tl-root tl"
	class:phone={!lap}
	class:lap
	class:dark
	class:stranger
	class:eve={part === 'evening'}
	data-theme={dark ? 'dark' : undefined}
	data-testid="tl-frame"
	aria-busy="true"
>
	{#if header}
		<header class="top" data-testid="tl-frame-top">
			{#if item || view === 'months'}
				<button class="rb" class:l={lap} aria-label={T.views} data-testid="tl-frame-menu" onclick={() => onpress('tl-menu')}>
					<Glyph name={(item ?? VIEW_ITEMS[0]).glyph} size={22} />
					{#if lap}<span>{(item ?? VIEW_ITEMS[0]).label}</span>{/if}
				</button>
			{:else}
				<button class="rb" aria-label={T.back} onclick={() => onpress('tl-back')}><Glyph name="ba" size={22} /></button>
			{/if}
			{#if view === 'timeline'}
				<div class="names" style:--half="{name / 2}px">
					{#if !query.has('project')}
						<div bind:offsetWidth={name} style:transform="translateX(-{name / 2}px)">
							<button tabindex="-1" aria-pressed="true" data-testid="tl-frame-name">
								<span class="hi"><Glyph name="al" size={21} /></span><span class="nm">{ALL_PROJECTS}</span>
							</button>
						</div>
					{/if}
				</div>
			{:else if item}
				<div class="ttl"><Glyph name={item.glyph} size={21} />{item.label}</div>
			{/if}
			<button class="rb pr" aria-label={T.settings} data-testid="tl-frame-profile" onclick={() => onpress('tl-profile')}>
				<span class="face"></span>
			</button>
		</header>
	{/if}

	<main class="stage">
		{#if view === 'timeline' && header}
			<div class="tlwrap"><div class="rail" style:--below="{below}px" data-testid="tl-frame-line"></div></div>
		{/if}
	</main>

	<div class="bottom" bind:offsetHeight={below}>
		{#if buttons}
			{#if handle}<span class="pull"><i></i></span>{/if}
			<div class="foot">
				<div class="bar" data-testid="tl-frame-bar">
					<button class="b" aria-label={BAR.type} data-testid="tl-frame-type" onclick={() => onpress('tl-type')}>
						<Glyph name="k" size={28} />
					</button>
					<button class="b call" aria-label={BAR.mic} aria-disabled="true" data-testid="tl-frame-mic">
						<Glyph name="m" size={40} width={2.2} />
					</button>
					<button class="b" aria-label={BAR.add} data-testid="tl-frame-plus" onclick={() => onpress('tl-plus')}>
						<Glyph name="p" size={29} />
					</button>
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	/* Hidden, not left out: so the rest stands where it will stay. */
	.stranger .top > :not(.pr),
	.stranger .tlwrap {
		visibility: hidden;
	}
	.stranger .top {
		background: none;
	}
	/* As first/FirstScreen.svelte sets them above the line with the terms. */
	.stranger > .bottom {
		margin-bottom: 40px;
	}
	@media (min-width: 700px) {
		.stranger > .bottom {
			margin-bottom: 20px;
		}
	}
	/* The place of the account's picture (settings/ProfilePicture.svelte), before the account is known. */
	.face {
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: linear-gradient(135deg, var(--tl-rail-on), var(--main-b));
	}
</style>
