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
		chatId,
		tick,
		glideName,
		onOpen
	}: {
		embedId: string;
		chatId: string | undefined;
		/** Rises when an embed of this chat arrives; a picture that was not readable is tried again. */
		tick: number;
		/** Transition name while this picture is the one that opens or closes. */
		glideName: string | undefined;
		onOpen: (picture: CardResult, url: string) => void;
	} = $props();

	let picture = $state.raw<CardResult | null>(null);
	let url = $state<string | null>(null);
	let failed = $state(false);
	let attempt = $state(0);
	/** A picture that is not here by then says so; its place never stays empty. */
	const WAITS_MS = 10_000;
	/**
	 * While the page starts, the sign-in is confirmed and the keys of the chat arrive, a read can come back
	 * empty or be broken off, and nothing tells when it would work. So it is read again after these waits.
	 */
	const AGAIN_MS = [1000, 2500, 5500];
	$effect(() => {
		void [embedId, attempt];
		const late = setTimeout(() => (failed ||= !picture), WAITS_MS);
		return () => clearTimeout(late);
	});

	$effect(() => {
		void [tick, attempt];
		if (picture) return;
		let current = true;
		const read = async (): Promise<void> => {
			for (const [reads, wait] of [...AGAIN_MS, 0].entries()) {
				let why = 'nothing found';
				try {
					const found = await pictureOfEmbed(embedId, chatId);
					if (!current) return;
					if (found?.image) {
						url = URL.createObjectURL(found.image);
						picture = found;
						failed = false;
						return;
					}
					if (found) why = 'found without a picture';
				} catch (error) {
					if (!current) return;
					why = error instanceof Error ? error.name : 'unknown error';
				}
				// The cause of a broken first read is not known yet; the entry holds no id, name or content.
				console.warn(`[timeline/chat] a picture of a message did not come: ${why}, read ${reads + 1}, ${Math.round(performance.now())} ms after the page began`);
				if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
				if (!current) return;
			}
		};
		void read();
		return () => (current = false);
	});

	$effect(() => {
		const own = url;
		return () => {
			if (own) URL.revokeObjectURL(own);
		};
	});

	/** Opens the picture; one that did not come is asked for again. */
	function press(): void {
		if (picture && url) return onOpen(picture, url);
		failed = false;
		attempt += 1;
	}
</script>

<button
	class="cp tl-glide"
	style:view-transition-name={glideName}
	aria-label={failed ? undefined : S.openPicture}
	disabled={!picture && !failed}
	onclick={press}
	data-testid="tl-msg-picture"
>
	{#if url}<img src={url} alt={picture?.title ?? ''} draggable="false" />
	{:else if failed}<span role="alert" data-testid="tl-msg-picture-failed">{S.pictureFailed}<b>{S.retry}</b></span>{/if}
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
		background: var(--ground);
	}
	b {
		color: var(--bi);
		font-weight: 600;
	}
	span {
		position: absolute;
		inset: 0;
		display: grid;
		place-content: center;
		gap: 6px;
		padding: 0 16px;
		color: var(--mut);
		font-size: 14px;
		text-align: center;
	}
</style>
