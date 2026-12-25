<!--
  InputBar: the bottom of the timeline interface when no call runs (prototype `foot()`).
  Three buttons (keyboard, big microphone, plus) that shrink while the content scrolls, the
  plus menu (only the choices; the field comes after
  picking) and, while typing, the text field with model choice. Tap the big button: call,
  while the call module says so (`tapCalls`); without it, dictate hands-free until the
  microphone is tapped again. Hold it: dictate while holding (let go: the
  text waits, not sent; slide up while holding: hands-free). Moving up or down first
  starts nothing: that swipe opens the conversation. On a laptop
  typing anywhere opens the field and files can be dropped anywhere. Entry component: no props, reads nav and the input state.
-->
<script module lang="ts">
	/** The bar comes back after every call; the opened address counts only the first time. */
	let linkRead = false;
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import Composer from './Composer.svelte';
	import PlusMenu from './PlusMenu.svelte';
	import Toast from './Toast.svelte';
	import { input, showToast, addAttachment } from './inputState.svelte';
	import { dictation } from './dictation.svelte';
	import { moveFiles } from './drafts';
	import { handDrawingToField } from '../draw/handoff';
	import { loadQuery } from '../shell/urlState';
	import { loadCall, type CallModule } from '../card/peers';
	import { S } from './strings';
	import { visitor } from '../shell/visitor.svelte';

	/** Hold time before dictation starts (prototype: 380 ms). */
	const HOLD_MS = 380;
	/** Slide up this far while holding to lock dictation. */
	const LOCK_PX = 60;
	/** A finger that moved further than this was not tapping. */
	const TAP_PX = 36;

	onMount(() => {
		// Dev states asked for by the opened address: `plus=1`, `models=1`.
		if (!linkRead) {
			linkRead = true;
			if (loadQuery.get('plus') === '1') input.plusOpen = true;
			if (loadQuery.get('models') === '1') {
				nav.typing = true;
				input.modelOpen = true;
			}
		}
	});

	/** Loaded before the tap, because nothing may be awaited between the tap and startCall(). */
	let callModule = $state.raw<CallModule | undefined>();
	onMount(() => {
		loadCall()
			.then((module) => (callModule = module))
			.catch((err: unknown) => {
				console.error('[timeline/input] the call module did not load', err);
				showToast(err instanceof Error ? err.message : String(err), true);
			});
	});

	// Also while the field is closed: every card keeps its own files.
	$effect.pre(() => moveFiles());

	function tap(): void {
		// A call belongs to an account.
		if (visitor.here || !callModule?.tapCalls) return dictate(2);
		input.plusOpen = false;
		callModule.startCall().catch((err: unknown) => {
			console.error('[timeline/input] the call did not start', err);
			showToast(err instanceof Error ? err.message : String(err), true);
		});
	}

	let holdTimer: ReturnType<typeof setTimeout> | undefined;
	let pressY = 0;
	let held = false;
	let swiped = false;

	function openField(): void {
		input.plusOpen = false;
		nav.typing = true;
		// Strokes on the opened result go with the words as a marked screenshot.
		handDrawingToField().catch((err: unknown) =>
			showToast(err instanceof Error ? err.message : String(err), true)
		);
	}

	function togglePlus(): void {
		input.plusOpen = !input.plusOpen;
	}

	/** 1 = while the button is held, 2 = hands-free (inputState). */
	function dictate(how: 1 | 2): void {
		input.dictation = how;
		input.plusOpen = false;
		nav.typing = true;
		void dictation.start();
	}

	function onMicDown(e: PointerEvent): void {
		if (e.button !== 0) return;
		pressY = e.clientY;
		held = false;
		swiped = false;
		clearTimeout(holdTimer);
		holdTimer = setTimeout(() => {
			held = true;
			dictate(1);
		}, HOLD_MS);
		window.addEventListener('pointermove', onMicMove);
		window.addEventListener('pointerup', onMicUp, { once: true });
		window.addEventListener('pointercancel', onMicUp, { once: true });
	}

	function onMicMove(e: PointerEvent): void {
		if (!held && Math.abs(pressY - e.clientY) > TAP_PX) {
			// A swipe that opens the conversation: neither a tap nor a hold, however slow it is.
			swiped = true;
			clearTimeout(holdTimer);
		}
		if (held && input.dictation === 1 && pressY - e.clientY > LOCK_PX) {
			input.dictation = 2;
			showToast(S.dictationLocked);
		}
	}

	function onMicUp(e: PointerEvent): void {
		clearTimeout(holdTimer);
		window.removeEventListener('pointermove', onMicMove);
		window.removeEventListener('pointerup', onMicUp);
		window.removeEventListener('pointercancel', onMicUp);
		if (!held) {
			// A swipe or a gesture of the system is no tap.
			if (e.type === 'pointerup' && !swiped) tap();
			return;
		}
		// Let go: the text waits in the field, it is not sent. Locked dictation keeps listening.
		if (input.dictation === 1) void dictation.stop();
	}

	function onMicKey(e: KeyboardEvent): void {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			tap();
		}
	}

	// Laptop: simply starting to type opens the field with that first key.
	function onWindowKey(e: KeyboardEvent): void {
		if (nav.device !== 'laptop' || nav.typing || nav.inCall || input.cameraOpen) return;
		if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
		const t = e.target as HTMLElement | null;
		if (t?.closest('input,textarea,select,[contenteditable]')) return;
		// The space bar presses the button that has the focus.
		if (e.key === ' ' && t?.closest('button,a,summary,[role="button"]')) return;
		e.preventDefault();
		pendingKey = e.key;
		openField();
	}
	let pendingKey = $state<string | null>(null);

	// Files can be dropped anywhere.
	let dragDepth = 0;
	function hasFiles(e: DragEvent): boolean {
		return !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
	}
	function onDragEnter(e: DragEvent): void {
		if (!hasFiles(e)) return;
		dragDepth++;
		input.dragging = true;
	}
	function onDragLeave(e: DragEvent): void {
		if (!hasFiles(e)) return;
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) input.dragging = false;
	}
	function onDragOver(e: DragEvent): void {
		if (hasFiles(e)) e.preventDefault();
	}
	function onDrop(e: DragEvent): void {
		if (!hasFiles(e)) return;
		e.preventDefault();
		dragDepth = 0;
		input.dragging = false;
		const files = [...(e.dataTransfer?.files ?? [])];
		if (files.length === 0) return;
		for (const f of files) addAttachment(f);
		openField();
	}
</script>

<svelte:window
	onkeydown={onWindowKey}
	ondragenter={onDragEnter}
	ondragleave={onDragLeave}
	ondragover={onDragOver}
	ondrop={onDrop}
/>

<div class="foot" class:away={input.cameraOpen} data-testid="tl-input">
	{#if nav.typing}
		<Composer bind:pendingKey />
	{:else}
		{#if input.plusOpen}
			<div class="ats"><PlusMenu /></div>
		{/if}
		<div class="bar" class:s={input.small} class:under={nav.drawer && nav.device !== 'laptop'} data-testid="tl-bar">
			<button class="b" data-testid="tl-type" aria-label={S.type} onclick={openField}>
				<Glyph name="k" size={28} />
			</button>
			<button
				class="b call"
				data-testid="tl-mic"
				aria-label={callModule?.tapCalls && !visitor.here ? S.micCall : S.mic}
				onpointerdown={onMicDown}
				onkeydown={onMicKey}
				oncontextmenu={(e) => e.preventDefault()}
			>
				<Glyph name="m" size={40} width={2.2} />
			</button>
			<button
				class="b"
				aria-label={S.add}
				aria-expanded={input.plusOpen}
				onclick={togglePlus}
				data-testid="tl-plus"
			>
				<Glyph name={input.plusOpen ? 'x' : 'p'} size={29} />
			</button>
		</div>
	{/if}
	{#if input.dragging}
		<div class="drop" aria-hidden="true">{S.dropHere}</div>
	{/if}
	<Toast />
</div>

<style>
	.foot {
		flex: none;
		display: flex;
		flex-direction: column;
		position: relative;
		z-index: 22;
	}
	.away {
		display: none;
	}
	.bar {
		view-transition-name: bar;
		flex: none;
		display: flex;
		justify-content: center;
		align-items: center;
		gap: 36px;
		padding: 14px 0 26px;
		z-index: 4;
		transition: padding 0.3s;
	}
	/* Phone: the open conversation ends at the bar, so the bar continues its surface. */
	.bar.under {
		background: var(--card);
	}
	.bar .b {
		width: 56px;
		height: 56px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		transition:
			width 0.3s,
			height 0.3s;
	}
	.bar .call {
		width: 84px;
		height: 84px;
		color: white;
		background: linear-gradient(135deg, var(--main-a) 9%, var(--main-b) 90%);
		box-shadow: 0 8px 20px rgba(72, 103, 205, 0.38);
		touch-action: none;
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
	}
	.bar.s {
		padding: 9px 0 20px;
	}
	.bar.s .b {
		width: 46px;
		height: 46px;
	}
	.bar.s .call {
		width: 58px;
		height: 58px;
	}
	.bar :global(svg) {
		pointer-events: none;
	}
	.ats {
		flex: none;
	}
	.drop {
		position: fixed;
		inset: 12px;
		border-radius: 30px;
		border: 3px dashed var(--bi);
		background: color-mix(in srgb, var(--bg) 70%, transparent);
		display: grid;
		place-items: center;
		font-weight: 600;
		font-size: 18px;
		color: var(--bi);
		z-index: 60;
		pointer-events: none;
	}
</style>
