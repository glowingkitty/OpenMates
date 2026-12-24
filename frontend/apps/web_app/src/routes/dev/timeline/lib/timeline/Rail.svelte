<!--
  Rail: the line on the left over the full height of the timeline (prototype `RL`, `#rp`).
  Phone: slide a finger along it; a list with picture, name and time follows, and letting go
  jumps there (the card pops, the others fade for 1.3 s). Laptop: hovering opens the same list;
  a click jumps. Days older than the last two weeks sit behind "Earlier months", one click on.
-->
<script lang="ts">
	import type { TimelineCard, TimelineSections } from '../core/types';
	import { go } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import CardPic from './CardPic.svelte';
	import { clockLabel, dayLongLabel } from '../data/days';
	import { jumpToCard, jumpToHeading, nowOffset } from './jump';

	let {
		scroller,
		sections,
		lap,
		currentKey,
		atTop
	}: {
		scroller: HTMLElement | undefined;
		sections: TimelineSections;
		lap: boolean;
		currentKey: string | null;
		atTop: boolean;
	} = $props();

	type Entry =
		| { kind: 'm'; key: string; label: string }
		| { kind: 'd'; key: string; label: string }
		| { kind: 'i'; key: string; card: TimelineCard; day: string };

	const RECENT_DAYS = 14;
	const WINDOW = 9;

	const entries = $derived.by((): Entry[] => {
		const out: Entry[] = [];
		const days = sections.past;
		if (days.length > RECENT_DAYS) out.push({ kind: 'm', key: 'months', label: 'Earlier months' });
		for (const day of days.slice(-RECENT_DAYS)) {
			out.push({ kind: 'd', key: day.dayKey, label: dayLongLabel(day.cards[0].time) });
			for (const c of day.cards) out.push({ kind: 'i', key: c.id, card: c, day: day.dayKey });
		}
		if (sections.running.length > 0) {
			out.push({ kind: 'd', key: 'running', label: 'Running' });
			for (const c of sections.running) out.push({ kind: 'i', key: c.id, card: c, day: 'running' });
		}
		out.push({ kind: 'd', key: 'now', label: 'Now' });
		if (sections.now) out.push({ kind: 'i', key: sections.now.id, card: sections.now, day: 'now' });
		return out;
	});

	/** Three ticks per entry like the prototype while they fit; with many chats one per entry,
	 * and beyond that only the day ticks, so the line never overflows its height. */
	const perEntry = $derived(entries.length <= 50 ? [0, 1, 2] : [0]);
	const ticks = $derived(entries.length <= 120 ? entries : entries.filter((e) => e.kind !== 'i'));

	let open = $state(false);
	let sel = $state(-1);
	let rail: HTMLDivElement | undefined = $state();
	let leaveTimer: ReturnType<typeof setTimeout> | null = null;

	const shown = $derived.by(() => {
		if (entries.length <= WINDOW) return entries.map((e, i) => ({ e, i }));
		const c = Math.max(0, sel);
		const start = Math.max(0, Math.min(entries.length - WINDOW, c - Math.floor(WINDOW / 2)));
		return entries.slice(start, start + WINDOW).map((e, j) => ({ e, i: start + j }));
	});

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
		else if (e.kind === 'd') jumpToHeading(scroller, e.key, e.key === 'now' ? nowOffset(lap) : 10);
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
	role="slider"
	tabindex="0"
	aria-label="Move through the timeline"
	aria-valuemin={0}
	aria-valuemax={Math.max(0, entries.length - 1)}
	aria-valuenow={Math.max(0, sel)}
	onpointerdown={down}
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

<div
	class="rp"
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
			<button class="rmo" class:sel={i === sel} data-testid="tl-rail-months" onclick={() => jump(i)}>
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
