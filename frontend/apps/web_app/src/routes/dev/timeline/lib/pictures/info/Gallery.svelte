<!--
  Gallery of the answer pictures (/dev/timeline/pictures): every template in its four sizes and in
  every colour style, with invented examples (`normal`, `hard`: long words, `tight…`: words that just fit). `?template=flight&style=soft&set=hard` shows a part,
  `?family=berry&ground=dark` the colours of a project.
-->
<script lang="ts">
	import { COLOUR_STYLES, OWN_HUE, type ColourStyle } from './colours';
	import { FAMILY_NAMES, FAMILY_ROLES, familyOf, familyRoleOf, type FamilyName, type FamilyRole } from './families';
	import InfoPicture from './InfoPicture.svelte';
	import type { InfoPicture as Picture } from './types';

	let { query }: { query: URLSearchParams } = $props();

	/** `templates/<name>.examples.ts`: every export is one example. */
	const files = import.meta.glob<Record<string, Picture>>('./templates/*.examples.ts', { eager: true });
	const all = Object.values(files).flatMap((file) => Object.entries(file).map(([set, picture]) => ({ set, picture })));
	const only = $derived(query.get('template'));
	const wanted = $derived(query.get('set'));
	const examples = $derived(all.filter(({ set, picture }) => (!only || picture.template === only) && (!wanted || set.startsWith(wanted))));
	const asked = $derived(COLOUR_STYLES.find((style) => style === query.get('style')));
	let picked = $state<ColourStyle>();
	const style = $derived(picked ?? asked ?? 'colourful');
	let hue = $state(OWN_HUE);
	let pickedFamily = $state<FamilyName | 'mixed'>();
	const family = $derived(pickedFamily === 'mixed' ? undefined : (pickedFamily ?? familyOf(query.get('family'))));
	let pickedGround = $state<FamilyRole | 'varied'>();
	const ground = $derived(pickedGround === 'varied' ? undefined : (pickedGround ?? familyRoleOf(query.get('ground'))));
	const shown = $derived(examples.map(({ set, picture }) => ({ set, picture: ground ? { ...picture, ground } : picture })));
	/** Only the large picture, as wide as the screen. */
	const wide = $derived(query.get('size') === 'large');
</script>

<main data-testid="tl-info-gallery">
	{#if !wide}
		<nav>
			{#each COLOUR_STYLES as name (name)}<button data-testid="tl-info-style-{name}" aria-pressed={style === name} onclick={() => (picked = name)}>{name}</button>{/each}
			<label>One colour <input data-testid="tl-info-hue" type="range" min="0" max="359" bind:value={hue} /></label>
			{#each ['mixed', ...FAMILY_NAMES] as const as name (name)}<button data-testid="tl-info-family-{name}" aria-pressed={(family ?? 'mixed') === name} onclick={() => (pickedFamily = name)}>{name}</button>{/each}
			{#each ['varied', ...FAMILY_ROLES] as const as name (name)}<button data-testid="tl-info-ground-{name}" aria-pressed={(ground ?? 'varied') === name} onclick={() => (pickedGround = name)}>{name} ground</button>{/each}
		</nav>
	{/if}
	{#each shown as { set, picture } (`${picture.template}-${set}`)}
		{#if wide}
			<InfoPicture {picture} size="large" {style} {hue} {family} onOpen={() => {}} />
		{:else}
			<section data-example="{picture.template}-{set}">
				<div>
					<div class="card"><InfoPicture {picture} size="card" {style} {hue} {family} /></div>
					<div class="watch"><InfoPicture {picture} size="watch" {style} {hue} {family} /></div>
				</div>
				<div class="large"><InfoPicture {picture} size="large" {style} {hue} {family} onOpen={() => {}} /></div>
				<div class="wl"><InfoPicture {picture} size="watchLarge" {style} {hue} {family} /></div>
			</section>
		{/if}
	{/each}
</main>

<style>
	main {
		min-height: 100vh;
		background: #0a0c12;
		color: #fff;
	}
	nav {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		padding: 16px;
	}
	button[aria-pressed='true'] {
		outline: 3px solid #fff;
	}
	section {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 24px;
		padding: 16px;
	}
	.card,
	.watch {
		position: relative;
		overflow: hidden;
	}
	.card {
		width: 400px;
		height: 250px;
		border-radius: 20px;
	}
	.watch {
		width: 182px;
		height: 98px;
		margin-top: 18px;
		border-radius: 16px;
	}
	.large {
		width: 390px;
		border-radius: 32px;
	}
	.wl {
		width: 182px;
	}
</style>
