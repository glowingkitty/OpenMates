<!--
  Composer: the text field that replaces the three buttons (prototype `comp()`, pictures
  "inline", "model", "L_type"). Several lines, pictures inside the text where they were
  added, plus / dictate / model choice / close / send in one row. Closing keeps the draft;
  every card has its own (drafts.ts).
  Enter sends on a laptop (Shift+Enter: new line); on a phone Enter is a new line.
-->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import ModelMenu from './ModelMenu.svelte';
	import ModelList from './ModelList.svelte';
	import ModelBars from './ModelBars.svelte';
	import ModelSign from './ModelSign.svelte';
	import AgentSign from './AgentSign.svelte';
	import AgentWhere from './AgentWhere.svelte';
	import { AGENTS, localAgents } from './localAgents.svelte';
	import { localAgentLinkChanges, localAgentOf, type LocalAgentChat } from '@openmates/ui/src/services/localAgentChat';
	import { modelsMetadata } from '@openmates/ui/src/data/modelsMetadata';
	import { aiModelSelectionValue } from '@openmates/ui/src/utils/aiModelSelection';
	import PlusMenu from './PlusMenu.svelte';
	import { input, addAttachment, removeAttachment } from './inputState.svelte';
	import { dictation } from './dictation.svelte';
	import { draftPlace, fieldOpened, goesAlong, inField, keepWords, moveFiles, wordsOf } from './drafts';
	import { submit } from './send';
	import { restoreStoredDraft } from './storedDraft';
	import { linkDraft, stillFromLink, takeLink } from './linkDraft.svelte';
	import { startCall } from '../call/api.svelte';
	import { closesAfterSending } from './closesAfterSending';
	import { markPrivate, openAt } from './privateDetails.svelte';
	import PrivateLine from './PrivateLine.svelte';
	import PrivateMarks from './PrivateMarks.svelte';
	import { getReadyToSend, type Part } from './composerSend';
	import { onDrawingBack } from '../draw/handoff';
	import { S } from './strings';
	import { askLogin } from '../shell/session.svelte';
	import { visitor } from '../shell/visitor.svelte';

	let { pendingKey = $bindable() }: { pendingKey: string | null } = $props();

	/** Stands for a file while the field's text is read (private use character). */
	const MARK = '\uE000';

	let ed: HTMLDivElement;
	let empty = $state(true);
	/** False once this field has been closed; a field opened later is another one. */
	let here = true;

	/** The message of this place is on its way; its words stay here until it has left. */
	const busy = $derived(input.onTheWay.includes(draftPlace()));
	const chosenModel = $derived(
		input.model === 'chosen' ? modelsMetadata.find((m) => aiModelSelectionValue(m) === input.chosenModelId) : undefined
	);
	/** The program on the person's computer behind the open chat; that stays as it is. */
	let agentHere = $state.raw<LocalAgentChat | null>(null);
	const openChat = $derived(draftPlace());
	$effect(() => {
		const id = openChat;
		void input.onTheWay.length;
		void $localAgentLinkChanges; // Handed over to OpenMates, the chat is an ordinary one.
		if (!id) {
			agentHere = null;
			return;
		}
		let current = true;
		localAgentOf(id).then(
			(found) => current && (agentHere = found),
			(error: unknown) => console.error('[timeline/input] reading what answers the chat failed', error)
		);
		return () => (current = false);
	});
	const agent = $derived(agentHere ?? (openChat === '' ? localAgents.chosen : null));
	const modelLabel = $derived(
		agent
			? AGENTS[agent.agent].name
			: input.model === 'auto' || input.model === 'agent'
			? S.model.auto[0]
			: input.model === 'fast'
				? S.model.fast[0]
				: input.model === 'thorough'
					? S.model.thorough[0]
					: (input.chosenModelName ?? S.model.choose[0])
	);

	/** "Haiku 5.5" for "Claude Haiku 5.5": the logo already says whose it is. A name such as "GPT-5" stays whole. */
	const shortName = $derived(/^[^\s\d]+\s+(?=.*[a-z])(.+)$/i.exec(chosenModel?.name ?? '')?.[1]);
	let nameBox = $state<HTMLSpanElement>();
	let cut = $state(false);
	const short = $derived(cut && !agent && !!shortName);
	let windowWidth = $state(0);
	$effect(() => {
		void [modelLabel, windowWidth];
		cut = false;
		// Measured with the whole name in place, before the screen is painted.
		void tick().then(() => (cut = !!nameBox && nameBox.scrollWidth > nameBox.clientWidth));
	});

	function refreshEmpty(): void {
		empty = !ed || (ed.innerText.trim() === '' && !ed.querySelector('[data-att]'));
	}

	function caretToEnd(): void {
		const sel = getSelection();
		if (!sel) return;
		sel.selectAllChildren(ed);
		sel.collapseToEnd();
	}

	/** Puts a node at the caret when the caret is inside the field, else at the end. */
	function insertNode(node: Node): void {
		const sel = getSelection();
		const inside = sel && sel.rangeCount > 0 && ed.contains(sel.getRangeAt(0).commonAncestorContainer);
		if (inside && sel) {
			const r = sel.getRangeAt(0);
			r.deleteContents();
			r.insertNode(node);
			r.setStartAfter(node);
			r.collapse(true);
			sel.removeAllRanges();
			sel.addRange(r);
		} else {
			ed.append(node);
			caretToEnd();
		}
	}

	function nodeFor(id: string): HTMLElement | null {
		return ed.querySelector(`[data-att="${CSS.escape(id)}"]`);
	}

	/** Every attachment appears once inside the text: a picture, or the file name. */
	function placeAttachments(): void {
		if (!ed) return;
		for (const a of input.attachments) {
			if (nodeFor(a.id)) continue;
			let el: HTMLElement;
			if (a.url) {
				const img = document.createElement('img');
				img.src = a.url;
				img.alt = a.fromDrawing ? 'Your drawing' : a.file.name;
				img.className = a.fromDrawing ? 'att drawn' : 'att';
				el = img;
			} else {
				el = document.createElement('span');
				el.className = 'att file';
				el.textContent = a.file.name;
				el.contentEditable = 'false';
			}
			el.dataset.att = a.id;
			if (a.fromDrawing) {
				ed.prepend(el, document.createTextNode('\u00a0'));
				caretToEnd();
			} else {
				insertNode(el);
				insertNode(document.createTextNode('\u00a0'));
			}
		}
		refreshEmpty();
	}

	/** Attachments removed from the text (backspace) are dropped. */
	function syncRemoved(): void {
		for (const a of [...input.attachments]) if (!nodeFor(a.id)) removeAttachment(a.id);
		refreshEmpty();
	}

	$effect(() => {
		// Re-run whenever attachments are added from the plus menu, a drop, a paste or a drawing.
		void input.attachments.length;
		void tick().then(placeAttachments);
	});

	$effect(() => {
		// Dictated text streams into the field.
		const t = dictation.text;
		const active = dictation.active;
		// After stopping, the final (corrected) text still lands in the open dictation span.
		if (!ed || (!active && !ed.querySelector('span[data-dictation]'))) return;
		dictation.render(ed, t);
		refreshEmpty();
	});

	/** The place whose words are in the field. */
	let place = draftPlace();

	/** Files already sent or removed leave the draft; the others stay where they were. */
	function dropGoneFiles(): void {
		for (const el of ed.querySelectorAll<HTMLElement>('[data-att]')) {
			if (!input.attachments.some((a) => a.id === el.dataset.att)) el.remove();
		}
	}

	// Another card opens or this one closes while the field is open: the field stays, its words change.
	$effect(() => {
		const next = draftPlace();
		if (next === place) return;
		moveFiles();
		if (goesAlong()) {
			keepWords(place, '');
			ed.insertAdjacentHTML('afterbegin', wordsOf(next));
		} else {
			dictation.settle(ed);
			keepWords(place, ed.innerHTML);
			ed.innerHTML = wordsOf(next);
			dropGoneFiles();
			input.notSent = null;
		}
		place = next;
		void restoreStoredDraft(next).catch((err: unknown) => console.error('[timeline/input] the stored draft was not read', err));
		// The button that led here is gone and took the focus along. On a phone this would raise the keyboard.
		if (nav.device === 'laptop') ed.focus({ preventScroll: true });
		caretToEnd();
		placeAttachments();
	});

	onMount(() => {
		ed.innerHTML = wordsOf(place);
		void restoreStoredDraft(place).catch((err: unknown) => console.error('[timeline/input] the stored draft was not read', err));
		dropGoneFiles();
		if (!dictation.active) dictation.settle(ed);
		ed.focus({ preventScroll: true });
		caretToEnd();
		// A file picked or dropped before the field was open is not in the text yet.
		placeAttachments();
		if (pendingKey) {
			document.execCommand('insertText', false, pendingKey);
			pendingKey = null;
		}
		refreshEmpty();
		getReadyToSend();
		const closed = fieldOpened({
			place: () => place,
			read: () => ed.innerHTML,
			write: (html) => {
				ed.innerHTML = html;
				dropGoneFiles();
				refreshEmpty();
				caretToEnd();
			}
		});
		return () => {
			here = false;
			closed();
			keepWords(place, ed.innerHTML);
		};
	});

	// Words of a link go into the field of a new message only while it is empty.
	$effect(() => {
		if (linkDraft.waiting === undefined || draftPlace() !== '') return;
		const words = takeLink();
		refreshEmpty();
		if (!words || !empty || input.attachments.length > 0 || dictation.active) return;
		ed.focus({ preventScroll: true });
		caretToEnd();
		// As typed text: nothing in it is read as markup.
		document.execCommand('insertText', false, words);
		linkDraft.shown = words;
	});
	const fromLink = $derived(linkDraft.shown !== undefined && draftPlace() === '');

	function onInput(): void {
		stillFromLink(ed.innerText);
		input.notSent = null;
		syncRemoved();
	}

	function onPaste(e: ClipboardEvent): void {
		const files = [...(e.clipboardData?.files ?? [])];
		if (files.length > 0) {
			e.preventDefault();
			for (const f of files) addAttachment(f);
			return;
		}
		// Plain text only, so no foreign markup enters the message.
		const text = e.clipboardData?.getData('text/plain');
		if (text != null) {
			e.preventDefault();
			document.execCommand('insertText', false, text);
		}
	}

	function onKey(e: KeyboardEvent): void {
		if (e.key === 'Enter' && !e.shiftKey && nav.device === 'laptop') {
			e.preventDefault();
			void send();
		}
		if (e.key === 'Escape') {
			// Only the field closes; the opened card stays.
			e.stopPropagation();
			close();
		}
	}

	function close(): void {
		keepWords(place, ed.innerHTML);
		input.plusOpen = false;
		input.modelOpen = false;
		if (dictation.active) void dictation.stop();
		onDrawingBack(ed);
		nav.typing = false;
	}

	/** Words and files in the order they stand in the field. */
	function fieldParts(): Part[] {
		// innerText keeps the line breaks only for drawn elements, so a copy is laid out off screen.
		const copy = ed.cloneNode(true) as HTMLElement;
		const files: File[] = [];
		for (const el of copy.querySelectorAll<HTMLElement>('[data-att]')) {
			const a = input.attachments.find((x) => x.id === el.dataset.att);
			el.replaceWith(a ? MARK : '');
			if (a) files.push(a.file);
		}
		copy.removeAttribute('data-testid');
		copy.style.cssText = 'position:fixed;left:-9999px;top:0;max-height:none';
		ed.parentElement?.append(copy);
		const pieces = copy.innerText.replace(/\u00a0/g, ' ').split(MARK);
		copy.remove();
		return pieces.flatMap((piece, i): Part[] => [
			...(piece.trim() ? [piece.trim()] : []),
			...(files[i] ? [files[i]] : [])
		]);
	}

	async function send(): Promise<void> {
		if (busy) return;
		if (dictation.active) await dictation.stop();
		const parts = fieldParts();
		if (parts.length === 0) return;
		// The field may be closed, opened again or show another card by the time the message has left.
		const from = place;
		if (from === '') linkDraft.shown = undefined;
		const taken = { html: ed.innerHTML, files: input.attachments.map((a) => a.id) };
		if (!(await submit(parts, taken))) return;
		if (closesAfterSending({ samePlace: inField(from), stillOpen: here, empty, dictating: dictation.active })) nav.typing = false;
	}

	function toggleDictation(): void {
		if (dictation.active) void dictation.stop();
		else if (fromLink && !visitor.here && stillFromLink(ed.innerText)) {
			// What the hint above the words says: the sentence is said in a call instead.
			linkDraft.shown = undefined;
			ed.textContent = '';
			close();
			void startCall();
		} else {
			input.dictation = 2;
			void dictation.start();
		}
	}
</script>

<svelte:window bind:innerWidth={windowWidth} />

{#if input.plusOpen}
	<div class="ats"><PlusMenu /></div>
{/if}
{#if input.modelListOpen}
	<ModelList />
{:else if input.modelOpen}
	<div class="ats"><ModelMenu /></div>
{/if}
<div class="comp" data-testid="tl-composer">
	{#if busy && input.checking}
		<p class="checking" role="status" data-testid="tl-checking">
			{S.checking}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
		</p>
	{:else if input.notSent !== null}
		<p class="notsent" role="alert">
			{#if input.notSent && input.notSent === visitor.refused}
				<button type="button" onclick={askLogin} data-testid="tl-needs-account">{S.notSentYet} {input.notSent}</button>
			{:else if input.notSent}
				<span data-testid="tl-cannot-add">{input.notSent}</span>
			{:else}
				<button type="button" onclick={() => void send()} data-testid="tl-not-sent">{S.notSent}</button>
			{/if}
		</p>
	{:else if fromLink}
		<p class="checking" data-testid="tl-link-hint">{S.fromLink}</p>
	{/if}
	{#if agent}<AgentWhere computer={agent.computer} folder={agent.folder} fixed={!!agentHere} />{/if}
	<div class="words">
		<PrivateMarks />
		<div
			bind:this={ed}
			use:markPrivate
			class="ed"
			class:empty
			data-placeholder={S.placeholder}
			contenteditable="true"
			role="textbox"
			tabindex="0"
			aria-multiline="true"
			aria-label={S.message}
			oninput={onInput}
			onpaste={onPaste}
			onkeydown={onKey}
			onclick={(e) => openAt(e.clientX, e.clientY)}
			data-testid="tl-field"
		></div>
	</div>
	<PrivateLine />
	<div class="r">
		<button
			class="chatb"
			onclick={() => {
				input.modelOpen = false;
				input.plusOpen = !input.plusOpen;
			}}
			data-testid="tl-field-plus"
			aria-label={S.add}
			aria-expanded={input.plusOpen}><Glyph name={input.plusOpen ? 'x' : 'p'} size={23} /></button
		>
		<button
			class="chatb"
			class:rec={dictation.active}
			aria-label={fromLink && !visitor.here ? S.call : S.dictate}
			aria-pressed={dictation.active}
			onclick={toggleDictation}
			data-testid="tl-dictate"><Glyph name="m" size={23} /></button
		>
		<button
			class="mdl"
			class:tight={short || (cut && !!agent)}
			class:whole={cut && !!agent}
			disabled={!!agentHere}
			onclick={() => {
				input.plusOpen = false;
				input.modelOpen = !input.modelOpen;
			}}
			data-testid="tl-model"
			aria-expanded={input.modelOpen}
		>
			{#if agent}
				<AgentSign agent={agent.agent} size={22} />
			{:else if chosenModel}
				<span class="sign"><ModelSign model={chosenModel} size={22} /></span>
			{:else if input.model === 'auto' || input.model === 'chosen' || input.model === 'agent'}
				<Glyph name={input.model === 'chosen' ? 'li' : 'sp'} size={19} width={2} />
			{:else}
				<ModelBars n={input.model === 'fast' ? 1 : 3} small />
			{/if}
			<span class="ml" bind:this={nameBox} title={chosenModel?.name}>{short ? shortName : modelLabel}</span>
			{#if !short && !agentHere && !(cut && agent)}<Glyph name="d" size={16} width={2.6} />{/if}
		</button>
		<button class="chatb push" data-testid="tl-field-close" aria-label={S.close} onclick={close}
			><Glyph name="d" size={23} /></button
		>
		<button
			class="chatb go"
			aria-label={S.send}
			disabled={busy}
			onclick={send}
			data-testid="tl-send"><Glyph name="up" size={23} width={2.6} /></button
		>
	</div>
</div>

<style>
	.ats {
		flex: none;
	}
	.comp {
		flex: none;
		margin: 0 12px 18px;
		background: var(--card);
		border-radius: 28px;
		box-shadow:
			inset 0 0 0 2px var(--line),
			0 -6px 26px rgba(38, 52, 110, 0.1);
		padding: 14px 10px 9px 18px;
		z-index: 22;
		view-transition-name: bar;
	}
	:global(.lap) .comp {
		width: min(760px, calc(100% - 2 * var(--tl-gutter, 24px)));
		margin: 0 auto 24px;
	}
	.checking {
		margin: 0 8px 6px 0;
		font-size: 14.5px;
		font-weight: 600;
		color: var(--mut);
	}
	.dots {
		display: inline-flex;
		gap: 3px;
		margin-left: 9px;
	}
	.dots i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--main-a);
		animation: checking 1.2s infinite;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.18s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.36s;
	}
	@keyframes checking {
		0%,
		60%,
		100% {
			transform: none;
			opacity: 0.45;
		}
		30% {
			transform: translateY(-4px);
			opacity: 1;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.dots i {
			animation: none;
		}
	}
	.notsent {
		margin: 0 8px 6px 0;
		font-size: 14.5px;
		font-weight: 600;
		color: var(--askt);
	}
	.notsent button {
		min-height: 44px;
		margin: -12px 0;
		/* Several lines push the words down instead of lying over them. */
		padding: 12px 0;
		border: 0;
		background: none;
		font: inherit;
		color: inherit;
		text-align: left;
	}
	.words {
		position: relative;
	}
	.ed {
		/* Above the marks, which lie behind the words. */
		position: relative;
		min-height: 28px;
		max-height: 220px;
		overflow: auto;
		outline: 0;
		font-size: 17px;
		line-height: 1.5;
		margin-right: 8px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.ed.empty::before {
		content: attr(data-placeholder);
		color: var(--mut);
		pointer-events: none;
	}
	.ed :global(img.att) {
		height: 64px;
		width: auto;
		border-radius: 12px;
		vertical-align: bottom;
		margin: 4px 5px;
	}
	.ed :global(.att.file) {
		display: inline-flex;
		align-items: center;
		height: 34px;
		padding: 0 12px;
		margin: 2px 4px;
		border-radius: 12px;
		background: var(--btn);
		color: var(--bi);
		font-size: 14.5px;
		font-weight: 500;
	}
	.r {
		display: flex;
		gap: 8px;
		align-items: center;
		margin-top: 10px;
	}
	.chatb {
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
	}
	.chatb.rec {
		background: var(--main-a);
		color: white;
	}
	.push {
		margin-left: auto;
	}
	.go {
		background: linear-gradient(135deg, var(--main-a), var(--main-b));
		color: white;
	}
	.go:disabled {
		opacity: 0.5;
	}
	.mdl {
		height: 44px;
		border-radius: 22px;
		padding: 0 12px 0 15px;
		font-size: 14.5px;
		font-weight: 600;
		color: var(--bi);
		background: var(--btn);
		display: flex;
		gap: 5px;
		align-items: center;
		max-width: 46%;
	}
	/* A phone: the room of the arrow goes to the name. */
	.mdl.tight {
		gap: 3px;
		padding: 0 9px 0 8px;
	}
	/* Claude Code and Codex have no shorter name. */
	.mdl.whole {
		padding: 0 7px 0 6px;
		font-size: 13.5px;
	}
	/* The bars stand over the corner of the logo. */
	.sign {
		display: inline-flex;
		flex: none;
		margin-right: 7px;
	}
	.tight .sign {
		margin-right: 5px;
	}
	.ml {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
