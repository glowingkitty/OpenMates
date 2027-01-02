<!--
  TryPrivate: the phone page "Try it: type a private detail". The words are looked at by the app's own check
  in this page; nothing typed here is sent anywhere. Finds are marked in the field where they stand, and the
  bubble shows what would leave the device. The name model is not loaded unless `names` is set, and then
  only after the first key press.
-->
<script lang="ts">
	import Icon from '../Icon.svelte';
	import { coveredKinds, findPrivate, type Found } from './detect';
	import Marked from './Marked.svelte';
	import { S } from './strings';

	let { names = false }: { names?: boolean } = $props();

	let text = $state(S.startText);
	let typed = $state(false);
	let found = $state<Found | null>(null);
	let round = 0;

	$effect(() => {
		const words = text;
		const withNames = names && typed;
		const mine = ++round;
		findPrivate(words, { names: withNames }).then((result) => {
			if (mine === round) found = result;
		});
	});

	const kinds = $derived(coveredKinds(names && typed));
</script>

<section class="try" aria-label={S.title}>
	<div class="field">
		<div class="back" aria-hidden="true"><Marked {text} parts={found?.parts ?? []} look="found" />{'\n'}</div>
		<textarea
			data-testid="try-field"
			aria-label={S.field}
			spellcheck="false"
			autocomplete="off"
			bind:value={text}
			oninput={() => (typed = true)}
		></textarea>
	</div>

	<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M12 3v17M5 13l7 7 7-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>

	<div class="sent" data-testid="try-sent" aria-live="polite">
		{#if found && found.matches.length === 0}<span class="none">{S.nothingFound}</span>{/if}
		<Marked text={found?.sent ?? text} parts={found?.parts ?? []} look="placeholder" />
	</div>
	<p class="leaves">{S.leaves}</p>

	<ul class="kinds" data-testid="try-kinds" aria-label={S.kindsTitle}>
		{#each kinds as kind (kind.id)}
			<li data-testid="try-kind-{kind.id}"><Icon name={kind.icon} size={28} /><span>{S.kinds[kind.id]}</span></li>
		{/each}
	</ul>

	<p class="warn"><Icon name="warning" size={22} /><span>{S.canMiss}</span></p>
	<p class="nosend" data-testid="try-nothing-sent">{S.nothingSent}</p>
</section>

<style>
	.try {
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 520px;
		color: var(--ink);
	}
	/* The words and their marks lie under a see-through field, with the same font and wrapping. */
	.field {
		display: grid;
		background: var(--field);
		border-radius: 16px;
		font-size: 18px;
		line-height: 1.6;
	}
	.back,
	textarea {
		grid-area: 1 / 1;
		margin: 0;
		padding: 16px;
		border: 0;
		font: inherit;
		white-space: pre-wrap;
		overflow-wrap: break-word;
	}
	.back {
		pointer-events: none;
	}
	textarea {
		resize: none;
		overflow: hidden;
		background: transparent;
		color: transparent;
		caret-color: var(--ink);
		min-width: 0;
	}
	.sent {
		background: var(--me);
		border-radius: 16px;
		padding: 16px;
		font-size: 18px;
		line-height: 1.6;
	}
	.kinds {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
		text-align: center;
	}
	.kinds li {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		padding: 12px 4px;
		border-radius: 14px;
		background: var(--field);
		font-size: 14px;
	}
	.leaves,
	.warn,
	.nosend {
		margin: 0;
	}
</style>
