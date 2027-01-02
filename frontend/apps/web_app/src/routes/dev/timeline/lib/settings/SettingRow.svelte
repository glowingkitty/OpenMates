<!--
  SettingRow: one quiet row of Settings (drawing `Sr`, class `.sr`): icon, name, an optional line
  below it, then its value and an arrow, or a switch.
  A row opens a page (`onOpen`), holds a switch (`checked` with `onSwitch`), is one of several
  choices (`chosen` with `onOpen`), or only tells something (none of them). The switch shows the
  stored value: it moves only when `onSwitch` has saved, and a failure is said below the name.
  figma-visual-proof: not-required (built from the design approved by the owner; compared with the pictures of the browser test)
-->
<script lang="ts">
	import { getProviderIconUrl } from '@openmates/ui/src/data/providerIcons';
	import Glyph from '../core/Glyph.svelte';
	import { S } from './strings';

	interface Props {
		glyph?: string;
		/** File of a provider's logo in place of the icon. */
		logo?: string;
		title: string;
		/** Line below the name. */
		note?: string;
		/** Colour of that line: something is ready, or needs the person. */
		tone?: 'ok' | 'warn';
		/** Real value at the right; left out when it is not known. */
		value?: string;
		testId: string;
		onOpen?: () => void;
		/** One of several choices: whether it is the chosen one. */
		chosen?: boolean;
		disabled?: boolean;
		checked?: boolean;
		onSwitch?: (on: boolean) => Promise<void> | void;
	}
	let { glyph, logo, title, note, tone, value, testId, onOpen, chosen, disabled, checked, onSwitch }: Props = $props();

	let saving = $state(false);
	let failed = $state(false);

	async function change(event: Event & { currentTarget: HTMLInputElement }): Promise<void> {
		const input = event.currentTarget;
		const wanted = input.checked;
		input.checked = !wanted;
		saving = true;
		failed = false;
		try {
			await onSwitch?.(wanted);
		} catch (error) {
			failed = true;
			console.error(`[timeline/settings] "${title}" could not be saved:`, error);
		} finally {
			saving = false;
			input.checked = checked ?? false;
		}
	}
</script>

{#snippet words()}
	<i>{#if logo}<img src={getProviderIconUrl(logo)} alt="" />{:else if glyph}<Glyph name={glyph} size={21} />{/if}</i>
	<span>
		<b>{title}</b>
		{#if failed}<small class="bad" role="alert">{S.notSaved}</small>
		{:else if note}<small class={tone}>{note}</small>{/if}
	</span>
{/snippet}

{#if onSwitch}
	<label class="sr" data-testid={testId}>
		{@render words()}
		<input type="checkbox" role="switch" data-testid="{testId}-switch" {checked} disabled={saving} onchange={change} />
	</label>
{:else if onOpen}
	<button class="sr" data-testid={testId} onclick={onOpen} aria-pressed={chosen} {disabled}>
		{@render words()}
		{#if value}<em>{value}</em>{/if}
		{#if chosen === undefined}<Glyph name="ri" size={17} />{:else if chosen}<Glyph name="ck" size={20} width={2.8} />{/if}
	</button>
{:else}
	<div class="sr told" data-testid={testId}>
		{@render words()}
		{#if value}<em>{value}</em>{/if}
	</div>
{/if}

<style>
	img {
		display: block;
		width: 26px;
		height: 26px;
		box-sizing: border-box;
		padding: 3px;
		border-radius: 8px;
		background: white;
		object-fit: contain;
	}
	.told {
		cursor: default;
	}
	[aria-pressed='true'] {
		background: var(--btn);
	}
	.sr[aria-pressed='true'] > :global(svg) {
		color: var(--bi);
		opacity: 1;
	}
	.sr small.ok {
		color: #13734a;
	}
	.sr small.warn {
		color: #8f3a05;
	}
	:global(.dark) .sr small.ok {
		color: #7fd6a8;
	}
	:global(.dark) .sr small.warn {
		color: #ffb787;
	}
</style>
