<!--
  ShareImage: the picture of an answer exactly as it is sent or saved, with where it comes from
  below it. Private details are not in it: they are shown as dots.
-->
<script lang="ts">
	import type { DrawnPicture } from '../core/types';
	import type { MadePicture } from '../chat/answerPicture';
	import { withNames } from '../data/hiddenNames';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import InfoPicture from '../pictures/info/InfoPicture.svelte';
	import { hidePrivate } from './hide';
	import type { ShareWords } from './words';

	let {
		made,
		chatId,
		detailed,
		bare = false,
		words,
		el = $bindable()
	}: { made: MadePicture; chatId: string; detailed: boolean; /** Without the line below it, where it is shown small. */ bare?: boolean; words: ShareWords; el?: HTMLElement } = $props();

	const url = $derived(made.picture.url);
	const drawn = $derived(made.picture.drawn && (withNames({ ...made.picture.drawn }, hidePrivate) as unknown as DrawnPicture));
</script>

<div class="simg" bind:this={el} data-testid="tl-share-image" data-size={detailed ? 'detailed' : 'short'}>
	<div class="shpic" class:flat={!detailed}>
		{#if url}<img src={url} alt="" />
		{:else if drawn?.info}<InfoPicture picture={drawn.info} size={detailed ? 'large' : 'card'} />
		{:else if drawn}<DrawnPic picture={drawn} chat={chatId} />{/if}
	</div>
	{#if !bare}<div class="from">
		<img src="/icons/openmates.svg" alt="" width="26" height="26" />
		<b>{words.madeWith}</b>
		<span>openmates.org</span>
	</div>{/if}
</div>

<style>
	.simg {
		background: var(--card);
		color: var(--ink);
	}
	.shpic {
		position: relative;
		overflow: hidden;
	}
	.flat {
		aspect-ratio: 1.6;
	}
	.shpic > img {
		display: block;
		width: 100%;
		height: auto;
	}
	.flat > img {
		position: absolute;
		inset: 0;
		height: 100%;
		object-fit: cover;
		object-position: top;
	}
	.from {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 11px 14px;
		font-size: 14px;
		white-space: nowrap;
	}
	.from img {
		width: 26px;
		height: 26px;
		border-radius: 50%;
		flex: none;
	}
	.from b {
		flex: 1;
		font-weight: 600;
	}
	.from span {
		color: var(--mut);
	}
</style>
