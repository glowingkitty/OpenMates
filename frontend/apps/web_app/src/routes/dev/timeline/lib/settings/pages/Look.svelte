<!-- Look: light or dark, the font and the language (drawing `PG.look`). A choice applies at once. -->
<script lang="ts">
	import { text } from '@repo/ui';
	import { SUPPORTED_LANGUAGES } from '@openmates/ui/src/i18n/languages';
	import { languagePreferenceMode } from '@openmates/ui/src/i18n/setup';
	import { SvelteSet } from 'svelte/reactivity';
	import { locale } from 'svelte-i18n';
	import { setThemeMode, themeMode } from '@openmates/ui/src/stores/theme';
	import { UI_FONT_OPTIONS, uiFont, type UiFont } from '@openmates/ui/src/stores/uiFont';
	import Glyph from '../../core/Glyph.svelte';
	import MiniPage from '../MiniPage.svelte';
	import SettingGroup from '../SettingGroup.svelte';
	import { openPage } from '../place.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { saveFont } from '../save';
	import { S } from '../strings';

	const MODES = [
		{ mode: 'auto', glyph: 'dv2', name: S.look.auto },
		{ mode: 'light', glyph: 'su2', name: S.look.light },
		{ mode: 'dark', glyph: 'mo', name: S.look.dark }
	] as const;
	const FIRST: readonly UiFont[] = ['lexend', 'figtree', 'atkinson'];

	let all = $state(false);
	/** The three of the drawing, and the chosen one when it is another. */
	const fonts = $derived(all ? UI_FONT_OPTIONS : UI_FONT_OPTIONS.filter((f) => FIRST.includes(f.value) || f.value === $uiFont));
	/** Fonts this device has: the app's own, the device's, and each one once it was chosen. Another would show as "Aa" in a wrong font, so only its name stands there. */
	const here = new SvelteSet<UiFont>(['lexend', 'system', 'serif', 'mono', $uiFont]);
	const language = $derived(SUPPORTED_LANGUAGES.find((l) => l.code === $locale)?.name ?? '');

	function choose(font: UiFont): Promise<void> {
		here.add(font);
		return saveFont(font);
	}
</script>

<div class="pv">
	{#if $themeMode !== 'dark'}<MiniPage large />{/if}
	{#if $themeMode !== 'light'}<MiniPage large dark />{/if}
</div>
<div class="sg3" role="group" aria-label={S.cards.look.title}>
	{#each MODES as m (m.mode)}
		<button data-testid="tl-set-theme-{m.mode}" aria-pressed={$themeMode === m.mode} onclick={() => setThemeMode(m.mode, true)}>
			<Glyph name={m.glyph} size={18} />{m.name}
		</button>
	{/each}
</div>

<h2><i class="ci"><Glyph name="ty" size={18} /></i>{S.look.font}</h2>
<div class="fo3">
	{#each fonts as font (font.value)}
		<button
			data-testid="tl-set-font-{font.value}"
			aria-pressed={$uiFont === font.value}
			style:font-family={here.has(font.value) ? font.cssStack : undefined}
			onclick={() => choose(font.value)}
		>
			{#if here.has(font.value)}<b>Aa</b>{/if}{$text(font.labelKey)}
		</button>
	{/each}
</div>
{#if !all}
	<button class="lk3" data-testid="tl-set-fonts-more" onclick={() => (all = true)}>
		<Glyph name="p" size={18} width={2.4} />{S.look.moreFonts(UI_FONT_OPTIONS.length - fonts.length)}
	</button>
{/if}

<SettingGroup heading={S.look.language} glyph="gl">
	<SettingRow
		glyph="gl"
		title={S.look.language}
		value={language}
		note={$languagePreferenceMode === 'auto' ? S.look.likeDevice : undefined}
		testId="tl-set-language"
		onOpen={() => openPage('interface/language')}
	/>
</SettingGroup>

<style>
	.pv {
		display: flex;
		height: 236px;
		margin: 10px 0 14px;
		position: relative;
		border-radius: 24px;
		overflow: hidden;
	}
	/* The line lies above the two halves: each has the colour of a page and would have no edge. */
	.pv::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1px var(--line);
		pointer-events: none;
	}
	:global(.lap) .pv {
		height: 290px;
	}
	.sg3 {
		display: flex;
		padding: 4px;
		border-radius: 24px;
		background: var(--btn);
	}
	.sg3 button {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 7px;
		height: 42px;
		border-radius: 21px;
		color: var(--bi);
		font-weight: 500;
	}
	.sg3 [aria-pressed='true'] {
		background: var(--card);
		color: var(--ink);
		font-weight: 600;
		box-shadow: 0 2px 8px rgb(38 52 110 / 0.16);
	}
	.fo3 {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 10px;
	}
	.fo3 button {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		min-height: 104px;
		padding: 0 6px;
		border-radius: 20px;
		background: var(--card);
		box-shadow: inset 0 0 0 1px var(--line);
		font-size: 14px;
		text-align: center;
	}
	.fo3 b {
		display: block;
		font-size: 35px;
		font-weight: 500;
		line-height: 1.25;
	}
	.fo3 [aria-pressed='true'] {
		box-shadow: inset 0 0 0 3px #4867cd;
	}
	.lk3 {
		display: flex;
		align-items: center;
		gap: 7px;
		height: 46px;
		padding: 0 4px;
		color: var(--bi);
		font-size: 15px;
		font-weight: 600;
	}
</style>
