<!--
  PageView: one frame for every result (drawings l01 and following, `.skfv`): picture, title, one
  line, up to three facts, the content, and one line of buttons that is always in view: pen, main
  button, chat. Marks lie on top of the page and never change it; they go into the text field as a
  picture as soon as that opens.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import { addAttachment, input, showToast } from '../input/inputState.svelte';
	import { letterAt, linePath, PageMarks, wholeWords, wordBoxes, type Box, type Mark } from './marks.svelte';
	import { markedPicture } from './markedPicture';
	import PageMap from './PageMap.svelte';
	import PagePicture from './PagePicture.svelte';
	import PenRow from './PenRow.svelte';
	import type { ResultPage } from './resultPages';
	import { S } from './strings';
	import type { ViewButton } from './viewParts';

	let {
		page,
		viewGo = null,
		onViewGo,
		onEdit,
		onTalk
	}: {
		page: ResultPage;
		/** The button of the current app's view that stands for the main button. */
		viewGo?: ViewButton | null;
		onViewGo?: () => void;
		/** Changes the text itself; left out while the view does not offer it. */
		onEdit?: () => void;
		/** Ask about exactly this result. */
		onTalk?: () => void;
	} = $props();

	const marks = new PageMarks();
	let sheet = $state<HTMLElement>();
	let scroller = $state<HTMLElement>();
	let width = $state(0);
	let height = $state(0);
	const Body = $derived(page.body);

	// Coming back to a list: it stands where it was left.
	onMount(() => {
		if (scroller && page.top) scroller.scrollTop = page.top;
	});

	const words = $derived.by((): Box[] => {
		// The words move when the page changes its size.
		void width;
		void height;
		const el = sheet;
		return el ? marks.list.flatMap((m) => (m.kind === 'words' ? wordBoxes(m.range, el) : [])) : [];
	});

	/** Closes the pen; false when it was closed already (one step back). */
	export function closePen(): boolean {
		if (!marks.tool) return false;
		marks.tool = null;
		return true;
	}

	let from: ReturnType<typeof letterAt> = null;
	let making = false;

	const place = (e: PointerEvent, el: HTMLElement): [number, number] => {
		const r = el.getBoundingClientRect();
		return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
	};

	function down(e: PointerEvent): void {
		if (!marks.tool || !sheet || !e.isPrimary) return;
		e.preventDefault();
		if (marks.tool === 'words') {
			from = letterAt(e.clientX, e.clientY, sheet);
			if (!from) return;
			marks.add({ kind: 'words', range: wholeWords(from, from) });
		} else marks.add({ kind: 'line', colour: marks.tool, points: [place(e, sheet)] });
		making = true;
		sheet.setPointerCapture(e.pointerId);
	}

	function move(e: PointerEvent): void {
		const last = marks.list.at(-1);
		if (!making || !sheet || !last) return;
		if (last.kind === 'line') return marks.change({ ...last, points: [...last.points, place(e, sheet)] });
		const to = letterAt(e.clientX, e.clientY, sheet);
		if (from && to) marks.change({ kind: 'words', range: wholeWords(from, to) });
	}

	function up(): void {
		making = false;
		from = null;
	}

	/** The marks that are in the field already, and the file they became. */
	let given: { list: Mark[]; file: string } | null = null;

	async function give(el: HTMLElement, list: Mark[]): Promise<void> {
		const style = getComputedStyle(el);
		const file = await markedPicture(el, list, style.getPropertyValue('--bg').trim(), style.getPropertyValue('--marker-ink').trim());
		if (given?.list === list) given.file = addAttachment(file).id;
	}

	/** Puts what is marked into the field, once, in place of an earlier picture of it. */
	async function handOver(): Promise<void> {
		const el = sheet;
		const list = marks.list;
		marks.tool = null;
		if (!el || !list.length || given?.list === list) return;
		const old = given?.file;
		if (old) input.attachments = input.attachments.filter((a) => a.id !== old);
		given = { list, file: '' };
		try {
			await give(el, list);
		} catch (error) {
			given = null;
			console.error('[timeline/full] the marks could not go along', error);
			showToast(S.marksFailed, true);
		}
	}

	$effect(() => {
		if (nav.typing) untrack(() => void handOver());
	});

	/** The page may close for the chat, so the marks go along first. */
	async function talk(): Promise<void> {
		await handOver();
		onTalk?.();
	}

	// Sent or taken out of the field: the marks are done.
	$effect(() => {
		const there = input.attachments.map((a) => a.id);
		untrack(() => {
			if (!given?.file || there.includes(given.file)) return;
			given = null;
			marks.clear();
		});
	});
</script>

<div class="page" data-testid="tl-page" data-app={page.app}>
	<div class="sc" class:both={page.grid} class:still={!!marks.tool} data-testid="tl-page-scroll" bind:this={scroller} onscroll={(e) => (page.top = e.currentTarget.scrollTop)}>
		<!-- Marking is a way to show something; everything can be said in words as well. -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="in" class:list={page.list} class:paper={page.paper} class:grid={page.grid} bind:this={sheet} bind:clientWidth={width} bind:clientHeight={height} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up}>
			<svg class="words" aria-hidden="true">
				{#each words as b, i (i)}<rect x={b.x - 1} y={b.y} width={b.width + 2} height={b.height} rx="4" data-testid="tl-page-marked" />{/each}
			</svg>
			{#if page.pins?.length}<PageMap pins={page.pins} lines={page.lines} chatId={(page.content.found as { chatId?: string } | undefined)?.chatId} />{:else if !page.list && !page.plain}<PagePicture picture={page.picture} app={page.app} />{/if}
			{#if !page.paper && !page.grid}
				<h1 data-testid="tl-page-title">{page.title}</h1>
				<p class="line" data-testid="tl-page-source">{page.source}</p>
			{/if}
			{#if page.facts.length}
				<div class="facts" data-testid="tl-page-facts">
					{#each page.facts.slice(0, 3) as [value, name] (name)}<span><b>{value}</b><small>{name}</small></span>{/each}
				</div>
			{/if}
			{#if Body}<div data-testid="tl-page-body"><Body content={page.content} used={page.used} id={page.id} /></div>{/if}
			<svg class="lines" aria-hidden="true">
				{#each marks.list as m, i (i)}{#if m.kind === 'line'}<path d={linePath(m.points, width, height)} stroke={m.colour} data-testid="tl-page-line" />{/if}{/each}
			</svg>
		</div>
	</div>
	{#if !nav.typing}
		<div class="ga" data-testid="tl-page-buttons">
			{#if onEdit && !marks.tool}<button class="edit" class:corner={page.grid} aria-label={S.edit} data-testid="tl-page-edit" onclick={onEdit}
					><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4.500L19.500 9a2.100 2.100 0 00-3-3L5.500 17zM14 7.500l3 3M13 20h7" /></svg></button
				>{/if}
			{#if page.pen}<PenRow {marks} words={page.pen === 'text'} />{/if}
			{#if !marks.tool}
				{#if page.go}
					<a class="go" href={page.go.href} target="_blank" rel="noopener noreferrer" data-testid="tl-page-go">
						<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 5h6v6M19 5l-9 9M17 14v4a1.500 1.500 0 01-1.500 1.500h-9A1.500 1.500 0 015 18V9a1.500 1.500 0 011.500-1.500H10" /></svg>
						<span>{page.go.label}</span>
					</a>
				{:else if viewGo}
					<button class="go" disabled={viewGo.busy} data-testid="tl-page-go" onclick={onViewGo}>{#if page.goShowsView}<i class="play"><Glyph name="pl" size={20} /></i>{/if}<span>{viewGo.label || S.oneMoment}</span></button>
				{/if}
				{#if onTalk}<button class="talk" aria-label={S.talk} data-testid="tl-page-talk" onclick={talk}><Glyph name="ch" size={24} /></button>{/if}
			{/if}
		</div>
	{/if}
</div>

<style>
	.page {
		/* Drawn colours: blue is what the answer used, yellow is the person's own mark. */
		--used: #d5defc;
		--on-used: #17191e;
		--marker: #ffd84d;
		--on-marker: #2b2300;
		--marker-edge: #d99a00;
		--marker-ink: #ffd84d;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: var(--bg);
	}
	:global([data-theme='dark']) .page {
		--marker-ink: #7a6212;
	}
	.sc {
		flex: 1;
		min-height: 0;
		overflow: hidden auto;
		overscroll-behavior: contain;
	}
	.both {
		overflow: auto;
	}
	.in.grid {
		width: max-content;
		min-width: 100%;
		max-width: none;
		padding: 0 0 90px;
	}
	.still {
		overflow: hidden;
	}
	.in {
		position: relative;
		isolation: isolate;
		box-sizing: border-box;
		max-width: 560px;
		margin: 0 auto;
		padding: 6px 24px 22px;
	}
	.list h1 {
		margin-top: 12px;
	}
	:global(.lap) .in.list {
		max-width: 908px;
	}
	/* The ground of the sheet lies below the marker, so marked words stay readable. */
	.in.paper {
		--bg: #fff;
		--ink: #1b1d22;
		--marker-ink: #ffd84d;
		width: calc(100% - 20px);
		min-height: calc(100% - 14px);
		margin: 4px auto 10px;
		padding: 26px 24px 90px;
		border-radius: 14px;
		background: var(--bg);
		color: var(--ink);
		box-shadow: 0 1px 10px rgba(30, 40, 80, 0.14);
	}
	:global(.lap) .in.paper {
		max-width: 760px;
		padding: 56px 64px 90px;
	}
	/* What the answer refers to. The app draws the letters of every mark as a see-through gradient; here they are ink. */
	.in :global(mark[data-testid='tl-page-used']) {
		background: var(--used);
		color: var(--on-used);
		-webkit-text-fill-color: currentcolor;
		border-radius: 5px;
		padding: 1px 3px;
		box-decoration-break: clone;
		-webkit-box-decoration-break: clone;
	}
	.still .in {
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		cursor: crosshair;
	}
	svg.words,
	svg.lines {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		overflow: visible;
	}
	svg.words {
		z-index: -1;
	}
	rect {
		fill: var(--marker-ink);
	}
	path[data-testid] {
		fill: none;
		stroke-width: 5px;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	h1 {
		font-size: 27px;
		font-weight: 600;
		line-height: 1.18;
		margin: 18px 0 0;
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	.line {
		color: var(--mut);
		font-size: 15.5px;
		font-weight: 400;
		margin: 4px 0 16px;
		overflow-wrap: anywhere;
	}
	.facts {
		display: flex;
		gap: 9px;
		margin-bottom: 18px;
	}
	.facts span {
		flex: 1;
		min-width: 0;
		background: var(--btn);
		border-radius: 18px;
		padding: 12px 14px;
	}
	.facts b {
		display: block;
		font-size: 17px;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.facts small {
		font-size: 13.5px;
		color: var(--mut);
	}
	.edit {
		position: absolute;
		right: max(16px, calc(50% - 360px));
		bottom: calc(100% + 10px);
		width: 50px;
		height: 50px;
		border-radius: 50%;
		background: var(--card);
		color: var(--bi);
		display: grid;
		place-items: center;
		box-shadow: 0 3px 14px rgba(20, 28, 60, 0.24);
	}
	.edit.corner {
		right: 16px;
	}
	:global([data-theme='dark']) .edit {
		background: var(--btn);
	}
	.ga {
		position: relative;
		flex: none;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		padding: 8px 16px 4px;
		min-height: 62px;
	}
	.go {
		height: 54px;
		border-radius: 27px;
		padding: 0 21px 0 17px;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
		min-width: 0;
		max-width: 272px;
		box-sizing: border-box;
		background: var(--act, #d2490c);
		color: var(--on-pic);
		font-weight: 600;
		font-size: 16px;
		text-decoration: none;
	}
	button.go {
		padding: 0 21px;
	}
	.go:disabled {
		opacity: 0.6;
	}
	.go svg {
		flex: none;
	}
	.play {
		display: grid;
		flex: none;
	}
	.play :global(path) {
		fill: currentColor;
	}
	.go span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.talk {
		width: 52px;
		height: 52px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
	}
</style>
