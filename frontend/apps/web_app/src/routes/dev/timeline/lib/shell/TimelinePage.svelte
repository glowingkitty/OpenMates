<!--
  The page of the timeline: the main address `/` shows it (routes/+page.svelte), and /dev/timeline
  only leads there. The page is never blank and never just a line of text: the frame (top bar, line,
  three buttons) is the first drawing and stays until the interface knows who is here. Only a failed
  load and an error in the first drawing show a line. The interface is mounted by hand (as on
  /dev/preview) so that error can be caught. What the old main page started for the Apple app, push
  and the app files runs from ./appStart.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { flushSync, getAllContexts, mount, onMount, tick, unmount } from 'svelte';
	import '../core/tokens.css';
	import { startApp, startScreenShown } from './appStart';
	import Frame from './Frame.svelte';
	import { shareRedirect } from './shareRedirect';

	const context = getAllContexts();
	let phase = $state<'loading' | 'shown' | 'loadError' | 'drawError'>('loading');
	let target = $state<HTMLDivElement>();
	/** The frame stands while the code loads and while the interface still checks the sign-in. */
	let checking = $state(true);
	/** The button pressed on the frame; the real one is pressed as soon as it is there. */
	let pressed: string | null = null;

	function onChecking(now: boolean): void {
		checking = now;
		const wanted = pressed;
		if (!now) void import('./session.svelte').then(({ session }) => startScreenShown(session));
		if (now || !wanted) return;
		pressed = null;
		void tick().then(() => target?.querySelector<HTMLElement>(`[data-testid="${wanted}"]`)?.click());
	}

	function fail(kind: 'loadError' | 'drawError', error: unknown): void {
		console.error(`[timeline] ${kind}:`, error);
		phase = kind;
	}

	onMount(() => {
		// A shared chat link arrives here from the server's share page: on to the page of that chat.
		// A pairing link stays in the address and is remembered for the sign-in that may come first (as the old page did).
		if (/^#pair=[A-Za-z0-9]{6}$/i.test(location.hash)) sessionStorage.setItem('pendingDeepLink', location.hash);
		const shared = shareRedirect(location.hash);
		if (shared) {
			void goto(shared, { replaceState: true });
			return;
		}
		const stopApp = startApp();
		let left = false;
		let shell: Record<string, unknown> | undefined;
		import('./Shell.svelte').then(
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
			stopApp();
			left = true;
			if (shell) void unmount(shell);
		};
	});
</script>

<div bind:this={target}></div>
{#if phase === 'loading' || (phase === 'shown' && checking)}
	<Frame onpress={(testid) => (pressed = testid)} />
{:else if phase === 'loadError'}
	<p class="line" role="alert" data-testid="tl-load-error">The timeline could not be loaded right now.</p>
{:else if phase === 'drawError'}
	<p class="line" role="alert" data-testid="tl-draw-error">The timeline could not be shown right now.</p>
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
