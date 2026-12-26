<!-- CodeScreen: the code of the link over the whole window, on white in the dark look too; a tap closes it. -->
<script lang="ts">
	import { qrCodePicture } from '@openmates/ui/src/utils/qrCodeSvg';
	import type { ShareWords } from './words';

	let { link, words, onClose }: { link: string; words: ShareWords; onClose: () => void } = $props();

	let el = $state<HTMLElement>();
	$effect(() => el?.focus());
</script>

<button class="full" bind:this={el} aria-label="{words.code}. {words.close}" data-testid="tl-share-code-full" onclick={onClose}>
	<img src={qrCodePicture(link, 1)} alt="" />
</button>

<style>
	.full {
		position: fixed;
		inset: 0;
		z-index: 60;
		display: grid;
		place-items: center;
		/* A camera needs dark on white, whatever look the app has. */
		background: var(--on-pic);
	}
	img {
		width: min(94vw, 94vh);
		height: min(94vw, 94vh);
	}
</style>
