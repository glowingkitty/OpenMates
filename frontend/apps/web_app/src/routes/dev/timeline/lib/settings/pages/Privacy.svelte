<!--
  Privacy: what the AI gets to read, what is deleted by itself, location and logs (drawing
  `PG.privacy`). The two switches save here; names, addresses, periods and logs open the current
  app's pages, which ask who is there before they show anything. "Files" of the drawing is left out:
  nothing on the server deletes files by itself yet. What opens the current app is out of sight
  (`../shownAreas.ts`).
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { locale } from 'svelte-i18n';
	import { getPublicLegalUrl } from '@openmates/ui/src/config/links';
	import { personalDataStore } from '@openmates/ui/src/stores/personalDataStore';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import Glyph from '../../core/Glyph.svelte';
	import HidingExample from '../HidingExample.svelte';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { openAppPage } from '../appPage';
	import { countOf, kindRoute, KINDS, saveHiding, saveRough } from '../privacyData';
	import { SHOWN } from '../shownAreas';
	import { P } from '../stringsPrivacy';

	const { settings, locationSettings, enhancementReady } = personalDataStore;
	const on = $derived($settings.masterEnabled);
	/** Left out while the profile has not said it; null is the stored "never". */
	const days = $derived($userProfile.auto_delete_chats_after_days);

	onMount(() => void personalDataStore.loadFromStorage());

	function openPolicy(): void {
		window.open(getPublicLegalUrl(`/legal/privacy?lang=${encodeURIComponent($locale || 'en')}`), '_blank', 'noopener,noreferrer');
	}
</script>

<div class="two">
	<div data-testid="tl-set-you-write"><small><Glyph name="us" size={16} />{P.youWrite}</small><p><HidingExample as="words" /></p></div>
	{#if $enhancementReady}
		<div class="ai" data-testid="tl-set-ai-reads"><small><Glyph name="sp" size={16} />{P.aiReads}</small><p><HidingExample as={on ? 'label' : 'words'} /></p></div>
	{/if}
</div>
<!-- Until the stored choice is known there is no switch, so it never shows a guess. -->
{#if $enhancementReady}
	<SettingGroup>
		<SettingRow glyph="ey" title={P.hide} note={P.hideNote} testId="tl-set-hide" checked={on} onSwitch={saveHiding} />
		{#each SHOWN.privacyRows ? KINDS : [] as { type, glyph } (type)}
			<SettingRow {glyph} title={P.kinds[type]} value={String(countOf($personalDataStore, type))} testId="tl-set-hide-{type}" onOpen={() => openAppPage(kindRoute($personalDataStore, type))} />
		{/each}
	</SettingGroup>
{/if}
{#if SHOWN.privacyRows}
<SettingGroup heading={P.deleting} glyph="tr2">
	<SettingRow glyph="ch" title={P.chats} value={days === undefined ? undefined : days === null ? P.never : P.after(days)} testId="tl-set-delete-chats" onOpen={() => openAppPage('privacy/auto-deletion/chats')} />
</SettingGroup>
{/if}
{#if $enhancementReady}
	<SettingGroup heading={P.location} glyph="pn">
		<SettingRow glyph="pn" title={P.rough} note={P.roughNote} testId="tl-set-rough" checked={$locationSettings.impreciseByDefault} onSwitch={saveRough} />
	</SettingGroup>
{/if}
{#if SHOWN.privacyRows}
<SettingGroup heading={P.help} glyph="bg">
	<SettingRow glyph="bg" title={P.logs} testId="tl-set-logs" onOpen={() => openAppPage('privacy/share-debug-logs')} />
	<SettingRow glyph="dc" title={P.policy} testId="tl-set-policy" onOpen={openPolicy} />
</SettingGroup>
{/if}

<style>
	.two {
		display: grid;
		gap: 10px;
		margin: 10px 0 18px;
	}
	.two > div {
		padding: 15px 18px 17px;
		border-radius: 20px;
		background: var(--card);
		color: var(--ink);
		box-shadow: inset 0 0 0 1px var(--line);
	}
	.two > .ai {
		background: #dcefe6;
		color: #17191e;
		box-shadow: none;
	}
	small {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 4px;
		font-size: 13px;
		opacity: 0.75;
	}
	p {
		font-size: 18px;
		line-height: 1.55;
	}
</style>
