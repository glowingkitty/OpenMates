<!--
  PlusMenu: the choices behind the plus button (prototype `atm()`, picture "plus"). Only the
  choices open; the text field comes after picking, with the file inside the text. Photo
  opens the picker for pictures, File the one for files that are not media, Camera the camera:
  the app's own in the iPhone app, the device's on a touch screen, and the page's camera with
  its shutter on a laptop, where browsers ignore `capture`. What cannot be added is named, never
  dropped in silence. Screen captures a screenshot where the
  browser offers screen capture (not on an iPhone, so it is left out there). Sketch has no
  existing function behind it yet and is left out.
-->
<script lang="ts">
	import {
		nativeCameraAvailable,
		nativeCameraCapture,
		nativeCameraPhotoConsumed,
		nativeCameraPhotoFile
	} from '@repo/ui/services/nativeAppShell';
	import { isMobile } from '@openmates/ui/src/utils/platform';
	import PhotoView from '../card/PhotoView.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import { choose, FILE_TYPES } from './choose';
	import { input, addAttachment, showToast } from './inputState.svelte';
	import { captureScreen } from './screenCapture';
	import { S } from './strings';

	let photo: HTMLInputElement;
	let camera: HTMLInputElement;
	let file: HTMLInputElement;

	const canCaptureScreen =
		typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

	let shutter = $state(false);

	/** Adds what fits and names what does not. */
	function add(files: File[]): void {
		const used = input.attachments.reduce((sum, a) => sum + a.file.size, 0);
		const { taken, refused } = choose(files, used);
		if (refused) showToast(refused, true);
		if (taken.length === 0) return;
		for (const f of taken) addAttachment(f);
		shutter = false;
		input.plusOpen = false;
		nav.typing = true;
	}

	async function takePhoto(): Promise<void> {
		if (nativeCameraAvailable()) {
			try {
				const shot = await nativeCameraCapture();
				if (!shot) return;
				add([nativeCameraPhotoFile(shot)]);
				await nativeCameraPhotoConsumed(shot.id);
			} catch (err) {
				showToast(err instanceof Error ? err.message : String(err), true);
			}
		} else if (isMobile()) {
			camera.click();
		} else {
			shutter = true;
		}
	}

	/** The camera fills the page, so it cannot sit inside the bar, which steps aside for it. */
	function onPage(node: HTMLElement): { destroy: () => void } {
		node.closest('.tl-root')?.appendChild(node);
		return { destroy: () => node.remove() };
	}

	function picked(e: Event): void {
		const el = e.currentTarget as HTMLInputElement;
		const files = [...(el.files ?? [])];
		el.value = '';
		if (files.length > 0) add(files);
	}

	async function screen(): Promise<void> {
		try {
			const shot = await captureScreen();
			if (!shot) return;
			add([shot]);
		} catch (err) {
			showToast(err instanceof Error ? err.message : String(err), true);
		}
	}
</script>

<div class="at" data-testid="tl-plus-menu" class:four={!canCaptureScreen}>
	<button data-testid="tl-plus-photo" onclick={() => photo.click()}>
		<span class="chatb"><Glyph name="im" size={25} /></span>{S.plus.photo}
	</button>
	<button data-testid="tl-plus-camera" onclick={takePhoto}>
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
	<input data-testid="tl-plus-photo-input" bind:this={photo} type="file" accept="image/*" multiple hidden onchange={picked} />
	<input data-testid="tl-plus-camera-input" bind:this={camera} type="file" accept="image/*" capture="environment" hidden onchange={picked} />
	<input data-testid="tl-plus-file-input" bind:this={file} type="file" accept={FILE_TYPES} multiple hidden onchange={picked} />
</div>

{#if shutter}
	<div class="shutter" use:onPage>
		<PhotoView
			onPhoto={(f) => add([f])}
			onClose={() => (shutter = false)}
			onPickFile={() => photo.click()}
		/>
	</div>
{/if}

<style>
	.shutter {
		position: fixed;
		inset: 0;
		z-index: 40;
	}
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
