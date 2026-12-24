<!--
  ModelMenu: model choice above the text field (prototype `.mm`, picture "model"). Auto,
  Fast and Thorough map onto the existing model selection (modelChoice.ts); "Choose a
  model" opens the full list with prices from the existing model data.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import ModelBars from './ModelBars.svelte';
	import { input, showToast } from './inputState.svelte';
	import { setModelMode, type PresetMode } from './modelChoice';
	import { S } from './strings';

	const rows: { mode: PresetMode | 'chosen'; t: readonly [string, string]; bars: number }[] = [
		{ mode: 'auto', t: S.model.auto, bars: 0 },
		{ mode: 'fast', t: S.model.fast, bars: 1 },
		{ mode: 'thorough', t: S.model.thorough, bars: 3 },
		{ mode: 'chosen', t: S.model.choose, bars: 9 }
	];

	async function pick(mode: PresetMode | 'chosen'): Promise<void> {
		if (mode === 'chosen') {
			input.modelListOpen = true;
			input.modelOpen = false;
			return;
		}
		try {
			await setModelMode(mode);
			input.model = mode;
		} catch (err) {
			showToast(err instanceof Error ? err.message : String(err), true);
		}
		input.modelOpen = false;
	}
</script>

<div class="mm" data-testid="tl-model-menu">
	{#each rows as r (r.mode)}
		<button
			aria-pressed={input.model === r.mode}
			onclick={() => pick(r.mode)}
			data-testid="tl-model-{r.mode}"
		>
			{#if r.bars === 0}
				<i class="aic"><Glyph name="sp" size={21} /></i>
			{:else if r.bars === 9}
				<i class="aic"><Glyph name="li" size={21} width={2.2} /></i>
			{:else}
				<ModelBars n={r.bars} />
			{/if}
			<span><b>{r.t[0]}</b><small>{r.t[1]}</small></span>
			{#if input.model === r.mode}<Glyph name="ck" size={20} width={2.8} />{/if}
		</button>
	{/each}
</div>

<style>
	.mm {
		background: var(--card);
		border-radius: 26px;
		box-shadow: var(--sh);
		padding: 8px;
		margin: 0 12px 10px;
		position: relative;
		z-index: 23;
	}
	:global(.lap) .mm {
		width: 420px;
		margin: 0 auto 10px;
	}
	.mm button {
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		padding: 10px 14px;
		border-radius: 18px;
		font-size: 16.5px;
	}
	.mm button span {
		flex: 1;
	}
	[aria-pressed='true'] {
		background: var(--btn);
		color: var(--bi);
	}
	b {
		display: block;
		font-weight: 600;
	}
	small {
		font-size: 14px;
		color: var(--mut);
	}
	.aic {
		width: 30px;
		height: 30px;
		display: grid;
		place-items: center;
		flex: none;
		color: var(--bi);
	}
</style>
