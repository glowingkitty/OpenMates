<!--
  Camera of a call: the live picture over the page with "Turn camera" (prototype `.camv`).
  The stream comes from the voice call engine (voiceCallCamera); this only shows it.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { call, turnCamera } from './api.svelte';
	import { S } from './strings';

	let video: HTMLVideoElement | undefined = $state();

	$effect(() => {
		if (!video) return;
		video.srcObject = call.cameraStream;
		if (call.cameraStream) void video.play().catch((error: unknown) => {
			console.error('[timeline/call] camera picture could not play', error);
		});
	});
</script>

<div class="camv" data-testid="tl-call-camera" aria-label={S.yourCamera}>
	<video bind:this={video} class:mirror={call.cameraFacing === 'user'} autoplay playsinline muted></video>
	<button type="button" class="turn" data-testid="tl-call-turn-camera" onclick={() => void turnCamera()}>
		<Glyph name="fl" size={20} />{S.turnCamera}
	</button>
</div>

<style>
	.camv {
		position: fixed;
		inset: 0;
		z-index: 18;
		background: #000;
	}
	video {
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: 50% 30%;
	}
	.mirror {
		transform: scaleX(-1);
	}
	.turn {
		position: absolute;
		right: 16px;
		top: calc(16px + env(safe-area-inset-top, 0px));
		background: rgba(17, 19, 24, 0.82);
		color: #fff;
		border-radius: 22px;
		height: 44px;
		padding: 0 16px;
		display: flex;
		gap: 8px;
		align-items: center;
		font-weight: 500;
		font-size: 15px;
	}
</style>
