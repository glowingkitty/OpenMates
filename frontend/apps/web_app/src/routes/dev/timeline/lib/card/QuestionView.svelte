<!--
  QuestionView: "Needs your input" full screen (prototype `.qv`, pictures q1, q2, L_q).
  Picture, what is missing, why, and the choices. "Take a photo" opens the camera and
  "Upload a file" the file picker; the picked file goes into the text field with the card
  open, so it is sent with the next words. Other choices are sent as the answer at once;
  with `multiple`, choices are toggled and sent with the "Continue with ..." pill.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { cardName, nav } from '../core/nav.svelte';
	import type { QuestionChoice } from '../core/types';
	import { addAttachment, showToast } from '../input/inputState.svelte';
	import PhotoView from './PhotoView.svelte';
	import type { OpenQuestion } from './question';
	import { S } from './strings';

	let {
		cardId,
		open,
		pictureUrl,
		prevId,
		nextId,
		onGo,
		chatButton,
		onAnswer
	}: {
		cardId: string;
		open: OpenQuestion;
		pictureUrl: string | undefined;
		prevId: string | undefined;
		nextId: string | undefined;
		onGo: (id: string) => void;
		/** Stands next to the "Continue with ..." pill, in the same row. */
		chatButton: Snippet;
		onAnswer: (picked: QuestionChoice[]) => Promise<void>;
	} = $props();

	let picked = $state<string[]>([]);
	let sending = $state(false);
	let photo = $state(false);
	let file = $state<HTMLInputElement>();

	const q = $derived(open.question);
	const short = $derived(q.choices.every((c) => c.label.length <= 3));
	const chosen = $derived(q.choices.filter((c) => picked.includes(c.id)));

	const ICONS: Record<string, string> = { camera: 'c', file: 'fi' };
	function iconOf(c: QuestionChoice): string | undefined {
		if (c.action && ICONS[c.action]) return ICONS[c.action];
		const t = c.label.toLowerCase();
		if (t.includes('email')) return 'ml';
		if (t.startsWith('leave') || t.startsWith('skip') || t === 'no') return 'x';
		return undefined;
	}

	async function send(list: QuestionChoice[]): Promise<void> {
		if (sending || list.length === 0) return;
		sending = true;
		try {
			await onAnswer(list);
		} catch (error) {
			console.error('[timeline/card] sending the answer failed', error);
			showToast(S.answerFailed, true);
		} finally {
			sending = false;
		}
	}

	function choose(c: QuestionChoice): void {
		if (c.action === 'camera') {
			photo = true;
			return;
		}
		if (c.action === 'file') return file?.click();
		if (q.multiple) {
			picked = picked.includes(c.id) ? picked.filter((id) => id !== c.id) : [...picked, c.id];
			return;
		}
		void send([c]);
	}

	function pickedFiles(e: Event): void {
		const input = e.currentTarget as HTMLInputElement;
		const files = [...(input.files ?? [])];
		input.value = '';
		attach(files);
	}

	/** Into the text field, so the user sees it once more before it is sent. */
	function attach(files: File[]): void {
		photo = false;
		for (const f of files) addAttachment(f);
		if (files.length > 0) nav.typing = true;
	}

	const continueLabel = $derived(
		chosen.length === 0 ? '' : `${S.continueWith} ${chosen.map((c) => c.label).join(chosen.length === 2 ? ' and ' : ', ')}`
	);
</script>

<div class="qv" data-testid="tl-question">
	{#if pictureUrl}
		<div class="qp"><span class="pic tl-glide" style:background-image="url({pictureUrl})" style:view-transition-name={cardName(cardId, 'open')}></span></div>
	{/if}
	<div class="qd">
		<div>
			<h1>{q.heading}</h1>
			{#if q.text}<p>{q.text}</p>{/if}
		</div>
		<div class:opm={short} class:opl={!short}>
			{#each q.choices as c (c.id)}
				{@const icon = short ? undefined : iconOf(c)}
				<button
					aria-pressed={picked.includes(c.id)}
					disabled={sending}
					onclick={() => choose(c)}
					data-testid="tl-choice"
				>
					{#if icon}<Glyph name={icon} size={20} width={2.2} />{/if}
					{c.label}
				</button>
			{/each}
		</div>
	</div>
	<input data-testid="tl-question-file-input" bind:this={file} type="file" multiple hidden onchange={pickedFiles} />
</div>

{#if photo}
	<PhotoView onPhoto={(f) => attach([f])} onClose={() => (photo = false)} onPickFile={() => file?.click()} />
{/if}

{#if nav.device === 'laptop'}
	{#if prevId}
		<button class="chv l" aria-label={S.previous} data-testid="tl-step-prev" onclick={() => prevId && onGo(prevId)}
			><Glyph name="cl" size={26} width={2.4} /></button
		>
	{/if}
	{#if nextId}
		<button class="chv r" aria-label={S.next} data-testid="tl-step-next" onclick={() => nextId && onGo(nextId)}
			><Glyph name="cr" size={26} width={2.4} /></button
		>
	{/if}
{/if}

{#if !nav.typing}
	<div class="ga">
		{#if q.multiple && chosen.length > 0}
			<button class="pill" data-testid="tl-choice-continue" disabled={sending} onclick={() => send(chosen)}>{continueLabel}</button>
		{/if}
		{@render chatButton()}
	</div>
{/if}

<style>
	.qv {
		flex: 1;
		overflow-y: auto;
		padding: 6px 0 12px;
		scrollbar-width: none;
	}
	.qp {
		display: block;
		padding: 0 12px;
	}
	.pic {
		display: block;
		aspect-ratio: 1.6;
		background-color: var(--ground);
		background-size: cover;
		background-position: center;
		border-radius: 22px;
		box-shadow: inset 0 0 0 1px var(--line);
	}
	.qd {
		padding: 20px 22px 0;
		display: grid;
		gap: 20px;
	}
	h1 {
		font-size: 24px;
		font-weight: 700;
		line-height: 1.18;
		margin: 0 0 10px;
		text-wrap: balance;
	}
	p {
		font-size: 16.5px;
		line-height: 1.5;
		color: var(--mut);
		margin: 0;
	}
	.opm {
		display: flex;
		gap: 10px;
	}
	.opm button {
		flex: 1;
		height: 58px;
		border-radius: 19px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 700;
		font-size: 20px;
	}
	.opl {
		display: grid;
		gap: 9px;
	}
	.opl button {
		height: 52px;
		border-radius: 19px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		padding: 0 20px;
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 12px;
		text-align: left;
	}
	button[aria-pressed='true'] {
		background: var(--main-a);
		color: white;
	}
	.ga {
		flex: none;
		display: flex;
		gap: 10px;
		align-items: center;
		justify-content: center;
		padding: 8px 16px 2px;
		min-height: 62px;
	}
	.chv {
		position: absolute;
		top: 50%;
		margin-top: -27px;
		width: 54px;
		height: 54px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
	}
	.l {
		left: 34px;
	}
	.r {
		right: 34px;
	}
	.pill {
		justify-content: center;
		background: var(--ink);
		color: var(--bg);
		height: 52px;
		border-radius: 26px;
		padding: 0 24px;
		font-weight: 600;
		font-size: 15px;
	}
	:global(.lap) .qv {
		display: grid;
		justify-content: center;
		align-content: center;
		gap: 4px;
		padding: 0;
	}
	:global(.lap) .qp {
		width: min(640px, calc(100% - 2 * var(--tl-gutter, 24px)));
		margin: 0 auto;
		padding: 0;
	}
	:global(.lap) .qd {
		/* Clear of the side arrows, which end 88px from the side. */
		width: min(900px, calc(100% - 192px));
		margin: 0 auto;
		grid-template-columns: 1.4fr 1fr;
		gap: 36px;
		align-items: center;
		padding: 16px 0 0;
	}
</style>
