<!--
  Handle: the small bar above the three buttons (prototype `.grab.g2`). Tap it, or pull up
  anywhere on the bottom bar, to read the conversation; pulling down closes it. The handle is
  not there while typing, and the call bar and the open conversation have their own.
  Always mounted by the shell, no props.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { glide, nav } from '../core/nav.svelte';
	import { input } from '../input/inputState.svelte';
	import { watchPull } from './pull';
	import { S } from './strings';

	function show(open: boolean): void {
		if (nav.drawer === open) return;
		glide(() => {
			nav.drawer = open;
			input.plusOpen = false;
		});
	}

	onMount(() =>
		watchPull({
			allowed: () => !nav.typing && !input.cameraOpen && input.dictation === 0,
			up: () => show(true),
			down: () => show(false)
		})
	);
</script>

{#if !nav.typing && !nav.inCall && !nav.drawer}
<button
	type="button" class="pull"
	aria-label={S.open}
	onclick={() => show(true)}
	data-testid="tl-conversation-handle"
><i></i></button>
{/if}

<style>
	/* Not `.grab`: the shell styles that name in the bottom area and would lower it again. */
	.pull {
		display: grid;
		place-items: center;
		width: 90px;
		height: 18px;
		margin: 0 auto -14px;
		flex: none;
		position: relative;
		/* Lies over the top edge of the input bar (22), which would otherwise take the tap. */
		z-index: 23;
		touch-action: none;
	}
	.pull i {
		width: 40px;
		height: 5px;
		border-radius: 3px;
		background: var(--mut);
		opacity: 0.45;
	}
</style>
