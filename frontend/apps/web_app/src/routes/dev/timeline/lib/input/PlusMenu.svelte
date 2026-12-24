<!--
  PlusMenu: the choices behind the plus button (prototype `atm()`, picture "plus"). Only the
  choices open; the text field comes after picking, with the file inside the text. Photo,
  Camera and File use the device's own pickers; Screen captures a screenshot where the
  browser offers screen capture (not on an iPhone, so it is left out there). Sketch has no
  existing function behind it yet and is left out.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import { input, addAttachment, showToast } from './inputState.svelte';
	import { captureScreen } from './screenCapture';
	import { S } from './strings';

	let photo: HTMLInputElement;
	let camera: HTMLInputElement;
	let file: HTMLInputElement;

	const canCaptureScreen =
		typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

	function picked(e: Event): void {
		const el = e.currentTarget as HTMLInputElement;
		const files = [...(el.files ?? [])];
		el.value = '';
		if (files.length === 0) return;
		for (const f of files) addAttachment(f);
		input.plusOpen = false;
		nav.typing = true;
	}

	async function screen(): Promise<void> {
		try {
			const shot = await captureScreen();
			if (!shot) return;
			addAttachment(shot);
			input.plusOpen = false;
			nav.typing = true;
		} catch (err) {
			showToast(err instanceof Error ? err.message : String(err), true);
		}
	}
</script>

<div class="at" data-testid="tl-plus-menu" class:four={!canCaptureScreen}>
	<button data-testid="tl-plus-photo" onclick={() => photo.click()}>
		<span class="chatb"><Glyph name="im" size={25} /></span>{S.plus.photo}
	</button>
	<button data-testid="tl-plus-camera" onclick={() => camera.click()}>
		<span class="chatb"><Glyph name="c" size={25} /></span>{S.plus.camera}
	</button>
	<button data-testid="tl-plus-file" onclick={() => file.click()}>
		<span class="chatb"><Glyph name="fi" size={25} /></span>{S.plus.file}
	</button>
	{#if canCaptureScreen}
		<button data-testid="tl-plus-screen" onclick={screen}>
			<span class="chatb"><Glyph name="sc" size={25} /></span>{S.plus.screen}
		</button>
	{/if}
	<input data-testid="tl-plus-photo-input" bind:this={photo} type="file" accept="image/*,video/*" multiple hidden onchange={picked} />
	<input data-testid="tl-plus-camera-input" bind:this={camera} type="file" accept="image/*" capture="environment" hidden onchange={picked} />
	<input data-testid="tl-plus-file-input" bind:this={file} type="file" multiple hidden onchange={picked} />
</div>

<style>
	.at {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		gap: 8px;
		font-size: 14px;
		z-index: 4;
		flex: none;
		background: var(--card);
		border-radius: 28px;
		box-shadow: var(--sh);
		padding: 14px 12px 11px;
		margin: 0 12px 2px;
	}
	.at.four {
		grid-template-columns: repeat(4, 1fr);
	}
	:global(.lap) .at {
		width: 500px;
		margin: 0 auto;
	}
	/* The app lays every button out as a row; here the label sits under its icon. */
	.at button {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		font-size: 15px;
	}
	.chatb {
		width: 100%;
		height: 56px;
		margin-bottom: 5px;
		border-radius: 15px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
	}
</style>
