<!--
  PhotoView: the camera with its own shutter for "Take a photo" (prototype `.camv`, `.shr`,
  picture "shot"). The live picture of the device's camera fills the card; the shutter hands
  the photo over as a file. Nothing is recorded or sent from here. Without a camera, or when
  access is refused, it says so and offers the file picker instead.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { input } from '../input/inputState.svelte';
	import { S } from './strings';

	let {
		onPhoto,
		onClose,
		onPickFile
	}: {
		onPhoto: (photo: File) => void;
		onClose: () => void;
		onPickFile: () => void;
	} = $props();

	let video = $state<HTMLVideoElement>();
	let facing = $state<'environment' | 'user'>('environment');
	let ready = $state(false);
	let refused = $state(false);
	let taking = false;
	let stream: MediaStream | null = null;
	let run = 0;

	function stop(): void {
		run += 1;
		stream?.getTracks().forEach((t) => t.stop());
		stream = null;
		ready = false;
	}

	async function start(side: 'environment' | 'user'): Promise<void> {
		stop();
		const mine = run;
		refused = false;
		try {
			const next = await navigator.mediaDevices.getUserMedia({
				video: { facingMode: side, width: { ideal: 2560 }, height: { ideal: 1920 } }
			});
			if (mine !== run || !video) {
				next.getTracks().forEach((t) => t.stop());
				return;
			}
			stream = next;
			video.srcObject = next;
			await video.play();
			ready = mine === run;
		} catch (error) {
			if (mine !== run) return;
			console.error('[timeline/card] the camera did not start', error);
			refused = true;
		}
	}

	function turn(): void {
		facing = facing === 'environment' ? 'user' : 'environment';
		void start(facing);
	}

	function snap(): void {
		if (!video || !ready || taking) return;
		const canvas = document.createElement('canvas');
		canvas.width = video.videoWidth;
		canvas.height = video.videoHeight;
		const pen = canvas.getContext('2d');
		if (!pen) {
			refused = true;
			return;
		}
		taking = true;
		pen.drawImage(video, 0, 0);
		canvas.toBlob(
			(blob) => {
				taking = false;
				if (blob) onPhoto(new File([blob], 'photo.jpg', { type: 'image/jpeg' }));
				else refused = true;
			},
			'image/jpeg',
			0.92
		);
	}

	onMount(() => {
		void start(facing);
		input.cameraOpen = true;
		return () => {
			input.cameraOpen = false;
			stop();
		};
	});

	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		onClose();
	}
</script>

<svelte:window onkeydowncapture={onKey} />

<div class="cam" data-testid="tl-photo">
	<video bind:this={video} class:mirror={facing === 'user'} playsinline muted></video>
	{#if refused}
		<div class="no" role="alert" data-testid="tl-photo-refused">
			<p>{S.noCamera}</p>
			<button data-testid="tl-photo-file" onclick={onPickFile}>{S.pickFile}</button>
		</div>
	{:else}
		<button class="turn" data-testid="tl-photo-turn" onclick={turn}><Glyph name="fl" size={20} />{S.turnCamera}</button>
	{/if}
	<div class="shr">
		<button class="rb" aria-label={S.back} data-testid="tl-photo-back" onclick={onClose}><Glyph name="ba" size={23} width={2.4} /></button>
		<button class="shu" aria-label={S.takePhoto} data-testid="tl-photo-snap" disabled={!ready} onclick={snap}></button>
		<span class="gap"></span>
	</div>
</div>

<style>
	.cam {
		position: absolute;
		inset: 0;
		z-index: 30;
		background: black;
		overflow: hidden;
	}
	video {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.mirror {
		transform: scaleX(-1);
	}
	.turn {
		position: absolute;
		right: 16px;
		top: 16px;
		background: rgba(17, 19, 24, 0.82);
		color: white;
		border-radius: 22px;
		height: 44px;
		padding: 0 16px;
		display: flex;
		gap: 8px;
		align-items: center;
		font-weight: 500;
		font-size: 15px;
	}
	.shr {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 150px;
		background: linear-gradient(transparent, rgba(10, 12, 16, 0.75));
		display: flex;
		justify-content: space-around;
		align-items: center;
		padding-bottom: 16px;
		box-sizing: border-box;
	}
	.rb,
	.gap {
		width: 44px;
		height: 44px;
	}
	.rb {
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
	}
	.shu {
		width: 78px;
		height: 78px;
		border-radius: 50%;
		background: white;
		box-shadow:
			0 0 0 5px rgba(20, 22, 28, 0.5),
			0 0 0 9px white;
	}
	.shu:disabled {
		opacity: 0.45;
	}
	.no {
		position: absolute;
		inset: 0 24px 150px;
		display: grid;
		place-content: center;
		justify-items: center;
		gap: 16px;
		color: white;
		text-align: center;
	}
	.no button {
		background: var(--btn);
		color: var(--bi);
		height: 52px;
		border-radius: 19px;
		padding: 0 20px;
		font-weight: 600;
	}
</style>
