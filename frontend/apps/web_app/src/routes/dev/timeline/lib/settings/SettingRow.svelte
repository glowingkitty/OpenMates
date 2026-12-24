<!--
  SettingRow: one quiet row of Settings (drawing `Sr`, class `.sr`): icon, name, an optional line
  below it, then its value and an arrow, or a switch.
  A row opens a page (`onOpen`) or holds a switch (`checked` with `onSwitch`). The switch shows the
  stored value: it moves only when `onSwitch` has saved, and a failure is said below the name.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { S } from './strings';

	interface Props {
		glyph: string;
		title: string;
		/** Line below the name. */
		note?: string;
		/** Real value at the right; left out when it is not known. */
		value?: string;
		testId: string;
		onOpen?: () => void;
		checked?: boolean;
		onSwitch?: (on: boolean) => Promise<void> | void;
	}
	let { glyph, title, note, value, testId, onOpen, checked, onSwitch }: Props = $props();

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
	<i><Glyph name={glyph} size={21} /></i>
	<span>
		<b>{title}</b>
		{#if failed}<small class="bad" role="alert">{S.notSaved}</small>
		{:else if note}<small>{note}</small>{/if}
	</span>
{/snippet}

{#if onSwitch}
	<label class="sr" data-testid={testId}>
		{@render words()}
		<input type="checkbox" role="switch" data-testid="{testId}-switch" {checked} disabled={saving} onchange={change} />
	</label>
{:else}
	<button class="sr" data-testid={testId} onclick={onOpen}>
		{@render words()}
		{#if value}<em>{value}</em>{/if}
		<Glyph name="ri" size={17} />
	</button>
{/if}
