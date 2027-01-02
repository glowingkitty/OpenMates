<!-- Language: like the device, or one of the app's languages. Applies at once; the choice is saved. -->
<script lang="ts">
	import { SUPPORTED_LANGUAGES } from '@openmates/ui/src/i18n/languages';
	import { languagePreferenceMode } from '@openmates/ui/src/i18n/setup';
	import { locale } from 'svelte-i18n';
	import Glyph from '../../core/Glyph.svelte';
	import { saveLanguage } from '../save';
	import { S } from '../strings';

	let saving = $state(false);
	let failed = $state(false);
	const chosen = $derived($languagePreferenceMode === 'auto' ? 'auto' : $locale);
	const choices = [{ code: 'auto', name: S.look.likeDevice }, ...SUPPORTED_LANGUAGES];

	async function choose(code: string): Promise<void> {
		saving = true;
		failed = false;
		try {
			await saveLanguage(code);
		} catch (error) {
			failed = true;
			console.error('[timeline/settings] The language could not be saved:', error);
		} finally {
			saving = false;
		}
	}
</script>

{#if failed}<p class="bad" role="alert" data-testid="tl-set-language-error">{S.notSaved}</p>{/if}
<div class="srs" role="group" aria-label={S.look.language}>
	{#each choices as choice (choice.code)}
		<button
			class="sr"
			aria-pressed={chosen === choice.code}
			disabled={saving}
			data-language={choice.code}
			onclick={() => choose(choice.code)}
			data-testid="tl-set-language-choice"
		>
			<span><b lang={choice.code === 'auto' ? undefined : choice.code}>{choice.name}</b></span>
			{#if chosen === choice.code}<Glyph name="ck" size={19} />{/if}
		</button>
	{/each}
</div>

<style>
	.srs {
		margin-top: 10px;
	}
	.bad {
		margin: 8px 2px;
		color: var(--bad, #b3261e);
	}
	:global(.dark) .bad {
		color: var(--bad, #ff9d94);
	}
</style>
