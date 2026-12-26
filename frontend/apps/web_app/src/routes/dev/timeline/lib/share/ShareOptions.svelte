<!--
  ShareOptions: the rows of the share sheet (how long the link works, password, private details)
  and the page each of them opens inside the sheet. Only sets the terms; nothing is shared here.
-->
<script lang="ts" module>
	export type OptionPage = 'duration' | 'password' | 'private';
</script>

<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { PASSWORD_LENGTH, type ShareTerms } from './links';
	import ShareIcon, { type ShareIconName } from './ShareIcon.svelte';
	import { DURATIONS, durationWords, type ShareWords } from './words';

	let {
		terms = $bindable(),
		page = $bindable(),
		withPrivate,
		language,
		words
	}: {
		terms: ShareTerms;
		page: OptionPage | undefined;
		/** Only a chat has private details that can be shown. */
		withPrivate: boolean;
		language: string | null | undefined;
		words: ShareWords;
	} = $props();

	const rows = $derived<{ id: OptionPage; icon: ShareIconName; label: string; value: string }[]>([
		{ id: 'duration', icon: 'time', label: words.validFor, value: durationWords(terms.duration, language) },
		{ id: 'password', icon: 'password', label: words.passwordRow, value: terms.password ? words.passwordSet : words.none },
		...(withPrivate ? [{ id: 'private' as const, icon: 'anonym' as const, label: words.privateDetails, value: terms.showPrivate ? words.shown : words.hidden }] : [])
	]);
</script>

{#snippet choice(label: string, help: string, on: boolean, choose: () => void, testid: string)}
	<button class="choice" class:on role="radio" aria-checked={on} data-testid={testid} onclick={choose}>
		<span>{label}{#if help}<small>{help}</small>{/if}</span>
		{#if on}<Glyph name="ck" size={20} />{/if}
	</button>
{/snippet}

{#if page === 'duration'}
	<div class="choices" role="radiogroup" aria-label={words.validFor} data-testid="tl-share-durations">
		{#each DURATIONS as seconds (seconds)}
			{@render choice(durationWords(seconds, language), '', terms.duration === seconds, () => ((terms = { ...terms, duration: seconds }), (page = undefined)), `tl-share-duration-${seconds}`)}
		{/each}
	</div>
{:else if page === 'password'}
	<form
		data-testid="tl-share-password-form" onsubmit={(e) => {
			e.preventDefault();
			page = undefined;
		}}
	>
		<label for="tl-share-password">{words.passwordHelp}</label>
		<input
			id="tl-share-password"
			data-testid="tl-share-password"
			type="text"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			maxlength={PASSWORD_LENGTH}
			value={terms.password}
			oninput={(e) => (terms = { ...terms, password: e.currentTarget.value })}
		/>
	</form>
{:else if page === 'private'}
	<div class="choices" role="radiogroup" aria-label={words.privateDetails}>
		{@render choice(words.hidden, words.hiddenHelp, !terms.showPrivate, () => (terms = { ...terms, showPrivate: false }), 'tl-share-private-hidden')}
		{@render choice(words.shown, words.shownHelp, terms.showPrivate, () => (terms = { ...terms, showPrivate: true }), 'tl-share-private-shown')}
	</div>
{:else}
	<div class="rows">
		{#each rows as row (row.id)}
			<button class="row" data-testid="tl-share-row-{row.id}" onclick={() => (page = row.id)}>
				<span class="ic"><ShareIcon name={row.icon} /></span>
				<span class="lb">{row.label}</span>
				<span class="vl">{row.value}</span>
				<span class="ar"><Glyph name="cr" size={17} /></span>
			</button>
		{/each}
	</div>
{/if}

<style>
	.rows {
		margin-top: -4px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 13px;
		width: 100%;
		padding: 14px 2px;
		font-size: 16.5px;
	}
	.row + .row {
		border-top: 1px solid var(--line);
	}
	.ic {
		color: var(--bi);
	}
	.lb {
		flex: 1;
		font-weight: 500;
	}
	.vl,
	.ar {
		color: var(--mut);
	}
	.choices {
		display: grid;
		gap: 10px;
	}
	.choice {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		width: 100%;
		min-height: 52px;
		padding: 13px 16px;
		border-radius: 18px;
		box-shadow: inset 0 0 0 1.5px var(--line);
		font-size: 16.5px;
		font-weight: 600;
	}
	.choice.on {
		background: var(--btn);
		box-shadow: inset 0 0 0 2.5px var(--main-a);
		color: var(--ink);
	}
	/* A long line beside it must not make the check mark small. */
	.choice :global(svg) {
		flex: none;
	}
	small {
		display: block;
		margin-top: 3px;
		font-size: 15px;
		font-weight: 400;
		line-height: 1.45;
		color: var(--mut);
	}
	form {
		display: grid;
		gap: 12px;
	}
	label {
		font-size: 15px;
		line-height: 1.45;
		color: var(--mut);
	}
	input {
		width: 100%;
		height: 56px;
		margin: 0;
		padding: 0 18px;
		border: 0;
		border-radius: 18px;
		background: var(--btn);
		color: var(--ink);
		font: 500 18px/1.2 var(--tl-font);
	}
</style>
