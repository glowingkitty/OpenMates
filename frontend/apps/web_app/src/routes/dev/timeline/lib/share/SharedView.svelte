<!--
  SharedView: what the sheet shows once something is shared: what it is, the link as a large code
  to scan (always dark on white), and that it can be changed or stopped.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { qrCodePicture } from '@openmates/ui/src/utils/qrCodeSvg';
	import Glyph from '../core/Glyph.svelte';
	import ShareIcon from './ShareIcon.svelte';
	import type { ShareWords } from './words';

	let {
		title,
		link,
		copied,
		own,
		stopping,
		words,
		picture,
		onFill,
		onChange,
		onStop
	}: {
		title: string;
		link: string;
		copied: boolean;
		/** Only the person's own things have options and can be stopped. */
		own: boolean;
		stopping: boolean;
		words: ShareWords;
		picture: Snippet | undefined;
		onFill: () => void;
		onChange: () => void;
		onStop: () => void;
	} = $props();
</script>

<div class="done" data-testid="tl-share-done">
	<div class="what">
		{#if picture}<div class="pc">{@render picture()}</div>{/if}
		<b>{title}<span role="status" data-testid="tl-share-state"><Glyph name="ck" size={16} />{copied ? words.linkCopied : words.linkReady}</span></b>
	</div>
	<div class="scan">
		<button class="qr" aria-label={words.fillScreen} data-testid="tl-share-code" onclick={onFill}><img src={qrCodePicture(link)} alt={words.code} /></button>
		<span>{words.scan}</span>
	</div>
	{#if own}
		<button class="opt" data-testid="tl-share-change" onclick={onChange}><ShareIcon name="settings" size={21} />{words.changeOptions}</button>
		<button class="stop" disabled={stopping} data-testid="tl-share-stop" onclick={onStop}>{stopping ? words.stopping : words.stop}</button>
	{/if}
</div>

<style>
	.done {
		display: grid;
		gap: 15px;
	}
	.what {
		display: flex;
		align-items: center;
		gap: 14px;
	}
	.pc {
		flex: none;
		width: 118px;
		border-radius: 13px;
		overflow: hidden;
	}
	b {
		font-size: 17px;
		font-weight: 600;
		line-height: 1.35;
		overflow-wrap: anywhere;
	}
	b span {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--ok);
		font-size: 15px;
		font-weight: 500;
	}
	.scan {
		display: grid;
		justify-items: center;
		gap: 10px;
		padding: 8px 0;
		text-align: center;
		font-size: 15px;
		color: var(--mut);
	}
	/* As drawn, or on a low screen only as large as stands whole above "Send again": the sheet's
	   height without what is above the code (240) and the button with its fade (140). */
	.qr {
		width: clamp(160px, calc(86dvh - 380px - env(safe-area-inset-bottom, 0px)), 270px);
		max-width: 100%;
		aspect-ratio: 1;
		border-radius: 14px;
		overflow: hidden;
	}
	.qr img {
		display: block;
		width: 100%;
		height: 100%;
	}
	.opt {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		height: 56px;
		border-radius: 28px;
		background: var(--btn);
		color: var(--bi);
		font-size: 17.5px;
		font-weight: 600;
	}
	.stop {
		justify-self: center;
		min-height: 44px;
		padding: 9px 18px;
		color: var(--del);
		font-size: 16.5px;
		font-weight: 600;
	}
</style>
