<!--
  Rail: the line on the left over the full height of the timeline (prototype `RL`, `#rp`).
  Phone: slide a finger along it; a list with picture, name and time follows, and letting go
  jumps there (the card pops, the others fade for 1.3 s). Laptop: hovering opens the same list;
  a click jumps. "Earlier months" is always the first row, and the headings below the past (Now,
  Next, ...) are always the last ones; the days and chats between them follow the pointer.
-->
<script lang="ts">
	import type { TimelineSections } from '../core/types';
	import { go } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import CardPic from './CardPic.svelte';
	import { clockLabel, dayLongLabel } from '../data/days';
	import { lineList } from './lineList.svelte';
	import { listRows, type Entry } from './listRows';
	import { jumpToCard, jumpToHeading, nowOffset } from './jump';

	let {
		scroller,
		sections,
		closing,
		lap,
		currentKey,
		atTop
	}: {
		scroller: HTMLElement | undefined;
		sections: TimelineSections;
		/** The headings below the past, as they stand on the timeline. */
		closing: { key: string; label: string }[];
		lap: boolean;
		currentKey: string | null;
		atTop: boolean;
	} = $props();

	const RECENT_DAYS = 14;
	/** A row needs this height so its picture keeps clear of the next one. */
	const ROW = 34;
	const MIN_ROWS = 9;
	/** The design's own row heights, used while every row fits (timeline.css, `.rp.few`). */
	const ITEM = 40;
	const HEADING = 34;
	/** Above and below the rows, and the gap below "Earlier months". */
	const PADDING = 25;
	/** The most height the list may take, measured beside it: the list itself can be shorter. */
	let room = $state(0);
	/** Room below the timeline. The line ends at a fixed height above the lower edge of the screen. */
	let below = $state(0);
	$effect(() => {
		void room;
		if (rail?.parentElement) below = window.innerHeight - rail.parentElement.getBoundingClientRect().bottom;
	});
	/** As many rows as there is room for, like the design's full list. */
	const rows = $derived(Math.max(MIN_ROWS, Math.floor((room - PADDING) / ROW)));

	const entries = $derived.by((): Entry[] => {
		const out: Entry[] = [{ kind: 'm', key: 'months', label: 'Earlier months' }];
		for (const day of sections.past.slice(-RECENT_DAYS)) {
			out.push({ kind: 'd', key: day.dayKey, label: dayLongLabel(day.cards[0].time) });
			for (const c of day.cards) out.push({ kind: 'i', key: c.id, card: c, day: day.dayKey });
		}
		for (const heading of closing) out.push({ kind: 'd', ...heading });
		return out;
	});

	/** With few chats the list is only as high as its rows, in the design's spacing. */
	const few = $derived(
		entries.reduce((sum, e) => sum + (e.kind === 'i' ? ITEM : HEADING), PADDING) <= room
	);

	/** Three ticks per entry like the prototype while they fit; with many chats one per entry,
	 * and beyond that only the day ticks, so the line never overflows its height. */
	const perEntry = $derived(entries.length <= 50 ? [0, 1, 2] : [0]);
	const ticks = $derived(entries.length <= 75 ? entries : entries.filter((e) => e.kind !== 'i'));

	let open = $state(false);
	$effect(() => {
		lineList.open = open;
		return () => (lineList.open = false);
	});
	let sel = $state(-1);
	let rail: HTMLDivElement | undefined = $state();
	let leaveTimer: ReturnType<typeof setTimeout> | null = null;

	const shown = $derived(listRows(entries, closing.length, sel, rows));

	function indexAt(clientY: number): number {
		if (!rail) return -1;
		const r = rail.getBoundingClientRect();
		const f = (clientY - r.top - 70) / Math.max(1, r.height - 76);
		return Math.max(0, Math.min(entries.length - 1, Math.round(f * (entries.length - 1))));
	}

	function jump(i: number): void {
		const e = entries[i];
		open = false;
		if (!e || !scroller) return;
		if (e.kind === 'm') go({ view: 'months' });
		else if (e.kind === 'd') jumpToHeading(scroller, e.key, e.key === 'now' ? nowOffset(scroller, lap) : 10);
		else jumpToCard(scroller, e.card.id);
	}

	let dragging = false;
	function down(ev: PointerEvent): void {
		if (lap) return;
		dragging = true;
		rail?.setPointerCapture(ev.pointerId);
		open = true;
		sel = indexAt(ev.clientY);
		ev.preventDefault();
	}
	/** Also when the pointer comes back without moving, because something slid from under it. */
	function move(ev: PointerEvent): void {
		if (dragging || lap) {
			if (leaveTimer) clearTimeout(leaveTimer);
			open = true;
			sel = indexAt(ev.clientY);
		}
	}
	function up(): void {
		if (!dragging) return;
		dragging = false;
		jump(sel);
	}
	function leave(): void {
		if (!lap) return;
		if (leaveTimer) clearTimeout(leaveTimer);
		leaveTimer = setTimeout(() => (open = false), 220);
	}
	function stay(): void {
		if (leaveTimer) clearTimeout(leaveTimer);
	}
</script>

<div
	bind:this={rail}
	class="rail"
	class:end={atTop}
	style:--below={`${below}px`}
	role="slider"
	tabindex="0"
	aria-label="Move through the timeline"
	aria-valuemin={0}
	aria-valuemax={Math.max(0, entries.length - 1)}
	aria-valuenow={Math.max(0, sel)}
	onpointerdown={down}
	onpointerenter={move}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={() => ((dragging = false), (open = false))}
	onpointerleave={leave}
	onclick={() => lap && jump(sel)}
	data-testid="tl-rail"
	onkeydown={(e) => {
		if (e.key === 'Enter') jump(sel < 0 ? entries.length - 1 : sel);
		if (e.key === 'ArrowUp') {
			open = true;
			sel = Math.max(0, (sel < 0 ? entries.length : sel) - 1);
		}
		if (e.key === 'ArrowDown') {
			open = true;
			sel = Math.min(entries.length - 1, sel + 1);
		}
		if (e.key === 'Escape') open = false;
	}}
>
	{#each ticks as e (e.kind + e.key)}
		{#each perEntry as n (n)}
			<i class={n === 0 ? e.kind : ''} class:on1={n === 0 && e.kind === 'd' && e.key === currentKey}></i>
		{/each}
	{/each}
</div>

<div class="rp-room" bind:clientHeight={room} aria-hidden="true"></div>
<div
	class="rp"
	class:few
	class:on={open}
	data-testid="tl-rail-panel"
	role="listbox"
	tabindex="-1"
	aria-label="Timeline"
	onpointerenter={stay}
	onpointerleave={leave}
>
	{#each shown as { e, i } (e.kind + e.key)}
		{#if e.kind === 'm'}
			<button class="h rmo" class:sel={i === sel} data-testid="tl-rail-months" onclick={() => jump(i)}>
				{e.label}<Glyph name="cr" size={17} width={2.4} />
			</button>
		{:else if e.kind === 'd'}
			<button class="h" class:sel={i === sel} data-testid="tl-rail-day" data-day={e.key} onclick={() => jump(i)}>
				{e.label}
			</button>
		{:else}
			<button class:sel={i === sel} data-testid="tl-rail-item" data-card-id={e.card.id} onclick={() => jump(i)}>
				<CardPic card={e.card} />
				<span>{e.card.title}</span>
				<em>{clockLabel(e.card.time)}</em>
			</button>
		{/if}
	{/each}
</div>
