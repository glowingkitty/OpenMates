<!--
  InputBar: the bottom of the timeline interface when no call runs (prototype `foot()`).
  Three buttons (keyboard, big microphone, plus) that shrink while the content scrolls, the
  plus menu (only the choices; the field comes after
  picking) and, while typing, the text field with model choice. Tap the big button: call,
  never the text field; a call that cannot start says so in its bar. Hold it: dictate while
  holding (let go: the text waits, not sent; slide up while holding: hands-free). Moving up or
  down first starts nothing: that swipe opens the conversation. On a laptop typing anywhere
  opens the field and files can be dropped anywhere. Entry component: no props, reads nav and
  the input state.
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
	import { input, showToast, addAttachment } from './inputState.svelte';
	import { dictation } from './dictation.svelte';
	import { moveFiles } from './drafts';
	import { dropLink } from './linkDraft.svelte';
	import { handDrawingToField } from '../draw/handoff';
	import { loadQuery } from '../shell/urlState';
	import { startCall } from '../call/api.svelte';
	import { S } from './strings';
	import './bar.css';
	import { visitor } from '../shell/visitor.svelte';

	/** Hold time before dictation starts. Longer than the prototype's 380 ms, which a firm press to call can last. */
	const HOLD_MS = 500;
	/** On a busy page the timer can run before the finger's lift is reported; it gets this long. */
	const LATE_MS = 60;
	/** A lifted finger's click follows within this time. */
	const LATE_CLICK_MS = 350;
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

	// Also while the field is closed: every card keeps its own files.
	$effect.pre(() => moveFiles());

	function tap(): void {
		// A call belongs to an account.
		if (visitor.here) return dictate(2);
		input.plusOpen = false;
		dropLink();
		void startCall();
	}

	let holdTimer: ReturnType<typeof setTimeout> | undefined;
	let pressY = 0;
	/** When the finger came down, by the touch's own clock: a busy page reports touches late. */
	let pressedAt = 0;
	let held = false;
	let swiped = false;

	function openField(): void {
		input.plusOpen = false;
		nav.typing = true;
		// Under the opened conversation the strokes stay on their result.
		if (nav.drawer) return;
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
		pressedAt = e.timeStamp;
		held = false;
		swiped = false;
		clearTimeout(holdTimer);
		const hold = (): void => {
			held = true;
			dictate(1);
		};
		holdTimer = setTimeout(() => {
			const late = performance.now() - pressedAt > HOLD_MS + LATE_MS;
			if (late) holdTimer = setTimeout(hold, LATE_MS);
			else hold();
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

	/**
	 * The text field took this button's place while the finger held it, and the browser sends the
	 * press's click to whatever lies there now: the model choice.
	 */
	function dropLateClick(): void {
		const drop = (e: MouseEvent): void => {
			e.preventDefault();
			e.stopPropagation();
		};
		window.addEventListener('click', drop, { capture: true, once: true });
		setTimeout(() => window.removeEventListener('click', drop, { capture: true }), LATE_CLICK_MS);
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
		if (e.type === 'pointerup') dropLateClick();
		if (e.type === 'pointerup' && e.timeStamp - pressedAt < HOLD_MS) {
			// The page was busy and learned too late that the finger had left: it was a tap.
			dictation.drop();
			nav.typing = false;
			tap();
			return;
		}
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
				aria-label={visitor.here ? S.mic : S.micCall}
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
</div>

<style>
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
