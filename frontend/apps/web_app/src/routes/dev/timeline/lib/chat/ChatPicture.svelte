<!--
  ChatPicture: a picture inside a message, plain as in the prototype: rounded corners and a thin
  line, no icon and no buttons on it. A tap opens it large, with the drawing tools there. Decrypted
  on this device by the same loader as the card's own picture; its place has the final size from
  the first moment, so nothing jumps when it appears.
-->
<script lang="ts">
	import { pictureOfEmbed, type CardResult } from '../card/result';
	import { S } from './strings';

	let {
		embedId,
		tick,
		glideName,
		onOpen
	}: {
		embedId: string;
		/** Rises when an embed of this chat arrives; a picture that was not readable is tried again. */
		tick: number;
		/** Transition name while this picture is the one that opens or closes. */
		glideName: string | undefined;
		onOpen: (picture: CardResult, url: string) => void;
	} = $props();

	let picture = $state.raw<CardResult | null>(null);
	let url = $state<string | null>(null);
	let failed = $state(false);

	$effect(() => {
		void tick;
		if (picture) return;
		let current = true;
		pictureOfEmbed(embedId).then(
			(found) => {
				if (!current || !found?.image) return;
				url = URL.createObjectURL(found.image);
				picture = found;
				failed = false;
			},
			(error: unknown) => {
				console.error('[timeline/chat] a picture of a message could not be read', error);
				if (current) failed = true;
			}
		);
		return () => (current = false);
	});

	$effect(() => {
		const own = url;
		return () => {
			if (own) URL.revokeObjectURL(own);
		};
	});
</script>

<button
	class="cp tl-glide"
	style:view-transition-name={glideName}
	aria-label={S.openPicture}
	disabled={!picture}
	onclick={() => picture && url && onOpen(picture, url)}
	data-testid="tl-msg-picture"
>
	{#if url}<img src={url} alt={picture?.title ?? ''} draggable="false" />
	{:else if failed}<span role="alert">{S.pictureFailed}</span>{/if}
</button>

<style>
	.cp {
		display: block;
		position: relative;
		width: 100%;
		aspect-ratio: 1.6;
		padding: 0;
		overflow: hidden;
		border-radius: 16px;
		background: var(--card);
		flex: none;
	}
	/* Above the picture: a line drawn on the button itself would lie under it. */
	.cp::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1px var(--line);
		pointer-events: none;
	}
	img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	span {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		padding: 0 16px;
		color: var(--mut);
		font-size: 14px;
		text-align: center;
	}
</style>
