<!--
  VideoResult: a made video plays right in the opened card. The encrypted file is fetched and
  decrypted on this device by the existing media loader, which also releases it again.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createAudioUrlOwner } from '@openmates/ui/src/components/embeds/audio/audioEmbedCrypto';
	import type { VideoSource } from './result';
	import { S } from './strings';

	let { source, title }: { source: VideoSource; title: string } = $props();

	// The existing loader is named after audio; the current app plays its videos through it too.
	const owner = createAudioUrlOwner();
	onDestroy(owner.destroy);

	let url = $state<string | null>(null);
	let failed = $state(false);

	$effect(() => {
		const { baseUrl, file, aesKey, aesNonce } = source;
		let current = true;
		url = null;
		failed = false;
		owner.fetch(baseUrl, file.s3_key, aesKey, aesNonce, file.mime_type || 'video/mp4', file).then(
			(u) => {
				if (current && u) url = u;
			},
			(error: unknown) => {
				if (!current) return;
				console.error('[timeline/card] the video did not load', error);
				failed = true;
			}
		);
		return () => (current = false);
	});

	/** The strip with the player's own controls is not for swiping or holding the card. */
	const CONTROLS_PX = 64;
	function onDown(e: PointerEvent): void {
		const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
		if (e.clientY > box.bottom - CONTROLS_PX) e.stopPropagation();
	}
</script>

{#if url}
	<!-- A video made in a chat has no caption file to offer; same as the test recording player. -->
	<!-- svelte-ignore a11y_media_has_caption -->
	<video src={url} controls playsinline aria-label={title} data-testid="tl-result-video" onpointerdown={onDown}></video>
{:else}
	<p role={failed ? 'alert' : undefined}>{failed ? S.resultFailed : S.loading}</p>
{/if}

<style>
	video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
		background: black;
	}
	p {
		height: 100%;
		display: grid;
		place-content: center;
		margin: 0;
		color: var(--mut);
	}
</style>
