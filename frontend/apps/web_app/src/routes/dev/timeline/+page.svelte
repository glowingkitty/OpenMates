<!--
  /dev/timeline: the new timeline interface, development server only (the /dev layout
  refuses production hosts). Against the production API it shows one line and does not even
  load the interface, unless the build has the timeline switch ($lib/timelineOpen). Everything
  lives in ./lib; the current app is not touched.
  The page is never blank and never just a line of text: the frame (top bar, line, three buttons)
  is the first drawing and stays until the interface knows who is here. Only a failed load and an
  error in the first drawing show a line. The interface is mounted by hand (as on /dev/preview) so
  that error can be caught.
-->
<script lang="ts">
	import { flushSync, getAllContexts, mount, onMount, tick, unmount } from 'svelte';
	import { timelineOpen } from '$lib/timelineOpen';
	import './lib/core/tokens.css';
	import { usesProductionApi } from './lib/shell/environment';
	import Frame from './lib/shell/Frame.svelte';

	const refused = usesProductionApi() && !timelineOpen();
	const context = getAllContexts();
	let phase = $state<'loading' | 'shown' | 'loadError' | 'drawError'>('loading');
	let reason = $state('');
	let target = $state<HTMLDivElement>();
	/** The frame stands while the code loads and while the interface still checks the sign-in. */
	let checking = $state(true);
	/** The button pressed on the frame; the real one is pressed as soon as it is there. */
	let pressed: string | null = null;

	function onChecking(now: boolean): void {
		checking = now;
		const wanted = pressed;
		if (now || !wanted) return;
		pressed = null;
		void tick().then(() => target?.querySelector<HTMLElement>(`[data-testid="${wanted}"]`)?.click());
	}

	function fail(kind: 'loadError' | 'drawError', error: unknown): void {
		console.error(`[timeline] ${kind}:`, error);
		reason = error instanceof Error ? error.message : String(error);
		phase = kind;
	}

	onMount(() => {
		if (refused) return;
		let left = false;
		let shell: Record<string, unknown> | undefined;
		import('./lib/shell/Shell.svelte').then(
			({ default: Shell }) => {
				if (left || !target) return;
				try {
					shell = mount(Shell, { target, context, props: { onChecking } });
					flushSync();
					phase = 'shown';
				} catch (error) {
					if (shell) void unmount(shell);
					shell = undefined;
					target?.replaceChildren();
					fail('drawError', error);
				}
			},
			(error: unknown) => fail('loadError', error)
		);
		return () => {
			left = true;
			if (shell) void unmount(shell);
		};
	});
</script>

{#if refused}
	<p data-testid="tl-development-only">The timeline is development only.</p>
{:else}
	<div bind:this={target}></div>
	{#if phase === 'loading' || (phase === 'shown' && checking)}
		<Frame onpress={(testid) => (pressed = testid)} />
	{:else if phase === 'loadError'}
		<p class="line" role="alert" data-testid="tl-load-error">The timeline could not be loaded: {reason}</p>
	{:else if phase === 'drawError'}
		<p class="line" role="alert" data-testid="tl-draw-error">The timeline could not be shown: {reason}</p>
	{/if}
{/if}

<style>
	.line {
		position: fixed;
		inset: 0;
		margin: 0;
		padding: 24px;
		display: grid;
		place-content: center;
		text-align: center;
		overflow-wrap: anywhere;
		background: var(--color-grey-0);
		color: var(--color-font-primary);
		font-size: var(--font-size-p);
		line-height: 1.4;
	}
</style>
