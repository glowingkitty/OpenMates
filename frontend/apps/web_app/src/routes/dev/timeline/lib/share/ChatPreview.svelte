<!--
  ChatPreview: a small look at the chat that is shared: the last question, its answer or the
  picture of it, and how many messages there are besides.
-->
<script lang="ts">
	import type { MadePicture } from '../chat/answerPicture';
	import type { ThreadMessage } from '../chat/thread.svelte';
	import { plainText } from '../conversation/plainText';
	import type { DrawnPicture } from '../core/types';
	import { withNames } from '../data/hiddenNames';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import type { ShareWords } from './words';

	let {
		messages,
		answer,
		made,
		chatId,
		total,
		seen,
		words
	}: {
		messages: ThreadMessage[];
		answer: ThreadMessage | undefined;
		/** Its picture, when it shows more than words. */
		made: MadePicture | undefined;
		chatId: string;
		/** Undefined while earlier messages are not on this device. */
		total: number | undefined;
		/** What whoever opens the link reads: private details as dots, or as they are when the person allowed that. */
		seen: (text: string) => string;
		words: ShareWords;
	} = $props();

	const question = $derived.by(() => {
		const at = answer ? messages.indexOf(answer) : messages.length;
		return messages.slice(0, at).findLast((m) => m.role === 'user');
	});
	const more = $derived(total === undefined ? 0 : total - (question ? 1 : 0) - (answer ? 1 : 0));
	const drawn = $derived(made?.picture.drawn && (withNames({ ...made.picture.drawn }, seen) as unknown as DrawnPicture));
	const text = (m: ThreadMessage): string => seen(plainText(m.content)).slice(0, 400);
</script>

<div class="cprev" data-testid="tl-share-chat-preview">
	{#if question}<p class="b mine">{text(question)}</p>{/if}
	{#if answer}
		{#if made}
			<div class="shot">
				{#if made.picture.url}<img src={made.picture.url} alt="" />{:else if drawn}<DrawnPic picture={drawn} chat={chatId} />{/if}
			</div>
		{:else}<p class="b">{text(answer)}</p>{/if}
	{/if}
	{#if more > 0}<p class="more">{more === 1 ? words.oneMore : words.more.replace('{n}', String(more))}</p>{/if}
</div>

<style>
	.cprev {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 10px;
		padding: 14px;
		border: 1px solid var(--line);
		border-radius: 20px;
	}
	p {
		margin: 0;
	}
	.b {
		max-width: 230px;
		padding: 9px 13px;
		border-radius: 16px;
		background: var(--btn);
		font-size: 14.5px;
		line-height: 1.4;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 4;
		line-clamp: 4;
		overflow: hidden;
	}
	.mine {
		align-self: flex-end;
		background: var(--me);
	}
	.shot {
		position: relative;
		width: 230px;
		max-width: 100%;
		aspect-ratio: 1.6;
		border-radius: 14px;
		overflow: hidden;
	}
	.shot img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: top;
	}
	.more {
		align-self: center;
		font-size: 14.5px;
		color: var(--mut);
	}
</style>
