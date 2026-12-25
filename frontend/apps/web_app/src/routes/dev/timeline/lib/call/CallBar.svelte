<!--
  CallBar: the call while it runs (prototype `callbar()`, pictures cans, tkcall, cam, cfile,
  tcall, L_call). The message being spoken, at a fixed height of two lines; clock; camera, hang
  up; the glow underneath. Pull the bar up, tap the handle or tap the message to read the
  conversation. Mounted by the shell while `nav.inCall`; takes no props.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { glide, nav } from '../core/nav.svelte';
	import CameraView from './CameraView.svelte';
	import Glow from './Glow.svelte';
	import Transcript from './Transcript.svelte';
	import { call, hangUp, refreshSaid, setCamera, watchCall } from './api.svelte';
	import { conversation } from '../conversation/api.svelte';
	import { S } from './strings';

	onMount(watchCall);

	let dragFrom: number | null = null;
	let suppressClick = false;
	/** A press that began on this bar. */
	let pressedHere = false;

	const clock = $derived(`${Math.floor(call.elapsed / 60)}:${String(call.elapsed % 60).padStart(2, '0')}`);

	// Answers that stream into the conversation while OpenMates speaks add to the words.
	$effect(() => {
		void conversation.items;
		untrack(refreshSaid);
	});

	function toggleDrawer(): void {
		glide(() => (nav.drawer = !nav.drawer));
	}

	function onLineTap(): void {
		if (!nav.drawer) toggleDrawer();
	}

	function onPointerDown(e: PointerEvent): void {
		dragFrom = e.clientY;
		pressedHere = true;
	}

	function onPointerUp(e: PointerEvent): void {
		if (dragFrom === null) return;
		const d = dragFrom - e.clientY;
		dragFrom = null;
		if ((d > 36 && !nav.drawer) || (d < -36 && nav.drawer)) {
			suppressClick = true;
			setTimeout(() => (suppressClick = false), 50);
			toggleDrawer();
		}
	}

	/**
	 * The bar takes the place of the big button while the finger that started the call is just
	 * lifted, and the browser sends that tap's click to whatever lies there now: the red button.
	 * Only a press that began here counts. Keyboard and assistive presses have no `detail`.
	 */
	function guard(action: () => void): (e: MouseEvent) => void {
		return (e) => {
			const own = pressedHere || e.detail === 0;
			pressedHere = false;
			if (suppressClick || !own) return;
			action();
		};
	}

	function toggleCamera(): void {
		void setCamera(!call.camera).catch((error: unknown) => {
			console.error('[timeline/call] camera could not change', error);
		});
	}
</script>

{#if call.camera}
	<CameraView />
{/if}

<section
	class="cb {call.mood}"
	aria-label={S.region}
	data-testid="tl-call-bar"
	data-status={call.status}
	data-speaker={call.speaker}
	onpointerdown={onPointerDown}
	onpointerup={onPointerUp}
>
	<button
		type="button"
		class="grab"
		aria-label={nav.drawer ? S.closeConversation : S.showConversation}
		onclick={guard(toggleDrawer)}
		data-testid="tl-call-grab"><i></i></button
	>
	<div
		class="said"
		class:hid={nav.drawer}
		role="button"
		tabindex="0"
		aria-live="polite"
		onclick={guard(onLineTap)}
		onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && onLineTap()}
		data-testid="tl-call-line"
	>
		{#if call.error}
			<p class="note">{call.error}</p>
		{:else}
			<Transcript said={call.said.at(-1)} empty={call.status === 'connecting' ? S.connecting : S.listening} />
		{/if}
	</div>
	<span class="clk" data-testid="tl-call-clock">{clock}</span>
	<div class="bar">
		<button
			type="button"
			class="b"
			aria-label={call.camera ? S.cameraOff : S.camera}
			aria-pressed={call.camera}
			disabled={call.status !== 'live' || call.cameraPending}
			onclick={guard(toggleCamera)}
			data-testid="tl-call-camera-toggle"><Glyph name={call.camera ? 'x' : 'v'} size={25} /></button
		>
		<button
			type="button"
			class="b end"
			aria-label={S.end}
			onclick={guard(() => void hangUp())}
			data-testid="tl-call-end"
		>
			<span class="tel"
				><svg aria-hidden="true" width="27" height="27" viewBox="0 0 48 48" fill="currentColor"
					><path
						d="M2.4 19.1a53.9 53.9 0 0027.9 27.1l2 .9a10.200 10.200 0 0012.600-3.600l2.600-3.900a2.900 2.900 0 00-.6-3.900l-8.800-7.100a2.900 2.900 0 00-4.100.6l-2.800 3.600a35.400 35.400 0 01-16-16l3.600-2.800a2.900 2.900 0 00.6-4.100L12.300 1.100A2.900 2.900 0 008.400.5L4.500 3.100A10.200 10.200 0 00.9 15.800z"
					/></svg
				></span
			>
		</button>
		<!-- The place of "Show a file" (prototype): the app takes no files during a call yet, so nothing is offered. -->
		<span class="gap" aria-hidden="true"></span>
	</div>
	<Glow mood={call.status === 'live' ? call.mood : 'calm'} />
</section>

<style>
	.cb {
		flex: none;
		z-index: 22;
		background: var(--card);
		border-radius: 32px 32px 0 0;
		box-shadow: 0 -10px 34px rgba(38, 52, 110, 0.2);
		padding: 14px 20px 0;
		position: relative;
		overflow: hidden;
		view-transition-name: bar;
		touch-action: pan-x;
	}
	:global(.tl-root.lap) .cb {
		width: 640px;
		margin: 0 auto;
	}
	.grab {
		display: grid;
		place-items: center;
		width: 90px;
		height: 22px;
		margin: -12px auto -4px;
		flex: none;
		position: relative;
		z-index: 5;
	}
	.grab i {
		width: 40px;
		height: 5px;
		border-radius: 3px;
		background: var(--mut);
		opacity: 0.45;
	}
	/* Two lines, always: the bar never changes its height while someone speaks. */
	/* The app page keeps a strip for Safari's toolbars over the bottom edge (app.html): not over the bar. */
	:global(html body:has(.tl-root.tl-root .cb) .safari-browser-tint-sampler) {
		--tl-edge-bottom: transparent;
	}
	.said {
		height: 47px;
		margin-right: 46px;
		position: relative;
		z-index: 2;
		cursor: pointer;
	}
	.note {
		margin: 0;
		color: var(--mut);
		font-size: 17px;
		line-height: 23.5px;
	}
	.said.hid {
		visibility: hidden;
		height: 14px;
		overflow: hidden;
	}
	.clk {
		position: absolute;
		right: 20px;
		top: 22px;
		font-size: 14px;
		color: var(--mut);
		z-index: 2;
		font-variant-numeric: tabular-nums;
	}
	.bar {
		display: flex;
		justify-content: center;
		align-items: center;
		gap: 44px;
		padding: 10px 0 max(30px, env(safe-area-inset-bottom, 0px));
		position: relative;
		z-index: 2;
	}
	.b {
		width: 52px;
		height: 52px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		transition: transform 0.3s;
	}
	.gap {
		width: 52px;
	}
	.b:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.b :global(svg) {
		pointer-events: none;
	}
	.end {
		width: 70px;
		height: 70px;
		background: var(--end, #d93d24);
		color: var(--on-end, #fff);
		box-shadow: none;
	}
	.tel {
		transform: rotate(135deg);
		display: grid;
	}
</style>
