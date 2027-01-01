<!--
  CallBar: the call while it runs (prototype `callbar()`, pictures cans, tkcall, cam, cfile,
  tcall, L_call). The message being spoken, at a fixed height of two lines and over the whole
  width: no clock (owner's decision of 25 December 2026, the pictures still show one). Camera,
  the row (owner, 29 Dec): plus on the left (behind it the camera), the big round microphone in the centre
  (mute), hang up on the right; the glow underneath. Pull the bar up, tap the handle or tap the message to read the
  conversation. Mounted by the shell while `nav.inCall`; takes no props.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { glide, nav } from '../core/nav.svelte';
	import CameraView from './CameraView.svelte';
	import Glow from './Glow.svelte';
	import Transcript from './Transcript.svelte';
	import { call, hangUp, refreshSaid, setCamera, setMuted, watchCall } from './api.svelte';
	import { input } from '../input/inputState.svelte';
	import { conversation } from '../conversation/api.svelte';
	import { S } from './strings';

	onMount(watchCall);

	let dragFrom: number | null = null;
	let suppressClick = false;
	/** A press that began on this bar. */
	let pressedHere = false;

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

	let plusOpen = $state(false);
	/** Muted and OpenMates is not speaking: the bar says so instead of showing words and glow. */
	const quiet = $derived(call.muted && call.status === 'live' && call.mood !== 'its' && !call.error);
	const compact = $derived(input.small && !nav.drawer);

	function toggleMute(): void {
		setMuted(!call.muted);
	}

	function onWindowDown(e: PointerEvent): void {
		if (plusOpen && !(e.target as Element).closest?.('.plusw')) plusOpen = false;
	}

	function toggleCamera(): void {
		plusOpen = false;
		void setCamera(!call.camera).catch((error: unknown) => {
			console.error('[timeline/call] camera could not change', error);
		});
	}
</script>

<svelte:window onpointerdown={onWindowDown} onkeydown={(e) => e.key === 'Escape' && (plusOpen = false)} />

{#if call.camera}
	<CameraView />
{/if}

<section
	class="cb {call.mood}"
	class:compact
	class:muted={call.muted}
	aria-label={S.region}
	data-testid="tl-call-bar"
	data-status={call.status}
	data-speaker={call.speaker}
	data-muted={call.muted}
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
		class:hid={nav.drawer || compact}
		role="button"
		tabindex="0"
		aria-live="polite"
		onclick={guard(onLineTap)}
		onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && onLineTap()}
		data-testid="tl-call-line"
	>
		{#if call.error}
			<p class="note">{call.error}</p>
		{:else if quiet}
			<div class="off" data-testid="tl-call-muted-note">
				<svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6a3 3 0 016 0v5a3 3 0 01-.6 1.800M9 9v2a3 3 0 004.500 2.600M5 11a7 7 0 0011 5.600M19 11a7 7 0 01-.5 2.600M12 18v3M4 4l16 16" /></svg>
				<div>
					<p class="l1">{S.micOff}</p>
					<p class="l2">{S.micOffSub}</p>
				</div>
			</div>
		{:else}
			<Transcript said={call.said.at(-1)} empty={call.status === 'connecting' ? S.connecting : S.listening} />
		{/if}
	</div>
	<div class="bar">
		<div class="plusw">
			{#if plusOpen}
				<div class="menu" role="menu" data-testid="tl-call-plus-menu">
					<button
						type="button"
						role="menuitemcheckbox"
						disabled={call.status !== 'live' || call.cameraPending}
						aria-checked={call.camera}
						onclick={guard(toggleCamera)}
						data-testid="tl-call-camera-toggle"
					>
						<span class="ic"><Glyph name="v" size={25} /></span>{call.camera ? S.cameraOff : S.camera}
					</button>
				</div>
			{/if}
			<button
				type="button"
				class="b side"
				aria-label={S.add}
				aria-haspopup="menu"
				aria-expanded={plusOpen}
				onclick={guard(() => (plusOpen = !plusOpen))}
				data-testid="tl-call-plus"><Glyph name={plusOpen ? 'x' : 'p'} size={29} /></button
			>
		</div>
		<button
			type="button"
			class="b mic"
			class:on={!call.muted}
			aria-label={call.muted ? S.unmute : S.mute}
			aria-pressed={call.muted}
			disabled={call.status !== 'live'}
			onclick={guard(toggleMute)}
			data-testid="tl-call-mute"
		>
			<svg aria-hidden="true" class="micsvg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"
				><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" />{#if call.muted}<path d="M4 4l16 16" />{/if}</svg
			>
		</button>
		<button
			type="button"
			class="b side end"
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
	</div>
	{#if !quiet}
		<Glow mood={call.status === 'live' ? call.mood : 'calm'} />
	{/if}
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
	.bar {
		display: flex;
		justify-content: center;
		align-items: center;
		gap: 34px;
		padding: 14px 0 max(34px, env(safe-area-inset-bottom, 0px));
		position: relative;
		z-index: 2;
		transition: padding 0.3s;
	}
	.b {
		width: 58px;
		height: 58px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		transition:
			transform 0.3s,
			width 0.3s,
			height 0.3s,
			background 0.2s;
	}
	.b:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.b :global(svg) {
		pointer-events: none;
	}
	.b:focus-visible,
	.menu button:focus-visible {
		outline: 3px solid var(--bi);
		outline-offset: 3px;
	}
	.plusw {
		position: relative;
	}
	.menu {
		position: absolute;
		left: 0;
		bottom: calc(100% + 14px);
		z-index: 6;
		padding: 8px;
		border-radius: 20px;
		background: var(--card);
		box-shadow: 0 8px 30px rgba(38, 52, 110, 0.28);
	}
	.menu button {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 6px 14px 6px 6px;
		border-radius: 14px;
		font-size: 16px;
		white-space: nowrap;
		color: var(--ink);
	}
	.menu button:disabled {
		opacity: 0.55;
	}
	.ic {
		width: 44px;
		height: 44px;
		border-radius: 12px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
	}
	.mic {
		width: 88px;
		height: 88px;
		background: var(--ink);
		color: var(--card);
		box-shadow: 0 0 0 11px rgba(23, 25, 30, 0.11);
	}
	.mic.on {
		background: linear-gradient(150deg, #4867cd, #6f93ff);
		color: #fff;
		box-shadow: 0 10px 28px rgba(72, 103, 205, 0.4);
	}
	.micsvg {
		width: 40px;
		height: 40px;
	}
	:global(.tl-root.dark) .mic {
		background: #fff;
		color: #17191e;
		box-shadow: 0 0 0 7px rgba(255, 255, 255, 0.14);
	}
	:global(.tl-root.dark) .mic.on {
		background: linear-gradient(150deg, #4867cd, #6f93ff);
		color: #fff;
		box-shadow: 0 10px 28px rgba(72, 103, 205, 0.4);
	}
	.end {
		background: var(--end, #d93d24);
		color: var(--on-end, #fff);
		box-shadow: none;
	}
	.tel {
		transform: rotate(135deg);
		display: grid;
	}
	/* Scrolled timeline: one small row, no words; the microphone stays, muted or not. */
	.compact .bar {
		gap: 24px;
		padding-top: 6px;
		padding-bottom: max(16px, env(safe-area-inset-bottom, 0px));
	}
	.compact .side {
		width: 42px;
		height: 42px;
	}
	.compact .mic {
		width: 56px;
		height: 56px;
	}
	.compact .micsvg {
		width: 28px;
		height: 28px;
	}
	.off {
		display: flex;
		gap: 11px;
		align-items: flex-start;
		color: var(--ink);
	}
	.off svg {
		margin-top: 0;
		flex: none;
	}
	.off p {
		margin: 0;
	}
	.off .l1 {
		font-size: 18px;
		line-height: 23.5px;
		font-weight: 500;
	}
	.off .l2 {
		font-size: 15px;
		line-height: 23.5px;
		color: var(--mut);
	}
</style>
