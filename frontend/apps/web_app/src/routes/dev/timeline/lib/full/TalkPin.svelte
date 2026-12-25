<!--
  TalkPin: the result a question is about, small above the chat (prototype `.pin`, skTalk). A tap
  shows it large again. The chat below makes room for it.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import StepTile from '../chat/StepTile.svelte';
	import type { ResultPage } from './resultPages';
	import { S } from './strings';

	let { page, onShow, onClose }: { page: ResultPage; onShow: () => void; onClose: () => void } = $props();
</script>

<div class="pinned" data-testid="tl-page-pin">
	<button class="pin" aria-label="{S.showAgain}: {page.title}" data-testid="tl-page-pin-show" onclick={onShow}>
		<span class="tile"><StepTile found={page.picture} app={page.app} /></span>
		<span class="words"><b>{page.title}</b><small>{page.source}</small></span>
	</button>
	<button class="x" aria-label={S.letGo} data-testid="tl-page-pin-close" onclick={onClose}><Glyph name="x" size={20} width={2.4} /></button>
</div>

<style>
	.pinned {
		position: absolute;
		top: 68px;
		left: 14px;
		right: 14px;
		max-width: 724px;
		margin-inline: auto;
		height: 90px;
		z-index: 12;
		display: flex;
		align-items: center;
		border-radius: 24px;
		background: var(--btn);
	}
	.pin {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 13px;
		padding: 9px 0 9px 9px;
		text-align: left;
		color: var(--ink);
	}
	.tile {
		width: 104px;
		height: 72px;
		flex: none;
	}
	.words {
		flex: 1;
		min-width: 0;
	}
	b,
	small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	b {
		font-size: 17px;
		font-weight: 600;
	}
	small {
		font-size: 14px;
		color: var(--mut);
	}
	.x {
		width: 48px;
		height: 48px;
		display: grid;
		place-items: center;
		color: var(--bi);
		flex: none;
	}
	/* The chat starts below it. */
	:global([data-testid='tl-card-screen']:has(> .pinned) > .room) {
		margin-top: 98px;
	}
</style>
