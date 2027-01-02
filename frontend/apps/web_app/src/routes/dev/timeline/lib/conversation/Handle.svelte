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
	import '../input/bar.css';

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
